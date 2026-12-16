import crypto from 'node:crypto';
import { cert, deleteApp, getApps, initializeApp, type App, type ServiceAccount } from 'firebase-admin/app';
import { getMessaging, type MulticastMessage } from 'firebase-admin/messaging';
import { db } from './db.ts';
import type { PushNotificationPayload } from './push.ts';
import { removePushSubscriptionsForDeviceFromCloud, ensureCloudSqlHydrated } from './cloudSync.ts';
import { sql } from 'drizzle-orm';
import { pgDb } from '../src/db/index.ts';

const FCM_APP_NAME = 'android-push';
const DEFAULT_FCM_PROJECT_ID = 'p2p-chats-android-push';
const DEFAULT_ANDROID_PACKAGE = 'com.p2pchats.app';
// FCM itself expires tokens that were inactive for 270 days. The APK (2.1.5+) re-registers its token
// every day in the background, older APKs whenever the app is opened. Dead tokens are also removed
// as soon as FCM reports them invalid.
const STALE_TOKEN_MAX_AGE_MS = 270 * 24 * 60 * 60 * 1000;

interface ParsedFcmCredentials {
  projectId: string;
  clientEmail: string;
  privateKey: string;
  fingerprint: string;
}

let cachedCreds: ParsedFcmCredentials | null = null;
let cachedApp: App | null = null;
let lastPrunedAtMs = 0;

function normalizePrivateKey(raw: string): string {
  return raw.replace(/\\n/g, '\n').trim();
}

function parseServiceAccountJson(raw: string): ServiceAccount | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const candidates: string[] = [trimmed];
  if (!trimmed.startsWith('{')) {
    try {
      const decoded = Buffer.from(trimmed, 'base64').toString('utf8').trim();
      if (decoded.startsWith('{')) candidates.push(decoded);
    } catch {
      // Ignore invalid base64
    }
  }

  for (const jsonText of candidates) {
    try {
      const parsed = JSON.parse(jsonText) as Record<string, unknown>;
      const projectId =
        typeof parsed.project_id === 'string'
          ? parsed.project_id.trim()
          : typeof parsed.projectId === 'string'
            ? parsed.projectId.trim()
            : '';
      const clientEmail =
        typeof parsed.client_email === 'string'
          ? parsed.client_email.trim()
          : typeof parsed.clientEmail === 'string'
            ? parsed.clientEmail.trim()
            : '';
      const privateKeyRaw =
        typeof parsed.private_key === 'string'
          ? parsed.private_key
          : typeof parsed.privateKey === 'string'
            ? parsed.privateKey
            : '';
      const privateKey = normalizePrivateKey(privateKeyRaw);

      if (
        projectId &&
        clientEmail &&
        privateKey.includes('BEGIN') &&
        privateKey.includes('PRIVATE KEY')
      ) {
        return {
          projectId,
          clientEmail,
          privateKey,
        };
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function loadFcmCredentials(): ParsedFcmCredentials | null {
  const jsonEnv = (process.env.FIREBASE_FCM_SERVICE_ACCOUNT || '').trim();
  const explicitProjectId = (process.env.FIREBASE_FCM_PROJECT_ID || '').trim();
  const explicitClientEmail = (process.env.FIREBASE_FCM_CLIENT_EMAIL || '').trim();
  const explicitPrivateKey = normalizePrivateKey(process.env.FIREBASE_FCM_PRIVATE_KEY || '');

  let projectId = '';
  let clientEmail = '';
  let privateKey = '';

  if (jsonEnv) {
    const parsed = parseServiceAccountJson(jsonEnv);
    if (!parsed || !parsed.projectId || !parsed.clientEmail || !parsed.privateKey) {
      return null;
    }
    if (explicitProjectId && parsed.projectId !== explicitProjectId) {
      return null;
    }
    projectId = parsed.projectId;
    clientEmail = parsed.clientEmail;
    privateKey = parsed.privateKey;
  } else if (explicitClientEmail && explicitPrivateKey) {
    projectId = explicitProjectId || DEFAULT_FCM_PROJECT_ID;
    clientEmail = explicitClientEmail;
    privateKey = explicitPrivateKey;
  } else {
    return null;
  }

  if (!privateKey.includes('BEGIN') || !privateKey.includes('PRIVATE KEY')) {
    return null;
  }

  const fingerprint = crypto
    .createHash('sha256')
    .update(`${projectId}|${clientEmail}|${privateKey}`)
    .digest('hex');

  return {
    projectId,
    clientEmail,
    privateKey,
    fingerprint,
  };
}

async function getFcmMessagingApp(): Promise<{ app: App; creds: ParsedFcmCredentials } | null> {
  const creds = loadFcmCredentials();
  if (!creds) return null;

  if (cachedApp && cachedCreds && cachedCreds.fingerprint === creds.fingerprint) {
    return { app: cachedApp, creds };
  }

  const existing = getApps().find((a) => a.name === FCM_APP_NAME);
  if (existing) {
    if (cachedCreds && cachedCreds.fingerprint === creds.fingerprint) {
      cachedApp = existing;
      return { app: existing, creds };
    }
    await deleteApp(existing).catch(() => {});
    cachedApp = null;
  }

  // Named isolated app ("android-push") so default website Firebase app stays completely separate
  const app = initializeApp(
    {
      credential: cert({
        projectId: creds.projectId,
        clientEmail: creds.clientEmail,
        privateKey: creds.privateKey,
      }),
      projectId: creds.projectId,
    },
    FCM_APP_NAME
  );
  cachedApp = app;
  cachedCreds = creds;
  return { app, creds };
}

export function getFcmConfigStatus(): {
  configured: boolean;
  projectId: string;
  packageName: string;
} {
  const creds = loadFcmCredentials();
  return {
    configured: Boolean(creds),
    projectId: creds?.projectId || (process.env.FIREBASE_FCM_PROJECT_ID || '').trim() || DEFAULT_FCM_PROJECT_ID,
    packageName: DEFAULT_ANDROID_PACKAGE,
  };
}

export function isFcmConfigured(): boolean {
  return Boolean(loadFcmCredentials());
}

export function validateFcmTokenFormat(token: unknown): string | null {
  if (typeof token !== 'string') return null;
  const trimmed = token.trim();
  if (trimmed.length < 32 || trimmed.length > 4096) return null;
  if (!/^[A-Za-z0-9:_.-]+$/.test(trimmed)) return null;
  return trimmed;
}

export function validateAndroidPackageName(pkg: unknown): string | null {
  if (pkg === undefined || pkg === null || pkg === '') return DEFAULT_ANDROID_PACKAGE;
  if (typeof pkg !== 'string') return null;
  const trimmed = pkg.trim();
  if (!/^[a-zA-Z0-9_.]{3,128}$/.test(trimmed)) return null;
  return trimmed;
}

// ---------------------------------------------------------------------------
// Cloud SQL persistence (Round 16)
// Cloud Run instances are ephemeral: a fresh instance starts with an empty SQLite file. Before this,
// FCM tokens lived only in SQLite, so after an idle period / new instance the server had no token for
// a phone and calls never rang until the user opened the app again. Tokens are now written through to
// the Cloud SQL table `fcm_device_tokens` (listed in src/db/schema.ts so publishing never drops it)
// and loaded back into SQLite on boot and before every push.
// ---------------------------------------------------------------------------
interface FcmTokenRow {
  id: string;
  user_id: string;
  fcm_token: string;
  device_id: string | null;
  package_name: string;
  platform: string;
  app_version: string | null;
  device_label: string | null;
  last_seen_at: string;
  created_at: string;
  updated_at: string;
}

const PG_FCM_DDL = `CREATE TABLE IF NOT EXISTS fcm_device_tokens (
  id text NOT NULL, user_id text NOT NULL, fcm_token text NOT NULL, device_id text,
  package_name text NOT NULL DEFAULT 'com.p2pchats.app', platform text NOT NULL DEFAULT 'android',
  app_version text, device_label text, last_seen_at text NOT NULL, created_at text NOT NULL, updated_at text NOT NULL,
  CONSTRAINT fcm_device_tokens_pkey PRIMARY KEY (id),
  CONSTRAINT fcm_device_tokens_fcm_token_unique UNIQUE (fcm_token)
);
CREATE INDEX IF NOT EXISTS fcm_device_tokens_user_idx ON fcm_device_tokens (user_id);`;

const USER_REFRESH_MS = 5 * 60 * 1000;
let fcmPgReady: Promise<boolean> | null = null;
let fcmHydrated = false;
let fcmHydrating: Promise<void> | null = null;
const userRefreshedAt = new Map<string, number>();

function fcmPgErr(err: unknown): string {
  const cause = err instanceof Error ? (err as Error & { cause?: unknown }).cause : undefined;
  return cause instanceof Error ? cause.message : err instanceof Error ? err.message : String(err);
}

function ensureFcmPg(): Promise<boolean> {
  if (!pgDb) return Promise.resolve(false);
  if (!fcmPgReady) {
    fcmPgReady = (async () => {
      try {
        const res = await pgDb!.execute(
          sql`SELECT 1 FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'fcm_device_tokens'`
        );
        const rows = (res as unknown as { rows?: unknown[] }).rows || [];
        if (rows.length === 0) {
          for (const stmt of PG_FCM_DDL.split(';').map((x) => x.trim()).filter(Boolean)) {
            await pgDb!.execute(sql.raw(stmt));
          }
        }
        return true;
      } catch (err) {
        console.warn('[fcm] Cloud SQL not ready:', fcmPgErr(err));
        fcmPgReady = null; // retry later
        return false;
      }
    })();
  }
  return fcmPgReady;
}

function pgRows<T>(res: unknown): T[] {
  return (((res as { rows?: T[] }) || {}).rows || []) as T[];
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(undefined), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      () => { clearTimeout(t); resolve(undefined); }
    );
  });
}

function pgWrite(label: string, fn: () => Promise<unknown>): void {
  void (async () => {
    if (!(await ensureFcmPg())) return;
    try {
      await fn();
    } catch (err) {
      console.warn(`[fcm] Cloud SQL ${label} failed:`, fcmPgErr(err));
    }
  })();
}

function pgUpsertToken(r: FcmTokenRow): void {
  pgWrite('upsert', () =>
    pgDb!.execute(sql`INSERT INTO fcm_device_tokens (id, user_id, fcm_token, device_id, package_name, platform,
        app_version, device_label, last_seen_at, created_at, updated_at)
      VALUES (${r.id}, ${r.user_id}, ${r.fcm_token}, ${r.device_id}, ${r.package_name}, ${r.platform || 'android'},
        ${r.app_version}, ${r.device_label}, ${r.last_seen_at}, ${r.created_at}, ${r.updated_at})
      ON CONFLICT (fcm_token) DO UPDATE SET user_id = EXCLUDED.user_id, device_id = EXCLUDED.device_id,
        package_name = EXCLUDED.package_name, app_version = EXCLUDED.app_version,
        device_label = EXCLUDED.device_label, last_seen_at = EXCLUDED.last_seen_at, updated_at = EXCLUDED.updated_at`)
  );
}

function pgDeleteToken(fcmToken: string): void {
  pgWrite('delete', () => pgDb!.execute(sql`DELETE FROM fcm_device_tokens WHERE fcm_token = ${fcmToken}`));
}

function pgDeleteForDevice(userId: string, deviceId: string): void {
  pgWrite('delete-device', () =>
    pgDb!.execute(sql`DELETE FROM fcm_device_tokens WHERE user_id = ${userId} AND device_id = ${deviceId}`)
  );
}

const upsertLocalFromCloud = db.prepare(`
  INSERT INTO fcm_device_tokens (
    id, user_id, fcm_token, device_id, package_name, platform, app_version, device_label, last_seen_at, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(fcm_token) DO UPDATE SET
    user_id = excluded.user_id,
    device_id = excluded.device_id,
    package_name = excluded.package_name,
    app_version = excluded.app_version,
    device_label = excluded.device_label,
    last_seen_at = excluded.last_seen_at,
    updated_at = excluded.updated_at
  WHERE excluded.last_seen_at > fcm_device_tokens.last_seen_at
`);

/** Copies Cloud SQL token rows into SQLite. Rows of signed-out devices / deleted users are skipped. */
function mergeCloudRows(rows: FcmTokenRow[]): number {
  let merged = 0;
  const profileStmt = db.prepare('SELECT 1 AS ok FROM profiles WHERE id = ?');
  const deviceStmt = db.prepare('SELECT 1 AS ok FROM user_devices WHERE id = ?');
  for (const r of rows) {
    try {
      const token = typeof r.fcm_token === 'string' ? r.fcm_token.trim() : '';
      if (!token || !r.user_id) continue;
      if (!profileStmt.get(r.user_id)) continue;
      if (r.device_id && !deviceStmt.get(r.device_id)) continue;
      const res = upsertLocalFromCloud.run(
        r.id,
        r.user_id,
        token,
        r.device_id || null,
        r.package_name || DEFAULT_ANDROID_PACKAGE,
        r.platform || 'android',
        r.app_version || null,
        r.device_label || null,
        r.last_seen_at || new Date(0).toISOString(),
        r.created_at || new Date().toISOString(),
        r.updated_at || new Date().toISOString()
      );
      merged += Number(res.changes || 0);
    } catch {
      // id collision / bad row: skip it
    }
  }
  return merged;
}

/** Loads every token from Cloud SQL once per instance (and back-fills tokens Cloud SQL is missing). */
export function ensureFcmTokensHydrated(): Promise<void> {
  if (fcmHydrated || !pgDb) return Promise.resolve();
  if (fcmHydrating) return fcmHydrating;
  fcmHydrating = (async () => {
    try {
      await ensureCloudSqlHydrated().catch(() => {});
      if (!(await ensureFcmPg())) return;
      const cloudRows = pgRows<FcmTokenRow>(await pgDb!.execute(sql`SELECT * FROM fcm_device_tokens`));
      const merged = mergeCloudRows(cloudRows);
      const cloudTokens = new Set(cloudRows.map((r) => r.fcm_token));
      const localRows = db.prepare('SELECT * FROM fcm_device_tokens').all() as unknown as FcmTokenRow[];
      let backfilled = 0;
      for (const r of localRows) {
        if (!cloudTokens.has(r.fcm_token)) {
          pgUpsertToken(r);
          backfilled++;
        }
      }
      fcmHydrated = true;
      console.log(`[fcm] tokens loaded from Cloud SQL: ${cloudRows.length} (merged ${merged}, back-filled ${backfilled})`);
    } catch (err) {
      console.warn('[fcm] token hydrate failed:', fcmPgErr(err));
    } finally {
      fcmHydrating = null;
    }
  })();
  return fcmHydrating;
}

/** Re-reads one user's tokens from Cloud SQL (another instance may have registered them). */
async function refreshUserTokensFromCloud(userId: string, force: boolean): Promise<void> {
  if (!pgDb) return;
  const last = userRefreshedAt.get(userId) || 0;
  if (!force && Date.now() - last < USER_REFRESH_MS) return;
  userRefreshedAt.set(userId, Date.now());
  if (userRefreshedAt.size > 20000) userRefreshedAt.clear();
  try {
    if (!(await ensureFcmPg())) return;
    const rows = pgRows<FcmTokenRow>(
      await pgDb.execute(sql`SELECT * FROM fcm_device_tokens WHERE user_id = ${userId}`)
    );
    mergeCloudRows(rows);
  } catch (err) {
    console.warn('[fcm] user token refresh failed:', fcmPgErr(err));
  }
}

// Load tokens shortly after boot so the first call after a cold start can ring.
if (pgDb) {
  setTimeout(() => {
    void ensureFcmTokensHydrated();
  }, 4000).unref?.();
}

export function pruneStaleFcmTokens(force = false): number {
  const nowMs = Date.now();
  if (!force && nowMs - lastPrunedAtMs < 60 * 60 * 1000) {
    return 0;
  }
  lastPrunedAtMs = nowMs;

  const cutoffIso = new Date(nowMs - STALE_TOKEN_MAX_AGE_MS).toISOString();
  try {
    const expiredResult = db
      .prepare('DELETE FROM fcm_device_tokens WHERE last_seen_at < ?')
      .run(cutoffIso);
    pgWrite('prune', () => pgDb!.execute(sql`DELETE FROM fcm_device_tokens WHERE last_seen_at < ${cutoffIso}`));
    // Tokens of signed-out devices. Only once the device list itself is loaded from Cloud SQL,
    // otherwise a cold start (empty user_devices) would wipe every token.
    let orphanChanges = 0;
    if (fcmHydrated || !pgDb) {
      const orphans = db
        .prepare(
          `SELECT fcm_token FROM fcm_device_tokens
           WHERE device_id IS NOT NULL
             AND device_id NOT IN (SELECT id FROM user_devices)`
        )
        .all() as { fcm_token: string }[];
      if (orphans.length > 0) {
        const del = db.prepare('DELETE FROM fcm_device_tokens WHERE fcm_token = ?');
        for (const o of orphans) {
          orphanChanges += Number(del.run(o.fcm_token).changes || 0);
          pgDeleteToken(o.fcm_token);
        }
      }
    }
    return Number(expiredResult.changes || 0) + orphanChanges;
  } catch {
    return 0;
  }
}

export function upsertFcmDeviceToken(params: {
  userId: string;
  fcmToken: string;
  deviceId?: string | null;
  packageName?: string;
  appVersion?: string | null;
  deviceLabel?: string | null;
}): { id: string; deduplicatedWebPush: number } {
  const now = new Date().toISOString();
  const packageName = params.packageName || DEFAULT_ANDROID_PACKAGE;
  const appVersion = params.appVersion ? params.appVersion.slice(0, 64) : null;
  const deviceLabel = params.deviceLabel ? params.deviceLabel.slice(0, 120) : null;
  const deviceId = params.deviceId || null;

  const existing = db
    .prepare('SELECT id FROM fcm_device_tokens WHERE fcm_token = ?')
    .get(params.fcmToken) as { id: string } | undefined;

  const id = existing?.id || crypto.randomUUID();

  // ON CONFLICT(fcm_token) reassigns ownership cleanly when a user switches accounts on the same APK
  db.prepare(
    `INSERT INTO fcm_device_tokens (
      id, user_id, fcm_token, device_id, package_name, platform, app_version, device_label, last_seen_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'android', ?, ?, ?, ?, ?)
    ON CONFLICT(fcm_token) DO UPDATE SET
      user_id = excluded.user_id,
      device_id = excluded.device_id,
      package_name = excluded.package_name,
      app_version = excluded.app_version,
      device_label = excluded.device_label,
      last_seen_at = excluded.last_seen_at,
      updated_at = excluded.updated_at`
  ).run(
    id,
    params.userId,
    params.fcmToken,
    deviceId,
    packageName,
    appVersion,
    deviceLabel,
    now,
    now,
    now
  );
  const saved = db.prepare('SELECT * FROM fcm_device_tokens WHERE fcm_token = ?').get(params.fcmToken) as
    | FcmTokenRow
    | undefined;
  if (saved) pgUpsertToken(saved);
  userRefreshedAt.delete(params.userId);

  // Deduplicate: if this authenticated device also registered a Web Push subscription inside the APK WebView, remove it
  let deduplicatedWebPush = 0;
  if (deviceId) {
    const res = db
      .prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND device_id = ?')
      .run(params.userId, deviceId);
    deduplicatedWebPush = Number(res.changes || 0);
    if (deduplicatedWebPush > 0) {
      removePushSubscriptionsForDeviceFromCloud(params.userId, deviceId);
    }
  }

  pruneStaleFcmTokens(false);
  return { id, deduplicatedWebPush };
}

export function deleteFcmDeviceToken(userId: string, fcmToken: string): number {
  const res = db
    .prepare('DELETE FROM fcm_device_tokens WHERE user_id = ? AND fcm_token = ?')
    .run(userId, fcmToken);
  pgWrite('delete-user-token', () =>
    pgDb!.execute(sql`DELETE FROM fcm_device_tokens WHERE user_id = ${userId} AND fcm_token = ${fcmToken}`)
  );
  return Number(res.changes || 0);
}

export function deleteFcmTokensForDevice(userId: string, deviceId: string): number {
  const res = db
    .prepare('DELETE FROM fcm_device_tokens WHERE user_id = ? AND device_id = ?')
    .run(userId, deviceId);
  pgDeleteForDevice(userId, deviceId);
  return Number(res.changes || 0);
}

export function getFcmDeviceIdsForUser(userId: string): Set<string> {
  const rows = db
    .prepare('SELECT DISTINCT device_id FROM fcm_device_tokens WHERE user_id = ? AND device_id IS NOT NULL')
    .all(userId) as { device_id: string }[];
  return new Set(rows.map((r) => r.device_id));
}

export function hasActiveFcmTokensForUser(userId: string): boolean {
  const row = db
    .prepare('SELECT 1 AS ok FROM fcm_device_tokens WHERE user_id = ? LIMIT 1')
    .get(userId) as { ok?: number } | undefined;
  return Boolean(row?.ok);
}

export function getUserFcmRegistrationStatus(
  userId: string,
  currentDeviceId?: string | null
): {
  configured: boolean;
  projectId: string;
  packageName: string;
  registeredDevicesCount: number;
  registeredForCurrentDevice: boolean;
} {
  const cfg = getFcmConfigStatus();
  const countRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM fcm_device_tokens WHERE user_id = ?')
    .get(userId) as { cnt: number };

  let registeredForCurrentDevice = false;
  if (currentDeviceId) {
    const devRow = db
      .prepare('SELECT 1 AS ok FROM fcm_device_tokens WHERE user_id = ? AND device_id = ? LIMIT 1')
      .get(userId, currentDeviceId) as { ok?: number } | undefined;
    registeredForCurrentDevice = Boolean(devRow?.ok);
  }

  return {
    ...cfg,
    registeredDevicesCount: Number(countRow?.cnt || 0),
    registeredForCurrentDevice,
  };
}

export function buildFcmDataPayload(payload: PushNotificationPayload): Record<string, string> {
  const eventId = payload.messageId || payload.callId || payload.tag || crypto.randomUUID();
  const data: Record<string, string> = {
    type: payload.type,
    tag: payload.tag || 'p2p-general',
    eventId: `${payload.type}:${eventId}`,
    createdAt: payload.createdAt || new Date().toISOString(),
  };

  if (payload.title) data.title = payload.title.slice(0, 160);
  if (payload.body) data.body = payload.body.slice(0, 240);
  if (payload.url) data.url = payload.url.slice(0, 512);
  if (payload.conversationId) data.conversationId = payload.conversationId;
  if (payload.messageId) data.messageId = payload.messageId;
  if (payload.senderId) data.senderId = payload.senderId;
  if (payload.senderName) data.senderName = payload.senderName.slice(0, 160);
  if (payload.isFile !== undefined) data.isFile = payload.isFile ? 'true' : 'false';
  if (payload.mimeCategory) data.mimeCategory = payload.mimeCategory;
  if (payload.callId) data.callId = payload.callId;
  if (payload.callerId) data.callerId = payload.callerId;
  if (payload.callerName) data.callerName = payload.callerName.slice(0, 160);
  if (payload.callerUsername) data.callerUsername = payload.callerUsername.slice(0, 64);
  if (payload.callerAvatarUrl) data.callerAvatarUrl = payload.callerAvatarUrl.slice(0, 512);
  if (payload.status) data.status = payload.status;

  if (payload.ciphertext && payload.iv && payload.ciphertext.length <= 2800) {
    data.ciphertext = payload.ciphertext;
    data.iv = payload.iv;
    if (payload.senderPublicKey && payload.senderPublicKey.length <= 600) {
      data.senderPublicKey = payload.senderPublicKey;
    }
  }
  if (payload.silent) data.silent = 'true';

  // Sender profile picture for message notifications (Android 2.1.8+). Only added while the
  // whole data payload stays inside FCM's 4 KB limit — the encrypted preview always wins.
  if (payload.senderAvatarUrl && payload.senderAvatarUrl.startsWith('/') && payload.senderAvatarUrl.length <= 300) {
    const projected = Buffer.byteLength(JSON.stringify(data), 'utf8') + payload.senderAvatarUrl.length + 40;
    if (projected <= FCM_DATA_SOFT_LIMIT_BYTES) {
      data.senderAvatarUrl = payload.senderAvatarUrl;
    }
  }

  return data;
}

const FCM_DATA_SOFT_LIMIT_BYTES = 3800;

const INVALID_FCM_ERROR_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/mismatched-credential',
]);

export async function sendFcmPushToUser(
  userId: string,
  payload: PushNotificationPayload,
  opts?: {
    ttlSeconds?: number;
    urgency?: 'very-low' | 'low' | 'normal' | 'high';
    topic?: string;
  }
): Promise<{ sent: number; removed: number }> {
  const selectRows = () =>
    db
      .prepare('SELECT id, fcm_token, package_name FROM fcm_device_tokens WHERE user_id = ?')
      .all(userId) as { id: string; fcm_token: string; package_name: string }[];

  const critical = payload.type === 'incoming_call';
  if (pgDb && critical && fcmHydrated) {
    // Incoming call fast path: ring the devices we already know about right away and re-check
    // Cloud SQL in parallel; any token only another instance knew about is rung right after.
    pruneStaleFcmTokens(false);
    const localRows = selectRows();
    if (localRows.length > 0) {
      const refresh = withTimeout(refreshUserTokensFromCloud(userId, true), 4000);
      const first = await sendFcmToTokenRows(localRows, payload, opts);
      await refresh;
      const known = new Set(localRows.map((r) => (r.fcm_token || '').trim()));
      const extra = selectRows().filter((r) => !known.has((r.fcm_token || '').trim()));
      if (extra.length === 0) return first;
      const second = await sendFcmToTokenRows(extra, payload, opts);
      return { sent: first.sent + second.sent, removed: first.removed + second.removed };
    }
  }
  if (pgDb) {
    // Fresh instance: make sure tokens are loaded from Cloud SQL first (bounded wait — calls ring for 60 s).
    await withTimeout(ensureFcmTokensHydrated(), critical ? 8000 : 4000);
    await withTimeout(refreshUserTokensFromCloud(userId, critical), critical ? 4000 : 2000);
  }
  pruneStaleFcmTokens(false);
  return sendFcmToTokenRows(selectRows(), payload, opts);
}

async function sendFcmToTokenRows(
  rows: { id: string; fcm_token: string; package_name: string }[],
  payload: PushNotificationPayload,
  opts?: {
    ttlSeconds?: number;
    urgency?: 'very-low' | 'low' | 'normal' | 'high';
    topic?: string;
  }
): Promise<{ sent: number; removed: number }> {
  if (rows.length === 0) return { sent: 0, removed: 0 };

  const fcmCtx = await getFcmMessagingApp();
  if (!fcmCtx) return { sent: 0, removed: 0 };

  // Deduplicate tokens and group by package_name (default com.p2pchats.app)
  const byPackage = new Map<string, string[]>();
  const seenTokens = new Set<string>();
  for (const r of rows) {
    const token = (r.fcm_token || '').trim();
    if (!token || seenTokens.has(token)) continue;
    seenTokens.add(token);
    const pkg = r.package_name || DEFAULT_ANDROID_PACKAGE;
    const list = byPackage.get(pkg) || [];
    list.push(token);
    byPackage.set(pkg, list);
  }

  const data = buildFcmDataPayload(payload);
  const ttlSeconds = Math.max(1, Math.min(2419200, opts?.ttlSeconds ?? 86400));
  const collapseRaw =
    payload.type === 'incoming_call' || payload.type === 'call_cancelled' || payload.type === 'missed_call'
      ? `call_${payload.callId || payload.tag}`
      : payload.tag || 'p2p_msg';
  const collapseKey = collapseRaw.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64);

  const messaging = getMessaging(fcmCtx.app);
  let sent = 0;
  let removed = 0;

  for (const [packageName, allTokens] of byPackage.entries()) {
    // FCM sendEachForMulticast supports up to 500 tokens per batch
    for (let i = 0; i < allTokens.length; i += 500) {
      const batchTokens = allTokens.slice(i, i + 500);
      const message: MulticastMessage = {
        tokens: batchTokens,
        // Data-only high-priority payload ensures Android wakes FirebaseMessagingService
        // across foreground, background, and terminated states without OS auto-banner conflicts.
        data,
        android: {
          priority: opts?.urgency === 'low' || opts?.urgency === 'very-low' ? 'normal' : 'high',
          ttl: ttlSeconds * 1000,
          collapseKey,
          restrictedPackageName: packageName,
          directBootOk: true,
        },
      };

      try {
        const batchResp = await messaging.sendEachForMulticast(message);
        sent += batchResp.successCount;

        if (batchResp.failureCount > 0) {
          const deleteStmt = db.prepare('DELETE FROM fcm_device_tokens WHERE fcm_token = ?');
          batchResp.responses.forEach((resp, idx) => {
            if (!resp.success && resp.error?.code && INVALID_FCM_ERROR_CODES.has(resp.error.code)) {
              const badToken = batchTokens[idx];
              if (badToken) {
                const delRes = deleteStmt.run(badToken);
                removed += Number(delRes.changes || 0);
                pgDeleteToken(badToken);
              }
            }
          });
        }
      } catch (err) {
        console.error('FCM multicast send error:', err instanceof Error ? err.message : 'unknown');
      }
    }
  }

  return { sent, removed };
}
