# Android Native Bridge Contract (`window.P2PNative`)

The Android APK (`com.p2pchats.app`) is a thin WebView shell that loads the live web app from `https://p2p.publicvm.com` and injects `assets/p2p_inject.js`, exposing `window.P2PNative`.

Because the web app deploys independently of the APK, bridge methods must remain backwards-compatible and guarded with optional chaining / feature detection.

> **Workspace note:** `p2p-android/` is not present in this workspace. The APK-side patch (`R56-05` backup rules + `R56-06` Kotlin/JS version handshake for APK `2.3.1` / `versionCode 24`) is saved in `docs/R56-APK-PATCH.md`.

## Version Skew Policy (`R56-06`)

- **Web constant:** `REQUIRED_BRIDGE_VERSION = 2` in `src/lib/nativeBridge.ts` (re-exported as `MIN_BRIDGE_VERSION` from `src/lib/nativeAndroid.ts`).
- **APK field (to add in APK `2.3.1`):**
  - Kotlin `@JavascriptInterface fun bridgeVersion(): Int = BRIDGE_VERSION` with `const val BRIDGE_VERSION = 2`.
  - `assets/p2p_inject.js` publishes `window.__P2P_BRIDGE_VERSION__ = safe(function () { return N.bridgeVersion(); }) || 0;`.
- **Runtime behavior:**
  - `nativeBridgeVersion()` returns `window.__P2P_BRIDGE_VERSION__` (falling back to `window.P2PNative.bridgeVersion()` / numeric property, or `0` if missing).
  - `isNativeBridgeOutdated()` returns `true` only when `window.P2PNative` is present **and** `v > 0 && v < REQUIRED_BRIDGE_VERSION`. Pre-versioned APK `2.3.0` (`v === 0`) is treated as compatible and shows no notice.
  - On startup (`src/App.tsx`, `<NativeBridgeNotice />`), if `isNativeBridgeOutdated()` is true, a single dismissible notice is shown: `"Update the app to use this feature."`

## Method Inventory & Version Table

| Method | Since | Signature / Notes |
|---|---|---|
| `showToast` | 1 | `(message: string) => void` — Displays a native Android toast. |
| `copyText` | 1 | `(text: string) => void` — Copies text to the system clipboard. |
| `stringify` | 1 | `(value: unknown) => string` — Safe serialization helper in the bridge. |
| `share` | 1 | `(payload: unknown) => void` — Opens the Android share sheet. |
| `openExternal` | 1 | `(url: string) => void` — Opens URL outside the WebView. |
| `haptic` | 1 | `(style: 'light' \| 'medium') => void` — Triggers native haptic feedback. |
| `setSystemBarColor` | 1 | `(color: string) => void` — Tints status/navigation bars (2.2.x+). |
| `setSpeaker` | 1 | `(on: boolean) => void` — Routes call audio to speaker/earpiece. |
| `setSpeakerAuto` | 1 | `(on: boolean) => void` — Toggles automatic speaker routing. |
| `shouldAutoSpeaker` | 1 | `() => boolean` — Returns whether speaker should auto-enable for calls. |
| `saveIdentityKeys` | 1 | `(keys: string) => void` — Persists identity keys natively. **Audit pending in APK:** confirm storage uses `EncryptedSharedPreferences` / Android Keystore (not plain `SharedPreferences`) and record the finding here once checked. |
| `transferPing` | 1 | `() => void` — Keeps transfer service alive during active uploads/downloads. |
| `splashReady` | 1 | `() => void` — Dismisses the native splash screen once the web app paints. |
| `isCallDebug` | 1 | `() => boolean` — Returns whether call diagnostics are enabled. |
| `callDiag` | 1 | `(msg: string) => void` — Writes call diagnostic lines. |
| `callAudioKick` | 1 | `() => void` — Recovers stalled WebView call audio routing. |
| `blobBegin` | 1 | `(...args) => unknown` — Starts chunked native blob transfer (`blobMap` capped at 400 entries, 120 s TTL). |
| `blobChunk` | 1 | `(...args) => unknown` — Sends a chunk of an active native blob transfer. |
| `blobEnd` | 1 | `(...args) => unknown` — Finalizes a native blob transfer. |
| `blobAbort` | 1 | `(...args) => unknown` — Aborts and releases a native blob transfer. |
| `bridgeVersion` | 2 | `() => number` — Returns integer bridge contract version (`2` in APK 2.3.1). |

### Additional Methods Referenced by Web App

| Method | Signature | Notes |
|---|---|---|
| `isNativeApp` | `() => string` | Returns `'true'` inside the Android APK WebView. |
| `getFcmToken` | `() => string \| null \| undefined` | Returns the device FCM token for `/api/push/fcm/register`. |
| `getVersion` | `() => string \| null \| undefined` | Returns the APK version string (e.g. `'2.3.0'`). |
| `unregisterPush` | `() => void` | Clears native push registration on logout. |
| `setCallAudioMode` | `(active: boolean) => void` | Switches Android audio manager into/out of call communication mode. |
| `micCheck` | `() => string` | Checks native microphone permission state. |
| `requestPersistentStorage` | `() => void` | Requests persistent WebView/device storage. |
| `exitApp` | `() => void` | Closes the app on root back press (`handleNativeBack`). |
| `addBooksShortcut` | `() => string` | **2.1.6+.** Pins a "P2P Books" launcher icon (`'requested' \| 'exists' \| 'unsupported' \| 'error'`). |
| `setImmersiveMode` | `(enabled: boolean) => void` | Optional immersive reader bar toggle (aliases checked: `setReadingImmersive`, `setImmersive`, `setSystemBarsHidden`, `setNavigationBarHidden`, `setFullscreen`). |

## Native → Web Event (`p2p:native`)

Dispatched on `window` as `CustomEvent<{ type?: string; action?: string; event?: string; url?: string } | string>`:

- `ready`: triggers `nativeRegisterPush()`.
- `foreground`: invokes `onForeground()`.
- `navigate` / `push`: invokes `onOpenUrl(detail.url)`.
- `back`: delegates to `handleNativeBack()` with `window.P2PNative.exitApp` fallback.

## Rules for Adding New Bridge Methods

1. Never assume a new method exists; guard every call with `typeof window.P2PNative?.method === 'function'`.
2. Bump `BRIDGE_VERSION` in the APK Kotlin class and update this document's "Since" table.
3. Bump `REQUIRED_BRIDGE_VERSION` in `src/lib/nativeBridge.ts` only when the web app requires the new bridge contract; keep missing/`0` silent so older unversioned installs stay functional.
4. Keep `docs/R56-APK-PATCH.md` updated with any manifest/backup changes (`R56-05`).
