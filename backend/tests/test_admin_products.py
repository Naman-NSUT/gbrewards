from datetime import timedelta

from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.audit_log import AuditLog
from app.models.product_unit import ProductUnit
from app.services.claim import claim
from tests.factories import admin_headers, make_admin, make_product, make_unit, make_user


def _audit_count(db: Session, action: str) -> int:
    return db.execute(
        select(func.count()).select_from(AuditLog).where(AuditLog.action == action)
    ).scalar_one()


def test_product_crud_and_counts(client: TestClient, db: Session) -> None:
    admin = make_admin(db)
    db.commit()
    h = admin_headers(admin)

    # create
    r = client.post(
        "/api/v1/admin/products",
        headers=h,
        json={"name": "Widget", "points_value": 100},
    )
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    assert _audit_count(db, "create_product") == 1

    # list
    r = client.get("/api/v1/admin/products", headers=h)
    assert r.status_code == 200
    assert any(p["id"] == pid for p in r.json())

    # patch
    r = client.patch(f"/api/v1/admin/products/{pid}", headers=h, json={"points_value": 150})
    assert r.status_code == 200
    assert r.json()["points_value"] == 150

    # batch of 5 → 5 active units
    r = client.post(
        f"/api/v1/admin/products/{pid}/batches",
        headers=h,
        json={"quantity": 5, "label": "Jan batch"},
    )
    assert r.status_code == 201, r.text
    units = list(db.execute(select(ProductUnit).where(ProductUnit.product_id == pid)).scalars())
    assert len(units) == 5
    assert all(u.status == "active" for u in units)

    # counts
    r = client.get(f"/api/v1/admin/products/{pid}", headers=h)
    counts = r.json()
    assert counts["units_generated"] == 5
    assert counts["units_available"] == 5
    assert counts["units_claimed"] == 0

    # claim one, counts shift
    user = make_user(db)
    db.flush()
    claim(db, user_id=user.id, token=units[0].token)
    r = client.get(f"/api/v1/admin/products/{pid}", headers=h)
    counts = r.json()
    assert counts["units_claimed"] == 1
    assert counts["units_available"] == 4


def test_void_unit(client: TestClient, db: Session) -> None:
    admin = make_admin(db)
    user = make_user(db)
    db.commit()
    h = admin_headers(admin)

    r = client.post("/api/v1/admin/products", headers=h, json={"name": "P", "points_value": 10})
    pid = r.json()["id"]
    client.post(f"/api/v1/admin/products/{pid}/batches", headers=h, json={"quantity": 2})
    units = list(db.execute(select(ProductUnit).where(ProductUnit.product_id == pid)).scalars())

    # void an active unit
    r = client.post(f"/api/v1/admin/units/{units[0].id}/void", headers=h)
    assert r.status_code == 200
    assert r.json()["status"] == "void"
    assert _audit_count(db, "void_unit") == 1

    # claim the other, then void → rejected
    claim(db, user_id=user.id, token=units[1].token)
    r = client.post(f"/api/v1/admin/units/{units[1].id}/void", headers=h)
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "cannot_void_claimed"


def test_delete_product(client: TestClient, db: Session) -> None:
    admin = make_admin(db)
    db.commit()
    h = admin_headers(admin)

    # a fresh product with no units can be deleted
    pid = client.post(
        "/api/v1/admin/products", headers=h, json={"name": "Deletable", "points_value": 10}
    ).json()["id"]
    r = client.delete(f"/api/v1/admin/products/{pid}", headers=h)
    assert r.status_code == 204
    assert client.get(f"/api/v1/admin/products/{pid}", headers=h).status_code == 404
    assert _audit_count(db, "delete_product") == 1

    # a product with generated QR units cannot be deleted
    pid2 = client.post(
        "/api/v1/admin/products", headers=h, json={"name": "InUse", "points_value": 10}
    ).json()["id"]
    client.post(f"/api/v1/admin/products/{pid2}/batches", headers=h, json={"quantity": 2})
    r = client.delete(f"/api/v1/admin/products/{pid2}", headers=h)
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "product_in_use"


def test_unit_lookup_with_history(client: TestClient, db: Session) -> None:
    admin = make_admin(db)
    user = make_user(db)
    db.commit()
    h = admin_headers(admin)

    r = client.post("/api/v1/admin/products", headers=h, json={"name": "P2", "points_value": 30})
    pid = r.json()["id"]
    client.post(f"/api/v1/admin/products/{pid}/batches", headers=h, json={"quantity": 1})
    unit = db.execute(select(ProductUnit).where(ProductUnit.product_id == pid)).scalar_one()
    claim(db, user_id=user.id, token=unit.token)

    r = client.get(f"/api/v1/admin/units/{unit.token}", headers=h)
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "claimed"
    assert len(body["history"]) == 1
    assert body["history"][0]["type"] == "scan_credit"


def test_unit_search_finds_an_older_code_by_literal_fragment(
    client: TestClient, db: Session
) -> None:
    admin = make_admin(db)
    product = make_product(db)
    old = make_unit(db, product=product, token="ABCDEFGHB8T3P2XR", status="void")
    old.created_at -= timedelta(days=30)
    middle = make_unit(db, product=product, token="0000B8T3P2XR9999")
    exact = make_unit(db, product=product, token="B8T3P2XR")
    make_unit(db, product=product, token="XYZ23456")
    db.commit()
    headers = admin_headers(admin)

    response = client.get("/api/v1/admin/units", headers=headers, params={"q": " b 8 t3 p2 xr "})
    assert response.status_code == 200, response.text
    assert [match["token"] for match in response.json()] == [exact.token, old.token, middle.token]

    response = client.get("/api/v1/admin/units", headers=headers, params={"q": "%_"})
    assert response.status_code == 200
    assert response.json() == []

    response = client.get(f"/api/v1/admin/units/{old.token.lower()}", headers=headers)
    assert response.status_code == 200
    assert response.json()["token"] == old.token
    assert response.json()["status"] == "void"


def test_unit_lookup_rejects_ambiguous_case_folding(client: TestClient, db: Session) -> None:
    admin = make_admin(db)
    product = make_product(db)
    first = make_unit(db, product=product, token="AB17ZY")
    make_unit(db, product=product, token="ab17zy")
    db.commit()
    headers = admin_headers(admin)

    exact = client.get("/api/v1/admin/units/AB17ZY", headers=headers)
    assert exact.status_code == 200
    assert exact.json()["id"] == str(first.id)

    ambiguous = client.get("/api/v1/admin/units/aB17Zy", headers=headers)
    assert ambiguous.status_code == 409
    assert ambiguous.json()["error"]["code"] == "ambiguous_code"
