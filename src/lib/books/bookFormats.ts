/**
 * P2P Books — file formats.
 *  - hashFile(): content fingerprint used as the book id on every device
 *  - detectFormat(): EPUB, MOBI/AZW3 (Kindle, DRM-free), FB2, CBZ comics, PDF, TXT
 *  - openBookObject(): returns a book object for the foliate-js renderer (the engine used by
 *    Readest and Foliate). TXT is converted to chapters here; PDF uses pdf.js (pdfBook.ts).
 *  - readBookInfo(): title, author and a small cover thumbnail for the library.
 */
import type { BookFormat } from './bookStore.ts';
import { detectBookLanguage } from './bookLang.ts';

export const SUPPORTED_EXT = ['epub', 'mobi', 'azw3', 'azw', 'prc', 'fb2', 'fbz', 'cbz', 'pdf', 'txt'];
export const MAX_BOOK_BYTES = 300 * 1024 * 1024;

const hex = (buf: ArrayBuffer) =>
  Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

/** FNV-1a 64-bit-ish fallback for non-secure contexts (plain http) where crypto.subtle is missing. */
function fallbackHash(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i += 1) {
    h1 = Math.imul(h1 ^ bytes[i], 16777619) >>> 0;
    h2 = Math.imul(h2 ^ bytes[(i * 7) % bytes.length], 2246822519) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).repeat(2);
}

/**
 * Fingerprint of the file content: SHA-256 over the size + 1 KB samples at 256 B, 1 KB, 4 KB, 16 KB …
 * (the KOReader "partial" sampling idea) + the last 4 KB. Fast even for a 300 MB PDF, and the same
 * file gives the same id on any phone, PC or browser — no matter what the file is called.
 */
export async function hashFile(file: Blob): Promise<string> {
  const size = file.size;
  const parts: ArrayBuffer[] = [];
  const head = new ArrayBuffer(8);
  new DataView(head).setFloat64(0, size);
  parts.push(head);
  for (let i = -1; i <= 10; i += 1) {
    const off = i < 0 ? 256 : 1024 * 4 ** i;
    if (off >= size) break;
    parts.push(await file.slice(off, off + 1024).arrayBuffer());
  }
  if (size > 4096) parts.push(await file.slice(size - 4096).arrayBuffer());
  const data = new Uint8Array(await new Blob(parts).arrayBuffer());
  try {
    if (globalThis.crypto?.subtle) return hex(await crypto.subtle.digest('SHA-256', data)).slice(0, 40);
  } catch {
    // fall through
  }
  return fallbackHash(data).slice(0, 32);
}

const extOf = (name: string) => (name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '').replace('fb2.zip', 'fbz');

export async function detectFormat(file: File): Promise<BookFormat | null> {
  const name = file.name.toLowerCase();
  const ext = name.endsWith('.fb2.zip') ? 'fbz' : extOf(name);
  const head = new Uint8Array(await file.slice(0, 80).arrayBuffer());
  const ascii = (a: number, b: number) => String.fromCharCode(...head.slice(a, b));
  const isZip = head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
  if (ascii(0, 4) === '%PDF') return 'pdf';
  if (isZip) {
    if (ext === 'cbz') return 'cbz';
    if (ext === 'fbz') return 'fb2';
    return 'epub';
  }
  if (ascii(60, 68) === 'BOOKMOBI' || ascii(60, 68) === 'TEXtREAd') return ext === 'azw3' ? 'azw3' : 'mobi';
  if (ext === 'fb2') return 'fb2';
  if (ext === 'txt' || file.type.startsWith('text/')) return 'txt';
  const sample = new TextDecoder().decode(await file.slice(0, 2048).arrayBuffer());
  if (/<FictionBook/i.test(sample)) return 'fb2';
  // Plain text without extension: mostly printable characters
  const printable = sample.replace(/[\x00-\x08\x0E-\x1F]/g, '');
  if (sample.length > 0 && printable.length / sample.length > 0.97) return 'txt';
  return null;
}

/** The renderer picks the parser from the file name, so give it the right extension. */
function namedFile(file: Blob, format: BookFormat, original?: string): File {
  const ext = format === 'azw3' ? 'azw3' : format === 'fb2' && original?.toLowerCase().endsWith('.fbz') ? 'fbz' : format;
  return new File([file], `book.${ext}`, { type: file.type || '' });
}

// ---------------------------------------------------------------------------
// TXT → chapters
// ---------------------------------------------------------------------------
const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function decodeText(buf: ArrayBuffer): string {
  const utf8 = new TextDecoder('utf-8').decode(buf);
  const bad = (utf8.match(/\uFFFD/g) || []).length;
  if (bad > 20 && bad / Math.max(1, utf8.length) > 0.001) {
    try {
      return new TextDecoder('windows-1252').decode(buf);
    } catch {
      return utf8;
    }
  }
  return utf8.replace(/^\uFEFF/, '');
}

const CHAPTER_RE =
  /^\s{0,4}((chapter|part|book|prologue|epilogue|section)\b[^\n]{0,70}|(باب|حصہ|فصل)\s*[^\n]{0,60}|第[0-9零一二三四五六七八九十百千]+[章回节卷][^\n]{0,40}|[IVXLC]{1,7}\.?\s*$)\s*$/gim;

async function makeTxtBook(file: Blob, title: string) {
  const text = decodeText(await file.arrayBuffer());
  const starts: { at: number; label: string }[] = [];
  CHAPTER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CHAPTER_RE.exec(text)) && starts.length < 2000) {
    starts.push({ at: m.index, label: m[0].trim().slice(0, 80) });
  }
  const chunks: { label: string; body: string }[] = [];
  if (starts.length >= 2) {
    if (starts[0].at > 200) chunks.push({ label: title, body: text.slice(0, starts[0].at) });
    starts.forEach((s, i) => chunks.push({ label: s.label, body: text.slice(s.at, starts[i + 1]?.at ?? text.length) }));
  } else {
    // No headings: split every ~40k characters at a paragraph break.
    let pos = 0;
    let n = 1;
    while (pos < text.length) {
      let end = Math.min(text.length, pos + 40000);
      if (end < text.length) {
        const brk = text.indexOf('\n\n', end);
        end = brk > 0 && brk - end < 8000 ? brk : end;
      }
      chunks.push({ label: `Part ${n}`, body: text.slice(pos, end) });
      pos = end;
      n += 1;
    }
  }
  if (!chunks.length) chunks.push({ label: title, body: text });
  const htmlOf = (c: { label: string; body: string }, i: number) => {
    const paras = c.body
      .split(/\n\s*\n|\r\n\s*\r\n/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p, j) =>
        j === 0 && starts.length >= 2 && i > 0
          ? `<h2>${escapeHtml(p.split('\n')[0])}</h2>${p.includes('\n') ? `<p>${escapeHtml(p.split('\n').slice(1).join(' '))}</p>` : ''}`
          : `<p>${escapeHtml(p).replace(/\n/g, '<br/>')}</p>`
      )
      .join('\n');
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(c.label)}</title></head><body>${paras}</body></html>`;
  };
  const urls = new Map<number, string>();
  const sections = chunks.map((c, i) => {
    const html = htmlOf(c, i);
    return {
      id: i,
      size: html.length,
      linear: 'yes',
      load: () => {
        let u = urls.get(i);
        if (!u) {
          u = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
          urls.set(i, u);
        }
        return u;
      },
      unload: () => {
        const u = urls.get(i);
        if (u) URL.revokeObjectURL(u);
        urls.delete(i);
      },
      createDocument: () => new DOMParser().parseFromString(html, 'text/html'),
    };
  });
  return {
    sections,
    dir: 'ltr',
    toc: chunks.map((c, i) => ({ label: c.label, href: `#${i}` })),
    metadata: { title },
    rendition: {},
    resolveHref: (href: string) => {
      const index = Number(String(href).replace(/^#/, '')) || 0;
      return { index, anchor: (doc: Document) => doc.body };
    },
    splitTOCHref: (href: string) => [Number(String(href).replace(/^#/, '')) || 0, null],
    getTOCFragment: (doc: Document) => doc.body,
    isExternal: (href: string) => /^(https?:|mailto:)/i.test(href),
  };
}

// ---------------------------------------------------------------------------
// Open + info
// ---------------------------------------------------------------------------
export function stripExt(name: string): string {
  return name.replace(/\.(fb2\.zip|[a-z0-9]{2,5})$/i, '').replace(/[_]+/g, ' ').trim() || 'Untitled';
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function openBookObject(file: Blob, format: BookFormat, fileName = 'book'): Promise<any> {
  if (format === 'txt') return makeTxtBook(file, stripExt(fileName));
  if (format === 'pdf') {
    const { makePdfBook } = await import('./pdfBook.ts');
    return makePdfBook(file);
  }
  const { makeBook } = await import('foliate-js/view.js');
  const book = await makeBook(namedFile(file, format, fileName));
  return sanitizeSections(book);
}

// ---------------------------------------------------------------------------
// Book pages are same-origin blob: iframes. A book must never run code inside P2P, so every
// chapter is cleaned before it is shown: <script>, on* handlers, javascript: links and nested
// frames/objects are removed. Pure HTML + CSS + images keep working exactly as before.
// ---------------------------------------------------------------------------
const HTML_TYPES = /^(application\/xhtml\+xml|text\/html|image\/svg\+xml)/i;

function cleanMarkup(text: string, type: string): string {
  const mime = (type.split(';')[0] || 'text/html') as DOMParserSupportedType;
  let doc = new DOMParser().parseFromString(text, mime);
  if (doc.querySelector('parsererror')) doc = new DOMParser().parseFromString(text, 'text/html');
  // Elements are neutralised in place (never removed) so CFI positions stay identical to the
  // original chapter — search results, highlights and synced positions keep pointing right.
  doc.querySelectorAll('script').forEach((el) => {
    el.setAttribute('type', 'application/x-p2p-blocked');
    el.removeAttribute('src');
    el.textContent = '';
  });
  doc.querySelectorAll('iframe, frame, frameset, object, embed, applet, base, meta[http-equiv]').forEach((el) => {
    const span = doc.createElementNS(el.namespaceURI || 'http://www.w3.org/1999/xhtml', 'span');
    el.replaceWith(span);
  });
  doc.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) el.removeAttribute(attr.name);
      else if (/(^|:)(href|src|action|formaction|xlink:href)$/.test(name) && /^\s*(javascript|vbscript):/i.test(attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
  });
  doc.querySelectorAll('form, input, button, textarea, select').forEach((el) => el.setAttribute('disabled', ''));
  if (doc.documentElement && mime === 'text/html' && doc.doctype) {
    return `<!DOCTYPE html>${doc.documentElement.outerHTML}`;
  }
  return new XMLSerializer().serializeToString(doc);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sanitizeSections(book: any): any {
  if (!book || !Array.isArray(book.sections)) return book;
  for (const section of book.sections) {
    if (typeof section?.load !== 'function') continue;
    const origLoad = section.load.bind(section);
    const origUnload = typeof section.unload === 'function' ? section.unload.bind(section) : null;
    let cached: Promise<unknown> | null = null;
    let cleanUrl: string | null = null;
    section.load = () => {
      if (cached) return cached;
      cached = (async () => {
        const src = await origLoad();
        if (typeof src !== 'string' || !src.startsWith('blob:')) return src;
        try {
          const blob = await (await fetch(src)).blob();
          if (!HTML_TYPES.test(blob.type)) return src;
          const cleaned = cleanMarkup(await blob.text(), blob.type);
          cleanUrl = URL.createObjectURL(new Blob([cleaned], { type: blob.type }));
          return cleanUrl;
        } catch {
          return src;
        }
      })();
      return cached;
    };
    section.unload = () => {
      if (cleanUrl) URL.revokeObjectURL(cleanUrl);
      cleanUrl = null;
      cached = null;
      return origUnload?.();
    };
  }
  return book;
}

const langText = (x: unknown): string => {
  if (!x) return '';
  if (typeof x === 'string') return x;
  if (Array.isArray(x)) return x.map(langText).filter(Boolean).join(', ');
  if (typeof x === 'object') {
    const o = x as Record<string, unknown>;
    if ('name' in o) return langText(o.name);
    const first = Object.values(o)[0];
    return typeof first === 'string' ? first : '';
  }
  return '';
};

export async function shrinkCover(blob: Blob | null | undefined): Promise<Blob | null> {
  if (!blob || !blob.size) return null;
  try {
    // createImageBitmap is missing or picky on older iPhones → fall back to an <img>.
    let src: ImageBitmap | HTMLImageElement;
    let sw: number;
    let sh: number;
    let bmp: ImageBitmap | null = null;
    try {
      if (typeof createImageBitmap !== 'function') throw new Error('no createImageBitmap');
      bmp = await createImageBitmap(blob);
      src = bmp;
      sw = bmp.width;
      sh = bmp.height;
    } catch {
      const url = URL.createObjectURL(blob);
      try {
        const img = new Image();
        img.decoding = 'async';
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('cover image failed'));
          img.src = url;
        });
        src = img;
        sw = img.naturalWidth;
        sh = img.naturalHeight;
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    }
    if (!sw || !sh) return null;
    const w = Math.min(360, sw);
    const h = Math.round((sh / sw) * w);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d')!.drawImage(src, 0, 0, w, h);
    bmp?.close?.();
    return await new Promise<Blob | null>((r) => canvas.toBlob((b) => r(b), 'image/jpeg', 0.82));
  } catch {
    return null;
  }
}

export async function readBookInfo(
  file: Blob,
  format: BookFormat,
  fileName: string
): Promise<{ title: string; author: string; cover: Blob | null; lang?: string }> {
  const fallback = stripExt(fileName);
  try {
    const book = await openBookObject(file, format, fileName);
    const title = langText(book?.metadata?.title).trim() || fallback;
    const author = langText(book?.metadata?.author).trim();
    let cover: Blob | null = null;
    try {
      cover = await shrinkCover(await book?.getCover?.());
    } catch {
      cover = null;
    }
    // language → automatic reading font (so the font can be saved for offline use right away)
    let lang = '';
    if (book?.rendition?.layout !== 'pre-paginated') {
      try {
        lang = await Promise.race([
          detectBookLanguage(book),
          new Promise<string>((r) => setTimeout(() => r(''), 3000)),
        ]);
      } catch {
        lang = '';
      }
    }
    try {
      book?.destroy?.();
    } catch {
      // ignore
    }
    return { title: title.slice(0, 200), author: author.slice(0, 160), cover, lang };
  } catch {
    return { title: fallback, author: '', cover: null };
  }
}
