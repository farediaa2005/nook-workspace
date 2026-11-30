import { Component, computed, inject, signal, OnInit } from '@angular/core';
import { WorkspaceService } from '../../../core/services/workspace.service';
import { CommonModule } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { LanguageService } from '../../../core/services/language.service';
import { CateringService } from '../../../core/services/catering.service';
import { CafeSalesService } from '../../../core/services/cafe-sales.service';
import { CategoryRevenue, TopSellingProduct } from '../../../core/models/catering.model';
import { CateringPosModalComponent } from '../components/catering-pos-modal/catering-pos-modal.component';
import { PageHeaderComponent } from '../../../shared/components/page-header/page-header.component';
import { syncTabWithUrl } from '../../../core/utils/tab-url.util';
import { resolveImageUrl } from '../../../core/utils/image-url.util';

type TimeFilterPeriod = 'today' | 'week' | 'month';

@Component({
  selector: 'app-product-graph',
  standalone: true,
  imports: [PageHeaderComponent, CommonModule, RouterLink, CateringPosModalComponent],
  templateUrl: './product-graph.component.html',
  styleUrl: './product-graph.component.css'
})
export class ProductGraphComponent implements OnInit {
  private workspaceForCatering = inject(WorkspaceService);
  private router = inject(Router);
  private langService = inject(LanguageService);
  private cateringService = inject(CateringService);
  /** Figures for the chosen period, read from the server (shift items + session orders) */
  private cafe = inject(CafeSalesService);

  protected readonly Math = Math;
  t = this.langService.t;
  isArabic = this.langService.isArabic;

  // Time filter state
  selectedPeriod = signal<TimeFilterPeriod>('today');
  isPosModalOpen = signal<boolean>(false);

  constructor() {
    // the open tab stays in the address, so a refresh keeps it
    syncTabWithUrl(this.selectedPeriod, ['today', 'week', 'month'], { key: 'period' });
  }

  ngOnInit(): void {
    // Product sales include items ordered in open sessions
    this.workspaceForCatering.syncActiveSessionsCatering();
    this.cateringService.getProducts().subscribe({
      next: () => this.cafe.load(this.selectedPeriod()),
      error: () => this.cafe.load(this.selectedPeriod()),
    });
  }

  navigateToInventory(): void {
    this.router.navigate(['/catering/show-products']);
  }

  openPosModal(): void {
    this.isPosModalOpen.set(true);
  }

  closePosModal(): void {
    this.isPosModalOpen.set(false);
  }

  // Figures for the selected period (server data, survives a refresh)
  readonly loading = this.cafe.loading;
  totalRevenue = this.cafe.totalRevenue;

  popularItem = computed(() => {
    const top = this.cafe.byProduct()[0];
    return top ? { name: top.name, nameAr: top.name, unitsSold: top.qty } : { name: '-', nameAr: '-', unitsSold: 0 };
  });

  avgOrderValue = this.cafe.avgOrderValue;

  // Top products for the period
  topProducts = computed<TopSellingProduct[]>(() => {
    const products = this.cateringService.products();
    return this.cafe.byProduct().slice(0, 10).map((p, i) => {
      // the product's photo from the menu, like on the products page
      const prod = products.find(x => x.name.trim().toLowerCase() === p.name.trim().toLowerCase());
      return { rank: i + 1, name: p.name, nameAr: p.name, category: p.category, categoryAr: p.category, icon: 'coffee', qty: p.qty, revenue: p.revenue, image: resolveImageUrl(prod?.image) || undefined };
    });
  });

  /** Product photos that failed to load (shown as the icon instead). */
  failedImages = signal<Set<string>>(new Set());
  onImageError(name: string): void {
    this.failedImages.update(s => new Set(s).add(name));
  }

  // Revenue per category for the period
  categoryRevenue = computed<CategoryRevenue[]>(() => {
    const cats = this.cafe.byCategory();
    const max = cats.reduce((m, c) => Math.max(m, c.amount), 0);
    return cats.map((c) => ({ category: c.category, categoryAr: c.category, amount: c.amount, maxAmount: max, percentage: max ? Math.round((c.amount / max) * 100) : 0 }));
  });

  categoryColors: string[] = [
    '#f5b921', // Gold / Yellow
    '#3b82f6', // Blue
    '#a855f7', // Purple
    '#10b981', // Emerald Green
    '#f97316', // Orange
    '#ec4899', // Pink
    '#06b6d4'  // Cyan
  ];

  getCategoryColor(category: string, idx: number): string {
    if (!category) return this.categoryColors[idx % this.categoryColors.length];
    const c = category.toLowerCase().trim();
    if (c.includes('snack') || c.includes('سناكس') || c.includes('مخبوزات')) return '#f5b921';
    if (c.includes('beverag') || c.includes('عصائر') || c.includes('مشروب')) return '#3b82f6';
    if (c.includes('coffee') || c.includes('قهوة') || c.includes('هوت')) return '#a855f7';
    if (c.includes('meal') || c.includes('وجبات') || c.includes('سندوتش')) return '#10b981';
    if (c.includes('merch') || c.includes('ميرش') || c.includes('nook')) return '#f97316';
    return this.categoryColors[idx % this.categoryColors.length];
  }

  chartYAxisMax = computed(() => {
    const cats = this.categoryRevenue();
    const maxAmount = cats.reduce((m, c) => Math.max(m, c.amount), 0);
    if (maxAmount <= 0) return 100;
    // Add at least 25% padding headroom so the tallest bar never overflows the Y-axis
    const withHeadroom = maxAmount * 1.25;
    if (withHeadroom <= 100) return 100;
    if (withHeadroom <= 200) return 200;
    if (withHeadroom <= 500) return Math.ceil(withHeadroom / 50) * 50;
    return Math.ceil(withHeadroom / 100) * 100;
  });

  // Payment breakdown data for donut chart
  paymentBreakdown = this.cafe.paymentBreakdown;

  // Real SVG Donut Chart Calculation (Circumference = 2 * PI * 60 ≈ 377)
  readonly donutCircumference = 377;

  donutCardDash = computed(() => {
    const p = this.paymentBreakdown();
    if (p.totalTxns === 0) return `0 ${this.donutCircumference}`;
    const len = Math.round((p.cardPercent / 100) * this.donutCircumference);
    return `${len} ${this.donutCircumference - len}`;
  });

  donutAppDash = computed(() => {
    const p = this.paymentBreakdown();
    if (p.totalTxns === 0) return `0 ${this.donutCircumference}`;
    const len = Math.round((p.appPercent / 100) * this.donutCircumference);
    return `${len} ${this.donutCircumference - len}`;
  });

  donutAppOffset = computed(() => {
    const p = this.paymentBreakdown();
    if (p.totalTxns === 0) return 0;
    const cardLen = Math.round((p.cardPercent / 100) * this.donutCircumference);
    return -cardLen;
  });

  donutCashDash = computed(() => {
    const p = this.paymentBreakdown();
    if (p.totalTxns === 0) return `0 ${this.donutCircumference}`;
    const len = Math.round((p.cashPercent / 100) * this.donutCircumference);
    return `${len} ${this.donutCircumference - len}`;
  });

  donutCashOffset = computed(() => {
    const p = this.paymentBreakdown();
    if (p.totalTxns === 0) return 0;
    const cardLen = Math.round((p.cardPercent / 100) * this.donutCircumference);
    const appLen = Math.round((p.appPercent / 100) * this.donutCircumference);
    return -(cardLen + appLen);
  });

  setPeriod(period: TimeFilterPeriod): void {
    this.selectedPeriod.set(period);
    this.cafe.load(period);
  }

  /** After a sale from this page's cafe screen, re-read the figures from the server. */
  onSaleCompleted(): void {
    setTimeout(() => this.cafe.load(this.selectedPeriod()), 800);
  }
}
