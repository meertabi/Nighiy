# Round 11 — WhatsApp / Telegram style Reply & Forward (swipe-to-reply, double-click reply, jump to quote, forward text / images / videos / files)

Applies on top of the current `main` (commit `f5f2643`, Round 10 "free daily key ON/OFF").
Apply the edits EXACTLY as written. Do not rewrite, reorder or "simplify" them. Do NOT commit `.data/`.
**No server change and no `src/db/schema.ts` change are needed.** Forwarding reuses the existing message
POST route and the existing chunked encrypted upload route. The "Forwarded" label travels end-to-end encrypted
inside the message itself, so Cloud SQL / republish are not affected.

## What this adds

### 1. Swipe-to-reply (APK, PWA, mobile website — any touch screen)
- Swipe any message (yours or theirs) to the **right**, as in WhatsApp. The bubble follows the finger and a round reply icon fades in and grows.
- At 56 px you feel a light haptic tick (`navigator.vibrate(10)`; Android/APK has the VIBRATE permission already, iOS silently ignores it). Dragging back below the threshold re-arms the tick.
- When you release, the bubble springs back (220 ms, iOS ease). The message is set as the reply and the composer is focused, so the keyboard opens like WhatsApp.
- A short drag or a fast flick (≥ 0.65 px/ms and ≥ 28 px) decides whether it replies.
- **Smoothness / no lag:**
  - The drag is painted straight onto the DOM inside `requestAnimationFrame` with `translate3d` (GPU), so there is **zero React re-render per frame** and the bubble memo (`React.memo`) is untouched.
  - The movement follows the finger 1:1 up to 64 px, then rubber-bands to a 96 px cap.
  - Under `prefers-reduced-motion` it resets instantly.
- **No gesture conflicts:**
  - **Axis lock:** a 8 px axis lock means a vertical move = normal scrolling, and this touch is never a swipe.
  - **Gesture owner:** the swipe claims the shared gesture owner `'message-swipe'` in `gestureGuard.ts`. Nothing else is blocking: the page keeps its global `touch-action: pan-y`, and there are no non-passive listeners.
  - **Screen edges:** touches that start within 28 px of the left edge still go to the existing "edge-swipe back to chat list" and to the system back gesture; the right edge guard is kept too.
  - **Long-press:** the long-press reaction tray (420 ms) and pinch-to-react still work. The swipe cancels the long-press timer, and a completed long-press cancels the swipe.
  - **Inner controls:** links, buttons, inputs, video/audio players and the ⋮ menu keep their own touches.
  - **Ghost clicks:** a trailing ghost click after a swipe is swallowed.
  - **Horizontal scrollbar:** the messages list gets `overflow-x-hidden`, so a bubble that slides never creates a horizontal scrollbar.
  - **P2P Buddy:** it only listens passively (pointermove / focusin). Focusing the composer after a reply just lets the buddy perch on the composer as usual. Its overlay (z-42) never receives these touches.

### 2. Double-click-to-reply (PC browser and the Windows .exe / WebView2), like Telegram Desktop
- Double-click a message (bubble text, padding, or the empty row beside it) to reply to that message, and the composer is focused.
- It only runs for a real mouse (`pointerType === 'mouse'` and `(hover: hover) and (pointer: fine)`). Touch laptops and phones never trigger it.
- The browser's word-selection on that double-click is suppressed. If the user is really selecting text (drag-select), the selection is kept and no reply happens.
- It is not triggered on links, buttons, images/videos/attachments, the reply quote, or while the reaction tray is open, and it is disabled in blocked chats.

### 3. Tap the reply quote → jump to the original message
- The quote inside a reply bubble is now clickable (it has a green left accent and a hover state). It smooth-scrolls to the original message and briefly flashes it green (WhatsApp style).
- If the original is not loaded yet, a toast says to load older messages.

### 4. Forward (text, images, videos, documents) to other chats
- **Opening it:** the ⋮ message menu has a new **Forward** item, which opens a bottom sheet ("Forward to…"), portaled to `<body>` at z-60 so it is above the chat and the buddy.
- **Picking chats:** search, multi-select up to **5 chats**, with chips of the selected chats. Saved Messages is listed first. Blocked and **locked** chats are never listed.
- **Optional note:** an "Add a message" box sends the note right after the forward (Discord / WhatsApp style).
- **Progress:** a bar shows "Sending to X… 2/3". The sheet cannot be closed while sending.
- **End-to-end encryption is preserved:**
  - **Text:** decrypted locally and re-encrypted for each target chat.
  - **Images / videos / files:**
    - The encrypted blob is read from the offline cache or downloaded, with SHA-256 integrity checked, then decrypted locally with the same key search as the in-bubble download.
    - It is then re-encrypted and uploaded per target with the existing `ResumableEncryptedUploader`.
    - The server only ever sees ciphertext.
  - Admin switches are respected: maintenance, messaging paused, attachments, image uploads, document uploads, and the max file size for the user's tier. Forwarding needs to be online.
- **Labels and limits:**
  - **"Forwarded" label:** forwarding someone else's message adds a small italic "↪ Forwarded" label on top of the bubble.
  - **"Forwarded many times":** after 5+ hops the label reads "Forwarded many times" with a double arrow, and the message can then be forwarded to **1 chat at a time** (WhatsApp rule).
  - **Your own messages:** forwarding your own original message shows no label (WhatsApp rule).
  - **Editing:** forwarded messages cannot be edited (Discord-style immutable snapshot).
  - **How the hop count is stored:** it is an invisible prefix inside the encrypted text (U+2063 + n×U+2064 + U+2063). `withForwardInfo()` strips it into `message.forwardHops`, so copy, search, reply banners and the chat-list preview always show clean text.
- **Where forwarded messages appear:** they show instantly in the open chat, in cached chats and in the sidebar through the normal incoming-message path (`handleIncomingMessageEvent`), deduplicated against the socket echo.

## Tested locally (production build + Playwright: phone emulation with real CDP touch events, and desktop mouse)
- T1 vertical drag → no reply (normal scroll).
- T2 swipe starting at the left edge → the existing edge-back closed the chat, and no reply happened.
- T3 short 30 px swipe → no reply, spring back.
- T4 110 px swipe → bubble mid-drag at `translate3d(73px)` with the reply icon visible → reply banner shown and composer focused. After settling, `transform: none` and no leftover inline styles remain.
- T5 swipe on your own message → reply.
- T6 desktop double-click → reply banner, composer focused, no word selected.
- T7 click on the reply quote → scrolled and `p2p-msg-flash` applied to the original.
- T8/T9 forward someone else's text + note to a 3rd user → the receiver sees "Forwarded" + text, then the note. Clean text, no visible marker.
- T10/T11 forward an image → the 3rd user sees the decrypted image with the "Forwarded" label.
- T12 forward your own message → no label.
- `tsc --noEmit` and `vite build` pass.

---

## New files (create exactly with this content)


### New file: `src/lib/forwarding.ts`

```ts
/**
 * Message forwarding (WhatsApp / Telegram / Discord style).
 *
 * How a forward travels:
 * - Messages are end-to-end encrypted per conversation (ECDH of the two identity keys), so a forward
 *   is NEVER a server-side copy. The sender's device decrypts the original locally and re-encrypts it
 *   for every target chat (Signal does the same; Discord keeps an immutable snapshot).
 * - Text: re-encrypted and posted as a new message in each target chat.
 * - Images / videos / files: the encrypted blob is downloaded (or read from the offline cache),
 *   decrypted locally, then re-encrypted + uploaded for the target chat through the normal chunked
 *   uploader. The server only ever sees ciphertext.
 *
 * The "Forwarded" label is carried INSIDE the encrypted text as an invisible prefix (like WhatsApp's
 * end-to-end encrypted forward counter): U+2063 + n × U+2064 + U+2063, where n = how many times the
 * message has been forwarded (1..9). Old app versions just render nothing for these characters.
 */
import type { EncryptedAttachmentMeta, EncryptedMessage } from '../types/index.ts';
import { apiDownloadBufferWithProgress } from './api.ts';
import { decryptFileToBlobAuto, decryptTextFromPeer } from './crypto.ts';
import { getCachedEncryptedMediaBuffer, removeCachedEncryptedMediaBuffer } from './offlineStore.ts';

const MARK_EDGE = '\u2063';
const MARK_STEP = '\u2064';
const MARK_RE = /^\u2063(\u2064{1,9})\u2063/;

/** Same limits as WhatsApp: 5 chats per forward; "Forwarded many times" (5+ hops) -> 1 chat at a time. */
export const MAX_FORWARD_TARGETS = 5;
export const FREQUENTLY_FORWARDED_HOPS = 5;
/** Safety cap for a multi-select forward. */
export const MAX_FORWARD_MESSAGES = 30;

export interface ForwardInfo {
  /** 0 = not forwarded. */
  hops: number;
  /** Text without the invisible forward mark. */
  text: string;
}

export function parseForwardMark(text: string | null | undefined): ForwardInfo {
  const value = typeof text === 'string' ? text : '';
  const m = MARK_RE.exec(value);
  if (!m) return { hops: 0, text: value };
  return { hops: m[1].length, text: value.slice(m[0].length) };
}

/** Removes the invisible forward mark (for display, copy, previews, search). */
export function stripForwardMark(text: string | null | undefined): string {
  if (typeof text !== 'string') return '';
  return text.charCodeAt(0) === 0x2063 ? parseForwardMark(text).text : text;
}

export function getForwardHops(text: string | null | undefined): number {
  return parseForwardMark(text).hops;
}

export function addForwardMark(text: string, hops: number): string {
  const clean = stripForwardMark(text);
  const n = Math.max(1, Math.min(9, Math.round(hops)));
  return `${MARK_EDGE}${MARK_STEP.repeat(n)}${MARK_EDGE}${clean}`;
}

/**
 * Hop count of the NEW copy (WhatsApp rule): forwarding your own original message is not labelled;
 * forwarding someone else's message (or an already forwarded one) adds one hop.
 */
export function nextForwardHops(message: EncryptedMessage, myUserId: string | undefined): number {
  const current =
    typeof message.forwardHops === 'number' ? message.forwardHops : getForwardHops(message.plaintext);
  if (current === 0 && myUserId && message.senderId === myUserId) return 0;
  return Math.min(9, current + 1);
}

/**
 * Normalises a decrypted message: moves the invisible forward mark out of `plaintext` into `forwardHops`,
 * so every screen (bubble, reply quote, copy, search, previews) only ever sees the clean text.
 */
export function withForwardInfo(msg: EncryptedMessage): EncryptedMessage {
  const text = typeof msg.plaintext === 'string' ? msg.plaintext : null;
  if (text !== null && text.charCodeAt(0) === 0x2063) {
    const info = parseForwardMark(text);
    if (info.hops > 0) return { ...msg, plaintext: info.text, forwardHops: info.hops };
  }
  return msg;
}

export function isFrequentlyForwarded(hops: number): boolean {
  return hops >= FREQUENTLY_FORWARDED_HOPS;
}

/** Can this message be forwarded at all? */
export function canForwardMessage(message: EncryptedMessage): boolean {
  if (message.deletedForEveryone) return false;
  if (message.isDecrypting || message.decryptionError) return false;
  if (message.deliveryState === 'sending' || message.deliveryState === 'failed' || message.deliveryState === 'queued') {
    return false;
  }
  if (message.id.startsWith('temp-')) return false;
  if (message.attachment) return true;
  return Boolean(stripForwardMark(message.plaintext).trim());
}

function uniqueKeys(...keys: Array<JsonWebKey | null | undefined>): JsonWebKey[] {
  const seen = new Set<string>();
  const out: JsonWebKey[] = [];
  for (const k of keys) {
    if (!k || !k.x || !k.y) continue;
    const fp = k.d ? `${k.x}:${k.y}:${k.d.slice(0, 8)}` : `${k.x}:${k.y}`;
    if (seen.has(fp)) continue;
    seen.add(fp);
    out.push(k);
  }
  return out;
}

async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export interface DecryptForForwardParams {
  message: EncryptedMessage;
  userId: string;
  myPrivateKeyJwk: JsonWebKey;
  myPublicKeyJwk: JsonWebKey;
  historicalPrivateKeys: JsonWebKey[];
  /** Public key of the peer of the SOURCE conversation (own key for Saved Messages). */
  sourcePeerPublicKeyJwk: JsonWebKey | null | undefined;
  onProgress?: (percent: number) => void;
}

/**
 * Decrypts the attachment of a message into a File that can be re-encrypted for another chat.
 * Same key search + offline cache + SHA-256 integrity rules as the in-bubble download.
 */
export async function decryptAttachmentForForward(params: DecryptForForwardParams): Promise<File> {
  const { message, userId } = params;
  const att = message.attachment;
  if (!att) throw new Error('This message has no file to forward.');

  const privs = uniqueKeys(params.myPrivateKeyJwk, ...params.historicalPrivateKeys);
  const pubs = uniqueKeys(
    params.sourcePeerPublicKeyJwk,
    message.senderPublicKey,
    params.myPublicKeyJwk
  );
  if (privs.length === 0 || pubs.length === 0) {
    throw new Error('Encryption keys are not ready on this device.');
  }

  let meta: EncryptedAttachmentMeta | undefined = att.decryptedMeta;
  if (!meta) {
    outer: for (const priv of privs) {
      for (const pub of pubs) {
        try {
          meta = JSON.parse(
            await decryptTextFromPeer(att.encryptedMeta, att.encryptedMetaIv, priv, pub)
          ) as EncryptedAttachmentMeta;
          break outer;
        } catch {
          // try next key pair
        }
      }
    }
  }

  const tryDecrypt = async (buf: ArrayBuffer): Promise<Blob | null> => {
    for (const priv of privs) {
      for (const pub of pubs) {
        try {
          return await decryptFileToBlobAuto(buf, meta?.mimeType || 'application/octet-stream', priv, pub);
        } catch {
          // try next key pair
        }
      }
    }
    return null;
  };

  const expectedSha = att.sha256Ciphertext?.toLowerCase() || null;
  let blob: Blob | null = null;

  let cached = await getCachedEncryptedMediaBuffer(userId, att.id).catch(() => null);
  if (cached && expectedSha && (await sha256Hex(cached)) !== expectedSha) {
    void removeCachedEncryptedMediaBuffer(userId, att.id);
    cached = null;
  }
  if (cached) {
    params.onProgress?.(100);
    blob = await tryDecrypt(cached);
  }

  if (!blob) {
    const buf = await apiDownloadBufferWithProgress(`/attachments/${att.id}/download`, (info) =>
      params.onProgress?.(typeof info.percent === 'number' ? info.percent : 0)
    );
    if (expectedSha && (await sha256Hex(buf)) !== expectedSha) {
      throw new Error('File integrity check failed while forwarding. Please try again.');
    }
    blob = await tryDecrypt(buf);
  }

  if (!blob) {
    throw new Error("This file can't be decrypted on this device, so it can't be forwarded.");
  }

  const caption = stripForwardMark(message.plaintext || '');
  const fromCaption = caption.startsWith('Shared file: ') ? caption.slice('Shared file: '.length).trim() : '';
  const fileName = meta?.fileName || fromCaption || `file-${att.id.slice(0, 8)}`;
  const mimeType = meta?.mimeType || blob.type || 'application/octet-stream';
  return new File([blob], fileName, { type: mimeType, lastModified: Date.now() });
}
```


### New file: `src/components/ForwardMessageModal.tsx`

```tsx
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
                          {conv.isSelfChat ? 'Message yourself' : `@${conv.peer.username}`}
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
```


---

## Exact edits (apply in order; each FIND text appears exactly once in the file)


### File: `src/types/index.ts`

**Edit 1** — in `src/types/index.ts` replace this block:

```ts
  decryptionError?: boolean;
  isDecrypting?: boolean;
  deliveryState?: 'sending' | 'queued' | 'sent' | 'failed';
}

export interface ConversationSummary {
```

with:

```ts
  decryptionError?: boolean;
  isDecrypting?: boolean;
  deliveryState?: 'sending' | 'queued' | 'sent' | 'failed';
  /** Client-only: how many times this message was forwarded (0/undefined = original). Carried E2E inside the ciphertext. */
  forwardHops?: number;
}

export interface ConversationSummary {
```


### File: `src/lib/gestureGuard.ts`

**Edit 2** — in `src/lib/gestureGuard.ts` replace this block:

```ts
export const HORIZONTAL_EDGE_GUARD_PX = 24;

export type TouchGestureOwner = 'none' | 'chat-row' | 'tab-pager';

export const CHAT_ROW_SELECTOR = '[data-chat-row="true"]';
export const NO_TAB_SWIPE_SELECTOR =
```

with:

```ts
export const HORIZONTAL_EDGE_GUARD_PX = 24;

export type TouchGestureOwner = 'none' | 'chat-row' | 'tab-pager' | 'message-swipe';

export const CHAT_ROW_SELECTOR = '[data-chat-row="true"]';
export const NO_TAB_SWIPE_SELECTOR =
```


### File: `src/index.css`

**Edit 3** — in `src/index.css` replace this block:

```ts
    linear-gradient(140deg, #fff, rgba(255, 255, 255, 0.25) 30%, rgba(255, 255, 255, 0.04) 55%, rgba(255, 255, 255, 0.6) 85%, #fff) border-box;
}



```

with:

```ts
    linear-gradient(140deg, #fff, rgba(255, 255, 255, 0.25) 30%, rgba(255, 255, 255, 0.04) 55%, rgba(255, 255, 255, 0.6) 85%, #fff) border-box;
}





/* Round 11: reply-quote jump highlight (WhatsApp-style flash on the original message row) */
@keyframes p2p-msg-flash {
  0% { background-color: rgba(0, 168, 132, 0); }
  18% { background-color: rgba(0, 168, 132, 0.22); }
  60% { background-color: rgba(0, 168, 132, 0.16); }
  100% { background-color: rgba(0, 168, 132, 0); }
}
.p2p-msg-flash {
  border-radius: 14px;
  animation: p2p-msg-flash 1.6s ease-out;
}
@media (prefers-reduced-motion: reduce) {
  .p2p-msg-flash { animation-duration: 1.2s; }
}
```


### File: `src/components/IosChatContextMenu.tsx`

**Edit 4** — in `src/components/IosChatContextMenu.tsx` replace this block:

```ts
import { Avatar } from './Avatar.tsx';
import { formatLinkDisplayText } from './RichEmojiText.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';

interface IosChatContextMenuProps {
  conversation: ConversationSummary | null;
```

with:

```ts
import { Avatar } from './Avatar.tsx';
import { formatLinkDisplayText } from './RichEmojiText.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';
import { stripForwardMark } from '../lib/forwarding.ts';

interface IosChatContextMenuProps {
  conversation: ConversationSummary | null;
```

**Edit 5** — in `src/components/IosChatContextMenu.tsx` replace this block:

```ts
                    : conversation.lastMessage?.deletedForEveryone
                      ? 'This message was deleted'
                      : conversation.lastMessage?.previewText
                        ? formatLinkDisplayText(conversation.lastMessage.previewText)
                        : conversation.isSelfChat
                          ? 'Saved notes & encrypted files'
                          : `@${conversation.peer.username}`}
```

with:

```ts
                    : conversation.lastMessage?.deletedForEveryone
                      ? 'This message was deleted'
                      : conversation.lastMessage?.previewText
                        ? formatLinkDisplayText(stripForwardMark(conversation.lastMessage.previewText))
                        : conversation.isSelfChat
                          ? 'Saved notes & encrypted files'
                          : `@${conversation.peer.username}`}
```


### File: `src/components/MessageBubble.tsx`

**Edit 6** — in `src/components/MessageBubble.tsx` replace this block:

```ts
  Download,
  Edit3,
  FileText,
  Loader2,
  MoreVertical,
  Plus,
```

with:

```ts
  Download,
  Edit3,
  FileText,
  Forward,
  Loader2,
  MoreVertical,
  Plus,
```

**Edit 7** — in `src/components/MessageBubble.tsx` replace this block:

```ts
  removeCachedEncryptedMediaBuffer,
} from '../lib/offlineStore.ts';
import { isExclusiveShortcode } from '../lib/exclusiveEmojis.ts';
import { EmojiPicker } from './EmojiPicker.tsx';
import { ExclusiveEmojiImg, RichEmojiText } from './RichEmojiText.tsx';

const QUICK_REACTIONS = ['👍', '👎', '❤️', '😂', '😮', '😢', '🙏', '🔥'];

function collectUniqueCandidateKeys(
  ...keys: Array<JsonWebKey | null | undefined>
): JsonWebKey[] {
```

with:

```ts
  removeCachedEncryptedMediaBuffer,
} from '../lib/offlineStore.ts';
import { isExclusiveShortcode } from '../lib/exclusiveEmojis.ts';
import {
  claimTouchGestureOwner,
  findTouchById,
  isWithinHorizontalEdgeGuard,
  releaseTouchGestureOwner,
} from '../lib/gestureGuard.ts';
import { canForwardMessage, isFrequentlyForwarded, withForwardInfo } from '../lib/forwarding.ts';
import { EmojiPicker } from './EmojiPicker.tsx';
import { ExclusiveEmojiImg, RichEmojiText } from './RichEmojiText.tsx';

const QUICK_REACTIONS = ['👍', '👎', '❤️', '😂', '😮', '😢', '🙏', '🔥'];

/* ---------------- Swipe-to-reply / double-click-to-reply tuning (WhatsApp + Telegram feel) ---------------- */
/** Movement needed before we decide horizontal (swipe) vs vertical (scroll). */
const SWIPE_LOCK_PX = 8;
/** Distance that arms the reply (haptic tick + icon fully visible). */
const SWIPE_COMMIT_PX = 56;
/** Bubble follows the finger 1:1 up to here, then rubber-bands. */
const SWIPE_FREE_PX = 64;
/** Hard cap so the bubble never flies off. */
const SWIPE_MAX_PX = 96;
/** Touches that start this close to the left edge belong to the system / chat edge-swipe-back. */
const SWIPE_EDGE_PX = 28;
/** A fast flick (px per ms) also replies, even if it is a bit shorter than the commit distance. */
const SWIPE_FLICK_VELOCITY = 0.65;
const SWIPE_SPRING_MS = 220;
const SWIPE_SPRING_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
/** Inner controls keep their own touches (links, buttons, video/audio players, inputs). */
const SWIPE_SKIP_SELECTOR =
  'a, button, input, textarea, select, video, audio, [contenteditable="true"], [data-no-swipe-reply="true"]';
/** Double-click never replies on controls, media or the reply quote (Telegram Desktop rules). */
const DBLCLICK_SKIP_SELECTOR = `${SWIPE_SKIP_SELECTOR}, img, svg, [data-reply-quote="true"], [data-no-dblclick-reply="true"]`;

function swipeRubberBand(distance: number): number {
  if (distance <= 0) return 0;
  if (distance <= SWIPE_FREE_PX) return distance;
  return Math.min(SWIPE_MAX_PX, SWIPE_FREE_PX + (distance - SWIPE_FREE_PX) * 0.3);
}

function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function hasFineHoverPointer(): boolean {
  try {
    return typeof window !== 'undefined' && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  } catch {
    return false;
  }
}

interface SwipeTrackState {
  touchId: number;
  startX: number;
  startY: number;
  axis: 'pending' | 'h';
  baseX: number;
  residual: number;
  x: number;
  armed: boolean;
  lastX: number;
  lastT: number;
  vx: number;
}

function collectUniqueCandidateKeys(
  ...keys: Array<JsonWebKey | null | undefined>
): JsonWebKey[] {
```

**Edit 8** — in `src/components/MessageBubble.tsx` replace this block:

```ts
  onDownloadError?: (message: string) => void;
  onCopy: (text: string) => void;
  onReply: (message: EncryptedMessage) => void;
  onEdit: (message: EncryptedMessage) => void;
  onRetry?: (message: EncryptedMessage) => void;
  onReact?: (message: EncryptedMessage, emoji: string) => void;
```

with:

```ts
  onDownloadError?: (message: string) => void;
  onCopy: (text: string) => void;
  onReply: (message: EncryptedMessage) => void;
  /** Hide Reply + disable swipe / double-click reply (e.g. blocked chat). */
  disableReply?: boolean;
  onForward?: (message: EncryptedMessage) => void;
  /** Tap on the reply quote -> scroll to the original message. */
  onJumpToMessage?: (messageId: string) => void;
  onEdit: (message: EncryptedMessage) => void;
  onRetry?: (message: EncryptedMessage) => void;
  onReact?: (message: EncryptedMessage, emoji: string) => void;
```

**Edit 9** — in `src/components/MessageBubble.tsx` replace this block:

```ts
  onDownloadError,
  onCopy,
  onReply,
  onEdit,
  onRetry,
  onReact,
```

with:

```ts
  onDownloadError,
  onCopy,
  onReply,
  disableReply = false,
  onForward,
  onJumpToMessage,
  onEdit,
  onRetry,
  onReact,
```

**Edit 10** — in `src/components/MessageBubble.tsx` replace this block:

```ts
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (!canReact) return;
    if (e.touches.length === 2) {
      clearLongPress();
```

with:

```ts
    }
  };

  // ===================== Swipe-to-reply (touch) + double-click-to-reply (mouse) =====================
  // Painted straight onto the DOM inside requestAnimationFrame (no React re-render per frame), so the
  // drag stays at display refresh rate even on low-end phones. Vertical scrolling is never blocked:
  // the page keeps its global `touch-action: pan-y`, and we only take over after an 8px horizontal lock.
  const rowRef = useRef<HTMLDivElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const replyIconRef = useRef<HTMLDivElement | null>(null);
  const swipeRef = useRef<SwipeTrackState | null>(null);
  const swipeRafRef = useRef<number | null>(null);
  const swipePendingXRef = useRef(0);
  const swipeSettleTimerRef = useRef<number | null>(null);
  const suppressClickUntilRef = useRef(0);
  const lastPointerTypeRef = useRef('');

  const canReplyGesture =
    !disableReply &&
    !message.deletedForEveryone &&
    !message.isDecrypting &&
    message.deliveryState !== 'sending' &&
    message.deliveryState !== 'failed';

  const paintSwipe = (x: number) => {
    const bubble = bubbleRef.current;
    if (bubble) bubble.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0)`;
    const icon = replyIconRef.current;
    if (icon) {
      const p = Math.max(0, Math.min(1, x / SWIPE_COMMIT_PX));
      const bump = x >= SWIPE_COMMIT_PX ? 1.08 : 1;
      icon.style.opacity = p.toFixed(3);
      icon.style.transform = `translateY(-50%) scale(${((0.55 + 0.45 * p) * bump).toFixed(3)})`;
    }
  };

  const scheduleSwipePaint = (x: number) => {
    swipePendingXRef.current = x;
    if (swipeRafRef.current !== null) return;
    swipeRafRef.current = window.requestAnimationFrame(() => {
      swipeRafRef.current = null;
      paintSwipe(swipePendingXRef.current);
    });
  };

  const clearSwipeSettleTimer = () => {
    if (swipeSettleTimerRef.current !== null) {
      window.clearTimeout(swipeSettleTimerRef.current);
      swipeSettleTimerRef.current = null;
    }
  };

  const resetSwipeStyles = () => {
    const bubble = bubbleRef.current;
    if (bubble) {
      bubble.style.transition = '';
      bubble.style.transform = '';
      bubble.style.willChange = '';
    }
    const icon = replyIconRef.current;
    if (icon) {
      icon.style.transition = '';
      icon.style.opacity = '0';
      icon.style.transform = 'translateY(-50%) scale(0.55)';
    }
  };

  /** Spring the bubble back home (instant under "reduce motion"). */
  const springSwipeBack = () => {
    if (swipeRafRef.current !== null) {
      window.cancelAnimationFrame(swipeRafRef.current);
      swipeRafRef.current = null;
    }
    clearSwipeSettleTimer();
    const bubble = bubbleRef.current;
    const icon = replyIconRef.current;
    if (!bubble) return;
    if (prefersReducedMotion()) {
      resetSwipeStyles();
      return;
    }
    bubble.style.transition = `transform ${SWIPE_SPRING_MS}ms ${SWIPE_SPRING_EASE}`;
    if (icon) {
      icon.style.transition = `opacity 160ms ease-out, transform ${SWIPE_SPRING_MS}ms ${SWIPE_SPRING_EASE}`;
    }
    paintSwipe(0);
    swipeSettleTimerRef.current = window.setTimeout(() => {
      swipeSettleTimerRef.current = null;
      if (!swipeRef.current || swipeRef.current.axis !== 'h') resetSwipeStyles();
    }, SWIPE_SPRING_MS + 40);
  };

  const finishSwipe = (allowCommit: boolean) => {
    const s = swipeRef.current;
    swipeRef.current = null;
    if (!s) return;
    releaseTouchGestureOwner(s.touchId, 'message-swipe');
    if (s.axis !== 'h') return;
    const fire =
      allowCommit &&
      (s.x >= SWIPE_COMMIT_PX || (s.vx >= SWIPE_FLICK_VELOCITY && s.x >= SWIPE_COMMIT_PX * 0.5));
    springSwipeBack();
    if (fire) {
      if (!s.armed) triggerHaptic();
      suppressClickUntilRef.current = Date.now() + 450;
      onReply(message);
    }
  };

  const beginSwipeTracking = (e: React.TouchEvent) => {
    if (swipeRef.current) {
      // A second finger joined (pinch) -> drop the swipe cleanly. A stale single-finger state is just reset.
      finishSwipe(false);
      if (e.touches.length !== 1) return;
    }
    if (e.touches.length !== 1 || !canReplyGesture || reactionBarOpen || menuOpen) return;
    const target = e.target as Element | null;
    if (target && typeof target.closest === 'function' && target.closest(SWIPE_SKIP_SELECTOR)) return;
    const touch = e.touches[0];
    if (touch.clientX <= SWIPE_EDGE_PX || isWithinHorizontalEdgeGuard(touch.clientX)) return;
    swipeRef.current = {
      touchId: touch.identifier,
      startX: touch.clientX,
      startY: touch.clientY,
      axis: 'pending',
      baseX: touch.clientX,
      residual: 0,
      x: 0,
      armed: false,
      lastX: touch.clientX,
      lastT: e.timeStamp,
      vx: 0,
    };
  };

  /** Returns true while this touch is an active horizontal reply swipe. */
  const trackSwipeMove = (e: React.TouchEvent): boolean => {
    const s = swipeRef.current;
    if (!s) return false;
    if (e.touches.length !== 1) {
      finishSwipe(false);
      return false;
    }
    const touch = findTouchById(e.touches, s.touchId);
    if (!touch) {
      finishSwipe(false);
      return false;
    }
    if (s.axis === 'pending') {
      const dx = touch.clientX - s.startX;
      const dy = touch.clientY - s.startY;
      if (Math.abs(dx) < SWIPE_LOCK_PX && Math.abs(dy) < SWIPE_LOCK_PX) return false;
      const horizontal = dx > 0 && Math.abs(dx) > Math.abs(dy) * 1.2;
      if (
        !horizontal ||
        longPressTriggeredRef.current ||
        !claimTouchGestureOwner(s.touchId, 'message-swipe')
      ) {
        // Vertical scroll, a left swipe, or another gesture owns this touch: give up for this touch.
        swipeRef.current = null;
        return false;
      }
      s.axis = 'h';
      s.baseX = touch.clientX;
      s.lastX = touch.clientX;
      s.lastT = e.timeStamp;
      clearLongPress();
      clearSwipeSettleTimer();
      const bubble = bubbleRef.current;
      const row = rowRef.current;
      const icon = replyIconRef.current;
      if (bubble) {
        // Continue smoothly from wherever a still-running spring-back currently is.
        try {
          const m = new DOMMatrixReadOnly(window.getComputedStyle(bubble).transform);
          s.residual = Number.isFinite(m.m41) ? Math.max(0, m.m41) : 0;
        } catch {
          s.residual = 0;
        }
        bubble.style.transition = 'none';
        bubble.style.willChange = 'transform';
      }
      if (icon && bubble && row) {
        icon.style.transition = 'none';
        icon.style.left = `${Math.max(4, bubble.offsetLeft + 6)}px`;
      }
    }
    const raw = touch.clientX - s.baseX + s.residual;
    const x = swipeRubberBand(raw);
    const dt = e.timeStamp - s.lastT;
    if (dt > 0) {
      const instant = (touch.clientX - s.lastX) / dt;
      s.vx = s.vx * 0.2 + instant * 0.8;
      s.lastX = touch.clientX;
      s.lastT = e.timeStamp;
    }
    s.x = x;
    const armed = x >= SWIPE_COMMIT_PX;
    if (armed && !s.armed) triggerHaptic();
    s.armed = armed; // dragging back below the threshold re-arms the haptic tick
    scheduleSwipePaint(x);
    return true;
  };

  useEffect(
    () => () => {
      const s = swipeRef.current;
      if (s) releaseTouchGestureOwner(s.touchId, 'message-swipe');
      swipeRef.current = null;
      if (swipeRafRef.current !== null) window.cancelAnimationFrame(swipeRafRef.current);
      clearSwipeSettleTimer();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const handleTouchStart = (e: React.TouchEvent) => {
    beginSwipeTracking(e);
    if (!canReact) return;
    if (e.touches.length === 2) {
      clearLongPress();
```

**Edit 11** — in `src/components/MessageBubble.tsx` replace this block:

```ts
    touchOriginRef.current = { x: touch.clientX, y: touch.clientY };
    clearLongPress();
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTriggeredRef.current = true;
      triggerHaptic();
      setMenuOpen(false);
```

with:

```ts
    touchOriginRef.current = { x: touch.clientX, y: touch.clientY };
    clearLongPress();
    longPressTimerRef.current = window.setTimeout(() => {
      if (swipeRef.current?.axis === 'h') return;
      swipeRef.current = null;
      longPressTriggeredRef.current = true;
      triggerHaptic();
      setMenuOpen(false);
```

**Edit 12** — in `src/components/MessageBubble.tsx` replace this block:

```ts
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchStartDistRef.current !== null && canReact) {
      clearLongPress();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
```

with:

```ts
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (trackSwipeMove(e)) return;
    if (e.touches.length === 2 && pinchStartDistRef.current !== null && canReact) {
      clearLongPress();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
```

**Edit 13** — in `src/components/MessageBubble.tsx` replace this block:

```ts
    }
  };

  const handleTouchEndOrCancel = () => {
    pinchStartDistRef.current = null;
    clearLongPress();
  };

  const handleSelectReaction = (emoji: string) => {
    if (!onReact) return;
    onReact(message, emoji);
```

with:

```ts
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    const s = swipeRef.current;
    if (s && findTouchById(e.changedTouches, s.touchId)) {
      finishSwipe(true);
    }
    pinchStartDistRef.current = null;
    clearLongPress();
  };

  const handleTouchCancel = () => {
    finishSwipe(false);
    pinchStartDistRef.current = null;
    clearLongPress();
  };

  /** Swallow the synthetic click that some browsers fire right after a reply swipe. */
  const handleClickCapture = (e: React.MouseEvent) => {
    if (Date.now() < suppressClickUntilRef.current) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const isDoubleClickReplyTarget = (e: React.MouseEvent): boolean => {
    if (!canReplyGesture || reactionBarOpen) return false;
    if (lastPointerTypeRef.current && lastPointerTypeRef.current !== 'mouse') return false;
    if (!hasFineHoverPointer()) return false;
    const target = e.target as Element | null;
    if (!target || typeof target.closest !== 'function') return false;
    if (target.closest(DBLCLICK_SKIP_SELECTOR)) return false;
    return true;
  };

  const handleRowPointerDown = (e: React.PointerEvent) => {
    lastPointerTypeRef.current = e.pointerType || '';
  };

  const handleRowMouseDown = (e: React.MouseEvent) => {
    // Second press of a double-click: stop the browser from word-selecting, the double-click replies instead.
    if (e.detail === 2 && e.button === 0 && isDoubleClickReplyTarget(e)) {
      const sel = typeof window !== 'undefined' ? window.getSelection() : null;
      const hasRealSelection = Boolean(sel && !sel.isCollapsed && sel.toString().trim());
      if (!hasRealSelection) e.preventDefault();
    }
  };

  const handleRowDoubleClick = (e: React.MouseEvent) => {
    if (!isDoubleClickReplyTarget(e)) return;
    const sel = typeof window !== 'undefined' ? window.getSelection() : null;
    // The user is selecting text (drag-select / triple-click) -> keep the selection, no reply.
    if (sel && !sel.isCollapsed && sel.toString().trim() && rowRef.current?.contains(sel.anchorNode)) return;
    e.preventDefault();
    setMenuOpen(false);
    onReply(message);
  };

  const handleSelectReaction = (emoji: string) => {
    if (!onReact) return;
    onReact(message, emoji);
```

**Edit 14** — in `src/components/MessageBubble.tsx` replace this block:

```ts

  return (
    <div
      data-message-id={message.id}
      className={`group flex w-full ${isMine ? 'justify-end' : 'justify-start'} ${
        aggregatedReactions.length > 0 ? 'mb-3.5' : 'mb-1.5'
      }`}
      onMouseLeave={() => setMenuOpen(false)}
    >
      {reactionBarOpen && (
        <div
```

with:

```ts

  return (
    <div
      ref={rowRef}
      data-message-id={message.id}
      data-no-tab-swipe="true"
      className={`group relative flex w-full ${isMine ? 'justify-end' : 'justify-start'} ${
        aggregatedReactions.length > 0 ? 'mb-3.5' : 'mb-1.5'
      }`}
      onMouseLeave={() => setMenuOpen(false)}
      onPointerDown={handleRowPointerDown}
      onMouseDown={handleRowMouseDown}
      onDoubleClick={handleRowDoubleClick}
    >
      {reactionBarOpen && (
        <div
```

**Edit 15** — in `src/components/MessageBubble.tsx` replace this block:

```ts
        />
      )}

      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEndOrCancel}
        onTouchCancel={handleTouchEndOrCancel}
        onContextMenu={(e) => {
          if (!canReact) return;
          e.preventDefault();
```

with:

```ts
        />
      )}

      {canReplyGesture && (
        <div
          ref={replyIconRef}
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-1 w-8 h-8 rounded-full bg-black/[0.08] dark:bg-white/[0.14] text-[#008069] dark:text-emerald-300 flex items-center justify-center"
          style={{ opacity: 0, transform: 'translateY(-50%) scale(0.55)' }}
        >
          <Reply className="w-4 h-4" />
        </div>
      )}

      <div
        ref={bubbleRef}
        data-message-bubble="true"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
        onClickCapture={handleClickCapture}
        onContextMenu={(e) => {
          if (!canReact) return;
          e.preventDefault();
```

**Edit 16** — in `src/components/MessageBubble.tsx` replace this block:

```ts
            )}
          </div>
        )}
        {/* Reply preview quote */}
        {repliedMessage && !message.deletedForEveryone && (
          <div className="mb-1.5 px-2.5 py-1.5 rounded-lg bg-black/5 dark:bg-black/25 border border-black/10 dark:border-white/10 text-xs">
            <div className="font-semibold text-[#008069] dark:text-emerald-300 truncate">
              {repliedMessage.senderId === message.senderId ? 'Message' : 'Reply'}
            </div>
```

with:

```ts
            )}
          </div>
        )}
        {/* Forwarded label (WhatsApp style; hop count travels end-to-end encrypted inside the message) */}
        {(message.forwardHops ?? 0) > 0 && !message.deletedForEveryone && (
          <div className="mb-0.5 pr-6 flex items-center gap-1 text-[11.5px] italic text-slate-500 dark:text-slate-300/80 select-none">
            {isFrequentlyForwarded(message.forwardHops ?? 0) ? (
              <span className="inline-flex items-center shrink-0" aria-hidden="true">
                <Forward className="w-3.5 h-3.5" />
                <Forward className="w-3.5 h-3.5 -ml-2" />
              </span>
            ) : (
              <Forward className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{isFrequentlyForwarded(message.forwardHops ?? 0) ? 'Forwarded many times' : 'Forwarded'}</span>
          </div>
        )}

        {/* Reply preview quote (tap / click to jump to the original message) */}
        {repliedMessage && !message.deletedForEveryone && (
          <div
            data-reply-quote="true"
            role={onJumpToMessage ? 'button' : undefined}
            tabIndex={onJumpToMessage ? 0 : undefined}
            title={onJumpToMessage ? 'Go to original message' : undefined}
            onClick={(e) => {
              if (!onJumpToMessage) return;
              e.stopPropagation();
              onJumpToMessage(repliedMessage.id);
            }}
            onKeyDown={(e) => {
              if (!onJumpToMessage) return;
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onJumpToMessage(repliedMessage.id);
              }
            }}
            className={`mb-1.5 px-2.5 py-1.5 rounded-lg bg-black/5 dark:bg-black/25 border border-black/10 dark:border-white/10 border-l-[3px] border-l-[#00A884] text-xs ${
              onJumpToMessage
                ? 'cursor-pointer select-none hover:bg-black/[0.08] dark:hover:bg-black/35 active:bg-black/10 transition-colors'
                : ''
            }`}
          >
            <div className="font-semibold text-[#008069] dark:text-emerald-300 truncate">
              {repliedMessage.senderId === message.senderId ? 'Message' : 'Reply'}
            </div>
```

**Edit 17** — in `src/components/MessageBubble.tsx` replace this block:

```ts
          <>
            {/* Attachment rendering */}
            {message.attachment && (
              <div className="mb-1.5 space-y-2">
                {isImage && previewUrl && (
                  <div className="relative inline-block overflow-hidden rounded-xl bg-black/5 dark:bg-black/20">
                    <img
```

with:

```ts
          <>
            {/* Attachment rendering */}
            {message.attachment && (
              <div className="mb-1.5 space-y-2" data-no-dblclick-reply="true">
                {isImage && previewUrl && (
                  <div className="relative inline-block overflow-hidden rounded-xl bg-black/5 dark:bg-black/20">
                    <img
```

**Edit 18** — in `src/components/MessageBubble.tsx` replace this block:

```ts
                Copy message
              </button>
            )}
            {!message.deletedForEveryone && !isFailedSend && (
              <button
                type="button"
                onClick={() => {
```

with:

```ts
                Copy message
              </button>
            )}
            {!disableReply && !message.deletedForEveryone && !isFailedSend && (
              <button
                type="button"
                onClick={() => {
```

**Edit 19** — in `src/components/MessageBubble.tsx` replace this block:

```ts
                Reply
              </button>
            )}
            {!disableEdit && isMine && !message.deletedForEveryone && message.messageType === 'text' && !isFailedSend && (
              <button
                type="button"
                onClick={() => {
```

with:

```ts
                Reply
              </button>
            )}
            {onForward && canForwardMessage(message) && (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onForward(message);
                }}
                className="w-full px-3 py-2 flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-slate-700/70 text-left"
              >
                <Forward className="w-3.5 h-3.5" />
                Forward
              </button>
            )}
            {!disableEdit && isMine && !message.deletedForEveryone && message.messageType === 'text' && !isFailedSend && !(message.forwardHops ?? 0) && (
              <button
                type="button"
                onClick={() => {
```

**Edit 20** — in `src/components/MessageBubble.tsx` replace this block:

```ts
 */
const MemoMessageBubbleView = React.memo(MessageBubbleView);

export function MessageBubble(props: MessageBubbleProps) {
  const latestRef = useRef(props);
  latestRef.current = props;
  const proxiesRef = useRef<Map<string, (...args: unknown[]) => unknown>>(new Map());
```

with:

```ts
 */
const MemoMessageBubbleView = React.memo(MessageBubbleView);

export function MessageBubble(rawProps: MessageBubbleProps) {
  // Safety net: whatever path produced the message (live socket, offline cache, edit event...), the
  // invisible E2E forward mark is always turned into `forwardHops` before anything is rendered.
  const normalizedMessage = useMemo(() => withForwardInfo(rawProps.message), [rawProps.message]);
  const normalizedReplied = useMemo(
    () => (rawProps.repliedMessage ? withForwardInfo(rawProps.repliedMessage) : rawProps.repliedMessage),
    [rawProps.repliedMessage]
  );
  const props: MessageBubbleProps =
    normalizedMessage === rawProps.message && normalizedReplied === rawProps.repliedMessage
      ? rawProps
      : { ...rawProps, message: normalizedMessage, repliedMessage: normalizedReplied };
  const latestRef = useRef(props);
  latestRef.current = props;
  const proxiesRef = useRef<Map<string, (...args: unknown[]) => unknown>>(new Map());
```


### File: `src/components/ChatWorkspace.tsx`

**Edit 21** — in `src/components/ChatWorkspace.tsx` replace this block:

```ts
import { EmojiPicker } from './EmojiPicker.tsx';
import { MediaLinksDocsModal } from './MediaLinksDocsModal.tsx';
import { MessageBubble } from './MessageBubble.tsx';
import { MikoVoiceCallModal } from './MikoVoiceCallModal.tsx';
import { P2PBuddyChitanda } from './P2PBuddyChitanda.tsx';
import { RichEmojiText } from './RichEmojiText.tsx';
```

with:

```ts
import { EmojiPicker } from './EmojiPicker.tsx';
import { MediaLinksDocsModal } from './MediaLinksDocsModal.tsx';
import { MessageBubble } from './MessageBubble.tsx';
import { ForwardMessageModal, type ForwardProgressState } from './ForwardMessageModal.tsx';
import {
  MAX_FORWARD_TARGETS,
  addForwardMark,
  decryptAttachmentForForward,
  isFrequentlyForwarded,
  nextForwardHops,
  stripForwardMark,
  withForwardInfo,
} from '../lib/forwarding.ts';
import { MikoVoiceCallModal } from './MikoVoiceCallModal.tsx';
import { P2PBuddyChitanda } from './P2PBuddyChitanda.tsx';
import { RichEmojiText } from './RichEmojiText.tsx';
```

**Edit 22** — in `src/components/ChatWorkspace.tsx` replace this block:

```ts
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [replyTo, setReplyTo] = useState<EncryptedMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<EncryptedMessage | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);

  const [userStorage, setUserStorage] = useState<UserStorageStatus | null>(null);
```

with:

```ts
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [replyTo, setReplyTo] = useState<EncryptedMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<EncryptedMessage | null>(null);
  const [forwardSource, setForwardSource] = useState<EncryptedMessage | null>(null);
  const [forwardProgress, setForwardProgress] = useState<ForwardProgressState | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);

  const [userStorage, setUserStorage] = useState<UserStorageStatus | null>(null);
```

**Edit 23** — in `src/components/ChatWorkspace.tsx` replace this block:

```ts
    }

    if (raw.plaintext !== undefined && !raw.isDecrypting) {
      return raw;
    }

    const cacheKey = buildMessageDecryptCacheKey(raw.id, raw.editedAt, raw.ciphertext, raw.iv);
    const cached = getCachedDecryptedMessage(cacheKey);
    if (cached) {
      return {
        ...raw,
        plaintext: cached.plaintext,
        attachment: raw.attachment
```

with:

```ts
    }

    if (raw.plaintext !== undefined && !raw.isDecrypting) {
      return withForwardInfo(raw);
    }

    const cacheKey = buildMessageDecryptCacheKey(raw.id, raw.editedAt, raw.ciphertext, raw.iv);
    const cached = getCachedDecryptedMessage(cacheKey);
    if (cached) {
      return withForwardInfo({
        ...raw,
        plaintext: cached.plaintext,
        attachment: raw.attachment
```

**Edit 24** — in `src/components/ChatWorkspace.tsx` replace this block:

```ts
          : null,
        isDecrypting: false,
        decryptionError: false,
      };
    }

    return {
```

with:

```ts
          : null,
        isDecrypting: false,
        decryptionError: false,
      });
    }

    return {
```

**Edit 25** — in `src/components/ChatWorkspace.tsx` replace this block:

```ts
    async (
      raw: EncryptedMessage,
      peerPubKey?: JsonWebKey | null
    ): Promise<EncryptedMessage> => {
      if (raw.deletedForEveryone) {
        purgeDecryptedMessageCache(raw.id);
        return {
```

with:

```ts
    async (
      raw: EncryptedMessage,
      peerPubKey?: JsonWebKey | null
    ): Promise<EncryptedMessage> =>
      // Forwarded messages carry an invisible E2E "forwarded" mark; move it into `forwardHops`.
      withForwardInfo(await (async (): Promise<EncryptedMessage> => {
      if (raw.deletedForEveryone) {
        purgeDecryptedMessageCache(raw.id);
        return {
```

**Edit 26** — in `src/components/ChatWorkspace.tsx` replace this block:

```ts
      }

      return { ...raw, isDecrypting: false, decryptionError: true };
    },
    [collectCandidatePubKeys, historicalPrivateKeys, identityKeys, keyHistory, user?.id]
  );

```

with:

```ts
      }

      return { ...raw, isDecrypting: false, decryptionError: true };
    })()),
    [collectCandidatePubKeys, historicalPrivateKeys, identityKeys, keyHistory, user?.id]
  );

```

**Edit 27** — in `src/components/ChatWorkspace.tsx` replace this block:

```ts
    showToast('Encrypted upload cancelled.', 'info');
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConversation || !identityKeys) return;
```

with:

```ts
    showToast('Encrypted upload cancelled.', 'info');
  };

  // ======================= Reply / jump-to-quote / forward (Round 11) =======================
  const handleReplyToMessage = useCallback((m: EncryptedMessage) => {
    setEditingMsg(null);
    setReplyTo(m);
    // Focus synchronously (still inside the user gesture) so mobile keyboards open like WhatsApp/Telegram.
    const input = composerInputRef.current;
    if (input) {
      try {
        input.focus({ preventScroll: true });
      } catch {
        input.focus();
      }
      try {
        const len = input.value.length;
        input.setSelectionRange(len, len);
      } catch {
        // Ignore inputs that don't support selection ranges
      }
    }
  }, []);

  const handleJumpToMessage = useCallback(
    (messageId: string) => {
      const container = messagesScrollRef.current;
      if (!container) return;
      const el = container.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`);
      if (!el) {
        showToast('The original message is not loaded yet. Load older messages to see it.', 'info');
        return;
      }
      let reduce = false;
      try {
        reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      } catch {
        reduce = false;
      }
      el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
      el.classList.remove('p2p-msg-flash');
      void el.offsetWidth; // restart the highlight animation
      el.classList.add('p2p-msg-flash');
      window.setTimeout(() => el.classList.remove('p2p-msg-flash'), 1700);
    },
    [showToast]
  );

  const handleOpenForward = useCallback(
    (m: EncryptedMessage) => {
      if (platformStatus?.messagingEnabled === false) {
        showToast('Private messaging is currently paused by the administrator.', 'error');
        return;
      }
      setForwardProgress(null);
      setForwardSource(m);
    },
    [platformStatus?.messagingEnabled, showToast]
  );

  /** Fresh public key of any chat (not only the open one). Saved Messages uses our own key. */
  const resolveConversationPeerKey = async (conv: ConversationSummary): Promise<JsonWebKey | null> => {
    if (conv.isSelfChat) {
      return identityKeys?.publicKeyJwk || conv.peer.publicKeyJwk || null;
    }
    try {
      const keyData = await apiRequest<{ publicKeyJwk?: JsonWebKey }>(`/keys/public/${conv.peer.id}`);
      if (keyData?.publicKeyJwk) {
        const freshKey = keyData.publicKeyJwk;
        const cached = conv.peer.publicKeyJwk;
        if (!cached || cached.x !== freshKey.x || cached.y !== freshKey.y) {
          const peerId = conv.peer.id;
          setConversations((prev) =>
            prev.map((c) => (c.peer.id === peerId ? { ...c, peer: { ...c.peer, publicKeyJwk: freshKey } } : c))
          );
          conversationsRef.current = conversationsRef.current.map((c) =>
            c.peer.id === peerId ? { ...c, peer: { ...c.peer, publicKeyJwk: freshKey } } : c
          );
        }
        return freshKey;
      }
    } catch {
      // Fall back to the cached key on a transient network error
    }
    return conv.peer.publicKeyJwk || null;
  };

  /** Shows a just-sent forwarded message everywhere (open chat, cached chat, sidebar) via the normal incoming path. */
  const deliverForwardedMessage = async (msg: EncryptedMessage) => {
    if (realtimeTransport === 'metered') {
      sendRealtimeEncryptedMessage(msg);
    }
    await handleIncomingMessageEvent(msg);
  };

  const postForwardText = async (convId: string, text: string, peerKey: JsonWebKey) => {
    if (!identityKeys) throw new Error('Encryption keys are not ready on this device.');
    const { ciphertext, iv } = await encryptTextForPeer(text, identityKeys.privateKeyJwk, peerKey);
    const clientId = crypto.randomUUID();
    const res = await apiRequest<{ message: EncryptedMessage }>(`/conversations/${convId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        ciphertext,
        iv,
        senderPublicKey: identityKeys.publicKeyJwk,
        replyToId: null,
        clientMessageId: clientId,
        recoveryPlaintext: text,
      }),
    });
    setCachedDecryptedMessage(
      buildMessageDecryptCacheKey(res.message.id, null, res.message.ciphertext, res.message.iv),
      { plaintext: text }
    );
    await deliverForwardedMessage({ ...res.message, clientId });
  };

  const handleForwardSubmit = async (targetIds: string[], note: string) => {
    const source = forwardSource;
    if (!source || !identityKeys || !user || forwardProgress) return;

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      showToast("You're offline. Messages can't be forwarded right now.", 'error');
      return;
    }
    if (platformStatus?.maintenanceMode) {
      showToast(platformStatus.maintenanceBanner || 'Platform is temporarily in maintenance mode.', 'error');
      return;
    }
    if (platformStatus?.messagingEnabled === false) {
      showToast('Private messaging is currently paused by the administrator.', 'error');
      return;
    }

    const hops = nextForwardHops(source, user.id);
    const limit = isFrequentlyForwarded(hops) ? 1 : MAX_FORWARD_TARGETS;
    const targets = targetIds
      .map((id) => conversationsRef.current.find((c) => c.id === id))
      .filter((c): c is ConversationSummary => Boolean(c && !c.isBlocked))
      .slice(0, limit);
    if (targets.length === 0) return;

    const sourceConv = conversationsRef.current.find((c) => c.id === source.conversationId);
    const sourcePeerKey = sourceConv?.isSelfChat
      ? identityKeys.publicKeyJwk
      : source.senderId === user.id
        ? sourceConv?.peer.publicKeyJwk
        : source.senderPublicKey || sourceConv?.peer.publicKeyJwk;

    const total = targets.length;
    let file: File | null = null;
    let fileExt = '';
    let fileCategory: 'image' | 'document' = 'document';

    setForwardProgress({
      current: 1,
      total,
      label: source.attachment ? 'Preparing file…' : 'Encrypting…',
      percent: 0,
    });

    try {
      if (source.attachment) {
        if (platformStatus?.attachmentsEnabled === false) {
          throw new Error('File attachments are currently disabled by the administrator.');
        }
        file = await decryptAttachmentForForward({
          message: source,
          userId: user.id,
          myPrivateKeyJwk: identityKeys.privateKeyJwk,
          myPublicKeyJwk: identityKeys.publicKeyJwk,
          historicalPrivateKeys,
          sourcePeerPublicKeyJwk: sourcePeerKey,
          onProgress: (pct) =>
            setForwardProgress((p) => (p ? { ...p, label: 'Preparing file…', percent: pct } : p)),
        });
        const check = validateUploadFile(file, effectiveMaxFileSizeMb, effectiveTierLabel);
        if (!check.valid) throw new Error(check.error || 'This file cannot be forwarded.');
        if (check.category === 'image' && platformStatus?.imageUploadsEnabled === false) {
          throw new Error('Image uploads are currently disabled by the administrator.');
        }
        if (check.category === 'document' && platformStatus?.documentUploadsEnabled === false) {
          throw new Error('Document uploads are currently disabled by the administrator.');
        }
        fileExt = check.ext;
        fileCategory = check.category;
      }
    } catch (err) {
      setForwardProgress(null);
      showToast(err instanceof Error ? err.message : 'Unable to prepare this message for forwarding.', 'error');
      return;
    }

    const cleanText = stripForwardMark(source.plaintext || '');
    const failures: string[] = [];
    let lastErr = '';
    let sent = 0;
    let lastName = '';

    for (let i = 0; i < targets.length; i += 1) {
      const conv = targets[i];
      const name = conv.isSelfChat ? 'Saved Messages' : conv.peer.displayName || conv.peer.username;
      setForwardProgress({ current: i + 1, total, label: `Sending to ${name}…`, percent: file ? 0 : 50 });
      try {
        const peerKey = await resolveConversationPeerKey(conv);
        if (!peerKey) throw new Error(`${name} has not set up an encryption key yet.`);

        if (file) {
          const baseCaption = cleanText.trim() || `Shared file: ${file.name}`;
          const caption = hops > 0 ? addForwardMark(baseCaption, hops) : baseCaption;
          const uploader = new ResumableEncryptedUploader({
            file,
            conversationId: conv.id,
            caption,
            originalExt: fileExt,
            mimeCategory: fileCategory,
            replyToId: null,
            myPrivateKeyJwk: identityKeys.privateKeyJwk,
            myPublicKeyJwk: identityKeys.publicKeyJwk,
            peerPublicKeyJwk: peerKey,
            onProgress: (info) => setForwardProgress((p) => (p ? { ...p, percent: info.percent } : p)),
          });
          const msg = await uploader.start();
          if (!msg) throw new Error('Upload did not finish.');
          setCachedDecryptedMessage(
            buildMessageDecryptCacheKey(msg.id, msg.editedAt ?? null, msg.ciphertext, msg.iv),
            {
              plaintext: caption,
              attachmentMeta: {
                fileName: file.name,
                mimeType: file.type || 'application/octet-stream',
                fileSize: file.size,
                ext: fileExt,
              },
            }
          );
          await deliverForwardedMessage(msg);
        } else {
          const text = hops > 0 ? addForwardMark(cleanText, hops) : cleanText;
          await postForwardText(conv.id, text, peerKey);
        }

        if (note) {
          await postForwardText(conv.id, note, peerKey);
        }
        sent += 1;
        lastName = name;
      } catch (err) {
        failures.push(name);
        lastErr = err instanceof Error ? err.message : 'Unknown error';
      }
    }

    setForwardProgress(null);
    if (file) refreshUserStorage();
    if (sent > 0) {
      setForwardSource(null);
      showToast(sent === 1 ? `Forwarded to ${lastName}.` : `Forwarded to ${sent} chats.`, 'success');
    }
    if (failures.length > 0) {
      showToast(`Couldn't forward to ${failures.join(', ')}: ${lastErr}`, 'error');
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConversation || !identityKeys) return;
```

**Edit 28** — in `src/components/ChatWorkspace.tsx` replace this block:

```ts
                    )}
                    <span className="truncate">
                      <RichEmojiText
                        text={conv.lastMessage.previewText || 'Encrypted message'}
                        size="sm"
                        plainLinks
                      />
```

with:

```ts
                    )}
                    <span className="truncate">
                      <RichEmojiText
                        text={stripForwardMark(conv.lastMessage.previewText) || 'Encrypted message'}
                        size="sm"
                        plainLinks
                      />
```

**Edit 29** — in `src/components/ChatWorkspace.tsx` replace this block:

```ts
            {/* Messages Scroll Area */}
            <div
              ref={messagesScrollRef}
              className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-6 py-3 p2p-scroll"
            >
              {hasMoreOlder && !msgSearchQuery && (
                <div className="flex justify-center pb-3">
```

with:

```ts
            {/* Messages Scroll Area */}
            <div
              ref={messagesScrollRef}
              className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-3 sm:px-6 py-3 p2p-scroll"
            >
              {hasMoreOlder && !msgSearchQuery && (
                <div className="flex justify-center pb-3">
```

**Edit 30** — in `src/components/ChatWorkspace.tsx` replace this block:

```ts
                      disableDeleteForEveryone={platformStatus?.deleteForEveryoneEnabled === false}
                      onDownloadError={(errMsg) => showToast(errMsg, 'error')}
                      onCopy={(text) => handleCopyText(text, 'Message copied.')}
                      onReply={(m) => {
                        setEditingMsg(null);
                        setReplyTo(m);
                      }}
                      onEdit={(m) => {
                        setReplyTo(null);
                        setEditingMsg(m);
```

with:

```ts
                      disableDeleteForEveryone={platformStatus?.deleteForEveryoneEnabled === false}
                      onDownloadError={(errMsg) => showToast(errMsg, 'error')}
                      onCopy={(text) => handleCopyText(text, 'Message copied.')}
                      onReply={handleReplyToMessage}
                      disableReply={Boolean(activeConversation.isBlocked)}
                      onForward={handleOpenForward}
                      onJumpToMessage={handleJumpToMessage}
                      onEdit={(m) => {
                        setReplyTo(null);
                        setEditingMsg(m);
```

**Edit 31** — in `src/components/ChatWorkspace.tsx` replace this block:

```ts
        </div>
      )}

      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
```

with:

```ts
        </div>
      )}

      <ForwardMessageModal
        open={Boolean(forwardSource)}
        message={forwardSource}
        nextHops={forwardSource && user ? nextForwardHops(forwardSource, user.id) : 0}
        conversations={conversations}
        progress={forwardProgress}
        onClose={() => {
          if (!forwardProgress) setForwardSource(null);
        }}
        onSubmit={(ids, note) => void handleForwardSubmit(ids, note)}
      />

      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
```


---

## Checks after applying
- `npm run lint` (tsc --noEmit) passes.
- `src/lib/forwarding.ts` and `src/components/ForwardMessageModal.tsx` exist.
- `src/components/MessageBubble.tsx` contains `SWIPE_COMMIT_PX`, `handleRowDoubleClick`, `data-reply-quote` and a "Forward" menu item.
- `src/components/ChatWorkspace.tsx` contains `handleForwardSubmit`, `handleJumpToMessage`, `handleReplyToMessage` and renders `<ForwardMessageModal … />`.
- `src/lib/gestureGuard.ts`: `TouchGestureOwner` includes `'message-swipe'`.
- After publishing:
  - On a phone (APK / PWA), swipe a message to the right → reply.
  - On PC / .exe, double-click a message → reply.
  - In the ⋮ menu → Forward → pick up to 5 chats → Send.
