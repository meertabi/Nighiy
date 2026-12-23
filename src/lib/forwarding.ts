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
  if (message.deletedForEveryone || message.isViewOnce) return false;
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
