# R55 — P2P Books Fix & Hardening Log

Note: This workspace is not a git repository, so per-issue commits/pushes were skipped. All changes are web-only (`p2p-android/`, `src/lib/crypto.ts`, `src/lib/plaintextStore.ts`, `src/lib/offlineStore.ts`, `bookSync.ts` merge logic, and `server/translate.ts` access-code/tier logic were left untouched).

| Issue | Status | Files Changed |
| --- | --- | --- |
| **R55-01** EPUB XSS hardening | Done | `src/lib/books/sanitizeBookHtml.ts`, `src/lib/books/bookFormats.ts` |
| **R55-02** EPUB zip bomb guard | Done | `server/epub.ts` (shared by server and `src/lib/epubDeviceWorker.ts`) |
| **R55-03** Flush position on unmount | Done | `src/components/books/BookReader.tsx` |
| **R55-04** Duplicate / attach-ref import bug | Done | `src/components/books/P2PBooks.tsx`, `src/lib/books/bookSync.ts` |
| **R55-05** `openWithRenderer` re-entrancy & assertion | Done | `src/lib/books/continuousScroller.ts`, `src/components/books/BookReader.tsx` |
| **R55-06** Dynamic `MAX_LOADED` iframe budget | Done | `src/lib/books/continuousScroller.ts` |
| **R55-07** `scrollend` + reduced-motion `#scrollBy` | Done | `src/lib/books/continuousScroller.ts` |
| **R55-08** Early-exit `visibleRange()` | Done | `src/lib/books/continuousScroller.ts` |
| **R55-09** Remount stability & no pre-init flicker | Done | `src/components/books/BookReader.tsx` |
| **R55-10** Selection page key with chapter + `docToken` | Done | `src/components/books/BookReader.tsx` |
| **R55-11** Ref-routed mount listeners | Done | `src/components/books/P2PBooks.tsx` |
| **R55-12** Missing files banner | Done | `src/components/books/P2PBooks.tsx` |
| **R55-13** Import stages + cancel | Done | `src/components/books/P2PBooks.tsx`, `src/lib/books/bookSync.ts` |
| **R55-14** Offline sync indicator | Done | `src/components/books/P2PBooks.tsx` |
| **R55-15** Bounded LRU cover blob URLs (200) | Done | `src/components/books/P2PBooks.tsx` |
| **R55-16** PDF page blob URL revocation | Done | `src/lib/books/pdfBook.ts` |
| **R55-17** Cooperative event-loop yields on import | Done (partial: main-thread yields; no new Worker) | `src/lib/books/bookSync.ts` |
| **R55-18** Wait reason + elapsed time + Stop button | Done | `src/components/AITranslateStudio.tsx` |
| **R55-19** 90 s translation batch cap | Done | `server/translate.ts` |
| **R55-20** Toast `errorMessage` on first appearance | Done | `src/components/AITranslateStudio.tsx` |
| **R55-21** Engine/model id + Test translation button | Done | `src/components/AITranslateStudio.tsx` |
| **Section 6** UX polish items (1–12) | Done | `src/components/books/BookReader.tsx`, `src/components/books/P2PBooks.tsx` |

### Details
- **R55-01**: Extracted `sanitizeBookHtml()` neutralizing `<script>` (HTML/SVG), `<iframe>`/`<frame>`/`<frameset>`/`<object>`/`<embed>`/`<applet>`/`<base>`, `<link rel="import">`, `<meta http-equiv>`, stripping all `on*` and `srcdoc` attributes unconditionally, and rewriting `javascript:`, `vbscript:`, and `data:text/html` URLs to `#`. Fails safe with a blank HTML blob if sanitizing an HTML/XHTML/SVG section throws.
- **R55-02**: Added `assertZipWithinSizeLimits()` (64 MB per entry, 512 MB total) to `parseEpubBytes()` and `exportTranslatedEpub()`, rejecting negative/invalid or oversized declared uncompressed sizes.
- **R55-03**: Reader unmount cleanup clears `saveTimerRef` and calls `void persist()` before closing/destroying the view and exiting immersive mode.
- **R55-04**: `importFiles` resolves `attachForRef.current` once before looping, clears after first attach, and skips duplicate active books with a clear info toast. `importBookFile` also short-circuits if the hash already exists with `hasFile: true`.
- **R55-05..08**: Added re-entrancy warning and `ContinuousScroller` renderer assertion (with paginated fallback in `BookReader`), device-memory-based `MAX_LOADED` (clamped 3..7, preserving visible and selected slots), `scrollend` with 600 ms fallback + `prefers-reduced-motion`, and early-exit `visibleRange()` skipping `display: none` subtrees.
- **R55-09..10**: Only `prefs.scroll` triggers remount; initial `relocate` events during `view.init({ lastLocation })` are suppressed to prevent flicker; `pageKey()` includes chapter + monotonic `docToken` and chapter reloads clear stale selection refs.
- **R55-11..15**: Routed mount listeners through `handlersRef`, added dismissible missing-files banner, added per-stage import progress (`hash → parse → cover → save`) + cancel via `AbortController`, surfaced quiet offline sync indicator driven by `SYNC_FAILED`/`SYNC_DONE`, and added 200-entry LRU eviction with `URL.revokeObjectURL` for cover blobs.
- **R55-16**: Added `unload()` per PDF page and full blob URL revocation inside `book.destroy()`.
- **R55-18..21**: Added waiting reason + elapsed `mm:ss` timer for `context`/`waiting_original`, enabled Stop in non-terminal phases, capped translation batches at 90 s preserving checkpoint, toasted `errorMessage` on first appearance, displayed engine/model id, and added a one-line "Test translation" button hitting `POST /api/translate`.
