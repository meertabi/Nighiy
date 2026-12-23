import 'dotenv/config';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createApiRouter } from './server/routes.ts';
import { ensureCloudSqlHydrated } from './server/cloudSync.ts';
import { ensureCompanionProfile } from './server/companion.ts';
import { stopMeteredTurnUsagePoller } from './server/metered.ts';
import { resumeInterruptedTranslateJobsOnBoot } from './server/translate.ts';
import { attachWebSocketServer } from './server/ws.ts';
import { attachMikoVoiceServer } from './server/mikoVoice.ts';

import { applyAdminSecretOverrides } from './server/adminSecrets.ts';
import { serveBuddyModel, serveMateClips } from './server/buddyModelMirror.ts';
import { serveAppleEmojiFont } from './server/appleEmojiFont.ts';
import { serveAdminBuddyModel, serveBuddyVoice, serveSharedBuddyClips } from './server/buddyModels.ts';
import { getPublicBookById } from './server/bookShop.ts';
import { handlePublicDownloadLink } from './server/largeFiles.ts';
import {
  createLimiter,
  extractClientIp,
  getSessionUserIdFast,
  getTrustProxyHops,
  isBanned,
  isUnderAttack,
  recordSecurityBlock,
  sendRateLimit429,
  strike,
} from './server/security.ts';

async function startServer() {
  // Apply any persisted admin secret overrides from local SQLite
  applyAdminSecretOverrides();

  void ensureCloudSqlHydrated()
    .catch((err) => {
      console.warn('[startup] Cloud SQL hydration warning:', err instanceof Error ? err.message : err);
    })
    .then(() => {
      // Re-apply admin secret overrides so hydrated Cloud SQL values win
      applyAdminSecretOverrides();
      return ensureCompanionProfile().catch((err) => {
        console.warn('[startup] Companion profile warning:', err instanceof Error ? err.message : err);
      });
    })
    .then(() =>
      resumeInterruptedTranslateJobsOnBoot().catch((err) => {
        console.warn('[startup] Translate resume warning:', err instanceof Error ? err.message : err);
      })
    );

  const app = express();
  const port = Number(process.env.PORT) || 3000;
  const distDir = path.resolve(process.cwd(), 'dist');
  const hasBuiltDist = fs.existsSync(path.resolve(distDir, 'index.html'));
  const isProd =
    process.env.NODE_ENV === 'production' ||
    (process.env.npm_lifecycle_event === 'start' && hasBuiltDist);

  app.set('trust proxy', getTrustProxyHops());

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // Privacy: never serve AI Studio chat attachments (round notes / prompts / screenshots that
  // AI Studio saves under public/assets/aistudio/) or any Markdown file from the website.
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const reqPath = req.path.toLowerCase();
    const isPrivateFile =
      reqPath === '/assets/aistudio' ||
      reqPath.startsWith('/assets/aistudio/') ||
      (!reqPath.startsWith('/api/') && /\.md(\.br|\.gz)?$/.test(reqPath));
    if (isPrivateFile) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }
    next();
  });

  // 2a. Temporary ban gate (checked before JSON parsing or API router)
  app.use((req, res, next) => {
    const ip = extractClientIp(req);
    const bannedSec = isBanned(ip);
    if (bannedSec > 0) {
      sendRateLimit429(res, bannedSec);
      return;
    }
    next();
  });

  // 2b. Cheap request sanity checks before body parsing
  const MAX_NON_UPLOAD_BODY_BYTES = 2 * 1024 * 1024;
  const isLargeUploadRoute = (urlPath: string): boolean => {
    const cleanPath = urlPath.length > 1 ? urlPath.replace(/\/+$/, '') : urlPath;
    return (
      cleanPath.startsWith('/api/attachments/upload/') ||
      cleanPath === '/api/attachments/upload' ||
      cleanPath.startsWith('/api/khuljasimsim/releases/') ||
      // R48: P2P Books Store uploads (book files in 6 MB parts, covers up to 3 MB)
      cleanPath.startsWith('/api/khuljasimsim/bookstore/upload/') ||
      /^\/api\/khuljasimsim\/bookstore\/books\/[A-Za-z0-9_]{1,40}\/cover$/.test(cleanPath) ||
      cleanPath === '/api/khuljasimsim/exclusives' ||
      cleanPath.startsWith('/api/khuljasimsim/exclusives/') ||
      cleanPath === '/api/khuljasimsim/buddy-models' ||
      cleanPath.startsWith('/api/khuljasimsim/buddy-models/') ||
      cleanPath === '/api/translate/upload' ||
      cleanPath === '/api/translate/upload-parsed' ||
      /^\/api\/translate\/jobs\/[A-Za-z0-9_-]{1,64}\/original\/(?:part|whole)$/.test(cleanPath) ||
      cleanPath === '/api/profile/avatar'
    );
  };

  app.use((req, res, next) => {
    const ip = extractClientIp(req);
    if (req.originalUrl.length > 4096) {
      strike(ip, 2);
      recordSecurityBlock('malformed', ip);
      res.status(400).json({ error: 'Invalid request.' });
      return;
    }
    if (req.rawHeaders.length > 200 || Object.keys(req.headers).length > 100) {
      strike(ip, 2);
      recordSecurityBlock('malformed', ip);
      res.status(400).json({ error: 'Invalid request.' });
      return;
    }
    if (req.headers['content-length'] !== undefined && !isLargeUploadRoute(req.path)) {
      const contentLen = Number(req.headers['content-length']);
      if (!Number.isFinite(contentLen) || contentLen < 0 || contentLen > MAX_NON_UPLOAD_BODY_BYTES) {
        strike(ip, 2);
        recordSecurityBlock('malformed', ip);
        res.status(400).json({ error: 'Request payload is too large.' });
        return;
      }
    }
    next();
  });

  // 2c. Global API rate limiter (userId-keyed for logged-in CGNAT safety, IP-keyed for anonymous)
  const globalUserApiLimiter = createLimiter({
    name: 'global_api_user',
    capacity: 240,
    refillPerSec: 6,
  });
  const globalAnonApiLimiter = createLimiter({
    name: 'global_api_anon',
    capacity: 120,
    refillPerSec: 3,
  });
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' && req.path === '/health') {
      next();
      return;
    }
    if (req.method === 'PUT' && /^\/attachments\/upload\/[^/]+\/chunk$/.test(req.path)) {
      next();
      return;
    }
    if (/^\/khuljasimsim\/releases\/[^/]+\/chunk(\/|$)/.test(req.path)) {
      next();
      return;
    }

    const ip = extractClientIp(req);
    const userId = getSessionUserIdFast(req);
    if (userId) {
      const hit = globalUserApiLimiter.take(`u:${userId}`, 1);
      if (!hit.ok) {
        recordSecurityBlock('429', ip);
        sendRateLimit429(res, hit.retryAfterSec);
        return;
      }
    } else {
      const cost = isUnderAttack() ? 2 : 1;
      const hit = globalAnonApiLimiter.take(`ip:${ip}`, cost);
      if (!hit.ok) {
        strike(ip, 1);
        recordSecurityBlock('429', ip);
        sendRateLimit429(res, hit.retryAfterSec);
        return;
      }
    }
    next();
  });

  // P2P Books "Share" from other apps (installed web app): the service worker answers this POST
  // and keeps the files on the device. Only when no service worker is active does it reach the
  // server: drop the upload (books never go to the server) and tell the library.
  app.post('/books/share-target', (req, res) => {
    req.resume();
    const launch = req.query.from === 'chats' ? 'p2p' : 'books-app';
    res.redirect(303, `/books?source=${launch}&shared=pwa-failed`);
  });

  // Public share preview page for Store books (OG tags for WhatsApp/Telegram/etc., then redirect to /books/:id)
  const shareBookLimiter = createLimiter({
    name: 'share_book',
    capacity: 60,
    refillPerSec: 1,
  });
  const escapeHtml = (value: string): string =>
    value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  app.get('/share/book/:id', async (req, res) => {
    const ip = extractClientIp(req);
    const hit = shareBookLimiter.take(`ip:${ip}`, 1);
    if (!hit.ok) {
      sendRateLimit429(res, hit.retryAfterSec);
      return;
    }
    const rawId = String(req.params.id || '').trim();
    const book = await getPublicBookById(rawId).catch(() => null);
    res.setHeader('Cache-Control', 'public, max-age=120');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!book) {
      res
        .status(404)
        .type('html')
        .send(
          '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Book not found</title></head>' +
            '<body style="font-family:system-ui,sans-serif;text-align:center;padding:48px 16px;"><h1>Book not found</h1><p><a href="/books">Back to P2P Books Store</a></p></body></html>'
        );
      return;
    }
    const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim().toLowerCase();
    const proto = rawProto === 'http' || rawProto === 'https' ? rawProto : 'https';
    const origin = rawHost && /^[A-Za-z0-9.:-]+$/.test(rawHost) ? `${proto}://${rawHost}` : '';
    const bookPath = `/books/${encodeURIComponent(book.id)}`;
    const canonicalUrl = origin ? `${origin}${bookPath}` : bookPath;
    const descParts = [
      book.author || '',
      book.format ? book.format.toUpperCase() : '',
      book.pages > 0 ? `${book.pages} pages` : '',
    ].filter(Boolean);
    const description = descParts.join(' · ') || 'Read on P2P Books';
    const imagePath = book.coverUrl || `/api/bookstore/cover/${encodeURIComponent(book.id)}`;
    const imageUrl = origin ? `${origin}${imagePath}` : imagePath;

    const eTitle = escapeHtml(book.title);
    const eDesc = escapeHtml(description);
    const eUrl = escapeHtml(canonicalUrl);
    const eImg = escapeHtml(imageUrl);
    const ePath = escapeHtml(bookPath);
    const jsPath = JSON.stringify(bookPath).replace(/</g, '\\u003c');

    res
      .status(200)
      .type('html')
      .send(
        `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
          `<meta name="viewport" content="width=device-width,initial-scale=1">` +
          `<title>${eTitle}</title>` +
          `<meta name="description" content="${eDesc}">` +
          `<meta property="og:title" content="${eTitle}">` +
          `<meta property="og:description" content="${eDesc}">` +
          `<meta property="og:image" content="${eImg}">` +
          `<meta property="og:url" content="${eUrl}">` +
          `<meta property="og:type" content="book">` +
          `<meta name="twitter:card" content="summary_large_image">` +
          `<meta name="twitter:title" content="${eTitle}">` +
          `<meta name="twitter:description" content="${eDesc}">` +
          `<meta name="twitter:image" content="${eImg}">` +
          `<meta http-equiv="refresh" content="0;url=${ePath}">` +
          `<script>window.location.replace(${jsPath});</script>` +
          `</head><body style="font-family:system-ui,sans-serif;text-align:center;padding:48px 16px;">` +
          `<h1>${eTitle}</h1><p>${eDesc}</p><p><a href="${ePath}">Open in P2P Books</a></p></body></html>`
      );
  });

  // R54 Task 1: Public rate-limited expiring download link for encrypted large files (ciphertext only).
  const downloadLinkLimiter = createLimiter({
    name: 'large_download_link',
    capacity: 60,
    refillPerSec: 1,
  });
  app.get('/d/:token', async (req, res) => {
    const ip = extractClientIp(req);
    const hit = downloadLinkLimiter.take(`ip:${ip}`, 1);
    if (!hit.ok) {
      sendRateLimit429(res, hit.retryAfterSec);
      return;
    }
    await handlePublicDownloadLink(req, res);
  });

  app.use(express.json({ limit: '1mb' }));
  app.use('/api/admin', (_req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });
  app.use('/api', createApiRouter());
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });
  app.use('/admin', (_req, res) => {
    res.status(404).type('text/plain').send('Not Found');
  });

  // Protect large static 3D buddy .glb egress quota (300/10min anon, 150 under attack, per-userId when logged in)
  const buddyGlbLimiter = createLimiter({
    name: 'buddy_glb',
    capacity: 300,
    refillPerSec: 300 / (10 * 60),
  });
  app.get(['/buddy/models/:file', '/buddy/*.glb', '/buddy/mate-clips.json', '/buddy/shared-clips.json'], (req, res, next) => {
    const ip = extractClientIp(req);
    const userId = getSessionUserIdFast(req);
    const key = userId ? `u:${userId}` : `ip:${ip}`;
    const cost = !userId && isUnderAttack() ? 2 : 1;
    const hit = buddyGlbLimiter.take(key, cost);
    if (!hit.ok) {
      if (!userId) {
        strike(ip, 1);
      }
      recordSecurityBlock('429', ip);
      sendRateLimit429(res, hit.retryAfterSec);
      return;
    }
    next();
  });
  // 3D buddy model (Neziko): local file if present, otherwise a disk-cached Dropbox mirror.
  app.get('/buddy/neziko.glb', (req, res) => {
    void serveBuddyModel(req, res);
  });
  // Shared desktop-mate animation library (drives every buddy model).
  app.get('/buddy/mate-clips.json', (req, res) => {
    void serveMateClips(req, res);
  });
  // Animations the admin shared with every buddy model.
  app.get('/buddy/shared-clips.json', (req, res) => {
    void serveSharedBuddyClips(req, res);
  });
  // Extra buddy models added by the admin (unlocked with redeem codes).
  app.get('/buddy/models/:file', (req, res) => {
    void serveAdminBuddyModel(req, res);
  });
  // Voice lines of buddy models (per animation + tap lines), added by the admin.
  app.get('/buddy/voices/:file', (req, res) => {
    void serveBuddyVoice(req, res);
  });

  // Round 43: Apple-style emoji font chunks (unicode-range). Immutable, cached by browsers + the PWA,
  // so a device asks for each chunk at most once; the limiter only stops abuse.
  const emojiFontLimiter = createLimiter({
    name: 'emoji_font',
    capacity: 240,
    refillPerSec: 240 / (10 * 60),
  });
  app.get('/fonts/apple-emoji/v1/:file', (req, res) => {
    const ip = extractClientIp(req);
    const userId = getSessionUserIdFast(req);
    const hit = emojiFontLimiter.take(userId ? `u:${userId}` : `ip:${ip}`, 1);
    if (!hit.ok) {
      recordSecurityBlock('429', ip);
      sendRateLimit429(res, hit.retryAfterSec);
      return;
    }
    void serveAppleEmojiFont(req, res);
  });

  const httpServer = http.createServer(app);
  httpServer.headersTimeout = 20_000;
  httpServer.requestTimeout = 300_000;
  httpServer.keepAliveTimeout = 65_000;
  httpServer.maxHeadersCount = 100;
  attachWebSocketServer(httpServer);
  attachMikoVoiceServer(httpServer);

  const serveBuiltDist = () => {
    // PERF: serve the pre-compressed build assets (Brotli / gzip files written by the
    // "precompress-assets" step in vite.config.ts). JS/CSS download ~70-80% smaller,
    // which matters a lot on slow mobile data. Falls through to express.static when the
    // browser does not accept them or the compressed file does not exist.
    const precompressedTypes: Record<string, string> = {
      '.js': 'application/javascript; charset=utf-8',
      '.mjs': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.json': 'application/json; charset=utf-8',
      '.wasm': 'application/wasm',
    };
    const assetsDir = path.resolve(distDir, 'assets');
    app.use('/assets', (req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      const type = precompressedTypes[path.extname(req.path).toLowerCase()];
      if (!type) return next();
      res.setHeader('Vary', 'Accept-Encoding');
      const acceptedEncodings = String(req.headers['accept-encoding'] || '')
        .split(',')
        .map((part) => part.trim().split(';')[0].trim().toLowerCase());
      let rel: string;
      try {
        rel = decodeURIComponent(req.path);
      } catch {
        return next();
      }
      const file = path.resolve(assetsDir, '.' + rel);
      if (!file.startsWith(assetsDir + path.sep)) return next();
      const candidates: Array<[string, string]> = [
        ['br', '.br'],
        ['gzip', '.gz'],
      ];
      for (const [encoding, suffix] of candidates) {
        if (!acceptedEncodings.includes(encoding)) continue;
        if (!fs.existsSync(file + suffix)) continue;
        res.setHeader('Content-Encoding', encoding);
        res.setHeader('Content-Type', type);
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.sendFile(file + suffix);
        return;
      }
      next();
    });
    app.use(
      express.static(distDir, {
        setHeaders(res, filePath) {
          const base = path.basename(filePath);
          if (
            base === 'index.html' ||
            base === 'sw.js' ||
            base === 'registerSW.js' ||
            base === 'manifest.webmanifest' ||
            base === 'push-sw.js' ||
            base === 'books.webmanifest'
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            res.setHeader('Vary', 'Accept-Encoding');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=86400');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      const indexFile = path.resolve(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  };

  if (!isProd) {
    try {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          allowedHosts: true, // dev only: allow sandbox/preview proxy hosts
          hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer, path: '/__vite_hmr' },
        },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } catch (err) {
      if (hasBuiltDist) {
        console.warn('[startup] Vite unavailable; falling back to built dist/ assets.');
        serveBuiltDist();
      } else {
        throw err;
      }
    }
  } else {
    serveBuiltDist();
  }

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('Unhandled server error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error.' });
    }
  });

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`p2p chats server running on http://0.0.0.0:${port}`);
  });

  const shutdown = () => {
    stopMeteredTurnUsagePoller();
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
