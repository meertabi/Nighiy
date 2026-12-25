import React from 'react';
import { Crown } from 'lucide-react';

interface CreatorNameProps {
  children: React.ReactNode;
  /**
   * Run the travelling shine. It animates `background-position` on the clipped name box, so keep it
   * on one-off surfaces and off for per-message sender labels.
   */
  animate?: boolean;
  /** Tighter tracking and no drop-shadow filter, for chat rows and message bubbles. */
  compact?: boolean;
  className?: string;
}

export function CreatorName({
  children,
  animate = true,
  compact = false,
  className = '',
}: CreatorNameProps) {
  const classes = [
    'p2p-creator-name',
    animate ? '' : 'p2p-creator-name--no-shine',
    compact ? 'p2p-creator-name--compact' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  if (typeof children !== 'string') {
    return <span className={classes}>{children}</span>;
  }

  return (
    <span className={classes} aria-label={children}>
      {Array.from(children).map((char, index) => (
        <span
          key={index}
          aria-hidden="true"
          className={
            char === ' ' ? 'p2p-creator-letter p2p-creator-letter--space' : 'p2p-creator-letter'
          }
          style={{ '--p2p-i': index } as React.CSSProperties}
        >
          {char === ' ' ? '\u00a0' : char}
        </span>
      ))}
    </span>
  );
}

export function CreatorBadge({
  className = '',
  label = 'creator',
}: {
  className?: string;
  label?: string;
}) {
  return (
    <span className={`p2p-creator-chip shrink-0 align-middle ${className}`} title="App creator">
      <Crown className="w-[9px] h-[9px]" strokeWidth={2.8} aria-hidden="true" />
      {label}
      <span className="sr-only"> — this account created the app</span>
    </span>
  );
}
