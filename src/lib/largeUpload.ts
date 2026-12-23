/**
 * R54 Task 1 — Direct-to-B2 encrypted multipart uploader for large files (30 MB+).
 *
 * Files are encrypted on-device using existing AES-GCM helpers in crypto.ts BEFORE any byte
 * leaves the browser. Encrypted parts go directly to Backblaze B2 upload URLs so the app
 * server never handles more than a few KB of metadata per request.
 */
import { apiRequest } from './api.ts';
import {
  encryptAttachmentMetadata,
  encryptSingleFileChunk,
  encryptTextForPeer,
} from './crypto.ts';
import type { EncryptedMessage } from '../types/index.ts';

const RESUME_KEY_PREFIX = 'p2p_large_up_v1:';
const DEFAULT_PART_SIZE = 10 * 1024 * 1024; // 10 MiB per B2 part

export interface LargeUploadProgress {
  phase: 'initializing' | 'uploading' | 'completing' | 'completed' | 'error';
  percent: number;
  currentPart: number;
  totalParts: number;
  uploadedBytes: number;
  totalBytes: number;
  errorMessage?: string;
}

interface StoredLargeResume {
  uploadId: string;
  fileName: string;
  fileSize: number;
  lastModified: number;
  partSize: number;
  totalParts: number;
  completedParts: Record<number, string>; // partNumber -> sha1 hex
}

function resumeStorageKey(convId: string, file: File): string {
  return `${RESUME_KEY_PREFIX}${convId}:${file.name}:${file.size}:${file.lastModified}`;
}

function loadResume(convId: string, file: File): StoredLargeResume | null {
  try {
    const raw = window.localStorage.getItem(resumeStorageKey(convId, file));
    return raw ? (JSON.parse(raw) as StoredLargeResume) : null;
  } catch {
    return null;
  }
}

function saveResume(convId: string, file: File, state: StoredLargeResume): void {
  try {
    window.localStorage.setItem(resumeStorageKey(convId, file), JSON.stringify(state));
  } catch {
    // ignore storage errors
  }
}

function clearResume(convId: string, file: File): void {
  try {
    window.localStorage.removeItem(resumeStorageKey(convId, file));
  } catch {
    // ignore
  }
}

async function sha1Hex(bytes: Uint8Array): Promise<string> {
  const buf = new Uint8Array(bytes.byteLength);
  buf.set(bytes);
  const digest = await crypto.subtle.digest('SHA-1', buf.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function uploadPartToB2(
  uploadUrl: string,
  authorizationToken: string,
  partNumber: number,
  bytes: Uint8Array,
  sha1: string,
  onProgress?: (loaded: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', uploadUrl);
    xhr.setRequestHeader('Authorization', authorizationToken);
    xhr.setRequestHeader('X-Bz-Part-Number', String(partNumber));
    xhr.setRequestHeader('X-Bz-Content-Sha1', sha1);
    xhr.setRequestHeader('Content-Type', 'b2/x-auto');

    if (onProgress) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress(e.loaded);
      };
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(`B2 part upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Network error uploading directly to B2.'));
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    xhr.send(copy.buffer);
  });
}

export async function getLargeFileThresholdBytes(): Promise<{
  thresholdBytes: number;
  maxBytes: number;
  b2Configured: boolean;
}> {
  try {
    const cfg = await apiRequest<{
      b2Configured: boolean;
      thresholdMb: number;
      maxMb: number;
    }>('/attachments/large/config');
    return {
      b2Configured: Boolean(cfg.b2Configured),
      thresholdBytes: (cfg.thresholdMb || 30) * 1024 * 1024,
      maxBytes: (cfg.maxMb || 500) * 1024 * 1024,
    };
  } catch {
    return {
      b2Configured: false,
      thresholdBytes: 30 * 1024 * 1024,
      maxBytes: 500 * 1024 * 1024,
    };
  }
}

export async function uploadLargeFileDirectToB2(params: {
  file: File;
  conversationId: string;
  caption: string;
  originalExt: string;
  mimeCategory: 'image' | 'document';
  replyToId: string | null;
  myPrivateKeyJwk: JsonWebKey;
  myPublicKeyJwk: JsonWebKey;
  peerPublicKeyJwk: JsonWebKey;
  isViewOnce?: boolean;
  onProgress: (info: LargeUploadProgress) => void;
}): Promise<{ message: EncryptedMessage; linkPath: string; expiresAt: string }> {
  const { file, conversationId } = params;
  const partSize = DEFAULT_PART_SIZE;
  const totalParts = Math.max(1, Math.ceil(file.size / partSize));

  params.onProgress({
    phase: 'initializing',
    percent: 0,
    currentPart: 0,
    totalParts,
    uploadedBytes: 0,
    totalBytes: file.size,
  });

  // Encrypt caption + metadata on-device before calling the server.
  let resume = loadResume(conversationId, file);
  let partUrls = new Map<number, { uploadUrl: string; authorizationToken: string }>();

  if (!resume) {
    const { ciphertext, iv } = await encryptTextForPeer(
      params.caption,
      params.myPrivateKeyJwk,
      params.peerPublicKeyJwk
    );
    const metaJson = JSON.stringify({
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      fileSize: file.size,
      ext: params.originalExt,
      largeLink: true,
    });
    const { encryptedMeta, encryptedMetaIv } = await encryptAttachmentMetadata(
      metaJson,
      params.myPrivateKeyJwk,
      params.peerPublicKeyJwk
    );

    // Account for AES-GCM framing overhead (~64 bytes per part).
    const estimatedEncryptedSize = file.size + totalParts * 64;
    const startRes = await apiRequest<{
      uploadId: string;
      partSize: number;
      totalParts: number;
      parts: Array<{ partNumber: number; uploadUrl: string; authorizationToken: string }>;
    }>('/attachments/large/start', {
      method: 'POST',
      body: JSON.stringify({
        conversationId,
        expectedEncryptedSize: estimatedEncryptedSize,
        partSize,
        mimeCategory: params.mimeCategory,
        originalExt: params.originalExt,
        fileNameHint: file.name,
        mimeType: file.type || 'application/octet-stream',
        ciphertext,
        iv,
        senderPublicKey: params.myPublicKeyJwk,
        encryptedMeta,
        encryptedMetaIv,
        replyToId: params.replyToId,
        clientMessageId: crypto.randomUUID(),
        isViewOnce: Boolean(params.isViewOnce),
      }),
    });

    resume = {
      uploadId: startRes.uploadId,
      fileName: file.name,
      fileSize: file.size,
      lastModified: file.lastModified,
      partSize: startRes.partSize,
      totalParts: startRes.totalParts,
      completedParts: {},
    };
    saveResume(conversationId, file, resume);
    for (const p of startRes.parts) {
      partUrls.set(p.partNumber, { uploadUrl: p.uploadUrl, authorizationToken: p.authorizationToken });
    }
  } else {
    // Resume existing upload session from server state.
    try {
      const status = await apiRequest<{
        status: string;
        uploadedParts: Array<{ partNumber: number; sha1: string }>;
      }>(`/attachments/large/${encodeURIComponent(resume.uploadId)}/status`);
      if (status.status !== 'uploading') {
        clearResume(conversationId, file);
        return uploadLargeFileDirectToB2(params);
      }
      for (const p of status.uploadedParts) {
        resume.completedParts[p.partNumber] = p.sha1;
      }
      saveResume(conversationId, file, resume);
    } catch {
      clearResume(conversationId, file);
      return uploadLargeFileDirectToB2(params);
    }
  }

  let completedBytes = 0;
  for (let p = 1; p <= resume.totalParts; p += 1) {
    const start = (p - 1) * resume.partSize;
    const end = Math.min(file.size, start + resume.partSize);
    if (resume.completedParts[p]) {
      completedBytes += end - start;
      continue;
    }

    let urlEntry = partUrls.get(p);
    if (!urlEntry) {
      const batchNums: number[] = [];
      for (let k = p; k <= Math.min(resume.totalParts, p + 7); k += 1) {
        if (!resume.completedParts[k]) batchNums.push(k);
      }
      const minted = await apiRequest<{
        parts: Array<{ partNumber: number; uploadUrl: string; authorizationToken: string }>;
      }>(`/attachments/large/${encodeURIComponent(resume.uploadId)}/parts`, {
        method: 'POST',
        body: JSON.stringify({ partNumbers: batchNums }),
      });
      for (const item of minted.parts) {
        partUrls.set(item.partNumber, {
          uploadUrl: item.uploadUrl,
          authorizationToken: item.authorizationToken,
        });
      }
      urlEntry = partUrls.get(p);
    }
    if (!urlEntry) {
      throw new Error(`Could not obtain upload URL for part ${p}.`);
    }

    const slice = await file.slice(start, end).arrayBuffer();
    const encryptedBytes = await encryptSingleFileChunk(
      slice,
      p - 1,
      params.myPrivateKeyJwk,
      params.peerPublicKeyJwk
    );
    const sha1 = await sha1Hex(encryptedBytes);

    let uploaded = false;
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await uploadPartToB2(
          urlEntry.uploadUrl,
          urlEntry.authorizationToken,
          p,
          encryptedBytes,
          sha1,
          (loaded) => {
            const totalLoaded = Math.min(file.size, completedBytes + Math.min(end - start, loaded));
            params.onProgress({
              phase: 'uploading',
              percent: Math.round((totalLoaded / Math.max(1, file.size)) * 100),
              currentPart: p,
              totalParts: resume!.totalParts,
              uploadedBytes: totalLoaded,
              totalBytes: file.size,
            });
          }
        );
        uploaded = true;
        break;
      } catch (err) {
        lastErr = err;
        // Refresh part URL on retry in case token expired.
        if (attempt < 2) {
          const refreshed = await apiRequest<{
            parts: Array<{ partNumber: number; uploadUrl: string; authorizationToken: string }>;
          }>(`/attachments/large/${encodeURIComponent(resume.uploadId)}/parts`, {
            method: 'POST',
            body: JSON.stringify({ partNumbers: [p] }),
          }).catch(() => null);
          if (refreshed?.parts?.[0]) {
            urlEntry = {
              uploadUrl: refreshed.parts[0].uploadUrl,
              authorizationToken: refreshed.parts[0].authorizationToken,
            };
          }
          await new Promise((r) => window.setTimeout(r, 800 * (attempt + 1)));
        }
      }
    }
    if (!uploaded) {
      throw lastErr instanceof Error ? lastErr : new Error(`Failed uploading part ${p}.`);
    }

    resume.completedParts[p] = sha1;
    saveResume(conversationId, file, resume);
    completedBytes += end - start;

    await apiRequest(`/attachments/large/${encodeURIComponent(resume.uploadId)}/part-ack`, {
      method: 'POST',
      body: JSON.stringify({ partNumber: p, sha1, sizeBytes: encryptedBytes.byteLength }),
    }).catch(() => undefined);
  }

  params.onProgress({
    phase: 'completing',
    percent: 99,
    currentPart: resume.totalParts,
    totalParts: resume.totalParts,
    uploadedBytes: file.size,
    totalBytes: file.size,
  });

  const partSha1Array: string[] = [];
  for (let p = 1; p <= resume.totalParts; p += 1) {
    partSha1Array.push(resume.completedParts[p]);
  }

  const finished = await apiRequest<{
    message: EncryptedMessage;
    linkPath: string;
    expiresAt: string;
  }>(`/attachments/large/${encodeURIComponent(resume.uploadId)}/complete`, {
    method: 'POST',
    body: JSON.stringify({ partSha1Array }),
  });

  clearResume(conversationId, file);
  params.onProgress({
    phase: 'completed',
    percent: 100,
    currentPart: resume.totalParts,
    totalParts: resume.totalParts,
    uploadedBytes: file.size,
    totalBytes: file.size,
  });
  return finished;
}

/** Builds a link URL. When shareKey is provided, appends it in the URL fragment (#k=) so it never reaches the server. */
export function buildLargeFileShareUrl(token: string, shareKey?: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const base = `${origin}/d/${encodeURIComponent(token)}`;
  return shareKey ? `${base}#k=${encodeURIComponent(shareKey)}` : base;
}
