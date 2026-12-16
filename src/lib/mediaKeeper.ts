/**
 * Round 36: photos & videos live on the members' devices, not in the cloud.
 *
 * When a device has a photo/video safely stored (encrypted) in its local IndexedDB, it tells the server
 * `POST /attachments/:id/received`. Once EVERY member of the chat (including the sender) has reported,
 * the server deletes the file from cloud storage 5 minutes later (the chat message and its encrypted
 * metadata stay, so the photo keeps showing from the device copy). If someone never fetches it, the
 * normal retention (7 / 30 days) applies. Documents and voice notes are never reported, so they keep the
 * normal retention.
 */
import { apiRequest } from './api.ts';
import { cacheEncryptedMediaBuffer, requestPersistentLocalStorage } from './offlineStore.ts';

export type KeepableCategory = 'image' | 'video';

const VIDEO_EXT = new Set(['mp4', 'm4v', 'mov', 'webm', 'mkv', '3gp', '3g2', 'avi', 'ogv']);
const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'avif', 'bmp']);

/** Photo or video? (from the decrypted metadata). Anything else is not auto-removed from the cloud. */
export function keepableCategory(
  mimeType?: string | null,
  ext?: string | null,
  serverCategory?: string | null
): KeepableCategory | null {
  const mime = String(mimeType || '').toLowerCase();
  const e = String(ext || '').toLowerCase().replace(/^\./, '');
  if (mime.startsWith('video/') || VIDEO_EXT.has(e)) return 'video';
  if (mime.startsWith('image/') && mime !== 'image/svg+xml') return 'image';
  if (IMAGE_EXT.has(e)) return 'image';
  if (!mime && !e && serverCategory === 'image') return 'image';
  return null;
}

const reported = new Set<string>();
/** Attachments already stored as pinned on this device during this session (skip repeated writes). */
const keptThisSession = new Set<string>();
const inflight = new Map<string, Promise<boolean>>();
let persistAsked = false;

/** Tell the server this device holds the file (deduplicated per session). */
export function reportMediaReceived(attachmentId: string): void {
  if (!attachmentId || reported.has(attachmentId)) return;
  reported.add(attachmentId);
  void apiRequest(`/attachments/${encodeURIComponent(attachmentId)}/received`, { method: 'POST' }).catch(
    () => {
      // Not fatal: the server simply keeps the file longer. Allow a retry later this session.
      reported.delete(attachmentId);
    }
  );
}

/**
 * Store the ENCRYPTED file permanently on this device, then report it. Returns true when kept.
 * Never throws.
 */
export function keepMediaOnDevice(params: {
  userId: string;
  attachmentId: string;
  conversationId: string;
  category: KeepableCategory;
  buffer: ArrayBuffer;
}): Promise<boolean> {
  const { userId, attachmentId } = params;
  if (!userId || !attachmentId || !params.buffer || params.buffer.byteLength === 0) {
    return Promise.resolve(false);
  }
  const existing = inflight.get(attachmentId);
  if (existing) return existing;
  const p = (async () => {
    try {
      if (!persistAsked) {
        persistAsked = true;
        void requestPersistentLocalStorage().catch(() => false);
      }
      const ok = await cacheEncryptedMediaBuffer({
        userId,
        attachmentId,
        conversationId: params.conversationId,
        category: params.category,
        buffer: params.buffer,
        pinned: true,
      });
      if (ok) {
        keptThisSession.add(attachmentId);
        reportMediaReceived(attachmentId);
      }
      return ok;
    } catch {
      return false;
    } finally {
      inflight.delete(attachmentId);
    }
  })();
  inflight.set(attachmentId, p);
  return p;
}

/**
 * Call after a photo/video was decrypted successfully from `buffer` (the encrypted bytes).
 * - downloaded from the server -> keep it on this device (pinned) and report it;
 * - came from the local cache -> make sure that copy is pinned, then report it.
 * Documents / voice notes are ignored. Never throws.
 */
export async function afterMediaDecrypted(params: {
  userId: string | null | undefined;
  attachment: { id: string; mimeCategory?: string | null; cloud?: 'scheduled' | 'removed' };
  conversationId: string;
  buffer: ArrayBuffer | null | undefined;
  mimeType?: string | null;
  ext?: string | null;
  fromCache: boolean;
}): Promise<void> {
  try {
    const { userId, attachment, buffer } = params;
    if (!userId || !attachment?.id || !buffer || buffer.byteLength === 0) return;
    const category = keepableCategory(params.mimeType, params.ext, attachment.mimeCategory);
    if (!category) return;
    const needsReport = !attachment.cloud;
    if (keptThisSession.has(attachment.id)) {
      if (needsReport) reportMediaReceived(attachment.id);
      return;
    }
    if (params.fromCache) {
      const { hasPinnedMedia } = await import('./offlineStore.ts');
      if (await hasPinnedMedia(userId, attachment.id)) {
        keptThisSession.add(attachment.id);
        if (needsReport) reportMediaReceived(attachment.id);
        return;
      }
    }
    const kept = await keepMediaOnDevice({
      userId,
      attachmentId: attachment.id,
      conversationId: params.conversationId,
      category,
      buffer,
    });
    if (kept && !needsReport) reported.add(attachment.id);
  } catch {
    // ignore
  }
}
