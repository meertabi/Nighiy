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
