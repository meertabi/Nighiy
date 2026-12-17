import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Send, Star, X } from 'lucide-react';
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
 * - useLongPress: one hold detector for touch + mouse (right-click opens it too).
 */
export function StickerRefView({ sref, size, still = true }: { sref: StickerRef; size: number; still?: boolean }) {
  if (sref.k === 'noto') return <LottieSticker cp={sref.cp} size={size} mode={still ? 'hover' : 'loop'} />;
  return (
    <PackSticker packId={sref.packId} index={sref.i} fmt={sref.fmt} emoji={sref.emoji} size={size} variant={still ? 'thumb' : 'full'} />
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
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/45 backdrop-blur-[2px] p-6"
      data-sticker-preview="true"
      onClick={onClose}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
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

/**
 * Tap = `onTap`, hold 380 ms (touch / pen / mouse) or right-click = `onHold`.
 * Returns props for the cell element.
 */
export function useStickerPress(onTap: () => void, onHold: () => void) {
  const ref = React.useRef<{ t: number; x: number; y: number; fired: boolean } | null>(null);
  const clear = () => {
    if (ref.current) window.clearTimeout(ref.current.t);
  };
  return {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      clear();
      const st = { t: 0, x: e.clientX, y: e.clientY, fired: false };
      st.t = window.setTimeout(() => {
        st.fired = true;
        try {
          navigator.vibrate?.(10);
        } catch {
          // ignore
        }
        onHold();
      }, 380);
      ref.current = st;
    },
    onPointerMove: (e: React.PointerEvent) => {
      const st = ref.current;
      if (st && !st.fired && Math.hypot(e.clientX - st.x, e.clientY - st.y) > 10) {
        clear();
        ref.current = null;
      }
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onPointerLeave: clear,
    onClick: (e: React.MouseEvent) => {
      e.stopPropagation();
      const st = ref.current;
      ref.current = null;
      if (st?.fired) return;
      onTap();
    },
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      clear();
      if (ref.current?.fired) return;
      ref.current = null;
      onHold();
    },
  };
}
