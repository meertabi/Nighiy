# P2P Chats — Round 30: unlimited* Poop and Nova API keys ("Add another key"), and the Android app without unneeded permissions

**Base commit:** `d000e59` (Round 29 applied). **Apply Round 29 first.**
- 0 new files, 4 edited files.
- **No database schema change.** No new packages. No new environment variables.

\* Up to 50 keys per engine.

## 1. Poop and Nova: "Add another key" (up to 50 keys each)

### What was wrong
Poop (Kira) and Nova (SubQ AI) had a fixed limit of 5 keys each (`KIRA_API_KEY` … `KIRA_API_KEY_5`, `NOVA_API_KEY` … `NOVA_API_KEY_5`). There was no way to add a 6th key.

### What changes
1. **`server/kiraKeyPool.ts`**
   - Each pool now has slots 1–50: `KIRA_API_KEY`, `KIRA_API_KEY_2` … `KIRA_API_KEY_50`, and the same for `NOVA_API_KEY`.
   - The fair-share scheduler is unchanged:
     - Every job goes to the least busy key.
     - 401/403 parks a key for 10 min, 429 parks it for 30 s.
     - Duplicate keys are ignored.
   - The live pool status (Admin → API Keys → key pool panel) always lists slots 1–5. Slots 6+ are listed only once they have a key.
   - The "Test all keys" button tests every configured key.
   - New exports: `MAX_POOL_KEYS` (50), `ALWAYS_LISTED_POOL_SLOTS` (5) and `poolKeySlotOf(envName)`.
2. **`server/adminSecrets.ts`**
   - All 100 pool slots are allowed admin secrets.
   - Slots 6+ exist only in the admin panel; there is no AI Studio Secret behind them. Saving one empty therefore means **removed**, and the key is also cleared on other server instances when they refresh secrets.
   - Slots 1–5 keep the old behaviour: empty = fall back to the AI Studio Secret.
3. **`server/routes.ts`**
   - `GET /api/khuljasimsim/apikeys` generates the slot 2–50 entries instead of the 4 hard-coded lines per engine.
   - Each pool entry also returns `pool` (`poop`/`nova`), `slot` and `maxSlots`.
   - `PUT` is unchanged, and it only accepts the allowed names. `NOVA_API_KEY_51`, for example, is rejected.
4. **`src/components/AdminApiKeysTab.tsx`**
   - Poop and Nova keys 1–5 show as before. Keys 6+ show only when filled.
   - Under the last shown key of each engine there is a **"+ Add another Poop key" / "+ Add another Nova key"** button, showing e.g. "(7 in use, up to 50)".
   - The button opens the next empty slot and focuses it. If a shown slot is still empty, it says so and focuses that slot instead of adding another.
   - Every configured extra key (slot 2+) has a **Remove** button, with confirmation. Jobs on that key move to the other keys automatically.

## 2. Android app 2.1.9 (versionCode 17), already built (no repo change)
The installed app asked for permissions it never uses. These are removed from the app manifest and from the in-app "Permissions" screen:
- **Camera**
- **Music and audio** (`READ_MEDIA_AUDIO`)
- **Nearby devices** (`BLUETOOTH_CONNECT`)
- **Location**: `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, and `ACCESS_MEDIA_LOCATION`
- **Contacts**: `READ_CONTACTS`, `WRITE_CONTACTS`, `GET_ACCOUNTS`, `READ_PROFILE`

What stays:
- Notifications, microphone, photos & videos, files, phone state for calls, and full-screen call notifications.

Behaviour notes:
- **Taking a photo** from the file picker still works. It now opens the phone's own camera app, which needs no camera permission.
- **Bluetooth earbuds in calls** still work. Call audio is routed with Android's audio manager, which needs no "Nearby devices" permission.
- On update, Android removes the dropped permissions from the app automatically.
- The "Permissions" screen now lists only what the app really uses, and the text no longer mentions camera or contacts.
- Same signing key as 2.1.8. It installs over 2.1.7 or 2.1.8 and keeps all data.


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `server/kiraKeyPool.ts`

**Edit 1** — in `server/kiraKeyPool.ts` replace this block:

```ts
/**
 * Fair-share API key pool scheduler used by built-in JSON engines (Poop & Nova).
 *
 * - Up to 5 keys per pool (`KIRA_API_KEY..5` for Poop, `NOVA_API_KEY..5` for Nova).
 * - Every running translation job is assigned to the key with the fewest jobs.
 * - One key never runs more than `capacity` parallel requests.
 * - Jobs sharing a key split capacity cleanly (`floor(capacity / jobsOnKey)`, min 1).
```

with:

```ts
/**
 * Fair-share API key pool scheduler used by built-in JSON engines (Poop & Nova).
 *
 * - Up to 50 keys per pool (`KIRA_API_KEY`, `KIRA_API_KEY_2..50` for Poop; `NOVA_API_KEY..50` for Nova).
 * - Every running translation job is assigned to the key with the fewest jobs.
 * - One key never runs more than `capacity` parallel requests.
 * - Jobs sharing a key split capacity cleanly (`floor(capacity / jobsOnKey)`, min 1).
```

**Edit 2** — in `server/kiraKeyPool.ts` replace this block:

```ts
 * Key values are never returned by any status function.
 */

export const KIRA_KEY_ENV_NAMES = [
  'KIRA_API_KEY',
  'KIRA_API_KEY_2',
  'KIRA_API_KEY_3',
  'KIRA_API_KEY_4',
  'KIRA_API_KEY_5',
] as const;

export const NOVA_KEY_ENV_NAMES = [
  'NOVA_API_KEY',
  'NOVA_API_KEY_2',
  'NOVA_API_KEY_3',
  'NOVA_API_KEY_4',
  'NOVA_API_KEY_5',
] as const;

type JobToken = object;
type JobControl = { paused?: boolean; cancelled?: boolean };
```

with:

```ts
 * Key values are never returned by any status function.
 */

/**
 * Keys per pool: slot 1 is `KIRA_API_KEY` / `NOVA_API_KEY`, then `_2` … `_50`. Slots 1–5 are always
 * listed in the admin panel; slots 6+ appear once filled (Admin → API Keys → "Add another key").
 */
export const MAX_POOL_KEYS = 50;
export const ALWAYS_LISTED_POOL_SLOTS = 5;

function poolEnvNames(base: string): string[] {
  const names = [base];
  for (let i = 2; i <= MAX_POOL_KEYS; i += 1) names.push(`${base}_${i}`);
  return names;
}

export const KIRA_KEY_ENV_NAMES: readonly string[] = poolEnvNames('KIRA_API_KEY');
export const NOVA_KEY_ENV_NAMES: readonly string[] = poolEnvNames('NOVA_API_KEY');

/** Pool key slot (1-based) for an env name like `NOVA_API_KEY_7`, or 0 when it is not a pool key. */
export function poolKeySlotOf(envName: string): { pool: 'poop' | 'nova'; slot: number } | null {
  const m = /^(KIRA|NOVA)_API_KEY(?:_(\d+))?$/.exec(envName);
  if (!m) return null;
  const slot = m[2] ? Number(m[2]) : 1;
  if (!Number.isInteger(slot) || slot < 1 || slot > MAX_POOL_KEYS || (m[2] && slot < 2)) return null;
  return { pool: m[1] === 'KIRA' ? 'poop' : 'nova', slot };
}

type JobToken = object;
type JobControl = { paused?: boolean; cancelled?: boolean };
```

**Edit 3** — in `server/kiraKeyPool.ts` replace this block:

```ts
    const cap = Math.max(1, Math.floor(Number(capacity)) || 1);
    const now = Date.now();
    const configured = new Set(getConfiguredKeyNames());
    return envNames.map((name, idx) => {
      const hasValue = Boolean((process.env[name] || '').trim());
      const s = keyState(name);
      const parked = configured.has(name) && s.parkedUntil > now;
```

with:

```ts
    const cap = Math.max(1, Math.floor(Number(capacity)) || 1);
    const now = Date.now();
    const configured = new Set(getConfiguredKeyNames());
    const listed = envNames.filter(
      (name, idx) => idx < ALWAYS_LISTED_POOL_SLOTS || Boolean((process.env[name] || '').trim())
    );
    return listed.map((name) => {
      const idx = envNames.indexOf(name);
      const hasValue = Boolean((process.env[name] || '').trim());
      const s = keyState(name);
      const parked = configured.has(name) && s.parkedUntil > now;
```


### File: `server/adminSecrets.ts`

**Edit 4** — in `server/adminSecrets.ts` replace this block:

```ts
import { pgDb } from '../src/db/index.ts';
import { platformSettings } from '../src/db/schema.ts';
import { eq } from 'drizzle-orm';

export const ADMIN_SECRET_ALLOWED_KEYS = new Set<string>([
  'GEMINI_API_KEY',
```

with:

```ts
import { pgDb } from '../src/db/index.ts';
import { platformSettings } from '../src/db/schema.ts';
import { eq } from 'drizzle-orm';
import { KIRA_KEY_ENV_NAMES, NOVA_KEY_ENV_NAMES, ALWAYS_LISTED_POOL_SLOTS, poolKeySlotOf } from './kiraKeyPool.ts';

export const ADMIN_SECRET_ALLOWED_KEYS = new Set<string>([
  'GEMINI_API_KEY',
```

**Edit 5** — in `server/adminSecrets.ts` replace this block:

```ts
  'FIREBASE_FCM_SERVICE_ACCOUNT',
  'VAPID_PUBLIC_KEY',
  'VAPID_PRIVATE_KEY',
]);

const SECRET_PREFIX = 'app_secret_';
let lastRefreshFromCloudAt = 0;
const CLOUD_REFRESH_TTL_MS = 30_000;
```

with:

```ts
  'FIREBASE_FCM_SERVICE_ACCOUNT',
  'VAPID_PUBLIC_KEY',
  'VAPID_PRIVATE_KEY',
  // Poop (Kira) & Nova key pools: slots 1..50 (Admin → API Keys → "Add another key")
  ...KIRA_KEY_ENV_NAMES,
  ...NOVA_KEY_ENV_NAMES,
]);

/**
 * Extra pool slots (6+) exist only in the admin panel (there is no AI Studio Secret behind them),
 * so an empty saved value really means "removed" and must also clear the key on other instances.
 */
function isAdminOnlyPoolSlot(name: string): boolean {
  const info = poolKeySlotOf(name);
  return Boolean(info && info.slot > ALWAYS_LISTED_POOL_SLOTS);
}

const SECRET_PREFIX = 'app_secret_';
let lastRefreshFromCloudAt = 0;
const CLOUD_REFRESH_TTL_MS = 30_000;
```

**Edit 6** — in `server/adminSecrets.ts` replace this block:

```ts
      const trimmedVal = (row.value || '').trim();
      if (trimmedVal) {
        process.env[secretName] = trimmedVal;
      }
    }
  } catch (err) {
```

with:

```ts
      const trimmedVal = (row.value || '').trim();
      if (trimmedVal) {
        process.env[secretName] = trimmedVal;
      } else if (isAdminOnlyPoolSlot(secretName)) {
        delete process.env[secretName];
      }
    }
  } catch (err) {
```


### File: `server/routes.ts`

**Edit 7** — in `server/routes.ts` replace this block:

```ts
  syncProfileFromCloudByUsername,
} from './cloudSync.ts';
import { ADMIN_SECRET_ALLOWED_KEYS } from './adminSecrets.ts';
import { verifyFirebaseIdToken } from './firebaseAdmin.ts';
import {
  FALLBACK_FREE_STUN_SERVERS,
```

with:

```ts
  syncProfileFromCloudByUsername,
} from './cloudSync.ts';
import { ADMIN_SECRET_ALLOWED_KEYS } from './adminSecrets.ts';
import { MAX_POOL_KEYS, poolKeySlotOf } from './kiraKeyPool.ts';
import { verifyFirebaseIdToken } from './firebaseAdmin.ts';
import {
  FALLBACK_FREE_STUN_SERVERS,
```

**Edit 8** — in `server/routes.ts` replace this block:

```ts
  );

  router.get('/khuljasimsim/apikeys', requireAdmin, (_req: AuthedRequest, res) => {
    const keysDef: Array<{
      key: string;
      label: string;
```

with:

```ts
  );

  router.get('/khuljasimsim/apikeys', requireAdmin, (_req: AuthedRequest, res) => {
    // Poop / Nova key pools: slots 2..MAX_POOL_KEYS. The UI shows slots 1-5 always, filled slots
    // above 5, and an "Add another key" button that reveals the next empty slot.
    const extraPoolKeyDefs = (base: string, engineLabel: string, provider: string) => {
      const defs: Array<{ key: string; label: string; category: string; description: string }> = [];
      for (let slot = 2; slot <= MAX_POOL_KEYS; slot += 1) {
        defs.push({
          key: `${base}_${slot}`,
          label: `${engineLabel} API Key ${slot} (${provider})`,
          category: 'translations',
          description: `Optional extra ${engineLabel} key. New users are placed on the least busy key automatically.`,
        });
      }
      return defs;
    };
    const keysDef: Array<{
      key: string;
      label: string;
```

**Edit 9** — in `server/routes.ts` replace this block:

```ts
          },
        ],
      },
      { key: 'KIRA_API_KEY_2', label: 'Poop API Key 2 (Kira)', category: 'translations', description: 'Optional extra Poop key. New users are placed on the least busy key automatically.' },
      { key: 'KIRA_API_KEY_3', label: 'Poop API Key 3 (Kira)', category: 'translations', description: 'Optional extra Poop key. New users are placed on the least busy key automatically.' },
      { key: 'KIRA_API_KEY_4', label: 'Poop API Key 4 (Kira)', category: 'translations', description: 'Optional extra Poop key. New users are placed on the least busy key automatically.' },
      { key: 'KIRA_API_KEY_5', label: 'Poop API Key 5 (Kira)', category: 'translations', description: 'Optional extra Poop key. New users are placed on the least busy key automatically.' },
      { key: 'KIRA_API_URL', label: 'Poop API URL (Kira)', category: 'translations', description: 'Kira endpoint base URL for the Poop translation engine.' },
      { key: 'KIRA_MODEL', label: 'Poop Model ID (Kira)', category: 'translations', description: 'Model ID used by the Poop (beta) translation engine (e.g. subq-savant-1.4 or any model available on your Kira key).' },
      {
        key: 'NOVA_API_KEY',
        label: 'Nova API Key 1 (SubQ AI · Free Daily ON)',
        category: 'translations',
        description: 'SubQ AI API key (console.subq.ai) for the free daily Nova translation engine. Add keys 2-5 below to share load.',
        engineTiers: [
          {
            tier: 'nova',
```

with:

```ts
          },
        ],
      },
      ...extraPoolKeyDefs('KIRA_API_KEY', 'Poop', 'Kira'),
      { key: 'KIRA_API_URL', label: 'Poop API URL (Kira)', category: 'translations', description: 'Kira endpoint base URL for the Poop translation engine.' },
      { key: 'KIRA_MODEL', label: 'Poop Model ID (Kira)', category: 'translations', description: 'Model ID used by the Poop (beta) translation engine (e.g. subq-savant-1.4 or any model available on your Kira key).' },
      {
        key: 'NOVA_API_KEY',
        label: 'Nova API Key 1 (SubQ AI · Free Daily ON)',
        category: 'translations',
        description: 'SubQ AI API key (console.subq.ai) for the free daily Nova translation engine. Add more keys below ("Add another Nova key") to share load.',
        engineTiers: [
          {
            tier: 'nova',
```

**Edit 10** — in `server/routes.ts` replace this block:

```ts
          },
        ],
      },
      { key: 'NOVA_API_KEY_2', label: 'Nova API Key 2 (SubQ AI)', category: 'translations', description: 'Optional extra Nova key. New users are placed on the least busy key automatically.' },
      { key: 'NOVA_API_KEY_3', label: 'Nova API Key 3 (SubQ AI)', category: 'translations', description: 'Optional extra Nova key. New users are placed on the least busy key automatically.' },
      { key: 'NOVA_API_KEY_4', label: 'Nova API Key 4 (SubQ AI)', category: 'translations', description: 'Optional extra Nova key. New users are placed on the least busy key automatically.' },
      { key: 'NOVA_API_KEY_5', label: 'Nova API Key 5 (SubQ AI)', category: 'translations', description: 'Optional extra Nova key. New users are placed on the least busy key automatically.' },
      { key: 'NOVA_API_URL', label: 'Nova API URL (SubQ AI)', category: 'translations', description: 'SubQ AI OpenAI-compatible base URL (default: https://api.subq.ai/v1).' },
      { key: 'NOVA_MODEL', label: 'Nova Model ID (SubQ AI)', category: 'translations', description: 'Model ID used by the free daily Nova translation engine (e.g. subq-savant-1.4 or any model on console.subq.ai).' },
      { key: 'METERED_API_KEY', label: 'Metered API Key', category: 'calling', description: 'Metered TURN relay API key for voice calls.' },
```

with:

```ts
          },
        ],
      },
      ...extraPoolKeyDefs('NOVA_API_KEY', 'Nova', 'SubQ AI'),
      { key: 'NOVA_API_URL', label: 'Nova API URL (SubQ AI)', category: 'translations', description: 'SubQ AI OpenAI-compatible base URL (default: https://api.subq.ai/v1).' },
      { key: 'NOVA_MODEL', label: 'Nova Model ID (SubQ AI)', category: 'translations', description: 'Model ID used by the free daily Nova translation engine (e.g. subq-savant-1.4 or any model on console.subq.ai).' },
      { key: 'METERED_API_KEY', label: 'Metered API Key', category: 'calling', description: 'Metered TURN relay API key for voice calls.' },
```

**Edit 11** — in `server/routes.ts` replace this block:

```ts
          defaultModel: et.defaultModel,
        };
      });
      return {
        key: def.key,
        label: def.label,
```

with:

```ts
          defaultModel: et.defaultModel,
        };
      });
      const poolInfo = poolKeySlotOf(def.key);
      return {
        key: def.key,
        label: def.label,
```

**Edit 12** — in `server/routes.ts` replace this block:

```ts
        value: val,
        configured: Boolean(val.trim()),
        linkedEngines,
      };
    });

```

with:

```ts
        value: val,
        configured: Boolean(val.trim()),
        linkedEngines,
        ...(poolInfo ? { pool: poolInfo.pool, slot: poolInfo.slot, maxSlots: MAX_POOL_KEYS } : {}),
      };
    });

```


### File: `src/components/AdminApiKeysTab.tsx`

**Edit 13** — in `src/components/AdminApiKeysTab.tsx` replace this block:

```tsx
  Globe,
  Cpu,
  Loader2,
} from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';
```

with:

```tsx
  Globe,
  Cpu,
  Loader2,
  Plus,
  Trash2,
} from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';
```

**Edit 14** — in `src/components/AdminApiKeysTab.tsx` replace this block:

```tsx
  value: string;
  configured: boolean;
  linkedEngines?: LinkedEngineInfo[];
}

interface ApiKeysResponse {
  keys: ApiKeyItem[];
}
```

with:

```tsx
  value: string;
  configured: boolean;
  linkedEngines?: LinkedEngineInfo[];
  /** Poop / Nova key pool slot info (slot 1 = main key). */
  pool?: 'poop' | 'nova';
  slot?: number;
  maxSlots?: number;
}

/** Pool slots 1-5 are always shown; higher slots appear when filled or added with the button. */
const ALWAYS_SHOWN_POOL_SLOTS = 5;
const POOL_LABEL: Record<'poop' | 'nova', string> = { poop: 'Poop', nova: 'Nova' };

interface ApiKeysResponse {
  keys: ApiKeyItem[];
}
```

**Edit 15** — in `src/components/AdminApiKeysTab.tsx` replace this block:

```tsx
  const [visibleValues, setVisibleValues] = useState<Record<string, boolean>>({});
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Per-tier model selection state inside API Keys cards
  const [tierModels, setTierModels] = useState<Record<string, string[]>>({});
```

with:

```tsx
  const [visibleValues, setVisibleValues] = useState<Record<string, boolean>>({});
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  // Extra pool slots revealed with "Add another key" (not saved yet)
  const [revealedSlots, setRevealedSlots] = useState<Record<string, boolean>>({});

  // Per-tier model selection state inside API Keys cards
  const [tierModels, setTierModels] = useState<Record<string, string[]>>({});
```

**Edit 16** — in `src/components/AdminApiKeysTab.tsx` replace this block:

```tsx
    }
  }, [keysList, tierModels, loadingTierModels, handleLoadModelsForTier]);

  const handleSaveKey = async (apiKey: string, label: string) => {
    const val = editValues[apiKey] ?? '';
    setSavingKey(apiKey);
```

with:

```tsx
    }
  }, [keysList, tierModels, loadingTierModels, handleLoadModelsForTier]);

  const isPoolSlotShown = (item: ApiKeyItem): boolean => {
    if (!item.pool || !item.slot || item.slot <= ALWAYS_SHOWN_POOL_SLOTS) return true;
    return item.configured || Boolean(revealedSlots[item.key]);
  };

  const handleAddPoolKey = (pool: 'poop' | 'nova') => {
    const next = keysList.find(
      (k) => k.pool === pool && !k.configured && !isPoolSlotShown(k)
    );
    const emptyShown = keysList.find(
      (k) => k.pool === pool && (k.slot || 0) > 1 && !k.configured && isPoolSlotShown(k) && !(editValues[k.key] || '').trim()
    );
    if (emptyShown) {
      showToast(`${emptyShown.label} is still empty — paste the key there first.`, 'info');
      document.getElementById(`apikey-input-${emptyShown.key}`)?.focus();
      return;
    }
    if (!next) {
      showToast(`All ${keysList.filter((k) => k.pool === pool).length} ${POOL_LABEL[pool]} key slots are in use.`, 'info');
      return;
    }
    setRevealedSlots((prev) => ({ ...prev, [next.key]: true }));
    window.setTimeout(() => document.getElementById(`apikey-input-${next.key}`)?.focus(), 50);
  };

  const handleRemovePoolKey = async (item: ApiKeyItem) => {
    if (!window.confirm(`Remove ${item.label}? Jobs using it move to the other keys automatically.`)) return;
    setSavingKey(item.key);
    try {
      await adminApiRequest('/khuljasimsim/apikeys', {
        method: 'PUT',
        body: JSON.stringify({ key: item.key, value: '' }),
      });
      setRevealedSlots((prev) => {
        const next = { ...prev };
        delete next[item.key];
        return next;
      });
      showToast(`Removed ${item.label}.`, 'success');
      await loadKeys();
    } catch (err) {
      showToast(err instanceof Error ? err.message : `Failed to remove ${item.label}.`, 'error');
    } finally {
      setSavingKey(null);
    }
  };

  const handleSaveKey = async (apiKey: string, label: string) => {
    const val = editValues[apiKey] ?? '';
    setSavingKey(apiKey);
```

**Edit 17** — in `src/components/AdminApiKeysTab.tsx` replace this block:

```tsx
      ) : (
        <div className="space-y-6">
          {categories.map((cat) => {
            const catKeys = keysList.filter((k) => k.category === cat.id);
            if (catKeys.length === 0) return null;

            return (
              <div
```

with:

```tsx
      ) : (
        <div className="space-y-6">
          {categories.map((cat) => {
            const catKeys = keysList.filter((k) => k.category === cat.id && isPoolSlotShown(k));
            if (catKeys.length === 0) return null;
            // The last shown slot of each pool gets the "Add another key" button under it.
            const lastPoolSlotKey: Record<string, string> = {};
            for (const k of catKeys) {
              if (k.pool) lastPoolSlotKey[k.pool] = k.key;
            }

            return (
              <div
```

**Edit 18** — in `src/components/AdminApiKeysTab.tsx` replace this block:

```tsx
                    const currentVal = editValues[item.key] ?? '';
                    const isSaving = savingKey === item.key;

                    return (
                      <div key={item.key} className="p-4 sm:p-5 space-y-3">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
```

with:

```tsx
                    const currentVal = editValues[item.key] ?? '';
                    const isSaving = savingKey === item.key;

                    const showAddPoolButton = Boolean(item.pool && lastPoolSlotKey[item.pool] === item.key);
                    const canRemovePoolKey = Boolean(item.pool && (item.slot || 0) > 1 && item.configured);

                    return (
                      <div key={item.key} className="p-4 sm:p-5 space-y-3">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
```

**Edit 19** — in `src/components/AdminApiKeysTab.tsx` replace this block:

```tsx
                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                          <div className="relative flex-1">
                            <input
                              type={isVisible ? 'text' : 'password'}
                              value={currentVal}
                              onChange={(e) =>
```

with:

```tsx
                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                          <div className="relative flex-1">
                            <input
                              id={`apikey-input-${item.key}`}
                              type={isVisible ? 'text' : 'password'}
                              value={currentVal}
                              onChange={(e) =>
```

**Edit 20** — in `src/components/AdminApiKeysTab.tsx` replace this block:

```tsx
                            <Save className={`w-3.5 h-3.5 ${isSaving ? 'animate-pulse' : ''}`} />
                            {isSaving ? 'Saving...' : 'Save Key'}
                          </button>
                        </div>

                        {item.linkedEngines && item.linkedEngines.length > 0 && (
                          <div className="mt-2 p-3.5 rounded-xl bg-slate-50/90 dark:bg-[#192329] border border-slate-200/80 dark:border-slate-700/70 space-y-3">
                            <div className="flex items-center justify-between gap-2">
```

with:

```tsx
                            <Save className={`w-3.5 h-3.5 ${isSaving ? 'animate-pulse' : ''}`} />
                            {isSaving ? 'Saving...' : 'Save Key'}
                          </button>
                          {canRemovePoolKey && (
                            <button
                              type="button"
                              disabled={isSaving}
                              onClick={() => void handleRemovePoolKey(item)}
                              className="px-3 py-2.5 rounded-xl border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                              title="Remove this key"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Remove
                            </button>
                          )}
                        </div>

                        {showAddPoolButton && item.pool && (
                          <button
                            type="button"
                            onClick={() => handleAddPoolKey(item.pool!)}
                            className="w-full sm:w-auto px-4 py-2.5 rounded-xl border border-dashed border-[#00A884]/60 text-[#00A884] hover:bg-[#00A884]/10 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            Add another {POOL_LABEL[item.pool]} key
                            <span className="font-normal text-slate-500 dark:text-slate-400">
                              ({keysList.filter((k) => k.pool === item.pool && k.configured).length} in use, up to {item.maxSlots || 50})
                            </span>
                          </button>
                        )}

                        {item.linkedEngines && item.linkedEngines.length > 0 && (
                          <div className="mt-2 p-3.5 rounded-xl bg-slate-50/90 dark:bg-[#192329] border border-slate-200/80 dark:border-slate-700/70 space-y-3">
                            <div className="flex items-center justify-between gap-2">
```



---

## After applying

1. `npx tsc --noEmit -p .` passes with no errors.
2. Deploy. Then upload the Android app in **Admin → App releases → Android**:
   - File: `p2p-v2.1.9.apk`
   - Version: `2.1.9`
   - Size: 5290221 bytes
   - SHA-256: `c751be746ba1dc046440c56f50a057c84006853695a0212fdfe8bf5618f1ff4c`

   This replaces 2.1.8; 2.1.9 already contains everything from 2.1.8.

## Checks

1. **Admin → API Keys & Secrets → AI Translation Engines:**
   - Poop keys 1–5 and Nova keys 1–5 show as before, each with "+ Add another … key" under it.
   - With an empty slot among 2–5, the button says that slot is still empty and focuses it.
   - With 1–5 filled, the button adds "Nova API Key 6". Paste a key and press Save Key: it shows "Configured" and stays after Refresh Keys and after a page reload.
   - Add key 7 the same way. The key pool panel at the top shows Key 6 and Key 7, and "Test all keys" tests them.
   - Press **Remove** on key 6 and confirm. It disappears from the list and from the pool panel; key 7 keeps working.
2. Start two or three translations with Nova (or Poop). The pool panel shows them spread over the configured keys.
3. **Android 2.1.9:**
   - Settings → Apps → p2p → Permissions no longer lists Camera, Music and audio, Nearby devices, Location or Contacts.
   - The in-app Permissions screen lists only Notifications, Microphone, Photos & videos and Phone.
   - A voice call works on the speaker, on the earpiece and with Bluetooth earbuds.
   - In a chat, attach → camera opens the phone's camera app and the photo sends.
   - Calls, notifications with pictures and the lock-screen call from Round 29 still work.
