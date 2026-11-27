import { Injectable, signal, computed, inject, Injector } from '@angular/core';
import { Observable, of, map, catchError, tap, forkJoin, switchMap } from 'rxjs';
import { ClassroomCard, ClassroomStatus, SelectableRoom, CateringProductItem, ClassroomOvertimeResult, ClassroomCheckoutPayload, AdminReservation, ClassroomDto, ClassroomDetailDto, CreateClassroomDto, UpdateClassroomDto, CheckoutClassroomDto, ReservationDto, CreateReservationDto, UpdateReservationDto, CheckReservationConflictDto, ReservationConflictCheckResultDto, CancelReservationDayDto, CreateClassroomFromReservationDto, ClassroomTypeEnum } from '../models/classroom.model';
import { ClassroomApiService } from './api/classroom-api.service';
import { ReservationApiService } from './api/reservation-api.service';
import { RoomApiService } from './api/room-api.service';
import { InstructorApiService } from './api/instructor-api.service';
import { CouponApiService } from './api/coupon-api.service';
import { PricingPlanApiService } from './api/pricing-plan-api.service';
import { resolveImageUrl } from '../utils/image-url.util';
import { ShiftService } from './shift.service';
import { AuthService } from './auth.service';
import { LanguageService } from './language.service';
import { CateringService } from './catering.service';
import { NotificationService } from './notification.service';
import { RoomPricingService } from './room-pricing.service';
import {
  parseIsoToLocal12h,
  parseIsoToLocal24h,
  parseIsoToLocalDate,
  parseIsoToLocalDateObj,
  getTodayDateISO,
  convertMinutesTo12h,
  convertMinutesTo24h,
  parseTimeToMinutes,
  addDaysToDateISO, formatLocalDateToISO } from '../utils/date-time.util';
import { calculateSessionDurationAndOvertime } from '../utils/session-lifecycle.util';
import { extractApiErrorMessage } from '../utils/api-error.util';

/**
 * Clean Architecture Layer 4: Feature Service
 * Brain and state management for Classroom and Reservation domains.
 * Pure Observable data flow, 100% connected to Backend API.
 * NO localStorage database caching, NO mock data fallbacks.
 */
@Injectable({
  providedIn: 'root'
})
export class ClassroomService {
  private classroomApi = inject(ClassroomApiService);
  private reservationApi = inject(ReservationApiService);
  private roomApi = inject(RoomApiService);
  private instructorApi = inject(InstructorApiService);
  private couponApi = inject(CouponApiService);
  private pricingPlanApi = inject(PricingPlanApiService);
  private shiftService = inject(ShiftService);
  private authService = inject(AuthService);
  private langService = inject(LanguageService);
  private cateringService = inject(CateringService);
  private roomPricing = inject(RoomPricingService);
  private injector = inject(Injector);

  public triggerLiveAlertsEvaluation(): void {
    try {
      const notif = this.injector.get<any>(NotificationService as any, null);
      if (notif && typeof notif.evaluateLiveAlerts === 'function') {
        notif.evaluateLiveAlerts();
      }
    } catch {}
  }

  // ============================================================
  // REACTIVE STATE SIGNALS
  // ============================================================
  private cardsState = signal<ClassroomCard[]>([]);
  private reservationsState = signal<AdminReservation[]>([]);
  private roomsState = signal<SelectableRoom[]>([]);
  private instructorsState = signal<any[]>([]);
  private canteenProductsState = signal<CateringProductItem[]>([]);
  private activeCheckoutCardState = signal<ClassroomCard | null>(null);
  private completedSessionsState = signal<ClassroomCard[]>([]);
  private loadingState = signal<boolean>(false);
  private errorState = signal<string | null>(null);

  /** Public Readonly Signals */
  readonly cards = this.cardsState.asReadonly();
  readonly completedClassroomSessions = this.completedSessionsState.asReadonly();
  readonly reservations = this.reservationsState.asReadonly();
  readonly rooms = this.roomsState.asReadonly();
  readonly instructors = this.instructorsState.asReadonly();
  readonly canteenProducts = this.canteenProductsState;
  readonly activeCheckoutCard = this.activeCheckoutCardState.asReadonly();
  readonly isLoading = this.loadingState.asReadonly();
  readonly error = this.errorState.asReadonly();

  /** Computed Room Status Counts */
  readonly totalRooms = computed(() => this.roomsState().length);
  readonly availableRoomsCount = computed(() => {
    const total = this.roomsState().length;
    const active = this.cardsState().filter(c => c.status === 'active').length;
    return Math.max(0, total - active);
  });

  // In-memory classroom catering & instructor caches (ZERO localStorage)
  private instructorCacheMem = new Map<string, string>();
  private metaCacheMem = new Map<string, { instructor?: string; phone?: string; email?: string; activity?: string }>();
  private cateringCacheMem = new Map<string, { total: number; items: any[] }>();
  private instructorMap = new Map<string, any>();

  public getClassroomInstructorCache(cardId: string): string | null {
    return this.instructorCacheMem.get(cardId) || null;
  }

  public setClassroomInstructorCache(cardId: string, instructor: string): void {
    if (instructor && instructor.trim() && instructor !== '-') {
      this.instructorCacheMem.set(cardId, instructor.trim());
    }
  }

  public getClassroomMetaCache(cardId: string): { instructor?: string; phone?: string; email?: string; activity?: string } | null {
    if (!cardId) return null;
    return this.metaCacheMem.get(cardId) || null;
  }

  public setClassroomMetaCache(cardId: string, data: { instructor?: string; phone?: string; email?: string; activity?: string }): void {
    if (!cardId) return;
    const existing = this.getClassroomMetaCache(cardId) || {};
    const merged = { ...existing };
    if (data.instructor && data.instructor.trim() && data.instructor !== '-') merged.instructor = data.instructor.trim();
    if (data.phone && data.phone.trim()) merged.phone = data.phone.trim();
    if (data.email && data.email.trim()) merged.email = data.email.trim();
    if (data.activity && data.activity.trim() && data.activity !== '-') merged.activity = data.activity.trim();
    this.metaCacheMem.set(cardId, merged);
  }

  /** Fetch detailed classroom session info from GET /api/Classrooms/{id} */
  public getClassroomDetails(id: string): Observable<ClassroomDetailDto | null> {
    if (!id || !/^[0-9a-fA-F-]{36}$/.test(id)) return of(null);
    return this.classroomApi.getClassroomById(id).pipe(
      tap(detail => {
        if (detail) {
          const phone = detail.instructorPhoneNumber || (detail as any).instructorPhone || (detail as any).phone;
          const email = (detail as any).instructorEmail || (detail as any).email;
          const instructor = detail.instructorName || detail.note;
          const activity = detail.activity || (detail as any).title;
          if (phone || email || instructor || activity) {
            this.setClassroomMetaCache(id, {
              phone: phone || undefined,
              email: email || undefined,
              instructor: instructor || undefined,
              activity: activity || undefined
            });
          }
          this.cardsState.update(cards => cards.map(c => {
            if (c.id === id) {
              return {
                ...c,
                phone: phone || c.phone,
                email: email || c.email,
                instructor: (instructor && instructor !== '-') ? instructor : c.instructor,
                activity: (activity && activity !== '-') ? activity : c.activity
              };
            }
            return c;
          }));
        }
      }),
      catchError(() => of(null))
    );
  }

  public getClassroomCateringCache(cardId: string): { total: number; items: any[] } | null {
    if (!cardId) return null;
    return this.cateringCacheMem.get(cardId) || null;
  }

  public setClassroomCateringCache(cardId: string, total: number, items: any[]): void {
    if (!cardId) return;
    this.cateringCacheMem.set(cardId, { total, items });
  }

  public removeClassroomCateringCache(cardId: string): void {
    if (!cardId) return;
    this.cateringCacheMem.delete(cardId);
  }

  /** Load and cache all instructors from backend API */
  public loadInstructors(): Observable<any[]> {
    return this.instructorApi.getInstructors().pipe(
      tap(instructors => {
        if (instructors && instructors.length > 0) {
          this.instructorMap.clear();
          instructors.forEach(ins => this.instructorMap.set(ins.id, ins));
          this.instructorsState.set(instructors);
        }
      }),
      catchError(err => {
        console.warn('[ClassroomService] loadInstructors error:', err);
        return of(this.instructorsState());
      })
    );
  }

  /** Sync catering items directly from backend API for a classroom session */
  syncClassroomCatering(classroomId: string): void {
    if (!classroomId || !/^[0-9a-fA-F-]{36}$/.test(classroomId)) return;

    this.classroomApi.getCateringItems(classroomId).subscribe({
      next: (items) => {
        if (items && Array.isArray(items) && items.length > 0) {
          const currentCard = this.cardsState().find(c => c.id === classroomId);
          const currentItems = currentCard?.cateringItems || [];
          const allProducts = this.cateringService.products();

          const enrichedItems = items.map(it => {
            const prodId = it.productId || (it as any).product?.id || it.id;
            const prod = allProducts.find(p => p.id === prodId);
            const existing = currentItems.find(c => c.productId === prodId || c.id === it.id);

            const name = it.name || it.productName || (it as any).product?.nameAr || (it as any).product?.name || existing?.name || prod?.nameAr || prod?.name || 'صنف كاترنج';
            // the server's "cost" is what was charged for the line; before, it was ignored and the line was
            // priced at today's product price
            const quantity = Number(it.quantity || existing?.quantity || 1);
            const charged = it.cost != null ? Number(it.cost) : null;
            const unitPrice = Number(it.unitPrice || (charged != null && quantity ? charged / quantity : 0) || (it as any).price || existing?.unitPrice || prod?.sellingPrice || 0);
            const totalPrice = Number(it.totalPrice || charged || (it as any).total || (unitPrice * quantity) || existing?.totalPrice || (prod?.sellingPrice ? prod.sellingPrice * quantity : 0));

            return {
              ...it,
              id: it.id || existing?.id || `${Date.now()}_${Math.random()}`,
              productId: prodId,
              name,
              nameAr: (it as any).nameAr || existing?.nameAr || prod?.nameAr,
              unitPrice,
              quantity,
              totalPrice,
              price: totalPrice,
              product: (it as any).product || existing?.product || prod
            };
          });

          const total = enrichedItems.reduce((sum, it) => sum + (it.totalPrice || it.price || 0), 0);
          const roundedTotal = +total.toFixed(2);
          const finalTotal = roundedTotal > 0 ? roundedTotal : (currentCard?.catering || 0);

          this.setClassroomCateringCache(classroomId, finalTotal, enrichedItems);
          if (currentCard?.roomId) {
            this.setClassroomCateringCache(currentCard.roomId, finalTotal, enrichedItems);
          }
          this.cardsState.update(cards =>
            cards.map(c => c.id === classroomId ? { ...c, catering: finalTotal, cateringItems: enrichedItems } : c)
          );
        }
      },
      error: () => { /* best effort: a failure here is ignored on purpose */ }
    });
  }

  constructor() {
    if (typeof window !== 'undefined') {
      try {
        Object.keys(localStorage).forEach(key => {
          if (key.startsWith('nook_catering_classroom_') || key.startsWith('nook_instructor_classroom_') || key.startsWith('nook_meta_classroom_') || key.startsWith('nook_room_meta_')) {
            localStorage.removeItem(key);
          }
        });
      } catch {}
    }
    if (this.authService.isAuthenticated()) {
      this.syncWithBackend();
    }
  }

  // ============================================================
  // BACKEND SYNCHRONIZATION & DATA FETCHING
  // ============================================================

  /** Background refresh of bookings and reservations (LiveRefreshService): no loading spinner. */
  public refreshSilently(): void {
    if (!this.authService.isAuthenticated()) return;
    forkJoin([
      this.loadClassrooms({ DateFrom: addDaysToDateISO(-1) }, true),
      this.loadReservations()
    ]).subscribe({ error: () => { /* best effort: a failure here is ignored on purpose */ } });
  }

  /** Complete backend data synchronization */
  public syncWithBackend(): void {
    if (!this.authService.isAuthenticated()) return;
    // From yesterday, so a session that started before midnight and is still running is loaded.
    const fromIso = addDaysToDateISO(-1);
    forkJoin([
      this.loadInstructors(),
      this.loadRooms()
    ]).subscribe({
      next: () => {
        forkJoin([
          this.loadClassrooms({ DateFrom: fromIso }),
          this.loadReservations()
        ]).subscribe();
      },
      error: () => {
        this.loadClassrooms({ DateFrom: fromIso }).subscribe();
        this.loadReservations().subscribe();
      }
    });
  }

  /** Load rooms from GET /api/Rooms & pricing plans from /api/PricingPlans */
  public loadRooms(): Observable<SelectableRoom[]> {
    return forkJoin({
      rooms: this.roomApi.getRooms().pipe(catchError(() => of([]))),
      plans: this.pricingPlanApi.getPricingPlans().pipe(catchError(() => of([])))
    }).pipe(
      map(({ rooms, plans }) => {
        this.roomPricing.syncPrices(rooms, plans);
        const activeRooms = (rooms || []).filter(r => r.isActive !== false && r.supportsClassroom !== false);
        const themes = ['brown', 'blue', 'purple', 'emerald', 'orange', 'rose'] as const;
        const roomImages = [
          '/images/rooms/room-workshop.jpg',
          '/images/rooms/room-studio.jpg',
          '/images/rooms/room-design.jpg'
        ];
        const mapped: SelectableRoom[] = activeRooms.map((r, idx) => {
          const resolved = resolveImageUrl(r.imageUrl);
          const roomImg = resolved || roomImages[idx % roomImages.length];
          const rate = this.roomPricing.getRoomHourlyRate(r);
          const matchedPlan = (plans || []).find((p: any) => p.roomId === r.id && p.scope === 2) || (plans || []).find((p: any) => p.roomId === r.id);
          let planCap: number | undefined;
          if (matchedPlan?.note) {
            const m = String(matchedPlan.note).match(/capacity:\s*(\d+)/i);
            if (m) planCap = Number(m[1]);
          }
          const cap = r.capacity || planCap || 20;
          return {
            id: r.id,
            name: r.name,
            nameAr: r.name,
            nameEn: r.nameEn || r.name,
            type: 'Classroom',
            capacity: cap,
            maxCapacity: cap,
            hourlyRate: rate,
            image: roomImg,
            imageUrl: roomImg,
            colorTheme: themes[idx % themes.length],
            accentColor: '#f5b921'
          };
        });
        if (mapped.length > 0) {
          this.roomsState.set(mapped);
          return mapped;
        }
        return this.roomsState();
      }),
      catchError(err => {
        console.warn('[ClassroomService] Failed to load rooms from API:', err);
        return of(this.roomsState());
      })
    );
  }

  private completedCardIds = new Set<string>();

  /** Load classroom sessions from GET /api/Classrooms */
  public loadClassrooms(params?: any, silent = false): Observable<ClassroomCard[]> {
    if (!silent) this.loadingState.set(true);
    this.errorState.set(null);

    const effectiveParams = params !== undefined ? params : { DateFrom: addDaysToDateISO(-1) };
    return this.classroomApi.getClassrooms(effectiveParams).pipe(
      map(classrooms => {
        const themes = ['brown', 'blue', 'purple', 'emerald', 'orange', 'rose'] as const;
        const currentRooms = this.roomsState();

        const mappedCards: ClassroomCard[] = (classrooms || []).map((c: ClassroomDto, idx: number) => {
          const statusVal = c.status !== undefined && c.status !== null ? String(c.status).toLowerCase() : '';
          const statusNum = Number(c.status);

          // Item 13: Strict Manual Checkout — Ending scheduled time != Check-out.
          // Room stays active ('In Session') with live overtime calculation until staff explicitly checks it out.
          const isExplicitlyCompleted = this.completedCardIds.has(c.id) ||
            statusNum === 2 || statusVal === '2' || statusVal === 'completed' || statusVal === 'left' ||
            (c as any).isCompleted === true || !!c.checkedOutByStaffId || !!(c as any).checkedOutAt;
          const isCancelled = statusNum === 4 || statusVal === '4' || statusVal === 'cancelled';
          const isScheduled = (statusNum === 3 || statusVal === '3' || statusVal === 'scheduled') && !isExplicitlyCompleted;
          const isActive = !isExplicitlyCompleted && !isCancelled;

          const roomMatch = currentRooms.find(r => r.id === c.roomId || (c.roomName && r.name.toLowerCase() === c.roomName.toLowerCase()));

          const timeFromStr = this.parseIsoToLocal12h(c.timeFrom) || (c.startTime ? this.parseIsoToLocal12h(c.startTime) : '-');
          let timeToStr = this.parseIsoToLocal12h(c.timeTo) || (c.endTime ? this.parseIsoToLocal12h(c.endTime) : '-');

          const bookingDateStr = this.parseIsoToLocalDate(c.date || c.bookingDate || c.timeFrom || c.startTime);

          const duration = c.durationHours && c.durationHours > 0 ? c.durationHours : 2;
          if (!timeToStr || timeToStr === '-' || timeToStr === timeFromStr) {
            if (timeFromStr && timeFromStr !== '-') {
              const startMins = this.parseTimeToMinutes(timeFromStr);
              const endMins = (startMins + Math.round(duration * 60)) % (24 * 60);
              timeToStr = this.convertMinutesTo12h(endMins);
            }
          }

          let computedStatus: ClassroomStatus;
          if (isExplicitlyCompleted) {
            computedStatus = 'completed';
          } else if (isCancelled) {
            computedStatus = 'cancelled';
          } else if (statusNum === 1 || statusVal === '1' || statusVal === 'active') {
            computedStatus = 'active';
          } else if (isScheduled) {
            const todayISO = this.getTodayDateISO();
            const isToday = bookingDateStr === todayISO;
            const nowMinutes = (new Date()).getHours() * 60 + (new Date()).getMinutes();
            const startMins = this.parseTimeToMinutes(timeFromStr);
            if (isToday && nowMinutes >= startMins) {
              computedStatus = 'active';
            } else {
              computedStatus = 'scheduled';
            }
          } else if (isActive) {
            computedStatus = 'active';
          } else {
            computedStatus = 'available';
          }

          const elapsed = computedStatus === 'active' ? this.calculateElapsed(timeFromStr, bookingDateStr) : `${duration}h session`;

          const isArabic = this.langService.isArabic();
          const overtimeInfo = this.calculateOvertimeAndAlerts({
            startTime: timeFromStr,
            endTime: timeToStr,
            bookingDate: bookingDateStr,
            status: computedStatus,
            durationHours: duration
          } as ClassroomCard, isArabic);

          // 1. Check direct instructor fields on the DTO
          let resolvedInstructor: string | null =
            (c.instructorName && c.instructorName.trim() && c.instructorName.trim() !== '-' ? c.instructorName.trim() : null) ||
            ((c as any).instructor_name && (c as any).instructor_name.trim() !== '-' ? (c as any).instructor_name.trim() : null) ||
            ((c as any).InstructorName && (c as any).InstructorName.trim() !== '-' ? (c as any).InstructorName.trim() : null) ||
            (typeof (c as any).instructor === 'string' && (c as any).instructor.trim() !== '-' ? (c as any).instructor.trim() : null) ||
            ((c as any).instructor?.name && (c as any).instructor.name.trim() !== '-' ? (c as any).instructor.name.trim() : null) ||
            (typeof (c as any).Instructor === 'string' && (c as any).Instructor.trim() !== '-' ? (c as any).Instructor.trim() : null) ||
            ((c as any).Instructor?.name && (c as any).Instructor.name.trim() !== '-' ? (c as any).Instructor.name.trim() : null) ||
            null;

          // 2. Lookup via instructorId in cached instructorMap
          const insId = c.instructorId || (c as any).InstructorId;
          if (!resolvedInstructor && insId) {
            const foundIns = this.instructorMap.get(insId);
            if (foundIns?.name && foundIns.name.trim()) {
              resolvedInstructor = foundIns.name.trim();
            }
          }

          // 3. Fallback to localStorage cache
          if (!resolvedInstructor && c.id) {
            const cached = this.getClassroomInstructorCache(c.id);
            if (cached && cached.trim() && cached !== '-') {
              resolvedInstructor = cached.trim();
            }
          }

          // 4. Fallback to in-memory card state
          if (!resolvedInstructor && c.id) {
            const memCard = this.cardsState().find(card => card.id === c.id);
            if (memCard?.instructor && memCard.instructor.trim() && memCard.instructor !== '-') {
              resolvedInstructor = memCard.instructor.trim();
            }
          }

          // 5. Fallback to c.note (if not a placeholder)
          if (!resolvedInstructor && c.note && c.note.trim() && c.note.trim() !== '-') {
            const cleanNote = c.note.trim();
            if (!cleanNote.startsWith('-') && !cleanNote.toLowerCase().includes('classroom') && !cleanNote.toLowerCase().includes('hall')) {
              resolvedInstructor = cleanNote;
            }
          }

          // 6. Fallback to instructor phone if available
          if (!resolvedInstructor && c.instructorPhoneNumber && c.instructorPhoneNumber.trim()) {
            resolvedInstructor = c.instructorPhoneNumber.trim();
          }

          // Clean up corrupted placeholder strings like "- - Classroom" or "- - jkk"
          if (resolvedInstructor) {
            resolvedInstructor = resolvedInstructor.replace(/^[-–—\s]+/, '').trim();
            if (resolvedInstructor.startsWith('-') || resolvedInstructor.length < 2) {
              resolvedInstructor = '-';
            }
          }

          if (!resolvedInstructor) {
            resolvedInstructor = '-';
          }

          // Cache for future loads
          if (c.id && resolvedInstructor !== '-') {
            this.setClassroomInstructorCache(c.id, resolvedInstructor);
          }

          // Resolve activity
          let resolvedActivity = c.activity && c.activity.trim() && c.activity.trim() !== '-' ? c.activity.trim() : null;
          if (!resolvedActivity) {
            if (c.note && c.note.trim() && c.note.trim() !== resolvedInstructor && c.note.trim() !== '-') {
              resolvedActivity = c.note.trim();
            } else {
              resolvedActivity = '-';
            }
          }

          const hourlyRate = c.hourlyRate || roomMatch?.hourlyRate || 0;
          let normalRental = c.reservationCost ?? c.rentalCost ?? 0;
          if (normalRental <= 0 || normalRental > 50000) {
            normalRental = +(duration * hourlyRate).toFixed(2);
          }

          const cachedMeta = c.id ? this.getClassroomMetaCache(c.id) : null;
          const phoneVal = c.instructorPhoneNumber || c.instructorPhone || (c as any).phone || (c as any).phoneNumber || cachedMeta?.phone || (insId ? (this.instructorMap.get(insId)?.phoneNumber || this.instructorMap.get(insId)?.phone) : undefined) || undefined;
          const emailVal = (c as any).instructorEmail || (c as any).email || cachedMeta?.email || (insId ? this.instructorMap.get(insId)?.email : undefined) || undefined;

          if (c.id && (phoneVal || emailVal || resolvedInstructor !== '-')) {
            this.setClassroomMetaCache(c.id, {
              instructor: resolvedInstructor !== '-' ? resolvedInstructor : undefined,
              phone: phoneVal,
              email: emailVal,
              activity: resolvedActivity !== '-' ? resolvedActivity : undefined
            });
          }

          return {
            id: c.id,
            reservationId: c.reservationId || (c as any).sourceReservationId || undefined,
            roomId: c.roomId || roomMatch?.id,
            instructorId: insId || undefined,
            name: c.roomName || roomMatch?.name || this.langService.t().resUnknownRoom,
            activity: resolvedActivity,
            instructor: resolvedInstructor,
            phone: phoneVal,
            email: emailVal,
            status: computedStatus,
            image: roomMatch?.image || '/images/rooms/room-workshop.jpg',
            colorTheme: themes[idx % themes.length],
            accentColor: '#f5b921',
            hourlyRate: hourlyRate,
            startTime: timeFromStr,
            endTime: timeToStr,
            bookingDate: bookingDateStr,
            durationHours: duration,
            elapsed: elapsed,
            timeAlertStatus: overtimeInfo.alertStatus,
            timeAlertMessage: overtimeInfo.alertMessage,
            overdueMinutes: overtimeInfo.overdueMinutes,
            rental: normalRental,
            catering: (() => {
              const cached = this.getClassroomCateringCache(c.id) || (c.roomId ? this.getClassroomCateringCache(c.roomId) : null);
              const apiVal = Number(c.cateringTotal ?? (c as any).catering ?? (c as any).cateringCost) || 0;
              if (apiVal > 0) return apiVal;
              if (cached?.total && cached.total > 0) return cached.total;
              return undefined;
            })(),
            cateringItems: (() => {
              const cached = this.getClassroomCateringCache(c.id) || (c.roomId ? this.getClassroomCateringCache(c.roomId) : null);
              if (cached?.items && cached.items.length > 0) return cached.items;
              return (c as any).cateringItems || undefined;
            })(),
            printingCharges: c.printing || c.printingCharges || 0,
            note: c.note || (c as any).notes || undefined,
            notes: c.note || (c as any).notes || undefined
          };
        });

        const existingCompleted = this.cardsState().filter(c => c.status === 'completed' || this.completedCardIds.has(c.id));
        const mergedCards = [...mappedCards];
        for (const comp of existingCompleted) {
          if (!mergedCards.some(c => c.id === comp.id)) {
            mergedCards.push(comp);
          }
        }

        this.cardsState.set(mergedCards);

        // Retain completed sessions for today's completed ledger
        const completedFromApi = mappedCards.filter(c => c.status === 'completed');
        if (completedFromApi.length > 0) {
          this.completedSessionsState.update(current => {
            const combined = [...current];
            for (const c of completedFromApi) {
              if (!combined.some(existing => existing.id === c.id)) {
                combined.push(c);
              }
            }
            return combined;
          });
        }

        this.loadingState.set(false);

        // Sync catering items from backend API for active classroom sessions
        mappedCards.filter(cd => cd.status === 'active').forEach(cd => {
          if (cd.id && /^[0-9a-fA-F-]{36}$/.test(cd.id)) {
            this.syncClassroomCatering(cd.id);
          }
        });

        return mappedCards;
      }),
      catchError(err => {
        console.error('[ClassroomService] Failed to load classrooms from API:', err);
        this.errorState.set(err?.message || this.langService.t().resLoadSessionsFailed);
        this.loadingState.set(false);
        return of([]);
      })
    );
  }

  /** Load scheduled reservations from GET /api/Reservations */
  public loadReservations(params?: any): Observable<AdminReservation[]> {
    return this.reservationApi.getReservations(params).pipe(
      map(reservations => {
        const currentRooms = this.roomsState();
        const todayISO = this.getTodayDateISO();
        const mapped: AdminReservation[] = [];

        for (const r of reservations || []) {
          const roomMatch = currentRooms.find(rm => rm.id === r.roomId || (r.roomName && rm.name.toLowerCase() === r.roomName.toLowerCase()));
          const sTime = this.parseIsoToLocal24h(r.timeFrom) || '09:00';
          let eTime = this.parseIsoToLocal24h(r.timeTo) || '11:00';

          const startMins = this.parseTimeToMinutes(sTime);
          let endMins = this.parseTimeToMinutes(eTime);
          if (endMins <= startMins) {
            endMins = startMins + 120;
            eTime = this.convertMinutesTo24h(endMins);
          }
          const diffMinutes = endMins - startMins;
          const durHours = diffMinutes > 0 ? +(diffMinutes / 60).toFixed(1) : 2;

          const baseDateStr = this.parseIsoToLocalDate(r.dateFrom) || todayISO;
          // The server stores a recurrenceFrequency even for one-off reservations, so a reservation is
          // recurring only when it spans more than one day (or is open-ended).
          const endDateStr = this.parseIsoToLocalDate(r.dateTo);
          const isRecurring = !!r.isOngoing || (!!endDateStr && endDateStr !== baseDateStr) ||
            (Array.isArray(r.upcomingSessions) && r.upcomingSessions.length > 1);

          if (isRecurring) {
            let sessionDates: string[];
            if (Array.isArray(r.upcomingSessions) && r.upcomingSessions.length > 0) {
              sessionDates = r.upcomingSessions.map(s => this.parseIsoToLocalDate(s)).filter((d): d is string => !!d);
              if (baseDateStr && !sessionDates.includes(baseDateStr)) {
                sessionDates.unshift(baseDateStr);
              }
            } else {
              sessionDates = this.calculateRecurrenceDates(r);
            }

            const canceledSet = new Set(r.canceledDates || []);
            sessionDates = sessionDates.filter(d => !canceledSet.has(d));

            if (sessionDates.length === 0 && !canceledSet.has(baseDateStr)) {
              sessionDates = [baseDateStr];
            }

            for (const dStr of sessionDates) {
              const isToday = dStr === todayISO;
              mapped.push({
                id: `${r.id}_${dStr}`,
                reservationId: r.id,
                occurrenceDate: dStr,
                seriesDateFrom: baseDateStr,
                seriesDateTo: endDateStr || undefined,
                displayId: `RES-${r.id.substring(0, 4).toUpperCase()}`,
                instructor: r.instructorName || (r.instructorId ? this.instructorMap.get(r.instructorId)?.name : '') || this.langService.t().resNoInstructor,
                instructorId: r.instructorId || null,
                instructorPhone: r.instructorPhoneNumber || r.instructorPhone || (r as any).phone || (r as any).phoneNumber || null,
                phoneNumber: r.instructorPhoneNumber || r.instructorPhone || (r as any).phone || (r as any).phoneNumber || null,
                phone: r.instructorPhoneNumber || r.instructorPhone || (r as any).phone || (r as any).phoneNumber || null,
                email: (r as any).email || (r as any).instructorEmail || null,
                instructorEmail: (r as any).email || (r as any).instructorEmail || null,
                notes: r.note || r.notes || null,
                note: r.note || r.notes || null,
                activity: r.activity || this.langService.t().resUntitledBooking,
                classroom: r.roomName || roomMatch?.name || this.langService.t().resUnknownRoom,
                capacity: roomMatch?.maxCapacity || 20,
                date: isToday ? 'Today' : dStr,
                fullDate: dStr,
                startTime: sTime,
                endTime: eTime,
                timeRange: `${sTime} - ${eTime}`,
                durationHours: durHours,
                cost: r.reservationCost || 0,
                status: 'upcoming',
                colorTheme: 'blue',
                isRecurring: true,
                recurrenceFrequency: r.recurrenceFrequency,
                recurrenceInterval: r.recurrenceInterval,
                daysOfWeek: r.daysOfWeek,
                totalSessions: r.totalSessions,
                isOngoing: r.isOngoing,
                canceledDates: r.canceledDates,
                upcomingSessions: r.upcomingSessions,
                costBreakdown: {
                  baseRate: r.reservationCost || 0,
                  baseRateLabel: this.langService.t().baseRate,
                  equipmentAddon: 0,
                  earlyBirdDiscount: r.discount || 0,
                  total: r.reservationCost || 0
                }
              });
            }
          } else {
            // Single standalone reservation
            const isToday = baseDateStr === todayISO;
            mapped.push({
              id: r.id,
              reservationId: r.id,
              occurrenceDate: baseDateStr,
              displayId: `RES-${r.id.substring(0, 4).toUpperCase()}`,
              instructor: r.instructorName || (r.instructorId ? this.instructorMap.get(r.instructorId)?.name : '') || this.langService.t().resNoInstructor,
              instructorId: r.instructorId || null,
              instructorPhone: r.instructorPhoneNumber || r.instructorPhone || (r as any).phone || (r as any).phoneNumber || null,
              phoneNumber: r.instructorPhoneNumber || r.instructorPhone || (r as any).phone || (r as any).phoneNumber || null,
              phone: r.instructorPhoneNumber || r.instructorPhone || (r as any).phone || (r as any).phoneNumber || null,
              email: (r as any).email || (r as any).instructorEmail || null,
              instructorEmail: (r as any).email || (r as any).instructorEmail || null,
              notes: r.note || r.notes || null,
              note: r.note || r.notes || null,
              activity: r.activity || this.langService.t().resUntitledBooking,
              classroom: r.roomName || roomMatch?.name || this.langService.t().resUnknownRoom,
              capacity: roomMatch?.maxCapacity || 20,
              date: isToday ? 'Today' : baseDateStr,
              fullDate: baseDateStr,
              startTime: sTime,
              endTime: eTime,
              timeRange: `${sTime} - ${eTime}`,
              durationHours: durHours,
              cost: r.reservationCost || 0,
              status: 'upcoming',
              colorTheme: 'blue',
              isRecurring: false,
              costBreakdown: {
                baseRate: r.reservationCost || 0,
                baseRateLabel: this.langService.t().baseRate,
                equipmentAddon: 0,
                earlyBirdDiscount: r.discount || 0,
                total: r.reservationCost || 0
              }
            });
          }
        }

        this.reservationsState.set(mapped);
        return mapped;
      }),
      catchError(err => {
        console.warn('[ClassroomService] Failed to load reservations from API:', err);
        return of([]);
      })
    );
  }

  /** Helper to calculate recurring session dates matching backend recurrence specification */
  private calculateRecurrenceDates(r: ReservationDto): string[] {
    const dates: string[] = [];
    if (!r.dateFrom) return dates;
    const start = new Date(r.dateFrom);
    if (isNaN(start.getTime())) return dates;

    const freq = Number(r.recurrenceFrequency || 2);
    const interval = Math.max(1, Number(r.recurrenceInterval || 1));
    const total = Math.max(1, Number(r.totalSessions || 8));
    const rawDays = r.daysOfWeek;
    let days: number[] = [];
    if (Array.isArray(rawDays)) {
      days = rawDays.map(Number);
    } else if (typeof rawDays === 'string') {
      days = rawDays.split(',').map(s => Number(s.trim())).filter(n => !isNaN(n));
    }
    if (days.length === 0) {
      days = [start.getDay()];
    }

    const maxOccurrences = Math.min(60, total);
    const curr = new Date(start);

    if (freq === 1) {
      // Daily
      for (let i = 0; i < maxOccurrences; i++) {
        dates.push(formatLocalDateToISO(curr));
        curr.setDate(curr.getDate() + interval);
      }
    } else if (freq === 2) {
      // Weekly: match days of week
      let count = 0;
      let safety = 0;
      while (count < maxOccurrences && safety < 365) {
        if (days.includes(curr.getDay())) {
          dates.push(formatLocalDateToISO(curr));
          count++;
        }
        curr.setDate(curr.getDate() + 1);
        safety++;
      }
    } else if (freq === 3) {
      // Monthly
      for (let i = 0; i < maxOccurrences; i++) {
        dates.push(formatLocalDateToISO(curr));
        curr.setMonth(curr.getMonth() + interval);
      }
    }
    return dates;
  }

  // ============================================================
  // MUTATION OPERATIONS (Strict API Operations)
  // ============================================================

  /** Set active card for checkout */
  setActiveCheckoutCard(card: ClassroomCard | null): void {
    this.activeCheckoutCardState.set(card);
  }

  /** Find card by ID */
  getCardById(id: string): ClassroomCard | undefined {
    return this.cardsState().find(c => c.id === id);
  }

  /** Verify that a room ID actually exists in the loaded rooms from the backend */
  public getValidRoomId(roomId?: string | null, roomName?: string | null): string | null {
    const availableRooms = this.roomsState();
    if (availableRooms.length === 0) {
      return (roomId && /^[0-9a-fA-F-]{36}$/.test(roomId)) ? roomId : null;
    }

    // 1. Check if roomId matches a real room
    if (roomId) {
      const match = availableRooms.find(r => r.id && r.id.toLowerCase() === roomId.toLowerCase());
      if (match) return match.id;
    }

    // 2. Check if roomName matches a real room
    if (roomName) {
      const clean = roomName.trim().toLowerCase();
      const match = availableRooms.find(r =>
        (r.name && r.name.trim().toLowerCase() === clean) ||
        (r.nameAr && r.nameAr.trim().toLowerCase() === clean) ||
        (r.nameEn && r.nameEn.trim().toLowerCase() === clean)
      );
      if (match) return match.id;
    }

    // 3. Fallback to the first available room from the backend
    return availableRooms[0].id;
  }

  /**
   * Verify that an instructor ID actually exists in dbo.Instructors on the backend.
   * If not an instructor (e.g. is a student, or custom text name), return null to prevent
   * foreign key constraint violation (FK_Classrooms_Instructors_InstructorId).
   */
  public getValidInstructorId(instructorId?: string | null, instructorName?: string | null): string | null {
    const instructors = this.instructorsState();

    // 1. If instructorId provided and exists in instructorMap or instructorsState
    if (instructorId && /^[0-9a-fA-F-]{36}$/.test(instructorId)) {
      if (this.instructorMap.has(instructorId) || instructors.some(ins => ins.id && ins.id.toLowerCase() === instructorId.toLowerCase())) {
        return instructorId;
      }
    }

    // 2. If not found by ID, try matching by name against real instructors in database
    if (instructorName) {
      const clean = instructorName.trim().toLowerCase();
      for (const [id, ins] of this.instructorMap.entries()) {
        if (ins.name && ins.name.trim().toLowerCase() === clean) {
          return id;
        }
      }
      const match = instructors.find(ins => ins.name && ins.name.trim().toLowerCase() === clean);
      if (match?.id) {
        return match.id;
      }
    }

    // 3. Custom client name or student: return null so EF Core does NOT violate FK constraint
    return null;
  }

  /** Add a new classroom session via POST /api/Classrooms */
  public findInstructorIdByName(name: string): string | undefined {
    if (!name) return undefined;
    const clean = name.trim().toLowerCase();
    for (const [id, ins] of this.instructorMap.entries()) {
      if (ins.name && ins.name.trim().toLowerCase() === clean) {
        return id;
      }
    }
    return undefined;
  }

  /** Add a new classroom session via POST /api/Classrooms */
  addBooking(newCard: ClassroomCard): Observable<ClassroomCard> {
    const realRoomId = this.getValidRoomId(newCard.roomId, newCard.name);
    const matchedInsId = this.getValidInstructorId(newCard.instructorId, newCard.instructor);
    const availableRooms = this.roomsState();
    const roomMatch = availableRooms.find(r => r.id === realRoomId);

    const duration = newCard.durationHours && newCard.durationHours > 0 ? newCard.durationHours : 2;
    const startTime12 = newCard.startTime || this.convertMinutesTo12h(new Date().getHours() * 60 + new Date().getMinutes());
    let endTime12 = newCard.endTime;
    if (!endTime12 || endTime12 === startTime12) {
      const startMins = this.parseTimeToMinutes(startTime12);
      endTime12 = this.convertMinutesTo12h(startMins + Math.round(duration * 60));
    }

    const payload: CreateClassroomDto = {
      roomId: realRoomId,
      instructorId: matchedInsId,
      instructorName: newCard.instructor,
      instructorPhone: newCard.phone,
      instructorEmail: newCard.email,
      activity: newCard.activity,
      bookingDate: newCard.bookingDate || this.getTodayDateISO(),
      startTime: this.convertTimeToISO(startTime12, newCard.bookingDate),
      endTime: this.endIsoFor(startTime12, endTime12, newCard.bookingDate),
      timeFrom: this.convertTimeToISO(startTime12, newCard.bookingDate),
      timeTo: this.endIsoFor(startTime12, endTime12, newCard.bookingDate),
      date: newCard.bookingDate ? new Date(newCard.bookingDate).toISOString() : new Date().toISOString(),
      reservationCost: newCard.rental || (newCard.hourlyRate ? newCard.hourlyRate * duration : 0),
      hourlyRate: newCard.hourlyRate || 0,
      printingCharges: newCard.printingCharges || 0,
      printing: newCard.printingCharges || 0,
      discount: 0,
      payWay: 1,
      type: newCard.paymentMode === 'package' ? ClassroomTypeEnum.InstructorPackage : ClassroomTypeEnum.New,
      note: newCard.note || newCard.notes || null
    };

    return this.classroomApi.createClassroom(payload).pipe(
      map(created => {
        const card: ClassroomCard = {
          ...newCard,
          id: created.id,
          note: newCard.note || newCard.notes || undefined,
          notes: newCard.notes || newCard.note || undefined,
          roomId: created.roomId || realRoomId || undefined,
          instructorId: matchedInsId || undefined,
          instructor: newCard.instructor || '-',
          name: roomMatch?.name || newCard.name,
          startTime: startTime12,
          endTime: endTime12,
          durationHours: duration,
          rental: created.reservationCost ?? newCard.rental
        };
        if (card.id && card.instructor && card.instructor !== '-') {
          this.setClassroomInstructorCache(card.id, card.instructor);
        }
        if (card.id) {
          this.setClassroomMetaCache(card.id, {
            instructor: card.instructor,
            phone: card.phone,
            email: card.email,
            activity: card.activity
          });
        }
        this.cardsState.update(cards => [card, ...cards]);
        this.triggerLiveAlertsEvaluation();
        return card;
      }),
      catchError(err => {
        console.error('[ClassroomService] Error creating classroom session:', err);
        throw err;
      })
    );
  }

  /** Update an existing classroom card via PUT /api/Classrooms/{id} */
  updateCard(card: ClassroomCard): Observable<ClassroomDto> {
    if (card.id && card.instructor && card.instructor !== '-') {
      this.setClassroomInstructorCache(card.id, card.instructor);
    }
    if (card.id) {
      this.setClassroomMetaCache(card.id, {
        instructor: card.instructor,
        phone: card.phone,
        email: card.email,
        activity: card.activity
      });
    }
    const realRoomId = this.getValidRoomId(card.roomId, card.name);
    const matchedInsId = this.getValidInstructorId(card.instructorId, card.instructor);

    const payload: UpdateClassroomDto = {
      roomId: realRoomId,
      activity: card.activity,
      note: card.note || card.notes || (card as any).notes || null,
      instructorId: matchedInsId,
      instructorName: card.instructor,
      instructorPhone: card.phone,
      instructorEmail: card.email,
      hourlyRate: card.hourlyRate,
      printingCharges: card.printingCharges,
      // Without the date the server clears the booking date on every edit.
      date: card.bookingDate ? new Date(card.bookingDate).toISOString() : undefined,
      timeFrom: this.convertTimeToISO(card.startTime, card.bookingDate),
      timeTo: this.endIsoFor(card.startTime, card.endTime, card.bookingDate),
      reservationCost: card.rental,
      printing: card.printingCharges
    };

    return this.classroomApi.updateClassroom(card.id, payload).pipe(
      tap(() => {
        this.cardsState.update(cards => cards.map(c => c.id === card.id ? { ...c, ...card, note: card.note || card.notes, notes: card.notes || card.note, instructorId: matchedInsId || undefined } : c));
        this.triggerLiveAlertsEvaluation();
      }),
      catchError(err => {
        console.error('[ClassroomService] Error updating classroom session:', err);
        throw err;
      })
    );
  }

  /** Delete a booking via DELETE /api/Classrooms/{id} */
  /**
   * The server gives a catering item's stock back when the item is removed, but not when the whole session or
   * its reservation is deleted (QA: cancelling a booking with drinks left them out of stock). So before a
   * delete, the session's items are removed one by one. Emits how many were removed.
   */
  private releaseCatering(classroomIds: string[]): Observable<number> {
    if (!classroomIds.length) return of(0);
    return forkJoin(classroomIds.map(id => this.classroomApi.getCateringItems(id).pipe(
      catchError(() => of([])),
      switchMap(items => {
        const withIds = (items || []).filter(i => i?.id);
        return withIds.length
          ? forkJoin(withIds.map(i => this.classroomApi.removeCateringItem(id, i.id).pipe(map(() => 1), catchError(() => of(0)))))
          : of([] as number[]);
      }),
      map(done => done.reduce((a, b) => a + b, 0))
    ))).pipe(
      map(counts => counts.reduce((a, b) => a + b, 0)),
      tap(n => { if (n) this.cateringService.getProducts().subscribe(); })
    );
  }

  deleteBooking(cardId: string): Observable<boolean> {
    return this.releaseCatering([cardId]).pipe(
      switchMap(() => this.classroomApi.deleteClassroom(cardId)),
      tap(() => {
        this.cardsState.update(cards => cards.filter(c => c.id !== cardId));
      }),
      catchError(err => {
        console.error('[ClassroomService] Error deleting classroom session:', err);
        throw err;
      })
    );
  }

  /** Checkout room session via PUT /api/Classrooms/{id}/checkout */
  checkoutRoom(cardId: string, checkoutData?: Partial<ClassroomCheckoutPayload>): Observable<any> {
    const card = this.getCardById(cardId);
    const finalAmt = checkoutData?.finalAmount || card?.rental || 0;

    const activeShift = this.shiftService.currentShift();
    const currentUser = this.authService.getUser();
    const staffId = checkoutData?.staffId || currentUser?.id || null;
    const shiftId = checkoutData?.shiftId || activeShift?.id || null;

    const payMethodStr = (checkoutData?.paymentMethod || 'cash').toLowerCase();
    const validPayMethod: 'cash' | 'vodafone' | 'instapay' | 'fawry' = (payMethodStr === 'vodafone' || payMethodStr === 'instapay' || payMethodStr === 'fawry') ? (payMethodStr as 'vodafone' | 'instapay' | 'fawry') : 'cash';

    const payload: CheckoutClassroomDto = {
      timeTo: new Date().toISOString(),
      actualAttendees: checkoutData?.attendeesCount ?? null,
      paymentMethod: payMethodStr === 'instapay' ? 'Instapay' : (payMethodStr === 'vodafone' ? 'Vodafone' : (payMethodStr === 'fawry' ? 'Fawry' : 'Cash')),
      usePackageHours: checkoutData?.usePackageHours ?? 0,
      packageId: checkoutData?.packageId ?? null,
      paidAmount: checkoutData?.amountReceived ?? finalAmt,
      reservationCost: finalAmt,
      printing: checkoutData?.printingAmount || card?.printingCharges || 0,
      discount: checkoutData?.loyaltyDiscount || 0,
      payWay: payMethodStr === 'vodafone' ? 2 : (payMethodStr === 'instapay' ? 3 : (payMethodStr === 'fawry' ? 4 : 1)),
      note: card ? `${card.name} - ${card.instructor}` : null,
      shiftId: shiftId,
      staffId: staffId
    };

    return this.classroomApi.checkoutClassroom(cardId, payload).pipe(
      tap(() => {
        this.completedCardIds.add(cardId);

        const totalPaid = checkoutData?.amountReceived ?? finalAmt;
        const cateringAmt = Number(card?.catering || (card as any)?.cateringTotal || checkoutData?.cateringAmount || 0);
        const printingAmt = Number(checkoutData?.printingAmount || card?.printingCharges || 0);

        const effectiveCatering = Math.min(cateringAmt, totalPaid);
        const effectivePrinting = Math.min(printingAmt, Math.max(0, +(totalPaid - effectiveCatering).toFixed(2)));
        const roomOnlyAmt = Math.max(0, +(totalPaid - effectiveCatering - effectivePrinting).toFixed(2));

        // 1. Record classroom rental revenue (الرومات والكلاسات)
        if (roomOnlyAmt > 0 || (effectiveCatering === 0 && effectivePrinting === 0)) {
          const roomAmt = roomOnlyAmt > 0 ? roomOnlyAmt : totalPaid;
          this.shiftService.addManualShiftItem({
            localOnly: true, // already recorded by the checkout endpoint
            amount: roomAmt,
            type: 'revenue',
            paymentMethod: validPayMethod,
            description: `[قاعة] تشيك أوت قاعة: ${card?.activity || card?.name || 'قاعة'} - ${card?.instructor || 'حجز'}`,
            category: 'classroom'
          }).subscribe();
        }

        // 2. Record catering & drinks revenue (الكافيه والمشروبات)
        if (effectiveCatering > 0) {
          this.shiftService.addManualShiftItem({
            localOnly: true, // already recorded by the checkout endpoint
            amount: effectiveCatering,
            type: 'revenue',
            paymentMethod: validPayMethod,
            description: `[كافيه] مشروبات وبوفيه قاعة - ${card?.name || 'قاعة'} (${card?.instructor || 'حجز'})`,
            category: 'canteen'
          }).subscribe();
        }

        // 3. Record printing & handouts revenue (إيرادات تانية - طباعة وورق)
        if (effectivePrinting > 0) {
          this.shiftService.addManualShiftItem({
            localOnly: true, // already recorded by the checkout endpoint
            amount: effectivePrinting,
            type: 'revenue',
            paymentMethod: validPayMethod,
            description: `[طباعة] مطبوعات وورق قاعة - ${card?.name || 'قاعة'} (${card?.instructor || 'حجز'})`,
            category: 'printing'
          }).subscribe();
        }

        // Record completed classroom session snapshot into today's completed sessions ledger
        const currentUser = this.authService.getUser();
        if (card) {
          const completedCardSnapshot: ClassroomCard = {
            ...card,
            id: cardId,
            status: 'completed' as const,
            rental: roomOnlyAmt > 0 ? roomOnlyAmt : totalPaid,
            catering: effectiveCatering,
            printingCharges: effectivePrinting,
            actualAttendees: checkoutData?.attendeesCount ?? (card as any)?.actualAttendees ?? null,
            depositAmount: totalPaid,
            paymentMode: payMethodStr === 'package' ? 'package' : 'cash',
            elapsed: card.elapsed || `${card.durationHours || 2}h session`,
            timeAlertStatus: 'normal' as const
          } as any;
          (completedCardSnapshot as any).checkedOutAt = new Date().toLocaleTimeString(this.langService.isArabic() ? 'ar-EG' : 'en-US', { hour: '2-digit', minute: '2-digit' });
          (completedCardSnapshot as any).checkedOutByStaffName = currentUser?.name || (currentUser as any)?.fullName || (this.langService.t().svcStaff);
          (completedCardSnapshot as any).paidAmount = totalPaid;
          (completedCardSnapshot as any).paymentMethod = validPayMethod;

          this.completedSessionsState.update(list => [completedCardSnapshot, ...list.filter(s => s.id !== cardId)]);
        }

        // Reset card in memory state
        this.removeClassroomCateringCache(cardId);
        if (card?.roomId) this.removeClassroomCateringCache(card.roomId);
        this.cardsState.update(cards =>
          cards.map(c =>
            c.id === cardId
              ? {
                ...c,
                status: 'available' as const,
                activity: '',
                instructor: '',
                startTime: '',
                endTime: '',
                bookingDate: '',
                durationHours: 0,
                elapsed: '',
                rental: 0,
                catering: undefined,
                printingCharges: 0,
                timeAlertStatus: 'normal' as const,
                timeAlertMessage: '',
                overdueMinutes: 0
              }
              : c
          )
        );
        this.triggerLiveAlertsEvaluation();

        // Fetch fresh state from backend
        this.loadClassrooms().subscribe();

        if (this.activeCheckoutCardState()?.id === cardId) {
          this.activeCheckoutCardState.set(null);
        }
      }),
      catchError(err => {
        console.error('[ClassroomService] Error checking out classroom session:', err);
        throw err;
      })
    );
  }

  /** Check if a card has already been checked out in this session */
  isCardCompleted(cardId: string): boolean {
    return this.completedCardIds.has(cardId);
  }

  /** Add catering order to a classroom card */
  addCatering(cardId: string, amount: number, items?: any[]): void {
    const card = this.getCardById(cardId) || this.cardsState().find(c => c.roomId === cardId);
    if (!card) return;

    const normalizedItems = (items || []).map(item => {
      const prodId = item.productId || item.product?.id || item.id;
      const unitPrice = Number(item.unitPrice ?? item.price ?? item.product?.piecePrice ?? item.product?.sellingPrice ?? 0);
      const quantity = Number(item.quantity || 1);
      const totalPrice = Number(item.totalPrice ?? item.total ?? (unitPrice * quantity));
      const name = item.name || item.product?.nameAr || item.product?.name || 'صنف كاترنج';
      return {
        id: item.id || prodId || `${Date.now()}_${Math.random()}`,
        productId: prodId,
        name,
        nameAr: item.nameAr || item.product?.nameAr || item.product?.name,
        unitPrice,
        quantity,
        totalPrice,
        price: totalPrice,
        product: item.product
      };
    });

    const targetId = card.id;
    this.cardsState.update(cards =>
      cards.map(c => {
        if (c.id === targetId || (c.roomId && c.roomId === cardId)) {
          const currentCatering = c.catering || 0;
          const newCatering = +(currentCatering + amount).toFixed(2);
          const existingItems = c.cateringItems || [];
          const combinedItems = [...existingItems, ...normalizedItems];
          this.setClassroomCateringCache(c.id, newCatering, combinedItems);
          if (c.roomId) {
            this.setClassroomCateringCache(c.roomId, newCatering, combinedItems);
          }
          return {
            ...c,
            catering: newCatering,
            cateringItems: combinedItems
          };
        }
        return c;
      })
    );

    // Call catering API for all items if card is a backend GUID
    if (normalizedItems.length > 0 && /^[0-9a-fA-F-]{36}$/.test(targetId)) {
      normalizedItems.forEach(item => {
        if (item.productId) {
          this.classroomApi.addCateringItem(targetId, {
            productId: item.productId,
            quantity: item.quantity,
            unitPrice: item.unitPrice
          }).subscribe({
            next: () => this.syncClassroomCatering(targetId),
            error: (e) => {
              this.injector.get<any>(NotificationService as any, null)?.error?.(this.langService.tf('clsCateringSyncFailed', { error: extractApiErrorMessage(e, this.langService.t().connectionErrorFallback) }));
              this.syncClassroomCatering(targetId);
            }
          });
        }
      });
    }
  }

  // ============================================================
  // SCHEDULED RESERVATION OPERATIONS
  // ============================================================

  /** Create scheduled reservation via POST /api/Reservations */
  createReservation(dto: CreateReservationDto): Observable<AdminReservation> {
    const targetDate = dto.dateFrom || this.getTodayDateISO();
    const isoStart = this.convertTimeToISO(dto.timeFrom, targetDate);
    const isoEnd = this.endIsoFor(dto.timeFrom, dto.timeTo, targetDate);

    const realRoomId = this.getValidRoomId(dto.roomId, dto.roomName);
    const roomMatch = this.roomsState().find(rm => rm.id === realRoomId);
    const matchedInsId = this.getValidInstructorId(dto.instructorId, dto.instructorName);
    const finalDateTo = dto.dateTo || targetDate;
    const payload: CreateReservationDto = {
      ...dto,
      roomId: realRoomId,
      instructorId: matchedInsId,
      instructorName: dto.instructorName,
      instructorPhone: dto.instructorPhone || dto.phoneNumber || dto.phone || undefined,
      // the server's field (backend change of 2026-11-12); the other names are kept for older builds
      instructorPhoneNumber: dto.instructorPhone || dto.phoneNumber || dto.phone || null,
      phoneNumber: dto.phoneNumber || dto.instructorPhone || dto.phone || null,
      phone: dto.phone || dto.instructorPhone || dto.phoneNumber || null,
      activity: dto.activity,
      note: dto.note || dto.notes || null,
      notes: dto.notes || dto.note || null,
      dateFrom: targetDate ? new Date(targetDate).toISOString() : new Date().toISOString(),
      dateTo: finalDateTo ? new Date(finalDateTo).toISOString() : new Date().toISOString(),
      timeFrom: isoStart,
      timeTo: isoEnd,
      reservationCost: dto.reservationCost || 0,
      recurrenceFrequency: dto.recurrenceFrequency,
      recurrenceInterval: dto.recurrenceInterval,
      daysOfWeek: dto.daysOfWeek,
      totalSessions: dto.totalSessions,
      isOngoing: dto.isOngoing
    };

    return this.reservationApi.createReservation(payload).pipe(
      map(created => {
        const sTime = this.parseIsoToLocal24h(created.timeFrom) || dto.timeFrom || '09:00';
        let eTime = this.parseIsoToLocal24h(created.timeTo) || dto.timeTo || '11:00';

        const startMins = this.parseTimeToMinutes(sTime);
        let endMins = this.parseTimeToMinutes(eTime);
        if (endMins <= startMins) {
          endMins = startMins + 120;
          eTime = this.convertMinutesTo24h(endMins);
        }
        const diffMinutes = endMins - startMins;
        const durHours = diffMinutes > 0 ? +(diffMinutes / 60).toFixed(1) : 2;

        const dateStr = this.parseIsoToLocalDate(created.dateFrom) || targetDate;
        const res: AdminReservation = {
          id: created.id,
          reservationId: created.id,
          occurrenceDate: dateStr,
          displayId: `RES-${created.id.substring(0, 4).toUpperCase()}`,
          instructor: created.instructorName || dto.instructorName || this.langService.t().resNoInstructor,
          instructorId: created.instructorId || dto.instructorId || null,
          phoneNumber: created.phoneNumber || dto.phoneNumber || dto.phone || null,
          instructorPhone: created.instructorPhone || dto.instructorPhone || dto.phoneNumber || null,
          email: (created as any).email || dto.email || dto.instructorEmail || null,
          instructorEmail: (created as any).email || dto.instructorEmail || dto.email || null,
          notes: created.note || (created as any).notes || dto.notes || dto.note || null,
          note: created.note || (created as any).notes || dto.note || dto.notes || null,
          activity: created.activity || dto.activity || this.langService.t().resUntitledBooking,
          classroom: created.roomName || dto.roomName || roomMatch?.name || this.langService.t().resUnknownRoom,
          capacity: roomMatch?.maxCapacity || 20,
          date: dateStr === this.getTodayDateISO() ? 'Today' : dateStr,
          fullDate: dateStr,
          startTime: sTime,
          endTime: eTime,
          timeRange: `${sTime} - ${eTime}`,
          durationHours: durHours,
          cost: created.reservationCost || dto.reservationCost || 0,
          status: 'upcoming',
          colorTheme: 'blue',
          isRecurring: !!created.recurrenceFrequency,
          recurrenceFrequency: created.recurrenceFrequency,
          recurrenceInterval: created.recurrenceInterval,
          daysOfWeek: created.daysOfWeek,
          totalSessions: created.totalSessions,
          isOngoing: created.isOngoing,
          canceledDates: created.canceledDates,
          upcomingSessions: created.upcomingSessions,
          costBreakdown: {
            baseRate: created.reservationCost || dto.reservationCost || 0,
            baseRateLabel: this.langService.t().baseRate,
            equipmentAddon: 0,
            earlyBirdDiscount: created.discount || 0,
            total: created.reservationCost || dto.reservationCost || 0
          }
        };

        // Reload reservations from backend so all occurrences are expanded
        this.loadReservations().subscribe();
        return res;
      }),
      catchError(err => {
        console.error('[ClassroomService] Error creating reservation:', err);
        throw err;
      })
    );
  }

  /** Update reservation via PUT /api/Reservations/{id} */
  updateReservation(id: string, dto: UpdateReservationDto): Observable<ReservationDto> {
    const targetDate = dto.dateFrom || this.getTodayDateISO();
    const isoStart = dto.timeFrom ? this.convertTimeToISO(dto.timeFrom, targetDate) : undefined;
    const isoEnd = dto.timeTo ? this.endIsoFor(dto.timeFrom, dto.timeTo, targetDate) : undefined;
    const matchedInsId = dto.instructorId || this.findInstructorIdByName(dto.instructorName || '');

    const payload: UpdateReservationDto = {
      ...dto,
      instructorId: matchedInsId || dto.instructorId,
      instructorPhone: dto.instructorPhone || dto.phoneNumber || dto.phone || undefined,
      // the server's field (backend change of 2026-11-12); the other names are kept for older builds
      instructorPhoneNumber: dto.instructorPhone || dto.phoneNumber || dto.phone || null,
      phoneNumber: dto.phoneNumber || dto.instructorPhone || dto.phone || null,
      phone: dto.phone || dto.instructorPhone || dto.phoneNumber || null,
      dateFrom: dto.dateFrom ? new Date(dto.dateFrom).toISOString() : undefined,
      dateTo: dto.dateTo ? new Date(dto.dateTo).toISOString() : undefined,
      timeFrom: isoStart,
      timeTo: isoEnd,
      note: dto.note || dto.notes || null,
      notes: dto.notes || dto.note || null,
      recurrenceFrequency: dto.recurrenceFrequency,
      recurrenceInterval: dto.recurrenceInterval,
      daysOfWeek: dto.daysOfWeek,
      totalSessions: dto.totalSessions,
      isOngoing: dto.isOngoing
    };

    return this.reservationApi.updateReservation(id, payload).pipe(
      tap(() => {
        if (payload.roomId && payload.roomName) {
          this.replaceReservationRoom(id, payload.roomId, payload.roomName);
        }
        this.loadReservations().subscribe();
      }),
      catchError(err => {
        console.error('[ClassroomService] Error updating reservation:', err);
        throw err;
      })
    );
  }

  /** Update reservation room in-memory to prevent duplication across rooms (NOOK-DEV-03) */
  public replaceReservationRoom(reservationId: string, newRoomId: string, newRoomName: string): void {
    const cleanId = reservationId.split('_')[0].trim().toLowerCase();
    this.reservationsState.update(list =>
      list.map(r => {
        const rBase = (r.reservationId || r.id || '').split('_')[0].trim().toLowerCase();
        if (rBase === cleanId) {
          return {
            ...r,
            roomId: newRoomId,
            classroom: newRoomName,
            roomName: newRoomName
          };
        }
        return r;
      })
    );
  }

  /** Delete reservation via DELETE /api/Reservations/{id} */
  deleteReservation(id: string): Observable<boolean> {
    // sessions already opened from this reservation and not checked out yet
    const openSessions = this.cardsState()
      .filter(c => c.reservationId === id && c.status !== 'completed')
      .map(c => c.id);
    return this.releaseCatering(openSessions).pipe(
      switchMap(() => this.reservationApi.deleteReservation(id)),
      tap(() => {
        this.reservationsState.update(list => list.filter(r => r.id !== id && r.reservationId !== id));
      }),
      catchError(err => {
        if (err?.status === 404) {
          return this.deleteBooking(id);
        }
        console.error('[ClassroomService] Error deleting reservation:', err);
        throw err;
      })
    );
  }

  /** Split / Cut a reservation sub-range */
  splitReservation(cardId: string, cutStartStr: string, cutEndStr: string): boolean {
    const card = this.getCardById(cardId);
    if (!card || !card.startTime || !card.endTime) return false;

    const startMins = this.parseTimeToMinutes(card.startTime);
    const endMins = this.parseTimeToMinutes(card.endTime);
    const cutStartMins = this.parseTimeToMinutes(cutStartStr);
    const cutEndMins = this.parseTimeToMinutes(cutEndStr);

    if (cutStartMins >= cutEndMins || cutStartMins < startMins || cutEndMins > endMins) {
      return false;
    }

    const formatMins = (mins: number): string => {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      const period = h >= 12 ? 'PM' : 'AM';
      let h12 = h % 12;
      if (h12 === 0) h12 = 12;
      return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${period}`;
    };

    // Remove original booking via API
    this.deleteBooking(cardId).subscribe();

    // Segment 1 (before cut)
    if (cutStartMins > startMins) {
      const dur1 = +((cutStartMins - startMins) / 60).toFixed(1);
      const part1: ClassroomCard = {
        ...card,
        startTime: card.startTime,
        endTime: formatMins(cutStartMins),
        durationHours: dur1,
        rental: +(dur1 * (card.hourlyRate || 0)).toFixed(2)
      };
      this.addBooking(part1).subscribe();
    }

    // Segment 2 (after cut)
    if (cutEndMins < endMins) {
      const dur2 = +((endMins - cutEndMins) / 60).toFixed(1);
      const part2: ClassroomCard = {
        ...card,
        startTime: formatMins(cutEndMins),
        endTime: card.endTime,
        durationHours: dur2,
        rental: +(dur2 * (card.hourlyRate || 0)).toFixed(2)
      };
      this.addBooking(part2).subscribe();
    }

    return true;
  }

  // ============================================================
  // TIME, OVERTIME & SESSION TIMERS LOGIC
  // ============================================================

  /** Convert ISO UTC timestamp or raw time to local 12-hour format "02:30 PM" */
  parseIsoToLocal12h(isoStr?: string | null): string {
    return parseIsoToLocal12h(isoStr, false);
  }

  /** Convert ISO UTC timestamp or raw time to local 24-hour format "14:30" */
  parseIsoToLocal24h(isoStr?: string | null): string {
    return parseIsoToLocal24h(isoStr);
  }

  /** Convert ISO UTC timestamp or raw date to local "YYYY-MM-DD" */
  parseIsoToLocalDate(isoStr?: string | null): string {
    return parseIsoToLocalDate(isoStr);
  }

  /** Convert total minutes from start of day to 12h string "02:30 PM" */
  convertMinutesTo12h(totalMinutes: number): string {
    return convertMinutesTo12h(totalMinutes, false);
  }

  /** Convert total minutes from start of day to 24h string "14:30" */
  convertMinutesTo24h(totalMinutes: number): string {
    return convertMinutesTo24h(totalMinutes);
  }

  /** Time calculation: convert "HH:MM AM/PM" to minutes from start of day */
  parseTimeToMinutes(timeStr?: string): number {
    return parseTimeToMinutes(timeStr);
  }

  /** Convert 12h string "02:30 PM" and date "YYYY-MM-DD" to ISO string */
  /** End time as ISO; a session that ends at or before its start time ends on the next day (e.g. 11 PM → 1 AM). */
  endIsoFor(start12: string | null | undefined, end12: string | null | undefined, dateStr?: string | null): string {
    const endIso = this.convertTimeToISO(end12, dateStr);
    if (!start12 || !end12) return endIso;
    const start = Date.parse(this.convertTimeToISO(start12, dateStr));
    const end = Date.parse(endIso);
    return Number.isFinite(start) && Number.isFinite(end) && end <= start ? new Date(end + 24 * 60 * 60 * 1000).toISOString() : endIso;
  }

  convertTimeToISO(time12?: string | null, dateStr?: string | null): string {
    const dStr = dateStr || this.getTodayDateISO();
    if (!time12) return new Date(dStr).toISOString();

    const mins = this.parseTimeToMinutes(time12);
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    const [year, month, day] = dStr.split('-').map(Number);
    const d = new Date(year, month - 1, day, h, m, 0);
    return d.toISOString();
  }

  /** Check if a session time slot is active at current time */
  isSessionActive(startTimeStr?: string, endTimeStr?: string, bookingDateStr?: string): boolean {
    if (!startTimeStr) return false;
    const now = new Date();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const startMins = this.parseTimeToMinutes(startTimeStr);
    const endMins = endTimeStr ? this.parseTimeToMinutes(endTimeStr) : startMins + 60;

    if (endMins < startMins) {
      const todayISO = this.getTodayDateISO();
      if (bookingDateStr) {
        if (bookingDateStr === todayISO) {
          return nowMinutes >= startMins;
        }
        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);
        const yesterdayISO = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
        if (bookingDateStr === yesterdayISO) {
          return nowMinutes <= endMins;
        }
        return false;
      }
      return nowMinutes >= startMins || nowMinutes <= endMins;
    } else {
      if (bookingDateStr) {
        const todayISO = this.getTodayDateISO();
        if (bookingDateStr !== todayISO) {
          return false;
        }
      }
      return nowMinutes >= startMins && nowMinutes <= endMins;
    }
  }

  /** Explicit Check-In for scheduled room sessions */
  public checkInCard(cardId: string): void {
    this.cardsState.update(cards =>
      cards.map(c => c.id === cardId ? { ...c, status: 'active' as ClassroomStatus } : c)
    );
  }

  /** Calculate overtime, duration, and status alerts using pure lifecycle utility (NOOK-DEV-01) */
  calculateOvertimeAndAlerts(
    card: ClassroomCard,
    isArabic: boolean
  ): ClassroomOvertimeResult {
    if (!card || !card.startTime || !card.endTime || card.status === 'available' || card.status === 'completed') {
      return {
        overdueMinutes: 0,
        extraHours: 0,
        overtimeStatus: 'normal',
        alertStatus: 'normal',
        alertMessage: ''
      };
    }

    const res = calculateSessionDurationAndOvertime({
      startTime: card.startTime,
      endTime: card.endTime,
      bookingDate: card.bookingDate,
      status: card.status as any,
      hourlyRate: card.hourlyRate || 0
    });

    let overtimeStatus: 'normal' | 'grace_period' | 'extra_hour' = 'normal';
    let alertStatus: 'normal' | 'ending_soon' | 'ended_grace' | 'overtime_charged' = 'normal';

    if (res.isOverdue) {
      overtimeStatus = 'extra_hour';
      alertStatus = 'overtime_charged';
    } else if (res.alertStatus === 'ending_soon') {
      overtimeStatus = 'normal';
      alertStatus = 'ending_soon';
    }

    return {
      overdueMinutes: res.overdueMinutes,
      extraHours: res.extraHours,
      overtimeStatus,
      alertStatus,
      alertMessage: isArabic ? res.alertMessageAr : res.alertMessageEn
    };
  }

  /** Format elapsed time into human string e.g. "1h 15m" */
  calculateElapsed(startTimeStr?: string, bookingDateStr?: string): string {
    if (!startTimeStr) return '0h 00m';
    const now = new Date();

    if (startTimeStr.includes('T')) {
      const startDate = parseIsoToLocalDateObj(startTimeStr);
      const diffMs = Math.max(0, now.getTime() - startDate.getTime());
      const totalMinutes = Math.floor(diffMs / 60000);
      const h = Math.floor(totalMinutes / 60);
      const m = totalMinutes % 60;
      return `${h}h ${String(m).padStart(2, '0')}m`;
    }

    const dateStr = bookingDateStr || this.getTodayDateISO();
    const parts = dateStr.split('-');
    const startMins = this.parseTimeToMinutes(startTimeStr);

    if (parts.length === 3) {
      const year = parseInt(parts[0], 10);
      const month = parseInt(parts[1], 10) - 1;
      const day = parseInt(parts[2], 10);
      const startH = Math.floor(startMins / 60);
      const startM = startMins % 60;
      const startDate = new Date(year, month, day, startH, startM, 0);

      const diffMs = now.getTime() - startDate.getTime();
      if (!isNaN(diffMs) && diffMs >= 0) {
        const totalMinutes = Math.floor(diffMs / 60000);
        const h = Math.floor(totalMinutes / 60);
        const m = totalMinutes % 60;
        return `${h}h ${String(m).padStart(2, '0')}m`;
      }
    }

    const todayISO = this.getTodayDateISO();
    let nowMinutes = now.getHours() * 60 + now.getMinutes();
    if (bookingDateStr && bookingDateStr !== todayISO) {
      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);
      const yesterdayISO = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
      if (bookingDateStr === yesterdayISO) {
        nowMinutes += 24 * 60;
      }
    }

    const diff = Math.max(0, nowMinutes - startMins);
    const h = Math.floor(diff / 60);
    const m = diff % 60;
    return `${h}h ${String(m).padStart(2, '0')}m`;
  }

  /** Refresh cards status (alias for tickSessionTimers) */
  refreshCardsStatus(isArabic = false): void {
    this.tickSessionTimers(isArabic);
  }

  /** Periodically check sessions status and overtime */
  tickSessionTimers(isArabic = false): void {
    const now = new Date();
    const todayISO = this.getTodayDateISO();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();

    let hasChanges = false;
    const currentCards = this.cardsState() || [];
    const newCards = currentCards.map(card => {
      if (!card || !card.startTime || card.status === 'available' || card.status === 'completed' || this.completedCardIds.has(card.id)) {
        return card;
      }

      // CRITICAL FIX: An active session MUST NEVER be demoted back to 'scheduled'!
      // Only scheduled sessions can be promoted to active when start time arrives.
      let newStatus: ClassroomStatus = card.status;
      if (card.status === 'scheduled') {
        const isToday = !card.bookingDate || card.bookingDate === todayISO;
        const startMins = this.parseTimeToMinutes(card.startTime);
        const isOngoing = this.isSessionActive(card.startTime, card.endTime, card.bookingDate);
        if (isOngoing || (isToday && nowMinutes >= startMins)) {
          newStatus = 'active';
        }
      }

      const overtimeInfo = this.calculateOvertimeAndAlerts(card, isArabic);

      let newElapsed = card.elapsed;
      if (newStatus === 'active') {
        newElapsed = this.calculateElapsed(card.startTime, card.bookingDate);
      }

      if (
        card.status === newStatus &&
        card.elapsed === newElapsed &&
        card.timeAlertStatus === overtimeInfo.alertStatus &&
        card.timeAlertMessage === overtimeInfo.alertMessage &&
        card.overdueMinutes === overtimeInfo.overdueMinutes
      ) {
        return card;
      }

      hasChanges = true;
      return {
        ...card,
        status: newStatus,
        elapsed: newElapsed,
        timeAlertStatus: overtimeInfo.alertStatus,
        timeAlertMessage: overtimeInfo.alertMessage,
        overdueMinutes: overtimeInfo.overdueMinutes
      };
    });

    if (hasChanges) {
      this.cardsState.set(newCards);
    }
  }

  /** Today ISO string helper */
  getTodayDateISO(): string {
    return getTodayDateISO();
  }

  // ==========================================
  // RESERVATIONS RECURRENCE & CONFLICT METHODS
  // ==========================================

  /**
   * Standalone conflict check for proposed recurring reservation schedule
   * POST /api/Reservations/check-conflict
   */
  checkReservationConflict(payload: CheckReservationConflictDto): Observable<ReservationConflictCheckResultDto> {
    const rawExclude = payload.excludeReservationId ? payload.excludeReservationId.split('_')[0].trim() : undefined;
    const validExcludeId = rawExclude && /^[0-9a-fA-F-]{36}$/.test(rawExclude) ? rawExclude : undefined;

    return this.reservationApi.checkConflict({
      ...payload,
      excludeReservationId: validExcludeId
    });
  }

  /**
   * Cancel a specific day from a reservation interval
   * POST /api/Reservations/{id}/cancel-day
   */
  cancelReservationDay(id: string, payload: CancelReservationDayDto): Observable<ReservationDto> {
    const day = String(payload?.date || '').slice(0, 10);
    const openSessions = this.cardsState()
      .filter(c => c.reservationId === id && c.status !== 'completed' && (!day || String(c.bookingDate || '').slice(0, 10) === day))
      .map(c => c.id);
    return this.releaseCatering(openSessions).pipe(
      switchMap(() => this.reservationApi.cancelDay(id, payload)),
      tap(() => {
        this.loadReservations().subscribe();
      })
    );
  }

  /**
   * Start an actual Classroom session from a scheduled reservation on a specific date
   * POST /api/Reservations/{id}/create-classroom
   */
  createClassroomFromReservation(
    id: string,
    payload: CreateClassroomFromReservationDto
  ): Observable<ClassroomDto> {
    return this.reservationApi.createClassroomFromReservation(id, payload).pipe(
      tap(() => {
        // Refresh classroom sessions so the newly created session appears in the dashboard
        this.loadClassrooms().subscribe();
      })
    );
  }
  /**
   * Calculates actual duration spent in the room between check-in and check-out,
   * formats it in Arabic / English, and provides comparison against billed hours.
   */
  calculateSessionDurationDetails(
    checkInTime?: string | null,
    checkOutTime?: string | null,
    billedHours = 2
  ): {
    actualMinutes: number;
    actualDurationFormatted: string;
    billedMinutes: number;
    billedDurationFormatted: string;
    diffMinutes: number;
    differenceText: string;
    status: 'early' | 'exact' | 'overtime';
  } {
    const startMins = this.parseTimeToMinutes(checkInTime || '10:00 AM');
    const endMins = this.parseTimeToMinutes(checkOutTime || '12:00 PM');
    let actualMinutes = endMins - startMins;
    if (actualMinutes < 0) {
      actualMinutes += 1440; // crosses midnight
    }
    if (actualMinutes <= 0) {
      actualMinutes = Math.max(1, Math.round(billedHours * 60));
    }

    const lang = this.langService;
    const actualDays = Math.floor(actualMinutes / 1440);
    const actualRemAfterDays = actualMinutes % 1440;
    const actualHours = Math.floor(actualRemAfterDays / 60);
    const actualRemMins = actualRemAfterDays % 60;

    const dayAndTime = lang.tf('durDays', { n: actualDays }) + (actualHours || actualRemMins ? lang.t().durAnd + lang.hoursMinutesText(actualHours, actualRemMins) : '');
    const actualDurationFormatted = actualDays > 0 ? dayAndTime : lang.hoursMinutesText(actualHours, actualRemMins);

    const billedMinutes = Math.round(billedHours * 60);
    const billedDays = Math.floor(billedHours / 24);
    const billedRemHours = Math.round(billedHours % 24);
    const billedDurationFormatted = billedDays > 0
      ? lang.tf('durDays', { n: billedDays }) + (billedRemHours > 0 ? lang.t().durAnd + lang.hoursText(billedRemHours) : '')
      : lang.hoursText(billedHours);

    const diffMinutes = actualMinutes - billedMinutes;
    let differenceText: string;
    let status: 'early' | 'exact' | 'overtime';

    if (diffMinutes < -1) {
      status = 'early';
      const remainingMins = Math.abs(diffMinutes);
      differenceText = lang.tf('durEarlyDeparture', { d: lang.hoursMinutesText(Math.floor(remainingMins / 60), remainingMins % 60) });
    } else if (diffMinutes > 1) {
      status = 'overtime';
      differenceText = lang.tf('durOvertime', { d: lang.hoursMinutesText(Math.floor(diffMinutes / 60), diffMinutes % 60) });
    } else {
      status = 'exact';
      differenceText = lang.t().durFullCompleted;
    }

    return {
      actualMinutes,
      actualDurationFormatted,
      billedMinutes,
      billedDurationFormatted,
      diffMinutes,
      differenceText,
      status
    };
  }

  /**
   * Consolidates and itemizes all catering products ordered for a classroom card.
   * Deduplicates by product name and unit price, sums quantities, and matches against total amount.
   */
  getItemizedCateringList(
    card: ClassroomCard | null,
    stepperProducts?: any[],
    totalCateringAmount = 0,
    isArabic = true
  ): { name: string; quantity: number; unitPrice: number; totalPrice: number }[] {
    const rawList: any[] = [];

    if (card) {
      // 1. Direct card catering items
      if (card.cateringItems && Array.isArray(card.cateringItems) && card.cateringItems.length > 0) {
        rawList.push(...card.cateringItems);
      }
      // 2. Cache by card ID
      const cachedCard = this.getClassroomCateringCache(card.id);
      if (cachedCard?.items && Array.isArray(cachedCard.items) && cachedCard.items.length > 0) {
        rawList.push(...cachedCard.items);
      }
      // 3. Cache by room ID
      if (card.roomId) {
        const cachedRoom = this.getClassroomCateringCache(card.roomId);
        if (cachedRoom?.items && Array.isArray(cachedRoom.items) && cachedRoom.items.length > 0) {
          rawList.push(...cachedRoom.items);
        }
      }
    }

    // 4. Stepper products from POS or checkout modal
    if (stepperProducts && Array.isArray(stepperProducts)) {
      for (const p of stepperProducts) {
        if (p.count > 0) {
          rawList.push({
            productId: p.id,
            name: (isArabic ? (p.nameAr || p.name) : (p.name || p.nameAr)) || 'صنف كاترنج',
            unitPrice: p.price,
            quantity: p.count,
            totalPrice: p.price * p.count
          });
        }
      }
    }

    // Group and consolidate by unique key: (name + unitPrice)
    const groupedMap = new Map<string, { name: string; quantity: number; unitPrice: number; totalPrice: number }>();
    const seenItemIds = new Set<string>();

    for (const item of rawList) {
      if (!item) continue;
      // If item has a unique id, prevent duplicate inclusion from card vs cache
      if (item.id && seenItemIds.has(item.id)) {
        continue;
      }
      if (item.id) {
        seenItemIds.add(item.id);
      }

      const rawName = item.nameAr || item.name || item.product?.nameAr || item.product?.name || (isArabic ? 'صنف كاترنج' : 'Catering item');
      const unitPrice = Number(item.unitPrice ?? item.price ?? item.product?.sellingPrice ?? item.product?.piecePrice ?? 0);
      const quantity = Math.max(1, Number(item.quantity || 1));
      const totalPrice = Number(item.totalPrice ?? item.total ?? (unitPrice * quantity));

      const key = `${rawName.trim().toLowerCase()}_${unitPrice.toFixed(2)}`;
      if (groupedMap.has(key)) {
        const existing = groupedMap.get(key)!;
        existing.quantity += quantity;
        existing.totalPrice = +(existing.totalPrice + totalPrice).toFixed(2);
      } else {
        groupedMap.set(key, {
          name: rawName,
          quantity: quantity,
          unitPrice: unitPrice,
          totalPrice: totalPrice
        });
      }
    }

    const itemized = Array.from(groupedMap.values());
    const itemsSum = itemized.reduce((sum, i) => sum + i.totalPrice, 0);

    // If totalCateringAmount is greater than itemsSum, add difference as extra catering
    if (totalCateringAmount > 0) {
      const diff = +(totalCateringAmount - itemsSum).toFixed(2);
      if (diff > 0.5) {
        itemized.push({
          name: isArabic ? 'طلبات كاترينج إضافية' : 'Additional Catering Orders',
          quantity: 1,
          unitPrice: diff,
          totalPrice: diff
        });
      } else if (itemized.length === 0) {
        itemized.push({
          name: isArabic ? 'طلبات الكاترينج' : 'Catering Orders',
          quantity: 1,
          unitPrice: totalCateringAmount,
          totalPrice: totalCateringAmount
        });
      }
    }

    return itemized;
  }
}