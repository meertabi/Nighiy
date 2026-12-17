/**
 * Round 41: Telegram-style @mention picker for group composers.
 * Typing "@" (at the start or after a space) opens a list of group members filtered by what follows;
 * tap / Enter / Tab inserts "@username ". Arrow keys move, Escape closes.
 */
import React, { useEffect, useRef } from 'react';
import { Avatar } from './Avatar.tsx';
import type { GroupMember } from '../types/index.ts';

export interface MentionQuery {
  /** index of the "@" in the text */
  start: number;
  /** caret position (end of the query) */
  end: number;
  query: string;
}

/** The "@query" right before the caret, if any. */
export function findMentionQuery(text: string, caret: number | null | undefined): MentionQuery | null {
  const pos = typeof caret === 'number' ? caret : text.length;
  const before = text.slice(0, pos);
  const m = /(^|[\s([{"'])@([A-Za-z0-9_.]{0,32})$/.exec(before);
  if (!m) return null;
  const start = pos - m[2].length - 1;
  return { start, end: pos, query: m[2] };
}

export function filterMentionCandidates(members: GroupMember[], selfId: string, query: string, limit = 6): GroupMember[] {
  const q = query.toLowerCase();
  const scored: { m: GroupMember; score: number }[] = [];
  for (const m of members) {
    if (m.id === selfId || !m.username) continue;
    const u = m.username.toLowerCase();
    const d = (m.displayName || '').toLowerCase();
    let score = -1;
    if (!q) score = 1;
    else if (u.startsWith(q)) score = 4;
    else if (d.startsWith(q)) score = 3;
    else if (d.split(/\s+/).some((w) => w.startsWith(q))) score = 2;
    else if (u.includes(q)) score = 1;
    if (score >= 0) scored.push({ m, score });
  }
  scored.sort((a, b) => b.score - a.score || a.m.displayName.localeCompare(b.m.displayName));
  return scored.slice(0, limit).map((x) => x.m);
}

/** Text after picking `member` for `q` (always ends the mention with one space). */
export function applyMention(text: string, q: MentionQuery, username: string): { text: string; caret: number } {
  const after = text.slice(q.end).replace(/^[A-Za-z0-9_.]*/, '');
  const insert = `@${username} `;
  const rest = after.startsWith(' ') ? after.slice(1) : after;
  return { text: text.slice(0, q.start) + insert + rest, caret: q.start + insert.length };
}

export function MentionSuggestions({
  items,
  activeIndex,
  onPick,
  onHover,
}: {
  items: GroupMember[];
  activeIndex: number;
  onPick: (m: GroupMember) => void;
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
      aria-label="Mention a member"
      data-mention-list="true"
      className="absolute bottom-full mb-2 left-3 right-3 sm:right-auto sm:w-80 z-30 max-h-64 overflow-y-auto overscroll-contain p2p-scroll rounded-2xl bg-white dark:bg-[#1F2C34] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_8px_28px_rgba(0,0,0,0.18)] py-1"
    >
      {items.map((m, i) => (
        <button
          key={m.id}
          type="button"
          role="option"
          aria-selected={i === activeIndex}
          data-idx={i}
          // Keep the textarea focused (no keyboard flicker on phones).
          onPointerDown={(e) => e.preventDefault()}
          onMouseEnter={() => onHover(i)}
          onClick={() => onPick(m)}
          className={`w-full flex items-center gap-2.5 px-3 py-1.5 text-left ${
            i === activeIndex ? 'bg-black/[0.05] dark:bg-white/[0.08]' : ''
          }`}
        >
          <Avatar src={m.avatarUrl} name={m.displayName} size="sm" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold truncate text-slate-900 dark:text-white">{m.displayName}</span>
            <span className="block text-xs text-slate-500 dark:text-zinc-400 truncate">@{m.username}</span>
          </span>
        </button>
      ))}
    </div>
  );
}
