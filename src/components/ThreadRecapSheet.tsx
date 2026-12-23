import React, { useEffect, useState } from 'react';
import { Loader2, Sparkles, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useBackHandler } from '../hooks/useBackHandler.ts';

interface RecapBullet {
  text: string;
  messageId: string;
}

interface RecapResult {
  language: string;
  decisions: RecapBullet[];
  openQuestions: RecapBullet[];
  whoSaidWhat: RecapBullet[];
}

export function ThreadRecapSheet({
  open,
  messages,
  onJumpToMessage,
  onClose,
}: {
  open: boolean;
  messages: Array<{ id: string; senderName: string; text: string; isMention?: boolean }>;
  onJumpToMessage: (messageId: string) => void;
  onClose: () => void;
}) {
  useBackHandler('thread-recap-sheet', open, onClose);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<RecapResult | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setData(null);

    apiRequest<RecapResult>('/ai/recap', {
      method: 'POST',
      body: JSON.stringify({
        isSecretChat: false,
        messages: messages.slice(-200),
      }),
    })
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not recap this chat.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, messages]);

  if (!open) return null;

  const isRtl = data?.language?.toLowerCase().startsWith('ur') || data?.language?.toLowerCase().startsWith('ar');

  const Section = ({ title, items }: { title: string; items: RecapBullet[] }) =>
    items.length === 0 ? null : (
      <div className="space-y-1.5">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-zinc-400">
          {title}
        </p>
        <ul className="space-y-1.5">
          {items.map((item, i) => (
            <li key={`${item.messageId}-${i}`}>
              <button
                type="button"
                dir={isRtl ? 'rtl' : 'auto'}
                onClick={() => {
                  onClose();
                  onJumpToMessage(item.messageId);
                }}
                className="w-full text-start text-[13.5px] leading-relaxed rounded-xl px-3 py-2 bg-black/[0.03] dark:bg-white/[0.05] hover:bg-[#00A884]/10 text-slate-800 dark:text-slate-100 transition-colors"
              >
                {item.text}
              </button>
            </li>
          ))}
        </ul>
      </div>
    );

  return (
    <div
      className="fixed inset-0 z-[125] bg-black/45 flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md max-h-[82dvh] rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.08] overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#00A884]" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">Thread Recap</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-full hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
          >
            <X className="w-4 h-4 text-slate-500" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          <p className="text-[11.5px] text-slate-500 dark:text-zinc-400">
            Private summary by Miko. Nothing is posted or saved. Tap any bullet to jump to the message.
          </p>

          {loading ? (
            <div className="py-10 flex flex-col items-center gap-2 text-slate-500 dark:text-zinc-400">
              <Loader2 className="w-5 h-5 animate-spin text-[#00A884]" />
              <span className="text-xs">Summarizing recent messages…</span>
            </div>
          ) : error ? (
            <p className="text-xs text-red-600 dark:text-red-400 py-4">{error}</p>
          ) : data ? (
            <>
              <Section title="Decisions" items={data.decisions} />
              <Section title="Open questions" items={data.openQuestions} />
              <Section title="Who said what" items={data.whoSaidWhat} />
              {data.decisions.length === 0 &&
                data.openQuestions.length === 0 &&
                data.whoSaidWhat.length === 0 && (
                  <p className="text-xs text-slate-500 text-center py-6">
                    Nothing notable to summarize yet.
                  </p>
                )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
