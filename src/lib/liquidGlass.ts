/**
 * Liquid Glass appearance preference.
 *
 * - 'auto' (default): glass is ON for capable devices, OFF for weak devices
 *   (<= 4 CPU cores, <= 4 GB RAM, reduced motion / reduced transparency).
 * - 'on'  : always ON.
 * - 'off' : classic solid look (exactly the old styling).
 *
 * Applies classes on <html>:
 *   lg-on       -> liquid glass materials (CSS in index.css, "LIQUID GLASS 2.0" section)
 *   lg-refract  -> real lens refraction via SVG filter (Chromium only, auth pages only)
 *
 * Device-local only (localStorage). Never synced to the server.
 */
import { useEffect, useState } from 'react';
import { isWeakForGlass, onPerfChange } from './perf';

export type LiquidGlassPref = 'auto' | 'on' | 'off';

const STORAGE_KEY = 'p2p_liquid_glass';
const CHANGE_EVENT = 'p2p-liquid-glass-change';

export function getLiquidGlassPref(): LiquidGlassPref {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === 'on' || v === 'off' || v === 'auto') return v;
  } catch {
    // ignore
  }
  return 'auto';
}

function isWeakDevice(): boolean {
  try {
    // Adaptive tier (src/lib/perf.ts): real hardware hints + live frame-rate probe.
    // Note: iPhones are NOT treated as weak any more just because Safari reports 4 cores.
    if (isWeakForGlass()) return true;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return true;
    if (window.matchMedia?.('(prefers-reduced-transparency: reduce)').matches) return true;
  } catch {
    // ignore
  }
  return false;
}

function supportsBackdrop(): boolean {
  try {
    return (
      typeof CSS !== 'undefined' &&
      (CSS.supports('backdrop-filter', 'blur(2px)') || CSS.supports('-webkit-backdrop-filter', 'blur(2px)'))
    );
  } catch {
    return false;
  }
}

function isChromium(): boolean {
  const ua = navigator.userAgent || '';
  const isAppleWebKitOnly = /AppleWebKit/.test(ua) && !/Chrome\/|Chromium\/|Edg\//.test(ua);
  if (isAppleWebKitOnly) return false; // iOS / Safari: blur glass only, no SVG refraction
  return /Chrome\/|Chromium\/|Edg\//.test(ua);
}

export function isLiquidGlassActive(pref: LiquidGlassPref = getLiquidGlassPref()): boolean {
  if (pref === 'off') return false;
  if (!supportsBackdrop()) return false;
  if (pref === 'on') return true;
  return !isWeakDevice();
}

export function applyLiquidGlass(pref: LiquidGlassPref = getLiquidGlassPref()): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const on = isLiquidGlassActive(pref);
  root.classList.toggle('lg-on', on);
  root.classList.toggle('lg-refract', on && isChromium() && !isWeakDevice());
}

export function setLiquidGlassPref(pref: LiquidGlassPref): void {
  try {
    localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    // ignore
  }
  applyLiquidGlass(pref);
  try {
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: pref }));
  } catch {
    // ignore
  }
}

let initialized = false;
let specularBound = false;

function bindSpecularTracker(): void {
  if (specularBound || typeof window === 'undefined') return;
  if (!window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) return;
  specularBound = true;
  let rafId = 0;
  let lastX = 0;
  let lastY = 0;
  let lastTarget: HTMLElement | null = null;
  const SELECTOR = '.lg-card, .lg-tile, .lg-strip, .lg-pill-btn';

  const flush = () => {
    rafId = 0;
    const root = document.documentElement;
    if (!root.classList.contains('lg-on') || root.classList.contains('perf-lite')) return;
    const el = lastTarget;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const mx = Math.max(0, Math.min(100, ((lastX - r.left) / r.width) * 100));
    const my = Math.max(0, Math.min(100, ((lastY - r.top) / r.height) * 100));
    el.style.setProperty('--lg-mx', `${mx.toFixed(1)}%`);
    el.style.setProperty('--lg-my', `${my.toFixed(1)}%`);
  };

  window.addEventListener(
    'pointermove',
    (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      const target = (e.target as HTMLElement | null)?.closest?.(SELECTOR) as HTMLElement | null;
      if (!target) return;
      lastTarget = target;
      lastX = e.clientX;
      lastY = e.clientY;
      if (!rafId) rafId = window.requestAnimationFrame(flush);
    },
    { passive: true }
  );
}

/** Call once at startup (main.tsx), before the first render, to avoid a style flash. */
export function initLiquidGlass(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  applyLiquidGlass();
  bindSpecularTracker();
  try {
    window.matchMedia?.('(prefers-reduced-motion: reduce)').addEventListener?.('change', () => applyLiquidGlass());
  } catch {
    // ignore
  }
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) applyLiquidGlass();
  });
  // Re-evaluate when the adaptive performance tier changes (slow fps, thermal, low battery).
  onPerfChange(() => {
    applyLiquidGlass();
    try {
      window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: getLiquidGlassPref() }));
    } catch {
      // ignore
    }
  });
}

/** React hook for the settings UI. */
export function useLiquidGlassPref(): [LiquidGlassPref, (p: LiquidGlassPref) => void, boolean] {
  const [pref, setPref] = useState<LiquidGlassPref>(() => getLiquidGlassPref());
  const [active, setActive] = useState<boolean>(() => isLiquidGlassActive());
  useEffect(() => {
    const onChange = () => {
      setPref(getLiquidGlassPref());
      setActive(isLiquidGlassActive());
    };
    window.addEventListener(CHANGE_EVENT, onChange);
    return () => window.removeEventListener(CHANGE_EVENT, onChange);
  }, []);
  return [pref, setLiquidGlassPref, active];
}
