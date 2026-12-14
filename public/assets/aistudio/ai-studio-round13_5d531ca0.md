# Round 13 — P2P Books (native e-book reader inside P2P, Apple Books style, "liquid water glass")

Applies on top of the current `main` (commit `326c2c9`, Round 11 "reply & forward").
Apply EVERYTHING exactly as written: create the new files with exactly the content shown, then do the exact edits.
Do not rewrite, reorder or "simplify" anything. Do NOT commit `.data/`.

**Two new npm packages** are added to `package.json`: `foliate-js@1.0.1` (MIT, the e-book engine used by Readest/Foliate) and `pdfjs-dist@6.5.438` (Apache-2.0, Mozilla PDF.js). Run `npm install` after applying.
**One new DB table** `p2p_books` is added to `src/db/schema.ts` (Cloud SQL). It MUST stay in `schema.ts`, otherwise publishing drops it. The server creates it lazily (`CREATE TABLE IF NOT EXISTS`) on first use, so nothing runs at boot.

## What this adds

### 1. Entry point
- A new round **Books** button (open-book icon) next to the Sale Calculator button in the Chats header. It opens P2P Books full screen (portal to `document.body`, z-index 300, above the buddy overlay).
- The library and reader are lazy-loaded (`React.lazy`), so the chat screen does not get heavier. The PDF engine (`books-pdf` chunk) and its worker only load when a PDF is opened.
- P2P Buddy (Miko) is suspended while Books is open. A book cannot be opened during a voice call (toast "Finish the call to open P2P Books."), and Books closes if a call becomes active.

### 2. Library (Apple Books layout, liquid glass)
- **Home tab:**
  - A **Continue** card for the last book (cover, chapter, progress bar, Resume).
  - A **Today** reading-goal ring (10 min), the books finished this year, and a day streak.
  - A **Recently Added** shelf.
- **Library tab:**
  - Search, plus filter pills (All / Reading / Finished / Not on this device).
  - Grid or list view, sorted by Recent / Title / Author.
  - "NEW" badges and progress %.
- **Floating glass tab bar** (Home / Library) with a sliding bubble, and a round **+** button to add books. Drag & drop works on PC.
- **Book "…" menu:** Mark as Finished / Still Reading, Start Over, Book Info, Remove from this device (keeps your place and highlights), Delete from Library.
- **Covers:** real covers are extracted from the book (shrunk to a small JPEG). Books without a cover get a generated gradient cover with the title.

### 3. Formats
- EPUB, MOBI/AZW3/AZW/PRC (DRM-free Kindle), FB2/FBZ, CBZ comics, PDF and TXT. Max 300 MB per file.
- Rendering is done by foliate-js; PDF uses pdf.js page canvases plus a selectable text layer.
- **Security:** book pages render in sandboxed blob iframes. Every chapter is cleaned before display: `<script>` is disabled, `on*` handlers and `javascript:` links are removed, nested frames/objects are neutralised. A book can never run code inside P2P. Elements are neutralised in place, so positions (CFIs) are unchanged.

### 4. Reader (iOS 26/27 Apple Books layout)
- **Top:** Close (top-left), title, and a Bookmark button (top-right). The bookmark turns red when the current page is bookmarked.
- **Bottom:**
  - A page scrubber.
  - A centre pill "Page X of Y" (inside the chapter), with "N min left in chapter · %" under it.
  - A "Back to …" pill after jumping.
  - A **…** glass menu (bottom-right): Contents, Search Book, Themes & Settings, Bookmarks & Highlights.
- **Turning pages:**
  - Tap the left/right 28% of the page; tap the middle to show/hide the controls.
  - Swipe; arrow keys / Space / PageUp / PageDown; mouse wheel on PC.
  - Animated page turns or scrolling view.
- **Themes & Settings:**
  - Text size 70–220%.
  - 7 themes (Original, Quiet, Paper, Bold, Calm, Focus, Night) that follow the app dark mode.
  - Fonts: Original, New York, Georgia, Palatino and more.
  - Line spacing, margins, justify, bold text, scrolling view, page-turn animation, and two pages on wide screens.
  - PDFs are inverted in dark themes.
- **Highlights & notes:** select text to get a glass popover with 5 colours plus underline, note, copy and delete. Highlights are listed in Bookmarks & Highlights.
- **Search:** full-book search with grouped excerpts.
- **Open animation:** the cover zooms open. Position is saved continuously (700 ms debounce). Reaching the end marks the book Finished.

### 5. Storage — books stay on the device, only ~1–2 KB metadata on the server
- **On the device:** files are stored only in the browser/app IndexedDB (`p2p-books`). They are never uploaded.
- **Book ID:** a content fingerprint (SHA-256 over sampled bytes plus the size, like KOReader/Readest partial hashes). The same file gives the same ID on any phone/PC, whatever its file name.
- **On the server (`/api/books`, table `p2p_books`):** only title, author, format, size, progress, last position (CFI), chapter name, status, highlights, bookmarks and the reader settings row (`__prefs__`).
- **Sync rules:** newest wins; highlights/bookmarks merge by id with deletion tombstones. Caps: 3000 books, 400 highlights and 200 bookmarks per book; per-user rate limit.
- **New device:** books from your other devices show as "On another device / Add file". Adding the same file resumes exactly where you stopped, with your highlights.

### 6. Reading mode = fully offline while a book is open
- **When a book opens:**
  - The app tells the server "reading" (a 4 h TTL flag), so **no push notifications and no call rings** are sent.
  - It closes the WebSocket / realtime connection immediately.
  - It blocks every request to `/api/*`, so there is no traffic and no click logging.
- **When the book closes:**
  - The gate reopens and the existing resume path runs (a synthetic `online` event).
  - The WebSocket reconnects instantly (~0.1 s in tests), the outbox flushes and chats reload, so the user never feels they were offline.
  - The server flag is also cleared as soon as a socket connects.

### 7. AI Translate Studio → "Open in P2P Books"
- A completed translation now has an **Open in P2P Books** button (next to "Download .epub") and a book icon in the jobs list.
- It downloads the translated EPUB into the device library and opens it in the reader.

### 8. PWA / APK / .exe
- **PWA:** the reader code is precached. The 1.2 MB PDF worker is cached on first use (`p2p-books-engine` runtime cache) instead of being precached.
- **APK and .exe:** the file picker accepts any file; the Android WebView chooser and WebView2 need no change.

## New files (create each with exactly this content)


### New file: `server/books.ts`

```ts
/**
 * P2P Books — server side.
 *
 * Book FILES never come to the server: they stay on the user's device (IndexedDB).
 * The server keeps only a tiny metadata row per user + book (about 1–2 KB):
 *   title, author, format, size, last position (CFI + percent), status, highlights, bookmarks,
 *   plus one "__prefs__" row with the reader settings (theme, font, size ...).
 *
 * A book is identified by a content fingerprint (`book_hash`, SHA-256 of sampled bytes of the
 * file, computed on the device). Adding the same file on a new phone gives the same hash, so the
 * reader resumes from the last position.
 *
 * Storage: local SQLite (fast) + Cloud SQL `p2p_books` (source of truth, survives republish —
 * the table is listed in src/db/schema.ts so publishing never drops it).
 *
 * Reading mode: while a book is open the app goes fully offline. `POST /books/reading {on:true}`
 * marks the user as "reading" so no push notifications (messages / calls) are sent; the flag is
 * cleared by `{on:false}`, by any new WebSocket connection of the user, or after 4 hours.
 */
import express from 'express';
import { sql } from 'drizzle-orm';
import { db } from './db.ts';
import { pgDb } from '../src/db/index.ts';
import { requireAuth, type AuthedRequest } from './auth.ts';
import { createLimiter } from './security.ts';

const PREFS_HASH = '__prefs__';
const MAX_BOOKS_PER_USER = 3000;
const MAX_HIGHLIGHTS = 400;
const MAX_BOOKMARKS = 200;
const MAX_ITEMS_PER_PUT = 200;
const READING_TTL_MS = 4 * 60 * 60 * 1000;

db.exec(`
  CREATE TABLE IF NOT EXISTS p2p_books (
    user_id TEXT NOT NULL,
    book_hash TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL DEFAULT '',
    format TEXT NOT NULL DEFAULT '',
    size_bytes INTEGER NOT NULL DEFAULT 0,
    progress REAL NOT NULL DEFAULT 0,
    location TEXT,
    chapter TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'new',
    highlights_json TEXT NOT NULL DEFAULT '[]',
    bookmarks_json TEXT NOT NULL DEFAULT '[]',
    settings_json TEXT,
    added_at INTEGER NOT NULL DEFAULT 0,
    opened_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0,
    deleted_at INTEGER,
    PRIMARY KEY (user_id, book_hash)
  );
`);

const PG_DDL = `CREATE TABLE IF NOT EXISTS p2p_books (
  user_id text NOT NULL, book_hash text NOT NULL, title text NOT NULL DEFAULT '', author text NOT NULL DEFAULT '',
  format text NOT NULL DEFAULT '', size_bytes bigint NOT NULL DEFAULT 0, progress real NOT NULL DEFAULT 0,
  location text, chapter text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'new',
  highlights_json text NOT NULL DEFAULT '[]', bookmarks_json text NOT NULL DEFAULT '[]', settings_json text,
  added_at bigint NOT NULL DEFAULT 0, opened_at bigint NOT NULL DEFAULT 0, updated_at bigint NOT NULL DEFAULT 0,
  deleted_at bigint,
  CONSTRAINT p2p_books_pkey PRIMARY KEY (user_id, book_hash)
);`;

// ---------------------------------------------------------------------------
// Reading mode (no pushes while a book is open)
// ---------------------------------------------------------------------------
const readingUntil = new Map<string, number>();

export function isUserReading(userId: string): boolean {
  const until = readingUntil.get(userId);
  if (!until) return false;
  if (until < Date.now()) {
    readingUntil.delete(userId);
    return false;
  }
  return true;
}

export function clearUserReading(userId: string): void {
  readingUntil.delete(userId);
}

// ---------------------------------------------------------------------------
// Types + sanitizing
// ---------------------------------------------------------------------------
interface Highlight {
  id: string;
  cfi: string;
  color: string;
  text: string;
  note: string;
  u: number;
  d?: 1;
}
interface Bookmark {
  id: string;
  cfi: string;
  label: string;
  u: number;
  d?: 1;
}
export interface BookMeta {
  hash: string;
  title: string;
  author: string;
  format: string;
  sizeBytes: number;
  progress: number;
  location: string | null;
  chapter: string;
  status: 'new' | 'reading' | 'finished';
  highlights: Highlight[];
  bookmarks: Bookmark[];
  addedAt: number;
  openedAt: number;
  updatedAt: number;
  deletedAt: number | null;
}
interface BookRow {
  user_id: string;
  book_hash: string;
  title: string;
  author: string;
  format: string;
  size_bytes: number;
  progress: number;
  location: string | null;
  chapter: string;
  status: string;
  highlights_json: string;
  bookmarks_json: string;
  settings_json: string | null;
  added_at: number;
  opened_at: number;
  updated_at: number;
  deleted_at: number | null;
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v : '').slice(0, max);
const num = (v: unknown, min: number, max: number, dflt = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
};
const isHash = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{16,64}$/.test(v);
const COLORS = new Set(['yellow', 'green', 'blue', 'pink', 'purple', 'underline']);

function cleanHighlights(raw: unknown): Highlight[] {
  if (!Array.isArray(raw)) return [];
  const out: Highlight[] = [];
  for (const h of raw.slice(0, MAX_HIGHLIGHTS * 2)) {
    if (!h || typeof h !== 'object') continue;
    const o = h as Record<string, unknown>;
    const id = str(o.id, 40);
    const cfi = str(o.cfi, 700);
    if (!id || !cfi) continue;
    const color = COLORS.has(String(o.color)) ? String(o.color) : 'yellow';
    const item: Highlight = { id, cfi, color, text: str(o.text, 240), note: str(o.note, 600), u: num(o.u, 0, 9e15) };
    if (o.d) item.d = 1;
    out.push(item);
  }
  return out;
}

function cleanBookmarks(raw: unknown): Bookmark[] {
  if (!Array.isArray(raw)) return [];
  const out: Bookmark[] = [];
  for (const b of raw.slice(0, MAX_BOOKMARKS * 2)) {
    if (!b || typeof b !== 'object') continue;
    const o = b as Record<string, unknown>;
    const id = str(o.id, 40);
    const cfi = str(o.cfi, 700);
    if (!id || !cfi) continue;
    const item: Bookmark = { id, cfi, label: str(o.label, 160), u: num(o.u, 0, 9e15) };
    if (o.d) item.d = 1;
    out.push(item);
  }
  return out;
}

/** Union by id, the newer edit (`u`) wins; deleted entries are kept as small tombstones. */
function mergeById<T extends { id: string; u: number; d?: 1 }>(a: T[], b: T[], max: number): T[] {
  const map = new Map<string, T>();
  for (const x of [...a, ...b]) {
    const prev = map.get(x.id);
    if (!prev || x.u > prev.u || (x.u === prev.u && x.d && !prev.d)) map.set(x.id, x);
  }
  const all = Array.from(map.values()).sort((p, q) => p.u - q.u);
  // Drop the oldest tombstones first, then the oldest live items, to respect the cap.
  while (all.length > max) {
    const i = all.findIndex((x) => x.d);
    all.splice(i >= 0 ? i : 0, 1);
  }
  return all;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  try {
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function rowToMeta(r: BookRow): BookMeta {
  const status = r.status === 'finished' || r.status === 'reading' ? r.status : 'new';
  return {
    hash: r.book_hash,
    title: r.title,
    author: r.author,
    format: r.format,
    sizeBytes: Number(r.size_bytes || 0),
    progress: Number(r.progress || 0),
    location: r.location || null,
    chapter: r.chapter || '',
    status,
    highlights: parseJson<Highlight[]>(r.highlights_json, []),
    bookmarks: parseJson<Bookmark[]>(r.bookmarks_json, []),
    addedAt: Number(r.added_at || 0),
    openedAt: Number(r.opened_at || 0),
    updatedAt: Number(r.updated_at || 0),
    deletedAt: r.deleted_at == null ? null : Number(r.deleted_at),
  };
}

function cleanIncoming(raw: unknown): BookMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (!isHash(o.hash)) return null;
  const status = o.status === 'finished' || o.status === 'reading' ? o.status : 'new';
  return {
    hash: o.hash,
    title: str(o.title, 200),
    author: str(o.author, 160),
    format: str(o.format, 12),
    sizeBytes: num(o.sizeBytes, 0, 5e9),
    progress: num(o.progress, 0, 1),
    location: o.location ? str(o.location, 1200) : null,
    chapter: str(o.chapter, 160),
    status,
    highlights: cleanHighlights(o.highlights),
    bookmarks: cleanBookmarks(o.bookmarks),
    addedAt: num(o.addedAt, 0, 9e15),
    openedAt: num(o.openedAt, 0, 9e15),
    updatedAt: num(o.updatedAt, 0, Date.now() + 60_000),
    deletedAt: o.deletedAt ? num(o.deletedAt, 0, 9e15) : null,
  };
}

// ---------------------------------------------------------------------------
// Cloud SQL (lazy: table check once, per-user hydration on first use)
// ---------------------------------------------------------------------------
let pgReady: Promise<boolean> | null = null;
const hydratedUsers = new Set<string>();

function pgErr(err: unknown): string {
  const cause = err instanceof Error ? (err as Error & { cause?: unknown }).cause : undefined;
  return cause instanceof Error ? cause.message : err instanceof Error ? err.message : String(err);
}

function ensurePg(): Promise<boolean> {
  if (!pgDb) return Promise.resolve(false);
  if (!pgReady) {
    pgReady = (async () => {
      try {
        const res = await pgDb!.execute(
          sql`SELECT 1 FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'p2p_books'`
        );
        const rows = (res as unknown as { rows?: unknown[] }).rows || [];
        if (rows.length === 0) await pgDb!.execute(sql.raw(PG_DDL));
        return true;
      } catch (err) {
        console.warn('[p2p-books] Cloud SQL not ready:', pgErr(err));
        pgReady = null; // retry on the next request
        return false;
      }
    })();
  }
  return pgReady;
}

const upsertLocal = db.prepare(`
  INSERT INTO p2p_books (user_id, book_hash, title, author, format, size_bytes, progress, location, chapter, status,
    highlights_json, bookmarks_json, settings_json, added_at, opened_at, updated_at, deleted_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(user_id, book_hash) DO UPDATE SET title = excluded.title, author = excluded.author,
    format = excluded.format, size_bytes = excluded.size_bytes, progress = excluded.progress,
    location = excluded.location, chapter = excluded.chapter, status = excluded.status,
    highlights_json = excluded.highlights_json, bookmarks_json = excluded.bookmarks_json,
    settings_json = excluded.settings_json, added_at = excluded.added_at, opened_at = excluded.opened_at,
    updated_at = excluded.updated_at, deleted_at = excluded.deleted_at
`);

function writeLocal(r: BookRow): void {
  upsertLocal.run(
    r.user_id, r.book_hash, r.title, r.author, r.format, r.size_bytes, r.progress, r.location, r.chapter,
    r.status, r.highlights_json, r.bookmarks_json, r.settings_json, r.added_at, r.opened_at, r.updated_at,
    r.deleted_at
  );
}

async function writePg(r: BookRow): Promise<void> {
  if (!(await ensurePg())) return;
  await pgDb!.execute(sql`INSERT INTO p2p_books (user_id, book_hash, title, author, format, size_bytes, progress,
      location, chapter, status, highlights_json, bookmarks_json, settings_json, added_at, opened_at, updated_at, deleted_at)
    VALUES (${r.user_id}, ${r.book_hash}, ${r.title}, ${r.author}, ${r.format}, ${r.size_bytes}, ${r.progress},
      ${r.location}, ${r.chapter}, ${r.status}, ${r.highlights_json}, ${r.bookmarks_json}, ${r.settings_json},
      ${r.added_at}, ${r.opened_at}, ${r.updated_at}, ${r.deleted_at})
    ON CONFLICT (user_id, book_hash) DO UPDATE SET title = EXCLUDED.title, author = EXCLUDED.author,
      format = EXCLUDED.format, size_bytes = EXCLUDED.size_bytes, progress = EXCLUDED.progress,
      location = EXCLUDED.location, chapter = EXCLUDED.chapter, status = EXCLUDED.status,
      highlights_json = EXCLUDED.highlights_json, bookmarks_json = EXCLUDED.bookmarks_json,
      settings_json = EXCLUDED.settings_json, added_at = EXCLUDED.added_at, opened_at = EXCLUDED.opened_at,
      updated_at = EXCLUDED.updated_at, deleted_at = EXCLUDED.deleted_at`);
}

async function hydrateUser(userId: string): Promise<void> {
  if (hydratedUsers.has(userId) || !(await ensurePg())) return;
  try {
    const res = await pgDb!.execute(sql`SELECT * FROM p2p_books WHERE user_id = ${userId}`);
    const rows = ((res as unknown as { rows?: BookRow[] }).rows || []) as BookRow[];
    for (const r of rows) {
      const local = db
        .prepare('SELECT updated_at FROM p2p_books WHERE user_id = ? AND book_hash = ?')
        .get(userId, r.book_hash) as { updated_at?: number } | undefined;
      if (local && Number(local.updated_at || 0) >= Number(r.updated_at || 0)) continue;
      writeLocal({
        ...r,
        size_bytes: Number(r.size_bytes || 0),
        progress: Number(r.progress || 0),
        added_at: Number(r.added_at || 0),
        opened_at: Number(r.opened_at || 0),
        updated_at: Number(r.updated_at || 0),
        deleted_at: r.deleted_at == null ? null : Number(r.deleted_at),
      });
    }
    hydratedUsers.add(userId);
  } catch (err) {
    console.warn('[p2p-books] hydrate failed:', pgErr(err));
  }
}

function readRow(userId: string, hash: string): BookRow | undefined {
  return db.prepare('SELECT * FROM p2p_books WHERE user_id = ? AND book_hash = ?').get(userId, hash) as
    | BookRow
    | undefined;
}

function listBooks(userId: string): BookMeta[] {
  const rows = db
    .prepare('SELECT * FROM p2p_books WHERE user_id = ? AND book_hash <> ? ORDER BY updated_at DESC LIMIT ?')
    .all(userId, PREFS_HASH, MAX_BOOKS_PER_USER) as unknown as BookRow[];
  return rows.map(rowToMeta);
}

function readPrefs(userId: string): { settings: Record<string, unknown>; updatedAt: number } | null {
  const r = readRow(userId, PREFS_HASH);
  if (!r) return null;
  return { settings: parseJson<Record<string, unknown>>(r.settings_json, {}), updatedAt: Number(r.updated_at || 0) };
}

async function saveBook(userId: string, incoming: BookMeta): Promise<BookMeta> {
  const existing = readRow(userId, incoming.hash);
  const prev = existing ? rowToMeta(existing) : null;
  const newer = !prev || incoming.updatedAt >= prev.updatedAt;
  const base = newer ? incoming : prev!;
  const merged: BookMeta = {
    ...base,
    title: base.title || prev?.title || incoming.title,
    author: base.author || prev?.author || incoming.author,
    highlights: mergeById(prev?.highlights || [], incoming.highlights, MAX_HIGHLIGHTS),
    bookmarks: mergeById(prev?.bookmarks || [], incoming.bookmarks, MAX_BOOKMARKS),
    addedAt: Math.min(prev?.addedAt || incoming.addedAt || Date.now(), incoming.addedAt || Date.now()),
    openedAt: Math.max(prev?.openedAt || 0, incoming.openedAt || 0),
    updatedAt: Math.max(prev?.updatedAt || 0, incoming.updatedAt || 0),
  };
  const row: BookRow = {
    user_id: userId,
    book_hash: merged.hash,
    title: merged.title,
    author: merged.author,
    format: merged.format,
    size_bytes: merged.sizeBytes,
    progress: merged.progress,
    location: merged.location,
    chapter: merged.chapter,
    status: merged.status,
    highlights_json: JSON.stringify(merged.highlights),
    bookmarks_json: JSON.stringify(merged.bookmarks),
    settings_json: null,
    added_at: merged.addedAt,
    opened_at: merged.openedAt,
    updated_at: merged.updatedAt,
    deleted_at: merged.deletedAt,
  };
  writeLocal(row);
  await writePg(row).catch((err) => console.warn('[p2p-books] Cloud SQL write failed:', pgErr(err)));
  return merged;
}

async function savePrefs(userId: string, settings: Record<string, unknown>, updatedAt: number) {
  const current = readPrefs(userId);
  if (current && current.updatedAt > updatedAt) return current;
  const json = JSON.stringify(settings).slice(0, 4000);
  const row: BookRow = {
    user_id: userId, book_hash: PREFS_HASH, title: '', author: '', format: '', size_bytes: 0, progress: 0,
    location: null, chapter: '', status: 'new', highlights_json: '[]', bookmarks_json: '[]', settings_json: json,
    added_at: 0, opened_at: 0, updated_at: updatedAt, deleted_at: null,
  };
  writeLocal(row);
  await writePg(row).catch((err) => console.warn('[p2p-books] Cloud SQL prefs write failed:', pgErr(err)));
  return { settings: parseJson<Record<string, unknown>>(json, {}), updatedAt };
}

function cleanSettings(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 30)) {
    if (!/^[a-zA-Z]{1,24}$/.test(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string') out[k] = v.slice(0, 60);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Routes (mounted at /api/books)
// ---------------------------------------------------------------------------
export function createBooksRouter(): express.Router {
  const router = express.Router();
  const limiter = createLimiter({ name: 'p2p_books', capacity: 40, refillPerSec: 0.5 });

  router.use(requireAuth, (req: AuthedRequest, res, next) => {
    const hit = limiter.take(`u:${req.userId}`, 1);
    if (!hit.ok) {
      res.setHeader('Retry-After', String(hit.retryAfterSec));
      res.status(429).json({ error: 'Too many requests. Please wait a moment.' });
      return;
    }
    next();
  });

  router.get('/sync', async (req: AuthedRequest, res) => {
    const userId = req.userId!;
    await hydrateUser(userId);
    res.json({ books: listBooks(userId), prefs: readPrefs(userId), serverTime: Date.now() });
  });

  router.put('/sync', async (req: AuthedRequest, res) => {
    const userId = req.userId!;
    await hydrateUser(userId);
    const body = (req.body || {}) as { books?: unknown; prefs?: { settings?: unknown; updatedAt?: unknown } };
    const items = Array.isArray(body.books) ? body.books.slice(0, MAX_ITEMS_PER_PUT) : [];
    const count = (db
      .prepare('SELECT COUNT(*) AS n FROM p2p_books WHERE user_id = ?')
      .get(userId) as { n: number }).n;
    const saved: BookMeta[] = [];
    let room = MAX_BOOKS_PER_USER + 1 - Number(count || 0);
    for (const raw of items) {
      const meta = cleanIncoming(raw);
      if (!meta) continue;
      const exists = Boolean(readRow(userId, meta.hash));
      if (!exists) {
        if (room <= 0) continue;
        room -= 1;
      }
      saved.push(await saveBook(userId, meta));
    }
    let prefs = readPrefs(userId);
    if (body.prefs && typeof body.prefs === 'object') {
      const updatedAt = num(body.prefs.updatedAt, 0, Date.now() + 60_000);
      prefs = await savePrefs(userId, cleanSettings(body.prefs.settings), updatedAt);
    }
    res.json({ books: saved, prefs, serverTime: Date.now() });
  });

  router.post('/reading', (req: AuthedRequest, res) => {
    const userId = req.userId!;
    if ((req.body as { on?: unknown } | undefined)?.on === true) {
      readingUntil.set(userId, Date.now() + READING_TTL_MS);
    } else {
      readingUntil.delete(userId);
    }
    res.json({ ok: true });
  });

  return router;
}
```


### New file: `src/types/foliate.d.ts`

```ts
// foliate-js (MIT, https://github.com/johnfactotum/foliate-js) ships plain ES modules without types.
declare module 'foliate-js/view.js' {
  export const makeBook: (file: File | Blob | string) => Promise<any>;
  export class View extends HTMLElement {
    [key: string]: any;
  }
}
declare module 'foliate-js/overlayer.js' {
  export const Overlayer: any;
}
```


### New file: `src/lib/books/readingMode.ts`

```ts
/**
 * P2P Books — reading mode ("fully offline while reading").
 *
 * enterReadingMode():
 *   1. tells the server "I'm reading" (no pushes: no message notifications, no call rings),
 *   2. closes the WebSocket / Metered realtime (AuthContext listens to this module),
 *   3. blocks every new request to /api/* (no traffic, no click logging) until the book closes.
 * exitReadingMode():
 *   opens the gate again, fires a synthetic `online` event — the app's existing resume path then
 *   reconnects the socket instantly, flushes the outbox and reloads the chats — and tells the
 *   server the user is back (pushes resume).
 *
 * If the app goes to the background while a book is open, pushes are re-enabled (the user is not
 * looking at the book); they are paused again when the app comes back to the book.
 */
import { getAuthToken } from '../api.ts';

type Listener = (paused: boolean) => void;

let paused = false;
let gateInstalled = false;
const listeners = new Set<Listener>();
let nativeFetch: typeof fetch | null = null;

function isApiRequest(input: RequestInfo | URL): boolean {
  try {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, window.location.href);
    if (url.origin !== window.location.origin) return false;
    return url.pathname.startsWith('/api/');
  } catch {
    return false;
  }
}

function installGate(): void {
  if (gateInstalled || typeof window === 'undefined') return;
  gateInstalled = true;
  nativeFetch = window.fetch.bind(window);
  const gated: typeof fetch = (input, init) => {
    if (paused && isApiRequest(input)) {
      return Promise.reject(new TypeError('Offline while reading (P2P Books).'));
    }
    return nativeFetch!(input, init);
  };
  window.fetch = gated;
}

/** Direct request that bypasses the gate (only used for the reading on/off signal itself). */
function signalServer(on: boolean): Promise<void> {
  installGate();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
  };
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const req = nativeFetch!('/api/books/reading', {
    method: 'POST',
    credentials: 'include',
    keepalive: true,
    headers,
    body: JSON.stringify({ on }),
  })
    .then(() => undefined)
    .catch(() => undefined);
  // Never let a slow network delay opening/closing a book.
  return Promise.race([req, new Promise<void>((r) => window.setTimeout(r, 1200))]);
}

export function isReadingPaused(): boolean {
  return paused;
}

export function onReadingModeChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function emit(): void {
  for (const fn of Array.from(listeners)) {
    try {
      fn(paused);
    } catch {
      // ignore listener errors
    }
  }
}

let hiddenHandlerInstalled = false;
function onVisibility(): void {
  if (!paused) return;
  void signalServer(document.visibilityState === 'visible');
}

export async function enterReadingMode(): Promise<void> {
  if (paused) return;
  installGate();
  await signalServer(true);
  paused = true;
  if (!hiddenHandlerInstalled) {
    hiddenHandlerInstalled = true;
    document.addEventListener('visibilitychange', onVisibility);
  }
  emit();
}

export function exitReadingMode(): void {
  if (!paused) return;
  paused = false;
  emit();
  // Reuse the app's normal "back online" path: reconnect socket, flush outbox, reload chats.
  try {
    window.dispatchEvent(new Event('online'));
  } catch {
    // ignore
  }
  void signalServer(false);
}
```


### New file: `src/lib/books/bookStore.ts`

```ts
/**
 * P2P Books — on-device storage (IndexedDB). Book files never leave the device.
 *
 * Stores
 *  - books : one record per user + book hash (metadata, cover, position, highlights, bookmarks)
 *  - files : the book file itself (Blob), same key
 */
export type BookFormat = 'epub' | 'mobi' | 'azw3' | 'fb2' | 'cbz' | 'pdf' | 'txt';
export type BookStatus = 'new' | 'reading' | 'finished';
export type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple' | 'underline';

export interface BookHighlight {
  id: string;
  cfi: string;
  color: HighlightColor;
  text: string;
  note: string;
  u: number; // last edit (ms)
  d?: 1; // deleted (tombstone, so other devices learn about it)
}

export interface BookBookmark {
  id: string;
  cfi: string;
  label: string;
  u: number;
  d?: 1;
}

export interface LocalBook {
  key: string; // `${uid}:${hash}`
  uid: string;
  hash: string;
  title: string;
  author: string;
  format: BookFormat | '';
  fileName: string;
  sizeBytes: number;
  cover: Blob | null;
  hasFile: boolean;
  progress: number; // 0..1
  location: string | null; // CFI
  chapter: string;
  status: BookStatus;
  highlights: BookHighlight[];
  bookmarks: BookBookmark[];
  addedAt: number;
  openedAt: number;
  updatedAt: number;
  deletedAt: number | null;
  dirty: boolean; // has local changes the server has not seen yet
  source?: 'translate' | 'import';
}

const DB_NAME = 'p2p-books';
const DB_VERSION = 1;
let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('books')) {
          const s = db.createObjectStore('books', { keyPath: 'key' });
          s.createIndex('uid', 'uid', { unique: false });
        }
        if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error);
      };
    });
  }
  return dbPromise;
}

function tx<T>(store: 'books' | 'files', mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        let result: T;
        req.onsuccess = () => {
          result = req.result;
        };
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error || req.error);
        t.onabort = () => reject(t.error || new Error('IndexedDB transaction aborted'));
      })
  );
}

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
export async function updateBook(
  uid: string,
  hash: string,
  patch: Partial<LocalBook> | ((b: LocalBook) => Partial<LocalBook>),
  opts: { sync?: boolean } = {}
): Promise<LocalBook | undefined> {
  const cur = await getBook(uid, hash);
  if (!cur) return undefined;
  const p = typeof patch === 'function' ? patch(cur) : patch;
  const sync = opts.sync !== false;
  const next: LocalBook = { ...cur, ...p, ...(sync ? { dirty: true, updatedAt: Date.now() } : {}) };
  await putBook(next);
  return next;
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

export async function deleteFile(uid: string, hash: string): Promise<void> {
  await tx('files', 'readwrite', (s) => s.delete(bookKey(uid, hash)));
}

/** Ask the browser to keep the library even when the device is low on space. */
export function requestPersistentStorage(): void {
  try {
    void navigator.storage?.persist?.();
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// Reader settings (device copy; synced as one tiny "prefs" row)
// ---------------------------------------------------------------------------
export type ReaderTheme = 'original' | 'quiet' | 'paper' | 'bold' | 'calm' | 'focus' | 'night';
export type ReaderFont = 'publisher' | 'newyork' | 'georgia' | 'palatino' | 'charter' | 'sans' | 'dyslexic';

export interface ReaderPrefs {
  theme: ReaderTheme;
  font: ReaderFont;
  fontSize: number; // percent, 70..220
  lineHeight: number; // 1.2..2.2
  margin: number; // 0..3
  justify: boolean;
  bold: boolean;
  scroll: boolean; // vertical scrolling instead of pages
  animated: boolean; // slide page-turn animation
  twoPages: boolean; // two pages side by side on wide screens
  autoNight: boolean; // follow the app's dark mode
  updatedAt: number;
}

export const DEFAULT_PREFS: ReaderPrefs = {
  theme: 'original',
  font: 'publisher',
  fontSize: 100,
  lineHeight: 1.5,
  margin: 1,
  justify: true,
  bold: false,
  scroll: false,
  animated: true,
  twoPages: true,
  autoNight: true,
  updatedAt: 0,
};

const PREFS_KEY = 'p2p_books_prefs_v1';

export function loadPrefs(): ReaderPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) return { ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<ReaderPrefs>) };
  } catch {
    // ignore
  }
  return { ...DEFAULT_PREFS };
}

export function savePrefs(prefs: ReaderPrefs, opts: { dirty?: boolean } = {}): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    if (opts.dirty !== false) localStorage.setItem(`${PREFS_KEY}_dirty`, '1');
  } catch {
    // ignore
  }
}

export function prefsDirty(): boolean {
  try {
    return localStorage.getItem(`${PREFS_KEY}_dirty`) === '1';
  } catch {
    return false;
  }
}

export function clearPrefsDirty(): void {
  try {
    localStorage.removeItem(`${PREFS_KEY}_dirty`);
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// Reading time (device only) for the "Today" ring on the Home tab
// ---------------------------------------------------------------------------
const TIME_KEY = 'p2p_books_time_v1';
const dayKey = (d = new Date()) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

export function addReadingSeconds(sec: number): void {
  if (!(sec > 0)) return;
  try {
    const map = JSON.parse(localStorage.getItem(TIME_KEY) || '{}') as Record<string, number>;
    const k = dayKey();
    map[k] = Math.min(86400, (map[k] || 0) + Math.round(sec));
    const keys = Object.keys(map);
    if (keys.length > 60) for (const old of keys.slice(0, keys.length - 60)) delete map[old];
    localStorage.setItem(TIME_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function readingSecondsToday(): number {
  try {
    const map = JSON.parse(localStorage.getItem(TIME_KEY) || '{}') as Record<string, number>;
    return map[dayKey()] || 0;
  } catch {
    return 0;
  }
}

export function readingStreakDays(): number {
  try {
    const map = JSON.parse(localStorage.getItem(TIME_KEY) || '{}') as Record<string, number>;
    let n = 0;
    const d = new Date();
    if (!map[dayKey(d)]) d.setDate(d.getDate() - 1);
    while (map[dayKey(d)] && n < 60) {
      n += 1;
      d.setDate(d.getDate() - 1);
    }
    return n;
  } catch {
    return 0;
  }
}
```


### New file: `src/lib/books/bookFormats.ts`

```ts
/**
 * P2P Books — file formats.
 *  - hashFile(): content fingerprint used as the book id on every device
 *  - detectFormat(): EPUB, MOBI/AZW3 (Kindle, DRM-free), FB2, CBZ comics, PDF, TXT
 *  - openBookObject(): returns a book object for the foliate-js renderer (the engine used by
 *    Readest and Foliate). TXT is converted to chapters here; PDF uses pdf.js (pdfBook.ts).
 *  - readBookInfo(): title, author and a small cover thumbnail for the library.
 */
import type { BookFormat } from './bookStore.ts';

export const SUPPORTED_EXT = ['epub', 'mobi', 'azw3', 'azw', 'prc', 'fb2', 'fbz', 'cbz', 'pdf', 'txt'];
export const MAX_BOOK_BYTES = 300 * 1024 * 1024;

const hex = (buf: ArrayBuffer) =>
  Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

/** FNV-1a 64-bit-ish fallback for non-secure contexts (plain http) where crypto.subtle is missing. */
function fallbackHash(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i += 1) {
    h1 = Math.imul(h1 ^ bytes[i], 16777619) >>> 0;
    h2 = Math.imul(h2 ^ bytes[(i * 7) % bytes.length], 2246822519) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).repeat(2);
}

/**
 * Fingerprint of the file content: SHA-256 over the size + 1 KB samples at 256 B, 1 KB, 4 KB, 16 KB …
 * (the KOReader "partial" sampling idea) + the last 4 KB. Fast even for a 300 MB PDF, and the same
 * file gives the same id on any phone, PC or browser — no matter what the file is called.
 */
export async function hashFile(file: Blob): Promise<string> {
  const size = file.size;
  const parts: ArrayBuffer[] = [];
  const head = new ArrayBuffer(8);
  new DataView(head).setFloat64(0, size);
  parts.push(head);
  for (let i = -1; i <= 10; i += 1) {
    const off = i < 0 ? 256 : 1024 * 4 ** i;
    if (off >= size) break;
    parts.push(await file.slice(off, off + 1024).arrayBuffer());
  }
  if (size > 4096) parts.push(await file.slice(size - 4096).arrayBuffer());
  const data = new Uint8Array(await new Blob(parts).arrayBuffer());
  try {
    if (globalThis.crypto?.subtle) return hex(await crypto.subtle.digest('SHA-256', data)).slice(0, 40);
  } catch {
    // fall through
  }
  return fallbackHash(data).slice(0, 32);
}

const extOf = (name: string) => (name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '').replace('fb2.zip', 'fbz');

export async function detectFormat(file: File): Promise<BookFormat | null> {
  const name = file.name.toLowerCase();
  const ext = name.endsWith('.fb2.zip') ? 'fbz' : extOf(name);
  const head = new Uint8Array(await file.slice(0, 80).arrayBuffer());
  const ascii = (a: number, b: number) => String.fromCharCode(...head.slice(a, b));
  const isZip = head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
  if (ascii(0, 4) === '%PDF') return 'pdf';
  if (isZip) {
    if (ext === 'cbz') return 'cbz';
    if (ext === 'fbz') return 'fb2';
    return 'epub';
  }
  if (ascii(60, 68) === 'BOOKMOBI' || ascii(60, 68) === 'TEXtREAd') return ext === 'azw3' ? 'azw3' : 'mobi';
  if (ext === 'fb2') return 'fb2';
  if (ext === 'txt' || file.type.startsWith('text/')) return 'txt';
  const sample = new TextDecoder().decode(await file.slice(0, 2048).arrayBuffer());
  if (/<FictionBook/i.test(sample)) return 'fb2';
  // Plain text without extension: mostly printable characters
  const printable = sample.replace(/[\x00-\x08\x0E-\x1F]/g, '');
  if (sample.length > 0 && printable.length / sample.length > 0.97) return 'txt';
  return null;
}

/** The renderer picks the parser from the file name, so give it the right extension. */
function namedFile(file: Blob, format: BookFormat, original?: string): File {
  const ext = format === 'azw3' ? 'azw3' : format === 'fb2' && original?.toLowerCase().endsWith('.fbz') ? 'fbz' : format;
  return new File([file], `book.${ext}`, { type: file.type || '' });
}

// ---------------------------------------------------------------------------
// TXT → chapters
// ---------------------------------------------------------------------------
const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function decodeText(buf: ArrayBuffer): string {
  const utf8 = new TextDecoder('utf-8').decode(buf);
  const bad = (utf8.match(/\uFFFD/g) || []).length;
  if (bad > 20 && bad / Math.max(1, utf8.length) > 0.001) {
    try {
      return new TextDecoder('windows-1252').decode(buf);
    } catch {
      return utf8;
    }
  }
  return utf8.replace(/^\uFEFF/, '');
}

const CHAPTER_RE =
  /^\s{0,4}((chapter|part|book|prologue|epilogue|section)\b[^\n]{0,70}|(باب|حصہ|فصل)\s*[^\n]{0,60}|第[0-9零一二三四五六七八九十百千]+[章回节卷][^\n]{0,40}|[IVXLC]{1,7}\.?\s*$)\s*$/gim;

async function makeTxtBook(file: Blob, title: string) {
  const text = decodeText(await file.arrayBuffer());
  const starts: { at: number; label: string }[] = [];
  CHAPTER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CHAPTER_RE.exec(text)) && starts.length < 2000) {
    starts.push({ at: m.index, label: m[0].trim().slice(0, 80) });
  }
  const chunks: { label: string; body: string }[] = [];
  if (starts.length >= 2) {
    if (starts[0].at > 200) chunks.push({ label: title, body: text.slice(0, starts[0].at) });
    starts.forEach((s, i) => chunks.push({ label: s.label, body: text.slice(s.at, starts[i + 1]?.at ?? text.length) }));
  } else {
    // No headings: split every ~40k characters at a paragraph break.
    let pos = 0;
    let n = 1;
    while (pos < text.length) {
      let end = Math.min(text.length, pos + 40000);
      if (end < text.length) {
        const brk = text.indexOf('\n\n', end);
        end = brk > 0 && brk - end < 8000 ? brk : end;
      }
      chunks.push({ label: `Part ${n}`, body: text.slice(pos, end) });
      pos = end;
      n += 1;
    }
  }
  if (!chunks.length) chunks.push({ label: title, body: text });
  const htmlOf = (c: { label: string; body: string }, i: number) => {
    const paras = c.body
      .split(/\n\s*\n|\r\n\s*\r\n/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p, j) =>
        j === 0 && starts.length >= 2 && i > 0
          ? `<h2>${escapeHtml(p.split('\n')[0])}</h2>${p.includes('\n') ? `<p>${escapeHtml(p.split('\n').slice(1).join(' '))}</p>` : ''}`
          : `<p>${escapeHtml(p).replace(/\n/g, '<br/>')}</p>`
      )
      .join('\n');
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(c.label)}</title></head><body>${paras}</body></html>`;
  };
  const urls = new Map<number, string>();
  const sections = chunks.map((c, i) => {
    const html = htmlOf(c, i);
    return {
      id: i,
      size: html.length,
      linear: 'yes',
      load: () => {
        let u = urls.get(i);
        if (!u) {
          u = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
          urls.set(i, u);
        }
        return u;
      },
      unload: () => {
        const u = urls.get(i);
        if (u) URL.revokeObjectURL(u);
        urls.delete(i);
      },
      createDocument: () => new DOMParser().parseFromString(html, 'text/html'),
    };
  });
  return {
    sections,
    dir: 'ltr',
    toc: chunks.map((c, i) => ({ label: c.label, href: `#${i}` })),
    metadata: { title },
    rendition: {},
    resolveHref: (href: string) => {
      const index = Number(String(href).replace(/^#/, '')) || 0;
      return { index, anchor: (doc: Document) => doc.body };
    },
    splitTOCHref: (href: string) => [Number(String(href).replace(/^#/, '')) || 0, null],
    getTOCFragment: (doc: Document) => doc.body,
    isExternal: (href: string) => /^(https?:|mailto:)/i.test(href),
  };
}

// ---------------------------------------------------------------------------
// Open + info
// ---------------------------------------------------------------------------
export function stripExt(name: string): string {
  return name.replace(/\.(fb2\.zip|[a-z0-9]{2,5})$/i, '').replace(/[_]+/g, ' ').trim() || 'Untitled';
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function openBookObject(file: Blob, format: BookFormat, fileName = 'book'): Promise<any> {
  if (format === 'txt') return makeTxtBook(file, stripExt(fileName));
  if (format === 'pdf') {
    const { makePdfBook } = await import('./pdfBook.ts');
    return makePdfBook(file);
  }
  const { makeBook } = await import('foliate-js/view.js');
  const book = await makeBook(namedFile(file, format, fileName));
  return sanitizeSections(book);
}

// ---------------------------------------------------------------------------
// Book pages are same-origin blob: iframes. A book must never run code inside P2P, so every
// chapter is cleaned before it is shown: <script>, on* handlers, javascript: links and nested
// frames/objects are removed. Pure HTML + CSS + images keep working exactly as before.
// ---------------------------------------------------------------------------
const HTML_TYPES = /^(application\/xhtml\+xml|text\/html|image\/svg\+xml)/i;

function cleanMarkup(text: string, type: string): string {
  const mime = (type.split(';')[0] || 'text/html') as DOMParserSupportedType;
  let doc = new DOMParser().parseFromString(text, mime);
  if (doc.querySelector('parsererror')) doc = new DOMParser().parseFromString(text, 'text/html');
  // Elements are neutralised in place (never removed) so CFI positions stay identical to the
  // original chapter — search results, highlights and synced positions keep pointing right.
  doc.querySelectorAll('script').forEach((el) => {
    el.setAttribute('type', 'application/x-p2p-blocked');
    el.removeAttribute('src');
    el.textContent = '';
  });
  doc.querySelectorAll('iframe, frame, frameset, object, embed, applet, base, meta[http-equiv]').forEach((el) => {
    const span = doc.createElementNS(el.namespaceURI || 'http://www.w3.org/1999/xhtml', 'span');
    el.replaceWith(span);
  });
  doc.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) el.removeAttribute(attr.name);
      else if (/(^|:)(href|src|action|formaction|xlink:href)$/.test(name) && /^\s*(javascript|vbscript):/i.test(attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
  });
  doc.querySelectorAll('form, input, button, textarea, select').forEach((el) => el.setAttribute('disabled', ''));
  if (doc.documentElement && mime === 'text/html' && doc.doctype) {
    return `<!DOCTYPE html>${doc.documentElement.outerHTML}`;
  }
  return new XMLSerializer().serializeToString(doc);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sanitizeSections(book: any): any {
  if (!book || !Array.isArray(book.sections)) return book;
  for (const section of book.sections) {
    if (typeof section?.load !== 'function') continue;
    const origLoad = section.load.bind(section);
    const origUnload = typeof section.unload === 'function' ? section.unload.bind(section) : null;
    let cached: Promise<unknown> | null = null;
    let cleanUrl: string | null = null;
    section.load = () => {
      if (cached) return cached;
      cached = (async () => {
        const src = await origLoad();
        if (typeof src !== 'string' || !src.startsWith('blob:')) return src;
        try {
          const blob = await (await fetch(src)).blob();
          if (!HTML_TYPES.test(blob.type)) return src;
          const cleaned = cleanMarkup(await blob.text(), blob.type);
          cleanUrl = URL.createObjectURL(new Blob([cleaned], { type: blob.type }));
          return cleanUrl;
        } catch {
          return src;
        }
      })();
      return cached;
    };
    section.unload = () => {
      if (cleanUrl) URL.revokeObjectURL(cleanUrl);
      cleanUrl = null;
      cached = null;
      return origUnload?.();
    };
  }
  return book;
}

const langText = (x: unknown): string => {
  if (!x) return '';
  if (typeof x === 'string') return x;
  if (Array.isArray(x)) return x.map(langText).filter(Boolean).join(', ');
  if (typeof x === 'object') {
    const o = x as Record<string, unknown>;
    if ('name' in o) return langText(o.name);
    const first = Object.values(o)[0];
    return typeof first === 'string' ? first : '';
  }
  return '';
};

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
  }
}

export async function readBookInfo(
  file: Blob,
  format: BookFormat,
  fileName: string
): Promise<{ title: string; author: string; cover: Blob | null }> {
  const fallback = stripExt(fileName);
  try {
    const book = await openBookObject(file, format, fileName);
    const title = langText(book?.metadata?.title).trim() || fallback;
    const author = langText(book?.metadata?.author).trim();
    let cover: Blob | null = null;
    try {
      cover = await shrinkCover(await book?.getCover?.());
    } catch {
      cover = null;
    }
    try {
      book?.destroy?.();
    } catch {
      // ignore
    }
    return { title: title.slice(0, 200), author: author.slice(0, 160), cover };
  } catch {
    return { title: fallback, author: '', cover: null };
  }
}
```


### New file: `src/lib/books/pdfBook.ts`

```ts
/**
 * P2P Books — PDF support for the foliate-js fixed-layout renderer, using pdf.js.
 * Adapted from foliate-js/pdf.js (MIT, John Factotum). Pages are rendered on demand at the
 * current zoom (canvas + selectable text layer), straight from the file on the device.
 */
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

// Minimal text-layer CSS (from pdf.js web/pdf_viewer.css) so text can be selected & highlighted.
const TEXT_LAYER_CSS = `
.textLayer{position:absolute;text-align:initial;inset:0;overflow:clip;opacity:1;line-height:1;
  -webkit-text-size-adjust:none;text-size-adjust:none;forced-color-adjust:none;transform-origin:0 0;z-index:0;
  --min-font-size:1;--text-scale-factor:calc(var(--total-scale-factor) * var(--min-font-size));
  --min-font-size-inv:calc(1 / var(--min-font-size));}
.textLayer :is(span,br){color:transparent;position:absolute;white-space:pre;cursor:text;transform-origin:0% 0%;
  -webkit-user-select:text;user-select:text;}
.textLayer > :not(.markedContent), .textLayer .markedContent span:not(.markedContent){z-index:1;--font-height:0;
  font-size:calc(var(--text-scale-factor) * var(--font-height));--scale-x:1;--rotate:0deg;
  transform:rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv));}
.textLayer .markedContent{display:contents;}
.textLayer ::selection{background:rgba(0,122,255,.28);color:transparent;}
.textLayer .endOfContent{display:block;position:absolute;inset:100% 0 0;z-index:0;cursor:default;user-select:none;}
.textLayer.selecting .endOfContent{top:0;}
`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PdfPage = any;

async function render(page: PdfPage, doc: Document, zoom: number) {
  const dpr = window.devicePixelRatio || 1;
  const scale = zoom * dpr;
  doc.documentElement.style.transform = `scale(${1 / dpr})`;
  doc.documentElement.style.transformOrigin = 'top left';
  doc.documentElement.style.setProperty('--scale-factor', String(scale));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.height = viewport.height;
  canvas.width = viewport.width;
  await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise;
  doc.querySelector('#canvas')?.replaceChildren(doc.adoptNode(canvas));
  const container = doc.querySelector('.textLayer') as HTMLElement | null;
  if (!container) return;
  container.replaceChildren();
  const textLayer = new pdfjsLib.TextLayer({
    textContentSource: page.streamTextContent(),
    container,
    viewport,
  });
  await textLayer.render();
  const end = doc.createElement('div');
  end.className = 'endOfContent';
  container.append(end);
  container.onpointerdown = () => container.classList.add('selecting');
  container.onpointerup = () => container.classList.remove('selecting');
}

async function renderPage(page: PdfPage, asImage: true): Promise<Blob | null>;
async function renderPage(page: PdfPage, asImage?: false): Promise<{ src: string; onZoom: (o: { doc: Document; scale: number }) => Promise<void> }>;
async function renderPage(page: PdfPage, asImage = false) {
  const viewport = page.getViewport({ scale: 1 });
  if (asImage) {
    const canvas = document.createElement('canvas');
    const s = Math.min(1.5, 480 / viewport.width);
    const vp = page.getViewport({ scale: s });
    canvas.height = vp.height;
    canvas.width = vp.width;
    await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  }
  const src = URL.createObjectURL(
    new Blob(
      [
        `<!DOCTYPE html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=${viewport.width}, height=${viewport.height}">
<style>html,body{margin:0;padding:0;background:#fff}
:root{--user-unit:1;--total-scale-factor:calc(var(--scale-factor) * var(--user-unit));--scale-round-x:1px;--scale-round-y:1px}
${TEXT_LAYER_CSS}</style>
<div id="canvas"></div><div class="textLayer"></div>`,
      ],
      { type: 'text/html' }
    )
  );
  const onZoom = ({ doc, scale }: { doc: Document; scale: number }) => render(page, doc, scale);
  return { src, onZoom };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const makeTOCItem = (item: any): any => ({
  label: item.title,
  href: JSON.stringify(item.dest),
  subitems: item.items?.length ? item.items.map(makeTOCItem) : null,
});

export async function makePdfBook(file: Blob) {
  const transport = new pdfjsLib.PDFDataRangeTransport(file.size, new Uint8Array(0));
  transport.requestDataRange = (begin: number, end: number) => {
    void file
      .slice(begin, end)
      .arrayBuffer()
      .then((chunk) => transport.onDataRange(begin, new Uint8Array(chunk)));
  };
  const task = pdfjsLib.getDocument({ range: transport, useSystemFonts: true });
  const pdf = await task.promise;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const book: any = { rendition: { layout: 'pre-paginated' }, dir: 'ltr' };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const meta: any = (await pdf.getMetadata().catch(() => null)) || {};
  const info = meta.info || {};
  const md = meta.metadata;
  book.metadata = {
    title: md?.get?.('dc:title') ?? info.Title,
    author: md?.get?.('dc:creator') ?? info.Author,
    language: md?.get?.('dc:language'),
  };
  const outline = await pdf.getOutline().catch(() => null);
  book.toc = outline?.map(makeTOCItem) ?? [];
  const cache = new Map<number, unknown>();
  book.sections = Array.from({ length: pdf.numPages }).map((_, i) => ({
    id: i,
    size: 1000,
    load: async () => {
      const cached = cache.get(i);
      if (cached) return cached;
      const res = await renderPage(await pdf.getPage(i + 1));
      cache.set(i, res);
      return res;
    },
  }));
  book.isExternal = (uri: string) => /^\w+:/i.test(uri);
  const destIndex = async (href: string) => {
    const parsed = JSON.parse(href);
    const dest = typeof parsed === 'string' ? await pdf.getDestination(parsed) : parsed;
    return pdf.getPageIndex(dest[0]);
  };
  book.resolveHref = async (href: string) => ({ index: await destIndex(href) });
  book.splitTOCHref = async (href: string) => [await destIndex(href), null];
  book.getTOCFragment = (doc: Document) => doc.documentElement;
  book.getCover = async () => renderPage(await pdf.getPage(1), true);
  book.destroy = () => void task.destroy();
  return book;
}
```


### New file: `src/lib/books/bookSync.ts`

```ts
/**
 * P2P Books — library actions + tiny metadata sync with the server.
 * Only book name/author/format/size, last position, status, highlights, bookmarks and the reader
 * settings are sent (about 1–2 KB per book). Never the book file.
 */
import { apiRequest } from '../api.ts';
import { isReadingPaused } from './readingMode.ts';
import {
  type BookBookmark,
  type BookFormat,
  type BookHighlight,
  type LocalBook,
  type ReaderPrefs,
  bookKey,
  clearPrefsDirty,
  getBook,
  listAllBookRecords,
  loadPrefs,
  prefsDirty,
  putBook,
  putFile,
  requestPersistentStorage,
  savePrefs,
} from './bookStore.ts';
import { MAX_BOOK_BYTES, detectFormat, hashFile, readBookInfo } from './bookFormats.ts';

interface ServerBook {
  hash: string;
  title: string;
  author: string;
  format: string;
  sizeBytes: number;
  progress: number;
  location: string | null;
  chapter: string;
  status: 'new' | 'reading' | 'finished';
  highlights: BookHighlight[];
  bookmarks: BookBookmark[];
  addedAt: number;
  openedAt: number;
  updatedAt: number;
  deletedAt: number | null;
}
interface SyncResponse {
  books: ServerBook[];
  prefs: { settings: Partial<ReaderPrefs>; updatedAt: number } | null;
}

export const LIBRARY_CHANGED = 'p2p:books-library-changed';
const notifyChanged = () => window.dispatchEvent(new Event(LIBRARY_CHANGED));

function mergeById<T extends { id: string; u: number; d?: 1 }>(a: T[], b: T[]): T[] {
  const map = new Map<string, T>();
  for (const x of [...a, ...b]) {
    const prev = map.get(x.id);
    if (!prev || x.u > prev.u || (x.u === prev.u && x.d && !prev.d)) map.set(x.id, x);
  }
  return Array.from(map.values()).sort((p, q) => p.u - q.u);
}

function toServer(b: LocalBook): ServerBook {
  return {
    hash: b.hash,
    title: b.title,
    author: b.author,
    format: b.format,
    sizeBytes: b.sizeBytes,
    progress: b.progress,
    location: b.location,
    chapter: b.chapter,
    status: b.status,
    highlights: b.highlights,
    bookmarks: b.bookmarks,
    addedAt: b.addedAt,
    openedAt: b.openedAt,
    updatedAt: b.updatedAt,
    deletedAt: b.deletedAt,
  };
}

/** Merge a server row into the device record (newest position wins; notes are unioned). */
function mergeIntoLocal(uid: string, local: LocalBook | undefined, s: ServerBook): LocalBook {
  const base: LocalBook = local ?? {
    key: bookKey(uid, s.hash),
    uid,
    hash: s.hash,
    title: s.title,
    author: s.author,
    format: (s.format as BookFormat) || '',
    fileName: '',
    sizeBytes: s.sizeBytes,
    cover: null,
    hasFile: false,
    progress: 0,
    location: null,
    chapter: '',
    status: 'new',
    highlights: [],
    bookmarks: [],
    addedAt: s.addedAt || Date.now(),
    openedAt: 0,
    updatedAt: 0,
    deletedAt: null,
    dirty: false,
  };
  const serverNewer = s.updatedAt > base.updatedAt;
  const highlights = mergeById(base.highlights, s.highlights || []);
  const bookmarks = mergeById(base.bookmarks, s.bookmarks || []);
  // The server lacks something this device has → push it back.
  const serverMissing =
    highlights.length > (s.highlights || []).length || bookmarks.length > (s.bookmarks || []).length;
  return {
    ...base,
    ...(serverNewer
      ? {
          title: base.hasFile && base.title ? base.title : s.title || base.title,
          author: base.author || s.author,
          progress: s.progress,
          location: s.location,
          chapter: s.chapter,
          status: s.status,
          openedAt: Math.max(base.openedAt, s.openedAt),
          updatedAt: s.updatedAt,
          deletedAt: s.deletedAt,
        }
      : {}),
    highlights,
    bookmarks,
    dirty: base.dirty || base.updatedAt > s.updatedAt || serverMissing,
  };
}

let syncing: Promise<void> | null = null;

/** Pull from the server, merge, then push whatever this device changed. Never runs while reading. */
export function syncLibrary(uid: string): Promise<void> {
  if (isReadingPaused() || !navigator.onLine) return Promise.resolve();
  if (syncing) return syncing;
  syncing = (async () => {
    try {
      const res = await apiRequest<SyncResponse>('/books/sync');
      const localAll = await listAllBookRecords(uid);
      const byHash = new Map(localAll.map((b) => [b.hash, b]));
      for (const s of res.books || []) {
        const merged = mergeIntoLocal(uid, byHash.get(s.hash), s);
        byHash.set(s.hash, merged);
        await putBook(merged);
      }
      // Reader settings
      const localPrefs = loadPrefs();
      if (res.prefs && res.prefs.updatedAt > localPrefs.updatedAt) {
        savePrefs({ ...localPrefs, ...res.prefs.settings, updatedAt: res.prefs.updatedAt } as ReaderPrefs, { dirty: false });
        clearPrefsDirty();
        window.dispatchEvent(new Event('p2p:books-prefs-changed'));
      }
      notifyChanged();
      await pushDirty(uid, Array.from(byHash.values()));
    } catch {
      // offline / server busy — try again next time
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

export async function pushDirty(uid: string, records?: LocalBook[]): Promise<void> {
  if (isReadingPaused() || !navigator.onLine) return;
  const all = records ?? (await listAllBookRecords(uid));
  const dirty = all.filter((b) => b.dirty);
  const prefs = loadPrefs();
  const sendPrefs = prefsDirty();
  if (!dirty.length && !sendPrefs) return;
  for (let i = 0; i < Math.max(1, dirty.length); i += 100) {
    const batch = dirty.slice(i, i + 100);
    const { updatedAt, ...settings } = prefs;
    const res = await apiRequest<SyncResponse>('/books/sync', {
      method: 'PUT',
      body: JSON.stringify({
        books: batch.map(toServer),
        ...(sendPrefs && i === 0 ? { prefs: { settings, updatedAt: updatedAt || Date.now() } } : {}),
      }),
    });
    for (const s of res.books || []) {
      const cur = await getBook(uid, s.hash);
      if (!cur) continue;
      // Keep local edits made while the request was in flight.
      const stillDirty = cur.updatedAt > s.updatedAt;
      await putBook({
        ...cur,
        highlights: mergeById(cur.highlights, s.highlights || []),
        bookmarks: mergeById(cur.bookmarks, s.bookmarks || []),
        dirty: stillDirty,
      });
    }
    if (sendPrefs && i === 0) clearPrefsDirty();
  }
}

export class BookImportError extends Error {}

/**
 * Add a file from the user's device to the library (or re-attach the file of a book that was
 * read on another device: same content → same id → resumes at the saved position).
 */
export async function importBookFile(
  uid: string,
  file: File,
  source: 'translate' | 'import' = 'import'
): Promise<LocalBook> {
  if (file.size > MAX_BOOK_BYTES) throw new BookImportError('This file is larger than 300 MB.');
  if (!file.size) throw new BookImportError('This file is empty.');
  const format = await detectFormat(file);
  if (!format) throw new BookImportError('Unsupported file. Use EPUB, PDF, MOBI, AZW3, FB2, CBZ or TXT.');
  const hash = await hashFile(file);
  const existing = await getBook(uid, hash);
  requestPersistentStorage();
  await putFile(uid, hash, file, file.name || `book.${format}`);
  const needInfo = !existing || !existing.cover || !existing.hasFile;
  const info = needInfo ? await readBookInfo(file, format, file.name || 'book') : null;
  const now = Date.now();
  const rec: LocalBook = existing
    ? {
        ...existing,
        title: info?.title || existing.title,
        author: info?.author || existing.author,
        cover: existing.cover || info?.cover || null,
        format,
        fileName: file.name,
        sizeBytes: file.size,
        hasFile: true,
        deletedAt: null,
        dirty: existing.deletedAt ? true : existing.dirty,
        updatedAt: existing.deletedAt ? now : existing.updatedAt,
        source: existing.source || source,
      }
    : {
        key: bookKey(uid, hash),
        uid,
        hash,
        title: info?.title || file.name,
        author: info?.author || '',
        format,
        fileName: file.name,
        sizeBytes: file.size,
        cover: info?.cover || null,
        hasFile: true,
        progress: 0,
        location: null,
        chapter: '',
        status: 'new',
        highlights: [],
        bookmarks: [],
        addedAt: now,
        openedAt: 0,
        updatedAt: now,
        deletedAt: null,
        dirty: true,
        source,
      };
  await putBook(rec);
  notifyChanged();
  void pushDirty(uid).catch(() => undefined);
  return rec;
}

// ---------------------------------------------------------------------------
// "Open in P2P Books" (e.g. from AI Translate Studio)
// ---------------------------------------------------------------------------
export const OPEN_BOOKS_EVENT = 'p2p:books-open';
let pendingImport: { file: File; source: 'translate' | 'import' } | null = null;

export function requestOpenInBooks(file?: File, source: 'translate' | 'import' = 'translate'): void {
  if (file) pendingImport = { file, source };
  window.dispatchEvent(new Event(OPEN_BOOKS_EVENT));
}

export function takePendingImport(): { file: File; source: 'translate' | 'import' } | null {
  const p = pendingImport;
  pendingImport = null;
  return p;
}
```


### New file: `src/components/books/books.css`

```css
/* ========================================================================== */
/* P2P Books — "liquid water glass" look (Apple Books inspired)               */
/* All classes are prefixed `pb-` and only used inside the Books screens.     */
/* ========================================================================== */
/* Inside @layer components so Tailwind utility classes on the same element (absolute, h-11, …) win. */
@layer components {

.pb-root {
  --pb-fg: #0b1220;
  --pb-fg-2: rgba(15, 23, 42, 0.62);
  --pb-accent: #0a84ff;
  --pb-green: #21c063;
  --pb-glass-bg: linear-gradient(145deg, rgba(255, 255, 255, 0.58), rgba(255, 255, 255, 0.22));
  --pb-glass-border: rgba(255, 255, 255, 0.6);
  --pb-glass-shadow: 0 10px 34px -12px rgba(15, 40, 70, 0.35);
  --pb-glass-inner: inset 0 1px 0 rgba(255, 255, 255, 0.85), inset 0 -1px 0 rgba(255, 255, 255, 0.18);
  --pb-sheet-bg: rgba(250, 252, 255, 0.78);
  position: fixed;
  inset: 0;
  z-index: 300;
  color: var(--pb-fg);
  overflow: hidden;
  -webkit-tap-highlight-color: transparent;
  font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
  overscroll-behavior: contain;
}
.dark .pb-root,
.pb-root.pb-dark {
  --pb-fg: #f5f7fb;
  --pb-fg-2: rgba(226, 232, 240, 0.62);
  --pb-glass-bg: linear-gradient(145deg, rgba(255, 255, 255, 0.16), rgba(255, 255, 255, 0.05));
  --pb-glass-border: rgba(255, 255, 255, 0.16);
  --pb-glass-shadow: 0 14px 40px -12px rgba(0, 0, 0, 0.7);
  --pb-glass-inner: inset 0 1px 0 rgba(255, 255, 255, 0.22), inset 0 -1px 0 rgba(255, 255, 255, 0.04);
  --pb-sheet-bg: rgba(22, 26, 34, 0.74);
}

/* ---- liquid water background ---- */
.pb-water {
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, #eaf6ff 0%, #f4f9fb 46%, #eef3f8 100%);
  overflow: hidden;
}
.dark .pb-water {
  background: linear-gradient(180deg, #06121c 0%, #081019 50%, #05090f 100%);
}
.pb-water i {
  position: absolute;
  border-radius: 9999px;
  will-change: transform;
  pointer-events: none;
}
.pb-water i:nth-child(1) {
  width: 80vmax; height: 80vmax; left: -30vmax; top: -40vmax;
  background: radial-gradient(circle, rgba(64, 170, 255, 0.34), rgba(64, 170, 255, 0) 62%);
  animation: pb-drift-a 26s ease-in-out infinite alternate;
}
.pb-water i:nth-child(2) {
  width: 70vmax; height: 70vmax; right: -30vmax; top: 10vh;
  background: radial-gradient(circle, rgba(33, 192, 99, 0.24), rgba(33, 192, 99, 0) 62%);
  animation: pb-drift-b 32s ease-in-out infinite alternate;
}
.pb-water i:nth-child(3) {
  width: 64vmax; height: 64vmax; left: 0; bottom: -40vmax;
  background: radial-gradient(circle, rgba(140, 120, 255, 0.2), rgba(140, 120, 255, 0) 62%);
  animation: pb-drift-c 38s ease-in-out infinite alternate;
}
.dark .pb-water i:nth-child(1) { background: radial-gradient(circle, rgba(10, 132, 255, 0.32), rgba(10, 132, 255, 0) 62%); }
.dark .pb-water i:nth-child(2) { background: radial-gradient(circle, rgba(0, 168, 132, 0.3), rgba(0, 168, 132, 0) 62%); }
.dark .pb-water i:nth-child(3) { background: radial-gradient(circle, rgba(94, 92, 230, 0.26), rgba(94, 92, 230, 0) 62%); }
@keyframes pb-drift-a { to { transform: translate3d(12vmax, 8vmax, 0) scale(1.08); } }
@keyframes pb-drift-b { to { transform: translate3d(-10vmax, 12vmax, 0) scale(0.94); } }
@keyframes pb-drift-c { to { transform: translate3d(8vmax, -10vmax, 0) scale(1.1); } }

/* ---- glass material ---- */
.pb-glass {
  position: relative;
  isolation: isolate;
  background: var(--pb-glass-bg);
  -webkit-backdrop-filter: blur(22px) saturate(185%);
  backdrop-filter: blur(22px) saturate(185%);
  border: 1px solid var(--pb-glass-border);
  box-shadow: var(--pb-glass-inner), var(--pb-glass-shadow);
}
/* specular rim, brighter at the top-left like real curved glass */
.pb-glass::before {
  content: '';
  position: absolute;
  inset: -1px;
  border-radius: inherit;
  padding: 1px;
  background: linear-gradient(135deg, rgba(255, 255, 255, 0.95), rgba(255, 255, 255, 0.1) 38%,
      rgba(255, 255, 255, 0) 62%, rgba(255, 255, 255, 0.45));
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
  pointer-events: none;
  z-index: 1;
  opacity: 0.85;
}
.dark .pb-glass::before,
.pb-dark .pb-glass::before { opacity: 0.4; }
.pb-glass-strong { background: var(--pb-sheet-bg); }

/* Liquid Glass turned off / weak devices: solid, fast surfaces */
.pb-root.pb-solid .pb-glass {
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
  background: rgba(255, 255, 255, 0.96);
}
.dark .pb-root.pb-solid .pb-glass,
.pb-root.pb-solid.pb-dark .pb-glass { background: rgba(30, 32, 38, 0.97); }
.pb-root.pb-solid .pb-water i { animation: none; }
@media (prefers-reduced-transparency: reduce) {
  .pb-glass { -webkit-backdrop-filter: none; backdrop-filter: none; background: var(--pb-sheet-bg); }
}

/* ---- springy press, like a drop of water ---- */
.pb-press {
  transition: transform 0.38s cubic-bezier(0.3, 1.6, 0.5, 1), background-color 0.2s, opacity 0.2s;
  -webkit-user-select: none;
  user-select: none;
  touch-action: manipulation;
}
.pb-press:active { transform: scale(0.93); }
.pb-press:focus-visible { outline: 2px solid var(--pb-accent); outline-offset: 2px; }

.pb-icon-btn {
  width: 44px;
  height: 44px;
  border-radius: 9999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--pb-fg);
  flex: none;
}
.pb-pill { border-radius: 9999px; }

/* ---- tab bar ---- */
.pb-tabbar {
  display: flex;
  gap: 2px;
  padding: 4px;
  border-radius: 9999px;
}
.pb-tab {
  position: relative;
  min-width: 84px;
  height: 52px;
  padding: 0 14px;
  border-radius: 9999px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--pb-fg-2);
}
.pb-tab.is-on { color: var(--pb-accent); }
.pb-tab-bubble {
  position: absolute;
  inset: 0;
  border-radius: 9999px;
  background: rgba(118, 118, 128, 0.16);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.6);
  z-index: -1;
}
.dark .pb-tab-bubble { background: rgba(255, 255, 255, 0.12); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.15); }

/* ---- covers ---- */
.pb-cover {
  position: relative;
  aspect-ratio: 2 / 3;
  border-radius: 6px;
  overflow: hidden;
  background: #d9dee6;
  box-shadow: 0 1px 1px rgba(0, 0, 0, 0.08), 0 10px 24px -10px rgba(0, 0, 0, 0.45);
}
.pb-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
/* page edge + spine light, makes a flat image read as a book */
.pb-cover::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, rgba(0, 0, 0, 0.22) 0, rgba(255, 255, 255, 0.18) 1.6%, rgba(0, 0, 0, 0.06) 3.4%,
      rgba(255, 255, 255, 0) 7%), linear-gradient(180deg, rgba(255, 255, 255, 0.12), rgba(255, 255, 255, 0) 30%);
  pointer-events: none;
}
.pb-cover.is-missing img,
.pb-cover.is-missing .pb-gen-cover { filter: grayscale(0.6) opacity(0.55); }
.pb-gen-cover {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 12% 10%;
  color: #fff;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
}
.pb-gen-cover b {
  font-family: ui-serif, 'Iowan Old Style', Georgia, serif;
  font-size: clamp(12px, 1.9vw + 6px, 20px);
  line-height: 1.15;
  font-weight: 700;
  display: -webkit-box;
  -webkit-line-clamp: 5;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}
.pb-gen-cover small { font-size: 11px; opacity: 0.88; font-weight: 600; }

.pb-badge-new {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: #fff;
  background: var(--pb-accent);
  border-radius: 9999px;
  padding: 1px 7px;
}

.pb-scroll { overflow-y: auto; -webkit-overflow-scrolling: touch; scrollbar-width: none; }
.pb-scroll::-webkit-scrollbar { display: none; }
.pb-hscroll { overflow-x: auto; scrollbar-width: none; scroll-snap-type: x proximity; }
.pb-hscroll::-webkit-scrollbar { display: none; }
.pb-hscroll > * { scroll-snap-align: start; }

.pb-input {
  width: 100%;
  height: 40px;
  border-radius: 12px;
  padding: 0 12px 0 36px;
  font-size: 15px;
  color: var(--pb-fg);
  background: rgba(118, 118, 128, 0.14);
  border: 0;
  outline: none;
}
.pb-input::placeholder { color: var(--pb-fg-2); }
.dark .pb-input, .pb-dark .pb-input { background: rgba(118, 118, 128, 0.26); }

.pb-chip {
  height: 32px;
  padding: 0 14px;
  border-radius: 9999px;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  color: var(--pb-fg);
  background: rgba(118, 118, 128, 0.14);
}
.pb-chip.is-on { background: var(--pb-fg); color: #fff; }
.dark .pb-chip.is-on, .pb-dark .pb-chip.is-on { color: #000; }

/* ---- reader ---- */
.pb-reader {
  position: absolute;
  inset: 0;
  overflow: hidden;
  transition: background-color 0.35s ease, color 0.35s ease;
}
.pb-reader foliate-view {
  position: absolute;
  inset: 0;
  display: block;
}
.pb-chrome {
  transition: opacity 0.28s ease, transform 0.42s cubic-bezier(0.25, 1.25, 0.4, 1);
  will-change: opacity, transform;
}
.pb-chrome.is-hidden { opacity: 0; pointer-events: none; }
.pb-chrome-top.is-hidden { transform: translateY(-14px) scale(0.96); }
.pb-chrome-bottom.is-hidden { transform: translateY(14px) scale(0.96); }

.pb-reader .pb-glass { color: var(--pb-fg); }

.pb-range {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 28px;
  background: transparent;
  touch-action: none;
}
.pb-range::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 9999px;
  background: linear-gradient(90deg, var(--pb-fg) var(--pb-fill, 0%), rgba(127, 127, 127, 0.3) var(--pb-fill, 0%));
}
.pb-range::-moz-range-track { height: 4px; border-radius: 9999px; background: rgba(127, 127, 127, 0.3); }
.pb-range::-moz-range-progress { height: 4px; border-radius: 9999px; background: var(--pb-fg); }
.pb-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 22px;
  height: 22px;
  margin-top: -9px;
  border-radius: 9999px;
  background: #fff;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3), inset 0 0 0 0.5px rgba(0, 0, 0, 0.08);
}
.pb-range::-moz-range-thumb {
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 9999px;
  background: #fff;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
}

.pb-sheet {
  border-radius: 28px;
  max-height: min(78vh, 720px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.pb-row {
  min-height: 48px;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 16px;
  font-size: 15px;
  width: 100%;
  text-align: left;
}
.pb-row + .pb-row { border-top: 0.5px solid rgba(127, 127, 127, 0.22); }
.pb-seg {
  display: flex;
  padding: 3px;
  border-radius: 12px;
  background: rgba(118, 118, 128, 0.16);
}
.pb-seg button {
  flex: 1;
  height: 32px;
  border-radius: 9px;
  font-size: 13px;
  font-weight: 600;
  color: var(--pb-fg);
}
.pb-seg button.is-on { background: rgba(255, 255, 255, 0.9); color: #000; box-shadow: 0 2px 6px rgba(0, 0, 0, 0.12); }
.dark .pb-seg button.is-on, .pb-dark .pb-seg button.is-on { background: rgba(99, 99, 102, 0.9); color: #fff; }

.pb-switch {
  width: 51px;
  height: 31px;
  border-radius: 9999px;
  background: rgba(120, 120, 128, 0.32);
  position: relative;
  flex: none;
  transition: background-color 0.25s;
}
.pb-switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 27px;
  height: 27px;
  border-radius: 9999px;
  background: #fff;
  box-shadow: 0 3px 8px rgba(0, 0, 0, 0.15), 0 1px 1px rgba(0, 0, 0, 0.16);
  transition: transform 0.35s cubic-bezier(0.3, 1.5, 0.5, 1);
}
.pb-switch.is-on { background: #34c759; }
.pb-switch.is-on::after { transform: translateX(20px); }

.pb-swatch {
  height: 74px;
  border-radius: 16px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  border: 2px solid transparent;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.15), inset 0 0 0 0.5px rgba(0, 0, 0, 0.12);
}
.pb-swatch.is-on { border-color: var(--pb-accent); }
.pb-swatch span { font-size: 22px; line-height: 1; }
.pb-swatch small { font-size: 11px; font-weight: 600; }

.pb-dot {
  width: 28px;
  height: 28px;
  border-radius: 9999px;
  box-shadow: inset 0 0 0 1.5px rgba(0, 0, 0, 0.12);
  flex: none;
}
.pb-dot.is-on { box-shadow: 0 0 0 2px #fff, 0 0 0 4px var(--pb-accent); }

.pb-search-hit mark {
  background: rgba(255, 214, 10, 0.55);
  color: inherit;
  border-radius: 3px;
  padding: 0 1px;
}

@keyframes pb-fade-in { from { opacity: 0; } to { opacity: 1; } }
.pb-fade-in { animation: pb-fade-in 0.35s ease both; }
@keyframes pb-spin { to { transform: rotate(360deg); } }
.pb-spin { animation: pb-spin 0.9s linear infinite; }

/* PDFs in dark themes: invert the page (images keep their hue) */
.pb-invert foliate-view::part(filter) { filter: invert(0.92) hue-rotate(180deg); }

} /* @layer components */
```


### New file: `src/components/books/readerThemes.ts`

```ts
import type { HighlightColor, ReaderFont, ReaderPrefs, ReaderTheme } from '../../lib/books/bookStore.ts';

interface ThemeColors {
  bg: string;
  fg: string;
}
interface ThemeDef extends ThemeColors {
  label: string;
  bold?: boolean;
  dark?: ThemeColors; // variant used when "Match dark mode" is on and the app is dark
}

/** Apple Books-like reading themes. */
export const THEMES: Record<ReaderTheme, ThemeDef> = {
  original: { label: 'Original', bg: '#ffffff', fg: '#121212', dark: { bg: '#000000', fg: '#e3e3e3' } },
  quiet: { label: 'Quiet', bg: '#4a4a4d', fg: '#dedede' },
  paper: { label: 'Paper', bg: '#eeede8', fg: '#1d1d1b', dark: { bg: '#1e1e1c', fg: '#d0d0ca' } },
  bold: { label: 'Bold', bg: '#ffffff', fg: '#000000', bold: true, dark: { bg: '#000000', fg: '#ffffff' } },
  calm: { label: 'Calm', bg: '#f1e4c8', fg: '#3a2e1d', dark: { bg: '#2a2217', fg: '#e8d8b6' } },
  focus: { label: 'Focus', bg: '#fbf6e8', fg: '#161512', dark: { bg: '#1b1913', fg: '#ece4d0' } },
  night: { label: 'Night', bg: '#000000', fg: '#d2d2d2' },
};

export const THEME_ORDER: ReaderTheme[] = ['original', 'quiet', 'paper', 'bold', 'calm', 'focus', 'night'];

export const FONTS: { id: ReaderFont; label: string; css: string }[] = [
  { id: 'publisher', label: 'Original', css: '' },
  { id: 'newyork', label: 'New York', css: 'ui-serif, "New York", "Iowan Old Style", Charter, Georgia, serif' },
  { id: 'georgia', label: 'Georgia', css: 'Georgia, "Times New Roman", serif' },
  { id: 'palatino', label: 'Palatino', css: '"Palatino Linotype", Palatino, "Book Antiqua", serif' },
  { id: 'charter', label: 'Charter', css: 'Charter, "Bitstream Charter", "Sitka Text", Cambria, serif' },
  { id: 'sans', label: 'San Francisco', css: 'ui-sans-serif, -apple-system, "SF Pro Text", "Segoe UI", Roboto, sans-serif' },
];

export const HIGHLIGHT_HEX: Record<HighlightColor, string> = {
  yellow: '#FFD60A',
  green: '#30D158',
  blue: '#64D2FF',
  pink: '#FF6482',
  purple: '#BF5AF2',
  underline: '#FF453A',
};
export const HIGHLIGHT_ORDER: HighlightColor[] = ['yellow', 'green', 'blue', 'pink', 'purple', 'underline'];

export function isAppDark(): boolean {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
}

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

export function resolveTheme(prefs: ReaderPrefs, appDark: boolean): ThemeColors & { dark: boolean; bold: boolean } {
  const t = THEMES[prefs.theme] || THEMES.original;
  const c = prefs.autoNight && appDark && t.dark ? t.dark : t;
  return { bg: c.bg, fg: c.fg, dark: luminance(c.bg) < 0.5, bold: Boolean(t.bold || prefs.bold) };
}

export const MARGINS = [
  { gap: '3%', inline: 980 },
  { gap: '6%', inline: 740 },
  { gap: '9%', inline: 640 },
  { gap: '12%', inline: 560 },
];

/** CSS injected into the book pages. */
export function bookCss(prefs: ReaderPrefs, theme: ReturnType<typeof resolveTheme>): string {
  const font = FONTS.find((f) => f.id === prefs.font)?.css || '';
  const override = prefs.theme !== 'original' || theme.dark;
  const px = (16 * prefs.fontSize) / 100;
  return `
@namespace epub "http://www.idpf.org/2007/ops";
html { color-scheme: ${theme.dark ? 'dark' : 'light'}; font-size: ${px.toFixed(2)}px !important; -webkit-text-size-adjust: none; text-size-adjust: none; }
html, body { background: transparent !important; color: ${theme.fg} !important; }
body { font-size: 1rem !important; ${font ? `font-family: ${font} !important;` : ''} }
${font ? 'body *:not(pre):not(code):not(kbd):not(samp):not(tt) { font-family: inherit !important; }' : ''}
p, li, blockquote, dd, td { line-height: ${prefs.lineHeight} !important; }
p, li, blockquote, dd {
  text-align: ${prefs.justify ? 'justify' : 'start'};
  -webkit-hyphens: ${prefs.justify ? 'auto' : 'manual'}; hyphens: ${prefs.justify ? 'auto' : 'manual'};
  hanging-punctuation: allow-end last; widows: 2; orphans: 2;
}
[align="left"] { text-align: left; } [align="right"] { text-align: right; }
[align="center"] { text-align: center; } [align="justify"] { text-align: justify; }
${override ? `body *:not(a):not(svg):not(svg *):not(img) { color: inherit !important; background-color: transparent !important; }` : ''}
a:link, a:visited { color: ${theme.dark ? '#6cb4ff' : '#0a64d6'} !important; text-decoration: none; }
${theme.bold ? 'body, body p, body li, body span, body div, body blockquote { font-weight: 600 !important; }' : ''}
img, svg, video { max-width: 100%; height: auto; }
${theme.dark ? 'img { filter: brightness(0.88) contrast(1.05); }' : ''}
pre { white-space: pre-wrap !important; }
::selection { background: ${theme.dark ? 'rgba(10,132,255,.45)' : 'rgba(10,132,255,.28)'}; }
aside[epub|type~="endnote"], aside[epub|type~="footnote"], aside[epub|type~="note"], aside[epub|type~="rearnote"] { display: none; }
`;
}
```


### New file: `src/components/books/BookReader.tsx`

```tsx
/**
 * P2P Books — the reader (Apple Books-style, liquid glass controls).
 *
 * Layout (like Books on iOS 27): close top-left, bookmark top-right, page pill bottom-centre,
 * "…" menu bottom-right (Contents, Search, Themes & Settings, Bookmarks & Highlights), a "Back to
 * page" button bottom-left after a jump. Tap the middle to show/hide the controls, tap the edges
 * or swipe to turn pages. Select text to highlight (6 colours) or add a note.
 *
 * While a book is open the app is fully offline (see lib/books/readingMode.ts).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  Bookmark,
  Check,
  ChevronLeft,
  Copy,
  List,
  Loader2,
  MoreHorizontal,
  Search,
  StickyNote,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import {
  type BookBookmark,
  type BookHighlight,
  type HighlightColor,
  type LocalBook,
  type ReaderPrefs,
  addReadingSeconds,
  getFile,
  loadPrefs,
  savePrefs,
  updateBook,
} from '../../lib/books/bookStore.ts';
import { openBookObject } from '../../lib/books/bookFormats.ts';
import { enterReadingMode, exitReadingMode } from '../../lib/books/readingMode.ts';
import { useBackHandler } from '../../hooks/useBackHandler.ts';
import {
  FONTS,
  HIGHLIGHT_HEX,
  HIGHLIGHT_ORDER,
  MARGINS,
  THEMES,
  THEME_ORDER,
  bookCss,
  isAppDark,
  resolveTheme,
} from './readerThemes.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

interface Props {
  uid: string;
  book: LocalBook;
  coverUrl: string | null;
  originRect: DOMRect | null;
  onClose: () => void;
  showToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

interface Loc {
  fraction: number;
  cfi: string | null;
  chapter: string;
  current: number;
  total: number;
  page: number;
  pages: number;
  minutesLeftInChapter: number | null;
  sectionIndex: number;
  /** page inside the current chapter (reflowable, paginated mode only) */
  chapterPage: number;
  chapterPages: number;
}

interface TocItem {
  label: string;
  href: string;
  subitems?: TocItem[] | null;
}

interface SelState {
  mode: 'new' | 'edit';
  x: number;
  y: number;
  bottom: number;
  text: string;
  cfi: string;
  id?: string;
}

const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const flatToc = (items: TocItem[] | undefined, depth = 0, out: { item: TocItem; depth: number }[] = []) => {
  for (const it of items || []) {
    out.push({ item: it, depth });
    if (it.subitems?.length) flatToc(it.subitems, depth + 1, out);
  }
  return out;
};

export default function BookReader({ uid, book, coverUrl, originRect, onClose, showToast }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<Any>(null);
  const bookObjRef = useRef<Any>(null);
  const overlayerRef = useRef<Any>(null);
  const docIndexRef = useRef(new WeakMap<Document, number>());
  const highlightsRef = useRef<BookHighlight[]>(book.highlights || []);
  const bookmarksRef = useRef<BookBookmark[]>(book.bookmarks || []);
  const locRef = useRef<Loc | null>(null);
  const rangeRef = useRef<Range | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const selRangeRef = useRef<{ doc: Document; range: Range } | null>(null);
  const annotationHitRef = useRef(0);
  const lastWheelRef = useRef(0);
  const readStartRef = useRef<number>(Date.now());
  const readSecondsRef = useRef(0);
  const closingRef = useRef(false);
  const searchTokenRef = useRef(0);
  const statusRef = useRef(book.status);

  const [prefs, setPrefs] = useState<ReaderPrefs>(() => loadPrefs());
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const [appDark, setAppDark] = useState(isAppDark());
  const theme = useMemo(() => resolveTheme(prefs, appDark), [prefs, appDark]);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errorMsg, setErrorMsg] = useState('');
  const [chrome, setChrome] = useState(true);
  const [loc, setLoc] = useState<Loc | null>(null);
  const [toc, setToc] = useState<TocItem[]>([]);
  const [fixed, setFixed] = useState(false);
  const [panel, setPanel] = useState<null | 'menu' | 'toc' | 'search' | 'settings'>(null);
  const [tocTab, setTocTab] = useState<'contents' | 'bookmarks' | 'highlights'>('contents');
  const [notesVersion, setNotesVersion] = useState(0);
  const [sel, setSel] = useState<SelState | null>(null);
  const [noteFor, setNoteFor] = useState<{ id: string; text: string } | null>(null);
  const [scrub, setScrub] = useState<number | null>(null);
  const [backTo, setBackTo] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<{ label: string; items: { cfi: string; pre: string; match: string; post: string }[] }[]>([]);
  const [coverAnim, setCoverAnim] = useState(Boolean(originRect && coverUrl));

  // ---------------------------------------------------------------------------
  // Saving (device only while reading; the server sees it after the book closes)
  // ---------------------------------------------------------------------------
  const persist = useCallback(async () => {
    const l = locRef.current;
    const patchNotes = { highlights: highlightsRef.current, bookmarks: bookmarksRef.current };
    await updateBook(uid, book.hash, (cur) => {
      if (!l) return patchNotes;
      let status = cur.status;
      if (l.fraction >= 0.995) status = 'finished';
      else if (status === 'new') status = 'reading';
      statusRef.current = status;
      return {
        ...patchNotes,
        progress: Math.max(0, Math.min(1, l.fraction)),
        location: l.cfi,
        chapter: l.chapter.slice(0, 160),
        status,
        openedAt: Date.now(),
      };
    }).catch(() => undefined);
  }, [book.hash, uid]);

  const schedulePersist = useCallback(() => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => void persist(), 700);
  }, [persist]);

  // ---------------------------------------------------------------------------
  // Prefs → renderer
  // ---------------------------------------------------------------------------
  const applyPrefs = useCallback(() => {
    const view = viewRef.current;
    const r = view?.renderer;
    if (!r) return;
    const p = prefsRef.current;
    const t = resolveTheme(p, isAppDark());
    if (!view.isFixedLayout) {
      const m = MARGINS[Math.max(0, Math.min(3, p.margin))] || MARGINS[1];
      r.setAttribute('flow', p.scroll ? 'scrolled' : 'paginated');
      if (p.animated) r.setAttribute('animated', '');
      else r.removeAttribute('animated');
      r.setAttribute('gap', m.gap);
      r.setAttribute('max-inline-size', `${m.inline}px`);
      r.setAttribute('max-column-count', p.twoPages ? '2' : '1');
      r.setAttribute('margin', '52px');
      r.setStyles?.(bookCss(p, t));
    }
  }, []);

  useEffect(() => {
    applyPrefs();
  }, [prefs, appDark, applyPrefs]);

  const changePrefs = (patch: Partial<ReaderPrefs>) => {
    setPrefs((cur) => {
      const next = { ...cur, ...patch, updatedAt: Date.now() };
      savePrefs(next);
      return next;
    });
  };

  // Follow the app's light/dark switch and prefs synced from another device.
  useEffect(() => {
    const mo = new MutationObserver(() => setAppDark(isAppDark()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    const onPrefs = () => setPrefs(loadPrefs());
    window.addEventListener('p2p:books-prefs-changed', onPrefs);
    return () => {
      mo.disconnect();
      window.removeEventListener('p2p:books-prefs-changed', onPrefs);
    };
  }, []);

  // ---------------------------------------------------------------------------
  // Highlights
  // ---------------------------------------------------------------------------
  const liveHighlights = () => highlightsRef.current.filter((h) => !h.d);
  const liveBookmarks = () => bookmarksRef.current.filter((b) => !b.d);

  const drawHighlight = useCallback((h: BookHighlight, remove = false) => {
    const view = viewRef.current;
    if (!view) return;
    const ann = { value: h.cfi, color: h.color };
    void Promise.resolve(remove ? view.deleteAnnotation(ann) : view.addAnnotation(ann)).catch(() => undefined);
  }, []);

  const cfiInView = useCallback((cfi: string): boolean => {
    const view = viewRef.current;
    const l = locRef.current;
    if (!view || !l) return false;
    try {
      const r = view.resolveNavigation(cfi);
      if (!r || r.index !== l.sectionIndex) return false;
      const range = rangeRef.current;
      if (!range || view.isFixedLayout) return true;
      const c = view.renderer.getContents().find((x: Any) => x.index === r.index);
      if (!c?.doc || !r.anchor) return false;
      const target = r.anchor(c.doc);
      // the Range comes from the book iframe's realm, so `instanceof Range` would be false here
      const isRange = !!target && typeof target === 'object' && 'startContainer' in target;
      const node = isRange ? (target as Range).startContainer : (target as Node);
      const off = isRange ? (target as Range).startOffset : 0;
      return range.comparePoint(node, off) === 0;
    } catch {
      return false;
    }
  }, []);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const bookmarkHere = useMemo(() => liveBookmarks().find((b) => cfiInView(b.cfi)) || null, [loc, notesVersion, cfiInView]);

  const toggleBookmark = () => {
    const l = locRef.current;
    if (!l?.cfi) return;
    const now = Date.now();
    if (bookmarkHere) {
      bookmarksRef.current = bookmarksRef.current.map((b) => (b.id === bookmarkHere.id ? { ...b, d: 1, u: now } : b));
    } else {
      const label = `${l.chapter ? `${l.chapter} · ` : ''}${fixed ? `Page ${l.page}` : `${Math.round(l.fraction * 100)}%`}`;
      bookmarksRef.current = [...bookmarksRef.current, { id: rid(), cfi: l.cfi, label: label.slice(0, 150), u: now }];
      try {
        navigator.vibrate?.(8);
      } catch {
        // ignore
      }
    }
    setNotesVersion((v) => v + 1);
    schedulePersist();
  };

  const addHighlight = (color: HighlightColor) => {
    const s = selRangeRef.current;
    const view = viewRef.current;
    if (!s || !view) return;
    const index = docIndexRef.current.get(s.doc);
    if (index == null) return;
    let cfi = '';
    try {
      cfi = view.getCFI(index, s.range);
    } catch {
      return;
    }
    const h: BookHighlight = { id: rid(), cfi, color, text: s.range.toString().trim().slice(0, 240), note: '', u: Date.now() };
    highlightsRef.current = [...highlightsRef.current, h];
    drawHighlight(h);
    try {
      s.doc.getSelection()?.removeAllRanges();
    } catch {
      // ignore
    }
    selRangeRef.current = null;
    setSel(null);
    setNotesVersion((v) => v + 1);
    schedulePersist();
    return h;
  };

  const editHighlight = (id: string, patch: Partial<BookHighlight>) => {
    let changed: BookHighlight | null = null;
    highlightsRef.current = highlightsRef.current.map((h) => {
      if (h.id !== id) return h;
      changed = { ...h, ...patch, u: Date.now() };
      return changed;
    });
    if (changed) {
      const c = changed as BookHighlight;
      drawHighlight(c, Boolean(c.d));
    }
    setNotesVersion((v) => v + 1);
    schedulePersist();
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast('Copied', 'success');
    } catch {
      showToast('Copy failed', 'error');
    }
  };

  // ---------------------------------------------------------------------------
  // Navigation helpers
  // ---------------------------------------------------------------------------
  const jumpTo = useCallback(async (target: string | number) => {
    const view = viewRef.current;
    if (!view) return;
    const before = locRef.current;
    if (before) setBackTo(fixedRef.current ? before.page : before.current + 1);
    await view.goTo(target);
  }, []);
  const fixedRef = useRef(false);

  const handleTap = useCallback((x: number) => {
    if (Date.now() - annotationHitRef.current < 400) return;
    if (panelRef.current) {
      setPanel(null);
      return;
    }
    if (selRef.current) {
      setSel(null);
      return;
    }
    const view = viewRef.current;
    if (!view) return;
    const w = window.innerWidth;
    if (prefsRef.current.scroll && !view.isFixedLayout) {
      setChrome((c) => !c);
      return;
    }
    if (x < w * 0.28) {
      setChrome(false);
      void view.goLeft();
    } else if (x > w * 0.72) {
      setChrome(false);
      void view.goRight();
    } else {
      setChrome((c) => !c);
    }
  }, []);
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const selRef = useRef(sel);
  selRef.current = sel;

  const close = useCallback(async () => {
    if (closingRef.current) return;
    closingRef.current = true;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    await persist();
    onClose();
  }, [onClose, persist]);

  // ---------------------------------------------------------------------------
  // Open the book
  // ---------------------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    const host = hostRef.current;

    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const view = viewRef.current;
      if (!view) return;
      if (e.key === 'ArrowLeft') void view.goLeft();
      else if (e.key === 'ArrowRight') void view.goRight();
      else if (e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) void view.next();
      else if (e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) void view.prev();
      else return;
      e.preventDefault();
    };

    const onWheel = (e: WheelEvent) => {
      const view = viewRef.current;
      if (!view || prefsRef.current.scroll || view.isFixedLayout) return;
      if (Math.abs(e.deltaY) < 12 && Math.abs(e.deltaX) < 12) return;
      const now = Date.now();
      if (now - lastWheelRef.current < 420) return;
      lastWheelRef.current = now;
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      void (d > 0 ? view.next() : view.prev());
    };

    const selTimers = new WeakMap<Document, number>();
    const checkSelection = (doc: Document) => {
      const prev = selTimers.get(doc);
      if (prev) window.clearTimeout(prev);
      selTimers.set(
        doc,
        window.setTimeout(() => {
          const s = doc.getSelection();
          if (!s || s.isCollapsed || !s.rangeCount) {
            if (selRangeRef.current?.doc === doc) {
              selRangeRef.current = null;
              setSel((cur) => (cur?.mode === 'new' ? null : cur));
            }
            return;
          }
          const range = s.getRangeAt(0);
          const text = range.toString().trim();
          if (!text) return;
          const frame = doc.defaultView?.frameElement as HTMLElement | null;
          const fr = frame?.getBoundingClientRect();
          const scale = fr && frame && frame.offsetWidth ? fr.width / frame.offsetWidth : 1;
          const rr = range.getBoundingClientRect();
          const left = (fr?.left ?? 0) + rr.left * scale;
          const top = (fr?.top ?? 0) + rr.top * scale;
          selRangeRef.current = { doc, range: range.cloneRange() };
          setSel({ mode: 'new', x: left + (rr.width * scale) / 2, y: top, bottom: top + rr.height * scale, text, cfi: '' });
        }, 260)
      );
    };

    (async () => {
      try {
        const file = await getFile(uid, book.hash);
        if (!file) throw new Error('This book is not on this device yet. Add the file again to read it here.');
        await import('foliate-js/view.js');
        const { Overlayer } = await import('foliate-js/overlayer.js');
        overlayerRef.current = Overlayer;
        const obj = await openBookObject(file, book.format || 'epub', book.fileName || 'book');
        if (cancelled) {
          obj?.destroy?.();
          return;
        }
        bookObjRef.current = obj;
        const view = document.createElement('foliate-view') as Any;
        host!.append(view);
        viewRef.current = view;
        // Fixed-layout books (PDF, comics, fixed EPUB): one page per screen on phones / portrait,
        // a two-page spread only on wide landscape screens when "Two pages" is on.
        if (obj?.rendition?.layout === 'pre-paginated') {
          const wide = window.innerWidth >= 900 && window.innerWidth > window.innerHeight;
          if (!(prefsRef.current.twoPages && wide)) obj.rendition = { ...(obj.rendition || {}), spread: 'none' };
        }
        await view.open(obj);
        fixedRef.current = Boolean(view.isFixedLayout);
        setFixed(Boolean(view.isFixedLayout));

        view.addEventListener('relocate', (e: CustomEvent) => {
          const d = e.detail || {};
          rangeRef.current = d.range || null;
          const total = d.location?.total || 0;
          const next: Loc = {
            fraction: typeof d.fraction === 'number' ? d.fraction : 0,
            cfi: d.cfi || null,
            chapter: d.tocItem?.label?.trim?.() || '',
            current: d.location?.current ?? 0,
            total,
            page: (d.section?.current ?? d.index ?? 0) + 1,
            pages: d.section?.total || obj.sections?.length || 1,
            minutesLeftInChapter: typeof d.time?.section === 'number' ? d.time.section : null,
            sectionIndex: d.section?.current ?? d.index ?? 0,
            chapterPage: 0,
            chapterPages: 0,
          };
          // foliate's paginator keeps one blank page before and after each chapter
          const r = view.renderer as { page?: number; pages?: number; scrolled?: boolean } | undefined;
          if (!view.isFixedLayout && r && !r.scrolled && typeof r.pages === 'number' && r.pages > 2) {
            next.chapterPages = r.pages - 2;
            next.chapterPage = Math.min(next.chapterPages, Math.max(1, r.page ?? 1));
          }
          locRef.current = next;
          setLoc(next);
          schedulePersist();
        });

        view.addEventListener('load', (e: CustomEvent) => {
          const { doc, index } = e.detail as { doc: Document; index: number };
          docIndexRef.current.set(doc, index);
          doc.addEventListener('click', (ev: MouseEvent) => {
            if (ev.defaultPrevented) return; // links
            const s = doc.getSelection();
            if (s && !s.isCollapsed) return;
            const frame = doc.defaultView?.frameElement as HTMLElement | null;
            const fr = frame?.getBoundingClientRect();
            const scale = fr && frame && frame.offsetWidth ? fr.width / frame.offsetWidth : 1;
            const x = (fr?.left ?? 0) + ev.clientX * scale;
            window.setTimeout(() => handleTap(x), 0);
          });
          doc.addEventListener('keydown', onKey);
          doc.addEventListener('wheel', onWheel, { passive: true });
          doc.addEventListener('selectionchange', () => checkSelection(doc));
          doc.addEventListener('pointerup', () => checkSelection(doc));
          doc.addEventListener('contextmenu', (ev) => {
            // Desktop: right-click on selected text shows our menu instead of the browser's.
            const s = doc.getSelection();
            if (s && !s.isCollapsed) ev.preventDefault();
          });
        });

        view.addEventListener('link', () => {
          const before = locRef.current;
          if (before) setBackTo(fixedRef.current ? before.page : before.current + 1);
        });

        view.addEventListener('create-overlay', (e: CustomEvent) => {
          const { index } = e.detail as { index: number };
          for (const h of liveHighlights()) {
            try {
              if (view.resolveNavigation(h.cfi)?.index === index) drawHighlight(h);
            } catch {
              // ignore broken CFIs
            }
          }
        });

        view.addEventListener('draw-annotation', (e: CustomEvent) => {
          const { draw, annotation } = e.detail;
          const color = annotation.color as HighlightColor;
          const O = overlayerRef.current;
          if (color === 'underline') draw(O.underline, { color: HIGHLIGHT_HEX.underline, width: 2 });
          else draw(O.highlight, { color: HIGHLIGHT_HEX[color] || HIGHLIGHT_HEX.yellow });
        });

        view.addEventListener('show-annotation', (e: CustomEvent) => {
          const { value, range } = e.detail as { value: string; range: Range };
          const h = liveHighlights().find((x) => x.cfi === value);
          if (!h) return;
          annotationHitRef.current = Date.now();
          let x = window.innerWidth / 2;
          let y = window.innerHeight / 3;
          let bottom = y + 20;
          try {
            const doc = range.startContainer.ownerDocument!;
            const frame = doc.defaultView?.frameElement as HTMLElement | null;
            const fr = frame?.getBoundingClientRect();
            const scale = fr && frame && frame.offsetWidth ? fr.width / frame.offsetWidth : 1;
            const rr = range.getBoundingClientRect();
            x = (fr?.left ?? 0) + (rr.left + rr.width / 2) * scale;
            y = (fr?.top ?? 0) + rr.top * scale;
            bottom = y + rr.height * scale;
          } catch {
            // keep defaults
          }
          setSel({ mode: 'edit', x, y, bottom, text: h.text, cfi: h.cfi, id: h.id });
        });

        applyPrefs();
        await view.init({ lastLocation: book.location || undefined, showTextStart: !book.location });
        if (cancelled) return;
        setToc((obj.toc as TocItem[]) || []);
        setPhase('ready');
        readStartRef.current = Date.now();
        // Fully offline from here until the book is closed.
        await enterReadingMode();
        window.setTimeout(() => {
          if (!panelRef.current) setChrome(false);
        }, 2200);
      } catch (err) {
        if (cancelled) return;
        setErrorMsg(err instanceof Error ? err.message : 'This book could not be opened.');
        setPhase('error');
      }
    })();

    window.addEventListener('keydown', onKey);
    host?.addEventListener('wheel', onWheel, { passive: true });
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        readSecondsRef.current += (Date.now() - readStartRef.current) / 1000;
        void persist();
      } else {
        readStartRef.current = Date.now();
      }
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKey);
      host?.removeEventListener('wheel', onWheel);
      document.removeEventListener('visibilitychange', onVis);
      if (document.visibilityState === 'visible') {
        readSecondsRef.current += (Date.now() - readStartRef.current) / 1000;
      }
      addReadingSeconds(Math.min(readSecondsRef.current, 6 * 3600));
      try {
        viewRef.current?.close?.();
        viewRef.current?.remove?.();
      } catch {
        // ignore
      }
      try {
        bookObjRef.current?.destroy?.();
      } catch {
        // ignore
      }
      viewRef.current = null;
      exitReadingMode();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Device / browser Back button
  useBackHandler('books-reader', true, () => {
    if (panelRef.current) setPanel(null);
    else void close();
  });

  // ---------------------------------------------------------------------------
  // Search
  // ---------------------------------------------------------------------------
  const runSearch = async (q: string) => {
    const view = viewRef.current;
    if (!view || !q.trim()) return;
    const token = ++searchTokenRef.current;
    setSearching(true);
    setResults([]);
    try {
      const groups: typeof results = [];
      for await (const r of view.search({ query: q.trim() })) {
        if (token !== searchTokenRef.current) return;
        if (r === 'done') break;
        if (r?.subitems) {
          groups.push({
            label: r.label || '',
            items: r.subitems.slice(0, 60).map((s: Any) => ({
              cfi: s.cfi,
              pre: s.excerpt?.pre || '',
              match: s.excerpt?.match || '',
              post: s.excerpt?.post || '',
            })),
          });
          setResults([...groups]);
        }
      }
    } catch {
      // ignore
    } finally {
      if (token === searchTokenRef.current) setSearching(false);
    }
  };

  const closePanel = () => {
    if (panel === 'search') {
      searchTokenRef.current += 1;
      try {
        viewRef.current?.clearSearch?.();
      } catch {
        // ignore
      }
    }
    setPanel(null);
  };

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------
  const pct = Math.round((loc?.fraction ?? book.progress ?? 0) * 100);
  const pageText = loc
    ? fixed
      ? `${loc.page} of ${loc.pages}`
      : loc.chapterPages
        ? `Page ${loc.chapterPage} of ${loc.chapterPages}`
        : `${pct}%`
    : '';
  const subText =
    loc && !fixed && loc.minutesLeftInChapter != null && loc.minutesLeftInChapter < 600
      ? loc.minutesLeftInChapter < 1 || (loc.chapterPages > 0 && loc.chapterPage >= loc.chapterPages)
        ? `Last page in chapter · ${pct}%`
        : `${Math.ceil(loc.minutesLeftInChapter)} min left in chapter · ${pct}%`
      : loc?.chapterPages
        ? `${pct}%`
        : '';
  const scrubValue = scrub ?? (loc?.fraction ?? 0) * 1000;
  const glass = 'pb-glass';
  const flat = flatToc(toc);

  return (
    <div
      className={`pb-root ${theme.dark ? 'pb-dark' : ''} ${document.documentElement.classList.contains('lg-on') ? '' : 'pb-solid'}`}
      style={{ background: theme.bg }}
    >
      <div
        ref={hostRef}
        className={`pb-reader ${fixed && theme.dark ? 'pb-invert' : ''}`}
        style={{ background: theme.bg, color: theme.fg }}
        onClick={(e) => {
          if (e.target === hostRef.current || (e.target as HTMLElement).tagName === 'FOLIATE-VIEW') handleTap(e.clientX);
        }}
      />

      {/* running head / page number when the controls are hidden */}
      {phase === 'ready' && (
        <>
          <div
            className={`absolute left-0 right-0 text-center text-[11px] font-semibold tracking-wide pointer-events-none transition-opacity duration-300 truncate px-24 ${chrome ? 'opacity-0' : 'opacity-50'}`}
            style={{ top: 'calc(env(safe-area-inset-top) + 16px)', color: theme.fg }}
          >
            {loc?.chapter || book.title}
          </div>
          <div
            className={`absolute left-0 right-0 text-center text-[11px] font-semibold tabular-nums pointer-events-none transition-opacity duration-300 ${chrome ? 'opacity-0' : 'opacity-50'}`}
            style={{ bottom: 'calc(env(safe-area-inset-bottom) + 16px)', color: theme.fg }}
          >
            {fixed ? loc?.page : loc ? (prefs.scroll || !loc.chapterPages ? `${pct}%` : loc.chapterPage) : ''}
          </div>
        </>
      )}

      {/* ---------- top controls ---------- */}
      <div
        className={`pb-chrome pb-chrome-top absolute left-0 right-0 flex items-start justify-between px-4 ${chrome || phase !== 'ready' ? '' : 'is-hidden'}`}
        style={{ top: 'calc(env(safe-area-inset-top) + 10px)' }}
      >
        <button type="button" onClick={() => void close()} aria-label="Close book" className={`${glass} pb-icon-btn pb-press`}>
          <X className="w-[20px] h-[20px]" strokeWidth={2.2} />
        </button>
        <div className="flex-1 min-w-0 px-3 pt-3 text-center">
          <p className="text-[13px] font-semibold truncate" style={{ color: theme.fg }}>
            {book.title}
          </p>
        </div>
        <button
          type="button"
          onClick={toggleBookmark}
          disabled={phase !== 'ready'}
          aria-label={bookmarkHere ? 'Remove bookmark' : 'Add bookmark'}
          className={`${glass} pb-icon-btn pb-press`}
        >
          <Bookmark
            className="w-[19px] h-[19px]"
            strokeWidth={2.1}
            style={bookmarkHere ? { color: '#FF453A', fill: '#FF453A' } : undefined}
          />
        </button>
      </div>

      {/* ---------- bottom controls ---------- */}
      <div
        className={`pb-chrome pb-chrome-bottom absolute left-0 right-0 px-4 ${chrome && phase === 'ready' ? '' : 'is-hidden'}`}
        style={{ bottom: 'calc(env(safe-area-inset-bottom) + 12px)' }}
      >
        <div className={`${glass} mx-auto mb-3 max-w-[560px] rounded-full px-4 py-1.5`}>
          <input
            type="range"
            min={0}
            max={1000}
            value={scrubValue}
            aria-label="Reading position"
            className="pb-range"
            style={{ ['--pb-fill' as string]: `${scrubValue / 10}%` }}
            onChange={(e) => setScrub(Number(e.target.value))}
            onPointerUp={() => {
              if (scrub == null) return;
              const before = locRef.current;
              if (before) setBackTo(fixed ? before.page : before.current + 1);
              void viewRef.current?.goToFraction?.(scrub / 1000);
              window.setTimeout(() => setScrub(null), 250);
            }}
            onKeyUp={() => {
              if (scrub != null) void viewRef.current?.goToFraction?.(scrub / 1000);
              setScrub(null);
            }}
          />
        </div>
        <div className="flex items-end justify-between gap-2">
          <div className="w-[120px] flex">
            {backTo != null && viewRef.current?.history?.canGoBack ? (
              <button
                type="button"
                onClick={() => {
                  viewRef.current?.history?.back?.();
                  setBackTo(null);
                }}
                className={`${glass} pb-press pb-pill h-11 pl-3 pr-4 flex items-center gap-1.5 text-[13px] font-semibold`}
              >
                <ArrowLeft className="w-4 h-4" />
                Back to {backTo}
              </button>
            ) : null}
          </div>
          <div className={`${glass} pb-pill px-5 py-2 text-center min-w-[150px]`}>
            <p className="text-[13px] font-semibold tabular-nums leading-tight">
              {scrub != null ? `${Math.round(scrub / 10)}%` : pageText}
            </p>
            <p className="text-[11px] leading-tight" style={{ color: 'var(--pb-fg-2)' }}>
              {scrub != null ? 'Release to go' : subText}
            </p>
          </div>
          <div className="w-[120px] flex justify-end">
            <button
              type="button"
              onClick={() => setPanel(panel === 'menu' ? null : 'menu')}
              aria-label="Reader menu"
              className={`${glass} pb-icon-btn pb-press`}
            >
              <MoreHorizontal className="w-5 h-5" />
            </button>
          </div>
        </div>
      </div>

      {/* ---------- loading / error ---------- */}
      <AnimatePresence>
        {coverAnim && originRect && coverUrl && (
          <motion.img
            key="cover-zoom"
            src={coverUrl}
            alt=""
            className="fixed object-cover pointer-events-none"
            style={{ zIndex: 5 }}
            initial={{ left: originRect.left, top: originRect.top, width: originRect.width, height: originRect.height, borderRadius: 6, opacity: 1 }}
            animate={
              phase === 'loading'
                ? { left: '50%', top: '50%', width: 160, height: 240, x: '-50%', y: '-50%', borderRadius: 8, opacity: 1 }
                : { opacity: 0, scale: 1.25 }
            }
            exit={{ opacity: 0 }}
            transition={{ type: 'spring', stiffness: 260, damping: 30 }}
            onAnimationComplete={() => {
              if (phase !== 'loading') setCoverAnim(false);
            }}
          />
        )}
      </AnimatePresence>
      {phase === 'loading' && (
        <div className="absolute inset-0 flex items-end justify-center pb-[22vh] pointer-events-none">
          <Loader2 className="w-6 h-6 pb-spin" style={{ color: theme.fg, opacity: 0.6 }} />
        </div>
      )}
      {phase === 'error' && (
        <div className="absolute inset-0 flex items-center justify-center p-6">
          <div className={`${glass} rounded-[28px] p-6 max-w-sm text-center`}>
            <p className="text-[17px] font-semibold mb-1">Can’t open this book</p>
            <p className="text-[14px] mb-5" style={{ color: 'var(--pb-fg-2)' }}>
              {errorMsg}
            </p>
            <button type="button" onClick={onClose} className="pb-press pb-pill h-11 px-6 bg-[#0a84ff] text-white font-semibold">
              Back to Library
            </button>
          </div>
        </div>
      )}

      {/* ---------- selection / highlight popover ---------- */}
      <AnimatePresence>
        {sel && (
          <SelectionMenu
            key={`${sel.mode}-${sel.id || 'new'}`}
            sel={sel}
            current={sel.id ? liveHighlights().find((h) => h.id === sel.id)?.color : undefined}
            onColor={(c) => {
              if (sel.mode === 'new') addHighlight(c);
              else if (sel.id) {
                editHighlight(sel.id, { color: c });
                setSel(null);
              }
            }}
            onNote={() => {
              let id = sel.id;
              if (sel.mode === 'new') id = addHighlight('yellow')?.id;
              if (!id) return;
              const h = highlightsRef.current.find((x) => x.id === id);
              setNoteFor({ id, text: h?.note || '' });
              setSel(null);
            }}
            onCopy={() => {
              void copyText(sel.text);
              setSel(null);
            }}
            onDelete={
              sel.mode === 'edit' && sel.id
                ? () => {
                    editHighlight(sel.id!, { d: 1 });
                    setSel(null);
                  }
                : undefined
            }
          />
        )}
      </AnimatePresence>

      {/* ---------- panels ---------- */}
      <AnimatePresence>
        {panel === 'menu' && (
          <motion.div
            key="menu"
            className={`${glass} absolute right-4 rounded-[22px] overflow-hidden w-[250px] py-1`}
            style={{ bottom: 'calc(env(safe-area-inset-bottom) + 70px)', transformOrigin: 'bottom right' }}
            initial={{ opacity: 0, scale: 0.6, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.7, y: 8 }}
            transition={{ type: 'spring', stiffness: 520, damping: 34 }}
          >
            {[
              { k: 'toc', label: 'Contents', icon: <List className="w-[18px] h-[18px]" />, tab: 'contents' as const },
              { k: 'search', label: 'Search Book', icon: <Search className="w-[18px] h-[18px]" /> },
              { k: 'settings', label: 'Themes & Settings', icon: <Type className="w-[18px] h-[18px]" /> },
              { k: 'toc', label: 'Bookmarks & Highlights', icon: <Bookmark className="w-[18px] h-[18px]" />, tab: 'highlights' as const },
            ].map((it) => (
              <button
                key={it.label}
                type="button"
                className="pb-row pb-press justify-between font-medium"
                onClick={() => {
                  if (it.tab) setTocTab(it.tab);
                  setPanel(it.k as 'toc' | 'search' | 'settings');
                }}
              >
                {it.label}
                {it.icon}
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {(panel === 'toc' || panel === 'search' || panel === 'settings') && (
          <>
            <motion.div
              key="scrim"
              className="absolute inset-0"
              style={{ background: 'rgba(0,0,0,0.18)' }}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={closePanel}
            />
            <motion.div
              key={`sheet-${panel}`}
              className={`${glass} pb-glass-strong pb-sheet absolute left-1/2 w-[calc(100%-16px)] max-w-[560px]`}
              style={{ bottom: 'calc(env(safe-area-inset-bottom) + 8px)', x: '-50%' }}
              initial={{ y: 60, opacity: 0, scale: 0.97 }}
              animate={{ y: 0, opacity: 1, scale: 1 }}
              exit={{ y: 50, opacity: 0, scale: 0.98 }}
              transition={{ type: 'spring', stiffness: 420, damping: 36 }}
            >
              <div className="flex items-center justify-between px-4 pt-4 pb-2">
                <p className="text-[17px] font-bold">
                  {panel === 'toc' ? book.title : panel === 'search' ? 'Search Book' : 'Themes & Settings'}
                </p>
                <button type="button" onClick={closePanel} aria-label="Close" className="pb-press w-8 h-8 rounded-full flex items-center justify-center" style={{ background: 'rgba(127,127,127,.18)' }}>
                  <X className="w-4 h-4" strokeWidth={2.6} />
                </button>
              </div>

              {panel === 'toc' && (
                <>
                  <div className="px-4 pb-2">
                    <div className="pb-seg">
                      {(['contents', 'bookmarks', 'highlights'] as const).map((t) => (
                        <button key={t} type="button" className={tocTab === t ? 'is-on' : ''} onClick={() => setTocTab(t)}>
                          {t === 'contents' ? 'Contents' : t === 'bookmarks' ? 'Bookmarks' : 'Highlights'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="pb-scroll flex-1 pb-3" key={notesVersion}>
                    {tocTab === 'contents' &&
                      (flat.length ? (
                        flat.map(({ item, depth }, i) => {
                          const on = Boolean(loc?.chapter && item.label?.trim() === loc.chapter);
                          return (
                            <button
                              key={`${item.href}-${i}`}
                              type="button"
                              className="pb-row pb-press"
                              style={{ paddingLeft: 16 + depth * 16, color: on ? 'var(--pb-accent)' : undefined, fontWeight: on ? 700 : depth ? 400 : 600 }}
                              onClick={() => {
                                void jumpTo(item.href);
                                setPanel(null);
                              }}
                            >
                              <span className="flex-1 min-w-0 truncate">{item.label?.trim() || 'Untitled'}</span>
                              {on && <Check className="w-4 h-4" />}
                            </button>
                          );
                        })
                      ) : (
                        <p className="px-4 py-6 text-center text-[14px]" style={{ color: 'var(--pb-fg-2)' }}>
                          This book has no table of contents.
                        </p>
                      ))}
                    {tocTab === 'bookmarks' &&
                      (liveBookmarks().length ? (
                        liveBookmarks()
                          .slice()
                          .reverse()
                          .map((b) => (
                            <div key={b.id} className="pb-row">
                              <Bookmark className="w-4 h-4 shrink-0" style={{ color: '#FF453A', fill: '#FF453A' }} />
                              <button
                                type="button"
                                className="flex-1 min-w-0 text-left py-3"
                                onClick={() => {
                                  void jumpTo(b.cfi);
                                  setPanel(null);
                                }}
                              >
                                <span className="block truncate font-medium">{b.label || 'Bookmark'}</span>
                                <span className="block text-[12px]" style={{ color: 'var(--pb-fg-2)' }}>
                                  {new Date(b.u).toLocaleDateString()}
                                </span>
                              </button>
                              <button
                                type="button"
                                aria-label="Delete bookmark"
                                className="pb-press p-2"
                                onClick={() => {
                                  bookmarksRef.current = bookmarksRef.current.map((x) => (x.id === b.id ? { ...x, d: 1, u: Date.now() } : x));
                                  setNotesVersion((v) => v + 1);
                                  schedulePersist();
                                }}
                              >
                                <Trash2 className="w-4 h-4" style={{ color: 'var(--pb-fg-2)' }} />
                              </button>
                            </div>
                          ))
                      ) : (
                        <p className="px-4 py-6 text-center text-[14px]" style={{ color: 'var(--pb-fg-2)' }}>
                          Tap the bookmark button at the top to mark a page.
                        </p>
                      ))}
                    {tocTab === 'highlights' &&
                      (liveHighlights().length ? (
                        liveHighlights()
                          .slice()
                          .reverse()
                          .map((h) => (
                            <div key={h.id} className="pb-row items-stretch">
                              <span className="w-1 rounded-full my-3 shrink-0" style={{ background: HIGHLIGHT_HEX[h.color] }} />
                              <button
                                type="button"
                                className="flex-1 min-w-0 text-left py-3"
                                onClick={() => {
                                  void jumpTo(h.cfi);
                                  setPanel(null);
                                }}
                              >
                                <span className="block text-[14px] leading-snug line-clamp-3">{h.text || 'Highlight'}</span>
                                {h.note && (
                                  <span className="block text-[13px] mt-1 italic line-clamp-2" style={{ color: 'var(--pb-fg-2)' }}>
                                    {h.note}
                                  </span>
                                )}
                              </button>
                              <button type="button" aria-label="Edit note" className="pb-press p-2 self-center" onClick={() => setNoteFor({ id: h.id, text: h.note })}>
                                <StickyNote className="w-4 h-4" style={{ color: 'var(--pb-fg-2)' }} />
                              </button>
                              <button type="button" aria-label="Delete highlight" className="pb-press p-2 self-center" onClick={() => editHighlight(h.id, { d: 1 })}>
                                <Trash2 className="w-4 h-4" style={{ color: 'var(--pb-fg-2)' }} />
                              </button>
                            </div>
                          ))
                      ) : (
                        <p className="px-4 py-6 text-center text-[14px]" style={{ color: 'var(--pb-fg-2)' }}>
                          Select text in the book to highlight it or add a note.
                        </p>
                      ))}
                  </div>
                </>
              )}

              {panel === 'search' && (
                <>
                  <form
                    className="px-4 pb-2 relative"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void runSearch(query);
                    }}
                  >
                    <Search className="w-4 h-4 absolute left-7 top-3" style={{ color: 'var(--pb-fg-2)' }} />
                    <input
                      autoFocus
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Search this book"
                      className="pb-input"
                      enterKeyHint="search"
                    />
                  </form>
                  <div className="pb-scroll flex-1 pb-3 min-h-[120px]">
                    {searching && (
                      <div className="flex items-center gap-2 px-4 py-2 text-[13px]" style={{ color: 'var(--pb-fg-2)' }}>
                        <Loader2 className="w-4 h-4 pb-spin" /> Searching…
                      </div>
                    )}
                    {!searching && query && results.length === 0 && (
                      <p className="px-4 py-6 text-center text-[14px]" style={{ color: 'var(--pb-fg-2)' }}>
                        Press search to find “{query}”.
                      </p>
                    )}
                    {results.map((g, gi) => (
                      <div key={gi}>
                        <p className="px-4 pt-3 pb-1 text-[12px] font-bold uppercase tracking-wide" style={{ color: 'var(--pb-fg-2)' }}>
                          {g.label || 'Results'}
                        </p>
                        {g.items.map((it, ii) => (
                          <button
                            key={ii}
                            type="button"
                            className="pb-row pb-press pb-search-hit py-2.5 text-[14px] leading-snug"
                            onClick={() => {
                              void jumpTo(it.cfi);
                              setPanel(null);
                            }}
                          >
                            <span className="line-clamp-2">
                              …{it.pre}
                              <mark>{it.match}</mark>
                              {it.post}…
                            </span>
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                </>
              )}

              {panel === 'settings' && (
                <div className="pb-scroll flex-1 px-4 pb-4 space-y-4">
                  {!fixed && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        aria-label="Smaller text"
                        className="pb-press flex-1 h-12 rounded-2xl flex items-center justify-center font-semibold"
                        style={{ background: 'rgba(127,127,127,.16)' }}
                        onClick={() => changePrefs({ fontSize: Math.max(70, prefs.fontSize - 10) })}
                      >
                        <span className="text-[15px]">A</span>
                      </button>
                      <span className="w-14 text-center text-[13px] font-semibold tabular-nums" style={{ color: 'var(--pb-fg-2)' }}>
                        {prefs.fontSize}%
                      </span>
                      <button
                        type="button"
                        aria-label="Larger text"
                        className="pb-press flex-1 h-12 rounded-2xl flex items-center justify-center font-semibold"
                        style={{ background: 'rgba(127,127,127,.16)' }}
                        onClick={() => changePrefs({ fontSize: Math.min(220, prefs.fontSize + 10) })}
                      >
                        <span className="text-[24px]">A</span>
                      </button>
                    </div>
                  )}

                  <div className="grid grid-cols-4 sm:grid-cols-7 gap-2">
                    {THEME_ORDER.map((id) => {
                      const t = THEMES[id];
                      const c = prefs.autoNight && appDark && t.dark ? t.dark : t;
                      return (
                        <button
                          key={id}
                          type="button"
                          className={`pb-swatch pb-press ${prefs.theme === id ? 'is-on' : ''}`}
                          style={{ background: c.bg, color: c.fg }}
                          onClick={() => changePrefs({ theme: id })}
                        >
                          <span style={{ fontWeight: t.bold ? 800 : 500, fontFamily: 'ui-serif, Georgia, serif' }}>Aa</span>
                          <small>{t.label}</small>
                        </button>
                      );
                    })}
                  </div>

                  {!fixed && (
                    <div>
                      <p className="text-[12px] font-bold uppercase tracking-wide mb-2" style={{ color: 'var(--pb-fg-2)' }}>
                        Font
                      </p>
                      <div className="pb-hscroll flex gap-2 pb-1">
                        {FONTS.map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            className={`pb-chip pb-press ${prefs.font === f.id ? 'is-on' : ''}`}
                            style={{ fontFamily: f.css || undefined }}
                            onClick={() => changePrefs({ font: f.id })}
                          >
                            {f.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {!fixed && (
                    <div className="space-y-2">
                      <label className="block">
                        <span className="flex justify-between text-[13px] font-semibold">
                          Line spacing <span style={{ color: 'var(--pb-fg-2)' }}>{prefs.lineHeight.toFixed(1)}</span>
                        </span>
                        <input
                          type="range"
                          min={12}
                          max={22}
                          value={Math.round(prefs.lineHeight * 10)}
                          className="pb-range"
                          style={{ ['--pb-fill' as string]: `${((prefs.lineHeight * 10 - 12) / 10) * 100}%` }}
                          onChange={(e) => changePrefs({ lineHeight: Number(e.target.value) / 10 })}
                        />
                      </label>
                      <label className="block">
                        <span className="flex justify-between text-[13px] font-semibold">
                          Margins <span style={{ color: 'var(--pb-fg-2)' }}>{['Narrow', 'Normal', 'Wide', 'Extra wide'][prefs.margin]}</span>
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={3}
                          value={prefs.margin}
                          className="pb-range"
                          style={{ ['--pb-fill' as string]: `${(prefs.margin / 3) * 100}%` }}
                          onChange={(e) => changePrefs({ margin: Number(e.target.value) })}
                        />
                      </label>
                    </div>
                  )}

                  <div className="rounded-2xl overflow-hidden" style={{ background: 'rgba(127,127,127,.1)' }}>
                    {(
                      [
                        ['scroll', 'Scrolling view', !fixed],
                        ['animated', 'Page turn animation', !fixed && !prefs.scroll],
                        ['twoPages', 'Two pages on wide screens', !fixed && !prefs.scroll],
                        ['justify', 'Justify text', !fixed],
                        ['bold', 'Bold text', !fixed],
                        ['autoNight', 'Match dark mode', true],
                      ] as [keyof ReaderPrefs, string, boolean][]
                    )
                      .filter(([, , show]) => show)
                      .map(([k, label]) => (
                        <button key={k} type="button" className="pb-row pb-press justify-between" onClick={() => changePrefs({ [k]: !prefs[k] } as Partial<ReaderPrefs>)}>
                          <span className="font-medium">{label}</span>
                          <span className={`pb-switch ${prefs[k] ? 'is-on' : ''}`} aria-hidden />
                        </button>
                      ))}
                  </div>
                  <p className="text-[12px] text-center" style={{ color: 'var(--pb-fg-2)' }}>
                    You are offline while reading. Messages and calls arrive when you close the book.
                  </p>
                </div>
              )}
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* ---------- note editor ---------- */}
      <AnimatePresence>
        {noteFor && (
          <motion.div
            key="note"
            className="absolute inset-0 flex items-center justify-center p-4"
            style={{ background: 'rgba(0,0,0,0.25)' }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <motion.div
              className={`${glass} pb-glass-strong rounded-[26px] w-full max-w-md p-4`}
              initial={{ scale: 0.92, y: 20 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 10 }}
              transition={{ type: 'spring', stiffness: 420, damping: 32 }}
            >
              <div className="flex items-center justify-between mb-2">
                <button type="button" className="pb-press text-[15px]" style={{ color: 'var(--pb-accent)' }} onClick={() => setNoteFor(null)}>
                  <ChevronLeft className="w-4 h-4 inline -mt-0.5" /> Cancel
                </button>
                <p className="font-semibold">Note</p>
                <button
                  type="button"
                  className="pb-press text-[15px] font-semibold"
                  style={{ color: 'var(--pb-accent)' }}
                  onClick={() => {
                    editHighlight(noteFor.id, { note: noteFor.text.slice(0, 600) });
                    setNoteFor(null);
                  }}
                >
                  Done
                </button>
              </div>
              <textarea
                autoFocus
                value={noteFor.text}
                maxLength={600}
                onChange={(e) => setNoteFor({ ...noteFor, text: e.target.value })}
                className="w-full h-40 rounded-2xl p-3 text-[15px] outline-none resize-none"
                style={{ background: 'rgba(127,127,127,.14)', color: 'var(--pb-fg)' }}
                placeholder="Write a note…"
              />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function SelectionMenu({
  sel,
  current,
  onColor,
  onNote,
  onCopy,
  onDelete,
}: {
  sel: SelState;
  current?: HighlightColor;
  onColor: (c: HighlightColor) => void;
  onNote: () => void;
  onCopy: () => void;
  onDelete?: () => void;
}) {
  const W = onDelete ? 372 : 332;
  const left = Math.max(8, Math.min(window.innerWidth - W - 8, sel.x - W / 2));
  const above = sel.y > 120;
  const top = above ? sel.y - 64 : Math.min(window.innerHeight - 80, sel.bottom + 14);
  return (
    <motion.div
      className="pb-glass absolute rounded-full flex items-center gap-1.5 pl-3 pr-1.5 h-[54px]"
      style={{ left, top, width: W, zIndex: 20 }}
      initial={{ opacity: 0, scale: 0.85, y: above ? 6 : -6 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.9 }}
      transition={{ type: 'spring', stiffness: 560, damping: 34 }}
      onPointerDown={(e) => e.preventDefault()}
    >
      {HIGHLIGHT_ORDER.map((c) => (
        <button
          key={c}
          type="button"
          aria-label={c === 'underline' ? 'Underline' : `Highlight ${c}`}
          className={`pb-dot pb-press ${current === c ? 'is-on' : ''}`}
          style={
            c === 'underline'
              ? { background: 'transparent', borderBottom: `3px solid ${HIGHLIGHT_HEX.underline}`, borderRadius: 4, width: 22, height: 22 }
              : { background: HIGHLIGHT_HEX[c] }
          }
          onClick={() => onColor(c)}
        >
          {c === 'underline' ? <span className="text-[14px] font-bold" style={{ color: 'var(--pb-fg)' }}>U</span> : null}
        </button>
      ))}
      <span className="w-px h-6 mx-0.5" style={{ background: 'rgba(127,127,127,.35)' }} />
      <button type="button" aria-label="Add note" className="pb-press pb-icon-btn !w-10 !h-10" onClick={onNote}>
        <StickyNote className="w-[18px] h-[18px]" />
      </button>
      <button type="button" aria-label="Copy" className="pb-press pb-icon-btn !w-10 !h-10" onClick={onCopy}>
        <Copy className="w-[18px] h-[18px]" />
      </button>
      {onDelete && (
        <button type="button" aria-label="Delete highlight" className="pb-press pb-icon-btn !w-10 !h-10" onClick={onDelete}>
          <Trash2 className="w-[18px] h-[18px]" style={{ color: '#FF453A' }} />
        </button>
      )}
    </motion.div>
  );
}
```


### New file: `src/components/books/P2PBooks.tsx`

```tsx
/**
 * P2P Books — library (Home + Library), Apple Books-like, liquid water glass.
 *
 * Books are the user's own files and stay on this device (IndexedDB). Only tiny metadata
 * (title, author, position, highlights, reader settings) is synced, so the same book added on
 * another phone/PC continues at the same place.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowDownUp,
  BookOpen,
  Check,
  CheckCircle2,
  CloudDownload,
  FileUp,
  House,
  Info,
  LayoutGrid,
  Library,
  List as ListIcon,
  Loader2,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  type LocalBook,
  deleteFile,
  listBooks,
  readingSecondsToday,
  readingStreakDays,
  updateBook,
} from '../../lib/books/bookStore.ts';
import {
  BookImportError,
  LIBRARY_CHANGED,
  OPEN_BOOKS_EVENT,
  importBookFile,
  pushDirty,
  syncLibrary,
  takePendingImport,
} from '../../lib/books/bookSync.ts';
import { useBackHandler } from '../../hooks/useBackHandler.ts';
import BookReader from './BookReader.tsx';
import './books.css';

interface Props {
  userId: string;
  onClose: () => void;
}

type Tab = 'home' | 'library';
type Filter = 'all' | 'reading' | 'finished' | 'cloud';
type Sort = 'recent' | 'title' | 'author';
type ToastT = { msg: string; type: 'success' | 'error' | 'info' } | null;

const DAILY_GOAL_MIN = 10;
const VIEW_KEY = 'p2p_books_view_v1';

function hueOf(hash: string): number {
  return parseInt(hash.slice(0, 6), 16) % 360;
}

function sizeLabel(bytes: number): string {
  if (bytes > 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function Cover({ book, url, className = '' }: { book: LocalBook; url: string | null; className?: string }) {
  const h = hueOf(book.hash);
  return (
    <div className={`pb-cover ${book.hasFile ? '' : 'is-missing'} ${className}`}>
      {url ? (
        <img src={url} alt="" loading="lazy" draggable={false} />
      ) : (
        <div
          className="pb-gen-cover"
          style={{ background: `linear-gradient(160deg, hsl(${h} 55% 46%), hsl(${(h + 40) % 360} 60% 28%))` }}
        >
          <b>{book.title}</b>
          <small>{book.author}</small>
        </div>
      )}
    </div>
  );
}

export default function P2PBooks({ userId, onClose }: Props) {
  const [books, setBooks] = useState<LocalBook[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState<Tab>('home');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<Sort>('recent');
  const [grid, setGrid] = useState<boolean>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) !== 'list';
    } catch {
      return true;
    }
  });
  const [q, setQ] = useState('');
  const [importing, setImporting] = useState<string | null>(null);
  const [reading, setReading] = useState<{ book: LocalBook; rect: DOMRect | null } | null>(null);
  const [actionFor, setActionFor] = useState<LocalBook | null>(null);
  const [infoFor, setInfoFor] = useState<LocalBook | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [toast, setToast] = useState<ToastT>(null);
  const [dragOver, setDragOver] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const attachForRef = useRef<LocalBook | null>(null);
  const toastTimer = useRef<number | null>(null);
  const coverUrls = useRef(new Map<string, { blob: Blob; url: string }>());
  const glassOn = typeof document !== 'undefined' && document.documentElement.classList.contains('lg-on');

  const showToast = useCallback((msg: string, type: 'success' | 'error' | 'info' = 'info') => {
    setToast({ msg, type });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2800);
  }, []);

  const reload = useCallback(async () => {
    try {
      setBooks(await listBooks(userId));
    } catch {
      showToast('Your library could not be loaded on this browser.', 'error');
    } finally {
      setLoaded(true);
    }
  }, [showToast, userId]);

  const coverUrl = useCallback((b: LocalBook): string | null => {
    if (!b.cover) return null;
    const cached = coverUrls.current.get(b.hash);
    if (cached && cached.blob === b.cover) return cached.url;
    if (cached) URL.revokeObjectURL(cached.url);
    const url = URL.createObjectURL(b.cover);
    coverUrls.current.set(b.hash, { blob: b.cover, url });
    return url;
  }, []);

  useEffect(() => {
    const urls = coverUrls.current;
    return () => {
      for (const { url } of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  const openReader = useCallback(
    (b: LocalBook, el?: HTMLElement | null) => {
      if (!b.hasFile) {
        attachForRef.current = b;
        showToast('Add this book’s file from this device to continue where you left off.', 'info');
        fileRef.current?.click();
        return;
      }
      const rect = el?.querySelector('.pb-cover')?.getBoundingClientRect() || el?.getBoundingClientRect() || null;
      setReading({ book: b, rect });
    },
    [showToast]
  );

  const importFiles = useCallback(
    async (files: File[], source: 'translate' | 'import' = 'import', openFirst = false) => {
      let firstBook: LocalBook | null = null;
      let ok = 0;
      for (const f of files) {
        setImporting(f.name);
        try {
          const rec = await importBookFile(userId, f, source);
          const expected = attachForRef.current;
          if (expected && expected.hash !== rec.hash) {
            showToast(`“${f.name}” is a different file, so it was added as a new book.`, 'info');
          }
          firstBook = firstBook || rec;
          ok += 1;
        } catch (err) {
          showToast(err instanceof BookImportError ? err.message : `Could not add “${f.name}”.`, 'error');
        }
      }
      attachForRef.current = null;
      setImporting(null);
      await reload();
      if (ok > 0 && !openFirst) showToast(ok === 1 ? 'Added to your library' : `${ok} books added`, 'success');
      if (openFirst && firstBook) setReading({ book: firstBook, rect: null });
      return firstBook;
    },
    [reload, showToast, userId]
  );

  // First load + sync + "Open in P2P Books" requests
  useEffect(() => {
    void reload();
    setSyncing(true);
    void syncLibrary(userId).finally(() => {
      setSyncing(false);
      void reload();
    });
    const onChanged = () => void reload();
    const onOpenReq = () => {
      const p = takePendingImport();
      if (p) void importFiles([p.file], p.source, true);
    };
    onOpenReq();
    window.addEventListener(LIBRARY_CHANGED, onChanged);
    window.addEventListener(OPEN_BOOKS_EVENT, onOpenReq);
    return () => {
      window.removeEventListener(LIBRARY_CHANGED, onChanged);
      window.removeEventListener(OPEN_BOOKS_EVENT, onOpenReq);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  useBackHandler('books-library', true, onClose);
  useBackHandler('books-action', Boolean(actionFor || infoFor || menuOpen), () => {
    setActionFor(null);
    setInfoFor(null);
    setMenuOpen(false);
  });

  const closeReader = useCallback(() => {
    setReading(null);
    void reload();
    // The socket reconnects instantly on close; push the new position right after.
    window.setTimeout(() => void pushDirty(userId).catch(() => undefined), 900);
  }, [reload, userId]);

  // ---------------------------------------------------------------------------
  // Derived lists
  // ---------------------------------------------------------------------------
  const continueBook = useMemo(
    () =>
      books
        .filter((b) => b.status !== 'finished' && b.openedAt > 0)
        .sort((a, b) => b.openedAt - a.openedAt)[0] || null,
    [books]
  );
  const recentAdded = useMemo(() => books.slice().sort((a, b) => b.addedAt - a.addedAt).slice(0, 12), [books]);
  const finishedThisYear = useMemo(() => {
    const y = new Date().getFullYear();
    return books.filter((b) => b.status === 'finished' && new Date(b.updatedAt).getFullYear() === y).length;
  }, [books]);
  const hasCloudOnly = books.some((b) => !b.hasFile);

  const libraryList = useMemo(() => {
    const term = q.trim().toLowerCase();
    let list = books.filter((b) => {
      if (filter === 'reading' && b.status !== 'reading') return false;
      if (filter === 'finished' && b.status !== 'finished') return false;
      if (filter === 'cloud' && b.hasFile) return false;
      if (term && !`${b.title} ${b.author}`.toLowerCase().includes(term)) return false;
      return true;
    });
    list = list.sort((a, b) =>
      sort === 'title'
        ? a.title.localeCompare(b.title)
        : sort === 'author'
          ? (a.author || '~').localeCompare(b.author || '~')
          : Math.max(b.openedAt, b.addedAt) - Math.max(a.openedAt, a.addedAt)
    );
    return list;
  }, [books, filter, q, sort]);

  const minutesToday = Math.floor(readingSecondsToday() / 60);
  const streak = readingStreakDays();

  // ---------------------------------------------------------------------------
  // Book actions
  // ---------------------------------------------------------------------------
  const markStatus = async (b: LocalBook, status: 'finished' | 'reading' | 'new') => {
    await updateBook(userId, b.hash, status === 'new' ? { status, progress: 0, location: null } : { status });
    setActionFor(null);
    await reload();
    void pushDirty(userId).catch(() => undefined);
  };
  const removeDownload = async (b: LocalBook) => {
    await deleteFile(userId, b.hash);
    await updateBook(userId, b.hash, { hasFile: false }, { sync: false });
    setActionFor(null);
    await reload();
    showToast('Removed from this device. Your place and highlights are kept.', 'success');
  };
  const deleteEverywhere = async (b: LocalBook) => {
    await deleteFile(userId, b.hash);
    await updateBook(userId, b.hash, { deletedAt: Date.now(), hasFile: false });
    setActionFor(null);
    await reload();
    void pushDirty(userId).catch(() => undefined);
    showToast('Book deleted', 'success');
  };

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length) void importFiles(files);
    else attachForRef.current = null;
  };

  // ---------------------------------------------------------------------------
  // Render helpers
  // ---------------------------------------------------------------------------
  const progressText = (b: LocalBook) =>
    b.status === 'finished' ? 'Finished' : b.status === 'new' || b.progress <= 0 ? '' : `${Math.max(1, Math.round(b.progress * 100))}%`;

  const renderTile = (b: LocalBook) => (
    <div className="min-w-0">
      <button type="button" className="pb-press block w-full text-left" onClick={(e) => openReader(b, e.currentTarget)}>
        <Cover book={b} url={coverUrl(b)} />
      </button>
      <div className="flex items-center justify-between gap-1 mt-2 h-6">
        <div className="flex items-center gap-1.5 min-w-0 text-[12px] font-semibold" style={{ color: 'var(--pb-fg-2)' }}>
          {b.status === 'new' && b.progress <= 0 ? <span className="pb-badge-new">NEW</span> : null}
          {b.status === 'finished' ? <CheckCircle2 className="w-3.5 h-3.5 text-[#21c063]" /> : null}
          {!b.hasFile ? <CloudDownload className="w-3.5 h-3.5" /> : null}
          <span className="truncate tabular-nums">{progressText(b)}</span>
        </div>
        <button
          type="button"
          aria-label={`More for ${b.title}`}
          className="pb-press w-7 h-7 -mr-1 rounded-full flex items-center justify-center"
          onClick={() => setActionFor(b)}
        >
          <MoreHorizontal className="w-[18px] h-[18px]" style={{ color: 'var(--pb-fg-2)' }} />
        </button>
      </div>
    </div>
  );

  const renderRow = (b: LocalBook) => (
    <div className="flex items-center gap-3 py-2.5">
      <button type="button" className="pb-press w-[52px] shrink-0" onClick={(e) => openReader(b, e.currentTarget)}>
        <Cover book={b} url={coverUrl(b)} />
      </button>
      <button type="button" className="flex-1 min-w-0 text-left" onClick={(e) => openReader(b, e.currentTarget.previousElementSibling as HTMLElement)}>
        <p className="text-[15px] font-semibold truncate">{b.title}</p>
        <p className="text-[13px] truncate" style={{ color: 'var(--pb-fg-2)' }}>
          {b.author || b.format.toUpperCase()}
        </p>
        <p className="text-[12px] mt-0.5 flex items-center gap-1.5 font-semibold" style={{ color: 'var(--pb-fg-2)' }}>
          {b.status === 'new' && b.progress <= 0 ? <span className="pb-badge-new">NEW</span> : null}
          {!b.hasFile ? <CloudDownload className="w-3.5 h-3.5" /> : null}
          {progressText(b)}
        </p>
      </button>
      <button type="button" aria-label={`More for ${b.title}`} className="pb-press w-9 h-9 rounded-full flex items-center justify-center" onClick={() => setActionFor(b)}>
        <MoreHorizontal className="w-5 h-5" style={{ color: 'var(--pb-fg-2)' }} />
      </button>
    </div>
  );

  const emptyState = (
    <div className="pb-glass rounded-[28px] p-6 text-center">
      <div className="mx-auto mb-3 w-14 h-14 rounded-2xl flex items-center justify-center bg-gradient-to-br from-[#0a84ff] to-[#21c063] text-white shadow-lg">
        <BookOpen className="w-7 h-7" />
      </div>
      <p className="text-[19px] font-bold">Your books, beautifully</p>
      <p className="text-[14px] mt-1 mb-4" style={{ color: 'var(--pb-fg-2)' }}>
        Add EPUB, PDF, MOBI, AZW3, FB2, CBZ or TXT files from this device.
      </p>
      <button type="button" onClick={() => fileRef.current?.click()} className="pb-press pb-pill h-11 px-6 bg-[#0a84ff] text-white font-semibold inline-flex items-center gap-2">
        <Plus className="w-5 h-5" /> Add Books
      </button>
      <p className="text-[12px] mt-4" style={{ color: 'var(--pb-fg-2)' }}>
        Books stay on this device. Only the title, your place and highlights sync, so you can continue on any device by adding the same file.
      </p>
    </div>
  );

  const content = (
    <div
      className={`pb-root ${glassOn ? '' : 'pb-solid'}`}
      onTouchStart={(e) => e.stopPropagation()}
      onTouchMove={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const files = Array.from(e.dataTransfer?.files || []);
        if (files.length) void importFiles(files);
      }}
    >
      <div className="pb-water" aria-hidden>
        <i />
        <i />
        <i />
      </div>

      <input ref={fileRef} type="file" multiple className="hidden" onChange={onPick} />

      {/* ---------- top bar ---------- */}
      <div className="absolute left-0 right-0 z-10 flex items-center justify-between px-4" style={{ top: 'calc(env(safe-area-inset-top) + 10px)' }}>
        <button type="button" onClick={onClose} aria-label="Close P2P Books" className="pb-glass pb-icon-btn pb-press">
          <X className="w-5 h-5" strokeWidth={2.2} />
        </button>
        <div className="flex items-center gap-2">
          {(syncing || importing) && (
            <span className="pb-glass pb-pill h-9 px-3 flex items-center gap-1.5 text-[12px] font-semibold max-w-[46vw]">
              <Loader2 className="w-3.5 h-3.5 pb-spin shrink-0" />
              <span className="truncate">{importing ? `Adding ${importing}` : 'Syncing'}</span>
            </span>
          )}
          {tab === 'library' && (
            <button type="button" onClick={() => setMenuOpen((v) => !v)} aria-label="Sort and view" className="pb-glass pb-icon-btn pb-press">
              <ArrowDownUp className="w-[18px] h-[18px]" />
            </button>
          )}
        </div>
      </div>

      {/* ---------- pages ---------- */}
      <div className="absolute inset-0 pb-scroll" style={{ paddingTop: 'calc(env(safe-area-inset-top) + 66px)', paddingBottom: 'calc(env(safe-area-inset-bottom) + 110px)' }}>
        <div className="mx-auto w-full max-w-[1100px] px-5">
          <AnimatePresence mode="wait" initial={false}>
            {tab === 'home' ? (
              <motion.div key="home" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.22 }}>
                <h1 className="text-[34px] font-extrabold tracking-tight mb-4">Home</h1>
                {!loaded ? null : books.length === 0 ? (
                  emptyState
                ) : (
                  <div className="space-y-6">
                    {continueBook && (
                      <section>
                        <h2 className="text-[20px] font-bold mb-3">Continue</h2>
                        <button
                          type="button"
                          className="pb-glass pb-press w-full rounded-[28px] p-4 flex gap-4 text-left"
                          onClick={(e) => openReader(continueBook, e.currentTarget)}
                        >
                          <Cover book={continueBook} url={coverUrl(continueBook)} className="w-[96px] sm:w-[120px] shrink-0" />
                          <div className="flex-1 min-w-0 flex flex-col">
                            <p className="text-[12px] font-bold uppercase tracking-wide" style={{ color: 'var(--pb-accent)' }}>
                              {continueBook.hasFile ? 'Reading' : 'On another device'}
                            </p>
                            <p className="text-[19px] font-bold leading-tight mt-1 line-clamp-2">{continueBook.title}</p>
                            <p className="text-[14px] truncate mt-0.5" style={{ color: 'var(--pb-fg-2)' }}>
                              {continueBook.author}
                            </p>
                            {continueBook.chapter && (
                              <p className="text-[13px] truncate mt-1" style={{ color: 'var(--pb-fg-2)' }}>
                                {continueBook.chapter}
                              </p>
                            )}
                            <div className="mt-auto pt-3">
                              <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'rgba(127,127,127,.22)' }}>
                                <div className="h-full rounded-full bg-[#0a84ff]" style={{ width: `${Math.max(2, continueBook.progress * 100)}%` }} />
                              </div>
                              <div className="flex items-center justify-between mt-2">
                                <span className="text-[12px] font-semibold tabular-nums" style={{ color: 'var(--pb-fg-2)' }}>
                                  {Math.round(continueBook.progress * 100)}%
                                </span>
                                <span className="pb-pill h-8 px-4 bg-[#0a84ff] text-white text-[13px] font-semibold flex items-center">
                                  {continueBook.hasFile ? 'Resume' : 'Add file'}
                                </span>
                              </div>
                            </div>
                          </div>
                        </button>
                      </section>
                    )}

                    <section className="grid grid-cols-2 gap-3">
                      <div className="pb-glass rounded-[24px] p-4 flex items-center gap-3">
                        <svg width="54" height="54" viewBox="0 0 54 54" className="shrink-0 -rotate-90">
                          <circle cx="27" cy="27" r="22" fill="none" stroke="rgba(127,127,127,.22)" strokeWidth="7" />
                          <circle
                            cx="27"
                            cy="27"
                            r="22"
                            fill="none"
                            stroke="#0a84ff"
                            strokeWidth="7"
                            strokeLinecap="round"
                            strokeDasharray={`${Math.min(1, minutesToday / DAILY_GOAL_MIN) * 138.2} 138.2`}
                          />
                        </svg>
                        <div className="min-w-0">
                          <p className="text-[12px] font-bold uppercase tracking-wide" style={{ color: 'var(--pb-fg-2)' }}>
                            Today
                          </p>
                          <p className="text-[17px] font-bold tabular-nums">
                            {minutesToday} <span className="text-[13px] font-semibold">/ {DAILY_GOAL_MIN} min</span>
                          </p>
                        </div>
                      </div>
                      <div className="pb-glass rounded-[24px] p-4">
                        <p className="text-[12px] font-bold uppercase tracking-wide" style={{ color: 'var(--pb-fg-2)' }}>
                          This year
                        </p>
                        <p className="text-[17px] font-bold">
                          {finishedThisYear} {finishedThisYear === 1 ? 'book' : 'books'} read
                        </p>
                        <p className="text-[12px] font-semibold" style={{ color: 'var(--pb-fg-2)' }}>
                          {streak > 0 ? `${streak}-day streak` : 'Read today to start a streak'}
                        </p>
                      </div>
                    </section>

                    <section>
                      <div className="flex items-center justify-between mb-3">
                        <h2 className="text-[20px] font-bold">Recently Added</h2>
                        <button type="button" className="pb-press text-[15px] font-semibold" style={{ color: 'var(--pb-accent)' }} onClick={() => setTab('library')}>
                          See All
                        </button>
                      </div>
                      <div className="pb-hscroll flex gap-4 -mx-5 px-5 pb-2">
                        {recentAdded.map((b) => (
                          <div key={b.hash} className="w-[118px] sm:w-[140px] shrink-0">
                            {renderTile(b)}
                          </div>
                        ))}
                      </div>
                    </section>
                  </div>
                )}
              </motion.div>
            ) : (
              <motion.div key="library" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.22 }}>
                <h1 className="text-[34px] font-extrabold tracking-tight mb-3">Library</h1>
                <div className="relative mb-3">
                  <Search className="w-4 h-4 absolute left-3 top-3" style={{ color: 'var(--pb-fg-2)' }} />
                  <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search your library" className="pb-input" />
                </div>
                <div className="pb-hscroll flex gap-2 mb-4 -mx-5 px-5">
                  {(
                    [
                      ['all', 'All'],
                      ['reading', 'Reading'],
                      ['finished', 'Finished'],
                      ...(hasCloudOnly ? [['cloud', 'Not on this device']] : []),
                    ] as [Filter, string][]
                  ).map(([id, label]) => (
                    <button key={id} type="button" className={`pb-chip pb-press ${filter === id ? 'is-on' : ''}`} onClick={() => setFilter(id)}>
                      {label}
                    </button>
                  ))}
                </div>
                {!loaded ? null : books.length === 0 ? (
                  emptyState
                ) : libraryList.length === 0 ? (
                  <p className="text-center py-10 text-[15px]" style={{ color: 'var(--pb-fg-2)' }}>
                    No books here.
                  </p>
                ) : grid ? (
                  <div className="grid gap-x-4 gap-y-5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(140px, 42vw), 1fr))' }}>
                    {libraryList.map((b) => (
                      <React.Fragment key={b.hash}>{renderTile(b)}</React.Fragment>
                    ))}
                  </div>
                ) : (
                  <div className="pb-glass rounded-[24px] px-4 divide-y divide-[rgba(127,127,127,0.18)]">
                    {libraryList.map((b) => (
                      <React.Fragment key={b.hash}>{renderRow(b)}</React.Fragment>
                    ))}
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* ---------- floating tab bar ---------- */}
      <div className="absolute left-0 right-0 z-10 flex items-center justify-center gap-3 px-4" style={{ bottom: 'calc(env(safe-area-inset-bottom) + 14px)' }}>
        <div className="pb-glass pb-tabbar">
          {(
            [
              ['home', 'Home', <House key="h" className="w-[22px] h-[22px]" />],
              ['library', 'Library', <Library key="l" className="w-[22px] h-[22px]" />],
            ] as [Tab, string, React.ReactNode][]
          ).map(([id, label, icon]) => (
            <button key={id} type="button" className={`pb-tab pb-press ${tab === id ? 'is-on' : ''}`} onClick={() => setTab(id)}>
              {tab === id && <motion.span layoutId="pb-tab-bubble" className="pb-tab-bubble" transition={{ type: 'spring', stiffness: 480, damping: 34 }} />}
              {icon}
              {label}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => fileRef.current?.click()} aria-label="Add books" className="pb-glass pb-press w-[60px] h-[60px] rounded-full flex items-center justify-center" style={{ color: 'var(--pb-accent)' }}>
          <Plus className="w-7 h-7" strokeWidth={2.4} />
        </button>
      </div>

      {/* ---------- sort / view menu ---------- */}
      <AnimatePresence>
        {menuOpen && (
          <>
            <div className="absolute inset-0 z-20" onClick={() => setMenuOpen(false)} />
            <motion.div
              className="pb-glass pb-glass-strong absolute right-4 z-30 w-[240px] rounded-[22px] overflow-hidden py-1"
              style={{ top: 'calc(env(safe-area-inset-top) + 62px)', transformOrigin: 'top right' }}
              initial={{ opacity: 0, scale: 0.6 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.7 }}
              transition={{ type: 'spring', stiffness: 520, damping: 34 }}
            >
              {(
                [
                  ['grid', 'Grid', <LayoutGrid key="g" className="w-4 h-4" />],
                  ['list', 'List', <ListIcon key="l" className="w-4 h-4" />],
                ] as const
              ).map(([id, label, icon]) => (
                <button
                  key={id}
                  type="button"
                  className="pb-row pb-press justify-between"
                  onClick={() => {
                    setGrid(id === 'grid');
                    try {
                      localStorage.setItem(VIEW_KEY, id);
                    } catch {
                      // ignore
                    }
                  }}
                >
                  <span className="flex items-center gap-2.5">
                    {icon}
                    {label}
                  </span>
                  {(id === 'grid') === grid && <Check className="w-4 h-4" style={{ color: 'var(--pb-accent)' }} />}
                </button>
              ))}
              <div className="h-1.5" style={{ background: 'rgba(127,127,127,.12)' }} />
              {(
                [
                  ['recent', 'Recent'],
                  ['title', 'Title'],
                  ['author', 'Author'],
                ] as [Sort, string][]
              ).map(([id, label]) => (
                <button key={id} type="button" className="pb-row pb-press justify-between" onClick={() => setSort(id)}>
                  {label}
                  {sort === id && <Check className="w-4 h-4" style={{ color: 'var(--pb-accent)' }} />}
                </button>
              ))}
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* ---------- book action sheet ---------- */}
      <AnimatePresence>
        {(actionFor || infoFor) && (
          <>
            <motion.div
              className="absolute inset-0 z-20"
              style={{ background: 'rgba(0,0,0,.28)' }}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => {
                setActionFor(null);
                setInfoFor(null);
              }}
            />
            <motion.div
              className="pb-glass pb-glass-strong pb-sheet absolute left-1/2 z-30 w-[calc(100%-16px)] max-w-[480px]"
              style={{ bottom: 'calc(env(safe-area-inset-bottom) + 8px)', x: '-50%' }}
              initial={{ y: 60, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 60, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 420, damping: 36 }}
            >
              {(() => {
                const b = (actionFor || infoFor)!;
                return (
                  <>
                    <div className="flex items-center gap-3 p-4">
                      <Cover book={b} url={coverUrl(b)} className="w-[54px] shrink-0" />
                      <div className="min-w-0 flex-1">
                        <p className="font-bold truncate">{b.title}</p>
                        <p className="text-[13px] truncate" style={{ color: 'var(--pb-fg-2)' }}>
                          {b.author || 'Unknown author'}
                        </p>
                      </div>
                    </div>
                    {infoFor ? (
                      <div className="px-4 pb-4 text-[14px] space-y-1.5">
                        {[
                          ['Format', (b.format || '').toUpperCase()],
                          ['Size', b.sizeBytes ? sizeLabel(b.sizeBytes) : '—'],
                          ['Progress', `${Math.round(b.progress * 100)}%`],
                          ['Highlights', String(b.highlights.filter((h) => !h.d).length)],
                          ['Added', new Date(b.addedAt).toLocaleDateString()],
                          ['On this device', b.hasFile ? 'Yes' : 'No'],
                        ].map(([k, v]) => (
                          <div key={k} className="flex justify-between">
                            <span style={{ color: 'var(--pb-fg-2)' }}>{k}</span>
                            <span className="font-semibold">{v}</span>
                          </div>
                        ))}
                        <p className="text-[12px] pt-2" style={{ color: 'var(--pb-fg-2)' }}>
                          The file is stored only on this device. P2P keeps just the title, your place and highlights.
                        </p>
                      </div>
                    ) : (
                      <div className="pb-3">
                        {!b.hasFile && (
                          <button
                            type="button"
                            className="pb-row pb-press"
                            onClick={() => {
                              attachForRef.current = b;
                              setActionFor(null);
                              fileRef.current?.click();
                            }}
                          >
                            <FileUp className="w-[18px] h-[18px]" /> Add file from this device
                          </button>
                        )}
                        {b.status !== 'finished' ? (
                          <button type="button" className="pb-row pb-press" onClick={() => void markStatus(b, 'finished')}>
                            <CheckCircle2 className="w-[18px] h-[18px]" /> Mark as Finished
                          </button>
                        ) : (
                          <button type="button" className="pb-row pb-press" onClick={() => void markStatus(b, 'reading')}>
                            <BookOpen className="w-[18px] h-[18px]" /> Mark as Still Reading
                          </button>
                        )}
                        {b.progress > 0 && (
                          <button type="button" className="pb-row pb-press" onClick={() => void markStatus(b, 'new')}>
                            <RotateCcw className="w-[18px] h-[18px]" /> Start Over
                          </button>
                        )}
                        <button
                          type="button"
                          className="pb-row pb-press"
                          onClick={() => {
                            setInfoFor(b);
                            setActionFor(null);
                          }}
                        >
                          <Info className="w-[18px] h-[18px]" /> Book Info
                        </button>
                        {b.hasFile && (
                          <button type="button" className="pb-row pb-press" onClick={() => void removeDownload(b)}>
                            <CloudDownload className="w-[18px] h-[18px]" /> Remove from this device
                          </button>
                        )}
                        <button type="button" className="pb-row pb-press text-[#FF3B30]" onClick={() => void deleteEverywhere(b)}>
                          <Trash2 className="w-[18px] h-[18px]" /> Delete from Library
                        </button>
                      </div>
                    )}
                  </>
                );
              })()}
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {dragOver && (
        <div className="absolute inset-3 z-40 rounded-[32px] border-2 border-dashed border-[#0a84ff] flex items-center justify-center pointer-events-none" style={{ background: 'rgba(10,132,255,.08)' }}>
          <p className="pb-glass pb-pill px-5 py-3 font-semibold">Drop books to add them</p>
        </div>
      )}

      {/* ---------- reader ---------- */}
      {reading && (
        <BookReader
          key={reading.book.hash}
          uid={userId}
          book={reading.book}
          coverUrl={coverUrl(reading.book)}
          originRect={reading.rect}
          onClose={closeReader}
          showToast={showToast}
        />
      )}

      {/* ---------- toast ---------- */}
      <AnimatePresence>
        {toast && (
          <motion.div
            className="absolute left-1/2 z-[400] pb-glass pb-glass-strong pb-pill px-4 py-2.5 text-[14px] font-semibold max-w-[92vw] text-center"
            style={{ top: 'calc(env(safe-area-inset-top) + 64px)', x: '-50%', color: toast.type === 'error' ? '#FF3B30' : undefined }}
            initial={{ opacity: 0, y: -12, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10 }}
          >
            {toast.msg}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );

  return createPortal(content, document.body);
}
```


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `package.json`

**Edit 1** — in `package.json` replace this block:

```json
    "drizzle-kit": "^0.31.11",
    "eslint": "^10.15.0",
    "firebase": "^13.4.0",
    "lucide-react": "^0.546.0",
    "motion": "^12.23.24",
    "react": "^19.0.1",
    "react-dom": "^19.0.1",
    "tailwindcss": "^4.3.3",
```

with:

```json
    "drizzle-kit": "^0.31.11",
    "eslint": "^10.15.0",
    "firebase": "^13.4.0",
    "foliate-js": "1.0.1",
    "lucide-react": "^0.546.0",
    "motion": "^12.23.24",
    "pdfjs-dist": "6.5.438",
    "react": "^19.0.1",
    "react-dom": "^19.0.1",
    "tailwindcss": "^4.3.3",
```


### File: `vite.config.ts`

**Edit 2** — in `vite.config.ts` replace this block:

```ts
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/api\//, /^\/ws/, /^\/admin/, /^\/khuljasimsim/],
          runtimeCaching: [
            {
              urlPattern: ({ url }) => url.pathname.startsWith('/api/exclusives/asset/'),
              handler: 'CacheFirst',
```

with:

```ts
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/api\//, /^\/ws/, /^\/admin/, /^\/khuljasimsim/],
          runtimeCaching: [
            {
              // P2P Books: the PDF engine worker (1.2 MB) is cached on first use instead of precached.
              urlPattern: ({ url }) => url.pathname.startsWith('/assets/pdf.worker'),
              handler: 'CacheFirst',
              options: {
                cacheName: 'p2p-books-engine',
                expiration: { maxEntries: 4, maxAgeSeconds: 60 * 60 * 24 * 365 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
            {
              urlPattern: ({ url }) => url.pathname.startsWith('/api/exclusives/asset/'),
              handler: 'CacheFirst',
```

**Edit 3** — in `vite.config.ts` replace this block:

```ts
            if (id.includes('node_modules/firebase/') || id.includes('node_modules/@firebase/')) {
              return 'firebase';
            }
            return undefined;
          },
        },
```

with:

```ts
            if (id.includes('node_modules/firebase/') || id.includes('node_modules/@firebase/')) {
              return 'firebase';
            }
            // P2P Books reader engines: loaded only when a book is opened.
            if (id.includes('node_modules/pdfjs-dist/')) {
              return 'books-pdf';
            }
            return undefined;
          },
        },
```


### File: `src/db/schema.ts`

**Edit 4** — in `src/db/schema.ts` replace this block:

```ts
  sizeBytes: integer('size_bytes').notNull().default(0),
  createdAt: text('created_at').notNull(),
});


```

with:

```ts
  sizeBytes: integer('size_bytes').notNull().default(0),
  createdAt: text('created_at').notNull(),
});



// ----------------------------------------------------------------------------
// P2P Books: tiny per-user metadata only (book files stay on the user's device).
// One row per user + book content hash (title, position, highlights, bookmarks) and one
// '__prefs__' row with the reader settings. MUST stay listed here so publishing never drops it.
// Column types match server/books.ts (PG_DDL).
// ----------------------------------------------------------------------------
export const p2pBooks = pgTable(
  'p2p_books',
  {
    userId: text('user_id').notNull(),
    bookHash: text('book_hash').notNull(),
    title: text('title').notNull().default(''),
    author: text('author').notNull().default(''),
    format: text('format').notNull().default(''),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull().default(0),
    progress: real('progress').notNull().default(0),
    location: text('location'),
    chapter: text('chapter').notNull().default(''),
    status: text('status').notNull().default('new'),
    highlightsJson: text('highlights_json').notNull().default('[]'),
    bookmarksJson: text('bookmarks_json').notNull().default('[]'),
    settingsJson: text('settings_json'),
    addedAt: bigint('added_at', { mode: 'number' }).notNull().default(0),
    openedAt: bigint('opened_at', { mode: 'number' }).notNull().default(0),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull().default(0),
    deletedAt: bigint('deleted_at', { mode: 'number' }),
  },
  (table) => [primaryKey({ name: 'p2p_books_pkey', columns: [table.userId, table.bookHash] })]
);
```


### File: `server/routes.ts`

**Edit 5** — in `server/routes.ts` replace this block:

```ts
  notifyUserNewMessagePush,
  upsertPushSubscription,
} from './push.ts';
import {
  deleteFcmDeviceToken,
  deleteFcmTokensForDevice,
```

with:

```ts
  notifyUserNewMessagePush,
  upsertPushSubscription,
} from './push.ts';
import { createBooksRouter } from './books.ts';
import {
  deleteFcmDeviceToken,
  deleteFcmTokensForDevice,
```

**Edit 6** — in `server/routes.ts` replace this block:

```ts
  // ============================================================================
  // IMMERSION TRANSLATE (AI TRANSLATE EPUB STUDIO & TIMED ACCESS CODES)
  // ============================================================================
  router.use('/translate', createTranslateRouter());
  router.use('/khuljasimsim/translate', createKhuljasimsimTranslateRouter());

```

with:

```ts
  // ============================================================================
  // IMMERSION TRANSLATE (AI TRANSLATE EPUB STUDIO & TIMED ACCESS CODES)
  // ============================================================================
  // ============================================================================
  // P2P BOOKS (metadata only: name, position, highlights, reader settings)
  // ============================================================================
  router.use('/books', createBooksRouter());

  router.use('/translate', createTranslateRouter());
  router.use('/khuljasimsim/translate', createKhuljasimsimTranslateRouter());

```


### File: `server/ws.ts`

**Edit 7** — in `server/ws.ts` replace this block:

```ts
import { getPlatformConfig } from './config.ts';
import { isBlockedBetween, verifySessionToken, type SessionPayload } from './auth.ts';
import { persistCallLogToCloud, persistMessageToCloud } from './cloudSync.ts';
import {
  MAX_OPEN_WS_CONNECTIONS,
  decrementOpenWsCount,
```

with:

```ts
import { getPlatformConfig } from './config.ts';
import { isBlockedBetween, verifySessionToken, type SessionPayload } from './auth.ts';
import { persistCallLogToCloud, persistMessageToCloud } from './cloudSync.ts';
import { clearUserReading } from './books.ts';
import {
  MAX_OPEN_WS_CONNECTIONS,
  decrementOpenWsCount,
```

**Edit 8** — in `server/ws.ts` replace this block:

```ts
      }
    }

    broadcastPresence(userId, true);
    ws.send(JSON.stringify({ event: 'ws:ready', data: { userId, connectedAt: now } }));

```

with:

```ts
      }
    }

    // P2P Books: a live socket means the user is no longer in reading mode (pushes resume).
    clearUserReading(userId);
    broadcastPresence(userId, true);
    ws.send(JSON.stringify({ event: 'ws:ready', data: { userId, connectedAt: now } }));

```


### File: `server/push.ts`

**Edit 9** — in `server/push.ts` replace this block:

```ts
  removePushSubscriptionsForDeviceFromCloud,
} from './cloudSync.ts';
import { getFcmDeviceIdsForUser, hasActiveFcmTokensForUser, sendFcmPushToUser } from './fcm.ts';

export interface VapidKeyConfig {
  publicKey: string;
```

with:

```ts
  removePushSubscriptionsForDeviceFromCloud,
} from './cloudSync.ts';
import { getFcmDeviceIdsForUser, hasActiveFcmTokensForUser, sendFcmPushToUser } from './fcm.ts';
import { isUserReading } from './books.ts';

export interface VapidKeyConfig {
  publicKey: string;
```

**Edit 10** — in `server/push.ts` replace this block:

```ts
    fcmOnly?: boolean;
  }
): Promise<{ sent: number; removed: number }> {
  const skipWebPush = Boolean(opts?.fcmOnly || payload.silent || payload.type === 'message_update');
  const rows = skipWebPush
    ? []
```

with:

```ts
    fcmOnly?: boolean;
  }
): Promise<{ sent: number; removed: number }> {
  // P2P Books reading mode: the user is reading offline — nothing is pushed (no messages, no calls).
  // Everything is still stored and syncs as soon as the book is closed.
  if (isUserReading(userId)) return { sent: 0, removed: 0 };
  const skipWebPush = Boolean(opts?.fcmOnly || payload.silent || payload.type === 'message_update');
  const rows = skipWebPush
    ? []
```


### File: `src/context/AuthContext.tsx`

**Edit 11** — in `src/context/AuthContext.tsx` replace this block:

```tsx
  UserProfile,
} from '../types/index.ts';
import { apiRequest, getAuthToken, setAuthToken } from '../lib/api.ts';
import {
  clearCryptoSessionCaches,
  clearDeviceKeyHistory,
```

with:

```tsx
  UserProfile,
} from '../types/index.ts';
import { apiRequest, getAuthToken, setAuthToken } from '../lib/api.ts';
import { isReadingPaused, onReadingModeChange } from '../lib/books/readingMode.ts';
import {
  clearCryptoSessionCaches,
  clearDeviceKeyHistory,
```

**Edit 12** — in `src/context/AuthContext.tsx` replace this block:

```tsx
  }, []);

  const syncMeteredRealtime = useCallback(async () => {
    const activeUser = userRef.current;
    const token = getAuthToken();
    if (!activeUser || !token) {
```

with:

```tsx
  }, []);

  const syncMeteredRealtime = useCallback(async () => {
    // P2P Books reading mode: stay fully offline until the book is closed.
    if (isReadingPaused()) {
      disconnectMeteredRealtime(null);
      return;
    }
    const activeUser = userRef.current;
    const token = getAuthToken();
    if (!activeUser || !token) {
```

**Edit 13** — in `src/context/AuthContext.tsx` replace this block:

```tsx

  const connectWs = useCallback(
    (token: string) => {
      if (
        wsRef.current &&
        (wsRef.current.readyState === WebSocket.OPEN ||
```

with:

```tsx

  const connectWs = useCallback(
    (token: string) => {
      // P2P Books reading mode: no socket while a book is open (reconnects on close).
      if (isReadingPaused()) return;
      if (
        wsRef.current &&
        (wsRef.current.readyState === WebSocket.OPEN ||
```

**Edit 14** — in `src/context/AuthContext.tsx` replace this block:

```tsx
  useEffect(() => {
    void refreshPlatformStatus();
    const handleResume = () => {
      void refreshPlatformStatus();
      const current = getAuthToken();
      if (current) {
```

with:

```tsx
  useEffect(() => {
    void refreshPlatformStatus();
    const handleResume = () => {
      if (isReadingPaused()) return;
      void refreshPlatformStatus();
      const current = getAuthToken();
      if (current) {
```

**Edit 15** — in `src/context/AuthContext.tsx` replace this block:

```tsx
    };
  }, [disconnectMeteredRealtime, disconnectWs, refreshPlatformStatus]);

  // Background session validation without blocking initial render when cached shell exists
  useEffect(() => {
    let active = true;
```

with:

```tsx
    };
  }, [disconnectMeteredRealtime, disconnectWs, refreshPlatformStatus]);

  // P2P Books: opening a book closes every realtime connection; closing it fires `online`,
  // which runs handleResume above (instant reconnect + chat sync).
  useEffect(
    () =>
      onReadingModeChange((paused) => {
        if (!paused) return;
        disconnectWs();
        disconnectMeteredRealtime(null);
      }),
    [disconnectMeteredRealtime, disconnectWs]
  );

  // Background session validation without blocking initial render when cached shell exists
  useEffect(() => {
    let active = true;
```


### File: `src/components/ChatWorkspace.tsx`

**Edit 16** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
import { RichEmojiText } from './RichEmojiText.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { SaleCalculator } from './SaleCalculator.tsx';
import { SwipeableChatRow, type ChatRowSwipeSide } from './SwipeableChatRow.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';
import {
```

with:

```tsx
import { RichEmojiText } from './RichEmojiText.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { SaleCalculator } from './SaleCalculator.tsx';
import { OPEN_BOOKS_EVENT } from '../lib/books/bookSync.ts';

const P2PBooks = React.lazy(() => import('./books/P2PBooks.tsx'));
import { SwipeableChatRow, type ChatRowSwipeSide } from './SwipeableChatRow.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';
import {
```

**Edit 17** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
  const [contactMenuOpen, setContactMenuOpen] = useState(false);
  const [mediaModalOpen, setMediaModalOpen] = useState(false);
  const [saleCalculatorOpen, setSaleCalculatorOpen] = useState(false);
  const [mikoCallConfirmOpen, setMikoCallConfirmOpen] = useState(false);
  const [mikoCallStatus, setMikoCallStatus] = useState<MikoCallStatus | null>(null);
  const [loadingMikoCallStatus, setLoadingMikoCallStatus] = useState(false);
```

with:

```tsx
  const [contactMenuOpen, setContactMenuOpen] = useState(false);
  const [mediaModalOpen, setMediaModalOpen] = useState(false);
  const [saleCalculatorOpen, setSaleCalculatorOpen] = useState(false);
  const [booksOpen, setBooksOpen] = useState(false);
  const [mikoCallConfirmOpen, setMikoCallConfirmOpen] = useState(false);
  const [mikoCallStatus, setMikoCallStatus] = useState<MikoCallStatus | null>(null);
  const [loadingMikoCallStatus, setLoadingMikoCallStatus] = useState(false);
```

**Edit 18** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
    setConfirmState((s) => ({ ...s, open: false }))
  );
  useBackHandler('cw-sale-calculator', saleCalculatorOpen, () => setSaleCalculatorOpen(false));

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
```

with:

```tsx
    setConfirmState((s) => ({ ...s, open: false }))
  );
  useBackHandler('cw-sale-calculator', saleCalculatorOpen, () => setSaleCalculatorOpen(false));
  // P2P Books: "Open in P2P Books" (AI Translate Studio) asks the library to open.
  // Reading is fully offline (no socket, no calls), so a book can't be opened during a call.
  const activeCallRef = useRef(false);
  activeCallRef.current = Boolean(activeCall);
  useEffect(() => {
    if (activeCall) setBooksOpen(false);
  }, [activeCall]);
  const openBooks = useCallback(() => {
    if (activeCallRef.current) {
      showToast('Finish the call to open P2P Books.', 'info');
      return;
    }
    setBooksOpen(true);
  }, [showToast]);
  useEffect(() => {
    window.addEventListener(OPEN_BOOKS_EVENT, openBooks);
    return () => window.removeEventListener(OPEN_BOOKS_EVENT, openBooks);
  }, [openBooks]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
```

**Edit 19** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
                >
                  <Calculator className="w-[18px] h-[18px]" />
                </button>
                <button
                  type="button"
                  onClick={() => setNewChatOpen(true)}
```

with:

```tsx
                >
                  <Calculator className="w-[18px] h-[18px]" />
                </button>
                <button
                  type="button"
                  onClick={openBooks}
                  title="P2P Books"
                  aria-label="Open P2P Books"
                  className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-800 dark:text-white active:scale-95 transition-transform"
                >
                  <BookOpen className="w-[18px] h-[18px]" />
                </button>
                <button
                  type="button"
                  onClick={() => setNewChatOpen(true)}
```

**Edit 20** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
        }}
      />

      {saleCalculatorOpen && (
        <SaleCalculator onClose={() => setSaleCalculatorOpen(false)} />
      )}
```

with:

```tsx
        }}
      />

      {booksOpen && user?.id && (
        <React.Suspense fallback={null}>
          <P2PBooks userId={user.id} onClose={() => setBooksOpen(false)} />
        </React.Suspense>
      )}

      {saleCalculatorOpen && (
        <SaleCalculator onClose={() => setSaleCalculatorOpen(false)} />
      )}
```

**Edit 21** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
              mediaModalOpen ||
              safetyModalOpen ||
              clearScopeTarget ||
              lockModalState.open
          )}
        />
      )}
```

with:

```tsx
              mediaModalOpen ||
              safetyModalOpen ||
              clearScopeTarget ||
              lockModalState.open ||
              booksOpen
          )}
        />
      )}
```


### File: `src/components/AITranslateStudio.tsx`

**Edit 22** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
import { getAuthToken, notifyRateLimited, parseRetryAfterHeader } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';
import { useBackHandler } from '../hooks/useBackHandler.ts';

export type SupportedLanguage =
  | 'English'
```

with:

```tsx
import { getAuthToken, notifyRateLimited, parseRetryAfterHeader } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';
import { useBackHandler } from '../hooks/useBackHandler.ts';
import { requestOpenInBooks } from '../lib/books/bookSync.ts';

export type SupportedLanguage =
  | 'English'
```

**Edit 23** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
    }
  };

  const handleCopyDownloadLink = async (job: TranslateJob) => {
    const dlPath = job.cloudBackup?.downloadUrl;
    if (!dlPath || job.cloudBackup?.expired) {
```

with:

```tsx
    }
  };

  const [openingInBooksId, setOpeningInBooksId] = useState<string | null>(null);
  const handleOpenInBooks = async (job: TranslateJob) => {
    if (openingInBooksId) return;
    setOpeningInBooksId(job.id);
    try {
      const href = job.cloudBackup?.downloadUrl || `/api/translate/jobs/${job.id}/download`;
      const headers = new Headers({ 'X-Requested-With': 'XMLHttpRequest' });
      const token = getAuthToken();
      if (token) headers.set('Authorization', `Bearer ${token}`);
      const res = await fetch(href, { headers, credentials: 'include' });
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      const blob = await res.blob();
      const safeTitle = (job.title || 'Translated book').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 120) || 'Translated book';
      const file = new File([blob], `${safeTitle}.epub`, { type: 'application/epub+zip' });
      requestOpenInBooks(file, 'translate');
    } catch (err) {
      showToast(err instanceof Error ? `Could not open in P2P Books: ${err.message}` : 'Could not open in P2P Books.', 'error');
    } finally {
      setOpeningInBooksId(null);
    }
  };

  const handleCopyDownloadLink = async (job: TranslateJob) => {
    const dlPath = job.cloudBackup?.downloadUrl;
    if (!dlPath || job.cloudBackup?.expired) {
```

**Edit 24** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
                          <Download className="w-4 h-4" />
                          Download .epub
                        </a>
                        {activeJob.cloudBackup?.downloadUrl && (
                          <button
                            type="button"
```

with:

```tsx
                          <Download className="w-4 h-4" />
                          Download .epub
                        </a>
                        <button
                          type="button"
                          disabled={openingInBooksId === activeJob.id}
                          onClick={() => void handleOpenInBooks(activeJob)}
                          className="px-4 py-2.5 rounded-full ios-glass-btn text-xs sm:text-sm font-semibold text-slate-800 dark:text-white inline-flex items-center gap-1.5 whitespace-nowrap min-h-[42px] disabled:opacity-60 active:scale-97 transition-all"
                        >
                          {openingInBooksId === activeJob.id ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <BookOpen className="w-4 h-4 text-[#0A84FF]" />
                          )}
                          Open in P2P Books
                        </button>
                        {activeJob.cloudBackup?.downloadUrl && (
                          <button
                            type="button"
```

**Edit 25** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
                              )}
                            </button>
                          )}
                          {canDownload && (
                            <a
                              href={dlHref}
```

with:

```tsx
                              )}
                            </button>
                          )}
                          {canDownload && (
                            <button
                              type="button"
                              disabled={openingInBooksId === job.id}
                              onClick={() => void handleOpenInBooks(job)}
                              className="w-8 h-8 rounded-full hover:bg-[#0A84FF]/12 flex items-center justify-center text-[#0A84FF] disabled:opacity-60"
                              title="Open in P2P Books"
                              aria-label={`Open ${job.title} in P2P Books`}
                            >
                              {openingInBooksId === job.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <BookOpen className="w-4 h-4" />}
                            </button>
                          )}
                          {canDownload && (
                            <a
                              href={dlHref}
```


---

## Checks after applying
- `npm install` then `npm run lint` (tsc --noEmit) passes.
- `package.json` devDependencies contain `"foliate-js": "1.0.1"` and `"pdfjs-dist": "6.5.438"`.
- These files exist: `server/books.ts`, `src/lib/books/` (readingMode, bookStore, bookFormats, pdfBook, bookSync), `src/components/books/` (P2PBooks, BookReader, readerThemes, books.css) and `src/types/foliate.d.ts`.
- `src/db/schema.ts` ends with `export const p2pBooks = pgTable('p2p_books', …)`. Keep it there.
- `server/routes.ts` has `router.use('/books', createBooksRouter());`.
- After publishing:
  1. In Chats, tap the open-book icon next to the calculator, then **+**, and add an EPUB or PDF.
  2. Open it, read a few pages and close it. The chat socket reconnects immediately and new messages appear.
  3. On another device, add the same file. It resumes at the same page with the same highlights.
  4. In AI Translate Studio, open a completed book and tap **Open in P2P Books**.
