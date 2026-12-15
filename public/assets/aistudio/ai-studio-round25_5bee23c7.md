# P2P Chats — Round 25: "Mili" (Mio) cat-girl buddy gets Japanese voice lines

**Base commit:** `2c077ab` (Round 24 applied). Only ONE file changes: `server/buddyModels.ts`.

## What this round does

1. Adds a new built-in character voice pack **`mili-v1`** (22 Japanese anime-style lines) for the cat-girl buddy model uploaded as **"Mili"**. The model's original name is **"Mio - Anime Girl Character"** (by ridho.mnf), so the pack matches both names.
2. **The model's own animation gets a voice too.** The GLB contains one built-in clip named `Action` (13.3 s: wave → spin → cat-paw pose → idle → arms up). Line 21 of the pack uses the clip key `own:Action` and is a single 13.3 s track timed to the motion: "Yahhoo" (wave) → "Ei!" (spin) → "Nyaa" (cat paw) → "Ehehe" (idle) → "Yattaa!" (arms up).
3. The pack is attached automatically (same seed logic as the Rem / Nezuko / Honami packs) when ANY of these is true:
   - the model name contains `Mili`, `Mio`, `ミリ` or `ミオ` (whole word);
   - OR the GLB has a bone/node named `Mio…` (this model's armature node is `Mio_231`). This node-name check is new (`glbNodeRe`) because this GLB's meshes and materials have no names. The existing `glbRe` checks (mesh/material names) are unchanged.
4. Voice lines are added once per model (marker `buddy_voice_pack:mili-v1:<modelId>` in `platform_settings`). Admin can delete any line; it will not come back. The admin "Add built-in voice pack" list now also shows **"Mili / Mio (22 lines)"**, so the pack can be attached to any model by hand.

No new tables, no new columns, no schema change, no new dependency, no client change. The client already plays `own:<clip label>` voice lines when a model's own clip plays (wheel tap or perch clip), and existing voice rules still apply (one line at a time, silent during calls and while Miko is talking).

**Pack file** (downloaded by the server at runtime, verified by SHA-256 before use):
- URL: `https://www.dropbox.com/scl/fi/n0em5495nuqb8zdxcu0it/mili-voices-v1.json?rlkey=w3f2svav7kog1czr6rl4msvps&dl=1`
- SHA-256: `f15406326b5c53c3cdddcba7cfb5a2532292d1843c0f0d11207af539c3590482` (1,788,189 bytes)

**Voice source / license:** Koukaon Lab (soundeffect-lab.info), "Nichijou serifu — genki na onna no ko" set. Free including commercial use; credit not required; use inside an app is allowed. A source comment is included in the code.

**Line map (index → clip key → line):**
0–8 `tap` (にゃー, ごろごろごろ…, 呼んだかな？, はいは～い♪, えへへ…, じぃ～…, ありがと！, ウフフッ, ムニャムニャ…) · 9 `wave` やっほー · 10 `waveBoth` ハアーイ · 11 `bow` 初めまして · 12 `clap` やったね！ · 13 `laugh` あははははっ！ · 14 `bashful` キャー！やだー恥ずかし～！ · 15 `surprised` えーーーっ！？ · 16 `thinking` ん～？ · 17 `shrug` えっ？な、何のことかなあ · 18 `danceHipHop` ばんざーい！ · 19 `danceDisco` きゃはははっ！ · 20 `backflip` とー！ · 21 `own:Action` (timed track for the model's own "Action" animation).

## Rules for applying

- Apply ONLY the edits below, exactly as written. Do not refactor, rename, reformat or "improve" anything else.
- Do NOT touch `schema.ts`, the database, or any other file.
- Do NOT change the URL or SHA-256 values (a single changed character makes the pack fail verification).


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `server/buddyModels.ts`

**Edit 1** — in `server/buddyModels.ts` replace this block:

```ts
  nameRe: RegExp;
  /** Mesh / material names inside the GLB that mean this character (when it has another name). */
  glbRe?: RegExp;
  /** Also give the pack to the built-in default model (Nezuko). */
  builtin?: boolean;
  /** Line indexes from older uploads of this pack that are wrong and should be removed. */
```

with:

```ts
  nameRe: RegExp;
  /** Mesh / material names inside the GLB that mean this character (when it has another name). */
  glbRe?: RegExp;
  /** Bone / node names inside the GLB that mean this character (for models whose meshes have no names). */
  glbNodeRe?: RegExp;
  /** Also give the pack to the built-in default model (Nezuko). */
  builtin?: boolean;
  /** Line indexes from older uploads of this pack that are wrong and should be removed. */
```

**Edit 2** — in `server/buddyModels.ts` replace this block:

```ts
    sha256: '0ca9a55bebadfd96fd29045824ddca4495bfe8167ab5df194597478a373337f5',
    nameRe: /honami|ichinose|一之瀬|帆波/i,
  },
];

export function listBuiltinVoicePacks(): Array<{ id: string; label: string }> {
```

with:

```ts
    sha256: '0ca9a55bebadfd96fd29045824ddca4495bfe8167ab5df194597478a373337f5',
    nameRe: /honami|ichinose|一之瀬|帆波/i,
  },
  {
    // "Mio - Anime Girl Character" (cat girl) by ridho.mnf, uploaded here as "Mili".
    // Japanese lines: Koukaon Lab (soundeffect-lab.info) "genki na onna no ko" set,
    // free incl. commercial use, no credit required (https://soundeffect-lab.info/agreement/).
    // Line 21 ("own:Action") is timed to the model's own 13 s "Action" animation.
    id: 'mili-v1',
    label: 'Mili / Mio (22 lines)',
    url: 'https://www.dropbox.com/scl/fi/n0em5495nuqb8zdxcu0it/mili-voices-v1.json?rlkey=w3f2svav7kog1czr6rl4msvps&dl=1',
    sha256: 'f15406326b5c53c3cdddcba7cfb5a2532292d1843c0f0d11207af539c3590482',
    nameRe: /(^|[^a-z])mi(li|o)([^a-z]|$)|(^|[^ァ-ヶー])(ミリ|ミオ)([^ァ-ヶー]|$)/i,
    // Its meshes and materials have no names, but the armature node is "Mio_231".
    glbNodeRe: /^mio([_\s-]|$)/i,
  },
];

export function listBuiltinVoicePacks(): Array<{ id: string; label: string }> {
```

**Edit 3** — in `server/buddyModels.ts` replace this block:

```ts
let voiceSeedAgain = false;
const packBytes = new Map<string, Buffer>();
const glbNameCache = new Map<string, string[]>();

function kickDefaultVoiceSeed(force = false): void {
  if (voiceSeeding) {
```

with:

```ts
let voiceSeedAgain = false;
const packBytes = new Map<string, Buffer>();
const glbNameCache = new Map<string, string[]>();
const glbNodeCache = new Map<string, string[]>();

function kickDefaultVoiceSeed(force = false): void {
  if (voiceSeeding) {
```

**Edit 4** — in `server/buddyModels.ts` replace this block:

```ts
}

/** Mesh + material names of a model's GLB (read from the JSON chunk only). */
async function glbPartNames(r: BuddyModelRow): Promise<string[]> {
  const ck = `${r.id}@${r.version}`;
  const hit = glbNameCache.get(ck);
  if (hit) return hit;
  try {
    const file = await resolveModelFile(r);
    const fh = await fs.promises.open(file, 'r');
    let names: string[] = [];
    try {
      const head = Buffer.alloc(20);
      await fh.read(head, 0, 20, 0);
```

with:

```ts
}

/** Mesh + material names of a model's GLB (read from the JSON chunk only). */
async function glbPartNames(r: BuddyModelRow, nodes = false): Promise<string[]> {
  const ck = `${r.id}@${r.version}`;
  const hit = (nodes ? glbNodeCache : glbNameCache).get(ck);
  if (hit) return hit;
  try {
    const file = await resolveModelFile(r);
    const fh = await fs.promises.open(file, 'r');
    let names: string[] = [];
    let nodeNames: string[] = [];
    try {
      const head = Buffer.alloc(20);
      await fh.read(head, 0, 20, 0);
```

**Edit 5** — in `server/buddyModels.ts` replace this block:

```ts
      if (head.readUInt32LE(0) === 0x46546c67 && head.readUInt32LE(16) === 0x4e4f534a && len < 32 * 1024 * 1024) {
        const json = Buffer.alloc(len);
        await fh.read(json, 0, len, 20);
        const j = JSON.parse(json.toString('utf8')) as { meshes?: Array<{ name?: string }>; materials?: Array<{ name?: string }> };
        names = [...(j.meshes || []), ...(j.materials || [])].map((m) => String(m.name || '')).filter(Boolean);
      }
    } finally {
      await fh.close();
    }
    glbNameCache.set(ck, names);
    return names;
  } catch (err) {
    console.warn(`[buddy-voices] glb scan ${r.id}:`, err instanceof Error ? err.message : err);
    return [];
```

with:

```ts
      if (head.readUInt32LE(0) === 0x46546c67 && head.readUInt32LE(16) === 0x4e4f534a && len < 32 * 1024 * 1024) {
        const json = Buffer.alloc(len);
        await fh.read(json, 0, len, 20);
        const j = JSON.parse(json.toString('utf8')) as {
          meshes?: Array<{ name?: string }>;
          materials?: Array<{ name?: string }>;
          nodes?: Array<{ name?: string }>;
        };
        names = [...(j.meshes || []), ...(j.materials || [])].map((m) => String(m.name || '')).filter(Boolean);
        nodeNames = (j.nodes || []).map((m) => String(m.name || '')).filter(Boolean);
      }
    } finally {
      await fh.close();
    }
    glbNameCache.set(ck, names);
    glbNodeCache.set(ck, nodeNames);
    return nodes ? nodeNames : names;
  } catch (err) {
    console.warn(`[buddy-voices] glb scan ${r.id}:`, err instanceof Error ? err.message : err);
    return [];
```

**Edit 6** — in `server/buddyModels.ts` replace this block:

```ts
        const hit =
          !r0 ||
          pack.nameRe.test(r.name) ||
          (!!pack.glbRe && (await glbPartNames(r)).some((n) => pack.glbRe!.test(n)));
        if (!hit) continue;
        const added = await addPackToModel(pack, r.id);
        await writeSeedMarker(marker);
```

with:

```ts
        const hit =
          !r0 ||
          pack.nameRe.test(r.name) ||
          (!!pack.glbRe && (await glbPartNames(r)).some((n) => pack.glbRe!.test(n))) ||
          (!!pack.glbNodeRe && (await glbPartNames(r, true)).some((n) => pack.glbNodeRe!.test(n)));
        if (!hit) continue;
        const added = await addPackToModel(pack, r.id);
        await writeSeedMarker(marker);
```


---

## Checks after applying

1. `npx tsc --noEmit -p .` passes with no errors.
2. Server log after start (or after the first buddy request) shows, for the cat-girl model: `[buddy-voices] added 22 voice lines (mili-v1) to model <id>`.
3. Admin → Buddy → that model → Voices lists 22 "Mili — …" lines, including **"Mili — Action (Yahhoo, Ei!, Nyaa, Ehehe, Yattaa!)"** attached to the model's own **Action** clip.
4. Tapping the model's own **Action** animation in the wheel plays the timed Japanese track along with the motion. Other models (Rem, Nezuko, Honami, others) get NO Mili lines.
5. Existing models and voice lines are untouched (nothing is deleted).
