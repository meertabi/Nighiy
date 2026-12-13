# Round 10 — Admin ON/OFF switch for the free daily translation key ("Ask Miko for Free Key")

Applies on top of the current `main` (commit `0b7c215` "feat(translate): add support for user-provided API keys…").
Apply the edits EXACTLY as written. Do not rewrite, reorder or "simplify" them. Do NOT commit `.data/`.
**No change to `src/db/schema.ts` is needed** — the setting is one row in the existing `platform_settings` table
(key `translate_free_daily_promo`), written to Cloud SQL, so it survives republish.

## What this adds
Today the free daily key is hard-wired to **Nova** (1 h Basic / 2 h Premium). When Nova has no tokens left, the admin
had no way to stop it. Now:

### Admin → AI Translate Codes → new card "Free Daily Key (Ask Miko)" (top of the tab)
- **Turn OFF / Turn ON** button.
  - **OFF** → the whole "Ask Miko for Free Key" row disappears from the Translate section of **every** user. The free-key
    POST returns 403, Miko does not issue keys any more (in chat she gently says free keys are paused right now and
    suggests an access code or the user's own API key), and a free key that was issued earlier but not activated yet cannot be
    activated while it is OFF. Keys that were already activated keep running.
  - **ON** → the row comes back for everyone.
- **Free engine** dropdown: any built-in engine (Nova, Poop, Pro, Lite Pro, Lite Max, Spitze, Bunny) **or any custom engine the
  admin adds in the future**. Users only ever see the public name (e.g. "Nova"). Codes look like `NOVA-XXXX-XXXX`,
  `POOP-XXXX-XXXX`, or `FREE-XXXX-XXXX` for other engines.
- **Basic / Premium minutes** (default 60 / 120), plus a **"Save engine & minutes"** button.
- The engine that is currently free is tagged "· Free Daily" in the access-code tier list. The old hard-coded
  "Free OFF" / "Free Daily Active" labels were removed.
- Routes: `GET /api/khuljasimsim/translate/free-daily`, `PUT /api/khuljasimsim/translate/free-daily`
  (body: any of `enabled`, `tier`, `basicMinutes`, `premiumMinutes`).
- The admin `/codes` engineStatus now reports the real `freeDailyTier` / `freeDailyEnabled`.

### Users
- `GET /api/translate/daily-poop-key` returns `{ promoEnabled:false }` when OFF and the UI hides the row. The page re-checks
  every 60 s and on focus / tab switch, so an admin change reaches open pages without a reload.
- All "Nova" / "1 hour" / "2 hours" texts in the row, toasts and Miko's messages now use the chosen engine name and minutes.

### Multi-instance / republish
`server/freeDailyPromo.ts` keeps a local copy in SQLite and re-reads Cloud SQL at most every 15 s, so every Cloud Run
instance follows the admin switch. After a republish (empty `.data`) the value comes back from Cloud SQL.
Default when the row does not exist yet: ON · Nova · 60/120 min (= exactly the old behaviour).

## Tested locally (PostgreSQL 17 + production build)
- Default: ON/Nova. Admin OFF → user GET `promoEnabled:false`, POST 403, row hidden, Cloud SQL row written.
- Admin ON with Poop 30/90 → claim gave `POOP-…` 30 min. An unused key could not be activated while OFF and could be after ON.
- Republish simulation (local setting deleted + restart) → still OFF, restored from Cloud SQL.
- Playwright: OFF → the row is gone for the user; admin ON (Nova, 45 min) → the row is back, showing "Nova · Basic 45m daily free";
  OFF again → gone.
- Miko text when OFF: "Free daily translation keys are paused right now…".
- `tsc --noEmit` and `vite build` pass.

---

## New files (create exactly with this content)


### New file: `server/freeDailyPromo.ts`

```ts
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
```


### New file: `src/components/AdminFreeDailyKeyCard.tsx`

```tsx
import React, { useCallback, useEffect, useState } from 'react';
import { Gift, Loader2, Power, RefreshCw } from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';

/**
 * Admin switch for the free daily translation key ("Ask Miko for Free Key").
 * OFF  -> the row disappears from every user's Translate section and Miko stops giving free keys.
 * ON   -> the row comes back, with the engine chosen here (Nova today, any new API tomorrow).
 */
interface FreeDailyPromo {
  enabled: boolean;
  tier: string;
  basicMinutes: number;
  premiumMinutes: number;
  updatedAt: string | null;
  updatedBy: string | null;
}

interface FreeDailyEngine {
  id: string;
  label: string;
  publicLabel: string;
  status?: string;
}

interface FreeDailyResponse {
  promo: FreeDailyPromo;
  publicLabel: string;
  engines: FreeDailyEngine[];
}

export function AdminFreeDailyKeyCard({ onChanged }: { onChanged?: () => void }) {
  const { showToast } = useToast();
  const [data, setData] = useState<FreeDailyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [tier, setTier] = useState('nova');
  const [basicMinutes, setBasicMinutes] = useState(60);
  const [premiumMinutes, setPremiumMinutes] = useState(120);

  const apply = (res: FreeDailyResponse) => {
    setData(res);
    setTier(res.promo.tier);
    setBasicMinutes(res.promo.basicMinutes);
    setPremiumMinutes(res.promo.premiumMinutes);
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      apply(await adminApiRequest<FreeDailyResponse>('/khuljasimsim/translate/free-daily'));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load the free daily key setting.', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (patch: Partial<FreeDailyPromo>, okMsg: string) => {
    setSaving(true);
    try {
      const res = await adminApiRequest<FreeDailyResponse>('/khuljasimsim/translate/free-daily', {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      apply(res);
      showToast(okMsg, 'success');
      onChanged?.();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save the free daily key setting.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const promo = data?.promo;
  const enabled = Boolean(promo?.enabled);
  const engines = data?.engines || [];
  const dirty =
    !!promo && (tier !== promo.tier || basicMinutes !== promo.basicMinutes || premiumMinutes !== promo.premiumMinutes);
  const selected = engines.find((e) => e.id === tier);

  return (
    <div
      data-testid="admin-free-daily-card"
      className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className={`p-2 rounded-xl ${enabled ? 'bg-cyan-500/15 text-cyan-600' : 'bg-slate-500/15 text-slate-500'}`}>
            <Gift className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-display font-bold text-slate-900 dark:text-white">
              Free Daily Key (Ask Miko)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {loading && !promo
                ? 'Loading…'
                : enabled
                  ? `ON — every user sees "Ask Miko for Free Key" and gets 1 free ${data?.publicLabel || ''} pass per 24h.`
                  : 'OFF — "Ask Miko for Free Key" is hidden for all users and Miko gives no free keys.'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void load()}
            className="w-9 h-9 rounded-xl border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-300"
            title="Refresh"
            aria-label="Refresh free daily key setting"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            data-testid="free-daily-toggle"
            disabled={saving || !promo}
            onClick={() =>
              void save(
                enabled ? { enabled: false } : { enabled: true, tier, basicMinutes, premiumMinutes },
                enabled
                  ? 'Free daily key turned OFF for all users.'
                  : `Free daily key turned ON (${selected?.publicLabel || tier}) for all users.`
              )
            }
            className={`px-4 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 min-h-[38px] disabled:opacity-50 ${
              enabled
                ? 'bg-rose-600 hover:bg-rose-700 text-white'
                : 'bg-[#00A884] hover:bg-[#019474] text-white'
            }`}
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Power className="w-3.5 h-3.5" />}
            {enabled ? 'Turn OFF' : 'Turn ON'}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <label className="space-y-1.5 sm:col-span-1">
          <span className="block text-xs font-semibold text-slate-600 dark:text-slate-300">Free engine</span>
          <select
            data-testid="free-daily-engine"
            value={tier}
            onChange={(e) => setTier(e.target.value)}
            className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-white"
          >
            {engines.map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
                {e.status && e.status !== 'live' ? ' — not live' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1.5">
          <span className="block text-xs font-semibold text-slate-600 dark:text-slate-300">Basic users (minutes)</span>
          <input
            type="number"
            min={5}
            max={1440}
            value={basicMinutes}
            onChange={(e) => setBasicMinutes(Math.max(0, Number(e.target.value) || 0))}
            className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-white"
          />
        </label>
        <label className="space-y-1.5">
          <span className="block text-xs font-semibold text-slate-600 dark:text-slate-300">Premium users (minutes)</span>
          <input
            type="number"
            min={5}
            max={1440}
            value={premiumMinutes}
            onChange={(e) => setPremiumMinutes(Math.max(0, Number(e.target.value) || 0))}
            className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-white"
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          Users see only the public name ({selected?.publicLabel || '—'}). Turning OFF does not touch keys already
          activated; unused free keys stop working until you turn it ON again.
          {promo?.updatedAt ? ` Last change: ${new Date(promo.updatedAt).toLocaleString()}.` : ''}
        </p>
        <button
          type="button"
          data-testid="free-daily-save"
          disabled={saving || !dirty}
          onClick={() =>
            void save({ tier, basicMinutes, premiumMinutes }, `Saved: free engine is now ${selected?.publicLabel || tier}.`)
          }
          className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
        >
          Save engine & minutes
        </button>
      </div>
    </div>
  );
}
```


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `server/translate.ts`

**Edit 1** — in `server/translate.ts` replace this block:

```ts
} from './customEngines.ts';
import { callCustomEngineOnce, CustomEngineFatalError } from './customEngineClient.ts';
import { createEnginesRouter, createCustomEnginesRouter } from './translateAdminRoutes.ts';
import {
  activateUserApiKey,
  adminDeleteUserApiKey,
```

with:

```ts
} from './customEngines.ts';
import { callCustomEngineOnce, CustomEngineFatalError } from './customEngineClient.ts';
import { createEnginesRouter, createCustomEnginesRouter } from './translateAdminRoutes.ts';
import {
  freeCodePrefix,
  getFreeDailyPromo,
  refreshFreeDailyPromo,
  saveFreeDailyPromo,
} from './freeDailyPromo.ts';
import {
  activateUserApiKey,
  adminDeleteUserApiKey,
```

**Edit 2** — in `server/translate.ts` replace this block:

```ts
  lite_max: 'Lite Max (DeepL API)',
  spitze: 'Spitze (Groq 2nd Key)',
  bunny: 'Bunny (A2Agent DeepSeek)',
  poop: 'Poop💩 (beta) (Kira · Free OFF)',
  nova: 'Nova (SubQ AI · Free Daily Active)',
};

export function getTierPublicLabel(t: string): string {
```

with:

```ts
  lite_max: 'Lite Max (DeepL API)',
  spitze: 'Spitze (Groq 2nd Key)',
  bunny: 'Bunny (A2Agent DeepSeek)',
  poop: 'Poop💩 (beta) (Kira)',
  nova: 'Nova (SubQ AI)',
};

export function getTierPublicLabel(t: string): string {
```

**Edit 3** — in `server/translate.ts` replace this block:

```ts
}

export function getTierAdminLabel(t: string): string {
  if (isBuiltInTier(t)) {
    return ADMIN_TIER_LABELS[t];
  }
```

with:

```ts
}

export function getTierAdminLabel(t: string): string {
  const promo = getFreeDailyPromo();
  const freeNote = promo.enabled && promo.tier === t ? ' · FREE DAILY' : '';
  return baseTierAdminLabel(t) + freeNote;
}

function baseTierAdminLabel(t: string): string {
  if (isBuiltInTier(t)) {
    return ADMIN_TIER_LABELS[t];
  }
```

**Edit 4** — in `server/translate.ts` replace this block:

```ts
      res.status(404).json({ error: 'Access code not found.' });
      return;
    }
    if (row.assigned_user_id) {
      if (!currentUserId || !timingSafeEqualStr(row.assigned_user_id, currentUserId)) {
        res.status(403).json({
```

with:

```ts
      res.status(404).json({ error: 'Access code not found.' });
      return;
    }
    if (row.assigned_user_id && !row.redeemed_at && !(await refreshFreeDailyPromo()).enabled) {
      res.status(403).json({ error: 'Free daily keys are paused right now. Please check again later.' });
      return;
    }
    if (row.assigned_user_id) {
      if (!currentUserId || !timingSafeEqualStr(row.assigned_user_id, currentUserId)) {
        res.status(403).json({
```

**Edit 5** — in `server/translate.ts` replace this block:

```ts
  // Daily free "Nova" key status & issuance via Miko (Poop free daily pass is OFF; 24h rolling cooldown)
  router.get('/daily-poop-key', async (req, res) => {
    try {
      const userId = await getAuthenticatedUserId(req);
      if (!userId) {
        res.status(401).json({ error: 'Sign in required to view your daily Nova key.' });
```

with:

```ts
  // Daily free "Nova" key status & issuance via Miko (Poop free daily pass is OFF; 24h rolling cooldown)
  router.get('/daily-poop-key', async (req, res) => {
    try {
      // Admin switch: when the free daily key is OFF, the "Ask Miko for Free Key" row disappears for everyone.
      const promo = await refreshFreeDailyPromo();
      if (!promo.enabled) {
        res.json({ promoEnabled: false, tier: promo.tier, tierLabel: getTierPublicLabel(promo.tier) });
        return;
      }
      const userId = await getAuthenticatedUserId(req);
      if (!userId) {
        res.status(401).json({ error: 'Sign in required to view your daily Nova key.' });
```

**Edit 6** — in `server/translate.ts` replace this block:

```ts
          return;
        }

        if (isCloudSqlActive()) {
          await syncTranslateDataFromCloud();
        }
```

with:

```ts
          return;
        }

        const promo = await refreshFreeDailyPromo();
        if (!promo.enabled) {
          res.status(403).json({ error: 'Free daily keys are paused right now. Please check again later.', promoEnabled: false });
          return;
        }
        if (isCloudSqlActive()) {
          await syncTranslateDataFromCloud();
        }
```

**Edit 7** — in `server/translate.ts` replace this block:

```ts
  blockedByDeviceOrIp: boolean;
  code: string | null;
  codeId: string | null;
  tier: 'nova' | 'poop';
  tierLabel: string;
  durationMinutes: number;
  isPremium: boolean;
  redeemed: boolean;
  redeemedAt: string | null;
  expiresAt: string | null;
```

with:

```ts
  blockedByDeviceOrIp: boolean;
  code: string | null;
  codeId: string | null;
  tier: string;
  tierLabel: string;
  durationMinutes: number;
  isPremium: boolean;
  /** Admin switch "Free daily key": false = promotion paused, no free keys are handed out. */
  promoEnabled: boolean;
  redeemed: boolean;
  redeemedAt: string | null;
  expiresAt: string | null;
```

**Edit 8** — in `server/translate.ts` replace this block:

```ts
  const claimDay = new Date(nowMs).toISOString().slice(0, 10);
  const currentPremium = isUserEffectivePremium(userId);
  const blockedByDeviceOrIp = Boolean(flags.blockedByDeviceOrIp);

  if (blockedByDeviceOrIp) {
    const cdUntil = flags.cooldownUntilOverride || new Date(nowMs + FREE_POOP_COOLDOWN_MS).toISOString();
```

with:

```ts
  const claimDay = new Date(nowMs).toISOString().slice(0, 10);
  const currentPremium = isUserEffectivePremium(userId);
  const blockedByDeviceOrIp = Boolean(flags.blockedByDeviceOrIp);
  const promo = getFreeDailyPromo();
  const promoMinutes = currentPremium ? promo.premiumMinutes : promo.basicMinutes;

  if (blockedByDeviceOrIp) {
    const cdUntil = flags.cooldownUntilOverride || new Date(nowMs + FREE_POOP_COOLDOWN_MS).toISOString();
```

**Edit 9** — in `server/translate.ts` replace this block:

```ts
      blockedByDeviceOrIp: true,
      code: null,
      codeId: null,
      tier: 'nova',
      tierLabel: TIER_PUBLIC_LABELS.nova,
      durationMinutes: currentPremium ? 120 : 60,
      isPremium: currentPremium,
      redeemed: true,
      redeemedAt: null,
      expiresAt: null,
```

with:

```ts
      blockedByDeviceOrIp: true,
      code: null,
      codeId: null,
      tier: promo.tier,
      tierLabel: getTierPublicLabel(promo.tier),
      durationMinutes: promoMinutes,
      isPremium: currentPremium,
      promoEnabled: promo.enabled,
      redeemed: true,
      redeemedAt: null,
      expiresAt: null,
```

**Edit 10** — in `server/translate.ts` replace this block:

```ts
      blockedByDeviceOrIp: false,
      code: null,
      codeId: null,
      tier: 'nova',
      tierLabel: TIER_PUBLIC_LABELS.nova,
      durationMinutes: currentPremium ? 120 : 60,
      isPremium: currentPremium,
      redeemed: false,
      redeemedAt: null,
      expiresAt: null,
```

with:

```ts
      blockedByDeviceOrIp: false,
      code: null,
      codeId: null,
      tier: promo.tier,
      tierLabel: getTierPublicLabel(promo.tier),
      durationMinutes: promoMinutes,
      isPremium: currentPremium,
      promoEnabled: promo.enabled,
      redeemed: false,
      redeemedAt: null,
      expiresAt: null,
```

**Edit 11** — in `server/translate.ts` replace this block:

```ts
  // NEVER expose/re-display the key once it has been redeemed/used or expired!
  const alreadyUsed = redeemed || isExpired;
  const visibleCode = !alreadyUsed ? codeRow?.code || claim.code : null;
  const claimTier: 'nova' | 'poop' = codeRow?.tier === 'poop' ? 'poop' : 'nova';

  return {
    claimDay: claim.claim_day,
```

with:

```ts
  // NEVER expose/re-display the key once it has been redeemed/used or expired!
  const alreadyUsed = redeemed || isExpired;
  const visibleCode = !alreadyUsed ? codeRow?.code || claim.code : null;
  const claimTier: string = codeRow?.tier || promo.tier;

  return {
    claimDay: claim.claim_day,
```

**Edit 12** — in `server/translate.ts` replace this block:

```ts
    code: visibleCode,
    codeId: claim.code_id,
    tier: claimTier,
    tierLabel: TIER_PUBLIC_LABELS[claimTier],
    durationMinutes: codeRow?.duration_minutes ?? claim.duration_minutes,
    isPremium: Boolean(claim.is_premium_at_claim) || currentPremium,
    redeemed,
    redeemedAt: claim.redeemed_at || codeRow?.redeemed_at || null,
    expiresAt: codeRow?.expires_at || null,
```

with:

```ts
    code: visibleCode,
    codeId: claim.code_id,
    tier: claimTier,
    tierLabel: getTierPublicLabel(claimTier),
    durationMinutes: codeRow?.duration_minutes ?? claim.duration_minutes,
    isPremium: Boolean(claim.is_premium_at_claim) || currentPremium,
    promoEnabled: promo.enabled,
    redeemed,
    redeemedAt: claim.redeemed_at || codeRow?.redeemed_at || null,
    expiresAt: codeRow?.expires_at || null,
```

**Edit 13** — in `server/translate.ts` replace this block:

```ts
  const claimDay = nowIso.slice(0, 10);
  const cooldownUntilIso = new Date(nowMs + FREE_POOP_COOLDOWN_MS).toISOString();
  const isPremium = isUserEffectivePremium(userId);
  const durationMinutes = isPremium ? 120 : 60;
  const profileHashes = getProfileAntiLaunderHashes(userId);
  const effDeviceHash = clientCtx?.deviceHash || profileHashes.signupDeviceHash || null;
  const effIpHash = clientCtx?.ipHash || profileHashes.signupIpHash || null;
```

with:

```ts
  const claimDay = nowIso.slice(0, 10);
  const cooldownUntilIso = new Date(nowMs + FREE_POOP_COOLDOWN_MS).toISOString();
  const isPremium = isUserEffectivePremium(userId);
  const promo = getFreeDailyPromo();
  // Admin switched the free daily key OFF: never hand out a new or a still-unused free key.
  if (!promo.enabled) {
    return { ...hydrateDailyPoopClaimStatus(userId, undefined, { claimedNow: false, alreadyClaimed: false }), code: null, codeId: null, promoEnabled: false };
  }
  const freeTier = parseTierInput(promo.tier) || 'nova';
  const durationMinutes = isPremium ? promo.premiumMinutes : promo.basicMinutes;
  const profileHashes = getProfileAntiLaunderHashes(userId);
  const effDeviceHash = clientCtx?.deviceHash || profileHashes.signupDeviceHash || null;
  const effIpHash = clientCtx?.ipHash || profileHashes.signupIpHash || null;
```

**Edit 14** — in `server/translate.ts` replace this block:

```ts
    }

    const codeId = crypto.randomUUID();
    let codeStr = generateHumanReadableCode('NOVA');
    while (db.prepare('SELECT 1 FROM translate_access_codes WHERE code = ?').get(codeStr)) {
      codeStr = generateHumanReadableCode('NOVA');
    }

    const label = isPremium
      ? 'Miko Daily Nova (Premium 2h)'
      : 'Miko Daily Nova (Basic 1h)';

    db.prepare(
      `INSERT INTO translate_access_codes (
        id, code, tier, duration_minutes, label, status,
        redeemed_by_device_hash, redeemed_at, expires_at, assigned_user_id, created_at, updated_at
      ) VALUES (?, ?, 'nova', ?, ?, 'live', NULL, NULL, NULL, ?, ?, ?)`
    ).run(codeId, codeStr, durationMinutes, label, userId, nowIso, nowIso);

    const claimId = crypto.randomUUID();
    db.prepare(
```

with:

```ts
    }

    const codeId = crypto.randomUUID();
    const prefix = freeCodePrefix(freeTier);
    let codeStr = generateHumanReadableCode(prefix);
    while (db.prepare('SELECT 1 FROM translate_access_codes WHERE code = ?').get(codeStr)) {
      codeStr = generateHumanReadableCode(prefix);
    }

    const label = `Miko Daily ${getTierPublicLabel(freeTier)} (${isPremium ? 'Premium' : 'Basic'} ${durationMinutes}m)`;

    db.prepare(
      `INSERT INTO translate_access_codes (
        id, code, tier, duration_minutes, label, status,
        redeemed_by_device_hash, redeemed_at, expires_at, assigned_user_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'live', NULL, NULL, NULL, ?, ?, ?)`
    ).run(codeId, codeStr, freeTier, durationMinutes, label, userId, nowIso, nowIso);

    const claimId = crypto.randomUUID();
    db.prepare(
```

**Edit 15** — in `server/translate.ts` replace this block:

```ts
  const router = express.Router();
  router.use(requireAdmin);

  // "Users API": every API key users entered in Translate Studio, with its API URL.
  router.get('/users-api', async (_req, res) => {
    try {
```

with:

```ts
  const router = express.Router();
  router.use(requireAdmin);

  // Free daily key ("Ask Miko for Free Key"): ON/OFF switch + which engine is given away for free.
  const freeDailyPayload = async () => {
    const promo = await refreshFreeDailyPromo(true);
    const builtIns: BuiltInTier[] = ['nova', 'poop', 'pro', 'lite_pro', 'lite_max', 'spitze', 'bunny'];
    const engines = [
      ...builtIns.map((id) => ({ id, label: getTierAdminLabel(id), publicLabel: getTierPublicLabel(id), status: 'live' })),
      ...listCustomEngines()
        .filter((e) => e.status !== 'disabled')
        .map((e) => ({ id: e.id, label: getTierAdminLabel(e.id), publicLabel: e.publicName, status: e.status })),
    ];
    return { promo, publicLabel: getTierPublicLabel(promo.tier), engines };
  };

  router.get('/free-daily', async (_req, res) => {
    res.json(await freeDailyPayload());
  });

  router.put('/free-daily', async (req, res) => {
    try {
      const body = (req.body || {}) as { enabled?: unknown; tier?: unknown; basicMinutes?: unknown; premiumMinutes?: unknown };
      const patch: { enabled?: boolean; tier?: string; basicMinutes?: number; premiumMinutes?: number } = {};
      if (typeof body.enabled === 'boolean') patch.enabled = body.enabled;
      if (body.tier !== undefined) {
        const tier = parseTierInput(body.tier);
        if (!tier || isUserKeyEngineId(tier)) {
          res.status(400).json({ error: 'Please choose a valid, enabled translation engine.' });
          return;
        }
        patch.tier = tier;
      }
      if (body.basicMinutes !== undefined) patch.basicMinutes = Number(body.basicMinutes);
      if (body.premiumMinutes !== undefined) patch.premiumMinutes = Number(body.premiumMinutes);
      const adminId = (req as Request & { adminEmail?: string }).adminEmail || null;
      await saveFreeDailyPromo(patch, adminId);
      res.json(await freeDailyPayload());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to save the free daily key setting.' });
    }
  });

  // "Users API": every API key users entered in Translate Studio, with its API URL.
  router.get('/users-api', async (_req, res) => {
    try {
```

**Edit 16** — in `server/translate.ts` replace this block:

```ts
            (process.env.KIRA_API_URL?.trim() || process.env.KIRA_BASE_URL?.trim())
        ),
        novaConfigured: Boolean(getFirstNovaApiKey()),
        poopFreeEnabled: false,
        freeDailyTier: 'nova',
        b2Configured: isB2Configured(),
        engineModels: {
          pro: getEngineConfig('pro').model || TIER_TO_MODEL.pro,
```

with:

```ts
            (process.env.KIRA_API_URL?.trim() || process.env.KIRA_BASE_URL?.trim())
        ),
        novaConfigured: Boolean(getFirstNovaApiKey()),
        poopFreeEnabled: getFreeDailyPromo().enabled && getFreeDailyPromo().tier === 'poop',
        freeDailyTier: getFreeDailyPromo().tier,
        freeDailyEnabled: getFreeDailyPromo().enabled,
        b2Configured: isB2Configured(),
        engineModels: {
          pro: getEngineConfig('pro').model || TIER_TO_MODEL.pro,
```


### File: `server/companion.ts`

**Edit 17** — in `server/companion.ts` replace this block:

```ts
import crypto from 'node:crypto';
import { db } from './db.ts';
import {
  decryptServerEnvelope,
```

with:

```ts
import crypto from 'node:crypto';
import { getFreeDailyPromo, refreshFreeDailyPromo } from './freeDailyPromo.ts';
import { db } from './db.ts';
import {
  decryptServerEnvelope,
```

**Edit 18** — in `server/companion.ts` replace this block:

```ts
  return `${minutes} minutes`;
}

function formatDailyPoopKeyLine(status: DailyPoopKeyStatus, userTextHint = ''): string {
  const durationLabel = formatDurationLabel(status.durationMinutes);
  const tierTag = status.isPremium ? 'Premium' : 'Basic';
  const cdLabel = formatCooldownRemaining(status.cooldownRemainingSeconds);
  const romanUrdu = /\b(?:tum|tu|aap|ap|mujhe|mujh|kya|kia|kesi|kaisi|key|chahiye|chaie|aaj|kal|nahi|karo|kero|batao|bhej|dedo|yaar)\b/i.test(
    userTextHint
  );
  const askedPoop = /\bpoop\b|💩/i.test(userTextHint);
  const poopSwitchNote = askedPoop
    ? romanUrdu
      ? ' (Poop ka free daily pass ab OFF hai — ab free users ko **Nova** pass milta hai!)'
      : ' (Free Poop passes are now switched OFF — free users now get the **Nova** pass instead!)'
    : '';

  if (status.blockedByDeviceOrIp) {
    return romanUrdu
      ? `Is device ya network par ek free Nova pass pehle hi use ho chuka hai 🥺 Har free pass ke baad 24 hours ka cooldown hota hai — nayi free key ke liye ${cdLabel} wait karo!${poopSwitchNote} ♡`
      : `A free Nova pass was already used on this device or network recently 🥺 Please wait ${cdLabel} for the 24-hour cooldown before requesting another free key!${poopSwitchNote} ♡`;
  }

  if (status.alreadyUsed || status.isExpired || !status.code) {
    return romanUrdu
      ? `Tumhari free Nova key (${durationLabel} ${tierTag}) pehle hi activate/use ho chuki hai 🥺 Har free key use hone ke baad agle 24 hours tak nayi key nahi mil sakti (${cdLabel} baqi hain)!${poopSwitchNote} ♡`
      : `Your free Nova pass (${durationLabel} ${tierTag}) has already been used 🥺 After redeeming a free pass, there is a strict 24-hour cooldown (${cdLabel} remaining) before a new key can be issued!${poopSwitchNote} ♡`;
  }

  if (status.alreadyClaimed) {
    return romanUrdu
      ? `Tumhari unused Nova key abhi active hai (${durationLabel} · ${tierTag}): \`${status.code}\` 🥳${poopSwitchNote} Use karne ke baad 24 hours ka cooldown lag jayega — Translate tab me paste karke unlock kar lo! ♡`
      : `Here is your still-unused Nova key (${durationLabel} · ${tierTag}): \`${status.code}\` 🥳${poopSwitchNote} Once activated, the next free key will unlock after 24 hours — paste it in the Translate tab! ♡`;
  }

  return romanUrdu
    ? `Yeh lo jaan! Tumhari free Nova translation key (${durationLabel} free · ${tierTag}): \`${status.code}\` ✨${poopSwitchNote} Translate tab me jaakar unlock kar lo. Use karne ke 24 hours baad agla free pass milega ♡`
    : `Here you go! Your free Nova translation key (${durationLabel} free · ${tierTag}): \`${status.code}\` ✨${poopSwitchNote} Paste it in the Translate tab to unlock; after using it, your next free pass unlocks in 24 hours ♡`;
}

async function emitCompanionTextMessage(params: {
```

with:

```ts
  return `${minutes} minutes`;
}

/** Short bubble line for the 3D buddy after a free-key answer. */
function dailyKeyBubble(status: DailyPoopKeyStatus): string {
  if (status.promoEnabled === false) return 'Free keys paused 🥺';
  const blockedOrUsed = status.blockedByDeviceOrIp || status.alreadyUsed || status.isExpired || !status.code;
  return blockedOrUsed ? '24h cooldown active 🥺' : `${status.tierLabel || 'Free'} key ready! ✨`;
}

function formatDailyPoopKeyLine(status: DailyPoopKeyStatus, userTextHint = ''): string {
  const durationLabel = formatDurationLabel(status.durationMinutes);
  const tierTag = status.isPremium ? 'Premium' : 'Basic';
  const cdLabel = formatCooldownRemaining(status.cooldownRemainingSeconds);
  const name = status.tierLabel || 'Nova';
  const romanUrdu = /\b(?:tum|tu|aap|ap|mujhe|mujh|kya|kia|kesi|kaisi|key|chahiye|chaie|aaj|kal|nahi|karo|kero|batao|bhej|dedo|yaar)\b/i.test(
    userTextHint
  );

  // Admin switched the free daily key promotion OFF (e.g. no tokens right now).
  if (status.promoEnabled === false) {
    return romanUrdu
      ? 'Sorry jaan 🥺 Free daily translation keys abhi band hain. Thori der baad dobara check karna — tab tak access code ya apni API key (Translate tab → "Use your own API key") use kar sakte ho ♡'
      : 'Sorry 🥺 Free daily translation keys are paused right now. Please check again later — meanwhile you can use an access code or your own API key (Translate tab → "Use your own API key") ♡';
  }

  const askedPoop = /\bpoop\b|💩/i.test(userTextHint);
  const poopSwitchNote =
    askedPoop && status.tier !== 'poop'
      ? romanUrdu
        ? ` (Poop ka free daily pass ab OFF hai — ab free users ko **${name}** pass milta hai!)`
        : ` (Free Poop passes are now switched OFF — free users now get the **${name}** pass instead!)`
      : '';

  if (status.blockedByDeviceOrIp) {
    return romanUrdu
      ? `Is device ya network par ek free ${name} pass pehle hi use ho chuka hai 🥺 Har free pass ke baad 24 hours ka cooldown hota hai — nayi free key ke liye ${cdLabel} wait karo!${poopSwitchNote} ♡`
      : `A free ${name} pass was already used on this device or network recently 🥺 Please wait ${cdLabel} for the 24-hour cooldown before requesting another free key!${poopSwitchNote} ♡`;
  }

  if (status.alreadyUsed || status.isExpired || !status.code) {
    return romanUrdu
      ? `Tumhari free ${name} key (${durationLabel} ${tierTag}) pehle hi activate/use ho chuki hai 🥺 Har free key use hone ke baad agle 24 hours tak nayi key nahi mil sakti (${cdLabel} baqi hain)!${poopSwitchNote} ♡`
      : `Your free ${name} pass (${durationLabel} ${tierTag}) has already been used 🥺 After redeeming a free pass, there is a strict 24-hour cooldown (${cdLabel} remaining) before a new key can be issued!${poopSwitchNote} ♡`;
  }

  if (status.alreadyClaimed) {
    return romanUrdu
      ? `Tumhari unused ${name} key abhi active hai (${durationLabel} · ${tierTag}): \`${status.code}\` 🥳${poopSwitchNote} Use karne ke baad 24 hours ka cooldown lag jayega — Translate tab me paste karke unlock kar lo! ♡`
      : `Here is your still-unused ${name} key (${durationLabel} · ${tierTag}): \`${status.code}\` 🥳${poopSwitchNote} Once activated, the next free key will unlock after 24 hours — paste it in the Translate tab! ♡`;
  }

  return romanUrdu
    ? `Yeh lo jaan! Tumhari free ${name} translation key (${durationLabel} free · ${tierTag}): \`${status.code}\` ✨${poopSwitchNote} Translate tab me jaakar unlock kar lo. Use karne ke 24 hours baad agla free pass milega ♡`
    : `Here you go! Your free ${name} translation key (${durationLabel} free · ${tierTag}): \`${status.code}\` ✨${poopSwitchNote} Paste it in the Translate tab to unlock; after using it, your next free pass unlocks in 24 hours ♡`;
}

async function emitCompanionTextMessage(params: {
```

**Edit 19** — in `server/companion.ts` replace this block:

```ts
    userId,
    replyText: text,
    emotion: blockedOrUsed ? 'sad' : 'excited',
    bubbleLine: blockedOrUsed ? '24h cooldown active 🥺' : 'Nova key ready! ✨',
  });
}

```

with:

```ts
    userId,
    replyText: text,
    emotion: blockedOrUsed ? 'sad' : 'excited',
    bubbleLine: dailyKeyBubble(status),
  });
}

```

**Edit 20** — in `server/companion.ts` replace this block:

```ts
      deviceHash: params.clientDeviceHash ?? null,
      ipHash: params.clientIpHash ?? null,
    };
    const currentPoopStatus = getDailyPoopKeyStatus(userId, clientCtx);
    const cdLabel = formatCooldownRemaining(currentPoopStatus.cooldownRemainingSeconds);
    const quotaSummaryLine = currentPoopStatus.blockedByDeviceOrIp
      ? `BLOCKED BY 24-HOUR ANTI-ABUSE COOLDOWN on this device/network (${cdLabel} remaining until ${currentPoopStatus.cooldownUntil}). NO KEY AVAILABLE. MUST set "issueDailyPoopKey": false and explain the 24-hour cooldown gently.`
```

with:

```ts
      deviceHash: params.clientDeviceHash ?? null,
      ipHash: params.clientIpHash ?? null,
    };
    await refreshFreeDailyPromo();
    const freePromo = getFreeDailyPromo();
    const currentPoopStatus = getDailyPoopKeyStatus(userId, clientCtx);
    const freeName = currentPoopStatus.tierLabel || 'Nova';
    const freeBasicMinutes = freePromo.basicMinutes;
    const freePremiumMinutes = freePromo.premiumMinutes;
    const cdLabel = formatCooldownRemaining(currentPoopStatus.cooldownRemainingSeconds);
    const quotaSummaryLine = currentPoopStatus.blockedByDeviceOrIp
      ? `BLOCKED BY 24-HOUR ANTI-ABUSE COOLDOWN on this device/network (${cdLabel} remaining until ${currentPoopStatus.cooldownUntil}). NO KEY AVAILABLE. MUST set "issueDailyPoopKey": false and explain the 24-hour cooldown gently.`
```

**Edit 21** — in `server/companion.ts` replace this block:

```ts
        ? `ALREADY USED / REDEEMED within the last 24 hours (${cdLabel} remaining until ${currentPoopStatus.cooldownUntil}). NO KEY AVAILABLE (never repeat used keys). MUST set "issueDailyPoopKey": false and ask them to wait for the 24-hour cooldown.`
        : currentPoopStatus.claimedToday && currentPoopStatus.code
          ? `STILL UNUSED PASS AVAILABLE (${formatDurationLabel(currentPoopStatus.durationMinutes)} ${currentPoopStatus.isPremium ? 'Premium' : 'Basic'}). Key: ${currentPoopStatus.code}. Once used, a 24h cooldown begins.`
          : `ELIGIBLE FOR 1 FREE KEY: Account tier: ${currentPoopStatus.isPremium ? 'Premium -> 2 hours free' : 'Basic -> 1 hour free'} (strictly 1 free pass per 24 hours).`;

    const hour = new Date().getHours();
    const timeOfDay =
```

with:

```ts
        ? `ALREADY USED / REDEEMED within the last 24 hours (${cdLabel} remaining until ${currentPoopStatus.cooldownUntil}). NO KEY AVAILABLE (never repeat used keys). MUST set "issueDailyPoopKey": false and ask them to wait for the 24-hour cooldown.`
        : currentPoopStatus.claimedToday && currentPoopStatus.code
          ? `STILL UNUSED PASS AVAILABLE (${formatDurationLabel(currentPoopStatus.durationMinutes)} ${currentPoopStatus.isPremium ? 'Premium' : 'Basic'}). Key: ${currentPoopStatus.code}. Once used, a 24h cooldown begins.`
          : `ELIGIBLE FOR 1 FREE KEY: Account tier: ${currentPoopStatus.isPremium ? 'Premium' : 'Basic'} -> ${formatDurationLabel(currentPoopStatus.durationMinutes)} free (strictly 1 free pass per 24 hours).`;

    const hour = new Date().getHours();
    const timeOfDay =
```

**Edit 22** — in `server/companion.ts` replace this block:

```ts
      buildPersonaSystemInstruction(userName, timeOfDay),
      ...(memory.promptBlock ? ['', memory.promptBlock] : []),
      '',
      'DAILY "Nova" TRANSLATION KEY DUTY:',
      '- You personally manage free "Nova" EPUB translation passes (Basic users get 1 hour; Premium users get 2 hours; strictly 1 free pass per 24-hour rolling cooldown per user/device/network). Poop💩 (beta) free daily passes have been turned OFF and replaced with Nova.',
      `- Current key & cooldown status for ${userName}: ${quotaSummaryLine}`,
      '- If eligible AND they ask for a translation / Nova / daily free key (even if they ask for Poop out of habit), set "issueDailyPoopKey": true in your JSON and tell them warmly you are issuing their Nova key (do NOT invent a fake key string; the system injects the real key).',
      '- If BLOCKED, ALREADY USED, or in 24h cooldown (check both status above and LONG-TERM MEMORY), NEVER hand out or invent any key/code and ALWAYS set "issueDailyPoopKey": false.',
      '- CRITICAL MASKING RULE: Call the free engine ONLY "Nova" (and only mention "Poop💩 (beta)" if explaining that its free daily pass is now switched to Nova). NEVER mention SubQ, subq.ai, Kira, stealth-tinsel-alpha, Groq, GBrain, API, or internal model names.',
      '',
      'Respond ONLY with a valid JSON object matching this exact schema:',
      '{',
```

with:

```ts
      buildPersonaSystemInstruction(userName, timeOfDay),
      ...(memory.promptBlock ? ['', memory.promptBlock] : []),
      '',
      ...(currentPoopStatus.promoEnabled === false
        ? [
            'FREE DAILY TRANSLATION KEYS ARE PAUSED BY THE ADMIN RIGHT NOW:',
            '- There is NO free key available for anyone at the moment. NEVER promise, issue or invent any key/code and ALWAYS set "issueDailyPoopKey": false.',
            '- If they ask for a free key, gently say free keys are paused for now and to check again later; they can use an access code or their own API key in the Translate tab.',
            '- NEVER mention SubQ, subq.ai, Kira, stealth-tinsel-alpha, Groq, GBrain, API providers, or internal model names.',
          ]
        : [
            `DAILY "${freeName}" TRANSLATION KEY DUTY:`,
            `- You personally manage free "${freeName}" EPUB translation passes (Basic users get ${formatDurationLabel(freeBasicMinutes)}; Premium users get ${formatDurationLabel(freePremiumMinutes)}; strictly 1 free pass per 24-hour rolling cooldown per user/device/network).`,
            `- Current key & cooldown status for ${userName}: ${quotaSummaryLine}`,
            `- If eligible AND they ask for a translation / ${freeName} / daily free key (even if they name an older free engine out of habit), set "issueDailyPoopKey": true in your JSON and tell them warmly you are issuing their ${freeName} key (do NOT invent a fake key string; the system injects the real key).`,
            '- If BLOCKED, ALREADY USED, or in 24h cooldown (check both status above and LONG-TERM MEMORY), NEVER hand out or invent any key/code and ALWAYS set "issueDailyPoopKey": false.',
            `- CRITICAL MASKING RULE: Call the free engine ONLY "${freeName}". NEVER mention SubQ, subq.ai, Kira, stealth-tinsel-alpha, Groq, GBrain, API, or internal model names.`,
          ]),
      '',
      'Respond ONLY with a valid JSON object matching this exact schema:',
      '{',
```

**Edit 23** — in `server/companion.ts` replace this block:

```ts
    if (!parsedReply && explicitKeyRequest) {
      const issued = claimOrGetDailyPoopKey(userId, clientCtx);
      const blockedOrUsed =
        issued.blockedByDeviceOrIp || issued.alreadyUsed || issued.isExpired || !issued.code;
      parsedReply = {
        reply: formatDailyPoopKeyLine(issued, userText),
        emotion: blockedOrUsed ? 'sad' : 'excited',
        bubbleLine: blockedOrUsed ? '24h cooldown active 🥺' : 'Nova key ready! ✨',
        issueDailyPoopKey: false,
      };
    }
```

with:

```ts
    if (!parsedReply && explicitKeyRequest) {
      const issued = claimOrGetDailyPoopKey(userId, clientCtx);
      const blockedOrUsed =
        issued.promoEnabled === false ||
        issued.blockedByDeviceOrIp || issued.alreadyUsed || issued.isExpired || !issued.code;
      parsedReply = {
        reply: formatDailyPoopKeyLine(issued, userText),
        emotion: blockedOrUsed ? 'sad' : 'excited',
        bubbleLine: dailyKeyBubble(issued),
        issueDailyPoopKey: false,
      };
    }
```

**Edit 24** — in `server/companion.ts` replace this block:

```ts
    let emotion = parsedReply.emotion;
    let bubbleLine = parsedReply.bubbleLine;

    const llmMentionedCode = /\b(?:NOVA|POOP|ITR)-[A-Z0-9]{4}-[A-Z0-9]{4}\b/i.test(replyText);
    if (explicitKeyRequest || parsedReply.issueDailyPoopKey || llmMentionedCode) {
      const issued = claimOrGetDailyPoopKey(userId, clientCtx);
      const blockedOrUsed =
        issued.blockedByDeviceOrIp || issued.alreadyUsed || issued.isExpired || !issued.code;
      // Strip any hallucinated or stale codes from LLM reply
      const cleanedLlm = replyText
        .replace(/\b(?:NOVA|POOP|ITR)-[A-Z0-9]{4}-[A-Z0-9]{4}\b/gi, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
      const keyBlock = formatDailyPoopKeyLine(issued, userText);
```

with:

```ts
    let emotion = parsedReply.emotion;
    let bubbleLine = parsedReply.bubbleLine;

    const llmMentionedCode = /\b(?:NOVA|POOP|FREE|ITR)-[A-Z0-9]{4}-[A-Z0-9]{4}\b/i.test(replyText);
    if (explicitKeyRequest || parsedReply.issueDailyPoopKey || llmMentionedCode) {
      const issued = claimOrGetDailyPoopKey(userId, clientCtx);
      const blockedOrUsed =
        issued.promoEnabled === false ||
        issued.blockedByDeviceOrIp || issued.alreadyUsed || issued.isExpired || !issued.code;
      // Strip any hallucinated or stale codes from LLM reply
      const cleanedLlm = replyText
        .replace(/\b(?:NOVA|POOP|FREE|ITR)-[A-Z0-9]{4}-[A-Z0-9]{4}\b/gi, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
      const keyBlock = formatDailyPoopKeyLine(issued, userText);
```

**Edit 25** — in `server/companion.ts` replace this block:

```ts
        replyText = cleanedLlm ? `${cleanedLlm}\n\n${keyBlock}` : keyBlock;
      }
      emotion = blockedOrUsed ? 'sad' : 'excited';
      if (!bubbleLine) {
        bubbleLine = blockedOrUsed ? '24h cooldown active 🥺' : 'Nova key ready! ✨';
      }
    }

```

with:

```ts
        replyText = cleanedLlm ? `${cleanedLlm}\n\n${keyBlock}` : keyBlock;
      }
      emotion = blockedOrUsed ? 'sad' : 'excited';
      if (!bubbleLine || issued.promoEnabled === false) {
        bubbleLine = dailyKeyBubble(issued);
      }
    }

```


### File: `server/translateAdminRoutes.ts`

**Edit 26** — in `server/translateAdminRoutes.ts` replace this block:

```ts
    { tier: 'lite_pro', publicName: 'Lite Pro', adminLabel: 'Lite Pro (Gemini Flash-Lite)' },
    { tier: 'spitze', publicName: 'Spitze', adminLabel: 'Spitze (Groq 2nd Key)' },
    { tier: 'bunny', publicName: 'Bunny', adminLabel: 'Bunny (A2Agent DeepSeek)' },
    { tier: 'nova', publicName: 'Nova', adminLabel: 'Nova (SubQ AI · Free Daily Active)' },
    { tier: 'poop', publicName: 'Poop💩 (beta)', adminLabel: 'Poop💩 (beta) (Kira · Free OFF)' },
    { tier: 'lite_max', publicName: 'Lite Max', adminLabel: 'Lite Max (DeepL API)' },
  ];

```

with:

```ts
    { tier: 'lite_pro', publicName: 'Lite Pro', adminLabel: 'Lite Pro (Gemini Flash-Lite)' },
    { tier: 'spitze', publicName: 'Spitze', adminLabel: 'Spitze (Groq 2nd Key)' },
    { tier: 'bunny', publicName: 'Bunny', adminLabel: 'Bunny (A2Agent DeepSeek)' },
    { tier: 'nova', publicName: 'Nova', adminLabel: 'Nova (SubQ AI)' },
    { tier: 'poop', publicName: 'Poop💩 (beta)', adminLabel: 'Poop💩 (beta) (Kira)' },
    { tier: 'lite_max', publicName: 'Lite Max', adminLabel: 'Lite Max (DeepL API)' },
  ];

```


### File: `src/components/AITranslateStudio.tsx`

**Edit 27** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
  );
}

interface DailyPoopKeyStatus {
  claimDay: string;
  claimedToday: boolean;
```

with:

```ts
  );
}

/** 60 -> "1 hour", 120 -> "2 hours", 90 -> "90 min"; short=true -> "1h" / "90m". */
function formatFreeMinutes(minutes: number, short = false): string {
  const m = Math.max(1, Math.round(Number(minutes) || 60));
  if (m % 60 === 0) {
    const h = m / 60;
    return short ? `${h}h` : `${h} hour${h === 1 ? '' : 's'}`;
  }
  return short ? `${m}m` : `${m} min`;
}

interface DailyPoopKeyStatus {
  claimDay: string;
  claimedToday: boolean;
```

**Edit 28** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
  blockedByDeviceOrIp?: boolean;
  code: string | null;
  codeId: string | null;
  tier: 'nova' | 'poop';
  tierLabel: string;
  durationMinutes: number;
  isPremium: boolean;
  redeemed: boolean;
  redeemedAt: string | null;
  expiresAt: string | null;
```

with:

```ts
  blockedByDeviceOrIp?: boolean;
  code: string | null;
  codeId: string | null;
  tier: string;
  tierLabel: string;
  durationMinutes: number;
  isPremium: boolean;
  /** Admin switch: false = free daily keys are paused and the "Ask Miko" row is hidden. */
  promoEnabled?: boolean;
  redeemed: boolean;
  redeemedAt: string | null;
  expiresAt: string | null;
```

**Edit 29** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
  const [tickNow, setTickNow] = useState(() => Date.now());
  const [dailyPoop, setDailyPoop] = useState<DailyPoopKeyStatus | null>(null);
  const [dailyPoopAuthRequired, setDailyPoopAuthRequired] = useState(false);
  const [claimingDailyPoop, setClaimingDailyPoop] = useState(false);
  const [copiedDailyPoop, setCopiedDailyPoop] = useState(false);

```

with:

```ts
  const [tickNow, setTickNow] = useState(() => Date.now());
  const [dailyPoop, setDailyPoop] = useState<DailyPoopKeyStatus | null>(null);
  const [dailyPoopAuthRequired, setDailyPoopAuthRequired] = useState(false);
  // Admin "Free daily key" switch. Hidden until the server confirms it is ON.
  const [freeDailyOn, setFreeDailyOn] = useState(false);
  const [claimingDailyPoop, setClaimingDailyPoop] = useState(false);
  const [copiedDailyPoop, setCopiedDailyPoop] = useState(false);

```

**Edit 30** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
      if (res.status === 401) {
        setDailyPoopAuthRequired(true);
        setDailyPoop(null);
        return;
      }
      if (res.ok) {
        const data = (await res.json()) as DailyPoopKeyStatus;
        setDailyPoopAuthRequired(false);
        setDailyPoop(data);
      }
```

with:

```ts
      if (res.status === 401) {
        setDailyPoopAuthRequired(true);
        setDailyPoop(null);
        setFreeDailyOn(true);
        return;
      }
      if (res.ok) {
        const data = (await res.json()) as DailyPoopKeyStatus;
        if (data.promoEnabled === false) {
          setFreeDailyOn(false);
          setDailyPoop(null);
          return;
        }
        setFreeDailyOn(true);
        setDailyPoopAuthRequired(false);
        setDailyPoop(data);
      }
```

**Edit 31** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyOwnKey = useCallback((key: OwnApiKeyState | null) => {
    setOwnKey(key);
    if (key) {
```

with:

```ts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the "Ask Miko for Free Key" row in sync with the admin switch (ON/OFF) without a reload.
  useEffect(() => {
    const onFocus = () => {
      if (document.visibilityState === 'visible') void refreshDailyPoopStatus();
    };
    const id = window.setInterval(onFocus, 60_000);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [refreshDailyPoopStatus]);

  const applyOwnKey = useCallback((key: OwnApiKeyState | null) => {
    setOwnKey(key);
    if (key) {
```

**Edit 32** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
    await redeemCodeValue(codeInput);
  };

  const handleAskMikoDailyPoopKey = async () => {
    setClaimingDailyPoop(true);
    try {
```

with:

```ts
    await redeemCodeValue(codeInput);
  };

  const freeName = dailyPoop?.tierLabel || 'free';

  const handleAskMikoDailyPoopKey = async () => {
    setClaimingDailyPoop(true);
    try {
```

**Edit 33** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
      });
      if (res.status === 401) {
        setDailyPoopAuthRequired(true);
        showToast('Please sign in first to ask Miko for your daily Nova translation key.', 'info');
        return;
      }
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'Unable to request daily key from Miko.');
      }
      const data = (await res.json()) as DailyPoopKeyStatus;
```

with:

```ts
      });
      if (res.status === 401) {
        setDailyPoopAuthRequired(true);
        showToast(`Please sign in first to ask Miko for your daily ${freeName} translation key.`, 'info');
        return;
      }
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string; promoEnabled?: boolean };
        if (errData.promoEnabled === false) {
          setFreeDailyOn(false);
          setDailyPoop(null);
        }
        throw new Error(errData.error || 'Unable to request daily key from Miko.');
      }
      const data = (await res.json()) as DailyPoopKeyStatus;
```

**Edit 34** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
      const cdLabel = formatCooldownLabel(data.cooldownRemainingSeconds);
      if (data.blockedByDeviceOrIp) {
        showToast(
          `A free Nova pass was already used on this device/network. Please wait ${cdLabel} (24h cooldown).`,
          'info'
        );
      } else if (data.alreadyUsed || data.isExpired || !data.code) {
        showToast(
          `Your free Nova pass was already used. Next free key unlocks in ${cdLabel} (24h cooldown).`,
          'info'
        );
      } else if (data.claimedNow) {
        showToast(
          `Miko issued your free Nova key (${data.durationMinutes >= 120 ? '2 hours' : '1 hour'}) and sent it to your chat!`,
          'success'
        );
      } else {
        showToast(`Your Nova key (${data.code}) is ready!`, 'success');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to request daily key.', 'error');
```

with:

```ts
      const cdLabel = formatCooldownLabel(data.cooldownRemainingSeconds);
      if (data.blockedByDeviceOrIp) {
        showToast(
          `A free ${data.tierLabel || freeName} pass was already used on this device/network. Please wait ${cdLabel} (24h cooldown).`,
          'info'
        );
      } else if (data.alreadyUsed || data.isExpired || !data.code) {
        showToast(
          `Your free ${data.tierLabel || freeName} pass was already used. Next free key unlocks in ${cdLabel} (24h cooldown).`,
          'info'
        );
      } else if (data.claimedNow) {
        showToast(
          `Miko issued your free ${data.tierLabel || freeName} key (${formatFreeMinutes(data.durationMinutes)}) and sent it to your chat!`,
          'success'
        );
      } else {
        showToast(`Your ${data.tierLabel || freeName} key (${data.code}) is ready!`, 'success');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to request daily key.', 'error');
```

**Edit 35** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
                      {isEffectivelyUnlocked ? 'Switch Access Key' : 'Unlock Translation Engine'}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                      Enter a timed access key or claim your free Nova pass below.
                    </p>
                  </div>
                </div>
```

with:

```ts
                      {isEffectivelyUnlocked ? 'Switch Access Key' : 'Unlock Translation Engine'}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                      {freeDailyOn
                        ? `Enter a timed access key or claim your free ${dailyPoop?.tierLabel || 'daily'} pass below.`
                        : 'Enter a timed access key or use your own API key below.'}
                    </p>
                  </div>
                </div>
```

**Edit 36** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
              </div>
            </form>

            {/* Daily Free Key via Miko · Nova */}
            <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 bg-cyan-500/[0.04] dark:bg-cyan-500/[0.06]">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="text-[14px] font-display font-semibold text-slate-900 dark:text-white">
                    {dailyPoop?.tierLabel || 'Nova'}
                  </span>
                  {dailyPoop && (
                    <span className="text-slate-500 dark:text-zinc-400">
                      · {dailyPoop.isPremium ? 'Premium 2h daily free' : 'Basic 1h daily free'}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
                  {dailyPoopAuthRequired
                    ? 'Sign in to ask Miko for 1 free Nova key every 24 hours.'
                    : dailyPoop?.blockedByDeviceOrIp
                      ? `Already used on this device or network · Resets in ${formatCooldownLabel(dailyPoop.cooldownRemainingSeconds)}.`
                      : dailyPoop?.alreadyUsed || dailyPoop?.isExpired || (dailyPoop?.claimedToday && !dailyPoop.code)
                        ? `Free pass used · Next key unlocks in ${formatCooldownLabel(dailyPoop?.cooldownRemainingSeconds)}.`
                        : dailyPoop?.claimedToday && dailyPoop.code
                          ? 'Your unused key is ready (24h cooldown begins after activation).'
                          : `Ask Miko for a free key (${dailyPoop?.isPremium ? '2 hours' : '1 hour'} · once per 24h).`}
                </p>
              </div>

```

with:

```ts
              </div>
            </form>

            {/* Daily Free Key via Miko (engine + ON/OFF chosen by the admin) */}
            {freeDailyOn && (
            <div data-testid="free-daily-key-row" className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 bg-cyan-500/[0.04] dark:bg-cyan-500/[0.06]">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="text-[14px] font-display font-semibold text-slate-900 dark:text-white">
                    {dailyPoop?.tierLabel || 'Free daily key'}
                  </span>
                  {dailyPoop && (
                    <span className="text-slate-500 dark:text-zinc-400">
                      · {dailyPoop.isPremium ? 'Premium' : 'Basic'} {formatFreeMinutes(dailyPoop.durationMinutes, true)} daily free
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
                  {dailyPoopAuthRequired
                    ? 'Sign in to ask Miko for 1 free translation key every 24 hours.'
                    : dailyPoop?.blockedByDeviceOrIp
                      ? `Already used on this device or network · Resets in ${formatCooldownLabel(dailyPoop.cooldownRemainingSeconds)}.`
                      : dailyPoop?.alreadyUsed || dailyPoop?.isExpired || (dailyPoop?.claimedToday && !dailyPoop.code)
                        ? `Free pass used · Next key unlocks in ${formatCooldownLabel(dailyPoop?.cooldownRemainingSeconds)}.`
                        : dailyPoop?.claimedToday && dailyPoop.code
                          ? 'Your unused key is ready (24h cooldown begins after activation).'
                          : `Ask Miko for a free key (${formatFreeMinutes(dailyPoop?.durationMinutes ?? 60)} · once per 24h).`}
                </p>
              </div>

```

**Edit 37** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
                        onClick={() => void handleCopyDailyPoopCode(dailyPoop.code!)}
                        className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-700 dark:text-zinc-200"
                        title="Copy free key"
                        aria-label="Copy free Nova key"
                      >
                        {copiedDailyPoop ? (
                          <Check className="w-4 h-4 text-[#21C063]" />
```

with:

```ts
                        onClick={() => void handleCopyDailyPoopCode(dailyPoop.code!)}
                        className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-700 dark:text-zinc-200"
                        title="Copy free key"
                        aria-label="Copy free key"
                      >
                        {copiedDailyPoop ? (
                          <Check className="w-4 h-4 text-[#21C063]" />
```

**Edit 38** — in `src/components/AITranslateStudio.tsx` replace this block:

```ts
                </div>
              )}
            </div>

            {/* Use your own API key */}
            <div className="p-4 sm:p-5 space-y-3.5 bg-violet-500/[0.035] dark:bg-violet-500/[0.06]">
```

with:

```ts
                </div>
              )}
            </div>
            )}

            {/* Use your own API key */}
            <div className="p-4 sm:p-5 space-y-3.5 bg-violet-500/[0.035] dark:bg-violet-500/[0.06]">
```


### File: `src/components/AdminTranslateCodesTab.tsx`

**Edit 39** — in `src/components/AdminTranslateCodesTab.tsx` replace this block:

```ts
} from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';

export interface AdminTranslateCodeItem {
  id: string;
```

with:

```ts
} from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';
import { AdminFreeDailyKeyCard } from './AdminFreeDailyKeyCard.tsx';

export interface AdminTranslateCodeItem {
  id: string;
```

**Edit 40** — in `src/components/AdminTranslateCodesTab.tsx` replace this block:

```ts
  kiraConfigured?: boolean;
  novaConfigured?: boolean;
  b2Configured?: boolean;
  engineModels?: {
    pro?: string;
    lite_pro?: string;
```

with:

```ts
  kiraConfigured?: boolean;
  novaConfigured?: boolean;
  b2Configured?: boolean;
  freeDailyTier?: string;
  freeDailyEnabled?: boolean;
  engineModels?: {
    pro?: string;
    lite_pro?: string;
```

**Edit 41** — in `src/components/AdminTranslateCodesTab.tsx` replace this block:

```ts
    {
      id: 'poop',
      publicName: 'Poop💩 (beta)',
      aiNote: engineModels?.poop ? `(Kira ${engineModels.poop} · Free OFF)` : '(Kira · Free OFF)',
    },
    {
      id: 'nova',
      publicName: 'Nova',
      aiNote: engineModels?.nova ? `(SubQ AI ${engineModels.nova})` : '(SubQ AI · Free Daily)',
    },
  ];
}
```

with:

```ts
    {
      id: 'poop',
      publicName: 'Poop💩 (beta)',
      aiNote: engineModels?.poop ? `(Kira ${engineModels.poop})` : '(Kira)',
    },
    {
      id: 'nova',
      publicName: 'Nova',
      aiNote: engineModels?.nova ? `(SubQ AI ${engineModels.nova})` : '(SubQ AI)',
    },
  ];
}
```

**Edit 42** — in `src/components/AdminTranslateCodesTab.tsx` replace this block:

```ts
      aiNote: eng.status === 'live' ? `(${eng.adminName})` : `(${eng.adminName} — not live)`,
      disabled: eng.status !== 'live',
    })),
  ];

  useEffect(() => {
    const id = window.setInterval(() => setTickNow(Date.now()), 1000);
```

with:

```ts
      aiNote: eng.status === 'live' ? `(${eng.adminName})` : `(${eng.adminName} — not live)`,
      disabled: eng.status !== 'live',
    })),
  ].map((opt) =>
    engineStatus?.freeDailyEnabled && engineStatus.freeDailyTier === opt.id
      ? { ...opt, aiNote: `${opt.aiNote} · Free Daily` }
      : opt
  );

  useEffect(() => {
    const id = window.setInterval(() => setTickNow(Date.now()), 1000);
```

**Edit 43** — in `src/components/AdminTranslateCodesTab.tsx` replace this block:

```ts

  return (
    <div className="space-y-6">
      {/* Generate Access Codes Card */}
      <form
        onSubmit={handleGenerate}
```

with:

```ts

  return (
    <div className="space-y-6">
      {/* Free daily key ("Ask Miko for Free Key") ON/OFF switch */}
      <AdminFreeDailyKeyCard onChanged={() => void loadCodes()} />

      {/* Generate Access Codes Card */}
      <form
        onSubmit={handleGenerate}
```


### File: `src/components/AdminApiKeysTab.tsx`

**Edit 44** — in `src/components/AdminApiKeysTab.tsx` replace this block:

```ts
      id: 'translations',
      label: 'AI Translation Engines',
      icon: Globe,
      hint: 'API keys & active models for Gemini (Pro / Lite Pro), DeepL, Groq (Spitze), A2Agent (Bunny), Kira (Poop · Free OFF), and SubQ AI (Nova · Free Daily)',
    },
    { id: 'calling', label: 'Voice Calling & TURN Relay', icon: Globe, hint: 'Metered TURN credentials and usage monitoring keys' },
    { id: 'realtime', label: 'Real-time Messaging', icon: Globe, hint: 'Metered Realtime secret keys and channel IDs' },
```

with:

```ts
      id: 'translations',
      label: 'AI Translation Engines',
      icon: Globe,
      hint: 'API keys & active models for Gemini (Pro / Lite Pro), DeepL, Groq (Spitze), A2Agent (Bunny), Kira (Poop), and SubQ AI (Nova). The free daily engine is chosen in Translate Codes → Free Daily Key',
    },
    { id: 'calling', label: 'Voice Calling & TURN Relay', icon: Globe, hint: 'Metered TURN credentials and usage monitoring keys' },
    { id: 'realtime', label: 'Real-time Messaging', icon: Globe, hint: 'Metered Realtime secret keys and channel IDs' },
```


### File: `src/components/AdminPoopKeyPoolPanel.tsx`

**Edit 45** — in `src/components/AdminPoopKeyPoolPanel.tsx` replace this block:

```ts
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Nova (Free ON)
            </button>
            <button
              type="button"
```

with:

```ts
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Nova
            </button>
            <button
              type="button"
```

**Edit 46** — in `src/components/AdminPoopKeyPoolPanel.tsx` replace this block:

```ts
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Poop (Free OFF)
            </button>
          </div>
          <button
```

with:

```ts
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Poop
            </button>
          </div>
          <button
```


---

## Checks after applying
- `npm run lint` (tsc --noEmit) passes.
- `server/freeDailyPromo.ts` exists. `server/translate.ts` imports it and has `router.get('/free-daily'` and
  `router.put('/free-daily'` in the admin translate router.
- `src/components/AdminTranslateCodesTab.tsx` renders `<AdminFreeDailyKeyCard … />` above the access-code form.
- After publishing:
  - Admin → AI Translate Codes shows the "Free Daily Key (Ask Miko)" card.
  - Press **Turn OFF** while Nova has no tokens; users no longer see "Ask Miko for Free Key".
  - Later choose another engine and press **Turn ON**.
