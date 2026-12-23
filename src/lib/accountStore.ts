import type { UserProfile } from '../types/index.ts';

const SAVED_ACCOUNTS_KEY = 'p2p_saved_accounts_v1';
const MAX_SAVED_ACCOUNTS = 5;

export interface SavedAccountEntry {
  userId: string;
  username: string;
  displayName: string;
  avatarThumb: string | null;
  token: string;
  lastUsedAt: number;
}

export type SavedAccountSummary = Omit<SavedAccountEntry, 'token'>;

function readRaw(): SavedAccountEntry[] {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(SAVED_ACCOUNTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is SavedAccountEntry =>
          Boolean(item) &&
          typeof item.userId === 'string' &&
          typeof item.username === 'string' &&
          typeof item.token === 'string' &&
          item.userId.length > 0 &&
          item.token.length > 0
      )
      .sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0))
      .slice(0, MAX_SAVED_ACCOUNTS);
  } catch {
    return [];
  }
}

function writeRaw(list: SavedAccountEntry[]): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    const trimmed = [...list]
      .sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0))
      .slice(0, MAX_SAVED_ACCOUNTS);
    localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}

export function listSavedAccounts(): SavedAccountSummary[] {
  return readRaw().map(({ token: _omit, ...summary }) => summary);
}

export function getSavedAccountEntry(userId: string): SavedAccountEntry | null {
  if (!userId) return null;
  return readRaw().find((entry) => entry.userId === userId) || null;
}

export function getSavedAccountToken(userId: string): string | null {
  return getSavedAccountEntry(userId)?.token ?? null;
}

export function upsertSavedAccount(user: UserProfile, token: string | null | undefined): SavedAccountSummary[] {
  if (!user?.id || !token) return listSavedAccounts();
  const list = readRaw();
  const now = Date.now();
  const nextEntry: SavedAccountEntry = {
    userId: user.id,
    username: user.username,
    displayName: user.displayName || user.username,
    avatarThumb: user.avatarUrl ?? null,
    token,
    lastUsedAt: now,
  };
  const filtered = list.filter((e) => e.userId !== user.id);
  writeRaw([nextEntry, ...filtered]);
  return listSavedAccounts();
}

export function removeSavedAccount(userId: string): SavedAccountSummary[] {
  if (!userId) return listSavedAccounts();
  const filtered = readRaw().filter((e) => e.userId !== userId);
  writeRaw(filtered);
  return listSavedAccounts();
}
