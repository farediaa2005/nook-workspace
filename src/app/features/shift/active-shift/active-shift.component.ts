import { Component, inject, signal, computed, OnInit, DestroyRef } from '@angular/core';
import { localizeMeridiem } from '../../../core/utils/date-time.util';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { extractApiErrorMessage } from '../../../core/utils/api-error.util';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, ActivatedRoute, RouterLink } from '@angular/router';
import { ShiftService } from '../../../core/services/shift.service';
import { LanguageService } from '../../../core/services/language.service';
import { WorkspaceService } from '../../../core/services/workspace.service';
import { EndOfShiftModalComponent } from '../../../shared/components/end-of-shift-modal/end-of-shift-modal.component';
import { CustomSelectComponent, SelectOption } from '../../../shared/components/custom-select/custom-select.component';

import { AuthService } from '../../../core/services/auth.service';
import { PageHeaderComponent } from '../../../shared/components/page-header/page-header.component';
import { SearchBoxComponent } from '../../../shared/components/search-box/search-box.component';

@Component({
  selector: 'app-active-shift',
  imports: [PageHeaderComponent, CommonModule, FormsModule, RouterLink, EndOfShiftModalComponent, CustomSelectComponent, SearchBoxComponent],
  templateUrl: './active-shift.component.html',
  styleUrl: './active-shift.component.css'
})
export class ActiveShiftComponent implements OnInit {
  private shiftService = inject(ShiftService);
  private langService = inject(LanguageService);
  private workspaceService = inject(WorkspaceService);
  private authService = inject(AuthService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private destroyRef = inject(DestroyRef);

  t = this.langService.t;
  tf = this.langService.tf;
  isArabic = this.langService.isArabic;
  hasActiveShift = this.shiftService.hasActiveShift;
  isLoading = this.shiftService.isLoading;
  isAdmin = computed(() => this.authService.isAdmin());

  // Edit Shift Time (Item 7 - Admin Only)
  showEditShiftModal = signal<boolean>(false);
  editStartTimeInput = signal<string>('');
  isSavingShiftTime = signal<boolean>(false);

  ngOnInit(): void {
    this.shiftService.fetchCurrentShiftFromApi();

    this.route.queryParams.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(params => {
      if (params['openClose'] === 'true' || params['close'] === 'true') {
        setTimeout(() => this.openCloseShiftModal(), 80);
      }
    });
  }

  // Metadata signals
  staffName = this.shiftService.activeStaffName;
  staffAvatar = this.shiftService.activeStaffAvatar;
  shiftStartTime = this.shiftService.shiftStartTime;
  /** start time in the UI language (the stored value keeps ص/م) */
  shiftStartTimeDisplay = computed(() => localizeMeridiem(this.shiftService.shiftStartTime(), this.isArabic()));
  shiftStartDate = this.shiftService.shiftStartDate;
  isShiftStartedToday = this.shiftService.isShiftStartedToday;
  shiftDuration = this.shiftService.shiftDuration;

  // 4 Payment Channels Signals
  openingCash = this.shiftService.openingCash;
  expectedCash = this.shiftService.expectedCash;
  vodafoneTotal = this.shiftService.vodafoneTotal;
  vodafoneInside = this.shiftService.vodafoneInside;
  vodafoneOutside = this.shiftService.vodafoneOutside;
  instapayTotal = this.shiftService.instapayTotal;
  instapayInside = this.shiftService.instapayInside;
  instapayOutside = this.shiftService.instapayOutside;
  fawryTotal = this.shiftService.fawryTotal;
  totalFinancialBalance = this.shiftService.totalFinancialBalance;
  adminFund = computed(() => this.shiftService.currentShift()?.adminFund ?? 0);

  // Operational Category Revenues
  workspaceCash = this.shiftService.workspaceCash;
  classroomCash = this.shiftService.classroomCash;
  packageCash = this.shiftService.packageCash;
  cateringCash = this.shiftService.cateringCash;
  otherIncome = this.shiftService.otherIncome;
  walletTopUps = this.shiftService.walletTopUps;
  walletPaidRevenue = this.shiftService.walletPaidRevenue;
  adminExpenses = this.shiftService.adminExpenses;
  posReceipts = this.shiftService.posReceipts;

  // Transaction Ledger, Search & Filter (Items 34, 35, 37)
  transactions = this.shiftService.transactions;
  selectedPaymentFilter = signal<string>('all');
  searchQuery = signal<string>('');

  paymentFilterOptions = computed<SelectOption[]>(() => [
    { label: this.t().allPaymentChannels, value: 'all' },
    { label: this.t().cashTillName, value: 'cash' },
    { label: this.t().vodafoneCashName, value: 'vodafone' },
    { label: this.t().instapayName, value: 'instapay' },
    { label: this.t().fawryName, value: 'fawry' }
  ]);

  filteredTransactions = computed(() => {
    let list = this.transactions();
    const filter = this.selectedPaymentFilter();
    const query = this.searchQuery().trim().toLowerCase();

    if (filter !== 'all') {
      list = list.filter(tx => tx.paymentMethod === filter);
    }

    if (query) {
      list = list.filter(tx =>
        (tx.details && tx.details.toLowerCase().includes(query)) ||
        (tx.id && tx.id.toLowerCase().includes(query)) ||
        (tx.staffName && tx.staffName.toLowerCase().includes(query)) ||
        (tx.timestamp && tx.timestamp.toLowerCase().includes(query)) ||
        (tx.amount && tx.amount.toString().includes(query))
      );
    }

    return list;
  });

  formatDuration = (str?: string) => this.langService.formatDurationLocale(str);

  // Currency text
  currencyText = computed(() => this.t().currency);

  // Modal State for Close Shift
  showCloseModal = signal<boolean>(false);

  // ============================================================
  // Modal State for Add Shift Item (Expense / Income) - Issue #15
  // ============================================================
  showAddItemModal = signal<boolean>(false);
  newItemType = signal<'expense' | 'revenue'>('expense');
  newItemCategory = signal<string>('hospitality');
  newItemAmount = signal<number | null>(null);
  newItemPayWay = signal<'cash' | 'vodafone' | 'instapay' | 'fawry'>('cash');
  newItemDescription = signal<string>('');
  isSubmittingItem = signal<boolean>(false);
  amountErrorMessage = signal<string | null>(null);

  quickAmounts = [20, 50, 100, 200, 500];

  readonly expenseCategories = [
    { key: 'hospitality', labelAr: 'ضيافة وبوفيه', labelEn: 'Hospitality', icon: '☕', defaultDescAr: 'مصاريف ضيافة وبوفيه', defaultDescEn: 'Hospitality & Refreshments' },
    { key: 'cleaning', labelAr: 'نظافة ومستهلكات', labelEn: 'Cleaning', icon: '🧹', defaultDescAr: 'أدوات نظافة ومستهلكات', defaultDescEn: 'Cleaning supplies' },
    { key: 'maintenance', labelAr: 'صيانة وإصلاحات', labelEn: 'Maintenance', icon: '🔧', defaultDescAr: 'أعمال صيانة وإصلاحات', defaultDescEn: 'Maintenance & Repairs' },
    { key: 'stationery', labelAr: 'ورق ومطبوعات', labelEn: 'Stationery', icon: '📄', defaultDescAr: 'أدوات مكتبية ومطبوعات', defaultDescEn: 'Stationery & Printing' },
    { key: 'utilities', labelAr: 'فواتير وخدمات', labelEn: 'Utilities', icon: '💡', defaultDescAr: 'سداد فواتير وخدمات', defaultDescEn: 'Utility & Services Bill' },
    { key: 'other', labelAr: 'أخرى', labelEn: 'Other', icon: '🏷️', defaultDescAr: 'مصروفات نثرية متنوعة', defaultDescEn: 'Petty Cash Expense' },
  ];

  readonly revenueCategories = [
    { key: 'canteen', labelAr: 'كافيه ومشروبات', labelEn: 'Cafe & Drinks', icon: '☕', defaultDescAr: 'مبيعات كافيه ومشروبات سريعة', defaultDescEn: 'Cafe & Beverages Sale' },
    { key: 'printing', labelAr: 'طباعة وتصوير ورق', labelEn: 'Printing & Handouts', icon: '🖨️', defaultDescAr: 'خدمات طباعة وتصوير أوراق', defaultDescEn: 'Printing & Paper Handouts' },
    { key: 'extra', labelAr: 'إيراد إضافي', labelEn: 'Extra Income', icon: '💰', defaultDescAr: 'إيراد إضافي متنوع', defaultDescEn: 'Additional Revenue' },
    { key: 'settlement', labelAr: 'تسوية حساب', labelEn: 'Settlement', icon: '🔄', defaultDescAr: 'تسوية حساب وفروق نقدية', defaultDescEn: 'Account settlement' },
    { key: 'deposit', labelAr: 'تغذية خزينة', labelEn: 'Drawer Top-up', icon: '📥', defaultDescAr: 'إيداع وتغذية الخزينة', defaultDescEn: 'Cash Drawer Top-up' },
    { key: 'other', labelAr: 'أخرى', labelEn: 'Other', icon: '🏷️', defaultDescAr: 'إيراد تشغيلي آخر', defaultDescEn: 'Other Operating Income' },
  ];

  readonly paymentChannels: { key: 'cash' | 'vodafone' | 'instapay' | 'fawry'; labelAr: string; labelEn: string; icon: string; badge: string }[] = [
    { key: 'cash', labelAr: 'خزينة نقدية (الدرج)', labelEn: 'Cash Drawer', icon: '💵', badge: 'Cash' },
    { key: 'vodafone', labelAr: 'فودافون كاش', labelEn: 'Vodafone Cash', icon: '📱', badge: 'VF Cash' },
    { key: 'instapay', labelAr: 'إنستاباي', labelEn: 'InstaPay', icon: '⚡', badge: 'InstaPay' },
    { key: 'fawry', labelAr: 'فوري / POS', labelEn: 'Fawry / POS', icon: '💳', badge: 'POS' },
  ];

  openCloseShiftModal(): void {
    this.showCloseModal.set(true);
  }

  closeModal(): void {
    this.showCloseModal.set(false);
  }

  onShiftClosed(): void {
    this.showCloseModal.set(false);
    this.router.navigate(['/shift/history']);
  }

  openAddItemModal(): void {
    this.newItemType.set('expense');
    this.newItemCategory.set('hospitality');
    this.newItemAmount.set(null);
    this.newItemPayWay.set('cash');
    this.newItemDescription.set(this.t().shiftHospitalityRefreshments);
    this.amountErrorMessage.set(null);
    this.isSubmittingItem.set(false);
    this.showAddItemModal.set(true);
  }

  closeAddItemModal(): void {
    if (this.isSubmittingItem()) return;
    this.showAddItemModal.set(false);
    this.amountErrorMessage.set(null);
  }

  setItemType(type: 'expense' | 'revenue'): void {
    this.newItemType.set(type);
    this.amountErrorMessage.set(null);
    if (type === 'expense') {
      this.newItemCategory.set('hospitality');
      this.newItemDescription.set(this.t().shiftHospitalityRefreshments);
    } else {
      this.newItemCategory.set('extra');
      this.newItemDescription.set(this.t().shiftAdditionalRevenue);
    }
  }

  setPaymentChannel(channel: 'cash' | 'vodafone' | 'instapay' | 'fawry'): void {
    this.newItemPayWay.set(channel);
  }

  selectCategoryChip(cat: any): void {
    this.newItemCategory.set(cat.key);
    this.newItemDescription.set(this.isArabic() ? cat.defaultDescAr : cat.defaultDescEn);
  }

  applyQuickAmount(amount: number): void {
    const cur = this.newItemAmount() || 0;
    this.newItemAmount.set(+(cur + amount).toFixed(2));
    this.amountErrorMessage.set(null);
  }

  clearAmount(): void {
    this.newItemAmount.set(null);
    this.amountErrorMessage.set(null);
  }

  onAmountChange(val: number | null): void {
    this.newItemAmount.set(val);
    if (val && val > 0) {
      this.amountErrorMessage.set(null);
    }
  }

  submitAddItem(): void {
    if (this.isSubmittingItem()) return;

    const amt = this.newItemAmount();
    if (!amt || amt <= 0) {
      this.amountErrorMessage.set(this.t().shiftPleaseEnterAValidAmount);
      return;
    }

    // A cash expense can't take out more than the drawer holds (QA: a 2800 expense on a 130 drawer left it at -2670)
    if (this.newItemType() === 'expense' && this.newItemPayWay() === 'cash') {
      const inDrawer = Math.max(0, +this.shiftService.expectedCash().toFixed(2));
      if (amt > inDrawer) {
        this.amountErrorMessage.set(this.langService.tf('shiftExpenseOverDrawer', { cash: inDrawer.toFixed(2) }));
        return;
      }
    }

    this.isSubmittingItem.set(true);
    this.amountErrorMessage.set(null);

    const type = this.newItemType();
    const cat = this.newItemCategory();
    const pay = this.newItemPayWay();
    const desc = this.newItemDescription().trim() || (type === 'expense' 
      ? (this.t().shiftShiftExpense) 
      : (this.t().shiftAdditionalIncome));

    this.shiftService.addManualShiftItem({
      amount: amt,
      type,
      paymentMethod: pay,
      description: desc,
      category: cat
    }).subscribe({
      next: () => {
        this.isSubmittingItem.set(false);
        const toastMsg = this.langService.tf(type === 'expense' ? 'shfExpenseRecorded' : 'shfRevenueRecorded', { amount: amt.toFixed(2) });
        this.workspaceService.showToast(toastMsg, 'success');
        this.closeAddItemModal();
      },
      error: (err) => {
        this.isSubmittingItem.set(false);
        // the server's reason, e.g. "the drawer only has 130 EGP in cash"; the form stays open to fix it
        const msg = extractApiErrorMessage(err, this.t().shiftFailedToRecordItemOn);
        this.amountErrorMessage.set(msg);
        this.workspaceService.showToast(msg, 'error');
      }
    });
  }

  isRecalculating = signal<boolean>(false);

  recalculateShift(): void {
    if (this.isRecalculating()) return;
    this.isRecalculating.set(true);

    this.shiftService.recalculateCurrentShift().subscribe({
      next: (ok) => {
        this.isRecalculating.set(false);
        if (ok) {
          this.workspaceService.showToast(
            this.t().shiftShiftAccountsUpdatedAndRecalculated,
            'success'
          );
        } else {
          this.shiftService.fetchCurrentShiftFromApi();
          this.workspaceService.showToast(
            this.t().shiftShiftDataSynchronized,
            'info'
          );
        }
      },
      error: () => {
        this.isRecalculating.set(false);
        this.shiftService.fetchCurrentShiftFromApi();
      }
    });
  }

  resetShiftData(): void {
    this.shiftService.resetShiftDataForTesting();
    this.workspaceService.showToast(
      this.t().shiftShiftDataResetToZero,
      'info'
    );
  }

  isDeletingAll = signal<boolean>(false);

  deleteAllShiftData(): void {
    if (this.isDeletingAll()) return;
    this.isDeletingAll.set(true);

    this.shiftService.deleteAllShiftItems().subscribe({
      next: () => {
        this.isDeletingAll.set(false);
        this.workspaceService.showToast(
          this.t().shiftAllShiftItemsPermanentlyDeleted,
          'success'
        );
      },
      error: () => {
        this.isDeletingAll.set(false);
      }
    });
  }

  // ============================================================
  // Delete Shift Transaction Item
  // ============================================================
  isDeletingItem = signal<string | null>(null);
  showDeleteConfirmModal = signal<boolean>(false);
  deleteTargetTx = signal<{ id: string; details: string; amount: number } | null>(null);

  deleteTransaction(tx: { id: string; details: string; amount: number }): void {
    if (this.isDeletingItem()) return;
    this.deleteTargetTx.set(tx);
    this.showDeleteConfirmModal.set(true);
  }

  cancelDelete(): void {
    this.showDeleteConfirmModal.set(false);
    this.deleteTargetTx.set(null);
  }

  confirmDelete(): void {
    const tx = this.deleteTargetTx();
    if (!tx) return;

    this.showDeleteConfirmModal.set(false);
    this.isDeletingItem.set(tx.id);
    this.shiftService.deleteShiftItem(tx.id).subscribe({
      next: (ok) => {
        this.isDeletingItem.set(null);
        this.deleteTargetTx.set(null);
        if (ok) {
          this.workspaceService.showToast(
            this.t().shiftItemDeletedSuccessfully,
            'success'
          );
        } else {
          this.workspaceService.showToast(
            this.t().shiftFailedToDeleteItemFrom,
            'error'
          );
        }
      },
      error: () => {
        this.isDeletingItem.set(null);
        this.deleteTargetTx.set(null);
        this.workspaceService.showToast(
          this.t().shiftErrorDeletingItem,
          'error'
        );
      }
    });
  }

  // ============================================================
  // Shift Time Edit (Item 7)
  // ============================================================
  canEditShift = computed(() => this.shiftService.canEditShift());

  openEditShiftModal(): void {
    if (!this.canEditShift()) {
      this.workspaceService.showToast(
        this.t().shiftUnauthorizedCannotEditShiftTime,
        'error'
      );
      return;
    }
    this.editStartTimeInput.set(this.shiftStartTime());
    this.showEditShiftModal.set(true);
  }

  closeEditShiftModal(): void {
    this.showEditShiftModal.set(false);
  }

  saveShiftTime(): void {
    if (!this.canEditShift()) return;
    const curShift = this.shiftService.currentShift();
    if (!curShift) return;

    const newTime = this.editStartTimeInput().trim();
    if (!newTime) {
      this.workspaceService.showToast(
        this.t().shiftPleaseEnterAValidTime,
        'error'
      );
      return;
    }

    this.isSavingShiftTime.set(true);
    this.shiftService.updateShiftTime(curShift.id, newTime).subscribe({
      next: () => {
        this.isSavingShiftTime.set(false);
        this.showEditShiftModal.set(false);
        this.workspaceService.showToast(
          this.t().shiftShiftStartTimeUpdatedSuccessfully,
          'success'
        );
      },
      error: (err) => {
        this.isSavingShiftTime.set(false);
        this.workspaceService.showToast(
          err?.message || (this.t().shiftFailedToUpdateShiftTime),
          'error'
        );
      }
    });
  }

}

