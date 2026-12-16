/**
 * Round 33: parses the EPUB on the user's device (same parser as the server, so chapter and
 * paragraph ids match) and prepares the small text payload for /api/translate/upload-parsed.
 * Runs in a Web Worker so big books never freeze the page.
 */
import { parseEpubBytes } from '../../server/epub.ts';

type InMsg =
  | { type: 'prepare'; file: Blob; fileName: string; maxBytes: number; payloadMaxBytes: number }
  | { type: 'hash'; file: Blob };

const COVER_MAX_BYTES = 3 * 1024 * 1024;

// Worker global (typed loosely: the project compiles with the DOM lib, not the WebWorker lib).
const ctx = self as unknown as {
  postMessage: (msg: unknown, transfer?: Transferable[]) => void;
  onmessage: ((ev: MessageEvent<InMsg>) => void) | null;
  crypto: Crypto;
};

function toHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + step)));
  }
  return btoa(bin);
}

async function gzipOrPlain(text: string): Promise<{ body: ArrayBuffer; encoding: 'gzip' | 'identity' }> {
  const plain = new TextEncoder().encode(text);
  if (typeof CompressionStream === 'undefined') {
    return { body: plain.buffer as ArrayBuffer, encoding: 'identity' };
  }
  try {
    const stream = new Blob([plain]).stream().pipeThrough(new CompressionStream('gzip'));
    const body = await new Response(stream).arrayBuffer();
    return { body, encoding: 'gzip' };
  } catch {
    return { body: plain.buffer as ArrayBuffer, encoding: 'identity' };
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (!ctx.crypto?.subtle) throw new Error('This browser cannot check the book file.');
  return toHex(await ctx.crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
}

ctx.onmessage = async (ev: MessageEvent<InMsg>) => {
  const msg = ev.data;
  try {
    const bytes = new Uint8Array(await msg.file.arrayBuffer());
    if (msg.type === 'hash') {
      ctx.postMessage({ ok: true, type: 'hash', sha256: await sha256Hex(bytes), size: bytes.length });
      return;
    }
    const sha256 = await sha256Hex(bytes);
    const parsed = await parseEpubBytes(bytes, msg.maxBytes);
    const coverB64 =
      parsed.coverData && parsed.coverData.length > 0 && parsed.coverData.length <= COVER_MAX_BYTES
        ? toBase64(parsed.coverData)
        : null;
    const payload = {
      v: 1,
      fileName: msg.fileName,
      fileSize: bytes.length,
      sha256,
      title: parsed.title,
      author: parsed.author,
      opfLanguage: parsed.opfLanguage,
      opfPath: parsed.opfPath,
      coverZipPath: coverB64 ? parsed.coverZipPath : null,
      coverMime: coverB64 ? parsed.coverMime : null,
      coverB4: coverB64,
      assetCounts: parsed.assetCounts,
      chapters: parsed.chapters.map((c) => ({
        id: c.id,
        href: c.href,
        zipPath: c.zipPath,
        title: c.title,
        templateHtml: c.templateHtml,
        segments: c.segments.map((s) => ({
          id: s.id,
          index: s.index,
          tagName: s.tagName,
          openTag: s.openTag,
          closeTag: s.closeTag,
          sourceHtml: s.sourceHtml,
          plainText: s.plainText,
        })),
      })),
    };
    const { body, encoding } = await gzipOrPlain(JSON.stringify(payload));
    if (body.byteLength > msg.payloadMaxBytes) {
      ctx.postMessage({ ok: false, error: 'The text of this book is too large to send.', code: 'payload_too_big' });
      return;
    }
    const paragraphs = parsed.chapters.reduce((sum, c) => sum + c.segments.length, 0);
    ctx.postMessage(
      { ok: true, type: 'prepare', body, encoding, sha256, size: bytes.length, title: parsed.title, chapters: parsed.chapters.length, paragraphs },
      [body]
    );
  } catch (err) {
    ctx.postMessage({ ok: false, error: err instanceof Error ? err.message : 'Unable to read this EPUB.', code: 'parse' });
  }
};
