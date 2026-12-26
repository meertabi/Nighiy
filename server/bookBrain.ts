/**
 * Book Brain — a one-time analysis pass per book, run before translation starts, that makes light
 * novels read like a human translation (correct names, genders, voices, and terms) without long
 * prompts on every request.
 *
 * Steps:
 *  1. Local scan (free, no tokens): reads the WHOLE book and finds the recurring names, honorifics,
 *     he/she evidence next to each name, and a few spoken lines per character.
 *  2. One "agent" request (about 15k–45k tokens in, about 2k–6k out, well under 100k per book):
 *     the model gets that dossier plus short excerpts from the start, middle, and end of the book,
 *     and returns a compact character sheet (name, target spelling, gender, role, voice, how they
 *     address others), a term glossary, and a style guide.
 *  3. During translation each request only gets:
 *       - a short fixed "core" block (style guide + main cast), which stays the same so the
 *         provider's prompt cache can reuse it, and
 *       - a "scene cast" with only the characters and terms that appear in that passage.
 *     This is more accurate than sending the full list every time, and uses fewer tokens.
 */
import { getBookBrainTargetRules } from './translationStyle.ts';

export type BrainGender = 'f' | 'm' | 'u';

export interface BrainCharacter {
  name: string;
  translatedName: string;
  role: string;
  speechStyle: string;
  gender?: BrainGender;
  aliases?: string[];
  /** How the character sounds in the TARGET language (register, pronoun choice, gendered forms). */
  voice?: string;
  /** e.g. "calls Subaru 'Subaru-kun'; formal with Roswaal". */
  addressing?: string;
  /** Mentions in the book (local scan), used to order the main cast. */
  mentions?: number;
}

export interface BrainGlossaryEntry {
  source: string;
  target: string;
  note: string;
}

export interface BrainContext {
  translatedTitle: string;
  summary: string;
  characters: BrainCharacter[];
  glossary: BrainGlossaryEntry[];
  styleGuidelines: string;
  /** Set when the context was built by the Book Brain pass. */
  brainVersion?: number;
  narration?: string;
}

export const BOOK_BRAIN_VERSION = 1;
export const BOOK_BRAIN_REVIEW_MILESTONES = [20, 40, 60, 80] as const;
export const BOOK_BRAIN_TOTAL_RUNS = 1 + BOOK_BRAIN_REVIEW_MILESTONES.length; // 0% initial + 20/40/60/80% reviews = 5 runs

export interface BrainReviewPair {
  id: string;
  source: string;
  translated: string;
}

export interface BrainReviewResult {
  context: BrainContext;
  fixes: { id: string; text: string }[];
  updatedChars: number;
  updatedTerms: number;
  fixedCount: number;
  styleUpdated: boolean;
}

interface SegmentLike {
  plainText: string;
}
interface ChapterLike {
  title: string;
  segments: SegmentLike[];
}

interface Candidate {
  name: string;
  count: number;
  firstChapter: number;
  he: number;
  she: number;
  honorifics: Map<string, number>;
  titles: Map<string, number>;
  quotes: string[];
  context: string;
}

const CJK_RE = /[\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/;

const STOP_WORDS = new Set(
  (
    'The A An And But Or If When While Then There Their They This That These Those What Who Why How Where ' +
    'I I\'m I\'ll I\'ve I\'d It It\'s Its He She We You Your Our My Me Him Her His Hers Them Us Yes No Not ' +
    'Oh Ah Eh Uh Um Huh Hmm Hey Well So Now Just Even Still Yet Also Only Though Although Because Since ' +
    'After Before During Into Onto Upon With Without Within From For Of On In At By To As Is Was Were Be ' +
    'Been Are Do Does Did Done Have Has Had Can Could Would Should Will Shall May Might Must Let Lets ' +
    'Chapter Prologue Epilogue Volume Part Afterword Contents Illustration Interlude Side Story Translator ' +
    'Mr Mrs Ms Miss Sir Lady Lord Dr King Queen Prince Princess Master Madam Sister Brother Mother Father ' +
    'Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April June July ' +
    'August September October November December God Okay OK Thank Thanks Please Sorry Good Great Right ' +
    'All Some Any Every Each Both Many Much More Most Such Very Too Here Again Once Never Always Maybe ' +
    'Perhaps Really Actually Anyway However Instead Otherwise Meanwhile Suddenly Finally First Second Next Last'
  ).split(/\s+/)
);

const HONORIFIC_RE = /^(san|kun|chan|sama|senpai|sensei|dono|tan|chin|nee|nii|neesan|niisan|oneesan|oniisan|oneechan|oniichan|ojousama|bocchama)$/i;
const MALE_TITLES = new Set(['mr', 'sir', 'lord', 'king', 'prince', 'duke', 'baron', 'count', 'master', 'brother', 'father', 'uncle', 'grandpa', 'mister']);
const FEMALE_TITLES = new Set(['mrs', 'ms', 'miss', 'lady', 'queen', 'princess', 'duchess', 'baroness', 'countess', 'madam', 'mistress', 'sister', 'mother', 'aunt', 'grandma', 'missus']);
const SPEECH_VERBS =
  'said|asked|replied|shouted|yelled|whispered|muttered|murmured|cried|answered|added|continued|exclaimed|called|screamed|sighed|laughed|giggled|snapped|mumbled|declared|grumbled|retorted|insisted|protested|stammered|began';

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

function bump(map: Map<string, number>, key: string, by = 1): void {
  map.set(key, (map.get(key) || 0) + by);
}

/** Step 1: free local scan of the whole book. */
export function scanBookLocally(chapters: ChapterLike[]): { candidates: Candidate[]; isCjk: boolean; totalChars: number } {
  let totalChars = 0;
  let cjkChars = 0;
  let sampled = 0;
  for (const ch of chapters) {
    for (const s of ch.segments) {
      totalChars += s.plainText.length;
      if (sampled < 6000) {
        for (const c of s.plainText.slice(0, 200)) {
          if (/\s/.test(c)) continue;
          sampled += 1;
          if (CJK_RE.test(c)) cjkChars += 1;
        }
      }
    }
  }
  const isCjk = sampled > 0 && cjkChars / sampled > 0.3;
  const cands = new Map<string, Candidate>();
  const get = (name: string, chIdx: number): Candidate => {
    let c = cands.get(name);
    if (!c) {
      c = { name, count: 0, firstChapter: chIdx, he: 0, she: 0, honorifics: new Map(), titles: new Map(), quotes: [], context: '' };
      cands.set(name, c);
    }
    return c;
  };

  if (isCjk) {
    // Japanese / Chinese / Korean: names followed by an honorific, and katakana names.
    // Kanji/katakana only: hiragana particles (の, や, と …) must not stick to the name.
    const jpHon = /([\u4E00-\u9FFF\u30A0-\u30FFー]{1,6})(さん|くん|君|ちゃん|様|さま|先輩|先生|殿|たん)/g;
    const kata = /[\u30A0-\u30FFー]{2,10}/g;
    chapters.forEach((ch, chIdx) => {
      for (const seg of ch.segments) {
        const t = seg.plainText;
        let m: RegExpExecArray | null;
        jpHon.lastIndex = 0;
        while ((m = jpHon.exec(t))) {
          const c = get(m[1], chIdx);
          c.count += 1;
          bump(c.honorifics, m[2]);
          if (!c.context) c.context = clip(t, 160);
        }
        kata.lastIndex = 0;
        while ((m = kata.exec(t))) {
          if (m[0].replace(/ー/g, '').length < 2) continue;
          const c = get(m[0], chIdx);
          c.count += 1;
          if (!c.context) c.context = clip(t, 160);
        }
      }
    });
    // he/she evidence: 彼女 / 她 (she) vs 彼 / 他 (he) in the same paragraph as the name.
    for (const c of cands.values()) {
      if (c.count < 3) continue;
      let seen = 0;
      for (const ch of chapters) {
        for (const seg of ch.segments) {
          const t = seg.plainText;
          if (!t.includes(c.name)) continue;
          const she = (t.match(/彼女|她/g) || []).length;
          const he = (t.replace(/彼女/g, '').match(/彼|他/g) || []).length;
          c.she += she;
          c.he += he;
          if (c.quotes.length < 2) {
            const q = t.match(/「([^」]{4,80})」/);
            if (q) c.quotes.push(q[1]);
          }
          if (++seen > 60) break;
        }
        if (seen > 60) break;
      }
    }
  } else {
    // Latin and other alphabetic scripts.
    const nameRe = /\b([A-Z][a-z'’]+(?:[ -][A-Z][a-z'’]+){0,2})(?:-(san|kun|chan|sama|senpai|sensei|dono|tan|nee|nii|neesan|niisan|oneesan|oniisan|oneechan|oniichan))?\b/g;
    const titleRe = /\b(Mr|Mrs|Ms|Miss|Sir|Lady|Lord|King|Queen|Prince|Princess|Duke|Duchess|Master|Madam|Brother|Sister|Uncle|Aunt)\.?\s+([A-Z][a-z'’]+)/g;
    const speechAfter = new RegExp(`["“”]\\s*,?\\s*(?:${SPEECH_VERBS})\\s+([A-Z][a-z'’]+)`, 'g');
    const speechBefore = new RegExp(`([A-Z][a-z'’]+)\\s+(?:${SPEECH_VERBS})\\s*[,:]?\\s*["“]`, 'g');
    chapters.forEach((ch, chIdx) => {
      for (const seg of ch.segments) {
        const t = seg.plainText;
        if (!t) continue;
        const sentences = t.split(/(?<!\b(?:Mr|Mrs|Ms|Dr|St|Mt|Jr|Sr)\.)(?<=[.!?…"”])\s+/);
        for (let si = 0; si < sentences.length; si += 1) {
          const sent = sentences[si];
          let m: RegExpExecArray | null;
          nameRe.lastIndex = 0;
          while ((m = nameRe.exec(sent))) {
            const full = m[1].replace(/['’]s$/, '');
            const first = full.split(/[ -]/)[0];
            if (STOP_WORDS.has(first) || STOP_WORDS.has(full)) continue;
            if (full.length < 2) continue;
            // Skip a capitalised word that only starts a sentence (no other evidence yet).
            const atStart = m.index === 0 || /["“(]\s*$/.test(sent.slice(Math.max(0, m.index - 2), m.index));
            const c = get(full, chIdx);
            c.count += atStart ? 0.5 : 1;
            if (m[2]) bump(c.honorifics, m[2].toLowerCase());
            if (!c.context && !atStart) c.context = clip(sent, 160);
            // he/she evidence: this sentence and the next one.
            const window = `${sent} ${sentences[si + 1] || ''}`.toLowerCase();
            const he = (window.match(/\b(he|him|his|himself)\b/g) || []).length;
            const she = (window.match(/\b(she|her|hers|herself)\b/g) || []).length;
            if (he && !she) c.he += 1;
            else if (she && !he) c.she += 1;
          }
          titleRe.lastIndex = 0;
          while ((m = titleRe.exec(sent))) {
            if (STOP_WORDS.has(m[2])) continue;
            const c = get(m[2], chIdx);
            bump(c.titles, m[1].toLowerCase());
          }
        }
        let m: RegExpExecArray | null;
        for (const re of [speechAfter, speechBefore]) {
          re.lastIndex = 0;
          while ((m = re.exec(t))) {
            const c = cands.get(m[1]);
            if (!c || c.quotes.length >= 2) continue;
            const q = t.match(/["“]([^"”]{6,110})["”]/);
            if (q && !c.quotes.includes(q[1])) c.quotes.push(q[1]);
          }
        }
      }
    });
  }

  const minCount = totalChars < 60_000 ? 2 : 3;
  const candidates = [...cands.values()]
    .filter((c) => c.count >= minCount)
    .sort((a, b) => b.count - a.count)
    .slice(0, 70);
  return { candidates, isCjk, totalChars };
}

function genderHint(c: Candidate): string {
  let m = c.he;
  let f = c.she;
  for (const [t, n] of c.titles) {
    if (MALE_TITLES.has(t)) m += n * 3;
    if (FEMALE_TITLES.has(t)) f += n * 3;
  }
  for (const [h, n] of c.honorifics) {
    if (/^(kun|君|nii|niisan|oniisan|oniichan|bocchama)$/i.test(h)) m += n;
    if (/^(chan|ちゃん|nee|neesan|oneesan|oneechan|ojousama)$/i.test(h)) f += n * 0.6;
  }
  if (m + f < 2) return 'unclear';
  if (m >= f * 2) return `likely male (he:${c.he}/she:${c.she})`;
  if (f >= m * 2) return `likely female (he:${c.he}/she:${c.she})`;
  return `mixed (he:${c.he}/she:${c.she})`;
}

/** Excerpts spread across the book (start, middle, end), within a character budget. */
function spreadExcerpts(chapters: ChapterLike[], budgetChars: number, pieces: number): string[] {
  const paras: string[] = [];
  for (const ch of chapters) for (const s of ch.segments) if (s.plainText.trim()) paras.push(s.plainText.trim());
  if (paras.length === 0) return [];
  const whole = paras.join('\n');
  if (whole.length <= budgetChars) return [whole]; // short book: send it once, no repeats
  const per = Math.max(600, Math.floor(budgetChars / pieces));
  const out: string[] = [];
  for (let i = 0; i < pieces; i += 1) {
    const startIdx = Math.floor((paras.length * i) / pieces);
    let buf = '';
    for (let j = startIdx; j < paras.length && buf.length < per; j += 1) buf += `${paras[j]}\n`;
    out.push(clip(buf, per));
  }
  return out;
}

/** Step 2: the prompt for the one analysis request. Size stays within roughly 45k tokens. */
export function buildBookBrainPrompt(params: {
  chapters: ChapterLike[];
  title: string;
  author: string;
  sourceLanguage: string;
  targetLanguage: string;
  /** small ≈ 6k tokens in (Groq / small models), medium ≈ 12k, large ≈ 25k (Gemini, DeepSeek). */
  size?: 'small' | 'medium' | 'large';
}): { system: string; user: string } {
  const scan = scanBookLocally(params.chapters);
  const size = params.size || 'medium';
  // About 4 chars per token for Latin scripts and about 1.2 for CJK.
  const latinBudget = size === 'large' ? 48_000 : size === 'medium' ? 24_000 : 10_000;
  const excerptBudget = scan.isCjk ? Math.round(latinBudget / 3) : latinBudget;
  const maxCands = size === 'large' ? 70 : size === 'medium' ? 55 : 30;
  const excerpts = spreadExcerpts(params.chapters, excerptBudget, size === 'small' ? 5 : 8);
  const dossier = scan.candidates.slice(0, maxCands).map((c) => {
    const hon = [...c.honorifics.entries()].map(([h, n]) => `${h}×${n}`).join(' ');
    const ttl = [...c.titles.entries()].map(([h, n]) => `${h}×${n}`).join(' ');
    return [
      `- ${c.name} | mentions ${Math.round(c.count)} | first ch ${c.firstChapter + 1} | gender evidence: ${genderHint(c)}`,
      hon ? ` | honorifics: ${hon}` : '',
      ttl ? ` | titles: ${ttl}` : '',
      c.quotes.length ? ` | says: ${c.quotes.map((q) => `"${clip(q, 90)}"`).join(' ')}` : '',
      c.context ? ` | e.g. ${clip(c.context, 140)}` : '',
    ].join('');
  });
  const tocTitles = params.chapters
    .slice(0, 80)
    .map((c, i) => `${i + 1}. ${clip(c.title || '', 50)}`)
    .join(' | ');

  const system = [
    `You are the lead localisation editor of a professional light-novel translation team (${params.sourceLanguage} -> ${params.targetLanguage}).`,
    'You read the whole dossier carefully and prepare the "bible" that the translators will follow, so names, genders,',
    'voices, and terms stay consistent and the translation reads like it was written by a skilled human.',
    'Decide gender from evidence (pronouns, titles, honorifics, how others speak to them). Use "u" only when truly unknown.',
    'Identify the first-person narrator (if any) and his/her gender, so the narrator\'s verbs stay consistent for the whole book.',
    getBookBrainTargetRules(params.targetLanguage),
    'Return ONLY valid compact JSON, no markdown.',
  ].join('\n');

  const user = [
    `BOOK: "${params.title}" by ${params.author}`,
    `CHAPTERS: ${tocTitles}`,
    '',
    'NAME CANDIDATES FOUND IN THE WHOLE BOOK (automatic scan; some may be places, items, or false positives — drop those or move them to terms):',
    dossier.join('\n') || 'none',
    '',
    'EXCERPTS FROM ACROSS THE BOOK (start → end):',
    ...excerpts.map((e, i) => `--- excerpt ${i + 1}/${excerpts.length} ---\n${e}`),
    '',
    'Return JSON with this exact compact shape (arrays, not objects, to keep it short):',
    '{',
    `  "title": "book title in ${params.targetLanguage}",`,
    '  "summary": "2 sentences",',
    `  "narration": "POV + tense + tone + NARRATOR name and gender, e.g. first-person past, light comedic; narrator Ayanokouji (m)",`,
    `  "style": "4-8 short rules for a natural, published-quality ${params.targetLanguage} light-novel voice for THIS book: register of narration vs dialogue, honorifics policy, address forms, sound effects, inner monologue, names",`,
    `  "chars": [["original name (family name first if the source does so)", "aliases separated by |", "name in ${params.targetLanguage} script, without honorific", "f|m|u", "role (max 6 words)", "voice in ${params.targetLanguage}: register, pronoun choice, gendered verb forms, quirks (max 18 words)", "how they address key others and how others address them, e.g. aap/tum, -kun/-san (max 16 words)"]],`,
    `  "terms": [["source term", "${params.targetLanguage} term", "note (max 6 words)"]]`,
    '}',
    'Include up to 40 characters, ordered by importance, and up to 40 terms (places, skills, magic, items, titles, recurring phrases).',
  ].join('\n');

  return { system, user };
}

/** Parses JSON, repairing a reply that was cut off at the end. */
export function parseLooseJson(raw: string): unknown {
  const start = raw.indexOf('{');
  if (start < 0) throw new Error('No JSON');
  let body = raw.slice(start).replace(/```\s*$/g, '');
  const end = body.lastIndexOf('}');
  try {
    return JSON.parse(body.slice(0, end + 1));
  } catch {
    // Cut off: drop the unfinished tail, then close the open brackets.
  }
  for (let cut = body.length; cut > 0; ) {
    const lastSep = Math.max(body.lastIndexOf('],', cut - 1), body.lastIndexOf('",', cut - 1), body.lastIndexOf('"]', cut - 1));
    if (lastSep <= 0) break;
    const head = body.slice(0, lastSep + (body[lastSep + 1] === ',' ? 1 : 2));
    const stack: string[] = [];
    let inStr = false;
    let esc = false;
    for (const ch of head) {
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{' || ch === '[') stack.push(ch);
      else if (ch === '}' || ch === ']') stack.pop();
    }
    if (!inStr) {
      const closed = head.replace(/,\s*$/, '') + stack.reverse().map((c) => (c === '{' ? '}' : ']')).join('');
      try {
        return JSON.parse(closed);
      } catch {
        // keep cutting
      }
    }
    cut = lastSep;
    body = body.slice(0, lastSep + 1);
  }
  throw new Error('Invalid JSON');
}

function str(v: unknown, max = 200): string {
  return typeof v === 'string' ? clip(v, max) : '';
}

function parseCharacterRow(row: unknown): BrainCharacter | null {
  let name = '';
  let aliases: string[] = [];
  let tn = '';
  let g: BrainGender = 'u';
  let role = '';
  let voice = '';
  let addressing = '';
  if (Array.isArray(row)) {
    name = str(row[0], 60);
    aliases = str(row[1], 160).split('|').map((a) => a.trim()).filter(Boolean).slice(0, 6);
    tn = str(row[2], 60);
    const gs = str(row[3], 4).toLowerCase();
    g = gs.startsWith('f') ? 'f' : gs.startsWith('m') ? 'm' : 'u';
    role = str(row[4], 80);
    voice = str(row[5], 200);
    addressing = str(row[6], 160);
  } else if (row && typeof row === 'object') {
    const o = row as Record<string, unknown>;
    name = str(o.name, 60);
    tn = str(o.translatedName, 60);
    role = str(o.role, 80);
    voice = str(o.voice || o.speechStyle, 200);
    addressing = str(o.addressing, 160);
    aliases = Array.isArray(o.aliases) ? o.aliases.map((a) => str(a, 60)).filter(Boolean).slice(0, 6) : [];
    const gs = str(o.gender, 8).toLowerCase();
    g = gs.startsWith('f') ? 'f' : gs.startsWith('m') ? 'm' : 'u';
  }
  if (!name) return null;
  return {
    name,
    translatedName: tn || name,
    gender: g,
    aliases,
    role,
    voice,
    addressing,
    speechStyle: [g === 'f' ? 'female' : g === 'm' ? 'male' : '', voice].filter(Boolean).join('; '),
  };
}

function parseGlossaryRow(row: unknown): BrainGlossaryEntry | null {
  const r = Array.isArray(row)
    ? row
    : row && typeof row === 'object'
      ? [
          (row as Record<string, unknown>).source,
          (row as Record<string, unknown>).target,
          (row as Record<string, unknown>).note,
        ]
      : [];
  const source = str(r[0], 80);
  const target = str(r[1], 80);
  if (!source || !target) return null;
  return { source, target, note: str(r[2], 60) };
}

/** Turns the model's reply into the book context, adding mention counts from the local scan. */
export function parseBookBrainResponse(raw: string, fallbackTitle: string, chapters: ChapterLike[]): BrainContext {
  const j = parseLooseJson(raw) as Record<string, unknown>;
  const chars: BrainCharacter[] = [];
  const seen = new Set<string>();
  for (const row of Array.isArray(j.chars) ? j.chars : []) {
    const parsed = parseCharacterRow(row);
    if (!parsed || seen.has(parsed.name.toLowerCase())) continue;
    seen.add(parsed.name.toLowerCase());
    chars.push(parsed);
    if (chars.length >= 45) break;
  }
  const glossary: BrainGlossaryEntry[] = [];
  for (const row of Array.isArray(j.terms) ? j.terms : []) {
    const parsed = parseGlossaryRow(row);
    if (!parsed) continue;
    glossary.push(parsed);
    if (glossary.length >= 50) break;
  }
  if (chars.length === 0 && glossary.length === 0) throw new Error('Empty Book Brain result');

  // Count mentions in the whole book to know the main cast.
  const fullText = chapters.map((c) => c.segments.map((s) => s.plainText).join('\n')).join('\n');
  for (const c of chars) {
    let n = 0;
    for (const nm of [c.name, ...(c.aliases || [])]) {
      if (!nm || nm.length < 2) continue;
      let idx = fullText.indexOf(nm);
      let guard = 0;
      while (idx >= 0 && guard < 5000) {
        n += 1;
        guard += 1;
        idx = fullText.indexOf(nm, idx + nm.length);
      }
    }
    c.mentions = n;
  }

  const style = str(j.style, 1200);
  const narration = str(j.narration, 260);
  return {
    translatedTitle: str(j.title, 160) || fallbackTitle,
    summary: str(j.summary, 500),
    characters: chars,
    glossary,
    styleGuidelines: style,
    narration,
    brainVersion: BOOK_BRAIN_VERSION,
  };
}

function charLine(c: BrainCharacter): string {
  const g = c.gender === 'f' ? 'f' : c.gender === 'm' ? 'm' : '?';
  const parts = [c.role, c.voice, c.addressing].filter(Boolean).join('; ');
  const alias = c.aliases && c.aliases.length ? ` aka ${c.aliases.slice(0, 3).join('/')}` : '';
  return `${c.name}${alias} (${g}) → ${c.translatedName}${parts ? ` [${clip(parts, 220)}]` : ''}`;
}

const CORE_CAST = 10;
const CORE_TERMS = 12;

function mainCast(ctx: BrainContext): BrainCharacter[] {
  return [...ctx.characters].sort((a, b) => (b.mentions || 0) - (a.mentions || 0)).slice(0, CORE_CAST);
}

/**
 * Fixed block for the system prompt (same for the whole book, so the provider can cache it):
 * style guide, narration, main cast, and the most important terms.
 */
export function buildCoreGlossaryBlock(ctx: BrainContext): string {
  const lines: string[] = [];
  if (ctx.narration) lines.push(`NARRATION: ${ctx.narration}`);
  if (ctx.styleGuidelines) lines.push(`STYLE GUIDE: ${ctx.styleGuidelines}`);
  lines.push('MAIN CAST (use these spellings; make verbs/adjectives agree with each speaker\'s gender; keep each voice):');
  for (const c of mainCast(ctx)) lines.push(charLine(c));
  const terms = ctx.glossary.slice(0, CORE_TERMS);
  if (terms.length) {
    lines.push('KEY TERMS:');
    for (const g of terms) lines.push(`${g.source} → ${g.target}${g.note ? ` [${g.note}]` : ''}`);
  }
  lines.push('Other characters and terms of each passage are listed with the passage.');
  return lines.join('\n');
}

function appears(text: string, lower: string, term: string): boolean {
  if (!term || term.length < 2) return false;
  if (CJK_RE.test(term)) return text.includes(term);
  const t = term.toLowerCase();
  let idx = lower.indexOf(t);
  while (idx >= 0) {
    const before = idx === 0 ? ' ' : lower[idx - 1];
    const after = lower[idx + t.length] || ' ';
    if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after)) return true;
    idx = lower.indexOf(t, idx + 1);
  }
  return false;
}

/**
 * Per-request block: only the characters (outside the main cast) and terms that appear in this
 * passage. Returns '' when there is nothing extra.
 */
export function buildSceneCastBlock(ctx: BrainContext, passageText: string): string {
  if (!ctx.brainVersion) return '';
  const lower = passageText.toLowerCase();
  const core = new Set(mainCast(ctx).map((c) => c.name));
  const coreTerms = new Set(ctx.glossary.slice(0, CORE_TERMS).map((g) => g.source));
  const cast = ctx.characters.filter(
    (c) => !core.has(c.name) && [c.name, ...(c.aliases || [])].some((n) => appears(passageText, lower, n))
  );
  const terms = ctx.glossary.filter((g) => !coreTerms.has(g.source) && appears(passageText, lower, g.source));
  if (cast.length === 0 && terms.length === 0) return '';
  const lines: string[] = ['ALSO IN THIS PASSAGE (follow exactly):'];
  for (const c of cast.slice(0, 12)) lines.push(charLine(c));
  for (const g of terms.slice(0, 15)) lines.push(`${g.source} → ${g.target}${g.note ? ` [${g.note}]` : ''}`);
  return lines.join('\n');
}

/**
 * Selects a balanced, high-signal sample of translated paragraphs from a 20% milestone band:
 * prioritizes dialogue, character names, glossary terms, and suspicious outliers while spreading
 * picks evenly across the band so the agent catches errors anywhere in that section.
 */
export function selectReviewPairs<T extends BrainReviewPair>(
  pairs: T[],
  ctx: BrainContext,
  size: 'small' | 'medium' | 'large' = 'medium'
): T[] {
  if (pairs.length === 0) return [];
  const maxPairs = size === 'large' ? 50 : size === 'medium' ? 32 : 18;
  const latinBudget = size === 'large' ? 20_000 : size === 'medium' ? 12_000 : 6_000;
  const sampleText = pairs.slice(0, 15).map((p) => p.source).join('');
  const cjkHits = sampleText.match(new RegExp(CJK_RE.source, 'g'))?.length || 0;
  const isCjk = sampleText.length > 0 && cjkHits / sampleText.length > 0.3;
  const charBudget = isCjk ? Math.round(latinBudget / 2.2) : latinBudget;

  if (pairs.length <= maxPairs) {
    const out: T[] = [];
    let used = 0;
    for (const p of pairs) {
      const cost = p.source.length + p.translated.length + 24;
      if (out.length > 0 && used + cost > charBudget) break;
      out.push(p);
      used += cost;
    }
    return out;
  }

  const keyNames = ctx.characters.slice(0, 20).flatMap((c) => [c.name, ...(c.aliases || [])]).filter((n) => n.length >= 2);
  const keyTerms = ctx.glossary.slice(0, 25).map((g) => g.source).filter((s) => s.length >= 2);
  const scorePair = (p: T): number => {
    let score = 0;
    const src = p.source;
    const tr = p.translated;
    if (/["“「『]/.test(src)) score += 2;
    const ratio = src.length > 0 ? tr.length / src.length : 1;
    if (ratio < 0.35 || ratio > 3.2) score += 5;
    if (isCjk && CJK_RE.test(tr)) score += 6;
    const lower = src.toLowerCase();
    for (const n of keyNames) {
      if (appears(src, lower, n)) {
        score += 1.5;
        break;
      }
    }
    for (const t of keyTerms) {
      if (appears(src, lower, t)) {
        score += 1.2;
        break;
      }
    }
    return score;
  };

  // Partition band into even buckets and pick the highest-signal paragraph from each bucket.
  const bucketCount = maxPairs;
  const selected: T[] = [];
  let used = 0;
  for (let b = 0; b < bucketCount; b += 1) {
    const start = Math.floor((pairs.length * b) / bucketCount);
    const end = Math.max(start + 1, Math.floor((pairs.length * (b + 1)) / bucketCount));
    let best = pairs[start];
    let bestScore = scorePair(best);
    for (let i = start + 1; i < Math.min(end, pairs.length); i += 1) {
      const sc = scorePair(pairs[i]);
      if (sc > bestScore) {
        best = pairs[i];
        bestScore = sc;
      }
    }
    const cost = best.source.length + best.translated.length + 24;
    if (selected.length > 0 && used + cost > charBudget) continue;
    selected.push(best);
    used += cost;
  }
  return selected;
}

/** Prompt for a 20% milestone Book Brain accuracy review pass (runs at 20%, 40%, 60%, 80%). */
export function buildBookBrainReviewPrompt(params: {
  existingContext: BrainContext;
  pairs: BrainReviewPair[];
  milestonePct: number;
  runNumber: number;
  totalRuns?: number;
  title: string;
  author: string;
  sourceLanguage: string;
  targetLanguage: string;
}): { system: string; user: string } {
  const totalRuns = params.totalRuns ?? BOOK_BRAIN_TOTAL_RUNS;
  const system = [
    `You are the senior localisation editor reviewing a ${params.sourceLanguage} -> ${params.targetLanguage} light-novel translation at the ${params.milestonePct}% milestone (agent check ${params.runNumber}/${totalRuns}).`,
    'Compare each translated paragraph against its source and the current book bible.',
    'Find and fix:',
    '1. Character errors: wrong gender/pronoun/verb agreement, wrong target spelling, inconsistent voice or addressing, or newly introduced characters.',
    '2. Glossary errors: inconsistent term/place/skill translations or newly introduced recurring terms.',
    '3. Narration/style drift: POV, tense, narrator gender, honorific consistency, or unnatural register.',
    '4. Paragraph translation errors: mistranslated meaning, dropped or added sentences, untranslated source-language remnants, wrong character names/terms, or wrong gender agreement.',
    getBookBrainTargetRules(params.targetLanguage),
    'Return ONLY valid compact JSON, no markdown.',
  ].join('\n');

  const charLines = params.existingContext.characters.slice(0, 45).map((c) => charLine(c)).join('\n') || 'none';
  const termLines = params.existingContext.glossary
    .slice(0, 50)
    .map((g) => `${g.source} → ${g.target}${g.note ? ` [${g.note}]` : ''}`)
    .join('\n') || 'none';

  const pairBlocks = params.pairs.map((p) => `[${p.id}]\nSRC: ${clip(p.source, 650)}\nTR:  ${clip(p.translated, 750)}`);

  const user = [
    `BOOK: "${params.title}" by ${params.author} (${params.milestonePct}% milestone review, run ${params.runNumber}/${totalRuns})`,
    '',
    'CURRENT BOOK BIBLE:',
    params.existingContext.narration ? `NARRATION: ${params.existingContext.narration}` : '',
    params.existingContext.styleGuidelines ? `STYLE GUIDE: ${params.existingContext.styleGuidelines}` : '',
    'CHARACTERS:',
    charLines,
    'GLOSSARY:',
    termLines,
    '',
    `RECENTLY TRANSLATED SAMPLE (${params.pairs.length} paragraphs):`,
    pairBlocks.join('\n\n'),
    '',
    'Return ONLY JSON in this exact compact shape. Leave arrays/strings empty when no change is needed:',
    '{',
    '  "narration": "corrected narration line ONLY if wrong/incomplete, else empty string",',
    '  "style": "updated complete style guide ONLY if a rule needs fixing/adding, else empty string",',
    '  "chars": [["original name", "aliases|...", "name in target script", "f|m|u", "role", "voice", "addressing"]],',
    '  "terms": [["source term", "target term", "note"]],',
    '  "fixes": [["exact paragraph id from brackets above", "full corrected target translation preserving any inline HTML tags"]]',
    '}',
    'Include ONLY characters/terms that need correction or are newly introduced, and ONLY paragraph ids that genuinely have an error.',
  ]
    .filter((line) => line !== undefined)
    .join('\n');

  return { system, user };
}

/** Merges a milestone review JSON response into BookContext and returns validated paragraph fixes. */
export function applyBookBrainReviewResponse(
  raw: string,
  existingContext: BrainContext,
  pairs: BrainReviewPair[]
): BrainReviewResult {
  const j = parseLooseJson(raw) as Record<string, unknown>;
  const nextChars = existingContext.characters.map((c) => ({ ...c, ...(c.aliases ? { aliases: [...c.aliases] } : {}) }));
  const nextGlossary = existingContext.glossary.map((g) => ({ ...g }));

  const findCharIdx = (candidate: BrainCharacter): number => {
    const key = candidate.name.toLowerCase();
    return nextChars.findIndex(
      (c) =>
        c.name.toLowerCase() === key ||
        (c.aliases || []).some((a) => a.toLowerCase() === key) ||
        (candidate.aliases || []).some((a) => a.toLowerCase() === c.name.toLowerCase())
    );
  };

  let updatedChars = 0;
  for (const row of Array.isArray(j.chars) ? j.chars : []) {
    const parsed = parseCharacterRow(row);
    if (!parsed) continue;
    const idx = findCharIdx(parsed);
    if (idx >= 0) {
      const prev = nextChars[idx];
      const mergedAliases = [...new Set([...(prev.aliases || []), ...(parsed.aliases || [])])].slice(0, 8);
      const nextGender: BrainGender = parsed.gender === 'f' || parsed.gender === 'm' ? parsed.gender : prev.gender || 'u';
      const nextTranslated = parsed.translatedName && parsed.translatedName !== parsed.name ? parsed.translatedName : prev.translatedName;
      const nextRole = parsed.role || prev.role;
      const nextVoice = parsed.voice || prev.voice || '';
      const nextAddr = parsed.addressing || prev.addressing || '';
      const nextSpeech = [nextGender === 'f' ? 'female' : nextGender === 'm' ? 'male' : '', nextVoice].filter(Boolean).join('; ') || prev.speechStyle;
      const changed =
        nextTranslated !== prev.translatedName ||
        nextGender !== (prev.gender || 'u') ||
        nextVoice !== (prev.voice || '') ||
        nextAddr !== (prev.addressing || '') ||
        nextRole !== prev.role ||
        mergedAliases.length !== (prev.aliases || []).length;
      if (changed) {
        nextChars[idx] = {
          ...prev,
          translatedName: nextTranslated,
          gender: nextGender,
          aliases: mergedAliases,
          role: nextRole,
          voice: nextVoice,
          addressing: nextAddr,
          speechStyle: nextSpeech,
        };
        updatedChars += 1;
      }
    } else if (nextChars.length < 80) {
      nextChars.push({ ...parsed, mentions: 1 });
      updatedChars += 1;
    }
  }

  let updatedTerms = 0;
  for (const row of Array.isArray(j.terms) ? j.terms : []) {
    const parsed = parseGlossaryRow(row);
    if (!parsed) continue;
    const idx = nextGlossary.findIndex((g) => g.source.toLowerCase() === parsed.source.toLowerCase());
    if (idx >= 0) {
      const prev = nextGlossary[idx];
      if (parsed.target !== prev.target || (parsed.note && parsed.note !== prev.note)) {
        nextGlossary[idx] = { source: prev.source, target: parsed.target, note: parsed.note || prev.note };
        updatedTerms += 1;
      }
    } else if (nextGlossary.length < 80) {
      nextGlossary.push(parsed);
      updatedTerms += 1;
    }
  }

  let styleUpdated = false;
  let nextNarration = existingContext.narration || '';
  const candNarration = str(j.narration, 260);
  if (candNarration && candNarration !== nextNarration) {
    nextNarration = candNarration;
    styleUpdated = true;
  }
  let nextStyle = existingContext.styleGuidelines || '';
  const candStyle = str(j.style, 1200);
  if (candStyle && candStyle !== nextStyle) {
    nextStyle = candStyle;
    styleUpdated = true;
  }

  const pairMap = new Map<string, BrainReviewPair>();
  for (const p of pairs) pairMap.set(p.id, p);
  const fixes: { id: string; text: string }[] = [];
  const seenFix = new Set<string>();
  for (const row of Array.isArray(j.fixes) ? j.fixes : []) {
    if (!Array.isArray(row)) continue;
    const id = typeof row[0] === 'string' ? row[0].trim() : '';
    const text = typeof row[1] === 'string' ? row[1].trim() : '';
    if (!id || !text || seenFix.has(id)) continue;
    const orig = pairMap.get(id);
    if (!orig) continue;
    if (text === orig.translated.trim()) continue;
    // Guard against truncated/degenerate replacements
    if (orig.translated.length > 24 && text.length < Math.floor(orig.translated.length * 0.25)) continue;
    if (text.length > Math.max(4000, orig.translated.length * 4)) continue;
    seenFix.add(id);
    fixes.push({ id, text });
    if (fixes.length >= pairs.length) break;
  }

  return {
    context: {
      ...existingContext,
      characters: nextChars,
      glossary: nextGlossary,
      styleGuidelines: nextStyle,
      ...(nextNarration ? { narration: nextNarration } : {}),
      brainVersion: existingContext.brainVersion || BOOK_BRAIN_VERSION,
    },
    fixes,
    updatedChars,
    updatedTerms,
    fixedCount: fixes.length,
    styleUpdated,
  };
}
