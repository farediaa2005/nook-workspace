import { Signal, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { catchError, debounceTime, distinctUntilChanged, forkJoin, map, of, switchMap, tap } from 'rxjs';
import { ClassroomService } from './classroom.service';

export type RoomAvailState = 'checking' | 'free' | 'busy' | 'unknown';

export interface RoomAvail {
  state: RoomAvailState;
  /** who or what holds the room at that time (from the server's answer) */
  holder?: string;
}

export interface RoomAvailQuery {
  roomIds: string[];
  /** YYYY-MM-DD */
  date: string;
  /** "hh:mm AM" */
  start: string;
  end: string;
  /** the reservation being edited, so it does not clash with itself */
  excludeReservationId?: string | null;
}

const GUID = /^[0-9a-fA-F-]{36}$/;

/**
 * Live room availability for a booking window: asks the server (POST /api/Reservations/check-conflict)
 * for every room at the chosen date and time, and keeps the answer per room.
 * Before, the booking windows showed a fixed "availability confirmed" badge and only knew about rooms
 * with a session running right now, so a room with a reservation due at that time looked free and the
 * server refused the booking only after "confirm" (QA).
 * Call it in a component's injection context.
 */
export function roomAvailability(query: () => RoomAvailQuery | null): Signal<Record<string, RoomAvail>> {
  const classroomService = inject(ClassroomService);
  const result = signal<Record<string, RoomAvail>>({});
  const key = computed(() => {
    const q = query();
    return q && q.date && q.start && q.end && q.roomIds.length ? JSON.stringify(q) : '';
  });

  toObservable(key)
    .pipe(
      distinctUntilChanged(),
      tap((k) => {
        if (!k) { result.set({}); return; }
        const q = JSON.parse(k) as RoomAvailQuery;
        result.set(Object.fromEntries(q.roomIds.map((id) => [id, { state: 'checking' as RoomAvailState }])));
      }),
      debounceTime(350),
      switchMap((k) => {
        if (!k) return of(null);
        const q = JSON.parse(k) as RoomAvailQuery;
        const startMins = classroomService.parseTimeToMinutes(q.start);
        const endMins = classroomService.parseTimeToMinutes(q.end);
        if (startMins === endMins) return of(null);
        let endDate = q.date;
        if (endMins < startMins) {
          const [y, m, d] = q.date.split('-').map(Number);
          const n = new Date(y, m - 1, d + 1);
          endDate = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
        }
        const timeFrom = classroomService.convertTimeToISO(q.start, q.date);
        const timeTo = classroomService.convertTimeToISO(q.end, endDate);
        const dateFrom = new Date(q.date).toISOString();
        const rooms = q.roomIds.filter((id) => GUID.test(id));
        if (!rooms.length) return of(null);
        return forkJoin(
          rooms.map((roomId) =>
            classroomService
              .checkReservationConflict({ roomId, dateFrom, dateTo: dateFrom, timeFrom, timeTo, excludeReservationId: q.excludeReservationId || undefined })
              .pipe(
                map((r): [string, RoomAvail] => {
                  if (!r?.hasConflict) return [roomId, { state: 'free' }];
                  const c = (r.conflicts || [])[0];
                  return [roomId, { state: 'busy', holder: c?.conflictingEntityName || c?.reason || r.message || '' }];
                }),
                catchError(() => of<[string, RoomAvail]>([roomId, { state: 'unknown' }])),
              ),
          ),
        ).pipe(map((pairs) => ({ k, pairs })));
      }),
      takeUntilDestroyed(),
    )
    .subscribe((res) => {
      if (!res || res.k !== key()) return;
      result.set(Object.fromEntries(res.pairs));
    });

  return result.asReadonly();
}
