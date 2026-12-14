# Round 18: add P2P Books to the home screen / desktop straight from the Android app (APK) and Windows app (.exe), and remove the long offline note

Apply this on top of Round 17. Round 17 must be applied first, because this round edits the same files (`booksStandalone.ts`, `P2PBooks.tsx`).

**Rules for applying:**
- Apply EVERYTHING exactly as written: make the exact edits, in order.
- Do not rewrite, reorder or "simplify" anything.
- Do NOT commit `.data/`.
- No new npm packages. No database or `schema.ts` changes.
- Never delete or rename `public/sw.js` or the service worker.

## What this fixes

### 1. "In the APK / .exe, users must open Chrome, paste the /books link and add it from there"
New versions of the apps add the P2P Books icon by themselves with one tap. These are Android app 2.1.6 and Windows app 2.0.3, and they are built outside this repo.

**Android app 2.1.6:**
- It exposes `P2PNative.addBooksShortcut()`, which returns `'requested' | 'exists' | 'unsupported' | 'error'`.
- This asks the launcher to pin a "P2P Books" icon. Android shows its own "Add to Home screen" confirmation.

**Windows app 2.0.3:**
- It exposes `window.p2pDesktopAddBooksShortcut()`, a Promise that resolves to `'added' | 'error'`.
- This creates "P2P Books" on the desktop and in the Start menu.

**What the icon opens:** P2P Books in the app's own Books window. That window sets `window.P2PBooksShell`.

**Website changes (this md):**
- **`src/lib/books/booksStandalone.ts`:**
  - `nativeBooksShortcut()` returns which app can add the icon. It returns null in a browser, in older app versions, and after the launcher reported `unsupported`.
  - `addNativeBooksShortcut()` calls the native bridge, and `nativeBooksShortcutMessage()` gives the toast text.
  - `decideBooksAppLaunch()`: when `window.P2PBooksShell` is set, the window is the Books app. That means no X, and Back at the library leaves the app.
  - `isNativeBooksWindow()`: true only in the apps' own Books window.
- **`src/components/books/P2PBooks.tsx`:**
  - Inside the APK / .exe, the "Add to Home Screen" (+) button in the library calls the app directly; no browser is needed. The button is now also shown in the Windows app, where it used to be hidden.
  - If the phone's launcher cannot pin icons, the manual steps sheet opens as before.
  - The button is hidden in the Books app window itself.
- **`src/components/books/AddToHomeSheet.tsx`:**
  - Inside the apps, the sheet shows ONE button, "Add to Home Screen" (Android) or "Add to Desktop" (Windows), instead of the Chrome steps and the copy-link box.
  - Browsers and older app versions keep the existing steps.
- **`src/context/AuthContext.tsx`:** in the apps' own Books window, no realtime WebSocket / Metered realtime is opened. The chats app keeps receiving messages and ringing calls, so nothing rings twice. Normal tabs, the PWA and the chats window are unchanged.
- **`src/lib/nativeAndroid.ts`:** type for `addBooksShortcut`.

### 2. "Remove this long text"
In the "Add P2P Books to Home Screen" sheet, the paragraph starting "Open P2P Books once while online on this device so it is saved for offline use…" is removed completely.


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `src/lib/books/booksStandalone.ts`

**Edit 1** — in `src/lib/books/booksStandalone.ts` replace this block:

```ts

function decideBooksAppLaunch(): boolean {
  if (!isBooksPath()) return false; // this window started on the chats
  const w = window as unknown as { P2PNative?: unknown; __P2P_DESKTOP__?: unknown };
  if (w.P2PNative || w.__P2P_DESKTOP__) return false; // Android / Windows p2p app: always has the X
  if (!isRunningAsInstalledApp()) return false; // normal browser tab
```

with:

```ts

function decideBooksAppLaunch(): boolean {
  if (!isBooksPath()) return false; // this window started on the chats
  // P2P Books icon added from the Android app / Windows app (its own Books window): no X.
  if (window.P2PBooksShell) return true;
  const w = window as unknown as { P2PNative?: unknown; __P2P_DESKTOP__?: unknown };
  if (w.P2PNative || w.__P2P_DESKTOP__) return false; // Android / Windows p2p app: always has the X
  if (!isRunningAsInstalledApp()) return false; // normal browser tab
```

**Edit 2** — in `src/lib/books/booksStandalone.ts` replace this block:

```ts
  return booksAppLaunch ?? captureBooksLaunchMode();
}

// ---------------------------------------------------------------------------
// Own manifest / icon while /books is open
// ---------------------------------------------------------------------------
```

with:

```ts
  return booksAppLaunch ?? captureBooksLaunchMode();
}

// ---------------------------------------------------------------------------
// P2P Books icon from inside the Android app (APK) / Windows app (.exe)
//
// The apps add the icon themselves with one tap: no Chrome, no copying the link.
//  - Android app 2.1.6+: P2PNative.addBooksShortcut() asks the launcher to pin a "P2P Books" icon
//    (Android shows its own "Add to Home screen" confirmation).
//  - Windows app 2.0.3+: window.p2pDesktopAddBooksShortcut() puts "P2P Books" on the desktop and
//    in the Start menu.
// The icon opens P2P Books in its own app window (window.P2PBooksShell is set there): no X, no
// chats, no realtime socket / call ringing (the chats app keeps doing that), works offline.
// ---------------------------------------------------------------------------
export type NativeBooksShortcut = 'android' | 'windows';
export type NativeBooksShortcutResult = 'added' | 'requested' | 'exists' | 'unsupported' | 'error';

declare global {
  interface Window {
    /** Set by the Android / Windows app in its own P2P Books window. */
    P2PBooksShell?: { platform?: string; exit?: () => void };
    /** Windows app 2.0.3+: adds P2P Books to the desktop and Start menu. */
    p2pDesktopAddBooksShortcut?: () => Promise<string>;
  }
}

let nativeShortcutUnsupported = false;

/** Which app can add the P2P Books icon by itself (null: browser, an older app version, or a launcher
 *  that cannot pin icons). */
export function nativeBooksShortcut(): NativeBooksShortcut | null {
  if (typeof window === 'undefined' || window.P2PBooksShell || nativeShortcutUnsupported) return null;
  try {
    if (typeof window.P2PNative?.addBooksShortcut === 'function') return 'android';
    if (typeof window.p2pDesktopAddBooksShortcut === 'function') return 'windows';
  } catch {
    // ignore
  }
  return null;
}

export async function addNativeBooksShortcut(): Promise<NativeBooksShortcutResult> {
  const known: NativeBooksShortcutResult[] = ['added', 'requested', 'exists', 'unsupported', 'error'];
  try {
    let r: string | null | undefined;
    const kind = nativeBooksShortcut();
    if (kind === 'android') r = window.P2PNative?.addBooksShortcut?.();
    else if (kind === 'windows') r = await window.p2pDesktopAddBooksShortcut?.();
    else return 'unsupported';
    const res = known.includes(r as NativeBooksShortcutResult) ? (r as NativeBooksShortcutResult) : 'error';
    if (res === 'unsupported') nativeShortcutUnsupported = true; // show the manual steps from now on
    return res;
  } catch {
    return 'error';
  }
}

/** Toast text for a native result; null when the caller should show the manual steps instead. */
export function nativeBooksShortcutMessage(r: NativeBooksShortcutResult): string | null {
  const win = typeof window !== 'undefined' && typeof window.p2pDesktopAddBooksShortcut === 'function';
  if (r === 'added') return win ? 'P2P Books was added to your desktop and Start menu' : 'P2P Books was added to your home screen';
  if (r === 'requested') return 'Tap Add to put P2P Books on your home screen';
  if (r === 'exists') return win ? 'P2P Books is already on your desktop' : 'P2P Books is already on your home screen';
  if (r === 'error') return 'Could not add P2P Books. Please try again.';
  return null;
}

/** This window is the P2P Books window of the Android / Windows app (icon added from the app). */
export function isNativeBooksWindow(): boolean {
  return typeof window !== 'undefined' && Boolean(window.P2PBooksShell) && isBooksAppLaunch();
}

// ---------------------------------------------------------------------------
// Own manifest / icon while /books is open
// ---------------------------------------------------------------------------
```


### File: `src/lib/nativeAndroid.ts`

**Edit 3** — in `src/lib/nativeAndroid.ts` replace this block:

```ts
  micCheck?: () => string;
  requestPersistentStorage?: () => void;
  exitApp?: () => void;
}

export interface NativeAndroidEventDetail {
```

with:

```ts
  micCheck?: () => string;
  requestPersistentStorage?: () => void;
  exitApp?: () => void;
  /** 2.1.6+: pin a "P2P Books" icon on the home screen ('requested' | 'exists' | 'unsupported' | 'error'). */
  addBooksShortcut?: () => string;
}

export interface NativeAndroidEventDetail {
```


### File: `src/context/AuthContext.tsx`

**Edit 4** — in `src/context/AuthContext.tsx` replace this block:

```tsx
} from '../types/index.ts';
import { apiRequest, getAuthToken, setAuthToken } from '../lib/api.ts';
import { isReadingPaused, onReadingModeChange } from '../lib/books/readingMode.ts';
import {
  clearCryptoSessionCaches,
  clearDeviceKeyHistory,
```

with:

```tsx
} from '../types/index.ts';
import { apiRequest, getAuthToken, setAuthToken } from '../lib/api.ts';
import { isReadingPaused, onReadingModeChange } from '../lib/books/readingMode.ts';
import { isNativeBooksWindow } from '../lib/books/booksStandalone.ts';
import {
  clearCryptoSessionCaches,
  clearDeviceKeyHistory,
```

**Edit 5** — in `src/context/AuthContext.tsx` replace this block:

```tsx

  const syncMeteredRealtime = useCallback(async () => {
    // P2P Books reading mode: stay fully offline until the book is closed.
    if (isReadingPaused()) {
      disconnectMeteredRealtime(null);
      return;
    }
```

with:

```tsx

  const syncMeteredRealtime = useCallback(async () => {
    // P2P Books reading mode: stay fully offline until the book is closed.
    // P2P Books window of the Android / Windows app: books only, the chats app keeps the realtime.
    if (isReadingPaused() || isNativeBooksWindow()) {
      disconnectMeteredRealtime(null);
      return;
    }
```

**Edit 6** — in `src/context/AuthContext.tsx` replace this block:

```tsx
    (token: string) => {
      // P2P Books reading mode: no socket while a book is open (reconnects on close).
      if (isReadingPaused()) return;
      if (
        wsRef.current &&
        (wsRef.current.readyState === WebSocket.OPEN ||
```

with:

```tsx
    (token: string) => {
      // P2P Books reading mode: no socket while a book is open (reconnects on close).
      if (isReadingPaused()) return;
      // P2P Books window of the Android / Windows app: no socket (no second ring; the chats app rings).
      if (isNativeBooksWindow()) return;
      if (
        wsRef.current &&
        (wsRef.current.readyState === WebSocket.OPEN ||
```


### File: `src/components/books/P2PBooks.tsx`

**Edit 7** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
} from '../../lib/books/bookSync.ts';
import { useBackHandler } from '../../hooks/useBackHandler.ts';
import { navigateTo } from '../../lib/navigation.ts';
import { isBooksAppLaunch, isRunningAsInstalledApp, rememberBooksUser } from '../../lib/books/booksStandalone.ts';
import { fontPlanFor } from '../../lib/books/bookLang.ts';
import { prefetchFonts } from '../../lib/books/bookFonts.ts';
import BookReader from './BookReader.tsx';
```

with:

```tsx
} from '../../lib/books/bookSync.ts';
import { useBackHandler } from '../../hooks/useBackHandler.ts';
import { navigateTo } from '../../lib/navigation.ts';
import {
  addNativeBooksShortcut,
  isBooksAppLaunch,
  isRunningAsInstalledApp,
  nativeBooksShortcut,
  nativeBooksShortcutMessage,
  rememberBooksUser,
} from '../../lib/books/booksStandalone.ts';
import { fontPlanFor } from '../../lib/books/bookLang.ts';
import { prefetchFonts } from '../../lib/books/bookFonts.ts';
import BookReader from './BookReader.tsx';
```

**Edit 8** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
  const [syncing, setSyncing] = useState(false);
  const [addHome, setAddHome] = useState(startWithAddToHome);
  // Inside the installed P2P Books app there is nothing to add.
  const showAddHome = !(standalone && isRunningAsInstalledApp());
  // Opened from the P2P Books home-screen icon: it is its own app, so no X (it would open the chats
  // inside the Books app) and Back at the library leaves the app instead of going to the chats.
  const booksApp = standalone && isBooksAppLaunch();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const attachForRef = useRef<LocalBook | null>(null);
  const toastTimer = useRef<number | null>(null);
```

with:

```tsx
  const [syncing, setSyncing] = useState(false);
  const [addHome, setAddHome] = useState(startWithAddToHome);
  // Inside the installed P2P Books app there is nothing to add.
  // Opened from the P2P Books home-screen icon: it is its own app, so no X (it would open the chats
  // inside the Books app) and Back at the library leaves the app instead of going to the chats.
  const booksApp = standalone && isBooksAppLaunch();
  // Android app 2.1.6+ / Windows app 2.0.3+ add the P2P Books icon themselves (one tap).
  const nativeShortcut = nativeBooksShortcut();
  const showAddHome = booksApp ? false : nativeShortcut ? true : !(standalone && isRunningAsInstalledApp());
  const fileRef = useRef<HTMLInputElement | null>(null);
  const attachForRef = useRef<LocalBook | null>(null);
  const toastTimer = useRef<number | null>(null);
```

**Edit 9** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
  useBackHandler('books-add-home', addHome, () => setAddHome(false));

  const openAddHome = () => {
    // The home-screen icon must point at /books, so open the library as its own page first.
    if (!standalone) navigateTo('/books?add=1');
    else setAddHome(true);
```

with:

```tsx
  useBackHandler('books-add-home', addHome, () => setAddHome(false));

  const openAddHome = () => {
    if (nativeShortcut) {
      // Inside the Android / Windows app: the app adds the icon itself, no browser needed.
      void addNativeBooksShortcut().then((r) => {
        const msg = nativeBooksShortcutMessage(r);
        if (msg) showToast(msg, r === 'error' ? 'error' : r === 'exists' ? 'info' : 'success');
        else setAddHome(true); // launcher can't pin icons: show the manual steps
      });
      return;
    }
    // The home-screen icon must point at /books, so open the library as its own page first.
    if (!standalone) navigateTo('/books?add=1');
    else setAddHome(true);
```


### File: `src/components/books/AddToHomeSheet.tsx`

**Edit 10** — in `src/components/books/AddToHomeSheet.tsx` replace this block:

```tsx
import { motion } from 'motion/react';
import { Check, Copy, Download, MoreVertical, Share, SquarePlus, X } from 'lucide-react';
import {
  BOOKS_INSTALL_READY,
  canInstallBooks,
  deviceKind,
  installBooks,
} from '../../lib/books/booksStandalone.ts';

interface Props {
```

with:

```tsx
import { motion } from 'motion/react';
import { Check, Copy, Download, MoreVertical, Share, SquarePlus, X } from 'lucide-react';
import {
  addNativeBooksShortcut,
  BOOKS_INSTALL_READY,
  canInstallBooks,
  deviceKind,
  installBooks,
  nativeBooksShortcut,
  nativeBooksShortcutMessage,
} from '../../lib/books/booksStandalone.ts';

interface Props {
```

**Edit 11** — in `src/components/books/AddToHomeSheet.tsx` replace this block:

```tsx
export default function AddToHomeSheet({ onClose, showToast }: Props) {
  const [canInstall, setCanInstall] = useState(canInstallBooks());
  const [copied, setCopied] = useState(false);
  const kind = deviceKind();
  const link = `${window.location.origin}/books`;

```

with:

```tsx
export default function AddToHomeSheet({ onClose, showToast }: Props) {
  const [canInstall, setCanInstall] = useState(canInstallBooks());
  const [copied, setCopied] = useState(false);
  // Android app 2.1.6+ / Windows app 2.0.3+: the app adds the icon itself (no Chrome, no link).
  const [native, setNative] = useState(nativeBooksShortcut());
  const [adding, setAdding] = useState(false);
  const kind = deviceKind();
  const link = `${window.location.origin}/books`;

```

**Edit 12** — in `src/components/books/AddToHomeSheet.tsx` replace this block:

```tsx
    } else if (r === 'unavailable') setCanInstall(false);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
```

with:

```tsx
    } else if (r === 'unavailable') setCanInstall(false);
  };

  const addNative = async () => {
    if (adding) return;
    setAdding(true);
    const r = await addNativeBooksShortcut();
    setAdding(false);
    const msg = nativeBooksShortcutMessage(r);
    if (msg) {
      showToast(msg, r === 'error' ? 'error' : r === 'exists' ? 'info' : 'success');
      if (r !== 'error') onClose();
    } else {
      setNative(null); // this launcher cannot pin icons: show the manual steps
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
```

**Edit 13** — in `src/components/books/AddToHomeSheet.tsx` replace this block:

```tsx
        </div>

        <div className="px-4 pb-4 space-y-4">
          {canInstall && (
            <button
              type="button"
              onClick={() => void install()}
```

with:

```tsx
        </div>

        <div className="px-4 pb-4 space-y-4">
          {native && (
            <button
              type="button"
              onClick={() => void addNative()}
              disabled={adding}
              className="pb-pill pb-press w-full h-12 text-white font-semibold flex items-center justify-center gap-2"
              style={{ background: 'var(--pb-accent)', opacity: adding ? 0.7 : 1 }}
            >
              <SquarePlus className="w-5 h-5" /> {native === 'windows' ? 'Add to Desktop' : 'Add to Home Screen'}
            </button>
          )}

          {!native && canInstall && (
            <button
              type="button"
              onClick={() => void install()}
```

**Edit 14** — in `src/components/books/AddToHomeSheet.tsx` replace this block:

```tsx
            </button>
          )}

          {kind === 'ios' && (
            <ol className="space-y-3">
              <Step n={1}>
                Open this page in <b>Safari</b> and tap <Share className="inline w-4 h-4 -mt-1" /> <b>Share</b>.
```

with:

```tsx
            </button>
          )}

          {!native && kind === 'ios' && (
            <ol className="space-y-3">
              <Step n={1}>
                Open this page in <b>Safari</b> and tap <Share className="inline w-4 h-4 -mt-1" /> <b>Share</b>.
```

**Edit 15** — in `src/components/books/AddToHomeSheet.tsx` replace this block:

```tsx
            </ol>
          )}

          {kind === 'android' && !canInstall && (
            <ol className="space-y-3">
              <Step n={1}>
                In Chrome, tap the <MoreVertical className="inline w-4 h-4 -mt-1" /> menu (top right).
```

with:

```tsx
            </ol>
          )}

          {!native && kind === 'android' && !canInstall && (
            <ol className="space-y-3">
              <Step n={1}>
                In Chrome, tap the <MoreVertical className="inline w-4 h-4 -mt-1" /> menu (top right).
```

**Edit 16** — in `src/components/books/AddToHomeSheet.tsx` replace this block:

```tsx
            </ol>
          )}

          {kind === 'android-app' && (
            <ol className="space-y-3">
              <Step n={1}>Copy the P2P Books link below.</Step>
              <Step n={2}>
```

with:

```tsx
            </ol>
          )}

          {!native && kind === 'android-app' && (
            <ol className="space-y-3">
              <Step n={1}>Copy the P2P Books link below.</Step>
              <Step n={2}>
```

**Edit 17** — in `src/components/books/AddToHomeSheet.tsx` replace this block:

```tsx
            </ol>
          )}

          {kind === 'desktop' && !canInstall && (
            <ol className="space-y-3">
              <Step n={1}>
                <b>Chrome / Edge:</b> click the install icon in the address bar, or open the{' '}
```

with:

```tsx
            </ol>
          )}

          {!native && kind === 'desktop' && !canInstall && (
            <ol className="space-y-3">
              <Step n={1}>
                <b>Chrome / Edge:</b> click the install icon in the address bar, or open the{' '}
```

**Edit 18** — in `src/components/books/AddToHomeSheet.tsx` replace this block:

```tsx
            </ol>
          )}

          <div className="pb-glass rounded-2xl flex items-center gap-2 pl-3 pr-1.5 h-11">
            <span className="flex-1 truncate text-[13px] font-medium">{link}</span>
            <button type="button" onClick={() => void copy()} className="pb-pill pb-press h-8 px-3 text-[13px] font-semibold flex items-center gap-1.5">
```

with:

```tsx
            </ol>
          )}

          {!native && (
          <div className="pb-glass rounded-2xl flex items-center gap-2 pl-3 pr-1.5 h-11">
            <span className="flex-1 truncate text-[13px] font-medium">{link}</span>
            <button type="button" onClick={() => void copy()} className="pb-pill pb-press h-8 px-3 text-[13px] font-semibold flex items-center gap-1.5">
```

**Edit 19** — in `src/components/books/AddToHomeSheet.tsx` replace this block:

```tsx
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>

          <p className="text-[12px] leading-relaxed" style={{ color: 'var(--pb-fg-2)' }}>
            Open P2P Books once while online on this device so it is saved for offline use. Books you read, your
            place, highlights and settings stay on this device; anything changed while offline is saved to your
            account automatically when the website is back.
          </p>
        </div>
      </motion.div>
    </>
```

with:

```tsx
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          )}
        </div>
      </motion.div>
    </>
```


---

## Checks after applying
- `npm run lint` (tsc --noEmit) passes and `npm run build` succeeds.
- The text "Open P2P Books once while online" no longer appears anywhere in `src/`.
- After publishing:
  1. **Website / PWA:** the Add to Home Screen sheet still shows the browser steps and link, without the long paragraph.
  2. **Android app 2.1.6:** open P2P Books and tap the + button. Android asks "Add to home screen?". The new P2P Books icon opens the library with no X, and Back leaves it.
  3. **Windows app 2.0.3:** open P2P Books and tap the + button. "P2P Books" appears on the desktop and in the Start menu, and opens in its own window with no X.
