/**
 * Round 37: Telegram-style album bubble - 2-10 photos / videos that were sent together drawn as one grid.
 * Every tile keeps its pixel aspect ratio (object-fit: cover, never stretched), shows the tiny encrypted
 * blur preview until the real photo is decrypted on this device, and opens the full-screen viewer.
 * Long-press / right-click on a tile opens the message menu for that item (data-album-msg-id).
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, Play } from 'lucide-react';
import type { EncryptedMessage } from '../types/index.ts';
import {
  fetchDecryptedAttachment,
  peekDecryptedAttachment,
  peekLocalByClientId,
  type AttachmentKeyContext,
} from '../lib/attachmentMedia.ts';
import { useOutgoingView } from '../lib/outgoingMedia.ts';
import { UploadProgressRing } from './UploadProgressRing.tsx';
import { formatMediaDuration, layoutAlbum, mediaDesignWidth, readMediaInfo } from '../lib/mediaLayout.ts';
import { classifyMediaCategory } from '../lib/validation.ts';

function isVideoMessage(m: EncryptedMessage): boolean {
  const meta = m.attachment?.decryptedMeta;
  return classifyMediaCategory(meta?.mimeType, meta?.ext, m.attachment?.mimeCategory) === 'video';
}

function AlbumTileMedia({ message, keyCtx }: { message: EncryptedMessage; keyCtx: AttachmentKeyContext }) {
  const info = readMediaInfo(message.attachment?.decryptedMeta);
  const video = isVideoMessage(message);
  const [url, setUrl] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const upload = useOutgoingView(message.clientId);

  useEffect(() => {
    if (video || !message.attachment || message.deletedForEveryone) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    const hit = peekDecryptedAttachment(message.attachment.id) || peekLocalByClientId(message.clientId);
    const job = hit ? Promise.resolve(hit) : fetchDecryptedAttachment(message, keyCtx);
    job
      .then((res) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(res.blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    // keys change rarely; the attachment id identifies the file
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message.attachment?.id, video, keyCtx.myPrivateKeyJwk]);

  return (
    <>
      {info.thumb && (
        <img
          src={info.thumb}
          alt=""
          aria-hidden="true"
          draggable={false}
          className={`absolute inset-0 w-full h-full object-cover ${video ? '' : 'scale-110 blur-md'} transition-opacity duration-300 ${
            loaded ? 'opacity-0' : 'opacity-100'
          }`}
        />
      )}
      {!video && url && (
        <img
          src={url}
          alt={message.attachment?.decryptedMeta?.fileName || 'Photo'}
          draggable={false}
          onLoad={() => setLoaded(true)}
          className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-300 ${loaded ? 'opacity-100' : 'opacity-0'}`}
        />
      )}
      {video && !info.thumb && <span className="absolute inset-0 bg-gradient-to-br from-slate-700 via-slate-800 to-black" />}
      {upload && (
        <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <UploadProgressRing clientId={message.clientId} size={40} />
        </span>
      )}
      {!video && !url && !failed && !upload && (
        <span className="absolute inset-0 flex items-center justify-center">
          <Loader2 className="w-5 h-5 text-white/90 animate-spin drop-shadow" />
        </span>
      )}
      {failed && !url && (
        <span className="absolute inset-0 flex items-center justify-center bg-black/20 text-[10px] text-white font-medium text-center px-1">
          Unavailable
        </span>
      )}
      {video && (
        <>
          {!upload && (
          <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="w-11 h-11 rounded-full bg-black/45 backdrop-blur-sm border border-white/25 flex items-center justify-center">
              <Play className="w-5 h-5 fill-white text-white ml-0.5" />
            </span>
          </span>
          )}
          {info.dur && (
            <span className="absolute left-1.5 top-1.5 px-1.5 py-0.5 rounded-full bg-black/50 text-white text-[10.5px] font-medium tabular-nums pointer-events-none">
              {formatMediaDuration(info.dur)}
            </span>
          )}
        </>
      )}
    </>
  );
}

export function MediaAlbum({
  messages,
  keyCtx,
  onOpenMedia,
  overlay,
}: {
  messages: EncryptedMessage[];
  keyCtx: AttachmentKeyContext;
  onOpenMedia?: (messageId: string) => void;
  /** Time / ticks pill drawn on the last tile (when the album has no caption). */
  overlay?: React.ReactNode;
}) {
  const width = mediaDesignWidth();
  const layout = useMemo(
    () => layoutAlbum(messages.map((m) => readMediaInfo(m.attachment?.decryptedMeta)), width, 2),
    [messages, width]
  );
  const n = messages.length;
  return (
    <div
      className="relative overflow-hidden rounded-[14px] bg-black/[0.06] dark:bg-white/[0.06]"
      style={{ width: layout.width, maxWidth: '100%', aspectRatio: `${layout.width} / ${layout.height}` }}
      data-no-dblclick-reply="true"
      data-media-album="true"
    >
      {messages.map((m, i) => {
        const t = layout.tiles[i];
        if (!t) return null;
        const video = isVideoMessage(m);
        return (
          <button
            key={m.clientId || m.id}
            type="button"
            data-album-msg-id={m.id}
            data-message-id={i > 0 ? m.id : undefined}
            aria-label={`${video ? 'Play video' : 'Open photo'} ${i + 1} of ${n}`}
            onClick={() => onOpenMedia?.(m.id)}
            className="absolute block p-0 m-0 border-0 overflow-hidden bg-black/[0.08] dark:bg-white/[0.06] cursor-zoom-in focus-visible:outline-2 focus-visible:outline-[#00A884]"
            style={{
              left: `${(t.x / layout.width) * 100}%`,
              top: `${(t.y / layout.height) * 100}%`,
              width: `${(t.w / layout.width) * 100}%`,
              height: `${(t.h / layout.height) * 100}%`,
            }}
          >
            <AlbumTileMedia message={m} keyCtx={keyCtx} />
          </button>
        );
      })}
      {overlay && <div className="absolute bottom-1.5 right-1.5 pointer-events-none">{overlay}</div>}
    </div>
  );
}
