import React, { useMemo } from 'react';
import { Highlighter } from 'lucide-react';
import type { LocalBook } from '../../lib/books/bookStore.ts';
import { getDailyResurfacedHighlights } from '../../lib/books/highlightsResurface.ts';

export function HighlightsResurfaceCard({
  books,
  onOpenHighlight,
}: {
  books: LocalBook[];
  onOpenHighlight: (book: LocalBook, cfi: string) => void;
}) {
  const items = useMemo(() => getDailyResurfacedHighlights(books), [books]);
  if (items.length === 0) return null;

  return (
    <div className="rounded-2xl bg-white/80 dark:bg-[#1C1C1E]/85 border border-black/[0.06] dark:border-white/[0.08] p-4 space-y-3">
      <div className="flex items-center gap-2">
        <Highlighter className="w-4 h-4 text-amber-500" />
        <h3 className="text-[13.5px] font-semibold text-slate-900 dark:text-white">
          From your highlights
        </h3>
      </div>
      <div className="space-y-2">
        {items.map(({ book, highlight }) => (
          <button
            key={`${book.hash}:${highlight.id}`}
            type="button"
            onClick={() => onOpenHighlight(book, highlight.cfi)}
            className="w-full text-left rounded-xl bg-amber-500/8 hover:bg-amber-500/14 border border-amber-500/15 px-3 py-2.5 transition-colors"
          >
            <p className="text-[13px] text-slate-800 dark:text-slate-100 line-clamp-2 leading-snug" dir="auto">
              “{highlight.text}”
            </p>
            <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-1 truncate">
              {book.title}
            </p>
          </button>
        ))}
      </div>
    </div>
  );
}
