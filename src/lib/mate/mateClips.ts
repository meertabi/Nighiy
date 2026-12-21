/**
 * Mate clip library — ONE shared animation set that drives EVERY buddy model.
 *
 * Clips live on the normalized VRM humanoid skeleton (the same idea as .vrma files), so
 * any VRM, or any plain humanoid GLB that mateAvatar.ts maps onto a humanoid, can play them.
 * No per-model animation work is ever needed again.
 *
 *  - Motion-captured clips come from a compact pack served at /buddy/mate-clips.json
 *    (≈ 240 KB gzip, fetched lazily once, cached by the browser / Cache API).
 *  - A few extra clips (drag-hang, jump, stretch) are authored right here in code.
 */
import * as THREE from 'three';
import type { VRMHumanBoneName, VRMHumanoid } from '@pixiv/three-vrm';

export const MATE_CLIPS_URL = '/buddy/mate-clips.json?v=1';
const CACHE_STORAGE_NAME = 'p2p-buddy-glb-v1';

export interface PackedClip {
  d: number; // duration (s)
  n: number; // frame count at pack fps
  hy: number; // rest hips height of the source animation
  b: Record<string, [string, string]>; // bone -> [Uint16 frame idx b64, Int16 xyzw b64]
  h: [string, string] | null; // hips translation [idx, Int16 mm]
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
  v: number;
  fps: number;
  clips: Record<string, PackedClip>;
}

export interface MateClipData {
  id: string;
  duration: number;
  restHipsY: number;
  rotations: Map<VRMHumanBoneName, { times: Float32Array; values: Float32Array }>;
  hips: { times: Float32Array; values: Float32Array } | null;
  /** Hips translation is relative (procedural clips): add to the model's own rest hips. */
  hipsRelative?: boolean;
  /** Forward-walk length before any trimmed turnaround (used for speed, not loop cutoff). */
  walkFor?: number;
}

export const WALK_CLIP_RE = /walk|jog|run|strut|march|stroll/i;

const trimCache = new WeakMap<MateClipData, MateClipData>();

/**
 * Runway / Mixamo walk clips ("Catwalk Walk") often walk forward, turn 180°, and walk back.
 * Since our buddy faces the direction she walks on screen, playing the turnaround turns her
 * upside down / backwards relative to movement. Trim the clip cleanly to the forward loop!
 */
export function trimTurnaround(data: MateClipData): MateClipData {
  const cached = trimCache.get(data);
  if (cached) return cached;
  const trimmed = trimTurnaroundRaw(data);
  trimCache.set(data, trimmed);
  return trimmed;
}

function trimTurnaroundRaw(data: MateClipData): MateClipData {
  const hipsRot = data.rotations.get('hips');
  if (!hipsRot) return data;
  const n = hipsRot.times.length;
  if (n < 12 || data.duration <= 0) return data;
  // Require uniform frame count across rotations and hips track so frame indices match directly.
  for (const r of data.rotations.values()) if (r.times.length !== n) return data;
  if (data.hips && data.hips.times.length !== n) return data;

  const dt = hipsRot.times[n - 1] / (n - 1);
  if (!Number.isFinite(dt) || dt <= 0) return data;

  // Unwrap hips facing yaw (radians around world +Y).
  const yaw = new Float32Array(n);
  const rv = hipsRot.values;
  for (let i = 0; i < n; i++) {
    const x = rv[i * 4];
    const y = rv[i * 4 + 1];
    const z = rv[i * 4 + 2];
    const w = rv[i * 4 + 3];
    let ang = Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y));
    if (i > 0) {
      let d = ang - yaw[i - 1];
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      ang = yaw[i - 1] + d;
    }
    yaw[i] = ang;
  }

  const baseYaw = yaw[0];
  let turnAt = -1;
  const turnRad = (60 * Math.PI) / 180;
  for (let i = 1; i < n; i++) {
    if (Math.abs(yaw[i] - baseYaw) > turnRad) {
      turnAt = i;
      break;
    }
  }
  if (turnAt < 0) return data;

  // Backtrack out of the start of the turn.
  const quietRad = (25 * Math.PI) / 180;
  let s1 = turnAt - 1;
  while (s1 > 1 && Math.abs(yaw[s1] - baseYaw) > quietRad) s1--;
  const minLen = Math.max(4, Math.round(0.8 / dt));
  if (s1 < minLen + 1) return data;

  // Find the cleanest loop window [a..b] inside [0..s1].
  const bones = Array.from(data.rotations.values());
  const hv = data.hips?.values;
  let bestScore = Infinity;
  let a0 = 0;
  let b0 = s1;
  const aMax = Math.floor(s1 * 0.5);
  for (let a = 0; a <= aMax; a++) {
    for (let b = a + minLen; b <= s1; b++) {
      let score = 0;
      for (const tr of bones) {
        const av = tr.values;
        const ai = a * 4;
        const bi = b * 4;
        const dot = Math.abs(
          av[ai] * av[bi] + av[ai + 1] * av[bi + 1] + av[ai + 2] * av[bi + 2] + av[ai + 3] * av[bi + 3]
        );
        score += 1 - Math.min(1, dot);
      }
      if (hv) score += Math.abs(hv[a * 3 + 1] - hv[b * 3 + 1]) * 2;
      // Gently prefer longer loops so we keep a full stride.
      score += 0.1 * ((s1 - (b - a)) / s1);
      if (score < bestScore) {
        bestScore = score;
        a0 = a;
        b0 = b;
      }
    }
  }

  const m = b0 - a0 + 1;
  const times = new Float32Array(m);
  for (let i = 0; i < m; i++) times[i] = i * dt;

  const rotations = new Map<VRMHumanBoneName, { times: Float32Array; values: Float32Array }>();
  for (const [k, tr] of data.rotations) {
    rotations.set(k, { times, values: tr.values.slice(a0 * 4, (b0 + 1) * 4) });
  }
  const hips = data.hips
    ? { times, values: data.hips.values.slice(a0 * 3, (b0 + 1) * 3) }
    : null;

  return {
    ...data,
    duration: (m - 1) * dt,
    rotations,
    hips,
    walkFor: s1 * dt,
  };
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function u16(b64: string): Uint16Array {
  const bytes = b64ToBytes(b64);
  return new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
}
function i16(b64: string): Int16Array {
  const bytes = b64ToBytes(b64);
  return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
}

function withCacheBust(url: string): string {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}_cb=${Date.now()}`;
}

async function fetchJsonCached(url: string): Promise<ClipPack> {
  let cache: Cache | null = null;
  if (typeof caches !== 'undefined') {
    try {
      cache = await caches.open(CACHE_STORAGE_NAME);
      const hit = await cache.match(url);
      if (hit && hit.ok) {
        try {
          const data = (await hit.json()) as ClipPack;
          if (data && typeof data === 'object' && data.clips) return data;
        } catch {
          // evict corrupted / HTML cache entry below
        }
        await cache.delete(url).catch(() => undefined);
      }
    } catch {
      cache = null;
    }
  }
  const tryFetch = async (target: string, reload: boolean) => {
    const signal =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(5000)
        : undefined;
    const res = await fetch(target, {
      credentials: 'same-origin',
      ...(reload ? { cache: 'reload' as RequestCache } : {}),
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${target}`);
    const cloned = cache ? res.clone() : null;
    const data = (await res.json()) as ClipPack;
    if (!data || typeof data !== 'object' || !data.clips) {
      throw new Error(`Invalid clip pack response fetching ${target}`);
    }
    return { data, cloned };
  };
  let result: { data: ClipPack; cloned: Response | null };
  try {
    result = await tryFetch(url, false);
  } catch {
    result = await tryFetch(withCacheBust(url), true);
  }
  if (cache && result.cloned) {
    await cache.put(url, result.cloned).catch(() => undefined);
  }
  return result.data;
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

type SharedEmoteMeta = Omit<MateEmoteMeta, 'move' | 'key' | 'mode' | 'random'> & { moveH: number };
const sharedPromises = new Map<string, Promise<Array<{ data: MateClipData; meta: SharedEmoteMeta }>>>();

/** Animations the admin shared with every model (/buddy/shared-clips.json?v=…). Never throws. */
export function loadSharedEmoteClips(url: string): Promise<Array<{ data: MateClipData; meta: SharedEmoteMeta }>> {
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
let warnedClipsFallback = false;

/** Loads + decodes the shared clip pack once per page, falling back to procedural clips if unavailable. */
export function loadMateClips(): Promise<Map<string, MateClipData>> {
  if (packPromise) return packPromise;
  packPromise = (async () => {
    const out = new Map<string, MateClipData>();
    try {
      const pack = await fetchJsonCached(MATE_CLIPS_URL);
      const fps = pack.fps || 20;
      for (const [id, c] of Object.entries(pack.clips)) {
        void fps;
        out.set(id, unpackClip(id, c));
      }
    } catch (err) {
      if (!warnedClipsFallback) {
        warnedClipsFallback = true;
        console.warn('[mate-clips] remote clip pack unavailable, using built-in procedural clips:', err instanceof Error ? err.message : err);
      }
    }
    for (const proc of buildProceduralClips()) out.set(proc.id, proc);
    return out;
  })();
  return packPromise;
}

/* ------------------------------------------------------------------ */
/* Procedural clips authored once on the humanoid — work on all models */
/* ------------------------------------------------------------------ */

const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
function qe(x: number, y: number, z: number): number[] {
  _q.setFromEuler(_e.set(x, y, z, 'XYZ'));
  return [_q.x, _q.y, _q.z, _q.w];
}

type KeyPose = Partial<Record<VRMHumanBoneName, [number, number, number]>>;

function authorClip(
  id: string,
  keys: Array<{ t: number; pose: KeyPose; hipsY?: number }>,
  duration: number
): MateClipData {
  const bones = new Set<VRMHumanBoneName>();
  keys.forEach((k) => Object.keys(k.pose).forEach((b) => bones.add(b as VRMHumanBoneName)));
  const rotations = new Map<VRMHumanBoneName, { times: Float32Array; values: Float32Array }>();
  bones.forEach((bone) => {
    const times: number[] = [];
    const values: number[] = [];
    keys.forEach((k) => {
      const e = k.pose[bone] || [0, 0, 0];
      times.push(k.t);
      values.push(...qe(e[0], e[1], e[2]));
    });
    rotations.set(bone, { times: Float32Array.from(times), values: Float32Array.from(values) });
  });
  const hasHips = keys.some((k) => k.hipsY !== undefined);
  const hips = hasHips
    ? {
        times: Float32Array.from(keys.map((k) => k.t)),
        values: Float32Array.from(keys.flatMap((k) => [0, k.hipsY || 0, 0])),
      }
    : null;
  return { id, duration, restHipsY: 1, rotations, hips, hipsRelative: true };
}

// Normalized humanoid axes (VRM 1.0, model faces +Z, its left is +X):
//  arms hang down = upperArm z: L -1.25 / R +1.25 ; legs forward = upperLeg x: -1.4
function buildProceduralClips(): MateClipData[] {
  const hangA: KeyPose = {
    leftUpperArm: [0, 0.15, 0.5], rightUpperArm: [0, -0.15, -0.5],
    leftLowerArm: [0, -0.25, 0.2], rightLowerArm: [0, 0.25, -0.2],
    leftUpperLeg: [-0.18, 0, 0.04], rightUpperLeg: [0.12, 0, -0.04],
    leftLowerLeg: [0.35, 0, 0], rightLowerLeg: [0.2, 0, 0],
    spine: [0.06, 0, 0], head: [0.1, 0, 0],
  };
  const hangB: KeyPose = {
    ...hangA,
    leftUpperLeg: [0.12, 0, 0.04], rightUpperLeg: [-0.18, 0, -0.04],
    leftLowerLeg: [0.2, 0, 0], rightLowerLeg: [0.38, 0, 0],
  };
  const drag = authorClip('drag', [
    { t: 0, pose: hangA }, { t: 0.55, pose: hangB }, { t: 1.1, pose: hangA },
  ], 1.1);

  const stand: KeyPose = {
    leftUpperArm: [0, 0, -1.2], rightUpperArm: [0, 0, 1.2],
    leftLowerArm: [0, -0.15, 0], rightLowerArm: [0, 0.15, 0],
  };
  const crouch: KeyPose = {
    ...stand,
    spine: [0.32, 0, 0],
    leftUpperLeg: [-0.95, 0, 0], rightUpperLeg: [-0.95, 0, 0],
    leftLowerLeg: [1.5, 0, 0], rightLowerLeg: [1.5, 0, 0],
    leftFoot: [-0.55, 0, 0], rightFoot: [-0.55, 0, 0],
    leftUpperArm: [0.4, 0, -1.0], rightUpperArm: [0.4, 0, 1.0],
  };
  const air: KeyPose = {
    spine: [-0.1, 0, 0],
    leftUpperArm: [0, 0, 0.6], rightUpperArm: [0, 0, -0.6],
    leftLowerArm: [0, -0.3, 0], rightLowerArm: [0, 0.3, 0],
    leftUpperLeg: [-0.5, 0, 0], rightUpperLeg: [-0.2, 0, 0],
    leftLowerLeg: [0.9, 0, 0], rightLowerLeg: [0.5, 0, 0],
  };
  const jump = authorClip('jump', [
    { t: 0, pose: stand, hipsY: 0 },
    { t: 0.16, pose: crouch, hipsY: -0.22 },
    { t: 0.36, pose: air, hipsY: 0.02 },
    { t: 0.62, pose: crouch, hipsY: -0.18 },
    { t: 0.85, pose: stand, hipsY: 0 },
  ], 0.85);

  const reach: KeyPose = {
    spine: [-0.12, 0, 0], chest: [-0.1, 0, 0], head: [-0.25, 0, 0.08],
    leftUpperArm: [0, 0, 1.25], rightUpperArm: [0, 0, -1.25],
    leftLowerArm: [0, -0.5, 0], rightLowerArm: [0, 0.5, 0],
  };
  const stretch = authorClip('stretch', [
    { t: 0, pose: stand }, { t: 0.7, pose: reach }, { t: 1.6, pose: reach },
    { t: 2.3, pose: stand },
  ], 2.3);

  const idleA: KeyPose = {
    ...stand,
    spine: [0.02, 0, 0],
    head: [0, 0.03, 0],
  };
  const idleB: KeyPose = {
    ...stand,
    spine: [-0.025, 0, 0],
    chest: [-0.02, 0, 0],
    head: [-0.02, -0.03, 0],
    leftUpperArm: [0, 0, -1.16],
    rightUpperArm: [0, 0, 1.16],
  };
  const idle = authorClip('idle', [
    { t: 0, pose: idleA, hipsY: 0 },
    { t: 1.4, pose: idleB, hipsY: 0.015 },
    { t: 2.8, pose: idleA, hipsY: 0 },
  ], 2.8);

  const walkA: KeyPose = {
    leftUpperArm: [0.35, 0, -1.18], rightUpperArm: [-0.35, 0, 1.18],
    leftLowerArm: [-0.25, 0, 0], rightLowerArm: [-0.1, 0, 0],
    leftUpperLeg: [-0.42, 0, 0], rightUpperLeg: [0.36, 0, 0],
    leftLowerLeg: [0.22, 0, 0], rightLowerLeg: [0.42, 0, 0],
    spine: [0.06, 0.08, 0],
  };
  const walkMid: KeyPose = {
    ...stand,
    spine: [0.04, 0, 0],
  };
  const walkB: KeyPose = {
    leftUpperArm: [-0.35, 0, -1.18], rightUpperArm: [0.35, 0, 1.18],
    leftLowerArm: [-0.1, 0, 0], rightLowerArm: [-0.25, 0, 0],
    leftUpperLeg: [0.36, 0, 0], rightUpperLeg: [-0.42, 0, 0],
    leftLowerLeg: [0.42, 0, 0], rightLowerLeg: [0.22, 0, 0],
    spine: [0.06, -0.08, 0],
  };
  const walk = authorClip('walk', [
    { t: 0, pose: walkA, hipsY: -0.02 },
    { t: 0.25, pose: walkMid, hipsY: 0.025 },
    { t: 0.5, pose: walkB, hipsY: -0.02 },
    { t: 0.75, pose: walkMid, hipsY: 0.025 },
    { t: 1.0, pose: walkA, hipsY: -0.02 },
  ], 1.0);

  const sitPose: KeyPose = {
    leftUpperArm: [0.15, 0, -1.1], rightUpperArm: [0.15, 0, 1.1],
    leftLowerArm: [-0.55, -0.2, 0], rightLowerArm: [-0.55, 0.2, 0],
    leftUpperLeg: [-1.42, 0, 0.06], rightUpperLeg: [-1.42, 0, -0.06],
    leftLowerLeg: [1.35, 0, 0], rightLowerLeg: [1.35, 0, 0],
    spine: [0.04, 0, 0],
  };
  const sitIdle = authorClip('sitIdle', [
    { t: 0, pose: sitPose, hipsY: -0.45 },
    { t: 1.5, pose: { ...sitPose, spine: [0.01, 0, 0], head: [-0.02, 0.03, 0] }, hipsY: -0.445 },
    { t: 3.0, pose: sitPose, hipsY: -0.45 },
  ], 3.0);

  const waveA: KeyPose = {
    ...stand,
    rightUpperArm: [0, 0.25, -1.05],
    rightLowerArm: [0, 0.35, -0.95],
    head: [0, -0.06, -0.06],
  };
  const waveB: KeyPose = {
    ...stand,
    rightUpperArm: [0, 0.25, -1.05],
    rightLowerArm: [0, 0.35, -0.25],
    head: [0, -0.06, -0.02],
  };
  const wave = authorClip('wave', [
    { t: 0, pose: stand },
    { t: 0.25, pose: waveA },
    { t: 0.5, pose: waveB },
    { t: 0.75, pose: waveA },
    { t: 1.0, pose: waveB },
    { t: 1.35, pose: stand },
  ], 1.35);

  return [idle, walk, sitIdle, wave, drag, jump, stretch];
}

/* ------------------------------------------------------------------ */
/* Bind clip data to a concrete model                                  */
/* ------------------------------------------------------------------ */

/**
 * Creates a THREE.AnimationClip targeting the model's normalized humanoid bones.
 * metaVersion '0' (VRM 0.x) mirrors X/Z exactly like @pixiv/three-vrm-animation does.
 */
export function bindMateClip(data: MateClipData, humanoid: VRMHumanoid, metaVersion: '0' | '1'): THREE.AnimationClip {
  const tracks: THREE.KeyframeTrack[] = [];
  const flip = metaVersion === '0';
  data.rotations.forEach((tr, bone) => {
    const node = humanoid.getNormalizedBoneNode(bone);
    if (!node) return;
    const values = flip ? tr.values.map((v, i) => (i % 2 === 0 ? -v : v)) : tr.values;
    tracks.push(new THREE.QuaternionKeyframeTrack(`${node.name}.quaternion`, tr.times, values));
  });
  if (data.hips) {
    const node = humanoid.getNormalizedBoneNode('hips');
    const rest = humanoid.normalizedRestPose.hips?.position;
    if (node && rest) {
      const restY = rest[1];
      const values = new Float32Array(data.hips.values.length);
      if (data.hipsRelative) {
        const s = restY; // offsets are in "hips heights"
        for (let i = 0; i < values.length; i += 3) {
          values[i] = rest[0];
          values[i + 1] = restY + data.hips.values[i + 1] * s;
          values[i + 2] = rest[2];
        }
      } else {
        const scale = restY / (data.restHipsY || 1);
        for (let i = 0; i < values.length; i++) {
          const v = data.hips.values[i] * scale;
          values[i] = flip && i % 3 !== 1 ? -v : v;
        }
      }
      tracks.push(new THREE.VectorKeyframeTrack(`${node.name}.position`, data.hips.times, values));
    }
  }
  return new THREE.AnimationClip(data.id, data.duration, tracks);
}
