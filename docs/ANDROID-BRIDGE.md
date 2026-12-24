# Android Native Bridge Contract (`window.P2PNative`)

The Android APK (`com.p2pchats.app`) is a thin WebView shell that loads the live web app from `https://p2p.publicvm.com` and injects `assets/p2p_inject.js`, exposing `window.P2PNative`.

Because the web app deploys independently of the APK, bridge methods must remain backwards-compatible and guarded with optional chaining / feature detection.

> **Workspace note:** `p2p-android/` is not present in this workspace. The method inventory below combines the verified `p2p-v2.3.0.apk` inspection in `R56-APP-WIDE-BRIEF.md` and current references inside `src/`.

## Version Skew Policy (`R56-06`)

- **Web constant:** `MIN_BRIDGE_VERSION = 1` in `src/lib/nativeAndroid.ts`.
- **APK field (to add in the next APK release):** `window.P2PNative.bridgeVersion = 1` (monotonic integer, bumped whenever new bridge methods are added or semantics change).
- **Runtime behavior:**
  - `getBridgeVersion()` returns the integer `bridgeVersion` or `null` on pre-versioned APKs (including 2.3.0).
  - `checkBridgeVersion(minVersion, { requireExplicitVersion, feature })` checks compatibility without nagging 2.3.0 users unnecessarily.
  - When a bridge is explicitly older (`current < minVersion`) or a post-2.3.0 feature sets `requireExplicitVersion: true` while `current === null`, the web app emits a one-time-per-session `p2p:bridge-outdated` event and shows a native toast (`"Update the app for this feature."`) if `showToast` is available.

## Method Inventory

### Present in APK 2.3.0 (`assets/p2p_inject.js` inspection)

| Method | Signature | Notes |
|---|---|---|
| `showToast` | `(message: string) => void` | Displays a native Android toast. |
| `copyText` | `(text: string) => void` | Copies text to the system clipboard. |
| `stringify` | `(value: unknown) => string` | Safe serialization helper in the bridge. |
| `share` | `(payload: unknown) => void` | Opens the Android share sheet. |
| `setSystemBarColor` | `(color: string) => void` | Tints status/navigation bars (2.2.x+). |
| `setSpeaker` | `(on: boolean) => void` | Routes call audio to speaker/earpiece. |
| `setSpeakerAuto` | `(on: boolean) => void` | Toggles automatic speaker routing. |
| `shouldAutoSpeaker` | `() => boolean` | Returns whether speaker should auto-enable for calls. |
| `saveIdentityKeys` | `(keys: string) => void` | Persists identity keys natively (review with `R56-05` backup rules). |
| `openExternal` | `(url: string) => void` | Opens URL outside the WebView. |
| `haptic` | `(style: 'light' \| 'medium') => void` | Triggers native haptic feedback. |
| `transferPing` | `() => void` | Keeps transfer service alive during active uploads/downloads. |
| `splashReady` | `() => void` | Dismisses the native splash screen once the web app paints. |
| `isCallDebug` | `() => boolean` | Returns whether call diagnostics are enabled. |
| `callDiag` | `(msg: string) => void` | Writes call diagnostic lines. |
| `callAudioKick` | `() => void` | Recovers stalled WebView call audio routing. |
| `blobBegin` | `(...args) => unknown` | Starts chunked native blob transfer (`blobMap` capped at 400 entries, 120 s TTL). |
| `blobChunk` | `(...args) => unknown` | Sends a chunk of an active native blob transfer. |
| `blobEnd` | `(...args) => unknown` | Finalizes a native blob transfer. |
| `blobAbort` | `(...args) => unknown` | Aborts and releases a native blob transfer. |

### Referenced by Web App (`src/lib/nativeAndroid.ts`, `CallContext.tsx`, `booksStandalone.ts`, `immersiveReading.ts`, `main.tsx`)

| Method | Signature | Added / Notes |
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

### Pending for Next APK Release

| Method / Field | Signature | Purpose |
|---|---|---|
| `bridgeVersion` | `number` | Integer bridge contract version starting at `1`. |

## Native → Web Event (`p2p:native`)

Dispatched on `window` as `CustomEvent<{ type?: string; action?: string; event?: string; url?: string } | string>`:

- `ready`: triggers `nativeRegisterPush()`.
- `foreground`: invokes `onForeground()`.
- `navigate` / `push`: invokes `onOpenUrl(detail.url)`.
- `back`: delegates to `handleNativeBack()` with `window.P2PNative.exitApp` fallback.

## Rules for Adding New Bridge Methods

1. Never assume a new method exists; guard every call with `typeof window.P2PNative?.method === 'function'`.
2. Bump `bridgeVersion` in the APK's `assets/p2p_inject.js` and add the entry to this document.
3. Call `checkBridgeVersion(requiredVersion, { requireExplicitVersion: true, feature: '...' })` in the web app before relying on a post-2.3.0 capability.
