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
const TAG_RE = /\u2060\u2063\u2060([\u200B\u2061\u2062\u2064]{4,256})\u2060\s*$/;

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

export interface ParsedSticker {
  kind: 'noto';
  cp: string;
  /** Plain emoji for previews / copy / old clients. */
  char: string;
}

/** Message text for a built-in sticker: "😂" + invisible id tag. */
export function buildNotoStickerText(cp: string): string {
  return `${notoCpToChar(cp)}${TAG_START}${encodeId(`noto:${cp}`)}${TAG_END}`;
}

/** Returns the sticker carried by a (decrypted) message text, or null for normal text. */
export function parseStickerText(text: string | null | undefined): ParsedSticker | null {
  if (typeof text !== 'string' || text.length > 400 || text.indexOf(TAG_START) < 0) return null;
  const m = TAG_RE.exec(text);
  if (!m) return null;
  const id = decodeId(m[1]);
  if (!id.startsWith('noto:')) return null;
  const cp = id.slice(5);
  if (!isKnownNotoSticker(cp)) return null;
  const char = notoCpToChar(cp);
  // The tag must follow exactly its own emoji (optionally after a forward mark), never real text,
  // so a crafted message cannot hide words behind a sticker.
  const before = text.slice(0, m.index).replace(/^\u2063\u2064{1,9}\u2063/, '');
  if (before !== char) return null;
  return { kind: 'noto', cp, char };
}

/** Text to show in previews / quotes / copy for a sticker message ("😂 Sticker"), else the text itself. */
export function stickerAwareText(text: string | null | undefined): string {
  const s = parseStickerText(text);
  if (s) return `${s.char} Sticker`;
  return typeof text === 'string' ? text : '';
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

/** lottie-web LIGHT build (no expressions / eval), loaded on first use only. */
export function loadLottie(): Promise<LottiePlayer> {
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
  return blob.type === 'image/png' ? 'sticker.png' : 'sticker.webp';
}
