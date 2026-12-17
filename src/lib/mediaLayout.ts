/**
 * Round 37: Telegram / WhatsApp-style media presentation helpers.
 *
 * 1. `buildMediaInfo(file)` runs on the SENDER's device before upload and returns the photo / video size,
 *    the video duration and a tiny preview (a ~32 px blur for photos, a small poster frame for videos).
 *    It travels inside the end-to-end encrypted attachment metadata, so the server never sees it and the
 *    receiver can draw a correctly sized placeholder before the file is downloaded (no layout jump).
 * 2. `computeMediaBox()` sizes a single photo / video bubble: aspect ratio preserved, never stretched,
 *    clamped like Telegram (340 px phones / 420 px desktop, see tweb mediaSizes.ts).
 * 3. `layoutAlbum()` arranges 2-10 photos / videos into justified rows (our own implementation of the
 *    well-known "justified gallery" idea; every tile keeps its pixel aspect ratio and is only cropped by
 *    object-fit: cover when a row has to be clamped).
 */

export interface MediaInfo {
  /** Natural width / height in CSS pixels (EXIF orientation already applied). */
  w?: number;
  h?: number;
  /** Video duration in seconds. */
  dur?: number;
  /** data:image/jpeg;base64 preview (tiny blur for photos, poster frame for videos). */
  thumb?: string;
}

const IMAGE_THUMB_SIDE = 32;
const VIDEO_THUMB_WIDTH = 288;
const VIDEO_THUMB_MAX_CHARS = 24_000;
const IMAGE_THUMB_MAX_CHARS = 3_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const t = window.setTimeout(() => resolve(null), ms);
    p.then(
      (v) => {
        window.clearTimeout(t);
        resolve(v);
      },
      () => {
        window.clearTimeout(t);
        resolve(null);
      }
    );
  });
}

function canvasToJpeg(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  targetW: number,
  quality: number
): string | null {
  try {
    const scale = Math.min(1, targetW / Math.max(1, srcW));
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, w, h);
    const url = canvas.toDataURL('image/jpeg', quality);
    return url.startsWith('data:image/jpeg') ? url : null;
  } catch {
    return null;
  }
}

async function imageInfo(file: File): Promise<MediaInfo> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    const ok = await withTimeout(
      img.decode ? img.decode().then(() => true) : new Promise<boolean>((res, rej) => {
        img.onload = () => res(true);
        img.onerror = rej;
      }),
      4000
    );
    if (!ok || !img.naturalWidth || !img.naturalHeight) return {};
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const side = Math.max(w, h);
    const thumbW = Math.max(1, Math.round((IMAGE_THUMB_SIDE * w) / side));
    const thumb = canvasToJpeg(img, w, h, thumbW, 0.5);
    return { w, h, thumb: thumb && thumb.length <= IMAGE_THUMB_MAX_CHARS ? thumb : undefined };
  } catch {
    return {};
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function videoInfo(file: File): Promise<MediaInfo> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  try {
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.src = url;
    const meta = await withTimeout(
      new Promise<boolean>((res, rej) => {
        video.onloadedmetadata = () => res(true);
        video.onerror = () => rej(new Error('video'));
      }),
      6000
    );
    if (!meta) return {};
    const w = video.videoWidth || undefined;
    const h = video.videoHeight || undefined;
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration * 10) / 10 : undefined;
    const info: MediaInfo = { w, h, dur };
    if (!w || !h) return info;
    const at = dur ? Math.min(1, dur * 0.25) : 0.1;
    const seeked = await withTimeout(
      new Promise<boolean>((res, rej) => {
        video.onseeked = () => res(true);
        video.onerror = () => rej(new Error('seek'));
        try {
          video.currentTime = at;
        } catch (e) {
          rej(e);
        }
      }),
      5000
    );
    if (!seeked) return info;
    let thumb = canvasToJpeg(video, w, h, VIDEO_THUMB_WIDTH, 0.62);
    if (thumb && thumb.length > VIDEO_THUMB_MAX_CHARS) thumb = canvasToJpeg(video, w, h, 200, 0.5);
    if (thumb && thumb.length <= VIDEO_THUMB_MAX_CHARS) info.thumb = thumb;
    return info;
  } catch {
    return {};
  } finally {
    try {
      video.removeAttribute('src');
      video.load();
    } catch {
      // ignore
    }
    URL.revokeObjectURL(url);
  }
}

/** Best-effort: never throws, never blocks an upload for more than a few seconds. */
export async function buildMediaInfo(file: File): Promise<MediaInfo> {
  if (typeof document === 'undefined') return {};
  const type = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();
  try {
    if (type.startsWith('image/') && !type.includes('svg') && !/\.(heic|heif)$/.test(name)) {
      return (await withTimeout(imageInfo(file), 6000)) || {};
    }
    if (type.startsWith('video/') || /\.(mp4|webm|mov|m4v|3gp|mkv)$/.test(name)) {
      return (await withTimeout(videoInfo(file), 12000)) || {};
    }
  } catch {
    // ignore
  }
  return {};
}

/** Only well-formed values from the (decrypted) metadata are trusted for layout. */
export function readMediaInfo(meta: unknown): MediaInfo {
  if (!meta || typeof meta !== 'object') return {};
  const m = meta as Record<string, unknown>;
  const num = (v: unknown, max: number) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max ? v : undefined;
  const thumb =
    typeof m.thumb === 'string' && m.thumb.startsWith('data:image/jpeg;base64,') && m.thumb.length <= 40_000
      ? m.thumb
      : undefined;
  return { w: num(m.w, 40_000), h: num(m.h, 40_000), dur: num(m.dur, 60 * 60 * 24), thumb };
}

export function formatMediaDuration(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds)) return '';
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

// ------------------------------------------------------------------------------------------- sizing

export interface MediaBox {
  w: number;
  h: number;
}

export function mediaDesignWidth(): number {
  if (typeof window === 'undefined') return 300;
  return window.innerWidth >= 640 ? 360 : 300;
}

/** Single photo / video bubble size (design px; rendered with max-width:100% + aspect-ratio). */
export function computeMediaBox(w?: number, h?: number, maxW = mediaDesignWidth()): MediaBox {
  const maxH = maxW >= 360 ? 400 : 360;
  const minW = 150;
  const minH = 110;
  if (!w || !h) return { w: Math.min(maxW, 260), h: Math.round(Math.min(maxW, 260) * 0.75) };
  // fit inside the max box; small pictures grow at most 2x (then the minimum size takes over)
  const scale = Math.min(maxW / w, maxH / h, Math.max(2, minW / w, minH / h));
  let bw = w * scale;
  let bh = h * scale;
  // Small images are scaled up to a comfortable size (Telegram does the same), extreme panoramas or
  // very tall shots are clamped and then cropped by object-fit: cover - never stretched.
  if (bw < minW) bw = minW;
  if (bh < minH) bh = minH;
  bw = Math.min(maxW, bw);
  bh = Math.min(maxH, bh);
  return { w: Math.round(bw), h: Math.round(bh) };
}

// ------------------------------------------------------------------------------------------- albums

export interface AlbumTile {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AlbumLayout {
  width: number;
  height: number;
  tiles: AlbumTile[];
}

/**
 * Justified rows: picks the row breaks (1-4 items per row) whose heights stay closest to a target height,
 * via a small dynamic programme. Every row fills the full width exactly.
 */
export function layoutAlbum(sizes: Array<{ w?: number; h?: number }>, width = mediaDesignWidth(), spacing = 2): AlbumLayout {
  const n = sizes.length;
  if (n === 0) return { width, height: 0, tiles: [] };
  const ratios = sizes.map((s) => {
    const r = s.w && s.h ? s.w / s.h : 1;
    return Math.max(0.5, Math.min(2.4, r));
  });
  if (n === 1) {
    const box = computeMediaBox(sizes[0].w, sizes[0].h, width);
    return { width: box.w, height: box.h, tiles: [{ x: 0, y: 0, w: box.w, h: box.h }] };
  }
  if (n === 3 && ratios[0] < 0.8) return heroLeftThree(ratios, width, spacing);
  const target = n <= 2 ? width * 0.75 : n <= 4 ? width * 0.5 : width * 0.42;
  const minRowH = width * 0.28;
  const maxRowH = width * 0.95;
  const rowHeight = (from: number, to: number) => {
    let sum = 0;
    for (let i = from; i < to; i += 1) sum += ratios[i];
    return (width - spacing * (to - from - 1)) / sum;
  };
  // best[i] = minimal cost to lay out items [0, i)
  const best = new Array<number>(n + 1).fill(Number.POSITIVE_INFINITY);
  const prev = new Array<number>(n + 1).fill(-1);
  best[0] = 0;
  for (let i = 1; i <= n; i += 1) {
    for (let k = 1; k <= 4 && i - k >= 0; k += 1) {
      const from = i - k;
      const h = rowHeight(from, i);
      const clamped = Math.max(minRowH, Math.min(maxRowH, h));
      // a row with a single item is only worth it for wide shots (or the 2-item stacked layout)
      const lonePenalty = k === 1 && n > 2 ? (0.6 * target) ** 2 : 0;
      // tiles thinner than ~22% of the album are unreadable -> strongly avoided
      let thinPenalty = 0;
      let sum = 0;
      for (let j = from; j < i; j += 1) sum += ratios[j];
      for (let j = from; j < i; j += 1) {
        const tw = ((width - spacing * (k - 1)) * ratios[j]) / sum;
        if (tw < width * 0.22) thinPenalty += 8 * (width * 0.22 - tw) ** 2;
      }
      const cost = best[from] + (clamped - target) ** 2 + 4 * (h - clamped) ** 2 + lonePenalty + thinPenalty;
      if (cost < best[i]) {
        best[i] = cost;
        prev[i] = from;
      }
    }
  }
  const rows: Array<[number, number]> = [];
  for (let i = n; i > 0; i = prev[i]) {
    const from = prev[i] < 0 ? 0 : prev[i];
    rows.unshift([from, i]);
    if (prev[i] < 0) break;
  }
  const tiles: AlbumTile[] = [];
  let y = 0;
  rows.forEach(([from, to], rowIdx) => {
    const h = Math.round(Math.max(minRowH, Math.min(maxRowH, rowHeight(from, to))));
    let sum = 0;
    for (let i = from; i < to; i += 1) sum += ratios[i];
    const free = width - spacing * (to - from - 1);
    let x = 0;
    for (let i = from; i < to; i += 1) {
      const w = i === to - 1 ? width - x : Math.round((free * ratios[i]) / sum);
      tiles.push({ x, y, w, h });
      x += w + spacing;
    }
    y += h + (rowIdx < rows.length - 1 ? spacing : 0);
  });
  return { width, height: y, tiles };
}

/** 3 items with a portrait first: tall hero on the left, two stacked on the right (Telegram's layout). */
function heroLeftThree(ratios: number[], width: number, spacing: number): AlbumLayout {
  const [r0, r1, r2] = ratios;
  const inv = 1 / r1 + 1 / r2;
  let H = ((width - spacing) * inv + spacing) / (1 + r0 * inv);
  H = Math.max(width * 0.6, Math.min(width * 1.15, H));
  const L = Math.round(Math.max(width * 0.35, Math.min(width * 0.62, H * r0)));
  const R = width - spacing - L;
  const h1 = Math.round(((H - spacing) * (1 / r1)) / inv);
  const Hr = Math.round(H);
  return {
    width,
    height: Hr,
    tiles: [
      { x: 0, y: 0, w: L, h: Hr },
      { x: L + spacing, y: 0, w: R, h: h1 },
      { x: L + spacing, y: h1 + spacing, w: R, h: Hr - h1 - spacing },
    ],
  };
}
