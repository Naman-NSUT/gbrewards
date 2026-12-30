import {
  App,
  Button,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Space,
  Switch,
  Tag,
  Tooltip,
} from 'antd';
import { useState } from 'react';

import { apiErrorMessage } from '../api/client';
import { downloadBatchPdf } from '../api/products';
import type { Product } from '../api/types';
import { DataTable } from '../components/DataTable';
import { PageHeader } from '../components/PageHeader';
import { StatusDot } from '../components/StatusDot';
import { brand } from '../theme';
import {
  useCreateBatch,
  useCreateProduct,
  useDeleteProduct,
  useProducts,
  useUpdateProduct,
} from '../hooks/useProducts';
import { downloadBlob, formatDateTime, printBlob } from '../lib/format';
import { BatchHistoryDrawer } from './BatchHistoryDrawer';
import { OrderDrawer } from './OrderDrawer';
import { ProductDetailDrawer } from './ProductDetailDrawer';

interface ProductForm {
  name: string;
  description?: string;
  size?: string;
  terms?: string;
  points_value: number;
  is_active: boolean;
}

export function ProductsPage() {
  const { message } = App.useApp();
  const products = useProducts();
  const createProduct = useCreateProduct();
  const updateProduct = useUpdateProduct();
  const createBatch = useCreateBatch();
  const deleteProductMut = useDeleteProduct();

  const onDelete = async (p: Product) => {
    try {
      await deleteProductMut.mutateAsync(p.id);
      message.success('Product deleted');
    } catch (e) {
      message.error(apiErrorMessage(e, 'Could not delete product'));
    }
  };

  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [form] = Form.useForm<ProductForm>();

  const [batchFor, setBatchFor] = useState<Product | null>(null);
  const [batchForm] = Form.useForm<{ quantity: number; label?: string }>();

  const [orderOpen, setOrderOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const [detailId, setDetailId] = useState<string | null>(null);

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ is_active: true, points_value: 0 });
    setEditorOpen(true);
  };

  const openEdit = (p: Product) => {
    setEditing(p);
    form.setFieldsValue({
      name: p.name,
      description: p.description ?? undefined,
      size: p.size ?? undefined,
      terms: p.terms ?? undefined,
      points_value: p.points_value,
      is_active: p.is_active,
    });
    setEditorOpen(true);
  };

  const submitEditor = async () => {
    const values = await form.validateFields();
    try {
      if (editing) {
        await updateProduct.mutateAsync({ id: editing.id, input: values });
        message.success('Product updated');
      } else {
        await createProduct.mutateAsync(values);
        message.success('Product created');
      }
      setEditorOpen(false);
    } catch (e) {
      message.error(apiErrorMessage(e, 'Could not save product'));
    }
  };

  const submitBatch = async (mode: 'print' | 'download') => {
    if (!batchFor) return;
    const values = await batchForm.validateFields().catch(() => null);
    if (!values) return;
    let batchId: string;
    try {
      const batch = await createBatch.mutateAsync({
        productId: batchFor.id,
        quantity: values.quantity,
        label: values.label,
      });
      batchId = batch.id;
    } catch (e) {
      message.error(apiErrorMessage(e, 'Could not generate batch'));
      return;
    }

    setBatchFor(null);
    batchForm.resetFields();
    try {
      const blob = await downloadBatchPdf(batchId);
      if (mode === 'print') {
        message.success(`Generated ${values.quantity} codes — opening print dialog…`);
        printBlob(blob);
      } else {
        message.success(`Generated ${values.quantity} codes — downloading sheet…`);
        downloadBlob(blob, `batch-${batchId}.pdf`);
      }
    } catch {
      message.error('Batch saved. Retry the PDF from QR batch history.');
      setHistoryOpen(true);
    }
  };

  return (
    <>
      <PageHeader
        title="Products & QR"
        subtitle="Manage products and generate printable QR batches."
        extra={
          <Space wrap>
            <Button onClick={() => setHistoryOpen(true)}>QR batch history</Button>
            <Button onClick={() => setOrderOpen(true)}>Generate QR order</Button>
            <Button type="primary" onClick={openCreate}>
              New product
            </Button>
          </Space>
        }
      />

      <DataTable<Product>
        rowKey="id"
        loading={products.isLoading}
        dataSource={products.data ?? []}
        emptyText="No products yet"
        emptyHint="Create a product to start generating QR batches."
        columns={[
          { title: 'Name', dataIndex: 'name', render: (n: string) => <span style={{ fontWeight: 550 }}>{n}</span> },
          {
            title: 'Size',
            dataIndex: 'size',
            render: (v: string | null, p: Product) =>
              v ? (
                <span style={{ fontWeight: 550 }}>{v}</span>
              ) : p.is_active ? (
                // Flagged rather than dashed: without a size, two variants of one
                // model are the same row in the QR order dropdown, and a batch
                // printed against the wrong one cannot be un-printed.
                <Tooltip title="Add a size so this product can be told apart from another size of the same model when generating QR codes.">
                  <Tag color="warning">not set</Tag>
                </Tooltip>
              ) : (
                <span style={{ color: brand.textFaint }}>—</span>
              ),
          },
          { title: 'Points', dataIndex: 'points_value', render: (v: number) => <span className="tnum">{v}</span> },
          {
            title: 'Status',
            dataIndex: 'is_active',
            render: (v: boolean) => <StatusDot status={v ? 'active' : 'inactive'} />,
          },
          { title: 'Created', dataIndex: 'created_at', render: formatDateTime },
          {
            title: '',
            align: 'right',
            render: (_v, p) => (
              <Space size="large">
                <a onClick={() => setDetailId(p.id)}>Details</a>
                <a onClick={() => openEdit(p)}>Edit</a>
                <a onClick={() => setBatchFor(p)}>Batch</a>
                <Popconfirm
                  title="Delete this product?"
                  description="Only products with no QR codes can be deleted."
                  okText="Delete"
                  okButtonProps={{ danger: true }}
                  onConfirm={() => onDelete(p)}
                >
                  <a style={{ color: '#e5648b' }}>Delete</a>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />

      <Drawer
        title={editing ? 'Edit product' : 'New product'}
        width={420}
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        extra={
          <Button type="primary" onClick={submitEditor} loading={createProduct.isPending || updateProduct.isPending}>
            Save
          </Button>
        }
      >
        <Form form={form} layout="vertical">
          <Form.Item name="name" label="Name" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="description" label="Description">
            <Input.TextArea rows={3} />
          </Form.Item>
          <Form.Item
            name="size"
            label="Size"
            tooltip="Printed on the QR tag under the product name. Free text — write it the way the shop quotes it."
          >
            <Input placeholder="72 x 36 x 6 inch" maxLength={60} />
          </Form.Item>
          <Form.Item
            name="terms"
            label="Terms & conditions (one per line)"
            tooltip="Printed at the bottom of each QR tag. Leave blank to use the default terms."
          >
            <Input.TextArea
              rows={4}
              placeholder={'This code can be scanned only once.\nMultiple scans are an offense.'}
            />
          </Form.Item>
          <Form.Item name="points_value" label="Points value" rules={[{ required: true }]}>
            <InputNumber min={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="is_active" label="Active" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Drawer>

      <Modal
        title={`Generate batch — ${[batchFor?.name, batchFor?.size].filter(Boolean).join(' · ')}`}
        open={batchFor !== null}
        onCancel={() => setBatchFor(null)}
        footer={[
          <Button key="cancel" onClick={() => setBatchFor(null)}>
            Cancel
          </Button>,
          <Button
            key="download"
            loading={createBatch.isPending}
            onClick={() => void submitBatch('download')}
          >
            Download PDF
          </Button>,
          <Button
            key="print"
            type="primary"
            loading={createBatch.isPending}
            onClick={() => void submitBatch('print')}
          >
            Generate & print
          </Button>,
        ]}
      >
        <Form form={batchForm} layout="vertical">
          <Form.Item name="quantity" label="Quantity" rules={[{ required: true }]}>
            <InputNumber min={1} max={10000} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="label" label="Label">
            <Input placeholder="e.g. Jun 2026 — SKU-A" />
          </Form.Item>
        </Form>
      </Modal>

      <ProductDetailDrawer
        productId={detailId}
        open={detailId !== null}
        onClose={() => setDetailId(null)}
      />

      <OrderDrawer
        open={orderOpen}
        onClose={() => setOrderOpen(false)}
        onExportError={() => setHistoryOpen(true)}
        products={products.data ?? []}
      />

      <BatchHistoryDrawer
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        products={products.data ?? []}
      />
    </>
  );
}
