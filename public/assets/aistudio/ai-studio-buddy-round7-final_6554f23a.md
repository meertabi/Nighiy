# P2P Buddy — Round 7 (final): real character voices built in + all animations for every model + silent during calls

**Apply Round 6 first** (`ai-studio-buddy-round6.md`, the republish fix). This round builds on it.
This file REPLACES `ai-studio-buddy-round7.md` and `ai-studio-buddy-round7-complete.md` — use only this one.

## 1. Real character voices are built in (nothing to upload by hand)
The server has three built-in **voice packs**, cut from the owner's own voice files (Google Drive folders
"Rem Voices", "Nezuko Voices", "Honami Voices"). Background music was removed from every line (vocal separation),
and every cut was checked with speech recognition so it starts and ends on a clean word.

| Pack | Goes to | Lines |
|---|---|---|
| `rem-v1` (12 lines) | the model named "Rem" / "Chibi Rem" / …, or any GLB with Rem's meshes (`chibi_rem.glb`) | Confession line on Rem's **Confession** animation + 11 tap lines ("Subaru-kun, o-genki desu ka?", "Yaremasu yo!", "Tachinasai! Rem no eiyuu!", "Kyou wa tanoshii seki nanode… Subaru-kun no sei desu", "Goro goro" (cat purr), "Kapuri!", "Baka ni shinaide kudasai! Subaru-kun ×3", …) |
| `nezuko-v1` (5 lines) | the **built-in default buddy (Nezuko)** — automatically, no model upload needed — and any uploaded model named Nezuko / with `neziko.glb` meshes | "Okaeri, Inosuke!" on **Wave**; tap: "Inosuke!", "Okaeri!", "Inosuke, okaeri!", "Onii-chan!" |
| `honami-v1` (14 lines) | a model whose name contains "Honami" or "Ichinose" | Her confession on **Shy**, "Gomen ne, kyuu ni yobidashite" on **Wave**, "Etto… are? Okashii na…" on **Surprised**, "Anone, soredene…" on **Thinking**; 10 tap lines ("Un! Oboete oku ne!", "Mu-mu-muri wa shitenai da yo!", "Suki tte, chanto suki tte iwanai to…", …) |

- A few seconds after the server starts (and right after a model is uploaded/edited) the server matches the
  models by itself, downloads each pack once (one JSON file per pack from Dropbox, checked against its SHA-256),
  and saves the lines as normal voice lines in `buddy_voices` (SQLite + Cloud SQL). Every server instance uses
  the same line ids, so nothing is doubled.
- The lines show in Admin → Buddy Models → (model) → Animations like any uploaded voice (▶ / 🗑).
  A line the admin deletes is never added again (one marker row per pack+model in `platform_settings`).
- Honami's GLB has generic VRoid part names, so she is found by her **model name** — name the model
  "Honami Ichinose" (or anything with "Honami").

## 2. Voice lines (admin + users)
- **Admin → Buddy Models → (model) → Animations**:
  - Box **"Voice when tapped"**: upload one or more audio files (mp3 / m4a / ogg / wav, max 3 MB each).
    A random one plays when the user taps (or pets) the buddy. A line that is still playing is not cut off.
  - Every animation row has a **🎤 Voice** button: attach voices to that animation. When the user picks that
    animation in the circle, the voice plays with it. Saved immediately.
- **Users**: Settings → **"Buddy Voice" ON/OFF** (separate from "Buddy Sound"). Default ON.
  Animations that play on their own stay silent, so the buddy never talks out of nowhere.
- **Storage**: table `buddy_voices` in SQLite and Cloud SQL (base64), declared in `src/db/schema.ts` (a
  republish keeps it). Served from `/buddy/voices/<id>.<ext>` with Range support (iOS). The audio type is
  detected from the bytes; non-audio files are rejected. Deleting a model deletes its voices.

## 3. Every animation of every model, on every model
Admin → Buddy Models → (any model) → Animations now has the box **"Animations of other models"**:
- It reads **all** animations of **all** other models by itself (one small viewer goes through them one by
  one; a model that cannot be read is skipped after 30 s). Each model is listed with all its clips.
- Every clip has ▶ Preview and **Use as walking / Use as running** (or **Use as sitting** for seated clips)
  and **Add to circle**. One click shares that clip and sets it on this model — no ✓ Save needed.
- The Walking / Running / Sitting dropdowns also list every other model's clips under
  "From <model name>"; picking one does the same.
- So when the admin adds a new model, every animation of the existing models is ready to attach to it.
- (Face-only clips — e.g. Rem's Blush/Happy/… which only move her face shapes — cannot move another body and
  are not listed; body clips like Rem's Confession are.)

## 4. Never during calls
- While a P2P voice/video call is ringing or running, **and** while the user is in a call with **Miko**, the
  buddy plays no voice lines and no sounds; a line that was playing stops at once.
- The buddy also stays quiet while any other audio/video in the page is playing (voice note, video).

No other files. Do NOT commit `.data/`.

Tested:
- Fresh server: the built-in Nezuko gets her 5 lines by herself; uploading `chibi_rem.glb` as "Rem" adds the
  12 Rem lines, `honami_ichinose.glb` as "Honami Ichinose" adds the 14 Honami lines, a "Rose" model gets none.
  The served audio equals the pack bytes.
- Honami's Animations panel lists Nezuko (Run, Sit), Rem (Confession), Rose (none) and Takaoka (11 clips);
  "From Takaoka → Catwalk Walk" in the Walking dropdown sets walking; "Add to circle" on Takaoka's Crying puts it
  in her circle.
- Earlier Round 7 tests still pass (upload/delete, Range 206, Postgres republish keeps voices, Buddy Voice OFF).
- `tsc` and `vite build` pass.

---

## Part A — new / replaced files (write them with exactly this content)

### New file: `src/lib/buddyVoice.ts`

```tsx
import type { BuddyVoice } from './buddyModels.ts';

/**
 * Plays the buddy's character voice lines (admin uploads: per animation, and 'tap' lines).
 * One line at a time; a new line stops the previous one. Browsers only allow audio after the
 * user touched the page, which is always the case here (voices follow a tap / an animation pick).
 */
export const VOICE_TAP_KEY = 'tap';

let audio: HTMLAudioElement | null = null;
let lastUrl = '';
let startedAt = 0;

/**
 * Reasons the buddy must stay silent right now: 'call' (a P2P voice call is ringing / running) and
 * 'miko' (a voice call with Miko). While any is set, no voice line starts and a playing one stops,
 * so the buddy never talks over a call (or into the microphone during a Miko call).
 */
const blockers = new Set<string>();

export function setBuddyVoiceBlocked(reason: string, blocked: boolean): void {
  if (blocked) {
    blockers.add(reason);
    stopBuddyVoice();
  } else {
    blockers.delete(reason);
  }
}

export function isBuddyVoiceBlocked(): boolean {
  return blockers.size > 0;
}

/** Another sound in the page (voice note, video, call audio) is playing — the buddy waits. */
function otherMediaPlaying(): boolean {
  if (typeof document === 'undefined') return false;
  const els = document.querySelectorAll('audio, video');
  for (let i = 0; i < els.length; i++) {
    const m = els[i] as HTMLMediaElement;
    if (m !== audio && !m.paused && !m.ended && !m.muted && m.volume > 0 && m.readyState > 2) return true;
  }
  return false;
}

export function stopBuddyVoice(): void {
  if (!audio) return;
  try {
    audio.pause();
  } catch {
    // ignore
  }
}

/** True while a line is still playing. */
export function isBuddyVoicePlaying(): boolean {
  return !!audio && !audio.paused && !audio.ended;
}

/**
 * Plays a random voice line for `key` (an animation key, or 'tap'). Returns false when the model
 * has none for it. `interrupt=false` keeps a line that is still playing (used for taps).
 */
export function playBuddyVoice(voices: BuddyVoice[], key: string, opts: { interrupt?: boolean } = {}): boolean {
  if (typeof window === 'undefined' || !key) return false;
  if (blockers.size > 0 || otherMediaPlaying()) return false;
  const list = voices.filter((v) => v.key === key);
  if (!list.length) return false;
  if (opts.interrupt === false && isBuddyVoicePlaying() && Date.now() - startedAt < 60_000) return true;
  const pool = list.length > 1 ? list.filter((v) => v.url !== lastUrl) : list;
  const pick = pool[Math.floor(Math.random() * pool.length)];
  try {
    stopBuddyVoice();
    if (!audio) {
      audio = new Audio();
      audio.preload = 'auto';
    }
    audio.src = pick.url;
    audio.volume = 0.95;
    lastUrl = pick.url;
    startedAt = Date.now();
    void audio.play().catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}
```

### Replace the whole file: `src/components/AdminBuddyAnimationsPanel.tsx`

```tsx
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
```


---

## Part B — exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `src/db/schema.ts`

**Edit 1** — in `src/db/schema.ts` replace this block:

```ts
  selectedModelId: text('selected_model_id'),
  updatedAt: text('updated_at').notNull(),
});
```

with:

```ts
  selectedModelId: text('selected_model_id'),
  updatedAt: text('updated_at').notNull(),
});

// Voice lines of buddy models (per animation key, or 'tap'); audio stored as base64.
export const buddyVoices = pgTable('buddy_voices', {
  id: text('id').primaryKey(),
  modelId: text('model_id').notNull(),
  clipKey: text('clip_key').notNull(),
  name: text('name').notNull().default(''),
  mime: text('mime').notNull(),
  dataB64: text('data_b64').notNull(),
  sizeBytes: integer('size_bytes').notNull().default(0),
  createdAt: text('created_at').notNull(),
});
```


### File: `server/buddyModels.ts`

**Edit 2** — in `server/buddyModels.ts` replace this block:

```ts
  updated_at: string;
}

export interface PublicBuddyModel {
  id: string;
  name: string;
  description: string;
```

with:

```ts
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
```

**Edit 3** — in `server/buddyModels.ts` replace this block:

```ts
    updated_at TEXT NOT NULL
  );
`);

// ---------------------------------------------------------------------------
// Cloud SQL durability (own tables, raw parameterized SQL)
```

with:

```ts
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
```

**Edit 4** — in `server/buddyModels.ts` replace this block:

```ts
      PRIMARY KEY (code_id, user_id)
    );`)
  );
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_user_models (
      user_id text PRIMARY KEY, unlocked_json text NOT NULL DEFAULT '[]',
```

with:

```ts
      PRIMARY KEY (code_id, user_id)
    );`)
  );
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_voices (
      id text PRIMARY KEY, model_id text NOT NULL, clip_key text NOT NULL, name text NOT NULL DEFAULT '',
      mime text NOT NULL, data_b64 text NOT NULL, size_bytes integer NOT NULL DEFAULT 0, created_at text NOT NULL
    );`)
  );
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_user_models (
      user_id text PRIMARY KEY, unlocked_json text NOT NULL DEFAULT '[]',
```

**Edit 5** — in `server/buddyModels.ts` replace this block:

```ts
}

export function ensureBuddyHydrated(): Promise<void> {
  if (!pgDb) return Promise.resolve();
  if (!hydratePromise) {
    hydratePromise = (async () => {
      await ensurePgTables();
```

with:

```ts
}

export function ensureBuddyHydrated(): Promise<void> {
  if (!pgDb) {
    kickDefaultVoiceSeed();
    return Promise.resolve();
  }
  if (!hydratePromise) {
    hydratePromise = (async () => {
      await ensurePgTables();
```

**Edit 6** — in `server/buddyModels.ts` replace this block:

```ts
          r.selected_model_id ? String(r.selected_model_id) : null, String(r.updated_at)
        );
      }
    })().catch((err) => {
      hydratePromise = null; // retry on next request
      console.warn('[buddy-models] Cloud SQL hydrate failed:', err instanceof Error ? err.message : err);
    });
  }
  return hydratePromise.then(() => refreshBuddyLive());
}

/**
```

with:

```ts
          r.selected_model_id ? String(r.selected_model_id) : null, String(r.updated_at)
        );
      }
      await syncVoicesFromPg();
    })().catch((err) => {
      hydratePromise = null; // retry on next request
      console.warn('[buddy-models] Cloud SQL hydrate failed:', err instanceof Error ? err.message : err);
    });
  }
  return hydratePromise.then(() => {
    kickDefaultVoiceSeed();
    return refreshBuddyLive();
  });
}

/**
```

**Edit 7** — in `server/buddyModels.ts` replace this block:

```ts
      }
    });
    if (changed) sharedPackCache = null;
  })()
    .catch((err) => {
      console.warn('[buddy-models] live sync failed:', err instanceof Error ? err.message : err);
```

with:

```ts
      }
    });
    if (changed) sharedPackCache = null;
    await syncVoicesFromPg();
  })()
    .catch((err) => {
      console.warn('[buddy-models] live sync failed:', err instanceof Error ? err.message : err);
```

**Edit 8** — in `server/buddyModels.ts` replace this block:

```ts
  return liveSyncing;
}

function pgUpsertModel(id: string): void {
  const r = db.prepare('SELECT * FROM buddy_models WHERE id = ?').get(id) as BuddyModelRow | undefined;
  if (!r) return;
```

with:

```ts
  return liveSyncing;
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
```

**Edit 9** — in `server/buddyModels.ts` replace this block:

```ts
      unlocked: true,
      hiddenClips: [],
      animConfig: getAnimConfig(BUILTIN_MODEL_ID),
    },
  ];
  for (const r of listModelRows()) {
```

with:

```ts
      unlocked: true,
      hiddenClips: [],
      animConfig: getAnimConfig(BUILTIN_MODEL_ID),
      voices: voicesFor(BUILTIN_MODEL_ID),
    },
  ];
  for (const r of listModelRows()) {
```

**Edit 10** — in `server/buddyModels.ts` replace this block:

```ts
      scale: clampScale(r.scale),
      hiddenClips: parseNameList(r.hidden_clips),
      animConfig: getAnimConfig(r.id, r.hidden_clips),
    });
  }
  const selectedOk = models.find((m) => m.id === selected && m.unlocked);
```

with:

```ts
      scale: clampScale(r.scale),
      hiddenClips: parseNameList(r.hidden_clips),
      animConfig: getAnimConfig(r.id, r.hidden_clips),
      voices: voicesFor(r.id),
    });
  }
  const selectedOk = models.find((m) => m.id === selected && m.unlocked);
```

**Edit 11** — in `server/buddyModels.ts` replace this block:

```ts
    codes,
    sharedClips,
    sharedClipsUrl: sharedClipsVersion() ? `/buddy/shared-clips.json?v=${sharedClipsVersion()}` : '',
  };
}

```

with:

```ts
    codes,
    sharedClips,
    sharedClipsUrl: sharedClipsVersion() ? `/buddy/shared-clips.json?v=${sharedClipsVersion()}` : '',
    voices: listVoiceRows().map((r) => ({
      id: r.id,
      modelId: r.model_id,
      key: r.clip_key,
      name: r.name,
      sizeBytes: Number(r.size_bytes || 0),
      url: voiceUrl(r),
      createdAt: r.created_at,
    })),
  };
}

```

**Edit 12** — in `server/buddyModels.ts` replace this block:

```ts
       updated_at = excluded.updated_at`
  ).run(id, name, description, source, sourceUrl, sizeBytes, version, status, isFree, sortOrder, scale, hiddenClips, existing?.created_at || now, now);
  pgUpsertModel(id);
  return adminDone();
}

export async function adminDeleteBuddyModel(id: string) {
```

with:

```ts
       updated_at = excluded.updated_at`
  ).run(id, name, description, source, sourceUrl, sizeBytes, version, status, isFree, sortOrder, scale, hiddenClips, existing?.created_at || now, now);
  pgUpsertModel(id);
  const done = await adminDone();
  kickDefaultVoiceSeed(true); // e.g. Rem uploaded again → her voice lines come back by themselves
  return done;
}

export async function adminDeleteBuddyModel(id: string) {
```

**Edit 13** — in `server/buddyModels.ts` replace this block:

```ts
  db.prepare('DELETE FROM buddy_models WHERE id = ?').run(id);
  db.prepare('DELETE FROM buddy_model_assets WHERE id = ?').run(id);
  db.prepare('DELETE FROM buddy_anim_configs WHERE model_id = ?').run(id);
  cloudBg(async () => {
    await pgDb!.execute(sql`DELETE FROM buddy_models WHERE id = ${id}`);
    await pgDb!.execute(sql`DELETE FROM buddy_model_assets WHERE id = ${id}`);
    await pgDb!.execute(sql`DELETE FROM buddy_anim_configs WHERE model_id = ${id}`);
  });
  return adminDone();
}
```

with:

```ts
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
  return adminDone();
}
```

**Edit 14** — in `server/buddyModels.ts` replace this block:

```ts
    res.status(502).type('text/plain').send('Model temporarily unavailable');
  }
}
```

with:

```ts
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
  url: string;
  sha256: string;
  /** Model name that means this character. */
  nameRe: RegExp;
  /** Mesh / material names inside the GLB that mean this character (when it has another name). */
  glbRe?: RegExp;
  /** Also give the pack to the built-in default model (Nezuko). */
  builtin?: boolean;
}

const VOICE_PACKS: VoicePack[] = [
  {
    id: 'rem-v1',
    url: 'https://www.dropbox.com/scl/fi/45u6lgk9koon0puf7kx72/rem-voices-v1.json?rlkey=xdvnkjxunvcng0ny344wsdr4z&dl=1',
    sha256: '84a8abfe0530fd096cfc6523fcc6506d0ab837c6cfa1e940b08753569368660b',
    nameRe: /(^|[^a-z])rem([^a-z]|$)/i,
    glbRe: /^(m_)?rem([._\s-]|$)/i,
  },
  {
    // Built-in default model is Nezuko, so she gets her voice without any upload.
    id: 'nezuko-v1',
    url: 'https://www.dropbox.com/scl/fi/sldaqp1rdr1qqkj0zj41l/nezuko-voices-v1.json?rlkey=o3bsbqu3wvuaxxeh2kaa3rtw4&dl=1',
    sha256: '052736a97ca3581aaada231e29964f7f8fc48aff53c4c334721ed394208d825c',
    nameRe: /nezuko|neziko/i,
    glbRe: /^neziko_/i,
    builtin: true,
  },
  {
    // Honami's GLB uses generic VRoid part names, so only the model name can tell.
    id: 'honami-v1',
    url: 'https://www.dropbox.com/scl/fi/7c7xlbcrjhi2cmg7y8609/honami-voices-v1.json?rlkey=5dpo69cojxjxb66jq5spi0tzq&dl=1',
    sha256: '0ca9a55bebadfd96fd29045824ddca4495bfe8167ab5df194597478a373337f5',
    nameRe: /honami|ichinose/i,
  },
];

let voiceSeedAt = 0;
let voiceSeeding: Promise<void> | null = null;
const packBytes = new Map<string, Buffer>();
const glbNameCache = new Map<string, string[]>();

function kickDefaultVoiceSeed(force = false): void {
  if (voiceSeeding) return;
  if (!force && Date.now() - voiceSeedAt < 5 * 60_000) return;
  voiceSeedAt = Date.now();
  voiceSeeding = seedDefaultVoices()
    .catch((err) => console.warn('[buddy-voices] voice pack:', err instanceof Error ? err.message : err))
    .finally(() => {
      voiceSeeding = null;
    });
}

/** Mesh + material names of a model's GLB (read from the JSON chunk only). */
async function glbPartNames(r: BuddyModelRow): Promise<string[]> {
  const ck = `${r.id}@${r.version}`;
  const hit = glbNameCache.get(ck);
  if (hit) return hit;
  let names: string[] = [];
  try {
    const file = await resolveModelFile(r);
    const fh = await fs.promises.open(file, 'r');
    try {
      const head = Buffer.alloc(20);
      await fh.read(head, 0, 20, 0);
      const len = head.readUInt32LE(12);
      if (head.readUInt32LE(0) === 0x46546c67 && head.readUInt32LE(16) === 0x4e4f534a && len < 32 * 1024 * 1024) {
        const json = Buffer.alloc(len);
        await fh.read(json, 0, len, 20);
        const j = JSON.parse(json.toString('utf8')) as { meshes?: Array<{ name?: string }>; materials?: Array<{ name?: string }> };
        names = [...(j.meshes || []), ...(j.materials || [])].map((m) => String(m.name || '')).filter(Boolean);
      }
    } finally {
      await fh.close();
    }
  } catch {
    names = [];
  }
  glbNameCache.set(ck, names);
  return names;
}

async function loadVoicePack(pack: VoicePack): Promise<Array<{ key: string; name: string; buf: Buffer }>> {
  let raw = packBytes.get(pack.id);
  if (!raw) {
    const res = await fetch(pack.url, { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`pack ${pack.id}: HTTP ${res.status}`);
    raw = Buffer.from(await res.arrayBuffer());
    const sum = crypto.createHash('sha256').update(raw).digest('hex');
    if (sum !== pack.sha256) throw new Error(`pack ${pack.id}: checksum mismatch`);
    packBytes.set(pack.id, raw);
  }
  const data = JSON.parse(raw.toString('utf8')) as { lines?: Array<{ key?: string; name?: string; b64?: string }> };
  return (data.lines || [])
    .map((l) => ({ key: String(l.key || ''), name: String(l.name || 'Voice').slice(0, 60), buf: Buffer.from(String(l.b64 || ''), 'base64') }))
    .filter((l) => l.key && l.buf.length && l.buf.length <= MAX_VOICE_BYTES && sniffAudioMime(l.buf));
}

async function seedMarkerSet(key: string): Promise<boolean> {
  if (pgDb) {
    const rows = await pgSelect(`SELECT 1 AS x FROM platform_settings WHERE key = '${key.replace(/'/g, "''")}'`);
    return rows.length > 0;
  }
  return !!db.prepare('SELECT 1 AS x FROM platform_settings WHERE key = ?').get(key);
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

async function seedDefaultVoices(): Promise<void> {
  const models = listModelRows();
  for (const pack of VOICE_PACKS) {
    const targets: Array<BuddyModelRow | null> = [...(pack.builtin ? [null] : []), ...models];
    for (const r0 of targets) {
      const r = r0 || ({ id: BUILTIN_MODEL_ID, name: BUILTIN_MODEL.name } as BuddyModelRow);
      const marker = `buddy_voice_pack:${pack.id}:${r.id}`;
      if (await seedMarkerSet(marker)) continue;
      const hit =
        !r0 ||
        pack.nameRe.test(r.name) ||
        (!!pack.glbRe && (await glbPartNames(r)).some((n) => pack.glbRe!.test(n)));
      if (!hit) continue;
      const lines = await loadVoicePack(pack);
      const have = (db.prepare('SELECT COUNT(*) AS n FROM buddy_voices WHERE model_id = ?').get(r.id) as { n: number }).n;
      let room = MAX_VOICES_PER_MODEL - Number(have);
      const ins = db.prepare(
        `INSERT OR IGNORE INTO buddy_voices (id, model_id, clip_key, name, mime, data, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (let i = 0; i < lines.length && room > 0; i++, room--) {
        const l = lines[i];
        // Same id on every server instance → a line is never added twice.
        const id = `v${crypto.createHash('sha256').update(`${pack.id}:${r.id}:${i}`).digest('hex').slice(0, 12)}`;
        const mime = sniffAudioMime(l.buf) || 'audio/mpeg';
        const at = new Date(Date.now() + i).toISOString();
        ins.run(id, r.id, l.key, l.name, mime, l.buf, l.buf.length, at);
        if (pgDb) {
          await pgDb.execute(sql`INSERT INTO buddy_voices (id, model_id, clip_key, name, mime, data_b64, size_bytes, created_at)
            VALUES (${id}, ${r.id}, ${l.key}, ${l.name}, ${mime}, ${l.buf.toString('base64')}, ${l.buf.length}, ${at})
            ON CONFLICT (id) DO NOTHING`);
        }
      }
      await writeSeedMarker(marker);
      console.log(`[buddy-voices] added ${lines.length} voice lines (${pack.id}) to model ${r.id}`);
    }
  }
}
```


### File: `server/routes.ts`

**Edit 15** — in `server/routes.ts` replace this block:

```ts
  adminUpdateSharedClip,
  adminDeleteSharedClip,
  flushBuddyCloudWrites,
} from './buddyModels.ts';
import { isUserOnline, onlineUserIds, sendToUser } from './ws.ts';
import {
```

with:

```ts
  adminUpdateSharedClip,
  adminDeleteSharedClip,
  flushBuddyCloudWrites,
  adminAddBuddyVoice,
  adminDeleteBuddyVoice,
} from './buddyModels.ts';
import { isUserOnline, onlineUserIds, sendToUser } from './ws.ts';
import {
```

**Edit 16** — in `server/routes.ts` replace this block:

```ts
    }
  });

  router.post('/khuljasimsim/buddy-codes', requireAdmin, async (req: AuthedRequest, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
```

with:

```ts
    }
  });

  // Voice lines: an audio file for one animation of a model (key) or a 'tap' line.
  router.post(
    '/khuljasimsim/buddy-voices',
    requireAdmin,
    uploadBuddyModelMemory.single('audio'),
    async (req: AuthedRequest, res) => {
      try {
        const body = (req.body || {}) as Record<string, unknown>;
        res.status(201).json(
          await adminAddBuddyVoice({
            modelId: typeof body.modelId === 'string' ? body.modelId : '',
            key: body.key,
            name: body.name,
            buffer: req.file?.buffer,
          })
        );
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to add this voice.' });
      }
    }
  );

  router.delete('/khuljasimsim/buddy-voices/:id', requireAdmin, async (req: AuthedRequest, res) => {
    try {
      res.json(await adminDeleteBuddyVoice(String(req.params.id || '')));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to delete this voice.' });
    }
  });

  router.post('/khuljasimsim/buddy-codes', requireAdmin, async (req: AuthedRequest, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
```


### File: `server.ts`

**Edit 17** — in `server.ts` replace this block:

```ts

import { applyAdminSecretOverrides } from './server/adminSecrets.ts';
import { serveBuddyModel, serveMateClips } from './server/buddyModelMirror.ts';
import { serveAdminBuddyModel, serveSharedBuddyClips } from './server/buddyModels.ts';
import {
  createLimiter,
  extractClientIp,
```

with:

```ts

import { applyAdminSecretOverrides } from './server/adminSecrets.ts';
import { serveBuddyModel, serveMateClips } from './server/buddyModelMirror.ts';
import { serveAdminBuddyModel, serveBuddyVoice, serveSharedBuddyClips } from './server/buddyModels.ts';
import {
  createLimiter,
  extractClientIp,
```

**Edit 18** — in `server.ts` replace this block:

```ts
  app.get('/buddy/models/:file', (req, res) => {
    void serveAdminBuddyModel(req, res);
  });

  const httpServer = http.createServer(app);
  httpServer.headersTimeout = 20_000;
```

with:

```ts
  app.get('/buddy/models/:file', (req, res) => {
    void serveAdminBuddyModel(req, res);
  });
  // Voice lines of buddy models (per animation + tap lines), added by the admin.
  app.get('/buddy/voices/:file', (req, res) => {
    void serveBuddyVoice(req, res);
  });

  const httpServer = http.createServer(app);
  httpServer.headersTimeout = 20_000;
```


### File: `src/lib/buddyModels.ts`

**Edit 19** — in `src/lib/buddyModels.ts` replace this block:

```ts
export const DEFAULT_BUDDY_MODEL_ID = 'neziko';
export const DEFAULT_BUDDY_MODEL_URL = '/buddy/neziko.glb';

export interface BuddyModelItem {
  id: string;
  name: string;
  description: string;
```

with:

```ts
export const DEFAULT_BUDDY_MODEL_ID = 'neziko';
export const DEFAULT_BUDDY_MODEL_URL = '/buddy/neziko.glb';

/** A voice line of a model: `key` = animation key it plays with, or 'tap' (random line on tap). */
export interface BuddyVoice {
  id: string;
  key: string;
  url: string;
}

export interface BuddyModelItem {
  /** Voice lines the admin attached (per animation, and 'tap' lines). */
  voices?: BuddyVoice[];
  id: string;
  name: string;
  description: string;
```

**Edit 20** — in `src/lib/buddyModels.ts` replace this block:

```ts
  scale: number;
  animConfig?: BuddyAnimConfig;
  sharedClipsUrl?: string;
}

function safeConfig(v: unknown): BuddyAnimConfig {
```

with:

```ts
  scale: number;
  animConfig?: BuddyAnimConfig;
  sharedClipsUrl?: string;
  voices?: BuddyVoice[];
}

function safeVoices(v: unknown): BuddyVoice[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter(
      (x): x is BuddyVoice =>
        !!x &&
        typeof x === 'object' &&
        typeof (x as BuddyVoice).id === 'string' &&
        typeof (x as BuddyVoice).key === 'string' &&
        typeof (x as BuddyVoice).url === 'string' &&
        (x as BuddyVoice).url.startsWith('/buddy/voices/')
    )
    .slice(0, 80)
    .map((x) => ({ id: x.id, key: x.key, url: x.url }));
}

function safeConfig(v: unknown): BuddyAnimConfig {
```

**Edit 21** — in `src/lib/buddyModels.ts` replace this block:

```ts
        scale: safeScale(parsed.scale),
        animConfig: safeConfig(parsed.animConfig),
        sharedClipsUrl: safeSharedUrl(parsed.sharedClipsUrl),
      };
    }
  } catch {
```

with:

```ts
        scale: safeScale(parsed.scale),
        animConfig: safeConfig(parsed.animConfig),
        sharedClipsUrl: safeSharedUrl(parsed.sharedClipsUrl),
        voices: safeVoices(parsed.voices),
      };
    }
  } catch {
```

**Edit 22** — in `src/lib/buddyModels.ts` replace this block:

```ts
    next.scale === current.scale &&
    next.name === current.name &&
    JSON.stringify(next.animConfig || {}) === JSON.stringify(current.animConfig || {}) &&
    (next.sharedClipsUrl || '') === (current.sharedClipsUrl || '')
  ) {
    return;
  }
```

with:

```ts
    next.scale === current.scale &&
    next.name === current.name &&
    JSON.stringify(next.animConfig || {}) === JSON.stringify(current.animConfig || {}) &&
    (next.sharedClipsUrl || '') === (current.sharedClipsUrl || '') &&
    JSON.stringify(next.voices || []) === JSON.stringify(current.voices || [])
  ) {
    return;
  }
```

**Edit 23** — in `src/lib/buddyModels.ts` replace this block:

```ts
          scale: safeScale(sel.scale),
          animConfig: safeConfig(sel.animConfig),
          sharedClipsUrl,
        }
      : { ...DEFAULT_SELECTED, sharedClipsUrl }
  );
}

```

with:

```ts
          scale: safeScale(sel.scale),
          animConfig: safeConfig(sel.animConfig),
          sharedClipsUrl,
          voices: safeVoices(sel.voices),
        }
      : {
          ...DEFAULT_SELECTED,
          sharedClipsUrl,
          voices: safeVoices(state.models.find((m) => m.id === DEFAULT_BUDDY_MODEL_ID)?.voices),
        }
  );
}

```

**Edit 24** — in `src/lib/buddyModels.ts` replace this block:

```ts
  return v;
}

export function formatModelSize(bytes: number): string {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
```

with:

```ts
  return v;
}

const EMPTY_VOICES: BuddyVoice[] = [];

/** Voice lines of the selected model (per animation key + 'tap' lines). */
export function useSelectedBuddyVoices(): BuddyVoice[] {
  const [v, setV] = useState<BuddyVoice[]>(() => current.voices || EMPTY_VOICES);
  useEffect(() => {
    const fn = (m: SelectedModel) => setV(m.voices || EMPTY_VOICES);
    listeners.add(fn);
    setV(current.voices || EMPTY_VOICES);
    return () => {
      listeners.delete(fn);
    };
  }, []);
  return v;
}

export function formatModelSize(bytes: number): string {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
```


### File: `src/lib/p2pBuddyPrefs.ts`

**Edit 25** — in `src/lib/p2pBuddyPrefs.ts` replace this block:

```ts
  enabled: boolean;
  hidden: boolean;
  soundEnabled: boolean;
  animationFrequency: BuddyAnimationFrequency;
  petCount: number;
  xRatio: number;
```

with:

```ts
  enabled: boolean;
  hidden: boolean;
  soundEnabled: boolean;
  /** Character voice lines (separate from the little sound effects). */
  voiceEnabled: boolean;
  animationFrequency: BuddyAnimationFrequency;
  petCount: number;
  xRatio: number;
```

**Edit 26** — in `src/lib/p2pBuddyPrefs.ts` replace this block:

```ts
  enabled: true,
  hidden: false,
  soundEnabled: true,
  animationFrequency: 'normal',
  petCount: 0,
  xRatio: 0.85,
```

with:

```ts
  enabled: true,
  hidden: false,
  soundEnabled: true,
  voiceEnabled: true,
  animationFrequency: 'normal',
  petCount: 0,
  xRatio: 0.85,
```

**Edit 27** — in `src/lib/p2pBuddyPrefs.ts` replace this block:

```ts
        typeof parsed.soundEnabled === 'boolean'
          ? parsed.soundEnabled
          : DEFAULT_PREFS.soundEnabled,
      animationFrequency: sanitizeFrequency(parsed.animationFrequency),
      petCount:
        typeof parsed.petCount === 'number' && Number.isFinite(parsed.petCount) && parsed.petCount >= 0
```

with:

```ts
        typeof parsed.soundEnabled === 'boolean'
          ? parsed.soundEnabled
          : DEFAULT_PREFS.soundEnabled,
      voiceEnabled: typeof parsed.voiceEnabled === 'boolean' ? parsed.voiceEnabled : DEFAULT_PREFS.voiceEnabled,
      animationFrequency: sanitizeFrequency(parsed.animationFrequency),
      petCount:
        typeof parsed.petCount === 'number' && Number.isFinite(parsed.petCount) && parsed.petCount >= 0
```

**Edit 28** — in `src/lib/p2pBuddyPrefs.ts` replace this block:

```ts
  });
}

export function setBuddyAnimationFrequency(animationFrequency: BuddyAnimationFrequency): void {
  persistAndNotify({
    ...cachedPrefs,
```

with:

```ts
  });
}

export function setBuddyVoiceEnabled(voiceEnabled: boolean): void {
  persistAndNotify({
    ...cachedPrefs,
    voiceEnabled,
  });
}

export function setBuddyAnimationFrequency(animationFrequency: BuddyAnimationFrequency): void {
  persistAndNotify({
    ...cachedPrefs,
```


### File: `src/lib/buddySfx.ts`

**Edit 29** — in `src/lib/buddySfx.ts` replace this block:

```ts
// Lightweight zero-asset Web Audio cute micro-sounds for P2P Buddy – Chitanda

let sharedAudioCtx: AudioContext | null = null;
```

with:

```ts
import { isBuddyVoiceBlocked, setBuddyVoiceBlocked } from './buddyVoice.ts';
// Lightweight zero-asset Web Audio cute micro-sounds for P2P Buddy – Chitanda

let sharedAudioCtx: AudioContext | null = null;
```

**Edit 30** — in `src/lib/buddySfx.ts` replace this block:

```ts

export function setBuddyAudioBlockedForCall(blocked: boolean): void {
  buddyBlockedForCall = blocked;
  if (blocked) {
    closeBuddyAudio();
  }
```

with:

```ts

export function setBuddyAudioBlockedForCall(blocked: boolean): void {
  buddyBlockedForCall = blocked;
  setBuddyVoiceBlocked('call', blocked);
  if (blocked) {
    closeBuddyAudio();
  }
```

**Edit 31** — in `src/lib/buddySfx.ts` replace this block:

```ts
export type BuddySfxKind = 'tap' | 'pet' | 'jump' | 'drag' | 'secret' | 'score';

export function playBuddySfx(kind: BuddySfxKind, enabled: boolean): void {
  if (!enabled || buddyBlockedForCall) return;
  const ctx = getAudioContext();
  if (!ctx) return;

```

with:

```ts
export type BuddySfxKind = 'tap' | 'pet' | 'jump' | 'drag' | 'secret' | 'score';

export function playBuddySfx(kind: BuddySfxKind, enabled: boolean): void {
  if (!enabled || buddyBlockedForCall || isBuddyVoiceBlocked()) return;
  const ctx = getAudioContext();
  if (!ctx) return;

```


### File: `src/components/P2PBuddyChitanda.tsx`

**Edit 32** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```ts
import React, { Component, Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../lib/api.ts';
import { playBuddySfx } from '../lib/buddySfx.ts';
import { shouldYieldToScroll } from '../lib/perf.ts';
import {
  DEFAULT_BUDDY_MODEL_URL,
  useSelectedBuddyEmoteSettings,
  useSelectedBuddyModelScale,
  useSelectedBuddyModelUrl,
} from '../lib/buddyModels.ts';
```

with:

```ts
import React, { Component, Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../lib/api.ts';
import { playBuddySfx } from '../lib/buddySfx.ts';
import { playBuddyVoice, stopBuddyVoice, VOICE_TAP_KEY } from '../lib/buddyVoice.ts';
import { shouldYieldToScroll } from '../lib/perf.ts';
import {
  DEFAULT_BUDDY_MODEL_URL,
  useSelectedBuddyEmoteSettings,
  useSelectedBuddyVoices,
  useSelectedBuddyModelScale,
  useSelectedBuddyModelUrl,
} from '../lib/buddyModels.ts';
```

**Edit 33** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```ts
  // Admin-set display size of the selected model (1 = default sprite size).
  const selectedModelScale = useSelectedBuddyModelScale();
  const emoteSettings = useSelectedBuddyEmoteSettings();
  // Animations the current model can play (own → admin-shared → base), reported by the mate engine.
  const emotesRef = useRef<MateEmoteMeta[]>([]);
  const emotePlaylistRef = useRef<string[]>([]);
```

with:

```ts
  // Admin-set display size of the selected model (1 = default sprite size).
  const selectedModelScale = useSelectedBuddyModelScale();
  const emoteSettings = useSelectedBuddyEmoteSettings();
  // Character voice lines (admin: per animation + 'tap' lines).
  const voices = useSelectedBuddyVoices();
  // Animations the current model can play (own → admin-shared → base), reported by the mate engine.
  const emotesRef = useRef<MateEmoteMeta[]>([]);
  const emotePlaylistRef = useRef<string[]>([]);
```

**Edit 34** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```ts

  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const miniGameRef = useRef(miniGame);
  miniGameRef.current = miniGame;

```

with:

```ts

  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const voicesRef = useRef(voices);
  voicesRef.current = voices;
  /** Plays a voice line for an animation key (or 'tap'), if the admin added one and voice is on. */
  const speak = useCallback((key: string, interrupt = true): boolean => {
    if (!prefsRef.current.voiceEnabled || !key) return false;
    return playBuddyVoice(voicesRef.current, key, { interrupt });
  }, []);
  useEffect(() => {
    if (!prefs.voiceEnabled || !prefs.enabled || prefs.hidden) stopBuddyVoice();
  }, [prefs.voiceEnabled, prefs.enabled, prefs.hidden]);
  useEffect(() => () => stopBuddyVoice(), []);
  const miniGameRef = useRef(miniGame);
  miniGameRef.current = miniGame;

```

**Edit 35** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```ts
            if (pendingPerchClipRef.current) {
              s.perchClip = pendingPerchClipRef.current;
              pendingPerchClipRef.current = '';
              s.stateUntil = now + 16000;
            } else if (!typingNow && !s.perchSleep && seated.length && Math.random() < 0.5) {
              s.perchClip = seated[Math.floor(Math.random() * seated.length)].id;
```

with:

```ts
            if (pendingPerchClipRef.current) {
              s.perchClip = pendingPerchClipRef.current;
              pendingPerchClipRef.current = '';
              const picked = emotesRef.current.find((m) => m.id === s.perchClip);
              if (picked) speak(picked.key);
              s.stateUntil = now + 16000;
            } else if (!typingNow && !s.perchSleep && seated.length && Math.random() < 0.5) {
              s.perchClip = seated[Math.floor(Math.random() * seated.length)].id;
```

**Edit 36** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```ts
        showBubble('No place to sit here~ open a chat and try again!', 2600);
        return;
      }
      playEmote(meta, true);
    },
    [getPerchGeometry, playEmote, setBehaviorState, showBubble]
  );

  const triggerPetReaction = useCallback(() => {
```

with:

```ts
        showBubble('No place to sit here~ open a chat and try again!', 2600);
        return;
      }
      if (playEmote(meta, true)) speak(meta.key);
    },
    [getPerchGeometry, playEmote, setBehaviorState, showBubble, speak]
  );

  const triggerPetReaction = useCallback(() => {
```

**Edit 37** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```ts
      void triggerSmartCompanionReaction('doubleTap');
    } else if (d.headZone) {
      triggerPetReaction();
    } else {
      const pick: BehaviorState =
        Math.random() < 0.4 ? 'wave' : Math.random() < 0.72 ? 'curious' : 'excited';
```

with:

```ts
      void triggerSmartCompanionReaction('doubleTap');
    } else if (d.headZone) {
      triggerPetReaction();
      speak(VOICE_TAP_KEY, false);
    } else {
      const pick: BehaviorState =
        Math.random() < 0.4 ? 'wave' : Math.random() < 0.72 ? 'curious' : 'excited';
```

**Edit 38** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```ts
      setBehaviorState(pick, 2200);
      spawnParticle(pick === 'curious' ? '?' : '♥');
      playBuddySfx('tap', prefsRef.current.soundEnabled);
      void triggerSmartCompanionReaction('tap');
    }
  };
```

with:

```ts
      setBehaviorState(pick, 2200);
      spawnParticle(pick === 'curious' ? '?' : '♥');
      playBuddySfx('tap', prefsRef.current.soundEnabled);
      speak(VOICE_TAP_KEY, false);
      void triggerSmartCompanionReaction('tap');
    }
  };
```

**Edit 39** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```ts
              simRef.current.winkUntil = Date.now() + 450;
              setBehaviorState('wave', 2000);
              playBuddySfx('tap', prefs.soundEnabled);
              void triggerSmartCompanionReaction('tap');
            }
          }}
```

with:

```ts
              simRef.current.winkUntil = Date.now() + 450;
              setBehaviorState('wave', 2000);
              playBuddySfx('tap', prefs.soundEnabled);
              speak(VOICE_TAP_KEY, false);
              void triggerSmartCompanionReaction('tap');
            }
          }}
```


### File: `src/components/IosSettingsSheet.tsx`

**Edit 40** — in `src/components/IosSettingsSheet.tsx` replace this block:

```ts
  Gift,
  Info,
  LogOut,
  Moon,
  Search,
  Settings,
```

with:

```ts
  Gift,
  Info,
  LogOut,
  Mic,
  MicOff,
  Moon,
  Search,
  Settings,
```

**Edit 41** — in `src/components/IosSettingsSheet.tsx` replace this block:

```ts
} from 'lucide-react';
import type { UserProfile } from '../types/index.ts';
import type { BuddyAnimationFrequency, BuddyPrefs } from '../lib/p2pBuddyPrefs.ts';
import { Avatar } from './Avatar.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';
```

with:

```ts
} from 'lucide-react';
import type { UserProfile } from '../types/index.ts';
import type { BuddyAnimationFrequency, BuddyPrefs } from '../lib/p2pBuddyPrefs.ts';
import { setBuddyVoiceEnabled } from '../lib/p2pBuddyPrefs.ts';
import { Avatar } from './Avatar.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';
```

**Edit 42** — in `src/components/IosSettingsSheet.tsx` replace this block:

```ts
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={onCycleBuddyActivity}
```

with:

```ts
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setBuddyVoiceEnabled(!buddyPrefs.voiceEnabled)}
                        className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[46px]"
                      >
                        <span className="flex items-center gap-3 text-sm">
                          {buddyPrefs.voiceEnabled ? (
                            <Mic className="w-4 h-4 text-[#21C063]" />
                          ) : (
                            <MicOff className="w-4 h-4 text-slate-400" />
                          )}
                          Buddy Voice
                        </span>
                        <span className="text-xs text-slate-500 dark:text-zinc-400">
                          {buddyPrefs.voiceEnabled ? 'ON' : 'OFF'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={onCycleBuddyActivity}
```


### File: `src/components/AdminBuddyModelsTab.tsx`

**Edit 43** — in `src/components/AdminBuddyModelsTab.tsx` replace this block:

```ts
import { adminApiRequest } from '../lib/api.ts';
import { checkMateModel, optimizeModelFile } from '../lib/mate/optimizeModel.ts';
import { useToast } from '../context/ToastContext.tsx';
import { AdminBuddyAnimationsPanel, AdminSharedClipsList, type AdminSharedClip } from './AdminBuddyAnimationsPanel.tsx';
import type { BuddyAnimConfig } from '../lib/mate/mateClips.ts';

// Live preview of the picked model (lazy: the 3D engine loads only when the admin picks a file).
```

with:

```ts
import { adminApiRequest } from '../lib/api.ts';
import { checkMateModel, optimizeModelFile } from '../lib/mate/optimizeModel.ts';
import { useToast } from '../context/ToastContext.tsx';
import {
  AdminBuddyAnimationsPanel,
  AdminSharedClipsList,
  type AdminBuddyVoice,
  type AdminSharedClip,
} from './AdminBuddyAnimationsPanel.tsx';
import type { BuddyAnimConfig } from '../lib/mate/mateClips.ts';

// Live preview of the picked model (lazy: the 3D engine loads only when the admin picks a file).
```

**Edit 44** — in `src/components/AdminBuddyModelsTab.tsx` replace this block:

```ts
  codes: AdminBuddyCode[];
  sharedClips?: AdminSharedClip[];
  sharedClipsUrl?: string;
}

function fmtSize(bytes: number): string {
```

with:

```ts
  codes: AdminBuddyCode[];
  sharedClips?: AdminSharedClip[];
  sharedClipsUrl?: string;
  voices?: AdminBuddyVoice[];
}

function fmtSize(bytes: number): string {
```

**Edit 45** — in `src/components/AdminBuddyModelsTab.tsx` replace this block:

```ts
                sharedClips={data?.sharedClips || []}
                sharedClipsUrl={data?.sharedClipsUrl || ''}
                otherModels={otherModelsFor('neziko')}
                onData={setData}
              />
            </div>
```

with:

```ts
                sharedClips={data?.sharedClips || []}
                sharedClipsUrl={data?.sharedClipsUrl || ''}
                otherModels={otherModelsFor('neziko')}
                voices={(data?.voices || []).filter((v) => v.modelId === 'neziko')}
                onData={setData}
              />
            </div>
```

**Edit 46** — in `src/components/AdminBuddyModelsTab.tsx` replace this block:

```ts
                  sharedClips={data?.sharedClips || []}
                  sharedClipsUrl={data?.sharedClipsUrl || ''}
                  otherModels={otherModelsFor(m.id)}
                  onData={setData}
                />
              )}
```

with:

```ts
                  sharedClips={data?.sharedClips || []}
                  sharedClipsUrl={data?.sharedClipsUrl || ''}
                  otherModels={otherModelsFor(m.id)}
                  voices={(data?.voices || []).filter((v) => v.modelId === m.id)}
                  onData={setData}
                />
              )}
```


### File: `src/components/MikoVoiceCallModal.tsx`

**Edit 47** — in `src/components/MikoVoiceCallModal.tsx` replace this block:

```ts
import { Mic, MicOff, Phone, PhoneOff, X } from 'lucide-react';
import type { MikoCallStatus } from '../types/index.ts';
import { getAuthToken } from '../lib/api.ts';
import {
  startMikoVoiceCallSession,
  type MikoCallAgentState,
```

with:

```ts
import { Mic, MicOff, Phone, PhoneOff, X } from 'lucide-react';
import type { MikoCallStatus } from '../types/index.ts';
import { getAuthToken } from '../lib/api.ts';
import { setBuddyVoiceBlocked } from '../lib/buddyVoice.ts';
import {
  startMikoVoiceCallSession,
  type MikoCallAgentState,
```

**Edit 48** — in `src/components/MikoVoiceCallModal.tsx` replace this block:

```ts
    }
  };

  useEffect(() => {
    return () => {
      stopTimer();
```

with:

```ts
    }
  };

  // The desktop buddy stays silent (no voice lines, no sounds) while Miko is on the line.
  useEffect(() => {
    setBuddyVoiceBlocked('miko', inCall);
    return () => setBuddyVoiceBlocked('miko', false);
  }, [inCall]);

  useEffect(() => {
    return () => {
      stopTimer();
```


---

## Part C — checks after applying
- `npm run lint` (tsc --noEmit) passes.
- `src/db/schema.ts` exports `buddyVoices`.
- `server/buddyModels.ts` contains `VOICE_PACKS` with `rem-v1`, `nezuko-v1` (builtin: true) and `honami-v1`.
- `server.ts` has `app.get('/buddy/voices/:file', …)`; `server/routes.ts` has POST/DELETE `/khuljasimsim/buddy-voices`.
- `src/lib/buddyVoice.ts` exports `setBuddyVoiceBlocked`; `MikoVoiceCallModal.tsx` calls it.
- After publishing: the default Nezuko buddy talks when tapped. Upload `chibi_rem.glb` as "Rem" and the Honami
  GLB as "Honami Ichinose" (they were lost in the old republish) — their lines appear by themselves seconds later.
