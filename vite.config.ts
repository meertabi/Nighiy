import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { BOOKS_ICONS } from './src/lib/books/booksIconsData.ts';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Privacy: AI Studio saves chat attachments (round notes, prompts, screenshots) under
      // public/assets/aistudio/. Keep them (and any Markdown file) out of the built website.
      {
        name: 'p2p-strip-ai-studio-attachments',
        apply: 'build',
        enforce: 'post',
        writeBundle(options) {
          const outDir = path.resolve(options.dir || 'dist');
          fs.rmSync(path.join(outDir, 'assets', 'aistudio'), { recursive: true, force: true });
          const stack = [outDir];
          while (stack.length > 0) {
            const dir = stack.pop()!;
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
              const full = path.join(dir, entry.name);
              if (entry.isDirectory()) stack.push(full);
              else if (/\.md(\.br|\.gz)?$/i.test(entry.name)) fs.rmSync(full, { force: true });
            }
          }
        },
      },
      // P2P Books on older iPhones (iOS 15 – 16.3): foliate-js uses a regex lookbehind, which
      // older Safari cannot even parse (the whole reader chunk fails to load). Rewrite it to an
      // equivalent capture group. Build targets below lower the rest of the syntax.
      // Also: skip a late re-layout after the book was closed (Safari threw an error there).
      {
        name: 'p2p-books-safari-compat',
        enforce: 'pre',
        transform(code, id) {
          if (!id.includes('foliate-js') || !id.includes('paginator')) return null;
          return {
            code: code
              .split(".replace(/(?<=[{\\s;])-epub-/gi, '')")
              .join(".replace(/([{\\s;])-epub-/gi, '$1')")
              // closing a book while a page is still laying out: the frame is already gone
              .split('    expand() {\n        const { documentElement } = this.document\n')
              .join('    expand() {\n        if (!this.document) return\n        const { documentElement } = this.document\n'),
            map: null,
          };
        },
      },
      // P2P Books large-EPUB performance (e.g. 2,000+ chapters):
      // - epub.js: replace O(N) manifest/spine linear scans with O(1) Map indexes (eliminates ~5M comparisons in init on 2,237 chapters).
      // - progress.js: O(1) prefix-sum getProgress, O(log N) binary-search getSection, sync fast path in TOCProgress.init.
      // - view.js: yield periodically during full-book search and only attach overlayer annotations for mounted chapters.
      {
        name: 'p2p-books-large-epub',
        enforce: 'pre',
        transform(code, id) {
          if (!id.includes('foliate-js')) return null;
          // Use literal split/join so JavaScript String.replace() never collapses `$$` into `$`.
          const replaceExact = (src: string, from: string, to: string) =>
            src.includes(from) ? src.split(from).join(to) : src;
          let next = code;
          if (id.endsWith('/epub.js') || id.endsWith('\\epub.js')) {
            next = replaceExact(
              next,
              `        this.manifest = $$($manifest, 'item')
            .map(getAttributes('href', 'id', 'media-type', 'properties', 'media-overlay'))
            .map(item => {
                item.href = resolveHref(item.href)
                item.properties = item.properties?.split(/\\s/)
                return item
            })
        this.spine = $$itemref
            .map(getAttributes('idref', 'id', 'linear', 'properties'))
            .map(item => (item.properties = item.properties?.split(/\\s/), item))`,
              `        this.manifest = $$($manifest, 'item')
            .map(getAttributes('href', 'id', 'media-type', 'properties', 'media-overlay'))
            .map(item => {
                item.href = resolveHref(item.href)
                item.properties = item.properties?.split(/\\s/)
                return item
            })
        this._byId = new Map()
        this._byHref = new Map()
        this._byProp = new Map()
        for (const item of this.manifest) {
            if (item.id && !this._byId.has(item.id)) this._byId.set(item.id, item)
            if (item.href && !this._byHref.has(item.href)) this._byHref.set(item.href, item)
            if (item.properties) {
                for (const prop of item.properties) {
                    if (prop && !this._byProp.has(prop)) this._byProp.set(prop, item)
                }
            }
        }
        this.spine = $$itemref
            .map(getAttributes('idref', 'id', 'linear', 'properties'))
            .map(item => (item.properties = item.properties?.split(/\\s/), item))
        this._spineIdx = new Map()
        for (let i = 0; i < this.spine.length; i++) {
            const idref = this.spine[i].idref
            if (idref && !this._spineIdx.has(idref)) this._spineIdx.set(idref, i)
        }`
            );
            next = replaceExact(
              next,
              `    getItemByID(id) {
        return this.manifest.find(item => item.id === id)
    }
    getItemByHref(href) {
        return this.manifest.find(item => item.href === href)
    }
    getItemByProperty(prop) {
        return this.manifest.find(item => item.properties?.includes(prop))
    }`,
              `    getItemByID(id) {
        return this._byId ? this._byId.get(id) : this.manifest.find(item => item.id === id)
    }
    getItemByHref(href) {
        return this._byHref ? this._byHref.get(href) : this.manifest.find(item => item.href === href)
    }
    getItemByProperty(prop) {
        return this._byProp ? this._byProp.get(prop) : this.manifest.find(item => item.properties?.includes(prop))
    }
    getSpineIndex(idref) {
        return this._spineIdx ? (this._spineIdx.get(idref) ?? -1) : this.spine.findIndex(item => item.idref === idref)
    }`
            );
            next = replaceExact(
              next,
              'const index = this.spine.findIndex(item => item.idref === idref)',
              'const index = this.getSpineIndex(idref)'
            );
            next = replaceExact(
              next,
              'const index = this.resources.spine.findIndex(({ idref }) => idref === item.id)',
              'const index = this.resources.getSpineIndex ? this.resources.getSpineIndex(item.id) : this.resources.spine.findIndex(({ idref }) => idref === item.id)'
            );
            next = replaceExact(
              next,
              '        this.manifest = resources.manifest\n        this.assets = resources.manifest',
              '        this.manifest = resources.manifest\n        this._byHref = resources._byHref ?? new Map(this.manifest.map(m => [m.href, m]))\n        this.assets = resources.manifest'
            );
            next = replaceExact(
              next,
              'const item = this.manifest.find(item => item.href === path)',
              'const item = this._byHref ? this._byHref.get(path) : this.manifest.find(item => item.href === path)'
            );
          } else if (id.endsWith('/progress.js') || id.endsWith('\\progress.js')) {
            next = replaceExact(
              next,
              'const [id, fragment] = await splitHref(item?.href) ?? []',
              'const split = splitHref(item?.href)\n            const [id, fragment] = (split && typeof split.then === \'function\' ? await split : split) ?? []'
            );
            next = replaceExact(
              next,
              '        this.sizeTotal = this.sizes.reduce((a, b) => a + b, 0)\n        this.sectionFractions = this.#getSectionFractions()',
              `        this.prefixSizes = new Array(this.sizes.length + 1)
        this.prefixSizes[0] = 0
        let _acc = 0
        for (let i = 0; i < this.sizes.length; i++) {
            _acc += this.sizes[i]
            this.prefixSizes[i + 1] = _acc
        }
        this.sizeTotal = _acc
        this.sectionFractions = this.#getSectionFractions()`
            );
            next = replaceExact(
              next,
              'const sizeBefore = sizes.slice(0, index).reduce((a, b) => a + b, 0)',
              'const sizeBefore = this.prefixSizes ? (this.prefixSizes[index] ?? 0) : sizes.slice(0, index).reduce((a, b) => a + b, 0)'
            );
            next = replaceExact(
              next,
              'let index = this.sectionFractions.findIndex(x => x > fraction) - 1',
              `let lo = 0, hi = this.sectionFractions.length - 1
        while (lo < hi) {
            const mid = (lo + hi) >> 1
            if (this.sectionFractions[mid] <= fraction) lo = mid + 1
            else hi = mid
        }
        let index = (this.sectionFractions[lo] > fraction ? lo : this.sectionFractions.length) - 1`
            );
          } else if (id.endsWith('/view.js') || id.endsWith('\\view.js')) {
            next = replaceExact(
              next,
              `    async * #searchBook(matcher, query) {
        const { sections } = this.book
        for (const [index, { createDocument }] of sections.entries()) {
            if (!createDocument) continue
            const doc = await createDocument()
            const subitems = Array.from(matcher(doc, query), ({ range, excerpt }) =>
                ({ cfi: this.getCFI(index, range), excerpt }))
            const progress = (index + 1) / sections.length
            yield { progress }
            if (subitems.length) yield { index, subitems }
        }
    }`,
              `    async * #searchBook(matcher, query) {
        const { sections } = this.book
        let sliceStart = performance.now()
        for (const [index, { createDocument }] of sections.entries()) {
            if (!createDocument) continue
            const doc = await createDocument()
            const subitems = Array.from(matcher(doc, query), ({ range, excerpt }) =>
                ({ cfi: this.getCFI(index, range), excerpt }))
            const progress = (index + 1) / sections.length
            yield { progress }
            if (subitems.length) yield { index, subitems }
            if (performance.now() - sliceStart > 12) {
                await new Promise(r => setTimeout(r, 0))
                sliceStart = performance.now()
            }
        }
    }`
            );
            next = replaceExact(
              next,
              '                for (const item of list) this.addAnnotation(item)',
              '                if (this.#getOverlayer(result.index)) for (const item of list) this.addAnnotation(item)'
            );
          }
          if (next === code) return null;
          return { code: next, map: null };
        },
      },
      // P2P Books home-screen icons (stored as text in src/lib/books/booksIconsData.ts).
      // Emitted before the PWA plugin builds its precache list, so they work offline too.
      {
        name: 'p2p-books-icons',
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            const name = (req.url || '').split('?')[0].replace(/^\//, '');
            const data = BOOKS_ICONS[name];
            if (!data) return next();
            res.setHeader('Content-Type', 'image/png');
            res.end(Buffer.from(data, 'base64'));
          });
        },
        generateBundle() {
          for (const [fileName, data] of Object.entries(BOOKS_ICONS)) {
            this.emitFile({ type: 'asset', fileName, source: Buffer.from(data, 'base64') });
          }
        },
      },
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'favicon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
          'push-sw.js',
          'books.webmanifest',
        ],
        manifest: {
          id: '/',
          name: 'p2p chats',
          short_name: 'p2p',
          description: 'Connect. Chat. Share. Private end-to-end encrypted one-to-one messaging.',
          start_url: '/',
          scope: '/',
          display: 'standalone',
          orientation: 'portrait-primary',
          theme_color: '#00A884',
          background_color: '#000000',
          categories: ['communication', 'social'],
          // Share a book from another app → "p2p" adds it to P2P Books (installed app, Android).
          // The service worker receives it (public/push-sw.js) and keeps it on this device.
          share_target: {
            action: '/books/share-target?from=chats',
            method: 'POST',
            enctype: 'multipart/form-data',
            params: {
              files: [
                {
                  name: 'books',
                  accept: ['application/epub+zip', '.epub', 'application/pdf', '.pdf', 'application/x-mobipocket-ebook', '.mobi', '.prc', 'application/vnd.amazon.ebook', '.azw', '.azw3', '.kf8', 'application/x-fictionbook+xml', '.fb2', '.fbz', 'application/vnd.comicbook+zip', 'application/x-cbz', '.cbz', 'text/plain', '.txt'],
                },
              ],
            },
          },
          // Long-press the app icon → "P2P Books" opens the library directly (works offline).
          shortcuts: [
            {
              name: 'P2P Books',
              short_name: 'Books',
              description: 'Open your library',
              url: '/books?source=p2p',
              icons: [{ src: '/books-192.png', sizes: '192x192', type: 'image/png' }],
            },
          ],
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          importScripts: ['/push-sw.js'],
          globPatterns: ['**/*.{js,css,html,ico,png,jpg,svg,webp,woff2}'],
          // P2P Books language fonts (Nastaliq, Devanagari, ...) are NOT precached: each reader
          // downloads only the fonts of the books they open, and keeps them for offline use.
          globIgnores: [
            '**/assets/{noto-*,frank-ruhl-libre-*,pt-serif-*,literata-*,eb-garamond-*,crimson-pro-*}.woff2',
            '**/assets/pdf.worker*',
            '**/assets/mateAvatar-*',
            '**/assets/books-pdf-*',
            '**/assets/AdminDashboardPage-*',
            '**/assets/lottie_light-*',
            '**/assets/es-*.js',
            '**/assets/aistudio/**',
            '**/*.md',
          ],
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          skipWaiting: true,
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/api\//, /^\/ws/, /^\/admin/, /^\/khuljasimsim/],
          runtimeCaching: [
            {
              // Round 43: Apple-style emoji font chunks (server/appleEmojiFont.ts), cached on first use.
              urlPattern: ({ url }) => url.pathname.startsWith('/fonts/apple-emoji/'),
              handler: 'CacheFirst',
              options: {
                cacheName: 'p2p-apple-emoji-v1',
                expiration: { maxEntries: 30, maxAgeSeconds: 60 * 60 * 24 * 365 },
                cacheableResponse: { statuses: [200] },
              },
            },
            {
              // P2P Books: the PDF engine worker (2.2 MB) is cached on first use instead of precached.
              urlPattern: ({ url }) => url.pathname.startsWith('/assets/pdf.worker'),
              handler: 'CacheFirst',
              options: {
                cacheName: 'p2p-books-engine',
                expiration: { maxEntries: 4, maxAgeSeconds: 60 * 60 * 24 * 365 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
            {
              // R56-10: heavy non-shell lazy JS chunks excluded from install precache, kept offline after first visit.
              urlPattern: ({ url }) =>
                /^\/assets\/(mateAvatar|books-pdf|AdminDashboardPage|lottie_light|es)-.*\.js$/.test(url.pathname),
              handler: 'CacheFirst',
              options: {
                cacheName: 'p2p-lazy-chunks-v1',
                expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 180, purgeOnQuotaError: true },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
            {
              // P2P Books: language fonts, cached on first use (see src/lib/books/bookFonts.ts).
              urlPattern: ({ url }) =>
                url.pathname.startsWith('/assets/') &&
                /^\/assets\/(noto-|frank-ruhl-libre-|pt-serif-|literata-|eb-garamond-|crimson-pro-).*\.woff2$/.test(url.pathname),
              handler: 'CacheFirst',
              options: {
                cacheName: 'p2p-books-fonts',
                cacheableResponse: { statuses: [0, 200] },
              },
            },
            {
              // R44: sticker pack thumbnails (sticker panel grid / pack icons) are kept on the device like
              // Telegram's local sticker cache, so the panel draws them instantly, offline and after the
              // server forgot the pack. Files never change for a given pack id + index.
              urlPattern: ({ url }) => /^\/api\/stickers\/pack\/[^/]+\/\d{1,3}t$/.test(url.pathname),
              handler: 'CacheFirst',
              options: {
                cacheName: 'p2p-sticker-thumbs-v2',
                expiration: { maxEntries: 6000, maxAgeSeconds: 60 * 60 * 24 * 365, purgeOnQuotaError: true },
                cacheableResponse: { statuses: [200] },
              },
            },
            {
              // R44: full sticker files (animated GIF / TGS / WEBM shown in chats); fewer kept, they are bigger.
              urlPattern: ({ url }) => /^\/api\/stickers\/pack\/[^/]+\/\d{1,3}$/.test(url.pathname),
              handler: 'CacheFirst',
              options: {
                cacheName: 'p2p-sticker-files-v2',
                // animated GIF stickers can be 1-4 MB each: keep the most recent ones only
                expiration: { maxEntries: 150, maxAgeSeconds: 60 * 60 * 24 * 90, purgeOnQuotaError: true },
                cacheableResponse: { statuses: [200] },
              },
            },
            {
              // R48: P2P Books Store covers. The URL carries the cover version (?v=), so a cached cover
              // never goes stale and the Store shows covers at once (and offline) after the first visit.
              urlPattern: ({ url }) => url.pathname.startsWith('/api/bookstore/cover/') && url.searchParams.has('v'),
              handler: 'CacheFirst',
              options: {
                cacheName: 'p2p-bookstore-covers-v1',
                expiration: { maxEntries: 800, maxAgeSeconds: 60 * 60 * 24 * 180, purgeOnQuotaError: true },
                cacheableResponse: { statuses: [200] },
              },
            },
            {
              urlPattern: ({ url }) => url.pathname.startsWith('/api/exclusives/asset/'),
              handler: 'CacheFirst',
              options: {
                cacheName: 'p2p-exclusives-assets',
                expiration: {
                  maxEntries: 300,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: ({ url }) =>
                url.pathname.startsWith('/buddy/models/') || url.pathname.startsWith('/buddy/voices/'),
              handler: 'NetworkOnly',
            },
            {
              urlPattern: ({ url }) => url.pathname.startsWith('/buddy/'),
              handler: 'NetworkFirst',
              options: {
                cacheName: 'p2p-buddy-3d-assets-v2',
                networkTimeoutSeconds: 15,
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                  purgeOnQuotaError: true,
                },
                cacheableResponse: {
                  statuses: [200],
                },
                plugins: [
                  {
                    cacheWillUpdate: async ({ response }: { response?: Response }) => {
                      if (!response || response.status !== 200) return null;
                      const ct = (response.headers.get('content-type') || '').toLowerCase();
                      if (ct.includes('text/html')) return null;
                      return response;
                    },
                  },
                ],
              },
            },
            {
              urlPattern: ({ url }) =>
                url.pathname.startsWith('/api/') ||
                url.pathname.startsWith('/ws') ||
                url.pathname.startsWith('/admin') ||
                url.pathname.startsWith('/khuljasimsim') ||
                url.hostname.endsWith('metered.ca'),
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /^https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'p2p-google-fonts',
                expiration: {
                  maxEntries: 16,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
          type: 'classic',
          navigateFallback: '/index.html',
        },
      }),
      // PERF: write Brotli (.br) + gzip (.gz) copies of the built JS/CSS/SVG next to the
      // originals. server.ts serves them to browsers that support them (~75% smaller
      // downloads). Uses only Node's built-in zlib. Do not remove.
      {
        name: 'precompress-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const assetsDir = path.resolve(import.meta.dirname, 'dist/assets');
          if (!fs.existsSync(assetsDir)) {
            return;
          }
          for (const name of fs.readdirSync(assetsDir)) {
            if (!/\.(js|mjs|css|svg|json|wasm)$/i.test(name)) continue;
            const file = path.join(assetsDir, name);
            const data = fs.readFileSync(file);
            if (data.length < 1024) continue;
            fs.writeFileSync(
              file + '.br',
              zlib.brotliCompressSync(data, {
                params: {
                  [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
                  [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length,
                },
              })
            );
            fs.writeFileSync(file + '.gz', zlib.gzipSync(data, { level: 9 }));
          }
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    resolve: {
      dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'three'],
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    optimizeDeps: {
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        'motion/react',
        'lucide-react',
        'firebase/app',
        'firebase/auth',
        'firebase/firestore',
        'three',
        'three/examples/jsm/loaders/GLTFLoader.js',
        'three/examples/jsm/environments/RoomEnvironment.js',
        'three/examples/jsm/utils/SkeletonUtils.js',
      ],
    },
    build: {
      // Older iPhones / iPads (iOS 15+) must be able to parse every chunk: class static blocks
      // and other newer syntax are lowered for Safari 15.
      target: ['safari15', 'ios15', 'chrome100', 'edge100', 'firefox100'],
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (
              id.includes('node_modules/react/') ||
              id.includes('node_modules/react-dom/') ||
              id.includes('node_modules/scheduler/')
            ) {
              return 'react-vendor';
            }
            if (id.includes('node_modules/lucide-react/')) {
              return 'ui-icons';
            }
            if (id.includes('node_modules/firebase/') || id.includes('node_modules/@firebase/')) {
              return 'firebase';
            }
            // P2P Books reader engines: loaded only when a book is opened.
            if (id.includes('node_modules/pdfjs-dist/')) {
              return 'books-pdf';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
