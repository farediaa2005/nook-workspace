import { WritableSignal } from '@angular/core';
import { EMPTY, Observable, defer, finalize } from 'rxjs';

/**
 * Runs a save one at a time: while `busy` is true a second call does nothing (EMPTY),
 * so a double click on "pay" cannot send the same checkout twice.
 * `busy` turns true at once and back to false when the request ends (success or error).
 * The caller subscribes right away, as with any HTTP call.
 */
export function runOnce<T>(busy: WritableSignal<boolean>, start: () => Observable<T>): Observable<T> {
  if (busy()) return EMPTY;
  busy.set(true);
  return defer(start).pipe(finalize(() => busy.set(false)));
}
