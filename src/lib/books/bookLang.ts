/**
 * P2P Books — automatic language detection → reading font (no setting needed).
 *
 * The language of a book is read from its metadata and from a sample of its text (the Unicode
 * script of the letters, plus common words for languages written in Latin letters). Every chapter
 * is checked again when it opens, so a mixed book (e.g. Urdu with English chapters) still gets the
 * right font in each chapter.
 *
 *   Urdu / Punjabi (Shahmukhi) / Kashmiri ...  → Noto Nastaliq Urdu (real Nastaliq)
 *   Arabic / Persian / Pashto / Sindhi          → Noto Naskh Arabic
 *   Hindi / Marathi / Nepali / Sanskrit         → Noto Serif Devanagari
 *   Bengali, Gurmukhi, Gujarati, Tamil, Telugu, Kannada, Malayalam, Sinhala, Thai → Noto Serif …
 *   Hebrew → Frank Ruhl Libre · Russian & Cyrillic → PT Serif · Greek → Literata
 *   German → Literata · French → EB Garamond · Spanish / Italian / Portuguese → Crimson Pro
 *   Other Latin-script languages → Literata · Chinese / Japanese / Korean → the device's book font
 *   English → the font chosen in Settings (unchanged).
 */
import type { BookFontId } from './bookFontFiles.ts';

export interface FontPlan {
  /** BCP-47 primary language, e.g. "ur", "de" ("" = unknown) */
  lang: string;
  /** downloaded font, or null (English / unknown / CJK system fonts) */
  font: BookFontId | null;
  /** which subsets of the font are needed */
  subsets: string[];
  /** 'script' = always used for that script; 'latin' = used only while the Settings font is "Original" */
  kind: 'script' | 'latin' | 'none';
  /** system font stack (CJK) */
  stack?: string;
  rtl: boolean;
  /** minimum line height for this script */
  minLineHeight?: number;
  /** text size multiplier for this script */
  scale?: number;
}

const NONE: FontPlan = { lang: '', font: null, subsets: [], kind: 'none', rtl: false };

const LATIN = ['latin', 'latin-ext'];

const NASTALIQ_LANGS = ['ur', 'pnb', 'ks', 'skr', 'bal', 'bsk', 'khw', 'trw', 'scl', 'hno', 'bft'];
const NASKH_LANGS = ['ar', 'fa', 'ps', 'sd', 'ckb', 'ug', 'ku', 'prs', 'pes', 'azb', 'bqi', 'glk', 'mzn', 'lrc'];
const DEVA_LANGS = ['hi', 'mr', 'ne', 'sa', 'kok', 'mai', 'bho', 'new', 'doi', 'brx', 'mag', 'awa', 'raj', 'hne'];
const CYRL_LANGS = ['ru', 'uk', 'be', 'bg', 'mk', 'kk', 'ky', 'tg', 'mn', 'tt', 'ba', 'cv', 'sah', 'ce', 'os', 'ab'];
const ROMANCE_LANGS = ['es', 'it', 'pt', 'ca', 'ro', 'gl', 'oc', 'co', 'sc', 'ast', 'an', 'lad'];
const LATIN_LANGS = [
  'en', 'de', 'fr', 'vi', 'tr', 'pl', 'nl', 'sv', 'da', 'no', 'nb', 'nn', 'fi', 'cs', 'sk', 'hu', 'id', 'ms',
  'sw', 'tl', 'fil', 'hr', 'bs', 'sl', 'lt', 'lv', 'et', 'is', 'ga', 'gd', 'cy', 'af', 'sq', 'az', 'uz', 'eo',
  'la', 'eu', 'mt', 'lb', 'fo', 'fy', 'br', 'ha', 'yo', 'ig', 'zu', 'xh', 'so', 'mg', 'haw', 'mi', 'sm', 'to',
  'jv', 'su', 'ceb', 'tk', 'qu', 'gn', 'ay', 'ht', 'rm', 'wa', 'li', 'sr-latn', ...ROMANCE_LANGS,
];

function planForLang(lang: string): FontPlan {
  const l = lang.toLowerCase();
  if (!l || l === 'en' || l === 'und') return { ...NONE, lang: l === 'und' ? '' : l };
  const script = (font: BookFontId, subsets: string[], extra: Partial<FontPlan> = {}): FontPlan => ({
    lang: l,
    font,
    subsets,
    kind: 'script',
    rtl: false,
    ...extra,
  });
  const latin = (font: BookFontId, subsets: string[] = LATIN): FontPlan => ({ lang: l, font, subsets, kind: 'latin', rtl: false });
  if (NASTALIQ_LANGS.includes(l)) return script('nastaliq', ['arabic'], { rtl: true, minLineHeight: 2.25, scale: 1.1 });
  if (NASKH_LANGS.includes(l)) return script('naskh', ['arabic'], { rtl: true, minLineHeight: 1.85, scale: 1.06 });
  if (DEVA_LANGS.includes(l)) return script('deva', ['devanagari'], { minLineHeight: 1.75, scale: 1.04 });
  if (l === 'bn' || l === 'as' || l === 'mni') return script('beng', ['bengali'], { minLineHeight: 1.75, scale: 1.04 });
  if (l === 'pa' || l === 'pa-guru') return script('guru', ['gurmukhi'], { minLineHeight: 1.75, scale: 1.04 });
  if (l === 'gu') return script('gujr', ['gujarati'], { minLineHeight: 1.75, scale: 1.04 });
  if (l === 'ta') return script('taml', ['tamil'], { minLineHeight: 1.75 });
  if (l === 'te') return script('telu', ['telugu'], { minLineHeight: 1.8 });
  if (l === 'kn') return script('knda', ['kannada'], { minLineHeight: 1.8 });
  if (l === 'ml') return script('mlym', ['malayalam'], { minLineHeight: 1.8 });
  if (l === 'si') return script('sinh', ['sinhala'], { minLineHeight: 1.75 });
  if (l === 'th') return script('thai', ['thai'], { minLineHeight: 1.8 });
  if (l === 'he' || l === 'yi' || l === 'iw') return script('hebr', ['hebrew'], { rtl: true, minLineHeight: 1.6, scale: 1.05 });
  if (l === 'zh' || l === 'ja' || l === 'ko') {
    const stack =
      l === 'ja'
        ? '"Hiragino Mincho ProN", "Yu Mincho", "YuMincho", "Noto Serif CJK JP", "Source Han Serif JP", "MS Mincho", serif'
        : l === 'ko'
          ? '"AppleMyungjo", "Nanum Myeongjo", "Noto Serif CJK KR", "Source Han Serif K", "Batang", serif'
          : '"Songti SC", "STSong", "Noto Serif CJK SC", "Source Han Serif SC", "SimSun", serif';
    return { lang: l, font: null, subsets: [], kind: 'script', stack, rtl: false, minLineHeight: 1.8 };
  }
  if (CYRL_LANGS.includes(l) || l === 'sr') return latin('ptserif', ['cyrillic', 'cyrillic-ext', ...LATIN]);
  if (l === 'el' || l === 'grc') return latin('literata', ['greek', 'greek-ext', ...LATIN]);
  if (l === 'de' || l === 'gsw' || l === 'nds') return latin('literata');
  if (l === 'fr' || l === 'frc' || l === 'wa') return latin('garamond');
  if (ROMANCE_LANGS.includes(l)) return latin('crimson');
  if (l === 'vi') return latin('literata', [...LATIN, 'vietnamese']);
  if (LATIN_LANGS.includes(l)) return latin('literata');
  return { ...NONE, lang: l };
}

// ---------------------------------------------------------------------------
// Text sampling
// ---------------------------------------------------------------------------
type Script =
  | 'arabic' | 'deva' | 'beng' | 'guru' | 'gujr' | 'taml' | 'telu' | 'knda' | 'mlym' | 'sinh'
  | 'thai' | 'hebr' | 'cyrl' | 'greek' | 'han' | 'kana' | 'hangul' | 'latin';

function scriptOf(cp: number): Script | null {
  if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a) || (cp >= 0xc0 && cp <= 0x24f) || (cp >= 0x1e00 && cp <= 0x1eff)) {
    return cp === 0xd7 || cp === 0xf7 ? null : 'latin';
  }
  if ((cp >= 0x600 && cp <= 0x6ff) || (cp >= 0x750 && cp <= 0x77f) || (cp >= 0x8a0 && cp <= 0x8ff) || (cp >= 0xfb50 && cp <= 0xfdff) || (cp >= 0xfe70 && cp <= 0xfeff)) {
    // skip Arabic punctuation and digits
    if (cp === 0x60c || cp === 0x61b || cp === 0x61f || cp === 0x6d4 || (cp >= 0x660 && cp <= 0x669) || (cp >= 0x6f0 && cp <= 0x6f9)) return null;
    return 'arabic';
  }
  if (cp >= 0x900 && cp <= 0x97f) return 'deva';
  if (cp >= 0x980 && cp <= 0x9ff) return 'beng';
  if (cp >= 0xa00 && cp <= 0xa7f) return 'guru';
  if (cp >= 0xa80 && cp <= 0xaff) return 'gujr';
  if (cp >= 0xb80 && cp <= 0xbff) return 'taml';
  if (cp >= 0xc00 && cp <= 0xc7f) return 'telu';
  if (cp >= 0xc80 && cp <= 0xcff) return 'knda';
  if (cp >= 0xd00 && cp <= 0xd7f) return 'mlym';
  if (cp >= 0xd80 && cp <= 0xdff) return 'sinh';
  if (cp >= 0xe00 && cp <= 0xe7f) return 'thai';
  if (cp >= 0x591 && cp <= 0x5ff) return 'hebr';
  if (cp >= 0x400 && cp <= 0x52f) return 'cyrl';
  if ((cp >= 0x370 && cp <= 0x3ff) || (cp >= 0x1f00 && cp <= 0x1fff)) return 'greek';
  if ((cp >= 0x3040 && cp <= 0x30ff) || (cp >= 0x31f0 && cp <= 0x31ff)) return 'kana';
  if ((cp >= 0xac00 && cp <= 0xd7af) || (cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0x3130 && cp <= 0x318f)) return 'hangul';
  if ((cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0xf900 && cp <= 0xfaff)) return 'han';
  return null;
}

const URDU_MARKS = /[\u0679\u0688\u0691\u06BA\u06BB\u06BE\u06C1\u06C2\u06C3\u06D2\u06D3]/g; // ٹ ڈ ڑ ں ھ ہ ے ۓ
const SINDHI_MARKS = /[\u067B\u0680\u067A\u067D\u067F\u0683\u0684\u0687\u068A\u068C\u068D\u068E\u0699\u06A6\u06B1\u06B3\u06BB]/g;
const PASHTO_MARKS = /[\u067C\u0681\u0685\u0689\u0693\u0696\u069A\u06AB\u06BC\u06CD\u06D0]/g;
const PERSIAN_MARKS = /[\u067E\u0686\u0698\u06AF\u06A9\u06CC]/g; // پ چ ژ گ ک ی
const ARABIC_ONLY = /[\u0629\u064A\u0643\u0649]/g; // ة ي ك ى

const STOP: Record<string, string[]> = {
  en: ['the', 'and', 'of', 'to', 'is', 'that', 'it', 'was', 'he', 'for', 'with', 'as', 'his', 'you', 'had', 'she', 'her', 'not', 'but', 'they', 'this', 'have', 'from', 'were', 'would'],
  de: ['der', 'die', 'und', 'das', 'ist', 'nicht', 'ein', 'eine', 'ich', 'sie', 'zu', 'mit', 'den', 'von', 'sich', 'auf', 'auch', 'dem', 'wie', 'im', 'dass', 'aber', 'noch', 'wir', 'war'],
  fr: ['le', 'la', 'les', 'et', 'est', 'des', 'une', 'que', 'pas', 'je', 'il', 'du', 'dans', 'pour', 'qui', 'au', 'sur', 'avec', 'ce', 'elle', 'vous', 'mais', 'nous', 'était', 'sont'],
  es: ['el', 'los', 'las', 'que', 'y', 'del', 'por', 'con', 'una', 'se', 'no', 'es', 'lo', 'para', 'su', 'al', 'como', 'pero', 'más', 'le', 'ya', 'muy', 'era', 'yo', 'sus'],
  it: ['il', 'che', 'di', 'e', 'per', 'non', 'un', 'una', 'è', 'del', 'della', 'sono', 'con', 'gli', 'ma', 'si', 'le', 'anche', 'mi', 'come', 'nel', 'alla', 'era', 'questo', 'lo'],
  pt: ['o', 'os', 'que', 'e', 'não', 'uma', 'um', 'da', 'do', 'em', 'para', 'com', 'se', 'por', 'as', 'é', 'mais', 'na', 'no', 'ao', 'mas', 'foi', 'ele', 'ela', 'você'],
  nl: ['de', 'het', 'een', 'en', 'van', 'is', 'niet', 'dat', 'ik', 'je', 'op', 'te', 'zijn', 'met', 'die', 'voor', 'maar', 'hij', 'ze', 'wat', 'er', 'aan', 'ook', 'als', 'naar'],
  tr: ['bir', 've', 'bu', 'da', 'de', 'için', 'ile', 'ne', 'çok', 'ama', 'gibi', 'daha', 'olan', 'kadar', 'sonra', 'ben', 'sen', 'onu', 'diye', 'değil'],
  pl: ['i', 'w', 'nie', 'się', 'na', 'że', 'z', 'do', 'jest', 'to', 'jak', 'ale', 'po', 'tak', 'co', 'już', 'go', 'jego', 'było', 'tylko'],
  id: ['yang', 'dan', 'di', 'itu', 'dengan', 'untuk', 'tidak', 'ini', 'dari', 'dalam', 'akan', 'pada', 'juga', 'saya', 'ke', 'karena', 'ada', 'mereka', 'kita', 'bisa'],
  sv: ['och', 'att', 'det', 'som', 'en', 'är', 'på', 'för', 'med', 'inte', 'jag', 'han', 'hon', 'av', 'till', 'den', 'var', 'har', 'om', 'så'],
};
const VIET = /[ơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹđ]/gi;

function latinLanguage(sample: string): { lang: string; score: number } {
  const lower = sample.toLowerCase();
  const viet = (lower.match(VIET) || []).length;
  if (viet > 30 && viet / Math.max(1, lower.length) > 0.01) return { lang: 'vi', score: 1 };
  const words = lower.match(/[a-zà-ÿœæßğışçł]+/g) || [];
  if (words.length < 25) return { lang: '', score: 0 };
  const counts = new Map<string, number>();
  for (const w of words.slice(0, 3000)) counts.set(w, (counts.get(w) || 0) + 1);
  let best = '';
  let bestScore = 0;
  let second = 0;
  for (const [lang, list] of Object.entries(STOP)) {
    let s = 0;
    for (const w of list) s += counts.get(w) || 0;
    const score = s / Math.min(words.length, 3000);
    if (score > bestScore) {
      second = bestScore;
      bestScore = score;
      best = lang;
    } else if (score > second) second = score;
  }
  if (bestScore < 0.08) return { lang: '', score: 0 };
  // confidence = margin over the runner-up
  return { lang: best, score: bestScore - second };
}

export interface TextGuess {
  lang: string;
  /** 0..1 — how sure the guess is */
  confidence: number;
  letters: number;
}

/** Guess the language of a piece of text (a chapter / a few pages). */
export function guessTextLanguage(text: string): TextGuess {
  const sample = text.length > 12000 ? text.slice(0, 12000) : text;
  const counts: Partial<Record<Script, number>> = {};
  let letters = 0;
  for (const ch of sample) {
    const s = scriptOf(ch.codePointAt(0) || 0);
    if (!s) continue;
    counts[s] = (counts[s] || 0) + 1;
    letters += 1;
  }
  if (letters < 30) return { lang: '', confidence: 0, letters };
  let top: Script = 'latin';
  let topN = 0;
  for (const [s, n] of Object.entries(counts) as [Script, number][]) {
    if (n > topN) {
      top = s;
      topN = n;
    }
  }
  const share = topN / letters;
  switch (top) {
    case 'arabic': {
      const ur = (sample.match(URDU_MARKS) || []).length / topN;
      const sd = (sample.match(SINDHI_MARKS) || []).length / topN;
      const ps = (sample.match(PASHTO_MARKS) || []).length / topN;
      const fa = (sample.match(PERSIAN_MARKS) || []).length / topN;
      const ar = (sample.match(ARABIC_ONLY) || []).length / topN;
      let lang = 'ar';
      if (ur > 0.02 && ur > sd && ur > ps) lang = 'ur';
      else if (sd > 0.01 && sd >= ps) lang = 'sd';
      else if (ps > 0.01) lang = 'ps';
      else if (fa > 0.02 && fa > ar) lang = 'fa';
      return { lang, confidence: share, letters };
    }
    case 'deva':
      return { lang: 'hi', confidence: share, letters };
    case 'beng':
      return { lang: 'bn', confidence: share, letters };
    case 'guru':
      return { lang: 'pa', confidence: share, letters };
    case 'gujr':
      return { lang: 'gu', confidence: share, letters };
    case 'taml':
      return { lang: 'ta', confidence: share, letters };
    case 'telu':
      return { lang: 'te', confidence: share, letters };
    case 'knda':
      return { lang: 'kn', confidence: share, letters };
    case 'mlym':
      return { lang: 'ml', confidence: share, letters };
    case 'sinh':
      return { lang: 'si', confidence: share, letters };
    case 'thai':
      return { lang: 'th', confidence: share, letters };
    case 'hebr':
      return { lang: 'he', confidence: share, letters };
    case 'cyrl':
      return { lang: 'ru', confidence: share, letters };
    case 'greek':
      return { lang: 'el', confidence: share, letters };
    case 'kana':
      return { lang: 'ja', confidence: share, letters };
    case 'hangul':
      return { lang: 'ko', confidence: share, letters };
    case 'han': {
      const kana = counts.kana || 0;
      const hangul = counts.hangul || 0;
      if (kana > topN * 0.05) return { lang: 'ja', confidence: share, letters };
      if (hangul > topN * 0.05) return { lang: 'ko', confidence: share, letters };
      return { lang: 'zh', confidence: share, letters };
    }
    default: {
      const g = latinLanguage(sample);
      return { lang: g.lang, confidence: g.lang ? Math.min(1, 0.4 + g.score * 6) * share : 0, letters };
    }
  }
}

const SCRIPT_GROUP = (lang: string): string => {
  if (NASTALIQ_LANGS.includes(lang) || NASKH_LANGS.includes(lang)) return 'arabic';
  if (DEVA_LANGS.includes(lang)) return 'deva';
  if (CYRL_LANGS.includes(lang) || lang === 'sr') return 'cyrl';
  if (['zh', 'ja', 'ko'].includes(lang)) return 'cjk';
  if (LATIN_LANGS.includes(lang)) return 'latin';
  return lang;
};

/** Primary subtag of the book's metadata language ("en-US" → "en"). */
export function metaLanguage(meta: unknown): string {
  const first = Array.isArray(meta) ? meta[0] : meta;
  if (typeof first !== 'string') return '';
  const tag = first.trim().toLowerCase().replace('_', '-');
  if (!tag) return '';
  if (tag === 'pa-arab' || tag.startsWith('pa-pk')) return 'pnb';
  if (tag.startsWith('sr-latn')) return 'sr-latn';
  const primary = tag.split('-')[0];
  // three-letter codes some converters write
  const map: Record<string, string> = { urd: 'ur', ara: 'ar', per: 'fa', fas: 'fa', hin: 'hi', eng: 'en', ger: 'de', deu: 'de', fre: 'fr', fra: 'fr', spa: 'es', ita: 'it', por: 'pt', rus: 'ru', ben: 'bn', pan: 'pa', tur: 'tr', chi: 'zh', zho: 'zh', jpn: 'ja', kor: 'ko', heb: 'he', gre: 'el', ell: 'el', pus: 'ps', snd: 'sd' };
  return map[primary] || primary;
}

/**
 * Combine the metadata language with what the text says. The text decides the script (metadata
 * is often a converter default like "en"); the metadata refines the language inside a script.
 */
export function decideLanguage(metaLang: string, guess: TextGuess | null): string {
  const g = guess && guess.lang && guess.confidence >= 0.3 ? guess.lang : '';
  if (!g) return metaLang;
  if (!metaLang || metaLang === 'und') return g;
  const sameScript = SCRIPT_GROUP(metaLang) === SCRIPT_GROUP(g);
  if (!sameScript) return g;
  if (SCRIPT_GROUP(g) === 'arabic') return g === 'ur' ? 'ur' : metaLang;
  if (SCRIPT_GROUP(g) === 'latin') {
    // metadata "en" is a common default — trust a confident text guess over it
    if (metaLang === 'en' && g !== 'en' && guess!.confidence >= 0.55) return g;
    return metaLang;
  }
  return metaLang;
}

export function fontPlanFor(lang: string): FontPlan {
  return planForLang(lang || '');
}

// ---------------------------------------------------------------------------
// Book-level detection (before the book is shown, so the font can be ready offline)
// ---------------------------------------------------------------------------
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyBook = any;

function docText(doc: Document | null | undefined): string {
  try {
    return (doc?.body?.textContent || '').replace(/\s+/g, ' ').trim();
  } catch {
    return '';
  }
}

/** Language of a whole book: metadata + text of up to three chapters from different places. */
export async function detectBookLanguage(book: AnyBook): Promise<string> {
  const meta = metaLanguage(book?.metadata?.language);
  const sections: AnyBook[] = Array.isArray(book?.sections) ? book.sections : [];
  const linear = sections.filter((s) => s && s.linear !== 'no' && typeof s.createDocument === 'function');
  if (!linear.length) return meta;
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
  return decideLanguage(meta, text.trim() ? guessTextLanguage(text) : null);
}

/** Language of one chapter document, falling back to the book language for short chapters. */
export function detectDocLanguage(doc: Document, bookLang: string): string {
  const text = docText(doc);
  const guess = guessTextLanguage(text.slice(0, 8000));
  if (guess.letters < 120) return bookLang;
  const declared = metaLanguage(doc.documentElement?.getAttribute('lang') || doc.documentElement?.getAttribute('xml:lang') || '');
  return decideLanguage(declared || bookLang, guess);
}
