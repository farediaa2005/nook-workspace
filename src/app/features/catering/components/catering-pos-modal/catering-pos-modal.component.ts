import { Component, ElementRef, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { LanguageService } from '../../../../core/services/language.service';
import { CateringService } from '../../../../core/services/catering.service';
import { ShiftService } from '../../../../core/services/shift.service';
import { CateringProduct, PosCartItem } from '../../../../core/models/catering.model';
import { resolveImageUrl } from '../../../../core/utils/image-url.util';
import { extractApiErrorMessage } from '../../../../core/utils/api-error.util';
import { CafePayWay } from '../../../../core/services/api/cafe-sale-api.service';

interface PosTargetRoomItem {
  id?: string;
  name: string;
  nameAr?: string;
  price: number;
  quantity: number;
  total?: number;
  time?: string;
}

export interface PosTargetRoom {
  id: string;
  name: string;
  instructor?: string;
  currentCatering?: number;
  items?: PosTargetRoomItem[];
}

@Component({
  selector: 'app-catering-pos-modal',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './catering-pos-modal.component.html',
  styleUrl: './catering-pos-modal.component.css'
})
export class CateringPosModalComponent {
  private langService = inject(LanguageService);
  private cateringService = inject(CateringService);
  private shiftService = inject(ShiftService);

  t = this.langService.t;
  isArabic = this.langService.isArabic;

  // ViewChild for Category Pills Scrolling
  pillsBarRef = viewChild<ElementRef<HTMLDivElement>>('pillsBar');

  // Optional target room if opened from Classroom
  targetRoom = input<PosTargetRoom | null>(null);

  // Previous Orders Expansion State
  showPreviousOrders = signal(false);

  togglePreviousOrders(): void {
    this.showPreviousOrders.update(v => !v);
  }

  previousItemsList = computed<PosTargetRoomItem[]>(() => {
    const room = this.targetRoom();
    if (!room) return [];
    if (room.items && room.items.length > 0) {
      return room.items;
    }
    const current = room.currentCatering || 0;
    if (current > 0) {
      return [
        { name: 'Session Catering Order', nameAr: 'طلب كاترنج للجلسة', price: current, quantity: 1, total: current, time: '' }
      ];
    }
    return [];
  });

  // Outputs
  closed = output<void>();
  saleCompleted = output<void>();
  addToRoomSession = output<{ roomId: string; items: PosCartItem[]; total: number }>();

  // Shift & Cashier
  activeStaffName = this.shiftService.activeStaffName;
  currentShift = this.shiftService.currentShift;

  // State
  selectedCategory = signal<string>('all');
  searchQuery = signal<string>('');
  cartItems = signal<PosCartItem[]>([]);
  discountAmount = signal<number>(0);
  isSuccessState = signal<boolean>(false);
  successMessage = signal<string>('');
  /** how a direct sale is paid: 1 cash, 2 Vodafone Cash, 3 InstaPay, 4 Fawry */
  payWay = signal<CafePayWay>(1);
  isSubmitting = signal(false);
  saleError = signal('');
  readonly payWays: { value: CafePayWay; key: 'cash' | 'vodafoneCash' | 'instaPay' | 'fawry' }[] = [
    { value: 1, key: 'cash' }, { value: 2, key: 'vodafoneCash' }, { value: 3, key: 'instaPay' }, { value: 4, key: 'fawry' },
  ];

  allProducts = this.cateringService.products;

  categoryTabs = computed<{ key: string; labelEn: string; labelAr: string }[]>(() => {
    const list = this.cateringService.categories().map(c => ({
      key: c.value,
      labelEn: c.labelEn,
      labelAr: c.labelAr
    }));
    return [
      { key: 'all', labelEn: 'All Items', labelAr: 'جميع الأصناف' },
      ...list
    ];
  });

  scrollPills(direction: 'left' | 'right'): void {
    const el = this.pillsBarRef()?.nativeElement;
    if (!el) return;
    const step = direction === 'left' ? -180 : 180;
    el.scrollBy({ left: step, behavior: 'smooth' });
  }

  onPillsWheel(e: WheelEvent): void {
    const el = this.pillsBarRef()?.nativeElement;
    if (!el) return;
    if (e.deltaY !== 0) {
      e.preventDefault();
      el.scrollBy({ left: e.deltaY * 1.5, behavior: 'smooth' });
    }
  }

  filteredProducts = computed(() => {
    const cat = this.selectedCategory();
    const query = this.searchQuery().trim().toLowerCase();

    return this.allProducts().filter(prod => {
      const matchCat = cat === 'all' || prod.category === cat;
      const matchSearch = !query ||
        prod.name.toLowerCase().includes(query) ||
        (prod.nameAr && prod.nameAr.includes(query));
      return matchCat && matchSearch;
    });
  });

  cartSubtotal = computed(() => {
    return this.cartItems().reduce((sum, item) => sum + item.totalPrice, 0);
  });

  cartTotal = computed(() => {
    return Math.max(0, this.cartSubtotal() - this.discountAmount());
  });

  cartCount = computed(() => {
    return this.cartItems().reduce((sum, item) => sum + item.quantity, 0);
  });

  selectCategory(cat: string): void {
    this.selectedCategory.set(cat);
  }

  isProductExpired(product: CateringProduct): boolean {
    if (product.status === 'expired' || product.isExpired) return true;
    if (product.expirationDate && product.expirationDate !== 'N/A') {
      const exp = new Date(product.expirationDate);
      if (!isNaN(exp.getTime())) {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        return exp.getTime() < today.getTime();
      }
    }
    return false;
  }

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

  getProductType(product: CateringProduct): 'coffee' | 'water' | 'beverage' | 'snack' {
    const text = `${product.name} ${product.nameAr || ''} ${product.category || ''} ${product.categoryAr || ''}`.toLowerCase();
    if (text.includes('مياه') || text.includes('water') || text.includes('معدنية')) return 'water';
    if (text.includes('قهوة') || text.includes('نسكافيه') || text.includes('كابتشينو') || text.includes('لاتيه') || text.includes('coffee') || text.includes('tea') || text.includes('شاي') || text.includes('اسبريسو')) return 'coffee';
    if (text.includes('عصير') || text.includes('بيبسي') || text.includes('كولا') || text.includes('صودا') || text.includes('ريد بول') || text.includes('سفن') || text.includes('beverage') || text.includes('drink') || text.includes('مشروب')) return 'beverage';
    return 'snack';
  }

  getAvailableStock(product: CateringProduct): number {
    // When sale is committed and showing success state, product.stock was already decremented by processPosSale.
    // Do NOT subtract inCart again, otherwise it visually double-deducts before the cart is cleared!
    if (this.isSuccessState()) {
      return Math.max(0, product.stock);
    }
    const inCart = this.cartItems().find(i => i.product.id === product.id)?.quantity || 0;
    return Math.max(0, product.stock - inCart);
  }

  addToCart(product: CateringProduct): void {
    if (this.isSuccessState() || this.isProductExpired(product) || this.getAvailableStock(product) <= 0) return;

    this.cartItems.update(items => {
      const existing = items.find(i => i.product.id === product.id);
      if (existing) {
        if (existing.quantity >= product.stock) return items;
        return items.map(i =>
          i.product.id === product.id
            ? {
              ...i,
              quantity: i.quantity + 1,
              totalPrice: (i.quantity + 1) * i.unitPrice
            }
            : i
        );
      } else {
        const newItem: PosCartItem = {
          product,
          quantity: 1,
          unitPrice: product.sellingPrice,
          totalPrice: product.sellingPrice
        };
        return [...items, newItem];
      }
    });
  }

  incrementItem(productId: string): void {
    if (this.isSuccessState()) return;
    this.cartItems.update(items => {
      return items.map(item => {
        if (item.product.id !== productId) return item;
        const maxStock = item.product.stock;
        if (item.quantity >= maxStock) return item;
        const newQty = item.quantity + 1;
        return {
          ...item,
          quantity: newQty,
          totalPrice: newQty * item.unitPrice
        };
      });
    });
  }

  decrementItem(productId: string): void {
    if (this.isSuccessState()) return;
    this.cartItems.update(items => {
      return items
        .map(item => {
          if (item.product.id !== productId) return item;
          const newQty = item.quantity - 1;
          return {
            ...item,
            quantity: newQty,
            totalPrice: newQty * item.unitPrice
          };
        })
        .filter(item => item.quantity > 0);
    });
  }

  removeItem(productId: string): void {
    if (this.isSuccessState()) return;
    this.cartItems.update(items => items.filter(i => i.product.id !== productId));
  }

  clearCart(): void {
    this.cartItems.set([]);
  }

  completeCashSale(): void {
    if (this.isSuccessState() || this.isSubmitting()) return;
    if (!this.shiftService.guardActiveShift(this.t().catCompleteSale)) {
      return;
    }
    if (this.cartItems().length === 0) return;

    const items = this.cartItems();

    // One server call records the sale, deducts the stock and adds the income to the open shift
    // (POST /api/CafeSales). The cart is only cleared once the server accepted it; a refusal (no open
    // shift, not enough stock) keeps the cart and shows the server's reason.
    this.saleError.set('');
    this.isSubmitting.set(true);
    this.cateringService.recordDirectSale(items, this.payWay()).subscribe({
      next: (sale) => {
        this.isSubmitting.set(false);
        this.successMessage.set(sale?.invoiceNumber
          ? this.langService.tf('catSaleDoneInvoice', { invoice: sale.invoiceNumber, total: sale.totalCost })
          : this.t().saleSuccessShift);
        this.isSuccessState.set(true);
        setTimeout(() => {
          this.isSuccessState.set(false);
          this.clearCart();
          this.payWay.set(1);
          this.saleCompleted.emit();
        }, 1600);
      },
      error: (err) => {
        this.isSubmitting.set(false);
        this.saleError.set(extractApiErrorMessage(err, this.t().connectionErrorFallback));
      },
    });
  }

  confirmAddToRoomSession(): void {
    if (this.isSuccessState()) return;
    if (!this.shiftService.guardActiveShift(this.t().catAddToRoomSession)) {
      return;
    }
    const room = this.targetRoom();
    if (!room || this.cartItems().length === 0) return;

    const total = this.cartTotal();
    const items = this.cartItems();
    const itemsSummary = items.map(i => `${i.product.name} (x${i.quantity})`).join(', ');

    // 1. This page's stock figures; the server deducts the stock through the session catering API (POST …/catering)
    this.cateringService.processPosSale({ items });

    // 2. Record under the active shift
    this.shiftService.recordTransaction({
      type: 'canteen',
      amount: total,
      paymentMethod: 'room_session',
      details: `طلب كاترنج لقاعة ${room.name} (${room.instructor || 'محاضر'}): ${itemsSummary}`
    });

    this.successMessage.set(this.t().addedToRoomAndShiftSuccess);
    this.isSuccessState.set(true);
    setTimeout(() => {
      this.isSuccessState.set(false);
      this.addToRoomSession.emit({
        roomId: room.id,
        items,
        total
      });
      this.clearCart();
      this.closed.emit();
    }, 1000);
  }
}
