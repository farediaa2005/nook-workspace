export type ShiftTransactionType = 
  | 'canteen' 
  | 'classroom' 
  | 'workspace' 
  | 'package' 
  | 'expense' 
  | 'other'
  | 'printing'
  | 'vodafone_in' 
  | 'vodafone_out' 
  | 'instapay_in' 
  | 'instapay_out' 
  | 'fawry_in' 
  | 'fawry_out' 
  | 'system';

export type ShiftPaymentMethod = 
  | 'cash' 
  | 'card' 
  | 'app' 
  | 'room_session' 
  | 'vodafone' 
  | 'fawry' 
  | 'instapay' 
  | 'package' 
  | 'petty_cash' 
  | '-';

export interface ShiftTransaction {
  id: string;
  type: ShiftTransactionType;
  amount: number;
  paymentMethod: ShiftPaymentMethod;
  staffName: string;
  details: string;
  timestamp: string;
  /** When it happened (ms), used to list the newest first. */
  at?: number;
  flowDirection?: 'inside' | 'outside' | 'none';
}

export interface ShiftRecord {
  id: string;
  staffName: string;
  staffEmail: string;
  role: string;
  avatar?: string;
  date?: string;
  startedAt?: string;
  startTime: string;
  endTime?: string;
  status: 'active' | 'closed';
  
  // Starting Floats
  initialCashDrawer: number;
  adminFund?: number;
  startVodafoneCash?: number;
  startInstapay?: number;
  startFawry?: number;

  // Category Revenues
  canteenRevenue: number;
  classroomRevenue: number;
  workspaceRevenue: number;
  packageRevenue: number;
  otherIncome?: number;
  /** Wallet top-ups taken in during the shift (backend `walletTopUps`). */
  walletTopUps?: number;
  /** Revenue paid from wallets (backend `walletPaidRevenue`). */
  walletPaidRevenue?: number;
  /** Cash that should be in the drawer, as the server counts it (backend `expectedCash`). */
  serverExpectedCash?: number;
  /** The local drawer sum at the moment serverExpectedCash was loaded (to add later local changes). */
  serverCashBase?: number;
  adminExpenses?: number;

  // 4 Payment Channels Flows
  vodafoneCashInside?: number;
  vodafoneCashOutside?: number;
  instapayCashInside?: number;
  instapayCashOutside?: number;
  fawryCashInside?: number;
  fawryCashOutside?: number;

  totalRevenue: number;
  transactionsCount: number;
  transactions: ShiftTransaction[];
}

export interface ShiftHistoryItem {
  id: string;
  staffName: string;
  staffAvatar?: string;
  date: string;
  startTime: string;
  endTime: string;
  cashIn: number;
  cashOut: number;
  finalTotal: number;
  variance: number;
  status: 'balanced' | 'disputed';
  notes?: string;
  channelBreakdown?: any[];
}

