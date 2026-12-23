import { onCryptoSessionCleared } from './crypto.ts';
import { registerPlaintextIndexHooks, type PlaintextIndexMeta } from './plaintextStore.ts';

const DB_NAME = 'p2p_search_v1';
const DB_VERSION = 1;
const STORE_NAME = 'entries';
export const SEARCH_MAX_ROWS_PER_USER = 4000;
const MAX_TOKENS_PER_ENTRY = 96;
const MAX_TOKEN_LEN = 48;

interface SearchEntryRow {
  key: string;
  userId: string;
  messageId: string;
  conversationId: string;
  cacheKey: string;
  senderId: string;
  ts: number;
  tokens: string[];
}

export interface LocalSearchHit {
  messageId: string;
  conversationId: string;
  cacheKey: string;
  ts: number;
}

const WORD_OR_EMOJI_RE = /[\p{L}\p{N}]+|\p{Extended_Pictographic}/gu;

/** Tokenises text for prefix search while preserving Urdu/Arabic/Unicode letters and emoji. */
export function tokenizeForSearch(text: string): string[] {
  if (!text) return [];
  const lower = text.toLowerCase();
  const raw = lower.match(WORD_OR_EMOJI_RE);
  if (!raw || raw.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tok of raw) {
    const clean = tok.length > MAX_TOKEN_LEN ? tok.slice(0, MAX_TOKEN_LEN) : tok;
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= MAX_TOKENS_PER_ENTRY) break;
  }
  return out;
}

let dbPromise: Promise<IDBDatabase> | null = null;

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
        store.createIndex('by_user', 'userId', { unique: false });
        store.createIndex('by_user_ts', ['userId', 'ts'], { unique: false });
        store.createIndex('by_conv', ['userId', 'conversationId'], { unique: false });
        store.createIndex('by_token', 'tokens', { unique: false, multiEntry: true });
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

export async function indexMessage(
  userId: string,
  messageId: string,
  cacheKey: string,
  plaintext: string,
  meta?: PlaintextIndexMeta
): Promise<void> {
  if (!userId || !messageId || !hasIndexedDb()) return;
  const tokens = tokenizeForSearch(plaintext);
  if (tokens.length === 0) return;

  const parsedTs =
    typeof meta?.createdAt === 'number'
      ? meta.createdAt
      : meta?.createdAt
        ? Date.parse(meta.createdAt)
        : NaN;
  const ts = Number.isFinite(parsedTs) ? parsedTs : Date.now();
  const row: SearchEntryRow = {
    key: `${userId}:${messageId}`,
    userId,
    messageId,
    conversationId: meta?.conversationId || '',
    cacheKey,
    senderId: meta?.senderId || '',
    ts,
    tokens,
  };

  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(row);

      const userTsIdx = store.index('by_user_ts');
      const range = IDBKeyRange.bound([userId, -Infinity], [userId, Infinity]);
      const countReq = userTsIdx.count(range);
      countReq.onsuccess = () => {
        let extra = countReq.result - SEARCH_MAX_ROWS_PER_USER;
        if (extra <= 0) return;
        const cursorReq = userTsIdx.openKeyCursor(range);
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
    });
  } catch {
    // Non-fatal
  }
}

export async function removeIndexedMessage(userId: string, messageId: string): Promise<void> {
  if (!userId || !messageId || !hasIndexedDb()) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(`${userId}:${messageId}`);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Non-fatal
  }
}

export async function searchLocalMessages(
  userId: string,
  query: string,
  opts?: { conversationId?: string; limit?: number }
): Promise<LocalSearchHit[]> {
  if (!userId || !hasIndexedDb()) return [];
  const terms = tokenizeForSearch(query);
  if (terms.length === 0) return [];
  const limit = opts?.limit ?? 40;
  const targetConv = opts?.conversationId || '';

  // Use the longest token as the primary index prefix scan for higher selectivity.
  const primary = terms.reduce((best, cur) => (cur.length > best.length ? cur : best), terms[0]);
  const others = terms.filter((t) => t !== primary);

  try {
    const db = await openDb();
    const matches = await new Promise<SearchEntryRow[]>((resolve) => {
      const out: SearchEntryRow[] = [];
      const seenKeys = new Set<string>();
      const tx = db.transaction(STORE_NAME, 'readonly');
      const idx = tx.objectStore(STORE_NAME).index('by_token');
      const range = IDBKeyRange.bound(primary, `${primary}\uffff`);
      const req = idx.openCursor(range);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        const row = cursor.value as SearchEntryRow | undefined;
        if (
          row &&
          row.userId === userId &&
          !seenKeys.has(row.key) &&
          (!targetConv || row.conversationId === targetConv)
        ) {
          seenKeys.add(row.key);
          const hasAll =
            others.length === 0 ||
            others.every((term) => row.tokens.some((tok) => tok.startsWith(term)));
          if (hasAll) {
            out.push(row);
          }
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => resolve([]);
      tx.onabort = () => resolve([]);
    });

    matches.sort((a, b) => b.ts - a.ts);
    return matches.slice(0, limit).map((r) => ({
      messageId: r.messageId,
      conversationId: r.conversationId,
      cacheKey: r.cacheKey,
      ts: r.ts,
    }));
  } catch {
    return [];
  }
}

export async function clearSearchIndex(): Promise<void> {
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
    // Non-fatal
  }
}

registerPlaintextIndexHooks(
  (userId, messageId, cacheKey, plaintext, meta) => {
    void indexMessage(userId, messageId, cacheKey, plaintext, meta);
  },
  (userId, messageId) => {
    void removeIndexedMessage(userId, messageId);
  }
);

onCryptoSessionCleared(() => {
  void clearSearchIndex();
});
