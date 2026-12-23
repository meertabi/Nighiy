import React, { useState } from 'react';
import { Check, Loader2, Sparkles, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';

type CoachMode = 'shorter' | 'warmer' | 'firmer' | 'translate';

export function ReplyCoachBar({
  draft,
  onApply,
  onClose,
}: {
  draft: string;
  onApply: (text: string) => void;
  onClose: () => void;
}) {
  const [loading, setLoading] = useState<CoachMode | null>(null);
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (mode: CoachMode) => {
    if (!draft.trim()) return;
    setLoading(mode);
    setError(null);
    setSuggestion(null);
    try {
      const res = await apiRequest<{ suggestion: string }>('/ai/coach', {
        method: 'POST',
        body: JSON.stringify({ draft, mode }),
      });
      setSuggestion(res.suggestion || null);
    } catch {
      setError('Could not generate a suggestion.');
    } finally {
      setLoading(null);
    }
  };

  const modes: Array<{ id: CoachMode; label: string }> = [
    { id: 'shorter', label: 'Shorter' },
    { id: 'warmer', label: 'Warmer' },
    { id: 'firmer', label: 'Firmer' },
    { id: 'translate', label: 'Translate' },
  ];

  return (
    <div className="mb-2 rounded-2xl bg-white/95 dark:bg-[#1f2c33]/95 border border-black/[0.08] dark:border-white/[0.1] shadow-sm px-3 py-2 space-y-2">
      <div className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none]">
        <Sparkles className="w-3.5 h-3.5 text-[#00A884] shrink-0" />
        {modes.map((m) => (
          <button
            key={m.id}
            type="button"
            disabled={loading !== null}
            onClick={() => void run(m.id)}
            className="px-2.5 py-1 rounded-lg bg-black/[0.04] dark:bg-white/[0.08] hover:bg-[#00A884]/15 text-[11.5px] font-medium text-slate-700 dark:text-slate-100 whitespace-nowrap disabled:opacity-50 inline-flex items-center gap-1"
          >
            {loading === m.id && <Loader2 className="w-3 h-3 animate-spin" />}
            {m.label}
          </button>
        ))}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close coach"
          className="ml-auto p-1 rounded-full text-slate-400 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {error && <p className="text-[11px] text-red-500">{error}</p>}

      {suggestion && (
        <div className="rounded-xl bg-[#00A884]/10 border border-[#00A884]/25 p-2.5 space-y-2">
          <p className="text-[13px] text-slate-900 dark:text-slate-100 leading-relaxed" dir="auto">
            {suggestion}
          </p>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setSuggestion(null)}
              className="px-2.5 py-1 rounded-lg text-[11.5px] font-medium text-slate-600 dark:text-slate-300"
            >
              Discard
            </button>
            <button
              type="button"
              onClick={() => {
                onApply(suggestion);
                setSuggestion(null);
                onClose();
              }}
              className="px-2.5 py-1 rounded-lg bg-[#00A884] text-white text-[11.5px] font-semibold inline-flex items-center gap-1"
            >
              <Check className="w-3 h-3" />
              Use draft
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
