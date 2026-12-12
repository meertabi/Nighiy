# P2P Chats: Liquid Glass UI (visual-only update)

**For Google AI Studio.** Apply EVERYTHING in this one file. It was written against the repo at commit `c02d8bb` and it was tested: `npm run lint` (tsc) passes and `npm run build` passes.

## Golden rule: visual change only
- Do NOT change any layout, routes, API calls, auth logic, validation, Turnstile, text copy, features or the theme system (`ThemeContext`, `p2p_theme`, `.dark`).
- Do NOT add new features (for example, no "keep me signed in" switch).
- Do NOT add npm packages. Only React, `motion/react` and the existing Tailwind are used.
- The ONLY new things are: CSS glass styling, an animated background on the Sign In / Create Account pages, a liquid "gooey" submit button, a Sign In | Create Account segmented switch (it just navigates between the two existing pages), and a device-local "Liquid Glass Effects: Auto / On / Off" row in Account Settings.

## How it works
- `src/lib/liquidGlass.ts` decides if glass is ON and adds the class `lg-on` to `<html>` (plus `lg-refract` on capable Chromium devices for real lens refraction).
- **Auto (default):** ON for capable devices; OFF on weak devices (4 CPU cores or less, 4 GB RAM or less), with reduced-motion / reduced-transparency, or without `backdrop-filter` support. This keeps cheap phones fast.
- The user can force On or Off in Account Settings. It is saved in `localStorage` key `p2p_liquid_glass` (device only, nothing is sent to the server).
- Every glass CSS rule is scoped under `html.lg-on`. **When it is OFF, the app looks exactly like it does today** (the liquid button falls back to the normal solid `#00A884` button and the auth background is hidden).
- Inside the app, the existing `.ios-glass-bar`, `.ios-glass-pill`, `.ios-glass-btn` and `.ios-glass-sheet` classes get real translucent glass (blur + saturation + light rim). So headers, the composer pill, the bottom dock, round buttons and menus/sheets become liquid glass with **no JSX changes in ChatWorkspace**.
- Plus: the bottom dock active lens, toasts and confirm dialogs get the glass look.

---

## Part 1: Create 4 new files (full contents)

### NEW FILE `src/lib/liquidGlass.ts`

```tsx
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
    const nav = navigator as Navigator & { deviceMemory?: number };
    const cores = typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : 8;
    const mem = typeof nav.deviceMemory === 'number' ? nav.deviceMemory : 8;
    if (cores <= 4 || mem <= 4) return true;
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
/** Call once at startup (main.tsx), before the first render, to avoid a style flash. */
export function initLiquidGlass(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  applyLiquidGlass();
  try {
    window.matchMedia?.('(prefers-reduced-motion: reduce)').addEventListener?.('change', () => applyLiquidGlass());
  } catch {
    // ignore
  }
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) applyLiquidGlass();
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
```

### NEW FILE `src/components/LiquidButton.tsx`

```tsx
import React, { useEffect, useId, useRef } from 'react';

/**
 * Liquid button: a pill-shaped button whose outline is a spring-mass "jelly".
 * The outline wobbles when the pointer moves near it, on enter/leave and on press.
 *
 * Performance:
 * - Pure SVG path (~40 points). The animation loop only runs while the jelly is moving
 *   and stops completely when it settles (zero CPU when idle).
 * - When Liquid Glass is OFF (<html> has no `lg-on` class) the SVG is hidden by CSS and the
 *   button falls back to the classic solid brand button. No physics runs.
 */
type Tone = 'brand' | 'danger';

export interface LiquidButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: Tone;
  children: React.ReactNode;
}

interface Pt {
  x: number;
  y: number;
  nx: number;
  ny: number;
  d: number;
  v: number;
}

const PAD = 22;

const TONES: Record<Tone, { a: string; b: string; c: string; glow: string }> = {
  brand: { a: '#25D366', b: '#00A884', c: '#00806A', glow: 'rgba(0,168,132,0.45)' },
  danger: { a: '#FF7A7A', b: '#EF4444', c: '#B91C1C', glow: 'rgba(239,68,68,0.45)' },
};

function glassOn(): boolean {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('lg-on');
}

export function LiquidButton({ tone = 'brand', className = '', children, disabled, ...rest }: LiquidButtonProps) {
  const uid = useId().replace(/:/g, '');
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const bodyRef = useRef<SVGPathElement | null>(null);
  const shineRef = useRef<SVGPathElement | null>(null);
  const rimRef = useRef<SVGPathElement | null>(null);
  const ptsRef = useRef<Pt[]>([]);
  const rafRef = useRef<number | null>(null);
  const rectRef = useRef<DOMRect | null>(null);
  const lastPtrRef = useRef<{ x: number; y: number } | null>(null);
  const disabledRef = useRef<boolean>(Boolean(disabled));
  disabledRef.current = Boolean(disabled);

  const t = TONES[tone];

  useEffect(() => {
    const btn = btnRef.current;
    if (!btn) return;

    const buildPath = (scale: number, inset: number): string => {
      const P = ptsRef.current.map((q) => [q.x + q.nx * (q.d * scale - inset), q.y + q.ny * (q.d * scale - inset)]);
      const n = P.length;
      if (!n) return '';
      const mid = (i: number) => {
        const a = P[i % n];
        const b = P[(i + 1) % n];
        return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      };
      const m0 = mid(0);
      let s = `M${m0[0].toFixed(2)},${m0[1].toFixed(2)}`;
      for (let i = 1; i <= n; i += 1) {
        const c = P[i % n];
        const e = mid(i);
        s += `Q${c[0].toFixed(2)},${c[1].toFixed(2)} ${e[0].toFixed(2)},${e[1].toFixed(2)}`;
      }
      return `${s}Z`;
    };

    const draw = () => {
      bodyRef.current?.setAttribute('d', buildPath(1, 0));
      rimRef.current?.setAttribute('d', buildPath(1, 0.5));
      shineRef.current?.setAttribute('d', buildPath(0.8, 3));
    };

    const build = () => {
      const r = btn.getBoundingClientRect();
      rectRef.current = r;
      const w = r.width;
      const h = r.height;
      if (w < 10 || h < 10) return;
      const R = h / 2;
      const straight = Math.max(0, w - 2 * R);
      const per = 2 * straight + 2 * Math.PI * R;
      const N = Math.max(28, Math.min(64, Math.round(per / 9)));
      const pts: Pt[] = [];
      for (let i = 0; i < N; i += 1) {
        let s = (i / N) * per;
        let x: number;
        let y: number;
        let nx: number;
        let ny: number;
        if (s < straight) {
          x = R + s; y = 0; nx = 0; ny = -1;
        } else if ((s -= straight) < Math.PI * R) {
          const a = -Math.PI / 2 + s / R;
          x = w - R + Math.cos(a) * R; y = R + Math.sin(a) * R; nx = Math.cos(a); ny = Math.sin(a);
        } else if ((s -= Math.PI * R) < straight) {
          x = w - R - s; y = h; nx = 0; ny = 1;
        } else {
          s -= straight;
          const a = Math.PI / 2 + s / R;
          x = R + Math.cos(a) * R; y = R + Math.sin(a) * R; nx = Math.cos(a); ny = Math.sin(a);
        }
        pts.push({ x: x + PAD, y: y + PAD, nx, ny, d: 0, v: 0 });
      }
      ptsRef.current = pts;
      draw();
    };

    const step = () => {
      rafRef.current = null;
      const pts = ptsRef.current;
      const n = pts.length;
      if (!n) return;
      let energy = 0;
      for (let i = 0; i < n; i += 1) {
        const q = pts[i];
        const a = pts[(i - 1 + n) % n];
        const b = pts[(i + 1) % n];
        q.v += -q.d * 0.085 + ((a.d + b.d) / 2 - q.d) * 0.18;
        q.v *= 0.86;
      }
      for (const q of pts) {
        q.d = Math.max(-14, Math.min(16, q.d + q.v));
        energy += Math.abs(q.v) + Math.abs(q.d) * 0.1;
      }
      draw();
      if (energy > 0.05) {
        rafRef.current = requestAnimationFrame(step);
      } else {
        for (const q of pts) { q.d = 0; q.v = 0; }
        draw();
      }
    };

    const kick = () => {
      if (rafRef.current === null) rafRef.current = requestAnimationFrame(step);
    };

    const pokeAt = (clientX: number, clientY: number, strength: number) => {
      if (!glassOn() || disabledRef.current) return;
      const r = rectRef.current || btn.getBoundingClientRect();
      const x = clientX - r.left + PAD;
      const y = clientY - r.top + PAD;
      for (const q of ptsRef.current) {
        const f = Math.max(0, 1 - Math.hypot(q.x - x, q.y - y) / 90);
        q.v += strength * 7 * f * f;
      }
      kick();
    };

    const onWindowMove = (e: PointerEvent) => {
      const last = lastPtrRef.current;
      lastPtrRef.current = { x: e.clientX, y: e.clientY };
      if (!last || !glassOn() || disabledRef.current) return;
      const r = rectRef.current;
      if (!r) return;
      if (e.clientX < r.left - 70 || e.clientX > r.right + 70 || e.clientY < r.top - 70 || e.clientY > r.bottom + 70) return;
      const vx = e.clientX - last.x;
      const vy = e.clientY - last.y;
      if (Math.hypot(vx, vy) < 0.2) return;
      const x = e.clientX - r.left + PAD;
      const y = e.clientY - r.top + PAD;
      let touched = false;
      for (const q of ptsRef.current) {
        const dist = Math.hypot(q.x - x, q.y - y);
        if (dist > 70) continue;
        const f = 1 - dist / 70;
        const along = vx * q.nx + vy * q.ny;
        q.v += Math.max(-8, Math.min(8, along * 0.32)) * f * f;
        touched = true;
      }
      if (touched) kick();
    };

    const refreshRect = () => {
      rectRef.current = btn.getBoundingClientRect();
    };
    const onDown = (e: PointerEvent) => pokeAt(e.clientX, e.clientY, 1);
    const onEnter = (e: PointerEvent) => { refreshRect(); pokeAt(e.clientX, e.clientY, 0.5); };
    const onLeave = (e: PointerEvent) => pokeAt(e.clientX, e.clientY, -0.6);

    build();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => build()) : null;
    ro?.observe(btn);
    btn.addEventListener('pointerdown', onDown);
    btn.addEventListener('pointerenter', onEnter);
    btn.addEventListener('pointerleave', onLeave);
    window.addEventListener('pointermove', onWindowMove, { passive: true });
    window.addEventListener('scroll', refreshRect, { passive: true, capture: true });
    window.addEventListener('resize', refreshRect, { passive: true });

    return () => {
      ro?.disconnect();
      btn.removeEventListener('pointerdown', onDown);
      btn.removeEventListener('pointerenter', onEnter);
      btn.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('pointermove', onWindowMove);
      window.removeEventListener('scroll', refreshRect, { capture: true } as EventListenerOptions);
      window.removeEventListener('resize', refreshRect);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, []);

  return (
    <button
      ref={btnRef}
      disabled={disabled}
      data-tone={tone}
      className={`lg-liquid-btn ${className}`}
      {...rest}
    >
      <svg className="lg-liquid-shape" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id={`${uid}g`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor={t.a} />
            <stop offset="0.55" stopColor={t.b} />
            <stop offset="1" stopColor={t.c} />
          </linearGradient>
          <linearGradient id={`${uid}s`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fff" stopOpacity="0.5" />
            <stop offset="0.45" stopColor="#fff" stopOpacity="0.06" />
            <stop offset="1" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
          <filter id={`${uid}f`} x="-30%" y="-60%" width="160%" height="220%">
            <feDropShadow dx="0" dy="8" stdDeviation="9" floodColor={t.glow} floodOpacity="1" />
          </filter>
        </defs>
        <path ref={bodyRef} fill={`url(#${uid}g)`} filter={`url(#${uid}f)`} />
        <path ref={shineRef} fill={`url(#${uid}s)`} />
        <path ref={rimRef} fill="none" stroke="rgba(255,255,255,0.55)" strokeWidth="1" />
      </svg>
      <span className="lg-liquid-label">{children}</span>
    </button>
  );
}
```

### NEW FILE `src/components/GlassAuthBackdrop.tsx`

```tsx
import React from 'react';
import { motion } from 'motion/react';

/**
 * Background scene for the Sign In / Create Account pages.
 * Gives the liquid-glass card something colourful to blur/refract.
 * - Pure CSS (no images, no canvas). Blobs only animate when Liquid Glass is ON
 *   (html.lg-on) and the user has not asked for reduced motion.
 * - Also mounts the SVG filter `#lg-refract` used for real lens refraction
 *   (Chromium only, enabled by html.lg-refract).
 */
export function GlassAuthBackdrop() {
  return (
    <>
      <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: 'absolute' }}>
        <filter id="lg-refract" x="-10%" y="-10%" width="120%" height="120%" colorInterpolationFilters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency="0.006 0.009" numOctaves={2} seed={7} result="noise" />
          <feGaussianBlur in="noise" stdDeviation="2" result="soft" />
          <feDisplacementMap in="SourceGraphic" in2="soft" scale="34" xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </svg>
      <div className="lg-auth-scene" aria-hidden="true">
        <div className="lg-blob lg-blob-1" />
        <div className="lg-blob lg-blob-2" />
        <div className="lg-blob lg-blob-3" />
        <div className="lg-blob lg-blob-4" />
        <div className="lg-dots" />
        <div className="lg-orb lg-orb-1" />
        <div className="lg-orb lg-orb-2" />
        <div className="lg-deco lg-deco-1">Hey! Call me when free 📞</div>
        <div className="lg-deco lg-deco-alt lg-deco-2">File received · 2.4 GB ✓✓</div>
        <div className="lg-deco lg-deco-alt lg-deco-3">Encrypted on device 🔒</div>
        <div className="lg-deco lg-deco-4">Miko: Welcome back! ✨</div>
      </div>
    </>
  );
}

const SWITCH_FLAG = 'p2p_auth_switch_at';

interface AuthModeSwitchProps {
  mode: 'login' | 'register';
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
}

/** iOS-style segmented control "Sign In | Create Account" with a sliding liquid thumb. */
export function AuthModeSwitch({ mode, onNavigate }: AuthModeSwitchProps) {
  // Animate the thumb only when the user arrived here by tapping this switch.
  const [cameFromSwitch] = React.useState(() => {
    try {
      const at = Number(sessionStorage.getItem(SWITCH_FLAG) || '0');
      sessionStorage.removeItem(SWITCH_FLAG);
      return Date.now() - at < 4000;
    } catch {
      return false;
    }
  });

  const go = (target: 'login' | 'register') => {
    if (target === mode) return;
    try {
      sessionStorage.setItem(SWITCH_FLAG, String(Date.now()));
    } catch {
      // ignore
    }
    onNavigate(target === 'login' ? '/login' : '/register', { replace: true });
  };

  const own = mode === 'login' ? '0%' : '100%';
  const other = mode === 'login' ? '100%' : '0%';

  return (
    <div className="lg-seg" role="tablist" aria-label="Account">
      <motion.div
        className="lg-seg-thumb"
        initial={cameFromSwitch ? { x: other, scaleX: 1, scaleY: 1 } : false}
        animate={
          cameFromSwitch
            ? { x: own, scaleX: [1, 1.22, 0.96, 1], scaleY: [1, 0.86, 1.04, 1] }
            : { x: own }
        }
        transition={{
          x: { type: 'spring', stiffness: 420, damping: 30, mass: 0.8 },
          scaleX: { duration: 0.55, ease: 'easeOut' },
          scaleY: { duration: 0.55, ease: 'easeOut' },
        }}
      />
      <button
        type="button"
        role="tab"
        aria-selected={mode === 'login'}
        onClick={() => go('login')}
        className={`lg-seg-btn ${mode === 'login' ? 'is-on' : ''}`}
      >
        Sign In
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={mode === 'register'}
        onClick={() => go('register')}
        className={`lg-seg-btn ${mode === 'register' ? 'is-on' : ''}`}
      >
        Create Account
      </button>
    </div>
  );
}
```

### NEW FILE `src/components/LiquidGlassSettingRow.tsx`

```tsx
import React from 'react';
import { useLiquidGlassPref, type LiquidGlassPref } from '../lib/liquidGlass.ts';

const OPTIONS: { value: LiquidGlassPref; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
];

/** Settings row: Liquid Glass effects Auto / On / Off (saved on this device only). */
export function LiquidGlassSettingRow() {
  const [pref, setPref, active] = useLiquidGlassPref();
  return (
    <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div>
        <p className="text-[15px] font-medium text-slate-900 dark:text-white">Liquid Glass Effects</p>
        <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
          {pref === 'auto'
            ? `Auto: ${active ? 'on for this device' : 'off to keep this device fast'}.`
            : 'Saved on this device only.'}
        </p>
      </div>
      <div className="inline-flex items-center gap-1 p-1 rounded-full bg-black/[0.06] dark:bg-zinc-800 shrink-0 self-start sm:self-center">
        {OPTIONS.map((o) => (
          <button
            key={o.value}
            type="button"
            onClick={() => setPref(o.value)}
            className={`px-3.5 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 min-h-[34px] transition-all ${
              pref === o.value ? 'bg-[#21C063] text-white shadow-xs' : 'text-slate-600 dark:text-zinc-300'
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}
```

---

## Part 2: `src/index.css`: append this block at the VERY END of the file

Do not change anything that is already in `index.css`. Just paste this at the end.

```css
/* ========================================================================== */
/* LIQUID GLASS 2.0                                                            */
/* Everything below only changes the look when <html> has the `lg-on` class    */
/* (set by src/lib/liquidGlass.ts). With Liquid Glass OFF the app looks exactly */
/* like before. No layout/position/transform rules are overridden here.        */
/* ========================================================================== */

/* ---- New components (layered so Tailwind utilities can still override) ---- */
@layer components {
  .lg-liquid-btn {
    position: relative;
    isolation: isolate;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    background: transparent;
    color: #fff;
    font-weight: 600;
    cursor: pointer;
    -webkit-user-select: none;
    user-select: none;
  }
  .lg-liquid-shape {
    position: absolute;
    left: -22px;
    top: -22px;
    width: calc(100% + 44px);
    height: calc(100% + 44px);
    overflow: visible;
    pointer-events: none;
    z-index: 0;
  }
  .lg-liquid-label {
    position: relative;
    z-index: 1;
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.22);
    transition: transform 0.3s cubic-bezier(0.3, 1.6, 0.5, 1);
  }
  .lg-liquid-btn:active .lg-liquid-label { transform: scale(0.96); }
  .lg-liquid-btn:disabled { opacity: 0.6; cursor: default; }
  .lg-liquid-btn:focus-visible { outline: 2px solid #25D366; outline-offset: 4px; border-radius: 9999px; }

  /* Segmented control (auth pages) */
  .lg-seg {
    position: relative;
    display: grid;
    grid-template-columns: 1fr 1fr;
    padding: 4px;
    border-radius: 9999px;
    background: rgba(15, 60, 45, 0.07);
    box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.08);
  }
  .dark .lg-seg {
    background: rgba(0, 0, 0, 0.25);
    box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.35), inset 0 -1px 0 rgba(255, 255, 255, 0.06);
  }
  .lg-seg-thumb {
    position: absolute;
    top: 4px;
    bottom: 4px;
    left: 4px;
    width: calc(50% - 4px);
    border-radius: 9999px;
    background: #fff;
    box-shadow: 0 4px 14px -6px rgba(0, 0, 0, 0.3), inset 0 1px 0 rgba(255, 255, 255, 0.9);
    z-index: 0;
  }
  .dark .lg-seg-thumb {
    background: #2A3942;
    box-shadow: 0 6px 16px -6px rgba(0, 0, 0, 0.6), inset 0 1px 0 rgba(255, 255, 255, 0.14);
  }
  .lg-seg-btn {
    position: relative;
    z-index: 1;
    min-height: 40px;
    border: 0;
    background: transparent;
    font-size: 14px;
    font-weight: 650;
    color: rgb(71 85 105);
    cursor: pointer;
    transition: color 0.25s;
  }
  .dark .lg-seg-btn { color: rgb(148 163 184); }
  .lg-seg-btn.is-on { color: rgb(15 23 42); }
  .dark .lg-seg-btn.is-on { color: #fff; }

  /* Auth background scene */
  .lg-auth-scene {
    position: fixed;
    inset: 0;
    z-index: 0;
    overflow: hidden;
    pointer-events: none;
    background: #EEF6F2;
  }
  .dark .lg-auth-scene { background: #070D0B; }
  .lg-blob { position: absolute; border-radius: 9999px; will-change: transform; }
  .lg-blob-1 { width: 70vmax; height: 70vmax; left: -22vmax; top: -26vmax;
    background: radial-gradient(circle, rgba(0, 168, 132, 0.55), rgba(0, 168, 132, 0) 62%); }
  .lg-blob-2 { width: 58vmax; height: 58vmax; right: -22vmax; top: 8vh;
    background: radial-gradient(circle, rgba(251, 146, 60, 0.40), rgba(251, 146, 60, 0) 62%); }
  .lg-blob-3 { width: 55vmax; height: 55vmax; left: 8vw; bottom: -30vmax;
    background: radial-gradient(circle, rgba(99, 102, 241, 0.28), rgba(99, 102, 241, 0) 65%); }
  .lg-blob-4 { width: 38vmax; height: 38vmax; right: 4vw; bottom: -8vmax;
    background: radial-gradient(circle, rgba(37, 211, 102, 0.40), rgba(37, 211, 102, 0) 62%); }
  .dark .lg-blob-1 { background: radial-gradient(circle, rgba(0, 168, 132, 0.80), rgba(0, 168, 132, 0) 62%); }
  .dark .lg-blob-2 { background: radial-gradient(circle, rgba(176, 83, 57, 0.70), rgba(176, 83, 57, 0) 62%); }
  .dark .lg-blob-3 { background: radial-gradient(circle, rgba(42, 48, 70, 0.95), rgba(42, 48, 70, 0) 65%); }
  .dark .lg-blob-4 { background: radial-gradient(circle, rgba(37, 211, 102, 0.45), rgba(37, 211, 102, 0) 62%); }
  .lg-dots {
    position: absolute;
    inset: -10%;
    background-image: radial-gradient(rgba(6, 95, 70, 0.16) 1.2px, transparent 1.3px);
    background-size: 26px 26px;
    -webkit-mask-image: radial-gradient(ellipse at 50% 45%, #000 30%, transparent 75%);
    mask-image: radial-gradient(ellipse at 50% 45%, #000 30%, transparent 75%);
  }
  .dark .lg-dots { background-image: radial-gradient(rgba(255, 255, 255, 0.14) 1.2px, transparent 1.3px); }
  .lg-orb {
    position: absolute;
    border-radius: 9999px;
    background: radial-gradient(circle at 30% 28%, rgba(255, 255, 255, 0.65), rgba(255, 255, 255, 0.08) 40%, rgba(255, 255, 255, 0.02) 70%);
    border: 1px solid rgba(255, 255, 255, 0.3);
  }
  .lg-orb-1 { width: 120px; height: 120px; left: -40px; top: 70px; }
  .lg-orb-2 { width: 150px; height: 150px; right: -55px; top: 40%; }
  .lg-deco {
    position: absolute;
    padding: 9px 14px;
    border-radius: 20px 20px 20px 6px;
    font-size: 13px;
    font-weight: 600;
    white-space: nowrap;
    color: #fff;
    background: linear-gradient(135deg, #25D366, #00A884);
    box-shadow: 0 10px 28px -8px rgba(0, 0, 0, 0.3);
  }
  .lg-deco-alt { color: #1d2a25; background: linear-gradient(135deg, #fff, #E7EEEA); border-radius: 20px 20px 6px 20px; }
  .lg-deco-1 { left: 6vw; top: 22vh; }
  .lg-deco-2 { right: 6vw; top: 30vh; }
  .lg-deco-3 { left: 10vw; bottom: 16vh; }
  .lg-deco-4 { right: 9vw; bottom: 22vh; }
  @media (max-width: 1023px) { .lg-deco { display: none; } }
}

/* ---- Classic fallback for the liquid button when glass is OFF ---- */
html:not(.lg-on) .lg-liquid-shape { display: none; }
html:not(.lg-on) .lg-liquid-btn { background: #00A884; border-radius: 0.75rem; }
html:not(.lg-on) .lg-liquid-btn:hover { background: #008f70; }
html:not(.lg-on) .lg-liquid-btn[data-tone='danger'] { background: #DC2626; }
html:not(.lg-on) .lg-liquid-label { text-shadow: none; }

/* ---- Motion (only with glass ON) ---- */
@keyframes lg-float-a { 0%, 100% { transform: translate(0, 0) scale(1); } 50% { transform: translate(8vw, 6vh) scale(1.08); } }
@keyframes lg-float-b { 0%, 100% { transform: translate(0, 0) scale(1); } 50% { transform: translate(-10vw, 8vh) scale(0.92); } }
@keyframes lg-float-c { 0%, 100% { transform: translate(0, 0); } 50% { transform: translate(6vw, -8vh); } }
@keyframes lg-bob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-12px); } }
html.lg-on .lg-blob-1 { animation: lg-float-a 22s ease-in-out infinite; }
html.lg-on .lg-blob-2 { animation: lg-float-b 26s ease-in-out infinite; }
html.lg-on .lg-blob-3 { animation: lg-float-c 30s ease-in-out infinite; }
html.lg-on .lg-blob-4 { animation: lg-float-a 24s ease-in-out infinite reverse; }
html.lg-on .lg-deco { animation: lg-bob 9s ease-in-out infinite; }
html.lg-on .lg-deco-2 { animation-delay: -3s; }
html.lg-on .lg-deco-3 { animation-delay: -5s; }
html.lg-on .lg-deco-4 { animation-delay: -1.5s; }

/* ---- Shared glass recipe ---- */
/* Auth card */
html.lg-on .lg-card {
  border: 1px solid transparent;
  border-radius: 2rem;
  background:
    linear-gradient(rgba(255, 255, 255, 0.46), rgba(255, 255, 255, 0.46)) padding-box,
    linear-gradient(140deg, #fff, rgba(255, 255, 255, 0.35) 30%, rgba(255, 255, 255, 0.12) 55%, rgba(255, 255, 255, 0.6) 85%, #fff) border-box;
  -webkit-backdrop-filter: blur(24px) saturate(180%);
  backdrop-filter: blur(24px) saturate(180%);
  box-shadow:
    0 30px 70px -25px rgba(10, 60, 40, 0.35),
    0 8px 24px -12px rgba(10, 60, 40, 0.22),
    inset 0 1px 0 rgba(255, 255, 255, 0.9),
    inset 0 18px 40px -24px rgba(255, 255, 255, 0.6);
}
html.lg-on.dark .lg-card {
  background:
    linear-gradient(rgba(20, 30, 27, 0.42), rgba(20, 30, 27, 0.42)) padding-box,
    linear-gradient(140deg, rgba(255, 255, 255, 0.6), rgba(255, 255, 255, 0.08) 30%, rgba(255, 255, 255, 0) 55%, rgba(255, 255, 255, 0.28) 85%, rgba(255, 255, 255, 0.55)) border-box;
  box-shadow:
    0 30px 80px -20px rgba(0, 0, 0, 0.6),
    0 10px 30px -10px rgba(0, 0, 0, 0.4),
    inset 0 1px 0 rgba(255, 255, 255, 0.25),
    inset 0 18px 40px -26px rgba(255, 255, 255, 0.3);
}
/* Real lens refraction (Chromium). If url() is unsupported the line is ignored. */
html.lg-on.lg-refract .lg-card.lg-lens {
  -webkit-backdrop-filter: blur(24px) saturate(180%);
  backdrop-filter: url(#lg-refract) blur(14px) saturate(180%);
}

/* Auth inputs */
html.lg-on .lg-field {
  border-radius: 1rem;
  background: rgba(255, 255, 255, 0.55);
  border-color: rgba(15, 40, 30, 0.1);
  box-shadow: inset 0 2px 5px rgba(0, 0, 0, 0.06);
  transition: border-color 0.2s, box-shadow 0.25s, background-color 0.2s;
}
html.lg-on.dark .lg-field {
  background: rgba(255, 255, 255, 0.06);
  border-color: rgba(255, 255, 255, 0.14);
  box-shadow: inset 0 2px 6px rgba(0, 0, 0, 0.25), inset 0 -1px 0 rgba(255, 255, 255, 0.05);
}
html.lg-on .lg-field:focus {
  border-color: rgba(37, 211, 102, 0.75);
  background: rgba(255, 255, 255, 0.75);
  box-shadow: 0 0 0 4px rgba(0, 168, 132, 0.2), inset 0 2px 5px rgba(0, 0, 0, 0.05);
}
html.lg-on.dark .lg-field:focus { background: rgba(255, 255, 255, 0.1); }

/* Glass segmented thumb */
html.lg-on .lg-seg-thumb {
  background: rgba(255, 255, 255, 0.72);
  -webkit-backdrop-filter: blur(8px) saturate(180%);
  backdrop-filter: blur(8px) saturate(180%);
  box-shadow: inset 0 1px 0 #fff, inset 0 -1px 0 rgba(255, 255, 255, 0.5), 0 6px 18px -6px rgba(0, 0, 0, 0.25);
}
html.lg-on.dark .lg-seg-thumb {
  background: rgba(255, 255, 255, 0.13);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35), inset 0 -1px 0 rgba(255, 255, 255, 0.08), 0 6px 18px -6px rgba(0, 0, 0, 0.5);
}

/* Public navbar (sticky; page content scrolls under it) */
html.lg-on .lg-nav-glass {
  background: rgba(255, 255, 255, 0.55);
  -webkit-backdrop-filter: blur(20px) saturate(180%);
  backdrop-filter: blur(20px) saturate(180%);
  border-bottom-color: rgba(255, 255, 255, 0.55);
  box-shadow: inset 0 -1px 0 rgba(0, 0, 0, 0.05), 0 8px 24px -18px rgba(0, 0, 0, 0.25);
}
html.lg-on.dark .lg-nav-glass {
  background: rgba(17, 27, 33, 0.5);
  border-bottom-color: rgba(255, 255, 255, 0.08);
  box-shadow: inset 0 -1px 0 rgba(255, 255, 255, 0.05), 0 8px 24px -18px rgba(0, 0, 0, 0.6);
}
html.lg-on .lg-footer-glass {
  background: rgba(255, 255, 255, 0.5);
  -webkit-backdrop-filter: blur(16px) saturate(160%);
  backdrop-filter: blur(16px) saturate(160%);
}
html.lg-on.dark .lg-footer-glass { background: rgba(17, 27, 33, 0.5); }

/* Glass secondary pill buttons (landing page "Sign In", theme toggle) */
html.lg-on .lg-pill-btn {
  border: 1px solid transparent;
  background:
    linear-gradient(rgba(255, 255, 255, 0.55), rgba(255, 255, 255, 0.55)) padding-box,
    linear-gradient(140deg, #fff, rgba(255, 255, 255, 0.3) 40%, rgba(255, 255, 255, 0.7)) border-box;
  -webkit-backdrop-filter: blur(14px) saturate(180%);
  backdrop-filter: blur(14px) saturate(180%);
  box-shadow: inset 0 1px 0 #fff, 0 6px 18px -10px rgba(0, 0, 0, 0.3);
}
html.lg-on.dark .lg-pill-btn {
  background:
    linear-gradient(rgba(255, 255, 255, 0.07), rgba(255, 255, 255, 0.07)) padding-box,
    linear-gradient(140deg, rgba(255, 255, 255, 0.45), rgba(255, 255, 255, 0.06) 40%, rgba(255, 255, 255, 0.3)) border-box;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.2), 0 6px 18px -10px rgba(0, 0, 0, 0.6);
}

/* ---- Inside the app: upgrade the existing iOS glass utilities ---- */
html.lg-on .ios-glass-bar {
  background: rgba(255, 255, 255, 0.64);
  -webkit-backdrop-filter: blur(20px) saturate(180%);
  backdrop-filter: blur(20px) saturate(180%);
}
html.lg-on.dark .ios-glass-bar { background: rgba(18, 18, 20, 0.6); }

html.lg-on .ios-glass-pill {
  border: 1px solid transparent;
  background:
    linear-gradient(rgba(255, 255, 255, 0.6), rgba(255, 255, 255, 0.6)) padding-box,
    linear-gradient(140deg, #fff, rgba(255, 255, 255, 0.35) 35%, rgba(255, 255, 255, 0.15) 60%, rgba(255, 255, 255, 0.8)) border-box;
  -webkit-backdrop-filter: blur(18px) saturate(190%);
  backdrop-filter: blur(18px) saturate(190%);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.85),
    inset 0 -1px 0 rgba(255, 255, 255, 0.3),
    0 10px 30px -12px rgba(0, 0, 0, 0.22);
}
html.lg-on.dark .ios-glass-pill {
  background:
    linear-gradient(rgba(32, 32, 36, 0.55), rgba(32, 32, 36, 0.55)) padding-box,
    linear-gradient(140deg, rgba(255, 255, 255, 0.4), rgba(255, 255, 255, 0.07) 35%, rgba(255, 255, 255, 0.03) 60%, rgba(255, 255, 255, 0.25)) border-box;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.18),
    inset 0 -1px 0 rgba(255, 255, 255, 0.05),
    0 12px 30px -10px rgba(0, 0, 0, 0.6);
}

html.lg-on .ios-glass-btn {
  background: rgba(255, 255, 255, 0.5);
  border-color: rgba(255, 255, 255, 0.7);
  -webkit-backdrop-filter: blur(12px) saturate(170%);
  backdrop-filter: blur(12px) saturate(170%);
  box-shadow: inset 0 1px 0 #fff, 0 4px 12px -6px rgba(0, 0, 0, 0.2);
}
html.lg-on .ios-glass-btn:hover { background: rgba(255, 255, 255, 0.68); }
html.lg-on.dark .ios-glass-btn {
  background: rgba(255, 255, 255, 0.1);
  border-color: rgba(255, 255, 255, 0.16);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.2), 0 4px 12px -4px rgba(0, 0, 0, 0.45);
}
html.lg-on.dark .ios-glass-btn:hover { background: rgba(255, 255, 255, 0.16); }

html.lg-on .ios-glass-sheet {
  border: 1px solid transparent;
  background:
    linear-gradient(rgba(250, 250, 252, 0.74), rgba(250, 250, 252, 0.74)) padding-box,
    linear-gradient(140deg, #fff, rgba(255, 255, 255, 0.4) 35%, rgba(255, 255, 255, 0.2) 60%, rgba(255, 255, 255, 0.85)) border-box;
  -webkit-backdrop-filter: blur(28px) saturate(190%);
  backdrop-filter: blur(28px) saturate(190%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 24px 64px -16px rgba(0, 0, 0, 0.28);
}
html.lg-on.dark .ios-glass-sheet {
  background:
    linear-gradient(rgba(28, 28, 32, 0.7), rgba(28, 28, 32, 0.7)) padding-box,
    linear-gradient(140deg, rgba(255, 255, 255, 0.35), rgba(255, 255, 255, 0.06) 35%, rgba(255, 255, 255, 0.03) 60%, rgba(255, 255, 255, 0.22)) border-box;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 28px 72px -16px rgba(0, 0, 0, 0.8);
}

/* Bottom dock active lens */
html.lg-on .lg-lens-dock {
  background: radial-gradient(120% 140% at 50% 0%, rgba(255, 255, 255, 0.85), rgba(255, 255, 255, 0.35) 60%, rgba(255, 255, 255, 0.2));
  border-color: rgba(255, 255, 255, 0.9);
  -webkit-backdrop-filter: blur(4px) saturate(220%) brightness(1.06);
  backdrop-filter: blur(4px) saturate(220%) brightness(1.06);
  box-shadow: inset 0 1px 0 #fff, inset 0 -2px 6px rgba(0, 168, 132, 0.12), 0 6px 16px -8px rgba(0, 0, 0, 0.3);
}
html.lg-on.dark .lg-lens-dock {
  background: radial-gradient(120% 140% at 50% 0%, rgba(255, 255, 255, 0.26), rgba(255, 255, 255, 0.1) 60%, rgba(255, 255, 255, 0.06));
  border-color: rgba(255, 255, 255, 0.28);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35), inset 0 -2px 6px rgba(37, 211, 102, 0.12), 0 6px 16px -8px rgba(0, 0, 0, 0.6);
}

/* Toasts */
html.lg-on .lg-toast {
  background: rgba(255, 255, 255, 0.72);
  -webkit-backdrop-filter: blur(22px) saturate(180%);
  backdrop-filter: blur(22px) saturate(180%);
  border-radius: 1.1rem;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 16px 40px -14px rgba(0, 0, 0, 0.3);
}
html.lg-on.dark .lg-toast {
  background: rgba(30, 32, 36, 0.66);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 16px 40px -12px rgba(0, 0, 0, 0.7);
}

/* Confirm dialog */
html.lg-on .lg-dialog-scrim {
  -webkit-backdrop-filter: blur(6px);
  backdrop-filter: blur(6px);
}
html.lg-on .lg-dialog {
  border: 1px solid transparent;
  border-radius: 1.6rem;
  background:
    linear-gradient(rgba(255, 255, 255, 0.78), rgba(255, 255, 255, 0.78)) padding-box,
    linear-gradient(140deg, #fff, rgba(255, 255, 255, 0.4) 40%, rgba(255, 255, 255, 0.85)) border-box;
  -webkit-backdrop-filter: blur(28px) saturate(180%);
  backdrop-filter: blur(28px) saturate(180%);
  box-shadow: inset 0 1px 0 #fff, 0 30px 80px -20px rgba(0, 0, 0, 0.45);
}
html.lg-on.dark .lg-dialog {
  background:
    linear-gradient(rgba(28, 30, 34, 0.72), rgba(28, 30, 34, 0.72)) padding-box,
    linear-gradient(140deg, rgba(255, 255, 255, 0.35), rgba(255, 255, 255, 0.05) 40%, rgba(255, 255, 255, 0.22)) border-box;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 30px 80px -20px rgba(0, 0, 0, 0.8);
}

/* With Liquid Glass OFF the auth pages look exactly like before (plain background). */
html:not(.lg-on) .lg-auth-scene { display: none; }
```

---

## Part 3: Small exact edits in existing files

For each edit: find the FIND text and replace it with the REPLACE text. Each FIND appears exactly once unless the edit says "ALL N occurrences". Nothing else in these files changes.

### `src/main.tsx`
Call initLiquidGlass() once at startup (it adds the `lg-on` / `lg-refract` classes on <html>).

**Edit 1: FIND:**
```tsx
import './index.css';
```
**REPLACE WITH:**
```tsx
import './index.css';
import { initLiquidGlass } from './lib/liquidGlass.ts';

initLiquidGlass();
```

### `src/pages/LoginPage.tsx`
Glass card, animated background, Sign In / Create Account switch and liquid submit button. All fields, banners, validation, toast and links stay the same.

**Edit 1: FIND:**
```tsx
import { useToast } from '../context/ToastContext.tsx';
```
**REPLACE WITH:**
```tsx
import { useToast } from '../context/ToastContext.tsx';
import { LiquidButton } from '../components/LiquidButton.tsx';
import { GlassAuthBackdrop, AuthModeSwitch } from '../components/GlassAuthBackdrop.tsx';
```

**Edit 2: FIND:**
```tsx
<div className="min-h-screen flex flex-col bg-[#F8FAFC] dark:bg-[#0B141A] text-slate-900 dark:text-slate-100">
      <Navbar onNavigate={onNavigate} onPopToRoot={onPopToRoot} currentPath="/login" />

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 shadow-sm p-6 sm:p-8 space-y-6">
```
**REPLACE WITH:**
```tsx
<div className="relative min-h-screen flex flex-col bg-[#F8FAFC] dark:bg-[#0B141A] text-slate-900 dark:text-slate-100">
      <GlassAuthBackdrop />
      <Navbar onNavigate={onNavigate} onPopToRoot={onPopToRoot} currentPath="/login" />

      <main className="relative z-10 flex-1 flex items-center justify-center px-4 py-10">
        <div className="lg-card lg-lens w-full max-w-md rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 shadow-sm p-6 sm:p-8 space-y-6">
          <AuthModeSwitch mode="login" onNavigate={onNavigate} />

```

**Edit 3: FIND:**
```tsx
className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50
```
**REPLACE WITH:**
```tsx
className="lg-field w-full px-3.5 py-2.5 rounded-xl bg-slate-50
```

**Edit 4: FIND:**
```tsx
className="w-full pl-3.5 pr-11 py-2.5 rounded-xl bg-slate-50
```
**REPLACE WITH:**
```tsx
className="lg-field w-full pl-3.5 pr-11 py-2.5 rounded-xl bg-slate-50
```

**Edit 5: FIND:**
```tsx
            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-60 text-white text-sm font-semibold transition-colors min-h-[44px] flex items-center justify-center gap-2"
            >
              <LogIn className="w-4 h-4" />
              {loading ? 'Signing in...' : 'Sign In'}
            </button>
```
**REPLACE WITH:**
```tsx
            <LiquidButton
              type="submit"
              disabled={loading}
              className="w-full !mt-6 px-4 text-[15px] min-h-[50px]"
            >
              <LogIn className="w-4 h-4" />
              {loading ? 'Signing in...' : 'Sign In'}
            </LiquidButton>
```

### `src/pages/RegisterPage.tsx`
Same treatment as login. Turnstile, validation, the password checklist, the info box: everything stays the same.

**Edit 1: FIND:**
```tsx
import { evaluatePasswordStrength, validateUsernameInput } from '../lib/validation.ts';
```
**REPLACE WITH:**
```tsx
import { evaluatePasswordStrength, validateUsernameInput } from '../lib/validation.ts';
import { LiquidButton } from '../components/LiquidButton.tsx';
import { GlassAuthBackdrop, AuthModeSwitch } from '../components/GlassAuthBackdrop.tsx';
```

**Edit 2: FIND:**
```tsx
<div className="min-h-screen flex flex-col bg-[#F8FAFC] dark:bg-[#0B141A] text-slate-900 dark:text-slate-100">
      <Navbar onNavigate={onNavigate} onPopToRoot={onPopToRoot} currentPath="/register" />

      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 shadow-sm p-6 sm:p-8 space-y-6">
```
**REPLACE WITH:**
```tsx
<div className="relative min-h-screen flex flex-col bg-[#F8FAFC] dark:bg-[#0B141A] text-slate-900 dark:text-slate-100">
      <GlassAuthBackdrop />
      <Navbar onNavigate={onNavigate} onPopToRoot={onPopToRoot} currentPath="/register" />

      <main className="relative z-10 flex-1 flex items-center justify-center px-4 py-10">
        <div className="lg-card lg-lens w-full max-w-md rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 shadow-sm p-6 sm:p-8 space-y-6">
          <AuthModeSwitch mode="register" onNavigate={onNavigate} />

```

**Edit 3 (replace ALL 3 occurrences): FIND:**
```tsx
className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50
```
**REPLACE WITH:**
```tsx
className="lg-field w-full px-3.5 py-2.5 rounded-xl bg-slate-50
```

**Edit 4 (replace ALL 2 occurrences): FIND:**
```tsx
className="w-full pl-3.5 pr-11 py-2.5 rounded-xl bg-slate-50
```
**REPLACE WITH:**
```tsx
className="lg-field w-full pl-3.5 pr-11 py-2.5 rounded-xl bg-slate-50
```

**Edit 5: FIND:**
```tsx
            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-60 text-white text-sm font-semibold transition-colors min-h-[44px] flex items-center justify-center gap-2"
            >
              <ShieldCheck className="w-4 h-4" />
              {loading ? 'Creating account...' : 'Create Account'}
            </button>
```
**REPLACE WITH:**
```tsx
            <LiquidButton
              type="submit"
              disabled={loading}
              className="w-full !mt-6 px-4 text-[15px] min-h-[50px]"
            >
              <ShieldCheck className="w-4 h-4" />
              {loading ? 'Creating account...' : 'Create Account'}
            </LiquidButton>
```

### `src/components/Navbar.tsx`
Add one class name only.

**Edit 1: FIND:**
```tsx
<header className="sticky top-0 z-30 border-b
```
**REPLACE WITH:**
```tsx
<header className="lg-nav-glass sticky top-0 z-30 border-b
```

### `src/components/Footer.tsx`
Add class names only (`relative z-10` keeps the footer above the fixed auth background).

**Edit 1: FIND:**
```tsx
<footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111B21]">
```
**REPLACE WITH:**
```tsx
<footer className="lg-footer-glass relative z-10 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111B21]">
```

### `src/components/LiquidGlassDock.tsx`
Add one class name to the active lens. The motion `layoutId` is unchanged.

**Edit 1: FIND:**
```tsx
className="absolute inset-0 rounded-full bg-black/[0.065]
```
**REPLACE WITH:**
```tsx
className="lg-lens-dock absolute inset-0 rounded-full bg-black/[0.065]
```

### `src/context/ToastContext.tsx`
Add one class name to the toast card.

**Edit 1: FIND:**
```tsx
className={`pointer-events-auto flex items-start gap-3
```
**REPLACE WITH:**
```tsx
className={`lg-toast pointer-events-auto flex items-start gap-3
```

### `src/components/ConfirmDialog.tsx`
Add class names to the overlay and the card.

**Edit 1: FIND:**
```tsx
className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55"
```
**REPLACE WITH:**
```tsx
className="lg-dialog-scrim fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55"
```

**Edit 2: FIND:**
```tsx
<div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#1E2A30]
```
**REPLACE WITH:**
```tsx
<div className="lg-dialog w-full max-w-md rounded-2xl bg-white dark:bg-[#1E2A30]
```

### `src/pages/AccountSettingsPage.tsx`
Add the Liquid Glass Auto/On/Off row right after Theme Appearance (inside the same "Preferences & Calling" card).

**Edit 1: FIND:**
```tsx
import { isNativeAndroid } from '../lib/nativeAndroid.ts';
```
**REPLACE WITH:**
```tsx
import { isNativeAndroid } from '../lib/nativeAndroid.ts';
import { LiquidGlassSettingRow } from '../components/LiquidGlassSettingRow.tsx';
```

**Edit 2: FIND:**
```tsx
            {/* Installable PWA / Native App */}
```
**REPLACE WITH:**
```tsx
            {/* Liquid Glass effects (device-local) */}
            <LiquidGlassSettingRow />

            {/* Installable PWA / Native App */}
```

---

## Part 4: Check after applying
1. `npm run lint` and `npm run build` must pass with no errors.
2. Open `/login` and `/register` on a desktop browser: the animated colour background, glass card, Sign In | Create Account switch (the thumb slides with a small squish) and the liquid button whose edge wobbles toward the cursor should all show. Login, registration, Turnstile, the maintenance banner and the error box must work exactly like before.
3. Account Settings > Preferences & Calling > "Liquid Glass Effects": set it to **Off**. The whole app must look exactly like before (solid green button, plain background). Set it to **On**: headers, the composer, the bottom dock, sheets, toasts and dialogs become glass.
4. Dark mode and light mode must both work. The theme toggle is unchanged.
5. Set the OS to "reduce motion": the background stops animating and Auto mode turns glass off.
6. Android APK WebView and the Windows desktop app use the same website, so they get the same result automatically. Weak phones automatically stay on the fast classic look.
