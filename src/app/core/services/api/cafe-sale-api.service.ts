import { Injectable } from '@angular/core';
import { Observable, map } from 'rxjs';
import { BaseApiService } from './base-api.service';
import { API_ENDPOINTS } from '../../constants/api-endpoints';
import { ApiResponse, extractData } from '../../models/api-response.model';

/** 1 cash, 2 Vodafone Cash, 3 InstaPay, 4 Fawry */
export type CafePayWay = 1 | 2 | 3 | 4;

export interface CreateCafeSaleDto {
  payWay: CafePayWay;
  note?: string;
  items: { productId: string; quantity: number }[];
}

export interface CafeSaleDto {
  id: string;
  totalCost: number;
  payWay: number;
  invoiceNumber: string;
  cashierName?: string;
  note?: string | null;
  shiftId?: string;
  createdAt: string;
  items: { id: string; productId: string; productName: string; quantity: number; unitPrice: number; cost: number }[];
}

export interface CafeSalesStatsDto {
  from: string;
  to: string;
  totalRevenue: number;
  salesCount: number;
  totalQuantity: number;
  byProduct: { productId: string; productName: string; quantity: number; revenue: number }[];
  /** payWay is the name: "Cash", "VodafoneCash", "InstaPay", "Fawry" */
  byPayment: { payWay: string; revenue: number; salesCount: number }[];
  byDay: { day: string; revenue: number; salesCount: number }[];
}

/**
 * Direct cafe sales (not tied to a session) — added by the backend after the QA report.
 * One call records the sale, deducts the stock and adds the income to the open shift, with server prices.
 */
@Injectable({ providedIn: 'root' })
export class CafeSaleApiService extends BaseApiService {
  /** POST /api/CafeSales — needs an open shift; refuses quantities above the stock with a clear message */
  createSale(dto: CreateCafeSaleDto): Observable<CafeSaleDto> {
    return this.post<ApiResponse<CafeSaleDto>>(API_ENDPOINTS.CAFE_SALES.LIST, dto).pipe(map(extractData));
  }

  /**
   * GET /api/CafeSales/stats?from&to. The server reads "to" as a moment, so a bare date stops at its
   * midnight; send the end of the last day (YYYY-MM-DDT23:59:59) to include it.
   */
  getStats(from: string, to: string): Observable<CafeSalesStatsDto> {
    return this.get<ApiResponse<CafeSalesStatsDto>>(API_ENDPOINTS.CAFE_SALES.STATS, { from, to }).pipe(map(extractData));
  }
}
