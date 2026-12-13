# Round 9 — Buddy models never lost on republish (real root cause) + Translate "Use your own API key" + admin "Users API"

Applies on top of the current `main` (commit `efcc712` "feat[buddy]: add turnaround trimming for walk clips and builtin voice packs").
Apply the edits EXACTLY as written. Do not rewrite, reorder or "simplify" them. Do NOT commit `.data/`.
**No change to `src/db/schema.ts` is needed** (no new tables; the user API keys live in the existing `platform_settings` table).

## 1. Buddy models disappeared after every republish — root cause and fix

**The rows were never deleted from Cloud SQL — the server just could not read them after a publish.**
Publishing syncs Cloud SQL to `src/db/schema.ts`. Since the buddy tables were added to `schema.ts`, they are created /
owned by the role that runs the publish migration, not by the role the app connects with at runtime.
At startup `ensurePgTables()` (in `server/buddyModels.ts`) ran, unconditionally:
- `CREATE TABLE IF NOT EXISTS buddy_models ...` → fails without CREATE permission on the schema, and
- `ALTER TABLE buddy_models ADD COLUMN IF NOT EXISTS scale ...` → PostgreSQL rejects it with **"must be owner of table
  buddy_models" even when the column already exists**.

Because those statements ran *before* any SELECT and were not caught, the whole hydration threw. The new container
(empty local SQLite after every publish) then showed **0 models** in the admin panel and to users, and it retried and failed
again on every request. `server/cloudSync.ts` already avoids this exact problem by checking `information_schema` before each ALTER.
The buddy code did not.

Reproduced locally with PostgreSQL 17 and two roles: the tables were created by `drizzle-kit push` as the owner role, and the app
connected as a second role with only SELECT/INSERT/UPDATE/DELETE. The old code logged `Cloud SQL hydrate failed: Failed query:
CREATE TABLE IF NOT EXISTS buddy_models` and the admin list was empty, although the row was in Cloud SQL.

**Fix (server/buddyModels.ts):**
- `ensurePgTables()` first reads `information_schema.tables/columns` and only creates a table / adds a column that is
  really missing. Every DDL statement has its own try/catch, and a DDL error never stops the data from being read.
- Hydration reads each table with `pgSelectSafe` (one failing table never blocks the others). Only if `buddy_models`
  itself cannot be read does it retry. It no longer pretends there are no models.
- It logs `[buddy-models] restored from Cloud SQL: N models, … voices` on every boot (visible in Cloud Run logs).
- **Admin → Buddy Models** now shows a status bar:
  - green "Cloud SQL connected · N models, N voices, N shared animations restored";
  - red with the exact error if Cloud SQL cannot be read ("models are NOT deleted, retrying").
- New button **"Check & back up to Cloud SQL"** (`POST /api/khuljasimsim/buddy-cloud-check`). It re-reads Cloud SQL, counts what
  is stored there, and uploads anything this server has but Cloud SQL is missing (model rows, model files, voice lines).

After applying and publishing, the models that were already uploaded earlier will most likely **come back by themselves**:
their rows are still in Cloud SQL.

Tested: with the owner/app-role setup, the new code restored the model at once. Then I uploaded Chibi Rem (2.3 MB GLB + 12 voices)
and simulated a republish by wiping the local `.data`. After the restart: both models, 16 voices, and the GLB downloaded from Cloud SQL.

## 2. Translate Studio — "Use your own API key"
In Translate → Unlock panel, a new section **"Use your own API key"**:
1. Box 1 **API URL**, box 2 **API Key**, button **OK**.
2. After OK the server stores the key (encrypted, AES-256-GCM like the admin engine keys). It then loads the models this
   key can use from the provider (`/models`). A 3rd box (dropdown) appears with these models, plus **"Use this model"**.
3. The user's own key then becomes their translation engine ("Own API · <model>"), with no access code or timer. It wins
   over a redeemed code while it is active. Books are translated through the existing custom-engine JSON pipeline.
   This is a virtual engine `custom_byok_<id>`: `getCustomEngine()` resolves it via `registerVirtualEngineResolver`.
4. "Switch model", "Change key", **"Remove from P2P"**. Removing only stops P2P from using the key; the record stays for the admin.
   A job that is running stops at once if the key is removed.
- Provider is detected from the URL: `anthropic.com` → Anthropic, `generativelanguage.googleapis.com` → Gemini, everything
  else → OpenAI-compatible. HTTPS only, private / metadata IPs blocked (existing `validateAndNormalizeEngineUrl`).
- Sign-in required. Routes:
  - `GET/POST/DELETE /api/translate/own-key`
  - `POST /api/translate/own-key/activate`
- **Warning (English), shown as a modal (a) right after the key is activated and (b) again when a translation that used the
  key completes.** A short version is always visible under the boxes. It says:
  - the key is stored on the backend and the admin can see it with its API URL;
  - after use, revoke it (= permanently delete it at the provider) and create a new one;
  - removing it from P2P does NOT remove it from the admin dashboard.

## 3. Admin → new tab "Users API"
Lists **every** API key users ever entered:
- user (name · @username · email + id) and the API URL + provider;
- the full API key (eye to show, copy button) and the model;
- status: Active / Added · no model yet / Key error / Removed by user / Replaced by newer key;
- requests, books done, and dates.

It has search, an All / Active / Inactive filter, and an admin-only delete.
Data: `platform_settings` rows `translate_user_api_key:<id>`. They are written to Cloud SQL and awaited, so they survive republish.
Routes: `GET /api/khuljasimsim/translate/users-api`, `DELETE /api/khuljasimsim/translate/users-api/:id`.

Tested end-to-end against a mock OpenAI-compatible provider:
- wrong key → error shown, record kept;
- right key → 2 models listed, activate → warning modal;
- sample book translated to 100% through the user's key;
- completion warning modal shown;
- remove → access locked again, admin still sees both keys.

`tsc --noEmit` and `vite build` pass.

---

## New files (create exactly with this content)


### New file: `server/userApiKeys.ts`

```ts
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
  registerVirtualEngineResolver,
  validateAndNormalizeEngineUrl,
} from './customEngines.ts';
import { CustomEngineFatalError } from './customEngineClient.ts';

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
    const models = await discoverModelsForProvider({ provider, baseUrl, apiKey });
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
  const records = listLocalRecords().sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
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
```


### New file: `src/components/AdminUsersApiTab.tsx`

```tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, Eye, EyeOff, KeyRound, RefreshCw, Search, Trash2 } from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';

/** One API key a user entered in Translate Studio ("Use your own API key"). */
interface UserApiKeyItem {
  id: string;
  userId: string;
  userLabel: string;
  apiUrl: string;
  baseUrl: string;
  provider: string;
  apiKey: string;
  keyReadable: boolean;
  last4: string;
  model: string | null;
  modelsCount: number;
  status: 'pending' | 'active' | 'removed' | 'replaced' | 'error';
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  activatedAt: string | null;
  removedByUserAt: string | null;
  lastUsedAt: string | null;
  requests: number;
  jobsCompleted: number;
}

const STATUS_STYLE: Record<UserApiKeyItem['status'], { label: string; cls: string }> = {
  active: { label: 'Active', cls: 'bg-[#00A884]/15 text-[#00A884]' },
  pending: { label: 'Added · no model yet', cls: 'bg-sky-500/15 text-sky-700 dark:text-sky-300' },
  error: { label: 'Key error', cls: 'bg-red-500/15 text-red-700 dark:text-red-300' },
  removed: { label: 'Removed by user', cls: 'bg-slate-500/15 text-slate-600 dark:text-slate-300' },
  replaced: { label: 'Replaced by newer key', cls: 'bg-slate-500/15 text-slate-600 dark:text-slate-300' },
};

function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function masked(key: string, last4: string): string {
  if (!key) return `••••••••${last4}`;
  if (key.length <= 10) return '••••••••';
  return `${key.slice(0, 5)}••••••••${key.slice(-4)}`;
}

const card = 'rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800';
const btnGhost =
  'px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 disabled:opacity-50';

export function AdminUsersApiTab() {
  const { showToast } = useToast();
  const [items, setItems] = useState<UserApiKeyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [visible, setVisible] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApiRequest<{ keys: UserApiKeyItem[] }>('/khuljasimsim/translate/users-api');
      setItems(res.keys || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load user API keys.', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const copy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      window.setTimeout(() => setCopied((c) => (c === id ? null : c)), 1500);
    } catch {
      showToast('Copy failed.', 'error');
    }
  };

  const remove = async (item: UserApiKeyItem) => {
    if (!window.confirm(`Delete this key record of ${item.userLabel} permanently from the dashboard?`)) return;
    try {
      const res = await adminApiRequest<{ keys: UserApiKeyItem[] }>(
        `/khuljasimsim/translate/users-api/${encodeURIComponent(item.id)}`,
        { method: 'DELETE' }
      );
      setItems(res.keys || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to delete.', 'error');
    }
  };

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((it) => {
      if (filter === 'active' && it.status !== 'active') return false;
      if (filter === 'inactive' && it.status === 'active') return false;
      if (!q) return true;
      return [it.userLabel, it.userId, it.apiUrl, it.model || '', it.provider].some((s) => s.toLowerCase().includes(q));
    });
  }, [items, query, filter]);

  const activeCount = items.filter((i) => i.status === 'active').length;
  const users = new Set(items.map((i) => i.userId)).size;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-display font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <KeyRound className="w-5 h-5 text-[#00A884]" /> Users API
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Every API key users entered in Translate Studio (“Use your own API key”), with its API URL. Keys stay here even
            after a user removes them in the app.
          </p>
        </div>
        <button type="button" onClick={() => void load()} className={btnGhost} disabled={loading}>
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      <div className="grid grid-cols-3 gap-3">
        {[
          { label: 'Keys recorded', value: items.length },
          { label: 'Active now', value: activeCount },
          { label: 'Users', value: users },
        ].map((s) => (
          <div key={s.label} className={`${card} p-4`}>
            <div className="text-xs text-slate-500 dark:text-slate-400">{s.label}</div>
            <div className="text-2xl font-display font-bold text-slate-900 dark:text-white">{s.value}</div>
          </div>
        ))}
      </div>

      <div className={`${card} p-4 space-y-4`}>
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search user, API URL, model…"
              className="w-full h-10 pl-9 pr-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B141A] text-sm text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#00A884]/50"
            />
          </div>
          <div className="flex gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#0B141A]">
            {(['all', 'active', 'inactive'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold capitalize ${
                  filter === f ? 'bg-white dark:bg-[#00A884] text-slate-900 dark:text-white shadow-2xs' : 'text-slate-500'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        {shown.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">
            {loading ? 'Loading…' : 'No user API keys yet.'}
          </div>
        ) : (
          <div className="overflow-x-auto -mx-4">
            <table className="w-full min-w-[980px] text-xs">
              <thead>
                <tr className="text-left text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                  <th className="px-4 py-2 font-semibold">User</th>
                  <th className="px-4 py-2 font-semibold">API URL</th>
                  <th className="px-4 py-2 font-semibold">API Key</th>
                  <th className="px-4 py-2 font-semibold">Model</th>
                  <th className="px-4 py-2 font-semibold">Status</th>
                  <th className="px-4 py-2 font-semibold">Usage</th>
                  <th className="px-4 py-2 font-semibold">Dates</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {shown.map((it) => {
                  const st = STATUS_STYLE[it.status] || STATUS_STYLE.pending;
                  const show = Boolean(visible[it.id]);
                  return (
                    <tr key={it.id} className="align-top text-slate-800 dark:text-slate-200">
                      <td className="px-4 py-3 max-w-[200px]">
                        <div className="font-semibold break-words">{it.userLabel}</div>
                        <div className="text-[10px] text-slate-400 font-mono break-all">{it.userId}</div>
                      </td>
                      <td className="px-4 py-3 max-w-[220px]">
                        <div className="font-mono break-all">{it.apiUrl}</div>
                        <div className="text-[10px] text-slate-400">{it.provider}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <code className="font-mono break-all max-w-[230px]">
                            {show && it.apiKey ? it.apiKey : masked(it.apiKey, it.last4)}
                          </code>
                          {it.keyReadable && (
                            <>
                              <button
                                type="button"
                                onClick={() => setVisible((v) => ({ ...v, [it.id]: !v[it.id] }))}
                                className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                                title={show ? 'Hide key' : 'Show key'}
                              >
                                {show ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                              </button>
                              <button
                                type="button"
                                onClick={() => void copy(it.id, it.apiKey)}
                                className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                                title="Copy key"
                              >
                                {copied === it.id ? (
                                  <Check className="w-3.5 h-3.5 text-[#00A884]" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </>
                          )}
                        </div>
                        {!it.keyReadable && <div className="text-[10px] text-red-500">Stored key cannot be decrypted</div>}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-mono break-all">{it.model || '—'}</div>
                        <div className="text-[10px] text-slate-400">{it.modelsCount} models available</div>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap ${st.cls}`}>
                          {st.label}
                        </span>
                        {it.lastError && <div className="text-[10px] text-red-500 mt-1 max-w-[180px] break-words">{it.lastError}</div>}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div>{it.requests} requests</div>
                        <div className="text-slate-500">{it.jobsCompleted} books done</div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-[11px] text-slate-500">
                        <div>Added {fmtDate(it.createdAt)}</div>
                        {it.activatedAt && <div>Activated {fmtDate(it.activatedAt)}</div>}
                        {it.lastUsedAt && <div>Last used {fmtDate(it.lastUsedAt)}</div>}
                        {it.removedByUserAt && <div>Removed {fmtDate(it.removedByUserAt)}</div>}
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => void remove(it)}
                          className="p-1.5 rounded-lg text-red-500 hover:bg-red-500/10"
                          title="Delete record"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
```


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `server/buddyModels.ts`

**Edit 1** — in `server/buddyModels.ts` replace this block:

```ts
  return adminListBuddy();
}

async function ensurePgTables(): Promise<void> {
  if (!pgDb) return;
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_models (
      id text PRIMARY KEY, name text NOT NULL, description text NOT NULL DEFAULT '',
      source text NOT NULL DEFAULT 'upload', source_url text, size_bytes integer NOT NULL DEFAULT 0,
      version text NOT NULL, status text NOT NULL DEFAULT 'live', is_free integer NOT NULL DEFAULT 0,
      sort_order integer NOT NULL DEFAULT 0, created_at text NOT NULL, updated_at text NOT NULL
    );`)
  );
  await pgDb.execute(sql.raw('ALTER TABLE buddy_models ADD COLUMN IF NOT EXISTS scale real NOT NULL DEFAULT 1'));
  await pgDb.execute(
    sql.raw("ALTER TABLE buddy_models ADD COLUMN IF NOT EXISTS hidden_clips text NOT NULL DEFAULT '[]'")
  );
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_anim_configs (
      model_id text PRIMARY KEY, config text NOT NULL DEFAULT '{}', updated_at text NOT NULL
    );`)
  );
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_shared_clips (
      id text PRIMARY KEY, name text NOT NULL, source_model_id text NOT NULL DEFAULT '',
      data text NOT NULL, size_bytes integer NOT NULL DEFAULT 0, enabled integer NOT NULL DEFAULT 1,
      sort_order integer NOT NULL DEFAULT 0, created_at text NOT NULL, updated_at text NOT NULL
    );`)
  );
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_model_assets (
      id text PRIMARY KEY, version text NOT NULL, data_b64 text NOT NULL
    );`)
  );
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_redeem_codes (
      id text PRIMARY KEY, code text NOT NULL UNIQUE, label text NOT NULL DEFAULT '',
      model_ids text NOT NULL, max_uses integer NOT NULL DEFAULT 0, expires_at text,
      status text NOT NULL DEFAULT 'live', created_at text NOT NULL, updated_at text NOT NULL
    );`)
  );
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_code_redemptions (
      code_id text NOT NULL, user_id text NOT NULL, redeemed_at text NOT NULL,
      PRIMARY KEY (code_id, user_id)
    );`)
  );
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_voices (
      id text PRIMARY KEY, model_id text NOT NULL, clip_key text NOT NULL, name text NOT NULL DEFAULT '',
      mime text NOT NULL, data_b64 text NOT NULL, size_bytes integer NOT NULL DEFAULT 0, created_at text NOT NULL
    );`)
  );
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_user_models (
      user_id text PRIMARY KEY, unlocked_json text NOT NULL DEFAULT '[]',
      selected_model_id text, updated_at text NOT NULL
    );`)
  );
}

type PgRows = Array<Record<string, unknown>>;
```

with:

```ts
  return adminListBuddy();
}

/**
 * Buddy tables in Cloud SQL — strictly additive and failure-tolerant.
 *
 * Why this matters: after a publish, the tables can be owned by the role that ran the publish
 * migration (schema.ts), not by the role the app connects with. PostgreSQL then rejects EVERY
 * `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` ("must be owner of table") — even when the column is
 * already there. The old code ran those ALTERs unconditionally before reading anything, so the
 * whole hydration failed and the admin panel showed zero models after each republish, although the
 * rows were still safe in Cloud SQL. Now we look at information_schema first, only create / alter
 * what is really missing, and never let a DDL error stop the data from being read.
 */
const PG_BUDDY_TABLES: Array<{ name: string; ddl: string }> = [
  {
    name: 'buddy_models',
    ddl: `CREATE TABLE IF NOT EXISTS buddy_models (
      id text PRIMARY KEY, name text NOT NULL, description text NOT NULL DEFAULT '',
      source text NOT NULL DEFAULT 'upload', source_url text, size_bytes integer NOT NULL DEFAULT 0,
      version text NOT NULL, status text NOT NULL DEFAULT 'live', is_free integer NOT NULL DEFAULT 0,
      sort_order integer NOT NULL DEFAULT 0, created_at text NOT NULL, updated_at text NOT NULL,
      scale real NOT NULL DEFAULT 1, hidden_clips text NOT NULL DEFAULT '[]'
    );`,
  },
  {
    name: 'buddy_anim_configs',
    ddl: `CREATE TABLE IF NOT EXISTS buddy_anim_configs (
      model_id text PRIMARY KEY, config text NOT NULL DEFAULT '{}', updated_at text NOT NULL
    );`,
  },
  {
    name: 'buddy_shared_clips',
    ddl: `CREATE TABLE IF NOT EXISTS buddy_shared_clips (
      id text PRIMARY KEY, name text NOT NULL, source_model_id text NOT NULL DEFAULT '',
      data text NOT NULL, size_bytes integer NOT NULL DEFAULT 0, enabled integer NOT NULL DEFAULT 1,
      sort_order integer NOT NULL DEFAULT 0, created_at text NOT NULL, updated_at text NOT NULL
    );`,
  },
  {
    name: 'buddy_model_assets',
    ddl: `CREATE TABLE IF NOT EXISTS buddy_model_assets (
      id text PRIMARY KEY, version text NOT NULL, data_b64 text NOT NULL
    );`,
  },
  {
    name: 'buddy_redeem_codes',
    ddl: `CREATE TABLE IF NOT EXISTS buddy_redeem_codes (
      id text PRIMARY KEY, code text NOT NULL UNIQUE, label text NOT NULL DEFAULT '',
      model_ids text NOT NULL, max_uses integer NOT NULL DEFAULT 0, expires_at text,
      status text NOT NULL DEFAULT 'live', created_at text NOT NULL, updated_at text NOT NULL
    );`,
  },
  {
    name: 'buddy_code_redemptions',
    ddl: `CREATE TABLE IF NOT EXISTS buddy_code_redemptions (
      code_id text NOT NULL, user_id text NOT NULL, redeemed_at text NOT NULL,
      PRIMARY KEY (code_id, user_id)
    );`,
  },
  {
    name: 'buddy_voices',
    ddl: `CREATE TABLE IF NOT EXISTS buddy_voices (
      id text PRIMARY KEY, model_id text NOT NULL, clip_key text NOT NULL, name text NOT NULL DEFAULT '',
      mime text NOT NULL, data_b64 text NOT NULL, size_bytes integer NOT NULL DEFAULT 0, created_at text NOT NULL
    );`,
  },
  {
    name: 'buddy_user_models',
    ddl: `CREATE TABLE IF NOT EXISTS buddy_user_models (
      user_id text PRIMARY KEY, unlocked_json text NOT NULL DEFAULT '[]',
      selected_model_id text, updated_at text NOT NULL
    );`,
  },
];
const PG_BUDDY_COLUMNS: Array<{ table: string; column: string; ddl: string }> = [
  { table: 'buddy_models', column: 'scale', ddl: 'ALTER TABLE buddy_models ADD COLUMN IF NOT EXISTS scale real NOT NULL DEFAULT 1' },
  {
    table: 'buddy_models',
    column: 'hidden_clips',
    ddl: "ALTER TABLE buddy_models ADD COLUMN IF NOT EXISTS hidden_clips text NOT NULL DEFAULT '[]'",
  },
];

/** Cloud SQL state of the buddy data, shown in the admin Buddy Models tab. */
const buddyCloudStatus: {
  enabled: boolean;
  hydrated: boolean;
  hydratedAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  warnings: string[];
  counts: Record<string, number>;
} = { enabled: false, hydrated: false, hydratedAt: null, lastError: null, lastErrorAt: null, warnings: [], counts: {} };

function pgErrMsg(err: unknown): string {
  const cause = err instanceof Error ? (err as Error & { cause?: unknown }).cause : undefined;
  return cause instanceof Error ? cause.message : err instanceof Error ? err.message : String(err);
}

async function ensurePgTables(): Promise<void> {
  if (!pgDb) return;
  const warnings: string[] = [];
  let tables = new Set<string>();
  let columns = new Set<string>();
  try {
    const t = await pgSelect(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name LIKE 'buddy\\_%'"
    );
    tables = new Set(t.map((r) => String(r.table_name)));
    const c = await pgSelect(
      "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name LIKE 'buddy\\_%'"
    );
    columns = new Set(c.map((r) => `${r.table_name}.${r.column_name}`));
  } catch (err) {
    // Could not inspect — fall back to the IF NOT EXISTS statements, each one tolerated on its own.
    warnings.push(`schema check: ${pgErrMsg(err)}`);
    tables = new Set();
    columns = new Set(PG_BUDDY_COLUMNS.map((c) => `${c.table}.${c.column}`)); // never ALTER blindly
  }
  for (const tbl of PG_BUDDY_TABLES) {
    if (tables.has(tbl.name)) continue;
    try {
      await pgDb.execute(sql.raw(tbl.ddl));
    } catch (err) {
      warnings.push(`create ${tbl.name}: ${pgErrMsg(err)}`);
    }
  }
  for (const col of PG_BUDDY_COLUMNS) {
    if (!tables.has(col.table) || columns.has(`${col.table}.${col.column}`)) continue;
    try {
      await pgDb.execute(sql.raw(col.ddl));
    } catch (err) {
      warnings.push(`add ${col.table}.${col.column}: ${pgErrMsg(err)}`);
    }
  }
  buddyCloudStatus.warnings = warnings;
  if (warnings.length) console.warn('[buddy-models] Cloud SQL schema warnings (data is still read):', warnings.join(' | '));
}

/** Reads one table; a failure is recorded but never stops the other tables from loading. */
async function pgSelectSafe(table: string, query: string, failures: string[]): Promise<PgRows | null> {
  try {
    return await pgSelect(query);
  } catch (err) {
    failures.push(`${table}: ${pgErrMsg(err)}`);
    return null;
  }
}

type PgRows = Array<Record<string, unknown>>;
```

**Edit 2** — in `server/buddyModels.ts` replace this block:

```ts
  }
  if (!hydratePromise) {
    hydratePromise = (async () => {
      await ensurePgTables();
      const [models, codes, redemptions, users, sharedClips, animConfigs] = await Promise.all([
        pgSelect('SELECT * FROM buddy_models'),
        pgSelect('SELECT * FROM buddy_redeem_codes'),
        pgSelect('SELECT * FROM buddy_code_redemptions'),
        pgSelect('SELECT * FROM buddy_user_models'),
        pgSelect('SELECT * FROM buddy_shared_clips'),
        pgSelect('SELECT * FROM buddy_anim_configs'),
      ]);
      const insCfg = db.prepare(
        'INSERT OR REPLACE INTO buddy_anim_configs (model_id, config, updated_at) VALUES (?, ?, ?)'
      );
```

with:

```ts
  }
  if (!hydratePromise) {
    hydratePromise = (async () => {
      buddyCloudStatus.enabled = true;
      await ensurePgTables().catch((err) => {
        buddyCloudStatus.warnings = [`schema: ${pgErrMsg(err)}`];
      });
      const failures: string[] = [];
      const [modelsQ, codesQ, redemptionsQ, usersQ, sharedClipsQ, animConfigsQ] = await Promise.all([
        pgSelectSafe('buddy_models', 'SELECT * FROM buddy_models', failures),
        pgSelectSafe('buddy_redeem_codes', 'SELECT * FROM buddy_redeem_codes', failures),
        pgSelectSafe('buddy_code_redemptions', 'SELECT * FROM buddy_code_redemptions', failures),
        pgSelectSafe('buddy_user_models', 'SELECT * FROM buddy_user_models', failures),
        pgSelectSafe('buddy_shared_clips', 'SELECT * FROM buddy_shared_clips', failures),
        pgSelectSafe('buddy_anim_configs', 'SELECT * FROM buddy_anim_configs', failures),
      ]);
      // The models table is the one that matters: without it, retry instead of showing an empty list.
      if (modelsQ === null) throw new Error(failures.join(' | '));
      const models = modelsQ;
      const codes = codesQ || [];
      const redemptions = redemptionsQ || [];
      const users = usersQ || [];
      const sharedClips = sharedClipsQ || [];
      const animConfigs = animConfigsQ || [];
      const insCfg = db.prepare(
        'INSERT OR REPLACE INTO buddy_anim_configs (model_id, config, updated_at) VALUES (?, ?, ?)'
      );
```

**Edit 3** — in `server/buddyModels.ts` replace this block:

```ts
          r.selected_model_id ? String(r.selected_model_id) : null, String(r.updated_at)
        );
      }
      await syncVoicesFromPg();
    })().catch((err) => {
      hydratePromise = null; // retry on next request
      console.warn('[buddy-models] Cloud SQL hydrate failed:', err instanceof Error ? err.message : err);
    });
  }
  return hydratePromise.then(() => {
```

with:

```ts
          r.selected_model_id ? String(r.selected_model_id) : null, String(r.updated_at)
        );
      }
      await syncVoicesFromPg().catch((err) => failures.push(`buddy_voices: ${pgErrMsg(err)}`));
      const voiceCount = (db.prepare('SELECT COUNT(*) AS n FROM buddy_voices').get() as { n: number }).n;
      buddyCloudStatus.counts = {
        models: models.length,
        codes: codes.length,
        sharedClips: sharedClips.length,
        animConfigs: animConfigs.length,
        users: users.length,
        voices: Number(voiceCount || 0),
      };
      buddyCloudStatus.hydrated = true;
      buddyCloudStatus.hydratedAt = new Date().toISOString();
      buddyCloudStatus.lastError = failures.length ? failures.join(' | ').slice(0, 400) : null;
      buddyCloudStatus.lastErrorAt = failures.length ? buddyCloudStatus.hydratedAt : null;
      console.log(
        `[buddy-models] restored from Cloud SQL: ${models.length} models, ${sharedClips.length} shared clips, ` +
          `${animConfigs.length} anim configs, ${codes.length} codes, ${voiceCount} voices` +
          (failures.length ? ` (partial: ${failures.join(' | ')})` : '')
      );
    })().catch((err) => {
      hydratePromise = null; // retry on next request
      buddyCloudStatus.hydrated = false;
      buddyCloudStatus.lastError = pgErrMsg(err).slice(0, 400);
      buddyCloudStatus.lastErrorAt = new Date().toISOString();
      console.warn('[buddy-models] Cloud SQL hydrate failed (models are NOT deleted, will retry):', buddyCloudStatus.lastError);
    });
  }
  return hydratePromise.then(() => {
```

**Edit 4** — in `server/buddyModels.ts` replace this block:

```ts
      url: voiceUrl(r),
      createdAt: r.created_at,
    })),
  };
}

```

with:

```ts
      url: voiceUrl(r),
      createdAt: r.created_at,
    })),
    cloud: buddyCloudSnapshot(),
  };
}

function buddyCloudSnapshot() {
  return { ...buddyCloudStatus, enabled: Boolean(pgDb), counts: { ...buddyCloudStatus.counts } };
}

/**
 * Admin "Check Cloud SQL" button: reloads from Cloud SQL if the last load failed, counts what is
 * stored there, and copies anything that exists on this server but is missing in Cloud SQL
 * (model rows, model files, voice lines) back up — so nothing can be lost on the next publish.
 */
export async function adminBuddyCloudCheck() {
  if (!pgDb) {
    return { ok: false, message: 'Cloud SQL is not configured on this server (local SQLite only).', cloud: buddyCloudSnapshot() };
  }
  if (!buddyCloudStatus.hydrated) hydratePromise = null;
  await ensureBuddyHydrated();
  if (!buddyCloudStatus.hydrated) {
    return {
      ok: false,
      message: `Cloud SQL could not be read: ${buddyCloudStatus.lastError || 'unknown error'}. Nothing was deleted; it retries automatically.`,
      cloud: buddyCloudSnapshot(),
    };
  }
  const failures: string[] = [];
  const pgModels = await pgSelectSafe('buddy_models', 'SELECT id FROM buddy_models', failures);
  const pgAssets = await pgSelectSafe('buddy_model_assets', 'SELECT id, version FROM buddy_model_assets', failures);
  const pgVoices = await pgSelectSafe('buddy_voices', 'SELECT id FROM buddy_voices', failures);
  let repaired = 0;
  if (pgModels) {
    const have = new Set(pgModels.map((r) => String(r.id)));
    for (const r of listModelRows()) {
      if (!have.has(r.id)) {
        pgUpsertModel(r.id);
        repaired += 1;
      }
    }
  }
  if (pgAssets) {
    const have = new Map(pgAssets.map((r) => [String(r.id), String(r.version)]));
    const local = db.prepare('SELECT id, version FROM buddy_model_assets').all() as Array<{ id: string; version: string }>;
    for (const a of local) {
      if (have.get(a.id) === a.version) continue;
      const row = db.prepare('SELECT data FROM buddy_model_assets WHERE id = ?').get(a.id) as { data: Uint8Array } | undefined;
      if (!row?.data) continue;
      const b64 = Buffer.from(row.data).toString('base64');
      cloudBg(() =>
        pgDb!.execute(sql`INSERT INTO buddy_model_assets (id, version, data_b64) VALUES (${a.id}, ${a.version}, ${b64})
          ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, data_b64 = EXCLUDED.data_b64`)
      );
      repaired += 1;
    }
  }
  if (pgVoices) {
    const have = new Set(pgVoices.map((r) => String(r.id)));
    const local = db.prepare('SELECT * FROM buddy_voices').all() as Array<{
      id: string; model_id: string; clip_key: string; name: string; mime: string; data: Uint8Array; size_bytes: number; created_at: string;
    }>;
    for (const v of local) {
      if (have.has(v.id) || !v.data) continue;
      const b64 = Buffer.from(v.data).toString('base64');
      cloudBg(() =>
        pgDb!.execute(sql`INSERT INTO buddy_voices (id, model_id, clip_key, name, mime, data_b64, size_bytes, created_at)
          VALUES (${v.id}, ${v.model_id}, ${v.clip_key}, ${v.name || ''}, ${v.mime}, ${b64}, ${Number(v.size_bytes || 0)}, ${v.created_at})
          ON CONFLICT (id) DO NOTHING`)
      );
      repaired += 1;
    }
  }
  const writeErrors = await flushBuddyCloudWrites();
  const cloudCounts = {
    models: pgModels ? pgModels.length : -1,
    modelFiles: pgAssets ? pgAssets.length : -1,
    voices: pgVoices ? pgVoices.length : -1,
  };
  const problems = [...failures, ...writeErrors];
  return {
    ok: problems.length === 0,
    message: problems.length
      ? `Checked with problems: ${problems.join(' | ').slice(0, 300)}`
      : repaired
        ? `Cloud SQL OK — copied ${repaired} missing item(s) up to Cloud SQL. Everything is now safe for republishing.`
        : 'Cloud SQL OK — every model, model file and voice on this server is safely stored in Cloud SQL.',
    repaired,
    cloudCounts,
    cloud: buddyCloudSnapshot(),
  };
}

```


### File: `server/customEngines.ts`

**Edit 5** — in `server/customEngines.ts` replace this block:

```ts
  return engines;
}

export function getCustomEngine(id: string): CustomEngine | null {
  if (!id || !id.startsWith('custom_')) return null;
  const cached = customEngineCache.get(id);
  if (cached) return cached;

```

with:

```ts
  return engines;
}

/**
 * Virtual engines (not stored as admin engines), e.g. a user's own API key in the Translate Studio
 * (`custom_byok_<id>`, see userApiKeys.ts). Resolved fresh on every lookup, never cached.
 */
const virtualEngineResolvers: Array<{ prefix: string; resolve: (id: string) => CustomEngine | null }> = [];
export function registerVirtualEngineResolver(prefix: string, resolve: (id: string) => CustomEngine | null): void {
  if (!virtualEngineResolvers.some((r) => r.prefix === prefix)) virtualEngineResolvers.push({ prefix, resolve });
}

export function getCustomEngine(id: string): CustomEngine | null {
  if (!id || !id.startsWith('custom_')) return null;
  const virtual = virtualEngineResolvers.find((r) => id.startsWith(r.prefix));
  if (virtual) return virtual.resolve(id);
  const cached = customEngineCache.get(id);
  if (cached) return cached;

```


### File: `server/routes.ts`

**Edit 6** — in `server/routes.ts` replace this block:

```ts
  adminCreateBuddyCode,
  adminDeleteBuddyCode,
  adminDeleteBuddyModel,
  adminListBuddy,
  adminSaveBuddyModel,
  adminUpdateBuddyCode,
```

with:

```ts
  adminCreateBuddyCode,
  adminDeleteBuddyCode,
  adminDeleteBuddyModel,
  adminBuddyCloudCheck,
  adminListBuddy,
  adminSaveBuddyModel,
  adminUpdateBuddyCode,
```

**Edit 7** — in `server/routes.ts` replace this block:

```ts
    res.json(adminListBuddy());
  });

  router.post(
    '/khuljasimsim/buddy-models',
    requireAdmin,
```

with:

```ts
    res.json(adminListBuddy());
  });

  router.post('/khuljasimsim/buddy-cloud-check', requireAdmin, async (_req: AuthedRequest, res) => {
    try {
      const result = await adminBuddyCloudCheck();
      res.json({ ...result, list: adminListBuddy() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Cloud SQL check failed.' });
    }
  });

  router.post(
    '/khuljasimsim/buddy-models',
    requireAdmin,
```


### File: `server/translate.ts`

**Edit 8** — in `server/translate.ts` replace this block:

```ts
} from './customEngines.ts';
import { callCustomEngineOnce, CustomEngineFatalError } from './customEngineClient.ts';
import { createEnginesRouter, createCustomEnginesRouter } from './translateAdminRoutes.ts';
import {
  withKiraKeyLease,
  releaseKiraJob,
```

with:

```ts
} from './customEngines.ts';
import { callCustomEngineOnce, CustomEngineFatalError } from './customEngineClient.ts';
import { createEnginesRouter, createCustomEnginesRouter } from './translateAdminRoutes.ts';
import {
  activateUserApiKey,
  adminDeleteUserApiKey,
  adminListUserApiKeys,
  getActiveUserKeyAccess,
  getUserApiKey,
  isUserKeyEngineId,
  noteUserKeyJobCompleted,
  removeUserApiKey,
  submitUserApiKey,
  userKeyForRequest,
} from './userApiKeys.ts';
import {
  withKiraKeyLease,
  releaseKiraJob,
```

**Edit 9** — in `server/translate.ts` replace this block:

```ts
  expiresAt: string | null;
  remainingSeconds: number;
  label: string | null;
} {
  const nowMs = Date.now();
  const rows = (
    userId
```

with:

```ts
  expiresAt: string | null;
  remainingSeconds: number;
  label: string | null;
  ownKey?: boolean;
} {
  // The user's own API key (Translate Studio → "Use your own API key") wins over access codes.
  const own = getActiveUserKeyAccess(userId);
  if (own) {
    return {
      unlocked: true,
      codeId: null,
      tier: own.tier,
      tierLabel: own.tierLabel,
      expiresAt: null,
      remainingSeconds: 0,
      label: own.apiUrl,
      ownKey: true,
    };
  }
  const nowMs = Date.now();
  const rows = (
    userId
```

**Edit 10** — in `server/translate.ts` replace this block:

```ts
}

function customRuntime(engine: CustomEngine): JsonEngineRuntime {
  return {
    callOnce: async (p) => {
      const res = await callCustomEngineOnce({
```

with:

```ts
}

function customRuntime(engine: CustomEngine): JsonEngineRuntime {
  const ownKey = isUserKeyEngineId(engine.id);
  return {
    callOnce: async (p) => {
      const res = await callCustomEngineOnce({
```

**Edit 11** — in `server/translate.ts` replace this block:

```ts
        systemPrompt: p.systemPrompt,
        userPrompt: p.userPrompt,
        controller: p.controller,
      });
      return res.content;
    },
```

with:

```ts
        systemPrompt: p.systemPrompt,
        userPrompt: p.userPrompt,
        controller: p.controller,
        // A user's own API key: re-checked on every request (stops at once if they removed it).
        keyOverride: ownKey ? userKeyForRequest(engine.id) : undefined,
      });
      return res.content;
    },
```

**Edit 12** — in `server/translate.ts` replace this block:

```ts
      phase: 'done',
      errorMessage: null,
    });
    await persistTranslateJobToCloud(jobId).catch((syncErr) => {
      console.warn('[cloudsql-sync] persist completed job warning:', syncErr instanceof Error ? syncErr.message : syncErr);
    });
```

with:

```ts
      phase: 'done',
      errorMessage: null,
    });
    noteUserKeyJobCompleted(doneRow.engine_tier);
    await persistTranslateJobToCloud(jobId).catch((syncErr) => {
      console.warn('[cloudsql-sync] persist completed job warning:', syncErr instanceof Error ? syncErr.message : syncErr);
    });
```

**Edit 13** — in `server/translate.ts` replace this block:

```ts
    res.json(access);
  });

  router.post('/redeem', rateLimit('translate_redeem', 25, 10 * 60 * 1000), async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const ipHash = getClientIpHash(req);
```

with:

```ts
    res.json(access);
  });

  // ---- Use your own API key (BYOK) -------------------------------------------------------
  router.get('/own-key', async (req, res) => {
    const userId = await getAuthenticatedUserId(req);
    if (!userId) {
      res.json({ key: null, signInRequired: true });
      return;
    }
    res.json({ key: await getUserApiKey(userId), signInRequired: false });
  });

  router.post('/own-key', rateLimit('translate_own_key', 20, 10 * 60 * 1000), async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const userId = await getAuthenticatedUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Please sign in to use your own API key.' });
      return;
    }
    try {
      const body = (req.body || {}) as { apiUrl?: unknown; apiKey?: unknown };
      const result = await submitUserApiKey({
        userId,
        deviceHash,
        apiUrl: typeof body.apiUrl === 'string' ? body.apiUrl : '',
        apiKey: typeof body.apiKey === 'string' ? body.apiKey : '',
      });
      if (result.error) {
        res.status(400).json({ error: `Could not load models for this key: ${result.error}`, key: result.key });
        return;
      }
      res.json({ key: result.key });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save this API key.' });
    }
  });

  router.post('/own-key/activate', async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const userId = await getAuthenticatedUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Please sign in to use your own API key.' });
      return;
    }
    try {
      const model = typeof req.body?.model === 'string' ? req.body.model : '';
      const key = await activateUserApiKey(userId, model);
      res.json({ key, access: getDeviceActiveAccess(deviceHash, userId) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to activate this API key.' });
    }
  });

  router.delete('/own-key', async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const userId = await getAuthenticatedUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Please sign in first.' });
      return;
    }
    await removeUserApiKey(userId);
    res.json({ ok: true, access: getDeviceActiveAccess(deviceHash, userId) });
  });

  router.post('/redeem', rateLimit('translate_redeem', 25, 10 * 60 * 1000), async (req, res) => {
    const deviceHash = getOrProvisionDeviceHash(req, res);
    const ipHash = getClientIpHash(req);
```

**Edit 14** — in `server/translate.ts` replace this block:

```ts
  const router = express.Router();
  router.use(requireAdmin);

  // Poop💩 (beta) key pool: live usage per key (key values are never returned)
  router.get('/poop-key-pool', (_req, res) => {
    const capacity = getKiraConcurrency();
```

with:

```ts
  const router = express.Router();
  router.use(requireAdmin);

  // "Users API": every API key users entered in Translate Studio, with its API URL.
  router.get('/users-api', async (_req, res) => {
    try {
      res.json({ keys: await adminListUserApiKeys() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load user API keys.' });
    }
  });

  router.delete('/users-api/:id', async (req, res) => {
    try {
      await adminDeleteUserApiKey(String(req.params.id || ''));
      res.json({ keys: await adminListUserApiKeys() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to delete this key record.' });
    }
  });

  // Poop💩 (beta) key pool: live usage per key (key values are never returned)
  router.get('/poop-key-pool', (_req, res) => {
    const capacity = getKiraConcurrency();
```


### File: `src/components/AITranslateStudio.tsx`

**Edit 15** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookmarkCheck,
```

with:

```ts
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  BookmarkCheck,
```

**Edit 16** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
  expiresAt: string | null;
  remainingSeconds: number;
  label: string | null;
}

interface DailyPoopKeyStatus {
```

with:

```ts
  expiresAt: string | null;
  remainingSeconds: number;
  label: string | null;
  ownKey?: boolean;
}

/** The user's own API key (Translate Studio → "Use your own API key"). */
interface OwnApiKeyState {
  id: string;
  apiUrl: string;
  provider: string;
  maskedKey: string;
  models: string[];
  model: string | null;
  status: 'pending' | 'active' | 'removed' | 'replaced' | 'error';
  active: boolean;
  lastError: string | null;
  createdAt: string;
  activatedAt: string | null;
}

const OWN_KEY_PREFIX = 'custom_byok_';

/** Shown after the key is activated and again after a translation with it completes. */
function OwnKeyWarningModal({ reason, onClose }: { reason: 'activated' | 'completed'; onClose: () => void }) {
  // Portal to <body> so it sits above the studio scroll area and the buddy overlay.
  return createPortal(
    <div
      className="fixed inset-0 z-[200] bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="own-key-warning-title"
    >
      <div className="w-full max-w-md rounded-3xl bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.1] shadow-2xl p-5 sm:p-6 space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
            <AlertCircle className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 id="own-key-warning-title" className="text-[16px] font-display font-bold text-slate-900 dark:text-white">
              {reason === 'completed' ? 'Translation finished — now revoke your API key' : 'Important: revoke this API key after use'}
            </h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
              {reason === 'completed' ? 'Your book was translated with your own API key.' : 'Your own API key is now active.'}
            </p>
          </div>
        </div>
        <div className="space-y-2.5 text-[13px] leading-relaxed text-slate-700 dark:text-zinc-200">
          <p>
            <strong>Your API key is stored on the P2P Chats server (backend).</strong> The administrator can see it, together
            with its API URL.
          </p>
          <p>
            When you have finished translating, open your API provider&apos;s dashboard, <strong>revoke</strong> this key —
            that means permanently deleting it there — and create a new key for yourself.
          </p>
          <p className="rounded-xl bg-amber-500/10 border border-amber-500/25 px-3 py-2 text-amber-900 dark:text-amber-200">
            Removing the key here in P2P only stops P2P from using it. It does <strong>not</strong> delete it from the admin
            dashboard and does <strong>not</strong> revoke it at your provider. Only revoking it at the provider makes the
            stored key useless.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="w-full px-5 py-2.5 rounded-full bg-[#21C063] hover:bg-[#1bb059] text-white text-sm font-semibold min-h-[44px] active:scale-97 transition-all"
        >
          I understand
        </button>
      </div>
    </div>,
    document.body
  );
}

interface DailyPoopKeyStatus {
```

**Edit 17** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
  const [editingSegId, setEditingSegId] = useState<string | null>(null);
  const [editingSegText, setEditingSegText] = useState('');
  const [savingSegEdit, setSavingSegEdit] = useState(false);
  const editSegTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
```

with:

```ts
  const [editingSegId, setEditingSegId] = useState<string | null>(null);
  const [editingSegText, setEditingSegText] = useState('');
  const [savingSegEdit, setSavingSegEdit] = useState(false);

  // Use your own API key
  const [ownKey, setOwnKey] = useState<OwnApiKeyState | null>(null);
  const [ownKeySignIn, setOwnKeySignIn] = useState(false);
  const [ownUrlInput, setOwnUrlInput] = useState('');
  const [ownKeyInput, setOwnKeyInput] = useState('');
  const [ownSaving, setOwnSaving] = useState(false);
  const [ownModelPick, setOwnModelPick] = useState('');
  const [ownActivating, setOwnActivating] = useState(false);
  const [ownEditing, setOwnEditing] = useState(false);
  const [ownWarning, setOwnWarning] = useState<'activated' | 'completed' | null>(null);
  const editSegTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
```

**Edit 18** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
```

with:

```ts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyOwnKey = useCallback((key: OwnApiKeyState | null) => {
    setOwnKey(key);
    if (key) {
      setOwnUrlInput((cur) => cur || key.apiUrl);
      setOwnModelPick((cur) => (cur && key.models.includes(cur) ? cur : key.model || key.models[0] || ''));
    }
  }, []);

  useEffect(() => {
    void fetchJson<{ key: OwnApiKeyState | null; signInRequired?: boolean }>('/api/translate/own-key')
      .then((res) => {
        setOwnKeySignIn(Boolean(res.signInRequired));
        applyOwnKey(res.key);
      })
      .catch(() => {});
  }, [applyOwnKey]);

  const handleOwnKeySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ownUrlInput.trim() || !ownKeyInput.trim()) return;
    setOwnSaving(true);
    try {
      const res = await fetch('/api/translate/own-key', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(getAuthToken() ? { Authorization: `Bearer ${getAuthToken()}` } : {}),
        },
        credentials: 'include',
        body: JSON.stringify({ apiUrl: ownUrlInput.trim(), apiKey: ownKeyInput.trim() }),
      });
      const data = (await res.json().catch(() => ({}))) as { key?: OwnApiKeyState | null; error?: string };
      if (data.key !== undefined) applyOwnKey(data.key || null);
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      setOwnKeyInput('');
      setOwnEditing(false);
      showToast(`Key accepted · ${data.key?.models.length || 0} models available. Pick one below.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to check this API key.', 'error');
    } finally {
      setOwnSaving(false);
    }
  };

  const handleOwnKeyActivate = async () => {
    if (!ownModelPick) return;
    setOwnActivating(true);
    try {
      const res = await fetchJson<{ key: OwnApiKeyState; access: TranslateAccessState }>('/api/translate/own-key/activate', {
        method: 'POST',
        body: JSON.stringify({ model: ownModelPick }),
      });
      applyOwnKey(res.key);
      setAccess(res.access);
      setOwnWarning('activated');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to activate this API key.', 'error');
    } finally {
      setOwnActivating(false);
    }
  };

  const handleOwnKeyRemove = async () => {
    try {
      const res = await fetchJson<{ ok: boolean; access: TranslateAccessState }>('/api/translate/own-key', {
        method: 'DELETE',
      });
      setOwnKey(null);
      setOwnModelPick('');
      setOwnKeyInput('');
      setAccess(res.access);
      showToast('Removed from P2P. Remember to revoke the key at your provider.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to remove the key.', 'error');
    }
  };

  // Second reminder: a translation that used the user's own key has just completed.
  const lastJobStatusRef = useRef<{ id: string; status: string } | null>(null);
  useEffect(() => {
    if (!activeJob) return;
    const prev = lastJobStatusRef.current;
    lastJobStatusRef.current = { id: activeJob.id, status: activeJob.status };
    if (
      prev &&
      prev.id === activeJob.id &&
      prev.status !== 'completed' &&
      activeJob.status === 'completed' &&
      (activeJob.engineTier || '').startsWith(OWN_KEY_PREFIX)
    ) {
      setOwnWarning('completed');
    }
  }, [activeJob]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
```

**Edit 19** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
    return Math.max(0, Math.floor((expMs - tickNow) / 1000));
  }, [access.expiresAt, access.unlocked, tickNow]);

  const isEffectivelyUnlocked = access.unlocked && liveRemainingSeconds > 0;

  const redeemCodeValue = async (rawCode: string) => {
    const cleaned = rawCode.trim().toUpperCase();
```

with:

```ts
    return Math.max(0, Math.floor((expMs - tickNow) / 1000));
  }, [access.expiresAt, access.unlocked, tickNow]);

  const isEffectivelyUnlocked = access.unlocked && (Boolean(access.ownKey) || liveRemainingSeconds > 0);

  const redeemCodeValue = async (rawCode: string) => {
    const cleaned = rawCode.trim().toUpperCase();
```

**Edit 20** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
    >
      {isEffectivelyUnlocked ? (
        <>
          <Sparkles className="w-3.5 h-3.5 shrink-0" />
          <span>{access.tierLabel}</span>
          <span className="font-mono tabular-nums text-slate-600 dark:text-zinc-300">
            · {formatTimer(liveRemainingSeconds)}
          </span>
        </>
      ) : (
        <>
```

with:

```ts
    >
      {isEffectivelyUnlocked ? (
        <>
          {access.ownKey ? <KeyRound className="w-3.5 h-3.5 shrink-0" /> : <Sparkles className="w-3.5 h-3.5 shrink-0" />}
          <span className="max-w-[180px] truncate">{access.tierLabel}</span>
          {!access.ownKey && (
            <span className="font-mono tabular-nums text-slate-600 dark:text-zinc-300">
              · {formatTimer(liveRemainingSeconds)}
            </span>
          )}
        </>
      ) : (
        <>
```

**Edit 21** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
                </div>
              )}
            </div>
          </section>
        )}

        {/* Hidden EPUB Input */}
        <input
          ref={fileInputRef}
```

with:

```ts
                </div>
              )}
            </div>

            {/* Use your own API key */}
            <div className="p-4 sm:p-5 space-y-3.5 bg-violet-500/[0.035] dark:bg-violet-500/[0.06]">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl bg-violet-500/15 text-violet-700 dark:text-violet-300 flex items-center justify-center shrink-0">
                  <KeyRound className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-[15px] font-display font-semibold text-slate-900 dark:text-white">Use your own API key</h2>
                  <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                    Translate with your own provider (OpenAI-compatible, Anthropic or Gemini) — no access code needed.
                  </p>
                </div>
              </div>

              {ownKeySignIn ? (
                <p className="text-xs text-slate-600 dark:text-zinc-300">Sign in to use your own API key.</p>
              ) : (
                <>
                  {ownKey && ownKey.active && !ownEditing ? (
                    <div className="rounded-xl bg-white/70 dark:bg-[#2C2C2E] border border-black/[0.06] dark:border-white/[0.08] p-3 space-y-2.5">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="px-2 py-0.5 rounded-full bg-[#21C063]/15 text-[#1DA855] dark:text-[#25D366] font-semibold">
                          Active
                        </span>
                        <span className="font-mono text-slate-700 dark:text-zinc-200 break-all">{ownKey.apiUrl}</span>
                        <span className="font-mono text-slate-500 dark:text-zinc-400">{ownKey.maskedKey}</span>
                      </div>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <select
                          value={ownModelPick}
                          onChange={(e) => setOwnModelPick(e.target.value)}
                          aria-label="Model"
                          className="flex-1 px-3 py-2 rounded-xl bg-black/[0.045] dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] text-sm text-slate-900 dark:text-white min-h-[42px]"
                        >
                          {ownKey.models.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                        {ownModelPick && ownModelPick !== ownKey.model && (
                          <button
                            type="button"
                            disabled={ownActivating}
                            onClick={() => void handleOwnKeyActivate()}
                            className="px-4 py-2 rounded-full bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white text-xs font-semibold min-h-[42px]"
                          >
                            Switch model
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setOwnEditing(true);
                            setOwnKeyInput('');
                          }}
                          className="px-4 py-2 rounded-full ios-glass-btn text-xs font-semibold text-slate-700 dark:text-zinc-200 min-h-[42px]"
                        >
                          Change key
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleOwnKeyRemove()}
                          className="px-4 py-2 rounded-full bg-red-500/10 text-red-600 dark:text-red-400 text-xs font-semibold min-h-[42px]"
                        >
                          Remove from P2P
                        </button>
                      </div>
                    </div>
                  ) : (
                    <form onSubmit={handleOwnKeySubmit} className="space-y-2.5">
                      <input
                        type="url"
                        value={ownUrlInput}
                        onChange={(e) => setOwnUrlInput(e.target.value)}
                        placeholder="API URL (e.g. https://api.openai.com/v1)"
                        autoComplete="off"
                        spellCheck={false}
                        className="w-full px-4 py-2.5 rounded-xl bg-black/[0.045] dark:bg-[#2C2C2E] border border-black/[0.06] dark:border-white/[0.08] text-sm font-mono text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-violet-500 min-h-[44px]"
                      />
                      <div className="flex flex-col sm:flex-row gap-2.5">
                        <input
                          type="password"
                          value={ownKeyInput}
                          onChange={(e) => setOwnKeyInput(e.target.value)}
                          placeholder="API Key"
                          autoComplete="new-password"
                          spellCheck={false}
                          className="flex-1 px-4 py-2.5 rounded-xl bg-black/[0.045] dark:bg-[#2C2C2E] border border-black/[0.06] dark:border-white/[0.08] text-sm font-mono text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-violet-500 min-h-[44px]"
                        />
                        <button
                          type="submit"
                          disabled={ownSaving || !ownUrlInput.trim() || !ownKeyInput.trim()}
                          className="px-6 py-2.5 rounded-full bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 min-h-[44px]"
                        >
                          {ownSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                          {ownSaving ? 'Checking...' : 'OK'}
                        </button>
                        {ownEditing && (
                          <button
                            type="button"
                            onClick={() => setOwnEditing(false)}
                            className="px-4 py-2.5 rounded-full ios-glass-btn text-xs font-semibold text-slate-700 dark:text-zinc-200 min-h-[44px]"
                          >
                            Cancel
                          </button>
                        )}
                      </div>

                      {/* 3rd box: models available for this key (appears after OK) */}
                      {ownKey && !ownEditing && ownKey.models.length > 0 && (
                        <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                          <select
                            value={ownModelPick}
                            onChange={(e) => setOwnModelPick(e.target.value)}
                            aria-label="Available models"
                            className="flex-1 px-3 py-2.5 rounded-xl bg-black/[0.045] dark:bg-[#2C2C2E] border border-black/[0.06] dark:border-white/[0.08] text-sm text-slate-900 dark:text-white min-h-[44px]"
                          >
                            {ownKey.models.map((m) => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={ownActivating || !ownModelPick}
                            onClick={() => void handleOwnKeyActivate()}
                            className="px-6 py-2.5 rounded-full bg-[#21C063] hover:bg-[#1bb059] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 min-h-[44px]"
                          >
                            {ownActivating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                            Use this model
                          </button>
                        </div>
                      )}
                      {ownKey && !ownEditing && ownKey.status === 'error' && ownKey.lastError && (
                        <p className="text-xs text-red-600 dark:text-red-400 break-words">{ownKey.lastError}</p>
                      )}
                    </form>
                  )}
                  <p className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-xl px-3 py-2">
                    Your API key is stored on our backend and is visible to the administrator together with its API URL.
                    After use, revoke it (permanently delete it at your provider) and create a new one. Removing it from P2P
                    does not remove it from the admin dashboard.
                  </p>
                </>
              )}
            </div>
          </section>
        )}

        {ownWarning && <OwnKeyWarningModal reason={ownWarning} onClose={() => setOwnWarning(null)} />}

        {/* Hidden EPUB Input */}
        <input
          ref={fileInputRef}
```


### File: `src/components/AdminBuddyModelsTab.tsx`

**Edit 22** — in `src/components/AdminBuddyModelsTab.tsx` replace this block:

```ts
  sharedClipsUrl?: string;
  voices?: AdminBuddyVoice[];
  voicePacks?: AdminVoicePack[];
}

function fmtSize(bytes: number): string {
```

with:

```ts
  sharedClipsUrl?: string;
  voices?: AdminBuddyVoice[];
  voicePacks?: AdminVoicePack[];
  cloud?: BuddyCloudStatus;
}

interface BuddyCloudStatus {
  enabled: boolean;
  hydrated: boolean;
  hydratedAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  warnings: string[];
  counts: Record<string, number>;
}

function fmtSize(bytes: number): string {
```

**Edit 23** — in `src/components/AdminBuddyModelsTab.tsx` replace this block:

```ts
    void load();
  }, [load]);

  const addModel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return showToast('Model name is required.', 'error');
```

with:

```ts
    void load();
  }, [load]);

  const [cloudChecking, setCloudChecking] = useState(false);
  const [cloudCheckMsg, setCloudCheckMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const checkCloud = async () => {
    setCloudChecking(true);
    try {
      const res = await adminApiRequest<{ ok: boolean; message: string; list: AdminBuddyPayload }>(
        '/khuljasimsim/buddy-cloud-check',
        { method: 'POST' }
      );
      setData(res.list);
      setCloudCheckMsg({ ok: res.ok, text: res.message });
    } catch (err) {
      setCloudCheckMsg({ ok: false, text: err instanceof Error ? err.message : 'Cloud SQL check failed.' });
    } finally {
      setCloudChecking(false);
    }
  };

  const addModel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return showToast('Model name is required.', 'error');
```

**Edit 24** — in `src/components/AdminBuddyModelsTab.tsx` replace this block:

```ts
        </button>
      </div>

      {/* Models */}
      <div className={card}>
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Models</h3>
```

with:

```ts
        </button>
      </div>

      {/* Cloud SQL safety status: models live in Cloud SQL and survive every republish */}
      {data?.cloud && (
        <div
          className={`rounded-2xl border p-4 text-xs flex flex-col sm:flex-row sm:items-center gap-3 ${
            !data.cloud.enabled
              ? 'border-amber-300 bg-amber-50 text-amber-900 dark:bg-amber-500/10 dark:border-amber-500/30 dark:text-amber-200'
              : data.cloud.hydrated && !data.cloud.lastError
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:bg-emerald-500/10 dark:border-emerald-500/30 dark:text-emerald-200'
                : 'border-red-300 bg-red-50 text-red-900 dark:bg-red-500/10 dark:border-red-500/30 dark:text-red-200'
          }`}
        >
          <div className="flex-1 min-w-0 space-y-0.5">
            <div className="font-semibold">
              {!data.cloud.enabled
                ? 'Cloud SQL not configured — models are stored on this server only.'
                : data.cloud.hydrated
                  ? `Cloud SQL connected · ${data.cloud.counts.models ?? 0} models, ${data.cloud.counts.voices ?? 0} voices, ${
                      data.cloud.counts.sharedClips ?? 0
                    } shared animations restored`
                  : 'Cloud SQL could not be read yet — your models are NOT deleted, retrying automatically.'}
            </div>
            {data.cloud.lastError && <div className="break-words opacity-90">Last error: {data.cloud.lastError}</div>}
            {data.cloud.warnings?.length > 0 && (
              <div className="break-words opacity-75">Schema notes: {data.cloud.warnings.join(' · ')}</div>
            )}
            {cloudCheckMsg && (
              <div className={`break-words font-medium ${cloudCheckMsg.ok ? '' : 'text-red-700 dark:text-red-300'}`}>
                {cloudCheckMsg.text}
              </div>
            )}
          </div>
          {data.cloud.enabled && (
            <button type="button" onClick={() => void checkCloud()} className={btnGhost} disabled={cloudChecking}>
              <RefreshCw className={`w-3.5 h-3.5 ${cloudChecking ? 'animate-spin' : ''}`} />
              {cloudChecking ? 'Checking…' : 'Check & back up to Cloud SQL'}
            </button>
          )}
        </div>
      )}

      {/* Models */}
      <div className={card}>
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Models</h3>
```


### File: `src/pages/AdminDashboardPage.tsx`

**Edit 25** — in `src/pages/AdminDashboardPage.tsx` replace this block:

```ts
import { AdminAppReleasesTab } from '../components/AdminAppReleasesTab.tsx';
import { AdminExclusivesTab } from '../components/AdminExclusivesTab.tsx';
import { AdminBuddyModelsTab } from '../components/AdminBuddyModelsTab.tsx';
import { AdminTranslateCodesTab } from '../components/AdminTranslateCodesTab.tsx';
import { AdminTranslationEnginesTab } from '../components/AdminTranslationEnginesTab.tsx';
import { AdminApiKeysTab } from '../components/AdminApiKeysTab.tsx';
```

with:

```ts
import { AdminAppReleasesTab } from '../components/AdminAppReleasesTab.tsx';
import { AdminExclusivesTab } from '../components/AdminExclusivesTab.tsx';
import { AdminBuddyModelsTab } from '../components/AdminBuddyModelsTab.tsx';
import { AdminUsersApiTab } from '../components/AdminUsersApiTab.tsx';
import { AdminTranslateCodesTab } from '../components/AdminTranslateCodesTab.tsx';
import { AdminTranslationEnginesTab } from '../components/AdminTranslationEnginesTab.tsx';
import { AdminApiKeysTab } from '../components/AdminApiKeysTab.tsx';
```

**Edit 26** — in `src/pages/AdminDashboardPage.tsx` replace this block:

```ts
  | 'translate'
  | 'engines'
  | 'apikeys'
  | 'releases'
  | 'reports'
  | 'settings';
```

with:

```ts
  | 'translate'
  | 'engines'
  | 'apikeys'
  | 'usersapi'
  | 'releases'
  | 'reports'
  | 'settings';
```

**Edit 27** — in `src/pages/AdminDashboardPage.tsx` replace this block:

```ts
                { id: 'translate', label: 'AI Translate Codes', icon: BookOpen },
                { id: 'engines', label: 'Translation Engines', icon: Cpu },
                { id: 'apikeys', label: 'API Keys & Secrets', icon: KeyRound },
                { id: 'releases', label: 'App Releases', icon: Download },
                { id: 'reports', label: 'Reports', icon: Flag },
                { id: 'settings', label: 'Platform Settings', icon: Settings },
```

with:

```ts
                { id: 'translate', label: 'AI Translate Codes', icon: BookOpen },
                { id: 'engines', label: 'Translation Engines', icon: Cpu },
                { id: 'apikeys', label: 'API Keys & Secrets', icon: KeyRound },
                { id: 'usersapi', label: 'Users API', icon: KeyRound },
                { id: 'releases', label: 'App Releases', icon: Download },
                { id: 'reports', label: 'Reports', icon: Flag },
                { id: 'settings', label: 'Platform Settings', icon: Settings },
```

**Edit 28** — in `src/pages/AdminDashboardPage.tsx` replace this block:

```ts
        {tab === 'translate' && <AdminTranslateCodesTab />}
        {tab === 'engines' && <AdminTranslationEnginesTab onSwitchToApiKeys={() => setTab('apikeys')} />}
        {tab === 'apikeys' && <AdminApiKeysTab />}
        {tab === 'releases' && <AdminAppReleasesTab />}

        {loadingData && !overview ? (
```

with:

```ts
        {tab === 'translate' && <AdminTranslateCodesTab />}
        {tab === 'engines' && <AdminTranslationEnginesTab onSwitchToApiKeys={() => setTab('apikeys')} />}
        {tab === 'apikeys' && <AdminApiKeysTab />}
        {tab === 'usersapi' && <AdminUsersApiTab />}
        {tab === 'releases' && <AdminAppReleasesTab />}

        {loadingData && !overview ? (
```


---

## Checks after applying
- `npm run lint` (tsc --noEmit) passes.
- `server/buddyModels.ts`:
  - `ensurePgTables()` uses `PG_BUDDY_TABLES` / `PG_BUDDY_COLUMNS` with an `information_schema` check, and NO unconditional `ALTER TABLE`.
  - It exports `adminBuddyCloudCheck`.
  - `adminListBuddy()` returns `cloud`.
- `server/routes.ts` has POST `/khuljasimsim/buddy-cloud-check`.
- `server/customEngines.ts` exports `registerVirtualEngineResolver`.
- `server/translate.ts` imports from `./userApiKeys.ts` and has the `/own-key` routes plus `/users-api` in the admin translate router.
- `src/pages/AdminDashboardPage.tsx` has the tab `{ id: 'usersapi', label: 'Users API' }`.
- After publishing:
  - Admin → Buddy Models shows the green Cloud SQL bar with the model count. If it is red, the message says exactly why.
  - Press "Check & back up to Cloud SQL" once.
