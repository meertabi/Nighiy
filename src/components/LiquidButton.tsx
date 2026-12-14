import React, { useEffect, useId, useRef } from 'react';

/**
 * Liquid button: a pill-shaped button whose outline is a spring-mass "jelly".
 * The outline wobbles when the pointer moves near it, on enter/leave and on press.
 *
 * Performance:
 * - Pure SVG path (~40 points). The animation loop only runs while the jelly is moving
 *   and stops completely when it settles (zero CPU when idle).
 * - When Liquid Glass is OFF (<html> has no `lg-on` class) the SVG is hidden by CSS and the
 *   button falls back to the classic solid brand button. No physics runs.
 */
type Tone = 'brand' | 'danger';

export interface LiquidButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: Tone;
  children: React.ReactNode;
}

interface Pt {
  x: number;
  y: number;
  nx: number;
  ny: number;
  d: number;
  v: number;
}

const PAD = 22;

const TONES: Record<Tone, { a: string; b: string; c: string; glow: string }> = {
  brand: { a: '#25D366', b: '#00A884', c: '#00806A', glow: 'rgba(0,168,132,0.45)' },
  danger: { a: '#FF7A7A', b: '#EF4444', c: '#B91C1C', glow: 'rgba(239,68,68,0.45)' },
};

function glassOn(): boolean {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('lg-on');
}

export function LiquidButton({ tone = 'brand', className = '', children, disabled, ...rest }: LiquidButtonProps) {
  const uid = useId().replace(/:/g, '');
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const bodyRef = useRef<SVGPathElement | null>(null);
  const shineRef = useRef<SVGPathElement | null>(null);
  const rimRef = useRef<SVGPathElement | null>(null);
  const ptsRef = useRef<Pt[]>([]);
  const rafRef = useRef<number | null>(null);
  const rectRef = useRef<DOMRect | null>(null);
  const lastPtrRef = useRef<{ x: number; y: number } | null>(null);
  const disabledRef = useRef<boolean>(Boolean(disabled));
  disabledRef.current = Boolean(disabled);

  const t = TONES[tone];

  useEffect(() => {
    const btn = btnRef.current;
    if (!btn) return;

    const buildPath = (scale: number, inset: number): string => {
      const P = ptsRef.current.map((q) => [q.x + q.nx * (q.d * scale - inset), q.y + q.ny * (q.d * scale - inset)]);
      const n = P.length;
      if (!n) return '';
      const mid = (i: number) => {
        const a = P[i % n];
        const b = P[(i + 1) % n];
        return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      };
      const m0 = mid(0);
      let s = `M${m0[0].toFixed(2)},${m0[1].toFixed(2)}`;
      for (let i = 1; i <= n; i += 1) {
        const c = P[i % n];
        const e = mid(i);
        s += `Q${c[0].toFixed(2)},${c[1].toFixed(2)} ${e[0].toFixed(2)},${e[1].toFixed(2)}`;
      }
      return `${s}Z`;
    };

    const draw = () => {
      bodyRef.current?.setAttribute('d', buildPath(1, 0));
      rimRef.current?.setAttribute('d', buildPath(1, 0.5));
      shineRef.current?.setAttribute('d', buildPath(0.8, 3));
    };

    const build = () => {
      const r = btn.getBoundingClientRect();
      rectRef.current = r;
      const w = r.width;
      const h = r.height;
      if (w < 10 || h < 10) return;
      const R = h / 2;
      const straight = Math.max(0, w - 2 * R);
      const per = 2 * straight + 2 * Math.PI * R;
      const N = Math.max(28, Math.min(64, Math.round(per / 9)));
      const pts: Pt[] = [];
      for (let i = 0; i < N; i += 1) {
        let s = (i / N) * per;
        let x: number;
        let y: number;
        let nx: number;
        let ny: number;
        if (s < straight) {
          x = R + s; y = 0; nx = 0; ny = -1;
        } else if ((s -= straight) < Math.PI * R) {
          const a = -Math.PI / 2 + s / R;
          x = w - R + Math.cos(a) * R; y = R + Math.sin(a) * R; nx = Math.cos(a); ny = Math.sin(a);
        } else if ((s -= Math.PI * R) < straight) {
          x = w - R - s; y = h; nx = 0; ny = 1;
        } else {
          s -= straight;
          const a = Math.PI / 2 + s / R;
          x = R + Math.cos(a) * R; y = R + Math.sin(a) * R; nx = Math.cos(a); ny = Math.sin(a);
        }
        pts.push({ x: x + PAD, y: y + PAD, nx, ny, d: 0, v: 0 });
      }
      ptsRef.current = pts;
      draw();
    };

    const step = () => {
      rafRef.current = null;
      const pts = ptsRef.current;
      const n = pts.length;
      if (!n) return;
      let energy = 0;
      for (let i = 0; i < n; i += 1) {
        const q = pts[i];
        const a = pts[(i - 1 + n) % n];
        const b = pts[(i + 1) % n];
        q.v += -q.d * 0.085 + ((a.d + b.d) / 2 - q.d) * 0.18;
        q.v *= 0.86;
      }
      for (const q of pts) {
        q.d = Math.max(-14, Math.min(16, q.d + q.v));
        energy += Math.abs(q.v) + Math.abs(q.d) * 0.1;
      }
      draw();
      if (energy > 0.05) {
        rafRef.current = requestAnimationFrame(step);
      } else {
        for (const q of pts) { q.d = 0; q.v = 0; }
        draw();
      }
    };

    const kick = () => {
      if (rafRef.current === null) rafRef.current = requestAnimationFrame(step);
    };

    const pokeAt = (clientX: number, clientY: number, strength: number) => {
      if (!glassOn() || disabledRef.current) return;
      const r = rectRef.current || btn.getBoundingClientRect();
      const x = clientX - r.left + PAD;
      const y = clientY - r.top + PAD;
      for (const q of ptsRef.current) {
        const f = Math.max(0, 1 - Math.hypot(q.x - x, q.y - y) / 90);
        q.v += strength * 7 * f * f;
      }
      kick();
    };

    const onWindowMove = (e: PointerEvent) => {
      const last = lastPtrRef.current;
      lastPtrRef.current = { x: e.clientX, y: e.clientY };
      if (!last || !glassOn() || disabledRef.current) return;
      const r = rectRef.current;
      if (!r) return;
      if (e.clientX < r.left - 70 || e.clientX > r.right + 70 || e.clientY < r.top - 70 || e.clientY > r.bottom + 70) return;
      const vx = e.clientX - last.x;
      const vy = e.clientY - last.y;
      if (Math.hypot(vx, vy) < 0.2) return;
      const x = e.clientX - r.left + PAD;
      const y = e.clientY - r.top + PAD;
      let touched = false;
      for (const q of ptsRef.current) {
        const dist = Math.hypot(q.x - x, q.y - y);
        if (dist > 70) continue;
        const f = 1 - dist / 70;
        const along = vx * q.nx + vy * q.ny;
        q.v += Math.max(-8, Math.min(8, along * 0.32)) * f * f;
        touched = true;
      }
      if (touched) kick();
    };

    const refreshRect = () => {
      rectRef.current = btn.getBoundingClientRect();
    };
    const onDown = (e: PointerEvent) => pokeAt(e.clientX, e.clientY, 1);
    const onEnter = (e: PointerEvent) => { refreshRect(); pokeAt(e.clientX, e.clientY, 0.5); };
    const onLeave = (e: PointerEvent) => pokeAt(e.clientX, e.clientY, -0.6);

    let lastW = 0;
    let lastH = 0;
    const buildIfResized = (force = false) => {
      const r = btn.getBoundingClientRect();
      if (!force && Math.abs(r.width - lastW) < 0.5 && Math.abs(r.height - lastH) < 0.5) {
        rectRef.current = r;
        return;
      }
      lastW = r.width;
      lastH = r.height;
      build();
    };

    buildIfResized(true);
    let resizeRafId = 0;
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            const cr = entries[0]?.contentRect;
            if (cr && Math.abs(cr.width - lastW) < 0.5 && Math.abs(cr.height - lastH) < 0.5) return;
            if (resizeRafId) window.cancelAnimationFrame(resizeRafId);
            resizeRafId = window.requestAnimationFrame(() => {
              resizeRafId = 0;
              buildIfResized();
            });
          })
        : null;
    ro?.observe(btn);
    btn.addEventListener('pointerdown', onDown);
    btn.addEventListener('pointerenter', onEnter);
    btn.addEventListener('pointerleave', onLeave);
    window.addEventListener('pointermove', onWindowMove, { passive: true });
    window.addEventListener('scroll', refreshRect, { passive: true, capture: true });
    window.addEventListener('resize', refreshRect, { passive: true });

    return () => {
      window.cancelAnimationFrame(resizeRafId);
      ro?.disconnect();
      btn.removeEventListener('pointerdown', onDown);
      btn.removeEventListener('pointerenter', onEnter);
      btn.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('pointermove', onWindowMove);
      window.removeEventListener('scroll', refreshRect, { capture: true } as EventListenerOptions);
      window.removeEventListener('resize', refreshRect);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, []);

  return (
    <button
      ref={btnRef}
      disabled={disabled}
      data-tone={tone}
      className={`lg-liquid-btn ${className}`}
      {...rest}
    >
      <svg className="lg-liquid-shape" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id={`${uid}g`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor={t.a} />
            <stop offset="0.55" stopColor={t.b} />
            <stop offset="1" stopColor={t.c} />
          </linearGradient>
          <linearGradient id={`${uid}s`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fff" stopOpacity="0.5" />
            <stop offset="0.45" stopColor="#fff" stopOpacity="0.06" />
            <stop offset="1" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
          <filter id={`${uid}f`} x="-30%" y="-60%" width="160%" height="220%">
            <feDropShadow dx="0" dy="8" stdDeviation="9" floodColor={t.glow} floodOpacity="1" />
          </filter>
        </defs>
        <path ref={bodyRef} fill={`url(#${uid}g)`} filter={`url(#${uid}f)`} />
        <path ref={shineRef} fill={`url(#${uid}s)`} />
        <path ref={rimRef} fill="none" stroke="rgba(255,255,255,0.55)" strokeWidth="1" />
      </svg>
      <span className="lg-liquid-label">{children}</span>
    </button>
  );
}
