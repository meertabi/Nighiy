/**
 * Pure, isomorphic formatting utilities shared across server EPUB processing, LLM translation prompts,
 * and client React readers. Must stay dependency-free so browser & Node bundles both import it cleanly.
 */

const RTL_LANG_NAMES = new Set(['urdu', 'arabic', 'persian', 'farsi', 'pashto', 'sindhi', 'hebrew', 'kurdish', 'uyghur', 'kashmiri']);
const RTL_BCP47_PREFIXES = new Set(['ur', 'ar', 'fa', 'ps', 'sd', 'he', 'iw', 'yi', 'ckb', 'ug', 'ks', 'pnb', 'skr', 'bal', 'prs', 'pes']);

export function isRtlTextLanguage(lang: string | null | undefined): boolean {
  const s = String(lang || '').trim().toLowerCase();
  if (!s) return false;
  if (RTL_LANG_NAMES.has(s)) return true;
  const primary = s.replace(/_/g, '-').split('-')[0];
  return RTL_BCP47_PREFIXES.has(primary);
}

export function decodeBasicEntities(text: string): string {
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

/**
 * Strips markup into clean plain text while preserving intentional line breaks (<br> and \n)
 * so dialogue scripts, verse, letters, and lists keep their line structure across translation.
 */
export function stripTagsPreservingBreaks(html: string): string {
  if (!html) return '';
  const withNl = html
    .replace(/\r\n?/g, '\n')
    .replace(/<br\b[^>]*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|blockquote|h[1-6])\s*>/gi, '\n');

  const decoded = decodeBasicEntities(withNl.replace(/<[^>]+>/g, ' '));

  const lines = decoded
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim());

  const collapsed: string[] = [];
  let blankRun = 0;
  for (const line of lines) {
    if (!line) {
      if (collapsed.length > 0 && blankRun === 0) {
        collapsed.push('');
        blankRun = 1;
      }
    } else {
      collapsed.push(line);
      blankRun = 0;
    }
  }
  while (collapsed.length > 0 && collapsed[collapsed.length - 1] === '') {
    collapsed.pop();
  }
  return collapsed.join('\n').trim();
}

export interface FormattedLine {
  /** Raw line HTML or text (without outer block wrapper) */
  raw: string;
  /** Optional prefix wrapper (e.g. balanced leading tag) kept outside speaker span */
  leadingTag?: string;
  /** Extracted speaker label if line starts with `Name: ...`, else null */
  speaker: string | null;
  /** Colon token (`:` or `：`) immediately following speaker, else '' */
  colon: string;
  /** Dialogue/line body after speaker colon (or full raw content if no speaker label) */
  body: string;
}

const URL_SCHEME_RE = /^(?:https?|ftp|mailto|tel|data|file|about|javascript)$/i;
const MULTI_WORD_PARTICLE_RE = /^(?:of|the|and|or|de|la|du|van|von|bin|ibn|al|el)$/i;

/** Validates whether a candidate prefix before `:` is genuinely a speaker/character label. */
function isPlausibleSpeakerLabel(rawLabel: string): boolean {
  const clean = rawLabel.replace(/<[^>]+>/g, '').trim();
  if (!clean || clean.length > 30) return false;
  if (URL_SCHEME_RE.test(clean)) return false;
  if (/^\d+(?:[.,]\d+)?$/.test(clean)) return false; // pure numbers like "10:30" or "1:2"
  if (/[.,;!?؟۔()[\]{}<>/\\=+]/.test(clean)) {
    // Allow periods only in titles like "Dr. Smith" or initials like "J. K."
    const withoutTitleDot = clean
      .replace(/\b(?:Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr)\./gi, '')
      .replace(/\b\p{L}\./gu, '');
    if (/[.,;!?؟۔()[\]{}<>/\\=+]/.test(withoutTitleDot)) return false;
  }
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 3) return false;
  if (!/\p{L}/u.test(clean)) return false;

  // Reject mixed Latin + Arabic/CJK inside one speaker label (e.g. prose word + Latin next speaker)
  const hasLatin = /[A-Za-z]/.test(clean);
  const hasArabic = /[\u0600-\u08FF]/.test(clean);
  const hasCjk = /[\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(clean);
  const scriptCount = Number(hasLatin) + Number(hasArabic) + Number(hasCjk);
  if (scriptCount > 1) return false;

  // Multi-word Latin labels (e.g. "Kiyotaka Ayanokouji", "Girl A", "Dr. Smith") shouldn't start lowercase ("He said")
  if (words.length >= 2 && hasLatin) {
    for (let i = 0; i < words.length; i += 1) {
      const w = words[i];
      if (/^[a-z]/.test(w) && (i === 0 || !MULTI_WORD_PARTICLE_RE.test(w))) {
        return false;
      }
    }
  }
  return true;
}

// Form A: whole speaker+colon wrapped in a balanced inline tag: <strong>Anonymous:</strong> Hello
const PAIRED_SPEAKER_RE =
  /^<(strong|b|em|i|span)\b[^>]*>\s*([^<>:：]{1,30}?)\s*([:：])\s*<\/\1>\s*([\s\S]+)$/iu;
// Form B: plain leading speaker label: Anonymous: Hello
const PLAIN_SPEAKER_RE =
  /^([^\s<>:：][^<>:：]{0,29}?)([:：])(?:\s+|(?<=：))([\s\S]+)$/u;

export function parseLeadingSpeaker(line: string): { speaker: string; colon: string; body: string } | null {
  const trimmed = line.trim();
  const paired = PAIRED_SPEAKER_RE.exec(trimmed);
  if (paired) {
    const [, , labelRaw, colon, body] = paired;
    const label = labelRaw.trim();
    if (isPlausibleSpeakerLabel(label) && body.trim() && !/^\d/.test(body.trim()) && !body.trim().startsWith('//')) {
      return { speaker: label, colon, body: body.trim() };
    }
  }
  const plain = PLAIN_SPEAKER_RE.exec(trimmed);
  if (plain) {
    const [, labelRaw, colon, body] = plain;
    const label = labelRaw.trim();
    if (isPlausibleSpeakerLabel(label) && body.trim() && !/^\d/.test(body.trim()) && !body.trim().startsWith('//')) {
      return { speaker: label, colon, body: body.trim() };
    }
  }
  return null;
}

/**
 * Splits a single run-on paragraph containing 2+ inline `Speaker: dialogue` turns
 * (e.g. `Anonymous: ... Mayuko: ... Anonymous: ...`) onto separate turns without touching normal prose.
 */
export function splitInlineMultiSpeakerTurns(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed) return [];

  // Candidate inline multi-speaker blocks start cleanly with a valid speaker label at index 0
  if (!parseLeadingSpeaker(trimmed)) return [trimmed];

  const hits: { boundaryStart: number }[] = [{ boundaryStart: 0 }];
  const colonRe = /[:：]/g;
  let cm: RegExpExecArray | null;

  while ((cm = colonRe.exec(trimmed)) !== null) {
    const colonIdx = cm.index;
    const colon = cm[0];
    if (colonIdx === 0) continue;

    // Inspect text after the colon (must have non-numeric, non-URL dialogue text)
    let afterRest = trimmed.slice(colonIdx + 1);
    const closeTagMatch = /^(\s*<\/(?:strong|b|em|i|span)\s*>)/i.exec(afterRest);
    if (closeTagMatch) afterRest = afterRest.slice(closeTagMatch[0].length);
    const afterTrimmed = afterRest.trim();
    if (!afterTrimmed || /^\d/.test(afterTrimmed) || afterTrimmed.startsWith('//')) continue;
    if (colon === ':' && !closeTagMatch && !/^\s/.test(afterRest)) continue;

    // Check we're not inside an HTML tag <...> or open emphasis span
    const beforeAll = trimmed.slice(0, colonIdx);
    const lastLt = beforeAll.lastIndexOf('<');
    const lastGt = beforeAll.lastIndexOf('>');
    if (lastLt > lastGt) continue;

    // Look backward up to 36 chars before the colon (or closing whitespace before optional open inline tag)
    const rawWindow = beforeAll.slice(Math.max(0, beforeAll.length - 44));
    // Strip an immediate open inline tag if paired with closeTagMatch (e.g. <strong>Name:</strong>)
    const openTagMatch = closeTagMatch
      ? /<(strong|b|em|i|span)\b[^>]*>\s*([^<>:：]+?)\s*$/i.exec(rawWindow)
      : null;

    let labelStart = -1;
    if (openTagMatch) {
      const candidateLabel = openTagMatch[2].trim();
      const absStart = Math.max(0, beforeAll.length - 44) + openTagMatch.index;
      if ((absStart === 0 || /\s$/.test(trimmed.slice(0, absStart))) && isPlausibleSpeakerLabel(candidateLabel)) {
        labelStart = absStart;
      }
    } else {
      // Collect up to 3 contiguous non-punctuation word tokens immediately preceding `colonIdx`
      const textBefore = rawWindow.replace(/\s+$/, '');
      if (textBefore.length !== rawWindow.length) continue; // whitespace directly before ':' is prose, not Name:
      const wordsBefore: { word: string; absStart: number }[] = [];
      let end = beforeAll.length;
      while (wordsBefore.length < 3 && end > 0) {
        let start = end;
        while (start > 0 && !/[\s<>:："'`“”‘’«»「」（）()[\]{}!?,;۔؟。！]/.test(beforeAll[start - 1])) {
          start -= 1;
        }
        const word = beforeAll.slice(start, end);
        if (!word) break;
        wordsBefore.unshift({ word, absStart: start });
        // Skip single space separator to inspect preceding word (only if punctuation didn't separate them)
        if (start > 0 && beforeAll[start - 1] === ' ') {
          end = start - 1;
        } else {
          break;
        }
      }

      // Try candidate labels of 3, 2, then 1 word(s); multi-word requires TitleCase (Latin) or start/punct boundary
      for (let count = wordsBefore.length; count >= 1; count -= 1) {
        const sliceWords = wordsBefore.slice(wordsBefore.length - count);
        const absStart = sliceWords[0].absStart;
        const chBefore = absStart > 0 ? beforeAll[absStart - 1] : '';
        const atBoundary = absStart === 0 || /[\s"'`“”‘’«»「」（）()[\]{}!?.۔؟。！]/.test(chBefore);
        if (!atBoundary) continue;
        const candLabel = sliceWords.map((w) => w.word).join(' ');
        // Multi-word without Latin TitleCase requires preceding sentence punctuation or index 0
        if (count >= 2 && !/[A-ZÀ-ÖØ-Þ]/.test(candLabel)) {
          const atStrongBoundary = absStart === 0 || /[.!?۔؟。！\n]/.test(chBefore);
          if (!atStrongBoundary) continue;
        }
        if (isPlausibleSpeakerLabel(candLabel)) {
          labelStart = absStart;
          break;
        }
      }
    }

    if (labelStart <= 0) continue; // index 0 is already recorded

    // Verify clean inline tag balance at labelStart so we don't split inside <em>...</em>
    const prefixBeforeSplit = trimmed.slice(0, labelStart);
    const opens = (prefixBeforeSplit.match(/<(?:em|i|b|strong|span|a)\b[^>]*>/gi) || []).length;
    const closes = (prefixBeforeSplit.match(/<\/(?:em|i|b|strong|span|a)\s*>/gi) || []).length;
    if (opens > closes) continue;

    if (labelStart > hits[hits.length - 1].boundaryStart) {
      hits.push({ boundaryStart: labelStart });
    }
  }

  if (hits.length < 2) return [trimmed];

  const turns: string[] = [];
  for (let i = 0; i < hits.length; i += 1) {
    const start = hits[i].boundaryStart;
    const end = i + 1 < hits.length ? hits[i + 1].boundaryStart : trimmed.length;
    const chunk = trimmed.slice(start, end).trim();
    if (chunk) turns.push(chunk);
  }
  return turns.length >= 2 ? turns : [trimmed];
}

/**
 * Splits raw HTML or plain text into clean, readable lines (expanding `\n`, `<br/>`, and multi-speaker runs)
 * and detects optional leading speaker labels on each line.
 */
export function splitReadableLines(raw: string): FormattedLine[] {
  if (!raw || !raw.trim()) return [];
  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .replace(/<br\b[^>]*\/?>/gi, '\n')
    .replace(/\s*\n\s*/g, '\n')
    .trim();

  if (!normalized) return [];

  const rawLines = normalized
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  const expanded: string[] = [];
  for (const rl of rawLines) {
    const split = splitInlineMultiSpeakerTurns(rl);
    for (const s of split) {
      if (s) expanded.push(s);
    }
  }

  return expanded.map((lineRaw) => {
    const sp = parseLeadingSpeaker(lineRaw);
    if (sp) {
      return {
        raw: lineRaw,
        speaker: sp.speaker,
        colon: sp.colon,
        body: sp.body,
      };
    }
    return {
      raw: lineRaw,
      speaker: null,
      colon: '',
      body: lineRaw,
    };
  });
}

/**
 * Isolates embedded Latin words/codes/names inside RTL text with `<span class="p2p-bdi" dir="auto">`
 * (safe for both EPUB 2 XHTML and EPUB 3 HTML5) so punctuation never jumps in BiDi reordering.
 */
export function wrapEmbeddedLtrBidiRunsInHtml(htmlSegment: string): string {
  if (!htmlSegment || !/[A-Za-z]/.test(htmlSegment)) return htmlSegment;
  const parts = htmlSegment.split(/(<[^>]+>)/g);
  const tagStack: string[] = [];
  const out: string[] = [];
  const latinRunRe = /[A-Za-z][A-Za-z0-9'’-]*(?:[\s./+&_-]+[A-Za-z0-9'’-]+)*[A-Za-z0-9'’]?/g;

  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith('<')) {
      if (/^<\//.test(part)) {
        if (tagStack.length > 0) tagStack.pop();
      } else if (!/\/>$/.test(part)) {
        if (/^<(?:bdi|bdo)\b/i.test(part) || /\bp2p-bdi\b/i.test(part)) {
          tagStack.push('bdi');
        } else {
          tagStack.push('other');
        }
      }
      out.push(part);
      continue;
    }
    if (tagStack.includes('bdi') || !/[A-Za-z]/.test(part)) {
      out.push(part);
      continue;
    }
    const subParts = part.split(/(&(?:[a-zA-Z]+|#\d+|#x[0-9a-fA-F]+);)/g);
    const rebuiltSub: string[] = [];
    for (const sp of subParts) {
      if (!sp) continue;
      if (sp.startsWith('&') && sp.endsWith(';')) {
        rebuiltSub.push(sp);
        continue;
      }
      rebuiltSub.push(
        sp.replace(latinRunRe, (m) => `<span class="p2p-bdi" dir="auto">${m}</span>`)
      );
    }
    out.push(rebuiltSub.join(''));
  }
  return out.join('');
}

/**
 * Formats a sanitized translated segment into clean XHTML inline markup:
 * - Multiple lines or speaker turns become distinct block-styled `<span class="p2p-tr-line">` lines
 *   so every line gets consistent vertical breathing space and valid nesting inside `<p>`, `<span>`, `<li>`, `<td>`, `<h*>`.
 * - Speaker labels are wrapped cleanly (with BiDi isolation in RTL so `Name:` stays attached cleanly on the right edge).
 * - Embedded Latin tokens in RTL text get BiDi isolation so punctuation never reverses.
 */
export function formatTranslatedSegmentXhtml(sanitizedHtml: string, targetLanguage: string): string {
  if (!sanitizedHtml || !sanitizedHtml.trim()) return sanitizedHtml;
  const rtl = isRtlTextLanguage(targetLanguage);
  const lines = splitReadableLines(sanitizedHtml);
  if (lines.length === 0) return sanitizedHtml;

  const formatSingleLine = (line: FormattedLine): string => {
    if (line.speaker) {
      const spHtml =
        rtl && /[A-Za-z]/.test(line.speaker)
          ? `<span class="p2p-bdi" dir="auto">${line.speaker}</span>`
          : line.speaker;
      const bodyHtml = rtl ? wrapEmbeddedLtrBidiRunsInHtml(line.body) : line.body;
      return `<span class="p2p-speaker">${spHtml}${line.colon}</span> ${bodyHtml}`;
    }
    return rtl ? wrapEmbeddedLtrBidiRunsInHtml(line.raw) : line.raw;
  };

  if (lines.length === 1) {
    return formatSingleLine(lines[0]);
  }

  return lines
    .map((line) => `<span class="p2p-tr-line">${formatSingleLine(line)}</span>`)
    .join('');
}

/**
 * Produces cleanly spaced plain-text lines for display/editing in textareas & clipboard copy.
 */
export function formatReadablePlainLines(rawHtmlOrText: string): string {
  const plain = stripTagsPreservingBreaks(rawHtmlOrText);
  if (!plain) return '';
  const lines = splitReadableLines(plain);
  if (lines.length <= 1) return plain;
  const hasSpeakers = lines.some((l) => Boolean(l.speaker));
  return lines.map((l) => l.raw).join(hasSpeakers ? '\n\n' : '\n');
}
