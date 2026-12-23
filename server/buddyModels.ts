import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import type { Request, Response } from 'express';
import { sql } from 'drizzle-orm';
import { db } from './db.ts';
import { pgDb } from '../src/db/index.ts';

/**
 * P2P Buddy model catalog + public redeem codes.
 *
 *  - "neziko" (Nezuko) is BUILT-IN: free, default, always unlocked for everyone.
 *  - Admin adds more models (upload a .vrm / .glb ≤ 32 MB, or an https link such as a Dropbox dl=1 link).
 *  - Admin creates redeem codes (shared publicly). A code unlocks one or more models,
 *    with optional max uses and expiry. Users redeem it in Settings → Buddy Model.
 *  - Local SQLite is the working store; Cloud SQL (if configured) is the durable copy
 *    (own tables, created additively, write-through, hydrated once on first use).
 *  - Model files are served from /buddy/models/<id>.glb?v=<version> with a disk cache,
 *    so they are downloaded lazily, once, and never slow the first page load.
 */

export const BUILTIN_MODEL_ID = 'neziko';
const BUILTIN_MODEL = {
  id: BUILTIN_MODEL_ID,
  name: 'Nezuko',
  description: 'Free default buddy for everyone.',
  url: '/buddy/neziko.glb',
  sizeBytes: 251636,
  scale: 1,
};

/** Display size of a model (1 = default sprite size). The admin sets it per model. */
export const MIN_MODEL_SCALE = 0.6;
export const MAX_MODEL_SCALE = 1.8;
function clampScale(v: unknown, fallback = 1): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.round(Math.min(MAX_MODEL_SCALE, Math.max(MIN_MODEL_SCALE, n)) * 100) / 100;
}

const MAX_MODEL_BYTES = 32 * 1024 * 1024;
const CACHE_DIR = path.join(os.tmpdir(), 'p2p-buddy-models');

export interface BuddyModelRow {
  id: string;
  name: string;
  description: string;
  source: 'upload' | 'url';
  source_url: string | null;
  size_bytes: number;
  version: string;
  status: 'live' | 'hidden';
  is_free: number;
  sort_order: number;
  scale?: number;
  hidden_clips?: string;
  created_at: string;
  updated_at: string;
}

/** An animation the admin shared with EVERY model (taken from a model's own animations). */
export interface BuddySharedClipRow {
  id: string;
  name: string;
  source_model_id: string;
  data: string;
  size_bytes: number;
  enabled: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

const MAX_SHARED_CLIP_BYTES = 1_500_000;

/**
 * Per-model animation settings (admin → Buddy Models → Animations). Same shape as the client's
 * BuddyAnimConfig: walk / run / sit clip keys + a mode per clip key ('random' | 'wheel' | 'off').
 */
export interface BuddyAnimConfig {
  walk?: string;
  run?: string;
  sit?: string;
  modes?: Record<string, 'random' | 'wheel' | 'off'>;
}

function cleanAnimConfig(raw: unknown): BuddyAnimConfig {
  let v: unknown = raw;
  if (typeof raw === 'string') {
    try {
      v = JSON.parse(raw || '{}');
    } catch {
      v = {};
    }
  }
  const out: BuddyAnimConfig = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  const o = v as Record<string, unknown>;
  for (const role of ['walk', 'run', 'sit'] as const) {
    if (typeof o[role] === 'string' && o[role]) out[role] = String(o[role]).slice(0, 80);
  }
  if (o.modes && typeof o.modes === 'object' && !Array.isArray(o.modes)) {
    const modes: Record<string, 'random' | 'wheel' | 'off'> = {};
    Object.entries(o.modes as Record<string, unknown>)
      .slice(0, 300)
      .forEach(([k, m]) => {
        if (k && k.length <= 80 && (m === 'random' || m === 'wheel' || m === 'off')) modes[k] = m;
      });
    out.modes = modes;
  }
  return out;
}

function parseNameList(raw: unknown): string[] {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw || '[]');
    } catch {
      list = [];
    }
  }
  if (!Array.isArray(list)) return [];
  return Array.from(new Set(list.map((v) => String(v).trim().slice(0, 60)).filter(Boolean))).slice(0, 200);
}

export interface BuddyCodeRow {
  id: string;
  code: string;
  label: string;
  model_ids: string;
  max_uses: number;
  expires_at: string | null;
  status: 'live' | 'revoked';
  created_at: string;
  updated_at: string;
}

/** One voice line of a model: `key` = the animation it plays with, or 'tap'. */
export interface PublicBuddyVoice {
  id: string;
  key: string;
  url: string;
}

export interface PublicBuddyModel {
  /** Voice lines (per animation, and 'tap' lines). */
  voices?: PublicBuddyVoice[];
  id: string;
  name: string;
  description: string;
  url: string;
  sizeBytes: number;
  isDefault: boolean;
  isFree: boolean;
  unlocked: boolean;
  scale: number;
  /** Names of the model's own animations the admin turned off (older setting, also merged into animConfig). */
  hiddenClips: string[];
  /** The admin's animation settings for this model. */
  animConfig: BuddyAnimConfig;
}

// ---------------------------------------------------------------------------
// Local SQLite schema (self-contained; does not touch server/db.ts)
// ---------------------------------------------------------------------------
db.exec(`
  CREATE TABLE IF NOT EXISTS buddy_models (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'upload',
    source_url TEXT,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    version TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'live',
    is_free INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS buddy_model_assets (
    id TEXT PRIMARY KEY,
    version TEXT NOT NULL,
    data BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS buddy_redeem_codes (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL DEFAULT '',
    model_ids TEXT NOT NULL,
    max_uses INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT,
    status TEXT NOT NULL DEFAULT 'live',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS buddy_code_redemptions (
    code_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    redeemed_at TEXT NOT NULL,
    PRIMARY KEY (code_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS buddy_user_models (
    user_id TEXT PRIMARY KEY,
    unlocked_json TEXT NOT NULL DEFAULT '[]',
    selected_model_id TEXT,
    updated_at TEXT NOT NULL
  );
`);
// Per-model display size (added in place for databases created before this column existed).
try {
  db.exec('ALTER TABLE buddy_models ADD COLUMN scale REAL NOT NULL DEFAULT 1');
} catch {
  // column already exists
}
// Per-model list of its own animations that the admin turned off.
try {
  db.exec("ALTER TABLE buddy_models ADD COLUMN hidden_clips TEXT NOT NULL DEFAULT '[]'");
} catch {
  // column already exists
}
db.exec(`
  CREATE TABLE IF NOT EXISTS buddy_anim_configs (
    model_id TEXT PRIMARY KEY,
    config TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
  );
`);
db.exec(`
  CREATE TABLE IF NOT EXISTS buddy_shared_clips (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    source_model_id TEXT NOT NULL DEFAULT '',
    data TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);
// Voice lines: audio files the admin attaches to a model — per animation (plays with it) or
// 'tap' (a random line when the user taps the buddy).
db.exec(`
  CREATE TABLE IF NOT EXISTS buddy_voices (
    id TEXT PRIMARY KEY,
    model_id TEXT NOT NULL,
    clip_key TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    mime TEXT NOT NULL,
    data BLOB NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
`);

// ---------------------------------------------------------------------------
// Cloud SQL durability (own tables, raw parameterized SQL)
// ---------------------------------------------------------------------------
let hydratePromise: Promise<void> | null = null;
/** Built /buddy/shared-clips.json pack (reset whenever shared animations change). */
let sharedPackCache: { version: string; json: Buffer; gz: Buffer } | null = null;

/**
 * Cloud SQL write-through. Writes start right away and are tracked: every admin action (and the
 * user's redeem / select) waits for them before answering. On Cloud Run the CPU is paused after a
 * response is sent, so un-awaited writes — especially the big model files — could be lost when the
 * app is republished; waiting keeps every uploaded model / code / setting safe in Cloud SQL.
 */
const pendingCloud = new Set<Promise<string | null>>();
function cloudBg(task: () => Promise<unknown>): void {
  if (!pgDb) return;
  const p: Promise<string | null> = task()
    .then(() => null)
    .catch((err) => {
      const cause = err instanceof Error ? (err as Error & { cause?: unknown }).cause : undefined;
      const msg = cause instanceof Error ? cause.message : err instanceof Error ? err.message : String(err);
      console.warn('[buddy-models] Cloud SQL write failed:', msg);
      return msg;
    });
  pendingCloud.add(p);
  void p.finally(() => pendingCloud.delete(p));
}

/** Waits for the pending Cloud SQL writes; returns their error messages (empty = all saved). */
export async function flushBuddyCloudWrites(): Promise<string[]> {
  const errors: string[] = [];
  while (pendingCloud.size) {
    const batch = [...pendingCloud];
    const res = await Promise.all(batch);
    batch.forEach((p) => pendingCloud.delete(p));
    res.forEach((m) => m && errors.push(m));
  }
  return errors;
}

/** End of every admin action: everything is in Cloud SQL, then the fresh admin list. */
async function adminDone() {
  const errors = await flushBuddyCloudWrites();
  if (errors.length) {
    throw new Error(
      `Saved on this server, but the Cloud SQL copy failed (${errors[0].slice(0, 160)}). ` +
        'It would be lost after republishing — please try again.'
    );
  }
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
async function pgSelect(query: string): Promise<PgRows> {
  if (!pgDb) return [];
  const res = await pgDb.execute(sql.raw(query));
  return ((res as unknown as { rows?: PgRows }).rows || []) as PgRows;
}

export function ensureBuddyHydrated(): Promise<void> {
  if (!pgDb) {
    kickDefaultVoiceSeed();
    return Promise.resolve();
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
      for (const r of animConfigs) {
        insCfg.run(String(r.model_id), JSON.stringify(cleanAnimConfig(r.config)), String(r.updated_at));
      }
      const insClip = db.prepare(
        `INSERT OR REPLACE INTO buddy_shared_clips (id, name, source_model_id, data, size_bytes, enabled, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of sharedClips) {
        insClip.run(
          String(r.id), String(r.name), String(r.source_model_id || ''), String(r.data || '{}'),
          Number(r.size_bytes || 0), Number(r.enabled ?? 1), Number(r.sort_order || 0),
          String(r.created_at), String(r.updated_at)
        );
      }
      sharedPackCache = null;
      const insModel = db.prepare(
        `INSERT OR REPLACE INTO buddy_models (id, name, description, source, source_url, size_bytes, version, status, is_free, sort_order, scale, hidden_clips, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of models) {
        insModel.run(
          String(r.id), String(r.name), String(r.description || ''), String(r.source || 'upload'),
          r.source_url ? String(r.source_url) : null, Number(r.size_bytes || 0), String(r.version),
          String(r.status || 'live'), Number(r.is_free || 0), Number(r.sort_order || 0),
          clampScale(r.scale), JSON.stringify(parseNameList(r.hidden_clips)), String(r.created_at), String(r.updated_at)
        );
      }
      const insCode = db.prepare(
        `INSERT OR REPLACE INTO buddy_redeem_codes (id, code, label, model_ids, max_uses, expires_at, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of codes) {
        insCode.run(
          String(r.id), String(r.code), String(r.label || ''), String(r.model_ids || '[]'),
          Number(r.max_uses || 0), r.expires_at ? String(r.expires_at) : null, String(r.status || 'live'),
          String(r.created_at), String(r.updated_at)
        );
      }
      const insRed = db.prepare(
        'INSERT OR IGNORE INTO buddy_code_redemptions (code_id, user_id, redeemed_at) VALUES (?, ?, ?)'
      );
      for (const r of redemptions) insRed.run(String(r.code_id), String(r.user_id), String(r.redeemed_at));
      const insUser = db.prepare(
        `INSERT OR REPLACE INTO buddy_user_models (user_id, unlocked_json, selected_model_id, updated_at) VALUES (?, ?, ?, ?)`
      );
      for (const r of users) {
        insUser.run(
          String(r.user_id), String(r.unlocked_json || '[]'),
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
    kickDefaultVoiceSeed();
    return refreshBuddyLive();
  });
}

/**
 * Light re-sync (at most every 20 s) of the admin's animation settings and shared animations from
 * Cloud SQL, so a change saved on one server instance shows up on the others too.
 * Newer rows win; rows written here a moment ago are never replaced by older cloud data.
 */
let liveSyncAt = 0;
let liveSyncing: Promise<void> | null = null;
function refreshBuddyLive(): Promise<void> {
  if (!pgDb || !hydratePromise) return Promise.resolve();
  if (liveSyncing) return liveSyncing;
  if (Date.now() - liveSyncAt < 20_000) return Promise.resolve();
  liveSyncAt = Date.now();
  liveSyncing = (async () => {
    const [modelMeta, cfgs, clipMeta, codeMeta] = await Promise.all([
      pgSelect('SELECT id, version, updated_at, status, is_free, scale FROM buddy_models'),
      pgSelect('SELECT model_id, config, updated_at FROM buddy_anim_configs'),
      pgSelect('SELECT id, updated_at FROM buddy_shared_clips'),
      pgSelect('SELECT id, status, updated_at FROM buddy_redeem_codes'),
    ]);
    // Keep buddy_models in sync across server instances (uploads, status/free/scale edits, deletes).
    const localModels = new Map(
      (db.prepare('SELECT id, version, updated_at, status, is_free, scale FROM buddy_models').all() as Array<{
        id: string; version: string; updated_at: string; status: string; is_free: number; scale?: number;
      }>).map((r) => [r.id, r])
    );
    const modelsChanged = modelMeta.some((r) => {
      const mine = localModels.get(String(r.id));
      return (
        !mine ||
        String(r.version) !== mine.version ||
        String(r.updated_at) > mine.updated_at ||
        String(r.status || 'live') !== mine.status ||
        Number(r.is_free || 0) !== Number(mine.is_free || 0) ||
        clampScale(r.scale) !== clampScale(mine.scale)
      );
    });
    if (modelsChanged) {
      const rows = await pgSelect('SELECT * FROM buddy_models');
      const insModel = db.prepare(
        `INSERT OR REPLACE INTO buddy_models (id, name, description, source, source_url, size_bytes, version, status, is_free, sort_order, scale, hidden_clips, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of rows) {
        const mine = localModels.get(String(r.id));
        if (mine && String(r.updated_at) < mine.updated_at) continue;
        insModel.run(
          String(r.id), String(r.name), String(r.description || ''), String(r.source || 'upload'),
          r.source_url ? String(r.source_url) : null, Number(r.size_bytes || 0), String(r.version),
          String(r.status || 'live'), Number(r.is_free || 0), Number(r.sort_order || 0),
          clampScale(r.scale), JSON.stringify(parseNameList(r.hidden_clips)), String(r.created_at), String(r.updated_at)
        );
      }
    }
    const remoteModelIds = new Set(modelMeta.map((r) => String(r.id)));
    const oldModelCutoff = new Date(Date.now() - 2 * 60_000).toISOString();
    localModels.forEach((m, id) => {
      if (!remoteModelIds.has(id) && m.updated_at < oldModelCutoff) {
        db.prepare('DELETE FROM buddy_models WHERE id = ?').run(id);
      }
    });

    // Keep buddy_redeem_codes in sync across server instances (new codes, revokes, deletes).
    const localCodes = new Map(
      (db.prepare('SELECT id, status, updated_at FROM buddy_redeem_codes').all() as Array<{
        id: string; status: string; updated_at: string;
      }>).map((r) => [r.id, r])
    );
    const codesChanged = codeMeta.some((r) => {
      const mine = localCodes.get(String(r.id));
      return !mine || String(r.updated_at) > mine.updated_at || String(r.status || 'live') !== mine.status;
    });
    if (codesChanged) {
      const rows = await pgSelect('SELECT * FROM buddy_redeem_codes');
      const insCode = db.prepare(
        `INSERT OR REPLACE INTO buddy_redeem_codes (id, code, label, model_ids, max_uses, expires_at, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of rows) {
        const mine = localCodes.get(String(r.id));
        if (mine && String(r.updated_at) < mine.updated_at) continue;
        insCode.run(
          String(r.id), String(r.code), String(r.label || ''), String(r.model_ids || '[]'),
          Number(r.max_uses || 0), r.expires_at ? String(r.expires_at) : null, String(r.status || 'live'),
          String(r.created_at), String(r.updated_at)
        );
      }
    }
    const remoteCodeIds = new Set(codeMeta.map((r) => String(r.id)));
    localCodes.forEach((c, id) => {
      if (!remoteCodeIds.has(id) && c.updated_at < oldModelCutoff) {
        db.prepare('DELETE FROM buddy_redeem_codes WHERE id = ?').run(id);
      }
    });

    const localCfg = new Map(
      (db.prepare('SELECT model_id, updated_at FROM buddy_anim_configs').all() as Array<{ model_id: string; updated_at: string }>).map(
        (r) => [r.model_id, r.updated_at]
      )
    );
    const insCfg = db.prepare(
      'INSERT OR REPLACE INTO buddy_anim_configs (model_id, config, updated_at) VALUES (?, ?, ?)'
    );
    for (const r of cfgs) {
      const id = String(r.model_id);
      const at = String(r.updated_at);
      const mine = localCfg.get(id);
      if (mine === undefined || at > mine) insCfg.run(id, JSON.stringify(cleanAnimConfig(r.config)), at);
    }
    const localClips = new Map(
      (db.prepare('SELECT id, updated_at FROM buddy_shared_clips').all() as Array<{ id: string; updated_at: string }>).map(
        (r) => [r.id, r.updated_at]
      )
    );
    const newer = clipMeta.some((r) => {
      const mine = localClips.get(String(r.id));
      return mine === undefined || String(r.updated_at) > mine;
    });
    let changed = false;
    if (newer) {
      const rows = await pgSelect('SELECT * FROM buddy_shared_clips');
      const insClip = db.prepare(
        `INSERT OR REPLACE INTO buddy_shared_clips (id, name, source_model_id, data, size_bytes, enabled, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of rows) {
        const mine = localClips.get(String(r.id));
        if (mine !== undefined && String(r.updated_at) <= mine) continue;
        insClip.run(
          String(r.id), String(r.name), String(r.source_model_id || ''), String(r.data || '{}'),
          Number(r.size_bytes || 0), Number(r.enabled ?? 1), Number(r.sort_order || 0),
          String(r.created_at), String(r.updated_at)
        );
        changed = true;
      }
    }
    // Removed on another instance (only rows that are not brand new here).
    const remoteIds = new Set(clipMeta.map((r) => String(r.id)));
    const oldEnough = new Date(Date.now() - 2 * 60_000).toISOString();
    localClips.forEach((at, id) => {
      if (!remoteIds.has(id) && at < oldEnough) {
        db.prepare('DELETE FROM buddy_shared_clips WHERE id = ?').run(id);
        changed = true;
      }
    });
    if (changed) sharedPackCache = null;
    await syncVoicesFromPg();
  })()
    .catch((err) => {
      console.warn('[buddy-models] live sync failed:', err instanceof Error ? err.message : err);
    })
    .finally(() => {
      liveSyncing = null;
    });
  return liveSyncing;
}

/**
 * Syncs one user's unlocked/selected buddy row from Cloud SQL (if newer), preventing stale
 * multi-instance Cloud Run reads from reverting a user's selected model back to Nezuko.
 */
export async function syncUserBuddyFromCloud(userId: string): Promise<void> {
  if (!pgDb || !userId) return;
  try {
    const res = await pgDb.execute(
      sql`SELECT user_id, unlocked_json, selected_model_id, updated_at FROM buddy_user_models WHERE user_id = ${userId} LIMIT 1`
    );
    const rows = ((res as unknown as { rows?: PgRows }).rows || []) as PgRows;
    const remote = rows[0];
    if (!remote) return;
    const remoteAt = String(remote.updated_at || '');
    const local = db
      .prepare('SELECT updated_at FROM buddy_user_models WHERE user_id = ?')
      .get(userId) as { updated_at?: string } | undefined;
    if (!local || (remoteAt && remoteAt > String(local.updated_at || ''))) {
      db.prepare(
        `INSERT OR REPLACE INTO buddy_user_models (user_id, unlocked_json, selected_model_id, updated_at)
         VALUES (?, ?, ?, ?)`
      ).run(
        String(remote.user_id),
        String(remote.unlocked_json || '[]'),
        remote.selected_model_id ? String(remote.selected_model_id) : null,
        remoteAt || nowIso()
      );
    }
  } catch (err) {
    console.warn('[buddy-models] user cloud sync failed:', err instanceof Error ? err.message : err);
  }
}

/**
 * Syncs a specific redeem code (and its redemptions) from Cloud SQL so codes created or used on
 * another server instance work immediately without waiting for the periodic live sync.
 */
export async function syncRedeemCodeFromCloud(rawCode: string, userId: string): Promise<void> {
  if (!pgDb) return;
  const code = normalizeRedeemCode(rawCode);
  if (code.length < 4) return;
  try {
    const res = await pgDb.execute(
      sql`SELECT id, code, label, model_ids, max_uses, expires_at, status, created_at, updated_at FROM buddy_redeem_codes WHERE code = ${code} LIMIT 1`
    );
    const rows = ((res as unknown as { rows?: PgRows }).rows || []) as PgRows;
    const remote = rows[0];
    if (!remote) return;
    const remoteId = String(remote.id);
    const remoteAt = String(remote.updated_at || '');
    const local = db
      .prepare('SELECT updated_at FROM buddy_redeem_codes WHERE id = ?')
      .get(remoteId) as { updated_at?: string } | undefined;
    if (!local || (remoteAt && remoteAt >= String(local.updated_at || ''))) {
      db.prepare(
        `INSERT OR REPLACE INTO buddy_redeem_codes (id, code, label, model_ids, max_uses, expires_at, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        remoteId,
        String(remote.code),
        String(remote.label || ''),
        String(remote.model_ids || '[]'),
        Number(remote.max_uses || 0),
        remote.expires_at ? String(remote.expires_at) : null,
        String(remote.status || 'live'),
        String(remote.created_at),
        remoteAt || nowIso()
      );
    }
    const redRes = await pgDb.execute(
      sql`SELECT code_id, user_id, redeemed_at FROM buddy_code_redemptions WHERE code_id = ${remoteId} AND (user_id = ${userId} OR ${Number(remote.max_uses || 0)} > 0)`
    );
    const redRows = ((redRes as unknown as { rows?: PgRows }).rows || []) as PgRows;
    if (redRows.length) {
      const insRed = db.prepare(
        'INSERT OR IGNORE INTO buddy_code_redemptions (code_id, user_id, redeemed_at) VALUES (?, ?, ?)'
      );
      for (const rr of redRows) {
        insRed.run(String(rr.code_id), String(rr.user_id), String(rr.redeemed_at || nowIso()));
      }
    }
  } catch (err) {
    console.warn('[buddy-models] redeem code cloud sync failed:', err instanceof Error ? err.message : err);
  }
}

/**
 * Voice lines from Cloud SQL: downloads the ones this server does not have yet and drops the ones
 * deleted on another server instance (older than 2 minutes, so a brand-new upload is never lost).
 */
async function syncVoicesFromPg(): Promise<void> {
  if (!pgDb) return;
  const remote = await pgSelect('SELECT id FROM buddy_voices');
  const remoteIds = new Set(remote.map((r) => String(r.id)));
  const local = db.prepare('SELECT id, created_at FROM buddy_voices').all() as Array<{ id: string; created_at: string }>;
  const localIds = new Set(local.map((r) => r.id));
  const missing = [...remoteIds].filter((id) => !localIds.has(id));
  if (missing.length) {
    const list = missing.map((id) => `'${id.replace(/'/g, "''")}'`).join(',');
    const rows = await pgSelect(`SELECT * FROM buddy_voices WHERE id IN (${list})`);
    const ins = db.prepare(
      `INSERT OR REPLACE INTO buddy_voices (id, model_id, clip_key, name, mime, data, size_bytes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of rows) {
      const buf = Buffer.from(String(r.data_b64 || ''), 'base64');
      if (!buf.length) continue;
      ins.run(
        String(r.id), String(r.model_id), String(r.clip_key), String(r.name || ''), String(r.mime),
        buf, buf.length, String(r.created_at)
      );
    }
  }
  const oldEnough = new Date(Date.now() - 2 * 60_000).toISOString();
  for (const r of local) {
    if (!remoteIds.has(r.id) && r.created_at < oldEnough) db.prepare('DELETE FROM buddy_voices WHERE id = ?').run(r.id);
  }
}

function pgUpsertModel(id: string): void {
  const r = db.prepare('SELECT * FROM buddy_models WHERE id = ?').get(id) as BuddyModelRow | undefined;
  if (!r) return;
  cloudBg(() =>
    pgDb!.execute(sql`INSERT INTO buddy_models (id, name, description, source, source_url, size_bytes, version, status, is_free, sort_order, scale, hidden_clips, created_at, updated_at)
      VALUES (${r.id}, ${r.name}, ${r.description}, ${r.source}, ${r.source_url}, ${r.size_bytes}, ${r.version}, ${r.status}, ${r.is_free}, ${r.sort_order}, ${clampScale(r.scale)}, ${JSON.stringify(parseNameList(r.hidden_clips))}, ${r.created_at}, ${r.updated_at})
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, source = EXCLUDED.source,
        source_url = EXCLUDED.source_url, size_bytes = EXCLUDED.size_bytes, version = EXCLUDED.version, status = EXCLUDED.status,
        is_free = EXCLUDED.is_free, sort_order = EXCLUDED.sort_order, scale = EXCLUDED.scale, hidden_clips = EXCLUDED.hidden_clips,
        updated_at = EXCLUDED.updated_at`)
  );
}

function pgUpsertCode(id: string): void {
  const r = db.prepare('SELECT * FROM buddy_redeem_codes WHERE id = ?').get(id) as BuddyCodeRow | undefined;
  if (!r) return;
  cloudBg(() =>
    pgDb!.execute(sql`INSERT INTO buddy_redeem_codes (id, code, label, model_ids, max_uses, expires_at, status, created_at, updated_at)
      VALUES (${r.id}, ${r.code}, ${r.label}, ${r.model_ids}, ${r.max_uses}, ${r.expires_at}, ${r.status}, ${r.created_at}, ${r.updated_at})
      ON CONFLICT (id) DO UPDATE SET label = EXCLUDED.label, model_ids = EXCLUDED.model_ids, max_uses = EXCLUDED.max_uses,
        expires_at = EXCLUDED.expires_at, status = EXCLUDED.status, updated_at = EXCLUDED.updated_at`)
  );
}

function pgUpsertUser(userId: string): void {
  const r = db.prepare('SELECT * FROM buddy_user_models WHERE user_id = ?').get(userId) as
    | { user_id: string; unlocked_json: string; selected_model_id: string | null; updated_at: string }
    | undefined;
  if (!r) return;
  cloudBg(() =>
    pgDb!.execute(sql`INSERT INTO buddy_user_models (user_id, unlocked_json, selected_model_id, updated_at)
      VALUES (${r.user_id}, ${r.unlocked_json}, ${r.selected_model_id}, ${r.updated_at})
      ON CONFLICT (user_id) DO UPDATE SET unlocked_json = EXCLUDED.unlocked_json,
        selected_model_id = EXCLUDED.selected_model_id, updated_at = EXCLUDED.updated_at`)
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function nowIso(): string {
  return new Date().toISOString();
}

function isGlb(buf: Buffer): boolean {
  return buf.length > 20 && buf.readUInt32LE(0) === 0x46546c67; // "glTF"
}

function slugify(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

export function normalizeRedeemCode(raw: string): string {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 40);
}

function randomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(10);
  let out = '';
  for (let i = 0; i < 10; i += 1) out += alphabet[bytes[i] % alphabet.length];
  return `P2P-${out.slice(0, 5)}-${out.slice(5)}`;
}

/** Dropbox share links → direct download (dl=1). */
function normalizeSourceUrl(raw: string): string {
  const url = new URL(String(raw || '').trim());
  if (url.protocol !== 'https:') throw new Error('Model link must start with https://');
  if (/(^|\.)dropbox\.com$/i.test(url.hostname)) {
    url.searchParams.delete('raw');
    url.searchParams.set('dl', '1');
  }
  return url.toString();
}

function modelFileUrl(r: Pick<BuddyModelRow, 'id' | 'version'>): string {
  return `/buddy/models/${encodeURIComponent(r.id)}.glb?v=${encodeURIComponent(r.version)}`;
}

function listModelRows(): BuddyModelRow[] {
  return db
    .prepare('SELECT * FROM buddy_models ORDER BY sort_order ASC, created_at ASC')
    .all() as unknown as BuddyModelRow[];
}

/**
 * unlocked_json keeps the user's unlocked model ids. An entry written as "!<id>" means the admin
 * revoked that model for this user (it stays hidden even if it is "Free for all", and the same old
 * code can't bring it back). Kept inside the existing column so the Cloud SQL schema is unchanged.
 */
const REVOKED_PREFIX = '!';

function readUserRow(userId: string): { unlocked: string[]; revoked: string[]; selected: string | null } {
  const r = db
    .prepare('SELECT unlocked_json, selected_model_id FROM buddy_user_models WHERE user_id = ?')
    .get(userId) as { unlocked_json?: string; selected_model_id?: string | null } | undefined;
  let entries: string[] = [];
  try {
    const parsed = JSON.parse(r?.unlocked_json || '[]');
    if (Array.isArray(parsed)) entries = parsed.map(String);
  } catch {
    entries = [];
  }
  const revoked = entries.filter((e) => e.startsWith(REVOKED_PREFIX)).map((e) => e.slice(REVOKED_PREFIX.length));
  const unlocked = entries.filter((e) => !e.startsWith(REVOKED_PREFIX) && !revoked.includes(e));
  return { unlocked, revoked, selected: r?.selected_model_id || null };
}

function writeUserRow(userId: string, unlocked: string[], selected: string | null, revoked?: string[]): void {
  const rev = Array.from(new Set(revoked ?? readUserRow(userId).revoked)).filter((id) => id && id !== BUILTIN_MODEL_ID);
  const unl = Array.from(new Set(unlocked)).filter((id) => !rev.includes(id));
  const entries = [...unl, ...rev.map((id) => REVOKED_PREFIX + id)];
  db.prepare(
    `INSERT INTO buddy_user_models (user_id, unlocked_json, selected_model_id, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET unlocked_json = excluded.unlocked_json,
       selected_model_id = excluded.selected_model_id, updated_at = excluded.updated_at`
  ).run(userId, JSON.stringify(entries), selected && rev.includes(selected) ? null : selected, nowIso());
  pgUpsertUser(userId);
}

// ---------------------------------------------------------------------------
// User API
// ---------------------------------------------------------------------------
export function getUserBuddyState(userId: string): {
  models: PublicBuddyModel[];
  selectedId: string;
  sharedClipsUrl: string;
} {
  const { unlocked, revoked, selected } = readUserRow(userId);
  const models: PublicBuddyModel[] = [
    {
      ...BUILTIN_MODEL,
      isDefault: true,
      isFree: true,
      unlocked: true,
      hiddenClips: [],
      animConfig: getAnimConfig(BUILTIN_MODEL_ID),
      voices: voicesFor(BUILTIN_MODEL_ID),
    },
  ];
  for (const r of listModelRows()) {
    if (r.status !== 'live') continue;
    // Revoked for this user by the admin (Nezuko, the built-in buddy, can never be revoked).
    if (revoked.includes(r.id)) continue;
    const isFree = Number(r.is_free) === 1;
    // A model stays invisible to a user until they unlock it with a redeem code
    // (or the admin marks it "Free for all").
    if (!isFree && !unlocked.includes(r.id)) continue;
    models.push({
      id: r.id,
      name: r.name,
      description: r.description,
      url: modelFileUrl(r),
      sizeBytes: Number(r.size_bytes || 0),
      isDefault: false,
      isFree,
      unlocked: true,
      scale: clampScale(r.scale),
      hiddenClips: parseNameList(r.hidden_clips),
      animConfig: getAnimConfig(r.id, r.hidden_clips),
      voices: voicesFor(r.id),
    });
  }
  const selectedOk = models.find((m) => m.id === selected && m.unlocked);
  const v = sharedClipsVersion();
  return {
    models,
    selectedId: selectedOk ? selectedOk.id : BUILTIN_MODEL_ID,
    sharedClipsUrl: v ? `/buddy/shared-clips.json?v=${v}` : '',
  };
}

export function selectUserBuddyModel(userId: string, modelId: string) {
  const state = getUserBuddyState(userId);
  const target = state.models.find((m) => m.id === modelId);
  if (!target) throw new Error('This buddy model is not available.');
  if (!target.unlocked) throw new Error('This buddy model is locked. Redeem a code to unlock it.');
  const { unlocked } = readUserRow(userId);
  writeUserRow(userId, unlocked, target.id === BUILTIN_MODEL_ID ? null : target.id);
  return getUserBuddyState(userId);
}

export function redeemBuddyCode(userId: string, rawCode: string) {
  const code = normalizeRedeemCode(rawCode);
  if (code.length < 4) throw new Error('Please enter a valid code.');
  const row = db.prepare('SELECT * FROM buddy_redeem_codes WHERE code = ?').get(code) as BuddyCodeRow | undefined;
  if (!row || row.status !== 'live') throw new Error('This code is invalid or no longer active.');
  if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) throw new Error('This code has expired.');

  let modelIds: string[] = [];
  try {
    const parsed = JSON.parse(row.model_ids || '[]');
    if (Array.isArray(parsed)) modelIds = parsed.map(String);
  } catch {
    modelIds = [];
  }
  const liveIds = new Set(listModelRows().filter((m) => m.status === 'live').map((m) => m.id));
  modelIds = modelIds.filter((id) => liveIds.has(id));
  if (modelIds.length === 0) throw new Error('The model for this code is not available right now.');

  const already = db
    .prepare('SELECT 1 AS x FROM buddy_code_redemptions WHERE code_id = ? AND user_id = ?')
    .get(row.id, userId);
  const { unlocked, revoked, selected } = readUserRow(userId);
  // A buddy the admin revoked can't come back with the same old code (a new code from the admin does).
  if (already) {
    const blocked = modelIds.filter((id) => revoked.includes(id));
    if (blocked.length > 0 && blocked.length === modelIds.length) {
      throw new Error('This buddy was removed from your account by the administrator.');
    }
    modelIds = modelIds.filter((id) => !revoked.includes(id));
  }
  const newlyUnlocked = modelIds.filter((id) => !unlocked.includes(id));

  if (!already) {
    if (newlyUnlocked.length === 0) {
      return { ...getUserBuddyState(userId), unlockedIds: [] as string[], message: 'You already have this buddy.' };
    }
    if (Number(row.max_uses) > 0) {
      const used = db
        .prepare('SELECT COUNT(*) AS n FROM buddy_code_redemptions WHERE code_id = ?')
        .get(row.id) as { n: number };
      if (Number(used.n) >= Number(row.max_uses)) throw new Error('This code has reached its usage limit.');
    }
    const at = nowIso();
    db.prepare('INSERT OR IGNORE INTO buddy_code_redemptions (code_id, user_id, redeemed_at) VALUES (?, ?, ?)').run(
      row.id,
      userId,
      at
    );
    cloudBg(() =>
      pgDb!.execute(sql`INSERT INTO buddy_code_redemptions (code_id, user_id, redeemed_at)
        VALUES (${row.id}, ${userId}, ${at}) ON CONFLICT DO NOTHING`)
    );
  }

  writeUserRow(
    userId,
    [...unlocked, ...modelIds],
    selected,
    revoked.filter((id) => !modelIds.includes(id))
  );
  const names = listModelRows()
    .filter((m) => newlyUnlocked.includes(m.id))
    .map((m) => m.name);
  return {
    ...getUserBuddyState(userId),
    unlockedIds: newlyUnlocked,
    message: names.length > 0 ? `Unlocked: ${names.join(', ')}` : 'You already have this buddy.',
  };
}

// ---------------------------------------------------------------------------
// Admin API
// ---------------------------------------------------------------------------
function codeUses(codeId: string): number {
  const r = db.prepare('SELECT COUNT(*) AS n FROM buddy_code_redemptions WHERE code_id = ?').get(codeId) as {
    n: number;
  };
  return Number(r?.n || 0);
}

/** Admin: which buddies one user has (for the per-user revoke list). */
export function adminGetUserBuddies(userId: string) {
  const uid = String(userId || '').trim();
  if (!uid) throw new Error('User not found.');
  const { unlocked, revoked, selected } = readUserRow(uid);
  const models = listModelRows().map((r) => {
    const isFree = Number(r.is_free) === 1;
    const access = revoked.includes(r.id)
      ? 'revoked'
      : unlocked.includes(r.id)
        ? 'unlocked'
        : isFree
          ? 'free'
          : 'none';
    return {
      id: r.id,
      name: r.name,
      status: r.status,
      isFree,
      access,
      selected: selected === r.id,
    };
  });
  return {
    userId: uid,
    builtin: { id: BUILTIN_MODEL_ID, name: BUILTIN_MODEL.name, selected: !selected || !models.some((m) => m.selected) },
    models,
  };
}

/**
 * Admin: revoke one buddy from one user (or give it back). Nezuko is the built-in free buddy and is
 * never revoked. A revoked buddy disappears from the user's app (if it was selected, Nezuko takes over).
 */
export async function adminSetUserBuddy(userId: string, modelId: string, action: string) {
  await ensureBuddyHydrated();
  const uid = String(userId || '').trim();
  const id = String(modelId || '').trim();
  if (!uid) throw new Error('User not found.');
  if (!id) throw new Error('Pick a buddy.');
  if (id === BUILTIN_MODEL_ID) throw new Error('Nezuko is the free default buddy and can’t be revoked.');
  if (!listModelRows().some((r) => r.id === id)) throw new Error('This buddy model does not exist.');
  const { unlocked, revoked, selected } = readUserRow(uid);
  if (action === 'revoke') {
    writeUserRow(
      uid,
      unlocked.filter((x) => x !== id),
      selected === id ? null : selected,
      [...revoked, id]
    );
  } else if (action === 'restore' || action === 'grant') {
    writeUserRow(
      uid,
      [...unlocked, id],
      selected,
      revoked.filter((x) => x !== id)
    );
  } else {
    throw new Error('Unknown action.');
  }
  return adminGetUserBuddies(uid);
}

export function adminListBuddy() {
  const models = listModelRows().map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    source: r.source,
    sourceUrl: r.source_url,
    sizeBytes: Number(r.size_bytes || 0),
    version: r.version,
    status: r.status,
    isFree: Number(r.is_free) === 1,
    sortOrder: Number(r.sort_order || 0),
    scale: clampScale(r.scale),
    hiddenClips: parseNameList(r.hidden_clips),
    animConfig: getAnimConfig(r.id, r.hidden_clips),
    url: modelFileUrl(r),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
  const sharedClips = listSharedClipRows().map((r) => ({
    id: r.id,
    name: r.name,
    sourceModelId: r.source_model_id,
    sizeBytes: Number(r.size_bytes || 0),
    enabled: Number(r.enabled) === 1,
    createdAt: r.created_at,
  }));
  const codes = (
    db.prepare('SELECT * FROM buddy_redeem_codes ORDER BY created_at DESC').all() as unknown as BuddyCodeRow[]
  ).map((r) => {
    let modelIds: string[] = [];
    try {
      modelIds = JSON.parse(r.model_ids || '[]');
    } catch {
      modelIds = [];
    }
    const expired = Boolean(r.expires_at && Date.parse(r.expires_at) <= Date.now());
    return {
      id: r.id,
      code: r.code,
      label: r.label,
      modelIds,
      maxUses: Number(r.max_uses || 0),
      uses: codeUses(r.id),
      expiresAt: r.expires_at,
      isExpired: expired,
      status: r.status,
      createdAt: r.created_at,
    };
  });
  return {
    builtin: { ...BUILTIN_MODEL, isDefault: true, isFree: true, animConfig: getAnimConfig(BUILTIN_MODEL_ID) },
    models,
    codes,
    sharedClips,
    sharedClipsUrl: sharedClipsVersion() ? `/buddy/shared-clips.json?v=${sharedClipsVersion()}` : '',
    voicePacks: listBuiltinVoicePacks(),
    voices: listVoiceRows().map((r) => ({
      id: r.id,
      modelId: r.model_id,
      key: r.clip_key,
      name: r.name,
      sizeBytes: Number(r.size_bytes || 0),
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

async function downloadGlb(url: string): Promise<Buffer> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 90_000);
  try {
    const res = await fetch(url, { redirect: 'follow', signal: ctrl.signal });
    if (!res.ok) throw new Error(`Model link returned HTTP ${res.status}`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_MODEL_BYTES) throw new Error('Model is larger than 32 MB.');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_MODEL_BYTES) throw new Error('Model is larger than 32 MB.');
    if (!isGlb(buf)) throw new Error('The link did not return a .vrm / .glb file (use a direct download link).');
    return buf;
  } finally {
    clearTimeout(timer);
  }
}

function cachePath(id: string, version: string): string {
  return path.join(CACHE_DIR, `${slugify(id)}-${slugify(version)}.glb`);
}

async function writeCache(id: string, version: string, buf: Buffer): Promise<string> {
  await fs.promises.mkdir(CACHE_DIR, { recursive: true });
  const target = cachePath(id, version);
  const tmp = `${target}.${process.pid}.${Date.now()}.part`;
  await fs.promises.writeFile(tmp, buf);
  await fs.promises.rename(tmp, target);
  return target;
}

function storeAsset(id: string, version: string, buf: Buffer): void {
  db.prepare('INSERT OR REPLACE INTO buddy_model_assets (id, version, data) VALUES (?, ?, ?)').run(id, version, buf);
  const b64 = buf.toString('base64');
  cloudBg(() =>
    pgDb!.execute(sql`INSERT INTO buddy_model_assets (id, version, data_b64) VALUES (${id}, ${version}, ${b64})
      ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, data_b64 = EXCLUDED.data_b64`)
  );
}

export async function adminSaveBuddyModel(input: {
  id?: string;
  name?: string;
  description?: string;
  sourceUrl?: string;
  fileBuffer?: Buffer;
  status?: string;
  isFree?: boolean;
  sortOrder?: number;
  scale?: number;
  hiddenClips?: unknown;
  isUpdate?: boolean;
}) {
  await ensureBuddyHydrated();
  const existing = input.id
    ? (db.prepare('SELECT * FROM buddy_models WHERE id = ?').get(input.id) as BuddyModelRow | undefined)
    : undefined;
  if (input.isUpdate && !existing) throw new Error('Model not found.');

  const name = String(input.name ?? existing?.name ?? '').trim().slice(0, 40);
  if (!name) throw new Error('Model name is required.');
  let id = existing?.id || slugify(input.id || name);
  if (!id) throw new Error('Model id is required.');
  if (id === BUILTIN_MODEL_ID) throw new Error('"neziko" is the built-in default model id.');
  if (!existing && db.prepare('SELECT 1 AS x FROM buddy_models WHERE id = ?').get(id)) {
    id = `${id}-${crypto.randomBytes(2).toString('hex')}`;
  }

  let source: 'upload' | 'url' = existing?.source || 'upload';
  let sourceUrl: string | null = existing?.source_url || null;
  let sizeBytes = Number(existing?.size_bytes || 0);
  let version = existing?.version || '';
  let newBuf: Buffer | null = null;

  if (input.fileBuffer && input.fileBuffer.length > 0) {
    if (input.fileBuffer.length > MAX_MODEL_BYTES) throw new Error('Model is larger than 32 MB.');
    if (!isGlb(input.fileBuffer)) throw new Error('Please upload a .vrm or binary .glb file.');
    newBuf = input.fileBuffer;
    source = 'upload';
    sourceUrl = null;
  } else if (input.sourceUrl && input.sourceUrl.trim() && input.sourceUrl.trim() !== existing?.source_url) {
    sourceUrl = normalizeSourceUrl(input.sourceUrl);
    newBuf = await downloadGlb(sourceUrl);
    source = 'url';
  } else if (!existing) {
    throw new Error('Upload a .vrm / .glb file or paste a direct https link.');
  }

  if (newBuf) {
    sizeBytes = newBuf.length;
    version = crypto.createHash('sha1').update(newBuf).digest('hex').slice(0, 12);
    await writeCache(id, version, newBuf);
    if (source === 'upload') storeAsset(id, version, newBuf);
  }

  const now = nowIso();
  const status = input.status === 'hidden' ? 'hidden' : input.status === 'live' ? 'live' : existing?.status || 'live';
  const isFree = typeof input.isFree === 'boolean' ? (input.isFree ? 1 : 0) : Number(existing?.is_free || 0);
  const maxSort = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM buddy_models').get() as { m: number };
  const sortOrder = Number.isFinite(input.sortOrder)
    ? Number(input.sortOrder)
    : existing
      ? Number(existing.sort_order)
      : Number(maxSort.m || 0) + 1;
  const description = String(input.description ?? existing?.description ?? '').trim().slice(0, 120);
  const scale =
    input.scale !== undefined && Number.isFinite(input.scale)
      ? clampScale(input.scale)
      : clampScale(existing?.scale);
  const hiddenClips = JSON.stringify(
    input.hiddenClips !== undefined ? parseNameList(input.hiddenClips) : parseNameList(existing?.hidden_clips)
  );

  db.prepare(
    `INSERT INTO buddy_models (id, name, description, source, source_url, size_bytes, version, status, is_free, sort_order, scale, hidden_clips, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, source = excluded.source,
       source_url = excluded.source_url, size_bytes = excluded.size_bytes, version = excluded.version, status = excluded.status,
       is_free = excluded.is_free, sort_order = excluded.sort_order, scale = excluded.scale, hidden_clips = excluded.hidden_clips,
       updated_at = excluded.updated_at`
  ).run(id, name, description, source, sourceUrl, sizeBytes, version, status, isFree, sortOrder, scale, hiddenClips, existing?.created_at || now, now);
  pgUpsertModel(id);
  const done = await adminDone();
  kickDefaultVoiceSeed(true); // e.g. Rem uploaded again → her voice lines come back by themselves
  return done;
}

export async function adminDeleteBuddyModel(id: string) {
  await ensureBuddyHydrated();
  db.prepare('DELETE FROM buddy_models WHERE id = ?').run(id);
  db.prepare('DELETE FROM buddy_model_assets WHERE id = ?').run(id);
  db.prepare('DELETE FROM buddy_anim_configs WHERE model_id = ?').run(id);
  db.prepare('DELETE FROM buddy_voices WHERE model_id = ?').run(id);
  cloudBg(async () => {
    await pgDb!.execute(sql`DELETE FROM buddy_models WHERE id = ${id}`);
    await pgDb!.execute(sql`DELETE FROM buddy_model_assets WHERE id = ${id}`);
    await pgDb!.execute(sql`DELETE FROM buddy_anim_configs WHERE model_id = ${id}`);
    await pgDb!.execute(sql`DELETE FROM buddy_voices WHERE model_id = ${id}`);
  });
  await clearSeedMarkers(id).catch(() => undefined);
  return adminDone();
}

export async function adminCreateBuddyCode(input: {
  code?: string;
  label?: string;
  modelIds?: unknown;
  maxUses?: unknown;
  expiresInDays?: unknown;
}) {
  await ensureBuddyHydrated();
  const ids = Array.isArray(input.modelIds) ? input.modelIds.map(String) : [];
  const known = new Set(listModelRows().map((m) => m.id));
  const modelIds = Array.from(new Set(ids.filter((id) => known.has(id))));
  if (modelIds.length === 0) throw new Error('Select at least one model for this code.');
  const code = normalizeRedeemCode(input.code || '') || randomCode();
  if (code.length < 4) throw new Error('Code must be at least 4 characters (A-Z, 0-9, -).');
  if (db.prepare('SELECT 1 AS x FROM buddy_redeem_codes WHERE code = ?').get(code)) {
    throw new Error('This code already exists.');
  }
  const maxUses = Math.max(0, Math.min(1_000_000, Math.floor(Number(input.maxUses) || 0)));
  const days = Math.max(0, Math.min(3650, Number(input.expiresInDays) || 0));
  const expiresAt = days > 0 ? new Date(Date.now() + days * 86_400_000).toISOString() : null;
  const id = crypto.randomUUID();
  const now = nowIso();
  db.prepare(
    `INSERT INTO buddy_redeem_codes (id, code, label, model_ids, max_uses, expires_at, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'live', ?, ?)`
  ).run(id, code, String(input.label || '').trim().slice(0, 60), JSON.stringify(modelIds), maxUses, expiresAt, now, now);
  pgUpsertCode(id);
  return adminDone();
}

export async function adminUpdateBuddyCode(id: string, status: string) {
  await ensureBuddyHydrated();
  const next = status === 'revoked' ? 'revoked' : 'live';
  db.prepare('UPDATE buddy_redeem_codes SET status = ?, updated_at = ? WHERE id = ?').run(next, nowIso(), id);
  pgUpsertCode(id);
  return adminDone();
}

export async function adminDeleteBuddyCode(id: string) {
  await ensureBuddyHydrated();
  db.prepare('DELETE FROM buddy_redeem_codes WHERE id = ?').run(id);
  cloudBg(() => pgDb!.execute(sql`DELETE FROM buddy_redeem_codes WHERE id = ${id}`));
  return adminDone();
}

// ---------------------------------------------------------------------------
// Per-model animation settings (works for the built-in Nezuko too).
// ---------------------------------------------------------------------------
function getAnimConfig(modelId: string, legacyHidden?: string): BuddyAnimConfig {
  const row = db.prepare('SELECT config FROM buddy_anim_configs WHERE model_id = ?').get(modelId) as
    | { config: string }
    | undefined;
  const cfg = cleanAnimConfig(row?.config || '{}');
  // Animations turned off with the older On/Off switch.
  const hidden = parseNameList(legacyHidden || '[]');
  if (hidden.length) {
    cfg.modes = { ...(cfg.modes || {}) };
    hidden.forEach((name) => {
      if (!cfg.modes![`own:${name}`]) cfg.modes![`own:${name}`] = 'off';
    });
  }
  return cfg;
}

export async function adminSaveAnimConfig(modelId: string, raw: unknown) {
  await ensureBuddyHydrated();
  const id = String(modelId || '').slice(0, 60);
  if (id !== BUILTIN_MODEL_ID && !db.prepare('SELECT 1 AS x FROM buddy_models WHERE id = ?').get(id)) {
    throw new Error('Model not found.');
  }
  const config = JSON.stringify(cleanAnimConfig(raw));
  const now = nowIso();
  db.prepare(
    `INSERT INTO buddy_anim_configs (model_id, config, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(model_id) DO UPDATE SET config = excluded.config, updated_at = excluded.updated_at`
  ).run(id, config, now);
  // The full settings now include the old On/Off list.
  if (id !== BUILTIN_MODEL_ID) {
    db.prepare("UPDATE buddy_models SET hidden_clips = '[]' WHERE id = ?").run(id);
    pgUpsertModel(id);
  }
  cloudBg(() =>
    pgDb!.execute(sql`INSERT INTO buddy_anim_configs (model_id, config, updated_at) VALUES (${id}, ${config}, ${now})
      ON CONFLICT (model_id) DO UPDATE SET config = EXCLUDED.config, updated_at = EXCLUDED.updated_at`)
  );
  return adminDone();
}

// ---------------------------------------------------------------------------
// Shared animations: the admin picks animations from a model (e.g. a catwalk or a dance) and
// shares them with EVERY model. Stored compact (normalized humanoid clip, ≈ 20–150 KB each).
// ---------------------------------------------------------------------------
function listSharedClipRows(): BuddySharedClipRow[] {
  return db
    .prepare(
      'SELECT id, name, source_model_id, size_bytes, enabled, sort_order, created_at, updated_at, \'\' AS data FROM buddy_shared_clips ORDER BY sort_order ASC, created_at ASC'
    )
    .all() as unknown as BuddySharedClipRow[];
}

function sharedClipsVersion(): string {
  const rows = listSharedClipRows().filter((r) => Number(r.enabled) === 1);
  if (!rows.length) return '';
  const h = crypto.createHash('sha1');
  rows.forEach((r) => h.update(`${r.id}|${r.updated_at}|${r.name};`));
  return h.digest('hex').slice(0, 12);
}

function pgUpsertSharedClip(id: string): void {
  const r = db.prepare('SELECT * FROM buddy_shared_clips WHERE id = ?').get(id) as BuddySharedClipRow | undefined;
  if (!r) return;
  cloudBg(() =>
    pgDb!.execute(sql`INSERT INTO buddy_shared_clips (id, name, source_model_id, data, size_bytes, enabled, sort_order, created_at, updated_at)
      VALUES (${r.id}, ${r.name}, ${r.source_model_id}, ${r.data}, ${r.size_bytes}, ${r.enabled}, ${r.sort_order}, ${r.created_at}, ${r.updated_at})
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, source_model_id = EXCLUDED.source_model_id, data = EXCLUDED.data,
        size_bytes = EXCLUDED.size_bytes, enabled = EXCLUDED.enabled, sort_order = EXCLUDED.sort_order, updated_at = EXCLUDED.updated_at`)
  );
}

/** Validates a packed clip (see src/lib/mate/mateClips.ts PackedEmoteClip) and stores it. */
export async function adminShareBuddyClip(input: { modelId: string; name?: string; buffer?: Buffer }) {
  await ensureBuddyHydrated();
  if (!input.buffer || !input.buffer.length) throw new Error('Animation data is missing.');
  if (input.buffer.length > MAX_SHARED_CLIP_BYTES) throw new Error('This animation is too long to share (max ≈ 1.5 MB).');
  let clip: Record<string, unknown>;
  try {
    clip = JSON.parse(input.buffer.toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new Error('Animation data is not valid.');
  }
  const d = Number(clip.d);
  const n = Number(clip.n);
  const bones = clip.b;
  if (!Number.isFinite(d) || d <= 0 || d > 120 || !Number.isFinite(n) || n < 2 || n > 4000) {
    throw new Error('Animation data is not valid.');
  }
  if (!bones || typeof bones !== 'object' || !Object.keys(bones as object).length) throw new Error('Animation has no bones.');
  const isTuple = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'string');
  if (!Object.values(bones as Record<string, unknown>).every(isTuple)) throw new Error('Animation data is not valid.');
  if (clip.h !== null && clip.h !== undefined && !isTuple(clip.h)) throw new Error('Animation data is not valid.');
  const name = String(input.name || clip.name || 'Animation').trim().slice(0, 40) || 'Animation';
  const modelId = String(input.modelId || '').slice(0, 60);
  const clean = {
    d,
    n: Math.floor(n),
    hy: Number(clip.hy) || 1,
    b: bones,
    h: clip.h || null,
    name,
    seated: clip.seated === true,
    moveH: Math.max(0, Math.min(10, Number(clip.moveH) || 0)),
  };
  const data = JSON.stringify(clean);
  const id = slugify(`${modelId}-${name}`) || crypto.randomBytes(4).toString('hex');
  const now = nowIso();
  const existing = db.prepare('SELECT created_at, sort_order FROM buddy_shared_clips WHERE id = ?').get(id) as
    | { created_at: string; sort_order: number }
    | undefined;
  const maxSort = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM buddy_shared_clips').get() as { m: number };
  db.prepare(
    `INSERT INTO buddy_shared_clips (id, name, source_model_id, data, size_bytes, enabled, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, data = excluded.data, size_bytes = excluded.size_bytes,
       enabled = 1, updated_at = excluded.updated_at`
  ).run(id, name, modelId, data, data.length, existing ? existing.sort_order : Number(maxSort.m || 0) + 1, existing?.created_at || now, now);
  sharedPackCache = null;
  pgUpsertSharedClip(id);
  return adminDone();
}

export async function adminUpdateSharedClip(id: string, input: { name?: unknown; enabled?: unknown }) {
  await ensureBuddyHydrated();
  const row = db.prepare('SELECT * FROM buddy_shared_clips WHERE id = ?').get(id) as BuddySharedClipRow | undefined;
  if (!row) throw new Error('Animation not found.');
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 40) : row.name;
  const enabled = typeof input.enabled === 'boolean' ? (input.enabled ? 1 : 0) : Number(row.enabled);
  let data = row.data;
  if (name !== row.name) {
    try {
      data = JSON.stringify({ ...(JSON.parse(row.data) as object), name });
    } catch {
      // keep data
    }
  }
  db.prepare('UPDATE buddy_shared_clips SET name = ?, enabled = ?, data = ?, updated_at = ? WHERE id = ?').run(
    name,
    enabled,
    data,
    nowIso(),
    id
  );
  sharedPackCache = null;
  pgUpsertSharedClip(id);
  return adminDone();
}

export async function adminDeleteSharedClip(id: string) {
  await ensureBuddyHydrated();
  db.prepare('DELETE FROM buddy_shared_clips WHERE id = ?').run(id);
  sharedPackCache = null;
  cloudBg(() => pgDb!.execute(sql`DELETE FROM buddy_shared_clips WHERE id = ${id}`));
  return adminDone();
}

/** GET /buddy/shared-clips.json?v=<version> — every enabled shared animation in one gzip pack. */
export async function serveSharedBuddyClips(req: Request, res: Response): Promise<void> {
  await ensureBuddyHydrated();
  const version = sharedClipsVersion();
  if (!sharedPackCache || sharedPackCache.version !== version) {
    const rows = db
      .prepare('SELECT id, data FROM buddy_shared_clips WHERE enabled = 1 ORDER BY sort_order ASC, created_at ASC')
      .all() as Array<{ id: string; data: string }>;
    const clips: Record<string, unknown> = {};
    rows.forEach((r) => {
      try {
        clips[r.id] = JSON.parse(r.data);
      } catch {
        // skip broken rows
      }
    });
    const json = Buffer.from(JSON.stringify({ v: 1, fps: 20, clips }));
    sharedPackCache = { version, json, gz: zlib.gzipSync(json, { level: 9 }) };
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader(
    'Cache-Control',
    req.query.v && String(req.query.v) === version ? 'public, max-age=31536000, immutable' : 'no-cache'
  );
  res.setHeader('Vary', 'Accept-Encoding');
  if (/\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
    res.setHeader('Content-Encoding', 'gzip');
    res.end(sharedPackCache.gz);
  } else {
    res.end(sharedPackCache.json);
  }
}

// ---------------------------------------------------------------------------
// GET /buddy/models/:file  (e.g. /buddy/models/rem.glb?v=abc123)
// ---------------------------------------------------------------------------
const inflight = new Map<string, Promise<string>>();

async function resolveModelFile(r: BuddyModelRow): Promise<string> {
  const target = cachePath(r.id, r.version);
  if (fs.existsSync(target)) return target;
  if (r.source === 'url' && r.source_url) {
    return writeCache(r.id, r.version, await downloadGlb(r.source_url));
  }
  const local = db.prepare('SELECT version, data FROM buddy_model_assets WHERE id = ?').get(r.id) as
    | { version: string; data: Uint8Array }
    | undefined;
  if (local?.data) return writeCache(r.id, r.version, Buffer.from(local.data));
  if (pgDb) {
    const rows = await pgSelect(
      `SELECT data_b64 FROM buddy_model_assets WHERE id = '${r.id.replace(/'/g, "''")}'`
    );
    const b64 = rows[0]?.data_b64;
    if (typeof b64 === 'string' && b64.length > 0) {
      const buf = Buffer.from(b64, 'base64');
      if (isGlb(buf)) return writeCache(r.id, r.version, buf);
    }
  }
  throw new Error('model file missing');
}

export async function serveAdminBuddyModel(req: Request, res: Response): Promise<void> {
  const file = path.basename(String(req.params.file || ''));
  const id = file.replace(/\.glb$/i, '');
  await ensureBuddyHydrated();
  let r = db.prepare('SELECT * FROM buddy_models WHERE id = ?').get(id) as BuddyModelRow | undefined;
  if (!r && file.toLowerCase().endsWith('.glb') && pgDb) {
    try {
      const res = await pgDb.execute(sql`SELECT * FROM buddy_models WHERE id = ${id} LIMIT 1`);
      const rows = ((res as unknown as { rows?: PgRows }).rows || []) as PgRows;
      const pr = rows[0];
      if (pr) {
        db.prepare(
          `INSERT OR REPLACE INTO buddy_models (id, name, description, source, source_url, size_bytes, version, status, is_free, sort_order, scale, hidden_clips, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          String(pr.id), String(pr.name), String(pr.description || ''), String(pr.source || 'upload'),
          pr.source_url ? String(pr.source_url) : null, Number(pr.size_bytes || 0), String(pr.version),
          String(pr.status || 'live'), Number(pr.is_free || 0), Number(pr.sort_order || 0),
          clampScale(pr.scale), JSON.stringify(parseNameList(pr.hidden_clips)), String(pr.created_at), String(pr.updated_at)
        );
        r = db.prepare('SELECT * FROM buddy_models WHERE id = ?').get(id) as BuddyModelRow | undefined;
      }
    } catch (err) {
      console.warn(`[buddy-models] direct Cloud SQL lookup failed for ${id}:`, err instanceof Error ? err.message : err);
    }
  }
  if (!file.toLowerCase().endsWith('.glb') || !r) {
    res.status(404).type('text/plain').send('Not Found');
    return;
  }
  try {
    const key = `${r.id}@${r.version}`;
    let job = inflight.get(key);
    if (!job) {
      job = resolveModelFile(r).finally(() => inflight.delete(key));
      inflight.set(key, job);
    }
    const filePath = await job;
    res.setHeader('Content-Type', 'model/gltf-binary');
    // URL carries ?v=<content hash>, so a long immutable cache is safe.
    res.setHeader('Cache-Control', req.query.v ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
    res.sendFile(filePath);
  } catch (err) {
    console.warn(`[buddy-models] ${file}:`, err instanceof Error ? err.message : err);
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).type('text/plain').send('Model temporarily unavailable');
  }
}

// ---------------------------------------------------------------------------
// Voice lines (admin: Buddy Models → Animations → 🎤 Voice)
//  - key = an animation key of the model (e.g. "own:Confession", "x:<sharedId>", a base id):
//    the voice plays when that animation is picked by the user;
//  - key = "tap": one of these plays (randomly) when the user taps the buddy.
// Stored in SQLite + Cloud SQL (base64), served from /buddy/voices/<id>.<ext>.
// ---------------------------------------------------------------------------
export const VOICE_TAP_KEY = 'tap';
const MAX_VOICE_BYTES = 3 * 1024 * 1024;
const MAX_VOICES_PER_MODEL = 60;

interface BuddyVoiceRow {
  id: string;
  model_id: string;
  clip_key: string;
  name: string;
  mime: string;
  size_bytes: number;
  created_at: string;
}

const VOICE_EXT: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/webm': 'webm',
  'audio/aac': 'aac',
};

/** Detects the audio format from the file bytes (the browser-sent type is not trusted). */
function sniffAudioMime(buf: Buffer): string | null {
  if (buf.length < 16) return null;
  const a = buf.subarray(0, 4).toString('latin1');
  if (a === 'ID3') return 'audio/mpeg';
  if (buf.subarray(0, 3).toString('latin1') === 'ID3') return 'audio/mpeg';
  if (a === 'OggS') return 'audio/ogg';
  if (a === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WAVE') return 'audio/wav';
  if (buf.subarray(4, 8).toString('latin1') === 'ftyp') return 'audio/mp4';
  if (buf.readUInt32BE(0) === 0x1a45dfa3) return 'audio/webm';
  if (buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0) return 'audio/aac'; // ADTS
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'audio/mpeg'; // MPEG frame sync
  return null;
}

function voiceUrl(r: Pick<BuddyVoiceRow, 'id' | 'mime'>): string {
  return `/buddy/voices/${encodeURIComponent(r.id)}.${VOICE_EXT[r.mime] || 'mp3'}`;
}

function listVoiceRows(): BuddyVoiceRow[] {
  return db
    .prepare('SELECT id, model_id, clip_key, name, mime, size_bytes, created_at FROM buddy_voices ORDER BY created_at ASC')
    .all() as unknown as BuddyVoiceRow[];
}

function voicesFor(modelId: string): PublicBuddyVoice[] {
  return (
    db
      .prepare('SELECT id, clip_key, mime FROM buddy_voices WHERE model_id = ? ORDER BY created_at ASC')
      .all(modelId) as Array<{ id: string; clip_key: string; mime: string }>
  ).map((r) => ({ id: r.id, key: r.clip_key, url: voiceUrl(r) }));
}

function cleanVoiceKey(raw: unknown): string {
  const key = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 120);
  if (!key) throw new Error('Pick the animation this voice belongs to.');
  return key;
}

export async function adminAddBuddyVoice(input: { modelId: string; key: unknown; name?: unknown; buffer?: Buffer }) {
  await ensureBuddyHydrated();
  const modelId = String(input.modelId || '');
  if (modelId !== BUILTIN_MODEL_ID && !db.prepare('SELECT 1 AS x FROM buddy_models WHERE id = ?').get(modelId)) {
    throw new Error('Model not found.');
  }
  const key = cleanVoiceKey(input.key);
  const buf = input.buffer;
  if (!buf || !buf.length) throw new Error('Choose an audio file (mp3, m4a, ogg, wav).');
  if (buf.length > MAX_VOICE_BYTES) throw new Error('Voice file is too big (max 3 MB). Cut it shorter.');
  const mime = sniffAudioMime(buf);
  if (!mime) throw new Error('This file is not a supported audio file (use mp3, m4a, ogg or wav).');
  const count = db.prepare('SELECT COUNT(*) AS n FROM buddy_voices WHERE model_id = ?').get(modelId) as { n: number };
  if (Number(count.n) >= MAX_VOICES_PER_MODEL) throw new Error(`A model can have at most ${MAX_VOICES_PER_MODEL} voice lines.`);
  const id = `v${crypto.randomBytes(6).toString('hex')}`;
  const name = String(input.name ?? '').trim().slice(0, 60) || 'Voice';
  const now = nowIso();
  db.prepare(
    `INSERT INTO buddy_voices (id, model_id, clip_key, name, mime, data, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, modelId, key, name, mime, buf, buf.length, now);
  const b64 = buf.toString('base64');
  cloudBg(() =>
    pgDb!.execute(sql`INSERT INTO buddy_voices (id, model_id, clip_key, name, mime, data_b64, size_bytes, created_at)
      VALUES (${id}, ${modelId}, ${key}, ${name}, ${mime}, ${b64}, ${buf.length}, ${now})
      ON CONFLICT (id) DO NOTHING`)
  );
  return adminDone();
}

export async function adminDeleteBuddyVoice(id: string) {
  await ensureBuddyHydrated();
  db.prepare('DELETE FROM buddy_voices WHERE id = ?').run(id);
  cloudBg(() => pgDb!.execute(sql`DELETE FROM buddy_voices WHERE id = ${id}`));
  return adminDone();
}

/** GET /buddy/voices/:file  (e.g. /buddy/voices/v1a2b3c4d5e6.mp3) — ids never change, cached forever. */
export async function serveBuddyVoice(req: Request, res: Response): Promise<void> {
  const file = path.basename(String(req.params.file || ''));
  const id = file.replace(/\.[a-z0-9]+$/i, '');
  if (!/^v[a-f0-9]{12}$/.test(id)) {
    res.status(404).type('text/plain').send('Not Found');
    return;
  }
  await ensureBuddyHydrated();
  try {
    let row = db.prepare('SELECT mime, data FROM buddy_voices WHERE id = ?').get(id) as
      | { mime: string; data: Uint8Array }
      | undefined;
    if (!row && pgDb) {
      const rows = await pgSelect(`SELECT mime, data_b64 FROM buddy_voices WHERE id = '${id}'`);
      if (rows[0]) row = { mime: String(rows[0].mime), data: Buffer.from(String(rows[0].data_b64 || ''), 'base64') };
    }
    if (!row || !row.data?.length) {
      res.status(404).type('text/plain').send('Not Found');
      return;
    }
    // Written to the disk cache so sendFile can answer Range requests (iOS Safari needs them for audio).
    const dir = path.join(CACHE_DIR, 'voices');
    const target = path.join(dir, `${id}.${VOICE_EXT[row.mime] || 'mp3'}`);
    if (!fs.existsSync(target)) {
      await fs.promises.mkdir(dir, { recursive: true });
      const tmp = `${target}.${process.pid}.${Date.now()}.part`;
      await fs.promises.writeFile(tmp, Buffer.from(row.data));
      await fs.promises.rename(tmp, target);
    }
    res.setHeader('Content-Type', row.mime);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(target);
  } catch (err) {
    console.warn(`[buddy-voices] ${file}:`, err instanceof Error ? err.message : err);
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).type('text/plain').send('Voice temporarily unavailable');
  }
}

// ---------------------------------------------------------------------------
// Built-in voice packs: the server adds a character's voice lines to her model by itself
// (once per model), so the admin does not have to upload them by hand.
//  - Rem (chibi_rem.glb): her confession on the "Confession" animation + tap lines.
//  - Honami Ichinose: tap lines.   - Nezuko (the built-in default buddy): tap lines.
// The pack is one JSON file ({ lines: [{ key, name, b64 }] }), checked against its SHA-256.
// Seeded lines are normal voice lines: the admin can preview / delete them; a deleted line is
// never added again (a marker per model is kept in platform_settings).
// ---------------------------------------------------------------------------
interface VoicePack {
  id: string;
  label: string;
  url: string;
  sha256: string;
  /** Model name that means this character. */
  nameRe: RegExp;
  /** Mesh / material names inside the GLB that mean this character (when it has another name). */
  glbRe?: RegExp;
  /** Bone / node names inside the GLB that mean this character (for models whose meshes have no names). */
  glbNodeRe?: RegExp;
  /** Also give the pack to the built-in default model (Nezuko). */
  builtin?: boolean;
  /** Line indexes from older uploads of this pack that are wrong and should be removed. */
  retired?: number[];
  /** Older pack id replaced by this pack (removes its lines before adding the new ones). */
  replaces?: { id: string; lines: number };
}

const VOICE_PACKS: VoicePack[] = [
  {
    id: 'rem-v2',
    label: 'Rem (12 lines)',
    url: 'https://www.dropbox.com/scl/fi/45u6lgk9koon0puf7kx72/rem-voices-v1.json?rlkey=xdvnkjxunvcng0ny344wsdr4z&dl=1',
    sha256: '84a8abfe0530fd096cfc6523fcc6506d0ab837c6cfa1e940b08753569368660b',
    // Matches "Rem", "Chibi Rem", "Rem (Re:Zero)", "Remu", "レム", ...
    nameRe: /(^|[^a-z]|chibi|mini|maid)rem(u)?([^a-z]|$)|レム/i,
    glbRe: /^(m_)?rem([._\s-]|$)/i,
    replaces: { id: 'rem-v1', lines: 12 },
  },
  {
    // Built-in default model is Nezuko, so she gets her voice without any upload.
    id: 'nezuko-v1',
    label: 'Nezuko (4 lines)',
    url: 'https://www.dropbox.com/scl/fi/sldaqp1rdr1qqkj0zj41l/nezuko-voices-v1.json?rlkey=o3bsbqu3wvuaxxeh2kaa3rtw4&dl=1',
    sha256: '052736a97ca3581aaada231e29964f7f8fc48aff53c4c334721ed394208d825c',
    nameRe: /nezuko|neziko|ねず子|禰豆子/i,
    glbRe: /^neziko_/i,
    builtin: true,
    // Index 1 was an Inosuke ("Gempachiro...") clip that slipped into the pack.
    retired: [1],
  },
  {
    // Honami's GLB uses generic VRoid part names, so only the model name can tell.
    id: 'honami-v1',
    label: 'Honami Ichinose (14 lines)',
    url: 'https://www.dropbox.com/scl/fi/7c7xlbcrjhi2cmg7y8609/honami-voices-v1.json?rlkey=5dpo69cojxjxb66jq5spi0tzq&dl=1',
    sha256: '0ca9a55bebadfd96fd29045824ddca4495bfe8167ab5df194597478a373337f5',
    nameRe: /honami|ichinose|一之瀬|帆波/i,
  },
  {
    // "Mio - Anime Girl Character" (cat girl) by ridho.mnf, uploaded here as "Mili".
    // Japanese lines: Koukaon Lab (soundeffect-lab.info) "genki na onna no ko" set,
    // free incl. commercial use, no credit required (https://soundeffect-lab.info/agreement/).
    // Line 21 ("own:Action") is timed to the model's own 13 s "Action" animation.
    id: 'mili-v1',
    label: 'Mili / Mio (22 lines)',
    url: 'https://www.dropbox.com/scl/fi/n0em5495nuqb8zdxcu0it/mili-voices-v1.json?rlkey=w3f2svav7kog1czr6rl4msvps&dl=1',
    sha256: 'f15406326b5c53c3cdddcba7cfb5a2532292d1843c0f0d11207af539c3590482',
    nameRe: /(^|[^a-z])mi(li|o)([^a-z]|$)|(^|[^ァ-ヶー])(ミリ|ミオ)([^ァ-ヶー]|$)/i,
    // Its meshes and materials have no names, but the armature node is "Mio_231".
    glbNodeRe: /^mio([_\s-]|$)/i,
  },
  {
    // School girl "Q" model with 24 multi-animations + tap line (Japanese anime girl voice pack).
    id: 'new-model-ss-v1',
    label: 'NEW MODEL SS (25 lines)',
    url: 'https://www.dropbox.com/scl/fi/dmjqyym54q10w67by0ald/new-model-ss-voices-v1.json?rlkey=dkzq5v6lm0x6cr0fuqfb26spi&dl=1',
    sha256: 'b5056e7c579d698d79e1f0a28219a32303f5f1f52521d65e38add264a297d88f',
    nameRe: /new[\s_-]*model[\s_-]*ss/i,
  },
];

export function listBuiltinVoicePacks(): Array<{ id: string; label: string }> {
  return VOICE_PACKS.map((p) => ({ id: p.id, label: p.label }));
}

let voiceSeedAt = 0;
let voiceSeeding: Promise<void> | null = null;
let voiceSeedAgain = false;
const packBytes = new Map<string, Buffer>();
const glbNameCache = new Map<string, string[]>();
const glbNodeCache = new Map<string, string[]>();

function kickDefaultVoiceSeed(force = false): void {
  if (voiceSeeding) {
    if (force) voiceSeedAgain = true;
    return;
  }
  if (!force && Date.now() - voiceSeedAt < 60_000) return;
  voiceSeedAt = Date.now();
  voiceSeedAgain = false;
  voiceSeeding = seedDefaultVoices()
    .catch((err) => console.warn('[buddy-voices] voice pack:', err instanceof Error ? err.message : err))
    .finally(() => {
      voiceSeeding = null;
      if (voiceSeedAgain) kickDefaultVoiceSeed(true);
    });
}

/** Mesh + material names of a model's GLB (read from the JSON chunk only). */
async function glbPartNames(r: BuddyModelRow, nodes = false): Promise<string[]> {
  const ck = `${r.id}@${r.version}`;
  const hit = (nodes ? glbNodeCache : glbNameCache).get(ck);
  if (hit) return hit;
  try {
    const file = await resolveModelFile(r);
    const fh = await fs.promises.open(file, 'r');
    let names: string[] = [];
    let nodeNames: string[] = [];
    try {
      const head = Buffer.alloc(20);
      await fh.read(head, 0, 20, 0);
      const len = head.readUInt32LE(12);
      if (head.readUInt32LE(0) === 0x46546c67 && head.readUInt32LE(16) === 0x4e4f534a && len < 32 * 1024 * 1024) {
        const json = Buffer.alloc(len);
        await fh.read(json, 0, len, 20);
        const j = JSON.parse(json.toString('utf8')) as {
          meshes?: Array<{ name?: string }>;
          materials?: Array<{ name?: string }>;
          nodes?: Array<{ name?: string }>;
        };
        names = [...(j.meshes || []), ...(j.materials || [])].map((m) => String(m.name || '')).filter(Boolean);
        nodeNames = (j.nodes || []).map((m) => String(m.name || '')).filter(Boolean);
      }
    } finally {
      await fh.close();
    }
    glbNameCache.set(ck, names);
    glbNodeCache.set(ck, nodeNames);
    return nodes ? nodeNames : names;
  } catch (err) {
    console.warn(`[buddy-voices] glb scan ${r.id}:`, err instanceof Error ? err.message : err);
    return [];
  }
}

async function loadVoicePack(pack: VoicePack): Promise<Array<{ key: string; name: string; buf: Buffer }>> {
  let raw = packBytes.get(pack.id);
  if (!raw) {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(pack.url, { redirect: 'follow', signal: AbortSignal.timeout(45_000) });
        if (!res.ok) throw new Error(`pack ${pack.id}: HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        const sum = crypto.createHash('sha256').update(buf).digest('hex');
        if (sum !== pack.sha256) throw new Error(`pack ${pack.id}: checksum mismatch`);
        raw = buf;
        packBytes.set(pack.id, raw);
        break;
      } catch (err) {
        lastErr = err;
        if (attempt < 2) await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      }
    }
    if (!raw) throw lastErr instanceof Error ? lastErr : new Error(`pack ${pack.id}: download failed`);
  }
  const data = JSON.parse(raw.toString('utf8')) as { lines?: Array<{ key?: string; name?: string; b64?: string }> };
  // Keep line indexes steady so `retired: [i]` always points at the same line.
  return (data.lines || []).map((l) => {
    const key = String(l.key || '');
    const buf = Buffer.from(String(l.b64 || ''), 'base64');
    if (!key || !buf.length || buf.length > MAX_VOICE_BYTES || !sniffAudioMime(buf)) {
      return { key: '', name: '', buf: Buffer.alloc(0) };
    }
    return { key, name: String(l.name || 'Voice').slice(0, 60), buf };
  });
}

function packLineId(packId: string, modelId: string, i: number): string {
  return `v${crypto.createHash('sha256').update(`${packId}:${modelId}:${i}`).digest('hex').slice(0, 12)}`;
}

async function seedMarkerSet(key: string): Promise<boolean> {
  if (db.prepare('SELECT 1 AS x FROM platform_settings WHERE key = ?').get(key)) return true;
  if (pgDb) {
    const rows = await pgSelect(`SELECT 1 AS x FROM platform_settings WHERE key = '${key.replace(/'/g, "''")}'`);
    return rows.length > 0;
  }
  return false;
}

async function writeSeedMarker(key: string): Promise<void> {
  const now = nowIso();
  db.prepare(
    'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  ).run(key, 'done', now);
  if (pgDb) {
    await pgDb.execute(sql`INSERT INTO platform_settings (key, value, updated_at) VALUES (${key}, 'done', ${now})
      ON CONFLICT (key) DO NOTHING`);
  }
}

async function deleteVoiceIds(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const del = db.prepare('DELETE FROM buddy_voices WHERE id = ?');
  for (const id of ids) {
    del.run(id);
    if (pgDb) await pgDb.execute(sql`DELETE FROM buddy_voices WHERE id = ${id}`);
  }
}

async function cleanPackLines(pack: VoicePack, modelId: string, includeReplaced: boolean): Promise<void> {
  const ids: string[] = [];
  for (const i of pack.retired || []) ids.push(packLineId(pack.id, modelId, i));
  if (includeReplaced && pack.replaces) {
    for (let i = 0; i < pack.replaces.lines; i++) ids.push(packLineId(pack.replaces.id, modelId, i));
  }
  await deleteVoiceIds(ids);
}

async function addPackToModel(pack: VoicePack, modelId: string): Promise<number> {
  const lines = await loadVoicePack(pack);
  await cleanPackLines(pack, modelId, true);
  const retired = new Set(pack.retired || []);
  const have = (db.prepare('SELECT COUNT(*) AS n FROM buddy_voices WHERE model_id = ?').get(modelId) as { n: number }).n;
  let room = MAX_VOICES_PER_MODEL - Number(have);
  let added = 0;
  const ins = db.prepare(
    `INSERT OR IGNORE INTO buddy_voices (id, model_id, clip_key, name, mime, data, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (let i = 0; i < lines.length && room > 0; i++) {
    const l = lines[i];
    if (retired.has(i) || !l.key) continue;
    // Same id on every server instance → a line is never added twice.
    const id = packLineId(pack.id, modelId, i);
    const mime = sniffAudioMime(l.buf) || 'audio/mpeg';
    const at = new Date(Date.now() + i).toISOString();
    ins.run(id, modelId, l.key, l.name, mime, l.buf, l.buf.length, at);
    if (pgDb) {
      await pgDb.execute(sql`INSERT INTO buddy_voices (id, model_id, clip_key, name, mime, data_b64, size_bytes, created_at)
        VALUES (${id}, ${modelId}, ${l.key}, ${l.name}, ${mime}, ${l.buf.toString('base64')}, ${l.buf.length}, ${at})
        ON CONFLICT (id) DO NOTHING`);
    }
    room--;
    added++;
  }
  return added;
}

async function seedDefaultVoices(): Promise<void> {
  const models = listModelRows();
  for (const pack of VOICE_PACKS) {
    try {
      const targets: Array<BuddyModelRow | null> = [...(pack.builtin ? [null] : []), ...models];
      for (const r0 of targets) {
        const r = r0 || ({ id: BUILTIN_MODEL_ID, name: BUILTIN_MODEL.name } as BuddyModelRow);
        const marker = `buddy_voice_pack:${pack.id}:${r.id}`;
        if (await seedMarkerSet(marker)) {
          if (pack.retired?.length) await cleanPackLines(pack, r.id, false);
          continue;
        }
        const hit =
          !r0 ||
          pack.nameRe.test(r.name) ||
          (!!pack.glbRe && (await glbPartNames(r)).some((n) => pack.glbRe!.test(n))) ||
          (!!pack.glbNodeRe && (await glbPartNames(r, true)).some((n) => pack.glbNodeRe!.test(n)));
        if (!hit) continue;
        const added = await addPackToModel(pack, r.id);
        await writeSeedMarker(marker);
        console.log(`[buddy-voices] added ${added} voice lines (${pack.id}) to model ${r.id}`);
      }
    } catch (err) {
      // One failed download never blocks the other packs, and allows an early retry.
      voiceSeedAt = Date.now() - 50_000;
      console.warn(`[buddy-voices] pack ${pack.id}:`, err instanceof Error ? err.message : err);
    }
  }
}

/** Admin explicitly adds one of the built-in character voice packs to any model. */
export async function adminAddBuiltinVoicePack(modelId: string, packId: string) {
  await ensureBuddyHydrated();
  const hasModel =
    modelId === BUILTIN_MODEL_ID ||
    Boolean(db.prepare('SELECT 1 AS x FROM buddy_models WHERE id = ?').get(modelId));
  if (!hasModel) throw new Error('Model not found.');
  const pack = VOICE_PACKS.find((p) => p.id === packId);
  if (!pack) throw new Error('Voice pack not found.');
  const added = await addPackToModel(pack, modelId);
  await writeSeedMarker(`buddy_voice_pack:${pack.id}:${modelId}`);
  console.log(`[buddy-voices] admin added ${added} voice lines (${pack.id}) to model ${modelId}`);
  return adminDone();
}

async function clearSeedMarkers(modelId: string): Promise<void> {
  const pat = `buddy_voice_pack:%:${modelId}`;
  db.prepare('DELETE FROM platform_settings WHERE key LIKE ?').run(pat);
  if (pgDb) await pgDb.execute(sql`DELETE FROM platform_settings WHERE key LIKE ${pat}`);
}
