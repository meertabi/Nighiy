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
export function GlassAuthBackdrop({ decorations = true }: { decorations?: boolean }) {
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
