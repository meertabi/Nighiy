import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Loader2, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useBackHandler } from '../hooks/useBackHandler.ts';
import { NOTO_ATTRIBUTION, NOTO_STICKER_PACKS } from '../lib/stickerCatalog.ts';
import { StickerPreview, StickerRefView, useStickerPress } from './StickerBits.tsx';
import {
  addImportedPack,
  fetchPackMeta,
  hasImportedPack,
  OPEN_STICKER_PACK_EVENT,
  PACKS_CHANGED_EVENT,
  pushRecentSticker,
  removeImportedPack,
  stickerRefKey,
  type OpenStickerPackDetail,
  type PackMetaPublic,
  type PackStickerFormat,
  type StickerRef,
} from '../lib/stickers.ts';

/**
 * Round 42: Telegram's sticker-set sheet. Tapping a sticker inside a chat (yours or someone
 * else's) opens the pack it came from: all its stickers, "Add N stickers" (or "Remove"), and a tap
 * on any sticker opens the big preview (Send / Add to Favourites). Added packs become their own
 * folder in the sticker panel. Mounted once by the chat screen; bubbles only fire an event.
 */
function SheetCell({ sref, onOpen }: { sref: StickerRef; onOpen: (r: StickerRef) => void }) {
  const press = useStickerPress(
    () => onOpen(sref),
    () => onOpen(sref)
  );
  return (
    <button
      type="button"
      aria-label="Sticker"
      draggable={false}
      {...press}
      className="aspect-square rounded-xl hover:bg-black/[0.05] dark:hover:bg-white/[0.07] flex items-center justify-center transition-transform active:scale-90 select-none [-webkit-touch-callout:none] [-webkit-user-select:none] [-webkit-user-drag:none]"
    >
      <StickerRefView sref={sref} size={64} />
    </button>
  );
}

export function StickerPackSheetHost({
  userId,
  onSendNoto,
  onSendPack,
}: {
  userId: string;
  onSendNoto?: (cp: string) => void;
  onSendPack?: (packId: string, index: number, fmt: PackStickerFormat, emoji: string, uid?: string) => void;
}) {
  const [target, setTarget] = useState<OpenStickerPackDetail | null>(null);
  const [meta, setMeta] = useState<PackMetaPublic | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [owned, setOwned] = useState(false);
  const [busy, setBusy] = useState<'idle' | 'busy' | 'added' | 'failed'>('idle');
  const [preview, setPreview] = useState<StickerRef | null>(null);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<OpenStickerPackDetail>).detail;
      if (!d || typeof d.packId !== 'string') return;
      setPreview(null);
      setBusy('idle');
      setTarget(d);
    };
    window.addEventListener(OPEN_STICKER_PACK_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_STICKER_PACK_EVENT, onOpen);
  }, []);

  const close = useCallback(() => {
    setTarget(null);
    setPreview(null);
  }, []);
  useBackHandler('sticker-pack-sheet', Boolean(target), close);

  useEffect(() => {
    if (!target || target.kind !== 'pack') return;
    let cancelled = false;
    setMeta(null);
    setState('loading');
    void fetchPackMeta(target.packId).then((m) => {
      if (cancelled) return;
      setMeta(m);
      setState(m ? 'ready' : 'error');
    });
    return () => {
      cancelled = true;
    };
  }, [target]);

  useEffect(() => {
    if (!target || target.kind !== 'pack') return;
    const sync = () => setOwned(hasImportedPack(target.packId, userId));
    sync();
    window.addEventListener(PACKS_CHANGED_EVENT, sync);
    return () => window.removeEventListener(PACKS_CHANGED_EVENT, sync);
  }, [target, userId]);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !preview) {
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [target, preview, close]);

  const noto = target?.kind === 'noto' ? NOTO_STICKER_PACKS.find((p) => p.id === target.packId) : undefined;
  const refs: StickerRef[] = noto
    ? noto.items.map((cp) => ({ k: 'noto', cp }))
    : meta
      ? meta.stickers.map((st) => ({
          k: 'pack',
          packId: meta.id,
          i: st.i,
          fmt: st.fmt,
          emoji: st.emoji,
          ...(st.u ? { u: st.u } : {}),
        }))
      : [];
  const title = noto ? noto.title : meta?.title || (state === 'error' ? 'Sticker pack' : 'Loading…');
  const count = refs.length;

  const send = (r: StickerRef) => {
    pushRecentSticker(r, userId);
    if (r.k === 'noto') onSendNoto?.(r.cp);
    else onSendPack?.(r.packId, r.i, r.fmt, r.emoji, r.u);
    close();
  };
  const canSend = (r: StickerRef) => (r.k === 'noto' ? Boolean(onSendNoto) : Boolean(onSendPack));

  const body = (
    <AnimatePresence>
      {target && (
        <motion.div
          key="sheet"
          className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center"
          data-sticker-pack-sheet="true"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
        >
          <div className="absolute inset-0 bg-black/40" onClick={close} />
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={title}
            className="relative w-full sm:w-[26rem] max-h-[82dvh] flex flex-col rounded-t-[22px] sm:rounded-[22px] bg-white dark:bg-[#1c262c] shadow-[0_-10px_40px_rgba(0,0,0,0.25)] overflow-hidden pb-[env(safe-area-inset-bottom)]"
            initial={{ y: 40, opacity: 0.6 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 40, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 420, damping: 36 }}
          >
            <div className="sm:hidden mx-auto mt-2 h-1 w-9 rounded-full bg-black/15 dark:bg-white/20 shrink-0" />
            <div className="shrink-0 flex items-center gap-2 px-4 pt-3 pb-2">
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-[16px] font-semibold text-slate-900 dark:text-white">{title}</h3>
                <p className="text-[12px] text-slate-500 dark:text-slate-400">
                  {state === 'loading' && !noto ? 'Loading stickers…' : `${count} sticker${count === 1 ? '' : 's'}`}
                  {meta && !noto ? ` · ${meta.source === 'telegram' ? 'Telegram' : 'getstickerpack'}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={close}
                aria-label="Close"
                className="w-9 h-9 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 min-h-[9rem] overflow-y-auto overscroll-contain p2p-scroll px-3 pb-2">
              {state === 'error' && !noto ? (
                <p className="py-10 text-center text-[13px] text-slate-400">This pack is not available right now. Try again later.</p>
              ) : refs.length === 0 ? (
                <div className="py-12 flex justify-center">
                  <Loader2 className="w-6 h-6 text-slate-400 animate-spin" />
                </div>
              ) : (
                <div className="grid grid-cols-5 gap-1">
                  {refs.map((r) => (
                    <SheetCell key={stickerRefKey(r)} sref={r} onOpen={setPreview} />
                  ))}
                </div>
              )}
              {noto && <p className="pt-3 text-[10px] text-slate-400 text-center">{NOTO_ATTRIBUTION}</p>}
            </div>

            <div className="shrink-0 px-4 pt-2 pb-3 border-t border-black/[0.05] dark:border-white/[0.06]">
              {noto ? (
                <p className="h-11 flex items-center justify-center text-[13px] text-slate-500 dark:text-slate-400">
                  Built-in pack · always in your sticker panel
                </p>
              ) : owned && busy !== 'added' ? (
                <button
                  type="button"
                  onClick={() => {
                    removeImportedPack(target.packId, userId);
                    close();
                  }}
                  className="w-full h-11 rounded-xl text-[15px] font-semibold text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30"
                >
                  Remove {count} sticker{count === 1 ? '' : 's'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={state !== 'ready' || busy === 'busy' || busy === 'added'}
                  onClick={() => {
                    setBusy('busy');
                    void addImportedPack(target.packId, userId).then((m) => {
                      if (!m) {
                        setBusy('failed');
                        return;
                      }
                      setBusy('added');
                      window.setTimeout(close, 650);
                    });
                  }}
                  className="w-full h-11 rounded-xl bg-[#00A884] hover:bg-[#019a79] disabled:opacity-60 text-white text-[15px] font-semibold inline-flex items-center justify-center gap-2"
                >
                  {busy === 'busy' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : busy === 'added' ? (
                    <Check className="w-4 h-4" />
                  ) : null}
                  {busy === 'added'
                    ? 'Added to your stickers'
                    : busy === 'failed'
                      ? 'Could not add - try again'
                      : `Add ${count || ''} sticker${count === 1 ? '' : 's'}`.replace('  ', ' ')}
                </button>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  return (
    <>
      {createPortal(body, document.body)}
      {preview && <StickerPreview sref={preview} onClose={() => setPreview(null)} onSend={canSend(preview) ? send : undefined} />}
    </>
  );
}

export default StickerPackSheetHost;
