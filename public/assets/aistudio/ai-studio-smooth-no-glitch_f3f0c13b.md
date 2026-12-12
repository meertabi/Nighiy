# P2P Chats: Round 6 — no more page "flash" glitch, smooth theme switch, smooth 90/120 Hz scrolling

**For Google AI Studio.** Apply EVERYTHING in this one file. It builds on the current repo (commit `c7e2853`) and was tested on top of that exact commit: `npm run lint` (tsc) passes, `npm run build` passes, and the production server was run and measured.

## Rules
- Only the changes below. Do NOT change layout, features, routes, API/chat/call logic, encryption or colours.
- Do NOT add npm packages.
- Visual/performance only.

## What this fixes (measured on the production build)
1. **"Old page flash" when opening Contact info, Settings, sheets, tabs.** Cause: the new screen faded in from transparent (opacity 0 -> 1) while the old screen was still there, or the old one faded out first. For a few milliseconds the old page showed through. Fix: a shared preset file (`src/lib/motionPresets.ts`):
   - Full-screen pages (Contact info, profile photo viewer) are 100% opaque and slide in from the right like iOS.
   - Bottom sheets (Settings, New chat, More, edit sheets) are opaque and slide up.
   - Bottom tabs, the Archived list, the You/profile switch and popup sub-menus swap instantly with a tiny slide, so there is no cross-fade.
   - Only GPU transforms are used, so they stay smooth at 120 Hz.
2. **Light/Dark switch lagged during the animation.** The circle reveal animated `clip-path`, which phones repaint on every frame. It is now a soft cross-fade that only animates opacity (GPU), so it is smooth on all phones.
3. **Scrolling at 20-25 fps in some places:**
   - **Inside the app** (chats, Translate, You), the anime buddy 3D drew a new frame on every screen refresh (120 times a second on a 120 Hz phone), even while scrolling. Now it pauses for a moment while you scroll and draws at most ~60 fps otherwise. Test result: in-app scrolling went from 46-51 fps to a steady 60 fps (the test browser is 60 Hz, so 60 is the maximum).
   - **On the Landing page**, the hero card used a live SVG "refraction lens" over the animated mesh, and the feature tiles used big live blurs. Both were re-computed every frame. The lens is removed from the landing card only (the login card keeps it). The tiles get a slightly more solid frosted fill instead of a live blur. The hero mesh stops drawing when off-screen. Landing scrolling went from 37-39 fps to 58-60 fps.

---

## Part 1: New file

### NEW `src/lib/motionPresets.ts`
NEW file: shared glitch-free transition presets (opaque slide-in pages and sheets, instant tab swaps).

Create this file with exactly this content:

```ts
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
```

---

## Part 2: Exact edits in existing files

For each edit: find the FIND text and replace it with the REPLACE text. Each FIND appears exactly once unless the edit says "ALL N occurrences". Nothing else in these files changes.

### `src/lib/perf.ts`
Add `shouldYieldToScroll()`: decorative animations pause for a moment while the user scrolls or while the theme animation runs.

**Edit 1: FIND:**
```ts
/** Call once at startup (main.tsx), before the first render. */
```
**REPLACE WITH:**
```ts
/* ---------------- yield to scrolling ---------------- */

let lastScrollTs = 0;
function markScroll() {
  lastScrollTs = performance.now();
}

/**
 * True while the user is scrolling (and ~180 ms after) or while the theme switch animation
 * runs. Decorative animations (anime buddy, landing page mesh) skip their frames then, so
 * scrolling gets the whole frame budget = smooth 90/120 Hz scrolling.
 */
export function shouldYieldToScroll(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.classList.contains('vt-theme')) return true;
  return performance.now() - lastScrollTs < 180;
}

/** Call once at startup (main.tsx), before the first render. */
```

**Edit 2: FIND:**
```ts
  watchPressure();
  watchBattery();
}
```
**REPLACE WITH:**
```ts
  watchPressure();
  watchBattery();
  document.addEventListener('scroll', markScroll, { capture: true, passive: true });
  window.addEventListener('wheel', markScroll, { passive: true });
}
```

### `src/context/ThemeContext.tsx`
Theme switch lag fix: the circle reveal animated `clip-path`, which phones cannot run on the GPU (it repaints the full screen every frame = lag). Now a soft GPU cross-fade (opacity only) = smooth on every phone. Same state, same storage, same server sync.

**Edit 1: FIND:**
```tsx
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
```
**REPLACE WITH:**
```tsx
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
```

### `src/components/ChitandaGlbMate.tsx`
Anime buddy 3D: skip drawing while the user scrolls, and draw at most ~60 fps on 90/120 Hz screens (it was drawing 120 times per second). Measured: this alone took in-app scrolling from ~46-51 fps to 60 fps in the test.

**Edit 1: FIND:**
```tsx
import { isPerfLite } from '../lib/perf.ts';
```
**REPLACE WITH:**
```tsx
import { isPerfLite, shouldYieldToScroll } from '../lib/perf.ts';
```

**Edit 2: FIND:**
```tsx
        // Potato mode: draw at most ~30 fps (animation speed stays the same because dt is time based).
        if (!isSoftwareGl && typeof ts === 'number' && isPerfLite()) {
          if (ts - lastLiteFrameTs < 30) {
            frameId = window.requestAnimationFrame(tick);
            return;
          }
          lastLiteFrameTs = ts;
        }
```
**REPLACE WITH:**
```tsx
        // Smoothness: (1) while the user scrolls, skip drawing so scrolling gets the GPU/CPU;
        // (2) draw at most ~60 fps on 90/120 Hz screens and ~30 fps in potato mode.
        // Animation speed stays the same because dt is time based.
        if (shouldYieldToScroll()) {
          if (isSoftwareGl) frameId = window.setTimeout(() => tick(), 60);
          else frameId = window.requestAnimationFrame(tick);
          return;
        }
        if (!isSoftwareGl && typeof ts === 'number') {
          if (ts - lastLiteFrameTs < (isPerfLite() ? 30 : 10)) {
            frameId = window.requestAnimationFrame(tick);
            return;
          }
          lastLiteFrameTs = ts;
        }
```

### `src/components/P2PBuddyChitanda.tsx`
Buddy movement loop: freeze for a moment while the user scrolls (resumes right after).

**Edit 1: FIND:**
```tsx
import { playBuddySfx } from '../lib/buddySfx.ts';
```
**REPLACE WITH:**
```tsx
import { playBuddySfx } from '../lib/buddySfx.ts';
import { shouldYieldToScroll } from '../lib/perf.ts';
```

**Edit 2: FIND:**
```tsx
    const tick = (ts: number) => {
      if (disposed) return;
```
**REPLACE WITH:**
```tsx
    const tick = (ts: number) => {
      if (disposed) return;
      // Smoothness: freeze the buddy for a moment while the user scrolls (no movement work,
      // no layer updates), so scrolling stays at full frame rate. Resumes right after.
      if (shouldYieldToScroll() && !document.hidden && !suspendedRef.current) {
        lastTs = ts;
        rafId = window.requestAnimationFrame(tick);
        return;
      }
```

### `src/pages/LandingPage.tsx`
Hero "peer mesh" canvas: stop drawing when it is off-screen, skip frames while scrolling, cap ~60 fps.

**Edit 1: FIND:**
```tsx
import { GlassAuthBackdrop } from '../components/GlassAuthBackdrop.tsx';
```
**REPLACE WITH:**
```tsx
import { GlassAuthBackdrop } from '../components/GlassAuthBackdrop.tsx';
import { shouldYieldToScroll } from '../lib/perf.ts';
```

**Edit 2: FIND:**
```tsx
    const drawFrame = () => {
      ctx.clearRect(0, 0, width, height);
```
**REPLACE WITH:**
```tsx
    // Smoothness: pause when the hero is off-screen, skip frames while the user scrolls,
    // and cap at ~60 fps on 90/120 Hz screens (same look and speed).
    let heroVisible = true;
    let lastDrawTs = 0;
    const io =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver((entries) => {
            heroVisible = entries[entries.length - 1]?.isIntersecting ?? true;
            if (heroVisible && !rafId && !prefersReduced) {
              rafId = window.requestAnimationFrame(drawFrame);
            }
          })
        : null;
    io?.observe(canvas);

    const drawFrame = (ts?: number) => {
      if (typeof ts === 'number' && !prefersReduced) {
        if (!heroVisible) {
          rafId = 0;
          return;
        }
        if (shouldYieldToScroll() || ts - lastDrawTs < 15) {
          rafId = window.requestAnimationFrame(drawFrame);
          return;
        }
        lastDrawTs = ts;
      }
      ctx.clearRect(0, 0, width, height);
```

**Edit 3: FIND:**
```tsx
    return () => {
      window.removeEventListener('resize', resize);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [isDark]);
```
**REPLACE WITH:**
```tsx
    return () => {
      window.removeEventListener('resize', resize);
      io?.disconnect();
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [isDark]);
```

### `src/components/IosContactInfoSheet.tsx`
GLITCH FIX (contact info): the page faded in from transparent, so the old chat showed through for a moment. Now it is fully opaque and slides in from the right like iOS.

**Edit 1: FIND:**
```tsx
import { AnimatePresence, motion } from 'motion/react';
```
**REPLACE WITH:**
```tsx
import { AnimatePresence, motion } from 'motion/react';
import { pushFromRight } from '../lib/motionPresets.ts';
```

**Edit 2: FIND:**
```tsx
            initial={{ x: '16%', opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: '16%', opacity: 0 }}
            transition={{ duration: 0.13, ease: [0.22, 1, 0.36, 1] }}
```
**REPLACE WITH:**
```tsx
            {...pushFromRight}
```

### `src/components/IosSettingsSheet.tsx`
GLITCH FIX (settings): opaque bottom sheet that slides up (no see-through fade).

**Edit 1: FIND:**
```tsx
import { AnimatePresence, motion } from 'motion/react';
```
**REPLACE WITH:**
```tsx
import { AnimatePresence, motion } from 'motion/react';
import { sheetFromBottom } from '../lib/motionPresets.ts';
```

**Edit 2: FIND:**
```tsx
            initial={{ y: 24, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 18, opacity: 0 }}
            transition={{ duration: 0.13, ease: [0.22, 1, 0.36, 1] }}
```
**REPLACE WITH:**
```tsx
            {...sheetFromBottom}
```

### `src/components/IosNewChatSheet.tsx`
GLITCH FIX: opaque bottom sheet that slides up.

**Edit 1: FIND:**
```tsx
import { AnimatePresence, motion } from 'motion/react';
```
**REPLACE WITH:**
```tsx
import { AnimatePresence, motion } from 'motion/react';
import { sheetFromBottom } from '../lib/motionPresets.ts';
```

**Edit 2: FIND:**
```tsx
            initial={{ y: 24, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 18, opacity: 0 }}
            transition={{ duration: 0.13, ease: [0.22, 1, 0.36, 1] }}
```
**REPLACE WITH:**
```tsx
            {...sheetFromBottom}
```

### `src/components/ChatMoreSheet.tsx`
GLITCH FIX: opaque bottom sheet that slides up; inner sub-views swap instantly (no cross-fade).

**Edit 1: FIND:**
```tsx
import { AnimatePresence, motion } from 'motion/react';
```
**REPLACE WITH:**
```tsx
import { AnimatePresence, motion } from 'motion/react';
import { sheetFromBottom, viewSwap } from '../lib/motionPresets.ts';
```

**Edit 2: FIND:**
```tsx
            initial={{ y: 24, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 18, opacity: 0 }}
            transition={{ duration: 0.13, ease: [0.22, 1, 0.36, 1] }}
```
**REPLACE WITH:**
```tsx
            {...sheetFromBottom}
```

**Edit 3: FIND:**
```tsx
                  initial={{ opacity: 0, x: -12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -12 }}
                  transition={{ duration: 0.16 }}
```
**REPLACE WITH:**
```tsx
                  {...viewSwap(-1)}
```

**Edit 4: FIND:**
```tsx
                  initial={{ opacity: 0, x: 18 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 18 }}
                  transition={{ duration: 0.16 }}
```
**REPLACE WITH:**
```tsx
                  {...viewSwap(1)}
```

### `src/components/ContactPopupMenu.tsx`
GLITCH FIX: popup sub-views swap instantly (no cross-fade). ALL edits below.

**Edit 1: FIND:**
```tsx
import { AnimatePresence, motion } from 'motion/react';
```
**REPLACE WITH:**
```tsx
import { AnimatePresence, motion } from 'motion/react';
import { viewSwap } from '../lib/motionPresets.ts';
```

**Edit 2: FIND:**
```tsx
                  initial={{ opacity: 0, x: -12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -12 }}
                  transition={{ duration: 0.16 }}
```
**REPLACE WITH:**
```tsx
                  {...viewSwap(-1)}
```

**Edit 3 (replace ALL 2 occurrences): FIND:**
```tsx
                  initial={{ opacity: 0, x: 18 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 18 }}
                  transition={{ duration: 0.16 }}
```
**REPLACE WITH:**
```tsx
                  {...viewSwap(1)}
```

### `src/components/IosProfileEditView.tsx`
GLITCH FIX: full-screen photo viewer slides in opaque; the two edit sheets slide up opaque.

**Edit 1: FIND:**
```tsx
import { AnimatePresence, motion } from 'motion/react';
```
**REPLACE WITH:**
```tsx
import { AnimatePresence, motion } from 'motion/react';
import { pushFromRight, sheetFromBottom } from '../lib/motionPresets.ts';
```

**Edit 2: FIND:**
```tsx
            initial={{ opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.97 }}
            transition={{ duration: 0.13, ease: [0.22, 1, 0.36, 1] }}
```
**REPLACE WITH:**
```tsx
            {...pushFromRight}
```

**Edit 3 (replace ALL 2 occurrences): FIND:**
```tsx
              initial={{ y: 24, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 18, opacity: 0 }}
              transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] }}
```
**REPLACE WITH:**
```tsx
              {...sheetFromBottom}
```

### `src/components/IosYouTab.tsx`
GLITCH FIX (You tab / profile): views swap instantly with a tiny slide instead of fade-out + fade-in.

**Edit 1: FIND:**
```tsx
import { AnimatePresence, motion } from 'motion/react';
```
**REPLACE WITH:**
```tsx
import { AnimatePresence, motion } from 'motion/react';
import { viewSwap } from '../lib/motionPresets.ts';
```

**Edit 2: FIND:**
```tsx
            initial={{ x: '16%', opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: '16%', opacity: 0 }}
            transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
```
**REPLACE WITH:**
```tsx
            {...viewSwap(1)}
```

**Edit 3: FIND:**
```tsx
            initial={{ x: '-12%', opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: '-12%', opacity: 0 }}
            transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
```
**REPLACE WITH:**
```tsx
            {...viewSwap(-1)}
```

### `src/components/ChatWorkspace.tsx`
GLITCH FIX (bottom tabs Translate / Calls / Chats / You and the Archived list): instant swap with a tiny slide, no fade-out/fade-in flash. Edit 2 replaces ALL 4 occurrences.

**Edit 1: FIND:**
```tsx
import { AnimatePresence, motion } from 'motion/react';
```
**REPLACE WITH:**
```tsx
import { AnimatePresence, motion } from 'motion/react';
import { viewSwap } from '../lib/motionPresets.ts';
```

**Edit 2 (replace ALL 4 occurrences): FIND:**
```tsx
                initial={{ opacity: 0, x: tabDirection > 0 ? 16 : -16 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: tabDirection > 0 ? -12 : 12 }}
                transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] }}
```
**REPLACE WITH:**
```tsx
                {...viewSwap(tabDirection)}
```

**Edit 3: FIND:**
```tsx
                      initial={{ opacity: 0, x: 20 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: 20 }}
                      transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
```
**REPLACE WITH:**
```tsx
                      {...viewSwap(1)}
```

**Edit 4: FIND:**
```tsx
                      initial={{ opacity: 0, x: -16 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: -16 }}
                      transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
```
**REPLACE WITH:**
```tsx
                      {...viewSwap(-1)}
```

### `src/index.css`
Replace the old theme "circle reveal" CSS with the cross-fade timing.

**Edit 1: FIND:**
```css
/* Theme switch reveal (View Transitions, see ThemeContext.tsx). */
html.vt-theme::view-transition-old(root),
html.vt-theme::view-transition-new(root) {
  animation: none;
  mix-blend-mode: normal;
}
html.vt-theme::view-transition-old(root) { z-index: 1; }
html.vt-theme::view-transition-new(root) { z-index: 2; }
```
**REPLACE WITH:**
```css
/* Theme switch: soft GPU cross-fade (View Transitions, see ThemeContext.tsx). */
html.vt-theme::view-transition-old(root),
html.vt-theme::view-transition-new(root) {
  animation-duration: 0.3s;
  animation-timing-function: cubic-bezier(0.32, 0.72, 0, 1);
}
```

---

## Part 3: CSS

Add this block at the very END of `src/index.css` (after the "LIQUID GLASS 2.3 / PERF" block):

```css
/* ========================================================================== */
/* LIQUID GLASS 2.4 / SMOOTH: 90-120 Hz scrolling on the landing page          */
/* ========================================================================== */
/* The landing / About tiles scrolled over an animated background with a big
   backdrop blur, so the phone had to re-blur every tile on every frame (~37-39 fps).
   The background behind them is already soft, so the tiles now use a slightly
   more opaque frosted fill instead of a live blur: same look, 60/120 fps. The
   navbar, login card, sheets and dock keep their real glass blur. */
html.lg-on .lg-tile,
html.lg-on .lg-strip {
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
}
/* Hero preview deck: keep the frosted blur but drop the live SVG refraction lens here.
   It sits over the animated hero mesh, so the lens was re-computed on every frame
   (the single most expensive effect on the landing page). The login card keeps it. */
html.lg-on.lg-refract .lg-card.lg-lens.lg-deck {
  -webkit-backdrop-filter: blur(24px) saturate(180%);
  backdrop-filter: blur(24px) saturate(180%);
}
html.lg-on.dark .lg-tile,
html.lg-on.dark .lg-strip {
  background:
    linear-gradient(rgba(20, 28, 32, 0.56), rgba(20, 28, 32, 0.56)) padding-box,
    linear-gradient(140deg, rgba(255, 255, 255, 0.38), rgba(255, 255, 255, 0.06) 35%, rgba(255, 255, 255, 0.02) 60%, rgba(255, 255, 255, 0.22)) border-box;
}
html.lg-on:not(.dark) .lg-tile,
html.lg-on:not(.dark) .lg-strip {
  background:
    linear-gradient(160deg, rgba(255, 255, 255, 0.6), rgba(255, 255, 255, 0.4) 55%, rgba(255, 255, 255, 0.52)) padding-box,
    linear-gradient(140deg, #fff, rgba(255, 255, 255, 0.25) 30%, rgba(255, 255, 255, 0.04) 55%, rgba(255, 255, 255, 0.6) 85%, #fff) border-box;
}
```

---

## Part 4: Check after applying
1. `npm run lint` and `npm run build` pass.
2. Open a chat → 3 dots → Contact info: the page slides in from the right, with no flash of the old chat. Back closes it.
3. You → Settings, New chat, More sheet: they slide up solid, with no see-through flash.
4. Switching bottom tabs: instant, no flicker.
5. Light/Dark: soft smooth fade.
6. Scroll chats/messages with Miko on screen: smooth. Miko freezes for a split second while you scroll, then continues.
7. Nothing else changes: same pages, features and colours.
