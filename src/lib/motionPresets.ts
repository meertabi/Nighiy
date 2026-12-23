/**
 * Shared motion presets: native-feeling, glitch-free screen transitions.
 *
 * Why: the old transitions faded the NEW screen in from opacity 0 while the OLD screen was
 * still visible (or faded the old one out first). For a few milliseconds both screens were
 * visible on top of each other, which looked like a glitch ("old page ki jhalak").
 *
 * Rules used here (same as iOS):
 *  - Full-screen pages and bottom sheets are always 100% opaque and SLIDE in (GPU transform
 *    only, hardware accelerated), so the old screen is never seen through the new one.
 *  - In-place view switches (tabs, sub-menus) swap instantly with a tiny slide, no cross-fade.
 */
import type { MotionProps } from 'motion/react';

type Preset = Pick<MotionProps, 'initial' | 'animate' | 'exit'>;

export const TG_EASE: [number, number, number, number] = [0.32, 0.72, 0, 1];
export const TG_EASE_IN: [number, number, number, number] = [0.4, 0, 1, 1];
export const TG_PUSH_DURATION_MS = 320;
export const TG_POP_DURATION_MS = 260;

/** Crisp iOS-style spring for sliding glass thumbs, lenses, and segmented controls. */
export const IOS_SPRING = {
  type: 'spring' as const,
  stiffness: 460,
  damping: 33,
  mass: 0.74,
};

/** Full-screen page pushed in from the right (e.g. Contact info). */
export const pushFromRight: Preset = {
  initial: { transform: 'translate3d(100%, 0, 0)' },
  animate: {
    transform: 'translate3d(0%, 0, 0)',
    transition: { type: 'spring', stiffness: 390, damping: 38, mass: 0.88 },
  },
  exit: { transform: 'translate3d(100%, 0, 0)', transition: { duration: 0.24, ease: TG_EASE_IN } },
};

/** Bottom sheet sliding up (e.g. Settings, New chat, More, Buddy Models). */
export const sheetFromBottom: Preset = {
  initial: { transform: 'translate3d(0, 100%, 0)' },
  animate: {
    transform: 'translate3d(0, 0%, 0)',
    transition: { type: 'spring', stiffness: 410, damping: 36, mass: 0.84 },
  },
  exit: { transform: 'translate3d(0, 100%, 0)', transition: { duration: 0.22, ease: TG_EASE_IN } },
};

/**
 * Round 39: modal scrim (dim background) WITHOUT animating opacity on a parent of glass.
 *
 * Why: per the Filter Effects 2 "Backdrop Root" rule (implemented in Chromium / WebView2 / Android
 * WebView), any ancestor with opacity < 1 becomes the backdrop root, so a backdrop-filter element
 * inside it blurs NOTHING while the parent fades, then the blur suddenly "pops" on when the fade
 * reaches 1 -> a visible blink when opening the profile / menus. Animating the scrim colour instead
 * keeps every ancestor at opacity 1, so the blur is there from the first frame.
 */
export function scrimFade(alpha: number = 0.55): Preset {
  return {
    initial: { backgroundColor: 'rgba(0, 0, 0, 0)' },
    animate: { backgroundColor: `rgba(0, 0, 0, ${alpha})` },
    exit: { backgroundColor: 'rgba(0, 0, 0, 0)' },
  };
}

/** In-place view switch (tabs, sub-views): instant swap + subtle iOS glide, never a cross-fade. */
export function viewSwap(direction: number = 1): Preset {
  const dir = direction < 0 ? -1 : 1;
  return {
    initial: { opacity: 1, x: 14 * dir },
    animate: { opacity: 1, x: 0, transition: { duration: 0.22, ease: TG_EASE } },
    exit: { opacity: 0, transition: { duration: 0 } },
  };
}
