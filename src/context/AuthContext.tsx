import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type {
  EncryptedMessage,
  PlatformPublicStatus,
  PrivacySettings,
  ThemeMode,
  UserProfile,
} from '../types/index.ts';
import { ApiError, apiRequest, getAuthToken, setAuthToken } from '../lib/api.ts';
import { resetBuddyModelsState, syncBuddyModelsNow } from '../lib/buddyModels.ts';
import { isReadingPaused, onReadingModeChange } from '../lib/books/readingMode.ts';
import { isNativeBooksWindow } from '../lib/books/booksStandalone.ts';
import {
  clearCryptoSessionCaches,
  clearDeviceKeyHistory,
  clearDeviceKeys,
  clearMemoryCryptoCaches,
  ensureIdentityKeys,
  exportEncryptedKeyBackup,
  generateIdentityKeyPair,
  loadDeviceKeyHistory,
  loadDeviceKeys,
  restoreEncryptedKeyBackup,
  saveDeviceKeyHistory,
  saveDeviceKeys,
  type StoredIdentityKeys,
} from '../lib/crypto.ts';
import {
  getSavedAccountEntry,
  listSavedAccounts,
  removeSavedAccount,
  upsertSavedAccount,
  type SavedAccountSummary,
} from '../lib/accountStore.ts';
import { MeteredRealtimeClient } from '../lib/meteredRealtime.ts';
import {
  ensureWebPushSubscribed,
  getNotificationPermission,
  isNotificationSoundEnabled,
  syncPushSoundPreferenceToSw,
  unsubscribeWebPush,
} from '../lib/notifications.ts';
import { clearAllOfflineDataForUser } from '../lib/offlineStore.ts';
import { nativeRegisterPush, nativeUnregisterPush } from '../lib/nativeAndroid.ts';
import { clearShellCache, readShellCache, writeShellCache } from '../lib/shellCache.ts';
import { isThemeExplicit, pushThemeToServer, useTheme } from './ThemeContext.tsx';
import { handleOwnKeyRelayRequest } from '../lib/ownKeyRelay.ts';

export type WsEventHandler = (event: string, data: Record<string, unknown>) => void;

interface AuthContextValue {
  user: UserProfile | null;
  settings: PrivacySettings | null;
  identityKeys: StoredIdentityKeys | null;
  keyHistory: StoredIdentityKeys[];
  platformStatus: PlatformPublicStatus | null;
  initializing: boolean;
  loading: boolean;
  wsConnected: boolean;
  realtimeMode: 'websocket' | 'metered';
  realtimeTransport: 'websocket' | 'metered';
  meteredConnected: boolean;
  realtimeFallbackReason: string | null;
  registerAccount: (payload: {
    username: string;
    displayName: string;
    password: string;
    confirmPassword: string;
    contactEmail?: string;
    turnstileToken?: string;
  }) => Promise<void>;
  loginAccount: (payload: { username: string; password: string }) => Promise<void>;
  logoutAccount: () => Promise<void>;
  savedAccounts: SavedAccountSummary[];
  switchAccount: (userId: string) => Promise<void>;
  removeSavedAccountEntry: (userId: string) => void;
  refreshSession: () => Promise<void>;
  refreshPlatformStatus: () => Promise<void>;
  refreshRealtimeTransport: () => Promise<void>;
  updateLocalKeys: (keys: StoredIdentityKeys) => void;
  sendWsEvent: (event: string, data: Record<string, unknown>) => void;
  sendRealtimeTyping: (conversationId: string, isTyping: boolean) => boolean;
  sendRealtimeEncryptedMessage: (msg: EncryptedMessage) => boolean;
  syncRealtimeConversations: (conversationIds: string[]) => void;
  subscribeWs: (handler: WsEventHandler) => () => void;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  settings: null,
  identityKeys: null,
  keyHistory: [],
  platformStatus: null,
  initializing: true,
  loading: false,
  wsConnected: false,
  realtimeMode: 'websocket',
  realtimeTransport: 'websocket',
  meteredConnected: false,
  realtimeFallbackReason: null,
  registerAccount: async () => {},
  loginAccount: async () => {},
  logoutAccount: async () => {},
  savedAccounts: [],
  switchAccount: async () => {},
  removeSavedAccountEntry: () => {},
  refreshSession: async () => {},
  refreshPlatformStatus: async () => {},
  refreshRealtimeTransport: async () => {},
  updateLocalKeys: () => {},
  sendWsEvent: () => {},
  sendRealtimeTyping: () => false,
  sendRealtimeEncryptedMessage: () => false,
  syncRealtimeConversations: () => {},
  subscribeWs: () => () => {},
});

function readLocalThemePreference(): ThemeMode | null {
  try {
    const val = localStorage.getItem('p2p_theme');
    return val === 'dark' || val === 'light' ? val : null;
  } catch {
    return null;
  }
}

function isThemeDirty(): boolean {
  try {
    return localStorage.getItem('p2p_theme_dirty') === '1';
  } catch {
    return false;
  }
}

function clearThemeDirty(): void {
  try {
    localStorage.removeItem('p2p_theme_dirty');
  } catch {
    // Ignore
  }
}

function setLoggedInHint(active: boolean): void {
  try {
    if (active) {
      localStorage.setItem('p2p_logged_in_hint', '1');
    } else {
      localStorage.removeItem('p2p_logged_in_hint');
    }
  } catch {
    // Ignore
  }
}

function hasPendingHintWithoutCache(): boolean {
  try {
    return (
      localStorage.getItem('p2p_logged_in_hint') === '1' &&
      localStorage.getItem('p2p_explicit_logout') !== '1'
    );
  } catch {
    return false;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const initialShellRef = useRef(readShellCache());

  const [user, setUser] = useState<UserProfile | null>(
    () => initialShellRef.current?.user ?? null
  );
  const [settings, setSettings] = useState<PrivacySettings | null>(
    () => initialShellRef.current?.settings ?? null
  );
  const [identityKeys, setIdentityKeys] = useState<StoredIdentityKeys | null>(null);
  const [keyHistory, setKeyHistory] = useState<StoredIdentityKeys[]>([]);
  const identityKeysRef = useRef<StoredIdentityKeys | null>(identityKeys);
  identityKeysRef.current = identityKeys;
  const keyHistoryRef = useRef<StoredIdentityKeys[]>(keyHistory);
  keyHistoryRef.current = keyHistory;
  const [platformStatus, setPlatformStatus] = useState<PlatformPublicStatus | null>(
    () => initialShellRef.current?.platformStatus ?? null
  );
  // Instant 0ms shell render whenever safe shell cache exists; only wait when login hint exists with zero cache
  const [initializing, setInitializing] = useState<boolean>(() =>
    initialShellRef.current?.user ? false : hasPendingHintWithoutCache()
  );
  const [loading, setLoading] = useState<boolean>(false);
  const [savedAccounts, setSavedAccounts] = useState<SavedAccountSummary[]>(() =>
    listSavedAccounts()
  );
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [meteredConnected, setMeteredConnected] = useState<boolean>(false);
  const [realtimeFallbackReason, setRealtimeFallbackReason] = useState<string | null>(null);
  const { theme, setTheme } = useTheme();

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const wsStabilityTimerRef = useRef<number | null>(null);
  const reconnectAttemptRef = useRef<number>(0);
  const intentionalCloseRef = useRef<boolean>(false);
  /** R44: last time this socket delivered anything (used to detect a half-open socket after resume). */
  const wsLastInboundAtRef = useRef<number>(0);
  const wsProbeTimerRef = useRef<number | null>(null);
  const wsDisplacedRef = useRef<boolean>(false);
  const rateLimitedUntilRef = useRef<number>(0);
  const listenersRef = useRef<Set<WsEventHandler>>(new Set());

  const meteredClientRef = useRef<MeteredRealtimeClient | null>(null);
  const meteredConnectingRef = useRef<boolean>(false);

  const userRef = useRef<UserProfile | null>(user);
  userRef.current = user;
  const cachedUserIdRef = useRef<string | null>(initialShellRef.current?.user?.id ?? null);
  const initializingRef = useRef<boolean>(initializing);
  initializingRef.current = initializing;
  const themeRef = useRef<ThemeMode>(theme);
  themeRef.current = theme;
  const setThemeRef = useRef(setTheme);
  setThemeRef.current = setTheme;

  const realtimeMode: 'websocket' | 'metered' =
    platformStatus?.realtimeMode === 'metered' && meteredConnected ? 'metered' : 'websocket';

  const disconnectMeteredRealtime = useCallback((reason?: string | null) => {
    if (meteredClientRef.current) {
      meteredClientRef.current.destroy();
      meteredClientRef.current = null;
    }
    meteredConnectingRef.current = false;
    setMeteredConnected(false);
    if (reason !== undefined) {
      setRealtimeFallbackReason(reason);
    }
  }, []);

  const refreshPlatformStatus = useCallback(async () => {
    try {
      const status = await apiRequest<PlatformPublicStatus>('/platform/public');
      setPlatformStatus(status);
      writeShellCache({ platformStatus: status });
      if (status.realtimeMode !== 'metered' || status.maintenanceMode) {
        setRealtimeFallbackReason(status.realtimeFallbackReason || 'Default WebSocket active.');
      }
    } catch {
      // Keep last known platform status on transient offline errors
    }
  }, []);

  const vaultSyncedUsersRef = useRef<Set<string>>(new Set());

  const dedupeKeyHistory = useCallback(
    (
      activeFingerprint: string | null | undefined,
      candidates: Array<StoredIdentityKeys | null | undefined>,
      userId: string
    ): StoredIdentityKeys[] => {
      const seen = new Set<string>();
      if (activeFingerprint) seen.add(activeFingerprint);
      const out: StoredIdentityKeys[] = [];
      for (const item of candidates) {
        if (!item || !item.publicKeyJwk || !item.privateKeyJwk || !item.fingerprint) continue;
        if (seen.has(item.fingerprint)) continue;
        seen.add(item.fingerprint);
        out.push({
          userId,
          publicKeyJwk: item.publicKeyJwk,
          privateKeyJwk: item.privateKeyJwk,
          fingerprint: item.fingerprint,
          createdAt: item.createdAt || new Date().toISOString(),
        });
        if (out.length >= 12) break;
      }
      return out;
    },
    []
  );

  const uploadVaultKeys = useCallback(
    async (keys: StoredIdentityKeys, history: StoredIdentityKeys[] = []) => {
      try {
        await apiRequest('/keys/vault', {
          method: 'POST',
          body: JSON.stringify({
            bundle: {
              publicKeyJwk: keys.publicKeyJwk,
              privateKeyJwk: keys.privateKeyJwk,
              fingerprint: keys.fingerprint,
              createdAt: keys.createdAt,
            },
            history: history.map((h) => ({
              publicKeyJwk: h.publicKeyJwk,
              privateKeyJwk: h.privateKeyJwk,
              fingerprint: h.fingerprint,
              createdAt: h.createdAt,
            })),
          }),
        });
        vaultSyncedUsersRef.current.add(keys.userId);
      } catch {
        // Non-blocking vault sync
      }
    },
    []
  );

  const restoreVaultKeys = useCallback(
    async (
      userId: string
    ): Promise<{ bundle: StoredIdentityKeys | null; history: StoredIdentityKeys[] }> => {
      try {
        const vaultRes = await apiRequest<{
          bundle: {
            publicKeyJwk?: JsonWebKey;
            privateKeyJwk?: JsonWebKey;
            fingerprint?: string;
            createdAt?: string;
          } | null;
          history?: Array<{
            publicKeyJwk?: JsonWebKey;
            privateKeyJwk?: JsonWebKey;
            fingerprint?: string;
            createdAt?: string;
          }>;
        }>('/keys/vault');
        const b = vaultRes.bundle;
        const bundle: StoredIdentityKeys | null =
          b?.publicKeyJwk && b?.privateKeyJwk && b?.fingerprint
            ? {
                userId,
                publicKeyJwk: b.publicKeyJwk,
                privateKeyJwk: b.privateKeyJwk,
                fingerprint: b.fingerprint,
                createdAt: b.createdAt || new Date().toISOString(),
              }
            : null;
        const history: StoredIdentityKeys[] = Array.isArray(vaultRes.history)
          ? vaultRes.history
              .filter((h) => h?.publicKeyJwk && h?.privateKeyJwk && h?.fingerprint)
              .map((h) => ({
                userId,
                publicKeyJwk: h.publicKeyJwk!,
                privateKeyJwk: h.privateKeyJwk!,
                fingerprint: h.fingerprint!,
                createdAt: h.createdAt || new Date().toISOString(),
              }))
          : [];
        if (bundle || history.length > 0) {
          vaultSyncedUsersRef.current.add(userId);
        }
        return { bundle, history };
      } catch {
        // Non-fatal; caller falls back to local/passphrase backup
      }
      return { bundle: null, history: [] };
    },
    []
  );

  const reconcileUserKeys = useCallback(
    async (
      userId: string,
      options?: { fallbackPassword?: string; userHasKeyBackup?: boolean }
    ) => {
      const [localPrimary, localHist] = await Promise.all([
        loadDeviceKeys(userId),
        loadDeviceKeyHistory(userId),
      ]);

      const [authPub, vault] = await Promise.all([
        apiRequest<{ publicKeyJwk?: JsonWebKey | null; fingerprint?: string | null }>(`/keys/public/${userId}?optional=1`).catch(
          () => null
        ),
        restoreVaultKeys(userId),
      ]);

      const allKnownKeys = [
        localPrimary,
        vault.bundle,
        ...localHist,
        ...vault.history,
      ].filter((k): k is StoredIdentityKeys => Boolean(k?.publicKeyJwk && k?.privateKeyJwk && k?.fingerprint));

      const authFp = authPub?.fingerprint || null;
      let activeKeys: StoredIdentityKeys | null = null;
      let newlyCreated = false;

      if (authFp) {
        activeKeys =
          allKnownKeys.find((k) => k.fingerprint === authFp) || null;
      }

      if (!activeKeys && options?.fallbackPassword && options?.userHasKeyBackup) {
        try {
          const backup = await apiRequest<{
            encryptedKeyBackup: string;
            salt: string;
            iv: string;
          }>('/keys/backup');
          const restored = await restoreEncryptedKeyBackup(
            backup.encryptedKeyBackup,
            backup.salt,
            backup.iv,
            options.fallbackPassword
          );
          const normalized: StoredIdentityKeys = { ...restored, userId };
          if (!authFp || normalized.fingerprint === authFp || !vault.bundle) {
            activeKeys = normalized;
          } else {
            allKnownKeys.push(normalized);
          }
        } catch {
          // Backup used custom passphrase
        }
      }

      if (!activeKeys) {
        // If server has a vaulted key, adopt it; else keep localPrimary; else generate fresh
        if (vault.bundle) {
          activeKeys = vault.bundle;
        } else if (localPrimary) {
          activeKeys = localPrimary;
        } else {
          const ensured = await ensureIdentityKeys(userId);
          activeKeys = ensured.keys;
          newlyCreated = ensured.newlyCreated;
        }
      }

      await saveDeviceKeys(activeKeys);

      const mergedHistory = dedupeKeyHistory(
        activeKeys.fingerprint,
        [...allKnownKeys, localPrimary, vault.bundle],
        userId
      );
      await saveDeviceKeyHistory(userId, mergedHistory);

      setIdentityKeys(activeKeys);
      setKeyHistory(mergedHistory);

      if (newlyCreated || !authFp) {
        await apiRequest('/keys/public', {
          method: 'PUT',
          body: JSON.stringify({
            publicKeyJwk: activeKeys.publicKeyJwk,
            fingerprint: activeKeys.fingerprint,
          }),
        }).catch(() => {});
      }

      const needsVaultHeal =
        !vault.bundle ||
        vault.bundle.fingerprint !== activeKeys.fingerprint ||
        mergedHistory.length > vault.history.length;
      if (needsVaultHeal || !vaultSyncedUsersRef.current.has(userId)) {
        void uploadVaultKeys(activeKeys, mergedHistory);
      }

      return { activeKeys, mergedHistory };
    },
    [dedupeKeyHistory, restoreVaultKeys, uploadVaultKeys]
  );

  const syncThemeWithServer = useCallback((serverTheme?: ThemeMode | null) => {
    const dirty = isThemeDirty();
    const localTheme = readLocalThemePreference();
    // The theme picked on this device always wins; the server copy only seeds new devices.
    // If the server holds an old value (or never received the change), repair it.
    if (localTheme && (dirty || isThemeExplicit())) {
      if (dirty || serverTheme !== localTheme) pushThemeToServer(localTheme);
      return;
    }
    if (serverTheme) {
      setThemeRef.current(serverTheme, { syncServer: false });
    }
  }, []);

  const refreshSession = useCallback(async () => {
    const token = getAuthToken();
    if (!token) return;
    const data = await apiRequest<{ user: UserProfile; settings: PrivacySettings | null }>('/auth/me');
    if (cachedUserIdRef.current && cachedUserIdRef.current !== data.user.id) {
      clearMemoryCryptoCaches();
      clearShellCache();
    }
    cachedUserIdRef.current = data.user.id;
    setUser(data.user);
    setSavedAccounts(upsertSavedAccount(data.user, token));
    void nativeRegisterPush();
    setSettings(data.settings);
    setLoggedInHint(true);
    writeShellCache({ user: data.user, settings: data.settings });
    syncThemeWithServer(data.settings?.theme || data.user.theme);
    if (!isNativeBooksWindow()) void syncBuddyModelsNow(true);
    await reconcileUserKeys(data.user.id);
  }, [reconcileUserKeys, syncThemeWithServer]);

  const disconnectWs = useCallback(() => {
    intentionalCloseRef.current = true;
    wsDisplacedRef.current = false;
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (wsStabilityTimerRef.current) {
      window.clearTimeout(wsStabilityTimerRef.current);
      wsStabilityTimerRef.current = null;
    }
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    setWsConnected(false);
  }, []);

  const syncMeteredRealtime = useCallback(async () => {
    // P2P Books reading mode: stay fully offline until the book is closed.
    // P2P Books window of the Android / Windows app: books only, the chats app keeps the realtime.
    if (isReadingPaused() || isNativeBooksWindow()) {
      disconnectMeteredRealtime(null);
      return;
    }
    const activeUser = userRef.current;
    const token = getAuthToken();
    if (!activeUser || !token) {
      disconnectMeteredRealtime(null);
      return;
    }
    if (platformStatus?.realtimeMode !== 'metered' || platformStatus?.maintenanceMode) {
      disconnectMeteredRealtime(platformStatus?.realtimeFallbackReason || 'Default WebSocket active.');
      return;
    }
    if (meteredConnectingRef.current) return;

    if (meteredClientRef.current && meteredClientRef.current.isConnected()) {
      setMeteredConnected(true);
      setRealtimeFallbackReason(null);
      return;
    }

    meteredConnectingRef.current = true;
    try {
      disconnectMeteredRealtime(null);
      meteredConnectingRef.current = true;
      const client = new MeteredRealtimeClient({
        onEvent: (eventName, eventData) => {
          const currentUserId = userRef.current?.id;
          if (currentUserId) {
            if (eventName === 'message:new' && eventData.senderId === currentUserId) return;
            if (eventName === 'typing:update' && eventData.userId === currentUserId) return;
          }
          for (const fn of listenersRef.current) {
            fn(eventName, eventData);
          }
        },
        onStateChange: (connected, fallbackReason) => {
          if (meteredClientRef.current !== client) return;
          setMeteredConnected(connected);
          setRealtimeFallbackReason(fallbackReason);
        },
      });
      meteredClientRef.current = client;
      const ok = await client.connect();
      if (!ok && meteredClientRef.current === client) {
        client.destroy();
        meteredClientRef.current = null;
        setMeteredConnected(false);
      }
    } finally {
      meteredConnectingRef.current = false;
    }
  }, [
    disconnectMeteredRealtime,
    platformStatus?.maintenanceMode,
    platformStatus?.realtimeFallbackReason,
    platformStatus?.realtimeMode,
  ]);

  // Asynchronously synchronize optional Metered Realtime after auth & initial paint
  useEffect(() => {
    if (!user?.id || !getAuthToken()) {
      disconnectMeteredRealtime(null);
      return;
    }
    if (platformStatus?.realtimeMode !== 'metered' || platformStatus?.maintenanceMode) {
      disconnectMeteredRealtime(platformStatus?.realtimeFallbackReason || 'Default WebSocket active.');
      return;
    }

    const timer = window.setTimeout(() => {
      void syncMeteredRealtime();
    }, 150);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    disconnectMeteredRealtime,
    platformStatus?.maintenanceMode,
    platformStatus?.realtimeFallbackReason,
    platformStatus?.realtimeMode,
    syncMeteredRealtime,
    user?.id,
    wsConnected,
  ]);

  const connectWs = useCallback(
    (token: string) => {
      // P2P Books reading mode: no socket while a book is open (reconnects on close).
      if (isReadingPaused()) return;
      // P2P Books window of the Android / Windows app: no socket (no second ring; the chats app rings).
      if (isNativeBooksWindow()) return;
      if (
        wsRef.current &&
        (wsRef.current.readyState === WebSocket.OPEN ||
          wsRef.current.readyState === WebSocket.CONNECTING)
      ) {
        return;
      }
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (wsStabilityTimerRef.current) {
        window.clearTimeout(wsStabilityTimerRef.current);
        wsStabilityTimerRef.current = null;
      }
      intentionalCloseRef.current = false;
      wsDisplacedRef.current = false;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;
      let opened = false;

      ws.onopen = () => {
        opened = true;
        setWsConnected(true);
        if (wsStabilityTimerRef.current) {
          window.clearTimeout(wsStabilityTimerRef.current);
        }
        wsStabilityTimerRef.current = window.setTimeout(() => {
          if (wsRef.current === ws && ws.readyState === WebSocket.OPEN) {
            reconnectAttemptRef.current = 0;
          }
        }, 30_000);
      };

      ws.onmessage = (evt) => {
        wsLastInboundAtRef.current = Date.now();
        try {
          const parsed = JSON.parse(evt.data) as { event: string; data: Record<string, unknown> };
          // R44: reply to the resume liveness probe - nothing else to do.
          if (parsed.event === 'pong') return;
          if (parsed.event === 'byok:relay') {
            // Own API key whose provider blocks cloud servers: this app makes the request.
            handleOwnKeyRelayRequest(parsed.data || {}, (event, data) => {
              if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ event, data }));
            });
            return;
          }
          if (parsed.event === 'platform:settings_updated') {
            void refreshPlatformStatus();
            void refreshSession().catch(() => {});
          } else if (
            parsed.event === 'account:tier_updated' ||
            parsed.event === 'account:badge_updated'
          ) {
            void refreshSession().catch(() => {});
          } else if (parsed.event === 'conversation:created') {
            const convId = typeof parsed.data?.conversationId === 'string'
              ? parsed.data.conversationId
              : typeof parsed.data?.id === 'string'
                ? parsed.data.id
                : '';
            if (convId && meteredClientRef.current) {
              meteredClientRef.current.syncConversations([convId]);
            }
          }
          for (const fn of listenersRef.current) {
            fn(parsed.event, parsed.data);
          }
        } catch {
          // Ignore malformed messages
        }
      };

      ws.onclose = (closeEvt) => {
        setWsConnected(false);
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (wsStabilityTimerRef.current) {
          window.clearTimeout(wsStabilityTimerRef.current);
          wsStabilityTimerRef.current = null;
        }
        if (intentionalCloseRef.current) {
          return;
        }

        // Replaced by a newer tab/connection — never auto-reconnect this displaced tab
        if (closeEvt.code === 4008) {
          wsDisplacedRef.current = true;
          return;
        }

        const attempt = reconnectAttemptRef.current;
        reconnectAttemptRef.current = Math.min(attempt + 1, 6);
        const expDelayMs = Math.min(1000 * Math.pow(2, attempt), 30_000);
        const jitterMs = Math.floor(Math.random() * 1000);

        if (closeEvt.code === 4001) {
          reconnectTimerRef.current = window.setTimeout(async () => {
            try {
              const restored = await apiRequest<{ authenticated: boolean; token: string | null }>(
                '/auth/session'
              );
              if (restored.authenticated && restored.token) {
                setAuthToken(restored.token);
                connectWs(restored.token);
              } else {
                clearShellCache();
                clearCryptoSessionCaches();
                cachedUserIdRef.current = null;
                setLoggedInHint(false);
                setAuthToken(null);
                setUser(null);
                setSettings(null);
                setIdentityKeys(null);
                setKeyHistory([]);
                disconnectMeteredRealtime(null);
              }
            } catch {
              // Retry on next network wake
            }
          }, 600 + jitterMs);
          return;
        }

        if (getAuthToken()) {
          const now = Date.now();
          const rateLimitRemainingMs = Math.max(0, rateLimitedUntilRef.current - now);
          // When upgrade failed before opening (e.g. 429 / 503), wait at least 15s
          const minUpgradeRejectWaitMs = !opened || rateLimitRemainingMs > 0 ? 15_000 : 0;
          const delayMs =
            Math.max(expDelayMs, minUpgradeRejectWaitMs, rateLimitRemainingMs) + jitterMs;

          reconnectTimerRef.current = window.setTimeout(() => {
            if (wsDisplacedRef.current) return;
            const current = getAuthToken();
            if (current) connectWs(current);
          }, delayMs);
        }
      };
    },
    [disconnectMeteredRealtime, refreshPlatformStatus, refreshSession]
  );

  const restoreSessionFromCookie = useCallback(async () => {
    const restored = await apiRequest<{
      authenticated: boolean;
      token: string | null;
      user: UserProfile | null;
      settings: PrivacySettings | null;
    }>('/auth/session');

    if (restored.authenticated && restored.token && restored.user) {
      if (cachedUserIdRef.current && cachedUserIdRef.current !== restored.user.id) {
        clearMemoryCryptoCaches();
        clearShellCache();
      }
      cachedUserIdRef.current = restored.user.id;
      setAuthToken(restored.token);
      setUser(restored.user);
      setSavedAccounts(upsertSavedAccount(restored.user, restored.token));
      void nativeRegisterPush();
      setSettings(restored.settings);
      setLoggedInHint(true);
      writeShellCache({ user: restored.user, settings: restored.settings });
      syncThemeWithServer(restored.settings?.theme || restored.user.theme);
      try {
        localStorage.removeItem('p2p_explicit_logout');
      } catch {
        // Ignore
      }
      wsDisplacedRef.current = false;
      connectWs(restored.token);
      if (!isNativeBooksWindow()) void syncBuddyModelsNow(true);
      void reconcileUserKeys(restored.user.id).catch(() => {});
      return true;
    }

    // Cookie invalid/expired — purge optimistic shell cache immediately
    clearShellCache();
    clearCryptoSessionCaches();
    resetBuddyModelsState();
    cachedUserIdRef.current = null;
    disconnectMeteredRealtime(null);
    disconnectWs();
    setLoggedInHint(false);
    setAuthToken(null);
    setUser(null);
    setSettings(null);
    setIdentityKeys(null);
    setKeyHistory([]);
    return false;
  }, [connectWs, disconnectMeteredRealtime, disconnectWs, reconcileUserKeys, syncThemeWithServer]);

  const connectWsRef = useRef(connectWs);
  connectWsRef.current = connectWs;
  const restoreSessionRef = useRef(restoreSessionFromCookie);
  restoreSessionRef.current = restoreSessionFromCookie;
  const refreshSessionRef = useRef(refreshSession);
  refreshSessionRef.current = refreshSession;

  // Preload local IndexedDB keys immediately when UI hydrated from shell cache
  useEffect(() => {
    const cachedUser = initialShellRef.current?.user;
    if (!cachedUser?.id) return;
    let cancelled = false;
    void Promise.all([
      loadDeviceKeys(cachedUser.id),
      loadDeviceKeyHistory(cachedUser.id),
    ]).then(([keys, hist]) => {
      if (cancelled) return;
      if (keys) setIdentityKeys((prev) => prev || keys);
      if (hist.length > 0) setKeyHistory((prev) => (prev.length > 0 ? prev : hist));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Keep OS Web Push subscription registered whenever authenticated & granted
  useEffect(() => {
    void syncPushSoundPreferenceToSw(isNotificationSoundEnabled());
    if (!user?.id) return;
    if (getNotificationPermission() === 'granted') {
      void ensureWebPushSubscribed().catch(() => {});
    }
  }, [user?.id]);

  useEffect(() => {
    void refreshPlatformStatus();
    const handleResume = () => {
      if (isReadingPaused()) return;
      void refreshPlatformStatus();
      const current = getAuthToken();
      if (current) {
        if (wsDisplacedRef.current) return;
        if (Date.now() < rateLimitedUntilRef.current) return;
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
          reconnectAttemptRef.current = 0;
          connectWsRef.current(current);
        } else if (document.visibilityState === 'visible' && !isNativeBooksWindow()) {
          // Chats are on screen: end any stale P2P Books "reading" flag (Books left in Recents).
          const sock = wsRef.current;
          try {
            sock.send(JSON.stringify({ event: 'presence:active', data: { at: Date.now() } }));
          } catch {
            // ignore
          }
          // R44: after the phone was in the background the socket can be half-open - the app still sees
          // OPEN, but the connection died (Android froze the app, Wi-Fi <-> mobile data switch, NAT
          // timeout). Messages sent meanwhile never arrive and nothing reconnects. Probe it: the server
          // answers "pong" at once; with no reply in 4 s the socket is dropped and a fresh one opened
          // (ws:ready on the new socket re-syncs the chat list and the open chat).
          if (wsProbeTimerRef.current === null) {
            const probeAt = Date.now();
            try {
              sock.send(JSON.stringify({ event: 'ping', data: { at: probeAt } }));
            } catch {
              // a failing send is handled by the timeout below
            }
            wsProbeTimerRef.current = window.setTimeout(() => {
              wsProbeTimerRef.current = null;
              if (wsRef.current !== sock || sock.readyState !== WebSocket.OPEN) return;
              if (wsLastInboundAtRef.current >= probeAt) return; // alive
              sock.onclose = null;
              sock.onmessage = null;
              try {
                sock.close(4000, 'stale');
              } catch {
                // ignore
              }
              wsRef.current = null;
              setWsConnected(false);
              reconnectAttemptRef.current = 0;
              const tok = getAuthToken();
              if (tok && !wsDisplacedRef.current) connectWsRef.current(tok);
            }, 4000);
          }
        }
        return;
      }
      let explicitLogout = false;
      try {
        explicitLogout = localStorage.getItem('p2p_explicit_logout') === '1';
      } catch {
        // Ignore
      }
      if (!initializingRef.current && !explicitLogout) {
        void restoreSessionRef.current().catch(() => {});
      }
    };

    const handleRateLimited = (evt: Event) => {
      const detail = (evt as CustomEvent<{ retryAfterSec?: number | null }>).detail;
      const waitSec = Math.max(15, Number(detail?.retryAfterSec || 15));
      rateLimitedUntilRef.current = Math.max(
        rateLimitedUntilRef.current,
        Date.now() + waitSec * 1000
      );
    };

    const handleUnauthorized = (evt: Event) => {
      const detail = (evt as CustomEvent<{ path?: string }>).detail;
      if (detail?.path === '/auth/me' || detail?.path === '/auth/session') {
        clearShellCache();
        clearCryptoSessionCaches();
        resetBuddyModelsState();
        cachedUserIdRef.current = null;
        disconnectMeteredRealtime(null);
        disconnectWs();
        setLoggedInHint(false);
        setAuthToken(null);
        setUser(null);
        setSettings(null);
        setIdentityKeys(null);
        setKeyHistory([]);
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        handleResume();
      }
    };

    window.addEventListener('online', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('p2p:unauthorized', handleUnauthorized);
    window.addEventListener('p2p:rate-limited', handleRateLimited);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('p2p:unauthorized', handleUnauthorized);
      window.removeEventListener('p2p:rate-limited', handleRateLimited);
      document.removeEventListener('visibilitychange', onVisibility);
      disconnectMeteredRealtime(null);
      disconnectWs();
    };
  }, [disconnectMeteredRealtime, disconnectWs, refreshPlatformStatus]);

  // P2P Books: opening a book closes every realtime connection; closing it fires `online`,
  // which runs handleResume above (instant reconnect + chat sync).
  useEffect(
    () =>
      onReadingModeChange((paused) => {
        if (!paused) return;
        disconnectWs();
        disconnectMeteredRealtime(null);
      }),
    [disconnectMeteredRealtime, disconnectWs]
  );

  // Background session validation without blocking initial render when cached shell exists
  useEffect(() => {
    let active = true;

    async function restoreAuth() {
      try {
        await restoreSessionRef.current();
      } catch {
        // Keep existing state intact on transient offline network errors
      } finally {
        if (active) setInitializing(false);
      }
    }

    void restoreAuth();

    return () => {
      active = false;
    };
  }, []);

  const registerAccount = useCallback(
    async (payload: {
      username: string;
      displayName: string;
      password: string;
      confirmPassword: string;
      contactEmail?: string;
      turnstileToken?: string;
    }) => {
      setLoading(true);
      try {
        clearShellCache();
        clearMemoryCryptoCaches();
        const currentTheme = readLocalThemePreference() || themeRef.current || 'light';
        const tempKeys = await generateIdentityKeyPair(`pending-${Date.now()}`);
        const res = await apiRequest<{ token: string; user: UserProfile }>('/auth/register', {
          method: 'POST',
          body: JSON.stringify({
            ...payload,
            theme: currentTheme,
            publicKeyJwk: tempKeys.publicKeyJwk,
            fingerprint: tempKeys.fingerprint,
            deviceLabel: navigator.platform || 'Web Browser',
          }),
        });

        const permanentKeys: StoredIdentityKeys = {
          ...tempKeys,
          userId: res.user.id,
        };
        await saveDeviceKeys(permanentKeys);
        await clearDeviceKeys(tempKeys.userId);

        try {
          localStorage.removeItem('p2p_explicit_logout');
        } catch {
          // Ignore
        }
        setLoggedInHint(true);
        clearThemeDirty();

        const initialSettings: PrivacySettings = {
          theme: currentTheme,
          photoVisibility: 'everyone',
          showLastSeen: true,
          showOnlineStatus: true,
          showReadReceipts: true,
          privateAccount: false,
          hasKeyBackup: false,
        };

        cachedUserIdRef.current = res.user.id;
        setAuthToken(res.token);
        setIdentityKeys(permanentKeys);
        setUser(res.user);
        setSavedAccounts(upsertSavedAccount(res.user, res.token));
        setSettings(initialSettings);
        writeShellCache({ user: res.user, settings: initialSettings, conversations: [] });

        let syncedBackup = false;
        try {
          await uploadVaultKeys(permanentKeys);
          const bundle = await exportEncryptedKeyBackup(permanentKeys, payload.password);
          await apiRequest('/keys/backup', {
            method: 'POST',
            body: JSON.stringify(bundle),
          });
          syncedBackup = true;
        } catch {
          // Non-blocking fallback
        }

        const finalSettings = { ...initialSettings, hasKeyBackup: syncedBackup };
        setSettings(finalSettings);
        writeShellCache({ user: res.user, settings: finalSettings });
        connectWs(res.token);
        if (!isNativeBooksWindow()) void syncBuddyModelsNow(true);
      } finally {
        setLoading(false);
      }
    },
    [connectWs, uploadVaultKeys]
  );

  const loginAccount = useCallback(
    async (payload: { username: string; password: string }) => {
      setLoading(true);
      try {
        clearShellCache();
        clearMemoryCryptoCaches();
        const res = await apiRequest<{ token: string; user: UserProfile }>('/auth/login', {
          method: 'POST',
          body: JSON.stringify({
            ...payload,
            deviceLabel: navigator.platform || 'Web Browser',
          }),
        });

        try {
          localStorage.removeItem('p2p_explicit_logout');
        } catch {
          // Ignore
        }
        setLoggedInHint(true);
        cachedUserIdRef.current = res.user.id;

        setAuthToken(res.token);
        setUser(res.user);
        setSavedAccounts(upsertSavedAccount(res.user, res.token));
        void nativeRegisterPush();
        writeShellCache({ user: res.user, settings: null, conversations: [] });
        syncThemeWithServer(res.user.theme);

        const { activeKeys } = await reconcileUserKeys(res.user.id, {
          fallbackPassword: payload.password,
          userHasKeyBackup: res.user.hasKeyBackup,
        });

        if (!res.user.hasKeyBackup && activeKeys) {
          try {
            const bundle = await exportEncryptedKeyBackup(activeKeys, payload.password);
            await apiRequest('/keys/backup', {
              method: 'POST',
              body: JSON.stringify(bundle),
            });
          } catch {
            // Non-blocking
          }
        }

        await refreshSession();
        connectWs(res.token);
      } finally {
        setLoading(false);
      }
    },
    [connectWs, reconcileUserKeys, refreshSession, syncThemeWithServer]
  );

  const updateLocalKeys = useCallback(
    (nextKeys: StoredIdentityKeys) => {
      const prev = identityKeysRef.current;
      const merged = dedupeKeyHistory(
        nextKeys.fingerprint,
        [prev, ...keyHistoryRef.current],
        nextKeys.userId
      );
      setIdentityKeys(nextKeys);
      setKeyHistory(merged);
      void saveDeviceKeys(nextKeys);
      void saveDeviceKeyHistory(nextKeys.userId, merged);
    },
    [dedupeKeyHistory]
  );

  const logoutAccount = useCallback(async () => {
    const prevUserId = userRef.current?.id || cachedUserIdRef.current;
    if (prevUserId) {
      setSavedAccounts(removeSavedAccount(prevUserId));
    }
    setLoggedInHint(false);
    try {
      localStorage.setItem('p2p_explicit_logout', '1');
      window.sessionStorage.removeItem('p2p_sidebar_tab');
    } catch {
      // Ignore
    }
    clearShellCache();
    clearCryptoSessionCaches();
    resetBuddyModelsState();
    await clearAllOfflineDataForUser(prevUserId).catch(() => {});
    if (prevUserId) {
      await clearDeviceKeyHistory(prevUserId).catch(() => {});
    }
    cachedUserIdRef.current = null;
    disconnectMeteredRealtime(null);
    disconnectWs();
    const endpoint = await unsubscribeWebPush().catch(() => null);
    await nativeUnregisterPush().catch(() => {});
    try {
      await apiRequest('/auth/logout', {
        method: 'POST',
        body: JSON.stringify(endpoint ? { endpoint } : {}),
      });
    } catch {
      // Ignore network errors on explicit logout
    }
    setAuthToken(null);
    setUser(null);
    setSettings(null);
    setIdentityKeys(null);
    setKeyHistory([]);
  }, [disconnectMeteredRealtime, disconnectWs]);

  const removeSavedAccountEntry = useCallback((userId: string) => {
    setSavedAccounts(removeSavedAccount(userId));
  }, []);

  const switchAccount = useCallback(
    async (targetUserId: string) => {
      const entry = getSavedAccountEntry(targetUserId);
      if (!entry) {
        throw new Error('Saved account not found.');
      }
      if (targetUserId === userRef.current?.id) return;

      setLoading(true);
      try {
        disconnectMeteredRealtime(null);
        disconnectWs();
        // Clear only the active shell cache & in-memory crypto caches so both accounts keep offline caches.
        clearShellCache();
        clearMemoryCryptoCaches();
        resetBuddyModelsState();

        setAuthToken(entry.token);
        cachedUserIdRef.current = entry.userId;
        setLoggedInHint(true);
        try {
          localStorage.removeItem('p2p_explicit_logout');
        } catch {
          // Ignore
        }

        try {
          const data = await apiRequest<{ user: UserProfile; settings: PrivacySettings | null }>('/auth/me');
          setUser(data.user);
          setSettings(data.settings);
          setSavedAccounts(upsertSavedAccount(data.user, entry.token));
          writeShellCache({ user: data.user, settings: data.settings });
          syncThemeWithServer(data.settings?.theme || data.user.theme);
          await reconcileUserKeys(data.user.id);
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) {
            removeSavedAccountEntry(targetUserId);
            throw new Error('This account session expired. Please sign in again.');
          }
          // Offline switch fallback: use stored account identity + local device keys.
          const fallbackUser: UserProfile = {
            id: entry.userId,
            username: entry.username,
            displayName: entry.displayName,
            userCode: '',
            bio: '',
            avatarUrl: entry.avatarThumb,
            accountStatus: 'active',
            isPrivate: false,
            isPremium: false,
            effectivePremium: false,
            verificationBadge: 'none',
            isTrustedWeekUser: false,
            isOnline: false,
            lastSeenAt: null,
            createdAt: new Date(entry.lastUsedAt || Date.now()).toISOString(),
            inviteToken: null,
            isAdmin: false,
            adminRole: null,
            theme: themeRef.current,
            hasKeyBackup: false,
            keyFingerprint: null,
          };
          setUser(fallbackUser);
          setSettings(null);
          writeShellCache({ user: fallbackUser, settings: null });
          const [keys, hist] = await Promise.all([
            loadDeviceKeys(entry.userId).catch(() => null),
            loadDeviceKeyHistory(entry.userId).catch(() => []),
          ]);
          setIdentityKeys(keys);
          setKeyHistory(hist);
        }

        wsDisplacedRef.current = false;
        connectWs(entry.token);
        if (!isNativeBooksWindow()) void syncBuddyModelsNow(true);
        void nativeRegisterPush();
      } finally {
        setLoading(false);
      }
    },
    [connectWs, disconnectMeteredRealtime, disconnectWs, reconcileUserKeys, syncThemeWithServer]
  );

  const sendWsEvent = useCallback((event: string, data: Record<string, unknown>) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ event, data }));
    }
  }, []);

  const sendRealtimeTyping = useCallback((conversationId: string, isTyping: boolean): boolean => {
    const client = meteredClientRef.current;
    const uid = userRef.current?.id;
    if (!client || !uid || !client.isConnected()) return false;
    return client.publishTyping(conversationId, uid, isTyping);
  }, []);

  const sendRealtimeEncryptedMessage = useCallback((msg: EncryptedMessage): boolean => {
    const client = meteredClientRef.current;
    if (!client || !client.isConnected()) return false;
    return client.publishEncryptedMessage(msg);
  }, []);

  const syncRealtimeConversations = useCallback((conversationIds: string[]) => {
    const client = meteredClientRef.current;
    if (client && conversationIds.length > 0) {
      client.syncConversations(conversationIds);
    }
  }, []);

  const subscribeWs = useCallback((handler: WsEventHandler) => {
    listenersRef.current.add(handler);
    return () => {
      listenersRef.current.delete(handler);
    };
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        settings,
        identityKeys,
        keyHistory,
        platformStatus,
        initializing,
        loading,
        wsConnected,
        realtimeMode,
        realtimeTransport: realtimeMode,
        meteredConnected,
        realtimeFallbackReason,
        registerAccount,
        loginAccount,
        logoutAccount,
        savedAccounts,
        switchAccount,
        removeSavedAccountEntry,
        refreshSession,
        refreshPlatformStatus,
        refreshRealtimeTransport: syncMeteredRealtime,
        updateLocalKeys,
        sendWsEvent,
        sendRealtimeTyping,
        sendRealtimeEncryptedMessage,
        syncRealtimeConversations,
        subscribeWs,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
