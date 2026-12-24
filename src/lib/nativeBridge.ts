export const REQUIRED_BRIDGE_VERSION = 2;

type BridgeWindow = {
  __P2P_BRIDGE_VERSION__?: number;
  P2PNative?: {
    bridgeVersion?: number | (() => number);
  };
};

export function hasNativeBridge(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return Boolean((window as unknown as BridgeWindow).P2PNative);
  } catch {
    return false;
  }
}

export function nativeBridgeVersion(): number {
  if (typeof window === 'undefined') return 0;
  try {
    const w = window as unknown as BridgeWindow;
    if (typeof w.__P2P_BRIDGE_VERSION__ === 'number' && Number.isFinite(w.__P2P_BRIDGE_VERSION__)) {
      return w.__P2P_BRIDGE_VERSION__;
    }
    const raw = w.P2PNative?.bridgeVersion;
    if (typeof raw === 'function') {
      const v = raw();
      return typeof v === 'number' && Number.isFinite(v) ? v : 0;
    }
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
  } catch {
    return 0;
  }
}

export function isNativeBridgeOutdated(requiredVersion: number = REQUIRED_BRIDGE_VERSION): boolean {
  if (!hasNativeBridge()) return false;
  const v = nativeBridgeVersion();
  // Missing / 0 means pre-versioned APK 2.3.0: stay quiet so existing installs keep working.
  return v > 0 && v < requiredVersion;
}
