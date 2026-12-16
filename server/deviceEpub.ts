/**
 * Round 33: "the book stays on the device".
 *
 * The browser parses the EPUB with the same parser as the server (parseEpubBytes in epub.ts) and
 * sends only the text structure (chapters + paragraphs + a small cover). The original EPUB goes to
 * Backblaze B2 from the device in the background and is used only at the end to build the
 * translated EPUB.
 *
 * Everything the client sends is untrusted: this module re-validates and rebuilds every field.
 */
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import {
  detectLanguageFromTextAndMeta,
  type EpubAssetCounts,
  type EpubChapter,
  type EpubSegment,
  type SupportedLanguage,
} from './epub.ts';

const gunzipAsync = promisify(zlib.gunzip);

function envMb(name: string, fallback: number, min: number, max: number): number {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.floor(raw)));
}

/** Biggest book accepted by the device flow (the server still loads it once, at export). */
export const DEVICE_EPUB_MAX_MB = envMb('TRANSLATE_DEVICE_EPUB_MAX_MB', 60, 32, 500);
export const DEVICE_EPUB_MAX_BYTES = DEVICE_EPUB_MAX_MB * 1000 * 1000;
/** Each part request stays far below Cloud Run's 32 MiB request limit. B2 needs parts >= 5 MB. */
export const DEVICE_PART_BYTES = 8 * 1024 * 1024;
/** Books up to this size go to B2 in a single request (simple upload, no large-file API). */
export const DEVICE_WHOLE_MAX_BYTES = 16 * 1024 * 1024;
/** Text payload (usually gzip) and its decompressed size. */
export const DEVICE_PAYLOAD_MAX_BYTES = 30 * 1024 * 1024;
export const DEVICE_PAYLOAD_MAX_INFLATED_BYTES = 120 * 1000 * 1000;
const COVER_MAX_BYTES = 3 * 1024 * 1024;

export function deviceUploadTotalParts(size: number): number {
  return Math.max(1, Math.ceil(size / DEVICE_PART_BYTES));
}

export function deviceUploadPartLength(size: number, partNumber: number): number {
  const total = deviceUploadTotalParts(size);
  if (partNumber < 1 || partNumber > total) return -1;
  if (partNumber < total) return DEVICE_PART_BYTES;
  return size - DEVICE_PART_BYTES * (total - 1);
}

export interface DeviceOriginalInfo {
  size: number;
  sha256: string;
  /** Filled when the device finished uploading the original to B2 (best effort; B2 lookup is the fallback). */
  b2FileId?: string;
  b2FileName?: string;
  uploadedAt?: string;
}

export interface ValidatedDeviceBook {
  fileName: string;
  fileSize: number;
  sha256: string;
  title: string;
  author: string;
  opfLanguage: string;
  detectedLanguage: SupportedLanguage;
  opfPath: string;
  coverZipPath: string | null;
  coverMime: string | null;
  coverData: Buffer | null;
  assetCounts: EpubAssetCounts;
  chapters: EpubChapter[];
}

export class DevicePayloadError extends Error {}

function fail(msg: string): never {
  throw new DevicePayloadError(msg);
}

function str(v: unknown, field: string, maxLen: number, opts: { allowEmpty?: boolean } = {}): string {
  if (typeof v !== 'string') fail(`Invalid book data (${field}).`);
  if (v.length > maxLen) fail(`Invalid book data (${field} too long).`);
  if (!opts.allowEmpty && v.length === 0) fail(`Invalid book data (${field} empty).`);
  return v;
}

function optStr(v: unknown, field: string, maxLen: number): string | null {
  if (v === null || v === undefined) return null;
  return str(v, field, maxLen, { allowEmpty: true }) || null;
}

function clampCount(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(1_000_000, Math.floor(n));
}

function sniffImageMime(buf: Buffer): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 6 && buf.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  // SVG covers (as the classic upload allows); the cover route serves them with a sandbox CSP.
  const head = buf.toString('utf8', 0, Math.min(buf.length, 1024)).replace(/^\uFEFF/, '').trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(head)) return 'image/svg+xml';
  return null;
}

/** gzip / identity body -> parsed JSON (with hard size caps). */
export async function decodeDevicePayload(body: Buffer, encoding: string | undefined): Promise<unknown> {
  if (!Buffer.isBuffer(body) || body.length === 0) fail('Empty book data.');
  let jsonBuf: Buffer;
  if ((encoding || '').toLowerCase() === 'gzip') {
    try {
      jsonBuf = await gunzipAsync(body, { maxOutputLength: DEVICE_PAYLOAD_MAX_INFLATED_BYTES });
    } catch {
      fail('Book data could not be decompressed or is too large.');
    }
  } else {
    jsonBuf = body;
  }
  try {
    return JSON.parse(jsonBuf.toString('utf8'));
  } catch {
    fail('Book data is not valid JSON.');
  }
}

/**
 * Rebuilds a clean parsed book from untrusted client JSON. Shape and limits mirror what
 * parseEpubBytes produces; anything unexpected is rejected (the client then falls back to the
 * classic upload when the file is small enough).
 */
export function validateDeviceBook(raw: unknown, maxBytes: number): ValidatedDeviceBook {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('Invalid book data.');
  const o = raw as Record<string, unknown>;
  if (o.v !== 1) fail('Unsupported book data version.');

  let fileName = str(o.fileName, 'fileName', 400).replace(/[\\/]+/g, '_').replace(/[\u0000-\u001f]/g, '').trim();
  if (!/\.epub$/i.test(fileName)) fail('Only .epub files are supported.');
  if (fileName.length > 200) fileName = `${fileName.slice(0, 190)}.epub`;

  const fileSize = Number(o.fileSize);
  if (!Number.isInteger(fileSize) || fileSize < 32) fail('Invalid book size.');
  if (fileSize > maxBytes) fail(`EPUB file exceeds the ${Math.round(maxBytes / 1e6)} MB maximum size limit.`);

  const sha256 = str(o.sha256, 'sha256', 64).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha256)) fail('Invalid book checksum.');

  const title = (str(o.title, 'title', 2000, { allowEmpty: true }).trim() || 'Untitled Book').slice(0, 500);
  const author = (str(o.author, 'author', 2000, { allowEmpty: true }).trim() || 'Unknown Author').slice(0, 500);
  const opfLanguage = str(o.opfLanguage ?? '', 'opfLanguage', 200, { allowEmpty: true }).trim().slice(0, 64);
  const opfPath = str(o.opfPath, 'opfPath', 1024);

  if (!Array.isArray(o.chapters)) fail('Invalid book data (chapters).');
  const rawChapters = o.chapters as unknown[];
  if (rawChapters.length === 0) fail('This EPUB does not contain any readable XHTML/HTML spine chapters.');
  if (rawChapters.length > 5000) fail('Too many chapters in this EPUB.');

  let totalSegments = 0;
  const chapters: EpubChapter[] = rawChapters.map((rc, chIdx) => {
    if (!rc || typeof rc !== 'object' || Array.isArray(rc)) fail('Invalid book data (chapter).');
    const c = rc as Record<string, unknown>;
    const templateHtml = str(c.templateHtml, 'templateHtml', 16_000_000, { allowEmpty: true });
    if (!Array.isArray(c.segments)) fail('Invalid book data (segments).');
    const rawSegs = c.segments as unknown[];
    if (rawSegs.length > 50_000) fail('Too many paragraphs in one chapter.');
    totalSegments += rawSegs.length;
    if (totalSegments > 400_000) fail('Too many paragraphs in this EPUB.');

    // Every paragraph must have its placeholder in the chapter template (single pass, O(length)).
    const tokens = new Set<number>();
    const tokenRe = /%%SEG_(\d{1,6})%%/g;
    let tm: RegExpExecArray | null;
    while ((tm = tokenRe.exec(templateHtml)) !== null) tokens.add(Number(tm[1]));

    const segments: EpubSegment[] = rawSegs.map((rs, i) => {
      if (!rs || typeof rs !== 'object' || Array.isArray(rs)) fail('Invalid book data (paragraph).');
      const s = rs as Record<string, unknown>;
      if (s.index !== i || s.id !== `seg-${i}`) fail('Invalid book data (paragraph order).');
      if (!tokens.has(i)) fail('Invalid book data (paragraph placeholder).');
      const tagName = str(s.tagName, 'tagName', 24);
      if (!/^[a-z][a-z0-9]*$/.test(tagName)) fail('Invalid book data (tag).');
      const openTag = str(s.openTag, 'openTag', 8192);
      if (!openTag.toLowerCase().startsWith(`<${tagName}`) || !openTag.endsWith('>')) fail('Invalid book data (open tag).');
      const closeTag = str(s.closeTag, 'closeTag', 128);
      if (!/^<\/[A-Za-z][\w:.-]*\s*>$/.test(closeTag)) fail('Invalid book data (close tag).');
      return {
        id: `seg-${i}`,
        index: i,
        tagName,
        openTag,
        closeTag,
        sourceHtml: str(s.sourceHtml, 'sourceHtml', 1_000_000, { allowEmpty: true }),
        plainText: str(s.plainText, 'plainText', 1_000_000, { allowEmpty: true }),
        translatedHtml: null,
      };
    });

    const chTitle = str(c.title ?? '', 'chapter title', 2000, { allowEmpty: true }).trim().slice(0, 140) || `Chapter ${chIdx + 1}`;
    return {
      index: chIdx,
      id: str(c.id, 'chapter id', 512),
      href: str(c.href, 'chapter href', 2048),
      zipPath: str(c.zipPath, 'chapter path', 2048),
      title: chTitle,
      templateHtml,
      segments,
      status: segments.length === 0 ? 'done' : 'pending',
      translatedCount: 0,
    };
  });

  if (totalSegments === 0) {
    fail('This EPUB does not contain any translatable text paragraphs (it may be image-only or scanned).');
  }

  // Cover: optional, small, real raster image only (sniffed; the declared type is not trusted).
  let coverData: Buffer | null = null;
  let coverMime: string | null = null;
  let coverZipPath: string | null = null;
  const coverB64 = optStr(o.coverB64, 'cover', Math.ceil((COVER_MAX_BYTES * 4) / 3) + 8);
  if (coverB64 && /^[A-Za-z0-9+/=\s]+$/.test(coverB64)) {
    const buf = Buffer.from(coverB64, 'base64');
    const sniffed = buf.length > 0 && buf.length <= COVER_MAX_BYTES ? sniffImageMime(buf) : null;
    if (sniffed) {
      coverData = buf;
      coverMime = sniffed;
      coverZipPath = optStr(o.coverZipPath, 'cover path', 2048) || 'cover';
    }
  }

  const ac = (o.assetCounts && typeof o.assetCounts === 'object' ? o.assetCounts : {}) as Record<string, unknown>;
  const assetCounts: EpubAssetCounts = {
    images: clampCount(ac.images),
    stylesheets: clampCount(ac.stylesheets),
    fonts: clampCount(ac.fonts),
    htmlChapters: chapters.length,
    totalFiles: clampCount(ac.totalFiles),
  };

  // Same sample as parseEpubBytes, language detected here (not trusted from the client).
  const sampleText = chapters
    .slice(0, 3)
    .flatMap((c) => c.segments.slice(0, 20).map((s) => s.plainText))
    .join(' ')
    .slice(0, 6000);
  const detectedLanguage = detectLanguageFromTextAndMeta(opfLanguage, sampleText);

  return {
    fileName,
    fileSize,
    sha256,
    title,
    author,
    opfLanguage,
    detectedLanguage,
    opfPath,
    coverZipPath,
    coverMime,
    coverData,
    assetCounts,
    chapters,
  };
}
