import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Request, Response } from 'express';

/**
 * Serves the 3D buddy model /buddy/neziko.glb (≈250 KB, meshopt + webp).
 *
 * 1. If the file exists in dist/buddy or public/buddy it is served directly.
 * 2. Otherwise it is fetched ONCE from the allow-listed Dropbox mirror below, verified
 *    (glTF magic + size), cached on local disk and served from disk afterwards.
 * Browsers + the PWA service worker cache it, so each user downloads it at most once,
 * and only when the buddy is actually shown (lazy) — it never slows the first page load.
 */
const BUDDY_MODEL_SOURCES: Record<string, string> = {
  'neziko.glb':
    'https://www.dropbox.com/scl/fi/sji4jz5vxl5m1cqep19en/neziko.glb?rlkey=eh3hoe1cexip1wnxih2w7n33t&dl=1',
};

const MAX_MODEL_BYTES = 8 * 1024 * 1024;
const CACHE_DIR = path.join(os.tmpdir(), 'p2p-buddy-models');
const inflight = new Map<string, Promise<string>>();

function localCandidates(file: string): string[] {
  return [
    path.resolve(process.cwd(), 'dist', 'buddy', file),
    path.resolve(process.cwd(), 'public', 'buddy', file),
    path.join(CACHE_DIR, file),
  ];
}

function isGlb(buf: Buffer): boolean {
  return buf.length > 20 && buf.readUInt32LE(0) === 0x46546c67; // "glTF"
}

async function downloadToCache(file: string, url: string): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30_000);
  try {
    const res = await fetch(url, { redirect: 'follow', signal: ctrl.signal });
    if (!res.ok) throw new Error(`mirror HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_MODEL_BYTES) throw new Error('model too large');
    if (!isGlb(buf)) throw new Error('mirror did not return a GLB');
    await fs.promises.mkdir(CACHE_DIR, { recursive: true });
    const target = path.join(CACHE_DIR, file);
    const tmp = `${target}.${process.pid}.${Date.now()}.part`;
    await fs.promises.writeFile(tmp, buf);
    await fs.promises.rename(tmp, target);
    return target;
  } finally {
    clearTimeout(timer);
  }
}

export async function serveBuddyModel(req: Request, res: Response): Promise<void> {
  const file = path.basename(req.path);
  const source = Object.prototype.hasOwnProperty.call(BUDDY_MODEL_SOURCES, file)
    ? BUDDY_MODEL_SOURCES[file]
    : undefined;
  if (!source) {
    res.status(404).type('text/plain').send('Not Found');
    return;
  }

  const sendFile = (filePath: string) => {
    res.setHeader('Content-Type', 'model/gltf-binary');
    res.setHeader('Cache-Control', 'public, max-age=604800');
    res.sendFile(filePath);
  };

  const existing = localCandidates(file).find((p) => fs.existsSync(p));
  if (existing) {
    sendFile(existing);
    return;
  }

  try {
    let job = inflight.get(file);
    if (!job) {
      job = downloadToCache(file, source).finally(() => inflight.delete(file));
      inflight.set(file, job);
    }
    sendFile(await job);
  } catch (err) {
    console.warn(`[buddy-model] ${file}:`, err instanceof Error ? err.message : err);
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).type('text/plain').send('Model temporarily unavailable');
  }
}

/**
 * Shared "mate" animation library (/buddy/mate-clips.json, ≈ 240 KB gzip).
 * One clip pack drives every buddy model (VRM or humanoid GLB) — see src/lib/mate/.
 * Stored gzip-compressed and served with Content-Encoding: gzip.
 * Source order: dist|public/buddy/mate-clips.json.gz → disk cache → Dropbox mirror (once).
 */
const MATE_CLIPS_FILE = 'mate-clips.json.gz';
const MATE_CLIPS_SOURCE =
  'https://www.dropbox.com/scl/fi/cr8ubg4cmh4e7nkfj535d/mate-clips.json.gz?rlkey=psb743398kezsk71ebb86vksw&dl=1';
const MAX_CLIPS_BYTES = 4 * 1024 * 1024;
let mateClipsJob: Promise<string> | null = null;

async function downloadMateClips(): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30_000);
  try {
    const res = await fetch(MATE_CLIPS_SOURCE, { redirect: 'follow', signal: ctrl.signal });
    if (!res.ok) throw new Error(`mirror HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_CLIPS_BYTES) throw new Error('clip pack too large');
    if (buf.length < 1024 || buf[0] !== 0x1f || buf[1] !== 0x8b) throw new Error('mirror did not return a gzip clip pack');
    await fs.promises.mkdir(CACHE_DIR, { recursive: true });
    const target = path.join(CACHE_DIR, MATE_CLIPS_FILE);
    const tmp = `${target}.${process.pid}.${Date.now()}.part`;
    await fs.promises.writeFile(tmp, buf);
    await fs.promises.rename(tmp, target);
    return target;
  } finally {
    clearTimeout(timer);
  }
}

export async function serveMateClips(_req: Request, res: Response): Promise<void> {
  const send = (filePath: string) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Cache-Control', 'public, max-age=604800');
    res.sendFile(filePath);
  };
  const existing = localCandidates(MATE_CLIPS_FILE).find((p) => fs.existsSync(p));
  if (existing) {
    send(existing);
    return;
  }
  try {
    if (!mateClipsJob) mateClipsJob = downloadMateClips().finally(() => (mateClipsJob = null));
    send(await mateClipsJob);
  } catch (err) {
    console.warn('[buddy-model] mate clips:', err instanceof Error ? err.message : err);
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).type('text/plain').send('Animation library temporarily unavailable');
  }
}
