import { describe, it, expect } from 'vitest';
import { drawerCash, localDrawerCash } from './shift-balance.util';
import { ShiftRecord } from '../models/shift.model';

// The open shift of 2026-12-01 (audit SHF-01): cash revenue 232, Vodafone 1000, InstaPay 50,
// cash expenses 60, cash wallet top-ups 27.5. The screen counted 172, the server 199.5.
const shift = (extra: Partial<ShiftRecord> = {}): ShiftRecord => ({
  id: 'S', staffName: 'TEST', staffEmail: '', role: 'Staff', status: 'active',
  initialCashDrawer: 0, startVodafoneCash: 0, startInstapay: 0, startFawry: 0,
  workspaceRevenue: 32, classroomRevenue: 100, packageRevenue: 1000, canteenRevenue: 150, otherIncome: 0,
  adminExpenses: 60, vodafoneCashInside: 1000, vodafoneCashOutside: 0, instapayCashInside: 50,
  instapayCashOutside: 0, fawryCashInside: 0, fawryCashOutside: 0, walletTopUps: 27.5,
  totalRevenue: 1282, transactionsCount: 0, transactions: [],
  ...extra,
} as unknown as ShiftRecord);

describe('drawerCash (SHF-01: the open shift shows the server\'s drawer number)', () => {
  it('the local sum misses the wallet top-ups (the old number on the screen)', () => {
    expect(localDrawerCash(shift())).toBe(172);
  });

  it('uses the server\'s expectedCash when it is loaded', () => {
    const s = shift({ serverExpectedCash: 199.5 });
    s.serverCashBase = localDrawerCash(s);
    expect(drawerCash(s)).toBe(199.5);
  });

  it('adds a cash sale made on this screen after the load, until the next reload', () => {
    const loaded = shift({ serverExpectedCash: 199.5 });
    loaded.serverCashBase = localDrawerCash(loaded);
    const afterSale = { ...loaded, canteenRevenue: 150 + 30 }; // +30 cash, not yet reloaded
    expect(drawerCash(afterSale)).toBe(229.5);
  });

  it('falls back to the local sum when the server sent no expectedCash', () => {
    expect(drawerCash(shift())).toBe(172);
  });
});
