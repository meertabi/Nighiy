/**
 * Round 40: import public sticker packs by link (through Miko) and serve their files.
 *
 * Sources:
 *  - Telegram: t.me/addstickers/<name>, t.me/addemoji/<name>, telegram.me/..., tg://addstickers?set=<name>
 *    (official Bot API getStickerSet + getFile; needs the TELEGRAM_BOT_TOKEN server secret).
 *    Formats: static .webp, animated .tgs (gzipped Lottie), video .webm.
 *  - getstickerpack.com/stickers/<slug> (public page; images on s3.getstickerpack.com).
 *    Static packs are .png / .webp, animated packs (R43) are .gif (512 px, 1-4 MB each): the sticker
 *    grid gets a small still PNG of the first frame (gifThumb.ts), chats get the full animation.
 *
 * Nothing is stored on disk or in the database. Pack metadata and files are kept in small in-memory
 * LRU caches and re-fetched from the source on a miss, so there is no storage cost or risk.
 *
 * Pack ids: "tg.<name>" or "gsp.<slug>". They are strictly validated, and only the two fixed upstream
 * hosts are ever contacted (no SSRF). The bot token never leaves the server.
 */

import { gifFirstFramePng, isGif } from './gifThumb.ts';

export type StickerFormat = 'webp' | 'png' | 'tgs' | 'webm' | 'gif';

export interface PackSticker {
  fmt: StickerFormat;
  emoji: string;
  /** Telegram file ids (server side only, never sent to clients) */
  tgFile?: string;
  tgThumb?: string;
  /** getstickerpack image url (server side only) */
  url?: string;
}

export interface PackMeta {
  id: string;
  title: string;
  source: 'telegram' | 'getstickerpack';
  stickers: PackSticker[];
}

export interface PublicPackMeta {
  id: string;
  title: string;
  source: PackMeta['source'];
  count: number;
  stickers: { i: number; fmt: StickerFormat; emoji: string }[];
}

export class StickerPackError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

// R42: packs are never cut short (Telegram sets hold up to 120 stickers / 200 emoji).
const MAX_STICKERS = 300;
const FETCH_TIMEOUT_MS = 12_000;
const META_TTL_MS = 6 * 60 * 60 * 1000;
const META_MAX = 300;
const FILE_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const FILE_MAX_BYTES = 1024 * 1024;
/** Round 43: animated getstickerpack stickers are 512 px GIFs (seen up to ~4 MB). */
const GIF_MAX_BYTES = 8 * 1024 * 1024;
const TG_PATH_TTL_MS = 50 * 60 * 1000;

const PACK_ID_RE = /^(tg\.[A-Za-z0-9_]{1,64}|gsp\.[a-z0-9][a-z0-9-]{0,99})$/;

export function isValidPackId(id: unknown): id is string {
  return typeof id === 'string' && PACK_ID_RE.test(id);
}

/** Finds a supported sticker pack link inside free text. Returns the pack id or null. */
export function parsePackLink(text: string): string | null {
  if (typeof text !== 'string' || text.length > 2000) return null;
  const tg =
    /(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\/(?:addstickers|addemoji)\/([A-Za-z0-9_]{1,64})/i.exec(text) ||
    /tg:\/\/(?:addstickers|addemoji)\?set=([A-Za-z0-9_]{1,64})/i.exec(text);
  if (tg) return `tg.${tg[1]}`;
  const gsp = /(?:https?:\/\/)?(?:www\.)?getstickerpack\.com\/stickers\/([a-z0-9][a-z0-9-]{0,99})/i.exec(text);
  if (gsp) return `gsp.${gsp[1].toLowerCase()}`;
  return null;
}

export function telegramStickersConfigured(): boolean {
  return Boolean((process.env.TELEGRAM_BOT_TOKEN || '').trim());
}

function tgToken(): string {
  const t = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!t) throw new StickerPackError('Telegram sticker import is not set up yet (TELEGRAM_BOT_TOKEN).', 503);
  return t;
}

async function fetchWithTimeout(url: string, init?: RequestInit, timeoutMs = FETCH_TIMEOUT_MS): Promise<Response> {
  // The deadline also covers reading the body (arrayBuffer/json/text), not only the headers, so a
  // stalled upstream socket can never leave a request (or a shared in-flight job) hanging.
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
}

async function readLimited(res: Response, max: number): Promise<Buffer> {
  const len = Number(res.headers.get('content-length') || 0);
  if (len && len > max) throw new StickerPackError('Sticker file is too large.', 502);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > max) throw new StickerPackError('Sticker file is too large.', 502);
  return buf;
}

// ---------------------------------------------------------------------------------------------
// Metadata (LRU + in-flight de-duplication)
// ---------------------------------------------------------------------------------------------
const metaCache = new Map<string, { at: number; meta: PackMeta }>();
const metaInflight = new Map<string, Promise<PackMeta>>();

async function resolveTelegram(name: string, id: string): Promise<PackMeta> {
  const token = tgToken();
  const res = await fetchWithTimeout(
    `https://api.telegram.org/bot${token}/getStickerSet?name=${encodeURIComponent(name)}`
  );
  const json = (await res.json().catch(() => null)) as
    | {
        ok?: boolean;
        description?: string;
        result?: {
          title?: string;
          stickers?: {
            file_id: string;
            emoji?: string;
            is_animated?: boolean;
            is_video?: boolean;
            thumbnail?: { file_id: string };
            thumb?: { file_id: string };
          }[];
        };
      }
    | null;
  if (!json?.ok || !json.result) {
    throw new StickerPackError('That Telegram sticker pack was not found.', 404);
  }
  const stickers: PackSticker[] = (json.result.stickers || []).slice(0, MAX_STICKERS).map((s) => ({
    fmt: s.is_animated ? 'tgs' : s.is_video ? 'webm' : 'webp',
    emoji: String(s.emoji || '').slice(0, 8) || '⭐',
    tgFile: s.file_id,
    tgThumb: (s.thumbnail || s.thumb)?.file_id,
  }));
  if (!stickers.length) throw new StickerPackError('That sticker pack is empty.', 404);
  return {
    id,
    title: String(json.result.title || name).slice(0, 80),
    source: 'telegram',
    stickers,
  };
}

function decodeHtml(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}

type GspExt = 'png' | 'webp' | 'gif';
const GSP_EXTS: GspExt[] = ['png', 'webp', 'gif'];

function gspImageUrl(slug: string, n: number, ext: GspExt = 'png'): string {
  return `https://s3.getstickerpack.com/storage/uploads/sticker-pack/${slug}/sticker_${n}.${ext}`;
}

async function gspImageExists(slug: string, n: number, ext: GspExt = 'png'): Promise<boolean> {
  try {
    const res = await fetchWithTimeout(gspImageUrl(slug, n, ext), { method: 'HEAD' });
    return res.ok && (res.headers.get('content-type') || '').startsWith('image/');
  } catch {
    return false;
  }
}

/** Round 43: static packs store sticker_N.png (or .webp), animated packs sticker_N.gif. */
async function gspDetectExt(slug: string, n: number): Promise<GspExt | null> {
  for (const ext of GSP_EXTS) {
    if (await gspImageExists(slug, n, ext)) return ext;
  }
  return null;
}

/**
 * The pack page is often behind a bot challenge for server (datacenter) IPs, while the image storage
 * is not. Then the pack is read straight from storage: sticker_1.png, sticker_2.png, ... until the
 * first gap (probed in small parallel batches, max MAX_STICKERS).
 */
async function probeGetStickerPack(slug: string, id: string): Promise<PackMeta> {
  const ext = await gspDetectExt(slug, 1);
  if (!ext) throw new StickerPackError('That sticker pack was not found.', 404);
  const exts: GspExt[] = [ext];
  let count = 1;
  const BATCH = 10;
  outer: for (let start = 2; start <= MAX_STICKERS; start += BATCH) {
    const nums = Array.from({ length: Math.min(BATCH, MAX_STICKERS - start + 1) }, (_v, k) => start + k);
    const found = await Promise.all(nums.map((n) => gspImageExists(slug, n, ext)));
    for (let k = 0; k < nums.length; k++) {
      if (!found[k]) {
        // A pack that mixes formats is rare; check the other formats once before calling it the end.
        const other = await gspDetectExt(slug, nums[k]);
        if (!other) break outer;
        exts[nums[k] - 1] = other;
      } else {
        exts[nums[k] - 1] = ext;
      }
      count = nums[k];
    }
  }
  const title = slug
    .replace(/-\d+$/, '')
    .split('-')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
  return {
    id,
    title: (title || slug).slice(0, 80),
    source: 'getstickerpack',
    stickers: Array.from({ length: count }, (_v, k) => {
      const e = exts[k] || ext;
      return { fmt: e as StickerFormat, emoji: '⭐', url: gspImageUrl(slug, k + 1, e) };
    }),
  };
}

async function resolveGetStickerPack(slug: string, id: string): Promise<PackMeta> {
  let res: Response | null = null;
  try {
    res = await fetchWithTimeout(`https://getstickerpack.com/stickers/${slug}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; P2PChatsStickerImport/1.0)', Accept: 'text/html' },
    });
  } catch {
    res = null;
  }
  if (res?.status === 404) throw new StickerPackError('That sticker pack was not found.', 404);
  if (!res || !res.ok) return probeGetStickerPack(slug, id);
  const html = (await readLimited(res, 3 * 1024 * 1024)).toString('utf8');
  const esc = slug.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
  const re = new RegExp(
    `https://s3\\.getstickerpack\\.com/storage/uploads/sticker-pack/${esc}/sticker_(\\d{1,3})\\.(png|webp|gif)`,
    'g'
  );
  const seen = new Map<number, PackSticker>();
  for (const m of html.matchAll(re)) {
    const n = Number(m[1]);
    if (seen.has(n)) continue;
    seen.set(n, {
      fmt: m[2] === 'webp' ? 'webp' : m[2] === 'gif' ? 'gif' : 'png',
      emoji: '⭐',
      url: `https://s3.getstickerpack.com/storage/uploads/sticker-pack/${slug}/sticker_${n}.${m[2]}`,
    });
  }
  const stickers = [...seen.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]).slice(0, MAX_STICKERS);
  if (!stickers.length) return probeGetStickerPack(slug, id);
  const h1 = /<h1[^>]*>([\s\S]{1,200}?)<\/h1>/i.exec(html)?.[1];
  const og = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']{1,200})["']/i.exec(html)?.[1];
  const raw = (h1 || og || slug).replace(/<[^>]+>/g, '').replace(/^Sticker Maker\s*-\s*/i, '');
  return {
    id,
    title: decodeHtml(raw).trim().slice(0, 80) || slug,
    source: 'getstickerpack',
    stickers,
  };
}

export async function resolvePack(id: string): Promise<PackMeta> {
  if (!isValidPackId(id)) throw new StickerPackError('Invalid sticker pack.', 400);
  const hit = metaCache.get(id);
  if (hit && Date.now() - hit.at < META_TTL_MS) {
    metaCache.delete(id);
    metaCache.set(id, hit); // LRU touch
    return hit.meta;
  }
  const running = metaInflight.get(id);
  if (running) return running;
  const job = (async () => {
    const meta = id.startsWith('tg.') ? await resolveTelegram(id.slice(3), id) : await resolveGetStickerPack(id.slice(4), id);
    metaCache.set(id, { at: Date.now(), meta });
    while (metaCache.size > META_MAX) {
      const oldest = metaCache.keys().next().value;
      if (oldest === undefined) break;
      metaCache.delete(oldest);
    }
    return meta;
  })().finally(() => metaInflight.delete(id));
  metaInflight.set(id, job);
  return job;
}

export function toPublicMeta(meta: PackMeta): PublicPackMeta {
  return {
    id: meta.id,
    title: meta.title,
    source: meta.source,
    count: meta.stickers.length,
    stickers: meta.stickers.map((s, i) => ({ i, fmt: s.fmt, emoji: s.emoji })),
  };
}

// ---------------------------------------------------------------------------------------------
// Files (byte-capped LRU)
// ---------------------------------------------------------------------------------------------
const fileCache = new Map<string, { buf: Buffer; type: string }>();
const fileInflight = new Map<string, Promise<{ buf: Buffer; type: string }>>();
let fileCacheBytes = 0;
const tgPathCache = new Map<string, { at: number; path: string }>();

const MIME: Record<StickerFormat, string> = {
  webp: 'image/webp',
  png: 'image/png',
  tgs: 'application/x-tgsticker',
  webm: 'video/webm',
  gif: 'image/gif',
};

async function tgDownload(fileId: string): Promise<Buffer> {
  const token = tgToken();
  let path = tgPathCache.get(fileId);
  if (!path || Date.now() - path.at > TG_PATH_TTL_MS) {
    const r = await fetchWithTimeout(`https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`);
    const j = (await r.json().catch(() => null)) as { ok?: boolean; result?: { file_path?: string } } | null;
    const fp = j?.ok ? j.result?.file_path : undefined;
    if (!fp || !/^[A-Za-z0-9_\-./]{1,200}$/.test(fp) || fp.includes('..')) {
      throw new StickerPackError('Sticker file is not available.', 502);
    }
    path = { at: Date.now(), path: fp };
    tgPathCache.set(fileId, path);
    if (tgPathCache.size > 5000) tgPathCache.clear();
  }
  const res = await fetchWithTimeout(`https://api.telegram.org/file/bot${token}/${path.path}`);
  if (!res.ok) throw new StickerPackError('Sticker file is not available.', 502);
  return readLimited(res, FILE_MAX_BYTES);
}

function sniffOk(buf: Buffer, fmt: StickerFormat): boolean {
  if (buf.length < 16) return false;
  if (fmt === 'webp') return buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  if (fmt === 'png') return buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG';
  if (fmt === 'tgs') return buf[0] === 0x1f && buf[1] === 0x8b; // gzip
  if (fmt === 'webm') return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3; // EBML
  if (fmt === 'gif') return isGif(buf);
  return false;
}

/** Bytes of one sticker (thumb=true: small static preview for the picker grid). */
export async function getPackStickerFile(
  id: string,
  index: number,
  thumb: boolean
): Promise<{ buf: Buffer; type: string }> {
  const meta = await resolvePack(id);
  if (!Number.isInteger(index) || index < 0 || index >= meta.stickers.length) {
    throw new StickerPackError('Sticker not found.', 404);
  }
  const gifThumb = thumb && meta.source === 'getstickerpack' && meta.stickers[index]?.fmt === 'gif';
  const key = `${id}/${index}${(thumb && meta.source === 'telegram') || gifThumb ? 't' : ''}`;
  const hit = fileCache.get(key);
  if (hit) {
    fileCache.delete(key);
    fileCache.set(key, hit);
    return hit;
  }
  const running = fileInflight.get(key);
  if (running) return running;
  const job = (async () => {
    const s = meta.stickers[index];
    let out: { buf: Buffer; type: string };
    if (meta.source === 'telegram') {
      if (thumb && s.fmt !== 'webp' && s.tgThumb) {
        const buf = await tgDownload(s.tgThumb);
        // Telegram thumbnails are webp or jpeg
        const isWebp = buf.toString('ascii', 0, 4) === 'RIFF';
        const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
        if (!isWebp && !isJpeg) throw new StickerPackError('Sticker preview is not available.', 502);
        out = { buf, type: isWebp ? 'image/webp' : 'image/jpeg' };
      } else {
        const buf = await tgDownload(String(s.tgFile));
        if (!sniffOk(buf, s.fmt)) throw new StickerPackError('Sticker file is not valid.', 502);
        out = { buf, type: MIME[s.fmt] };
      }
    } else {
      // The site's resized thumbnails are JPEG on a dark background, so the original (transparent) PNG is used.
      const url = String(s.url || '');
      if (!url.startsWith('https://s3.getstickerpack.com/')) throw new StickerPackError('Sticker file is not available.', 502);
      // R43: animated GIFs are 1.5-4 MB, so they get a longer deadline than the small PNG/WebP files.
      const res = await fetchWithTimeout(
        url,
        { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; P2PChatsStickerImport/1.0)' } },
        s.fmt === 'gif' ? 30_000 : FETCH_TIMEOUT_MS
      );
      if (!res.ok) throw new StickerPackError('Sticker file is not available.', 502);
      const buf = await readLimited(res, s.fmt === 'gif' ? GIF_MAX_BYTES : FILE_MAX_BYTES);
      const isPng = buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG';
      const isWebp = buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
      const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
      if (isGif(buf)) {
        if (gifThumb) {
          let png: Buffer;
          try {
            png = gifFirstFramePng(buf, 192);
          } catch {
            throw new StickerPackError('Sticker preview is not available.', 502);
          }
          out = { buf: png, type: 'image/png' };
        } else {
          out = { buf, type: 'image/gif' };
        }
      } else {
        if (!isPng && !isWebp && !isJpeg) throw new StickerPackError('Sticker file is not valid.', 502);
        out = { buf, type: isPng ? 'image/png' : isWebp ? 'image/webp' : 'image/jpeg' };
      }
    }
    fileCache.set(key, out);
    fileCacheBytes += out.buf.length;
    while (fileCacheBytes > FILE_CACHE_MAX_BYTES && fileCache.size > 1) {
      const oldestKey = fileCache.keys().next().value;
      if (oldestKey === undefined) break;
      const old = fileCache.get(oldestKey);
      fileCache.delete(oldestKey);
      fileCacheBytes -= old?.buf.length || 0;
    }
    return out;
  })().finally(() => fileInflight.delete(key));
  fileInflight.set(key, job);
  return job;
}

// ---------------------------------------------------------------------------------------------
// Miko commands
// ---------------------------------------------------------------------------------------------
/** Invisible tag Miko appends to tell the user's apps to add / remove a pack (same encoding as stickers). */
const TAG_START = '\u2060\u2063\u2060';
const TAG_END = '\u2060';
const DIGITS = ['\u200B', '\u2061', '\u2062', '\u2064'];
function encodeTag(id: string): string {
  let out = '';
  for (const ch of id) {
    const c = ch.charCodeAt(0) & 0xff;
    for (let k = 3; k >= 0; k--) out += DIGITS[(c >> (k * 2)) & 3];
  }
  return `${TAG_START}${out}${TAG_END}`;
}

/**
 * Round 43: Miko's slash commands. The same list is shown in the app when the user types "/" in the
 * Miko chat (src/lib/mikoCommands.ts). "/add stickers" is the main name; the older "/add pack",
 * "/addpack", "/removepack" ... spellings keep working.
 */
const HELP_RE = /^\/(help|commands|start|menu)(?:@\w+)?\s*$/i;
const REMOVE_RE = /^\/(remove\s*stickers?|removestickers?|remove\s*pack|removepack|delpack|deletepack|delete\s*stickers?)\b/i;

export function isStickerCommand(text: string): boolean {
  const t = (text || '').trim();
  if (HELP_RE.test(t)) return true;
  return /^\/(add\s*pack|addpack|add\s*stickers?|addstickers?|stickers?|packs?|remove\s*stickers?|removestickers?|delete\s*stickers?|remove\s*pack|removepack|delpack|deletepack)\b/i.test(t);
}

const COMMANDS_HELP =
  'Here is what you can type to me ✨\n\n' +
  '• /add stickers <link> - add a sticker pack (Telegram or getstickerpack.com, animated packs too)\n' +
  '• /remove stickers <link> - remove a sticker pack\n' +
  '• /stickers - how sticker packs work\n' +
  '• /help - this list\n\n' +
  'Tip: type / to see these commands, or just chat with me normally ♡';

/** Returns Miko's reply text for a sticker command (with the invisible add/remove tag), never throws. */
export async function handleStickerCommand(text: string): Promise<{ reply: string; emotion: 'happy' | 'sad' | 'excited' | 'curious' }> {
  const t = (text || '').trim();
  if (HELP_RE.test(t)) return { reply: COMMANDS_HELP, emotion: 'happy' };
  const link = parsePackLink(t);
  const isRemove = REMOVE_RE.test(t);
  const help =
    'Send me a sticker pack link and I will add it for you ✨\n\n' +
    '• /add stickers https://t.me/addstickers/HotCherry\n' +
    '• /add stickers https://getstickerpack.com/stickers/anime-21\n' +
    '• /remove stickers <same link>\n\n' +
    'Animated packs work too. Your packs show up in 😊 → Stickers, on all your devices.';
  if (!link) {
    return { reply: help, emotion: 'curious' };
  }
  if (isRemove) {
    return { reply: `Done, I removed that pack from your stickers.${encodeTag(`pkdel:${link}`)}`, emotion: 'curious' };
  }
  if (link.startsWith('tg.') && !telegramStickersConfigured()) {
    return {
      reply: 'Telegram packs are not switched on yet on this server. getstickerpack.com links work already!',
      emotion: 'sad',
    };
  }
  try {
    const meta = await resolvePack(link);
    const animated = meta.stickers.some((s) => s.fmt === 'tgs' || s.fmt === 'webm' || s.fmt === 'gif');
    return {
      reply:
        `Added “${meta.title}” (${meta.stickers.length} ${animated ? 'animated ' : ''}stickers) 🎉\n` +
        `Open 😊 → Stickers to use it.${encodeTag(`pkadd:${link}`)}`,
      emotion: 'excited',
    };
  } catch (err) {
    const msg = err instanceof StickerPackError ? err.message : 'I could not open that pack right now.';
    return { reply: `${msg} Please check the link and try again.`, emotion: 'sad' };
  }
}
