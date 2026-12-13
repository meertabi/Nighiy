# P2P Buddy — Round 6: uploaded buddy models must survive republishing

## The bug
Every time the app is republished, all buddy models uploaded in the admin panel (and the redeem codes,
animation settings and shared animations) disappear.

## Root cause (reproduced locally with Postgres)
Publishing syncs the Cloud SQL database to the Drizzle schema file `src/db/schema.ts`
(the same as `drizzle-kit push`). The buddy tables (`buddy_models`, `buddy_model_assets`,
`buddy_anim_configs`, `buddy_shared_clips`, `buddy_redeem_codes`, `buddy_code_redemptions`,
`buddy_user_models`) are created by `server/buddyModels.ts` with raw SQL but are **not listed in
`src/db/schema.ts`**, so every publish runs:

```
DROP TABLE "buddy_anim_configs" CASCADE;
DROP TABLE "buddy_models" CASCADE;
DROP TABLE "buddy_shared_clips" CASCADE;
DROP TABLE "buddy_model_assets" CASCADE;
DROP TABLE "buddy_redeem_codes" CASCADE;
DROP TABLE "buddy_user_models" CASCADE;
DROP TABLE "buddy_code_redemptions" CASCADE;
```

The container's local `.data` folder is also fresh after a publish, so nothing is left.

## The fix (3 files)
1. **`src/db/schema.ts`**: declare the 7 buddy tables with exactly the same columns, types,
   defaults and constraint names as the raw SQL. After this, a schema push says
   "No changes detected" and never drops them.
2. **`server/buddyModels.ts`**: Cloud SQL writes used to be fire-and-forget after the HTTP response.
   On Cloud Run the CPU is paused after the response, so a big model file could be lost. Now every
   admin action waits until its Cloud SQL writes have finished. If a write fails, the admin gets a
   clear error instead of a silent loss.
3. **`server/routes.ts`**:
   - User redeem/select also wait for their Cloud SQL write.
   - The 4 admin routes that had no try/catch now return a 400 JSON error.

No client/UI changes. Do NOT touch any other file. Do NOT commit `.data/`.

Tested:
- Upload a model, run a schema push ("No changes detected"), wipe `.data`, restart: the model,
  its GLB file and its codes are all still there.
- A forced Cloud SQL failure shows the error in the admin panel.
- `tsc --noEmit` and `vite build` pass.

> Note: models that were already dropped by earlier publishes cannot be recovered. After this fix is
> published, upload them once more and they will stay.

---

## Part A — exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `src/db/schema.ts`

**Edit 1** — in `src/db/schema.ts` replace this block:

```ts
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
```

with:

```ts
  integer,
  pgTable,
  primaryKey,
  real,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
```

**Edit 2** — in `src/db/schema.ts` replace this block:

```ts
  (table) => [primaryKey({ columns: [table.userId, table.day] })]
);


```

with:

```ts
  (table) => [primaryKey({ columns: [table.userId, table.day] })]
);

// ----------------------------------------------------------------------------
// P2P Buddy models (admin uploads, redeem codes, animation settings, shared clips).
// These tables MUST stay listed here: publishing syncs Cloud SQL to this schema file, and any
// table missing from it is dropped — that is what wiped the uploaded buddy models on every
// republish. Column types/defaults/constraint names match server/buddyModels.ts (ensurePgTables).
// ----------------------------------------------------------------------------
export const buddyModels = pgTable('buddy_models', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  source: text('source').notNull().default('upload'),
  sourceUrl: text('source_url'),
  sizeBytes: integer('size_bytes').notNull().default(0),
  version: text('version').notNull(),
  status: text('status').notNull().default('live'),
  isFree: integer('is_free').notNull().default(0),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  scale: real('scale').notNull().default(1),
  hiddenClips: text('hidden_clips').notNull().default('[]'),
});

export const buddyModelAssets = pgTable('buddy_model_assets', {
  id: text('id').primaryKey(),
  version: text('version').notNull(),
  dataB64: text('data_b64').notNull(),
});

export const buddyAnimConfigs = pgTable('buddy_anim_configs', {
  modelId: text('model_id').primaryKey(),
  config: text('config').notNull().default('{}'),
  updatedAt: text('updated_at').notNull(),
});

export const buddySharedClips = pgTable('buddy_shared_clips', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  sourceModelId: text('source_model_id').notNull().default(''),
  data: text('data').notNull(),
  sizeBytes: integer('size_bytes').notNull().default(0),
  enabled: integer('enabled').notNull().default(1),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const buddyRedeemCodes = pgTable('buddy_redeem_codes', {
  id: text('id').primaryKey(),
  code: text('code').notNull().unique('buddy_redeem_codes_code_key'),
  label: text('label').notNull().default(''),
  modelIds: text('model_ids').notNull(),
  maxUses: integer('max_uses').notNull().default(0),
  expiresAt: text('expires_at'),
  status: text('status').notNull().default('live'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const buddyCodeRedemptions = pgTable(
  'buddy_code_redemptions',
  {
    codeId: text('code_id').notNull(),
    userId: text('user_id').notNull(),
    redeemedAt: text('redeemed_at').notNull(),
  },
  (table) => [primaryKey({ name: 'buddy_code_redemptions_pkey', columns: [table.codeId, table.userId] })]
);

export const buddyUserModels = pgTable('buddy_user_models', {
  userId: text('user_id').primaryKey(),
  unlockedJson: text('unlocked_json').notNull().default('[]'),
  selectedModelId: text('selected_model_id'),
  updatedAt: text('updated_at').notNull(),
});
```


### File: `server/buddyModels.ts`

**Edit 3** — in `server/buddyModels.ts` replace this block:

```ts
/** Built /buddy/shared-clips.json pack (reset whenever shared animations change). */
let sharedPackCache: { version: string; json: Buffer; gz: Buffer } | null = null;

function cloudBg(task: () => Promise<unknown>): void {
  if (!pgDb) return;
  void task().catch((err) => {
    console.warn('[buddy-models] Cloud SQL write failed:', err instanceof Error ? err.message : err);
  });
}

async function ensurePgTables(): Promise<void> {
```

with:

```ts
/** Built /buddy/shared-clips.json pack (reset whenever shared animations change). */
let sharedPackCache: { version: string; json: Buffer; gz: Buffer } | null = null;

/**
 * Cloud SQL write-through. Writes start right away and are tracked: every admin action (and the
 * user's redeem / select) waits for them before answering. On Cloud Run the CPU is paused after a
 * response is sent, so un-awaited writes — especially the big model files — could be lost when the
 * app is republished; waiting keeps every uploaded model / code / setting safe in Cloud SQL.
 */
const pendingCloud = new Set<Promise<string | null>>();
function cloudBg(task: () => Promise<unknown>): void {
  if (!pgDb) return;
  const p: Promise<string | null> = task()
    .then(() => null)
    .catch((err) => {
      const cause = err instanceof Error ? (err as Error & { cause?: unknown }).cause : undefined;
      const msg = cause instanceof Error ? cause.message : err instanceof Error ? err.message : String(err);
      console.warn('[buddy-models] Cloud SQL write failed:', msg);
      return msg;
    });
  pendingCloud.add(p);
  void p.finally(() => pendingCloud.delete(p));
}

/** Waits for the pending Cloud SQL writes; returns their error messages (empty = all saved). */
export async function flushBuddyCloudWrites(): Promise<string[]> {
  const errors: string[] = [];
  while (pendingCloud.size) {
    const batch = [...pendingCloud];
    const res = await Promise.all(batch);
    batch.forEach((p) => pendingCloud.delete(p));
    res.forEach((m) => m && errors.push(m));
  }
  return errors;
}

/** End of every admin action: everything is in Cloud SQL, then the fresh admin list. */
async function adminDone() {
  const errors = await flushBuddyCloudWrites();
  if (errors.length) {
    throw new Error(
      `Saved on this server, but the Cloud SQL copy failed (${errors[0].slice(0, 160)}). ` +
        'It would be lost after republishing — please try again.'
    );
  }
  return adminListBuddy();
}

async function ensurePgTables(): Promise<void> {
```

**Edit 4** — in `server/buddyModels.ts` replace this block:

```ts
       updated_at = excluded.updated_at`
  ).run(id, name, description, source, sourceUrl, sizeBytes, version, status, isFree, sortOrder, scale, hiddenClips, existing?.created_at || now, now);
  pgUpsertModel(id);
  return adminListBuddy();
}

export async function adminDeleteBuddyModel(id: string) {
```

with:

```ts
       updated_at = excluded.updated_at`
  ).run(id, name, description, source, sourceUrl, sizeBytes, version, status, isFree, sortOrder, scale, hiddenClips, existing?.created_at || now, now);
  pgUpsertModel(id);
  return adminDone();
}

export async function adminDeleteBuddyModel(id: string) {
```

**Edit 5** — in `server/buddyModels.ts` replace this block:

```ts
    await pgDb!.execute(sql`DELETE FROM buddy_model_assets WHERE id = ${id}`);
    await pgDb!.execute(sql`DELETE FROM buddy_anim_configs WHERE model_id = ${id}`);
  });
  return adminListBuddy();
}

export async function adminCreateBuddyCode(input: {
```

with:

```ts
    await pgDb!.execute(sql`DELETE FROM buddy_model_assets WHERE id = ${id}`);
    await pgDb!.execute(sql`DELETE FROM buddy_anim_configs WHERE model_id = ${id}`);
  });
  return adminDone();
}

export async function adminCreateBuddyCode(input: {
```

**Edit 6** — in `server/buddyModels.ts` replace this block:

```ts
     VALUES (?, ?, ?, ?, ?, ?, 'live', ?, ?)`
  ).run(id, code, String(input.label || '').trim().slice(0, 60), JSON.stringify(modelIds), maxUses, expiresAt, now, now);
  pgUpsertCode(id);
  return adminListBuddy();
}

export async function adminUpdateBuddyCode(id: string, status: string) {
```

with:

```ts
     VALUES (?, ?, ?, ?, ?, ?, 'live', ?, ?)`
  ).run(id, code, String(input.label || '').trim().slice(0, 60), JSON.stringify(modelIds), maxUses, expiresAt, now, now);
  pgUpsertCode(id);
  return adminDone();
}

export async function adminUpdateBuddyCode(id: string, status: string) {
```

**Edit 7** — in `server/buddyModels.ts` replace this block:

```ts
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
```

with:

```ts
  const next = status === 'revoked' ? 'revoked' : 'live';
  db.prepare('UPDATE buddy_redeem_codes SET status = ?, updated_at = ? WHERE id = ?').run(next, nowIso(), id);
  pgUpsertCode(id);
  return adminDone();
}

export async function adminDeleteBuddyCode(id: string) {
  await ensureBuddyHydrated();
  db.prepare('DELETE FROM buddy_redeem_codes WHERE id = ?').run(id);
  cloudBg(() => pgDb!.execute(sql`DELETE FROM buddy_redeem_codes WHERE id = ${id}`));
  return adminDone();
}

// ---------------------------------------------------------------------------
```

**Edit 8** — in `server/buddyModels.ts` replace this block:

```ts
    pgDb!.execute(sql`INSERT INTO buddy_anim_configs (model_id, config, updated_at) VALUES (${id}, ${config}, ${now})
      ON CONFLICT (model_id) DO UPDATE SET config = EXCLUDED.config, updated_at = EXCLUDED.updated_at`)
  );
  return adminListBuddy();
}

// ---------------------------------------------------------------------------
```

with:

```ts
    pgDb!.execute(sql`INSERT INTO buddy_anim_configs (model_id, config, updated_at) VALUES (${id}, ${config}, ${now})
      ON CONFLICT (model_id) DO UPDATE SET config = EXCLUDED.config, updated_at = EXCLUDED.updated_at`)
  );
  return adminDone();
}

// ---------------------------------------------------------------------------
```

**Edit 9** — in `server/buddyModels.ts` replace this block:

```ts
  ).run(id, name, modelId, data, data.length, existing ? existing.sort_order : Number(maxSort.m || 0) + 1, existing?.created_at || now, now);
  sharedPackCache = null;
  pgUpsertSharedClip(id);
  return adminListBuddy();
}

export async function adminUpdateSharedClip(id: string, input: { name?: unknown; enabled?: unknown }) {
```

with:

```ts
  ).run(id, name, modelId, data, data.length, existing ? existing.sort_order : Number(maxSort.m || 0) + 1, existing?.created_at || now, now);
  sharedPackCache = null;
  pgUpsertSharedClip(id);
  return adminDone();
}

export async function adminUpdateSharedClip(id: string, input: { name?: unknown; enabled?: unknown }) {
```

**Edit 10** — in `server/buddyModels.ts` replace this block:

```ts
  );
  sharedPackCache = null;
  pgUpsertSharedClip(id);
  return adminListBuddy();
}

export async function adminDeleteSharedClip(id: string) {
```

with:

```ts
  );
  sharedPackCache = null;
  pgUpsertSharedClip(id);
  return adminDone();
}

export async function adminDeleteSharedClip(id: string) {
```

**Edit 11** — in `server/buddyModels.ts` replace this block:

```ts
  db.prepare('DELETE FROM buddy_shared_clips WHERE id = ?').run(id);
  sharedPackCache = null;
  cloudBg(() => pgDb!.execute(sql`DELETE FROM buddy_shared_clips WHERE id = ${id}`));
  return adminListBuddy();
}

/** GET /buddy/shared-clips.json?v=<version> — every enabled shared animation in one gzip pack. */
```

with:

```ts
  db.prepare('DELETE FROM buddy_shared_clips WHERE id = ?').run(id);
  sharedPackCache = null;
  cloudBg(() => pgDb!.execute(sql`DELETE FROM buddy_shared_clips WHERE id = ${id}`));
  return adminDone();
}

/** GET /buddy/shared-clips.json?v=<version> — every enabled shared animation in one gzip pack. */
```


### File: `server/routes.ts`

**Edit 12** — in `server/routes.ts` replace this block:

```ts
  adminSaveAnimConfig,
  adminUpdateSharedClip,
  adminDeleteSharedClip,
} from './buddyModels.ts';
import { isUserOnline, onlineUserIds, sendToUser } from './ws.ts';
import {
```

with:

```ts
  adminSaveAnimConfig,
  adminUpdateSharedClip,
  adminDeleteSharedClip,
  flushBuddyCloudWrites,
} from './buddyModels.ts';
import { isUserOnline, onlineUserIds, sendToUser } from './ws.ts';
import {
```

**Edit 13** — in `server/routes.ts` replace this block:

```ts
      try {
        await ensureBuddyHydrated();
        const { code } = (req.body || {}) as { code?: unknown };
        res.json(redeemBuddyCode(req.userId!, typeof code === 'string' ? code : ''));
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to redeem this code.' });
      }
```

with:

```ts
      try {
        await ensureBuddyHydrated();
        const { code } = (req.body || {}) as { code?: unknown };
        const out = redeemBuddyCode(req.userId!, typeof code === 'string' ? code : '');
        await flushBuddyCloudWrites(); // keep the unlock in Cloud SQL (survives republish)
        res.json(out);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to redeem this code.' });
      }
```

**Edit 14** — in `server/routes.ts` replace this block:

```ts
    try {
      await ensureBuddyHydrated();
      const { modelId } = (req.body || {}) as { modelId?: unknown };
      res.json(selectUserBuddyModel(req.userId!, typeof modelId === 'string' ? modelId : ''));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to select this model.' });
    }
```

with:

```ts
    try {
      await ensureBuddyHydrated();
      const { modelId } = (req.body || {}) as { modelId?: unknown };
      const out = selectUserBuddyModel(req.userId!, typeof modelId === 'string' ? modelId : '');
      await flushBuddyCloudWrites();
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to select this model.' });
    }
```

**Edit 15** — in `server/routes.ts` replace this block:

```ts
  );

  router.delete('/khuljasimsim/buddy-models/:id', requireAdmin, async (req: AuthedRequest, res) => {
    res.json(await adminDeleteBuddyModel(String(req.params.id || '')));
  });

  // Share one of a model's own animations with EVERY model (packed clip JSON as a file field).
```

with:

```ts
  );

  router.delete('/khuljasimsim/buddy-models/:id', requireAdmin, async (req: AuthedRequest, res) => {
    try {
      res.json(await adminDeleteBuddyModel(String(req.params.id || '')));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save this change.' });
    }
  });

  // Share one of a model's own animations with EVERY model (packed clip JSON as a file field).
```

**Edit 16** — in `server/routes.ts` replace this block:

```ts
  });

  router.delete('/khuljasimsim/buddy-shared-clips/:id', requireAdmin, async (req: AuthedRequest, res) => {
    res.json(await adminDeleteSharedClip(String(req.params.id || '')));
  });

  router.post('/khuljasimsim/buddy-codes', requireAdmin, async (req: AuthedRequest, res) => {
```

with:

```ts
  });

  router.delete('/khuljasimsim/buddy-shared-clips/:id', requireAdmin, async (req: AuthedRequest, res) => {
    try {
      res.json(await adminDeleteSharedClip(String(req.params.id || '')));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save this change.' });
    }
  });

  router.post('/khuljasimsim/buddy-codes', requireAdmin, async (req: AuthedRequest, res) => {
```

**Edit 17** — in `server/routes.ts` replace this block:

```ts

  router.patch('/khuljasimsim/buddy-codes/:id', requireAdmin, async (req: AuthedRequest, res) => {
    const { status } = (req.body || {}) as { status?: unknown };
    res.json(await adminUpdateBuddyCode(String(req.params.id || ''), String(status || '')));
  });

  router.delete('/khuljasimsim/buddy-codes/:id', requireAdmin, async (req: AuthedRequest, res) => {
    res.json(await adminDeleteBuddyCode(String(req.params.id || '')));
  });

  // ============================================================================
```

with:

```ts

  router.patch('/khuljasimsim/buddy-codes/:id', requireAdmin, async (req: AuthedRequest, res) => {
    const { status } = (req.body || {}) as { status?: unknown };
    try {
      res.json(await adminUpdateBuddyCode(String(req.params.id || ''), String(status || '')));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save this change.' });
    }
  });

  router.delete('/khuljasimsim/buddy-codes/:id', requireAdmin, async (req: AuthedRequest, res) => {
    try {
      res.json(await adminDeleteBuddyCode(String(req.params.id || '')));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save this change.' });
    }
  });

  // ============================================================================
```


---

## Part B — checks after applying
- `npm run lint` (tsc --noEmit) passes.
- `src/db/schema.ts` imports `real` from `drizzle-orm/pg-core` and exports `buddyModels`, `buddyModelAssets`,
  `buddyAnimConfigs`, `buddySharedClips`, `buddyRedeemCodes`, `buddyCodeRedemptions`, `buddyUserModels`.
- In `server/buddyModels.ts` every exported admin function (`adminSaveBuddyModel`, `adminDeleteBuddyModel`,
  `adminCreateBuddyCode`, `adminUpdateBuddyCode`, `adminDeleteBuddyCode`, `adminSaveAnimConfig`,
  `adminShareBuddyClip`, `adminUpdateSharedClip`, `adminDeleteSharedClip`) ends with `return adminDone();`
  (but the GET list route still uses `adminListBuddy()`, and `adminDone` itself ends with `return adminListBuddy();`).
- `flushBuddyCloudWrites` is exported from `server/buddyModels.ts` and imported in `server/routes.ts`.
