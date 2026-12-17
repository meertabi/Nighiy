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
export function reportMediaReceived(attachmentId: string, force = false): void {
  // R47: `force` = the server said it has no report from this user (e.g. it restarted) -> send again.
  if (!attachmentId || (reported.has(attachmentId) && !force)) return;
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

// ---------------------------------------------------------------------------------------------
// Round 47: download every new photo / video / sticker in the background (WhatsApp-style
// auto-download), even when the chat is never opened. The cloud copy can then be removed 5 minutes
// after every member's device has it, whether or not anyone looked at it.
//
// The server lists the files in my chats that it still stores and that I have not reported yet
// (GET /attachments/pending-copies). For each one this device:
//   - already holds the encrypted file -> pins it + reports it (also re-reports after a server restart);
//   - otherwise decrypts only the small metadata to see if it is a photo / video (documents and voice
//     notes keep the normal retention, as in R36), downloads the ENCRYPTED file, checks its SHA-256,
//     stores it pinned in IndexedDB and reports it. Nothing is decrypted to disk.
// One file at a time, newest first, files up to PINNED_MEDIA_MAX_BYTES.
// ---------------------------------------------------------------------------------------------
import type { EncryptedAttachmentMeta, EncryptedMessage } from '../types/index.ts';

export interface PendingCopiesResponse {
  items: Array<EncryptedMessage & { reported?: boolean }>;
  more?: boolean;
  nextBefore?: string | null;
}

const SKIP_KEY = 'p2p_media_autokeep_skip_v1';
const SKIP_MAX = 3000;

function loadSkip(userId: string): Set<string> {
  try {
    const raw = localStorage.getItem(`${SKIP_KEY}:${userId}`);
    const arr = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function saveSkip(userId: string, set: Set<string>): void {
  try {
    const arr = [...set].slice(-SKIP_MAX);
    localStorage.setItem(`${SKIP_KEY}:${userId}`, JSON.stringify(arr));
  } catch {
    // ignore
  }
}

async function sha256HexOf(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

let autoKeepRunning: Promise<number> | null = null;

/**
 * Runs one pass (at most one at a time). Returns how many files were newly stored / reported.
 * `decryptMeta` decrypts the attachment metadata of a message (group or 1-to-1 keys); never throws.
 */
export function autoKeepPendingMedia(params: {
  userId: string;
  decryptMeta: (msg: EncryptedMessage) => Promise<EncryptedAttachmentMeta | undefined>;
  isOnline?: () => boolean;
}): Promise<number> {
  if (autoKeepRunning) return autoKeepRunning;
  const run = (async () => {
    const { userId } = params;
    if (!userId) return 0;
    const { getCachedEncryptedMediaBuffer, hasPinnedMedia, PINNED_MEDIA_MAX_BYTES } = await import('./offlineStore.ts');
    const { apiDownloadBufferWithProgress } = await import('./api.ts');
    const skip = loadSkip(userId);
    let done = 0;
    let skipChanged = false;
    let before = '';
    for (let page = 0; page < 8; page++) {
      if (params.isOnline && !params.isOnline()) break;
      let data: PendingCopiesResponse;
      try {
        data = await apiRequest<PendingCopiesResponse>(
          `/attachments/pending-copies?limit=25${before ? `&before=${encodeURIComponent(before)}` : ''}`
        );
      } catch {
        break;
      }
      const all = data.items || [];
      const items = all.filter(
        (m) => m.attachment && !m.reported && !skip.has(m.attachment.id)
      );
      for (const msg of items) {
        if (params.isOnline && !params.isOnline()) break;
        const att = msg.attachment!;
        try {
          // 1) already on this device?
          if (keptThisSession.has(att.id) || (await hasPinnedMedia(userId, att.id))) {
            keptThisSession.add(att.id);
            reportMediaReceived(att.id, true);
            done++;
            continue;
          }
          // 2) photo / video?
          const meta = await params.decryptMeta(msg);
          if (!meta) {
            // keys not ready on this device (yet) - try again next pass, but not in this one
            continue;
          }
          const category = keepableCategory(meta.mimeType, meta.ext, att.mimeCategory);
          if (!category || (att.fileSizeBytes || 0) > PINNED_MEDIA_MAX_BYTES) {
            skip.add(att.id);
            skipChanged = true;
            continue;
          }
          // 3) encrypted copy in the normal cache? else download it
          const expected = att.sha256Ciphertext?.toLowerCase() || null;
          let enc = await getCachedEncryptedMediaBuffer(userId, att.id);
          if (enc && expected && (await sha256HexOf(enc)) !== expected) enc = null;
          if (!enc) {
            enc = await apiDownloadBufferWithProgress(`/attachments/${encodeURIComponent(att.id)}/download`);
            if (expected && (await sha256HexOf(enc)) !== expected) continue;
          }
          const kept = await keepMediaOnDevice({
            userId,
            attachmentId: att.id,
            conversationId: msg.conversationId,
            category,
            buffer: enc,
          });
          if (kept) done++;
        } catch {
          // network / storage problem: try again on the next pass
        }
      }
      if (skipChanged) {
        saveSkip(userId, skip);
        skipChanged = false;
      }
      if (!data.more || !data.nextBefore) break;
      before = data.nextBefore;
    }
    return done;
  })().finally(() => {
    autoKeepRunning = null;
  });
  autoKeepRunning = run;
  return run;
}
