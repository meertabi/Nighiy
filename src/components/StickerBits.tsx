import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Send, Star, X } from 'lucide-react';
import { useBackHandler } from '../hooks/useBackHandler.ts';
import { LottieSticker } from './LottieSticker.tsx';
import { PackSticker } from './PackSticker.tsx';
import {
  isFavSticker,
  MAX_FAV_STICKERS,
  STICKER_FAVS_CHANGED_EVENT,
  toggleFavSticker,
  type StickerRef,
} from '../lib/stickers.ts';

/**
 * Round 42: small shared sticker pieces (sticker panel + pack sheet).
 * - StickerRefView: draws a sticker reference (built-in Noto or imported pack).
 * - StickerPreview: Telegram's long-press preview - the sticker big, with Send and
 *   Add to / Remove from Favourites.
 * - useStickerPress: one hold detector for touch + mouse (right-click opens it too).
 */
export function StickerRefView({ sref, size, still = true }: { sref: StickerRef; size: number; still?: boolean }) {
  if (sref.k === 'noto') return <LottieSticker cp={sref.cp} size={size} mode={still ? 'hover' : 'loop'} />;
  return (
    <PackSticker
      packId={sref.packId}
      index={sref.i}
      fmt={sref.fmt}
      emoji={sref.emoji}
      uid={sref.u}
      size={size}
      variant={still ? 'thumb' : 'full'}
    />
  );
}

export function useFavState(sref: StickerRef | null): boolean {
  const [fav, setFav] = useState(() => (sref ? isFavSticker(sref) : false));
  useEffect(() => {
    if (!sref) return;
    const sync = () => setFav(isFavSticker(sref));
    sync();
    window.addEventListener(STICKER_FAVS_CHANGED_EVENT, sync);
    return () => window.removeEventListener(STICKER_FAVS_CHANGED_EVENT, sync);
  }, [sref]);
  return fav;
}

export function StickerPreview({
  sref,
  onClose,
  onSend,
}: {
  sref: StickerRef;
  onClose: () => void;
  onSend?: (r: StickerRef) => void;
}) {
  const fav = useFavState(sref);
  const backdropDownRef = useRef(false);
  const openedAtRef = useRef(Date.now());
  useEffect(() => {
    openedAtRef.current = Date.now();
    backdropDownRef.current = false;
  }, [sref]);

  useBackHandler('sticker-preview', true, onClose);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/45 backdrop-blur-[2px] p-6 select-none [-webkit-touch-callout:none] [-webkit-user-select:none]"
      data-sticker-preview="true"
      onPointerDown={(e) => {
        backdropDownRef.current = e.target === e.currentTarget;
      }}
      onTouchStart={(e) => {
        backdropDownRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target !== e.currentTarget) return;
        const fromFreshPress = backdropDownRef.current;
        const keyboardActivate = e.detail === 0 && Date.now() - openedAtRef.current > 250;
        backdropDownRef.current = false;
        if (fromFreshPress || keyboardActivate) onClose();
      }}
      onContextMenu={(e) => {
        // Android WebView fires a delayed `contextmenu` right as the long-press timer opens this
        // overlay under the held finger; swallow it instead of closing the preview immediately.
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div className="flex flex-col items-center gap-4" onClick={(e) => e.stopPropagation()}>
        <div className="p2p-sticker-pop">
          <StickerRefView sref={sref} size={200} still={false} />
        </div>
        <div className="w-64 rounded-2xl overflow-hidden bg-white dark:bg-[#1f2c33] shadow-[0_14px_40px_rgba(0,0,0,0.3)]">
          {onSend && (
            <button
              type="button"
              onClick={() => {
                onSend(sref);
                onClose();
              }}
              className="w-full flex items-center gap-3 px-4 py-3 text-[15px] text-slate-800 dark:text-slate-100 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
            >
              <Send className="w-[18px] h-[18px] text-slate-500 dark:text-slate-300" />
              Send sticker
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              toggleFavSticker(sref);
              onClose();
            }}
            className="w-full flex items-center gap-3 px-4 py-3 text-[15px] text-slate-800 dark:text-slate-100 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] border-t border-black/[0.05] dark:border-white/[0.06]"
          >
            <Star className={`w-[18px] h-[18px] ${fav ? 'text-amber-400 fill-amber-400' : 'text-slate-500 dark:text-slate-300'}`} />
            {fav ? 'Remove from Favourites' : 'Add to Favourites'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="w-full flex items-center gap-3 px-4 py-3 text-[15px] text-slate-500 dark:text-slate-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] border-t border-black/[0.05] dark:border-white/[0.06]"
          >
            <X className="w-[18px] h-[18px]" />
            Close
          </button>
        </div>
        <p className="text-[11px] text-white/75 text-center max-w-[16rem]">
          Favourites stay on this device (up to {MAX_FAV_STICKERS}).
        </p>
      </div>
    </div>,
    document.body
  );
}

const STICKER_HOLD_MS = 350;
const STICKER_CANCEL_MIN_MS = 220;
const STICKER_TOUCH_SLOP_PX = 14;
const STICKER_MOUSE_SLOP_PX = 10;

interface PressState {
  t: number;
  x: number;
  y: number;
  startedAt: number;
  via: 'touch' | 'pointer';
  touchId?: number;
  moved: boolean;
  fired: boolean;
}

/**
 * Tap = `onTap`, hold 350 ms (touch / pen / mouse) or right-click = `onHold`.
 * Uses Touch Events on touch devices (so Android WebView `:active` scale transforms or native
 * long-press `touchcancel`/`contextmenu` never drop or insta-close the preview) and Pointer Events
 * for mouse / pen. Returns props for the cell element.
 */
export function useStickerPress(onTap: () => void, onHold: () => void) {
  const stateRef = useRef<PressState | null>(null);
  const lastTouchAtRef = useRef(0);
  const suppressClickUntilRef = useRef(0);
  const onTapRef = useRef(onTap);
  const onHoldRef = useRef(onHold);
  onTapRef.current = onTap;
  onHoldRef.current = onHold;

  const clearTimer = () => {
    const st = stateRef.current;
    if (st && st.t) {
      window.clearTimeout(st.t);
      st.t = 0;
    }
  };

  const resetState = () => {
    clearTimer();
    stateRef.current = null;
  };

  useEffect(() => () => resetState(), []);

  const fireHold = () => {
    const st = stateRef.current;
    clearTimer();
    if (st && (st.fired || st.moved)) return;
    if (st) st.fired = true;
    suppressClickUntilRef.current = Date.now() + 800;
    try {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) sel.removeAllRanges();
    } catch {
      // ignore
    }
    try {
      navigator.vibrate?.(10);
    } catch {
      // ignore
    }
    onHoldRef.current();
  };

  return {
    onTouchStart: (e: React.TouchEvent) => {
      lastTouchAtRef.current = Date.now();
      if (e.touches.length !== 1) {
        resetState();
        return;
      }
      resetState();
      const touch = e.touches[0];
      const st: PressState = {
        t: 0,
        x: touch.clientX,
        y: touch.clientY,
        startedAt: Date.now(),
        via: 'touch',
        touchId: touch.identifier,
        moved: false,
        fired: false,
      };
      st.t = window.setTimeout(fireHold, STICKER_HOLD_MS);
      stateRef.current = st;
    },
    onTouchMove: (e: React.TouchEvent) => {
      const st = stateRef.current;
      if (!st || st.via !== 'touch' || st.fired || st.moved) return;
      if (e.touches.length !== 1) {
        st.moved = true;
        clearTimer();
        return;
      }
      let touch = e.touches[0];
      if (st.touchId !== undefined) {
        for (let i = 0; i < e.touches.length; i += 1) {
          if (e.touches[i].identifier === st.touchId) {
            touch = e.touches[i];
            break;
          }
        }
      }
      if (Math.hypot(touch.clientX - st.x, touch.clientY - st.y) > STICKER_TOUCH_SLOP_PX) {
        st.moved = true;
        clearTimer();
      }
    },
    onTouchEnd: (e: React.TouchEvent) => {
      lastTouchAtRef.current = Date.now();
      const st = stateRef.current;
      if (!st || st.via !== 'touch') return;
      clearTimer();
      if (st.fired) {
        suppressClickUntilRef.current = Date.now() + 800;
        if (e.cancelable) e.preventDefault();
        stateRef.current = null;
        return;
      }
      if (st.moved) {
        suppressClickUntilRef.current = Date.now() + 400;
        stateRef.current = null;
      }
    },
    onTouchCancel: () => {
      lastTouchAtRef.current = Date.now();
      const st = stateRef.current;
      if (!st || st.via !== 'touch') return;
      // Android WebView sends touchcancel when its native long-press gesture claims the touch (~300-400 ms).
      if (!st.fired && !st.moved && Date.now() - st.startedAt >= STICKER_CANCEL_MIN_MS) {
        fireHold();
        stateRef.current = null;
        return;
      }
      if (st.moved || st.fired) suppressClickUntilRef.current = Date.now() + 400;
      resetState();
    },
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType === 'touch' || Date.now() - lastTouchAtRef.current < 700) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      resetState();
      const st: PressState = {
        t: 0,
        x: e.clientX,
        y: e.clientY,
        startedAt: Date.now(),
        via: 'pointer',
        moved: false,
        fired: false,
      };
      st.t = window.setTimeout(fireHold, STICKER_HOLD_MS);
      stateRef.current = st;
    },
    onPointerMove: (e: React.PointerEvent) => {
      const st = stateRef.current;
      if (!st || st.via !== 'pointer' || st.fired || st.moved) return;
      if (Math.hypot(e.clientX - st.x, e.clientY - st.y) > STICKER_MOUSE_SLOP_PX) {
        st.moved = true;
        clearTimer();
      }
    },
    onPointerUp: () => {
      const st = stateRef.current;
      if (!st || st.via !== 'pointer') return;
      clearTimer();
      if (st.fired || st.moved) suppressClickUntilRef.current = Date.now() + 500;
    },
    onPointerCancel: () => {
      const st = stateRef.current;
      if (!st || st.via !== 'pointer') return;
      if (!st.fired && !st.moved && Date.now() - st.startedAt >= STICKER_CANCEL_MIN_MS) {
        fireHold();
        stateRef.current = null;
        return;
      }
      resetState();
    },
    onPointerLeave: (e: React.PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      const st = stateRef.current;
      if (!st || st.via !== 'pointer' || st.fired) return;
      resetState();
    },
    onDragStart: (e: React.DragEvent) => {
      e.preventDefault();
    },
    onClick: (e: React.MouseEvent) => {
      e.stopPropagation();
      const st = stateRef.current;
      const suppressed = Date.now() < suppressClickUntilRef.current || Boolean(st?.fired) || Boolean(st?.moved);
      resetState();
      if (suppressed) {
        e.preventDefault();
        return;
      }
      onTapRef.current();
    },
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const st = stateRef.current;
      if (Date.now() < suppressClickUntilRef.current || st?.fired) {
        clearTimer();
        return;
      }
      if (st?.moved) {
        resetState();
        return;
      }
      fireHold();
      stateRef.current = null;
    },
  };
}
