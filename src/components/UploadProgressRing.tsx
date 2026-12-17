/**
 * Round 41: Telegram-style upload indicator drawn in the middle of a photo / video (or on a file card)
 * while it is being sent in the background. Tap = cancel; after a failure tap = try again.
 * Re-renders on its own (src/lib/outgoingMedia.ts), so progress never re-renders the chat list.
 */
import React from 'react';
import { RotateCcw, X } from 'lucide-react';
import { cancelOutgoing, retryOutgoing, useOutgoingView } from '../lib/outgoingMedia.ts';

export function UploadProgressRing({
  clientId,
  size = 48,
  variant = 'media',
}: {
  clientId: string | null | undefined;
  size?: number;
  /** media = white on a dark disc (over photos); card = brand colour (file bubbles). */
  variant?: 'media' | 'card';
}) {
  const view = useOutgoingView(clientId);
  if (!view || !clientId) return null;
  const failed = view.state === 'failed';
  const indeterminate = !failed && (view.percent === null || view.state === 'preparing');
  const pct = failed ? 0 : Math.max(4, Math.min(100, view.percent ?? 0));
  const stroke = 3;
  const r = size / 2 - stroke - 2;
  const c = 2 * Math.PI * r;
  const onMedia = variant === 'media';
  return (
    // A span with role=button: it can sit inside album tiles (which are buttons themselves).
    <span
      role="button"
      tabIndex={0}
      data-upload-ring={failed ? 'failed' : view.state}
      aria-label={failed ? 'Upload failed. Try again' : 'Cancel sending'}
      title={failed ? (view.error ? `${view.error} Tap to try again.` : 'Tap to try again') : 'Cancel'}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (failed) retryOutgoing(clientId);
        else cancelOutgoing(clientId);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        if (failed) retryOutgoing(clientId);
        else cancelOutgoing(clientId);
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      className={`relative shrink-0 rounded-full cursor-pointer select-none flex items-center justify-center pointer-events-auto active:scale-95 transition-transform ${
        onMedia ? 'bg-black/45 text-white' : failed ? 'bg-red-500/15 text-red-600 dark:text-red-300' : 'bg-[#00A884]/15 text-[#008069] dark:text-emerald-300'
      }`}
      style={{ width: size, height: size }}
    >
      {!failed && (
        <svg
          className={`absolute inset-0 ${indeterminate ? 'animate-spin' : '-rotate-90'}`}
          viewBox={`0 0 ${size} ${size}`}
          aria-hidden="true"
        >
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="currentColor"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={indeterminate ? c * 0.72 : c - (c * pct) / 100}
            style={indeterminate ? undefined : { transition: 'stroke-dashoffset 220ms linear' }}
          />
        </svg>
      )}
      {failed ? (
        <RotateCcw className={size >= 44 ? 'w-5 h-5' : 'w-4 h-4'} />
      ) : (
        <X className={size >= 44 ? 'w-5 h-5' : 'w-4 h-4'} strokeWidth={2.5} />
      )}
    </span>
  );
}
