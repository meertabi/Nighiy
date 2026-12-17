import { useEffect, useState } from 'react';

/**
 * App mode (Round 36, Focus added in Round 44).
 * - advanced (default): the full app, exactly as before.
 * - simple: the Translate section (tab, menu entry, desktop studio pane) is hidden.
 * - focus: only Chats - the Translate, Calls and You tabs are hidden. Calls keep working in the
 *   background (incoming calls still ring), only the Calls *tab* is out of sight.
 * Device-local only (localStorage), switched from the chats 3-dots menu.
 */
export type AppMode = 'simple' | 'advanced' | 'focus';

/** The order the 3-dots "App Mode" entry cycles through. */
export const APP_MODE_CYCLE: AppMode[] = ['advanced', 'simple', 'focus'];

export function nextAppMode(mode: AppMode): AppMode {
  const i = APP_MODE_CYCLE.indexOf(mode);
  return APP_MODE_CYCLE[(i + 1) % APP_MODE_CYCLE.length];
}

const STORAGE_KEY = 'p2p_app_mode';
const CHANGE_EVENT = 'p2p-app-mode-change';

export function getAppMode(): AppMode {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === 'simple' || v === 'focus' ? v : 'advanced';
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
