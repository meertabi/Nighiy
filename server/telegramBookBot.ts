/**
 * Secondary book bot integration (`TELEGRAM_BOT_TOKEN2` + optional `BOOK_BOT_API_URL`).
 *
 * Important Telegram platform constraint:
 *   Telegram blocks normal bot-to-bot messaging, soBot A cannot DM `@BotB`.
 *   This module uses the two officially supported ways to retrieve real books from your own bot:
 *     1. HTTP Search Backend (`BOOK_BOT_API_URL` + optional `BOOK_BOT_API_KEY`): queries your book
 *        bot's underlying search API directly (with strict URL/SSRF validation).
 *     2. Official Telegram Bot API (`TELEGRAM_BOT_TOKEN2`): verifies the bot via `getMe`, checks
 *        `getWebhookInfo`, and when no external webhook is set, syncs book documents (`epub`, `pdf`,
 *        `mobi`, `azw3`, `fb2`, `cbz`, `txt`) posted to the bot or channels where it is an admin
 *        via `getUpdates` (or real-time via the secret-verified `/api/bookbot/webhook` receiver).
 *
 * Matching Telegram documents are indexed locally in SQLite (`tg_book_index`) and delivered
 * directly to signed-in users via the authenticated server proxy `/api/bookbot/file/:id`
 * so `TELEGRAM_BOT_TOKEN2` never leaves the server. Nothing is ever faked.
 */
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import express from 'express';
import { db } from './db.ts';
import { requireAuth, type AuthedRequest } from './auth.ts';
import { createLimiter } from './security.ts';

// ---------------------------------------------------------------------------
// Schema & constants
// ---------------------------------------------------------------------------
db.exec(`
  CREATE TABLE IF NOT EXISTS tg_book_index (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    file_id TEXT,
    file_unique_id TEXT,
    file_name TEXT NOT NULL DEFAULT '',
    caption TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    author TEXT NOT NULL DEFAULT '',
    isbn TEXT NOT NULL DEFAULT '',
    format TEXT NOT NULL DEFAULT '',
    size_bytes INTEGER NOT NULL DEFAULT 0,
    external_url TEXT,
    chat_id TEXT,
    message_id INTEGER,
    added_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_tg_book_index_isbn ON tg_book_index(isbn);
  CREATE INDEX IF NOT EXISTS idx_tg_book_index_file_unique ON tg_book_index(file_unique_id);
`);

const OFFSET_SETTING_KEY = 'tg_book_bot:update_offset';
const TELEGRAM_API_TIMEOUT_MS = 10_000;
const TELEGRAM_SYNC_COOLDOWN_MS = 15_000;
const BOT_INFO_TTL_MS = 10 * 60 * 1000;
const EXTERNAL_API_TIMEOUT_MS = 10_000;
const EXTERNAL_API_MAX_BYTES = 1024 * 1024;
const TELEGRAM_GETFILE_MAX_BYTES = 20 * 1024 * 1024;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_FILE_PATH_RE = /^[A-Za-z0-9_./-]{1,512}$/;

const SUPPORTED_EXTS = new Set(['epub', 'pdf', 'mobi', 'azw3', 'fb2', 'cbz', 'txt']);
const FORMAT_MIME: Record<string, string> = {
  epub: 'application/epub+zip',
  pdf: 'application/pdf',
  mobi: 'application/x-mobipocket-ebook',
  azw3: 'application/vnd.amazon.ebook',
  fb2: 'application/x-fictionbook+xml',
  cbz: 'application/vnd.comicbook+zip',
  txt: 'text/plain; charset=utf-8',
};

export interface SecondaryBookMatch {
  id: string;
  source: 'telegram_bot_api' | 'book_bot_api';
  title: string;
  author: string;
  isbn: string;
  format: string;
  sizeBytes: number;
  /** Either an authenticated in-app download route (`/api/bookbot/file/:id`) or validated external URL. */
  deliveryUrl: string;
  deliveryKind: 'file_proxy' | 'external_link';
  exact: boolean;
  score: number;
}

export interface SecondarySearchResult {
  status:
    | 'found'
    | 'not_found'
    | 'not_configured'
    | 'webhook_conflict'
    | 'auth_error'
    | 'error';
  matches: SecondaryBookMatch[];
  botUsername?: string;
  message?: string;
}

interface TgBookRow {
  id: string;
  source: string;
  file_id: string | null;
  file_unique_id: string | null;
  file_name: string;
  caption: string;
  title: string;
  author: string;
  isbn: string;
  format: string;
  size_bytes: number;
  external_url: string | null;
  chat_id: string | null;
  message_id: number | null;
  added_at: number;
}

// ---------------------------------------------------------------------------
// Helpers: ISBN, normalization, config
// ---------------------------------------------------------------------------
export function extractIsbn(raw: string): string | null {
  if (!raw) return null;
  // Match explicit ISBN-13 (978/979) or ISBN-10 patterns allowing hyphens/spaces.
  const m13 = /\b(97[89][\s-]?(?:\d[\s-]?){9}\d)\b/.exec(raw);
  if (m13) {
    const digits = m13[1].replace(/[\s-]/g, '');
    if (/^97[89]\d{10}$/.test(digits)) return digits;
  }
  const labeled10 = /\bisbn(?:-10)?[\s:#]*((?:\d[\s-]?){9}[\dXx])\b/i.exec(raw);
  if (labeled10) {
    const digits = labeled10[1].replace(/[\s-]/g, '').toUpperCase();
    if (/^\d{9}[\dX]$/.test(digits)) return digits;
  }
  const bare = raw.trim().replace(/^isbn(?:-1[03])?[\s:#]*/i, '').replace(/[\s-]/g, '').toUpperCase();
  if (/^97[89]\d{10}$/.test(bare) || /^\d{9}[\dX]$/.test(bare)) return bare;
  return null;
}

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\bvol(?:ume)?\.?\s*(\d+)\b/g, 'vol $1')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compact(value: string): string {
  return normalize(value).replace(/ /g, '');
}

function getToken2(): string {
  return (process.env.TELEGRAM_BOT_TOKEN2 || '').trim();
}

function getExternalApiUrl(): string {
  return (process.env.BOOK_BOT_API_URL || '').trim();
}

function getExternalApiKey(): string {
  return (process.env.BOOK_BOT_API_KEY || '').trim();
}

function getWebhookSecret(): string {
  return (process.env.TELEGRAM_BOOK_WEBHOOK_SECRET || '').trim();
}

export function isSecondaryBookBotConfigured(): boolean {
  return Boolean(getToken2() || getExternalApiUrl());
}

function safeFormatFromName(fileName: string, mime?: string): string {
  const m = /\.([a-z0-9]{2,5})$/i.exec(fileName || '');
  if (m && SUPPORTED_EXTS.has(m[1].toLowerCase())) return m[1].toLowerCase();
  if (mime === 'application/epub+zip') return 'epub';
  if (mime === 'application/pdf') return 'pdf';
  if (mime === 'application/x-mobipocket-ebook') return 'mobi';
  if (mime === 'application/vnd.amazon.ebook') return 'azw3';
  if (mime === 'application/x-fictionbook+xml') return 'fb2';
  if (mime === 'application/vnd.comicbook+zip') return 'cbz';
  return '';
}

function sanitizeDownloadFilename(title: string, format: string, fallback: string): string {
  const ext = SUPPORTED_EXTS.has(format) ? format : safeFormatFromName(fallback) || 'bin';
  const base = (title || fallback || 'book')
    .replace(/\.([a-z0-9]{2,5})$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'book';
  return `${base}.${ext}`;
}

function cleanExternalHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip.replace(/^::ffff:/i, '');
  const version = net.isIP(cleaned);
  if (version === 4) {
    const parts = cleaned.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    const low = cleaned.toLowerCase();
    if (low === '::' || low === '::1') return true;
    if (low.startsWith('fc') || low.startsWith('fd')) return true;
    if (low.startsWith('fe8') || low.startsWith('fe9') || low.startsWith('fea') || low.startsWith('feb')) return true;
    if (low.startsWith('ff')) return true;
    return false;
  }
  return true;
}

async function assertSafeBackendUrl(rawUrl: string): Promise<URL> {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new Error('Invalid BOOK_BOT_API_URL.');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('BOOK_BOT_API_URL must use https or http.');
  }
  if (u.username || u.password) {
    throw new Error('BOOK_BOT_API_URL must not contain credentials.');
  }
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('BOOK_BOT_API_URL host is not allowed.');
  }
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) throw new Error('BOOK_BOT_API_URL IP is not allowed.');
    return u;
  }
  const records = await dns.lookup(host, { all: true });
  if (!records.length || records.some((r) => isPrivateOrReservedIp(r.address))) {
    throw new Error('BOOK_BOT_API_URL resolves to a restricted address.');
  }
  return u;
}

// ---------------------------------------------------------------------------
// SQLite index helpers
// ---------------------------------------------------------------------------
function makeStableId(prefix: string, seed: string): string {
  return `${prefix}_${crypto.createHash('sha256').update(seed).digest('hex').slice(0, 20)}`;
}

function deriveTitleAndAuthor(fileName: string, caption: string): { title: string; author: string } {
  const firstLine = (caption || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !/^https?:\/\//i.test(l) && !/^isbn[:\s]/i.test(l));
  const rawBase = (fileName || '')
    .replace(/\.([a-z0-9]{2,5})$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const base = firstLine && firstLine.length <= 140 ? firstLine : rawBase || 'Untitled Book';
  const authorMatch = /\bby\s+([A-Za-z][A-Za-z .'-]{1,60})$/i.exec(base);
  const sepMatch = !authorMatch ? /^(.+?)\s+[—–-]\s+([A-Za-z][A-Za-z .'-]{1,60})$/.exec(base) : null;
  if (authorMatch) {
    return { title: base.slice(0, authorMatch.index).trim() || base, author: authorMatch[1].trim() };
  }
  if (sepMatch) {
    return { title: sepMatch[1].trim(), author: sepMatch[2].trim() };
  }
  return { title: base.slice(0, 140), author: '' };
}

function upsertIndexedBook(row: Omit<TgBookRow, 'added_at'> & { added_at?: number }): string {
  const addedAt = row.added_at || Date.now();
  db.prepare(
    `INSERT INTO tg_book_index (
      id, source, file_id, file_unique_id, file_name, caption, title, author,
      isbn, format, size_bytes, external_url, chat_id, message_id, added_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      file_id = COALESCE(excluded.file_id, tg_book_index.file_id),
      file_name = excluded.file_name,
      caption = excluded.caption,
      title = excluded.title,
      author = excluded.author,
      isbn = excluded.isbn,
      format = excluded.format,
      size_bytes = excluded.size_bytes,
      external_url = COALESCE(excluded.external_url, tg_book_index.external_url),
      added_at = excluded.added_at`
  ).run(
    row.id,
    row.source,
    row.file_id,
    row.file_unique_id,
    row.file_name,
    row.caption,
    row.title,
    row.author,
    row.isbn,
    row.format,
    row.size_bytes,
    row.external_url,
    row.chat_id,
    row.message_id,
    addedAt
  );
  return row.id;
}

interface TgUpdateMessage {
  message_id?: number;
  chat?: { id?: number | string };
  caption?: string;
  text?: string;
  document?: {
    file_id?: string;
    file_unique_id?: string;
    file_name?: string;
    mime_type?: string;
    file_size?: number;
  };
}

function indexTelegramMessage(msg: TgUpdateMessage | undefined): boolean {
  if (!msg || typeof msg !== 'object') return false;
  const doc = msg.document;
  const caption = typeof msg.caption === 'string' ? msg.caption.slice(0, 1000) : typeof msg.text === 'string' ? msg.text.slice(0, 1000) : '';
  const chatId = msg.chat?.id !== undefined ? String(msg.chat.id) : null;
  const messageId = typeof msg.message_id === 'number' ? msg.message_id : null;

  if (doc && typeof doc.file_id === 'string' && doc.file_id.length > 0) {
    const fileName = typeof doc.file_name === 'string' ? doc.file_name.slice(0, 240) : '';
    const format = safeFormatFromName(fileName, doc.mime_type);
    if (!format) return false; // ignore non-book documents (images, archives, etc.)
    const { title, author } = deriveTitleAndAuthor(fileName, caption);
    const isbn = extractIsbn(`${caption} ${fileName}`) || '';
    const uniqueSeed = typeof doc.file_unique_id === 'string' && doc.file_unique_id
      ? doc.file_unique_id
      : `${chatId || 'c'}:${messageId || 'm'}:${fileName}`;
    upsertIndexedBook({
      id: makeStableId('tgb', uniqueSeed),
      source: 'telegram_bot_api',
      file_id: doc.file_id,
      file_unique_id: typeof doc.file_unique_id === 'string' ? doc.file_unique_id : null,
      file_name: fileName,
      caption,
      title,
      author,
      isbn,
      format,
      size_bytes: typeof doc.file_size === 'number' && Number.isFinite(doc.file_size) ? Math.max(0, Math.round(doc.file_size)) : 0,
      external_url: null,
      chat_id: chatId,
      message_id: messageId,
    });
    return true;
  }

  // Also index messages that explicitly share a direct HTTPS book link with a title/ISBN.
  if (caption) {
    const urlMatch = /(https?:\/\/[^\s<>"']+)/i.exec(caption);
    const safeUrl = urlMatch ? cleanExternalHttpUrl(urlMatch[1]) : null;
    if (safeUrl) {
      const isbn = extractIsbn(caption) || '';
      const textWithoutUrl = caption.replace(urlMatch![1], '').trim();
      const { title, author } = deriveTitleAndAuthor('', textWithoutUrl);
      if (textWithoutUrl && (isbn || /\.(epub|pdf|mobi|azw3|fb2|cbz|txt)(\?|$)/i.test(safeUrl))) {
        const seed = `${chatId || 'c'}:${messageId || 'm'}:${safeUrl}`;
        upsertIndexedBook({
          id: makeStableId('tgb', seed),
          source: 'telegram_bot_api',
          file_id: null,
          file_unique_id: null,
          file_name: '',
          caption,
          title,
          author,
          isbn,
          format: safeFormatFromName(safeUrl.split('?')[0]) || '',
          size_bytes: 0,
          external_url: safeUrl,
          chat_id: chatId,
          message_id: messageId,
        });
        return true;
      }
    }
  }
  return false;
}

function readUpdateOffset(): number {
  const row = db
    .prepare('SELECT value FROM platform_settings WHERE key = ?')
    .get(OFFSET_SETTING_KEY) as { value: string } | undefined;
  const n = Number.parseInt(row?.value || '0', 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function writeUpdateOffset(offset: number): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(OFFSET_SETTING_KEY, String(offset), now);
}

// ---------------------------------------------------------------------------
// Telegram Bot API calls (TELEGRAM_BOT_TOKEN2 strictly server-side)
// ---------------------------------------------------------------------------
let cachedBotInfo: { at: number; tokenHash: string; username: string; valid: boolean } | null = null;
let lastSyncAt = 0;

function tokenFingerprint(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex').slice(0, 12);
}

async function tgCall<T>(
  token: string,
  method: string,
  params?: Record<string, string | number>
): Promise<{ status: number; ok: boolean; result?: T; errorCode?: number; description?: string }> {
  const url = new URL(`https://api.telegram.org/bot${token}/${method}`);
  if (params) {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  }
  const res = await fetch(url.toString(), {
    signal: AbortSignal.timeout(TELEGRAM_API_TIMEOUT_MS),
    redirect: 'manual',
  });
  const json = (await res.json().catch(() => null)) as {
    ok?: boolean;
    result?: T;
    error_code?: number;
    description?: string;
  } | null;
  return {
    status: res.status,
    ok: Boolean(res.ok && json?.ok),
    result: json?.result,
    errorCode: json?.error_code,
    description: typeof json?.description === 'string' ? json.description : undefined,
  };
}

async function verifySecondaryBot(token: string): Promise<{ valid: boolean; username?: string; status?: number }> {
  const hash = tokenFingerprint(token);
  if (cachedBotInfo && cachedBotInfo.tokenHash === hash && Date.now() - cachedBotInfo.at < BOT_INFO_TTL_MS) {
    return { valid: cachedBotInfo.valid, username: cachedBotInfo.username || undefined };
  }
  const res = await tgCall<{ username?: string }>(token, 'getMe');
  if (!res.ok) {
    cachedBotInfo = { at: Date.now(), tokenHash: hash, username: '', valid: false };
    return { valid: false, status: res.status };
  }
  const username = typeof res.result?.username === 'string' ? res.result.username : '';
  cachedBotInfo = { at: Date.now(), tokenHash: hash, username, valid: true };
  return { valid: true, username: username || undefined };
}

async function syncTelegramBookUpdates(
  token: string
): Promise<{ state: 'ok' | 'webhook_conflict' | 'error' }> {
  if (Date.now() - lastSyncAt < TELEGRAM_SYNC_COOLDOWN_MS) {
    return { state: 'ok' };
  }
  lastSyncAt = Date.now();
  const hook = await tgCall<{ url?: string }>(token, 'getWebhookInfo');
  if (!hook.ok) return { state: 'error' };
  if (hook.result?.url && hook.result.url.trim().length > 0) {
    // Telegram forbids getUpdates while an external webhook is active.
    return { state: 'webhook_conflict' };
  }
  const offset = readUpdateOffset();
  const updates = await tgCall<Array<{ update_id: number; message?: TgUpdateMessage; channel_post?: TgUpdateMessage; edited_channel_post?: TgUpdateMessage }>>(
    token,
    'getUpdates',
    {
      offset: offset > 0 ? offset : 0,
      limit: 100,
      timeout: 0,
      allowed_updates: JSON.stringify(['message', 'channel_post', 'edited_channel_post']),
    }
  );
  if (updates.status === 409 || updates.errorCode === 409) {
    return { state: 'webhook_conflict' };
  }
  if (!updates.ok || !Array.isArray(updates.result)) {
    return { state: 'error' };
  }
  let maxUpdateId = offset - 1;
  for (const u of updates.result) {
    if (typeof u.update_id === 'number' && u.update_id > maxUpdateId) maxUpdateId = u.update_id;
    indexTelegramMessage(u.channel_post || u.edited_channel_post || u.message);
  }
  if (maxUpdateId >= offset) {
    writeUpdateOffset(maxUpdateId + 1);
  }
  return { state: 'ok' };
}

// ---------------------------------------------------------------------------
// Search helpers
// ---------------------------------------------------------------------------
function scoreIndexedRow(row: TgBookRow, query: string, isbnQuery: string | null): SecondaryBookMatch | null {
  if (isbnQuery) {
    const rowIsbn = extractIsbn(`${row.isbn} ${row.caption} ${row.file_name}`) || '';
    if (rowIsbn && rowIsbn === isbnQuery) {
      return toSecondaryMatch(row, 1000, true);
    }
    const hayDigits = `${row.isbn} ${row.caption} ${row.file_name}`.replace(/[\s-]/g, '').toUpperCase();
    if (hayDigits.includes(isbnQuery)) {
      return toSecondaryMatch(row, 950, true);
    }
  }

  const qNorm = normalize(query);
  const qCompact = compact(query);
  const qTokens = qNorm.split(' ').filter(Boolean);
  if (!qNorm) return null;

  const titleNorm = normalize(row.title);
  const fileNorm = normalize(row.file_name.replace(/\.[a-z0-9]{2,5}$/i, ''));
  const haystack = normalize(`${row.title} ${row.author} ${row.file_name} ${row.caption} ${row.isbn}`);
  const hayTokens = new Set(haystack.split(' ').filter(Boolean));
  const titleCompact = compact(row.title);

  if (qNorm === titleNorm || qNorm === fileNorm || (qCompact.length >= 3 && qCompact === titleCompact)) {
    return toSecondaryMatch(row, 1000, true);
  }

  let score = 0;
  if (titleNorm.startsWith(qNorm)) score = 800;
  else if (titleNorm.includes(qNorm) || fileNorm.includes(qNorm)) score = 650;
  else if (qCompact.length >= 3 && titleCompact.includes(qCompact)) score = 600;
  else if (row.author && normalize(row.author).includes(qNorm)) score = 450;

  const hits = qTokens.filter((t) => hayTokens.has(t) || haystack.includes(t)).length;
  if (qTokens.length > 0 && hits === qTokens.length) {
    score = Math.max(score, 580);
  } else if (score === 0 && qTokens.length >= 2 && hits / qTokens.length >= 0.6) {
    score = Math.round((hits / qTokens.length) * 320);
  }

  if (score === 0) return null;
  const penalty = Math.min(80, Math.abs(titleNorm.length - qNorm.length));
  return toSecondaryMatch(row, score - penalty, false);
}

function toSecondaryMatch(row: TgBookRow, score: number, exact: boolean): SecondaryBookMatch | null {
  if (row.file_id) {
    return {
      id: row.id,
      source: row.source === 'book_bot_api' ? 'book_bot_api' : 'telegram_bot_api',
      title: row.title,
      author: row.author,
      isbn: row.isbn,
      format: row.format,
      sizeBytes: row.size_bytes,
      deliveryUrl: `/api/bookbot/file/${encodeURIComponent(row.id)}`,
      deliveryKind: 'file_proxy',
      exact,
      score,
    };
  }
  const safeUrl = cleanExternalHttpUrl(row.external_url);
  if (!safeUrl) return null;
  return {
    id: row.id,
    source: row.source === 'book_bot_api' ? 'book_bot_api' : 'telegram_bot_api',
    title: row.title,
    author: row.author,
    isbn: row.isbn,
    format: row.format,
    sizeBytes: row.size_bytes,
    deliveryUrl: safeUrl,
    deliveryKind: 'external_link',
    exact,
    score,
  };
}

// ---------------------------------------------------------------------------
// Path A: Optional underlying search backend HTTP API (`BOOK_BOT_API_URL`)
// ---------------------------------------------------------------------------
async function searchExternalBookApi(
  query: string,
  isbnQuery: string | null
): Promise<SecondaryBookMatch[]> {
  const base = getExternalApiUrl();
  if (!base) return [];
  const safeUrl = await assertSafeBackendUrl(base);
  safeUrl.searchParams.set('q', query);
  if (isbnQuery) safeUrl.searchParams.set('isbn', isbnQuery);

  const headers: Record<string, string> = { Accept: 'application/json' };
  const apiKey = getExternalApiKey();
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const res = await fetch(safeUrl.toString(), {
    headers,
    signal: AbortSignal.timeout(EXTERNAL_API_TIMEOUT_MS),
    redirect: 'manual',
  });
  if (!res.ok) throw new Error(`Book backend returned HTTP ${res.status}.`);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > EXTERNAL_API_MAX_BYTES) throw new Error('Book backend response too large.');
  const rawText = await res.text();
  if (rawText.length > EXTERNAL_API_MAX_BYTES) throw new Error('Book backend response too large.');
  const parsed = JSON.parse(rawText) as unknown;
  const items: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
      ? ((parsed as { results?: unknown[]; books?: unknown[]; items?: unknown[] }).results ||
          (parsed as { books?: unknown[] }).books ||
          (parsed as { items?: unknown[] }).items ||
          [])
      : [];

  const matches: SecondaryBookMatch[] = [];
  for (const raw of items.slice(0, 10)) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as {
      id?: unknown;
      title?: unknown;
      author?: unknown;
      isbn?: unknown;
      format?: unknown;
      fileName?: unknown;
      sizeBytes?: unknown;
      url?: unknown;
      downloadUrl?: unknown;
      fileId?: unknown;
      file_id?: unknown;
    };
    const title = typeof item.title === 'string' ? item.title.trim().slice(0, 160) : '';
    if (!title) continue;
    const author = typeof item.author === 'string' ? item.author.trim().slice(0, 100) : '';
    const isbn = typeof item.isbn === 'string' ? extractIsbn(item.isbn) || '' : '';
    const fileName = typeof item.fileName === 'string' ? item.fileName.trim().slice(0, 200) : '';
    const format =
      typeof item.format === 'string' && SUPPORTED_EXTS.has(item.format.toLowerCase())
        ? item.format.toLowerCase()
        : safeFormatFromName(fileName);
    const sizeBytes =
      typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes)
        ? Math.max(0, Math.round(item.sizeBytes))
        : 0;
    const tgFileId =
      typeof item.fileId === 'string' && item.fileId.trim()
        ? item.fileId.trim()
        : typeof item.file_id === 'string' && item.file_id.trim()
          ? item.file_id.trim()
          : null;
    const externalUrl = cleanExternalHttpUrl(item.downloadUrl || item.url);

    if (tgFileId && getToken2()) {
      const id = makeStableId('tga', tgFileId);
      upsertIndexedBook({
        id,
        source: 'book_bot_api',
        file_id: tgFileId,
        file_unique_id: null,
        file_name: fileName || `${title}.${format || 'epub'}`,
        caption: title,
        title,
        author,
        isbn,
        format,
        size_bytes: sizeBytes,
        external_url: externalUrl,
        chat_id: null,
        message_id: null,
      });
      matches.push({
        id,
        source: 'book_bot_api',
        title,
        author,
        isbn,
        format,
        sizeBytes,
        deliveryUrl: `/api/bookbot/file/${encodeURIComponent(id)}`,
        deliveryKind: 'file_proxy',
        exact: Boolean(isbnQuery && isbn === isbnQuery) || normalize(title) === normalize(query),
        score: Boolean(isbnQuery && isbn === isbnQuery) || normalize(title) === normalize(query) ? 1000 : 700,
      });
    } else if (externalUrl) {
      matches.push({
        id: makeStableId('ext', externalUrl),
        source: 'book_bot_api',
        title,
        author,
        isbn,
        format,
        sizeBytes,
        deliveryUrl: externalUrl,
        deliveryKind: 'external_link',
        exact: Boolean(isbnQuery && isbn === isbnQuery) || normalize(title) === normalize(query),
        score: Boolean(isbnQuery && isbn === isbnQuery) || normalize(title) === normalize(query) ? 1000 : 700,
      });
    }
  }
  return matches;
}

// ---------------------------------------------------------------------------
// Public search entry point
// ---------------------------------------------------------------------------
export async function searchSecondaryBookBot(
  query: string,
  isbnQuery: string | null
): Promise<SecondarySearchResult> {
  const token2 = getToken2();
  const extUrl = getExternalApiUrl();

  if (!token2 && !extUrl) {
    return { status: 'not_configured', matches: [] };
  }

  // 1. Try the underlying HTTP search backend if configured.
  if (extUrl) {
    try {
      const apiMatches = await searchExternalBookApi(query, isbnQuery);
      if (apiMatches.length > 0) {
        apiMatches.sort((a, b) => b.score - a.score);
        return { status: 'found', matches: apiMatches.slice(0, 5) };
      }
    } catch (err) {
      console.warn('[bookBot2] external backend search failed:', err instanceof Error ? err.message : err);
      if (!token2) {
        return {
          status: 'error',
          matches: [],
          message: 'The secondary book search backend could not be reached right now.',
        };
      }
    }
  }

  // 2. Use TELEGRAM_BOT_TOKEN2 directly via the official Telegram Bot API (never bot-to-bot messaging).
  if (token2) {
    try {
      const info = await verifySecondaryBot(token2);
      if (!info.valid) {
        return {
          status: 'auth_error',
          matches: [],
          message: 'The configured secondary Telegram bot token (TELEGRAM_BOT_TOKEN2) was rejected by Telegram.',
        };
      }

      const sync = await syncTelegramBookUpdates(token2);
      const rows = db
        .prepare('SELECT * FROM tg_book_index ORDER BY added_at DESC LIMIT 500')
        .all() as unknown as TgBookRow[];

      const matches = rows
        .map((row) => scoreIndexedRow(row, query, isbnQuery))
        .filter((m): m is SecondaryBookMatch => m !== null)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);

      if (matches.length > 0) {
        return { status: 'found', matches, botUsername: info.username };
      }

      if (sync.state === 'webhook_conflict') {
        return {
          status: 'webhook_conflict',
          matches: [],
          botUsername: info.username,
        };
      }

      return { status: 'not_found', matches: [], botUsername: info.username };
    } catch (err) {
      console.warn('[bookBot2] Telegram API fallback error:', err instanceof Error ? err.message : err);
      return {
        status: 'error',
        matches: [],
        message: 'Could not reach the secondary Telegram book bot right now.',
      };
    }
  }

  return { status: 'not_found', matches: [] };
}

// ---------------------------------------------------------------------------
// Authenticated file proxy & webhook routes
// ---------------------------------------------------------------------------
export function createBookBotRouter(): express.Router {
  const router = express.Router();
  const downloadLimiter = createLimiter({ name: 'bookbot_download', capacity: 30, refillPerSec: 30 / 600 });

  // Direct authenticated download proxy: streams a Telegram book file using TELEGRAM_BOT_TOKEN2 server-side.
  router.get('/bookbot/file/:id', requireAuth, async (req: AuthedRequest, res) => {
    if (!downloadLimiter.take(req.userId || 'x').ok) {
      res.status(429).json({ error: 'Too many book downloads. Please wait a moment.' });
      return;
    }
    const id = String(req.params.id || '');
    if (!SAFE_ID_RE.test(id)) {
      res.status(400).json({ error: 'Invalid book reference.' });
      return;
    }
    const token2 = getToken2();
    if (!token2) {
      res.status(503).json({ error: 'Secondary book bot (TELEGRAM_BOT_TOKEN2) is not configured.' });
      return;
    }
    const row = db
      .prepare('SELECT * FROM tg_book_index WHERE id = ?')
      .get(id) as unknown as TgBookRow | undefined;
    if (!row || !row.file_id) {
      res.status(404).json({ error: 'That book file is no longer available.' });
      return;
    }
    if (row.size_bytes > TELEGRAM_GETFILE_MAX_BYTES) {
      res.status(413).json({
        error: 'This file is over Telegram Bot API’s 20 MB download limit. Please upload it to P2P Books.',
      });
      return;
    }

    try {
      const meta = await tgCall<{ file_path?: string; file_size?: number }>(token2, 'getFile', {
        file_id: row.file_id,
      });
      const filePath = meta.result?.file_path;
      if (!meta.ok || !filePath || !SAFE_FILE_PATH_RE.test(filePath) || filePath.includes('..')) {
        res.status(404).json({ error: 'Telegram could not provide that file right now.' });
        return;
      }
      const upstream = await fetch(`https://api.telegram.org/file/bot${token2}/${filePath}`, {
        signal: AbortSignal.timeout(30_000),
        redirect: 'manual',
      });
      if (!upstream.ok || !upstream.body) {
        res.status(upstream.status === 404 ? 404 : 502).json({ error: 'Could not download the book file.' });
        return;
      }
      const filename = sanitizeDownloadFilename(row.title, row.format, row.file_name);
      res.setHeader('Content-Type', FORMAT_MIME[row.format] || 'application/octet-stream');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filename.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(filename)}`
      );
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const len = upstream.headers.get('content-length');
      if (len) res.setHeader('Content-Length', len);
      const stream = Readable.fromWeb(upstream.body as unknown as NodeWebReadableStream);
      req.on('close', () => stream.destroy());
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    } catch (err) {
      console.warn('[bookBot2] file proxy failed:', err instanceof Error ? err.message : err);
      if (!res.headersSent) res.status(502).json({ error: 'Book download failed. Please try again.' });
      else res.destroy();
    }
  });

  // Optional webhook receiver for real-time indexing of book documents posted to TELEGRAM_BOT_TOKEN2.
  router.post('/bookbot/webhook', (req, res) => {
    const expected = getWebhookSecret();
    if (!expected) {
      res.status(503).json({ error: 'Webhook secret not configured.' });
      return;
    }
    const provided = String(req.headers['x-telegram-bot-api-secret-token'] || '');
    const expectedBuf = Buffer.from(expected, 'utf8');
    const providedBuf = Buffer.from(provided, 'utf8');
    if (
      expectedBuf.length !== providedBuf.length ||
      !crypto.timingSafeEqual(expectedBuf, providedBuf)
    ) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const body = req.body as {
      message?: TgUpdateMessage;
      channel_post?: TgUpdateMessage;
      edited_channel_post?: TgUpdateMessage;
    } | null;
    if (body && typeof body === 'object') {
      indexTelegramMessage(body.channel_post || body.edited_channel_post || body.message);
    }
    res.json({ ok: true });
  });

  return router;
}
