import React, { useEffect, useState } from 'react';
import { resolveCachedAvatarUrl } from '../lib/offlineStore.ts';
import { CREATOR_FRAME_SRC } from '../lib/creator.ts';

interface AvatarProps {
  src?: string | null;
  name: string;
  size?: '2xs' | 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  isOnline?: boolean;
  hideBorder?: boolean;
  /** Creator accounts get an animated gold ring. */
  creator?: boolean;
  /** Overrides `CREATOR_FRAME_SRC` for a one-off illustrated frame. */
  creatorFrameSrc?: string | null;
  className?: string;
}

const SIZE_CLASSES = {
  '2xs': 'w-[22px] h-[22px] text-[9px]',
  xs: 'w-7 h-7 text-xs',
  sm: 'w-9 h-9 text-xs',
  md: 'w-11 h-11 text-sm',
  lg: 'w-16 h-16 text-lg',
  xl: 'w-24 h-24 text-2xl',
};

function getInitials(name: string): string {
  const parts = (name || '?').trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase();
}

export function Avatar({
  src,
  name,
  size = 'md',
  isOnline,
  hideBorder = false,
  creator = false,
  creatorFrameSrc,
  className = '',
}: AvatarProps) {
  const [imgError, setImgError] = useState(false);
  const [frameError, setFrameError] = useState(false);
  const frameSrc = creator ? (creatorFrameSrc ?? CREATOR_FRAME_SRC) : null;
  // The artwork overhangs the avatar by 33% a side, which would run into the text in a chat row.
  // Small avatars keep the gold ring; the illustrated frame is for the roomier surfaces.
  const frameArt = frameSrc && (creatorFrameSrc || size === 'lg' || size === 'xl') ? frameSrc : null;
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(src || null);

  useEffect(() => {
    let active = true;
    setImgError(false);
    if (!src) {
      setResolvedSrc(null);
      return;
    }
    setResolvedSrc(src);
    if (src.startsWith('/api/avatars/')) {
      void resolveCachedAvatarUrl(src).then((cached) => {
        if (!active) return;
        if (cached) {
          setResolvedSrc(cached);
        } else if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          setImgError(true);
        }
      });
    }
    return () => {
      active = false;
    };
  }, [src]);

  return (
    <div
      className={`relative inline-flex items-center justify-center shrink-0 rounded-full ${SIZE_CLASSES[size]} ${
        creator ? 'p2p-creator-frame' : ''
      } ${className}`}
    >
      {creator && (
        <>
          <span className="p2p-creator-frame__glow" aria-hidden="true" />
          <span className="p2p-creator-frame__metal" aria-hidden="true" />
          <span className="p2p-creator-frame__shimmer" aria-hidden="true" />
          <span className="p2p-creator-frame__sweep" aria-hidden="true" />
          <span className="p2p-creator-frame__orbit" aria-hidden="true">
            <span className="p2p-creator-frame__spark" />
          </span>
        </>
      )}
      {frameArt && !frameError && (
        <img
          src={frameArt}
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFrameError(true)}
          className="p2p-creator-frame__art"
        />
      )}
      <div
        className={`${creator ? 'p2p-creator-frame__inner' : 'w-full h-full'} rounded-full overflow-hidden flex items-center justify-center ${
          hideBorder
            ? ''
            : 'ring-1 ring-inset ring-black/[0.08] dark:ring-white/[0.12]'
        }`}
      >
        {resolvedSrc && !imgError ? (
          <img
            src={resolvedSrc}
            alt={name}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setImgError(true)}
            className="block w-full h-full object-cover object-center bg-slate-100 dark:bg-slate-800"
          />
        ) : (
          <div
            className="w-full h-full bg-emerald-600/15 dark:bg-emerald-500/20 text-[#008069] dark:text-emerald-300 font-display font-semibold flex items-center justify-center select-none"
            aria-label={name}
          >
            {getInitials(name)}
          </div>
        )}
      </div>
      {isOnline === true && (
        <span
          title="Online now"
          className="absolute bottom-0 right-0 w-3 h-3 rounded-full bg-[#00A884] ring-2 ring-white dark:ring-[#111B21]"
        />
      )}
    </div>
  );
}
