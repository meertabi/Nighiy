import React from 'react';
import { Crown } from 'lucide-react';

interface CreatorNameProps {
  children: React.ReactNode;
  /**
   * Animate the gold shine. Animating a `background-clip: text` gradient repaints that text box
   * every frame, so keep it on for the profile page, the chat header and the chat list, and off for
   * per-message sender labels.
   */
  animate?: boolean;
  className?: string;
}

export function CreatorName({ children, animate = true, className = '' }: CreatorNameProps) {
  return (
    <span
      className={`p2p-creator-name${animate ? ' p2p-creator-name--animate' : ''} ${className}`}
    >
      {children}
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
