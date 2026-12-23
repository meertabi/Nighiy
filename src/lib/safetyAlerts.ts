/**
 * R54 Task 3 — Safety number change detection & verification state.
 * Never modifies crypto.ts; reads public JWK fingerprints and records last-seen state locally.
 */
const STORAGE_KEY = 'p2p_safety_keys_v1';

const SAFETY_EMOJIS = [
  '🔐', '🛡️', '🌿', '⭐', '🔥', '🌊', '🦋', '🌙',
  '☀️', '🍀', '🎯', '💎', '🎵', '🧭', '🕊️', '🔥',
  '🌺', '⚡', '🏔️', '🦁', '🐬', '🌸', '🎨', '📚',
  '🚀', '🌈', '🦉', '🍉', '🔔', '🧩', '🪐', '✨',
];

export interface SafetyRecord {
  lastSeenFingerprint: string;
  previousFingerprint?: string;
  changed: boolean;
  changedAt?: string;
  verifiedFingerprint?: string;
  verifiedAt?: string;
}

type SafetyStore = Record<string, SafetyRecord>;

function readStore(): SafetyStore {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as SafetyStore) : {};
  } catch {
    return {};
  }
}

function writeStore(store: SafetyStore): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // ignore storage errors
  }
}

/** Deterministic lightweight fingerprint string from a JWK public key (no private data). */
export function fingerprintPublicKeyJwk(jwk: JsonWebKey | null | undefined): string {
  if (!jwk || typeof jwk !== 'object') return '';
  const canonical = `${jwk.kty || ''}:${jwk.crv || ''}:${jwk.x || ''}:${jwk.y || ''}`;
  if (canonical === ':::') return '';
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < canonical.length; i += 1) {
    const c = canonical.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}:${canonical.slice(-16)}`;
}

function recordKey(userId: string, peerId: string): string {
  return `${userId}::${peerId}`;
}

export function observePeerIdentityKey(
  userId: string,
  peerId: string,
  pubKey: JsonWebKey | null | undefined,
  options?: { isSelfOwnedDevice?: boolean }
): SafetyRecord | null {
  if (!userId || !peerId) return null;
  const fp = fingerprintPublicKeyJwk(pubKey);
  if (!fp) return null;

  const store = readStore();
  const key = recordKey(userId, peerId);
  const existing = store[key];

  if (!existing) {
    const rec: SafetyRecord = {
      lastSeenFingerprint: fp,
      changed: false,
    };
    store[key] = rec;
    writeStore(store);
    return rec;
  }

  if (existing.lastSeenFingerprint === fp) {
    return existing;
  }

  // Self-owned multi-device rotations are expected — update silently without alarm.
  if (options?.isSelfOwnedDevice) {
    const updated: SafetyRecord = {
      ...existing,
      lastSeenFingerprint: fp,
      previousFingerprint: existing.lastSeenFingerprint,
      changed: false,
    };
    store[key] = updated;
    writeStore(store);
    return updated;
  }

  const updated: SafetyRecord = {
    ...existing,
    previousFingerprint: existing.lastSeenFingerprint,
    lastSeenFingerprint: fp,
    changed: true,
    changedAt: new Date().toISOString(),
  };
  store[key] = updated;
  writeStore(store);
  return updated;
}

export function getSafetyRecord(userId: string, peerId: string): SafetyRecord | null {
  if (!userId || !peerId) return null;
  const store = readStore();
  return store[recordKey(userId, peerId)] || null;
}

export function markPeerVerified(
  userId: string,
  peerId: string,
  pubKey: JsonWebKey | null | undefined
): SafetyRecord | null {
  if (!userId || !peerId) return null;
  const fp = fingerprintPublicKeyJwk(pubKey);
  const store = readStore();
  const key = recordKey(userId, peerId);
  const now = new Date().toISOString();
  const existing = store[key];
  const updated: SafetyRecord = {
    lastSeenFingerprint: fp || existing?.lastSeenFingerprint || '',
    previousFingerprint: existing?.previousFingerprint,
    changed: false,
    verifiedFingerprint: fp || existing?.lastSeenFingerprint || '',
    verifiedAt: now,
  };
  store[key] = updated;
  writeStore(store);
  return updated;
}

/** Deterministic 12-emoji safety grid derived from two fingerprints (easier than reading 60 digits). */
export function buildSafetyEmojiGrid(aFp: string, bFp: string): string[] {
  const combined = [aFp, bFp].sort().join('|');
  const emojis: string[] = [];
  let h = 0x811c9dc5;
  for (let i = 0; i < 12; i += 1) {
    for (let j = 0; j < combined.length; j += 1) {
      h = Math.imul(h ^ (combined.charCodeAt(j) + i * 31), 0x01000193) >>> 0;
    }
    emojis.push(SAFETY_EMOJIS[h % SAFETY_EMOJIS.length]);
  }
  return emojis;
}

/** Generates a 13x13 deterministic SVG matrix representation for visual QR-style comparison. */
export function buildSafetyMatrix(aFp: string, bFp: string): boolean[][] {
  const combined = [aFp, bFp].sort().join('|');
  const size = 13;
  const grid: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  let h = 2166136261;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      const ch = combined.charCodeAt((r * size + c) % Math.max(1, combined.length)) || 42;
      h = Math.imul(h ^ (ch + r * 17 + c * 7), 16777619) >>> 0;
      const isCorner = (r < 3 && c < 3) || (r < 3 && c >= size - 3) || (r >= size - 3 && c < 3);
      grid[r][c] = isCorner || (h & 1) === 1;
    }
  }
  return grid;
}
