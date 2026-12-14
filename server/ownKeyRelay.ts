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
