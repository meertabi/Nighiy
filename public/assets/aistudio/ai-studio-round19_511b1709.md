# Round 19: translated EPUBs open in P2P Books, books can be shared straight into P2P Books, and bilingual books use two fonts at once

Apply this on top of Round 18 (commit `aa4f1d0`). This round edits files that Round 18 also edited (`P2PBooks.tsx`, `BookReader.tsx`), so Round 18 must be applied first.

**Rules for applying:**
- Apply EVERYTHING exactly as written: create the new file, then make the exact edits, in order.
- Do not rewrite, reorder or "simplify" anything.
- Do NOT commit `.data/`.
- No new npm packages. No database or `schema.ts` changes.
- Never delete or rename `public/sw.js`, `public/push-sw.js` or the service worker.

## What this fixes

### 1. "Can't open this book — Cannot read properties of undefined (reading 'includes')"
Some EPUBs made by the p2p translator would not import into P2P Books.

**Cause:**
- The translated book's table of contents (`nav.xhtml`) had list items with no link, for example a title line that was an empty `<a>` after translation.
- foliate-js reads such an item as a landmark with `type` undefined. When the book opens it calls `type.includes(...)` on it and crashes.

**Fix, reader side (`src/lib/books/bookFormats.ts`):**
- Before foliate opens an EPUB, `repairNavigation` cleans the book's navigation:
  - Removes TOC / landmarks / page-list entries without a usable link.
  - Repairs links whose file name changed case or encoding.
  - Takes missing labels from the nav text or the NCX, so the TOC never shows "Untitled".
- This also fixes the books that were already translated and are stuck on users' devices. They do not need to be translated again.

**Fix, translator side (`server/epub.ts`):**
- `restoreInlineStructure` keeps the `<a href>` links (and other inline tags) of TOC and nav items when their text is translated.
- In bilingual mode, the translated cell keeps the link too.
- New translations therefore keep a working, clickable table of contents.

### 2. "When I share a book file, P2P Books / p2p does not show in the share list"
Apple Books shows up when you share an EPUB; P2P Books should show up the same way, and add the book with one tap.

**Website / installed web app (Android Chrome), this md:**
- `public/books.webmanifest` (the P2P Books home-screen app) and the main manifest (`vite.config.ts`) declare a `share_target`.
  - Installed P2P Books appears as "P2P Books" in the Android share sheet; installed p2p appears as "p2p".
  - The share is a POST of the files (multipart field `books`) to `/books/share-target`.
- The service worker (`public/push-sw.js`) answers that POST on the device:
  - It keeps the files in Cache Storage (`p2p-share-inbox-v1`).
  - It then redirects to `/books?source=…&shared=pwa&n=…&name=…`.
  - **The book is never uploaded.**
- If no service worker is active yet, `server.ts` throws away the upload and redirects to `shared=pwa-failed`. The library then explains to add the book with +.
- The redirect target, `push-sw.js` and `books.webmanifest` are served with no-cache headers.

**New file `src/lib/books/sharedInbox.ts`:**
- Reads the share hint from the URL.
- Takes the shared files from the inbox of whichever platform delivered them:
  - PWA: Cache Storage.
  - Windows app: `https://p2p-share.local`.
  - Android app: the page's file input (after one tap).
- Empties that inbox afterwards.

**`P2PBooks.tsx`:**
- Imports the shared books, then opens the first one.
- When the app needs one tap first, it shows a small "Add to P2P Books" sheet ("Add Book" / "Not now"). This is needed in the Android app, because the files come back through the file picker.
- It exposes `window.__p2pBooksShared(source, n, name)`, so an already open library picks up a new share without reloading.

**Native apps (built outside this repo, they use the contract above):**
- **Android app 2.1.7:**
  - "P2P Books" appears in the share sheet and in "Open with" for EPUB, PDF, MOBI, AZW3, FB2, CBZ and TXT. It only appears while the P2P Books icon is on the home screen.
  - Without the icon, "p2p" appears; for book files it asks "Add to P2P Books" or "Send in a chat".
  - The files are copied into the app. Then `/books?shared=native` opens, and the copied files are handed to the page's file input after one tap.
- **Windows app 2.0.4:**
  - Adds "Open with → P2P Books" and "Send to → P2P Books" for book files. You can also drop a book on the P2P Books icon.
  - It serves the files at `https://p2p-share.local/list`, `/file/{id}` and `POST /done`, then calls `__p2pBooksShared('windows')`.

### 3. Bilingual books: each language gets its own font at the same time
Before, a book got ONE reading font for its main language. An English + Urdu book (for example a bilingual translation from the p2p translator) showed the Urdu in the Latin font, or the English in Nastaliq.

Now every paragraph is shown in the font of its own language, on the same page, at the same time. This works for every language pair: English + Urdu, Urdu + English, English + Hindi, English + Arabic, English + French, and so on.

**How it works (`src/lib/books/bookLang.ts`, `src/lib/books/bookFonts.ts`):**
- When a chapter loads, `tagBlockLanguages` looks at each paragraph, heading, list item and table cell:
  - It uses the block's own `lang` mark when the book has one, otherwise the script of its letters (Arabic script, Devanagari, Bengali, Cyrillic, CJK, ...).
  - A block in a second language gets `data-p2p-lang`, `lang` and the right `dir` (Urdu/Arabic/Persian right-to-left, English left-to-right).
  - In an Urdu book, English paragraphs are set back to left-to-right.
  - Only attributes are added; no text is moved, so saved positions, highlights and bookmarks stay valid.
- `mixedCss` gives each tagged language its own font stack, size and line height. Example: Urdu "P2P Nastaliq" with a taller line height, Hindi "P2P Devanagari", French "P2P Garamond". The English text keeps the font chosen in Settings.
- Script fonts only cover their own letters (`unicode-range`), so English words inside an Urdu sentence still use the English font.
- Books with only one language are not changed.

**Offline:**
- `BookReader.tsx` loads the fonts of the main language AND the second languages before the book is shown.
- The second languages are saved with the book on the device (`langs` in the local book record; IndexedDB only, no database or server change; `bookFormats.ts`, `bookSync.ts`, `bookStore.ts`).
- `P2PBooks.tsx` saves the fonts of all these languages for offline reading.


### New file: `src/lib/books/sharedInbox.ts`

```ts
/**
 * P2P Books — books sent from other apps with the system Share / "Open with" menu.
 *
 * Every platform hands the files over in its own way; this module turns them into File objects
 * that the library imports like any picked file (the files never leave the device):
 *
 *  - Installed web app (Android Chrome): the web app manifest has a `share_target`. The service
 *    worker (public/push-sw.js) receives the POST, keeps the files in the Cache Storage inbox
 *    "p2p-share-inbox-v1" and opens /books?shared=pwa.
 *  - Android app (2.1.7+): "P2P Books" (when its home-screen icon was added) or "p2p" appears in
 *    the share sheet. The app keeps the files and opens /books?shared=native&n=..&name=..; the
 *    library shows one "Add" button, and the file picker it opens returns the shared files
 *    straight away (Android only lets a page open the picker after a tap).
 *  - Windows app (2.0.4+): Explorer "Open with" / "Send to → P2P Books". The app serves the files
 *    on https://p2p-share.local/ (list / file / done) and calls window.__p2pBooksShared('windows').
 */

export const SHARE_INBOX_CACHE = 'p2p-share-inbox-v1';
export const SHARE_INBOX_PREFIX = '/__p2p-share-inbox/';
const WIN_INBOX = 'https://p2p-share.local';

export const BOOK_EXT_RE = /\.(epub|pdf|mobi|azw3?|kf8|prc|fb2|fbz|fb2\.zip|cbz|txt)$/i;

export interface SharedHint {
  source: string; // pwa | pwa-failed | native | windows
  count: number;
  name: string;
}

declare global {
  interface Window {
    __p2pBooksShared?: (source?: string, n?: number, name?: string) => string;
  }
}

/** ?shared=… on the current URL (set by the service worker or by the apps). */
export function readSharedHint(search = typeof location !== 'undefined' ? location.search : ''): SharedHint | null {
  try {
    const p = new URLSearchParams(search);
    const source = (p.get('shared') || '').trim();
    if (!source) return null;
    return {
      source,
      count: Math.max(1, Math.min(50, Number(p.get('n')) || 1)),
      name: (p.get('name') || '').slice(0, 160),
    };
  } catch {
    return null;
  }
}

const guessType = (name: string, type: string) => {
  if (type && type !== 'application/octet-stream') return type;
  const n = name.toLowerCase();
  if (n.endsWith('.epub')) return 'application/epub+zip';
  if (n.endsWith('.pdf')) return 'application/pdf';
  if (n.endsWith('.txt')) return 'text/plain';
  if (n.endsWith('.cbz')) return 'application/vnd.comicbook+zip';
  if (n.endsWith('.fb2')) return 'application/x-fictionbook+xml';
  return type || 'application/octet-stream';
};

const safeName = (raw: string | null | undefined, fallback: string) => {
  let n = '';
  try {
    n = decodeURIComponent(String(raw || ''));
  } catch {
    n = String(raw || '');
  }
  n = n.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim();
  return n.slice(0, 180) || fallback;
};

/** Installed web app: files the service worker received from the share sheet. */
export async function takePwaInbox(): Promise<File[]> {
  if (typeof caches === 'undefined') return [];
  try {
    if (!(await caches.has(SHARE_INBOX_CACHE))) return [];
    const cache = await caches.open(SHARE_INBOX_CACHE);
    const keys = await cache.keys();
    const files: File[] = [];
    for (const req of keys) {
      try {
        const res = await cache.match(req);
        if (res) {
          const blob = await res.blob();
          const name = safeName(res.headers.get('X-P2P-Name'), 'Shared book');
          files.push(new File([blob], name, { type: guessType(name, res.headers.get('Content-Type') || blob.type) }));
        }
      } catch {
        // skip a broken entry
      }
      await cache.delete(req).catch(() => false);
    }
    return files;
  } catch {
    return [];
  }
}

/** Windows app 2.0.4+: files opened with "Open with" / "Send to → P2P Books". */
export async function takeWindowsInbox(): Promise<File[]> {
  const w = window as unknown as { __P2P_DESKTOP__?: unknown; P2PBooksShell?: unknown; chrome?: { webview?: unknown } };
  if (!w.chrome?.webview || !(w.__P2P_DESKTOP__ || w.P2PBooksShell)) return [];
  try {
    const list = await fetch(`${WIN_INBOX}/list`, { cache: 'no-store' });
    if (!list.ok) return [];
    const items = (await list.json()) as { id: string; name: string; type?: string }[];
    const files: File[] = [];
    for (const it of Array.isArray(items) ? items : []) {
      try {
        const r = await fetch(`${WIN_INBOX}/file/${encodeURIComponent(it.id)}`, { cache: 'no-store' });
        if (!r.ok) continue;
        const blob = await r.blob();
        const name = safeName(it.name, 'Shared book');
        files.push(new File([blob], name, { type: guessType(name, it.type || blob.type) }));
      } catch {
        // skip
      }
    }
    if (items?.length) await fetch(`${WIN_INBOX}/done`, { method: 'POST', cache: 'no-store' }).catch(() => undefined);
    return files;
  } catch {
    return [];
  }
}

/** Every inbox that can be read without a tap. */
export async function takeSharedBooks(): Promise<File[]> {
  const all = await Promise.all([takePwaInbox(), takeWindowsInbox()]);
  return all.flat();
}

/** Android app: the shared files come back through the file picker after one tap. */
export function isAndroidAppShare(hint: SharedHint | null): boolean {
  if (!hint || hint.source !== 'native') return false;
  const w = window as unknown as { P2PNative?: unknown; P2PBooksShell?: unknown };
  return Boolean(w.P2PNative || w.P2PBooksShell);
}
```


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `src/lib/books/bookFormats.ts`

**Edit 1** — in `src/lib/books/bookFormats.ts` replace this block:

```ts
 *  - readBookInfo(): title, author and a small cover thumbnail for the library.
 */
import type { BookFormat } from './bookStore.ts';
import { detectBookLanguage } from './bookLang.ts';

export const SUPPORTED_EXT = ['epub', 'mobi', 'azw3', 'azw', 'prc', 'fb2', 'fbz', 'cbz', 'pdf', 'txt'];
export const MAX_BOOK_BYTES = 300 * 1024 * 1024;
```

with:

```ts
 *  - readBookInfo(): title, author and a small cover thumbnail for the library.
 */
import type { BookFormat } from './bookStore.ts';
import { bookOtherLanguages, detectBookLanguage } from './bookLang.ts';

export const SUPPORTED_EXT = ['epub', 'mobi', 'azw3', 'azw', 'prc', 'fb2', 'fbz', 'cbz', 'pdf', 'txt'];
export const MAX_BOOK_BYTES = 300 * 1024 * 1024;
```

**Edit 2** — in `src/lib/books/bookFormats.ts` replace this block:

```ts
  }
  const { makeBook } = await import('foliate-js/view.js');
  const book = await makeBook(namedFile(file, format, fileName));
  return sanitizeSections(book);
}

// ---------------------------------------------------------------------------
// Book pages are same-origin blob: iframes. A book must never run code inside P2P, so every
// chapter is cleaned before it is shown: <script>, on* handlers, javascript: links and nested
```

with:

```ts
  }
  const { makeBook } = await import('foliate-js/view.js');
  const book = await makeBook(namedFile(file, format, fileName));
  await repairNavigation(book);
  return sanitizeSections(book);
}

// ---------------------------------------------------------------------------
// Navigation repair. Some EPUBs (for example books translated by older P2P Translator builds,
// or hand-edited files) have table-of-contents / landmark entries without a link:
// <li>Chapter 1</li> instead of <li><a href="...">Chapter 1</a></li>. foliate-js then returns
// landmark entries with `type: undefined` and the reader crashed on open with
// "Cannot read properties of undefined (reading 'includes')". Here every entry is made safe,
// and missing TOC links are recovered from the EPUB 2 NCX file when it lists the same entries.
// ---------------------------------------------------------------------------
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type NavEntry = { label?: unknown; href?: unknown; type?: unknown; subitems?: NavEntry[] | null; [k: string]: any };

const flatNav = (items: NavEntry[] | null | undefined, out: NavEntry[] = []): NavEntry[] => {
  for (const it of items || []) {
    if (!it || typeof it !== 'object') continue;
    out.push(it);
    if (Array.isArray(it.subitems)) flatNav(it.subitems, out);
  }
  return out;
};

const hasHref = (it: NavEntry) => typeof it.href === 'string' && it.href.trim() !== '';

/** Drop entries that have no link, keeping their children; make labels plain strings. */
function pruneNav(items: NavEntry[] | null | undefined): NavEntry[] {
  const out: NavEntry[] = [];
  for (const it of items || []) {
    if (!it || typeof it !== 'object') continue;
    const kids = Array.isArray(it.subitems) ? pruneNav(it.subitems) : [];
    if (hasHref(it)) {
      out.push({ ...it, label: typeof it.label === 'string' ? it.label : String(it.label ?? ''), subitems: kids.length ? kids : null });
    } else {
      out.push(...kids);
    }
  }
  return out;
}

function resolveBookPath(src: string, base: string): string | null {
  try {
    const root = 'https://invalid.invalid/';
    const u = new URL(src.replace(/%2c/gi, ','), root + base);
    u.search = '';
    let out = u.href.replace(root, '');
    for (let i = 0; i < 2; i++) {
      try {
        out = decodeURI(out);
      } catch {
        break;
      }
    }
    return out;
  } catch {
    return null;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function loadNcxToc(book: any): Promise<NavEntry[] | null> {
  const ncxPath: unknown = book?.resources?.ncxPath;
  if (typeof ncxPath !== 'string' || !ncxPath || typeof book.loadText !== 'function') return null;
  try {
    const text = await book.loadText(ncxPath);
    if (typeof text !== 'string' || !text) return null;
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) return null;
    const navMap = Array.from(doc.getElementsByTagName('*')).find((el) => el.localName === 'navMap');
    if (!navMap) return null;
    const parse = (parent: Element): NavEntry[] =>
      Array.from(parent.children)
        .filter((el) => el.localName === 'navPoint')
        .map((el) => {
          const labelEl = Array.from(el.children).find((c) => c.localName === 'navLabel');
          const contentEl = Array.from(el.children).find((c) => c.localName === 'content');
          const src = contentEl?.getAttribute('src') || '';
          const kids = parse(el);
          return {
            label: (labelEl?.textContent || '').replace(/\s+/g, ' ').trim(),
            href: src ? resolveBookPath(src, ncxPath) : null,
            subitems: kids.length ? kids : null,
          };
        });
    const toc = parse(navMap);
    return toc.length ? toc : null;
  } catch {
    return null;
  }
}

/** Labels of the EPUB 3 nav TOC, in the same (pre-order) order foliate flattens it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function loadNavTocLabels(book: any): Promise<string[] | null> {
  const navPath: unknown = book?.resources?.navPath;
  if (typeof navPath !== 'string' || !navPath || typeof book.loadText !== 'function') return null;
  try {
    const text = await book.loadText(navPath);
    if (typeof text !== 'string' || !text) return null;
    let doc = new DOMParser().parseFromString(text, 'application/xhtml+xml');
    if (doc.getElementsByTagName('parsererror').length) doc = new DOMParser().parseFromString(text, 'text/html');
    const navs = Array.from(doc.getElementsByTagName('*')).filter((el) => el.localName === 'nav');
    const nav =
      navs.find((n) =>
        (n.getAttributeNS('http://www.idpf.org/2007/ops', 'type') || n.getAttribute('epub:type') || '').split(/\s+/).includes('toc'),
      ) || null;
    if (!nav) return null;
    const out: string[] = [];
    const walk = (ol: Element) => {
      for (const li of Array.from(ol.children).filter((c) => c.localName === 'li')) {
        const clone = li.cloneNode(true) as Element;
        Array.from(clone.children)
          .filter((c) => c.localName === 'ol' || c.localName === 'ul')
          .forEach((c) => c.remove());
        out.push((clone.textContent || '').replace(/\s+/g, ' ').trim());
        const sub = Array.from(li.children).find((c) => c.localName === 'ol');
        if (sub) walk(sub);
      }
    };
    const top = Array.from(nav.children).find((c) => c.localName === 'ol');
    if (top) walk(top);
    return out.length ? out : null;
  } catch {
    return null;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function repairNavigation(book: any): Promise<any> {
  if (!book || typeof book !== 'object') return book;
  try {
    // Landmarks: foliate calls landmark.type.includes(...) when a book opens.
    if (Array.isArray(book.landmarks)) {
      book.landmarks = book.landmarks
        .filter((m: NavEntry) => m && typeof m === 'object' && hasHref(m))
        .map((m: NavEntry) => ({
          ...m,
          type: Array.isArray(m.type)
            ? m.type.filter((t: unknown) => typeof t === 'string')
            : typeof m.type === 'string'
              ? m.type.split(/\s+/).filter(Boolean)
              : [],
        }));
    } else if (book.landmarks != null) {
      book.landmarks = [];
    }

    // Table of contents
    if (Array.isArray(book.toc)) {
      const flat = flatNav(book.toc);
      const missing = flat.filter((it) => !hasHref(it)).length;
      if (missing) {
        // foliate reads the label from the <a>, so a link-less entry also lost its text
        const navLabels = await loadNavTocLabels(book);
        if (navLabels && navLabels.length === flat.length) {
          flat.forEach((it, i) => {
            if (!(typeof it.label === 'string' && it.label.trim()) && navLabels[i]) it.label = navLabels[i];
          });
        }
        const ncx = await loadNcxToc(book);
        const ncxFlat = flatNav(ncx);
        if (ncx && ncxFlat.length === flat.length) {
          // same entries in the same order (translated labels, original links)
          flat.forEach((it, i) => {
            if (!hasHref(it) && hasHref(ncxFlat[i])) it.href = ncxFlat[i].href;
            if (!(typeof it.label === 'string' && it.label.trim())) it.label = ncxFlat[i].label;
          });
        } else if (ncx && missing === flat.length) {
          book.toc = ncx;
        }
      }
      book.toc = pruneNav(book.toc);
    } else if (book.toc != null) {
      book.toc = [];
    }

    if (Array.isArray(book.pageList)) book.pageList = pruneNav(book.pageList);
  } catch (err) {
    console.warn('[books] navigation repair skipped', err);
  }
  return book;
}

// ---------------------------------------------------------------------------
// Book pages are same-origin blob: iframes. A book must never run code inside P2P, so every
// chapter is cleaned before it is shown: <script>, on* handlers, javascript: links and nested
```

**Edit 3** — in `src/lib/books/bookFormats.ts` replace this block:

```ts
  file: Blob,
  format: BookFormat,
  fileName: string
): Promise<{ title: string; author: string; cover: Blob | null; lang?: string }> {
  const fallback = stripExt(fileName);
  try {
    const book = await openBookObject(file, format, fileName);
```

with:

```ts
  file: Blob,
  format: BookFormat,
  fileName: string
): Promise<{ title: string; author: string; cover: Blob | null; lang?: string; langs?: string[] }> {
  const fallback = stripExt(fileName);
  try {
    const book = await openBookObject(file, format, fileName);
```

**Edit 4** — in `src/lib/books/bookFormats.ts` replace this block:

```ts
    }
    // language → automatic reading font (so the font can be saved for offline use right away)
    let lang = '';
    if (book?.rendition?.layout !== 'pre-paginated') {
      try {
        lang = await Promise.race([
          detectBookLanguage(book),
          new Promise<string>((r) => setTimeout(() => r(''), 3000)),
        ]);
      } catch {
        lang = '';
      }
```

with:

```ts
    }
    // language → automatic reading font (so the font can be saved for offline use right away)
    let lang = '';
    let langs: string[] = [];
    if (book?.rendition?.layout !== 'pre-paginated') {
      try {
        lang = await Promise.race([
          detectBookLanguage(book),
          new Promise<string>((r) => setTimeout(() => r(''), 3000)),
        ]);
        langs = bookOtherLanguages(book);
      } catch {
        lang = '';
      }
```

**Edit 5** — in `src/lib/books/bookFormats.ts` replace this block:

```ts
    } catch {
      // ignore
    }
    return { title: title.slice(0, 200), author: author.slice(0, 160), cover, lang };
  } catch {
    return { title: fallback, author: '', cover: null };
  }
```

with:

```ts
    } catch {
      // ignore
    }
    return { title: title.slice(0, 200), author: author.slice(0, 160), cover, lang, langs };
  } catch {
    return { title: fallback, author: '', cover: null };
  }
```


### File: `server/epub.ts`

**Edit 6** — in `server/epub.ts` replace this block:

```ts
  return out;
}

export async function exportTranslatedEpub(params: {
  originalBuffer: Buffer;
  opfPath: string;
```

with:

```ts
  return out;
}

/**
 * Model output keeps only plain inline formatting, so links and anchors that lived INSIDE a
 * translated block were lost (e.g. <li><a href="ch1.xhtml">Chapter 1</a></li> became
 * <li>باب ۱</li>, which broke the table of contents and made some readers fail to open the book).
 * This puts the original structure back around the translated text:
 *  - wrappers that span the whole block (<a href>, <span class>, ...) are re-applied with their
 *    original attributes;
 *  - id anchors inside the block are kept as empty <a id> targets (links to them keep working);
 *  - short in-text links such as footnote markers are kept after the translated text.
 * Only used for "translated only" output; bilingual output keeps the original block untouched.
 */
const INLINE_WRAPPER_TAGS = new Set(['a', 'span', 'em', 'strong', 'i', 'b', 'u', 'small', 'big', 'cite', 'q', 'font', 'abbr', 'bdi', 'bdo', 'mark', 's']);

function isBalancedInner(inner: string, qualifiedTag: string): boolean {
  const esc = qualifiedTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<(/?)${esc}(?=[\\s>/])(?:\\s+(?:[^>"']|"[^"]*"|'[^']*')*)?(/?)>`, 'gi');
  let depth = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner)) !== null) {
    if (m[0].endsWith('/>')) continue; // self-closing
    depth += m[1] === '/' ? -1 : 1;
    if (depth < 0) return false;
  }
  return depth === 0;
}

export function restoreInlineStructure(sourceHtml: string, translatedHtml: string): string {
  if (!translatedHtml) return translatedHtml;
  let inner = String(sourceHtml || '').trim();
  const opens: string[] = [];
  const closes: string[] = [];
  const wrapperRe = /^<((?:[a-zA-Z0-9_-]+:)?([a-zA-Z0-9-]+))(\s(?:[^>"']|"[^"]*"|'[^']*')*)?>([\s\S]*)<\/\1\s*>$/;
  for (let guard = 0; guard < 6; guard++) {
    const m = wrapperRe.exec(inner);
    if (!m) break;
    const tag = m[2].toLowerCase();
    if (!INLINE_WRAPPER_TAGS.has(tag) || !isBalancedInner(m[4], m[1])) break;
    const attrs = (m[3] || '').trim();
    // plain <i>/<b>/<span> without attributes: the model keeps those itself
    if (tag === 'a' || attrs) {
      opens.push(`<${m[1]}${attrs ? ` ${attrs}` : ''}>`);
      closes.unshift(`</${m[1]}>`);
    }
    inner = m[4].trim();
  }

  // id targets inside the block (links / TOC fragments that point at them keep working)
  const keepIds: string[] = [];
  const tagWithIdRe = /<(?:[a-zA-Z0-9_-]+:)?[a-zA-Z0-9-]+\b[^>]*?\sid\s*=\s*("([^"]*)"|'([^']*)')[^>]*>/gi;
  let im: RegExpExecArray | null;
  while ((im = tagWithIdRe.exec(inner)) !== null) {
    const id = (im[2] ?? im[3] ?? '').trim();
    if (id && !keepIds.includes(id)) keepIds.push(id);
  }
  const idAnchors = keepIds.map((id) => `<a id="${escapeXml(id)}"></a>`).join('');

  // short in-text links (footnote markers, [1], *, ...)
  const noteLinks: string[] = [];
  const linkRe = /<((?:[a-zA-Z0-9_-]+:)?a)\b(\s(?:[^>"']|"[^"]*"|'[^']*')*)?>([\s\S]*?)<\/\1\s*>/gi;
  let lm: RegExpExecArray | null;
  while ((lm = linkRe.exec(inner)) !== null) {
    const attrs = lm[2] || '';
    if (!/\shref\s*=/i.test(attrs)) continue;
    const text = stripTags(lm[3]);
    if (/<sup\b/i.test(lm[3]) || /noteref/i.test(attrs) || /^[[(]?(\d{1,4}|[*†‡§¶]{1,3}|[ivxlc]{1,6})[\])]?\.?$/i.test(text)) {
      // ids were already kept above as anchors; avoid duplicate ids
      noteLinks.push(lm[0].replace(/\sid\s*=\s*("[^"]*"|'[^']*')/gi, ''));
    }
  }

  const body = `${idAnchors}${translatedHtml}${noteLinks.length ? ` ${noteLinks.join(' ')}` : ''}`;
  return `${opens.join('')}${body}${closes.join('')}`;
}

export async function exportTranslatedEpub(params: {
  originalBuffer: Buffer;
  opfPath: string;
```

**Edit 7** — in `server/epub.ts` replace this block:

```ts
          const origBlock = `${seg.openTag}${seg.sourceHtml}${seg.closeTag}`;
          if (trHtml) {
            const isInlineSeg = seg.tagName === 'span';
            const trTag = isInlineSeg ? 'span' : seg.tagName.startsWith('h') ? seg.tagName : 'p';
            const trOpen = `<${trTag} class="p2p-bilingual-tr" lang="${bcp47}" xml:lang="${bcp47}" dir="${dir}">`;
            replacement = isInlineSeg
              ? `${origBlock} ${trOpen}${trHtml}</${trTag}>`
              : `${origBlock}\n${trOpen}${trHtml}</${trTag}>`;
          } else {
            replacement = origBlock;
          }
        } else {
          const inner = trHtml || seg.sourceHtml;
          const nextOpen = addLangDirToOpenTag(seg.openTag, bcp47, dir);
          replacement = `${nextOpen}${inner}${seg.closeTag}`;
        }
```

with:

```ts
          const origBlock = `${seg.openTag}${seg.sourceHtml}${seg.closeTag}`;
          if (trHtml) {
            const isInlineSeg = seg.tagName === 'span';
            // list items / table cells: a <p> after </li> or </td> would break the list or table
            // (an EPUB table of contents is an <ol> of <li>), so the translation goes inside
            const isCellLike = ['li', 'td', 'th', 'dt', 'dd', 'caption'].includes(seg.tagName);
            const trTag = isInlineSeg || isCellLike ? 'span' : seg.tagName.startsWith('h') ? seg.tagName : 'p';
            const trOpen = `<${trTag} class="p2p-bilingual-tr" lang="${bcp47}" xml:lang="${bcp47}" dir="${dir}">`;
            replacement = isCellLike
              ? `${seg.openTag}${seg.sourceHtml}<br/>${trOpen}${trHtml}</${trTag}>${seg.closeTag}`
              : isInlineSeg
                ? `${origBlock} ${trOpen}${trHtml}</${trTag}>`
                : `${origBlock}\n${trOpen}${trHtml}</${trTag}>`;
          } else {
            replacement = origBlock;
          }
        } else {
          const inner = trHtml ? restoreInlineStructure(seg.sourceHtml, trHtml) : seg.sourceHtml;
          const nextOpen = addLangDirToOpenTag(seg.openTag, bcp47, dir);
          replacement = `${nextOpen}${inner}${seg.closeTag}`;
        }
```


### File: `src/components/books/P2PBooks.tsx`

**Edit 8** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
  rememberBooksUser,
} from '../../lib/books/booksStandalone.ts';
import { fontPlanFor } from '../../lib/books/bookLang.ts';
import { prefetchFonts } from '../../lib/books/bookFonts.ts';
import BookReader from './BookReader.tsx';
import AddToHomeSheet from './AddToHomeSheet.tsx';
```

with:

```tsx
  rememberBooksUser,
} from '../../lib/books/booksStandalone.ts';
import { fontPlanFor } from '../../lib/books/bookLang.ts';
import { type SharedHint, isAndroidAppShare, readSharedHint, takeSharedBooks } from '../../lib/books/sharedInbox.ts';
import { prefetchFonts } from '../../lib/books/bookFonts.ts';
import BookReader from './BookReader.tsx';
import AddToHomeSheet from './AddToHomeSheet.tsx';
```

**Edit 9** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
  const [dragOver, setDragOver] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [addHome, setAddHome] = useState(startWithAddToHome);
  // Inside the installed P2P Books app there is nothing to add.
  // Opened from the P2P Books home-screen icon: it is its own app, so no X (it would open the chats
  // inside the Books app) and Back at the library leaves the app instead of going to the chats.
```

with:

```tsx
  const [dragOver, setDragOver] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [addHome, setAddHome] = useState(startWithAddToHome);
  // Android app: a book was sent here with Share; one tap hands it over (see sharedInbox.ts)
  const [sharedAsk, setSharedAsk] = useState<SharedHint | null>(null);
  const openNextPickRef = useRef(false);
  // Inside the installed P2P Books app there is nothing to add.
  // Opened from the P2P Books home-screen icon: it is its own app, so no X (it would open the chats
  // inside the Books app) and Back at the library leaves the app instead of going to the chats.
```

**Edit 10** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  useBackHandler('books-library', !booksApp, onClose);
  useBackHandler('books-action', Boolean(actionFor || infoFor || menuOpen), () => {
    setActionFor(null);
    setInfoFor(null);
```

with:

```tsx
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  // Books sent from other apps with Share / "Open with" (Android app, Windows app, installed web app)
  useEffect(() => {
    let alive = true;
    const handle = async (source?: string, n?: number, name?: string) => {
      const urlHint = readSharedHint();
      const hint: SharedHint | null = source
        ? { source, count: Math.max(1, Number(n) || 1), name: String(name || '').slice(0, 160) }
        : urlHint;
      if (hint && isAndroidAppShare(hint)) {
        setSharedAsk(hint);
        return;
      }
      if (hint?.source === 'pwa-failed') {
        showToast('The shared book did not arrive. Tap + to add it from this device.', 'error');
      }
      const files = await takeSharedBooks();
      if (alive && files.length) await importFiles(files, 'import', files.length === 1);
    };
    window.__p2pBooksShared = (source?: string, n?: number, name?: string) => {
      void handle(source, n, name);
      return 'ok';
    };
    void handle();
    return () => {
      alive = false;
      delete window.__p2pBooksShared;
    };
  }, [importFiles, showToast]);

  useBackHandler('books-library', !booksApp, onClose);
  useBackHandler('books-shared', Boolean(sharedAsk), () => setSharedAsk(null));
  useBackHandler('books-action', Boolean(actionFor || infoFor || menuOpen), () => {
    setActionFor(null);
    setInfoFor(null);
```

**Edit 11** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
  const hasCloudOnly = books.some((b) => !b.hasFile);

  // Keep the reading fonts of the books on this device saved for offline use (each font once).
  const langKey = Array.from(new Set(books.filter((b) => b.hasFile && b.lang).map((b) => b.lang as string))).sort().join(',');
  useEffect(() => {
    if (!langKey || !navigator.onLine) return;
    const t = window.setTimeout(() => void prefetchFonts(langKey.split(',').map((l) => fontPlanFor(l))).catch(() => undefined), 2500);
```

with:

```tsx
  const hasCloudOnly = books.some((b) => !b.hasFile);

  // Keep the reading fonts of the books on this device saved for offline use (each font once).
  const langKey = Array.from(
    new Set(books.filter((b) => b.hasFile).flatMap((b) => [b.lang || '', ...(b.langs || [])]).filter(Boolean))
  )
    .sort()
    .join(',');
  useEffect(() => {
    if (!langKey || !navigator.onLine) return;
    const t = window.setTimeout(() => void prefetchFonts(langKey.split(',').map((l) => fontPlanFor(l))).catch(() => undefined), 2500);
```

**Edit 12** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length) void importFiles(files);
    else attachForRef.current = null;
  };

```

with:

```tsx
  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    const openFirst = openNextPickRef.current && files.length === 1;
    openNextPickRef.current = false;
    if (files.length) void importFiles(files, 'import', openFirst);
    else attachForRef.current = null;
  };

```

**Edit 13** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
        )}
      </AnimatePresence>

      {/* ---------- add to home screen ---------- */}
      <AnimatePresence>{addHome && <AddToHomeSheet onClose={() => setAddHome(false)} showToast={showToast} />}</AnimatePresence>

```

with:

```tsx
        )}
      </AnimatePresence>

      {/* ---------- a book shared from another app (Android app) ---------- */}
      <AnimatePresence>
        {sharedAsk && (
          <>
            <motion.div
              className="absolute inset-0 z-20"
              style={{ background: 'rgba(0,0,0,.28)' }}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setSharedAsk(null)}
            />
            <motion.div
              role="dialog"
              aria-label="Add shared book"
              className="pb-glass pb-glass-strong pb-sheet absolute left-1/2 z-30 w-[calc(100%-16px)] max-w-[480px]"
              style={{ bottom: 'calc(env(safe-area-inset-bottom) + 8px)', x: '-50%' }}
              initial={{ y: 60, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 60, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 420, damping: 36 }}
            >
              <div className="p-5 text-center">
                <p className="text-[17px] font-bold">Add to P2P Books</p>
                <p className="mt-1 text-[14px] truncate" style={{ color: 'var(--pb-fg-2)' }}>
                  {sharedAsk.count > 1 ? `${sharedAsk.count} books shared with P2P Books` : sharedAsk.name || 'A book was shared with P2P Books'}
                </p>
                <button
                  type="button"
                  className="pb-press pb-pill mt-4 h-11 w-full bg-[#0a84ff] font-semibold text-white"
                  onClick={() => {
                    openNextPickRef.current = true;
                    setSharedAsk(null);
                    fileRef.current?.click();
                  }}
                >
                  {sharedAsk.count > 1 ? `Add ${sharedAsk.count} Books` : 'Add Book'}
                </button>
                <button type="button" className="pb-press mt-2 h-10 w-full text-[15px] font-medium" style={{ color: 'var(--pb-accent)' }} onClick={() => setSharedAsk(null)}>
                  Not now
                </button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* ---------- add to home screen ---------- */}
      <AnimatePresence>{addHome && <AddToHomeSheet onClose={() => setAddHome(false)} showToast={showToast} />}</AnimatePresence>

```


### File: `public/push-sw.js`

**Edit 14** — in `public/push-sw.js` replace this block:

```js
        await self.clients.openWindow(finalUrl);
      }
    })()
  );
});
```

with:

```js
        await self.clients.openWindow(finalUrl);
      }
    })()
  );
});

/* P2P Books — "Share" from other apps (installed web app on Android).
 * The manifests (books.webmanifest, main manifest) declare a share_target that POSTs the
 * shared files here. They are kept on this device in the Cache Storage inbox and the library
 * opens; src/lib/books/sharedInbox.ts imports them and empties the inbox. */
const P2P_SHARE_INBOX = 'p2p-share-inbox-v1';
const P2P_SHARE_PREFIX = '/__p2p-share-inbox/';
const P2P_BOOK_EXT = /\.(epub|pdf|mobi|azw3?|kf8|prc|fb2|fbz|zip|cbz|txt)$/i;

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'POST') return;
  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin || url.pathname !== '/books/share-target') return;
  event.respondWith(
    (async () => {
      let count = 0;
      let firstName = '';
      try {
        const form = await req.formData();
        const cache = await caches.open(P2P_SHARE_INBOX);
        const stamp = Date.now();
        for (const value of form.getAll('books')) {
          if (!value || typeof value === 'string') continue;
          const name = String(value.name || 'Shared book').slice(0, 180);
          if (!P2P_BOOK_EXT.test(name) && !/epub|pdf|mobipocket|ebook|fictionbook|comicbook|text\/plain/i.test(value.type || '')) continue;
          await cache.put(
            new Request(`${P2P_SHARE_PREFIX}${stamp}-${count}`),
            new Response(value, {
              headers: {
                'Content-Type': value.type || 'application/octet-stream',
                'X-P2P-Name': encodeURIComponent(name),
              },
            })
          );
          if (!count) firstName = name;
          count += 1;
        }
      } catch {
        count = 0;
      }
      // shared to "p2p" (chats app) → the library opens inside the chats app (with its X)
      const launch = url.searchParams.get('from') === 'chats' ? 'p2p' : 'books-app';
      const target = count
        ? `/books?source=${launch}&shared=pwa&n=${count}&name=${encodeURIComponent(firstName)}`
        : `/books?source=${launch}&shared=pwa-failed`;
      return Response.redirect(target, 303);
    })()
  );
});
```


### File: `public/books.webmanifest`

**Edit 15** — in `public/books.webmanifest` replace this block:

```json
  "orientation": "any",
  "theme_color": "#FF8A00",
  "background_color": "#000000",
  "categories": ["books", "education"],
  "icons": [
    { "src": "/books-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any" },
    { "src": "/books-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any" },
    { "src": "/books-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
  ]
}
```

with:

```json
  "orientation": "any",
  "theme_color": "#FF8A00",
  "background_color": "#000000",
  "categories": [
    "books",
    "education"
  ],
  "icons": [
    {
      "src": "/books-192.png",
      "sizes": "192x192",
      "type": "image/png",
      "purpose": "any"
    },
    {
      "src": "/books-512.png",
      "sizes": "512x512",
      "type": "image/png",
      "purpose": "any"
    },
    {
      "src": "/books-512.png",
      "sizes": "512x512",
      "type": "image/png",
      "purpose": "maskable"
    }
  ],
  "share_target": {
    "action": "/books/share-target",
    "method": "POST",
    "enctype": "multipart/form-data",
    "params": {
      "files": [
        {
          "name": "books",
          "accept": [
            "application/epub+zip",
            ".epub",
            "application/pdf",
            ".pdf",
            "application/x-mobipocket-ebook",
            ".mobi",
            ".prc",
            "application/vnd.amazon.ebook",
            ".azw",
            ".azw3",
            ".kf8",
            "application/x-fictionbook+xml",
            ".fb2",
            ".fbz",
            "application/vnd.comicbook+zip",
            "application/x-cbz",
            ".cbz",
            "text/plain",
            ".txt"
          ]
        }
      ]
    }
  }
}
```


### File: `vite.config.ts`

**Edit 16** — in `vite.config.ts` replace this block:

```ts
          theme_color: '#00A884',
          background_color: '#000000',
          categories: ['communication', 'social'],
          // Long-press the app icon → "P2P Books" opens the library directly (works offline).
          shortcuts: [
            {
```

with:

```ts
          theme_color: '#00A884',
          background_color: '#000000',
          categories: ['communication', 'social'],
          // Share a book from another app → "p2p" adds it to P2P Books (installed app, Android).
          // The service worker receives it (public/push-sw.js) and keeps it on this device.
          share_target: {
            action: '/books/share-target?from=chats',
            method: 'POST',
            enctype: 'multipart/form-data',
            params: {
              files: [
                {
                  name: 'books',
                  accept: ['application/epub+zip', '.epub', 'application/pdf', '.pdf', 'application/x-mobipocket-ebook', '.mobi', '.prc', 'application/vnd.amazon.ebook', '.azw', '.azw3', '.kf8', 'application/x-fictionbook+xml', '.fb2', '.fbz', 'application/vnd.comicbook+zip', 'application/x-cbz', '.cbz', 'text/plain', '.txt'],
                },
              ],
            },
          },
          // Long-press the app icon → "P2P Books" opens the library directly (works offline).
          shortcuts: [
            {
```


### File: `server.ts`

**Edit 17** — in `server.ts` replace this block:

```ts
    next();
  });

  app.use(express.json({ limit: '1mb' }));
  app.use('/api/admin', (_req, res) => {
    res.status(404).json({ error: 'Not found.' });
```

with:

```ts
    next();
  });

  // P2P Books "Share" from other apps (installed web app): the service worker answers this POST
  // and keeps the files on the device. Only when no service worker is active does it reach the
  // server: drop the upload (books never go to the server) and tell the library.
  app.post('/books/share-target', (req, res) => {
    req.resume();
    const launch = req.query.from === 'chats' ? 'p2p' : 'books-app';
    res.redirect(303, `/books?source=${launch}&shared=pwa-failed`);
  });

  app.use(express.json({ limit: '1mb' }));
  app.use('/api/admin', (_req, res) => {
    res.status(404).json({ error: 'Not found.' });
```

**Edit 18** — in `server.ts` replace this block:

```ts
            base === 'index.html' ||
            base === 'sw.js' ||
            base === 'registerSW.js' ||
            base === 'manifest.webmanifest'
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
```

with:

```ts
            base === 'index.html' ||
            base === 'sw.js' ||
            base === 'registerSW.js' ||
            base === 'manifest.webmanifest' ||
            base === 'push-sw.js' ||
            base === 'books.webmanifest'
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
```


### File: `src/lib/books/bookLang.ts`

**Edit 19** — in `src/lib/books/bookLang.ts` replace this block:

```ts
    }
    if (text.length > 9000) break;
  }
  return decideLanguage(meta, text.trim() ? guessTextLanguage(text) : null);
}

/** Language of one chapter document, falling back to the book language for short chapters. */
```

with:

```ts
    }
    if (text.length > 9000) break;
  }
  const lang = decideLanguage(meta, text.trim() ? guessTextLanguage(text) : null);
  try {
    if (book && typeof book === 'object') bookOthers.set(book, text.trim() ? otherScriptLanguages(text, lang) : []);
  } catch {
    // ignore
  }
  return lang;
}

const bookOthers = new WeakMap<object, string[]>();

/** Second languages of a bilingual book found by detectBookLanguage (e.g. ["ur"] for English + Urdu). */
export function bookOtherLanguages(book: AnyBook): string[] {
  return (book && typeof book === 'object' && bookOthers.get(book)) || [];
}

/** Language of one chapter document, falling back to the book language for short chapters. */
```

**Edit 20** — in `src/lib/books/bookLang.ts` replace this block:

```ts
  const declared = metaLanguage(doc.documentElement?.getAttribute('lang') || doc.documentElement?.getAttribute('xml:lang') || '');
  return decideLanguage(declared || bookLang, guess);
}
```

with:

```ts
  const declared = metaLanguage(doc.documentElement?.getAttribute('lang') || doc.documentElement?.getAttribute('xml:lang') || '');
  return decideLanguage(declared || bookLang, guess);
}

// ---------------------------------------------------------------------------
// Bilingual / mixed pages: every paragraph gets the font of its own language
// ---------------------------------------------------------------------------
// A bilingual book (e.g. the translator's "original + translation" output, or any English + Urdu
// book) has two languages on the same page. The page font follows the main language; the
// paragraphs in the other language are tagged here (data-p2p-lang + lang + dir), and
// bookFonts.ts gives those paragraphs the font of their language. Only attributes are changed —
// no nodes are added or removed, so highlights and reading positions (CFI) stay valid.

const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const BLOCK_SEL = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, dd, dt, td, th, figcaption, caption, div';
const MAX_BLOCKS = 8000;

/** One representative language per script (used when the text is too short to tell more). */
const SCRIPT_LANG: Record<Script, string> = {
  arabic: 'ar', deva: 'hi', beng: 'bn', guru: 'pa', gujr: 'gu', taml: 'ta', telu: 'te', knda: 'kn',
  mlym: 'ml', sinh: 'si', thai: 'th', hebr: 'he', cyrl: 'ru', greek: 'el', han: 'zh', kana: 'ja',
  hangul: 'ko', latin: 'en',
};

/** Script family of a script ("han", "kana" and "hangul" are one family: CJK). */
function familyOf(s: Script): string {
  return s === 'han' || s === 'kana' || s === 'hangul' ? 'cjk' : SCRIPT_GROUP(SCRIPT_LANG[s]);
}

/** Script family of a language ("ur" → "arabic", "fr" → "latin", "ja" → "cjk"). */
function familyOfLang(lang: string): string {
  const l = (lang || '').toLowerCase();
  if (l === 'el' || l === 'grc') return 'el';
  if (l === 'he' || l === 'yi' || l === 'iw') return 'he';
  if (l === 'bn' || l === 'as' || l === 'mni') return 'bn';
  if (l === 'pa' || l === 'pa-guru') return 'pa';
  const g = SCRIPT_GROUP(l);
  return g === l && !['gu', 'ta', 'te', 'kn', 'ml', 'si', 'th'].includes(l) ? 'latin' : g;
}

interface ScriptCount {
  top: Script | null;
  family: string;
  share: number;
  letters: number;
}

function countScripts(text: string, limit = 4000): ScriptCount {
  const counts = new Map<string, number>();
  const first = new Map<string, Script>();
  let letters = 0;
  let n = 0;
  for (const ch of text) {
    if (++n > limit) break;
    const s = scriptOf(ch.codePointAt(0) || 0);
    if (!s) continue;
    const f = familyOf(s);
    counts.set(f, (counts.get(f) || 0) + 1);
    if (!first.has(f)) first.set(f, s);
    letters += 1;
  }
  let family = '';
  let topN = 0;
  for (const [f, c] of counts) {
    if (c > topN) {
      family = f;
      topN = c;
    }
  }
  return { top: first.get(family) || null, family, share: letters ? topN / letters : 0, letters };
}

/** Letters per script family in a text (for the quick "is this page mixed?" check). */
function familyLetters(text: string, limit = 200000): Map<string, number> {
  const counts = new Map<string, number>();
  let n = 0;
  for (const ch of text) {
    if (++n > limit) break;
    const s = scriptOf(ch.codePointAt(0) || 0);
    if (s) counts.set(familyOf(s), (counts.get(familyOf(s)) || 0) + 1);
  }
  return counts;
}

function explicitLangOf(el: Element): string {
  const owner = el.closest('[*|lang]');
  if (!owner) return '';
  const name = owner.localName.toLowerCase();
  if (name === 'html' || name === 'body') return '';
  if (owner.hasAttribute('data-p2p-lang')) return owner.getAttribute('data-p2p-lang') || '';
  return metaLanguage(owner.getAttribute('lang') || owner.getAttributeNS(XML_NS, 'lang') || '');
}

/**
 * Tag the paragraphs of a page that are in a different language from the page (docLang).
 * Returns the other languages found (e.g. ["ur"] on an English + Urdu page), [] for normal pages.
 * Safe to call again on the same page.
 */
export function tagBlockLanguages(doc: Document, docLang: string): string[] {
  const root = doc.documentElement;
  const body = doc.body;
  if (!root || !body) return [];
  if (root.hasAttribute('data-p2p-mixed')) {
    const prev = root.getAttribute('data-p2p-mixed') || '';
    return prev ? prev.split(',') : [];
  }
  const done = (langs: string[]): string[] => {
    root.setAttribute('data-p2p-mixed', langs.join(','));
    return langs;
  };
  const pageLang = (docLang || '').toLowerCase();
  const pageFamily = pageLang ? familyOfLang(pageLang) : 'latin';

  // Quick check: one script and no language marks inside the page → nothing to do.
  const hasExplicit = Boolean(body.querySelector('[*|lang]'));
  if (!hasExplicit) {
    const fams = Array.from(familyLetters(body.textContent || '').values()).sort((a, b) => b - a);
    if (fams.length < 2 || fams[1] < 40) return done([]);
  }

  // Leaf blocks (paragraphs, headings, list items, cells ... that hold text, not other blocks).
  type Block = { el: Element; sc: ScriptCount; explicit: string; text: string };
  const blocks: Block[] = [];
  const all = body.querySelectorAll(BLOCK_SEL);
  for (let i = 0; i < all.length && blocks.length < MAX_BLOCKS; i++) {
    const el = all[i];
    if (el.querySelector(BLOCK_SEL)) continue;
    if (el.closest('pre, code, svg, math')) continue;
    const text = el.textContent || '';
    const sc = countScripts(text);
    if (sc.letters < 2 || !sc.top) continue;
    blocks.push({ el, sc, explicit: explicitLangOf(el), text });
  }
  if (!blocks.length) return done([]);

  // Language of each script family on this page, decided from all its paragraphs together.
  // A language mark (lang="…") on a paragraph is trusted when it matches the paragraph's script.
  const trusted = (b: Block) => b.explicit && b.sc.share >= 0.6 && familyOfLang(b.explicit) === b.sc.family;
  const famText = new Map<string, string>();
  const famMarked = new Set<string>();
  for (const b of blocks) {
    if (b.sc.share < 0.6) continue;
    if (trusted(b)) {
      famMarked.add(b.sc.family);
      continue;
    }
    const prev = famText.get(b.sc.family) || '';
    if (prev.length < 12000) famText.set(b.sc.family, `${prev} ${b.text}`);
  }
  const famLang = new Map<string, string>();
  for (const [fam, text] of famText) {
    const g = guessTextLanguage(text);
    const firstScript = blocks.find((b) => b.sc.family === fam)?.sc.top || 'latin';
    if (fam === pageFamily && !famMarked.has(fam)) {
      // the page's own script: keep the page language (no tagging)
      famLang.set(fam, pageLang);
    } else if (fam === pageFamily) {
      // same script as the page AND marked paragraphs (e.g. English original + French translation):
      // the unmarked paragraphs are the other language only when the text clearly says so
      famLang.set(fam, g.lang && g.confidence >= 0.55 ? g.lang : pageLang);
    } else {
      famLang.set(fam, g.lang && familyOfLang(g.lang) === fam ? g.lang : SCRIPT_LANG[firstScript]);
    }
  }

  const found = new Set<string>();
  for (const b of blocks) {
    let lang = '';
    if (trusted(b)) lang = b.explicit;
    else if (b.sc.share >= 0.6) lang = famLang.get(b.sc.family) || '';
    if (!lang) continue;
    const el = b.el;
    if (lang === pageLang || (!pageLang && lang === 'en')) {
      // page language: only fix the direction (e.g. an English page of a book marked as Urdu,
      // which the reader lays out right-to-left)
      const rtlPage = fontPlanFor(lang).rtl;
      const cur = (el.closest('[dir]')?.getAttribute('dir') || 'ltr').toLowerCase();
      if (rtlPage !== (cur === 'rtl')) el.setAttribute('dir', rtlPage ? 'rtl' : 'ltr');
      continue;
    }
    el.setAttribute('data-p2p-lang', lang);
    if ((el.getAttribute('lang') || '').toLowerCase() !== lang) {
      el.setAttribute('lang', lang);
      try {
        el.setAttributeNS(XML_NS, 'xml:lang', lang);
      } catch {
        // ignore
      }
    }
    // direction of its own language (an English paragraph on an Urdu page stays left-to-right)
    const rtl = fontPlanFor(lang).rtl;
    const dirOwner = el.closest('[dir]');
    const current = (dirOwner?.getAttribute('dir') || 'ltr').toLowerCase();
    if (rtl && current !== 'rtl') el.setAttribute('dir', 'rtl');
    else if (!rtl && current === 'rtl') el.setAttribute('dir', 'ltr');
    found.add(lang);
  }
  return done(Array.from(found).slice(0, 4));
}

/** Other languages in a text sample (different scripts only), e.g. "ur" in an English + Urdu book. */
export function otherScriptLanguages(text: string, mainLang: string): string[] {
  const mainFamily = mainLang ? familyOfLang(mainLang) : 'latin';
  const buf = new Map<string, string>();
  let last = '';
  for (const ch of text.slice(0, 30000)) {
    const s = scriptOf(ch.codePointAt(0) || 0);
    if (s) last = familyOf(s);
    if (!last) continue;
    buf.set(last, (buf.get(last) || '') + ch);
  }
  const out: string[] = [];
  for (const [fam, t] of buf) {
    if (fam === mainFamily) continue;
    const g = guessTextLanguage(t);
    if (g.letters < 200) continue;
    out.push(g.lang && familyOfLang(g.lang) === fam ? g.lang : fam === 'arabic' ? 'ar' : g.lang || '');
  }
  return out.filter(Boolean).slice(0, 3);
}
```


### File: `src/lib/books/bookFonts.ts`

**Edit 21** — in `src/lib/books/bookFonts.ts` replace this block:

```ts
 * the website is down) once they have been used one time.
 */
import { BOOK_FONTS, type BookFontFile, type BookFontId } from './bookFontFiles.ts';
import { type FontPlan } from './bookLang.ts';

const CACHE = 'p2p-books-fonts';
const bytes = new Map<string, Promise<ArrayBuffer | null>>();
```

with:

```ts
 * the website is down) once they have been used one time.
 */
import { BOOK_FONTS, type BookFontFile, type BookFontId } from './bookFontFiles.ts';
import { fontPlanFor, tagBlockLanguages, type FontPlan } from './bookLang.ts';

const CACHE = 'p2p-books-fonts';
const bytes = new Map<string, Promise<ArrayBuffer | null>>();
```

**Edit 22** — in `src/lib/books/bookFonts.ts` replace this block:

```ts
  return rules.join('\n');
}

/**
 * Apply a plan to one book page: language/direction attributes, FontFace objects and CSS.
 * Safe to call again (replaces the previous plan of that page).
```

with:

```ts
  return rules.join('\n');
}

/** Font family of a plan, as used first in a font-family list ("" = none). */
function primaryFamily(plan: FontPlan): string {
  if (plan.font) return `"${BOOK_FONTS[plan.font].family}"`;
  return plan.stack || '';
}

/**
 * Bilingual pages: CSS for the paragraphs tagged with another language (bookLang.ts
 * tagBlockLanguages → data-p2p-lang). Each one gets the font of its own language, so an
 * English + Urdu page shows English in the English font and Urdu in Nastaliq at the same time.
 * The downloaded script fonts only cover their own letters (unicode-range), so they are also
 * listed after the paragraph's font: an Urdu word inside an English paragraph is still Nastaliq.
 */
export function mixedCss(page: FontPlan, others: FontPlan[]): string {
  if (!others.length) return '';
  const scriptFaces = [page, ...others].filter((p) => p.kind === 'script' && p.font).map(primaryFamily);
  const rules: string[] = [];
  for (const p of others) {
    const sel = `[data-p2p-lang="${p.lang}"]`;
    const textSel = `${sel}, ${sel} *:not(pre):not(code):not(kbd):not(samp):not(tt):not(svg):not(svg *):not(math):not(math *)`;
    const own = primaryFamily(p);
    const extra = scriptFaces.filter((f) => f !== own);
    let latin = 'var(--p2p-latin-font, ui-serif, Georgia, serif)';
    if (p.kind === 'latin' && p.font) latin = `var(--p2p-latin-font, ${own}, ui-serif, Georgia, serif)`;
    const list = p.kind === 'script' && own ? [own, ...extra, latin] : [...extra, latin];
    rules.push(`${textSel} { font-family: ${list.join(', ')} !important; }`);
    // size and line height of its own script, not of the page's script
    const pageScale = page.scale && page.scale !== 1 ? page.scale : 1;
    const scale = (p.scale || 1) / pageScale;
    const decl: string[] = [];
    if (Math.abs(scale - 1) > 0.001) decl.push(`font-size: ${scale.toFixed(4)}em !important;`);
    if (p.minLineHeight) decl.push(`line-height: max(var(--p2p-lh, 1.5), ${p.minLineHeight}) !important;`);
    else if (page.minLineHeight) decl.push('line-height: var(--p2p-lh, 1.5) !important;');
    if (decl.length) rules.push(`${sel} { ${decl.join(' ')} }`);
  }
  return rules.join('\n');
}

/**
 * Apply a plan to one book page: language/direction attributes, FontFace objects and CSS.
 * Safe to call again (replaces the previous plan of that page).
```

**Edit 23** — in `src/lib/books/bookFonts.ts` replace this block:

```ts
    const declared = (root.getAttribute('lang') || '').toLowerCase().split('-')[0];
    if (plan.lang && declared !== plan.lang.split('-')[0]) root.setAttribute('lang', plan.lang);
    if (plan.rtl && root.getAttribute('dir') !== 'rtl' && !doc.body?.getAttribute('dir')) root.setAttribute('dir', 'rtl');
    let style = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
    const css = planCss(plan);
    if (!css) {
      style?.remove();
    } else {
```

with:

```ts
    const declared = (root.getAttribute('lang') || '').toLowerCase().split('-')[0];
    if (plan.lang && declared !== plan.lang.split('-')[0]) root.setAttribute('lang', plan.lang);
    if (plan.rtl && root.getAttribute('dir') !== 'rtl' && !doc.body?.getAttribute('dir')) root.setAttribute('dir', 'rtl');
    // bilingual page: paragraphs in another language get that language's font too
    let others: FontPlan[] = [];
    try {
      others = tagBlockLanguages(doc, plan.lang).map((l) => fontPlanFor(l));
    } catch {
      others = [];
    }
    extraPlans.set(doc, others);
    let style = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
    const css = [planCss(plan), mixedCss(plan, others)].filter(Boolean).join('\n');
    if (!css) {
      style?.remove();
    } else {
```

**Edit 24** — in `src/lib/books/bookFonts.ts` replace this block:

```ts
  } catch {
    // never block a page because of fonts
  }
  return addFontFaces(doc, plan).catch(() => undefined);
}
```

with:

```ts
  } catch {
    // never block a page because of fonts
  }
  const extra = extraPlans.get(doc) || [];
  return Promise.all([plan, ...extra].map((p) => addFontFaces(doc, p).catch(() => undefined))).then(() => undefined);
}

const extraPlans = new WeakMap<Document, FontPlan[]>();
```


### File: `src/components/books/BookReader.tsx`

**Edit 25** — in `src/components/books/BookReader.tsx` replace this block:

```tsx
} from '../../lib/books/bookStore.ts';
import { openBookObject } from '../../lib/books/bookFormats.ts';
import { openWithRenderer } from '../../lib/books/continuousScroller.ts';
import { detectBookLanguage, detectDocLanguage, fontPlanFor } from '../../lib/books/bookLang.ts';
import { applyFontPlan, preloadFontPlan } from '../../lib/books/bookFonts.ts';
import { enterReadingMode, exitReadingMode } from '../../lib/books/readingMode.ts';
import { useBackHandler } from '../../hooks/useBackHandler.ts';
```

with:

```tsx
} from '../../lib/books/bookStore.ts';
import { openBookObject } from '../../lib/books/bookFormats.ts';
import { openWithRenderer } from '../../lib/books/continuousScroller.ts';
import { bookOtherLanguages, detectBookLanguage, detectDocLanguage, fontPlanFor } from '../../lib/books/bookLang.ts';
import { applyFontPlan, preloadFontPlan } from '../../lib/books/bookFonts.ts';
import { enterReadingMode, exitReadingMode } from '../../lib/books/readingMode.ts';
import { useBackHandler } from '../../hooks/useBackHandler.ts';
```

**Edit 26** — in `src/components/books/BookReader.tsx` replace this block:

```tsx
          // The font files come from the device cache when offline.
          const within = <T,>(p: Promise<T>, ms: number, fallback: T) =>
            Promise.race([p.catch(() => fallback), new Promise<T>((r) => window.setTimeout(() => r(fallback), ms))]);
          bookLangRef.current = await within(detectBookLanguage(obj), 2500, book.lang || '');
          if (bookLangRef.current && bookLangRef.current !== book.lang) {
            void updateBook(uid, book.hash, { lang: bookLangRef.current }, { sync: false }).catch(() => undefined);
          }
          await within(preloadFontPlan(fontPlanFor(bookLangRef.current)), 3000, false);
          if (cancelled) {
            obj?.destroy?.();
            return;
```

with:

```tsx
          // The font files come from the device cache when offline.
          const within = <T,>(p: Promise<T>, ms: number, fallback: T) =>
            Promise.race([p.catch(() => fallback), new Promise<T>((r) => window.setTimeout(() => r(fallback), ms))]);
          let detected = false;
          bookLangRef.current = await within(
            detectBookLanguage(obj).then((l) => ((detected = true), l)),
            2500,
            book.lang || ''
          );
          // bilingual book (e.g. English + Urdu): the second language's font is made ready too
          const others = detected ? bookOtherLanguages(obj) : book.langs || [];
          const sameOthers = (book.langs || []).join(',') === others.join(',');
          if ((bookLangRef.current && bookLangRef.current !== book.lang) || (detected && !sameOthers)) {
            void updateBook(uid, book.hash, { lang: bookLangRef.current || book.lang, langs: others }, { sync: false }).catch(() => undefined);
          }
          const plans = [bookLangRef.current, ...others].map((l) => fontPlanFor(l));
          await within(Promise.all(plans.map((p) => preloadFontPlan(p))).then((r) => r.every(Boolean)), 3000, false);
          if (cancelled) {
            obj?.destroy?.();
            return;
```


### File: `src/lib/books/bookStore.ts`

**Edit 27** — in `src/lib/books/bookStore.ts` replace this block:

```ts
  source?: 'translate' | 'import';
  /** detected language of the book (device only; picks the automatic reading font) */
  lang?: string;
}

const DB_NAME = 'p2p-books';
```

with:

```ts
  source?: 'translate' | 'import';
  /** detected language of the book (device only; picks the automatic reading font) */
  lang?: string;
  /** second languages of a bilingual book, e.g. ["ur"] for English + Urdu (device only; their fonts are saved for offline use too) */
  langs?: string[];
}

const DB_NAME = 'p2p-books';
```


### File: `src/lib/books/bookSync.ts`

**Edit 28** — in `src/lib/books/bookSync.ts` replace this block:

```ts
        sizeBytes: file.size,
        hasFile: true,
        lang: info?.lang || existing.lang,
        deletedAt: null,
        dirty: existing.deletedAt ? true : existing.dirty,
        updatedAt: existing.deletedAt ? now : existing.updatedAt,
```

with:

```ts
        sizeBytes: file.size,
        hasFile: true,
        lang: info?.lang || existing.lang,
        langs: info?.langs?.length ? info.langs : existing.langs,
        deletedAt: null,
        dirty: existing.deletedAt ? true : existing.dirty,
        updatedAt: existing.deletedAt ? now : existing.updatedAt,
```

**Edit 29** — in `src/lib/books/bookSync.ts` replace this block:

```ts
        dirty: true,
        source,
        lang: info?.lang || '',
      };
  await putBook(rec);
  notifyChanged();
```

with:

```ts
        dirty: true,
        source,
        lang: info?.lang || '',
        langs: info?.langs || [],
      };
  await putBook(rec);
  notifyChanged();
```


---

## Checks after applying
- `npm run lint` (tsc --noEmit) passes and `npm run build` succeeds.
- `dist/manifest.webmanifest` contains `"share_target"` with action `/books/share-target?from=chats`. `public/books.webmanifest` contains `"share_target"` with action `/books/share-target`.
- Run `curl -s -o /dev/null -w "%{http_code} %{redirect_url}" -X POST http://localhost:3000/books/share-target`. It answers `303` with a redirect to `/books?source=books-app&shared=pwa-failed`.
- After publishing:
  1. **The translated book that failed before** (for example from the translator's EPUB output) imports into P2P Books and opens. Its table of contents lists the chapters with real names, and tapping one jumps there.
  2. **A new translation** keeps the TOC links: tapping a chapter in the book's own contents page works.
  3. **Android, installed web app:** install P2P Books (Add to Home screen). In the Files app or Google Drive, share an EPUB. "P2P Books" is in the list; tap it, and the book is added and opens.
  4. **Android app 2.1.7:**
     - With the P2P Books icon on the home screen, share an EPUB: "P2P Books" is in the list. Tap it, then tap "Add Book", and the book opens.
     - Without the icon, share it to "p2p" and choose "Add to P2P Books".
     - Sharing a photo to "p2p" still goes to the chats as before.
  5. **Windows app 2.0.4:** right-click an .epub, then "Open with → P2P Books" (or "Send to → P2P Books"). The P2P Books window opens and the book is added.
  6. **Bilingual fonts:**
     - Open an English + Urdu bilingual book (for example a "bilingual" EPUB from the p2p translator). English paragraphs are in the English font, left-to-right. Urdu paragraphs are in Nastaliq, right-to-left, with a taller line height. Both show on the same page.
     - An Urdu book with some English paragraphs: the English paragraphs are left-to-right in the English font.
     - English + Hindi: Hindi in the Devanagari font. English + French: French in Garamond, English in the Settings font.
     - An English-only book looks exactly as before. Changing the font in Settings still changes the English text.
     - After opening a bilingual book once while online, it opens with both fonts offline (airplane mode).
