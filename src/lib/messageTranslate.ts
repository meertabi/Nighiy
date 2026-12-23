import { apiRequest } from './api.ts';
import { onCryptoSessionCleared } from './crypto.ts';

const DB_NAME = 'p2p_translations_v1';
const DB_VERSION = 1;
const STORE_NAME = 'items';
const MAX_TRANSLATION_CHARS = 4000;
const MAX_ROWS_PER_USER = 2000;
const IDB_TIMEOUT_MS = 1500;
const TRANSLATE_REQUEST_TIMEOUT_MS = 36000;

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, ms);
    promise.then(
      (value) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(value);
        }
      },
      () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallback);
        }
      }
    );
  });
}

export interface CachedTranslation {
  text: string;
  detected: string;
  to: string;
  savedAt: number;
}

interface StoredTranslationRow extends CachedTranslation {
  key: string;
  userId: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;
const memoryCache = new Map<string, CachedTranslation>();

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!hasIndexedDb()) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        store.createIndex('by_user_saved', ['userId', 'savedAt'], { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

export function getDefaultTranslateTarget(): string {
  if (typeof navigator === 'undefined') return 'English';
  const raw = (navigator.language || 'en').trim();
  const base = raw.split('-')[0].toLowerCase();
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
      const dn = new Intl.DisplayNames(['en'], { type: 'language' });
      const label = dn.of(base);
      if (label && label !== base) return label;
    }
  } catch {
    // Fallback below
  }
  return raw || 'English';
}

async function makeCacheKey(userId: string, text: string, targetLang: string): Promise<string> {
  const input = `${text}\0${targetLang.trim().toLowerCase()}`;
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
    const bytes = new Uint8Array(buf);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return `${userId}:${hex}`;
  }
  // Minimal deterministic fallback for non-secure test contexts
  let h1 = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h1 ^= input.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193);
  }
  return `${userId}:fnv-${(h1 >>> 0).toString(16)}-${input.length}`;
}

export async function getCachedTranslation(
  userId: string,
  text: string,
  targetLang: string = getDefaultTranslateTarget()
): Promise<CachedTranslation | null> {
  const clean = text.trim();
  if (!userId || !clean || clean.length > MAX_TRANSLATION_CHARS) return null;
  const key = await makeCacheKey(userId, clean, targetLang);
  const mem = memoryCache.get(key);
  if (mem) return mem;
  if (!hasIndexedDb()) return null;
  try {
    const db = await withTimeout(openDb(), IDB_TIMEOUT_MS, null);
    if (!db) return null;
    const row = await withTimeout<StoredTranslationRow | undefined>(
      new Promise<StoredTranslationRow | undefined>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = () => resolve(req.result as StoredTranslationRow | undefined);
        req.onerror = () => resolve(undefined);
      }),
      IDB_TIMEOUT_MS,
      undefined
    );
    if (!row || typeof row.text !== 'string') return null;
    const hit: CachedTranslation = {
      text: row.text,
      detected: row.detected || 'auto',
      to: row.to || targetLang,
      savedAt: row.savedAt || Date.now(),
    };
    memoryCache.set(key, hit);
    return hit;
  } catch {
    return null;
  }
}

async function saveCachedTranslation(
  userId: string,
  key: string,
  value: CachedTranslation
): Promise<void> {
  memoryCache.set(key, value);
  if (!hasIndexedDb()) return;
  try {
    const db = await withTimeout(openDb(), IDB_TIMEOUT_MS, null);
    if (!db) return;
    await withTimeout<void>(
      new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.put({ key, userId, ...value } satisfies StoredTranslationRow);

        // Trim oldest rows per user to keep device storage bounded
        const idx = store.index('by_user_saved');
        const range = IDBKeyRange.bound([userId, -Infinity], [userId, Infinity]);
        const countReq = idx.count(range);
        countReq.onsuccess = () => {
          let extra = countReq.result - MAX_ROWS_PER_USER;
          if (extra <= 0) return;
          const cursorReq = idx.openKeyCursor(range);
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (!cursor || extra <= 0) return;
            store.delete(cursor.primaryKey);
            extra -= 1;
            cursor.continue();
          };
        };

        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      }),
      IDB_TIMEOUT_MS,
      undefined
    );
  } catch {
    // Cache failure is non-fatal
  }
}

export async function translateMessage(
  userId: string,
  text: string,
  targetLang: string = getDefaultTranslateTarget()
): Promise<CachedTranslation> {
  const clean = text.trim();
  if (!clean) {
    throw new Error('Nothing to translate.');
  }
  if (clean.length > MAX_TRANSLATION_CHARS) {
    throw new Error(`Message is too long to translate (max ${MAX_TRANSLATION_CHARS} characters).`);
  }

  const cached = await getCachedTranslation(userId, clean, targetLang);
  if (cached) return cached;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), TRANSLATE_REQUEST_TIMEOUT_MS);
  let res: { text: string; detected?: string };
  try {
    res = await apiRequest<{ text: string; detected?: string }>('/translate', {
      method: 'POST',
      body: JSON.stringify({ text: clean, to: targetLang }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Translation timed out. Please try again.');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }

  if (!res || typeof res.text !== 'string' || !res.text.trim()) {
    throw new Error('Translation returned empty text.');
  }

  const entry: CachedTranslation = {
    text: res.text.trim(),
    detected: typeof res.detected === 'string' && res.detected.trim() ? res.detected.trim() : 'auto',
    to: targetLang,
    savedAt: Date.now(),
  };

  if (userId) {
    const key = await makeCacheKey(userId, clean, targetLang);
    void saveCachedTranslation(userId, key, entry);
  }
  return entry;
}

export async function clearTranslationCache(): Promise<void> {
  memoryCache.clear();
  if (!hasIndexedDb()) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Ignore cleanup errors
  }
}

onCryptoSessionCleared(() => {
  void clearTranslationCache();
});
