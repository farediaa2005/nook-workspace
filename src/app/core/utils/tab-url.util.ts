import { DestroyRef, WritableSignal, effect, inject, untracked } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

/**
 * Keeps a page's open tab in the address bar (?tab=packages), so a refresh, the back button or a shared
 * link opens the same tab. The default tab leaves the address clean.
 *
 * Call it from a field initializer or the constructor (it needs the injection context).
 * `apply` runs instead of a plain `set` when the page restores the tab, for tabs whose setter does more
 * than change the signal (for example resetting a filter).
 */
export function syncTabWithUrl<T extends string>(
  tab: WritableSignal<T>,
  allowed: readonly T[],
  options: { key?: string; apply?: (value: T) => void } = {},
): void {
  const router = inject(Router);
  const route = inject(ActivatedRoute);
  const destroyRef = inject(DestroyRef);
  const key = options.key ?? 'tab';
  const defaultValue = untracked(tab);
  let alive = true;
  destroyRef.onDestroy(() => (alive = false));

  const writeUrl = (value: T): void => {
    const wanted = value === defaultValue ? null : value;
    if ((route.snapshot.queryParamMap.get(key) ?? null) === wanted) return;
    router.navigate([], { relativeTo: route, queryParams: { [key]: wanted }, queryParamsHandling: 'merge', replaceUrl: true });
  };

  // While a tab is being restored through `apply`, the address is left alone, otherwise the default tab
  // (still showing for that moment) would remove the parameter before the restored tab is applied.
  let restoring = false;
  const fromUrl = route.snapshot.queryParamMap.get(key);
  if (fromUrl && fromUrl !== defaultValue && (allowed as readonly string[]).includes(fromUrl)) {
    const value = fromUrl as T;
    if (options.apply) {
      restoring = true;
      queueMicrotask(() => {
        if (!alive) return;
        options.apply!(value);
        restoring = false;
        writeUrl(untracked(tab));
      });
    } else {
      tab.set(value);
    }
  }

  effect(() => {
    const value = tab();
    untracked(() => {
      if (alive && !restoring) writeUrl(value);
    });
  });
}
