/**
 * Shared Groq / Miko AI client used by both companion chat (`server/companion.ts`)
 * and translation (`server/translate.ts`).
 *
 * One API key (`GROQ_API_KEY`), shared model discovery cache, shared per-model
 * block list, and a shared rate-limit cooldown signal so a Groq 429 during chat
 * makes translation fall back to a single short-timeout attempt instead of a
 * retry storm.
 */

export const GROQ_CHAT_COMPLETIONS_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models';

export const CHAT_MODEL_PRIORITY = [
  'qwen/qwen3.8-27b',
  'llama-3.3-70b-versatile',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'llama-3.1-8b-instant',
];

export const LITE_MODEL_PRIORITY = [
  'qwen/qwen3.8-27b',
  'llama-3.1-8b-instant',
  'openai/gpt-oss-20b',
  'openai/gpt-oss-120b',
];

export const NON_CHAT_MODEL_RE = /(?:whisper|orpheus|prompt-guard|safeguard|tts|stt|\bguard\b)/i;

export type GroqMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
};

export class CompanionApiError extends Error {
  status: number;
  retryAfterSeconds?: number;
  modelUnavailable?: boolean;
  constructor(message: string, status = 503, retryAfterSeconds?: number, modelUnavailable = false) {
    super(message);
    this.name = 'CompanionApiError';
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
    this.modelUnavailable = modelUnavailable;
  }
}

const modelBlockedUntil = new Map<string, number>();
let discoveredChatModelsCache: { models: string[]; expiresAt: number } | null = null;
let globalRateLimitUntil = 0;

export function isMikoGroqConfigured(): boolean {
  return Boolean(process.env.GROQ_API_KEY?.trim());
}

export function getGroqApiKey(): string {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey || !apiKey.trim()) {
    throw new CompanionApiError(
      'Groq API key is not configured yet. Please add GROQ_API_KEY from console.groq.com in Settings > Secrets.',
      503
    );
  }
  return apiKey.trim();
}

export function markGroqRateLimited(retryAfterSeconds?: number): void {
  const waitSecs = Math.min(Math.max(retryAfterSeconds ?? 30, 5), 600);
  const until = Date.now() + waitSecs * 1000;
  if (until > globalRateLimitUntil) {
    globalRateLimitUntil = until;
  }
}

export function isGroqRateLimited(): boolean {
  return Date.now() < globalRateLimitUntil;
}

export function getGroqCooldownRemainingMs(): number {
  return Math.max(0, globalRateLimitUntil - Date.now());
}

export function resetGroqCooldownForTest(): void {
  globalRateLimitUntil = 0;
  modelBlockedUntil.clear();
  discoveredChatModelsCache = null;
}

export function clearDiscoveredModelsCache(): void {
  discoveredChatModelsCache = null;
}

export function parseRetryDelaySeconds(rawMsg: string, retryAfterHeader?: string | null): number | undefined {
  if (retryAfterHeader) {
    const hdrNum = Number(retryAfterHeader);
    if (Number.isFinite(hdrNum) && hdrNum > 0) {
      return Math.max(5, Math.ceil(hdrNum));
    }
  }
  const secMatch = rawMsg.match(/retryDelay["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)s/i);
  if (secMatch) {
    return Math.max(5, Math.ceil(Number(secMatch[1])));
  }
  const pleaseMatch = rawMsg.match(/(?:retry|try again)\s+in\s+(?:(\d+)h)?(?:(\d+)m)?(\d+(?:\.\d+)?)s/i);
  if (pleaseMatch) {
    const hrs = Number(pleaseMatch[1] || 0);
    const mins = Number(pleaseMatch[2] || 0);
    const secs = Number(pleaseMatch[3] || 0);
    return Math.max(5, Math.ceil(hrs * 3600 + mins * 60 + secs));
  }
  return undefined;
}

export function classifyGroqError(
  err: unknown,
  httpStatus?: number,
  retryAfterHeader?: string | null
): CompanionApiError {
  const rawMsg = err instanceof Error ? err.message : String(err || '');
  const lower = rawMsg.toLowerCase();

  if (
    httpStatus === 429 ||
    lower.includes('429') ||
    lower.includes('rate_limit') ||
    lower.includes('rate limit') ||
    lower.includes('quota') ||
    lower.includes('too many requests')
  ) {
    const retryAfterSeconds = parseRetryDelaySeconds(rawMsg, retryAfterHeader) ?? 30;
    return new CompanionApiError(
      'Miko is resting for a moment because the Groq rate limit was reached. Please retry shortly.',
      429,
      retryAfterSeconds
    );
  }

  if (
    httpStatus === 404 ||
    lower.includes('model_not_found') ||
    lower.includes('model_decommissioned') ||
    lower.includes('does not exist') ||
    lower.includes('do not have access')
  ) {
    return new CompanionApiError(
      'Selected Miko model is currently unavailable on this Groq project. Trying another model.',
      503,
      undefined,
      true
    );
  }

  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    lower.includes('invalid_api_key') ||
    lower.includes('invalid api key') ||
    lower.includes('authentication') ||
    lower.includes('api key')
  ) {
    return new CompanionApiError(
      'Groq API key is missing or invalid. Please check GROQ_API_KEY from console.groq.com in Settings > Secrets.',
      403
    );
  }

  return new CompanionApiError('Unable to reach Miko right now. Please try again in a moment.', 503);
}

export function isModelBlocked(model: string): boolean {
  const until = modelBlockedUntil.get(model);
  if (!until) return false;
  if (Date.now() >= until) {
    modelBlockedUntil.delete(model);
    return false;
  }
  return true;
}

export function getModelBlockedUntil(model: string): number {
  return modelBlockedUntil.get(model) ?? 0;
}

export function markModelBlocked(model: string, retryAfterSeconds?: number): void {
  const waitSecs = Math.min(Math.max(retryAfterSeconds ?? 45, 15), 3600);
  modelBlockedUntil.set(model, Date.now() + waitSecs * 1000);
}

export async function discoverGroqChatModels(
  fetchImpl: typeof fetch = fetch,
  allowCache = true,
  timeoutMs = 8000,
  apiKeyOverride?: string
): Promise<string[]> {
  const defaultKey = process.env.GROQ_API_KEY?.trim() || '';
  const overrideTrimmed = apiKeyOverride?.trim() || '';
  const isOverride = Boolean(overrideTrimmed && overrideTrimmed !== defaultKey);

  if (!isOverride && allowCache && discoveredChatModelsCache && discoveredChatModelsCache.expiresAt > Date.now()) {
    return discoveredChatModelsCache.models;
  }

  try {
    const apiKey = overrideTrimmed || getGroqApiKey();
    const res = await fetchImpl(GROQ_MODELS_URL, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal: AbortSignal.timeout(Math.max(1500, timeoutMs)),
    });
    if (!res.ok) {
      return [];
    }
    const payload = (await res.json()) as {
      data?: Array<{ id?: string; active?: boolean }>;
    };
    const models = (payload.data || [])
      .filter((item) => item && item.id && item.active !== false && !NON_CHAT_MODEL_RE.test(item.id))
      .map((item) => item.id as string);

    if (!isOverride && models.length > 0) {
      discoveredChatModelsCache = {
        models,
        expiresAt: Date.now() + 10 * 60 * 1000,
      };
    }
    return models;
  } catch {
    return [];
  }
}

export async function getCandidateModels(
  mode: 'chat' | 'lite',
  options?: {
    preferredModels?: string[];
    allowAutoDiscovery?: boolean;
    fetchImpl?: typeof fetch;
    discoveryTimeoutMs?: number;
    apiKeyOverride?: string;
  }
): Promise<string[]> {
  const basePriority =
    options?.preferredModels && options.preferredModels.length > 0
      ? options.preferredModels
      : mode === 'chat'
        ? CHAT_MODEL_PRIORITY
        : LITE_MODEL_PRIORITY;
  const allowAuto = options?.allowAutoDiscovery !== false;
  const discovered = allowAuto
    ? await discoverGroqChatModels(
        options?.fetchImpl ?? fetch,
        true,
        options?.discoveryTimeoutMs ?? 8000,
        options?.apiKeyOverride
      )
    : [];

  const ordered: string[] = [];
  if (discovered.length > 0) {
    for (const m of basePriority) {
      if (discovered.includes(m) && !ordered.includes(m)) ordered.push(m);
    }
    for (const m of discovered) {
      if (!ordered.includes(m)) ordered.push(m);
    }
  } else {
    for (const m of basePriority) {
      if (!ordered.includes(m)) ordered.push(m);
    }
  }

  const defaultKey = process.env.GROQ_API_KEY?.trim() || '';
  const overrideTrimmed = options?.apiKeyOverride?.trim() || '';
  const isOverride = Boolean(overrideTrimmed && overrideTrimmed !== defaultKey);
  if (isOverride) {
    return ordered;
  }

  const unblocked = ordered.filter((m) => !isModelBlocked(m));
  if (unblocked.length > 0) {
    return unblocked;
  }

  // All discovered models are temporarily rate-limited; try soonest-expiring first
  return [...ordered].sort((a, b) => getModelBlockedUntil(a) - getModelBlockedUntil(b));
}

export function parseJsonObject<T>(raw: string): T {
  const stripped = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
  const unfenced = stripped
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(unfenced) as T;
  } catch {
    const start = unfenced.indexOf('{');
    const end = unfenced.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(unfenced.slice(start, end + 1)) as T;
    }
    throw new Error('Malformed JSON response from Groq');
  }
}

export async function callGroqChatCompletion(params: {
  model: string;
  messages: GroqMessage[];
  temperature?: number;
  maxCompletionTokens?: number;
  useJsonMode?: boolean;
  includeReasoningEffort?: boolean;
  reasoningEffort?: 'low' | 'medium';
  timeoutMs?: number;
  deadlineAt?: number;
  fetchImpl?: typeof fetch;
  userAgent?: string;
  apiKeyOverride?: string;
}): Promise<string> {
  const defaultKey = process.env.GROQ_API_KEY?.trim() || '';
  const overrideTrimmed = params.apiKeyOverride?.trim() || '';
  const isOverride = Boolean(overrideTrimmed && overrideTrimmed !== defaultKey);
  const apiKey = overrideTrimmed || getGroqApiKey();
  const fetchFn = params.fetchImpl ?? fetch;
  const useReasoningEffort =
    params.includeReasoningEffort !== false && params.model.startsWith('openai/gpt-oss');

  const deadlineAt = params.deadlineAt ?? Date.now() + (params.timeoutMs ?? 20000);
  const remainingMs = deadlineAt - Date.now();
  if (remainingMs <= 500) {
    throw new CompanionApiError('Translation request timed out. Please try again.', 504);
  }
  const effectiveTimeoutMs = Math.max(1500, Math.min(params.timeoutMs ?? 20000, remainingMs));

  // qwen/qwen3.8-27b enforces a strict 1000 OTPM cap on Groq free/on-demand tier
  const requestedMax = params.maxCompletionTokens ?? 750;
  const effectiveMax = params.model.includes('qwen3') ? Math.min(requestedMax, 750) : requestedMax;

  const body: Record<string, unknown> = {
    model: params.model,
    messages: params.messages,
    temperature: params.temperature ?? 0.72,
    max_completion_tokens: effectiveMax,
  };
  if (params.useJsonMode !== false) {
    body.response_format = { type: 'json_object' };
  }
  if (useReasoningEffort) {
    body.reasoning_effort = params.reasoningEffort ?? 'medium';
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  };
  if (params.userAgent) {
    headers['User-Agent'] = params.userAgent;
  }

  let res: Response;
  try {
    res = await fetchFn(GROQ_CHAT_COMPLETIONS_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(effectiveTimeoutMs),
    });
  } catch (err) {
    const isTimeout =
      err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    if (isTimeout) {
      throw new CompanionApiError('Request timed out waiting for Groq. Trying again.', 504);
    }
    throw err;
  }

  const retryAfterHeader = res.headers.get('retry-after');
  const rawBody = await res.text();

  if (!res.ok) {
    const lowerErr = rawBody.toLowerCase();
    // If reasoning_effort isn't accepted by this model, retry once without it within the same deadline
    if (res.status === 400 && useReasoningEffort && lowerErr.includes('reasoning_effort')) {
      return callGroqChatCompletion({ ...params, deadlineAt, includeReasoningEffort: false });
    }
    // If Groq rejects strict json_object validation or response_format, retry once without response_format within the same deadline
    if (
      res.status === 400 &&
      params.useJsonMode !== false &&
      (lowerErr.includes('json_validate_failed') || lowerErr.includes('response_format'))
    ) {
      return callGroqChatCompletion({ ...params, deadlineAt, useJsonMode: false });
    }
    const classified = classifyGroqError(new Error(rawBody || `HTTP ${res.status}`), res.status, retryAfterHeader);
    if (!isOverride) {
      if (classified.status === 429) {
        markModelBlocked(params.model, classified.retryAfterSeconds);
        markGroqRateLimited(classified.retryAfterSeconds);
      } else if (classified.modelUnavailable) {
        markModelBlocked(params.model, 600);
        clearDiscoveredModelsCache();
      }
    }
    throw classified;
  }

  const data = JSON.parse(rawBody) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  return (data.choices?.[0]?.message?.content || '').trim();
}
