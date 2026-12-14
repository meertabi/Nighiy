# Round 22: emote wheel tap goes only to the wheel, Buddy Sound removed, fast "Open in P2P Books", smooth Books settings, no backend info for users, admin per-user buddy revoke

Apply this on top of Round 21 (commit `1844d2f`). It has 1 new file and exact edits to 17 existing files.

**Rules for applying:**
- Apply EVERYTHING exactly as written. Create the new file with exactly this content. Make the exact edits below, in order.
- Do not rewrite, reorder, "simplify" or refactor anything. Do not touch any other file.
- **No database or `src/db/schema.ts` changes.** The per-user revoke is stored inside the EXISTING `buddy_user_models.unlocked_json` column (see section 6). Do NOT add tables or columns.
- Do NOT commit `.data/`. No new npm packages.

## 1. Emote wheel: tapping a slot only plays the animation

**Problem:** with the Miko emote wheel open, tapping a number plays the animation, but the tap ALSO hits whatever is behind the wheel. For example, a chat or user profile opens.

**Cause:**
- The wheel (`BuddyEmoteWheel`, a full-screen `fixed inset-0` overlay) picks the slot in `onPointerUp` and closes itself right away.
- The browser then still sends the rest of the same tap: the `click`, plus on phones the extra `mousedown` / `mouseup`.
- The wheel is already gone, so those events land on the element behind it.

**Fix (`src/components/BuddyEmoteWheel.tsx`):**
- New `shieldGhostClicks()`. For 600 ms after a pick, it adds capture-phase `window` listeners that swallow `click`, `dblclick`, `auxclick`, `mousedown`, `mouseup` and `contextmenu`, using `preventDefault`, `stopPropagation` and `stopImmediatePropagation`. Then the listeners remove themselves.
- It is called when a slot is tapped, when you tap outside the ring to close the wheel, and on the long-press slide-and-release pick.
- The overlay's own `pointerup` also calls `preventDefault` / `stopPropagation`, and an `onClick` on the overlay swallows clicks on it.
- Normal taps work again right after the 600 ms. Everything else is unchanged: the arm delay, slide-to-pick, keys, and the ‹ › page buttons.

## 2. "Buddy Sound" removed for good (Buddy Voice stays)

- `IosSettingsSheet.tsx`: the **Buddy Sound** row and its `onSetBuddySound` prop are removed. The **Buddy Voice** row stays exactly as it is.
- `ChatWorkspace.tsx`: the `setBuddySoundEnabled` import and the `onSetBuddySound` prop are removed.
- `P2PBuddyChitanda.tsx`: all 11 `playBuddySfx(...)` calls and the import are removed. These were the little beep sound effects. Voice lines (`speak(...)`) are untouched.
- `src/lib/buddySfx.ts`: `playBuddySfx` and its tone code are removed. The call guard (`setBuddyAudioBlockedForCall`, `suspendBuddyAudio`, `closeBuddyAudio`) stays, because `CallContext.tsx` uses it and it also blocks Buddy Voice during calls.
- `src/lib/p2pBuddyPrefs.ts`: the `soundEnabled` pref and `setBuddySoundEnabled` are removed. An old saved `soundEnabled` value in localStorage is simply ignored.

## 3. "Open in P2P Books" (AI Translate) is fast

**Problem:** after tapping "Open in P2P Books", it took a long time before anything showed.

**Causes:**
- The studio downloaded the WHOLE translated EPUB first, showing only a tiny spinner, and only then opened P2P Books.
- It downloaded again every time, even for a book that was already in the library.
- On the server, after a restart (Cloud Run), the download route restored the original EPUB, the big checkpoint JSON AND the output from Cloud SQL, although only the output is needed.

**Fix:**
- `AITranslateStudio.tsx`: `handleOpenInBooks` now calls the new `requestOpenRemoteInBooks(...)`, so P2P Books opens immediately and does the download itself. The download is streamed with progress, using `Content-Length` or the existing `X-File-Size` header. The key is `translate:<jobId>:<updatedAt>`.
- `src/lib/books/bookSync.ts`: adds a `PendingOpen` type (a file already on the device, or a `fetchFile` download plus `key` / `name`), `requestOpenRemoteInBooks`, and a small localStorage map `p2p_books_opened_from_v1` (`uid|key` → book hash, at most 200 entries). `requestOpenInBooks(file)` still works as before.
- `P2PBooks.tsx`:
  - If the same translation was added before and its file is still on the device, the book opens **instantly**, with no download.
  - Otherwise the top pill shows "Downloading NN%". After the download, the book is imported and opened as before, and the key is remembered.
- `ChatWorkspace.tsx`: if a call is active, the pending request is dropped, so the book does not pop open later.
- `server/translate.ts` (`GET /jobs/:jobId/download`): Cloud SQL restore fetches ONLY the finished EPUB first. The original EPUB and the checkpoint are fetched only if the output is missing, for the rebuild fallback.

## 4. P2P Books "Themes & Settings" (⋯) runs smoothly

**Problem:** in the reader, opening ⋯ → Themes & Settings felt like 10–15 fps on a 120 Hz phone. It was normal again after going back.

**Cause:**
- The library's animated "liquid water" background (`.pb-water`, 3 huge drifting blobs with infinite CSS animations) keeps running UNDER the open reader. The reader covers it, so nobody sees it.
- It still makes the GPU produce a new frame every vsync. With the big glass settings sheet (`backdrop-filter: blur`) on top, every one of those frames also re-blurs the whole sheet.
- Measured in Chrome: with the sheet open, the compositor was busy about 580 ms out of every 3 s, even when idle. With the fix it is close to 0.

**Fix:**
- `P2PBooks.tsx`: the library root gets the class `pb-reading` while a book is open. It gets `pb-calm` while a library sheet is open (book actions, info, sort menu, Add to Home, share prompt).
- `books.css`: `.pb-root.pb-reading > .pb-water { display: none; }` and `.pb-root.pb-calm > .pb-water i { animation-play-state: paused; }`.
- The glass look is unchanged.

## 5. No backend info in the user's account settings

- `AccountSettingsPage.tsx`:
  - The "One-to-One Voice Calling" row now just says **Active** (or "Active · linked with <email>" when Google is linked; the Unlink button stays).
  - The storage line "Backblaze B2 cloud media storage + Cloud SQL link persistence active (… GB temp host buffer free)" is removed.
  - For premium users, "Infra capacity (… free)" is replaced with the plain remaining size.
- `server/config.ts`: `getUserStorageStatus` returns `providerNotice: ''`, so users never receive that text. The admin dashboard still shows it, because it reads the infrastructure notice from its own endpoints.
- `PrivacySettingsPage.tsx`: "…enforced by backend API permissions and real-time WebSocket filters." becomes "…enforced on our servers."

## 6. Admin: revoke any buddy from one specific user (never Nezuko)

**Server (`server/buddyModels.ts`):**
- In `buddy_user_models.unlocked_json`, an entry written as `"!<modelId>"` means "revoked for this user". `readUserRow` now returns `{ unlocked, revoked, selected }`. `writeUserRow` keeps the revoked list, never stores Nezuko (`neziko`) as revoked, and clears the selection if it points to a revoked model. This keeps the Cloud SQL schema exactly the same.
- `getUserBuddyState` hides revoked models, even "Free for all" ones. If the selected buddy was revoked, the user falls back to Nezuko.
- `redeemBuddyCode`:
  - Re-redeeming the SAME old code cannot bring a revoked buddy back. The error is "This buddy was removed from your account by the administrator."
  - A NEW code from the admin does give it back.
- New functions:
  - `adminGetUserBuddies(userId)`: each model with its access `unlocked` / `free` / `revoked` / `none`, plus the selected one.
  - `adminSetUserBuddy(userId, modelId, 'revoke' | 'restore')`: refuses Nezuko with "Nezuko is the free default buddy and can't be revoked."

**Routes (`server/routes.ts`, admin only):**
- `GET /api/khuljasimsim/buddy-users/:userId`
- `POST /api/khuljasimsim/buddy-users/:userId` with body `{ modelId, action }`.

After a change, the server sends the WebSocket event `buddy:models_updated` to that user. `ChatWorkspace.tsx` handles it by calling `fetchBuddyModels()`, so the open app updates immediately and a revoked buddy disappears.

**Admin UI:**
- New `src/components/AdminBuddyUserAccess.tsx`, a card "Revoke a buddy from one user", shown at the bottom of the Buddy Models tab (`AdminBuddyModelsTab.tsx`).
- How it works:
  - Search a user (by @username, name or user code; it uses the existing `/khuljasimsim/users?q=`) and pick them.
  - Their buddies are listed. Nezuko shows a lock and "Free default · can't be revoked", with no button.
  - Every other model shows its status, with **Revoke** (with a confirm) or **Give back**.


### New file: `src/components/AdminBuddyUserAccess.tsx`

```tsx
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Ban, Check, Loader2, Lock, Search, UserRound } from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';

/**
 * Admin → Buddy Models → "Revoke a buddy from one user".
 * Find a user, see which buddies they have, and revoke any of them (or give it back).
 * Nezuko is the built-in free buddy: always available, never revocable.
 */

interface FoundUser {
  id: string;
  username: string;
  displayName: string;
  userCode: string;
}

type Access = 'unlocked' | 'free' | 'revoked' | 'none';

interface UserBuddyModel {
  id: string;
  name: string;
  status: string;
  isFree: boolean;
  access: Access;
  selected: boolean;
}

interface UserBuddies {
  userId: string;
  builtin: { id: string; name: string; selected: boolean };
  models: UserBuddyModel[];
}

const card = 'rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 p-5 space-y-4';
const input =
  'w-full h-10 pl-9 pr-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B141A] text-sm text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#00A884]/50';
const btnGhost =
  'px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50';

const ACCESS_TEXT: Record<Access, string> = {
  unlocked: 'Has it (code)',
  free: 'Has it (free for all)',
  revoked: 'Revoked',
  none: 'Not unlocked',
};

export function AdminBuddyUserAccess() {
  const { showToast } = useToast();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<FoundUser[]>([]);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState<FoundUser | null>(null);
  const [buddies, setBuddies] = useState<UserBuddies | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const searchSeq = useRef(0);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2 || (picked && q === `@${picked.username}`)) {
      setResults([]);
      return;
    }
    const seq = ++searchSeq.current;
    const t = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await adminApiRequest<{ users: FoundUser[] }>(
          `/khuljasimsim/users?q=${encodeURIComponent(q.replace(/^@/, ''))}`
        );
        if (seq === searchSeq.current) setResults((res.users || []).slice(0, 8));
      } catch (err) {
        if (seq === searchSeq.current) showToast(err instanceof Error ? err.message : 'Search failed.', 'error');
      } finally {
        if (seq === searchSeq.current) setSearching(false);
      }
    }, 300);
    return () => window.clearTimeout(t);
  }, [query, picked, showToast]);

  const loadBuddies = useCallback(
    async (u: FoundUser) => {
      setLoading(true);
      try {
        setBuddies(await adminApiRequest<UserBuddies>(`/khuljasimsim/buddy-users/${encodeURIComponent(u.id)}`));
      } catch (err) {
        setBuddies(null);
        showToast(err instanceof Error ? err.message : 'Unable to load this user’s buddies.', 'error');
      } finally {
        setLoading(false);
      }
    },
    [showToast]
  );

  const pick = (u: FoundUser) => {
    setPicked(u);
    setQuery(`@${u.username}`);
    setResults([]);
    void loadBuddies(u);
  };

  const setAccess = async (m: UserBuddyModel, action: 'revoke' | 'restore') => {
    if (!picked) return;
    if (action === 'revoke' && !window.confirm(`Revoke “${m.name}” from @${picked.username}?`)) return;
    setBusyId(m.id);
    try {
      const res = await adminApiRequest<UserBuddies>(`/khuljasimsim/buddy-users/${encodeURIComponent(picked.id)}`, {
        method: 'POST',
        body: JSON.stringify({ modelId: m.id, action }),
      });
      setBuddies(res);
      showToast(
        action === 'revoke' ? `${m.name} revoked from @${picked.username}.` : `${m.name} given back to @${picked.username}.`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className={card} data-testid="buddy-user-access">
      <div>
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Revoke a buddy from one user</h3>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
          Search a user, then revoke any buddy they have. It disappears from their app right away (if it was selected, Nezuko
          takes over) and the same old code can’t bring it back. Nezuko is the free default buddy and can’t be revoked.
        </p>
      </div>

      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          className={input}
          placeholder="Search by @username, name or user code"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (picked) {
              setPicked(null);
              setBuddies(null);
            }
          }}
          aria-label="Search user for buddy access"
        />
        {searching && <Loader2 className="w-4 h-4 animate-spin text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />}
        {results.length > 0 && (
          <div className="absolute z-20 left-0 right-0 mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B141A] shadow-lg overflow-hidden">
            {results.map((u) => (
              <button
                key={u.id}
                type="button"
                onClick={() => pick(u)}
                className="w-full px-3 py-2 text-left text-sm flex items-center gap-2 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <UserRound className="w-4 h-4 text-slate-400 shrink-0" />
                <span className="font-semibold text-slate-900 dark:text-white truncate">{u.displayName || u.username}</span>
                <span className="text-xs text-slate-500 truncate">@{u.username}</span>
                <span className="ml-auto text-[11px] font-mono text-slate-400">{u.userCode}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {picked && (
        <div className="rounded-xl border border-slate-100 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
          {loading && (
            <div className="px-3 py-3 text-xs text-slate-500 flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading…
            </div>
          )}
          {!loading && buddies && (
            <>
              <div className="px-3 py-2.5 flex items-center gap-2 text-xs" data-buddy-row={buddies.builtin.id}>
                <span className="font-semibold text-slate-900 dark:text-white">{buddies.builtin.name}</span>
                {buddies.builtin.selected && <span className="text-[#00A884] font-semibold">· in use</span>}
                <span className="ml-auto inline-flex items-center gap-1 text-slate-500">
                  <Lock className="w-3.5 h-3.5" /> Free default · can’t be revoked
                </span>
              </div>
              {buddies.models.length === 0 && <div className="px-3 py-3 text-xs text-slate-500">No other buddy models yet.</div>}
              {buddies.models.map((m) => {
                const has = m.access === 'unlocked' || m.access === 'free';
                return (
                  <div key={m.id} className="px-3 py-2.5 flex items-center gap-2 text-xs" data-buddy-row={m.id}>
                    <span className="font-semibold text-slate-900 dark:text-white truncate">{m.name}</span>
                    {m.selected && <span className="text-[#00A884] font-semibold">· in use</span>}
                    {m.status !== 'live' && <span className="text-slate-400">· hidden</span>}
                    <span
                      className={`ml-auto whitespace-nowrap ${
                        m.access === 'revoked' ? 'text-red-600 dark:text-red-400 font-semibold' : 'text-slate-500'
                      }`}
                    >
                      {ACCESS_TEXT[m.access]}
                    </span>
                    {has ? (
                      <button
                        type="button"
                        className={`${btnGhost} text-red-600 dark:text-red-400`}
                        disabled={busyId === m.id}
                        onClick={() => void setAccess(m, 'revoke')}
                      >
                        {busyId === m.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Ban className="w-3.5 h-3.5" />}
                        Revoke
                      </button>
                    ) : m.access === 'revoked' ? (
                      <button
                        type="button"
                        className={btnGhost}
                        disabled={busyId === m.id}
                        onClick={() => void setAccess(m, 'restore')}
                      >
                        {busyId === m.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                        Give back
                      </button>
                    ) : (
                      <span className="w-[74px]" />
                    )}
                  </div>
                );
              })}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default AdminBuddyUserAccess;
```


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `server/buddyModels.ts`

**Edit 1** — in `server/buddyModels.ts` replace this block:

```ts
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

```

with:

```ts
    .all() as unknown as BuddyModelRow[];
}

/**
 * unlocked_json keeps the user's unlocked model ids. An entry written as "!<id>" means the admin
 * revoked that model for this user (it stays hidden even if it is "Free for all", and the same old
 * code can't bring it back). Kept inside the existing column so the Cloud SQL schema is unchanged.
 */
const REVOKED_PREFIX = '!';

function readUserRow(userId: string): { unlocked: string[]; revoked: string[]; selected: string | null } {
  const r = db
    .prepare('SELECT unlocked_json, selected_model_id FROM buddy_user_models WHERE user_id = ?')
    .get(userId) as { unlocked_json?: string; selected_model_id?: string | null } | undefined;
  let entries: string[] = [];
  try {
    const parsed = JSON.parse(r?.unlocked_json || '[]');
    if (Array.isArray(parsed)) entries = parsed.map(String);
  } catch {
    entries = [];
  }
  const revoked = entries.filter((e) => e.startsWith(REVOKED_PREFIX)).map((e) => e.slice(REVOKED_PREFIX.length));
  const unlocked = entries.filter((e) => !e.startsWith(REVOKED_PREFIX) && !revoked.includes(e));
  return { unlocked, revoked, selected: r?.selected_model_id || null };
}

function writeUserRow(userId: string, unlocked: string[], selected: string | null, revoked?: string[]): void {
  const rev = Array.from(new Set(revoked ?? readUserRow(userId).revoked)).filter((id) => id && id !== BUILTIN_MODEL_ID);
  const unl = Array.from(new Set(unlocked)).filter((id) => !rev.includes(id));
  const entries = [...unl, ...rev.map((id) => REVOKED_PREFIX + id)];
  db.prepare(
    `INSERT INTO buddy_user_models (user_id, unlocked_json, selected_model_id, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET unlocked_json = excluded.unlocked_json,
       selected_model_id = excluded.selected_model_id, updated_at = excluded.updated_at`
  ).run(userId, JSON.stringify(entries), selected && rev.includes(selected) ? null : selected, nowIso());
  pgUpsertUser(userId);
}

```

**Edit 2** — in `server/buddyModels.ts` replace this block:

```ts
  selectedId: string;
  sharedClipsUrl: string;
} {
  const { unlocked, selected } = readUserRow(userId);
  const models: PublicBuddyModel[] = [
    {
      ...BUILTIN_MODEL,
```

with:

```ts
  selectedId: string;
  sharedClipsUrl: string;
} {
  const { unlocked, revoked, selected } = readUserRow(userId);
  const models: PublicBuddyModel[] = [
    {
      ...BUILTIN_MODEL,
```

**Edit 3** — in `server/buddyModels.ts` replace this block:

```ts
  ];
  for (const r of listModelRows()) {
    if (r.status !== 'live') continue;
    const isFree = Number(r.is_free) === 1;
    // A model stays invisible to a user until they unlock it with a redeem code
    // (or the admin marks it "Free for all").
```

with:

```ts
  ];
  for (const r of listModelRows()) {
    if (r.status !== 'live') continue;
    // Revoked for this user by the admin (Nezuko, the built-in buddy, can never be revoked).
    if (revoked.includes(r.id)) continue;
    const isFree = Number(r.is_free) === 1;
    // A model stays invisible to a user until they unlock it with a redeem code
    // (or the admin marks it "Free for all").
```

**Edit 4** — in `server/buddyModels.ts` replace this block:

```ts
  const already = db
    .prepare('SELECT 1 AS x FROM buddy_code_redemptions WHERE code_id = ? AND user_id = ?')
    .get(row.id, userId);
  const { unlocked, selected } = readUserRow(userId);
  const newlyUnlocked = modelIds.filter((id) => !unlocked.includes(id));

  if (!already) {
```

with:

```ts
  const already = db
    .prepare('SELECT 1 AS x FROM buddy_code_redemptions WHERE code_id = ? AND user_id = ?')
    .get(row.id, userId);
  const { unlocked, revoked, selected } = readUserRow(userId);
  // A buddy the admin revoked can't come back with the same old code (a new code from the admin does).
  if (already) {
    const blocked = modelIds.filter((id) => revoked.includes(id));
    if (blocked.length > 0 && blocked.length === modelIds.length) {
      throw new Error('This buddy was removed from your account by the administrator.');
    }
    modelIds = modelIds.filter((id) => !revoked.includes(id));
  }
  const newlyUnlocked = modelIds.filter((id) => !unlocked.includes(id));

  if (!already) {
```

**Edit 5** — in `server/buddyModels.ts` replace this block:

```ts
    );
  }

  writeUserRow(userId, [...unlocked, ...modelIds], selected);
  const names = listModelRows()
    .filter((m) => newlyUnlocked.includes(m.id))
    .map((m) => m.name);
```

with:

```ts
    );
  }

  writeUserRow(
    userId,
    [...unlocked, ...modelIds],
    selected,
    revoked.filter((id) => !modelIds.includes(id))
  );
  const names = listModelRows()
    .filter((m) => newlyUnlocked.includes(m.id))
    .map((m) => m.name);
```

**Edit 6** — in `server/buddyModels.ts` replace this block:

```ts
  return Number(r?.n || 0);
}

export function adminListBuddy() {
  const models = listModelRows().map((r) => ({
    id: r.id,
```

with:

```ts
  return Number(r?.n || 0);
}

/** Admin: which buddies one user has (for the per-user revoke list). */
export function adminGetUserBuddies(userId: string) {
  const uid = String(userId || '').trim();
  if (!uid) throw new Error('User not found.');
  const { unlocked, revoked, selected } = readUserRow(uid);
  const models = listModelRows().map((r) => {
    const isFree = Number(r.is_free) === 1;
    const access = revoked.includes(r.id)
      ? 'revoked'
      : unlocked.includes(r.id)
        ? 'unlocked'
        : isFree
          ? 'free'
          : 'none';
    return {
      id: r.id,
      name: r.name,
      status: r.status,
      isFree,
      access,
      selected: selected === r.id,
    };
  });
  return {
    userId: uid,
    builtin: { id: BUILTIN_MODEL_ID, name: BUILTIN_MODEL.name, selected: !selected || !models.some((m) => m.selected) },
    models,
  };
}

/**
 * Admin: revoke one buddy from one user (or give it back). Nezuko is the built-in free buddy and is
 * never revoked. A revoked buddy disappears from the user's app (if it was selected, Nezuko takes over).
 */
export async function adminSetUserBuddy(userId: string, modelId: string, action: string) {
  await ensureBuddyHydrated();
  const uid = String(userId || '').trim();
  const id = String(modelId || '').trim();
  if (!uid) throw new Error('User not found.');
  if (!id) throw new Error('Pick a buddy.');
  if (id === BUILTIN_MODEL_ID) throw new Error('Nezuko is the free default buddy and can’t be revoked.');
  if (!listModelRows().some((r) => r.id === id)) throw new Error('This buddy model does not exist.');
  const { unlocked, revoked, selected } = readUserRow(uid);
  if (action === 'revoke') {
    writeUserRow(
      uid,
      unlocked.filter((x) => x !== id),
      selected === id ? null : selected,
      [...revoked, id]
    );
  } else if (action === 'restore' || action === 'grant') {
    writeUserRow(
      uid,
      [...unlocked, id],
      selected,
      revoked.filter((x) => x !== id)
    );
  } else {
    throw new Error('Unknown action.');
  }
  return adminGetUserBuddies(uid);
}

export function adminListBuddy() {
  const models = listModelRows().map((r) => ({
    id: r.id,
```


### File: `server/config.ts`

**Edit 7** — in `server/config.ts` replace this block:

```ts
      quotaReached: infra.maxSupportableFileBytes <= 0,
      infraFreeBytes: infra.infraFreeBytes,
      storageProvider: infra.storageProvider,
      providerNotice: infra.providerNotice,
    };
  }

```

with:

```ts
      quotaReached: infra.maxSupportableFileBytes <= 0,
      infraFreeBytes: infra.infraFreeBytes,
      storageProvider: infra.storageProvider,
      providerNotice: '', // backend details stay in the admin panel only
    };
  }

```

**Edit 8** — in `server/config.ts` replace this block:

```ts
    quotaReached: usedBytes >= freeQuotaBytes || infra.maxSupportableFileBytes <= 0,
    infraFreeBytes: infra.infraFreeBytes,
    storageProvider: infra.storageProvider,
    providerNotice: infra.providerNotice,
  };
}

```

with:

```ts
    quotaReached: usedBytes >= freeQuotaBytes || infra.maxSupportableFileBytes <= 0,
    infraFreeBytes: infra.infraFreeBytes,
    storageProvider: infra.storageProvider,
    providerNotice: '', // backend details stay in the admin panel only
  };
}

```


### File: `server/routes.ts`

**Edit 9** — in `server/routes.ts` replace this block:

```ts
  adminDeleteBuddyModel,
  adminBuddyCloudCheck,
  adminListBuddy,
  adminSaveBuddyModel,
  adminUpdateBuddyCode,
  ensureBuddyHydrated,
```

with:

```ts
  adminDeleteBuddyModel,
  adminBuddyCloudCheck,
  adminListBuddy,
  adminGetUserBuddies,
  adminSetUserBuddy,
  adminSaveBuddyModel,
  adminUpdateBuddyCode,
  ensureBuddyHydrated,
```

**Edit 10** — in `server/routes.ts` replace this block:

```ts
    res.json(adminListBuddy());
  });

  router.post('/khuljasimsim/buddy-cloud-check', requireAdmin, async (_req: AuthedRequest, res) => {
    try {
      const result = await adminBuddyCloudCheck();
```

with:

```ts
    res.json(adminListBuddy());
  });

  // Per-user buddy access: the admin can revoke any buddy from one user (never Nezuko).
  router.get('/khuljasimsim/buddy-users/:userId', requireAdmin, async (req: AuthedRequest, res) => {
    try {
      await ensureBuddyHydrated();
      const uid = String(req.params.userId || '');
      const exists = db.prepare('SELECT 1 AS x FROM profiles WHERE id = ?').get(uid);
      if (!exists) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }
      res.json(adminGetUserBuddies(uid));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to load this user’s buddies.' });
    }
  });

  router.post('/khuljasimsim/buddy-users/:userId', requireAdmin, async (req: AuthedRequest, res) => {
    try {
      const uid = String(req.params.userId || '');
      const exists = db.prepare('SELECT 1 AS x FROM profiles WHERE id = ?').get(uid);
      if (!exists) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }
      const body = (req.body || {}) as { modelId?: unknown; action?: unknown };
      const result = await adminSetUserBuddy(uid, String(body.modelId || ''), String(body.action || ''));
      // The user's open app refreshes its buddy list right away (a revoked buddy disappears).
      sendToUser(uid, 'buddy:models_updated', { at: Date.now() });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update this user’s buddies.' });
    }
  });

  router.post('/khuljasimsim/buddy-cloud-check', requireAdmin, async (_req: AuthedRequest, res) => {
    try {
      const result = await adminBuddyCloudCheck();
```


### File: `server/translate.ts`

**Edit 11** — in `server/translate.ts` replace this block:

```ts
      return;
    }

    // 2. Restore translated EPUB (or checkpoint + original) from Cloud SQL persistent storage
    if (isCloudSqlActive()) {
      await hydrateTranslateJobFilesFromCloud(row.id, {
        includeOutput: true,
        includeCheckpoint: true,
        includeOriginal: true,
      });
      if (fs.existsSync(outPath)) {
        const stat = fs.statSync(outPath);
        res.setHeader('Content-Type', 'application/epub+zip');
```

with:

```ts
      return;
    }

    // 2. Restore the translated EPUB from Cloud SQL persistent storage. Only the finished EPUB is
    //    fetched first — pulling the original book + the big checkpoint too made "Download" and
    //    "Open in P2P Books" very slow after a server restart. Those come only if the EPUB is missing.
    if (isCloudSqlActive()) {
      await hydrateTranslateJobFilesFromCloud(row.id, {
        includeOutput: true,
        includeCheckpoint: false,
        includeOriginal: false,
      });
      if (!fs.existsSync(outPath)) {
        await hydrateTranslateJobFilesFromCloud(row.id, {
          includeOutput: true,
          includeCheckpoint: true,
          includeOriginal: true,
        });
      }
      if (fs.existsSync(outPath)) {
        const stat = fs.statSync(outPath);
        res.setHeader('Content-Type', 'application/epub+zip');
```


### File: `src/components/AITranslateStudio.tsx`

**Edit 12** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
import { getAuthToken, notifyRateLimited, parseRetryAfterHeader } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';
import { useBackHandler } from '../hooks/useBackHandler.ts';
import { requestOpenInBooks } from '../lib/books/bookSync.ts';

export type SupportedLanguage =
  | 'English'
```

with:

```tsx
import { getAuthToken, notifyRateLimited, parseRetryAfterHeader } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';
import { useBackHandler } from '../hooks/useBackHandler.ts';
import { requestOpenRemoteInBooks } from '../lib/books/bookSync.ts';

export type SupportedLanguage =
  | 'English'
```

**Edit 13** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
  };

  const [openingInBooksId, setOpeningInBooksId] = useState<string | null>(null);
  const handleOpenInBooks = async (job: TranslateJob) => {
    if (openingInBooksId) return;
    setOpeningInBooksId(job.id);
    try {
      const href = job.cloudBackup?.downloadUrl || `/api/translate/jobs/${job.id}/download`;
      const headers = new Headers({ 'X-Requested-With': 'XMLHttpRequest' });
      const token = getAuthToken();
      if (token) headers.set('Authorization', `Bearer ${token}`);
      const res = await fetch(href, { headers, credentials: 'include' });
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      const blob = await res.blob();
      const safeTitle = (job.title || 'Translated book').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 120) || 'Translated book';
      const file = new File([blob], `${safeTitle}.epub`, { type: 'application/epub+zip' });
      requestOpenInBooks(file, 'translate');
    } catch (err) {
      showToast(err instanceof Error ? `Could not open in P2P Books: ${err.message}` : 'Could not open in P2P Books.', 'error');
    } finally {
      setOpeningInBooksId(null);
    }
  };

  const handleCopyDownloadLink = async (job: TranslateJob) => {
```

with:

```tsx
  };

  const [openingInBooksId, setOpeningInBooksId] = useState<string | null>(null);
  const handleOpenInBooks = (job: TranslateJob) => {
    if (openingInBooksId) return;
    // P2P Books opens right away and downloads the EPUB itself (with progress). A translation that was
    // already added opens instantly from the device — no second download.
    setOpeningInBooksId(job.id);
    window.setTimeout(() => setOpeningInBooksId((cur) => (cur === job.id ? null : cur)), 1200);
    const href = job.cloudBackup?.downloadUrl || `/api/translate/jobs/${job.id}/download`;
    const safeTitle = (job.title || 'Translated book').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 120) || 'Translated book';
    requestOpenRemoteInBooks({
      source: 'translate',
      key: `translate:${job.id}:${job.updatedAt || ''}`,
      name: `${safeTitle}.epub`,
      fetchFile: async (onProgress) => {
        const headers = new Headers({ 'X-Requested-With': 'XMLHttpRequest' });
        const token = getAuthToken();
        if (token) headers.set('Authorization', `Bearer ${token}`);
        const res = await fetch(href, { headers, credentials: 'include' });
        if (!res.ok) throw new Error(`Request failed (${res.status})`);
        const total = Number(res.headers.get('Content-Length') || res.headers.get('X-File-Size') || 0);
        let blob: Blob;
        if (res.body && total > 0) {
          const reader = res.body.getReader();
          const chunks: Uint8Array[] = [];
          let got = 0;
          let lastPct = -1;
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              chunks.push(value);
              got += value.byteLength;
              const pct = Math.min(99, Math.floor((got / total) * 100));
              if (pct !== lastPct) {
                lastPct = pct;
                onProgress(pct);
              }
            }
          }
          blob = new Blob(chunks as BlobPart[], { type: 'application/epub+zip' });
        } else {
          blob = await res.blob();
        }
        return new File([blob], `${safeTitle}.epub`, { type: 'application/epub+zip' });
      },
    });
  };

  const handleCopyDownloadLink = async (job: TranslateJob) => {
```


### File: `src/components/AdminBuddyModelsTab.tsx`

**Edit 14** — in `src/components/AdminBuddyModelsTab.tsx` replace this block:

```tsx
  type AdminVoicePack,
} from './AdminBuddyAnimationsPanel.tsx';
import type { BuddyAnimConfig } from '../lib/mate/mateClips.ts';

// Live preview of the picked model (lazy: the 3D engine loads only when the admin picks a file).
const LazyMateBuddy3D = lazy(() => import('./MateBuddy3D.tsx'));
```

with:

```tsx
  type AdminVoicePack,
} from './AdminBuddyAnimationsPanel.tsx';
import type { BuddyAnimConfig } from '../lib/mate/mateClips.ts';
import { AdminBuddyUserAccess } from './AdminBuddyUserAccess.tsx';

// Live preview of the picked model (lazy: the 3D engine loads only when the admin picks a file).
const LazyMateBuddy3D = lazy(() => import('./MateBuddy3D.tsx'));
```

**Edit 15** — in `src/components/AdminBuddyModelsTab.tsx` replace this block:

```tsx
          </table>
        </div>
      </div>
    </div>
  );
}
```

with:

```tsx
          </table>
        </div>
      </div>

      {/* Per-user access: revoke any buddy (except Nezuko) from one user */}
      <AdminBuddyUserAccess />
    </div>
  );
}
```


### File: `src/components/BuddyEmoteWheel.tsx`

**Edit 16** — in `src/components/BuddyEmoteWheel.tsx` replace this block:

```tsx
/** How far the finger must slide from where the wheel opened before release-to-pick counts (px). */
const SLIDE_PX = 26;

function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
```

with:

```tsx
/** How far the finger must slide from where the wheel opened before release-to-pick counts (px). */
const SLIDE_PX = 26;

/**
 * Picking a slot (or tapping outside) closes the wheel right inside pointerup. The browser then still
 * sends the follow-up click (and on phones the extra mouse events) — and with the wheel already gone
 * they land on whatever is behind it (a chat, a profile…). For a moment after a pick / close, those
 * leftover events are swallowed so the tap only plays the animation.
 */
const GHOST_EVENTS = ['click', 'dblclick', 'auxclick', 'mousedown', 'mouseup', 'contextmenu'] as const;
const GHOST_MS = 600;
let ghostUntil = 0;
let ghostOn = false;
function swallowGhost(e: Event): void {
  if (performance.now() > ghostUntil) return;
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation();
}
export function shieldGhostClicks(ms = GHOST_MS): void {
  if (typeof window === 'undefined') return;
  ghostUntil = performance.now() + ms;
  if (ghostOn) return;
  ghostOn = true;
  for (const t of GHOST_EVENTS) window.addEventListener(t, swallowGhost, true);
  const off = () => {
    const left = ghostUntil - performance.now();
    if (left > 0) {
      window.setTimeout(off, left + 20);
      return;
    }
    ghostOn = false;
    for (const t of GHOST_EVENTS) window.removeEventListener(t, swallowGhost, true);
  };
  window.setTimeout(off, ms + 20);
}

function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
```

**Edit 17** — in `src/components/BuddyEmoteWheel.tsx` replace this block:

```tsx
      },
      release(x: number, y: number) {
        const s = slotAt(x, y);
        if (armedRef.current && movedRef.current && typeof s === 'number') pickSlot(s);
        setHover(null);
      },
    }),
```

with:

```tsx
      },
      release(x: number, y: number) {
        const s = slotAt(x, y);
        if (armedRef.current && movedRef.current && typeof s === 'number') {
          shieldGhostClicks();
          pickSlot(s);
        }
        setHover(null);
      },
    }),
```

**Edit 18** — in `src/components/BuddyEmoteWheel.tsx` replace this block:

```tsx
        if (!downOnWheelRef.current || !armedRef.current) return;
        downOnWheelRef.current = false;
        const s = slotAt(e.clientX, e.clientY);
        if (typeof s === 'number') pickSlot(s);
        else if (s === 'outside') onClose();
      }}
      onWheel={(e) => changePage(e.deltaY > 0 ? 1 : -1)}
    >
      <svg
```

with:

```tsx
        if (!downOnWheelRef.current || !armedRef.current) return;
        downOnWheelRef.current = false;
        const s = slotAt(e.clientX, e.clientY);
        if (typeof s === 'number' || s === 'outside') {
          // The tap is for the wheel only — never for what is behind it.
          e.preventDefault();
          e.stopPropagation();
          shieldGhostClicks();
        }
        if (typeof s === 'number') pickSlot(s);
        else if (s === 'outside') onClose();
      }}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onWheel={(e) => changePage(e.deltaY > 0 ? 1 : -1)}
    >
      <svg
```


### File: `src/components/ChatWorkspace.tsx`

**Edit 19** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
import { RichEmojiText } from './RichEmojiText.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { SaleCalculator } from './SaleCalculator.tsx';
import { OPEN_BOOKS_EVENT } from '../lib/books/bookSync.ts';

const P2PBooks = React.lazy(() => import('./books/P2PBooks.tsx'));
import { SwipeableChatRow, type ChatRowSwipeSide } from './SwipeableChatRow.tsx';
```

with:

```tsx
import { RichEmojiText } from './RichEmojiText.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { SaleCalculator } from './SaleCalculator.tsx';
import { OPEN_BOOKS_EVENT, takePendingImport } from '../lib/books/bookSync.ts';

const P2PBooks = React.lazy(() => import('./books/P2PBooks.tsx'));
import { SwipeableChatRow, type ChatRowSwipeSide } from './SwipeableChatRow.tsx';
```

**Edit 20** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
  setBuddyAnimationFrequency,
  setBuddyEnabled,
  setBuddyHidden,
  setBuddySoundEnabled,
  useBuddyPrefs,
  type BuddyAnimationFrequency,
} from '../lib/p2pBuddyPrefs.ts';
import { dispatchBuddyEmotion, type BuddyEmotion } from '../types/buddy.ts';
import { useBackHandler } from '../hooks/useBackHandler.ts';
import {
  claimTouchGestureOwner,
```

with:

```tsx
  setBuddyAnimationFrequency,
  setBuddyEnabled,
  setBuddyHidden,
  useBuddyPrefs,
  type BuddyAnimationFrequency,
} from '../lib/p2pBuddyPrefs.ts';
import { dispatchBuddyEmotion, type BuddyEmotion } from '../types/buddy.ts';
import { fetchBuddyModels } from '../lib/buddyModels.ts';
import { useBackHandler } from '../hooks/useBackHandler.ts';
import {
  claimTouchGestureOwner,
```

**Edit 21** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
  }, [activeCall]);
  const openBooks = useCallback(() => {
    if (activeCallRef.current) {
      showToast('Finish the call to open P2P Books.', 'info');
      return;
    }
```

with:

```tsx
  }, [activeCall]);
  const openBooks = useCallback(() => {
    if (activeCallRef.current) {
      takePendingImport(); // don't open that book later by surprise
      showToast('Finish the call to open P2P Books.', 'info');
      return;
    }
```

**Edit 22** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
      return;
    }

    if (event === 'exclusives:updated') {
      const list = (data as { emojis?: ExclusiveEmojiItem[] })?.emojis;
      if (Array.isArray(list)) {
```

with:

```tsx
      return;
    }

    if (event === 'buddy:models_updated') {
      // The admin changed this user's buddies (e.g. revoked one): refresh the list now.
      void fetchBuddyModels().catch(() => undefined);
      return;
    }

    if (event === 'exclusives:updated') {
      const list = (data as { emojis?: ExclusiveEmojiItem[] })?.emojis;
      if (Array.isArray(list)) {
```

**Edit 23** — in `src/components/ChatWorkspace.tsx` replace this block:

```tsx
        onEnableBrowserNotifs={() => void handleEnableBrowserNotifications()}
        onSetBuddyEnabled={(val) => setBuddyEnabled(val)}
        onSetBuddyHidden={(val) => setBuddyHidden(val)}
        onSetBuddySound={(val) => setBuddySoundEnabled(val)}
        onCycleBuddyActivity={() => {
          const order: BuddyAnimationFrequency[] = ['low', 'normal', 'lively'];
          const idx = order.indexOf(buddyPrefs.animationFrequency);
```

with:

```tsx
        onEnableBrowserNotifs={() => void handleEnableBrowserNotifications()}
        onSetBuddyEnabled={(val) => setBuddyEnabled(val)}
        onSetBuddyHidden={(val) => setBuddyHidden(val)}
        onCycleBuddyActivity={() => {
          const order: BuddyAnimationFrequency[] = ['low', 'normal', 'lively'];
          const idx = order.indexOf(buddyPrefs.animationFrequency);
```


### File: `src/components/IosSettingsSheet.tsx`

**Edit 24** — in `src/components/IosSettingsSheet.tsx` replace this block:

```tsx
  onEnableBrowserNotifs: () => void;
  onSetBuddyEnabled: (val: boolean) => void;
  onSetBuddyHidden: (val: boolean) => void;
  onSetBuddySound: (val: boolean) => void;
  onCycleBuddyActivity: () => void;
  onLogout: () => Promise<void>;
}
```

with:

```tsx
  onEnableBrowserNotifs: () => void;
  onSetBuddyEnabled: (val: boolean) => void;
  onSetBuddyHidden: (val: boolean) => void;
  onCycleBuddyActivity: () => void;
  onLogout: () => Promise<void>;
}
```

**Edit 25** — in `src/components/IosSettingsSheet.tsx` replace this block:

```tsx
  onEnableBrowserNotifs,
  onSetBuddyEnabled,
  onSetBuddyHidden,
  onSetBuddySound,
  onCycleBuddyActivity,
  onLogout,
}: IosSettingsSheetProps) {
```

with:

```tsx
  onEnableBrowserNotifs,
  onSetBuddyEnabled,
  onSetBuddyHidden,
  onCycleBuddyActivity,
  onLogout,
}: IosSettingsSheetProps) {
```

**Edit 26** — in `src/components/IosSettingsSheet.tsx` replace this block:

```tsx
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onSetBuddySound(!buddyPrefs.soundEnabled)}
                        className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04] text-left min-h-[46px]"
                      >
                        <span className="flex items-center gap-3 text-sm">
                          {buddyPrefs.soundEnabled ? (
                            <Volume2 className="w-4 h-4 text-[#21C063]" />
                          ) : (
                            <VolumeX className="w-4 h-4 text-slate-400" />
                          )}
                          Buddy Sound
                        </span>
                        <span className="text-xs text-slate-500 dark:text-zinc-400">
                          {buddyPrefs.soundEnabled ? 'ON' : 'OFF'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setBuddyVoiceEnabled(!buddyPrefs.voiceEnabled)}
```

with:

```tsx
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setBuddyVoiceEnabled(!buddyPrefs.voiceEnabled)}
```


### File: `src/components/P2PBuddyChitanda.tsx`

**Edit 27** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
import React, { Component, Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../lib/api.ts';
import { playBuddySfx } from '../lib/buddySfx.ts';
import { playBuddyVoice, stopBuddyVoice, VOICE_TAP_KEY } from '../lib/buddyVoice.ts';
import { shouldYieldToScroll } from '../lib/perf.ts';
import {
```

with:

```tsx
import React, { Component, Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../lib/api.ts';
import { playBuddyVoice, stopBuddyVoice, VOICE_TAP_KEY } from '../lib/buddyVoice.ts';
import { shouldYieldToScroll } from '../lib/perf.ts';
import {
```

**Edit 28** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
          setBehaviorState('secret', 2600);
          showBubble(`Hehe~ ${prev.score}! You caught me! ♥`, 3000);
          spawnParticle('★');
          playBuddySfx('secret', prefsRef.current.soundEnabled);
          return { active: false, score: prev.score, secondsLeft: 0 };
        }
        return { ...prev, secondsLeft: prev.secondsLeft - 1 };
```

with:

```tsx
          setBehaviorState('secret', 2600);
          showBubble(`Hehe~ ${prev.score}! You caught me! ♥`, 3000);
          spawnParticle('★');
          return { active: false, score: prev.score, secondsLeft: 0 };
        }
        return { ...prev, secondsLeft: prev.secondsLeft - 1 };
```

**Edit 29** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
      setMood('happy');
      setBehaviorState('jump', 1600);
      showBubble('Catch me if you can~!', 2400);
      playBuddySfx('jump', prefsRef.current.soundEnabled);
    };
    window.addEventListener('p2p:buddy-start-minigame', onStartGame);
    return () => window.removeEventListener('p2p:buddy-start-minigame', onStartGame);
```

with:

```tsx
      setMood('happy');
      setBehaviorState('jump', 1600);
      showBubble('Catch me if you can~!', 2400);
    };
    window.addEventListener('p2p:buddy-start-minigame', onStartGame);
    return () => window.removeEventListener('p2p:buddy-start-minigame', onStartGame);
```

**Edit 30** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
      y: s.y + s.spriteH * 0.5,
      items: list.map((m) => ({ id: m.id, label: m.label })),
    });
    playBuddySfx('tap', prefsRef.current.soundEnabled);
    return true;
  }, []);

```

with:

```tsx
      y: s.y + s.spriteH * 0.5,
      items: list.map((m) => ({ id: m.id, label: m.label })),
    });
    return true;
  }, []);

```

**Edit 31** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
    if (newCount > 0 && newCount % 10 === 0) {
      setBehaviorState('secret', 2800);
      spawnParticle('★');
      playBuddySfx('secret', prefsRef.current.soundEnabled);
    } else {
      setBehaviorState('pet', 2400);
      spawnParticle('♥');
      playBuddySfx('pet', prefsRef.current.soundEnabled);
    }
    void triggerSmartCompanionReaction('pet', newCount);
  }, [setBehaviorState, spawnParticle, triggerSmartCompanionReaction]);
```

with:

```tsx
    if (newCount > 0 && newCount % 10 === 0) {
      setBehaviorState('secret', 2800);
      spawnParticle('★');
    } else {
      setBehaviorState('pet', 2400);
      spawnParticle('♥');
    }
    void triggerSmartCompanionReaction('pet', newCount);
  }, [setBehaviorState, spawnParticle, triggerSmartCompanionReaction]);
```

**Edit 32** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
      if (s.behavior !== 'drag') {
        s.dragStartedAt = Date.now();
        setBehaviorState('drag', 60000);
        playBuddySfx('drag', prefsRef.current.soundEnabled);
      }
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      const nextX = Math.max(bounds.minX, Math.min(bounds.maxX, d.startSpriteX + dxTotal));
```

with:

```tsx
      if (s.behavior !== 'drag') {
        s.dragStartedAt = Date.now();
        setBehaviorState('drag', 60000);
      }
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      const nextX = Math.max(bounds.minX, Math.min(bounds.maxX, d.startSpriteX + dxTotal));
```

**Edit 33** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
      setMiniGame((prev) => (prev.active ? { ...prev, score: prev.score + 1 } : prev));
      setBehaviorState('jump', 1200);
      spawnParticle('★');
      playBuddySfx('score', prefsRef.current.soundEnabled);
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      s.targetX = bounds.minX + Math.random() * (bounds.maxX - bounds.minX);
      s.targetY = bounds.minY + Math.random() * (bounds.maxY - bounds.minY);
```

with:

```tsx
      setMiniGame((prev) => (prev.active ? { ...prev, score: prev.score + 1 } : prev));
      setBehaviorState('jump', 1200);
      spawnParticle('★');
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      s.targetX = bounds.minX + Math.random() * (bounds.maxX - bounds.minX);
      s.targetY = bounds.minY + Math.random() * (bounds.maxY - bounds.minY);
```

**Edit 34** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
      setMood(chosen === 'secret' ? 'affectionate' : 'curious');
      setBehaviorState(chosen, 2200);
      spawnParticle(chosen === 'secret' ? '★' : '💕');
      playBuddySfx(chosen === 'secret' ? 'secret' : 'tap', prefsRef.current.soundEnabled);
      void triggerSmartCompanionReaction('rapidTap');
    } else if (gap < 340 && s.rapidTapCount >= 2) {
      s.squashX = 1.14;
```

with:

```tsx
      setMood(chosen === 'secret' ? 'affectionate' : 'curious');
      setBehaviorState(chosen, 2200);
      spawnParticle(chosen === 'secret' ? '★' : '💕');
      void triggerSmartCompanionReaction('rapidTap');
    } else if (gap < 340 && s.rapidTapCount >= 2) {
      s.squashX = 1.14;
```

**Edit 35** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
      setMood('happy');
      setBehaviorState('jump', 1900);
      spawnParticle('✨');
      playBuddySfx('jump', prefsRef.current.soundEnabled);
      void triggerSmartCompanionReaction('doubleTap');
    } else if (d.headZone) {
      triggerPetReaction();
```

with:

```tsx
      setMood('happy');
      setBehaviorState('jump', 1900);
      spawnParticle('✨');
      void triggerSmartCompanionReaction('doubleTap');
    } else if (d.headZone) {
      triggerPetReaction();
```

**Edit 36** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
      setMood('affectionate');
      setBehaviorState(pick, 2200);
      spawnParticle(pick === 'curious' ? '?' : '♥');
      playBuddySfx('tap', prefsRef.current.soundEnabled);
      speak(VOICE_TAP_KEY, false);
      void triggerSmartCompanionReaction('tap');
    }
```

with:

```tsx
      setMood('affectionate');
      setBehaviorState(pick, 2200);
      spawnParticle(pick === 'curious' ? '?' : '♥');
      speak(VOICE_TAP_KEY, false);
      void triggerSmartCompanionReaction('tap');
    }
```

**Edit 37** — in `src/components/P2PBuddyChitanda.tsx` replace this block:

```tsx
              e.preventDefault();
              simRef.current.winkUntil = Date.now() + 450;
              setBehaviorState('wave', 2000);
              playBuddySfx('tap', prefs.soundEnabled);
              speak(VOICE_TAP_KEY, false);
              void triggerSmartCompanionReaction('tap');
            }
```

with:

```tsx
              e.preventDefault();
              simRef.current.winkUntil = Date.now() + 450;
              setBehaviorState('wave', 2000);
              speak(VOICE_TAP_KEY, false);
              void triggerSmartCompanionReaction('tap');
            }
```


### File: `src/components/books/P2PBooks.tsx`

**Edit 38** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
import {
  type LocalBook,
  deleteFile,
  listBooks,
  readingSecondsToday,
  readingStreakDays,
```

with:

```tsx
import {
  type LocalBook,
  deleteFile,
  getBook,
  listBooks,
  readingSecondsToday,
  readingStreakDays,
```

**Edit 39** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
  BookImportError,
  LIBRARY_CHANGED,
  OPEN_BOOKS_EVENT,
  importBookFile,
  pushDirty,
  syncLibrary,
  takePendingImport,
} from '../../lib/books/bookSync.ts';
```

with:

```tsx
  BookImportError,
  LIBRARY_CHANGED,
  OPEN_BOOKS_EVENT,
  type PendingOpen,
  importBookFile,
  lookupOpenedKey,
  pushDirty,
  rememberOpenedKey,
  syncLibrary,
  takePendingImport,
} from '../../lib/books/bookSync.ts';
```

**Edit 40** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
  });
  const [q, setQ] = useState('');
  const [importing, setImporting] = useState<string | null>(null);
  const [reading, setReading] = useState<{ book: LocalBook; rect: DOMRect | null } | null>(null);
  const [actionFor, setActionFor] = useState<LocalBook | null>(null);
  const [infoFor, setInfoFor] = useState<LocalBook | null>(null);
```

with:

```tsx
  });
  const [q, setQ] = useState('');
  const [importing, setImporting] = useState<string | null>(null);
  /** Download progress of a book that is still coming ("Open in P2P Books" from AI Translate). */
  const [dlPct, setDlPct] = useState<number | null | undefined>(undefined);
  const [reading, setReading] = useState<{ book: LocalBook; rect: DOMRect | null } | null>(null);
  const [actionFor, setActionFor] = useState<LocalBook | null>(null);
  const [infoFor, setInfoFor] = useState<LocalBook | null>(null);
```

**Edit 41** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
      void reload();
    });
    const onChanged = () => void reload();
    const onOpenReq = () => {
      const p = takePendingImport();
      if (p) void importFiles([p.file], p.source, true);
    };
    onOpenReq();
    window.addEventListener(LIBRARY_CHANGED, onChanged);
```

with:

```tsx
      void reload();
    });
    const onChanged = () => void reload();
    const openRemote = async (p: PendingOpen) => {
      // Added before (same translation): open the saved copy instantly, no download.
      if (p.key) {
        const hash = lookupOpenedKey(userId, p.key);
        const saved = hash ? await getBook(userId, hash).catch(() => undefined) : undefined;
        if (saved && saved.hasFile && !saved.deletedAt) {
          setReading({ book: saved, rect: null });
          return;
        }
      }
      if (!p.fetchFile) return;
      setImporting(p.name || 'book');
      setDlPct(null);
      try {
        const file = await p.fetchFile((pct) => setDlPct(pct));
        setDlPct(undefined);
        const rec = await importFiles([file], p.source, true);
        if (rec && p.key) rememberOpenedKey(userId, p.key, rec.hash);
      } catch (err) {
        setDlPct(undefined);
        setImporting(null);
        showToast(err instanceof Error ? `Could not open the book: ${err.message}` : 'Could not open the book.', 'error');
      }
    };
    const onOpenReq = () => {
      const p = takePendingImport();
      if (!p) return;
      if (p.file) void importFiles([p.file], p.source, true);
      else void openRemote(p);
    };
    onOpenReq();
    window.addEventListener(LIBRARY_CHANGED, onChanged);
```

**Edit 42** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx

  const content = (
    <div
      className={`pb-root ${glassOn ? '' : 'pb-solid'}`}
      onTouchStart={(e) => e.stopPropagation()}
      onTouchMove={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
```

with:

```tsx

  const content = (
    <div
      className={`pb-root ${glassOn ? '' : 'pb-solid'} ${reading ? 'pb-reading' : ''} ${
        actionFor || infoFor || menuOpen || addHome || sharedAsk ? 'pb-calm' : ''
      }`}
      onTouchStart={(e) => e.stopPropagation()}
      onTouchMove={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
```

**Edit 43** — in `src/components/books/P2PBooks.tsx` replace this block:

```tsx
          {(syncing || importing) && (
            <span className="pb-glass pb-pill h-9 px-3 flex items-center gap-1.5 text-[12px] font-semibold max-w-[46vw]">
              <Loader2 className="w-3.5 h-3.5 pb-spin shrink-0" />
              <span className="truncate">{importing ? `Adding ${importing}` : 'Syncing'}</span>
            </span>
          )}
          {tab === 'library' && (
```

with:

```tsx
          {(syncing || importing) && (
            <span className="pb-glass pb-pill h-9 px-3 flex items-center gap-1.5 text-[12px] font-semibold max-w-[46vw]">
              <Loader2 className="w-3.5 h-3.5 pb-spin shrink-0" />
              <span className="truncate">
                {importing
                  ? dlPct !== undefined
                    ? dlPct === null
                      ? 'Downloading…'
                      : `Downloading ${dlPct}%`
                    : `Adding ${importing}`
                  : 'Syncing'}
              </span>
            </span>
          )}
          {tab === 'library' && (
```


### File: `src/components/books/books.css`

**Edit 44** — in `src/components/books/books.css` replace this block:

```css
.dark .pb-water i:nth-child(1) { background: radial-gradient(circle, rgba(10, 132, 255, 0.32), rgba(10, 132, 255, 0) 62%); }
.dark .pb-water i:nth-child(2) { background: radial-gradient(circle, rgba(0, 168, 132, 0.3), rgba(0, 168, 132, 0) 62%); }
.dark .pb-water i:nth-child(3) { background: radial-gradient(circle, rgba(94, 92, 230, 0.26), rgba(94, 92, 230, 0) 62%); }
@keyframes pb-drift-a { to { transform: translate3d(12vmax, 8vmax, 0) scale(1.08); } }
@keyframes pb-drift-b { to { transform: translate3d(-10vmax, 12vmax, 0) scale(0.94); } }
@keyframes pb-drift-c { to { transform: translate3d(8vmax, -10vmax, 0) scale(1.1); } }
```

with:

```css
.dark .pb-water i:nth-child(1) { background: radial-gradient(circle, rgba(10, 132, 255, 0.32), rgba(10, 132, 255, 0) 62%); }
.dark .pb-water i:nth-child(2) { background: radial-gradient(circle, rgba(0, 168, 132, 0.3), rgba(0, 168, 132, 0) 62%); }
.dark .pb-water i:nth-child(3) { background: radial-gradient(circle, rgba(94, 92, 230, 0.26), rgba(94, 92, 230, 0) 62%); }
/* The moving water forces the GPU to redraw every frame. Behind the open reader nobody can see it, and
   under a big glass sheet every one of those frames also re-blurs the whole sheet (the 10–15 fps drop in
   "Themes & Settings"). So: no water while a book is open, and still water while a sheet is open. */
.pb-root.pb-reading > .pb-water { display: none; }
.pb-root.pb-calm > .pb-water i { animation-play-state: paused; }
@keyframes pb-drift-a { to { transform: translate3d(12vmax, 8vmax, 0) scale(1.08); } }
@keyframes pb-drift-b { to { transform: translate3d(-10vmax, 12vmax, 0) scale(0.94); } }
@keyframes pb-drift-c { to { transform: translate3d(8vmax, -10vmax, 0) scale(1.1); } }
```


### File: `src/lib/books/bookSync.ts`

**Edit 45** — in `src/lib/books/bookSync.ts` replace this block:

```ts
// "Open in P2P Books" (e.g. from AI Translate Studio)
// ---------------------------------------------------------------------------
export const OPEN_BOOKS_EVENT = 'p2p:books-open';
let pendingImport: { file: File; source: 'translate' | 'import' } | null = null;

export function requestOpenInBooks(file?: File, source: 'translate' | 'import' = 'translate'): void {
  if (file) pendingImport = { file, source };
  window.dispatchEvent(new Event(OPEN_BOOKS_EVENT));
}

export function takePendingImport(): { file: File; source: 'translate' | 'import' } | null {
  const p = pendingImport;
  pendingImport = null;
  return p;
}
```

with:

```ts
// "Open in P2P Books" (e.g. from AI Translate Studio)
// ---------------------------------------------------------------------------
export const OPEN_BOOKS_EVENT = 'p2p:books-open';

export interface PendingOpen {
  source: 'translate' | 'import';
  /** A file that is already on the device. */
  file?: File;
  /** Or: a file that still has to be downloaded (P2P Books opens first and shows the progress). */
  fetchFile?: (onProgress: (pct: number | null) => void) => Promise<File>;
  /** Stable id of the download (e.g. a translation job): opening it again needs no download at all. */
  key?: string;
  name?: string;
}
let pendingImport: PendingOpen | null = null;

export function requestOpenInBooks(file?: File, source: 'translate' | 'import' = 'translate'): void {
  if (file) pendingImport = { file, source };
  window.dispatchEvent(new Event(OPEN_BOOKS_EVENT));
}

/** Open P2P Books right away; the book downloads inside it (or opens instantly if it was added before). */
export function requestOpenRemoteInBooks(req: Omit<PendingOpen, 'file'>): void {
  pendingImport = req;
  window.dispatchEvent(new Event(OPEN_BOOKS_EVENT));
}

export function takePendingImport(): PendingOpen | null {
  const p = pendingImport;
  pendingImport = null;
  return p;
}

// Which library book a download (translation job) became — so "Open in P2P Books" a second time
// opens the saved copy instantly instead of downloading the whole EPUB again.
const OPENED_KEY_STORE = 'p2p_books_opened_from_v1';

function readOpenedMap(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(OPENED_KEY_STORE) || '{}');
    return raw && typeof raw === 'object' ? (raw as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function lookupOpenedKey(uid: string, key: string): string | null {
  const v = readOpenedMap()[`${uid}|${key}`];
  return typeof v === 'string' && v ? v : null;
}

export function rememberOpenedKey(uid: string, key: string, hash: string): void {
  try {
    const map = readOpenedMap();
    delete map[`${uid}|${key}`];
    map[`${uid}|${key}`] = hash;
    const keys = Object.keys(map);
    for (const k of keys.slice(0, Math.max(0, keys.length - 200))) delete map[k];
    localStorage.setItem(OPENED_KEY_STORE, JSON.stringify(map));
  } catch {
    // storage full / private mode: it just downloads again next time
  }
}
```


### File: `src/lib/buddySfx.ts`

**Edit 46** — in `src/lib/buddySfx.ts` replace this block:

```ts
import { isBuddyVoiceBlocked, setBuddyVoiceBlocked } from './buddyVoice.ts';
// Lightweight zero-asset Web Audio cute micro-sounds for P2P Buddy – Chitanda

let sharedAudioCtx: AudioContext | null = null;
let buddyBlockedForCall = false;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined' || buddyBlockedForCall) return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new Ctx();
    } catch {
      return null;
    }
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export function suspendBuddyAudio(): void {
  if (!sharedAudioCtx) return;
  try {
```

with:

```ts
import { setBuddyVoiceBlocked } from './buddyVoice.ts';
// Buddy audio guard for calls. (The little "Buddy Sound" effects were removed for good; Buddy Voice stays.)

let sharedAudioCtx: AudioContext | null = null;
let buddyBlockedForCall = false;

export function suspendBuddyAudio(): void {
  if (!sharedAudioCtx) return;
  try {
```

**Edit 47** — in `src/lib/buddySfx.ts` replace this block:

```ts
    closeBuddyAudio();
  }
}

export type BuddySfxKind = 'tap' | 'pet' | 'jump' | 'drag' | 'secret' | 'score';

export function playBuddySfx(kind: BuddySfxKind, enabled: boolean): void {
  if (!enabled || buddyBlockedForCall || isBuddyVoiceBlocked()) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const playTone = (freqStart: number, freqEnd: number, offset: number, dur: number, vol = 0.045) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freqStart, now + offset);
      osc.frequency.exponentialRampToValueAtTime(Math.max(80, freqEnd), now + offset + dur);
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.linearRampToValueAtTime(vol, now + offset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.01);
    };

    switch (kind) {
      case 'tap':
        playTone(620, 860, 0, 0.09, 0.035);
        break;
      case 'pet':
        playTone(540, 680, 0, 0.09, 0.03);
        playTone(680, 840, 0.07, 0.11, 0.03);
        break;
      case 'jump':
        playTone(480, 960, 0, 0.14, 0.04);
        break;
      case 'drag':
        playTone(720, 520, 0, 0.10, 0.03);
        break;
      case 'secret':
        playTone(660, 880, 0, 0.09, 0.04);
        playTone(880, 1175, 0.08, 0.11, 0.04);
        playTone(1175, 1320, 0.17, 0.14, 0.04);
        break;
      case 'score':
        playTone(784, 1046, 0, 0.11, 0.045);
        break;
    }
  } catch {
    // Ignore audio context blocks in restricted environments
  }
}
```

with:

```ts
    closeBuddyAudio();
  }
}
```


### File: `src/lib/p2pBuddyPrefs.ts`

**Edit 48** — in `src/lib/p2pBuddyPrefs.ts` replace this block:

```ts
export interface BuddyPrefs {
  enabled: boolean;
  hidden: boolean;
  soundEnabled: boolean;
  /** Character voice lines (separate from the little sound effects). */
  voiceEnabled: boolean;
  animationFrequency: BuddyAnimationFrequency;
  petCount: number;
```

with:

```ts
export interface BuddyPrefs {
  enabled: boolean;
  hidden: boolean;
  /** Character voice lines. (The old "Buddy Sound" effects were removed for good.) */
  voiceEnabled: boolean;
  animationFrequency: BuddyAnimationFrequency;
  petCount: number;
```

**Edit 49** — in `src/lib/p2pBuddyPrefs.ts` replace this block:

```ts
const DEFAULT_PREFS: BuddyPrefs = {
  enabled: true,
  hidden: false,
  soundEnabled: true,
  voiceEnabled: true,
  animationFrequency: 'normal',
  petCount: 0,
```

with:

```ts
const DEFAULT_PREFS: BuddyPrefs = {
  enabled: true,
  hidden: false,
  voiceEnabled: true,
  animationFrequency: 'normal',
  petCount: 0,
```

**Edit 50** — in `src/lib/p2pBuddyPrefs.ts` replace this block:

```ts
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_PREFS.enabled,
      hidden: typeof parsed.hidden === 'boolean' ? parsed.hidden : DEFAULT_PREFS.hidden,
      soundEnabled:
        typeof parsed.soundEnabled === 'boolean'
          ? parsed.soundEnabled
          : DEFAULT_PREFS.soundEnabled,
      voiceEnabled: typeof parsed.voiceEnabled === 'boolean' ? parsed.voiceEnabled : DEFAULT_PREFS.voiceEnabled,
      animationFrequency: sanitizeFrequency(parsed.animationFrequency),
      petCount:
```

with:

```ts
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_PREFS.enabled,
      hidden: typeof parsed.hidden === 'boolean' ? parsed.hidden : DEFAULT_PREFS.hidden,
      voiceEnabled: typeof parsed.voiceEnabled === 'boolean' ? parsed.voiceEnabled : DEFAULT_PREFS.voiceEnabled,
      animationFrequency: sanitizeFrequency(parsed.animationFrequency),
      petCount:
```

**Edit 51** — in `src/lib/p2pBuddyPrefs.ts` replace this block:

```ts
  });
}

export function setBuddySoundEnabled(soundEnabled: boolean): void {
  persistAndNotify({
    ...cachedPrefs,
    soundEnabled,
  });
}

export function setBuddyVoiceEnabled(voiceEnabled: boolean): void {
  persistAndNotify({
    ...cachedPrefs,
```

with:

```ts
  });
}

export function setBuddyVoiceEnabled(voiceEnabled: boolean): void {
  persistAndNotify({
    ...cachedPrefs,
```


### File: `src/pages/AccountSettingsPage.tsx`

**Edit 52** — in `src/pages/AccountSettingsPage.tsx` replace this block:

```tsx
                  <PhoneCall className="w-4 h-4 text-[#21C063] shrink-0" />
                  One-to-One Voice Calling
                </p>
                {canUseFirestoreSignaling ? (
                  <p className="text-xs text-[#1DA855] dark:text-[#25D366] flex items-center gap-1.5 flex-wrap">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      Active via Firebase Auth ({firebaseUser?.email || firebaseUser?.uid}) + Firestore signaling with encrypted WebSocket relay fallback.
                    </span>
                  </p>
                ) : (
                  <p className="text-xs text-slate-500 dark:text-zinc-400 leading-relaxed">
                    Active automatically over authenticated live WebSocket signaling with automatic Firestore upgrade when linked.
                  </p>
                )}
              </div>
              {canUseFirestoreSignaling && (
                <div className="shrink-0">
```

with:

```tsx
                  <PhoneCall className="w-4 h-4 text-[#21C063] shrink-0" />
                  One-to-One Voice Calling
                </p>
                {/* Only what the user needs to know — no backend / server details here. */}
                <p className="text-xs text-[#1DA855] dark:text-[#25D366] flex items-center gap-1.5 flex-wrap">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {canUseFirestoreSignaling && firebaseUser?.email ? `Active · linked with ${firebaseUser.email}` : 'Active'}
                  </span>
                </p>
              </div>
              {canUseFirestoreSignaling && (
                <div className="shrink-0">
```

**Edit 53** — in `src/pages/AccountSettingsPage.tsx` replace this block:

```tsx
                <div className="p-3 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E]">
                  <p className="text-slate-500 dark:text-zinc-400">Remaining Quota</p>
                  <p className="font-mono font-semibold text-slate-900 dark:text-white mt-0.5">
                    {userStorage.effectivePremium
                      ? `Infra capacity (${formatFileSize(userStorage.infraFreeBytes)} free)`
                      : formatFileSize(userStorage.remainingBytes)}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E]">
```

with:

```tsx
                <div className="p-3 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E]">
                  <p className="text-slate-500 dark:text-zinc-400">Remaining Quota</p>
                  <p className="font-mono font-semibold text-slate-900 dark:text-white mt-0.5">
                    {formatFileSize(userStorage.remainingBytes)}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E]">
```

**Edit 54** — in `src/pages/AccountSettingsPage.tsx` replace this block:

```tsx
                </div>
              )}

              <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                {userStorage.providerNotice}
              </p>

              {/* User Self-Service Uploaded Files List */}
              <div className="pt-2 space-y-2 border-t border-black/[0.06] dark:border-white/[0.07]">
                <h3 className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
```

with:

```tsx
                </div>
              )}

              {/* User Self-Service Uploaded Files List */}
              <div className="pt-2 space-y-2 border-t border-black/[0.06] dark:border-white/[0.07]">
                <h3 className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
```


### File: `src/pages/PrivacySettingsPage.tsx`

**Edit 55** — in `src/pages/PrivacySettingsPage.tsx` replace this block:

```tsx
        <div className="px-1.5 flex items-start gap-2.5 text-xs text-slate-500 dark:text-zinc-400">
          <Shield className="w-4 h-4 text-[#21C063] shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            All privacy rules are strictly enforced by backend API permissions and real-time WebSocket filters.
          </p>
        </div>

```

with:

```tsx
        <div className="px-1.5 flex items-start gap-2.5 text-xs text-slate-500 dark:text-zinc-400">
          <Shield className="w-4 h-4 text-[#21C063] shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            All privacy rules are strictly enforced on our servers.
          </p>
        </div>

```


---

## Checks after applying
- `npm run lint` (tsc --noEmit) passes and `npm run build` succeeds.
- `git diff --stat` shows only the 17 edited files plus the new `src/components/AdminBuddyUserAccess.tsx`. `src/db/schema.ts` is NOT changed and `.data/` is not committed.
- After publishing:
  1. **Wheel:** long-press Miko so the wheel opens over the chat list. Tap a number: the animation plays and NOTHING behind it opens (no chat, no profile). Tap outside the ring: the wheel closes and nothing behind it opens. A normal tap a second later works as usual.
  2. **Settings → P2P Buddy:** there is no "Buddy Sound" row any more, and "Buddy Voice" is still there and works. Miko makes no beep sounds; her voice lines still play (and are still muted during calls).
  3. **AI Translate → Open in P2P Books:** P2P Books opens immediately with "Downloading NN%" at the top, then the book opens. Close it and tap "Open in P2P Books" again: it opens instantly with no download.
  4. **P2P Books:** open a book → ⋯ → Themes & Settings. It scrolls and animates smoothly, with no fps drop. The library's water background still moves when no book is open.
  5. **Settings → Account:** no "WebSocket", "Firestore", "Backblaze", "Cloud SQL" or "host buffer" text. Voice calling just says "Active".
  6. **Admin → Buddy Models → Revoke a buddy from one user:**
     - Search a user. Nezuko shows "can't be revoked".
     - Revoke another buddy: it disappears from that user's app right away (Nezuko takes over if it was selected), and the same old code can't bring it back.
     - "Give back" restores it. Other users are not affected.
