import { afterMediaDecrypted } from '../lib/mediaKeeper.ts';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Ban,
  Check,
  CheckCheck,
  Clock,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileText,
  Forward,
  Languages,
  Loader2,
  MoreVertical,
  Play,
  Plus,
  Reply,
  RotateCcw,
  SmilePlus,
  Timer,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import type { EncryptedAttachmentMeta, EncryptedMessage } from '../types/index.ts';
import { classifyMediaCategory, formatChatTimestamp, formatFileSize } from '../lib/validation.ts';
import { apiDownloadBufferWithProgress, apiRequest } from '../lib/api.ts';
import { decryptFileToBlobAuto, decryptTextFromPeer } from '../lib/crypto.ts';
import { haptic } from '../lib/nativeAndroid.ts';
import {
  attachmentErrorText,
  fetchDecryptedAttachment,
  peekDecryptedAttachment,
  peekLocalByClientId,
  rememberDecryptedAttachment,
} from '../lib/attachmentMedia.ts';
import { computeMediaBox, formatMediaDuration, readMediaInfo } from '../lib/mediaLayout.ts';
import { MessageActionMenu, type MessageMenuAction } from './MessageActionMenu.tsx';
import { CreatorBadge, CreatorName } from './CreatorName.tsx';
import { MediaAlbum } from './MediaAlbum.tsx';
import { detectMessageLanguageCached } from '../lib/translationPrefs.ts';
import { isRtlLanguage } from '../../shared/languages.ts';
import {
  cacheEncryptedMediaBuffer,
  getCachedEncryptedMediaBuffer,
  getOfflineCachePrefs,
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
import { ExclusiveEmojiImg, RichEmojiText } from './RichEmojiText.tsx';
import { LottieSticker } from './LottieSticker.tsx';
import { openStickerPack, parseStickerPackRef, parseStickerText, stickerAwareText } from '../lib/stickers.ts';
import { NOTO_STICKER_PACKS } from '../lib/stickerCatalog.ts';
import { PackSticker } from './PackSticker.tsx';
import { UploadProgressRing } from './UploadProgressRing.tsx';
import { useOutgoingView } from '../lib/outgoingMedia.ts';
import { getGroupInfo, isGroupConversationId } from '../lib/groupKeys.ts';
import type { MentionContext } from './RichEmojiText.tsx';
import { Avatar } from './Avatar.tsx';
import { LargeFileCard } from './LargeFileCard.tsx';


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
/** R42: long-press must beat Android's native long-press (400 ms on Android 12+, 500 ms before). */
const LONG_PRESS_MS = 380;
/** A `touchcancel` after this long with a still finger is treated as the long-press itself (Android WebView). */
const LONG_PRESS_CANCEL_MIN_MS = 260;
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
  const seen = new Set<string>();
  const list: JsonWebKey[] = [];
  for (const k of keys) {
    if (!k || !k.x || !k.y) continue;
    const fp = k.d ? `${k.x}:${k.y}:${k.d.slice(0, 8)}` : `${k.x}:${k.y}`;
    if (!seen.has(fp)) {
      seen.add(fp);
      list.push(k);
    }
  }
  return list;
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function formatAttachmentDecryptError(err: unknown): string {
  if (
    (typeof DOMException !== 'undefined' &&
      err instanceof DOMException &&
      err.name === 'OperationError') ||
    (err instanceof Error && err.name === 'OperationError')
  ) {
    return "Key mismatch: this device's encryption key doesn't match the key used for this file. Refresh or sign in on the other device to sync keys, or restore your key backup.";
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'Failed to download and decrypt file.';
}

function inferExtensionFromMime(mimeType?: string, category?: string): string {
  const mime = (mimeType || '').toLowerCase();
  if (mime.includes('jpeg') || mime.includes('jpg')) return '.jpg';
  if (mime.includes('png')) return '.png';
  if (mime.includes('webp')) return '.webp';
  if (mime.includes('gif')) return '.gif';
  if (mime.includes('pdf')) return '.pdf';
  if (mime.includes('mp4')) return '.mp4';
  if (mime.includes('mp3') || mime.includes('mpeg')) return '.mp3';
  if (mime.includes('zip')) return '.zip';
  if (mime.includes('plain')) return '.txt';
  if (category === 'image') return '.jpg';
  return '';
}

function sanitizePreserveFileName(
  rawName: string | undefined | null,
  fallbackId: string,
  mimeType?: string,
  ext?: string,
  category?: string
): string {
  const cleaned = (rawName || '')
    .replace(/[\0/\\]+/g, '_')
    .trim();
  if (cleaned) return cleaned;
  const suffix = ext || inferExtensionFromMime(mimeType, category);
  return `attachment-${fallbackId}${suffix}`;
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    a.remove();
  }, 500);
  // Keep blob URL alive long enough for mobile browsers / PWAs to finish handoff to download manager
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
}

interface MessageBubbleProps {
  message: EncryptedMessage;
  isMine: boolean;
  isSelfChat?: boolean;
  /** Round 36: group chats - name shown above incoming messages (undefined in 1-to-1 chats). */
  senderName?: string;
  /** Group sender is the app creator: gold (static) name with a crown, no per-frame animation. */
  senderIsCreator?: boolean;
  senderColor?: string;
  /**
   * R45 (groups, Telegram style): incoming messages keep a left column for the sender's photo; the photo
   * itself is drawn only on the LAST message of a run of messages from the same sender (show=true).
   */
  groupAvatar?: { src: string | null; name: string; show: boolean } | null;
  onGroupAvatarClick?: () => void;
  currentUserId?: string;
  repliedMessage?: EncryptedMessage | null;
  myPrivateKeyJwk?: JsonWebKey | null;
  myPublicKeyJwk?: JsonWebKey | null;
  historicalPrivateKeys?: JsonWebKey[];
  peerPublicKeyJwk?: JsonWebKey | null;
  highlightQuery?: string;
  isSearchFocused?: boolean;
  disableEdit?: boolean;
  disableDelete?: boolean;
  disableDeleteForEveryone?: boolean;
  onDownloadError?: (message: string) => void;
  /** Open the full-screen photo / video viewer at this message. */
  onOpenMedia?: (messageId: string) => void;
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
  onDeleteForMe: (message: EncryptedMessage) => void;
  onDeleteForEveryone: (message: EncryptedMessage) => void;
  /** Round 37: photos / videos sent together are drawn as one album bubble by its first message. */
  albumMessages?: EncryptedMessage[];
  /** Round 37: names for "who reacted" (group members / the other person). */
  resolveUserName?: (userId: string) => string;
  translated?: { text: string; detected: string; to?: string; showOriginal?: boolean; error?: boolean } | null;
  translating?: boolean;
  onTranslate?: (message: EncryptedMessage) => void;
  onToggleOriginal?: (messageId: string) => void;
  showTranslateButton?: boolean;
  translateTargetCode?: string;
  doNotTranslateCodes?: string[];
}

function renderHighlightedText(text: string, query?: string): React.ReactNode {
  const clean = query?.trim();
  if (!clean) return text;
  const lower = text.toLowerCase();
  const qLower = clean.toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let keyIdx = 0;

  while (cursor < text.length) {
    const matchIdx = lower.indexOf(qLower, cursor);
    if (matchIdx < 0) {
      parts.push(text.slice(cursor));
      break;
    }
    if (matchIdx > cursor) {
      parts.push(text.slice(cursor, matchIdx));
    }
    parts.push(
      <mark
        key={`hl-${keyIdx++}`}
        className="rounded px-0.5 bg-amber-300/80 dark:bg-amber-400/35 text-slate-950 dark:text-amber-100"
      >
        {text.slice(matchIdx, matchIdx + clean.length)}
      </mark>
    );
    cursor = matchIdx + clean.length;
  }

  return parts;
}

function MessageBubbleView({
  message,
  isMine,
  isSelfChat = false,
  senderName,
  senderIsCreator = false,
  senderColor,
  groupAvatar,
  onGroupAvatarClick,
  currentUserId,
  repliedMessage,
  myPrivateKeyJwk,
  myPublicKeyJwk,
  historicalPrivateKeys = [],
  peerPublicKeyJwk,
  highlightQuery,
  isSearchFocused = false,
  disableEdit = false,
  disableDelete = false,
  disableDeleteForEveryone = false,
  onDownloadError,
  onOpenMedia,
  onCopy,
  onReply,
  disableReply = false,
  onForward,
  onJumpToMessage,
  onEdit,
  onRetry,
  onReact,
  onDeleteForMe,
  onDeleteForEveryone,
  albumMessages,
  resolveUserName,
  translated = null,
  translating = false,
  onTranslate,
  onToggleOriginal,
  showTranslateButton = true,
  translateTargetCode = 'en',
  doNotTranslateCodes,
}: MessageBubbleProps) {
  // Round 37: one Telegram-style action menu (long-press sheet on touch, context menu on mouse).
  const [actionMenu, setActionMenu] = useState<{
    mode: 'sheet' | 'context';
    point?: { x: number; y: number } | null;
    anchor?: HTMLElement | null;
    targetId?: string;
  } | null>(null);
  const menuOpen = actionMenu !== null;
  const reactionBarOpen = menuOpen;
  const [mediaSaving, setMediaSaving] = useState(false);
  const [previewStatus, setPreviewStatus] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const lastTouchAtRef = useRef(0);
  // Round 37: double-tap ❤️ (touch). tapStart = this touch; lastTap = the previous quick tap.
  const tapStartRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const lastTapRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const [heartBurst, setHeartBurst] = useState(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [recoveredMeta, setRecoveredMeta] = useState<EncryptedAttachmentMeta | null>(null);
  const [downloadState, setDownloadState] = useState<
    'idle' | 'downloading' | 'decrypting' | 'done' | 'error'
  >('idle');
  const [downloadPercent, setDownloadPercent] = useState<number | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  // R54 Task 8: view-once ephemeral viewer state
  const [viewOnceOpened, setViewOnceOpened] = useState(() => Boolean(message.viewOnceOpenedAt));
  const [viewOnceBusy, setViewOnceBusy] = useState(false);
  const [viewOnceModal, setViewOnceModal] = useState<{
    url: string;
    mimeType: string;
    fileName: string;
    isImage: boolean;
    isVideo: boolean;
  } | null>(null);
  useEffect(() => {
    if (message.viewOnceOpenedAt) setViewOnceOpened(true);
  }, [message.viewOnceOpenedAt]);
  const downloadDoneTimerRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const pressStartRef = useRef<{ t: number; target: Element | null } | null>(null);
  const touchOriginRef = useRef<{ x: number; y: number } | null>(null);
  const pinchStartDistRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);

  const meta = message.attachment?.decryptedMeta || recoveredMeta || undefined;
  const fallbackFileNameFromCaption = useMemo(() => {
    const candidateText = message.plaintext || message.recoveredPlaintext || '';
    if (candidateText.startsWith('Shared file: ')) {
      return candidateText.slice('Shared file: '.length).trim() || null;
    }
    return null;
  }, [message.plaintext, message.recoveredPlaintext]);
  const displayFileName = meta?.fileName || fallbackFileNameFromCaption || 'Encrypted file';
  const isImage =
    message.attachment?.mimeCategory === 'image' ||
    classifyMediaCategory(meta?.mimeType, meta?.ext, message.attachment?.mimeCategory) === 'image';
  const isVideo =
    !isImage &&
    classifyMediaCategory(meta?.mimeType, meta?.ext, message.attachment?.mimeCategory) === 'video';

  // Round 39: stickers are drawn without a bubble (Telegram style)
  const parsedSticker = !message.deletedForEveryone && !message.attachment ? parseStickerText(message.plaintext) : null;
  const notoSticker = parsedSticker?.kind === 'noto' ? parsedSticker : null;
  // Round 40: imported-pack sticker sent by reference (fallback when uploads are off)
  const refSticker = parsedSticker?.kind === 'pack' ? parsedSticker : null;
  const isCustomSticker = Boolean(message.attachment && !message.deletedForEveryone && meta?.sticker && isImage);
  // Round 40 (hybrid): encrypted sticker image that also names its pack
  const customPackRef = isCustomSticker ? parseStickerPackRef(meta?.stickerPack) : null;
  const isSticker = Boolean(parsedSticker) || isCustomSticker;

  const canReact =
    Boolean(onReact) &&
    !message.deletedForEveryone &&
    message.deliveryState !== 'sending' &&
    message.deliveryState !== 'failed';

  const aggregatedReactions = useMemo(() => {
    const map = new Map<string, { emoji: string; count: number; reactedByMe: boolean }>();
    for (const item of message.reactions || []) {
      const existing = map.get(item.emoji);
      if (existing) {
        existing.count += 1;
        if (currentUserId && item.userId === currentUserId) {
          existing.reactedByMe = true;
        }
      } else {
        map.set(item.emoji, {
          emoji: item.emoji,
          count: 1,
          reactedByMe: Boolean(currentUserId && item.userId === currentUserId),
        });
      }
    }
    return Array.from(map.values());
  }, [message.reactions, currentUserId]);

  const myActiveReaction = useMemo(
    () => (currentUserId ? (message.reactions || []).find((r) => r.userId === currentUserId)?.emoji || null : null),
    [message.reactions, currentUserId]
  );

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    touchOriginRef.current = null;
    pressStartRef.current = null;
  };

  useEffect(
    () => () => {
      clearLongPress();
      if (downloadDoneTimerRef.current !== null) {
        window.clearTimeout(downloadDoneTimerRef.current);
      }
    },
    []
  );


  const triggerHaptic = (style: 'light' | 'medium' = 'light') => {
    haptic(style);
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
    lastTouchAtRef.current = Date.now();
    beginSwipeTracking(e);
    if (message.deliveryState === 'sending') return;
    if (e.touches.length === 2) {
      clearLongPress();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStartDistRef.current = Math.hypot(dx, dy);
      return;
    }
    if (e.touches.length !== 1) return;
    pinchStartDistRef.current = null;
    longPressTriggeredRef.current = false;
    // R42 root cause of "long-press does nothing in the APK": clearLongPress() used to run AFTER the
    // origin was stored and wiped it, so the very first touchmove (finger jitter, always present on a
    // real phone) cancelled the hold. Chrome / the PWA hid this through its native `contextmenu`
    // event; Android WebView doesn't send one, so the sheet never opened there.
    clearLongPress();
    const touch = e.touches[0];
    touchOriginRef.current = { x: touch.clientX, y: touch.clientY };
    tapStartRef.current = { x: touch.clientX, y: touch.clientY, t: Date.now() };
    const pressTarget = e.target as Element | null;
    pressStartRef.current = { t: Date.now(), target: pressTarget };
    // R42: 380 ms (was 420). Android's own long-press timeout is 400 ms (Android 12+) / 500 ms: inside the
    // APK's WebView the native long-press (text selection / drag / WebView context menu) used to win that
    // race and send `touchcancel` first, so the sheet never opened. Firing just before it fixes that, and
    // `handleTouchCancel` below still opens the sheet if the platform cancels the touch late in a hold.
    longPressTimerRef.current = window.setTimeout(() => fireLongPress(pressTarget), LONG_PRESS_MS);
  };

  /** Opens the long-press sheet once per hold (timer, late touchcancel and contextmenu all funnel here). */
  const fireLongPress = (pressTarget: Element | null) => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    pressStartRef.current = null;
    if (swipeRef.current?.axis === 'h' || longPressTriggeredRef.current) return;
    swipeRef.current = null;
    longPressTriggeredRef.current = true;
    triggerHaptic();
    // the finger lifts after this -> the tap must not also open the photo / follow a link
    suppressClickUntilRef.current = Date.now() + 700;
    // Android WebView may have started selecting a word under the finger: never leave it selected.
    try {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && bubbleRef.current?.contains(sel.anchorNode)) sel.removeAllRanges();
    } catch {
      /* ignore */
    }
    openActionSheet(pressTarget);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (trackSwipeMove(e)) return;
    if (e.touches.length === 2 && pinchStartDistRef.current !== null && canReact) {
      clearLongPress();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      if (Math.abs(dist - pinchStartDistRef.current) > 12) {
        pinchStartDistRef.current = null;
        triggerHaptic();
        openActionSheet(e.target as Element | null);
      }
      return;
    }
    if (!touchOriginRef.current || e.touches.length !== 1) {
      clearLongPress();
      return;
    }
    const touch = e.touches[0];
    const dx = touch.clientX - touchOriginRef.current.x;
    const dy = touch.clientY - touchOriginRef.current.y;
    if (Math.hypot(dx, dy) > 10) {
      clearLongPress();
    }
  };

  const DOUBLE_TAP_SKIP = 'button, a[href], input, textarea, audio, video, [data-media-box], [data-media-album], [role="button"]';
  const handleTouchEnd = (e: React.TouchEvent) => {
    const s = swipeRef.current;
    const wasSwipe = Boolean(s && s.axis === 'h');
    if (s && findTouchById(e.changedTouches, s.touchId)) {
      finishSwipe(true);
    }
    pinchStartDistRef.current = null;
    clearLongPress();
    // Double-tap -> ❤️ (Telegram / Instagram). Taps on buttons, links, photos and players keep their own job.
    const start = tapStartRef.current;
    tapStartRef.current = null;
    const touch = e.changedTouches[0];
    if (!start || !touch || wasSwipe || longPressTriggeredRef.current || e.touches.length > 0) return;
    const now = Date.now();
    const moved = Math.hypot(touch.clientX - start.x, touch.clientY - start.y);
    if (now - start.t > 280 || moved > 12) {
      lastTapRef.current = null;
      return;
    }
    const target = e.target as Element | null;
    if (target && typeof target.closest === 'function' && target.closest(DOUBLE_TAP_SKIP)) {
      lastTapRef.current = null;
      return;
    }
    const prev = lastTapRef.current;
    if (prev && now - prev.t < 320 && Math.hypot(touch.clientX - prev.x, touch.clientY - prev.y) < 36) {
      lastTapRef.current = null;
      if (!canReact || !onReact) return;
      e.preventDefault(); // no zoom / synthetic click
      triggerHaptic();
      if (myActiveReaction !== '❤️') setHeartBurst((n) => n + 1);
      onReact(message, '❤️'); // a second double-tap removes it again (same as Telegram)
      return;
    }
    lastTapRef.current = { x: touch.clientX, y: touch.clientY, t: now };
  };

  const handleTouchCancel = () => {
    // R42 (APK): Android WebView cancels the touch when its native long-press gesture starts (~400 ms).
    // A still finger that was held that long *is* a long-press -> open the sheet instead of dropping it.
    const press = pressStartRef.current;
    const pending = longPressTimerRef.current !== null;
    const horizontal = swipeRef.current?.axis === 'h';
    finishSwipe(false);
    pinchStartDistRef.current = null;
    if (pending && press && !horizontal && touchOriginRef.current && Date.now() - press.t >= LONG_PRESS_CANCEL_MIN_MS) {
      fireLongPress(press.target);
      clearLongPress();
      return;
    }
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
    setActionMenu(null);
    onReply(message);
  };

  /** Album tiles carry data-album-msg-id -> actions (reply / forward / save / delete) apply to that item. */
  const albumTargetFrom = (el: Element | null): string | undefined => {
    if (!el || typeof el.closest !== 'function') return undefined;
    const tile = el.closest('[data-album-msg-id]') as HTMLElement | null;
    return tile?.dataset.albumMsgId || undefined;
  };

  const openActionSheet = (fromEl?: Element | null) => {
    if (message.deliveryState === 'sending') return;
    setActionMenu({ mode: 'sheet', anchor: bubbleRef.current, targetId: albumTargetFrom(fromEl || null) });
  };

  const openActionContext = (point: { x: number; y: number } | null, anchor: HTMLElement | null, fromEl?: Element | null) => {
    if (message.deliveryState === 'sending') return;
    setActionMenu({ mode: 'context', point, anchor, targetId: albumTargetFrom(fromEl || null) });
  };

  const handleBubbleContextMenu = (e: React.MouseEvent) => {
    if (message.deliveryState === 'sending') return;
    const target = e.target as Element | null;
    const touchish =
      lastPointerTypeRef.current === 'touch' ||
      lastPointerTypeRef.current === 'pen' ||
      longPressTriggeredRef.current ||
      Date.now() - lastTouchAtRef.current < 1200;
    if (touchish) {
      // Android WebView / Chrome fire `contextmenu` on long-press too: never show the browser menu,
      // the long-press sheet is (or is about to be) open.
      e.preventDefault();
      e.stopPropagation();
      if (!actionMenu && !longPressTriggeredRef.current) fireLongPress(target);
      clearLongPress();
      return;
    }
    // Mouse: keep the browser menu for links and for selected text (copy / search with the browser).
    if (target && typeof target.closest === 'function' && target.closest('a[href]')) return;
    const sel = typeof window !== 'undefined' ? window.getSelection() : null;
    if (sel && !sel.isCollapsed && sel.toString().trim() && bubbleRef.current?.contains(sel.anchorNode)) return;
    e.preventDefault();
    openActionContext({ x: e.clientX, y: e.clientY }, null, target);
  };

  // Auto-decrypt image previews locally (trying all candidate key pairs & purging corrupt cache if needed)
  useEffect(() => {
    let revokedUrl: string | null = null;
    let cancelled = false;

    async function loadPreview() {
      const privateCandidates = collectUniqueCandidateKeys(
        myPrivateKeyJwk,
        ...historicalPrivateKeys
      );
      const candidateKeys = collectUniqueCandidateKeys(
        peerPublicKeyJwk,
        message.senderPublicKey,
        isSelfChat ? myPublicKeyJwk : null,
        myPublicKeyJwk
      );
      if (
        !isImage ||
        !message.attachment ||
        message.isViewOnce ||
        message.attachment.isLargeLink ||
        message.deletedForEveryone ||
        privateCandidates.length === 0 ||
        candidateKeys.length === 0
      ) {
        setPreviewUrl(null);
        setPreviewStatus('idle');
        return;
      }
      try {
        // Already decrypted in this session (scrolling back, or opened in the viewer) -> instant.
        // Round 41: a file this device is sending / just sent shows its local copy (no download).
        const memHit = peekDecryptedAttachment(message.attachment.id) || peekLocalByClientId(message.clientId);
        if (memHit) {
          if (cancelled) return;
          const url = URL.createObjectURL(memHit.blob);
          revokedUrl = url;
          setPreviewUrl(url);
          setPreviewStatus('ready');
          return;
        }
        // Round 41: a local-only attachment (still uploading) has nothing on the server to fetch;
        // its preview comes from the pinned local copy above. Never hit the network for it.
        if (message.attachment.id.startsWith('local-') || message.id.startsWith('temp-')) {
          setPreviewStatus('loading');
          return;
        }
        setPreviewStatus('loading');
        setPreviewError(null);
        let activeMeta = meta;
        if (!activeMeta) {
          for (const priv of privateCandidates) {
            for (const pub of candidateKeys) {
              try {
                const metaStr = await decryptTextFromPeer(
                  message.attachment.encryptedMeta,
                  message.attachment.encryptedMetaIv,
                  priv,
                  pub
                );
                activeMeta = JSON.parse(metaStr) as EncryptedAttachmentMeta;
                if (!cancelled) setRecoveredMeta(activeMeta);
                break;
              } catch {
                // Try next key pair
              }
            }
            if (activeMeta) break;
          }
        }

        const tryDecryptBuf = async (buf: ArrayBuffer): Promise<Blob | null> => {
          for (const priv of privateCandidates) {
            for (const pub of candidateKeys) {
              try {
                return await decryptFileToBlobAuto(
                  buf,
                  activeMeta?.mimeType || 'image/jpeg',
                  priv,
                  pub
                );
              } catch {
                // Try next candidate key pair
              }
            }
          }
          return null;
        };

        const uid = currentUserId || '';
        let encBuf = uid
          ? await getCachedEncryptedMediaBuffer(uid, message.attachment.id)
          : null;
        let fromCache = Boolean(encBuf);
        let previewDownloaded = false;

        if (encBuf && message.attachment.sha256Ciphertext) {
          const hex = await computeSha256Hex(encBuf);
          if (hex !== message.attachment.sha256Ciphertext.toLowerCase()) {
            encBuf = null;
            fromCache = false;
            if (uid) void removeCachedEncryptedMediaBuffer(uid, message.attachment.id);
          }
        }

        let decryptedBlob: Blob | null = encBuf ? await tryDecryptBuf(encBuf) : null;

        if (!decryptedBlob && fromCache && uid) {
          void removeCachedEncryptedMediaBuffer(uid, message.attachment.id);
          encBuf = null;
        }

        if (!encBuf) {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            setPreviewUrl(null);
            setPreviewStatus('failed');
            setPreviewError("You're offline and this photo isn't saved on this device yet.");
            return;
          }
          encBuf = await apiDownloadBufferWithProgress(
            `/attachments/${message.attachment.id}/download`
          );
          previewDownloaded = true;
          decryptedBlob = await tryDecryptBuf(encBuf);
          if (decryptedBlob && uid) {
            const prefs = await getOfflineCachePrefs(uid);
            if (prefs.offlineAccessEnabled && prefs.autoCacheImages) {
              void cacheEncryptedMediaBuffer({
                userId: uid,
                attachmentId: message.attachment.id,
                conversationId: message.conversationId,
                category: 'image',
                buffer: encBuf,
              });
            }
          }
        }

        if (cancelled) return;
        if (!decryptedBlob) {
          setPreviewStatus('failed');
          setPreviewError("This device's key can't open this photo.");
          return;
        }
        // Round 36: keep the photo on this device; the cloud copy is removed once everyone has it.
        void afterMediaDecrypted({
          userId: uid,
          attachment: message.attachment,
          conversationId: message.conversationId,
          buffer: encBuf,
          mimeType: activeMeta?.mimeType || 'image/jpeg',
          ext: activeMeta?.ext,
          fromCache: !previewDownloaded,
        });
        rememberDecryptedAttachment(message.attachment.id, { blob: decryptedBlob, meta: activeMeta });
        const url = URL.createObjectURL(decryptedBlob);
        revokedUrl = url;
        setPreviewUrl(url);
        setPreviewStatus('ready');
      } catch (err) {
        if (!cancelled) {
          setPreviewUrl(null);
          setPreviewStatus('failed');
          setPreviewError(attachmentErrorText(err));
        }
      }
    }

    void loadPreview();
    return () => {
      cancelled = true;
      if (revokedUrl) URL.revokeObjectURL(revokedUrl);
    };
  }, [
    currentUserId,
    historicalPrivateKeys,
    isImage,
    isSelfChat,
    message.attachment,
    message.conversationId,
    message.deletedForEveryone,
    message.senderPublicKey,
    meta,
    myPrivateKeyJwk,
    myPublicKeyJwk,
    peerPublicKeyJwk,
  ]);

  const handleDownloadAttachment = async () => {
    if (!message.attachment || message.deletedForEveryone) return;
    if (downloadState === 'downloading' || downloadState === 'decrypting') return;

    const privateCandidates = collectUniqueCandidateKeys(
      myPrivateKeyJwk,
      ...historicalPrivateKeys
    );
    const candidateKeys = collectUniqueCandidateKeys(
      peerPublicKeyJwk,
      message.senderPublicKey,
      isSelfChat ? myPublicKeyJwk : null,
      myPublicKeyJwk
    );

    if (privateCandidates.length === 0 || candidateKeys.length === 0) {
      const keyErr = 'Encryption keys not ready on this device. Unlock or restore your backup key first.';
      setDownloadState('error');
      setDownloadError(keyErr);
      onDownloadError?.(keyErr);
      return;
    }

    if (downloadDoneTimerRef.current !== null) {
      window.clearTimeout(downloadDoneTimerRef.current);
      downloadDoneTimerRef.current = null;
    }

    setDownloadError(null);
    setDownloadPercent(0);
    setDownloadState('downloading');

    try {
      let resolvedMeta = meta;
      if (!resolvedMeta) {
        for (const priv of privateCandidates) {
          for (const pub of candidateKeys) {
            try {
              const metaStr = await decryptTextFromPeer(
                message.attachment.encryptedMeta,
                message.attachment.encryptedMetaIv,
                priv,
                pub
              );
              resolvedMeta = JSON.parse(metaStr) as EncryptedAttachmentMeta;
              setRecoveredMeta(resolvedMeta);
              break;
            } catch {
              // Try next candidate key pair
            }
          }
          if (resolvedMeta) break;
        }
      }

      const tryDecryptBuf = async (
        buf: ArrayBuffer
      ): Promise<{ blob: Blob | null; lastErr: unknown }> => {
        let lastErr: unknown = null;
        for (const priv of privateCandidates) {
          for (const pub of candidateKeys) {
            try {
              const blob = await decryptFileToBlobAuto(
                buf,
                resolvedMeta?.mimeType || 'application/octet-stream',
                priv,
                pub
              );
              return { blob, lastErr: null };
            } catch (err) {
              lastErr = err;
            }
          }
        }
        return { blob: null, lastErr };
      };

      const uid = currentUserId || '';
      const expectedSha = message.attachment.sha256Ciphertext?.toLowerCase() || null;

      let encBuf = uid
        ? await getCachedEncryptedMediaBuffer(uid, message.attachment.id)
        : null;
      let fromCache = Boolean(encBuf);

      if (encBuf && expectedSha) {
        const cacheSha = await computeSha256Hex(encBuf);
        if (cacheSha !== expectedSha) {
          encBuf = null;
          fromCache = false;
          if (uid) await removeCachedEncryptedMediaBuffer(uid, message.attachment.id);
        }
      }

      let decryptedBlob: Blob | null = null;
      let lastDecryptErr: unknown = null;

      if (encBuf) {
        setDownloadPercent(100);
        setDownloadState('decrypting');
        const attempt = await tryDecryptBuf(encBuf);
        decryptedBlob = attempt.blob;
        lastDecryptErr = attempt.lastErr;
        // If cached bytes couldn't decrypt (corrupt cache), purge and re-fetch fresh from server
        if (!decryptedBlob && fromCache) {
          if (uid) await removeCachedEncryptedMediaBuffer(uid, message.attachment.id);
          encBuf = null;
          fromCache = false;
          if (typeof navigator === 'undefined' || navigator.onLine !== false) {
            setDownloadPercent(0);
            setDownloadState('downloading');
          }
        }
      }

      if (!decryptedBlob && !encBuf) {
        encBuf = await apiDownloadBufferWithProgress(
          `/attachments/${message.attachment.id}/download`,
          (info) => {
            setDownloadPercent(info.percent);
          }
        );

        if (expectedSha) {
          const downloadedSha = await computeSha256Hex(encBuf);
          if (downloadedSha !== expectedSha) {
            throw new Error('Encrypted file integrity check failed (SHA-256 mismatch). Tap to retry.');
          }
        }

        setDownloadState('decrypting');
        const attempt = await tryDecryptBuf(encBuf);
        decryptedBlob = attempt.blob;
        lastDecryptErr = attempt.lastErr;

        if (decryptedBlob && uid) {
          const prefs = await getOfflineCachePrefs(uid);
          const category = classifyMediaCategory(
            resolvedMeta?.mimeType,
            resolvedMeta?.ext,
            message.attachment.mimeCategory
          );
          const shouldCache =
            prefs.offlineAccessEnabled &&
            ((category === 'image' && prefs.autoCacheImages) ||
              (category === 'video' && prefs.autoCacheVideos) ||
              ((category === 'document' || category === 'other') && prefs.autoCacheAttachments));
          if (shouldCache) {
            void cacheEncryptedMediaBuffer({
              userId: uid,
              attachmentId: message.attachment.id,
              conversationId: message.conversationId,
              category,
              buffer: encBuf,
            });
          }
        }
      }

      if (!decryptedBlob) {
        throw lastDecryptErr instanceof Error || lastDecryptErr instanceof DOMException
          ? lastDecryptErr
          : new Error('Unable to decrypt file with this device key.');
      }

      // Round 36: photos/videos stay on this device; the cloud copy is removed once everyone has it.
      void afterMediaDecrypted({
        userId: uid,
        attachment: message.attachment,
        conversationId: message.conversationId,
        buffer: encBuf,
        mimeType: resolvedMeta?.mimeType,
        ext: resolvedMeta?.ext,
        fromCache,
      });

      const exactFileName = sanitizePreserveFileName(
        resolvedMeta?.fileName || fallbackFileNameFromCaption,
        message.attachment.id,
        resolvedMeta?.mimeType,
        resolvedMeta?.ext,
        message.attachment.mimeCategory
      );

      triggerBlobDownload(decryptedBlob, exactFileName);

      setDownloadPercent(100);
      setDownloadState('done');
      downloadDoneTimerRef.current = window.setTimeout(() => {
        setDownloadState('idle');
        setDownloadPercent(null);
      }, 2800);
    } catch (err) {
      const msg = formatAttachmentDecryptError(err);
      setDownloadState('error');
      setDownloadPercent(null);
      setDownloadError(msg);
      onDownloadError?.(msg);
    }
  };

  const copyPayload = message.deletedForEveryone
    ? ''
    : parsedSticker
      ? parsedSticker.char
    : message.attachment
      ? `${displayFileName}${message.plaintext ? `\n${message.plaintext}` : ''}`
      : message.plaintext || '';

  const isPendingSend = message.deliveryState === 'sending';
  // Round 41: background upload of this bubble (null when not uploading from this device)
  const uploadView = useOutgoingView(isMine ? message.clientId : null);
  const isQueuedSend = message.deliveryState === 'queued';
  const isFailedSend = message.deliveryState === 'failed';

  // ============================== Round 37: media + action menu helpers ==============================
  const isViewOnceMsg = Boolean(message.isViewOnce && message.attachment && !message.deletedForEveryone);
  const isLargeFileLink = Boolean(
    !isViewOnceMsg &&
      message.attachment?.isLargeLink &&
      message.attachment?.downloadToken &&
      !message.deletedForEveryone
  );
  const isVisualMedia =
    Boolean(message.attachment) &&
    !message.deletedForEveryone &&
    !isViewOnceMsg &&
    !isLargeFileLink &&
    (isImage || isVideo);
  const isAutoCaption = (text: string) => !text.trim() || /^Shared file: /.test(text);
  const hasRealCaption = isVisualMedia && !isAutoCaption(message.plaintext || '');
  // Photos / videos never show the automatic "Shared file: name" text (Telegram shows no caption).
  const bodyText = isSticker
    ? ''
    : isVisualMedia
      ? (hasRealCaption ? message.plaintext || '' : '')
      : message.attachment && !message.deletedForEveryone && isAutoCaption(message.plaintext || '')
        ? '' // Round 41: the file card already shows the name; no "Shared file: x" line under it.
        : message.plaintext || '';
  // Round 41: highlight @mentions of this group's members (the text itself stays plain).
  let mentionCtx: MentionContext | undefined;
  if (bodyText.includes('@') && isGroupConversationId(message.conversationId)) {
    const g = getGroupInfo(message.conversationId);
    if (g) {
      mentionCtx = {
        usernames: new Set(g.members.map((m) => m.username.toLowerCase())),
        selfUsername: g.members.find((m) => m.id === currentUserId)?.username || null,
      };
    }
  }
  const albumList = isVisualMedia && albumMessages && albumMessages.length > 1 ? albumMessages : null;
  const mediaKeyCtx = {
    currentUserId: currentUserId || '',
    myPrivateKeyJwk,
    myPublicKeyJwk,
    historicalPrivateKeys,
    peerPublicKeyJwk,
  };
  const mediaInfo = readMediaInfo(meta);

  const reactorNames = (emoji: string): string =>
    (message.reactions || [])
      .filter((r) => r.emoji === emoji)
      .map((r) => (r.userId === currentUserId ? 'You' : resolveUserName?.(r.userId) || 'Member'))
      .join(', ');

  const closeActionMenu = () => setActionMenu(null);

  const menuTarget: EncryptedMessage =
    (actionMenu?.targetId && albumMessages?.find((m) => m.id === actionMenu.targetId)) || message;

  const saveAttachment = async (target: EncryptedMessage) => {
    if (!target.attachment || target.deletedForEveryone) return;
    const tMeta = target.attachment.decryptedMeta || (target.id === message.id ? meta : undefined);
    const cat = classifyMediaCategory(tMeta?.mimeType, tMeta?.ext, target.attachment.mimeCategory);
    if (target.id === message.id && cat !== 'image' && cat !== 'video') {
      void handleDownloadAttachment(); // documents keep their progress bar
      return;
    }
    setMediaSaving(true);
    try {
      const res = await fetchDecryptedAttachment(target, mediaKeyCtx);
      const m = res.meta || tMeta;
      triggerBlobDownload(
        res.blob,
        sanitizePreserveFileName(m?.fileName, target.attachment.id, m?.mimeType, m?.ext, target.attachment.mimeCategory)
      );
    } catch (err) {
      onDownloadError?.(attachmentErrorText(err));
    } finally {
      setMediaSaving(false);
    }
  };

  const buildMenuActions = (t: EncryptedMessage): MessageMenuAction[] => {
    const list: MessageMenuAction[] = [];
    // Round 41: a message still being sent (temp id) has no server copy yet: no reply / save / delete
    // for everyone until it lands (Delete for me cancels the send).
    const tFailed = t.deliveryState === 'failed' || t.id.startsWith('temp-');
    const tMeta = t.attachment?.decryptedMeta || (t.id === message.id ? meta : undefined);
    const tCat = t.attachment ? classifyMediaCategory(tMeta?.mimeType, tMeta?.ext, t.attachment.mimeCategory) : null;
    const tVisual = tCat === 'image' || tCat === 'video';
    const iconCls = 'w-[18px] h-[18px]';
    if (!disableReply && !t.deletedForEveryone && !tFailed) {
      list.push({ key: 'reply', label: 'Reply', icon: <Reply className={iconCls} />, onSelect: () => onReply(t) });
    }
    const tSticker = Boolean(parseStickerText(t.plaintext)) || Boolean(tMeta?.sticker);
    if (!t.deletedForEveryone && !t.isDecrypting && !tFailed && !tSticker) {
      const text = t.plaintext || '';
      const payload = t.attachment
        ? tVisual
          ? isAutoCaption(text)
            ? ''
            : text
          : t.id === message.id
            ? copyPayload
            : `${tMeta?.fileName || 'File'}${text ? `\n${text}` : ''}`
        : text;
      if (payload) {
        list.push({ key: 'copy', label: 'Copy', icon: <Copy className={iconCls} />, onSelect: () => onCopy(payload) });
      }
      // Translate row (after Copy, before delete rows)
      const isNonTranslatableMedia =
        tSticker ||
        /^audio\//i.test(tMeta?.mimeType || '') ||
        (Boolean(t.attachment) && !tVisual && !t.plaintext?.trim()) ||
        (tCat === 'image' && /gif/i.test(tMeta?.mimeType || '') && isAutoCaption(text));
      const translatableText =
        !isNonTranslatableMedia &&
        !isAutoCaption(text) &&
        (t.messageType === 'text' || Boolean(text.trim()))
          ? text.trim()
          : '';
      if (
        onTranslate &&
        showTranslateButton &&
        translatableText.length > 0 &&
        translatableText.length <= 4000
      ) {
        const msgTranslation = t.id === message.id ? translated : null;
        const showingTranslation = Boolean(msgTranslation && !msgTranslation.showOriginal && !msgTranslation.error);
        if (showingTranslation && onToggleOriginal) {
          list.push({
            key: 'translate-hide',
            label: 'Hide Translation',
            icon: <Languages className={iconCls} />,
            onSelect: () => onToggleOriginal(t.id),
          });
        } else {
          const detected = detectMessageLanguageCached(t.id, translatableText);
          const sameAsTarget = detected !== null && detected.code === translateTargetCode;
          const excluded =
            detected !== null &&
            Array.isArray(doNotTranslateCodes) &&
            doNotTranslateCodes.includes(detected.code);
          if (!sameAsTarget && !excluded) {
            list.push({
              key: 'translate',
              label: 'Translate',
              icon: <Languages className={iconCls} />,
              onSelect: () => onTranslate(t),
            });
          }
        }
      }
    }
    if (onForward && canForwardMessage(t)) {
      list.push({ key: 'forward', label: 'Forward', icon: <Forward className={iconCls} />, onSelect: () => onForward(t) });
    }
    if (
      !disableEdit &&
      isMine &&
      !t.deletedForEveryone &&
      t.messageType === 'text' &&
      !tFailed &&
      !tSticker &&
      !(t.forwardHops ?? 0)
    ) {
      list.push({ key: 'edit', label: 'Edit', icon: <Edit3 className={iconCls} />, onSelect: () => onEdit(t) });
    }
    if (t.attachment && !t.deletedForEveryone && !tFailed && !t.isViewOnce) {
      list.push({
        key: 'save',
        label: tVisual ? 'Save to device' : 'Download',
        icon: <Download className={iconCls} />,
        onSelect: () => void saveAttachment(t),
      });
    }
    if (!disableDelete) {
      list.push({
        key: 'delete-me',
        label: 'Delete for me',
        icon: <Trash2 className={iconCls} />,
        onSelect: () => onDeleteForMe(t),
      });
    }
    if (!disableDelete && !disableDeleteForEveryone && !t.deletedForEveryone && !tFailed) {
      list.push({
        key: 'delete-all',
        label: 'Delete for everyone',
        icon: <Trash2 className={iconCls} />,
        onSelect: () => onDeleteForEveryone(t),
        destructive: true,
      });
    }
    return list;
  };

  const menuStatusLine =
    isMine && !menuTarget.deletedForEveryone && menuTarget.deliveryState !== 'failed' && !isSelfChat ? (
      <div className="px-3.5 py-2 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-2 text-[12px] text-slate-500 dark:text-slate-400">
        <span className="inline-flex items-center gap-1.5 font-medium">
          {menuTarget.readAt ? (
            <>
              <CheckCheck className="w-4 h-4 text-sky-500" />
              <span className="text-sky-600 dark:text-sky-400">Read</span>
            </>
          ) : menuTarget.deliveredAt ? (
            <>
              <CheckCheck className="w-4 h-4" />
              <span>Delivered</span>
            </>
          ) : (
            <>
              <Check className="w-4 h-4" />
              <span>Sent</span>
            </>
          )}
        </span>
        <span className="font-mono text-[11px]">
          {formatChatTimestamp(menuTarget.readAt || menuTarget.deliveredAt || menuTarget.createdAt)}
        </span>
      </div>
    ) : null;

  /** Time + ticks. `onMedia` = white pill drawn over a photo / video (WhatsApp / Telegram). */
  const renderFooter = (onMedia: boolean) => {
    const muted = onMedia ? 'text-white' : 'text-slate-500 dark:text-slate-300';
    return (
      <div
        className={
          onMedia
            ? 'inline-flex items-center gap-1 px-1.5 py-[1px] rounded-full bg-black/45 backdrop-blur-sm text-[11px] text-white select-none'
            : `mt-1 flex items-center justify-end gap-1.5 text-[11px] text-slate-500 dark:text-slate-300/80 select-none ${
                isVisualMedia ? 'px-2 pb-0.5' : ''
              }`
        }
      >
        {message.expiresAt && !message.deletedForEveryone && (
          <span title={`Disappears at ${new Date(message.expiresAt).toLocaleString()}`}>
            <Timer className={`w-3 h-3 ${onMedia ? 'text-white' : 'text-[#00A884]'}`} />
          </span>
        )}
        {message.editedAt && !message.deletedForEveryone && <span>edited</span>}
        {isQueuedSend && (
          <span className={onMedia ? 'text-amber-200 font-medium' : 'text-amber-600 dark:text-amber-300 font-medium'}>
            queued offline
          </span>
        )}
        <span className="font-mono">{formatChatTimestamp(message.createdAt)}</span>
        {isMine && !message.deletedForEveryone && (
          <span
            title={
              isFailedSend
                ? 'Failed to send'
                : isQueuedSend
                  ? 'Queued offline — sends automatically on reconnect'
                  : isPendingSend
                    ? 'Sending...'
                    : isSelfChat
                      ? 'Saved'
                      : message.readAt
                        ? `Read · ${formatChatTimestamp(message.readAt)}`
                        : message.deliveredAt
                          ? `Delivered · ${formatChatTimestamp(message.deliveredAt)}`
                          : 'Sent'
            }
            className={`inline-flex items-center gap-1 ${onMedia ? 'pointer-events-auto' : ''}`}
          >
            {isFailedSend ? (
              <>
                <AlertCircle className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
                {onRetry && (
                  <button
                    type="button"
                    onClick={() => onRetry(message)}
                    className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-red-600 dark:text-red-300 hover:underline ml-0.5"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Retry
                  </button>
                )}
              </>
            ) : isPendingSend || isQueuedSend ? (
              <Clock className={`w-3.5 h-3.5 ${isQueuedSend ? 'text-amber-500' : `${muted} animate-pulse`}`} />
            ) : isSelfChat ? (
              <Check className={`w-3.5 h-3.5 ${onMedia ? 'text-white' : 'text-[#00A884] dark:text-emerald-300'}`} />
            ) : message.readAt ? (
              <CheckCheck className={`w-3.5 h-3.5 ${onMedia ? 'text-sky-300' : 'text-sky-600 dark:text-sky-400'}`} />
            ) : message.deliveredAt ? (
              <CheckCheck className={`w-3.5 h-3.5 ${muted}`} />
            ) : (
              <Check className={`w-3.5 h-3.5 ${muted}`} />
            )}
          </span>
        )}
      </div>
    );
  };

  /** One photo or video: sized box, blur preview -> decrypted photo fades in, play badge for videos. */
  const renderSingleMedia = () => {
    const box = computeMediaBox(mediaInfo.w || naturalSize?.w, mediaInfo.h || naturalSize?.h);
    const showPhoto = isImage && previewUrl;
    const label = isVideo ? `Play ${displayFileName}` : `Open ${displayFileName}`;
    const layers = (
      <>
        {mediaInfo.thumb && (
          <img
            src={mediaInfo.thumb}
            alt=""
            aria-hidden="true"
            draggable={false}
            className={`absolute inset-0 w-full h-full object-cover ${isVideo ? '' : 'scale-110 blur-md'} transition-opacity duration-300 ${
              showPhoto && imageLoaded ? 'opacity-0' : 'opacity-100'
            }`}
          />
        )}
        {isVideo && !mediaInfo.thumb && (
          <span className="absolute inset-0 bg-gradient-to-br from-slate-700 via-slate-800 to-black" />
        )}
        {showPhoto && (
          <img
            src={previewUrl}
            alt={displayFileName}
            referrerPolicy="no-referrer"
            draggable={false}
            onLoad={(e) => {
              setImageLoaded(true);
              const el = e.currentTarget;
              if (!mediaInfo.w && el.naturalWidth && el.naturalHeight) {
                setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
              }
            }}
            className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-300 ${
              imageLoaded ? 'opacity-100' : 'opacity-0'
            }`}
          />
        )}
      </>
    );
    return (
      <div
        className="relative overflow-hidden rounded-[14px] bg-black/[0.06] dark:bg-white/[0.06]"
        style={{ width: box.w, maxWidth: '100%', aspectRatio: `${box.w} / ${box.h}` }}
        data-no-dblclick-reply="true"
        data-media-box="true"
      >
        {onOpenMedia && (isVideo || showPhoto) ? (
          <button
            type="button"
            onClick={() => onOpenMedia(message.id)}
            aria-label={label}
            className="absolute inset-0 block w-full h-full p-0 m-0 border-0 bg-transparent cursor-zoom-in"
          >
            {layers}
          </button>
        ) : (
          layers
        )}
        {isImage && !showPhoto && previewStatus !== 'failed' && !uploadView && (
          <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="w-11 h-11 rounded-full bg-black/40 backdrop-blur-sm flex items-center justify-center">
              <Loader2 className="w-5 h-5 text-white animate-spin" />
            </span>
          </span>
        )}
        {isImage && !showPhoto && previewStatus === 'failed' && (
          <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 px-4 text-center bg-black/25 pointer-events-none">
            <AlertCircle className="w-5 h-5 text-white" />
            <span className="text-[11.5px] font-medium text-white leading-snug drop-shadow">
              {previewError || 'Photo unavailable on this device.'}
            </span>
          </span>
        )}
        {uploadView && (
          <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <UploadProgressRing clientId={message.clientId} size={52} />
          </span>
        )}
        {isVideo && !uploadView && (
          <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="w-14 h-14 rounded-full bg-black/45 backdrop-blur-sm border border-white/25 flex items-center justify-center shadow-lg">
              <Play className="w-6 h-6 fill-white text-white ml-0.5" />
            </span>
          </span>
        )}
        {isVideo && (
          <span className="absolute left-2 top-2 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-black/50 text-white text-[11px] font-medium tabular-nums pointer-events-none">
            <Video className="w-3 h-3" />
            {mediaInfo.dur ? `${formatMediaDuration(mediaInfo.dur)} · ` : ''}
            {formatFileSize(meta?.fileSize || message.attachment?.fileSizeBytes || 0)}
          </span>
        )}
        {(mediaSaving || downloadState === 'downloading' || downloadState === 'decrypting') && (
          <span className="absolute left-2 bottom-2 w-8 h-8 rounded-full bg-black/55 flex items-center justify-center pointer-events-none">
            <Loader2 className="w-4 h-4 text-white animate-spin" />
          </span>
        )}
        {!hasRealCaption && (
          <div className="absolute bottom-1.5 right-1.5 pointer-events-none">{renderFooter(true)}</div>
        )}
      </div>
    );
  };

  if (
    message.decryptionError &&
    !message.deletedForEveryone &&
    !message.plaintext &&
    !message.attachment?.decryptedMeta
  ) {
    return null;
  }

  return (
    <div
      ref={rowRef}
      data-message-id={message.id}
      data-no-tab-swipe="true"
      className={`group relative flex w-full ${isMine ? 'justify-end' : 'justify-start'} ${
        aggregatedReactions.length > 0 ? 'mb-3.5' : 'mb-1.5'
      }`}
      onPointerDown={handleRowPointerDown}
      onMouseDown={handleRowMouseDown}
      onDoubleClick={handleRowDoubleClick}
    >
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

      {groupAvatar && !isMine && (
        <div className="w-[34px] shrink-0 self-end mr-1" data-group-avatar-slot="true">
          {groupAvatar.show && (
            <button
              type="button"
              data-group-avatar="true"
              aria-label={`Open ${groupAvatar.name}'s profile`}
              title={groupAvatar.name}
              className="block rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[#00A884] active:scale-95 transition-transform"
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onGroupAvatarClick?.();
              }}
            >
              <Avatar src={groupAvatar.src} name={groupAvatar.name} size="xs" />
            </button>
          )}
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
        onContextMenu={handleBubbleContextMenu}
        className={
          isSticker
            ? `relative max-w-[85%] sm:max-w-[70%] p-0 rounded-[20px] transition-all [@media(pointer:coarse)]:select-none [-webkit-touch-callout:none] text-slate-900 dark:text-slate-100 ${
                isSearchFocused ? 'ring-2 ring-amber-400 dark:ring-amber-300' : ''
              } ${isFailedSend ? 'ring-2 ring-red-400 dark:ring-red-500/80' : ''}`
            : `relative max-w-[85%] sm:max-w-[70%] rounded-[20px] ${
          isVisualMedia ? 'p-[3px]' : 'px-3.5 py-2'
        } shadow-xs border transition-all [@media(pointer:coarse)]:select-none [-webkit-touch-callout:none] ${
          isSearchFocused
            ? 'ring-2 ring-amber-400 dark:ring-amber-300 shadow-md'
            : ''
        } ${
          isMine
            ? 'bg-[#D9FDD3] dark:bg-[#144D37] border-[#c2ecc0] dark:border-[#1E6A4C]/80 text-slate-900 dark:text-slate-50 rounded-tr-[6px]'
            : 'bg-white/95 dark:bg-[#1F1F23]/95 border-black/[0.06] dark:border-white/[0.08] text-slate-900 dark:text-slate-100 rounded-tl-[6px]'
        } ${isFailedSend ? 'border-red-400 dark:border-red-500/80' : ''}`
        }
      >
        <div
          className={
            isSticker
              ? 'mb-1 px-2.5 py-1.5 rounded-2xl bg-white/95 dark:bg-[#1F1F23]/95 shadow-xs max-w-[260px] empty:hidden'
              : isVisualMedia
                ? 'px-2 pt-1'
                : undefined
          }
        >
        {senderName && !isMine && (
          <div
            className="mb-0.5 pr-6 text-[12.5px] font-semibold truncate select-none flex items-center gap-1"
            style={{ color: senderIsCreator ? undefined : senderColor || '#00A884' }}
          >
            {senderIsCreator ? (
              <>
                <CreatorName animate={false} compact className="text-[12.5px] truncate">
                  {senderName}
                </CreatorName>
                <CreatorBadge />
              </>
            ) : (
              senderName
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
            <div className="text-slate-600 dark:text-slate-300 truncate">
              {repliedMessage.deletedForEveryone
                ? 'This message was deleted'
                : repliedMessage.attachment?.decryptedMeta?.sticker
                  ? 'Sticker'
                : repliedMessage.attachment
                  ? `Attachment: ${repliedMessage.attachment.decryptedMeta?.fileName || 'File'}`
                : repliedMessage.isDecrypting
                  ? 'Decrypting message...'
                  : (
                    <RichEmojiText
                      text={stickerAwareText(repliedMessage.plaintext) || 'Encrypted message'}
                      size="sm"
                      plainLinks
                    />
                  )}
            </div>
          </div>
        )}

        </div>

        {/* Deleted state */}
        {message.deletedForEveryone ? (
          <p className="text-sm italic text-slate-500 dark:text-slate-300 pr-6 flex items-center gap-1.5">
            <Ban className="w-3.5 h-3.5 shrink-0 opacity-75" />
            <span>This message was deleted</span>
          </p>
        ) : (
          <>
            {/* Attachment rendering */}
            {/* Round 37: photos & videos - Telegram-style sized box (aspect ratio kept, never stretched) */}
            {/* Round 39: built-in animated sticker (only the id travelled, E2EE) */}
            {notoSticker && (
              <div
                className="relative cursor-pointer"
                data-no-dblclick-reply="true"
                data-sticker="noto"
                role="button"
                tabIndex={0}
                aria-label="Open sticker pack"
                onClick={(e) => {
                  e.stopPropagation();
                  const np = NOTO_STICKER_PACKS.find((p) => p.items.includes(notoSticker.cp));
                  if (np) openStickerPack({ kind: 'noto', packId: np.id, focus: notoSticker.cp });
                }}
              >
                <LottieSticker cp={notoSticker.cp} size={152} />
                <div className={`absolute bottom-0 ${isMine ? 'right-0' : 'left-0'} pointer-events-none`}>{renderFooter(true)}</div>
              </div>
            )}
            {refSticker && (
              <div
                className="relative cursor-pointer"
                data-no-dblclick-reply="true"
                data-sticker="pack"
                role="button"
                tabIndex={0}
                aria-label="Open sticker pack"
                onClick={(e) => {
                  e.stopPropagation();
                  openStickerPack({ kind: 'pack', packId: refSticker.packId, focus: refSticker.index });
                }}
              >
                <PackSticker
                  packId={refSticker.packId}
                  index={refSticker.index}
                  fmt={refSticker.fmt}
                  emoji={refSticker.char}
                  uid={refSticker.uid}
                  size={152}
                />
                <div className={`absolute bottom-0 ${isMine ? 'right-0' : 'left-0'} pointer-events-none`}>{renderFooter(true)}</div>
              </div>
            )}
            {isCustomSticker && (
              <div
                className={`relative${customPackRef ? ' cursor-pointer' : ''}`}
                style={{ width: 152, height: 152 }}
                data-no-dblclick-reply="true"
                data-sticker="custom"
                role={customPackRef ? 'button' : undefined}
                tabIndex={customPackRef ? 0 : undefined}
                aria-label={customPackRef ? 'Open sticker pack' : undefined}
                onClick={
                  customPackRef
                    ? (e) => {
                        e.stopPropagation();
                        openStickerPack({ kind: 'pack', packId: customPackRef.packId, focus: customPackRef.index });
                      }
                    : undefined
                }
              >
                {customPackRef && (customPackRef.fmt === 'tgs' || customPackRef.fmt === 'webm' || customPackRef.fmt === 'gif') ? (
                  <PackSticker
                    packId={customPackRef.packId}
                    index={customPackRef.index}
                    fmt={customPackRef.fmt}
                    uid={customPackRef.uid}
                    size={152}
                    fallbackSrc={previewUrl}
                  />
                ) : previewUrl ? (
                  <img
                    src={previewUrl}
                    alt="Sticker"
                    draggable={false}
                    className="w-full h-full object-contain pointer-events-none"
                  />
                ) : message.attachment?.cloud === 'removed' || downloadState === 'error' ? (
                  // Not on this device and already purged from the server (by design) -> quiet placeholder
                  <span className="absolute inset-3 rounded-full bg-black/[0.06] dark:bg-white/[0.08] flex items-center justify-center text-[12px] text-slate-500 dark:text-slate-400 select-none">
                    Sticker
                  </span>
                ) : (
                  <span className="absolute inset-0 m-auto w-10 h-10 flex items-center justify-center rounded-full bg-black/25">
                    <Loader2 className="w-5 h-5 text-white animate-spin" />
                  </span>
                )}
                {/* Round 41: stickers go out instantly like Telegram - the upload stays invisible
                    (just the footer clock). Only a failed send shows a small retry button. */}
                {uploadView?.state === 'failed' && (
                  <span className="absolute inset-0 flex items-center justify-center">
                    <UploadProgressRing clientId={message.clientId} size={40} />
                  </span>
                )}
                <div className={`absolute bottom-0 ${isMine ? 'right-0' : 'left-0'} pointer-events-none`}>{renderFooter(true)}</div>
              </div>
            )}
            {isViewOnceMsg && message.attachment && (
              <div className="mb-1.5" data-no-dblclick-reply="true">
                {viewOnceOpened ? (
                  <div className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-black/[0.04] dark:bg-white/[0.06] text-xs text-slate-500 dark:text-slate-400 select-none">
                    <EyeOff className="w-4 h-4 shrink-0" />
                    <span>Opened</span>
                  </div>
                ) : isMine ? (
                  <div className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-black/[0.05] dark:bg-white/[0.08] text-xs text-slate-600 dark:text-slate-300 select-none">
                    <span className="w-5 h-5 rounded-full border border-current text-[10px] font-bold flex items-center justify-center shrink-0">
                      1
                    </span>
                    <span>View-once {isImage ? 'photo' : isVideo ? 'video' : 'file'} sent</span>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={viewOnceBusy}
                    onClick={() => {
                      if (viewOnceBusy || !message.attachment) return;
                      void (async () => {
                        setViewOnceBusy(true);
                        try {
                          await apiRequest(`/messages/${encodeURIComponent(message.id)}/view-once/open`, {
                            method: 'POST',
                          });
                        } catch (err: unknown) {
                          setViewOnceBusy(false);
                          setViewOnceOpened(true);
                          onDownloadError?.(
                            err instanceof Error ? err.message : 'This view-once message has already been opened.'
                          );
                          return;
                        }
                        try {
                          const encBuf = await apiDownloadBufferWithProgress(
                            `/attachments/${message.attachment!.id}/download`
                          );
                          const privList = collectUniqueCandidateKeys(
                            myPrivateKeyJwk,
                            ...historicalPrivateKeys
                          );
                          const pubList = collectUniqueCandidateKeys(
                            peerPublicKeyJwk,
                            message.senderPublicKey,
                            isSelfChat ? myPublicKeyJwk : null,
                            myPublicKeyJwk
                          );
                          let blob: Blob | null = null;
                          for (const priv of privList) {
                            for (const pub of pubList) {
                              try {
                                blob = await decryptFileToBlobAuto(
                                  encBuf,
                                  meta?.mimeType || (isImage ? 'image/jpeg' : isVideo ? 'video/mp4' : 'application/octet-stream'),
                                  priv,
                                  pub
                                );
                                if (blob) break;
                              } catch {
                                // try next key
                              }
                            }
                            if (blob) break;
                          }
                          if (!blob) throw new Error('Unable to decrypt view-once media.');
                          const url = URL.createObjectURL(blob);
                          setViewOnceOpened(true);
                          setViewOnceModal({
                            url,
                            mimeType: blob.type || meta?.mimeType || '',
                            fileName: displayFileName,
                            isImage,
                            isVideo,
                          });
                        } catch (err) {
                          onDownloadError?.(
                            err instanceof Error ? err.message : 'Could not open view-once attachment.'
                          );
                        } finally {
                          setViewOnceBusy(false);
                        }
                      })();
                    }}
                    className="inline-flex items-center gap-2.5 px-3 py-2 rounded-xl bg-[#00A884]/12 hover:bg-[#00A884]/20 border border-[#00A884]/30 text-xs font-semibold text-[#008069] dark:text-emerald-300 transition-colors disabled:opacity-60"
                  >
                    <span className="w-5 h-5 rounded-full border border-current text-[10px] font-bold flex items-center justify-center shrink-0">
                      {viewOnceBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : '1'}
                    </span>
                    <Eye className="w-4 h-4 shrink-0" />
                    <span>Tap to view {isImage ? 'photo' : isVideo ? 'video' : 'file'}</span>
                  </button>
                )}
              </div>
            )}
            {isLargeFileLink && message.attachment?.downloadToken && (
              <div className="mb-1.5" data-no-dblclick-reply="true">
                <LargeFileCard
                  fileName={displayFileName}
                  sizeBytes={meta?.fileSize || message.attachment.fileSizeBytes}
                  downloadToken={message.attachment.downloadToken}
                  linkExpiresAt={message.attachment.linkExpiresAt}
                  downloadPercent={downloadState === 'downloading' ? downloadPercent : null}
                  downloaded={downloadState === 'done'}
                  onDownload={() => void handleDownloadAttachment()}
                  isMine={isMine}
                />
              </div>
            )}
            {message.attachment && isVisualMedia && !isCustomSticker && (albumList ? (
              <MediaAlbum
                messages={albumList}
                keyCtx={mediaKeyCtx}
                onOpenMedia={onOpenMedia}
                overlay={hasRealCaption ? null : renderFooter(true)}
              />
            ) : (
              renderSingleMedia()
            ))}
            {message.attachment && !isVisualMedia && !isViewOnceMsg && !isLargeFileLink && (
              <div className="mb-1.5 space-y-2" data-no-dblclick-reply="true">
                <div className="p-2.5 rounded-xl bg-black/5 dark:bg-black/25 border border-black/5 dark:border-white/10">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="p-2 rounded-lg bg-[#00A884]/15 text-[#008069] dark:text-emerald-300 shrink-0">
                        <FileText className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold truncate">
                          {renderHighlightedText(displayFileName, highlightQuery)}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-300 font-mono">
                          {formatFileSize(meta?.fileSize || message.attachment.fileSizeBytes)} · E2EE
                        </p>
                      </div>
                    </div>
                    {uploadView ? (
                      <UploadProgressRing clientId={message.clientId} size={40} variant="card" />
                    ) : (
                    <button
                      type="button"
                      onClick={() => void handleDownloadAttachment()}
                      disabled={downloadState === 'downloading' || downloadState === 'decrypting'}
                      title={`Decrypt & download ${displayFileName}`}
                      aria-label={`Download ${displayFileName}`}
                      className={`relative rounded-xl shrink-0 min-h-[40px] min-w-[40px] flex items-center justify-center transition-all duration-200 active:scale-95 ${
                        downloadState === 'done'
                          ? 'bg-[#00A884] text-white shadow-sm scale-105'
                          : downloadState === 'error'
                            ? 'bg-red-500/15 hover:bg-red-500/25 text-red-600 dark:text-red-300 border border-red-400/40'
                            : 'bg-white/85 dark:bg-slate-800/85 hover:bg-white dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 shadow-xs'
                      }`}
                    >
                      {downloadState === 'downloading' ? (
                        <div className="relative flex items-center justify-center w-9 h-9">
                          <svg className="w-9 h-9 -rotate-90" viewBox="0 0 36 36">
                            <circle
                              cx="18"
                              cy="18"
                              r="14"
                              fill="none"
                              stroke="currentColor"
                              strokeOpacity="0.18"
                              strokeWidth="3"
                            />
                            <circle
                              cx="18"
                              cy="18"
                              r="14"
                              fill="none"
                              stroke="#00A884"
                              strokeWidth="3"
                              strokeLinecap="round"
                              strokeDasharray={87.96}
                              strokeDashoffset={
                                downloadPercent !== null
                                  ? 87.96 - (87.96 * downloadPercent) / 100
                                  : 58
                              }
                              className={`transition-all duration-150 ${
                                downloadPercent === null ? 'animate-spin origin-center' : ''
                              }`}
                            />
                          </svg>
                          <Download className="w-3.5 h-3.5 absolute text-[#00A884] animate-pulse" />
                        </div>
                      ) : downloadState === 'decrypting' ? (
                        <Loader2 className="w-4 h-4 animate-spin text-[#00A884]" />
                      ) : downloadState === 'done' ? (
                        <Check className="w-4 h-4 stroke-[2.5] animate-bounce" />
                      ) : downloadState === 'error' ? (
                        <RotateCcw className="w-4 h-4" />
                      ) : (
                        <Download className="w-4 h-4 transition-transform group-hover:translate-y-0.5" />
                      )}
                    </button>
                    )}
                  </div>

                  {/* Animated download progress & status bar */}
                  {(downloadState === 'downloading' ||
                    downloadState === 'decrypting' ||
                    downloadState === 'done') && (
                    <div className="mt-2 space-y-1">
                      <div className="h-1.5 w-full rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-200 ${
                            downloadState === 'done'
                              ? 'bg-[#00A884] w-full'
                              : downloadState === 'decrypting'
                                ? 'bg-[#00A884] w-full animate-pulse'
                                : downloadPercent !== null
                                  ? 'bg-[#00A884]'
                                  : 'bg-[#00A884] w-2/3 animate-pulse'
                          }`}
                          style={
                            downloadState === 'downloading' && downloadPercent !== null
                              ? { width: `${Math.max(8, downloadPercent)}%` }
                              : undefined
                          }
                        />
                      </div>
                      <div className="flex items-center justify-between text-[10px] font-medium text-slate-600 dark:text-slate-300">
                        <span>
                          {downloadState === 'downloading'
                            ? downloadPercent !== null
                              ? `Downloading... ${downloadPercent}%`
                              : 'Downloading file...'
                            : downloadState === 'decrypting'
                              ? 'Decrypting locally...'
                              : `Downloaded · ${displayFileName}`}
                        </span>
                        {downloadState === 'done' && (
                          <span className="text-[#008069] dark:text-emerald-300 font-semibold">
                            Saved
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {downloadState === 'error' && downloadError && (
                    <p className="mt-1.5 text-[11px] text-red-600 dark:text-red-300 flex items-center gap-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{downloadError} — Tap to retry</span>
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Text message body (never renders ciphertext; shows small spinner only while decrypting) */}
            {message.isDecrypting ? (
              <p className="text-xs text-slate-500 dark:text-slate-300 flex items-center gap-1.5 pr-6 py-0.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00A884] shrink-0" />
                <span>Decrypting message...</span>
              </p>
            ) : (
              bodyText && (
                <>
                  <p
                    dir="auto"
                    className={`text-[14.5px] leading-relaxed whitespace-pre-wrap break-words ${
                      isVisualMedia ? 'px-2 pt-1.5' : 'pr-6'
                    }`}
                  >
                    <RichEmojiText
                      text={bodyText}
                      highlightQuery={highlightQuery}
                      size="msg"
                      mentions={mentionCtx}
                    />
                  </p>
                  {translating && (
                    <div
                      className={`mt-2 pt-2 border-t border-black/10 dark:border-white/10 space-y-1.5 ${
                        isVisualMedia ? 'px-2 pb-1' : ''
                      }`}
                      aria-live="polite"
                      aria-label="Translating message"
                    >
                      <div className="h-3 w-4/5 rounded bg-black/10 dark:bg-white/15 animate-pulse" />
                      <div className="h-3 w-2/5 rounded bg-black/10 dark:bg-white/10 animate-pulse" />
                    </div>
                  )}
                  {!translating && translated?.error && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onTranslate?.(message);
                      }}
                      className={`mt-2 pt-2 border-t border-black/10 dark:border-white/10 w-full text-left text-[12px] text-rose-600 dark:text-rose-400 hover:underline ${
                        isVisualMedia ? 'px-2 pb-1' : ''
                      }`}
                    >
                      Translation failed. Tap to retry.
                    </button>
                  )}
                  {!translating && translated && !translated.error && !translated.showOriginal && (
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleOriginal?.(message.id);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          e.stopPropagation();
                          onToggleOriginal?.(message.id);
                        }
                      }}
                      title="Tap to hide translation"
                      className={`mt-2 pt-2 border-t border-black/10 dark:border-white/10 cursor-pointer select-text ${
                        isVisualMedia ? 'px-2 pb-1' : ''
                      }`}
                    >
                      <p
                        dir={isRtlLanguage(translated.to || translateTargetCode) ? 'rtl' : 'ltr'}
                        className="text-[14.5px] leading-relaxed whitespace-pre-wrap break-words"
                      >
                        <RichEmojiText
                          text={translated.text}
                          highlightQuery={highlightQuery}
                          size="msg"
                          mentions={mentionCtx}
                        />
                      </p>
                      <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                        <Languages className="w-3 h-3 text-[#00A884] shrink-0" />
                        <span>Translated from {translated.detected}</span>
                      </p>
                    </div>
                  )}
                </>
              )
            )}
          </>
        )}

        {/* Footer metadata: Disappearing timer + Edited + Timestamp + Delivery State / Ticks */}
        {!isSticker && !(isVisualMedia && !hasRealCaption) && renderFooter(false)}

        {/* Aggregated emoji reactions */}
        {aggregatedReactions.length > 0 && (
          <div className={`mt-1.5 flex flex-wrap items-center gap-1 ${isVisualMedia ? 'px-1.5 pb-1' : ''}`}>
            {aggregatedReactions.map((r) => (
              <button
                key={r.emoji}
                type="button"
                onClick={() => canReact && onReact?.(message, r.emoji)}
                title={reactorNames(r.emoji)}
                aria-label={`${r.emoji} ${r.count}: ${reactorNames(r.emoji)}`}
                className={`p2p-reaction-pop inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs border transition-colors ${
                  r.reactedByMe
                    ? 'bg-[#00A884]/15 border-[#00A884]/50 text-[#008069] dark:text-emerald-300 font-semibold'
                    : 'bg-white/85 dark:bg-[#111B21]/85 border-slate-200/90 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#111B21]'
                }`}
              >
                {isExclusiveShortcode(r.emoji) ? (
                  <ExclusiveEmojiImg shortcode={r.emoji} size="sm" />
                ) : (
                  <span className="leading-none text-sm">{r.emoji}</span>
                )}
                {r.count > 1 && <span className="text-[11px] font-mono tabular-nums">{r.count}</span>}
              </button>
            ))}
          </div>
        )}

        {/* Action trigger (Options menu; emoji reactions available via long-press, right-click, or menu) */}
        {!isPendingSend && (
          <div className="absolute top-1.5 right-1.5 flex items-center gap-0.5">
            <button
              type="button"
              onClick={(e) => {
                if (menuOpen) {
                  setActionMenu(null);
                  return;
                }
                openActionContext(null, e.currentTarget as HTMLElement);
              }}
              aria-label="Message options"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              className={`p-1 rounded-md opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 transition-opacity ${
                isVisualMedia || isSticker
                  ? 'bg-black/35 text-white hover:bg-black/50 z-[2]'
                  : 'hover:bg-black/10 dark:hover:bg-white/10'
              }`}
            >
              <MoreVertical className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {heartBurst > 0 && (
          <span
            key={heartBurst}
            aria-hidden="true"
            className="p2p-heart-burst pointer-events-none absolute inset-0 z-[3] flex items-center justify-center text-[44px]"
            onAnimationEnd={() => setHeartBurst(0)}
          >
            ❤️
          </span>
        )}
        {actionMenu && (
          <MessageActionMenu
            mode={actionMenu.mode}
            anchorEl={actionMenu.mode === 'sheet' ? bubbleRef.current : actionMenu.anchor || null}
            point={actionMenu.point}
            isMine={isMine}
            canReact={canReact}
            myReaction={myActiveReaction}
            reactions={message.reactions || []}
            currentUserId={currentUserId}
            resolveUserName={resolveUserName}
            statusLine={menuStatusLine}
            actions={buildMenuActions(menuTarget)}
            onReact={(emoji) => onReact?.(message, emoji)}
            onClose={closeActionMenu}
          />
        )}
        {viewOnceModal && (
          <div
            className="fixed inset-0 z-[150] bg-black/92 flex flex-col items-center justify-between p-4"
            onContextMenu={(e) => e.preventDefault()}
          >
            <div className="w-full max-w-2xl flex items-center justify-between text-white">
              <div className="min-w-0">
                <p className="text-sm font-semibold truncate">{viewOnceModal.fileName}</p>
                <p className="text-[11px] text-white/70">
                  View-once media · Screenshots are not blocked by browsers
                </p>
              </div>
              <button
                type="button"
                aria-label="Close view-once viewer"
                onClick={() => {
                  URL.revokeObjectURL(viewOnceModal.url);
                  setViewOnceModal(null);
                  void apiRequest(`/messages/${encodeURIComponent(message.id)}/view-once/close`, {
                    method: 'POST',
                  }).catch(() => undefined);
                }}
                className="p-2 rounded-full bg-white/10 hover:bg-white/20 text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 flex items-center justify-center max-w-full overflow-hidden my-3">
              {viewOnceModal.isImage ? (
                <img
                  src={viewOnceModal.url}
                  alt={viewOnceModal.fileName}
                  draggable={false}
                  className="max-h-[75dvh] max-w-full object-contain rounded-xl select-none"
                />
              ) : viewOnceModal.isVideo ? (
                <video
                  src={viewOnceModal.url}
                  controls
                  autoPlay
                  controlsList="nodownload"
                  className="max-h-[75dvh] max-w-full rounded-xl"
                />
              ) : (
                <div className="rounded-2xl bg-white/10 text-white p-6 text-center space-y-2 max-w-sm">
                  <FileText className="w-10 h-10 mx-auto text-[#00A884]" />
                  <p className="text-sm font-semibold break-all">{viewOnceModal.fileName}</p>
                  <p className="text-xs text-white/75">
                    Closing removes this file from the server permanently.
                  </p>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                URL.revokeObjectURL(viewOnceModal.url);
                setViewOnceModal(null);
                void apiRequest(`/messages/${encodeURIComponent(message.id)}/view-once/close`, {
                  method: 'POST',
                }).catch(() => undefined);
              }}
              className="px-5 py-2.5 rounded-full bg-[#00A884] text-white text-xs font-semibold"
            >
              Done &amp; Erase
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Performance wrapper (potato-phone friendly).
 *
 * The chat screen re-renders on every keystroke in the composer. Without this,
 * every bubble re-rendered too (40-80 bubbles x every key = visible typing lag).
 *
 * - The heavy bubble view is wrapped in React.memo, so it only re-renders when its
 *   real data changes (message, keys, search query, flags...).
 * - Callback props (onReply, onCopy, ...) are new functions on every parent render,
 *   which would defeat memo. We pass stable proxy functions instead that always call
 *   the LATEST callback, so behaviour is exactly the same (no stale closures).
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

  const stableProps = {} as Record<string, unknown>;
  for (const key of Object.keys(props) as (keyof MessageBubbleProps)[]) {
    const value = props[key];
    if (typeof value === 'function') {
      let proxy = proxiesRef.current.get(key);
      if (!proxy) {
        proxy = (...args: unknown[]) => {
          const fn = latestRef.current[key] as unknown;
          return typeof fn === 'function' ? (fn as (...a: unknown[]) => unknown)(...args) : undefined;
        };
        proxiesRef.current.set(key, proxy);
      }
      stableProps[key] = proxy;
    } else {
      stableProps[key] = value;
    }
  }

  return <MemoMessageBubbleView {...(stableProps as unknown as MessageBubbleProps)} />;
}
