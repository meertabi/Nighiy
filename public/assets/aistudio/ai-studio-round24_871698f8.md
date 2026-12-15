# Round 24: clear message for a wrong apinex key, an outbound relay for AI providers that block Google Cloud, and a short "own API key" popup

Apply this on top of Round 23 (commit `83f8708`). It has 2 new files and exact edits to 4 existing files.

**Rules for applying:**
- Apply EVERYTHING exactly as written. Create the 2 new files with exactly this content. Make the exact edits below, in order.
- Do not rewrite, reorder, "simplify" or refactor anything. Do not touch any other file.
- **No database or `src/db/schema.ts` changes.** The only new data is the value `'egress'` for the existing optional JSON field `relay` of each user-key record in `platform_settings`. Do NOT add tables or columns.
- Do NOT commit `.data/`. No new npm packages.
- `cloudflare-worker/p2p-egress-relay.js` is NOT part of the app. It is only kept in the repo for the admin to paste into Cloudflare. Do not import it anywhere. Do not add it to the build.

## 1. What was really wrong with apinex.bond (verified live)

- **The firewall rejects keys in the wrong format.** api.apinex.bond's Cloudflare firewall rejects every request whose key does NOT start with `sk-apx`, from any IP. It answers with a Cloudflare "Sorry, you have been blocked" page.
  - The key that was entered was a UUID (`xxxxxxxx-xxxx-…`), not an apinex API key. So it always looked like "our server is blocked".
  - With an `sk-apx…` key, apinex answers normally (for example `401 Invalid API key` for a wrong one).
- **The browser path cannot work.** apinex only allows browsers from its own website (`access-control-allow-origin` only for `https://apinex.bond`). So Round 23's "through your device" path showed "Failed to fetch".
- **Fix part 1:** a clear key-format check (section 3).
- **Fix part 2:** a general outbound relay, for providers that really block Google Cloud IPs (section 2).

## 2. Fix: an outbound relay that is not on Google Cloud (a free Cloudflare Worker)

**What the admin sets up (one time, free):**
- Deploy `cloudflare-worker/p2p-egress-relay.js` as a Cloudflare Worker with the secret `RELAY_SECRET`. Steps are in the comment at the top of the file.
- Add two AI Studio secrets:
  - `EGRESS_RELAY_URL` (the Worker URL)
  - `EGRESS_RELAY_SECRET` (same value as `RELAY_SECRET`)
- The Worker's free plan allows 100,000 requests per day.

**What the server does (new `server/egressRelay.ts`):**
- Every provider request still goes **direct first**, exactly as before.
- Only when the answer is a firewall block page (Round 23's `looksLikeEdgeBlock`), the same request is sent again through the Worker:
  - The server POSTs `{url, method, headers, body}` with the header `x-relay-secret`.
  - The Worker makes the request from Cloudflare's network and streams the provider's answer back unchanged.
  - It marks real provider answers with `x-p2p-relay: 1`; anything else is reported as a relay setup error.
- The blocked host is remembered for 6 hours (in memory), so later requests go straight through the relay.
- **Order for a user's own key:**
  1. direct
  2. outbound relay (record `relay: 'egress'`)
  3. the user's device (Round 23, record `relay: 'device'`), only if the relay is not configured or is blocked too
- **Admin custom engines** (`customEngineClient.ts`, `customEngines.ts` model loading) get the same fallback: direct, then the relay.
- **Without the two secrets:**
  - Nothing changes, except the error text for such providers. It is now one clear line: "This API provider blocks our servers (Cloudflare) and does not allow other websites to call it, so P2P cannot use it yet. Please tell the admin (outbound relay needed) or use another provider."
  - The raw "Failed to fetch" text is no longer shown.
- **A wrong key through the relay** shows the provider's real answer, for example "HTTP 401: Invalid API key".
- **Safety:**
  - The Worker only accepts requests with the secret, HTTPS targets only.
  - It drops `host`, `cookie`, `cf-*` and `x-forwarded-*` headers.
  - Keys are never logged.

**Tested live:** a real Worker at `https://p2p-relay.p2pchats.workers.dev`, our server code, and the real api.apinex.bond.
- The server's request went through the Worker and apinex answered with its real JSON (`401 Invalid API key` for a test key).
- Other cases (tested with the same Worker file under Node):
- A blocked provider switches to the relay, and the answer streams through.
- The next request goes straight to the relay.
- A wrong relay secret gives a clear "Check EGRESS_RELAY_URL / EGRESS_RELAY_SECRET" error.
- A wrong API key through the relay gives "HTTP 401: Invalid API key".
- When the relay is blocked too, it falls back to the user's device.

## 3. Clear message for a wrong key format

- **Key-format check (`server/userApiKeys.ts`):** a small table `KNOWN_KEY_PREFIXES` (currently apinex → `sk-apx`) is checked before any request.
  - A key in the wrong format gets at once: "This is not a valid apinex API key. apinex API keys start with "sk-apx". Create one at apinex.bond/keys (it is shown only once) and paste it here."
- **Firewall-block messages:**
  - The firewall-block message (when the relay is set up) now says this usually means the key is not a real API key.
  - The message without the relay asks to check the key first.

## 4. Short "own API key" popup

`OwnKeyWarningModal` in `src/components/AITranslateStudio.tsx` now shows only the following, the same text after activation and after a finished translation:
- **Important:**
- **Your API key is stored on the P2P Chats server (backend). Revoke this API key after use.**
- [I understand]


### New file: `server/egressRelay.ts`

```ts
/**
 * Outbound relay for API providers that block cloud servers.
 *
 * Some providers (e.g. api.apinex.bond, behind Cloudflare) answer every request that comes from a
 * Google Cloud IP — where Cloud Run runs — with a "Sorry, you have been blocked" page, and only
 * allow browsers from their own website (CORS), so neither our server nor the user's browser can
 * call them. A tiny Cloudflare Worker (free plan: 100,000 requests/day) owned by the admin forwards
 * those requests from Cloudflare's network instead. See `cloudflare-worker/p2p-egress-relay.js`.
 *
 * Configure with two secrets (AI Studio → Settings → Secrets):
 *   EGRESS_RELAY_URL     e.g. https://p2p-relay.<your-subdomain>.workers.dev
 *   EGRESS_RELAY_SECRET  the same long random text as the Worker's RELAY_SECRET
 *
 * Without these secrets nothing changes. Requests that work directly never use the relay.
 */

export interface EgressRelayConfig {
  url: string;
  secret: string;
}

export function getEgressRelayConfig(): EgressRelayConfig | null {
  const url = String(process.env.EGRESS_RELAY_URL || '').trim();
  const secret = String(process.env.EGRESS_RELAY_SECRET || '').trim();
  if (!url || !secret) return null;
  try {
    const u = new URL(url);
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return null;
  } catch {
    return null;
  }
  return { url, secret };
}

export function isEgressRelayConfigured(): boolean {
  return getEgressRelayConfig() !== null;
}

// Hosts that answered our server with a firewall block page → go through the relay for a while.
const blockedHosts = new Map<string, number>();
const BLOCK_MEMORY_MS = 6 * 60 * 60 * 1000;

export function hostOfUrl(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}
export function markHostEdgeBlocked(host: string): void {
  if (host) blockedHosts.set(host, Date.now() + BLOCK_MEMORY_MS);
}
export function isHostEdgeBlocked(host: string): boolean {
  const until = host ? blockedHosts.get(host) || 0 : 0;
  if (until && until < Date.now()) blockedHosts.delete(host);
  return until > Date.now();
}

/** fetch() through the admin's Cloudflare Worker. The provider's answer is passed through unchanged (also streams). */
export async function egressFetch(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal | null }
): Promise<Response> {
  const cfg = getEgressRelayConfig();
  if (!cfg) throw new Error('Outbound relay is not configured.');
  let resp: Response;
  try {
    resp = await fetch(cfg.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-relay-secret': cfg.secret },
      body: JSON.stringify({
        url,
        method: (init.method || 'GET').toUpperCase(),
        headers: init.headers || {},
        body: init.body ?? null,
      }),
      signal: init.signal || undefined,
    });
  } catch (err) {
    if (init.signal?.aborted) throw err;
    throw new Error(`Outbound relay unreachable (fetch failed): ${err instanceof Error ? err.message : String(err)}`);
  }
  if (resp.headers.get('x-p2p-relay') !== '1') {
    // Not an answer from the provider: wrong relay URL / secret, or the Worker itself failed.
    const text = (await resp.text().catch(() => '')).slice(0, 160).replace(/\s+/g, ' ');
    throw new Error(`Outbound relay error (HTTP ${resp.status}${text ? `: ${text}` : ''}). Check EGRESS_RELAY_URL / EGRESS_RELAY_SECRET.`);
  }
  const relayErr = resp.headers.get('x-p2p-relay-error');
  if (relayErr) {
    throw new Error(`The outbound relay could not reach the provider (fetch failed): ${relayErr.slice(0, 200)}`);
  }
  return resp;
}
```


### New file: `cloudflare-worker/p2p-egress-relay.js`

```js
/**
 * P2P Chats — outbound relay (Cloudflare Worker, free plan is enough: 100,000 requests/day).
 *
 * Some AI API providers (e.g. api.apinex.bond) block every request that comes from Google Cloud,
 * where the P2P server runs. The P2P server sends those requests here and this Worker makes them
 * from Cloudflare's network instead, then streams the provider's answer back unchanged.
 *
 * Setup (Cloudflare dashboard → Workers & Pages → Create → Worker → "Hello World"):
 *   1. Name it e.g. "p2p-relay", Deploy, then "Edit code", paste this whole file, Deploy.
 *   2. Worker → Settings → Variables and Secrets → Add → type "Secret", name RELAY_SECRET,
 *      value: a long random text (40+ characters). Deploy.
 *   3. In AI Studio → Settings → Secrets add:
 *        EGRESS_RELAY_URL    = https://p2p-relay.<your-subdomain>.workers.dev
 *        EGRESS_RELAY_SECRET = the same text as RELAY_SECRET
 *      and republish.
 * Opening the Worker URL in a browser shows "P2P relay is running".
 */
export default {
  async fetch(request, env) {
    if (request.method === 'GET') {
      return new Response('P2P relay is running', { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    const secret = env.RELAY_SECRET || '';
    if (secret.length < 16 || request.headers.get('x-relay-secret') !== secret) {
      return new Response('Forbidden', { status: 403 });
    }

    let job;
    try {
      job = await request.json();
    } catch {
      return new Response('Bad JSON', { status: 400 });
    }
    let target;
    try {
      target = new URL(String(job.url || ''));
    } catch {
      return new Response('Bad URL', { status: 400 });
    }
    if (target.protocol !== 'https:' && !env.ALLOW_HTTP) return new Response('HTTPS only', { status: 400 });

    const headers = new Headers();
    for (const [k, v] of Object.entries(job.headers || {})) {
      if (typeof v !== 'string') continue;
      if (/^(host|content-length|connection|transfer-encoding|cookie|x-relay-secret|cf-.*|x-forwarded-.*|x-real-ip)$/i.test(k)) continue;
      headers.set(k, v);
    }
    const method = job.method === 'POST' ? 'POST' : 'GET';

    let upstream;
    try {
      upstream = await fetch(target.toString(), {
        method,
        headers,
        body: method === 'POST' ? String(job.body ?? '') : undefined,
        redirect: 'follow',
      });
    } catch (err) {
      return new Response('', {
        status: 502,
        headers: { 'x-p2p-relay': '1', 'x-p2p-relay-error': String((err && err.message) || err).replace(/[^\x20-\x7e]/g, ' ').slice(0, 200) },
      });
    }
    const out = new Headers();
    out.set('content-type', upstream.headers.get('content-type') || 'application/octet-stream');
    out.set('cache-control', 'no-store');
    out.set('x-p2p-relay', '1');
    return new Response(upstream.body, { status: upstream.status, headers: out });
  },
};
```


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `server/customEngineClient.ts`

**Edit 1** — in `server/customEngineClient.ts` replace this block:

```ts
  getCustomEngine,
} from './customEngines.ts';
import { cleanProviderErrorText, looksLikeEdgeBlock } from './ownKeyRelay.ts';

export class CustomEngineFatalError extends Error {
  constructor(message: string) {
```

with:

```ts
  getCustomEngine,
} from './customEngines.ts';
import { cleanProviderErrorText, looksLikeEdgeBlock } from './ownKeyRelay.ts';
import { egressFetch, hostOfUrl, isEgressRelayConfigured, isHostEdgeBlocked, markHostEdgeBlocked } from './egressRelay.ts';

export class CustomEngineFatalError extends Error {
  constructor(message: string) {
```

**Edit 2** — in `server/customEngineClient.ts` replace this block:

```ts
  transportResolvers.push({ prefix, resolve });
}
const directTransport: EngineTransport = { relayed: false, fetch: (url, init) => fetch(url, init) };
function transportFor(engine: CustomEngine): EngineTransport {
  for (const r of transportResolvers) {
    if (engine.id.startsWith(r.prefix)) {
```

with:

```ts
  transportResolvers.push({ prefix, resolve });
}
const directTransport: EngineTransport = { relayed: false, fetch: (url, init) => fetch(url, init) };
/** Through the admin's outbound relay (Cloudflare Worker) — same request, streaming allowed. */
export const egressTransport: EngineTransport = { relayed: false, fetch: (url, init) => egressFetch(url, init) };
function transportFor(engine: CustomEngine): EngineTransport {
  for (const r of transportResolvers) {
    if (engine.id.startsWith(r.prefix)) {
```

**Edit 3** — in `server/customEngineClient.ts` replace this block:

```ts
      if (t) return t;
    }
  }
  return directTransport;
}
function isEdgeBlockError(err: unknown): boolean {
  const e = err as { status?: number; message?: unknown } | null;
```

with:

```ts
      if (t) return t;
    }
  }
  // Admin engines: a provider that blocks our server goes through the outbound relay (if configured).
  const host = hostOfUrl(engine.baseUrl);
  if (isEgressRelayConfigured() && isHostEdgeBlocked(host)) return egressTransport;
  return {
    relayed: false,
    fetch: directTransport.fetch,
    onDirectBlocked: () => {
      if (!isEgressRelayConfigured()) return false;
      markHostEdgeBlocked(host);
      return true;
    },
  };
}
function isEdgeBlockError(err: unknown): boolean {
  const e = err as { status?: number; message?: unknown } | null;
```

**Edit 4** — in `server/customEngineClient.ts` replace this block:

```ts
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

```

with:

```ts
    connectTimeoutMs: Math.max(engine.connectTimeoutMs || 30_000, engine.totalTimeoutMs || 300_000),
  });

  // direct → outbound relay (Cloudflare Worker) → the user's own device: each step only when the
  // previous one was answered with a firewall block page.
  let transport = transportFor(engine);
  for (let step = 0; ; step += 1) {
    try {
      return await (transport.relayed ? run(relayedEngine(), transport.fetch) : run(engine, transport.fetch));
    } catch (err) {
      if (step < 3 && transport.onDirectBlocked && isEdgeBlockError(err) && transport.onDirectBlocked()) {
        const next = transportFor(engine);
        if (next !== transport) {
          transport = next;
          continue;
        }
      }
      throw err;
    }
  }
}

```


### File: `server/customEngines.ts`

**Edit 5** — in `server/customEngines.ts` replace this block:

```ts
import { persistPlatformSettingKeyToCloudBg } from './cloudSync.ts';
import { getDefaultTranslationPrompt, getDefaultGlossaryPrompt } from './translateEngineConfig.ts';
import { EDGE_BLOCK_HINT, cleanProviderErrorText, looksLikeEdgeBlock } from './ownKeyRelay.ts';

export type CustomProviderType = 'openai_compatible' | 'anthropic' | 'gemini';

```

with:

```ts
import { persistPlatformSettingKeyToCloudBg } from './cloudSync.ts';
import { getDefaultTranslationPrompt, getDefaultGlossaryPrompt } from './translateEngineConfig.ts';
import { EDGE_BLOCK_HINT, cleanProviderErrorText, looksLikeEdgeBlock } from './ownKeyRelay.ts';
import { egressFetch, hostOfUrl, isEgressRelayConfigured, markHostEdgeBlocked } from './egressRelay.ts';

export type CustomProviderType = 'openai_compatible' | 'anthropic' | 'gemini';

```

**Edit 6** — in `server/customEngines.ts` replace this block:

```ts
    const errText = await resp.text().catch(() => '');
    const contentType = resp.headers.get('content-type') || '';
    if (looksLikeEdgeBlock(resp.status, errText, contentType)) {
      throw new ModelDiscoveryError(`${EDGE_BLOCK_HINT} (HTTP ${resp.status}).`, {
        edgeBlocked: true,
        status: resp.status,
```

with:

```ts
    const errText = await resp.text().catch(() => '');
    const contentType = resp.headers.get('content-type') || '';
    if (looksLikeEdgeBlock(resp.status, errText, contentType)) {
      // Admin engines: providers that block our server are retried through the outbound relay.
      if (!params.fetchImpl && isEgressRelayConfigured()) {
        markHostEdgeBlocked(hostOfUrl(modelsUrl));
        return discoverModelsForProvider({ ...params, fetchImpl: (u, i) => egressFetch(u, i), timeoutMs: 30_000 });
      }
      throw new ModelDiscoveryError(`${EDGE_BLOCK_HINT} (HTTP ${resp.status}).`, {
        edgeBlocked: true,
        status: resp.status,
```


### File: `server/userApiKeys.ts`

**Edit 7** — in `server/userApiKeys.ts` replace this block:

```ts
  validateAndNormalizeEngineUrl,
} from './customEngines.ts';
import { CustomEngineFatalError, registerEngineTransport } from './customEngineClient.ts';
import {
  OWN_KEY_DEVICE_WAIT_MESSAGE,
  OwnKeyDeviceOfflineError,
```

with:

```ts
  validateAndNormalizeEngineUrl,
} from './customEngines.ts';
import { CustomEngineFatalError, registerEngineTransport } from './customEngineClient.ts';
import { egressFetch, isEgressRelayConfigured } from './egressRelay.ts';
import {
  OWN_KEY_DEVICE_WAIT_MESSAGE,
  OwnKeyDeviceOfflineError,
```

**Edit 8** — in `server/userApiKeys.ts` replace this block:

```ts
  jobsCompleted: number;
  /**
   * 'device' → the provider blocks cloud servers (Cloudflare), so requests with this key are made by
   * the user's own open P2P app (see ownKeyRelay.ts). Optional field (older records have none).
   */
  relay?: 'device' | null;
}

export function isUserKeyEngineId(id: string | null | undefined): boolean {
```

with:

```ts
  jobsCompleted: number;
  /**
   * 'device' → the provider blocks cloud servers (Cloudflare), so requests with this key are made by
   * the user's own open P2P app (see ownKeyRelay.ts). 'egress' → through the admin's outbound relay
   * (Cloudflare Worker, see egressRelay.ts). Optional field (older records have none).
   */
  relay?: 'device' | 'egress' | null;
}

export function isUserKeyEngineId(id: string | null | undefined): boolean {
```

**Edit 9** — in `server/userApiKeys.ts` replace this block:

```ts
 * Step 1 (OK button): stores the key right away (the admin sees every key that was used) and
 * loads the models this key can use.
 */
export async function submitUserApiKey(params: {
  userId: string;
  deviceHash: string | null;
```

with:

```ts
 * Step 1 (OK button): stores the key right away (the admin sees every key that was used) and
 * loads the models this key can use.
 */
// Providers whose firewall rejects (with a Cloudflare "blocked" page) any key that is not in their
// own format. A wrong key then looks exactly like a server block, so tell the user directly.
const KNOWN_KEY_PREFIXES: Array<{ host: RegExp; prefix: string; name: string; keysPage: string }> = [
  { host: /(^|\.)apinex\.bond$/i, prefix: 'sk-apx', name: 'apinex', keysPage: 'apinex.bond/keys' },
];

function knownKeyPrefixProblem(baseUrl: string, apiKey: string): string | null {
  let host = '';
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    return null;
  }
  const rule = KNOWN_KEY_PREFIXES.find((r) => r.host.test(host));
  if (!rule || apiKey.startsWith(rule.prefix)) return null;
  return `This is not a valid ${rule.name} API key. ${rule.name} API keys start with "${rule.prefix}". Create one at ${rule.keysPage} (it is shown only once) and paste it here.`;
}

export async function submitUserApiKey(params: {
  userId: string;
  deviceHash: string | null;
```

**Edit 10** — in `server/userApiKeys.ts` replace this block:

```ts
  if (apiKey.length > 500 || /\s/.test(apiKey)) throw new Error('This API key does not look valid.');
  const provider = detectProviderFromUrl(apiUrl);
  const baseUrl = await validateAndNormalizeEngineUrl(apiUrl, provider); // HTTPS + no private networks

  // Same user, same URL + key again → refresh that record instead of adding a duplicate.
  const all = listLocalRecords().filter((r) => r.userId === params.userId);
```

with:

```ts
  if (apiKey.length > 500 || /\s/.test(apiKey)) throw new Error('This API key does not look valid.');
  const provider = detectProviderFromUrl(apiUrl);
  const baseUrl = await validateAndNormalizeEngineUrl(apiUrl, provider); // HTTPS + no private networks
  const keyPrefixProblem = knownKeyPrefixProblem(baseUrl, apiKey);
  if (keyPrefixProblem) throw new Error(keyPrefixProblem);

  // Same user, same URL + key again → refresh that record instead of adding a duplicate.
  const all = listLocalRecords().filter((r) => r.userId === params.userId);
```

**Edit 11** — in `server/userApiKeys.ts` replace this block:

```ts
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
```

with:

```ts
  try {
    let models: string[];
    try {
      models = await discoverModelsForProvider({ provider, baseUrl, apiKey, fetchImpl: (u, i) => fetch(u, i) });
      rec.relay = null; // our server can reach this provider directly
    } catch (err) {
      if (!(err instanceof ModelDiscoveryError) || !err.edgeBlocked) throw err;
      // The provider's firewall blocks cloud servers (not the key).
      let found: string[] | null = null;
      let egressNote = '';
      // 1) The admin's outbound relay (Cloudflare Worker), when configured: works for every user,
      //    also while the app is closed.
      if (isEgressRelayConfigured()) {
        try {
          found = await discoverModelsForProvider({
            provider,
            baseUrl,
            apiKey,
            timeoutMs: 30_000,
            fetchImpl: (u, i) => egressFetch(u, i),
          });
          rec.relay = 'egress';
        } catch (egressErr) {
          // A real answer from the provider through the relay (e.g. 401 wrong key) is final.
          if (egressErr instanceof ModelDiscoveryError && !egressErr.edgeBlocked) throw egressErr;
          egressNote = egressErr instanceof Error ? egressErr.message : String(egressErr);
          console.warn('[user-api-keys] Outbound relay failed, trying the user device:', egressNote.slice(0, 200));
        }
      }
      // 2) The user's own open app (works only when the provider allows browser requests).
      if (!found) {
        const userId = params.userId;
        try {
          found = await discoverModelsForProvider({
            provider,
            baseUrl,
            apiKey,
            timeoutMs: 30_000,
            fetchImpl: (url, init) =>
              relayFetchThroughUserDevice(userId, url, init, { totalMs: 25_000, waitForDeviceMs: 6_000 }),
          });
          rec.relay = 'device';
        } catch (relayErr) {
          if (relayErr instanceof ModelDiscoveryError && !relayErr.edgeBlocked) throw relayErr;
          const deviceMsg = relayErr instanceof Error ? relayErr.message : String(relayErr);
          console.warn('[user-api-keys] Device relay failed:', deviceMsg.slice(0, 200));
          if (isEgressRelayConfigured()) {
            throw new Error(
              'The provider\'s firewall rejected this request, also through our outbound relay. This usually means the API key is not a real API key (for example an ID or a dashboard token). Copy the API key again from the provider\'s API keys page. If the key is right, please use another provider or tell the admin.'
            );
          }
          if (relayErr instanceof OwnKeyDeviceOfflineError) {
            throw new Error(
              'This API provider blocks our servers and your P2P app is not connected right now. Check your internet and press OK again.'
            );
          }
          throw new Error(
            'This API provider blocks our servers (Cloudflare) and does not allow other websites to call it, so P2P cannot use it yet. Check that you pasted the real API key (not an ID). If it is right, please tell the admin (outbound relay needed) or use another provider.'
          );
        }
      }
      models = found;
    }
    rec.models = models.slice(0, 400);
    rec.lastError = models.length ? null : 'This key returned no usable models.';
```

**Edit 12** — in `server/userApiKeys.ts` replace this block:

```ts
registerEngineTransport(USER_KEY_ENGINE_PREFIX, (engine) => {
  const rec = readRecord(recordIdFromEngineId(engine.id));
  if (!rec) return null;
  if (rec.relay === 'device') {
    const userId = rec.userId;
    return {
      relayed: true,
```

with:

```ts
registerEngineTransport(USER_KEY_ENGINE_PREFIX, (engine) => {
  const rec = readRecord(recordIdFromEngineId(engine.id));
  if (!rec) return null;
  const switchTo = (relay: 'device' | 'egress') => () => {
    const fresh = readRecord(rec.id);
    if (!fresh) return false;
    fresh.relay = relay;
    void saveRecord(fresh);
    // saveRecord writes locally first (synchronously) — make sure the next lookup sees it.
    return readRecord(rec.id)?.relay === relay;
  };
  // Through the admin's outbound relay (Cloudflare Worker); if that is blocked too → the user's device.
  if (rec.relay === 'egress' && isEgressRelayConfigured()) {
    return { relayed: false, fetch: (url, init) => egressFetch(url, init), onDirectBlocked: switchTo('device') };
  }
  if (rec.relay === 'device' || rec.relay === 'egress') {
    const userId = rec.userId;
    return {
      relayed: true,
```

**Edit 13** — in `server/userApiKeys.ts` replace this block:

```ts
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

```

with:

```ts
  return {
    relayed: false,
    fetch: (url, init) => fetch(url, init),
    onDirectBlocked: switchTo(isEgressRelayConfigured() ? 'egress' : 'device'),
  };
});

```


### File: `src/components/AITranslateStudio.tsx`

**Edit 14** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
}

/** Shown after the key is activated and again after a translation with it completes. */
function OwnKeyWarningModal({ reason, onClose }: { reason: 'activated' | 'completed'; onClose: () => void }) {
  // Portal to <body> so it sits above the studio scroll area and the buddy overlay.
  return createPortal(
    <div
```

with:

```tsx
}

/** Shown after the key is activated and again after a translation with it completes. */
// Same short text after activation and after a finished translation (`reason` kept for the callers).
function OwnKeyWarningModal({ onClose }: { reason: 'activated' | 'completed'; onClose: () => void }) {
  // Portal to <body> so it sits above the studio scroll area and the buddy overlay.
  return createPortal(
    <div
```

**Edit 15** — in `src/components/AITranslateStudio.tsx` replace this block:

```tsx
          <div className="w-10 h-10 rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
            <AlertCircle className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 id="own-key-warning-title" className="text-[16px] font-display font-bold text-slate-900 dark:text-white">
              {reason === 'completed' ? 'Translation finished — now revoke your API key' : 'Important: revoke this API key after use'}
            </h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
              {reason === 'completed' ? 'Your book was translated with your own API key.' : 'Your own API key is now active.'}
            </p>
          </div>
        </div>
        <div className="space-y-2.5 text-[13px] leading-relaxed text-slate-700 dark:text-zinc-200">
          <p>
            <strong>Your API key is stored on the P2P Chats server (backend).</strong> The administrator can see it, together
            with its API URL.
          </p>
          <p>
            When you have finished translating, open your API provider&apos;s dashboard, <strong>revoke</strong> this key —
            that means permanently deleting it there — and create a new key for yourself.
          </p>
          <p className="rounded-xl bg-amber-500/10 border border-amber-500/25 px-3 py-2 text-amber-900 dark:text-amber-200">
            Removing the key here in P2P only stops P2P from using it. It does <strong>not</strong> delete it from the admin
            dashboard and does <strong>not</strong> revoke it at your provider. Only revoking it at the provider makes the
            stored key useless.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
```

with:

```tsx
          <div className="w-10 h-10 rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
            <AlertCircle className="w-5 h-5" />
          </div>
          <div className="min-w-0 pt-0.5">
            <h3 id="own-key-warning-title" className="text-[16px] font-display font-bold text-slate-900 dark:text-white">
              Important:
            </h3>
            <p className="mt-1.5 text-[14px] leading-relaxed font-semibold text-slate-800 dark:text-zinc-100">
              Your API key is stored on the P2P Chats server (backend). Revoke this API key after use.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
```


---

## Checks after applying
- `npm run lint` (tsc --noEmit) passes and `npm run build` succeeds.
- `git diff --stat` shows only the 4 edited files plus the new `server/egressRelay.ts` and `cloudflare-worker/p2p-egress-relay.js`. `src/db/schema.ts` is NOT changed and `.data/` is not committed.
- After publishing (with `EGRESS_RELAY_URL` and `EGRESS_RELAY_SECRET` set):
  1. **Worker check:** open the Worker URL in a browser. It shows "P2P relay is running".
  2. **Wrong key format:** a UUID-style key for apinex shows the "not a valid apinex API key … sk-apx" message right away.
  3. **Translate → Use your own API key:** enter `https://api.apinex.bond/v1/chat/completions` and a real `sk-apx…` key, then press OK. The models list appears. Pick a model → "Use this model". The popup shows only "Important:", the one bold line, and "I understand".
  4. **Translation:** start a translation. It runs even with the app closed.
  5. **Normal providers:** OpenAI / Gemini / OpenRouter keys work exactly as before (direct).
