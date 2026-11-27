import { Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { LanguageService } from '../../../../core/services/language.service';
import { CateringService } from '../../../../core/services/catering.service';
import { CateringProduct } from '../../../../core/models/catering.model';
import { CustomSelectComponent, SelectOption } from '../../../../shared/components/custom-select/custom-select.component';
import { getTodayDateISO, parseIsoToLocalDate } from '../../../../core/utils/date-time.util';
import { resolveImageUrl } from '../../../../core/utils/image-url.util';

import { AutofocusDirective } from '../../../../shared/directives/autofocus.directive';
@Component({
  selector: 'app-add-product-modal',
  standalone: true,
  imports: [AutofocusDirective, CommonModule, FormsModule, CustomSelectComponent],
  templateUrl: './add-product-modal.component.html',
  styleUrl: './add-product-modal.component.css'
})
export class AddProductModalComponent implements OnInit {
  private langService = inject(LanguageService);
  private cateringService = inject(CateringService);

  t = this.langService.t;
  isArabic = this.langService.isArabic;

  /**
   * Edit mode: the product to edit. The same window is used for adding and editing, so both look the same
   * and the category can be changed when editing (QA: the edit window had another design and no category).
   */
  product = input<CateringProduct | null>(null);
  isEdit = computed(() => !!this.product());

  // Outputs
  closed = output<void>();
  productCreated = output<CateringProduct>();
  productUpdated = output<CateringProduct>();

  ngOnInit(): void {
    const p = this.product();
    if (!p) return;
    this.productName.set(p.name || '');
    if (p.category && !this.cateringService.categories().some(c => c.value === p.category)) {
      this.cateringService.addCategory(p.category, p.categoryAr || p.category);
    }
    this.category.set(p.category || 'Snacks');
    this.barcode.set(p.barcode || '');
    this.sellingPrice.set(p.sellingPrice ?? null);
    this.costPrice.set(p.costPrice ?? null);
    this.initialStock.set(p.stock ?? 0);
    const exp = (p.expirationDate || '').trim();
    if (!exp || exp === 'N/A') {
      this.hasNoExpiration.set(true);
      this.expirationDate.set('N/A');
    } else {
      const d = parseIsoToLocalDate(exp);
      this.selectedDateValue.set(d);
      this.expirationDate.set(d);
    }
    const img = p.image ? resolveImageUrl(p.image) : '';
    this.imagePreview.set(img || null);
    this.productImage.set(p.image || '');
  }

  // Submitting state (prevent duplicate clicks)
  isSubmitting = signal<boolean>(false);

  // Form State (Clean - No default fake numbers)
  productName = signal<string>('');
  category = signal<string>('Snacks');
  barcode = signal<string>(''); // Purely optional & manual
  sellingPrice = signal<number | null>(null);
  costPrice = signal<number | null>(null);
  initialStock = signal<number | null>(null);
  reorderLevel = signal<number | null>(null);

  // Box / Carton Calculator State
  useBoxCalculator = signal<boolean>(false);
  boxCount = signal<number | null>(null);
  unitsPerBox = signal<number | null>(null);

  // Dynamic Custom Category Creation State
  isAddingNewCategory = signal<boolean>(false);
  newCategoryName = signal<string>('');

  // Date State with Min Date (Today)
  minExpirationDate = getTodayDateISO();
  selectedDateValue = signal<string>('');
  hasNoExpiration = signal<boolean>(false);
  expirationDate = signal<string>('');
  productImage = signal<string>('');
  imagePreview = signal<string | null>(null);

  // Categories list from service + Add New Category option
  categoryOptions = computed<SelectOption[]>(() => {
    const list = this.cateringService.categories().map(c => ({
      value: c.value,
      label: this.isArabic() ? c.labelAr : c.labelEn
    }));
    return [
      ...list,
      { value: '__new__', label: this.t().addNewCategoryOption }
    ];
  });

  // Calculated Box / Carton Total
  boxTotalUnits = computed(() => {
    const b = Number(this.boxCount()) || 0;
    const u = Number(this.unitsPerBox()) || 0;
    return b * u;
  });

  // Validation
  isProductNameValid = computed(() => {
    const name = this.productName().trim();
    return name.length > 0 && name.length <= 25;
  });

  isSellingPriceBelowCost = computed(() => {
    const s = this.sellingPrice();
    const c = this.costPrice();
    return s !== null && c !== null && s > 0 && c > 0 && s < c;
  });

  isFormValid = computed(() => {
    return this.isProductNameValid() &&
      this.sellingPrice() !== null &&
      this.sellingPrice()! > 0 &&
      this.costPrice() !== null &&
      this.costPrice()! >= 0;
  });

  onCategoryChange(val: string): void {
    if (val === '__new__') {
      this.isAddingNewCategory.set(true);
      this.newCategoryName.set('');
    } else {
      this.category.set(val);
      this.isAddingNewCategory.set(false);
    }
  }

  saveNewCategory(): void {
    const trimmed = this.newCategoryName().trim();
    if (!trimmed) return;
    const created = this.cateringService.addCategory(trimmed, trimmed);
    this.category.set(created.value);
    this.isAddingNewCategory.set(false);
    this.newCategoryName.set('');
  }

  cancelNewCategory(): void {
    this.isAddingNewCategory.set(false);
    this.newCategoryName.set('');
    if (this.category() === '__new__') {
      this.category.set('Snacks');
    }
  }

  toggleBoxCalculator(): void {
    const next = !this.useBoxCalculator();
    this.useBoxCalculator.set(next);
    if (next) {
      this.updateStockFromBoxes();
    }
  }

  updateStockFromBoxes(): void {
    const total = this.boxTotalUnits();
    if (total > 0) {
      this.initialStock.set(total);
    }
  }

  adjustStock(delta: number): void {
    const current = Number(this.initialStock()) || 0;
    this.initialStock.set(Math.max(0, current + delta));
  }

  openDatePicker(inputEl: HTMLInputElement): void {
    if (this.hasNoExpiration()) return;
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

  adjustReorder(delta: number): void {
    const current = Number(this.reorderLevel()) || 0;
    this.reorderLevel.set(Math.max(0, current + delta));
  }

  onDatePicked(val: string): void {
    this.selectedDateValue.set(val);
    this.hasNoExpiration.set(false);
    this.expirationDate.set(val);
  }

  toggleNoExpiration(): void {
    const next = !this.hasNoExpiration();
    this.hasNoExpiration.set(next);
    if (next) {
      this.selectedDateValue.set('');
      this.expirationDate.set('N/A');
    } else {
      this.expirationDate.set('');
    }
  }

  selectedImageFile = signal<File | null>(null);

  onImageFileChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      const file = input.files[0];
      this.selectedImageFile.set(file);
      const reader = new FileReader();
      reader.onload = (e) => {
        const result = e.target?.result as string;
        this.imagePreview.set(result);
        this.productImage.set(result);
      };
      reader.readAsDataURL(file);
    }
  }

  removeImage(): void {
    this.selectedImageFile.set(null);
    this.imagePreview.set(null);
    this.productImage.set('');
  }

  errorMessage = signal<string | null>(null);

  submitProduct(): void {
    if (!this.isFormValid() || this.isSubmitting()) return;
    // a new category typed but not confirmed with its own button is saved now (QA: the product was saved
    // with the default category instead)
    if (this.isAddingNewCategory() && this.newCategoryName().trim()) this.saveNewCategory();
    this.isSubmitting.set(true);
    this.errorMessage.set(null);

    const selling = Number(this.sellingPrice()) || 0;
    const cost = Number(this.costPrice()) || 0;
    const stockVal = Number(this.initialStock()) || 0;
    const expDate = this.hasNoExpiration() || !this.expirationDate().trim() || this.expirationDate() === 'N/A'
      ? undefined
      : this.expirationDate().trim();

    const cat = this.category() === '__new__' ? 'Snacks' : this.category();
    const catObj = this.cateringService.categories().find(c => c.value === cat);
    const catAr = catObj ? catObj.labelAr : cat;

    const editing = this.product();
    if (editing) {
      const updated: CateringProduct = {
        ...editing,
        name: this.productName().trim(),
        category: cat,
        categoryAr: catAr,
        barcode: this.barcode().trim() || editing.barcode,
        sellingPrice: selling,
        costPrice: cost,
        stock: stockVal,
        expirationDate: expDate || 'N/A',
        marginPercent: selling > 0 ? Math.round(((selling - cost) / selling) * 100) : 0,
        imageFile: this.selectedImageFile() || undefined,
        image: this.imagePreview() ? (this.productImage() || editing.image || '') : '',
      };
      // the stock typed here is applied as a change on the live stock (adjust-stock), so sales made since
      // the window opened are kept
      this.cateringService.saveProductEdit(updated, stockVal - (editing.stock || 0), this.t().stockReasonEdit).subscribe({
        next: (saved) => { this.isSubmitting.set(false); this.productUpdated.emit(saved); },
        error: (err) => {
          this.isSubmitting.set(false);
          this.errorMessage.set(err?.error?.message || err?.message || this.t().failedToUpdateProduct);
        },
      });
      return;
    }

    this.cateringService.addProduct({
      name: this.productName().trim(),
      nameAr: this.productName().trim(),
      category: cat,
      categoryAr: catAr,
      barcode: this.barcode().trim() || undefined,
      sellingPrice: selling,
      costPrice: cost,
      stock: stockVal,
      expirationDate: expDate,
      imageFile: this.selectedImageFile() || null,
      image: this.productImage() || null
    }).subscribe({
      next: (createdProduct) => {
        this.isSubmitting.set(false);
        this.productCreated.emit(createdProduct);
      },
      error: (err) => {
        this.isSubmitting.set(false);
        const msg = err?.error?.message || err?.message || this.t().failedToSaveProduct;
        this.errorMessage.set(msg);
      }
    });
  }
}
