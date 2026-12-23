import React, { useEffect, useMemo, useState } from 'react';
import { BookOpenCheck } from 'lucide-react';
import {
  fetchSavedVocabulary,
  pickDailyReviewWords,
  type SavedVocabWord,
} from '../../lib/books/dictionary.ts';

export function DailyVocabReviewCard() {
  const [words, setWords] = useState<SavedVocabWord[]>([]);
  const [revealed, setRevealed] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    let cancelled = false;
    void fetchSavedVocabulary()
      .then((list) => {
        if (!cancelled) setWords(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const daily = useMemo(() => pickDailyReviewWords(words, 5), [words]);
  if (daily.length === 0) return null;

  return (
    <div className="rounded-2xl bg-white/80 dark:bg-[#1C1C1E]/85 border border-black/[0.06] dark:border-white/[0.08] p-4 space-y-2.5">
      <div className="flex items-center gap-2">
        <BookOpenCheck className="w-4 h-4 text-[#00A884]" />
        <h3 className="text-[13.5px] font-semibold text-slate-900 dark:text-white">
          Today’s words ({daily.length})
        </h3>
      </div>
      <div className="space-y-1.5">
        {daily.map((w) => {
          const open = revealed.has(w.id);
          return (
            <button
              key={w.id}
              type="button"
              onClick={() =>
                setRevealed((prev) => {
                  const next = new Set(prev);
                  if (next.has(w.id)) next.delete(w.id);
                  else next.add(w.id);
                  return next;
                })
              }
              className="w-full text-left rounded-xl bg-black/[0.03] dark:bg-white/[0.05] px-3 py-2 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-slate-900 dark:text-white" dir="auto">
                  {w.word}
                </span>
                <span className="text-[11px] text-slate-400 truncate max-w-[120px]">
                  {open ? 'Tap to hide' : 'Tap to reveal'}
                </span>
              </div>
              {open && (
                <div className="mt-1 space-y-0.5 text-[12px] text-slate-600 dark:text-zinc-300">
                  <p dir="auto">{w.definition}</p>
                  {w.translation && (
                    <p className="text-[#00A884]" dir="auto">
                      {w.translation}
                    </p>
                  )}
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
