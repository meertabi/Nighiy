/**
 * Full-screen photo / video viewer for chats (WhatsApp / Telegram style).
 *
 * Built on yet-another-react-lightbox (MIT, zero deps, React 19, ~1M weekly downloads): it brings a
 * well-tested touch engine — pinch zoom, double-tap zoom, pan, swipe between items, pull down to
 * close, keyboard and trackpad support, body scroll lock and focus trap.
 *
 * Ours on top:
 *   - E2EE: each item is downloaded + decrypted on demand (progress ring), neighbours of photos are
 *     preloaded, videos only load when you land on them. Object URLs are revoked on close.
 *   - Tap toggles the top / bottom bars (like WhatsApp). Header: sender, date, "3 of 12".
 *   - Download (saves the decrypted file), Share (when the device supports it), Show in chat.
 *   - Hardware / browser Back closes the viewer (useBackHandler), never the app.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Lightbox, { type GenericSlide, type Slide } from 'yet-another-react-lightbox';
import Zoom from 'yet-another-react-lightbox/plugins/zoom';
import Video from 'yet-another-react-lightbox/plugins/video';
import 'yet-another-react-lightbox/styles.css';
import { setMediaFocus } from '../lib/mediaFocus.ts';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Download,
  Loader2,
  MessageSquare,
  Play,
  RotateCcw,
  Share2,
  SmilePlus,
} from 'lucide-react';
import { REACTION_EMOJIS } from './MessageActionMenu.tsx';
import { isExclusiveShortcode } from '../lib/exclusiveEmojis.ts';
import { useBackHandler } from '../hooks/useBackHandler.ts';
import {
  closeMediaViewer,
  saveBlobAsFile,
  useMediaViewerState,
  type ViewerMediaItem,
} from '../lib/mediaViewer.ts';
import { attachmentErrorText } from '../lib/attachmentMedia.ts';

declare module 'yet-another-react-lightbox' {
  interface P2PPendingSlide extends GenericSlide {
    type: 'p2p-pending';
    itemKey: string;
  }
  interface SlideTypes {
    'p2p-pending': P2PPendingSlide;
  }
}

type LoadStatus =
  | { s: 'idle' }
  | { s: 'loading'; progress: number | null }
  | { s: 'ready'; url: string; blob: Blob }
  | { s: 'error'; message: string };

const PRELOAD_IMAGE_MAX_BYTES = 15 * 1024 * 1024;

function formatBytes(n?: number): string {
  if (!n || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function formatWhen(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (sameDay) return `Today, ${time}`;
  if (d.toDateString() === y.toDateString()) return `Yesterday, ${time}`;
  const date = d.toLocaleDateString([], {
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
  return `${date}, ${time}`;
}

function isTouchDevice(): boolean {
  try {
    return window.matchMedia?.('(pointer: coarse)').matches ?? false;
  } catch {
    return false;
  }
}

function canShareFiles(): boolean {
  try {
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false;
    if (typeof navigator.canShare !== 'function') return false;
    const probe = new File([new Blob(['x'], { type: 'text/plain' })], 'x.txt', { type: 'text/plain' });
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

/** A type the browser can actually play from a blob (some phones label MP4/MOV files oddly). */
function videoSourceType(mime: string | undefined): string {
  const m = String(mime || '').toLowerCase();
  if (m === 'video/quicktime' || m === 'video/x-m4v' || m === 'video/3gpp' || !m.startsWith('video/')) return 'video/mp4';
  return m;
}

const BLANK_POSTER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

export default function MediaViewer() {
  const { open, items, index: startIndex, onShowInChat, onReact, getMyReaction } = useMediaViewerState();
  // Round 37: reactions from inside the viewer. reactedNow = instant local feedback per message.
  const [reactOpen, setReactOpen] = useState(false);
  const [reactedNow, setReactedNow] = useState<Record<string, string | null>>({});
  const [index, setIndex] = useState(startIndex);
  const [status, setStatus] = useState<Record<string, LoadStatus>>({});
  const [chrome, setChrome] = useState(true);
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const urlsRef = useRef(new Map<string, string>());
  const loadingRef = useRef(new Set<string>());
  const sessionRef = useRef(0);
  const touch = useMemo(isTouchDevice, []);
  const shareSupported = useMemo(canShareFiles, []);

  // New open -> fresh session
  useEffect(() => {
    if (!open) return;
    sessionRef.current += 1;
    setIndex(startIndex);
    setChrome(true);
    setSavedKey(null);
    setReactOpen(false);
    setReactedNow({});
  }, [open, items, startIndex]);

  const revokeAll = useCallback(() => {
    for (const url of urlsRef.current.values()) URL.revokeObjectURL(url);
    urlsRef.current.clear();
    loadingRef.current.clear();
    setStatus({});
  }, []);

  useEffect(() => () => revokeAll(), [revokeAll]);

  useBackHandler('media-viewer', open, closeMediaViewer);

  // Round 41: while a viewer video plays, the chat below stops drawing (see src/lib/mediaFocus.ts).
  useEffect(() => {
    if (!open) {
      setMediaFocus(false);
      return;
    }
    const isViewerVideo = (t: EventTarget | null): t is HTMLVideoElement =>
      t instanceof HTMLVideoElement && Boolean(t.closest('.yarl__root'));
    const sync = () => {
      const playing = Array.from(document.querySelectorAll<HTMLVideoElement>('.yarl__root video')).some(
        (v) => !v.paused && !v.ended
      );
      setMediaFocus(playing);
    };
    const onEvent = (e: Event) => {
      if (isViewerVideo(e.target)) sync();
    };
    const names = ['playing', 'play', 'pause', 'ended', 'emptied'];
    for (const n of names) document.addEventListener(n, onEvent, true);
    return () => {
      for (const n of names) document.removeEventListener(n, onEvent, true);
      setMediaFocus(false);
    };
  }, [open]);

  const load = useCallback((item: ViewerMediaItem | undefined) => {
    if (!item) return;
    if (loadingRef.current.has(item.key) || urlsRef.current.has(item.key)) return;
    loadingRef.current.add(item.key);
    const session = sessionRef.current;
    setStatus((p) => ({ ...p, [item.key]: { s: 'loading', progress: null } }));
    item
      .load((pct) => {
        if (session !== sessionRef.current) return;
        setStatus((p) => {
          const cur = p[item.key];
          if (cur && cur.s !== 'loading') return p;
          return { ...p, [item.key]: { s: 'loading', progress: pct } };
        });
      })
      .then((blob) => {
        loadingRef.current.delete(item.key);
        if (session !== sessionRef.current) return;
        const url = URL.createObjectURL(blob);
        urlsRef.current.set(item.key, url);
        setStatus((p) => ({ ...p, [item.key]: { s: 'ready', url, blob } }));
      })
      .catch((err) => {
        loadingRef.current.delete(item.key);
        if (session !== sessionRef.current) return;
        setStatus((p) => ({ ...p, [item.key]: { s: 'error', message: attachmentErrorText(err) } }));
      });
  }, []);

  // Load the current item; preload photo neighbours (videos only load when shown).
  useEffect(() => {
    if (!open || items.length === 0) return;
    const cur = items[index];
    load(cur);
    for (const n of [index + 1, index - 1]) {
      const it = items[n];
      if (it && it.kind === 'image' && (it.sizeBytes || 0) <= PRELOAD_IMAGE_MAX_BYTES) load(it);
    }
  }, [open, items, index, load]);

  const retry = useCallback(
    (item: ViewerMediaItem) => {
      setStatus((p) => {
        const next = { ...p };
        delete next[item.key];
        return next;
      });
      window.setTimeout(() => load(item), 0);
    },
    [load]
  );

  const slides: Slide[] = useMemo(
    () =>
      items.map((it) => {
        const st = status[it.key];
        if (st?.s === 'ready') {
          if (it.kind === 'video') {
            return {
              type: 'video' as const,
              key: it.key,
              sources: [{ src: st.url, type: videoSourceType(it.mimeType || st.blob.type) }],
              // Always a poster: without one, Android WebView loads its built-in default poster and some
              // builds then error out / stall big H.264 clips (screentinker PR #626). 1x1 transparent GIF.
              poster: it.poster || BLANK_POSTER,
              ...(it.width && it.height ? { width: it.width, height: it.height } : {}),
              autoPlay: true,
              controls: true,
              playsInline: true,
              preload: 'auto',
              controlsList: 'nodownload',
              disablePictureInPicture: false,
            };
          }
          return { key: it.key, src: st.url, alt: it.fileName };
        }
        return { type: 'p2p-pending' as const, key: it.key, itemKey: it.key };
      }),
    [items, status]
  );

  const current = items[index];
  const currentStatus = current ? status[current.key] : undefined;

  const handleDownload = useCallback(async () => {
    if (!current) return;
    const st = status[current.key];
    try {
      const blob = st?.s === 'ready' ? st.blob : await current.load();
      saveBlobAsFile(blob, current.fileName);
      setSavedKey(current.key);
      window.setTimeout(() => setSavedKey((k) => (k === current.key ? null : k)), 2200);
    } catch (err) {
      setStatus((p) => ({ ...p, [current.key]: { s: 'error', message: attachmentErrorText(err) } }));
    }
  }, [current, status]);

  const handleShare = useCallback(async () => {
    if (!current) return;
    const st = status[current.key];
    if (st?.s !== 'ready') return;
    try {
      const file = new File([st.blob], current.fileName, { type: st.blob.type || current.mimeType });
      await navigator.share({ files: [file] });
    } catch {
      // user cancelled / not supported
    }
  }, [current, status]);

  const renderPending = (itemKey: string) => {
    const it = items.find((x) => x.key === itemKey);
    if (!it) return null;
    const st = status[itemKey];
    const pct = st?.s === 'loading' ? st.progress : null;
    const R = 26;
    const C = 2 * Math.PI * R;
    return (
      <div className="w-full h-full flex flex-col items-center justify-center gap-4 px-8 text-center select-none">
        {st?.s === 'error' ? (
          <>
            <div className="w-16 h-16 rounded-full bg-white/10 flex items-center justify-center">
              <AlertTriangle className="w-7 h-7 text-amber-300" />
            </div>
            <p className="text-sm text-white/85 max-w-xs leading-relaxed">{st.message}</p>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                retry(it);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-white/15 hover:bg-white/25 text-white text-sm font-semibold active:scale-95 transition"
            >
              <RotateCcw className="w-4 h-4" /> Try again
            </button>
          </>
        ) : (
          <>
            <div className="relative w-[72px] h-[72px] flex items-center justify-center">
              <svg className="absolute inset-0 -rotate-90" viewBox="0 0 64 64">
                <circle cx="32" cy="32" r={R} fill="rgba(0,0,0,0.35)" stroke="rgba(255,255,255,0.18)" strokeWidth="4" />
                {pct !== null ? (
                  <circle
                    cx="32"
                    cy="32"
                    r={R}
                    fill="none"
                    stroke="#25D366"
                    strokeWidth="4"
                    strokeLinecap="round"
                    strokeDasharray={C}
                    strokeDashoffset={C - (C * Math.max(2, pct)) / 100}
                    style={{ transition: 'stroke-dashoffset 160ms linear' }}
                  />
                ) : null}
              </svg>
              {pct === null ? (
                <Loader2 className="w-7 h-7 text-white animate-spin" />
              ) : it.kind === 'video' ? (
                <Play className="w-6 h-6 text-white fill-white ml-0.5" />
              ) : (
                <span className="text-[13px] font-semibold text-white tabular-nums">{pct}%</span>
              )}
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-white/90 truncate max-w-[80vw]">{it.fileName}</p>
              <p className="text-xs text-white/55">
                {pct !== null && pct < 100
                  ? `Downloading ${pct}%${it.sizeBytes ? ` of ${formatBytes(it.sizeBytes)}` : ''}`
                  : pct === 100
                    ? 'Decrypting…'
                    : it.kind === 'video'
                      ? `Video${it.sizeBytes ? ` · ${formatBytes(it.sizeBytes)}` : ''}`
                      : 'Opening…'}
              </p>
            </div>
          </>
        )}
      </div>
    );
  };

  const caption = current?.caption?.trim();
  const currentMsgId = current?.messageId;
  const myReactionNow =
    currentMsgId && Object.prototype.hasOwnProperty.call(reactedNow, currentMsgId)
      ? reactedNow[currentMsgId]
      : currentMsgId
        ? getMyReaction?.(currentMsgId) || null
        : null;
  const reactWith = (emoji: string) => {
    if (!currentMsgId || !onReact) return;
    const removing = myReactionNow === emoji;
    setReactedNow((p) => ({ ...p, [currentMsgId]: removing ? null : emoji }));
    onReact(currentMsgId, emoji);
    setReactOpen(false);
    // The strip unmounts with focus inside it -> hand focus back to the lightbox so Esc / arrows keep working.
    window.requestAnimationFrame(() => {
      (document.querySelector('.yarl__container') as HTMLElement | null)?.focus({ preventScroll: true });
    });
  };
  const isVideoNow = current?.kind === 'video' && currentStatus?.s === 'ready';

  return (
    <Lightbox
      open={open}
      close={closeMediaViewer}
      index={index}
      slides={slides}
      plugins={[Zoom, Video]}
      on={{
        view: ({ index: i }) => {
          setIndex(i);
          setReactOpen(false);
        },
        click: () => setChrome((v) => !v),
        exited: revokeAll,
      }}
      carousel={{ finite: true, preload: 1, padding: 0, spacing: '8%' }}
      animation={{ fade: 220, swipe: 320, zoom: 260 }}
      controller={{ closeOnPullDown: true, closeOnBackdropClick: false, closeOnEscape: true }}
      zoom={{ maxZoomPixelRatio: 3, doubleClickMaxStops: 2, scrollToZoom: true }}
      video={{ controls: true, playsInline: true, autoPlay: true }}
      toolbar={{ buttons: [] }}
      styles={{
        root: { '--yarl__color_backdrop': '#000', '--yarl__portal_zindex': 10050 },
        container: { backgroundColor: '#000' },
      }}
      render={{
        slide: ({ slide }) =>
          slide.type === 'p2p-pending' ? renderPending((slide as { itemKey: string }).itemKey) : undefined,
        buttonClose: () => null,
        buttonPrev: touch || items.length < 2 ? () => null : undefined,
        buttonNext: touch || items.length < 2 ? () => null : undefined,
        controls: () => (
          <>
            {/* Top bar */}
            <div
              className={`absolute top-0 inset-x-0 z-[3] transition-opacity duration-200 ${
                chrome ? 'opacity-100' : 'opacity-0 pointer-events-none'
              }`}
              style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
            >
              <div className="bg-gradient-to-b from-black/80 via-black/45 to-transparent px-2 pt-2 pb-6 flex items-center gap-1.5 text-white">
                <button
                  type="button"
                  onClick={closeMediaViewer}
                  aria-label="Close"
                  className="w-11 h-11 rounded-full flex items-center justify-center hover:bg-white/10 active:scale-95 transition"
                >
                  <ArrowLeft className="w-6 h-6" />
                </button>
                <div className="flex-1 min-w-0 leading-tight">
                  <p className="text-[15px] font-semibold truncate">{current?.senderLabel || 'Media'}</p>
                  <p className="text-[12px] text-white/70 truncate">
                    {formatWhen(current?.createdAt)}
                    {items.length > 1 ? `${current?.createdAt ? ' · ' : ''}${index + 1} of ${items.length}` : ''}
                  </p>
                </div>
                {onShowInChat && current?.messageId && (
                  <button
                    type="button"
                    onClick={() => {
                      const id = current.messageId!;
                      closeMediaViewer();
                      window.setTimeout(() => onShowInChat(id), 260);
                    }}
                    aria-label="Show in chat"
                    title="Show in chat"
                    className="w-11 h-11 rounded-full flex items-center justify-center hover:bg-white/10 active:scale-95 transition"
                  >
                    <MessageSquare className="w-5 h-5" />
                  </button>
                )}
                {onReact && currentMsgId && (
                  <button
                    type="button"
                    onClick={() => setReactOpen((v) => !v)}
                    aria-label={myReactionNow ? `Your reaction ${myReactionNow}. Change reaction` : 'React'}
                    aria-expanded={reactOpen}
                    title="React"
                    className={`w-11 h-11 rounded-full flex items-center justify-center active:scale-95 transition ${
                      reactOpen ? 'bg-white/15' : 'hover:bg-white/10'
                    }`}
                  >
                    {myReactionNow && !isExclusiveShortcode(myReactionNow) ? (
                      <span className="text-[22px] leading-none">{myReactionNow}</span>
                    ) : (
                      <SmilePlus className="w-5 h-5" />
                    )}
                  </button>
                )}
                {shareSupported && currentStatus?.s === 'ready' && (
                  <button
                    type="button"
                    onClick={() => void handleShare()}
                    aria-label="Share"
                    title="Share"
                    className="w-11 h-11 rounded-full flex items-center justify-center hover:bg-white/10 active:scale-95 transition"
                  >
                    <Share2 className="w-5 h-5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleDownload()}
                  aria-label="Save to device"
                  title="Save to device"
                  className={`w-11 h-11 rounded-full flex items-center justify-center active:scale-95 transition ${
                    savedKey && savedKey === current?.key ? 'bg-[#25D366] text-white' : 'hover:bg-white/10'
                  }`}
                >
                  {savedKey && savedKey === current?.key ? (
                    <Check className="w-5 h-5 stroke-[2.5]" />
                  ) : (
                    <Download className="w-5 h-5" />
                  )}
                </button>
              </div>
            </div>

            {/* Round 37: reaction strip (horizontal, touch + wheel scroll) */}
            {reactOpen && onReact && currentMsgId && chrome && (
              <div
                className="absolute inset-x-0 z-[4] flex justify-center px-3"
                style={{ top: 'calc(env(safe-area-inset-top, 0px) + 64px)' }}
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
              >
                <div
                  role="toolbar"
                  aria-label="Reactions"
                  className="max-w-[min(100%,420px)] flex gap-0.5 overflow-x-auto overscroll-contain px-2 py-1.5 rounded-full bg-[#1f1f23]/90 backdrop-blur-md border border-white/10 shadow-2xl [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                  onWheel={(e) => {
                    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
                  }}
                >
                  {REACTION_EMOJIS.filter((em) => !isExclusiveShortcode(em)).map((em) => (
                    <button
                      key={em}
                      type="button"
                      onClick={() => reactWith(em)}
                      aria-label={`React ${em}`}
                      aria-pressed={myReactionNow === em}
                      className={`shrink-0 w-10 h-10 rounded-full flex items-center justify-center text-[24px] leading-none transition-transform hover:scale-110 active:scale-90 ${
                        myReactionNow === em ? 'bg-white/20' : ''
                      }`}
                    >
                      {em}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Caption */}
            {caption && (
              <div
                className={`absolute inset-x-0 z-[3] transition-opacity duration-200 ${
                  chrome ? 'opacity-100' : 'opacity-0 pointer-events-none'
                }`}
                style={{
                  bottom: isVideoNow ? 72 : 0,
                  paddingBottom: isVideoNow ? 0 : 'env(safe-area-inset-bottom, 0px)',
                }}
              >
                <div className="bg-gradient-to-t from-black/80 via-black/50 to-transparent px-4 pt-8 pb-4">
                  <p className="text-[15px] text-white leading-snug whitespace-pre-wrap break-words max-h-[30vh] overflow-y-auto">
                    {caption}
                  </p>
                </div>
              </div>
            )}
          </>
        ),
      }}
    />
  );
}
