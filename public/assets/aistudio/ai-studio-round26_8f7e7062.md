# P2P Chats — Round 26: "Mili" (Mio) model does not appear in the Animations box — fix

**Base commit:** `c103df5` (Round 25 applied). Only TWO client files change: `src/lib/buddyRig.ts` and `src/lib/mate/mateAvatar.ts`. No server, database or schema change.

## The problem (found and reproduced)

The Mili / Mio GLB failed to load in the buddy 3D loader with the error `no_humanoid_rig`, so it never appeared in Admin → Buddy Models → Animations (neither its own panel nor "Animations of other models"), and it could not be shown as a buddy.

Cause: the model uses Blender **metarig** bone names without the `DEF-` prefix (exported from Sketchfab with index suffixes): `spine_209` (= hips), `spine.001_166` … `spine.006_75` (= head). There is no bone named "head" or "neck", so the rig detector found no head and rejected the model.

Two more problems showed up once it loaded:
1. **Long dark spikes from the sleeves** whenever the arms move: `hand.L` / `hand.R` hang from the IK control bones `forearmIK.L` / `forearmIK.R`, which also skin the sleeve cuffs. The loader correctly moved the hands under the forearms but left the IK bones behind on the chest, so the cuff vertices stretched back to the chest.
2. (Bonus, found while testing) Models saved **facing sideways** (shoulders along Z, e.g. the bundled `Chibi_catgirl.glb`) were shown in profile. They now turn to face the front.

## The fix

1. `buddyRig.ts`: new `detectMetarigSpine()` — maps `spine`→hips, `spine.001`→spine, `spine.002`→spineMid, `spine.003`→chest, `spine.004`→neck, `spine.006` (or `.005`)→head, ignoring a `DEF-` prefix and a trailing `_123` index. It is used **only when no head bone was found otherwise**, i.e. only for models that were rejected before. Models that already loaded are not affected.
2. `mateAvatar.ts` (flat-rig repair): when a humanoid bone is re-parented, its old parent control bone (e.g. `forearmIK.L`) is moved along under the new parent, but only if it no longer holds any humanoid bone.
3. `mateAvatar.ts` (facing): if the shoulders lie along Z, the model is turned by the exact angle so the left arm points to +X. The old 180° flip is unchanged for all other models.

## Verified (headless Chromium + WebGL, using these exact source files)

- Mili/Mio now loads, and its own clip **"Action"** (13.3 s) is extracted and plays exactly like in Blender: wave → spin → cat paw → arms up. No sleeve spikes.
- Shared clips play correctly on Mili: idle, walk, wave, danceHipHop, sitIdle, bashful.
- **Nezuko (built-in) is byte-for-byte the same as before**: the hash of every bone's world matrix after loading is identical with the old and new code, and her own clips (Run, Sit) are unchanged.
- `npx tsc --noEmit -p .` passes.

The Round 25 voice line `own:Action` now plays, because the "Action" clip can finally appear.

## Rules for applying

- Apply ONLY the edits below, exactly as written. Do not refactor, rename, reformat or "improve" anything else.
- Do NOT touch `schema.ts`, the server, the database or any other file.


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `src/lib/buddyRig.ts`

**Edit 1** — in `src/lib/buddyRig.ts` replace this block:

```ts
  };
}

export function detectHumanoidRig(bones: RigBoneInput[]): DetectedRig | null {
  const used = new Set<string>();
  const slots: Partial<Record<RigSlot, string>> = {};
```

with:

```ts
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
```

**Edit 2** — in `src/lib/buddyRig.ts` replace this block:

```ts
    slots[`foot${side}`] = pick(bones, M.foot, side, used);
  }

  const required: RigSlot[] = ['hip', 'head', 'upperArmL', 'upperArmR', 'forearmL', 'forearmR', 'thighL', 'thighR', 'shinL', 'shinR'];
  if (required.some((k) => !slots[k])) return null;

```

with:

```ts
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

```


### File: `src/lib/mate/mateAvatar.ts`

**Edit 3** — in `src/lib/mate/mateAvatar.ts` replace this block:

```ts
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
```

with:

```ts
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
```

**Edit 4** — in `src/lib/mate/mateAvatar.ts` replace this block:

```ts
    const la = node('upperArmL');
    const ra = node('upperArmR');
    if (la && ra) {
      const lx = la.getWorldPosition(new THREE.Vector3()).x;
      const rx = ra.getWorldPosition(new THREE.Vector3()).x;
      if (lx < rx) modelScene.rotation.y += Math.PI;
      holder.updateMatrixWorld(true);
    }

```

with:

```ts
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

```


---

## Checks after applying

1. `npx tsc --noEmit -p .` passes with no errors.
2. Admin → Buddy Models → Mili (or Mio) → **Animations**: the 3D preview shows the cat girl, and the list shows her own animation **"Action"** with its Japanese voice line attached.
3. Open the Animations panel of any OTHER model: under **"Animations of other models"**, Mili appears with **(1)** animation, "Action", which can be used or shared.
4. Mili as a buddy: no long dark spikes from the sleeves when she waves or raises her arms.
5. Nezuko and all previously working models look and move exactly as before.
