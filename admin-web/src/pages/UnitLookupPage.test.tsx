import { App } from 'antd';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { UnitDetail } from '../api/types';
import { downloadUnitPdf, getUnit, listUnits } from '../api/units';
import { downloadBlob, printBlob } from '../lib/format';
import { UnitLookupPage } from './UnitLookupPage';

vi.mock('../api/units', () => ({
  downloadUnitPdf: vi.fn(),
  getUnit: vi.fn(),
  listUnits: vi.fn(),
  reactivateUnit: vi.fn(),
  voidUnit: vi.fn(),
}));

vi.mock('../lib/format', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/format')>()),
  downloadBlob: vi.fn(),
  printBlob: vi.fn(),
}));

const older: UnitDetail = {
  id: 'older-unit',
  token: 'ABCDEFGHB8T3P2XR',
  status: 'void',
  product_id: 'product',
  product_name: 'Test mattress',
  batch_id: 'older-batch',
  created_at: '2026-10-01T00:00:00Z',
  claimed_by_user_id: null,
  claimed_by_name: null,
  claimed_by_phone: null,
  claimed_at: null,
  history: [],
};

const newer: UnitDetail = {
  ...older,
  id: 'newer-unit',
  token: '0000B8T3P2XR9999',
  status: 'active',
  created_at: '2026-11-01T00:00:00Z',
};

async function search(query: string) {
  const user = userEvent.setup();
  render(
    <App>
      <UnitLookupPage />
    </App>,
  );
  await user.type(screen.getByRole('searchbox', { name: 'QR code or fragment' }), query);
  await user.click(screen.getByRole('button', { name: 'Look up' }));
  return user;
}

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

beforeEach(() => {
  vi.resetAllMocks();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('QR Lookup', () => {
  it('opens the original unit from a unique, spaced lowercase suffix', async () => {
    vi.mocked(listUnits).mockResolvedValue([older]);
    vi.mocked(getUnit).mockResolvedValue(older);

    await search('b 8 t 3 p 2 x r');

    expect(await screen.findByText('QR unit')).toBeInTheDocument();
    expect(listUnits).toHaveBeenCalledWith({ q: 'b8t3p2xr' });
    expect(getUnit).toHaveBeenCalledWith(older.token);
  });

  it('offers a choice when several QR codes contain the fragment', async () => {
    vi.mocked(listUnits).mockResolvedValue([older, newer]);
    vi.mocked(getUnit).mockResolvedValue(newer);

    const user = await search('B8T3P2XR');
    expect(await screen.findByRole('button', { name: older.token })).toBeVisible();
    expect(getUnit).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: newer.token }));

    expect(await screen.findByText('QR unit')).toBeInTheDocument();
    expect(getUnit).toHaveBeenCalledWith(newer.token);
  });

  it('prints and downloads a PDF of the selected QR alone', async () => {
    const pdf = new Blob(['%PDF'], { type: 'application/pdf' });
    vi.mocked(listUnits).mockResolvedValue([older, newer]);
    vi.mocked(getUnit).mockResolvedValue(newer);
    vi.mocked(downloadUnitPdf).mockResolvedValue(pdf);

    const user = await search('b8t3p2xr');
    await user.click(await screen.findByRole('button', { name: newer.token }));
    await user.click(await screen.findByRole('button', { name: 'Print' }));
    expect(printBlob).toHaveBeenCalledWith(pdf);

    await user.click(screen.getByRole('button', { name: 'Download PDF' }));
    expect(downloadBlob).toHaveBeenCalledWith(pdf, `qr-${newer.id}.pdf`);
    expect(vi.mocked(downloadUnitPdf).mock.calls).toEqual([[newer.id], [newer.id]]);
  });
});
