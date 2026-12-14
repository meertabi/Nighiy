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
  /** detected language of the book (device only; picks the automatic reading font) */
  lang?: string;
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
