# P2P Buddy — Desktop-Mate engine (any model the admin uploads just works)

Apply this whole document to the project **exactly as written**. It is ONE self-contained update on top of the current code (commit `a505eb7`). It replaces the earlier "Buddy models + Redeem" and "Nezuko" documents — if those were never applied, that is fine; everything is included here.

## What this update does

1. **Desktop-Mate engine for the web.** The buddy is now driven by a web rewrite of the open-source *Mate-Engine* desktop-mate idea (TypeScript + three.js + `@pixiv/three-vrm`). ONE shared animation library (24 motion-captured clips + 3 procedural ones, ≈ 240 KB gzip, `/buddy/mate-clips.json`) drives **every** model: idle variations, walk, run, sit down / sitting idle on the message box, wave, bow, nod, laugh, clap, dance, thinking, surprised, bashful (pet), drag (held by the arms), jump, yawn/stretch, sleep. Blink, look-at, face expressions (happy / sad / angry / surprised) and automatic hair/skirt spring physics are added on top.
2. **Admin just uploads a model and it is done.** Admin → Buddy Models accepts **`.vrm` (VRoid / VRM 0.x / 1.0) or humanoid `.glb`** up to 12 MB. Before upload, the admin's browser automatically shrinks textures (≤1024 px WebP) and morph data (e.g. a 20 MB VRoid file → 6.3 MB), then test-loads the model and shows "✓ all shared animations will work" — or a clear error such as "No humanoid skeleton found". No per-model code or animation work ever.
3. **Nezuko stays the free default** for everyone (`/buddy/neziko.glb`, 246 KB). Extra models are unlocked with admin-issued public **redeem codes** in Settings → Buddy Model / Redeem Code.
4. **Never slows the site.** All 3D code is lazy-loaded only when the buddy is shown (MateBuddy3D 20 KB + loader 38 KB gzip), the clip pack and models are cached (HTTP cache + Cache API), and the model downloads only after the user selects it. Works on mobile and desktop.
5. **Safe fallback.** If a model cannot be driven by the mate engine, the previous renderer (`ChitandaGlbMate`) is used; if that fails too, the buddy falls back to Nezuko.

## Rules for applying

- Add exactly the two npm packages shown in the `package.json` edit (exact versions `3.6.1`), then install. Do **not** add any other package. Do **not** refactor or reformat unrelated code; keep every other feature, style and text exactly as it is.
- **No database migration is needed.** Tables (`buddy_models`, `buddy_model_assets`, `buddy_redeem_codes`, `buddy_code_redemptions`, `buddy_user_models`) are created automatically (SQLite + Cloud SQL `CREATE TABLE IF NOT EXISTS`) and restored from Cloud SQL after restarts. Uploaded model files are stored in Cloud SQL too.
- Binary assets (`neziko.glb`, `mate-clips.json.gz`) are NOT in this document: the server downloads them once from the project's Dropbox mirror and caches them on disk. Nothing to do.
- Part A: create the files with the full contents given (copy character-for-character).
- Part B: each edit gives a **FIND** block that appears exactly once in the file (apply the edits of a file in the given order), and a **REPLACE WITH** block. Replace only that text.
- Finally run `npm run lint` and `npm run build`; both must pass with zero errors.

---

## Part A — New files (create)

### A. `src/lib/mate/mateClips.ts`

Shared animation library loader (one clip pack for every model) + procedural clips (drag, jump, stretch).

````ts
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

interface PackedClip {
  d: number; // duration (s)
  n: number; // frame count at pack fps
  hy: number; // rest hips height of the source animation
  b: Record<string, [string, string]>; // bone -> [Uint16 frame idx b64, Int16 xyzw b64]
  h: [string, string] | null; // hips translation [idx, Int16 mm]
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

async function fetchJsonCached(url: string): Promise<ClipPack> {
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(CACHE_STORAGE_NAME);
      const hit = await cache.match(url);
      if (hit && hit.ok) return (await hit.json()) as ClipPack;
      const res = await fetch(url, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await cache.put(url, res.clone());
      return (await res.json()) as ClipPack;
    } catch {
      // Cache API blocked (private mode / WebView) -> plain fetch below
    }
  }
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return (await res.json()) as ClipPack;
}

let packPromise: Promise<Map<string, MateClipData>> | null = null;

/** Loads + decodes the shared clip pack once per page. */
export function loadMateClips(): Promise<Map<string, MateClipData>> {
  if (packPromise) return packPromise;
  packPromise = (async () => {
    const pack = await fetchJsonCached(MATE_CLIPS_URL);
    const out = new Map<string, MateClipData>();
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
    return out;
  })().catch((err) => {
    packPromise = null;
    throw err;
  });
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

  return [drag, jump, stretch];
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
````

### A. `src/lib/mate/mateAvatar.ts`

Universal model loader: VRM 0.x/1.0 via three-vrm, and any humanoid GLB (Mixamo, VRoid export, Rigify, Auto-Rig Pro, Blender basic…) is auto-mapped onto a VRM humanoid so the shared clips drive it. Auto spring-bone hair/cloth physics, expression mapping, rig repairs, Cache API.

````ts
/**
 * Mate avatar loader — turns ANY humanoid model into a "mate" that the shared clip library
 * (mateClips.ts) can drive:
 *
 *  - .vrm (VRM 0.x / 1.0, e.g. from VRoid Studio / VRoid Hub / Booth): loaded with
 *    @pixiv/three-vrm — MToon toon shading, expressions, look-at and spring-bone physics
 *    (hair / skirt / ribbons) all come from the file itself.
 *  - plain humanoid .glb (Mixamo, Blender, Rigify, Auto-Rig Pro, VRoid-exported GLB …):
 *    bones are auto-detected (buddyRig.ts), the rest pose is straightened to a T-pose,
 *    a VRM humanoid is built on top, face morphs are auto-mapped to VRM expressions and
 *    hair / skirt bones get automatic spring physics.
 *
 * Every model is normalized to the same height and stands on y = 0.
 */
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import {
  VRMLoaderPlugin,
  VRMUtils,
  VRMHumanoid,
  VRMExpression,
  VRMExpressionManager,
  VRMExpressionMorphTargetBind,
  VRMSpringBoneJoint,
  VRMSpringBoneManager,
  type VRM,
  type VRMHumanBoneName,
  type VRMHumanBones,
} from '@pixiv/three-vrm';
import { detectHumanoidRig, type RigSlot } from '../buddyRig.ts';

export const MATE_TARGET_HEIGHT = 1.55;
const CACHE_STORAGE_NAME = 'p2p-buddy-glb-v1';

export interface MateAvatar {
  /** Wrapper group: normalized height, feet on y = 0, facing +Z. Add this to the scene. */
  root: THREE.Group;
  /** Model scene that owns the normalized humanoid rig (AnimationMixer root). */
  scene: THREE.Object3D;
  humanoid: VRMHumanoid;
  metaVersion: '0' | '1';
  isVrm: boolean;
  vrm: VRM | null;
  expressions: VRMExpressionManager | null;
  /** Normalized rest hips height (in model units, before the wrapper scale). */
  restHipsY: number;
  /** Wrapper scale applied to fit MATE_TARGET_HEIGHT. */
  fitScale: number;
  hasSpring: boolean;
  /** Call after the mixer + procedural layers have written the normalized pose. */
  update: (dt: number) => void;
  /** Re-seat spring bones (after teleport-like jumps, e.g. drag release). */
  resetPhysics: () => void;
  dispose: () => void;
  report: { boneCount: number; meshCount: number; morphs: string[]; kind: 'vrm' | 'glb' };
}

async function fetchBufferCached(url: string): Promise<ArrayBuffer> {
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(CACHE_STORAGE_NAME);
      const hit = await cache.match(url);
      if (hit && hit.ok) return await hit.arrayBuffer();
      const res = await fetch(url, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
      await cache.put(url, res.clone());
      return await res.arrayBuffer();
    } catch {
      // Cache API unavailable -> plain fetch
    }
  }
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return await res.arrayBuffer();
}

function parseGltf(buffer: ArrayBuffer): Promise<GLTF> {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  loader.register((parser) => new VRMLoaderPlugin(parser, { autoUpdateHumanBones: true }));
  return new Promise<GLTF>((resolve, reject) => loader.parse(buffer, '', resolve, reject));
}

const SLOT_TO_VRM: Partial<Record<RigSlot, VRMHumanBoneName>> = {
  hip: 'hips',
  neck: 'neck',
  head: 'head',
  shoulderL: 'leftShoulder',
  upperArmL: 'leftUpperArm',
  forearmL: 'leftLowerArm',
  handL: 'leftHand',
  shoulderR: 'rightShoulder',
  upperArmR: 'rightUpperArm',
  forearmR: 'rightLowerArm',
  handR: 'rightHand',
  thighL: 'leftUpperLeg',
  shinL: 'leftLowerLeg',
  footL: 'leftFoot',
  thighR: 'rightUpperLeg',
  shinR: 'rightLowerLeg',
  footR: 'rightFoot',
};

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();

/** Rotate `bone` (in world space) so the bone->child direction points along `target`. */
function aimBone(bone: THREE.Object3D, child: THREE.Object3D, target: THREE.Vector3): void {
  bone.updateWorldMatrix(true, false);
  child.updateWorldMatrix(true, false);
  const from = bone.getWorldPosition(_v1);
  const dir = child.getWorldPosition(_v2).sub(from);
  if (dir.lengthSq() < 1e-10) return;
  dir.normalize();
  const delta = _q1.setFromUnitVectors(dir, target);
  const world = bone.getWorldQuaternion(_q2);
  const newWorld = delta.multiply(world);
  const parentWorld = new THREE.Quaternion();
  if (bone.parent) bone.parent.getWorldQuaternion(parentWorld);
  bone.quaternion.copy(parentWorld.invert().multiply(newWorld));
  bone.updateMatrixWorld(true);
}

/** First descendant bone of `bone` that lies on the path to `toward` (or its first child bone). */
function chainChild(bone: THREE.Object3D, toward?: THREE.Object3D): THREE.Object3D | null {
  if (toward) {
    let n: THREE.Object3D | null = toward;
    while (n && n.parent && n.parent !== bone) n = n.parent;
    if (n && n.parent === bone) return n;
  }
  return bone.children.find((c) => (c as THREE.Bone).isBone) || null;
}

const EXPRESSION_PATTERNS: Array<[string, RegExp]> = [
  ['blinkLeft', /(fcl_eye_close_l|blink_?l(eft)?$|lefteye_close|eye_?close_?l$|wink_?l$)/i],
  ['blinkRight', /(fcl_eye_close_r|blink_?r(ight)?$|righteye_close|eye_?close_?r$|wink_?r$)/i],
  ['blink', /^(fcl_eye_close|blink|eye_?blink|eyes?_?close[d]?|まばたき)$/i],
  ['happy', /(fcl_all_joy|^eyes?_(happy|smile(_01)?)$|^smile$|^mouth_smile_01$|eye_blinkhappy|^joy$)/i],
  ['angry', /(fcl_all_angry|^brows?_angry$|^eyebrowangry$|^angry$)/i],
  ['sad', /(fcl_all_sorrow|^brows?_sad$|^mouth_sad_01$|^sad$|^sorrow$)/i],
  ['surprised', /(fcl_all_surprised|^eyes?_surprised(_01)?$|^eye_shocked$|^shocked$|^surprised$)/i],
  ['relaxed', /(fcl_all_fun|^eyebrowsrelaxed$|^eye_blinkcalm$|^fun$|^relaxed$)/i],
  ['aa', /(fcl_mth_a$|^mouth_open$|^open$|^aa?$|^vrc\.v_aa$)/i],
];

function buildExpressionsFromMorphs(root: THREE.Object3D): { manager: VRMExpressionManager | null; names: string[] } {
  const byPreset = new Map<string, Array<{ mesh: THREE.Mesh; index: number }>>();
  const names = new Set<string>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.morphTargetDictionary) return;
    for (const [name, index] of Object.entries(mesh.morphTargetDictionary)) {
      names.add(name);
      for (const [preset, re] of EXPRESSION_PATTERNS) {
        if (re.test(name)) {
          const list = byPreset.get(preset) || [];
          list.push({ mesh, index });
          byPreset.set(preset, list);
          break;
        }
      }
    }
  });
  if (byPreset.size === 0) return { manager: null, names: Array.from(names) };
  const manager = new VRMExpressionManager();
  byPreset.forEach((binds, preset) => {
    const expr = new VRMExpression(preset);
    if (preset.startsWith('blink')) expr.isBinary = false;
    binds.forEach((b) =>
      expr.addBind(new VRMExpressionMorphTargetBind({ primitives: [b.mesh], index: b.index, weight: 1 }))
    );
    manager.registerExpression(expr);
  });
  return { manager, names: Array.from(names) };
}

const SPRING_RE = /(hair|kami|skirt|ribbon|tail|bust|breast|ahoge|braid|twin|ponytail|bang|sode|sleeve_?end|cape|coat_?tail|ear_?ring|tie)/i;
const NOT_SPRING_RE = /(root|_end$|end$|tip$|nub$|ctrl|ik|target|pole|mch|org-)/i;

function buildAutoSprings(root: THREE.Object3D, humanBoneSet: Set<THREE.Object3D>): VRMSpringBoneManager | null {
  const manager = new VRMSpringBoneManager();
  let count = 0;
  const visit = (bone: THREE.Object3D, inChain: boolean) => {
    const isBone = (bone as THREE.Bone).isBone;
    const name = bone.name || '';
    const springy = isBone && !humanBoneSet.has(bone) && (inChain || (SPRING_RE.test(name) && !NOT_SPRING_RE.test(name)));
    if (springy && count < 96) {
      const child = bone.children.find((c) => (c as THREE.Bone).isBone) || null;
      const isBust = /bust|breast/i.test(name);
      manager.addJoint(
        new VRMSpringBoneJoint(bone, child, {
          hitRadius: 0.02,
          stiffness: isBust ? 1.6 : 0.85,
          gravityPower: isBust ? 0 : 0.12,
          gravityDir: new THREE.Vector3(0, -1, 0),
          dragForce: isBust ? 0.6 : 0.42,
        })
      );
      count++;
    }
    bone.children.forEach((c) => visit(c, springy));
  };
  visit(root, false);
  if (count === 0) return null;
  manager.setInitState();
  return manager;
}

function measureSkinnedBox(root: THREE.Object3D): THREE.Box3 {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const tmp = new THREE.Box3();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.visible) return;
    if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
      const sk = mesh as THREE.SkinnedMesh;
      sk.skeleton?.update();
      sk.computeBoundingBox();
      if (sk.boundingBox) {
        tmp.copy(sk.boundingBox).applyMatrix4(sk.matrixWorld);
        box.union(tmp);
      }
    } else {
      tmp.setFromObject(mesh);
      box.union(tmp);
    }
  });
  return box;
}

const avatarBufferCache = new Map<string, Promise<ArrayBuffer>>();

export async function loadMateAvatar(url: string): Promise<MateAvatar> {
  const isBlob = url.startsWith('blob:');
  let bufPromise = isBlob ? undefined : avatarBufferCache.get(url);
  if (isBlob) {
    bufPromise = fetch(url).then((r) => r.arrayBuffer());
  } else if (!bufPromise) {
    bufPromise = fetchBufferCached(url).catch((e) => {
      avatarBufferCache.delete(url);
      throw e;
    });
    avatarBufferCache.set(url, bufPromise);
  }
  const buffer = (await bufPromise).slice(0);
  const gltf = await parseGltf(buffer);
  const vrm = (gltf.userData.vrm as VRM | undefined) || null;

  const root = new THREE.Group();
  root.name = 'MateAvatarRoot';

  let scene: THREE.Object3D;
  let humanoid: VRMHumanoid;
  let metaVersion: '0' | '1' = '1';
  let expressions: VRMExpressionManager | null = null;
  let springs: VRMSpringBoneManager | null = null;
  let morphNames: string[] = [];
  let boneCount = 0;
  let meshCount = 0;

  if (vrm && vrm.humanoid) {
    // ---------- Native VRM ----------
    scene = vrm.scene;
    metaVersion = vrm.meta?.metaVersion === '0' ? '0' : '1';
    if (metaVersion === '0') VRMUtils.rotateVRM0(vrm);
    try {
      VRMUtils.removeUnnecessaryVertices(scene);
      VRMUtils.combineSkeletons(scene);
    } catch {
      // optional optimisations only
    }
    humanoid = vrm.humanoid;
    expressions = vrm.expressionManager || null;
    if (expressions) morphNames = expressions.expressions.map((e) => e.expressionName);
  } else {
    // ---------- Plain humanoid GLB -> auto humanoid ----------
    const modelScene = gltf.scene;
    const parser = gltf.parser;
    const rawNameOf = new Map<THREE.Object3D, string>();
    parser.associations.forEach((assoc, obj) => {
      const nodeIndex = (assoc as { nodes?: number }).nodes;
      if (nodeIndex !== undefined && obj instanceof THREE.Object3D) {
        const raw = parser.json.nodes?.[nodeIndex]?.name;
        if (typeof raw === 'string') rawNameOf.set(obj, raw);
      }
    });
    const boneSet = new Set<THREE.Object3D>();
    modelScene.traverse((o) => {
      const sk = o as THREE.SkinnedMesh;
      if (sk.isSkinnedMesh && sk.skeleton) sk.skeleton.bones.forEach((b) => boneSet.add(b));
    });
    const depthOf = (o: THREE.Object3D) => {
      let d = 0;
      let p = o.parent;
      while (p && boneSet.has(p)) {
        d++;
        p = p.parent;
      }
      return d;
    };
    const inputs = Array.from(boneSet).map((b) => ({ rawName: rawNameOf.get(b) || b.name, depth: depthOf(b), obj: b }));
    const rig = detectHumanoidRig(inputs.map(({ rawName, depth }) => ({ rawName, depth })));
    if (!rig) throw new Error('no_humanoid_rig');
    const byRaw = new Map(inputs.map((i) => [i.rawName, i.obj]));
    const slotNode = new Map<RigSlot, THREE.Object3D>();
    (Object.keys(rig.slots) as RigSlot[]).forEach((slot) => {
      const raw = rig.slots[slot];
      const obj = raw ? byRaw.get(raw) : undefined;
      if (obj) slotNode.set(slot, obj);
    });
    const node = (slot: RigSlot) => slotNode.get(slot) || null;
    const isAncestor = (a: THREE.Object3D, b: THREE.Object3D) => {
      let p = b.parent;
      while (p) {
        if (p === a) return true;
        p = p.parent;
      }
      return false;
    };

    const sideOf = (n: string) => (/(^|[^a-z])(l|left)([^a-z]|$)|left/.test(n) ? 'L' : /(^|[^a-z])(r|right)([^a-z]|$)|right/.test(n) ? 'R' : 'C');
    const baseOf = (n: string) =>
      n
        .toLowerCase()
        .replace(/[._-](l|r|x)$|left|right|^c_|_?(stretch|twist|ref|bend|def|deform)|[0-9]+/g, '')
        .replace(/[^a-z]/g, '');
    const rawOf = (o: THREE.Object3D) => (rawNameOf.get(o) || o.name).toLowerCase();
    // Split-limb rigs (Auto-Rig Pro flat export): the *_twist bone sits on the real hip /
    // shoulder joint while *_stretch starts mid-limb. Use the joint-side bone as the pivot.
    (['thighL', 'thighR', 'upperArmL', 'upperArmR'] as RigSlot[]).forEach((slot) => {
      const cur = node(slot);
      const pivotRef = slot.startsWith('thigh') ? node('hip') : node(slot === 'upperArmL' ? 'shoulderL' : 'shoulderR') || node('chest');
      if (!cur || !pivotRef) return;
      const curName = rawOf(cur);
      const p = pivotRef.getWorldPosition(new THREE.Vector3());
      const dCur = cur.getWorldPosition(new THREE.Vector3()).distanceTo(p);
      let best: THREE.Object3D | null = null;
      let bestD = dCur * 0.8;
      boneSet.forEach((b) => {
        const n = rawOf(b);
        if (b === cur || !/twist/.test(n) || isAncestor(cur, b)) return;
        if (baseOf(n) !== baseOf(curName) || sideOf(n) !== sideOf(curName)) return;
        const d = b.getWorldPosition(new THREE.Vector3()).distanceTo(p);
        if (d < bestD) {
          bestD = d;
          best = b;
        }
      });
      if (best) slotNode.set(slot, best);
    });

    // Hips fix (Auto-Rig Pro & co): the real hips is the bone that parents BOTH the spine and
    // the thighs. If the detected "hip" is only the first spine bone, move up to that bone and
    // shift the spine chain down by one.
    {
      const hip = node('hip');
      const tl = node('thighL');
      const tr = node('thighR');
      if (hip && tl && tr && !isAncestor(hip, tl)) {
        let lca: THREE.Object3D | null = hip.parent;
        while (lca && !(isAncestor(lca, tl) && isAncestor(lca, tr))) lca = lca.parent;
        // Only a real pelvis counts (close to the thigh roots) — not a floor-level control bone.
        const sl = node('shinL');
        const mid = tl.getWorldPosition(new THREE.Vector3()).add(tr.getWorldPosition(new THREE.Vector3())).multiplyScalar(0.5);
        const thighLen = sl ? tl.getWorldPosition(new THREE.Vector3()).distanceTo(sl.getWorldPosition(new THREE.Vector3())) : 0;
        const nearPelvis = lca ? lca.getWorldPosition(new THREE.Vector3()).distanceTo(mid) < Math.max(1e-6, thighLen * 0.6) : false;
        if (lca && boneSet.has(lca) && nearPelvis) {
          const chain = [hip, node('spineLow'), node('spineMid'), node('chest')].filter(
            (x): x is THREE.Object3D => Boolean(x)
          );
          slotNode.set('hip', lca);
          slotNode.delete('spineLow');
          slotNode.delete('spineMid');
          slotNode.delete('chest');
          (['spineLow', 'spineMid', 'chest'] as RigSlot[]).forEach((slot, i) => {
            if (chain[i]) slotNode.set(slot, chain[i]);
          });
        }
      }
    }

    // Flat-rig repair (e.g. Auto-Rig Pro "flat" exports, where deform bones all hang off one
    // control bone and are moved by constraints): re-parent bones into a real humanoid
    // hierarchy. attach() keeps world transforms, so the skin bind pose is untouched.
    {
      const H = (slot: RigSlot) => node(slot);
      const parentOf: Array<[RigSlot, RigSlot[]]> = [
        ['spineLow', ['hip']],
        ['spineMid', ['spineLow', 'hip']],
        ['chest', ['spineMid', 'spineLow', 'hip']],
        ['neck', ['chest', 'spineMid', 'spineLow', 'hip']],
        ['head', ['neck', 'chest', 'spineMid', 'spineLow', 'hip']],
        ['shoulderL', ['chest', 'spineMid', 'spineLow']],
        ['shoulderR', ['chest', 'spineMid', 'spineLow']],
        ['upperArmL', ['shoulderL', 'chest', 'spineMid', 'spineLow']],
        ['upperArmR', ['shoulderR', 'chest', 'spineMid', 'spineLow']],
        ['forearmL', ['upperArmL']],
        ['forearmR', ['upperArmR']],
        ['handL', ['forearmL']],
        ['handR', ['forearmR']],
        ['thighL', ['hip']],
        ['thighR', ['hip']],
        ['shinL', ['thighL']],
        ['shinR', ['thighR']],
        ['footL', ['shinL']],
        ['footR', ['shinR']],
      ];
      let flat = false;
      for (const [slot, parents] of parentOf) {
        const b = H(slot);
        const par = parents.map(H).find((x): x is THREE.Object3D => Boolean(x));
        if (b && par && !isAncestor(par, b) && !isAncestor(b, par)) {
          par.attach(b);
          flat = true;
        }
      }
      if (flat) {
        modelScene.updateMatrixWorld(true);
        const humans = Array.from(slotNode.values());
        const hipNode = H('hip');
        const underHuman = (b: THREE.Object3D) => {
          let p: THREE.Object3D | null = b;
          while (p) {
            if (humans.includes(p)) return true;
            p = p.parent;
          }
          return false;
        };
        const segDist = (pt: THREE.Vector3, h: THREE.Object3D) => {
          const a = h.getWorldPosition(new THREE.Vector3());
          const kid = h.children.find((c) => humans.includes(c));
          if (!kid) return pt.distanceTo(a);
          const b = kid.getWorldPosition(new THREE.Vector3());
          const ab = b.clone().sub(a);
          const t = THREE.MathUtils.clamp(pt.clone().sub(a).dot(ab) / Math.max(1e-9, ab.lengthSq()), 0, 1);
          return pt.distanceTo(a.add(ab.multiplyScalar(t)));
        };
        // Decide eligibility BEFORE moving anything, then: pass 1 = same body part by name
        // (arm_twist.l -> arm_stretch.l, thigh_twist.r -> thigh_stretch.r), pass 2 = nearest segment.
        const eligible = Array.from(boneSet).filter(
          (b) => !humans.includes(b) && !underHuman(b) && !(hipNode && isAncestor(b, hipNode))
        );
        const rest: THREE.Object3D[] = [];
        for (const b of eligible) {
          const bn = rawOf(b);
          const named = humans.find(
            (h) => !isAncestor(b, h) && baseOf(bn).length > 2 && baseOf(rawOf(h)) === baseOf(bn) && sideOf(rawOf(h)) === sideOf(bn)
          );
          if (named) named.attach(b);
          else rest.push(b);
        }
        for (const b of rest) {
          if (underHuman(b)) continue;
          const pt = b.getWorldPosition(new THREE.Vector3());
          let best: THREE.Object3D | null = null;
          let bestD = Infinity;
          for (const h of humans) {
            if (isAncestor(b, h)) continue;
            const d = segDist(pt, h);
            if (d < bestD) {
              bestD = d;
              best = h;
            }
          }
          if (best) best.attach(b);
        }
      }
    }

    // Stop any embedded animation from fighting us; reset to bind pose.
    modelScene.updateMatrixWorld(true);

    // Facing: the character's left arm must be on +X (model faces +Z).
    const holder = new THREE.Group();
    holder.add(modelScene);
    const la = node('upperArmL');
    const ra = node('upperArmR');
    if (la && ra) {
      const lx = la.getWorldPosition(new THREE.Vector3()).x;
      const rx = ra.getWorldPosition(new THREE.Vector3()).x;
      if (lx < rx) modelScene.rotation.y += Math.PI;
      holder.updateMatrixWorld(true);
    }

    // Straighten rest pose -> T-pose so the shared clips land correctly.
    const LEFT = new THREE.Vector3(1, 0, 0);
    const RIGHT = new THREE.Vector3(-1, 0, 0);
    const DOWN = new THREE.Vector3(0, -1, 0);
    const aimChain = (a: RigSlot, b: RigSlot | null, c: RigSlot | null, dir: THREE.Vector3) => {
      const A = node(a);
      if (!A) return;
      const B = b ? node(b) : null;
      const childA = chainChild(A, B || undefined);
      if (childA) aimBone(A, childA, dir);
      if (B) {
        const C = c ? node(c) : null;
        const childB = chainChild(B, C || undefined);
        if (childB) aimBone(B, childB, dir);
      }
    };
    aimChain('upperArmL', 'forearmL', 'handL', LEFT);
    aimChain('upperArmR', 'forearmR', 'handR', RIGHT);
    aimChain('thighL', 'shinL', 'footL', DOWN);
    aimChain('thighR', 'shinR', 'footR', DOWN);

    // Spine chain -> VRM spine/chest/upperChest
    const spineSlots = (['spineLow', 'spineMid', 'chest'] as RigSlot[]).filter((s) => node(s));
    const spineNames: VRMHumanBoneName[] =
      spineSlots.length >= 3 ? ['spine', 'chest', 'upperChest'] : spineSlots.length === 2 ? ['spine', 'chest'] : ['spine'];
    const humanBones: Partial<VRMHumanBones> = {};
    (Object.keys(SLOT_TO_VRM) as RigSlot[]).forEach((slot) => {
      const n = node(slot);
      const name = SLOT_TO_VRM[slot];
      if (n && name) humanBones[name] = { node: n };
    });
    spineSlots.forEach((slot, i) => {
      const n = node(slot);
      if (n && spineNames[i]) humanBones[spineNames[i]] = { node: n };
    });
    if (!humanBones.spine) {
      // VRM requires a spine; fall back to the first bone between hips and head.
      const head = node('head');
      let n = head?.parent || null;
      while (n && n.parent && n.parent !== node('hip')) n = n.parent;
      if (n && n !== node('hip')) humanBones.spine = { node: n };
    }
    holder.updateMatrixWorld(true);
    humanoid = new VRMHumanoid(humanBones as VRMHumanBones, { autoUpdateHumanBones: true });
    holder.add(humanoid.normalizedHumanBonesRoot);
    scene = holder;

    const humanSet = new Set<THREE.Object3D>(Object.values(humanBones).map((b) => b!.node));
    springs = buildAutoSprings(holder, humanSet);
    const ex = buildExpressionsFromMorphs(holder);
    expressions = ex.manager;
    morphNames = ex.names;
  }

  scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) {
      meshCount++;
      mesh.frustumCulled = false;
    }
    if ((o as THREE.Bone).isBone) boneCount++;
  });

  root.add(scene);

  // Fit: same height for every model, feet on the floor.
  scene.updateMatrixWorld(true);
  const box = measureSkinnedBox(scene);
  const height = Math.max(0.05, box.max.y - box.min.y);
  const fitScale = MATE_TARGET_HEIGHT / height;
  root.scale.setScalar(fitScale);
  root.position.y = -box.min.y * fitScale;
  root.updateMatrixWorld(true);
  if (vrm?.springBoneManager) vrm.springBoneManager.setInitState();
  springs?.setInitState();

  const restHipsY = humanoid.normalizedRestPose.hips?.position?.[1] || 1;

  const update = (dt: number) => {
    if (vrm) {
      vrm.update(dt);
    } else {
      humanoid.update();
      expressions?.update();
      springs?.update(dt);
    }
  };
  const resetPhysics = () => {
    if (vrm?.springBoneManager) vrm.springBoneManager.reset();
    springs?.reset();
  };
  const dispose = () => {
    try {
      VRMUtils.deepDispose(root);
    } catch {
      // ignore
    }
  };

  return {
    root,
    scene,
    humanoid,
    metaVersion,
    isVrm: Boolean(vrm),
    vrm,
    expressions,
    restHipsY,
    fitScale,
    hasSpring: Boolean(vrm?.springBoneManager?.joints?.size || springs),
    update,
    resetPhysics,
    dispose,
    report: { boneCount, meshCount, morphs: morphNames, kind: vrm ? 'vrm' : 'glb' },
  };
}
````

### A. `src/lib/mate/optimizeModel.ts`

Runs in the ADMIN browser before upload: shrinks textures to ≤1024 px WebP, compacts morph targets, and test-loads the model to confirm the shared animations will work.

````ts
/**
 * Admin-side helpers for buddy model uploads (runs in the admin's browser, no server work):
 *
 *  - optimizeModelFile(): shrinks the textures inside a .vrm / .glb (max 1024 px, JPEG for
 *    opaque images, PNG when the image has transparency) and repacks the file. VRoid Studio
 *    exports (15–30 MB) usually drop to ~3–6 MB. VRM extensions are preserved untouched.
 *  - checkMateModel(): loads the file exactly like users will (mate engine) and reports
 *    whether it is a VRM or an auto-mapped humanoid GLB — or why it can't be used.
 */
import { loadMateAvatar } from './mateAvatar.ts';

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
  normalized?: boolean;
  min?: number[];
  max?: number[];
  sparse?: { count: number; indices: { bufferView: number; byteOffset?: number; componentType: number }; values: { bufferView: number; byteOffset?: number } };
}
interface GltfJson {
  accessors?: GltfAccessor[];
  meshes?: Array<{ primitives: Array<{ targets?: Array<Record<string, number>> }> }>;
  extensionsRequired?: string[];
  buffers?: Array<{ byteLength: number; uri?: string }>;
  bufferViews?: Array<{ buffer: number; byteOffset?: number; byteLength: number; byteStride?: number; target?: number }>;
  images?: Array<{ bufferView?: number; mimeType?: string; uri?: string; name?: string }>;
  extensionsUsed?: string[];
  [k: string]: unknown;
}

export interface OptimizeResult {
  file: File;
  before: number;
  after: number;
  changed: boolean;
  note: string;
}

const pad4 = (n: number) => (n + 3) & ~3;

function parseGlb(buf: ArrayBuffer): { json: GltfJson; bin: Uint8Array | null } {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('Not a binary glTF / VRM file.');
  let off = 12;
  let json: GltfJson | null = null;
  let bin: Uint8Array | null = null;
  while (off + 8 <= buf.byteLength) {
    const len = dv.getUint32(off, true);
    const type = dv.getUint32(off + 4, true);
    const data = new Uint8Array(buf, off + 8, len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(data)) as GltfJson;
    else if (type === 0x004e4942) bin = data;
    off += 8 + pad4(len);
  }
  if (!json) throw new Error('Broken file (no JSON chunk).');
  return { json, bin };
}

function buildGlb(json: GltfJson, bin: Uint8Array): ArrayBuffer {
  let jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonLen = pad4(jsonBytes.length);
  const binLen = pad4(bin.length);
  const total = 12 + 8 + jsonLen + 8 + binLen;
  const out = new ArrayBuffer(total);
  const dv = new DataView(out);
  const u8 = new Uint8Array(out);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  u8.set(jsonBytes, 20);
  for (let i = 20 + jsonBytes.length; i < 20 + jsonLen; i++) u8[i] = 0x20;
  jsonBytes = new Uint8Array(0);
  const binOff = 20 + jsonLen;
  dv.setUint32(binOff, binLen, true);
  dv.setUint32(binOff + 4, 0x004e4942, true);
  u8.set(bin, binOff + 8);
  return out;
}

async function shrinkImage(bytes: Uint8Array, mime: string, maxSize: number, useWebp: boolean): Promise<{ bytes: Uint8Array; mime: string } | null> {
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime || 'image/png' });
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(blob);
  } catch {
    return null;
  }
  const scale = Math.min(1, maxSize / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  let hasAlpha = false;
  if (mime !== 'image/jpeg') {
    const px = ctx.getImageData(0, 0, w, h).data;
    for (let i = 3; i < px.length; i += 16) {
      if (px[i] < 250) {
        hasAlpha = true;
        break;
      }
    }
  }
  // WebP (with alpha) is ~3–5× smaller than PNG; used when this browser can encode it.
  let outBlob: Blob | null = null;
  let outMime = hasAlpha ? 'image/png' : 'image/jpeg';
  if (useWebp) {
    const webp = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/webp', 0.88));
    if (webp && webp.type === 'image/webp') {
      outBlob = webp;
      outMime = 'image/webp';
    }
  }
  if (!outBlob) outBlob = await new Promise<Blob | null>((res) => canvas.toBlob(res, outMime, 0.86));
  if (!outBlob) return null;
  const outBytes = new Uint8Array(await outBlob.arrayBuffer());
  if (outBytes.length >= bytes.length && scale === 1) return null; // not worth it
  return { bytes: outBytes, mime: outMime };
}

/** Shrinks embedded textures and repacks the GLB/VRM. Returns the original file if nothing helps. */
export async function optimizeModelFile(file: File, maxTexture = 1024): Promise<OptimizeResult> {
  const before = file.size;
  const buf = await file.arrayBuffer();
  const { json, bin } = parseGlb(buf);
  const keep = (note: string): OptimizeResult => ({ file, before, after: before, changed: false, note });
  if (!bin || !json.bufferViews || !json.images?.length) return keep('No embedded textures to optimize.');
  if ((json.buffers?.length || 0) !== 1 || json.buffers?.[0]?.uri) return keep('Multi-buffer file: uploaded as-is.');
  if (json.extensionsUsed?.some((e) => /meshopt|draco/i.test(e))) return keep('Already compressed: uploaded as-is.');

  let views: Array<Uint8Array | null> = json.bufferViews.map(
    (v) => new Uint8Array(bin.buffer, bin.byteOffset + (v.byteOffset || 0), v.byteLength)
  );
  let replaced = 0;
  let morphSaved = 0;

  // 1) Morph targets (face expressions): drop normal/tangent deltas and store position deltas
  //    sparsely (only the vertices that actually move). VRoid faces shrink by ~80–95 %.
  const accessors = json.accessors || [];
  const newViews: Uint8Array[] = [];
  const addView = (bytes: Uint8Array) => {
    newViews.push(bytes);
    return views.length + newViews.length - 1;
  };
  for (const mesh of json.meshes || []) {
    for (const prim of mesh.primitives) {
      if (!prim.targets) continue;
      for (const t of prim.targets) {
        delete t.NORMAL;
        delete t.TANGENT;
        const ai = t.POSITION;
        const acc = ai !== undefined ? accessors[ai] : undefined;
        if (!acc || acc.sparse || acc.bufferView === undefined || acc.componentType !== 5126 || acc.type !== 'VEC3') continue;
        const bvDef = json.bufferViews![acc.bufferView];
        if (bvDef.byteStride && bvDef.byteStride !== 12) continue;
        const src = views[acc.bufferView];
        if (!src) continue;
        const start = src.byteOffset + (acc.byteOffset || 0);
        const f = new Float32Array(src.buffer.slice(start, start + acc.count * 12));
        const idx: number[] = [];
        for (let i = 0; i < acc.count; i++) {
          if (Math.abs(f[i * 3]) > 1e-6 || Math.abs(f[i * 3 + 1]) > 1e-6 || Math.abs(f[i * 3 + 2]) > 1e-6) idx.push(i);
        }
        if (idx.length > acc.count * 0.7) continue;
        const ind = new Uint32Array(Math.max(1, idx.length));
        const val = new Float32Array(Math.max(1, idx.length) * 3);
        idx.forEach((v, k) => {
          ind[k] = v;
          val[k * 3] = f[v * 3];
          val[k * 3 + 1] = f[v * 3 + 1];
          val[k * 3 + 2] = f[v * 3 + 2];
        });
        if (idx.length === 0) {
          ind[0] = 0; // one explicit zero keeps the accessor valid
        }
        morphSaved += acc.count * 12 - (ind.byteLength + val.byteLength);
        delete acc.bufferView;
        delete acc.byteOffset;
        acc.sparse = {
          count: Math.max(1, idx.length),
          indices: { bufferView: addView(new Uint8Array(ind.buffer)), componentType: 5125 },
          values: { bufferView: addView(new Uint8Array(val.buffer)) },
        };
      }
    }
  }
  if (newViews.length) {
    newViews.forEach((v) => json.bufferViews!.push({ buffer: 0, byteLength: v.length }));
    views = views.concat(newViews);
  }

  const webpImages = new Set<number>();
  for (let ii = 0; ii < json.images.length; ii++) {
    const img = json.images[ii];
    if (img.bufferView === undefined) continue;
    const src = views[img.bufferView];
    if (!src) continue;
    const res = await shrinkImage(src, img.mimeType || 'image/png', maxTexture, true);
    if (res) {
      views[img.bufferView] = res.bytes;
      img.mimeType = res.mime;
      if (res.mime === 'image/webp') webpImages.add(ii);
      replaced++;
    }
  }
  if (webpImages.size) {
    // Declare WebP images properly (EXT_texture_webp) so glTF loaders accept them.
    const textures = (json.textures as Array<{ source?: number; extensions?: Record<string, unknown> }> | undefined) || [];
    textures.forEach((t) => {
      if (t.source !== undefined && webpImages.has(t.source)) {
        t.extensions = { ...(t.extensions || {}), EXT_texture_webp: { source: t.source } };
        delete t.source;
      }
    });
    json.extensionsUsed = Array.from(new Set([...(json.extensionsUsed || []), 'EXT_texture_webp']));
    json.extensionsRequired = Array.from(new Set([...(json.extensionsRequired || []), 'EXT_texture_webp']));
  }
  if (!replaced && !morphSaved) return keep('Nothing to optimize — textures and expressions are already small.');

  // 2) Drop buffer views nothing references any more and renumber the rest.
  const used = new Set<number>();
  accessors.forEach((a) => {
    if (a.bufferView !== undefined) used.add(a.bufferView);
    if (a.sparse) {
      used.add(a.sparse.indices.bufferView);
      used.add(a.sparse.values.bufferView);
    }
  });
  (json.images || []).forEach((im) => im.bufferView !== undefined && used.add(im.bufferView));
  const remap = new Map<number, number>();
  const keptViews: Uint8Array[] = [];
  const keptDefs: NonNullable<GltfJson['bufferViews']> = [];
  views.forEach((v, i) => {
    if (!v || !used.has(i)) return;
    remap.set(i, keptViews.length);
    keptViews.push(v);
    keptDefs.push(json.bufferViews![i]);
  });
  accessors.forEach((a) => {
    if (a.bufferView !== undefined) a.bufferView = remap.get(a.bufferView);
    if (a.sparse) {
      a.sparse.indices.bufferView = remap.get(a.sparse.indices.bufferView)!;
      a.sparse.values.bufferView = remap.get(a.sparse.values.bufferView)!;
    }
  });
  (json.images || []).forEach((im) => {
    if (im.bufferView !== undefined) im.bufferView = remap.get(im.bufferView);
  });
  json.bufferViews = keptDefs;

  let size = 0;
  keptViews.forEach((v) => (size = pad4(size) + v.length));
  const out = new Uint8Array(pad4(size));
  let off = 0;
  keptViews.forEach((v, i) => {
    off = pad4(off);
    out.set(v, off);
    json.bufferViews![i].byteOffset = off;
    json.bufferViews![i].byteLength = v.length;
    off += v.length;
  });
  json.buffers![0].byteLength = out.length;
  const glb = buildGlb(json, out);
  const after = glb.byteLength;
  if (after >= before) return keep('Optimization did not reduce the size.');
  const ext = /\.vrm$/i.test(file.name) ? '.vrm' : '.glb';
  const name = file.name.replace(/\.(vrm|glb)$/i, '') + '-opt' + ext;
  return {
    file: new File([glb], name, { type: 'model/gltf-binary' }),
    before,
    after,
    changed: true,
    note: [replaced ? `${replaced} texture(s) resized to ≤ ${maxTexture}px` : '', morphSaved ? 'face expressions packed' : '']
      .filter(Boolean)
      .join(', ') + '.',
  };
}

export interface MateCheckResult {
  ok: boolean;
  kind?: 'vrm' | 'glb';
  message: string;
}

/** Loads the model with the mate engine (no rendering) to make sure the shared animations fit it. */
export async function checkMateModel(file: File): Promise<MateCheckResult> {
  const url = URL.createObjectURL(file);
  try {
    const av = await loadMateAvatar(url);
    const kind = av.report.kind;
    const extras = [av.expressions ? 'face expressions' : null, av.hasSpring ? 'hair/cloth physics' : null]
      .filter(Boolean)
      .join(' + ');
    av.dispose();
    return {
      ok: true,
      kind,
      message:
        (kind === 'vrm' ? 'VRM model ✓' : 'Humanoid GLB ✓ (auto-mapped)') +
        ' — all shared animations will work' +
        (extras ? ` (${extras}).` : '.'),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      message:
        msg === 'no_humanoid_rig'
          ? 'No humanoid skeleton found. Use a .vrm (VRoid Studio / VRoid Hub) or a rigged humanoid .glb.'
          : `Could not read this model: ${msg}`,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}
````

### A. `src/components/MateBuddy3D.tsx`

The desktop-mate renderer (port of the Mate-Engine idea): idle pool, walk/run, sit on the message box, wave, dance, pet, drag, sleep, yawn, look-at, blink, emotions — for ANY model.

````tsx
/**
 * MateBuddy3D — the "desktop mate" engine for the P2P buddy, rewritten for the web.
 *
 * Inspired by desktop-mate apps (Mate-Engine / Desktop Mate): ONE animation library + ONE
 * behaviour brain drive ANY avatar. Admins just upload a .vrm (or a humanoid .glb) and it
 * walks, runs, sits on the chat box, waves, dances, sleeps, reacts to petting, hangs when
 * dragged, follows your cursor / finger with its head + eyes, blinks, shows emotions and has
 * hair / skirt physics — no per-model animation or code work.
 *
 * Drop-in replacement for ChitandaGlbMate: same props + BuddyMateHandle.applyPose() API.
 */
import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import * as THREE from 'three';
import { isPerfLite, shouldYieldToScroll } from '../lib/perf.ts';
import { loadMateAvatar, MATE_TARGET_HEIGHT, type MateAvatar } from '../lib/mate/mateAvatar.ts';
import { bindMateClip, loadMateClips, type MateClipData } from '../lib/mate/mateClips.ts';
import { DEFAULT_BUDDY_POSE, type BadgeMode, type BuddyMateHandle, type BuddyPose } from '../types/buddy.ts';
import type { GlbModelReport } from './ChitandaGlbMate.tsx';

export interface MateBuddy3DProps {
  modelUrl?: string;
  paused?: boolean;
  onReady?: (report: GlbModelReport) => void;
  onFallbackRequired?: (reason: string) => void;
  className?: string;
}

/** Where the seat (hips) sits inside the sprite while sitting on the chat box (0 = top, 1 = bottom). */
export const MATE_SEAT_RATIO = 0.66;

const CAM_FOV = 27;
const CAM_DIST = 4.15;
const CAM_Y = 0.82;
const VIS_H = 2 * CAM_DIST * Math.tan(THREE.MathUtils.degToRad(CAM_FOV / 2));

function detectSoftwareWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 60);
    g.addColorStop(0, 'rgba(10, 16, 26, 0.85)');
    g.addColorStop(0.55, 'rgba(10, 16, 26, 0.35)');
    g.addColorStop(1, 'rgba(10, 16, 26, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface ClipChoice {
  id: string;
  loop: boolean;
  speed: number;
  fade: number;
  /** start offset in seconds */
  from?: number;
}

const IDLE_POOL: Array<[string, number]> = [
  ['idle', 5],
  ['idleShift', 3],
  ['idleHappy', 2],
  ['armsCrossed', 1],
  ['thinking', 1],
];
const EXCITED_POOL = ['danceHipHop', 'clap', 'waveBoth', 'happy', 'danceDisco'];

function weightedPick(pool: Array<[string, number]>, avoid?: string): string {
  const list = pool.filter(([id]) => id !== avoid);
  const total = list.reduce((s, [, w]) => s + w, 0);
  let r = Math.random() * total;
  for (const [id, w] of list) {
    r -= w;
    if (r <= 0) return id;
  }
  return list[0][0];
}

function emotionClip(expr: string): string {
  switch (expr) {
    case 'love':
    case 'flirt':
    case 'blush':
    case 'pet':
      return 'bashful';
    case 'happy':
      return 'laugh';
    case 'excited':
      return 'clap';
    case 'sad':
    case 'cry':
      return 'facepalm';
    case 'angry':
      return 'shakeNo';
    case 'pout':
      return 'armsCrossed';
    case 'curious':
      return 'thinking';
    case 'yawn':
    case 'sleeping':
      return 'stretch';
    default:
      return 'happy';
  }
}

type ExprTargets = Record<'happy' | 'angry' | 'sad' | 'surprised' | 'relaxed' | 'aa', number>;
function faceFor(expr: string): ExprTargets {
  const f: ExprTargets = { happy: 0, angry: 0, sad: 0, surprised: 0, relaxed: 0, aa: 0 };
  switch (expr) {
    case 'happy':
    case 'excited':
      f.happy = 0.85;
      break;
    case 'love':
    case 'pet':
    case 'flirt':
      f.happy = 0.6;
      f.relaxed = 0.3;
      break;
    case 'blush':
    case 'secret':
      f.relaxed = 0.55;
      f.happy = 0.25;
      break;
    case 'curious':
      f.surprised = 0.35;
      break;
    case 'sad':
      f.sad = 0.7;
      break;
    case 'cry':
      f.sad = 1;
      break;
    case 'angry':
      f.angry = 0.85;
      break;
    case 'pout':
      f.angry = 0.45;
      break;
    case 'flustered':
      f.surprised = 0.5;
      f.relaxed = 0.2;
      break;
    case 'yawn':
      f.aa = 0.85;
      break;
    default:
      break;
  }
  return f;
}

export const MateBuddy3D = forwardRef<BuddyMateHandle, MateBuddy3DProps>(function MateBuddy3D(
  { modelUrl = '/buddy/neziko.glb', paused = false, onReady, onFallbackRequired, className = '' },
  ref
) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const badgeSparksRef = useRef<HTMLDivElement | null>(null);
  const badgeQuestionRef = useRef<HTMLDivElement | null>(null);
  const badgeMusicRef = useRef<HTMLDivElement | null>(null);
  const badgeStarRef = useRef<HTMLDivElement | null>(null);
  const badgeAlertRef = useRef<HTMLDivElement | null>(null);
  const badgeHeartRef = useRef<HTMLDivElement | null>(null);
  const badgeZzzRef = useRef<HTMLDivElement | null>(null);
  const badgeAngryRef = useRef<HTMLDivElement | null>(null);
  const badgeTearRef = useRef<HTMLDivElement | null>(null);
  const badgeBlushRef = useRef<HTMLDivElement | null>(null);

  const poseRef = useRef<BuddyPose>({ ...DEFAULT_BUDDY_POSE });
  const behaviorRef = useRef<string>('idle');
  const badgeRef = useRef<BadgeMode>('none');
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onFallbackRef = useRef(onFallbackRequired);
  onFallbackRef.current = onFallbackRequired;
  const lastBadgeRef = useRef<BadgeMode>('none');

  const syncBadges = (badgeMode: BadgeMode) => {
    if (lastBadgeRef.current === badgeMode) return;
    lastBadgeRef.current = badgeMode;
    const map: Record<Exclude<BadgeMode, 'none'>, React.RefObject<HTMLDivElement | null>> = {
      sparks: badgeSparksRef,
      question: badgeQuestionRef,
      music: badgeMusicRef,
      star: badgeStarRef,
      alert: badgeAlertRef,
      heart: badgeHeartRef,
      zzz: badgeZzzRef,
      angry: badgeAngryRef,
      tear: badgeTearRef,
      blush: badgeBlushRef,
    };
    (Object.keys(map) as Array<Exclude<BadgeMode, 'none'>>).forEach((k) => {
      const el = map[k].current;
      if (el) el.style.opacity = badgeMode === k ? '1' : '0';
    });
  };

  useImperativeHandle(
    ref,
    () => ({
      applyPose(pose: BuddyPose, badgeMode: BadgeMode = 'none', behavior?: string) {
        poseRef.current = pose;
        if (behavior) behaviorRef.current = behavior;
        badgeRef.current = badgeMode;
        syncBadges(badgeMode);
      },
    }),
    []
  );

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let disposed = false;
    let frameId = 0;
    let renderer: THREE.WebGLRenderer | null = null;
    const isSoftwareGl = detectSoftwareWebGL();
    const liteGl = isPerfLite();

    try {
      renderer = new THREE.WebGLRenderer({
        alpha: true,
        premultipliedAlpha: false,
        antialias: !isSoftwareGl && !liteGl,
        powerPreference: 'high-performance',
      });
    } catch {
      onFallbackRef.current?.('webgl_init_failed');
      return;
    }
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    const maxDpr = window.innerWidth < 640 ? 1.25 : 1.5;
    renderer.setPixelRatio(isSoftwareGl || liteGl ? 1 : Math.min(window.devicePixelRatio || 1, maxDpr));
    renderer.domElement.style.cssText = 'width:100%;height:100%;display:block;pointer-events:none';
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const handleContextLost = (ev: Event) => {
      ev.preventDefault();
      disposed = true;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      onFallbackRef.current?.('webgl_context_lost');
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost, false);

    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0xc7d2e8, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 1.55);
    key.position.set(1.2, 2.6, 3.4);
    scene.add(key);

    const camera = new THREE.PerspectiveCamera(CAM_FOV, 120 / 156, 0.1, 30);
    camera.position.set(0, CAM_Y, CAM_DIST);
    camera.lookAt(0, CAM_Y, 0);

    const updateSize = () => {
      if (!renderer) return;
      const rect = container.getBoundingClientRect();
      const w = Math.max(64, Math.round(rect.width || 120));
      const h = Math.max(80, Math.round(rect.height || 156));
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    updateSize();
    let resizeRaf = 0;
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (resizeRaf) cancelAnimationFrame(resizeRaf);
            resizeRaf = requestAnimationFrame(() => {
              resizeRaf = 0;
              if (!disposed) updateSize();
            });
          })
        : null;
    ro?.observe(container);

    const shadowTex = createContactShadowTexture();
    const shadowGeo = new THREE.PlaneGeometry(1.05, 0.72);
    const shadowMat = new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, opacity: 0.34 });
    const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
    shadowMesh.rotation.x = -Math.PI / 2;
    shadowMesh.position.set(0, 0.006, 0);
    scene.add(shadowMesh);

    const actor = new THREE.Group();
    scene.add(actor);

    // Look target (cursor / finger) for head + eyes.
    const lookTarget = new THREE.Object3D();
    lookTarget.position.set(0, 1.35, CAM_DIST);
    scene.add(lookTarget);
    const pointer = { x: 0, y: 0, active: false, lastMove: 0 };
    const onPointerMove = (e: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      if (!rect.width) return;
      // Normalised offset of the pointer from the buddy's face, in "sprite sizes".
      const fx = rect.left + rect.width / 2;
      const fy = rect.top + rect.height * 0.28;
      pointer.x = THREE.MathUtils.clamp((e.clientX - fx) / (rect.width * 2.2), -1, 1);
      pointer.y = THREE.MathUtils.clamp((e.clientY - fy) / (rect.height * 2.2), -1, 1);
      pointer.active = true;
      pointer.lastMove = performance.now();
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerMove, { passive: true });

    let avatar: MateAvatar | null = null;
    let mixer: THREE.AnimationMixer | null = null;
    let clipData: Map<string, MateClipData> | null = null;
    const actions = new Map<string, THREE.AnimationAction>();
    let current: { choice: ClipChoice; action: THREE.AnimationAction } | null = null;

    const getAction = (id: string): THREE.AnimationAction | null => {
      if (!avatar || !mixer || !clipData) return null;
      let a = actions.get(id);
      if (a) return a;
      const data = clipData.get(id);
      if (!data) return null;
      a = mixer.clipAction(bindMateClip(data, avatar.humanoid, avatar.metaVersion));
      actions.set(id, a);
      return a;
    };

    const play = (choice: ClipChoice) => {
      const action = getAction(choice.id) || getAction('idle');
      if (!action) return;
      if (current && current.action === action) {
        current.choice = choice;
        action.timeScale = choice.speed;
        return;
      }
      action.reset();
      action.setLoop(choice.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
      action.clampWhenFinished = !choice.loop;
      action.timeScale = choice.speed;
      if (choice.from) action.time = choice.from;
      action.enabled = true;
      action.setEffectiveWeight(1);
      action.play();
      if (current) current.action.crossFadeTo(action, choice.fade, false);
      else action.fadeIn(0.01);
      current = { choice, action };
    };

    // ---- behaviour brain: map the buddy state machine onto the shared clip library ----
    let lastBehavior = '';
    let lastExpr = '';
    let idleClip = 'idle';
    let idleSwitchAt = 0;
    let excitedClip = 'danceHipHop';
    let perched = false;
    const PERCH_KEEP = new Set(['wave', 'curious', 'emotion', 'pet', 'excited', 'secret', 'yawn']);

    const choose = (behavior: string, pose: BuddyPose, badge: BadgeMode, now: number): ClipChoice => {
      switch (behavior) {
        case 'walk':
        case 'edgePeek':
          return { id: 'walk', loop: true, speed: 1, fade: 0.25 };
        case 'approachComposer':
          return { id: 'walk', loop: true, speed: 1.45, fade: 0.2 };
        case 'run':
          return { id: 'run', loop: true, speed: 1, fade: 0.2 };
        case 'climb':
        case 'jump':
        case 'hopDown':
          return { id: 'jump', loop: false, speed: behavior === 'climb' ? 1.35 : 1, fade: 0.12 };
        case 'sit':
        case 'ledgeSit':
          return { id: 'sitIdle', loop: true, speed: badge === 'music' ? 1.6 : 1, fade: 0.35 };
        case 'sleep':
          return { id: 'sitIdle', loop: true, speed: 0.3, fade: 0.6 };
        case 'yawn':
          return { id: 'stretch', loop: false, speed: 1, fade: 0.3 };
        case 'wave':
          return { id: 'wave', loop: false, speed: 1.25, fade: 0.25, from: 0.2 };
        case 'curious':
          return { id: 'thinking', loop: true, speed: 1, fade: 0.35 };
        case 'pet':
          return { id: 'bashful', loop: false, speed: 1.3, fade: 0.3, from: 0.4 };
        case 'drag':
          return { id: 'drag', loop: true, speed: 1.2, fade: 0.15 };
        case 'excited':
          return { id: excitedClip, loop: true, speed: 1, fade: 0.3 };
        case 'secret':
          return { id: 'nod', loop: false, speed: 1, fade: 0.3 };
        case 'emotion':
          return { id: emotionClip(pose.expression), loop: false, speed: 1, fade: 0.3 };
        default: {
          if (now > idleSwitchAt) {
            idleClip = weightedPick(IDLE_POOL, idleClip);
            idleSwitchAt = now + 9000 + Math.random() * 7000;
          }
          return { id: idleClip, loop: true, speed: 1, fade: 0.6 };
        }
      }
    };

    // Smoothed face values
    const face: Record<string, number> = { happy: 0, angry: 0, sad: 0, surprised: 0, relaxed: 0, aa: 0, blink: 0 };
    let headYaw = 0;
    let headPitch = 0;
    let smoothYaw = 0;
    let sitOffset = 0;
    let lastTs = performance.now();
    let lastFrameTs = 0;
    let t = 0;
    const qTmp = new THREE.Quaternion();
    const eTmp = new THREE.Euler();
    const hipsWorld = new THREE.Vector3();

    const touched = new Map<THREE.Object3D, THREE.Quaternion>();
    const addRot = (bone: THREE.Object3D | null | undefined, x: number, y: number, z: number) => {
      if (!bone) return;
      if (!touched.has(bone)) touched.set(bone, bone.quaternion.clone());
      qTmp.setFromEuler(eTmp.set(x, y, z, 'XYZ'));
      bone.quaternion.multiply(qTmp);
    };

    const frame = (dt: number) => {
      if (!avatar || !mixer) return;
      t += dt;
      const now = performance.now();
      const pose = poseRef.current;
      const rawBehavior = behaviorRef.current;
      const badge = badgeRef.current;
      // Perched on the chat box: reactions (wave, curious, emotions…) happen while staying seated.
      if (rawBehavior === 'ledgeSit') perched = true;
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
      }

      // Undo last frame's procedural layers, then let the mixer write the clip pose.
      // (The mixer skips writing values that did not change, so we must restore, not reset.)
      touched.forEach((q, n) => n.quaternion.copy(q));
      touched.clear();
      mixer.update(dt);

      const h = avatar.humanoid;
      const N = (b: Parameters<typeof h.getNormalizedBoneNode>[0]) => h.getNormalizedBoneNode(b);

      // ---- procedural layers (same for every model) ----
      const sleeping = behavior === 'sleep' || pose.sleepingPose;
      const ledge = behavior === 'ledgeSit';
      if (ledge) {
        const sw = Math.sin(t * 4.2) * 0.12;
        addRot(N('leftUpperLeg'), sw * 0.5, 0, 0);
        addRot(N('rightUpperLeg'), -sw * 0.5, 0, 0);
        addRot(N('leftLowerLeg'), -sw, 0, 0);
        addRot(N('rightLowerLeg'), sw, 0, 0);
      }
      if (seatedWave) {
        const rU = N('rightUpperArm');
        const rL = N('rightLowerArm');
        if (rU) {
          if (!touched.has(rU)) touched.set(rU, rU.quaternion.clone());
          rU.quaternion.setFromEuler(eTmp.set(0, 0.25, -1.05, 'XYZ'));
        }
        if (rL) {
          if (!touched.has(rL)) touched.set(rL, rL.quaternion.clone());
          rL.quaternion.setFromEuler(eTmp.set(0, 0.35, -0.55 + Math.sin(t * 11) * 0.38, 'XYZ'));
        }
      }
      if (sleeping) {
        const doze = Math.sin(t * 1.4) * 0.03;
        addRot(N('neck'), 0.2 + doze, 0, 0.04);
        addRot(N('head'), 0.24 + doze, 0, 0.09);
        addRot(N('spine'), 0.12, 0, 0);
      }

      // Head + eyes follow the cursor / finger (desktop-mate style), else the sim gaze.
      const followPointer = pointer.active && now - pointer.lastMove < 6000;
      const lookable = !sleeping && behavior !== 'drag' && behavior !== 'jump' && behavior !== 'hopDown' && behavior !== 'climb';
      const facing = Math.cos(smoothYaw);
      const tgtYaw = lookable ? (followPointer ? pointer.x * 0.9 : pose.pupilX * 0.35) * Math.max(0.2, facing) : 0;
      const tgtPitch = lookable ? (followPointer ? pointer.y * 0.55 : pose.pupilY * 0.2) : 0;
      const k = Math.min(1, dt * 6);
      headYaw += (THREE.MathUtils.clamp(tgtYaw, -0.75, 0.75) - headYaw) * k;
      headPitch += (THREE.MathUtils.clamp(tgtPitch, -0.35, 0.4) - headPitch) * k;
      addRot(N('neck'), headPitch * 0.4, headYaw * 0.4, 0);
      addRot(N('head'), headPitch * 0.6 + pose.headNod * 0.004, headYaw * 0.6, pose.headTilt * 0.6);
      if (avatar.vrm?.lookAt) {
        lookTarget.position.set(
          actor.position.x + (followPointer ? pointer.x * 3.2 : pose.pupilX * 1.2),
          CAM_Y + 0.55 - (followPointer ? pointer.y * 2.6 : pose.pupilY),
          CAM_DIST
        );
      }

      // ---- face ----
      const ex = avatar.expressions;
      if (ex) {
        const ft = faceFor(sleeping ? 'sleeping' : pose.expression);
        const fk = Math.min(1, dt * 8);
        (Object.keys(ft) as Array<keyof ExprTargets>).forEach((name) => {
          face[name] += (ft[name] - face[name]) * fk;
        });
        const blinkTarget = sleeping ? 1 : face.happy > 0.5 ? 0 : Math.max(pose.blinkL, pose.blinkR) > 0.55 ? 1 : 0;
        face.blink += (blinkTarget - face.blink) * Math.min(1, dt * (blinkTarget > face.blink ? 30 : 18));
        const set = (name: string, v: number) => {
          if (ex.getExpression(name)) ex.setValue(name, v);
        };
        set('happy', face.happy);
        set('angry', face.angry);
        set('sad', face.sad);
        set('surprised', face.surprised);
        set('relaxed', face.relaxed);
        set('aa', face.aa);
        if (ex.getExpression('blink')) {
          set('blink', face.blink);
        } else {
          set('blinkLeft', face.blink);
          set('blinkRight', face.blink);
        }
      }

      // ---- placement inside the sprite ----
      const targetYaw = pose.turnRatio * 1.35;
      smoothYaw += (targetYaw - smoothYaw) * Math.min(1, dt * 10);

      // While sitting, slide the actor so the seat lands exactly on MATE_SEAT_RATIO of the sprite.
      let desiredSit = 0;
      const sittingNow = behavior === 'sit' || behavior === 'ledgeSit' || behavior === 'sleep';
      const hipsNode = N('hips');
      if (sittingNow && hipsNode) {
        avatar.root.updateMatrixWorld(true);
        hipsNode.getWorldPosition(hipsWorld);
        const seatY = hipsWorld.y - actor.position.y + sitOffset - 0.05 * MATE_TARGET_HEIGHT;
        const want = CAM_Y + (0.5 - MATE_SEAT_RATIO) * VIS_H;
        desiredSit = want - seatY;
      }
      sitOffset += (desiredSit - sitOffset) * Math.min(1, dt * 7);

      actor.position.set(pose.offsetX * 0.005, -pose.offsetY * 0.0052 + sitOffset, 0);
      actor.rotation.set(pose.headNod * 0.004, smoothYaw, -(pose.dragTilt + pose.bodyLean * 0.24), 'YXZ');
      actor.scale.set(pose.squashX, pose.squashY, pose.squashX);
      shadowMat.opacity = sittingNow ? 0 : pose.shadowOpacity;
      shadowMesh.scale.set(pose.shadowScale, pose.shadowScale, 1);
      shadowMesh.position.x = actor.position.x;

      avatar.update(dt);
    };

    const tick = (ts?: number) => {
      if (disposed || !renderer) return;
      if (pausedRef.current || document.hidden) {
        lastTs = performance.now();
        frameId = window.setTimeout(() => tick(), 300);
        return;
      }
      if (shouldYieldToScroll()) {
        if (isSoftwareGl) frameId = window.setTimeout(() => tick(), 60);
        else frameId = requestAnimationFrame(tick);
        return;
      }
      if (!isSoftwareGl && typeof ts === 'number') {
        if (ts - lastFrameTs < (isPerfLite() ? 30 : 10)) {
          frameId = requestAnimationFrame(tick);
          return;
        }
        lastFrameTs = ts;
      }
      const now = typeof ts === 'number' ? ts : performance.now();
      const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
      lastTs = now;
      frame(dt);
      renderer.render(scene, camera);
      if (isSoftwareGl) frameId = window.setTimeout(() => tick(), 66);
      else frameId = requestAnimationFrame(tick);
    };

    Promise.all([loadMateAvatar(modelUrl), loadMateClips()])
      .then(([av, clips]) => {
        if (disposed || !renderer) {
          av.dispose();
          return;
        }
        avatar = av;
        clipData = clips;
        actor.add(av.root);
        renderer.toneMapping = av.isVrm ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.06;
        if (av.vrm?.lookAt) {
          av.vrm.lookAt.target = lookTarget;
          av.vrm.lookAt.autoUpdate = true;
        }
        mixer = new THREE.AnimationMixer(av.scene);
        play({ id: 'idle', loop: true, speed: 1, fade: 0.01 });
        frame(0.016);
        av.resetPhysics();
        renderer.render(scene, camera);
        tick();
        onReadyRef.current?.({
          url: modelUrl,
          meshCount: av.report.meshCount,
          boneCount: av.report.boneCount,
          totalClips: clips.size,
          animatedClips: Array.from(clips.keys()),
          staticPoseClips: [],
          usableMorphTargets: av.report.morphs,
          ignoredDummyMorphTargets: 0,
          sitClip: true,
          seatRatio: MATE_SEAT_RATIO,
          engine: av.report.kind === 'vrm' ? 'mate-vrm' : 'mate-glb',
        });
      })
      .catch((err) => {
        if (disposed) return;
        onFallbackRef.current?.(err instanceof Error ? err.message : 'mate_load_failed');
      });

    return () => {
      disposed = true;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      ro?.disconnect();
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerMove);
      mixer?.stopAllAction();
      avatar?.dispose();
      shadowGeo.dispose();
      shadowMat.dispose();
      shadowTex.dispose();
      if (renderer) {
        renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
        renderer.dispose();
        renderer.forceContextLoss();
        renderer.domElement.remove();
      }
      renderer = null;
    };
  }, [modelUrl]);

  return (
    <div className={`relative w-full h-full pointer-events-none select-none overflow-visible ${className}`}>
      <div ref={mountRef} className="w-full h-full pointer-events-none" />
      {/* Anime expression & emotional overlays */}
      <div
        ref={badgeSparksRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[6%] right-[6%] w-[24%] h-[20%]"
      >
        <svg viewBox="0 0 60 55" className="w-full h-full overflow-visible">
          <g stroke="#241c1f" strokeWidth="2.2" fill="#ffe766" strokeLinejoin="round">
            <polygon points="10,20 26,4 31,9 14,24" />
            <polygon points="21,29 44,18 47,25 23,34" />
            <polygon points="24,41 48,40 48,47 23,46" />
          </g>
        </svg>
      </div>

      <div
        ref={badgeQuestionRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[5%] right-[10%] w-[16%] h-[18%]"
      >
        <svg viewBox="0 0 40 50" className="w-full h-full overflow-visible">
          <text
            x="20"
            y="38"
            textAnchor="middle"
            fontSize="36"
            fontWeight="900"
            fill="#6a60d6"
            stroke="#ffffff"
            strokeWidth="4"
            paintOrder="stroke"
          >
            ?
          </text>
        </svg>
      </div>

      <div
        ref={badgeMusicRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[7%] right-[10%] w-[16%] h-[18%]"
      >
        <svg viewBox="0 0 40 50" className="w-full h-full overflow-visible">
          <text
            x="20"
            y="36"
            textAnchor="middle"
            fontSize="32"
            fontWeight="900"
            fill="#b04be6"
            stroke="#ffffff"
            strokeWidth="4"
            paintOrder="stroke"
          >
            ♪
          </text>
        </svg>
      </div>

      <div
        ref={badgeStarRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[5%] right-[8%] w-[18%] h-[18%]"
      >
        <svg viewBox="0 0 44 44" className="w-full h-full overflow-visible">
          <polygon
            points="22,4 27,16 40,17 30,25 33,38 22,31 11,38 14,25 4,17 17,16"
            fill="#ffe055"
            stroke="#4a3110"
            strokeWidth="2.5"
            strokeLinejoin="round"
          />
        </svg>
      </div>

      <div
        ref={badgeAlertRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[4%] right-[8%] w-[18%] h-[18%]"
      >
        <svg viewBox="0 0 44 44" className="w-full h-full overflow-visible">
          <text
            x="22"
            y="34"
            textAnchor="middle"
            fontSize="30"
            fontWeight="900"
            fill="#e63b4b"
            stroke="#ffffff"
            strokeWidth="4"
            paintOrder="stroke"
          >
            !?
          </text>
        </svg>
      </div>

      <div
        ref={badgeHeartRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[6%] left-[8%] w-[24%] h-[22%]"
      >
        <svg viewBox="0 0 54 54" className="w-full h-full overflow-visible">
          <path
            d="M27 42 C13 32 7 23 7 15.5 C7 9.2 12 5 17.8 5 C22 5 25.2 7.6 27 10.8 C28.8 7.6 32 5 36.2 5 C42 5 47 9.2 47 15.5 C47 23 41 32 27 42 Z"
            fill="#ff5c93"
            stroke="#6b1f3b"
            strokeWidth="2.4"
          />
        </svg>
      </div>

      <div
        ref={badgeBlushRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[8%] left-[10%] w-[24%] h-[20%]"
      >
        <svg viewBox="0 0 60 50" className="w-full h-full overflow-visible">
          <ellipse cx="18" cy="26" rx="11" ry="6" fill="rgba(255,105,155,0.75)" />
          <path d="M40 16 L43 10 L46 16 L52 19 L46 22 L43 28 L40 22 L34 19 Z" fill="#ff94b8" />
        </svg>
      </div>

      <div
        ref={badgeAngryRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[6%] right-[10%] w-[20%] h-[20%]"
      >
        <svg viewBox="0 0 50 50" className="w-full h-full overflow-visible">
          <g stroke="#e63547" strokeWidth="4" strokeLinecap="round" fill="none">
            <path d="M12 19 Q21 21 19 10" />
            <path d="M38 19 Q29 21 31 10" />
            <path d="M12 31 Q21 29 19 40" />
            <path d="M38 31 Q29 29 31 40" />
          </g>
        </svg>
      </div>

      <div
        ref={badgeTearRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[26%] left-[12%] w-[18%] h-[18%]"
      >
        <svg viewBox="0 0 40 44" className="w-full h-full overflow-visible">
          <path
            d="M20 4 C20 4 32 19 32 27 C32 34 26.6 39 20 39 C13.4 39 8 34 8 27 C8 19 20 4 20 4 Z"
            fill="#60c5ff"
            stroke="#1d5f8a"
            strokeWidth="2.4"
          />
          <ellipse cx="16" cy="25" rx="2.5" ry="4" fill="#ffffff" opacity="0.7" />
        </svg>
      </div>

      <div
        ref={badgeZzzRef}
        style={{ opacity: 0, transition: 'opacity 140ms ease' }}
        className="pointer-events-none absolute top-[18%] right-[8%] w-[24%] h-[22%]"
      >
        <svg viewBox="0 0 60 55" className="w-full h-full overflow-visible">
          <text
            x="16"
            y="40"
            fontSize="18"
            fontWeight="900"
            fill="#7c87e6"
            stroke="#ffffff"
            strokeWidth="3.5"
            paintOrder="stroke"
          >
            Z
          </text>
          <text
            x="31"
            y="26"
            fontSize="22"
            fontWeight="900"
            fill="#6a75d6"
            stroke="#ffffff"
            strokeWidth="3.5"
            paintOrder="stroke"
          >
            Z
          </text>
        </svg>
      </div>
    </div>
  );
});

export default MateBuddy3D;
````

### A. `server/buddyModelMirror.ts`

Serves `/buddy/neziko.glb` (Nezuko, free default) and `/buddy/mate-clips.json` (shared animation library) from local files or a disk-cached Dropbox mirror.

````ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Request, Response } from 'express';

/**
 * Serves the 3D buddy model /buddy/neziko.glb (≈250 KB, meshopt + webp).
 *
 * 1. If the file exists in dist/buddy or public/buddy it is served directly.
 * 2. Otherwise it is fetched ONCE from the allow-listed Dropbox mirror below, verified
 *    (glTF magic + size), cached on local disk and served from disk afterwards.
 * Browsers + the PWA service worker cache it, so each user downloads it at most once,
 * and only when the buddy is actually shown (lazy) — it never slows the first page load.
 */
const BUDDY_MODEL_SOURCES: Record<string, string> = {
  'neziko.glb':
    'https://www.dropbox.com/scl/fi/sji4jz5vxl5m1cqep19en/neziko.glb?rlkey=eh3hoe1cexip1wnxih2w7n33t&dl=1',
};

const MAX_MODEL_BYTES = 8 * 1024 * 1024;
const CACHE_DIR = path.join(os.tmpdir(), 'p2p-buddy-models');
const inflight = new Map<string, Promise<string>>();

function localCandidates(file: string): string[] {
  return [
    path.resolve(process.cwd(), 'dist', 'buddy', file),
    path.resolve(process.cwd(), 'public', 'buddy', file),
    path.join(CACHE_DIR, file),
  ];
}

function isGlb(buf: Buffer): boolean {
  return buf.length > 20 && buf.readUInt32LE(0) === 0x46546c67; // "glTF"
}

async function downloadToCache(file: string, url: string): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30_000);
  try {
    const res = await fetch(url, { redirect: 'follow', signal: ctrl.signal });
    if (!res.ok) throw new Error(`mirror HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_MODEL_BYTES) throw new Error('model too large');
    if (!isGlb(buf)) throw new Error('mirror did not return a GLB');
    await fs.promises.mkdir(CACHE_DIR, { recursive: true });
    const target = path.join(CACHE_DIR, file);
    const tmp = `${target}.${process.pid}.${Date.now()}.part`;
    await fs.promises.writeFile(tmp, buf);
    await fs.promises.rename(tmp, target);
    return target;
  } finally {
    clearTimeout(timer);
  }
}

export async function serveBuddyModel(req: Request, res: Response): Promise<void> {
  const file = path.basename(req.path);
  const source = Object.prototype.hasOwnProperty.call(BUDDY_MODEL_SOURCES, file)
    ? BUDDY_MODEL_SOURCES[file]
    : undefined;
  if (!source) {
    res.status(404).type('text/plain').send('Not Found');
    return;
  }

  const sendFile = (filePath: string) => {
    res.setHeader('Content-Type', 'model/gltf-binary');
    res.setHeader('Cache-Control', 'public, max-age=604800');
    res.sendFile(filePath);
  };

  const existing = localCandidates(file).find((p) => fs.existsSync(p));
  if (existing) {
    sendFile(existing);
    return;
  }

  try {
    let job = inflight.get(file);
    if (!job) {
      job = downloadToCache(file, source).finally(() => inflight.delete(file));
      inflight.set(file, job);
    }
    sendFile(await job);
  } catch (err) {
    console.warn(`[buddy-model] ${file}:`, err instanceof Error ? err.message : err);
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).type('text/plain').send('Model temporarily unavailable');
  }
}

/**
 * Shared "mate" animation library (/buddy/mate-clips.json, ≈ 240 KB gzip).
 * One clip pack drives every buddy model (VRM or humanoid GLB) — see src/lib/mate/.
 * Stored gzip-compressed and served with Content-Encoding: gzip.
 * Source order: dist|public/buddy/mate-clips.json.gz → disk cache → Dropbox mirror (once).
 */
const MATE_CLIPS_FILE = 'mate-clips.json.gz';
const MATE_CLIPS_SOURCE =
  'https://www.dropbox.com/scl/fi/cr8ubg4cmh4e7nkfj535d/mate-clips.json.gz?rlkey=psb743398kezsk71ebb86vksw&dl=1';
const MAX_CLIPS_BYTES = 4 * 1024 * 1024;
let mateClipsJob: Promise<string> | null = null;

async function downloadMateClips(): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30_000);
  try {
    const res = await fetch(MATE_CLIPS_SOURCE, { redirect: 'follow', signal: ctrl.signal });
    if (!res.ok) throw new Error(`mirror HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_CLIPS_BYTES) throw new Error('clip pack too large');
    if (buf.length < 1024 || buf[0] !== 0x1f || buf[1] !== 0x8b) throw new Error('mirror did not return a gzip clip pack');
    await fs.promises.mkdir(CACHE_DIR, { recursive: true });
    const target = path.join(CACHE_DIR, MATE_CLIPS_FILE);
    const tmp = `${target}.${process.pid}.${Date.now()}.part`;
    await fs.promises.writeFile(tmp, buf);
    await fs.promises.rename(tmp, target);
    return target;
  } finally {
    clearTimeout(timer);
  }
}

export async function serveMateClips(_req: Request, res: Response): Promise<void> {
  const send = (filePath: string) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Cache-Control', 'public, max-age=604800');
    res.sendFile(filePath);
  };
  const existing = localCandidates(MATE_CLIPS_FILE).find((p) => fs.existsSync(p));
  if (existing) {
    send(existing);
    return;
  }
  try {
    if (!mateClipsJob) mateClipsJob = downloadMateClips().finally(() => (mateClipsJob = null));
    send(await mateClipsJob);
  } catch (err) {
    console.warn('[buddy-model] mate clips:', err instanceof Error ? err.message : err);
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).type('text/plain').send('Animation library temporarily unavailable');
  }
}
````

### A. `server/buddyModels.ts`

Model catalog, redeem codes, user unlocks, admin CRUD, Cloud SQL durability, `/buddy/models/<id>.glb` file serving (VRM or GLB, ≤ 12 MB).

````ts
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Request, Response } from 'express';
import { sql } from 'drizzle-orm';
import { db } from './db.ts';
import { pgDb } from '../src/db/index.ts';

/**
 * P2P Buddy model catalog + public redeem codes.
 *
 *  - "neziko" (Nezuko) is BUILT-IN: free, default, always unlocked for everyone.
 *  - Admin adds more models (upload a .vrm / .glb ≤ 12 MB, or an https link such as a Dropbox dl=1 link).
 *  - Admin creates redeem codes (shared publicly). A code unlocks one or more models,
 *    with optional max uses and expiry. Users redeem it in Settings → Buddy Model.
 *  - Local SQLite is the working store; Cloud SQL (if configured) is the durable copy
 *    (own tables, created additively, write-through, hydrated once on first use).
 *  - Model files are served from /buddy/models/<id>.glb?v=<version> with a disk cache,
 *    so they are downloaded lazily, once, and never slow the first page load.
 */

export const BUILTIN_MODEL_ID = 'neziko';
const BUILTIN_MODEL = {
  id: BUILTIN_MODEL_ID,
  name: 'Nezuko',
  description: 'Free default buddy for everyone.',
  url: '/buddy/neziko.glb',
  sizeBytes: 251636,
};

const MAX_MODEL_BYTES = 12 * 1024 * 1024;
const CACHE_DIR = path.join(os.tmpdir(), 'p2p-buddy-models');

export interface BuddyModelRow {
  id: string;
  name: string;
  description: string;
  source: 'upload' | 'url';
  source_url: string | null;
  size_bytes: number;
  version: string;
  status: 'live' | 'hidden';
  is_free: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface BuddyCodeRow {
  id: string;
  code: string;
  label: string;
  model_ids: string;
  max_uses: number;
  expires_at: string | null;
  status: 'live' | 'revoked';
  created_at: string;
  updated_at: string;
}

export interface PublicBuddyModel {
  id: string;
  name: string;
  description: string;
  url: string;
  sizeBytes: number;
  isDefault: boolean;
  isFree: boolean;
  unlocked: boolean;
}

// ---------------------------------------------------------------------------
// Local SQLite schema (self-contained; does not touch server/db.ts)
// ---------------------------------------------------------------------------
db.exec(`
  CREATE TABLE IF NOT EXISTS buddy_models (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'upload',
    source_url TEXT,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    version TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'live',
    is_free INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS buddy_model_assets (
    id TEXT PRIMARY KEY,
    version TEXT NOT NULL,
    data BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS buddy_redeem_codes (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL DEFAULT '',
    model_ids TEXT NOT NULL,
    max_uses INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT,
    status TEXT NOT NULL DEFAULT 'live',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS buddy_code_redemptions (
    code_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    redeemed_at TEXT NOT NULL,
    PRIMARY KEY (code_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS buddy_user_models (
    user_id TEXT PRIMARY KEY,
    unlocked_json TEXT NOT NULL DEFAULT '[]',
    selected_model_id TEXT,
    updated_at TEXT NOT NULL
  );
`);

// ---------------------------------------------------------------------------
// Cloud SQL durability (own tables, raw parameterized SQL)
// ---------------------------------------------------------------------------
let hydratePromise: Promise<void> | null = null;

function cloudBg(task: () => Promise<unknown>): void {
  if (!pgDb) return;
  void task().catch((err) => {
    console.warn('[buddy-models] Cloud SQL write failed:', err instanceof Error ? err.message : err);
  });
}

async function ensurePgTables(): Promise<void> {
  if (!pgDb) return;
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_models (
      id text PRIMARY KEY, name text NOT NULL, description text NOT NULL DEFAULT '',
      source text NOT NULL DEFAULT 'upload', source_url text, size_bytes integer NOT NULL DEFAULT 0,
      version text NOT NULL, status text NOT NULL DEFAULT 'live', is_free integer NOT NULL DEFAULT 0,
      sort_order integer NOT NULL DEFAULT 0, created_at text NOT NULL, updated_at text NOT NULL
    );`)
  );
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_model_assets (
      id text PRIMARY KEY, version text NOT NULL, data_b64 text NOT NULL
    );`)
  );
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_redeem_codes (
      id text PRIMARY KEY, code text NOT NULL UNIQUE, label text NOT NULL DEFAULT '',
      model_ids text NOT NULL, max_uses integer NOT NULL DEFAULT 0, expires_at text,
      status text NOT NULL DEFAULT 'live', created_at text NOT NULL, updated_at text NOT NULL
    );`)
  );
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_code_redemptions (
      code_id text NOT NULL, user_id text NOT NULL, redeemed_at text NOT NULL,
      PRIMARY KEY (code_id, user_id)
    );`)
  );
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_user_models (
      user_id text PRIMARY KEY, unlocked_json text NOT NULL DEFAULT '[]',
      selected_model_id text, updated_at text NOT NULL
    );`)
  );
}

type PgRows = Array<Record<string, unknown>>;
async function pgSelect(query: string): Promise<PgRows> {
  if (!pgDb) return [];
  const res = await pgDb.execute(sql.raw(query));
  return ((res as unknown as { rows?: PgRows }).rows || []) as PgRows;
}

export function ensureBuddyHydrated(): Promise<void> {
  if (!pgDb) return Promise.resolve();
  if (!hydratePromise) {
    hydratePromise = (async () => {
      await ensurePgTables();
      const [models, codes, redemptions, users] = await Promise.all([
        pgSelect('SELECT * FROM buddy_models'),
        pgSelect('SELECT * FROM buddy_redeem_codes'),
        pgSelect('SELECT * FROM buddy_code_redemptions'),
        pgSelect('SELECT * FROM buddy_user_models'),
      ]);
      const insModel = db.prepare(
        `INSERT OR REPLACE INTO buddy_models (id, name, description, source, source_url, size_bytes, version, status, is_free, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of models) {
        insModel.run(
          String(r.id), String(r.name), String(r.description || ''), String(r.source || 'upload'),
          r.source_url ? String(r.source_url) : null, Number(r.size_bytes || 0), String(r.version),
          String(r.status || 'live'), Number(r.is_free || 0), Number(r.sort_order || 0),
          String(r.created_at), String(r.updated_at)
        );
      }
      const insCode = db.prepare(
        `INSERT OR REPLACE INTO buddy_redeem_codes (id, code, label, model_ids, max_uses, expires_at, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of codes) {
        insCode.run(
          String(r.id), String(r.code), String(r.label || ''), String(r.model_ids || '[]'),
          Number(r.max_uses || 0), r.expires_at ? String(r.expires_at) : null, String(r.status || 'live'),
          String(r.created_at), String(r.updated_at)
        );
      }
      const insRed = db.prepare(
        'INSERT OR IGNORE INTO buddy_code_redemptions (code_id, user_id, redeemed_at) VALUES (?, ?, ?)'
      );
      for (const r of redemptions) insRed.run(String(r.code_id), String(r.user_id), String(r.redeemed_at));
      const insUser = db.prepare(
        `INSERT OR REPLACE INTO buddy_user_models (user_id, unlocked_json, selected_model_id, updated_at) VALUES (?, ?, ?, ?)`
      );
      for (const r of users) {
        insUser.run(
          String(r.user_id), String(r.unlocked_json || '[]'),
          r.selected_model_id ? String(r.selected_model_id) : null, String(r.updated_at)
        );
      }
    })().catch((err) => {
      hydratePromise = null; // retry on next request
      console.warn('[buddy-models] Cloud SQL hydrate failed:', err instanceof Error ? err.message : err);
    });
  }
  return hydratePromise;
}

function pgUpsertModel(id: string): void {
  const r = db.prepare('SELECT * FROM buddy_models WHERE id = ?').get(id) as BuddyModelRow | undefined;
  if (!r) return;
  cloudBg(() =>
    pgDb!.execute(sql`INSERT INTO buddy_models (id, name, description, source, source_url, size_bytes, version, status, is_free, sort_order, created_at, updated_at)
      VALUES (${r.id}, ${r.name}, ${r.description}, ${r.source}, ${r.source_url}, ${r.size_bytes}, ${r.version}, ${r.status}, ${r.is_free}, ${r.sort_order}, ${r.created_at}, ${r.updated_at})
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, source = EXCLUDED.source,
        source_url = EXCLUDED.source_url, size_bytes = EXCLUDED.size_bytes, version = EXCLUDED.version, status = EXCLUDED.status,
        is_free = EXCLUDED.is_free, sort_order = EXCLUDED.sort_order, updated_at = EXCLUDED.updated_at`)
  );
}

function pgUpsertCode(id: string): void {
  const r = db.prepare('SELECT * FROM buddy_redeem_codes WHERE id = ?').get(id) as BuddyCodeRow | undefined;
  if (!r) return;
  cloudBg(() =>
    pgDb!.execute(sql`INSERT INTO buddy_redeem_codes (id, code, label, model_ids, max_uses, expires_at, status, created_at, updated_at)
      VALUES (${r.id}, ${r.code}, ${r.label}, ${r.model_ids}, ${r.max_uses}, ${r.expires_at}, ${r.status}, ${r.created_at}, ${r.updated_at})
      ON CONFLICT (id) DO UPDATE SET label = EXCLUDED.label, model_ids = EXCLUDED.model_ids, max_uses = EXCLUDED.max_uses,
        expires_at = EXCLUDED.expires_at, status = EXCLUDED.status, updated_at = EXCLUDED.updated_at`)
  );
}

function pgUpsertUser(userId: string): void {
  const r = db.prepare('SELECT * FROM buddy_user_models WHERE user_id = ?').get(userId) as
    | { user_id: string; unlocked_json: string; selected_model_id: string | null; updated_at: string }
    | undefined;
  if (!r) return;
  cloudBg(() =>
    pgDb!.execute(sql`INSERT INTO buddy_user_models (user_id, unlocked_json, selected_model_id, updated_at)
      VALUES (${r.user_id}, ${r.unlocked_json}, ${r.selected_model_id}, ${r.updated_at})
      ON CONFLICT (user_id) DO UPDATE SET unlocked_json = EXCLUDED.unlocked_json,
        selected_model_id = EXCLUDED.selected_model_id, updated_at = EXCLUDED.updated_at`)
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function nowIso(): string {
  return new Date().toISOString();
}

function isGlb(buf: Buffer): boolean {
  return buf.length > 20 && buf.readUInt32LE(0) === 0x46546c67; // "glTF"
}

function slugify(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

export function normalizeRedeemCode(raw: string): string {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 40);
}

function randomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(10);
  let out = '';
  for (let i = 0; i < 10; i += 1) out += alphabet[bytes[i] % alphabet.length];
  return `P2P-${out.slice(0, 5)}-${out.slice(5)}`;
}

/** Dropbox share links → direct download (dl=1). */
function normalizeSourceUrl(raw: string): string {
  const url = new URL(String(raw || '').trim());
  if (url.protocol !== 'https:') throw new Error('Model link must start with https://');
  if (/(^|\.)dropbox\.com$/i.test(url.hostname)) {
    url.searchParams.delete('raw');
    url.searchParams.set('dl', '1');
  }
  return url.toString();
}

function modelFileUrl(r: Pick<BuddyModelRow, 'id' | 'version'>): string {
  return `/buddy/models/${encodeURIComponent(r.id)}.glb?v=${encodeURIComponent(r.version)}`;
}

function listModelRows(): BuddyModelRow[] {
  return db
    .prepare('SELECT * FROM buddy_models ORDER BY sort_order ASC, created_at ASC')
    .all() as unknown as BuddyModelRow[];
}

function readUserRow(userId: string): { unlocked: string[]; selected: string | null } {
  const r = db
    .prepare('SELECT unlocked_json, selected_model_id FROM buddy_user_models WHERE user_id = ?')
    .get(userId) as { unlocked_json?: string; selected_model_id?: string | null } | undefined;
  let unlocked: string[] = [];
  try {
    const parsed = JSON.parse(r?.unlocked_json || '[]');
    if (Array.isArray(parsed)) unlocked = parsed.map(String);
  } catch {
    unlocked = [];
  }
  return { unlocked, selected: r?.selected_model_id || null };
}

function writeUserRow(userId: string, unlocked: string[], selected: string | null): void {
  db.prepare(
    `INSERT INTO buddy_user_models (user_id, unlocked_json, selected_model_id, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET unlocked_json = excluded.unlocked_json,
       selected_model_id = excluded.selected_model_id, updated_at = excluded.updated_at`
  ).run(userId, JSON.stringify(Array.from(new Set(unlocked))), selected, nowIso());
  pgUpsertUser(userId);
}

// ---------------------------------------------------------------------------
// User API
// ---------------------------------------------------------------------------
export function getUserBuddyState(userId: string): { models: PublicBuddyModel[]; selectedId: string } {
  const { unlocked, selected } = readUserRow(userId);
  const models: PublicBuddyModel[] = [
    {
      ...BUILTIN_MODEL,
      isDefault: true,
      isFree: true,
      unlocked: true,
    },
  ];
  for (const r of listModelRows()) {
    if (r.status !== 'live') continue;
    const isFree = Number(r.is_free) === 1;
    models.push({
      id: r.id,
      name: r.name,
      description: r.description,
      url: modelFileUrl(r),
      sizeBytes: Number(r.size_bytes || 0),
      isDefault: false,
      isFree,
      unlocked: isFree || unlocked.includes(r.id),
    });
  }
  const selectedOk = models.find((m) => m.id === selected && m.unlocked);
  return { models, selectedId: selectedOk ? selectedOk.id : BUILTIN_MODEL_ID };
}

export function selectUserBuddyModel(userId: string, modelId: string) {
  const state = getUserBuddyState(userId);
  const target = state.models.find((m) => m.id === modelId);
  if (!target) throw new Error('This buddy model is not available.');
  if (!target.unlocked) throw new Error('This buddy model is locked. Redeem a code to unlock it.');
  const { unlocked } = readUserRow(userId);
  writeUserRow(userId, unlocked, target.id === BUILTIN_MODEL_ID ? null : target.id);
  return getUserBuddyState(userId);
}

export function redeemBuddyCode(userId: string, rawCode: string) {
  const code = normalizeRedeemCode(rawCode);
  if (code.length < 4) throw new Error('Please enter a valid code.');
  const row = db.prepare('SELECT * FROM buddy_redeem_codes WHERE code = ?').get(code) as BuddyCodeRow | undefined;
  if (!row || row.status !== 'live') throw new Error('This code is invalid or no longer active.');
  if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) throw new Error('This code has expired.');

  let modelIds: string[] = [];
  try {
    const parsed = JSON.parse(row.model_ids || '[]');
    if (Array.isArray(parsed)) modelIds = parsed.map(String);
  } catch {
    modelIds = [];
  }
  const liveIds = new Set(listModelRows().filter((m) => m.status === 'live').map((m) => m.id));
  modelIds = modelIds.filter((id) => liveIds.has(id));
  if (modelIds.length === 0) throw new Error('The model for this code is not available right now.');

  const already = db
    .prepare('SELECT 1 AS x FROM buddy_code_redemptions WHERE code_id = ? AND user_id = ?')
    .get(row.id, userId);
  const { unlocked, selected } = readUserRow(userId);
  const newlyUnlocked = modelIds.filter((id) => !unlocked.includes(id));

  if (!already) {
    if (newlyUnlocked.length === 0) {
      return { ...getUserBuddyState(userId), unlockedIds: [] as string[], message: 'You already have this buddy.' };
    }
    if (Number(row.max_uses) > 0) {
      const used = db
        .prepare('SELECT COUNT(*) AS n FROM buddy_code_redemptions WHERE code_id = ?')
        .get(row.id) as { n: number };
      if (Number(used.n) >= Number(row.max_uses)) throw new Error('This code has reached its usage limit.');
    }
    const at = nowIso();
    db.prepare('INSERT OR IGNORE INTO buddy_code_redemptions (code_id, user_id, redeemed_at) VALUES (?, ?, ?)').run(
      row.id,
      userId,
      at
    );
    cloudBg(() =>
      pgDb!.execute(sql`INSERT INTO buddy_code_redemptions (code_id, user_id, redeemed_at)
        VALUES (${row.id}, ${userId}, ${at}) ON CONFLICT DO NOTHING`)
    );
  }

  writeUserRow(userId, [...unlocked, ...modelIds], selected);
  const names = listModelRows()
    .filter((m) => newlyUnlocked.includes(m.id))
    .map((m) => m.name);
  return {
    ...getUserBuddyState(userId),
    unlockedIds: newlyUnlocked,
    message: names.length > 0 ? `Unlocked: ${names.join(', ')}` : 'You already have this buddy.',
  };
}

// ---------------------------------------------------------------------------
// Admin API
// ---------------------------------------------------------------------------
function codeUses(codeId: string): number {
  const r = db.prepare('SELECT COUNT(*) AS n FROM buddy_code_redemptions WHERE code_id = ?').get(codeId) as {
    n: number;
  };
  return Number(r?.n || 0);
}

export function adminListBuddy() {
  const models = listModelRows().map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    source: r.source,
    sourceUrl: r.source_url,
    sizeBytes: Number(r.size_bytes || 0),
    version: r.version,
    status: r.status,
    isFree: Number(r.is_free) === 1,
    sortOrder: Number(r.sort_order || 0),
    url: modelFileUrl(r),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
  const codes = (
    db.prepare('SELECT * FROM buddy_redeem_codes ORDER BY created_at DESC').all() as unknown as BuddyCodeRow[]
  ).map((r) => {
    let modelIds: string[] = [];
    try {
      modelIds = JSON.parse(r.model_ids || '[]');
    } catch {
      modelIds = [];
    }
    const expired = Boolean(r.expires_at && Date.parse(r.expires_at) <= Date.now());
    return {
      id: r.id,
      code: r.code,
      label: r.label,
      modelIds,
      maxUses: Number(r.max_uses || 0),
      uses: codeUses(r.id),
      expiresAt: r.expires_at,
      isExpired: expired,
      status: r.status,
      createdAt: r.created_at,
    };
  });
  return {
    builtin: { ...BUILTIN_MODEL, isDefault: true, isFree: true },
    models,
    codes,
  };
}

async function downloadGlb(url: string): Promise<Buffer> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30_000);
  try {
    const res = await fetch(url, { redirect: 'follow', signal: ctrl.signal });
    if (!res.ok) throw new Error(`Model link returned HTTP ${res.status}`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_MODEL_BYTES) throw new Error('Model is larger than 12 MB.');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_MODEL_BYTES) throw new Error('Model is larger than 12 MB.');
    if (!isGlb(buf)) throw new Error('The link did not return a .vrm / .glb file (use a direct download link).');
    return buf;
  } finally {
    clearTimeout(timer);
  }
}

function cachePath(id: string, version: string): string {
  return path.join(CACHE_DIR, `${slugify(id)}-${slugify(version)}.glb`);
}

async function writeCache(id: string, version: string, buf: Buffer): Promise<string> {
  await fs.promises.mkdir(CACHE_DIR, { recursive: true });
  const target = cachePath(id, version);
  const tmp = `${target}.${process.pid}.${Date.now()}.part`;
  await fs.promises.writeFile(tmp, buf);
  await fs.promises.rename(tmp, target);
  return target;
}

function storeAsset(id: string, version: string, buf: Buffer): void {
  db.prepare('INSERT OR REPLACE INTO buddy_model_assets (id, version, data) VALUES (?, ?, ?)').run(id, version, buf);
  const b64 = buf.toString('base64');
  cloudBg(() =>
    pgDb!.execute(sql`INSERT INTO buddy_model_assets (id, version, data_b64) VALUES (${id}, ${version}, ${b64})
      ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, data_b64 = EXCLUDED.data_b64`)
  );
}

export async function adminSaveBuddyModel(input: {
  id?: string;
  name?: string;
  description?: string;
  sourceUrl?: string;
  fileBuffer?: Buffer;
  status?: string;
  isFree?: boolean;
  sortOrder?: number;
  isUpdate?: boolean;
}) {
  await ensureBuddyHydrated();
  const existing = input.id
    ? (db.prepare('SELECT * FROM buddy_models WHERE id = ?').get(input.id) as BuddyModelRow | undefined)
    : undefined;
  if (input.isUpdate && !existing) throw new Error('Model not found.');

  const name = String(input.name ?? existing?.name ?? '').trim().slice(0, 40);
  if (!name) throw new Error('Model name is required.');
  let id = existing?.id || slugify(input.id || name);
  if (!id) throw new Error('Model id is required.');
  if (id === BUILTIN_MODEL_ID) throw new Error('"neziko" is the built-in default model id.');
  if (!existing && db.prepare('SELECT 1 AS x FROM buddy_models WHERE id = ?').get(id)) {
    id = `${id}-${crypto.randomBytes(2).toString('hex')}`;
  }

  let source: 'upload' | 'url' = existing?.source || 'upload';
  let sourceUrl: string | null = existing?.source_url || null;
  let sizeBytes = Number(existing?.size_bytes || 0);
  let version = existing?.version || '';
  let newBuf: Buffer | null = null;

  if (input.fileBuffer && input.fileBuffer.length > 0) {
    if (input.fileBuffer.length > MAX_MODEL_BYTES) throw new Error('Model is larger than 12 MB.');
    if (!isGlb(input.fileBuffer)) throw new Error('Please upload a .vrm or binary .glb file.');
    newBuf = input.fileBuffer;
    source = 'upload';
    sourceUrl = null;
  } else if (input.sourceUrl && input.sourceUrl.trim() && input.sourceUrl.trim() !== existing?.source_url) {
    sourceUrl = normalizeSourceUrl(input.sourceUrl);
    newBuf = await downloadGlb(sourceUrl);
    source = 'url';
  } else if (!existing) {
    throw new Error('Upload a .vrm / .glb file or paste a direct https link.');
  }

  if (newBuf) {
    sizeBytes = newBuf.length;
    version = crypto.createHash('sha1').update(newBuf).digest('hex').slice(0, 12);
    await writeCache(id, version, newBuf);
    if (source === 'upload') storeAsset(id, version, newBuf);
  }

  const now = nowIso();
  const status = input.status === 'hidden' ? 'hidden' : input.status === 'live' ? 'live' : existing?.status || 'live';
  const isFree = typeof input.isFree === 'boolean' ? (input.isFree ? 1 : 0) : Number(existing?.is_free || 0);
  const maxSort = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM buddy_models').get() as { m: number };
  const sortOrder = Number.isFinite(input.sortOrder)
    ? Number(input.sortOrder)
    : existing
      ? Number(existing.sort_order)
      : Number(maxSort.m || 0) + 1;
  const description = String(input.description ?? existing?.description ?? '').trim().slice(0, 120);

  db.prepare(
    `INSERT INTO buddy_models (id, name, description, source, source_url, size_bytes, version, status, is_free, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, source = excluded.source,
       source_url = excluded.source_url, size_bytes = excluded.size_bytes, version = excluded.version, status = excluded.status,
       is_free = excluded.is_free, sort_order = excluded.sort_order, updated_at = excluded.updated_at`
  ).run(id, name, description, source, sourceUrl, sizeBytes, version, status, isFree, sortOrder, existing?.created_at || now, now);
  pgUpsertModel(id);
  return adminListBuddy();
}

export async function adminDeleteBuddyModel(id: string) {
  await ensureBuddyHydrated();
  db.prepare('DELETE FROM buddy_models WHERE id = ?').run(id);
  db.prepare('DELETE FROM buddy_model_assets WHERE id = ?').run(id);
  cloudBg(async () => {
    await pgDb!.execute(sql`DELETE FROM buddy_models WHERE id = ${id}`);
    await pgDb!.execute(sql`DELETE FROM buddy_model_assets WHERE id = ${id}`);
  });
  return adminListBuddy();
}

export async function adminCreateBuddyCode(input: {
  code?: string;
  label?: string;
  modelIds?: unknown;
  maxUses?: unknown;
  expiresInDays?: unknown;
}) {
  await ensureBuddyHydrated();
  const ids = Array.isArray(input.modelIds) ? input.modelIds.map(String) : [];
  const known = new Set(listModelRows().map((m) => m.id));
  const modelIds = Array.from(new Set(ids.filter((id) => known.has(id))));
  if (modelIds.length === 0) throw new Error('Select at least one model for this code.');
  const code = normalizeRedeemCode(input.code || '') || randomCode();
  if (code.length < 4) throw new Error('Code must be at least 4 characters (A-Z, 0-9, -).');
  if (db.prepare('SELECT 1 AS x FROM buddy_redeem_codes WHERE code = ?').get(code)) {
    throw new Error('This code already exists.');
  }
  const maxUses = Math.max(0, Math.min(1_000_000, Math.floor(Number(input.maxUses) || 0)));
  const days = Math.max(0, Math.min(3650, Number(input.expiresInDays) || 0));
  const expiresAt = days > 0 ? new Date(Date.now() + days * 86_400_000).toISOString() : null;
  const id = crypto.randomUUID();
  const now = nowIso();
  db.prepare(
    `INSERT INTO buddy_redeem_codes (id, code, label, model_ids, max_uses, expires_at, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'live', ?, ?)`
  ).run(id, code, String(input.label || '').trim().slice(0, 60), JSON.stringify(modelIds), maxUses, expiresAt, now, now);
  pgUpsertCode(id);
  return adminListBuddy();
}

export async function adminUpdateBuddyCode(id: string, status: string) {
  await ensureBuddyHydrated();
  const next = status === 'revoked' ? 'revoked' : 'live';
  db.prepare('UPDATE buddy_redeem_codes SET status = ?, updated_at = ? WHERE id = ?').run(next, nowIso(), id);
  pgUpsertCode(id);
  return adminListBuddy();
}

export async function adminDeleteBuddyCode(id: string) {
  await ensureBuddyHydrated();
  db.prepare('DELETE FROM buddy_redeem_codes WHERE id = ?').run(id);
  cloudBg(() => pgDb!.execute(sql`DELETE FROM buddy_redeem_codes WHERE id = ${id}`));
  return adminListBuddy();
}

// ---------------------------------------------------------------------------
// GET /buddy/models/:file  (e.g. /buddy/models/rem.glb?v=abc123)
// ---------------------------------------------------------------------------
const inflight = new Map<string, Promise<string>>();

async function resolveModelFile(r: BuddyModelRow): Promise<string> {
  const target = cachePath(r.id, r.version);
  if (fs.existsSync(target)) return target;
  if (r.source === 'url' && r.source_url) {
    return writeCache(r.id, r.version, await downloadGlb(r.source_url));
  }
  const local = db.prepare('SELECT version, data FROM buddy_model_assets WHERE id = ?').get(r.id) as
    | { version: string; data: Uint8Array }
    | undefined;
  if (local?.data) return writeCache(r.id, r.version, Buffer.from(local.data));
  if (pgDb) {
    const rows = await pgSelect(
      `SELECT data_b64 FROM buddy_model_assets WHERE id = '${r.id.replace(/'/g, "''")}'`
    );
    const b64 = rows[0]?.data_b64;
    if (typeof b64 === 'string' && b64.length > 0) {
      const buf = Buffer.from(b64, 'base64');
      if (isGlb(buf)) return writeCache(r.id, r.version, buf);
    }
  }
  throw new Error('model file missing');
}

export async function serveAdminBuddyModel(req: Request, res: Response): Promise<void> {
  const file = path.basename(String(req.params.file || ''));
  const id = file.replace(/\.glb$/i, '');
  await ensureBuddyHydrated();
  const r = db.prepare('SELECT * FROM buddy_models WHERE id = ?').get(id) as BuddyModelRow | undefined;
  if (!file.toLowerCase().endsWith('.glb') || !r) {
    res.status(404).type('text/plain').send('Not Found');
    return;
  }
  try {
    const key = `${r.id}@${r.version}`;
    let job = inflight.get(key);
    if (!job) {
      job = resolveModelFile(r).finally(() => inflight.delete(key));
      inflight.set(key, job);
    }
    const filePath = await job;
    res.setHeader('Content-Type', 'model/gltf-binary');
    // URL carries ?v=<content hash>, so a long immutable cache is safe.
    res.setHeader('Cache-Control', req.query.v ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
    res.sendFile(filePath);
  } catch (err) {
    console.warn(`[buddy-models] ${file}:`, err instanceof Error ? err.message : err);
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).type('text/plain').send('Model temporarily unavailable');
  }
}
````

### A. `src/lib/buddyRig.ts`

Legacy humanoid rig detector used by the fallback renderer.

````ts
/**
 * Generic humanoid bone auto-detection for P2P Buddy 3D models.
 *
 * Works with the common rig naming styles found in anime GLBs:
 *  - Neziko / Blender basic  (Hips_01, Spine_02, upper_arm.L_028, thigh.L_071 ...)
 *  - VRM / VRoid            (J_Bip_C_Hips, J_Bip_L_UpperArm, J_Bip_R_LowerLeg ...)
 *  - Mixamo                 (mixamorig:Hips, mixamorig:LeftArm, mixamorig:LeftUpLeg ...)
 *  - Unity humanoid         (Hips, LeftUpperArm, RightLowerLeg ...)
 *  - Rigify DEF             (DEF-spine, DEF-upper_arm.L, DEF-forearm.R, DEF-shin.L ...)
 *  - Auto-Rig Pro           (spine_01.x, arm_stretch.l, forearm_stretch.l, leg_stretch.r ...)
 *
 * Input is the RAW node names from the glTF JSON (GLTFLoader strips "." and ":" from
 * Object3D names, which would destroy the ".L" / ".R" side markers).
 */

export interface RigBoneInput {
  /** Raw glTF node name (with "." / ":" intact). */
  rawName: string;
  /** Depth in the bone hierarchy (root = 0). */
  depth: number;
}

export type RigSlot =
  | 'hip'
  | 'spineLow'
  | 'spineMid'
  | 'chest'
  | 'neck'
  | 'head'
  | 'shoulderL'
  | 'upperArmL'
  | 'forearmL'
  | 'handL'
  | 'shoulderR'
  | 'upperArmR'
  | 'forearmR'
  | 'handR'
  | 'thighL'
  | 'shinL'
  | 'footL'
  | 'thighR'
  | 'shinR'
  | 'footR';

export interface DetectedRig {
  slots: Partial<Record<RigSlot, string>>;
  hairL: string[];
  hairR: string[];
}

const EXCLUDE =
  /(^|[^a-z])(end|tip|top|nub)([^a-z0-9]|$)|_end|twist|roll|toe|finger|thumb|index|middle|ring|pinky|little|palm|hair|skirt|coat|ribbon|garment|acces|cloth|sleeve|bust|breast|tail|(^|[^a-z])ears?([^a-z]|$)|eye|ik|pole|target|tweak|mch|org-|^c_|ctrl|ctl|helper|_adj|j_adj|sec_|bend|pre_|scale_fix|traj|_ref|snap|_fk/;

function isLeft(n: string): boolean {
  return /left/.test(n) || /(^|[^a-z])l([^a-z]|$)/.test(n);
}
function isRight(n: string): boolean {
  return /right/.test(n) || /(^|[^a-z])r([^a-z]|$)/.test(n);
}

type Matcher = (n: string) => boolean;

const M: Record<string, Matcher> = {
  hip: (n) => /(^|[^a-z])(hips?|pelvis)([^a-z]|$)|hips/.test(n) && !/thigh|leg/.test(n) && !isLeft(n) && !isRight(n),
  spine: (n) => /spine/.test(n) && !/upper.?chest/.test(n),
  chest: (n) => /chest/.test(n),
  neck: (n) => /neck/.test(n),
  head: (n) => /(^|[^a-z])head([^a-z]|$)|head$|^head|jbipchead|bipchead/.test(n) || /(^|[^a-z])head/.test(n),
  shoulder: (n) => /shoulder|clavicle|collar/.test(n),
  upperArm: (n) =>
    (/upper.?arm|arm_stretch|uparm/.test(n) || /(^|[^a-z])(left|right)?arm([^a-z]|$)|leftarm|rightarm/.test(n)) &&
    !/fore|lower/.test(n),
  forearm: (n) => /fore.?arm|lower.?arm|elbow/.test(n),
  hand: (n) => /(^|[^a-z])(left|right)?hand([^a-z]|$)|lefthand|righthand|wrist/.test(n),
  thigh: (n) => /thigh|upper.?leg|up.?leg/.test(n),
  shin: (n) =>
    (/shin|calf|knee|lower.?leg|leg_stretch/.test(n) || /(^|[^a-z])(left|right)?leg([^a-z]|$)|leftleg|rightleg/.test(n)) &&
    !/up.?leg|upper/.test(n),
  foot: (n) => /foot|ankle/.test(n),
};

/** Shallow bones first; Rigify/Blender ".001" segment duplicates lose ties. */
function score(b: RigBoneInput): number {
  return b.depth + (/\.\d{3}($|_)/.test(b.rawName) ? 2.5 : 0);
}

function pick(bones: RigBoneInput[], match: Matcher, side: 'L' | 'R' | null, used: Set<string>): string | undefined {
  let best: RigBoneInput | undefined;
  for (const b of bones) {
    if (used.has(b.rawName)) continue;
    const n = b.rawName.toLowerCase();
    if (EXCLUDE.test(n)) continue;
    if (!match(n)) continue;
    if (side === 'L' && !isLeft(n)) continue;
    if (side === 'R' && !isRight(n)) continue;
    if (side === null && (isLeft(n) || isRight(n))) continue;
    if (!best || score(b) < score(best)) best = b;
  }
  if (best) used.add(best.rawName);
  return best?.rawName;
}

/** Rigify DEF rigs: hips = "DEF-spine", spine chain = DEF-spine.001 ... */
function detectRigifySpine(bones: RigBoneInput[]): Partial<Record<RigSlot, string>> | null {
  const byName = new Map(bones.map((b) => [b.rawName.toLowerCase(), b.rawName]));
  if (!byName.has('def-spine') || !byName.has('def-spine.001')) return null;
  const g = (k: string) => byName.get(k);
  return {
    hip: g('def-spine'),
    spineLow: g('def-spine.001'),
    spineMid: g('def-spine.002'),
    chest: g('def-spine.003'),
    neck: g('def-spine.004') || g('def-neck'),
    head: g('def-spine.006') || g('def-spine.005') || g('def-head') || g('head'),
  };
}

export function detectHumanoidRig(bones: RigBoneInput[]): DetectedRig | null {
  const used = new Set<string>();
  const slots: Partial<Record<RigSlot, string>> = {};

  const rigify = detectRigifySpine(bones);
  if (rigify) {
    Object.entries(rigify).forEach(([k, v]) => {
      if (v) {
        slots[k as RigSlot] = v;
        used.add(v);
      }
    });
  } else {
    slots.hip = pick(bones, M.hip, null, used);
    // Spine chain: shallowest spine bones first
    const spines = bones
      .filter((b) => {
        const n = b.rawName.toLowerCase();
        return !EXCLUDE.test(n) && M.spine(n) && !isLeft(n) && !isRight(n) && b.rawName !== slots.hip;
      })
      .sort((a, b) => a.depth - b.depth);
    if (!slots.hip && spines.length > 0) {
      // Some rigs have no hips bone: the root spine acts as the hip.
      slots.hip = spines.shift()!.rawName;
    }
    if (spines[0]) slots.spineLow = spines[0].rawName;
    if (spines[1]) slots.spineMid = spines[1].rawName;
    spines.forEach((s) => used.add(s.rawName));
    slots.chest = pick(bones, M.chest, null, used) || (spines[2] ? spines[2].rawName : undefined);
    slots.neck = pick(bones, M.neck, null, used);
    slots.head = pick(bones, M.head, null, used);
  }

  for (const side of ['L', 'R'] as const) {
    slots[`shoulder${side}`] = pick(bones, M.shoulder, side, used);
    slots[`upperArm${side}`] = pick(bones, M.upperArm, side, used);
    slots[`forearm${side}`] = pick(bones, M.forearm, side, used);
    slots[`hand${side}`] = pick(bones, M.hand, side, used);
    slots[`thigh${side}`] = pick(bones, M.thigh, side, used);
    slots[`shin${side}`] = pick(bones, M.shin, side, used);
    slots[`foot${side}`] = pick(bones, M.foot, side, used);
  }

  const required: RigSlot[] = ['hip', 'head', 'upperArmL', 'upperArmR', 'forearmL', 'forearmR', 'thighL', 'thighR', 'shinL', 'shinR'];
  if (required.some((k) => !slots[k])) return null;

  // Side hair strands (roots only, max 3 per side) for gentle secondary motion
  const hair = (side: 'L' | 'R') =>
    bones
      .filter((b) => {
        const n = b.rawName.toLowerCase();
        return /hair/.test(n) && !/root|end|tip/.test(n) && (side === 'L' ? isLeft(n) : isRight(n));
      })
      .sort((a, b) => a.depth - b.depth)
      .slice(0, 3)
      .map((b) => b.rawName);

  return { slots, hairL: hair('L'), hairR: hair('R') };
}
````

### A. `src/lib/buddyModels.ts`

Client store for the selected buddy model + API helpers.

````ts
import { useEffect, useState } from 'react';
import { apiRequest } from './api.ts';

/**
 * Client side of the P2P Buddy model catalog.
 * Nezuko (/buddy/neziko.glb) is the free default for everyone. Extra models are unlocked
 * with public redeem codes (Settings → Buddy Model) and their .glb is only downloaded
 * when the user actually selects that model.
 */

export const DEFAULT_BUDDY_MODEL_ID = 'neziko';
export const DEFAULT_BUDDY_MODEL_URL = '/buddy/neziko.glb';

export interface BuddyModelItem {
  id: string;
  name: string;
  description: string;
  url: string;
  sizeBytes: number;
  isDefault: boolean;
  isFree: boolean;
  unlocked: boolean;
}

export interface BuddyModelsState {
  models: BuddyModelItem[];
  selectedId: string;
}

export interface RedeemResult extends BuddyModelsState {
  unlockedIds: string[];
  message: string;
}

interface SelectedModel {
  id: string;
  url: string;
  name: string;
}

const STORAGE_KEY = 'p2p_buddy_model_v1';
const DEFAULT_SELECTED: SelectedModel = { id: DEFAULT_BUDDY_MODEL_ID, url: DEFAULT_BUDDY_MODEL_URL, name: 'Nezuko' };

const listeners = new Set<(m: SelectedModel) => void>();
let current: SelectedModel = loadSelected();
let syncedOnce = false;

function loadSelected(): SelectedModel {
  if (typeof window === 'undefined') return DEFAULT_SELECTED;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SELECTED;
    const parsed = JSON.parse(raw) as Partial<SelectedModel>;
    if (
      typeof parsed.id === 'string' &&
      typeof parsed.url === 'string' &&
      (parsed.url === DEFAULT_BUDDY_MODEL_URL || parsed.url.startsWith('/buddy/models/'))
    ) {
      return { id: parsed.id, url: parsed.url, name: typeof parsed.name === 'string' ? parsed.name : '' };
    }
  } catch {
    // ignore
  }
  return DEFAULT_SELECTED;
}

function setSelected(next: SelectedModel): void {
  if (next.id === current.id && next.url === current.url) return;
  current = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
  listeners.forEach((fn) => fn(next));
}

/** Applies a server state (selected model must be unlocked, otherwise falls back to Nezuko). */
export function applyBuddyModelsState(state: BuddyModelsState): void {
  const sel = state.models.find((m) => m.id === state.selectedId && m.unlocked);
  setSelected(sel ? { id: sel.id, url: sel.url, name: sel.name } : DEFAULT_SELECTED);
}

export async function fetchBuddyModels(): Promise<BuddyModelsState> {
  const state = await apiRequest<BuddyModelsState>('/buddy/models/me');
  applyBuddyModelsState(state);
  return state;
}

export async function redeemBuddyModelCode(code: string): Promise<RedeemResult> {
  const res = await apiRequest<RedeemResult>('/buddy/models/redeem', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
  applyBuddyModelsState(res);
  return res;
}

export async function selectBuddyModel(modelId: string): Promise<BuddyModelsState> {
  const res = await apiRequest<BuddyModelsState>('/buddy/models/select', {
    method: 'POST',
    body: JSON.stringify({ modelId }),
  });
  applyBuddyModelsState(res);
  return res;
}

/** Selected model URL for the 3D buddy. Syncs with the server once per session (after login). */
export function useSelectedBuddyModelUrl(enabled = true): string {
  const [url, setUrl] = useState<string>(current.url);
  useEffect(() => {
    const fn = (m: SelectedModel) => setUrl(m.url);
    listeners.add(fn);
    setUrl(current.url);
    if (enabled && !syncedOnce) {
      syncedOnce = true;
      // Idle-time sync so it never competes with first paint.
      const run = () => {
        void fetchBuddyModels().catch(() => {
          syncedOnce = false;
        });
      };
      const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
        .requestIdleCallback;
      if (typeof ric === 'function') ric(run, { timeout: 4000 });
      else window.setTimeout(run, 1500);
    }
    return () => {
      listeners.delete(fn);
    };
  }, [enabled]);
  return url;
}

/** Display name of the selected buddy model (for the Settings row). */
export function useSelectedBuddyModelName(): string {
  const [name, setName] = useState<string>(current.name || 'Nezuko');
  useEffect(() => {
    const fn = (m: SelectedModel) => setName(m.name || 'Nezuko');
    listeners.add(fn);
    setName(current.name || 'Nezuko');
    return () => {
      listeners.delete(fn);
    };
  }, []);
  return name;
}

export function formatModelSize(bytes: number): string {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
````

### A. `src/components/BuddyModelsSheet.tsx`

Settings → Buddy Model / Redeem Code sheet.

````tsx
import React, { useCallback, useEffect, useState } from 'react';
import { Check, Gift, Loader2, Lock, Sparkles, X } from 'lucide-react';
import {
  fetchBuddyModels,
  formatModelSize,
  redeemBuddyModelCode,
  selectBuddyModel,
  type BuddyModelItem,
} from '../lib/buddyModels.ts';

interface BuddyModelsSheetProps {
  open: boolean;
  onClose: () => void;
  /** Focus the redeem field when opened from the "Redeem Code" row. */
  focusRedeem?: boolean;
}

/**
 * Settings → Buddy Model / Redeem Code.
 * Nezuko is free for everyone. Extra buddies unlock with public codes shared by the admin.
 */
export function BuddyModelsSheet({ open, onClose, focusRedeem = false }: BuddyModelsSheetProps) {
  const [models, setModels] = useState<BuddyModelItem[]>([]);
  const [selectedId, setSelectedId] = useState('neziko');
  const [loading, setLoading] = useState(false);
  const [code, setCode] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const state = await fetchBuddyModels();
      setModels(state.models);
      setSelectedId(state.selectedId);
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Could not load buddy models.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      setNotice(null);
      setCode('');
      return;
    }
    void load();
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [open, load, onClose]);

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = code.trim();
    if (!trimmed || redeeming) return;
    setRedeeming(true);
    setNotice(null);
    try {
      const res = await redeemBuddyModelCode(trimmed);
      setModels(res.models);
      setSelectedId(res.selectedId);
      setNotice({ kind: 'ok', text: res.message || 'Code redeemed.' });
      setCode('');
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Unable to redeem this code.' });
    } finally {
      setRedeeming(false);
    }
  };

  const handleSelect = async (m: BuddyModelItem) => {
    if (!m.unlocked || m.id === selectedId || busyId) return;
    setBusyId(m.id);
    setNotice(null);
    try {
      const res = await selectBuddyModel(m.id);
      setModels(res.models);
      setSelectedId(res.selectedId);
      setNotice({ kind: 'ok', text: `${m.name} is now your buddy.` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Unable to select this buddy.' });
    } finally {
      setBusyId(null);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/55 flex items-end sm:items-center justify-center sm:p-4"
      onClick={(e) => {
        // Do not let the click reach the Settings sheet behind (it would close too).
        e.stopPropagation();
        onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Buddy models"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md max-h-[88dvh] rounded-t-[28px] sm:rounded-[28px] bg-[#F2F2F7] dark:bg-[#0D0D0F] border border-black/[0.08] dark:border-white/[0.12] shadow-2xl flex flex-col overflow-hidden text-slate-900 dark:text-white"
      >
        <div className="px-4 py-3 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close buddy models"
            className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-700 dark:text-zinc-200 active:scale-95 transition-transform"
          >
            <X className="w-4 h-4" />
          </button>
          <h2 className="text-[17px] font-display font-semibold tracking-tight">Buddy Models</h2>
          <div className="w-9" />
        </div>

        <div className="flex-1 overflow-y-auto px-4 pb-6 space-y-4">
          {/* Redeem */}
          <form
            onSubmit={handleRedeem}
            className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] p-4 space-y-3"
          >
            <div className="flex items-center gap-2 text-[15px] font-semibold">
              <Gift className="w-4 h-4 text-[#21C063]" />
              Redeem Code
            </div>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Enter a code shared by the p2p team to unlock a new buddy.
            </p>
            <div className="flex gap-2">
              <input
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                autoFocus={focusRedeem}
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                maxLength={40}
                placeholder="P2P-XXXXX-XXXXX"
                aria-label="Redeem code"
                className="flex-1 min-w-0 h-11 px-3 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] border border-black/[0.06] dark:border-white/[0.08] text-[15px] tracking-wider font-mono outline-none focus:ring-2 focus:ring-[#21C063]/60"
              />
              <button
                type="submit"
                disabled={!code.trim() || redeeming}
                className="h-11 px-4 rounded-xl bg-[#21C063] text-white text-sm font-semibold disabled:opacity-50 inline-flex items-center gap-1.5 active:scale-95 transition-transform"
              >
                {redeeming ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                Redeem
              </button>
            </div>
            {notice && (
              <p
                role="status"
                className={`text-xs font-medium ${
                  notice.kind === 'ok' ? 'text-[#1DA855] dark:text-[#25D366]' : 'text-[#FF3B30] dark:text-[#FF453A]'
                }`}
              >
                {notice.text}
              </p>
            )}
          </form>

          {/* Models */}
          <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
            {loading && models.length === 0 && (
              <div className="px-4 py-6 flex items-center justify-center text-sm text-slate-500 dark:text-zinc-400 gap-2">
                <Loader2 className="w-4 h-4 animate-spin" /> Loading buddies…
              </div>
            )}
            {models.map((m) => {
              const isSelected = m.id === selectedId;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => void handleSelect(m)}
                  disabled={!m.unlocked || isSelected || Boolean(busyId)}
                  className={`w-full px-4 py-3 flex items-center gap-3 text-left min-h-[60px] ${
                    m.unlocked ? 'hover:bg-black/[0.02] dark:hover:bg-white/[0.04]' : 'opacity-60'
                  }`}
                >
                  <span
                    className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                      m.unlocked ? 'bg-[#21C063]/15 text-[#1DA855]' : 'bg-slate-200 dark:bg-zinc-700 text-slate-500'
                    }`}
                  >
                    {m.unlocked ? <Sparkles className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[15px] font-medium truncate">
                      {m.name}
                      {(m.isDefault || m.isFree) && (
                        <span className="ml-2 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-[#21C063]/15 text-[#1DA855] dark:text-[#25D366] align-middle">
                          FREE
                        </span>
                      )}
                    </span>
                    <span className="block text-xs text-slate-500 dark:text-zinc-400 truncate">
                      {m.unlocked
                        ? [m.description, formatModelSize(m.sizeBytes)].filter(Boolean).join(' · ')
                        : 'Locked — redeem a code to unlock'}
                    </span>
                  </span>
                  <span className="shrink-0">
                    {busyId === m.id ? (
                      <Loader2 className="w-4 h-4 animate-spin text-slate-400" />
                    ) : isSelected ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#21C063] text-white text-xs font-semibold">
                        <Check className="w-3.5 h-3.5" /> Selected
                      </span>
                    ) : m.unlocked ? (
                      <span className="px-2.5 py-1 rounded-full border border-[#21C063] text-[#1DA855] dark:text-[#25D366] text-xs font-semibold">
                        Use
                      </span>
                    ) : (
                      <Lock className="w-4 h-4 text-slate-400" />
                    )}
                  </span>
                </button>
              );
            })}
          </div>

          <p className="text-[11px] text-center text-slate-500 dark:text-zinc-500 px-4">
            New buddies are added from time to time. Follow p2p chats for public codes.
          </p>
        </div>
      </div>
    </div>
  );
}
````

### A. `src/components/AdminBuddyModelsTab.tsx`

Admin → Buddy Models tab: upload .vrm/.glb (auto-optimized + checked in the browser), hide/show, free-for-all, public redeem codes.

````tsx
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Ban, Check, Copy, Eye, EyeOff, Gift, Link2, Plus, RefreshCw, Sparkles, Trash2, Upload } from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { checkMateModel, optimizeModelFile } from '../lib/mate/optimizeModel.ts';
import { useToast } from '../context/ToastContext.tsx';

interface AdminBuddyModel {
  id: string;
  name: string;
  description: string;
  source: 'upload' | 'url';
  sourceUrl: string | null;
  sizeBytes: number;
  version: string;
  status: 'live' | 'hidden';
  isFree: boolean;
  sortOrder: number;
  url: string;
  createdAt: string;
  updatedAt: string;
}

interface AdminBuddyCode {
  id: string;
  code: string;
  label: string;
  modelIds: string[];
  maxUses: number;
  uses: number;
  expiresAt: string | null;
  isExpired: boolean;
  status: 'live' | 'revoked';
  createdAt: string;
}

interface AdminBuddyPayload {
  builtin: { id: string; name: string; sizeBytes: number };
  models: AdminBuddyModel[];
  codes: AdminBuddyCode[];
}

function fmtSize(bytes: number): string {
  if (!bytes) return '—';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const card =
  'rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 p-5 space-y-4';
const input =
  'w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B141A] text-sm text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#00A884]/50';
const btnPrimary =
  'px-3.5 py-2 rounded-lg bg-[#00A884] hover:bg-[#029975] text-white text-xs font-semibold inline-flex items-center gap-1.5 min-h-[38px] disabled:opacity-50';
const btnGhost =
  'px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50';

/**
 * Admin → Buddy Models.
 * Nezuko is built-in (free default for everyone). Add more models (.vrm / .glb ≤ 12 MB or a direct
 * https link, e.g. a Dropbox link) and create public redeem codes that unlock them.
 */
export function AdminBuddyModelsTab() {
  const { showToast } = useToast();
  const [data, setData] = useState<AdminBuddyPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // New model form
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [isFree, setIsFree] = useState(false);
  // Desktop-mate engine: the file is optimized + test-loaded in this browser before upload.
  const [fileCheck, setFileCheck] = useState<{ busy: boolean; ok: boolean; message: string } | null>(null);
  const pickModelFile = async (picked: File | null) => {
    setFile(null);
    setFileCheck(null);
    if (!picked) return;
    if (!/\.(vrm|glb)$/i.test(picked.name)) {
      setFileCheck({ busy: false, ok: false, message: 'Choose a .vrm or .glb file.' });
      return;
    }
    setFileCheck({ busy: true, ok: false, message: 'Optimizing and checking the model…' });
    try {
      const opt = picked.size > 5 * 1024 * 1024 ? await optimizeModelFile(picked) : null;
      const finalFile = opt?.file || picked;
      const check = await checkMateModel(finalFile);
      const sizeNote = opt?.changed ? ` Size ${fmtSize(opt.before)} → ${fmtSize(opt.after)}.` : '';
      const tooBig = finalFile.size > 12 * 1024 * 1024;
      setFile(check.ok && !tooBig ? finalFile : null);
      setFileCheck({
        busy: false,
        ok: check.ok && !tooBig,
        message: tooBig ? `Still ${fmtSize(finalFile.size)} after optimizing — max is 12 MB.` : check.message + sizeNote,
      });
    } catch (err) {
      setFileCheck({ busy: false, ok: false, message: err instanceof Error ? err.message : 'Could not read this model.' });
    }
  };
  const fileRef = useRef<HTMLInputElement | null>(null);

  // New code form
  const [codeText, setCodeText] = useState('');
  const [codeLabel, setCodeLabel] = useState('');
  const [codeModels, setCodeModels] = useState<string[]>([]);
  const [maxUses, setMaxUses] = useState(0);
  const [expiresInDays, setExpiresInDays] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await adminApiRequest<AdminBuddyPayload>('/khuljasimsim/buddy-models'));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load buddy models.', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const addModel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return showToast('Model name is required.', 'error');
    if (fileCheck?.busy) return showToast('Please wait — the model is still being checked.', 'error');
    if (!file && !sourceUrl.trim()) return showToast('Choose a .vrm / .glb file or paste a direct https link.', 'error');
    if (file && file.size > 12 * 1024 * 1024) return showToast('Model must be 12 MB or smaller.', 'error');
    setSaving(true);
    try {
      const fd = new FormData();
      fd.append('name', name.trim());
      fd.append('description', description.trim());
      fd.append('isFree', String(isFree));
      fd.append('status', 'live');
      if (file) fd.append('glb', file);
      else fd.append('sourceUrl', sourceUrl.trim());
      const next = await adminApiRequest<AdminBuddyPayload>('/khuljasimsim/buddy-models', { method: 'POST', body: fd });
      setData(next);
      setName('');
      setDescription('');
      setSourceUrl('');
      setFile(null);
      setFileCheck(null);
      setIsFree(false);
      if (fileRef.current) fileRef.current.value = '';
      showToast('Buddy model added.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to add model.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const patchModel = async (id: string, fields: Record<string, string>) => {
    try {
      const fd = new FormData();
      Object.entries(fields).forEach(([k, v]) => fd.append(k, v));
      setData(
        await adminApiRequest<AdminBuddyPayload>(`/khuljasimsim/buddy-models/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: fd,
        })
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update model.', 'error');
    }
  };

  const deleteModel = async (m: AdminBuddyModel) => {
    if (!window.confirm(`Delete "${m.name}"? Users who unlocked it will go back to Nezuko.`)) return;
    try {
      setData(
        await adminApiRequest<AdminBuddyPayload>(`/khuljasimsim/buddy-models/${encodeURIComponent(m.id)}`, {
          method: 'DELETE',
        })
      );
      showToast('Model deleted.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to delete model.', 'error');
    }
  };

  const createCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (codeModels.length === 0) return showToast('Select at least one model for this code.', 'error');
    setSaving(true);
    try {
      const next = await adminApiRequest<AdminBuddyPayload>('/khuljasimsim/buddy-codes', {
        method: 'POST',
        body: JSON.stringify({
          code: codeText.trim(),
          label: codeLabel.trim(),
          modelIds: codeModels,
          maxUses,
          expiresInDays,
        }),
      });
      setData(next);
      const created = next.codes[0];
      if (created) {
        try {
          await navigator.clipboard.writeText(created.code);
          showToast(`Code ${created.code} created and copied.`, 'success');
        } catch {
          showToast(`Code ${created.code} created.`, 'success');
        }
      }
      setCodeText('');
      setCodeLabel('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create code.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const setCodeStatus = async (c: AdminBuddyCode, status: 'live' | 'revoked') => {
    try {
      setData(
        await adminApiRequest<AdminBuddyPayload>(`/khuljasimsim/buddy-codes/${encodeURIComponent(c.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ status }),
        })
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update code.', 'error');
    }
  };

  const deleteCode = async (c: AdminBuddyCode) => {
    if (!window.confirm(`Delete code ${c.code}? Users keep models they already unlocked.`)) return;
    try {
      setData(
        await adminApiRequest<AdminBuddyPayload>(`/khuljasimsim/buddy-codes/${encodeURIComponent(c.id)}`, {
          method: 'DELETE',
        })
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to delete code.', 'error');
    }
  };

  const modelName = (id: string) => data?.models.find((m) => m.id === id)?.name || id;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-display font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-[#00A884]" /> Buddy Models &amp; Redeem Codes
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Nezuko is the free default for everyone. Extra models unlock with public codes (Settings → Redeem Code).
          </p>
        </div>
        <button type="button" onClick={() => void load()} className={btnGhost} disabled={loading}>
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {/* Models */}
      <div className={card}>
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Models</h3>
        <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-100 dark:border-slate-800 overflow-hidden">
          <div className="px-4 py-3 flex items-center gap-3 text-sm">
            <span className="flex-1 min-w-0">
              <span className="font-semibold text-slate-900 dark:text-white">{data?.builtin.name || 'Nezuko'}</span>
              <span className="ml-2 text-xs text-slate-500">built-in · {fmtSize(data?.builtin.sizeBytes || 251636)}</span>
            </span>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#00A884]/15 text-[#00A884]">
              Default · Free for all
            </span>
          </div>
          {(data?.models || []).map((m) => (
            <div key={m.id} className="px-4 py-3 flex flex-wrap items-center gap-3 text-sm">
              <span className="flex-1 min-w-[180px]">
                <span className="font-semibold text-slate-900 dark:text-white">{m.name}</span>
                <span className="ml-2 text-xs text-slate-500">
                  {m.id} · {fmtSize(m.sizeBytes)} · {m.source === 'url' ? 'link' : 'upload'}
                </span>
                {m.description && <span className="block text-xs text-slate-500">{m.description}</span>}
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                  m.status === 'live'
                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                    : 'bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300'
                }`}
              >
                {m.status === 'live' ? 'Live' : 'Hidden'}
              </span>
              <button
                type="button"
                className={btnGhost}
                onClick={() => void patchModel(m.id, { status: m.status === 'live' ? 'hidden' : 'live' })}
              >
                {m.status === 'live' ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                {m.status === 'live' ? 'Hide' : 'Show'}
              </button>
              <button
                type="button"
                className={btnGhost}
                onClick={() => void patchModel(m.id, { isFree: String(!m.isFree) })}
                title="Free models are unlocked for everyone without a code"
              >
                {m.isFree ? <Check className="w-3.5 h-3.5" /> : <Gift className="w-3.5 h-3.5" />}
                {m.isFree ? 'Free for all' : 'Code only'}
              </button>
              <a href={m.url} target="_blank" rel="noreferrer" className={btnGhost}>
                <Link2 className="w-3.5 h-3.5" /> File
              </a>
              <button type="button" className={`${btnGhost} text-red-600 dark:text-red-400`} onClick={() => void deleteModel(m)}>
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
          {!loading && (data?.models.length || 0) === 0 && (
            <div className="px-4 py-3 text-xs text-slate-500">No extra models yet. Add one below.</div>
          )}
        </div>

        <form onSubmit={addModel} className="grid gap-3 sm:grid-cols-2 pt-2">
          <input className={input} placeholder="Model name (e.g. Rem)" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
          <input
            className={input}
            placeholder="Short description (optional)"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={120}
          />
          <label className={`${input} flex items-center gap-2 cursor-pointer text-slate-500`}>
            <Upload className="w-4 h-4" />
            <span className="truncate">{file ? `${file.name} (${fmtSize(file.size)})` : 'Upload .vrm / .glb'}</span>
            <input
              ref={fileRef}
              type="file"
              accept=".vrm,.glb,model/gltf-binary"
              className="hidden"
              onChange={(e) => void pickModelFile(e.target.files?.[0] || null)}
            />
          </label>
          <input
            className={input}
            placeholder="…or direct https link (Dropbox link OK)"
            value={sourceUrl}
            onChange={(e) => setSourceUrl(e.target.value)}
            disabled={Boolean(file)}
          />
          <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
            <input type="checkbox" checked={isFree} onChange={(e) => setIsFree(e.target.checked)} />
            Free for everyone (no code needed)
          </label>
          <div className="flex justify-end">
            <button type="submit" className={btnPrimary} disabled={saving}>
              <Plus className="w-3.5 h-3.5" /> Add Model
            </button>
          </div>
          {fileCheck && (
            <p
              className={`sm:col-span-2 text-xs ${
                fileCheck.busy ? 'text-slate-500' : fileCheck.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
              }`}
            >
              {fileCheck.message}
            </p>
          )}
          <p className="sm:col-span-2 text-[11px] text-slate-500">
            Just upload any humanoid model — no animation work needed. Best: a <b>.vrm</b> from VRoid Studio / VRoid Hub
            (face expressions + hair physics included). Rigged humanoid <b>.glb</b> files (Mixamo, Blender, VRoid GLB) are
            auto-mapped. One shared animation library (walk, run, sit on the chat box, wave, dance, sleep, pet reactions…)
            drives every model. Big files are optimized in your browser before upload; models load lazily only for users who
            select them.
          </p>
        </form>
      </div>

      {/* Codes */}
      <div className={card}>
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Redeem Codes (share publicly)</h3>
        <form onSubmit={createCode} className="grid gap-3 sm:grid-cols-2">
          <input
            className={`${input} font-mono uppercase`}
            placeholder="Custom code (leave empty = random)"
            value={codeText}
            onChange={(e) => setCodeText(e.target.value.toUpperCase())}
            maxLength={40}
          />
          <input className={input} placeholder="Label (e.g. Eid giveaway)" value={codeLabel} onChange={(e) => setCodeLabel(e.target.value)} maxLength={60} />
          <label className="text-xs text-slate-600 dark:text-slate-300 space-y-1">
            <span>Max uses (0 = unlimited)</span>
            <input type="number" min={0} className={input} value={maxUses} onChange={(e) => setMaxUses(Math.max(0, Number(e.target.value) || 0))} />
          </label>
          <label className="text-xs text-slate-600 dark:text-slate-300 space-y-1">
            <span>Expires in days (0 = never)</span>
            <input
              type="number"
              min={0}
              className={input}
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(Math.max(0, Number(e.target.value) || 0))}
            />
          </label>
          <div className="sm:col-span-2 flex flex-wrap gap-2">
            {(data?.models || []).length === 0 && <span className="text-xs text-slate-500">Add a model first.</span>}
            {(data?.models || []).map((m) => {
              const on = codeModels.includes(m.id);
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setCodeModels((prev) => (on ? prev.filter((x) => x !== m.id) : [...prev, m.id]))}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${
                    on
                      ? 'bg-[#00A884] border-[#00A884] text-white'
                      : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {on && <Check className="w-3 h-3 inline mr-1" />}
                  {m.name}
                </button>
              );
            })}
          </div>
          <div className="sm:col-span-2 flex justify-end">
            <button type="submit" className={btnPrimary} disabled={saving || codeModels.length === 0}>
              <Gift className="w-3.5 h-3.5" /> Create Code
            </button>
          </div>
        </form>

        <div className="overflow-x-auto rounded-xl border border-slate-100 dark:border-slate-800">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-[#0B141A] text-slate-500">
              <tr>
                <th className="text-left px-3 py-2">Code</th>
                <th className="text-left px-3 py-2">Unlocks</th>
                <th className="text-left px-3 py-2">Uses</th>
                <th className="text-left px-3 py-2">Expires</th>
                <th className="text-left px-3 py-2">Status</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-200">
              {(data?.codes || []).map((c) => (
                <tr key={c.id}>
                  <td className="px-3 py-2 font-mono font-semibold whitespace-nowrap">
                    {c.code}
                    {c.label && <span className="block font-sans font-normal text-slate-500">{c.label}</span>}
                  </td>
                  <td className="px-3 py-2">{c.modelIds.map(modelName).join(', ')}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {c.uses} / {c.maxUses > 0 ? c.maxUses : '∞'}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {c.expiresAt ? (c.isExpired ? 'Expired' : new Date(c.expiresAt).toLocaleDateString()) : 'Never'}
                  </td>
                  <td className="px-3 py-2">{c.status === 'live' ? (c.isExpired ? 'Expired' : 'Live') : 'Revoked'}</td>
                  <td className="px-3 py-2">
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        className={btnGhost}
                        onClick={() => {
                          void navigator.clipboard?.writeText(c.code).then(
                            () => showToast('Code copied.', 'success'),
                            () => undefined
                          );
                        }}
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        className={btnGhost}
                        onClick={() => void setCodeStatus(c, c.status === 'live' ? 'revoked' : 'live')}
                        title={c.status === 'live' ? 'Revoke' : 'Re-activate'}
                      >
                        {c.status === 'live' ? <Ban className="w-3.5 h-3.5" /> : <Check className="w-3.5 h-3.5" />}
                      </button>
                      <button type="button" className={`${btnGhost} text-red-600 dark:text-red-400`} onClick={() => void deleteCode(c)}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {!loading && (data?.codes.length || 0) === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-3 text-slate-500">
                    No codes yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
````

---

## Part B — Edits to existing files

### `package.json` (1 edit)

#### Edit B1 — `package.json`

Add the two three-vrm packages (exact versions).

**FIND:**

````json
  "dependencies": {
    "@google/genai": "^3.6.1",
    "dotenv": "^17.2.3",
    "drizzle-orm": "^0.45.4",
````

**REPLACE WITH:**

````json
  "dependencies": {
    "@google/genai": "^3.6.1",
    "@pixiv/three-vrm": "3.6.1",
    "@pixiv/three-vrm-animation": "3.6.1",
    "dotenv": "^17.2.3",
    "drizzle-orm": "^0.45.4",
````

### `server.ts` (4 edits)

#### Edit B2 — `server.ts`

**FIND:**

````ts

import { applyAdminSecretOverrides } from './server/adminSecrets.ts';
import {
  createLimiter,
````

**REPLACE WITH:**

````ts

import { applyAdminSecretOverrides } from './server/adminSecrets.ts';
import { serveBuddyModel, serveMateClips } from './server/buddyModelMirror.ts';
import { serveAdminBuddyModel } from './server/buddyModels.ts';
import {
  createLimiter,
````

#### Edit B3 — `server.ts`

**FIND:**

````ts
      cleanPath === '/api/khuljasimsim/exclusives' ||
      cleanPath.startsWith('/api/khuljasimsim/exclusives/') ||
      cleanPath === '/api/translate/upload' ||
      cleanPath === '/api/profile/avatar'
````

**REPLACE WITH:**

````ts
      cleanPath === '/api/khuljasimsim/exclusives' ||
      cleanPath.startsWith('/api/khuljasimsim/exclusives/') ||
      cleanPath === '/api/khuljasimsim/buddy-models' ||
      cleanPath.startsWith('/api/khuljasimsim/buddy-models/') ||
      cleanPath === '/api/translate/upload' ||
      cleanPath === '/api/profile/avatar'
````

#### Edit B4 — `server.ts`

**FIND:**

````ts
    refillPerSec: 300 / (10 * 60),
  });
  app.get(['/buddy/models/:file', '/buddy/*.glb'], (req, res, next) => {
    const ip = extractClientIp(req);
    const userId = getSessionUserIdFast(req);
````

**REPLACE WITH:**

````ts
    refillPerSec: 300 / (10 * 60),
  });
  app.get(['/buddy/models/:file', '/buddy/*.glb', '/buddy/mate-clips.json'], (req, res, next) => {
    const ip = extractClientIp(req);
    const userId = getSessionUserIdFast(req);
````

#### Edit B5 — `server.ts`

**FIND:**

````ts
      return;
    }
    next();
  });

  const httpServer = http.createServer(app);
````

**REPLACE WITH:**

````ts
      return;
    }
    next();
  });
  // 3D buddy model (Neziko): local file if present, otherwise a disk-cached Dropbox mirror.
  app.get('/buddy/neziko.glb', (req, res) => {
    void serveBuddyModel(req, res);
  });
  // Shared desktop-mate animation library (drives every buddy model).
  app.get('/buddy/mate-clips.json', (req, res) => {
    void serveMateClips(req, res);
  });
  // Extra buddy models added by the admin (unlocked with redeem codes).
  app.get('/buddy/models/:file', (req, res) => {
    void serveAdminBuddyModel(req, res);
  });

  const httpServer = http.createServer(app);
````

### `server/routes.ts` (4 edits)

#### Edit B6 — `server/routes.ts`

**FIND:**

````ts
  updateExclusiveEmojiAdmin,
} from './exclusives.ts';
import { isUserOnline, onlineUserIds, sendToUser } from './ws.ts';
import {
````

**REPLACE WITH:**

````ts
  updateExclusiveEmojiAdmin,
} from './exclusives.ts';
import {
  adminCreateBuddyCode,
  adminDeleteBuddyCode,
  adminDeleteBuddyModel,
  adminListBuddy,
  adminSaveBuddyModel,
  adminUpdateBuddyCode,
  ensureBuddyHydrated,
  getUserBuddyState,
  redeemBuddyCode,
  selectUserBuddyModel,
} from './buddyModels.ts';
import { isUserOnline, onlineUserIds, sendToUser } from './ws.ts';
import {
````

#### Edit B7 — `server/routes.ts`

**FIND:**

````ts
  storage: multer.memoryStorage(),
  limits: { fileSize: 1024 * 1024 },
});
````

**REPLACE WITH:**

````ts
  storage: multer.memoryStorage(),
  limits: { fileSize: 1024 * 1024 },
});

const uploadBuddyModelMemory = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 },
});
````

#### Edit B8 — `server/routes.ts`

**FIND:**

````ts
    res.setHeader('Content-Type', asset.mimeType);
    res.send(asset.buffer);
  });
````

**REPLACE WITH:**

````ts
    res.setHeader('Content-Type', asset.mimeType);
    res.send(asset.buffer);
  });

  // P2P Buddy models: Nezuko is the free default; extra models unlock with admin redeem codes.
  router.get('/buddy/models/me', requireAuth, async (req: AuthedRequest, res) => {
    await ensureBuddyHydrated();
    res.setHeader('Cache-Control', 'no-store');
    res.json(getUserBuddyState(req.userId!));
  });

  router.post(
    '/buddy/models/redeem',
    requireAuth,
    rateLimit('buddy_redeem', 8, 10 * 60 * 1000),
    async (req: AuthedRequest, res) => {
      try {
        await ensureBuddyHydrated();
        const { code } = (req.body || {}) as { code?: unknown };
        res.json(redeemBuddyCode(req.userId!, typeof code === 'string' ? code : ''));
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to redeem this code.' });
      }
    }
  );

  router.post('/buddy/models/select', requireAuth, async (req: AuthedRequest, res) => {
    try {
      await ensureBuddyHydrated();
      const { modelId } = (req.body || {}) as { modelId?: unknown };
      res.json(selectUserBuddyModel(req.userId!, typeof modelId === 'string' ? modelId : ''));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to select this model.' });
    }
  });
````

#### Edit B9 — `server/routes.ts`

**FIND:**

````ts

  // ============================================================================
  // ADMIN: P2P EXCLUSIVES CUSTOM INLINE EMOJI COLLECTION
  // ============================================================================
````

**REPLACE WITH:**

````ts

  // ============================================================================
  // ADMIN: P2P BUDDY MODELS + PUBLIC REDEEM CODES
  // ============================================================================
  router.get('/khuljasimsim/buddy-models', requireAdmin, async (_req: AuthedRequest, res) => {
    await ensureBuddyHydrated();
    res.json(adminListBuddy());
  });

  router.post(
    '/khuljasimsim/buddy-models',
    requireAdmin,
    uploadBuddyModelMemory.single('glb'),
    async (req: AuthedRequest, res) => {
      try {
        const body = (req.body || {}) as Record<string, unknown>;
        const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
        res.status(201).json(
          await adminSaveBuddyModel({
            id: str(body.id),
            name: str(body.name),
            description: str(body.description),
            sourceUrl: str(body.sourceUrl),
            fileBuffer: req.file?.buffer,
            status: str(body.status),
            isFree: body.isFree === undefined ? undefined : body.isFree === true || body.isFree === 'true',
          })
        );
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save buddy model.' });
      }
    }
  );

  router.patch(
    '/khuljasimsim/buddy-models/:id',
    requireAdmin,
    uploadBuddyModelMemory.single('glb'),
    async (req: AuthedRequest, res) => {
      try {
        const body = (req.body || {}) as Record<string, unknown>;
        const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
        res.json(
          await adminSaveBuddyModel({
            id: String(req.params.id || ''),
            isUpdate: true,
            name: str(body.name),
            description: str(body.description),
            sourceUrl: str(body.sourceUrl),
            fileBuffer: req.file?.buffer,
            status: str(body.status),
            isFree: body.isFree === undefined ? undefined : body.isFree === true || body.isFree === 'true',
            sortOrder: body.sortOrder === undefined ? undefined : Number(body.sortOrder),
          })
        );
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update buddy model.' });
      }
    }
  );

  router.delete('/khuljasimsim/buddy-models/:id', requireAdmin, async (req: AuthedRequest, res) => {
    res.json(await adminDeleteBuddyModel(String(req.params.id || '')));
  });

  router.post('/khuljasimsim/buddy-codes', requireAdmin, async (req: AuthedRequest, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      res.status(201).json(
        await adminCreateBuddyCode({
          code: typeof body.code === 'string' ? body.code : '',
          label: typeof body.label === 'string' ? body.label : '',
          modelIds: body.modelIds,
          maxUses: body.maxUses,
          expiresInDays: body.expiresInDays,
        })
      );
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create code.' });
    }
  });

  router.patch('/khuljasimsim/buddy-codes/:id', requireAdmin, async (req: AuthedRequest, res) => {
    const { status } = (req.body || {}) as { status?: unknown };
    res.json(await adminUpdateBuddyCode(String(req.params.id || ''), String(status || '')));
  });

  router.delete('/khuljasimsim/buddy-codes/:id', requireAdmin, async (req: AuthedRequest, res) => {
    res.json(await adminDeleteBuddyCode(String(req.params.id || '')));
  });

  // ============================================================================
  // ADMIN: P2P EXCLUSIVES CUSTOM INLINE EMOJI COLLECTION
  // ============================================================================
````

### `src/components/ChitandaGlbMate.tsx` (17 edits)

#### Edit B10 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { isPerfLite, shouldYieldToScroll } from '../lib/perf.ts';
import {
  DEFAULT_BUDDY_POSE,
````

**REPLACE WITH:**

````tsx
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { isPerfLite, shouldYieldToScroll } from '../lib/perf.ts';
import { detectHumanoidRig, type DetectedRig, type RigBoneInput, type RigSlot } from '../lib/buddyRig.ts';
import {
  DEFAULT_BUDDY_POSE,
````

#### Edit B11 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx
  usableMorphTargets: string[];
  ignoredDummyMorphTargets: number;
}
````

**REPLACE WITH:**

````tsx
  usableMorphTargets: string[];
  ignoredDummyMorphTargets: number;
  /** True when the model sits on the chat composer with its OWN Sit clip (floor-style sit). */
  sitClip?: boolean;
  /** Mate engine: seat height inside the sprite while sitting on the chat box (0 top .. 1 bottom). */
  seatRatio?: number;
  /** Which renderer drew the model. */
  engine?: 'mate-vrm' | 'mate-glb' | 'legacy';
}
````

#### Edit B12 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx
}

const DEFAULT_GLB_URL = '/buddy/Chibi_catgirl.glb';
const CACHE_STORAGE_NAME = 'p2p-buddy-glb-v1';
````

**REPLACE WITH:**

````tsx
}

const DEFAULT_GLB_URL = '/buddy/neziko.glb';
const CACHE_STORAGE_NAME = 'p2p-buddy-glb-v1';
````

#### Edit B13 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx
  const promise = (async () => {
    const loader = new GLTFLoader();
    try {
      const buffer = await fetchGlbBufferWithCache(url);
````

**REPLACE WITH:**

````tsx
  const promise = (async () => {
    const loader = new GLTFLoader();
    // neziko.glb is meshopt-compressed (EXT_meshopt_compression); decoder is bundled inside `three`.
    loader.setMeshoptDecoder(MeshoptDecoder);
    try {
      const buffer = await fetchGlbBufferWithCache(url);
````

#### Edit B14 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx
  mesh: THREE.Mesh;
  index: number;
  kind: 'blinkL' | 'blinkR' | 'blink' | 'happy' | 'surprised' | 'mouthOpen';
}

function classifyMorphTarget(name: string): MorphBinding['kind'] | null {
  if (!name || /^v_none/i.test(name)) return null;
  const n = name.toLowerCase();
  if (/blink.*l|wink.*l|eye.*close.*l/.test(n)) return 'blinkL';
````

**REPLACE WITH:**

````tsx
  mesh: THREE.Mesh;
  index: number;
  kind:
    | 'blinkL'
    | 'blinkR'
    | 'blink'
    | 'happy'
    | 'surprised'
    | 'mouthOpen'
    | 'laugh'
    | 'winkSmileL'
    | 'winkSmileR'
    | 'browAngry'
    | 'browSad'
    | 'shock'
    | 'xEyes';
}

/** Exact face-morph names baked into /buddy/neziko.glb (eye shapes swap, so only one eye shape at a time). */
const EXACT_MORPH_KINDS: Record<string, MorphBinding['kind']> = {
  blink: 'blink',
  blink_L: 'blinkL',
  blink_R: 'blinkR',
  eyes_happy: 'happy',
  eyes_surprised: 'surprised',
  eyes_laugh: 'laugh',
  wink_smile_L: 'winkSmileL',
  wink_smile_R: 'winkSmileR',
  brows_angry: 'browAngry',
  brows_sad: 'browSad',
  eyes_shock: 'shock',
  eyes_xx: 'xEyes',
};

type EyeShapeKind = 'happy' | 'surprised' | 'laugh' | 'winkSmileL' | 'winkSmileR' | 'shock' | 'xEyes' | 'closed';

/** Expression -> (eye shape, brow shape) for models with a rich anime face (Neziko). */
function richFaceFor(expr: string): { eye: EyeShapeKind | null; brow: 'browAngry' | 'browSad' | null } {
  switch (expr) {
    case 'happy':
    case 'pet':
    case 'blush':
      return { eye: 'happy', brow: null };
    case 'love':
    case 'excited':
      return { eye: 'laugh', brow: null };
    case 'flirt':
      return { eye: 'winkSmileL', brow: null };
    case 'secret':
      return { eye: 'winkSmileR', brow: null };
    case 'flustered':
      return { eye: 'shock', brow: null };
    case 'cry':
      return { eye: 'xEyes', brow: 'browSad' };
    case 'sad':
      return { eye: null, brow: 'browSad' };
    case 'angry':
    case 'pout':
      return { eye: null, brow: 'browAngry' };
    case 'sleeping':
      return { eye: 'closed', brow: null };
    default:
      return { eye: null, brow: null };
  }
}

function classifyMorphTarget(name: string): MorphBinding['kind'] | null {
  if (!name || /^v_none/i.test(name)) return null;
  if (Object.prototype.hasOwnProperty.call(EXACT_MORPH_KINDS, name)) return EXACT_MORPH_KINDS[name];
  const n = name.toLowerCase();
  if (/blink.*l|wink.*l|eye.*close.*l/.test(n)) return 'blinkL';
````

#### Edit B15 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx
interface CalibratedBone {
  bone: THREE.Bone;
  restLocalQ: THREE.Quaternion;
  restWorldQInv: THREE.Quaternion;
````

**REPLACE WITH:**

````tsx
interface CalibratedBone {
  bone: THREE.Bone;
  restPos: THREE.Vector3;
  restLocalQ: THREE.Quaternion;
  restWorldQInv: THREE.Quaternion;
````

#### Edit B16 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx
  hairL: CalibratedBone[];
  hairR: CalibratedBone[];
}
````

**REPLACE WITH:**

````tsx
  hairL: CalibratedBone[];
  hairR: CalibratedBone[];
  /** World-up expressed in the hip's parent space (models whose hip bone is not at local y=0). */
  hipUpLocal?: THREE.Vector3;
  /** Converts the procedural hip drop (tuned for a ~0.75 hip height) to this model's units. */
  hipDropScale?: number;
}

/** Bone lookup that ignores the punctuation GLTFLoader strips from node names (e.g. "upper_arm.L_028"). */
function normBoneName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function findBone(bones: Map<string, THREE.Bone>, name: string): THREE.Bone | undefined {
  const direct = bones.get(name);
  if (direct) return direct;
  const want = normBoneName(name);
  for (const [k, b] of bones) {
    if (normBoneName(k) === want) return b;
  }
  return undefined;
}

interface BoneRestSnapshot {
  bone: THREE.Bone;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  scale: THREE.Vector3;
}
````

#### Edit B17 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx
function captureCalibratedBone(bone: THREE.Bone | undefined): CalibratedBone | undefined {
  if (!bone) return undefined;
  const restLocalQ = bone.quaternion.clone();
  const restWorldQ = new THREE.Quaternion();
  bone.getWorldQuaternion(restWorldQ);
  const restWorldQInv = restWorldQ.clone().invert();
  return { bone, restLocalQ, restWorldQ, restWorldQInv };
}
````

**REPLACE WITH:**

````tsx
function captureCalibratedBone(bone: THREE.Bone | undefined): CalibratedBone | undefined {
  if (!bone) return undefined;
  const restPos = bone.position.clone();
  const restLocalQ = bone.quaternion.clone();
  const restWorldQ = new THREE.Quaternion();
  bone.getWorldQuaternion(restWorldQ);
  const restWorldQInv = restWorldQ.clone().invert();
  return { bone, restPos, restLocalQ, restWorldQ, restWorldQInv };
}
````

#### Edit B18 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx

/**
 * Lazy-loaded Three.js + GLTFLoader 3D Companion renderer for `/buddy/Chibi_catgirl.glb`.
 * Drives natural procedural skeletal animation across all 45 Rigify deform + hair bones,
 * supports blinking, eye-tracking, hair physics, reduced rendering when hidden/idle, and reactive badges.
````

**REPLACE WITH:**

````tsx

/**
 * Lazy-loaded Three.js + GLTFLoader 3D Companion renderer for `/buddy/neziko.glb` (Chibi Neziko).
 * Drives natural procedural skeletal animation across all 45 Rigify deform + hair bones,
 * supports blinking, eye-tracking, hair physics, reduced rendering when hidden/idle, and reactive badges.
````

#### Edit B19 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx
      const bucketActions = new Map<ClipBucket, THREE.AnimationAction>();
      const morphBindings: MorphBinding[] = [];
      let rig: RigSkeleton | null = null;
      let hasDynamicClip = false;
      let lastAppliedBehavior = '';
      let smoothYaw = 0;
````

**REPLACE WITH:**

````tsx
      const bucketActions = new Map<ClipBucket, THREE.AnimationAction>();
      const morphBindings: MorphBinding[] = [];
      let richFace = false;
      let rig: RigSkeleton | null = null;
      let hasDynamicClip = false;
      // Neziko: procedural bones by default, her OWN 'Run' / 'Sit' clips only for run / sit.
      let hybridClips = false;
      let clipMode = false;
      const restSnapshot: BoneRestSnapshot[] = [];
      const restoreRestPose = () => {
        for (const r of restSnapshot) {
          r.bone.position.copy(r.pos);
          r.bone.quaternion.copy(r.quat);
          r.bone.scale.copy(r.scale);
        }
      };
      let lastAppliedBehavior = '';
      let smoothYaw = 0;
````

#### Edit B20 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx

      const switchActionForBehavior = (behavior: string) => {
        if (!hasDynamicClip || (!activeAction && bucketActions.size === 0)) return;
        let bucket: ClipBucket = 'idle';
````

**REPLACE WITH:**

````tsx

      const switchActionForBehavior = (behavior: string) => {
        if (hybridClips) {
          // Own clips only (never borrowed from another model). Sitting on the chat composer
          // (ledgeSit) uses the model's own Sit clip; running to the composer uses Walk or Run.
          let bucket: ClipBucket | null = null;
          if (behavior === 'run') bucket = 'run';
          else if (behavior === 'sit' || behavior === 'sleep' || behavior === 'ledgeSit') bucket = 'sit';
          else if (behavior === 'approachComposer') bucket = bucketActions.has('walk') ? 'walk' : 'run';
          else if (behavior === 'walk' && bucketActions.has('walk')) bucket = 'walk';
          else if (behavior === 'idle' && bucketActions.has('idle')) bucket = 'idle';
          const clipAction = bucket ? bucketActions.get(bucket) : undefined;
          if (clipAction) {
            if (clipAction !== activeAction) {
              activeAction?.stop();
              restoreRestPose();
              clipAction.reset().play();
              activeAction = clipAction;
            }
            clipMode = true;
          } else if (clipMode) {
            activeAction?.stop();
            activeAction = null;
            clipMode = false;
            restoreRestPose();
          }
          return;
        }
        if (!hasDynamicClip || (!activeAction && bucketActions.size === 0)) return;
        let bucket: ClipBucket = 'idle';
````

#### Edit B21 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx
        // Apply calibrated transforms cleanly
        if (rig.hip) {
          rig.hip.bone.position.y = hipDropY;
          applyCharacterRotation(rig.hip, hipPitch, 0, 0);
        }
````

**REPLACE WITH:**

````tsx
        // Apply calibrated transforms cleanly
        if (rig.hip) {
          if (rig.hipUpLocal) {
            rig.hip.bone.position
              .copy(rig.hip.restPos)
              .addScaledVector(rig.hipUpLocal, hipDropY * (rig.hipDropScale ?? 1));
          } else {
            rig.hip.bone.position.y = hipDropY;
          }
          applyCharacterRotation(rig.hip, hipPitch, 0, 0);
        }
````

#### Edit B22 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx
        }

        if (mixer && hasDynamicClip) {
          mixer.update(dt);
        } else {
          applyProceduralSkeleton(pose, behavior, dt);
````

**REPLACE WITH:**

````tsx
        }

        if (mixer && (hasDynamicClip || clipMode)) {
          mixer.update(dt);
          if (clipMode && behavior === 'sleep' && rig) {
            // Neziko dozes off sitting: gentle head droop on top of her own Sit clip.
            const doze = Math.sin(pose.windTime * 1.6) * 0.03;
            applyCharacterRotation(rig.neck, 0.12 + doze, 0, 0.1);
            applyCharacterRotation(rig.head, 0.2 + doze, 0, 0.22);
          }
        } else {
          applyProceduralSkeleton(pose, behavior, dt);
````

#### Edit B23 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx
        }

        if (morphBindings.length > 0) {
          for (const mb of morphBindings) {
            const influences = mb.mesh.morphTargetInfluences;
````

**REPLACE WITH:**

````tsx
        }

        if (morphBindings.length > 0 && richFace) {
          // Neziko: eye shapes replace the eyes, so exactly one eye shape (or blink) at a time.
          const face = richFaceFor(pose.expression);
          const eye = face.eye;
          for (const mb of morphBindings) {
            const influences = mb.mesh.morphTargetInfluences;
            if (!influences) continue;
            let val = 0;
            switch (mb.kind) {
              case 'blink':
                val = eye === 'closed' ? 1 : eye ? 0 : Math.min(pose.blinkL, pose.blinkR) > 0.55 ? 1 : 0;
                break;
              case 'blinkL':
                val = !eye && pose.blinkL > 0.55 && pose.blinkR <= 0.55 ? 1 : 0;
                break;
              case 'blinkR':
                val = !eye && pose.blinkR > 0.55 && pose.blinkL <= 0.55 ? 1 : 0;
                break;
              case 'browAngry':
              case 'browSad':
                val = face.brow === mb.kind ? 1 : 0;
                break;
              case 'mouthOpen':
                val = 0;
                break;
              default:
                val = eye === mb.kind ? 1 : 0;
            }
            influences[mb.index] = val;
          }
        } else if (morphBindings.length > 0) {
          for (const mb of morphBindings) {
            const influences = mb.mesh.morphTargetInfluences;
````

#### Edit B24 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx
          });

          const clips = gltf.animations || [];
          const animatedClips: string[] = [];
          const staticPoseClips: string[] = [];
          if (clips.length > 0) {
            mixer = new THREE.AnimationMixer(model);
            clips.forEach((clip) => {
````

**REPLACE WITH:**

````tsx
          });

          richFace = morphBindings.some((mb) => mb.kind === 'laugh' || mb.kind === 'xEyes');
          const isNezikoRig =
            Boolean(findBone(bonesByName, 'Hips_01')) && Boolean(findBone(bonesByName, 'upper_arm.L_028'));
          const isCatgirlRig = Boolean(bonesByName.get('DEF-upper_arm.L_0217'));

          // Admin-added models: auto-detect a humanoid skeleton from the RAW glTF node names
          // (GLTFLoader strips '.' and ':' from Object3D names, which would lose the .L/.R sides).
          const boneByRaw = new Map<string, THREE.Bone>();
          let genericRig: DetectedRig | null = null;
          if (!isNezikoRig && !isCatgirlRig) {
            const rawBySanitized = new Map<string, string>();
            const jsonNodes = ((gltf.parser as unknown as { json?: { nodes?: Array<{ name?: string }> } }).json
              ?.nodes || []) as Array<{ name?: string }>;
            jsonNodes.forEach((n) => {
              if (n && typeof n.name === 'string' && n.name) {
                const key = THREE.PropertyBinding.sanitizeNodeName(n.name);
                if (!rawBySanitized.has(key)) rawBySanitized.set(key, n.name);
              }
            });
            const inputs: RigBoneInput[] = [];
            bonesByName.forEach((bone, name) => {
              let depth = 0;
              let p = bone.parent;
              while (p && (p as THREE.Bone).isBone) {
                depth += 1;
                p = p.parent;
              }
              const raw = rawBySanitized.get(name) || name;
              if (!boneByRaw.has(raw)) boneByRaw.set(raw, bone);
              inputs.push({ rawName: raw, depth });
            });
            genericRig = detectHumanoidRig(inputs);
          }
          const useHybridRig = isNezikoRig || Boolean(genericRig);

          const clips = gltf.animations || [];
          const animatedClips: string[] = [];
          const staticPoseClips: string[] = [];
          if (useHybridRig) {
            // Only the model's OWN clips (run / sit, plus walk / idle if it has them).
            // Everything else = procedural bones. Never mixes animations from other models.
            mixer = new THREE.AnimationMixer(model);
            // Prefer plain clips (e.g. "Unarmed_Run") over weapon / combat variants of the same bucket.
            const combatClip = /sword|attack|weapon|gun|rifle|pistol|spear|shield|defeat|getup|death|die/i;
            const orderedClips = [...clips].sort(
              (a, b) => Number(combatClip.test(a.name)) - Number(combatClip.test(b.name))
            );
            orderedClips.forEach((clip) => {
              if (clip.duration <= 0.05) {
                staticPoseClips.push(clip.name);
                return;
              }
              animatedClips.push(clip.name);
              const bucket = classifyAnimationClip(clip.name);
              if (
                (bucket === 'run' || bucket === 'sit' || bucket === 'walk' || bucket === 'idle') &&
                !bucketActions.has(bucket)
              ) {
                const act = mixer!.clipAction(clip);
                act.loop = THREE.LoopRepeat;
                bucketActions.set(bucket, act);
              }
            });
            hybridClips = bucketActions.size > 0;
            hasDynamicClip = false;
          } else if (clips.length > 0) {
            mixer = new THREE.AnimationMixer(model);
            clips.forEach((clip) => {
````

#### Edit B25 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx
          orientPivot.updateMatrixWorld(true);

          // Calibrate asymmetric rest arms from T-pose into natural symmetric relaxed posture
          if (!hasDynamicClip) {
            const uL = bonesByName.get('DEF-upper_arm.L_0217');
            const fL = bonesByName.get('DEF-forearm.L_0219');
````

**REPLACE WITH:**

````tsx
          orientPivot.updateMatrixWorld(true);

          if (useHybridRig) {
            const NEZIKO_SLOTS: Partial<Record<RigSlot, string>> = {
              hip: 'Hips_01',
              spineLow: 'Spine_02',
              chest: 'Chest_03',
              neck: 'Neck_04',
              head: 'Head_05',
              shoulderL: 'shoulder.L_027',
              upperArmL: 'upper_arm.L_028',
              forearmL: 'forearm.L_029',
              handL: 'hand.L_030',
              shoulderR: 'shoulder.R_00',
              upperArmR: 'upper_arm.R_046',
              forearmR: 'forearm.R_047',
              handR: 'hand.R_048',
              thighL: 'thigh.L_071',
              shinL: 'shin.L_072',
              footL: 'foot.L_073',
              thighR: 'thigh.R_074',
              shinR: 'shin.R_075',
              footR: 'foot.R_076',
            };
            const sb = (slot: RigSlot): THREE.Bone | undefined => {
              if (isNezikoRig) {
                const n = NEZIKO_SLOTS[slot];
                return n ? findBone(bonesByName, n) : undefined;
              }
              const raw = genericRig?.slots[slot];
              return raw ? boneByRaw.get(raw) : undefined;
            };

            // Arms rest in T-pose: bring them down beside the body (Neziko: beside the big kimono sleeves).
            const hipBone = sb('hip');
            const sideSign = (b: THREE.Bone | undefined, fallback: number) => {
              if (!b || !hipBone) return fallback;
              const a = new THREE.Vector3();
              const h = new THREE.Vector3();
              b.getWorldPosition(a);
              hipBone.getWorldPosition(h);
              const dx = a.x - h.x;
              return Math.abs(dx) < 1e-5 ? fallback : Math.sign(dx);
            };
            const uL = sb('upperArmL');
            const fL = sb('forearmL');
            const hL = sb('handL');
            const uR = sb('upperArmR');
            const fR = sb('forearmR');
            const hR = sb('handR');
            const sL = sideSign(uL, 1);
            const sR = sideSign(uR, -1);
            const upperX = isNezikoRig ? 0.5 : 0.32;
            const upperY = isNezikoRig ? -0.86 : -0.94;
            const lowerX = isNezikoRig ? 0.3 : 0.16;
            const lowerY = isNezikoRig ? -0.92 : -0.96;
            alignBoneSegment(orientPivot, uL, fL, new THREE.Vector3(upperX * sL, upperY, 0.08));
            if (hL) alignBoneSegment(orientPivot, fL, hL, new THREE.Vector3(lowerX * sL, lowerY, isNezikoRig ? 0.25 : 0.22));
            alignBoneSegment(orientPivot, uR, fR, new THREE.Vector3(upperX * sR, upperY, 0.08));
            if (hR) alignBoneSegment(orientPivot, fR, hR, new THREE.Vector3(lowerX * sR, lowerY, isNezikoRig ? 0.25 : 0.22));
            orientPivot.updateMatrixWorld(true);

            const capS = (slot: RigSlot) => captureCalibratedBone(sb(slot));
            const hipCb = capS('hip');
            let hipUpLocal: THREE.Vector3 | undefined;
            let hipDropScale = 0.25;
            if (hipCb && hipCb.bone.parent) {
              const parentQ = new THREE.Quaternion();
              hipCb.bone.parent.getWorldQuaternion(parentQ);
              hipUpLocal = new THREE.Vector3(0, 1, 0).applyQuaternion(parentQ.invert()).normalize();
              const hipWorld = new THREE.Vector3();
              hipCb.bone.getWorldPosition(hipWorld);
              const modelScale = Math.max(1e-6, model.scale.y);
              const hipHeightModelUnits = Math.max(0.01, (hipWorld.y - actorRoot.position.y) / modelScale);
              hipDropScale = hipHeightModelUnits / 0.75;
            }
            const hairCaps = (names: string[], useRaw: boolean) =>
              names
                .map((n) => captureCalibratedBone(useRaw ? boneByRaw.get(n) : findBone(bonesByName, n)))
                .filter((x): x is CalibratedBone => Boolean(x));
            rig = {
              hip: hipCb,
              spineLow: capS('spineLow'),
              spineMid: capS('spineMid'),
              chest: capS('chest'),
              neck: capS('neck'),
              head: capS('head'),
              shoulderL: capS('shoulderL'),
              upperArmL: capS('upperArmL'),
              forearmL: capS('forearmL'),
              handL: capS('handL'),
              shoulderR: capS('shoulderR'),
              upperArmR: capS('upperArmR'),
              forearmR: capS('forearmR'),
              handR: capS('handR'),
              thighL: capS('thighL'),
              shinL: capS('shinL'),
              footL: capS('footL'),
              thighR: capS('thighR'),
              shinR: capS('shinR'),
              footR: capS('footR'),
              hairL: isNezikoRig
                ? hairCaps(['Hair_L.001_017', 'Hair_L.002_018'], false)
                : hairCaps(genericRig?.hairL || [], true),
              hairR: isNezikoRig
                ? hairCaps(['Hair_R.001_025', 'Hair_R.002_026'], false)
                : hairCaps(genericRig?.hairR || [], true),
              hipUpLocal,
              hipDropScale,
            };
            model.traverse((obj) => {
              if ((obj as THREE.Bone).isBone) {
                const b = obj as THREE.Bone;
                restSnapshot.push({
                  bone: b,
                  pos: b.position.clone(),
                  quat: b.quaternion.clone(),
                  scale: b.scale.clone(),
                });
              }
            });
          } else if (!hasDynamicClip) {
            // Calibrate asymmetric rest arms from T-pose into natural symmetric relaxed posture
            const uL = bonesByName.get('DEF-upper_arm.L_0217');
            const fL = bonesByName.get('DEF-forearm.L_0219');
````

#### Edit B26 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx
            usableMorphTargets: Array.from(usableMorphTargetsSet),
            ignoredDummyMorphTargets,
          });
        })
````

**REPLACE WITH:**

````tsx
            usableMorphTargets: Array.from(usableMorphTargetsSet),
            ignoredDummyMorphTargets,
            sitClip: hybridClips && bucketActions.has('sit'),
          });
        })
````

### `src/components/P2PBuddyChitanda.tsx` (6 edits)

#### Edit B27 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
import { playBuddySfx } from '../lib/buddySfx.ts';
import { shouldYieldToScroll } from '../lib/perf.ts';
import { useCalls } from '../context/CallContext.tsx';
import {
````

**REPLACE WITH:**

````tsx
import { playBuddySfx } from '../lib/buddySfx.ts';
import { shouldYieldToScroll } from '../lib/perf.ts';
import { DEFAULT_BUDDY_MODEL_URL, useSelectedBuddyModelUrl } from '../lib/buddyModels.ts';
import { useCalls } from '../context/CallContext.tsx';
import {
````

#### Edit B28 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx

const LazyChitandaGlbMate = lazy(() => import('./ChitandaGlbMate.tsx'));

class GlbErrorBoundary extends Component<
````

**REPLACE WITH:**

````tsx

const LazyChitandaGlbMate = lazy(() => import('./ChitandaGlbMate.tsx'));
// Desktop-mate engine: one shared animation library drives every VRM / humanoid GLB model.
const LazyMateBuddy3D = lazy(() => import('./MateBuddy3D.tsx'));

class GlbErrorBoundary extends Component<
````

#### Edit B29 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
  const glb3DRef = useRef<BuddyMateHandle | null>(null);
  const [glbStatus, setGlbStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  const [speech, setSpeech] = useState<string | null>(null);
````

**REPLACE WITH:**

````tsx
  const glb3DRef = useRef<BuddyMateHandle | null>(null);
  const [glbStatus, setGlbStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  // Selected buddy model (Nezuko by default). If an extra model fails to load, fall back to Nezuko.
  const selectedModelUrl = useSelectedBuddyModelUrl(adminEnabled);
  const [failedModelUrl, setFailedModelUrl] = useState<string | null>(null);
  const activeModelUrl =
    failedModelUrl && failedModelUrl === selectedModelUrl ? DEFAULT_BUDDY_MODEL_URL : selectedModelUrl;
  const prevModelUrlRef = useRef(activeModelUrl);
  useEffect(() => {
    if (prevModelUrlRef.current !== activeModelUrl) {
      prevModelUrlRef.current = activeModelUrl;
      setGlbStatus('loading');
    }
  }, [activeModelUrl]);
  // Models that sit with their own Sit clip rest ON the message box (seat line = input top).
  const sitClipSeatRef = useRef(false);
  // Seat height inside the sprite while sitting on the message box (mate engine reports it).
  const sitSeatRatioRef = useRef(0.94);
  // Models the mate engine could not drive (no humanoid skeleton) use the legacy renderer.
  const [legacyModelUrl, setLegacyModelUrl] = useState<string | null>(null);
  const handleMateFailure = useCallback(() => {
    setLegacyModelUrl(activeModelUrl);
  }, [activeModelUrl]);
  const handleModelFailure = useCallback(() => {
    if (activeModelUrl !== DEFAULT_BUDDY_MODEL_URL) {
      setFailedModelUrl(activeModelUrl);
      setGlbStatus('loading');
    } else {
      setGlbStatus('error');
    }
  }, [activeModelUrl]);

  const [speech, setSpeech] = useState<string | null>(null);
````

#### Edit B30 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx

    const s = simRef.current;
    const seatYInContainer = 0.74 * s.spriteH;
    const perchY = Math.max(52, barRect.top - seatYInContainer + 2);
    const safeMinX = Math.max(barRect.left + 96, inputRect.left + 32);
    const safeMaxX = Math.max(safeMinX + 4, inputRect.right - s.spriteW * 0.85);
````

**REPLACE WITH:**

````tsx

    const s = simRef.current;
    // Own Sit clip (Nezuko): she sits ON the message box itself — her seat (≈94% of the sprite
    // height, the model's floor line) rests on the input's top edge, legs in front of the box.
    // Procedural ledge sit (models without a Sit clip): legs dangle over the composer bar edge.
    const sitOnInput = sitClipSeatRef.current;
    const seatYInContainer = (sitOnInput ? sitSeatRatioRef.current : 0.74) * s.spriteH;
    const seatLine = sitOnInput ? inputRect.top + 3 : barRect.top + 2;
    const perchY = Math.max(52, seatLine - seatYInContainer);
    const safeMinX = Math.max(barRect.left + 96, inputRect.left + 32);
    const safeMaxX = Math.max(safeMinX + 4, inputRect.right - s.spriteW * 0.85);
````

#### Edit B31 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx

        {glbStatus !== 'error' && (
          <GlbErrorBoundary onError={() => setGlbStatus('error')}>
            <Suspense fallback={null}>
              <div
````

**REPLACE WITH:**

````tsx

        {glbStatus !== 'error' && (
          <GlbErrorBoundary key={activeModelUrl} onError={handleModelFailure}>
            <Suspense fallback={null}>
              <div
````

#### Edit B32 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
                }
              >
                <LazyChitandaGlbMate
                  ref={glb3DRef}
                  modelUrl="/buddy/Chibi_catgirl.glb"
                  paused={!isVisible}
                  onReady={() => setGlbStatus('ready')}
                  onFallbackRequired={() => setGlbStatus('error')}
                />
              </div>
            </Suspense>
````

**REPLACE WITH:**

````tsx
                }
              >
                {legacyModelUrl === activeModelUrl ? (
                  <LazyChitandaGlbMate
                    key={`legacy:${activeModelUrl}`}
                    ref={glb3DRef}
                    modelUrl={activeModelUrl}
                    paused={!isVisible}
                    onReady={(report) => {
                      sitClipSeatRef.current = Boolean(report.sitClip);
                      sitSeatRatioRef.current = 0.94;
                      composerGeoCacheRef.current.at = 0;
                      setGlbStatus('ready');
                    }}
                    onFallbackRequired={handleModelFailure}
                  />
                ) : (
                  <LazyMateBuddy3D
                    key={`mate:${activeModelUrl}`}
                    ref={glb3DRef}
                    modelUrl={activeModelUrl}
                    paused={!isVisible}
                    onReady={(report) => {
                      sitClipSeatRef.current = Boolean(report.sitClip);
                      sitSeatRatioRef.current = report.seatRatio ?? 0.94;
                      composerGeoCacheRef.current.at = 0;
                      setGlbStatus('ready');
                    }}
                    onFallbackRequired={handleMateFailure}
                  />
                )}
              </div>
            </Suspense>
````

### `src/components/IosSettingsSheet.tsx` (6 edits)

#### Edit B33 — `src/components/IosSettingsSheet.tsx`

**FIND:**

````tsx
  Eye,
  EyeOff,
  Info,
  LogOut,
````

**REPLACE WITH:**

````tsx
  Eye,
  EyeOff,
  Gift,
  Info,
  LogOut,
````

#### Edit B34 — `src/components/IosSettingsSheet.tsx`

**FIND:**

````tsx
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';

interface IosSettingsSheetProps {
````

**REPLACE WITH:**

````tsx
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';
import { BuddyModelsSheet } from './BuddyModelsSheet.tsx';
import { useSelectedBuddyModelName } from '../lib/buddyModels.ts';

interface IosSettingsSheetProps {
````

#### Edit B35 — `src/components/IosSettingsSheet.tsx`

**FIND:**

````tsx
  const activityLabel = (freq: BuddyAnimationFrequency) =>
    freq === 'normal' ? 'Medium' : freq === 'lively' ? 'Lively' : 'Low';

  return (
````

**REPLACE WITH:**

````tsx
  const activityLabel = (freq: BuddyAnimationFrequency) =>
    freq === 'normal' ? 'Medium' : freq === 'lively' ? 'Lively' : 'Low';

  // Buddy Model picker + Redeem Code (Nezuko is free for everyone).
  const [buddyModelsOpen, setBuddyModelsOpen] = useState<false | 'models' | 'redeem'>(false);
  const buddyModelName = useSelectedBuddyModelName();
  useEffect(() => {
    if (!open) setBuddyModelsOpen(false);
  }, [open]);

  return (
````

#### Edit B36 — `src/components/IosSettingsSheet.tsx`

**FIND:**

````tsx

              {/* P2P Buddy – Miko */}
              {buddyFeatureEnabled && matches('buddy miko 3d companion mate sound activity') && (
                <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                  <button
````

**REPLACE WITH:**

````tsx

              {/* P2P Buddy – Miko */}
              {buddyFeatureEnabled && matches('buddy miko 3d companion mate sound activity model redeem code nezuko unlock') && (
                <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
                  <button
````

#### Edit B37 — `src/components/IosSettingsSheet.tsx`

**FIND:**

````tsx
                    </>
                  )}
                </div>
              )}
````

**REPLACE WITH:**

````tsx
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => setBuddyModelsOpen('models')}
                    className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[46px]"
                  >
                    <span className="flex items-center gap-3 text-sm">
                      <Sparkles className="w-4 h-4 text-[#21C063]" />
                      Buddy Model
                    </span>
                    <span className="flex items-center gap-1 text-xs font-medium text-[#1DA855] dark:text-[#25D366]">
                      {buddyModelName}
                      <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setBuddyModelsOpen('redeem')}
                    className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[46px]"
                  >
                    <span className="flex items-center gap-3 text-sm">
                      <Gift className="w-4 h-4 text-[#21C063]" />
                      Redeem Code
                    </span>
                    <ChevronRight className="w-4 h-4 text-slate-400 dark:text-zinc-500" />
                  </button>
                </div>
              )}
````

#### Edit B38 — `src/components/IosSettingsSheet.tsx`

**FIND:**

````tsx
            </div>
          </motion.div>
        </motion.div>
      )}
````

**REPLACE WITH:**

````tsx
            </div>
          </motion.div>
          <BuddyModelsSheet
            open={Boolean(buddyModelsOpen)}
            focusRedeem={buddyModelsOpen === 'redeem'}
            onClose={() => setBuddyModelsOpen(false)}
          />
        </motion.div>
      )}
````

### `src/pages/AdminDashboardPage.tsx` (4 edits)

#### Edit B39 — `src/pages/AdminDashboardPage.tsx`

**FIND:**

````tsx
import { AdminAppReleasesTab } from '../components/AdminAppReleasesTab.tsx';
import { AdminExclusivesTab } from '../components/AdminExclusivesTab.tsx';
import { AdminTranslateCodesTab } from '../components/AdminTranslateCodesTab.tsx';
import { AdminTranslationEnginesTab } from '../components/AdminTranslationEnginesTab.tsx';
````

**REPLACE WITH:**

````tsx
import { AdminAppReleasesTab } from '../components/AdminAppReleasesTab.tsx';
import { AdminExclusivesTab } from '../components/AdminExclusivesTab.tsx';
import { AdminBuddyModelsTab } from '../components/AdminBuddyModelsTab.tsx';
import { AdminTranslateCodesTab } from '../components/AdminTranslateCodesTab.tsx';
import { AdminTranslationEnginesTab } from '../components/AdminTranslationEnginesTab.tsx';
````

#### Edit B40 — `src/pages/AdminDashboardPage.tsx`

**FIND:**

````tsx
  | 'realtime'
  | 'exclusives'
  | 'translate'
  | 'engines'
````

**REPLACE WITH:**

````tsx
  | 'realtime'
  | 'exclusives'
  | 'buddies'
  | 'translate'
  | 'engines'
````

#### Edit B41 — `src/pages/AdminDashboardPage.tsx`

**FIND:**

````tsx
                { id: 'realtime', label: 'Realtime Messaging', icon: Wifi },
                { id: 'exclusives', label: 'P2P Exclusives', icon: Sparkles },
                { id: 'translate', label: 'AI Translate Codes', icon: BookOpen },
                { id: 'engines', label: 'Translation Engines', icon: Cpu },
````

**REPLACE WITH:**

````tsx
                { id: 'realtime', label: 'Realtime Messaging', icon: Wifi },
                { id: 'exclusives', label: 'P2P Exclusives', icon: Sparkles },
                { id: 'buddies', label: 'Buddy Models', icon: Sparkles },
                { id: 'translate', label: 'AI Translate Codes', icon: BookOpen },
                { id: 'engines', label: 'Translation Engines', icon: Cpu },
````

#### Edit B42 — `src/pages/AdminDashboardPage.tsx`

**FIND:**

````tsx

        {tab === 'exclusives' && <AdminExclusivesTab />}
        {tab === 'translate' && <AdminTranslateCodesTab />}
        {tab === 'engines' && <AdminTranslationEnginesTab onSwitchToApiKeys={() => setTab('apikeys')} />}
````

**REPLACE WITH:**

````tsx

        {tab === 'exclusives' && <AdminExclusivesTab />}
        {tab === 'buddies' && <AdminBuddyModelsTab />}
        {tab === 'translate' && <AdminTranslateCodesTab />}
        {tab === 'engines' && <AdminTranslationEnginesTab onSwitchToApiKeys={() => setTab('apikeys')} />}
````

---

## Part C — Check after applying

1. `npm run lint` and `npm run build` pass.
2. Open a chat: Nezuko (3D) idles with small variations, blinks, follows the pointer. Start typing → she walks/runs to the message box and **sits on top of it** (legs in front of the box); reactions (curious "?", emotions, wave) happen while she stays seated. Stop typing → she waves and hops down. Drag her → she dangles by the arms. Leave her alone → she yawns, then sleeps sitting. Check at phone width (< 640 px) and on desktop.
3. `GET /buddy/mate-clips.json` returns JSON (gzip, ≈ 240 KB). `GET /buddy/neziko.glb` returns the model.
4. Admin (`/khuljasimsim`) → **Buddy Models** → choose a `.vrm` or `.glb` → the message under the form shows the optimization result and "✓ … all shared animations will work" → Save. Then create a redeem code for it.
5. As a user: Settings → Redeem Code → enter the code → **Use** → the new buddy appears and does all the same animations (no per-model work). Wrong / expired / used-up codes show a clear error.
6. If a model fails to load, the buddy falls back automatically (mate engine → previous renderer → Nezuko).

## Notes for the admin

- Best results: VRoid Studio / VRM exports, or any humanoid GLB (Mixamo, Blender Rigify, Auto-Rig Pro, Unity humanoid exports). Files are optimized in your browser; the final file must be ≤ 12 MB (≈ 6–7 MB recommended).
- Models without a humanoid skeleton (props, animals, chibi meshes without bones) are rejected with a clear message before upload.
- Free / redistributable sample VRMs: VRoid AvatarSample A/B/C and the CC0 VRoid samples. A ready, optimized AvatarSample_B (6.6 MB) is here: https://www.dropbox.com/scl/fi/z2cx0z4jfcz2e3gp1l4ug/AvatarSample_B-opt.vrm?rlkey=tayzmmj42nzblae9nm636550q&dl=1
- Animation clips: Shapeweld free VRMA library (free for commercial use). Engine idea: Mate-Engine (shinyflvre/Mate-Engine, AGPL-3.0) — rewritten for the web.
