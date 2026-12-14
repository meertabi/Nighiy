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
