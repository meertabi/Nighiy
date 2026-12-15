# P2P Chats — Round 27: instant Pause/Stop, no double messages, Chat Lock PIN fix, Book Brain translation quality, "Buddy" naming, Users API only working keys, buddy never covers buttons, smoother on weak phones

**Base commit:** `9e1552e` (Round 26 applied). 3 NEW server files, 22 edited files. **No database schema change** (no new table, no new column). The cross-server Pause/Stop signal uses rows in the existing `platform_settings` table.

## What was wrong and what this round fixes

### 1. Translation Pause / Stop did nothing or took effect very late
Cause: Pause/Stop only set a flag. The flag was checked between requests, so the running AI request (often 30–120 s, with retries and back-off sleeps) had to finish first. Stop on a *paused* job did nothing at all. On more than one server instance, the button could hit an instance that was not running the job.
Fix:
- New `server/jobSignal.ts`: every translation run gets its own `AbortController`, carried with `AsyncLocalStorage`. All provider calls (`fetch` in `translate.ts` and `customEngineClient.ts`, the Gemini SDK call, and the retry/back-off sleeps) are aborted the moment Pause/Stop is pressed. The open HTTP request is really closed.
- The Pause/Stop routes save `paused`/`cancelled` at once and broadcast it. A late progress write from the stopping run can no longer flip the status back to `running`.
- Resume waits for the old run to finish closing (normally a few ms), so two runs never work on one book.
- Stop now also works on a paused job.
- Multiple instances: if the instance that got the click is not running the job, it writes a `job_stop_signal:<jobId>` row to Cloud SQL `platform_settings`. The running instance checks it every 3 s. Each signal carries a timestamp, and a run only obeys signals newer than its own start.
- Client: Pause/Stop show the new state on the first tap (optimistic). Double taps are ignored. Late "running" events cannot undo the tap.
- Tested with a slow mock provider: Pause and Stop answer in 10–20 ms, the in-flight provider request is closed (broken pipe on the provider side), no further requests are made, and Resume continues from the checkpoint.

### 2. Messages were sometimes sent twice
Cause: before the message bubble appeared, every Send first made a network round trip to fetch the peer's public key. On a slow network nothing happened for seconds, so users tapped again, which sent a second copy. A retry that reached a different server instance could also create a second row.
Fix:
- The peer key is checked when the chat opens and then at most every 2 minutes (cached key after 2.5 s on slow networks). The bubble appears at once.
- The text box clears on the first tap. A double tap of the same message is ignored. If the send cannot start (offline, maintenance, …), the text is put back.
- Server: the message id is derived from the client message id (SHA-256), so a retry on another instance writes the SAME row (Cloud SQL upserts by id). The local insert is `INSERT OR IGNORE`.

### 3. Chat Lock said "wrong PIN" after some days, although the PIN was correct
Cause, found in `server/cloudSync.ts`: `persistUserSettingsToCloud()` uploaded the whole settings row, including `chat_lock_pin_hash`, from whatever local SQLite copy an instance had. Instances with an old copy (after a restart, or the backfill job) overwrote the newest PIN hash in Cloud SQL with an old one, or with null. After the next restart the old hash came back, so the current PIN was "wrong". A second cause: the PIN box was a password field, so the browser could fill in the saved account password, and its digits were checked as the PIN.
Fix:
- `persistUserSettingsToCloud` no longer writes `chatLockPinHash` on update. Only the PIN route writes it, through the new `persistChatLockPinToCloud()`, and it is awaited.
- Verify checks the local hash and then the Cloud SQL hash. If only the cloud hash matches, the local copy is repaired.
- PIN input accepts Urdu, Arabic and Persian digits (normalized to 0–9 on client and server).
- The PIN box is a text field shown as dots, with autofill off, so the browser no longer fills it in.
- If the status check fails, "Create PIN" is no longer opened by mistake. If setup finds an existing PIN (409 `PIN_EXISTS`), the modal switches to "enter PIN".

### 4. Translation page glitches and lag
- The 1-second timer no longer re-renders the whole studio all the time. It only runs while a timed key is counting down and the page is visible.
- Live progress events are merged and applied at most every 400 ms. Status changes are still applied at once.
- Characters & Glossary shows ♀/♂ next to each character.
- Shorter input placeholders, so they are no longer cut off on phones.
- The "Reading Layout" preview line was always German. It now shows the chosen target language (Urdu is shown right-to-left).
- The note "Your API key is stored on our backend and is visible to the administrator…" under "Use your own API key" is removed. The short popup after activation stays.

### 5. Light-novel translation quality: names, genders and tone ("Book Brain")
New `server/bookBrain.ts`. Before translating, one analysis pass runs per book:
1. **Free local scan of the WHOLE book** (no tokens). It finds recurring names, honorifics (-san/-kun/-chan…, Mr/Miss/Lady…, さん/くん/ちゃん…), he/she evidence next to each name, and spoken lines per character. It works for English and other Latin-script books, and for Japanese, Chinese and Korean.
2. **One "agent" request** with that dossier plus excerpts from the start, middle and end of the book. It returns a compact bible: target-script spelling, gender, role, voice in the target language (register, tum/aap, gendered verb forms), how each character addresses the others, a term glossary, and a style guide.
   - Size depends on the engine: about 5k tokens in for Groq, about 10k for custom/BYO, about 16k for Gemini/DeepSeek. Output is about 2–6k tokens.
   - Total: well under 100k tokens per book.
3. **During translation:**
   - A short fixed "core" block (style + main cast + key terms) goes in the system prompt. It is identical for every request, so provider prompt caching can reuse it.
   - Each request also gets an "ALSO IN THIS PASSAGE" list, with only the other characters and terms that appear in that passage.
   - This is more accurate and uses fewer tokens than the old fixed list, which was built from the first 5,500 characters only.
- If the Book Brain request fails, the old opening-excerpt pass runs as before. Old jobs and DeepL (Lite Max) are unchanged.

### 6. "Miko" removed from the 3D Buddy UI (there are many buddies now)
- "Hide Miko" / "Show Miko" → "Hide Buddy" / "Show Buddy".
- "P2P Buddy – Miko" (Settings, You tab, admin switch) and "P2P Buddy – Miko (Beta)" → "P2P Buddy" / "P2P Buddy (Beta)".
- "Catch Miko" → "Catch Buddy".
- Related toasts and alt texts.

**Kept as "Miko" on purpose:** Miko AI, the AI chat contact, gives the free key, so "Ask Miko for Free Key" and its texts stay unchanged. Miko voice calls, the Miko call quota and the "Miko AI Companion" admin labels also stay. They are about the Miko AI contact, not the 3D buddy.

### 7. Admin "Users API": only keys that worked
Keys that only gave an error are no longer listed. Examples: a wrong key, a wrong URL, blocked by the provider, or no models. A key is shown when the provider listed models for it, or it was activated or used, and it is not in the error state. Nothing is deleted: if the same key works later, it appears.

### 8. The buddy no longer covers buttons
- On phones, the floor for walking and standing is now the top of the bottom tab bar, so she no longer stands on the Translate / Calls / Chats / You buttons. She can still sit ON the bar as before, and her legs there are not tappable, as before.
- When she rests (idle, sleeping, waving, an animation in place, or sitting on a title or box), she checks about every 0.6 s whether her body covers a button, link, input or tab. If it does, she steps aside to the nearest free spot. Examples: Pause/Stop, Unlock, or "Ask Miko for Free Key" on the Translate page.
- New random walks prefer spots without buttons.
- She is never moved right after the user drags or taps her, or while an animation the user picked is playing. Sitting on the chat box and on the tab bar is unchanged.
- The check reads only 9 points with `elementsFromPoint`, so it costs almost nothing, also on weak phones.
- Tested in a 150 s run on the Translate page (360×740). Before: she rested on buttons for up to 10 s at a time. After: only 2 s in total, while walking past.

### 9. Console errors on page load
- `GET /api/keys/public/<own id>` returned **404** for new accounts and devices (key not published yet). The sign-in check now asks with `?optional=1` and gets a normal answer. Other callers are unchanged.
- `POST /api/buddy/react` returned **503** whenever the AI was not configured or not reachable. It now answers 200 with an empty line, and the buddy then waits 10 minutes before asking again. Rate limits (429) are unchanged.
- "GPU stall due to ReadPixels" (console warning): the page never reads pixels. Checked by wrapping `readPixels`, `getImageData`, `toBlob`, `toDataURL` and `drawImage`, with 0 calls. Chrome itself logs it when WebGL runs in software mode (no GPU, or GPU blocked): the compositor copies each 3D frame back. Nothing can remove it from the page. The buddy already detects software WebGL and then draws at about 15 fps, at 1× pixel ratio, with no antialiasing.

### 10. Weak / old phones
New `isWeakDevice()` in `src/lib/perf.ts`, true for potato and weak devices (for example 3–4 GB RAM). On these devices the 3D buddy renders at 30 fps, at 1× pixel ratio, with no antialiasing. That is about half the GPU work, and on a small buddy it looks the same. Strong devices are capped at about 70 fps instead of about 100 fps, which saves battery on 120 Hz screens. The UI look is not changed.

### 11. Optional Book Brain model (admin)
Admin → Translation Engines has a new card at the top: **"Book Brain model (optional)"**.
- It picks a separate, stronger engine and model that is used **only** for Book Brain, the one-time analysis of each book (names, genders, voices, terms). Translation itself still uses the cheaper engine of the job.
- Choices: **Automatic (job engine)**, which is the default and keeps the current behaviour (the job's own engine or the user's own key runs Book Brain). Or any built-in engine that has a key, or any custom engine. For a custom engine you can type or load a model id to override its model. "How much it reads" can be Auto (large, then medium), Large, Medium or Small.
- If the chosen model fails (no key, error, bad JSON), the job engine runs Book Brain automatically, as before. Pause/Stop still work during it.
- Saved as JSON in `platform_settings` (key `book_brain_model_cfg`), synced to Cloud SQL like the engine settings. No schema change.
- Routes: `GET` / `PUT /api/khuljasimsim/translate/book-brain-model`.

### 12. Publisher-quality translation style (new `server/translationStyle.ts`)
Every translation request now gets a compact "house style" of its target language. It is a fixed part of the system prompt, so a custom admin prompt still gets it and providers can cache it.
- **Urdu:** modern Pakistani Urdu mixed with English words written in Urdu script (Urdish), like a good Urdu web novel. Urdu script only, no Latin letters. No bookish or Hindi-leaning words (طالب علم → اسٹوڈنٹ, امتحان → ایگزام, نتائج → رزلٹس ...). آپ / تم / تو rules per relationship. Gendered verbs taken from the character list, never guessed. The narrator's gender is fixed for the whole book. Honorifics always hyphen-joined in Urdu script (-سان، -کن، -چان، -سینسے، -سینپائی، -ساما), never صاحب. Fixed idioms and phrases, Urdu punctuation and quotes. The old "literary Urdu (اردو ادب)" rule is removed, and کُن is now کن.
- **English:** published light-novel quality at the level of Yen Press and Seven Seas. Natural, polished prose, but faithful: nothing cut or added. Honorifics kept (no Mr./Miss between classmates). Japanese culture kept. A distinct voice per character, natural interjections, correct speaker and pronouns, American spelling and typography.
- **German, French, Hindi, Chinese, Japanese:** the same publisher standard with their own rules (du/Sie, tu/vous, आप/तुम, punctuation and quotes).
- **Book Brain** (`server/bookBrain.ts`) gets the matching rules for the target language. It also returns the first-person **narrator's name and gender**, plus how each character addresses others and is addressed (for Urdu: آپ/تم and -کن/-سان). The per-chapter glossary update in `translate.ts` now also returns the gender of new characters.
- The duplicate `getHonorificInstructions` in `translate.ts` is removed; it now imports the shared one. Prompt tests are updated.

### 13. Bilingual books: no line on the translation
- The translated paragraph had a green 2px side border (`border-left`, or `border-right` for Urdu). In many readers it looked like a line drawn on the translation. It is removed, and spacing alone separates the two languages. Its `opacity: 0.95` is removed too, because opacity on every paragraph is slow on weak phones.
- Translated headings now go inside the original heading, after `<br/>`, the same way list items already did. Before, the book's own heading line (border-bottom) sat between the original title and the translated title.
- In P2P Books, books translated earlier get the same fix by reader CSS. It hides that border and opacity, and the heading line when a translation follows it.

## Rules for applying

- First create the 3 NEW files exactly as given. Then apply the edits in order. Each FIND block appears exactly once in its file.
- Apply ONLY these changes, exactly as written. Do not refactor, rename, reformat or "improve" anything else.
- Do NOT touch `schema.ts` or the database. No new tables or columns are needed.

## New files


### New file: `server/jobSignal.ts`

```ts
/**
 * Stop signal of the translation job that is running in the current async call chain.
 *
 * Pause / Stop must take effect right away, also while a request to an AI provider is in flight
 * (a single request can take a minute or more, plus retries). The job runner starts its work inside
 * `runWithJobSignal()`; every provider request made anywhere below it (fetch, the Gemini SDK, retry
 * waits) picks the signal up from here, so pressing Pause aborts them at once instead of waiting
 * for them to finish. Requests made outside a job (chat translation etc.) are not affected.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage<AbortSignal>();

export function runWithJobSignal<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  return store.run(signal, fn);
}

export function currentJobSignal(): AbortSignal | undefined {
  return store.getStore();
}

function abortReason(signal: AbortSignal): Error {
  const r = signal.reason;
  return r instanceof Error ? r : new Error(typeof r === 'string' && r ? r : 'JOB_PAUSED');
}

/** `signal` combined with the current job's stop signal (if any). */
export function withJobAbort(signal?: AbortSignal | null): AbortSignal | undefined {
  const job = store.getStore();
  if (!job) return signal || undefined;
  if (!signal) return job;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, job]);
  // Very old runtimes: forward the job's abort to a fresh controller.
  const ctrl = new AbortController();
  const fwd = (s: AbortSignal) => () => ctrl.abort(s.reason);
  if (signal.aborted) ctrl.abort(signal.reason);
  else if (job.aborted) ctrl.abort(job.reason);
  else {
    signal.addEventListener('abort', fwd(signal), { once: true });
    job.addEventListener('abort', fwd(job), { once: true });
  }
  return ctrl.signal;
}

/** fetch() that is also cancelled when the current job is paused or stopped. */
export const jobFetch: typeof fetch = (input, init) => {
  const signal = withJobAbort(init?.signal ?? undefined);
  return fetch(input, signal ? { ...init, signal } : init);
};

/** setTimeout-based wait that ends early (with the stop reason) when the current job stops. */
export function jobSleep(ms: number): Promise<void> {
  const job = store.getStore();
  if (!job) return new Promise((resolve) => setTimeout(resolve, ms));
  if (job.aborted) return Promise.reject(abortReason(job));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(job));
    };
    const timer = setTimeout(() => {
      job.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    job.addEventListener('abort', onAbort, { once: true });
  });
}

/** Rejects as soon as the current job stops, even if `p` (e.g. an SDK call) ignores the signal. */
export function raceJobAbort<T>(p: Promise<T>): Promise<T> {
  const job = store.getStore();
  if (!job) return p;
  if (job.aborted) {
    p.catch(() => {});
    return Promise.reject(abortReason(job));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      p.catch(() => {});
      reject(abortReason(job));
    };
    job.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        job.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        job.removeEventListener('abort', onAbort);
        reject(e);
      }
    );
  });
}
```


### New file: `server/bookBrain.ts`

```ts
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

/** Turns the model's reply into the book context, adding mention counts from the local scan. */
export function parseBookBrainResponse(raw: string, fallbackTitle: string, chapters: ChapterLike[]): BrainContext {
  const j = parseLooseJson(raw) as Record<string, unknown>;
  const chars: BrainCharacter[] = [];
  const seen = new Set<string>();
  for (const row of Array.isArray(j.chars) ? j.chars : []) {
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
      const gs = str(o.gender, 8).toLowerCase();
      g = gs.startsWith('f') ? 'f' : gs.startsWith('m') ? 'm' : 'u';
    }
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    chars.push({
      name,
      translatedName: tn || name,
      gender: g,
      aliases,
      role,
      voice,
      addressing,
      speechStyle: [g === 'f' ? 'female' : g === 'm' ? 'male' : '', voice].filter(Boolean).join('; '),
    });
    if (chars.length >= 45) break;
  }
  const glossary: BrainGlossaryEntry[] = [];
  for (const row of Array.isArray(j.terms) ? j.terms : []) {
    const r = Array.isArray(row) ? row : row && typeof row === 'object' ? [(row as Record<string, unknown>).source, (row as Record<string, unknown>).target, (row as Record<string, unknown>).note] : [];
    const source = str(r[0], 80);
    const target = str(r[1], 80);
    if (!source || !target) continue;
    glossary.push({ source, target, note: str(r[2], 60) });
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
```


### New file: `server/translationStyle.ts`

```ts
/**
 * Publisher-quality "house style" per target language.
 *
 * Every translation request gets the guide of its target language in the (fixed, cacheable) system
 * prompt, and the Book Brain analysis gets the matching naming / address rules, so the book bible and
 * the translation follow the same style.
 *
 *  - Urdu: modern Pakistani Urdu mixed with English words written in Urdu script (the owner's
 *    reference prompt "Modern Urdu + English LN prompt", condensed so it costs few tokens).
 *  - English: published light-novel quality (Yen Press / Seven Seas level): polished and natural, but
 *    faithful (nothing cut or added), honorifics kept, Japanese culture kept.
 *  - Other languages: the same publisher standard with their own conventions.
 *
 * Kept compact on purpose: the guide is part of the fixed system prompt, so providers with prompt
 * caching (OpenAI-compatible, DeepSeek, Gemini) reuse it across every request of a book.
 */
import type { SupportedLanguage } from './epub.ts';

const URDU_GUIDE = [
  'URDU HOUSE STYLE (modern Pakistani light-novel Urdu — follow strictly):',
  '- Reader: a young Pakistani who reads, texts and talks in Urdu mixed with English. Translate meaning, voice and emotion, never word for word.',
  '- Urdu script ONLY. Never leave Latin letters (names, abbreviations: OAA → او اے اے). Use English words where a young Pakistani would really say them, written in Urdu script (اسٹوڈنٹ، کلاس، ایگزام، رزلٹ، ٹیچر، پلان، ٹینشن، ایکسائیٹڈ، کانفیڈنس، ٹائم). Keep simple Urdu for basic words (دل، دوست، گھر، بات، ڈر، خوشی) and do not overuse fillers (سچویشن، پرابلم، فیلنگ، یوز) — use حالات، مسئلہ، احساس when more natural.',
  '- No bookish, old or Hindi-leaning words: طالب علم→اسٹوڈنٹ، امتحان→ایگزام، نتائج→رزلٹس، استعمال→یوز، درخواست→ایپلیکیشن، ہم جماعت→کلاس فیلو، کمرۂ جماعت→کلاس روم، حکمت عملی→اسٹریٹجی، صلاحیت→ایبلٹی، اعتماد→کانفیڈنس، تعلقات→ریلیشن شپس، معلومات→انفارمیشن، کتب خانہ→لائبریری، ہوائی اڈہ→ایئرپورٹ، دریافت کیا/استفسار کیا→پوچھا، گویا ہوئی→بولی، غالباً→شاید، چنانچہ→تو، بہرکیف→خیر، باب→چیپٹر، دھیرے دھیرے→آہستہ آہستہ، بھلے ہی→چاہے.',
  '- Narration: smooth, natural, slightly casual, like a good Urdu web novel. انسان (not بندہ); an adult/stranger is آدمی. First-person inner monologue stays dry and thoughtful, short punchy sentences where the original has them. Keep jokes, sarcasm and wordplay alive (equivalent Urdu/English pun if needed).',
  '- Dialogue sounds like real people: teen girls lively (ہاں نا، یار، سچ میں؟، پکا؟), cool/quiet characters short and flat, teachers clear and modern ("اب میں تمہارے رزلٹس اناؤنس کروں گی۔", not "نتائج کا اعلان").',
  '- ADDRESS: students → teacher, senpai, principal, parent, stranger, any adult: آپ with respectful verbs (آپ نے کہا تھا، کیجیے/کریں). Teachers → students: تم. Friends, classmates, girlfriend of the same age: تم. Parents/elders → a child: تم. تو only for clearly insulting/rude speech. Never switch address form inside one speech. Narrator generic "you" = تم for the whole book.',
  '- GENDER (never guess from the Urdu word; use the CHARACTERS list + she/he/her/his in the source): a female speaker\'s own verbs are feminine (میں جا رہی ہوں، کر دوں گی), a male\'s masculine (جا رہا ہوں، کر دوں گا); verbs about a female subject are feminine (وہ آئی، وہ ہنس پڑی). The first-person narrator keeps his/her gender through the whole book; inside quotes use the speaker\'s gender. Loan nouns ریلیشن شپس، رزلٹس، پلانز are masculine; فیملی، کلاس، فوٹو، انٹری feminine; امکان، مسئلہ masculine.',
  '- NAMES & HONORIFICS: names in Urdu script, same order as the source, exactly as in the CHARACTERS/GLOSSARY list every time (unknown Japanese name: write its sound, ou/uu = و: Ryuuen → ریوئن). Honorifics ALWAYS joined with a hyphen in Urdu script: -سان، -کن، -چان، -سینسے، -سینپائی، -ساما (never سینسی/کون, never English letters). Never use صاحب; Mr./Ms. X = مسٹر X / مس X. Family: Mom امی، Mommy مما، Dad ابو.',
  '- Idioms by meaning ("on pins and needles" = سب کی سانسیں اٹکی ہوئی تھیں; "I was sure" = مجھے یقین تھا; "I couldn\'t tell" = مجھے اندازہ نہیں ہو رہا تھا; "unlikely" = نہیں لگتا تھا; "ridiculous" = فضول; "Well," = خیر،; "Good-bye" = خدا حافظ). Same English term → the same Urdu word through the whole book.',
  '- Write adverbs fully (صاف طور پر، سچ میں، بالکل). Correct spelling (ذہن، ایئر، اسکول، اسٹوڈنٹ) and number words (53 = تریپن). Urdu punctuation ۔ ، ؟ ; dialogue in "double quotes", nested quotes ‘single’; do not add quotes the source does not have; scene-break symbols (* ◆ ◇ ※) copied as is.',
].join('\n');

const ENGLISH_GUIDE = [
  'ENGLISH HOUSE STYLE (published light-novel quality, the level of Yen Press / Seven Seas releases):',
  '- Polished, natural English that reads as if written in English: varied sentence rhythm, vivid verbs, no stiff translationese ("It is as expected", "I see" every line, "That\'s right" as a filler).',
  '- Faithful: polish the wording, never the content. Nothing is cut, condensed, summarised or added; every beat, joke and emotional line stays.',
  '- Keep honorifics hyphenated on names (-san, -kun, -chan, -senpai, -sensei, -sama); never turn them into Mr./Miss between classmates. Keep name order as in the glossary. Keep Japanese culture (bento, yukata, cultural festival, senpai) — no Americanisation, no dated memes or modern slang.',
  '- Dialogue: contractions, natural spoken rhythm, a distinct voice per character (blunt, shy, haughty, playful). Interjections and sound effects become natural English ("Huh?", "Ugh", a descriptive verb) instead of romaji like "Ehh?" or "Uuu".',
  '- Speaker attribution and pronouns must be exactly right (never swap who speaks or he/she). Narration keeps one tense and POV.',
  '- American spelling. "Double quotes", em dashes (—) for interruptions, a single ellipsis (…), italics only where the source has emphasis tags.',
].join('\n');

const GERMAN_GUIDE = [
  'GERMAN HOUSE STYLE (published light-novel quality, like professional German LN publishers):',
  '- Natural, flowing German prose, never word for word; Präteritum for past narration; du/Sie chosen per relationship and kept consistent.',
  '- Faithful: nothing cut, condensed or added. Honorifics hyphenated on names (-san, -kun, -chan, -senpai, -sensei). Keep Japanese culture.',
  '- Dialogue sounds spoken and age-appropriate; interjections in natural German ("Hä?", "Ach was"). Correct grammatical gender and agreement.',
  '- „Anführungszeichen“ (closing mark “), Gedankenstrich (–) for interruptions, a single ellipsis (…).',
].join('\n');

const FRENCH_GUIDE = [
  'FRENCH HOUSE STYLE (published light-novel quality, like professional French LN publishers):',
  '- Natural, elegant French prose, never word for word; passé simple for past narration, natural spoken French in dialogue; tu/vous per relationship, kept consistent.',
  '- Faithful: nothing cut, condensed or added. Honorifics hyphenated on names (-san, -kun, -chan, -senpai, -sensei). Keep Japanese culture.',
  '- Correct gender agreement for every character. « Guillemets » with a non-breaking space inside, and a space before ! ? : ; — tiret for dialogue changes where natural.',
].join('\n');

const HINDI_GUIDE = [
  'HINDI HOUSE STYLE (published light-novel quality, modern everyday Hindi):',
  '- Natural spoken Hindustani in Devanagari, never Sanskrit-heavy or bookish. English words a young Indian reader would really say are written in Devanagari (स्टूडेंट, क्लास, एग्ज़ाम, टीचर, प्लान).',
  '- आप for teachers, seniors, elders and strangers; तुम between friends/classmates and from elders to children; never switch inside one speech.',
  '- Correct gendered verbs from the CHARACTERS list (female: जा रही हूँ, male: जा रहा हूँ). Honorifics hyphenated in Devanagari (-सान, -कुन, -चान, -सेनपाई, -सेंसेई). Faithful: nothing cut or added.',
].join('\n');

const CHINESE_GUIDE = [
  'CHINESE HOUSE STYLE (published light-novel quality, Simplified Chinese):',
  '- Fluent, natural 简体中文 light-novel prose, never word for word; lively spoken dialogue with a distinct voice per character.',
  '- Faithful: nothing cut, condensed or added. Names exactly as in the glossary; honorifics as in the glossary rules.',
  '- Chinese punctuation (，。？！“”……——).',
].join('\n');

const JAPANESE_GUIDE = [
  'JAPANESE HOUSE STYLE (published light-novel quality):',
  '- Natural modern Japanese light-novel prose (ライトノベル文体), never translationese; 「」 for dialogue, 『』 nested.',
  '- Keigo level per relationship, consistent per character; first-person pronouns (僕/俺/私/あたし) fixed per character. Faithful: nothing cut or added.',
].join('\n');

/** Full house style for the translation system prompt (fixed per book, so it is prompt-cached). */
export function getTargetStyleGuide(targetLanguage: SupportedLanguage | string): string {
  switch (targetLanguage) {
    case 'Urdu':
      return URDU_GUIDE;
    case 'English':
      return ENGLISH_GUIDE;
    case 'German':
      return GERMAN_GUIDE;
    case 'French':
      return FRENCH_GUIDE;
    case 'Hindi':
      return HINDI_GUIDE;
    case 'Chinese':
      return CHINESE_GUIDE;
    case 'Japanese':
      return JAPANESE_GUIDE;
    default:
      return `${targetLanguage} HOUSE STYLE: published light-novel quality — natural, polished, faithful (nothing cut or added), honorifics kept on names, correct gender agreement.`;
  }
}

/** Short naming / address rules for the Book Brain analysis, so the bible follows the house style. */
export function getBookBrainTargetRules(targetLanguage: SupportedLanguage | string): string {
  switch (targetLanguage) {
    case 'Urdu':
      return [
        'URDU RULES FOR THE BIBLE (modern Pakistani Urdu + English words in Urdu script, like a good Urdu web novel):',
        '- Names in Urdu script only, same order as the source; Japanese sounds: ou/uu = و (Ryuuen → ریوئن), no Latin letters, honorific NOT part of the name.',
        '- Honorifics policy: kept, hyphen-joined in Urdu script (-سان، -کن، -چان، -سینسے، -سینپائی، -ساما).',
        '- For every character give the address form: آپ (to teachers, seniors, elders, strangers) or تم (friends, classmates, girlfriend, elders to children); تو only for insulting speech.',
        '- Voice: say feminine or masculine verb forms explicitly (e.g. "fem verbs: رہی ہوں، کر دوں گی"); teen girls lively (یار، سچ میں؟), cool characters short and flat.',
        '- Narration: state the first-person narrator\'s gender so his/her verbs stay fixed for the whole book.',
        '- Terms: modern words, English words in Urdu script where young Pakistanis use them (اسٹوڈنٹ کونسل، کلاس روم، ایگزام); never bookish (طالب علم، امتحان، نتائج).',
      ].join('\n');
    case 'English':
      return [
        'ENGLISH RULES FOR THE BIBLE (Yen Press / Seven Seas quality):',
        '- Names romanised consistently (Hepburn, long vowels as in official usage, e.g. Ayanokouji or Ayanokoji — pick one), honorifics kept as -san/-kun/-chan/-senpai/-sensei.',
        '- Voice per character in natural English (contractions, register, verbal tics), no Mr./Miss between classmates.',
        '- Terms: keep Japanese culture words (bento, yukata); translate skills/titles into natural English.',
      ].join('\n');
    case 'Hindi':
      return 'HINDI RULES FOR THE BIBLE: names in Devanagari; honorifics hyphenated (-सान, -कुन, -चान); give आप/तुम per relationship and feminine/masculine verb forms per character; modern everyday Hindi, English words in Devanagari where natural.';
    case 'German':
      return 'GERMAN RULES FOR THE BIBLE: give du/Sie per relationship for each character; honorifics kept (-san, -kun, -chan); natural German voice per character.';
    case 'French':
      return 'FRENCH RULES FOR THE BIBLE: give tu/vous per relationship for each character and gender agreement; honorifics kept (-san, -kun, -chan); natural French voice per character.';
    default:
      return `${targetLanguage} RULES FOR THE BIBLE: consistent names in ${targetLanguage} script, honorifics policy, register/pronouns per relationship, gendered forms per character.`;
  }
}
```


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `server/cloudSync.ts`

**Edit 1** — in `server/cloudSync.ts` replace this block:

```ts
        encryptedKeyBackup: r.encrypted_key_backup ? String(r.encrypted_key_backup) : null,
        keyBackupSalt: r.key_backup_salt ? String(r.key_backup_salt) : null,
        keyBackupIv: r.key_backup_iv ? String(r.key_backup_iv) : null,
        chatLockPinHash: r.chat_lock_pin_hash ? String(r.chat_lock_pin_hash) : null,
        vaultKeyBundle: r.vault_key_bundle ? String(r.vault_key_bundle) : null,
        updatedAt: String(r.updated_at),
      },
    });
}

export async function persistPublicKeyToCloud(userId: string): Promise<void> {
  if (!pgDb) return;
  const r = db.prepare('SELECT * FROM encryption_public_keys WHERE user_id = ?').get(userId) as
```

with:

```ts
        encryptedKeyBackup: r.encrypted_key_backup ? String(r.encrypted_key_backup) : null,
        keyBackupSalt: r.key_backup_salt ? String(r.key_backup_salt) : null,
        keyBackupIv: r.key_backup_iv ? String(r.key_backup_iv) : null,
        // chatLockPinHash is NOT written here. A server instance with an old local copy (after a
        // restart, or the backfill job) used to upload its old PIN hash or null over the newest one,
        // so after some days the correct PIN was reported as wrong. Only the PIN route writes it
        // now (persistChatLockPinToCloud).
        vaultKeyBundle: r.vault_key_bundle ? String(r.vault_key_bundle) : null,
        updatedAt: String(r.updated_at),
      },
    });
}

/** Saves the Chat Lock PIN hash to Cloud SQL. Only the PIN routes call this. */
export async function persistChatLockPinToCloud(userId: string, pinHash: string): Promise<void> {
  if (!pgDb) return;
  const updated = await pgDb
    .update(userSettings)
    .set({ chatLockPinHash: pinHash })
    .where(eq(userSettings.userId, userId))
    .returning({ userId: userSettings.userId });
  if (updated.length === 0) {
    await persistUserSettingsToCloud(userId);
    await pgDb.update(userSettings).set({ chatLockPinHash: pinHash }).where(eq(userSettings.userId, userId));
  }
}

/** Gets the Chat Lock PIN hash from Cloud SQL (null if there is none or Cloud SQL is off). */
export async function fetchCloudChatLockPinHash(userId: string): Promise<string | null> {
  if (!pgDb) return null;
  try {
    const rows = await pgDb
      .select({ h: userSettings.chatLockPinHash })
      .from(userSettings)
      .where(eq(userSettings.userId, userId))
      .limit(1);
    return rows[0]?.h ? String(rows[0].h) : null;
  } catch {
    return null;
  }
}

export async function persistPublicKeyToCloud(userId: string): Promise<void> {
  if (!pgDb) return;
  const r = db.prepare('SELECT * FROM encryption_public_keys WHERE user_id = ?').get(userId) as
```

**Edit 2** — in `server/cloudSync.ts` replace this block:

```ts
  }
}

export async function deletePlatformSettingFromCloud(key: string): Promise<void> {
  if (!pgDb || !key) return;
  await pgDb.delete(platformSettings).where(eq(platformSettings.key, key));
```

with:

```ts
  }
}

/**
 * Pause/Stop signal shared by all server instances. If Pause is pressed on an instance that is not
 * running the job, the instance that IS running it reads this key (every few seconds) and stops.
 * It lives only in Cloud SQL platform_settings (no new table). Each signal carries its time, and a
 * run only obeys signals newer than its own start, so an old copy can never stop a new run.
 */
const JOB_STOP_KEY_PREFIX = 'job_stop_signal:';
export async function setCloudJobStopSignal(jobId: string, kind: 'pause' | 'cancel'): Promise<void> {
  if (!pgDb) return;
  const now = new Date().toISOString();
  const value = JSON.stringify({ kind, at: Date.now() });
  await pgDb
    .insert(platformSettings)
    .values({ key: JOB_STOP_KEY_PREFIX + jobId, value, updatedAt: now })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value, updatedAt: now } });
}
export async function readCloudJobStopSignal(
  jobId: string
): Promise<{ kind: 'pause' | 'cancel'; at: number } | null> {
  if (!pgDb) return null;
  try {
    const rows = await pgDb
      .select({ value: platformSettings.value })
      .from(platformSettings)
      .where(eq(platformSettings.key, JOB_STOP_KEY_PREFIX + jobId))
      .limit(1);
    if (!rows[0]) return null;
    const v = JSON.parse(rows[0].value) as { kind?: string; at?: number };
    if ((v.kind === 'pause' || v.kind === 'cancel') && typeof v.at === 'number') return { kind: v.kind, at: v.at };
  } catch {
    // ignore
  }
  return null;
}
export async function clearCloudJobStopSignal(jobId: string): Promise<void> {
  if (!pgDb) return;
  await pgDb.delete(platformSettings).where(eq(platformSettings.key, JOB_STOP_KEY_PREFIX + jobId)).catch(() => {});
}

export async function deletePlatformSettingFromCloud(key: string): Promise<void> {
  if (!pgDb || !key) return;
  await pgDb.delete(platformSettings).where(eq(platformSettings.key, key));
```


### File: `server/customEngineClient.ts`

**Edit 3** — in `server/customEngineClient.ts` replace this block:

```ts
import {
  type CustomEngine,
  type CustomEngineKey,
  decryptApiKey,
  maskApiKey,
  scrubSecretsFromString,
  recordCustomEngineUsage,
  updateCustomEngineKey,
  clearCustomEngineKeyCooldowns,
  getCustomEngine,
} from './customEngines.ts';
import { cleanProviderErrorText, looksLikeEdgeBlock } from './ownKeyRelay.ts';
import { egressFetch, hostOfUrl, isEgressRelayConfigured, isHostEdgeBlocked, markHostEdgeBlocked } from './egressRelay.ts';

export class CustomEngineFatalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CustomEngineFatalError';
  }
}

// --------------------------------------------------------------------------
// Transport hook: lets a virtual engine (a user's own API key) send its HTTPS requests through
// the user's own device when the provider blocks cloud servers (see ownKeyRelay.ts).
```

with:

```ts
import {
  type CustomEngine,
  type CustomEngineKey,
  decryptApiKey,
  maskApiKey,
  scrubSecretsFromString,
  recordCustomEngineUsage,
  updateCustomEngineKey,
  clearCustomEngineKeyCooldowns,
  getCustomEngine,
} from './customEngines.ts';
import { cleanProviderErrorText, looksLikeEdgeBlock } from './ownKeyRelay.ts';
import { jobSleep, withJobAbort } from './jobSignal.ts';
import { egressFetch, hostOfUrl, isEgressRelayConfigured, isHostEdgeBlocked, markHostEdgeBlocked } from './egressRelay.ts';

export class CustomEngineFatalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CustomEngineFatalError';
  }
}

// --------------------------------------------------------------------------
// Transport hook: lets a virtual engine (a user's own API key) send its HTTPS requests through
// the user's own device when the provider blocks cloud servers (see ownKeyRelay.ts).
```

**Edit 4** — in `server/customEngineClient.ts` replace this block:

```ts
  const prefix = `${engineId}:`;
  for (const k of Array.from(blockedModelsCache.keys())) {
    if (k.startsWith(prefix)) blockedModelsCache.delete(k);
  }
  for (const k of Array.from(unsupportedParamsCache.keys())) {
    if (k.startsWith(prefix)) unsupportedParamsCache.delete(k);
  }
  adaptiveConcurrencyCache.delete(engineId);
  rpmTimestamps.delete(engineId);
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function stripThinkingTags(text: string): string {
  let cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
  // Also strip unclosed opening tag if stream ended inside thinking
  cleaned = cleaned.replace(/<think>[\s\S]*$/gi, '');
  return cleaned.trim();
}

/**
 * Checks and respects the engine's requestsPerMinute limit.
 */
```

with:

```ts
  const prefix = `${engineId}:`;
  for (const k of Array.from(blockedModelsCache.keys())) {
    if (k.startsWith(prefix)) blockedModelsCache.delete(k);
  }
  for (const k of Array.from(unsupportedParamsCache.keys())) {
    if (k.startsWith(prefix)) unsupportedParamsCache.delete(k);
  }
  adaptiveConcurrencyCache.delete(engineId);
  rpmTimestamps.delete(engineId);
}

function sleepMs(ms: number): Promise<void> {
  // Ends at once when the translation job that made this request is paused or stopped.
  return jobSleep(ms);
}

export function stripThinkingTags(text: string): string {
  let cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
  // Also strip unclosed opening tag if stream ended inside thinking
  cleaned = cleaned.replace(/<think>[\s\S]*$/gi, '');
  return cleaned.trim();
}

/**
 * Checks and respects the engine's requestsPerMinute limit.
 */
```

**Edit 5** — in `server/customEngineClient.ts` replace this block:

```ts
    body.response_format = { type: 'json_object' };
  }

  const connectAbort = new AbortController();
  const connectTimeout = setTimeout(() => connectAbort.abort(), engine.connectTimeoutMs || 30_000);

  let resp: Response;
  try {
    resp = await (params.doFetch || directTransport.fetch)(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: connectAbort.signal,
    });
  } finally {
    clearTimeout(connectTimeout);
  }

  if (!resp.ok) {
    const errorBody = await resp.text().catch(() => '');
    const errObj = { status: resp.status, message: errorBody };

    // Auto-retry once without rejected parameter if HTTP 400
    if (resp.status === 400) {
      if (body.temperature !== undefined && /temperature/i.test(errorBody)) {
```

with:

```ts
    body.response_format = { type: 'json_object' };
  }

  const connectAbort = new AbortController();
  const connectTimeout = setTimeout(() => connectAbort.abort(), engine.connectTimeoutMs || 30_000);

  let resp: Response;
  try {
    resp = await (params.doFetch || directTransport.fetch)(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: withJobAbort(connectAbort.signal),
    });
  } finally {
    clearTimeout(connectTimeout);
  }

  if (!resp.ok) {
    const errorBody = await resp.text().catch(() => '');
    const errObj = { status: resp.status, message: errorBody };

    // Auto-retry once without rejected parameter if HTTP 400
    if (resp.status === 400) {
      if (body.temperature !== undefined && /temperature/i.test(errorBody)) {
```

**Edit 6** — in `server/customEngineClient.ts` replace this block:

```ts
    body.temperature = engine.temperature;
  }

  const connectAbort = new AbortController();
  const connectTimeout = setTimeout(() => connectAbort.abort(), engine.connectTimeoutMs || 30_000);

  let resp: Response;
  try {
    resp = await (params.doFetch || directTransport.fetch)(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: connectAbort.signal,
    });
  } finally {
    clearTimeout(connectTimeout);
  }

  if (!resp.ok) {
    const errorBody = await resp.text().catch(() => '');
    throw { status: resp.status, message: errorBody };
  }

  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/event-stream') && resp.body) {
```

with:

```ts
    body.temperature = engine.temperature;
  }

  const connectAbort = new AbortController();
  const connectTimeout = setTimeout(() => connectAbort.abort(), engine.connectTimeoutMs || 30_000);

  let resp: Response;
  try {
    resp = await (params.doFetch || directTransport.fetch)(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: withJobAbort(connectAbort.signal),
    });
  } finally {
    clearTimeout(connectTimeout);
  }

  if (!resp.ok) {
    const errorBody = await resp.text().catch(() => '');
    throw { status: resp.status, message: errorBody };
  }

  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/event-stream') && resp.body) {
```

**Edit 7** — in `server/customEngineClient.ts` replace this block:

```ts
    ...engine.extraBody,
  };

  const connectAbort = new AbortController();
  const connectTimeout = setTimeout(() => connectAbort.abort(), engine.connectTimeoutMs || 30_000);

  let resp: Response;
  try {
    resp = await (params.doFetch || directTransport.fetch)(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: connectAbort.signal,
    });
  } finally {
    clearTimeout(connectTimeout);
  }

  if (!resp.ok) {
    const errorBody = await resp.text().catch(() => '');
    throw { status: resp.status, message: errorBody };
  }

  if (engine.stream && resp.body) {
    const reader = resp.body.getReader();
```

with:

```ts
    ...engine.extraBody,
  };

  const connectAbort = new AbortController();
  const connectTimeout = setTimeout(() => connectAbort.abort(), engine.connectTimeoutMs || 30_000);

  let resp: Response;
  try {
    resp = await (params.doFetch || directTransport.fetch)(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: withJobAbort(connectAbort.signal),
    });
  } finally {
    clearTimeout(connectTimeout);
  }

  if (!resp.ok) {
    const errorBody = await resp.text().catch(() => '');
    throw { status: resp.status, message: errorBody };
  }

  if (engine.stream && resp.body) {
    const reader = resp.body.getReader();
```


### File: `server/routes.ts`

**Edit 8** — in `server/routes.ts` replace this block:

```ts
  persistReactionToCloud,
  persistReportToCloud,
  persistUserSettingsToCloud,
  removeAttachmentFromCloud,
  removeDeviceFromCloud,
  restoreAvatarFromCloud,
```

with:

```ts
  persistReactionToCloud,
  persistReportToCloud,
  persistUserSettingsToCloud,
  persistChatLockPinToCloud,
  fetchCloudChatLockPinHash,
  removeAttachmentFromCloud,
  removeDeviceFromCloud,
  restoreAvatarFromCloud,
```

**Edit 9** — in `server/routes.ts` replace this block:

```ts
      | undefined;

    if (!row) {
      res.status(404).json({ error: 'Public key not published yet for this user.' });
      return;
    }
```

with:

```ts
      | undefined;

    if (!row) {
      // ?optional=1 (own-key check at sign-in): "no key yet" is a normal answer, not an error,
      // so it does not show up as a red 404 in the browser console on every new device/account.
      if (req.query.optional === '1') {
        res.json({ userId: req.params.userId, publicKeyJwk: null, fingerprint: null, notPublished: true });
        return;
      }
      res.status(404).json({ error: 'Public key not published yet for this user.' });
      return;
    }
```

**Edit 10** — in `server/routes.ts` replace this block:

```ts
  // ============================================================================
  // CHAT LOCK PIN MANAGEMENT (SCRYPT HASHED PER USER)
  // ============================================================================
  router.get('/chat-lock/status', requireAuth, (req: AuthedRequest, res) => {
    const row = db
      .prepare('SELECT chat_lock_pin_hash FROM user_settings WHERE user_id = ?')
      .get(req.userId!) as { chat_lock_pin_hash?: string | null } | undefined;
    res.json({ hasPin: Boolean(row?.chat_lock_pin_hash) });
  });

  router.put('/chat-lock/pin', requireAuth, rateLimit('chat_lock_pin', 20, 10 * 60 * 1000), async (req: AuthedRequest, res) => {
    const { pin, currentPin } = req.body as { pin?: unknown; currentPin?: unknown };
    if (typeof pin !== 'string' || !/^\d{4,12}$/.test(pin.trim())) {
      res.status(400).json({ error: 'Chat lock PIN must be 4 to 12 numeric digits.' });
      return;
    }

    const row = db
      .prepare('SELECT chat_lock_pin_hash FROM user_settings WHERE user_id = ?')
      .get(req.userId!) as { chat_lock_pin_hash?: string | null } | undefined;

    if (row?.chat_lock_pin_hash) {
      if (typeof currentPin !== 'string' || !(await verifyPassword(currentPin.trim(), row.chat_lock_pin_hash))) {
        res.status(403).json({ error: 'Current Chat Lock PIN is incorrect.' });
        return;
      }
    }

    const hashed = await hashPassword(pin.trim());
    db.prepare('UPDATE user_settings SET chat_lock_pin_hash = ?, updated_at = ? WHERE user_id = ?').run(
      hashed,
      new Date().toISOString(),
      req.userId!
    );
    void persistUserSettingsToCloud(req.userId!).catch(() => {});
    res.json({ ok: true, hasPin: true });
  });

  router.post('/chat-lock/verify', requireAuth, rateLimit('chat_lock_verify', 30, 10 * 60 * 1000), async (req: AuthedRequest, res) => {
    const { pin } = req.body as { pin?: unknown };
    if (typeof pin !== 'string' || !/^\d{4,12}$/.test(pin.trim())) {
      res.status(400).json({ error: 'Enter a valid numeric PIN.' });
      return;
    }
    const row = db
      .prepare('SELECT chat_lock_pin_hash FROM user_settings WHERE user_id = ?')
      .get(req.userId!) as { chat_lock_pin_hash?: string | null } | undefined;

    if (!row?.chat_lock_pin_hash) {
      res.status(400).json({ error: 'No Chat Lock PIN configured yet.' });
      return;
    }
    if (!(await verifyPassword(pin.trim(), row.chat_lock_pin_hash))) {
      res.status(403).json({ error: 'Incorrect Chat Lock PIN.' });
      return;
    }
    res.json({ verified: true });
```

with:

```ts
  // ============================================================================
  // CHAT LOCK PIN MANAGEMENT (SCRYPT HASHED PER USER)
  // ============================================================================
  // Turns a typed PIN into plain ASCII digits (Urdu/Arabic/Persian digits and spaces are allowed).
  const normalizeChatLockPin = (raw: unknown): string | null => {
    if (typeof raw !== 'string') return null;
    const ascii = raw
      .normalize('NFKC')
      .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
      .replace(/[\s\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '');
    return /^\d{4,12}$/.test(ascii) ? ascii : null;
  };

  // Checks a PIN against the local hash and the Cloud SQL hash. If only the cloud hash matches,
  // the local copy is repaired. If only the local hash matches, it is saved to the cloud again.
  const checkChatLockPin = async (userId: string, pin: string): Promise<'ok' | 'wrong' | 'none'> => {
    const row = db
      .prepare('SELECT chat_lock_pin_hash FROM user_settings WHERE user_id = ?')
      .get(userId) as { chat_lock_pin_hash?: string | null } | undefined;
    const localHash = row?.chat_lock_pin_hash || null;
    if (localHash && (await verifyPassword(pin, localHash))) return 'ok';
    const cloudHash = await fetchCloudChatLockPinHash(userId);
    if (cloudHash && cloudHash !== localHash && (await verifyPassword(pin, cloudHash))) {
      db.prepare('UPDATE user_settings SET chat_lock_pin_hash = ? WHERE user_id = ?').run(cloudHash, userId);
      return 'ok';
    }
    if (!localHash && !cloudHash) return 'none';
    return 'wrong';
  };

  router.get('/chat-lock/status', requireAuth, async (req: AuthedRequest, res) => {
    const row = db
      .prepare('SELECT chat_lock_pin_hash FROM user_settings WHERE user_id = ?')
      .get(req.userId!) as { chat_lock_pin_hash?: string | null } | undefined;
    let hasPin = Boolean(row?.chat_lock_pin_hash);
    if (!hasPin) {
      const cloudHash = await fetchCloudChatLockPinHash(req.userId!);
      if (cloudHash) {
        db.prepare('UPDATE user_settings SET chat_lock_pin_hash = ? WHERE user_id = ?').run(cloudHash, req.userId!);
        hasPin = true;
      }
    }
    res.json({ hasPin });
  });

  router.put('/chat-lock/pin', requireAuth, rateLimit('chat_lock_pin', 20, 10 * 60 * 1000), async (req: AuthedRequest, res) => {
    const { pin: rawPin, currentPin: rawCurrent } = req.body as { pin?: unknown; currentPin?: unknown };
    const pin = normalizeChatLockPin(rawPin);
    if (!pin) {
      res.status(400).json({ error: 'Chat lock PIN must be 4 to 12 numeric digits.' });
      return;
    }

    const currentPin = normalizeChatLockPin(rawCurrent);
    const state = await checkChatLockPin(req.userId!, currentPin || '0000-none');
    if (state === 'wrong') {
      res.status(currentPin ? 403 : 409).json({
        error: currentPin ? 'Current Chat Lock PIN is incorrect.' : 'A Chat Lock PIN already exists. Enter it to continue.',
        code: currentPin ? 'PIN_WRONG' : 'PIN_EXISTS',
      });
      return;
    }

    const hashed = await hashPassword(pin);
    db.prepare('UPDATE user_settings SET chat_lock_pin_hash = ?, updated_at = ? WHERE user_id = ?').run(
      hashed,
      new Date().toISOString(),
      req.userId!
    );
    try {
      await persistChatLockPinToCloud(req.userId!, hashed);
    } catch (err) {
      console.warn('[chat-lock] cloud save failed:', err instanceof Error ? err.message : err);
    }
    res.json({ ok: true, hasPin: true });
  });

  router.post('/chat-lock/verify', requireAuth, rateLimit('chat_lock_verify', 30, 10 * 60 * 1000), async (req: AuthedRequest, res) => {
    const pin = normalizeChatLockPin((req.body as { pin?: unknown }).pin);
    if (!pin) {
      res.status(400).json({ error: 'Enter a valid numeric PIN.' });
      return;
    }
    const state = await checkChatLockPin(req.userId!, pin);
    if (state === 'none') {
      res.status(400).json({ error: 'No Chat Lock PIN configured yet.', code: 'PIN_REQUIRED' });
      return;
    }
    if (state === 'wrong') {
      res.status(403).json({ error: 'Incorrect Chat Lock PIN.', code: 'PIN_WRONG' });
      return;
    }
    res.json({ verified: true });
```

**Edit 11** — in `server/routes.ts` replace this block:

```ts
    }

    if (typeof body.isLocked === 'boolean') {
      const settingsRow = db
        .prepare('SELECT chat_lock_pin_hash FROM user_settings WHERE user_id = ?')
        .get(req.userId!) as { chat_lock_pin_hash?: string | null } | undefined;

      if (!settingsRow?.chat_lock_pin_hash) {
        res.status(400).json({ error: 'Set a Chat Lock PIN before locking or unlocking a chat.', code: 'PIN_REQUIRED' });
        return;
      }
      if (typeof body.pin !== 'string' || !(await verifyPassword(body.pin.trim(), settingsRow.chat_lock_pin_hash))) {
        res.status(403).json({ error: 'Valid Chat Lock PIN is required.' });
        return;
      }
```

with:

```ts
    }

    if (typeof body.isLocked === 'boolean') {
      const lockPin = normalizeChatLockPin(body.pin);
      const state = await checkChatLockPin(req.userId!, lockPin || '0000-none');
      if (state === 'none') {
        res.status(400).json({ error: 'Set a Chat Lock PIN before locking or unlocking a chat.', code: 'PIN_REQUIRED' });
        return;
      }
      if (!lockPin || state !== 'ok') {
        res.status(403).json({ error: 'Valid Chat Lock PIN is required.' });
        return;
      }
```

**Edit 12** — in `server/routes.ts` replace this block:

```ts
          }
        }

        const msgId = crypto.randomUUID();
        const now = new Date().toISOString();
        const expiresAt = getConversationExpiresAt(convId, now);
        const deliveredAt = isSelfChat || (peer && isUserOnline(peer.user_id)) ? now : null;
```

with:

```ts
          }
        }

        // The message id comes from the client's message id, so a retry of the same send that
        // lands on another server instance makes the SAME row (Cloud SQL upserts by id) instead
        // of a second copy of the message.
        const msgId = cleanClientId
          ? (() => {
              const h = crypto
                .createHash('sha256')
                .update(`msg:${convId}:${req.userId!}:${cleanClientId}`)
                .digest('hex');
              return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
            })()
          : crypto.randomUUID();
        const now = new Date().toISOString();
        const expiresAt = getConversationExpiresAt(convId, now);
        const deliveredAt = isSelfChat || (peer && isUserOnline(peer.user_id)) ? now : null;
```

**Edit 13** — in `server/routes.ts` replace this block:

```ts
        const recoveryCiphertext = safeRecoveryPlain ? encryptServerEnvelope(safeRecoveryPlain) : null;

        db.prepare(
          `INSERT INTO messages (
            id, conversation_id, sender_id, ciphertext, iv, sender_public_key,
            message_type, reply_to_id, delivered_at, read_at, expires_at, recovery_ciphertext, created_at, client_message_id
          ) VALUES (?, ?, ?, ?, ?, ?, 'text', ?, ?, ?, ?, ?, ?, ?)`
```

with:

```ts
        const recoveryCiphertext = safeRecoveryPlain ? encryptServerEnvelope(safeRecoveryPlain) : null;

        db.prepare(
          `INSERT OR IGNORE INTO messages (
            id, conversation_id, sender_id, ciphertext, iv, sender_public_key,
            message_type, reply_to_id, delivered_at, read_at, expires_at, recovery_ciphertext, created_at, client_message_id
          ) VALUES (?, ?, ?, ?, ?, ?, 'text', ?, ?, ?, ?, ?, ?, ?)`
```

**Edit 14** — in `server/routes.ts` replace this block:

```ts
            res.setHeader('Retry-After', String(err.retryAfterSeconds));
          }
          console.warn(`[buddy/react] HTTP ${err.status}: ${err.message}`);
          res.status(err.status).json({
            error: err.message,
            retryAfterSeconds: err.retryAfterSeconds,
```

with:

```ts
            res.setHeader('Retry-After', String(err.retryAfterSeconds));
          }
          console.warn(`[buddy/react] HTTP ${err.status}: ${err.message}`);
          if (err.status === 503) {
            // AI not configured / temporarily down: the buddy simply stays quiet (no console error,
            // the client waits 10 minutes before asking again).
            res.json({ line: '', emotion: 'love', unavailable: true });
            return;
          }
          res.status(err.status).json({
            error: err.message,
            retryAfterSeconds: err.retryAfterSeconds,
```

**Edit 15** — in `server/routes.ts` replace this block:

```ts
          return;
        }
        console.warn('[buddy/react] unavailable:', err instanceof Error ? err.message : err);
        res.status(503).json({
          error: 'Unable to reach Miko right now.',
        });
      }
    }
  );
```

with:

```ts
          return;
        }
        console.warn('[buddy/react] unavailable:', err instanceof Error ? err.message : err);
        res.json({ line: '', emotion: 'love', unavailable: true });
      }
    }
  );
```


### File: `server/translate.ts`

**Edit 16** — in `server/translate.ts` replace this block:

```ts
import multer from 'multer';
import { GoogleGenAI } from '@google/genai';
import { DATA_DIR, db } from './db.ts';
import {
  appendSetCookie,
  hashSecretSha256,
```

with:

```ts
import multer from 'multer';
import { GoogleGenAI } from '@google/genai';
import { DATA_DIR, db } from './db.ts';
import { jobFetch, jobSleep, raceJobAbort, runWithJobSignal, currentJobSignal } from './jobSignal.ts';
import {
  appendSetCookie,
  hashSecretSha256,
```

**Edit 17** — in `server/translate.ts` replace this block:

```ts
  removeTranslateCodeFromCloudBg,
  removeTranslateJobFromCloud,
  syncTranslateDataFromCloud,
} from './cloudSync.ts';
import {
  buildSampleJapaneseNovelEpub,
  exportTranslatedEpub,
```

with:

```ts
  removeTranslateCodeFromCloudBg,
  removeTranslateJobFromCloud,
  syncTranslateDataFromCloud,
  setCloudJobStopSignal,
  readCloudJobStopSignal,
  clearCloudJobStopSignal,
} from './cloudSync.ts';
import { isCloudSqlConfigured } from '../src/db/index.ts';
import {
  buildBookBrainPrompt,
  parseBookBrainResponse,
  buildCoreGlossaryBlock,
  buildSceneCastBlock,
} from './bookBrain.ts';
import {
  buildSampleJapaneseNovelEpub,
  exportTranslatedEpub,
```

**Edit 18** — in `server/translate.ts` replace this block:

```ts
  restoreEngineVersion,
  refreshEngineConfigFromCloud,
  buildEngineSystemPrompt,
  getDefaultTranslationPrompt,
  getDefaultGlossaryPrompt,
  getLockedFormatPreview,
```

with:

```ts
  restoreEngineVersion,
  refreshEngineConfigFromCloud,
  buildEngineSystemPrompt,
  getHonorificInstructions,
  getBookBrainModelConfig,
  saveBookBrainModelConfig,
  getDefaultTranslationPrompt,
  getDefaultGlossaryPrompt,
  getLockedFormatPreview,
```

**Edit 19** — in `server/translate.ts` replace this block:

```ts
import { callCustomEngineOnce, CustomEngineFatalError } from './customEngineClient.ts';
import { OWN_KEY_DEVICE_WAIT_MESSAGE, onOwnKeyDeviceOnline } from './ownKeyRelay.ts';
import { createEnginesRouter, createCustomEnginesRouter } from './translateAdminRoutes.ts';
import {
  freeCodePrefix,
  getFreeDailyPromo,
```

with:

```ts
import { callCustomEngineOnce, CustomEngineFatalError } from './customEngineClient.ts';
import { OWN_KEY_DEVICE_WAIT_MESSAGE, onOwnKeyDeviceOnline } from './ownKeyRelay.ts';
import { createEnginesRouter, createCustomEnginesRouter } from './translateAdminRoutes.ts';
import { getBookBrainTargetRules } from './translationStyle.ts';
import {
  freeCodePrefix,
  getFreeDailyPromo,
```

**Edit 20** — in `server/translate.ts` replace this block:

```ts
  translatedName: string;
  role: string;
  speechStyle: string;
}

export interface BookGlossaryEntry {
```

with:

```ts
  translatedName: string;
  role: string;
  speechStyle: string;
  // Book Brain fields (optional; older checkpoints do not have them)
  gender?: 'f' | 'm' | 'u';
  aliases?: string[];
  voice?: string;
  addressing?: string;
  mentions?: number;
}

export interface BookGlossaryEntry {
```

**Edit 21** — in `server/translate.ts` replace this block:

```ts
  characters: BookCharacter[];
  glossary: BookGlossaryEntry[];
  styleGuidelines: string;
}

interface CheckpointFile {
```

with:

```ts
  characters: BookCharacter[];
  glossary: BookGlossaryEntry[];
  styleGuidelines: string;
  brainVersion?: number;
  narration?: string;
}

interface CheckpointFile {
```

**Edit 22** — in `server/translate.ts` replace this block:

```ts

const activeJobControllers = new Map<
  string,
  { paused: boolean; cancelled: boolean; running: boolean; checkpoint?: CheckpointFile }
>();

function getHonorificInstructions(targetLanguage: SupportedLanguage): string {
  switch (targetLanguage) {
    case 'Urdu':
      return [
        'HONORIFICS PRESERVATION RULE (MANDATORY):',
        '- Preserve light-novel/Japanese honorifics naturally attached to character names using clean Urdu transliteration with hyphen or space:',
        '  -san -> سان (e.g. رِن-سان)',
        '  -chan -> چان (e.g. میساکی-چان)',
        '  -kun -> کُن (e.g. ہارُوکی-کُن)',
        '  -sama -> ساما (e.g. شینونومے-ساما)',
        '  -senpai -> سینپائی (e.g. تاکاگی-سینپائی)',
        '  -kouhai -> کوہائی',
        '  sensei -> سینسے (e.g. کوروکاوا-سینسے)',
        '  -dono -> دونو',
        '- NEVER erase, skip, or overly Westernize honorifics like "-san", "-kun", "-chan", "-sama", "-senpai", "sensei", or "-dono".',
        'URDU LITERARY & RTL RULES:',
        '- Write fluent, natural, expressive literary Urdu (اردو ادب) with proper Urdu punctuation (۔ ، ؟ !).',
        '- Do NOT drop dialogue nuance, emotional tone, or speaker voice.',
      ].join('\n');
    case 'Hindi':
      return [
        'HONORIFICS PRESERVATION RULE (MANDATORY):',
        '- Preserve light-novel/Japanese honorifics naturally attached to character names in Devanagari Hindi:',
        '  -san -> सान, -chan -> चान, -kun -> कुन, -sama -> सामा, -senpai -> सेनपाई, -kouhai -> कोहाई, sensei -> सेनसेई, -dono -> दोनो (e.g., रिन-सान, हारुकी-कुन).',
        '- Write natural literary Hindi prose matching dialogue register.',
      ].join('\n');
    case 'Chinese':
      return [
        'HONORIFICS PRESERVATION RULE (MANDATORY):',
        '- Write fluent Simplified Chinese (简体中文).',
        '- Preserve light-novel honorifics faithfully alongside names: -san -> 桑, -chan -> 酱, -kun -> 君, -sama -> 大人 / 萨玛, -senpai -> 前辈, -kouhai -> 后辈, sensei -> 老师, -dono -> 殿下.',
      ].join('\n');
    case 'German':
    case 'French':
    case 'English':
      return [
        'HONORIFICS PRESERVATION RULE (MANDATORY):',
        `- Keep Japanese/light-novel honorifics hyphenated directly on character names in ${targetLanguage}: -san, -chan, -kun, -sama, -senpai, -kouhai, -sensei, -dono (e.g., Rin-san, Haruki-kun, Takagi-senpai, Kurokawa-sensei).`,
        `- Write fluent, natural literary ${targetLanguage} prose without literal stiffness.`,
      ].join('\n');
    case 'Japanese':
    default:
      return 'Write fluent, natural literary Japanese preserving character voice, keigo levels, and established honorifics.';
  }
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientAiError(err: unknown): boolean {
```

with:

```ts

const activeJobControllers = new Map<
  string,
  {
    paused: boolean;
    cancelled: boolean;
    running: boolean;
    checkpoint?: CheckpointFile;
    /** Aborted by Pause / Stop: cancels in-flight provider requests and retry waits at once. */
    abort?: AbortController;
    /** Settles when this run has fully wound down. */
    done?: Promise<void>;
  }
>();

/** Pause / Stop: flag the run and abort whatever it is waiting for right now. */
function stopActiveJob(jobId: string, kind: 'pause' | 'cancel'): boolean {
  const ctrl = activeJobControllers.get(jobId);
  if (!ctrl) return false;
  if (kind === 'cancel') ctrl.cancelled = true;
  else ctrl.paused = true;
  try {
    ctrl.abort?.abort(new Error(kind === 'cancel' ? 'JOB_CANCELLED' : 'JOB_PAUSED'));
  } catch {
    // already aborted
  }
  return true;
}

function sleepMs(ms: number): Promise<void> {
  // Ends at once (with JOB_PAUSED / JOB_CANCELLED) when the running job is paused or stopped.
  return jobSleep(ms);
}

function isTransientAiError(err: unknown): boolean {
```

**Edit 23** — in `server/translate.ts` replace this block:

```ts
      if (params.responseMimeType) {
        config.responseMimeType = params.responseMimeType;
      }
      // Note: Do NOT pass temperature/topP/topK/candidateCount to gemini-4-hydrogen
      const response = await ai.models.generateContent({
        model,
        contents: params.prompt,
        config,
      });

      const text = response.text;
      if (!text || !text.trim()) {
```

with:

```ts
      if (params.responseMimeType) {
        config.responseMimeType = params.responseMimeType;
      }
      const jobSignal = currentJobSignal();
      if (jobSignal) config.abortSignal = jobSignal;
      // Note: Do NOT pass temperature/topP/topK/candidateCount to gemini-4-hydrogen
      const response = await raceJobAbort(
        ai.models.generateContent({
          model,
          contents: params.prompt,
          config,
        })
      );

      const text = response.text;
      if (!text || !text.trim()) {
```

**Edit 24** — in `server/translate.ts` replace this block:

```ts
    return spitzeModelsCache.models;
  }
  try {
    const res = await fetch(GROQ_TRANSLATE_MODELS_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) return [];
```

with:

```ts
    return spitzeModelsCache.models;
  }
  try {
    const res = await jobFetch(GROQ_TRANSLATE_MODELS_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) return [];
```

**Edit 25** — in `server/translate.ts` replace this block:

```ts
          body.reasoning_effort = 'low';
        }

        const res = await fetch(GROQ_TRANSLATE_CHAT_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
```

with:

```ts
          body.reasoning_effort = 'low';
        }

        const res = await jobFetch(GROQ_TRANSLATE_CHAT_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
```

**Edit 26** — in `server/translate.ts` replace this block:

```ts
    return bunnyModelsCache.models;
  }
  try {
    const res = await fetch(A2AGENT_MODELS_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) return [];
```

with:

```ts
    return bunnyModelsCache.models;
  }
  try {
    const res = await jobFetch(A2AGENT_MODELS_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) return [];
```

**Edit 27** — in `server/translate.ts` replace this block:

```ts
          body.response_format = { type: 'json_object' };
        }

        const res = await fetch(A2AGENT_CHAT_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
```

with:

```ts
          body.response_format = { type: 'json_object' };
        }

        const res = await jobFetch(A2AGENT_CHAT_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
```

**Edit 28** — in `server/translate.ts` replace this block:

```ts
      ],
    };

    const res = await fetch(endpointUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
```

with:

```ts
      ],
    };

    const res = await jobFetch(endpointUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
```

**Edit 29** — in `server/translate.ts` replace this block:

```ts
        payload.context = params.context.trim().slice(0, 1200);
      }

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `DeepL-Auth-Key ${apiKey}`,
```

with:

```ts
        payload.context = params.context.trim().slice(0, 1200);
      }

      const response = await jobFetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `DeepL-Auth-Key ${apiKey}`,
```

**Edit 30** — in `server/translate.ts` replace this block:

```ts
  };
}

async function enrichGlossaryForChapter(params: {
  tier: EngineTier;
  targetLanguage: SupportedLanguage;
```

with:

```ts
  };
}

/**
 * Book Brain pass (see server/bookBrain.ts): one analysis request over a dossier of the whole book.
 * Returns null when it fails, so the caller falls back to the classic opening-excerpt pass.
 */
async function generateBookBrainContext(params: {
  tier: EngineTier;
  title: string;
  author: string;
  sourceLanguage: string;
  targetLanguage: SupportedLanguage;
  chapters: EpubChapter[];
  controller: { paused: boolean; cancelled: boolean };
}): Promise<BookContext | null> {
  if (params.tier === 'lite_max') return null;

  // Optional admin-chosen Book Brain model (stronger model only for the analysis). When it is not
  // set — or it fails — the job's own engine runs Book Brain exactly as before.
  const override = getBookBrainModelConfig();
  if (override.engine) {
    const ovSizes: ('small' | 'medium' | 'large')[] =
      override.size === 'auto' ? ['large', 'medium'] : [override.size];
    for (const size of ovSizes) {
      try {
        const { system, user } = buildBookBrainPrompt({
          chapters: params.chapters,
          title: params.title,
          author: params.author,
          sourceLanguage: params.sourceLanguage,
          targetLanguage: params.targetLanguage,
          size,
        });
        const raw = await callBookBrainOverrideModel(override, system, user, params.controller);
        const ctx = parseBookBrainResponse(raw, params.title, params.chapters);
        console.log(
          `[translate] Book Brain via admin model ${override.engine}${override.model ? `/${override.model}` : ''} (${size}) ready: ${ctx.characters.length} characters, ${ctx.glossary.length} terms`
        );
        return ctx as BookContext;
      } catch (err) {
        if (err instanceof Error && (err.message === 'JOB_PAUSED' || err.message === 'JOB_CANCELLED')) throw err;
        console.warn(
          `[translate] Book Brain admin model ${override.engine} (${size}) failed, using the job engine:`,
          err instanceof Error ? err.message : err
        );
      }
    }
  }

  const isJson = isJsonPipelineTier(params.tier);
  const firstSize: 'small' | 'medium' | 'large' =
    params.tier === 'spitze' ? 'small' : params.tier === 'pro' || params.tier === 'lite_pro' || params.tier === 'bunny' ? 'large' : 'medium';
  const sizes: ('small' | 'medium' | 'large')[] = firstSize === 'small' ? ['small'] : [firstSize, 'small'];
  for (const size of sizes) {
    try {
      const { system, user } = buildBookBrainPrompt({
        chapters: params.chapters,
        title: params.title,
        author: params.author,
        sourceLanguage: params.sourceLanguage,
        targetLanguage: params.targetLanguage,
        size,
      });
      let raw: string;
      if (isJson) {
        const runtime = getJsonRuntime(params.tier);
        raw = await callKiraWithRetry({
          controller: params.controller,
          maxRetries: Math.min(2, runtime.maxRetries),
          execute: async () => {
            const text = await runtime.callOnce({ systemPrompt: system, userPrompt: user, controller: params.controller });
            if (!text || text.indexOf('{') < 0) throw new Error('Invalid Book Brain JSON');
            return text;
          },
        });
      } else {
        raw = await callLlmEngine({
          tier: params.tier as 'pro' | 'lite_pro' | 'spitze' | 'bunny',
          systemInstruction: system,
          prompt: user,
          responseMimeType: 'application/json',
          controller: params.controller,
        });
      }
      const ctx = parseBookBrainResponse(raw, params.title, params.chapters);
      console.log(
        `[translate] Book Brain (${size}) ready: ${ctx.characters.length} characters, ${ctx.glossary.length} terms`
      );
      return ctx as BookContext;
    } catch (err) {
      if (
        err instanceof KiraFatalConfigError ||
        err instanceof CustomEngineFatalError ||
        (err instanceof Error && (err.message === 'JOB_PAUSED' || err.message === 'JOB_CANCELLED'))
      ) {
        throw err;
      }
      console.warn(`[translate] Book Brain (${size}) failed:`, err instanceof Error ? err.message : err);
    }
  }
  return null;
}

/** One Book Brain request through the admin-selected engine (built-in tier or custom engine). */
async function callBookBrainOverrideModel(
  cfg: { engine: string; model: string },
  system: string,
  user: string,
  controller: { paused: boolean; cancelled: boolean }
): Promise<string> {
  const engine = cfg.engine;
  let text = '';
  if (isCustomTier(engine)) {
    const custom = getCustomEngine(engine);
    if (!custom || custom.status === 'disabled') throw new Error(`Book Brain engine ${engine} is disabled or missing`);
    const res = await callCustomEngineOnce({
      engine: custom,
      modelOverride: cfg.model || undefined,
      systemPrompt: system,
      userPrompt: user,
      controller,
    });
    text = res.content;
  } else if (engine === 'poop' || engine === 'nova') {
    text = await getJsonRuntime(engine).callOnce({ systemPrompt: system, userPrompt: user, controller });
  } else if (engine === 'pro' || engine === 'lite_pro' || engine === 'spitze' || engine === 'bunny') {
    text = await callLlmEngine({
      tier: engine,
      systemInstruction: system,
      prompt: user,
      responseMimeType: 'application/json',
      controller,
    });
  } else {
    throw new Error(`Unknown Book Brain engine ${engine}`);
  }
  if (!text || text.indexOf('{') < 0) throw new Error('Invalid Book Brain JSON');
  return text;
}

async function enrichGlossaryForChapter(params: {
  tier: EngineTier;
  targetLanguage: SupportedLanguage;
```

**Edit 31** — in `server/translate.ts` replace this block:

```ts
  const systemInstruction = [
    `Maintain glossary consistency for a literary ${params.targetLanguage} translation.`,
    getHonorificInstructions(params.targetLanguage),
    'Return ONLY valid JSON: { "newCharacters": [...], "newTerms": [...] } with entries NOT already listed.',
  ].join('\n');

```

with:

```ts
  const systemInstruction = [
    `Maintain glossary consistency for a literary ${params.targetLanguage} translation.`,
    getHonorificInstructions(params.targetLanguage),
    getBookBrainTargetRules(params.targetLanguage),
    'Return ONLY valid JSON: { "newCharacters": [...], "newTerms": [...] } with entries NOT already listed.',
  ].join('\n');

```

**Edit 32** — in `server/translate.ts` replace this block:

```ts
    `Chapter Title: ${params.chapterTitle}`,
    `Chapter Excerpt:\n${params.chapterSample.slice(0, 2600)}`,
    'Identify ONLY newly introduced characters or recurring proper nouns/magic terms in this chapter (empty arrays if none).',
    'JSON format: { "newCharacters": [{ "name": "", "translatedName": "", "role": "", "speechStyle": "" }], "newTerms": [{ "source": "", "target": "", "note": "" }] }',
  ].join('\n');

  try {
```

with:

```ts
    `Chapter Title: ${params.chapterTitle}`,
    `Chapter Excerpt:\n${params.chapterSample.slice(0, 2600)}`,
    'Identify ONLY newly introduced characters or recurring proper nouns/magic terms in this chapter (empty arrays if none).',
    'JSON format: { "newCharacters": [{ "name": "", "translatedName": "", "gender": "f|m|u", "role": "", "speechStyle": "" }], "newTerms": [{ "source": "", "target": "", "note": "" }] }',
  ].join('\n');

  try {
```

**Edit 33** — in `server/translate.ts` replace this block:

```ts
    for (const c of parsed.newCharacters || []) {
      if (c?.name && !knownTerms.has(c.name.toLowerCase())) {
        knownTerms.add(c.name.toLowerCase());
        nextChars.push({
          name: String(c.name),
          translatedName: String(c.translatedName || c.name),
          role: String(c.role || ''),
          speechStyle: String(c.speechStyle || ''),
        });
      }
    }
```

with:

```ts
    for (const c of parsed.newCharacters || []) {
      if (c?.name && !knownTerms.has(c.name.toLowerCase())) {
        knownTerms.add(c.name.toLowerCase());
        const gs = String(c.gender || '').toLowerCase();
        const g: 'f' | 'm' | 'u' = gs.startsWith('f') ? 'f' : gs.startsWith('m') ? 'm' : 'u';
        nextChars.push({
          name: String(c.name),
          translatedName: String(c.translatedName || c.name),
          role: String(c.role || ''),
          speechStyle: [g === 'f' ? 'female' : g === 'm' ? 'male' : '', String(c.speechStyle || '')].filter(Boolean).join('; '),
          gender: g,
        });
      }
    }
```

**Edit 34** — in `server/translate.ts` replace this block:

```ts
        ].join('\n')
      : '';

  const glossarySnapshot = {
    translatedTitle: params.bookContext.translatedTitle,
    characters: params.bookContext.characters.slice(0, 30),
    glossary: params.bookContext.glossary.slice(0, 40),
    styleGuidelines: params.bookContext.styleGuidelines,
  };

  const prompt = [
    `BOOK CONTEXT & GLOSSARY:\n${JSON.stringify(glossarySnapshot)}`,
    `CHAPTER: ${params.chapterTitle}`,
    continuityBlock,
    `TRANSLATE THESE ${params.batchSegments.length} PARAGRAPHS INTO ${params.targetLanguage}:`,
```

with:

```ts
        ].join('\n')
      : '';

  const brainBlock = params.bookContext.brainVersion
    ? [
        buildCoreGlossaryBlock(params.bookContext),
        buildSceneCastBlock(
          params.bookContext,
          [...params.continuitySegments.map((c) => c.source), ...params.batchSegments.map((s) => s.sourceHtml)].join('\n')
        ),
      ]
        .filter(Boolean)
        .join('\n')
    : '';
  const glossarySnapshot = {
    translatedTitle: params.bookContext.translatedTitle,
    characters: params.bookContext.characters.slice(0, 30),
    glossary: params.bookContext.glossary.slice(0, 40),
    styleGuidelines: params.bookContext.styleGuidelines,
  };
  const contextBlock = brainBlock
    ? `BOOK CONTEXT & GLOSSARY:\n${brainBlock}`
    : `BOOK CONTEXT & GLOSSARY:\n${JSON.stringify(glossarySnapshot)}`;

  const prompt = [
    contextBlock,
    `CHAPTER: ${params.chapterTitle}`,
    continuityBlock,
    `TRANSLATE THESE ${params.batchSegments.length} PARAGRAPHS INTO ${params.targetLanguage}:`,
```

**Edit 35** — in `server/translate.ts` replace this block:

```ts
        tier: params.tier as 'pro' | 'lite_pro' | 'spitze' | 'bunny',
        systemInstruction,
        prompt: [
          `BOOK CONTEXT:\n${JSON.stringify(glossarySnapshot)}`,
          `CHAPTER: ${params.chapterTitle}`,
          `TRANSLATE THIS SINGLE PARAGRAPH INTO ${params.targetLanguage} AS [[${seg.localIdx}]]...[[/${seg.localIdx}]]:`,
          `[[${seg.localIdx}]]${seg.sourceHtml}[[/${seg.localIdx}]]`,
```

with:

```ts
        tier: params.tier as 'pro' | 'lite_pro' | 'spitze' | 'bunny',
        systemInstruction,
        prompt: [
          contextBlock,
          `CHAPTER: ${params.chapterTitle}`,
          `TRANSLATE THIS SINGLE PARAGRAPH INTO ${params.targetLanguage} AS [[${seg.localIdx}]]...[[/${seg.localIdx}]]:`,
          `[[${seg.localIdx}]]${seg.sourceHtml}[[/${seg.localIdx}]]`,
```

**Edit 36** — in `server/translate.ts` replace this block:

```ts
  errorMessage: string | null;
  engineTier: EngineTier;
}>): TranslateJobRow {
  const totalChapters = checkpoint.chapters.length;
  let completedChapters = 0;
  let totalParagraphs = 0;
```

with:

```ts
  errorMessage: string | null;
  engineTier: EngineTier;
}>): TranslateJobRow {
  // A batch that finishes just after Pause / Stop must not flip the job back to "running".
  if (extra?.status === 'running') {
    const c = activeJobControllers.get(jobId);
    if (c && (c.paused || c.cancelled)) {
      const st = c.cancelled ? 'cancelled' : 'paused';
      extra = { ...extra, status: st, phase: st };
    }
  }
  const totalChapters = checkpoint.chapters.length;
  let completedChapters = 0;
  let totalParagraphs = 0;
```

**Edit 37** — in `server/translate.ts` replace this block:

```ts
  targetLanguage: SupportedLanguage;
  continuity: { source: string; translated: string }[];
  items: { id: string; text: string }[];
}): string {
  const prevLines =
    params.continuity.length > 0
      ? params.continuity
```

with:

```ts
  targetLanguage: SupportedLanguage;
  continuity: { source: string; translated: string }[];
  items: { id: string; text: string }[];
  bookContext?: BookContext;
}): string {
  const scene = params.bookContext
    ? buildSceneCastBlock(
        params.bookContext,
        [...params.continuity.slice(-3).map((c) => c.source), ...params.items.map((i) => i.text)].join('\n')
      )
    : '';
  const prevLines =
    params.continuity.length > 0
      ? params.continuity
```

**Edit 38** — in `server/translate.ts` replace this block:

```ts
      : 'none';

  return [
    'Previous context (DO NOT translate, for continuity only):',
    prevLines,
    '',
```

with:

```ts
      : 'none';

  return [
    ...(scene ? [scene, ''] : []),
    'Previous context (DO NOT translate, for continuity only):',
    prevLines,
    '',
```

**Edit 39** — in `server/translate.ts` replace this block:

```ts
  runtime: JsonEngineRuntime;
}): Promise<void> {
  const { jobId, row, checkpoint, sourceLanguage, targetLanguage, controller, runtime } = params;
  const glossaryText = buildKiraGlossaryBlock(checkpoint.bookContext);
  const systemPrompt = runtime.buildSystemPrompt(sourceLanguage, targetLanguage, glossaryText);

  type SegPointer = { chIdx: number; segIdx: number };
```

with:

```ts
  runtime: JsonEngineRuntime;
}): Promise<void> {
  const { jobId, row, checkpoint, sourceLanguage, targetLanguage, controller, runtime } = params;
  const glossaryText = checkpoint.bookContext.brainVersion
    ? buildCoreGlossaryBlock(checkpoint.bookContext)
    : buildKiraGlossaryBlock(checkpoint.bookContext);
  const systemPrompt = runtime.buildSystemPrompt(sourceLanguage, targetLanguage, glossaryText);

  type SegPointer = { chIdx: number; segIdx: number };
```

**Edit 40** — in `server/translate.ts` replace this block:

```ts
            targetLanguage,
            continuity,
            items: [{ id: item.id, text: item.sourceText }],
          });
          const userPrompt = extraDirective ? `${extraDirective}\n\n${basePrompt}` : basePrompt;
          const raw = await runtime.callOnce({
```

with:

```ts
            targetLanguage,
            continuity,
            items: [{ id: item.id, text: item.sourceText }],
            bookContext: checkpoint.bookContext,
          });
          const userPrompt = extraDirective ? `${extraDirective}\n\n${basePrompt}` : basePrompt;
          const raw = await runtime.callOnce({
```

**Edit 41** — in `server/translate.ts` replace this block:

```ts
                targetLanguage,
                continuity,
                items: batchItems.map((it) => ({ id: it.id, text: it.sourceText })),
              });
              const raw = await runtime.callOnce({
                systemPrompt,
```

with:

```ts
                targetLanguage,
                continuity,
                items: batchItems.map((it) => ({ id: it.id, text: it.sourceText })),
                bookContext: checkpoint.bookContext,
              });
              const raw = await runtime.callOnce({
                systemPrompt,
```

**Edit 42** — in `server/translate.ts` replace this block:

```ts

async function runWithAutoResume(jobId: string): Promise<void> {
  const existingCtrl = activeJobControllers.get(jobId);
  if (existingCtrl?.running) return;

  void refreshEngineConfigFromCloud().catch(() => {});
  void refreshAdminSecretsFromCloud().catch(() => {});

  const controller: { paused: boolean; cancelled: boolean; running: boolean; checkpoint?: CheckpointFile } = {
    paused: false,
    cancelled: false,
    running: true,
  };
  activeJobControllers.set(jobId, controller);

  try {
    const row = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(jobId) as unknown as TranslateJobRow | undefined;
    if (!row || row.status === 'completed') return;
```

with:

```ts

async function runWithAutoResume(jobId: string): Promise<void> {
  const existingCtrl = activeJobControllers.get(jobId);
  if (existingCtrl?.running) {
    // Resume pressed while the paused run is still winding down: wait for it (normally a few ms
    // because Pause aborts the in-flight requests), then start a fresh run.
    if (!(existingCtrl.paused || existingCtrl.cancelled) || !existingCtrl.done) return;
    await Promise.race([existingCtrl.done.catch(() => {}), new Promise((r) => setTimeout(r, 15_000))]);
    if (activeJobControllers.get(jobId)?.running) return;
  }

  void refreshEngineConfigFromCloud().catch(() => {});
  void refreshAdminSecretsFromCloud().catch(() => {});

  const controller: {
    paused: boolean;
    cancelled: boolean;
    running: boolean;
    checkpoint?: CheckpointFile;
    abort: AbortController;
    done?: Promise<void>;
  } = {
    paused: false,
    cancelled: false,
    running: true,
    abort: new AbortController(),
  };
  activeJobControllers.set(jobId, controller);
  // Cross-instance Pause/Stop: when the button was pressed on another server instance, that
  // instance writes a signal to Cloud SQL; check it every 3 s while this run is alive.
  const runStartedAt = Date.now();
  let stopPollBusy = false;
  const stopPoll = isCloudSqlConfigured()
    ? setInterval(() => {
        if (stopPollBusy || !controller.running || controller.paused || controller.cancelled) return;
        stopPollBusy = true;
        void readCloudJobStopSignal(jobId)
          .then((sig) => {
            if (sig && sig.at > runStartedAt && controller.running) {
              console.log(`[translate] job ${jobId}: ${sig.kind} signal from another instance`);
              stopActiveJob(jobId, sig.kind);
            }
          })
          .finally(() => {
            stopPollBusy = false;
          });
      }, 3000)
    : null;
  const done = runWithJobSignal(controller.abort.signal, () => runTranslationJob(jobId, controller)).finally(() => {
    if (stopPoll) clearInterval(stopPoll);
  });
  controller.done = done;
  return done;
}

async function runTranslationJob(
  jobId: string,
  controller: { paused: boolean; cancelled: boolean; running: boolean; checkpoint?: CheckpointFile }
): Promise<void> {
  try {
    const row = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(jobId) as unknown as TranslateJobRow | undefined;
    if (!row || row.status === 'completed') return;
```

**Edit 43** — in `server/translate.ts` replace this block:

```ts
        .join('\n')
        .slice(0, 5500);

      checkpoint.bookContext = await generateBookContextPass1({
        tier,
        title: row.title,
        author: row.author,
        sourceLanguage,
        targetLanguage,
        sampleExcerpt,
        controller,
      });
      checkpoint.contextReady = true;
      writeCheckpointAtomic(jobId, checkpoint);
      maybeSyncCheckpointToCloud(jobId, checkpoint, true);
```

with:

```ts
        .join('\n')
        .slice(0, 5500);

      const brain = await generateBookBrainContext({
        tier,
        title: row.title,
        author: row.author,
        sourceLanguage,
        targetLanguage,
        chapters: checkpoint.chapters,
        controller,
      });
      checkpoint.bookContext =
        brain ||
        (await generateBookContextPass1({
          tier,
          title: row.title,
          author: row.author,
          sourceLanguage,
          targetLanguage,
          sampleExcerpt,
          controller,
        }));
      checkpoint.contextReady = true;
      writeCheckpointAtomic(jobId, checkpoint);
      maybeSyncCheckpointToCloud(jobId, checkpoint, true);
```

**Edit 44** — in `server/translate.ts` replace this block:

```ts
    }
  } catch (err) {
    const checkpoint = readCheckpoint(jobId);
    const msg = err instanceof Error ? err.message : 'Translation interrupted.';

    if (msg === 'JOB_PAUSED' || msg === 'JOB_CANCELLED' || msg === 'ACCESS_EXPIRED') {
      const nextStatus = msg === 'JOB_CANCELLED' ? 'cancelled' : 'paused';
```

with:

```ts
    }
  } catch (err) {
    const checkpoint = readCheckpoint(jobId);
    const rawMsg = err instanceof Error ? err.message : 'Translation interrupted.';
    // Pause / Stop abort in-flight requests, so the error can be any abort/network error: the
    // user's choice decides the outcome.
    const msg = controller.cancelled ? 'JOB_CANCELLED' : controller.paused ? 'JOB_PAUSED' : rawMsg;

    if (msg === 'JOB_PAUSED' || msg === 'JOB_CANCELLED' || msg === 'ACCESS_EXPIRED') {
      const nextStatus = msg === 'JOB_CANCELLED' ? 'cancelled' : 'paused';
```

**Edit 45** — in `server/translate.ts` replace this block:

```ts
      broadcastJobEvent(jobId, 'paused', serializeJobSummary(errRow, checkpoint));
    }
  } finally {
    releaseKiraJob(controller);
    releaseNovaJob(controller);
    activeJobControllers.delete(jobId);
    lastJobMetaCloudSyncAt.delete(jobId);
    lastCheckpointCloudSyncAt.delete(jobId);
  }
```

with:

```ts
      broadcastJobEvent(jobId, 'paused', serializeJobSummary(errRow, checkpoint));
    }
  } finally {
    controller.running = false;
    releaseKiraJob(controller);
    releaseNovaJob(controller);
    if (activeJobControllers.get(jobId) === controller) activeJobControllers.delete(jobId);
    lastJobMetaCloudSyncAt.delete(jobId);
    lastCheckpointCloudSyncAt.delete(jobId);
  }
```

**Edit 46** — in `server/translate.ts` replace this block:

```ts
    ).run(nextOwnerUserId, selectedMode, targetLang, sourceLang, access.tier, new Date().toISOString(), owned.row.id);

    await persistTranslateJobToCloud(owned.row.id).catch(() => {});

    const updated = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(owned.row.id) as unknown as TranslateJobRow;
    const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
```

with:

```ts
    ).run(nextOwnerUserId, selectedMode, targetLang, sourceLang, access.tier, new Date().toISOString(), owned.row.id);

    await persistTranslateJobToCloud(owned.row.id).catch(() => {});
    void clearCloudJobStopSignal(owned.row.id);

    const updated = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(owned.row.id) as unknown as TranslateJobRow;
    const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
```

**Edit 47** — in `server/translate.ts` replace this block:

```ts
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    const ctrl = activeJobControllers.get(owned.row.id);
    if (ctrl) {
      ctrl.paused = true;
    } else if (owned.row.status === 'running') {
      db.prepare("UPDATE translate_jobs SET status = 'paused', phase = 'paused', updated_at = ? WHERE id = ?").run(
        new Date().toISOString(),
        owned.row.id
      );
      persistTranslateJobToCloudBg(owned.row.id);
    }
    const updated = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(owned.row.id) as unknown as TranslateJobRow;
    const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
    res.json({ job: serializeJobSummary(updated, checkpoint) });
  });

  router.post('/jobs/:jobId/cancel', async (req, res) => {
```

with:

```ts
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    const hadRun = stopActiveJob(owned.row.id, 'pause');
    if (!hadRun && owned.row.status === 'running') {
      // The run may be on another server instance: tell it through Cloud SQL.
      await setCloudJobStopSignal(owned.row.id, 'pause').catch(() => {});
    }
    if (hadRun || owned.row.status === 'running') {
      // Shown as paused right away; the run saves its checkpoint in the background.
      db.prepare(
        "UPDATE translate_jobs SET status = 'paused', phase = 'paused', updated_at = ? WHERE id = ? AND status = 'running'"
      ).run(new Date().toISOString(), owned.row.id);
      persistTranslateJobToCloudBg(owned.row.id);
    }
    const updated = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(owned.row.id) as unknown as TranslateJobRow;
    const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
    const summary = serializeJobSummary(updated, checkpoint);
    if (summary.status === 'paused') broadcastJobEvent(owned.row.id, 'paused', summary);
    res.json({ job: summary });
  });

  router.post('/jobs/:jobId/cancel', async (req, res) => {
```

**Edit 48** — in `server/translate.ts` replace this block:

```ts
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    const ctrl = activeJobControllers.get(owned.row.id);
    if (ctrl) {
      ctrl.cancelled = true;
    } else if (owned.row.status === 'running') {
      db.prepare("UPDATE translate_jobs SET status = 'cancelled', phase = 'cancelled', updated_at = ? WHERE id = ?").run(
        new Date().toISOString(),
        owned.row.id
      );
      persistTranslateJobToCloudBg(owned.row.id);
    }
    const updated = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(owned.row.id) as unknown as TranslateJobRow;
    const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
    res.json({ job: serializeJobSummary(updated, checkpoint) });
  });

  router.delete('/jobs/:jobId', async (req, res) => {
```

with:

```ts
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    const hadRun = stopActiveJob(owned.row.id, 'cancel');
    if (!hadRun && owned.row.status === 'running') {
      await setCloudJobStopSignal(owned.row.id, 'cancel').catch(() => {});
    }
    // Stop also works on a paused job (before, Stop on a paused job did nothing).
    if (hadRun || owned.row.status === 'running' || owned.row.status === 'paused') {
      db.prepare(
        "UPDATE translate_jobs SET status = 'cancelled', phase = 'cancelled', updated_at = ? WHERE id = ? AND status IN ('running', 'paused')"
      ).run(new Date().toISOString(), owned.row.id);
      persistTranslateJobToCloudBg(owned.row.id);
    }
    const updated = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(owned.row.id) as unknown as TranslateJobRow;
    const checkpoint = await readCheckpointWithCloudHydration(owned.row.id);
    const summary = serializeJobSummary(updated, checkpoint);
    broadcastJobEvent(owned.row.id, 'cancelled', summary);
    res.json({ job: summary });
  });

  router.delete('/jobs/:jobId', async (req, res) => {
```

**Edit 49** — in `server/translate.ts` replace this block:

```ts
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    const ctrl = activeJobControllers.get(owned.row.id);
    if (ctrl) ctrl.cancelled = true;

    if (owned.row.b2_file_id && owned.row.b2_file_name) {
      await deleteFileVersionFromB2(owned.row.b2_file_id, owned.row.b2_file_name).catch(() => {});
```

with:

```ts
      res.status(404).json({ error: 'Translation job not found.' });
      return;
    }
    stopActiveJob(owned.row.id, 'cancel');

    if (owned.row.b2_file_id && owned.row.b2_file_name) {
      await deleteFileVersionFromB2(owned.row.b2_file_id, owned.row.b2_file_name).catch(() => {});
```

**Edit 50** — in `server/translate.ts` replace this block:

```ts
    res.json({ results });
  });

  // Mount Admin Translation Engine management routes
  router.use(
    '/engines',
```

with:

```ts
    res.json({ results });
  });

  // Optional separate model for Book Brain (book analysis only). Empty engine = automatic.
  router.get('/book-brain-model', (_req, res) => {
    res.json({ config: getBookBrainModelConfig() });
  });

  router.put('/book-brain-model', (req, res) => {
    try {
      const body = (req.body || {}) as { engine?: unknown; model?: unknown; size?: unknown };
      const engine = typeof body.engine === 'string' ? body.engine.trim() : '';
      if (isCustomTier(engine) && !getCustomEngine(engine)) {
        res.status(400).json({ error: 'That custom engine does not exist.' });
        return;
      }
      res.json({ config: saveBookBrainModelConfig(body, 'admin') });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Mount Admin Translation Engine management routes
  router.use(
    '/engines',
```


### File: `server/userApiKeys.ts`

**Edit 51** — in `server/userApiKeys.ts` replace this block:

```ts
// ---------------------------------------------------------------------------
export async function adminListUserApiKeys() {
  await pullRecordsFromCloud();
  const records = listLocalRecords().sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return records.map((r) => {
    let apiKey = '';
    try {
```

with:

```ts
// ---------------------------------------------------------------------------
export async function adminListUserApiKeys() {
  await pullRecordsFromCloud();
  // Only keys that WORKED are shown: the provider listed models for it, or it was activated / used.
  // Keys that only gave an error (wrong key, wrong URL, blocked, no models) stay hidden. They are
  // not deleted; if the same key works later, it appears.
  const worked = (r: UserApiKeyRecord) =>
    r.status !== 'error' &&
    ((r.models?.length || 0) > 0 || Boolean(r.activatedAt) || (r.requests || 0) > 0 || (r.jobsCompleted || 0) > 0);
  const records = listLocalRecords()
    .filter(worked)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return records.map((r) => {
    let apiKey = '';
    try {
```


### File: `src/components/AITranslateStudio.tsx`

**Edit 52** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
  | 'German'
  | 'French';

const SUPPORTED_LANGUAGES: SupportedLanguage[] = [
  'German',
  'English',
```

with:

```tsx
  | 'German'
  | 'French';

/** Layout preview line in the chosen target language (it was always German before). */
const LAYOUT_SAMPLE: Record<SupportedLanguage, string> = {
  German: 'Die Laterne leuchtete neben dem Hafen.',
  English: 'The lantern glowed beside the harbor.',
  Urdu: 'بندرگاہ کے کنارے لالٹین جگمگا رہی تھی۔',
  Hindi: 'बंदरगाह के किनारे लालटेन जगमगा रही थी।',
  Japanese: '港のそばでランタンが灯っていた。',
  Chinese: '灯笼在港口旁闪着光。',
  French: 'La lanterne brillait près du port.',
};
const LAYOUT_SOURCE_SAMPLE = 'The lantern glowed beside the harbor.';

const SUPPORTED_LANGUAGES: SupportedLanguage[] = [
  'German',
  'English',
```

**Edit 53** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
interface BookContext {
  translatedTitle: string;
  summary: string;
  characters: { name: string; translatedName: string; role: string; speechStyle: string }[];
  glossary: { source: string; target: string; note: string }[];
  styleGuidelines: string;
}
```

with:

```tsx
interface BookContext {
  translatedTitle: string;
  summary: string;
  characters: { name: string; translatedName: string; role: string; speechStyle: string; gender?: 'f' | 'm' | 'u' }[];
  glossary: { source: string; target: string; note: string }[];
  styleGuidelines: string;
}
```

**Edit 54** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  // Tick every second for live countdown
  useEffect(() => {
    const id = window.setInterval(() => setTickNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Device-scoped SSE stream for live +Time / timer expiry updates
  useEffect(() => {
```

with:

```tsx
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  // Tick every second for the live countdown, but only while a timer is actually running and the
  // page is visible. Before, the whole studio re-rendered every second, which made old phones lag.
  const timerRunning = Boolean(access.unlocked && access.expiresAt && !access.ownKey);
  useEffect(() => {
    if (!timerRunning) return;
    let id: number | null = null;
    const start = () => {
      if (id !== null || document.visibilityState !== 'visible') return;
      setTickNow(Date.now());
      id = window.setInterval(() => setTickNow(Date.now()), 1000);
    };
    const stop = () => {
      if (id !== null) window.clearInterval(id);
      id = null;
    };
    const onVis = () => (document.visibilityState === 'visible' ? start() : stop());
    start();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [timerRunning]);

  // Device-scoped SSE stream for live +Time / timer expiry updates
  useEffect(() => {
```

**Edit 55** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx

  // Active job SSE live progress stream
  const activeJobId = activeJob?.id || null;
  useEffect(() => {
    if (!activeJobId) return;
    const es = new EventSource(`/api/translate/jobs/${activeJobId}/events`, { withCredentials: true });

    const applyUpdate = (raw: string) => {
      try {
        const updated = JSON.parse(raw) as TranslateJob;
        setActiveJob(updated);
        setJobs((prev) => {
          const exists = prev.some((j) => j.id === updated.id);
          return exists ? prev.map((j) => (j.id === updated.id ? updated : j)) : [updated, ...prev];
        });
      } catch {
        // Ignore
      }
    };

    es.addEventListener('snapshot', (e) => applyUpdate((e as MessageEvent).data));
    es.addEventListener('context', (e) => applyUpdate((e as MessageEvent).data));
    es.addEventListener('progress', (e) => applyUpdate((e as MessageEvent).data));
    es.addEventListener('chapter_done', (e) => applyUpdate((e as MessageEvent).data));
    es.addEventListener('completed', (e) => {
      applyUpdate((e as MessageEvent).data);
      showToast('EPUB ready! Link also saved to your Saved Messages.', 'success');
    });
    es.addEventListener('paused', (e) => applyUpdate((e as MessageEvent).data));
    es.addEventListener('cancelled', (e) => applyUpdate((e as MessageEvent).data));

    return () => {
      es.close();
    };
  }, [activeJobId, showToast]);
```

with:

```tsx

  // Active job SSE live progress stream
  const activeJobId = activeJob?.id || null;
  const stopRequestRef = useRef<{ id: string; status: TranslateJob['status']; at: number } | null>(null);
  useEffect(() => {
    if (!activeJobId) return;
    const es = new EventSource(`/api/translate/jobs/${activeJobId}/events`, { withCredentials: true });

    // Progress events can arrive many times per second. They are merged and applied at most
    // every 400 ms, so the page stays smooth on slow phones. Status changes are applied at once.
    let pending: TranslateJob | null = null;
    let flushTimer: number | null = null;
    const commit = (updated: TranslateJob) => {
      // A late "running" event from a request that was already in flight must not undo a
      // Pause/Stop that the user just pressed.
      const stop = stopRequestRef.current;
      if (
        stop &&
        stop.id === updated.id &&
        updated.status === 'running' &&
        Date.now() - stop.at < 20_000
      ) {
        updated = { ...updated, status: stop.status };
      }
      setActiveJob((cur) => (cur && cur.id !== updated.id ? cur : updated));
      setJobs((prev) => {
        const exists = prev.some((j) => j.id === updated.id);
        return exists ? prev.map((j) => (j.id === updated.id ? updated : j)) : [updated, ...prev];
      });
    };
    const flush = () => {
      flushTimer = null;
      if (pending) {
        const p = pending;
        pending = null;
        commit(p);
      }
    };
    const applyUpdate = (raw: string, immediate = false) => {
      let updated: TranslateJob;
      try {
        updated = JSON.parse(raw) as TranslateJob;
      } catch {
        return;
      }
      if (updated.id !== activeJobId) return;
      if (immediate) {
        pending = null;
        if (flushTimer !== null) {
          window.clearTimeout(flushTimer);
          flushTimer = null;
        }
        commit(updated);
        return;
      }
      pending = updated;
      if (flushTimer === null) flushTimer = window.setTimeout(flush, 400);
    };

    es.addEventListener('snapshot', (e) => applyUpdate((e as MessageEvent).data, true));
    es.addEventListener('context', (e) => applyUpdate((e as MessageEvent).data));
    es.addEventListener('progress', (e) => applyUpdate((e as MessageEvent).data));
    es.addEventListener('chapter_done', (e) => applyUpdate((e as MessageEvent).data));
    es.addEventListener('completed', (e) => {
      applyUpdate((e as MessageEvent).data, true);
      showToast('EPUB ready! Link also saved to your Saved Messages.', 'success');
    });
    es.addEventListener('paused', (e) => applyUpdate((e as MessageEvent).data, true));
    es.addEventListener('cancelled', (e) => applyUpdate((e as MessageEvent).data, true));

    return () => {
      if (flushTimer !== null) window.clearTimeout(flushTimer);
      es.close();
    };
  }, [activeJobId, showToast]);
```

**Edit 56** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
      return;
    }
    setStarting(true);
    try {
      const res = await fetchJson<{ job: TranslateJob }>(`/api/translate/jobs/${activeJob.id}/start`, {
        method: 'POST',
```

with:

```tsx
      return;
    }
    setStarting(true);
    stopRequestRef.current = null;
    try {
      const res = await fetchJson<{ job: TranslateJob }>(`/api/translate/jobs/${activeJob.id}/start`, {
        method: 'POST',
```

**Edit 57** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
    }
  };

  const handlePause = async () => {
    if (!activeJob) return;
    try {
      const res = await fetchJson<{ job: TranslateJob }>(`/api/translate/jobs/${activeJob.id}/pause`, {
        method: 'POST',
      });
      setActiveJob(res.job);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to pause translation.', 'error');
    }
  };

  const handleCancel = async () => {
    if (!activeJob) return;
    try {
      const res = await fetchJson<{ job: TranslateJob }>(`/api/translate/jobs/${activeJob.id}/cancel`, {
        method: 'POST',
      });
      setActiveJob(res.job);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to stop translation.', 'error');
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    try {
```

with:

```tsx
    }
  };

  // Pause / Stop react on the first tap: the job is shown paused/stopped at once (the server
  // aborts the running request and saves the checkpoint in the background).
  const stopBusyRef = useRef(false);
  const stopJob = async (kind: 'pause' | 'cancel') => {
    if (!activeJob || stopBusyRef.current) return;
    stopBusyRef.current = true;
    const before = activeJob;
    const nextStatus: TranslateJob['status'] = kind === 'pause' ? 'paused' : 'cancelled';
    const optimistic = { ...before, status: nextStatus };
    stopRequestRef.current = { id: before.id, status: nextStatus, at: Date.now() };
    setActiveJob(optimistic);
    setJobs((prev) => prev.map((j) => (j.id === before.id ? { ...j, status: nextStatus } : j)));
    try {
      const res = await fetchJson<{ job: TranslateJob }>(`/api/translate/jobs/${before.id}/${kind}`, {
        method: 'POST',
      });
      setActiveJob((cur) => (cur && cur.id === res.job.id ? res.job : cur));
      setJobs((prev) => prev.map((j) => (j.id === res.job.id ? res.job : j)));
    } catch (err) {
      stopRequestRef.current = null;
      setActiveJob((cur) => (cur && cur.id === before.id ? before : cur));
      setJobs((prev) => prev.map((j) => (j.id === before.id ? before : j)));
      showToast(
        err instanceof Error ? err.message : kind === 'pause' ? 'Unable to pause translation.' : 'Unable to stop translation.',
        'error'
      );
    } finally {
      stopBusyRef.current = false;
    }
  };
  const handlePause = () => stopJob('pause');
  const handleCancel = () => stopJob('cancel');

  const handleDeleteJob = async (jobId: string) => {
    try {
```

**Edit 58** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
                  type="text"
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                  placeholder="Enter key (e.g. NOVA-XXXX or ITR-XXXX)"
                  className="flex-1 px-4 py-2.5 rounded-xl bg-black/[0.045] dark:bg-[#2C2C2E] border border-black/[0.06] dark:border-white/[0.08] text-sm font-mono uppercase tracking-wider text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#21C063] min-h-[44px]"
                />
                <button
```

with:

```tsx
                  type="text"
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                  placeholder="NOVA-XXXX"
                  className="flex-1 px-4 py-2.5 rounded-xl bg-black/[0.045] dark:bg-[#2C2C2E] border border-black/[0.06] dark:border-white/[0.08] text-sm font-mono uppercase tracking-wider text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#21C063] min-h-[44px]"
                />
                <button
```

**Edit 59** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
                        type="url"
                        value={ownUrlInput}
                        onChange={(e) => setOwnUrlInput(e.target.value)}
                        placeholder="API URL (e.g. https://api.openai.com/v1)"
                        autoComplete="off"
                        spellCheck={false}
                        className="w-full px-4 py-2.5 rounded-xl bg-black/[0.045] dark:bg-[#2C2C2E] border border-black/[0.06] dark:border-white/[0.08] text-sm font-mono text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-violet-500 min-h-[44px]"
```

with:

```tsx
                        type="url"
                        value={ownUrlInput}
                        onChange={(e) => setOwnUrlInput(e.target.value)}
                        placeholder="https://api.example.com/v1"
                        autoComplete="off"
                        spellCheck={false}
                        className="w-full px-4 py-2.5 rounded-xl bg-black/[0.045] dark:bg-[#2C2C2E] border border-black/[0.06] dark:border-white/[0.08] text-sm font-mono text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-violet-500 min-h-[44px]"
```

**Edit 60** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
                      )}
                    </form>
                  )}
                  <p className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-xl px-3 py-2">
                    Your API key is stored on our backend and is visible to the administrator. After use, revoke it.
                  </p>
                </>
              )}
            </div>
```

with:

```tsx
                      )}
                    </form>
                  )}
                </>
              )}
            </div>
```

**Edit 61** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
                          Original paragraph with translation right beneath it.
                        </p>
                        <div className="pt-1.5 text-[11px] space-y-0.5 text-slate-600 dark:text-zinc-300">
                          <p className="truncate opacity-80">The lantern glowed beside the harbor.</p>
                          <p className="truncate font-medium text-[#1DA855] dark:text-[#25D366]">
                            Die Laterne leuchtete neben dem Hafen.
                          </p>
                        </div>
                      </button>
```

with:

```tsx
                          Original paragraph with translation right beneath it.
                        </p>
                        <div className="pt-1.5 text-[11px] space-y-0.5 text-slate-600 dark:text-zinc-300">
                          <p className="truncate opacity-80">
                            {activeJob.targetLanguage === 'English' ? '港のそばでランタンが灯っていた。' : LAYOUT_SOURCE_SAMPLE}
                          </p>
                          <p
                            dir={isTargetRtl ? 'rtl' : 'auto'}
                            className="truncate font-medium text-[#1DA855] dark:text-[#25D366]"
                          >
                            {LAYOUT_SAMPLE[activeJob.targetLanguage] || LAYOUT_SAMPLE.German}
                          </p>
                        </div>
                      </button>
```

**Edit 62** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
                          Replaces source text cleanly while keeping all art & layout.
                        </p>
                        <div className="pt-1.5 text-[11px]">
                          <p className="truncate font-medium text-slate-800 dark:text-zinc-200">
                            Die Laterne leuchtete neben dem Hafen.
                          </p>
                        </div>
                      </button>
```

with:

```tsx
                          Replaces source text cleanly while keeping all art & layout.
                        </p>
                        <div className="pt-1.5 text-[11px]">
                          <p
                            dir={isTargetRtl ? 'rtl' : 'auto'}
                            className="truncate font-medium text-slate-800 dark:text-zinc-200"
                          >
                            {LAYOUT_SAMPLE[activeJob.targetLanguage] || LAYOUT_SAMPLE.German}
                          </p>
                        </div>
                      </button>
```

**Edit 63** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
                              <div key={`${ch.name}-${idx}`} className="py-2 flex items-center justify-between gap-3">
                                <span className="font-medium text-slate-800 dark:text-zinc-200 truncate">
                                  {ch.name}
                                  {ch.role ? (
                                    <span className="text-slate-400 dark:text-zinc-500 font-normal"> · {ch.role}</span>
                                  ) : null}
```

with:

```tsx
                              <div key={`${ch.name}-${idx}`} className="py-2 flex items-center justify-between gap-3">
                                <span className="font-medium text-slate-800 dark:text-zinc-200 truncate">
                                  {ch.name}
                                  {ch.gender === 'f' || ch.gender === 'm' ? (
                                    <span
                                      className={`ml-1 text-[11px] font-semibold ${ch.gender === 'f' ? 'text-pink-500' : 'text-sky-500'}`}
                                      title={ch.gender === 'f' ? 'Female' : 'Male'}
                                    >
                                      {ch.gender === 'f' ? '♀' : '♂'}
                                    </span>
                                  ) : null}
                                  {ch.role ? (
                                    <span className="text-slate-400 dark:text-zinc-500 font-normal"> · {ch.role}</span>
                                  ) : null}
```


### File: `src/components/AdminUsersApiTab.tsx`

**Edit 64** — in `src/components/AdminUsersApiTab.tsx` replace this block:

```tsx
            <KeyRound className="w-5 h-5 text-[#00A884]" /> Users API
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Every API key users entered in Translate Studio (“Use your own API key”), with its API URL. Keys stay here even
            after a user removes them in the app.
          </p>
        </div>
        <button type="button" onClick={() => void load()} className={btnGhost} disabled={loading}>
```

with:

```tsx
            <KeyRound className="w-5 h-5 text-[#00A884]" /> Users API
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Working API keys users entered in Translate Studio (“Use your own API key”), with their API URL. Keys that only
            gave an error are not listed. Keys stay here even after a user removes them in the app.
          </p>
        </div>
        <button type="button" onClick={() => void load()} className={btnGhost} disabled={loading}>
```


### File: `src/components/ChatLockModal.tsx`

**Edit 65** — in `src/components/ChatLockModal.tsx` replace this block:

```tsx
import { Lock, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';

interface ChatLockModalProps {
  open: boolean;
  mode: 'setup' | 'verify';
```

with:

```tsx
import { Lock, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';

// Turns typed digits into ASCII digits (Urdu/Arabic/Persian keyboards type ۱۲۳ / ١٢٣).
export function normalizePinDigits(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\D/g, '')
    .slice(0, 12);
}

// The PIN box is a text field shown as dots, so the browser does not fill it with the saved
// account password. Earlier the saved password was filled in, its letters were removed, and the
// leftover digits were checked as the PIN ("wrong PIN" even though the user typed nothing wrong).
const MASK_SUPPORTED =
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('-webkit-text-security', 'disc');
const pinInputProps = MASK_SUPPORTED
  ? ({ type: 'text', style: { WebkitTextSecurity: 'disc' } as React.CSSProperties } as const)
  : ({ type: 'password' } as const);

interface ChatLockModalProps {
  open: boolean;
  mode: 'setup' | 'verify';
```

**Edit 66** — in `src/components/ChatLockModal.tsx` replace this block:

```tsx
  subtitle?: string;
  onSuccess: (pin: string) => void;
  onCancel: () => void;
}

export function ChatLockModal({
```

with:

```tsx
  subtitle?: string;
  onSuccess: (pin: string) => void;
  onCancel: () => void;
  /** Setup was opened, but the server says a PIN already exists: ask for that PIN instead. */
  onPinExists?: () => void;
}

export function ChatLockModal({
```

**Edit 67** — in `src/components/ChatLockModal.tsx` replace this block:

```tsx
  subtitle,
  onSuccess,
  onCancel,
}: ChatLockModalProps) {
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
```

with:

```tsx
  subtitle,
  onSuccess,
  onCancel,
  onPinExists,
}: ChatLockModalProps) {
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
```

**Edit 68** — in `src/components/ChatLockModal.tsx` replace this block:

```tsx

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = pin.trim();
    if (!/^\d{4,12}$/.test(cleaned)) {
      setError('Enter a 4 to 12 digit numeric PIN.');
      return;
    }

    if (mode === 'setup' && cleaned !== confirmPin.trim()) {
      setError('PINs do not match.');
      return;
    }
```

with:

```tsx

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const cleaned = normalizePinDigits(pin);
    if (!/^\d{4,12}$/.test(cleaned)) {
      setError('Enter a 4 to 12 digit numeric PIN.');
      return;
    }

    if (mode === 'setup' && cleaned !== normalizePinDigits(confirmPin)) {
      setError('PINs do not match.');
      return;
    }
```

**Edit 69** — in `src/components/ChatLockModal.tsx` replace this block:

```tsx
      }
      onSuccess(cleaned);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid PIN.');
    } finally {
      setSubmitting(false);
    }
```

with:

```tsx
      }
      onSuccess(cleaned);
    } catch (err) {
      const code = (err as { code?: string; payload?: { code?: string } } | null)?.code ||
        (err as { payload?: { code?: string } } | null)?.payload?.code;
      const msg = err instanceof Error ? err.message : 'Invalid PIN.';
      if (mode === 'setup' && (code === 'PIN_EXISTS' || (err as { status?: number } | null)?.status === 409 || /already exists/i.test(msg)) && onPinExists) {
        onPinExists();
        return;
      }
      setError(msg);
    } finally {
      setSubmitting(false);
    }
```

**Edit 70** — in `src/components/ChatLockModal.tsx` replace this block:

```tsx
            </label>
            <input
              id="chat-lock-pin"
              type="password"
              inputMode="numeric"
              pattern="\d*"
              maxLength={12}
              autoFocus
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
              placeholder="••••"
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-sm tracking-widest font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00A884]"
            />
```

with:

```tsx
            </label>
            <input
              id="chat-lock-pin"
              {...pinInputProps}
              name="chat-lock-pin-{mode}"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              data-lpignore="true"
              data-1p-ignore="true"
              data-form-type="other"
              inputMode="numeric"
              maxLength={24}
              autoFocus
              value={pin}
              onChange={(e) => setPin(normalizePinDigits(e.target.value))}
              placeholder="••••"
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-sm tracking-widest font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00A884]"
            />
```

**Edit 71** — in `src/components/ChatLockModal.tsx` replace this block:

```tsx
              </label>
              <input
                id="chat-lock-confirm"
                type="password"
                inputMode="numeric"
                pattern="\d*"
                maxLength={12}
                value={confirmPin}
                onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ''))}
                placeholder="••••"
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-sm tracking-widest font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              />
```

with:

```tsx
              </label>
              <input
                id="chat-lock-confirm"
                {...pinInputProps}
                name="chat-lock-confirm-{mode}"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-lpignore="true"
                data-1p-ignore="true"
                data-form-type="other"
                inputMode="numeric"
                maxLength={24}
                value={confirmPin}
                onChange={(e) => setConfirmPin(normalizePinDigits(e.target.value))}
                placeholder="••••"
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-sm tracking-widest font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              />
```


### File: `src/components/ChatWorkspace.tsx`

**Edit 72** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
  const [openingSavedChat, setOpeningSavedChat] = useState(false);

  const [composerText, setComposerText] = useState('');
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [replyTo, setReplyTo] = useState<EncryptedMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<EncryptedMessage | null>(null);
```

with:

```tsx
  const [openingSavedChat, setOpeningSavedChat] = useState(false);

  const [composerText, setComposerText] = useState('');
  // Send: one tap = one message (double taps while the first send is starting are ignored).
  const sendLockRef = useRef<string | null>(null);
  const composerConsumedRef = useRef(false);
  const peerKeyCheckedAtRef = useRef(new Map<string, number>());
  const peerKeyFetchRef = useRef(new Map<string, Promise<JsonWebKey | null>>());
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [replyTo, setReplyTo] = useState<EncryptedMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<EncryptedMessage | null>(null);
```

**Edit 73** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return activeConversation.peer.publicKeyJwk || null;
    }
    try {
      const keyData = await apiRequest<{ publicKeyJwk?: JsonWebKey }>(
        `/keys/public/${activeConversation.peer.id}`
      );
      if (keyData?.publicKeyJwk) {
        const freshKey = keyData.publicKeyJwk;
        const cached = activeConversation.peer.publicKeyJwk;
        if (!cached || cached.x !== freshKey.x || cached.y !== freshKey.y) {
          const peerId = activeConversation.peer.id;
          setConversations((prev) =>
            prev.map((c) =>
              c.peer.id === peerId
                ? { ...c, peer: { ...c.peer, publicKeyJwk: freshKey } }
                : c
            )
          );
        }
        return freshKey;
      }
    } catch {
      // Fall back to cached conversation peer key if transient network failure
    }
    return activeConversation.peer.publicKeyJwk || null;
  };

  const sendEncryptedTextPayload = async (
    convId: string,
```

with:

```tsx
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return activeConversation.peer.publicKeyJwk || null;
    }
    // The peer key is checked on the server at most every 2 minutes (and when the chat opens), so
    // pressing Send does not wait for a network round trip each time. On a slow network a cached
    // key is used after 2.5 s while the check finishes in the background.
    const peerId = activeConversation.peer.id;
    const cachedKey = activeConversation.peer.publicKeyJwk || null;
    const checkedAt = peerKeyCheckedAtRef.current.get(peerId) || 0;
    if (cachedKey && Date.now() - checkedAt < 120_000) return cachedKey;
    let pending = peerKeyFetchRef.current.get(peerId);
    if (!pending) {
      pending = (async () => {
        try {
          const keyData = await apiRequest<{ publicKeyJwk?: JsonWebKey }>(`/keys/public/${peerId}`);
          if (keyData?.publicKeyJwk) {
            const freshKey = keyData.publicKeyJwk;
            peerKeyCheckedAtRef.current.set(peerId, Date.now());
            if (!cachedKey || cachedKey.x !== freshKey.x || cachedKey.y !== freshKey.y) {
              setConversations((prev) =>
                prev.map((c) =>
                  c.peer.id === peerId
                    ? { ...c, peer: { ...c.peer, publicKeyJwk: freshKey } }
                    : c
                )
              );
            }
            return freshKey;
          }
        } catch {
          // Fall back to cached conversation peer key if transient network failure
        }
        return null;
      })().finally(() => peerKeyFetchRef.current.delete(peerId));
      peerKeyFetchRef.current.set(peerId, pending);
    }
    if (cachedKey) {
      const quick = await Promise.race([
        pending,
        new Promise<undefined>((r) => window.setTimeout(() => r(undefined), 2500)),
      ]);
      return quick || cachedKey;
    }
    return (await pending) || null;
  };
  // Check the peer's key as soon as a chat opens, so the first Send is instant too.
  useEffect(() => {
    if (activeConversation && !activeConversation.isSelfChat && identityKeys) void ensurePeerPublicKey();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeConversation?.id, Boolean(identityKeys)]);

  const sendEncryptedTextPayload = async (
    convId: string,
```

**Edit 74** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConversation || !identityKeys) return;

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      showToast("You're offline. Messages can't be sent right now.", 'error');
```

with:

```tsx
  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConversation || !identityKeys) return;
    const text = composerText.trim();
    const isPlainText = !pendingFile && !editingMsg && Boolean(text);
    const lockKey = pendingFile
      ? `file:${activeConversation.id}:${pendingFile.name}:${pendingFile.size}`
      : `text:${activeConversation.id}:${editingMsg?.id || ''}:${text}`;
    if (sendLockRef.current === lockKey) return; // same message already being sent (double tap)
    sendLockRef.current = lockKey;
    composerConsumedRef.current = false;
    const savedReply = replyTo;
    if (isPlainText) {
      // Clear the box on the first tap so the user sees the send was registered.
      setComposerText('');
      setReplyTo(null);
    }
    try {
      await sendMessageNow();
    } finally {
      if (sendLockRef.current === lockKey) sendLockRef.current = null;
      if (isPlainText && !composerConsumedRef.current) {
        // Not sent (offline, maintenance, no key …): give the text back unless the user typed again.
        setComposerText((cur) => (cur ? cur : text));
        setReplyTo((cur) => cur || savedReply);
      }
    }
  };

  const sendMessageNow = async () => {
    if (!activeConversation || !identityKeys) return;

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      showToast("You're offline. Messages can't be sent right now.", 'error');
```

**Edit 75** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
    const convId = activeConversation.id;
    const replyId = replyTo?.id || null;
    const clientId = crypto.randomUUID();
    setComposerText('');
    setReplyTo(null);
    setEmojiOpen(false);
```

with:

```tsx
    const convId = activeConversation.id;
    const replyId = replyTo?.id || null;
    const clientId = crypto.randomUUID();
    composerConsumedRef.current = true;
    // The bubble is about to show, so the same text may be sent again on purpose from now on.
    sendLockRef.current = null;
    setComposerText('');
    setReplyTo(null);
    setEmojiOpen(false);
```

**Edit 76** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
          pinConfigured = st.hasPin;
          setHasChatLockPin(st.hasPin);
        } catch {
          pinConfigured = false;
        }
      }
      setLockModalState({
```

with:

```tsx
          pinConfigured = st.hasPin;
          setHasChatLockPin(st.hasPin);
        } catch {
          // Do not guess "no PIN" (that opened "Create PIN" and then failed as a wrong PIN).
          showToast('Could not check your Chat Lock PIN. Check your connection and try again.', 'error');
          return;
        }
      }
      setLockModalState({
```

**Edit 77** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
                            >
                              <span className="flex items-center gap-3">
                                <Sparkles className="w-4 h-4 text-[#21C063]" />
                                <span>P2P Buddy (Miko)</span>
                              </span>
                              <span className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                                {buddyPrefs.enabled ? 'ON' : 'OFF'}
```

with:

```tsx
                            >
                              <span className="flex items-center gap-3">
                                <Sparkles className="w-4 h-4 text-[#21C063]" />
                                <span>P2P Buddy</span>
                              </span>
                              <span className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                                {buddyPrefs.enabled ? 'ON' : 'OFF'}
```

**Edit 78** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
                                ) : (
                                  <EyeOff className="w-4 h-4 text-slate-400" />
                                )}
                                {buddyPrefs.hidden ? 'Show Miko' : 'Hide Miko'}
                              </button>
                            )}
                          </>
```

with:

```tsx
                                ) : (
                                  <EyeOff className="w-4 h-4 text-slate-400" />
                                )}
                                {buddyPrefs.hidden ? 'Show Buddy' : 'Hide Buddy'}
                              </button>
                            )}
                          </>
```

**Edit 79** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
                : 'Confirm PIN to Lock Chat'
        }
        onSuccess={(pin) => void handleLockModalSuccess(pin)}
        onCancel={() => setLockModalState((s) => ({ ...s, open: false }))}
      />

```

with:

```tsx
                : 'Confirm PIN to Lock Chat'
        }
        onSuccess={(pin) => void handleLockModalSuccess(pin)}
        onPinExists={() => {
          setHasChatLockPin(true);
          setLockModalState((s) => ({ ...s, mode: 'verify' }));
        }}
        onCancel={() => setLockModalState((s) => ({ ...s, open: false }))}
      />

```

**Edit 80** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
        <button
          type="button"
          onClick={() => setBuddyHidden(false)}
          title="Show P2P Buddy – Miko"
          aria-label="Show P2P Buddy Miko"
          className="fixed bottom-[max(4.85rem,calc(env(safe-area-inset-bottom)+4.3rem))] md:bottom-4 left-3 z-[41] flex items-center gap-1.5 px-2.5 py-1.5 rounded-full ios-glass-pill text-xs font-medium text-slate-700 dark:text-zinc-200 transition-shadow"
        >
          <img
            src="/buddy/avatar.jpg"
            alt="Miko"
            className="w-5 h-5 rounded-full object-cover"
          />
          <span>Show Miko</span>
        </button>
      )}
    </div>
```

with:

```tsx
        <button
          type="button"
          onClick={() => setBuddyHidden(false)}
          title="Show P2P Buddy"
          aria-label="Show P2P Buddy"
          className="fixed bottom-[max(4.85rem,calc(env(safe-area-inset-bottom)+4.3rem))] md:bottom-4 left-3 z-[41] flex items-center gap-1.5 px-2.5 py-1.5 rounded-full ios-glass-pill text-xs font-medium text-slate-700 dark:text-zinc-200 transition-shadow"
        >
          <img
            src="/buddy/avatar.jpg"
            alt="P2P Buddy"
            className="w-5 h-5 rounded-full object-cover"
          />
          <span>Show Buddy</span>
        </button>
      )}
    </div>
```


### File: `src/components/GlassAuthBackdrop.tsx`

**Edit 81** — in `src/components/GlassAuthBackdrop.tsx` replace this block:

```tsx
            <div className="lg-deco lg-deco-1">Hey! Call me when free 📞</div>
            <div className="lg-deco lg-deco-alt lg-deco-2">File received · 2.4 GB ✓✓</div>
            <div className="lg-deco lg-deco-alt lg-deco-3">Encrypted on device 🔒</div>
            <div className="lg-deco lg-deco-4">Miko: Welcome back! ✨</div>
          </>
        )}
      </div>
```

with:

```tsx
            <div className="lg-deco lg-deco-1">Hey! Call me when free 📞</div>
            <div className="lg-deco lg-deco-alt lg-deco-2">File received · 2.4 GB ✓✓</div>
            <div className="lg-deco lg-deco-alt lg-deco-3">Encrypted on device 🔒</div>
            <div className="lg-deco lg-deco-4">Buddy: Welcome back! ✨</div>
          </>
        )}
      </div>
```


### File: `src/components/IosSettingsSheet.tsx`

**Edit 82** — in `src/components/IosSettingsSheet.tsx` replace this block:

```tsx
                </div>
              )}

              {/* P2P Buddy – Miko */}
              {buddyFeatureEnabled && matches('buddy miko 3d companion mate sound activity model redeem code nezuko unlock') && (
                <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                  <button
```

with:

```tsx
                </div>
              )}

              {/* P2P Buddy */}
              {buddyFeatureEnabled && matches('buddy miko 3d companion mate sound activity model redeem code nezuko unlock') && (
                <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                  <button
```

**Edit 83** — in `src/components/IosSettingsSheet.tsx` replace this block:

```tsx
                  >
                    <span className="flex items-center gap-3 text-[15px]">
                      <Sparkles className="w-4 h-4 text-[#21C063]" />
                      P2P Buddy – Miko
                    </span>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
```

with:

```tsx
                  >
                    <span className="flex items-center gap-3 text-[15px]">
                      <Sparkles className="w-4 h-4 text-[#21C063]" />
                      P2P Buddy
                    </span>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
```

**Edit 84** — in `src/components/IosSettingsSheet.tsx` replace this block:

```tsx
                          ) : (
                            <EyeOff className="w-4 h-4 text-slate-400" />
                          )}
                          {buddyPrefs.hidden ? 'Show Miko on screen' : 'Hide Miko on screen'}
                        </span>
                        <span className="text-xs text-slate-500 dark:text-zinc-400">
                          {buddyPrefs.hidden ? 'Hidden' : 'Visible'}
```

with:

```tsx
                          ) : (
                            <EyeOff className="w-4 h-4 text-slate-400" />
                          )}
                          {buddyPrefs.hidden ? 'Show Buddy on screen' : 'Hide Buddy on screen'}
                        </span>
                        <span className="text-xs text-slate-500 dark:text-zinc-400">
                          {buddyPrefs.hidden ? 'Hidden' : 'Visible'}
```


### File: `src/components/IosYouTab.tsx`

**Edit 85** — in `src/components/IosYouTab.tsx` replace this block:

```tsx
                >
                  <span className="flex items-center gap-3 text-[15px] font-medium text-slate-900 dark:text-white">
                    <Sparkles className="w-4 h-4 text-[#21C063]" />
                    P2P Buddy – Miko
                  </span>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
```

with:

```tsx
                >
                  <span className="flex items-center gap-3 text-[15px] font-medium text-slate-900 dark:text-white">
                    <Sparkles className="w-4 h-4 text-[#21C063]" />
                    P2P Buddy
                  </span>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
```


### File: `src/components/MateBuddy3D.tsx`

**Edit 86** — in `src/components/MateBuddy3D.tsx` replace this block:

```tsx
 */
import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import * as THREE from 'three';
import { isPerfLite, shouldYieldToScroll } from '../lib/perf.ts';
import { loadMateAvatar, MATE_TARGET_HEIGHT, type MateAvatar } from '../lib/mate/mateAvatar.ts';
import {
  bindMateClip,
```

with:

```tsx
 */
import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import * as THREE from 'three';
import { isPerfLite, isWeakDevice, shouldYieldToScroll } from '../lib/perf.ts';
import { loadMateAvatar, MATE_TARGET_HEIGHT, type MateAvatar } from '../lib/mate/mateAvatar.ts';
import {
  bindMateClip,
```

**Edit 87** — in `src/components/MateBuddy3D.tsx` replace this block:

```tsx
    let renderer: THREE.WebGLRenderer | null = null;
    const isSoftwareGl = detectSoftwareWebGL();
    const liteGl = isPerfLite();

    try {
      renderer = new THREE.WebGLRenderer({
        alpha: true,
        premultipliedAlpha: false,
        antialias: !isSoftwareGl && !liteGl,
        powerPreference: 'high-performance',
      });
    } catch {
```

with:

```tsx
    let renderer: THREE.WebGLRenderer | null = null;
    const isSoftwareGl = detectSoftwareWebGL();
    const liteGl = isPerfLite();
    // Weak phones (3–4 GB RAM, 4 cores): no antialiasing, 1x pixels, 30 fps. On a small buddy this
    // looks the same but uses about half the GPU time, so chats and scrolling stay smooth.
    const weakGl = liteGl || isWeakDevice();

    try {
      renderer = new THREE.WebGLRenderer({
        alpha: true,
        premultipliedAlpha: false,
        antialias: !isSoftwareGl && !weakGl,
        powerPreference: 'high-performance',
      });
    } catch {
```

**Edit 88** — in `src/components/MateBuddy3D.tsx` replace this block:

```tsx
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    const maxDpr = window.innerWidth < 640 ? 1.25 : 1.5;
    renderer.setPixelRatio(isSoftwareGl || liteGl ? 1 : Math.min(window.devicePixelRatio || 1, maxDpr));
    renderer.domElement.style.cssText = 'width:100%;height:100%;display:block;pointer-events:none';
    container.innerHTML = '';
    container.appendChild(renderer.domElement);
```

with:

```tsx
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    const maxDpr = window.innerWidth < 640 ? 1.25 : 1.5;
    renderer.setPixelRatio(isSoftwareGl || weakGl ? 1 : Math.min(window.devicePixelRatio || 1, maxDpr));
    renderer.domElement.style.cssText = 'width:100%;height:100%;display:block;pointer-events:none';
    container.innerHTML = '';
    container.appendChild(renderer.domElement);
```

**Edit 89** — in `src/components/MateBuddy3D.tsx` replace this block:

```tsx
        return;
      }
      if (!isSoftwareGl && typeof ts === 'number') {
        if (ts - lastFrameTs < (isPerfLite() ? 30 : 10)) {
          frameId = requestAnimationFrame(tick);
          return;
        }
```

with:

```tsx
        return;
      }
      if (!isSoftwareGl && typeof ts === 'number') {
        // 30 fps on weak phones; at most ~70 fps elsewhere (no extra battery use on 120 Hz screens).
        if (ts - lastFrameTs < (weakGl || isPerfLite() ? 30 : 14)) {
          frameId = requestAnimationFrame(tick);
          return;
        }
```


### File: `src/components/P2PBuddyChitanda.tsx`

**Edit 90** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
  return 'night';
}

function getViewportBounds(spriteW: number, spriteH: number) {
  const vv = window.visualViewport;
  const vw = vv ? vv.width : window.innerWidth;
```

with:

```tsx
  return 'night';
}

/** Top edge of the bottom tab bar (phone layout), cached for 500 ms. null = no bottom tab bar. */
let dockTopCache = { at: 0, top: null as number | null };
function getBottomDockTop(vh: number): number | null {
  const now = Date.now();
  if (now - dockTopCache.at < 500) return dockTopCache.top;
  let top: number | null = null;
  const el = document.querySelector('[role="tablist"][aria-label="Primary navigation"]');
  if (el) {
    const r = el.getBoundingClientRect();
    // Only a horizontal bar at the bottom (not the desktop side bar).
    if (r.width > r.height * 2 && r.height >= 30 && r.top > vh * 0.6 && r.top < vh) top = r.top;
  }
  dockTopCache = { at: now, top };
  return top;
}

function getViewportBounds(spriteW: number, spriteH: number) {
  const vv = window.visualViewport;
  const vw = vv ? vv.width : window.innerWidth;
```

**Edit 91** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
  const minX = offsetLeft + 4;
  const maxX = Math.max(minX + 8, offsetLeft + vw - spriteW - 4);
  const minY = offsetTop + 56;
  const maxY = Math.max(minY + 12, offsetTop + vh - spriteH - 12);
  return { vw, vh, offsetLeft, offsetTop, minX, maxX, minY, maxY };
}

```

with:

```tsx
  const minX = offsetLeft + 4;
  const maxX = Math.max(minX + 8, offsetLeft + vw - spriteW - 4);
  const minY = offsetTop + 56;
  let maxY = Math.max(minY + 12, offsetTop + vh - spriteH - 12);
  // The floor is the top of the bottom tab bar: she never stands on the Translate/Calls/Chats/You
  // buttons (she can still sit ON the bar as a perch).
  const dockTop = getBottomDockTop(window.innerHeight);
  if (dockTop !== null) maxY = Math.max(minY + 12, Math.min(maxY, dockTop - spriteH * 0.95 - 2));
  return { vw, vh, offsetLeft, offsetTop, minX, maxX, minY, maxY };
}

```

**Edit 92** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
  const emotePlaylistRef = useRef<string[]>([]);
  const [wheel, setWheel] = useState<{ x: number; y: number; items: { id: string; label: string }[] } | null>(null);
  const wheelOpenRef = useRef(false);
  wheelOpenRef.current = Boolean(wheel);
  const wheelRef = useRef<EmoteWheelHandle | null>(null);
  // Seated animation picked from the wheel: played once the buddy sits on the perch it walks to.
```

with:

```tsx
  const emotePlaylistRef = useRef<string[]>([]);
  const [wheel, setWheel] = useState<{ x: number; y: number; items: { id: string; label: string }[] } | null>(null);
  const wheelOpenRef = useRef(false);
  /** Until when an animation the user picked is playing (she is never moved aside during it). */
  const userEmoteUntilRef = useRef(0);
  wheelOpenRef.current = Boolean(wheel);
  const wheelRef = useRef<EmoteWheelHandle | null>(null);
  // Seated animation picked from the wheel: played once the buddy sits on the perch it walks to.
```

**Edit 93** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
      const minMs = fromUser ? 5000 : 3600;
      const clipMs = Math.max(400, meta.duration * 1000);
      const durMs = Math.min(fromUser ? 24000 : 16000, clipMs * Math.max(1, Math.ceil(minMs / clipMs)));
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      if (meta.seated) {
        if (s.behavior === 'ledgeSit') {
```

with:

```tsx
      const minMs = fromUser ? 5000 : 3600;
      const clipMs = Math.max(400, meta.duration * 1000);
      const durMs = Math.min(fromUser ? 24000 : 16000, clipMs * Math.max(1, Math.ceil(minMs / clipMs)));
      if (fromUser) userEmoteUntilRef.current = now + durMs + 1500;
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      if (meta.seated) {
        if (s.behavior === 'ledgeSit') {
```

**Edit 94** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
      aiAbortRef.current = ctrl;

      try {
        const res = await apiRequest<{ line: string; emotion: BuddyEmotion }>('/buddy/react', {
          method: 'POST',
          signal: ctrl.signal,
          body: JSON.stringify({
```

with:

```tsx
      aiAbortRef.current = ctrl;

      try {
        const res = await apiRequest<{ line: string; emotion: BuddyEmotion; unavailable?: boolean }>('/buddy/react', {
          method: 'POST',
          signal: ctrl.signal,
          body: JSON.stringify({
```

**Edit 95** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
            petCount: petCountSnapshot ?? prefsRef.current.petCount,
          }),
        });
        if (!res?.line) return;
        const emotion = res.emotion || 'love';
        const vis = mapEmotionToVisual(emotion);
```

with:

```tsx
            petCount: petCountSnapshot ?? prefsRef.current.petCount,
          }),
        });
        if (res?.unavailable) {
          aiCooldownUntilRef.current = Date.now() + 10 * 60_000;
          return;
        }
        if (!res?.line) return;
        const emotion = res.emotion || 'love';
        const vis = mapEmotionToVisual(emotion);
```

**Edit 96** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
        const msg = err instanceof Error ? err.message.toLowerCase() : '';
        if (msg.includes('quota') || msg.includes('resting') || msg.includes('429') || msg.includes('too many')) {
          aiCooldownUntilRef.current = Date.now() + 90_000;
        }
      }
    },
```

with:

```tsx
        const msg = err instanceof Error ? err.message.toLowerCase() : '';
        if (msg.includes('quota') || msg.includes('resting') || msg.includes('429') || msg.includes('too many')) {
          aiCooldownUntilRef.current = Date.now() + 90_000;
        } else if (msg.includes('turned off') || msg.includes('403')) {
          aiCooldownUntilRef.current = Date.now() + 10 * 60_000;
        }
      }
    },
```

**Edit 97** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
    let lastTs = performance.now();
    let sleepTick = 0;
    let disposed = false;

    /** Walk to a visible perch and sit there (optionally to nap). False = no perch on screen. */
    const goToPerch = (sleep: boolean): boolean => {
```

with:

```tsx
    let lastTs = performance.now();
    let sleepTick = 0;
    let disposed = false;
    let lastAvoidCheckAt = 0;

    /**
     * True when the buddy's body at (x, y) would cover a button, link, input or tab of the page
     * (e.g. Pause/Stop on the Translate page). Samples 3×3 points of the body with
     * elementsFromPoint (skips the buddy itself). Cheap: only runs about once a second at rest.
     */
    const AVOID_SELECTOR =
      'button, a[href], input, select, textarea, label, summary, [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="link"], [contenteditable="true"]';
    const coversControl = (x: number, y: number): boolean => {
      const s = simRef.current;
      const top = y + Math.max(0.12, Math.min(0.5, sitTopRatioRef.current)) * s.spriteH;
      const bottom = y + s.spriteH * 0.92;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      for (const fy of [0, 0.5, 1]) {
        for (const fx of [0.28, 0.5, 0.72]) {
          const px = x + s.spriteW * fx;
          const py = top + (bottom - top) * fy;
          if (px < 1 || py < 1 || px > vw - 1 || py > vh - 1) continue;
          const stack = document.elementsFromPoint(px, py);
          for (const el of stack) {
            if (containerRef.current && containerRef.current.contains(el)) continue;
            if ((el as HTMLElement).closest?.('[data-buddy-ui="true"]')) break;
            if ((el as HTMLElement).closest?.(AVOID_SELECTOR)) return true;
            break; // only the top-most page element counts
          }
        }
      }
      return false;
    };

    /** Nearest spot (same height first, then a bit higher/lower) where no control is covered. */
    const findFreeSpot = (b: ReturnType<typeof getViewportBounds>): { x: number; y: number } | null => {
      const s = simRef.current;
      const dxs = [40, -40, 80, -80, 120, -120, 170, -170, 230, -230, 300, -300];
      const dys = [0, -70, 70, -140, -210];
      for (const dy of dys) {
        const y = Math.max(b.minY, Math.min(b.maxY, s.y + dy));
        for (const dx of dxs) {
          const x = Math.max(b.minX, Math.min(b.maxX, s.x + dx));
          if (Math.abs(x - s.x) < 20 && Math.abs(y - s.y) < 20) continue;
          if (!coversControl(x, y)) return { x, y };
        }
      }
      return null;
    };

    /** Walk to a visible perch and sit there (optionally to nap). False = no perch on screen. */
    const goToPerch = (sleep: boolean): boolean => {
```

**Edit 98** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
      if (roll < wanderBias) {
        const maxDx = Math.min(280, (bounds.maxX - bounds.minX) * 0.7);
        const maxDy = Math.min(180, (bounds.maxY - bounds.minY) * 0.55);
        s.targetX = Math.max(bounds.minX, Math.min(bounds.maxX, s.x + (Math.random() * 2 - 1) * maxDx));
        s.targetY = Math.max(bounds.minY, Math.min(bounds.maxY, s.y + (Math.random() * 2 - 1) * maxDy));
        setBehaviorState('walk', 3000 + Math.random() * 2600);
      } else if (roll < wanderBias + 0.1) {
        s.targetX =
          s.x > (bounds.minX + bounds.maxX) / 2
            ? bounds.minX + Math.random() * 80
            : bounds.maxX - Math.random() * 80;
        s.targetY = Math.max(bounds.minY, Math.min(bounds.maxY, bounds.maxY - Math.random() * 140));
        setBehaviorState('walk', 3200 + Math.random() * 1600);
      } else if (roll < 0.56) {
        s.peekSide = Math.random() < 0.5 ? 'left' : 'right';
```

with:

```tsx
      if (roll < wanderBias) {
        const maxDx = Math.min(280, (bounds.maxX - bounds.minX) * 0.7);
        const maxDy = Math.min(180, (bounds.maxY - bounds.minY) * 0.55);
        // Prefer a spot where she does not stand on a button (up to 6 tries).
        for (let i = 0; i < 6; i++) {
          s.targetX = Math.max(bounds.minX, Math.min(bounds.maxX, s.x + (Math.random() * 2 - 1) * maxDx));
          s.targetY = Math.max(bounds.minY, Math.min(bounds.maxY, s.y + (Math.random() * 2 - 1) * maxDy));
          if (!coversControl(s.targetX, s.targetY)) break;
        }
        setBehaviorState('walk', 3000 + Math.random() * 2600);
      } else if (roll < wanderBias + 0.1) {
        s.targetX =
          s.x > (bounds.minX + bounds.maxX) / 2
            ? bounds.minX + Math.random() * 80
            : bounds.maxX - Math.random() * 80;
        for (let i = 0; i < 6; i++) {
          s.targetY = Math.max(bounds.minY, Math.min(bounds.maxY, bounds.maxY - Math.random() * 140));
          if (!coversControl(s.targetX, s.targetY)) break;
        }
        setBehaviorState('walk', 3200 + Math.random() * 1600);
      } else if (roll < 0.56) {
        s.peekSide = Math.random() < 0.5 ? 'left' : 'right';
```

**Edit 99** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
          }
        }

        if (!s.falling && s.behavior !== 'ledgeSit' && s.behavior !== 'climb' && now >= s.stateUntil) {
          if (s.behavior === 'yawn') {
            // Naps happen only while sitting on a perch — never lying in the middle of the screen.
```

with:

```tsx
          }
        }

        // Never rest on top of a button / input (e.g. Translate page Pause/Stop): step aside.
        // Not right after the user dragged or tapped her, and never on the chat box perch
        // (sitting on the message box is the designed spot).
        if (
          !s.falling &&
          now - lastAvoidCheckAt > 600 &&
          now - s.lastInteractionAt > 5000 &&
          !miniGameRef.current.active &&
          !wheelOpenRef.current &&
          now >= userEmoteUntilRef.current &&
          (s.behavior === 'idle' ||
            s.behavior === 'sit' ||
            s.behavior === 'sleep' ||
            s.behavior === 'yawn' ||
            s.behavior === 'curious' ||
            (s.behavior === 'edgePeek' && Math.abs(s.targetX - s.x) < 10 && Math.abs(s.targetY - s.y) < 10) ||
            s.behavior === 'wave' ||
            s.behavior === 'excited' ||
            s.behavior === 'emotion' ||
            (s.behavior === 'emote' && !(s.emoteMove > 0)) ||
            // The chat box and the tab bar are designed seats (legs hang over their edge).
            (s.behavior === 'ledgeSit' && s.perchKind !== 'composer' && s.perchKind !== 'dock'))
        ) {
          lastAvoidCheckAt = now;
          if (coversControl(s.x, s.y)) {
            if (s.behavior === 'ledgeSit') {
              leavePerch();
            } else {
              const spot = findFreeSpot(bounds);
              if (spot) {
                s.targetX = spot.x;
                s.targetY = spot.y;
                setBehaviorState('walk', 2600);
              }
            }
          }
        }

        if (!s.falling && s.behavior !== 'ledgeSit' && s.behavior !== 'climb' && now >= s.stateUntil) {
          if (s.behavior === 'yawn') {
            // Naps happen only while sitting on a perch — never lying in the middle of the screen.
```

**Edit 100** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx

      {miniGame.active && (
        <div className="pointer-events-none fixed top-16 left-1/2 -translate-x-1/2 z-50 px-3.5 py-1.5 rounded-xl bg-white/95 dark:bg-[#202C33]/95 border border-slate-200 dark:border-slate-700 shadow-lg text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-3 tabular-nums">
          <span>Catch Miko</span>
          <span className="text-[#00A884]">Score: {miniGame.score}</span>
          <span className="text-slate-500 dark:text-slate-400">{miniGame.secondsLeft}s</span>
        </div>
```

with:

```tsx

      {miniGame.active && (
        <div className="pointer-events-none fixed top-16 left-1/2 -translate-x-1/2 z-50 px-3.5 py-1.5 rounded-xl bg-white/95 dark:bg-[#202C33]/95 border border-slate-200 dark:border-slate-700 shadow-lg text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-3 tabular-nums">
          <span>Catch Buddy</span>
          <span className="text-[#00A884]">Score: {miniGame.score}</span>
          <span className="text-slate-500 dark:text-slate-400">{miniGame.secondsLeft}s</span>
        </div>
```

**Edit 101** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
          role="button"
          data-no-tab-swipe="true"
          tabIndex={0}
          aria-label="Miko — tap, pet her head, drag her around, or long-press (triple-click on PC) for animations"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMoveOnBuddy}
          onPointerUp={finishPointerInteraction}
```

with:

```tsx
          role="button"
          data-no-tab-swipe="true"
          tabIndex={0}
          aria-label="Buddy — tap, pet, drag around, or long-press (triple-click on PC) for animations"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMoveOnBuddy}
          onPointerUp={finishPointerInteraction}
```


### File: `src/context/AuthContext.tsx`

**Edit 102** — in `src/context/AuthContext.tsx` replace this block:

```tsx
      ]);

      const [authPub, vault] = await Promise.all([
        apiRequest<{ publicKeyJwk?: JsonWebKey; fingerprint?: string }>(`/keys/public/${userId}`).catch(
          () => null
        ),
        restoreVaultKeys(userId),
```

with:

```tsx
      ]);

      const [authPub, vault] = await Promise.all([
        apiRequest<{ publicKeyJwk?: JsonWebKey | null; fingerprint?: string | null }>(`/keys/public/${userId}?optional=1`).catch(
          () => null
        ),
        restoreVaultKeys(userId),
```


### File: `src/lib/perf.ts`

**Edit 103** — in `src/lib/perf.ts` replace this block:

```ts
  return staticClass === 'potato';
}

/** True when Liquid Glass "Auto" should stay off on this device. */
export function isWeakForGlass(): boolean {
  return staticClass === 'potato' || staticClass === 'weak';
```

with:

```ts
  return staticClass === 'potato';
}

/**
 * True on weak or potato hardware (for example 3–4 GB RAM phones a few years old). Used by heavy
 * parts like the 3D buddy to run at 30 fps without antialiasing. It never changes the look of
 * the UI (that is only isPerfLite / Liquid Glass).
 */
export function isWeakDevice(): boolean {
  return staticClass === 'potato' || staticClass === 'weak';
}

/** True when Liquid Glass "Auto" should stay off on this device. */
export function isWeakForGlass(): boolean {
  return staticClass === 'potato' || staticClass === 'weak';
```


### File: `src/pages/AdminDashboardPage.tsx`

**Edit 104** — in `src/pages/AdminDashboardPage.tsx` replace this block:

```tsx
      },
      {
        key: 'p2pBuddyEnabled',
        label: 'P2P Buddy – Miko (Beta)',
        hint: 'Enable the interactive 3D animated Miko companion and Groq AI chat inside p2p chats for users.',
      },
      {
        key: 'mikoVoiceEnabled',
```

with:

```tsx
      },
      {
        key: 'p2pBuddyEnabled',
        label: 'P2P Buddy (Beta)',
        hint: 'Enable the interactive 3D animated buddies and Groq AI chat inside p2p chats for users.',
      },
      {
        key: 'mikoVoiceEnabled',
```

**Edit 105** — in `src/pages/AdminDashboardPage.tsx` replace this block:

```tsx
      );
      setSettingsForm(res.platformSettings);
      showToast(
        nextVal ? 'P2P Buddy – Miko (Beta) turned ON.' : 'P2P Buddy – Miko (Beta) turned OFF.',
        'success'
      );
      await loadAll();
```

with:

```tsx
      );
      setSettingsForm(res.platformSettings);
      showToast(
        nextVal ? 'P2P Buddy (Beta) turned ON.' : 'P2P Buddy (Beta) turned OFF.',
        'success'
      );
      await loadAll();
```

**Edit 106** — in `src/pages/AdminDashboardPage.tsx` replace this block:

```tsx
              <div className="flex items-center gap-3 min-w-0">
                <img
                  src="/buddy/avatar.jpg"
                  alt="Miko"
                  className="w-11 h-11 object-cover shrink-0 rounded-xl bg-slate-50 dark:bg-[#202C33]"
                />
                <div className="min-w-0 space-y-0.5">
                  <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                    P2P Buddy – Miko
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Beta feature · Live 3D companion &amp; AI chat inside p2p chats
```

with:

```tsx
              <div className="flex items-center gap-3 min-w-0">
                <img
                  src="/buddy/avatar.jpg"
                  alt="P2P Buddy"
                  className="w-11 h-11 object-cover shrink-0 rounded-xl bg-slate-50 dark:bg-[#202C33]"
                />
                <div className="min-w-0 space-y-0.5">
                  <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                    P2P Buddy
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Beta feature · Live 3D companion &amp; AI chat inside p2p chats
```

**Edit 107** — in `src/pages/AdminDashboardPage.tsx` replace this block:

```tsx
                <AdminSwitch
                  checked={Boolean(settingsForm.p2pBuddyEnabled)}
                  disabled={savingQuickBuddy}
                  ariaLabel="Toggle P2P Buddy Miko Beta"
                  onChange={handleToggleQuickBuddy}
                />
              </div>
```

with:

```tsx
                <AdminSwitch
                  checked={Boolean(settingsForm.p2pBuddyEnabled)}
                  disabled={savingQuickBuddy}
                  ariaLabel="Toggle P2P Buddy Beta"
                  onChange={handleToggleQuickBuddy}
                />
              </div>
```


### File: `server/epub.ts`

**Edit 108** — in `server/epub.ts` replace this block:

```ts

  const styleBlock =
    mode === 'bilingual'
      ? `<style type="text/css">.p2p-bilingual-tr{margin-top:0.35em;margin-bottom:0.95em;padding-left:0.65em;border-left:2px solid #00A884;opacity:0.95;}${
          dir === 'rtl'
            ? '.p2p-bilingual-tr{padding-left:0;padding-right:0.65em;border-left:none;border-right:2px solid #00A884;}'
            : ''
        }${rtlRule}</style>`
      : `<style type="text/css">${rtlRule}</style>`;

  let out = html.replace(/<html\b([^>]*)>/i, (_full, attrs: string) => {
```

with:

```ts

  const styleBlock =
    mode === 'bilingual'
      ? // No border or opacity on the translation: a side line looked like a line drawn on the text in
        // many readers, and opacity on every paragraph is slow on weak phones. Spacing alone separates them.
        `<style type="text/css">.p2p-bilingual-tr{margin-top:0.3em;margin-bottom:1em;}span.p2p-bilingual-tr{display:block;margin:0.2em 0 0;}${rtlRule}</style>`
      : `<style type="text/css">${rtlRule}</style>`;

  let out = html.replace(/<html\b([^>]*)>/i, (_full, attrs: string) => {
```

**Edit 109** — in `server/epub.ts` replace this block:

```ts
            const isInlineSeg = seg.tagName === 'span';
            // list items / table cells: a <p> after </li> or </td> would break the list or table
            // (an EPUB table of contents is an <ol> of <li>), so the translation goes inside
            const isCellLike = ['li', 'td', 'th', 'dt', 'dd', 'caption'].includes(seg.tagName);
            const trTag = isInlineSeg || isCellLike ? 'span' : seg.tagName.startsWith('h') ? seg.tagName : 'p';
            const trOpen = `<${trTag} class="p2p-bilingual-tr" lang="${bcp47}" xml:lang="${bcp47}" dir="${dir}">`;
            replacement = isCellLike
              ? `${seg.openTag}${seg.sourceHtml}<br/>${trOpen}${trHtml}</${trTag}>${seg.closeTag}`
```

with:

```ts
            const isInlineSeg = seg.tagName === 'span';
            // list items / table cells: a <p> after </li> or </td> would break the list or table
            // (an EPUB table of contents is an <ol> of <li>), so the translation goes inside
            // headings too: a second <hN> after the original put the book's heading rule (border-bottom /
            // <hr>-like line) between the two titles, so it looked like a line drawn over the translation.
            const isCellLike = ['li', 'td', 'th', 'dt', 'dd', 'caption', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(seg.tagName);
            const trTag = isInlineSeg || isCellLike ? 'span' : 'p';
            const trOpen = `<${trTag} class="p2p-bilingual-tr" lang="${bcp47}" xml:lang="${bcp47}" dir="${dir}">`;
            replacement = isCellLike
              ? `${seg.openTag}${seg.sourceHtml}<br/>${trOpen}${trHtml}</${trTag}>${seg.closeTag}`
```


### File: `server/translateEngineConfig.ts`

**Edit 110** — in `server/translateEngineConfig.ts` replace this block:

```ts
import { platformSettings } from '../src/db/schema.ts';
import { persistPlatformSettingKeyToCloudBg } from './cloudSync.ts';
import { type SupportedLanguage } from './epub.ts';

export type ConfigurableEngine = 'pro' | 'lite_pro' | 'spitze' | 'bunny' | 'poop' | 'nova';

```

with:

```ts
import { platformSettings } from '../src/db/schema.ts';
import { persistPlatformSettingKeyToCloudBg } from './cloudSync.ts';
import { type SupportedLanguage } from './epub.ts';
import { getTargetStyleGuide } from './translationStyle.ts';

export type ConfigurableEngine = 'pro' | 'lite_pro' | 'spitze' | 'bunny' | 'poop' | 'nova';

```

**Edit 111** — in `server/translateEngineConfig.ts` replace this block:

```ts
    case 'Urdu':
      return [
        'HONORIFICS PRESERVATION RULE (MANDATORY):',
        '- Preserve light-novel/Japanese honorifics naturally attached to character names using clean Urdu transliteration with hyphen or space:',
        '  -san -> سان (e.g. رِن-سان)',
        '  -chan -> چان (e.g. میساکی-چان)',
        '  -kun -> کُن (e.g. ہارُوکی-کُن)',
        '  -sama -> ساما (e.g. شینونومے-ساما)',
        '  -senpai -> سینپائی (e.g. تاکاگی-سینپائی)',
        '  -kouhai -> کوہائی',
        '  sensei -> سینسے (e.g. کوروکاوا-سینسے)',
        '  -dono -> دونو',
        '- NEVER erase, skip, or overly Westernize honorifics like "-san", "-kun", "-chan", "-sama", "-senpai", "sensei", or "-dono".',
        'URDU LITERARY & RTL RULES:',
        '- Write fluent, natural, expressive literary Urdu (اردو ادب) with proper Urdu punctuation (۔ ، ؟ !).',
        '- Do NOT drop dialogue nuance, emotional tone, or speaker voice.',
      ].join('\n');
    case 'Hindi':
      return [
```

with:

```ts
    case 'Urdu':
      return [
        'HONORIFICS PRESERVATION RULE (MANDATORY):',
        '- Keep light-novel/Japanese honorifics on character names, always joined with a hyphen in Urdu script:',
        '  -san -> سان (e.g. رن-سان)',
        '  -chan -> چان (e.g. میساکی-چان)',
        '  -kun -> کن (e.g. ہاروکی-کن)',
        '  -sama -> ساما (e.g. شینونومے-ساما)',
        '  -senpai -> سینپائی (e.g. تاکاگی-سینپائی)',
        '  -kouhai -> کوہائی',
        '  sensei -> سینسے (e.g. کوروکاوا-سینسے)',
        '  -dono -> دونو',
        '- NEVER erase, skip, or Westernize honorifics, never write them in English letters, never use سینسی/کون/صاحب.',
        '- Do NOT drop dialogue nuance, emotional tone, or speaker voice. Proper Urdu punctuation (۔ ، ؟ !).',
      ].join('\n');
    case 'Hindi':
      return [
```

**Edit 112** — in `server/translateEngineConfig.ts` replace this block:

```ts
      '   the original is polite. Keep each character\'s speech style consistent: German du/Sie, French tu/vous, Urdu/Hindi tum/aap.',
      '6. Keep every number, name, URL, quote, and nuance faithfully. No translator notes or commentary.',
      '7. Language-specific style:',
      '   Urdu: natural fluent Urdu (اردو), proper Urdu punctuation and full stop "۔".',
      '   Hindi: everyday Devanagari Hindi, not overly Sanskritised.',
      '   German: „…“ quotation marks (the closing mark is “, never a plain "). French: « … » with correct spacing before ! ? : ;',
      '   {{targetLanguage}}: idiomatic, smooth prose.',
    ].join('\n');
  }
```

with:

```ts
      '   the original is polite. Keep each character\'s speech style consistent: German du/Sie, French tu/vous, Urdu/Hindi tum/aap.',
      '6. Keep every number, name, URL, quote, and nuance faithfully. No translator notes or commentary.',
      '7. Language-specific style:',
      '   Urdu: modern Pakistani Urdu with everyday English words written in Urdu script (see URDU HOUSE STYLE), full stop "۔".',
      '   Hindi: everyday Devanagari Hindi, not overly Sanskritised.',
      '   German: „…“ quotation marks (the closing mark is “, never a plain "). French: « … » with correct spacing before ! ? : ;',
      '   English: published light-novel quality (Yen Press / Seven Seas level), honorifics kept.',
      '   {{targetLanguage}}: idiomatic, smooth prose.',
    ].join('\n');
  }
```

**Edit 113** — in `server/translateEngineConfig.ts` replace this block:

```ts
      params.glossaryText || 'none',
    ].join('\n');

    if (hasGlossaryPlaceholder) {
      return `${filledPrompt}\n${lockedRule8}`;
    }

    return `${filledPrompt}\n${lockedRule8}\n${lockedGlossary}`;
  }

  // Gemini (pro, lite_pro) and Groq (spitze), DeepSeek (bunny)
```

with:

```ts
      params.glossaryText || 'none',
    ].join('\n');

    // Publisher-grade house style of the target language (locked, so a custom admin prompt still gets it).
    const houseStyle = `\n${getTargetStyleGuide(params.targetLanguage)}`;

    if (hasGlossaryPlaceholder) {
      return `${filledPrompt}\n${lockedRule8}\n${houseStyle}`;
    }

    return `${filledPrompt}\n${lockedRule8}\n${houseStyle}\n${lockedGlossary}`;
  }

  // Gemini (pro, lite_pro) and Groq (spitze), DeepSeek (bunny)
```

**Edit 114** — in `server/translateEngineConfig.ts` replace this block:

```ts
    '- Keep character names, honorifics, and terms strictly consistent with the Book Context & Glossary.',
  ].join('\n\n');

  return [filledPrompt, lockedFormatting].join('\n\n');
}

export function getEngineConfig(tier: ConfigurableEngine): EngineConfig {
```

with:

```ts
    '- Keep character names, honorifics, and terms strictly consistent with the Book Context & Glossary.',
  ].join('\n\n');

  return [filledPrompt, getTargetStyleGuide(params.targetLanguage), lockedFormatting].join('\n\n');
}

export function getEngineConfig(tier: ConfigurableEngine): EngineConfig {
```

**Edit 115** — in `server/translateEngineConfig.ts` replace this block:

```ts
      (r) =>
        r.key.startsWith(CONFIG_PREFIX) ||
        r.key.startsWith('translate_custom_engine_') ||
        r.key === 'translate_custom_engines_index'
    );

    if (relevant.length > 0) {
```

with:

```ts
      (r) =>
        r.key.startsWith(CONFIG_PREFIX) ||
        r.key.startsWith('translate_custom_engine_') ||
        r.key === 'translate_custom_engines_index' ||
        r.key === BOOK_BRAIN_MODEL_KEY
    );

    if (relevant.length > 0) {
```

**Edit 116** — in `server/translateEngineConfig.ts` replace this block:

```ts
    }

    configCache.clear();
  } catch (err) {
    console.warn('[translateEngineConfig] Cloud SQL refresh failed:', err);
  }
}
```

with:

```ts
    }

    configCache.clear();
    bookBrainModelCache = null;
  } catch (err) {
    console.warn('[translateEngineConfig] Cloud SQL refresh failed:', err);
  }
}

// --------------------------------------------------------------------------
// Optional Book Brain model (admin): a separate, stronger engine/model used ONLY for the one-time
// book analysis. Empty engine = automatic (the job's own engine / own key runs Book Brain, as before).
// Stored as JSON in platform_settings (no schema change).
// --------------------------------------------------------------------------

export const BOOK_BRAIN_MODEL_KEY = 'book_brain_model_cfg';

export interface BookBrainModelConfig {
  /** '' = automatic. Otherwise a built-in tier (pro, lite_pro, spitze, bunny, poop, nova) or a custom engine id. */
  engine: string;
  /** Optional model id override (custom engines only); '' = the engine's own model. */
  model: string;
  /** How much of the book the analysis reads: auto = large with a medium retry. */
  size: 'auto' | 'small' | 'medium' | 'large';
  updatedAt: string | null;
  updatedBy: string | null;
}

const BOOK_BRAIN_BUILTINS = ['pro', 'lite_pro', 'spitze', 'bunny', 'poop', 'nova'];
let bookBrainModelCache: BookBrainModelConfig | null = null;

function defaultBookBrainModelConfig(): BookBrainModelConfig {
  return { engine: '', model: '', size: 'auto', updatedAt: null, updatedBy: null };
}

export function getBookBrainModelConfig(): BookBrainModelConfig {
  if (bookBrainModelCache) return bookBrainModelCache;
  const out = defaultBookBrainModelConfig();
  try {
    const row = db.prepare('SELECT value FROM platform_settings WHERE key = ?').get(BOOK_BRAIN_MODEL_KEY) as
      | { value?: string }
      | undefined;
    if (row?.value) {
      const p = JSON.parse(row.value) as Partial<BookBrainModelConfig>;
      out.engine = typeof p.engine === 'string' ? p.engine.trim() : '';
      out.model = typeof p.model === 'string' ? p.model.trim() : '';
      out.size = p.size === 'small' || p.size === 'medium' || p.size === 'large' ? p.size : 'auto';
      out.updatedAt = typeof p.updatedAt === 'string' ? p.updatedAt : null;
      out.updatedBy = typeof p.updatedBy === 'string' ? p.updatedBy : null;
    }
  } catch {
    // Broken JSON: behave as "automatic".
  }
  bookBrainModelCache = out;
  return out;
}

export function saveBookBrainModelConfig(
  partial: { engine?: unknown; model?: unknown; size?: unknown },
  adminId: string | null
): BookBrainModelConfig {
  const engine = typeof partial.engine === 'string' ? partial.engine.trim() : '';
  if (engine && !BOOK_BRAIN_BUILTINS.includes(engine) && !/^custom_[a-z0-9_-]{1,80}$/i.test(engine)) {
    throw new Error('Unknown engine for Book Brain.');
  }
  if (engine.startsWith('custom_byok_')) {
    throw new Error("A user's own key cannot be used as the Book Brain model.");
  }
  const model = typeof partial.model === 'string' ? partial.model.trim().slice(0, 160) : '';
  const size =
    partial.size === 'small' || partial.size === 'medium' || partial.size === 'large' ? partial.size : 'auto';
  const nowIso = new Date().toISOString();
  const next: BookBrainModelConfig = {
    engine,
    model: engine ? model : '',
    size: engine ? size : 'auto',
    updatedAt: nowIso,
    updatedBy: adminId,
  };
  db.prepare(
    'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  ).run(BOOK_BRAIN_MODEL_KEY, JSON.stringify(next), nowIso);
  bookBrainModelCache = next;
  persistPlatformSettingKeyToCloudBg(BOOK_BRAIN_MODEL_KEY);
  return next;
}
```


### File: `server/translateEngineConfig.test.ts`

**Edit 117** — in `server/translateEngineConfig.test.ts` replace this block:

```ts
  buildEngineSystemPrompt,
  getHonorificInstructions,
} from './translateEngineConfig.ts';
import { type SupportedLanguage } from './epub.ts';

// Current today's prompt builders for baseline comparison:
```

with:

```ts
  buildEngineSystemPrompt,
  getHonorificInstructions,
} from './translateEngineConfig.ts';
import { getTargetStyleGuide } from './translationStyle.ts';
import { type SupportedLanguage } from './epub.ts';

// Current today's prompt builders for baseline comparison:
```

**Edit 118** — in `server/translateEngineConfig.test.ts` replace this block:

```ts
  return [
    `You are an award-winning literary translator translating from ${sourceLanguage} into ${targetLanguage}.`,
    getHonorificInstructions(targetLanguage),
    'FORMATTING RULES:',
    '- Each input paragraph is wrapped as [[N]]...[[/N]].',
    '- Output EVERY paragraph strictly in the same format [[N]]translated text[[/N]], preserving the exact index numbers.',
```

with:

```ts
  return [
    `You are an award-winning literary translator translating from ${sourceLanguage} into ${targetLanguage}.`,
    getHonorificInstructions(targetLanguage),
    getTargetStyleGuide(targetLanguage),
    'FORMATTING RULES:',
    '- Each input paragraph is wrapped as [[N]]...[[/N]].',
    '- Output EVERY paragraph strictly in the same format [[N]]translated text[[/N]], preserving the exact index numbers.',
```

**Edit 119** — in `server/translateEngineConfig.test.ts` replace this block:

```ts
    '   the original is polite. Keep each character\'s speech style consistent: German du/Sie, French tu/vous, Urdu/Hindi tum/aap.',
    '6. Keep every number, name, URL, quote, and nuance faithfully. No translator notes or commentary.',
    '7. Language-specific style:',
    '   Urdu: natural fluent Urdu (اردو), proper Urdu punctuation and full stop "۔".',
    '   Hindi: everyday Devanagari Hindi, not overly Sanskritised.',
    '   German: „…“ quotation marks (the closing mark is “, never a plain "). French: « … » with correct spacing before ! ? : ;',
    `   ${targetLanguage}: idiomatic, smooth prose.`,
    '8. Output ONLY the requested JSON object: {"t":[{"id":"...","text":"..."}]}.',
    '',
    `GLOSSARY (source → ${targetLanguage}; (f)=female, (m)=male):`,
    glossaryText || 'none',
  ].join('\n');
}

const targetLanguages: SupportedLanguage[] = ['Urdu', 'Hindi', 'German', 'Japanese'];
const nonPoopEngines = ['pro', 'lite_pro', 'spitze', 'bunny'] as const;

console.log('Running translateEngineConfig prompt byte-identical tests...');
```

with:

```ts
    '   the original is polite. Keep each character\'s speech style consistent: German du/Sie, French tu/vous, Urdu/Hindi tum/aap.',
    '6. Keep every number, name, URL, quote, and nuance faithfully. No translator notes or commentary.',
    '7. Language-specific style:',
    '   Urdu: modern Pakistani Urdu with everyday English words written in Urdu script (see URDU HOUSE STYLE), full stop "۔".',
    '   Hindi: everyday Devanagari Hindi, not overly Sanskritised.',
    '   German: „…“ quotation marks (the closing mark is “, never a plain "). French: « … » with correct spacing before ! ? : ;',
    '   English: published light-novel quality (Yen Press / Seven Seas level), honorifics kept.',
    `   ${targetLanguage}: idiomatic, smooth prose.`,
    '8. Output ONLY the requested JSON object: {"t":[{"id":"...","text":"..."}]}.',
    '',
    getTargetStyleGuide(targetLanguage),
    '',
    `GLOSSARY (source → ${targetLanguage}; (f)=female, (m)=male):`,
    glossaryText || 'none',
  ].join('\n');
}

const targetLanguages: SupportedLanguage[] = ['Urdu', 'Hindi', 'German', 'Japanese', 'English'];
const nonPoopEngines = ['pro', 'lite_pro', 'spitze', 'bunny'] as const;

console.log('Running translateEngineConfig prompt byte-identical tests...');
```

**Edit 120** — in `server/translateEngineConfig.test.ts` replace this block:

```ts
  );
}

console.log('All byte-identical prompt assertions passed successfully!');
```

with:

```ts
  );
}

// 3. House style content checks
const urduPrompt = buildEngineSystemPrompt('poop', { sourceLanguage: 'English', targetLanguage: 'Urdu' });
assert.ok(urduPrompt.includes('URDU HOUSE STYLE'), 'Urdu house style missing');
assert.ok(urduPrompt.includes('-سینسے'), 'Urdu honorific spelling missing');
assert.ok(!urduPrompt.includes('اردو ادب'), 'old literary-Urdu rule still present');
const enPrompt = buildEngineSystemPrompt('pro', { sourceLanguage: 'Japanese', targetLanguage: 'English' });
assert.ok(enPrompt.includes('Yen Press / Seven Seas'), 'English publisher style missing');

console.log('All byte-identical prompt assertions passed successfully!');
```


### File: `src/components/AdminTranslationEnginesTab.tsx`

**Edit 121** — in `src/components/AdminTranslationEnginesTab.tsx` replace this block:

```tsx
// Main Tab Component
// ============================================================================

export function AdminTranslationEnginesTab({ onSwitchToApiKeys }: AdminTranslationEnginesTabProps) {
  const { showToast } = useToast();
  const [builtIns, setBuiltIns] = useState<BuiltInEngineView[]>([]);
```

with:

```tsx
// Main Tab Component
// ============================================================================

interface BookBrainModelConfigView {
  engine: string;
  model: string;
  size: 'auto' | 'small' | 'medium' | 'large';
  updatedAt: string | null;
}

/**
 * Optional, separate (stronger) model only for Book Brain — the one-time analysis of each book
 * (names, genders, voices, terms). Translation itself keeps using the job's engine.
 * Empty = automatic: the job's own engine (or the user's own key) runs Book Brain, as before.
 */
function BookBrainModelCard({
  builtIns,
  customEngines,
}: {
  builtIns: BuiltInEngineView[];
  customEngines: CustomEngineView[];
}) {
  const { showToast } = useToast();
  const [cfg, setCfg] = useState<BookBrainModelConfigView>({ engine: '', model: '', size: 'auto', updatedAt: null });
  const [saved, setSaved] = useState<BookBrainModelConfigView | null>(null);
  const [saving, setSaving] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);

  useEffect(() => {
    let alive = true;
    adminApiRequest<{ config: BookBrainModelConfigView }>('/khuljasimsim/translate/book-brain-model')
      .then((res) => {
        if (!alive || !res?.config) return;
        setCfg(res.config);
        setSaved(res.config);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const isCustom = cfg.engine.startsWith('custom_');
  const options = useMemo(
    () => [
      ...builtIns
        .filter((b) => b.tier !== 'lite_max' && b.keyConfigured)
        .map((b) => ({ id: b.tier as string, label: `${b.adminLabel || b.publicName} — ${b.effective?.model || 'default model'}` })),
      ...customEngines
        .filter((c) => c.status !== 'disabled')
        .map((c) => ({ id: c.id, label: `${c.adminName} (custom) — ${c.model}` })),
    ],
    [builtIns, customEngines]
  );

  const dirty =
    !saved || saved.engine !== cfg.engine || saved.model !== cfg.model || saved.size !== cfg.size;

  const loadModels = async () => {
    if (!isCustom) return;
    setLoadingModels(true);
    try {
      const res = await adminApiRequest<{ models: string[] }>('/khuljasimsim/translate/custom-engines/models', {
        method: 'POST',
        body: JSON.stringify({ engineId: cfg.engine }),
      });
      setModels((res.models || []).slice(0, 300));
      if (!res.models?.length) showToast('No models returned by this provider.', 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not load models.', 'error');
    } finally {
      setLoadingModels(false);
    }
  };

  const save = async (next: BookBrainModelConfigView) => {
    setSaving(true);
    try {
      const res = await adminApiRequest<{ config: BookBrainModelConfigView }>('/khuljasimsim/translate/book-brain-model', {
        method: 'PUT',
        body: JSON.stringify({ engine: next.engine, model: next.model, size: next.size }),
      });
      setCfg(res.config);
      setSaved(res.config);
      showToast(res.config.engine ? 'Book Brain model saved.' : 'Book Brain set to automatic.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-5 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-3">
      <div className="flex items-start gap-3">
        <div className="p-2 rounded-xl bg-violet-500/15 text-violet-500 shrink-0">
          <Sparkles className="w-5 h-5" />
        </div>
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">Book Brain model (optional)</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            A stronger model used only once per book to read it and build the character list (names, genders,
            voices, terms). Translation still uses the cheaper engine. Leave on Automatic to let each job&apos;s own
            engine do it. If the chosen model fails, the job engine is used automatically.
          </p>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block sm:col-span-1">
          <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">Engine</span>
          <select
            value={cfg.engine}
            onChange={(e) => {
              setModels([]);
              setCfg((c) => ({ ...c, engine: e.target.value, model: '' }));
            }}
            className="mt-1 w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B141A] px-3 py-2 text-xs text-slate-800 dark:text-slate-100"
          >
            <option value="">Automatic (job engine)</option>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </label>

        <label className="block sm:col-span-1">
          <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            Model {isCustom ? '(optional override)' : ''}
          </span>
          <div className="mt-1 flex gap-1.5">
            <input
              value={cfg.model}
              disabled={!isCustom}
              list="book-brain-models"
              onChange={(e) => setCfg((c) => ({ ...c, model: e.target.value }))}
              placeholder={isCustom ? "Engine's model" : "Engine's configured model"}
              className="min-w-0 flex-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B141A] px-3 py-2 text-xs text-slate-800 dark:text-slate-100 disabled:opacity-50"
            />
            {isCustom && (
              <button
                type="button"
                onClick={() => void loadModels()}
                disabled={loadingModels}
                title="Load models"
                className="px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"
              >
                {loadingModels ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              </button>
            )}
          </div>
          <datalist id="book-brain-models">
            {models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </label>

        <label className="block sm:col-span-1">
          <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">How much it reads</span>
          <select
            value={cfg.size}
            disabled={!cfg.engine}
            onChange={(e) => setCfg((c) => ({ ...c, size: e.target.value as BookBrainModelConfigView['size'] }))}
            className="mt-1 w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B141A] px-3 py-2 text-xs text-slate-800 dark:text-slate-100 disabled:opacity-50"
          >
            <option value="auto">Auto (large, then medium)</option>
            <option value="large">Large (≈ 15–45k tokens)</option>
            <option value="medium">Medium (≈ 10–20k tokens)</option>
            <option value="small">Small (≈ 5–10k tokens)</option>
          </select>
        </label>
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
          {saved?.engine ? `Active: ${saved.engine}${saved.model ? ` / ${saved.model}` : ''}` : 'Active: Automatic'}
        </span>
        <div className="flex gap-2">
          {saved?.engine ? (
            <button
              type="button"
              disabled={saving}
              onClick={() => void save({ engine: '', model: '', size: 'auto', updatedAt: null })}
              className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200"
            >
              Use automatic
            </button>
          ) : null}
          <button
            type="button"
            disabled={saving || !dirty}
            onClick={() => void save(cfg)}
            className="px-3.5 py-1.5 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

export function AdminTranslationEnginesTab({ onSwitchToApiKeys }: AdminTranslationEnginesTabProps) {
  const { showToast } = useToast();
  const [builtIns, setBuiltIns] = useState<BuiltInEngineView[]>([]);
```

**Edit 122** — in `src/components/AdminTranslationEnginesTab.tsx` replace this block:

```tsx
        </button>
      </div>

      {/* Built-in Engines List */}
      <div className="space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 px-1">
```

with:

```tsx
        </button>
      </div>

      {!loading || builtIns.length > 0 ? (
        <BookBrainModelCard builtIns={builtIns} customEngines={customEngines} />
      ) : null}

      {/* Built-in Engines List */}
      <div className="space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 px-1">
```


### File: `src/components/books/readerThemes.ts`

**Edit 123** — in `src/components/books/readerThemes.ts` replace this block:

```ts
img, svg, video { max-width: 100%; height: auto; }
${theme.dark ? 'img { filter: brightness(0.88) contrast(1.05); }' : ''}
pre { white-space: pre-wrap !important; }
::selection { background: ${theme.dark ? 'rgba(10,132,255,.45)' : 'rgba(10,132,255,.28)'}; }
aside[epub|type~="endnote"], aside[epub|type~="footnote"], aside[epub|type~="note"], aside[epub|type~="rearnote"] { display: none; }
`;
```

with:

```ts
img, svg, video { max-width: 100%; height: auto; }
${theme.dark ? 'img { filter: brightness(0.88) contrast(1.05); }' : ''}
pre { white-space: pre-wrap !important; }
.p2p-bilingual-tr { border: 0 !important; padding-left: 0 !important; padding-right: 0 !important; opacity: 1 !important; text-decoration: none !important; }
:is(h1, h2, h3, h4, h5, h6):has(+ .p2p-bilingual-tr) { border-bottom: 0 !important; text-decoration: none !important; box-shadow: none !important; }
::selection { background: ${theme.dark ? 'rgba(10,132,255,.45)' : 'rgba(10,132,255,.28)'}; }
aside[epub|type~="endnote"], aside[epub|type~="footnote"], aside[epub|type~="note"], aside[epub|type~="rearnote"] { display: none; }
`;
```


---

## Checks after applying

1. `npx tsc --noEmit -p .` passes with no errors.
2. **Pause/Stop:** start a translation and tap **Pause** while it runs. It shows "Paused" at once and stays paused (no more progress). **Resume** continues from the same paragraph. **Stop** works while running and while paused.
3. **Send:** on a slow network, tap Send several times quickly. Exactly one message appears, and the text box clears on the first tap. Sending the same text again on purpose still works.
4. **Chat Lock:** set a PIN, lock a chat, open it with the PIN (it works). Typing the PIN with an Urdu keyboard (۱۲۳۴) also works. The browser does not auto-fill the PIN box.
5. **Book Brain:** translate a light novel. Server log shows `[translate] Book Brain (...) ready: N characters, M terms`. In the studio, "Characters & Glossary" lists the characters with ♀/♂, and names and gendered verb forms stay consistent in the output.
6. UI shows "Hide Buddy" / "Show Buddy", "P2P Buddy", "Catch Buddy". The free key button still says **"Ask Miko for Free Key"**.
8. Admin → Users API: a key that failed (for example a wrong key) is not listed. A key that loaded models or was used is listed.
9. Translate page: the buddy does not stay on top of Pause / Stop / Unlock / other buttons; she steps aside within about a second. The note about the key being visible to the administrator is gone from the own-key card.
10. Browser console on page load: no 404 for `/api/keys/public/...` and no 503 for `/api/buddy/react`.
7. Translation page scrolls smoothly while a job runs. On a weak phone the buddy still animates smoothly.
11. **Book Brain model:** Admin → Translation Engines shows the "Book Brain model (optional)" card. On **Automatic**, the log shows `[translate] Book Brain (...) ready`, as before. After choosing an engine and saving, a new translation logs `[translate] Book Brain via admin model <engine> (...) ready`. If that engine has no key, the log shows `... failed, using the job engine` and the job continues normally.
12. **Style:** run `node --experimental-strip-types server/translateEngineConfig.test.ts` and it passes. In an Urdu translation, the names carry hyphen-joined honorifics (-کن، -سان), and the text uses modern words with English in Urdu script (اسٹوڈنٹ، کلاس), not طالب علم / امتحان.
13. **Bilingual:** open a newly translated bilingual EPUB, and an older one, in P2P Books. There is no green or side line next to or on the translation, and no line between a chapter title and its translation.
