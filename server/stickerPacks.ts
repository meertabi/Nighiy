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

import { gifFirstFramePng, isGif, pngThumbnail } from './gifThumb.ts';

export type StickerFormat = 'webp' | 'png' | 'tgs' | 'webm' | 'gif';

export interface PackSticker {
  fmt: StickerFormat;
  emoji: string;
  /** Immutable per-sticker identity (Telegram file_unique_id or getstickerpack sticker_N number). */
  uid?: string;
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
  stickers: { i: number; fmt: StickerFormat; emoji: string; u?: string }[];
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
const FILE_CACHE_MAX_BYTES = 96 * 1024 * 1024;
const FILE_MAX_BYTES = 1024 * 1024;
/** Round 43: animated getstickerpack stickers are 512 px GIFs (seen up to ~4 MB). */
const GIF_MAX_BYTES = 8 * 1024 * 1024;
const TG_PATH_TTL_MS = 50 * 60 * 1000;

const PACK_ID_RE = /^(tg\.[A-Za-z0-9_]{1,64}|gsp\.[a-z0-9][a-z0-9-]{0,99})$/;
const STICKER_UID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const FORCE_REFRESH_COOLDOWN_MS = 30_000;

export function isValidPackId(id: unknown): id is string {
  return typeof id === 'string' && PACK_ID_RE.test(id);
}

export function sanitizeStickerUid(uid: unknown): string | undefined {
  if (typeof uid !== 'string') return undefined;
  const trimmed = uid.trim();
  return STICKER_UID_RE.test(trimmed) ? trimmed : undefined;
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
            file_unique_id?: string;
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
    uid: sanitizeStickerUid(s.file_unique_id),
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
      const num = k + 1;
      return { fmt: e as StickerFormat, emoji: '⭐', uid: String(num), url: gspImageUrl(slug, num, e) };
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
    'gi'
  );
  const seen = new Map<number, PackSticker>();
  for (const m of html.matchAll(re)) {
    const n = Number(m[1]);
    if (seen.has(n)) continue;
    const ext = m[2].toLowerCase() as GspExt;
    seen.set(n, {
      fmt: ext,
      emoji: '⭐',
      uid: String(n),
      url: `https://s3.getstickerpack.com/storage/uploads/sticker-pack/${slug}/sticker_${n}.${ext}`,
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

export async function resolvePack(id: string, forceRefresh = false): Promise<PackMeta> {
  if (!isValidPackId(id)) throw new StickerPackError('Invalid sticker pack.', 400);
  const hit = metaCache.get(id);
  const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && age < (forceRefresh ? FORCE_REFRESH_COOLDOWN_MS : META_TTL_MS)) {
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
    stickers: meta.stickers.map((s, i) => ({
      i,
      fmt: s.fmt,
      emoji: s.emoji,
      ...(s.uid ? { u: s.uid } : {}),
    })),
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

type StickerFile = { buf: Buffer; type: string };

function cacheFile(key: string, out: StickerFile): void {
  const old = fileCache.get(key);
  if (old) {
    fileCacheBytes -= old.buf.length;
    fileCache.delete(key);
  }
  fileCache.set(key, out);
  fileCacheBytes += out.buf.length;
  while (fileCacheBytes > FILE_CACHE_MAX_BYTES && fileCache.size > 1) {
    const oldestKey = fileCache.keys().next().value;
    if (oldestKey === undefined) break;
    const o = fileCache.get(oldestKey);
    fileCache.delete(oldestKey);
    fileCacheBytes -= o?.buf.length || 0;
  }
}

/** R47: last file extension seen per getstickerpack pack (static packs are png, animated gif). */
const gspExtByPack = new Map<string, GspExt>();

/**
 * R47: one getstickerpack original, straight from its fixed storage URL. The sticker URL only depends
 * on (slug, number, extension), so a chat bubble never has to wait for the pack's metadata (resolving a
 * pack the first time / after a restart probes the whole pack and took seconds).
 */
/** Like readLimited, but hands the bytes received so far to `onProgress` (about every 48 KB). */
async function readLimitedProgressive(res: Response, max: number, onProgress: (sofar: Buffer) => boolean): Promise<Buffer> {
  const len = Number(res.headers.get('content-length') || 0);
  if (len && len > max) throw new StickerPackError('Sticker file is too large.', 502);
  if (!res.body) return readLimited(res, max);
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  let lastReport = 0;
  let wanted = true; // the callback returns true once it has what it needs
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    chunks.push(Buffer.from(value));
    total += value.length;
    if (total > max) {
      void reader.cancel().catch(() => {});
      throw new StickerPackError('Sticker file is too large.', 502);
    }
    if (wanted && total - lastReport >= 48 * 1024) {
      lastReport = total;
      try {
        if (onProgress(Buffer.concat(chunks, total))) wanted = false;
      } catch {
        // the callback must never break the download
      }
    }
  }
  return Buffer.concat(chunks, total);
}

async function fetchGspOriginal(
  id: string,
  stickerNumber: number,
  knownUrl?: string,
  knownFmt?: StickerFormat,
  onProgress?: (sofar: Buffer) => boolean
): Promise<Buffer> {
  const slug = id.slice(4);
  const tries: { url: string; fmt: GspExt }[] = [];
  if (knownUrl && knownUrl.startsWith('https://s3.getstickerpack.com/')) {
    tries.push({ url: knownUrl, fmt: (knownFmt === 'gif' || knownFmt === 'webp' ? knownFmt : 'png') as GspExt });
  } else {
    const first = gspExtByPack.get(id) || 'png';
    for (const ext of [first, ...GSP_EXTS.filter((e) => e !== first)]) {
      tries.push({ url: gspImageUrl(slug, stickerNumber, ext), fmt: ext });
    }
  }
  for (const t of tries) {
    let res: Response;
    try {
      res = await fetchWithTimeout(
        t.url,
        { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; P2PChatsStickerImport/1.0)' } },
        t.fmt === 'gif' ? 30_000 : FETCH_TIMEOUT_MS
      );
    } catch {
      continue;
    }
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      continue;
    }
    const max = t.fmt === 'gif' ? GIF_MAX_BYTES : FILE_MAX_BYTES;
    const buf = onProgress && t.fmt === 'gif' ? await readLimitedProgressive(res, max, onProgress) : await readLimited(res, max);
    gspExtByPack.set(id, t.fmt);
    if (gspExtByPack.size > 2000) {
      const oldest = gspExtByPack.keys().next().value;
      if (oldest !== undefined) gspExtByPack.delete(oldest);
    }
    return buf;
  }
  throw new StickerPackError('Sticker file is not available.', 502);
}

/**
 * Bytes of one sticker (thumb=true: small still preview - sticker panel grid and the first paint of a
 * sticker in a chat bubble).
 * R47 (sticker shown blank for ~3 s after sending):
 * - getstickerpack files no longer wait for the pack metadata (see fetchGspOriginal);
 * - stale pack metadata is still used for files (refreshed in the background) - URLs never change;
 * - one upstream download fills BOTH cache entries (original + still), so the receiver's still and the
 *   animation are served from memory;
 * - static PNG stickers get a real ~192 px still (was the full 512 px original, 100-500 KB).
 */
export async function getPackStickerFile(
  id: string,
  index: number,
  thumb: boolean,
  expectedUid?: string
): Promise<StickerFile> {
  if (!isValidPackId(id)) throw new StickerPackError('Invalid sticker pack.', 400);
  if (!Number.isInteger(index) || index < 0 || index >= MAX_STICKERS) {
    throw new StickerPackError('Sticker not found.', 404);
  }
  const uid = sanitizeStickerUid(expectedUid);
  const isTg = id.startsWith('tg.');
  const baseKey = uid ? `${id}/u:${uid}` : `${id}/${index}`;
  const fullKey = baseKey;
  const thumbKey = `${baseKey}t`;
  const key = thumb ? thumbKey : fullKey;
  const hit = fileCache.get(key);
  if (hit) {
    fileCache.delete(key);
    fileCache.set(key, hit);
    return hit;
  }
  const running = fileInflight.get(key);
  if (running) return running;

  const isNumericGspUid = !isTg && Boolean(uid && /^\d{1,3}$/.test(uid));
  const cachedMeta = metaCache.get(id);
  if (cachedMeta && Date.now() - cachedMeta.at >= META_TTL_MS) void resolvePack(id).catch(() => {});

  // Only allow skipping metadata lookup for getstickerpack when we already have the exact immutable
  // upstream sticker file number (?u=<N>). For index-only requests (or any Telegram pack), resolve
  // metadata first so skipped sticker numbers / 0-based packs / reordered packs never serve the wrong sticker.
  let meta: PackMeta | null = cachedMeta?.meta || (isNumericGspUid ? null : await resolvePack(id));
  if (!cachedMeta && isNumericGspUid) void resolvePack(id).catch(() => {});

  let sticker: PackSticker | undefined;
  if (uid) {
    sticker = meta?.stickers.find((x) => x.uid === uid);
    if (!sticker && meta && isTg) {
      const fresh = await resolvePack(id, true);
      meta = fresh;
      sticker = fresh.stickers.find((x) => x.uid === uid);
    }
    if (!sticker && isTg) {
      throw new StickerPackError('Sticker not found.', 404);
    }
    if (!sticker && meta && !isNumericGspUid) {
      throw new StickerPackError('Sticker not found.', 404);
    }
  } else {
    if (!meta || index >= meta.stickers.length) {
      throw new StickerPackError('Sticker not found.', 404);
    }
    sticker = meta.stickers[index];
  }

  if (isTg) {
    const target = sticker!;
    const job = (async (): Promise<StickerFile> => {
      if (thumb && target.fmt !== 'webp' && target.tgThumb) {
        const buf = await tgDownload(target.tgThumb);
        // Telegram thumbnails are webp or jpeg
        const isWebp = buf.toString('ascii', 0, 4) === 'RIFF';
        const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
        if (!isWebp && !isJpeg) throw new StickerPackError('Sticker preview is not available.', 502);
        const out = { buf, type: isWebp ? 'image/webp' : 'image/jpeg' };
        cacheFile(thumbKey, out);
        return out;
      }
      const buf = await tgDownload(String(target.tgFile));
      if (!sniffOk(buf, target.fmt)) throw new StickerPackError('Sticker file is not valid.', 502);
      const out = { buf, type: MIME[target.fmt] };
      cacheFile(fullKey, out);
      if (target.fmt === 'webp') cacheFile(thumbKey, out); // a webp sticker is its own preview
      return out;
    })().finally(() => fileInflight.delete(key));
    fileInflight.set(key, job);
    return job;
  }

  // getstickerpack: ONE upstream download fills both the original and the still. For an animated GIF
  // (1.5-6 MB) the still is cut from the FIRST frame as soon as that frame has arrived (usually within
  // the first 5-10 % of the file), so the receiver's sticker paints long before the whole GIF is here.
  const gspStickerNumber = isNumericGspUid ? Number(uid) : sticker?.uid ? Number(sticker.uid) : index + 1;
  let stillReady: StickerFile | null = null;
  let resolveEarly: (v: StickerFile) => void = () => {};
  const early = new Promise<StickerFile>((r) => {
    resolveEarly = r;
  });
  const both = (async (): Promise<{ full: StickerFile; still: StickerFile }> => {
    const buf = await fetchGspOriginal(id, gspStickerNumber, sticker?.url, sticker?.fmt, (sofar) => {
      if (stillReady) return true;
      if (!isGif(sofar)) return true;
      try {
        stillReady = { buf: gifFirstFramePng(sofar, 192), type: 'image/png' };
      } catch {
        return false; // first frame not complete yet
      }
      cacheFile(thumbKey, stillReady);
      resolveEarly(stillReady);
      return true;
    });
    const isPng = buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG';
    const isWebp = buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
    let full: StickerFile;
    let still: StickerFile;
    if (isGif(buf)) {
      full = { buf, type: 'image/gif' };
      if (stillReady) {
        still = stillReady;
      } else {
        try {
          still = { buf: gifFirstFramePng(buf, 192), type: 'image/png' };
        } catch {
          still = full;
        }
      }
    } else if (isPng || isWebp || isJpeg) {
      full = { buf, type: isPng ? 'image/png' : isWebp ? 'image/webp' : 'image/jpeg' };
      still = full;
      if (isPng && buf.length > 24 * 1024) {
        try {
          const small = pngThumbnail(buf, 192);
          if (small.length < buf.length) still = { buf: small, type: 'image/png' };
        } catch {
          // interlaced / unusual PNG: the original is the preview
        }
      }
    } else {
      throw new StickerPackError('Sticker file is not valid.', 502);
    }
    cacheFile(fullKey, full);
    cacheFile(thumbKey, still);
    return { full, still };
  })();
  const pFull: Promise<StickerFile> = both
    .then((b) => b.full)
    .finally(() => {
      if (fileInflight.get(fullKey) === pFull) fileInflight.delete(fullKey);
    });
  const pStill: Promise<StickerFile> = Promise.race([early, both.then((b) => b.still)])
    .finally(() => {
      if (fileInflight.get(thumbKey) === pStill) fileInflight.delete(thumbKey);
    });
  // Unused branch must not raise an unhandled rejection.
  pFull.catch(() => {});
  pStill.catch(() => {});
  if (!fileInflight.has(fullKey)) fileInflight.set(fullKey, pFull);
  if (!fileInflight.has(thumbKey)) fileInflight.set(thumbKey, pStill);
  return thumb ? pStill : pFull;
}

/** R47: start loading a sticker on the server (sender taps it -> the receiver's request hits memory). */
export function warmPackSticker(id: string, index: number, expectedUid?: string): void {
  if (!isValidPackId(id) || !Number.isInteger(index) || index < 0 || index >= MAX_STICKERS) return;
  const uid = sanitizeStickerUid(expectedUid);
  void getPackStickerFile(id, index, true, uid).catch(() => {});
  if (id.startsWith('tg.')) void getPackStickerFile(id, index, false, uid).catch(() => {});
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
  '• /book <book name or ISBN> - find a book by name or ISBN and get its file or reading link\n' +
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
