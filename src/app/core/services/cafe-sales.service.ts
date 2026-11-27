import { Injectable, computed, inject, signal } from '@angular/core';
import { Observable, catchError, forkJoin, map, of, switchMap } from 'rxjs';
import { ShiftApiService } from './api/shift-api.service';
import { WorkspaceApiService } from './api/workspace-api.service';
import { ClassroomApiService } from './api/classroom-api.service';
import { CateringService } from './catering.service';
import { CafeSaleApiService, CafeSalesStatsDto } from './api/cafe-sale-api.service';
import { parseCafeSaleDescription } from '../utils/cafe-sale.util';

export type CafePeriod = 'today' | 'week' | 'month';

/** One product line of a cafe sale, as the server recorded it. */
export interface CafeSaleLine {
  at: string;              // ISO date-time of the sale
  name: string;
  productId?: string;
  category: string;
  quantity: number;
  revenue: number;
  /** 1 cash, 2 Vodafone, 3 InstaPay, 4 Fawry; 0 = charged with the session */
  payWay: number;
  /** one order = one direct sale or one session */
  orderKey: string;
  source: 'pos' | 'session' | 'room';
}

/**
 * Cafe statistics for a chosen period, all from the server:
 *  - direct sales: GET /api/CafeSales/stats (the backend's sales table, added after the QA report)
 *  - session orders: the catering of workspace sessions and classroom sessions in the period
 *    (the stats endpoint counts direct sales only)
 *  - direct sales recorded before that endpoint existed, as shift lines "بيع مباشر: name ×qty"
 * Before, the figures came from this browser's memory only, so a refresh reset them to 0 and the
 * "today / week / month" switch changed nothing (QA).
 */
@Injectable({ providedIn: 'root' })
export class CafeSalesService {
  private readonly shiftApi = inject(ShiftApiService);
  private readonly workspaceApi = inject(WorkspaceApiService);
  private readonly classroomApi = inject(ClassroomApiService);
  private readonly catering = inject(CateringService);
  private readonly cafeSaleApi = inject(CafeSaleApiService);

  /** the server's figures for direct sales in the period */
  readonly serverStats = signal<CafeSalesStatsDto | null>(null);

  readonly lines = signal<CafeSaleLine[]>([]);
  readonly loading = signal(false);
  readonly period = signal<CafePeriod>('today');

  /** First day of the period (local date, YYYY-MM-DD). */
  static periodStart(period: CafePeriod, now = new Date()): string {
    const d = new Date(now);
    if (period === 'week') d.setDate(d.getDate() - 6);
    if (period === 'month') d.setDate(1);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }

  /** A session that was checked out: status 2 (Left) or its name. */
  private static isClosed(status: unknown): boolean {
    return Number(status) === 2 || /^(left|closed|completed|checked_?out)$/i.test(String(status ?? ''));
  }

  private static localDay(iso?: string | null): string {
    if (!iso) return '';
    const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
    if (isNaN(d.getTime())) return iso.slice(0, 10);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }

  load(period: CafePeriod = this.period()): void {
    this.period.set(period);
    this.loading.set(true);
    const from = CafeSalesService.periodStart(period);
    const productsByName = new Map(this.catering.products().map((p) => [p.name.trim().toLowerCase(), p]));
    const productsById = new Map(this.catering.products().map((p) => [p.id, p]));
    const categoryOf = (name: string, id?: string) =>
      (id && productsById.get(id)?.category) || productsByName.get(name.trim().toLowerCase())?.category || '';

    // 1. Direct sales: shift items in the period
    const direct$: Observable<CafeSaleLine[]> = this.shiftApi.getShifts().pipe(
      catchError(() => of([])),
      map((shifts) => shifts.filter((s) => CafeSalesService.localDay(s.date || s.timeFrom) >= from || !s.timeTo)),
      switchMap((shifts) => (shifts.length ? forkJoin(shifts.map((s) => this.shiftApi.getShiftById(s.id).pipe(catchError(() => of(null))))) : of([]))),
      map((details) => {
        const out: CafeSaleLine[] = [];
        for (const sh of details) {
          for (const it of sh?.items || []) {
            const desc = (it as { item?: string }).item || it.description || '';
            const items = parseCafeSaleDescription(desc);
            if (!items.length) continue;
            const at = it.createdAt || sh?.date || '';
            if (CafeSalesService.localDay(at) < from) continue;
            const total = Number((it as { cost?: number }).cost ?? it.amount ?? 0);
            // the item holds the sale total; split it over the products by their price × quantity
            const weights = items.map((i) => (productsByName.get(i.name.toLowerCase())?.sellingPrice || 1) * i.quantity);
            const sum = weights.reduce((a, b) => a + b, 0) || 1;
            items.forEach((i, k) => out.push({
              at, name: i.name, category: categoryOf(i.name), quantity: i.quantity,
              revenue: +(total * weights[k] / sum).toFixed(2), payWay: Number(it.payWay || 1),
              orderKey: `pos:${it.id}`, source: 'pos',
            }));
          }
        }
        return out;
      }),
    );

    // 2. Orders added to workspace and classroom sessions in the period
    const sessionLines = (kind: 'session' | 'room', list$: Observable<{ id: string; date?: string | null; timeFrom?: string | null; cateringTotal?: number | null; payWay?: unknown; status?: unknown }[]>, items: (id: string) => Observable<{ productId?: string; productName?: string; name?: string; quantity: number; cost?: number; totalPrice?: number }[]>) =>
      list$.pipe(
        catchError(() => of([])),
        // only sessions that were checked out (status Left): orders of a session still running are not
        // income yet — the customer may cancel or not pay (QA: the figures rose before checkout)
        map((list) => list.filter((s) => CafeSalesService.isClosed(s.status) && Number(s.cateringTotal || 0) > 0 && CafeSalesService.localDay(s.date || s.timeFrom) >= from)),
        switchMap((list) => (list.length ? forkJoin(list.map((s) => items(s.id).pipe(catchError(() => of([])), map((rows) => ({ s, rows }))))) : of([]))),
        map((groups) => groups.flatMap(({ s, rows }) => rows.map((r) => {
          const name = r.productName || r.name || productsById.get(r.productId || '')?.name || '';
          return {
            at: s.timeFrom || s.date || '', name, productId: r.productId, category: categoryOf(name, r.productId),
            quantity: Number(r.quantity || 0), revenue: Number(r.cost ?? r.totalPrice ?? 0), payWay: Number(s.payWay || 0),
            orderKey: `${kind}:${s.id}`, source: kind,
          } as CafeSaleLine;
        }))),
      );
    const ws$ = sessionLines('session', this.workspaceApi.getSessions({ DateFrom: from, PageSize: 1000 }), (id) => this.workspaceApi.getCateringItems(id));
    const cls$ = sessionLines('room', this.classroomApi.getClassrooms({ DateFrom: from, PageSize: 1000 }), (id) => this.classroomApi.getCateringItems(id));

    // The server stores sale times in UTC: send the local period's start and end as UTC moments, so a sale
    // just after local midnight lands on the right day and today is included up to now.
    const [fy, fm, fd] = from.split('-').map(Number);
    const fromUtc = new Date(fy, fm - 1, fd).toISOString();
    const endOfToday = new Date(); endOfToday.setHours(23, 59, 59, 0);
    const stats$ = this.cafeSaleApi.getStats(fromUtc, endOfToday.toISOString()).pipe(catchError(() => of(null)));

    forkJoin([direct$, ws$, cls$, stats$]).subscribe({
      next: ([a, b, c, st]) => {
        this.serverStats.set(st);
        this.lines.set([...a, ...b, ...c].filter((l) => l.quantity > 0 && l.name));
        this.loading.set(false);
      },
      error: () => this.loading.set(false),
    });
  }

  // ---- figures for the period ----
  readonly totalRevenue = computed(() => +(this.lines().reduce((s, l) => s + l.revenue, 0) + Number(this.serverStats()?.totalRevenue || 0)).toFixed(2));
  readonly orderCount = computed(() => new Set(this.lines().map((l) => l.orderKey)).size + Number(this.serverStats()?.salesCount || 0));
  readonly avgOrderValue = computed(() => (this.orderCount() ? +(this.totalRevenue() / this.orderCount()).toFixed(2) : 0));

  readonly byProduct = computed(() => {
    const m = new Map<string, { name: string; category: string; qty: number; revenue: number }>();
    const products = this.catering.products();
    const rows = [
      ...this.lines().map((l) => ({ name: l.name, category: l.category, qty: l.quantity, revenue: l.revenue })),
      ...(this.serverStats()?.byProduct || []).map((p) => {
        const prod = products.find((x) => x.id === p.productId) || products.find((x) => x.name === p.productName);
        return { name: p.productName || prod?.name || '', category: prod?.category || '', qty: Number(p.quantity || 0), revenue: Number(p.revenue || 0) };
      }),
    ].filter((r) => r.name && r.qty > 0);
    for (const r of rows) {
      const k = r.name.trim().toLowerCase();
      const e = m.get(k) || { name: r.name, category: r.category, qty: 0, revenue: 0 };
      if (!e.category && r.category) e.category = r.category;
      e.qty += r.qty; e.revenue += r.revenue;
      m.set(k, e);
    }
    return [...m.values()].map((e) => ({ ...e, revenue: +e.revenue.toFixed(2) })).sort((a, b) => b.revenue - a.revenue);
  });

  readonly byCategory = computed(() => {
    const m = new Map<string, number>();
    for (const p of this.byProduct()) m.set(p.category || '—', (m.get(p.category || '—') || 0) + p.revenue);
    return [...m.entries()].map(([category, amount]) => ({ category, amount: +amount.toFixed(2) })).sort((a, b) => b.amount - a.amount);
  });

  /** Share of orders by how they were paid: cash, wallets (Vodafone / InstaPay / Fawry), charged with a session. */
  readonly paymentBreakdown = computed(() => {
    const orders = new Map<string, number>();
    for (const l of this.lines()) orders.set(l.orderKey, l.payWay);
    let cash = 0, wallet = 0, session = 0;
    for (const p of orders.values()) { if (p === 1) cash++; else if (p >= 2 && p <= 4) wallet++; else session++; }
    // server direct sales by payment name: "Cash", "VodafoneCash", "InstaPay", "Fawry"
    for (const p of this.serverStats()?.byPayment || []) {
      const n = Number(p.salesCount || 0);
      if (/^cash$/i.test(String(p.payWay)) || String(p.payWay) === '1') cash += n; else wallet += n;
    }
    const total = cash + wallet + session;
    const pct = (n: number) => (total ? Math.round((n / total) * 100) : 0);
    return { totalTxns: total, cashPercent: pct(cash), appPercent: pct(wallet), cardPercent: pct(session) };
  });

  /** Sold quantity and revenue per product name for the period (products table). */
  readonly salesFor = (name: string) => this.byProduct().find((p) => p.name.trim().toLowerCase() === name.trim().toLowerCase()) || { qty: 0, revenue: 0 };
}
