import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import type { ThemeMode } from '../types/index.ts';
import { apiRequest, getAuthToken } from '../lib/api.ts';

interface ThemeContextValue {
  theme: ThemeMode;
  setTheme: (next: ThemeMode, options?: { syncServer?: boolean }) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: 'light',
  setTheme: () => {},
  toggleTheme: () => {},
});

/**
 * Smooth theme switch: Light/Dark cross-fades softly (View Transitions API, like iOS).
 * Only GPU-composited opacity is animated, so it stays smooth even on 120 Hz phones and
 * while the page is busy. Feature-detected: browsers without support, reduced motion,
 * potato mode (perf-lite), hidden tabs and programmatic changes switch instantly as before.
 */
type ViewTransitionLike = { ready: Promise<void>; finished: Promise<void> };

function runThemeSwap(next: ThemeMode, commit: () => void) {
  if (typeof document === 'undefined') {
    commit();
    return;
  }
  const doc = document as Document & { startViewTransition?: (cb: () => void) => ViewTransitionLike };
  const root = document.documentElement;
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (
    typeof doc.startViewTransition !== 'function' ||
    reduceMotion ||
    root.classList.contains('perf-lite') ||
    document.hidden ||
    root.classList.contains('dark') === (next === 'dark')
  ) {
    commit();
    return;
  }
  root.classList.add('vt-theme');
  let transition: ViewTransitionLike;
  try {
    transition = doc.startViewTransition(() => {
      flushSync(commit);
      root.classList.toggle('dark', next === 'dark');
      root.style.colorScheme = next;
    });
  } catch {
    root.classList.remove('vt-theme');
    commit();
    return;
  }
  transition.ready.catch(() => {});
  transition.finished
    .catch(() => {})
    .then(() => root.classList.remove('vt-theme'));
}

/**
 * Light/Dark is a per-device choice (like WhatsApp / Telegram). Once the user picks a theme on a
 * device (`p2p_theme_explicit` = '1'), the server value never overrides it again — the server copy
 * only seeds new devices. This stops "I turned on Dark mode but after a while it is Light again",
 * which happened when the server answered with an old/missing value (cold start, a cloud write
 * that did not land, a fresh instance).
 */
export const THEME_EXPLICIT_KEY = 'p2p_theme_explicit';

export function isThemeExplicit(): boolean {
  try {
    return localStorage.getItem(THEME_EXPLICIT_KEY) === '1';
  } catch {
    return false;
  }
}

function markThemeExplicit(): void {
  try {
    localStorage.setItem(THEME_EXPLICIT_KEY, '1');
  } catch {
    // Ignore
  }
}

/** One-time upgrade for devices that chose a theme before this flag existed. */
function migrateThemeExplicit(saved: string | null, prefersDark: boolean): void {
  try {
    if (localStorage.getItem(THEME_EXPLICIT_KEY) !== null) return;
    if (saved !== 'dark' && saved !== 'light') return;
    // A saved theme that differs from the phone's own setting was picked by the user.
    localStorage.setItem(THEME_EXPLICIT_KEY, (saved === 'dark') !== prefersDark ? '1' : '0');
  } catch {
    // Ignore
  }
}

/**
 * Saves the theme to the account. `p2p_theme_dirty` is only cleared once the server confirms the
 * value really reached the cloud database (`cloudSaved`), otherwise it is retried next session.
 */
export function pushThemeToServer(next: ThemeMode): void {
  if (!getAuthToken()) return;
  apiRequest<{ cloudSaved?: boolean }>('/settings', {
    method: 'PUT',
    body: JSON.stringify({ theme: next }),
  })
    .then((res) => {
      if (res && res.cloudSaved === false) return;
      try {
        if (localStorage.getItem('p2p_theme') === next) localStorage.removeItem('p2p_theme_dirty');
      } catch {
        // Ignore
      }
    })
    .catch(() => {});
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem('p2p_theme');
      migrateThemeExplicit(saved, Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches));
      if (saved === 'dark' || saved === 'light') return saved;
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        return 'dark';
      }
    } catch {
      // Fallback
    }
    return 'light';
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
      root.style.colorScheme = 'dark';
    } else {
      root.classList.remove('dark');
      root.style.colorScheme = 'light';
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#111B21' : '#00A884');
    }
    try {
      localStorage.setItem('p2p_theme', theme);
    } catch {
      // Ignore storage failures
    }
  }, [theme]);

  const themeNowRef = React.useRef(theme);
  themeNowRef.current = theme;

  const setTheme = useCallback((next: ThemeMode, options?: { syncServer?: boolean }) => {
    if (options?.syncServer === false) {
      setThemeState(next);
    } else {
      runThemeSwap(next, () => setThemeState(next));
    }
    try {
      localStorage.setItem('p2p_theme', next);
      if (options?.syncServer === false) {
        return;
      }
      localStorage.setItem('p2p_theme_dirty', '1');
    } catch {
      if (options?.syncServer === false) return;
    }
    markThemeExplicit();
    pushThemeToServer(next);
  }, []);

  const toggleTheme = useCallback(() => {
    const predicted: ThemeMode = themeNowRef.current === 'light' ? 'dark' : 'light';
    runThemeSwap(predicted, () => setThemeState((prev) => {
      const next: ThemeMode = prev === 'light' ? 'dark' : 'light';
      try {
        localStorage.setItem('p2p_theme', next);
        localStorage.setItem('p2p_theme_dirty', '1');
      } catch {
        // Ignore
      }
      markThemeExplicit();
      pushThemeToServer(next);
      return next;
    }));
  }, []);

  return (
    <ThemeContext.Provider value={{ theme, setTheme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
