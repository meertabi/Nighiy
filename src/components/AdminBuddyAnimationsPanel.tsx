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
