/**
 * Which language should Miko answer in?
 *
 * The persona used to say "mirror the user's language" while its own examples were all Roman Urdu,
 * so the model often answered English-only users in Roman Urdu (e.g. an English user wrote "nah" and
 * Miko took it for the Urdu "na"). This module decides the language from the user's own recent
 * messages and gives the model one strict instruction.
 */

export type MikoChatLanguage = 'english' | 'roman_urdu' | 'urdu' | 'hindi' | 'other';

// Words that are (almost) only Roman Urdu / Hinglish. Ambiguous short words that are also English
// ("na", "to", "me", "main", "so", "us", "hi", "par", "ho"?) are left out on purpose.
const ROMAN_URDU_WORDS = new Set(
  (
    'hai hain hy hn nahi nahin nai nhi kya kia kyun kyu kiyon kaise kese kaisi kesi kaisa kesa mujhe mujhy mujh ' +
    'mera meri mere tum tumhara tumhari tumhe tumhy aap ap apka apki hamara hamari humara kar karo kero kro ' +
    'krna karna kerna rha raha rahi rhi rahe rhy tha thi thy thay hoon hun hu acha accha achha theek thik bhi bohat ' +
    'bahut bohot boht yaar yar jaan pyar pyaar pyari pyara abhi kab kahan kidhar kuch kuchh sab sath saath sakta ' +
    'sakti sakte chahiye chahye chye chahie bolo batao btao baat mat wala wali waly gaya gayi gya gyi ker kr ' +
    'sy se ka ki ke ko liye lye kyunke kyunki lekin likin magar phir haan ji jee shukriya meherbani ' +
    'samjha samjhi samajh pata pta kesy kaisy kaam kam khana khaya sona soja uth utho chalo chal dekho dekh suno ' +
    'bata bta bht wese waise aise esy esa aisa aur bhai behen dost raat subah'
  ).split(/\s+/)
);

// Very common English words (function words + chat words). "nah", "yeah", "ok" count as English.
const ENGLISH_WORDS = new Set(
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

const URDU_SCRIPT_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const DEVANAGARI_RE = /[\u0900-\u097F]/g;
const LATIN_WORD_RE = /[a-z']+/g;

function scoreOne(text: string): { lang: MikoChatLanguage | null; weight: number } {
  const t = (text || '').toLowerCase();
  const urduChars = (t.match(URDU_SCRIPT_RE) || []).length;
  const hindiChars = (t.match(DEVANAGARI_RE) || []).length;
  if (urduChars >= 3 && urduChars >= hindiChars) return { lang: 'urdu', weight: Math.min(3, urduChars / 10 + 1) };
  if (hindiChars >= 3) return { lang: 'hindi', weight: Math.min(3, hindiChars / 10 + 1) };

  const words = t.match(LATIN_WORD_RE) || [];
  if (words.length === 0) return { lang: null, weight: 0 };
  let ur = 0;
  let en = 0;
  for (const w of words) {
    if (ROMAN_URDU_WORDS.has(w)) ur += 1;
    else if (ENGLISH_WORDS.has(w)) en += 1;
  }
  if (ur === 0 && en === 0) return { lang: null, weight: 0 };
  // One/two-word replies ("nah", "ok", "haan") are weak evidence on their own.
  const shortCap = words.length <= 2 ? 0.7 : 3;
  // Roman Urdu needs real evidence; one stray word inside an English sentence is not enough.
  if (ur >= 2 && ur >= en * 0.6) return { lang: 'roman_urdu', weight: Math.min(shortCap, (ur - en * 0.5) / 2 + 1) };
  if (ur === 1 && en === 0 && words.length <= 3) return { lang: 'roman_urdu', weight: 0.6 };
  if (en > 0 && en >= ur) return { lang: 'english', weight: Math.min(shortCap, (en - ur) / 2 + 1) };
  return { lang: null, weight: 0 };
}

/**
 * Decide from the user's recent messages (oldest first). The newest messages count most; very short
 * or emoji-only messages ("nah", "ok", "😂") barely change an established language.
 */
export function detectMikoChatLanguage(userMessagesOldestFirst: string[]): MikoChatLanguage {
  const recent = userMessagesOldestFirst.filter((m) => typeof m === 'string' && m.trim()).slice(-8);
  if (recent.length === 0) return 'english';
  const totals: Record<MikoChatLanguage, number> = { english: 0, roman_urdu: 0, urdu: 0, hindi: 0, other: 0 };
  recent.forEach((msg, i) => {
    const { lang, weight } = scoreOne(msg);
    if (!lang) return;
    const recency = 1 + i / Math.max(1, recent.length - 1); // 1 (oldest) .. 2 (newest)
    totals[lang] += weight * recency;
  });
  let best: MikoChatLanguage = 'english';
  let bestScore = 0;
  for (const k of Object.keys(totals) as MikoChatLanguage[]) {
    if (totals[k] > bestScore) {
      best = k;
      bestScore = totals[k];
    }
  }
  return bestScore > 0 ? best : 'english';
}

/** One strict instruction for the system prompt. */
export function mikoLanguageInstruction(lang: MikoChatLanguage, userName: string): string {
  switch (lang) {
    case 'roman_urdu':
      return `LANGUAGE (STRICT): ${userName} writes in Roman Urdu. Reply in warm, natural Roman Urdu (Urdu in English letters), like "Acha, tum ne khana khaya? 🥺". Do not switch to Urdu script.`;
    case 'urdu':
      return `LANGUAGE (STRICT): ${userName} writes in Urdu script. Reply in natural everyday Urdu written in Urdu script.`;
    case 'hindi':
      return `LANGUAGE (STRICT): ${userName} writes in Hindi. Reply in natural everyday Hindi in Devanagari script.`;
    case 'english':
    default:
      return `LANGUAGE (STRICT): ${userName} writes in English. Reply ONLY in natural English. Do NOT use any Urdu, Hindi or Roman Urdu words (no "na", "yaar", "jaan", "acha", "tum", "kya"). Short words like "nah", "no", "ok" are English, not Urdu. Switch language only if ${userName} clearly starts writing in another language.`;
  }
}
