import { useEffect } from 'react';
import { goBack } from '../lib/navigation.ts';

const EDGE_START_PX = 24;
const COMMIT_DX_PX = 72;
const VELOCITY_PX_PER_MS = 0.45;

function isInsideBlockedSwipeTarget(startEl: EventTarget | null): boolean {
  if (!(startEl instanceof Element)) return false;

  // Skip inside reader, album carousels, reaction strips, or containers opting into local edge swipe.
  if (
    startEl.closest(
      '.pb-reader, [data-reader-active="true"], [data-books-reader="true"], [data-album-carousel="true"], [data-carousel="true"], [data-reaction-scroller="true"], [data-no-edge-swipe="true"], [data-local-edge-swipe="true"], .pb-hscroll, .carousel'
    )
  ) {
    return true;
  }

  // Skip inside any horizontally scrollable ancestor.
  let el: Element | null = startEl;
  while (el && el !== document.body && el !== document.documentElement) {
    if (el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 4) {
      const style = window.getComputedStyle(el);
      const ox = style.overflowX;
      if (ox === 'auto' || ox === 'scroll') {
        return true;
      }
    }
    el = el.parentElement;
  }

  return false;
}

/**
 * iOS-style left-edge interactive swipe-back gesture (~24px zone).
 * Disabled inside horizontal scrollers, album carousels, and the P2P Books reader.
 */
export function useEdgeSwipeBack(enabled = true, onBack?: () => void): void {
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;

    let active: {
      id: number;
      startX: number;
      startY: number;
      startTime: number;
      lastX: number;
      decided: boolean;
      cancelled: boolean;
    } | null = null;

    const resetVisual = () => {
      document.documentElement.style.removeProperty('--edge-swipe-progress');
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        active = null;
        return;
      }
      const t = e.touches[0];
      if (t.clientX > EDGE_START_PX) {
        active = null;
        return;
      }
      if (isInsideBlockedSwipeTarget(e.target)) {
        active = null;
        return;
      }
      active = {
        id: t.identifier,
        startX: t.clientX,
        startY: t.clientY,
        startTime: Date.now(),
        lastX: t.clientX,
        decided: false,
        cancelled: false,
      };
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!active || active.cancelled) return;
      let t: Touch | null = null;
      for (let i = 0; i < e.touches.length; i++) {
        if (e.touches[i].identifier === active.id) {
          t = e.touches[i];
          break;
        }
      }
      if (!t) return;
      const dx = t.clientX - active.startX;
      const dy = t.clientY - active.startY;
      active.lastX = t.clientX;

      if (!active.decided) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx) * 1.15) {
          active.cancelled = true;
          resetVisual();
          return;
        }
        if (dx > 12 && Math.abs(dx) > Math.abs(dy) * 1.25) {
          active.decided = true;
        }
      }

      if (active.decided) {
        const progress = Math.max(0, Math.min(1, dx / Math.max(180, window.innerWidth * 0.55)));
        document.documentElement.style.setProperty('--edge-swipe-progress', progress.toFixed(3));
      }
    };

    const finish = (e: TouchEvent) => {
      if (!active) return;
      const state = active;
      active = null;
      resetVisual();
      if (state.cancelled || !state.decided) return;

      let endX = state.lastX;
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === state.id) {
          endX = e.changedTouches[i].clientX;
          break;
        }
      }
      const dx = endX - state.startX;
      const dt = Math.max(1, Date.now() - state.startTime);
      const velocity = dx / dt;
      if (dx >= COMMIT_DX_PX || (dx >= 42 && velocity >= VELOCITY_PX_PER_MS)) {
        if (onBack) onBack();
        else goBack();
      }
    };

    const cancel = () => {
      active = null;
      resetVisual();
    };

    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('touchend', finish, { passive: true });
    window.addEventListener('touchcancel', cancel, { passive: true });

    return () => {
      resetVisual();
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', finish);
      window.removeEventListener('touchcancel', cancel);
    };
  }, [enabled, onBack]);
}
