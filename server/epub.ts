import JSZip from 'jszip';
import {
  formatTranslatedSegmentXhtml,
  splitReadableLines,
  stripTagsPreservingBreaks,
} from '../shared/translationFormat.ts';

// This file is also bundled into the browser (src/lib/epubDeviceWorker.ts parses the book on the
// user's device), so it must not import Node modules. Minimal POSIX path helpers with exactly the
// same results as node:path.posix for dirname / normalize / join.
function posixNormalizeString(p: string, allowAboveRoot: boolean): string {
  let res = '';
  let lastSegmentLength = 0;
  let lastSlash = -1;
  let dots = 0;
  let code = 0;
  for (let i = 0; i <= p.length; ++i) {
    if (i < p.length) code = p.charCodeAt(i);
    else if (code === 47) break;
    else code = 47;
    if (code === 47) {
      if (lastSlash === i - 1 || dots === 1) {
        // NOOP
      } else if (dots === 2) {
        if (res.length < 2 || lastSegmentLength !== 2 || res.charCodeAt(res.length - 1) !== 46 || res.charCodeAt(res.length - 2) !== 46) {
          if (res.length > 2) {
            const lastSlashIndex = res.lastIndexOf('/');
            if (lastSlashIndex === -1) {
              res = '';
              lastSegmentLength = 0;
            } else {
              res = res.slice(0, lastSlashIndex);
              lastSegmentLength = res.length - 1 - res.lastIndexOf('/');
            }
            lastSlash = i;
            dots = 0;
            continue;
          } else if (res.length !== 0) {
            res = '';
            lastSegmentLength = 0;
            lastSlash = i;
            dots = 0;
            continue;
          }
        }
        if (allowAboveRoot) {
          res += res.length > 0 ? '/..' : '..';
          lastSegmentLength = 2;
        }
      } else {
        if (res.length > 0) res += `/${p.slice(lastSlash + 1, i)}`;
        else res = p.slice(lastSlash + 1, i);
        lastSegmentLength = i - lastSlash - 1;
      }
      lastSlash = i;
      dots = 0;
    } else if (code === 46 && dots !== -1) {
      ++dots;
    } else {
      dots = -1;
    }
  }
  return res;
}

export const posixPath = {
  normalize(p: string): string {
    if (p.length === 0) return '.';
    const isAbsolute = p.charCodeAt(0) === 47;
    const trailingSeparator = p.charCodeAt(p.length - 1) === 47;
    let out = posixNormalizeString(p, !isAbsolute);
    if (out.length === 0) {
      if (isAbsolute) return '/';
      return trailingSeparator ? './' : '.';
    }
    if (trailingSeparator) out += '/';
    return isAbsolute ? `/${out}` : out;
  },
  join(...args: string[]): string {
    let joined: string | undefined;
    for (const arg of args) {
      if (arg.length > 0) joined = joined === undefined ? arg : `${joined}/${arg}`;
    }
    if (joined === undefined) return '.';
    return posixPath.normalize(joined);
  },
  dirname(p: string): string {
    if (p.length === 0) return '.';
    const hasRoot = p.charCodeAt(0) === 47;
    let end = -1;
    let matchedSlash = true;
    for (let i = p.length - 1; i >= 1; --i) {
      if (p.charCodeAt(i) === 47) {
        if (!matchedSlash) {
          end = i;
          break;
        }
      } else {
        matchedSlash = false;
      }
    }
    if (end === -1) return hasRoot ? '/' : '.';
    if (hasRoot && end === 1) return '//';
    return p.slice(0, end);
  },
};
const path = { posix: posixPath };

// Cloud Run rejects request bodies over 32 MiB (HTTP 413 from Google's front end), so a bigger
// EPUB can never reach the server. Keep the app limit just under it (multipart overhead included).
export const MAX_EPUB_MB = 32;
export const MAX_EPUB_BYTES = MAX_EPUB_MB * 1000 * 1000;
export const MAX_EPUB_ENTRY_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
export const MAX_EPUB_TOTAL_UNCOMPRESSED_BYTES = 512 * 1024 * 1024;

export function assertZipWithinSizeLimits(
  zip: JSZip,
  maxEntryBytes = MAX_EPUB_ENTRY_UNCOMPRESSED_BYTES,
  maxTotalBytes = MAX_EPUB_TOTAL_UNCOMPRESSED_BYTES
): void {
  let total = 0;
  for (const name of Object.keys(zip.files)) {
    const entry = zip.files[name] as JSZip.JSZipObject & {
      _data?: { uncompressedSize?: number };
    };
    if (entry.dir) continue;
    const raw = entry._data?.uncompressedSize;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    if (raw < 0) {
      throw new Error('EPUB archive contains an invalid entry size and was rejected.');
    }
    if (raw > maxEntryBytes) {
      throw new Error(
        `EPUB archive entry "${name}" expands past the ${Math.round(maxEntryBytes / (1024 * 1024))} MB limit.`
      );
    }
    total += raw;
    if (total > maxTotalBytes) {
      throw new Error(
        `EPUB archive expands past the ${Math.round(maxTotalBytes / (1024 * 1024))} MB total size limit.`
      );
    }
  }
}

export const SUPPORTED_LANGUAGES = [
  'English',
  'Urdu',
  'Hindi',
  'Japanese',
  'Chinese',
  'German',
  'French',
  'Spanish',
] as const;

export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

export interface EpubAssetCounts {
  images: number;
  stylesheets: number;
  fonts: number;
  htmlChapters: number;
  totalFiles: number;
}

export interface EpubSegment {
  id: string;
  index: number;
  tagName: string;
  openTag: string;
  closeTag: string;
  sourceHtml: string;
  plainText: string;
  translatedHtml: string | null;
  failed?: boolean;
}

export interface EpubChapter {
  index: number;
  id: string;
  href: string;
  zipPath: string;
  title: string;
  templateHtml: string;
  segments: EpubSegment[];
  status: 'pending' | 'translating' | 'done' | 'error';
  translatedCount: number;
}

export interface ParsedEpubPackage {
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

export function getBcp47Code(lang: SupportedLanguage): string {
  switch (lang) {
    case 'Urdu':
      return 'ur';
    case 'Hindi':
      return 'hi';
    case 'Japanese':
      return 'ja';
    case 'Chinese':
      return 'zh-CN';
    case 'German':
      return 'de';
    case 'French':
      return 'fr';
    case 'Spanish':
      return 'es';
    case 'English':
    default:
      return 'en';
  }
}

export function isRtlLanguage(lang: string): boolean {
  return lang === 'Urdu';
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripTags(html: string): string {
  return decodeXmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Strips ruby furigana annotations cleanly so base kanji/text stays fluent without duplicated readings.
 */
export function stripRubyFurigana(html: string): string {
  return html
    .replace(/<rt\b[^>]*>[\s\S]*?<\/rt>/gi, '')
    .replace(/<rp\b[^>]*>[\s\S]*?<\/rp>/gi, '')
    .replace(/<rtc\b[^>]*>[\s\S]*?<\/rtc>/gi, '')
    .replace(/<\/?ruby\b[^>]*>/gi, '')
    .replace(/<\/?rb\b[^>]*>/gi, '');
}

/**
 * Sanitizes model-returned inline HTML so only safe inline formatting tags survive.
 */
export function sanitizeTranslatedInlineHtml(raw: string): string {
  if (!raw) return '';
  let text = stripRubyFurigana(raw).trim();
  text = text
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

  const ALLOWED_VOID = new Set(['br']);
  const ALLOWED_PAIRED = new Set(['em', 'strong', 'i', 'b', 'span', 'bdi']);

  const tokens: string[] = [];
  const tagRe = /<\/?([a-zA-Z0-9:-]+)(\s[^>]*)?\/?>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tagRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const full = match[0];
    const tagLower = match[1].toLowerCase();
    const isClosing = full.startsWith('</');
    const isSelfClosing = full.endsWith('/>');

    if (ALLOWED_VOID.has(tagLower)) {
      tokens.push('<br/>');
    } else if (ALLOWED_PAIRED.has(tagLower)) {
      if (isClosing) {
        tokens.push(`</${tagLower}>`);
      } else if (isSelfClosing) {
        tokens.push(`<${tagLower}/>`);
      } else {
        tokens.push(`<${tagLower}>`);
      }
    }
    lastIndex = tagRe.lastIndex;
  }
  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }

  return tokens.join('').replace(/\s+\n/g, '\n').trim();
}

function parseAttributes(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(attrStr)) !== null) {
    attrs[m[1].toLowerCase()] = decodeXmlEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

function safeDecodeUri(str: string): string {
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

function resolveZipRelativePath(baseFilePath: string, relativeHref: string): string {
  const cleanHref = safeDecodeUri(relativeHref.split('#')[0].split('?')[0])
    .replace(/\\/g, '/')
    .trim();
  const baseDir = path.posix.dirname(baseFilePath.replace(/\\/g, '/'));
  if (!baseDir || baseDir === '.') {
    return path.posix.normalize(cleanHref).replace(/^\/+/, '').replace(/^\.\//, '');
  }
  return path.posix.normalize(path.posix.join(baseDir, cleanHref)).replace(/^\/+/, '').replace(/^\.\//, '');
}

function getZipEntryCaseInsensitive(zip: JSZip, targetPath: string): JSZip.JSZipObject | null {
  const normalized = targetPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '');
  const candidates = [normalized, safeDecodeUri(normalized)];
  for (const cand of candidates) {
    const direct = zip.file(cand);
    if (direct && !direct.dir) return direct;
  }
  const lowerSet = new Set(candidates.map((c) => c.toLowerCase()));
  for (const name of Object.keys(zip.files)) {
    const cleanName = name.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '').toLowerCase();
    if (lowerSet.has(cleanName) && !zip.files[name].dir) {
      return zip.files[name];
    }
  }
  return null;
}

export function detectLanguageFromTextAndMeta(opfLang: string, sampleText: string): SupportedLanguage {
  const metaLower = opfLang.trim().toLowerCase();
  let jaScore = 0;
  let zhScore = 0;
  let urScore = 0;
  let hiScore = 0;

  for (const ch of sampleText) {
    const code = ch.codePointAt(0) || 0;
    if ((code >= 0x3040 && code <= 0x309f) || (code >= 0x30a0 && code <= 0x30ff)) {
      jaScore += 3;
    } else if (code >= 0x4e00 && code <= 0x9fff) {
      zhScore += 1;
    } else if (code >= 0x0900 && code <= 0x097f) {
      hiScore += 3;
    } else if (code >= 0x0600 && code <= 0x06ff) {
      if ('ٹڈڑںےہھگچپژ'.includes(ch)) {
        urScore += 4;
      } else {
        urScore += 1;
      }
    }
  }

  if (jaScore >= 8) return 'Japanese';
  if (hiScore >= 12) return 'Hindi';
  if (urScore >= 12) return 'Urdu';
  if (zhScore >= 20 && jaScore === 0) return 'Chinese';

  if (metaLower.startsWith('ja')) return 'Japanese';
  if (metaLower.startsWith('ur')) return 'Urdu';
  if (metaLower.startsWith('hi')) return 'Hindi';
  if (metaLower.startsWith('zh')) return 'Chinese';
  if (metaLower.startsWith('de')) return 'German';
  if (metaLower.startsWith('fr')) return 'French';
  if (metaLower.startsWith('es')) return 'Spanish';

  const lowerSample = ` ${sampleText.toLowerCase()} `;
  if (/[äöüß]/.test(lowerSample) || /\b(der|die|das|und|nicht|ein|eine|ich)\b/.test(lowerSample)) {
    const deHits = (lowerSample.match(/\b(der|die|das|und|nicht|ein|eine|ich|mit|ist)\b/g) || []).length;
    if (deHits >= 3) return 'German';
  }
  if (/[ñ¿¡]/.test(lowerSample) || /\b(el|la|los|las|que|por|para|con|una|pero|como)\b/.test(lowerSample)) {
    const esHits = (lowerSample.match(/\b(el|la|los|las|del|que|por|para|con|una|pero|como|estoy|muy|no)\b/g) || []).length;
    const hasSpanishPunct = /[ñ¿¡]/.test(lowerSample);
    if (esHits >= 4 || (hasSpanishPunct && esHits >= 2)) return 'Spanish';
  }
  if (/[àâçéèêëîïôùûü]/.test(lowerSample) || /\b(le|la|les|des|est|une|dans|pour)\b/.test(lowerSample)) {
    const frHits = (lowerSample.match(/\b(le|la|les|des|est|une|dans|pour|avec|que)\b/g) || []).length;
    if (frHits >= 3) return 'French';
  }

  return 'English';
}

const DIRECT_BLOCK_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'figcaption', 'dt', 'caption', 'pre']);
const HYBRID_CONTAINER_TAGS = new Set(['blockquote', 'li', 'dd', 'td', 'th', 'div', 'section', 'article', 'aside']);
const ALL_EXTRACT_CANDIDATE_TAGS = new Set([...DIRECT_BLOCK_TAGS, ...HYBRID_CONTAINER_TAGS]);
const NESTED_BLOCK_RE =
  /<(?:[a-zA-Z0-9_-]+:)?(?:p|h[1-6]|div|blockquote|li|ul|ol|table|tr|td|th|section|article|aside|figcaption|dt|dd|pre|caption)\b/i;
const HAS_TRANSLATABLE_TEXT_RE = /(?:\p{L}{2,}|[\u3040-\u30FF\u4E00-\u9FFF])/u;

function stripIgnoredMarkupForCheck(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, '');
}

function extractBareTextSegmentsFromGap(gapHtml: string, segments: EpubSegment[]): string {
  if (!HAS_TRANSLATABLE_TEXT_RE.test(gapHtml)) return gapHtml;

  const ignoreOrTagRe =
    /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>|<svg\b[^>]*>[\s\S]*?<\/svg>|<\/?(?:[a-zA-Z0-9_-]+:)?([a-zA-Z0-9-]+)(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\/?>/gi;

  const parts: string[] = [];
  let lastIdx = 0;
  let gm: RegExpExecArray | null;

  const pushTextChunk = (rawText: string) => {
    const decoded = decodeXmlEntities(rawText).replace(/\s+/g, ' ').trim();
    if (decoded && HAS_TRANSLATABLE_TEXT_RE.test(decoded)) {
      const leadWs = rawText.match(/^\s*/)?.[0] || '';
      const trailWs = rawText.match(/\s*$/)?.[0] || '';
      const segIndex = segments.length;
      segments.push({
        id: `seg-${segIndex}`,
        index: segIndex,
        tagName: 'span',
        openTag: '<span class="p2p-inline-seg">',
        closeTag: '</span>',
        sourceHtml: rawText.trim(),
        plainText: decoded,
        translatedHtml: null,
      });
      parts.push(`${leadWs}%%SEG_${segIndex}%%${trailWs}`);
    } else {
      parts.push(rawText);
    }
  };

  while ((gm = ignoreOrTagRe.exec(gapHtml)) !== null) {
    if (gm.index > lastIdx) {
      pushTextChunk(gapHtml.slice(lastIdx, gm.index));
    }
    parts.push(gm[0]);
    lastIdx = ignoreOrTagRe.lastIndex;
  }
  if (lastIdx < gapHtml.length) {
    pushTextChunk(gapHtml.slice(lastIdx));
  }
  return parts.join('');
}

/**
 * Extracts translatable reading segments from chapter XHTML/HTML while building an exact
 * templateHtml preserving all images, SVG illustrations, wrappers, CSS, and head markup.
 * Supports <p>, headings, blockquotes, lists, table cells, leaf <div>/<section> blocks,
 * mega-paragraphs with <br><br>, and bare text runs inside <body>.
 */
function extractChapterSegments(html: string): { templateHtml: string; segments: EpubSegment[] } {
  const bodyOpenMatch = /<(?:[a-zA-Z0-9_-]+:)?body\b(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?>/i.exec(html);
  const bodyCloseMatch = /<\/(?:[a-zA-Z0-9_-]+:)?body>/i.exec(html);

  const prefix = bodyOpenMatch ? html.slice(0, bodyOpenMatch.index + bodyOpenMatch[0].length) : '';
  const suffix = bodyCloseMatch ? html.slice(bodyCloseMatch.index) : '';
  const bodyContent =
    bodyOpenMatch && bodyCloseMatch && bodyCloseMatch.index >= bodyOpenMatch.index + bodyOpenMatch[0].length
      ? html.slice(bodyOpenMatch.index + bodyOpenMatch[0].length, bodyCloseMatch.index)
      : html;

  const segments: EpubSegment[] = [];
  const outParts: string[] = [];

  const tokenRe =
    /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>|<svg\b[^>]*>[\s\S]*?<\/svg>|<\/?(?:[a-zA-Z0-9_-]+:)?([a-zA-Z0-9-]+)(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\/?>/gi;
  let cursor = 0;
  let activeBlock: { tagName: string; startIdx: number; openEndIdx: number; openTag: string; depth: number } | null =
    null;

  const pushGap = (gap: string) => {
    if (!gap) return;
    outParts.push(extractBareTextSegmentsFromGap(gap, segments));
  };

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(bodyContent)) !== null) {
    if (!m[1]) {
      // Skipped comment / script / style / svg region
      continue;
    }

    const fullTag = m[0];
    const tagLower = m[1].toLowerCase();
    const isClosing = fullTag.startsWith('</');
    const isSelfClosing = fullTag.endsWith('/>');

    if (!activeBlock) {
      if (!isClosing && !isSelfClosing && ALL_EXTRACT_CANDIDATE_TAGS.has(tagLower)) {
        pushGap(bodyContent.slice(cursor, m.index));
        activeBlock = {
          tagName: tagLower,
          startIdx: m.index,
          openEndIdx: tokenRe.lastIndex,
          openTag: fullTag,
          depth: 1,
        };
      }
      continue;
    }

    if (tagLower === activeBlock.tagName && !isSelfClosing) {
      if (isClosing) {
        activeBlock.depth -= 1;
      } else {
        activeBlock.depth += 1;
      }
      if (activeBlock.depth === 0) {
        const innerHtmlRaw = bodyContent.slice(activeBlock.openEndIdx, m.index);
        const closeTag = fullTag;
        const strippedForNestCheck = stripIgnoredMarkupForCheck(innerHtmlRaw);

        // If a container element (div, section, blockquote, li, td, etc.) wraps inner block tags,
        // emit its opening tag untouched and step inside so each inner block is translated cleanly.
        if (
          HYBRID_CONTAINER_TAGS.has(activeBlock.tagName) &&
          NESTED_BLOCK_RE.test(strippedForNestCheck)
        ) {
          outParts.push(activeBlock.openTag);
          cursor = activeBlock.openEndIdx;
          tokenRe.lastIndex = activeBlock.openEndIdx;
          activeBlock = null;
          continue;
        }

        const cleanHtml = stripRubyFurigana(innerHtmlRaw).trim();
        const plain = stripTagsPreservingBreaks(cleanHtml);
        const hasMediaOnly = /<(img|svg|image)\b/i.test(innerHtmlRaw) && plain.length < 2;

        if (plain.length > 0 && !hasMediaOnly) {
          // Split oversized single paragraphs that use double <br> line breaks into manageable chunks
          if (cleanHtml.length > 1600 && /<br\s*\/?>\s*<br\s*\/?>/i.test(cleanHtml)) {
            const brSplitParts = cleanHtml.split(/(<br\s*\/?>\s*<br\s*\/?>)/gi);
            const rebuilt: string[] = [activeBlock.openTag];
            for (const part of brSplitParts) {
              if (/^<br\s*\/?>\s*<br\s*\/?>$/i.test(part)) {
                rebuilt.push(part);
                continue;
              }
              const partPlain = stripTagsPreservingBreaks(part);
              if (partPlain.length > 0) {
                const segIndex = segments.length;
                segments.push({
                  id: `seg-${segIndex}`,
                  index: segIndex,
                  tagName: 'span',
                  openTag: '<span class="p2p-br-seg">',
                  closeTag: '</span>',
                  sourceHtml: part.trim(),
                  plainText: partPlain,
                  translatedHtml: null,
                });
                rebuilt.push(`%%SEG_${segIndex}%%`);
              } else {
                rebuilt.push(part);
              }
            }
            rebuilt.push(closeTag);
            outParts.push(rebuilt.join(''));
          } else {
            const segIndex = segments.length;
            segments.push({
              id: `seg-${segIndex}`,
              index: segIndex,
              tagName: activeBlock.tagName,
              openTag: activeBlock.openTag,
              closeTag,
              sourceHtml: cleanHtml,
              plainText: plain,
              translatedHtml: null,
            });
            outParts.push(`%%SEG_${segIndex}%%`);
          }
        } else {
          outParts.push(bodyContent.slice(activeBlock.startIdx, tokenRe.lastIndex));
        }
        cursor = tokenRe.lastIndex;
        activeBlock = null;
      }
    }
  }

  // Handle unclosed trailing block cleanly if malformed XHTML omitted closing tag
  if (activeBlock) {
    pushGap(bodyContent.slice(activeBlock.startIdx));
  } else {
    pushGap(bodyContent.slice(cursor));
  }

  return {
    templateHtml: `${prefix}${outParts.join('')}${suffix}`,
    segments,
  };
}

function parseNcxTitles(ncxXml: string, ncxZipPath: string): Map<string, string> {
  const map = new Map<string, string>();
  const navPointRe =
    /<(?:[a-zA-Z0-9_-]+:)?navPoint\b[^>]*>[\s\S]*?<(?:[a-zA-Z0-9_-]+:)?navLabel\b[^>]*>\s*<(?:[a-zA-Z0-9_-]+:)?text\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?text>[\s\S]*?<(?:[a-zA-Z0-9_-]+:)?content\b([^>]*)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = navPointRe.exec(ncxXml)) !== null) {
    const label = decodeXmlEntities(m[1].replace(/<[^>]+>/g, '')).trim();
    const attrs = parseAttributes(m[2] || '');
    if (label && attrs.src) {
      const target = resolveZipRelativePath(ncxZipPath, attrs.src);
      if (!map.has(target)) {
        map.set(target, label);
      }
    }
  }
  return map;
}

function parseNavXhtmlTitles(navHtml: string, navZipPath: string): Map<string, string> {
  const map = new Map<string, string>();
  const linkRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(navHtml)) !== null) {
    const attrs = parseAttributes(m[1] || '');
    const label = stripTags(m[2] || '');
    if (label && attrs.href) {
      const target = resolveZipRelativePath(navZipPath, attrs.href);
      if (!map.has(target)) {
        map.set(target, label);
      }
    }
  }
  return map;
}

export async function parseEpubBuffer(buffer: Buffer): Promise<ParsedEpubPackage> {
  const parsed = await parseEpubBytes(buffer, MAX_EPUB_BYTES);
  return {
    ...parsed,
    coverData: parsed.coverData
      ? Buffer.from(parsed.coverData.buffer, parsed.coverData.byteOffset, parsed.coverData.byteLength)
      : null,
  };
}

export type ParsedEpubPackageBytes = Omit<ParsedEpubPackage, 'coverData'> & { coverData: Uint8Array | null };

/**
 * The EPUB parser itself. Runs on the server (parseEpubBuffer) and in the browser (the book is
 * parsed on the user's device, so chapter / paragraph ids are identical on both sides).
 */
export async function parseEpubBytes(buffer: Uint8Array, maxBytes: number): Promise<ParsedEpubPackageBytes> {
  if (!buffer || buffer.length < 32) {
    throw new Error('Uploaded file is empty or too small to be a valid EPUB archive.');
  }
  if (buffer.length > maxBytes) {
    throw new Error(`EPUB file exceeds the ${Math.round(maxBytes / 1e6)} MB maximum size limit.`);
  }
  if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw new Error('Invalid file format. Only valid .epub archives are supported.');
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new Error('Unable to open EPUB archive. Please upload a valid non-corrupted .epub file.');
  }
  assertZipWithinSizeLimits(zip);

  // Check for DRM encryption on XHTML/HTML chapter files
  const encryptionFile = getZipEntryCaseInsensitive(zip, 'META-INF/encryption.xml');
  if (encryptionFile) {
    const encXml = await encryptionFile.async('string').catch(() => '');
    if (/\.(xhtml|html|htm)\b/i.test(encXml) && /EncryptedData/i.test(encXml)) {
      throw new Error('This EPUB appears to be DRM-protected (encrypted chapters) and cannot be translated.');
    }
  }

  let opfPath = '';
  const containerFile = getZipEntryCaseInsensitive(zip, 'META-INF/container.xml');
  if (containerFile) {
    const containerXml = await containerFile.async('string');
    const rootfileMatch = /<(?:[a-zA-Z0-9_-]+:)?rootfile\b([^>]*)\/?>/i.exec(containerXml);
    const rootAttrs = rootfileMatch ? parseAttributes(rootfileMatch[1]) : {};
    opfPath = safeDecodeUri((rootAttrs['full-path'] || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, ''));
  }

  let opfFile = opfPath ? getZipEntryCaseInsensitive(zip, opfPath) : null;
  if (!opfFile) {
    // Fallback: search ZIP directly for .opf package descriptor
    const fallbackOpfName = Object.keys(zip.files).find(
      (name) => !zip.files[name].dir && /\.opf$/i.test(name)
    );
    if (fallbackOpfName) {
      opfPath = fallbackOpfName;
      opfFile = zip.files[fallbackOpfName];
    }
  }
  if (!opfFile || !opfPath) {
    throw new Error('Invalid EPUB package: OPF package descriptor could not be located.');
  }
  const opfXml = await opfFile.async('string');

  // Metadata
  const titleMatch = /<(?:[a-zA-Z0-9_-]+:)?title\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?title>/i.exec(opfXml);
  const authorMatch = /<(?:[a-zA-Z0-9_-]+:)?creator\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?creator>/i.exec(opfXml);
  const langMatch = /<(?:[a-zA-Z0-9_-]+:)?language\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?language>/i.exec(opfXml);
  const title = (titleMatch ? stripTags(titleMatch[1]) : '') || 'Untitled Book';
  const author = (authorMatch ? stripTags(authorMatch[1]) : '') || 'Unknown Author';
  const opfLanguage = (langMatch ? stripTags(langMatch[1]) : '') || '';

  // Cover meta id
  let coverMetaId: string | null = null;
  const metaRe = /<(?:[a-zA-Z0-9_-]+:)?meta\b([^>]*)\/?>/gi;
  let mm: RegExpExecArray | null;
  while ((mm = metaRe.exec(opfXml)) !== null) {
    const attrs = parseAttributes(mm[1] || '');
    if (attrs.name?.toLowerCase() === 'cover' && attrs.content) {
      coverMetaId = attrs.content;
      break;
    }
  }

  // Manifest items
  interface ManifestItem {
    id: string;
    href: string;
    zipPath: string;
    mediaType: string;
    properties: string;
  }
  const manifestById = new Map<string, ManifestItem>();
  const itemRe = /<(?:[a-zA-Z0-9_-]+:)?item\b([^>]*)\/?>/gi;
  let im: RegExpExecArray | null;
  while ((im = itemRe.exec(opfXml)) !== null) {
    const attrs = parseAttributes(im[1] || '');
    if (!attrs.id || !attrs.href) continue;
    manifestById.set(attrs.id, {
      id: attrs.id,
      href: attrs.href,
      zipPath: resolveZipRelativePath(opfPath, attrs.href),
      mediaType: (attrs['media-type'] || '').toLowerCase(),
      properties: (attrs.properties || '').toLowerCase(),
    });
  }

  // Count assets from actual zip files
  let images = 0;
  let stylesheets = 0;
  let fonts = 0;
  let totalFiles = 0;
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    totalFiles += 1;
    const lower = name.toLowerCase();
    if (/\.(jpe?g|png|gif|webp|svg)$/i.test(lower)) images += 1;
    else if (/\.css$/i.test(lower)) stylesheets += 1;
    else if (/\.(ttf|otf|woff2?|eot)$/i.test(lower)) fonts += 1;
  }

  // Locate cover image
  let coverItem: ManifestItem | undefined;
  for (const item of manifestById.values()) {
    if (item.properties.split(/\s+/).includes('cover-image')) {
      coverItem = item;
      break;
    }
  }
  if (!coverItem && coverMetaId) {
    const candidate = manifestById.get(coverMetaId);
    if (candidate && candidate.mediaType.startsWith('image/')) {
      coverItem = candidate;
    }
  }
  if (!coverItem) {
    for (const item of manifestById.values()) {
      if (
        item.mediaType.startsWith('image/') &&
        (item.id.toLowerCase().includes('cover') || item.href.toLowerCase().includes('cover'))
      ) {
        coverItem = item;
        break;
      }
    }
  }

  let coverData: Uint8Array | null = null;
  let coverMime: string | null = null;
  let coverZipPath: string | null = null;
  if (coverItem) {
    const coverEntry = getZipEntryCaseInsensitive(zip, coverItem.zipPath);
    if (coverEntry) {
      coverData = await coverEntry.async('uint8array');
      coverMime = coverItem.mediaType || 'image/jpeg';
      coverZipPath = coverItem.zipPath;
    }
  }

  // Gather TOC chapter titles from NCX & Nav
  const tocTitles = new Map<string, string>();
  for (const item of manifestById.values()) {
    if (item.mediaType === 'application/x-dtbncx+xml' || item.href.toLowerCase().endsWith('.ncx')) {
      const ncxEntry = getZipEntryCaseInsensitive(zip, item.zipPath);
      if (ncxEntry) {
        const parsed = parseNcxTitles(await ncxEntry.async('string'), item.zipPath);
        for (const [k, v] of parsed) tocTitles.set(k, v);
      }
    } else if (item.properties.split(/\s+/).includes('nav')) {
      const navEntry = getZipEntryCaseInsensitive(zip, item.zipPath);
      if (navEntry) {
        const parsed = parseNavXhtmlTitles(await navEntry.async('string'), item.zipPath);
        for (const [k, v] of parsed) if (!tocTitles.has(k)) tocTitles.set(k, v);
      }
    }
  }

  // Spine items (namespace-tolerant; fallback to linear="no" or ZIP scan if needed)
  const linearSpineIds: string[] = [];
  const allSpineIds: string[] = [];
  const spineMatch = /<(?:[a-zA-Z0-9_-]+:)?spine\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?spine>/i.exec(opfXml);
  if (spineMatch) {
    const itemrefRe = /<(?:[a-zA-Z0-9_-]+:)?itemref\b([^>]*)\/?>/gi;
    let rm: RegExpExecArray | null;
    while ((rm = itemrefRe.exec(spineMatch[1])) !== null) {
      const attrs = parseAttributes(rm[1] || '');
      if (!attrs.idref) continue;
      allSpineIds.push(attrs.idref);
      if (attrs.linear !== 'no') {
        linearSpineIds.push(attrs.idref);
      }
    }
  }

  const spineItemIds = linearSpineIds.length > 0 ? linearSpineIds : allSpineIds;
  const chapters: EpubChapter[] = [];
  let candidateItems: ManifestItem[] =
    spineItemIds.length > 0
      ? spineItemIds
          .map((id) => manifestById.get(id))
          .filter((it): it is ManifestItem => Boolean(it))
      : Array.from(manifestById.values()).filter(
          (it) => it.mediaType.includes('html') || /\.(xhtml|html|htm)$/i.test(it.zipPath)
        );

  // Last-resort fallback: scan ZIP archive directly for HTML/XHTML content files
  if (candidateItems.length === 0) {
    candidateItems = Object.keys(zip.files)
      .filter(
        (name) =>
          !zip.files[name].dir &&
          !/^META-INF\//i.test(name) &&
          /\.(xhtml|html|htm)$/i.test(name)
      )
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .map((zipPath, i) => ({
        id: `auto-${i}`,
        href: zipPath,
        zipPath,
        mediaType: 'application/xhtml+xml',
        properties: '',
      }));
  }

  for (const item of candidateItems) {
    const isHtmlLike =
      item.mediaType.includes('html') ||
      /\.(xhtml|html|htm)$/i.test(item.zipPath) ||
      (spineItemIds.includes(item.id) && (item.mediaType.includes('xml') || /\.xml$/i.test(item.zipPath)));
    if (!isHtmlLike) {
      continue;
    }
    const entry = getZipEntryCaseInsensitive(zip, item.zipPath);
    if (!entry) continue;
    const rawHtml = await entry.async('string');
    const { templateHtml, segments } = extractChapterSegments(rawHtml);

    // Skip pure navigation page if spine contains real chapters
    if (item.properties.split(/\s+/).includes('nav') && candidateItems.length > 1 && segments.length < 3) {
      continue;
    }

    const headingSeg = segments.find((s) => /^h[1-3]$/.test(s.tagName));
    const titleTagMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(rawHtml);
    const titleFromTag = titleTagMatch ? stripTags(titleTagMatch[1]) : '';
    const tocTitle = tocTitles.get(item.zipPath);
    const derivedTitle =
      tocTitle ||
      (headingSeg?.plainText ? headingSeg.plainText.replace(/\s+/g, ' ').trim() : '') ||
      (titleFromTag && titleFromTag.toLowerCase() !== title.toLowerCase() ? titleFromTag : '') ||
      `Chapter ${chapters.length + 1}`;

    chapters.push({
      index: chapters.length,
      id: item.id,
      href: item.href,
      zipPath: item.zipPath,
      title: derivedTitle.slice(0, 140),
      templateHtml,
      segments,
      status: segments.length === 0 ? 'done' : 'pending',
      translatedCount: 0,
    });
  }

  if (chapters.length === 0) {
    throw new Error('This EPUB does not contain any readable XHTML/HTML spine chapters.');
  }
  const totalExtractedSegments = chapters.reduce((sum, ch) => sum + ch.segments.length, 0);
  if (totalExtractedSegments === 0) {
    throw new Error('This EPUB does not contain any translatable text paragraphs (it may be image-only or scanned).');
  }

  const sampleText = chapters
    .slice(0, 3)
    .flatMap((c) => c.segments.slice(0, 20).map((s) => s.plainText))
    .join(' ')
    .slice(0, 6000);

  const detectedLanguage = detectLanguageFromTextAndMeta(opfLanguage, sampleText);

  return {
    title,
    author,
    opfLanguage,
    detectedLanguage,
    opfPath,
    coverZipPath,
    coverMime,
    coverData,
    assetCounts: {
      images,
      stylesheets,
      fonts,
      htmlChapters: chapters.length,
      totalFiles,
    },
    chapters,
  };
}

function addLangDirToOpenTag(openTag: string, bcp47: string, dir: 'rtl' | 'ltr', extraClass?: string): string {
  let tag = openTag.replace(/\s+(lang|xml:lang|dir)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
  if (extraClass) {
    const classMatch = /\sclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    if (classMatch) {
      const existing = classMatch[1] ?? classMatch[2] ?? '';
      tag = tag.replace(classMatch[0], ` class="${escapeXml(`${existing} ${extraClass}`.trim())}"`);
    } else {
      tag = tag.replace(/>$/, ` class="${escapeXml(extraClass)}">`);
    }
  }
  return tag.replace(/>$/, ` lang="${bcp47}" xml:lang="${bcp47}" dir="${dir}">`);
}

function injectDocumentAttributesAndStyle(
  html: string,
  bcp47: string,
  dir: 'rtl' | 'ltr',
  mode: 'bilingual' | 'only',
  sourceDir: 'rtl' | 'ltr' = 'ltr'
): string {
  // CRITICAL: Use `unicode-bidi: isolate` (NEVER `plaintext`!). `plaintext` ignores `dir="rtl"` and flips
  // an entire Urdu/Arabic paragraph left-to-right whenever it begins with a Latin name (`Anonymous:`) or digit.
  const baseTypoRule =
    '.p2p-bdi,bdi{unicode-bidi:isolate;}' +
    '.p2p-speaker{font-weight:600;}' +
    '.p2p-tr-line{display:block;text-align:inherit;}' +
    '.p2p-tr-line+.p2p-tr-line{margin-top:0.7em;}' +
    'body{overflow-wrap:break-word;}';

  const trRule =
    dir === 'rtl'
      ? '.p2p-bilingual-tr{direction:rtl;unicode-bidi:isolate;text-align:right;line-height:1.95;}.p2p-bilingual-tr .p2p-tr-line{text-align:right;}'
      : '.p2p-bilingual-tr{direction:ltr;unicode-bidi:isolate;text-align:left;line-height:1.7;}.p2p-bilingual-tr .p2p-tr-line{text-align:left;}';
  const onlyRule =
    dir === 'rtl'
      ? '[dir="rtl"]{direction:rtl;unicode-bidi:isolate;text-align:right;line-height:1.95;}[dir="rtl"] .p2p-tr-line{text-align:right;}[dir="rtl"] ol,[dir="rtl"] ul{padding-left:0;padding-right:1.5em;}'
      : '[dir="ltr"]{direction:ltr;unicode-bidi:isolate;}';

  // Latin / Urdu / Devanagari text in a vertical Japanese page is turned on its side: lay the page
  // out horizontally unless the translation is Japanese or Chinese.
  const horizontalRule = /^(ja|zh)/i.test(bcp47)
    ? ''
    : 'html, body, body * { writing-mode: horizontal-tb !important; -webkit-writing-mode: horizontal-tb !important; -epub-writing-mode: horizontal-tb !important; }';

  const styleBlock =
    mode === 'bilingual'
      ? `<style type="text/css">${baseTypoRule}.p2p-bilingual-tr{margin-top:0.45em;margin-bottom:1.25em;}span.p2p-bilingual-tr{display:block;margin:0.35em 0 0;}${trRule}${horizontalRule}</style>`
      : `<style type="text/css">${baseTypoRule}${onlyRule}${horizontalRule}</style>`;

  let out = html.replace(/<html\b([^>]*)>/i, (_full, attrs: string) => {
    const raw = String(attrs || '');
    if (mode === 'bilingual') {
      // keep the original lang; state the original direction so no reader guesses it from the
      // translation language
      if (/\sdir\s*=/i.test(raw)) return `<html${raw}>`;
      return `<html${raw.replace(/\s+$/, '')} dir="${sourceDir}">`;
    }
    const cleaned = raw.replace(/\s+(lang|xml:lang|dir)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '').trim();
    const prefix = cleaned ? ` ${cleaned}` : '';
    return `<html${prefix} lang="${bcp47}" xml:lang="${bcp47}" dir="${dir}">`;
  });

  if (mode === 'bilingual') {
    // body too: in HTML the body's direction is the page direction (CSS Writing Modes), and some
    // reading systems (Readium) add dir="rtl" to a body that has none when the book has an RTL language
    out = out.replace(/<body\b([^>]*)>/i, (full, attrs: string) => {
      const a = String(attrs || '');
      if (/\sdir\s*=/i.test(a)) return full;
      return `<body${a.replace(/\s+$/, '')} dir="${sourceDir}">`;
    });
  }

  if (mode === 'only') {
    // the body direction of the original (e.g. dir="rtl" in an Urdu book translated to English)
    // must follow the translation too
    out = out.replace(/<body\b([^>]*)>/i, (full, attrs: string) => {
      const a = String(attrs || '');
      const hasDir = /\sdir\s*=/i.test(a);
      if (!hasDir && dir === 'ltr') return full;
      const cleaned = a.replace(/\s+dir\s*=\s*(?:"[^"]*"|'[^']*')/gi, '').trim();
      return `<body${cleaned ? ` ${cleaned}` : ''} dir="${dir}">`;
    });
  }

  if (!styleBlock) return out;
  if (/<\/head>/i.test(out)) {
    out = out.replace(/<\/head>/i, `${styleBlock}</head>`);
  } else {
    out = `${styleBlock}${out}`;
  }
  return out;
}

/** Direction of the ORIGINAL text of a book (Arabic-script / Hebrew letters → rtl). */
function detectSourceDir(chapters: EpubChapter[]): 'rtl' | 'ltr' {
  let rtl = 0;
  let other = 0;
  let seen = 0;
  for (const ch of chapters) {
    for (const seg of ch.segments) {
      const text = seg.plainText || '';
      for (const c of text) {
        if (++seen > 40000) break;
        const cp = c.codePointAt(0) || 0;
        if ((cp >= 0x0590 && cp <= 0x08ff) || (cp >= 0xfb1d && cp <= 0xfdff) || (cp >= 0xfe70 && cp <= 0xfeff)) rtl += 1;
        else if (/\p{L}/u.test(c)) other += 1;
      }
      if (seen > 40000) break;
    }
    if (seen > 40000) break;
  }
  return rtl > other ? 'rtl' : 'ltr';
}

function isCjkTarget(lang: string): boolean {
  return lang === 'Japanese' || lang === 'Chinese';
}

function updateOpfMetadata(
  opfXml: string,
  targetLanguage: SupportedLanguage,
  translatedTitle: string | undefined,
  mode: 'bilingual' | 'only',
  sourceDir: 'rtl' | 'ltr' = 'ltr'
): string {
  const bcp47 = getBcp47Code(targetLanguage);
  let out = opfXml;

  const langRe = /<dc:language\b[^>]*>([\s\S]*?)<\/dc:language>/gi;
  if (mode === 'bilingual') {
    // The original language stays the FIRST (main) language, the translation is added as a second
    // one. Readers take the book direction from the first language, so an English original with an
    // Urdu translation stays left-to-right.
    const langs = [...out.matchAll(langRe)].map((m) => m[1].trim().toLowerCase());
    if (!langs.includes(bcp47.toLowerCase())) {
      let lastEnd = -1;
      for (const m of out.matchAll(langRe)) lastEnd = (m.index || 0) + m[0].length;
      if (lastEnd >= 0) {
        out = `${out.slice(0, lastEnd)}\n    <dc:language>${bcp47}</dc:language>${out.slice(lastEnd)}`;
      } else if (/<\/metadata>/i.test(out)) {
        out = out.replace(/<\/metadata>/i, `  <dc:language>${bcp47}</dc:language>\n  </metadata>`);
      }
    }
  } else {
    if (/<dc:language\b[^>]*>[\s\S]*?<\/dc:language>/i.test(out)) {
      // only the translation is left: one language
      let first = true;
      out = out.replace(/\s*<dc:language\b[^>]*>[\s\S]*?<\/dc:language>/gi, (m) => {
        if (!first) return '';
        first = false;
        return m.replace(/<dc:language\b[^>]*>[\s\S]*?<\/dc:language>/i, `<dc:language>${bcp47}</dc:language>`);
      });
    } else if (/<\/metadata>/i.test(out)) {
      out = out.replace(/<\/metadata>/i, `  <dc:language>${bcp47}</dc:language>\n  </metadata>`);
    }
  }

  // Page turning: "only" follows the translation, "bilingual" follows the original. A Japanese
  // (vertical, right-to-left) original translated to English is laid out horizontally (see
  // horizontalRule), so it turns pages left-to-right. Japanese / Chinese targets keep the original.
  if (!isCjkTarget(targetLanguage)) {
    const progression = mode === 'only' ? (isRtlLanguage(targetLanguage) ? 'rtl' : 'ltr') : sourceDir;
    out = out.replace(/(<spine\b[^>]*?)\s+page-progression-direction\s*=\s*(?:"[^"]*"|'[^']*')/i, '$1');
    if (progression === 'rtl') out = out.replace(/<spine\b/i, '<spine page-progression-direction="rtl"');
    // EPUB 2 / Kindle hint for vertical books
    out = out.replace(/\s*<meta\b[^>]*name\s*=\s*["']primary-writing-mode["'][^>]*\/?>/gi, '');
  }

  if (translatedTitle && translatedTitle.trim()) {
    out = out.replace(/<dc:title\b([^>]*)>([\s\S]*?)<\/dc:title>/i, (_m, attrs: string, orig: string) => {
      const cleanOrig = orig.trim();
      const nextTitle =
        mode === 'bilingual' && cleanOrig && cleanOrig !== translatedTitle.trim()
          ? `${cleanOrig} — ${translatedTitle.trim()}`
          : translatedTitle.trim();
      return `<dc:title${attrs}>${escapeXml(nextTitle)}</dc:title>`;
    });
  }

  return out;
}

/**
 * Model output keeps only plain inline formatting, so links and anchors that lived INSIDE a
 * translated block were lost (e.g. <li><a href="ch1.xhtml">Chapter 1</a></li> became
 * <li>باب ۱</li>, which broke the table of contents and made some readers fail to open the book).
 * This puts the original structure back around the translated text:
 *  - wrappers that span the whole block (<a href>, <span class>, ...) are re-applied with their
 *    original attributes;
 *  - id anchors inside the block are kept as empty <a id> targets (links to them keep working);
 *  - short in-text links such as footnote markers are kept after the translated text.
 * Only used for "translated only" output; bilingual output keeps the original block untouched.
 */
const INLINE_WRAPPER_TAGS = new Set(['a', 'span', 'em', 'strong', 'i', 'b', 'u', 'small', 'big', 'cite', 'q', 'font', 'abbr', 'bdi', 'bdo', 'mark', 's']);

function isBalancedInner(inner: string, qualifiedTag: string): boolean {
  const esc = qualifiedTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<(/?)${esc}(?=[\\s>/])(?:\\s+(?:[^>"']|"[^"]*"|'[^']*')*)?(/?)>`, 'gi');
  let depth = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner)) !== null) {
    if (m[0].endsWith('/>')) continue; // self-closing
    depth += m[1] === '/' ? -1 : 1;
    if (depth < 0) return false;
  }
  return depth === 0;
}

export function restoreInlineStructure(sourceHtml: string, translatedHtml: string): string {
  if (!translatedHtml) return translatedHtml;
  let inner = String(sourceHtml || '').trim();
  const opens: string[] = [];
  const closes: string[] = [];
  const wrapperRe = /^<((?:[a-zA-Z0-9_-]+:)?([a-zA-Z0-9-]+))(\s(?:[^>"']|"[^"]*"|'[^']*')*)?>([\s\S]*)<\/\1\s*>$/;
  for (let guard = 0; guard < 6; guard++) {
    const m = wrapperRe.exec(inner);
    if (!m) break;
    const tag = m[2].toLowerCase();
    if (!INLINE_WRAPPER_TAGS.has(tag) || !isBalancedInner(m[4], m[1])) break;
    const attrs = (m[3] || '').trim();
    // plain <i>/<b>/<span> without attributes: the model keeps those itself
    if (tag === 'a' || attrs) {
      opens.push(`<${m[1]}${attrs ? ` ${attrs}` : ''}>`);
      closes.unshift(`</${m[1]}>`);
    }
    inner = m[4].trim();
  }

  // id targets inside the block (links / TOC fragments that point at them keep working)
  const keepIds: string[] = [];
  const tagWithIdRe = /<(?:[a-zA-Z0-9_-]+:)?[a-zA-Z0-9-]+\b[^>]*?\sid\s*=\s*("([^"]*)"|'([^']*)')[^>]*>/gi;
  let im: RegExpExecArray | null;
  while ((im = tagWithIdRe.exec(inner)) !== null) {
    const id = (im[2] ?? im[3] ?? '').trim();
    if (id && !keepIds.includes(id)) keepIds.push(id);
  }
  const idAnchors = keepIds.map((id) => `<a id="${escapeXml(id)}"></a>`).join('');

  // short in-text links (footnote markers, [1], *, ...)
  const noteLinks: string[] = [];
  const linkRe = /<((?:[a-zA-Z0-9_-]+:)?a)\b(\s(?:[^>"']|"[^"]*"|'[^']*')*)?>([\s\S]*?)<\/\1\s*>/gi;
  let lm: RegExpExecArray | null;
  while ((lm = linkRe.exec(inner)) !== null) {
    const attrs = lm[2] || '';
    if (!/\shref\s*=/i.test(attrs)) continue;
    const text = stripTags(lm[3]);
    if (/<sup\b/i.test(lm[3]) || /noteref/i.test(attrs) || /^[[(]?(\d{1,4}|[*†‡§¶]{1,3}|[ivxlc]{1,6})[\])]?\.?$/i.test(text)) {
      // ids were already kept above as anchors; avoid duplicate ids
      noteLinks.push(lm[0].replace(/\sid\s*=\s*("[^"]*"|'[^']*')/gi, ''));
    }
  }

  const body = `${idAnchors}${translatedHtml}${noteLinks.length ? ` ${noteLinks.join(' ')}` : ''}`;
  return `${opens.join('')}${body}${closes.join('')}`;
}

export async function exportTranslatedEpub(params: {
  originalBuffer: Buffer;
  opfPath: string;
  targetLanguage: SupportedLanguage;
  mode: 'bilingual' | 'only';
  chapters: EpubChapter[];
  translatedTitle?: string;
}): Promise<Buffer> {
  const origZip = await JSZip.loadAsync(params.originalBuffer);
  assertZipWithinSizeLimits(origZip);
  const outZip = new JSZip();

  // Critical EPUB spec: mimetype MUST be first entry, stored uncompressed (STORE)
  outZip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

  const bcp47 = getBcp47Code(params.targetLanguage);
  const dir: 'rtl' | 'ltr' = isRtlLanguage(params.targetLanguage) ? 'rtl' : 'ltr';
  const sourceDir = detectSourceDir(params.chapters);

  const chapterByZipPath = new Map<string, EpubChapter>();
  for (const ch of params.chapters) {
    chapterByZipPath.set(ch.zipPath.toLowerCase(), ch);
  }

  const entryNames = Object.keys(origZip.files);
  for (const entryName of entryNames) {
    const entry = origZip.files[entryName];
    if (entry.dir) continue;
    if (entryName.toLowerCase() === 'mimetype') continue;

    if (entryName.toLowerCase() === params.opfPath.toLowerCase()) {
      const origOpf = await entry.async('string');
      const nextOpf = updateOpfMetadata(origOpf, params.targetLanguage, params.translatedTitle, params.mode, sourceDir);
      outZip.file(entryName, nextOpf, { compression: 'DEFLATE' });
      continue;
    }

    const chapter = chapterByZipPath.get(entryName.toLowerCase());
    if (chapter) {
      let rendered = chapter.templateHtml;
      for (const seg of chapter.segments) {
        const token = `%%SEG_${seg.index}%%`;
        const sanitizedTr = seg.translatedHtml ? sanitizeTranslatedInlineHtml(seg.translatedHtml) : '';
        const trHtml = sanitizedTr ? formatTranslatedSegmentXhtml(sanitizedTr, params.targetLanguage) : '';
        let replacement: string;

        if (params.mode === 'bilingual') {
          let sourceFormatted = seg.sourceHtml;
          if (!/<(?:a|img|svg|image|table|ul|ol|li)\b/i.test(seg.sourceHtml)) {
            const origLines = splitReadableLines(stripRubyFurigana(seg.sourceHtml));
            if (origLines.length > 1) {
              sourceFormatted = formatTranslatedSegmentXhtml(
                sanitizeTranslatedInlineHtml(seg.sourceHtml),
                sourceDir === 'rtl' ? 'Urdu' : 'English'
              );
            }
          }
          const origBlock = `${seg.openTag}${sourceFormatted}${seg.closeTag}`;
          if (trHtml) {
            const isInlineSeg = seg.tagName === 'span';
            // list items / table cells: a <p> after </li> or </td> would break the list or table
            // (an EPUB table of contents is an <ol> of <li>), so the translation goes inside
            // headings too: a second <hN> after the original put the book's heading rule (border-bottom /
            // <hr>-like line) between the two titles, so it looked like a line drawn over the translation.
            const isCellLike = ['li', 'td', 'th', 'dt', 'dd', 'caption', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(seg.tagName);
            const trTag = isInlineSeg || isCellLike ? 'span' : 'p';
            const trOpen = `<${trTag} class="p2p-bilingual-tr" lang="${bcp47}" xml:lang="${bcp47}" dir="${dir}">`;
            replacement = isCellLike
              ? `${seg.openTag}${sourceFormatted}<br/>${trOpen}${trHtml}</${trTag}>${seg.closeTag}`
              : isInlineSeg
                ? `${origBlock} ${trOpen}${trHtml}</${trTag}>`
                : `${origBlock}\n${trOpen}${trHtml}</${trTag}>`;
          } else {
            replacement = origBlock;
          }
        } else {
          const inner = trHtml ? restoreInlineStructure(seg.sourceHtml, trHtml) : seg.sourceHtml;
          const nextOpen = addLangDirToOpenTag(seg.openTag, bcp47, dir);
          replacement = `${nextOpen}${inner}${seg.closeTag}`;
        }

        rendered = rendered.replace(token, () => replacement);
      }

      rendered = injectDocumentAttributesAndStyle(rendered, bcp47, dir, params.mode, sourceDir);
      outZip.file(entryName, rendered, { compression: 'DEFLATE' });
      continue;
    }

    const rawBytes = await entry.async('nodebuffer');
    outZip.file(entryName, rawBytes, { compression: 'DEFLATE' });
  }

  return outZip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

/**
 * Generates an authentic multi-chapter Japanese Light Novel sample EPUB for instant studio testing.
 */
export async function buildSampleJapaneseNovelEpub(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  );

  const coverSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 880" width="600" height="880">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="55%" stop-color="#134e4a"/>
      <stop offset="100%" stop-color="#065f46"/>
    </linearGradient>
  </defs>
  <rect width="600" height="880" fill="url(#bg)"/>
  <circle cx="460" cy="180" r="95" fill="#fef3c7" opacity="0.88"/>
  <rect x="44" y="44" width="512" height="792" rx="18" fill="none" stroke="#34d399" stroke-opacity="0.35" stroke-width="2"/>
  <text x="64" y="420" fill="#ecfdf5" font-size="44" font-family="serif" font-weight="bold">星降る図書館の約束</text>
  <text x="64" y="476" fill="#a7f3d0" font-size="22" font-family="sans-serif">Promise of the Starfall Library</text>
  <text x="64" y="760" fill="#d1fae5" font-size="20" font-family="sans-serif">Kanzaki Haruka · Sample Light Novel</text>
</svg>`;

  zip.file('OEBPS/images/cover.svg', coverSvg);

  zip.file(
    'OEBPS/styles/book.css',
    `body { font-family: "Hiragino Mincho ProN", serif; line-height: 1.8; margin: 5%; color: #1e293b; }
h1 { font-size: 1.45em; border-bottom: 1px solid #cbd5e1; padding-bottom: 0.35em; margin-bottom: 1em; }
p { margin: 0.7em 0; text-indent: 1em; }`
  );

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="ja" lang="ja">
<head>
  <meta charset="UTF-8"/>
  <title>第一章：放課後の時計塔</title>
  <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body>
  <h1>第一章：放課後の時計塔</h1>
  <p><ruby>秋<rt>あき</rt></ruby>の夕暮れ、古い時計塔の窓から差し込む光の中で、<strong>凛さん</strong>は静かに古い手帳を開いた。</p>
  <p>「待ったかい、<em>春樹くん</em>？ 先生から預かった鍵、ようやく見つかったの。」</p>
  <p>階段を駆け上がってきた<strong>高木先輩</strong>は、息を整えながら微笑んだ。「いや、今来たところだ。それに、<em>美咲ちゃん</em>もあとで合流するらしい。」</p>
  <p>「本当ですか、先輩！ これで<ruby>星見<rt>ほしみ</rt></ruby>の<ruby>魔法<rt>まほう</rt></ruby>の記録が全部そろいますね。」</p>
</body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="ja" lang="ja">
<head>
  <meta charset="UTF-8"/>
  <title>第二章：銀の栞と図書館長</title>
  <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body>
  <h1>第二章：銀の栞と図書館長</h1>
  <p>地下書庫の奥では、白髪の<strong>黒川先生</strong>がランプを手に待っていた。</p>
  <p>「よく来てくれたね、諸君。<strong>東雲様</strong>が残された銀の栞は、真実を読む者にしか反応しない。」</p>
  <p>凛さんは深呼吸し、机の上の古い革表紙にそっと指先を触れた。すると、ページの隅から淡い碧色の光がふわりと立ち昇った。</p>
  <p>「すごい……！ 先生、文字が浮かび上がっています！」と美咲ちゃんは目を輝かせた。</p>
</body>
</html>`;

  const ch3 = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="ja" lang="ja">
<head>
  <meta charset="UTF-8"/>
  <title>第三章：夜空への約束</title>
  <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body>
  <h1>第三章：夜空への約束</h1>
  <p>時計塔の屋根に出ると、澄みきった夜空に無数の星が瞬いていた。</p>
  <p>「春樹くん、来年この町を離れても、私たちの約束は忘れないでね。」凛さんは少しだけ寂しそうに笑った。</p>
  <p>「当たり前だよ、凛さん。高木先輩や美咲ちゃんとも、また必ずここで会おう。」</p>
  <p>夜風が四人の声を遠くへ運び、図書館の鐘が静かに零時を告げた。</p>
</body>
</html>`;

  zip.file('OEBPS/text/chapter1.xhtml', ch1);
  zip.file('OEBPS/text/chapter2.xhtml', ch2);
  zip.file('OEBPS/text/chapter3.xhtml', ch3);

  zip.file(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="ja" lang="ja">
<head><meta charset="UTF-8"/><title>目次</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目次</h1>
    <ol>
      <li><a href="text/chapter1.xhtml">第一章：放課後の時計塔</a></li>
      <li><a href="text/chapter2.xhtml">第二章：銀の栞と図書館長</a></li>
      <li><a href="text/chapter3.xhtml">第三章：夜空への約束</a></li>
    </ol>
  </nav>
</body>
</html>`
  );

  zip.file(
    'OEBPS/toc.ncx',
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="urn:uuid:sample-starfall-library"/></head>
  <docTitle><text>星降る図書館の約束</text></docTitle>
  <navMap>
    <navPoint id="np1" playOrder="1"><navLabel><text>第一章：放課後の時計塔</text></navLabel><content src="text/chapter1.xhtml"/></navPoint>
    <navPoint id="np2" playOrder="2"><navLabel><text>第二章：銀の栞と図書館長</text></navLabel><content src="text/chapter2.xhtml"/></navPoint>
    <navPoint id="np3" playOrder="3"><navLabel><text>第三章：夜空への約束</text></navLabel><content src="text/chapter3.xhtml"/></navPoint>
  </navMap>
</ncx>`
  );

  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/opf/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:sample-starfall-library</dc:identifier>
    <dc:title>星降る図書館の約束</dc:title>
    <dc:creator>Kanzaki Haruka</dc:creator>
    <dc:language>ja</dc:language>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="cover-img" href="images/cover.svg" media-type="image/svg+xml" properties="cover-image"/>
    <item id="css" href="styles/book.css" media-type="text/css"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="text/chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/chapter2.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch3" href="text/chapter3.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
    <itemref idref="ch3"/>
  </spine>
</package>`
  );

  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}
