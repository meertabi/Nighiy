# P2P Buddy — Round 8: Rem's voices, Nezuko's wrong line, catwalk "moonwalk" fix

Applies on top of Round 7 (final) — the current `main` (commit "feat(buddy): add voice lines for buddy models and animations").

## 1. Rem's voices now always arrive
Why they were missing: the server checked the models only in one run at a time. A model saved while a run was
still busy (e.g. Honami uploaded, then Rem right after) was skipped, and the next check came only 5 minutes later.
Also one failing pack could stop the others, and a name like "ChibiRem" was not recognised.
- A model saved during a busy run now gets a second run right after it. The automatic check runs every minute (was 5).
- Each pack runs on its own (one failing never stops the others). The pack download retries 3×.
- Rem is found by many more names ("Rem", "Chibi Rem", "ChibiRem", "Rem Maid", "chibi_rem", "Remu", "レム") or by
  the Rem parts inside `chibi_rem.glb`.
- The Rem pack is now `rem-v2` (12 lines), so an existing Rem model gets it fresh.
- When a model is deleted, its voice-pack markers are removed too. If the same model is uploaded again, its voices come back.
- **New: Admin → Buddy Models → (any model) → Animations → "Voice when tapped" → "Built-in voices: [Rem / Nezuko /
  Honami] → Add".** One click adds that character's real voice lines to ANY model (also brings back deleted lines).
  So even a model with an unknown name gets her voice.

## 2. Nezuko: the wrong line is removed
The line "Inosuke! Inoshike!" was Inosuke's voice, not Nezuko's. It is marked as retired in the Nezuko pack:
the server deletes it wherever it was added (SQLite + Cloud SQL) and never adds it again. Nezuko keeps 4 lines
("Okaeri, Inosuke!" on Wave, "Okaeri! Inosuke!", "Inosuke, okaeri!", "Onii-chan!").

## 3. Catwalk walk: no more moonwalking
The "Catwalk Walk" clip (and other walk clips like it) walks forward, **turns around** and walks back, then turns again.
The buddy plays walk clips in place while it moves itself across the screen, so after the turn the model faced
backwards while still moving forward — a moonwalk.
- New `trimTurnaround()` (in `mateClips.ts`): for walk-type clips (name has walk / jog / run / strut / march / stroll)
  it finds the first turn (hips facing more than 60° away from the start). It keeps only the forward part before the
  turn, cut at the two most similar poses so it loops smoothly. Catwalk: 15.2 s with two turns → a 2.3 s forward loop
  (two clean strides) that repeats.
- Picked in the circle, the catwalk still walks for its forward time (about 5 s, the clip just loops), and never turns
  around. Clips without a turn are not changed.
- Works for every model's own clip and for clips already shared with all models (it is applied when the clip is loaded).
  Nothing has to be re-shared.

No other files. Do NOT commit `.data/`.

Tested (fresh server, then a server with the old Round 7 state):
- The built-in Nezuko gets 4 lines. On a server that already had the old 5 lines, the Inosuke line is deleted
  by itself ("removed 1 old/wrong lines").
- Honami uploaded, and Rem uploaded 1 s later named "ChibiRem": both get their lines (14 + 12).
- `chibi_rem.glb` named "Mystery Maid" gets Rem's 12 lines (found by its parts). Takaoka plus "Built-in voices → Rem → Add"
  gets 12 lines. Deleting Rem and uploading it again gives the 12 lines again.
- Takaoka "Catwalk Walk" preview: she keeps facing forward the whole time (before, she turned around at about 6 s).
- `tsc` and `vite build` pass.

---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `server/buddyModels.ts`

**Edit 1** — in `server/buddyModels.ts` replace this block:

```ts
    codes,
    sharedClips,
    sharedClipsUrl: sharedClipsVersion() ? `/buddy/shared-clips.json?v=${sharedClipsVersion()}` : '',
    voices: listVoiceRows().map((r) => ({
      id: r.id,
      modelId: r.model_id,
```

with:

```ts
    codes,
    sharedClips,
    sharedClipsUrl: sharedClipsVersion() ? `/buddy/shared-clips.json?v=${sharedClipsVersion()}` : '',
    voicePacks: listBuiltinVoicePacks(),
    voices: listVoiceRows().map((r) => ({
      id: r.id,
      modelId: r.model_id,
```

**Edit 2** — in `server/buddyModels.ts` replace this block:

```ts
    await pgDb!.execute(sql`DELETE FROM buddy_anim_configs WHERE model_id = ${id}`);
    await pgDb!.execute(sql`DELETE FROM buddy_voices WHERE model_id = ${id}`);
  });
  return adminDone();
}

```

with:

```ts
    await pgDb!.execute(sql`DELETE FROM buddy_anim_configs WHERE model_id = ${id}`);
    await pgDb!.execute(sql`DELETE FROM buddy_voices WHERE model_id = ${id}`);
  });
  await clearSeedMarkers(id).catch(() => undefined);
  return adminDone();
}

```

**Edit 3** — in `server/buddyModels.ts` replace this block:

```ts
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
```

with:

```ts
// Built-in voice packs: the server adds a character's voice lines to her model by itself
// (once per model), so the admin does not have to upload them by hand.
//  - Rem (chibi_rem.glb): her confession on the "Confession" animation + tap lines.
//  - Honami Ichinose: confession / animation lines + tap lines.
//  - Nezuko (the built-in default buddy): tap lines.
// The pack is one JSON file ({ lines: [{ key, name, b64 }] }), checked against its SHA-256.
// Seeded lines are normal voice lines: the admin can preview / delete them; a deleted line is
// never added again (a marker per model is kept in platform_settings). The admin can also add a
// pack to any model by hand (Animations → Voice when tapped → Built-in voices).
// ---------------------------------------------------------------------------
interface VoicePack {
  id: string;
  /** Shown to the admin. */
  label: string;
  url: string;
  sha256: string;
  /** Model name that means this character. */
```

**Edit 4** — in `server/buddyModels.ts` replace this block:

```ts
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

```

with:

```ts
  glbRe?: RegExp;
  /** Also give the pack to the built-in default model (Nezuko). */
  builtin?: boolean;
  /** Line numbers (0-based, in the pack file) that must not be used — removed where they were added. */
  retired?: number[];
  /** Older pack id whose lines this pack replaces (they are removed when this one is added). */
  replaces?: { id: string; lines: number };
}

const VOICE_PACKS: VoicePack[] = [
  {
    id: 'rem-v2',
    label: 'Rem (12 lines)',
    url: 'https://www.dropbox.com/scl/fi/45u6lgk9koon0puf7kx72/rem-voices-v1.json?rlkey=xdvnkjxunvcng0ny344wsdr4z&dl=1',
    sha256: '84a8abfe0530fd096cfc6523fcc6506d0ab837c6cfa1e940b08753569368660b',
    // "Rem", "Chibi Rem", "ChibiRem", "Rem Maid", "chibi_rem", "Remu", "レム" …
    nameRe: /(^|[^a-z]|chibi|mini|maid)rem(u)?([^a-z]|$)|レム/i,
    glbRe: /^(m_)?rem([._\s-]|$)/i,
    replaces: { id: 'rem-v1', lines: 12 },
  },
  {
    // Built-in default model is Nezuko, so she gets her voice without any upload.
    id: 'nezuko-v1',
    label: 'Nezuko (4 lines)',
    url: 'https://www.dropbox.com/scl/fi/sldaqp1rdr1qqkj0zj41l/nezuko-voices-v1.json?rlkey=o3bsbqu3wvuaxxeh2kaa3rtw4&dl=1',
    sha256: '052736a97ca3581aaada231e29964f7f8fc48aff53c4c334721ed394208d825c',
    nameRe: /nezuko|neziko|ねず子|禰豆子/i,
    glbRe: /^neziko_/i,
    builtin: true,
    // Line 1 ("Inosuke! Inoshike!") is Inosuke's voice, not Nezuko's.
    retired: [1],
  },
  {
    // Honami's GLB uses generic VRoid part names, so only the model name can tell.
    id: 'honami-v1',
    label: 'Honami Ichinose (14 lines)',
    url: 'https://www.dropbox.com/scl/fi/7c7xlbcrjhi2cmg7y8609/honami-voices-v1.json?rlkey=5dpo69cojxjxb66jq5spi0tzq&dl=1',
    sha256: '0ca9a55bebadfd96fd29045824ddca4495bfe8167ab5df194597478a373337f5',
    nameRe: /honami|ichinose|一之瀬|帆波/i,
  },
];

/** Packs the admin can add to a model by hand. */
export function listBuiltinVoicePacks(): Array<{ id: string; label: string }> {
  return VOICE_PACKS.map((p) => ({ id: p.id, label: p.label }));
}

let voiceSeedAt = 0;
let voiceSeeding: Promise<void> | null = null;
let voiceSeedAgain = false;
const packBytes = new Map<string, Buffer>();
const glbNameCache = new Map<string, string[]>();

function kickDefaultVoiceSeed(force = false): void {
  if (voiceSeeding) {
    // A model was saved while a run is busy: run once more right after it (the new model is seen).
    if (force) voiceSeedAgain = true;
    return;
  }
  if (!force && Date.now() - voiceSeedAt < 60_000) return;
  voiceSeedAt = Date.now();
  voiceSeedAgain = false;
  voiceSeeding = seedDefaultVoices()
    .catch((err) => console.warn('[buddy-voices] voice pack:', err instanceof Error ? err.message : err))
    .finally(() => {
      voiceSeeding = null;
      if (voiceSeedAgain) kickDefaultVoiceSeed(true);
    });
}

```

**Edit 5** — in `server/buddyModels.ts` replace this block:

```ts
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
```

with:

```ts
    } finally {
      await fh.close();
    }
    glbNameCache.set(ck, names);
  } catch (err) {
    // Not cached: the file may simply not be on this server yet — try again next run.
    console.warn(`[buddy-voices] could not read the parts of model ${r.id}:`, err instanceof Error ? err.message : err);
  }
  return names;
}

async function loadVoicePack(pack: VoicePack): Promise<Array<{ key: string; name: string; buf: Buffer }>> {
  let raw = packBytes.get(pack.id);
  if (!raw) {
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 3 && !raw; attempt++) {
      try {
        const res = await fetch(pack.url, { redirect: 'follow', signal: AbortSignal.timeout(45_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        const sum = crypto.createHash('sha256').update(buf).digest('hex');
        if (sum !== pack.sha256) throw new Error('checksum mismatch');
        raw = buf;
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      }
    }
    if (!raw) throw new Error(`pack ${pack.id}: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
    packBytes.set(pack.id, raw);
  }
  const data = JSON.parse(raw.toString('utf8')) as { lines?: Array<{ key?: string; name?: string; b64?: string }> };
  // Keep the line numbers (ids depend on them) — unusable lines become null.
  return (data.lines || []).map((l) => {
    const buf = Buffer.from(String(l.b64 || ''), 'base64');
    const key = String(l.key || '');
    const ok = key && buf.length && buf.length <= MAX_VOICE_BYTES && sniffAudioMime(buf);
    return ok ? { key, name: String(l.name || 'Voice').slice(0, 60), buf } : { key: '', name: '', buf: Buffer.alloc(0) };
  });
}

function packLineId(packId: string, modelId: string, i: number): string {
  // Same id on every server instance → a line is never added twice.
  return `v${crypto.createHash('sha256').update(`${packId}:${modelId}:${i}`).digest('hex').slice(0, 12)}`;
}

async function seedMarkerSet(key: string): Promise<boolean> {
  if (db.prepare('SELECT 1 AS x FROM platform_settings WHERE key = ?').get(key)) return true;
  if (pgDb) {
    const rows = await pgSelect(`SELECT 1 AS x FROM platform_settings WHERE key = '${key.replace(/'/g, "''")}'`);
    return rows.length > 0;
  }
  return false;
}

async function writeSeedMarker(key: string): Promise<void> {
```

**Edit 6** — in `server/buddyModels.ts` replace this block:

```ts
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

with:

```ts
  }
}

/** Removes voice lines by id (this server + Cloud SQL). */
async function deleteVoiceIds(ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const del = db.prepare('DELETE FROM buddy_voices WHERE id = ?');
  let n = 0;
  for (const id of ids) n += Number(del.run(id).changes || 0);
  if (pgDb) {
    const list = ids.map((id) => `'${id.replace(/[^a-z0-9]/gi, '')}'`).join(',');
    await pgDb.execute(sql.raw(`DELETE FROM buddy_voices WHERE id IN (${list})`));
  }
  return n;
}

/** Retired lines of a pack and lines of the pack it replaces are removed from a model. */
async function cleanPackLines(pack: VoicePack, modelId: string, includeReplaced: boolean): Promise<void> {
  const ids = (pack.retired || []).map((i) => packLineId(pack.id, modelId, i));
  if (includeReplaced && pack.replaces) {
    for (let i = 0; i < pack.replaces.lines; i++) ids.push(packLineId(pack.replaces.id, modelId, i));
  }
  const n = await deleteVoiceIds(ids);
  if (n) console.log(`[buddy-voices] removed ${n} old/wrong lines (${pack.id}) from model ${modelId}`);
}

/** Adds the lines of one pack to one model (skips retired lines; never doubles a line). */
async function addPackToModel(pack: VoicePack, modelId: string): Promise<number> {
  const lines = await loadVoicePack(pack);
  await cleanPackLines(pack, modelId, true);
  const retired = new Set(pack.retired || []);
  const have = (db.prepare('SELECT COUNT(*) AS n FROM buddy_voices WHERE model_id = ?').get(modelId) as { n: number }).n;
  let room = MAX_VOICES_PER_MODEL - Number(have);
  const ins = db.prepare(
    `INSERT OR IGNORE INTO buddy_voices (id, model_id, clip_key, name, mime, data, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  let added = 0;
  for (let i = 0; i < lines.length && room > 0; i++) {
    const l = lines[i];
    if (retired.has(i) || !l.key) continue;
    const id = packLineId(pack.id, modelId, i);
    const mime = sniffAudioMime(l.buf) || 'audio/mpeg';
    const at = new Date(Date.now() + i).toISOString();
    const res = ins.run(id, modelId, l.key, l.name, mime, l.buf, l.buf.length, at);
    if (Number(res.changes || 0) > 0) {
      added++;
      room--;
    }
    if (pgDb) {
      await pgDb.execute(sql`INSERT INTO buddy_voices (id, model_id, clip_key, name, mime, data_b64, size_bytes, created_at)
        VALUES (${id}, ${modelId}, ${l.key}, ${l.name}, ${mime}, ${l.buf.toString('base64')}, ${l.buf.length}, ${at})
        ON CONFLICT (id) DO NOTHING`);
    }
  }
  return added;
}

async function seedDefaultVoices(): Promise<void> {
  const models = listModelRows();
  for (const pack of VOICE_PACKS) {
    // One pack failing (e.g. download) never stops the others.
    try {
      const targets: Array<BuddyModelRow | null> = [...(pack.builtin ? [null] : []), ...models];
      for (const r0 of targets) {
        const r = r0 || ({ id: BUILTIN_MODEL_ID, name: BUILTIN_MODEL.name } as BuddyModelRow);
        const marker = `buddy_voice_pack:${pack.id}:${r.id}`;
        if (await seedMarkerSet(marker)) {
          // Already added earlier: only make sure retired (wrong) lines are gone.
          if (pack.retired?.length) await cleanPackLines(pack, r.id, false);
          continue;
        }
        const hit =
          !r0 ||
          pack.nameRe.test(r.name) ||
          (!!pack.glbRe && (await glbPartNames(r)).some((n) => pack.glbRe!.test(n)));
        if (!hit) continue;
        const added = await addPackToModel(pack, r.id);
        await writeSeedMarker(marker);
        console.log(`[buddy-voices] added ${added} voice lines (${pack.id}) to model ${r.id}`);
      }
    } catch (err) {
      voiceSeedAt = Date.now() - 50_000; // retry in ~10 s
      console.warn(`[buddy-voices] ${pack.id}:`, err instanceof Error ? err.message : err);
    }
  }
}

/** Admin: add a built-in voice pack to any model by hand (lines deleted before come back). */
export async function adminAddBuiltinVoicePack(modelId: string, packId: string) {
  await ensureBuddyHydrated();
  const id = String(modelId || '');
  if (id !== BUILTIN_MODEL_ID && !db.prepare('SELECT 1 AS x FROM buddy_models WHERE id = ?').get(id)) {
    throw new Error('Model not found.');
  }
  const pack = VOICE_PACKS.find((p) => p.id === packId);
  if (!pack) throw new Error('Unknown voice pack.');
  const added = await addPackToModel(pack, id);
  await writeSeedMarker(`buddy_voice_pack:${pack.id}:${id}`);
  console.log(`[buddy-voices] admin added ${added} voice lines (${pack.id}) to model ${id}`);
  return adminDone();
}

/** A deleted model forgets its pack markers, so the same model uploaded again gets its voice again. */
async function clearSeedMarkers(modelId: string): Promise<void> {
  const like = `buddy_voice_pack:%:${modelId}`;
  db.prepare('DELETE FROM platform_settings WHERE key LIKE ?').run(like);
  if (pgDb) await pgDb.execute(sql`DELETE FROM platform_settings WHERE key LIKE ${like}`);
}
```


### File: `server/routes.ts`

**Edit 7** — in `server/routes.ts` replace this block:

```ts
  flushBuddyCloudWrites,
  adminAddBuddyVoice,
  adminDeleteBuddyVoice,
} from './buddyModels.ts';
import { isUserOnline, onlineUserIds, sendToUser } from './ws.ts';
import {
```

with:

```ts
  flushBuddyCloudWrites,
  adminAddBuddyVoice,
  adminDeleteBuddyVoice,
  adminAddBuiltinVoicePack,
} from './buddyModels.ts';
import { isUserOnline, onlineUserIds, sendToUser } from './ws.ts';
import {
```

**Edit 8** — in `server/routes.ts` replace this block:

```ts
    }
  );

  router.delete('/khuljasimsim/buddy-voices/:id', requireAdmin, async (req: AuthedRequest, res) => {
    try {
      res.json(await adminDeleteBuddyVoice(String(req.params.id || '')));
```

with:

```ts
    }
  );

  // Add one of the built-in character voice packs (Rem / Nezuko / Honami) to a model by hand.
  router.post('/khuljasimsim/buddy-models/:id/voice-pack', requireAdmin, async (req: AuthedRequest, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      res.json(await adminAddBuiltinVoicePack(String(req.params.id || ''), String(body.pack || '')));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to add the voice pack.' });
    }
  });

  router.delete('/khuljasimsim/buddy-voices/:id', requireAdmin, async (req: AuthedRequest, res) => {
    try {
      res.json(await adminDeleteBuddyVoice(String(req.params.id || '')));
```


### File: `src/components/AdminBuddyAnimationsPanel.tsx`

**Edit 9** — in `src/components/AdminBuddyAnimationsPanel.tsx` replace this block:

```ts
 *    (e.g. Takaoka's Run as Nezuko's running) — it is shared automatically.
 * Changes are kept as a draft until the admin presses ✓ Save.
 */
export function AdminBuddyAnimationsPanel<T>({
  modelId,
  modelUrl,
```

with:

```ts
 *    (e.g. Takaoka's Run as Nezuko's running) — it is shared automatically.
 * Changes are kept as a draft until the admin presses ✓ Save.
 */
/** A built-in character voice pack the server has (admin list). */
export interface AdminVoicePack {
  id: string;
  label: string;
}

/**
 * Adds a built-in character voice pack (real voice lines of Rem / Nezuko / Honami) to this model in
 * one click — for a model the server did not recognise by its name, or to bring deleted lines back.
 */
function BuiltinVoicePacks<T>({ modelId, packs, onData }: { modelId: string; packs: AdminVoicePack[]; onData: (next: T) => void }) {
  const { showToast } = useToast();
  const [pack, setPack] = useState(packs[0]?.id || '');
  const [busy, setBusy] = useState(false);
  const addPack = async () => {
    if (!pack) return;
    setBusy(true);
    try {
      onData(
        await adminApiRequest<T>(`/khuljasimsim/buddy-models/${encodeURIComponent(modelId)}/voice-pack`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pack }),
        })
      );
      showToast('Character voices added.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to add the voices.', 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px]" data-voice-packs>
      <span className="text-slate-500">Built-in voices:</span>
      <select
        className="h-7 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B141A] text-[11px] text-slate-800 dark:text-slate-100"
        value={pack}
        onChange={(e) => setPack(e.target.value)}
      >
        {packs.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
      </select>
      <button type="button" className={btnGhost} disabled={busy || !pack} onClick={() => void addPack()} title="Add these real character voice lines to this model">
        <Plus className="w-3 h-3" /> {busy ? 'Adding…' : 'Add'}
      </button>
    </div>
  );
}

export function AdminBuddyAnimationsPanel<T>({
  modelId,
  modelUrl,
```

**Edit 10** — in `src/components/AdminBuddyAnimationsPanel.tsx` replace this block:

```ts
  sharedClipsUrl,
  otherModels = [],
  voices = [],
  onData,
}: {
  modelId: string;
```

with:

```ts
  sharedClipsUrl,
  otherModels = [],
  voices = [],
  voicePacks = [],
  onData,
}: {
  modelId: string;
```

**Edit 11** — in `src/components/AdminBuddyAnimationsPanel.tsx` replace this block:

```ts
  otherModels?: AdminOtherModel[];
  /** Voice lines of THIS model. */
  voices?: AdminBuddyVoice[];
  onData: (next: T) => void;
}) {
  const { showToast } = useToast();
```

with:

```ts
  otherModels?: AdminOtherModel[];
  /** Voice lines of THIS model. */
  voices?: AdminBuddyVoice[];
  /** Built-in character voice packs (Rem / Nezuko / Honami) that can be added by hand. */
  voicePacks?: AdminVoicePack[];
  onData: (next: T) => void;
}) {
  const { showToast } = useToast();
```

**Edit 12** — in `src/components/AdminBuddyAnimationsPanel.tsx` replace this block:

```ts
              <b>🎤 Voice</b> next to that animation — it plays when the user picks it in the circle.
            </p>
            <VoiceLines<T> modelId={modelId} voiceKey={TAP_KEY} voices={voices} onData={onData} />
          </div>
        )}
        {(['own', 'shared', 'base'] as const).map((src) => {
```

with:

```ts
              <b>🎤 Voice</b> next to that animation — it plays when the user picks it in the circle.
            </p>
            <VoiceLines<T> modelId={modelId} voiceKey={TAP_KEY} voices={voices} onData={onData} />
            {voicePacks.length > 0 && <BuiltinVoicePacks<T> modelId={modelId} packs={voicePacks} onData={onData} />}
          </div>
        )}
        {(['own', 'shared', 'base'] as const).map((src) => {
```


### File: `src/components/AdminBuddyModelsTab.tsx`

**Edit 13** — in `src/components/AdminBuddyModelsTab.tsx` replace this block:

```ts
  AdminSharedClipsList,
  type AdminBuddyVoice,
  type AdminSharedClip,
} from './AdminBuddyAnimationsPanel.tsx';
import type { BuddyAnimConfig } from '../lib/mate/mateClips.ts';

```

with:

```ts
  AdminSharedClipsList,
  type AdminBuddyVoice,
  type AdminSharedClip,
  type AdminVoicePack,
} from './AdminBuddyAnimationsPanel.tsx';
import type { BuddyAnimConfig } from '../lib/mate/mateClips.ts';

```

**Edit 14** — in `src/components/AdminBuddyModelsTab.tsx` replace this block:

```ts
  sharedClips?: AdminSharedClip[];
  sharedClipsUrl?: string;
  voices?: AdminBuddyVoice[];
}

function fmtSize(bytes: number): string {
```

with:

```ts
  sharedClips?: AdminSharedClip[];
  sharedClipsUrl?: string;
  voices?: AdminBuddyVoice[];
  voicePacks?: AdminVoicePack[];
}

function fmtSize(bytes: number): string {
```

**Edit 15** — in `src/components/AdminBuddyModelsTab.tsx` replace this block:

```ts
                sharedClipsUrl={data?.sharedClipsUrl || ''}
                otherModels={otherModelsFor('neziko')}
                voices={(data?.voices || []).filter((v) => v.modelId === 'neziko')}
                onData={setData}
              />
            </div>
```

with:

```ts
                sharedClipsUrl={data?.sharedClipsUrl || ''}
                otherModels={otherModelsFor('neziko')}
                voices={(data?.voices || []).filter((v) => v.modelId === 'neziko')}
                voicePacks={data?.voicePacks || []}
                onData={setData}
              />
            </div>
```

**Edit 16** — in `src/components/AdminBuddyModelsTab.tsx` replace this block:

```ts
                  sharedClipsUrl={data?.sharedClipsUrl || ''}
                  otherModels={otherModelsFor(m.id)}
                  voices={(data?.voices || []).filter((v) => v.modelId === m.id)}
                  onData={setData}
                />
              )}
```

with:

```ts
                  sharedClipsUrl={data?.sharedClipsUrl || ''}
                  otherModels={otherModelsFor(m.id)}
                  voices={(data?.voices || []).filter((v) => v.modelId === m.id)}
                  voicePacks={data?.voicePacks || []}
                  onData={setData}
                />
              )}
```


### File: `src/components/MateBuddy3D.tsx`

**Edit 17** — in `src/components/MateBuddy3D.tsx` replace this block:

```ts
  type BuddyAnimConfig,
  type MateClipData,
  type MateEmoteMeta,
} from '../lib/mate/mateClips.ts';
import { DEFAULT_BUDDY_POSE, type BadgeMode, type BuddyMateHandle, type BuddyPose } from '../types/buddy.ts';
import type { GlbModelReport } from './ChitandaGlbMate.tsx';
```

with:

```ts
  type BuddyAnimConfig,
  type MateClipData,
  type MateEmoteMeta,
  trimTurnaround,
  WALK_CLIP_RE,
} from '../lib/mate/mateClips.ts';
import { DEFAULT_BUDDY_POSE, type BadgeMode, type BuddyMateHandle, type BuddyPose } from '../types/buddy.ts';
import type { GlbModelReport } from './ChitandaGlbMate.tsx';
```

**Edit 18** — in `src/components/MateBuddy3D.tsx` replace this block:

```ts
        // Walk-style clips (catwalk, walks, jogs) move the buddy across the screen while playing;
        // everything else plays in place. In-place walk clips get a natural default speed.
        const moveFor = (name: string, moveH: number) => {
          if (!/walk|jog|run|strut|march|stroll/i.test(name) || /turn/i.test(name)) return 0;
          const mv = (moveH * hipsWorld) / VIS_H;
          return mv < 0.1 ? 0.3 : Math.min(0.6, Math.max(0.22, mv));
        };
```

with:

```ts
        // Walk-style clips (catwalk, walks, jogs) move the buddy across the screen while playing;
        // everything else plays in place. In-place walk clips get a natural default speed.
        const moveFor = (name: string, moveH: number) => {
          if (!WALK_CLIP_RE.test(name) || /turn/i.test(name)) return 0;
          const mv = (moveH * hipsWorld) / VIS_H;
          return mv < 0.1 ? 0.3 : Math.min(0.6, Math.max(0.22, mv));
        };
```

**Edit 19** — in `src/components/MateBuddy3D.tsx` replace this block:

```ts
              const mode = cfg.modes?.[key] || defaultEmoteMode(m.source, m.label);
              all.push({ ...m, key, mode: mode === 'off' ? 'off' : mode, random: mode === 'random' });
            };
            own.forEach((c) => {
              clipData!.set(c.data.id, c.data);
              add({
                id: c.data.id,
                label: c.name,
                duration: c.data.duration,
                seated: c.seated,
                move: moveFor(c.name, c.moveH),
                source: 'own',
```

with:

```ts
              const mode = cfg.modes?.[key] || defaultEmoteMode(m.source, m.label);
              all.push({ ...m, key, mode: mode === 'off' ? 'off' : mode, random: mode === 'random' });
            };
            // Walk clips that turn around inside are cut to their forward part (no moonwalk).
            const fixWalk = (name: string, d: MateClipData) => (WALK_CLIP_RE.test(name) ? trimTurnaround(d) : d);
            own.forEach((c) => {
              const d = fixWalk(c.name, c.data);
              clipData!.set(d.id, d);
              add({
                id: d.id,
                label: c.name,
                duration: Math.max(d.duration, d.walkFor || 0),
                seated: c.seated,
                move: moveFor(c.name, c.moveH),
                source: 'own',
```

**Edit 20** — in `src/components/MateBuddy3D.tsx` replace this block:

```ts
            shared.forEach(({ data, meta }) => {
              // The model that shared it already has this exact animation as its own.
              if (own.some((c) => c.name === meta.label && Math.abs(c.data.duration - meta.duration) < 0.06)) return;
              clipData!.set(data.id, data);
              const { moveH, ...rest } = meta;
              add({ ...rest, move: moveFor(rest.label, moveH) });
            });
            BASE_EMOTES.forEach(([id, label]) => {
              const d = clipData!.get(id);
```

with:

```ts
            shared.forEach(({ data, meta }) => {
              // The model that shared it already has this exact animation as its own.
              if (own.some((c) => c.name === meta.label && Math.abs(c.data.duration - meta.duration) < 0.06)) return;
              const d = fixWalk(meta.label, data);
              clipData!.set(d.id, d);
              const { moveH, ...rest } = meta;
              add({ ...rest, duration: Math.max(d.duration, d.walkFor || 0), move: moveFor(rest.label, moveH) });
            });
            BASE_EMOTES.forEach(([id, label]) => {
              const d = clipData!.get(id);
```


### File: `src/lib/mate/mateClips.ts`

**Edit 21** — in `src/lib/mate/mateClips.ts` replace this block:

```ts
  hips: { times: Float32Array; values: Float32Array } | null;
  /** Hips translation is relative (procedural clips): add to the model's own rest hips. */
  hipsRelative?: boolean;
}

function b64ToBytes(b64: string): Uint8Array {
```

with:

```ts
  hips: { times: Float32Array; values: Float32Array } | null;
  /** Hips translation is relative (procedural clips): add to the model's own rest hips. */
  hipsRelative?: boolean;
  /** Walk cut out of a clip that turned around: how long the original walked forward (s). It loops. */
  walkFor?: number;
}

/** Walk-style clip names (they move the buddy across the screen while playing). */
export const WALK_CLIP_RE = /walk|jog|run|strut|march|stroll/i;

const trimCache = new WeakMap<MateClipData, MateClipData>();

/**
 * Many walk clips (e.g. Mixamo "Catwalk Walk") walk forward, turn around, walk back and turn again.
 * The buddy plays walks in place while it moves itself, so after the turn the model faced backwards
 * while still moving forward (moonwalk). This keeps only the forward part before the first turn and
 * cuts it at the two most similar poses, so it loops smoothly. Clips without a turn are returned as is.
 */
export function trimTurnaround(data: MateClipData): MateClipData {
  const cached = trimCache.get(data);
  if (cached) return cached;
  let out = data;
  try {
    out = trimTurnaroundRaw(data);
  } catch {
    out = data;
  }
  trimCache.set(data, out);
  return out;
}

function trimTurnaroundRaw(data: MateClipData): MateClipData {
  const hipsRot = data.rotations.get('hips');
  if (!hipsRot) return data;
  const n = hipsRot.times.length;
  if (n < 12) return data;
  for (const tr of data.rotations.values()) if (tr.times.length !== n || tr.values.length !== n * 4) return data;
  if (data.hips && data.hips.times.length !== n) return data;
  // Facing (yaw) of the hips in every frame, unwrapped.
  const yaw = new Float32Array(n);
  const v = hipsRot.values;
  for (let i = 0; i < n; i++) {
    const x = v[i * 4], y = v[i * 4 + 1], z = v[i * 4 + 2], w = v[i * 4 + 3];
    let a = Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y));
    if (i > 0) {
      while (a - yaw[i - 1] > Math.PI) a -= 2 * Math.PI;
      while (a - yaw[i - 1] < -Math.PI) a += 2 * Math.PI;
    }
    yaw[i] = a;
  }
  const ref = yaw[0];
  let turn = -1;
  for (let i = 1; i < n; i++) {
    if (Math.abs(yaw[i] - ref) > (60 * Math.PI) / 180) {
      turn = i;
      break;
    }
  }
  if (turn < 0) return data;
  let s1 = turn;
  while (s1 > 0 && Math.abs(yaw[s1] - ref) > (25 * Math.PI) / 180) s1--;
  const dt = data.duration / (n - 1);
  const minLen = Math.max(4, Math.round(0.8 / dt));
  if (s1 < minLen + 1) return data;
  // Loop points: the two most alike poses (all bones + hips height) inside the forward part.
  const tracks = Array.from(data.rotations.values()).map((tr) => tr.values);
  const hv = data.hips?.values;
  let best = Infinity;
  let a0 = 0;
  let b0 = s1;
  for (let a = 0; a <= Math.floor(s1 * 0.5); a++) {
    for (let b = a + minLen; b <= s1; b++) {
      let cost = 0;
      for (const q of tracks) {
        const d = q[a * 4] * q[b * 4] + q[a * 4 + 1] * q[b * 4 + 1] + q[a * 4 + 2] * q[b * 4 + 2] + q[a * 4 + 3] * q[b * 4 + 3];
        cost += 1 - Math.abs(d);
      }
      if (hv) cost += Math.abs(hv[a * 3 + 1] - hv[b * 3 + 1]) * 2;
      cost += (0.1 * (s1 - (b - a))) / s1; // prefer the longer piece when about as smooth
      if (cost < best) {
        best = cost;
        a0 = a;
        b0 = b;
      }
    }
  }
  const m = b0 - a0 + 1;
  const times = new Float32Array(m);
  for (let i = 0; i < m; i++) times[i] = i * dt;
  const rotations = new Map<VRMHumanBoneName, { times: Float32Array; values: Float32Array }>();
  data.rotations.forEach((tr, bone) => rotations.set(bone, { times, values: tr.values.slice(a0 * 4, (b0 + 1) * 4) }));
  const hips = data.hips ? { times, values: data.hips.values.slice(a0 * 3, (b0 + 1) * 3) } : null;
  return { ...data, duration: (m - 1) * dt, rotations, hips, walkFor: s1 * dt };
}

function b64ToBytes(b64: string): Uint8Array {
```


---

## Checks after applying
- `npm run lint` (tsc --noEmit) passes.
- `server/buddyModels.ts`: `VOICE_PACKS` has `rem-v2`, `nezuko-v1` (with `retired: [1]`), `honami-v1`. It exports
  `adminAddBuiltinVoicePack` and `listBuiltinVoicePacks`.
- `server/routes.ts` has POST `/khuljasimsim/buddy-models/:id/voice-pack`.
- `src/lib/mate/mateClips.ts` exports `trimTurnaround` and `WALK_CLIP_RE`. `MateBuddy3D.tsx` uses them.
- After publishing: open Admin → Buddy Models → Rem → Animations. Within about a minute the 12 Rem lines show. If not
  (e.g. her model has an unusual name), use "Built-in voices: Rem → Add".
