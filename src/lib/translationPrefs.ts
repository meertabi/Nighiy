import { apiRequest } from './api.ts';
import {
  VALID_LANGUAGE_CODES,
  detectMessageLanguage,
  type DetectedLanguageResult,
} from '../../shared/languages.ts';

export interface TranslationSettings {
  showTranslateButton: boolean;
  translateEntireChats: boolean;
  doNotTranslate: string[];
  targetLanguage: string; // ISO code from TRANSLATION_LANGUAGES (default 'en')
}

export const DEFAULT_TRANSLATION_SETTINGS: TranslationSettings = {
  showTranslateButton: true,
  translateEntireChats: false,
  doNotTranslate: [],
  targetLanguage: 'en',
};

const PREFS_KEY_PREFIX = 'p2p_tr_prefs_v1:';
const CHAT_KEY_PREFIX = 'p2p_tr_chat_v1:';

type Listener = (settings: TranslationSettings) => void;
const listeners = new Map<string, Set<Listener>>();

// Per-message-id language detection cache (so scrolling / menu open never re-scans).
const detectCache = new Map<string, { textLen: number; firstChar: string; result: DetectedLanguageResult | null }>();
const MAX_DETECT_CACHE = 4000;

export function detectMessageLanguageCached(
  messageId: string,
  text: string
): DetectedLanguageResult | null {
  const clean = (text || '').trim();
  if (!clean) return null;
  const cached = detectCache.get(messageId);
  if (cached && cached.textLen === clean.length && cached.firstChar === clean[0]) {
    return cached.result;
  }
  const result = detectMessageLanguage(clean);
  if (detectCache.size >= MAX_DETECT_CACHE) {
    const oldest = detectCache.keys().next().value;
    if (oldest) detectCache.delete(oldest);
  }
  detectCache.set(messageId, { textLen: clean.length, firstChar: clean[0], result });
  return result;
}

export function normalizeTranslationSettings(raw: unknown): TranslationSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_TRANSLATION_SETTINGS };
  const obj = raw as Record<string, unknown>;
  const target =
    typeof obj.targetLanguage === 'string' && VALID_LANGUAGE_CODES.has(obj.targetLanguage.trim().toLowerCase())
      ? obj.targetLanguage.trim().toLowerCase()
      : 'en';
  const dnt = Array.isArray(obj.doNotTranslate)
    ? Array.from(
        new Set(
          obj.doNotTranslate
            .filter((x): x is string => typeof x === 'string')
            .map((x) => x.trim().toLowerCase())
            .filter((x) => VALID_LANGUAGE_CODES.has(x))
        )
      )
    : [];
  return {
    showTranslateButton:
      typeof obj.showTranslateButton === 'boolean' ? obj.showTranslateButton : true,
    translateEntireChats:
      typeof obj.translateEntireChats === 'boolean' ? obj.translateEntireChats : false,
    doNotTranslate: dnt,
    targetLanguage: target,
  };
}

export function readCachedTranslationSettings(userId: string | null | undefined): TranslationSettings {
  if (!userId || typeof localStorage === 'undefined') return { ...DEFAULT_TRANSLATION_SETTINGS };
  try {
    const raw = localStorage.getItem(`${PREFS_KEY_PREFIX}${userId}`);
    if (!raw) return { ...DEFAULT_TRANSLATION_SETTINGS };
    return normalizeTranslationSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_TRANSLATION_SETTINGS };
  }
}

function writeCachedTranslationSettings(userId: string, settings: TranslationSettings): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(`${PREFS_KEY_PREFIX}${userId}`, JSON.stringify(settings));
  } catch {
    // Storage quota or privacy mode
  }
}

function notify(userId: string, settings: TranslationSettings): void {
  const set = listeners.get(userId);
  if (!set) return;
  for (const fn of set) {
    try {
      fn(settings);
    } catch {
      // Ignore subscriber error
    }
  }
}

export function subscribeTranslationSettings(userId: string, fn: Listener): () => void {
  let set = listeners.get(userId);
  if (!set) {
    set = new Set();
    listeners.set(userId, set);
  }
  set.add(fn);
  return () => {
    set?.delete(fn);
    if (set && set.size === 0) listeners.delete(userId);
  };
}

export async function fetchTranslationSettings(userId: string): Promise<TranslationSettings> {
  const cached = readCachedTranslationSettings(userId);
  try {
    const res = await apiRequest<{ settings: TranslationSettings }>('/settings/translation');
    const normalized = normalizeTranslationSettings(res?.settings);
    writeCachedTranslationSettings(userId, normalized);
    notify(userId, normalized);
    return normalized;
  } catch {
    return cached;
  }
}

export async function saveTranslationSettings(
  userId: string,
  next: TranslationSettings
): Promise<TranslationSettings> {
  const normalized = normalizeTranslationSettings(next);
  // Optimistic local cache + subscriber broadcast
  writeCachedTranslationSettings(userId, normalized);
  notify(userId, normalized);
  const res = await apiRequest<{ settings: TranslationSettings }>('/settings/translation', {
    method: 'PUT',
    body: JSON.stringify(normalized),
  });
  const saved = normalizeTranslationSettings(res?.settings ?? normalized);
  writeCachedTranslationSettings(userId, saved);
  notify(userId, saved);
  return saved;
}

export function readCachedChatTranslate(
  userId: string | null | undefined,
  conversationId: string | null | undefined
): boolean {
  if (!userId || !conversationId || typeof localStorage === 'undefined') return false;
  try {
    return localStorage.getItem(`${CHAT_KEY_PREFIX}${userId}:${conversationId}`) === '1';
  } catch {
    return false;
  }
}

function writeCachedChatTranslate(userId: string, conversationId: string, enabled: boolean): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(`${CHAT_KEY_PREFIX}${userId}:${conversationId}`, enabled ? '1' : '0');
  } catch {
    // Ignore
  }
}

export async function fetchChatTranslate(userId: string, conversationId: string): Promise<boolean> {
  try {
    const res = await apiRequest<{ enabled: boolean }>(`/conversations/${conversationId}/translate`);
    const enabled = Boolean(res?.enabled);
    writeCachedChatTranslate(userId, conversationId, enabled);
    return enabled;
  } catch {
    return readCachedChatTranslate(userId, conversationId);
  }
}

export async function saveChatTranslate(
  userId: string,
  conversationId: string,
  enabled: boolean
): Promise<boolean> {
  writeCachedChatTranslate(userId, conversationId, enabled);
  try {
    const res = await apiRequest<{ enabled: boolean }>(`/conversations/${conversationId}/translate`, {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    });
    const saved = Boolean(res?.enabled);
    writeCachedChatTranslate(userId, conversationId, saved);
    return saved;
  } catch (err) {
    throw err;
  }
}
