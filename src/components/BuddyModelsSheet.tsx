import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, Gift, Loader2, Lock, Sparkles, X } from 'lucide-react';
import { scrimFade, sheetFromBottom } from '../lib/motionPresets.ts';
import {
  fetchBuddyModels,
  formatModelSize,
  getSelectedBuddyModelId,
  redeemBuddyModelCode,
  selectBuddyModel,
  type BuddyModelItem,
} from '../lib/buddyModels.ts';

interface BuddyModelsSheetProps {
  open: boolean;
  onClose: () => void;
  /** Focus the redeem field when opened from the "Redeem Code" row. */
  focusRedeem?: boolean;
}

/**
 * Settings → Buddy Model / Redeem Code.
 * Nezuko is free for everyone. Extra buddies unlock with public codes shared by the admin.
 */
export function BuddyModelsSheet({ open, onClose, focusRedeem = false }: BuddyModelsSheetProps) {
  const [models, setModels] = useState<BuddyModelItem[]>([]);
  const [selectedId, setSelectedId] = useState(() => getSelectedBuddyModelId());
  const [loading, setLoading] = useState(false);
  const [code, setCode] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const loadSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    try {
      const state = await fetchBuddyModels();
      if (seq !== loadSeqRef.current) return;
      setModels(state.models);
      setSelectedId(state.selectedId);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Could not load buddy models.' });
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      setNotice(null);
      setCode('');
      return;
    }
    setSelectedId(getSelectedBuddyModelId());
    void load();
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [open, load, onClose]);

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = code.trim();
    if (!trimmed || redeeming) return;
    const seq = ++loadSeqRef.current;
    setRedeeming(true);
    setNotice(null);
    try {
      const res = await redeemBuddyModelCode(trimmed);
      if (seq === loadSeqRef.current) {
        setModels(res.models);
        setSelectedId(res.selectedId);
      }
      setNotice({ kind: 'ok', text: res.message || 'Code redeemed.' });
      setCode('');
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Unable to redeem this code.' });
    } finally {
      setRedeeming(false);
    }
  };

  const handleSelect = async (m: BuddyModelItem) => {
    if (!m.unlocked || m.id === selectedId || busyId) return;
    const seq = ++loadSeqRef.current;
    setBusyId(m.id);
    setNotice(null);
    try {
      const res = await selectBuddyModel(m.id);
      if (seq === loadSeqRef.current) {
        setModels(res.models);
        setSelectedId(res.selectedId);
      }
      window.dispatchEvent(new CustomEvent('p2p:buddy-model-retry', { detail: { modelId: m.id } }));
      setNotice({ kind: 'ok', text: `${m.name} is now your buddy.` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Unable to select this buddy.' });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          {...scrimFade(0.55)}
          transition={{ duration: 0.14 }}
          className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center sm:p-4"
          onClick={(e) => {
            // Do not let the click reach the Settings sheet behind (it would close too).
            e.stopPropagation();
            onClose();
          }}
          role="dialog"
          aria-modal="true"
          aria-label="Buddy models"
        >
          <motion.div
            {...sheetFromBottom}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md max-h-[88dvh] rounded-t-[28px] sm:rounded-[28px] ios-glass-sheet flex flex-col overflow-hidden text-slate-900 dark:text-white"
          >
            <div className="pt-2.5 pb-0.5 flex justify-center sm:hidden">
              <div className="w-9 h-1 rounded-full bg-slate-300 dark:bg-zinc-600" />
            </div>
            <div className="px-4 py-3 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close buddy models"
            className="w-9 h-9 rounded-full ios-glass-btn flex items-center justify-center text-slate-700 dark:text-zinc-200 active:scale-95 transition-transform"
          >
            <X className="w-4 h-4" />
          </button>
          <h2 className="text-[17px] font-display font-semibold tracking-tight">Buddy Models</h2>
          <div className="w-9" />
        </div>

        <div className="flex-1 overflow-y-auto px-4 pb-6 space-y-4">
          {/* Redeem */}
          <form
            onSubmit={handleRedeem}
            className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] p-4 space-y-3"
          >
            <div className="flex items-center gap-2 text-[15px] font-semibold">
              <Gift className="w-4 h-4 text-[#21C063]" />
              Redeem Code
            </div>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Enter a code shared by the p2p team to unlock a new buddy.
            </p>
            <div className="flex gap-2">
              <input
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                autoFocus={focusRedeem}
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                maxLength={40}
                placeholder="P2P-XXXXX-XXXXX"
                aria-label="Redeem code"
                className="flex-1 min-w-0 h-11 px-3 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] border border-black/[0.06] dark:border-white/[0.08] text-[15px] tracking-wider font-mono outline-none focus:ring-2 focus:ring-[#21C063]/60"
              />
              <button
                type="submit"
                disabled={!code.trim() || redeeming}
                className="h-11 px-4 rounded-xl bg-[#21C063] text-white text-sm font-semibold disabled:opacity-50 inline-flex items-center gap-1.5 active:scale-95 transition-transform"
              >
                {redeeming ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                Redeem
              </button>
            </div>
            {notice && (
              <p
                role="status"
                className={`text-xs font-medium ${
                  notice.kind === 'ok' ? 'text-[#1DA855] dark:text-[#25D366]' : 'text-[#FF3B30] dark:text-[#FF453A]'
                }`}
              >
                {notice.text}
              </p>
            )}
          </form>

          {/* Models */}
          <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
            {loading && models.length === 0 && (
              <div className="px-4 py-6 flex items-center justify-center text-sm text-slate-500 dark:text-zinc-400 gap-2">
                <Loader2 className="w-4 h-4 animate-spin" /> Loading buddies…
              </div>
            )}
            {models.filter((m) => m.unlocked).map((m) => {
              const isSelected = m.id === selectedId;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => void handleSelect(m)}
                  disabled={!m.unlocked || isSelected || Boolean(busyId)}
                  className={`w-full px-4 py-3 flex items-center gap-3 text-left min-h-[60px] ${
                    m.unlocked ? 'hover:bg-black/[0.02] dark:hover:bg-white/[0.04]' : 'opacity-60'
                  }`}
                >
                  <span
                    className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                      m.unlocked ? 'bg-[#21C063]/15 text-[#1DA855]' : 'bg-slate-200 dark:bg-zinc-700 text-slate-500'
                    }`}
                  >
                    {m.unlocked ? <Sparkles className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[15px] font-medium truncate">
                      {m.name}
                      {(m.isDefault || m.isFree) && (
                        <span className="ml-2 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-[#21C063]/15 text-[#1DA855] dark:text-[#25D366] align-middle">
                          FREE
                        </span>
                      )}
                    </span>
                    <span className="block text-xs text-slate-500 dark:text-zinc-400 truncate">
                      {m.unlocked
                        ? [m.description, formatModelSize(m.sizeBytes)].filter(Boolean).join(' · ')
                        : 'Locked — redeem a code to unlock'}
                    </span>
                  </span>
                  <span className="shrink-0">
                    {busyId === m.id ? (
                      <Loader2 className="w-4 h-4 animate-spin text-slate-400" />
                    ) : isSelected ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#21C063] text-white text-xs font-semibold">
                        <Check className="w-3.5 h-3.5" /> Selected
                      </span>
                    ) : m.unlocked ? (
                      <span className="px-2.5 py-1 rounded-full border border-[#21C063] text-[#1DA855] dark:text-[#25D366] text-xs font-semibold">
                        Use
                      </span>
                    ) : (
                      <Lock className="w-4 h-4 text-slate-400" />
                    )}
                  </span>
                </button>
              );
            })}
          </div>

          <p className="text-[11px] text-center text-slate-500 dark:text-zinc-500 px-4">
            New buddies are added from time to time. Follow p2p chats for public codes.
          </p>
        </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
