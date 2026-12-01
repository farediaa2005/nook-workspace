import { describe, it, expect, afterEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { InvoiceService } from './invoice.service';
import { AuthService } from './auth.service';
import { LanguageService } from './language.service';
import { InvoiceData } from '../models/invoice.model';
import { escapeHtml } from '../utils/html-escape.util';

/** Builds the invoice and returns the HTML it would write into the print window. */
async function printedHtml(data: InvoiceData): Promise<string> {
  TestBed.configureTestingModule({ providers: [{ provide: AuthService, useValue: {} }] });
  await TestBed.inject(LanguageService).preloadAll();
  const service = TestBed.inject(InvoiceService);
  let html = '';
  const fakeWindow = {
    document: { open: () => undefined, write: (h: string) => { html = h; }, close: () => undefined },
    focus: () => undefined, print: () => undefined, close: () => undefined, addEventListener: () => undefined,
  };
  vi.spyOn(window, 'open').mockReturnValue(fakeWindow as unknown as Window);
  service.printInvoice(data);
  return html;
}

const base: InvoiceData = {
  invoiceNumber: 'INV-TEST-1', issueDate: '2026-12-01', clientType: 'Student', clientName: 'TEST',
  roomOrDesk: 'Room', checkInTime: '01:00 PM', checkOutTime: '02:00 PM', durationFormatted: '1',
  lineItems: [], subtotal: 0, discountAmount: 0, cateringAmount: 0, printingAmount: 0, taxAmount: 0,
  finalTotal: 0, paymentMethod: 'cash', amountReceived: 0, changeDue: 0, cashierName: 'TEST',
} as InvoiceData;

describe('InvoiceService (SEC-01: names cannot inject HTML into the printed invoice)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('escapes the special characters', () => {
    expect(escapeHtml(`<img src=x onerror="a('b')">&`)).toBe('&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;');
  });

  it('writes a name with a tag as text, not as HTML', async () => {
    const html = await printedHtml({ ...base, clientName: '<img src=x onerror=alert(1)>', activity: '<script>x()</script>' });
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<script>x()');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('escapes product names in the drinks list too', async () => {
    const html = await printedHtml({
      ...base,
      cateringItemsBreakdown: [{ name: '<b>Tea</b>', quantity: 1, unitPrice: 10, totalPrice: 10 }],
      lineItems: [{ description: '<i>Room</i>', quantity: 1, unitPrice: 10, totalPrice: 10 }],
    } as InvoiceData);
    expect(html).not.toContain('<b>Tea</b>');
    expect(html).not.toContain('<i>Room</i>');
  });
});
