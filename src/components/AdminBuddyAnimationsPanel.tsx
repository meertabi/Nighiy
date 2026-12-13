import React, { Suspense, lazy, useCallback, useRef, useState } from 'react';
import { Check, Eye, EyeOff, Play, Share2, Trash2 } from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';
import type { MateEmoteMeta } from '../lib/mate/mateClips.ts';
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

/**
 * Admin → Buddy Models → "Animations" of one model.
 * Lists the animations that came INSIDE the model file (catwalk, dances, sitting…). The admin can
 * preview each one, turn it off for this model, or share it with EVERY model (stored once on the
 * server as a compact humanoid clip and played on all models, including Nezuko).
 */
export function AdminBuddyAnimationsPanel<T>({
  modelId,
  modelUrl,
  hiddenClips,
  sharedClips,
  onSaveHidden,
  onData,
}: {
  modelId: string;
  modelUrl: string;
  hiddenClips: string[];
  sharedClips: AdminSharedClip[];
  onSaveHidden: (names: string[]) => Promise<void>;
  onData: (next: T) => void;
}) {
  const { showToast } = useToast();
  const mateRef = useRef<BuddyMateHandle | null>(null);
  const [emotes, setEmotes] = useState<MateEmoteMeta[] | null>(null);
  const [playing, setPlaying] = useState('');
  const [busy, setBusy] = useState('');

  const own = (emotes || []).filter((e) => e.source === 'own');
  const hidden = new Set(hiddenClips);
  const sharedNames = new Set(sharedClips.filter((c) => c.sourceModelId === modelId).map((c) => c.name.toLowerCase()));

  const play = useCallback((id: string) => {
    setPlaying(id);
    mateRef.current?.applyPose({ ...DEFAULT_BUDDY_POSE }, 'none', `emote:${id}`);
  }, []);

  const toggleHidden = async (name: string) => {
    const next = hidden.has(name) ? hiddenClips.filter((n) => n !== name) : [...hiddenClips, name];
    setBusy(`h:${name}`);
    try {
      await onSaveHidden(next);
    } finally {
      setBusy('');
    }
  };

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
      showToast(`"${clip.name}" is now available on every buddy model.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to share this animation.', 'error');
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="mt-2 w-full rounded-xl border border-slate-200 dark:border-slate-700 p-3 flex flex-col sm:flex-row gap-3">
      <div className="relative w-full sm:w-[150px] h-[190px] shrink-0 rounded-lg bg-gradient-to-b from-[#cfe9e1] to-[#f6f6f6] dark:from-[#16302a] dark:to-[#0B141A] overflow-hidden">
        <div className="absolute bottom-2 left-1/2 -translate-x-1/2" style={{ width: 120, height: 156 }}>
          <Suspense fallback={null}>
            <LazyMateBuddy3D ref={mateRef} modelUrl={modelUrl} onEmotes={(list) => setEmotes(list)} />
          </Suspense>
        </div>
      </div>
      <div className="flex-1 min-w-0 space-y-1.5">
        <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">Animations inside this model</p>
        {emotes === null && <p className="text-[11px] text-slate-500">Reading the model's animations…</p>}
        {emotes !== null && own.length === 0 && (
          <p className="text-[11px] text-slate-500">
            This model has no animations of its own — it uses the shared animation library.
          </p>
        )}
        {own.map((e, i) => {
          const off = hidden.has(e.label);
          const isShared = sharedNames.has(e.label.toLowerCase());
          return (
            <div key={e.id} className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="w-5 text-right tabular-nums text-slate-400">{i + 1}</span>
              <span className={`flex-1 min-w-[110px] truncate ${off ? 'line-through text-slate-400' : 'text-slate-800 dark:text-slate-100'}`}>
                {e.label}
                <span className="ml-1 text-[10px] text-slate-500">
                  {e.duration.toFixed(1)}s{e.seated ? ' · sitting' : ''}
                  {e.move > 0 ? ' · moves' : ''}
                </span>
              </span>
              <button type="button" className={btnGhost} onClick={() => play(e.id)} title="Preview">
                <Play className={`w-3 h-3 ${playing === e.id ? 'text-[#00A884]' : ''}`} />
              </button>
              <button
                type="button"
                className={btnGhost}
                disabled={busy !== ''}
                onClick={() => void toggleHidden(e.label)}
                title={off ? 'Turn this animation back on for this model' : 'Turn this animation off for this model'}
              >
                {off ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                {off ? 'Off' : 'On'}
              </button>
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
            </div>
          );
        })}
        <p className="text-[10px] text-slate-500 pt-1">
          "On" animations play now and then on their own (random rotation) and appear in the user's animation wheel
          (long-press the buddy, or triple-click on PC). "Share with all" makes one available on every model.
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
