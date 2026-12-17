import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Request, Response } from 'express';

/**
 * Round 43: Apple-style colour emoji font (see src/appleEmoji.css).
 *
 * GET /fonts/apple-emoji/v1/apple-emoji-<1..24>.woff2
 *
 * The 24 unicode-range chunks (12.7 MB together, ~400 KB each) are too big for the git repo, so -
 * exactly like the 3D buddy model (buddyModelMirror.ts) - they are fetched ONCE as a single bundle
 * from an allow-listed mirror, every chunk is checked against its pinned SHA-256 below, then written to
 * local disk and served from disk afterwards. Order of sources:
 *   1. dist/fonts/apple-emoji/v1 or public/fonts/apple-emoji/v1 (if someone ships the files),
 *   2. APPLE_EMOJI_BUNDLE_URL (optional env override),
 *   3. the Supabase public bucket mirror, 4. the Dropbox mirror.
 * A chunk that cannot be served returns 404 and the browser simply keeps the device's own emoji.
 * Responses are immutable (versioned path), so browsers + the PWA service worker cache them for a year.
 * Set APPLE_EMOJI_FONT=off to switch the font off (every device then shows its own emoji again).
 *
 * Built from samuelngs/apple-emoji-ttf (MIT tooling; macOS 26 glyphs, Emoji 17) with its web recipe:
 * 96 px CBDT strike, 128-colour PNGs, full GSUB for skin tones / ZWJ families / flags.
 */
const BUNDLE_SOURCES = [
  'https://xnqchabbvyaoecottmsw.supabase.co/storage/v1/object/public/p2p-public/fonts/apple-emoji-v1.bin',
  'https://www.dropbox.com/scl/fi/h8m44a13ubvkli98tlt5o/apple-emoji-v1.bin?rlkey=qu7xmpx0rrrgcag865lg8wwrk&dl=1',
];
const BUNDLE_BYTES = 12_659_152;
const BUNDLE_SHA256 = 'e4b38cf61f0e72bf0c2e6033ee4805a741d7ff1c4c09a52f50e3dea05829857f';

/** [bytes, sha256] of chunk 1..24, in bundle order */
const CHUNKS: ReadonlyArray<readonly [number, string]> = [
  [337568, 'a15b77c65daf10d2054ee3a98f9913b52d6c59ab2583bd7222b4a9919c8f75a4'],
  [553744, 'd5c56933dc6b93f924b0ee87e195c0664e119378dda2ca39d8b388774a5cae5f'],
  [520900, 'a02fb5c6c8959be9037528c746091014600cfb9f8de8cea0f01a4e41aaa10759'],
  [420748, 'e74c4ea2f5efacb8798601c0e7cfcb7f91ee175fd9c9b24f6213320b91fc8a29'],
  [348616, '78cf89eca38fe3081a262593d947a06aa7e2a9cb2b79b64b64a025957aea21ec'],
  [385448, '230804398f02bcdccb923b97903794bbf909edf4698d6963822b39c5172de8e7'],
  [235600, 'e86922c268830b0d26b4b4783f89eefdf9fcb342a426ad2db58079596f139f75'],
  [1922896, '4efdfd515e8d4de6e2b1a0e31417e3e97bbd94e31a89decc93423d2bde045f43'],
  [1922872, '0b044709a2041d9b7c4b6102c071b6a83f9409c6afc0498e064235621136d97d'],
  [405828, '437d3119bc59d545a8dbd84a22d64cc8a78d823e34053d3c8586d7f624e9ae4e'],
  [398828, 'aede0940320230a149641bd6ea29f6e195644c99c4e02a5ec576929c6e58d677'],
  [399148, '102f3c9deafa4577b15cc77c9a0bc123f9397489b822fd7912325893f848adf6'],
  [387352, '5fa9da8d17f196ad69d86e161c47c5602536d35b7605e9096484e91e9c5b8f26'],
  [373348, '4f5c303cf3f03bfc114277ee1564e5e0cd4e35a03f7b40c3c2080ce4d9d7309d'],
  [349752, '8a653cfdf93e5241df8834d8ac16d6d22b042d0c5e83d81bc94b83afc2aeb719'],
  [342812, 'b1c8519a4d39f0284efee1746fb778d3228b9fc8f5fa94d53f05c3399c087885'],
  [383996, '760c5b01c1151991b442be3d94024422b0ca3cd7c8f5d48b355f387295e33145'],
  [400364, '6bfbb21785d59396a66d984cbab71e5171b16167383b6bace6e913f0a45192ea'],
  [408436, '80c48c37a794ca17bdbe2a09bec58db66425e3922a7a080f32c6bde92e989b6a'],
  [134680, '76dead66f75a2bc68cb7ec00f16d55020533cdc93db652c514b1c9ea8907a2b7'],
  [906364, '3c287a1aece0ea152e11e476932af2085ee8f6ef4a58274253ddb7da3c5daffa'],
  [386820, '734c43aac851677a804176cc0c7b30fce555db45bc612f5b80a265a10b8eb188'],
  [409436, 'a280c70177fff3156fcd59159c7616e343586e25b91439a3561236963844ed26'],
  [323596, '68f81879f106500d484c2cbde0b91a3e9e101e48cf810b775dab0f1341420cc6']
];

const CACHE_DIR = path.join(os.tmpdir(), 'p2p-apple-emoji-v1');
const FILE_RE = /^apple-emoji-(\d{1,2})\.woff2$/;
let bundleJob: Promise<void> | null = null;
let lastFailureAt = 0;

function chunkName(n: number): string {
  return `apple-emoji-${n}.woff2`;
}

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function localCandidates(file: string): string[] {
  return [
    path.resolve(process.cwd(), 'dist', 'fonts', 'apple-emoji', 'v1', file),
    path.resolve(process.cwd(), 'public', 'fonts', 'apple-emoji', 'v1', file),
    path.join(CACHE_DIR, file),
  ];
}

async function fetchBundle(url: string): Promise<Buffer> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60_000);
  try {
    const res = await fetch(url, { redirect: 'follow', signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len && len !== BUNDLE_BYTES) throw new Error(`unexpected size ${len}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length !== BUNDLE_BYTES) throw new Error(`unexpected size ${buf.length}`);
    if (sha256(buf) !== BUNDLE_SHA256) throw new Error('checksum mismatch');
    return buf;
  } finally {
    clearTimeout(timer);
  }
}

async function downloadAndUnpack(): Promise<void> {
  const extra = (process.env.APPLE_EMOJI_BUNDLE_URL || '').trim();
  const sources = extra && /^https:\/\//i.test(extra) ? [extra, ...BUNDLE_SOURCES] : BUNDLE_SOURCES;
  let lastErr: unknown = null;
  for (const url of sources) {
    try {
      const buf = await fetchBundle(url);
      await fs.promises.mkdir(CACHE_DIR, { recursive: true });
      let offset = 0;
      for (let i = 0; i < CHUNKS.length; i++) {
        const [size, hash] = CHUNKS[i];
        const part = buf.subarray(offset, offset + size);
        offset += size;
        if (sha256(part) !== hash) throw new Error(`chunk ${i + 1} checksum mismatch`);
        const target = path.join(CACHE_DIR, chunkName(i + 1));
        const tmp = `${target}.${process.pid}.${Date.now()}.part`;
        await fs.promises.writeFile(tmp, part);
        await fs.promises.rename(tmp, target);
      }
      return;
    } catch (err) {
      lastErr = err;
      console.warn(`[apple-emoji] mirror failed (${new URL(url).hostname}): ${err instanceof Error ? err.message : err}`);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('no emoji font mirror reachable');
}

export async function serveAppleEmojiFont(req: Request, res: Response): Promise<void> {
  const file = String(req.params.file || '');
  const m = FILE_RE.exec(file);
  const n = m ? Number(m[1]) : 0;
  if (!m || n < 1 || n > CHUNKS.length || process.env.APPLE_EMOJI_FONT === 'off') {
    res.status(404).type('text/plain').send('Not Found');
    return;
  }
  const send = (filePath: string) => {
    res.setHeader('Content-Type', 'font/woff2');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.sendFile(filePath);
  };
  const existing = localCandidates(file).find((p) => fs.existsSync(p));
  if (existing) {
    send(existing);
    return;
  }
  // After a failed attempt wait a minute before trying the mirrors again (never hammer them).
  if (Date.now() - lastFailureAt < 60_000) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(503).type('text/plain').send('Emoji font is not available right now.');
    return;
  }
  try {
    if (!bundleJob) {
      bundleJob = downloadAndUnpack().finally(() => {
        bundleJob = null;
      });
    }
    await bundleJob;
    const ready = path.join(CACHE_DIR, file);
    if (!fs.existsSync(ready)) throw new Error('chunk missing after download');
    send(ready);
  } catch (err) {
    lastFailureAt = Date.now();
    console.warn(`[apple-emoji] unavailable: ${err instanceof Error ? err.message : err}`);
    if (!res.headersSent) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(503).type('text/plain').send('Emoji font is not available right now.');
    }
  }
}
