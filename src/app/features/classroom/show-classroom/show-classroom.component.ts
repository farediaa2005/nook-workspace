import { Component, computed, inject, signal, effect, HostListener, OnInit, OnDestroy, DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, ActivatedRoute, RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { LanguageService } from '../../../core/services/language.service';
import { ClassroomService } from '../../../core/services/classroom.service';
import { PackageService } from '../../../core/services/package.service';
import { WorkspaceService } from '../../../core/services/workspace.service';
import { ShiftService } from '../../../core/services/shift.service';
import { CouponApiService } from '../../../core/services/api/coupon-api.service';
import { isCouponExhausted, isCouponExpired } from '../../../core/models/coupon.model';
import { PackageItem, PackageMemberOption } from '../../../core/models/package.model';
import { ClassroomCard, PaymentMethod, ClassroomCoupon, AdminReservation } from '../../../core/models/classroom.model';
import { PrimaryButtonComponent } from '../../../shared/components/primary-button/primary-button.component';
import { DateFilterDropdownComponent, DateFilterOption } from '../../../shared/components/date-filter-dropdown/date-filter-dropdown.component';
import { CustomSelectComponent, SelectOption } from '../../../shared/components/custom-select/custom-select.component';
import { CheckoutData } from '../../../shared/components/checkout-modal/checkout.models';
import { CateringPosModalComponent, PosTargetRoom } from '../../catering/components/catering-pos-modal/catering-pos-modal.component';
import { CheckoutSuccessModalComponent } from '../../../shared/components/checkout-success-modal/checkout-success-modal.component';
import { InvoiceService } from '../../../core/services/invoice.service';
import { AuthService } from '../../../core/services/auth.service';
import { InvoiceData } from '../../../core/models/invoice.model';
import { isSelfReservation } from '../../../core/utils/reservation-conflict.util';
import { RoomPricingService } from '../../../core/services/room-pricing.service';
import { roomAvailability } from '../../../core/services/room-availability';
import { extractApiErrorMessage } from '../../../core/utils/api-error.util';
import { runOnce } from '../../../core/utils/run-once.util';
import {
  normalizeArabicDigits,
  sanitizePhoneInput,
  isValidEgyptianPhone,
  isValidEmail,
  isValidPersonName
} from '../../../core/utils/validators.util';
import { EmptyStateComponent } from '../../../shared/components/empty-state/empty-state.component';
import { StatusBadgeComponent } from '../../../shared/components/status-badge/status-badge.component';
import { PageHeaderComponent } from '../../../shared/components/page-header/page-header.component';

import { AutofocusDirective } from '../../../shared/directives/autofocus.directive';
@Component({
  selector: 'app-show-classroom',
  standalone: true,
  imports: [AutofocusDirective, PageHeaderComponent, StatusBadgeComponent, EmptyStateComponent,
    FormsModule,
    RouterLink,
    PrimaryButtonComponent,
    DateFilterDropdownComponent,
    CustomSelectComponent,
    CateringPosModalComponent,
    CheckoutSuccessModalComponent
  ],
  templateUrl: './show-classroom.component.html',
  styleUrl: './show-classroom.component.css'
})
export class ShowClassroomComponent implements OnInit, OnDestroy {
  private langService = inject(LanguageService);
  protected classroomService = inject(ClassroomService);
  protected packageService = inject(PackageService);
  protected workspaceService = inject(WorkspaceService);
  protected shiftService = inject(ShiftService);
  protected couponApi = inject(CouponApiService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private destroyRef = inject(DestroyRef);
  private invoiceService = inject(InvoiceService);
  private authService = inject(AuthService);
  private roomPricing = inject(RoomPricingService);

  completedInvoice = signal<InvoiceData | null>(null);

  Math = Math;
  t = this.langService.t;
  /** "ساعتان" / "3 ساعات" / "2 hours" — one rule for the whole app */
  hoursText = this.langService.hoursText;
  isArabic = this.langService.isArabic;
  formatTime = (str?: string) => this.langService.formatTimeLocale(str);
  formatDuration = (str?: string) => this.langService.formatDurationLocale(str);
  formatName = (str?: string) => this.langService.formatNameLocale(str);
  formatRoom = (str?: string) => this.langService.formatRoomLocale(str);
  formatActivity = (str?: string) => this.langService.formatActivityLocale(str);
  defaultRoomImage = '/images/rooms/room-workshop.jpg';

  getRoomImage(imageUrl?: string | null): string {
    if (imageUrl && imageUrl.trim()) return imageUrl.trim();
    return this.defaultRoomImage;
  }

  onImageError(event: Event): void {
    const img = event.target as HTMLImageElement;
    if (img) {
      img.onerror = null;
      img.src = this.defaultRoomImage;
    }
  }

  private timerHandle: any = null;

  // Search & Filter Signals
  searchQuery = signal('');
  selectedStatus = signal<'all' | 'active' | 'available' | 'completed'>('all');
  selectedDate = signal<'today' | 'week'>('today');
  selectedDateOption = signal<DateFilterOption>('today');
  customDateValue = signal('');

  statusOptions = computed<SelectOption[]>(() => [
    { label: this.t().statusAll, value: 'all' },
    { label: this.t().statusActiveDropdown, value: 'active' },
    { label: this.t().statusAvailableDropdown, value: 'available' },
    { label: this.t().clsCompletedToday, value: 'completed' }
  ]);

  allCards = this.classroomService.cards;
  completedSessions = this.classroomService.completedClassroomSessions;

  filteredCards = computed(() => {
    const q = this.searchQuery().toLowerCase().trim();
    const status = this.selectedStatus();

    // If viewing completed sessions
    if (status === 'completed') {
      const comp = this.completedSessions();
      if (!q) return comp;
      return comp.filter(card =>
        (card.name || '').toLowerCase().includes(q) ||
        (card.instructor || '').toLowerCase().includes(q) ||
        (card.activity || '').toLowerCase().includes(q)
      );
    }

    const cards = this.allCards();
    const rooms = this.selectableRooms();

    const todayISO = this.classroomService.getTodayDateISO();
    const dateOpt = this.selectedDateOption();
    const customDate = this.customDateValue();

    // Find all cards that are active or scheduled matching date filter
    // COMPLETED sessions are excluded from the live classroom board so finished rooms become available
    const activeOrScheduledCards = cards.filter(card => {
      if (card.status !== 'active' && card.status !== 'scheduled') return false;

      if (dateOpt === 'today') {
        // A running session stays on today's board even if it started yesterday (e.g. 11 PM → 1 AM).
        if (card.status === 'active') return true;
        const isToday = !card.bookingDate ||
                        card.bookingDate === 'Today' ||
                        card.bookingDate === todayISO ||
                        this.classroomService.parseIsoToLocalDate(card.bookingDate) === todayISO;
        return isToday;
      } else if (dateOpt === 'custom' && customDate) {
        return card.bookingDate === customDate || this.classroomService.parseIsoToLocalDate(card.bookingDate) === customDate;
      }
      return true;
    });

    // Keep all active/scheduled cards so every real ongoing session is visible and actionable
    const displayCards: ClassroomCard[] = [...activeOrScheduledCards];

    // For each room, if it doesn't have an active or currently-reserved session today, append a virtual available card
    for (const room of rooms) {      const hasActiveSession = displayCards.some(
        card => (card.roomId === room.id || card.name.toLowerCase() === room.name.toLowerCase()) && (card.status === 'active' || card.status === 'scheduled')
      );
      if (!hasActiveSession) {
        displayCards.push({
          id: `virtual-avail-${room.id}`,
          roomId: room.id,
          name: room.name,
          activity: '',
          instructor: '',
          status: 'available',
          image: room.image,
          colorTheme: room.colorTheme,
          accentColor: room.accentColor,
          hourlyRate: room.hourlyRate,
          startTime: '',
          endTime: '',
          elapsed: '',
          rental: 0,
          catering: 0
        });
      }
    }

    return displayCards.filter(card => {
      if (status !== 'all') {
        if (status === 'active' && card.status !== 'active') return false;
        if (status === 'available' && card.status !== 'available') return false;
      }
      if (q) {
        const matchesName = card.name.toLowerCase().includes(q);
        const matchesInstructor = (card.instructor || '').toLowerCase().includes(q);
        const matchesActivity = (card.activity || '').toLowerCase().includes(q);
        if (!matchesName && !matchesInstructor && !matchesActivity) {
          return false;
        }
      }
      return true;
    });
  });

  // ============================================================
  // MODAL 1: ADD / EDIT BOOKING MODAL
  // ============================================================
  isBookingModalOpen = signal(false);
  editingCardId = signal<string | null>(null);

  bookingInstructor = signal('');
  selectedInstructorId = signal<string>('');
  bookingActivity = signal('');
  bookingPhone = signal('');
  bookingEmail = signal('');
  bookingNotes = signal('');
  bookingHourlyRate = signal<number>(0);
  bookingDate = signal('');
  isSavingBooking = signal(false);
  bookingFormSubmitted = signal(false);
  bookingFormErrorMessage = signal<string | null>(null);

  todayDate = computed(() => this.classroomService.getTodayDateISO());

  isDateValid = computed(() => {
    if (!this.bookingDate()) return true;
    return this.bookingDate() >= this.todayDate();
  });

  // Segmented Time Input Signals
  startHour = signal('');
  startMinute = signal('');
  startPeriod = signal<'AM' | 'PM'>('PM');

  endHour = signal('');
  endMinute = signal('');
  endPeriod = signal<'AM' | 'PM'>('PM');

  bookingStartTime = computed(() => {
    if (!this.startHour()) return '';
    const h = this.startHour().padStart(2, '0');
    const m = (this.startMinute() || '00').padStart(2, '0');
    return `${h}:${m} ${this.startPeriod()}`;
  });

  bookingEndTime = computed(() => {
    if (!this.endHour()) return '';
    const h = this.endHour().padStart(2, '0');
    const m = (this.endMinute() || '00').padStart(2, '0');
    return `${h}:${m} ${this.endPeriod()}`;
  });

  selectableRooms = this.classroomService.rooms;
  selectedRoomId = signal('');

  constructor() {
    effect(() => {
      const rooms = this.selectableRooms();
      if (rooms.length > 0) {
        const current = this.selectedRoomId();
        if (!current || !rooms.some(r => r.id === current)) {
          this.selectedRoomId.set(rooms[0].id);
          this.bookingHourlyRate.set(rooms[0].hourlyRate);
        }
      }
    });
  }

  /** Live answer of the server for every room at the chosen date and time (QA: the badge was fixed text). */
  roomAvail = roomAvailability(() => {
    if (!this.isBookingModalOpen()) return null;
    const editingId = this.editingCardId();
    const editing = editingId ? this.classroomService.cards().find(c => c.id === editingId) : null;
    return {
      roomIds: this.selectableRooms().map(r => r.id),
      date: this.bookingDate(),
      start: this.bookingStartTime(),
      end: this.bookingEndTime(),
      excludeReservationId: editing?.reservationId || null,
    };
  });
  selectedRoomAvail = computed(() => this.roomAvail()[this.selectedRoomId()]?.state || 'unknown');
  isRoomBookedAtTime(roomId: string): boolean {
    return this.roomAvail()[roomId]?.state === 'busy';
  }

  private minutesNow(): number {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  }
  nowMins = signal(this.minutesNow());

  /**
   * Reservations whose time has come today but no session was started for them, by room.
   * QA: the board showed such a room as empty ("book it"), so staff did not know it was reserved now.
   */
  dueReservationByRoom = computed(() => {
    const today = this.todayDate();
    const now = this.nowMins();
    const baseId = (id?: string | null) => (id || '').split('_')[0].trim().toLowerCase();
    const started = new Set(
      this.classroomService.cards()
        .filter(c => c.status === 'active' && c.reservationId)
        .map(c => baseId(c.reservationId)),
    );
    const toMins = (t: string) => {
      const [h, m] = (t || '').split(':').map(Number);
      return (isNaN(h) ? 0 : h) * 60 + (isNaN(m) ? 0 : m);
    };
    const out = new Map<string, AdminReservation>();
    for (const r of this.classroomService.reservations() || []) {
      if (r.isClassroomSession || r.status === 'cancelled' || r.status === 'completed' || r.isCheckedOut) continue;
      const day = (r.occurrenceDate || (r.date === 'Today' ? today : r.date) || '').slice(0, 10);
      if (day !== today) continue;
      const s = toMins(r.startTime), e = toMins(r.endTime);
      if (!(now >= s && now < e)) continue;
      if (started.has(baseId(r.reservationId || r.id))) continue;
      for (const k of [r.roomId, r.roomName, r.classroom]) if (k) out.set(k.trim().toLowerCase(), r);
    }
    return out;
  });

  dueReservationFor(card: { roomId?: string; name: string }): AdminReservation | null {
    const m = this.dueReservationByRoom();
    return m.get((card.roomId || '').toLowerCase()) || m.get((card.name || '').trim().toLowerCase()) || null;
  }

  isStartingDue = signal<string | null>(null);

  /** Start the classroom session of a reservation that is due now, straight from the board. */
  startDueReservation(res: AdminReservation): void {
    if (!this.shiftService.guardActiveShift(this.t().resStartSession)) return;
    const id = (res.reservationId || res.id).split('_')[0];
    this.isStartingDue.set(id);
    this.classroomService.createClassroomFromReservation(id, {
      date: new Date(res.occurrenceDate || this.todayDate()).toISOString(),
      expectedAttendees: res.capacity || 20,
      note: `بدء جلسة من حجز ${res.classroom} - ${res.instructor}`,
    }).subscribe({
      next: () => {
        this.isStartingDue.set(null);
        this.workspaceService.showToast(this.langService.tf('respClassroomSessionStartedFor', { classroom: res.classroom }), 'success');
        this.classroomService.syncWithBackend();
      },
      error: (err) => {
        this.isStartingDue.set(null);
        this.workspaceService.showToast(extractApiErrorMessage(err, this.t().resFailedToStartSession), 'error');
      },
    });
  }

  isDiscountApplied = signal(false);
  discountRate = signal(0.10);

  isTimeRangeValid = computed(() => {
    if (!this.bookingStartTime() || !this.bookingEndTime()) return true;
    const startMins = this.classroomService.parseTimeToMinutes(this.bookingStartTime());
    const endMins = this.classroomService.parseTimeToMinutes(this.bookingEndTime());
    // Valid if start and end are not the exact same time
    return startMins !== endMins;
  });

  crossesMidnight = computed(() => {
    if (!this.bookingStartTime() || !this.bookingEndTime()) return false;
    const startMins = this.classroomService.parseTimeToMinutes(this.bookingStartTime());
    const endMins = this.classroomService.parseTimeToMinutes(this.bookingEndTime());
    return endMins < startMins;
  });

  bookingDurationHours = computed(() => {
    if (this.bookingStartTime() && this.bookingEndTime() && this.isTimeRangeValid()) {
      const startMins = this.classroomService.parseTimeToMinutes(this.bookingStartTime());
      const endMins = this.classroomService.parseTimeToMinutes(this.bookingEndTime());
      let diff = endMins - startMins;
      if (diff < 0) {
        // Crosses midnight
        diff += 24 * 60;
      }
      return diff > 0 ? Number((diff / 60).toFixed(1)) : 0;
    }
    return 0;
  });

  hasBookingOverlap = computed(() => {
    if (!this.bookingStartTime() || !this.bookingEndTime() || !this.bookingDate()) return false;

    const selectedRoom = this.selectableRooms().find(r => r.id === this.selectedRoomId());
    if (!selectedRoom) return false;

    const proposedRoomName = selectedRoom.name.toLowerCase();
    const proposedDate = this.bookingDate();
    const proposedStart = this.bookingStartTime();
    const proposedEnd = this.bookingEndTime();

    // Helper to parse time and get segments
    const parseTime = (t: string) => this.classroomService.parseTimeToMinutes(t);
    const getSegments = (dateISO: string, startT: string, endT: string) => {
      const s = parseTime(startT);
      const e = parseTime(endT);
      if (e < s) {
        const [y, m, d] = dateISO.split('-').map(Number);
        const nextDayObj = new Date(y, m - 1, d + 1);
        const nextDayISO = `${nextDayObj.getFullYear()}-${String(nextDayObj.getMonth() + 1).padStart(2, '0')}-${String(nextDayObj.getDate()).padStart(2, '0')}`;
        return [
          { date: dateISO, start: s, end: 1440 },
          { date: nextDayISO, start: 0, end: e }
        ];
      }
      return [{ date: dateISO, start: s, end: e }];
    };

    const proposedSegments = getSegments(proposedDate, proposedStart, proposedEnd);
    const editingId = this.editingCardId();

    return this.allCards().some(card => {
      // Skip if current card is the one we are editing (NOOK-DEV-02)
      if (editingId && isSelfReservation(card as any, editingId)) {
        return false;
      }

      // Skip if card is available or cancelled
      if (card.status === 'available' || card.status === 'cancelled') return false;

      // Skip if different room
      if (card.name.toLowerCase() !== proposedRoomName) return false;

      if (!card.startTime || !card.endTime || !card.bookingDate) return false;

      const cardSegments = getSegments(card.bookingDate, card.startTime, card.endTime);

      // Check if any proposed segment overlaps with any card segment
      return proposedSegments.some(pSeg =>
        cardSegments.some(cSeg =>
          pSeg.date === cSeg.date && pSeg.start < cSeg.end && pSeg.end > cSeg.start
        )
      );
    });
  });

  isGenericInstructorName(name?: string | null): boolean {
    if (!name) return true;
    const n = name.trim().toLowerCase();
    if (n.length < 3) return true;
    const genericList = [
      '-',
      'محاضر',
      'المحاضر',
      'انستراكتور',
      'إنستراكتور',
      'instructor',
      'the instructor',
      'قاعة',
      'القاعة',
      'room',
      'the room',
      'عميل',
      'العميل',
      'طالب',
      'الطالب',
      'student',
      'the student',
      'ورشة',
      'ورشة عمل',
      'workshop',
      'new room',
      'class',
      'classroom'
    ];
    return genericList.includes(n);
  }

  isCardPackage(card: ClassroomCard): boolean {
    return card.paymentMode === 'package' && ((card.packageCoveredHours || 0) > 0 || !!card.packageName);
  }

  bookingPaymentMode = signal<'package' | 'cash'>('cash');

  matchedInstructorPackage = computed<PackageItem | null>(() => {
    const instructorName = this.bookingInstructor().trim().toLowerCase();
    const phone = this.bookingPhone().trim().replace(/\D/g, '');
    const email = this.bookingEmail().trim().toLowerCase();
    const selectedInsId = this.selectedInstructorId();

    const packages = this.packageService.instructorPackages();

    if (!selectedInsId && !instructorName && !phone && !email) {
      return null;
    }

    return packages.find(pkg => {
      if (pkg.status !== 'active' && pkg.status !== 'near_expiry') return false;
      if ((pkg.remainingHours || 0) <= 0) return false;

      // 1. Direct ID match
      if (selectedInsId && pkg.memberId && selectedInsId === pkg.memberId) {
        return true;
      }

      // 2. Phone match (exact digits, min 7 chars)
      const pkgPhone = (pkg.memberPhone || '').replace(/\D/g, '');
      if (phone.length >= 7 && pkgPhone.length >= 7 && (phone === pkgPhone || phone.endsWith(pkgPhone) || pkgPhone.endsWith(phone))) {
        return true;
      }

      // 3. Email match
      if (email.length >= 5 && email.includes('@') && pkg.memberEmail && pkg.memberEmail.toLowerCase() === email) {
        return true;
      }

      // 4. Exact name match (non-generic names only, min 3 chars)
      if (!this.isGenericInstructorName(instructorName)) {
        const ar = (pkg.memberNameAr || '').trim().toLowerCase();
        const en = (pkg.memberNameEn || '').trim().toLowerCase();
        if (ar && !this.isGenericInstructorName(ar) && ar === instructorName) return true;
        if (en && !this.isGenericInstructorName(en) && en === instructorName) return true;
      }

      return false;
    }) || null;
  });

  packageCoveredHours = computed(() => {
    const pkg = this.matchedInstructorPackage();
    if (!pkg || this.bookingPaymentMode() !== 'package') return 0;
    const dur = this.bookingDurationHours();
    const remaining = Math.max(0, pkg.remainingHours || 0);
    return Math.min(dur, remaining);
  });

  packageExtraHours = computed(() => {
    const pkg = this.matchedInstructorPackage();
    if (!pkg || this.bookingPaymentMode() !== 'package') return 0;
    const dur = this.bookingDurationHours();
    const remaining = Math.max(0, pkg.remainingHours || 0);
    return Math.max(0, dur - remaining);
  });

  bookingRoomRentalTotal = computed(() => {
    const dur = this.bookingDurationHours();
    const rate = this.bookingHourlyRate() || 0;

    if (this.bookingPaymentMode() === 'package' && this.matchedInstructorPackage()) {
      const extraHours = this.packageExtraHours();
      return extraHours * rate;
    }

    return rate * dur;
  });

  bookingPrintingCharges = signal<number>(0);

  bookingSubtotal = computed(() => {
    return this.bookingRoomRentalTotal() + Number(this.bookingPrintingCharges() || 0);
  });

  couponCode = signal<string>('');
  appliedCoupon = signal<ClassroomCoupon | null>(null);
  couponError = signal<string>('');
  isBookingDiscountSectionOpen = signal(false);

  bookingDiscountAmount = computed(() => {
    const coupon = this.appliedCoupon();
    if (!coupon) return 0;
    return Number((this.bookingSubtotal() * (coupon.discountPercent / 100)).toFixed(2));
  });

  bookingTotal = computed(() => {
    return Math.max(0, this.bookingSubtotal() - this.bookingDiscountAmount());
  });

  isEditingBookingRate = signal(false);
  tempBookingRate = signal<number>(0);

  // ============================================================
  // MODAL 2: CHECKOUT MODAL
  // ============================================================
  isCheckoutModalOpen = signal(false);
  activeCheckoutCard = signal<ClassroomCard | null>(null);

  checkoutRoomRate = signal(0);
  checkoutDurationHours = signal(0);
  checkoutCateringAmount = signal(0.00);
  checkoutPrintingAmount = signal(0.00);
  checkoutManualAdjustment = signal(0.00);
  checkoutLoyaltyDiscount = signal(0.00);

  checkoutOverdueMinutes = signal<number>(0);
  checkoutExtraHours = signal<number>(0);
  checkoutOvertimeStatus = signal<'normal' | 'grace_period' | 'extra_hour'>('normal');
  checkoutOvertimeAlertMessage = signal<string>('');

  checkoutPaymentMethod = signal<PaymentMethod>('cash');
  checkoutAmountReceived = signal<number | null>(null);

  isDiscountSectionOpen = signal(false);
  customDiscountInput = signal<number | null>(null);

  isCateringModalOpen = signal(false);
  isCateringPosModalOpen = signal(false);
  cateringTargetRoom = signal<PosTargetRoom | null>(null);

  // ============================================================
  // SUB-MODALS
  // ============================================================
  cateringProducts = this.classroomService.canteenProducts;
  customCateringInput = signal<number | null>(null);

  isPrintingModalOpen = signal(false);
  printingNumPages = signal<number>(10);
  printingPagePrice = signal<number>(1.5);
  customPrintingInput = signal<number | null>(null);

  isRateModalOpen = signal(false);
  customRateInput = signal<number>(0);
  customDurationInput = signal<number>(2);

  // ============================================================
  // LIFECYCLE
  // ============================================================
  ngOnInit(): void {
    this.workspaceService.loadFromBackend();
    this.classroomService.syncWithBackend();
    this.refreshLiveStatus();
    this.timerHandle = setInterval(() => {
      this.refreshLiveStatus();
      this.nowMins.set(this.minutesNow());
    }, 5000);

    // Watch query parameter to auto-open edit modal or checkout modal when redirected from reservations calendar
    this.route.queryParams.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(params => {
      const editId = params['edit'];
      if (editId) {
        const card = this.classroomService.getCardById(editId);
        if (card) {
          setTimeout(() => {
            this.openEditBookingModal(card);
          }, 100);
        }
      }

      const checkoutId = params['checkout'];
      if (checkoutId) {
        // Coming from the reservations page: the sessions may still be loading, so wait for the card
        // (QA BUG-010: the board opened and nothing happened), and go back there when the checkout closes.
        this.returnAfterCheckout = params['returnTo'] === 'reservation';
        let tries = 0;
        const tryOpen = () => {
          const card = this.classroomService.getCardById(checkoutId);
          if (card) {
            this.openCheckoutModal(card);
          } else if (++tries < 20) {
            setTimeout(tryOpen, 300);
          } else {
            this.workspaceService.showToast(this.t().clsCheckoutSessionNotFound, 'error');
            this.returnAfterCheckout = false;
          }
        };
        setTimeout(tryOpen, 100);
      }

      const openBooking = params['openBooking'] || params['book'] || params['new'];
      if (openBooking === 'true') {
        const roomName = params['roomName'];
        setTimeout(() => {
          this.openBookingModal(roomName);
        }, 80);
      }
    });
  }

  ngOnDestroy(): void {
    if (this.timerHandle) {
      clearInterval(this.timerHandle);
      this.timerHandle = null;
    }
  }

  private refreshLiveStatus(): void {
    this.classroomService.refreshCardsStatus(this.isArabic());
  }

  // ============================================================
  // BOOKING MODAL ACTIONS
  // ============================================================
  openBookingModal(roomName?: string): void {
    if (!this.shiftService.guardActiveShift(this.t().clsClassroomBooking)) {
      return;
    }
    this.editingCardId.set(null);
    this.bookingInstructor.set('');
    this.selectedInstructorId.set('');
    this.isEditingBookingRate.set(false);
    this.couponCode.set('');
    this.appliedCoupon.set(null);
    this.couponError.set('');

    const targetRooms = this.selectableRooms();

    if (roomName) {
      const match = this.selectableRooms().find(r => r.name.toLowerCase() === roomName.toLowerCase());
      if (match) {
        this.selectedRoomId.set(match.id);
        const resolvedRate = this.roomPricing.getRoomHourlyRate(match) || match.hourlyRate || 0;
        this.bookingHourlyRate.set(resolvedRate);
      } else if (targetRooms.length > 0) {
        const firstRoom = targetRooms[0];
        this.selectedRoomId.set(firstRoom.id);
        const resolvedRate = this.roomPricing.getRoomHourlyRate(firstRoom) || firstRoom.hourlyRate || 0;
        this.bookingHourlyRate.set(resolvedRate);
      }
    } else if (targetRooms.length > 0) {
      const current = this.selectedRoomId();
      const match = targetRooms.find(r => r.id === current);
      if (!match) {
        const firstRoom = targetRooms[0];
        this.selectedRoomId.set(firstRoom.id);
        const resolvedRate = this.roomPricing.getRoomHourlyRate(firstRoom) || firstRoom.hourlyRate || 0;
        this.bookingHourlyRate.set(resolvedRate);
      } else {
        const resolvedRate = this.roomPricing.getRoomHourlyRate(match) || match.hourlyRate || 0;
        this.bookingHourlyRate.set(resolvedRate);
      }
    }

    this.bookingInstructor.set('');
    this.bookingActivity.set('');
    this.bookingPhone.set('');
    this.bookingEmail.set('');
    this.bookingNotes.set('');
    this.bookingPrintingCharges.set(0);
    this.bookingDate.set(this.todayDate());
    this.setStartTimeToNow();
    this.isDiscountApplied.set(false);
    this.isBookingDiscountSectionOpen.set(false);
    this.bookingPaymentMode.set('cash');
    this.isAllDay.set(false);

    this.isBookingModalOpen.set(true);
    document.body.style.overflow = 'hidden';
  }

  /**
   * Add 1 extra hour to an active classroom session (Quick Extend)
   */
  addHourToCard(card: ClassroomCard): void {
    if (!this.shiftService.guardActiveShift(this.t().clsExtendSession)) {
      return;
    }
    if (!card || !card.id || card.status !== 'active') return;

    const currentDuration = card.durationHours || 2;
    const newDuration = currentDuration + 1;

    let newEndTime = card.endTime;
    if (card.startTime && card.startTime !== '-') {
      const startMins = this.classroomService.parseTimeToMinutes(card.startTime);
      const newEndMins = (startMins + Math.round(newDuration * 60)) % (24 * 60);
      newEndTime = this.classroomService.convertMinutesTo12h(newEndMins);
    } else if (card.endTime && card.endTime !== '-') {
      const endMins = this.classroomService.parseTimeToMinutes(card.endTime);
      const newEndMins = (endMins + 60) % (24 * 60);
      newEndTime = this.classroomService.convertMinutesTo12h(newEndMins);
    }

    const rate = card.hourlyRate || 0;
    const newRental = +(newDuration * rate).toFixed(2);

    const updatedCard: ClassroomCard = {
      ...card,
      durationHours: newDuration,
      endTime: newEndTime,
      rental: newRental > 0 ? newRental : card.rental
    };

    this.classroomService.updateCard(updatedCard).subscribe({
      next: () => {
        this.workspaceService.showToast(
          this.langService.tf('clspAdded1HourToSession', { name: card.name, newEndTime }),
          'success'
        );
        this.classroomService.loadClassrooms().subscribe();
      },
      error: (err: any) => {
        console.error('Failed to extend session hour:', err);
        this.workspaceService.showToast(
          this.t().clsFailedToExtendSession,
          'error'
        );
      }
    });
  }

  /**
   * Extend modal scheduled end time by +1 hour
   */
  extendBookingModalByOneHour(): void {
    let h = parseInt(this.endHour(), 10);
    if (isNaN(h) || h < 1 || h > 12) h = 12;
    let period = this.endPeriod();

    if (h === 11) {
      h = 12;
      period = period === 'AM' ? 'PM' : 'AM';
    } else if (h === 12) {
      h = 1;
    } else {
      h = h + 1;
    }

    this.endHour.set(String(h).padStart(2, '0'));
    this.endPeriod.set(period);
    this.workspaceService.showToast(
      this.t().clsAdded1HourToScheduled,
      'info'
    );
  }

  openEditBookingModal(card: ClassroomCard): void {
    if (!this.shiftService.guardActiveShift(this.t().clsEditBooking)) {
      return;
    }
    this.editingCardId.set(card.id);

    // 1. Room match & rate
    const match = this.selectableRooms().find(r =>
      (card.roomId && r.id === card.roomId) ||
      (card.name && r.name.toLowerCase() === card.name.toLowerCase())
    );
    const selectedRoom = match || (this.selectableRooms().length > 0 ? this.selectableRooms()[0] : null);
    if (selectedRoom) {
      this.selectedRoomId.set(selectedRoom.id);
    }
    const resolvedRate = card.hourlyRate || selectedRoom?.hourlyRate || 0;
    this.bookingHourlyRate.set(resolvedRate);
    this.isEditingBookingRate.set(false);

    // 2. Instructor & contact data from card and local meta cache
    const cachedMeta = card.id ? this.classroomService.getClassroomMetaCache(card.id) : null;
    const instructorName = (card.instructor && card.instructor !== '-') ? card.instructor : (cachedMeta?.instructor || '');
    this.bookingInstructor.set(instructorName);
    this.selectedInstructorId.set(card.instructorId || '');

    let resolvedActivity = (card.activity && card.activity !== '-') ? card.activity : (cachedMeta?.activity || '');
    let resolvedPhone = card.phone || cachedMeta?.phone || '';
    let resolvedEmail = card.email || cachedMeta?.email || '';

    // 3. If phone or email is missing, lookup in allSearchableMembers (students, instructors, packages)
    if ((!resolvedPhone || !resolvedEmail) && instructorName) {
      const cleanName = instructorName.trim().toLowerCase();
      const memberMatch = this.allSearchableMembers().find(m => {
        const ar = (m.nameAr || '').trim().toLowerCase();
        const en = (m.nameEn || '').trim().toLowerCase();
        return (ar && ar === cleanName) || (en && en === cleanName) || (card.instructorId && m.id === card.instructorId);
      });

      if (memberMatch) {
        if (!resolvedPhone && memberMatch.phone) {
          resolvedPhone = memberMatch.phone;
        }
        if (!resolvedEmail && memberMatch.email) {
          resolvedEmail = memberMatch.email;
        }
        if (!this.selectedInstructorId() && memberMatch.id) {
          this.selectedInstructorId.set(memberMatch.id);
        }
        if ((!resolvedActivity || resolvedActivity === '-') && memberMatch.subAr) {
          resolvedActivity = this.isArabic() ? memberMatch.subAr : (memberMatch.subEn || memberMatch.subAr);
        }
      }
    }

    this.bookingActivity.set(resolvedActivity);
    this.bookingPhone.set(resolvedPhone);
    this.bookingEmail.set(resolvedEmail);
    this.bookingNotes.set(card.notes || card.note || (cachedMeta as any)?.notes || (cachedMeta as any)?.note || '');
    this.bookingPrintingCharges.set(card.printingCharges || 0);
    this.bookingDate.set(card.bookingDate || this.todayDate());

    // 4. Safe 12-hour time parsing using parseIsoToLocal12h
    const start12 = card.startTime ? this.classroomService.parseIsoToLocal12h(card.startTime) : '';
    if (start12) {
      const matchStart = start12.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
      if (matchStart) {
        this.startHour.set(matchStart[1].padStart(2, '0'));
        this.startMinute.set(matchStart[2].padStart(2, '0'));
        this.startPeriod.set((matchStart[3]?.toUpperCase() as 'AM' | 'PM') || 'PM');
      }
    }

    const end12 = card.endTime ? this.classroomService.parseIsoToLocal12h(card.endTime) : '';
    if (end12) {
      const matchEnd = end12.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
      if (matchEnd) {
        this.endHour.set(matchEnd[1].padStart(2, '0'));
        this.endMinute.set(matchEnd[2].padStart(2, '0'));
        this.endPeriod.set((matchEnd[3]?.toUpperCase() as 'AM' | 'PM') || 'PM');
      }
    }

    const hasPkg = (card.paymentMode === 'package' && (card.packageCoveredHours || 0) > 0);
    this.bookingPaymentMode.set(hasPkg ? 'package' : 'cash');

    this.isBookingModalOpen.set(true);
    document.body.style.overflow = 'hidden';

    // 5. Asynchronously query backend GET /api/Classrooms/{id} for enriched details if available
    if (card.id && /^[0-9a-fA-F-]{36}$/.test(card.id)) {
      this.classroomService.getClassroomDetails(card.id).subscribe(detail => {
        if (detail && this.isBookingModalOpen() && this.editingCardId() === card.id) {
          const apiPhone = detail.instructorPhoneNumber || (detail as any).instructorPhone || (detail as any).phone;
          const apiEmail = (detail as any).instructorEmail || (detail as any).email;
          const apiIns = detail.instructorName || (detail as any).instructor;
          const apiAct = detail.activity || (detail as any).title;

          if (apiPhone && !this.bookingPhone()) {
            this.bookingPhone.set(apiPhone);
          }
          if (apiEmail && !this.bookingEmail()) {
            this.bookingEmail.set(apiEmail);
          }
          if (apiIns && !this.bookingInstructor()) {
            this.bookingInstructor.set(apiIns);
          }
          if (apiAct && (!this.bookingActivity() || this.bookingActivity() === '-')) {
            this.bookingActivity.set(apiAct);
          }
        }
      });
    }
  }

  closeBookingModal(): void {
    this.isBookingModalOpen.set(false);
    this.editingCardId.set(null);
    this.isSavingBooking.set(false);
    this.bookingFormSubmitted.set(false);
    this.bookingFormErrorMessage.set(null);
    document.body.style.overflow = '';
  }

  /** Check-in a scheduled room session directly from the live board (NOOK-DEV-01) */
  checkInScheduledCard(card: ClassroomCard): void {
    this.classroomService.checkInCard(card.id);
    this.workspaceService.showToast(
      this.langService.tf('clspSessionStartedIn', { name: card.name }),
      'success'
    );
  }

  /** Check if a room currently has an active classroom session right now */
  isRoomCurrentlyOccupied(room: { id: string; name: string }): boolean {
    const cards = this.classroomService.cards();
    const cleanName = (room.name || '').trim().toLowerCase();
    const cleanId = (room.id || '').trim().toLowerCase();
    const editingId = this.editingCardId();

    return cards.some(c => {
      if (c.status !== 'active') return false;
      if (editingId && (c.id === editingId || c.reservationId === editingId)) return false;
      const cName = (c.name || '').trim().toLowerCase();
      const cRoomId = (c.roomId || '').trim().toLowerCase();
      return (cleanId && cRoomId && cRoomId === cleanId) ||
             (cleanName && cName && (cName === cleanName || cName.includes(cleanName) || cleanName.includes(cName)));
    });
  }

  /** Get occupant name for occupied room */
  getRoomOccupantName(room: { id: string; name: string }): string {
    const cards = this.classroomService.cards();
    const cleanName = (room.name || '').trim().toLowerCase();
    const cleanId = (room.id || '').trim().toLowerCase();
    const activeCard = cards.find(c => {
      if (c.status !== 'active') return false;
      const cName = (c.name || '').trim().toLowerCase();
      const cRoomId = (c.roomId || '').trim().toLowerCase();
      return (cleanId && cRoomId && cRoomId === cleanId) ||
             (cleanName && cName && (cName === cleanName || cName.includes(cleanName) || cleanName.includes(cName)));
    });
    return activeCard?.instructor || activeCard?.activity || (this.t().clsOccupied2);
  }

  selectRoom(roomId: string): void {
    const room = this.selectableRooms().find(r => r.id === roomId);
    if (!room) return;

    this.selectedRoomId.set(roomId);
    const resolvedRate = this.roomPricing.getRoomHourlyRate(room) || room.hourlyRate || 0;
    this.bookingHourlyRate.set(resolvedRate);
  }

  toggleDiscount(): void {
    this.isDiscountApplied.update(v => !v);
  }

  // Validation Signals
  isInstructorValid = computed(() => {
    const val = this.bookingInstructor().trim();
    return isValidPersonName(val);
  });

  isActivityValid = computed(() => {
    const val = this.bookingActivity().trim();
    return val.length >= 2 && val.length <= 60;
  });

  isPhoneValid = computed(() => {
    const val = this.bookingPhone().trim();
    if (!val) return true; // Optional field
    return isValidEgyptianPhone(val);
  });

  isEmailValid = computed(() => {
    const val = this.bookingEmail().trim();
    if (!val) return true; // Optional field
    return isValidEmail(val);
  });

  onInstructorInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const cleaned = input.value.replace(/[^a-zA-Z0-9\s\u0600-\u06FF().,-]/g, '').substring(0, 50);
    input.value = cleaned;
    this.bookingInstructor.set(cleaned);

    const currentSelId = this.selectedInstructorId();
    if (currentSelId) {
      const matchingMember = this.allSearchableMembers().find(m => m.id === currentSelId);
      const selName = matchingMember ? (this.isArabic() ? matchingMember.nameAr : matchingMember.nameEn) : '';
      if (selName.trim().toLowerCase() !== cleaned.trim().toLowerCase()) {
        this.selectedInstructorId.set('');
      }
    }

    // If cleaned matches an existing student/instructor name, auto-fill phone, email, and activity
    if (cleaned.trim().length >= 2) {
      const exactMatch = this.allSearchableMembers().find(m =>
        (m.nameAr || '').trim().toLowerCase() === cleaned.trim().toLowerCase() ||
        (m.nameEn || '').trim().toLowerCase() === cleaned.trim().toLowerCase()
      );
      if (exactMatch) {
        this.selectedInstructorId.set(exactMatch.id);
        if (!this.bookingPhone() && exactMatch.phone) {
          this.bookingPhone.set(exactMatch.phone);
        }
        if (!this.bookingEmail() && exactMatch.email) {
          this.bookingEmail.set(exactMatch.email);
        }
        if ((!this.bookingActivity() || this.bookingActivity() === '-') && exactMatch.subAr) {
          this.bookingActivity.set(this.isArabic() ? exactMatch.subAr : (exactMatch.subEn || exactMatch.subAr));
        }
      }
    }

    if (!this.matchedInstructorPackage()) {
      this.bookingPaymentMode.set('cash');
    }
  }

  onActivityInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const cleaned = input.value.replace(/[^a-zA-Z0-9\s\u0600-\u06FF().,-]/g, '').substring(0, 60);
    input.value = cleaned;
    this.bookingActivity.set(cleaned);
  }

  onPhoneInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const normalized = normalizeArabicDigits(input.value);
    const cleaned = sanitizePhoneInput(normalized).substring(0, 11);
    input.value = cleaned;
    this.bookingPhone.set(cleaned);
  }

  onEmailInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const cleaned = input.value.substring(0, 80);
    input.value = cleaned;
    this.bookingEmail.set(cleaned);
  }

  isInstructorDropdownOpen = signal(false);
  isStartTimeDropdownOpen = signal(false);
  isEndTimeDropdownOpen = signal(false);
  isAllDay = signal<boolean>(false);

  // 15-minute standard time slots: 12:00 AM to 11:45 PM
  timeSlotOptions = computed<string[]>(() => {
    const slots: string[] = [];
    for (let h = 0; h < 24; h++) {
      for (let m = 0; m < 60; m += 15) {
        const period: 'AM' | 'PM' = h < 12 ? 'AM' : 'PM';
        let displayH = h % 12;
        if (displayH === 0) displayH = 12;
        const hStr = String(displayH).padStart(2, '0');
        const mStr = String(m).padStart(2, '0');
        slots.push(`${hStr}:${mStr} ${period}`);
      }
    }
    return slots;
  });

  // End time options with duration labels relative to start time
  endTimeSlotOptions = computed<{ time: string; durationLabel: string }[]>(() => {
    const startTimeStr = this.bookingStartTime();
    const startMins = startTimeStr ? this.classroomService.parseTimeToMinutes(startTimeStr) : 540; // 09:00 AM default
    const slots: { time: string; durationLabel: string }[] = [];
    const isAr = this.isArabic();

    // Offer times starting 15 mins after start up to 24 hours
    for (let offset = 15; offset <= 24 * 60; offset += 15) {
      const endMins = (startMins + offset) % (24 * 60);
      const h24 = Math.floor(endMins / 60);
      const m = endMins % 60;
      const period: 'AM' | 'PM' = h24 < 12 ? 'AM' : 'PM';
      let displayH = h24 % 12;
      if (displayH === 0) displayH = 12;
      const hStr = String(displayH).padStart(2, '0');
      const mStr = String(m).padStart(2, '0');
      const timeStr = `${hStr}:${mStr} ${period}`;

      let durLabel: string;
      if (offset < 60) {
        durLabel = this.langService.tf('loctMins', { offset });
      } else {
        const fullH = Math.floor(offset / 60);
        const remM = offset % 60;
        if (remM === 0) {
          durLabel = isAr ? `(${fullH} ساعة)` : `(${fullH} hr${fullH > 1 ? 's' : ''})`;
        } else {
          durLabel = this.langService.tf('loctHrM', { fullH, remM });
        }
      }

      slots.push({ time: timeStr, durationLabel: durLabel });
    }
    return slots;
  });

  selectStartTime(timeStr: string): void {
    const match = timeStr.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
    if (match) {
      this.startHour.set(match[1]);
      this.startMinute.set(match[2]);
      this.startPeriod.set(match[3].toUpperCase() as 'AM' | 'PM');
    }
    this.isStartTimeDropdownOpen.set(false);

    // Auto adjust end time if empty or if currently before/equal to start
    const sMins = this.classroomService.parseTimeToMinutes(timeStr);
    const currEMins = this.bookingEndTime() ? this.classroomService.parseTimeToMinutes(this.bookingEndTime()) : 0;
    if (!this.bookingEndTime() || currEMins <= sMins) {
      const newEMins = (sMins + 120) % (24 * 60); // default +2 hours
      const eH24 = Math.floor(newEMins / 60);
      const eM = newEMins % 60;
      const ePer: 'AM' | 'PM' = eH24 < 12 ? 'AM' : 'PM';
      let displayH = eH24 % 12;
      if (displayH === 0) displayH = 12;
      this.endHour.set(String(displayH).padStart(2, '0'));
      this.endMinute.set(String(eM).padStart(2, '0'));
      this.endPeriod.set(ePer);
    }
  }

  selectEndTime(timeStr: string): void {
    const match = timeStr.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
    if (match) {
      this.endHour.set(match[1]);
      this.endMinute.set(match[2]);
      this.endPeriod.set(match[3].toUpperCase() as 'AM' | 'PM');
    }
    this.isEndTimeDropdownOpen.set(false);
  }

  openDatePicker(picker: HTMLInputElement): void {
    try {
      if (typeof picker.showPicker === 'function') {
        picker.showPicker();
        return;
      }
    } catch {
      // Fallback
    }
    picker.focus();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement;
    if (!target.closest('.instructor-autocomplete-wrap')) {
      this.isInstructorDropdownOpen.set(false);
    }
    if (!target.closest('.cal-time-chip--start')) {
      this.isStartTimeDropdownOpen.set(false);
    }
    if (!target.closest('.cal-time-chip--end')) {
      this.isEndTimeDropdownOpen.set(false);
    }
  }

  toggleAllDay(): void {
    this.isAllDay.update(v => !v);
    if (this.isAllDay()) {
      this.startHour.set('08');
      this.startMinute.set('00');
      this.startPeriod.set('AM');
      this.endHour.set('11');
      this.endMinute.set('00');
      this.endPeriod.set('PM');
    }
  }

  getSelectedRoomDisplayName(): string {
    const r = this.selectableRooms().find(rm => rm.id === this.selectedRoomId());
    return r ? r.name : '';
  }

  allSearchableMembers = computed<PackageMemberOption[]>(() => {
    const list: PackageMemberOption[] = [];
    const seen = new Set<string>();

    const addMember = (m: PackageMemberOption) => {
      const name = (m.nameAr || m.nameEn || '').trim().toLowerCase();
      if (!name || this.isGenericInstructorName(name)) return;
      // Exclude blacklisted members from selectable autocomplete options
      if (this.workspaceService.isStudentBlacklisted(m.nameAr || m.nameEn, m.phone, m.id)) {
        return;
      }
      const cleanPhone = (m.phone || '').replace(/\D/g, '');
      const key = `${name}_${cleanPhone}`;
      if (seen.has(key) || (m.id && seen.has(m.id))) {
        return;
      }
      seen.add(key);
      if (m.id) seen.add(m.id);
      list.push(m);
    };

    // 1. All member options from packageService (includes both instructors and students)
    for (const m of this.packageService.memberOptions()) {
      addMember(m);
    }

    // 2. Members holding an instructor package (Classroom Package)
    for (const pkg of this.packageService.instructorPackages()) {      addMember({
        id: pkg.memberId || pkg.id,
        nameAr: pkg.memberNameAr,
        nameEn: pkg.memberNameEn,
        subAr: pkg.memberSubAr || (this.t().clsCertifiedInstructor),
        subEn: pkg.memberSubEn || 'Certified Instructor',
        phone: pkg.memberPhone || '',
        email: pkg.memberEmail || '',
        type: 'instructor'
      });
    }

    // 3. Students from backend workspace directory
    for (const s of this.workspaceService.backendStudents()) {
      const name = (s.name || '').trim();
      const phone = s.phone || s.whatsapp || '';
      addMember({
        id: s.id || (phone ? `STU-${phone.replace(/\D/g, '').slice(-4)}` : undefined) || `STU-${Date.now()}`,
        nameAr: name,
        nameEn: name,
        subAr: s.faculty || s.college || (this.t().wsStudent),
        subEn: s.faculty || s.college || 'Student',
        phone: phone,
        email: s.email || '',
        type: 'student'
      });
    }

    // 4. Students active in workspace
    for (const s of this.workspaceService.activeStudents()) {
      const name = (s.name || '').trim();
      const phone = s.phone || s.whatsapp || '';
      addMember({
        id: s.studentId || s.id,
        nameAr: name,
        nameEn: name,
        subAr: s.faculty || s.college || (this.t().wsStudent),
        subEn: s.faculty || s.college || 'Student',
        phone: phone,
        email: s.email || '',
        type: 'student'
      });
    }

    return list;
  });

  instructorOptions = computed(() => {
    const query = this.bookingInstructor().trim().toLowerCase();
    const allMembers = this.allSearchableMembers();
    if (!query) {
      return allMembers;
    }
    return allMembers.filter(m =>
      (m.nameAr || '').toLowerCase().includes(query) ||
      (m.nameEn || '').toLowerCase().includes(query) ||
      (m.phone || '').includes(query) ||
      (m.email && m.email.toLowerCase().includes(query)) ||
      (m.subAr && m.subAr.toLowerCase().includes(query)) ||
      (m.subEn && m.subEn.toLowerCase().includes(query))
    );
  });

  isNewInstructorQuery = computed(() => {
    const query = this.bookingInstructor().trim();
    if (!query || query.length < 2) return false;
    const lower = query.toLowerCase();
    const allMembers = this.allSearchableMembers();
    return !allMembers.some(m =>
      (m.nameAr || '').toLowerCase() === lower ||
      (m.nameEn || '').toLowerCase() === lower
    );
  });

  addNewInstructorFromQuery(): void {
    const name = this.bookingInstructor().trim();
    if (!name) return;
    const newMember = this.packageService.addOrUpdateMember({
      nameAr: name,
      nameEn: name,
      phone: this.bookingPhone().trim(),
      email: this.bookingEmail().trim(),
      subAr: this.bookingActivity().trim() || (this.t().clsInstructorClient),
      subEn: this.bookingActivity().trim() || 'Instructor / Client',
      type: 'instructor'
    });
    this.selectInstructor(newMember);
  }

  hasInstructorActivePackage(member: PackageMemberOption): boolean {
    const packages = this.packageService.instructorPackages();
    const mPhone = (member.phone || '').replace(/\D/g, '');
    const mEmail = (member.email || '').trim().toLowerCase();
    const mAr = (member.nameAr || '').trim().toLowerCase();
    const mEn = (member.nameEn || '').trim().toLowerCase();

    return packages.some(p => {
      if (p.type !== 'instructor') return false;
      if (p.status !== 'active' && p.status !== 'near_expiry') return false;
      if ((p.remainingHours || 0) <= 0) return false;

      if (p.memberId && member.id && p.memberId === member.id) return true;

      const pPhone = (p.memberPhone || '').replace(/\D/g, '');
      if (mPhone.length >= 7 && pPhone.length >= 7 && (mPhone === pPhone || mPhone.endsWith(pPhone) || pPhone.endsWith(mPhone))) {
        return true;
      }

      if (mEmail.length >= 5 && mEmail.includes('@') && p.memberEmail && p.memberEmail.toLowerCase() === mEmail) {
        return true;
      }

      if (!this.isGenericInstructorName(mAr)) {
        const pAr = (p.memberNameAr || '').trim().toLowerCase();
        if (pAr && !this.isGenericInstructorName(pAr) && pAr === mAr) return true;
      }

      if (!this.isGenericInstructorName(mEn)) {
        const pEn = (p.memberNameEn || '').trim().toLowerCase();
        if (pEn && !this.isGenericInstructorName(pEn) && pEn === mEn) return true;
      }

      return false;
    });
  }

  selectInstructor(member: PackageMemberOption): void {
    const name = this.isArabic() ? member.nameAr : member.nameEn;
    this.bookingInstructor.set(name);
    this.selectedInstructorId.set(member.id);
    if (member.phone) {
      this.bookingPhone.set(member.phone);
    }
    if (member.email) {
      this.bookingEmail.set(member.email);
    }
    if (member.subAr && !this.bookingActivity()) {
      this.bookingActivity.set(this.isArabic() ? member.subAr : (member.subEn || member.subAr));
    }
    this.isInstructorDropdownOpen.set(false);

    if (this.hasInstructorActivePackage(member)) {
      this.bookingPaymentMode.set('package');
    } else {
      this.bookingPaymentMode.set('cash');
    }
  }

  clearBookingInstructor(): void {
    this.bookingInstructor.set('');
    this.selectedInstructorId.set('');
    this.isInstructorDropdownOpen.set(false);
  }

  setStartTimeToNow(): void {
    const now = new Date();
    let hours = now.getHours();
    const minutes = now.getMinutes();
    const period: 'AM' | 'PM' = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12;
    if (hours === 0) hours = 12;

    this.startHour.set(String(hours).padStart(2, '0'));
    this.startMinute.set(String(minutes).padStart(2, '0'));
    this.startPeriod.set(period);

    if (!this.bookingDate()) {
      this.bookingDate.set(this.todayDate());
    }

    if (!this.endHour()) {
      const endTotalH = now.getHours() + 2;
      let endH = endTotalH % 12;
      if (endH === 0) endH = 12;
      const endPer: 'AM' | 'PM' = (endTotalH % 24) >= 12 ? 'PM' : 'AM';
      this.endHour.set(String(endH).padStart(2, '0'));
      this.endMinute.set(String(minutes).padStart(2, '0'));
      this.endPeriod.set(endPer);
    }
  }

  applyBookingPercentDiscount(percent: number): void {
    const percentInt = Math.round(percent * 100);
    this.appliedCoupon.set({
      code: `${percentInt}%`,
      discountPercent: percentInt,
      discountName: `${percentInt}% ${this.t().discount}`
    });
    this.couponError.set('');
    this.isBookingDiscountSectionOpen.set(false);
  }

  applyCoupon(): void {
    const code = this.couponCode().trim();
    if (!code) {
      this.couponError.set(this.t().pleaseEnterCoupon);
      return;
    }
    this.couponApi.getCouponByCode(code).subscribe({
      next: (coupon) => {
        if (!coupon || !coupon.isActive) {
          this.couponError.set(this.t().invalidCoupon);
          return;
        }
        if (isCouponExpired(coupon)) {
          this.couponError.set(this.t().wsCouponCodeExpired);
          return;
        }
        if (isCouponExhausted(coupon)) {
          this.couponError.set(this.t().wsCouponUsageLimitReached);
          return;
        }
        this.appliedCoupon.set({
          code: coupon.code,
          discountPercent: coupon.value || 10,
          discountName: `${coupon.value || 10}% OFF`
        });
        this.couponError.set('');
        this.isBookingDiscountSectionOpen.set(false);
      },
      error: () => {
        this.couponError.set(this.t().invalidCoupon);
      }
    });
  }

  removeCoupon(): void {
    this.appliedCoupon.set(null);
    this.couponCode.set('');
    this.couponError.set('');
  }

  startEditingBookingRate(): void {
    this.tempBookingRate.set(this.bookingHourlyRate());
    this.isEditingBookingRate.set(true);
  }

  saveBookingRate(): void {
    const rate = Math.max(0, Number(this.tempBookingRate()) || 0);
    this.bookingHourlyRate.set(rate);
    this.isEditingBookingRate.set(false);
    const selectedRoom = this.selectableRooms().find(r => r.id === this.selectedRoomId());
    if (selectedRoom && rate > 0) {
      this.roomPricing.setRoomHourlyRate(selectedRoom.id, selectedRoom.name, rate);
    }
  }

  onRoomSelected(roomId: string): void {
    this.selectedRoomId.set(roomId);
    const room = this.selectableRooms().find(r => r.id === roomId);
    if (room) {
      const resolvedRate = this.roomPricing.getRoomHourlyRate(room) || room.hourlyRate || 0;
      this.bookingHourlyRate.set(resolvedRate);
    }
  }

  isCurrentInstructorBlacklisted = computed(() => {
    const name = this.bookingInstructor().trim();
    const phone = this.bookingPhone().trim();
    const id = this.selectedInstructorId();
    if (!name && !phone && !id) return false;
    return this.workspaceService.isStudentBlacklisted(name, phone, id);
  });

  isBookingFormValid = computed(() => {
    const hasInstructor = !!this.bookingInstructor().trim() && this.isInstructorValid();
    const hasActivity = !!this.bookingActivity().trim() && this.isActivityValid();
    const hasDate = !!this.bookingDate().trim();
    const hasHourlyRate = !isNaN(Number(this.bookingHourlyRate())) && Number(this.bookingHourlyRate()) > 0;
    const hasTimes = !!this.bookingStartTime() && !!this.bookingEndTime();
    const validRange = this.isTimeRangeValid() && this.bookingDurationHours() > 0;
    const notBlacklisted = !this.isCurrentInstructorBlacklisted();
    const noOverlap = !this.hasBookingOverlap() && this.selectedRoomAvail() !== 'busy';
    return hasInstructor && hasActivity && hasDate && hasHourlyRate && hasTimes && validRange && notBlacklisted && noOverlap;
  });

  confirmNewBooking(): void {
    this.bookingFormSubmitted.set(true);
    this.bookingFormErrorMessage.set(null);

    if (!this.shiftService.guardActiveShift(this.t().clsClassroomBooking)) {
      return;
    }
    if (this.isCurrentInstructorBlacklisted()) {
      const msg = this.langService.tf('clspBookingDeniedIsBlacklisted', { bookingInstructor: this.bookingInstructor() });
      this.bookingFormErrorMessage.set(msg);
      this.workspaceService.showToast(msg, 'error');
      return;
    }
    // The room board starts the session right away (the server saves it as started), so a new booking here is for
    // today only. A booking for another day was saved as started and showed the room as occupied now.
    if (!this.editingCardId() && this.bookingDate() > this.todayDate()) {
      const msg = this.t().clsFutureBookingUseReservations;
      this.bookingFormErrorMessage.set(msg);
      this.workspaceService.showToast(msg, 'error');
      return;
    }

    const scrollToField = (elementId: string) => {
      setTimeout(() => {
        const el = document.getElementById(elementId);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
            el.focus();
          }
        }
      }, 50);
    };

    if (!this.bookingInstructor().trim() || !this.isInstructorValid()) {
      const msg = this.t().clsPleaseEnterAValidInstructor;
      this.bookingFormErrorMessage.set(msg);
      this.workspaceService.showToast(msg, 'info');
      scrollToField('bookingInstructorInput');
      return;
    }

    if (!this.bookingActivity().trim() || !this.isActivityValid()) {
      const msg = this.t().clsPleaseEnterAnActivityWorkshop;
      this.bookingFormErrorMessage.set(msg);
      this.workspaceService.showToast(msg, 'info');
      scrollToField('bookingActivityInput');
      return;
    }

    if (this.bookingPhone().trim() && !this.isPhoneValid()) {
      const msg = this.t().clsPleaseEnterAValidPhone;
      this.bookingFormErrorMessage.set(msg);
      this.workspaceService.showToast(msg, 'info');
      scrollToField('bookingPhoneInput');
      return;
    }

    if (this.bookingEmail().trim() && !this.isEmailValid()) {
      const msg = this.t().clsPleaseEnterAValidEmail;
      this.bookingFormErrorMessage.set(msg);
      this.workspaceService.showToast(msg, 'info');
      scrollToField('bookingEmailInput');
      return;
    }

    if (!this.bookingDate().trim()) {
      const msg = this.t().clsPleaseSelectABookingDate;
      this.bookingFormErrorMessage.set(msg);
      this.workspaceService.showToast(msg, 'info');
      scrollToField('bookingDateInput');
      return;
    }

    if (!this.bookingStartTime() || !this.bookingEndTime() || !this.isTimeRangeValid() || this.bookingDurationHours() <= 0) {
      const msg = this.t().clsPleaseSpecifyValidStartAnd;
      this.bookingFormErrorMessage.set(msg);
      this.workspaceService.showToast(msg, 'info');
      scrollToField('bookingTimeSection');
      return;
    }

    if (this.bookingHourlyRate() <= 0) {
      const msg = this.t().clsHourlyRateIsNotConfigured;
      this.bookingFormErrorMessage.set(msg);
      this.workspaceService.showToast(msg, 'error');
      scrollToField('bookingRateSummarySection');
      return;
    }

    if (this.hasBookingOverlap() || this.selectedRoomAvail() === 'busy') {
      const msg = this.t().clsTimeSlotOverlapsWithAnother;
      this.bookingFormErrorMessage.set(msg);
      this.workspaceService.showToast(msg, 'error');
      scrollToField('bookingTimeSection');
      return;
    }

    this.isSavingBooking.set(true);

    const rooms = this.selectableRooms();
    const selectedRoom = rooms.find(r => r.id === this.selectedRoomId()) || (rooms.length > 0 ? rooms[0] : null);
    const duration = this.bookingDurationHours();
    const isOngoing = this.classroomService.isSessionActive(this.bookingStartTime(), this.bookingEndTime(), this.bookingDate());
    const cardStatus = isOngoing ? 'active' : 'scheduled';
    const initialElapsed = isOngoing
      ? this.classroomService.calculateElapsed(this.bookingStartTime(), this.bookingDate())
      : `${duration}h session`;

    const pkg = this.matchedInstructorPackage();
    const isPkg = this.bookingPaymentMode() === 'package' && !!pkg && (pkg.remainingHours || 0) > 0;
    const coveredHours = isPkg ? this.packageCoveredHours() : 0;
    const extraHours = isPkg ? this.packageExtraHours() : 0;
    const paymentModeToSave: 'package' | 'cash' = isPkg ? 'package' : 'cash';
    const rentalAmount = this.bookingRoomRentalTotal();

    // Auto-save/update instructor in the database
    const instructorName = this.bookingInstructor().trim();
    if (instructorName) {
      const existingMember = this.packageService.memberOptions().find(m =>
        (this.selectedInstructorId() && m.id === this.selectedInstructorId()) ||
        (this.bookingPhone().trim() && m.phone === this.bookingPhone().trim()) ||
        (m.nameAr && m.nameAr.toLowerCase() === instructorName.toLowerCase()) ||
        (m.nameEn && m.nameEn.toLowerCase() === instructorName.toLowerCase())
      );
      const memberType = existingMember?.type || 'instructor';

      this.packageService.addOrUpdateMember({
        id: this.selectedInstructorId() || undefined,
        nameAr: instructorName,
        nameEn: instructorName,
        phone: this.bookingPhone().trim(),
        email: this.bookingEmail().trim(),
        subAr: this.bookingActivity().trim() || (memberType === 'student' ? 'طالب' : 'محاضر'),
        subEn: this.bookingActivity().trim() || (memberType === 'student' ? 'Student' : 'Instructor'),
        type: memberType
      });
    }

    const editId = this.editingCardId();
    if (editId) {
      const existing = this.classroomService.getCardById(editId);
      if (existing) {
        this.classroomService.updateCard({
          ...existing,
          roomId: selectedRoom ? selectedRoom.id : existing.roomId,
          instructorId: this.selectedInstructorId() || existing.instructorId || undefined,
          name: selectedRoom ? selectedRoom.name : existing.name,
          activity: this.bookingActivity() || existing.activity,
          instructor: instructorName || existing.instructor,
          phone: this.bookingPhone() || existing.phone,
          email: this.bookingEmail() || existing.email,
          note: this.bookingNotes().trim() || undefined,
          notes: this.bookingNotes().trim() || undefined,
          paymentMode: paymentModeToSave,
          packageName: isPkg && pkg ? (this.isArabic() ? pkg.packageNameAr : pkg.packageNameEn) : undefined,
          packageCoveredHours: coveredHours,
          packageExtraHours: extraHours,
          status: cardStatus,
          startTime: this.bookingStartTime(),
          endTime: this.bookingEndTime(),
          bookingDate: this.bookingDate(),
          elapsed: initialElapsed,
          rental: rentalAmount
        }).subscribe({
          next: () => {
            this.isSavingBooking.set(false);
            this.bookingFormSubmitted.set(false);
            this.bookingFormErrorMessage.set(null);
            this.workspaceService.showToast(this.t().clsRoomBookingUpdatedSuccessfully, 'success');
            this.classroomService.syncWithBackend();
            this.closeBookingModal();
          },
          error: (err) => {
            this.isSavingBooking.set(false);
            const errorMsg = err?.error?.message || err?.message || (this.t().clsFailedToUpdateClassroomBooking);
            this.bookingFormErrorMessage.set(errorMsg);
            this.workspaceService.showToast(errorMsg, 'error');
          }
        });
      }
    } else {
      const newCard: ClassroomCard = {
        id: '',
        roomId: selectedRoom?.id,
        instructorId: this.selectedInstructorId() || undefined,
        name: selectedRoom ? selectedRoom.name : this.t().resUnknownRoom,
        activity: this.bookingActivity().trim(),
        instructor: instructorName || '',
        phone: this.bookingPhone(),
        email: this.bookingEmail(),
        note: this.bookingNotes().trim() || undefined,
        notes: this.bookingNotes().trim() || undefined,
        paymentMode: paymentModeToSave,
        packageName: isPkg && pkg ? (this.isArabic() ? pkg.packageNameAr : pkg.packageNameEn) : undefined,
        packageCoveredHours: coveredHours,
        packageExtraHours: extraHours,
        status: cardStatus,
        image: selectedRoom?.image || '',
        colorTheme: selectedRoom?.colorTheme || 'blue',
        accentColor: selectedRoom?.accentColor || '#2563eb',
        hourlyRate: this.bookingHourlyRate(),
        printingCharges: this.bookingPrintingCharges(),
        startTime: this.bookingStartTime(),
        endTime: this.bookingEndTime(),
        bookingDate: this.bookingDate(),
        durationHours: duration,
        elapsed: initialElapsed,
        rental: rentalAmount,
        catering: 0
      };
      this.classroomService.addBooking(newCard).subscribe({
        next: (created) => {
          this.isSavingBooking.set(false);
          this.bookingFormSubmitted.set(false);
          this.bookingFormErrorMessage.set(null);

          this.workspaceService.showToast(this.t().clsRoomBookingConfirmedAndSaved, 'success');

          // Deduct actual covered hours from package
          if (isPkg && pkg && coveredHours > 0) {
            this.packageService.recordSessionUsage(pkg.id, {
              date: `${this.bookingDate()} ${this.bookingStartTime()}`,
              duration: coveredHours,
              sessionAr: `${this.bookingActivity() || 'حجز قاعة'} - ${selectedRoom ? selectedRoom.name : 'قاعة'}`,
              sessionEn: `${this.bookingActivity() || 'Classroom Session'} - ${selectedRoom ? selectedRoom.name : 'Room'}`,
              roomOrDesk: selectedRoom ? selectedRoom.name : 'Classroom'
            }, created?.id);
          }

          this.classroomService.syncWithBackend();
          this.closeBookingModal();
        },
        error: (err) => {
          this.isSavingBooking.set(false);
          const errorMsg = err?.error?.message || err?.message || (this.t().clsFailedToSaveClassroomBooking);
          this.bookingFormErrorMessage.set(errorMsg);
          this.workspaceService.showToast(errorMsg, 'error');
        }
      });
    }
  }

  deleteCurrentEditingBooking(): void {
    const id = this.editingCardId();
    if (!id) return;
    if (confirm(this.t().locAreYouSureYouWant)) {
      this.classroomService.deleteBooking(id).subscribe({
        next: () => {
          this.closeBookingModal();
          this.workspaceService.showToast(this.t().locBookingDeletedSuccessfully, 'success');
          this.classroomService.syncWithBackend();
        },
        error: () => {
          this.classroomService.deleteReservation(id).subscribe({
            next: () => {
              this.closeBookingModal();
              this.workspaceService.showToast(this.t().locBookingDeletedSuccessfully, 'success');
              this.classroomService.syncWithBackend();
            },
            error: () => {
              this.workspaceService.showToast(this.t().locFailedToDeleteBooking, 'error');
            }
          });
        }
      });
    }
  }

  // Checkout Billing Mode ('package' | 'cash')
  checkoutBillingMode = signal<'package' | 'cash'>('cash');

  // Find matching instructor package for active checkout card
  checkoutMatchedPackage = computed<PackageItem | null>(() => {
    const card = this.activeCheckoutCard();
    if (!card) return null;

    const instructorName = (card.instructor || '').trim().toLowerCase();
    const phone = (card.phone || '').trim().replace(/\D/g, '');
    const email = (card.email || '').trim().toLowerCase();

    const packages = this.packageService.instructorPackages();

    return packages.find(pkg => {
      if (pkg.status !== 'active' && pkg.status !== 'near_expiry') return false;
      if ((pkg.remainingHours || 0) <= 0) return false;

      // 1. Direct ID match
      if (card.instructorId && pkg.memberId && card.instructorId === pkg.memberId) {
        return true;
      }

      // 2. Phone match (min 7 digits)
      const pkgPhone = (pkg.memberPhone || '').replace(/\D/g, '');
      if (phone.length >= 7 && pkgPhone.length >= 7 && (phone === pkgPhone || phone.endsWith(pkgPhone) || pkgPhone.endsWith(phone))) {
        return true;
      }

      // 3. Email match
      if (email.length >= 5 && email.includes('@') && pkg.memberEmail && pkg.memberEmail.toLowerCase() === email) {
        return true;
      }

      // 4. Exact name match (non-generic names only, min 3 chars)
      if (!this.isGenericInstructorName(instructorName)) {
        const ar = (pkg.memberNameAr || '').trim().toLowerCase();
        const en = (pkg.memberNameEn || '').trim().toLowerCase();
        if (ar && !this.isGenericInstructorName(ar) && ar === instructorName) return true;
        if (en && !this.isGenericInstructorName(en) && en === instructorName) return true;
      }

      return false;
    }) || null;
  });

  hasPackageAvailableForCheckout = computed(() => {
    const card = this.activeCheckoutCard();
    if (!card) return false;
    const matchedPkg = this.checkoutMatchedPackage();
    return !!matchedPkg && (matchedPkg.remainingHours || 0) > 0;
  });

  toggleCheckoutBillingMode(): void {
    if (!this.hasPackageAvailableForCheckout()) {
      this.checkoutBillingMode.set('cash');
      return;
    }
    const current = this.checkoutBillingMode();
    this.checkoutBillingMode.set(current === 'package' ? 'cash' : 'package');
  }

  isCheckoutPackage = computed(() => {
    const card = this.activeCheckoutCard();
    if (!card) return false;
    if (this.checkoutBillingMode() !== 'package') return false;

    // Has a valid active package with remaining hours
    const matchedPkg = this.checkoutMatchedPackage();
    const hasValidPkg = !!matchedPkg && (matchedPkg.remainingHours || 0) > 0;

    // OR was booked and package hours were already deducted at booking time
    const hadBookedPkg = (card.packageCoveredHours || 0) > 0 || (card.paymentMode === 'package' && !!card.packageName);

    return hasValidPkg || hadBookedPkg || this.checkoutAlreadyDeductedHours() > 0;
  });

  /** Package hours already deducted for this booking (at booking time), read from the usage history. */
  checkoutAlreadyDeductedHours = signal(0);

  checkoutPackageCoveredHours = computed(() => {
    if (!this.isCheckoutPackage()) return 0;
    const pkg = this.checkoutMatchedPackage();
    const dur = this.checkoutDurationHours();
    const card = this.activeCheckoutCard();
    const already = this.checkoutAlreadyDeductedHours();

    const remaining = pkg ? (pkg.remainingHours || 0) : (already > 0 ? 0 : (card?.packageCoveredHours || 0));
    return Math.min(dur, Math.max(0, already + remaining));
  });

  checkoutPackageExtraHours = computed(() => {
    if (!this.isCheckoutPackage()) return 0;
    const dur = this.checkoutDurationHours();
    const covered = this.checkoutPackageCoveredHours();
    return Math.max(0, dur - covered);
  });

  checkoutRoomRentalTotal = computed(() => {
    const dur = this.checkoutDurationHours();
    const rate = this.checkoutRoomRate();

    if (this.isCheckoutPackage()) {
      const extra = this.checkoutPackageExtraHours();
      return +(extra * rate).toFixed(2);
    }

    return +(rate * dur).toFixed(2);
  });

  checkoutSubtotal = computed(() => {
    return this.checkoutRoomRentalTotal() + this.checkoutCateringAmount() + this.checkoutPrintingAmount();
  });

  checkoutFinalAmount = computed(() => {
    return Math.max(0, this.checkoutSubtotal() - this.checkoutManualAdjustment() - this.checkoutLoyaltyDiscount());
  });

  checkoutChangeDue = computed(() => {
    const received = this.checkoutAmountReceived();
    if (received === null || received === undefined || isNaN(received)) return 0;
    const change = received - this.checkoutFinalAmount();
    return change >= 0 ? change : 0;
  });

  isCheckoutPaymentValid = computed(() => {
    const finalAmt = this.checkoutFinalAmount();
    if (finalAmt <= 0) return true;
    const received = this.checkoutAmountReceived();
    if (received === null || received === undefined || isNaN(received)) return false;
    return received >= finalAmt;
  });

  classroomCheckoutData = computed<CheckoutData | null>(() => {
    const card = this.activeCheckoutCard();
    if (!card) return null;
    const isPkg = this.isCheckoutPackage();

    return {
      type: 'classroom',
      title: this.t().classroomCheckout,
      subtitle: `${this.t().finalizingSessionFor} ${card.name} - ${card.instructor}`,
      session: {
        activity: card.activity || card.name,
        status: card.status || 'completed',
        startTime: card.startTime || '10:00 AM',
        endTime: card.endTime || '12:00 PM',
        duration: `${this.checkoutDurationHours()}h 00m`
      },
      financialBreakdown: {
        items: [
          {
            icon: 'clock',
            title: this.t().roomRental,
            subtitle: isPkg
              ? (this.checkoutPackageCoveredHours() > 0
                  ? `${this.checkoutPackageCoveredHours()} ${this.t().hrs} ${this.t().deductedFromPackage}${this.checkoutPackageExtraHours() > 0 ? ` + ${this.checkoutPackageExtraHours()} ${this.t().hrs} (${this.checkoutRoomRate()} ${this.t().currency})` : ''}`
                  : this.t().deductedFromPackage)
              : `${this.checkoutRoomRate()} ${this.t().currency}/${this.t().hrs} × ${this.checkoutDurationHours()} ${this.t().hrs}`,
            amount: this.checkoutRoomRentalTotal(),
            canEdit: !isPkg
          },
          {
            icon: 'canteen',
            title: this.t().canteenAndDrinks,
            subtitle: this.t().cateringSubtitle,
            amount: this.checkoutCateringAmount(),
            isCatering: true,
            canAdd: true,
            buttonLabel: this.t().addCateringLabel
          },
          {
            icon: 'printing',
            title: this.t().printingAndPhotocopy,
            subtitle: this.t().handouts,
            amount: this.checkoutPrintingAmount(),
            isPrinting: true,
            canEdit: true
          }
        ],
        subtotal: this.checkoutSubtotal(),
        discountPercent: this.checkoutLoyaltyDiscount() > 0 ? Math.round((this.checkoutLoyaltyDiscount() / (this.checkoutSubtotal() || 1)) * 100) : 0,
        loyaltyDiscount: this.checkoutLoyaltyDiscount(),
        manualAdjustment: this.checkoutManualAdjustment(),
        finalTotal: this.checkoutFinalAmount()
      },
      payment: {
        selectedMethod: this.checkoutPaymentMethod(),
        amountReceived: this.checkoutAmountReceived(),
        changeDue: this.checkoutChangeDue(),
        buttonText: this.t().btnProcessCheckout
      }
    };
  });

  openCheckoutModal(card: ClassroomCard): void {
    if (!this.shiftService.guardActiveShift(this.t().clsClassroomCheckout)) {
      return;
    }
    if (card.status === 'completed' || this.classroomService.isCardCompleted(card.id)) {
      this.workspaceService.showToast(
        this.t().clsThisBookingHasAlreadyBeen,
        'info'
      );
      return;
    }
    this.activeCheckoutCard.set(card);
    this.classroomService.setActiveCheckoutCard(card);

    let agreedHours = card.durationHours || 2;
    if (card.startTime && card.endTime) {
      const startMins = this.classroomService.parseTimeToMinutes(card.startTime);
      const endMins = this.classroomService.parseTimeToMinutes(card.endTime);
      const diff = endMins - startMins;
      if (diff > 0) {
        agreedHours = Math.max(1, Math.round(diff / 60));
      }
    }

    const overtimeInfo = this.classroomService.calculateOvertimeAndAlerts(card, this.isArabic());
    this.checkoutOverdueMinutes.set(overtimeInfo.overdueMinutes);
    this.checkoutExtraHours.set(overtimeInfo.extraHours);
    this.checkoutOvertimeStatus.set(overtimeInfo.overtimeStatus);
    this.checkoutOvertimeAlertMessage.set(overtimeInfo.alertMessage);

    const totalBilledHours = agreedHours + overtimeInfo.extraHours;
    const matchedRoom = this.selectableRooms().find(r => r.id === card.roomId || r.name.toLowerCase() === card.name.toLowerCase());
    const fallbackRate = matchedRoom?.hourlyRate || 0;
    const hourlyRate = card.hourlyRate || (card.rental && agreedHours ? Math.round(card.rental / agreedHours) : fallbackRate);
    const catering = card.catering || 0;
    const printing = card.printingCharges !== undefined ? card.printingCharges : 0;

    this.checkoutRoomRate.set(hourlyRate);
    this.checkoutDurationHours.set(totalBilledHours);
    this.checkoutCateringAmount.set(catering);
    this.checkoutPrintingAmount.set(printing);
    this.checkoutManualAdjustment.set(0);
    this.checkoutLoyaltyDiscount.set(0);
    this.checkoutAmountReceived.set(0);

    // Auto-detect if instructor has an active package with remaining hours or card booked with package hours
    const matchedPkg = this.checkoutMatchedPackage();
    const hasValidPkg = !!matchedPkg && (matchedPkg.remainingHours || 0) > 0;
    const hadBookedPkg = (card.packageCoveredHours || 0) > 0 || (card.paymentMode === 'package' && !!card.packageName);

    const hasPackage = hasValidPkg || hadBookedPkg;
    this.checkoutBillingMode.set(hasPackage ? 'package' : 'cash');

    // Hours deducted when the booking was made count towards this checkout (no second deduction).
    this.checkoutAlreadyDeductedHours.set(0);
    this.packageService.hoursDeductedFor(card.id, card.instructorId, 'instructor').subscribe(hours => {
      if (this.activeCheckoutCard()?.id !== card.id) return;
      this.checkoutAlreadyDeductedHours.set(hours);
      if (hours > 0) this.checkoutBillingMode.set('package');
    });

    this.isCheckoutModalOpen.set(true);
    document.body.style.overflow = 'hidden';
  }

  /** set when the checkout was opened from the reservations page: return there when it closes */
  private returnAfterCheckout = false;

  closeCheckoutModal(): void {
    this.isCheckoutModalOpen.set(false);
    this.activeCheckoutCard.set(null);
    this.classroomService.setActiveCheckoutCard(null);
    document.body.style.overflow = '';
    if (this.returnAfterCheckout) {
      this.returnAfterCheckout = false;
      setTimeout(() => this.router.navigate(['/classroom/reservation']), 600);
    }
  }

  onAddCatering(card: ClassroomCard): void {
    this.cateringTargetRoom.set({
      id: card.id,
      name: card.name,
      instructor: card.instructor,
      currentCatering: card.catering || 0,
      items: card.cateringItems || []
    });
    this.isCateringPosModalOpen.set(true);
  }

  onAddToRoomSession(event: { roomId: string; items: any[]; total: number }): void {
    const formattedItems = (event.items || []).map(i => {
      const prodId = i.productId || i.product?.id || i.id;
      const unitPrice = Number(i.unitPrice ?? i.price ?? i.product?.sellingPrice ?? i.product?.piecePrice ?? 0);
      const qty = Number(i.quantity || 1);
      const totalPrice = Number(i.totalPrice ?? i.total ?? (unitPrice * qty));
      return {
        id: i.id || prodId || `${Date.now()}_${Math.random()}`,
        productId: prodId,
        product: i.product,
        name: i.product?.name || i.name || 'منتج كاترنج',
        nameAr: i.product?.nameAr || i.nameAr || i.product?.name || i.name,
        unitPrice: unitPrice,
        price: unitPrice,
        quantity: qty,
        totalPrice: totalPrice,
        total: totalPrice,
        time: this.t().now
      };
    });

    if (event.roomId) {
      this.classroomService.addCatering(event.roomId, event.total, formattedItems);
    }
    if (this.isCheckoutModalOpen()) {
      this.checkoutCateringAmount.update(amt => +(amt + event.total).toFixed(2));
      this.activeCheckoutCard.update(c => c ? {
        ...c,
        catering: +((c.catering || 0) + event.total).toFixed(2),
        cateringItems: [...(c.cateringItems || []), ...formattedItems]
      } : c);
    }
    this.isCateringPosModalOpen.set(false);
  }

  selectPaymentMethod(method: PaymentMethod): void {
    this.checkoutPaymentMethod.set(method);
    if (method !== 'cash') {
      this.checkoutAmountReceived.set(this.checkoutFinalAmount());
    }
  }

  applyPercentDiscount(percent: number): void {
    const discountVal = Number((this.checkoutSubtotal() * percent).toFixed(2));
    this.checkoutLoyaltyDiscount.set(discountVal);
    this.isDiscountSectionOpen.set(false);
  }

  applyCustomDiscount(): void {
    const discountVal = Number(this.customDiscountInput()) || 0;
    this.checkoutManualAdjustment.set(discountVal);
    this.customDiscountInput.set(null);
    this.isDiscountSectionOpen.set(false);
  }

  /** True while a room checkout request is on its way to the server. */
  isCheckingOut = signal(false);

  confirmProcessCheckout(): void {
    if (!this.isCheckoutPaymentValid() || this.isCheckingOut()) return;

    const currentCard = this.activeCheckoutCard();
    if (currentCard) {
      const finalAmt = this.checkoutFinalAmount();
      const isPkg = this.isCheckoutPackage();
      const coveredHours = this.checkoutPackageCoveredHours();
      const matchedPkg = this.checkoutMatchedPackage();

      // 1. Package hours still to deduct (hours deducted at booking time are not taken again).
      //    Deducted only after the server accepted the checkout (see below).
      const hoursToDeduct = Math.max(0, coveredHours - this.checkoutAlreadyDeductedHours());
      const deductPackageHours = () => {
        if (!isPkg || hoursToDeduct <= 0 || !matchedPkg) return;
        this.packageService.recordSessionUsage(matchedPkg.id, {
          duration: hoursToDeduct,
          date: this.classroomService.getTodayDateISO(),
          sessionAr: `جلسة قاعة ${currentCard.name} (${currentCard.activity || 'ورشة عمل'})`,
          sessionEn: `Classroom session: ${currentCard.name} (${currentCard.activity || 'Workshop'})`,
          roomOrDesk: currentCard.name
        }, currentCard.id);
      };

      // Capture all checkout parameters before closing modal
      const received = this.checkoutAmountReceived() ?? finalAmt;
      const rate = this.checkoutRoomRate();
      const dur = this.checkoutDurationHours();
      const cateringAmt = this.checkoutCateringAmount();
      const printingAmt = this.checkoutPrintingAmount();
      const manualAdj = this.checkoutManualAdjustment();
      const loyaltyDisc = this.checkoutLoyaltyDiscount();
      const totalDisc = manualAdj + loyaltyDisc;
      const roomRental = this.checkoutRoomRentalTotal();
      const paymentMethod = isPkg && finalAmt === 0 ? 'package' : this.checkoutPaymentMethod();
      const change = this.checkoutChangeDue();

      // 2. Checkout room (records shift transaction and updates backend), one request at a time
      runOnce(this.isCheckingOut, () => this.classroomService.checkoutRoom(currentCard.id, {
        cardId: currentCard.id,
        roomRate: rate,
        durationHours: dur,
        cateringAmount: cateringAmt,
        printingAmount: printingAmt,
        manualAdjustment: manualAdj,
        loyaltyDiscount: loyaltyDisc,
        paymentMethod: paymentMethod,
        amountReceived: received,
        finalAmount: finalAmt,
        changeDue: change
      })).subscribe({
        next: () => {
          deductPackageHours();
          this.workspaceService.showToast(this.t().clsClassroomCheckedOutSuccessfully, 'success');
          // Redeem coupon in backend if applied
          if (this.appliedCoupon()?.code) {
            this.couponApi.redeemCoupon(this.appliedCoupon()!.code, {
              classroomId: currentCard.id
            }).subscribe({
              error: (err) => this.workspaceService.showToast(
                this.langService.tf('clsCouponNotRecorded', { error: extractApiErrorMessage(err, this.t().serverErrorFallback) }),
                'error'
              )
            });
          }

          // Calculate session actual duration & comparison
          const checkIn = currentCard.startTime || '10:00 AM';
          const now12h = this.classroomService.convertMinutesTo12h(new Date().getHours() * 60 + new Date().getMinutes());
          // the real checkout time; the booking's planned end made "actual duration" always equal the booked
          // duration (QA: checked out after 8 minutes, the invoice said 2 hours). The charged duration stays as booked.
          const checkOut = now12h;
          const durationDetails = this.classroomService.calculateSessionDurationDetails(
            checkIn,
            checkOut,
            dur
          );

          // Get itemized catering breakdown
          const itemizedCatering = this.classroomService.getItemizedCateringList(
            currentCard,
            this.cateringProducts(),
            cateringAmt,
            this.isArabic()
          );

          const cateringLineItems = itemizedCatering.map(it => ({
            description: it.name,
            quantity: it.quantity,
            unitPrice: it.unitPrice,
            totalPrice: it.totalPrice,
            type: 'catering' as const
          }));

          // Build invoice data for popup & printing
          const invoice: InvoiceData = {
            invoiceNumber: this.invoiceService.generateInvoiceNumber('INV-CLS'),
            issueDate: new Date().toLocaleDateString(this.isArabic() ? 'ar-EG' : 'en-US', {
              year: 'numeric',
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit'
            }),
            clientType: 'Instructor',
            clientName: currentCard.instructor || (currentCard as any).instructorName || (this.t().clsInstructor2),
            clientIdentifier: (currentCard as any).instructorPhoneNumber || currentCard.phone || '',
            roomOrDesk: currentCard.name,
            activity: currentCard.activity,
            checkInTime: checkIn,
            checkOutTime: checkOut,
            durationFormatted: durationDetails.billedDurationFormatted,
            actualDurationFormatted: durationDetails.actualDurationFormatted,
            actualMinutesSpent: durationDetails.actualMinutes,
            billedDurationFormatted: durationDetails.billedDurationFormatted,
            durationDifferenceText: durationDetails.differenceText,
            cateringItemsBreakdown: itemizedCatering,
            lineItems: [
              {
                description: `${this.t().roomRentalCost} - ${currentCard.name}`,
                quantity: dur,
                unitPrice: rate,
                totalPrice: roomRental,
                type: 'room'
              },
              ...cateringLineItems,
              ...(printingAmt > 0
                ? [
                    {
                      description: this.t().clsPrintingServices,
                      quantity: 1,
                      unitPrice: printingAmt,
                      totalPrice: printingAmt,
                      type: 'printing' as const
                    }
                  ]
                : [])
            ],
            subtotal: roomRental + cateringAmt + printingAmt,
            discountAmount: totalDisc,
            cateringAmount: cateringAmt,
            printingAmount: printingAmt,
            taxAmount: 0,
            finalTotal: finalAmt,
            amountReceived: received,
            changeDue: change,
            paymentMethod: paymentMethod,
            cashierName: this.shiftService.currentShift()?.staffName || this.authService.getUser()?.name || (this.t().clsShiftCashier)
          };

          this.completedInvoice.set(invoice);
        },
        error: (err) => {
          console.error('Failed to checkout room:', err);
          this.workspaceService.showToast(this.t().clsFailedToCheckoutRoomIn, 'error');
        }
      });
    }
    this.closeCheckoutModal();
  }

  // ============================================================
  // SUB-MODAL 1: CATERING
  // ============================================================
  openCateringModal(): void {
    const card = this.activeCheckoutCard();
    this.cateringTargetRoom.set({
      id: card?.id || '',
      name: card?.name || 'القاعة',
      instructor: card?.instructor,
      currentCatering: this.checkoutCateringAmount(),
      items: card?.cateringItems || []
    });
    this.isCateringPosModalOpen.set(true);
  }

  closeCateringModal(): void {
    this.isCateringPosModalOpen.set(false);
  }

  incrementProduct(productId: string): void {
    this.cateringProducts.update(products =>
      products.map(p => (p.id === productId ? { ...p, count: p.count + 1 } : p))
    );
    this.syncCateringTotalFromProducts();
  }

  decrementProduct(productId: string): void {
    this.cateringProducts.update(products =>
      products.map(p => (p.id === productId && p.count > 0 ? { ...p, count: p.count - 1 } : p))
    );
    this.syncCateringTotalFromProducts();
  }

  syncCateringTotalFromProducts(): void {
    const productsSum = this.cateringProducts().reduce((sum, p) => sum + p.price * p.count, 0);
    this.checkoutCateringAmount.set(productsSum);
  }

  saveCustomCateringAmount(): void {
    const amount = Number(this.customCateringInput()) || 0;
    this.checkoutCateringAmount.set(amount);
    this.closeCateringModal();
  }

  // ============================================================
  // SUB-MODAL 2: PRINTING
  // ============================================================
  openPrintingModal(): void {
    this.customPrintingInput.set(null);
    this.isPrintingModalOpen.set(true);
  }

  closePrintingModal(): void {
    this.isPrintingModalOpen.set(false);
  }

  calcAndApplyPrintingPages(): void {
    const total = (Number(this.printingNumPages()) || 0) * (Number(this.printingPagePrice()) || 0);
    this.checkoutPrintingAmount.set(Number(total.toFixed(2)));
    this.closePrintingModal();
  }

  saveCustomPrintingAmount(): void {
    const amount = Number(this.customPrintingInput()) || 0;
    this.checkoutPrintingAmount.set(amount);
    this.closePrintingModal();
  }

  // ============================================================
  // SUB-MODAL 3: RATE & DURATION
  // ============================================================
  openRateModal(): void {
    this.customRateInput.set(this.checkoutRoomRate());
    this.customDurationInput.set(this.checkoutDurationHours());
    this.isRateModalOpen.set(true);
  }

  closeRateModal(): void {
    this.isRateModalOpen.set(false);
  }

  saveRateAndDuration(): void {
    this.checkoutRoomRate.set(Math.max(0, Number(this.customRateInput()) || 0));
    this.checkoutDurationHours.set(Math.max(1, Number(this.customDurationInput()) || 1));
    this.closeRateModal();
  }

  adjustCustomRate(delta: number): void {
    this.customRateInput.update(r => Math.max(0, r + delta));
  }

  adjustCustomDuration(delta: number): void {
    this.customDurationInput.update(d => Math.max(1, d + delta));
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.isCateringModalOpen()) {
      this.closeCateringModal();
      return;
    }
    if (this.isPrintingModalOpen()) {
      this.closePrintingModal();
      return;
    }
    if (this.isRateModalOpen()) {
      this.closeRateModal();
      return;
    }
    if (this.isBookingModalOpen()) this.closeBookingModal();
    if (this.isCheckoutModalOpen()) this.closeCheckoutModal();
  }
}
