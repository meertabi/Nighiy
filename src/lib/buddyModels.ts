import { useEffect, useState } from 'react';
import { apiRequest } from './api.ts';
import type { BuddyAnimConfig } from './mate/mateClips.ts';

/**
 * Client side of the P2P Buddy model catalog.
 * Nezuko (/buddy/neziko.glb) is the free default for everyone. Extra models are unlocked
 * with public redeem codes (Settings → Buddy Model) and their .glb is only downloaded
 * when the user actually selects that model.
 */

export const DEFAULT_BUDDY_MODEL_ID = 'neziko';
export const DEFAULT_BUDDY_MODEL_URL = '/buddy/neziko.glb';

export interface BuddyModelItem {
  id: string;
  name: string;
  description: string;
  url: string;
  sizeBytes: number;
  isDefault: boolean;
  isFree: boolean;
  unlocked: boolean;
  /** Display size set by the admin (1 = default). */
  scale?: number;
  /** The admin's animation settings for this model (walk / run / sit clips, mode per animation). */
  animConfig?: BuddyAnimConfig;
}

export interface BuddyModelsState {
  models: BuddyModelItem[];
  selectedId: string;
  /** Animations the admin shared with every model ('' = none). */
  sharedClipsUrl?: string;
}

export interface RedeemResult extends BuddyModelsState {
  unlockedIds: string[];
  message: string;
}

interface SelectedModel {
  id: string;
  url: string;
  name: string;
  scale: number;
  animConfig?: BuddyAnimConfig;
  sharedClipsUrl?: string;
}

function safeConfig(v: unknown): BuddyAnimConfig {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as BuddyAnimConfig) : {};
}
function safeSharedUrl(v: unknown): string {
  return typeof v === 'string' && v.startsWith('/buddy/shared-clips.json') ? v : '';
}

function safeScale(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(1.8, Math.max(0.6, n)) : 1;
}

const STORAGE_KEY = 'p2p_buddy_model_v1';
const DEFAULT_SELECTED: SelectedModel = { id: DEFAULT_BUDDY_MODEL_ID, url: DEFAULT_BUDDY_MODEL_URL, name: 'Nezuko', scale: 1 };

const listeners = new Set<(m: SelectedModel) => void>();
let current: SelectedModel = loadSelected();
let syncedOnce = false;

function loadSelected(): SelectedModel {
  if (typeof window === 'undefined') return DEFAULT_SELECTED;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SELECTED;
    const parsed = JSON.parse(raw) as Partial<SelectedModel>;
    if (
      typeof parsed.id === 'string' &&
      typeof parsed.url === 'string' &&
      (parsed.url === DEFAULT_BUDDY_MODEL_URL || parsed.url.startsWith('/buddy/models/'))
    ) {
      return {
        id: parsed.id,
        url: parsed.url,
        name: typeof parsed.name === 'string' ? parsed.name : '',
        scale: safeScale(parsed.scale),
        animConfig: safeConfig(parsed.animConfig),
        sharedClipsUrl: safeSharedUrl(parsed.sharedClipsUrl),
      };
    }
  } catch {
    // ignore
  }
  return DEFAULT_SELECTED;
}

function setSelected(next: SelectedModel): void {
  if (
    next.id === current.id &&
    next.url === current.url &&
    next.scale === current.scale &&
    next.name === current.name &&
    JSON.stringify(next.animConfig || {}) === JSON.stringify(current.animConfig || {}) &&
    (next.sharedClipsUrl || '') === (current.sharedClipsUrl || '')
  ) {
    return;
  }
  current = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
  listeners.forEach((fn) => fn(next));
}

/** Applies a server state (selected model must be unlocked, otherwise falls back to Nezuko). */
export function applyBuddyModelsState(state: BuddyModelsState): void {
  const sel = state.models.find((m) => m.id === state.selectedId && m.unlocked);
  const sharedClipsUrl = safeSharedUrl(state.sharedClipsUrl);
  setSelected(
    sel
      ? {
          id: sel.id,
          url: sel.url,
          name: sel.name,
          scale: safeScale(sel.scale),
          animConfig: safeConfig(sel.animConfig),
          sharedClipsUrl,
        }
      : { ...DEFAULT_SELECTED, sharedClipsUrl }
  );
}

export async function fetchBuddyModels(): Promise<BuddyModelsState> {
  const state = await apiRequest<BuddyModelsState>('/buddy/models/me');
  applyBuddyModelsState(state);
  return state;
}

export async function redeemBuddyModelCode(code: string): Promise<RedeemResult> {
  const res = await apiRequest<RedeemResult>('/buddy/models/redeem', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
  applyBuddyModelsState(res);
  return res;
}

export async function selectBuddyModel(modelId: string): Promise<BuddyModelsState> {
  const res = await apiRequest<BuddyModelsState>('/buddy/models/select', {
    method: 'POST',
    body: JSON.stringify({ modelId }),
  });
  applyBuddyModelsState(res);
  return res;
}

let lastSyncAt = 0;
let resyncInstalled = false;
/**
 * Admin changes (animation settings, shared animations, model size…) reach open apps without a
 * restart: re-sync when the app comes back to the foreground (at most once a minute) and every
 * 10 minutes while it stays open.
 */
function installBuddyResync(): void {
  if (resyncInstalled || typeof window === 'undefined') return;
  resyncInstalled = true;
  const maybeSync = (minGapMs: number) => {
    if (document.visibilityState !== 'visible' || Date.now() - lastSyncAt < minGapMs) return;
    lastSyncAt = Date.now();
    void fetchBuddyModels().catch(() => undefined);
  };
  document.addEventListener('visibilitychange', () => maybeSync(60_000));
  window.addEventListener('focus', () => maybeSync(60_000));
  window.setInterval(() => maybeSync(9 * 60_000), 10 * 60_000);
}

/** Selected model URL for the 3D buddy. Syncs with the server after login and when the app is reopened. */
export function useSelectedBuddyModelUrl(enabled = true): string {
  const [url, setUrl] = useState<string>(current.url);
  useEffect(() => {
    const fn = (m: SelectedModel) => setUrl(m.url);
    listeners.add(fn);
    setUrl(current.url);
    if (enabled && !syncedOnce) {
      syncedOnce = true;
      // Idle-time sync so it never competes with first paint.
      const run = () => {
        lastSyncAt = Date.now();
        void fetchBuddyModels()
          .then(() => installBuddyResync())
          .catch(() => {
            syncedOnce = false;
          });
      };
      const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
        .requestIdleCallback;
      if (typeof ric === 'function') ric(run, { timeout: 4000 });
      else window.setTimeout(run, 1500);
    }
    return () => {
      listeners.delete(fn);
    };
  }, [enabled]);
  return url;
}

/** Display name of the selected buddy model (for the Settings row). */
export function useSelectedBuddyModelName(): string {
  const [name, setName] = useState<string>(current.name || 'Nezuko');
  useEffect(() => {
    const fn = (m: SelectedModel) => setName(m.name || 'Nezuko');
    listeners.add(fn);
    setName(current.name || 'Nezuko');
    return () => {
      listeners.delete(fn);
    };
  }, []);
  return name;
}

/** Display size of the selected buddy model (admin setting, 1 = default). */
export function useSelectedBuddyModelScale(): number {
  const [scale, setScale] = useState<number>(current.scale || 1);
  useEffect(() => {
    const fn = (m: SelectedModel) => setScale(m.scale || 1);
    listeners.add(fn);
    setScale(current.scale || 1);
    return () => {
      listeners.delete(fn);
    };
  }, []);
  return scale;
}

const EMPTY_CONFIG: BuddyAnimConfig = {};

/** Animation settings of the selected model (admin) + the animations shared with every model. */
export function useSelectedBuddyEmoteSettings(): { animConfig: BuddyAnimConfig; sharedClipsUrl: string } {
  const pick = (m: SelectedModel) => ({ animConfig: m.animConfig || EMPTY_CONFIG, sharedClipsUrl: m.sharedClipsUrl || '' });
  const [v, setV] = useState(() => pick(current));
  useEffect(() => {
    const fn = (m: SelectedModel) => setV(pick(m));
    listeners.add(fn);
    setV(pick(current));
    return () => {
      listeners.delete(fn);
    };
  }, []);
  return v;
}

export function formatModelSize(bytes: number): string {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
