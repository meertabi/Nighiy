/**
 * Free daily translation key ("Ask Miko for Free Key") — admin switch.
 *
 * The admin can turn the free daily promotion OFF (e.g. when the free engine has no tokens) and
 * ON again, and choose WHICH engine is given away for free (Nova today, Poop earlier, any other
 * built-in or custom engine in the future) plus the free minutes for Basic / Premium users.
 *
 * Stored in platform_settings (`translate_free_daily_promo`) and in Cloud SQL, so it survives
 * republishing. Every server instance re-reads it from Cloud SQL at most every 15 seconds, so a
 * change made in the admin panel reaches all users within seconds.
 */
import { sql } from 'drizzle-orm';
import { db } from './db.ts';
import { pgDb } from '../src/db/index.ts';

const SETTING_KEY = 'translate_free_daily_promo';

export interface FreeDailyPromo {
  enabled: boolean;
  tier: string; // engine given away for free: 'nova' | 'poop' | other built-in | 'custom_<id>'
  basicMinutes: number;
  premiumMinutes: number;
  updatedAt: string | null;
  updatedBy: string | null;
}

/** Behaviour before this switch existed: Nova, 1 h Basic / 2 h Premium, ON. */
export const DEFAULT_FREE_DAILY_PROMO: FreeDailyPromo = {
  enabled: true,
  tier: 'nova',
  basicMinutes: 60,
  premiumMinutes: 120,
  updatedAt: null,
  updatedBy: null,
};

function clampMinutes(v: unknown, fallback: number): number {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(24 * 60, Math.max(5, n));
}

function normalize(raw: Partial<FreeDailyPromo> | null | undefined): FreeDailyPromo {
  const r = raw || {};
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : DEFAULT_FREE_DAILY_PROMO.enabled,
    tier: typeof r.tier === 'string' && r.tier.trim() ? r.tier.trim() : DEFAULT_FREE_DAILY_PROMO.tier,
    basicMinutes: clampMinutes(r.basicMinutes, DEFAULT_FREE_DAILY_PROMO.basicMinutes),
    premiumMinutes: clampMinutes(r.premiumMinutes, DEFAULT_FREE_DAILY_PROMO.premiumMinutes),
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : null,
    updatedBy: typeof r.updatedBy === 'string' ? r.updatedBy : null,
  };
}

/** Current setting from this server's local copy (fast, synchronous). */
export function getFreeDailyPromo(): FreeDailyPromo {
  try {
    const row = db.prepare('SELECT value FROM platform_settings WHERE key = ?').get(SETTING_KEY) as
      | { value?: string }
      | undefined;
    if (!row?.value) return { ...DEFAULT_FREE_DAILY_PROMO };
    return normalize(JSON.parse(row.value) as Partial<FreeDailyPromo>);
  } catch {
    return { ...DEFAULT_FREE_DAILY_PROMO };
  }
}

let lastPullAt = 0;
let pulling: Promise<void> | null = null;

/** Re-reads the setting from Cloud SQL (at most every 15 s) so all server instances agree. */
export async function refreshFreeDailyPromo(force = false): Promise<FreeDailyPromo> {
  if (pgDb && (force || Date.now() - lastPullAt > 15_000)) {
    if (!pulling) {
      lastPullAt = Date.now();
      pulling = (async () => {
        try {
          const res = await pgDb!.execute(
            sql`SELECT value, updated_at FROM platform_settings WHERE key = ${SETTING_KEY}`
          );
          const rows = ((res as unknown as { rows?: Array<{ value: string; updated_at: string }> }).rows ||
            []) as Array<{ value: string; updated_at: string }>;
          const remote = rows[0];
          if (remote?.value) {
            const local = db.prepare('SELECT updated_at FROM platform_settings WHERE key = ?').get(SETTING_KEY) as
              | { updated_at?: string }
              | undefined;
            if (!local?.updated_at || String(remote.updated_at) >= local.updated_at) {
              db.prepare('INSERT OR REPLACE INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?)').run(
                SETTING_KEY,
                remote.value,
                String(remote.updated_at)
              );
            }
          }
        } catch (err) {
          console.warn('[free-daily-promo] Cloud SQL read failed:', err instanceof Error ? err.message : err);
        } finally {
          pulling = null;
        }
      })();
    }
    await pulling;
  }
  return getFreeDailyPromo();
}

/** Saves the admin's choice locally and waits for the Cloud SQL copy. */
export async function saveFreeDailyPromo(
  patch: Partial<Pick<FreeDailyPromo, 'enabled' | 'tier' | 'basicMinutes' | 'premiumMinutes'>>,
  adminId: string | null
): Promise<FreeDailyPromo> {
  const next = normalize({ ...getFreeDailyPromo(), ...patch });
  next.updatedAt = new Date().toISOString();
  next.updatedBy = adminId;
  const value = JSON.stringify(next);
  db.prepare('INSERT OR REPLACE INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?)').run(
    SETTING_KEY,
    value,
    next.updatedAt
  );
  if (pgDb) {
    await pgDb.execute(sql`INSERT INTO platform_settings (key, value, updated_at) VALUES (${SETTING_KEY}, ${value}, ${next.updatedAt})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`);
  }
  lastPullAt = Date.now();
  return next;
}

/** Code prefix for the free key of an engine, e.g. NOVA-XXXX-XXXX, POOP-…, FREE-…. */
export function freeCodePrefix(tier: string): string {
  if (tier === 'nova') return 'NOVA';
  if (tier === 'poop') return 'POOP';
  return 'FREE';
}
