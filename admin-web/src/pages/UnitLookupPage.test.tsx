import { App } from 'antd';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { UnitDetail } from '../api/types';
import { getUnit, listUnits } from '../api/units';
import { UnitLookupPage } from './UnitLookupPage';

vi.mock('../api/units', () => ({
  getUnit: vi.fn(),
  listUnits: vi.fn(),
  reactivateUnit: vi.fn(),
  voidUnit: vi.fn(),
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
});
