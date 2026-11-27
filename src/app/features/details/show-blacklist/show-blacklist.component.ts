import { Component, inject, signal, computed, ChangeDetectorRef, OnInit, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { LanguageService } from '../../../core/services/language.service';
import { WorkspaceService } from '../../../core/services/workspace.service';
import { PageHeaderComponent } from '../../../shared/components/page-header/page-header.component';
import { SearchBoxComponent } from '../../../shared/components/search-box/search-box.component';
import { PrimaryButtonComponent } from '../../../shared/components/primary-button/primary-button.component';
import { MetricCardComponent } from '../../../shared/components/metric-card/metric-card.component';
import { PaginationComponent } from '../../../shared/components/pagination/pagination.component';
import { ModalComponent } from '../../../shared/components/modal/modal.component';
import { CustomSelectComponent, SelectOption } from '../../../shared/components/custom-select/custom-select.component';

import { DetailsService } from '../../../core/services/details.service';
import { StudentApiService, BackendStudentDto } from '../../../core/services/api/student-api.service';
import { BlacklistRecord } from '../../../core/models/details.model';
import { extractApiErrorMessage } from '../../../core/utils/api-error.util';
import { NotificationService } from '../../../core/services/notification.service';
import { EmptyStateComponent } from '../../../shared/components/empty-state/empty-state.component';
import { StatusBadgeComponent } from '../../../shared/components/status-badge/status-badge.component';
export type { BlacklistRecord };

interface UnifiedMemberOption {
  id: string;
  name: string;
  phone: string;
  faculty: string;
  type: 'student' | 'instructor';
  typeAr: string;
  avatarInitial: string;
}

@Component({
  selector: 'app-show-blacklist',
  standalone: true,
  imports: [StatusBadgeComponent, EmptyStateComponent, 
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
  templateUrl: './show-blacklist.component.html',
  styleUrl: './show-blacklist.component.css'
})
export class ShowBlacklistComponent implements OnInit {
  private langService = inject(LanguageService);
  private detailsService = inject(DetailsService);
  protected workspaceService = inject(WorkspaceService);
  private studentApi = inject(StudentApiService);
  private cdr = inject(ChangeDetectorRef);
  private notificationService = inject(NotificationService);

  /** All registered students (loaded when the add modal opens); before that, only checked-in ones were searchable. */
  private registeredStudents = signal<BackendStudentDto[]>([]);

  t = this.langService.t;
  isArabic = this.langService.isArabic;

  // Master State
  blacklist = signal<BlacklistRecord[]>([]);

  // Searchable Member Auto-Suggest Dropdown State
  memberSearchQuery = signal<string>('');
  isSuggestionsOpen = signal<boolean>(false);
  selectedStudentId = signal<string>('');

  // Unified List of Students & Instructors
  allRegisteredMembers = computed<UnifiedMemberOption[]>(() => {
    const toOption = (id: string, name: string, phone: string, faculty: string, type: 'student' | 'instructor' = 'student'): UnifiedMemberOption => ({
      id,
      name,
      phone,
      faculty,
      type,
      typeAr: type === 'instructor' ? this.t().blInstructorTag : this.t().wsStudent,
      avatarInitial: name.trim().charAt(0) || 'S'
    });
    const list = this.registeredStudents().map(s =>
      toOption(s.id, s.name || '', s.phoneNumber || s.phone || '', s.college || s.university || ''));
    // Checked-in students (their id there is the session's) only when they are not in the registered list
    const known = new Set(list.map(m => m.phone).filter(Boolean));
    for (const s of this.workspaceService.activeStudents() as any[]) {
      const phone = s.phone || '';
      if (phone && known.has(phone)) continue;
      list.push(toOption(s.studentId || s.id, s.name || '', phone, s.faculty || s.college || ''));
    }
    // Instructors too (QA: they could not be found here, so they could not be blocked). The booking screens
    // check the blacklist by name and phone, so a record without a student id blocks the instructor there.
    for (const ins of this.detailsService.instructors()) {
      const phone = ins.phone && ins.phone !== '-' ? ins.phone : '';
      if (phone && known.has(phone)) continue;
      list.push(toOption(ins.id, ins.name || '', phone, ins.specialty && ins.specialty !== '-' ? ins.specialty : '', 'instructor'));
    }
    return list;
  });

  filteredRegisteredMembers = computed(() => {
    const q = this.memberSearchQuery().toLowerCase().trim();
    const all = this.allRegisteredMembers();
    if (!q) return all.slice(0, 10);

    return all.filter(m =>
      m.name.toLowerCase().includes(q) ||
      m.phone.includes(q) ||
      m.faculty.toLowerCase().includes(q)
    );
  });

  // Search & Pagination State
  searchQuery = signal<string>('');
  currentPage = signal<number>(1);
  pageSize = signal<number>(5);

  // Add Block Modal State
  isBlockModalOpen = signal<boolean>(false);

  // Modal Form Controls
  formName = signal<string>('');
  formPhone = signal<string>('');
  formFaculty = signal<string>('');
  formReason = signal<string>('');
  formSeverity = signal<'temporary' | 'permanent'>('temporary');
  formNotes = signal<string>('');
  formError = signal<string | null>(null);

  severityOptions = computed<SelectOption[]>(() => [
    { label: this.t().tempBlock30Days, value: 'temporary' },
    { label: this.t().permBlockFinal, value: 'permanent' }
  ]);

  // Unblock Confirmation Dialog State
  isUnblockModalOpen = signal<boolean>(false);
  recordToUnblock = signal<BlacklistRecord | null>(null);

  // Details Modal State
  isDetailsModalOpen = signal<boolean>(false);
  recordDetails = signal<BlacklistRecord | null>(null);

  ngOnInit(): void {
    this.loadBlacklist();
    if (!this.detailsService.instructors().length) this.detailsService.loadInstructors();
  }

  @HostListener('document:click')
  onDocumentClick(): void {
    this.isSuggestionsOpen.set(false);
  }

  openMemberSuggestions(): void {
    this.isSuggestionsOpen.set(true);
  }

  onMemberSearchChange(query: string): void {
    this.memberSearchQuery.set(query);
    this.isSuggestionsOpen.set(true);
  }

  selectMember(member: UnifiedMemberOption): void {
    this.selectedStudentId.set(member.id);
    this.formName.set(member.name);
    this.formPhone.set(member.phone);
    this.formFaculty.set(member.faculty);
    this.memberSearchQuery.set(member.name);
    this.isSuggestionsOpen.set(false);
  }

  loadBlacklist(): void {
    // every record is kept, the lifted ones too (they show as resolved), so no merging by phone or name
    this.detailsService.getBlacklist().subscribe({
      next: (list) => this.blacklist.set(list || []),
      error: () => {
        this.blacklist.set([]);
      }
    });
  }


  // Filtered List Computation
  filteredBlacklist = computed(() => {
    const q = this.searchQuery().toLowerCase().trim();
    const list = this.blacklist();
    if (!q) return list;

    return list.filter(r => {
      const nameMatch = r.name.toLowerCase().includes(q) || (r.nameEn && r.nameEn.toLowerCase().includes(q));
      const phoneMatch = r.phone.includes(q);
      const facultyMatch = (r.faculty && r.faculty.toLowerCase().includes(q)) || (r.facultyEn && r.facultyEn.toLowerCase().includes(q));
      const reasonMatch = r.reason.toLowerCase().includes(q) || (r.reasonEn && r.reasonEn.toLowerCase().includes(q));
      return nameMatch || phoneMatch || facultyMatch || reasonMatch;
    });
  });

  // KPI Computations
  totalBlockedCount = computed(() =>
    this.blacklist().filter(r => r.status === 'blocked').length
  );

  // QA: this card is titled "temporary blocks" but counted the blocks of this month
  temporaryBlockedCount = computed(() =>
    this.blacklist().filter(r => r.status === 'blocked' && r.severity === 'temporary').length
  );

  resolvedCount = computed(() =>
    this.blacklist().filter(r => r.status === 'resolved').length
  );

  // Pagination Computations
  totalPages = computed(() => Math.ceil(this.filteredBlacklist().length / this.pageSize()) || 1);

  paginatedBlacklist = computed(() => {
    const start = (this.currentPage() - 1) * this.pageSize();
    return this.filteredBlacklist().slice(start, start + this.pageSize());
  });

  startIndex = computed(() => (this.filteredBlacklist().length === 0 ? 0 : (this.currentPage() - 1) * this.pageSize() + 1));
  endIndex = computed(() => Math.min(this.currentPage() * this.pageSize(), this.filteredBlacklist().length));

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

  // Add Block Modal Handlers
  openBlockModal(): void {
    this.studentApi.getStudents().subscribe({
      next: (students) => this.registeredStudents.set(students || []),
      error: () => { /* best effort: a failure here is ignored on purpose */ } // keep the checked-in students as the fallback list
    });
    this.selectedStudentId.set('');
    this.memberSearchQuery.set('');
    this.isSuggestionsOpen.set(false);
    this.formName.set('');
    this.formPhone.set('');
    this.formFaculty.set('');
    this.formReason.set('');
    this.formSeverity.set('temporary');
    this.formNotes.set('');
    this.formError.set(null);
    this.isBlockModalOpen.set(true);
  }

  closeBlockModal(): void {
    this.isBlockModalOpen.set(false);
  }

  saveBlock(): void {
    const name = this.formName().trim();
    const phone = this.formPhone().trim();
    const faculty = this.formFaculty().trim();
    const reason = this.formReason().trim();
    const severity = this.formSeverity();
    const notes = this.formNotes().trim();

    if (!name) {
      this.formError.set(this.t().memberNameRequired);
      return;
    }

    if (!phone) {
      this.formError.set(this.t().phoneNumberRequired);
      return;
    }

    if (!reason) {
      this.formError.set(this.t().blockReasonRequired);
      return;
    }

    // Check if student is ALREADY in active blacklist
    const normName = name.toLowerCase();
    const isAlreadyBlocked = this.blacklist().some(r =>
      r.status !== 'resolved' && (
        (phone && r.phone && r.phone.trim() === phone) ||
        (name && r.name && r.name.trim().toLowerCase() === normName)
      )
    );

    if (isAlreadyBlocked) {
      this.formError.set(this.t().detThisStudentIsAlreadyIn);
      return;
    }

    // the record is linked to the student or the instructor that was picked, so the server knows who is blocked
    const picked = this.allRegisteredMembers().find(m => m.id === this.selectedStudentId());
    const studentId = picked?.type === 'instructor' ? undefined : (this.selectedStudentId() || undefined);
    const instructorId = picked?.type === 'instructor' ? picked.id : undefined;

    this.detailsService.addBlacklist({
      name,
      nameEn: name,
      phone,
      faculty,
      facultyEn: faculty,
      reason,
      reasonEn: reason,
      severity,
      notes,
      studentId,
      instructorId
    }).subscribe({
      next: (created) => {
        this.blacklist.set([created, ...this.blacklist().filter(r => r.id !== created.id)]);

        // Update the workspace state for a registered student (the record is already saved — no second POST)
        const matched = (this.allRegisteredMembers() as any[]).find((s: any) => s.id === studentId || s.phone === phone);
        if (matched && matched.type === 'student') {
          this.workspaceService.blockStudent({ id: matched.id, studentId: matched.id, name: matched.name, phone: matched.phone } as any, reason, created.id);
        }

        this.closeBlockModal();
      },
      // keep the form open and show the server's reason (409 BLACKLIST_ALREADY_ACTIVE: already blocked)
      error: (err) => {
        this.formError.set(extractApiErrorMessage(err, this.t().detThisStudentIsAlreadyIn));
      }
    });
  }

  // Unblock Dialog Handlers
  openUnblockModal(record: BlacklistRecord): void {
    this.recordToUnblock.set(record);
    this.isUnblockModalOpen.set(true);
  }

  closeUnblockModal(): void {
    this.isUnblockModalOpen.set(false);
    this.recordToUnblock.set(null);
  }

  confirmUnblock(): void {
    const target = this.recordToUnblock();
    if (target) {
      // PUT /resolve lifts the block and keeps the record, so it moves to the resolved cases
      this.detailsService.resolveBlacklist(target.id).subscribe({
        next: (resolved) => {
          this.blacklist.set(this.blacklist().map(r => (r.id === target.id ? resolved : r)));
          // the block is already lifted on the server; only update the workspace screen
          this.workspaceService.unblockStudent(target.id, true);
          this.closeUnblockModal();
        },
        error: (err) => {
          this.notificationService.error(extractApiErrorMessage(err, this.t().connectionErrorFallback));
          this.closeUnblockModal();
        }
      });
    }
  }

  // Details Modal Handlers
  openDetailsModal(record: BlacklistRecord): void {
    this.recordDetails.set(record);
    this.isDetailsModalOpen.set(true);
  }

  closeDetailsModal(): void {
    this.isDetailsModalOpen.set(false);
    this.recordDetails.set(null);
  }
}
