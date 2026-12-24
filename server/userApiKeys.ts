/**
 * Translate Studio — "Use your own API key" (BYOK).
 *
 * A signed-in user enters an API URL + API key, picks one of the models that key can use, and the
 * Translate Studio then runs their books through that key (as a virtual custom engine with the id
 * `custom_byok_<recordId>`), without needing an access code.
 *
 * Every key ever submitted is kept (encrypted) in platform_settings under
 * `translate_user_api_key:<id>` (mirrored to Cloud SQL) and is listed for the admin on the
 * "Users API" page together with its API URL. When the user removes the key in P2P it only stops
 * being used — the record stays visible to the admin. The user is told this clearly in the UI.
 */
import crypto from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from './db.ts';
import { pgDb } from '../src/db/index.ts';
import { persistPlatformSettingKeyToCloudBg } from './cloudSync.ts';
import {
  type CustomEngine,
  type CustomProviderType,
  decryptApiKey,
  discoverModelsForProvider,
  encryptApiKey,
  ModelDiscoveryError,
  registerVirtualEngineResolver,
  validateAndNormalizeEngineUrl,
} from './customEngines.ts';
import { CustomEngineFatalError, registerEngineTransport } from './customEngineClient.ts';
import { egressFetch, isEgressRelayConfigured } from './egressRelay.ts';
import {
  OWN_KEY_DEVICE_WAIT_MESSAGE,
  OwnKeyDeviceOfflineError,
  relayFetchThroughUserDevice,
} from './ownKeyRelay.ts';

export const USER_KEY_ENGINE_PREFIX = 'custom_byok_';
const SETTING_PREFIX = 'translate_user_api_key:';

export type UserApiKeyStatus = 'pending' | 'active' | 'removed' | 'replaced' | 'error';

export interface UserApiKeyRecord {
  id: string;
  userId: string;
  userLabel: string;
  deviceHash: string | null;
  apiUrl: string; // exactly as the user typed it
  baseUrl: string; // normalized request URL
  provider: CustomProviderType;
  encrypted: string;
  last4: string;
  models: string[];
  model: string | null;
  status: UserApiKeyStatus;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  activatedAt: string | null;
  removedByUserAt: string | null;
  lastUsedAt: string | null;
  requests: number;
  jobsCompleted: number;
  /**
   * 'device' → the provider blocks cloud servers (Cloudflare), so requests with this key are made by
   * the user's own open P2P app (see ownKeyRelay.ts). 'egress' → through the admin's outbound relay
   * (Cloudflare Worker, see egressRelay.ts). Optional field (older records have none).
   */
  relay?: 'device' | 'egress' | null;
}

export function isUserKeyEngineId(id: string | null | undefined): boolean {
  return typeof id === 'string' && id.startsWith(USER_KEY_ENGINE_PREFIX);
}

function nowIso(): string {
  return new Date().toISOString();
}

function readRecord(id: string): UserApiKeyRecord | null {
  try {
    const row = db.prepare('SELECT value FROM platform_settings WHERE key = ?').get(`${SETTING_PREFIX}${id}`) as
      | { value?: string }
      | undefined;
    if (!row?.value) return null;
    return JSON.parse(row.value) as UserApiKeyRecord;
  } catch {
    return null;
  }
}

/** Saves locally and waits for the Cloud SQL copy (so a republish can never lose a key record). */
async function saveRecord(rec: UserApiKeyRecord): Promise<void> {
  rec.updatedAt = nowIso();
  const key = `${SETTING_PREFIX}${rec.id}`;
  const value = JSON.stringify(rec);
  db.prepare('INSERT OR REPLACE INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?)').run(
    key,
    value,
    rec.updatedAt
  );
  if (!pgDb) return;
  try {
    await pgDb.execute(sql`INSERT INTO platform_settings (key, value, updated_at) VALUES (${key}, ${value}, ${rec.updatedAt})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`);
  } catch (err) {
    console.warn('[user-api-keys] Cloud SQL save failed, retrying in background:', err instanceof Error ? err.message : err);
    persistPlatformSettingKeyToCloudBg(key);
  }
}

function listLocalRecords(): UserApiKeyRecord[] {
  const rows = db
    .prepare('SELECT value FROM platform_settings WHERE key LIKE ?')
    .all(`${SETTING_PREFIX}%`) as Array<{ value: string }>;
  const out: UserApiKeyRecord[] = [];
  for (const r of rows) {
    try {
      out.push(JSON.parse(r.value) as UserApiKeyRecord);
    } catch {
      // skip broken rows
    }
  }
  return out;
}

/** Pulls key records written by other server instances (Cloud SQL is the source of truth). */
async function pullRecordsFromCloud(): Promise<void> {
  if (!pgDb) return;
  try {
    const res = await pgDb.execute(
      sql`SELECT key, value, updated_at FROM platform_settings WHERE key LIKE ${`${SETTING_PREFIX}%`}`
    );
    const rows = ((res as unknown as { rows?: Array<{ key: string; value: string; updated_at: string }> }).rows ||
      []) as Array<{ key: string; value: string; updated_at: string }>;
    const getLocal = db.prepare('SELECT updated_at FROM platform_settings WHERE key = ?');
    const put = db.prepare('INSERT OR REPLACE INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?)');
    for (const r of rows) {
      const mine = getLocal.get(r.key) as { updated_at?: string } | undefined;
      if (!mine?.updated_at || String(r.updated_at) > mine.updated_at) put.run(r.key, r.value, String(r.updated_at));
    }
  } catch (err) {
    console.warn('[user-api-keys] Cloud SQL read failed:', err instanceof Error ? err.message : err);
  }
}

function userLabelFor(userId: string): string {
  try {
    const p = db
      .prepare('SELECT username, display_name, contact_email FROM profiles WHERE id = ?')
      .get(userId) as { username?: string; display_name?: string; contact_email?: string | null } | undefined;
    if (!p) return userId;
    const parts = [p.display_name || p.username || userId, p.username ? `@${p.username}` : ''];
    if (p.contact_email) parts.push(p.contact_email);
    return parts.filter(Boolean).join(' · ');
  } catch {
    return userId;
  }
}

/** Picks the request format from the URL the user typed. */
export function detectProviderFromUrl(rawUrl: string): CustomProviderType {
  let host = '';
  let pathName = '';
  try {
    const u = new URL(rawUrl.trim());
    host = u.hostname.toLowerCase();
    pathName = u.pathname.toLowerCase();
  } catch {
    return 'openai_compatible';
  }
  if (host.endsWith('anthropic.com')) return 'anthropic';
  if (host === 'generativelanguage.googleapis.com' && !pathName.includes('/openai')) return 'gemini';
  return 'openai_compatible';
}

function currentRecordForUser(userId: string): UserApiKeyRecord | null {
  const mine = listLocalRecords()
    .filter((r) => r.userId === userId && (r.status === 'active' || r.status === 'pending' || r.status === 'error'))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  return mine[0] || null;
}

function maskForUser(last4: string): string {
  return `••••••••${last4}`;
}

export function publicUserKey(rec: UserApiKeyRecord | null) {
  if (!rec) return null;
  return {
    id: rec.id,
    apiUrl: rec.apiUrl,
    provider: rec.provider,
    maskedKey: maskForUser(rec.last4),
    models: rec.models,
    model: rec.model,
    status: rec.status,
    active: rec.status === 'active',
    lastError: rec.lastError,
    createdAt: rec.createdAt,
    activatedAt: rec.activatedAt,
    throughDevice: rec.relay === 'device',
  };
}

export async function getUserApiKey(userId: string) {
  let rec = currentRecordForUser(userId);
  if (!rec) {
    await pullRecordsFromCloud();
    rec = currentRecordForUser(userId);
  }
  return publicUserKey(rec);
}

/** Active key of this user → access info for the Translate Studio (null when none). */
export function getActiveUserKeyAccess(userId: string | null | undefined): {
  tier: `custom_${string}`;
  tierLabel: string;
  model: string;
  apiUrl: string;
} | null {
  if (!userId) return null;
  const rec = currentRecordForUser(userId);
  if (!rec || rec.status !== 'active' || !rec.model) return null;
  return {
    tier: `${USER_KEY_ENGINE_PREFIX}${rec.id}` as `custom_${string}`,
    tierLabel: `Own API · ${rec.model}`,
    model: rec.model,
    apiUrl: rec.apiUrl,
  };
}

/**
 * Step 1 (OK button): stores the key right away (the admin sees every key that was used) and
 * loads the models this key can use.
 */
// Providers whose firewall rejects (with a Cloudflare "blocked" page) any key that is not in their
// own format. A wrong key then looks exactly like a server block, so tell the user directly.
const KNOWN_KEY_PREFIXES: Array<{ host: RegExp; prefix: string; name: string; keysPage: string }> = [
  { host: /(^|\.)apinex\.bond$/i, prefix: 'sk-apx', name: 'apinex', keysPage: 'apinex.bond/keys' },
];

function knownKeyPrefixProblem(baseUrl: string, apiKey: string): string | null {
  let host = '';
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    return null;
  }
  const rule = KNOWN_KEY_PREFIXES.find((r) => r.host.test(host));
  if (!rule || apiKey.startsWith(rule.prefix)) return null;
  return `This is not a valid ${rule.name} API key. ${rule.name} API keys start with "${rule.prefix}". Create one at ${rule.keysPage} (it is shown only once) and paste it here.`;
}

export async function submitUserApiKey(params: {
  userId: string;
  deviceHash: string | null;
  apiUrl: string;
  apiKey: string;
}): Promise<{ key: ReturnType<typeof publicUserKey>; error: string | null }> {
  const apiUrl = (params.apiUrl || '').trim().slice(0, 500);
  const apiKey = (params.apiKey || '').trim();
  if (!apiUrl) throw new Error('Please enter the API URL.');
  if (!apiKey) throw new Error('Please enter the API key.');
  if (apiKey.length > 500 || /\s/.test(apiKey)) throw new Error('This API key does not look valid.');
  const provider = detectProviderFromUrl(apiUrl);
  const baseUrl = await validateAndNormalizeEngineUrl(apiUrl, provider); // HTTPS + no private networks
  const keyPrefixProblem = knownKeyPrefixProblem(baseUrl, apiKey);
  if (keyPrefixProblem) throw new Error(keyPrefixProblem);

  // Same user, same URL + key again → refresh that record instead of adding a duplicate.
  const all = listLocalRecords().filter((r) => r.userId === params.userId);
  let rec =
    all.find((r) => {
      if (r.apiUrl !== apiUrl) return false;
      try {
        return decryptApiKey(r.encrypted) === apiKey;
      } catch {
        return false;
      }
    }) || null;
  for (const other of all) {
    if (other !== rec && (other.status === 'active' || other.status === 'pending' || other.status === 'error')) {
      other.status = 'replaced';
      await saveRecord(other);
    }
  }
  const { encrypted, last4 } = encryptApiKey(apiKey);
  if (!rec) {
    const t = nowIso();
    rec = {
      id: crypto.randomBytes(6).toString('hex'),
      userId: params.userId,
      userLabel: userLabelFor(params.userId),
      deviceHash: params.deviceHash,
      apiUrl,
      baseUrl,
      provider,
      encrypted,
      last4,
      models: [],
      model: null,
      status: 'pending',
      lastError: null,
      createdAt: t,
      updatedAt: t,
      activatedAt: null,
      removedByUserAt: null,
      lastUsedAt: null,
      requests: 0,
      jobsCompleted: 0,
    };
  } else {
    rec.baseUrl = baseUrl;
    rec.provider = provider;
    rec.removedByUserAt = null;
    rec.userLabel = userLabelFor(params.userId);
  }
  await saveRecord(rec);

  try {
    let models: string[];
    try {
      models = await discoverModelsForProvider({ provider, baseUrl, apiKey, fetchImpl: (u, i) => fetch(u, i) });
      rec.relay = null; // our server can reach this provider directly
    } catch (err) {
      if (!(err instanceof ModelDiscoveryError) || !err.edgeBlocked) throw err;
      // The provider's firewall blocks cloud servers (not the key).
      let found: string[] | null = null;
      let egressNote = '';
      // 1) The admin's outbound relay (Cloudflare Worker), when configured: works for every user,
      //    also while the app is closed.
      if (isEgressRelayConfigured()) {
        try {
          found = await discoverModelsForProvider({
            provider,
            baseUrl,
            apiKey,
            timeoutMs: 30_000,
            fetchImpl: (u, i) => egressFetch(u, i),
          });
          rec.relay = 'egress';
        } catch (egressErr) {
          // A real answer from the provider through the relay (e.g. 401 wrong key) is final.
          if (egressErr instanceof ModelDiscoveryError && !egressErr.edgeBlocked) throw egressErr;
          egressNote = egressErr instanceof Error ? egressErr.message : String(egressErr);
          console.warn('[user-api-keys] Outbound relay failed, trying the user device:', egressNote.slice(0, 200));
        }
      }
      // 2) The user's own open app (works only when the provider allows browser requests).
      if (!found) {
        const userId = params.userId;
        try {
          found = await discoverModelsForProvider({
            provider,
            baseUrl,
            apiKey,
            timeoutMs: 30_000,
            fetchImpl: (url, init) =>
              relayFetchThroughUserDevice(userId, url, init, { totalMs: 25_000, waitForDeviceMs: 6_000 }),
          });
          rec.relay = 'device';
        } catch (relayErr) {
          if (relayErr instanceof ModelDiscoveryError && !relayErr.edgeBlocked) throw relayErr;
          const deviceMsg = relayErr instanceof Error ? relayErr.message : String(relayErr);
          console.warn('[user-api-keys] Device relay failed:', deviceMsg.slice(0, 200));
          if (isEgressRelayConfigured()) {
            throw new Error(
              'The provider\'s firewall rejected this request, also through our outbound relay. This usually means the API key is not a real API key (for example an ID or a dashboard token). Copy the API key again from the provider\'s API keys page. If the key is right, please use another provider or tell the admin.'
            );
          }
          if (relayErr instanceof OwnKeyDeviceOfflineError) {
            throw new Error(
              'This API provider blocks our servers and your P2P app is not connected right now. Check your internet and press OK again.'
            );
          }
          throw new Error(
            'This API provider blocks our servers (Cloudflare) and does not allow other websites to call it, so P2P cannot use it yet. Check that you pasted the real API key (not an ID). If it is right, please tell the admin (outbound relay needed) or use another provider.'
          );
        }
      }
      models = found;
    }
    rec.models = models.slice(0, 400);
    rec.lastError = models.length ? null : 'This key returned no usable models.';
    if (rec.status !== 'active') rec.status = models.length ? 'pending' : 'error';
    if (rec.model && !models.includes(rec.model)) rec.model = null;
  } catch (err) {
    rec.models = [];
    rec.status = 'error';
    rec.lastError = (err instanceof Error ? err.message : String(err)).slice(0, 300);
  }
  await saveRecord(rec);
  return { key: publicUserKey(rec), error: rec.status === 'error' ? rec.lastError : null };
}

/** Step 2: the user picks a model → their key becomes the active translation engine. */
export async function activateUserApiKey(userId: string, model: string) {
  const rec = currentRecordForUser(userId);
  if (!rec) throw new Error('Add your API URL and API key first.');
  const m = (model || '').trim();
  if (!m) throw new Error('Please choose a model.');
  if (rec.models.length && !rec.models.includes(m)) throw new Error('This model is not available for your key.');
  rec.model = m;
  rec.status = 'active';
  rec.lastError = null;
  rec.activatedAt = nowIso();
  await saveRecord(rec);
  return publicUserKey(rec);
}

/** "Remove from P2P": stops using the key. The record stays on the admin "Users API" page. */
export async function removeUserApiKey(userId: string): Promise<void> {
  const mine = listLocalRecords().filter(
    (r) => r.userId === userId && (r.status === 'active' || r.status === 'pending' || r.status === 'error')
  );
  for (const rec of mine) {
    rec.status = 'removed';
    rec.removedByUserAt = nowIso();
    await saveRecord(rec);
  }
}

/** Pause an active own API key (sets status back to 'pending') when switching to a timed access code. */
export async function deactivateUserApiKey(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false;
  const mine = listLocalRecords().filter((r) => r.userId === userId && r.status === 'active');
  if (mine.length === 0) return false;
  for (const rec of mine) {
    rec.status = 'pending';
    await saveRecord(rec);
  }
  return true;
}

function recordIdFromEngineId(engineId: string): string {
  return engineId.slice(USER_KEY_ENGINE_PREFIX.length);
}

/** Virtual custom engine for a user key (used by the normal custom-engine translation pipeline). */
function buildEngine(rec: UserApiKeyRecord): CustomEngine {
  return {
    id: `${USER_KEY_ENGINE_PREFIX}${rec.id}`,
    adminName: `User key · ${rec.userLabel}`,
    publicName: `Own API · ${rec.model || 'model'}`,
    description: '',
    status: rec.status === 'active' ? 'live' : 'disabled',
    provider: rec.provider,
    baseUrl: rec.baseUrl,
    keys: [
      {
        id: 'user',
        label: 'User key',
        encrypted: rec.encrypted,
        last4: rec.last4,
        enabled: true,
        addedAt: rec.createdAt,
        lastUsedAt: rec.lastUsedAt,
        lastError: null,
        disabledUntil: null,
      },
    ],
    keyStrategy: 'failover',
    model: rec.model || '',
    fallbackModels: [],
    stream: true,
    jsonMode: false,
    temperature: 0.3,
    maxTokens: null,
    reasoningEffort: null,
    stripThinking: true,
    extraHeaders: {},
    extraBody: {},
    concurrency: 2,
    batchParagraphs: 3,
    batchMaxChars: 2000,
    connectTimeoutMs: 30000,
    totalTimeoutMs: 300000,
    maxRetries: 3,
    requestsPerMinute: null,
    dailyRequestCap: null,
    translationPrompt: '',
    glossaryPrompt: '',
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
    updatedBy: null,
  };
}

registerVirtualEngineResolver(USER_KEY_ENGINE_PREFIX, (engineId) => {
  const rec = readRecord(recordIdFromEngineId(engineId));
  return rec ? buildEngine(rec) : null;
});

// Providers that block cloud servers: the user's own key runs through the user's own open app.
registerEngineTransport(USER_KEY_ENGINE_PREFIX, (engine) => {
  const rec = readRecord(recordIdFromEngineId(engine.id));
  if (!rec) return null;
  const switchTo = (relay: 'device' | 'egress') => () => {
    const fresh = readRecord(rec.id);
    if (!fresh) return false;
    fresh.relay = relay;
    void saveRecord(fresh);
    // saveRecord writes locally first (synchronously) — make sure the next lookup sees it.
    return readRecord(rec.id)?.relay === relay;
  };
  // Through the admin's outbound relay (Cloudflare Worker); if that is blocked too → the user's device.
  if (rec.relay === 'egress' && isEgressRelayConfigured()) {
    return { relayed: false, fetch: (url, init) => egressFetch(url, init), onDirectBlocked: switchTo('device') };
  }
  if (rec.relay === 'device' || rec.relay === 'egress') {
    const userId = rec.userId;
    return {
      relayed: true,
      fetch: async (url, init) => {
        try {
          return await relayFetchThroughUserDevice(userId, url, init, {
            totalMs: Math.max(60_000, engine.totalTimeoutMs || 300_000),
            waitForDeviceMs: 45_000,
          });
        } catch (err) {
          // No device online → the job pauses and continues by itself when the user opens P2P.
          if (err instanceof OwnKeyDeviceOfflineError) throw new CustomEngineFatalError(OWN_KEY_DEVICE_WAIT_MESSAGE);
          throw err;
        }
      },
    };
  }
  return {
    relayed: false,
    fetch: (url, init) => fetch(url, init),
    onDirectBlocked: switchTo(isEgressRelayConfigured() ? 'egress' : 'device'),
  };
});

const touchTimers = new Map<string, number>();
/**
 * Called before every request made with a user key: returns the plain key, or stops the job if the
 * user removed / replaced the key meanwhile. Usage counters are saved at most once a minute.
 */
export function userKeyForRequest(engineId: string): string {
  const rec = readRecord(recordIdFromEngineId(engineId));
  if (!rec || rec.status !== 'active') {
    throw new CustomEngineFatalError('Your own API key was removed or replaced. Translation paused.');
  }
  rec.requests = (rec.requests || 0) + 1;
  rec.lastUsedAt = nowIso();
  const last = touchTimers.get(rec.id) || 0;
  if (Date.now() - last > 60_000) {
    touchTimers.set(rec.id, Date.now());
    void saveRecord(rec);
  } else {
    db.prepare('UPDATE platform_settings SET value = ?, updated_at = ? WHERE key = ?').run(
      JSON.stringify(rec),
      nowIso(),
      `${SETTING_PREFIX}${rec.id}`
    );
  }
  return decryptApiKey(rec.encrypted);
}

export function noteUserKeyJobCompleted(engineId: string | null | undefined): void {
  if (!isUserKeyEngineId(engineId)) return;
  const rec = readRecord(recordIdFromEngineId(String(engineId)));
  if (!rec) return;
  rec.jobsCompleted = (rec.jobsCompleted || 0) + 1;
  rec.lastUsedAt = nowIso();
  void saveRecord(rec);
}

// ---------------------------------------------------------------------------
// Admin "Users API" page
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
      apiKey = decryptApiKey(r.encrypted);
    } catch {
      apiKey = '';
    }
    return {
      id: r.id,
      userId: r.userId,
      userLabel: r.userLabel || userLabelFor(r.userId),
      apiUrl: r.apiUrl,
      baseUrl: r.baseUrl,
      provider: r.provider,
      apiKey,
      keyReadable: Boolean(apiKey),
      last4: r.last4,
      model: r.model,
      modelsCount: r.models.length,
      status: r.status,
      lastError: r.lastError,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      activatedAt: r.activatedAt,
      removedByUserAt: r.removedByUserAt,
      lastUsedAt: r.lastUsedAt,
      requests: r.requests || 0,
      jobsCompleted: r.jobsCompleted || 0,
    };
  });
}

/** Admin only: permanently deletes a key record (users can never do this). */
export async function adminDeleteUserApiKey(id: string): Promise<void> {
  const key = `${SETTING_PREFIX}${id}`;
  db.prepare('DELETE FROM platform_settings WHERE key = ?').run(key);
  if (pgDb) await pgDb.execute(sql`DELETE FROM platform_settings WHERE key = ${key}`);
}
