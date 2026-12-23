/**
 * On-device plaintext cache.
 *
 * Why: every message is decrypted with an RSA unwrap plus an AES step, and a message that could
 * have come from several key generations makes the code try each candidate pair. On a cold start
 * that cost is paid again for the whole visible history, which is why old messages used to appear
 * seconds late.
 *
 * What is stored: the decrypted text and attachment metadata, sealed with an AES-GCM key that is
 * generated on this device as NON-EXTRACTABLE and kept in IndexedDB. The key never leaves the
 * device and cannot be read back by scripts, so a raw copy of the database shows no readable
 * message text. The cache is wiped on logout / account switch (see crypto.ts session clearing).
 *
 * Every call is best-effort: a miss, a quota error or an unsupported browser just means the normal
 * decryption path runs, so nothing here can break a chat.
 */
import type { EncryptedAttachmentMeta } from '../types/index.ts';

const DB_NAME = 'p2p_plaintext_v1';
const DB_VERSION = 1;
const MESSAGES = 'messages';
const KEYS = 'keys';
const DEVICE_KEY_ID = 'device';
/** Rows kept before the oldest are dropped (a few MB at most). */
export const PLAINTEXT_MAX_ROWS = 4000;

export interface CachedPlaintext {
  plaintext: string;
  attachmentMeta?: EncryptedAttachmentMeta;
  meta?: PlaintextIndexMeta;
}

export interface DecryptedPlaintextEntry {
  cacheKey: string;
  messageId: string;
  value: CachedPlaintext;
  meta?: PlaintextIndexMeta;
  lastUsedAt: number;
}

export interface PlaintextIndexMeta {
  conversationId?: string;
  senderId?: string;
  createdAt?: string | number;
}

interface PlaintextRow {
  key: string;
  userId: string;
  messageId: string;
  iv: Uint8Array;
  payload: ArrayBuffer;
  lastUsedAt: number;
}

type IndexHook = (
  userId: string,
  messageId: string,
  cacheKey: string,
  plaintext: string,
  meta: PlaintextIndexMeta
) => void;

type IndexPurgeHook = (userId: string, messageId: string) => void;

let indexWriteHook: IndexHook | null = null;
let indexPurgeHook: IndexPurgeHook | null = null;

/** Registered by searchIndex.ts so writes update the local prefix index in the same pass. */
export function registerPlaintextIndexHooks(onWrite: IndexHook, onPurge: IndexPurgeHook): void {
  indexWriteHook = onWrite;
  indexPurgeHook = onPurge;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
let keyPromise: Promise<CryptoKey | null> | null = null;
let writesSinceTrim = 0;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(MESSAGES)) {
          const store = db.createObjectStore(MESSAGES, { keyPath: 'key' });
          store.createIndex('by_user', 'userId');
          store.createIndex('by_message', 'messageId');
        }
        if (!db.objectStoreNames.contains(KEYS)) db.createObjectStore(KEYS, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
}

/** Device-bound AES-GCM key; non-extractable, so it cannot be exported by any script. */
function deviceKey(userId: string): Promise<CryptoKey | null> {
  if (keyPromise) return keyPromise;
  const keyId = userId ? `${DEVICE_KEY_ID}:${userId}` : DEVICE_KEY_ID;
  void keyId;
  keyPromise = (async () => {
    try {
      if (typeof crypto === 'undefined' || !crypto.subtle) return null;
      const db = await openDb();
      if (!db) return null;
      const existing = await new Promise<{ id: string; key: CryptoKey } | undefined>((resolve) => {
        try {
          const req = db.transaction(KEYS, 'readonly').objectStore(KEYS).get(DEVICE_KEY_ID);
          req.onsuccess = () => resolve(req.result as { id: string; key: CryptoKey } | undefined);
          req.onerror = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      });
      if (existing?.key) return existing.key;
      const created = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
        'encrypt',
        'decrypt',
      ]);
      const tx = db.transaction(KEYS, 'readwrite');
      tx.objectStore(KEYS).put({ id: DEVICE_KEY_ID, key: created });
      await txDone(tx);
      return created;
    } catch {
      return null;
    }
  })();
  return keyPromise;
}

function rowKey(userId: string, cacheKey: string): string {
  return `${userId}:${cacheKey}`;
}

/**
 * Load the decrypted text of many messages in ONE transaction.
 * Returns a map of cacheKey -> decrypted value for the rows that exist and decrypt cleanly.
 */
export async function loadPlaintextBatch(
  userId: string,
  cacheKeys: string[]
): Promise<Map<string, CachedPlaintext>> {
  const out = new Map<string, CachedPlaintext>();
  if (!userId || cacheKeys.length === 0) return out;
  try {
    const db = await openDb();
    const key = await deviceKey(userId);
    if (!db || !key) return out;
    // Read only the requested keys in one transaction: a chat opens with ~80 messages while the
    // store can hold thousands, and a full user scan would move megabytes for nothing.
    const rows = await new Promise<PlaintextRow[]>((resolve) => {
      try {
        const store = db.transaction(MESSAGES, 'readonly').objectStore(MESSAGES);
        const collected: PlaintextRow[] = [];
        let pending = cacheKeys.length;
        const settle = () => {
          pending -= 1;
          if (pending === 0) resolve(collected);
        };
        for (const k of cacheKeys) {
          const req = store.get(rowKey(userId, k));
          req.onsuccess = () => {
            if (req.result) collected.push(req.result as PlaintextRow);
            settle();
          };
          req.onerror = () => settle();
        }
      } catch {
        resolve([]);
      }
    });
    await Promise.all(
      rows.map(async (row) => {
        try {
          const plain = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: new Uint8Array(row.iv) },
            key,
            row.payload
          );
          const value = JSON.parse(new TextDecoder().decode(plain)) as CachedPlaintext;
          if (typeof value?.plaintext !== 'string') return;
          out.set(row.key.slice(userId.length + 1), value);
        } catch {
          // A row written with an older key: ignore it, normal decryption still runs.
        }
      })
    );
  } catch {
    // Cache is optional.
  }
  return out;
}

/**
 * Load and decrypt all cached rows for one user in a single readonly transaction.
 * Used by the in-memory search index so no plaintext words are ever persisted in IndexedDB.
 */
export async function loadAllPlaintextEntries(userId: string): Promise<DecryptedPlaintextEntry[]> {
  if (!userId) return [];
  try {
    const db = await openDb();
    const key = await deviceKey(userId);
    if (!db || !key) return [];
    const rows = await new Promise<PlaintextRow[]>((resolve) => {
      try {
        const req = db
          .transaction(MESSAGES, 'readonly')
          .objectStore(MESSAGES)
          .index('by_user')
          .getAll(userId);
        req.onsuccess = () => resolve((req.result as PlaintextRow[]) || []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
    const out: DecryptedPlaintextEntry[] = [];
    await Promise.all(
      rows.map(async (row) => {
        try {
          const plain = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: new Uint8Array(row.iv) },
            key,
            row.payload
          );
          const value = JSON.parse(new TextDecoder().decode(plain)) as CachedPlaintext;
          if (typeof value?.plaintext !== 'string') return;
          out.push({
            cacheKey: row.key.slice(userId.length + 1),
            messageId: row.messageId,
            value,
            meta: value.meta,
            lastUsedAt: row.lastUsedAt || 0,
          });
        } catch {
          // Ignore rows written with a previous device key.
        }
      })
    );
    return out;
  } catch {
    return [];
  }
}

/** Seal one decrypted message and store it. Fire-and-forget; never throws. */
export async function savePlaintext(
  userId: string,
  cacheKey: string,
  messageId: string,
  value: CachedPlaintext,
  meta?: PlaintextIndexMeta
): Promise<void> {
  if (!userId || !cacheKey || typeof value?.plaintext !== 'string') return;
  try {
    const db = await openDb();
    const key = await deviceKey(userId);
    if (!db || !key) return;
    const sealed: CachedPlaintext = meta ? { ...value, meta } : value;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = new TextEncoder().encode(JSON.stringify(sealed));
    const payload = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
    const tx = db.transaction(MESSAGES, 'readwrite');
    tx.objectStore(MESSAGES).put({
      key: rowKey(userId, cacheKey),
      userId,
      messageId,
      iv,
      payload,
      lastUsedAt: Date.now(),
    } satisfies PlaintextRow);
    await txDone(tx);
    if (meta && indexWriteHook) {
      try {
        indexWriteHook(userId, messageId, cacheKey, value.plaintext, meta);
      } catch {
        // Optional search index hook
      }
    }
    writesSinceTrim += 1;
    if (writesSinceTrim >= 50) {
      writesSinceTrim = 0;
      void trim(userId);
    }
  } catch {
    // Quota or private mode: the chat still works, just slower next time.
  }
}

/** Drop the oldest rows once the cache grows past PLAINTEXT_MAX_ROWS. */
async function trim(userId: string): Promise<void> {
  try {
    const db = await openDb();
    if (!db) return;
    const rows = await new Promise<PlaintextRow[]>((resolve) => {
      try {
        const req = db
          .transaction(MESSAGES, 'readonly')
          .objectStore(MESSAGES)
          .index('by_user')
          .getAll(userId);
        req.onsuccess = () => resolve((req.result as PlaintextRow[]) || []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
    if (rows.length <= PLAINTEXT_MAX_ROWS) return;
    const stale = rows
      .sort((a, b) => (a.lastUsedAt || 0) - (b.lastUsedAt || 0))
      .slice(0, rows.length - PLAINTEXT_MAX_ROWS);
    const tx = db.transaction(MESSAGES, 'readwrite');
    const store = tx.objectStore(MESSAGES);
    for (const row of stale) store.delete(row.key);
    await txDone(tx);
  } catch {
    // Optional.
  }
}

/** Remove every stored copy of one message (deleted-for-everyone, edits, disappearing messages). */
export async function purgePlaintextMessage(userId: string, messageId: string): Promise<void> {
  if (!userId || !messageId) return;
  try {
    if (indexPurgeHook) {
      try {
        indexPurgeHook(userId, messageId);
      } catch {
        // Optional
      }
    }
    const db = await openDb();
    if (!db) return;
    const rows = await new Promise<PlaintextRow[]>((resolve) => {
      try {
        const req = db
          .transaction(MESSAGES, 'readonly')
          .objectStore(MESSAGES)
          .index('by_message')
          .getAll(messageId);
        req.onsuccess = () => resolve((req.result as PlaintextRow[]) || []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
    const mine = rows.filter((row) => row.userId === userId);
    if (mine.length === 0) return;
    const tx = db.transaction(MESSAGES, 'readwrite');
    const store = tx.objectStore(MESSAGES);
    for (const row of mine) store.delete(row.key);
    await txDone(tx);
  } catch {
    // Optional.
  }
}

/** Wipe the plaintext cache (logout, account switch, key reset). */
export async function clearPlaintextCache(): Promise<void> {
  try {
    const db = await openDb();
    if (!db) return;
    const tx = db.transaction([MESSAGES, KEYS], 'readwrite');
    tx.objectStore(MESSAGES).clear();
    tx.objectStore(KEYS).clear();
    await txDone(tx);
    // A new device key is generated on the next save.
    keyPromise = null;
    writesSinceTrim = 0;
  } catch {
    // Optional.
  }
}
