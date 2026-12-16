# P2P Chats — Round 28: bilingual books keep each language's own direction (English left-to-right, Urdu right-to-left), in P2P Books and in the translator's EPUB export

**Base commit:** `ea02688` (Round 27 applied). 0 new files, 5 edited files. **No database schema change.** No new packages.

## What was wrong

In a bilingual book (English original + Urdu translation), the English text was laid out right-to-left like the Urdu: English headings were right-aligned and the page turned like an RTL book.

Cause (confirmed by rendering the exported book in the real reader with headless Chromium):
1. **Translator export (`server/epub.ts`).** In bilingual mode, the export wrote the TRANSLATION language as the book language (`<dc:language>ur</dc:language>`) and onto every page (`<html lang="ur">`). The English original paragraphs and headings had no `lang`/`dir`.
2. **Reader (foliate-js).** The reader copies the book's first `dc:language` direction onto every page that has no `dir` (`documentElement.dir ||= 'rtl'`). The whole page, and the page-turning direction, became RTL. The client then fixed only the paragraphs it classified. Headings that hold the original plus a translation `<span>` were not fixed, so English headings stayed right-aligned.

Standards used for the fix:
- EPUB Packages: "The first `dc:language` element in document order is considered the primary language." More `dc:language` elements are allowed for multilingual books.
- Readium CSS: when the publication language is RTL, the reader adds `dir="rtl"` to `html` and `body` if they don't have one. An explicit `dir` on both prevents this.
- CSS Writing Modes: the body's direction is the page direction.

## What this round changes

### 1. Translator EPUB export (`server/epub.ts`)
**Bilingual mode:**
- The page keeps the ORIGINAL `lang`, and gets an explicit `dir` on `<html>` and `<body>`.
  - The original's direction is detected from its letters by the new `detectSourceDir()`: Arabic-script or Hebrew means rtl, otherwise ltr.
- Only `.p2p-bilingual-tr` blocks and spans carry the translation `lang`/`dir`, as before.
- OPF: the original `dc:language` stays FIRST (primary), and the translation is added as a second `dc:language`.

**Translated-only mode:**
- One `dc:language` (the translation).
- `html` and `body` get the translation `dir`.
  - Before, an Urdu original translated to English kept `body dir="rtl"`.

**Page progression (spine `page-progression-direction`):**
- Translated-only follows the translation; bilingual follows the original.

**Japanese vertical originals:**
- A Japanese vertical original (`vertical-rl`, `primary-writing-mode`) translated to a non-CJK language is laid out horizontally.
- Before, Latin and Urdu text was turned on its side.

**Bilingual translation style rule:**
- The rule no longer targets every `[dir="rtl"]` element; it targets only `.p2p-bilingual-tr`.

### 2. P2P Books reader
**`bookLang.ts`:**
- Books made by the P2P translator: page and book language detection reads the ORIGINAL text only, ignoring `.p2p-bilingual-tr`.
  - Old exports wrongly marked `lang="ur"`; that mark is ignored when it equals the translation's language.
- `tagBlockLanguages` also judges the translation `<span>` inside a bilingual heading on its own.
  - The heading keeps the original's direction and font; the span gets its own (for example Nastaliq, rtl).
- The DOM only gets attributes, never inserted or removed nodes, so highlights and CFIs stay valid.

**`bookFonts.ts` `applyFontPlan`:**
- On a left-to-right page that the engine marked `dir="rtl"` only because of the book language (no own body `dir`, or a P2P bilingual page), the root is set back to `ltr`.
  - This runs synchronously in the load handler, before the paginator reads the direction, so page turning is fixed too.
- This also fixes books ALREADY exported by older translator builds; no re-export is needed.

**`readerThemes.ts`:**
- Translation paragraphs follow the reader's Justify setting.
- A translation heading span uses `text-align: start`, so an English span in an Urdu heading is not stretched by justification.

### 3. Translator in-app reader (`AITranslateStudio.tsx`)
- The original-text lines get `dir="auto"`, so an Urdu or Arabic original shows RTL and an English one LTR.
  - The translated line already used the target direction.

Verified in headless Chromium with the real reader code (paginated and scrolled modes), with these results:
- English+Urdu book, new export:
  - English h1 and paragraphs are ltr and left/justified.
  - Urdu paragraphs and the heading span are rtl in Nastaliq.
  - The root is `dir=ltr`.
- English+Urdu book, OLD export (`dc:language=ur`, no dir): the same correct result from the client fix alone.
- Urdu+English book: the Urdu page is rtl and the English translation blocks are ltr.
- Translated-only English→Urdu: everything rtl, spine `page-progression-direction="rtl"`.
- Translated-only Urdu→English: everything ltr.

---

Apply the edits below exactly. Every FIND block appears exactly once in its file.


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `server/epub.ts`

**Edit 1** — in `server/epub.ts` replace this block:

```ts
  html: string,
  bcp47: string,
  dir: 'rtl' | 'ltr',
  mode: 'bilingual' | 'only'
): string {
  const rtlRule =
    dir === 'rtl'
      ? '.p2p-bilingual-tr, [dir="rtl"] { direction: rtl; unicode-bidi: plaintext; text-align: right; line-height: 1.9; }'
      : '.p2p-bilingual-tr { direction: ltr; line-height: 1.65; }';

  const styleBlock =
    mode === 'bilingual'
      ? // No border or opacity on the translation: a side line looked like a line drawn on the text in
        // many readers, and opacity on every paragraph is slow on weak phones. Spacing alone separates them.
        `<style type="text/css">.p2p-bilingual-tr{margin-top:0.3em;margin-bottom:1em;}span.p2p-bilingual-tr{display:block;margin:0.2em 0 0;}${rtlRule}</style>`
      : `<style type="text/css">${rtlRule}</style>`;

  let out = html.replace(/<html\b([^>]*)>/i, (_full, attrs: string) => {
    const cleaned = String(attrs || '')
      .replace(/\s+(lang|xml:lang|dir)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
      .trim();
    const prefix = cleaned ? ` ${cleaned}` : '';
    return mode === 'only'
      ? `<html${prefix} lang="${bcp47}" xml:lang="${bcp47}" dir="${dir}">`
      : `<html${prefix} lang="${bcp47}" xml:lang="${bcp47}">`;
  });

  if (mode === 'only' && dir === 'rtl') {
    out = out.replace(/<body\b([^>]*)>/i, (_full, attrs: string) => {
      const cleaned = String(attrs || '').replace(/\s+dir\s*=\s*(?:"[^"]*"|'[^']*')/gi, '').trim();
      return `<body${cleaned ? ` ${cleaned}` : ''} dir="rtl">`;
    });
  }

  if (/<\/head>/i.test(out)) {
    out = out.replace(/<\/head>/i, `${styleBlock}</head>`);
  } else {
```

with:

```ts
  html: string,
  bcp47: string,
  dir: 'rtl' | 'ltr',
  mode: 'bilingual' | 'only',
  sourceDir: 'rtl' | 'ltr' = 'ltr'
): string {
  // Bilingual: only the translation blocks get the target direction. The page itself keeps the
  // ORIGINAL language and direction (before, the page was marked as the target language, so readers
  // laid an English original out right-to-left like the Urdu translation).
  const trRule =
    dir === 'rtl'
      ? '.p2p-bilingual-tr { direction: rtl; unicode-bidi: plaintext; text-align: right; line-height: 1.9; }'
      : '.p2p-bilingual-tr { direction: ltr; unicode-bidi: plaintext; text-align: left; line-height: 1.65; }';
  const onlyRule =
    dir === 'rtl'
      ? '[dir="rtl"] { direction: rtl; unicode-bidi: plaintext; text-align: right; line-height: 1.9; }'
      : '';

  // Latin / Urdu / Devanagari text in a vertical Japanese page is turned on its side: lay the page
  // out horizontally unless the translation is Japanese or Chinese.
  const horizontalRule = /^(ja|zh)/i.test(bcp47)
    ? ''
    : 'html, body, body * { writing-mode: horizontal-tb !important; -webkit-writing-mode: horizontal-tb !important; -epub-writing-mode: horizontal-tb !important; }';

  const styleBlock =
    mode === 'bilingual'
      ? // No border or opacity on the translation: a side line looked like a line drawn on the text in
        // many readers, and opacity on every paragraph is slow on weak phones. Spacing alone separates them.
        `<style type="text/css">.p2p-bilingual-tr{margin-top:0.3em;margin-bottom:1em;}span.p2p-bilingual-tr{display:block;margin:0.2em 0 0;}${trRule}${horizontalRule}</style>`
      : onlyRule || horizontalRule
        ? `<style type="text/css">${onlyRule}${horizontalRule}</style>`
        : '';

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
```

**Edit 2** — in `server/epub.ts` replace this block:

```ts
  return out;
}

function updateOpfMetadata(
  opfXml: string,
  targetLanguage: SupportedLanguage,
  translatedTitle: string | undefined,
  mode: 'bilingual' | 'only'
): string {
  const bcp47 = getBcp47Code(targetLanguage);
  let out = opfXml;

  if (/<dc:language\b[^>]*>[\s\S]*?<\/dc:language>/i.test(out)) {
    out = out.replace(/<dc:language\b[^>]*>[\s\S]*?<\/dc:language>/i, `<dc:language>${bcp47}</dc:language>`);
  } else if (/<\/metadata>/i.test(out)) {
    out = out.replace(/<\/metadata>/i, `  <dc:language>${bcp47}</dc:language>\n  </metadata>`);
  }

  if (translatedTitle && translatedTitle.trim()) {
```

with:

```ts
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
```

**Edit 3** — in `server/epub.ts` replace this block:

```ts

  const bcp47 = getBcp47Code(params.targetLanguage);
  const dir: 'rtl' | 'ltr' = isRtlLanguage(params.targetLanguage) ? 'rtl' : 'ltr';

  const chapterByZipPath = new Map<string, EpubChapter>();
  for (const ch of params.chapters) {
```

with:

```ts

  const bcp47 = getBcp47Code(params.targetLanguage);
  const dir: 'rtl' | 'ltr' = isRtlLanguage(params.targetLanguage) ? 'rtl' : 'ltr';
  const sourceDir = detectSourceDir(params.chapters);

  const chapterByZipPath = new Map<string, EpubChapter>();
  for (const ch of params.chapters) {
```

**Edit 4** — in `server/epub.ts` replace this block:

```ts

    if (entryName.toLowerCase() === params.opfPath.toLowerCase()) {
      const origOpf = await entry.async('string');
      const nextOpf = updateOpfMetadata(origOpf, params.targetLanguage, params.translatedTitle, params.mode);
      outZip.file(entryName, nextOpf, { compression: 'DEFLATE' });
      continue;
    }
```

with:

```ts

    if (entryName.toLowerCase() === params.opfPath.toLowerCase()) {
      const origOpf = await entry.async('string');
      const nextOpf = updateOpfMetadata(origOpf, params.targetLanguage, params.translatedTitle, params.mode, sourceDir);
      outZip.file(entryName, nextOpf, { compression: 'DEFLATE' });
      continue;
    }
```

**Edit 5** — in `server/epub.ts` replace this block:

```ts
        rendered = rendered.replace(token, () => replacement);
      }

      rendered = injectDocumentAttributesAndStyle(rendered, bcp47, dir, params.mode);
      outZip.file(entryName, rendered, { compression: 'DEFLATE' });
      continue;
    }
```

with:

```ts
        rendered = rendered.replace(token, () => replacement);
      }

      rendered = injectDocumentAttributesAndStyle(rendered, bcp47, dir, params.mode, sourceDir);
      outZip.file(entryName, rendered, { compression: 'DEFLATE' });
      continue;
    }
```


### File: `src/components/AITranslateStudio.tsx`

**Edit 6** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
                          Original paragraph with translation right beneath it.
                        </p>
                        <div className="pt-1.5 text-[11px] space-y-0.5 text-slate-600 dark:text-zinc-300">
                          <p className="truncate opacity-80">
                            {activeJob.targetLanguage === 'English' ? '港のそばでランタンが灯っていた。' : LAYOUT_SOURCE_SAMPLE}
                          </p>
                          <p
```

with:

```tsx
                          Original paragraph with translation right beneath it.
                        </p>
                        <div className="pt-1.5 text-[11px] space-y-0.5 text-slate-600 dark:text-zinc-300">
                          <p dir="auto" className="truncate opacity-80">
                            {activeJob.targetLanguage === 'English' ? '港のそばでランタンが灯っていた。' : LAYOUT_SOURCE_SAMPLE}
                          </p>
                          <p
```

**Edit 7** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
                    const isEditingThis = editingSegId === seg.id;
                    return (
                      <div key={seg.id} className="p-4 sm:p-5 space-y-2">
                        <p className="text-sm text-slate-600 dark:text-zinc-400 leading-relaxed">
                          {seg.originalText}
                        </p>
                        {isEditingThis ? (
```

with:

```tsx
                    const isEditingThis = editingSegId === seg.id;
                    return (
                      <div key={seg.id} className="p-4 sm:p-5 space-y-2">
                        <p dir="auto" className="text-sm text-slate-600 dark:text-zinc-400 leading-relaxed">
                          {seg.originalText}
                        </p>
                        {isEditingThis ? (
```


### File: `src/components/books/readerThemes.ts`

**Edit 8** — in `src/components/books/readerThemes.ts` replace this block:

```ts
${theme.dark ? 'img { filter: brightness(0.88) contrast(1.05); }' : ''}
pre { white-space: pre-wrap !important; }
.p2p-bilingual-tr { border: 0 !important; padding-left: 0 !important; padding-right: 0 !important; opacity: 1 !important; text-decoration: none !important; }
:is(h1, h2, h3, h4, h5, h6):has(+ .p2p-bilingual-tr) { border-bottom: 0 !important; text-decoration: none !important; box-shadow: none !important; }
::selection { background: ${theme.dark ? 'rgba(10,132,255,.45)' : 'rgba(10,132,255,.28)'}; }
aside[epub|type~="endnote"], aside[epub|type~="footnote"], aside[epub|type~="note"], aside[epub|type~="rearnote"] { display: none; }
```

with:

```ts
${theme.dark ? 'img { filter: brightness(0.88) contrast(1.05); }' : ''}
pre { white-space: pre-wrap !important; }
.p2p-bilingual-tr { border: 0 !important; padding-left: 0 !important; padding-right: 0 !important; opacity: 1 !important; text-decoration: none !important; }
.p2p-bilingual-tr:not(span) { text-align: ${prefs.justify ? 'justify' : 'start'}; }
span.p2p-bilingual-tr { text-align: start; }
:is(h1, h2, h3, h4, h5, h6):has(+ .p2p-bilingual-tr) { border-bottom: 0 !important; text-decoration: none !important; box-shadow: none !important; }
::selection { background: ${theme.dark ? 'rgba(10,132,255,.45)' : 'rgba(10,132,255,.28)'}; }
aside[epub|type~="endnote"], aside[epub|type~="footnote"], aside[epub|type~="note"], aside[epub|type~="rearnote"] { display: none; }
```


### File: `src/lib/books/bookFonts.ts`

**Edit 9** — in `src/lib/books/bookFonts.ts` replace this block:

```ts
    const declared = (root.getAttribute('lang') || '').toLowerCase().split('-')[0];
    if (plan.lang && declared !== plan.lang.split('-')[0]) root.setAttribute('lang', plan.lang);
    if (plan.rtl && root.getAttribute('dir') !== 'rtl' && !doc.body?.getAttribute('dir')) root.setAttribute('dir', 'rtl');
    // bilingual page: paragraphs in another language get that language's font too
    let others: FontPlan[] = [];
    try {
```

with:

```ts
    const declared = (root.getAttribute('lang') || '').toLowerCase().split('-')[0];
    if (plan.lang && declared !== plan.lang.split('-')[0]) root.setAttribute('lang', plan.lang);
    if (plan.rtl && root.getAttribute('dir') !== 'rtl' && !doc.body?.getAttribute('dir')) root.setAttribute('dir', 'rtl');
    // A left-to-right page must not be laid out right-to-left because the BOOK is marked with a
    // right-to-left language (the reader engine copies the book language onto every page). This is
    // the case of bilingual books (English original + Urdu translation): the page follows the
    // original, and the translation paragraphs get their own direction below (tagBlockLanguages).
    // Runs before the page is laid out, so page turning follows it too.
    else if (plan.lang && !plan.rtl && root.getAttribute('dir') === 'rtl') {
      const bodyDir = (doc.body?.getAttribute('dir') || '').toLowerCase();
      const bilingual = Boolean(doc.body?.querySelector('.p2p-bilingual-tr'));
      if (!bodyDir || bilingual) {
        root.setAttribute('dir', 'ltr');
        if (bilingual && bodyDir === 'rtl') doc.body!.setAttribute('dir', 'ltr');
      }
    }
    // bilingual page: paragraphs in another language get that language's font too
    let others: FontPlan[] = [];
    try {
```


### File: `src/lib/books/bookLang.ts`

**Edit 10** — in `src/lib/books/bookLang.ts` replace this block:

```ts
  }
}

/** Language of a whole book: metadata + text of up to three chapters from different places. */
export async function detectBookLanguage(book: AnyBook): Promise<string> {
  const meta = metaLanguage(book?.metadata?.language);
```

with:

```ts
  }
}

/** Class of the translation blocks in books made by the P2P translator in bilingual mode. */
const BILINGUAL_TR_SEL = '.p2p-bilingual-tr';

/**
 * Bilingual book from the P2P translator: the ORIGINAL text (without the translation blocks) and
 * the translation language. The original is the page's main language, so it decides the page
 * direction (an English original with an Urdu translation stays left-to-right). Null otherwise.
 */
function bilingualOriginal(doc: Document | null | undefined, limit = 8000): { text: string; trLang: string } | null {
  try {
    const body = doc?.body;
    const first = body?.querySelector(BILINGUAL_TR_SEL);
    if (!body || !first) return null;
    const trLang = metaLanguage(first.getAttribute('lang') || first.getAttributeNS(XML_NS, 'lang') || '');
    const parts: string[] = [];
    let len = 0;
    const walker = doc!.createTreeWalker(body, 4 /* NodeFilter.SHOW_TEXT */);
    for (let n = walker.nextNode(); n && len < limit; n = walker.nextNode()) {
      const parent = n.parentElement;
      if (!parent || parent.closest(BILINGUAL_TR_SEL)) continue;
      const t = n.nodeValue || '';
      if (!t.trim()) continue;
      parts.push(t);
      len += t.length;
    }
    return { text: parts.join(' ').replace(/\s+/g, ' ').trim(), trLang };
  } catch {
    return null;
  }
}

/** Language of a whole book: metadata + text of up to three chapters from different places. */
export async function detectBookLanguage(book: AnyBook): Promise<string> {
  const meta = metaLanguage(book?.metadata?.language);
```

**Edit 11** — in `src/lib/books/bookLang.ts` replace this block:

```ts
  const picks = Array.from(new Set([Math.floor(linear.length * 0.15), Math.floor(linear.length * 0.5), Math.floor(linear.length * 0.8)]))
    .map((i) => linear[Math.min(linear.length - 1, Math.max(0, i))]);
  let text = '';
  for (const s of picks) {
    try {
      const doc = await Promise.race([
        Promise.resolve(s.createDocument()),
        new Promise<null>((r) => window.setTimeout(() => r(null), 1500)),
      ]);
      text += ` ${docText(doc as Document | null).slice(0, 5000)}`;
    } catch {
      // ignore unreadable chapters
    }
    if (text.length > 9000) break;
  }
  const lang = decideLanguage(meta, text.trim() ? guessTextLanguage(text) : null);
  try {
    if (book && typeof book === 'object') bookOthers.set(book, text.trim() ? otherScriptLanguages(text, lang) : []);
  } catch {
```

with:

```ts
  const picks = Array.from(new Set([Math.floor(linear.length * 0.15), Math.floor(linear.length * 0.5), Math.floor(linear.length * 0.8)]))
    .map((i) => linear[Math.min(linear.length - 1, Math.max(0, i))]);
  let text = '';
  let biText = '';
  let biTrLang = '';
  for (const s of picks) {
    try {
      const doc = await Promise.race([
        Promise.resolve(s.createDocument()),
        new Promise<null>((r) => window.setTimeout(() => r(null), 1500)),
      ]);
      const bi = bilingualOriginal(doc as Document | null, 5000);
      if (bi) {
        biText += ` ${bi.text}`;
        if (bi.trLang) biTrLang = bi.trLang;
      }
      text += ` ${docText(doc as Document | null).slice(0, 5000)}`;
    } catch {
      // ignore unreadable chapters
    }
    if (text.length > 9000) break;
  }
  // P2P bilingual book: the book language is the original's (older translator builds wrote the
  // translation language into the metadata)
  const lang = biText.trim().length > 40
    ? decideLanguage(meta && meta !== biTrLang ? meta : '', guessTextLanguage(biText)) || meta
    : decideLanguage(meta, text.trim() ? guessTextLanguage(text) : null);
  try {
    if (book && typeof book === 'object') bookOthers.set(book, text.trim() ? otherScriptLanguages(text, lang) : []);
  } catch {
```

**Edit 12** — in `src/lib/books/bookLang.ts` replace this block:

```ts

/** Language of one chapter document, falling back to the book language for short chapters. */
export function detectDocLanguage(doc: Document, bookLang: string): string {
  const text = docText(doc);
  const guess = guessTextLanguage(text.slice(0, 8000));
  if (guess.letters < 120) return bookLang;
```

with:

```ts

/** Language of one chapter document, falling back to the book language for short chapters. */
export function detectDocLanguage(doc: Document, bookLang: string): string {
  const bi = bilingualOriginal(doc);
  if (bi && bi.text.length > 40) {
    // the page language is the original's; older translator builds marked the page (and the
    // book) with the translation language, so that mark is ignored here
    const guess = guessTextLanguage(bi.text);
    const declared = metaLanguage(doc.documentElement?.getAttribute('lang') || doc.documentElement?.getAttribute('xml:lang') || '');
    const hint = [declared, bookLang].find((l) => l && l !== bi.trLang) || '';
    return decideLanguage(hint, guess) || bookLang;
  }
  const text = docText(doc);
  const guess = guessTextLanguage(text.slice(0, 8000));
  if (guess.letters < 120) return bookLang;
```

**Edit 13** — in `src/lib/books/bookLang.ts` replace this block:

```ts
    const el = all[i];
    if (el.querySelector(BLOCK_SEL)) continue;
    if (el.closest('pre, code, svg, math')) continue;
    const text = el.textContent || '';
    const sc = countScripts(text);
    if (sc.letters < 2 || !sc.top) continue;
    blocks.push({ el, sc, explicit: explicitLangOf(el), text });
```

with:

```ts
    const el = all[i];
    if (el.querySelector(BLOCK_SEL)) continue;
    if (el.closest('pre, code, svg, math')) continue;
    let text = el.textContent || '';
    // Bilingual heading: "Chapter One<br><span class=p2p-bilingual-tr>پہلا باب</span>". The heading
    // and its translation are judged separately so each gets its own font and direction.
    const inner = el.querySelectorAll(`span${BILINGUAL_TR_SEL}`);
    for (let k = 0; k < inner.length && k < 4; k++) {
      const sp = inner[k];
      const t = sp.textContent || '';
      text = text.replace(t, ' ');
      const ssc = countScripts(t);
      if (ssc.letters >= 2 && ssc.top) blocks.push({ el: sp, sc: ssc, explicit: explicitLangOf(sp), text: t });
    }
    const sc = countScripts(text);
    if (sc.letters < 2 || !sc.top) continue;
    blocks.push({ el, sc, explicit: explicitLangOf(el), text });
```


---

## Checks after applying

1. `npx tsc --noEmit -p .` passes with no errors.
2. **Old bilingual book (already in P2P Books):** open an English + Urdu bilingual book exported before this round.
   - English headings and paragraphs are left-aligned (left-to-right).
   - Urdu paragraphs and the Urdu line under each heading are right-to-left in Nastaliq.
   - Pages turn like an English book (next page = swipe left).
   - Check both Paginated and Scrolled modes.
3. **New bilingual export:** translate a short English EPUB to Urdu in Bilingual mode and download it.
   - In the chapter files, `<html ... lang="en" dir="ltr">` and `<body dir="ltr">` are present.
   - The OPF lists `<dc:language>en</dc:language>` first, then `<dc:language>ur</dc:language>`.
   - It opens correctly in P2P Books and in other readers.
4. **Translated-only export to Urdu:** pages are `lang="ur" dir="rtl"` with `<spine page-progression-direction="rtl" ...>`, and everything reads right-to-left.
5. **Urdu (or Arabic) original → English:**
   - Bilingual: the Urdu stays right-to-left and the English translation is left-to-right.
   - Translated-only: everything is left-to-right.
6. **Japanese vertical light novel → English or Urdu:** the export reads horizontally, not sideways.
7. **Translator page reader:** an Urdu original line shows right-to-left; an English original line shows left-to-right.
8. No regression: bilingual books still have no line over or under the translated text, and fonts per language still apply.
