# P2P Buddy — round 4: per-model animation settings, Takaoka walk/sit, run for Nezuko, new sitting spots

Apply this whole document to the project **exactly as written**. It is ONE self-contained update on top of the current code (commit `c65a75f`, "add admin-shared buddy animations and emote wheel support").

## What this update does

1. **Animation settings per model (admin).** Admin → Buddy Models → **Animations** (on every model row, and now also on the default **Nezuko** row). After adding a model (upload a .glb **or** paste a link and press Add) its Animations panel opens by itself and lists every animation inside it. Everything is edited right there and **saved automatically** (a small "Saved" tick appears):
   - **Walking** — which animation she uses whenever she walks (Default walk, or any of the model's own / shared animations).
   - **Running (hurry)** — which animation she uses when she hurries (e.g. to the message box). Default = brisk walk, no run.
   - **Sitting on spots** — *Auto* (the model's own sitting animation if it has one, otherwise the default sit) or *Default sit*. Used on the message box, tab bar, titles, search boxes, Edit / Share.
   - Every animation row (model's own, shared from other models, default library) has a mode: **Random + circle** (plays now and then on its own and is in the animation circle/wheel), **Circle only** (only when the user picks it in the wheel) or **Off** (never). Own animations also keep **Share with all**.
   - Defaults (when nothing is set): the model's own animations = Random + circle, except run/jog/sprint ones = Circle only; shared and default-library animations = Circle only.
2. **Walk / run speed matching.** When a moving animation is used for walking or running, her on-screen speed and the animation speed are matched so the feet don't slide.
3. **New sitting spots, only on their own page:** Calls page → the big "Calls" title and the "Search call history" box; Translate page → the big "Translate" title; You / Settings page → the **Edit** and **Share** buttons. She sits there only while that page is open and the element is really visible (never mid-screen). Dropping her near two close spots picks the nearest one.
4. **Settings to set after deploying (admin panel, no code):** Takaoka → Walking = *Catwalk Walk*, Sitting = *Auto* (her own *Sitting Talking*); Takaoka → *Run* → **Share with all**; Nezuko → Running (hurry) = *Run (shared)*.

## Rules for applying

- **No new packages. No manual database migration.** On startup the server creates the table `buddy_anim_configs` automatically (SQLite and Cloud SQL). The older `hidden_clips` setting is merged into the new settings as "Off".
- Do **not** refactor or reformat unrelated code. Keep every other feature, style and text exactly as it is.
- Part A: **replace the whole file** `src/components/AdminBuddyAnimationsPanel.tsx` with exactly the given content.
- Part B: each edit gives a **FIND** block that appears exactly once in the file, and a **REPLACE WITH** block. Apply the edits of a file in the given order, and replace only that text.
- Finally, run `npm run lint` and `npm run build`. Both must pass with zero errors.

---

## Part A — Replace whole file

### Replace the whole file `src/components/AdminBuddyAnimationsPanel.tsx` with:

````tsx
import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Check, Eye, EyeOff, Play, Share2, Trash2 } from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';
import type { BuddyAnimConfig, EmoteMode, MateEmoteMeta } from '../lib/mate/mateClips.ts';
import { DEFAULT_BUDDY_POSE, type BuddyMateHandle } from '../types/buddy.ts';

const LazyMateBuddy3D = lazy(() => import('./MateBuddy3D.tsx'));

export interface AdminSharedClip {
  id: string;
  name: string;
  sourceModelId: string;
  sizeBytes: number;
  enabled: boolean;
  createdAt: string;
}

const btnGhost =
  'px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50';
const selectCls =
  'h-7 px-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B141A] text-[11px] font-semibold text-slate-800 dark:text-slate-100 outline-none max-w-full';

const MODE_LABEL: Record<EmoteMode, string> = {
  random: 'Random + circle',
  wheel: 'Circle only',
  off: 'Off',
};
const SOURCE_LABEL: Record<MateEmoteMeta['source'], string> = {
  own: 'Inside this model',
  shared: 'Shared from other models',
  base: 'Default library',
};

/**
 * Admin → Buddy Models → "Animations" of one model (the built-in Nezuko too).
 *  - Which clip she uses to WALK, to RUN (hurry to the message box) and to SIT on the spots.
 *  - Per animation: Random + circle (plays now and then on its own AND in the animation wheel),
 *    Circle only (only from the wheel), or Off.
 *  - "Share with all" copies one of this model's own animations to every model.
 * Every change is saved right away.
 */
export function AdminBuddyAnimationsPanel<T>({
  modelId,
  modelUrl,
  animConfig,
  sharedClips,
  sharedClipsUrl,
  onData,
}: {
  modelId: string;
  modelUrl: string;
  animConfig: BuddyAnimConfig;
  sharedClips: AdminSharedClip[];
  /** Versioned /buddy/shared-clips.json URL ('' = nothing shared yet). */
  sharedClipsUrl: string;
  onData: (next: T) => void;
}) {
  const { showToast } = useToast();
  const mateRef = useRef<BuddyMateHandle | null>(null);
  const [emotes, setEmotes] = useState<MateEmoteMeta[] | null>(null);
  const [playing, setPlaying] = useState('');
  const [busy, setBusy] = useState('');
  const [saved, setSaved] = useState(false);
  const [cfg, setCfg] = useState<BuddyAnimConfig>(animConfig || {});
  useEffect(() => setCfg(animConfig || {}), [animConfig]);

  const sharedNames = new Set(sharedClips.filter((c) => c.sourceModelId === modelId).map((c) => c.name.toLowerCase()));
  const modeOf = (e: MateEmoteMeta): EmoteMode => cfg.modes?.[e.key] || e.mode;

  const save = useCallback(
    async (next: BuddyAnimConfig) => {
      setCfg(next);
      setSaved(false);
      try {
        onData(
          await adminApiRequest<T>(`/khuljasimsim/buddy-anim-config/${encodeURIComponent(modelId)}`, {
            method: 'PUT',
            body: JSON.stringify({ config: next }),
          })
        );
        setSaved(true);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to save animation settings.', 'error');
      }
    },
    [modelId, onData, showToast]
  );

  const play = useCallback((id: string) => {
    setPlaying(id);
    mateRef.current?.applyPose({ ...DEFAULT_BUDDY_POSE }, 'none', `emote:${id}`);
  }, []);

  const share = async (e: MateEmoteMeta) => {
    setBusy(`s:${e.id}`);
    try {
      const { getCachedOwnClips } = await import('../lib/mate/mateAvatar.ts');
      const { packMateClip } = await import('../lib/mate/mateClips.ts');
      const clips = await getCachedOwnClips(modelUrl);
      const clip = clips?.find((c) => c.data.id === e.id);
      if (!clip) throw new Error('Animation is not ready yet — wait for the preview to load.');
      const packed = { ...packMateClip(clip.data), name: clip.name, seated: clip.seated, moveH: clip.moveH };
      const fd = new FormData();
      fd.append('name', clip.name);
      fd.append('clip', new Blob([JSON.stringify(packed)], { type: 'application/json' }), 'clip.json');
      onData(
        await adminApiRequest<T>(`/khuljasimsim/buddy-models/${encodeURIComponent(modelId)}/share-clip`, {
          method: 'POST',
          body: fd,
        })
      );
      showToast(`"${clip.name}" can now be used by every buddy model.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to share this animation.', 'error');
    } finally {
      setBusy('');
    }
  };

  const all = emotes || [];
  const moving = all.filter((e) => !e.seated);
  const seated = all.filter((e) => e.seated);
  const roleSelect = (
    role: 'walk' | 'run' | 'sit',
    label: string,
    hint: string,
    defaults: Array<[string, string]>,
    options: MateEmoteMeta[]
  ) => (
    <label className="flex flex-col gap-1 text-[11px] text-slate-600 dark:text-slate-300 min-w-0">
      <span className="font-semibold">{label}</span>
      <select
        className={selectCls}
        value={cfg[role] || ''}
        onChange={(ev) => {
          const v = ev.target.value;
          const next = { ...cfg, [role]: v || undefined };
          void save(next);
          const meta = all.find((m) => m.key === v);
          if (meta) play(meta.id);
        }}
      >
        {defaults.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
        {options.map((m) => (
          <option key={m.key} value={m.key}>
            {m.label} ({m.source === 'own' ? 'own' : m.source === 'shared' ? 'shared' : 'default'})
          </option>
        ))}
      </select>
      <span className="text-[10px] text-slate-500">{hint}</span>
    </label>
  );

  return (
    <div className="mt-2 w-full rounded-xl border border-slate-200 dark:border-slate-700 p-3 flex flex-col sm:flex-row gap-3">
      <div className="relative w-full sm:w-[150px] h-[190px] shrink-0 rounded-lg bg-gradient-to-b from-[#cfe9e1] to-[#f6f6f6] dark:from-[#16302a] dark:to-[#0B141A] overflow-hidden">
        <div className="absolute bottom-2 left-1/2 -translate-x-1/2" style={{ width: 120, height: 156 }}>
          <Suspense fallback={null}>
            <LazyMateBuddy3D
              ref={mateRef}
              modelUrl={modelUrl}
              sharedClipsUrl={sharedClipsUrl || undefined}
              onEmotes={(list) => setEmotes(list)}
            />
          </Suspense>
        </div>
      </div>
      <div className="flex-1 min-w-0 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">Animation settings</p>
          {saved && (
            <span className="text-[10px] text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1">
              <Check className="w-3 h-3" /> Saved
            </span>
          )}
        </div>
        {emotes === null && <p className="text-[11px] text-slate-500">Reading the model's animations…</p>}
        {emotes !== null && (
          <div className="grid gap-2 sm:grid-cols-3">
            {roleSelect('walk', 'Walking', 'Used whenever she walks around.', [['', 'Default walk']], moving)}
            {roleSelect(
              'run',
              'Running (hurry)',
              'When she hurries, e.g. to the message box.',
              [['', 'Default (brisk walk, no run)']],
              moving
            )}
            {roleSelect(
              'sit',
              'Sitting on spots',
              'Message box, tab bar, titles, search boxes, Edit / Share.',
              [
                ['', `Auto (${seated.find((m) => m.source === 'own') ? "this model's own sitting" : 'default sit'})`],
                ['lib', 'Default sit'],
              ],
              [...seated, ...moving.filter((m) => m.source === 'own')]
            )}
          </div>
        )}
        {(['own', 'shared', 'base'] as const).map((src) => {
          const rows = all.filter((e) => e.source === src);
          if (!rows.length) return null;
          return (
            <div key={src} className="space-y-1">
              <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">{SOURCE_LABEL[src]}</p>
              {rows.map((e, i) => {
                const mode = modeOf(e);
                const isShared = src === 'own' && sharedNames.has(e.label.toLowerCase());
                return (
                  <div key={e.id} className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="w-5 text-right tabular-nums text-slate-400">{i + 1}</span>
                    <span
                      className={`flex-1 min-w-[110px] truncate ${
                        mode === 'off' ? 'line-through text-slate-400' : 'text-slate-800 dark:text-slate-100'
                      }`}
                    >
                      {e.label}
                      <span className="ml-1 text-[10px] text-slate-500">
                        {e.duration.toFixed(1)}s{e.seated ? ' · sitting' : ''}
                        {e.move > 0 ? ' · moves' : ''}
                      </span>
                    </span>
                    <button type="button" className={btnGhost} onClick={() => play(e.id)} title="Preview">
                      <Play className={`w-3 h-3 ${playing === e.id ? 'text-[#00A884]' : ''}`} />
                    </button>
                    <select
                      className={selectCls}
                      value={mode}
                      aria-label={`${e.label} mode`}
                      onChange={(ev) =>
                        void save({ ...cfg, modes: { ...(cfg.modes || {}), [e.key]: ev.target.value as EmoteMode } })
                      }
                    >
                      {(Object.keys(MODE_LABEL) as EmoteMode[]).map((m) => (
                        <option key={m} value={m}>
                          {MODE_LABEL[m]}
                        </option>
                      ))}
                    </select>
                    {src === 'own' && (
                      <button
                        type="button"
                        className={btnGhost}
                        disabled={busy !== ''}
                        onClick={() => void share(e)}
                        title="Let every buddy model use this animation"
                      >
                        {isShared ? <Check className="w-3 h-3 text-[#00A884]" /> : <Share2 className="w-3 h-3" />}
                        {isShared ? 'Shared' : busy === `s:${e.id}` ? 'Sharing…' : 'Share with all'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
        <p className="text-[10px] text-slate-500 pt-1">
          <b>Random + circle</b>: plays now and then on its own and is in the user's animation circle (long-press the
          buddy, or triple-click on PC). <b>Circle only</b>: only when the user picks it in the circle. <b>Share with
          all</b>: every model can use it (then pick it here for that model, e.g. as Running).
        </p>
      </div>
    </div>
  );
}

/** List of animations shared with every model (enable / disable / delete). */
export function AdminSharedClipsList<T>({
  clips,
  modelName,
  onData,
}: {
  clips: AdminSharedClip[];
  modelName: (id: string) => string;
  onData: (next: T) => void;
}) {
  const { showToast } = useToast();
  const call = async (clip: AdminSharedClip, method: 'PATCH' | 'DELETE') => {
    if (method === 'DELETE' && !window.confirm(`Remove "${clip.name}" from every model?`)) return;
    try {
      onData(
        await adminApiRequest<T>(`/khuljasimsim/buddy-shared-clips/${encodeURIComponent(clip.id)}`, {
          method,
          body: method === 'PATCH' ? JSON.stringify({ enabled: !clip.enabled }) : undefined,
        })
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update this animation.', 'error');
    }
  };
  if (!clips.length) return null;
  return (
    <div className="rounded-xl border border-slate-100 dark:border-slate-800 p-3 space-y-1.5">
      <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">Animations shared with every model</p>
      {clips.map((c) => (
        <div key={c.id} className="flex flex-wrap items-center gap-2 text-xs">
          <span className={`flex-1 min-w-[140px] ${c.enabled ? 'text-slate-800 dark:text-slate-100' : 'text-slate-400 line-through'}`}>
            {c.name}
            <span className="ml-1 text-[10px] text-slate-500">
              from {modelName(c.sourceModelId)} · {Math.max(1, Math.round(c.sizeBytes / 1024))} KB
            </span>
          </span>
          <button type="button" className={btnGhost} onClick={() => void call(c, 'PATCH')}>
            {c.enabled ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
            {c.enabled ? 'On' : 'Off'}
          </button>
          <button type="button" className={`${btnGhost} text-red-600 dark:text-red-400`} onClick={() => void call(c, 'DELETE')}>
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      ))}
    </div>
  );
}
````

---

## Part B — Edits to existing files

### `server/buddyModels.ts` (12 edits)

#### Edit B1 — `server/buddyModels.ts`

**FIND:**

````ts
const MAX_SHARED_CLIP_BYTES = 1_500_000;

function parseNameList(raw: unknown): string[] {
  let list: unknown = raw;
````

**REPLACE WITH:**

````ts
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
````

#### Edit B2 — `server/buddyModels.ts`

**FIND:**

````ts
  unlocked: boolean;
  scale: number;
  /** Names of the model's own animations the admin turned off. */
  hiddenClips: string[];
}
````

**REPLACE WITH:**

````ts
  unlocked: boolean;
  scale: number;
  /** Names of the model's own animations the admin turned off (older setting, also merged into animConfig). */
  hiddenClips: string[];
  /** The admin's animation settings for this model. */
  animConfig: BuddyAnimConfig;
}
````

#### Edit B3 — `server/buddyModels.ts`

**FIND:**

````ts
}
db.exec(`
  CREATE TABLE IF NOT EXISTS buddy_shared_clips (
    id TEXT PRIMARY KEY,
````

**REPLACE WITH:**

````ts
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
````

#### Edit B4 — `server/buddyModels.ts`

**FIND:**

````ts
  await pgDb.execute(
    sql.raw("ALTER TABLE buddy_models ADD COLUMN IF NOT EXISTS hidden_clips text NOT NULL DEFAULT '[]'")
  );
  await pgDb.execute(
````

**REPLACE WITH:**

````ts
  await pgDb.execute(
    sql.raw("ALTER TABLE buddy_models ADD COLUMN IF NOT EXISTS hidden_clips text NOT NULL DEFAULT '[]'")
  );
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_anim_configs (
      model_id text PRIMARY KEY, config text NOT NULL DEFAULT '{}', updated_at text NOT NULL
    );`)
  );
  await pgDb.execute(
````

#### Edit B5 — `server/buddyModels.ts`

**FIND:**

````ts
    hydratePromise = (async () => {
      await ensurePgTables();
      const [models, codes, redemptions, users, sharedClips] = await Promise.all([
        pgSelect('SELECT * FROM buddy_models'),
        pgSelect('SELECT * FROM buddy_redeem_codes'),
````

**REPLACE WITH:**

````ts
    hydratePromise = (async () => {
      await ensurePgTables();
      const [models, codes, redemptions, users, sharedClips, animConfigs] = await Promise.all([
        pgSelect('SELECT * FROM buddy_models'),
        pgSelect('SELECT * FROM buddy_redeem_codes'),
````

#### Edit B6 — `server/buddyModels.ts`

**FIND:**

````ts
        pgSelect('SELECT * FROM buddy_user_models'),
        pgSelect('SELECT * FROM buddy_shared_clips'),
      ]);
      const insClip = db.prepare(
        `INSERT OR REPLACE INTO buddy_shared_clips (id, name, source_model_id, data, size_bytes, enabled, sort_order, created_at, updated_at)
````

**REPLACE WITH:**

````ts
        pgSelect('SELECT * FROM buddy_user_models'),
        pgSelect('SELECT * FROM buddy_shared_clips'),
        pgSelect('SELECT * FROM buddy_anim_configs'),
      ]);
      const insCfg = db.prepare(
        'INSERT OR REPLACE INTO buddy_anim_configs (model_id, config, updated_at) VALUES (?, ?, ?)'
      );
      for (const r of animConfigs) {
        insCfg.run(String(r.model_id), JSON.stringify(cleanAnimConfig(r.config)), String(r.updated_at));
      }
      const insClip = db.prepare(
        `INSERT OR REPLACE INTO buddy_shared_clips (id, name, source_model_id, data, size_bytes, enabled, sort_order, created_at, updated_at)
````

#### Edit B7 — `server/buddyModels.ts`

**FIND:**

````ts
      unlocked: true,
      hiddenClips: [],
    },
  ];
````

**REPLACE WITH:**

````ts
      unlocked: true,
      hiddenClips: [],
      animConfig: getAnimConfig(BUILTIN_MODEL_ID),
    },
  ];
````

#### Edit B8 — `server/buddyModels.ts`

**FIND:**

````ts
      scale: clampScale(r.scale),
      hiddenClips: parseNameList(r.hidden_clips),
    });
  }
````

**REPLACE WITH:**

````ts
      scale: clampScale(r.scale),
      hiddenClips: parseNameList(r.hidden_clips),
      animConfig: getAnimConfig(r.id, r.hidden_clips),
    });
  }
````

#### Edit B9 — `server/buddyModels.ts`

**FIND:**

````ts
    scale: clampScale(r.scale),
    hiddenClips: parseNameList(r.hidden_clips),
    url: modelFileUrl(r),
    createdAt: r.created_at,
````

**REPLACE WITH:**

````ts
    scale: clampScale(r.scale),
    hiddenClips: parseNameList(r.hidden_clips),
    animConfig: getAnimConfig(r.id, r.hidden_clips),
    url: modelFileUrl(r),
    createdAt: r.created_at,
````

#### Edit B10 — `server/buddyModels.ts`

**FIND:**

````ts
  });
  return {
    builtin: { ...BUILTIN_MODEL, isDefault: true, isFree: true },
    models,
    codes,
    sharedClips,
  };
}
````

**REPLACE WITH:**

````ts
  });
  return {
    builtin: { ...BUILTIN_MODEL, isDefault: true, isFree: true, animConfig: getAnimConfig(BUILTIN_MODEL_ID) },
    models,
    codes,
    sharedClips,
    sharedClipsUrl: sharedClipsVersion() ? `/buddy/shared-clips.json?v=${sharedClipsVersion()}` : '',
  };
}
````

#### Edit B11 — `server/buddyModels.ts`

**FIND:**

````ts
  db.prepare('DELETE FROM buddy_models WHERE id = ?').run(id);
  db.prepare('DELETE FROM buddy_model_assets WHERE id = ?').run(id);
  cloudBg(async () => {
    await pgDb!.execute(sql`DELETE FROM buddy_models WHERE id = ${id}`);
    await pgDb!.execute(sql`DELETE FROM buddy_model_assets WHERE id = ${id}`);
  });
  return adminListBuddy();
````

**REPLACE WITH:**

````ts
  db.prepare('DELETE FROM buddy_models WHERE id = ?').run(id);
  db.prepare('DELETE FROM buddy_model_assets WHERE id = ?').run(id);
  db.prepare('DELETE FROM buddy_anim_configs WHERE model_id = ?').run(id);
  cloudBg(async () => {
    await pgDb!.execute(sql`DELETE FROM buddy_models WHERE id = ${id}`);
    await pgDb!.execute(sql`DELETE FROM buddy_model_assets WHERE id = ${id}`);
    await pgDb!.execute(sql`DELETE FROM buddy_anim_configs WHERE model_id = ${id}`);
  });
  return adminListBuddy();
````

#### Edit B12 — `server/buddyModels.ts`

**FIND:**

````ts
  db.prepare('DELETE FROM buddy_redeem_codes WHERE id = ?').run(id);
  cloudBg(() => pgDb!.execute(sql`DELETE FROM buddy_redeem_codes WHERE id = ${id}`));
  return adminListBuddy();
}
````

**REPLACE WITH:**

````ts
  db.prepare('DELETE FROM buddy_redeem_codes WHERE id = ?').run(id);
  cloudBg(() => pgDb!.execute(sql`DELETE FROM buddy_redeem_codes WHERE id = ${id}`));
  return adminListBuddy();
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
  return adminListBuddy();
}
````

### `server/routes.ts` (2 edits)

#### Edit B13 — `server/routes.ts`

**FIND:**

````ts
  selectUserBuddyModel,
  adminShareBuddyClip,
  adminUpdateSharedClip,
  adminDeleteSharedClip,
````

**REPLACE WITH:**

````ts
  selectUserBuddyModel,
  adminShareBuddyClip,
  adminSaveAnimConfig,
  adminUpdateSharedClip,
  adminDeleteSharedClip,
````

#### Edit B14 — `server/routes.ts`

**FIND:**

````ts
  );

  router.patch('/khuljasimsim/buddy-shared-clips/:id', requireAdmin, async (req: AuthedRequest, res) => {
    try {
````

**REPLACE WITH:**

````ts
  );

  // Per-model animation settings (walk / run / sit clips + Random / Circle only / Off per animation).
  router.put('/khuljasimsim/buddy-anim-config/:id', requireAdmin, async (req: AuthedRequest, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      res.json(await adminSaveAnimConfig(String(req.params.id || ''), body.config));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save animation settings.' });
    }
  });

  router.patch('/khuljasimsim/buddy-shared-clips/:id', requireAdmin, async (req: AuthedRequest, res) => {
    try {
````

### `src/lib/mate/mateClips.ts` (3 edits)

#### Edit B15 — `src/lib/mate/mateClips.ts`

**FIND:**

````ts
}

/** A model's own animation (or one the admin shared with every model), with its play hints. */
export interface MateEmoteMeta {
  id: string;
  label: string;
  duration: number;
````

**REPLACE WITH:**

````ts
}

/**
 * How one animation is used on a model (admin → Buddy Models → Animations):
 *  - random: plays now and then on its own (shuffled rotation) AND is in the animation wheel
 *  - wheel:  only when the user picks it in the animation wheel
 *  - off:    never used on this model
 */
export type EmoteMode = 'random' | 'wheel' | 'off';

/**
 * Per-model animation settings saved by the admin. Clip keys: `own:<name>` (the model's own
 * animation), `x:<sharedId>` (shared with every model), or a base library id (e.g. `wave`).
 */
export interface BuddyAnimConfig {
  /** Clip used for walking ('' = the default walk). */
  walk?: string;
  /** Clip used when she hurries, e.g. to the message box ('' = a brisk default walk, no run). */
  run?: string;
  /** Clip used when sitting on a spot ('' = Auto: the model's own sitting animation if it has one; 'lib' = default sit). */
  sit?: string;
  /** Mode per clip key; clips not listed use their default mode. */
  modes?: Record<string, EmoteMode>;
}

/** Default mode of an animation that the admin has not configured yet. */
export function defaultEmoteMode(source: 'own' | 'shared' | 'base', label: string): EmoteMode {
  if (source !== 'own') return 'wheel';
  return /\b(run|running|jog|sprint)\b/i.test(label) ? 'wheel' : 'random';
}

/** Stable key of an animation for BuddyAnimConfig (own clips by name, so re-reading the file keeps settings). */
export function emoteKey(source: 'own' | 'shared' | 'base', id: string, label: string): string {
  return source === 'own' ? `own:${label}` : id;
}

/** A model's own animation (or one the admin shared with every model), with its play hints. */
export interface MateEmoteMeta {
  id: string;
  /** Settings key (see emoteKey). */
  key: string;
  /** How this model uses it (never 'off' in lists given to the buddy). */
  mode: EmoteMode;
  label: string;
  duration: number;
````

#### Edit B16 — `src/lib/mate/mateClips.ts`

**FIND:**

````ts
}

const sharedPromises = new Map<string, Promise<Array<{ data: MateClipData; meta: Omit<MateEmoteMeta, 'move'> & { moveH: number } }>>>();

/** Animations the admin shared with every model (/buddy/shared-clips.json?v=…). Never throws. */
export function loadSharedEmoteClips(
  url: string
): Promise<Array<{ data: MateClipData; meta: Omit<MateEmoteMeta, 'move'> & { moveH: number } }>> {
  if (!url) return Promise.resolve([]);
  let p = sharedPromises.get(url);
````

**REPLACE WITH:**

````ts
}

type SharedEmoteMeta = Omit<MateEmoteMeta, 'move' | 'key' | 'mode' | 'random'> & { moveH: number };
const sharedPromises = new Map<string, Promise<Array<{ data: MateClipData; meta: SharedEmoteMeta }>>>();

/** Animations the admin shared with every model (/buddy/shared-clips.json?v=…). Never throws. */
export function loadSharedEmoteClips(url: string): Promise<Array<{ data: MateClipData; meta: SharedEmoteMeta }>> {
  if (!url) return Promise.resolve([]);
  let p = sharedPromises.get(url);
````

#### Edit B17 — `src/lib/mate/mateClips.ts`

**FIND:**

````ts
            moveH: Number(c.moveH) || 0,
            source: 'shared' as const,
            random: !/\b(run|jog|sprint)/i.test(String(c.name || '')),
          },
        };
````

**REPLACE WITH:**

````ts
            moveH: Number(c.moveH) || 0,
            source: 'shared' as const,
          },
        };
````

### `src/lib/buddyModels.ts` (7 edits)

#### Edit B18 — `src/lib/buddyModels.ts`

**FIND:**

````ts
import { useEffect, useState } from 'react';
import { apiRequest } from './api.ts';

/**
````

**REPLACE WITH:**

````ts
import { useEffect, useState } from 'react';
import { apiRequest } from './api.ts';
import type { BuddyAnimConfig } from './mate/mateClips.ts';

/**
````

#### Edit B19 — `src/lib/buddyModels.ts`

**FIND:**

````ts
  /** Display size set by the admin (1 = default). */
  scale?: number;
  /** Names of the model's own animations the admin turned off. */
  hiddenClips?: string[];
}
````

**REPLACE WITH:**

````ts
  /** Display size set by the admin (1 = default). */
  scale?: number;
  /** The admin's animation settings for this model (walk / run / sit clips, mode per animation). */
  animConfig?: BuddyAnimConfig;
}
````

#### Edit B20 — `src/lib/buddyModels.ts`

**FIND:**

````ts
  name: string;
  scale: number;
  hiddenClips?: string[];
  sharedClipsUrl?: string;
}

function safeNames(v: unknown): string[] {
  return Array.isArray(v) ? v.map(String).slice(0, 200) : [];
}
function safeSharedUrl(v: unknown): string {
````

**REPLACE WITH:**

````ts
  name: string;
  scale: number;
  animConfig?: BuddyAnimConfig;
  sharedClipsUrl?: string;
}

function safeConfig(v: unknown): BuddyAnimConfig {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as BuddyAnimConfig) : {};
}
function safeSharedUrl(v: unknown): string {
````

#### Edit B21 — `src/lib/buddyModels.ts`

**FIND:**

````ts
        name: typeof parsed.name === 'string' ? parsed.name : '',
        scale: safeScale(parsed.scale),
        hiddenClips: safeNames(parsed.hiddenClips),
        sharedClipsUrl: safeSharedUrl(parsed.sharedClipsUrl),
      };
````

**REPLACE WITH:**

````ts
        name: typeof parsed.name === 'string' ? parsed.name : '',
        scale: safeScale(parsed.scale),
        animConfig: safeConfig(parsed.animConfig),
        sharedClipsUrl: safeSharedUrl(parsed.sharedClipsUrl),
      };
````

#### Edit B22 — `src/lib/buddyModels.ts`

**FIND:**

````ts
    next.scale === current.scale &&
    next.name === current.name &&
    (next.hiddenClips || []).join('\n') === (current.hiddenClips || []).join('\n') &&
    (next.sharedClipsUrl || '') === (current.sharedClipsUrl || '')
  ) {
````

**REPLACE WITH:**

````ts
    next.scale === current.scale &&
    next.name === current.name &&
    JSON.stringify(next.animConfig || {}) === JSON.stringify(current.animConfig || {}) &&
    (next.sharedClipsUrl || '') === (current.sharedClipsUrl || '')
  ) {
````

#### Edit B23 — `src/lib/buddyModels.ts`

**FIND:**

````ts
          name: sel.name,
          scale: safeScale(sel.scale),
          hiddenClips: safeNames(sel.hiddenClips),
          sharedClipsUrl,
        }
````

**REPLACE WITH:**

````ts
          name: sel.name,
          scale: safeScale(sel.scale),
          animConfig: safeConfig(sel.animConfig),
          sharedClipsUrl,
        }
````

#### Edit B24 — `src/lib/buddyModels.ts`

**FIND:**

````ts
}

/** Emote settings of the selected model: own animations the admin turned off + shared animations. */
export function useSelectedBuddyEmoteSettings(): { hiddenClips: string[]; sharedClipsUrl: string } {
  const pick = (m: SelectedModel) => ({ hiddenClips: m.hiddenClips || [], sharedClipsUrl: m.sharedClipsUrl || '' });
  const [v, setV] = useState(() => pick(current));
  useEffect(() => {
````

**REPLACE WITH:**

````ts
}

const EMPTY_CONFIG: BuddyAnimConfig = {};

/** Animation settings of the selected model (admin) + the animations shared with every model. */
export function useSelectedBuddyEmoteSettings(): { animConfig: BuddyAnimConfig; sharedClipsUrl: string } {
  const pick = (m: SelectedModel) => ({ animConfig: m.animConfig || EMPTY_CONFIG, sharedClipsUrl: m.sharedClipsUrl || '' });
  const [v, setV] = useState(() => pick(current));
  useEffect(() => {
````

### `src/components/MateBuddy3D.tsx` (10 edits)

#### Edit B25 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
  loadMateClips,
  loadSharedEmoteClips,
  type MateClipData,
  type MateEmoteMeta,
````

**REPLACE WITH:**

````tsx
  loadMateClips,
  loadSharedEmoteClips,
  defaultEmoteMode,
  emoteKey,
  type BuddyAnimConfig,
  type MateClipData,
  type MateEmoteMeta,
````

#### Edit B26 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
  onFallbackRequired?: (reason: string) => void;
  className?: string;
  /** Use the animations embedded in the model file (default true; off for the built-in Nezuko). */
  useOwnClips?: boolean;
  /** Names of the model's own animations the admin turned off. */
  hiddenClips?: string[];
  /** Animations the admin shared with every model (/buddy/shared-clips.json?v=…). */
  sharedClipsUrl?: string;
  /** Full emote list (own → shared → base) once known; play one with behavior `emote:<id>`. */
  onEmotes?: (emotes: MateEmoteMeta[]) => void;
}
````

**REPLACE WITH:**

````tsx
  onFallbackRequired?: (reason: string) => void;
  className?: string;
  /** Use the animations embedded in the model file (default true). */
  useOwnClips?: boolean;
  /** The admin's animation settings for this model (walk / run / sit clips, mode per animation). */
  animConfig?: BuddyAnimConfig;
  /** Animations the admin shared with every model (/buddy/shared-clips.json?v=…). */
  sharedClipsUrl?: string;
  /**
   * Emote list (own → shared → base, 'off' ones left out) once known; play one with behavior
   * `emote:<id>`. `roles` = forward speed (sprite heights / s) of the chosen walk / run clips.
   */
  onEmotes?: (emotes: MateEmoteMeta[], roles: MateRoleInfo) => void;
}

/** Forward speed of the walk / run clips the admin picked for this model (0 = default clip). */
export interface MateRoleInfo {
  walkMove: number;
  runMove: number;
}
````

#### Edit B27 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
    className = '',
    useOwnClips = true,
    hiddenClips,
    sharedClipsUrl = '',
    onEmotes,
````

**REPLACE WITH:**

````tsx
    className = '',
    useOwnClips = true,
    animConfig,
    sharedClipsUrl = '',
    onEmotes,
````

#### Edit B28 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
  const onEmotesRef = useRef(onEmotes);
  onEmotesRef.current = onEmotes;
  const emoteOptsRef = useRef({ useOwnClips, hiddenClips: hiddenClips || [], sharedClipsUrl });
  emoteOptsRef.current = { useOwnClips, hiddenClips: hiddenClips || [], sharedClipsUrl };
  const refreshEmotesRef = useRef<(() => void) | null>(null);
  const hiddenKey = (hiddenClips || []).join('\n');
  useEffect(() => {
    refreshEmotesRef.current?.();
  }, [sharedClipsUrl, hiddenKey, useOwnClips]);
  const lastBadgeRef = useRef<BadgeMode>('none');
````

**REPLACE WITH:**

````tsx
  const onEmotesRef = useRef(onEmotes);
  onEmotesRef.current = onEmotes;
  const emoteOptsRef = useRef({ useOwnClips, animConfig: animConfig || {}, sharedClipsUrl });
  emoteOptsRef.current = { useOwnClips, animConfig: animConfig || {}, sharedClipsUrl };
  const refreshEmotesRef = useRef<(() => void) | null>(null);
  const configKey = JSON.stringify(animConfig || {});
  useEffect(() => {
    refreshEmotesRef.current?.();
  }, [sharedClipsUrl, configKey, useOwnClips]);
  const lastBadgeRef = useRef<BadgeMode>('none');
````

#### Edit B29 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
    let excitedClip = 'danceHipHop';
    let perched = false;
    const PERCH_KEEP = new Set(['wave', 'curious', 'emotion', 'pet', 'excited', 'secret', 'yawn']);
````

**REPLACE WITH:**

````tsx
    let excitedClip = 'danceHipHop';
    let perched = false;
    // Clips the admin chose for walking / hurrying / sitting on this model ('' = default library).
    const roles = { walk: '', run: '', sit: '', walkMove: 0, runMove: 0 };
    const PERCH_KEEP = new Set(['wave', 'curious', 'emotion', 'pet', 'excited', 'secret', 'yawn']);
````

#### Edit B30 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
        return { id: sitEmote, loop: true, speed: 1, fade: 0.45 };
      }
      switch (behavior) {
        case 'walk':
        case 'edgePeek':
          return { id: 'walk', loop: true, speed: 1, fade: 0.25 };
        case 'approachComposer':
          return { id: 'walk', loop: true, speed: 1.45, fade: 0.2 };
        case 'run':
          // No run clip on purpose (it looked wrong on many models) — a quick walk instead.
          return { id: 'walk', loop: true, speed: 1.6, fade: 0.2 };
        case 'climb':
        case 'jump':
````

**REPLACE WITH:**

````tsx
        return { id: sitEmote, loop: true, speed: 1, fade: 0.45 };
      }
      const has = (id: string) => Boolean(id && clipData?.has(id));
      switch (behavior) {
        case 'walk':
        case 'edgePeek':
          return { id: has(roles.walk) ? roles.walk : 'walk', loop: true, speed: 1, fade: 0.25 };
        case 'approachComposer':
        case 'run':
          // The admin's run clip if set; else a brisk walk (the default library has no run on purpose).
          if (has(roles.run)) return { id: roles.run, loop: true, speed: 1, fade: 0.2 };
          if (has(roles.walk)) return { id: roles.walk, loop: true, speed: 1.3, fade: 0.2 };
          return { id: 'walk', loop: true, speed: behavior === 'run' ? 1.6 : 1.45, fade: 0.2 };
        case 'climb':
        case 'jump':
````

#### Edit B31 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
        case 'sit':
        case 'ledgeSit':
          return { id: 'sitIdle', loop: true, speed: badge === 'music' ? 1.6 : 1, fade: 0.35 };
        case 'sleep':
          return { id: 'sitIdle', loop: true, speed: 0.3, fade: 0.6 };
        case 'yawn':
          return { id: 'stretch', loop: false, speed: 1, fade: 0.3 };
````

**REPLACE WITH:**

````tsx
        case 'sit':
        case 'ledgeSit':
          if (has(roles.sit)) return { id: roles.sit, loop: true, speed: 1, fade: 0.4 };
          return { id: 'sitIdle', loop: true, speed: badge === 'music' ? 1.6 : 1, fade: 0.35 };
        case 'sleep':
          return { id: has(roles.sit) ? roles.sit : 'sitIdle', loop: true, speed: 0.3, fade: 0.6 };
        case 'yawn':
          return { id: 'stretch', loop: false, speed: 1, fade: 0.3 };
````

#### Edit B32 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
        const c = choose(behavior, pose, badge, now);
        if (current) current.action.timeScale = c.speed;
      }
````

**REPLACE WITH:**

````tsx
        const c = choose(behavior, pose, badge, now);
        if (current) current.action.timeScale = c.speed;
      }
      // Walk / run clips picked by the admin: match the steps to the real on-screen speed (no sliding).
      if (current && (current.choice.id === roles.walk || current.choice.id === roles.run) && renderer) {
        const mv = current.choice.id === roles.run ? roles.runMove : roles.walkMove;
        const px = Math.hypot(pose.velX || 0, pose.velY || 0);
        const spriteH = renderer.domElement.clientHeight || 124;
        if (mv > 0.02 && px > 8) {
          const want = THREE.MathUtils.clamp(px / (mv * spriteH), 0.6, 1.8);
          current.action.timeScale += (want - current.action.timeScale) * Math.min(1, dt * 4);
        }
      }
````

#### Edit B33 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
          ]).then(([own, shared]) => {
            if (disposed || job !== emoteJob || !clipData) return;
            const list: MateEmoteMeta[] = [];
            const hidden = new Set(emoteOptsRef.current.hiddenClips);
            // No running on the buddy (walk only) — run / sprint clips are never offered.
            const NO_RUN = /\b(run|running|sprint)\b/i;
            own.forEach((c) => {
              clipData!.set(c.data.id, c.data);
              if (hidden.has(c.name) || NO_RUN.test(c.name)) return;
              list.push({
                id: c.data.id,
                label: c.name,
````

**REPLACE WITH:**

````tsx
          ]).then(([own, shared]) => {
            if (disposed || job !== emoteJob || !clipData) return;
            const cfg = emoteOptsRef.current.animConfig;
            const all: MateEmoteMeta[] = [];
            const add = (m: Omit<MateEmoteMeta, 'key' | 'mode' | 'random'>) => {
              const key = emoteKey(m.source, m.id, m.label);
              const mode = cfg.modes?.[key] || defaultEmoteMode(m.source, m.label);
              all.push({ ...m, key, mode: mode === 'off' ? 'off' : mode, random: mode === 'random' });
            };
            own.forEach((c) => {
              clipData!.set(c.data.id, c.data);
              add({
                id: c.data.id,
                label: c.name,
````

#### Edit B34 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
                move: moveFor(c.name, c.moveH),
                source: 'own',
                random: !/\bjog/i.test(c.name),
              });
            });
            const ownNames = new Set(own.map((c) => c.name.toLowerCase()));
            shared.forEach(({ data, meta }) => {
              // The model that shared it already has this animation as its own.
              if (ownNames.has(meta.label.toLowerCase()) || NO_RUN.test(meta.label)) return;
              clipData!.set(data.id, data);
              const { moveH, ...rest } = meta;
              list.push({ ...rest, move: moveFor(rest.label, moveH) });
            });
            BASE_EMOTES.forEach(([id, label]) => {
              const d = clipData!.get(id);
              if (d) list.push({ id, label, duration: d.duration, seated: false, move: 0, source: 'base', random: false });
            });
            emoteMeta.clear();
            list.forEach((m) => emoteMeta.set(m.id, m));
            onEmotesRef.current?.(list);
          });
        };
````

**REPLACE WITH:**

````tsx
                move: moveFor(c.name, c.moveH),
                source: 'own',
              });
            });
            shared.forEach(({ data, meta }) => {
              // The model that shared it already has this exact animation as its own.
              if (own.some((c) => c.name === meta.label && Math.abs(c.data.duration - meta.duration) < 0.06)) return;
              clipData!.set(data.id, data);
              const { moveH, ...rest } = meta;
              add({ ...rest, move: moveFor(rest.label, moveH) });
            });
            BASE_EMOTES.forEach(([id, label]) => {
              const d = clipData!.get(id);
              if (d) add({ id, label, duration: d.duration, seated: false, move: 0, source: 'base' });
            });
            // Walk / run / sit clips (config stores keys; '' = default, sit '' = Auto).
            const byKey = (key: string | undefined) => (key ? all.find((m) => m.key === key) : undefined);
            const walk = byKey(cfg.walk);
            const run = byKey(cfg.run);
            const sitAuto = !cfg.sit ? all.find((m) => m.source === 'own' && m.seated && m.mode !== 'off') : undefined;
            const sit = cfg.sit === 'lib' ? undefined : byKey(cfg.sit) || sitAuto;
            roles.walk = walk?.id || '';
            roles.run = run?.id || '';
            roles.sit = sit?.id || '';
            // Speed of a walk clip that walks on the spot: a calm default stroll.
            roles.walkMove = walk ? walk.move || 0.3 : 0;
            roles.runMove = run ? Math.max(run.move, 0.45) : 0;
            lastBehavior = ''; // re-pick the current clip with the new settings
            const list = all.filter((m) => m.mode !== 'off');
            emoteMeta.clear();
            list.forEach((m) => emoteMeta.set(m.id, m));
            onEmotesRef.current?.(list, { walkMove: roles.walkMove, runMove: roles.runMove });
          });
        };
````

### `src/components/P2PBuddyChitanda.tsx` (10 edits)

#### Edit B35 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
} from '../lib/buddyModels.ts';
import type { MateEmoteMeta } from '../lib/mate/mateClips.ts';
import BuddyEmoteWheel, { type EmoteWheelHandle } from './BuddyEmoteWheel.tsx';
import { useCalls } from '../context/CallContext.tsx';
````

**REPLACE WITH:**

````tsx
} from '../lib/buddyModels.ts';
import type { MateEmoteMeta } from '../lib/mate/mateClips.ts';
import type { MateRoleInfo } from './MateBuddy3D.tsx';
import BuddyEmoteWheel, { type EmoteWheelHandle } from './BuddyEmoteWheel.tsx';
import { useCalls } from '../context/CallContext.tsx';
````

#### Edit B36 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx

/**
 * The ONLY places the buddy sits (never in the middle of the screen):
 *  - composer: the top line of the chat message box
 *  - dock:     the top edge of the bottom tab bar (Translate / Calls / Chats / You)
 *  - title:    on top of the big "Chats" heading
 *  - search:   the top edge of the "Search chats or messages" box
 */
type PerchKind = 'composer' | 'dock' | 'title' | 'search';
const PERCH_KINDS: PerchKind[] = ['composer', 'dock', 'title', 'search'];
interface PerchGeometry {
  perchX: number;
````

**REPLACE WITH:**

````tsx

/**
 * The ONLY places the buddy sits (never in the middle of the screen). A spot is used only while
 * its page is open and it is really visible:
 *  - composer:       the top line of the chat message box
 *  - dock:           the top edge of the bottom tab bar (Translate / Calls / Chats / You)
 *  - title:          on top of the big "Chats" heading
 *  - search:         the top edge of the "Search chats or messages" box
 *  - callsTitle:     on top of the big "Calls" heading (Calls tab)
 *  - callsSearch:    the top edge of the "Search call history" box (Calls tab)
 *  - translateTitle: on top of the big "Translate" heading (Translate tab)
 *  - meEdit/meShare: on top of the "Edit" / "Share" buttons (You tab)
 */
type PerchKind =
  | 'composer'
  | 'dock'
  | 'title'
  | 'search'
  | 'callsTitle'
  | 'callsSearch'
  | 'translateTitle'
  | 'meEdit'
  | 'meShare';
const PERCH_KINDS: PerchKind[] = [
  'composer',
  'dock',
  'title',
  'search',
  'callsTitle',
  'callsSearch',
  'translateTitle',
  'meEdit',
  'meShare',
];
/** data-buddy-perch markers of the extra spots (set on those elements in the pages). */
const PERCH_MARKERS: Partial<Record<PerchKind, string>> = {
  callsTitle: 'calls-title',
  callsSearch: 'calls-search',
  translateTitle: 'translate-title',
  meEdit: 'me-edit',
  meShare: 'me-share',
};
const TITLE_PERCHES = new Set<PerchKind>(['title', 'callsTitle', 'translateTitle']);
interface PerchGeometry {
  perchX: number;
````

#### Edit B37 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
  // Seated animation picked from the wheel: played once the buddy sits on the perch it walks to.
  const pendingPerchClipRef = useRef('');
  const handleEmotes = useCallback((list: MateEmoteMeta[]) => {
    emotesRef.current = list;
    emotePlaylistRef.current = [];
  }, []);
  const [failedModelUrl, setFailedModelUrl] = useState<string | null>(null);
````

**REPLACE WITH:**

````tsx
  // Seated animation picked from the wheel: played once the buddy sits on the perch it walks to.
  const pendingPerchClipRef = useRef('');
  const handleEmotes = useCallback((list: MateEmoteMeta[], roles?: MateRoleInfo) => {
    emotesRef.current = list;
    emotePlaylistRef.current = [];
    simRef.current.walkMove = roles?.walkMove || 0;
    simRef.current.runMove = roles?.runMove || 0;
  }, []);
  const [failedModelUrl, setFailedModelUrl] = useState<string | null>(null);
````

#### Edit B38 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
    emotesRef.current = [];
    emotePlaylistRef.current = [];
    pendingPerchClipRef.current = '';
    setWheel(null);
````

**REPLACE WITH:**

````tsx
    emotesRef.current = [];
    emotePlaylistRef.current = [];
    simRef.current.walkMove = 0;
    simRef.current.runMove = 0;
    pendingPerchClipRef.current = '';
    setWheel(null);
````

#### Edit B39 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
    emoteId: '',
    emoteMove: 0,
    perchClip: '',
    dragTiltDeg: 0,
````

**REPLACE WITH:**

````tsx
    emoteId: '',
    emoteMove: 0,
    // forward speed (sprite heights / s) of the walk / run clips the admin picked (0 = default)
    walkMove: 0,
    runMove: 0,
    perchClip: '',
    dragTiltDeg: 0,
````

#### Edit B40 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
        right = r.right;
        perchX = r.left + 6 + s.perchFrac * Math.max(0, r.width - 12 - s.spriteW);
      } else {
        const h1s = document.querySelectorAll('h1');
        for (const h of Array.from(h1s)) {
          if ((h.textContent || '').trim() !== 'Chats') continue;
          const range = document.createRange();
          range.selectNodeContents(h);
````

**REPLACE WITH:**

````tsx
        right = r.right;
        perchX = r.left + 6 + s.perchFrac * Math.max(0, r.width - 12 - s.spriteW);
      } else if (TITLE_PERCHES.has(kind)) {
        const marker = PERCH_MARKERS[kind];
        const candidates = marker
          ? Array.from(document.querySelectorAll(`[data-buddy-perch="${marker}"]`))
          : Array.from(document.querySelectorAll('h1')).filter((h) => (h.textContent || '').trim() === 'Chats');
        for (const h of candidates) {
          const range = document.createRange();
          range.selectNodeContents(h);
````

#### Edit B41 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
          if (r.width < 20 || r.height < 16) continue;
          el = h;
          // sits on top of the letters of the word "Chats" (lowercase letter tops)
          line = r.top + r.height * 0.38;
          left = r.left;
          right = r.right;
          perchX = r.left + r.width / 2 - s.spriteW / 2;
          break;
        }
````

**REPLACE WITH:**

````tsx
          if (r.width < 20 || r.height < 16) continue;
          el = h;
          // sits on top of the letters of the big title (lowercase letter tops)
          line = r.top + r.height * 0.38;
          left = r.left;
          right = r.right;
          perchX = r.left + r.width / 2 - s.spriteW / 2;
          break;
        }
        if (!el) return null;
      } else {
        // Boxes / buttons marked with data-buddy-perch (call search, Edit, Share): sits on the top edge.
        const marker = PERCH_MARKERS[kind];
        if (!marker) return null;
        for (const cand of Array.from(document.querySelectorAll(`[data-buddy-perch="${marker}"]`))) {
          const r = cand.getBoundingClientRect();
          if (r.width < 40 || r.height < 20) continue;
          el = cand;
          line = r.top;
          left = r.left;
          right = r.right;
          perchX =
            r.width > s.spriteW + 24
              ? r.left + 6 + s.perchFrac * Math.max(0, r.width - 12 - s.spriteW)
              : r.left + r.width / 2 - s.spriteW / 2;
          break;
        }
````

#### Edit B42 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
              s.turnPauseUntil = now + 85;
            }
            const speedCap =
              s.behavior === 'emote'
                ? Math.max(30, Math.min(140, s.emoteMove * s.spriteH))
                : s.behavior === 'run'
                  ? 130
                  : s.behavior === 'approachComposer'
                    ? 128
                    : 74;
            const slowFactor = s.behavior === 'emote' ? 1 : Math.min(1, dist / 28);
            const targetVx = now < s.turnPauseUntil ? 0 : (dx / dist) * speedCap * slowFactor;
````

**REPLACE WITH:**

````tsx
              s.turnPauseUntil = now + 85;
            }
            const fast = s.behavior === 'run' || s.behavior === 'approachComposer';
            const speedCap =
              s.behavior === 'emote'
                ? Math.max(30, Math.min(140, s.emoteMove * s.spriteH))
                : fast && s.runMove > 0
                  ? Math.max(95, Math.min(150, s.runMove * s.spriteH))
                  : fast
                    ? s.behavior === 'run'
                      ? 130
                      : 128
                    : s.walkMove > 0
                      ? Math.max(38, Math.min(90, s.walkMove * s.spriteH))
                      : 74;
            const slowFactor = s.behavior === 'emote' ? 1 : Math.min(1, dist / 28);
            const targetVx = now < s.turnPauseUntil ? 0 : (dx / dist) * speedCap * slowFactor;
````

#### Edit B43 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      // Dropped on a perch (chat box, tab bar, "Chats" title, search box) → sit there.
      for (const kind of PERCH_KINDS) {
        const width0 = getPerchGeometry(kind, true);
        if (!width0) continue;
        const reachableY = Math.max(bounds.minY, Math.min(bounds.maxY, width0.perchY));
        if (Math.abs(s.y - reachableY) >= 42 || s.x + s.spriteW * 0.5 < width0.left || s.x + s.spriteW * 0.5 > width0.right) continue;
        const span = Math.max(1, width0.right - width0.left - 16 - s.spriteW);
        s.perchFrac = Math.max(0, Math.min(1, (s.x - width0.left - 8) / span));
````

**REPLACE WITH:**

````tsx
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      // Dropped on a perch (chat box, tab bar, "Chats" title, search box) → sit there.
      // (spots can be close together, e.g. the "Calls" title and the search box under it → nearest one wins)
      const dropCands: { kind: PerchKind; dist: number; width0: NonNullable<ReturnType<typeof getPerchGeometry>> }[] = [];
      for (const kind of PERCH_KINDS) {
        const width0 = getPerchGeometry(kind, true);
        if (!width0) continue;
        const reachableY = Math.max(bounds.minY, Math.min(bounds.maxY, width0.perchY));
        // (near the top the sprite is clamped while dragging, so ties are broken by where the finger is)
        const dist = Math.abs(s.y - reachableY) + Math.abs(e.clientY - (width0.perchY + s.spriteH * 0.55)) * 0.01;
        if (Math.abs(s.y - reachableY) >= 42 || s.x + s.spriteW * 0.5 < width0.left || s.x + s.spriteW * 0.5 > width0.right) continue;
        dropCands.push({ kind, dist, width0 });
      }
      dropCands.sort((a, b) => a.dist - b.dist);
      for (const { kind, width0 } of dropCands) {
        const span = Math.max(1, width0.right - width0.left - 16 - s.spriteW);
        s.perchFrac = Math.max(0, Math.min(1, (s.x - width0.left - 8) / span));
````

#### Edit B44 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
                    }}
                    onFallbackRequired={handleMateFailure}
                    hiddenClips={emoteSettings.hiddenClips}
                    sharedClipsUrl={emoteSettings.sharedClipsUrl || undefined}
                    onEmotes={handleEmotes}
````

**REPLACE WITH:**

````tsx
                    }}
                    onFallbackRequired={handleMateFailure}
                    animConfig={emoteSettings.animConfig}
                    sharedClipsUrl={emoteSettings.sharedClipsUrl || undefined}
                    onEmotes={handleEmotes}
````

### `src/components/AdminBuddyModelsTab.tsx` (6 edits)

#### Edit B45 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
import { useToast } from '../context/ToastContext.tsx';
import { AdminBuddyAnimationsPanel, AdminSharedClipsList, type AdminSharedClip } from './AdminBuddyAnimationsPanel.tsx';

// Live preview of the picked model (lazy: the 3D engine loads only when the admin picks a file).
````

**REPLACE WITH:**

````tsx
import { useToast } from '../context/ToastContext.tsx';
import { AdminBuddyAnimationsPanel, AdminSharedClipsList, type AdminSharedClip } from './AdminBuddyAnimationsPanel.tsx';
import type { BuddyAnimConfig } from '../lib/mate/mateClips.ts';

// Live preview of the picked model (lazy: the 3D engine loads only when the admin picks a file).
````

#### Edit B46 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
  scale?: number;
  hiddenClips?: string[];
  url: string;
  createdAt: string;
````

**REPLACE WITH:**

````tsx
  scale?: number;
  hiddenClips?: string[];
  animConfig?: BuddyAnimConfig;
  url: string;
  createdAt: string;
````

#### Edit B47 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx

interface AdminBuddyPayload {
  builtin: { id: string; name: string; sizeBytes: number };
  models: AdminBuddyModel[];
  codes: AdminBuddyCode[];
  sharedClips?: AdminSharedClip[];
}
````

**REPLACE WITH:**

````tsx

interface AdminBuddyPayload {
  builtin: { id: string; name: string; sizeBytes: number; url?: string; animConfig?: BuddyAnimConfig };
  models: AdminBuddyModel[];
  codes: AdminBuddyCode[];
  sharedClips?: AdminSharedClip[];
  sharedClipsUrl?: string;
}
````

#### Edit B48 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
      else fd.append('sourceUrl', sourceUrl.trim());
      const next = await adminApiRequest<AdminBuddyPayload>('/khuljasimsim/buddy-models', { method: 'POST', body: fd });
      setData(next);
      setName('');
````

**REPLACE WITH:**

````tsx
      else fd.append('sourceUrl', sourceUrl.trim());
      const next = await adminApiRequest<AdminBuddyPayload>('/khuljasimsim/buddy-models', { method: 'POST', body: fd });
      // Open the new model's animation settings right away.
      const before = new Set((data?.models || []).map((x) => x.id));
      const added = next.models.find((x) => !before.has(x.id));
      if (added) setAnimModelId(added.id);
      setData(next);
      setName('');
````

#### Edit B49 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
              Default · Free for all
            </span>
          </div>
          {(data?.models || []).map((m) => (
            <div key={m.id} className="px-4 py-3 flex flex-wrap items-center gap-3 text-sm">
````

**REPLACE WITH:**

````tsx
              Default · Free for all
            </span>
            <button
              type="button"
              className={btnGhost}
              onClick={() => setAnimModelId((cur) => (cur === 'neziko' ? null : 'neziko'))}
              title="Animations of Nezuko: walking / running / sitting clips, random or circle only"
            >
              <Film className="w-3.5 h-3.5" /> Animations
            </button>
          </div>
          {animModelId === 'neziko' && (
            <div className="px-4 pb-3">
              <AdminBuddyAnimationsPanel<AdminBuddyPayload>
                key={`neziko|${data?.sharedClipsUrl || ''}`}
                modelId="neziko"
                modelUrl={data?.builtin.url || '/buddy/neziko.glb'}
                animConfig={data?.builtin.animConfig || {}}
                sharedClips={data?.sharedClips || []}
                sharedClipsUrl={data?.sharedClipsUrl || ''}
                onData={setData}
              />
            </div>
          )}
          {(data?.models || []).map((m) => (
            <div key={m.id} className="px-4 py-3 flex flex-wrap items-center gap-3 text-sm">
````

#### Edit B50 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
              {animModelId === m.id && (
                <AdminBuddyAnimationsPanel<AdminBuddyPayload>
                  key={m.url}
                  modelId={m.id}
                  modelUrl={m.url}
                  hiddenClips={m.hiddenClips || []}
                  sharedClips={data?.sharedClips || []}
                  onSaveHidden={(names) => patchModel(m.id, { hiddenClips: JSON.stringify(names) })}
                  onData={setData}
                />
````

**REPLACE WITH:**

````tsx
              {animModelId === m.id && (
                <AdminBuddyAnimationsPanel<AdminBuddyPayload>
                  key={`${m.url}|${data?.sharedClipsUrl || ''}`}
                  modelId={m.id}
                  modelUrl={m.url}
                  animConfig={m.animConfig || {}}
                  sharedClips={data?.sharedClips || []}
                  sharedClipsUrl={data?.sharedClipsUrl || ''}
                  onData={setData}
                />
````

### `src/components/ChatWorkspace.tsx` (2 edits)

#### Edit B51 — `src/components/ChatWorkspace.tsx`

**FIND:**

````tsx
              >
                <div className="px-4 pt-1 pb-3 space-y-3">
                  <h1 className="text-[32px] leading-tight font-display font-bold tracking-tight text-slate-900 dark:text-white">
                    Calls
                  </h1>
````

**REPLACE WITH:**

````tsx
              >
                <div className="px-4 pt-1 pb-3 space-y-3">
                  <h1
                    data-buddy-perch="calls-title"
                    className="text-[32px] leading-tight font-display font-bold tracking-tight text-slate-900 dark:text-white"
                  >
                    Calls
                  </h1>
````

#### Edit B52 — `src/components/ChatWorkspace.tsx`

**FIND:**

````tsx
                      onChange={(e) => setConvSearch(e.target.value)}
                      placeholder="Search call history..."
                      className="w-full pl-10 pr-8 py-2 text-sm rounded-full bg-black/[0.06] dark:bg-zinc-900 text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#21C063]"
                    />
````

**REPLACE WITH:**

````tsx
                      onChange={(e) => setConvSearch(e.target.value)}
                      placeholder="Search call history..."
                      data-buddy-perch="calls-search"
                      className="w-full pl-10 pr-8 py-2 text-sm rounded-full bg-black/[0.06] dark:bg-zinc-900 text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#21C063]"
                    />
````

### `src/components/AITranslateStudio.tsx` (1 edit)

#### Edit B53 — `src/components/AITranslateStudio.tsx`

**FIND:**

````tsx
        {/* Mobile Large iOS Title Row (paired cleanly with ChatWorkspace top bar) */}
        <div className="md:hidden px-0.5 pt-0.5 flex items-center justify-between gap-3">
          <h1 className="text-[32px] leading-tight font-display font-bold tracking-tight text-slate-900 dark:text-white">
            Translate
          </h1>
````

**REPLACE WITH:**

````tsx
        {/* Mobile Large iOS Title Row (paired cleanly with ChatWorkspace top bar) */}
        <div className="md:hidden px-0.5 pt-0.5 flex items-center justify-between gap-3">
          <h1
            data-buddy-perch="translate-title"
            className="text-[32px] leading-tight font-display font-bold tracking-tight text-slate-900 dark:text-white"
          >
            Translate
          </h1>
````

### `src/components/IosYouTab.tsx` (2 edits)

#### Edit B54 — `src/components/IosYouTab.tsx`

**FIND:**

````tsx
                <button
                  type="button"
                  onClick={() => onSetInProfileEditView(true)}
                  className="px-5 py-2 rounded-full ios-glass-btn text-sm font-semibold text-slate-900 dark:text-white inline-flex items-center gap-2 active:scale-95 transition-transform min-h-[40px]"
````

**REPLACE WITH:**

````tsx
                <button
                  type="button"
                  data-buddy-perch="me-edit"
                  onClick={() => onSetInProfileEditView(true)}
                  className="px-5 py-2 rounded-full ios-glass-btn text-sm font-semibold text-slate-900 dark:text-white inline-flex items-center gap-2 active:scale-95 transition-transform min-h-[40px]"
````

#### Edit B55 — `src/components/IosYouTab.tsx`

**FIND:**

````tsx
                  <button
                    type="button"
                    onClick={onShareProfile}
                    className="px-5 py-2 rounded-full ios-glass-btn text-sm font-semibold text-slate-900 dark:text-white inline-flex items-center gap-2 active:scale-95 transition-transform min-h-[40px]"
````

**REPLACE WITH:**

````tsx
                  <button
                    type="button"
                    data-buddy-perch="me-share"
                    onClick={onShareProfile}
                    className="px-5 py-2 rounded-full ios-glass-btn text-sm font-semibold text-slate-900 dark:text-white inline-flex items-center gap-2 active:scale-95 transition-transform min-h-[40px]"
````

---

## Part C — Check after applying

1. `npm run lint` and `npm run build` pass.
2. Admin → Buddy Models → Takaoka → **Animations**: the list of her own animations appears with a mode select on each row. Set Walking = Catwalk Walk; it shows "Saved". Reload the page: the setting is still there.
3. On Takaoka's *Run* row press **Share with all**. Open Nezuko's **Animations**: *Run* appears under "Shared from other models"; set Running (hurry) = Run (shared).
4. As a user with Takaoka: she catwalks when walking around, and on the message box / tab bar she sits with her own *Sitting Talking*.
5. Open the Calls page: she can sit on the "Calls" title and on the "Search call history" box; Translate page: on the "Translate" title; You page: on Edit / Share. These spots are never used while another page is open.
6. Set a row to **Off**: that animation never plays and is not in the wheel. **Circle only**: it is in the wheel but never plays by itself.
