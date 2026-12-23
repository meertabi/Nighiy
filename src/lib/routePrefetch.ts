/**
 * Warm the screens a user is most likely to open next, while the app is idle.
 *
 * Every route is already a lazy chunk, so the first tap used to pay for fetching and parsing that
 * chunk. Doing it during idle moves that cost off the tap: the chat screen (the one that matters)
 * is parsed and ready before the user reaches for it.
 *
 * Skipped when Data Saver is on or the device is in potato mode, and it never competes with the
 * first paint because it runs after the browser reports idle.
 */

type IdleDeadline = { didTimeout: boolean; timeRemaining: () => number };
type IdleWindow = Window & {
  requestIdleCallback?: (cb: (d: IdleDeadline) => void, opts?: { timeout: number }) => number;
};

const WARM_SCREENS: Array<() => Promise<unknown>> = [
  () => import('../components/ChatWorkspace.tsx'),
  () => import('../pages/AccountSettingsPage.tsx'),
  () => import('../pages/SearchUsersPage.tsx'),
  () => import('../pages/UserProfilePage.tsx'),
];

let started = false;

function skipWarming(): boolean {
  try {
    if (document.documentElement.classList.contains('perf-lite')) return true;
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    return Boolean(connection?.saveData);
  } catch {
    return false;
  }
}

function schedule(fn: () => void): void {
  const idle = (window as IdleWindow).requestIdleCallback;
  if (idle) idle(() => fn(), { timeout: 4000 });
  else window.setTimeout(fn, 1200);
}

export function prefetchLikelyScreens(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  if (skipWarming()) return;

  // One chunk at a time keeps the main thread free between parses.
  const warmNext = (index: number) => {
    if (index >= WARM_SCREENS.length) return;
    schedule(() => {
      void WARM_SCREENS[index]()
        .catch(() => undefined)
        .then(() => warmNext(index + 1));
    });
  };
  warmNext(0);
}
