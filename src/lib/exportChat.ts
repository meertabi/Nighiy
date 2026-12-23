import type { ConversationSummary, EncryptedMessage } from '../types/index.ts';
import { fetchDecryptedAttachment, type AttachmentKeyContext } from './attachmentMedia.ts';

export type ExportFormat = 'text' | 'json';

export interface ExportChatProgress {
  done: number;
  total: number;
  phase: 'messages' | 'media' | 'saving';
}

export interface ExportChatOptions {
  conversation: ConversationSummary;
  messages: EncryptedMessage[];
  currentUserId: string;
  format: ExportFormat;
  includeMedia: boolean;
  resolveSenderName: (senderId: string) => string;
  resolveText: (msg: EncryptedMessage) => Promise<string>;
  getPeerPublicKey: (msg: EncryptedMessage) => JsonWebKey | null | undefined;
  myPrivateKeyJwk?: JsonWebKey | null;
  myPublicKeyJwk?: JsonWebKey | null;
  historicalPrivateKeys?: JsonWebKey[];
  onProgress?: (progress: ExportChatProgress) => void;
  signal?: AbortSignal;
}

interface ExportMessageRecord {
  id: string;
  senderId: string;
  senderName: string;
  messageType: EncryptedMessage['messageType'];
  text: string;
  createdAt: string;
  editedAt: string | null;
  replyToId: string | null;
  attachment?: {
    id: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    exportedPath?: string;
  } | null;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatExportTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function sanitizeExportFileName(raw: string, fallback = 'file'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 80);
  return cleaned || fallback;
}

export function formatExportText(records: ExportMessageRecord[]): string {
  return records
    .map((r) => {
      const ts = formatExportTimestamp(r.createdAt);
      const parts: string[] = [];
      if (r.attachment) {
        const mediaNote = r.attachment.exportedPath
          ? `[Attachment: ${r.attachment.fileName} -> ${r.attachment.exportedPath}]`
          : `[Attachment: ${r.attachment.fileName}]`;
        parts.push(mediaNote);
      }
      if (r.text) parts.push(r.text);
      const body = parts.join(' ').trim() || '(empty message)';
      return `[${ts}] ${r.senderName}: ${body}`;
    })
    .join('\n');
}

async function saveBlobToDevice(blob: Blob, fileName: string, mimeType: string): Promise<void> {
  if (typeof window === 'undefined') return;
  const picker = (
    window as Window & {
      showSaveFilePicker?: (opts: {
        suggestedName?: string;
        types?: Array<{ description?: string; accept: Record<string, string[]> }>;
      }) => Promise<{
        createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void> }>;
      }>;
    }
  ).showSaveFilePicker;

  if (typeof picker === 'function') {
    try {
      const extMatch = fileName.match(/(\.[a-z0-9]+)$/i);
      const ext = extMatch ? extMatch[1].toLowerCase() : '.txt';
      const handle = await picker({
        suggestedName: fileName,
        types: [{ description: 'Chat export', accept: { [mimeType]: [ext] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      // Fall through to anchor download if File System Access API fails (e.g. WebView)
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

export async function exportChat(options: ExportChatOptions): Promise<{
  fileName: string;
  messageCount: number;
  mediaCount: number;
}> {
  const {
    conversation,
    messages,
    currentUserId,
    format,
    includeMedia,
    resolveSenderName,
    resolveText,
    getPeerPublicKey,
    myPrivateKeyJwk,
    myPublicKeyJwk,
    historicalPrivateKeys,
    onProgress,
    signal,
  } = options;

  const eligible = messages
    .filter((m) => !m.deletedForEveryone && !m.id.startsWith('temp-'))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

  const mediaCandidates = includeMedia
    ? eligible.filter((m) => Boolean(m.attachment && m.attachment.id))
    : [];
  const totalSteps = eligible.length + mediaCandidates.length;
  let doneSteps = 0;

  const records: ExportMessageRecord[] = [];
  for (const msg of eligible) {
    if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
    let text = msg.plaintext || '';
    if (!text && !msg.decryptionError) {
      try {
        text = await resolveText(msg);
      } catch {
        text = '';
      }
    }
    const meta = msg.attachment?.decryptedMeta;
    records.push({
      id: msg.id,
      senderId: msg.senderId,
      senderName: resolveSenderName(msg.senderId),
      messageType: msg.messageType,
      text: text.trim(),
      createdAt: msg.createdAt,
      editedAt: msg.editedAt ?? null,
      replyToId: msg.replyToId ?? null,
      attachment: msg.attachment
        ? {
            id: msg.attachment.id,
            fileName: meta?.fileName || `attachment-${msg.attachment.id.slice(0, 8)}`,
            mimeType: meta?.mimeType || 'application/octet-stream',
            sizeBytes: meta?.fileSize || msg.attachment.fileSizeBytes || 0,
          }
        : null,
    });
    doneSteps += 1;
    onProgress?.({ done: doneSteps, total: Math.max(1, totalSteps), phase: 'messages' });
  }

  const title = conversation.isSelfChat
    ? 'Saved Messages'
    : conversation.peer.displayName || conversation.peer.username || 'chat';
  const baseName = `${sanitizeExportFileName(title, 'chat')}-${new Date().toISOString().slice(0, 10)}`;
  const dataExt = format === 'json' ? 'json' : 'txt';
  const dataMime = format === 'json' ? 'application/json' : 'text/plain;charset=utf-8';

  const buildDataString = () => {
    if (format === 'json') {
      return JSON.stringify(
        {
          conversation: {
            id: conversation.id,
            title,
            isGroup: Boolean(conversation.isGroup),
            isSelfChat: Boolean(conversation.isSelfChat),
            exportedAt: new Date().toISOString(),
          },
          messages: records,
        },
        null,
        2
      );
    }
    return formatExportText(records);
  };

  if (!includeMedia || mediaCandidates.length === 0) {
    const fileName = `${baseName}.${dataExt}`;
    onProgress?.({ done: totalSteps, total: Math.max(1, totalSteps), phase: 'saving' });
    const blob = new Blob([buildDataString()], { type: dataMime });
    await saveBlobToDevice(blob, fileName, dataMime);
    return { fileName, messageCount: records.length, mediaCount: 0 };
  }

  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  let mediaCount = 0;

  for (let i = 0; i < eligible.length; i += 1) {
    const msg = eligible[i];
    if (!msg.attachment) continue;
    if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
    const record = records[i];
    const keyCtx: AttachmentKeyContext = {
      currentUserId,
      myPrivateKeyJwk,
      myPublicKeyJwk,
      historicalPrivateKeys,
      peerPublicKeyJwk: getPeerPublicKey(msg),
    };
    try {
      const dec = await fetchDecryptedAttachment(msg, keyCtx);
      const safeName = sanitizeExportFileName(
        dec.meta?.fileName || record.attachment?.fileName || 'file',
        'file'
      );
      const zipPath = `media/${String(mediaCount + 1).padStart(3, '0')}-${safeName}`;
      zip.file(zipPath, dec.blob);
      if (record.attachment) {
        record.attachment.exportedPath = zipPath;
      }
      mediaCount += 1;
    } catch {
      // Skip individual media items that cannot be fetched/decrypted offline
    }
    doneSteps += 1;
    onProgress?.({ done: doneSteps, total: Math.max(1, totalSteps), phase: 'media' });
  }

  zip.file(`chat.${dataExt}`, buildDataString());
  onProgress?.({ done: totalSteps, total: Math.max(1, totalSteps), phase: 'saving' });
  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const fileName = `${baseName}.zip`;
  await saveBlobToDevice(zipBlob, fileName, 'application/zip');
  return { fileName, messageCount: records.length, mediaCount };
}
