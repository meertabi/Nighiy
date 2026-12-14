# Round 15: Dark mode keeps turning Light + P2P Books does not work on iPhone (old and new iOS)

This applies on top of the current `main` (commit `b2be267`, Round 14 "P2P Books").

Rules for applying:
- Apply EVERYTHING exactly as written. First create the new file with exactly the content shown, then make the exact edits in order.
- Do not rewrite, reorder or "simplify" anything.
- Do NOT commit `.data/`.
- **No new npm packages. No database / `schema.ts` changes.**

## What this fixes

### 1. "I turned on Dark mode, but when I come back after a while it is Light again"
**Cause:**
- On every start, the app asked the server for the saved theme and applied it over the phone's own choice.
- When the server had an old value, the user's Dark choice was replaced by Light. The server can hold an old value when:
  - a fresh instance had to load from the cloud database after an idle period;
  - the cloud write of the theme change never landed (it was fire-and-forget);
  - the settings row was missing (the server then defaults to `'light'`).

**Fix:**
- **Light/Dark is now a per-device choice, like WhatsApp and Telegram.**
  - As soon as the user picks a theme on a device, it is remembered (`localStorage p2p_theme_explicit = '1'`), and the server value never overrides it again on that device.
  - The server copy only seeds new devices / fresh logins.
- If the server holds a different (old) value, the device repairs the server with its own choice.
- **Migration:** devices that chose a theme before this update are detected automatically. A saved theme that differs from the phone's own light/dark setting was picked by the user.
- **Server:** `PUT /api/settings` now waits (max 6 s) until the change reached the cloud database and returns `cloudSaved: true|false`. The client clears `p2p_theme_dirty` only after `cloudSaved` is true; otherwise it retries on the next session.

### 2. P2P Books on iPhone / iPad: books don't open, no covers
There were three separate causes. Each one alone breaks P2P Books on iPhones.

1. **Safari refuses Blobs inside IndexedDB.**
   - The error is "Error preparing Blob/File data to be stored in object store". Safari also cannot re-write a record that holds a Blob read back from IndexedDB.
   - So the book file and the cover were never saved: no cover, and nothing to open. Reproduced with the WebKit engine: the old build saves 0 files there.
   - **Fix (`bookStore.ts`):**
     - Covers are always stored as bytes (`{ __bytes: ArrayBuffer, type }`).
     - Book files are stored as bytes on Apple devices (and whenever a Blob write fails).
     - Old records in Blob form are still read. The rest of the app still sees `cover: Blob | null`. Covers keep stable Blob objects, so cover URLs stay cached.
2. **The e-book engine needs iOS 17.4+.**
   - foliate-js uses `Object.groupBy` / `Map.groupBy` (Safari 17.4), `Array.prototype.at` / `findLast` (15.4) and similar.
   - On iOS 15–17.3, EPUB import fails: the title becomes the file name, there is no cover, and the book never opens.
   - **Fix:** a new `src/lib/polyfills.ts` (only fills what is missing). It is the first import in `src/main.tsx`.
3. **Syntax that older Safari cannot parse at all (iOS 15–16.3).**
   - A regex lookbehind in foliate-js `paginator.js` stops the whole reader chunk from loading.
   - So do class `static {}` blocks (in the reader, the PDF engine and three.js).
   - **Fixes:**
     - `build.target` now includes `safari15` / `ios15`, so the syntax is lowered.
     - A tiny Vite plugin `p2p-books-safari-compat` rewrites the lookbehind to an equivalent capture group. It also skips a late re-layout after a book was closed, which threw an error in Safari.
     - The same lookbehind in `continuousScroller.ts` is rewritten.
     - `shrinkCover` falls back to an `<img>` when `createImageBitmap` is missing.

- **PDF:** P2P Books now uses the pdf.js **legacy** build (`pdfjs-dist/legacy/build/pdf.mjs`, same package, already installed).
  - The modern build needs very new browsers (`Promise.try`, `Math.sumPrecise`, `Map.getOrInsert` …).
  - The worker is bundled by Vite (`?worker&url`), so it is transpiled for older Safari too. It stays out of the precache and is cached on first use as before.
- A closed-book race in `pdfBook.ts` `render()` is guarded.

**Tested:**
- WebKit engine (Safari's engine): add EPUB + PDF + Urdu books → titles, covers, and all books open. The old build saves no files and opens nothing.
- Chromium with all the newer APIs removed (to emulate iOS 15–17.3): everything works. The old build shows file names, no covers, and nothing opens.
- Dark mode: a device with Dark + a server with old Light → stays Dark, and the server is repaired. A device that never chose gets the server's theme.

## New files (create each with exactly this content)


### New file: `src/lib/polyfills.ts`

```ts
/**
 * Small polyfills for older iPhones / iPads (iOS 15 – 17.3) and older Android WebViews.
 *
 * P2P Books' e-book engine (foliate-js) uses Object.groupBy / Map.groupBy (Safari 17.4+),
 * Array.prototype.at / findLast (Safari 15.4+) and friends. Without these, EPUB files cannot
 * be imported or opened on those devices (no cover, nothing opens).
 *
 * Each polyfill is only installed when the browser does not have the feature, so modern
 * browsers are untouched. When any polyfill was needed, `window.__p2pLegacyBrowser` is set,
 * which lets P2P Books load the legacy (older-browser) build of pdf.js.
 *
 * This file must be the FIRST import in src/main.tsx.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
let legacy = false;

function define(target: any, name: string, value: unknown) {
  if (!target || typeof target[name] !== 'undefined') return;
  legacy = true;
  try {
    Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false });
  } catch {
    try {
      target[name] = value;
    } catch {
      // ignore
    }
  }
}

function at(this: any, n: number) {
  const len = this.length >>> 0;
  let i = Math.trunc(Number(n)) || 0;
  if (i < 0) i += len;
  return i < 0 || i >= len ? undefined : this[i];
}

if (typeof window !== 'undefined' || typeof self !== 'undefined') {
  // ---- Object.groupBy / Map.groupBy (Safari 17.4) ----
  define(Object, 'groupBy', function groupBy(items: Iterable<any>, fn: (item: any, index: number) => PropertyKey) {
    const out: Record<PropertyKey, any[]> = Object.create(null);
    let i = 0;
    for (const item of items) {
      const key = fn(item, i++);
      (out[key as any] ||= []).push(item);
    }
    return out;
  });
  define(Map, 'groupBy', function groupBy(items: Iterable<any>, fn: (item: any, index: number) => unknown) {
    const out = new Map<unknown, any[]>();
    let i = 0;
    for (const item of items) {
      const key = fn(item, i++);
      const list = out.get(key);
      if (list) list.push(item);
      else out.set(key, [item]);
    }
    return out;
  });

  // ---- .at() (Safari 15.4) ----
  define(Array.prototype, 'at', at);
  define(String.prototype, 'at', at);
  const typedProto = Object.getPrototypeOf(Int8Array.prototype);
  define(typedProto, 'at', at);

  // ---- findLast / findLastIndex (Safari 15.4) ----
  define(Array.prototype, 'findLast', function findLast(this: any[], fn: (v: any, i: number, a: any[]) => unknown, thisArg?: unknown) {
    for (let i = this.length - 1; i >= 0; i--) if (fn.call(thisArg, this[i], i, this)) return this[i];
    return undefined;
  });
  define(Array.prototype, 'findLastIndex', function findLastIndex(this: any[], fn: (v: any, i: number, a: any[]) => unknown, thisArg?: unknown) {
    for (let i = this.length - 1; i >= 0; i--) if (fn.call(thisArg, this[i], i, this)) return i;
    return -1;
  });

  // ---- toSorted / toReversed (Safari 16) ----
  define(Array.prototype, 'toSorted', function toSorted(this: any[], cmp?: (a: any, b: any) => number) {
    return Array.prototype.slice.call(this).sort(cmp);
  });
  define(Array.prototype, 'toReversed', function toReversed(this: any[]) {
    return Array.prototype.slice.call(this).reverse();
  });

  // ---- Object.hasOwn (Safari 15.4) ----
  define(Object, 'hasOwn', function hasOwn(obj: object, key: PropertyKey) {
    return Object.prototype.hasOwnProperty.call(Object(obj), key);
  });

  // ---- Promise.withResolvers (Safari 17.4) ----
  define(Promise, 'withResolvers', function withResolvers<T>() {
    let resolve!: (v: T | PromiseLike<T>) => void;
    let reject!: (e?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  });

  // ---- crypto.randomUUID (Safari 15.4) ----
  try {
    const c: any = (globalThis as any).crypto;
    if (c && typeof c.getRandomValues === 'function' && typeof c.randomUUID !== 'function') {
      define(c, 'randomUUID', function randomUUID() {
        const b = c.getRandomValues(new Uint8Array(16));
        b[6] = (b[6] & 0x0f) | 0x40;
        b[8] = (b[8] & 0x3f) | 0x80;
        const h = Array.from(b, (x: number) => x.toString(16).padStart(2, '0')).join('');
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
      });
    }
  } catch {
    // ignore
  }

  // pdf.js' modern build also needs these (Safari 17.4+ / 18); flag older engines.
  if (typeof (Array.prototype as any).toSpliced !== 'function' || typeof (globalThis as any).structuredClone !== 'function') {
    legacy = true;
  }

  try {
    (globalThis as any).__p2pLegacyBrowser = legacy;
  } catch {
    // ignore
  }
}

export const isLegacyBrowser = (): boolean => Boolean((globalThis as any).__p2pLegacyBrowser);
```


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `vite.config.ts`

**Edit 1** — in `vite.config.ts` replace this block:

```ts
    plugins: [
      react(),
      tailwindcss(),
      // P2P Books home-screen icons (stored as text in src/lib/books/booksIconsData.ts).
      // Emitted before the PWA plugin builds its precache list, so they work offline too.
      {
```

with:

```ts
    plugins: [
      react(),
      tailwindcss(),
      // P2P Books on older iPhones (iOS 15 – 16.3): foliate-js uses a regex lookbehind, which
      // older Safari cannot even parse (the whole reader chunk fails to load). Rewrite it to an
      // equivalent capture group. Build targets below lower the rest of the syntax.
      // Also: skip a late re-layout after the book was closed (Safari threw an error there).
      {
        name: 'p2p-books-safari-compat',
        enforce: 'pre',
        transform(code, id) {
          if (!id.includes('foliate-js') || !id.includes('paginator')) return null;
          return {
            code: code
              .split(".replace(/(?<=[{\\s;])-epub-/gi, '')")
              .join(".replace(/([{\\s;])-epub-/gi, '$1')")
              // closing a book while a page is still laying out: the frame is already gone
              .split('    expand() {\n        const { documentElement } = this.document\n')
              .join('    expand() {\n        if (!this.document) return\n        const { documentElement } = this.document\n'),
            map: null,
          };
        },
      },
      // P2P Books home-screen icons (stored as text in src/lib/books/booksIconsData.ts).
      // Emitted before the PWA plugin builds its precache list, so they work offline too.
      {
```

**Edit 2** — in `vite.config.ts` replace this block:

```ts
          // downloads only the fonts of the books they open, and keeps them for offline use.
          globIgnores: [
            '**/assets/{noto-*,frank-ruhl-libre-*,pt-serif-*,literata-*,eb-garamond-*,crimson-pro-*}.woff2',
          ],
          cleanupOutdatedCaches: true,
          clientsClaim: true,
```

with:

```ts
          // downloads only the fonts of the books they open, and keeps them for offline use.
          globIgnores: [
            '**/assets/{noto-*,frank-ruhl-libre-*,pt-serif-*,literata-*,eb-garamond-*,crimson-pro-*}.woff2',
            '**/assets/pdf.worker*',
          ],
          cleanupOutdatedCaches: true,
          clientsClaim: true,
```

**Edit 3** — in `vite.config.ts` replace this block:

```ts
      ],
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
```

with:

```ts
      ],
    },
    build: {
      // Older iPhones / iPads (iOS 15+) must be able to parse every chunk: class static blocks
      // and other newer syntax are lowered for Safari 15.
      target: ['safari15', 'ios15', 'chrome100', 'edge100', 'firefox100'],
      rollupOptions: {
        output: {
          manualChunks(id) {
```


### File: `src/main.tsx`

**Edit 4** — in `src/main.tsx` replace this block:

```tsx
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
```

with:

```tsx
// Must stay the first import: polyfills for older iPhones (P2P Books' e-book engine needs them).
import './lib/polyfills.ts';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
```


### File: `src/context/ThemeContext.tsx`

**Edit 5** — in `src/context/ThemeContext.tsx` replace this block:

```tsx
    .then(() => root.classList.remove('vt-theme'));
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem('p2p_theme');
      if (saved === 'dark' || saved === 'light') return saved;
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        return 'dark';
```

with:

```tsx
    .then(() => root.classList.remove('vt-theme'));
}

/**
 * Light/Dark is a per-device choice (like WhatsApp / Telegram). Once the user picks a theme on a
 * device (`p2p_theme_explicit` = '1'), the server value never overrides it again — the server copy
 * only seeds new devices. This stops "I turned on Dark mode but after a while it is Light again",
 * which happened when the server answered with an old/missing value (cold start, a cloud write
 * that did not land, a fresh instance).
 */
export const THEME_EXPLICIT_KEY = 'p2p_theme_explicit';

export function isThemeExplicit(): boolean {
  try {
    return localStorage.getItem(THEME_EXPLICIT_KEY) === '1';
  } catch {
    return false;
  }
}

function markThemeExplicit(): void {
  try {
    localStorage.setItem(THEME_EXPLICIT_KEY, '1');
  } catch {
    // Ignore
  }
}

/** One-time upgrade for devices that chose a theme before this flag existed. */
function migrateThemeExplicit(saved: string | null, prefersDark: boolean): void {
  try {
    if (localStorage.getItem(THEME_EXPLICIT_KEY) !== null) return;
    if (saved !== 'dark' && saved !== 'light') return;
    // A saved theme that differs from the phone's own setting was picked by the user.
    localStorage.setItem(THEME_EXPLICIT_KEY, (saved === 'dark') !== prefersDark ? '1' : '0');
  } catch {
    // Ignore
  }
}

/**
 * Saves the theme to the account. `p2p_theme_dirty` is only cleared once the server confirms the
 * value really reached the cloud database (`cloudSaved`), otherwise it is retried next session.
 */
export function pushThemeToServer(next: ThemeMode): void {
  if (!getAuthToken()) return;
  apiRequest<{ cloudSaved?: boolean }>('/settings', {
    method: 'PUT',
    body: JSON.stringify({ theme: next }),
  })
    .then((res) => {
      if (res && res.cloudSaved === false) return;
      try {
        if (localStorage.getItem('p2p_theme') === next) localStorage.removeItem('p2p_theme_dirty');
      } catch {
        // Ignore
      }
    })
    .catch(() => {});
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem('p2p_theme');
      migrateThemeExplicit(saved, Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches));
      if (saved === 'dark' || saved === 'light') return saved;
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        return 'dark';
```

**Edit 6** — in `src/context/ThemeContext.tsx` replace this block:

```tsx
    } catch {
      if (options?.syncServer === false) return;
    }

    if (getAuthToken()) {
      apiRequest('/settings', {
        method: 'PUT',
        body: JSON.stringify({ theme: next }),
      })
        .then(() => {
          try {
            localStorage.removeItem('p2p_theme_dirty');
          } catch {
            // Ignore
          }
        })
        .catch(() => {});
    }
  }, []);

  const toggleTheme = useCallback(() => {
```

with:

```tsx
    } catch {
      if (options?.syncServer === false) return;
    }
    markThemeExplicit();
    pushThemeToServer(next);
  }, []);

  const toggleTheme = useCallback(() => {
```

**Edit 7** — in `src/context/ThemeContext.tsx` replace this block:

```tsx
      } catch {
        // Ignore
      }
      if (getAuthToken()) {
        apiRequest('/settings', {
          method: 'PUT',
          body: JSON.stringify({ theme: next }),
        })
          .then(() => {
            try {
              localStorage.removeItem('p2p_theme_dirty');
            } catch {
              // Ignore
            }
          })
          .catch(() => {});
      }
      return next;
    }));
  }, []);
```

with:

```tsx
      } catch {
        // Ignore
      }
      markThemeExplicit();
      pushThemeToServer(next);
      return next;
    }));
  }, []);
```


### File: `src/context/AuthContext.tsx`

**Edit 8** — in `src/context/AuthContext.tsx` replace this block:

```tsx
import { clearAllOfflineDataForUser } from '../lib/offlineStore.ts';
import { nativeRegisterPush, nativeUnregisterPush } from '../lib/nativeAndroid.ts';
import { clearShellCache, readShellCache, writeShellCache } from '../lib/shellCache.ts';
import { useTheme } from './ThemeContext.tsx';

export type WsEventHandler = (event: string, data: Record<string, unknown>) => void;

```

with:

```tsx
import { clearAllOfflineDataForUser } from '../lib/offlineStore.ts';
import { nativeRegisterPush, nativeUnregisterPush } from '../lib/nativeAndroid.ts';
import { clearShellCache, readShellCache, writeShellCache } from '../lib/shellCache.ts';
import { isThemeExplicit, pushThemeToServer, useTheme } from './ThemeContext.tsx';

export type WsEventHandler = (event: string, data: Record<string, unknown>) => void;

```

**Edit 9** — in `src/context/AuthContext.tsx` replace this block:

```tsx
  const syncThemeWithServer = useCallback((serverTheme?: ThemeMode | null) => {
    const dirty = isThemeDirty();
    const localTheme = readLocalThemePreference();
    if (dirty && localTheme) {
      apiRequest('/settings', {
        method: 'PUT',
        body: JSON.stringify({ theme: localTheme }),
      })
        .then(() => clearThemeDirty())
        .catch(() => {});
      return;
    }
    if (serverTheme) {
```

with:

```tsx
  const syncThemeWithServer = useCallback((serverTheme?: ThemeMode | null) => {
    const dirty = isThemeDirty();
    const localTheme = readLocalThemePreference();
    // The theme picked on this device always wins; the server copy only seeds new devices.
    // If the server holds an old value (or never received the change), repair it.
    if (localTheme && (dirty || isThemeExplicit())) {
      if (dirty || serverTheme !== localTheme) pushThemeToServer(localTheme);
      return;
    }
    if (serverTheme) {
```


### File: `server/routes.ts`

**Edit 10** — in `server/routes.ts` replace this block:

```ts
    });
  });

  router.put('/settings', requireAuth, (req: AuthedRequest, res) => {
    const {
      theme,
      photoVisibility,
```

with:

```ts
    });
  });

  router.put('/settings', requireAuth, async (req: AuthedRequest, res) => {
    try {
    const {
      theme,
      photoVisibility,
```

**Edit 11** — in `server/routes.ts` replace this block:

```ts
      void persistProfileToCloud(req.userId!).catch(() => {});
    }

    void persistUserSettingsToCloud(req.userId!).catch(() => {});

    const updated = db
      .prepare('SELECT * FROM user_settings WHERE user_id = ?')
      .get(req.userId!) as unknown as SettingsRow & { theme: string; encrypted_key_backup: string | null };

    res.json({
      settings: {
        theme: updated.theme,
        photoVisibility: updated.photo_visibility,
```

with:

```ts
      void persistProfileToCloud(req.userId!).catch(() => {});
    }

    // Wait (max 6 s) until the change reached the cloud database, so it survives restarts and
    // new server instances. The client keeps retrying when this reports cloudSaved: false.
    const cloudSaved = await Promise.race([
      persistUserSettingsToCloud(req.userId!).then(
        () => true,
        (err) => {
          console.warn('[settings] cloud save failed:', err instanceof Error ? err.message : err);
          return false;
        }
      ),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 6000)),
    ]);

    const updated = db
      .prepare('SELECT * FROM user_settings WHERE user_id = ?')
      .get(req.userId!) as unknown as SettingsRow & { theme: string; encrypted_key_backup: string | null };

    res.json({
      cloudSaved,
      settings: {
        theme: updated.theme,
        photoVisibility: updated.photo_visibility,
```

**Edit 12** — in `server/routes.ts` replace this block:

```ts
        hasKeyBackup: Boolean(updated.encrypted_key_backup),
      },
    });
  });

  router.get('/devices', requireAuth, (req: AuthedRequest, res) => {
```

with:

```ts
        hasKeyBackup: Boolean(updated.encrypted_key_backup),
      },
    });
    } catch (err) {
      console.error('Settings update error:', err);
      if (!res.headersSent) res.status(500).json({ error: 'Could not save settings.' });
    }
  });

  router.get('/devices', requireAuth, (req: AuthedRequest, res) => {
```


### File: `src/lib/books/bookStore.ts`

**Edit 13** — in `src/lib/books/bookStore.ts` replace this block:

```ts
 *
 * Stores
 *  - books : one record per user + book hash (metadata, cover, position, highlights, bookmarks)
 *  - files : the book file itself (Blob), same key
 */
export type BookFormat = 'epub' | 'mobi' | 'azw3' | 'fb2' | 'cbz' | 'pdf' | 'txt';
export type BookStatus = 'new' | 'reading' | 'finished';
```

with:

```ts
 *
 * Stores
 *  - books : one record per user + book hash (metadata, cover, position, highlights, bookmarks)
 *  - files : the book file itself, same key
 *
 * Safari / iOS note: WebKit often refuses Blobs inside IndexedDB records ("Error preparing
 * Blob/File data to be stored in object store"), and it cannot re-write a record that holds a
 * Blob read back from IndexedDB. So covers are always stored as bytes (ArrayBuffer + type) and
 * book files are stored as bytes on Apple devices (or whenever a Blob write fails). Records saved
 * in the old Blob shape are still read. The rest of the app keeps seeing `cover: Blob | null`.
 */
export type BookFormat = 'epub' | 'mobi' | 'azw3' | 'fb2' | 'cbz' | 'pdf' | 'txt';
export type BookStatus = 'new' | 'reading' | 'finished';
```

**Edit 14** — in `src/lib/books/bookStore.ts` replace this block:

```ts

export const bookKey = (uid: string, hash: string): string => `${uid}:${hash}`;

export async function listBooks(uid: string): Promise<LocalBook[]> {
  const all = await tx<LocalBook[]>('books', 'readonly', (s) => s.index('uid').getAll(uid) as IDBRequest<LocalBook[]>);
  return (all || []).filter((b) => !b.deletedAt);
}

export async function listAllBookRecords(uid: string): Promise<LocalBook[]> {
  return (await tx<LocalBook[]>('books', 'readonly', (s) => s.index('uid').getAll(uid) as IDBRequest<LocalBook[]>)) || [];
}

export function getBook(uid: string, hash: string): Promise<LocalBook | undefined> {
  return tx<LocalBook | undefined>('books', 'readonly', (s) => s.get(bookKey(uid, hash)) as IDBRequest<LocalBook | undefined>);
}

export async function putBook(book: LocalBook): Promise<void> {
  await tx('books', 'readwrite', (s) => s.put(book));
}

/** Read-modify-write; marks the record dirty and bumps updatedAt unless `sync` is false. */
```

with:

```ts

export const bookKey = (uid: string, hash: string): string => `${uid}:${hash}`;

/** Bytes form used inside IndexedDB instead of a Blob (see the Safari note at the top). */
interface StoredBytes {
  __bytes: ArrayBuffer;
  type: string;
}
type StoredBook = Omit<LocalBook, 'cover'> & { cover: Blob | StoredBytes | null };

const isStoredBytes = (v: unknown): v is StoredBytes =>
  !!v && typeof v === 'object' && (v as StoredBytes).__bytes instanceof ArrayBuffer;

/** iPhone / iPad / Mac Safari (and every iOS browser, they all use WebKit). */
export function isAppleWebKit(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  if (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1) return true; // iPadOS
  return /Safari\//.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|Edg|OPR|Android/.test(ua);
}

async function blobToBytes(blob: Blob): Promise<StoredBytes> {
  let buf: ArrayBuffer;
  if (typeof blob.arrayBuffer === 'function') buf = await blob.arrayBuffer();
  else {
    buf = await new Promise<ArrayBuffer>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result as ArrayBuffer);
      r.onerror = () => reject(r.error);
      r.readAsArrayBuffer(blob);
    });
  }
  return { __bytes: buf, type: blob.type || '' };
}

// Same stored cover → same Blob object, so cover object-URLs stay cached in the UI.
const coverBlobCache = new Map<string, { len: number; type: string; blob: Blob; bytes: StoredBytes }>();

function fromStored(rec: StoredBook | undefined): LocalBook | undefined {
  if (!rec) return rec;
  const c = rec.cover;
  if (!isStoredBytes(c)) return rec as LocalBook;
  const hit = coverBlobCache.get(rec.key);
  if (hit && hit.len === c.__bytes.byteLength && hit.type === c.type) return { ...rec, cover: hit.blob };
  const blob = new Blob([c.__bytes], { type: c.type || 'image/jpeg' });
  coverBlobCache.set(rec.key, { len: c.__bytes.byteLength, type: c.type, blob, bytes: c });
  return { ...rec, cover: blob };
}

async function toStored(book: LocalBook): Promise<StoredBook> {
  const c = book.cover as Blob | StoredBytes | null;
  if (!c || isStoredBytes(c)) return book as StoredBook;
  if (typeof Blob !== 'undefined' && c instanceof Blob) {
    const hit = coverBlobCache.get(book.key);
    if (hit && hit.blob === c) return { ...book, cover: hit.bytes }; // unchanged cover: no re-read
    try {
      const bytes = await blobToBytes(c);
      coverBlobCache.set(book.key, { len: bytes.__bytes.byteLength, type: bytes.type, blob: c, bytes });
      return { ...book, cover: bytes };
    } catch {
      return { ...book, cover: null };
    }
  }
  return { ...book, cover: null };
}

export async function listBooks(uid: string): Promise<LocalBook[]> {
  return (await listAllBookRecords(uid)).filter((b) => !b.deletedAt);
}

export async function listAllBookRecords(uid: string): Promise<LocalBook[]> {
  const all = await tx<StoredBook[]>('books', 'readonly', (s) => s.index('uid').getAll(uid) as IDBRequest<StoredBook[]>);
  return (all || []).map((r) => fromStored(r) as LocalBook);
}

export async function getBook(uid: string, hash: string): Promise<LocalBook | undefined> {
  const rec = await tx<StoredBook | undefined>('books', 'readonly', (s) => s.get(bookKey(uid, hash)) as IDBRequest<StoredBook | undefined>);
  return fromStored(rec);
}

export async function putBook(book: LocalBook): Promise<void> {
  const rec = await toStored(book);
  try {
    await tx('books', 'readwrite', (s) => s.put(rec));
  } catch (err) {
    // Last resort (storage refuses even the cover bytes): keep the reading data without the cover.
    if (!rec.cover) throw err;
    await tx('books', 'readwrite', (s) => s.put({ ...rec, cover: null }));
  }
}

/** Read-modify-write; marks the record dirty and bumps updatedAt unless `sync` is false. */
```

**Edit 15** — in `src/lib/books/bookStore.ts` replace this block:

```ts
}

export async function putFile(uid: string, hash: string, blob: Blob, name: string): Promise<void> {
  await tx('files', 'readwrite', (s) => s.put({ key: bookKey(uid, hash), blob, name }));
}

export async function getFile(uid: string, hash: string): Promise<File | null> {
  const rec = await tx<{ blob: Blob; name: string } | undefined>(
    'files',
    'readonly',
    (s) => s.get(bookKey(uid, hash)) as IDBRequest<{ blob: Blob; name: string } | undefined>
  );
  if (!rec?.blob) return null;
  return new File([rec.blob], rec.name || 'book', { type: rec.blob.type || '' });
}

```

with:

```ts
}

export async function putFile(uid: string, hash: string, blob: Blob, name: string): Promise<void> {
  const key = bookKey(uid, hash);
  const putBytes = async () => {
    const bytes = await blobToBytes(blob);
    await tx('files', 'readwrite', (s) => s.put({ key, bytes: bytes.__bytes, type: bytes.type, name }));
  };
  // Apple devices: bytes straight away (Blob writes fail there). Very large files try the Blob
  // first so a 300 MB book does not have to be copied into memory.
  if (isAppleWebKit() && blob.size <= 200 * 1024 * 1024) {
    await putBytes();
    return;
  }
  try {
    await tx('files', 'readwrite', (s) => s.put({ key, blob, name }));
  } catch {
    await putBytes();
  }
}

export async function getFile(uid: string, hash: string): Promise<File | null> {
  const rec = await tx<{ blob?: Blob; bytes?: ArrayBuffer; type?: string; name: string } | undefined>(
    'files',
    'readonly',
    (s) => s.get(bookKey(uid, hash)) as IDBRequest<{ blob?: Blob; bytes?: ArrayBuffer; type?: string; name: string } | undefined>
  );
  if (!rec) return null;
  if (rec.bytes instanceof ArrayBuffer) return new File([rec.bytes], rec.name || 'book', { type: rec.type || '' });
  if (!rec.blob) return null;
  return new File([rec.blob], rec.name || 'book', { type: rec.blob.type || '' });
}

```


### File: `src/lib/books/bookFormats.ts`

**Edit 16** — in `src/lib/books/bookFormats.ts` replace this block:

```ts
export async function shrinkCover(blob: Blob | null | undefined): Promise<Blob | null> {
  if (!blob || !blob.size) return null;
  try {
    const bmp = await createImageBitmap(blob);
    const w = Math.min(360, bmp.width);
    const h = Math.round((bmp.height / bmp.width) * w);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    return await new Promise<Blob | null>((r) => canvas.toBlob((b) => r(b), 'image/jpeg', 0.82));
  } catch {
    return null;
```

with:

```ts
export async function shrinkCover(blob: Blob | null | undefined): Promise<Blob | null> {
  if (!blob || !blob.size) return null;
  try {
    // createImageBitmap is missing or picky on older iPhones → fall back to an <img>.
    let src: ImageBitmap | HTMLImageElement;
    let sw: number;
    let sh: number;
    let bmp: ImageBitmap | null = null;
    try {
      if (typeof createImageBitmap !== 'function') throw new Error('no createImageBitmap');
      bmp = await createImageBitmap(blob);
      src = bmp;
      sw = bmp.width;
      sh = bmp.height;
    } catch {
      const url = URL.createObjectURL(blob);
      try {
        const img = new Image();
        img.decoding = 'async';
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('cover image failed'));
          img.src = url;
        });
        src = img;
        sw = img.naturalWidth;
        sh = img.naturalHeight;
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    }
    if (!sw || !sh) return null;
    const w = Math.min(360, sw);
    const h = Math.round((sh / sw) * w);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d')!.drawImage(src, 0, 0, w, h);
    bmp?.close?.();
    return await new Promise<Blob | null>((r) => canvas.toBlob((b) => r(b), 'image/jpeg', 0.82));
  } catch {
    return null;
```


### File: `src/lib/books/pdfBook.ts`

**Edit 17** — in `src/lib/books/pdfBook.ts` replace this block:

```ts
 * Adapted from foliate-js/pdf.js (MIT, John Factotum). Pages are rendered on demand at the
 * current zoom (canvas + selectable text layer), straight from the file on the device.
 */
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

```

with:

```ts
 * Adapted from foliate-js/pdf.js (MIT, John Factotum). Pages are rendered on demand at the
 * current zoom (canvas + selectable text layer), straight from the file on the device.
 */
// The pdf.js "legacy" build is used on purpose: the modern build needs very new browsers
// (Promise.try, Math.sumPrecise, Map.getOrInsert …) and fails on older iPhones / iPads.
// The worker is bundled by Vite (`?worker&url`), so it is transpiled for older Safari too.
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.mjs?worker&url';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

```

**Edit 18** — in `src/lib/books/pdfBook.ts` replace this block:

```ts
type PdfPage = any;

async function render(page: PdfPage, doc: Document, zoom: number) {
  const dpr = window.devicePixelRatio || 1;
  const scale = zoom * dpr;
  doc.documentElement.style.transform = `scale(${1 / dpr})`;
```

with:

```ts
type PdfPage = any;

async function render(page: PdfPage, doc: Document, zoom: number) {
  if (!doc?.documentElement) return; // book was closed while this page was rendering
  const dpr = window.devicePixelRatio || 1;
  const scale = zoom * dpr;
  doc.documentElement.style.transform = `scale(${1 / dpr})`;
```


### File: `src/lib/books/continuousScroller.ts`

**Edit 19** — in `src/lib/books/continuousScroller.ts` replace this block:

```ts
      const h = innerHeight;
      detail.data = Promise.resolve(detail.data).then((data: string) =>
        data
          .replace(/(?<=[{\s;])-epub-/gi, '')
          .replace(/(\d*\.?\d+)vw/gi, (_: string, d: string) => (parseFloat(d) * w) / 100 + 'px')
          .replace(/(\d*\.?\d+)vh/gi, (_: string, d: string) => (parseFloat(d) * h) / 100 + 'px')
      );
```

with:

```ts
      const h = innerHeight;
      detail.data = Promise.resolve(detail.data).then((data: string) =>
        data
          .replace(/([{\s;])-epub-/gi, '$1')
          .replace(/(\d*\.?\d+)vw/gi, (_: string, d: string) => (parseFloat(d) * w) / 100 + 'px')
          .replace(/(\d*\.?\d+)vh/gi, (_: string, d: string) => (parseFloat(d) * h) / 100 + 'px')
      );
```


---

## Checks after applying
- `npm run lint` (tsc --noEmit) passes and `npm run build` succeeds.
- `src/main.tsx` starts with `import './lib/polyfills.ts';` (must stay the FIRST import).
- After the build, run `grep -l "(?<=" dist/assets/*.js`. Only the `firebase-*.js` chunk may match (there it is inside a string, not a regex). `dist/assets/pdf.worker-*.js` exists.
- After publishing:
  1. On an iPhone (any iOS 15+), open P2P Books (website or home-screen app) and add an EPUB and a PDF. The real title and cover show, and both books open.
  2. Set Dark mode, close the app, wait 30+ minutes (or until the server restarts), and open again. It is still Dark.
  3. Users who were already switched back to Light by the old bug need to choose Dark once more; after that it stays.
