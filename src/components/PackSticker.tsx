import React, { useEffect, useState } from 'react';
import { LottieSticker } from './LottieSticker.tsx';
import { packFileUrl, type PackStickerFormat } from '../lib/stickers.ts';

/**
 * Round 40: one sticker from an imported pack (Telegram / getstickerpack), loaded through our server.
 * - webp / png: plain image.
 * - tgs (animated Telegram sticker = gzipped Lottie): lottie-web, same play rules as built-in stickers.
 * - webm (video sticker): muted looping inline video.
 * - gif (R43, animated getstickerpack.com sticker): animated image over its still preview.
 * - variant "thumb" (sticker panel grid): always the small still thumbnail -> dozens of cells stay light.
 * If anything fails, `fallbackSrc` (the decrypted copy that came with the message) or the emoji is shown.
 */
export function PackSticker({
  packId,
  index,
  fmt,
  size,
  emoji = '',
  variant = 'full',
  fallbackSrc,
  uid,
}: {
  packId: string;
  index: number;
  fmt: PackStickerFormat;
  size: number;
  emoji?: string;
  variant?: 'full' | 'thumb';
  fallbackSrc?: string | null;
  uid?: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [packId, index, variant, uid]);
  const box: React.CSSProperties = { width: size, height: size };
  const label = emoji ? `${emoji} sticker` : 'Sticker';

  // R47: in a chat bubble the still is the FIRST thing painted, so it loads eagerly at high priority
  // (the sticker panel grid keeps lazy loading). It is the same URL the sender's sticker panel already
  // showed, so on the sender's side it comes straight from the image cache (no blank bubble).
  const inBubble = variant === 'full';
  const still = (src: string | null | undefined, onError?: () => void) =>
    src ? (
      <img
        src={src}
        alt={label}
        draggable={false}
        loading={inBubble ? 'eager' : 'lazy'}
        fetchPriority={inBubble ? 'high' : 'auto'}
        decoding="async"
        onError={onError}
        className="absolute inset-0 w-full h-full object-contain pointer-events-none select-none"
      />
    ) : (
      <span
        aria-hidden="true"
        className="absolute inset-0 flex items-center justify-center leading-none pointer-events-none select-none"
        style={{ fontSize: Math.round(size * 0.6) }}
      >
        {emoji || '⭐'}
      </span>
    );

  if (failed) {
    return (
      <div className="relative" style={box} role="img" aria-label={label}>
        {still(fallbackSrc)}
      </div>
    );
  }

  if (variant === 'thumb') {
    return (
      <div className="relative" style={box} role="img" aria-label={label}>
        {still(packFileUrl(packId, index, true, uid), () => setFailed(true))}
      </div>
    );
  }

  if (fmt === 'tgs') {
    return (
      <LottieSticker
        tgsUrl={packFileUrl(packId, index, false, uid)}
        size={size}
        fallback={still(fallbackSrc || packFileUrl(packId, index, true, uid))}
      />
    );
  }

  if (fmt === 'gif') {
    // R43: animated getstickerpack sticker (512 px GIF, 1-4 MB). The light still (the encrypted copy
    // that came with the message, or the server's first-frame PNG) shows at once; the animation
    // fades in over it as soon as it has loaded, so there is never an empty box or a half-drawn GIF.
    return (
      <GifPackSticker
        src={packFileUrl(packId, index, false, uid)}
        box={box}
        label={label}
        still={still(fallbackSrc || packFileUrl(packId, index, true, uid), () => setFailed(true))}
      />
    );
  }

  if (fmt === 'webm') {
    return (
      <div className="relative" style={box} role="img" aria-label={label}>
        <video
          src={packFileUrl(packId, index, false, uid)}
          poster={fallbackSrc || packFileUrl(packId, index, true, uid)}
          autoPlay
          muted
          loop
          playsInline
          disablePictureInPicture
          onError={() => setFailed(true)}
          className="absolute inset-0 w-full h-full object-contain pointer-events-none"
        />
      </div>
    );
  }

  if (fallbackSrc) {
    return (
      <div className="relative" style={box} role="img" aria-label={label}>
        {still(fallbackSrc)}
      </div>
    );
  }

  // R47: a WebP sticker is its own preview (the server sends the same file for both URLs) -> one image.
  if (fmt === 'webp') {
    return (
      <div className="relative" style={box} role="img" aria-label={label}>
        {still(packFileUrl(packId, index, true, uid), () => setFailed(true))}
      </div>
    );
  }

  // R47: PNG (getstickerpack, 512 px, 100-500 KB): the ~192 px still paints at once (cached from the
  // sticker panel on the sender's side, a few KB for the receiver); the sharp original fades in over it.
  return (
    <GifPackSticker
      src={packFileUrl(packId, index, false, uid)}
      box={box}
      label={label}
      still={still(packFileUrl(packId, index, true, uid), () => setFailed(true))}
    />
  );
}

/** Still preview first, the full file fades in over it once loaded (R43 GIF; R47 also sharp PNG). */
function GifPackSticker({
  src,
  box,
  label,
  still,
  lowPriority = true,
}: {
  src: string;
  box: React.CSSProperties;
  label: string;
  still: React.ReactNode;
  lowPriority?: boolean;
}) {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    setLoaded(false);
  }, [src]);
  return (
    <div className="relative" style={box} role="img" aria-label={label}>
      {!loaded && still}
      <img
        src={src}
        alt=""
        aria-hidden="true"
        draggable={false}
        decoding="async"
        // R45: the big animated GIF loads after messages / stills (its still preview is already showing).
        fetchPriority={lowPriority ? 'low' : 'auto'}
        onLoad={() => setLoaded(true)}
        // R47: if the full file fails, the still simply stays (never an empty box).
        className="absolute inset-0 w-full h-full object-contain pointer-events-none select-none transition-opacity duration-200"
        style={{ opacity: loaded ? 1 : 0 }}
      />
    </div>
  );
}

export default PackSticker;
