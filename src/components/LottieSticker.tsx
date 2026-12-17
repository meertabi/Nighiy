import React, { useEffect, useRef, useState } from 'react';
import { loadLottie, loadNotoLottieText, loadTgsText } from '../lib/stickers.ts';
import { notoCpToChar } from '../lib/stickerCatalog.ts';

/**
 * Round 39: one built-in animated sticker (Google Noto Lottie, lottie-web LIGHT build, SVG renderer).
 * - mode="loop": plays while on screen (IntersectionObserver), pauses off screen / in hidden tabs.
 *   To keep CPU / battery low with many stickers in a chat, it plays MAX_PLAYS times each time it comes
 *   into view, then rests on the first frame; a tap replays it (Telegram-like).
 * - mode="hover": shows a still frame, plays while hovered / pressed (sticker panel: dozens of cells
 *   would otherwise all animate at once).
 * - Reduced motion or potato mode (html.perf-lite): always a still frame.
 * - Until the animation is ready (or if it can't load, e.g. offline on first use) the plain emoji is
 *   shown at the same size, so the layout never jumps.
 */
const MAX_PLAYS = 3;

export function LottieSticker({
  cp = '',
  tgsUrl,
  fallback,
  size,
  mode = 'loop',
  className = '',
}: {
  cp?: string;
  /** Round 40: animated Telegram sticker (.tgs) from an imported pack instead of a Noto id. */
  tgsUrl?: string;
  /** Round 40: shown until the animation is ready / if it can't load (e.g. a still image). */
  fallback?: React.ReactNode;
  size: number;
  mode?: 'loop' | 'hover';
  className?: string;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const animRef = useRef<{
    play: () => void;
    pause: () => void;
    goToAndStop: (v: number, f?: boolean) => void;
    goToAndPlay: (v: number, f?: boolean) => void;
    destroy: () => void;
  } | null>(null);
  const playsRef = useRef(0);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let io: IntersectionObserver | null = null;
    const host = hostRef.current;
    if (!host) return;
    setReady(false);

    const still = (() => {
      try {
        if (document.documentElement.classList.contains('perf-lite')) return true;
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      } catch {
        return false;
      }
    })();

    void (async () => {
      const [text, lottie] = await Promise.all([
        tgsUrl ? loadTgsText(tgsUrl) : loadNotoLottieText(cp),
        loadLottie().catch(() => null),
      ]);
      if (cancelled || !text || !lottie || !hostRef.current) return;
      let data: unknown;
      try {
        data = JSON.parse(text); // fresh object each time: lottie mutates the data it plays
      } catch {
        return;
      }
      const anim = lottie.loadAnimation({
        container: hostRef.current,
        renderer: 'svg',
        loop: mode === 'hover',
        autoplay: false,
        animationData: data,
        rendererSettings: { preserveAspectRatio: 'xMidYMid meet', progressiveLoad: true },
      });
      animRef.current = anim;
      let started = false;
      const onLoaded = () => {
        if (cancelled || started) return;
        started = true;
        anim.goToAndStop(0, true);
        setReady(true);
        if (still || mode === 'hover') return;
        anim.addEventListener('complete', () => {
          playsRef.current += 1;
          if (playsRef.current < MAX_PLAYS) anim.goToAndPlay(0, true);
          else anim.goToAndStop(0, true);
        });
        const start = () => {
          playsRef.current = 0;
          anim.goToAndPlay(0, true);
        };
        if (typeof IntersectionObserver === 'undefined') {
          start();
          return;
        }
        let wasVisible = false;
        io = new IntersectionObserver(
          (entries) => {
            const vis = entries.some((e) => e.isIntersecting) && document.visibilityState === 'visible';
            if (vis && !wasVisible) start();
            else if (!vis) anim.goToAndStop(0, true);
            wasVisible = vis;
          },
          { threshold: 0.05 }
        );
        io.observe(host);
      };
      anim.addEventListener('DOMLoaded', onLoaded);
      if ((anim as unknown as { isLoaded?: boolean }).isLoaded) onLoaded();
    })();

    return () => {
      cancelled = true;
      io?.disconnect();
      try {
        animRef.current?.destroy();
      } catch {
        // ignore
      }
      animRef.current = null;
    };
  }, [cp, tgsUrl, mode]);

  const hoverProps =
    mode === 'hover'
      ? {
          onPointerEnter: () => animRef.current?.play(),
          onPointerLeave: () => animRef.current?.goToAndStop(0, true),
        }
      : {
          // Tap replays (one more round of MAX_PLAYS)
          onClick: () => {
            if (!animRef.current) return;
            playsRef.current = 0;
            animRef.current.goToAndPlay(0, true);
          },
        };

  return (
    <div
      className={`relative select-none ${className}`}
      style={{ width: size, height: size }}
      aria-label={cp ? `${notoCpToChar(cp)} sticker` : 'Sticker'}
      role="img"
      {...hoverProps}
    >
      <div ref={hostRef} className="absolute inset-0 pointer-events-none" style={{ opacity: ready ? 1 : 0 }} />
      {!ready && fallback}
      {!ready && !fallback && (
        <span
          aria-hidden="true"
          className="absolute inset-0 flex items-center justify-center leading-none pointer-events-none"
          style={{ fontSize: Math.round(size * 0.72) }}
        >
          {cp ? notoCpToChar(cp) : ''}
        </span>
      )}
    </div>
  );
}

export default LottieSticker;
