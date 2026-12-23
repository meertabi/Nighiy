import { apiRequest, getAuthToken } from '../api.ts';

export interface DictionaryEntry {
  word: string;
  definition: string;
  translation: string;
  example: string;
  source: 'offline' | 'ai' | 'cache';
}

export interface SavedVocabWord {
  id: string;
  book_hash: string;
  book_title: string;
  word: string;
  language: string;
  definition: string;
  translation: string;
  example: string;
  source_sentence: string;
  created_at: string;
}

const CACHE_KEY = 'p2p_book_dict_cache_v1';

// Compact bundled offline dictionary for common literary/everyday words (<1s offline lookup).
const OFFLINE_DICT: Record<string, { def: string; tr: string; ex: string }> = {
  serendipity: {
    def: 'Finding something valuable or pleasant by chance.',
    tr: 'خوش قسمتی سے اچانک اچھی چیز ملنا',
    ex: 'Meeting my old friend at the bookshop was pure serendipity.',
  },
  ephemeral: {
    def: 'Lasting for a very short time.',
    tr: 'عارضی، ناپائیدار',
    ex: 'Morning fog is ephemeral and fades with the sun.',
  },
  solitude: {
    def: 'The state of being peacefully alone.',
    tr: 'تنہائی، خلوت',
    ex: 'She enjoyed an hour of quiet solitude while reading.',
  },
  resilient: {
    def: 'Able to recover quickly from difficulty or change.',
    tr: 'لچکدار، ہمت نہ ہارنے والا',
    ex: 'Children are often remarkably resilient.',
  },
  eloquent: {
    def: 'Fluent, expressive, and persuasive in speaking or writing.',
    tr: 'فصیح و بلیغ',
    ex: 'The speaker delivered an eloquent tribute.',
  },
  nostalgia: {
    def: 'A sentimental longing for the past.',
    tr: 'ماضی کی یادیں',
    ex: 'Old photographs filled him with gentle nostalgia.',
  },
  melancholy: {
    def: 'A deep, thoughtful sadness.',
    tr: 'اداسی، ملال',
    ex: 'Rain tapped against the window with a quiet melancholy.',
  },
  labyrinth: {
    def: 'A complex, confusing network of passages or paths.',
    tr: 'بھول بھلیاں',
    ex: 'The old bazaar felt like a colorful labyrinth.',
  },
  ubiquitous: {
    def: 'Found or present everywhere.',
    tr: 'ہر جگہ موجود',
    ex: 'Smartphones have become ubiquitous in daily life.',
  },
  ambiguous: {
    def: 'Open to more than one interpretation; unclear.',
    tr: 'مبہم، غیر واضح',
    ex: 'Her reply was polite but slightly ambiguous.',
  },
  compassion: {
    def: 'Sympathetic concern for the suffering of others.',
    tr: 'ہمدردی، رحمدلی',
    ex: 'Good stories teach empathy and compassion.',
  },
  perseverance: {
    def: 'Continued effort despite difficulty or delay.',
    tr: 'استقامت، ثابت قدمی',
    ex: 'With patience and perseverance, he finished the novel.',
  },
  محبت: {
    def: 'Deep affection, love, and devotion.',
    tr: 'Love, affection',
    ex: 'کتابوں سے محبت انسان کو نیا جہاں دکھاتی ہے۔',
  },
  صبر: {
    def: 'Patience, endurance, and calm steadiness.',
    tr: 'Patience, perseverance',
    ex: 'مشکل وقت میں صبر سب سے بڑی طاقت ہے۔',
  },
  امید: {
    def: 'A feeling of expectation and desire for something good.',
    tr: 'Hope',
    ex: 'ہر اندھیری رات کے بعد امید کی صبح ہوتی ہے۔',
  },
  خاموشی: {
    def: 'Silence, stillness, or quietness.',
    tr: 'Silence, stillness',
    ex: 'کمرے میں گہری خاموشی چھا گئی۔',
  },
  یاد: {
    def: 'Memory or remembrance of someone or something.',
    tr: 'Memory, remembrance',
    ex: 'بچپن کی وہ شام آج بھی یاد آتی ہے۔',
  },
  سفر: {
    def: 'A journey or voyage from one place to another.',
    tr: 'Journey, travel',
    ex: 'زندگی ایک خوبصورت سفر ہے۔',
  },
};

function readCache(): Record<string, DictionaryEntry> {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, DictionaryEntry>) : {};
  } catch {
    return {};
  }
}

function writeCache(cache: Record<string, DictionaryEntry>): void {
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    // ignore quota errors
  }
}

export function normalizeLookupWord(raw: string): string {
  return raw
    .trim()
    .replace(/^[\s"'“”‘’.,!?;:()\[\]{}،۔؟]+|[\s"'“”‘’.,!?;:()\[\]{}،۔؟]+$/g, '')
    .slice(0, 80);
}

export async function defineBookWord(
  rawWord: string,
  language = 'en',
  contextSentence = ''
): Promise<DictionaryEntry> {
  const cleaned = normalizeLookupWord(rawWord);
  const key = cleaned.toLowerCase();
  if (!cleaned) {
    return { word: '', definition: 'Select a word to define.', translation: '', example: '', source: 'offline' };
  }

  // 1. Bundled offline list (instant, <1 s)
  const offline = OFFLINE_DICT[key] || OFFLINE_DICT[cleaned];
  if (offline) {
    return {
      word: cleaned,
      definition: offline.def,
      translation: offline.tr,
      example: offline.ex,
      source: 'offline',
    };
  }

  // 2. Local cache
  const cache = readCache();
  if (cache[key]) {
    return { ...cache[key], source: 'cache' };
  }

  // 3. Miko / Groq fallback via server
  try {
    const res = await apiRequest<{
      word: string;
      definition: string;
      translation: string;
      example: string;
    }>('/books/define', {
      method: 'POST',
      body: JSON.stringify({ word: cleaned, language, context: contextSentence.slice(0, 400) }),
    });
    const entry: DictionaryEntry = {
      word: res.word || cleaned,
      definition: res.definition || 'No definition found.',
      translation: res.translation || '',
      example: res.example || '',
      source: 'ai',
    };
    cache[key] = entry;
    writeCache(cache);
    return entry;
  } catch {
    return {
      word: cleaned,
      definition: 'Offline — connect to the internet to look up this word.',
      translation: '',
      example: '',
      source: 'offline',
    };
  }
}

export async function fetchSavedVocabulary(bookHash?: string): Promise<SavedVocabWord[]> {
  if (!getAuthToken()) return [];
  const q = bookHash ? `?bookHash=${encodeURIComponent(bookHash)}` : '';
  const res = await apiRequest<{ words: SavedVocabWord[] }>(`/books/vocabulary${q}`);
  return Array.isArray(res.words) ? res.words : [];
}

export async function saveVocabWord(params: {
  bookHash: string;
  bookTitle: string;
  word: string;
  language: string;
  definition: string;
  translation: string;
  example: string;
  sourceSentence: string;
}): Promise<SavedVocabWord | null> {
  if (!getAuthToken()) return null;
  const res = await apiRequest<{ word: SavedVocabWord }>('/books/vocabulary', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  return res.word || null;
}

export async function deleteVocabWord(id: string): Promise<void> {
  if (!getAuthToken()) return;
  await apiRequest(`/books/vocabulary/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function pickDailyReviewWords(words: SavedVocabWord[], count = 5): SavedVocabWord[] {
  if (words.length <= count) return words;
  const daySeed = new Date().toISOString().slice(0, 10);
  let seed = 0;
  for (let i = 0; i < daySeed.length; i += 1) seed = (seed * 31 + daySeed.charCodeAt(i)) >>> 0;
  const scored = words.map((w, idx) => ({
    w,
    score: ((seed ^ (idx * 2654435761)) >>> 0) % 10000,
  }));
  scored.sort((a, b) => a.score - b.score);
  return scored.slice(0, count).map((s) => s.w);
}
