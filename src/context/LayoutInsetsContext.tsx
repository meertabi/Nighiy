import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export interface LayoutInsetsValue {
  composerHeight: number;
  navHeight: number;
  safeAreaTop: number;
  safeAreaBottom: number;
  /** Effective bottom chrome inset covering composer/nav bar and home-indicator safe area. */
  bottomInset: number;
  setInset: (kind: 'composer' | 'nav', height: number) => void;
}

const DEFAULT_INSETS: LayoutInsetsValue = {
  composerHeight: 0,
  navHeight: 0,
  safeAreaTop: 0,
  safeAreaBottom: 0,
  bottomInset: 0,
  setInset: () => {},
};

const LayoutInsetsContext = createContext<LayoutInsetsValue>(DEFAULT_INSETS);

function readSafeAreaInsets(): { top: number; bottom: number } {
  if (typeof document === 'undefined' || !document.body) {
    return { top: 0, bottom: 0 };
  }
  const probe = document.createElement('div');
  probe.style.position = 'fixed';
  probe.style.top = '0';
  probe.style.left = '0';
  probe.style.width = '0';
  probe.style.height = '0';
  probe.style.visibility = 'hidden';
  probe.style.pointerEvents = 'none';
  probe.style.paddingTop = 'env(safe-area-inset-top, 0px)';
  probe.style.paddingBottom = 'env(safe-area-inset-bottom, 0px)';
  document.body.appendChild(probe);
  const style = window.getComputedStyle(probe);
  const top = Math.max(0, Math.round(parseFloat(style.paddingTop) || 0));
  const bottom = Math.max(0, Math.round(parseFloat(style.paddingBottom) || 0));
  probe.remove();
  return { top, bottom };
}

export function LayoutInsetsProvider({ children }: { children: React.ReactNode }) {
  const [composerHeight, setComposerHeight] = useState(0);
  const [navHeight, setNavHeight] = useState(0);
  const [safeArea, setSafeArea] = useState<{ top: number; bottom: number }>({ top: 0, bottom: 0 });

  useEffect(() => {
    const update = () => {
      const next = readSafeAreaInsets();
      setSafeArea((prev) =>
        prev.top === next.top && prev.bottom === next.bottom ? prev : next
      );
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);

  const setInset = useCallback((kind: 'composer' | 'nav', height: number) => {
    const rounded = Math.max(0, Math.round(height));
    if (kind === 'composer') {
      setComposerHeight((prev) => (prev === rounded ? prev : rounded));
    } else {
      setNavHeight((prev) => (prev === rounded ? prev : rounded));
    }
  }, []);

  const value = useMemo<LayoutInsetsValue>(() => {
    // Composer bar and bottom dock already include their own safe-area-inset-bottom padding when mounted,
    // so taking max(composer, nav, safeAreaBottom) protects against double-counting while still clearing chrome.
    const bottomInset = Math.max(composerHeight, navHeight, safeArea.bottom);
    return {
      composerHeight,
      navHeight,
      safeAreaTop: safeArea.top,
      safeAreaBottom: safeArea.bottom,
      bottomInset,
      setInset,
    };
  }, [composerHeight, navHeight, safeArea.top, safeArea.bottom, setInset]);

  return (
    <LayoutInsetsContext.Provider value={value}>
      {children}
    </LayoutInsetsContext.Provider>
  );
}

export function useLayoutInsets(): LayoutInsetsValue {
  return useContext(LayoutInsetsContext);
}

/**
 * Observes a bottom chrome element (composer or bottom tab bar) with ResizeObserver
 * and caches its rendered height in LayoutInsetsContext.
 */
export function useRegisterBottomInset(
  kind: 'composer' | 'nav',
  ref: React.RefObject<HTMLElement | null>
): void {
  const { setInset } = useLayoutInsets();

  useEffect(() => {
    const el = ref.current;
    if (!el) {
      setInset(kind, 0);
      return;
    }

    const measure = () => {
      const target = ref.current;
      if (!target) {
        setInset(kind, 0);
        return;
      }
      const rect = target.getBoundingClientRect();
      // Ignore off-screen/hidden elements (display: none yields 0 height).
      setInset(kind, rect.height > 0 ? rect.height : 0);
    };

    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => {
        window.removeEventListener('resize', measure);
        setInset(kind, 0);
      };
    }

    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
      setInset(kind, 0);
    };
  }, [kind, ref, setInset]);
}
