# Round 16: Calls stop ringing on the Android app after a few days of not opening it

This applies on top of the current `main` (Round 15). Round 15 did not touch these two files, so it also applies cleanly on `b2be267`.

Rules for applying:
- Apply EVERYTHING exactly as written. Make the exact edits in order.
- Do not rewrite, reorder or "simplify" anything.
- Do NOT commit `.data/`.
- No new npm packages. **One new table is added to `src/db/schema.ts`: `fcm_device_tokens`. It must stay in that file.**

## What this fixes

### "If a user doesn't open the p2p Android app for some days, calls don't ring on that phone any more"
**Cause:**
- The Android app gets incoming calls via Firebase Cloud Messaging (FCM). To send a call, the server needs the phone's FCM token, which is stored in the table `fcm_device_tokens`.
- That table existed **only in the local SQLite file** (`server/db.ts`). Unlike `push_subscriptions`, it was never written to Cloud SQL and was not in `src/db/schema.ts`.
- Cloud Run instances are ephemeral. After an idle period, a server restart, or a republish, a fresh instance starts with an empty SQLite file. That instance has **no FCM token for any phone**.
- The token was only sent again when the user opened the app (the website inside the app calls `/api/push/fcm/register`). Until then, every call to that user silently failed to ring.
- On top of that, tokens older than 90 days were deleted, and the "orphan device" cleanup could delete every token on a cold start, before the device list was loaded.

**Fix (`server/fcm.ts`, `src/db/schema.ts`):**
- New Cloud SQL table `fcm_device_tokens` (listed in `src/db/schema.ts` so publishing keeps it). The column types match the SQLite table.
- Every register / unregister / logout / invalid-token delete is **written through** to Cloud SQL. These writes are fire-and-forget and never slow down the request.
- **Loading tokens back:**
  - On boot (4 s after start), all tokens are loaded from Cloud SQL into SQLite.
  - Tokens that exist only locally are back-filled to Cloud SQL.
  - Tokens of signed-out devices and deleted users are skipped.
- **Before every push**, the server makes sure the tokens are loaded:
  - Incoming calls wait at most 8 s; other pushes wait at most 4 s.
  - The server re-reads that user's tokens from Cloud SQL, at most every 5 minutes; for incoming calls it always re-reads. This covers a token that was registered on another instance.
- If the table is missing in Cloud SQL, it is created (`CREATE TABLE IF NOT EXISTS`, the same pattern as `p2p_books`).
- **Stale-token limit:** raised from 90 to 270 days, which matches FCM's own expiry. Dead tokens are still removed as soon as FCM reports them invalid.
- **Safe orphan cleanup:** tokens whose device was signed out are removed only after the token list has been loaded from Cloud SQL. They are removed from Cloud SQL too.

The new Android app (2.1.5) also re-registers its token natively every 12 hours, after reboot/update, and whenever Firebase issues a new token, so `last_seen_at` stays fresh even if the user never opens the app. No server change is needed for that: it uses the existing `POST /api/push/fcm/register`.


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `src/db/schema.ts`

**Edit 1** — in `src/db/schema.ts` replace this block:

```ts
import {
  bigint,
  integer,
  pgTable,
  primaryKey,
```

with:

```ts
import {
  bigint,
  index,
  integer,
  pgTable,
  primaryKey,
```

**Edit 2** — in `src/db/schema.ts` replace this block:

```ts
  },
  (table) => [primaryKey({ name: 'p2p_books_pkey', columns: [table.userId, table.bookHash] })]
);
```

with:

```ts
  },
  (table) => [primaryKey({ name: 'p2p_books_pkey', columns: [table.userId, table.bookHash] })]
);

// ----------------------------------------------------------------------------
// Native Android APK push tokens (Firebase Cloud Messaging), one row per phone.
// Without this table the tokens lived only in the ephemeral SQLite file, so after Cloud Run started
// a fresh instance no call could ring on a phone until the user opened the app again.
// MUST stay listed here so publishing never drops it. Column types match server/fcm.ts (PG_FCM_DDL).
// ----------------------------------------------------------------------------
export const fcmDeviceTokens = pgTable(
  'fcm_device_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    fcmToken: text('fcm_token').notNull().unique(),
    deviceId: text('device_id'),
    packageName: text('package_name').notNull().default('com.p2pchats.app'),
    platform: text('platform').notNull().default('android'),
    appVersion: text('app_version'),
    deviceLabel: text('device_label'),
    lastSeenAt: text('last_seen_at').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('fcm_device_tokens_user_idx').on(table.userId)]
);
```


### File: `server/fcm.ts`

**Edit 3** — in `server/fcm.ts` replace this block:

```ts
import { getMessaging, type MulticastMessage } from 'firebase-admin/messaging';
import { db } from './db.ts';
import type { PushNotificationPayload } from './push.ts';
import { removePushSubscriptionsForDeviceFromCloud } from './cloudSync.ts';

const FCM_APP_NAME = 'android-push';
const DEFAULT_FCM_PROJECT_ID = 'p2p-chats-android-push';
const DEFAULT_ANDROID_PACKAGE = 'com.p2pchats.app';
const STALE_TOKEN_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

interface ParsedFcmCredentials {
  projectId: string;
```

with:

```ts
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
```

**Edit 4** — in `server/fcm.ts` replace this block:

```ts
  return trimmed;
}

export function pruneStaleFcmTokens(force = false): number {
  const nowMs = Date.now();
  if (!force && nowMs - lastPrunedAtMs < 60 * 60 * 1000) {
```

with:

```ts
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
```

**Edit 5** — in `server/fcm.ts` replace this block:

```ts
    const expiredResult = db
      .prepare('DELETE FROM fcm_device_tokens WHERE last_seen_at < ?')
      .run(cutoffIso);
    const orphanDeviceResult = db
      .prepare(
        `DELETE FROM fcm_device_tokens
         WHERE device_id IS NOT NULL
           AND device_id NOT IN (SELECT id FROM user_devices)`
      )
      .run();
    return Number(expiredResult.changes || 0) + Number(orphanDeviceResult.changes || 0);
  } catch {
    return 0;
  }
```

with:

```ts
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
```

**Edit 6** — in `server/fcm.ts` replace this block:

```ts
    now,
    now
  );

  // Deduplicate: if this authenticated device also registered a Web Push subscription inside the APK WebView, remove it
  let deduplicatedWebPush = 0;
```

with:

```ts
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
```

**Edit 7** — in `server/fcm.ts` replace this block:

```ts
  const res = db
    .prepare('DELETE FROM fcm_device_tokens WHERE user_id = ? AND fcm_token = ?')
    .run(userId, fcmToken);
  return Number(res.changes || 0);
}

```

with:

```ts
  const res = db
    .prepare('DELETE FROM fcm_device_tokens WHERE user_id = ? AND fcm_token = ?')
    .run(userId, fcmToken);
  pgWrite('delete-user-token', () =>
    pgDb!.execute(sql`DELETE FROM fcm_device_tokens WHERE user_id = ${userId} AND fcm_token = ${fcmToken}`)
  );
  return Number(res.changes || 0);
}

```

**Edit 8** — in `server/fcm.ts` replace this block:

```ts
  const res = db
    .prepare('DELETE FROM fcm_device_tokens WHERE user_id = ? AND device_id = ?')
    .run(userId, deviceId);
  return Number(res.changes || 0);
}

```

with:

```ts
  const res = db
    .prepare('DELETE FROM fcm_device_tokens WHERE user_id = ? AND device_id = ?')
    .run(userId, deviceId);
  pgDeleteForDevice(userId, deviceId);
  return Number(res.changes || 0);
}

```

**Edit 9** — in `server/fcm.ts` replace this block:

```ts
    topic?: string;
  }
): Promise<{ sent: number; removed: number }> {
  pruneStaleFcmTokens(false);

  const rows = db
```

with:

```ts
    topic?: string;
  }
): Promise<{ sent: number; removed: number }> {
  if (pgDb) {
    // Fresh instance: make sure tokens are loaded from Cloud SQL first (bounded wait — calls ring for 60 s).
    const critical = payload.type === 'incoming_call';
    await withTimeout(ensureFcmTokensHydrated(), critical ? 8000 : 4000);
    await withTimeout(refreshUserTokensFromCloud(userId, critical), critical ? 4000 : 2000);
  }
  pruneStaleFcmTokens(false);

  const rows = db
```

**Edit 10** — in `server/fcm.ts` replace this block:

```ts
              if (badToken) {
                const delRes = deleteStmt.run(badToken);
                removed += Number(delRes.changes || 0);
              }
            }
          });
```

with:

```ts
              if (badToken) {
                const delRes = deleteStmt.run(badToken);
                removed += Number(delRes.changes || 0);
                pgDeleteToken(badToken);
              }
            }
          });
```


---

## Checks after applying
- `npm run lint` (tsc --noEmit) passes and `npm run build` succeeds.
- `src/db/schema.ts` ends with `export const fcmDeviceTokens = pgTable('fcm_device_tokens', …)` and imports `index` from `drizzle-orm/pg-core`.
- After publishing, the server log shows one line like `[fcm] tokens loaded from Cloud SQL: N (merged …, back-filled …)` a few seconds after each start.
- After publishing:
  1. Open the Android app once on a phone. This registers the token, which is now saved in Cloud SQL.
  2. Close the app, wait until the server restarts or republish, and then call that phone from another account. It rings.
