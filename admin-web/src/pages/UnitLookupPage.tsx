import { App, Button, Card, Descriptions, Input, Modal, Popconfirm, Space, Typography } from 'antd';
import { useState } from 'react';

import { apiErrorMessage } from '../api/client';
import { downloadUnitPdf, getUnit, listUnits, reactivateUnit, voidUnit } from '../api/units';
import type { LedgerEntry, Unit, UnitDetail } from '../api/types';
import { DataTable } from '../components/DataTable';
import { Mono } from '../components/Mono';
import { PageHeader } from '../components/PageHeader';
import { StatusDot } from '../components/StatusDot';
import { downloadBlob, formatDateTime, printBlob } from '../lib/format';
import { WebcamScanner } from './WebcamScanner';

export function UnitLookupPage() {
  const { message } = App.useApp();
  const [token, setToken] = useState('');
  const [unit, setUnit] = useState<UnitDetail | null>(null);
  const [matches, setMatches] = useState<Unit[] | null>(null);
  const [looking, setLooking] = useState(false);
  const [acting, setActing] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [exporting, setExporting] = useState<'print' | 'download' | null>(null);
  const busy = looking || acting || exporting !== null;

  const openUnit = async (fullToken: string) => {
    setLooking(true);
    setUnit(null);
    try {
      const detail = await getUnit(fullToken);
      setUnit(detail);
      setMatches((current) => current?.map((match) => (match.id === detail.id ? detail : match)) ?? null);
    } catch (e) {
      message.error(apiErrorMessage(e, 'Could not open QR details'));
    } finally {
      setLooking(false);
    }
  };

  const search = async (value: string) => {
    const fragment = value.replace(/\s+/g, '');
    setMatches(null);
    setUnit(null);
    if (!fragment) return;

    setLooking(true);
    try {
      const results = await listUnits({ q: fragment });
      const folded = fragment.toLowerCase();
      const sameCode = results.filter((result) => result.token.toLowerCase() === folded);
      const exact = sameCode.find((result) => result.token === fragment)
        ?? (sameCode.length === 1 ? sameCode[0] : undefined);
      const match = exact ?? (results.length === 1 ? results[0] : undefined);
      if (match) {
        await openUnit(match.token);
      } else {
        setMatches(results);
      }
    } catch (e) {
      message.error(apiErrorMessage(e, 'Could not search QR codes'));
    } finally {
      setLooking(false);
    }
  };

  const onScan = (text: string) => {
    setScanOpen(false);
    setToken(text);
    setMatches(null);
    void openUnit(text.trim());
  };

  const exportQr = async (unitId: string, mode: 'print' | 'download') => {
    setExporting(mode);
    try {
      const pdf = await downloadUnitPdf(unitId);
      if (mode === 'print') {
        printBlob(pdf);
      } else {
        downloadBlob(pdf, `qr-${unitId}.pdf`);
      }
    } catch (e) {
      message.error(apiErrorMessage(e, 'Could not open the QR PDF. Try again.'));
    } finally {
      setExporting(null);
    }
  };

  const doVoid = async () => {
    if (!unit) return;
    setActing(true);
    try {
      await voidUnit(unit.id);
      message.success('QR voided — it can no longer be scanned');
      await openUnit(unit.token);
    } catch (e) {
      message.error(apiErrorMessage(e, 'Could not void'));
    } finally {
      setActing(false);
    }
  };

  const doReactivate = async () => {
    if (!unit) return;
    setActing(true);
    try {
      const res = await reactivateUnit(unit.id);
      message.success(`Reactivated — reversed ${res.reversed_points} points`);
      await openUnit(unit.token);
    } catch (e) {
      message.error(apiErrorMessage(e, 'Could not reactivate'));
    } finally {
      setActing(false);
    }
  };

  return (
    <>
      <PageHeader
        title="QR Lookup"
        subtitle="Search by the full QR code or any part of it."
      />
      <Space style={{ marginBottom: 16 }} wrap>
        <Input.Search
          style={{ width: 'min(460px, 80vw)' }}
          aria-label="QR code or fragment"
          placeholder="Enter a QR code or its last characters"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          onSearch={(value) => void search(value)}
          loading={looking}
          disabled={busy}
          enterButton="Look up"
          allowClear
        />
        <Button disabled={busy} onClick={() => setScanOpen(true)}>
          Scan with webcam
        </Button>
      </Space>

      {matches && !unit && (
        <Card
          title="Matching QR codes"
          size="small"
          className="sr-card"
          style={{ marginBottom: 16 }}
        >
          {matches.length === 200 && (
            <Typography.Paragraph type="secondary">
              Showing up to 200 matches. Enter more characters to narrow the search.
            </Typography.Paragraph>
          )}
          <DataTable<Unit>
            rowKey="id"
            dataSource={matches}
            emptyText="No QR codes match your search"
            pagination={{ pageSize: 10, hideOnSinglePage: true }}
            columns={[
              {
                title: 'QR code',
                render: (_, match) => (
                  <Button
                    type="link"
                    className="mono"
                    disabled={busy}
                    onClick={() => void openUnit(match.token)}
                  >
                    {match.token}
                  </Button>
                ),
              },
              { title: 'Status', render: (_, match) => <StatusDot status={match.status} /> },
              { title: 'Created', dataIndex: 'created_at', render: formatDateTime },
            ]}
          />
        </Card>
      )}

      {unit && (
        <Card
          title="QR unit"
          extra={matches && <Button disabled={busy} onClick={() => setUnit(null)}>Back to results</Button>}
          className="sr-card"
          style={{ marginBottom: 16 }}
        >
          <Space style={{ marginBottom: 16 }} wrap>
            <Button
              type="primary"
              disabled={busy}
              loading={exporting === 'print'}
              onClick={() => void exportQr(unit.id, 'print')}
            >
              Print
            </Button>
            <Button
              disabled={busy}
              loading={exporting === 'download'}
              onClick={() => void exportQr(unit.id, 'download')}
            >
              Download PDF
            </Button>
          </Space>
          <Descriptions column={2} size="small" bordered>
            <Descriptions.Item label="Token" span={2}>
              <Mono value={unit.token} chars={40} />
            </Descriptions.Item>
            <Descriptions.Item label="Status">
              <StatusDot status={unit.status} />
            </Descriptions.Item>
            <Descriptions.Item label="Product">{unit.product_name ?? '—'}</Descriptions.Item>
            <Descriptions.Item label="Scanned by">
              {unit.claimed_by_user_id ? (
                <Space direction="vertical" size={0}>
                  <span>
                    {unit.claimed_by_name ?? '—'}
                    {unit.claimed_by_phone ? ` · ${unit.claimed_by_phone}` : ''}
                  </span>
                  <Mono value={unit.claimed_by_user_id} chars={40} />
                </Space>
              ) : (
                <Typography.Text type="secondary">Not yet scanned</Typography.Text>
              )}
            </Descriptions.Item>
            <Descriptions.Item label="Scanned at">
              {formatDateTime(unit.claimed_at)}
            </Descriptions.Item>
            <Descriptions.Item label="Batch">
              {unit.batch_id ? <Mono value={unit.batch_id} chars={40} /> : '—'}
            </Descriptions.Item>
            <Descriptions.Item label="Created">{formatDateTime(unit.created_at)}</Descriptions.Item>
          </Descriptions>

          <Space style={{ marginTop: 16 }} wrap>
            {unit.status === 'active' && (
              <Popconfirm title="Void this QR so it can never be scanned?" onConfirm={doVoid}>
                <Button danger disabled={busy} loading={acting}>
                  Void QR
                </Button>
              </Popconfirm>
            )}
            {unit.status === 'claimed' && (
              <Popconfirm
                title="Reactivate this QR and reverse its points?"
                onConfirm={doReactivate}
              >
                <Button type="primary" danger disabled={busy} loading={acting}>
                  Reactivate (reverse points)
                </Button>
              </Popconfirm>
            )}
            {unit.status === 'void' && (
              <Typography.Text type="secondary">
                This QR is voided. Generate a new batch to replace it.
              </Typography.Text>
            )}
          </Space>

          <div style={{ marginTop: 16 }}>
            <Typography.Text type="secondary">Ledger history for this QR</Typography.Text>
            <DataTable<LedgerEntry>
              rowKey="id"
              dataSource={unit.history}
              emptyText="No history"
              columns={[
                { title: 'Type', dataIndex: 'type', render: (t: string) => t.replace(/_/g, ' ') },
                {
                  title: 'Amount',
                  dataIndex: 'amount',
                  render: (v: number) => <span className="tnum">{v}</span>,
                },
                { title: 'When', dataIndex: 'created_at', render: formatDateTime },
              ]}
            />
          </div>
        </Card>
      )}

      <Modal
        title="Scan QR"
        open={scanOpen}
        onCancel={() => setScanOpen(false)}
        footer={null}
        destroyOnHidden
      >
        {scanOpen && <WebcamScanner onDecode={onScan} />}
      </Modal>
    </>
  );
}
