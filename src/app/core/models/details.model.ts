/**
 * Members & Info (Details) Domain Models and DTOs
 * Layer 1 of Clean Architecture for Details Module.
 * Defines both Backend DTOs and Frontend Presentation Models.
 */

import { FacultyDto } from './faculty.model';
import { InstructorDto } from './instructor.model';
import { BlacklistDto } from './blacklist.model';
import { DiscountDto } from './discount.model';

export type {
  FacultyDto,
  InstructorDto,
  BlacklistDto,
  DiscountDto
};

// ==========================================
// 1. College (Faculty) Domain Models & DTOs
// ==========================================

export interface College {
  id: string;
  name: string;
  nameEn?: string;
  university: string;
  universityEn?: string;
  studentsCount: number;
  campus: string;
  campusEn?: string;
  notes?: string;
  createdAt: string;
}

export type CreateCollegeDto = Omit<College, 'id' | 'createdAt'>;
export type UpdateCollegeDto = Partial<CreateCollegeDto>;

// ==========================================
// 2. Instructor Domain Models & DTOs
// ==========================================

export interface Instructor {
  id: string;
  name: string;
  nameEn?: string;
  phone: string;
  email: string;
  specialty: string;
  specialtyEn?: string;
  organization?: string;
  organizationEn?: string;
  affiliation: string;
  affiliationEn?: string;
  totalSessions: number;
  status: 'active' | 'inactive';
  bio?: string;
  createdAt: string;
  /** blocked in the blacklist right now (from the server) */
  isBlocked?: boolean;
  blockReason?: string;
}

// totalSessions is computed from bookings, never entered by hand.
export type CreateInstructorDto = Omit<Instructor, 'id' | 'createdAt' | 'totalSessions'>;
export type UpdateInstructorDto = Partial<CreateInstructorDto>;

// ==========================================
// 3. Blacklist Domain Models & DTOs
// ==========================================

export interface BlacklistRecord {
  id: string;
  name: string;
  nameEn?: string;
  phone: string;
  faculty?: string;
  facultyEn?: string;
  college?: string;
  reason: string;
  reasonEn?: string;
  blockedDate: string;
  severity: 'temporary' | 'permanent';
  /** last day of a temporary block */
  expiresDate?: string;
  status: 'blocked' | 'resolved';
  notes?: string;
  resolvedDate?: string;
  resolvedBy?: string;
  resolveNote?: string;
  studentId?: string;
  instructorId?: string;
}

export type CreateBlacklistDto = Omit<BlacklistRecord, 'id' | 'blockedDate' | 'status' | 'expiresDate' | 'resolvedDate' | 'resolvedBy' | 'resolveNote'>;

// ==========================================
// 4. Discount Code Domain Models & DTOs
// ==========================================

export interface DiscountCode {
  id: string;
  code: string;
  title: string;
  titleEn?: string;
  type: 'percentage' | 'fixed';
  value: number;
  scope: 'all' | 'students' | 'instructors' | 'packages';
  applicableTo?: number; // 0 = Workspace, 1 = Classroom
  usageCount: number;
  usageLimit: number;
  startDate: string;
  expiryDate: string;
  status: 'active' | 'expired' | 'disabled';
  totalDiscountSaved: number;
  createdAt: string;
}

export type CreateDiscountDto = Omit<DiscountCode, 'id' | 'usageCount' | 'totalDiscountSaved' | 'createdAt'>;
export type UpdateDiscountDto = Partial<CreateDiscountDto>;
