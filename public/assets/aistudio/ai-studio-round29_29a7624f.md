# P2P Chats — Round 29: profile pictures in Android call and message notifications, full-screen calls on the lock screen, and a faster call connection

**Base commit:** `03a021c` (Round 28 applied). 0 new files, 7 edited files. **No database schema change.** No new packages. No new environment variables.

This round has two parts:
1. **Android app 2.1.8 (versionCode 16).** It is already built and signed with the same release key as 2.1.7, outside this repo. It is installed over 2.1.7 and keeps all data. It uses the push fields added in part 2 below, and it still works with the current server.
2. **Server and web changes (this document).** Apply the edits below.

## What was wrong (Android app compared with WhatsApp)

1. **Incoming-call popup without the caller's picture.** The heads-up popup showed only the caller's name. The picture appeared only after opening the full-screen call screen.
2. **Message notifications without the sender's picture.**
3. **Locked phone: only a popup, no full-screen call screen.** On Android 14 and later, the "full-screen notifications" permission (`USE_FULL_SCREEN_INTENT`) can be off for the app. When it is off, Android shows a locked-screen call only as a heads-up notification. On Xiaomi, Redmi and POCO phones, the MIUI "Show on lock screen" permission blocks the call screen in the same way.
4. **Calls stayed on "Connecting…" for 3–4 seconds after the callee answered.** The main causes:
   - `GET /api/calls/ice-servers` fetched fresh TURN credentials from Metered on **every** call (up to 4.5 s timeout), and it could also wait on the Metered usage API. The callee requests it only after tapping Answer, so its whole round trip was added to the connect time.
   - On the callee, the SDP answer was sent over the WebSocket only **after** awaiting the Firestore session write.
   - The callee's fallback ICE poll ran only every 1.5 s.
   - `sendFcmPushToUser` for `incoming_call` waited for a Cloud SQL token refresh (up to 4 s) before ringing devices that were already known.

## What changes

### Android app 2.1.8 (already built; for reference)
- **Caller picture in the incoming-call popup:** the app downloads `callerAvatarUrl`, keeps it in a memory and disk cache, and shows it as the large icon and the call-style Person icon. It waits at most 1.2 s for the picture. If the picture arrives later, it updates the popup silently and the full-screen screen. When there is no picture (or `photo_visibility` hides it), it draws an initials avatar, like WhatsApp.
- **Sender picture in message notifications:** uses `senderAvatarUrl` (new push field, below). When the field is missing, it uses the last known picture for that `senderId`. It also publishes a conversation shortcut, so Android 11+ shows the picture in the conversation section.
- **Missed-call notification:** shows the caller's picture (`callerAvatarUrl`, added to the missed-call push below).
- **Lock-screen full-screen call:**
  - On Android 14+, when `NotificationManager.canUseFullScreenIntent()` is false, the app shows one dialog that opens the system setting "Allow full-screen notifications" for p2p. It is shown at most once every 20 hours, at most 6 times.
  - On Xiaomi, Redmi and POCO phones, when "Show on lock screen" is off, the app explains it and opens the MIUI permission screen. This is shown at most 2 times.
- The version is 2.1.8, versionCode 16, and the in-app update check knows it is 2.1.8.

### Server and web (the edits below)
1. **`server/metered.ts`:**
   - `getCachedMeteredIceServers()` caches the Metered TURN credentials. They are reused for 10 minutes and refreshed in the background after 5 minutes. A failure is cached for 15 s only. Parallel calls share one request.
   - `getMeteredUsageStatus({ allowStale: true })` answers immediately from a usage snapshot up to 30 minutes old and refreshes in the background. The 5-minute usage poller and the persisted quota flags still enforce the TURN cutoff exactly as before.
2. **`server/routes.ts`:** `GET /api/calls/ice-servers` uses both and sends `Cache-Control: no-store`. **The returned servers and credentials are the same as before**, so relay behaviour and call quality do not change.
3. **`server/fcm.ts`:**
   - Incoming-call fast path: when the instance has already loaded tokens, it rings the known devices first. It refreshes from Cloud SQL in parallel and rings any extra token right after.
   - `senderAvatarUrl` is added to the FCM data payload only when the whole payload stays under about 3.8 KB, so the encrypted preview always fits.
4. **`server/push.ts`:**
   - Message pushes now carry `senderAvatarUrl`.
   - Missed-call pushes now carry `callerAvatarUrl`.
   - Both use `getCallerPushMeta`, so `photo_visibility` is respected exactly like the incoming-call push. The now-unused `getSenderDisplayName` helper is removed.
5. **`public/push-sw.js`:** web push message and missed-call notifications use the sender's or caller's picture as the icon, falling back to the app icon.
6. **`src/lib/voiceCall.ts`:** `fetchIceServers()` keeps a client cache: 4 minutes for a TURN list, 15 s for the STUN-only fallback, and parallel calls share one request. New `prefetchIceServers()` and `invalidateIceServersCache()`.
7. **`src/context/CallContext.tsx`:**
   - Prefetches the ICE servers 2.5 s after sign-in and again when an incoming call starts ringing, so Answer never waits for that request.
   - The callee sends the SDP answer over the WebSocket **first**. The Firestore session write and the HTTP PATCH then run in parallel. The PATCH still waits for the Firestore write before finishing, so the order after it is unchanged.
   - The callee's fallback ICE poll runs every 0.5 s for the first 8 s of connecting, then every 1.5 s, and stops when the call is active (as before).

**Not changed:** codec, bitrate, audio constraints, echo cancellation, `iceCandidatePoolSize`, ICE servers, relay policy, ICE restart and timeouts. Call audio quality stays exactly as it is now.


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `server/metered.ts`

**Edit 1** — in `server/metered.ts` replace this block:

```ts

const USAGE_CACHE_TTL_MS = 5 * 60 * 1000; // 5-minute server cache to avoid per-call polling
const USAGE_POLL_INTERVAL_MS = 5 * 60 * 1000;

let cachedUsage: { fetchedAtMs: number; status: MeteredUsageStatus } | null = null;
let inFlightUsageFetch: Promise<MeteredUsageStatus> | null = null;
```

with:

```ts

const USAGE_CACHE_TTL_MS = 5 * 60 * 1000; // 5-minute server cache to avoid per-call polling
const USAGE_POLL_INTERVAL_MS = 5 * 60 * 1000;
const USAGE_STALE_MAX_MS = 30 * 60 * 1000; // call setup may use a usage snapshot this old while refreshing

let cachedUsage: { fetchedAtMs: number; status: MeteredUsageStatus } | null = null;
let inFlightUsageFetch: Promise<MeteredUsageStatus> | null = null;
```

**Edit 2** — in `server/metered.ts` replace this block:

```ts

export async function getMeteredUsageStatus(options?: {
  forceRefresh?: boolean;
  onQuotaStateChanged?: () => void;
}): Promise<MeteredUsageStatus> {
  const forceRefresh = Boolean(options?.forceRefresh);
```

with:

```ts

export async function getMeteredUsageStatus(options?: {
  forceRefresh?: boolean;
  allowStale?: boolean;
  onQuotaStateChanged?: () => void;
}): Promise<MeteredUsageStatus> {
  const forceRefresh = Boolean(options?.forceRefresh);
```

**Edit 3** — in `server/metered.ts` replace this block:

```ts
    return cachedUsage.status;
  }

  if (inFlightUsageFetch) {
    return inFlightUsageFetch;
  }
```

with:

```ts
    return cachedUsage.status;
  }

  // Call setup path: answer instantly from a recent (≤ 30 min) snapshot and refresh in the
  // background, so a call never waits on the Metered usage API. The 5-minute poller and the
  // persisted quota flags still enforce the cutoff.
  if (
    !forceRefresh &&
    options?.allowStale &&
    cachedUsage &&
    Date.now() - cachedUsage.fetchedAtMs < USAGE_STALE_MAX_MS
  ) {
    if (!inFlightUsageFetch) {
      inFlightUsageFetch = performMeteredUsageFetch({
        onQuotaStateChanged: options?.onQuotaStateChanged,
      }).finally(() => {
        inFlightUsageFetch = null;
      });
      inFlightUsageFetch.catch(() => {});
    }
    return cachedUsage.status;
  }

  if (inFlightUsageFetch) {
    return inFlightUsageFetch;
  }
```

**Edit 4** — in `server/metered.ts` replace this block:

```ts
  }
}

export async function fetchMeteredIceServers(): Promise<{
  iceServers: RTCIceServer[];
  hasTurnRelay: boolean;
  relayMode: 'stun-only' | 'turn-metered';
  meteredError: string | null;
}> {
  const { meteredHost, apiKey, secretKey } = resolveMeteredEnv();
  if (!meteredHost || !apiKey) {
    return {
```

with:

```ts
  }
}

type MeteredIceServersResult = {
  iceServers: RTCIceServer[];
  hasTurnRelay: boolean;
  relayMode: 'stun-only' | 'turn-metered';
  meteredError: string | null;
};

// TURN credentials cache: the Metered credentials API returns the same long-lived credential set
// for an API key, so fetching it on every call only adds 0.3–4.5 s to call setup. Successful
// results are reused for 10 minutes (refreshed in the background after 5), failures for 15 s.
const ICE_CACHE_FRESH_MS = 5 * 60 * 1000;
const ICE_CACHE_MAX_MS = 10 * 60 * 1000;
const ICE_CACHE_FAIL_MS = 15 * 1000;
let cachedIce: { atMs: number; key: string; result: MeteredIceServersResult } | null = null;
let inFlightIce: Promise<MeteredIceServersResult> | null = null;

function iceCacheKey(): string {
  const { meteredHost, apiKey } = resolveMeteredEnv();
  return `${meteredHost || ''}|${apiKey ? apiKey.slice(-6) : ''}`;
}

function refreshIceCache(key: string): Promise<MeteredIceServersResult> {
  if (inFlightIce) return inFlightIce;
  inFlightIce = fetchMeteredIceServers()
    .then((result) => {
      if (result.hasTurnRelay || !cachedIce || !cachedIce.result.hasTurnRelay) {
        cachedIce = { atMs: Date.now(), key, result };
      }
      return result;
    })
    .finally(() => {
      inFlightIce = null;
    });
  return inFlightIce;
}

/** Cached wrapper around fetchMeteredIceServers() for the call setup path. */
export async function getCachedMeteredIceServers(): Promise<MeteredIceServersResult> {
  const key = iceCacheKey();
  const now = Date.now();
  if (cachedIce && cachedIce.key === key) {
    const age = now - cachedIce.atMs;
    const maxAge = cachedIce.result.hasTurnRelay ? ICE_CACHE_MAX_MS : ICE_CACHE_FAIL_MS;
    if (age < maxAge) {
      if (cachedIce.result.hasTurnRelay && age > ICE_CACHE_FRESH_MS) {
        void refreshIceCache(key).catch(() => {});
      }
      return cachedIce.result;
    }
  }
  return refreshIceCache(key);
}

/** Drops the cached TURN credentials (e.g. after the admin changes Metered keys). */
export function invalidateMeteredIceCache(): void {
  cachedIce = null;
}

export async function fetchMeteredIceServers(): Promise<MeteredIceServersResult> {
  const { meteredHost, apiKey, secretKey } = resolveMeteredEnv();
  if (!meteredHost || !apiKey) {
    return {
```


### File: `server/routes.ts`

**Edit 5** — in `server/routes.ts` replace this block:

```ts
import {
  FALLBACK_FREE_STUN_SERVERS,
  clearMeteredUsageCache,
  fetchMeteredIceServers,
  getMeteredUsageStatus,
  isQuotaCutoffCurrentlyActive,
  resolveMeteredEnv,
```

with:

```ts
import {
  FALLBACK_FREE_STUN_SERVERS,
  clearMeteredUsageCache,
  getCachedMeteredIceServers,
  getMeteredUsageStatus,
  isQuotaCutoffCurrentlyActive,
  resolveMeteredEnv,
```

**Edit 6** — in `server/routes.ts` replace this block:

```ts
    }

    // Re-evaluate live Metered quota & cycle reset before issuing TURN credentials
    const usage = await getMeteredUsageStatus({ onQuotaStateChanged: broadcastPlatformUpdate });
    const cfg = getPlatformConfig();

    if (!cfg.turnRelayEnabled) {
```

with:

```ts
    }

    // Re-evaluate live Metered quota & cycle reset before issuing TURN credentials
    const usage = await getMeteredUsageStatus({
      allowStale: true,
      onQuotaStateChanged: broadcastPlatformUpdate,
    });
    const cfg = getPlatformConfig();

    if (!cfg.turnRelayEnabled) {
```

**Edit 7** — in `server/routes.ts` replace this block:

```ts
      return;
    }

    const meteredResult = await fetchMeteredIceServers();
    res.json({
      iceServers: meteredResult.iceServers,
      hasTurnRelay: meteredResult.hasTurnRelay,
```

with:

```ts
      return;
    }

    const meteredResult = await getCachedMeteredIceServers();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      iceServers: meteredResult.iceServers,
      hasTurnRelay: meteredResult.hasTurnRelay,
```


### File: `server/fcm.ts`

**Edit 8** — in `server/fcm.ts` replace this block:

```ts
  }
  if (payload.silent) data.silent = 'true';

  return data;
}

const INVALID_FCM_ERROR_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
```

with:

```ts
  }
  if (payload.silent) data.silent = 'true';

  // Sender profile picture for message notifications (Android 2.1.8+). Only added while the
  // whole data payload stays inside FCM's 4 KB limit — the encrypted preview always wins.
  if (payload.senderAvatarUrl && payload.senderAvatarUrl.startsWith('/') && payload.senderAvatarUrl.length <= 300) {
    const projected = Buffer.byteLength(JSON.stringify(data), 'utf8') + payload.senderAvatarUrl.length + 40;
    if (projected <= FCM_DATA_SOFT_LIMIT_BYTES) {
      data.senderAvatarUrl = payload.senderAvatarUrl;
    }
  }

  return data;
}

const FCM_DATA_SOFT_LIMIT_BYTES = 3800;

const INVALID_FCM_ERROR_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
```

**Edit 9** — in `server/fcm.ts` replace this block:

```ts
    topic?: string;
  }
): Promise<{ sent: number; removed: number }> {
  if (pgDb) {
    // Fresh instance: make sure tokens are loaded from Cloud SQL first (bounded wait — calls ring for 60 s).
    const critical = payload.type === 'incoming_call';
    await withTimeout(ensureFcmTokensHydrated(), critical ? 8000 : 4000);
    await withTimeout(refreshUserTokensFromCloud(userId, critical), critical ? 4000 : 2000);
  }
  pruneStaleFcmTokens(false);

  const rows = db
    .prepare('SELECT id, fcm_token, package_name FROM fcm_device_tokens WHERE user_id = ?')
    .all(userId) as { id: string; fcm_token: string; package_name: string }[];

  if (rows.length === 0) return { sent: 0, removed: 0 };

  const fcmCtx = await getFcmMessagingApp();
```

with:

```ts
    topic?: string;
  }
): Promise<{ sent: number; removed: number }> {
  const selectRows = () =>
    db
      .prepare('SELECT id, fcm_token, package_name FROM fcm_device_tokens WHERE user_id = ?')
      .all(userId) as { id: string; fcm_token: string; package_name: string }[];

  const critical = payload.type === 'incoming_call';
  if (pgDb && critical && fcmHydrated) {
    // Incoming call fast path: ring the devices we already know about right away and re-check
    // Cloud SQL in parallel; any token only another instance knew about is rung right after.
    pruneStaleFcmTokens(false);
    const localRows = selectRows();
    if (localRows.length > 0) {
      const refresh = withTimeout(refreshUserTokensFromCloud(userId, true), 4000);
      const first = await sendFcmToTokenRows(localRows, payload, opts);
      await refresh;
      const known = new Set(localRows.map((r) => (r.fcm_token || '').trim()));
      const extra = selectRows().filter((r) => !known.has((r.fcm_token || '').trim()));
      if (extra.length === 0) return first;
      const second = await sendFcmToTokenRows(extra, payload, opts);
      return { sent: first.sent + second.sent, removed: first.removed + second.removed };
    }
  }
  if (pgDb) {
    // Fresh instance: make sure tokens are loaded from Cloud SQL first (bounded wait — calls ring for 60 s).
    await withTimeout(ensureFcmTokensHydrated(), critical ? 8000 : 4000);
    await withTimeout(refreshUserTokensFromCloud(userId, critical), critical ? 4000 : 2000);
  }
  pruneStaleFcmTokens(false);
  return sendFcmToTokenRows(selectRows(), payload, opts);
}

async function sendFcmToTokenRows(
  rows: { id: string; fcm_token: string; package_name: string }[],
  payload: PushNotificationPayload,
  opts?: {
    ttlSeconds?: number;
    urgency?: 'very-low' | 'low' | 'normal' | 'high';
    topic?: string;
  }
): Promise<{ sent: number; removed: number }> {
  if (rows.length === 0) return { sent: 0, removed: 0 };

  const fcmCtx = await getFcmMessagingApp();
```


### File: `server/push.ts`

**Edit 10** — in `server/push.ts` replace this block:

```ts
  callerName?: string;
  callerUsername?: string;
  callerAvatarUrl?: string | null;
  status?: string;
  createdAt?: string;
}
```

with:

```ts
  callerName?: string;
  callerUsername?: string;
  callerAvatarUrl?: string | null;
  senderAvatarUrl?: string | null;
  status?: string;
  createdAt?: string;
}
```

**Edit 11** — in `server/push.ts` replace this block:

```ts
  return Boolean(pref?.is_muted);
}

function getSenderDisplayName(userId: string): string {
  const row = db
    .prepare('SELECT display_name, username FROM profiles WHERE id = ?')
    .get(userId) as { display_name?: string; username?: string } | undefined;
  return row?.display_name?.trim() || (row?.username ? `@${row.username}` : 'p2p chats');
}

function getCallerPushMeta(callerId: string): {
  displayName: string;
  username: string | null;
```

with:

```ts
  return Boolean(pref?.is_muted);
}

function getCallerPushMeta(callerId: string): {
  displayName: string;
  username: string | null;
```

**Edit 12** — in `server/push.ts` replace this block:

```ts
    return;
  }

  const senderName = getSenderDisplayName(params.senderId);
  const body = params.isFile
    ? params.mimeCategory === 'image'
      ? 'Sent an encrypted photo'
```

with:

```ts
    return;
  }

  const senderMeta = getCallerPushMeta(params.senderId);
  const senderName = senderMeta.displayName;
  const body = params.isFile
    ? params.mimeCategory === 'image'
      ? 'Sent an encrypted photo'
```

**Edit 13** — in `server/push.ts` replace this block:

```ts
      messageId: params.messageId,
      senderId: params.senderId,
      senderName,
      isFile: params.isFile,
      mimeCategory: params.mimeCategory ?? null,
      ciphertext: params.ciphertext,
```

with:

```ts
      messageId: params.messageId,
      senderId: params.senderId,
      senderName,
      senderAvatarUrl: senderMeta.avatarUrl,
      isFile: params.isFile,
      mimeCategory: params.mimeCategory ?? null,
      ciphertext: params.ciphertext,
```

**Edit 14** — in `server/push.ts` replace this block:

```ts
}): Promise<void> {
  if (!params.calleeId || params.calleeId === params.callerId) return;

  const callerName = getSenderDisplayName(params.callerId);
  const topic = `c_${params.callId.replace(/-/g, '').slice(0, 24)}`;

  if (params.status === 'missed') {
```

with:

```ts
}): Promise<void> {
  if (!params.calleeId || params.calleeId === params.callerId) return;

  const callerMeta = getCallerPushMeta(params.callerId);
  const callerName = callerMeta.displayName;
  const topic = `c_${params.callId.replace(/-/g, '').slice(0, 24)}`;

  if (params.status === 'missed') {
```

**Edit 15** — in `server/push.ts` replace this block:

```ts
        callId: params.callId,
        callerId: params.callerId,
        callerName,
        status: 'missed',
        createdAt: params.endedAt,
      },
```

with:

```ts
        callId: params.callId,
        callerId: params.callerId,
        callerName,
        callerAvatarUrl: callerMeta.avatarUrl,
        status: 'missed',
        createdAt: params.endedAt,
      },
```


### File: `public/push-sw.js`

**Edit 16** — in `public/push-sw.js` replace this block:

```js

      if (type === 'missed_call') {
        const callerName = payload.callerName || payload.title || 'p2p chats';
        await self.registration.showNotification(callerName, {
          body: payload.body || 'Missed voice call',
          icon: '/pwa-192x192.png',
          badge: '/pwa-192x192.png',
          tag,
          renotify: false,
```

with:

```js

      if (type === 'missed_call') {
        const callerName = payload.callerName || payload.title || 'p2p chats';
        const missedIcon =
          typeof payload.callerAvatarUrl === 'string' && payload.callerAvatarUrl.startsWith('/')
            ? payload.callerAvatarUrl
            : '/pwa-192x192.png';
        await self.registration.showNotification(callerName, {
          body: payload.body || 'Missed voice call',
          icon: missedIcon,
          badge: '/pwa-192x192.png',
          tag,
          renotify: false,
```

**Edit 17** — in `public/push-sw.js` replace this block:

```js

      const title = payload.title || payload.senderName || 'p2p chats';
      const body = payload.body || 'New encrypted message';
      await self.registration.showNotification(title, {
        body,
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        tag,
        renotify: true,
```

with:

```js

      const title = payload.title || payload.senderName || 'p2p chats';
      const body = payload.body || 'New encrypted message';
      const senderIcon =
        typeof payload.senderAvatarUrl === 'string' && payload.senderAvatarUrl.startsWith('/')
          ? payload.senderAvatarUrl
          : '/pwa-192x192.png';
      await self.registration.showNotification(title, {
        body,
        icon: senderIcon,
        badge: '/pwa-192x192.png',
        tag,
        renotify: true,
```


### File: `src/lib/voiceCall.ts`

**Edit 18** — in `src/lib/voiceCall.ts` replace this block:

```ts
  return { firestore, firebase };
}

export async function fetchIceServers(): Promise<IceServersResponse> {
  try {
    const res = await apiRequest<IceServersResponse>('/calls/ice-servers');
    if (Array.isArray(res?.iceServers) && res.iceServers.length > 0) {
      return res;
    }
  } catch {
    // Fallback to built-in free STUN servers
  }
  return {
    iceServers: DEFAULT_FREE_STUN_SERVERS,
    hasTurnRelay: false,
    relayMode: 'stun-only',
  };
}

export async function getUserAudioStream(): Promise<MediaStream> {
```

with:

```ts
  return { firestore, firebase };
}

// ICE server cache: TURN credentials are fetched once and reused for a few minutes, so answering
// or placing a call does not wait on a network round trip (prefetched when a call starts ringing).
// The servers/credentials themselves are unchanged, so call quality and relay behaviour stay the same.
const ICE_CACHE_TTL_MS = 4 * 60 * 1000;
const ICE_CACHE_FALLBACK_TTL_MS = 15 * 1000;
let iceCache: { at: number; res: IceServersResponse; fallback: boolean } | null = null;
let iceInFlight: Promise<IceServersResponse> | null = null;

async function loadIceServers(): Promise<IceServersResponse> {
  try {
    const res = await apiRequest<IceServersResponse>('/calls/ice-servers');
    if (Array.isArray(res?.iceServers) && res.iceServers.length > 0) {
      iceCache = { at: Date.now(), res, fallback: !res.hasTurnRelay };
      return res;
    }
  } catch {
    // Fallback to built-in free STUN servers
  }
  const fallback: IceServersResponse = {
    iceServers: DEFAULT_FREE_STUN_SERVERS,
    hasTurnRelay: false,
    relayMode: 'stun-only',
  };
  iceCache = { at: Date.now(), res: fallback, fallback: true };
  return fallback;
}

export async function fetchIceServers(): Promise<IceServersResponse> {
  if (iceCache) {
    const ttl = iceCache.fallback ? ICE_CACHE_FALLBACK_TTL_MS : ICE_CACHE_TTL_MS;
    if (Date.now() - iceCache.at < ttl) return iceCache.res;
  }
  if (!iceInFlight) {
    iceInFlight = loadIceServers().finally(() => {
      iceInFlight = null;
    });
  }
  return iceInFlight;
}

/** Warms the ICE server cache (e.g. when an incoming call starts ringing). Never throws. */
export function prefetchIceServers(): void {
  void fetchIceServers().catch(() => {});
}

/** Clears the cache (e.g. after a call failed to connect, so the next attempt refetches). */
export function invalidateIceServersCache(): void {
  iceCache = null;
}

export async function getUserAudioStream(): Promise<MediaStream> {
```


### File: `src/context/CallContext.tsx`

**Edit 19** — in `src/context/CallContext.tsx` replace this block:

```tsx
    }
  }, [activeCall?.callId, activeCall?.state]);

  const notifyConvCallChanged = useCallback((conversationId: string) => {
    for (const fn of convCallListenersRef.current) {
      fn(conversationId);
```

with:

```tsx
    }
  }, [activeCall?.callId, activeCall?.state]);

  // Connect speed-up: warm the voice-call module and the ICE/TURN server list as soon as a call
  // starts ringing (incoming) or right after sign-in, so answering never waits on that request.
  useEffect(() => {
    if (!user?.id || platformStatus?.voiceCallsEnabled === false) return;
    const t = window.setTimeout(() => {
      void import('../lib/voiceCall.ts').then((vc) => vc.prefetchIceServers()).catch(() => {});
    }, 2500);
    return () => window.clearTimeout(t);
  }, [user?.id, platformStatus?.voiceCallsEnabled]);

  useEffect(() => {
    if (!activeCall || activeCall.direction !== 'incoming') return;
    if (activeCall.state !== 'incoming' && activeCall.state !== 'connecting') return;
    void import('../lib/voiceCall.ts').then((vc) => vc.prefetchIceServers()).catch(() => {});
  }, [activeCall?.callId, activeCall?.direction, activeCall?.state]);

  const notifyConvCallChanged = useCallback((conversationId: string) => {
    for (const fn of convCallListenersRef.current) {
      fn(conversationId);
```

**Edit 20** — in `src/context/CallContext.tsx` replace this block:

```tsx
        if (icePollTimerRef.current !== null) {
          window.clearInterval(icePollTimerRef.current);
        }
        icePollTimerRef.current = window.setInterval(async () => {
          const curr = activeCallRef.current;
          if (!curr || curr.callId !== current.callId || curr.state === 'active') {
```

with:

```tsx
        if (icePollTimerRef.current !== null) {
          window.clearInterval(icePollTimerRef.current);
        }
        // Fallback ICE poll (WS/Firestore trickle is primary): fast for the first seconds of
        // connecting so a missed WS candidate costs ~0.5 s instead of 1.5 s, then back to 1.5 s.
        const icePollStartedAt = Date.now();
        let icePollTick = 0;
        icePollTimerRef.current = window.setInterval(async () => {
          const curr = activeCallRef.current;
          if (!curr || curr.callId !== current.callId || curr.state === 'active') {
```

**Edit 21** — in `src/context/CallContext.tsx` replace this block:

```tsx
            }
            return;
          }
          try {
            const res = await apiRequest<{
              call?: CallLogItem | null;
```

with:

```tsx
            }
            return;
          }
          icePollTick += 1;
          if (Date.now() - icePollStartedAt > 8000 && icePollTick % 3 !== 0) return;
          try {
            const res = await apiRequest<{
              call?: CallLogItem | null;
```

**Edit 22** — in `src/context/CallContext.tsx` replace this block:

```tsx
          } catch {
            // Ignore transient poll errors
          }
        }, 1500);

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        if (
          resolvedSignalingMode === 'firestore' &&
          resolvedFsId &&
          myFbUid &&
          answer.sdp
        ) {
          try {
            await vc.acceptFirestoreCallSession(resolvedFsId, answer.sdp);
          } catch {
            // Fall back cleanly via WS
          }
        }

        sendWsEvent('call:signal', {
          callId: current.callId,
          conversationId: resolvedConvId,
```

with:

```tsx
          } catch {
            // Ignore transient poll errors
          }
        }, 500);

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        // Send the answer over the WebSocket first (fastest path to the caller); the Firestore
        // session update and the HTTP PATCH below run in parallel instead of blocking it.
        sendWsEvent('call:signal', {
          callId: current.callId,
          conversationId: resolvedConvId,
```

**Edit 23** — in `src/context/CallContext.tsx` replace this block:

```tsx
          payload: { sdp: answer.sdp, type: answer.type },
        });

        const effectiveSignalingMode =
          resolvedSignalingMode === 'firestore' && !myFbUid ? 'websocket' : resolvedSignalingMode;

```

with:

```tsx
          payload: { sdp: answer.sdp, type: answer.type },
        });

        const firestoreAcceptPromise: Promise<void> =
          resolvedSignalingMode === 'firestore' && resolvedFsId && myFbUid && answer.sdp
            ? vc.acceptFirestoreCallSession(resolvedFsId, answer.sdp).then(
                () => undefined,
                () => undefined // Fall back cleanly via WS / HTTP
              )
            : Promise.resolve();

        const effectiveSignalingMode =
          resolvedSignalingMode === 'firestore' && !myFbUid ? 'websocket' : resolvedSignalingMode;

```

**Edit 24** — in `src/context/CallContext.tsx` replace this block:

```tsx
          }),
        });

        if (!patchRes.ok) {
          if (patchRes.status === 409 || patchRes.status === 403) {
            callLog('callee', `Accept call rejected with status ${patchRes.status} — call already ended`);
```

with:

```tsx
          }),
        });

        await firestoreAcceptPromise;

        if (!patchRes.ok) {
          if (patchRes.status === 409 || patchRes.status === 403) {
            callLog('callee', `Accept call rejected with status ${patchRes.status} — call already ended`);
```



---

## After applying

1. `npx tsc --noEmit -p .` passes with no errors.
2. Deploy. Then publish the Android app in **Admin → App releases → Android**: upload `p2p-v2.1.8.apk`.
   - Version `2.1.8`
   - Size 5290221 bytes
   - SHA-256 `9b888e6899ee950d83be439905e2585a91bb9d9c3578a5ae5a39bec65bdbd25a`

   Phones on 2.1.7 then get the in-app update prompt. 2.1.8 installs over 2.1.7 (same signing key) and keeps all data.

## Checks

1. **Connect time (both users on Android 2.1.8, or the web app):**
   - Call, and answer on the other phone. "Connecting…" turns into the running timer in about 1–2 s, not 3–4 s.
   - Repeat 3 times, on Wi-Fi and on mobile data.
   - **Audio quality is exactly as before.** Test both directions, mute/unmute, and speaker on/off.
2. **ICE route:** call `GET /api/calls/ice-servers` twice while signed in.
   - The second response returns in a few milliseconds with the same `iceServers`, `hasTurnRelay` and `relayMode`.
   - It still returns `stun-only` with `turnDisabledReason` when TURN is disabled or the quota cutoff is active.
3. **Incoming call while the app is closed (phone unlocked):** the heads-up popup shows the caller's profile picture next to the name, with Answer and Decline. A caller without a picture (or with the photo hidden) shows an initials avatar.
4. **Incoming call on a locked phone:**
   - The full-screen call screen opens over the lock screen, with the picture, Answer and Decline.
   - On Android 14+, if p2p asks to "Allow full-screen notifications", allow it once and test again.
   - On Xiaomi, Redmi or POCO, if p2p asks for "Show on lock screen", allow it.
5. **Message notification:** a message from a contact with a picture shows the picture in the notification, including on the lock screen with previews on. Reply and Mark read still work.
6. **Missed call:** the missed-call notification shows the caller's picture. On web push, the browser notification icon is the caller's or sender's picture.
7. **Privacy:** for a user with "profile photo: nobody" or "contacts", no picture is sent. Message and call notifications show the initials avatar.
8. **No regressions:**
   - Decline from the popup, ending from the ongoing-call notification, call-ended sync between devices, and file-transfer notifications all work as in 2.1.7.
   - Sharing books to "P2P Books" works.
   - The app lock works.
