import { Component, computed, inject, signal, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { LanguageService } from '../../../core/services/language.service';
import { CateringService } from '../../../core/services/catering.service';
import { CafeSalesService } from '../../../core/services/cafe-sales.service';
import { PrimaryButtonComponent } from '../../../shared/components/primary-button/primary-button.component';
import { SearchBoxComponent } from '../../../shared/components/search-box/search-box.component';
import { CustomSelectComponent, SelectOption } from '../../../shared/components/custom-select/custom-select.component';
import { AddProductModalComponent } from '../components/add-product-modal/add-product-modal.component';
import { ProductSuccessModalComponent } from '../components/product-success-modal/product-success-modal.component';
import { CateringPosModalComponent } from '../components/catering-pos-modal/catering-pos-modal.component';
import { ShiftService } from '../../../core/services/shift.service';
import { WorkspaceService } from '../../../core/services/workspace.service';
import { AuthService } from '../../../core/services/auth.service';
import { CateringProduct } from '../../../core/models/catering.model';
import { exportToCsv } from '../../../core/utils/csv.util';
import { getTodayDateISO, parseIsoToLocalDate } from '../../../core/utils/date-time.util';
import { resolveImageUrl } from '../../../core/utils/image-url.util';
import { extractApiErrorMessage } from '../../../core/utils/api-error.util';
import { ConfirmDialogComponent } from '../../../shared/components/confirm-dialog/confirm-dialog.component';
import { EmptyStateComponent } from '../../../shared/components/empty-state/empty-state.component';
import { PageHeaderComponent } from '../../../shared/components/page-header/page-header.component';

type CategoryFilterTab = 'all' | 'Snacks' | 'Merchandise' | 'Beverages' | 'Coffee' | 'Meals';

@Component({
  selector: 'app-show-products',
  standalone: true,
  imports: [PageHeaderComponent, EmptyStateComponent, ConfirmDialogComponent, 
    CommonModule,
    FormsModule,
    PrimaryButtonComponent,
    SearchBoxComponent,
    CustomSelectComponent,
    AddProductModalComponent,
    ProductSuccessModalComponent,
    CateringPosModalComponent
  ],
  templateUrl: './show-products.component.html',
  styleUrl: './show-products.component.css'
})
export class ShowProductsComponent implements OnInit {
  protected langService = inject(LanguageService);
  private cateringService = inject(CateringService);
  /** This month's sales per product, read from the server (survives a refresh) */
  private cafe = inject(CafeSalesService);
  salesFor = (name: string) => this.cafe.salesFor(name);
  private shiftService = inject(ShiftService);
  private workspaceService = inject(WorkspaceService);
  private authService = inject(AuthService);
  private route = inject(ActivatedRoute);

  t = this.langService.t;

  /** translations with {placeholders} */

  tf = this.langService.tf;
  isArabic = this.langService.isArabic;
  formatDate = (str?: string) => this.langService.formatDateLocale(str);

  ngOnInit(): void {
    // Product sales include items ordered in open sessions
    this.workspaceService.syncActiveSessionsCatering();
    this.cateringService.getProducts().subscribe({ next: () => this.cafe.load('month'), error: () => this.cafe.load('month') });
    this.route.queryParams.subscribe(params => {
      if (params['search']) {
        this.searchQuery.set(params['search']);
      }
    });
  }

  readonly isLoading = this.cateringService.isLoading;
  readonly errorMessage = this.cateringService.errorMessage;

  // Modal States
  isAddModalOpen = signal<boolean>(false);
  isSuccessModalOpen = signal<boolean>(false);
  isPosModalOpen = signal<boolean>(false);
  lastCreatedProduct = signal<CateringProduct | null>(null);

  // Filter & Search State
  searchQuery = signal<string>('');
  selectedCategory = signal<string>('all');
  failedImages = signal<Set<string>>(new Set<string>());

  onImageError(productId: string): void {
    this.failedImages.update(set => new Set(set).add(productId));
  }

  isImageFailed(productId: string): boolean {
    return this.failedImages().has(productId);
  }

  getProductImage(img?: string | null): string {
    return resolveImageUrl(img);
  }

  // Category Dropdown Options matching site styling & dynamic categories
  categoryOptions = computed<SelectOption[]>(() => {
    const list: SelectOption[] = [
      { value: 'all', label: this.t().allCategories }
    ];
    for (const c of this.cateringService.categories()) {
      list.push({
        value: c.value,
        label: this.isArabic() ? (c.labelAr || c.value) : (c.labelEn || c.value)
      });
    }
    return list;
  });

  onCategorySelect(val: string): void {
    this.selectedCategory.set(val);
  }

  openAddCategoryPrompt(): void {
    if (!this.shiftService.guardActiveShift(this.t().catAddCategory)) {
      return;
    }
    const catName = prompt(this.t().catEnterNewCategoryName);
    if (!catName || !catName.trim()) return;

    const trimmed = catName.trim();
    this.cateringService.categories.update(list => {
      if (list.some(c => c.value.toLowerCase() === trimmed.toLowerCase())) return list;
      return [...list, { value: trimmed, labelEn: trimmed, labelAr: trimmed }];
    });
    this.selectedCategory.set(trimmed);
  }

  // All products from service
  allProducts = this.cateringService.products;

  // Filtered Products
  filteredProducts = computed(() => {
    const query = this.searchQuery().trim().toLowerCase();
    const cat = this.selectedCategory();

    return this.allProducts().filter(prod => {
      const matchCat = cat === 'all' || prod.category === cat;
      const matchSearch =
        !query ||
        prod.name.toLowerCase().includes(query) ||
        (prod.nameAr && prod.nameAr.includes(query)) ||
        prod.category.toLowerCase().includes(query);

      return matchCat && matchSearch;
    });
  });

  // Pagination state
  currentPage = signal<number>(1);
  pageSize = signal<number>(10);

  totalPages = computed(() => {
    return Math.ceil(this.filteredProducts().length / this.pageSize()) || 1;
  });

  pagedProducts = computed(() => {
    const start = (this.currentPage() - 1) * this.pageSize();
    return this.filteredProducts().slice(start, start + this.pageSize());
  });

  nextPage(): void {
    if (this.currentPage() < this.totalPages()) {
      this.currentPage.update(p => p + 1);
    }
  }

  prevPage(): void {
    if (this.currentPage() > 1) {
      this.currentPage.update(p => p - 1);
    }
  }

  // View mode tab: Inventory vs Sales & Revenue
  activeViewTab = signal<'inventory' | 'sales'>('inventory');

  // Edit Modal State
  isEditModalOpen = signal<boolean>(false);
  productToEdit = signal<CateringProduct | null>(null);
  editName = signal<string>('');
  editCategory = signal<string>('Snacks');
  editSellingPrice = signal<number | null>(null);
  editCostPrice = signal<number | null>(null);
  editStock = signal<number | null>(null);
  editExpirationDate = signal<string>('');
  editImagePreview = signal<string | null>(null);
  editSelectedImageFile = signal<File | null>(null);

  isEditSellingPriceBelowCost = computed(() => {
    const s = this.editSellingPrice();
    const c = this.editCostPrice();
    return s !== null && c !== null && s > 0 && c > 0 && s < c;
  });

  // Date State for Edit Modal
  minExpirationDate = getTodayDateISO();
  editHasNoExpiration = signal<boolean>(false);
  editSelectedDateValue = signal<string>('');

  toggleEditNoExpiration(): void {
    const next = !this.editHasNoExpiration();
    this.editHasNoExpiration.set(next);
    if (next) {
      this.editSelectedDateValue.set('');
      this.editExpirationDate.set('N/A');
    } else {
      this.editExpirationDate.set('');
    }
  }

  onEditDatePicked(val: string): void {
    this.editSelectedDateValue.set(val);
    this.editHasNoExpiration.set(false);
    this.editExpirationDate.set(val);
  }

  formatExpiryDisplay(dateStr: string): string {
    if (!dateStr) return this.t().selectExpirationDate;
    if (dateStr === 'N/A') return this.t().noExpirationDisplay;
    try {
      const parts = dateStr.split('-');
      if (parts.length === 3) {
        const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
        if (!isNaN(d.getTime())) {
          const formatted = d.toLocaleDateString(this.isArabic() ? 'ar-EG' : 'en-US', {
            year: 'numeric',
            month: 'short',
            day: 'numeric'
          });
          return `${formatted} (${dateStr})`;
        }
      }
    } catch {}
    return dateStr;
  }

  openEditDatePicker(inputEl: HTMLInputElement): void {
    if (this.editHasNoExpiration()) return;
    try {
      if (typeof inputEl.showPicker === 'function') {
        inputEl.showPicker();
      } else {
        inputEl.focus();
      }
    } catch {
      inputEl.focus();
    }
  }

  onEditImageFileChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      const file = input.files[0];
      this.editSelectedImageFile.set(file);
      const reader = new FileReader();
      reader.onload = (e) => {
        const result = e.target?.result as string;
        this.editImagePreview.set(result);
      };
      reader.readAsDataURL(file);
    }
  }

  removeEditImage(): void {
    const current = this.productToEdit();
    if (current && current.id && this.authService.isAdmin() && current.image) {
      this.cateringService.deleteProductImage(current.id).subscribe();
    }
    this.editSelectedImageFile.set(null);
    this.editImagePreview.set(null);
  }

  openEditModal(product: CateringProduct): void {
    if (!this.shiftService.guardActiveShift(this.t().catEditProduct)) {
      return;
    }
    this.productToEdit.set({ ...product });
    this.editName.set(product.name);
    this.editCategory.set(product.category);
    this.editSellingPrice.set(product.sellingPrice);
    this.editCostPrice.set(product.costPrice);
    this.editStock.set(product.stock);

    const exp = product.expirationDate ? product.expirationDate.trim() : '';
    if (!exp || exp === 'N/A') {
      this.editHasNoExpiration.set(true);
      this.editSelectedDateValue.set('');
      this.editExpirationDate.set('N/A');
    } else {
      const datePart = parseIsoToLocalDate(exp);
      this.editHasNoExpiration.set(false);
      this.editSelectedDateValue.set(datePart);
      this.editExpirationDate.set(datePart);
    }

    const currentImg = product.image ? resolveImageUrl(product.image) : null;
    this.editImagePreview.set(currentImg || null);
    this.editSelectedImageFile.set(null);

    this.isEditModalOpen.set(true);
  }

  closeEditModal(): void {
    this.isEditModalOpen.set(false);
    this.productToEdit.set(null);
    this.editImagePreview.set(null);
    this.editSelectedImageFile.set(null);
  }

  saveEditProduct(): void {
    const current = this.productToEdit();
    if (!current || !this.editName().trim()) return;

    const sPrice = Number(this.editSellingPrice()) || 0;
    const cPrice = Number(this.editCostPrice()) || 0;
    const stockVal = Number(this.editStock()) || 0;
    const exp = this.editHasNoExpiration() || !this.editExpirationDate().trim()
      ? 'N/A'
      : this.editExpirationDate().trim();

    const updated: CateringProduct = {
      ...current,
      name: this.editName().trim(),
      category: this.editCategory(),
      sellingPrice: sPrice,
      costPrice: cPrice,
      stock: stockVal,
      expirationDate: exp,
      marginPercent: sPrice > 0 ? Math.round(((sPrice - cPrice) / sPrice) * 100) : 0,
      status: stockVal === 0 ? 'low_stock' : stockVal <= 10 ? 'low_stock' : 'healthy',
      imageFile: this.editSelectedImageFile() || undefined,
      image: this.editImagePreview() || ''
    };

    // stock typed here is applied as a change on the live stock, so sales made since the window opened stay
    this.cateringService.saveProductEdit(updated, stockVal - current.stock, this.t().stockReasonEdit).subscribe({
      next: () => {
        this.closeEditModal();
      },
      error: (err) => {
        this.workspaceService.showToast(extractApiErrorMessage(err, this.t().failedToUpdateProduct), 'error');
      }
    });
  }

  // ---- Stock adjustment (restock / count / damaged), POST /api/Products/{id}/adjust-stock ----
  stockTarget = signal<CateringProduct | null>(null);
  stockDirection = signal<1 | -1>(1);
  stockAmount = signal<number | null>(null);
  stockReason = signal<'restock' | 'count' | 'damaged' | 'correction'>('restock');
  stockSaving = signal(false);
  stockError = signal('');
  readonly stockReasons = ['restock', 'count', 'damaged', 'correction'] as const;
  stockReasonLabel(r: string): string {
    const t = this.t();
    return r === 'restock' ? t.stockReasonRestock : r === 'count' ? t.stockReasonCount : r === 'damaged' ? t.stockReasonDamaged : t.stockReasonCorrection;
  }
  stockAfter = computed(() => {
    const p = this.stockTarget();
    return p ? p.stock + this.stockDirection() * Math.max(0, Number(this.stockAmount()) || 0) : 0;
  });

  openStockModal(product: CateringProduct): void {
    if (!this.shiftService.guardActiveShift(this.t().stockAdjustTitle)) return;
    this.stockTarget.set(product);
    this.stockDirection.set(1);
    this.stockAmount.set(null);
    this.stockReason.set('restock');
    this.stockError.set('');
  }

  setStockReason(r: 'restock' | 'count' | 'damaged' | 'correction'): void {
    this.stockReason.set(r);
    if (r === 'restock') this.stockDirection.set(1);
    if (r === 'damaged') this.stockDirection.set(-1);
  }

  saveStockAdjustment(): void {
    const p = this.stockTarget();
    const n = Math.floor(Number(this.stockAmount()) || 0);
    if (!p || n <= 0 || this.stockSaving()) return;
    if (this.stockAfter() < 0) { this.stockError.set(this.langService.tf('stockNotEnough', { stock: p.stock })); return; }
    this.stockSaving.set(true);
    this.stockError.set('');
    this.cateringService.adjustProductStock(p.id, this.stockDirection() * n, this.stockReasonLabel(this.stockReason())).subscribe({
      next: (dto) => {
        this.stockSaving.set(false);
        this.stockTarget.set(null);
        this.workspaceService.showToast(this.langService.tf('stockAdjusted', { name: p.name, stock: dto?.quantity ?? this.stockAfter() }), 'success');
      },
      error: (err) => {
        this.stockSaving.set(false);
        this.stockError.set(extractApiErrorMessage(err, this.t().connectionErrorFallback));
      },
    });
  }

  exportProductsToCSV(): void {
    const prods = this.filteredProducts();
    if (!prods || prods.length === 0) return;

    const headers = ['ID', 'Name', 'Category', 'Selling Price', 'Cost Price', 'Stock', 'Expiration', 'Sold Qty', 'Revenue', 'Status'];
    const rows = prods.map((p: CateringProduct) => [
      p.id,
      p.name,
      p.category,
      p.sellingPrice,
      p.costPrice,
      p.stock,
      p.expirationDate || 'N/A',
      this.cafe.salesFor(p.name).qty,
      this.cafe.salesFor(p.name).revenue,
      p.status
    ]);
    exportToCsv(`nook_products_${getTodayDateISO()}.csv`, headers, rows);
  }

  // Delete product confirmation
  productToDelete = signal<CateringProduct | null>(null);
  isDeleteModalOpen = signal<boolean>(false);

  openDeleteModal(product: CateringProduct): void {
    if (!this.authService.isAdmin()) {
      this.workspaceService.showToast(
        this.t().catProductDeletionIsRestrictedTo,
        'error'
      );
      return;
    }
    if (!this.shiftService.guardActiveShift(this.t().catDeleteProduct)) {
      return;
    }
    this.productToDelete.set(product);
    this.isDeleteModalOpen.set(true);
  }

  closeDeleteModal(): void {
    this.isDeleteModalOpen.set(false);
    this.productToDelete.set(null);
  }

  confirmDeleteProduct(): void {
    const prod = this.productToDelete();
    if (!prod) return;
    this.cateringService.deleteProduct(prod.id).subscribe({
      next: () => {
        this.workspaceService.showToast(this.t().catProductDeletedSuccessfully, 'success');
        this.closeDeleteModal();
      },
      error: (err) => {
        this.workspaceService.showToast(err?.error?.message || err?.message || (this.t().catFailedToDeleteProduct), 'error');
        this.closeDeleteModal();
      }
    });
  }

  deleteProduct(id: string): void {
    const prod = this.allProducts().find(p => p.id === id);
    if (prod) {
      this.openDeleteModal(prod);
    }
  }

  setCategoryTab(cat: CategoryFilterTab): void {
    this.selectedCategory.set(cat);
  }

  // Modal Handlers
  openAddModal(): void {
    if (!this.shiftService.guardActiveShift(this.t().catAddNewProduct)) {
      return;
    }
    this.isAddModalOpen.set(true);
  }

  closeAddModal(): void {
    this.isAddModalOpen.set(false);
  }

  onProductCreated(product: CateringProduct): void {
    this.lastCreatedProduct.set(product);
    this.isAddModalOpen.set(false);
    this.isSuccessModalOpen.set(true);
    this.cateringService.getProducts().subscribe();
  }

  onAddAnother(): void {
    this.isSuccessModalOpen.set(false);
    this.isAddModalOpen.set(true);
  }

  onViewInventory(): void {
    this.isSuccessModalOpen.set(false);
  }

  openPosModal(): void {
    if (!this.shiftService.guardActiveShift(this.t().catCateringPos)) {
      return;
    }
    this.isPosModalOpen.set(true);
  }

  closePosModal(): void {
    this.isPosModalOpen.set(false);
    this.cateringService.getProducts().subscribe();
  }

  onSaleCompleted(): void {
    this.cateringService.getProducts().subscribe();
    setTimeout(() => this.cafe.load('month'), 800);
  }
}
