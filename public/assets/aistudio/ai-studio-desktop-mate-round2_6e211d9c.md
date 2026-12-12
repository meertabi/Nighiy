# P2P Buddy — Desktop-Mate round 2 (fixed sitting spots, no run, locked models hidden, per-model size)

Apply this whole document to the project **exactly as written**. It is ONE self-contained update on top of the current code (commit `a22cfc9`, the "Desktop-Mate engine" update that is already applied). It only edits existing files.

## What this update does

1. **The buddy sits only on fixed spots.** She no longer sits anywhere on the screen. She now sits (or naps) only on:
   - the **bottom tab bar** (Translate / Calls / Chats / You), on its top edge;
   - the big **"Chats" title** at the top of the chat list;
   - the top edge of the **"Search chats or messages…"** box;
   - the **message box in an open chat**: exactly on the border line of the text box (while the user types, she walks there and sits on it).
   She walks or climbs to a spot, sits there for a while (sometimes she naps there with "z z"), then hops down and walks around again. If you drag her and drop her on one of these spots, she sits there. A spot is used only when it is actually visible on screen and not covered (for example, when a sheet or dialog is open, it is skipped). The sitting height is calculated from each model's real knees on screen, so every model (Nezuko, VRoid, chibi, …) sits exactly on the line.
2. **No run animation.** The buddy only walks (a brisker walk when she has to hurry). The run clip is never used any more.
3. **Locked models are hidden.** In Settings → Buddy Model, a user only sees the free models and the models they have unlocked with a redeem code. A newly uploaded model is invisible to every user until they redeem a code for it. The server also no longer sends locked models to the client.
4. **Per-model size (admin).** Admin → Buddy Models has a new **Model size** slider (60 %–180 %, default 100 % = same size as Nezuko) with a **Default** button and a live preview, where a dashed box shows the default size. Every model in the list also has a **Size** selector, so the size can be changed later. Users see each model at the size the admin chose.

## Rules for applying

- **No new packages. No database migration.** The new `scale` column on `buddy_models` is added automatically on startup: SQLite `ALTER TABLE` and Cloud SQL `ADD COLUMN IF NOT EXISTS`. Existing models get `1` (default size).
- Do **not** refactor or reformat unrelated code. Keep every other feature, style and text exactly as it is.
- Each edit gives a **FIND** block that appears exactly once in the file, and a **REPLACE WITH** block. Apply the edits of a file in the given order, and replace only that text.
- Finally, run `npm run lint` and `npm run build`. Both must pass with zero errors.

---

## Part B — Edits to existing files

### `server/buddyModels.ts` (13 edits)

#### Edit B1 — `server/buddyModels.ts`

**FIND:**

````ts
  url: '/buddy/neziko.glb',
  sizeBytes: 251636,
};

const MAX_MODEL_BYTES = 12 * 1024 * 1024;
````

**REPLACE WITH:**

````ts
  url: '/buddy/neziko.glb',
  sizeBytes: 251636,
  scale: 1,
};

/** Display size of a model (1 = default sprite size). The admin sets it per model. */
export const MIN_MODEL_SCALE = 0.6;
export const MAX_MODEL_SCALE = 1.8;
function clampScale(v: unknown, fallback = 1): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.round(Math.min(MAX_MODEL_SCALE, Math.max(MIN_MODEL_SCALE, n)) * 100) / 100;
}

const MAX_MODEL_BYTES = 12 * 1024 * 1024;
````

#### Edit B2 — `server/buddyModels.ts`

**FIND:**

````ts
  is_free: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
````

**REPLACE WITH:**

````ts
  is_free: number;
  sort_order: number;
  scale?: number;
  created_at: string;
  updated_at: string;
````

#### Edit B3 — `server/buddyModels.ts`

**FIND:**

````ts
  isFree: boolean;
  unlocked: boolean;
}
````

**REPLACE WITH:**

````ts
  isFree: boolean;
  unlocked: boolean;
  scale: number;
}
````

#### Edit B4 — `server/buddyModels.ts`

**FIND:**

````ts
  );
`);

// ---------------------------------------------------------------------------
````

**REPLACE WITH:**

````ts
  );
`);
// Per-model display size (added in place for databases created before this column existed).
try {
  db.exec('ALTER TABLE buddy_models ADD COLUMN scale REAL NOT NULL DEFAULT 1');
} catch {
  // column already exists
}

// ---------------------------------------------------------------------------
````

#### Edit B5 — `server/buddyModels.ts`

**FIND:**

````ts
    );`)
  );
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_model_assets (
````

**REPLACE WITH:**

````ts
    );`)
  );
  await pgDb.execute(sql.raw('ALTER TABLE buddy_models ADD COLUMN IF NOT EXISTS scale real NOT NULL DEFAULT 1'));
  await pgDb.execute(
    sql.raw(`CREATE TABLE IF NOT EXISTS buddy_model_assets (
````

#### Edit B6 — `server/buddyModels.ts`

**FIND:**

````ts
      ]);
      const insModel = db.prepare(
        `INSERT OR REPLACE INTO buddy_models (id, name, description, source, source_url, size_bytes, version, status, is_free, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of models) {
````

**REPLACE WITH:**

````ts
      ]);
      const insModel = db.prepare(
        `INSERT OR REPLACE INTO buddy_models (id, name, description, source, source_url, size_bytes, version, status, is_free, sort_order, scale, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of models) {
````

#### Edit B7 — `server/buddyModels.ts`

**FIND:**

````ts
          r.source_url ? String(r.source_url) : null, Number(r.size_bytes || 0), String(r.version),
          String(r.status || 'live'), Number(r.is_free || 0), Number(r.sort_order || 0),
          String(r.created_at), String(r.updated_at)
        );
      }
````

**REPLACE WITH:**

````ts
          r.source_url ? String(r.source_url) : null, Number(r.size_bytes || 0), String(r.version),
          String(r.status || 'live'), Number(r.is_free || 0), Number(r.sort_order || 0),
          clampScale(r.scale), String(r.created_at), String(r.updated_at)
        );
      }
````

#### Edit B8 — `server/buddyModels.ts`

**FIND:**

````ts
  if (!r) return;
  cloudBg(() =>
    pgDb!.execute(sql`INSERT INTO buddy_models (id, name, description, source, source_url, size_bytes, version, status, is_free, sort_order, created_at, updated_at)
      VALUES (${r.id}, ${r.name}, ${r.description}, ${r.source}, ${r.source_url}, ${r.size_bytes}, ${r.version}, ${r.status}, ${r.is_free}, ${r.sort_order}, ${r.created_at}, ${r.updated_at})
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, source = EXCLUDED.source,
        source_url = EXCLUDED.source_url, size_bytes = EXCLUDED.size_bytes, version = EXCLUDED.version, status = EXCLUDED.status,
        is_free = EXCLUDED.is_free, sort_order = EXCLUDED.sort_order, updated_at = EXCLUDED.updated_at`)
  );
}
````

**REPLACE WITH:**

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

#### Edit B9 — `server/buddyModels.ts`

**FIND:**

````ts
    if (r.status !== 'live') continue;
    const isFree = Number(r.is_free) === 1;
    models.push({
      id: r.id,
````

**REPLACE WITH:**

````ts
    if (r.status !== 'live') continue;
    const isFree = Number(r.is_free) === 1;
    // A model stays invisible to a user until they unlock it with a redeem code
    // (or the admin marks it "Free for all").
    if (!isFree && !unlocked.includes(r.id)) continue;
    models.push({
      id: r.id,
````

#### Edit B10 — `server/buddyModels.ts`

**FIND:**

````ts
      isDefault: false,
      isFree,
      unlocked: isFree || unlocked.includes(r.id),
    });
  }
````

**REPLACE WITH:**

````ts
      isDefault: false,
      isFree,
      unlocked: true,
      scale: clampScale(r.scale),
    });
  }
````

#### Edit B11 — `server/buddyModels.ts`

**FIND:**

````ts
    isFree: Number(r.is_free) === 1,
    sortOrder: Number(r.sort_order || 0),
    url: modelFileUrl(r),
    createdAt: r.created_at,
````

**REPLACE WITH:**

````ts
    isFree: Number(r.is_free) === 1,
    sortOrder: Number(r.sort_order || 0),
    scale: clampScale(r.scale),
    url: modelFileUrl(r),
    createdAt: r.created_at,
````

#### Edit B12 — `server/buddyModels.ts`

**FIND:**

````ts
  isFree?: boolean;
  sortOrder?: number;
  isUpdate?: boolean;
}) {
````

**REPLACE WITH:**

````ts
  isFree?: boolean;
  sortOrder?: number;
  scale?: number;
  isUpdate?: boolean;
}) {
````

#### Edit B13 — `server/buddyModels.ts`

**FIND:**

````ts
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
````

**REPLACE WITH:**

````ts
      : Number(maxSort.m || 0) + 1;
  const description = String(input.description ?? existing?.description ?? '').trim().slice(0, 120);
  const scale =
    input.scale !== undefined && Number.isFinite(input.scale)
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

### `server/routes.ts` (2 edits)

#### Edit B14 — `server/routes.ts`

**FIND:**

````ts
            status: str(body.status),
            isFree: body.isFree === undefined ? undefined : body.isFree === true || body.isFree === 'true',
          })
        );
````

**REPLACE WITH:**

````ts
            status: str(body.status),
            isFree: body.isFree === undefined ? undefined : body.isFree === true || body.isFree === 'true',
            scale: body.scale === undefined || body.scale === '' ? undefined : Number(body.scale),
          })
        );
````

#### Edit B15 — `server/routes.ts`

**FIND:**

````ts
            isFree: body.isFree === undefined ? undefined : body.isFree === true || body.isFree === 'true',
            sortOrder: body.sortOrder === undefined ? undefined : Number(body.sortOrder),
          })
        );
````

**REPLACE WITH:**

````ts
            isFree: body.isFree === undefined ? undefined : body.isFree === true || body.isFree === 'true',
            sortOrder: body.sortOrder === undefined ? undefined : Number(body.sortOrder),
            scale: body.scale === undefined || body.scale === '' ? undefined : Number(body.scale),
          })
        );
````

### `src/lib/buddyModels.ts` (6 edits)

#### Edit B16 — `src/lib/buddyModels.ts`

**FIND:**

````ts
  isFree: boolean;
  unlocked: boolean;
}
````

**REPLACE WITH:**

````ts
  isFree: boolean;
  unlocked: boolean;
  /** Display size set by the admin (1 = default). */
  scale?: number;
}
````

#### Edit B17 — `src/lib/buddyModels.ts`

**FIND:**

````ts
  url: string;
  name: string;
}

const STORAGE_KEY = 'p2p_buddy_model_v1';
const DEFAULT_SELECTED: SelectedModel = { id: DEFAULT_BUDDY_MODEL_ID, url: DEFAULT_BUDDY_MODEL_URL, name: 'Nezuko' };

const listeners = new Set<(m: SelectedModel) => void>();
````

**REPLACE WITH:**

````ts
  url: string;
  name: string;
  scale: number;
}

function safeScale(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(1.8, Math.max(0.6, n)) : 1;
}

const STORAGE_KEY = 'p2p_buddy_model_v1';
const DEFAULT_SELECTED: SelectedModel = { id: DEFAULT_BUDDY_MODEL_ID, url: DEFAULT_BUDDY_MODEL_URL, name: 'Nezuko', scale: 1 };

const listeners = new Set<(m: SelectedModel) => void>();
````

#### Edit B18 — `src/lib/buddyModels.ts`

**FIND:**

````ts
      (parsed.url === DEFAULT_BUDDY_MODEL_URL || parsed.url.startsWith('/buddy/models/'))
    ) {
      return { id: parsed.id, url: parsed.url, name: typeof parsed.name === 'string' ? parsed.name : '' };
    }
  } catch {
````

**REPLACE WITH:**

````ts
      (parsed.url === DEFAULT_BUDDY_MODEL_URL || parsed.url.startsWith('/buddy/models/'))
    ) {
      return {
        id: parsed.id,
        url: parsed.url,
        name: typeof parsed.name === 'string' ? parsed.name : '',
        scale: safeScale(parsed.scale),
      };
    }
  } catch {
````

#### Edit B19 — `src/lib/buddyModels.ts`

**FIND:**

````ts

function setSelected(next: SelectedModel): void {
  if (next.id === current.id && next.url === current.url) return;
  current = next;
  try {
````

**REPLACE WITH:**

````ts

function setSelected(next: SelectedModel): void {
  if (next.id === current.id && next.url === current.url && next.scale === current.scale && next.name === current.name) return;
  current = next;
  try {
````

#### Edit B20 — `src/lib/buddyModels.ts`

**FIND:**

````ts
export function applyBuddyModelsState(state: BuddyModelsState): void {
  const sel = state.models.find((m) => m.id === state.selectedId && m.unlocked);
  setSelected(sel ? { id: sel.id, url: sel.url, name: sel.name } : DEFAULT_SELECTED);
}
````

**REPLACE WITH:**

````ts
export function applyBuddyModelsState(state: BuddyModelsState): void {
  const sel = state.models.find((m) => m.id === state.selectedId && m.unlocked);
  setSelected(sel ? { id: sel.id, url: sel.url, name: sel.name, scale: safeScale(sel.scale) } : DEFAULT_SELECTED);
}
````

#### Edit B21 — `src/lib/buddyModels.ts`

**FIND:**

````ts
}

export function formatModelSize(bytes: number): string {
  if (!bytes) return '';
````

**REPLACE WITH:**

````ts
}

/** Display size of the selected buddy model (admin setting, 1 = default). */
export function useSelectedBuddyModelScale(): number {
  const [scale, setScale] = useState<number>(current.scale || 1);
  useEffect(() => {
    const fn = (m: SelectedModel) => setScale(m.scale || 1);
    listeners.add(fn);
    setScale(current.scale || 1);
    return () => {
      listeners.delete(fn);
    };
  }, []);
  return scale;
}

export function formatModelSize(bytes: number): string {
  if (!bytes) return '';
````

### `src/components/BuddyModelsSheet.tsx` (1 edit)

#### Edit B22 — `src/components/BuddyModelsSheet.tsx`

**FIND:**

````tsx
              </div>
            )}
            {models.map((m) => {
              const isSelected = m.id === selectedId;
              return (
````

**REPLACE WITH:**

````tsx
              </div>
            )}
            {models.filter((m) => m.unlocked).map((m) => {
              const isSelected = m.id === selectedId;
              return (
````

### `src/components/AdminBuddyModelsTab.tsx` (8 edits)

#### Edit B23 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Ban, Check, Copy, Eye, EyeOff, Gift, Link2, Plus, RefreshCw, Sparkles, Trash2, Upload } from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { checkMateModel, optimizeModelFile } from '../lib/mate/optimizeModel.ts';
import { useToast } from '../context/ToastContext.tsx';

interface AdminBuddyModel {
````

**REPLACE WITH:**

````tsx
import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Ban, Check, Copy, Eye, EyeOff, Gift, Link2, Plus, RefreshCw, Sparkles, Trash2, Upload } from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { checkMateModel, optimizeModelFile } from '../lib/mate/optimizeModel.ts';
import { useToast } from '../context/ToastContext.tsx';

// Live preview of the picked model (lazy: the 3D engine loads only when the admin picks a file).
const LazyMateBuddy3D = lazy(() => import('./MateBuddy3D.tsx'));
const SCALE_MIN = 0.6;
const SCALE_MAX = 1.8;
const SCALE_STEPS = [0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8];

interface AdminBuddyModel {
````

#### Edit B24 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
  isFree: boolean;
  sortOrder: number;
  url: string;
  createdAt: string;
````

**REPLACE WITH:**

````tsx
  isFree: boolean;
  sortOrder: number;
  scale?: number;
  url: string;
  createdAt: string;
````

#### Edit B25 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
  const [file, setFile] = useState<File | null>(null);
  const [isFree, setIsFree] = useState(false);
  // Desktop-mate engine: the file is optimized + test-loaded in this browser before upload.
  const [fileCheck, setFileCheck] = useState<{ busy: boolean; ok: boolean; message: string } | null>(null);
````

**REPLACE WITH:**

````tsx
  const [file, setFile] = useState<File | null>(null);
  const [isFree, setIsFree] = useState(false);
  // Display size of this model for every user (1 = default buddy size).
  const [scale, setScale] = useState(1);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  // Desktop-mate engine: the file is optimized + test-loaded in this browser before upload.
  const [fileCheck, setFileCheck] = useState<{ busy: boolean; ok: boolean; message: string } | null>(null);
````

#### Edit B26 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
      fd.append('description', description.trim());
      fd.append('isFree', String(isFree));
      fd.append('status', 'live');
      if (file) fd.append('glb', file);
````

**REPLACE WITH:**

````tsx
      fd.append('description', description.trim());
      fd.append('isFree', String(isFree));
      fd.append('scale', String(scale));
      fd.append('status', 'live');
      if (file) fd.append('glb', file);
````

#### Edit B27 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
      setFileCheck(null);
      setIsFree(false);
      if (fileRef.current) fileRef.current.value = '';
      showToast('Buddy model added.', 'success');
````

**REPLACE WITH:**

````tsx
      setFileCheck(null);
      setIsFree(false);
      setScale(1);
      if (fileRef.current) fileRef.current.value = '';
      showToast('Buddy model added.', 'success');
````

#### Edit B28 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
                {m.isFree ? 'Free for all' : 'Code only'}
              </button>
              <a href={m.url} target="_blank" rel="noreferrer" className={btnGhost}>
                <Link2 className="w-3.5 h-3.5" /> File
````

**REPLACE WITH:**

````tsx
                {m.isFree ? 'Free for all' : 'Code only'}
              </button>
              <label className={btnGhost} title="Size of this buddy for every user (100% = default)">
                Size
                <select
                  className="bg-transparent outline-none text-xs font-semibold"
                  value={String(m.scale ?? 1)}
                  onChange={(e) => void patchModel(m.id, { scale: e.target.value })}
                >
                  {SCALE_STEPS.map((v) => (
                    <option key={v} value={String(v)}>
                      {Math.round(v * 100)}%{v === 1 ? ' (default)' : ''}
                    </option>
                  ))}
                  {!SCALE_STEPS.includes(m.scale ?? 1) && (
                    <option value={String(m.scale)}>{Math.round((m.scale ?? 1) * 100)}%</option>
                  )}
                </select>
              </label>
              <a href={m.url} target="_blank" rel="noreferrer" className={btnGhost}>
                <Link2 className="w-3.5 h-3.5" /> File
````

#### Edit B29 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
            disabled={Boolean(file)}
          />
          <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
            <input type="checkbox" checked={isFree} onChange={(e) => setIsFree(e.target.checked)} />
````

**REPLACE WITH:**

````tsx
            disabled={Boolean(file)}
          />
          <div className="sm:col-span-2 rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2">
            <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
              <span className="font-semibold whitespace-nowrap">Model size</span>
              <input
                type="range"
                min={SCALE_MIN}
                max={SCALE_MAX}
                step={0.05}
                value={scale}
                onChange={(e) => setScale(Number(e.target.value))}
                className="flex-1 accent-[#00A884]"
                aria-label="Model size"
              />
              <span className="w-12 text-right tabular-nums font-semibold">{Math.round(scale * 100)}%</span>
              <button type="button" className={btnGhost} onClick={() => setScale(1)} disabled={scale === 1}>
                Default
              </button>
            </div>
            <p className="text-[11px] text-slate-500">
              100% = default buddy size (same as Nezuko). Make it bigger or smaller for this model; you can change it later
              in the list above.
            </p>
            {previewUrl && fileCheck?.ok && (
              <div className="relative h-[300px] rounded-lg bg-gradient-to-b from-[#cfe9e1] to-[#f6f6f6] dark:from-[#16302a] dark:to-[#0B141A] overflow-hidden">
                {/* default-size outline for comparison */}
                <div
                  className="absolute bottom-[34px] left-[calc(50%-150px)] border-2 border-dashed border-slate-400/70 rounded-md"
                  style={{ width: 120, height: 156 }}
                  title="Default size"
                />
                <span className="absolute bottom-[196px] left-[calc(50%-150px)] text-[10px] text-slate-500">default</span>
                <div className="absolute bottom-[34px] left-[calc(50%-10px)]" style={{ width: 120 * scale, height: 156 * scale }}>
                  <Suspense fallback={null}>
                    <LazyMateBuddy3D modelUrl={previewUrl} />
                  </Suspense>
                </div>
                <div className="absolute left-0 right-0 bottom-0 h-[34px] bg-white/80 dark:bg-[#202C33] border-t border-slate-300 dark:border-slate-700 text-[10px] text-slate-500 px-3 flex items-center">
                  message box
                </div>
              </div>
            )}
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
            <input type="checkbox" checked={isFree} onChange={(e) => setIsFree(e.target.checked)} />
````

#### Edit B30 — `src/components/AdminBuddyModelsTab.tsx`

**FIND:**

````tsx
          )}
          <p className="sm:col-span-2 text-[11px] text-slate-500">
            Just upload any humanoid model — no animation work needed. Best: a <b>.vrm</b> from VRoid Studio / VRoid Hub
            (face expressions + hair physics included). Rigged humanoid <b>.glb</b> files (Mixamo, Blender, VRoid GLB) are
            auto-mapped. One shared animation library (walk, run, sit on the chat box, wave, dance, sleep, pet reactions…)
            drives every model. Big files are optimized in your browser before upload; models load lazily only for users who
            select them.
````

**REPLACE WITH:**

````tsx
          )}
          <p className="sm:col-span-2 text-[11px] text-slate-500">
            New models stay hidden from users until they redeem a code for them (unless "Free for everyone" is ticked).
            Just upload any humanoid model — no animation work needed. Best: a <b>.vrm</b> from VRoid Studio / VRoid Hub
            (face expressions + hair physics included). Rigged humanoid <b>.glb</b> files (Mixamo, Blender, VRoid GLB) are
            auto-mapped. One shared animation library (walk, sit on the chat box, wave, dance, sleep, pet reactions…)
            drives every model. Big files are optimized in your browser before upload; models load lazily only for users who
            select them.
````

### `src/components/ChitandaGlbMate.tsx` (3 edits)

#### Edit B31 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx
  /** Mate engine: seat height inside the sprite while sitting on the chat box (0 top .. 1 bottom). */
  seatRatio?: number;
  /** Which renderer drew the model. */
  engine?: 'mate-vrm' | 'mate-glb' | 'legacy';
````

**REPLACE WITH:**

````tsx
  /** Mate engine: seat height inside the sprite while sitting on the chat box (0 top .. 1 bottom). */
  seatRatio?: number;
  /** Mate engine: top of the head inside the sprite while sitting (0 top .. 1 bottom). */
  sitTopRatio?: number;
  /** Which renderer drew the model. */
  engine?: 'mate-vrm' | 'mate-glb' | 'legacy';
````

#### Edit B32 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx
          // (ledgeSit) uses the model's own Sit clip; running to the composer uses Walk or Run.
          let bucket: ClipBucket | null = null;
          if (behavior === 'run') bucket = 'run';
          else if (behavior === 'sit' || behavior === 'sleep' || behavior === 'ledgeSit') bucket = 'sit';
          else if (behavior === 'approachComposer') bucket = bucketActions.has('walk') ? 'walk' : 'run';
````

**REPLACE WITH:**

````tsx
          // (ledgeSit) uses the model's own Sit clip; running to the composer uses Walk or Run.
          let bucket: ClipBucket | null = null;
          if (behavior === 'run') bucket = bucketActions.has('walk') ? 'walk' : 'run';
          else if (behavior === 'sit' || behavior === 'sleep' || behavior === 'ledgeSit') bucket = 'sit';
          else if (behavior === 'approachComposer') bucket = bucketActions.has('walk') ? 'walk' : 'run';
````

#### Edit B33 — `src/components/ChitandaGlbMate.tsx`

**FIND:**

````tsx
          bucket = 'walk';
        } else if (behavior === 'run') {
          bucket = 'run';
        } else if (behavior === 'jump' || behavior === 'hopDown') {
          bucket = 'jump';
````

**REPLACE WITH:**

````tsx
          bucket = 'walk';
        } else if (behavior === 'run') {
          bucket = bucketActions.has('walk') ? 'walk' : 'run';
        } else if (behavior === 'jump' || behavior === 'hopDown') {
          bucket = 'jump';
````

### `src/components/MateBuddy3D.tsx` (5 edits)

#### Edit B34 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
          return { id: 'walk', loop: true, speed: 1.45, fade: 0.2 };
        case 'run':
          return { id: 'run', loop: true, speed: 1, fade: 0.2 };
        case 'climb':
        case 'jump':
````

**REPLACE WITH:**

````tsx
          return { id: 'walk', loop: true, speed: 1.45, fade: 0.2 };
        case 'run':
          // No run clip on purpose (it looked wrong on many models) — a quick walk instead.
          return { id: 'walk', loop: true, speed: 1.6, fade: 0.2 };
        case 'climb':
        case 'jump':
````

#### Edit B35 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
    const eTmp = new THREE.Euler();
    const hipsWorld = new THREE.Vector3();

    const touched = new Map<THREE.Object3D, THREE.Quaternion>();
````

**REPLACE WITH:**

````tsx
    const eTmp = new THREE.Euler();
    const hipsWorld = new THREE.Vector3();
    const kneeWorld = new THREE.Vector3();
    const kneeWorld2 = new THREE.Vector3();

    const touched = new Map<THREE.Object3D, THREE.Quaternion>();
````

#### Edit B36 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
        avatar.root.updateMatrixWorld(true);
        hipsNode.getWorldPosition(hipsWorld);
        const seatY = hipsWorld.y - actor.position.y + sitOffset - 0.05 * MATE_TARGET_HEIGHT;
        const want = CAM_Y + (0.5 - MATE_SEAT_RATIO) * VIS_H;
        desiredSit = want - seatY;
      }
      sitOffset += (desiredSit - sitOffset) * Math.min(1, dt * 7);
````

**REPLACE WITH:**

````tsx
        avatar.root.updateMatrixWorld(true);
        hipsNode.getWorldPosition(hipsWorld);
        // Seat = underside of the thighs at the knees (thighs are level while sitting and point at
        // the viewer). Measured in SCREEN space so perspective is handled, then placed exactly on
        // MATE_SEAT_RATIO of the sprite = the top line of the box the buddy sits on.
        const want = CAM_Y + (0.5 - MATE_SEAT_RATIO) * VIS_H;
        desiredSit = want - (hipsWorld.y - actor.position.y + sitOffset - 0.05 * MATE_TARGET_HEIGHT);
        const kneeL = N('leftLowerLeg');
        const kneeR = N('rightLowerLeg');
        if (kneeL && kneeR) {
          kneeL.getWorldPosition(kneeWorld);
          kneeR.getWorldPosition(kneeWorld2);
          const knee = kneeWorld.y < kneeWorld2.y ? kneeWorld : kneeWorld2;
          // Only trust the knees when they really are near seat height (a proper sitting pose).
          if (Math.abs(hipsWorld.y - knee.y) < 0.16 * MATE_TARGET_HEIGHT) {
            const depth = Math.max(0.5, CAM_DIST - knee.z);
            knee.y -= 0.035 * MATE_TARGET_HEIGHT;
            knee.project(camera);
            const wantNdc = 1 - 2 * MATE_SEAT_RATIO;
            const visHAtDepth = 2 * depth * Math.tan(THREE.MathUtils.degToRad(CAM_FOV / 2));
            desiredSit = sitOffset + ((wantNdc - knee.y) / 2) * visHAtDepth;
          }
        }
      }
      sitOffset += (desiredSit - sitOffset) * Math.min(1, dt * 7);
````

#### Edit B37 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
        renderer.render(scene, camera);
        tick();
        onReadyRef.current?.({
          url: modelUrl,
````

**REPLACE WITH:**

````tsx
        renderer.render(scene, camera);
        tick();
        // Headroom while sitting: how far below the sprite top the head is when seated
        // (lets the buddy skip perches too close to the screen top for this model's proportions).
        let sitTopRatio = 0.1;
        try {
          av.root.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(av.root);
          const hipsN = av.humanoid.getNormalizedBoneNode('hips');
          if (hipsN && Number.isFinite(box.max.y)) {
            const hipsY = hipsN.getWorldPosition(new THREE.Vector3()).y;
            const above = Math.max(0.2, box.max.y - hipsY + 0.06 * MATE_TARGET_HEIGHT);
            sitTopRatio = Math.max(0, Math.min(MATE_SEAT_RATIO, MATE_SEAT_RATIO - above / VIS_H));
          }
        } catch {
          // keep the default
        }
        onReadyRef.current?.({
          url: modelUrl,
````

#### Edit B38 — `src/components/MateBuddy3D.tsx`

**FIND:**

````tsx
          sitClip: true,
          seatRatio: MATE_SEAT_RATIO,
          engine: av.report.kind === 'vrm' ? 'mate-vrm' : 'mate-glb',
        });
````

**REPLACE WITH:**

````tsx
          sitClip: true,
          seatRatio: MATE_SEAT_RATIO,
          sitTopRatio,
          engine: av.report.kind === 'vrm' ? 'mate-vrm' : 'mate-glb',
        });
````

### `src/components/P2PBuddyChitanda.tsx` (29 edits)

#### Edit B39 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
import { playBuddySfx } from '../lib/buddySfx.ts';
import { shouldYieldToScroll } from '../lib/perf.ts';
import { DEFAULT_BUDDY_MODEL_URL, useSelectedBuddyModelUrl } from '../lib/buddyModels.ts';
import { useCalls } from '../context/CallContext.tsx';
import {
````

**REPLACE WITH:**

````tsx
import { playBuddySfx } from '../lib/buddySfx.ts';
import { shouldYieldToScroll } from '../lib/perf.ts';
import { DEFAULT_BUDDY_MODEL_URL, useSelectedBuddyModelScale, useSelectedBuddyModelUrl } from '../lib/buddyModels.ts';
import { useCalls } from '../context/CallContext.tsx';
import {
````

#### Edit B40 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx

type BuddyMood = 'curious' | 'happy' | 'bored' | 'sleepy' | 'affectionate';

interface FloatingParticle {
````

**REPLACE WITH:**

````tsx

type BuddyMood = 'curious' | 'happy' | 'bored' | 'sleepy' | 'affectionate';

/**
 * The ONLY places the buddy sits (never in the middle of the screen):
 *  - composer: the top line of the chat message box
 *  - dock:     the top edge of the bottom tab bar (Translate / Calls / Chats / You)
 *  - title:    on top of the big "Chats" heading
 *  - search:   the top edge of the "Search chats or messages" box
 */
type PerchKind = 'composer' | 'dock' | 'title' | 'search';
const PERCH_KINDS: PerchKind[] = ['composer', 'dock', 'title', 'search'];
interface PerchGeometry {
  perchX: number;
  perchY: number;
  left: number;
  right: number;
}

interface FloatingParticle {
````

#### Edit B41 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
  // Selected buddy model (Nezuko by default). If an extra model fails to load, fall back to Nezuko.
  const selectedModelUrl = useSelectedBuddyModelUrl(adminEnabled);
  const [failedModelUrl, setFailedModelUrl] = useState<string | null>(null);
  const activeModelUrl =
````

**REPLACE WITH:**

````tsx
  // Selected buddy model (Nezuko by default). If an extra model fails to load, fall back to Nezuko.
  const selectedModelUrl = useSelectedBuddyModelUrl(adminEnabled);
  // Admin-set display size of the selected model (1 = default sprite size).
  const selectedModelScale = useSelectedBuddyModelScale();
  const [failedModelUrl, setFailedModelUrl] = useState<string | null>(null);
  const activeModelUrl =
````

#### Edit B42 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
  // Seat height inside the sprite while sitting on the message box (mate engine reports it).
  const sitSeatRatioRef = useRef(0.94);
  // Models the mate engine could not drive (no humanoid skeleton) use the legacy renderer.
  const [legacyModelUrl, setLegacyModelUrl] = useState<string | null>(null);
````

**REPLACE WITH:**

````tsx
  // Seat height inside the sprite while sitting on the message box (mate engine reports it).
  const sitSeatRatioRef = useRef(0.94);
  // Top of the head inside the sprite while sitting (mate engine reports it per model).
  const sitTopRatioRef = useRef(0.1);
  // Models the mate engine could not drive (no humanoid skeleton) use the legacy renderer.
  const [legacyModelUrl, setLegacyModelUrl] = useState<string | null>(null);
````

#### Edit B43 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
    perchX: 0,
    perchY: 0,
    climbStartX: 0,
    climbStartY: 0,
````

**REPLACE WITH:**

````tsx
    perchX: 0,
    perchY: 0,
    perchKind: 'composer' as PerchKind,
    perchSleep: false,
    perchFrac: 0.5,
    climbStartX: 0,
    climbStartY: 0,
````

#### Edit B44 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
    const barRect = bar.getBoundingClientRect();
    const inputRect = input.getBoundingClientRect();
    if (barRect.width < 120 || barRect.height < 20) {
      composerGeoCacheRef.current = { geo: null, at: now };
````

**REPLACE WITH:**

````tsx
    const barRect = bar.getBoundingClientRect();
    const inputRect = input.getBoundingClientRect();
    // The visible rounded message box around the textarea (its top border is the seat line).
    const boxEl = (input.closest('.ios-glass-pill') as HTMLElement | null) || input.parentElement || input;
    const boxRect = boxEl.getBoundingClientRect();
    if (barRect.width < 120 || barRect.height < 20) {
      composerGeoCacheRef.current = { geo: null, at: now };
````

#### Edit B45 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
    const sitOnInput = sitClipSeatRef.current;
    const seatYInContainer = (sitOnInput ? sitSeatRatioRef.current : 0.74) * s.spriteH;
    const seatLine = sitOnInput ? inputRect.top + 3 : barRect.top + 2;
    const perchY = Math.max(52, seatLine - seatYInContainer);
    const safeMinX = Math.max(barRect.left + 96, inputRect.left + 32);
````

**REPLACE WITH:**

````tsx
    const sitOnInput = sitClipSeatRef.current;
    const seatYInContainer = (sitOnInput ? sitSeatRatioRef.current : 0.74) * s.spriteH;
    const seatLine = sitOnInput ? boxRect.top : barRect.top + 2;
    const perchY = Math.max(52, seatLine - seatYInContainer);
    const safeMinX = Math.max(barRect.left + 96, inputRect.left + 32);
````

#### Edit B46 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
  }, []);

  useEffect(() => {
    const updateMetrics = () => {
      const s = simRef.current;
      const isCompact = window.innerWidth < 640;
      s.spriteW = isCompact ? 96 : 120;
      s.spriteH = isCompact ? 124 : 156;
      s.reducedMotion =
        typeof window.matchMedia === 'function' &&
````

**REPLACE WITH:**

````tsx
  }, []);

  const perchVisibleAt = (el: Element, x: number, y: number): boolean => {
    const hit = document.elementFromPoint(x, y);
    if (!hit) return false;
    if (containerRef.current && containerRef.current.contains(hit)) return true;
    return el === hit || el.contains(hit) || hit.contains(el);
  };

  /** Where the buddy sits for a given perch (null = that place is not on screen right now). */
  const getPerchGeometry = useCallback(
    (kind: PerchKind, forceRefresh = false): PerchGeometry | null => {
      if (kind === 'composer') {
        const g = getComposerGeometry(forceRefresh);
        return g ? { perchX: g.perchX, perchY: g.perchY, left: g.barRect.left, right: g.barRect.right } : null;
      }
      const s = simRef.current;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const seatInSprite = (sitClipSeatRef.current ? sitSeatRatioRef.current : 0.74) * s.spriteH;
      let el: Element | null = null;
      let line = 0;
      let left = 0;
      let right = 0;
      let perchX = 0;
      if (kind === 'dock') {
        el = document.querySelector('[role="tablist"][aria-label="Primary navigation"]');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        if (r.width < 150 || r.height < 30) return null;
        line = r.top;
        left = r.left;
        right = r.right;
        perchX = r.left + 8 + s.perchFrac * Math.max(0, r.width - 16 - s.spriteW);
      } else if (kind === 'search') {
        el = document.querySelector('input[placeholder="Search chats or messages..."]');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        if (r.width < 120 || r.height < 20) return null;
        line = r.top;
        left = r.left;
        right = r.right;
        perchX = r.left + 6 + s.perchFrac * Math.max(0, r.width - 12 - s.spriteW);
      } else {
        const h1s = document.querySelectorAll('h1');
        for (const h of Array.from(h1s)) {
          if ((h.textContent || '').trim() !== 'Chats') continue;
          const range = document.createRange();
          range.selectNodeContents(h);
          const r = range.getBoundingClientRect();
          if (r.width < 20 || r.height < 16) continue;
          el = h;
          // sits on top of the letters of the word "Chats" (lowercase letter tops)
          line = r.top + r.height * 0.38;
          left = r.left;
          right = r.right;
          perchX = r.left + r.width / 2 - s.spriteW / 2;
          break;
        }
        if (!el) return null;
      }
      if (line < 40 || line > vh - 8 || right < 0 || left > vw) return null;
      // Must really be visible (not covered by a sheet, dialog or another page).
      if (!perchVisibleAt(el, Math.min(vw - 2, Math.max(2, (left + right) / 2)), line + 5)) return null;
      const perchY = line - seatInSprite;
      // The head must stay on screen while sitting there.
      // (the reported head top is a slightly high estimate, so a few px of tolerance is safe)
      if (perchY + (sitTopRatioRef.current + 0.06) * s.spriteH < 0) return null;
      perchX = Math.max(2, Math.min(vw - s.spriteW - 2, perchX));
      return { perchX, perchY, left, right };
    },
    [getComposerGeometry]
  );

  useEffect(() => {
    const updateMetrics = () => {
      const s = simRef.current;
      const isCompact = window.innerWidth < 640;
      const k = Math.min(1.8, Math.max(0.6, selectedModelScale || 1));
      s.spriteW = Math.round((isCompact ? 96 : 120) * k);
      s.spriteH = Math.round((isCompact ? 124 : 156) * k);
      composerGeoCacheRef.current.at = 0;
      if (containerRef.current) {
        containerRef.current.style.width = `${s.spriteW}px`;
        containerRef.current.style.height = `${s.spriteH}px`;
      }
      s.reducedMotion =
        typeof window.matchMedia === 'function' &&
````

#### Edit B47 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
        s.initialized = true;
      } else if (s.behavior === 'ledgeSit') {
        const geo = getComposerGeometry(true);
        if (geo) {
          s.x = geo.perchX;
````

**REPLACE WITH:**

````tsx
        s.initialized = true;
      } else if (s.behavior === 'ledgeSit') {
        const geo = getPerchGeometry(s.perchKind, true);
        if (geo) {
          s.x = geo.perchX;
````

#### Edit B48 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
      window.visualViewport?.removeEventListener('scroll', updateMetrics);
    };
  }, [getComposerGeometry]);

  // Initial time-aware warm greeting via Gemini (at most once per session)
````

**REPLACE WITH:**

````tsx
      window.visualViewport?.removeEventListener('scroll', updateMetrics);
    };
  }, [getPerchGeometry, selectedModelScale]);

  // Initial time-aware warm greeting via Gemini (at most once per session)
````

#### Edit B49 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
      s.composerFocused = true;
      s.caretApproxX = geo.caretX;
      s.perchX = geo.perchX;
      s.perchY = geo.perchY;

      if (isKeyEvent) {
````

**REPLACE WITH:**

````tsx
      s.composerFocused = true;
      s.caretApproxX = geo.caretX;
      const onComposer =
        s.perchKind === 'composer' &&
        (s.behavior === 'approachComposer' || s.behavior === 'climb' || s.behavior === 'ledgeSit');
      if (onComposer) {
        s.perchX = geo.perchX;
        s.perchY = geo.perchY;
      }

      if (isKeyEvent) {
````

#### Edit B50 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
          !miniGameRef.current.active &&
          !s.reducedMotion &&
          s.behavior !== 'approachComposer' &&
          s.behavior !== 'climb' &&
          s.behavior !== 'ledgeSit'
        ) {
          s.targetX = geo.perchX;
          s.targetY = Math.min(getViewportBounds(s.spriteW, s.spriteH).maxY, geo.perchY + 34);
          setBehaviorState('approachComposer', 6000);
        } else if (s.behavior === 'ledgeSit' && fast) {
          s.excitedFlashUntil = now + 950;
          if (now - s.lastSpeechAt > 12000) {
````

**REPLACE WITH:**

````tsx
          !miniGameRef.current.active &&
          !s.reducedMotion &&
          !onComposer
        ) {
          s.perchKind = 'composer';
          s.perchSleep = false;
          s.falling = false;
          s.perchX = geo.perchX;
          s.perchY = geo.perchY;
          s.targetX = geo.perchX;
          s.targetY = Math.min(getViewportBounds(s.spriteW, s.spriteH).maxY, geo.perchY + 34);
          setBehaviorState('approachComposer', 6000);
        } else if (onComposer && s.behavior === 'ledgeSit' && fast) {
          s.excitedFlashUntil = now + 950;
          if (now - s.lastSpeechAt > 12000) {
````

#### Edit B51 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
    let disposed = false;

    const chooseNextAutonomousAction = (now: number) => {
      const s = simRef.current;
````

**REPLACE WITH:**

````tsx
    let disposed = false;

    /** Walk to a visible perch and sit there (optionally to nap). False = no perch on screen. */
    const goToPerch = (sleep: boolean): boolean => {
      const s = simRef.current;
      const kinds = [...PERCH_KINDS].sort(() => Math.random() - 0.5);
      for (const kind of kinds) {
        s.perchFrac = 0.12 + Math.random() * 0.76;
        const geo = getPerchGeometry(kind, true);
        if (!geo) continue;
        const b = getViewportBounds(s.spriteW, s.spriteH);
        s.perchKind = kind;
        s.perchSleep = sleep;
        s.perchX = geo.perchX;
        s.perchY = geo.perchY;
        s.targetX = Math.max(b.minX, Math.min(b.maxX, geo.perchX));
        s.targetY = Math.max(b.minY, Math.min(b.maxY, geo.perchY + 34));
        setBehaviorState('approachComposer', 7000);
        return true;
      }
      return false;
    };

    const leavePerch = () => {
      const s = simRef.current;
      s.perchSleep = false;
      setBehaviorState('wave', 1100);
      if (hopTimerId !== null) window.clearTimeout(hopTimerId);
      hopTimerId = window.setTimeout(() => {
        hopTimerId = null;
        if (disposed) return;
        const cur = simRef.current;
        if (cur.behavior === 'wave' || cur.behavior === 'ledgeSit') {
          const b = getViewportBounds(cur.spriteW, cur.spriteH);
          cur.falling = true;
          cur.vy = -180;
          cur.fallTargetY = Math.min(b.maxY, Math.max(b.minY, cur.y + (cur.perchKind === 'composer' ? 52 : 110)));
          setBehaviorState('hopDown', 1100);
        }
      }, 950);
    };

    const chooseNextAutonomousAction = (now: number) => {
      const s = simRef.current;
````

#### Edit B52 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
            : bounds.maxX - Math.random() * 80;
        s.targetY = Math.max(bounds.minY, Math.min(bounds.maxY, bounds.maxY - Math.random() * 140));
        setBehaviorState('run', 2400 + Math.random() * 1200);
      } else if (roll < 0.56) {
        s.peekSide = Math.random() < 0.5 ? 'left' : 'right';
````

**REPLACE WITH:**

````tsx
            : bounds.maxX - Math.random() * 80;
        s.targetY = Math.max(bounds.minY, Math.min(bounds.maxY, bounds.maxY - Math.random() * 140));
        setBehaviorState('walk', 3200 + Math.random() * 1600);
      } else if (roll < 0.56) {
        s.peekSide = Math.random() < 0.5 ? 'left' : 'right';
````

#### Edit B53 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
        setBehaviorState('curious', 2600 + Math.random() * 1600);
      } else if (roll < 0.8) {
        setBehaviorState('sit', 5000 + Math.random() * 4500);
      } else if (roll < 0.9 || (period === 'night' && roll < 0.96)) {
        setMood('sleepy');
````

**REPLACE WITH:**

````tsx
        setBehaviorState('curious', 2600 + Math.random() * 1600);
      } else if (roll < 0.8) {
        // Sit only on a real perch (chat box, tab bar, "Chats" title, search box).
        if (!goToPerch(false)) setBehaviorState('idle', 3000 + Math.random() * 2000);
      } else if (roll < 0.9 || (period === 'night' && roll < 0.96)) {
        setMood('sleepy');
````

#### Edit B54 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
      let targetLookX = s.pointerX;
      let hasLookTarget = now - s.pointerMovedAt < 3500 && s.pointerX > -500;
      if (s.behavior === 'ledgeSit' && s.composerFocused) {
        targetLookX = s.caretApproxX;
        hasLookTarget = true;
````

**REPLACE WITH:**

````tsx
      let targetLookX = s.pointerX;
      let hasLookTarget = now - s.pointerMovedAt < 3500 && s.pointerX > -500;
      if (s.behavior === 'ledgeSit' && s.perchKind === 'composer' && s.composerFocused) {
        targetLookX = s.caretApproxX;
        hasLookTarget = true;
````

#### Edit B55 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx

        if (s.behavior === 'ledgeSit') {
          const geo = getComposerGeometry();
          if (!geo) {
            setBehaviorState('hopDown', 900);
            s.falling = true;
            s.fallTargetY = bounds.maxY - 6;
            s.vy = -120;
          } else {
            s.x += (geo.perchX - s.x) * Math.min(1, dt * 10);
            s.y += (geo.perchY - s.y) * Math.min(1, dt * 10);
            s.facing = geo.caretX < s.x + s.spriteW * 0.5 ? -1 : 1;

            const silenceMs = now - Math.max(s.lastKeyAt, s.ledgeSatAt);
            if ((!s.composerFocused && silenceMs > 2600) || silenceMs > 5600) {
              setBehaviorState('wave', 1100);
              if (hopTimerId !== null) window.clearTimeout(hopTimerId);
              hopTimerId = window.setTimeout(() => {
                hopTimerId = null;
                if (disposed) return;
                if (simRef.current.behavior === 'wave' || simRef.current.behavior === 'ledgeSit') {
                  simRef.current.falling = true;
                  simRef.current.vy = -180;
                  simRef.current.fallTargetY = Math.min(
                    getViewportBounds(simRef.current.spriteW, simRef.current.spriteH).maxY,
                    simRef.current.y + 52
                  );
                  setBehaviorState('hopDown', 1100);
                }
              }, 950);
            }
          }
````

**REPLACE WITH:**

````tsx

        if (s.behavior === 'ledgeSit') {
          const geo = getPerchGeometry(s.perchKind);
          if (!geo) {
            s.perchSleep = false;
            setBehaviorState('hopDown', 900);
            s.falling = true;
            s.fallTargetY = Math.min(bounds.maxY, Math.max(bounds.minY, s.y + 110));
            s.vy = -120;
          } else {
            s.x += (geo.perchX - s.x) * Math.min(1, dt * 10);
            s.y += (geo.perchY - s.y) * Math.min(1, dt * 10);
            const typingHere = s.perchKind === 'composer' && (s.composerFocused || now - s.lastKeyAt < 8000);
            if (typingHere) {
              const cg = getComposerGeometry();
              if (cg) s.facing = cg.caretX < s.x + s.spriteW * 0.5 ? -1 : 1;
              const silenceMs = now - Math.max(s.lastKeyAt, s.ledgeSatAt);
              if ((!s.composerFocused && silenceMs > 2600) || silenceMs > 5600) leavePerch();
            } else if (now >= s.stateUntil) {
              leavePerch();
            }
          }
````

#### Edit B56 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
            s.squashY = 0.9;
            s.ledgeSatAt = now;
            setBehaviorState('ledgeSit', 60000);
          }
        } else if (s.behavior === 'approachComposer') {
          const geo = getComposerGeometry();
          if (!geo) {
            setBehaviorState('idle', 1600);
          } else {
            s.perchX = geo.perchX;
            s.perchY = geo.perchY;
            s.targetX = geo.perchX;
            s.targetY = Math.min(bounds.maxY, geo.perchY + 34);
          }
        } else if (
````

**REPLACE WITH:**

````tsx
            s.squashY = 0.9;
            s.ledgeSatAt = now;
            const typingNow = s.perchKind === 'composer' && (s.composerFocused || now - s.lastKeyAt < 8000);
            setBehaviorState(
              'ledgeSit',
              typingNow ? 60000 : s.perchSleep ? 14000 + Math.random() * 8000 : 7000 + Math.random() * 7000
            );
          }
        } else if (s.behavior === 'approachComposer') {
          const geo = getPerchGeometry(s.perchKind);
          if (!geo) {
            s.perchSleep = false;
            setBehaviorState('idle', 1600);
          } else {
            s.perchX = geo.perchX;
            s.perchY = geo.perchY;
            s.targetX = Math.max(bounds.minX, Math.min(bounds.maxX, geo.perchX));
            s.targetY = Math.max(bounds.minY, Math.min(bounds.maxY, geo.perchY + 34));
          }
        } else if (
````

#### Edit B57 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
        if (!s.falling && s.behavior !== 'ledgeSit' && s.behavior !== 'climb' && now >= s.stateUntil) {
          if (s.behavior === 'yawn') {
            setBehaviorState('sleep', 7500 + Math.random() * 5500);
          } else if (s.behavior === 'approachComposer') {
            s.climbStartX = s.x;
````

**REPLACE WITH:**

````tsx
        if (!s.falling && s.behavior !== 'ledgeSit' && s.behavior !== 'climb' && now >= s.stateUntil) {
          if (s.behavior === 'yawn') {
            // Naps happen only while sitting on a perch — never lying in the middle of the screen.
            if (!goToPerch(true)) setBehaviorState('idle', 2400);
          } else if (s.behavior === 'approachComposer') {
            s.climbStartX = s.x;
````

#### Edit B58 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
              s.facing = s.peekSide === 'left' ? 1 : -1;
            } else if (now < s.stateUntil - 600) {
              setBehaviorState(Math.random() < 0.45 ? 'sit' : 'idle', 2400);
            }
          } else {
````

**REPLACE WITH:**

````tsx
              s.facing = s.peekSide === 'left' ? 1 : -1;
            } else if (now < s.stateUntil - 600) {
              setBehaviorState('idle', 2400);
            }
          } else {
````

#### Edit B59 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
            }
            const speedCap =
              s.behavior === 'run' ? 185 : s.behavior === 'approachComposer' ? 128 : 74;
            const slowFactor = Math.min(1, dist / 28);
            const targetVx = now < s.turnPauseUntil ? 0 : (dx / dist) * speedCap * slowFactor;
````

**REPLACE WITH:**

````tsx
            }
            const speedCap =
              s.behavior === 'run' ? 130 : s.behavior === 'approachComposer' ? 128 : 74;
            const slowFactor = Math.min(1, dist / 28);
            const targetVx = now < s.turnPauseUntil ? 0 : (dx / dist) * speedCap * slowFactor;
````

#### Edit B60 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
        }

        if (s.behavior === 'sleep') {
          sleepTick += dt;
          if (sleepTick > 2.4) {
````

**REPLACE WITH:**

````tsx
        }

        if (s.behavior === 'sleep' || (s.behavior === 'ledgeSit' && s.perchSleep)) {
          sleepTick += dt;
          if (sleepTick > 2.4) {
````

#### Edit B61 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
      let desiredPupilX = 0;
      let desiredPupilY = 0;
      if (s.behavior === 'ledgeSit' && s.composerFocused) {
        const dxCare = s.caretApproxX - eyeCenterX;
        desiredPupilX = Math.max(-1, Math.min(1, dxCare / 120));
````

**REPLACE WITH:**

````tsx
      let desiredPupilX = 0;
      let desiredPupilY = 0;
      if (s.behavior === 'ledgeSit' && s.perchKind === 'composer' && s.composerFocused) {
        const dxCare = s.caretApproxX - eyeCenterX;
        desiredPupilX = Math.max(-1, Math.min(1, dxCare / 120));
````

#### Edit B62 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
        pose.shadowOpacity = 0.1;
        pose.shadowScale = 0.65;
      } else if (s.behavior === 'ledgeSit') {
        const silenceMs = now - Math.max(s.lastKeyAt, s.ledgeSatAt);
````

**REPLACE WITH:**

````tsx
        pose.shadowOpacity = 0.1;
        pose.shadowScale = 0.65;
      } else if (s.behavior === 'ledgeSit' && s.perchSleep) {
        pose.sittingPose = true;
        pose.sleepingPose = true;
        pose.expression = 'sleeping';
        badgeMode = 'zzz';
        pose.shadowOpacity = 0;
      } else if (s.behavior === 'ledgeSit') {
        const silenceMs = now - Math.max(s.lastKeyAt, s.ledgeSatAt);
````

#### Edit B63 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
      }
      if (glb3DRef.current) {
        glb3DRef.current.applyPose(pose, badgeMode, s.behavior);
      }
````

**REPLACE WITH:**

````tsx
      }
      if (glb3DRef.current) {
        glb3DRef.current.applyPose(pose, badgeMode, s.behavior === 'ledgeSit' && s.perchSleep ? 'sleep' : s.behavior);
      }
````

#### Edit B64 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isMounted, mood, getComposerGeometry, setBehaviorState, spawnParticle, triggerSmartCompanionReaction]);

  const triggerPetReaction = useCallback(() => {
````

**REPLACE WITH:**

````tsx
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isMounted, mood, getComposerGeometry, getPerchGeometry, setBehaviorState, spawnParticle, triggerSmartCompanionReaction]);

  const triggerPetReaction = useCallback(() => {
````

#### Edit B65 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
    if (d.movedDistance > 10) {
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      const geo = getComposerGeometry();
      if (geo && Math.abs(s.y - geo.perchY) < 42 && s.x >= geo.barRect.left && s.x <= geo.barRect.right - 40) {
        s.x = Math.max(geo.barRect.left + 12, Math.min(geo.barRect.right - s.spriteW - 60, s.x));
        s.y = geo.perchY;
        s.ledgeSatAt = Date.now();
````

**REPLACE WITH:**

````tsx
    if (d.movedDistance > 10) {
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      // Dropped on a perch (chat box, tab bar, "Chats" title, search box) → sit there.
      for (const kind of PERCH_KINDS) {
        const width0 = getPerchGeometry(kind, true);
        if (!width0) continue;
        const reachableY = Math.max(bounds.minY, Math.min(bounds.maxY, width0.perchY));
        if (Math.abs(s.y - reachableY) >= 42 || s.x + s.spriteW * 0.5 < width0.left || s.x + s.spriteW * 0.5 > width0.right) continue;
        const span = Math.max(1, width0.right - width0.left - 16 - s.spriteW);
        s.perchFrac = Math.max(0, Math.min(1, (s.x - width0.left - 8) / span));
        const geo = getPerchGeometry(kind, true);
        if (!geo) continue;
        s.perchKind = kind;
        s.perchSleep = false;
        s.x = geo.perchX;
        s.y = geo.perchY;
        s.ledgeSatAt = Date.now();
````

#### Edit B66 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
                      sitClipSeatRef.current = Boolean(report.sitClip);
                      sitSeatRatioRef.current = 0.94;
                      composerGeoCacheRef.current.at = 0;
                      setGlbStatus('ready');
````

**REPLACE WITH:**

````tsx
                      sitClipSeatRef.current = Boolean(report.sitClip);
                      sitSeatRatioRef.current = 0.94;
                      sitTopRatioRef.current = 0.1;
                      composerGeoCacheRef.current.at = 0;
                      setGlbStatus('ready');
````

#### Edit B67 — `src/components/P2PBuddyChitanda.tsx`

**FIND:**

````tsx
                      sitClipSeatRef.current = Boolean(report.sitClip);
                      sitSeatRatioRef.current = report.seatRatio ?? 0.94;
                      composerGeoCacheRef.current.at = 0;
                      setGlbStatus('ready');
````

**REPLACE WITH:**

````tsx
                      sitClipSeatRef.current = Boolean(report.sitClip);
                      sitSeatRatioRef.current = report.seatRatio ?? 0.94;
                      sitTopRatioRef.current = report.sitTopRatio ?? 0.1;
                      composerGeoCacheRef.current.at = 0;
                      setGlbStatus('ready');
````

---

## Part C — Check after applying

1. `npm run lint` and `npm run build` pass.
2. On the chat list, leave the buddy alone for 1–2 minutes. She walks around and then sits on the top edge of the bottom tab bar, on the "Chats" title, or on top of the search box. She never sits in empty space. Sometimes she naps on a spot ("z z"), then hops down and walks again. Check on a phone (< 640 px) and on desktop.
3. Drag her and drop her on the search box, the tab bar or the "Chats" title: she sits there. Drop her anywhere else: she stands.
4. Open a chat and type: she **walks** (no running) to the message box and sits exactly on the text box's border line.
5. Admin → Buddy Models: choose a model file, move the **Model size** slider (the preview grows and shrinks next to the dashed default box), and save. Change the **Size** of an existing model in the list. As a user who owns that model, it appears at the new size.
6. Upload a new model that is not "Free for all": a normal user does **not** see it in Settings → Buddy Model. After they redeem a code for it, it appears and can be selected.
