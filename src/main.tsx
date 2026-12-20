// Must stay the first import: polyfills for older iPhones (P2P Books' e-book engine needs them).
import './lib/polyfills.ts';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './appleEmoji.css';
import './index.css';
import { initLiquidGlass } from './lib/liquidGlass.ts';
import { initPerf } from './lib/perf.ts';
import {
  applyBooksAppIdentity,
  captureBooksLaunchMode,
  isBooksPath,
  listenForBooksInstall,
} from './lib/books/booksStandalone.ts';

initPerf();
initLiquidGlass();
// P2P Books home-screen app: own manifest/icon on /books, install prompt captured early.
listenForBooksInstall();
// Opened from the P2P Books home-screen icon or from the chats? Decided once, before the URL changes.
if (typeof window !== 'undefined') captureBooksLaunchMode();
if (typeof window !== 'undefined' && isBooksPath()) applyBooksAppIdentity();

if (typeof window !== 'undefined') {
  window.addEventListener(
    'error',
    (event) => {
      if (
        typeof event.message === 'string' &&
        (event.message.includes('ResizeObserver loop completed with undelivered notifications') ||
          event.message.includes('ResizeObserver loop limit exceeded'))
      ) {
        event.stopImmediatePropagation();
        event.preventDefault();
      }
    },
    true
  );

  if ('serviceWorker' in navigator) {
    registerSW({ immediate: true });
  }
  if (typeof caches !== 'undefined') {
    window.setTimeout(() => {
      void caches.delete('p2p-buddy-3d-assets').catch(() => false);
    }, 3000);
  }

  // Round 43: warm the Apple-style emoji chunks of the most used emoji once the app is idle, so the
  // first chat / emoji panel shows them at once instead of swapping from the system emoji.
  const warmEmojiFont = () => {
    try {
      void document.fonts?.load('16px "P2P Apple Emoji"', '😂❤️👍🙏😍🔥😭🥰😊✨').catch(() => {});
    } catch {
      /* ignore */
    }
  };
  window.setTimeout(() => {
    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
      .requestIdleCallback;
    if (ric) ric(warmEmojiFont, { timeout: 6000 });
    else warmEmojiFont();
  }, 2500);

  // Strictly block iOS/Safari pinch-zoom gestures and double-tap zoom
  const preventGesture = (e: Event) => {
    e.preventDefault();
  };
  document.addEventListener('gesturestart', preventGesture, { passive: false });
  document.addEventListener('gesturechange', preventGesture, { passive: false });
  document.addEventListener('gestureend', preventGesture, { passive: false });

  // Block multi-finger pinch. PERF: the blocking (non-passive) touchmove listener is only
  // attached while 2+ fingers are down, so normal one-finger scrolling never waits for
  // JavaScript (keeps scrolling on the GPU thread = smooth on low-end phones).
  const blockPinchMove = (e: TouchEvent) => {
    if (e.touches.length > 1) {
      e.preventDefault();
    }
  };
  let pinchGuardOn = false;
  const syncPinchGuard = (e: TouchEvent) => {
    const multi = e.touches.length > 1;
    if (multi && !pinchGuardOn) {
      document.addEventListener('touchmove', blockPinchMove, { passive: false });
      pinchGuardOn = true;
    } else if (!multi && pinchGuardOn) {
      document.removeEventListener('touchmove', blockPinchMove);
      pinchGuardOn = false;
    }
  };
  document.addEventListener('touchstart', syncPinchGuard, { passive: true, capture: true });
  document.addEventListener('touchend', syncPinchGuard, { passive: true, capture: true });
  document.addEventListener('touchcancel', syncPinchGuard, { passive: true, capture: true });

  // Request browser persistent storage (prevents eviction on low disk)
  if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persisted === 'function') {
    navigator.storage.persisted().then((persisted) => {
      if (!persisted && typeof navigator.storage.persist === 'function') {
        void navigator.storage.persist().catch(() => {});
      }
    }).catch(() => {});
  }

  // Request native Android bridge persistent storage
  try {
    window.P2PNative?.requestPersistentStorage?.();
  } catch {
    // Non-native environment
  }
}

createRoot(document.getElementById('root')!).render(<App />);

