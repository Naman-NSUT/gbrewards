import io
import re
import uuid
from datetime import datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.product import Product
from app.models.product_unit import ProductUnit
from app.models.qr_batch import QrBatch
from app.services import qr
from app.services.qr import (
    DEFAULT_TERMS,
    _product_terms,
    generate_batch,
    render_batch_pdf,
)
from tests.factories import admin_headers, make_admin, make_product


def test_reprint_saved_batch(
    client: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin = make_admin(db)
    db.commit()
    h = admin_headers(admin)

    pid = client.post(
        "/api/v1/admin/products",
        headers=h,
        json={"name": "Exportable", "points_value": 20},
    ).json()["id"]
    updated = client.patch(f"/api/v1/admin/products/{pid}", headers=h, json={"size": "72 x 36"})
    assert updated.status_code == 200
    original = client.post(
        f"/api/v1/admin/products/{pid}/batches", headers=h, json={"quantity": 7, "label": "B1"}
    ).json()
    batch_id = original["id"]

    tokens_drawn: list[str] = []
    qr_image = qr._qr_image

    def record_token(token: str) -> io.BytesIO:
        tokens_drawn.append(token)
        return qr_image(token)

    monkeypatch.setattr(qr, "_qr_image", record_token)
    first_pdf = client.get(f"/api/v1/admin/batches/{batch_id}/export?format=pdf", headers=h)
    assert first_pdf.status_code == 200, first_pdf.text
    assert len(tokens_drawn) == len(set(tokens_drawn)) == 7
    original_tokens = tokens_drawn.copy()
    tokens_drawn.clear()

    # A later run for the same product must not be confused with the original.
    other = client.post(f"/api/v1/admin/products/{pid}/batches", headers=h, json={"quantity": 2})
    assert other.status_code == 201
    other_batch = db.get(QrBatch, uuid.UUID(other.json()["id"]))
    assert other_batch is not None
    # TestClient requests share one outer transaction and its database clock.
    other_batch.created_at += timedelta(seconds=1)

    # Reprinting must retain all the same codes even after a unit's status changes.
    unit = db.execute(
        select(ProductUnit).where(ProductUnit.token == original_tokens[0])
    ).scalar_one()
    unit.status = "void"
    db.commit()

    assert client.get("/api/v1/admin/batches").status_code == 401
    history = client.get(
        "/api/v1/admin/batches", headers=h, params={"product_id": pid, "limit": 1, "offset": 1}
    )
    assert history.status_code == 200, history.text
    assert history.json()["total"] == 2
    (item,) = history.json()["items"]
    assert datetime.fromisoformat(item.pop("created_at")) == datetime.fromisoformat(
        original.pop("created_at")
    )
    assert item == {**original, "product_name": "Exportable", "product_size": "72 x 36"}

    reprint_id = item["id"]
    reprint = client.get(f"/api/v1/admin/batches/{reprint_id}/export", headers=h)
    assert reprint.status_code == 200, reprint.text
    assert reprint.headers["content-type"] == "application/pdf"
    assert reprint.content[:4] == b"%PDF"
    assert tokens_drawn == original_tokens
    assert (
        db.scalar(
            select(func.count())
            .select_from(ProductUnit)
            .where(ProductUnit.batch_id == uuid.UUID(batch_id))
        )
        == 7
    )
    db.refresh(unit)
    assert unit.status == "void"


def test_render_pdf_multipage(db: Session) -> None:
    admin = make_admin(db)
    db.flush()

    product = Product(name="Bulk", points_value=5)
    db.add(product)
    db.flush()
    batch = generate_batch(db, product_id=product.id, quantity=15, label="bulk", admin_id=admin.id)
    db.flush()

    pdf = render_batch_pdf(db, batch.id)
    assert pdf[:4] == b"%PDF"
    # one 75x125mm label per unit → at least 2 page markers
    assert pdf.count(b"/Type /Page") >= 2 or pdf.count(b"/Page") >= 2


def test_export_one_existing_qr_label(
    client: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin = make_admin(db)
    product = make_product(db)
    batch = generate_batch(db, product_id=product.id, quantity=2, label=None, admin_id=admin.id)
    unit, _ = db.scalars(select(ProductUnit).where(ProductUnit.batch_id == batch.id)).all()
    db.commit()
    headers = admin_headers(admin)
    url = f"/api/v1/admin/units/{unit.id}/export"

    tokens_drawn: list[str] = []
    qr_image = qr._qr_image

    def record_token(token: str) -> io.BytesIO:
        tokens_drawn.append(token)
        return qr_image(token)

    monkeypatch.setattr(qr, "_qr_image", record_token)
    assert client.get(url).status_code == 401
    assert (
        client.get(f"/api/v1/admin/units/{uuid.uuid4()}/export", headers=headers).status_code == 404
    )

    response = client.get(url, headers=headers)
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/pdf"
    assert response.headers["content-disposition"] == f'attachment; filename="qr-{unit.id}.pdf"'
    assert response.headers["cache-control"] == "private, no-store"
    pdf = response.content
    assert pdf.startswith(b"%PDF")
    assert pdf.count(b"/Type /Page") - pdf.count(b"/Type /Pages") == 1
    size = re.search(rb"/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]", pdf)
    assert size
    assert tuple(float(points) / qr.mm for points in size.groups()) == pytest.approx((75, 125))
    assert b"/PrintScaling /None" in pdf
    assert tokens_drawn == [unit.token]
    assert db.scalar(select(func.count()).select_from(ProductUnit)) == 2


def test_product_terms_parsing() -> None:
    # explicit per-product terms: split into non-empty lines
    p = Product(
        name="X",
        terms="Scan once only.\n\nDuplicate scans are an offense.\n",
        points_value=1,
    )
    assert _product_terms(p) == ["Scan once only.", "Duplicate scans are an offense."]
    # blank / missing terms fall back to the defaults
    assert _product_terms(Product(name="X", points_value=1)) == DEFAULT_TERMS
    assert _product_terms(Product(name="X", terms="   ", points_value=1)) == DEFAULT_TERMS


def test_one_label_page_per_unit(db: Session) -> None:
    admin = make_admin(db)
    db.flush()

    product = Product(
        name="OrthoPillow",
        description="Memory-foam cervical pillow.",
        terms="Scan once only.\nDuplicate scans are an offense.",
        points_value=150,
    )
    db.add(product)
    db.flush()
    batch = generate_batch(db, product_id=product.id, quantity=3, label="b", admin_id=admin.id)
    db.flush()

    pdf = render_batch_pdf(db, batch.id)
    assert pdf[:4] == b"%PDF"
    # one label (page) per unit — subtract the single "/Type /Pages" tree root
    assert pdf.count(b"/Type /Page") - pdf.count(b"/Type /Pages") == 3


def test_qr_order_multi_product(client: TestClient, db: Session) -> None:
    admin = make_admin(db)
    db.commit()
    h = admin_headers(admin)

    p1 = client.post(
        "/api/v1/admin/products", headers=h, json={"name": "SKU-A", "points_value": 10}
    ).json()["id"]
    p2 = client.post(
        "/api/v1/admin/products", headers=h, json={"name": "SKU-B", "points_value": 20}
    ).json()["id"]

    # one order, two product lines with different quantities
    r = client.post(
        "/api/v1/admin/orders",
        headers=h,
        json={
            "label": "Jun order",
            "items": [{"product_id": p1, "quantity": 5}, {"product_id": p2, "quantity": 3}],
        },
    )
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["total_units"] == 8
    assert len(body["batches"]) == 2
    names = {b["product_name"]: b["quantity"] for b in body["batches"]}
    assert names == {"SKU-A": 5, "SKU-B": 3}

    # units actually created per product
    assert (
        db.execute(
            select(func.count()).select_from(ProductUnit).where(ProductUnit.product_id == p1)
        ).scalar_one()
        == 5
    )

    # combined PDF export across both batches
    ids = [b["batch_id"] for b in body["batches"]]
    history = client.get("/api/v1/admin/batches", headers=h)
    assert history.status_code == 200, history.text
    assert {batch["id"] for batch in history.json()["items"]} == set(ids)
    filtered = client.get("/api/v1/admin/batches", headers=h, params={"product_id": p1})
    assert filtered.status_code == 200, filtered.text
    assert filtered.json()["total"] == 1
    assert [batch["id"] for batch in filtered.json()["items"]] == [ids[0]]
    qs = "&".join(f"ids={i}" for i in ids)
    r = client.get(f"/api/v1/admin/orders/export?{qs}&format=pdf", headers=h)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "application/pdf"
    assert r.content[:4] == b"%PDF"


def test_qr_order_requires_items(client: TestClient, db: Session) -> None:
    admin = make_admin(db)
    db.commit()
    r = client.post("/api/v1/admin/orders", headers=admin_headers(admin), json={"items": []})
    assert r.status_code == 422
