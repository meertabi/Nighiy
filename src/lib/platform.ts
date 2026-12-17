/**
 * R45: which P2P app is this page running in?
 *
 *  - 'android-app'  the P2P Android APK (its WebView injects the `P2PNative` bridge)
 *  - 'windows-app'  the P2P Windows EXE (its WebView2 adds "P2PChatsDesktop/<ver>" to the user agent)
 *  - 'pwa'          the website installed to the home screen / desktop (standalone display mode)
 *  - 'website'      a normal browser tab
 *
 * Used for the on-device storage policy: the installed apps keep the whole chat history and media on the
 * device (like WhatsApp / Telegram); a browser tab keeps a smaller cache because the browser may clear it.
 */
import { isNativeAndroid } from './nativeAndroid.ts';

export type ClientPlatform = 'android-app' | 'windows-app' | 'pwa' | 'website';

let cached: ClientPlatform | null = null;

export function getClientPlatform(): ClientPlatform {
  if (cached) return cached;
  if (typeof window === 'undefined') return 'website';
  let p: ClientPlatform = 'website';
  try {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
    if (isNativeAndroid()) p = 'android-app';
    else if (/P2PChatsDesktop\//.test(ua) || /P2PBooksDesktop\//.test(ua)) p = 'windows-app';
    else if (
      window.matchMedia?.('(display-mode: standalone)').matches ||
      window.matchMedia?.('(display-mode: window-controls-overlay)').matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true
    ) {
      p = 'pwa';
    }
  } catch {
    p = 'website';
  }
  // The Android bridge is injected before the page scripts run, so the answer is stable; cache it.
  cached = p;
  return p;
}

/** APK or EXE: storage is the app's own and is never cleared by a browser. */
export function isInstalledNativeApp(): boolean {
  const p = getClientPlatform();
  return p === 'android-app' || p === 'windows-app';
}

export function clientPlatformLabel(p: ClientPlatform = getClientPlatform()): string {
  switch (p) {
    case 'android-app':
      return 'Android app';
    case 'windows-app':
      return 'Windows app';
    case 'pwa':
      return 'Installed web app';
    default:
      return 'Browser';
  }
}
