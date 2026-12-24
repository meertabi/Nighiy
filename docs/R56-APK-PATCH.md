# R56 — APK-only patch (R56-05 + R56-06)

The web workspace does not contain `p2p-android/`, so these two items cannot be applied there.
This file is the exact patch for whoever builds the APK.

Verified against `p2p-v2.3.0.apk`: package `com.p2pchats.app`, versionCode 23, minSdk 24, targetSdk 35,
signed v2+v3, `allowBackup="true"`, `usesCleartextTraffic="false"`, `networkSecurityConfig` present,
and only one asset (`p2p_inject.js`).

---

## R56-05 — Backup rules

The app stores the session token, the message cache (WebView IndexedDB/localStorage) and the identity
keys. With `allowBackup="true"` those can leave the device through cloud backup or `adb backup`.

### Option A (recommended) — turn backup off

`app/src/main/AndroidManifest.xml`:

```xml
<application
    android:allowBackup="false"
    android:fullBackupContent="false"
    android:dataExtractionRules="@xml/data_extraction_rules"
    ... >
```

Keep `dataExtractionRules` pointing at the file below even when backup is off: some OEMs and the
Android 12+ device-transfer path still read it.

### Option B — keep backup, exclude secrets

`app/src/main/res/xml/data_extraction_rules.xml` (Android 12+):

```xml
<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
    <cloud-backup>
        <exclude domain="sharedpref" path="." />
        <exclude domain="database" path="." />
        <exclude domain="file" path="app_webview" />
        <exclude domain="file" path="databases" />
    </cloud-backup>
    <device-transfer>
        <exclude domain="sharedpref" path="." />
        <exclude domain="database" path="." />
        <exclude domain="file" path="app_webview" />
    </device-transfer>
</data-extraction-rules>
```

`app/src/main/res/xml/backup_rules.xml` (Android 11 and lower):

```xml
<?xml version="1.0" encoding="utf-8"?>
<full-backup-content>
    <exclude domain="sharedpref" path="." />
    <exclude domain="database" path="." />
    <exclude domain="file" path="app_webview" />
    <exclude domain="file" path="databases" />
</full-backup-content>
```

Manifest for Option B:

```xml
<application
    android:allowBackup="true"
    android:fullBackupContent="@xml/backup_rules"
    android:dataExtractionRules="@xml/data_extraction_rules"
    ... >
```

### Also confirm where the keys live

`saveIdentityKeys` is called over the bridge. If the keys are written to plain `SharedPreferences`,
move them to `EncryptedSharedPreferences` (androidx.security-crypto) or the Keystore. If they are
already there, say so in `docs/ANDROID-BRIDGE.md` so nobody re-opens this.

### Verify

```bash
adb backup -f /tmp/nighiy.ab com.p2pchats.app
# then inspect: no identity keys, no message DB, no app_webview
```

On Android 12+, check `Settings → Google → Backup` after a backup run, or use
`adb shell bmgr backupnow com.p2pchats.app`.

---

## R56-06 — Bridge version handshake

The APK ships a frozen `assets/p2p_inject.js`. If the web app calls a bridge method that an installed
APK does not have, the call silently no-ops. Fix it with an explicit version.

### 1. Kotlin — expose the version

In the class annotated with `@JavascriptInterface` (exposed as `P2PNative`):

```kotlin
companion object {
    // Bump whenever a method is ADDED or its contract CHANGES. Never reuse a number.
    const val BRIDGE_VERSION = 2
}

@JavascriptInterface
fun bridgeVersion(): Int = BRIDGE_VERSION
```

### 2. `assets/p2p_inject.js` — publish it on the window

Add near the top, right after `if (!N) return;`:

```js
  window.__P2P_BRIDGE_VERSION__ = safe(function () { return N.bridgeVersion(); }) || 0;
```

Also fix the stale header comment: the APK loads `https://p2p.publicvm.com`, not
`https://p2pchats.ai.studio`.

### 3. Web app — check it once at startup

`src/lib/nativeBridge.ts` (new, ~30 lines):

```ts
export const REQUIRED_BRIDGE_VERSION = 2;

export function nativeBridgeVersion(): number {
  const v = (window as unknown as { __P2P_BRIDGE_VERSION__?: number }).__P2P_BRIDGE_VERSION__;
  return typeof v === 'number' ? v : 0;
}

export function isNativeBridgeOutdated(): boolean {
  const v = nativeBridgeVersion();
  return v > 0 && v < REQUIRED_BRIDGE_VERSION;
}
```

Call `isNativeBridgeOutdated()` once on startup (native builds only — check for `window.P2PNative`)
and show a single dismissible notice: "Update the app to use this feature."

### 4. Document the contract

`docs/ANDROID-BRIDGE.md` must list every method with the bridge version it was added in:

| Method | Since |
|---|---|
| `showToast`, `copyText`, `stringify`, `share`, `openExternal`, `haptic` | 1 |
| `setSystemBarColor`, `setSpeaker`, `setSpeakerAuto`, `shouldAutoSpeaker` | 1 |
| `saveIdentityKeys` | 1 |
| `transferPing`, `splashReady` | 1 |
| `isCallDebug`, `callDiag`, `callAudioKick` | 1 |
| `blobBegin`, `blobChunk`, `blobEnd`, `blobAbort` | 1 |
| `bridgeVersion` | 2 |

### Verify

- Build with `BRIDGE_VERSION = 1`, install, open the web app → the outdated notice appears.
- Build with `BRIDGE_VERSION = 2` → no notice, everything works.

---

## Sequencing

1. Apply R56-05 and R56-06 together — both need one APK rebuild.
2. Bump `versionCode` to 24 and `versionName` to `2.3.1`.
3. Install over 2.3.0 and confirm the upgrade keeps the session and the library.
4. Only then publish; the old APK stays functional because the web app treats a missing
   `bridgeVersion` as "1" and shows nothing.
