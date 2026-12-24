import { getAuthToken } from './api.ts';
import { handleNativeBack } from './navigation.ts';
import { nativeBridgeVersion, REQUIRED_BRIDGE_VERSION } from './nativeBridge.ts';

export const MIN_BRIDGE_VERSION = REQUIRED_BRIDGE_VERSION;

export interface P2PNativeBridge {
  /** Monotonic integer added in APK 2.3.1 (BRIDGE_VERSION = 2) to guard against version skew. */
  bridgeVersion?: number | (() => number);
  isNativeApp?: () => string;
  getFcmToken?: () => string | null | undefined;
  getVersion?: () => string | null | undefined;
  unregisterPush?: () => void;
  setCallAudioMode?: (active: boolean) => void;
  setSpeaker?: (on: boolean) => void;
  setSpeakerAuto?: (on: boolean) => void;
  shouldAutoSpeaker?: () => boolean;
  micCheck?: () => string;
  requestPersistentStorage?: () => void;
  exitApp?: () => void;
  showToast?: (message: string) => void;
  copyText?: (text: string) => void;
  stringify?: (value: unknown) => string;
  share?: (payload: unknown) => void;
  saveIdentityKeys?: (keys: string) => void;
  openExternal?: (url: string) => void;
  transferPing?: () => void;
  splashReady?: () => void;
  isCallDebug?: () => boolean;
  callDiag?: (msg: string) => void;
  callAudioKick?: () => void;
  blobBegin?: (...args: unknown[]) => unknown;
  blobChunk?: (...args: unknown[]) => unknown;
  blobEnd?: (...args: unknown[]) => unknown;
  blobAbort?: (...args: unknown[]) => unknown;
  /** 2.1.6+: pin a "P2P Books" icon on the home screen ('requested' | 'exists' | 'unsupported' | 'error'). */
  addBooksShortcut?: () => string;
  /** Existing in APK 2.2.x: tint Android status/navigation bars to match current surface. */
  setSystemBarColor?: (color: string) => void;
  /** Hide/restore Android system navigation & status bars while reading in P2P Books. */
  setImmersiveMode?: (enabled: boolean) => void;
  setReadingImmersive?: (enabled: boolean) => void;
  setImmersive?: (enabled: boolean) => void;
  setSystemBarsHidden?: (hidden: boolean) => void;
  setNavigationBarHidden?: (hidden: boolean) => void;
  setFullscreen?: (enabled: boolean) => void;
  /** Optional native haptic tick ('light' | 'medium') for touch feedback. */
  haptic?: (style: 'light' | 'medium') => void;
}

const BRIDGE_WARN_SESSION_KEY = 'p2p:bridge-version-warned';

export function getBridgeVersion(): number | null {
  const v = nativeBridgeVersion();
  return v > 0 ? v : null;
}

/**
 * Checks whether the installed Android APK bridge meets `minVersion`.
 * APK 2.3.0 predates `bridgeVersion` (reports 0 / missing), so callers requiring a
 * post-2.3.0 feature can pass `requireExplicitVersion: true`.
 * Emits a one-time-per-session event (`p2p:bridge-outdated`) instead of spamming users.
 */
export function checkBridgeVersion(
  minVersion: number = REQUIRED_BRIDGE_VERSION,
  options: { requireExplicitVersion?: boolean; feature?: string } = {}
): boolean {
  if (typeof window === 'undefined' || !isNativeAndroid()) return true;
  const current = getBridgeVersion();
  const isOutdated =
    current !== null
      ? current < minVersion
      : Boolean(options.requireExplicitVersion);

  if (!isOutdated) return true;

  try {
    const alreadyWarned = sessionStorage.getItem(BRIDGE_WARN_SESSION_KEY) === '1';
    if (!alreadyWarned) {
      sessionStorage.setItem(BRIDGE_WARN_SESSION_KEY, '1');
      window.dispatchEvent(
        new CustomEvent('p2p:bridge-outdated', {
          detail: {
            currentVersion: current,
            requiredVersion: minVersion,
            feature: options.feature,
          },
        })
      );
      if (typeof window.P2PNative?.showToast === 'function') {
        window.P2PNative.showToast('Update the app to use this feature.');
      }
    }
  } catch {
    // Ignore storage/toast errors in restricted WebViews
  }
  return false;
}

export interface NativeAndroidEventDetail {
  type?: string;
  action?: string;
  event?: string;
  url?: string;
}

export interface NativeAndroidBridgeOptions {
  onForeground?: () => void;
  onOpenUrl?: (url: string) => void;
}

declare global {
  interface Window {
    P2PNative?: P2PNativeBridge;
  }
}

export function isNativeAndroid(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.P2PNative?.isNativeApp?.() === 'true';
  } catch {
    return false;
  }
}

export function haptic(style: 'light' | 'medium' = 'light'): void {
  if (typeof window === 'undefined') return;
  try {
    if (typeof window.P2PNative?.haptic === 'function') {
      window.P2PNative.haptic(style);
      return;
    }
  } catch {
    // Fall back to Vibration API
  }
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(style === 'medium' ? 18 : 10);
    }
  } catch {
    // Ignore unsupported haptics
  }
}

function buildPushHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
  };
  try {
    const authToken = getAuthToken();
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }
  } catch {
    // Ignore
  }
  return headers;
}

export async function nativeRegisterPush(): Promise<boolean> {
  if (typeof window === 'undefined' || !isNativeAndroid()) return false;

  let fcmToken = '';
  let appVersion: string | undefined;
  try {
    const rawToken = window.P2PNative?.getFcmToken?.();
    if (typeof rawToken === 'string') {
      fcmToken = rawToken.trim();
    }
    const rawVersion = window.P2PNative?.getVersion?.();
    if (typeof rawVersion === 'string' && rawVersion.trim()) {
      appVersion = rawVersion.trim();
    }
  } catch {
    return false;
  }

  if (!fcmToken) {
    return false;
  }

  try {
    const res = await fetch('/api/push/fcm/register', {
      method: 'POST',
      credentials: 'include',
      headers: buildPushHeaders(),
      body: JSON.stringify({
        fcmToken,
        packageName: 'com.p2pchats.app',
        platform: 'android',
        appVersion,
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function nativeUnregisterPush(): Promise<void> {
  if (typeof window === 'undefined' || !isNativeAndroid()) return;

  let fcmToken = '';
  try {
    const rawToken = window.P2PNative?.getFcmToken?.();
    if (typeof rawToken === 'string') {
      fcmToken = rawToken.trim();
    }
  } catch {
    // Ignore
  }

  try {
    await fetch('/api/push/fcm/unregister', {
      method: 'POST',
      credentials: 'include',
      headers: buildPushHeaders(),
      body: JSON.stringify({ fcmToken }),
    });
  } catch {
    // Ignore network errors on unregister
  }

  try {
    window.P2PNative?.unregisterPush?.();
  } catch {
    // Ignore native bridge error
  }
}

export function initNativeAndroidBridge({
  onForeground,
  onOpenUrl,
}: NativeAndroidBridgeOptions = {}): () => void {
  if (typeof window === 'undefined' || !isNativeAndroid()) {
    return () => {};
  }

  const handleNativeEvent = (event: Event) => {
    const customEvent = event as CustomEvent<NativeAndroidEventDetail | string | undefined>;
    const rawDetail = customEvent.detail;
    const detail: NativeAndroidEventDetail =
      typeof rawDetail === 'string' ? { type: rawDetail } : rawDetail || {};
    const eventType = detail.type ?? detail.action ?? detail.event;

    switch (eventType) {
      case 'ready':
        void nativeRegisterPush();
        break;
      case 'foreground':
        onForeground?.();
        break;
      case 'navigate':
      case 'push':
        if (typeof detail.url === 'string' && detail.url.trim()) {
          onOpenUrl?.(detail.url.trim());
        }
        break;
      case 'back':
        handleNativeBack(
          typeof window.P2PNative?.exitApp === 'function'
            ? () => window.P2PNative?.exitApp?.()
            : undefined
        );
        break;
      default:
        break;
    }
  };

  window.addEventListener('p2p:native', handleNativeEvent);
  return () => {
    window.removeEventListener('p2p:native', handleNativeEvent);
  };
}
