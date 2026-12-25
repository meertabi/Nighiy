/**
 * Shared language metadata & lightweight client/server language detector.
 *
 * Covers 20 languages shown in their own script (Telegram parity).
 * Correctly separates Urdu script, Devanagari Hindi, and Roman Urdu — Roman Urdu
 * must NEVER be classified as English.
 */

export interface LanguageOption {
  code: string;
  name: string;
  nativeName: string;
  rtl: boolean;
}

export const TRANSLATION_LANGUAGES: readonly LanguageOption[] = [
  { code: 'en', name: 'English', nativeName: 'English', rtl: false },
  { code: 'ur', name: 'Urdu', nativeName: 'اردو', rtl: true },
  { code: 'hi', name: 'Hindi', nativeName: 'हिन्दी', rtl: false },
  { code: 'ar', name: 'Arabic', nativeName: 'العربية', rtl: true },
  { code: 'fa', name: 'Persian', nativeName: 'فارسی', rtl: true },
  { code: 'pa', name: 'Punjabi', nativeName: 'ਪੰਜਾਬੀ', rtl: false },
  { code: 'sd', name: 'Sindhi', nativeName: 'سنڌي', rtl: true },
  { code: 'ps', name: 'Pashto', nativeName: 'پښتو', rtl: true },
  { code: 'bn', name: 'Bengali', nativeName: 'বাংলা', rtl: false },
  { code: 'tr', name: 'Turkish', nativeName: 'Türkçe', rtl: false },
  { code: 'es', name: 'Spanish', nativeName: 'Español', rtl: false },
  { code: 'fr', name: 'French', nativeName: 'Français', rtl: false },
  { code: 'de', name: 'German', nativeName: 'Deutsch', rtl: false },
  { code: 'zh', name: 'Chinese', nativeName: '中文', rtl: false },
  { code: 'ja', name: 'Japanese', nativeName: '日本語', rtl: false },
  { code: 'ru', name: 'Russian', nativeName: 'Русский', rtl: false },
  { code: 'id', name: 'Indonesian', nativeName: 'Bahasa Indonesia', rtl: false },
  { code: 'pt', name: 'Portuguese', nativeName: 'Português', rtl: false },
  { code: 'ko', name: 'Korean', nativeName: '한국어', rtl: false },
  { code: 'he', name: 'Hebrew', nativeName: 'עברית', rtl: true },
] as const;

export const RTL_LANGUAGE_CODES = new Set<string>(
  TRANSLATION_LANGUAGES.filter((l) => l.rtl).map((l) => l.code)
);

export const VALID_LANGUAGE_CODES = new Set<string>(
  TRANSLATION_LANGUAGES.map((l) => l.code)
);

const BY_CODE = new Map<string, LanguageOption>(
  TRANSLATION_LANGUAGES.map((l) => [l.code, l])
);

const BY_NAME = new Map<string, LanguageOption>();
for (const lang of TRANSLATION_LANGUAGES) {
  BY_NAME.set(lang.name.toLowerCase(), lang);
  BY_NAME.set(lang.nativeName.toLowerCase(), lang);
}
BY_NAME.set('roman urdu', BY_CODE.get('ur')!);
BY_NAME.set('roman_urdu', BY_CODE.get('ur')!);
BY_NAME.set('urdu (roman)', BY_CODE.get('ur')!);
BY_NAME.set('farsi', BY_CODE.get('fa')!);
BY_NAME.set('mandarin', BY_CODE.get('zh')!);
BY_NAME.set('simplified chinese', BY_CODE.get('zh')!);
BY_NAME.set('traditional chinese', BY_CODE.get('zh')!);

export function getLanguageByCode(code: string | null | undefined): LanguageOption | undefined {
  if (!code) return undefined;
  return BY_CODE.get(code.trim().toLowerCase());
}

export function getLanguageByName(nameOrCode: string | null | undefined): LanguageOption | undefined {
  if (!nameOrCode) return undefined;
  const key = nameOrCode.trim().toLowerCase();
  return BY_CODE.get(key) || BY_NAME.get(key);
}

export function isRtlLanguage(codeOrName: string | null | undefined): boolean {
  if (!codeOrName) return false;
  const lang = getLanguageByName(codeOrName);
  if (lang) return lang.rtl;
  const lower = codeOrName.trim().toLowerCase();
  return RTL_LANGUAGE_CODES.has(lower);
}

export function getLanguageDisplayName(codeOrName: string | null | undefined): string {
  const lang = getLanguageByName(codeOrName);
  return lang ? lang.name : String(codeOrName || '').trim() || 'Unknown';
}

// Words that are (almost) only Roman Urdu / Hinglish. Ambiguous short English words
// ("na", "to", "me", "main", "so", "us", "hi", "par", "ho") are intentionally excluded.
export const ROMAN_URDU_WORDS = new Set(
  (
    'hai hain hy hn nahi nahin nai nhi kya kia kyun kyu kiyon kaise kese kaisi kesi kaisa kesa mujhe mujhy mujh ' +
    'mera meri mere tum tumhara tumhari tumhe tumhy aap ap apka apki hamara hamari humara kar karo kero kro ' +
    'krna karna kerna rha raha rahi rhi rahe rhy tha thi thy thay hoon hun hu acha accha achha theek thik bhi bohat ' +
    'bahut bohot boht yaar yar jaan pyar pyaar pyari pyara abhi kab kahan kidhar kuch kuchh sab sath saath sakta ' +
    'sakti sakte chahiye chahye chye chahie bolo batao btao baat mat wala wali waly gaya gayi gya gyi ker kr ' +
    'sy se ka ki ke ko liye lye kyunke kyunki lekin likin magar phir haan ji jee shukriya meherbani ' +
    'samjha samjhi samajh pata pta kesy kaisy kaam kam khana khaya sona soja uth utho chalo chal dekho dekh suno ' +
    'bata bta bht wese waise aise esy esa aisa aur bhai behen dost raat subah assalam salam walaikum mubarak ' +
    'mashallah inshallah allah khuda zindagi dil waqt kal aaj aj idhar udhar yahan wahan kisko kiski'
  ).split(/\s+/)
);

export const ENGLISH_WORDS = new Set(
  (
    'the a an is are am was were be been i you he she it we they me my your his her our their this that these ' +
    'those what why how when where who which do does did done dont don\'t doesnt didnt cant can\'t wont won\'t ' +
    'not no yes yeah yep nah nope ok okay please thanks thank love like hello hey hi bye good bad great nice ' +
    'can could will would should have has had just really very so and but or if then than because about with ' +
    'for from of in on at to up down out into over again more most some any all there here now today tomorrow ' +
    'tonight morning night know think want need feel make get go going got sorry miss cute sweet babe baby lol ' +
    'omg wow sure maybe never always also too well right wrong say said tell told talk speak english'
  ).split(/\s+/)
);

const SCRIPT_PATTERNS: Array<{
  code: string;
  re: RegExp;
  minChars: number;
}> = [
  // Japanese Kana must be checked before CJK Han
  { code: 'ja', re: /[\u3040-\u309F\u30A0-\u30FF]/g, minChars: 1 },
  { code: 'ko', re: /[\uAC00-\uD7AF\u1100-\u11FF]/g, minChars: 1 },
  { code: 'zh', re: /[\u4E00-\u9FFF]/g, minChars: 1 },
  { code: 'he', re: /[\u0590-\u05FF]/g, minChars: 2 },
  { code: 'hi', re: /[\u0900-\u097F]/g, minChars: 2 },
  { code: 'pa', re: /[\u0A00-\u0A7F]/g, minChars: 2 },
  { code: 'bn', re: /[\u0980-\u09FF]/g, minChars: 2 },
  { code: 'ru', re: /[\u0400-\u04FF]/g, minChars: 2 },
];

const ARABIC_BLOCK_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const URDU_SPECIFIC_RE = /[ٹڈڑںےھہگپچژؤ]/g;
const PASHTO_SPECIFIC_RE = /[ټډړڼښځڅږ]/g;
const SINDHI_SPECIFIC_RE = /[ٻڀٺٿٽڄڃڌڍڏڐڑڔڙڦڪڱڳ]/g;
const PERSIAN_SPECIFIC_RE = /[گپچژ]/g;

const LATIN_FUNCTION_WORDS: Record<string, Set<string>> = {
  es: new Set(['hola', 'gracias', 'que', 'qué', 'por', 'para', 'con', 'una', 'los', 'las', 'pero', 'como', 'cómo', 'estoy', 'esta', 'está', 'muy', 'buenas', 'buenos', 'el', 'quiero', 'tengo', 'bien', 'amigo', 'amiga', 'mucho', 'donde', 'dónde', 'cuando', 'cuándo', 'también', 'más', 'sí']),
  fr: new Set(['bonjour', 'merci', 'avec', 'pour', 'dans', 'une', 'des', 'les', 'pas', 'mais', 'nous', 'vous', 'suis', 'est', 'salut', 'tres', 'bien']),
  de: new Set(['hallo', 'danke', 'und', 'der', 'die', 'das', 'ich', 'ist', 'nicht', 'mit', 'auf', 'aber', 'wie', 'sehr', 'bitte', 'gute', 'guten']),
  tr: new Set(['merhaba', 'tesekkur', 'teşekkür', 'bir', 've', 'ama', 'degil', 'değil', 'nasil', 'nasıl', 'iyiyim', 'cok', 'çok', 'evet', 'hayir', 'hayır', 'ben', 'sen']),
  pt: new Set(['ola', 'olá', 'obrigado', 'obrigada', 'voce', 'você', 'nao', 'não', 'com', 'para', 'uma', 'muito', 'estou', 'bem', 'tudo', 'bom', 'boa']),
  id: new Set(['halo', 'terima', 'kasih', 'tidak', 'yang', 'dan', 'untuk', 'dengan', 'saya', 'kamu', 'bisa', 'sudah', 'belum', 'apa', 'kabar', 'selamat']),
};

const LATIN_DIACRITICS: Array<{ code: string; re: RegExp }> = [
  { code: 'tr', re: /[ğşıİĞŞ]/ },
  { code: 'de', re: /[ßäöüÄÖÜ]/ },
  { code: 'pt', re: /[ãõçÃÕ]/ },
  { code: 'es', re: /[ñ¿¡Ñ]/ },
  { code: 'fr', re: /[œæçêëîïûùàèéâô]/ },
];

export interface DetectedLanguageResult {
  code: string;
  name: string;
  nativeName: string;
  isRomanUrdu: boolean;
  confidence: number;
}

function makeResult(code: string, confidence: number, isRomanUrdu = false): DetectedLanguageResult {
  const opt = BY_CODE.get(code) || BY_CODE.get('en')!;
  return {
    code: opt.code,
    name: opt.name,
    nativeName: opt.nativeName,
    isRomanUrdu,
    confidence,
  };
}

/**
 * Strip URLs, @mentions, and pure punctuation so detection runs on actual message words.
 */
function stripNonLanguageNoise(text: string): string {
  return String(text || '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/www\.\S+/gi, ' ')
    .replace(/@[\w.-]+/g, ' ')
    .trim();
}

export function detectMessageLanguage(text: string): DetectedLanguageResult | null {
  const cleaned = stripNonLanguageNoise(text);
  if (!cleaned) return null;

  // 1. Distinct non-Latin scripts
  for (const s of SCRIPT_PATTERNS) {
    const matches = cleaned.match(s.re);
    if (matches && matches.length >= s.minChars) {
      return makeResult(s.code, Math.min(1, 0.75 + matches.length * 0.05));
    }
  }

  // 2. Arabic-script family (Urdu, Pashto, Sindhi, Persian, Arabic)
  const arabicMatches = cleaned.match(ARABIC_BLOCK_RE);
  if (arabicMatches && arabicMatches.length >= 2) {
    if ((cleaned.match(PASHTO_SPECIFIC_RE) || []).length >= 1) {
      return makeResult('ps', 0.92);
    }
    if ((cleaned.match(SINDHI_SPECIFIC_RE) || []).length >= 1) {
      return makeResult('sd', 0.92);
    }
    if ((cleaned.match(URDU_SPECIFIC_RE) || []).length >= 1) {
      // Urdu-only letters like ٹ ڈ ڑ ں ے ھ ہ distinguish Urdu from Persian/Arabic
      const hasUrduOnly = /[ٹڈڑںےھہ]/.test(cleaned);
      if (hasUrduOnly) return makeResult('ur', 0.95);
      if ((cleaned.match(PERSIAN_SPECIFIC_RE) || []).length >= 1) return makeResult('fa', 0.85);
      return makeResult('ur', 0.85);
    }
    return makeResult('ar', 0.88);
  }

  // 3. Latin-script languages (Roman Urdu vs English vs ES/FR/DE/TR/PT/ID)
  const lower = cleaned.toLowerCase();
  const words = lower.match(/[a-z\u00C0-\u024F']+/g) || [];
  if (words.length === 0) return null;

  let ur = 0;
  let en = 0;
  const otherScores: Record<string, number> = {};

  for (const w of words) {
    if (ROMAN_URDU_WORDS.has(w)) {
      ur += 1;
      continue;
    }
    if (ENGLISH_WORDS.has(w)) {
      en += 1;
    }
    for (const [code, set] of Object.entries(LATIN_FUNCTION_WORDS)) {
      if (set.has(w)) {
        otherScores[code] = (otherScores[code] || 0) + 1;
      }
    }
  }

  // Roman Urdu check BEFORE English so mixed or casual Roman Urdu is never misclassified as English.
  if (ur >= 2 && ur >= en * 0.5) {
    return makeResult('ur', Math.min(0.95, 0.65 + ur * 0.08), true);
  }
  if (ur === 1 && en === 0 && words.length <= 4) {
    return makeResult('ur', 0.72, true);
  }
  if (ur === 1 && en === 1 && words.length <= 3) {
    return makeResult('ur', 0.62, true);
  }

  // Check other Latin languages by function words + diacritics
  let bestOtherCode = '';
  let bestOtherScore = 0;
  for (const [code, score] of Object.entries(otherScores)) {
    if (score > bestOtherScore) {
      bestOtherCode = code;
      bestOtherScore = score;
    }
  }
  for (const d of LATIN_DIACRITICS) {
    if (d.re.test(cleaned)) {
      if (bestOtherCode === d.code) bestOtherScore += 1.5;
      else if (bestOtherScore < 2 && en <= 1) {
        bestOtherCode = d.code;
        bestOtherScore = 1.6;
      }
    }
  }
  if (bestOtherCode && bestOtherScore >= 2 && bestOtherScore > en) {
    return makeResult(bestOtherCode, Math.min(0.92, 0.65 + bestOtherScore * 0.08));
  }
  if (bestOtherCode && bestOtherScore >= 1.5 && en === 0) {
    return makeResult(bestOtherCode, 0.75);
  }

  if (en >= 1 && en > ur) {
    return makeResult('en', Math.min(0.95, 0.6 + en * 0.08));
  }

  // Unknown short Latin text (names, codes, slang) — return null so UI doesn't hide Translate mistakenly
  return null;
}
