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
