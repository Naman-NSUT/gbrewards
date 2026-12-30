import { Alert, App, Button, Drawer, Select, Space, Tooltip } from 'antd';
import { useState } from 'react';

import { apiErrorMessage } from '../api/client';
import { downloadBatchPdf, downloadOrderPdf } from '../api/products';
import type { BatchHistoryItem, Product } from '../api/types';
import { DataTable } from '../components/DataTable';
import { useBatchHistory } from '../hooks/useProducts';
import { downloadBlob, formatDateTime, printBlob } from '../lib/format';

const PAGE_SIZE = 20;

export function BatchHistoryDrawer({
  open,
  onClose,
  products,
}: {
  open: boolean;
  onClose: () => void;
  products: Product[];
}) {
  const { message } = App.useApp();
  const [productId, setProductId] = useState<string>();
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState<{ id: string; mode: 'print' | 'download' } | null>(null);
  const history = useBatchHistory(
    { product_id: productId, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE },
    open,
  );

  const exportBatch = async (batchId: string, mode: 'print' | 'download') => {
    setBusy({ id: batchId, mode });
    try {
      const pdf = await downloadBatchPdf(batchId);
      if (mode === 'print') {
        printBlob(pdf);
      } else {
        downloadBlob(pdf, `batch-${batchId}.pdf`);
      }
    } catch (error) {
      message.error(apiErrorMessage(error, 'Could not open this batch PDF. Try again.'));
    } finally {
      setBusy(null);
    }
  };

  const reprintSelected = async () => {
    setBusy({ id: 'selected', mode: 'print' });
    try {
      printBlob(await downloadOrderPdf(selected));
    } catch (error) {
      message.error(apiErrorMessage(error, 'Could not open the selected batch PDFs. Try again.'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Drawer
      title="QR batch history"
      width="min(960px, 100vw)"
      open={open}
      onClose={() => {
        setSelected([]);
        setProductId(undefined);
        setPage(1);
        onClose();
      }}
    >
      <Space wrap style={{ marginBottom: 16 }}>
        <Select
          aria-label="Filter by product"
          allowClear
          showSearch
          optionFilterProp="label"
          placeholder="Filter by product"
          style={{ width: 260 }}
          value={productId}
          onChange={(value) => {
            setProductId(value);
            setPage(1);
          }}
          options={products.map((product) => ({
            label: [product.name, product.size].filter(Boolean).join(' · '),
            value: product.id,
          }))}
        />
        <Button
          disabled={selected.length < 2 || busy !== null}
          loading={busy?.id === 'selected'}
          onClick={() => void reprintSelected()}
        >
          {selected.length ? `Reprint selected (${selected.length})` : 'Reprint selected'}
        </Button>
      </Space>

      {history.isError ? (
        <Alert
          type="error"
          showIcon
          title={apiErrorMessage(history.error, 'Could not load QR batch history')}
          action={<Button onClick={() => void history.refetch()}>Retry</Button>}
        />
      ) : (
        <DataTable<BatchHistoryItem>
          rowKey="id"
          loading={history.isLoading}
          dataSource={history.data?.items ?? []}
          emptyText={productId ? 'No batches for this product' : 'No QR batches yet'}
          scroll={{ x: 740 }}
          rowSelection={{
            selectedRowKeys: selected,
            preserveSelectedRowKeys: true,
            onChange: (keys) => setSelected(keys.map(String)),
          }}
          pagination={{
            current: page,
            pageSize: PAGE_SIZE,
            total: history.data?.total ?? 0,
            showSizeChanger: false,
            onChange: setPage,
          }}
          columns={[
            {
              title: 'Batch',
              render: (_, batch) => (
                <>
                  <div>{batch.label || 'Unlabeled batch'}</div>
                  <Tooltip title={batch.id}>
                    <small className="mono">{batch.id.slice(0, 8)}</small>
                  </Tooltip>
                </>
              ),
            },
            {
              title: 'Product',
              render: (_, batch) => [batch.product_name, batch.product_size].filter(Boolean).join(' · '),
            },
            { title: 'Codes', dataIndex: 'quantity', align: 'right' },
            { title: 'Created', dataIndex: 'created_at', render: formatDateTime },
            {
              title: '',
              align: 'right',
              render: (_, batch) => (
                <Space>
                  <Button
                    size="small"
                    loading={busy?.id === batch.id && busy.mode === 'print'}
                    disabled={busy !== null}
                    onClick={() => void exportBatch(batch.id, 'print')}
                  >
                    Reprint
                  </Button>
                  <Button
                    size="small"
                    loading={busy?.id === batch.id && busy.mode === 'download'}
                    disabled={busy !== null}
                    onClick={() => void exportBatch(batch.id, 'download')}
                  >
                    Download PDF
                  </Button>
                </Space>
              ),
            },
          ]}
        />
      )}
    </Drawer>
  );
}
