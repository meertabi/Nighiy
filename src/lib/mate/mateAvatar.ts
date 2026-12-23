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
import { isNativeAndroid } from '../nativeAndroid.ts';
import type { MateClipData } from './mateClips.ts';

export const MATE_TARGET_HEIGHT = 1.55;
const CACHE_STORAGE_NAME = 'p2p-buddy-glb-v1';

export function isAndroidWebViewEnv(): boolean {
  if (isNativeAndroid()) return true;
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /\bAndroid\b/i.test(ua) && (/\bwv\b|; wv\)/i.test(ua) || /Version\/\d+\.\d+/i.test(ua));
}

function shouldUseCompatTextureDecoder(): boolean {
  if (isAndroidWebViewEnv()) return true;
  if (typeof navigator === 'undefined') return false;
  if (/\bAndroid\b/i.test(navigator.userAgent || '')) return true;
  const nav = navigator as Navigator & { deviceMemory?: number };
  if (typeof nav.deviceMemory === 'number' && nav.deviceMemory > 0 && nav.deviceMemory <= 4) return true;
  return false;
}

function createDecodeLimiter(maxConcurrent: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  const next = () => {
    if (active >= maxConcurrent) return;
    const job = queue.shift();
    if (!job) return;
    active += 1;
    job();
  };
  return <T,>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const run = () => {
        Promise.resolve()
          .then(task)
          .then(resolve, reject)
          .finally(() => {
            active -= 1;
            next();
          });
      };
      queue.push(run);
      next();
    });
}

function decodeBlobToImageElement(blob: Blob, timeoutMs = 10000): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let revokeCurrent: (() => void) | undefined;
    const timer =
      typeof window !== 'undefined'
        ? window.setTimeout(() => {
            if (settled) return;
            settled = true;
            revokeCurrent?.();
            reject(new Error('image_decode_timeout'));
          }, timeoutMs)
        : 0;
    const done = (ok: boolean, imgOrErr: HTMLImageElement | Error) => {
      if (settled) return;
      settled = true;
      if (timer) window.clearTimeout(timer);
      revokeCurrent?.();
      revokeCurrent = undefined;
      if (ok) resolve(imgOrErr as HTMLImageElement);
      else reject(imgOrErr as Error);
    };

    const finishLoad = (src: string, revoke?: () => void) => {
      if (settled) {
        revoke?.();
        return;
      }
      revokeCurrent = revoke;
      const img = new Image();
      img.onload = () => done(true, img);
      img.onerror = () => done(false, new Error('image_decode_failed'));
      img.src = src;
    };

    if (typeof FileReader !== 'undefined') {
      try {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string' && reader.result) {
            finishLoad(reader.result);
          } else {
            const url = URL.createObjectURL(blob);
            finishLoad(url, () => URL.revokeObjectURL(url));
          }
        };
        reader.onerror = () => {
          const url = URL.createObjectURL(blob);
          finishLoad(url, () => URL.revokeObjectURL(url));
        };
        reader.readAsDataURL(blob);
        return;
      } catch {
        // fall through to object URL
      }
    }

    const url = URL.createObjectURL(blob);
    finishLoad(url, () => URL.revokeObjectURL(url));
  });
}

function downscaleImageIfNeeded(
  img: HTMLImageElement,
  maxDim: number
): HTMLImageElement | HTMLCanvasElement {
  const w = img.naturalWidth || img.width || 0;
  const h = img.naturalHeight || img.height || 0;
  if (!w || !h || (w <= maxDim && h <= maxDim) || typeof document === 'undefined') {
    return img;
  }
  const scale = maxDim / Math.max(w, h);
  const tw = Math.max(1, Math.round(w * scale));
  const th = Math.max(1, Math.round(h * scale));
  try {
    const canvas = document.createElement('canvas');
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext('2d');
    if (!ctx) return img;
    ctx.drawImage(img, 0, 0, tw, th);
    // Release the full-resolution source bitmap once copied into the smaller canvas.
    img.src = '';
    return canvas;
  } catch {
    return img;
  }
}

/**
 * Configures a GLTFLoader with Meshopt decompression readiness and Android WebView compatibility.
 * Three.js defaults to ImageBitmapLoader (using fetch('blob:...')), which can fail or spike VRAM
 * with high-res WebP textures in Android WebView; decoding bufferViews via data URLs and capping
 * oversized textures avoids broken textures and GPU context loss on multi-texture models.
 */
export async function prepareGltfLoader(loader: GLTFLoader): Promise<void> {
  if (MeshoptDecoder.supported !== false) {
    loader.setMeshoptDecoder(MeshoptDecoder);
    if (MeshoptDecoder.ready) {
      await MeshoptDecoder.ready.catch((err) => {
        console.warn('[mate-avatar] MeshoptDecoder init warning:', err instanceof Error ? err.message : err);
      });
    }
  }
  if (shouldUseCompatTextureDecoder()) {
    loader.register((parser) => ({
      name: 'P2P_WEBVIEW_TEXTURE_COMPAT',
      beforeRoot() {
        const p = parser as unknown as {
          json: {
            images?: Array<{ bufferView?: number; mimeType?: string; uri?: string; extras?: unknown }>;
          };
          sourceCache: Record<number, Promise<THREE.Texture> | undefined>;
          getDependency: (type: string, index: number) => Promise<ArrayBuffer>;
          loadImageSource: (sourceIndex: number, textureLoader: THREE.Loader) => Promise<THREE.Texture>;
          textureLoader?: THREE.Loader & { isImageBitmapLoader?: boolean };
          options: {
            manager?: THREE.LoadingManager;
            crossOrigin?: string;
            withCredentials?: boolean;
            requestHeader?: Record<string, string>;
          };
        };
        if (p.textureLoader?.isImageBitmapLoader) {
          const tl = new THREE.TextureLoader(p.options.manager);
          if (p.options.crossOrigin) tl.setCrossOrigin(p.options.crossOrigin);
          if (p.options.withCredentials) tl.setWithCredentials(true);
          if (p.options.requestHeader) tl.setRequestHeader(p.options.requestHeader);
          p.textureLoader = tl;
        }
        if (typeof document !== 'undefined' && typeof Image !== 'undefined' && typeof p.loadImageSource === 'function') {
          const origLoadImageSource = p.loadImageSource.bind(p);
          const imageCount = p.json.images?.length || 0;
          // Small buddy viewport (~120x156): cap texture size and limit parallel decodes on Android/low-RAM GPUs.
          const maxDim = imageCount >= 12 ? 256 : imageCount >= 4 ? 384 : 512;
          const runLimited = createDecodeLimiter(2);
          p.loadImageSource = (sourceIndex: number, textureLoader: THREE.Loader) => {
            if (p.sourceCache[sourceIndex] !== undefined) {
              return p.sourceCache[sourceIndex]!.then((tex) => tex.clone());
            }
            const sourceDef = p.json.images?.[sourceIndex];
            if (!sourceDef || sourceDef.bufferView === undefined) {
              return origLoadImageSource(sourceIndex, textureLoader);
            }
            const promise = runLimited(() =>
              p
                .getDependency('bufferView', sourceDef.bufferView!)
                .then((bufferView) => {
                  const blob = new Blob([bufferView], { type: sourceDef.mimeType || 'image/webp' });
                  return decodeBlobToImageElement(blob);
                })
                .then((img) => {
                  const surface = downscaleImageIfNeeded(img, maxDim);
                  const texture = new THREE.Texture(surface);
                  texture.generateMipmaps = false;
                  texture.minFilter = THREE.LinearFilter;
                  texture.magFilter = THREE.LinearFilter;
                  texture.anisotropy = 1;
                  texture.needsUpdate = true;
                  if (typeof sourceDef.extras === 'object' && sourceDef.extras !== null) {
                    Object.assign(texture.userData, sourceDef.extras);
                  }
                  texture.userData.mimeType = sourceDef.mimeType || '';
                  return texture;
                })
            ).catch(() => origLoadImageSource(sourceIndex, textureLoader));
            p.sourceCache[sourceIndex] = promise;
            return promise;
          };
        }
        return null;
      },
    }));
  }
}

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
      if (i % 15 === 14) await yieldToMain();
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

function isGlbBuffer(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 20) return false;
  return new DataView(buf).getUint32(0, true) === 0x46546c67; // "glTF"
}

function withCacheBust(url: string): string {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}_cb=${Date.now()}`;
}

async function fetchBufferCached(url: string): Promise<ArrayBuffer> {
  let cache: Cache | null = null;
  if (typeof caches !== 'undefined') {
    try {
      cache = await caches.open(CACHE_STORAGE_NAME);
      const hit = await cache.match(url);
      if (hit && hit.ok) {
        const buf = await hit.arrayBuffer();
        if (isGlbBuffer(buf)) return buf;
        await cache.delete(url).catch(() => undefined);
      }
    } catch {
      cache = null;
    }
  }
  const tryFetch = async (target: string, reload: boolean) => {
    const res = await fetch(target, {
      credentials: 'same-origin',
      ...(reload ? { cache: 'reload' as RequestCache } : {}),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${target}`);
    const cloned = cache ? res.clone() : null;
    const buf = await res.arrayBuffer();
    if (!isGlbBuffer(buf)) throw new Error(`Invalid GLB response fetching ${target}`);
    return { buf, cloned };
  };
  let result: { buf: ArrayBuffer; cloned: Response | null };
  try {
    result = await tryFetch(url, false);
  } catch {
    // Bypass any stale/poisoned Service Worker CacheFirst entry (common in existing APKs).
    result = await tryFetch(withCacheBust(url), true);
  }
  if (cache && result.cloned) {
    await cache.put(url, result.cloned).catch(() => undefined);
  }
  return result.buf;
}

async function parseGltf(buffer: ArrayBuffer): Promise<GLTF> {
  const loader = new GLTFLoader();
  await prepareGltfLoader(loader);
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
  let gltf: GLTF;
  try {
    gltf = await parseGltf(buffer);
  } catch (err) {
    if (!isBlob) avatarBufferCache.delete(url);
    throw err;
  }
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
  let ownSource: OwnClipSource | null = null;
  const embeddedAnims = (gltf.animations || []).filter((a) => a.tracks.length > 0);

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
    // Untouched copy of the original skeleton, used to sample the model's own animations later.
    const ghost = embeddedAnims.length ? buildGhostTree(modelScene) : null;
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
      // Control bones a limb used to hang from (e.g. Blender "forearmIK.L" holding "hand.L").
      const leftBehind: Array<[THREE.Object3D, THREE.Object3D]> = [];
      for (const [slot, parents] of parentOf) {
        const b = H(slot);
        const par = parents.map(H).find((x): x is THREE.Object3D => Boolean(x));
        if (b && par && !isAncestor(par, b) && !isAncestor(b, par)) {
          const old = b.parent;
          par.attach(b);
          flat = true;
          if (old && boneSet.has(old)) leftBehind.push([old, par]);
        }
      }
      // Such a control bone often also skins part of the mesh (sleeve cuff at the wrist). It is not
      // animated by the humanoid clips, so it must follow the limb or those vertices stay behind as
      // long spikes. Only bones that no longer hold any humanoid bone are moved.
      {
        const humansNow = Array.from(slotNode.values());
        for (const [old, par] of leftBehind) {
          if (humansNow.includes(old) || humansNow.some((h) => isAncestor(old, h))) continue;
          if (isAncestor(par, old)) continue;
          par.attach(old);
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
      const lp = la.getWorldPosition(new THREE.Vector3());
      const rp = ra.getWorldPosition(new THREE.Vector3());
      const dx = lp.x - rp.x;
      const dz = lp.z - rp.z;
      // Model saved facing sideways (shoulders along Z): turn it so the left arm points to +X.
      if (Math.abs(dz) > Math.abs(dx)) modelScene.rotation.y += Math.atan2(dz, dx);
      else if (lp.x < rp.x) modelScene.rotation.y += Math.PI;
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
    const ex = buildExpressionsFromMorphs(holder);
    expressions = ex.manager;
    morphNames = ex.names;
  }

  const optimizeCompatMaterials = shouldUseCompatTextureDecoder();
  const seenTex = new Set<THREE.Texture>();
  const simplifyTexture = (tex: THREE.Texture | null | undefined) => {
    if (!tex || seenTex.has(tex)) return;
    seenTex.add(tex);
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = 1;
    tex.needsUpdate = true;
  };
  const simplifyMaterial = (mat: THREE.Material): THREE.Material => {
    const anyMat = mat as THREE.Material & Record<string, unknown>;
    (['map', 'normalMap', 'emissiveMap', 'roughnessMap', 'metalnessMap', 'alphaMap', 'aoMap'] as const).forEach((k) => {
      const val = anyMat[k];
      if (val && typeof val === 'object' && (val as THREE.Texture).isTexture) {
        simplifyTexture(val as THREE.Texture);
      }
    });
    if ((mat as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) {
      const pm = mat as THREE.MeshPhysicalMaterial;
      const usesPhysicalFeatures =
        (pm.transmission || 0) > 0.01 ||
        (pm.clearcoat || 0) > 0.01 ||
        (pm.iridescence || 0) > 0.01 ||
        (pm.sheen || 0) > 0.01 ||
        (pm.anisotropy || 0) > 0.01;
      if (!usesPhysicalFeatures) {
        const std = new THREE.MeshStandardMaterial({
          name: pm.name,
          color: pm.color.clone(),
          map: pm.map,
          emissive: pm.emissive.clone(),
          emissiveIntensity: pm.emissiveIntensity,
          emissiveMap: pm.emissiveMap,
          roughness: pm.roughness,
          roughnessMap: pm.roughnessMap,
          metalness: pm.metalness,
          metalnessMap: pm.metalnessMap,
          normalMap: pm.normalMap,
          normalScale: pm.normalScale.clone(),
          alphaMap: pm.alphaMap,
          alphaTest: pm.alphaTest,
          aoMap: pm.aoMap,
          aoMapIntensity: pm.aoMapIntensity,
          envMapIntensity: pm.envMapIntensity,
          transparent: pm.transparent,
          opacity: pm.opacity,
          side: pm.side,
          depthWrite: pm.depthWrite,
          depthTest: pm.depthTest,
          vertexColors: pm.vertexColors,
          fog: pm.fog,
          toneMapped: pm.toneMapped,
        });
        std.userData = { ...pm.userData };
        pm.dispose();
        return std;
      }
    }
    return mat;
  };

  scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) {
      meshCount++;
      mesh.frustumCulled = false;
      if (optimizeCompatMaterials && mesh.material) {
        if (Array.isArray(mesh.material)) {
          mesh.material = mesh.material.map(simplifyMaterial);
        } else {
          mesh.material = simplifyMaterial(mesh.material);
        }
      }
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
