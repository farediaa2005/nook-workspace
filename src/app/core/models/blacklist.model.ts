/** Block type the server keeps for a blacklist record */
export type BlacklistSeverity = 'Permanent' | 'Temporary';

/** Blacklist DTO from GET /api/Blacklists */
export interface BlacklistDto {
  id: string;
  name: string;
  reason?: string | null;
  blacklistedAt?: string | null;
  studentId?: string | null;
  instructorId?: string | null;
  phone?: string | null;
  notes?: string | null;
  severity?: BlacklistSeverity | string | null;
  /** end of a temporary block */
  expiresAt?: string | null;
  /** false once the block is lifted or a temporary block has ended */
  isActive?: boolean;
  resolvedAt?: string | null;
  resolvedBy?: string | null;
  resolveNote?: string | null;
}

/** Create Blacklist request — POST /api/Blacklists */
export interface CreateBlacklistDto {
  name: string;
  reason?: string | null;
  blacklistedAt?: string | null;
  studentId?: string | null;
  instructorId?: string | null;
  phone?: string | null;
  notes?: string | null;
  severity?: BlacklistSeverity;
  /** required (and in the future) for a temporary block */
  expiresAt?: string | null;
}
