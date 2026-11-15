import { LanguageService } from './language.service';
import { Injectable, signal, computed, inject, Injector } from '@angular/core';
import { Observable, catchError, of, map, tap, switchMap } from 'rxjs';
import { ProductDto, CateringProduct, TopSellingProduct, CategoryRevenue, PaymentBreakdown, ProductStatus } from '../models/catering.model';
import { ProductApiService } from './api/product-api.service';
import { AuthService } from './auth.service';
import { WorkspaceService } from './workspace.service';
import { ClassroomService } from './classroom.service';
import { ShiftService } from './shift.service';
import { parseIsoToLocalDate, parseIsoToLocalDateObj } from '../utils/date-time.util';
import { resolveImageUrl } from '../utils/image-url.util';
import { extractApiErrorMessage } from '../utils/api-error.util';
import { NotificationService } from './notification.service';

const DEFAULT_CATEGORIES: { value: string; labelEn: string; labelAr: string }[] = [
  { value: 'Snacks', labelEn: 'Snacks', labelAr: 'سناكس ومخبوزات' },
  { value: 'Beverages', labelEn: 'Beverages', labelAr: 'مشروبات وعصائر' },
  { value: 'Coffee', labelEn: 'Coffee', labelAr: 'قهوة وهوت درينكس' },
  { value: 'Meals', labelEn: 'Meals', labelAr: 'وجبات وسندوتشات' },
  { value: 'Merchandise', labelEn: 'Merchandise', labelAr: 'ميرش ومنتجات NOOK' }
];

function inferCategoryFromName(name: string): { category: string; categoryAr: string } {
  if (!name) return { category: 'Snacks', categoryAr: 'سناكس ومخبوزات' };
  const lower = name.toLowerCase().trim();

  // 1. Coffee & Hot Drinks
  const coffeeKeywords = [
    'coffee', 'latte', 'cappuccino', 'espresso', 'tea', 'nescafe', 'americano',
    'mocha', 'macchiato', 'hot chocolate', 'herbal', 'anise', 'mint', 'karak',
    'sahlab', 'matcha', 'cortado', 'flat white', 'cold brew', 'v60', 'chemex', 'drip', 'turkish',
    'قهوة', 'شاي', 'لاتيه', 'كابتشينو', 'اسبريسو', 'نسكافيه', 'امريكانو', 'موكا',
    'ماكياتو', 'هوت شوكولاتة', 'نعناع', 'ينسون', 'كركديه', 'أعشاب', 'اعشاب', 'سحلب', 'كرك', 'تركية', 'فرنساوي'
  ];
  if (coffeeKeywords.some(k => lower.includes(k))) {
    return { category: 'Coffee', categoryAr: 'قهوة وهوت درينكس' };
  }

  // 2. Beverages
  const bevKeywords = [
    'water', 'pepsi', 'coke', 'coca-cola', 'sprite', '7up', 'seven up', 'juice', 'soda', 'red bull', 'redbull',
    'v7', 'schweppes', 'fanta', 'energy', 'smoothie', 'milkshake', 'ice tea', 'iced tea', 'can',
    'عصير', 'عصائر', 'مياه', 'بيبسي', 'كوكاكولا', 'سبرايت', 'سفن', 'فانتا', 'مشروب', 'شويبس', 'ريدبول', 'ريد بول', 'كانز', 'سموثي', 'ميلك شيك'
  ];
  if (bevKeywords.some(k => lower.includes(k))) {
    return { category: 'Beverages', categoryAr: 'مشروبات وعصائر' };
  }

  // 3. Meals & Sandwiches
  const mealKeywords = [
    'sandwich', 'burger', 'pizza', 'meal', 'wrap', 'toast', 'panini', 'pasta', 'salad', 'fries',
    'chicken', 'beef', 'shawarma', 'crepe', 'hotdog', 'tuna', 'omelette',
    'وجبة', 'وجبات', 'سندوتش', 'ساندوتش', 'برجر', 'بيتزا', 'توست', 'باستا', 'سلاطة', 'سلطة', 'بطاطس', 'فراخ', 'دجاج', 'لحمة', 'شاورما', 'كريب', 'تونة', 'اومليت'
  ];
  if (mealKeywords.some(k => lower.includes(k))) {
    return { category: 'Meals', categoryAr: 'وجبات وسندوتشات' };
  }

  // 4. Merchandise
  const merchKeywords = [
    'notebook', 'pen', 'sticker', 'mug', 'bottle', 't-shirt', 'hoodie', 'bag', 'book', 'nook', 'badge', 'lanyard',
    'مفكرة', 'نوت بوك', 'قلم', 'ستيكر', 'استيكر', 'مج', 'زجاجة', 'تيشيرت', 'هودي', 'حقيبة', 'شنطة', 'كتاب', 'ميرش', 'بادج', 'نوك'
  ];
  if (merchKeywords.some(k => lower.includes(k))) {
    return { category: 'Merchandise', categoryAr: 'ميرش ومنتجات NOOK' };
  }

  // 5. Snacks (Default fallback)
  return { category: 'Snacks', categoryAr: 'سناكس ومخبوزات' };
}

function base64ToFile(dataUrl: string, filename: string): File | null {
  try {
    if (!dataUrl || !dataUrl.startsWith('data:')) return null;
    const arr = dataUrl.split(',');
    const mimeMatch = arr[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/png';
    const bstr = atob(arr[1]);
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while (n--) {
      u8arr[n] = bstr.charCodeAt(n);
    }
    return new File([u8arr], filename, { type: mime });
  } catch {
    return null;
  }
}

interface CreateProductInput {
  name: string;
  nameAr?: string;
  category?: string;
  categoryAr?: string;
  sellingPrice: number;
  costPrice: number;
  stock: number;
  barcode?: string;
  expirationDate?: string;
  reorderLevel?: number;
  imageFile?: File | null;
  image?: string | null;
}

/**
 * 4️⃣ Catering Feature Service (Layer 4: [4. Feature Service])
 * The "Brain" of the Catering feature:
 * - Injects ProductApiService (Layer 3)
 * - Maps raw ProductDto to UI CateringProduct model (Data Mapping)
 * - Manages Angular Signals state for UI reactivity
 * - Provides clean business methods (getProducts, createProduct, updateProduct, deleteProduct)
 */
@Injectable({
  providedIn: 'root'
})
export class CateringService {
  private langService = inject(LanguageService);
  private productApi = inject(ProductApiService);
  private authService = inject(AuthService);
  private injector = inject(Injector);

  public triggerLiveAlertsEvaluation(): void {
    try {
      const notif = this.injector.get<any>(NotificationService as any, null);
      if (notif && typeof notif.evaluateLiveAlerts === 'function') {
        notif.evaluateLiveAlerts();
      }
    } catch {}
  }

  // Private State Signals
  private productsState = signal<CateringProduct[]>([]);
  private isLoadingState = signal<boolean>(false);
  private errorMessageState = signal<string | null>(null);

  // Public Readonly Signals
  readonly products = this.productsState.asReadonly();
  readonly isLoading = this.isLoadingState.asReadonly();
  readonly errorMessage = this.errorMessageState.asReadonly();

  readonly categories = signal<{ value: string; labelEn: string; labelAr: string }[]>([...DEFAULT_CATEGORIES]);

  // Dynamic Top Selling Products based on actual sales and active session orders
  readonly topProducts = computed<TopSellingProduct[]>(() => {
    const map = new Map<string, { name: string; nameAr: string; category: string; categoryAr: string; qty: number; revenue: number; icon: string }>();

    for (const p of this.productsState()) {
      const qty = p.soldCount || 0;
      const rev = p.totalRevenue ?? (qty * p.sellingPrice);
      if (qty > 0 || rev > 0) {
        let cat = p.category || 'Snacks';
        let catAr = p.categoryAr || 'سناكس ومخبوزات';
        if (!p.category || p.category === 'Snacks') {
          const inferred = inferCategoryFromName(p.name);
          cat = inferred.category;
          catAr = inferred.categoryAr;
        }
        map.set(p.name.toLowerCase().trim(), {
          name: p.name,
          nameAr: p.nameAr || p.name,
          category: cat,
          categoryAr: catAr,
          qty,
          revenue: rev,
          icon: p.icon || 'coffee'
        });
      }
    }

    try {
      const ws = this.injector.get(WorkspaceService, null);
      const cs = this.injector.get(ClassroomService, null);
      const sessionItems: any[] = [];

      if (ws) {
        const activeSt = ws.activeStudents() || [];
        const historySt = ws.historyStudents() || [];
        [...activeSt, ...historySt].forEach(s => {
          sessionItems.push(...(s.cateringItems || (s as any).canteenOrders || []));
        });
      }

      if (cs) {
        (cs.cards() || []).forEach(c => {
          sessionItems.push(...(c.cateringItems || []));
        });
      }

      for (const item of sessionItems) {
        const name = item.name || item.nameAr || item.product?.name || item.product?.nameAr;
        if (!name) continue;

        const qty = Number(item.quantity || item.qty || 1);
        const itemPrice = Number(item.unitPrice || item.price || item.product?.sellingPrice || 0);
        const rev = Number(item.totalPrice || item.total || (itemPrice * qty) || 0);

        const key = name.toLowerCase().trim();
        const existing = map.get(key);
        if (existing) {
          existing.qty += qty;
          existing.revenue += rev;
        } else {
          const inferred = inferCategoryFromName(name);
          map.set(key, {
            name: name,
            nameAr: item.nameAr || item.product?.nameAr || name,
            category: item.product?.category || inferred.category,
            categoryAr: item.product?.categoryAr || inferred.categoryAr,
            qty,
            revenue: rev,
            icon: 'coffee'
          });
        }
      }
    } catch { }

    const list = Array.from(map.values()).filter(x => x.qty > 0 || x.revenue > 0);
    list.sort((a, b) => b.revenue - a.revenue);

    return list.slice(0, 5).map((p, idx) => ({
      rank: idx + 1,
      name: p.name,
      nameAr: p.nameAr,
      category: p.category,
      categoryAr: p.categoryAr,
      icon: p.icon,
      qty: p.qty,
      revenue: p.revenue
    }));
  });

  // Dynamic Category Revenue Breakdown based on actual product & session catering revenue
  readonly categoryRevenue = computed<CategoryRevenue[]>(() => {
    const map = new Map<string, { amount: number; nameAr: string }>();

    const catLabels: Record<string, string> = {
      'Snacks': 'سناكس ومخبوزات',
      'Beverages': 'مشروبات وعصائر',
      'Coffee': 'قهوة وهوت درينكس',
      'Meals': 'وجبات وسندوتشات',
      'Merchandise': 'ميرش ومنتجات NOOK'
    };

    // 1. Direct products sales
    for (const p of this.productsState()) {
      const rev = p.totalRevenue ?? ((p.soldCount ?? 0) * p.sellingPrice);
      if (rev > 0) {
        let cat = p.category || 'Snacks';
        let catAr = p.categoryAr || 'سناكس ومخبوزات';
        if (!p.category || p.category === 'Snacks') {
          const inferred = inferCategoryFromName(p.name);
          cat = inferred.category;
          catAr = inferred.categoryAr;
        }
        const existing = map.get(cat) || { amount: 0, nameAr: catAr };
        existing.amount += rev;
        map.set(cat, existing);
      }
    }

    // 2. Student & Classroom Session Catering Items
    try {
      const ws = this.injector.get(WorkspaceService, null);
      const cs = this.injector.get(ClassroomService, null);
      const sessionItems: any[] = [];

      if (ws) {
        const activeSt = ws.activeStudents() || [];
        const historySt = ws.historyStudents() || [];
        [...activeSt, ...historySt].forEach(s => {
          sessionItems.push(...(s.cateringItems || (s as any).canteenOrders || []));
        });
      }

      if (cs) {
        (cs.cards() || []).forEach(c => {
          sessionItems.push(...(c.cateringItems || []));
        });
      }

      for (const item of sessionItems) {
        const itemName = item.name || item.nameAr || item.product?.name || item.product?.nameAr || '';
        const qty = Number(item.quantity || item.qty || 1);
        const itemPrice = Number(item.unitPrice || item.price || item.product?.sellingPrice || 0);
        const rev = Number(item.totalPrice || item.total || (itemPrice * qty) || 0);

        if (rev > 0 && itemName) {
          let cat = item.product?.category || item.category;
          let catAr = item.product?.categoryAr || item.categoryAr;

          if (!cat || cat === 'Snacks') {
            const inferred = inferCategoryFromName(itemName);
            cat = inferred.category;
            catAr = inferred.categoryAr;
          } else if (!catAr) {
            catAr = catLabels[cat] || cat;
          }

          const existing = map.get(cat) || { amount: 0, nameAr: catAr };
          existing.amount += rev;
          map.set(cat, existing);
        }
      }
    } catch (e) {
      console.warn('[CateringService] Could not aggregate session items:', e);
    }

    let maxVal = 0;
    map.forEach(val => {
      if (val.amount > maxVal) maxVal = val.amount;
    });

    if (maxVal === 0) {
      for (const p of this.productsState()) {
        const inferred = inferCategoryFromName(p.name);
        const cat = p.category || inferred.category;
        const catAr = p.categoryAr || inferred.categoryAr;
        const existing = map.get(cat) || { amount: 0, nameAr: catAr };
        existing.amount += (p.sellingPrice || 20);
        map.set(cat, existing);
      }
      map.forEach(val => {
        if (val.amount > maxVal) maxVal = val.amount;
      });
    }

    if (maxVal === 0) return [];

    const result: CategoryRevenue[] = [];
    map.forEach((val, cat) => {
      result.push({
        category: cat,
        categoryAr: val.nameAr || catLabels[cat] || cat,
        amount: Math.round(val.amount),
        maxAmount: Math.ceil(maxVal * 1.1),
        percentage: Math.min(100, Math.round((val.amount / maxVal) * 100))
      });
    });

    return result;
  });

  // Dynamic Total Revenue including session items
  readonly totalRevenue = computed(() => {
    let sum = this.productsState().reduce((acc, p) => acc + (p.totalRevenue ?? ((p.soldCount ?? 0) * p.sellingPrice)), 0);

    try {
      const ws = this.injector.get(WorkspaceService, null);
      const cs = this.injector.get(ClassroomService, null);

      if (ws) {
        const activeSt = ws.activeStudents() || [];
        const historySt = ws.historyStudents() || [];
        [...activeSt, ...historySt].forEach(s => {
          (s.cateringItems || (s as any).canteenOrders || []).forEach((it: any) => {
            const rev = Number(it.totalPrice || it.total || ((it.unitPrice || it.price || 0) * (it.quantity || 1)) || 0);
            sum += rev;
          });
        });
      }

      if (cs) {
        (cs.cards() || []).forEach(c => {
          (c.cateringItems || []).forEach((it: any) => {
            const rev = Number(it.totalPrice || it.total || ((it.unitPrice || it.price || 0) * (it.quantity || 1)) || 0);
            sum += rev;
          });
        });
      }
    } catch { }

    return sum;
  });

  // Internal manual POS payment accumulator
  private _manualPaymentBreakdown = signal<PaymentBreakdown>({
    cardPercent: 0,
    appPercent: 0,
    cashPercent: 0,
    totalTxns: 0
  });

  // Dynamic Payment Breakdown computed directly from ShiftService canteen transactions + POS sales
  readonly paymentBreakdown = computed<PaymentBreakdown>(() => {
    let cashCount = 0;
    let cardCount = 0;
    let appCount = 0;
    let totalTxns = 0;

    try {
      const ss = this.injector.get(ShiftService, null);
      const current = ss?.currentShift();
      if (current && current.transactions) {
        const canteenTxns = current.transactions.filter(t => t.type === 'canteen');
        for (const tx of canteenTxns) {
          totalTxns++;
          if (tx.paymentMethod === 'card') cardCount++;
          else if (tx.paymentMethod === 'vodafone' || tx.paymentMethod === 'instapay' || tx.paymentMethod === 'app' || tx.paymentMethod === 'room_session') appCount++;
          else cashCount++;
        }
      }
    } catch { }

    const manual = this._manualPaymentBreakdown();
    if (manual.totalTxns > 0) {
      totalTxns += manual.totalTxns;
      cashCount += Math.round((manual.cashPercent / 100) * manual.totalTxns);
      cardCount += Math.round((manual.cardPercent / 100) * manual.totalTxns);
      appCount += Math.round((manual.appPercent / 100) * manual.totalTxns);
    }

    if (totalTxns === 0) {
      return { totalTxns: 0, cashPercent: 0, cardPercent: 0, appPercent: 0 };
    }

    return {
      totalTxns,
      cashPercent: Math.round((cashCount / totalTxns) * 100),
      cardPercent: Math.round((cardCount / totalTxns) * 100),
      appPercent: Math.round((appCount / totalTxns) * 100)
    };
  });

  constructor() {
    if (this.authService.isAuthenticated()) {
      this.getProducts().subscribe();
      this.loadCategories();
    }
  }

  /**
   * Fetch unique categories from backend — GET /api/Products/categories
   */
  loadCategories(): void {
    this.productApi.getProductCategories().subscribe(cats => {
      if (cats && cats.length > 0) {
        const currentVals = new Set(this.categories().map(c => c.value.toLowerCase()));
        const toAdd = cats
          .filter(c => c && !currentVals.has(c.toLowerCase()))
          .map(c => ({ value: c, labelEn: c, labelAr: c }));
        if (toAdd.length > 0) {
          this.categories.update(list => [...list, ...toAdd]);
        }
      }
    });
  }

  /**
   * Delete product image only (Admin) — DELETE /api/Products/{id}/image
   */
  deleteProductImage(id: string): Observable<boolean> {
    return this.productApi.deleteProductImage(id).pipe(
      tap(success => {
        if (success) {
          this.productsState.update(list =>
            list.map(p => p.id === id ? { ...p, image: '' } : p)
          );
        }
      })
    );
  }

  /**
   * Get products from backend API (GET /api/Products).
   * Maps ProductDto[] -> CateringProduct[] and updates state.
   */
  getProducts(): Observable<CateringProduct[]> {
    if (!this.authService.isAuthenticated()) {
      return of([]);
    }

    this.isLoadingState.set(true);
    this.errorMessageState.set(null);

    return this.productApi.getProducts().pipe(
      map(dtoList => {
        const mapped = (dtoList || []).map(dto => this.mapDtoToProduct(dto));
        this.productsState.set(mapped);
        this.triggerLiveAlertsEvaluation();
        this.isLoadingState.set(false);
        return mapped;
      }),
      catchError((err) => {
        this.isLoadingState.set(false);
        const msg = err?.error?.message || err?.message || 'Failed to sync products from server';
        this.errorMessageState.set(msg);
        console.warn('[CateringService] Could not fetch products from API:', msg);
        return of([] as CateringProduct[]);
      })
    );
  }

  /** Alias for backward compatibility */
  syncWithBackend(): Observable<CateringProduct[]> {
    return this.getProducts();
  }

  /**
   * Derive real-world sold count & revenue for a product by cross-referencing
   * workspace sessions, classroom catering, and active shift canteen transactions.
   */
  private getProductSales(prodName: string, prodId?: string): { soldCount: number; totalRevenue: number } {
    let soldCount = 0;
    let totalRevenue = 0;
    const nameLower = (prodName || '').toLowerCase().trim();

    try {
      const ws = this.injector.get(WorkspaceService, null);
      const cs = this.injector.get(ClassroomService, null);
      const ss = this.injector.get(ShiftService, null);

      if (ws) {
        const allStudents = [...(ws.activeStudents() || []), ...(ws.historyStudents() || [])];
        for (const s of allStudents) {
          const items = s.cateringItems || (s as any).canteenOrders || [];
          for (const item of items) {
            const iName = (item.name || item.nameAr || item.product?.name || '').toLowerCase().trim();
            const iId = item.id || item.productId || item.product?.id;
            if ((prodId && iId === prodId) || (iName && (iName === nameLower || iName.includes(nameLower) || nameLower.includes(iName)))) {
              const qty = Number(item.quantity || item.qty || 1);
              const price = Number(item.unitPrice || item.price || item.product?.sellingPrice || 0);
              const rev = Number(item.totalPrice || item.total || (price * qty) || 0);
              soldCount += qty;
              totalRevenue += rev;
            }
          }
        }
      }

      if (cs) {
        for (const c of (cs.cards() || [])) {
          const items = c.cateringItems || [];
          for (const item of items) {
            const iName = (item.name || item.nameAr || item.product?.name || '').toLowerCase().trim();
            const iId = item.id || item.productId || item.product?.id;
            if ((prodId && iId === prodId) || (iName && (iName === nameLower || iName.includes(nameLower) || nameLower.includes(iName)))) {
              const qty = Number(item.quantity || item.qty || 1);
              const price = Number(item.unitPrice || item.price || item.product?.sellingPrice || 0);
              const rev = Number(item.totalPrice || item.total || (price * qty) || 0);
              soldCount += qty;
              totalRevenue += rev;
            }
          }
        }
      }

      if (ss) {
        const current = ss.currentShift();
        if (current && current.transactions) {
          for (const tx of current.transactions) {
            if (tx.type === 'canteen' && tx.details) {
              const det = tx.details.toLowerCase();
              if (det.includes(nameLower)) {
                const reg = new RegExp(`${nameLower}[^0-9x]*\\(x(\\d+)\\)`, 'i');
                const match = tx.details.match(reg);
                const qty = match ? Number(match[1]) : 1;
                soldCount += qty;
              }
            }
          }
        }
      }
    } catch { }

    return { soldCount, totalRevenue };
  }

  /**
   * Data Mapping: transforms backend ProductDto into frontend CateringProduct
   */
  private mapDtoToProduct(dto: ProductDto): CateringProduct {
    const margin = dto.piecePrice > 0
      ? Math.round(((dto.piecePrice - dto.cost) / dto.piecePrice) * 100)
      : 0;

    let isExpired = false;
    let expDateStr: string | undefined = undefined;
    if (dto.expireDate) {
      expDateStr = parseIsoToLocalDate(dto.expireDate);
      const parsed = parseIsoToLocalDateObj(dto.expireDate);
      if (!isNaN(parsed.getTime()) && parsed.getTime() < Date.now()) {
        isExpired = true;
      }
    }

    let status: ProductStatus = 'healthy';
    if (isExpired) {
      status = 'expired';
    } else if (dto.quantity === 0) {
      status = 'low_stock';
    } else if (dto.quantity <= 10) {
      status = 'low_stock';
    }

    const rawImg = (dto as any).imageUrl || (dto as any).ImageUrl || (dto as any).image || (dto as any).Image || (dto as any).imagePath || (dto as any).ImagePath || (dto as any).photoUrl || (dto as any).PhotoUrl;
    // Only resolve if image path looks like a real file (has extension), skip empty/null/placeholder values
    const hasValidExtension = rawImg && /\.(jpe?g|png|gif|webp|svg|bmp|ico)$/i.test(rawImg.trim());
    const resolvedImage = hasValidExtension ? resolveImageUrl(rawImg) : '';

    const existingProd = this.productsState().find(p => p.id === dto.id);
    const sessionSales = this.getProductSales(dto.name, dto.id);
    const soldCount = (dto as any).soldCount ?? (dto as any).salesCount ?? (dto as any).totalSales ?? (sessionSales.soldCount > 0 ? sessionSales.soldCount : (existingProd?.soldCount ?? 0));
    const totalRevenue = (dto as any).totalRevenue ?? (dto as any).revenue ?? (sessionSales.totalRevenue > 0 ? sessionSales.totalRevenue : (existingProd?.totalRevenue ?? (soldCount * dto.piecePrice)));

    const rawCat = (dto as any).category || existingProd?.category;
    const rawCatAr = (dto as any).categoryAr || existingProd?.categoryAr;

    // The backend stores the category code (e.g. "Coffee") or a custom name; show what is stored
    // and only guess from the product name when nothing was saved.
    const knownLabels: Record<string, string> = {
      Snacks: 'سناكس ومخبوزات', Beverages: 'مشروبات وعصائر', Coffee: 'قهوة وهوت درينكس',
      Meals: 'وجبات وسندوتشات', Merchandise: 'ميرش ومنتجات NOOK'
    };
    let category = rawCat;
    let categoryAr = rawCatAr || (rawCat ? (knownLabels[rawCat] || rawCat) : undefined);
    if (!category) {
      const inferred = inferCategoryFromName(dto.name);
      category = inferred.category;
      categoryAr = inferred.categoryAr;
    }

    return {
      id: dto.id,
      name: dto.name,
      nameAr: dto.name,
      category,
      categoryAr,
      sellingPrice: dto.piecePrice,
      costPrice: dto.cost,
      stock: dto.quantity,
      // No per-product reorder level in the API; the global low-stock threshold applies.
      reorderLevel: undefined,
      soldCount: soldCount,
      totalRevenue: totalRevenue,
      status: status,
      marginPercent: margin,
      barcode: dto.serialNo || '',
      image: resolvedImage,
      expirationDate: expDateStr,
      isExpired: isExpired
    };
  }

  addCategory(name: string, nameAr?: string): { value: string; labelEn: string; labelAr: string } {
    const trimmed = name.trim();
    const existing = this.categories().find(c => c.value.toLowerCase() === trimmed.toLowerCase() || c.labelAr === trimmed);
    if (existing) return existing;

    const newCat = {
      value: trimmed,
      labelEn: trimmed,
      labelAr: (nameAr || trimmed).trim()
    };

    this.categories.update(list => [...list, newCat]);
    return newCat;
  }

  /**
   * Create product (POST /api/Products).
   * Maps input to CreateProductDto/FormData, calls Layer 3 API, and maps returned ProductDto.
   */
  createProduct(input: CreateProductInput): Observable<CateringProduct> {
    const nameVal = (input.name || '').trim();
    let expireDateIso: string | undefined = undefined;
    if (input.expirationDate && input.expirationDate !== 'N/A' && input.expirationDate.trim() !== '') {
      const d = new Date(input.expirationDate);
      if (!isNaN(d.getTime())) {
        expireDateIso = d.toISOString();
      }
    }

    const file = input.imageFile || (input.image?.startsWith('data:') ? base64ToFile(input.image, 'product.png') : null);

    const formData = new FormData();
    formData.append('Name', nameVal);
    formData.append('name', nameVal);
    formData.append('PiecePrice', String(input.sellingPrice || 0));
    formData.append('piecePrice', String(input.sellingPrice || 0));
    formData.append('Cost', String(input.costPrice || 0));
    formData.append('cost', String(input.costPrice || 0));
    formData.append('Quantity', String(input.stock || 0));
    formData.append('quantity', String(input.stock || 0));
    if (input.barcode && input.barcode.trim()) {
      formData.append('SerialNo', input.barcode.trim());
      formData.append('serialNo', input.barcode.trim());
    }
    if (expireDateIso) {
      formData.append('ExpireDate', expireDateIso);
      formData.append('expireDate', expireDateIso);
    }
    if (file) {
      formData.append('imageFile', file, file.name);
      formData.append('file', file, file.name);
      formData.append('image', file, file.name);
      formData.append('Image', file, file.name);
    } else if (input.image && typeof input.image === 'string' && !input.image.startsWith('data:')) {
      formData.append('ImageUrl', input.image);
      formData.append('imageUrl', input.image);
    }
    if (input.category) {
      formData.append('Category', input.category);
      formData.append('category', input.category);
    }

    const api$ = this.productApi.createProduct(formData);

    return api$.pipe(
      switchMap(resDto => {
        if (file && resDto && resDto.id) {
          return this.productApi.uploadProductImage(resDto.id, file).pipe(
            map(uploadRes => {
              if (typeof uploadRes === 'string' && uploadRes.trim()) {
                resDto.imageUrl = uploadRes;
              } else if (uploadRes && typeof uploadRes === 'object' && uploadRes.imageUrl) {
                resDto.imageUrl = uploadRes.imageUrl;
              }
              return resDto;
            }),
            catchError(() => of(resDto))
          );
        }
        return of(resDto);
      }),
      map(resDto => {
        const product = this.mapDtoToProduct(resDto);
        if (input.category) {
          product.category = input.category;
          product.categoryAr = input.categoryAr || input.category;
        }
        if (input.nameAr) product.nameAr = input.nameAr;
        if (input.reorderLevel !== undefined) product.reorderLevel = input.reorderLevel;

        this.productsState.update(list => [product, ...list.filter(p => p.id !== product.id)]);
        this.triggerLiveAlertsEvaluation();
        return product;
      })
    );
  }

  /** Alias for backward compatibility */
  addProduct(input: CreateProductInput): Observable<CateringProduct> {
    return this.createProduct(input);
  }

  /**
   * Update product (PUT /api/Products/{id}).
   */
  updateProduct(updated: CateringProduct): Observable<CateringProduct> {
    const nameVal = (updated.name || '').trim();
    let expireDateIso: string | undefined = undefined;
    if (updated.expirationDate && updated.expirationDate !== 'N/A' && updated.expirationDate.trim() !== '') {
      const d = new Date(updated.expirationDate);
      if (!isNaN(d.getTime())) {
        expireDateIso = d.toISOString();
      }
    }

    const file = updated.imageFile || (updated.image?.startsWith('data:') ? base64ToFile(updated.image, 'product.png') : null);

    const formData = new FormData();
    formData.append('Name', nameVal);
    formData.append('name', nameVal);
    formData.append('PiecePrice', String(updated.sellingPrice || 0));
    formData.append('piecePrice', String(updated.sellingPrice || 0));
    formData.append('Cost', String(updated.costPrice || 0));
    formData.append('cost', String(updated.costPrice || 0));
    formData.append('Quantity', String(updated.stock || 0));
    formData.append('quantity', String(updated.stock || 0));
    if (updated.barcode && updated.barcode.trim()) {
      formData.append('SerialNo', updated.barcode.trim());
      formData.append('serialNo', updated.barcode.trim());
    }
    if (expireDateIso) {
      formData.append('ExpireDate', expireDateIso);
      formData.append('expireDate', expireDateIso);
    }
    if (file) {
      formData.append('imageFile', file, file.name);
      formData.append('file', file, file.name);
      formData.append('image', file, file.name);
      formData.append('Image', file, file.name);
    } else if (updated.image && typeof updated.image === 'string' && !updated.image.startsWith('data:')) {
      formData.append('ImageUrl', updated.image);
      formData.append('imageUrl', updated.image);
    } else if (updated.image === '' || updated.image === null) {
      formData.append('removeImage', 'true');
      formData.append('RemoveImage', 'true');
    }
    if (updated.category) {
      formData.append('Category', updated.category);
      formData.append('category', updated.category);
    }

    const api$ = this.productApi.updateProduct(updated.id, formData);

    return api$.pipe(
      switchMap(resDto => {
        if (file && resDto && resDto.id) {
          return this.productApi.uploadProductImage(resDto.id, file).pipe(
            map(uploadRes => {
              if (typeof uploadRes === 'string' && uploadRes.trim()) {
                resDto.imageUrl = uploadRes;
              } else if (uploadRes && typeof uploadRes === 'object' && uploadRes.imageUrl) {
                resDto.imageUrl = uploadRes.imageUrl;
              }
              return resDto;
            }),
            catchError(() => of(resDto))
          );
        }
        return of(resDto);
      }),
      map(resDto => {
        const product = this.mapDtoToProduct(resDto);
        product.category = updated.category;
        product.categoryAr = updated.categoryAr;
        if (updated.nameAr) product.nameAr = updated.nameAr;
        if (updated.reorderLevel !== undefined) product.reorderLevel = updated.reorderLevel;
        if (updated.image === '' && !file) {
          product.image = '';
        }
        this.productsState.update(list => list.map(p => p.id === product.id ? product : p));
        this.triggerLiveAlertsEvaluation();
        return product;
      })
    );
  }

  /**
   * Delete product (DELETE /api/Products/{id}).
   */
  deleteProduct(id: string): Observable<boolean> {
    return this.productApi.deleteProduct(id).pipe(
      tap(() => {
        this.productsState.update(list => list.filter(p => p.id !== id));
        this.triggerLiveAlertsEvaluation();
      })
    );
  }

  /**
   * Process POS sale and sync stock deduction directly with backend API.
   */
  /** A direct sale whose shift record failed: tell the cashier (the money is not on the server's shift). */
  notifySaleNotRecorded(err: unknown): void {
    this.injector.get<any>(NotificationService as any, null)?.error?.(
      this.langService.tf('catSaleNotRecorded', { error: extractApiErrorMessage(err, this.langService.t().connectionErrorFallback) })
    );
  }

  processPosSale(sale: {
    items: { product: CateringProduct; quantity: number; unitPrice: number; totalPrice: number }[];
    paymentMethod: 'cash' | 'card' | 'app';
    total: number;
    /** false when the items are added to a session: the session catering API already deducts stock */
    deductStockOnServer?: boolean;
  }): void {
    // 1. Sync quantity reduction with backend for each item (standalone sales only)
    for (const item of (sale.deductStockOnServer === false ? [] : sale.items)) {
      const current = this.productsState().find(p => p.id === item.product.id);
      if (current) {
        // The server has no "decrease stock" call, only "set product". Read its live quantity first so a sale on
        // another device (or a stale list here) is not overwritten, and send the category too: a PUT without it
        // cleared the product's category (QA: the product jumped to the default category after one sale).
        this.productApi.getProduct(current.id).pipe(
          switchMap((live) => this.productApi.updateProduct(current.id, {
            Name: live?.name || current.name,
            PiecePrice: live?.piecePrice ?? current.sellingPrice,
            Cost: live?.cost ?? current.costPrice,
            Quantity: Math.max(0, Number(live?.quantity ?? current.stock) - item.quantity),
            SerialNo: live?.serialNo || current.barcode || undefined,
            ImageUrl: live?.imageUrl || current.image || undefined,
            ExpireDate: live?.expireDate || (current.expirationDate && current.expirationDate !== 'N/A' ? current.expirationDate : undefined),
            Category: live?.category || current.category || undefined
          }))
        ).subscribe({
          error: (err) => {
            this.injector.get<any>(NotificationService as any, null)?.error?.(this.langService.tf('catStockSyncFailed', { name: current.name, error: extractApiErrorMessage(err, this.langService.t().connectionErrorFallback) }));
            this.syncWithBackend().subscribe({ error: () => { /* best effort: a failure here is ignored on purpose */ } });
          }
        });
      }
    }

    // 2. Update local signals
    this.productsState.update(list => {
      return list.map(prod => {
        const found = sale.items.find(i => i.product.id === prod.id);
        if (!found) return prod;

        const newStock = Math.max(0, prod.stock - found.quantity);
        const newSoldCount = (prod.soldCount || 0) + found.quantity;
        const newTotalRevenue = (prod.totalRevenue || 0) + found.totalPrice;
        const reorder = prod.reorderLevel !== undefined ? prod.reorderLevel : 10;

        let status: ProductStatus = prod.status;
        if (newStock === 0) {
          status = 'low_stock';
        } else if (newStock <= reorder) {
          status = 'low_stock';
        }

        return {
          ...prod,
          stock: newStock,
          soldCount: newSoldCount,
          totalRevenue: newTotalRevenue,
          status
        };
      });
    });
    this.triggerLiveAlertsEvaluation();

    // 3. Update manual payment breakdown statistics
    this._manualPaymentBreakdown.update(pb => {
      const totalTxns = pb.totalTxns + 1;
      let cash = pb.cashPercent;
      let card = pb.cardPercent;
      let app = pb.appPercent;
      if (sale.paymentMethod === 'cash') cash++;
      else if (sale.paymentMethod === 'card') card++;
      else if (sale.paymentMethod === 'app') app++;

      return {
        totalTxns,
        cashPercent: totalTxns > 0 ? Math.round((cash / totalTxns) * 100) : 0,
        cardPercent: totalTxns > 0 ? Math.round((card / totalTxns) * 100) : 0,
        appPercent: totalTxns > 0 ? Math.round((app / totalTxns) * 100) : 0
      };
    });
  }
}