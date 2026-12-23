import { keepableCategory, keepMediaOnDevice } from './mediaKeeper.ts';
import { buildMediaInfo, type MediaInfo } from './mediaLayout.ts';
import { PINNED_MEDIA_MAX_BYTES } from './offlineStore.ts';
import type { EncryptedMessage } from '../types/index.ts';
import {
  ApiError,
  apiRequest,
  getAuthToken,
  notifyRateLimited,
  parseRetryAfterHeader,
} from './api.ts';
import {
  PLAINTEXT_CHUNK_SIZE,
  computeChunkedEncryptionPlan,
  encryptAttachmentMetadata,
  encryptSingleFileChunk,
  encryptTextForPeer,
} from './crypto.ts';

export type UploadLifecycleState =
  | 'idle'
  | 'initializing'
  | 'uploading'
  | 'paused'
  | 'completing'
  | 'completed'
  | 'error'
  | 'cancelled';

export interface ResumableUploadProgress {
  state: UploadLifecycleState;
  percent: number;
  uploadedBytes: number;
  totalBytes: number;
  currentChunk: number;
  totalChunks: number;
  errorMessage?: string;
}

export interface ResumableUploadParams {
  file: File;
  conversationId: string;
  caption: string;
  originalExt: string;
  mimeCategory: 'image' | 'document';
  replyToId: string | null;
  myPrivateKeyJwk: JsonWebKey;
  myPublicKeyJwk: JsonWebKey;
  peerPublicKeyJwk: JsonWebKey;
  onProgress: (info: ResumableUploadProgress) => void;
  /** Round 37: photos / videos picked together share this id (inside the E2EE meta) -> one album. */
  albumId?: string;
  /** Round 39: a sticker made from a photo (drawn without a bubble; flag travels inside the E2EE meta). */
  sticker?: boolean;
  /** Round 40: sticker from an imported pack -> "<packId>:<index>:<fmt>" so the receiver can add the pack. */
  stickerPack?: string;
  /** Round 41: size / duration / preview already measured for the optimistic bubble (skip measuring twice). */
  mediaInfo?: MediaInfo | Promise<MediaInfo>;
  /** Round 41: the optimistic bubble's client id -> the server message carries it (dedupe, stable bubble). */
  clientMessageId?: string;
  /** R54 Task 8: view-once media message (atomic single-open enforced server-side). */
  isViewOnce?: boolean;
}

export class ResumableEncryptedUploader {
  private params: ResumableUploadParams;
  private uploadId: string | null = null;
  private nextChunkIndex = 0;
  private uploadedBytes = 0;
  private totalChunks = 1;
  private expectedEncryptedSize = 0;
  private framingChunkSize = PLAINTEXT_CHUNK_SIZE + 64;
  private state: UploadLifecycleState = 'idle';
  private paused = false;
  private cancelled = false;
  private activeXhr: XMLHttpRequest | null = null;
  /** Round 36: encrypted chunks of a photo/video, so the sender keeps a device copy after upload. */
  private keptChunks: Map<number, Uint8Array> | null = null;

  constructor(params: ResumableUploadParams) {
    this.params = params;
    const plan = computeChunkedEncryptionPlan(params.file.size);
    this.totalChunks = plan.totalChunks;
    this.expectedEncryptedSize = plan.expectedEncryptedSize;
    this.framingChunkSize = plan.framingChunkSize;
    const keepCat = keepableCategory(params.file.type, params.originalExt, params.mimeCategory);
    if (keepCat && plan.expectedEncryptedSize <= Math.min(PINNED_MEDIA_MAX_BYTES, 150 * 1024 * 1024)) {
      this.keptChunks = new Map();
    }
  }

  /** After a successful upload: store the exact encrypted file on this device and report it. */
  private async keepSentCopy(message: EncryptedMessage): Promise<void> {
    const chunks = this.keptChunks;
    this.keptChunks = null;
    try {
      const att = message.attachment;
      if (!chunks || !att?.id || chunks.size !== this.totalChunks) return;
      let total = 0;
      for (let i = 0; i < this.totalChunks; i += 1) {
        const c = chunks.get(i);
        if (!c) return;
        total += c.byteLength;
      }
      const out = new Uint8Array(total);
      let off = 0;
      for (let i = 0; i < this.totalChunks; i += 1) {
        const c = chunks.get(i)!;
        out.set(c, off);
        off += c.byteLength;
      }
      const buffer = out.buffer;
      if (att.sha256Ciphertext) {
        const digest = await crypto.subtle.digest('SHA-256', buffer);
        const hex = Array.from(new Uint8Array(digest))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
        if (hex !== att.sha256Ciphertext.toLowerCase()) return; // never keep a copy that differs
      }
      const category = keepableCategory(this.params.file.type, this.params.originalExt, this.params.mimeCategory);
      if (!category || !message.senderId) return;
      await keepMediaOnDevice({
        userId: message.senderId,
        attachmentId: att.id,
        conversationId: message.conversationId,
        category,
        buffer,
      });
    } catch {
      // best-effort: without the report the server just keeps the file (normal retention)
    }
  }

  private emit(extra?: Partial<ResumableUploadProgress>) {
    const pct =
      this.expectedEncryptedSize > 0
        ? Math.min(100, Math.round((this.uploadedBytes / this.expectedEncryptedSize) * 100))
        : 0;
    this.params.onProgress({
      state: this.state,
      percent: pct,
      uploadedBytes: this.uploadedBytes,
      totalBytes: this.expectedEncryptedSize,
      currentChunk: this.nextChunkIndex,
      totalChunks: this.totalChunks,
      ...extra,
    });
  }

  async start(): Promise<EncryptedMessage | null> {
    this.paused = false;
    this.cancelled = false;

    try {
      if (!this.uploadId) {
        this.state = 'initializing';
        this.emit();

        const { ciphertext, iv } = await encryptTextForPeer(
          this.params.caption,
          this.params.myPrivateKeyJwk,
          this.params.peerPublicKeyJwk
        );

        // Round 37: size / duration / tiny preview for photos & videos (encrypted with the rest of the meta).
        const mediaInfo = await Promise.resolve(this.params.mediaInfo ?? buildMediaInfo(this.params.file)).catch(() => ({}));
        const metaJson = JSON.stringify({
          fileName: this.params.file.name,
          mimeType: this.params.file.type || 'application/octet-stream',
          fileSize: this.params.file.size,
          ext: this.params.originalExt,
          ...mediaInfo,
          ...(this.params.albumId ? { album: this.params.albumId } : {}),
          ...(this.params.sticker ? { sticker: true } : {}),
          ...(this.params.sticker && this.params.stickerPack ? { stickerPack: this.params.stickerPack } : {}),
        });

        const { encryptedMeta, encryptedMetaIv } = await encryptAttachmentMetadata(
          metaJson,
          this.params.myPrivateKeyJwk,
          this.params.peerPublicKeyJwk
        );

        const initRes = await apiRequest<{
          uploadId: string;
          chunkSize: number;
          totalChunks: number;
          nextChunkIndex: number;
          uploadedBytes: number;
          expectedEncryptedSize: number;
        }>('/attachments/upload/init', {
          method: 'POST',
          body: JSON.stringify({
            conversationId: this.params.conversationId,
            ciphertext,
            iv,
            senderPublicKey: this.params.myPublicKeyJwk,
            encryptedMeta,
            encryptedMetaIv,
            originalExt: this.params.originalExt,
            mimeCategory: this.params.mimeCategory,
            expectedEncryptedSize: this.expectedEncryptedSize,
            originalFileSize: this.params.file.size,
            chunkSize: this.framingChunkSize,
            totalChunks: this.totalChunks,
            replyToId: this.params.replyToId,
            clientMessageId: this.params.clientMessageId || crypto.randomUUID(),
            fileNameHint: this.params.file.name,
            recoveryPlaintext: this.params.caption,
            isViewOnce: Boolean(this.params.isViewOnce),
          }),
        });

        this.uploadId = initRes.uploadId;
        this.nextChunkIndex = initRes.nextChunkIndex;
        this.uploadedBytes = initRes.uploadedBytes;
        this.totalChunks = initRes.totalChunks;
      } else {
        // Resuming an existing upload session — sync exact offset from server
        const statusRes = await apiRequest<{
          status: string;
          nextChunkIndex: number;
          uploadedBytes: number;
        }>(`/attachments/upload/${this.uploadId}/status`);
        if (statusRes.status === 'cancelled') {
          this.state = 'cancelled';
          this.emit();
          return null;
        }
        this.nextChunkIndex = statusRes.nextChunkIndex;
        this.uploadedBytes = statusRes.uploadedBytes;
      }

      this.state = 'uploading';
      this.emit();

      while (this.nextChunkIndex < this.totalChunks) {
        if (this.cancelled) {
          this.state = 'cancelled';
          this.emit();
          return null;
        }
        if (this.paused) {
          this.state = 'paused';
          this.emit();
          return null;
        }

        const idx = this.nextChunkIndex;
        const startByte = idx * PLAINTEXT_CHUNK_SIZE;
        const endByte = Math.min(this.params.file.size, startByte + PLAINTEXT_CHUNK_SIZE);
        const plainSlice = await this.params.file.slice(startByte, endByte).arrayBuffer();

        if (this.cancelled || this.paused) {
          this.state = this.cancelled ? 'cancelled' : 'paused';
          this.emit();
          return null;
        }

        const encryptedChunk = await encryptSingleFileChunk(
          plainSlice,
          idx,
          this.params.myPrivateKeyJwk,
          this.params.peerPublicKeyJwk
        );

        if (this.keptChunks) this.keptChunks.set(idx, encryptedChunk);
        const baseOffset = this.uploadedBytes;
        const res = await this.uploadChunkWithRetry(idx, encryptedChunk, (loaded) => {
          const tempUploaded = Math.min(this.expectedEncryptedSize, baseOffset + loaded);
          const pct = Math.min(100, Math.round((tempUploaded / this.expectedEncryptedSize) * 100));
          this.params.onProgress({
            state: 'uploading',
            percent: pct,
            uploadedBytes: tempUploaded,
            totalBytes: this.expectedEncryptedSize,
            currentChunk: idx,
            totalChunks: this.totalChunks,
          });
        });

        if (this.cancelled || this.paused) {
          this.state = this.cancelled ? 'cancelled' : 'paused';
          this.emit();
          return null;
        }

        this.nextChunkIndex = res.nextChunkIndex;
        this.uploadedBytes = res.uploadedBytes;
        this.emit();
      }

      this.state = 'completing';
      this.emit();

      const completed = await apiRequest<{ message: EncryptedMessage }>(
        `/attachments/upload/${this.uploadId}/complete`,
        { method: 'POST' }
      );

      this.state = 'completed';
      this.uploadedBytes = this.expectedEncryptedSize;
      this.emit();
      void this.keepSentCopy(completed.message);
      return completed.message;
    } catch (err) {
      if (this.cancelled) {
        this.state = 'cancelled';
        this.emit();
        return null;
      }
      if (this.paused) {
        this.state = 'paused';
        this.emit();
        return null;
      }
      const message = err instanceof Error ? err.message : 'Encrypted upload failed.';
      this.state = 'error';
      this.emit({ errorMessage: message });
      throw err;
    }
  }

  pause(): void {
    this.paused = true;
    this.state = 'paused';
    if (this.activeXhr) {
      this.activeXhr.abort();
      this.activeXhr = null;
    }
    this.emit();
  }

  async resume(): Promise<EncryptedMessage | null> {
    if (this.cancelled) return null;
    return this.start();
  }

  async retry(): Promise<EncryptedMessage | null> {
    if (this.cancelled) return null;
    return this.start();
  }

  async cancel(): Promise<void> {
    this.cancelled = true;
    this.paused = false;
    this.state = 'cancelled';
    if (this.activeXhr) {
      this.activeXhr.abort();
      this.activeXhr = null;
    }
    if (this.uploadId) {
      try {
        await apiRequest(`/attachments/upload/${this.uploadId}`, { method: 'DELETE' });
      } catch {
        // Ignore cleanup failure
      }
    }
    this.emit();
  }

  private async uploadChunkWithRetry(
    chunkIndex: number,
    chunkBytes: Uint8Array,
    onChunkBytesProgress: (loadedBytes: number) => void
  ): Promise<{ nextChunkIndex: number; uploadedBytes: number }> {
    const backoffMs = [600, 1500, 3000];
    let lastError: unknown = null;

    for (let attempt = 0; attempt <= backoffMs.length; attempt++) {
      if (this.paused || this.cancelled) {
        throw new Error(this.cancelled ? 'Upload cancelled.' : 'Upload paused.');
      }
      try {
        return await this.sendChunkOnce(chunkIndex, chunkBytes, onChunkBytesProgress);
      } catch (err) {
        lastError = err;
        if (this.paused || this.cancelled) {
          throw err;
        }
        // Handle 429 with Retry-After backoff; do not retry other 4xx policy errors
        if (err instanceof ApiError && err.status === 429) {
          if (attempt < backoffMs.length) {
            const retryMs = Math.min(
              60_000,
              Math.max((err.retryAfterSec || 2) * 1000, backoffMs[attempt])
            );
            await new Promise((r) => window.setTimeout(r, retryMs));
            continue;
          }
          throw err;
        }
        if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
          throw err;
        }
        if (attempt < backoffMs.length) {
          await new Promise((r) => window.setTimeout(r, backoffMs[attempt]));
        }
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Chunk upload failed after retries.');
  }

  private sendChunkOnce(
    chunkIndex: number,
    chunkBytes: Uint8Array,
    onChunkBytesProgress: (loadedBytes: number) => void
  ): Promise<{ nextChunkIndex: number; uploadedBytes: number }> {
    return new Promise((resolve, reject) => {
      if (!this.uploadId) {
        reject(new Error('Upload session not initialized.'));
        return;
      }

      const xhr = new XMLHttpRequest();
      this.activeXhr = xhr;
      xhr.open(
        'PUT',
        `/api/attachments/upload/${encodeURIComponent(this.uploadId)}/chunk?chunkIndex=${chunkIndex}`
      );
      xhr.withCredentials = true;
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
      const token = getAuthToken();
      if (token) {
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      }

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable) {
          onChunkBytesProgress(evt.loaded);
        }
      };

      xhr.onload = () => {
        this.activeXhr = null;
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const parsed = JSON.parse(xhr.responseText) as {
              nextChunkIndex: number;
              uploadedBytes: number;
            };
            resolve(parsed);
          } catch {
            reject(new ApiError('Invalid server response for chunk upload.', xhr.status));
          }
        } else {
          const retryAfterSec =
            xhr.status === 429
              ? parseRetryAfterHeader(xhr.getResponseHeader('Retry-After'))
              : null;
          let errMsg =
            xhr.status === 429
              ? 'Too many requests. Please wait a moment and try again.'
              : `Chunk upload failed (${xhr.status})`;
          try {
            const parsed = JSON.parse(xhr.responseText) as { error?: string };
            if (parsed.error) errMsg = parsed.error;
          } catch {
            // Ignore
          }
          if (xhr.status === 429) {
            notifyRateLimited(retryAfterSec, errMsg);
          }
          reject(new ApiError(errMsg, xhr.status, retryAfterSec));
        }
      };

      xhr.onabort = () => {
        this.activeXhr = null;
        reject(new Error(this.cancelled ? 'Upload cancelled.' : 'Upload paused.'));
      };

      xhr.onerror = () => {
        this.activeXhr = null;
        reject(new ApiError('Network connection lost during encrypted upload.', 0));
      };

      const rawCopy = new Uint8Array(chunkBytes.byteLength);
      rawCopy.set(chunkBytes);
      xhr.send(rawCopy.buffer);
    });
  }
}
