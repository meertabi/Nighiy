import React, { useState } from 'react';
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
}: {
  packId: string;
  index: number;
  fmt: PackStickerFormat;
  size: number;
  emoji?: string;
  variant?: 'full' | 'thumb';
  fallbackSrc?: string | null;
}) {
  const [failed, setFailed] = useState(false);
  const box: React.CSSProperties = { width: size, height: size };
  const label = emoji ? `${emoji} sticker` : 'Sticker';

  const still = (src: string | null | undefined, onError?: () => void) =>
    src ? (
      <img
        src={src}
        alt={label}
        draggable={false}
        loading="lazy"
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
        {still(packFileUrl(packId, index, true), () => setFailed(true))}
      </div>
    );
  }

  if (fmt === 'tgs') {
    return (
      <LottieSticker
        tgsUrl={packFileUrl(packId, index)}
        size={size}
        fallback={still(fallbackSrc || packFileUrl(packId, index, true))}
      />
    );
  }

  if (fmt === 'gif') {
    // R43: animated getstickerpack sticker (512 px GIF, 1-4 MB). The light still (the encrypted copy
    // that came with the message, or the server's first-frame PNG) shows at once; the animation
    // fades in over it as soon as it has loaded, so there is never an empty box or a half-drawn GIF.
    return <GifPackSticker src={packFileUrl(packId, index)} box={box} label={label} still={still(fallbackSrc || packFileUrl(packId, index, true))} onFail={() => setFailed(true)} />;
  }

  if (fmt === 'webm') {
    return (
      <div className="relative" style={box} role="img" aria-label={label}>
        <video
          src={packFileUrl(packId, index)}
          poster={fallbackSrc || packFileUrl(packId, index, true)}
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

  return (
    <div className="relative" style={box} role="img" aria-label={label}>
      {fallbackSrc ? still(fallbackSrc) : still(packFileUrl(packId, index), () => setFailed(true))}
    </div>
  );
}

function GifPackSticker({
  src,
  box,
  label,
  still,
  onFail,
}: {
  src: string;
  box: React.CSSProperties;
  label: string;
  still: React.ReactNode;
  onFail: () => void;
}) {
  const [loaded, setLoaded] = useState(false);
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
        fetchPriority="low"
        onLoad={() => setLoaded(true)}
        onError={() => {
          if (!loaded) onFail();
        }}
        className="absolute inset-0 w-full h-full object-contain pointer-events-none select-none transition-opacity duration-200"
        style={{ opacity: loaded ? 1 : 0 }}
      />
    </div>
  );
}

export default PackSticker;
