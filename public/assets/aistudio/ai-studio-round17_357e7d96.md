# Round 17: P2P Books home-screen app shows an X that opens p2p chats inside it

This applies on top of the current `main` (Round 15). It does not touch the Round 16 files (`server/fcm.ts`, `src/db/schema.ts`), so Round 16 and Round 17 can be applied in either order.

Rules for applying:
- Apply EVERYTHING exactly as written. Make the exact edits in order.
- Do not rewrite, reorder or "simplify" anything.
- Do NOT commit `.data/`.
- No new npm packages. No database / `schema.ts` changes in this round.
- Never delete or rename `public/sw.js` / the service worker.

## What this fixes

### "P2P Books added to the home screen shows an X. Tapping it opens p2p chats inside the Books app, so two apps are open at once"
**Wanted behaviour:**
- **P2P Books opened from p2p chats** (the Books button, the "Add to Home Screen" page, or the long-press shortcut on the p2p icon): the X is shown and goes back to the chats. This is unchanged.
- **P2P Books opened from its own home-screen icon:** it is its own app.
  - **No X.**
  - The Back button at the library leaves the app instead of opening the chats.

**How it works (`src/lib/books/booksStandalone.ts`):**
- `captureBooksLaunchMode()` runs once at the very start (`src/main.tsx`), before the app changes the URL.
- It decides "Books app" only when **all** of these are true at the first page load of this window:
  - the page started on `/books`;
  - it runs as an installed app (`display-mode: standalone`, or iOS `navigator.standalone`);
  - it is not the Android or Windows p2p app (`window.P2PNative` / `window.__P2P_DESKTOP__`);
  - the URL does not have `source=p2p`.
- The result is kept in `sessionStorage` (`p2p_books_launch_v1`). A reload keeps it, and a window that started on the chats always keeps the X. Every home-screen app window has its own `sessionStorage`.
- **Launch URLs:**
  - `public/books.webmanifest` `start_url` is now `/books?source=books-app`. The `id` stays `/books`, so existing installs keep working.
  - Older icons that open plain `/books`, and iPhone icons saved on `/books?add=1`, are also treated as the Books app.
  - The long-press shortcut in the main manifest (`vite.config.ts`) now opens `/books?source=p2p`, so it keeps the X.
- **`P2PBooks.tsx`:**
  - In Books-app mode the X button is not rendered; an empty placeholder keeps the top bar layout.
  - The library's Back handler is off in Books-app mode.
- **`BooksPage.tsx`:** in Books-app mode, the "Add to Home Screen" sheet never opens by itself, even if an iPhone icon was saved on `/books?add=1`.


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `src/lib/books/booksStandalone.ts`

**Edit 1** — in `src/lib/books/booksStandalone.ts` replace this block:

```ts
  return path === '/books' || path.startsWith('/books/');
}

// ---------------------------------------------------------------------------
// Own manifest / icon while /books is open
// ---------------------------------------------------------------------------
```

with:

```ts
  return path === '/books' || path.startsWith('/books/');
}

// ---------------------------------------------------------------------------
// Opened from the P2P Books home-screen icon, or from inside p2p chats?
//
// From the home-screen icon, P2P Books is its own app: no close (X) button and Back leaves the app.
// Otherwise the X would open p2p chats inside the Books app window, so two copies of the app would be
// open at once. Opened from p2p chats (the Books button, "Add to Home Screen", the long-press shortcut
// on the p2p icon), the X stays and goes back to the chats.
//
// The decision is made once per window, at the first page load (main.tsx), and kept in
// sessionStorage, so a reload keeps it. Every home-screen app window has its own sessionStorage.
// ---------------------------------------------------------------------------
const LAUNCH_KEY = 'p2p_books_launch_v1';
let booksAppLaunch: boolean | null = null;

function decideBooksAppLaunch(): boolean {
  if (!isBooksPath()) return false; // this window started on the chats
  const w = window as unknown as { P2PNative?: unknown; __P2P_DESKTOP__?: unknown };
  if (w.P2PNative || w.__P2P_DESKTOP__) return false; // Android / Windows p2p app: always has the X
  if (!isRunningAsInstalledApp()) return false; // normal browser tab
  const params = new URLSearchParams(window.location.search);
  if (params.get('source') === 'p2p') return false; // long-press shortcut on the p2p chats icon
  // P2P Books icon: start_url /books?source=books-app, /books on older icons, or on iPhone the address
  // that was open when the icon was added (/books or /books?add=1). Opening Books from the chats never
  // gets here: that window started on the chats, so it was already decided "from chats" at its first load.
  return true;
}

/** Call once, as early as possible (main.tsx), before the app changes the URL. */
export function captureBooksLaunchMode(): boolean {
  if (booksAppLaunch !== null) return booksAppLaunch;
  let stored: string | null = null;
  try {
    stored = sessionStorage.getItem(LAUNCH_KEY);
  } catch {
    // ignore
  }
  if (stored === '1' || stored === '0') {
    booksAppLaunch = stored === '1';
  } else {
    booksAppLaunch = decideBooksAppLaunch();
    try {
      sessionStorage.setItem(LAUNCH_KEY, booksAppLaunch ? '1' : '0');
    } catch {
      // ignore
    }
  }
  return booksAppLaunch;
}

/** True when this window is the P2P Books home-screen app (no X, Back leaves the app). */
export function isBooksAppLaunch(): boolean {
  return booksAppLaunch ?? captureBooksLaunchMode();
}

// ---------------------------------------------------------------------------
// Own manifest / icon while /books is open
// ---------------------------------------------------------------------------
```


### File: `src/main.tsx`

**Edit 2** — in `src/main.tsx` replace this block:

```tsx
import './index.css';
import { initLiquidGlass } from './lib/liquidGlass.ts';
import { initPerf } from './lib/perf.ts';
import { applyBooksAppIdentity, isBooksPath, listenForBooksInstall } from './lib/books/booksStandalone.ts';

initPerf();
initLiquidGlass();
// P2P Books home-screen app: own manifest/icon on /books, install prompt captured early.
listenForBooksInstall();
if (typeof window !== 'undefined' && isBooksPath()) applyBooksAppIdentity();

if (typeof window !== 'undefined') {
```

with:

```tsx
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
```


### File: `src/pages/BooksPage.tsx`

**Edit 3** — in `src/pages/BooksPage.tsx` replace this block:

```tsx
import {
  applyBooksAppIdentity,
  booksUserId,
} from '../lib/books/booksStandalone.ts';

const P2PBooks = lazy(() => import('../components/books/P2PBooks.tsx'));
```

with:

```tsx
import {
  applyBooksAppIdentity,
  booksUserId,
  isBooksAppLaunch,
} from '../lib/books/booksStandalone.ts';

const P2PBooks = lazy(() => import('../components/books/P2PBooks.tsx'));
```

**Edit 4** — in `src/pages/BooksPage.tsx` replace this block:

```tsx

  return (
    <Suspense fallback={<div className="min-h-[100dvh] bg-[#F2F2F7] dark:bg-black" />}>
      <P2PBooks userId={uid} onClose={close} standalone startWithAddToHome={addToHome} />
    </Suspense>
  );
}
```

with:

```tsx

  return (
    <Suspense fallback={<div className="min-h-[100dvh] bg-[#F2F2F7] dark:bg-black" />}>
      {/* An iPhone home-screen icon may have been saved on /books?add=1: never reopen the sheet there. */}
      <P2PBooks userId={uid} onClose={close} standalone startWithAddToHome={addToHome && !isBooksAppLaunch()} />
    </Suspense>
  );
}
```


### File: `src/components/books/P2PBooks.tsx`

**Edit 5** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
} from '../../lib/books/bookSync.ts';
import { useBackHandler } from '../../hooks/useBackHandler.ts';
import { navigateTo } from '../../lib/navigation.ts';
import { isRunningAsInstalledApp, rememberBooksUser } from '../../lib/books/booksStandalone.ts';
import { fontPlanFor } from '../../lib/books/bookLang.ts';
import { prefetchFonts } from '../../lib/books/bookFonts.ts';
import BookReader from './BookReader.tsx';
```

with:

```tsx
} from '../../lib/books/bookSync.ts';
import { useBackHandler } from '../../hooks/useBackHandler.ts';
import { navigateTo } from '../../lib/navigation.ts';
import { isBooksAppLaunch, isRunningAsInstalledApp, rememberBooksUser } from '../../lib/books/booksStandalone.ts';
import { fontPlanFor } from '../../lib/books/bookLang.ts';
import { prefetchFonts } from '../../lib/books/bookFonts.ts';
import BookReader from './BookReader.tsx';
```

**Edit 6** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
  const [addHome, setAddHome] = useState(startWithAddToHome);
  // Inside the installed P2P Books app there is nothing to add.
  const showAddHome = !(standalone && isRunningAsInstalledApp());
  const fileRef = useRef<HTMLInputElement | null>(null);
  const attachForRef = useRef<LocalBook | null>(null);
  const toastTimer = useRef<number | null>(null);
```

with:

```tsx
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

**Edit 7** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  useBackHandler('books-library', true, onClose);
  useBackHandler('books-action', Boolean(actionFor || infoFor || menuOpen), () => {
    setActionFor(null);
    setInfoFor(null);
```

with:

```tsx
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  useBackHandler('books-library', !booksApp, onClose);
  useBackHandler('books-action', Boolean(actionFor || infoFor || menuOpen), () => {
    setActionFor(null);
    setInfoFor(null);
```

**Edit 8** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx

      {/* ---------- top bar ---------- */}
      <div className="absolute left-0 right-0 z-10 flex items-center justify-between px-4" style={{ top: 'calc(env(safe-area-inset-top) + 10px)' }}>
        <button type="button" onClick={onClose} aria-label="Close P2P Books" className="pb-glass pb-icon-btn pb-press">
          <X className="w-5 h-5" strokeWidth={2.2} />
        </button>
        <div className="flex items-center gap-2">
          {showAddHome && !syncing && !importing && (
            <button
```

with:

```tsx

      {/* ---------- top bar ---------- */}
      <div className="absolute left-0 right-0 z-10 flex items-center justify-between px-4" style={{ top: 'calc(env(safe-area-inset-top) + 10px)' }}>
        {booksApp ? (
          <span aria-hidden />
        ) : (
          <button type="button" onClick={onClose} aria-label="Close P2P Books" className="pb-glass pb-icon-btn pb-press">
            <X className="w-5 h-5" strokeWidth={2.2} />
          </button>
        )}
        <div className="flex items-center gap-2">
          {showAddHome && !syncing && !importing && (
            <button
```


### File: `public/books.webmanifest`

**Edit 9** — in `public/books.webmanifest` replace this block:

```json
  "name": "P2P Books",
  "short_name": "Books",
  "description": "Your books, on your device. Works offline.",
  "start_url": "/books",
  "scope": "/books",
  "display": "standalone",
  "orientation": "any",
```

with:

```json
  "name": "P2P Books",
  "short_name": "Books",
  "description": "Your books, on your device. Works offline.",
  "start_url": "/books?source=books-app",
  "scope": "/books",
  "display": "standalone",
  "orientation": "any",
```


### File: `vite.config.ts`

**Edit 10** — in `vite.config.ts` replace this block:

```ts
              name: 'P2P Books',
              short_name: 'Books',
              description: 'Open your library',
              url: '/books',
              icons: [{ src: '/books-192.png', sizes: '192x192', type: 'image/png' }],
            },
          ],
```

with:

```ts
              name: 'P2P Books',
              short_name: 'Books',
              description: 'Open your library',
              url: '/books?source=p2p',
              icons: [{ src: '/books-192.png', sizes: '192x192', type: 'image/png' }],
            },
          ],
```


---

## Checks after applying
- `npm run lint` (tsc --noEmit) passes and `npm run build` succeeds.
- `dist/books.webmanifest` contains `"start_url": "/books?source=books-app"`, and `dist/manifest.webmanifest` contains `/books?source=p2p`.
- After publishing:
  1. Open p2p chats and tap the Books button. The X is shown and closes back to the chats.
  2. Open P2P Books from its home-screen icon. There is no X. Back at the library leaves the app; it does not open the chats.
  3. Long-press the p2p chats icon and choose "P2P Books". The X is shown.
- Already-installed Books icons get the fix as soon as users open them online once (new service worker). No need to re-add the icon.
