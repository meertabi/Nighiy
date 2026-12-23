/**
 * Background prefetch so a chat keeps working with no network.
 *
 * Two jobs, both best-effort and polite:
 *  - built-in sticker packs (small Lottie JSON files) are warmed once per launch, so the sticker
 *    panel never shows an empty slot offline;
 *  - the videos of the chat that is open are downloaded in the background, newest first.
 *
 * Bulk work never runs on a metered connection or with Data Saver on, one file at a time, and the
 * video job stops at a per-file and per-session byte budget. A failure (offline, file already
 * deleted, key this device lacks) is skipped so the next file can still succeed.
 */
import { NOTO_STICKER_PACKS } from './stickerCatalog.ts';
import { loadNotoLottieText } from './stickers.ts';
import { fetchDecryptedAttachment, type AttachmentKeyContext } from './attachmentMedia.ts';
import { hasPinnedMedia } from './offlineStore.ts';
import { classifyMediaCategory } from './validation.ts';
import type { EncryptedMessage } from '../types/index.ts';

/** A single video larger than this is never prefetched (it would eat the whole budget). */
export const VIDEO_PREFETCH_MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Newest N videos of a chat are prefetched when it opens. */
export const VIDEO_PREFETCH_MAX_PER_CHAT = 5;
/** Total prefetched video bytes per app session. */
export const VIDEO_PREFETCH_SESSION_BYTES = 150 * 1024 * 1024;

interface NetworkInformationLike {
  saveData?: boolean;
  type?: string;
  effectiveType?: string;
}

/**
 * True when bulk downloading is acceptable: never with Data Saver, never on a known metered link.
 * Browsers that hide the connection type fall back to rejecting only the slowest profiles.
 */
export function bulkDownloadAllowed(): boolean {
  if (typeof navigator === 'undefined') return false;
  const connection = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
  if (!connection) return true;
  if (connection.saveData) return false;
  const type = String(connection.type || '').toLowerCase();
  if (type && type !== 'wifi' && type !== 'ethernet' && type !== 'unknown') return false;
  const effective = String(connection.effectiveType || '').toLowerCase();
  return effective !== 'slow-2g' && effective !== '2g';
}

let stickerJob: Promise<number> | null = null;

/** Cache every built-in sticker. Already cached ones are skipped, so this is cheap on every launch. */
export function prefetchStickerPacks(): Promise<number> {
  if (stickerJob) return stickerJob;
  stickerJob = (async () => {
    if (!bulkDownloadAllowed()) return 0;
    const codepoints = NOTO_STICKER_PACKS.flatMap((pack) => pack.items);
    let cursor = 0;
    let cached = 0;
    const worker = async () => {
      while (cursor < codepoints.length) {
        const cp = codepoints[cursor++];
        try {
          if (await loadNotoLottieText(cp)) cached += 1;
        } catch {
          // One broken sticker must not stop the rest of the pack.
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    return cached;
  })().finally(() => {
    stickerJob = null;
  });
  return stickerJob;
}

/** Chats whose videos were already queued this session (re-opening a chat must not re-download). */
const prefetchedChats = new Set<string>();
let sessionBytes = 0;

export interface ChatVideoPrefetchParams {
  userId: string;
  conversationId: string;
  messages: EncryptedMessage[];
  /** Per-message key context, built exactly like the message bubble builds it. */
  keyContext: (message: EncryptedMessage) => AttachmentKeyContext | null;
}

function videoBytes(message: EncryptedMessage): number {
  return Number(message.attachment?.decryptedMeta?.fileSize || message.attachment?.fileSizeBytes || 0);
}

/** Newest videos of a chat that are worth prefetching (no stickers, within the per-file cap). */
export function selectVideoCandidates(messages: EncryptedMessage[]): EncryptedMessage[] {
  return messages
    .filter((m) => m.attachment && !m.deletedForEveryone && !m.attachment.decryptedMeta?.sticker)
    .filter((m) => {
      const meta = m.attachment!.decryptedMeta;
      return classifyMediaCategory(meta?.mimeType, meta?.ext, m.attachment!.mimeCategory) === 'video';
    })
    .filter((m) => videoBytes(m) <= VIDEO_PREFETCH_MAX_FILE_BYTES)
    .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))
    .slice(0, VIDEO_PREFETCH_MAX_PER_CHAT);
}

/**
 * Download the newest videos of an open chat so they play with no network. Never throws.
 * Returns false when nothing was queued (chat still loading, or a metered link) so the caller can
 * try again instead of losing its only attempt.
 */
export function prefetchChatVideos(params: ChatVideoPrefetchParams): boolean {
  const { userId, conversationId, messages, keyContext } = params;
  if (!userId || !conversationId) return false;
  if (prefetchedChats.has(conversationId)) return true;
  const candidates = selectVideoCandidates(messages);
  // Nothing to do yet (chat still loading) or a metered link: leave the chat unmarked so a later
  // open retries, instead of burning the one attempt.
  if (candidates.length === 0 || !bulkDownloadAllowed()) return false;
  void (async () => {
    let downloaded = 0;
    for (const message of candidates) {
      if (sessionBytes >= VIDEO_PREFETCH_SESSION_BYTES) break;
      try {
        if (await hasPinnedMedia(userId, message.attachment!.id)) {
          downloaded += 1;
          continue;
        }
        const ctx = keyContext(message);
        if (!ctx) continue;
        const result = await fetchDecryptedAttachment(message, ctx);
        sessionBytes += result.blob?.size || videoBytes(message);
        downloaded += 1;
      } catch {
        // Offline, already deleted, or a key this device lacks: try the next video.
      }
    }
    // Only remember the chat once something actually landed; otherwise the next open retries.
    if (downloaded > 0) prefetchedChats.add(conversationId);
  })();
  return true;
}
