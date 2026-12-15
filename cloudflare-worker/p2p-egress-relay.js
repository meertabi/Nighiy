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
