import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  Bookmark,
  Check,
  FileText,
  Film,
  Forward,
  Image as ImageIcon,
  Loader2,
  Search,
  Send,
  X,
} from 'lucide-react';
import type { ConversationSummary, EncryptedMessage } from '../types/index.ts';
import { sheetFromBottom } from '../lib/motionPresets.ts';
import { classifyMediaCategory } from '../lib/validation.ts';
import { MAX_FORWARD_TARGETS, isFrequentlyForwarded } from '../lib/forwarding.ts';
import { useBackHandler } from '../hooks/useBackHandler.ts';
import { Avatar } from './Avatar.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';
import { RichEmojiText } from './RichEmojiText.tsx';

export interface ForwardProgressState {
  /** 1-based index of the chat currently being sent to. */
  current: number;
  total: number;
  label: string;
  percent: number | null;
}

interface ForwardMessageModalProps {
  open: boolean;
  message: EncryptedMessage | null;
  /** Hop count the forwarded copy will carry (decides the WhatsApp "many times" 1-chat limit). */
  nextHops: number;
  conversations: ConversationSummary[];
  progress: ForwardProgressState | null;
  onClose: () => void;
  onSubmit: (targetConversationIds: string[], note: string) => void;
}

function conversationName(conv: ConversationSummary): string {
  return conv.isSelfChat ? 'Saved Messages' : conv.peer.displayName || conv.peer.username || 'Chat';
}

/**
 * WhatsApp / Telegram style "Forward to..." picker.
 * - Portaled to <body> with z-[60] so it always sits above the chat UI and the P2P Buddy overlay (z-42).
 * - Multi-select up to 5 chats (1 chat for "Forwarded many times"), search, optional note.
 * - Locked and blocked chats are never listed.
 */
export function ForwardMessageModal({
  open,
  message,
  nextHops,
  conversations,
  progress,
  onClose,
  onSubmit,
}: ForwardMessageModalProps) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [limitHint, setLimitHint] = useState(false);
  const limitHintTimerRef = useRef<number | null>(null);
  const sending = Boolean(progress);

  const maxTargets = isFrequentlyForwarded(nextHops) ? 1 : MAX_FORWARD_TARGETS;

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelected([]);
    setNote('');
    setLimitHint(false);
  }, [open, message?.id]);

  useEffect(
    () => () => {
      if (limitHintTimerRef.current !== null) window.clearTimeout(limitHintTimerRef.current);
    },
    []
  );

  const requestClose = () => {
    if (!sending) onClose();
  };

  useBackHandler('forward-message-sheet', open, requestClose);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        requestClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sending]);

  const candidates = useMemo(() => {
    const list = conversations.filter((c) => !c.isBlocked && !c.isLocked);
    list.sort((a, b) => {
      if (Boolean(a.isSelfChat) !== Boolean(b.isSelfChat)) return a.isSelfChat ? -1 : 1;
      return (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
    });
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((c) => {
      const name = conversationName(c).toLowerCase();
      return name.includes(q) || (c.peer.username || '').toLowerCase().includes(q);
    });
  }, [conversations, query]);

  const convById = useMemo(() => new Map(conversations.map((c) => [c.id, c])), [conversations]);

  const toggle = (id: string) => {
    if (sending) return;
    setSelected((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= maxTargets) {
        if (maxTargets === 1) return [id];
        setLimitHint(true);
        if (limitHintTimerRef.current !== null) window.clearTimeout(limitHintTimerRef.current);
        limitHintTimerRef.current = window.setTimeout(() => setLimitHint(false), 2600);
        return prev;
      }
      return [...prev, id];
    });
  };

  const preview = useMemo(() => {
    if (!message) return null;
    const att = message.attachment;
    if (att) {
      const meta = att.decryptedMeta;
      const cat = classifyMediaCategory(meta?.mimeType, meta?.ext, att.mimeCategory);
      const name = meta?.fileName || 'File';
      const caption = (message.plaintext || '').trim();
      const showCaption = caption && caption !== `Shared file: ${name}` && !caption.startsWith('Shared file: ');
      return {
        icon:
          cat === 'image' ? (
            <ImageIcon className="w-4 h-4" />
          ) : cat === 'video' ? (
            <Film className="w-4 h-4" />
          ) : (
            <FileText className="w-4 h-4" />
          ),
        title: cat === 'image' ? 'Photo' : cat === 'video' ? 'Video' : 'Document',
        text: showCaption ? caption : name,
      };
    }
    return { icon: <Forward className="w-4 h-4" />, title: 'Message', text: message.plaintext || '' };
  }, [message]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && message && (
        <motion.div
          key="forward-sheet"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.12 }}
          className="fixed inset-0 z-[60] bg-black/55 flex items-end sm:items-center justify-center sm:p-4"
          onClick={requestClose}
          role="dialog"
          aria-modal="true"
          aria-label="Forward message"
          data-no-tab-swipe="true"
        >
          <motion.div
            {...sheetFromBottom}
            className="w-full sm:max-w-md max-h-[88dvh] flex flex-col rounded-t-[28px] sm:rounded-[28px] ios-glass-sheet text-slate-900 dark:text-white pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pb-1 flex justify-center sm:hidden">
              <div className="w-9 h-1 rounded-full bg-slate-300 dark:bg-zinc-600" />
            </div>

            {/* Header */}
            <div className="px-4 pt-1 pb-2 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <Forward className="w-5 h-5 text-[#00A884] shrink-0" />
                <h3 className="text-base font-display font-semibold truncate">Forward to…</h3>
              </div>
              <button
                type="button"
                onClick={requestClose}
                disabled={sending}
                aria-label="Close"
                className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* What is being forwarded */}
            {preview && (
              <div className="mx-4 mb-2 px-3 py-2 rounded-2xl bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.05] dark:border-white/[0.08] flex items-start gap-2.5">
                <div className="mt-0.5 w-7 h-7 rounded-full bg-[#00A884]/15 text-[#00A884] flex items-center justify-center shrink-0">
                  {preview.icon}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-zinc-400">
                    {preview.title}
                  </p>
                  <p className="text-sm text-slate-700 dark:text-zinc-200 line-clamp-2 break-words">
                    <RichEmojiText text={preview.text || ' '} size="sm" plainLinks />
                  </p>
                </div>
              </div>
            )}

            {/* Search */}
            <div className="px-4 pb-2">
              <div className="flex items-center gap-2 px-3 h-10 rounded-xl bg-black/[0.05] dark:bg-white/[0.08]">
                <Search className="w-4 h-4 text-slate-400 shrink-0" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search chats"
                  disabled={sending}
                  className="flex-1 min-w-0 bg-transparent text-sm focus:outline-none placeholder:text-slate-400"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    aria-label="Clear search"
                    className="p-0.5 text-slate-400 hover:text-slate-600"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <p
                className={`mt-1.5 text-[11px] transition-colors ${
                  limitHint ? 'text-amber-600 dark:text-amber-300 font-medium' : 'text-slate-500 dark:text-zinc-400'
                }`}
              >
                {maxTargets === 1
                  ? 'Forwarded many times — can be shared with 1 chat at a time.'
                  : limitHint
                    ? `You can forward to up to ${maxTargets} chats at once.`
                    : `Select up to ${maxTargets} chats. Messages are re-encrypted end-to-end for every chat.`}
              </p>
            </div>

            {/* Chat list */}
            <div className="flex-1 min-h-[160px] overflow-y-auto overscroll-contain px-2 p2p-scroll">
              {candidates.length === 0 ? (
                <p className="text-center text-sm text-slate-500 dark:text-zinc-400 py-10">No chats found.</p>
              ) : (
                candidates.map((conv) => {
                  const isSel = selected.includes(conv.id);
                  return (
                    <button
                      key={conv.id}
                      type="button"
                      onClick={() => toggle(conv.id)}
                      disabled={sending}
                      aria-pressed={isSel}
                      className={`w-full flex items-center gap-3 px-2.5 py-2 rounded-2xl text-left transition-colors ${
                        isSel ? 'bg-[#00A884]/10' : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                      } disabled:cursor-default`}
                    >
                      {conv.isSelfChat ? (
                        <div className="w-9 h-9 rounded-full bg-[#21C063] text-white flex items-center justify-center shrink-0">
                          <Bookmark className="w-4 h-4" />
                        </div>
                      ) : (
                        <Avatar src={conv.peer.avatarUrl} name={conv.peer.displayName} size="sm" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-sm font-semibold truncate">{conversationName(conv)}</span>
                          {!conv.isSelfChat && <VerifiedBadge badge={conv.peer.verificationBadge} size="xs" />}
                        </div>
                        <p className="text-xs text-slate-500 dark:text-zinc-400 truncate">
                          {conv.isSelfChat
                            ? 'Message yourself'
                            : conv.isGroup
                              ? `Group · ${conv.group?.memberCount ?? ''} members`
                              : `@${conv.peer.username}`}
                        </p>
                      </div>
                      <span
                        className={`w-[22px] h-[22px] rounded-full border-2 flex items-center justify-center shrink-0 transition-all duration-150 ${
                          isSel
                            ? 'bg-[#00A884] border-[#00A884] text-white scale-100'
                            : 'border-slate-300 dark:border-zinc-600 text-transparent'
                        }`}
                      >
                        <Check className="w-3.5 h-3.5" strokeWidth={3} />
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            {/* Footer: selected chips + optional note + send */}
            <div className="px-4 pt-2 border-t border-black/[0.06] dark:border-white/[0.08] space-y-2">
              {selected.length > 0 && (
                <div className="flex gap-1.5 overflow-x-auto pb-0.5" data-no-tab-swipe="true">
                  {selected.map((id) => {
                    const conv = convById.get(id);
                    if (!conv) return null;
                    return (
                      <span
                        key={id}
                        className="inline-flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-full bg-[#00A884]/12 text-[#007a5f] dark:text-emerald-300 text-xs font-medium shrink-0 max-w-[160px]"
                      >
                        <span className="truncate">{conversationName(conv)}</span>
                        <button
                          type="button"
                          onClick={() => toggle(id)}
                          disabled={sending}
                          aria-label={`Remove ${conversationName(conv)}`}
                          className="w-4 h-4 rounded-full flex items-center justify-center hover:bg-black/10 dark:hover:bg-white/10"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}

              {progress ? (
                <div className="py-1.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-zinc-300">
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00A884] shrink-0" />
                      <span className="truncate">{progress.label}</span>
                    </span>
                    <span className="font-mono shrink-0">
                      {progress.current}/{progress.total}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-black/[0.06] dark:bg-white/[0.1] overflow-hidden">
                    <div
                      className="h-full bg-[#00A884] rounded-full transition-[width] duration-300 ease-out"
                      style={{
                        width: `${Math.max(
                          4,
                          Math.min(
                            100,
                            (((progress.current - 1) + (progress.percent ?? 0) / 100) / Math.max(1, progress.total)) * 100
                          )
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              ) : (
                <div className="flex items-end gap-2">
                  <textarea
                    value={note}
                    onChange={(e) => setNote(e.target.value.slice(0, 2000))}
                    rows={1}
                    placeholder="Add a message (optional)"
                    className="flex-1 min-w-0 max-h-24 resize-none px-3 py-2.5 rounded-2xl bg-black/[0.05] dark:bg-white/[0.08] text-sm focus:outline-none placeholder:text-slate-400"
                  />
                  <button
                    type="button"
                    onClick={() => selected.length > 0 && onSubmit(selected, note.trim())}
                    disabled={selected.length === 0}
                    aria-label="Send forward"
                    className="h-11 min-w-11 px-3 rounded-full bg-[#00A884] text-white flex items-center justify-center gap-1.5 font-semibold text-sm shadow-md active:scale-95 transition-transform disabled:opacity-40 disabled:active:scale-100"
                  >
                    <Send className="w-4 h-4" />
                    {selected.length > 0 && <span className="tabular-nums">{selected.length}</span>}
                  </button>
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
