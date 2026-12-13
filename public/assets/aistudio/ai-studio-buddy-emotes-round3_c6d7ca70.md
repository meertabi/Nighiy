# P2P Buddy — round 3: the model's own animations, shared animations, random rotation, animation wheel

Apply this whole document to the project **exactly as written**. It is ONE self-contained update on top of the current code (commit `803f01a`, "add model scale support and improve seating mechanics", already applied). It adds 2 new files and edits 9 existing files.

## What this update does

1. **Each model plays its own animations.** Many model files come with animations inside them (for example a model with Catwalk, Snake Hip Hop Dance, Bashful, Crying, Sitting Talking…). The mate engine now reads them, converts them once to the normal humanoid format (in the background, after the model is shown, so loading stays fast), and plays them on that model — not only the shared default library. The conversion is exact: the bones match the original file. Root motion is removed so a "Catwalk" plays in place and the buddy herself strolls across the screen at the walk's own speed. Empty "T-pose" clips are ignored. Sitting animations are detected automatically and are only played while she sits on one of the fixed spots (tab bar, "Chats" title, search box, message box) — never in empty space. Run / sprint clips are never used (walk only, as before).
2. **Random rotation.** While idle, now and then she plays one of her own animations (shuffled playlist, no repeats until all were played). When she sits on a spot she sometimes uses the model's own sitting animation.
3. **Share an animation with every model (admin).** Admin → Buddy Models → **Animations** (new button on each model) opens a panel with a small live preview and the list of animations inside that model. For each one: **▶ preview**, **On/Off** (turn it off for this model), **Share with all**. A shared animation (e.g. Catwalk or a dance) is stored once on the server (≈ 85 KB, Cloud SQL mirrored) and every model can then play it, including Nezuko. A new list "Animations shared with every model" lets the admin turn them on/off or delete them. All shared animations are delivered in one small cached gzip file `/buddy/shared-clips.json?v=<version>`.
4. **Animation wheel (GTA-weapon-wheel style).** A radial wheel with numbered slots (1–8 per page, ‹ › / mouse wheel / arrow keys for more pages) lists: the model's own animations → shared animations → the base emotes (wave, bow, clap, laugh, dances, backflip…). The hovered slot's name shows in the middle.
   - **Phone / APK / PWA:** **long-press** the buddy (hold still ~0.6 s). Keep the finger down and slide onto a number, then lift — or lift first and tap a number.
   - **PC:** **triple-click** the buddy, then click a number (keys 1–8 also work).
   - **Dragging never opens it**: moving the finger more than 8 px cancels the long press and starts the normal drag. Tap outside the wheel or press Esc to close it.
   - A walking animation (Catwalk…) makes her stroll across the screen; a sitting one makes her walk to the nearest visible spot and sit there with it (if no spot is visible she says so in a bubble); the others play in place for one or more full loops.

## Rules for applying

- **No new packages. No manual database migration.** On startup the server adds the `hidden_clips` column to `buddy_models` and creates the table `buddy_shared_clips` automatically (SQLite and Cloud SQL, `IF NOT EXISTS`).
- Do **not** refactor or reformat unrelated code. Keep every other feature, style and text exactly as it is.
- Part A: create the 2 new files with exactly the given content.
- Part B: each edit gives a **FIND** block that appears exactly once in the file, and a **REPLACE WITH** block. Apply the edits of a file in the given order, and replace only that text.
- Finally, run `npm run lint` and `npm run build`. Both must pass with zero errors.

---

## Part A — New files

### New file `src/components/BuddyEmoteWheel.tsx`

````tsx
/**
 * BuddyEmoteWheel — GTA-weapon-wheel style radial menu to make the buddy play one specific
 * animation. Opened by a long press on the buddy (phone / APK / PWA) or a triple click (PC).
 *
 *  - 8 numbered slots per page (1, 2, 3 …); the hovered slot's name shows in the middle.
 *  - Touch: keep the finger down after the long press and slide onto a number, then lift —
 *    or lift first and tap a number. Mouse: hover + click. Wheel / ‹ › / arrow keys change page.
 *  - Tap outside the ring or press Esc to close.
 */
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';

export interface EmoteWheelItem {
  id: string;
  label: string;
}

export interface EmoteWheelHandle {
  /** Pointer position while the opening finger is still down (long press → slide). */
  hover: (clientX: number, clientY: number) => void;
  /** The opening finger was lifted: pick the slot under it (if any), else keep the wheel open. */
  release: (clientX: number, clientY: number) => void;
}

interface Props {
  items: EmoteWheelItem[];
  anchorX: number;
  anchorY: number;
  onPick: (id: string) => void;
  onClose: () => void;
}

const SLOTS = 8;
const GAP_DEG = 2.4;

function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

function sectorPath(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  const [x0, y0] = polar(cx, cy, r1, a0);
  const [x1, y1] = polar(cx, cy, r1, a1);
  const [x2, y2] = polar(cx, cy, r0, a1);
  const [x3, y3] = polar(cx, cy, r0, a0);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M${x0},${y0} A${r1},${r1} 0 ${large} 1 ${x1},${y1} L${x2},${y2} A${r0},${r0} 0 ${large} 0 ${x3},${y3} Z`;
}

function shortLabel(label: string): string {
  return label.length > 11 ? `${label.slice(0, 10)}…` : label;
}

export const BuddyEmoteWheel = forwardRef<EmoteWheelHandle, Props>(function BuddyEmoteWheel(
  { items, anchorX, anchorY, onPick, onClose },
  ref
) {
  const [page, setPage] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const [shown, setShown] = useState(false);
  const pages = Math.max(1, Math.ceil(items.length / SLOTS));

  const vw = typeof window !== 'undefined' ? window.innerWidth : 400;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const R = Math.max(104, Math.min(138, Math.min(vw, vh) / 2 - 18));
  const r0 = R * 0.4;
  const cx = Math.min(Math.max(anchorX, R + 10), vw - R - 10);
  const cy = Math.min(Math.max(anchorY, R + 14), vh - R - 14);

  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const slotAt = useCallback(
    (x: number, y: number): number | 'center' | 'outside' => {
      const dx = x - cx;
      const dy = y - cy;
      const d = Math.hypot(dx, dy);
      if (d < r0) return 'center';
      if (d > R * 1.22) return 'outside';
      let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90 + 360 / SLOTS / 2;
      deg = ((deg % 360) + 360) % 360;
      const slot = Math.floor(deg / (360 / SLOTS));
      return page * SLOTS + slot < items.length ? slot : 'outside';
    },
    [cx, cy, r0, R, page, items.length]
  );

  const pickSlot = useCallback(
    (slot: number) => {
      const item = items[page * SLOTS + slot];
      if (item) onPick(item.id);
    },
    [items, page, onPick]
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
    }),
    [slotAt, pickSlot]
  );

  const changePage = useCallback(
    (delta: number) => {
      if (pages <= 1) return;
      setPage((p) => (p + delta + pages) % pages);
      setHover(null);
    },
    [pages]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') changePage(1);
      else if (e.key === 'ArrowLeft') changePage(-1);
      else if (/^[1-8]$/.test(e.key)) pickSlot(Number(e.key) - 1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, changePage, pickSlot]);

  const slotItems = useMemo(
    () => Array.from({ length: SLOTS }, (_, i) => items[page * SLOTS + i] || null),
    [items, page]
  );
  const hoveredItem = hover !== null ? slotItems[hover] : null;
  const step = 360 / SLOTS;

  return (
    <div
      className="fixed inset-0 z-[60] pointer-events-auto select-none"
      style={{
        background: `radial-gradient(circle at ${cx}px ${cy}px, rgba(0,0,0,0.42) 0, rgba(0,0,0,0.28) ${R * 1.6}px, rgba(0,0,0,0.12) 100%)`,
        opacity: shown ? 1 : 0,
        transition: 'opacity 140ms ease',
        touchAction: 'none',
        WebkitTouchCallout: 'none',
        WebkitUserSelect: 'none',
      }}
      role="dialog"
      aria-label="Buddy animations"
      onContextMenu={(e) => e.preventDefault()}
      onPointerMove={(e) => {
        const s = slotAt(e.clientX, e.clientY);
        setHover(typeof s === 'number' ? s : null);
      }}
      onPointerUp={(e) => {
        const s = slotAt(e.clientX, e.clientY);
        if (typeof s === 'number') pickSlot(s);
        else if (s === 'outside') onClose();
      }}
      onWheel={(e) => changePage(e.deltaY > 0 ? 1 : -1)}
    >
      <svg
        width={vw}
        height={vh}
        className="absolute inset-0"
        style={{
          transform: `scale(${shown ? 1 : 0.86})`,
          transformOrigin: `${cx}px ${cy}px`,
          transition: 'transform 160ms cubic-bezier(.2,.9,.3,1.2)',
        }}
      >
        <circle cx={cx} cy={cy} r={R + 3} fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth={1.5} />
        {slotItems.map((item, i) => {
          const a0 = -90 - step / 2 + i * step + GAP_DEG / 2;
          const a1 = a0 + step - GAP_DEG;
          const mid = (a0 + a1) / 2;
          const [tx, ty] = polar(cx, cy, (r0 + R) / 2, mid);
          const active = hover === i && item;
          return (
            <g key={i} opacity={item ? 1 : 0.35}>
              <path
                d={sectorPath(cx, cy, r0, R, a0, a1)}
                fill={active ? 'rgba(0,168,132,0.94)' : 'rgba(14,17,23,0.8)'}
                stroke={active ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.14)'}
                strokeWidth={active ? 2 : 1}
              />
              {item && (
                <>
                  <text
                    x={tx}
                    y={ty + 2}
                    textAnchor="middle"
                    fontSize={R > 120 ? 24 : 21}
                    fontWeight={800}
                    fill="#ffffff"
                    style={{ fontVariantNumeric: 'tabular-nums' }}
                  >
                    {page * SLOTS + i + 1}
                  </text>
                  <text
                    x={tx}
                    y={ty + 17}
                    textAnchor="middle"
                    fontSize={9.5}
                    fontWeight={600}
                    fill="rgba(255,255,255,0.78)"
                  >
                    {shortLabel(item.label)}
                  </text>
                </>
              )}
            </g>
          );
        })}
        <circle cx={cx} cy={cy} r={r0 - 5} fill="rgba(14,17,23,0.86)" stroke="rgba(255,255,255,0.2)" strokeWidth={1} />
        <text x={cx} y={cy - (pages > 1 ? 5 : -4)} textAnchor="middle" fontSize={11.5} fontWeight={700} fill="#ffffff">
          {hoveredItem ? shortLabel(hoveredItem.label) : 'Animations'}
        </text>
        {pages > 1 && (
          <text x={cx} y={cy + 13} textAnchor="middle" fontSize={10} fontWeight={600} fill="rgba(255,255,255,0.7)">
            {page + 1} / {pages}
          </text>
        )}
      </svg>
      {pages > 1 && (
        <>
          <button
            type="button"
            aria-label="Previous page"
            className="absolute flex items-center justify-center rounded-full text-white/90 active:scale-95"
            style={{ left: cx - r0 + 8, top: cy - 16, width: 26, height: 32, fontSize: 20, lineHeight: 1 }}
            onPointerUp={(e) => {
              e.stopPropagation();
              changePage(-1);
            }}
          >
            ‹
          </button>
          <button
            type="button"
            aria-label="Next page"
            className="absolute flex items-center justify-center rounded-full text-white/90 active:scale-95"
            style={{ left: cx + r0 - 34, top: cy - 16, width: 26, height: 32, fontSize: 20, lineHeight: 1 }}
            onPointerUp={(e) => {
              e.stopPropagation();
              changePage(1);
            }}
          >
            ›
          </button>
        </>
      )}
    </div>
  );
});

export default BuddyEmoteWheel;
````

### New file `src/components/AdminBuddyAnimationsPanel.tsx`

````tsx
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
````

---

## Part B — Edits to existing files

### `server.ts` (3 edits)

#### Edit B1 — `server.ts`

**FIND:**

````ts
import { applyAdminSecretOverrides } from './server/adminSecrets.ts';
import { serveBuddyModel, serveMateClips } from './server/buddyModelMirror.ts';
import { serveAdminBuddyModel } from './server/buddyModels.ts';
import {
  createLimiter,
````

**REPLACE WITH:**

````ts
import { applyAdminSecretOverrides } from './server/adminSecrets.ts';
import { serveBuddyModel, serveMateClips } from './server/buddyModelMirror.ts';
import { serveAdminBuddyModel, serveSharedBuddyClips } from './server/buddyModels.ts';
import {
  createLimiter,
````

#### Edit B2 — `server.ts`

**FIND:**

````ts
    refillPerSec: 300 / (10 * 60),
  });
  app.get(['/buddy/models/:file', '/buddy/*.glb', '/buddy/mate-clips.json'], (req, res, next) => {
    const ip = extractClientIp(req);
    const userId = getSessionUserIdFast(req);
````

**REPLACE WITH:**

````ts
    refillPerSec: 300 / (10 * 60),
  });
  app.get(['/buddy/models/:file', '/buddy/*.glb', '/buddy/mate-clips.json', '/buddy/shared-clips.json'], (req, res, next) => {
    const ip = extractClientIp(req);
    const userId = getSessionUserIdFast(req);
````

#### Edit B3 — `server.ts`

**FIND:**

````ts
  app.get('/buddy/mate-clips.json', (req, res) => {
    void serveMateClips(req, res);
  });
  // Extra buddy models added by the admin (unlocked with redeem codes).
````

**REPLACE WITH:**

````ts
  app.get('/buddy/mate-clips.json', (req, res) => {
    void serveMateClips(req, res);
  });
  // Animations the admin shared with every buddy model.
  app.get('/buddy/shared-clips.json', (req, res) => {
    void serveSharedBuddyClips(req, res);
  });
  // Extra buddy models added by the admin (unlocked with redeem codes).
````

### `server/buddyModels.ts` (17 edits)

#### Edit B4 — `server/buddyModels.ts`

**FIND:**

````ts
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
````

**REPLACE WITH:**

````ts
import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
````

#### Edit B5 — `server/buddyModels.ts`

**FIND:**

````ts
  sort_order: number;
  scale?: number;
  created_at: string;
  updated_at: string;
}
````

**REPLACE WITH:**

````ts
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
````

#### Edit B6 — `server/buddyModels.ts`

**FIND:**

````ts
  unlocked: boolean;
  scale: number;
}
````

**REPLACE WITH:**

````ts
  unlocked: boolean;
  scale: number;
  /** Names of the model's own animations the admin turned off. */
  hiddenClips: string[];
}
````

#### Edit B7 — `server/buddyModels.ts`

**FIND:**

````ts
  // column already exists
}

// ---------------------------------------------------------------------------
````

**REPLACE WITH:**

````ts
  // column already exists
}
// Per-model list of its own animations that the admin turned off.
try {
  db.exec("ALTER TABLE buddy_models ADD COLUMN hidden_clips TEXT NOT NULL DEFAULT '[]'");
} catch {
  // column already exists
}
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

// ---------------------------------------------------------------------------
````

#### Edit B8 — `server/buddyModels.ts`

**FIND:**

````ts
// ---------------------------------------------------------------------------
let hydratePromise: Promise<void> | null = null;

function cloudBg(task: () => Promise<unknown>): void {
````

**REPLACE WITH:**

````ts
// ---------------------------------------------------------------------------
let hydratePromise: Promise<void> | null = null;
/** Built /buddy/shared-clips.json pack (reset whenever shared animations change). */
let sharedPackCache: { version: string; json: Buffer; gz: Buffer } | null = null;

function cloudBg(task: () => Promise<unknown>): void {
````

#### Edit B9 — `server/buddyModels.ts`

**FIND:**

````ts
  );
  await pgDb.execute(sql.raw('ALTER TABLE buddy_models ADD COLUMN IF NOT EXISTS scale real NOT NULL DEFAULT 1'));
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_model_assets (
````

**REPLACE WITH:**

````ts
  );
  await pgDb.execute(sql.raw('ALTER TABLE buddy_models ADD COLUMN IF NOT EXISTS scale real NOT NULL DEFAULT 1'));
  await pgDb.execute(
    sql.raw("ALTER TABLE buddy_models ADD COLUMN IF NOT EXISTS hidden_clips text NOT NULL DEFAULT '[]'")
  );
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_shared_clips (
      id text PRIMARY KEY, name text NOT NULL, source_model_id text NOT NULL DEFAULT '',
      data text NOT NULL, size_bytes integer NOT NULL DEFAULT 0, enabled integer NOT NULL DEFAULT 1,
      sort_order integer NOT NULL DEFAULT 0, created_at text NOT NULL, updated_at text NOT NULL
    );`)
  );
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_model_assets (
````

#### Edit B10 — `server/buddyModels.ts`

**FIND:**

````ts
    hydratePromise = (async () => {
      await ensurePgTables();
      const [models, codes, redemptions, users] = await Promise.all([
        pgSelect('SELECT * FROM buddy_models'),
        pgSelect('SELECT * FROM buddy_redeem_codes'),
        pgSelect('SELECT * FROM buddy_code_redemptions'),
        pgSelect('SELECT * FROM buddy_user_models'),
      ]);
      const insModel = db.prepare(
        `INSERT OR REPLACE INTO buddy_models (id, name, description, source, source_url, size_bytes, version, status, is_free, sort_order, scale, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of models) {
````

**REPLACE WITH:**

````ts
    hydratePromise = (async () => {
      await ensurePgTables();
      const [models, codes, redemptions, users, sharedClips] = await Promise.all([
        pgSelect('SELECT * FROM buddy_models'),
        pgSelect('SELECT * FROM buddy_redeem_codes'),
        pgSelect('SELECT * FROM buddy_code_redemptions'),
        pgSelect('SELECT * FROM buddy_user_models'),
        pgSelect('SELECT * FROM buddy_shared_clips'),
      ]);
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
````

#### Edit B11 — `server/buddyModels.ts`

**FIND:**

````ts
          r.source_url ? String(r.source_url) : null, Number(r.size_bytes || 0), String(r.version),
          String(r.status || 'live'), Number(r.is_free || 0), Number(r.sort_order || 0),
          clampScale(r.scale), String(r.created_at), String(r.updated_at)
        );
      }
````

**REPLACE WITH:**

````ts
          r.source_url ? String(r.source_url) : null, Number(r.size_bytes || 0), String(r.version),
          String(r.status || 'live'), Number(r.is_free || 0), Number(r.sort_order || 0),
          clampScale(r.scale), JSON.stringify(parseNameList(r.hidden_clips)), String(r.created_at), String(r.updated_at)
        );
      }
````

#### Edit B12 — `server/buddyModels.ts`

**FIND:**

````ts
  if (!r) return;
  cloudBg(() =>
    pgDb!.execute(sql`INSERT INTO buddy_models (id, name, description, source, source_url, size_bytes, version, status, is_free, sort_order, scale, created_at, updated_at)
      VALUES (${r.id}, ${r.name}, ${r.description}, ${r.source}, ${r.source_url}, ${r.size_bytes}, ${r.version}, ${r.status}, ${r.is_free}, ${r.sort_order}, ${clampScale(r.scale)}, ${r.created_at}, ${r.updated_at})
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, source = EXCLUDED.source,
        source_url = EXCLUDED.source_url, size_bytes = EXCLUDED.size_bytes, version = EXCLUDED.version, status = EXCLUDED.status,
        is_free = EXCLUDED.is_free, sort_order = EXCLUDED.sort_order, scale = EXCLUDED.scale, updated_at = EXCLUDED.updated_at`)
  );
}
````

**REPLACE WITH:**

````ts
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
````

#### Edit B13 — `server/buddyModels.ts`

**FIND:**

````ts
// User API
// ---------------------------------------------------------------------------
export function getUserBuddyState(userId: string): { models: PublicBuddyModel[]; selectedId: string } {
  const { unlocked, selected } = readUserRow(userId);
  const models: PublicBuddyModel[] = [
````

**REPLACE WITH:**

````ts
// User API
// ---------------------------------------------------------------------------
export function getUserBuddyState(userId: string): {
  models: PublicBuddyModel[];
  selectedId: string;
  sharedClipsUrl: string;
} {
  const { unlocked, selected } = readUserRow(userId);
  const models: PublicBuddyModel[] = [
````

#### Edit B14 — `server/buddyModels.ts`

**FIND:**

````ts
      isFree: true,
      unlocked: true,
    },
  ];
````

**REPLACE WITH:**

````ts
      isFree: true,
      unlocked: true,
      hiddenClips: [],
    },
  ];
````

#### Edit B15 — `server/buddyModels.ts`

**FIND:**

````ts
      unlocked: true,
      scale: clampScale(r.scale),
    });
  }
  const selectedOk = models.find((m) => m.id === selected && m.unlocked);
  return { models, selectedId: selectedOk ? selectedOk.id : BUILTIN_MODEL_ID };
}
````

**REPLACE WITH:**

````ts
      unlocked: true,
      scale: clampScale(r.scale),
      hiddenClips: parseNameList(r.hidden_clips),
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
````

#### Edit B16 — `server/buddyModels.ts`

**FIND:**

````ts
    sortOrder: Number(r.sort_order || 0),
    scale: clampScale(r.scale),
    url: modelFileUrl(r),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
  const codes = (
````

**REPLACE WITH:**

````ts
    sortOrder: Number(r.sort_order || 0),
    scale: clampScale(r.scale),
    hiddenClips: parseNameList(r.hidden_clips),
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
````

#### Edit B17 — `server/buddyModels.ts`

**FIND:**

````ts
    builtin: { ...BUILTIN_MODEL, isDefault: true, isFree: true },
    models,
    codes,
  };
}
````

**REPLACE WITH:**

````ts
    builtin: { ...BUILTIN_MODEL, isDefault: true, isFree: true },
    models,
    codes,
    sharedClips,
  };
}
````

#### Edit B18 — `server/buddyModels.ts`

**FIND:**

````ts
  sortOrder?: number;
  scale?: number;
  isUpdate?: boolean;
}) {
````

**REPLACE WITH:**

````ts
  sortOrder?: number;
  scale?: number;
  hiddenClips?: unknown;
  isUpdate?: boolean;
}) {
````

#### Edit B19 — `server/buddyModels.ts`

**FIND:**

````ts
      ? clampScale(input.scale)
      : clampScale(existing?.scale);

  db.prepare(
    `INSERT INTO buddy_models (id, name, description, source, source_url, size_bytes, version, status, is_free, sort_order, scale, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, source = excluded.source,
       source_url = excluded.source_url, size_bytes = excluded.size_bytes, version = excluded.version, status = excluded.status,
       is_free = excluded.is_free, sort_order = excluded.sort_order, scale = excluded.scale, updated_at = excluded.updated_at`
  ).run(id, name, description, source, sourceUrl, sizeBytes, version, status, isFree, sortOrder, scale, existing?.created_at || now, now);
  pgUpsertModel(id);
  return adminListBuddy();
````

**REPLACE WITH:**

````ts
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
  return adminListBuddy();
````

#### Edit B20 — `server/buddyModels.ts`

**FIND:**

````ts

// ---------------------------------------------------------------------------
// GET /buddy/models/:file  (e.g. /buddy/models/rem.glb?v=abc123)
// ---------------------------------------------------------------------------
````

**REPLACE WITH:**

````ts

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
  return adminListBuddy();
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
  return adminListBuddy();
}

export async function adminDeleteSharedClip(id: string) {
  await ensureBuddyHydrated();
  db.prepare('DELETE FROM buddy_shared_clips WHERE id = ?').run(id);
  sharedPackCache = null;
  cloudBg(() => pgDb!.execute(sql`DELETE FROM buddy_shared_clips WHERE id = ${id}`));
  return adminListBuddy();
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
````

### `server/routes.ts` (3 edits)

#### Edit B21 — `server/routes.ts`

**FIND:**

````ts
  redeemBuddyCode,
  selectUserBuddyModel,
} from './buddyModels.ts';
import { isUserOnline, onlineUserIds, sendToUser } from './ws.ts';
````

**REPLACE WITH:**

````ts
  redeemBuddyCode,
  selectUserBuddyModel,
  adminShareBuddyClip,
  adminUpdateSharedClip,
  adminDeleteSharedClip,
} from './buddyModels.ts';
import { isUserOnline, onlineUserIds, sendToUser } from './ws.ts';
````

#### Edit B22 — `server/routes.ts`

**FIND:**

````ts
            sortOrder: body.sortOrder === undefined ? undefined : Number(body.sortOrder),
            scale: body.scale === undefined || body.scale === '' ? undefined : Number(body.scale),
          })
        );
````

**REPLACE WITH:**

````ts
            sortOrder: body.sortOrder === undefined ? undefined : Number(body.sortOrder),
            scale: body.scale === undefined || body.scale === '' ? undefined : Number(body.scale),
            hiddenClips: body.hiddenClips === undefined ? undefined : body.hiddenClips,
          })
        );
````

#### Edit B23 — `server/routes.ts`

**FIND:**

````ts
  router.delete('/khuljasimsim/buddy-models/:id', requireAdmin, async (req: AuthedRequest, res) => {
    res.json(await adminDeleteBuddyModel(String(req.params.id || '')));
  });
````

**REPLACE WITH:**

````ts
  router.delete('/khuljasimsim/buddy-models/:id', requireAdmin, async (req: AuthedRequest, res) => {
    res.json(await adminDeleteBuddyModel(String(req.params.id || '')));
  });

  // Share one of a model's own animations with EVERY model (packed clip JSON as a file field).
  router.post(
    '/khuljasimsim/buddy-models/:id/share-clip',
    requireAdmin,
    uploadBuddyModelMemory.single('clip'),
    async (req: AuthedRequest, res) => {
      try {
        const body = (req.body || {}) as Record<string, unknown>;
        res.status(201).json(
          await adminShareBuddyClip({
            modelId: String(req.params.id || ''),
            name: typeof body.name === 'string' ? body.name : undefined,
            buffer: req.file?.buffer,
          })
        );
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to share this animation.' });
      }
    }
  );

  router.patch('/khuljasimsim/buddy-shared-clips/:id', requireAdmin, async (req: AuthedRequest, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      res.json(await adminUpdateSharedClip(String(req.params.id || ''), { name: body.name, enabled: body.enabled }));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update this animation.' });
    }
  });

  router.delete('/khuljasimsim/buddy-shared-clips/:id', requireAdmin, async (req: AuthedRequest, res) => {
    res.json(await adminDeleteSharedClip(String(req.params.id || '')));
  });
````

### `src/lib/mate/mateClips.ts` (4 edits)

#### Edit B24 — `src/lib/mate/mateClips.ts`

**FIND:**

````ts
const CACHE_STORAGE_NAME = 'p2p-buddy-glb-v1';

interface PackedClip {
  d: number; // duration (s)
  n: number; // frame count at pack fps
````

**REPLACE WITH:**

````ts
const CACHE_STORAGE_NAME = 'p2p-buddy-glb-v1';

export interface PackedClip {
  d: number; // duration (s)
  n: number; // frame count at pack fps
````

#### Edit B25 — `src/lib/mate/mateClips.ts`

**FIND:**

````ts
  b: Record<string, [string, string]>; // bone -> [Uint16 frame idx b64, Int16 xyzw b64]
  h: [string, string] | null; // hips translation [idx, Int16 mm]
}
interface ClipPack {
````

**REPLACE WITH:**

````ts
  b: Record<string, [string, string]>; // bone -> [Uint16 frame idx b64, Int16 xyzw b64]
  h: [string, string] | null; // hips translation [idx, Int16 mm]
}

/** A model's own animation (or one the admin shared with every model), with its play hints. */
export interface MateEmoteMeta {
  id: string;
  label: string;
  duration: number;
  /** The clip is a sitting animation (hips low) — used while sitting on a perch. */
  seated: boolean;
  /** Forward speed of the original motion (sprite heights / second; 0 = in place). */
  move: number;
  source: 'own' | 'shared' | 'base';
  /** May be picked by the autonomous random playlist. */
  random: boolean;
}

/** Packed clip + its emote hints, as stored on the server for shared animations. */
export interface PackedEmoteClip extends PackedClip {
  name: string;
  seated: boolean;
  /** forward speed in hips heights / second */
  moveH: number;
}
interface ClipPack {
````

#### Edit B26 — `src/lib/mate/mateClips.ts`

**FIND:**

````ts
}

let packPromise: Promise<Map<string, MateClipData>> | null = null;
````

**REPLACE WITH:**

````ts
}

function unpackClip(id: string, c: PackedClip): MateClipData {
  const step = c.d / Math.max(1, c.n - 1);
  const rotations = new Map<VRMHumanBoneName, { times: Float32Array; values: Float32Array }>();
  for (const [bone, [idxB64, valB64]] of Object.entries(c.b)) {
    const idx = u16(idxB64);
    const raw = i16(valB64);
    const times = new Float32Array(idx.length);
    for (let i = 0; i < idx.length; i++) times[i] = idx[i] * step;
    const values = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) values[i] = raw[i] / 32767;
    rotations.set(bone as VRMHumanBoneName, { times, values });
  }
  let hips: MateClipData['hips'] = null;
  if (c.h) {
    const idx = u16(c.h[0]);
    const raw = i16(c.h[1]);
    const times = new Float32Array(idx.length);
    for (let i = 0; i < idx.length; i++) times[i] = idx[i] * step;
    const values = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) values[i] = raw[i] / 1000;
    hips = { times, values };
  }
  return { id, duration: c.d, restHipsY: c.hy, rotations, hips };
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  }
  return btoa(bin);
}

/**
 * Packs a clip that was sampled at a fixed rate (every track has the same `n` keys at
 * i * duration / (n - 1)) into the compact shared format. Hips must be in hips heights (restHipsY 1).
 */
export function packMateClip(data: MateClipData): PackedClip {
  let n = 0;
  data.rotations.forEach((tr) => (n = Math.max(n, tr.times.length)));
  if (data.hips) n = Math.max(n, data.hips.times.length);
  const idx = new Uint16Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  const idxB64 = bytesToB64(new Uint8Array(idx.buffer));
  const b: Record<string, [string, string]> = {};
  data.rotations.forEach((tr, bone) => {
    if (tr.times.length !== n) return;
    const q = new Int16Array(tr.values.length);
    for (let i = 0; i < q.length; i++) q[i] = Math.round(Math.max(-1, Math.min(1, tr.values[i])) * 32767);
    b[bone] = [idxB64, bytesToB64(new Uint8Array(q.buffer))];
  });
  let h: [string, string] | null = null;
  if (data.hips && data.hips.times.length === n) {
    const v = new Int16Array(data.hips.values.length);
    for (let i = 0; i < v.length; i++) v[i] = Math.round(Math.max(-32.7, Math.min(32.7, data.hips.values[i])) * 1000);
    h = [idxB64, bytesToB64(new Uint8Array(v.buffer))];
  }
  return { d: data.duration, n, hy: data.restHipsY || 1, b, h };
}

const sharedPromises = new Map<string, Promise<Array<{ data: MateClipData; meta: Omit<MateEmoteMeta, 'move'> & { moveH: number } }>>>();

/** Animations the admin shared with every model (/buddy/shared-clips.json?v=…). Never throws. */
export function loadSharedEmoteClips(
  url: string
): Promise<Array<{ data: MateClipData; meta: Omit<MateEmoteMeta, 'move'> & { moveH: number } }>> {
  if (!url) return Promise.resolve([]);
  let p = sharedPromises.get(url);
  if (p) return p;
  p = (async () => {
    try {
      const pack = (await fetchJsonCached(url)) as unknown as { clips?: Record<string, PackedEmoteClip> };
      return Object.entries(pack.clips || {}).map(([sid, c]) => {
        const id = `x:${sid}`;
        const data = unpackClip(id, c);
        return {
          data,
          meta: {
            id,
            label: String(c.name || sid).slice(0, 40),
            duration: c.d,
            seated: Boolean(c.seated),
            moveH: Number(c.moveH) || 0,
            source: 'shared' as const,
            random: !/\b(run|jog|sprint)/i.test(String(c.name || '')),
          },
        };
      });
    } catch {
      sharedPromises.delete(url);
      return [];
    }
  })();
  sharedPromises.set(url, p);
  return p;
}

let packPromise: Promise<Map<string, MateClipData>> | null = null;
````

#### Edit B27 — `src/lib/mate/mateClips.ts`

**FIND:**

````ts
    const fps = pack.fps || 20;
    for (const [id, c] of Object.entries(pack.clips)) {
      const step = c.d / Math.max(1, c.n - 1);
      const rotations = new Map<VRMHumanBoneName, { times: Float32Array; values: Float32Array }>();
      for (const [bone, [idxB64, valB64]] of Object.entries(c.b)) {
        const idx = u16(idxB64);
        const raw = i16(valB64);
        const times = new Float32Array(idx.length);
        for (let i = 0; i < idx.length; i++) times[i] = idx[i] * step;
        const values = new Float32Array(raw.length);
        for (let i = 0; i < raw.length; i++) values[i] = raw[i] / 32767;
        rotations.set(bone as VRMHumanBoneName, { times, values });
      }
      let hips: MateClipData['hips'] = null;
      if (c.h) {
        const idx = u16(c.h[0]);
        const raw = i16(c.h[1]);
        const times = new Float32Array(idx.length);
        for (let i = 0; i < idx.length; i++) times[i] = idx[i] * step;
        const values = new Float32Array(raw.length);
        for (let i = 0; i < raw.length; i++) values[i] = raw[i] / 1000;
        hips = { times, values };
      }
      void fps;
      out.set(id, { id, duration: c.d, restHipsY: c.hy, rotations, hips });
    }
    for (const proc of buildProceduralClips()) out.set(proc.id, proc);
````

**REPLACE WITH:**

````ts
    const fps = pack.fps || 20;
    for (const [id, c] of Object.entries(pack.clips)) {
      void fps;
      out.set(id, unpackClip(id, c));
    }
    for (const proc of buildProceduralClips()) out.set(proc.id, proc);
````

### `src/lib/mate/mateAvatar.ts` (7 edits)

#### Edit B28 — `src/lib/mate/mateAvatar.ts`

**FIND:**

````ts
} from '@pixiv/three-vrm';
import { detectHumanoidRig, type RigSlot } from '../buddyRig.ts';

export const MATE_TARGET_HEIGHT = 1.55;
````

**REPLACE WITH:**

````ts
} from '@pixiv/three-vrm';
import { detectHumanoidRig, type RigSlot } from '../buddyRig.ts';
import type { MateClipData } from './mateClips.ts';

export const MATE_TARGET_HEIGHT = 1.55;
````

#### Edit B29 — `src/lib/mate/mateAvatar.ts`

**FIND:**

````ts
  dispose: () => void;
  report: { boneCount: number; meshCount: number; morphs: string[]; kind: 'vrm' | 'glb' };
}
````

**REPLACE WITH:**

````ts
  dispose: () => void;
  report: { boneCount: number; meshCount: number; morphs: string[]; kind: 'vrm' | 'glb' };
  /** Number of animations embedded in the file (before filtering). */
  ownClipCount: number;
  /**
   * The model's OWN animations (embedded in the .glb), converted onto the normalized humanoid so
   * they play on this model exactly as authored — and can be shared with every other model.
   * Runs lazily in small slices (never blocks a frame for long) and is cached per model URL.
   */
  extractOwnClips: () => Promise<OwnMateClip[]>;
}

export interface OwnMateClip {
  /** Name from the file (e.g. "Catwalk Walk"). */
  name: string;
  /** Normalized humanoid clip; hips translation is in hips heights (restHipsY = 1), drift removed. */
  data: MateClipData;
  /** Sitting animation (hips stay low). */
  seated: boolean;
  /** Forward speed of the original motion, in hips heights per second (0 = in place). */
  moveH: number;
}

const OWN_CLIP_FPS = 20;
const ownClipCache = new Map<string, Promise<OwnMateClip[]>>();

/** Own animations already extracted for a model URL (admin: share one of them with every model). */
export function getCachedOwnClips(url: string): Promise<OwnMateClip[]> | undefined {
  return ownClipCache.get(url);
}
const yieldToMain = () => new Promise<void>((r) => setTimeout(r, 0));

/** Plain copy of a node tree (transforms + names only) used to sample the original animations. */
function buildGhostTree(src: THREE.Object3D): { root: THREE.Object3D; map: Map<THREE.Object3D, THREE.Object3D> } {
  const map = new Map<THREE.Object3D, THREE.Object3D>();
  const root = new THREE.Object3D();
  map.set(src, root);
  const walk = (s: THREE.Object3D, g: THREE.Object3D) => {
    for (const c of s.children) {
      const n = new THREE.Object3D();
      n.name = c.name;
      n.position.copy(c.position);
      n.quaternion.copy(c.quaternion);
      n.scale.copy(c.scale);
      g.add(n);
      map.set(c, n);
      walk(c, n);
    }
  };
  walk(src, root);
  return { root, map };
}

interface OwnClipSource {
  anims: THREE.AnimationClip[];
  ghost: { root: THREE.Object3D; map: Map<THREE.Object3D, THREE.Object3D> };
  restWorld: Map<VRMHumanBoneName, THREE.Quaternion>;
  ghostOf: Map<VRMHumanBoneName, THREE.Object3D>;
  parentOf: Map<VRMHumanBoneName, VRMHumanBoneName | null>;
  msMatrix: THREE.Matrix4;
  restHips: [number, number, number];
}

/**
 * Converts embedded clips to normalized-humanoid clips by SAMPLING world rotations on an untouched
 * copy of the original skeleton: N_world = W_original(t) · W_rest⁻¹, N_local = N_parent⁻¹ · N_world.
 * This stays exact even though the loader re-poses (T-pose) and re-parents bones for the shared clips.
 */
async function sampleOwnClips(src: OwnClipSource): Promise<OwnMateClip[]> {
  const out: OwnMateClip[] = [];
  const { anims, ghost, restWorld, ghostOf, parentOf, msMatrix, restHips } = src;
  const names = Array.from(restWorld.keys()).filter((n) => ghostOf.has(n));
  if (!names.includes('hips')) return out;
  const keep = new Set<string>();
  names.forEach((n) => {
    let g: THREE.Object3D | null = ghostOf.get(n) || null;
    while (g && g !== ghost.root) {
      keep.add(g.name);
      g = g.parent;
    }
  });
  const restInv = new Map<VRMHumanBoneName, THREE.Quaternion>();
  names.forEach((n) => restInv.set(n, restWorld.get(n)!.clone().invert()));
  const msPos = new THREE.Vector3();
  const msQ = new THREE.Quaternion();
  const msS = new THREE.Vector3();
  msMatrix.decompose(msPos, msQ, msS);
  const restY = Math.abs(restHips[1]) > 1e-6 ? restHips[1] : 1;
  const initial = new Map<THREE.Object3D, [THREE.Vector3, THREE.Quaternion, THREE.Vector3]>();
  ghost.root.traverse((o) => initial.set(o, [o.position.clone(), o.quaternion.clone(), o.scale.clone()]));
  const qW = new THREE.Quaternion();
  const qL = new THREE.Quaternion();
  const vP = new THREE.Vector3();
  const nWorld = new Map<VRMHumanBoneName, THREE.Quaternion>();
  names.forEach((n) => nWorld.set(n, new THREE.Quaternion()));
  const usedNames = new Set<string>();

  for (const anim of anims) {
    await yieldToMain();
    const tracks = anim.tracks.filter((t) => {
      const parsed = THREE.PropertyBinding.parseTrackName(t.name);
      return keep.has(parsed.nodeName) && parsed.propertyName !== 'morphTargetInfluences';
    });
    if (!tracks.length) continue;
    const dur = Math.min(60, anim.duration);
    if (dur < 0.25) continue;
    initial.forEach(([p, q, sc], o) => {
      o.position.copy(p);
      o.quaternion.copy(q);
      o.scale.copy(sc);
    });
    const mixer = new THREE.AnimationMixer(ghost.root);
    const clip = new THREE.AnimationClip(anim.name, anim.duration, tracks);
    const action = mixer.clipAction(clip);
    action.play();
    const n = Math.max(2, Math.round(dur * OWN_CLIP_FPS) + 1);
    const rot = new Map<VRMHumanBoneName, Float32Array>();
    names.forEach((nm) => rot.set(nm, new Float32Array(n * 4)));
    const hips = new Float32Array(n * 3);
    let maxAngle = 0;
    for (let i = 0; i < n; i++) {
      if (i % 90 === 89) await yieldToMain();
      mixer.setTime(Math.min(dur, anim.duration - 1e-4, (i * dur) / (n - 1)));
      ghost.root.updateMatrixWorld(true);
      for (const nm of names) {
        ghostOf.get(nm)!.getWorldQuaternion(qW);
        nWorld.get(nm)!.copy(msQ).multiply(qW).multiply(restInv.get(nm)!);
      }
      for (const nm of names) {
        const par = parentOf.get(nm);
        qL.copy(nWorld.get(nm)!);
        if (par && nWorld.has(par)) qL.premultiply(qW.copy(nWorld.get(par)!).invert());
        const arr = rot.get(nm)!;
        const o = i * 4;
        if (i > 0 && arr[o - 4] * qL.x + arr[o - 3] * qL.y + arr[o - 2] * qL.z + arr[o - 1] * qL.w < 0) {
          qL.set(-qL.x, -qL.y, -qL.z, -qL.w);
        }
        arr[o] = qL.x;
        arr[o + 1] = qL.y;
        arr[o + 2] = qL.z;
        arr[o + 3] = qL.w;
        if (i > 0) {
          const dot = Math.abs(arr[0] * qL.x + arr[1] * qL.y + arr[2] * qL.z + arr[3] * qL.w);
          maxAngle = Math.max(maxAngle, 2 * Math.acos(Math.min(1, dot)));
        }
      }
      ghostOf.get('hips')!.getWorldPosition(vP).applyMatrix4(msMatrix);
      hips[i * 3] = (vP.x - restHips[0]) / restY;
      hips[i * 3 + 1] = vP.y / restY;
      hips[i * 3 + 2] = (vP.z - restHips[2]) / restY;
    }
    mixer.stopAllAction();
    mixer.uncacheRoot(ghost.root);
    // Remove travel (play in place): subtract a ~1 s moving average of the hips path, keeping
    // only the sway. The path length gives the walking speed, so walks can move the buddy instead.
    const win = Math.max(1, Math.round(OWN_CLIP_FPS * 0.5));
    const lowX = new Float32Array(n);
    const lowZ = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let sx = 0;
      let sz = 0;
      let c = 0;
      for (let j = Math.max(0, i - win); j <= Math.min(n - 1, i + win); j++) {
        sx += hips[j * 3];
        sz += hips[j * 3 + 2];
        c++;
      }
      lowX[i] = sx / c;
      lowZ[i] = sz / c;
    }
    let path = 0;
    for (let i = 1; i < n; i++) path += Math.hypot(lowX[i] - lowX[i - 1], lowZ[i] - lowZ[i - 1]);
    const dx = lowX[n - 1] - lowX[0];
    const dz = lowZ[n - 1] - lowZ[0];
    let sumY = 0;
    let travel = 0;
    for (let i = 0; i < n; i++) {
      hips[i * 3] -= lowX[i];
      hips[i * 3 + 2] -= lowZ[i];
      sumY += hips[i * 3 + 1];
      travel = Math.max(travel, Math.abs(hips[i * 3 + 1] - hips[1]));
    }
    // Junk clips (T-pose holders, shape-key only, single frames) are skipped.
    if (maxAngle < 0.06 && travel < 0.02 && path < 0.05) continue;
    void dx;
    void dz;
    const times = new Float32Array(n);
    for (let i = 0; i < n; i++) times[i] = (i * dur) / (n - 1);
    const rotations = new Map<VRMHumanBoneName, { times: Float32Array; values: Float32Array }>();
    rot.forEach((values, nm) => rotations.set(nm, { times, values }));
    let base = String(anim.name || 'Animation').replace(/^.*\|/, '').replace(/[_]+/g, ' ').trim().slice(0, 40) || 'Animation';
    let label = base;
    for (let k = 2; usedNames.has(label); k++) label = `${base} ${k}`;
    usedNames.add(label);
    base = label;
    out.push({
      name: base,
      data: { id: `own:${out.length}`, duration: dur, restHipsY: 1, rotations, hips: { times, values: hips } },
      seated: sumY / n < 0.72,
      moveH: path / dur,
    });
  }
  return out;
}
````

#### Edit B30 — `src/lib/mate/mateAvatar.ts`

**FIND:**

````ts
  let boneCount = 0;
  let meshCount = 0;

  if (vrm && vrm.humanoid) {
````

**REPLACE WITH:**

````ts
  let boneCount = 0;
  let meshCount = 0;
  let ownSource: OwnClipSource | null = null;
  const embeddedAnims = (gltf.animations || []).filter((a) => a.tracks.length > 0);

  if (vrm && vrm.humanoid) {
````

#### Edit B31 — `src/lib/mate/mateAvatar.ts`

**FIND:**

````ts
    // ---------- Plain humanoid GLB -> auto humanoid ----------
    const modelScene = gltf.scene;
    const parser = gltf.parser;
    const rawNameOf = new Map<THREE.Object3D, string>();
````

**REPLACE WITH:**

````ts
    // ---------- Plain humanoid GLB -> auto humanoid ----------
    const modelScene = gltf.scene;
    // Untouched copy of the original skeleton, used to sample the model's own animations later.
    const ghost = embeddedAnims.length ? buildGhostTree(modelScene) : null;
    const parser = gltf.parser;
    const rawNameOf = new Map<THREE.Object3D, string>();
````

#### Edit B32 — `src/lib/mate/mateAvatar.ts`

**FIND:**

````ts
        .replace(/[^a-z]/g, '');
    const rawOf = (o: THREE.Object3D) => (rawNameOf.get(o) || o.name).toLowerCase();
    // Split-limb rigs (Auto-Rig Pro flat export): the *_twist bone sits on the real hip /
    // shoulder joint while *_stretch starts mid-limb. Use the joint-side bone as the pivot.
````

**REPLACE WITH:**

````ts
        .replace(/[^a-z]/g, '');
    const rawOf = (o: THREE.Object3D) => (rawNameOf.get(o) || o.name).toLowerCase();
    // Head must hang under the spine: some rigs also have a "…_Head" mesh-holder bone at the root.
    {
      const hip = node('hip');
      const head = node('head');
      if (hip && head && !isAncestor(hip, head)) {
        const under = node('neck') || node('chest') || node('spineMid') || hip;
        let best: THREE.Object3D | null = null;
        let bestD = Infinity;
        boneSet.forEach((b) => {
          const n = rawOf(b);
          if (!/head/.test(n) || /end|tip|top|nub|null/.test(n) || !isAncestor(under, b)) return;
          const d = depthOf(b);
          if (d < bestD) {
            bestD = d;
            best = b;
          }
        });
        if (best) slotNode.set('head', best);
      }
    }
    // Split-limb rigs (Auto-Rig Pro flat export): the *_twist bone sits on the real hip /
    // shoulder joint while *_stretch starts mid-limb. Use the joint-side bone as the pivot.
````

#### Edit B33 — `src/lib/mate/mateAvatar.ts`

**FIND:**

````ts
    scene = holder;

    const humanSet = new Set<THREE.Object3D>(Object.values(humanBones).map((b) => b!.node));
    springs = buildAutoSprings(holder, humanSet);
````

**REPLACE WITH:**

````ts
    scene = holder;

    if (ghost) {
      // Rest pose AS THE HUMANOID SEES IT (after the T-pose / re-parent repairs), in holder space.
      holder.updateMatrixWorld(true);
      modelScene.updateMatrix();
      const restWorld = new Map<VRMHumanBoneName, THREE.Quaternion>();
      const ghostOf = new Map<VRMHumanBoneName, THREE.Object3D>();
      const byNormalized = new Map<THREE.Object3D, VRMHumanBoneName>();
      (Object.keys(humanBones) as VRMHumanBoneName[]).forEach((name) => {
        const raw = humanBones[name]!.node;
        const g = ghost.map.get(raw);
        if (!g) return;
        restWorld.set(name, raw.getWorldQuaternion(new THREE.Quaternion()));
        ghostOf.set(name, g);
        const nn = humanoid.getNormalizedBoneNode(name);
        if (nn) byNormalized.set(nn, name);
      });
      const parentOf = new Map<VRMHumanBoneName, VRMHumanBoneName | null>();
      byNormalized.forEach((name, nn) => {
        let p: THREE.Object3D | null = nn.parent;
        while (p && !byNormalized.has(p)) p = p.parent;
        parentOf.set(name, p ? byNormalized.get(p)! : null);
      });
      const hp = humanoid.normalizedRestPose.hips?.position;
      ownSource = {
        anims: embeddedAnims,
        ghost,
        restWorld,
        ghostOf,
        parentOf,
        msMatrix: modelScene.matrix.clone(),
        restHips: hp ? [hp[0], hp[1], hp[2]] : [0, 1, 0],
      };
    }

    const humanSet = new Set<THREE.Object3D>(Object.values(humanBones).map((b) => b!.node));
    springs = buildAutoSprings(holder, humanSet);
````

#### Edit B34 — `src/lib/mate/mateAvatar.ts`

**FIND:**

````ts
    dispose,
    report: { boneCount, meshCount, morphs: morphNames, kind: vrm ? 'vrm' : 'glb' },
  };
}
````

**REPLACE WITH:**

````ts
    dispose,
    report: { boneCount, meshCount, morphs: morphNames, kind: vrm ? 'vrm' : 'glb' },
    ownClipCount: embeddedAnims.length,
    extractOwnClips: () => {
      const src = ownSource;
      if (!src) return Promise.resolve([]);
      const cached = !isBlob ? ownClipCache.get(url) : undefined;
      if (cached) return cached;
      const job = sampleOwnClips(src).catch(() => [] as OwnMateClip[]);
      if (!isBlob) ownClipCache.set(url, job);
      return job;
    },
  };
}
````

### `src/lib/buddyModels.ts` (7 edits)

#### Edit B35 — `src/lib/buddyModels.ts`

**FIND:**

````ts
  /** Display size set by the admin (1 = default). */
  scale?: number;
}
````

**REPLACE WITH:**

````ts
  /** Display size set by the admin (1 = default). */
  scale?: number;
  /** Names of the model's own animations the admin turned off. */
  hiddenClips?: string[];
}
````

#### Edit B36 — `src/lib/buddyModels.ts`

**FIND:**

````ts
  models: BuddyModelItem[];
  selectedId: string;
}
````

**REPLACE WITH:**

````ts
  models: BuddyModelItem[];
  selectedId: string;
  /** Animations the admin shared with every model ('' = none). */
  sharedClipsUrl?: string;
}
````

#### Edit B37 — `src/lib/buddyModels.ts`

**FIND:**

````ts
  name: string;
  scale: number;
}
````

**REPLACE WITH:**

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
  return typeof v === 'string' && v.startsWith('/buddy/shared-clips.json') ? v : '';
}
````

#### Edit B38 — `src/lib/buddyModels.ts`

**FIND:**

````ts
        name: typeof parsed.name === 'string' ? parsed.name : '',
        scale: safeScale(parsed.scale),
      };
    }
````

**REPLACE WITH:**

````ts
        name: typeof parsed.name === 'string' ? parsed.name : '',
        scale: safeScale(parsed.scale),
        hiddenClips: safeNames(parsed.hiddenClips),
        sharedClipsUrl: safeSharedUrl(parsed.sharedClipsUrl),
      };
    }
````

#### Edit B39 — `src/lib/buddyModels.ts`

**FIND:**

````ts

function setSelected(next: SelectedModel): void {
  if (next.id === current.id && next.url === current.url && next.scale === current.scale && next.name === current.name) return;
  current = next;
  try {
````

**REPLACE WITH:**

````ts

function setSelected(next: SelectedModel): void {
  if (
    next.id === current.id &&
    next.url === current.url &&
    next.scale === current.scale &&
    next.name === current.name &&
    (next.hiddenClips || []).join('\n') === (current.hiddenClips || []).join('\n') &&
    (next.sharedClipsUrl || '') === (current.sharedClipsUrl || '')
  ) {
    return;
  }
  current = next;
  try {
````

#### Edit B40 — `src/lib/buddyModels.ts`

**FIND:**

````ts
export function applyBuddyModelsState(state: BuddyModelsState): void {
  const sel = state.models.find((m) => m.id === state.selectedId && m.unlocked);
  setSelected(sel ? { id: sel.id, url: sel.url, name: sel.name, scale: safeScale(sel.scale) } : DEFAULT_SELECTED);
}
````

**REPLACE WITH:**

````ts
export function applyBuddyModelsState(state: BuddyModelsState): void {
  const sel = state.models.find((m) => m.id === state.selectedId && m.unlocked);
  const sharedClipsUrl = safeSharedUrl(state.sharedClipsUrl);
  setSelected(
    sel
      ? {
          id: sel.id,
          url: sel.url,
          name: sel.name,
          scale: safeScale(sel.scale),
          hiddenClips: safeNames(sel.hiddenClips),
          sharedClipsUrl,
        }
      : { ...DEFAULT_SELECTED, sharedClipsUrl }
  );
}
````

#### Edit B41 — `src/lib/buddyModels.ts`

**FIND:**

````ts
}

export function formatModelSize(bytes: number): string {
  if (!bytes) return '';
````

**REPLACE WITH:**

````ts
}

/** Emote settings of the selected model: own animations the admin turned off + shared animations. */
export function useSelectedBuddyEmoteSettings(): { hiddenClips: string[]; sharedClipsUrl: string } {
  const pick = (m: SelectedModel) => ({ hiddenClips: m.hiddenClips || [], sharedClipsUrl: m.sharedClipsUrl || '' });
  const [v, setV] = useState(() => pick(current));
  useEffect(() => {
    const fn = (m: SelectedModel) => setV(pick(m));
    listeners.add(fn);
    setV(pick(current));
    return () => {
      listeners.delete(fn);
    };
  }, []);
  return v;
}

export function formatModelSize(bytes: number): string {
  if (!bytes) return '';
````

### `src/components/MateBuddy3D.tsx` (12 edits)

#### Edit B42 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
import { isPerfLite, shouldYieldToScroll } from '../lib/perf.ts';
import { loadMateAvatar, MATE_TARGET_HEIGHT, type MateAvatar } from '../lib/mate/mateAvatar.ts';
import { bindMateClip, loadMateClips, type MateClipData } from '../lib/mate/mateClips.ts';
import { DEFAULT_BUDDY_POSE, type BadgeMode, type BuddyMateHandle, type BuddyPose } from '../types/buddy.ts';
import type { GlbModelReport } from './ChitandaGlbMate.tsx';
````

**REPLACE WITH:**

````tsx
import { isPerfLite, shouldYieldToScroll } from '../lib/perf.ts';
import { loadMateAvatar, MATE_TARGET_HEIGHT, type MateAvatar } from '../lib/mate/mateAvatar.ts';
import {
  bindMateClip,
  loadMateClips,
  loadSharedEmoteClips,
  type MateClipData,
  type MateEmoteMeta,
} from '../lib/mate/mateClips.ts';
import { DEFAULT_BUDDY_POSE, type BadgeMode, type BuddyMateHandle, type BuddyPose } from '../types/buddy.ts';
import type { GlbModelReport } from './ChitandaGlbMate.tsx';
````

#### Edit B43 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
  onFallbackRequired?: (reason: string) => void;
  className?: string;
}

/** Where the seat (hips) sits inside the sprite while sitting on the chat box (0 = top, 1 = bottom). */
````

**REPLACE WITH:**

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

/** Base emotes from the shared library that every model can do (shown in the emote wheel). */
const BASE_EMOTES: Array<[string, string]> = [
  ['wave', 'Wave'],
  ['bow', 'Bow'],
  ['clap', 'Clap'],
  ['laugh', 'Laugh'],
  ['danceHipHop', 'Hip-hop dance'],
  ['danceDisco', 'Disco dance'],
  ['backflip', 'Backflip'],
  ['bashful', 'Shy'],
  ['surprised', 'Surprised'],
  ['thinking', 'Thinking'],
  ['shrug', 'Shrug'],
  ['waveBoth', 'Big wave'],
];

/** Where the seat (hips) sits inside the sprite while sitting on the chat box (0 = top, 1 = bottom). */
````

#### Edit B44 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx

export const MateBuddy3D = forwardRef<BuddyMateHandle, MateBuddy3DProps>(function MateBuddy3D(
  { modelUrl = '/buddy/neziko.glb', paused = false, onReady, onFallbackRequired, className = '' },
  ref
) {
````

**REPLACE WITH:**

````tsx

export const MateBuddy3D = forwardRef<BuddyMateHandle, MateBuddy3DProps>(function MateBuddy3D(
  {
    modelUrl = '/buddy/neziko.glb',
    paused = false,
    onReady,
    onFallbackRequired,
    className = '',
    useOwnClips = true,
    hiddenClips,
    sharedClipsUrl = '',
    onEmotes,
  },
  ref
) {
````

#### Edit B45 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
  const onFallbackRef = useRef(onFallbackRequired);
  onFallbackRef.current = onFallbackRequired;
  const lastBadgeRef = useRef<BadgeMode>('none');
````

**REPLACE WITH:**

````tsx
  const onFallbackRef = useRef(onFallbackRequired);
  onFallbackRef.current = onFallbackRequired;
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

#### Edit B46 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
    let mixer: THREE.AnimationMixer | null = null;
    let clipData: Map<string, MateClipData> | null = null;
    const actions = new Map<string, THREE.AnimationAction>();
    let current: { choice: ClipChoice; action: THREE.AnimationAction } | null = null;
````

**REPLACE WITH:**

````tsx
    let mixer: THREE.AnimationMixer | null = null;
    let clipData: Map<string, MateClipData> | null = null;
    const emoteMeta = new Map<string, MateEmoteMeta>();
    const actions = new Map<string, THREE.AnimationAction>();
    let current: { choice: ClipChoice; action: THREE.AnimationAction } | null = null;
````

#### Edit B47 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
    const PERCH_KEEP = new Set(['wave', 'curious', 'emotion', 'pet', 'excited', 'secret', 'yawn']);

    const choose = (behavior: string, pose: BuddyPose, badge: BadgeMode, now: number): ClipChoice => {
      switch (behavior) {
        case 'walk':
````

**REPLACE WITH:**

````tsx
    const PERCH_KEEP = new Set(['wave', 'curious', 'emotion', 'pet', 'excited', 'secret', 'yawn']);

    const choose = (behavior: string, pose: BuddyPose, badge: BadgeMode, now: number, sitEmote = ''): ClipChoice => {
      if (behavior.startsWith('emote:')) {
        const id = behavior.slice(6);
        // The sim decides how long an emote lasts; looping covers short clips.
        return { id: clipData?.has(id) ? id : 'happy', loop: true, speed: 1, fade: 0.3 };
      }
      if (sitEmote && (behavior === 'ledgeSit' || behavior === 'sit') && clipData?.has(sitEmote)) {
        return { id: sitEmote, loop: true, speed: 1, fade: 0.45 };
      }
      switch (behavior) {
        case 'walk':
````

#### Edit B48 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
      const now = performance.now();
      const pose = poseRef.current;
      const rawBehavior = behaviorRef.current;
      const badge = badgeRef.current;
      // Perched on the chat box: reactions (wave, curious, emotions…) happen while staying seated.
````

**REPLACE WITH:**

````tsx
      const now = performance.now();
      const pose = poseRef.current;
      // "ledgeSit@<clip>" = sit on a perch with a seated animation of the model.
      const fullBehavior = behaviorRef.current;
      const atIdx = fullBehavior.indexOf('@');
      const rawBehavior = atIdx >= 0 ? fullBehavior.slice(0, atIdx) : fullBehavior;
      const sitEmoteRaw = atIdx >= 0 ? fullBehavior.slice(atIdx + 1) : '';
      const badge = badgeRef.current;
      // Perched on the chat box: reactions (wave, curious, emotions…) happen while staying seated.
````

#### Edit B49 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
      else if (!PERCH_KEEP.has(rawBehavior)) perched = false;
      const behavior = perched ? 'ledgeSit' : rawBehavior;
      const seatedWave = perched && rawBehavior === 'wave';

      if (behavior !== lastBehavior || (behavior === 'emotion' && pose.expression !== lastExpr)) {
        if (behavior === 'excited' && lastBehavior !== 'excited') {
          excitedClip = EXCITED_POOL[Math.floor(Math.random() * EXCITED_POOL.length)];
        }
        if (lastBehavior === 'drag') avatar.resetPhysics();
        lastBehavior = behavior;
        lastExpr = pose.expression;
        play(choose(behavior, pose, badge, now));
      } else if (!behavior || behavior === 'idle') {
        const c = choose('idle', pose, badge, now);
        if (!current || current.choice.id !== c.id) play(c);
      } else if (behavior === 'ledgeSit' || behavior === 'sit') {
        const c = choose(behavior, pose, badge, now);
        if (current) current.action.timeScale = c.speed;
````

**REPLACE WITH:**

````tsx
      else if (!PERCH_KEEP.has(rawBehavior)) perched = false;
      const behavior = perched ? 'ledgeSit' : rawBehavior;
      const sitEmote = behavior === 'ledgeSit' && rawBehavior === 'ledgeSit' ? sitEmoteRaw : '';
      const behaviorKey = sitEmote ? `${behavior}@${sitEmote}` : behavior;
      const seatedWave = perched && rawBehavior === 'wave';

      if (behaviorKey !== lastBehavior || (behavior === 'emotion' && pose.expression !== lastExpr)) {
        if (behavior === 'excited' && lastBehavior !== 'excited') {
          excitedClip = EXCITED_POOL[Math.floor(Math.random() * EXCITED_POOL.length)];
        }
        if (lastBehavior === 'drag') avatar.resetPhysics();
        lastBehavior = behaviorKey;
        lastExpr = pose.expression;
        play(choose(behavior, pose, badge, now, sitEmote));
      } else if (!behavior || behavior === 'idle') {
        const c = choose('idle', pose, badge, now);
        if (!current || current.choice.id !== c.id) play(c);
      } else if ((behavior === 'ledgeSit' || behavior === 'sit') && !sitEmote) {
        const c = choose(behavior, pose, badge, now);
        if (current) current.action.timeScale = c.speed;
````

#### Edit B50 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
      const sleeping = behavior === 'sleep' || pose.sleepingPose;
      const ledge = behavior === 'ledgeSit';
      if (ledge) {
        const sw = Math.sin(t * 4.2) * 0.12;
        addRot(N('leftUpperLeg'), sw * 0.5, 0, 0);
````

**REPLACE WITH:**

````tsx
      const sleeping = behavior === 'sleep' || pose.sleepingPose;
      const ledge = behavior === 'ledgeSit';
      if (ledge && !sitEmote) {
        const sw = Math.sin(t * 4.2) * 0.12;
        addRot(N('leftUpperLeg'), sw * 0.5, 0, 0);
````

#### Edit B51 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
        }
        avatar = av;
        clipData = clips;
        actor.add(av.root);
        renderer.toneMapping = av.isVrm ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
````

**REPLACE WITH:**

````tsx
        }
        avatar = av;
        // Per-instance copy: the model's own + shared animations are added next to the library.
        clipData = new Map(clips);
        actor.add(av.root);
        renderer.toneMapping = av.isVrm ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
````

#### Edit B52 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
          engine: av.report.kind === 'vrm' ? 'mate-vrm' : 'mate-glb',
        });
      })
      .catch((err) => {
````

**REPLACE WITH:**

````tsx
          engine: av.report.kind === 'vrm' ? 'mate-vrm' : 'mate-glb',
        });

        // ---- emotes: the model's OWN animations + admin-shared ones + base library emotes ----
        // Forward speed: hips heights/s → sprite heights/s (the sprite shows VIS_H world units).
        const hipsWorld = Math.max(0.2, av.restHipsY * av.fitScale);
        // Walk-style clips (catwalk, walks, jogs) move the buddy across the screen while playing;
        // everything else plays in place. In-place walk clips get a natural default speed.
        const moveFor = (name: string, moveH: number) => {
          if (!/walk|jog|run|strut|march|stroll/i.test(name) || /turn/i.test(name)) return 0;
          const mv = (moveH * hipsWorld) / VIS_H;
          return mv < 0.1 ? 0.3 : Math.min(0.6, Math.max(0.22, mv));
        };
        let emoteJob = 0;
        const refreshEmotes = () => {
          const job = ++emoteJob;
          const opts = emoteOptsRef.current;
          void Promise.all([
            opts.useOwnClips ? av.extractOwnClips() : Promise.resolve([]),
            loadSharedEmoteClips(opts.sharedClipsUrl),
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
                duration: c.data.duration,
                seated: c.seated,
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
        refreshEmotesRef.current = refreshEmotes;
        // Let the first frames render before sampling the model's own animations.
        window.setTimeout(() => {
          if (!disposed) refreshEmotes();
        }, 600);
      })
      .catch((err) => {
````

#### Edit B53 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
    return () => {
      disposed = true;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
````

**REPLACE WITH:**

````tsx
    return () => {
      disposed = true;
      refreshEmotesRef.current = null;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
````

### `src/components/P2PBuddyChitanda.tsx` (24 edits)

#### Edit B54 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
import { playBuddySfx } from '../lib/buddySfx.ts';
import { shouldYieldToScroll } from '../lib/perf.ts';
import { DEFAULT_BUDDY_MODEL_URL, useSelectedBuddyModelScale, useSelectedBuddyModelUrl } from '../lib/buddyModels.ts';
import { useCalls } from '../context/CallContext.tsx';
import {
````

**REPLACE WITH:**

````tsx
import { playBuddySfx } from '../lib/buddySfx.ts';
import { shouldYieldToScroll } from '../lib/perf.ts';
import {
  DEFAULT_BUDDY_MODEL_URL,
  useSelectedBuddyEmoteSettings,
  useSelectedBuddyModelScale,
  useSelectedBuddyModelUrl,
} from '../lib/buddyModels.ts';
import type { MateEmoteMeta } from '../lib/mate/mateClips.ts';
import BuddyEmoteWheel, { type EmoteWheelHandle } from './BuddyEmoteWheel.tsx';
import { useCalls } from '../context/CallContext.tsx';
import {
````

#### Edit B55 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
  | 'excited'
  | 'secret'
  | 'emotion';

type BuddyMood = 'curious' | 'happy' | 'bored' | 'sleepy' | 'affectionate';
````

**REPLACE WITH:**

````tsx
  | 'excited'
  | 'secret'
  | 'emotion'
  // plays one animation of the model (own / admin-shared / base) — see simRef.emoteId
  | 'emote';

/** Hold still this long on the buddy to open the animation wheel (phone / APK / PWA). */
const WHEEL_LONG_PRESS_MS = 600;
/** Moving more than this cancels the long press (so dragging never opens the wheel). */
const WHEEL_MOVE_TOLERANCE_PX = 8;
/** Three mouse clicks within this gap each open the wheel on PC. */
const TRIPLE_CLICK_GAP_MS = 450;

type BuddyMood = 'curious' | 'happy' | 'bored' | 'sleepy' | 'affectionate';
````

#### Edit B56 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
  // Admin-set display size of the selected model (1 = default sprite size).
  const selectedModelScale = useSelectedBuddyModelScale();
  const [failedModelUrl, setFailedModelUrl] = useState<string | null>(null);
  const activeModelUrl =
````

**REPLACE WITH:**

````tsx
  // Admin-set display size of the selected model (1 = default sprite size).
  const selectedModelScale = useSelectedBuddyModelScale();
  const emoteSettings = useSelectedBuddyEmoteSettings();
  // Animations the current model can play (own → admin-shared → base), reported by the mate engine.
  const emotesRef = useRef<MateEmoteMeta[]>([]);
  const emotePlaylistRef = useRef<string[]>([]);
  const [wheel, setWheel] = useState<{ x: number; y: number; items: { id: string; label: string }[] } | null>(null);
  const wheelOpenRef = useRef(false);
  wheelOpenRef.current = Boolean(wheel);
  const wheelRef = useRef<EmoteWheelHandle | null>(null);
  // Seated animation picked from the wheel: played once the buddy sits on the perch it walks to.
  const pendingPerchClipRef = useRef('');
  const handleEmotes = useCallback((list: MateEmoteMeta[]) => {
    emotesRef.current = list;
    emotePlaylistRef.current = [];
  }, []);
  const [failedModelUrl, setFailedModelUrl] = useState<string | null>(null);
  const activeModelUrl =
````

#### Edit B57 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
  // Models the mate engine could not drive (no humanoid skeleton) use the legacy renderer.
  const [legacyModelUrl, setLegacyModelUrl] = useState<string | null>(null);
  const handleMateFailure = useCallback(() => {
    setLegacyModelUrl(activeModelUrl);
````

**REPLACE WITH:**

````tsx
  // Models the mate engine could not drive (no humanoid skeleton) use the legacy renderer.
  const [legacyModelUrl, setLegacyModelUrl] = useState<string | null>(null);
  useEffect(() => {
    // New model: forget the old model's animations until the engine reports the new list.
    emotesRef.current = [];
    emotePlaylistRef.current = [];
    pendingPerchClipRef.current = '';
    setWheel(null);
  }, [activeModelUrl, legacyModelUrl]);
  const handleMateFailure = useCallback(() => {
    setLegacyModelUrl(activeModelUrl);
````

#### Edit B58 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
    rapidTapCount: 0,
    lastTapAt: 0,
    dragTiltDeg: 0,
    initialized: false,
````

**REPLACE WITH:**

````tsx
    rapidTapCount: 0,
    lastTapAt: 0,
    mouseClickCount: 0,
    lastMouseClickAt: 0,
    emoteId: '',
    emoteMove: 0,
    perchClip: '',
    dragTiltDeg: 0,
    initialized: false,
````

#### Edit B59 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
    headDirChanges: number;
    petTriggered: boolean;
    longPressTimer: number | null;
  }>({
````

**REPLACE WITH:**

````tsx
    headDirChanges: number;
    petTriggered: boolean;
    wheelOpened: boolean;
    longPressTimer: number | null;
  }>({
````

#### Edit B60 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
    headDirChanges: 0,
    petTriggered: false,
    longPressTimer: null,
  });
````

**REPLACE WITH:**

````tsx
    headDirChanges: 0,
    petTriggered: false,
    wheelOpened: false,
    longPressTimer: null,
  });
````

#### Edit B61 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
    s.behavior = next;
    s.stateUntil = Date.now() + durationMs;
    if ((prev === 'ledgeSit') !== (next === 'ledgeSit')) {
      setIsLedgeSitting(next === 'ledgeSit');
    }
  }, []);

  const triggerSmartCompanionReaction = useCallback(
````

**REPLACE WITH:**

````tsx
    s.behavior = next;
    s.stateUntil = Date.now() + durationMs;
    if (next !== 'emote') s.emoteMove = 0;
    if (prev === 'ledgeSit' && next !== 'ledgeSit') s.perchClip = '';
    if ((prev === 'ledgeSit') !== (next === 'ledgeSit')) {
      setIsLedgeSitting(next === 'ledgeSit');
    }
  }, []);

  /**
   * Plays one of the model's animations. Walk-style ones (catwalk…) stroll across the screen at
   * their own speed; seated ones are played sitting on a perch; the rest play in place.
   */
  const playEmote = useCallback(
    (meta: MateEmoteMeta, fromUser: boolean): boolean => {
      const s = simRef.current;
      const now = Date.now();
      const minMs = fromUser ? 5000 : 3600;
      const clipMs = Math.max(400, meta.duration * 1000);
      const durMs = Math.min(fromUser ? 24000 : 16000, clipMs * Math.max(1, Math.ceil(minMs / clipMs)));
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      if (meta.seated) {
        if (s.behavior === 'ledgeSit') {
          s.perchClip = meta.id;
          s.perchSleep = false;
          s.ledgeSatAt = now;
          s.stateUntil = now + Math.max(durMs, 9000);
          return true;
        }
        return false;
      }
      if (s.behavior === 'ledgeSit' || s.behavior === 'climb' || s.behavior === 'approachComposer') {
        // Hop off the perch first, then play it on the floor.
        s.perchSleep = false;
        s.falling = true;
        s.vy = -120;
        s.fallTargetY = Math.min(bounds.maxY, Math.max(bounds.minY, s.y + (s.perchKind === 'composer' ? 52 : 110)));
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
    [setBehaviorState]
  );

  const triggerSmartCompanionReaction = useCallback(
````

#### Edit B62 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
      }

      const roll = Math.random();
      const wanderBias = prefsRef.current.animationFrequency === 'low' ? 0.22 : 0.36;
````

**REPLACE WITH:**

````tsx
      }

      // The model's own (and admin-shared) animations play now and then in a shuffled rotation.
      const pool = emotesRef.current.filter((m) => m.random && !m.seated && m.source !== 'base');
      if (pool.length && Math.random() < (prefsRef.current.animationFrequency === 'low' ? 0.14 : 0.24)) {
        let list = emotePlaylistRef.current.filter((id) => pool.some((m) => m.id === id));
        if (!list.length) {
          list = pool.map((m) => m.id).sort(() => Math.random() - 0.5);
          if (list.length > 1 && list[0] === s.emoteId) list.push(list.shift() as string);
        }
        const id = list.shift() as string;
        emotePlaylistRef.current = list;
        const meta = pool.find((m) => m.id === id);
        if (meta && playEmote(meta, false)) return;
      }

      const roll = Math.random();
      const wanderBias = prefsRef.current.animationFrequency === 'low' ? 0.22 : 0.36;
````

#### Edit B63 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
            const typingHere = s.perchKind === 'composer' && (s.composerFocused || now - s.lastKeyAt < 8000);
            if (typingHere) {
              const cg = getComposerGeometry();
              if (cg) s.facing = cg.caretX < s.x + s.spriteW * 0.5 ? -1 : 1;
````

**REPLACE WITH:**

````tsx
            const typingHere = s.perchKind === 'composer' && (s.composerFocused || now - s.lastKeyAt < 8000);
            if (typingHere) {
              s.perchClip = '';
              const cg = getComposerGeometry();
              if (cg) s.facing = cg.caretX < s.x + s.spriteW * 0.5 ? -1 : 1;
````

#### Edit B64 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
              typingNow ? 60000 : s.perchSleep ? 14000 + Math.random() * 8000 : 7000 + Math.random() * 7000
            );
          }
        } else if (s.behavior === 'approachComposer') {
````

**REPLACE WITH:**

````tsx
              typingNow ? 60000 : s.perchSleep ? 14000 + Math.random() * 8000 : 7000 + Math.random() * 7000
            );
            // Sometimes use one of the model's own seated animations (e.g. "Sitting Talking").
            const seated = emotesRef.current.filter((m) => m.seated && m.random);
            if (pendingPerchClipRef.current) {
              s.perchClip = pendingPerchClipRef.current;
              pendingPerchClipRef.current = '';
              s.stateUntil = now + 16000;
            } else if (!typingNow && !s.perchSleep && seated.length && Math.random() < 0.5) {
              s.perchClip = seated[Math.floor(Math.random() * seated.length)].id;
            }
          }
        } else if (s.behavior === 'approachComposer') {
````

#### Edit B65 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
          s.behavior === 'run' ||
          s.behavior === 'approachComposer' ||
          s.behavior === 'edgePeek'
        ) {
          const dx = s.targetX - s.x;
````

**REPLACE WITH:**

````tsx
          s.behavior === 'run' ||
          s.behavior === 'approachComposer' ||
          s.behavior === 'edgePeek' ||
          (s.behavior === 'emote' && s.emoteMove > 0 && !s.falling)
        ) {
          const dx = s.targetX - s.x;
````

#### Edit B66 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
            } else if (s.behavior === 'edgePeek') {
              s.facing = s.peekSide === 'left' ? 1 : -1;
            } else if (now < s.stateUntil - 600) {
              setBehaviorState('idle', 2400);
````

**REPLACE WITH:**

````tsx
            } else if (s.behavior === 'edgePeek') {
              s.facing = s.peekSide === 'left' ? 1 : -1;
            } else if (s.behavior === 'emote') {
              // Reached the edge: turn around and keep strolling until the animation is over.
              const b = getViewportBounds(s.spriteW, s.spriteH);
              s.targetX = s.x > (b.minX + b.maxX) / 2 ? b.minX : b.maxX;
            } else if (now < s.stateUntil - 600) {
              setBehaviorState('idle', 2400);
````

#### Edit B67 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
            }
            const speedCap =
              s.behavior === 'run' ? 130 : s.behavior === 'approachComposer' ? 128 : 74;
            const slowFactor = Math.min(1, dist / 28);
            const targetVx = now < s.turnPauseUntil ? 0 : (dx / dist) * speedCap * slowFactor;
            const targetVy = now < s.turnPauseUntil ? 0 : (dy / dist) * speedCap * slowFactor;
````

**REPLACE WITH:**

````tsx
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
            const targetVy = now < s.turnPauseUntil ? 0 : (dy / dist) * speedCap * slowFactor;
````

#### Edit B68 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
          s.behavior === 'run' ||
          s.behavior === 'approachComposer' ||
          s.behavior === 'edgePeek') &&
        speed > 8;
````

**REPLACE WITH:**

````tsx
          s.behavior === 'run' ||
          s.behavior === 'approachComposer' ||
          s.behavior === 'edgePeek' ||
          (s.behavior === 'emote' && s.emoteMove > 0)) &&
        speed > 8;
````

#### Edit B69 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
      }
      if (glb3DRef.current) {
        glb3DRef.current.applyPose(pose, badgeMode, s.behavior === 'ledgeSit' && s.perchSleep ? 'sleep' : s.behavior);
      }
````

**REPLACE WITH:**

````tsx
      }
      if (glb3DRef.current) {
        const behaviorKey =
          s.behavior === 'ledgeSit' && s.perchSleep
            ? 'sleep'
            : s.behavior === 'emote'
              ? `emote:${s.emoteId}`
              : s.behavior === 'ledgeSit' && s.perchClip
                ? `ledgeSit@${s.perchClip}`
                : s.behavior;
        glb3DRef.current.applyPose(pose, badgeMode, behaviorKey);
      }
````

#### Edit B70 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isMounted, mood, getComposerGeometry, getPerchGeometry, setBehaviorState, spawnParticle, triggerSmartCompanionReaction]);

  const triggerPetReaction = useCallback(() => {
````

**REPLACE WITH:**

````tsx
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [
    isMounted,
    mood,
    getComposerGeometry,
    getPerchGeometry,
    setBehaviorState,
    spawnParticle,
    triggerSmartCompanionReaction,
    playEmote,
  ]);

  /** Opens the GTA-style animation wheel next to the buddy (only for models on the mate engine). */
  const openEmoteWheel = useCallback((): boolean => {
    const list = emotesRef.current;
    if (!list.length) return false;
    const s = simRef.current;
    s.lastInteractionAt = Date.now();
    setWheel({
      x: s.x + s.spriteW * 0.5,
      y: s.y + s.spriteH * 0.5,
      items: list.map((m) => ({ id: m.id, label: m.label })),
    });
    playBuddySfx('tap', prefsRef.current.soundEnabled);
    return true;
  }, []);

  const pickEmoteFromWheel = useCallback(
    (id: string) => {
      setWheel(null);
      const meta = emotesRef.current.find((m) => m.id === id);
      if (!meta) return;
      const s = simRef.current;
      s.lastInteractionAt = Date.now();
      if (meta.seated && s.behavior !== 'ledgeSit') {
        // Seated animation: walk to a perch and play it there (never sitting mid-screen).
        const kinds = [...PERCH_KINDS].sort(() => Math.random() - 0.5);
        for (const kind of kinds) {
          s.perchFrac = 0.12 + Math.random() * 0.76;
          const geo = getPerchGeometry(kind, true);
          if (!geo) continue;
          const b = getViewportBounds(s.spriteW, s.spriteH);
          s.perchKind = kind;
          s.perchSleep = false;
          s.perchX = geo.perchX;
          s.perchY = geo.perchY;
          s.targetX = Math.max(b.minX, Math.min(b.maxX, geo.perchX));
          s.targetY = Math.max(b.minY, Math.min(b.maxY, geo.perchY + 34));
          setBehaviorState('approachComposer', 7000);
          pendingPerchClipRef.current = meta.id;
          return;
        }
        // No perch on this screen — she only ever sits on the real perches, never mid-screen.
        showBubble('No place to sit here~ open a chat and try again!', 2600);
        return;
      }
      playEmote(meta, true);
    },
    [getPerchGeometry, playEmote, setBehaviorState, showBubble]
  );

  const triggerPetReaction = useCallback(() => {
````

#### Edit B71 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
    d.headDirChanges = 0;
    d.petTriggered = false;

    // Long press on head or body only triggers affectionate pet reaction (NEVER any menu)
    if (d.longPressTimer !== null) window.clearTimeout(d.longPressTimer);
    d.longPressTimer = window.setTimeout(() => {
      if (dragRef.current.active && dragRef.current.movedDistance < 10) {
        dragRef.current.petTriggered = true;
        triggerPetReaction();
      }
    }, 440);

    try {
````

**REPLACE WITH:**

````tsx
    d.headDirChanges = 0;
    d.petTriggered = false;
    d.wheelOpened = false;

    // Long press (holding still) opens the animation wheel; any drag cancels it. Models without
    // animations (legacy renderer) keep the old affectionate pet reaction.
    if (d.longPressTimer !== null) window.clearTimeout(d.longPressTimer);
    d.longPressTimer = window.setTimeout(() => {
      const cur = dragRef.current;
      cur.longPressTimer = null;
      if (!cur.active || cur.petTriggered || cur.movedDistance > WHEEL_MOVE_TOLERANCE_PX) return;
      if (simRef.current.behavior === 'drag') return;
      if (openEmoteWheel()) {
        cur.wheelOpened = true;
      } else {
        cur.petTriggered = true;
        triggerPetReaction();
      }
    }, WHEEL_LONG_PRESS_MS);

    try {
````

#### Edit B72 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
    const stepDx = e.clientX - d.lastClientX;
    d.lastClientX = e.clientX;
    d.movedDistance = Math.max(d.movedDistance, dist);

    if (d.movedDistance > 10 && d.longPressTimer !== null) {
      window.clearTimeout(d.longPressTimer);
      d.longPressTimer = null;
````

**REPLACE WITH:**

````tsx
    const stepDx = e.clientX - d.lastClientX;
    d.lastClientX = e.clientX;
    if (d.wheelOpened) {
      // Finger still down after the long press: slide onto a number (GTA style).
      wheelRef.current?.hover(e.clientX, e.clientY);
      return;
    }
    d.movedDistance = Math.max(d.movedDistance, dist);

    if (d.movedDistance > WHEEL_MOVE_TOLERANCE_PX && d.longPressTimer !== null) {
      window.clearTimeout(d.longPressTimer);
      d.longPressTimer = null;
````

#### Edit B73 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
    s.dragTiltDeg = 0;

    if (d.petTriggered) return;
````

**REPLACE WITH:**

````tsx
    s.dragTiltDeg = 0;

    if (d.wheelOpened) {
      d.wheelOpened = false;
      if (e.type === 'pointerup') wheelRef.current?.release(e.clientX, e.clientY);
      return;
    }
    if (d.petTriggered) return;
````

#### Edit B74 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx

    const now = Date.now();
    const gap = now - s.lastTapAt;
    s.lastTapAt = now;
````

**REPLACE WITH:**

````tsx

    const now = Date.now();
    // PC: triple click opens the animation wheel.
    if (e.pointerType === 'mouse' && e.type === 'pointerup') {
      s.mouseClickCount = now - s.lastMouseClickAt < TRIPLE_CLICK_GAP_MS ? s.mouseClickCount + 1 : 1;
      s.lastMouseClickAt = now;
      if (s.mouseClickCount >= 3 && emotesRef.current.length) {
        s.mouseClickCount = 0;
        s.rapidTapCount = 0;
        if (s.behavior === 'jump') setBehaviorState('idle', 2400);
        openEmoteWheel();
        return;
      }
    }
    const gap = now - s.lastTapAt;
    s.lastTapAt = now;
````

#### Edit B75 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
      aria-live="off"
    >
      {miniGame.active && (
        <div className="pointer-events-none fixed top-16 left-1/2 -translate-x-1/2 z-50 px-3.5 py-1.5 rounded-xl bg-white/95 dark:bg-[#202C33]/95 border border-slate-200 dark:border-slate-700 shadow-lg text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-3 tabular-nums">
````

**REPLACE WITH:**

````tsx
      aria-live="off"
    >
      {wheel && (
        <BuddyEmoteWheel
          ref={wheelRef}
          items={wheel.items}
          anchorX={wheel.x}
          anchorY={wheel.y}
          onPick={pickEmoteFromWheel}
          onClose={() => setWheel(null)}
        />
      )}

      {miniGame.active && (
        <div className="pointer-events-none fixed top-16 left-1/2 -translate-x-1/2 z-50 px-3.5 py-1.5 rounded-xl bg-white/95 dark:bg-[#202C33]/95 border border-slate-200 dark:border-slate-700 shadow-lg text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-3 tabular-nums">
````

#### Edit B76 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
                    }}
                    onFallbackRequired={handleMateFailure}
                  />
                )}
````

**REPLACE WITH:**

````tsx
                    }}
                    onFallbackRequired={handleMateFailure}
                    hiddenClips={emoteSettings.hiddenClips}
                    sharedClipsUrl={emoteSettings.sharedClipsUrl || undefined}
                    onEmotes={handleEmotes}
                  />
                )}
````

#### Edit B77 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
          data-no-tab-swipe="true"
          tabIndex={0}
          aria-label="Miko — tap, pet her head, or drag her around"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMoveOnBuddy}
````

**REPLACE WITH:**

````tsx
          data-no-tab-swipe="true"
          tabIndex={0}
          aria-label="Miko — tap, pet her head, drag her around, or long-press (triple-click on PC) for animations"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMoveOnBuddy}
````

### `src/components/AdminBuddyModelsTab.tsx` (7 edits)

#### Edit B78 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Ban, Check, Copy, Eye, EyeOff, Gift, Link2, Plus, RefreshCw, Sparkles, Trash2, Upload } from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { checkMateModel, optimizeModelFile } from '../lib/mate/optimizeModel.ts';
import { useToast } from '../context/ToastContext.tsx';

// Live preview of the picked model (lazy: the 3D engine loads only when the admin picks a file).
````

**REPLACE WITH:**

````tsx
import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Ban, Check, Copy, Eye, EyeOff, Film, Gift, Link2, Plus, RefreshCw, Sparkles, Trash2, Upload } from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { checkMateModel, optimizeModelFile } from '../lib/mate/optimizeModel.ts';
import { useToast } from '../context/ToastContext.tsx';
import { AdminBuddyAnimationsPanel, AdminSharedClipsList, type AdminSharedClip } from './AdminBuddyAnimationsPanel.tsx';

// Live preview of the picked model (lazy: the 3D engine loads only when the admin picks a file).
````

#### Edit B79 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
  sortOrder: number;
  scale?: number;
  url: string;
  createdAt: string;
````

**REPLACE WITH:**

````tsx
  sortOrder: number;
  scale?: number;
  hiddenClips?: string[];
  url: string;
  createdAt: string;
````

#### Edit B80 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
  models: AdminBuddyModel[];
  codes: AdminBuddyCode[];
}
````

**REPLACE WITH:**

````tsx
  models: AdminBuddyModel[];
  codes: AdminBuddyCode[];
  sharedClips?: AdminSharedClip[];
}
````

#### Edit B81 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
  const [data, setData] = useState<AdminBuddyPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
````

**REPLACE WITH:**

````tsx
  const [data, setData] = useState<AdminBuddyPayload | null>(null);
  const [loading, setLoading] = useState(true);
  // Model whose own animations panel is open (one at a time — each panel renders a 3D preview).
  const [animModelId, setAnimModelId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
````

#### Edit B82 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
                </select>
              </label>
              <a href={m.url} target="_blank" rel="noreferrer" className={btnGhost}>
                <Link2 className="w-3.5 h-3.5" /> File
````

**REPLACE WITH:**

````tsx
                </select>
              </label>
              <button
                type="button"
                className={btnGhost}
                onClick={() => setAnimModelId((cur) => (cur === m.id ? null : m.id))}
                title="Animations inside this model: preview, turn off, or share with every model"
              >
                <Film className="w-3.5 h-3.5" /> Animations
              </button>
              <a href={m.url} target="_blank" rel="noreferrer" className={btnGhost}>
                <Link2 className="w-3.5 h-3.5" /> File
````

#### Edit B83 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
````

**REPLACE WITH:**

````tsx
                <Trash2 className="w-3.5 h-3.5" />
              </button>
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
              )}
            </div>
          ))}
````

#### Edit B84 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
          )}
        </div>

        <form onSubmit={addModel} className="grid gap-3 sm:grid-cols-2 pt-2">
````

**REPLACE WITH:**

````tsx
          )}
        </div>
        <AdminSharedClipsList<AdminBuddyPayload>
          clips={data?.sharedClips || []}
          modelName={(id) => data?.models.find((x) => x.id === id)?.name || id}
          onData={setData}
        />

        <form onSubmit={addModel} className="grid gap-3 sm:grid-cols-2 pt-2">
````

---

## Part C — Check after applying

1. `npm run lint` and `npm run build` pass.
2. Admin → Buddy Models: upload a model that has animations inside (e.g. a .glb with Catwalk / dances). Press **Animations** on its row: after a few seconds the list of its animations appears; ▶ plays one in the preview. Press **Share with all** on "Catwalk" and on a dance — they appear under "Animations shared with every model". Turn one animation **Off**.
3. As a user with Nezuko (default): long-press the buddy on a phone (or triple-click on PC). The wheel opens with numbered slots; the shared Catwalk / dance are in it. Pick Catwalk: Nezuko catwalks across the screen.
4. Drag the buddy around and keep holding still at the end: the wheel must **not** open. A single tap still gives the normal reactions; patting her head still works.
5. As a user with the model from step 2: leave her alone for a minute or two — now and then she plays one of her own animations (the one turned Off never plays and is not in the wheel). On a spot (tab bar / "Chats" title / search box) she sometimes uses the model's own sitting animation.
