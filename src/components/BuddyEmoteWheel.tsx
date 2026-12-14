/**
 * BuddyEmoteWheel — GTA-weapon-wheel style radial menu to make the buddy play one specific
 * animation. Opened by a long press on the buddy (phone / APK / PWA) or a triple click (PC).
 *
 *  - 8 numbered slots per page (1, 2, 3 …); the hovered slot's name shows in the middle.
 *  - Touch: keep the finger down after the long press and slide onto a number, then lift —
 *    or lift first and tap a number. Mouse: hover + click. Wheel / ‹ › / arrow keys change page.
 *  - Tap outside the ring or press Esc to close.
 */
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';

export interface EmoteWheelItem {
  id: string;
  label: string;
}

export interface EmoteWheelHandle {
  /** Pointer position while the opening finger is still down (long press → slide). */
  hover: (clientX: number, clientY: number) => void;
  /** The opening finger was lifted: pick the slot under it (if any), else keep the wheel open. */
  release: (clientX: number, clientY: number) => void;
}

interface Props {
  items: EmoteWheelItem[];
  anchorX: number;
  anchorY: number;
  onPick: (id: string) => void;
  onClose: () => void;
}

const SLOTS = 8;
const GAP_DEG = 2.4;
/** Safety pause after opening before a slot can be picked (ms). */
const ARM_MS = 650;
/** How far the finger must slide from where the wheel opened before release-to-pick counts (px). */
const SLIDE_PX = 26;

/**
 * Picking a slot (or tapping outside) closes the wheel right inside pointerup. The browser then still
 * sends the follow-up click (and on phones the extra mouse events) — and with the wheel already gone
 * they land on whatever is behind it (a chat, a profile…). For a moment after a pick / close, those
 * leftover events are swallowed so the tap only plays the animation.
 */
const GHOST_EVENTS = ['click', 'dblclick', 'auxclick', 'mousedown', 'mouseup', 'contextmenu'] as const;
const GHOST_MS = 600;
let ghostUntil = 0;
let ghostOn = false;
function swallowGhost(e: Event): void {
  if (performance.now() > ghostUntil) return;
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation();
}
export function shieldGhostClicks(ms = GHOST_MS): void {
  if (typeof window === 'undefined') return;
  ghostUntil = performance.now() + ms;
  if (ghostOn) return;
  ghostOn = true;
  for (const t of GHOST_EVENTS) window.addEventListener(t, swallowGhost, true);
  const off = () => {
    const left = ghostUntil - performance.now();
    if (left > 0) {
      window.setTimeout(off, left + 20);
      return;
    }
    ghostOn = false;
    for (const t of GHOST_EVENTS) window.removeEventListener(t, swallowGhost, true);
  };
  window.setTimeout(off, ms + 20);
}

function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

function sectorPath(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  const [x0, y0] = polar(cx, cy, r1, a0);
  const [x1, y1] = polar(cx, cy, r1, a1);
  const [x2, y2] = polar(cx, cy, r0, a1);
  const [x3, y3] = polar(cx, cy, r0, a0);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M${x0},${y0} A${r1},${r1} 0 ${large} 1 ${x1},${y1} L${x2},${y2} A${r0},${r0} 0 ${large} 0 ${x3},${y3} Z`;
}

function shortLabel(label: string): string {
  return label.length > 11 ? `${label.slice(0, 10)}…` : label;
}

export const BuddyEmoteWheel = forwardRef<EmoteWheelHandle, Props>(function BuddyEmoteWheel(
  { items, anchorX, anchorY, onPick, onClose },
  ref
) {
  const [page, setPage] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const [shown, setShown] = useState(false);
  // Short safety pause right after opening: lifting the finger (or a 4th click on PC) must not
  // pick the slot that happens to be under it. Picks only count once the wheel is "armed".
  const [armed, setArmed] = useState(false);
  const armedRef = useRef(false);
  useEffect(() => {
    const id = window.setTimeout(() => {
      armedRef.current = true;
      setArmed(true);
    }, ARM_MS);
    return () => window.clearTimeout(id);
  }, []);
  /** A press that started on the open wheel (not the hold / click that opened it). */
  const downOnWheelRef = useRef(false);
  const pages = Math.max(1, Math.ceil(items.length / SLOTS));

  const vw = typeof window !== 'undefined' ? window.innerWidth : 400;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const R = Math.max(104, Math.min(138, Math.min(vw, vh) / 2 - 18));
  const r0 = R * 0.4;
  const cx = Math.min(Math.max(anchorX, R + 10), vw - R - 10);
  const cy = Math.min(Math.max(anchorY, R + 14), vh - R - 14);

  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const slotAt = useCallback(
    (x: number, y: number): number | 'center' | 'outside' => {
      const dx = x - cx;
      const dy = y - cy;
      const d = Math.hypot(dx, dy);
      if (d < r0) return 'center';
      if (d > R * 1.22) return 'outside';
      let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90 + 360 / SLOTS / 2;
      deg = ((deg % 360) + 360) % 360;
      const slot = Math.floor(deg / (360 / SLOTS));
      return page * SLOTS + slot < items.length ? slot : 'outside';
    },
    [cx, cy, r0, R, page, items.length]
  );

  const pickSlot = useCallback(
    (slot: number) => {
      const item = items[page * SLOTS + slot];
      if (item) onPick(item.id);
    },
    [items, page, onPick]
  );

  // Finger still down from the long press: GTA-style slide + release. Only a clear slide (well
  // away from where the finger was when the wheel opened), after the safety pause, picks a slot;
  // a small wobble while lifting the finger never does — the wheel just stays open for a tap.
  const movedRef = useRef(false);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  useImperativeHandle(
    ref,
    () => ({
      hover(x: number, y: number) {
        if (!startRef.current) startRef.current = { x, y };
        const s = slotAt(x, y);
        const far = Math.hypot(x - startRef.current.x, y - startRef.current.y) > SLIDE_PX;
        if (typeof s === 'number' && far && armedRef.current) movedRef.current = true;
        setHover(typeof s === 'number' ? s : null);
      },
      release(x: number, y: number) {
        const s = slotAt(x, y);
        if (armedRef.current && movedRef.current && typeof s === 'number') {
          shieldGhostClicks();
          pickSlot(s);
        }
        setHover(null);
      },
    }),
    [slotAt, pickSlot]
  );

  const changePage = useCallback(
    (delta: number) => {
      if (pages <= 1) return;
      setPage((p) => (p + delta + pages) % pages);
      setHover(null);
    },
    [pages]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') changePage(1);
      else if (e.key === 'ArrowLeft') changePage(-1);
      else if (/^[1-8]$/.test(e.key)) pickSlot(Number(e.key) - 1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, changePage, pickSlot]);

  const slotItems = useMemo(
    () => Array.from({ length: SLOTS }, (_, i) => items[page * SLOTS + i] || null),
    [items, page]
  );
  const hoveredItem = hover !== null ? slotItems[hover] : null;
  const step = 360 / SLOTS;

  return (
    <div
      className="fixed inset-0 z-[60] pointer-events-auto select-none"
      style={{
        background: `radial-gradient(circle at ${cx}px ${cy}px, rgba(0,0,0,0.42) 0, rgba(0,0,0,0.28) ${R * 1.6}px, rgba(0,0,0,0.12) 100%)`,
        opacity: shown ? 1 : 0,
        transition: 'opacity 140ms ease',
        touchAction: 'none',
        WebkitTouchCallout: 'none',
        WebkitUserSelect: 'none',
      }}
      role="dialog"
      aria-label="Buddy animations"
      onContextMenu={(e) => e.preventDefault()}
      onPointerMove={(e) => {
        const s = slotAt(e.clientX, e.clientY);
        setHover(typeof s === 'number' ? s : null);
      }}
      onPointerDown={() => {
        downOnWheelRef.current = armedRef.current;
      }}
      onPointerUp={(e) => {
        // Ignore the release / extra click of the gesture that opened the wheel.
        if (!downOnWheelRef.current || !armedRef.current) return;
        downOnWheelRef.current = false;
        const s = slotAt(e.clientX, e.clientY);
        if (typeof s === 'number' || s === 'outside') {
          // The tap is for the wheel only — never for what is behind it.
          e.preventDefault();
          e.stopPropagation();
          shieldGhostClicks();
        }
        if (typeof s === 'number') pickSlot(s);
        else if (s === 'outside') onClose();
      }}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onWheel={(e) => changePage(e.deltaY > 0 ? 1 : -1)}
    >
      <svg
        width={vw}
        height={vh}
        className="absolute inset-0"
        style={{
          transform: `scale(${shown ? 1 : 0.86})`,
          transformOrigin: `${cx}px ${cy}px`,
          transition: 'transform 160ms cubic-bezier(.2,.9,.3,1.2)',
        }}
      >
        <circle cx={cx} cy={cy} r={R + 3} fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth={1.5} />
        {slotItems.map((item, i) => {
          const a0 = -90 - step / 2 + i * step + GAP_DEG / 2;
          const a1 = a0 + step - GAP_DEG;
          const mid = (a0 + a1) / 2;
          const [tx, ty] = polar(cx, cy, (r0 + R) / 2, mid);
          const active = hover === i && item;
          return (
            <g key={i} opacity={item ? (armed ? 1 : 0.55) : 0.35} style={{ transition: 'opacity 160ms ease' }}>
              <path
                d={sectorPath(cx, cy, r0, R, a0, a1)}
                fill={active ? 'rgba(0,168,132,0.94)' : 'rgba(14,17,23,0.8)'}
                stroke={active ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.14)'}
                strokeWidth={active ? 2 : 1}
              />
              {item && (
                <>
                  <text
                    x={tx}
                    y={ty + 2}
                    textAnchor="middle"
                    fontSize={R > 120 ? 24 : 21}
                    fontWeight={800}
                    fill="#ffffff"
                    style={{ fontVariantNumeric: 'tabular-nums' }}
                  >
                    {page * SLOTS + i + 1}
                  </text>
                  <text
                    x={tx}
                    y={ty + 17}
                    textAnchor="middle"
                    fontSize={9.5}
                    fontWeight={600}
                    fill="rgba(255,255,255,0.78)"
                  >
                    {shortLabel(item.label)}
                  </text>
                </>
              )}
            </g>
          );
        })}
        <circle cx={cx} cy={cy} r={r0 - 5} fill="rgba(14,17,23,0.86)" stroke="rgba(255,255,255,0.2)" strokeWidth={1} />
        <text x={cx} y={cy - (pages > 1 ? 5 : -4)} textAnchor="middle" fontSize={11.5} fontWeight={700} fill="#ffffff">
          {hoveredItem ? shortLabel(hoveredItem.label) : 'Animations'}
        </text>
        {pages > 1 && (
          <text x={cx} y={cy + 13} textAnchor="middle" fontSize={10} fontWeight={600} fill="rgba(255,255,255,0.7)">
            {page + 1} / {pages}
          </text>
        )}
      </svg>
      {pages > 1 && (
        <>
          <button
            type="button"
            aria-label="Previous page"
            className="absolute flex items-center justify-center rounded-full text-white/90 active:scale-95"
            style={{ left: cx - r0 + 8, top: cy - 16, width: 26, height: 32, fontSize: 20, lineHeight: 1 }}
            onPointerUp={(e) => {
              e.stopPropagation();
              changePage(-1);
            }}
          >
            ‹
          </button>
          <button
            type="button"
            aria-label="Next page"
            className="absolute flex items-center justify-center rounded-full text-white/90 active:scale-95"
            style={{ left: cx + r0 - 34, top: cy - 16, width: 26, height: 32, fontSize: 20, lineHeight: 1 }}
            onPointerUp={(e) => {
              e.stopPropagation();
              changePage(1);
            }}
          >
            ›
          </button>
        </>
      )}
    </div>
  );
});

export default BuddyEmoteWheel;
