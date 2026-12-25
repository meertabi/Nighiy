/**
 * Round 44: background warm-up after login / when the device comes back online.
 *
 * Everything a tap would otherwise have to fetch or build first (sticker packs + thumbnails, emoji list
 * and emoji font chunks, the reaction strip font, lottie, the media viewer) is fetched quietly while the
 * phone is idle, one small step at a time (requestIdleCallback), so the app never feels slow on click.
 *
 * Rules: never during the first seconds after start (chat list + socket first), one request at a time,
 * nothing big on "Data saver" or a 2G connection, and every step is optional - a failure only means
 * that thing loads on first use exactly as before.
 */
import { REACTION_EMOJIS } from '../components/MessageActionMenu.tsx';
import { preloadEmojiPanel } from '../components/EmojiPicker.tsx';
import { NOTO_STICKER_PACKS } from './stickerCatalog.ts';
import {
  fetchPackMeta,
  listFavStickers,
  listImportedPacks,
  listRecentStickers,
  loadLottie,
  loadNotoLottieText,
  packFileUrl,
  type StickerRef,
} from './stickers.ts';

type IdleWindow = Window & {
  requestIdleCallback?: (cb: (d: { timeRemaining: () => number }) => void, o?: { timeout: number }) => number;
};

type NetInfo = { saveData?: boolean; effectiveType?: string; type?: string };

const START_DELAY_MS = 3500;
const THUMBS_PER_PACK = 48;
const MAX_THUMBS_PER_RUN = 480;

function net(): NetInfo {
  try {
    return ((navigator as Navigator & { connection?: NetInfo }).connection || {}) as NetInfo;
  } catch {
    return {};
  }
}

function lowData(): boolean {
  const c = net();
  return Boolean(c.saveData) || c.effectiveType === '2g' || c.effectiveType === 'slow-2g';
}

/** Resolves when the main thread is idle (or after `timeout` ms at the latest). */
function whenIdle(timeout = 2500): Promise<void> {
  return new Promise((resolve) => {
    const w = window as IdleWindow;
    if (w.requestIdleCallback) w.requestIdleCallback(() => resolve(), { timeout });
    else window.setTimeout(resolve, 60);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => window.setTimeout(r, ms));
}

async function inCache(url: string): Promise<boolean> {
  try {
    if (typeof caches === 'undefined') return false;
    return Boolean(await caches.match(url));
  } catch {
    return false;
  }
}

/** Fetches one file at low priority; the service worker (CacheFirst) or the HTTP cache keeps it. */
async function warmFile(url: string): Promise<void> {
  if (await inCache(url)) return;
  try {
    const res = await fetch(url, { credentials: 'same-origin', priority: 'low' } as RequestInit);
    // read the body so the cache entry is complete
    if (res.ok) await res.arrayBuffer();
  } catch {
    // offline: next run
  }
}

let running = false;
const done = new Set<string>();

async function step(key: string, fn: () => Promise<unknown>, alive: () => boolean): Promise<void> {
  if (done.has(key) || !alive()) return;
  await whenIdle();
  if (!alive()) return;
  try {
    await fn();
    done.add(key);
  } catch {
    // optional step
  }
}

function stickerThumbUrls(owner: string): Promise<string[]> {
  return (async () => {
    const urls: string[] = [];
    const seen = new Set<string>();
    const push = (u: string) => {
      if (!seen.has(u)) {
        seen.add(u);
        urls.push(u);
      }
    };
    const refs: StickerRef[] = [...listRecentStickers(owner), ...listFavStickers(owner)];
    for (const r of refs) if (r.k === 'pack') push(packFileUrl(r.packId, r.i, true, r.u));
    const packs = listImportedPacks(owner);
    // pack icons first (the folder strip), then the first rows of every pack
    for (const p of packs) if (typeof p.thumbI === 'number' && p.thumbU) push(packFileUrl(p.id, p.thumbI, true, p.thumbU));
    for (const p of packs) {
      const meta = await fetchPackMeta(p.id); // device copy, or one server call that is then stored
      if (!meta) continue;
      for (const st of meta.stickers.slice(0, THUMBS_PER_PACK)) push(packFileUrl(meta.id, st.i, true, st.u));
      await whenIdle(1500);
    }
    return urls.slice(0, MAX_THUMBS_PER_RUN);
  })();
}

async function run(owner: string, alive: () => boolean): Promise<void> {
  if (running) return;
  running = true;
  try {
    // 1. reaction strip (long-press menu) font chunks + emoji panel data / first-screen font chunks
    await step(
      'reaction-font',
      () => document.fonts?.load('22px "P2P Apple Emoji"', REACTION_EMOJIS.join('')) ?? Promise.resolve(),
      alive
    );
    await step('emoji-panel', () => preloadEmojiPanel(), alive);

    // 2. code that menus / viewers load on first use
    await step('lottie', () => loadLottie(), alive);
    await step('media-viewer', () => import('../components/MediaViewer.tsx'), alive);

    // 3. stickers: pack details (stored on the device) + thumbnails of recents, favourites and packs
    if (!lowData()) {
      await step(
        `sticker-thumbs:${owner}`,
        async () => {
          const urls = await stickerThumbUrls(owner);
          for (let i = 0; i < urls.length && alive(); i += 2) {
            await whenIdle(2000);
            await Promise.all(urls.slice(i, i + 2).map(warmFile));
          }
          if (!alive()) throw new Error('stopped');
        },
        alive
      );
      // built-in animated stickers that are shown first (recents / favourites / first pack)
      await step(
        `noto:${owner}`,
        async () => {
          const cps = new Set<string>();
          for (const r of [...listRecentStickers(owner), ...listFavStickers(owner)]) if (r.k === 'noto') cps.add(r.cp);
          for (const cp of NOTO_STICKER_PACKS[0]?.items || []) cps.add(cp);
          for (const cp of cps) {
            if (!alive()) throw new Error('stopped');
            await whenIdle(2000);
            await loadNotoLottieText(cp);
          }
        },
        alive
      );
    }

    // 4. the rest of the emoji font (12 MB in 24 chunks) - only on a good connection that isn't metered
    const c = net();
    if (!lowData() && c.type !== 'cellular' && (c.effectiveType === undefined || c.effectiveType === '4g')) {
      await step(
        'emoji-font-all',
        async () => {
          const faces: FontFace[] = [];
          document.fonts?.forEach((f) => {
            if (f.family.replace(/["']/g, '') === 'P2P Apple Emoji' && f.status === 'unloaded') faces.push(f);
          });
          for (const f of faces) {
            if (!alive()) throw new Error('stopped');
            await whenIdle(4000);
            await f.load().catch(() => null);
            await sleep(400);
          }
        },
        alive
      );
    }
  } finally {
    running = false;
  }
}

/**
 * Starts the background warm-up for a logged-in user. Runs again (only the unfinished steps) whenever
 * the device comes back online. Returns a stop function.
 */
export function startIdlePreload(owner: string): () => void {
  if (!owner || typeof window === 'undefined') return () => {};
  let stopped = false;
  const alive = () => !stopped && navigator.onLine !== false;
  const kick = () => {
    window.setTimeout(() => {
      if (!stopped) void run(owner, alive);
    }, START_DELAY_MS);
  };
  kick();
  window.addEventListener('online', kick);
  return () => {
    stopped = true;
    window.removeEventListener('online', kick);
  };
}
