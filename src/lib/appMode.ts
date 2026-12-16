import { useEffect, useState } from 'react';

/**
 * Simple / Advanced app mode (Round 36).
 * - advanced (default): the full app, exactly as before.
 * - simple: the Translate section (tab, menu entry, desktop studio pane) is hidden.
 * Device-local only (localStorage), switched from the chats 3-dots menu.
 */
export type AppMode = 'simple' | 'advanced';

const STORAGE_KEY = 'p2p_app_mode';
const CHANGE_EVENT = 'p2p-app-mode-change';

export function getAppMode(): AppMode {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'simple' ? 'simple' : 'advanced';
  } catch {
    return 'advanced';
  }
}

export function setAppMode(mode: AppMode): void {
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // ignore storage errors (private mode)
  }
  try {
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: mode }));
  } catch {
    // ignore
  }
}

export function useAppMode(): [AppMode, (m: AppMode) => void] {
  const [mode, setMode] = useState<AppMode>(() => getAppMode());
  useEffect(() => {
    const onChange = () => setMode(getAppMode());
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) onChange();
    };
    window.addEventListener(CHANGE_EVENT, onChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(CHANGE_EVENT, onChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  return [mode, setAppMode];
}
