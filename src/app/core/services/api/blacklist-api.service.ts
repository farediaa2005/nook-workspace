import { Injectable } from '@angular/core';
import { Observable, map } from 'rxjs';
import { BaseApiService } from './base-api.service';
import { API_ENDPOINTS } from '../../constants/api-endpoints';
import { ApiResponse, extractData } from '../../models/api-response.model';
import { BlacklistDto, CreateBlacklistDto } from '../../models/blacklist.model';

@Injectable({
  providedIn: 'root'
})
export class BlacklistApiService extends BaseApiService {
  /** Blocked students and instructors, the lifted ones too — GET /api/Blacklists?status=all */
  getBlacklists(status: 'active' | 'resolved' | 'all' = 'all'): Observable<BlacklistDto[]> {
    return this.get<ApiResponse<BlacklistDto[] | { items: BlacklistDto[] }>>(
      API_ENDPOINTS.BLACKLISTS.LIST, { status }
    ).pipe(
      map(res => {
        if (Array.isArray(res.data)) {
          return res.data;
        }
        return (res.data as { items: BlacklistDto[] })?.items ?? [];
      })
    );
  }

  /** Block a student or an instructor — POST /api/Blacklists (409 BLACKLIST_ALREADY_ACTIVE if already blocked) */
  addToBlacklist(dto: CreateBlacklistDto): Observable<BlacklistDto> {
    return this.post<ApiResponse<BlacklistDto>>(API_ENDPOINTS.BLACKLISTS.LIST, {
      ...dto,
      blacklistedAt: dto.blacklistedAt || new Date().toISOString(),
    }).pipe(map(extractData));
  }

  /** Lift a block and keep the record — PUT /api/Blacklists/{id}/resolve */
  resolveBlacklist(id: string, note?: string): Observable<BlacklistDto> {
    return this.put<ApiResponse<BlacklistDto>>(API_ENDPOINTS.BLACKLISTS.RESOLVE(id), note ? { note } : {}).pipe(
      map(extractData)
    );
  }

  /** Delete the record for good (admin) — DELETE /api/Blacklists/{id} */
  removeFromBlacklist(id: string): Observable<boolean> {
    return this.delete<ApiResponse<boolean>>(API_ENDPOINTS.BLACKLISTS.BY_ID(id)).pipe(
      map(res => {
        if (!res) return true;
        return (res as any).data !== undefined ? !!(res as any).data : ((res as any).success ?? (res as any).isSuccess ?? true);
      })
    );
  }
}
