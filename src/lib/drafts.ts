import { useEffect, useState } from 'react';

const STORAGE_KEY = 'p2p_chat_drafts_v1';
const listeners = new Set<() => void>();

function readDraftMap(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeDraftMap(map: Record<string, string>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore quota errors on restricted devices
  }
  for (const fn of listeners) fn();
}

export function getChatDraft(conversationId: string): string {
  if (!conversationId) return '';
  const map = readDraftMap();
  return typeof map[conversationId] === 'string' ? map[conversationId] : '';
}

export function getAllChatDrafts(): Record<string, string> {
  return readDraftMap();
}

export function setChatDraft(conversationId: string, text: string): void {
  if (!conversationId) return;
  const map = readDraftMap();
  const trimmed = text.replace(/\r?\n/g, ' ').trim();
  if (!trimmed) {
    if (!(conversationId in map)) return;
    delete map[conversationId];
  } else {
    if (map[conversationId] === text) return;
    map[conversationId] = text.slice(0, 4000);
  }
  writeDraftMap(map);
}

export function clearChatDraft(conversationId: string): void {
  if (!conversationId) return;
  const map = readDraftMap();
  if (!(conversationId in map)) return;
  delete map[conversationId];
  writeDraftMap(map);
}

export function useAllChatDrafts(): Record<string, string> {
  const [drafts, setDrafts] = useState<Record<string, string>>(() => readDraftMap());
  useEffect(() => {
    const sync = () => setDrafts(readDraftMap());
    listeners.add(sync);
    window.addEventListener('storage', sync);
    return () => {
      listeners.delete(sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return drafts;
}
