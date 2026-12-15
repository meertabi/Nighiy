import React, { useEffect, useState } from 'react';
import { Lock, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';

// Turns typed digits into ASCII digits (Urdu/Arabic/Persian keyboards type ۱۲۳ / ١٢٣).
export function normalizePinDigits(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\D/g, '')
    .slice(0, 12);
}

// The PIN box is a text field shown as dots, so the browser does not fill it with the saved
// account password. Earlier the saved password was filled in, its letters were removed, and the
// leftover digits were checked as the PIN ("wrong PIN" even though the user typed nothing wrong).
const MASK_SUPPORTED =
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('-webkit-text-security', 'disc');
const pinInputProps = MASK_SUPPORTED
  ? ({ type: 'text', style: { WebkitTextSecurity: 'disc' } as React.CSSProperties } as const)
  : ({ type: 'password' } as const);

interface ChatLockModalProps {
  open: boolean;
  mode: 'setup' | 'verify';
  title?: string;
  subtitle?: string;
  onSuccess: (pin: string) => void;
  onCancel: () => void;
  /** Setup was opened, but the server says a PIN already exists: ask for that PIN instead. */
  onPinExists?: () => void;
}

export function ChatLockModal({
  open,
  mode,
  title,
  subtitle,
  onSuccess,
  onCancel,
  onPinExists,
}: ChatLockModalProps) {
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setPin('');
      setConfirmPin('');
      setError(null);
    }
  }, [open, mode]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const cleaned = normalizePinDigits(pin);
    if (!/^\d{4,12}$/.test(cleaned)) {
      setError('Enter a 4 to 12 digit numeric PIN.');
      return;
    }

    if (mode === 'setup' && cleaned !== normalizePinDigits(confirmPin)) {
      setError('PINs do not match.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      if (mode === 'setup') {
        await apiRequest<{ ok: boolean; hasPin: boolean }>('/chat-lock/pin', {
          method: 'PUT',
          body: JSON.stringify({ pin: cleaned }),
        });
      } else {
        await apiRequest<{ verified: boolean }>('/chat-lock/verify', {
          method: 'POST',
          body: JSON.stringify({ pin: cleaned }),
        });
      }
      onSuccess(cleaned);
    } catch (err) {
      const code = (err as { code?: string; payload?: { code?: string } } | null)?.code ||
        (err as { payload?: { code?: string } } | null)?.payload?.code;
      const msg = err instanceof Error ? err.message : 'Invalid PIN.';
      if (mode === 'setup' && (code === 'PIN_EXISTS' || (err as { status?: number } | null)?.status === 409 || /already exists/i.test(msg)) && onPinExists) {
        onPinExists();
        return;
      }
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
      onClick={onCancel}
      role="dialog"
      aria-modal="true"
      aria-label="Chat Lock PIN"
    >
      <div
        className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#1E2A30] border border-slate-200 dark:border-slate-700 shadow-2xl p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#00A884]/15 text-[#00A884] flex items-center justify-center shrink-0">
              <Lock className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-base font-display font-semibold text-slate-900 dark:text-white">
                {title || (mode === 'setup' ? 'Create Chat Lock PIN' : 'Unlock Chat')}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {subtitle ||
                  (mode === 'setup'
                    ? 'Set a 4–12 digit PIN to protect locked conversations.'
                    : 'Enter your Chat Lock PIN to continue.')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close"
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label
              htmlFor="chat-lock-pin"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              {mode === 'setup' ? 'New PIN (4–12 digits)' : 'Chat Lock PIN'}
            </label>
            <input
              id="chat-lock-pin"
              {...pinInputProps}
              name="chat-lock-pin-{mode}"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              data-lpignore="true"
              data-1p-ignore="true"
              data-form-type="other"
              inputMode="numeric"
              maxLength={24}
              autoFocus
              value={pin}
              onChange={(e) => setPin(normalizePinDigits(e.target.value))}
              placeholder="••••"
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-sm tracking-widest font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00A884]"
            />
          </div>

          {mode === 'setup' && (
            <div>
              <label
                htmlFor="chat-lock-confirm"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Confirm PIN
              </label>
              <input
                id="chat-lock-confirm"
                {...pinInputProps}
                name="chat-lock-confirm-{mode}"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-lpignore="true"
                data-1p-ignore="true"
                data-form-type="other"
                inputMode="numeric"
                maxLength={24}
                value={confirmPin}
                onChange={(e) => setConfirmPin(normalizePinDigits(e.target.value))}
                placeholder="••••"
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-sm tracking-widest font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              />
            </div>
          )}

          {error && <p className="text-xs font-medium text-red-600 dark:text-red-400">{error}</p>}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onCancel}
              className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 rounded-xl bg-[#00A884] hover:bg-[#008f70] disabled:opacity-50 text-white text-xs font-semibold"
            >
              {submitting ? 'Checking...' : mode === 'setup' ? 'Save PIN' : 'Unlock'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
