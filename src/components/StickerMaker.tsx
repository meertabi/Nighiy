import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Circle, ImagePlus, Loader2, Square, SquareDashed, X } from 'lucide-react';

/**
 * Round 39: make your own sticker from a photo (Telegram-style "create sticker").
 * Everything happens on this device: crop / zoom / shape / white outline / caption on a canvas,
 * exported as a 512×512 transparent WebP (PNG where WebP encoding is not supported).
 * The result is saved in "My stickers" on this device only; sending it uses the normal encrypted
 * upload and the cloud copy is purged after delivery.
 */
type Shape = 'circle' | 'rounded' | 'square';
const S = 512;

function shapePath(ctx: CanvasRenderingContext2D, shape: Shape, inset: number) {
  const a = inset;
  const b = S - inset;
  ctx.beginPath();
  if (shape === 'circle') {
    ctx.arc(S / 2, S / 2, S / 2 - inset, 0, Math.PI * 2);
  } else {
    const r = shape === 'rounded' ? 96 : 28;
    ctx.moveTo(a + r, a);
    ctx.arcTo(b, a, b, b, r);
    ctx.arcTo(b, b, a, b, r);
    ctx.arcTo(a, b, a, a, r);
    ctx.arcTo(a, a, b, a, r);
    ctx.closePath();
  }
}

export function StickerMaker({
  open,
  onClose,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  /** send = true: save to My stickers AND send it now. */
  onDone: (blob: Blob, send: boolean) => Promise<void> | void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [shape, setShape] = useState<Shape>('circle');
  const [outline, setOutline] = useState(true);
  const [caption, setCaption] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dragRef = useRef<{ x: number; y: number; ox: number; oy: number; id: number } | null>(null);

  useEffect(() => {
    if (!open) {
      setImg(null);
      setZoom(1);
      setOffset({ x: 0, y: 0 });
      setCaption('');
      setError(null);
      setBusy(false);
    }
  }, [open]);

  const draw = useCallback(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, S, S);
    const inset = outline ? 18 : 4;
    if (img) {
      ctx.save();
      shapePath(ctx, shape, inset);
      ctx.clip();
      const base = Math.max(S / img.naturalWidth, S / img.naturalHeight) * zoom;
      const w = img.naturalWidth * base;
      const h = img.naturalHeight * base;
      ctx.drawImage(img, (S - w) / 2 + offset.x, (S - h) / 2 + offset.y, w, h);
      ctx.restore();
      if (outline) {
        ctx.save();
        shapePath(ctx, shape, inset);
        ctx.shadowColor = 'rgba(0,0,0,0.28)';
        ctx.shadowBlur = 10;
        ctx.lineWidth = 16;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
        ctx.restore();
      }
    }
    const text = caption.trim();
    if (text) {
      ctx.save();
      let fs = 70;
      ctx.font = `800 ${fs}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
      while (fs > 30 && ctx.measureText(text).width > S - 60) {
        fs -= 4;
        ctx.font = `800 ${fs}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
      }
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(8, fs / 6);
      ctx.strokeStyle = 'rgba(0,0,0,0.85)';
      ctx.fillStyle = '#ffffff';
      ctx.strokeText(text, S / 2, S - 44);
      ctx.fillText(text, S / 2, S - 44);
      ctx.restore();
    }
  }, [img, zoom, offset, shape, outline, caption]);

  useEffect(() => {
    if (!open) return;
    const id = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(id);
  }, [open, draw]);

  const pickFile = (f: File | undefined) => {
    setError(null);
    if (!f) return;
    if (!/^image\//.test(f.type)) {
      setError('Please pick a photo (JPG, PNG, WebP).');
      return;
    }
    if (f.size > 25 * 1024 * 1024) {
      setError('That photo is too large (max 25 MB).');
      return;
    }
    const url = URL.createObjectURL(f);
    const el = new Image();
    el.onload = () => {
      URL.revokeObjectURL(url); // the decoded image stays usable for drawing
      setImg(el);
      setZoom(1);
      setOffset({ x: 0, y: 0 });
    };
    el.onerror = () => {
      URL.revokeObjectURL(url);
      setError("This photo format can't be opened here. Try a JPG or PNG.");
    };
    el.src = url;
  };

  const toCanvasUnits = (px: number) => {
    const c = canvasRef.current;
    const w = c?.getBoundingClientRect().width || S;
    return (px * S) / w;
  };

  const exportBlob = (): Promise<Blob | null> =>
    new Promise((resolve) => {
      const c = canvasRef.current;
      if (!c) return resolve(null);
      draw();
      c.toBlob(
        (b) => {
          if (b && b.type === 'image/webp') return resolve(b);
          c.toBlob((p) => resolve(p), 'image/png');
        },
        'image/webp',
        0.9
      );
    });

  const finish = async (send: boolean) => {
    if (!img || busy) return;
    setBusy(true);
    try {
      const blob = await exportBlob();
      if (!blob) {
        setError('Could not create the sticker on this device.');
        return;
      }
      await onDone(blob, send);
    } finally {
      setBusy(false);
    }
  };

  if (!open || typeof document === 'undefined') return null;

  const shapeBtn = (id: Shape, label: string, icon: React.ReactNode) => (
    <button
      type="button"
      onClick={() => setShape(id)}
      aria-pressed={shape === id}
      className={`flex-1 inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
        shape === id
          ? 'bg-[#00A884] text-white'
          : 'bg-slate-100 dark:bg-white/[0.08] text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-white/[0.14]'
      }`}
    >
      {icon}
      {label}
    </button>
  );

  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Create a sticker"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#1C1C1E] shadow-2xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))] space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-[15px] font-semibold text-slate-900 dark:text-white">Create a sticker</h3>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close sticker maker"
            className="p-1.5 rounded-full text-slate-500 hover:bg-slate-100 dark:hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            pickFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />

        <div
          className="relative mx-auto w-[260px] h-[260px] rounded-2xl overflow-hidden"
          style={{
            backgroundColor: '#e9e9ee',
            backgroundImage:
              'linear-gradient(45deg,#d4d4dc 25%,transparent 25%,transparent 75%,#d4d4dc 75%),linear-gradient(45deg,#d4d4dc 25%,transparent 25%,transparent 75%,#d4d4dc 75%)',
            backgroundSize: '20px 20px',
            backgroundPosition: '0 0,10px 10px',
          }}
        >
          <canvas
            ref={canvasRef}
            width={S}
            height={S}
            className="absolute inset-0 w-full h-full touch-none cursor-grab active:cursor-grabbing"
            onPointerDown={(e) => {
              if (!img) return;
              (e.currentTarget as HTMLCanvasElement).setPointerCapture(e.pointerId);
              dragRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y, id: e.pointerId };
            }}
            onPointerMove={(e) => {
              const d = dragRef.current;
              if (!d || d.id !== e.pointerId) return;
              setOffset({ x: d.ox + toCanvasUnits(e.clientX - d.x), y: d.oy + toCanvasUnits(e.clientY - d.y) });
            }}
            onPointerUp={() => {
              dragRef.current = null;
            }}
            onPointerCancel={() => {
              dragRef.current = null;
            }}
            onWheel={(e) => {
              if (!img) return;
              setZoom((z) => Math.min(4, Math.max(1, z * (e.deltaY < 0 ? 1.08 : 0.92))));
            }}
          />
          {!img && (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-600 text-sm font-medium"
            >
              <ImagePlus className="w-8 h-8 text-[#00A884]" />
              Choose a photo
            </button>
          )}
        </div>

        {img && (
          <>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-slate-500 dark:text-slate-400 w-10">Zoom</span>
              <input
                type="range"
                min={1}
                max={4}
                step={0.01}
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
                className="flex-1 accent-[#00A884]"
                aria-label="Zoom"
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="text-[11px] font-semibold text-[#00A884] px-1"
              >
                Change
              </button>
            </div>
            <div className="flex gap-1.5">
              {shapeBtn('circle', 'Circle', <Circle className="w-3.5 h-3.5" />)}
              {shapeBtn('rounded', 'Rounded', <Square className="w-3.5 h-3.5" />)}
              {shapeBtn('square', 'Square', <SquareDashed className="w-3.5 h-3.5" />)}
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={caption}
                maxLength={24}
                onChange={(e) => setCaption(e.target.value)}
                placeholder="Add text (optional)"
                className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-100 dark:bg-white/[0.08] text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              />
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 select-none shrink-0">
                <input
                  type="checkbox"
                  checked={outline}
                  onChange={(e) => setOutline(e.target.checked)}
                  className="accent-[#00A884]"
                />
                Outline
              </label>
            </div>
          </>
        )}

        {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}

        <div className="flex gap-2 pt-1">
          <button
            type="button"
            disabled={!img || busy}
            onClick={() => void finish(false)}
            className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-slate-100 dark:bg-white/[0.08] text-slate-800 dark:text-slate-100 disabled:opacity-50"
          >
            Save
          </button>
          <button
            type="button"
            disabled={!img || busy}
            onClick={() => void finish(true)}
            className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-[#00A884] text-white disabled:opacity-50 inline-flex items-center justify-center gap-2"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            Save &amp; send
          </button>
        </div>
        <p className="text-[10.5px] leading-snug text-slate-400 text-center">
          Your stickers stay on this device. Sent stickers are end-to-end encrypted and removed from the
          server after delivery.
        </p>
      </div>
    </div>,
    document.body
  );
}

export default StickerMaker;
