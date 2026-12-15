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
