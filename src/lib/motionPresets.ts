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

const IOS_EASE: [number, number, number, number] = [0.32, 0.72, 0, 1];
const IOS_EASE_IN: [number, number, number, number] = [0.4, 0, 1, 1];

/** Full-screen page pushed in from the right (e.g. Contact info). */
export const pushFromRight: Preset = {
  initial: { transform: 'translateX(100%)' },
  animate: { transform: 'translateX(0%)', transition: { duration: 0.32, ease: IOS_EASE } },
  exit: { transform: 'translateX(100%)', transition: { duration: 0.22, ease: IOS_EASE_IN } },
};

/** Bottom sheet sliding up (e.g. Settings, New chat, More). */
export const sheetFromBottom: Preset = {
  initial: { transform: 'translateY(100%)' },
  animate: { transform: 'translateY(0%)', transition: { duration: 0.32, ease: IOS_EASE } },
  exit: { transform: 'translateY(100%)', transition: { duration: 0.2, ease: IOS_EASE_IN } },
};

/** In-place view switch (tabs, sub-views): instant swap + tiny slide, never a cross-fade. */
export function viewSwap(direction: number = 1): Preset {
  const dir = direction < 0 ? -1 : 1;
  return {
    initial: { opacity: 1, x: 10 * dir },
    animate: { opacity: 1, x: 0, transition: { duration: 0.18, ease: IOS_EASE } },
    exit: { opacity: 0, transition: { duration: 0 } },
  };
}
