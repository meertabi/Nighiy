# R56 — Whole-App Audit & Fix Log

**Brief:** `R56-APP-WIDE-BRIEF.md`
**Scope:** Web app only (`p2p-android/` is not present in this workspace).
**Version control note:** This workspace is not a git repository, so per-issue commits/pushes were skipped.

---

## Summary Table

| ID | Title | Status | Files Changed |
|---|---|---|---|
| R56-01 | Reading mode race could leave app offline | **Done & Verified** | `src/lib/books/readingMode.ts` |
| R56-02 | `apiRequest` / uploads / downloads had no timeout | **Done & Verified** | `src/lib/api.ts` |
| R56-03 | No linting on `src/` and `server/` | **Done (TS 7.0-safe report)** | `eslint.config.mjs`, `package.json` |
| R56-04 | Chat message list windowing (`ChatWorkspace.tsx` ~8269) | **Deferred** (high risk, brief says do last behind flag) | — |
| R56-05 | APK `android:allowBackup="true"` | **Skipped (no `p2p-android/`)** | — |
| R56-06 | Android bridge version-skew guard & contract docs | **Done (web/docs side)** | `src/lib/nativeAndroid.ts`, `docs/ANDROID-BRIDGE.md` |
| R56-07 | Store cover images lack reserved box / skeleton | **Done & Verified** | `src/components/books/BookStoreView.tsx` |
| R56-08 | Translate Studio job state looks frozen | **Already covered** (R55-18..21 + R56-02 timeouts) | — |
| R56-09 | 15 s expired-message prune interval while chat open | **Done** | `src/components/ChatWorkspace.tsx` |
| R56-10 | PWA precaches heavy non-shell lazy chunks | **Done & Verified** | `vite.config.ts` |
| R56-11 | Split `ChatWorkspace.tsx` (9,841 lines) | **Deferred** (brief: only after R56-04 is stable) | — |
| R56-12 | Split `server/routes.ts` (9,137 lines) | **Deferred** (brief: only after R56-04 is stable) | — |
| R56-13 | 215+ KB CSS in entry bundle (emoji stylesheet check) | **Verified / No change** | — |

---

## Detailed Notes

### R56-01 — Reading mode race (Done & Verified)
- **Finding:** Contrary to the brief header claiming it was already applied, the workspace copy of `src/lib/books/readingMode.ts` still awaited `signalServer(true)` *before* setting `paused = true`.
- **Fix:** Added a monotonic `enterSeq` counter; `enterReadingMode()` now sets `paused = true`, starts the lease timer, attaches the `visibilitychange` listener, and emits synchronously before awaiting `signalServer(true)`. If `exitReadingMode()` runs while the server signal is in flight (`seq !== enterSeq || !paused`), it sends `signalServer(false)`.
- **Verification (`npx tsx`):**
  - Authenticated fast enter → exit (15 ms gap, 80 ms mocked server latency) kept `isReadingPaused() === true` synchronously on enter, `false` synchronously on exit, remained `false` after the in-flight enter resolved, and sent `signalCalls: [{ on: true, lease: true }, { on: false }, { on: false }]`.

### R56-02 — Request timeouts in `src/lib/api.ts` (Done & Verified)
- **Fix:** Added `ApiRequestOptions` (`timeoutMs?: number`), `createTimeoutController()` merging caller `AbortSignal` and clearing timers in `finally`:
  - `apiRequest()` and `adminApiRequest()`: default `30_000` ms.
  - `apiDownloadBufferWithProgress()`: default `120_000` ms.
  - `apiUploadWithProgress()`: `xhr.timeout = timeoutMs ?? 120_000` with `xhr.ontimeout`.
  - Timeouts throw `ApiError('The server took too long to answer. Please try again.', 0)`.
  - Preserved `credentials: 'include'`, `cache: 'no-store'`, `X-Requested-With`, and `priority: 'high'` for non-GET calls.
- **Call-site audit:** `deviceBookUpload.ts` already sets explicit long `xhr.timeout` values; `messageTranslate.ts` already has `TRANSLATE_REQUEST_TIMEOUT_MS`; `largeUpload.ts` only uses `apiRequest` for small `part-ack` JSON requests.
- **Verification (`npx tsx`):** Hanging `/api/hang` with `timeoutMs: 80` threw `ApiError` (`status: 0`, message `"The server took too long to answer. Please try again."`); normal `/api/ok` succeeded.

### R56-03 — Linting on `src/` and `server/` (Done, adapted for TypeScript 7.0)
- **Finding:** This workspace runs **TypeScript 7.0.2** and **ESLint 10.15.0**. The transitively installed `@typescript-eslint/parser` (8.74.0) explicitly throws `Error: typescript-eslint does not support TS 7.0.`
- **Fix:**
  - Kept `eslint.config.mjs` working cleanly for Firestore rules with a comment explaining the TS 7.0 incompatibility (so `eslint` does not crash).
  - Kept `package.json` `"lint": "tsc --noEmit"` unchanged and added non-blocking `"lint:report": "tsc --noEmit --noUnusedLocals --noUnusedParameters --pretty false > lint-report.txt || true"`.
  - Did **not** modify any dependency versions in `package.json`.
- **Baseline report (`npm run lint:report`):** 104 findings (101 `TS6133`, 1 `TS6192`, 1 `TS2322` — the `TS2322` in `BookStoreView.tsx` was fixed immediately; 0 remaining type errors in `npm run lint`).
- **Follow-up:** Re-enable ESLint TS/React-Hooks rules once `typescript-eslint` supports TS >=7.0 (or if a side-by-side TS 6 parser package is explicitly adopted).

### R56-06 — Android bridge contract & version check (Done — web/docs side)
- **Fix:**
  - Extended `P2PNativeBridge` in `src/lib/nativeAndroid.ts` with `bridgeVersion?: number` and all APK 2.3.0 methods.
  - Exported `MIN_BRIDGE_VERSION = 1`, `getBridgeVersion()`, and `checkBridgeVersion(minVersion, { requireExplicitVersion, feature })` which emits `p2p:bridge-outdated` and a native toast at most once per session without nagging pre-versioned 2.3.0 APKs.
  - Created `docs/ANDROID-BRIDGE.md` documenting all APK 2.3.0 bridge methods, web-referenced methods, `p2p:native` events, and skew rules.
- **Verification (`npx tsx`):** Simulated `bridgeVersion: 0` with `checkBridgeVersion(1)` called twice → returned `false` both times and emitted `p2p:bridge-outdated` + `showToast` exactly once.
- **Pending APK-side work:** Add `window.P2PNative.bridgeVersion = 1` in `assets/p2p_inject.js` when rebuilding the Android APK outside this workspace.

### R56-07 — Store cover reserved space & skeleton (Done & Verified)
- **Fix:** Updated `StoreCover` in `src/components/books/BookStoreView.tsx` with explicit `aspect-[2/3] w-full overflow-hidden`, `width={200} height={300}` on `<img>`, `useEffect` reset on `book.coverUrl` changes, immediate cached-image check via `imgRef.current?.complete`, fade-in transition, and an `animate-pulse` skeleton until loaded. Also narrowed `coverUrl` cleanly so `tsc --noUnusedLocals --noUnusedParameters` reports zero `TS2322`.

### R56-09 — Expired-message prune interval (Done)
- **Fix:** In `src/components/ChatWorkspace.tsx` (`pruneLocalExpired`), increased interval from `15000` ms to `60000` ms and returned early when `document.visibilityState === 'hidden'`.

### R56-10 — PWA precache trimming (Done & Verified)
- **Fix:** In `vite.config.ts`, excluded heavy non-shell lazy chunks from `workbox.globIgnores`:
  - `**/assets/mateAvatar-*` (~1.8 MB)
  - `**/assets/books-pdf-*` (~1.1 MB)
  - `**/assets/es-*.js` (`pdf-lib`, ~887 KB)
  - `**/assets/AdminDashboardPage-*` (~615 KB)
  - `**/assets/lottie_light-*` (~325 KB)
  Added a matching `CacheFirst` runtime caching rule (`p2p-lazy-chunks-v1`, max 20 entries, 180 days, `purgeOnQuotaError: true`) so these chunks stay available offline after first visit.
- **Verification (`dist/sw.js` inspection):** `excludedStillPresent: []`, `hasLazyCacheRule: true`. Remaining precache contains 118 core entries (~6.80 MB uncompressed, dominated by `firebase` 1.69 MB, `ChatWorkspace` 1.13 MB, `react-vendor` 551 KB, `P2PBooks` 337 KB, `index` JS/CSS).

### R56-13 — Entry CSS / emoji stylesheet (Verified / No change)
- **Finding:** `src/appleEmoji.css` is only 10 KB of `@font-face` declarations with `unicode-range` rules and is required globally so Apple-style emoji glyphs render inside chat messages (not just inside `EmojiPicker.tsx`). Leaving it global is intentional and correct.

---

## Final Verification

- `compile_applet` (`vite build`): **Succeeded**
- `lint_applet` (`tsc --noEmit`): **Succeeded** (0 errors)
- Targeted `npx tsx` unit checks (`R56-01`, `R56-02`, `R56-06`): **Passed**
- `npm run lint:report`: **Succeeded** (104 non-blocking unused-symbol baseline findings)
- Deferred/APK-only items remain clearly documented above (`R56-04`, `R56-05`, `R56-11`, `R56-12`, and APK `bridgeVersion` injection).
- On-device APK checklist (R56 §5) cannot be run in this web workspace and should be executed on a physical Android phone.
- **Follow-up (`R56-APK-PATCH.md`):** Saved verbatim to `docs/R56-APK-PATCH.md`; implemented `src/lib/nativeBridge.ts` (`REQUIRED_BRIDGE_VERSION = 2`, `nativeBridgeVersion()`, `isNativeBridgeOutdated()`), aligned `src/lib/nativeAndroid.ts`, mounted `<NativeBridgeNotice />` in `src/App.tsx`, and updated `docs/ANDROID-BRIDGE.md` with the `Since` version table (`1` / `2`).

