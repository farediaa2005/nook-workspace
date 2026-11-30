import { Component, inject, signal, computed, ChangeDetectorRef, OnInit, DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { LanguageService } from '../../../core/services/language.service';
import { PageHeaderComponent } from '../../../shared/components/page-header/page-header.component';
import { SearchBoxComponent } from '../../../shared/components/search-box/search-box.component';
import { PrimaryButtonComponent } from '../../../shared/components/primary-button/primary-button.component';
import { MetricCardComponent } from '../../../shared/components/metric-card/metric-card.component';
import { PaginationComponent } from '../../../shared/components/pagination/pagination.component';
import { ModalComponent } from '../../../shared/components/modal/modal.component';
import { CustomSelectComponent, SelectOption } from '../../../shared/components/custom-select/custom-select.component';

import { DetailsService } from '../../../core/services/details.service';
import { NotificationService } from '../../../core/services/notification.service';
import { AuthService } from '../../../core/services/auth.service';
import { extractApiErrorMessage } from '../../../core/utils/api-error.util';
import { DiscountRuleEngineService } from '../../../core/services/discount-rule-engine.service';
import { DiscountRule } from '../../../core/models/discount-rule.model';
import { DiscountCode } from '../../../core/models/details.model';
import { getTodayDateISO, addDaysToDateISO } from '../../../core/utils/date-time.util';
import { ConfirmDialogComponent } from '../../../shared/components/confirm-dialog/confirm-dialog.component';
import { syncTabWithUrl } from '../../../core/utils/tab-url.util';

export type { DiscountCode, DiscountRule };

@Component({
  selector: 'app-add-discount',
  standalone: true,
  imports: [ConfirmDialogComponent, 
    CommonModule,
    FormsModule,
    PageHeaderComponent,
    SearchBoxComponent,
    PrimaryButtonComponent,
    MetricCardComponent,
    PaginationComponent,
    ModalComponent,
    CustomSelectComponent
  ],
  templateUrl: './add-discount.component.html',
  styleUrl: './add-discount.component.css'
})
export class AddDiscountComponent implements OnInit {
  private langService = inject(LanguageService);
  private detailsService = inject(DetailsService);
  private notificationService = inject(NotificationService);
  discountEngine = inject(DiscountRuleEngineService);
  private cdr = inject(ChangeDetectorRef);
  private route = inject(ActivatedRoute);
  private destroyRef = inject(DestroyRef);
  private authService = inject(AuthService);
  /** Only admins manage discount codes and rules; other staff see them read-only (owner decision 2026-11-11). */
  canManage = () => this.authService.isAdmin();

  t = this.langService.t;
  isArabic = this.langService.isArabic;
  activeDiscountTab = signal<'promos' | 'auto_rules'>('promos');
  selectedDiscountCategory = signal<'promo' | 'auto_rule'>('promo');

  // Strict Date Constraint
  readonly todayDate = getTodayDateISO();

  // Master State
  discounts = signal<DiscountCode[]>([]);

  // Search & Pagination State
  searchQuery = signal<string>('');
  currentPage = signal<number>(1);
  pageSize = signal<number>(5);

  // Copy Feedback State
  copiedCode = signal<string | null>(null);

  // Modal State
  isModalOpen = signal<boolean>(false);
  isSaving = signal<boolean>(false);
  modalMode = signal<'add' | 'edit'>('add');
  editingId = signal<string | null>(null);

  // Form Controls
  formCode = signal<string>('');
  formTitle = signal<string>('');
  formType = signal<'percentage' | 'fixed'>('percentage');
  formValue = signal<number>(10);
  formScope = signal<'all' | 'students' | 'instructors' | 'packages'>('all');
  formApplicableTo = signal<number>(0);
  formApplicableToString = computed<string>(() => String(this.formApplicableTo()));
  formUsageLimit = signal<number>(100);
  formStartDate = signal<string>(getTodayDateISO());
  formExpiryDate = signal<string>('');
  formStatus = signal<'active' | 'disabled'>('active');
  formError = signal<string | null>(null);

  applicableToOptions = computed<SelectOption[]>(() => [
    { label: this.t().discWorkspaceSeatsStudents, value: '0' },
    { label: this.t().discClassroomsHallBookings, value: '1' }
  ]);

  // Validation Signals
  valueError = computed<string | null>(() => {
    const type = this.formType();
    const val = Number(this.formValue());
    if (isNaN(val)) {
      return this.t().discPleaseEnterAValidValue;
    }
    if (type === 'percentage') {
      if (val > 100) {
        return this.t().discPercentageDiscountCannotExceed100;
      }
      if (val < 1) {
        return this.t().discPercentageDiscountMustBeAt;
      }
    } else {
      if (val < 1) {
        return this.t().discDiscountAmountMustBeGreater;
      }
    }
    return null;
  });

  /** Why the save button is disabled, shown next to it. */
  formMissing = computed<string[]>(() => {
    const missing: string[] = [];
    if (this.selectedDiscountCategory() === 'auto_rule' && this.modalMode() === 'add') {
      const thresh = Number(this.autoRuleThreshold());
      const pct = Number(this.autoRulePercentage());
      if (isNaN(thresh) || thresh < 1) missing.push(this.t().locVisitThreshold1OrMore);
      if (isNaN(pct) || pct < 1 || pct > 100) missing.push(this.t().locAPercentageBetween1And);
      return missing;
    }
    if (!this.formCode().trim()) missing.push(this.t().locCode);
    if (!this.formTitle().trim()) missing.push(this.t().locTitle);
    const expiry = this.formExpiryDate();
    if (!expiry) missing.push(this.t().locExpiryDate);
    else if (expiry < this.todayDate) missing.push(this.t().locAFutureExpiryDate);
    if (this.valueError()) missing.push(this.t().locAValidDiscountValue);
    return missing;
  });

  isFormInvalid = computed<boolean>(() => {
    if (this.selectedDiscountCategory() === 'auto_rule' && this.modalMode() === 'add') {
      const thresh = Number(this.autoRuleThreshold());
      const pct = Number(this.autoRulePercentage());
      return isNaN(thresh) || thresh < 1 || isNaN(pct) || pct < 1 || pct > 100;
    }
    const code = this.formCode().trim();
    const title = this.formTitle().trim();
    const expiry = this.formExpiryDate();
    return (
      !code ||
      !title ||
      !expiry ||
      expiry < this.todayDate ||
      !!this.valueError()
    );
  });

  typeOptions = computed<SelectOption[]>(() => [
    { label: this.t().percentageType, value: 'percentage' },
    { label: this.t().fixedAmountType, value: 'fixed' }
  ]);

  scopeOptions = computed<SelectOption[]>(() => [
    { label: this.t().allServicesAndSessions, value: 'all' },
    { label: this.t().studentSessionsOnly, value: 'students' },
    { label: this.t().instructorWorkshopsOnly, value: 'instructors' },
    { label: this.t().hourPacksAndRooms, value: 'packages' }
  ]);

  // Delete Modal State
  isDeleteModalOpen = signal<boolean>(false);
  discountToDelete = signal<DiscountCode | null>(null);

  constructor() {
    // the open tab stays in the address, so a refresh keeps it
    syncTabWithUrl(this.activeDiscountTab, ['promos', 'auto_rules']);
  }

  ngOnInit(): void {
    this.loadDiscounts();
    this.discountEngine.loadRules().subscribe({
      error: (err) => this.notificationService.error((this.t().discCouldNotLoadAutomaticDiscount) + extractApiErrorMessage(err, this.t().resServerError))
    });

    this.route.queryParams.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(params => {
      if (params['openAdd'] === 'true' || params['new'] === 'true' || params['add'] === 'true') {
        setTimeout(() => this.openAddModal(), 80);
      }
    });
  }

  loadDiscounts(): void {
    this.detailsService.getDiscounts().subscribe({
      next: (list) => {
        this.discounts.set(list || []);
      },
      error: () => {
        this.discounts.set([]);
      }
    });
  }

  // Filtered List Computation
  filteredDiscounts = computed(() => {
    const q = this.searchQuery().toLowerCase().trim();
    const list = this.discounts();
    if (!q) return list;

    return list.filter(d => {
      const codeMatch = d.code.toLowerCase().includes(q);
      const titleMatch = d.title.toLowerCase().includes(q) || (d.titleEn && d.titleEn.toLowerCase().includes(q));
      const scopeMatch = d.scope.toLowerCase().includes(q);
      return codeMatch || titleMatch || scopeMatch;
    });
  });

  // KPI Computations
  activePromoCodesCount = computed(() =>
    this.discounts().filter(d => d.status === 'active').length
  );

  totalTimesUsedCount = computed(() =>
    this.discounts().reduce((sum, d) => sum + (d.usageCount || 0), 0)
  );

  // the money saved is filled in on the service's list after the codes load (from the sessions that used them)
  totalDiscountValueCount = computed(() =>
    +this.detailsService.discounts().reduce((sum, d) => sum + (d.totalDiscountSaved || 0), 0).toFixed(2)
  );

  getUsagePercent(d: DiscountCode): number {
    const count = Number(d.usageCount) || 0;
    const limit = Number(d.usageLimit) || 100;
    if (limit <= 0) return 0;
    return Math.min(100, Math.max(0, (count / limit) * 100));
  }

  // Pagination Computations
  totalPages = computed(() => Math.ceil(this.filteredDiscounts().length / this.pageSize()) || 1);

  paginatedDiscounts = computed(() => {
    const start = (this.currentPage() - 1) * this.pageSize();
    return this.filteredDiscounts().slice(start, start + this.pageSize());
  });

  startIndex = computed(() => (this.filteredDiscounts().length === 0 ? 0 : (this.currentPage() - 1) * this.pageSize() + 1));
  endIndex = computed(() => Math.min(this.currentPage() * this.pageSize(), this.filteredDiscounts().length));

  // Search input handler
  onSearchChange(query: string): void {
    this.searchQuery.set(query);
    this.currentPage.set(1);
  }

  // Pagination Handler
  setPage(page: number): void {
    if (page >= 1 && page <= this.totalPages()) {
      this.currentPage.set(page);
      this.cdr.markForCheck();
    }
  }

  // Copy Code to Clipboard
  copyCode(code: string): void {
    try {
      navigator.clipboard.writeText(code);
      this.copiedCode.set(code);
      setTimeout(() => {
        if (this.copiedCode() === code) {
          this.copiedCode.set(null);
        }
      }, 2000);
    } catch (e) {
      console.warn('Clipboard copy failed:', e);
    }
  }

  // Auto Generate Promo Code
  generateRandomCode(): void {
    const prefixes = ['NOOK', 'PROMO', 'SAVE', 'VIP', 'OFFER'];
    const prefix = prefixes[Math.floor(Math.random() * prefixes.length)];
    const num = Math.floor(10 + Math.random() * 90);
    this.formCode.set(`${prefix}${num}`);
  }

  // Modal Handlers
  openAddModal(category?: 'promo' | 'auto_rule'): void {
    this.modalMode.set('add');
    this.editingId.set(null);
    this.selectedDiscountCategory.set(category || (this.activeDiscountTab() === 'auto_rules' ? 'auto_rule' : 'promo'));
    this.formCode.set('');
    this.formTitle.set('');
    this.formType.set('percentage');
    this.formValue.set(15);
    this.formScope.set('all');
    this.formApplicableTo.set(0);
    this.formUsageLimit.set(100);
    this.formStartDate.set(getTodayDateISO());
    
    // Default 30 days expiry
    this.formExpiryDate.set(addDaysToDateISO(30));
    
    this.formStatus.set('active');
    this.formError.set(null);

    // Reset auto rule fields
    this.autoRuleType.set('VisitCountBased');
    this.autoRuleThreshold.set(20);
    this.autoRulePercentage.set(15);
    this.autoRuleNameAr.set('');
    this.autoRuleNameEn.set('');
    this.autoRuleMaxAmount.set(100);

    this.isSaving.set(false);
    this.isModalOpen.set(true);
  }

  openEditModal(discount: DiscountCode): void {
    this.modalMode.set('edit');
    this.selectedDiscountCategory.set('promo');
    this.editingId.set(discount.id);
    this.formCode.set(discount.code);
    this.formTitle.set(discount.title);
    this.formType.set(discount.type);
    this.formValue.set(discount.value);
    this.formScope.set(discount.scope);
    this.formApplicableTo.set(discount.applicableTo !== undefined ? Number(discount.applicableTo) : 0);
    this.formUsageLimit.set(discount.usageLimit || 100);
    this.formStartDate.set(discount.startDate);
    this.formExpiryDate.set(discount.expiryDate);
    this.formStatus.set(discount.status === 'disabled' ? 'disabled' : 'active');
    this.formError.set(null);
    this.isSaving.set(false);
    this.isModalOpen.set(true);
  }

  closeModal(): void {
    this.isModalOpen.set(false);
    this.isSaving.set(false);
    this.editingRuleId.set(null);
  }

  onUnifiedFormSubmit(): void {
    if (this.selectedDiscountCategory() === 'auto_rule' && this.modalMode() === 'add') {
      this.saveAutoRule();
    } else {
      this.saveDiscount();
    }
  }

  saveDiscount(): void {
    const code = this.formCode().trim().toUpperCase();
    const title = this.formTitle().trim();
    const type = this.formType();
    const value = Number(this.formValue()) || 0;
    const scope = this.formScope();
    const usageLimit = Math.max(1, Number(this.formUsageLimit()) || 100);
    const startDate = this.formStartDate();
    const expiryDate = this.formExpiryDate();
    const status = this.formStatus();

    if (!code) {
      this.formError.set(this.t().promoCodeRequired);
      return;
    }

    if (!title) {
      this.formError.set(this.t().discountTitleRequired);
      return;
    }

    if (this.valueError()) {
      this.formError.set(this.valueError());
      return;
    }

    if (!expiryDate) {
      this.formError.set(this.t().expiryDateRequired);
      return;
    }

    if (expiryDate < this.todayDate) {
      this.formError.set(this.t().expiryDateCannotBePast);
      return;
    }

    this.isSaving.set(true);
    this.formError.set(null);

    if (this.modalMode() === 'add') {
      this.detailsService.createDiscount({
        code,
        title,
        titleEn: title,
        type,
        value,
        scope,
        applicableTo: Number(this.formApplicableTo()) || 0,
        usageLimit,
        startDate: startDate || getTodayDateISO(),
        expiryDate,
        status: status as 'active' | 'disabled'
      }).subscribe({
        next: () => {
          this.isSaving.set(false);
          this.notificationService.success(
            this.t().discPromoCodeSavedSuccessfully
          );
          this.loadDiscounts();
          this.activeDiscountTab.set('promos');
          this.closeModal();
        },
        error: (err) => {
          this.isSaving.set(false);
          const msg = err?.error?.message || err?.message || (this.t().discFailedToSavePromoCode);
          this.formError.set(msg);
          this.notificationService.error(msg);
        }
      });
    } else {
      const id = this.editingId();
      if (!id) return;

      this.detailsService.updateDiscount(id, {
        title,
        titleEn: title,
        type,
        value,
        applicableTo: Number(this.formApplicableTo()) || 0,
        status: status as 'active' | 'disabled'
      }).subscribe({
        next: () => {
          this.isSaving.set(false);
          this.notificationService.success(
            this.t().discPromoCodeUpdatedSuccessfully
          );
          this.loadDiscounts();
          this.closeModal();
        },
        error: (err) => {
          this.isSaving.set(false);
          const msg = extractApiErrorMessage(err, this.t().discFailedToUpdatePromoCode);
          this.formError.set(msg);
          this.notificationService.error(msg);
        }
      });
    }
  }

  toggleStatus(discount: DiscountCode): void {
    const newStatus: 'active' | 'disabled' = discount.status === 'active' ? 'disabled' : 'active';
    this.detailsService.updateDiscount(discount.id, {
      title: discount.title,
      type: discount.type,
      value: discount.value,
      status: newStatus
    }).subscribe({
      next: () => {
        const updated = this.discounts().map(d => {
          if (d.id === discount.id) {
            return { ...d, status: newStatus };
          }
          return d;
        });
        this.discounts.set(updated);
      },
      error: (err) => this.notificationService.error(
        (this.t().discCouldNotChangeThePromo) +
        extractApiErrorMessage(err, this.t().discNotAllowedOrServerError)
      )
    });
  }

  // Delete Confirmation Handlers
  openDeleteModal(discount: DiscountCode): void {
    this.discountToDelete.set(discount);
    this.isDeleteModalOpen.set(true);
  }

  closeDeleteModal(): void {
    this.isDeleteModalOpen.set(false);
    this.discountToDelete.set(null);
  }

  confirmDelete(): void {
    const target = this.discountToDelete();
    if (target) {
      this.detailsService.deleteDiscount(target.id).subscribe({
        next: () => {
          const updated = this.discounts().filter(d => d.id !== target.id);
          this.discounts.set(updated);
          this.closeDeleteModal();

          if (this.currentPage() > this.totalPages()) {
            this.currentPage.set(Math.max(1, this.totalPages()));
          }
        },
        error: (err) => {
          this.closeDeleteModal();
          this.notificationService.error(
            (this.t().discCouldNotDeleteTheDiscount) +
            extractApiErrorMessage(err, this.t().resServerError)
          );
        }
      });
    }
  }

  getScopeLabel(scope: 'all' | 'students' | 'instructors' | 'packages'): string {
    if (this.isArabic()) {
      switch (scope) {
        case 'students': return 'الطلاب والجلسات';
        case 'instructors': return 'المحاضرين والورش';
        case 'packages': return 'باقات الساعات والقاعات';
        default: return 'جميع الخدمات';
      }
    } else {
      switch (scope) {
        case 'students': return 'Students & Sessions';
        case 'instructors': return 'Instructors & Workshops';
        case 'packages': return 'Hour Packs & Rooms';
        default: return 'All Workspace Services';
      }
    }
  }

  getModalTitle(): string {
    if (this.modalMode() === 'edit') {
      return this.t().discEditPromoCodeDetails;
    }
    return this.selectedDiscountCategory() === 'promo'
      ? (this.t().discCreateNewPromoCode)
      : (this.editingRuleId() ? this.t().discEditRule : this.t().discCreateAutomaticDiscountRule);
  }

  // ----------------------------------------------------
  // Dynamic Milestone Rule Builder (Item 16)
  // ----------------------------------------------------
  autoRules = this.discountEngine.rules;
  isAutoRuleModalOpen = signal(false);
  autoRuleType = signal<'VisitCountBased' | 'HoursBased'>('VisitCountBased');
  autoRuleThreshold = signal(20);
  autoRulePercentage = signal(15);
  autoRuleNameAr = signal('');
  autoRuleNameEn = signal('');
  autoRuleMaxAmount = signal(100);

  /** The rule being edited, or null when adding (QA: rules had no edit button, only delete). */
  editingRuleId = signal<string | null>(null);

  openAddAutoRuleModal(): void {
    this.editingRuleId.set(null);
    this.openAddModal('auto_rule');
  }

  openEditAutoRule(rule: DiscountRule): void {
    this.openAddModal('auto_rule');
    this.editingRuleId.set(rule.id);
    this.autoRuleType.set(rule.ruleType === 'HoursBased' ? 'HoursBased' : 'VisitCountBased');
    this.autoRuleThreshold.set(rule.thresholdValue);
    this.autoRulePercentage.set(rule.discountPercentage);
    this.autoRuleMaxAmount.set(rule.maxDiscountAmount ?? 100);
    this.autoRuleNameAr.set(rule.nameAr || '');
    this.autoRuleNameEn.set(rule.nameEn || '');
  }

  closeAddAutoRuleModal(): void {
    this.closeModal();
  }

  saveAutoRule(): void {
    const type = this.autoRuleType();
    const thresh = Math.max(1, Number(this.autoRuleThreshold()) || 1);
    const pct = Math.min(100, Math.max(1, Number(this.autoRulePercentage()) || 5));
    const nameAr = this.autoRuleNameAr().trim() || (type === 'VisitCountBased' ? `خصم بعد ${thresh} زيارة (${pct}%)` : `خصم بعد ${thresh} ساعة دراسة (${pct}%)`);
    const nameEn = this.autoRuleNameEn().trim() || (type === 'VisitCountBased' ? `Milestone: ${thresh} Visits (${pct}%)` : `Milestone: ${thresh} Study Hours (${pct}%)`);

    this.isSaving.set(true);
    const fields = {
      nameAr,
      nameEn,
      ruleType: type,
      thresholdValue: thresh,
      discountPercentage: pct,
      maxDiscountAmount: this.autoRuleMaxAmount() || 100,
    };
    const editingId = this.editingRuleId();
    const save$ = editingId
      ? this.discountEngine.updateRule(editingId, fields)
      : this.discountEngine.addRule({ ...fields, isRecurringMilestone: true, applicableTo: 'All', isActive: true });
    save$.subscribe({
      next: () => {
        this.isSaving.set(false);
        this.notificationService.success(editingId ? this.t().discRuleUpdated : this.t().discAutomaticDiscountRuleCreatedSuccessfully);
        this.editingRuleId.set(null);
        this.activeDiscountTab.set('auto_rules');
        this.closeModal();
      },
      error: (err) => {
        this.isSaving.set(false);
        ((err) => this.notificationService.error((this.t().discCouldNotSaveTheRule) + extractApiErrorMessage(err, this.t().resServerError)))(err);
      }
    });
  }

  toggleAutoRule(id: string): void {
    this.discountEngine.toggleRule(id).subscribe({
      next: () => this.notificationService.success(this.t().discRuleStatusUpdated),
      error: (err) => this.notificationService.error((this.t().discCouldNotUpdateTheRule) + extractApiErrorMessage(err, this.t().resServerError))
    });
  }

  deleteAutoRule(id: string): void {
    this.discountEngine.deleteRule(id).subscribe({
      next: () => this.notificationService.success(this.t().discRuleDeleted),
      error: (err) => this.notificationService.error((this.t().discCouldNotDeleteTheRule) + extractApiErrorMessage(err, this.t().resServerError))
    });
  }
}
