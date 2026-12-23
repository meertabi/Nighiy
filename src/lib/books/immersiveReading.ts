/**
 * P2P Books — immersive full-screen reading (hide device navigation & status bars).
 *
 * - Mobile browsers & installed PWAs (Android Chrome / Edge / Samsung Internet / standalone):
 *   calls `document.documentElement.requestFullscreen({ navigationUI: 'hide' })` directly inside
 *   the tap gesture that opens a book (or on the first tap inside the reader if opened from an
 *   async flow like Store download / Share intent) so the Android system navigation bar & browser
 *   chrome stay hidden while reading.
 * - Android APK (`P2PNative` / `P2PBooksShell`):
 *   invokes native immersive / system-bar bridge hooks when available (no gesture required, zero
 *   WebView reparenting), and falls back to WebView HTML5 Fullscreen (`onShowCustomView`) if
 *   `document.fullscreenEnabled` is true and no native immersive method exists yet.
 * - Desktop browsers with fine pointer: left in normal window mode (unless a native immersive
 *   shell hook explicitly opts in) so clicking a book does not hijack an entire PC monitor.
 */
import { deviceKind } from './booksStandalone.ts';

type FullscreenEl = HTMLElement & {
  webkitRequestFullscreen?: (options?: unknown) => Promise<void> | void;
  mozRequestFullScreen?: () => Promise<void> | void;
  msRequestFullscreen?: () => Promise<void> | void;
};

type FullscreenDoc = Document & {
  webkitFullscreenElement?: Element | null;
  mozFullScreenElement?: Element | null;
  msFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
  mozCancelFullScreen?: () => Promise<void> | void;
  msExitFullscreen?: () => Promise<void> | void;
};

type NativeImmersiveBridge = {
  setImmersiveMode?: (enabled: boolean) => unknown;
  setReadingImmersive?: (enabled: boolean) => unknown;
  setImmersive?: (enabled: boolean) => unknown;
  setSystemBarsHidden?: (hidden: boolean) => unknown;
  setNavigationBarHidden?: (hidden: boolean) => unknown;
  setFullscreen?: (enabled: boolean) => unknown;
};

export const READING_IMMERSIVE_EVENT = 'p2p:reading-immersive';

let immersiveWanted = false;
let nativeBridgeHandled = false;
let enteredFullscreenOnce = false;
let userDismissedFullscreen = false;
let gestureRetryBlocked = false;
let programExiting = false;
let fsListenerInstalled = false;
let savedThemeColor: string | null = null;
let didSetSystemBar = false;

function getFullscreenElement(): Element | null {
  if (typeof document === 'undefined') return null;
  const d = document as FullscreenDoc;
  return d.fullscreenElement ?? d.webkitFullscreenElement ?? d.mozFullScreenElement ?? d.msFullscreenElement ?? null;
}

function isFullscreenCapable(): boolean {
  if (typeof document === 'undefined') return false;
  const d = document as FullscreenDoc;
  const root = document.documentElement as FullscreenEl | null;
  if (!root) return false;
  const hasFn = Boolean(
    root.requestFullscreen ||
      root.webkitRequestFullscreen ||
      root.mozRequestFullScreen ||
      root.msRequestFullscreen
  );
  if (!hasFn) return false;
  // Respect explicit false (e.g. an Android WebView without WebChromeClient.onShowCustomView)
  if (typeof d.fullscreenEnabled === 'boolean') return d.fullscreenEnabled;
  if (typeof d.webkitFullscreenEnabled === 'boolean') return d.webkitFullscreenEnabled;
  return true;
}

function shouldUseBrowserFullscreen(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (!isFullscreenCapable()) return false;
  const kind = deviceKind();
  if (kind === 'android' || kind === 'android-app' || kind === 'ios') return true;
  try {
    if (window.matchMedia?.('(pointer: coarse)').matches) return true;
  } catch {
    // ignore
  }
  return false;
}

function callNativeTargets(active: boolean): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as {
    P2PNative?: NativeImmersiveBridge;
    P2PBooksShell?: NativeImmersiveBridge;
  };
  let invoked = false;
  const methodOrder: Array<keyof NativeImmersiveBridge> = [
    'setImmersiveMode',
    'setReadingImmersive',
    'setImmersive',
    'setSystemBarsHidden',
    'setNavigationBarHidden',
    'setFullscreen',
  ];
  for (const target of [w.P2PNative, w.P2PBooksShell]) {
    if (!target) continue;
    for (const key of methodOrder) {
      const fn = target[key];
      if (typeof fn === 'function') {
        try {
          fn.call(target, active);
          invoked = true;
          break; // one immersive call per target host is sufficient
        } catch {
          // continue checking fallback aliases
        }
      }
    }
  }
  return invoked;
}

function setRootClassAndEmit(active: boolean): void {
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('pb-immersive', active);
  }
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent(READING_IMMERSIVE_EVENT, { detail: { active } }));
    } catch {
      // ignore
    }
  }
}

function ensureFullscreenListener(): void {
  if (fsListenerInstalled || typeof document === 'undefined') return;
  fsListenerInstalled = true;
  const onFsChange = () => {
    const activeEl = getFullscreenElement();
    if (activeEl) {
      enteredFullscreenOnce = true;
      gestureRetryBlocked = false;
      programExiting = false;
      return;
    }
    if (programExiting) {
      programExiting = false;
      return;
    }
    if (immersiveWanted && enteredFullscreenOnce) {
      // User explicitly dismissed fullscreen via device Back gesture or Esc — don't yank it back.
      userDismissedFullscreen = true;
    }
  };
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('webkitfullscreenchange', onFsChange);
}

function invokeSimpleFullscreen(root: FullscreenEl): void {
  const fallback = root.webkitRequestFullscreen ?? root.mozRequestFullScreen ?? root.msRequestFullscreen;
  if (typeof fallback === 'function') {
    try {
      const res = fallback.call(root);
      if (res && typeof (res as Promise<void>).then === 'function') {
        void (res as Promise<void>).catch(() => undefined);
      }
    } catch {
      // ignore
    }
  }
}

function tryEnterFullscreen(): void {
  if (typeof document === 'undefined') return;
  if (getFullscreenElement()) {
    enteredFullscreenOnce = true;
    return;
  }
  const root = document.documentElement as FullscreenEl | null;
  if (!root) return;

  const handleOutcome = (res: unknown, allowNoArgRetry: boolean) => {
    if (!res || typeof (res as Promise<void>).then !== 'function') return;
    void (res as Promise<void>).then(
      () => {
        if (!immersiveWanted) {
          void exitBrowserFullscreen();
          return;
        }
        enteredFullscreenOnce = true;
      },
      (err: unknown) => {
        const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
        if (allowNoArgRetry && name === 'TypeError' && typeof root.requestFullscreen === 'function') {
          try {
            handleOutcome(root.requestFullscreen(), false);
            return;
          } catch {
            // fall through to webkit fallback
          }
        }
        if (name && name !== 'NotAllowedError' && name !== 'TypeError') {
          gestureRetryBlocked = true;
        }
      }
    );
  };

  try {
    if (typeof root.requestFullscreen === 'function') {
      try {
        handleOutcome(root.requestFullscreen({ navigationUI: 'hide' } as FullscreenOptions), true);
        return;
      } catch {
        // Some older Android WebView builds throw synchronously on options dict.
        handleOutcome(root.requestFullscreen(), false);
        return;
      }
    }
    invokeSimpleFullscreen(root);
  } catch {
    invokeSimpleFullscreen(root);
  }
}

async function exitBrowserFullscreen(): Promise<void> {
  if (typeof document === 'undefined') return;
  if (!getFullscreenElement()) return;
  programExiting = true;
  const d = document as FullscreenDoc;
  try {
    if (typeof d.exitFullscreen === 'function') {
      await d.exitFullscreen();
    } else if (typeof d.webkitExitFullscreen === 'function') {
      await Promise.resolve(d.webkitExitFullscreen());
    } else if (typeof d.mozCancelFullScreen === 'function') {
      await Promise.resolve(d.mozCancelFullScreen());
    } else if (typeof d.msExitFullscreen === 'function') {
      await Promise.resolve(d.msExitFullscreen());
    }
  } catch {
    // ignore
  } finally {
    window.setTimeout(() => {
      if (!getFullscreenElement()) programExiting = false;
    }, 120);
  }
}

export function isImmersiveReadingActive(): boolean {
  return immersiveWanted;
}

/**
 * Hide device navigation & status bars while reading a book.
 * Call with `{ userGesture: true }` synchronously from click/tap handlers when opening a book so
 * mobile browsers allow Fullscreen API without losing user activation.
 */
export function enterImmersiveReading(options: { userGesture?: boolean } = {}): void {
  if (typeof window === 'undefined') return;
  ensureFullscreenListener();

  const startingFresh = !immersiveWanted;
  immersiveWanted = true;
  if (startingFresh) {
    enteredFullscreenOnce = Boolean(getFullscreenElement());
    userDismissedFullscreen = false;
    gestureRetryBlocked = false;
    programExiting = false;
  }

  setRootClassAndEmit(true);
  nativeBridgeHandled = callNativeTargets(true);

  if (!nativeBridgeHandled && !userDismissedFullscreen && shouldUseBrowserFullscreen() && options.userGesture !== false) {
    tryEnterFullscreen();
  }
}

/**
 * If a book was opened asynchronously (e.g. Store download finished or shared file imported) and
 * the browser rejected `requestFullscreen` for lacking a fresh user gesture, call this from a tap
 * handler inside `BookReader` so device navigation still hides cleanly on the first tap.
 */
export function retryImmersiveOnGesture(): void {
  if (!immersiveWanted || nativeBridgeHandled || userDismissedFullscreen || enteredFullscreenOnce || gestureRetryBlocked) {
    return;
  }
  if (!shouldUseBrowserFullscreen()) return;
  if (getFullscreenElement()) {
    enteredFullscreenOnce = true;
    return;
  }
  tryEnterFullscreen();
}

/**
 * Match the Android APK / browser system bars to the current reading page color.
 * On APK 2.2.2 (which does not yet expose `setImmersiveMode`), this keeps the navigation bar
 * visually blended with the page background until the APK is updated.
 */
export function applyReadingSystemBarColor(color: string): void {
  if (typeof document === 'undefined' || !color) return;
  const meta = document.head?.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (savedThemeColor === null) {
    savedThemeColor = meta?.getAttribute('content') ?? (document.documentElement.classList.contains('dark') ? '#111B21' : '#FFFFFF');
  }
  didSetSystemBar = true;
  meta?.setAttribute('content', color);
  try {
    window.P2PNative?.setSystemBarColor?.(color);
  } catch {
    // ignore
  }
}

function restoreReadingSystemBarColor(): void {
  if (!didSetSystemBar || typeof document === 'undefined') return;
  const restore = savedThemeColor ?? (document.documentElement.classList.contains('dark') ? '#111B21' : '#FFFFFF');
  savedThemeColor = null;
  didSetSystemBar = false;
  const meta = document.head?.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  meta?.setAttribute('content', restore);
  try {
    window.P2PNative?.setSystemBarColor?.(restore);
  } catch {
    // ignore
  }
}

/** Re-sync immersive state when the app/window returns to the foreground while reading. */
export function syncImmersiveOnResume(): void {
  if (!immersiveWanted || userDismissedFullscreen) return;
  setRootClassAndEmit(true);
  nativeBridgeHandled = callNativeTargets(true);
}

/** Restore normal device navigation & status bars when leaving the book reader. */
export function exitImmersiveReading(): void {
  if (typeof window === 'undefined') return;
  immersiveWanted = false;
  enteredFullscreenOnce = false;
  userDismissedFullscreen = false;
  gestureRetryBlocked = false;
  nativeBridgeHandled = false;

  setRootClassAndEmit(false);
  restoreReadingSystemBarColor();
  callNativeTargets(false);
  void exitBrowserFullscreen();
}
