# P2P Buddy — round 5: admin Save button + animations of other models, wheel safety pause, roaming run / walk animations

Apply this whole document to the project **exactly as written**. It is ONE self-contained update on top of the current code (commit `0c3fa59`, "add per-model animation settings and expanded perch targets").

## What this update does

1. **Admin → Buddy Models → Animations: a clear ✓ Save button.** Changes in the panel (Walking / Running / Sitting selects and every Random / Circle only / Off select) are now a draft: an "Unsaved changes" note appears and the green **✓ Save** button (top right and bottom of the panel) saves them; then "✓ Saved" shows.
2. **"Animations of other models" inside every model's panel.** Choose another model (e.g. Takaoka) in the new box at the bottom: a small preview loads it and lists all of its animations with ▶ Preview, **Use as walking**, **Use as running** (moving animations) and **Add to circle**. One click shares that animation automatically and saves it for this model — e.g. open Nezuko → choose Takaoka → *Run* → **Use as running**. No need to "Share with all" first.
3. **Animation wheel safety pause (phone + PC).** For 0.65 s after the wheel opens, nothing can be picked (the slots look dimmed, then light up). On a phone, lifting the finger with a small wobble never starts an animation — the wheel just stays open so the user can tap a number; slide-and-release still works for a clear slide (more than 26 px) after the pause. On PC, a 4th click right after the triple-click is ignored. The release / click of the gesture that opened the wheel is never treated as a pick.
4. **Walking / running animations roam freely.** When a moving animation (Run, Catwalk, Jog…) is picked from the wheel or plays by itself, it loops while she travels to random spots all over the screen for about 8–10 s (5–8 s when random) — the length of the clip itself (e.g. 0.7 s) never shows. Running animations move at a running speed; the leg speed follows her real on-screen speed within a natural range (0.6×–1.35×, no frantic legs). The same range is now used for the admin's walk / run roles.
5. **Admin changes reach open apps without a restart:** the app re-checks the buddy settings when it comes back to the foreground (at most once a minute) and every 10 minutes. The server also re-reads the animation settings and shared animations from Cloud SQL every 20 s, so a change saved on one server instance appears on all instances.

## Rules for applying

- **No new packages. No database migration.**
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

export interface AdminOtherModel {
  id: string;
  name: string;
  url: string;
}

/**
 * Admin → Buddy Models → "Animations" of one model (the built-in Nezuko too).
 *  - Which clip she uses to WALK, to RUN (hurry to the message box) and to SIT on the spots.
 *  - Per animation: Random + circle (plays now and then on its own AND in the animation wheel),
 *    Circle only (only from the wheel), or Off.
 *  - "Share with all" copies one of this model's own animations to every model.
 *  - "Animations of other models": pick another model, see its animations and use one directly
 *    (e.g. Takaoka's Run as Nezuko's running) — it is shared automatically.
 * Changes are kept as a draft until the admin presses ✓ Save.
 */
export function AdminBuddyAnimationsPanel<T>({
  modelId,
  modelUrl,
  animConfig,
  sharedClips,
  sharedClipsUrl,
  otherModels = [],
  onData,
}: {
  modelId: string;
  modelUrl: string;
  animConfig: BuddyAnimConfig;
  sharedClips: AdminSharedClip[];
  /** Versioned /buddy/shared-clips.json URL ('' = nothing shared yet). */
  sharedClipsUrl: string;
  /** Every other model (incl. the built-in Nezuko) — their animations can be used here. */
  otherModels?: AdminOtherModel[];
  onData: (next: T) => void;
}) {
  const { showToast } = useToast();
  const mateRef = useRef<BuddyMateHandle | null>(null);
  const otherRef = useRef<BuddyMateHandle | null>(null);
  const [emotes, setEmotes] = useState<MateEmoteMeta[] | null>(null);
  const [playing, setPlaying] = useState('');
  const [busy, setBusy] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [cfg, setCfg] = useState<BuddyAnimConfig>(animConfig || {});
  const configKey = JSON.stringify(animConfig || {});
  useEffect(() => {
    if (!dirty) setCfg(animConfig || {});
  }, [configKey]);

  // Animations of another model (picked in the "Animations of other models" box).
  const [otherId, setOtherId] = useState('');
  const [otherEmotes, setOtherEmotes] = useState<MateEmoteMeta[] | null>(null);
  const other = otherModels.find((m) => m.id === otherId) || null;

  const sharedNames = new Set(sharedClips.filter((c) => c.sourceModelId === modelId).map((c) => c.name.toLowerCase()));
  const modeOf = (e: MateEmoteMeta): EmoteMode => cfg.modes?.[e.key] || e.mode;

  /** Changes only touch the draft; ✓ Save writes them. */
  const change = (next: BuddyAnimConfig) => {
    setCfg(next);
    setDirty(true);
    setSaved(false);
  };

  const save = useCallback(
    async (next: BuddyAnimConfig): Promise<boolean> => {
      setSaving(true);
      try {
        onData(
          await adminApiRequest<T>(`/khuljasimsim/buddy-anim-config/${encodeURIComponent(modelId)}`, {
            method: 'PUT',
            body: JSON.stringify({ config: next }),
          })
        );
        setCfg(next);
        setDirty(false);
        setSaved(true);
        return true;
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to save animation settings.', 'error');
        return false;
      } finally {
        setSaving(false);
      }
    },
    [modelId, onData, showToast]
  );

  const play = useCallback((id: string) => {
    setPlaying(id);
    mateRef.current?.applyPose({ ...DEFAULT_BUDDY_POSE }, 'none', `emote:${id}`);
  }, []);
  const playOther = useCallback((id: string) => {
    setPlaying(`o:${id}`);
    otherRef.current?.applyPose({ ...DEFAULT_BUDDY_POSE }, 'none', `emote:${id}`);
  }, []);

  /** Shares one animation of model `srcId` with every model; returns the shared id. */
  const shareClip = async (srcId: string, srcUrl: string, e: MateEmoteMeta): Promise<string | null> => {
    const sameName = (c: AdminSharedClip) =>
      c.sourceModelId === srcId && c.name.toLowerCase() === e.label.trim().slice(0, 40).toLowerCase();
    const existing = sharedClips.find(sameName);
    if (existing) {
      if (!existing.enabled) {
        onData(
          await adminApiRequest<T>(`/khuljasimsim/buddy-shared-clips/${encodeURIComponent(existing.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ enabled: true }),
          })
        );
      }
      return existing.id;
    }
    const { getCachedOwnClips } = await import('../lib/mate/mateAvatar.ts');
    const { packMateClip } = await import('../lib/mate/mateClips.ts');
    const clips = await getCachedOwnClips(srcUrl);
    const clip = clips?.find((c) => c.data.id === e.id);
    if (!clip) throw new Error('Animation is not ready yet — wait for the preview to load.');
    const packed = { ...packMateClip(clip.data), name: clip.name, seated: clip.seated, moveH: clip.moveH };
    const fd = new FormData();
    fd.append('name', clip.name);
    fd.append('clip', new Blob([JSON.stringify(packed)], { type: 'application/json' }), 'clip.json');
    const next = await adminApiRequest<T>(`/khuljasimsim/buddy-models/${encodeURIComponent(srcId)}/share-clip`, {
      method: 'POST',
      body: fd,
    });
    onData(next);
    const list = ((next as unknown as { sharedClips?: AdminSharedClip[] }).sharedClips || []) as AdminSharedClip[];
    return list.find(sameName)?.id || null;
  };

  const share = async (e: MateEmoteMeta) => {
    setBusy(`s:${e.id}`);
    try {
      await shareClip(modelId, modelUrl, e);
      showToast(`"${e.label}" can now be used by every buddy model.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to share this animation.', 'error');
    } finally {
      setBusy('');
    }
  };

  /** Use an animation of another model here: as walking, as running, or just in the circle. */
  const applyFromOther = async (e: MateEmoteMeta, role: 'walk' | 'run' | 'add') => {
    if (!other) return;
    setBusy(`o:${role}:${e.id}`);
    try {
      const id = await shareClip(other.id, other.url, e);
      if (!id) throw new Error('Unable to share this animation.');
      const key = `x:${id}`;
      const next: BuddyAnimConfig =
        role === 'add'
          ? { ...cfg, modes: { ...(cfg.modes || {}), [key]: cfg.modes?.[key] === 'off' ? 'wheel' : cfg.modes?.[key] || 'wheel' } }
          : { ...cfg, [role]: key };
      // Saved right away (the admin pressed a clear action button).
      if (await save(next)) {
        showToast(
          role === 'add'
            ? `"${e.label}" is now in this model's animation circle.`
            : `"${e.label}" (${other.name}) is now used for ${role === 'walk' ? 'walking' : 'running'}.`,
          'success'
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to use this animation.', 'error');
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
          change({ ...cfg, [role]: v || undefined });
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

  const saveBar = (
    <div className="flex items-center gap-2">
      {dirty && !saving && <span className="text-[10px] font-semibold text-amber-600">Unsaved changes</span>}
      {saved && !dirty && (
        <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1">
          <Check className="w-3 h-3" /> Saved
        </span>
      )}
      <button
        type="button"
        className="px-3 py-1.5 rounded-lg bg-[#00A884] text-white text-xs font-bold inline-flex items-center gap-1 disabled:opacity-40"
        disabled={!dirty || saving}
        onClick={() => void save(cfg)}
        title="Save these animation settings"
      >
        <Check className="w-3.5 h-3.5" /> {saving ? 'Saving…' : 'Save'}
      </button>
    </div>
  );

  const usedKeys = new Set([cfg.walk, cfg.run].filter(Boolean) as string[]);
  const sharedIdFor = (srcId: string, label: string) =>
    sharedClips.find((c) => c.sourceModelId === srcId && c.name.toLowerCase() === label.trim().slice(0, 40).toLowerCase())?.id;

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
          {saveBar}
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
                        {usedKeys.has(e.key) ? (cfg.walk === e.key ? ' · walking' : ' · running') : ''}
                      </span>
                    </span>
                    <button type="button" className={btnGhost} onClick={() => play(e.id)} title="Preview">
                      <Play className={`w-3 h-3 ${playing === e.id ? 'text-[#00A884]' : ''}`} />
                    </button>
                    <select
                      className={selectCls}
                      value={mode}
                      aria-label={`${e.label} mode`}
                      onChange={(ev) => change({ ...cfg, modes: { ...(cfg.modes || {}), [e.key]: ev.target.value as EmoteMode } })}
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

        {otherModels.length > 0 && (
          <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-600 p-2.5 space-y-2" data-anim-other>
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide flex-1 min-w-[160px]">
                Animations of other models
              </p>
              <select
                className={selectCls}
                value={otherId}
                aria-label="Take animations from"
                onChange={(ev) => {
                  setOtherId(ev.target.value);
                  setOtherEmotes(null);
                }}
              >
                <option value="">Choose a model…</option>
                {otherModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
            {other && (
              <div className="flex flex-col sm:flex-row gap-2">
                <div className="relative w-full sm:w-[110px] h-[140px] shrink-0 rounded-lg bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div className="absolute bottom-1 left-1/2 -translate-x-1/2" style={{ width: 96, height: 124 }}>
                    <Suspense fallback={null}>
                      <LazyMateBuddy3D
                        key={other.url}
                        ref={otherRef}
                        modelUrl={other.url}
                        onEmotes={(list) => setOtherEmotes(list.filter((x) => x.source === 'own'))}
                      />
                    </Suspense>
                  </div>
                </div>
                <div className="flex-1 min-w-0 space-y-1">
                  {otherEmotes === null && <p className="text-[11px] text-slate-500">Reading {other.name}'s animations…</p>}
                  {otherEmotes !== null && otherEmotes.length === 0 && (
                    <p className="text-[11px] text-slate-500">{other.name} has no usable animations inside.</p>
                  )}
                  {(otherEmotes || []).map((e, i) => {
                    const sid = sharedIdFor(other.id, e.label);
                    const key = sid ? `x:${sid}` : '';
                    const tag = key && cfg.walk === key ? 'walking' : key && cfg.run === key ? 'running' : '';
                    return (
                      <div key={e.id} className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="w-5 text-right tabular-nums text-slate-400">{i + 1}</span>
                        <span className="flex-1 min-w-[110px] truncate text-slate-800 dark:text-slate-100">
                          {e.label}
                          <span className="ml-1 text-[10px] text-slate-500">
                            {e.duration.toFixed(1)}s{e.seated ? ' · sitting' : ''}
                            {e.move > 0 ? ' · moves' : ''}
                            {tag ? ` · ${tag} here` : ''}
                          </span>
                        </span>
                        <button type="button" className={btnGhost} onClick={() => playOther(e.id)} title="Preview">
                          <Play className={`w-3 h-3 ${playing === `o:${e.id}` ? 'text-[#00A884]' : ''}`} />
                        </button>
                        {!e.seated && e.move > 0 && (
                          <>
                            <button
                              type="button"
                              className={btnGhost}
                              disabled={busy !== ''}
                              onClick={() => void applyFromOther(e, 'walk')}
                              title="Use this animation when she walks"
                            >
                              {busy === `o:walk:${e.id}` ? '…' : 'Use as walking'}
                            </button>
                            <button
                              type="button"
                              className={btnGhost}
                              disabled={busy !== ''}
                              onClick={() => void applyFromOther(e, 'run')}
                              title="Use this animation when she hurries"
                            >
                              {busy === `o:run:${e.id}` ? '…' : 'Use as running'}
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          className={btnGhost}
                          disabled={busy !== ''}
                          onClick={() => void applyFromOther(e, 'add')}
                          title="Put this animation in the circle of this model (and every model)"
                        >
                          {sid ? <Check className="w-3 h-3 text-[#00A884]" /> : <Share2 className="w-3 h-3" />}
                          {busy === `o:add:${e.id}` ? '…' : sid ? 'In circle' : 'Add to circle'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-end justify-between gap-2 pt-1">
          <p className="text-[10px] text-slate-500 flex-1 min-w-[200px]">
            <b>Random + circle</b>: plays now and then on its own and is in the user's animation circle (long-press the
            buddy, or triple-click on PC). <b>Circle only</b>: only when the user picks it in the circle. <b>Share with
            all</b> / <b>Animations of other models</b>: every model can use it. Press <b>✓ Save</b> after changing
            something.
          </p>
          {saveBar}
        </div>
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

### `server/buddyModels.ts` (1 edit)

#### Edit B1 — `server/buddyModels.ts`

**FIND:**

````ts
    });
  }
  return hydratePromise;
}
````

**REPLACE WITH:**

````ts
    });
  }
  return hydratePromise.then(() => refreshBuddyLive());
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
    const [cfgs, clipMeta] = await Promise.all([
      pgSelect('SELECT model_id, config, updated_at FROM buddy_anim_configs'),
      pgSelect('SELECT id, updated_at FROM buddy_shared_clips'),
    ]);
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
  })()
    .catch((err) => {
      console.warn('[buddy-models] live sync failed:', err instanceof Error ? err.message : err);
    })
    .finally(() => {
      liveSyncing = null;
    });
  return liveSyncing;
}
````

### `src/lib/buddyModels.ts` (2 edits)

#### Edit B2 — `src/lib/buddyModels.ts`

**FIND:**

````ts
}

/** Selected model URL for the 3D buddy. Syncs with the server once per session (after login). */
export function useSelectedBuddyModelUrl(enabled = true): string {
  const [url, setUrl] = useState<string>(current.url);
````

**REPLACE WITH:**

````ts
}

let lastSyncAt = 0;
let resyncInstalled = false;
/**
 * Admin changes (animation settings, shared animations, model size…) reach open apps without a
 * restart: re-sync when the app comes back to the foreground (at most once a minute) and every
 * 10 minutes while it stays open.
 */
function installBuddyResync(): void {
  if (resyncInstalled || typeof window === 'undefined') return;
  resyncInstalled = true;
  const maybeSync = (minGapMs: number) => {
    if (document.visibilityState !== 'visible' || Date.now() - lastSyncAt < minGapMs) return;
    lastSyncAt = Date.now();
    void fetchBuddyModels().catch(() => undefined);
  };
  document.addEventListener('visibilitychange', () => maybeSync(60_000));
  window.addEventListener('focus', () => maybeSync(60_000));
  window.setInterval(() => maybeSync(9 * 60_000), 10 * 60_000);
}

/** Selected model URL for the 3D buddy. Syncs with the server after login and when the app is reopened. */
export function useSelectedBuddyModelUrl(enabled = true): string {
  const [url, setUrl] = useState<string>(current.url);
````

#### Edit B3 — `src/lib/buddyModels.ts`

**FIND:**

````ts
      // Idle-time sync so it never competes with first paint.
      const run = () => {
        void fetchBuddyModels().catch(() => {
          syncedOnce = false;
        });
      };
      const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
````

**REPLACE WITH:**

````ts
      // Idle-time sync so it never competes with first paint.
      const run = () => {
        lastSyncAt = Date.now();
        void fetchBuddyModels()
          .then(() => installBuddyResync())
          .catch(() => {
            syncedOnce = false;
          });
      };
      const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
````

### `src/components/MateBuddy3D.tsx` (1 edit)

#### Edit B4 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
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
````

**REPLACE WITH:**

````tsx
        if (current) current.action.timeScale = c.speed;
      }
      // Walk / run clips (admin roles, or a walking / running animation picked from the wheel):
      // match the steps to the real on-screen speed, within a natural range (no frantic legs).
      if (current && renderer) {
        const id = current.choice.id;
        const isEmote = behavior.startsWith('emote:');
        const mv =
          id === roles.run && !isEmote
            ? roles.runMove
            : id === roles.walk && !isEmote
              ? roles.walkMove
              : isEmote
                ? emoteMeta.get(id)?.move || 0
                : 0;
        const px = Math.hypot(pose.velX || 0, pose.velY || 0);
        const spriteH = renderer.domElement.clientHeight || 124;
        if (mv > 0.02 && px > 8) {
          const want = THREE.MathUtils.clamp(px / (mv * spriteH), 0.6, 1.35);
          current.action.timeScale += (want - current.action.timeScale) * Math.min(1, dt * 4);
        }
````

### `src/components/P2PBuddyChitanda.tsx` (6 edits)

#### Edit B5 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
  const maxY = Math.max(minY + 12, offsetTop + vh - spriteH - 12);
  return { vw, vh, offsetLeft, offsetTop, minX, maxX, minY, maxY };
}
````

**REPLACE WITH:**

````tsx
  const maxY = Math.max(minY + 12, offsetTop + vh - spriteH - 12);
  return { vw, vh, offsetLeft, offsetTop, minX, maxX, minY, maxY };
}

/**
 * Next spot for a roaming walk / run animation: a random point anywhere on the screen, far enough
 * away (≥ 35 % of the screen) that she really travels, with only a gentle change in height.
 */
function pickRoamTarget(
  s: { x: number; y: number; spriteW: number; spriteH: number; targetX: number; targetY: number },
  fromY: number
): void {
  const b = getViewportBounds(s.spriteW, s.spriteH);
  const spanX = b.maxX - b.minX;
  const minDist = Math.max(90, spanX * 0.35);
  let tx = s.x;
  let ty = fromY;
  for (let i = 0; i < 8; i++) {
    tx = b.minX + Math.random() * spanX;
    ty = Math.max(b.minY, Math.min(b.maxY, fromY + (Math.random() * 2 - 1) * Math.min(220, (b.maxY - b.minY) * 0.4)));
    if (Math.hypot(tx - s.x, ty - s.y) >= minDist) break;
  }
  s.targetX = tx;
  s.targetY = ty;
}
````

#### Edit B6 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
    emoteId: '',
    emoteMove: 0,
    // forward speed (sprite heights / s) of the walk / run clips the admin picked (0 = default)
    walkMove: 0,
````

**REPLACE WITH:**

````tsx
    emoteId: '',
    emoteMove: 0,
    /** On-screen speed (px/s) of a walking / running animation picked from the wheel or the rotation. */
    emoteSpeed: 0,
    // forward speed (sprite heights / s) of the walk / run clips the admin picked (0 = default)
    walkMove: 0,
````

#### Edit B7 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
    s.behavior = next;
    s.stateUntil = Date.now() + durationMs;
    if (next !== 'emote') s.emoteMove = 0;
    if (prev === 'ledgeSit' && next !== 'ledgeSit') s.perchClip = '';
    if ((prev === 'ledgeSit') !== (next === 'ledgeSit')) {
````

**REPLACE WITH:**

````tsx
    s.behavior = next;
    s.stateUntil = Date.now() + durationMs;
    if (next !== 'emote') {
      s.emoteMove = 0;
      s.emoteSpeed = 0;
    }
    if (prev === 'ledgeSit' && next !== 'ledgeSit') s.perchClip = '';
    if ((prev === 'ledgeSit') !== (next === 'ledgeSit')) {
````

#### Edit B8 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
      }
      s.emoteId = meta.id;
      setBehaviorState('emote', durMs);
      if (meta.move > 0.02) {
        // Stroll toward the side with more room, at the clip's own speed (sprite heights / s).
        s.emoteMove = meta.move;
        const goRight = s.x < (bounds.minX + bounds.maxX) / 2;
        s.targetX = goRight ? bounds.maxX : bounds.minX;
        s.targetY = Math.max(bounds.minY, Math.min(bounds.maxY, s.falling ? s.fallTargetY : s.y));
        s.facing = goRight ? 1 : -1;
      }
      return true;
    },
````

**REPLACE WITH:**

````tsx
      }
      s.emoteId = meta.id;
      if (meta.move > 0.02) {
        // Walking / running animations: the clip loops while she roams freely around the screen
        // like her normal walk — how long the clip itself is never shows.
        const runLike = /run|jog|sprint|dash/i.test(meta.label);
        s.emoteMove = meta.move;
        s.emoteSpeed = runLike
          ? Math.max(105, Math.min(155, 1.05 * s.spriteH))
          : Math.max(48, Math.min(95, Math.max(meta.move, 0.42) * s.spriteH));
        setBehaviorState('emote', fromUser ? 8000 + Math.random() * 2500 : 5500 + Math.random() * 2500);
        pickRoamTarget(s, s.falling ? s.fallTargetY : s.y);
        return true;
      }
      setBehaviorState('emote', durMs);
      return true;
    },
````

#### Edit B9 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
              s.facing = s.peekSide === 'left' ? 1 : -1;
            } else if (s.behavior === 'emote') {
              // Reached the edge: turn around and keep strolling until the animation is over.
              const b = getViewportBounds(s.spriteW, s.spriteH);
              s.targetX = s.x > (b.minX + b.maxX) / 2 ? b.minX : b.maxX;
            } else if (now < s.stateUntil - 600) {
              setBehaviorState('idle', 2400);
````

**REPLACE WITH:**

````tsx
              s.facing = s.peekSide === 'left' ? 1 : -1;
            } else if (s.behavior === 'emote') {
              // Reached the spot: keep roaming to another one until the animation time is over.
              pickRoamTarget(s, s.y);
            } else if (now < s.stateUntil - 600) {
              setBehaviorState('idle', 2400);
````

#### Edit B10 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
            const speedCap =
              s.behavior === 'emote'
                ? Math.max(30, Math.min(140, s.emoteMove * s.spriteH))
                : fast && s.runMove > 0
                  ? Math.max(95, Math.min(150, s.runMove * s.spriteH))
````

**REPLACE WITH:**

````tsx
            const speedCap =
              s.behavior === 'emote'
                ? s.emoteSpeed || Math.max(30, Math.min(140, s.emoteMove * s.spriteH))
                : fast && s.runMove > 0
                  ? Math.max(95, Math.min(150, s.runMove * s.spriteH))
````

### `src/components/BuddyEmoteWheel.tsx` (5 edits)

#### Edit B11 — `src/components/BuddyEmoteWheel.tsx`

**FIND:**

````tsx
const SLOTS = 8;
const GAP_DEG = 2.4;

function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
````

**REPLACE WITH:**

````tsx
const SLOTS = 8;
const GAP_DEG = 2.4;
/** Safety pause after opening before a slot can be picked (ms). */
const ARM_MS = 650;
/** How far the finger must slide from where the wheel opened before release-to-pick counts (px). */
const SLIDE_PX = 26;

function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
````

#### Edit B12 — `src/components/BuddyEmoteWheel.tsx`

**FIND:**

````tsx
  const [hover, setHover] = useState<number | null>(null);
  const [shown, setShown] = useState(false);
  const pages = Math.max(1, Math.ceil(items.length / SLOTS));
````

**REPLACE WITH:**

````tsx
  const [hover, setHover] = useState<number | null>(null);
  const [shown, setShown] = useState(false);
  // Short safety pause right after opening: lifting the finger (or a 4th click on PC) must not
  // pick the slot that happens to be under it. Picks only count once the wheel is "armed".
  const [armed, setArmed] = useState(false);
  const armedRef = useRef(false);
  useEffect(() => {
    const id = window.setTimeout(() => {
      armedRef.current = true;
      setArmed(true);
    }, ARM_MS);
    return () => window.clearTimeout(id);
  }, []);
  /** A press that started on the open wheel (not the hold / click that opened it). */
  const downOnWheelRef = useRef(false);
  const pages = Math.max(1, Math.ceil(items.length / SLOTS));
````

#### Edit B13 — `src/components/BuddyEmoteWheel.tsx`

**FIND:**

````tsx
  );

  // Finger still down from the long press: GTA-style slide + release.
  const movedRef = useRef(false);
  useImperativeHandle(
    ref,
    () => ({
      hover(x: number, y: number) {
        const s = slotAt(x, y);
        if (typeof s === 'number') movedRef.current = true;
        setHover(typeof s === 'number' ? s : null);
      },
      release(x: number, y: number) {
        const s = slotAt(x, y);
        if (movedRef.current && typeof s === 'number') pickSlot(s);
        setHover(null);
      },
````

**REPLACE WITH:**

````tsx
  );

  // Finger still down from the long press: GTA-style slide + release. Only a clear slide (well
  // away from where the finger was when the wheel opened), after the safety pause, picks a slot;
  // a small wobble while lifting the finger never does — the wheel just stays open for a tap.
  const movedRef = useRef(false);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  useImperativeHandle(
    ref,
    () => ({
      hover(x: number, y: number) {
        if (!startRef.current) startRef.current = { x, y };
        const s = slotAt(x, y);
        const far = Math.hypot(x - startRef.current.x, y - startRef.current.y) > SLIDE_PX;
        if (typeof s === 'number' && far && armedRef.current) movedRef.current = true;
        setHover(typeof s === 'number' ? s : null);
      },
      release(x: number, y: number) {
        const s = slotAt(x, y);
        if (armedRef.current && movedRef.current && typeof s === 'number') pickSlot(s);
        setHover(null);
      },
````

#### Edit B14 — `src/components/BuddyEmoteWheel.tsx`

**FIND:**

````tsx
        setHover(typeof s === 'number' ? s : null);
      }}
      onPointerUp={(e) => {
        const s = slotAt(e.clientX, e.clientY);
        if (typeof s === 'number') pickSlot(s);
````

**REPLACE WITH:**

````tsx
        setHover(typeof s === 'number' ? s : null);
      }}
      onPointerDown={() => {
        downOnWheelRef.current = armedRef.current;
      }}
      onPointerUp={(e) => {
        // Ignore the release / extra click of the gesture that opened the wheel.
        if (!downOnWheelRef.current || !armedRef.current) return;
        downOnWheelRef.current = false;
        const s = slotAt(e.clientX, e.clientY);
        if (typeof s === 'number') pickSlot(s);
````

#### Edit B15 — `src/components/BuddyEmoteWheel.tsx`

**FIND:**

````tsx
          const active = hover === i && item;
          return (
            <g key={i} opacity={item ? 1 : 0.35}>
              <path
                d={sectorPath(cx, cy, r0, R, a0, a1)}
````

**REPLACE WITH:**

````tsx
          const active = hover === i && item;
          return (
            <g key={i} opacity={item ? (armed ? 1 : 0.55) : 0.35} style={{ transition: 'opacity 160ms ease' }}>
              <path
                d={sectorPath(cx, cy, r0, R, a0, a1)}
````

### `src/components/AdminBuddyModelsTab.tsx` (5 edits)

#### Edit B16 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx

  const modelName = (id: string) => data?.models.find((m) => m.id === id)?.name || id;

  return (
````

**REPLACE WITH:**

````tsx

  const modelName = (id: string) => data?.models.find((m) => m.id === id)?.name || id;
  // Every other model (and the built-in Nezuko): their animations can be used in a model's panel.
  const otherModelsFor = (selfId: string) =>
    [
      { id: 'neziko', name: data?.builtin.name || 'Nezuko', url: data?.builtin.url || '/buddy/neziko.glb' },
      ...(data?.models || []).map((m) => ({ id: m.id, name: m.name, url: m.url })),
    ].filter((m) => m.id !== selfId);

  return (
````

#### Edit B17 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
            <div className="px-4 pb-3">
              <AdminBuddyAnimationsPanel<AdminBuddyPayload>
                key={`neziko|${data?.sharedClipsUrl || ''}`}
                modelId="neziko"
                modelUrl={data?.builtin.url || '/buddy/neziko.glb'}
````

**REPLACE WITH:**

````tsx
            <div className="px-4 pb-3">
              <AdminBuddyAnimationsPanel<AdminBuddyPayload>
                key="neziko"
                modelId="neziko"
                modelUrl={data?.builtin.url || '/buddy/neziko.glb'}
````

#### Edit B18 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
                sharedClips={data?.sharedClips || []}
                sharedClipsUrl={data?.sharedClipsUrl || ''}
                onData={setData}
              />
````

**REPLACE WITH:**

````tsx
                sharedClips={data?.sharedClips || []}
                sharedClipsUrl={data?.sharedClipsUrl || ''}
                otherModels={otherModelsFor('neziko')}
                onData={setData}
              />
````

#### Edit B19 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
              {animModelId === m.id && (
                <AdminBuddyAnimationsPanel<AdminBuddyPayload>
                  key={`${m.url}|${data?.sharedClipsUrl || ''}`}
                  modelId={m.id}
                  modelUrl={m.url}
````

**REPLACE WITH:**

````tsx
              {animModelId === m.id && (
                <AdminBuddyAnimationsPanel<AdminBuddyPayload>
                  key={m.url}
                  modelId={m.id}
                  modelUrl={m.url}
````

#### Edit B20 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
                  sharedClips={data?.sharedClips || []}
                  sharedClipsUrl={data?.sharedClipsUrl || ''}
                  onData={setData}
                />
````

**REPLACE WITH:**

````tsx
                  sharedClips={data?.sharedClips || []}
                  sharedClipsUrl={data?.sharedClipsUrl || ''}
                  otherModels={otherModelsFor(m.id)}
                  onData={setData}
                />
````

---

## Part C — Check after applying

1. `npm run lint` and `npm run build` pass.
2. Admin → Buddy Models → Nezuko → **Animations**: change "Sitting on spots" → "Unsaved changes" appears; press **✓ Save** → "✓ Saved". Reload: the setting stayed.
3. In the same panel, "Animations of other models" → choose **Takaoka** → its animations are listed; on **Run** press **Use as running** → a toast confirms, and "Running (hurry)" shows *Run (shared)*.
4. Phone: long-press the buddy until the wheel opens and lift the finger with a small wobble → the wheel stays open; tap a number → that animation plays. PC: click the buddy 4 times quickly → the wheel opens and nothing plays until a number is clicked.
5. Pick **Run** (or Catwalk) in the wheel: she runs / walks around the screen to different spots for several seconds, looping smoothly.
