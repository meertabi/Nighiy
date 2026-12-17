import { afterMediaDecrypted } from './mediaKeeper.ts';
/**
 * Download + decrypt one E2EE chat attachment (photo / video / file) into a Blob.
 *
 * Shared by the media viewer (src/components/MediaViewer.tsx). Same steps as the existing
 * download buttons: offline cache first (SHA-256 checked), then the server, every known key pair
 * tried, and the encrypted bytes cached again when the user's offline settings allow it.
 *
 * Also keeps a small in-memory cache of decrypted blobs so a photo that is already on screen in the
 * chat opens in the viewer instantly (no second download / decrypt).
 */
import type { EncryptedAttachmentMeta, EncryptedMessage } from '../types/index.ts';
import { apiDownloadBufferWithProgress } from './api.ts';
import { decryptFileToBlobAuto, decryptTextFromPeer } from './crypto.ts';
import {
  cacheEncryptedMediaBuffer,
  getCachedEncryptedMediaBuffer,
  getOfflineCachePrefs,
  removeCachedEncryptedMediaBuffer,
} from './offlineStore.ts';
import { classifyMediaCategory } from './validation.ts';

export interface AttachmentKeyContext {
  currentUserId: string;
  myPrivateKeyJwk?: JsonWebKey | null;
  myPublicKeyJwk?: JsonWebKey | null;
  historicalPrivateKeys?: JsonWebKey[];
  /** The other side's public key for this message (same value MessageBubble gets). */
  peerPublicKeyJwk?: JsonWebKey | null;
}

export interface DecryptedAttachment {
  blob: Blob;
  meta?: EncryptedAttachmentMeta;
}

// ---------------------------------------------------------------------------------------------
// Decrypted blob cache (memory only, never persisted; plaintext never touches disk)
// ---------------------------------------------------------------------------------------------
const BLOB_CACHE_MAX_BYTES = 80 * 1024 * 1024;
const BLOB_CACHE_MAX_ITEM = 40 * 1024 * 1024;
const blobCache = new Map<string, DecryptedAttachment>();
let blobCacheBytes = 0;

export function rememberDecryptedAttachment(attachmentId: string, value: DecryptedAttachment): void {
  if (!attachmentId || !value?.blob) return;
  const size = value.blob.size || 0;
  if (size > BLOB_CACHE_MAX_ITEM) return;
  const old = blobCache.get(attachmentId);
  if (old) {
    blobCacheBytes -= old.blob.size || 0;
    blobCache.delete(attachmentId);
  }
  blobCache.set(attachmentId, value);
  blobCacheBytes += size;
  while (blobCacheBytes > BLOB_CACHE_MAX_BYTES && blobCache.size > 1) {
    const firstKey = blobCache.keys().next().value as string | undefined;
    if (!firstKey) break;
    const first = blobCache.get(firstKey);
    blobCache.delete(firstKey);
    blobCacheBytes -= first?.blob.size || 0;
  }
}

// Round 41: files this device is SENDING right now (optimistic bubble). Kept outside the LRU (no size
// limit, never evicted) until the upload finishes or is cancelled; they never touch the server.
const LOCAL_ATTACHMENT_PREFIX = 'local-';
const localPinned = new Map<string, DecryptedAttachment>();

export function isLocalAttachmentId(attachmentId: string | null | undefined): boolean {
  return typeof attachmentId === 'string' && attachmentId.startsWith(LOCAL_ATTACHMENT_PREFIX);
}

export function newLocalAttachmentId(): string {
  return `${LOCAL_ATTACHMENT_PREFIX}${crypto.randomUUID()}`;
}

const localByClientId = new Map<string, DecryptedAttachment>();

export function pinLocalAttachment(attachmentId: string, value: DecryptedAttachment, clientId?: string): void {
  if (!attachmentId || !value?.blob) return;
  localPinned.set(attachmentId, value);
  if (clientId) localByClientId.set(clientId, value);
}

export function unpinLocalAttachment(attachmentId: string, clientId?: string): void {
  localPinned.delete(attachmentId);
  if (clientId) localByClientId.delete(clientId);
}

/** The sender's own plaintext copy for a message that was sent from this device (no download needed). */
export function peekLocalByClientId(clientId: string | null | undefined): DecryptedAttachment | null {
  return clientId ? localByClientId.get(clientId) || null : null;
}

export function peekDecryptedAttachment(attachmentId: string): DecryptedAttachment | null {
  const local = localPinned.get(attachmentId);
  if (local) return local;
  const hit = blobCache.get(attachmentId);
  if (!hit) return null;
  // LRU touch
  blobCache.delete(attachmentId);
  blobCache.set(attachmentId, hit);
  return hit;
}

export function clearDecryptedAttachmentCache(): void {
  blobCache.clear();
  blobCacheBytes = 0;
}

// ---------------------------------------------------------------------------------------------
function collectKeys(...keys: Array<JsonWebKey | null | undefined>): JsonWebKey[] {
  const seen = new Set<string>();
  const out: JsonWebKey[] = [];
  for (const k of keys) {
    if (!k || !k.x || !k.y) continue;
    const fp = k.d ? `${k.x}:${k.y}:${k.d.slice(0, 8)}` : `${k.x}:${k.y}`;
    if (!seen.has(fp)) {
      seen.add(fp);
      out.push(k);
    }
  }
  return out;
}

async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function attachmentErrorText(err: unknown): string {
  if (
    (typeof DOMException !== 'undefined' && err instanceof DOMException && err.name === 'OperationError') ||
    (err instanceof Error && err.name === 'OperationError')
  ) {
    return "This device's encryption key doesn't match this file. Sign in on your other device to sync keys.";
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return "You're offline and this file isn't saved on this device yet.";
  }
  if (err instanceof Error && err.message) return err.message;
  return "Couldn't open this file.";
}

const inflight = new Map<string, Promise<DecryptedAttachment>>();

/**
 * Decrypt a message attachment. Concurrent calls for the same attachment share one download.
 * `onProgress` gets 0..100 while downloading (null when the size is unknown).
 */
export function fetchDecryptedAttachment(
  msg: EncryptedMessage,
  ctx: AttachmentKeyContext,
  onProgress?: (percent: number | null) => void
): Promise<DecryptedAttachment> {
  const att = msg.attachment;
  if (!att) return Promise.reject(new Error('No attachment.'));
  const cached = peekDecryptedAttachment(att.id);
  if (cached) {
    onProgress?.(100);
    return Promise.resolve(cached);
  }
  if (isLocalAttachmentId(att.id)) return Promise.reject(new Error('This file is still being sent.'));
  const running = inflight.get(att.id);
  if (running) return running;
  const p = doFetch(msg, ctx, onProgress).finally(() => inflight.delete(att.id));
  inflight.set(att.id, p);
  return p;
}

async function doFetch(
  msg: EncryptedMessage,
  ctx: AttachmentKeyContext,
  onProgress?: (percent: number | null) => void
): Promise<DecryptedAttachment> {
  const att = msg.attachment!;
  const privateCandidates = collectKeys(ctx.myPrivateKeyJwk, ...(ctx.historicalPrivateKeys || []));
  const candidateKeys = collectKeys(ctx.peerPublicKeyJwk, msg.senderPublicKey, ctx.myPublicKeyJwk);
  if (privateCandidates.length === 0 || candidateKeys.length === 0) {
    throw new Error('Encryption keys not ready on this device. Unlock or restore your backup key first.');
  }

  let meta: EncryptedAttachmentMeta | undefined = att.decryptedMeta;
  if (!meta) {
    outer: for (const priv of privateCandidates) {
      for (const pub of candidateKeys) {
        try {
          meta = JSON.parse(
            await decryptTextFromPeer(att.encryptedMeta, att.encryptedMetaIv, priv, pub)
          ) as EncryptedAttachmentMeta;
          break outer;
        } catch {
          // next key pair
        }
      }
    }
  }

  const tryDecrypt = async (buf: ArrayBuffer): Promise<{ blob: Blob | null; err: unknown }> => {
    let err: unknown = null;
    for (const priv of privateCandidates) {
      for (const pub of candidateKeys) {
        try {
          return {
            blob: await decryptFileToBlobAuto(buf, meta?.mimeType || 'application/octet-stream', priv, pub),
            err: null,
          };
        } catch (e) {
          err = e;
        }
      }
    }
    return { blob: null, err };
  };

  const uid = ctx.currentUserId || '';
  const expectedSha = att.sha256Ciphertext?.toLowerCase() || null;
  let enc: ArrayBuffer | null = uid ? await getCachedEncryptedMediaBuffer(uid, att.id) : null;
  let fromCache = Boolean(enc);
  if (enc && expectedSha && (await sha256Hex(enc)) !== expectedSha) {
    enc = null;
    fromCache = false;
    if (uid) await removeCachedEncryptedMediaBuffer(uid, att.id);
  }

  let blob: Blob | null = null;
  let lastErr: unknown = null;
  if (enc) {
    onProgress?.(100);
    const r = await tryDecrypt(enc);
    blob = r.blob;
    lastErr = r.err;
    if (!blob && fromCache) {
      if (uid) await removeCachedEncryptedMediaBuffer(uid, att.id);
      enc = null;
      fromCache = false;
    }
  }

  if (!blob && !enc) {
    onProgress?.(0);
    enc = await apiDownloadBufferWithProgress(`/attachments/${att.id}/download`, (info) =>
      onProgress?.(info.percent)
    );
    if (expectedSha && (await sha256Hex(enc)) !== expectedSha) {
      throw new Error('Encrypted file integrity check failed (SHA-256 mismatch). Try again.');
    }
    const r = await tryDecrypt(enc);
    blob = r.blob;
    lastErr = r.err;
    if (blob && uid) {
      try {
        const prefs = await getOfflineCachePrefs(uid);
        const cat = classifyMediaCategory(meta?.mimeType, meta?.ext, att.mimeCategory);
        const allow =
          prefs.offlineAccessEnabled &&
          ((cat === 'image' && prefs.autoCacheImages) ||
            (cat === 'video' && prefs.autoCacheVideos) ||
            ((cat === 'document' || cat === 'other') && prefs.autoCacheAttachments));
        if (allow) {
          void cacheEncryptedMediaBuffer({
            userId: uid,
            attachmentId: att.id,
            conversationId: msg.conversationId,
            category: cat,
            buffer: enc,
          });
        }
      } catch {
        // caching is best-effort
      }
    }
  }

  if (!blob) {
    throw lastErr instanceof Error || lastErr instanceof DOMException
      ? lastErr
      : new Error('Unable to decrypt this file with this device key.');
  }
  // Round 36: photos/videos stay on this device; the cloud copy is removed once everyone has it.
  void afterMediaDecrypted({
    userId: uid,
    attachment: att,
    conversationId: msg.conversationId,
    buffer: enc,
    mimeType: meta?.mimeType,
    ext: meta?.ext,
    fromCache,
  });
  // Some decrypt paths return a generic type; give the viewer / <video> the real one.
  if (meta?.mimeType && blob.type !== meta.mimeType) {
    blob = blob.slice(0, blob.size, meta.mimeType);
  }
  const out: DecryptedAttachment = { blob, meta };
  rememberDecryptedAttachment(att.id, out);
  return out;
}
