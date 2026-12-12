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
 * World-class theme switch: when the user taps Light/Dark, the new theme spreads as a
 * smooth circle from the finger (View Transitions API, like iOS/Telegram).
 * Feature-detected: browsers without support, reduced motion, potato mode (perf-lite),
 * hidden tabs and programmatic changes simply switch instantly exactly as before.
 */
let lastThemePointer: { x: number; y: number } | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointerdown',
    (e) => {
      lastThemePointer = { x: e.clientX, y: e.clientY };
    },
    { passive: true, capture: true }
  );
}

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
  const w = window.innerWidth;
  const h = window.innerHeight;
  const x = lastThemePointer ? lastThemePointer.x : w / 2;
  const y = lastThemePointer ? lastThemePointer.y : h / 2;
  const radius = Math.hypot(Math.max(x, w - x), Math.max(y, h - y));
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
  transition.ready
    .then(() => {
      root.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 480, easing: 'cubic-bezier(0.22, 0.8, 0.2, 1)', pseudoElement: '::view-transition-new(root)' }
      );
    })
    .catch(() => {});
  transition.finished
    .catch(() => {})
    .then(() => root.classList.remove('vt-theme'));
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem('p2p_theme');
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

    if (getAuthToken()) {
      apiRequest('/settings', {
        method: 'PUT',
        body: JSON.stringify({ theme: next }),
      })
        .then(() => {
          try {
            localStorage.removeItem('p2p_theme_dirty');
          } catch {
            // Ignore
          }
        })
        .catch(() => {});
    }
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
      if (getAuthToken()) {
        apiRequest('/settings', {
          method: 'PUT',
          body: JSON.stringify({ theme: next }),
        })
          .then(() => {
            try {
              localStorage.removeItem('p2p_theme_dirty');
            } catch {
              // Ignore
            }
          })
          .catch(() => {});
      }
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
