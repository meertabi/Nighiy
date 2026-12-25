/**
 * Round 39: Telegram-style stickers.
 *
 * 1) Built-in animated packs (Google Noto, CC BY 4.0 - see stickerCatalog.ts)
 *    - Sending one never uploads a file. The message text is the plain emoji (what old app versions
 *      show) followed by an INVISIBLE tag that carries the sticker id. The whole text is end-to-end
 *      encrypted like any other message, so the server only ever sees ciphertext.
 *    - The animation (a small Lottie JSON) is fetched once through our own server (/api/stickers/...,
 *      strict allow-list, so receivers never talk to a third party), falling back to the Google CDN,
 *      and kept in Cache Storage: after the first view a sticker works offline.
 *
 * 2) Your own stickers made from a photo (StickerMaker)
 *    - Kept ONLY on this device (IndexedDB). Sending one uses the normal encrypted upload, marked as
 *      a sticker inside the encrypted file details; the cloud copy is purged automatically after every
 *      receiver has downloaded it (Round 36 purge), so there is no server storage cost.
 */
import { isKnownNotoSticker, notoCpToChar, notoLottieCdnUrl } from './stickerCatalog.ts';

// ---------------------------------------------------------------------------------------------
// Invisible sticker tag:  WJ U+2063 WJ  <base-4 digits of the ASCII id>  WJ
// Digits use invisible format characters that never join emojis (no ZWJ): 200B 2061 2062 2064.
// ---------------------------------------------------------------------------------------------
const TAG_START = '\u2060\u2063\u2060';
const TAG_END = '\u2060';
const DIGITS = ['\u200B', '\u2061', '\u2062', '\u2064'];
const TAG_RE = /\u2060\u2063\u2060([\u200B\u2061\u2062\u2064]{4,768})\u2060\s*$/;
const STICKER_UID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function encodeId(id: string): string {
  let out = '';
  for (let i = 0; i < id.length; i++) {
    const c = id.charCodeAt(i) & 0xff;
    out += DIGITS[(c >> 6) & 3] + DIGITS[(c >> 4) & 3] + DIGITS[(c >> 2) & 3] + DIGITS[c & 3];
  }
  return out;
}

function decodeId(digits: string): string {
  let out = '';
  for (let i = 0; i + 3 < digits.length; i += 4) {
    let c = 0;
    for (let k = 0; k < 4; k++) c = (c << 2) | DIGITS.indexOf(digits[i + k]);
    out += String.fromCharCode(c);
  }
  return out;
}

/** R43: 'gif' = animated getstickerpack.com sticker. */
export type PackStickerFormat = 'webp' | 'png' | 'tgs' | 'webm' | 'gif';

export type ParsedSticker =
  | {
      kind: 'noto';
      cp: string;
      /** Plain emoji for previews / copy / old clients. */
      char: string;
    }
  | {
      /** Round 40: sticker from an imported pack (Telegram / getstickerpack), sent by reference. */
      kind: 'pack';
      packId: string;
      index: number;
      fmt: PackStickerFormat;
      char: string;
      /** Immutable sticker identity (Telegram file_unique_id or getstickerpack sticker_N number). */
      uid?: string;
    };

const PACK_ID_RE = /^(tg\.[A-Za-z0-9_]{1,64}|gsp\.[a-z0-9][a-z0-9-]{0,99})$/;
const FMT_CODE: Record<PackStickerFormat, string> = { webp: 'w', png: 'p', tgs: 't', webm: 'v', gif: 'g' };
const CODE_FMT: Record<string, PackStickerFormat> = { w: 'webp', p: 'png', t: 'tgs', v: 'webm', g: 'gif' };
const PACK_EMOJI_RE = /^[\p{Extended_Pictographic}\p{Emoji_Component}\uFE0F\u200D]{1,8}$/u;

export function isValidPackId(id: unknown): id is string {
  return typeof id === 'string' && PACK_ID_RE.test(id);
}

function safePackEmoji(e: string | null | undefined): string {
  const v = String(e || '').trim();
  return PACK_EMOJI_RE.test(v) ? v : '⭐';
}

/** Message text for an imported-pack sticker: emoji + invisible "pk:<pack>:<index>:<fmt>[:<uid>]" tag. */
export function buildPackStickerText(
  packId: string,
  index: number,
  fmt: PackStickerFormat,
  emoji: string,
  uid?: string
): string {
  const cleanUid = typeof uid === 'string' && STICKER_UID_RE.test(uid) ? uid : '';
  const payload = cleanUid
    ? `pk:${packId}:${index}:${FMT_CODE[fmt]}:${cleanUid}`
    : `pk:${packId}:${index}:${FMT_CODE[fmt]}`;
  return `${safePackEmoji(emoji)}${TAG_START}${encodeId(payload)}${TAG_END}`;
}

/** Message text for a built-in sticker: "😂" + invisible id tag. */
export function buildNotoStickerText(cp: string): string {
  return `${notoCpToChar(cp)}${TAG_START}${encodeId(`noto:${cp}`)}${TAG_END}`;
}

/** Returns the sticker carried by a (decrypted) message text, or null for normal text. */
export function parseStickerText(text: string | null | undefined): ParsedSticker | null {
  if (typeof text !== 'string' || text.length > 900 || text.indexOf(TAG_START) < 0) return null;
  const m = TAG_RE.exec(text);
  if (!m) return null;
  const id = decodeId(m[1]);
  const before = text.slice(0, m.index).replace(/^\u2063\u2064{1,9}\u2063/, '');
  if (id.startsWith('pk:')) {
    const pm = /^pk:([A-Za-z0-9_.-]{4,110}):(\d{1,3}):([wptvg])(?::([A-Za-z0-9_-]{1,64}))?$/.exec(id);
    if (!pm || !isValidPackId(pm[1]) || !PACK_EMOJI_RE.test(before)) return null;
    return {
      kind: 'pack',
      packId: pm[1],
      index: Number(pm[2]),
      fmt: CODE_FMT[pm[3]],
      char: before,
      ...(pm[4] ? { uid: pm[4] } : {}),
    };
  }
  if (!id.startsWith('noto:')) return null;
  const cp = id.slice(5);
  if (!isKnownNotoSticker(cp)) return null;
  const char = notoCpToChar(cp);
  // The tag must follow exactly its own emoji (optionally after a forward mark), never real text,
  // so a crafted message cannot hide words behind a sticker.
  if (before !== char) return null;
  return { kind: 'noto', cp, char };
}

/** Text to show in previews / quotes / copy for a sticker message ("😂 Sticker"), else the text itself. */
export function stickerAwareText(text: string | null | undefined): string {
  const s = parseStickerText(text);
  if (s) return `${s.char} Sticker`;
  return typeof text === 'string' ? stripMikoPackTag(text) : '';
}

// ---------------------------------------------------------------------------------------------
// Lottie data loading (memory -> Cache Storage -> our server -> Google CDN)
// ---------------------------------------------------------------------------------------------
const CACHE_NAME = 'p2p-stickers-v1';
const memory = new Map<string, string>();
const inflight = new Map<string, Promise<string | null>>();

async function fetchText(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) return null;
    const text = await res.text();
    // Must be a Lottie document (cheap sanity check before it is ever parsed / rendered)
    if (text.length < 50 || text.length > 600_000 || !text.trimStart().startsWith('{')) return null;
    return text;
  } catch {
    return null;
  }
}

/** Raw Lottie JSON text for a built-in sticker (null when unavailable, e.g. offline on first use). */
export function loadNotoLottieText(cp: string): Promise<string | null> {
  if (!isKnownNotoSticker(cp)) return Promise.resolve(null);
  const hit = memory.get(cp);
  if (hit) return Promise.resolve(hit);
  const running = inflight.get(cp);
  if (running) return running;
  const job = (async () => {
    const localUrl = `/api/stickers/noto/${cp}.json`;
    let cache: Cache | null = null;
    try {
      if (typeof caches !== 'undefined') cache = await caches.open(CACHE_NAME);
    } catch {
      cache = null;
    }
    if (cache) {
      try {
        const res = await cache.match(localUrl);
        if (res) {
          const text = await res.text();
          if (text) {
            memory.set(cp, text);
            return text;
          }
        }
      } catch {
        // ignore broken cache entries
      }
    }
    const text = (await fetchText(localUrl)) || (await fetchText(notoLottieCdnUrl(cp)));
    if (!text) return null;
    memory.set(cp, text);
    if (cache) {
      try {
        await cache.put(localUrl, new Response(text, { headers: { 'Content-Type': 'application/json' } }));
      } catch {
        // quota / private mode: memory cache still works
      }
    }
    return text;
  })().finally(() => inflight.delete(cp));
  inflight.set(cp, job);
  return job;
}

type LottiePlayer = typeof import('lottie-web/build/player/lottie_light').default;
let lottiePromise: Promise<LottiePlayer> | null = null;
let lottieRequested = false;

/** Round 41: lottie only if a sticker already loaded it (media focus mode never downloads it). */
export function lottieIfLoaded(): Promise<LottiePlayer> | null {
  return lottieRequested ? loadLottie() : null;
}

/** lottie-web LIGHT build (no expressions / eval), loaded on first use only. */
export function loadLottie(): Promise<LottiePlayer> {
  lottieRequested = true;
  if (!lottiePromise) {
    lottiePromise = import('lottie-web/build/player/lottie_light').then((m) => (m.default || m) as LottiePlayer);
    lottiePromise.catch(() => {
      lottiePromise = null;
    });
  }
  return lottiePromise;
}

// ---------------------------------------------------------------------------------------------
// "My stickers" (made from the user's photos) - stored only on this device
// ---------------------------------------------------------------------------------------------
export interface MySticker {
  id: string;
  owner: string;
  blob: Blob;
  createdAt: number;
}

const DB_NAME = 'p2p-stickers';
const STORE = 'mine';
export const MAX_MY_STICKERS = 60;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const s = db.createObjectStore(STORE, { keyPath: 'id' });
        s.createIndex('by_owner', 'owner');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listMyStickers(owner: string): Promise<MySticker[]> {
  if (!owner) return [];
  try {
    const db = await openDb();
    return await new Promise<MySticker[]>((resolve) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).index('by_owner').getAll(owner);
      req.onsuccess = () =>
        resolve(((req.result as MySticker[]) || []).sort((a, b) => b.createdAt - a.createdAt));
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function saveMySticker(owner: string, blob: Blob): Promise<MySticker | null> {
  if (!owner) return null;
  try {
    const existing = await listMyStickers(owner);
    const db = await openDb();
    const item: MySticker = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      owner,
      blob,
      createdAt: Date.now(),
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      store.put(item);
      // Keep the newest MAX_MY_STICKERS
      existing.slice(MAX_MY_STICKERS - 1).forEach((old) => store.delete(old.id));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return item;
  } catch {
    return null;
  }
}

export async function deleteMySticker(id: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

/** File name used for custom sticker uploads (also lets old app versions show it as a normal photo). */
export function customStickerFileName(blob: Blob): string {
  if (blob.type === 'image/png') return 'sticker.png';
  if (blob.type === 'image/jpeg') return 'sticker.jpg';
  return 'sticker.webp';
}

// ---------------------------------------------------------------------------------------------
// Round 40: imported sticker packs (added by asking Miko: /add stickers <link>)
// The list lives on each device (localStorage). Miko's reply carries an invisible
// "pkadd:<pack>" / "pkdel:<pack>" tag; every device that sees that reply applies it once, so a pack
// added on one device shows up on all of them without any new server storage.
// ---------------------------------------------------------------------------------------------
export interface ImportedPack {
  id: string;
  title: string;
  count: number;
  addedAt: number;
  /** R42: index of the sticker used as the pack's icon in the sticker panel. */
  thumbI?: number;
  thumbFmt?: PackStickerFormat;
  thumbU?: string;
}

export interface PackMetaPublic {
  id: string;
  title: string;
  source: 'telegram' | 'getstickerpack';
  count: number;
  stickers: { i: number; fmt: PackStickerFormat; emoji: string; u?: string }[];
}

const PACKS_KEY = (owner: string) => `p2p_sticker_packs_v1:${owner}`;
const OPS_KEY = (owner: string) => `p2p_sticker_pack_ops_v1:${owner}`;
export const PACKS_CHANGED_EVENT = 'p2p-sticker-packs-changed';
// R42: every pack stays its own folder; Telegram allows ~200 installed sets, keep a generous limit.
const MAX_IMPORTED_PACKS = 120;

let currentStickerOwner = '';
/** Set by the chat screen so leaf components (message bubbles) know whose pack list to use. */
export function setStickerOwner(owner: string | null | undefined): void {
  currentStickerOwner = owner || '';
}
export function getStickerOwner(): string {
  return currentStickerOwner;
}

export function listImportedPacks(owner: string = currentStickerOwner): ImportedPack[] {
  if (!owner) return [];
  try {
    const raw = JSON.parse(localStorage.getItem(PACKS_KEY(owner)) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (p): p is ImportedPack => p && isValidPackId(p.id) && typeof p.title === 'string' && Number.isFinite(p.count)
    );
  } catch {
    return [];
  }
}

function savePacks(owner: string, list: ImportedPack[]): void {
  try {
    localStorage.setItem(PACKS_KEY(owner), JSON.stringify(list.slice(0, MAX_IMPORTED_PACKS)));
  } catch {
    // storage full / private mode
  }
  try {
    window.dispatchEvent(new CustomEvent(PACKS_CHANGED_EVENT));
  } catch {
    // ignore
  }
}

export function hasImportedPack(id: string, owner: string = currentStickerOwner): boolean {
  return listImportedPacks(owner).some((p) => p.id === id);
}

export function removeImportedPack(id: string, owner: string = currentStickerOwner): void {
  if (!owner) return;
  savePacks(
    owner,
    listImportedPacks(owner).filter((p) => p.id !== id)
  );
  // keep favourites / recents of this pack drawable: its stored details are only freed by
  // pruneStoredMeta() when the device runs out of space.
}

const metaMemory = new Map<string, PackMetaPublic>();
const metaInflight = new Map<string, Promise<PackMetaPublic | null>>();

// R44: pack details are kept ON THE DEVICE (Telegram keeps installed sets locally too), so the sticker
// panel draws a pack from local data at once - even right after an app restart, offline, or while the
// server is fetching the pack from Telegram again. The server copy is only used to refresh it quietly.
const META_STORE_PREFIX = 'p2p_sticker_meta_v1:';
const META_REFRESH_MS = 24 * 60 * 60 * 1000;
const metaSavedAt = new Map<string, number>();

type StoredMeta = { at: number; m: [string, string, string, number, [number, PackStickerFormat, string, string?][]] };

function readStoredMeta(id: string): PackMetaPublic | null {
  try {
    const raw = localStorage.getItem(META_STORE_PREFIX + id);
    if (!raw) return null;
    const st = JSON.parse(raw) as StoredMeta;
    const [mid, title, source, count, list] = st.m;
    if (mid !== id || !Array.isArray(list)) return null;
    metaSavedAt.set(id, Number(st.at) || 0);
    return {
      id: mid,
      title: String(title),
      source: source === 'telegram' ? 'telegram' : 'getstickerpack',
      count: Number(count) || list.length,
      stickers: list.map(([i, fmt, emoji, u]) => ({
        i,
        fmt,
        emoji,
        ...(typeof u === 'string' && STICKER_UID_RE.test(u) ? { u } : {}),
      })),
    };
  } catch {
    return null;
  }
}

function writeStoredMeta(meta: PackMetaPublic): void {
  const st: StoredMeta = {
    at: Date.now(),
    m: [
      meta.id,
      meta.title,
      meta.source,
      meta.count,
      meta.stickers.map((x) => (x.u ? [x.i, x.fmt, x.emoji, x.u] : [x.i, x.fmt, x.emoji])),
    ],
  };
  const body = JSON.stringify(st);
  metaSavedAt.set(meta.id, st.at);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      localStorage.setItem(META_STORE_PREFIX + meta.id, body);
      return;
    } catch {
      // Storage full: drop the stored details of packs that are no longer installed, then retry.
      if (!pruneStoredMeta()) return;
    }
  }
}

/** Removes stored pack details nobody on this device uses any more. true when something was freed. */
function pruneStoredMeta(): boolean {
  try {
    const keep = new Set<string>();
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) || '';
      if (!k.startsWith('p2p_sticker_packs_v1:')) continue;
      try {
        for (const p of JSON.parse(localStorage.getItem(k) || '[]')) if (p && p.id) keep.add(String(p.id));
      } catch {
        // ignore
      }
    }
    const drop: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) || '';
      if (k.startsWith(META_STORE_PREFIX) && !keep.has(k.slice(META_STORE_PREFIX.length))) drop.push(k);
    }
    drop.forEach((k) => localStorage.removeItem(k));
    return drop.length > 0;
  } catch {
    return false;
  }
}

/** Pack details already on this device (memory or local storage) - synchronous, no network. */
export function getCachedPackMeta(id: string): PackMetaPublic | null {
  if (!isValidPackId(id)) return null;
  const hit = metaMemory.get(id);
  if (hit) return hit;
  const stored = readStoredMeta(id);
  if (stored) metaMemory.set(id, stored);
  return stored;
}

function fetchPackMetaFromServer(id: string): Promise<PackMetaPublic | null> {
  const running = metaInflight.get(id);
  if (running) return running;
  const job = (async () => {
    try {
      const { apiRequest } = await import('./api.ts');
      const meta = await apiRequest<PackMetaPublic>(`/stickers/pack/${encodeURIComponent(id)}`);
      if (!meta || !Array.isArray(meta.stickers)) return null;
      metaMemory.set(id, meta);
      writeStoredMeta(meta);
      return meta;
    } catch {
      return null;
    }
  })().finally(() => metaInflight.delete(id));
  metaInflight.set(id, job);
  return job;
}

/**
 * Pack details (title + sticker list). Answers from the device copy at once when there is one (and
 * refreshes it from the server in the background once a day); otherwise asks our server.
 * null when unavailable.
 */
export function fetchPackMeta(id: string): Promise<PackMetaPublic | null> {
  if (!isValidPackId(id)) return Promise.resolve(null);
  const local = getCachedPackMeta(id);
  if (local) {
    const missingUid = local.stickers.length > 0 && local.stickers.some((s) => !s.u);
    if (missingUid) return fetchPackMetaFromServer(id).then((fresh) => fresh || local);
    if (Date.now() - (metaSavedAt.get(id) || 0) > META_REFRESH_MS) void fetchPackMetaFromServer(id);
    return Promise.resolve(local);
  }
  return fetchPackMetaFromServer(id);
}

/** Adds a pack to this device's list (fetches its title / size first). */
export async function addImportedPack(id: string, owner: string = currentStickerOwner): Promise<PackMetaPublic | null> {
  if (!owner || !isValidPackId(id)) return null;
  const meta = await fetchPackMeta(id);
  if (!meta) return null;
  const first = meta.stickers[0];
  const list = listImportedPacks(owner).filter((p) => p.id !== id);
  list.unshift({
    id,
    title: meta.title,
    count: meta.count,
    addedAt: Date.now(),
    thumbI: first?.i ?? 0,
    ...(first?.fmt ? { thumbFmt: first.fmt } : {}),
    ...(first?.u ? { thumbU: first.u } : {}),
  });
  savePacks(owner, list);
  return meta;
}

export function packFileUrl(id: string, index: number, thumb = false, uid?: string): string {
  const cleanUid = typeof uid === 'string' && STICKER_UID_RE.test(uid) ? uid : '';
  const qs = cleanUid ? `?u=${encodeURIComponent(cleanUid)}` : '';
  return `/api/stickers/pack/${encodeURIComponent(id)}/${index}${thumb ? 't' : ''}${qs}`;
}

/** Miko's "pkadd:/pkdel:" tag inside a message text (anywhere at the end of normal text). */
export function parseMikoPackOp(text: string | null | undefined): { op: 'add' | 'del'; packId: string } | null {
  if (typeof text !== 'string' || text.length > 4000 || text.indexOf(TAG_START) < 0) return null;
  const m = TAG_RE.exec(text);
  if (!m) return null;
  const id = decodeId(m[1]);
  const om = /^pk(add|del):(.+)$/.exec(id);
  if (!om || !isValidPackId(om[2])) return null;
  return { op: om[1] === 'add' ? 'add' : 'del', packId: om[2] };
}

/** Applies Miko pack add/remove tags once per message id. Returns true when something changed. */
export async function applyMikoPackOps(
  owner: string,
  messages: { id: string; plaintext?: string | null }[]
): Promise<boolean> {
  if (!owner || !messages.length) return false;
  let done: string[] = [];
  try {
    done = JSON.parse(localStorage.getItem(OPS_KEY(owner)) || '[]');
    if (!Array.isArray(done)) done = [];
  } catch {
    done = [];
  }
  const doneSet = new Set(done);
  let changed = false;
  for (const msg of messages) {
    if (!msg?.id || doneSet.has(msg.id)) continue;
    const op = parseMikoPackOp(msg.plaintext);
    if (!op) continue;
    doneSet.add(msg.id);
    done.push(msg.id);
    if (op.op === 'add') {
      if (await addImportedPack(op.packId, owner)) changed = true;
    } else {
      removeImportedPack(op.packId, owner);
      changed = true;
    }
  }
  try {
    localStorage.setItem(OPS_KEY(owner), JSON.stringify(done.slice(-500)));
  } catch {
    // ignore
  }
  return changed;
}

/** Text without Miko's invisible pack tag (for display / copy). */
export function stripMikoPackTag(text: string): string {
  if (!parseMikoPackOp(text)) return text;
  return text.replace(TAG_RE, '');
}

// Animated Telegram stickers (.tgs = gzipped Lottie JSON)
const tgsMemory = new Map<string, string>();
const tgsInflight = new Map<string, Promise<string | null>>();

export function loadTgsText(url: string): Promise<string | null> {
  const hit = tgsMemory.get(url);
  if (hit) return Promise.resolve(hit);
  const running = tgsInflight.get(url);
  if (running) return running;
  const job = (async () => {
    let cache: Cache | null = null;
    try {
      if (typeof caches !== 'undefined') cache = await caches.open(CACHE_NAME);
    } catch {
      cache = null;
    }
    const key = `${url}.json`;
    if (cache) {
      try {
        const res = await cache.match(key);
        if (res) {
          const text = await res.text();
          if (text) {
            tgsMemory.set(url, text);
            return text;
          }
        }
      } catch {
        // ignore
      }
    }
    try {
      if (typeof DecompressionStream === 'undefined') return null;
      const res = await fetch(url, { credentials: 'omit' });
      if (!res.ok || !res.body) return null;
      const stream = res.body.pipeThrough(new DecompressionStream('gzip'));
      const text = await new Response(stream).text();
      if (text.length < 50 || text.length > 4_000_000 || !text.trimStart().startsWith('{')) return null;
      tgsMemory.set(url, text);
      if (tgsMemory.size > 120) {
        const first = tgsMemory.keys().next().value;
        if (first !== undefined) tgsMemory.delete(first);
      }
      if (cache) {
        try {
          await cache.put(key, new Response(text, { headers: { 'Content-Type': 'application/json' } }));
        } catch {
          // quota
        }
      }
      return text;
    } catch {
      return null;
    }
  })().finally(() => tgsInflight.delete(url));
  tgsInflight.set(url, job);
  return job;
}

/** Pack reference carried inside an (encrypted) sticker upload's details. */
export function parseStickerPackRef(
  ref: unknown
): { packId: string; index: number; fmt: PackStickerFormat; uid?: string } | null {
  if (typeof ref !== 'string' || ref.length > 200) return null;
  const m = /^([A-Za-z0-9_.-]{4,110}):(\d{1,3}):(webp|png|tgs|webm|gif)(?::([A-Za-z0-9_-]{1,64}))?$/.exec(ref);
  if (!m || !isValidPackId(m[1])) return null;
  return {
    packId: m[1],
    index: Number(m[2]),
    fmt: m[3] as PackStickerFormat,
    ...(m[4] ? { uid: m[4] } : {}),
  };
}

export function packStickerRef(packId: string, index: number, fmt: PackStickerFormat, uid?: string): string {
  const cleanUid = typeof uid === 'string' && STICKER_UID_RE.test(uid) ? uid : '';
  return cleanUid ? `${packId}:${index}:${fmt}:${cleanUid}` : `${packId}:${index}:${fmt}`;
}

// ---------------------------------------------------------------------------------------------
// Round 42: favourite + recently used stickers (Telegram style). Kept per account on this device
// (localStorage), by reference only (pack id + index / Noto id) - no image data is stored.
// ---------------------------------------------------------------------------------------------
export type StickerRef =
  | { k: 'noto'; cp: string }
  | { k: 'pack'; packId: string; i: number; fmt: PackStickerFormat; emoji: string; u?: string };

export const STICKER_FAVS_CHANGED_EVENT = 'p2p-sticker-favs-changed';
const FAVS_KEY = (owner: string) => `p2p_sticker_favs_v1:${owner}`;
const RECENT_KEY = (owner: string) => `p2p_sticker_recent_v1:${owner}`;
export const MAX_FAV_STICKERS = 40;
const MAX_RECENT_STICKERS = 24;
const FMTS: PackStickerFormat[] = ['webp', 'png', 'tgs', 'webm', 'gif'];

export function stickerRefKey(r: StickerRef): string {
  if (r.k === 'noto') return `n:${r.cp}`;
  return r.u ? `p:${r.packId}:u:${r.u}` : `p:${r.packId}:${r.i}`;
}

function cleanRef(x: unknown): StickerRef | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  if (o.k === 'noto' && typeof o.cp === 'string' && isKnownNotoSticker(o.cp)) return { k: 'noto', cp: o.cp };
  if (
    o.k === 'pack' &&
    isValidPackId(o.packId) &&
    Number.isInteger(o.i) &&
    (o.i as number) >= 0 &&
    (o.i as number) < 1000 &&
    FMTS.includes(o.fmt as PackStickerFormat)
  ) {
    const u = typeof o.u === 'string' && STICKER_UID_RE.test(o.u) ? o.u : undefined;
    return {
      k: 'pack',
      packId: o.packId,
      i: o.i as number,
      fmt: o.fmt as PackStickerFormat,
      emoji: safePackEmoji(o.emoji as string),
      ...(u ? { u } : {}),
    };
  }
  return null;
}

function readRefs(key: string): StickerRef[] {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '[]');
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: StickerRef[] = [];
    for (const item of raw) {
      const r = cleanRef(item);
      if (!r) continue;
      const k = stickerRefKey(r);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(r);
    }
    return out;
  } catch {
    return [];
  }
}

function writeRefs(key: string, list: StickerRef[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // storage full / private mode
  }
  try {
    window.dispatchEvent(new CustomEvent(STICKER_FAVS_CHANGED_EVENT));
  } catch {
    // ignore
  }
}

export function listFavStickers(owner: string = currentStickerOwner): StickerRef[] {
  return owner ? readRefs(FAVS_KEY(owner)) : [];
}

export function isFavSticker(ref: StickerRef, owner: string = currentStickerOwner): boolean {
  const k = stickerRefKey(ref);
  return listFavStickers(owner).some((r) => stickerRefKey(r) === k);
}

/** Adds / removes a favourite. Returns the new state (true = now a favourite). */
export function toggleFavSticker(ref: StickerRef, owner: string = currentStickerOwner): boolean {
  if (!owner) return false;
  const k = stickerRefKey(ref);
  const list = listFavStickers(owner);
  const had = list.some((r) => stickerRefKey(r) === k);
  const next = had ? list.filter((r) => stickerRefKey(r) !== k) : [ref, ...list].slice(0, MAX_FAV_STICKERS);
  writeRefs(FAVS_KEY(owner), next);
  return !had;
}

export function listRecentStickers(owner: string = currentStickerOwner): StickerRef[] {
  return owner ? readRefs(RECENT_KEY(owner)) : [];
}

export function pushRecentSticker(ref: StickerRef, owner: string = currentStickerOwner): void {
  if (!owner) return;
  const k = stickerRefKey(ref);
  const next = [ref, ...listRecentStickers(owner).filter((r) => stickerRefKey(r) !== k)].slice(0, MAX_RECENT_STICKERS);
  writeRefs(RECENT_KEY(owner), next);
}

export function clearRecentStickers(owner: string = currentStickerOwner): void {
  if (owner) writeRefs(RECENT_KEY(owner), []);
}

/** Round 42: tap on a sticker inside a chat -> the app opens that sticker's pack (Telegram style). */
export const OPEN_STICKER_PACK_EVENT = 'p2p-open-sticker-pack';
export type OpenStickerPackDetail = { kind: 'pack'; packId: string; focus?: number } | { kind: 'noto'; packId: string; focus?: string };

export function openStickerPack(detail: OpenStickerPackDetail): void {
  try {
    window.dispatchEvent(new CustomEvent<OpenStickerPackDetail>(OPEN_STICKER_PACK_EVENT, { detail }));
  } catch {
    // ignore
  }
}
