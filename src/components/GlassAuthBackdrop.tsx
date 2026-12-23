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
let cachedLensMap: string | null = null;

/**
 * Generates a smooth squircle-bezel displacement map (neutral 128,128 center, curved radial
 * edge ramp) once per session. Unlike random feTurbulence noise, this bends light strictly along
 * the curved glass bezel while keeping interior text crisp — matching real iOS 26 Liquid Glass.
 */
function getSquircleDisplacementMap(): string {
  if (cachedLensMap !== null) return cachedLensMap;
  if (typeof document === 'undefined') return '';
  try {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    const img = ctx.createImageData(size, size);
    const data = img.data;
    const half = size * 0.5;
    const corner = size * 0.24;
    const inner = half - corner;
    const bezel = size * 0.17;
    for (let y = 0; y < size; y++) {
      const py = y + 0.5 - half;
      const ay = Math.abs(py) - inner;
      for (let x = 0; x < size; x++) {
        const px = x + 0.5 - half;
        const ax = Math.abs(px) - inner;
        const qx = Math.max(ax, 0);
        const qy = Math.max(ay, 0);
        const outsideDist = Math.hypot(qx, qy) + Math.min(Math.max(ax, ay), 0) - corner;
        // Distance inward from outer squircle edge (0 at edge, positive inside).
        const depth = -outsideDist;
        let dx = 0;
        let dy = 0;
        if (depth >= 0 && depth < bezel) {
          // Smooth convex bezel slope (sin curve bends steeply near the rim, 0 at flat center).
          const t = 1 - depth / bezel;
          const strength = Math.pow(t, 1.85);
          // Outward unit normal of the rounded rectangle.
          let nx = 0;
          let ny = 0;
          if (qx > 0 || qy > 0) {
            const len = Math.max(1e-4, Math.hypot(qx, qy));
            nx = (qx / len) * (px < 0 ? -1 : 1);
            ny = (qy / len) * (py < 0 ? -1 : 1);
          } else if (ax > ay) {
            nx = px < 0 ? -1 : 1;
          } else {
            ny = py < 0 ? -1 : 1;
          }
          dx = nx * strength;
          dy = ny * strength;
        }
        const i = (y * size + x) * 4;
        data[i] = Math.round(128 + dx * 127);
        data[i + 1] = Math.round(128 + dy * 127);
        data[i + 2] = 128;
        data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    cachedLensMap = canvas.toDataURL('image/png');
    return cachedLensMap;
  } catch {
    return '';
  }
}

export function GlassAuthBackdrop({ decorations = true }: { decorations?: boolean }) {
  const lensMap = React.useMemo(() => getSquircleDisplacementMap(), []);
  return (
    <>
      {lensMap && (
        <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: 'absolute' }}>
          <filter id="lg-refract" x="-4%" y="-4%" width="108%" height="108%" colorInterpolationFilters="sRGB">
            <feImage href={lensMap} x="0%" y="0%" width="100%" height="100%" preserveAspectRatio="none" result="lens" />
            <feDisplacementMap in="SourceGraphic" in2="lens" scale="22" xChannelSelector="R" yChannelSelector="G" result="dispR" />
            <feColorMatrix in="dispR" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="r" />
            <feDisplacementMap in="SourceGraphic" in2="lens" scale="18" xChannelSelector="R" yChannelSelector="G" result="dispG" />
            <feColorMatrix in="dispG" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="g" />
            <feDisplacementMap in="SourceGraphic" in2="lens" scale="14" xChannelSelector="R" yChannelSelector="G" result="dispB" />
            <feColorMatrix in="dispB" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="b" />
            <feBlend in="r" in2="g" mode="screen" result="rg" />
            <feBlend in="rg" in2="b" mode="screen" />
          </filter>
        </svg>
      )}
      <div className="lg-auth-scene" aria-hidden="true">
        <div className="lg-blob lg-blob-1" />
        <div className="lg-blob lg-blob-2" />
        <div className="lg-blob lg-blob-3" />
        <div className="lg-blob lg-blob-4" />
        <div className="lg-dots" />
        <div className="lg-orb lg-orb-1" />
        <div className="lg-orb lg-orb-2" />
        {decorations && (
          <>
            <div className="lg-deco lg-deco-1">Hey! Call me when free 📞</div>
            <div className="lg-deco lg-deco-alt lg-deco-2">File received · 2.4 GB ✓✓</div>
            <div className="lg-deco lg-deco-alt lg-deco-3">Encrypted on device 🔒</div>
            <div className="lg-deco lg-deco-4">Buddy: Welcome back! ✨</div>
          </>
        )}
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
