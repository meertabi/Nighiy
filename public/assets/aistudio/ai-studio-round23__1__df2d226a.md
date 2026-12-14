# Round 23: "Use your own API key" works with providers that block cloud servers (e.g. apinex.bond), and fast "Contents" / "Themes & Settings" in P2P Books

Apply this on top of Round 22 (commit `e9a59a2`). It has 2 new files and exact edits to 9 existing files.

**Rules for applying:**
- Apply EVERYTHING exactly as written. Create the 2 new files with exactly this content. Make the exact edits below, in order.
- Do not rewrite, reorder, "simplify" or refactor anything. Do not touch any other file.
- **No database or `src/db/schema.ts` changes.** The only new data is one optional field (`relay`) inside the EXISTING JSON value of each user-key record in `platform_settings`. Do NOT add tables or columns.
- Do NOT commit `.data/`. No new npm packages.

## 1. "Use your own API key" — providers that block cloud servers

**Problem:** a user entered
- API URL `https://api.apinex.bond/v1/chat/completions`
- a valid, working key

and pressed OK. It failed with "Could not load models for this key: Provider returned HTTP 403: <!DOCTYPE html> …".

**Cause (verified):**
- api.apinex.bond is behind Cloudflare. Its firewall blocks EVERY request to `/v1/*` that comes from Google Cloud IPs, which is where Cloud Run runs. It answers with a Cloudflare "Attention Required! / Sorry, you have been blocked" HTML page and HTTP 403.
- This happens with any headers, any User-Agent, with or without the key. Their public `/api/public/models` works from the same IP. So the key is fine; the server's IP is blocked.
- The same key works from the user's phone or PC, which have home or mobile IPs.
- Their CORS allows any origin (the preflight answers `access-control-allow-origin: <origin>` and allows `authorization, content-type`). So the user's browser or app is allowed to call the API directly.

**Fix: "through your device" transport for a user's own key:**
- **Detection.** The server first tries the provider directly, as before. If the answer is a firewall block page (HTTP 403/429/503/52x with an HTML body mentioning Cloudflare, "Attention Required", "you have been blocked", etc.), it switches that key record to `relay: 'device'`.
- **Relay.** The server then sends the HTTPS request (URL, method, headers including the user's own key, body) over the user's EXISTING WebSocket, as event `byok:relay`, to one of the user's own open P2P apps (newest connection first).
  - The app makes the `fetch` from the user's own internet connection.
  - It answers with `byok:relay:res`: first an `ack`, then `{status, contentType, body}` or `{error}`.
  - The server turns that into a normal `Response`, so the existing translation code (retries, model fallback, parsing) is unchanged.
- **Through the device:**
  - Requests are sent with `stream: false`, so the answer is one small JSON.
  - The connect timeout becomes the engine's total timeout (5 min).
  - The user's key only ever goes to that same user's own devices.
- **Model list (OK button).** The model list is loaded the same way through the device that pressed OK, so the 3rd box (models) fills in normally.
- **If no device is online** (all apps closed) during a translation:
  - The request waits up to 45 s for a device.
  - Then the job pauses cleanly with: "Waiting for your device — this API provider blocks cloud servers, so your own key works through your open P2P app. Open P2P and translation continues automatically."
  - When any of the user's apps connects again (WebSocket `ws:ready`), those paused jobs restart by themselves, but only if the same own key is still the active engine.
- **UI.** A small blue note appears in Translate → "Use your own API key" for such keys: "This provider blocks cloud servers, so your key works through your device. Keep P2P open while a translation runs …".
- **Errors.**
  - Raw HTML is never shown to users any more. Error bodies are cleaned to one short line (Cloudflare → "The provider's firewall (Cloudflare) blocked our server (HTTP 403).", JSON → its `error.message`).
  - A `CustomEngineFatalError` from inside a request now passes straight through `callCustomEngineOnce`, so the job pauses instead of retrying.
- **Unchanged:** providers that work directly (OpenAI, Gemini, Anthropic, OpenRouter, …). They are tried directly first and keep working exactly as before.

**Files:**
- New `server/ownKeyRelay.ts`: the relay, block-page detection and error cleaning.
- New `src/lib/ownKeyRelay.ts`: the browser side; it drops forbidden headers like User-Agent, allows HTTPS only, and caps the answer at 450 KB.
- `server/ws.ts`: accepts the client event `byok:relay:res`, gives the relay the user's sockets, and notifies on connect.
- `server/customEngineClient.ts`: the transport hook `registerEngineTransport`, plus a `doFetch` param in the three adapters.
- `server/customEngines.ts`: `ModelDiscoveryError` and an optional `fetchImpl`.
- `server/userApiKeys.ts`: the `relay` field, the device transport and the OK flow.
- `server/translate.ts`: the pause message and auto-resume.
- `src/context/AuthContext.tsx`: handles `byok:relay`.
- `src/components/AITranslateStudio.tsx`: the note.

## 2. P2P Books: "Contents" and "Themes & Settings" open fast

**Problem:** in the reader, ⋯ → Contents (or Themes & Settings) appeared only after a noticeable delay.

**Causes:**
- The menu's spring exit (a blurred glass layer scaling down) ran at the same time as the sheet's spring entry. The sheet entry animated opacity, scale and position of a big `backdrop-filter` glass sheet for about 0.4 s.
- Every animated frame of a blurred sheet is re-blurred by the GPU. On phones, the first frames were dropped and the sheet showed up late.
- Contents also rendered the whole table of contents in the same frame. For long books (hundreds of chapters) that was a ~100 ms main-thread task right on the tap.

**Fix (`BookReader.tsx`, `books.css`):**
- **Menu.** The ⋯ menu now leaves in 80 ms (opacity only) when an item is tapped.
- **Sheet.** Sheets are visible on the very first frame and only slide 28 px up in 180 ms (tween). There is no fade or scale on the glass. The scrim fades in 140 ms. `.pb-sheet` gets `will-change: transform; contain: layout paint`.
- **Contents rows.**
  - The first frame renders only 40 rows around the current chapter. The full list follows 240 ms later.
  - The current chapter is scrolled into the middle before paint, so it never jumps.
  - Rows in sheet lists use `content-visibility: auto`.
- **Measured** (4× CPU throttle):
  - Tap → sheet fully in place went from ~340–380 ms to ~210 ms.
  - With a 600-chapter book, there is no long task at all on the Contents tap (before: 76–114 ms).
  - The R22 compositor gains (still water) are unchanged.


### New file: `server/ownKeyRelay.ts`

```ts
/**
 * "Through your device" transport for a user's own API key.
 *
 * Some API providers sit behind Cloudflare rules that block every request coming from cloud
 * servers (Google Cloud / Cloud Run IPs) with a "Sorry, you have been blocked" HTML page, while
 * the same key works fine from the user's phone or PC. For those providers the server asks the
 * user's own open P2P app (over its existing WebSocket) to make the HTTPS request and send the
 * response back. The key is the user's own and only ever goes to that user's own devices.
 */
import crypto from 'node:crypto';
import { WebSocket } from 'ws';

export const OWN_KEY_DEVICE_WAIT_MESSAGE =
  'Waiting for your device — this API provider blocks cloud servers, so your own key works through your open P2P app. Open P2P and translation continues automatically.';

/** Text the user sees when the provider blocks our server (Cloudflare etc.). */
export const EDGE_BLOCK_HINT = "The provider's firewall (Cloudflare) blocked our server";

type SocketSource = (userId: string) => WebSocket[];
let socketSource: SocketSource = () => [];
export function setOwnKeyRelaySocketSource(fn: SocketSource): void {
  socketSource = fn;
}

const deviceOnlineListeners = new Set<(userId: string) => void>();
export function onOwnKeyDeviceOnline(fn: (userId: string) => void): void {
  deviceOnlineListeners.add(fn);
}
export function notifyOwnKeyDeviceOnline(userId: string): void {
  for (const fn of deviceOnlineListeners) {
    try {
      fn(userId);
    } catch {
      // ignore listener errors
    }
  }
}

interface PendingRelay {
  userId: string;
  acked: boolean;
  onAck: () => void;
  resolve: (r: { status: number; contentType: string; body: string }) => void;
  reject: (e: Error) => void;
}
const pending = new Map<string, PendingRelay>();

/** Called by ws.ts for the client event `byok:relay:res`. */
export function handleOwnKeyRelayResponse(userId: string, data: Record<string, unknown>): void {
  const id = typeof data.id === 'string' ? data.id : '';
  const p = id ? pending.get(id) : undefined;
  if (!p || p.userId !== userId) return;
  if (data.ack === true) {
    if (!p.acked) {
      p.acked = true;
      p.onAck();
    }
    return;
  }
  pending.delete(id);
  if (typeof data.error === 'string' && data.error) {
    p.reject(new Error(`Your device could not reach the provider: ${data.error.slice(0, 200)}`));
    return;
  }
  const status = Number(data.status);
  p.resolve({
    status: Number.isFinite(status) && status >= 200 && status <= 599 && status !== 204 && status !== 205 && status !== 304 ? status : 502,
    contentType: typeof data.contentType === 'string' ? data.contentType.slice(0, 200) : '',
    body: typeof data.body === 'string' ? data.body : '',
  });
}

export class OwnKeyDeviceOfflineError extends Error {
  constructor() {
    super(OWN_KEY_DEVICE_WAIT_MESSAGE);
    this.name = 'OwnKeyDeviceOfflineError';
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function abortError(signal?: AbortSignal | null): Error {
  const reason = signal?.reason;
  return reason instanceof Error ? reason : new Error('The operation was aborted (timeout)');
}

/** One attempt on one socket. Resolves null when the socket did not answer (frozen tab / app in background). */
function tryOneSocket(
  sock: WebSocket,
  userId: string,
  req: { url: string; method: string; headers: Record<string, string>; body?: string },
  totalMs: number,
  signal?: AbortSignal | null
): Promise<{ status: number; contentType: string; body: string } | null | 'closed'> {
  return new Promise((resolve, reject) => {
    const id = crypto.randomBytes(9).toString('hex');
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(ackTimer);
      clearTimeout(totalTimer);
      signal?.removeEventListener('abort', onAbort);
      sock.off('close', onClose);
      pending.delete(id);
      fn();
    };
    const onAbort = () => finish(() => reject(abortError(signal)));
    // The app was closed / lost its connection while working on it → try another device or wait.
    const onClose = () => finish(() => resolve('closed'));
    sock.on('close', onClose);
    const ackTimer = setTimeout(() => finish(() => resolve(null)), 9_000);
    const totalTimer = setTimeout(
      () => finish(() => reject(new Error('Your device did not get an answer from the provider in time (timeout).'))),
      totalMs
    );
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    pending.set(id, {
      userId,
      acked: false,
      onAck: () => clearTimeout(ackTimer),
      resolve: (r) => finish(() => resolve(r)),
      reject: (e) => finish(() => reject(e)),
    });
    try {
      sock.send(
        JSON.stringify({
          event: 'byok:relay',
          data: { id, url: req.url, method: req.method, headers: req.headers, body: req.body ?? null, timeoutMs: totalMs },
        })
      );
    } catch {
      finish(() => resolve(null));
    }
  });
}

/**
 * fetch()-like call made by one of the user's open P2P apps. Waits up to `waitForDeviceMs` for a
 * device to be online; throws OwnKeyDeviceOfflineError when none answers.
 */
export async function relayFetchThroughUserDevice(
  userId: string,
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal | null },
  opts: { totalMs?: number; waitForDeviceMs?: number } = {}
): Promise<Response> {
  const totalMs = Math.max(10_000, Math.min(opts.totalMs ?? 300_000, 600_000));
  let deadline = Date.now() + Math.max(0, opts.waitForDeviceMs ?? 45_000);
  const req = { url, method: (init.method || 'GET').toUpperCase(), headers: init.headers || {}, body: init.body };
  const tried = new WeakSet<WebSocket>();

  while (true) {
    if (init.signal?.aborted) throw abortError(init.signal);
    // Newest connection first (the app the user is looking at right now).
    const socks = socketSource(userId)
      .filter((s) => s.readyState === WebSocket.OPEN && !tried.has(s))
      .reverse();
    for (const sock of socks) {
      tried.add(sock);
      const r = await tryOneSocket(sock, userId, req, totalMs, init.signal);
      if (r === 'closed') {
        deadline = Math.max(deadline, Date.now() + Math.max(0, opts.waitForDeviceMs ?? 45_000));
        continue;
      }
      if (r) {
        return new Response(r.body, {
          status: r.status,
          headers: { 'content-type': r.contentType || 'application/json' },
        });
      }
    }
    if (Date.now() >= deadline) throw new OwnKeyDeviceOfflineError();
    await sleep(1500);
  }
}

/** True when an HTTP response is a CDN/WAF block page (Cloudflare "Attention Required!" etc.), not the API. */
export function looksLikeEdgeBlock(status: number | undefined, body: string, contentType = ''): boolean {
  if (!status || ![403, 429, 503, 520, 521, 522, 523, 525, 526].includes(status)) return false;
  const text = String(body || '').slice(0, 4000);
  const isHtml = /text\/html/i.test(contentType) || /^\s*<(!doctype|html)/i.test(text);
  if (!isHtml) return false;
  return /cloudflare|attention required|just a moment|you have been blocked|cf-ray|access denied|ddos-guard|akamai/i.test(
    text
  );
}

/** Turns a raw provider error body into one short readable line (never dumps HTML at the user). */
export function cleanProviderErrorText(raw: string, status?: number): string {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (/^\s*<(!doctype|html)/i.test(text) || /<\/(html|body|head)>/i.test(text)) {
    if (looksLikeEdgeBlock(status || 403, text, 'text/html')) {
      return `${EDGE_BLOCK_HINT} (HTTP ${status || 403}).`;
    }
    const title = /<title[^>]*>([^<]{1,120})<\/title>/i.exec(text)?.[1]?.trim();
    return title ? `The provider returned a web page instead of an API answer: "${title}"` : 'The provider returned a web page instead of an API answer.';
  }
  try {
    const j = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown };
    const m =
      typeof j.error === 'string'
        ? j.error
        : typeof j.error?.message === 'string'
          ? j.error.message
          : typeof j.message === 'string'
            ? j.message
            : '';
    if (m) return m.slice(0, 260);
  } catch {
    // not JSON
  }
  return text.slice(0, 260);
}
```


### New file: `src/lib/ownKeyRelay.ts`

```ts
/**
 * "Use your own key" through this device.
 *
 * Some API providers (e.g. behind Cloudflare) block every request that comes from cloud servers,
 * while the same key works from the user's phone / PC. For those keys the server asks this open
 * app (over the normal WebSocket) to make the HTTPS request and send the answer back.
 * Only the user's own key is ever sent here, and only to this user's own devices.
 */

type Send = (event: string, data: Record<string, unknown>) => void;

// Headers a browser sets itself (or refuses) — never forwarded.
const DROP_HEADERS = new Set([
  'user-agent',
  'host',
  'content-length',
  'connection',
  'accept-encoding',
  'origin',
  'referer',
  'cookie',
]);
const MAX_BODY_CHARS = 450_000; // server WebSocket frame limit is 512 KB
const inFlight = new Set<string>();

export function handleOwnKeyRelayRequest(data: Record<string, unknown>, send: Send): void {
  const id = typeof data.id === 'string' ? data.id : '';
  const url = typeof data.url === 'string' ? data.url : '';
  if (!id || !url || inFlight.has(id)) return;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    send('byok:relay:res', { id, error: 'Invalid URL' });
    return;
  }
  if (parsed.protocol !== 'https:') {
    send('byok:relay:res', { id, error: 'Only HTTPS is allowed' });
    return;
  }
  const method = String(data.method || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET';
  const headers: Record<string, string> = {};
  if (data.headers && typeof data.headers === 'object') {
    for (const [k, v] of Object.entries(data.headers as Record<string, unknown>)) {
      if (typeof v === 'string' && !DROP_HEADERS.has(k.toLowerCase())) headers[k] = v;
    }
  }
  const body = method === 'POST' && typeof data.body === 'string' ? data.body : undefined;
  const timeoutMs = Math.min(Math.max(Number(data.timeoutMs) || 300_000, 10_000), 600_000);

  inFlight.add(id);
  send('byok:relay:res', { id, ack: true });

  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  void (async () => {
    try {
      const resp = await fetch(parsed.toString(), {
        method,
        headers,
        body,
        signal: ctrl.signal,
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      });
      let text = await resp.text();
      if (text.length > MAX_BODY_CHARS) {
        if (resp.ok) {
          send('byok:relay:res', { id, error: 'The answer from the provider was too large' });
          return;
        }
        text = text.slice(0, MAX_BODY_CHARS);
      }
      send('byok:relay:res', {
        id,
        status: resp.status,
        contentType: resp.headers.get('content-type') || '',
        body: text,
      });
    } catch (err) {
      const msg = ctrl.signal.aborted ? 'timeout' : err instanceof Error ? err.message : String(err);
      send('byok:relay:res', { id, error: msg || 'Network error' });
    } finally {
      window.clearTimeout(timer);
      inFlight.delete(id);
    }
  })();
}
```


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `server/ws.ts`

**Edit 1** — in `server/ws.ts` replace this block:

```ts
import { isBlockedBetween, verifySessionToken, type SessionPayload } from './auth.ts';
import { persistCallLogToCloud, persistMessageToCloud } from './cloudSync.ts';
import { clearUserReading } from './books.ts';
import {
  MAX_OPEN_WS_CONNECTIONS,
  decrementOpenWsCount,
```

with:

```ts
import { isBlockedBetween, verifySessionToken, type SessionPayload } from './auth.ts';
import { persistCallLogToCloud, persistMessageToCloud } from './cloudSync.ts';
import { clearUserReading } from './books.ts';
import {
  handleOwnKeyRelayResponse,
  notifyOwnKeyDeviceOnline,
  setOwnKeyRelaySocketSource,
} from './ownKeyRelay.ts';
import {
  MAX_OPEN_WS_CONNECTIONS,
  decrementOpenWsCount,
```

**Edit 2** — in `server/ws.ts` replace this block:

```ts
  isAlive?: boolean;
}

const VALID_CLIENT_WS_EVENTS = new Set(['typing:start', 'typing:stop', 'call:signal']);
const preVerifiedUpgradeMeta = new WeakMap<IncomingMessage, { payload: SessionPayload; ip: string }>();

function rejectWsUpgrade(
```

with:

```ts
  isAlive?: boolean;
}

const VALID_CLIENT_WS_EVENTS = new Set(['typing:start', 'typing:stop', 'call:signal', 'byok:relay:res']);
const preVerifiedUpgradeMeta = new WeakMap<IncomingMessage, { payload: SessionPayload; ip: string }>();

function rejectWsUpgrade(
```

**Edit 3** — in `server/ws.ts` replace this block:

```ts

const userSockets = new Map<string, Set<AuthedSocket>>();
export const onlineUserIds = new Set<string>();

export function sendToUser(userId: string, event: string, data: unknown): void {
  const sockets = userSockets.get(userId);
```

with:

```ts

const userSockets = new Map<string, Set<AuthedSocket>>();
export const onlineUserIds = new Set<string>();
// Own API key "through your device": the relay picks one of the user's open sockets.
setOwnKeyRelaySocketSource((uid) => Array.from(userSockets.get(uid) || []));

export function sendToUser(userId: string, event: string, data: unknown): void {
  const sockets = userSockets.get(userId);
```

**Edit 4** — in `server/ws.ts` replace this block:

```ts
    clearUserReading(userId);
    broadcastPresence(userId, true);
    ws.send(JSON.stringify({ event: 'ws:ready', data: { userId, connectedAt: now } }));

    ws.on('pong', () => {
      ws.isAlive = true;
```

with:

```ts
    clearUserReading(userId);
    broadcastPresence(userId, true);
    ws.send(JSON.stringify({ event: 'ws:ready', data: { userId, connectedAt: now } }));
    // Own-key translations that were waiting for this user's device continue now.
    setTimeout(() => notifyOwnKeyDeviceOnline(userId), 1500);

    ws.on('pong', () => {
      ws.isAlive = true;
```

**Edit 5** — in `server/ws.ts` replace this block:

```ts
          return;
        }

        if (msg.event === 'typing:start' || msg.event === 'typing:stop') {
          const cfg = getPlatformConfig();
          if (!cfg.typingIndicatorsEnabled || cfg.maintenanceMode || !cfg.messagingEnabled) {
```

with:

```ts
          return;
        }

        if (msg.event === 'byok:relay:res') {
          handleOwnKeyRelayResponse(userId, msg.data);
          return;
        }

        if (msg.event === 'typing:start' || msg.event === 'typing:stop') {
          const cfg = getPlatformConfig();
          if (!cfg.typingIndicatorsEnabled || cfg.maintenanceMode || !cfg.messagingEnabled) {
```


### File: `server/customEngineClient.ts`

**Edit 6** — in `server/customEngineClient.ts` replace this block:

```ts
  decryptApiKey,
  maskApiKey,
  scrubSecretsFromString,
  recordCustomEngineUsage,
  updateCustomEngineKey,
  clearCustomEngineKeyCooldowns,
  getCustomEngine,
} from './customEngines.ts';

export class CustomEngineFatalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CustomEngineFatalError';
  }
}

// In-memory unsupported param cache (e.g. models that reject temperature or response_format)
// Key: `${engineId}:${paramName}` -> expiresAt
const unsupportedParamsCache = new Map<string, number>();

// In-memory blocked models (e.g. models returning model_not_allowed)
// Key: `${engineId}:${modelName}` -> unblockAt
const blockedModelsCache = new Map<string, number>();

```

with:

```ts
  decryptApiKey,
  maskApiKey,
  scrubSecretsFromString,
  recordCustomEngineUsage,
  updateCustomEngineKey,
  clearCustomEngineKeyCooldowns,
  getCustomEngine,
} from './customEngines.ts';
import { cleanProviderErrorText, looksLikeEdgeBlock } from './ownKeyRelay.ts';

export class CustomEngineFatalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CustomEngineFatalError';
  }
}

// --------------------------------------------------------------------------
// Transport hook: lets a virtual engine (a user's own API key) send its HTTPS requests through
// the user's own device when the provider blocks cloud servers (see ownKeyRelay.ts).
// --------------------------------------------------------------------------
export type EngineFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }
) => Promise<Response>;
export interface EngineTransport {
  /** true → requests go through the user's device (no streaming, longer timeout). */
  relayed: boolean;
  fetch: EngineFetch;
  /** Direct request hit a firewall block page → switch this engine to the device transport. */
  onDirectBlocked?: () => boolean;
}
const transportResolvers: Array<{ prefix: string; resolve: (engine: CustomEngine) => EngineTransport | null }> = [];
export function registerEngineTransport(
  prefix: string,
  resolve: (engine: CustomEngine) => EngineTransport | null
): void {
  transportResolvers.push({ prefix, resolve });
}
const directTransport: EngineTransport = { relayed: false, fetch: (url, init) => fetch(url, init) };
function transportFor(engine: CustomEngine): EngineTransport {
  for (const r of transportResolvers) {
    if (engine.id.startsWith(r.prefix)) {
      const t = r.resolve(engine);
      if (t) return t;
    }
  }
  return directTransport;
}
function isEdgeBlockError(err: unknown): boolean {
  const e = err as { status?: number; message?: unknown } | null;
  return Boolean(e && typeof e.status === 'number' && looksLikeEdgeBlock(e.status, String(e.message || '')));
}

// In-memory unsupported param cache (e.g. models that reject temperature or response_format)
// Key: `${engineId}:${paramName}` -> expiresAt
const unsupportedParamsCache = new Map<string, number>();

// In-memory blocked models (e.g. models returning model_not_allowed)
// Key: `${engineId}:${modelName}` -> unblockAt
const blockedModelsCache = new Map<string, number>();

```

**Edit 7** — in `server/customEngineClient.ts` replace this block:

```ts
          return {
            content: result.content,
            usage: result.usage,
            keyId: activeKeyId,
            latencyMs,
            modelUsed: modelToTry,
          };
        } catch (err: unknown) {
          lastError = err;
          const status = (err as { status?: number })?.status;
          const msg = err instanceof Error ? err.message : String(err || '');
          const scrubbed = scrubSecretsFromString(msg, [plainKey]);

          // 1. Auth errors
          if (status === 401 || (status === 403 && /unauthorized|invalid.?key|api_key|auth|forbidden/i.test(msg))) {
            if (!params.keyOverride) {
              handleAuthFailure(engine.id, activeKeyId, scrubbed);
            }
            recordCustomEngineUsage(engine.id, {
```

with:

```ts
          return {
            content: result.content,
            usage: result.usage,
            keyId: activeKeyId,
            latencyMs,
            modelUsed: modelToTry,
          };
        } catch (err: unknown) {
          // Fatal errors (e.g. own key waiting for the user's device) stop the job cleanly.
          if (err instanceof CustomEngineFatalError) throw err;
          lastError = err;
          const status = (err as { status?: number })?.status;
          const rawMsg =
            err instanceof Error
              ? err.message
              : typeof (err as { message?: unknown })?.message === 'string'
                ? String((err as { message: string }).message)
                : String(err || '');
          // Never show a raw HTML block page to the user.
          const msg = typeof status === 'number' ? cleanProviderErrorText(rawMsg, status) || `HTTP ${status}` : rawMsg;
          if (typeof status === 'number') {
            lastError = { status, message: msg };
          }
          const scrubbed = scrubSecretsFromString(msg, [plainKey]);

          // 1. Auth errors
          if (status === 401 || (status === 403 && /unauthorized|invalid.?key|api_key|auth|forbidden/i.test(msg))) {
            if (!params.keyOverride) {
              handleAuthFailure(engine.id, activeKeyId, scrubbed);
            }
            recordCustomEngineUsage(engine.id, {
```

**Edit 8** — in `server/customEngineClient.ts` replace this block:

```ts
            break; // Break retry loop to move to next candidate model
          }

          // 3. Rate limits or temporary server errors
          const isRateLimit = status === 429 || /rate limit|quota|too many requests/i.test(msg);
          const isTransient =
            isRateLimit ||
            (status && status >= 500) ||
            /econnreset|etimedout|enotfound|fetch failed|stream terminated|timeout|busy|overloaded/i.test(msg);

          if (isTransient) {
            if (isRateLimit) {
              // Adaptive concurrency reduction for 5 minutes
              adaptiveConcurrencyCache.set(engine.id, { penalty: 1, until: Date.now() + 5 * 60 * 1000 });
            }
            const backoffs = [2000, 6000, 15000, 30000];
            const baseWait = backoffs[Math.min(retry, backoffs.length - 1)];
```

with:

```ts
            break; // Break retry loop to move to next candidate model
          }

          // 3. Rate limits or temporary server errors
          const isRateLimit = status === 429 || /rate limit|quota|too many requests/i.test(msg);
          const isTransient =
            isRateLimit ||
            (status && status >= 500) ||
            /econnreset|etimedout|enotfound|fetch failed|failed to fetch|could not reach the provider|stream terminated|timeout|busy|overloaded/i.test(msg);

          if (isTransient) {
            if (isRateLimit) {
              // Adaptive concurrency reduction for 5 minutes
              adaptiveConcurrencyCache.set(engine.id, { penalty: 1, until: Date.now() + 5 * 60 * 1000 });
            }
            const backoffs = [2000, 6000, 15000, 30000];
            const baseWait = backoffs[Math.min(retry, backoffs.length - 1)];
```

**Edit 9** — in `server/customEngineClient.ts` replace this block:

```ts
            httpStatus: status,
            errorMessage: scrubbed,
          });
          throw new Error(`[${engine.publicName}] ${scrubbed}`);
        }
      }
    }

    const finalMsg = lastError instanceof Error ? lastError.message : String(lastError || 'Unknown provider error');
    throw new Error(`[${engine.publicName}] Request failed: ${finalMsg}`);
  } finally {
    releaseConcurrency();
  }
}

async function executeSingleCustomRequest(params: {
  engine: CustomEngine;
```

with:

```ts
            httpStatus: status,
            errorMessage: scrubbed,
          });
          throw new Error(`[${engine.publicName}] ${scrubbed}`);
        }
      }
    }

    const finalMsg =
      lastError instanceof Error
        ? lastError.message
        : typeof (lastError as { message?: unknown })?.message === 'string'
          ? `${(lastError as { status?: number }).status ? `HTTP ${(lastError as { status?: number }).status}: ` : ''}${(lastError as { message: string }).message}`
          : String(lastError || 'Unknown provider error');
    throw new Error(`[${engine.publicName}] Request failed: ${finalMsg}`);
  } finally {
    releaseConcurrency();
  }
}

async function executeSingleCustomRequest(params: {
  engine: CustomEngine;
```

**Edit 10** — in `server/customEngineClient.ts` replace this block:

```ts
  apiKey: string;
  controller?: { paused: boolean; cancelled: boolean };
}): Promise<{
  content: string;
  usage?: { prompt_tokens: number; completion_tokens: number };
}> {
  const { engine, model, systemPrompt, userPrompt, apiKey, controller } = params;

  if (engine.provider === 'openai_compatible') {
    return callOpenAiCompatible({ engine, model, systemPrompt, userPrompt, apiKey, controller });
  }

  if (engine.provider === 'anthropic') {
    return callAnthropic({ engine, model, systemPrompt, userPrompt, apiKey, controller });
  }

  if (engine.provider === 'gemini') {
    return callGeminiCustom({ engine, model, systemPrompt, userPrompt, apiKey, controller });
  }

  throw new Error(`Unsupported provider: ${engine.provider}`);
}

// --------------------------------------------------------------------------
// OpenAI-Compatible Provider Adapter
// --------------------------------------------------------------------------

async function callOpenAiCompatible(params: {
  engine: CustomEngine;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  apiKey: string;
  controller?: { paused: boolean; cancelled: boolean };
}): Promise<{ content: string; usage?: { prompt_tokens: number; completion_tokens: number } }> {
  const { engine, model, systemPrompt, userPrompt, apiKey } = params;

  let url = engine.baseUrl.trim();
  try {
    const parsedUrl = new URL(url);
    const cleanPath = parsedUrl.pathname.replace(/\/+$/, '');
    if (!cleanPath.endsWith('/chat/completions') && !cleanPath.endsWith('/completions')) {
```

with:

```ts
  apiKey: string;
  controller?: { paused: boolean; cancelled: boolean };
}): Promise<{
  content: string;
  usage?: { prompt_tokens: number; completion_tokens: number };
}> {
  const { engine, model, systemPrompt, userPrompt, apiKey, controller } = params;

  const run = (eng: CustomEngine, doFetch: EngineFetch) => {
    if (eng.provider === 'openai_compatible') {
      return callOpenAiCompatible({ engine: eng, model, systemPrompt, userPrompt, apiKey, controller, doFetch });
    }
    if (eng.provider === 'anthropic') {
      return callAnthropic({ engine: eng, model, systemPrompt, userPrompt, apiKey, controller, doFetch });
    }
    if (eng.provider === 'gemini') {
      return callGeminiCustom({ engine: eng, model, systemPrompt, userPrompt, apiKey, controller, doFetch });
    }
    throw new Error(`Unsupported provider: ${eng.provider}`);
  };
  // Through the user's device: one complete answer (no streaming) and the whole request time as timeout.
  const relayedEngine = (): CustomEngine => ({
    ...engine,
    stream: false,
    connectTimeoutMs: Math.max(engine.connectTimeoutMs || 30_000, engine.totalTimeoutMs || 300_000),
  });

  const transport = transportFor(engine);
  if (transport.relayed) return run(relayedEngine(), transport.fetch);
  try {
    return await run(engine, transport.fetch);
  } catch (err) {
    if (transport.onDirectBlocked && isEdgeBlockError(err) && transport.onDirectBlocked()) {
      const next = transportFor(engine);
      if (next.relayed) return run(relayedEngine(), next.fetch);
    }
    throw err;
  }
}

// --------------------------------------------------------------------------
// OpenAI-Compatible Provider Adapter
// --------------------------------------------------------------------------

async function callOpenAiCompatible(params: {
  engine: CustomEngine;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  apiKey: string;
  controller?: { paused: boolean; cancelled: boolean };
  doFetch?: EngineFetch;
}): Promise<{ content: string; usage?: { prompt_tokens: number; completion_tokens: number } }> {
  const { engine, model, systemPrompt, userPrompt, apiKey } = params;

  let url = engine.baseUrl.trim();
  try {
    const parsedUrl = new URL(url);
    const cleanPath = parsedUrl.pathname.replace(/\/+$/, '');
    if (!cleanPath.endsWith('/chat/completions') && !cleanPath.endsWith('/completions')) {
```

**Edit 11** — in `server/customEngineClient.ts` replace this block:

```ts
    body.response_format = { type: 'json_object' };
  }

  const connectAbort = new AbortController();
  const connectTimeout = setTimeout(() => connectAbort.abort(), engine.connectTimeoutMs || 30_000);

  let resp: Response;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: connectAbort.signal,
    });
  } finally {
    clearTimeout(connectTimeout);
  }
```

with:

```ts
    body.response_format = { type: 'json_object' };
  }

  const connectAbort = new AbortController();
  const connectTimeout = setTimeout(() => connectAbort.abort(), engine.connectTimeoutMs || 30_000);

  let resp: Response;
  try {
    resp = await (params.doFetch || directTransport.fetch)(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: connectAbort.signal,
    });
  } finally {
    clearTimeout(connectTimeout);
  }
```

**Edit 12** — in `server/customEngineClient.ts` replace this block:

```ts

async function callAnthropic(params: {
  engine: CustomEngine;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  apiKey: string;
  controller?: { paused: boolean; cancelled: boolean };
}): Promise<{ content: string; usage?: { prompt_tokens: number; completion_tokens: number } }> {
  const { engine, model, systemPrompt, userPrompt, apiKey } = params;

  let url = engine.baseUrl.replace(/\/+$/, '');
  if (!url.endsWith('/v1/messages')) {
    url = `${url}/v1/messages`;
  }

```

with:

```ts

async function callAnthropic(params: {
  engine: CustomEngine;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  apiKey: string;
  controller?: { paused: boolean; cancelled: boolean };
  doFetch?: EngineFetch;
}): Promise<{ content: string; usage?: { prompt_tokens: number; completion_tokens: number } }> {
  const { engine, model, systemPrompt, userPrompt, apiKey } = params;

  let url = engine.baseUrl.replace(/\/+$/, '');
  if (!url.endsWith('/v1/messages')) {
    url = `${url}/v1/messages`;
  }

```

**Edit 13** — in `server/customEngineClient.ts` replace this block:

```ts
    body.temperature = engine.temperature;
  }

  const connectAbort = new AbortController();
  const connectTimeout = setTimeout(() => connectAbort.abort(), engine.connectTimeoutMs || 30_000);

  let resp: Response;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: connectAbort.signal,
    });
  } finally {
    clearTimeout(connectTimeout);
  }
```

with:

```ts
    body.temperature = engine.temperature;
  }

  const connectAbort = new AbortController();
  const connectTimeout = setTimeout(() => connectAbort.abort(), engine.connectTimeoutMs || 30_000);

  let resp: Response;
  try {
    resp = await (params.doFetch || directTransport.fetch)(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: connectAbort.signal,
    });
  } finally {
    clearTimeout(connectTimeout);
  }
```

**Edit 14** — in `server/customEngineClient.ts` replace this block:

```ts

async function callGeminiCustom(params: {
  engine: CustomEngine;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  apiKey: string;
  controller?: { paused: boolean; cancelled: boolean };
}): Promise<{ content: string; usage?: { prompt_tokens: number; completion_tokens: number } }> {
  const { engine, model, systemPrompt, userPrompt, apiKey } = params;

  let base = engine.baseUrl.replace(/\/+$/, '');
  if (!base || base.includes('chat/completions')) {
    base = 'https://generativelanguage.googleapis.com/v1beta';
  }

```

with:

```ts

async function callGeminiCustom(params: {
  engine: CustomEngine;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  apiKey: string;
  controller?: { paused: boolean; cancelled: boolean };
  doFetch?: EngineFetch;
}): Promise<{ content: string; usage?: { prompt_tokens: number; completion_tokens: number } }> {
  const { engine, model, systemPrompt, userPrompt, apiKey } = params;

  let base = engine.baseUrl.replace(/\/+$/, '');
  if (!base || base.includes('chat/completions')) {
    base = 'https://generativelanguage.googleapis.com/v1beta';
  }

```

**Edit 15** — in `server/customEngineClient.ts` replace this block:

```ts
    ...engine.extraBody,
  };

  const connectAbort = new AbortController();
  const connectTimeout = setTimeout(() => connectAbort.abort(), engine.connectTimeoutMs || 30_000);

  let resp: Response;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: connectAbort.signal,
    });
  } finally {
    clearTimeout(connectTimeout);
  }
```

with:

```ts
    ...engine.extraBody,
  };

  const connectAbort = new AbortController();
  const connectTimeout = setTimeout(() => connectAbort.abort(), engine.connectTimeoutMs || 30_000);

  let resp: Response;
  try {
    resp = await (params.doFetch || directTransport.fetch)(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: connectAbort.signal,
    });
  } finally {
    clearTimeout(connectTimeout);
  }
```


### File: `server/customEngines.ts`

**Edit 16** — in `server/customEngines.ts` replace this block:

```ts
import { db } from './db.ts';
import { persistPlatformSettingKeyToCloudBg } from './cloudSync.ts';
import { getDefaultTranslationPrompt, getDefaultGlossaryPrompt } from './translateEngineConfig.ts';

export type CustomProviderType = 'openai_compatible' | 'anthropic' | 'gemini';

```

with:

```ts
import { db } from './db.ts';
import { persistPlatformSettingKeyToCloudBg } from './cloudSync.ts';
import { getDefaultTranslationPrompt, getDefaultGlossaryPrompt } from './translateEngineConfig.ts';
import { EDGE_BLOCK_HINT, cleanProviderErrorText, looksLikeEdgeBlock } from './ownKeyRelay.ts';

export type CustomProviderType = 'openai_compatible' | 'anthropic' | 'gemini';

```

**Edit 17** — in `server/customEngines.ts` replace this block:

```ts
  return parsed.toString();
}

export async function discoverModelsForProvider(params: {
  provider: CustomProviderType;
  baseUrl: string;
  apiKey: string;
  extraHeaders?: Record<string, string>;
}): Promise<string[]> {
  const { provider, apiKey } = params;
  const trimmedKey = (apiKey || '').trim();
```

with:

```ts
  return parsed.toString();
}

/** Model list request failed. `edgeBlocked` = a firewall (Cloudflare) blocked our server, not the key. */
export class ModelDiscoveryError extends Error {
  edgeBlocked: boolean;
  status: number | null;
  constructor(message: string, opts: { edgeBlocked?: boolean; status?: number | null } = {}) {
    super(message);
    this.name = 'ModelDiscoveryError';
    this.edgeBlocked = Boolean(opts.edgeBlocked);
    this.status = opts.status ?? null;
  }
}

export async function discoverModelsForProvider(params: {
  provider: CustomProviderType;
  baseUrl: string;
  apiKey: string;
  extraHeaders?: Record<string, string>;
  /** Optional transport (a user's own key can be sent through the user's device). */
  fetchImpl?: (
    url: string,
    init: { method: string; headers: Record<string, string>; signal?: AbortSignal }
  ) => Promise<Response>;
  timeoutMs?: number;
}): Promise<string[]> {
  const { provider, apiKey } = params;
  const trimmedKey = (apiKey || '').trim();
```

**Edit 18** — in `server/customEngines.ts` replace this block:

```ts
  }

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 15_000);
  let resp: Response;
  try {
    resp = await fetch(modelsUrl, {
      method: 'GET',
      headers,
      signal: abort.signal,
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new Error(`Unable to connect to ${modelsUrl}: ${scrubSecretsFromString(rawMsg, [trimmedKey])}`);
  } finally {
```

with:

```ts
  }

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), params.timeoutMs || 15_000);
  let resp: Response;
  try {
    resp = await (params.fetchImpl || ((u, i) => fetch(u, i)))(modelsUrl, {
      method: 'GET',
      headers,
      signal: abort.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'OwnKeyDeviceOfflineError') throw err;
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new Error(`Unable to connect to ${modelsUrl}: ${scrubSecretsFromString(rawMsg, [trimmedKey])}`);
  } finally {
```

**Edit 19** — in `server/customEngines.ts` replace this block:

```ts

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    const scrubbed = scrubSecretsFromString(errText.slice(0, 260), [trimmedKey]);
    throw new Error(`Provider returned HTTP ${resp.status}${scrubbed ? `: ${scrubbed}` : ''}`);
  }

  const raw = (await resp.json()) as
```

with:

```ts

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    const contentType = resp.headers.get('content-type') || '';
    if (looksLikeEdgeBlock(resp.status, errText, contentType)) {
      throw new ModelDiscoveryError(`${EDGE_BLOCK_HINT} (HTTP ${resp.status}).`, {
        edgeBlocked: true,
        status: resp.status,
      });
    }
    const cleaned = scrubSecretsFromString(cleanProviderErrorText(errText, resp.status), [trimmedKey]);
    throw new ModelDiscoveryError(`Provider returned HTTP ${resp.status}${cleaned ? `: ${cleaned}` : ''}`, {
      status: resp.status,
    });
  }

  const raw = (await resp.json()) as
```


### File: `server/userApiKeys.ts`

**Edit 20** — in `server/userApiKeys.ts` replace this block:

```ts
  decryptApiKey,
  discoverModelsForProvider,
  encryptApiKey,
  registerVirtualEngineResolver,
  validateAndNormalizeEngineUrl,
} from './customEngines.ts';
import { CustomEngineFatalError } from './customEngineClient.ts';

export const USER_KEY_ENGINE_PREFIX = 'custom_byok_';
const SETTING_PREFIX = 'translate_user_api_key:';
```

with:

```ts
  decryptApiKey,
  discoverModelsForProvider,
  encryptApiKey,
  ModelDiscoveryError,
  registerVirtualEngineResolver,
  validateAndNormalizeEngineUrl,
} from './customEngines.ts';
import { CustomEngineFatalError, registerEngineTransport } from './customEngineClient.ts';
import {
  OWN_KEY_DEVICE_WAIT_MESSAGE,
  OwnKeyDeviceOfflineError,
  relayFetchThroughUserDevice,
} from './ownKeyRelay.ts';

export const USER_KEY_ENGINE_PREFIX = 'custom_byok_';
const SETTING_PREFIX = 'translate_user_api_key:';
```

**Edit 21** — in `server/userApiKeys.ts` replace this block:

```ts
  lastUsedAt: string | null;
  requests: number;
  jobsCompleted: number;
}

export function isUserKeyEngineId(id: string | null | undefined): boolean {
```

with:

```ts
  lastUsedAt: string | null;
  requests: number;
  jobsCompleted: number;
  /**
   * 'device' → the provider blocks cloud servers (Cloudflare), so requests with this key are made by
   * the user's own open P2P app (see ownKeyRelay.ts). Optional field (older records have none).
   */
  relay?: 'device' | null;
}

export function isUserKeyEngineId(id: string | null | undefined): boolean {
```

**Edit 22** — in `server/userApiKeys.ts` replace this block:

```ts
    lastError: rec.lastError,
    createdAt: rec.createdAt,
    activatedAt: rec.activatedAt,
  };
}

```

with:

```ts
    lastError: rec.lastError,
    createdAt: rec.createdAt,
    activatedAt: rec.activatedAt,
    throughDevice: rec.relay === 'device',
  };
}

```

**Edit 23** — in `server/userApiKeys.ts` replace this block:

```ts
  await saveRecord(rec);

  try {
    const models = await discoverModelsForProvider({ provider, baseUrl, apiKey });
    rec.models = models.slice(0, 400);
    rec.lastError = models.length ? null : 'This key returned no usable models.';
    if (rec.status !== 'active') rec.status = models.length ? 'pending' : 'error';
```

with:

```ts
  await saveRecord(rec);

  try {
    let models: string[];
    try {
      models = await discoverModelsForProvider({ provider, baseUrl, apiKey });
      rec.relay = null; // our server can reach this provider directly
    } catch (err) {
      if (!(err instanceof ModelDiscoveryError) || !err.edgeBlocked) throw err;
      // The provider's firewall blocks cloud servers (not the key): ask the user's own open app.
      const userId = params.userId;
      try {
        models = await discoverModelsForProvider({
          provider,
          baseUrl,
          apiKey,
          timeoutMs: 30_000,
          fetchImpl: (url, init) =>
            relayFetchThroughUserDevice(userId, url, init, { totalMs: 25_000, waitForDeviceMs: 6_000 }),
        });
      } catch (relayErr) {
        if (relayErr instanceof OwnKeyDeviceOfflineError) {
          throw new Error(
            "This provider blocks cloud servers, so your key must work through your device, but your P2P app is not connected right now. Check your internet and press OK again."
          );
        }
        throw relayErr;
      }
      rec.relay = 'device';
    }
    rec.models = models.slice(0, 400);
    rec.lastError = models.length ? null : 'This key returned no usable models.';
    if (rec.status !== 'active') rec.status = models.length ? 'pending' : 'error';
```

**Edit 24** — in `server/userApiKeys.ts` replace this block:

```ts
  return rec ? buildEngine(rec) : null;
});

const touchTimers = new Map<string, number>();
/**
 * Called before every request made with a user key: returns the plain key, or stops the job if the
```

with:

```ts
  return rec ? buildEngine(rec) : null;
});

// Providers that block cloud servers: the user's own key runs through the user's own open app.
registerEngineTransport(USER_KEY_ENGINE_PREFIX, (engine) => {
  const rec = readRecord(recordIdFromEngineId(engine.id));
  if (!rec) return null;
  if (rec.relay === 'device') {
    const userId = rec.userId;
    return {
      relayed: true,
      fetch: async (url, init) => {
        try {
          return await relayFetchThroughUserDevice(userId, url, init, {
            totalMs: Math.max(60_000, engine.totalTimeoutMs || 300_000),
            waitForDeviceMs: 45_000,
          });
        } catch (err) {
          // No device online → the job pauses and continues by itself when the user opens P2P.
          if (err instanceof OwnKeyDeviceOfflineError) throw new CustomEngineFatalError(OWN_KEY_DEVICE_WAIT_MESSAGE);
          throw err;
        }
      },
    };
  }
  return {
    relayed: false,
    fetch: (url, init) => fetch(url, init),
    onDirectBlocked: () => {
      const fresh = readRecord(rec.id);
      if (!fresh) return false;
      fresh.relay = 'device';
      void saveRecord(fresh);
      // saveRecord writes locally first (synchronously) — make sure the next lookup sees it.
      return readRecord(rec.id)?.relay === 'device';
    },
  };
});

const touchTimers = new Map<string, number>();
/**
 * Called before every request made with a user key: returns the plain key, or stops the job if the
```


### File: `server/translate.ts`

**Edit 25** — in `server/translate.ts` replace this block:

```ts
  type CustomEngine,
} from './customEngines.ts';
import { callCustomEngineOnce, CustomEngineFatalError } from './customEngineClient.ts';
import { createEnginesRouter, createCustomEnginesRouter } from './translateAdminRoutes.ts';
import {
  freeCodePrefix,
```

with:

```ts
  type CustomEngine,
} from './customEngines.ts';
import { callCustomEngineOnce, CustomEngineFatalError } from './customEngineClient.ts';
import { OWN_KEY_DEVICE_WAIT_MESSAGE, onOwnKeyDeviceOnline } from './ownKeyRelay.ts';
import { createEnginesRouter, createCustomEnginesRouter } from './translateAdminRoutes.ts';
import {
  freeCodePrefix,
```

**Edit 26** — in `server/translate.ts` replace this block:

```ts
      const isCustomFatal = err instanceof CustomEngineFatalError;
      const isKeyErr = msg.includes('API credentials') || msg.includes('not configured');
      const errDisplay = isCustomFatal
        ? 'Engine temporarily unavailable — your progress is saved.'
        : isKeyErr
          ? msg
          : `Auto-paused after retries (${msg}). Your chapter progress is saved—press Resume anytime.`;
```

with:

```ts
      const isCustomFatal = err instanceof CustomEngineFatalError;
      const isKeyErr = msg.includes('API credentials') || msg.includes('not configured');
      const errDisplay = isCustomFatal
        ? msg === OWN_KEY_DEVICE_WAIT_MESSAGE
          ? OWN_KEY_DEVICE_WAIT_MESSAGE
          : 'Engine temporarily unavailable — your progress is saved.'
        : isKeyErr
          ? msg
          : `Auto-paused after retries (${msg}). Your chapter progress is saved—press Resume anytime.`;
```

**Edit 27** — in `server/translate.ts` replace this block:

```ts
  }
}

// Auto-resume interrupted 'running' jobs after Cloud SQL hydration completes, otherwise pause cleanly
export async function resumeInterruptedTranslateJobsOnBoot(): Promise<void> {
  try {
```

with:

```ts
  }
}

// Own API key through the user's device: jobs paused while no device was online continue as soon
// as one of the user's P2P apps connects again.
const ownKeyResumeAt = new Map<string, number>();
onOwnKeyDeviceOnline((userId) => {
  const last = ownKeyResumeAt.get(userId) || 0;
  if (Date.now() - last < 10_000) return;
  ownKeyResumeAt.set(userId, Date.now());
  try {
    const rows = db
      .prepare(
        "SELECT id, owner_device_hash, owner_user_id, engine_tier FROM translate_jobs WHERE owner_user_id = ? AND status = 'paused' AND error_message = ?"
      )
      .all(userId, OWN_KEY_DEVICE_WAIT_MESSAGE) as Array<{
      id: string;
      owner_device_hash: string;
      owner_user_id: string | null;
      engine_tier: string | null;
    }>;
    for (const r of rows) {
      if (activeJobControllers.get(r.id)?.running) continue;
      const acc = getDeviceActiveAccess(r.owner_device_hash, r.owner_user_id);
      if (!acc.unlocked || !acc.tier || acc.tier !== r.engine_tier) continue; // key removed / changed
      db.prepare(
        "UPDATE translate_jobs SET status = 'running', phase = 'translating', error_message = NULL, updated_at = ? WHERE id = ?"
      ).run(new Date().toISOString(), r.id);
      void persistTranslateJobToCloud(r.id).catch(() => {});
      void runWithAutoResume(r.id);
    }
  } catch (err) {
    console.warn('[translate] Own-key resume warning:', err instanceof Error ? err.message : err);
  }
});

// Auto-resume interrupted 'running' jobs after Cloud SQL hydration completes, otherwise pause cleanly
export async function resumeInterruptedTranslateJobsOnBoot(): Promise<void> {
  try {
```


### File: `src/context/AuthContext.tsx`

**Edit 28** — in `src/context/AuthContext.tsx` replace this block:

```tsx
import { nativeRegisterPush, nativeUnregisterPush } from '../lib/nativeAndroid.ts';
import { clearShellCache, readShellCache, writeShellCache } from '../lib/shellCache.ts';
import { isThemeExplicit, pushThemeToServer, useTheme } from './ThemeContext.tsx';

export type WsEventHandler = (event: string, data: Record<string, unknown>) => void;

```

with:

```tsx
import { nativeRegisterPush, nativeUnregisterPush } from '../lib/nativeAndroid.ts';
import { clearShellCache, readShellCache, writeShellCache } from '../lib/shellCache.ts';
import { isThemeExplicit, pushThemeToServer, useTheme } from './ThemeContext.tsx';
import { handleOwnKeyRelayRequest } from '../lib/ownKeyRelay.ts';

export type WsEventHandler = (event: string, data: Record<string, unknown>) => void;

```

**Edit 29** — in `src/context/AuthContext.tsx` replace this block:

```tsx
      ws.onmessage = (evt) => {
        try {
          const parsed = JSON.parse(evt.data) as { event: string; data: Record<string, unknown> };
          if (parsed.event === 'platform:settings_updated') {
            void refreshPlatformStatus();
            void refreshSession().catch(() => {});
```

with:

```tsx
      ws.onmessage = (evt) => {
        try {
          const parsed = JSON.parse(evt.data) as { event: string; data: Record<string, unknown> };
          if (parsed.event === 'byok:relay') {
            // Own API key whose provider blocks cloud servers: this app makes the request.
            handleOwnKeyRelayRequest(parsed.data || {}, (event, data) => {
              if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ event, data }));
            });
            return;
          }
          if (parsed.event === 'platform:settings_updated') {
            void refreshPlatformStatus();
            void refreshSession().catch(() => {});
```


### File: `src/components/AITranslateStudio.tsx`

**Edit 30** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
  lastError: string | null;
  createdAt: string;
  activatedAt: string | null;
}

const OWN_KEY_PREFIX = 'custom_byok_';

/** Shown after the key is activated and again after a translation with it completes. */
function OwnKeyWarningModal({ reason, onClose }: { reason: 'activated' | 'completed'; onClose: () => void }) {
  // Portal to <body> so it sits above the studio scroll area and the buddy overlay.
```

with:

```tsx
  lastError: string | null;
  createdAt: string;
  activatedAt: string | null;
  /** The provider blocks cloud servers → requests are made by the user's open P2P app. */
  throughDevice?: boolean;
}

const OWN_KEY_PREFIX = 'custom_byok_';

function OwnKeyThroughDeviceNote() {
  return (
    <p className="text-[11px] leading-relaxed text-sky-800 dark:text-sky-300 bg-sky-500/10 border border-sky-500/20 rounded-xl px-3 py-2">
      This provider blocks cloud servers, so your key works through your device. Keep P2P open while a translation runs — if you
      close it, the translation pauses and continues by itself when you open P2P again.
    </p>
  );
}

/** Shown after the key is activated and again after a translation with it completes. */
function OwnKeyWarningModal({ reason, onClose }: { reason: 'activated' | 'completed'; onClose: () => void }) {
  // Portal to <body> so it sits above the studio scroll area and the buddy overlay.
```

**Edit 31** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
                        <span className="font-mono text-slate-700 dark:text-zinc-200 break-all">{ownKey.apiUrl}</span>
                        <span className="font-mono text-slate-500 dark:text-zinc-400">{ownKey.maskedKey}</span>
                      </div>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <select
                          value={ownModelPick}
```

with:

```tsx
                        <span className="font-mono text-slate-700 dark:text-zinc-200 break-all">{ownKey.apiUrl}</span>
                        <span className="font-mono text-slate-500 dark:text-zinc-400">{ownKey.maskedKey}</span>
                      </div>
                      {ownKey.throughDevice && <OwnKeyThroughDeviceNote />}
                      <div className="flex flex-col sm:flex-row gap-2">
                        <select
                          value={ownModelPick}
```

**Edit 32** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
                          </button>
                        </div>
                      )}
                      {ownKey && !ownEditing && ownKey.status === 'error' && ownKey.lastError && (
                        <p className="text-xs text-red-600 dark:text-red-400 break-words">{ownKey.lastError}</p>
                      )}
```

with:

```tsx
                          </button>
                        </div>
                      )}
                      {ownKey && !ownEditing && ownKey.status === 'pending' && ownKey.throughDevice && <OwnKeyThroughDeviceNote />}
                      {ownKey && !ownEditing && ownKey.status === 'error' && ownKey.lastError && (
                        <p className="text-xs text-red-600 dark:text-red-400 break-words">{ownKey.lastError}</p>
                      )}
```


### File: `src/components/books/BookReader.tsx`

**Edit 33** — in `src/components/books/BookReader.tsx` replace this block:

```tsx
 *
 * While a book is open the app is fully offline (see lib/books/readingMode.ts).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
```

with:

```tsx
 *
 * While a book is open the app is fully offline (see lib/books/readingMode.ts).
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
```

**Edit 34** — in `src/components/books/BookReader.tsx` replace this block:

```tsx
        : '';
  const scrubValue = scrub ?? (loc?.fraction ?? 0) * 1000;
  const glass = 'pb-glass';
  const flat = flatToc(toc);

  return (
    <div
```

with:

```tsx
        : '';
  const scrubValue = scrub ?? (loc?.fraction ?? 0) * 1000;
  const glass = 'pb-glass';
  const flat = useMemo(() => flatToc(toc), [toc]);
  const tocActiveIdx = loc?.chapter ? flat.findIndex(({ item }) => item.label?.trim() === loc.chapter) : -1;
  // "Contents" opens at once even for books with hundreds of chapters: the first frame shows only
  // the rows around the current chapter, the full list follows right after the sheet slid in.
  const [tocFull, setTocFull] = useState(false);
  const tocListRef = useRef<HTMLDivElement | null>(null);
  const tocOpen = panel === 'toc' && tocTab === 'contents';
  useEffect(() => {
    if (!tocOpen) {
      setTocFull(false);
      return;
    }
    const t = window.setTimeout(() => setTocFull(true), 240);
    return () => window.clearTimeout(t);
  }, [tocOpen]);
  const TOC_WINDOW = 40;
  const tocStart = tocFull || flat.length <= TOC_WINDOW ? 0 : Math.max(0, Math.min(tocActiveIdx - 12, flat.length - TOC_WINDOW));
  const tocEnd = tocFull ? flat.length : Math.min(flat.length, tocStart + TOC_WINDOW);
  // Current chapter in view (before paint, so the list never jumps).
  useLayoutEffect(() => {
    if (!tocOpen) return;
    const list = tocListRef.current;
    const row = list?.querySelector<HTMLElement>('[data-toc-on="1"]');
    if (list && row) list.scrollTop = Math.max(0, row.offsetTop - list.clientHeight / 2 + row.offsetHeight / 2);
  }, [tocOpen, tocFull]);

  return (
    <div
```

**Edit 35** — in `src/components/books/BookReader.tsx` replace this block:

```tsx
            style={{ bottom: 'calc(env(safe-area-inset-bottom) + 70px)', transformOrigin: 'bottom right' }}
            initial={{ opacity: 0, scale: 0.6, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.7, y: 8 }}
            transition={{ type: 'spring', stiffness: 520, damping: 34 }}
          >
            {[
```

with:

```tsx
            style={{ bottom: 'calc(env(safe-area-inset-bottom) + 70px)', transformOrigin: 'bottom right' }}
            initial={{ opacity: 0, scale: 0.6, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            // Leaves at once when a sheet opens: two blurred glass layers animating together made
            // "Contents" / "Themes & Settings" appear late on phones.
            exit={{ opacity: 0, transition: { duration: 0.08 } }}
            transition={{ type: 'spring', stiffness: 520, damping: 34 }}
          >
            {[
```

**Edit 36** — in `src/components/books/BookReader.tsx` replace this block:

```tsx
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={closePanel}
            />
            <motion.div
              key={`sheet-${panel}`}
              className={`${glass} pb-glass-strong pb-sheet absolute left-1/2 w-[calc(100%-16px)] max-w-[560px]`}
              style={{ bottom: 'calc(env(safe-area-inset-bottom) + 8px)', x: '-50%' }}
              initial={{ y: 60, opacity: 0, scale: 0.97 }}
              animate={{ y: 0, opacity: 1, scale: 1 }}
              exit={{ y: 50, opacity: 0, scale: 0.98 }}
              transition={{ type: 'spring', stiffness: 420, damping: 36 }}
            >
              <div className="flex items-center justify-between px-4 pt-4 pb-2">
                <p className="text-[17px] font-bold">
```

with:

```tsx
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
              onClick={closePanel}
            />
            {/* Fast sheet: visible on the very first frame, short slide only (no scale / fade on the
                glass — every animated frame of a blurred sheet is re-blurred by the GPU). */}
            <motion.div
              key={`sheet-${panel}`}
              className={`${glass} pb-glass-strong pb-sheet absolute left-1/2 w-[calc(100%-16px)] max-w-[560px]`}
              style={{ bottom: 'calc(env(safe-area-inset-bottom) + 8px)', x: '-50%' }}
              initial={{ y: 28 }}
              animate={{ y: 0 }}
              exit={{ y: 40, opacity: 0, transition: { duration: 0.14, ease: 'easeIn' } }}
              transition={{ type: 'tween', duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            >
              <div className="flex items-center justify-between px-4 pt-4 pb-2">
                <p className="text-[17px] font-bold">
```

**Edit 37** — in `src/components/books/BookReader.tsx` replace this block:

```tsx
                      ))}
                    </div>
                  </div>
                  <div className="pb-scroll flex-1 pb-3" key={notesVersion}>
                    {tocTab === 'contents' &&
                      (flat.length ? (
                        flat.map(({ item, depth }, i) => {
                          const on = Boolean(loc?.chapter && item.label?.trim() === loc.chapter);
                          return (
                            <button
                              key={`${item.href}-${i}`}
                              type="button"
                              className="pb-row pb-press"
                              style={{ paddingLeft: 16 + depth * 16, color: on ? 'var(--pb-accent)' : undefined, fontWeight: on ? 700 : depth ? 400 : 600 }}
                              onClick={() => {
```

with:

```tsx
                      ))}
                    </div>
                  </div>
                  <div className="pb-scroll flex-1 pb-3 relative" key={notesVersion} ref={tocListRef}>
                    {tocTab === 'contents' &&
                      (flat.length ? (
                        flat.slice(tocStart, tocEnd).map(({ item, depth }, j) => {
                          const i = tocStart + j;
                          const on = i === tocActiveIdx;
                          return (
                            <button
                              key={`${item.href}-${i}`}
                              type="button"
                              data-toc-on={on ? '1' : undefined}
                              className="pb-row pb-press"
                              style={{ paddingLeft: 16 + depth * 16, color: on ? 'var(--pb-accent)' : undefined, fontWeight: on ? 700 : depth ? 400 : 600 }}
                              onClick={() => {
```


### File: `src/components/books/books.css`

**Edit 38** — in `src/components/books/books.css` replace this block:

```css
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.pb-row {
  min-height: 48px;
```

with:

```css
  display: flex;
  flex-direction: column;
  overflow: hidden;
  will-change: transform;
  contain: layout paint;
}
/* Long tables of contents / many highlights: rows outside the visible part are not laid out or
   painted until scrolled to, so the sheet opens at once even for books with hundreds of chapters. */
.pb-sheet .pb-scroll > .pb-row {
  content-visibility: auto;
  contain-intrinsic-size: auto 48px;
}
.pb-row {
  min-height: 48px;
```


---

## Checks after applying
- `npm run lint` (tsc --noEmit) passes and `npm run build` succeeds.
- `git diff --stat` shows only the 9 edited files plus the new `server/ownKeyRelay.ts` and `src/lib/ownKeyRelay.ts`. `src/db/schema.ts` is NOT changed and `.data/` is not committed.
- After publishing:
  1. **Translate → Use your own API key**
     - Enter API URL `https://api.apinex.bond/v1/chat/completions` and the key, then press OK.
     - The models list appears, plus the blue "works through your device" note. Pick a model → "Use this model".
     - Start a translation with the app open: it translates.
     - Close the app: the job pauses with "Waiting for your device …". Open P2P again: it continues by itself.
  2. **Normal keys still work directly.** For example, an OpenAI or Gemini key loads models with no blue note.
  3. **No raw HTML in errors.** A blocked or wrong provider shows one short readable line.
  4. **P2P Books**
     - Open a book → ⋯ → Contents: the sheet is there right away, with the current chapter highlighted in the middle.
     - ⋯ → Themes & Settings: it opens right away and still scrolls smoothly.
     - Search Book, Bookmarks and Highlights work as before.
