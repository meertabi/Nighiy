import { onCryptoSessionCleared } from './crypto.ts';
import {
  loadAllPlaintextEntries,
  registerPlaintextIndexHooks,
  type PlaintextIndexMeta,
} from './plaintextStore.ts';

const LEGACY_DB_NAME = 'p2p_search_v1';
export const SEARCH_MAX_ROWS_PER_USER = 4000;
const MAX_TOKENS_PER_ENTRY = 96;
const MAX_TOKEN_LEN = 48;

interface SearchEntry {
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

/**
 * In-memory token index only.
 * Plaintext words and tokens are NEVER written to IndexedDB; cold starts hydrate
 * lazily from the device-encrypted plaintext cache (p2p_plaintext_v1).
 */
const memoryEntries = new Map<string, SearchEntry>();
const hydratedUsers = new Set<string>();
const hydratingPromises = new Map<string, Promise<void>>();
let legacyDbDeleted = false;

function deleteLegacySearchDb(): void {
  if (typeof indexedDB === 'undefined') return;
  try {
    indexedDB.deleteDatabase(LEGACY_DB_NAME);
  } catch {
    // Ignore cleanup errors
  }
}

function ensureLegacyDbPurged(): void {
  if (legacyDbDeleted) return;
  legacyDbDeleted = true;
  deleteLegacySearchDb();
}

function parseTimestamp(createdAt: string | number | undefined, fallback: number): number {
  const parsed =
    typeof createdAt === 'number'
      ? createdAt
      : createdAt
        ? Date.parse(createdAt)
        : NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

function trimUserEntries(userId: string): void {
  let count = 0;
  for (const entry of memoryEntries.values()) {
    if (entry.userId === userId) count += 1;
  }
  if (count <= SEARCH_MAX_ROWS_PER_USER) return;

  const userRows: SearchEntry[] = [];
  for (const entry of memoryEntries.values()) {
    if (entry.userId === userId) userRows.push(entry);
  }
  userRows.sort((a, b) => a.ts - b.ts);
  const removeCount = userRows.length - SEARCH_MAX_ROWS_PER_USER;
  for (let i = 0; i < removeCount; i += 1) {
    memoryEntries.delete(userRows[i].key);
  }
}

function putEntryInMemory(
  userId: string,
  messageId: string,
  cacheKey: string,
  plaintext: string,
  meta?: PlaintextIndexMeta,
  fallbackTs = Date.now()
): void {
  if (!userId || !messageId) return;
  const tokens = tokenizeForSearch(plaintext);
  if (tokens.length === 0) return;

  const key = `${userId}:${messageId}`;
  memoryEntries.set(key, {
    key,
    userId,
    messageId,
    conversationId: meta?.conversationId || '',
    cacheKey,
    senderId: meta?.senderId || '',
    ts: parseTimestamp(meta?.createdAt, fallbackTs),
    tokens,
  });
}

async function ensureHydrated(userId: string): Promise<void> {
  if (!userId || hydratedUsers.has(userId)) return;
  const inflight = hydratingPromises.get(userId);
  if (inflight) {
    await inflight;
    return;
  }

  const job = (async () => {
    try {
      ensureLegacyDbPurged();
      const rows = await loadAllPlaintextEntries(userId);
      for (const row of rows) {
        const key = `${userId}:${row.messageId}`;
        if (memoryEntries.has(key)) continue;
        putEntryInMemory(
          userId,
          row.messageId,
          row.cacheKey,
          row.value.plaintext,
          row.meta,
          row.lastUsedAt || Date.now()
        );
      }
      trimUserEntries(userId);
      hydratedUsers.add(userId);
    } finally {
      hydratingPromises.delete(userId);
    }
  })();

  hydratingPromises.set(userId, job);
  await job;
}

export async function indexMessage(
  userId: string,
  messageId: string,
  cacheKey: string,
  plaintext: string,
  meta?: PlaintextIndexMeta
): Promise<void> {
  ensureLegacyDbPurged();
  putEntryInMemory(userId, messageId, cacheKey, plaintext, meta);
  trimUserEntries(userId);
}

export async function removeIndexedMessage(userId: string, messageId: string): Promise<void> {
  if (!userId || !messageId) return;
  memoryEntries.delete(`${userId}:${messageId}`);
}

export async function searchLocalMessages(
  userId: string,
  query: string,
  opts?: { conversationId?: string; limit?: number }
): Promise<LocalSearchHit[]> {
  if (!userId) return [];
  const terms = tokenizeForSearch(query);
  if (terms.length === 0) return [];

  await ensureHydrated(userId);

  const limit = opts?.limit ?? 40;
  const targetConv = opts?.conversationId || '';
  const matches: SearchEntry[] = [];

  for (const row of memoryEntries.values()) {
    if (row.userId !== userId) continue;
    if (targetConv && row.conversationId !== targetConv) continue;
    if (terms.every((term) => row.tokens.some((tok) => tok.startsWith(term)))) {
      matches.push(row);
    }
  }

  matches.sort((a, b) => b.ts - a.ts);
  return matches.slice(0, limit).map((r) => ({
    messageId: r.messageId,
    conversationId: r.conversationId,
    cacheKey: r.cacheKey,
    ts: r.ts,
  }));
}

export async function clearSearchIndex(): Promise<void> {
  memoryEntries.clear();
  hydratedUsers.clear();
  hydratingPromises.clear();
  deleteLegacySearchDb();
}

ensureLegacyDbPurged();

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
