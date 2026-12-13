import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Check, Eye, EyeOff, Mic, Play, Plus, Share2, Square, Trash2 } from 'lucide-react';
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

/** A voice line (admin list): plays with one animation of a model, or on tap (key 'tap'). */
export interface AdminBuddyVoice {
  id: string;
  modelId: string;
  key: string;
  name: string;
  sizeBytes: number;
  url: string;
  createdAt: string;
}

export interface AdminVoicePack {
  id: string;
  label: string;
}

const TAP_KEY = 'tap';
let previewAudio: HTMLAudioElement | null = null;

/**
 * Voice lines of one animation (or the 'tap' lines): list, preview, delete, add (mp3 / m4a / ogg /
 * wav, max 3 MB). Saved right away (not part of the ✓ Save draft).
 */
function VoiceLines<T>({
  modelId,
  voiceKey,
  voices,
  onData,
  compact = false,
}: {
  modelId: string;
  voiceKey: string;
  voices: AdminBuddyVoice[];
  onData: (next: T) => void;
  compact?: boolean;
}) {
  const { showToast } = useToast();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(!compact);
  const [busy, setBusy] = useState(false);
  const [playingId, setPlayingId] = useState('');
  const mine = voices.filter((v) => v.key === voiceKey);

  const preview = (v: AdminBuddyVoice) => {
    if (previewAudio) previewAudio.pause();
    if (playingId === v.id) {
      setPlayingId('');
      return;
    }
    previewAudio = new Audio(v.url);
    previewAudio.onended = () => setPlayingId('');
    void previewAudio.play().catch(() => setPlayingId(''));
    setPlayingId(v.id);
  };
  const add = async (file: File) => {
    if (file.size > 3 * 1024 * 1024) {
      showToast('Voice file is too big (max 3 MB). Cut it shorter.', 'error');
      return;
    }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('modelId', modelId);
      fd.append('key', voiceKey);
      fd.append('name', file.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 60));
      fd.append('audio', file, file.name);
      onData(await adminApiRequest<T>('/khuljasimsim/buddy-voices', { method: 'POST', body: fd }));
      setOpen(true);
      showToast('Voice added.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to add this voice.', 'error');
    } finally {
      setBusy(false);
    }
  };
  const remove = async (v: AdminBuddyVoice) => {
    if (!window.confirm(`Delete the voice "${v.name}"?`)) return;
    setBusy(true);
    try {
      onData(await adminApiRequest<T>(`/khuljasimsim/buddy-voices/${encodeURIComponent(v.id)}`, { method: 'DELETE' }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to delete this voice.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const picker = (
    <input
      ref={fileRef}
      type="file"
      accept="audio/*,.mp3,.m4a,.ogg,.wav,.aac"
      className="hidden"
      data-voice-input={voiceKey}
      onChange={(ev) => {
        const f = ev.target.files?.[0];
        ev.target.value = '';
        if (f) void add(f);
      }}
    />
  );
  const addBtn = (
    <button type="button" className={btnGhost} disabled={busy} onClick={() => fileRef.current?.click()} title="Add a voice line (mp3, m4a, ogg, wav · max 3 MB)">
      <Plus className="w-3 h-3" /> {busy ? 'Saving…' : 'Add voice'}
    </button>
  );

  if (compact && !open) {
    return (
      <>
        {picker}
        <button
          type="button"
          className={btnGhost}
          onClick={() => (mine.length ? setOpen(true) : fileRef.current?.click())}
          disabled={busy}
          title={mine.length ? 'Voice lines of this animation' : 'Add a voice that plays with this animation'}
          data-voice-btn={voiceKey}
        >
          <Mic className={`w-3 h-3 ${mine.length ? 'text-[#00A884]' : ''}`} />
          {busy ? '…' : mine.length ? `${mine.length}` : 'Voice'}
        </button>
      </>
    );
  }
  return (
    <div className={`${compact ? 'basis-full ml-6' : ''} flex flex-col gap-1`} data-voice-list={voiceKey}>
      {picker}
      {mine.map((v) => (
        <div key={v.id} className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <Mic className="w-3 h-3 text-[#00A884]" />
          <span className="flex-1 min-w-[100px] truncate text-slate-700 dark:text-slate-200">
            {v.name}
            <span className="ml-1 text-[10px] text-slate-500">{Math.max(1, Math.round(v.sizeBytes / 1024))} KB</span>
          </span>
          <button type="button" className={btnGhost} onClick={() => preview(v)} title="Listen">
            {playingId === v.id ? <Square className="w-3 h-3 text-[#00A884]" /> : <Play className="w-3 h-3" />}
          </button>
          <button type="button" className={`${btnGhost} text-red-600 dark:text-red-400`} disabled={busy} onClick={() => void remove(v)} title="Delete this voice">
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      ))}
      <div className="flex items-center gap-1.5">
        {addBtn}
        {compact && (
          <button type="button" className={btnGhost} onClick={() => setOpen(false)}>
            Close
          </button>
        )}
        {mine.length > 1 && <span className="text-[10px] text-slate-500">A random one plays each time.</span>}
      </div>
    </div>
  );
}

/** One-click button to add a built-in character's voice pack (Rem, Nezuko, Honami) to any model. */
function BuiltinVoicePacks<T>({
  modelId,
  packs,
  onData,
}: {
  modelId: string;
  packs: AdminVoicePack[];
  onData: (next: T) => void;
}) {
  const { showToast } = useToast();
  const [pack, setPack] = useState(packs[0]?.id || '');
  const [busy, setBusy] = useState(false);
  if (!packs.length) return null;
  const apply = async () => {
    if (!pack) return;
    setBusy(true);
    try {
      onData(
        await adminApiRequest<T>(`/khuljasimsim/buddy-models/${encodeURIComponent(modelId)}/voice-pack`, {
          method: 'POST',
          body: JSON.stringify({ pack }),
        })
      );
      showToast('Voice pack added.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to add the voice pack.', 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="pt-1.5 border-t border-slate-200 dark:border-slate-700 flex flex-wrap items-center gap-1.5 text-[11px]" data-voice-packs>
      <span className="text-slate-500">Built-in voices:</span>
      <select className={selectCls} value={pack} onChange={(e) => setPack(e.target.value)} aria-label="Built-in voice pack">
        {packs.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
      </select>
      <button type="button" className={btnGhost} disabled={busy || !pack} onClick={() => void apply()}>
        <Plus className="w-3 h-3" /> {busy ? 'Adding…' : 'Add'}
      </button>
    </div>
  );
}

export interface AdminOtherModel {
  id: string;
  name: string;
  url: string;
}

/** Own animations of the other models (by model file URL), read once per admin session. */
const otherCatalogCache = new Map<string, MateEmoteMeta[]>();
type OtherRole = 'walk' | 'run' | 'sit' | 'add';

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
  voices = [],
  voicePacks = [],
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
  /** Voice lines of THIS model. */
  voices?: AdminBuddyVoice[];
  /** Built-in character voice packs the admin can add with one click. */
  voicePacks?: AdminVoicePack[];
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

  // Animations of ALL other models: every model is read once (one after the other, in the small
  // viewer) and all of their animations are listed, ready to be used here.
  const [catalog, setCatalog] = useState<Record<string, MateEmoteMeta[]>>(() => {
    const o: Record<string, MateEmoteMeta[]> = {};
    otherModels.forEach((m) => {
      const c = otherCatalogCache.get(m.url);
      if (c) o[m.url] = c;
    });
    return o;
  });
  const [viewUrl, setViewUrl] = useState('');
  const lastViewUrlRef = useRef('');
  const pendingPlayRef = useRef<{ url: string; id: string } | null>(null);
  const releaseTimerRef = useRef<number | null>(null);
  const byUrl = (u: string) => (u ? otherModels.find((m) => m.url === u) : undefined);
  const missingModel = otherModels.find((m) => !catalog[m.url]);
  const viewerModel = byUrl(viewUrl) || missingModel || byUrl(lastViewUrlRef.current) || otherModels[0] || null;
  if (viewerModel) lastViewUrlRef.current = viewerModel.url;
  const viewerUrl = viewerModel?.url || '';

  const gotOtherEmotes = useCallback((url: string, list: MateEmoteMeta[]) => {
    const own = list.filter((x) => x.source === 'own');
    otherCatalogCache.set(url, own);
    setCatalog((c) => (c[url] ? c : { ...c, [url]: own }));
    const pend = pendingPlayRef.current;
    if (pend && pend.url === url) {
      pendingPlayRef.current = null;
      window.setTimeout(() => otherRef.current?.applyPose({ ...DEFAULT_BUDDY_POSE }, 'none', `emote:${pend.id}`), 150);
    }
  }, []);

  // A model that cannot be read (broken file) does not block the others.
  useEffect(() => {
    if (!viewerUrl || catalog[viewerUrl]) return;
    const t = window.setTimeout(() => {
      setCatalog((c) => (c[viewerUrl] ? c : { ...c, [viewerUrl]: [] }));
    }, 30_000);
    return () => window.clearTimeout(t);
  }, [viewerUrl, catalog]);
  useEffect(
    () => () => {
      if (releaseTimerRef.current) window.clearTimeout(releaseTimerRef.current);
    },
    []
  );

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
  /** Preview an animation of another model in the small viewer (switches the viewer to that model). */
  const playOther = (m: AdminOtherModel, e: MateEmoteMeta) => {
    setPlaying(`o:${m.id}:${e.id}`);
    if (viewerUrl === m.url && catalog[m.url]) {
      otherRef.current?.applyPose({ ...DEFAULT_BUDDY_POSE }, 'none', `emote:${e.id}`);
    } else {
      pendingPlayRef.current = { url: m.url, id: e.id };
      setViewUrl(m.url);
    }
    // While other models are still being read, the viewer goes back to reading after the preview.
    if (releaseTimerRef.current) window.clearTimeout(releaseTimerRef.current);
    releaseTimerRef.current = window.setTimeout(() => {
      if (otherModels.some((x) => !otherCatalogCache.has(x.url))) setViewUrl('');
    }, Math.min(15_000, e.duration * 1000 + 3000));
  };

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

  /** Use an animation of another model here: as walking, running, sitting, or just in the circle. */
  const applyFromOther = async (other: AdminOtherModel, e: MateEmoteMeta, role: OtherRole) => {
    setBusy(`o:${role}:${other.id}:${e.id}`);
    try {
      const id = await shareClip(other.id, other.url, e);
      if (!id) throw new Error('Unable to share this animation.');
      const key = `x:${id}`;
      const modes = { ...(cfg.modes || {}) };
      // Used for a role here: never switched off on this model.
      if (role === 'add' || modes[key] === 'off') modes[key] = modes[key] && modes[key] !== 'off' ? modes[key] : 'wheel';
      const next: BuddyAnimConfig = role === 'add' ? { ...cfg, modes } : { ...cfg, modes, [role]: key };
      // Saved right away (the admin pressed a clear action button).
      if (await save(next)) {
        const what = role === 'walk' ? 'walking' : role === 'run' ? 'running' : 'sitting on the spots';
        showToast(
          role === 'add'
            ? `"${e.label}" is now in this model's animation circle.`
            : `"${e.label}" (${other.name}) is now used for ${what}.`,
          'success'
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to use this animation.', 'error');
    } finally {
      setBusy('');
    }
  };

  const sharedIdFor = (srcId: string, label: string) =>
    sharedClips.find((c) => c.sourceModelId === srcId && c.name.toLowerCase() === label.trim().slice(0, 40).toLowerCase())?.id;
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
        aria-label={label}
        disabled={busy !== ''}
        onChange={(ev) => {
          const v = ev.target.value;
          if (v.startsWith('o|')) {
            // An animation of another model: shared + used here right away.
            const [, mid, eid] = v.split('|');
            const om = otherModels.find((x) => x.id === mid);
            const oe = om ? (catalog[om.url] || []).find((x) => x.id === eid) : undefined;
            if (om && oe) void applyFromOther(om, oe, role);
            return;
          }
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
        {otherModels.map((om) => {
          const list = (catalog[om.url] || []).filter(
            (e) => (role === 'sit' ? e.seated : !e.seated) && !sharedIdFor(om.id, e.label)
          );
          if (!list.length) return null;
          return (
            <optgroup key={om.id} label={`From ${om.name}`}>
              {list.map((e) => (
                <option key={e.id} value={`o|${om.id}|${e.id}`}>
                  {e.label} ({om.name})
                </option>
              ))}
            </optgroup>
          );
        })}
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
        {emotes !== null && (
          <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-2.5 space-y-1.5" data-voice-tap>
            <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Voice when tapped</p>
            <p className="text-[10px] text-slate-500">
              A random one of these plays when the user taps the buddy. Voices for one animation: press{' '}
              <b>🎤 Voice</b> next to that animation — it plays when the user picks it in the circle.
            </p>
            <VoiceLines<T> modelId={modelId} voiceKey={TAP_KEY} voices={voices} onData={onData} />
            {voicePacks.length > 0 && <BuiltinVoicePacks<T> modelId={modelId} packs={voicePacks} onData={onData} />}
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
                    <VoiceLines<T> modelId={modelId} voiceKey={e.key} voices={voices} onData={onData} compact />
                  </div>
                );
              })}
            </div>
          );
        })}

        {otherModels.length > 0 && (
          <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-600 p-2.5 space-y-2" data-anim-other>
            <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
              Animations of other models{' '}
              <span className="normal-case font-normal">
                — every animation of every model. Use one here as walking, running, sitting, or in the circle.
              </span>
            </p>
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative w-full sm:w-[110px] h-[140px] shrink-0 rounded-lg bg-slate-100 dark:bg-slate-800 overflow-hidden">
                {viewerModel && (
                  <>
                    <div className="absolute bottom-1 left-1/2 -translate-x-1/2" style={{ width: 96, height: 124 }}>
                      <Suspense fallback={null}>
                        <LazyMateBuddy3D
                          key={viewerModel.url}
                          ref={otherRef}
                          modelUrl={viewerModel.url}
                          onEmotes={(list) => gotOtherEmotes(viewerModel.url, list)}
                        />
                      </Suspense>
                    </div>
                    <span className="absolute top-1 left-1 right-1 truncate text-[10px] font-semibold text-slate-500">
                      {viewerModel.name}
                    </span>
                  </>
                )}
              </div>
              <div className="flex-1 min-w-0 space-y-2" data-anim-other-list>
                {missingModel && (
                  <p className="text-[11px] text-slate-500">
                    Reading the animations of {missingModel.name}… ({otherModels.length - otherModels.filter((m) => !catalog[m.url]).length}/
                    {otherModels.length})
                  </p>
                )}
                {otherModels.map((om) => {
                  const list = catalog[om.url];
                  if (!list) return null;
                  return (
                    <div key={om.id} className="space-y-1" data-anim-other-model={om.id}>
                      <p className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                        {om.name} <span className="font-normal text-slate-500">({list.length})</span>
                      </p>
                      {list.length === 0 && <p className="text-[11px] text-slate-500">No usable animations inside.</p>}
                      {list.map((e, i) => {
                        const sid = sharedIdFor(om.id, e.label);
                        const key = sid ? `x:${sid}` : '';
                        const tag =
                          key && cfg.walk === key
                            ? 'walking'
                            : key && cfg.run === key
                              ? 'running'
                              : key && cfg.sit === key
                                ? 'sitting'
                                : '';
                        const b = (role: OtherRole) => busy === `o:${role}:${om.id}:${e.id}`;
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
                            <button type="button" className={btnGhost} onClick={() => playOther(om, e)} title="Preview">
                              <Play className={`w-3 h-3 ${playing === `o:${om.id}:${e.id}` ? 'text-[#00A884]' : ''}`} />
                            </button>
                            {!e.seated && (
                              <>
                                <button
                                  type="button"
                                  className={btnGhost}
                                  disabled={busy !== ''}
                                  onClick={() => void applyFromOther(om, e, 'walk')}
                                  title="Use this animation when she walks"
                                >
                                  {b('walk') ? '…' : 'Use as walking'}
                                </button>
                                <button
                                  type="button"
                                  className={btnGhost}
                                  disabled={busy !== ''}
                                  onClick={() => void applyFromOther(om, e, 'run')}
                                  title="Use this animation when she hurries"
                                >
                                  {b('run') ? '…' : 'Use as running'}
                                </button>
                              </>
                            )}
                            {e.seated && (
                              <button
                                type="button"
                                className={btnGhost}
                                disabled={busy !== ''}
                                onClick={() => void applyFromOther(om, e, 'sit')}
                                title="Use this animation when she sits on the spots"
                              >
                                {b('sit') ? '…' : 'Use as sitting'}
                              </button>
                            )}
                            <button
                              type="button"
                              className={btnGhost}
                              disabled={busy !== ''}
                              onClick={() => void applyFromOther(om, e, 'add')}
                              title="Put this animation in the circle of this model (and every model)"
                            >
                              {sid ? <Check className="w-3 h-3 text-[#00A884]" /> : <Share2 className="w-3 h-3" />}
                              {b('add') ? '…' : sid ? 'In circle' : 'Add to circle'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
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
