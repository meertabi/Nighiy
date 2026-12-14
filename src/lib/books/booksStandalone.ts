/**
 * P2P Books as its own home-screen app (/books).
 *
 * - The library opens at /books without going through the chats, and keeps working when the
 *   website cannot be reached (the app shell comes from the service worker cache, the books and
 *   their positions from this device).
 * - While /books is open, the page points to its own manifest (/books.webmanifest: "P2P Books",
 *   orange icon, start_url /books), so "Install" / "Add to Home screen" creates a P2P Books icon.
 */
import { readShellCache } from '../shellCache.ts';

const UID_KEY = 'p2p_books_uid';

/** Remember which account's library is on this device (used by /books when signed out offline). */
export function rememberBooksUser(uid: string): void {
  try {
    localStorage.setItem(UID_KEY, uid);
  } catch {
    // ignore
  }
}

/** Library owner for /books: the signed-in user, else the last account that used Books here. */
export function booksUserId(authUid?: string | null): string | null {
  if (authUid) return authUid;
  try {
    if (localStorage.getItem('p2p_explicit_logout') === '1') return null;
  } catch {
    // ignore
  }
  const cached = readShellCache()?.user?.id;
  if (cached) return cached;
  try {
    return localStorage.getItem(UID_KEY);
  } catch {
    return null;
  }
}

export function isBooksPath(path = window.location.pathname): boolean {
  return path === '/books' || path.startsWith('/books/');
}

// ---------------------------------------------------------------------------
// Own manifest / icon while /books is open
// ---------------------------------------------------------------------------
interface Saved {
  manifest: string | null;
  appleIcon: string | null;
  appleTitle: string | null;
  theme: string | null;
  title: string;
}
let saved: Saved | null = null;

const q = <T extends Element>(sel: string) => document.head.querySelector<T>(sel);

export function applyBooksAppIdentity(): () => void {
  if (saved) return restoreIdentity;
  const manifest = q<HTMLLinkElement>('link[rel="manifest"]');
  const apple = q<HTMLLinkElement>('link[rel="apple-touch-icon"]');
  const appleTitle = q<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
  const theme = q<HTMLMetaElement>('meta[name="theme-color"]');
  saved = {
    manifest: manifest?.getAttribute('href') ?? null,
    appleIcon: apple?.getAttribute('href') ?? null,
    appleTitle: appleTitle?.getAttribute('content') ?? null,
    theme: theme?.getAttribute('content') ?? null,
    title: document.title,
  };
  let link = manifest;
  if (!link) {
    link = document.createElement('link');
    link.rel = 'manifest';
    document.head.append(link);
  }
  link.setAttribute('href', '/books.webmanifest');
  apple?.setAttribute('href', '/books-apple-touch-icon.png');
  appleTitle?.setAttribute('content', 'P2P Books');
  document.title = 'P2P Books';
  return restoreIdentity;
}

function restoreIdentity(): void {
  if (!saved) return;
  const s = saved;
  saved = null;
  const manifest = q<HTMLLinkElement>('link[rel="manifest"]');
  if (manifest) {
    if (s.manifest) manifest.setAttribute('href', s.manifest);
    else manifest.remove();
  }
  if (s.appleIcon) q<HTMLLinkElement>('link[rel="apple-touch-icon"]')?.setAttribute('href', s.appleIcon);
  if (s.appleTitle) q<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', s.appleTitle);
  if (s.theme) q<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute('content', s.theme);
  document.title = s.title;
}

// ---------------------------------------------------------------------------
// Install prompt (Chrome / Edge / Android). Captured as early as possible.
// ---------------------------------------------------------------------------
interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
let deferred: InstallEvent | null = null;
export const BOOKS_INSTALL_READY = 'p2p:books-install-ready';
let listening = false;

export function listenForBooksInstall(): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('beforeinstallprompt', (e) => {
    if (!isBooksPath()) return;
    e.preventDefault();
    deferred = e as InstallEvent;
    window.dispatchEvent(new Event(BOOKS_INSTALL_READY));
  });
  window.addEventListener('appinstalled', () => {
    if (isBooksPath()) deferred = null;
  });
}

export function canInstallBooks(): boolean {
  return Boolean(deferred);
}

export async function installBooks(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const ev = deferred;
  if (!ev) return 'unavailable';
  try {
    await ev.prompt();
    const r = await ev.userChoice;
    if (r.outcome === 'accepted') deferred = null;
    return r.outcome;
  } catch {
    return 'unavailable';
  }
}

export function isRunningAsInstalledApp(): boolean {
  try {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: minimal-ui)').matches ||
      (navigator as { standalone?: boolean }).standalone === true
    );
  } catch {
    return false;
  }
}

export type DeviceKind = 'ios' | 'android' | 'android-app' | 'desktop';

export function deviceKind(): DeviceKind {
  const ua = navigator.userAgent || '';
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios) return 'ios';
  if (/Android/i.test(ua)) {
    return /; wv\)/.test(ua) || window.P2PNative ? 'android-app' : 'android';
  }
  return 'desktop';
}
