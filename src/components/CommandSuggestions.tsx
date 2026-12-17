/**
 * Round 43: Telegram-style command list for the Miko chat (see src/lib/mikoCommands.ts).
 * Same look and keyboard behaviour as the @mention list in groups (MentionSuggestions.tsx):
 * tap / Enter / Tab picks, arrow keys move, Escape closes.
 */
import React, { useEffect, useRef } from 'react';
import type { MikoCommand } from '../lib/mikoCommands.ts';

export function CommandSuggestions({
  items,
  activeIndex,
  onPick,
  onHover,
}: {
  items: MikoCommand[];
  activeIndex: number;
  onPick: (c: MikoCommand) => void;
  onHover: (i: number) => void;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${activeIndex}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);
  if (items.length === 0) return null;
  return (
    <div
      ref={listRef}
      role="listbox"
      aria-label="Miko commands"
      data-command-list="true"
      className="absolute bottom-full mb-2 left-3 right-3 sm:right-auto sm:w-96 z-30 max-h-64 overflow-y-auto overscroll-contain p2p-scroll rounded-2xl bg-white dark:bg-[#1F2C34] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_8px_28px_rgba(0,0,0,0.18)] py-1"
    >
      {items.map((c, i) => (
        <button
          key={c.command}
          type="button"
          role="option"
          aria-selected={i === activeIndex}
          data-idx={i}
          data-command={c.command}
          // Keep the textarea focused (no keyboard flicker on phones).
          onPointerDown={(e) => e.preventDefault()}
          onMouseEnter={() => onHover(i)}
          onClick={() => onPick(c)}
          className={`w-full flex items-center gap-3 px-3 py-2 text-left ${
            i === activeIndex ? 'bg-black/[0.05] dark:bg-white/[0.08]' : ''
          }`}
        >
          <span
            aria-hidden="true"
            className="w-8 h-8 shrink-0 rounded-full bg-[#1DA855]/12 dark:bg-[#25D366]/15 text-[#14833f] dark:text-[#25D366] flex items-center justify-center text-[15px] font-bold"
          >
            /
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold truncate text-slate-900 dark:text-white">
              {c.command}
              {c.arg && <span className="ml-1 font-normal text-slate-400 dark:text-zinc-500">{c.arg}</span>}
            </span>
            <span className="block text-xs text-slate-500 dark:text-zinc-400 truncate">{c.description}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

export default CommandSuggestions;
