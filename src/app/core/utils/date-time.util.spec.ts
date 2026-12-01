import { describe, it, expect } from 'vitest';
import { parseIsoToLocalDateObj } from './date-time.util';

describe('parseIsoToLocalDateObj (server times are UTC)', () => {
  it('reads a server time without a zone as UTC (QA 0.2: shift elapsed time was 2 hours too long)', () => {
    expect(parseIsoToLocalDateObj('2026-11-28T13:16:00').getTime()).toBe(Date.UTC(2026, 10, 28, 13, 16));
  });

  it('keeps a time that already has a zone', () => {
    expect(parseIsoToLocalDateObj('2026-11-28T15:16:00+02:00').getTime()).toBe(Date.UTC(2026, 10, 28, 13, 16));
    expect(parseIsoToLocalDateObj('2026-11-28T13:16:00Z').getTime()).toBe(Date.UTC(2026, 10, 28, 13, 16));
  });
});
