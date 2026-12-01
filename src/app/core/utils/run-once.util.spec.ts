import { signal } from '@angular/core';
import { Subject, throwError } from 'rxjs';
import { runOnce } from './run-once.util';

describe('runOnce (PAY-01: one checkout per click)', () => {
  it('sends the request once when called twice before the first one ends', () => {
    const busy = signal(false);
    const server = new Subject<string>();
    let calls = 0;
    const start = () => { calls++; return server.asObservable(); };

    runOnce(busy, start).subscribe();
    runOnce(busy, start).subscribe(); // the double click

    expect(calls).toBe(1);
    expect(busy()).toBe(true);
  });

  it('frees the button when the request ends, so the next payment can go', () => {
    const busy = signal(false);
    const server = new Subject<string>();
    runOnce(busy, () => server.asObservable()).subscribe();
    server.next('ok');
    server.complete();

    expect(busy()).toBe(false);
    let calls = 0;
    runOnce(busy, () => { calls++; return new Subject<string>(); }).subscribe();
    expect(calls).toBe(1);
  });

  it('frees the button after a server error too', () => {
    const busy = signal(false);
    runOnce(busy, () => throwError(() => new Error('409'))).subscribe({ error: () => undefined });
    expect(busy()).toBe(false);
  });
});
