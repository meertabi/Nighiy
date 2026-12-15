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

/**
 * Blender metarig names without the DEF- prefix (e.g. Sketchfab exports: "spine_209",
 * "spine.001_166" … "spine.006_75"): "spine" is the hips and "spine.006" (or .005) is the head,
 * so there is no bone called "head" or "neck". Only used when no head was found otherwise.
 */
function detectMetarigSpine(bones: RigBoneInput[]): Partial<Record<RigSlot, string>> | null {
  const byName = new Map<string, string>();
  bones.forEach((b) => {
    const k = b.rawName.toLowerCase().replace(/^def-/, '').replace(/_\d+$/, '');
    if (!byName.has(k)) byName.set(k, b.rawName);
  });
  const g = (k: string) => byName.get(k);
  const head = g('spine.006') || g('spine.005');
  if (!g('spine') || !g('spine.001') || !g('spine.004') || !head) return null;
  return {
    hip: g('spine'),
    spineLow: g('spine.001'),
    spineMid: g('spine.002'),
    chest: g('spine.003'),
    neck: g('spine.004'),
    head,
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

  if (!slots.head) {
    const meta = detectMetarigSpine(bones);
    if (meta) {
      (['hip', 'spineLow', 'spineMid', 'chest', 'neck', 'head'] as RigSlot[]).forEach((k) => {
        if (meta[k]) slots[k] = meta[k];
      });
    }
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
