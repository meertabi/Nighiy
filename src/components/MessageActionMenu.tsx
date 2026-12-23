/**
 * Round 37: Telegram-style message actions.
 *
 * - Touch (long-press, Android APK / PWA / phones): the chat dims and blurs, a copy of the message is
 *   "lifted" above it, a horizontally scrollable reaction strip sits on top and the action list below.
 *   If there is not enough room the lifted message slides so everything stays on screen (Telegram).
 * - Mouse (right-click / 3-dots, website + Windows EXE via WebView2): a compact context menu at the
 *   cursor with the reaction strip on its first row (Telegram Desktop / Web K).
 *
 * One shared component for every platform; MessageBubble only decides which mode to open.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'motion/react';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useBackHandler } from '../hooks/useBackHandler.ts';
import { useLayoutInsets } from '../context/LayoutInsetsContext.tsx';
import { isExclusiveShortcode } from '../lib/exclusiveEmojis.ts';
import { EmojiPicker } from './EmojiPicker.tsx';
import { ExclusiveEmojiImg } from './RichEmojiText.tsx';

/** WhatsApp's six first (muscle memory), then Telegram's popular set. Scrolls horizontally. */
export const REACTION_EMOJIS = [
  '👍', '❤️', '😂', '😮', '😢', '🙏', '🔥', '👎', '🥰', '👏', '😁', '🎉', '🤩', '😍', '🤔', '🤯',
  '😱', '😭', '😡', '👌', '💯', '🤝', '🙌', '💪', '😎', '😇', '🤗', '🫡', '😴', '🤣', '💔', '⚡',
  '🏆', '👀', '🙈', '✨', '🌹', '☕', '🥳', '🤍',
];

export interface MessageMenuAction {
  key: string;
  label: string;
  icon: React.ReactNode;
  onSelect: () => void;
  destructive?: boolean;
}

export interface MessageMenuReaction {
  userId: string;
  emoji: string;
}

export interface MessageActionMenuProps {
  mode: 'sheet' | 'context';
  /** sheet: the bubble element to lift; context: optional element to anchor to when there is no point. */
  anchorEl: HTMLElement | null;
  point?: { x: number; y: number } | null;
  isMine: boolean;
  canReact: boolean;
  myReaction: string | null;
  reactions: MessageMenuReaction[];
  currentUserId?: string;
  resolveUserName?: (userId: string) => string;
  statusLine?: React.ReactNode;
  actions: MessageMenuAction[];
  onReact: (emoji: string) => void;
  onClose: () => void;
}

/**
 * R44: Android (APK WebView / Chrome) gets the cheap backdrop - dim only, no blur, no shadow filter on
 * the lifted copy. A full-screen backdrop-filter over a chat full of photos / videos has to re-sample
 * and blur the whole screen on every frame of the opening animation, which is what made the long-press
 * menu feel slow on phones (the Windows app never showed it: it opens the light cursor menu instead).
 * Telegram Android does the same: its blurred menus are limited to high-end devices.
 */
const CHEAP_FX =
  typeof navigator !== 'undefined' &&
  (/Android/i.test(navigator.userAgent || '') ||
    (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-transparency: reduce)').matches === true));

/** Static snapshot of a playing / loaded video (the lifted copy must never start a second player). */
function snapshotMedia(orig: HTMLElement, clone: HTMLElement): void {
  const ov = orig.querySelectorAll('video');
  const cv = clone.querySelectorAll('video');
  cv.forEach((v, i) => {
    const src = ov[i];
    const w = src?.clientWidth || v.clientWidth;
    const h = src?.clientHeight || v.clientHeight;
    let repl: HTMLElement | null = null;
    if (src && src.readyState >= 2 && src.videoWidth > 0) {
      try {
        const c = document.createElement('canvas');
        c.width = src.videoWidth;
        c.height = src.videoHeight;
        c.getContext('2d')?.drawImage(src, 0, 0, c.width, c.height);
        repl = c;
      } catch {
        repl = null;
      }
    }
    if (!repl && v.poster) {
      const img = document.createElement('img');
      img.src = v.poster;
      repl = img;
    }
    if (!repl) repl = document.createElement('div');
    repl.className = v.className;
    repl.setAttribute('style', v.getAttribute('style') || '');
    if (w && h) {
      repl.style.width = `${w}px`;
      repl.style.height = `${h}px`;
    }
    repl.style.objectFit = getComputedStyle(src || v).objectFit || 'cover';
    v.replaceWith(repl);
  });
  // <canvas> (lottie / GIF stills) clone empty: copy the pixels over.
  const oc = orig.querySelectorAll('canvas');
  clone.querySelectorAll('canvas').forEach((c, i) => {
    const src = oc[i];
    if (!src || !src.width || !src.height) return;
    try {
      c.width = src.width;
      c.height = src.height;
      c.getContext('2d')?.drawImage(src, 0, 0);
    } catch {
      // tainted / lost context: leave it empty
    }
  });
}

const PAD = 10;
const GAP = 8;
const BAR_H = 52;
const MENU_W = 236;
const CONTEXT_W = 260;

interface ViewportRect {
  vw: number;
  vh: number;
  top: number;
  left: number;
}

function readVisualViewport(): ViewportRect {
  if (typeof window === 'undefined') return { vw: 390, vh: 844, top: 0, left: 0 };
  const vv = window.visualViewport;
  if (vv) {
    return {
      vw: Math.round(vv.width),
      vh: Math.round(vv.height),
      top: Math.round(vv.offsetTop),
      left: Math.round(vv.offsetLeft),
    };
  }
  return { vw: window.innerWidth, vh: window.innerHeight, top: 0, left: 0 };
}

function renderEmoji(emoji: string, cls = 'text-[22px] leading-none') {
  return isExclusiveShortcode(emoji) ? <ExclusiveEmojiImg shortcode={emoji} size="sm" /> : <span className={cls}>{emoji}</span>;
}

/* --------------------------------------------------------------------------------------------- strip */

function ReactionStrip({
  myReaction,
  onPick,
  onMore,
  compact,
}: {
  myReaction: string | null;
  onPick: (emoji: string) => void;
  onMore: () => void;
  compact?: boolean;
}) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ id: number; x: number; left: number; moved: boolean } | null>(null);
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);
  const [edges, setEdges] = useState({ start: false, end: true });

  useEffect(
    () => () => {
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
      }
    },
    []
  );

  const updateEdges = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    setEdges({ start: el.scrollLeft > 2, end: el.scrollLeft < max - 2 });
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    updateEdges();
    // Mouse wheel (vertical) scrolls the strip sideways - needs a non-passive listener to stop the page.
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [updateEdges]);

  // Mouse drag-to-scroll (touch already scrolls natively with momentum).
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const el = scrollerRef.current;
    if (!el) return;
    dragRef.current = { id: e.pointerId, x: e.clientX, left: el.scrollLeft, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    const el = scrollerRef.current;
    if (!d || !el || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    if (!d.moved && Math.abs(dx) > 5) {
      d.moved = true;
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    if (d.moved) el.scrollLeft = d.left - dx;
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    if (d.moved) {
      suppressClickRef.current = true;
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
      }
      suppressClickTimerRef.current = window.setTimeout(() => {
        suppressClickTimerRef.current = null;
        suppressClickRef.current = false;
      }, 0);
    }
    dragRef.current = null;
  };

  const nudge = (dir: 1 | -1) => {
    const el = scrollerRef.current;
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.7, behavior: 'smooth' });
  };

  const size = compact ? 'w-9 h-9' : 'w-10 h-10';
  return (
    <div
      role="toolbar"
      aria-label="Reactions"
      className="relative flex items-center gap-1 rounded-full bg-white dark:bg-[#233138] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_8px_28px_rgba(0,0,0,0.18)] pl-1 pr-1 py-1"
      onContextMenu={(e) => e.preventDefault()}
    >
      {edges.start && (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          onClick={() => nudge(-1)}
          className="hidden [@media(hover:hover)]:flex absolute left-0.5 z-10 w-6 h-6 rounded-full bg-white/95 dark:bg-[#2d3f48] shadow items-center justify-center text-slate-500"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
      )}
      <div
        ref={scrollerRef}
        data-reaction-scroller="true"
        onScroll={updateEdges}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className="flex items-center gap-0.5 overflow-x-auto overscroll-x-contain snap-x snap-proximity [scrollbar-width:none] [&::-webkit-scrollbar]:hidden select-none"
        style={{
          touchAction: 'pan-x',
          WebkitMaskImage: `linear-gradient(to right, ${edges.start ? 'transparent' : '#000'} 0, #000 18px, #000 calc(100% - 18px), ${edges.end ? 'transparent' : '#000'} 100%)`,
          maskImage: `linear-gradient(to right, ${edges.start ? 'transparent' : '#000'} 0, #000 18px, #000 calc(100% - 18px), ${edges.end ? 'transparent' : '#000'} 100%)`,
        }}
      >
        {REACTION_EMOJIS.map((emoji, i) => {
          const selected = myReaction === emoji;
          return (
            <motion.button
              key={emoji}
              type="button"
              aria-label={`React ${emoji}`}
              aria-pressed={selected}
              initial={{ scale: 0.4, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ delay: Math.min(i, 8) * 0.018, type: 'spring', stiffness: 520, damping: 26 }}
              onClick={() => {
                if (suppressClickRef.current) return;
                onPick(emoji);
              }}
              className={`${size} shrink-0 snap-start rounded-full flex items-center justify-center transition-transform duration-150 hover:scale-[1.22] active:scale-90 ${
                selected ? 'bg-[#00A884]/20 ring-1 ring-[#00A884]' : 'hover:bg-black/[0.05] dark:hover:bg-white/[0.08]'
              }`}
            >
              <span className="text-[24px] leading-none select-none" draggable={false}>
                {emoji}
              </span>
            </motion.button>
          );
        })}
        {myReaction && !REACTION_EMOJIS.includes(myReaction) && (
          <button
            type="button"
            aria-label={`React ${myReaction}`}
            aria-pressed
            onClick={() => onPick(myReaction)}
            className={`${size} shrink-0 snap-start rounded-full flex items-center justify-center bg-[#00A884]/20 ring-1 ring-[#00A884]`}
          >
            {renderEmoji(myReaction)}
          </button>
        )}
      </div>
      {edges.end && (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          onClick={() => nudge(1)}
          className="hidden [@media(hover:hover)]:flex absolute right-11 z-10 w-6 h-6 rounded-full bg-white/95 dark:bg-[#2d3f48] shadow items-center justify-center text-slate-500"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      )}
      <button
        type="button"
        onClick={onMore}
        aria-label="More emojis"
        className={`${size} shrink-0 rounded-full flex items-center justify-center bg-black/[0.05] dark:bg-white/[0.08] text-slate-600 dark:text-slate-200 hover:bg-black/[0.09] dark:hover:bg-white/[0.14] active:scale-90 transition-transform`}
      >
        <Plus className="w-[18px] h-[18px]" />
      </button>
    </div>
  );
}

/* ----------------------------------------------------------------------------------------- reactors */

function ReactionSummary({
  reactions,
  currentUserId,
  resolveUserName,
  onRemoveMine,
}: {
  reactions: MessageMenuReaction[];
  currentUserId?: string;
  resolveUserName?: (userId: string) => string;
  onRemoveMine: (emoji: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const grouped = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of reactions) map.set(r.emoji, (map.get(r.emoji) || 0) + 1);
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [reactions]);
  if (reactions.length === 0) return null;
  const nameOf = (id: string) => (id === currentUserId ? 'You' : resolveUserName?.(id) || 'Member');
  return (
    <div className="border-b border-black/[0.06] dark:border-white/[0.08]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full px-3.5 py-2.5 flex items-center gap-2 text-[13px] text-slate-600 dark:text-slate-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
      >
        <span className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
          {grouped.slice(0, 4).map(([emoji, count]) => (
            <span key={emoji} className="inline-flex items-center gap-0.5 shrink-0">
              {renderEmoji(emoji, 'text-[16px] leading-none')}
              <span className="font-mono text-[11px] tabular-nums">{count}</span>
            </span>
          ))}
        </span>
        <span className="text-[12px] font-medium shrink-0">
          {reactions.length === 1 ? '1 reaction' : `${reactions.length} reactions`}
        </span>
        <ChevronRight className={`w-4 h-4 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && (
        <ul className="max-h-48 overflow-y-auto pb-1" aria-label="Who reacted">
          {reactions.map((r) => {
            const mine = r.userId === currentUserId;
            return (
              <li key={`${r.userId}:${r.emoji}`}>
                <button
                  type="button"
                  disabled={!mine}
                  onClick={() => mine && onRemoveMine(r.emoji)}
                  className="w-full px-3.5 py-1.5 flex items-center gap-2.5 text-left text-[13px] disabled:cursor-default enabled:hover:bg-black/[0.04] dark:enabled:hover:bg-white/[0.06]"
                >
                  {renderEmoji(r.emoji, 'text-[18px] leading-none')}
                  <span className="flex-1 min-w-0 truncate text-slate-800 dark:text-slate-100">{nameOf(r.userId)}</span>
                  {mine && <span className="text-[11px] text-slate-400">Tap to remove</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* --------------------------------------------------------------------------------------------- menu */

function ActionList({ actions, onClose, dense }: { actions: MessageMenuAction[]; onClose: () => void; dense?: boolean }) {
  return (
    <div role="menu" className="py-1">
      {actions.map((a) => (
        <button
          key={a.key}
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            if (a.key === 'reply' || a.key === 'edit') {
              // Run synchronously inside the user gesture so iOS Safari / Android WebView open the keyboard.
              a.onSelect();
              return;
            }
            // run after the overlay is gone so confirm dialogs / the forward sheet open on top cleanly
            window.setTimeout(a.onSelect, 0);
          }}
          className={`w-full flex items-center gap-3 px-3.5 ${dense ? 'py-2' : 'py-2.5'} text-left text-[14.5px] transition-colors ${
            a.destructive
              ? 'text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40'
              : 'text-slate-800 dark:text-slate-100 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:bg-black/[0.07]'
          }`}
        >
          <span className={`w-5 h-5 flex items-center justify-center shrink-0 ${a.destructive ? '' : 'text-slate-500 dark:text-slate-300'}`}>
            {a.icon}
          </span>
          <span className="flex-1">{a.label}</span>
        </button>
      ))}
    </div>
  );
}

export function MessageActionMenu(props: MessageActionMenuProps) {
  const {
    mode,
    anchorEl,
    point,
    isMine,
    canReact,
    myReaction,
    reactions,
    currentUserId,
    resolveUserName,
    statusLine,
    actions,
    onReact,
    onClose,
  } = props;
  const { bottomInset, safeAreaTop } = useLayoutInsets();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [vp, setVp] = useState<ViewportRect>(() => readVisualViewport());
  const [geom, setGeom] = useState<{
    rect: DOMRect;
    scale: number;
    shift: number;
    vw: number;
    vh: number;
    bandTop: number;
    bandBottom: number;
  } | null>(null);
  const [contextPos, setContextPos] = useState<{
    left: number;
    top: number;
    maxHeight: number;
    originY: 'top' | 'bottom';
    originX: 'left' | 'right';
  } | null>(null);
  const previewHostRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  // Desktop: the full emoji picker opens where the menu card was (no jump to the screen centre).
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const [pickerAnchor, setPickerAnchor] = useState<{ x: number; y: number } | null>(null);
  const [pickerPos, setPickerPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const initialWidthRef = useRef<number>(typeof window !== 'undefined' ? window.innerWidth : 0);

  // Capture trigger/focused element on mount so Escape/close restores focus cleanly.
  useEffect(() => {
    prevFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      const target = prevFocusRef.current || anchorEl;
      if (target && target.isConnected && typeof target.focus === 'function') {
        try {
          target.focus({ preventScroll: true });
        } catch {
          // Ignore focus errors on non-focusable elements
        }
      }
    };
  }, [anchorEl]);

  const handleClose = useCallback(() => {
    onClose();
    const target = prevFocusRef.current || anchorEl;
    if (target && target.isConnected && typeof target.focus === 'function') {
      window.setTimeout(() => {
        try {
          target.focus({ preventScroll: true });
        } catch {
          // ignore
        }
      }, 0);
    }
  }, [onClose, anchorEl]);

  useBackHandler('msg-action-menu', true, () => {
    if (pickerOpen) setPickerOpen(false);
    else handleClose();
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (pickerOpen) setPickerOpen(false);
        else handleClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [handleClose, pickerOpen]);

  // Re-clamp on visualViewport changes (mobile keyboard open/close, Safari toolbar collapse).
  // Only close if the layout width shifts drastically (rotation / desktop resize).
  useEffect(() => {
    const syncVp = () => setVp(readVisualViewport());
    const onWindowResize = () => {
      const w = window.innerWidth;
      if (Math.abs(w - initialWidthRef.current) > 80) {
        handleClose();
        return;
      }
      syncVp();
    };
    const vv = window.visualViewport;
    window.addEventListener('resize', onWindowResize);
    vv?.addEventListener('resize', syncVp);
    vv?.addEventListener('scroll', syncVp);
    return () => {
      window.removeEventListener('resize', onWindowResize);
      vv?.removeEventListener('resize', syncVp);
      vv?.removeEventListener('scroll', syncVp);
    };
  }, [handleClose]);

  const bandTop = vp.top + safeAreaTop + PAD;
  // When keyboard is open (visualViewport is significantly shorter than innerHeight), the bottom
  // chrome sits below the visible area, so only apply the full bottomInset when chrome is visible.
  const keyboardOpen = typeof window !== 'undefined' && window.innerHeight - vp.vh > 140;
  const effectiveBottomInset = keyboardOpen ? Math.max(PAD, Math.min(bottomInset, 24)) : bottomInset;
  const bandBottom = Math.max(bandTop + 140, vp.top + vp.vh - effectiveBottomInset - PAD);

  /* ---------------- sheet: lift a copy of the bubble ---------------- */
  useLayoutEffect(() => {
    if (mode !== 'sheet' || !anchorEl) return;
    const rect = anchorEl.getBoundingClientRect();
    const availableH = Math.max(120, bandBottom - bandTop);
    const maxPreviewH = Math.max(100, Math.min(vp.vh * 0.38, availableH * 0.45));
    const scale = rect.height > maxPreviewH ? maxPreviewH / rect.height : 1;
    setGeom({
      rect,
      scale,
      shift: 0,
      vw: vp.vw,
      vh: vp.vh,
      bandTop,
      bandBottom,
    });
    const prevOpacity = anchorEl.style.opacity;
    anchorEl.style.opacity = '0';
    return () => {
      anchorEl.style.opacity = prevOpacity;
    };
  }, [mode, anchorEl, vp.vw, vp.vh, bandTop, bandBottom]);

  // Put a clone of the bubble into the lifted preview (pure visual copy, not interactive).
  useLayoutEffect(() => {
    if (mode !== 'sheet' || !anchorEl || !previewHostRef.current || !geom) return;
    const host = previewHostRef.current;
    const clone = anchorEl.cloneNode(true) as HTMLElement;
    snapshotMedia(anchorEl, clone);
    clone.removeAttribute('data-message-bubble');
    clone.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
    // the bubble's own ⋮ button / heart burst are not part of the lifted copy
    clone.querySelectorAll('[aria-label="Message options"], .p2p-heart-burst').forEach((el) => el.remove());
    clone.style.opacity = '1';
    // Bubbles use a 95% background in the list; the lifted copy must be solid so nothing shows through.
    const bg = getComputedStyle(anchorEl).backgroundColor;
    const solid = bg
      .replace(/^rgba\(\s*([^,]+),\s*([^,]+),\s*([^,]+),[^)]*\)$/, 'rgb($1, $2, $3)')
      .replace(/\s*\/\s*[\d.]+%?\s*\)$/, ')');
    if (solid && solid !== 'transparent') clone.style.backgroundColor = solid;
    clone.style.transform = 'none';
    clone.style.transition = 'none';
    clone.style.width = `${geom.rect.width}px`;
    clone.style.maxWidth = 'none';
    clone.style.margin = '0';
    host.replaceChildren(clone);
    return () => {
      host.replaceChildren();
    };
  }, [mode, anchorEl, geom]);

  // After the menu is measured, slide the preview so bar + preview + menu fit strictly in [bandTop, bandBottom].
  useLayoutEffect(() => {
    if (mode !== 'sheet' || !geom || !menuRef.current) return;
    // scrollHeight = the menu's natural height (offsetHeight is already clamped by maxHeight).
    const menuH = menuRef.current.scrollHeight;
    const prevH = geom.rect.height * geom.scale;
    const barSpace = canReact ? BAR_H + GAP : 0;
    let top = geom.rect.top;
    const stackBottom = top + prevH + GAP + menuH;
    if (stackBottom > geom.bandBottom) top -= stackBottom - geom.bandBottom;
    // Reaction strip must stay glued and visible inside the safe band; the action list scrolls instead.
    if (top - barSpace < geom.bandTop) top = geom.bandTop + barSpace;
    const shift = Math.round(top - geom.rect.top);
    if (shift !== geom.shift) setGeom({ ...geom, shift });
  }, [mode, geom, canReact, actions.length, reactions.length]);

  /* ---------------- context: menu at the cursor / bubble ---------------- */
  useLayoutEffect(() => {
    if (mode !== 'context' || !cardRef.current) return;
    const naturalH = cardRef.current.scrollHeight || cardRef.current.offsetHeight;
    const bandH = Math.max(120, bandBottom - bandTop);
    const h = Math.min(naturalH, bandH);
    let x = point?.x;
    let y = point?.y;
    const anchorRect = anchorEl?.getBoundingClientRect();
    if (x === undefined || y === undefined) {
      x = anchorRect ? (isMine ? anchorRect.right - CONTEXT_W : anchorRect.left) : vp.left + vp.vw / 2 - CONTEXT_W / 2;
      y = anchorRect ? anchorRect.bottom + 4 : bandTop + (bandH - h) / 2;
    }
    const left = Math.max(vp.left + PAD, Math.min(x, vp.left + vp.vw - PAD - CONTEXT_W));
    let top = y;
    let originY: 'top' | 'bottom' = 'top';
    if (y + h > bandBottom) {
      const aboveY = anchorRect && !point ? anchorRect.top - 4 - h : y - h;
      if (aboveY >= bandTop) {
        top = aboveY;
      } else {
        top = Math.max(bandTop, bandBottom - h);
      }
      originY = 'bottom';
    }
    top = Math.max(bandTop, Math.min(top, Math.max(bandTop, bandBottom - h)));
    setContextPos({
      left,
      top,
      maxHeight: bandH,
      originY,
      originX: isMine ? 'right' : 'left',
    });
  }, [mode, point, anchorEl, isMine, actions.length, reactions.length, vp.left, vp.vw, bandTop, bandBottom]);

  useLayoutEffect(() => {
    if (mode !== 'context' || !pickerOpen) {
      setPickerPos(null);
      return;
    }
    const el = pickerRef.current;
    if (!el) return;
    const w = el.offsetWidth;
    const bandH = Math.max(160, bandBottom - bandTop);
    const h = Math.min(el.offsetHeight, bandH);
    const ax = pickerAnchor?.x ?? vp.left + vp.vw / 2 - w / 2;
    const ay = pickerAnchor?.y ?? bandTop + (bandH - h) / 2;
    setPickerPos({
      left: Math.round(Math.max(vp.left + PAD, Math.min(ax, vp.left + vp.vw - PAD - w))),
      top: Math.round(Math.max(bandTop, Math.min(ay, Math.max(bandTop, bandBottom - h)))),
      maxHeight: bandH,
    });
  }, [mode, pickerOpen, pickerAnchor, vp.left, vp.vw, bandTop, bandBottom]);

  const openContextPicker = () => {
    const r = cardRef.current?.getBoundingClientRect();
    setPickerAnchor(r ? { x: r.left, y: r.top } : null);
    setPickerOpen(true);
  };

  const pick = (emoji: string) => {
    onReact(emoji);
    onClose();
  };

  // The menu is a portal, but React still bubbles its events up to the message bubble / chat list
  // (double-click = reply, touch = long-press / swipe, right-click = reopen...). Keep them inside.
  const stopBubbling = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };
  const isolate = {
    onClick: stopBubbling,
    onDoubleClick: stopBubbling,
    onMouseDown: stopBubbling,
    onPointerDown: stopBubbling,
    onTouchStart: stopBubbling,
    onTouchMove: stopBubbling,
    onTouchEnd: stopBubbling,
    onContextMenu: stopBubbling,
    onKeyDown: stopBubbling,
  };

  const body =
    mode === 'sheet' ? (
      <div className="fixed inset-0 z-[110]" style={{ touchAction: 'none' }} data-message-action-menu="true" {...isolate}>
        {/* R44: the blur layer (not on Android) is static; only the dim layer fades - animating the
            opacity of a backdrop-filter element forces the blur to be redrawn on every frame. */}
        {!CHEAP_FX && (
          <div className="absolute inset-0 pointer-events-none" style={{ WebkitBackdropFilter: 'blur(3px)', backdropFilter: 'blur(3px)' }} />
        )}
        <motion.div
          className={`absolute inset-0 ${CHEAP_FX ? 'bg-black/45 dark:bg-black/60' : 'bg-black/35 dark:bg-black/55'}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.16 }}
          onClick={handleClose}
          onContextMenu={(e) => {
            e.preventDefault();
            handleClose();
          }}
        />
        {geom && (
          <>
            <motion.div
              aria-hidden="true"
              className="absolute pointer-events-none"
              style={{
                left: geom.rect.left,
                top: geom.rect.top,
                width: geom.rect.width,
                height: geom.rect.height * geom.scale,
                overflow: 'visible',
              }}
              initial={{ y: 0 }}
              animate={{ y: geom.shift }}
              transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            >
              <div
                ref={previewHostRef}
                style={{
                  transform: geom.scale < 1 ? `scale(${geom.scale})` : undefined,
                  transformOrigin: isMine ? 'top right' : 'top left',
                  width: geom.rect.width,
                  filter: CHEAP_FX ? undefined : 'drop-shadow(0 10px 24px rgba(0,0,0,0.22))',
                }}
              />
            </motion.div>

            {canReact && !pickerOpen && (
              <motion.div
                className="absolute"
                style={(() => {
                  const barW = Math.min(geom.vw - PAD * 2, 360);
                  const left = Math.max(
                    PAD,
                    Math.min(isMine ? geom.rect.right - barW : geom.rect.left, geom.vw - PAD - barW)
                  );
                  const barTop = Math.max(geom.bandTop, geom.rect.top + geom.shift - BAR_H - GAP);
                  return {
                    left,
                    width: barW,
                    top: barTop,
                    transformOrigin: isMine ? 'bottom right' : 'bottom left',
                  };
                })()}
                initial={{ opacity: 0, y: 10, scale: 0.92 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ type: 'spring', stiffness: 480, damping: 30 }}
              >
                <ReactionStrip myReaction={myReaction} onPick={pick} onMore={() => setPickerOpen(true)} />
              </motion.div>
            )}

            {!pickerOpen && (
              <motion.div
                ref={menuRef}
                className="absolute rounded-2xl bg-white dark:bg-[#1f2c33] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_12px_36px_rgba(0,0,0,0.22)] overflow-y-auto overscroll-contain"
                style={(() => {
                  const w = Math.min(MENU_W, geom.vw - PAD * 2);
                  const left = Math.max(
                    PAD,
                    Math.min(isMine ? geom.rect.right - w : geom.rect.left, geom.vw - PAD - w)
                  );
                  const top = geom.rect.top + geom.shift + geom.rect.height * geom.scale + GAP;
                  const maxHeight = Math.max(120, geom.bandBottom - top);
                  return {
                    left,
                    width: w,
                    top,
                    maxHeight,
                    transformOrigin: isMine ? 'top right' : 'top left',
                  };
                })()}
                initial={{ opacity: 0, y: -8, scale: 0.94 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ type: 'spring', stiffness: 480, damping: 32 }}
              >
                {statusLine}
                <ReactionSummary
                  reactions={reactions}
                  currentUserId={currentUserId}
                  resolveUserName={resolveUserName}
                  onRemoveMine={pick}
                />
                <ActionList actions={actions} onClose={handleClose} />
              </motion.div>
            )}
          </>
        )}
        {pickerOpen && (
          <div
            className="absolute inset-0 flex items-end sm:items-center justify-center sm:p-3"
            style={{ paddingBottom: keyboardOpen ? 0 : `${effectiveBottomInset}px` }}
            onClick={() => setPickerOpen(false)}
          >
            <motion.div
              className="w-full sm:w-auto max-h-full overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
              initial={{ y: 48, opacity: 0.7 }}
              animate={{ y: 0, opacity: 1 }}
              transition={{ type: 'spring', stiffness: 420, damping: 36 }}
            >
              {/* R42: WhatsApp / Telegram style - the full emoji panel slides up as a bottom sheet */}
              <EmojiPicker variant="sheet" onSelect={pick} onClose={() => setPickerOpen(false)} />
            </motion.div>
          </div>
        )}
      </div>
    ) : (
      <div className="fixed inset-0 z-[110]" data-message-action-menu="true" {...isolate}>
        <div
          className="absolute inset-0"
          onMouseDown={handleClose}
          onTouchStart={handleClose}
          onWheel={handleClose}
          onContextMenu={(e) => {
            e.preventDefault();
            handleClose();
          }}
        />
        {!pickerOpen ? (
          <motion.div
            ref={cardRef}
            className="absolute rounded-2xl bg-white dark:bg-[#1f2c33] border border-black/[0.07] dark:border-white/[0.09] shadow-[0_14px_40px_rgba(0,0,0,0.24)] flex flex-col overflow-hidden"
            style={{
              width: CONTEXT_W,
              left: contextPos?.left ?? -9999,
              top: contextPos?.top ?? -9999,
              maxHeight: contextPos?.maxHeight ?? Math.max(160, bandBottom - bandTop),
              transformOrigin: `${contextPos?.originY ?? 'top'} ${contextPos?.originX ?? (isMine ? 'right' : 'left')}`,
            }}
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{ opacity: contextPos ? 1 : 0, scale: contextPos ? 1 : 0.94 }}
            transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] }}
            onContextMenu={(e) => e.preventDefault()}
          >
            {canReact && (
              <div className="p-1.5 border-b border-black/[0.06] dark:border-white/[0.08] shrink-0">
                <ReactionStrip compact myReaction={myReaction} onPick={pick} onMore={openContextPicker} />
              </div>
            )}
            <div className="overflow-y-auto overscroll-contain min-h-0 flex-1">
              {statusLine}
              <ReactionSummary
                reactions={reactions}
                currentUserId={currentUserId}
                resolveUserName={resolveUserName}
                onRemoveMine={pick}
              />
              <ActionList actions={actions} onClose={handleClose} dense />
            </div>
          </motion.div>
        ) : (
          <>
            <div
              className="absolute inset-0"
              onMouseDown={() => setPickerOpen(false)}
              onContextMenu={(e) => {
                e.preventDefault();
                setPickerOpen(false);
              }}
            />
            <motion.div
              ref={pickerRef}
              className="absolute overflow-y-auto overscroll-contain rounded-2xl"
              style={{
                left: pickerPos?.left ?? 0,
                top: pickerPos?.top ?? 0,
                maxHeight: pickerPos?.maxHeight ?? Math.max(160, bandBottom - bandTop),
                visibility: pickerPos ? 'visible' : 'hidden',
                transformOrigin: 'top left',
              }}
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: pickerPos ? 1 : 0, scale: pickerPos ? 1 : 0.96 }}
              transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] }}
              onMouseDown={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.preventDefault()}
            >
              <EmojiPicker onSelect={pick} onClose={() => setPickerOpen(false)} />
            </motion.div>
          </>
        )}
      </div>
    );

  return createPortal(body, document.body);
}
