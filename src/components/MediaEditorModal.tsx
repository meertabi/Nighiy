import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Crop,
  Eraser,
  FlipHorizontal2,
  Highlighter,
  Pen,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  Send,
  SlidersHorizontal,
  Trash2,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import { useBackHandler } from '../hooks/useBackHandler.ts';
import { TG_EASE } from '../lib/motionPresets.ts';
import {
  CROP_PRESETS,
  DEFAULT_ADJUSTMENTS,
  EDITOR_SWATCHES,
  FILTER_PRESETS,
  FULL_CROP,
  buildFilterString,
  clamp,
  clampCrop,
  cloneEditState,
  createDefaultEditState,
  exportEditedImage,
  fitCropToRatio,
  getRotatedDimensions,
  hasAdjustments,
  hasEdits,
  isLightHex,
  renderStrokesToCanvas,
  type CropPresetId,
  type CropRect,
  type DrawStroke,
  type DrawToolMode,
  type ImageAdjustments,
  type MediaEditState,
  type TextOverlay,
  type TextOverlayStyle,
} from '../lib/mediaEditor.ts';

type EditorTool = 'preview' | 'crop' | 'draw' | 'text' | 'adjust';

interface MediaItem {
  id: string;
  file: File;
  url: string;
  natW: number;
  natH: number;
  edit: MediaEditState;
  past: MediaEditState[];
  future: MediaEditState[];
  isGif: boolean;
}

export interface MediaEditorModalProps {
  files: File[];
  initialCaption?: string;
  maxFiles?: number;
  onAddFiles: (picked: File[], existingCount: number) => File[];
  onSend: (files: File[], caption: string) => void | Promise<void>;
  onClose: () => void;
  onNotify?: (msg: string, type?: 'info' | 'error' | 'success') => void;
}

function makeItemId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `mi-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function isGifFile(file: File): boolean {
  const t = (file.type || '').toLowerCase();
  const n = file.name.toLowerCase();
  return t === 'image/gif' || n.endsWith('.gif');
}

function fitSize(
  srcW: number,
  srcH: number,
  boxW: number,
  boxH: number
): { w: number; h: number } {
  if (srcW <= 0 || srcH <= 0 || boxW <= 0 || boxH <= 0) {
    return { w: Math.max(0, boxW), h: Math.max(0, boxH) };
  }
  const scale = Math.min(boxW / srcW, boxH / srcH);
  return { w: Math.max(1, srcW * scale), h: Math.max(1, srcH * scale) };
}

function computeStraightScale(natW: number, natH: number, rotationDeg: number, straightenDeg: number): number {
  const rad = (straightenDeg * Math.PI) / 180;
  if (Math.abs(rad) <= 0.0005) return 1;
  const rot = getRotatedDimensions(natW, natH, rotationDeg);
  if (!rot.w || !rot.h) return 1;
  const absCos = Math.abs(Math.cos(rad));
  const absSin = Math.abs(Math.sin(rad));
  const aspect = rot.w / rot.h;
  return Math.max(absCos + absSin * aspect, absCos + absSin / aspect);
}

interface ImageFrameProps {
  item: MediaItem;
  stageW: number;
  stageH: number;
  cropOverride?: CropRect | null;
  liveStrokes?: DrawStroke[];
  showTexts?: boolean;
  editableTexts?: boolean;
  activeTextId?: string | null;
  onSelectText?: (id: string) => void;
  onEditText?: (id: string) => void;
  onMoveTextStart?: () => void;
  onMoveText?: (id: string, x: number, y: number) => void;
  onMoveTextEnd?: (moved: boolean) => void;
  drawInteractive?: boolean;
  drawMode?: DrawToolMode;
  drawColor?: string;
  drawWidthRatio?: number;
  onStrokeStart?: () => void;
  onStrokeCommit?: (stroke: DrawStroke) => void;
  onStrokeLive?: (stroke: DrawStroke | null) => void;
}

const ImageFrame: React.FC<ImageFrameProps> = ({
  item,
  stageW,
  stageH,
  cropOverride,
  liveStrokes,
  showTexts = true,
  editableTexts = false,
  activeTextId = null,
  onSelectText,
  onEditText,
  onMoveTextStart,
  onMoveText,
  onMoveTextEnd,
  drawInteractive = false,
  drawMode = 'pen',
  drawColor = '#FF3B30',
  drawWidthRatio = 0.014,
  onStrokeStart,
  onStrokeCommit,
  onStrokeLive,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const activeStrokeRef = useRef<DrawStroke | null>(null);
  const dragTextRef = useRef<{
    id: string;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);

  const edit = item.edit;
  const crop = cropOverride ?? edit.crop;
  const rot = getRotatedDimensions(item.natW || 1000, item.natH || 1000, edit.rotationDeg);
  const cropW = Math.max(1, rot.w * crop.w);
  const cropH = Math.max(1, rot.h * crop.h);
  const frame = fitSize(cropW, cropH, stageW, stageH);

  const fullW = frame.w / crop.w;
  const fullH = frame.h / crop.h;
  const planeLeft = -(crop.x / crop.w) * frame.w;
  const planeTop = -(crop.y / crop.h) * frame.h;

  const normRot = ((edit.rotationDeg % 360) + 360) % 360;
  const imgBaseW = normRot === 90 || normRot === 270 ? fullH : fullW;
  const imgBaseH = normRot === 90 || normRot === 270 ? fullW : fullH;
  const straightScale = computeStraightScale(item.natW || 1, item.natH || 1, edit.rotationDeg, edit.straightenDeg);
  const filterStr = useMemo(() => buildFilterString(edit.adjustments), [edit.adjustments]);
  const strokesToDraw = liveStrokes ?? edit.strokes;

  // Render drawing layer at DPR resolution matching the frame bounds
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || frame.w <= 0 || frame.h <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.max(1, Math.round(frame.w * dpr));
    const ph = Math.max(1, Math.round(frame.h * dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    renderStrokesToCanvas(ctx, strokesToDraw, pw, ph);
  }, [frame.w, frame.h, strokesToDraw]);

  const toNormPoint = useCallback((clientX: number, clientY: number) => {
    const el = frameRef.current;
    if (!el) return { x: 0.5, y: 0.5 };
    const r = el.getBoundingClientRect();
    return {
      x: clamp((clientX - r.left) / Math.max(1, r.width), 0, 1),
      y: clamp((clientY - r.top) / Math.max(1, r.height), 0, 1),
    };
  }, []);

  const handleDrawPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawInteractive) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toNormPoint(e.clientX, e.clientY);
    const stroke: DrawStroke = {
      id: makeItemId(),
      mode: drawMode,
      color: drawColor,
      widthRatio: drawWidthRatio,
      points: [pt],
    };
    activeStrokeRef.current = stroke;
    onStrokeStart?.();
    onStrokeLive?.(stroke);
  };

  const handleDrawPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawInteractive || !activeStrokeRef.current) return;
    e.stopPropagation();
    const pt = toNormPoint(e.clientX, e.clientY);
    const cur = activeStrokeRef.current;
    const prev = cur.points[cur.points.length - 1];
    if (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) < 0.0025) return;
    const next: DrawStroke = { ...cur, points: [...cur.points, pt] };
    activeStrokeRef.current = next;
    onStrokeLive?.(next);
  };

  const finishStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!activeStrokeRef.current) return;
    e.stopPropagation();
    const done = activeStrokeRef.current;
    activeStrokeRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    onStrokeLive?.(null);
    onStrokeCommit?.(done);
  };

  const minSide = Math.min(frame.w, frame.h);

  return (
    <div
      ref={frameRef}
      className="relative overflow-hidden select-none bg-neutral-950 shadow-2xl"
      style={{ width: frame.w, height: frame.h }}
    >
      {/* Full rotated/flipped/straightened plane shifted by crop */}
      <div
        className="absolute flex items-center justify-center pointer-events-none"
        style={{
          width: fullW,
          height: fullH,
          left: planeLeft,
          top: planeTop,
        }}
      >
        <img
          src={item.url}
          alt={item.file.name}
          draggable={false}
          className="pointer-events-none select-none max-w-none max-h-none"
          style={{
            width: imgBaseW,
            height: imgBaseH,
            filter: filterStr,
            transform: `rotate(${(edit.rotationDeg % 360) + edit.straightenDeg}deg) scale(${
              edit.flipX ? -straightScale : straightScale
            }, ${straightScale})`,
            transformOrigin: 'center center',
          }}
        />
      </div>

      {/* Fade veil matching canvas export */}
      {edit.adjustments.fade > 0 && (
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            backgroundColor: `rgba(240, 236, 228, ${((edit.adjustments.fade / 100) * 0.2).toFixed(3)})`,
          }}
        />
      )}

      {/* Isolated stroke layer (so eraser only removes strokes, never the image) */}
      <canvas
        ref={canvasRef}
        onPointerDown={handleDrawPointerDown}
        onPointerMove={handleDrawPointerMove}
        onPointerUp={finishStroke}
        onPointerCancel={finishStroke}
        className={`absolute inset-0 w-full h-full ${
          drawInteractive ? 'touch-none cursor-crosshair z-20' : 'pointer-events-none z-10'
        }`}
      />

      {/* Text overlays */}
      {showTexts && edit.texts.length > 0 && (
        <div className="absolute inset-0 z-30 pointer-events-none">
          {edit.texts.map((t) => {
            const fontSize = Math.max(12, Math.round(t.sizeRatio * minSide));
            const isSelected = editableTexts && activeTextId === t.id;
            const light = isLightHex(t.color);
            const textStyle: React.CSSProperties =
              t.style === 'pill'
                ? {
                    backgroundColor: t.color,
                    color: light ? '#111111' : '#FFFFFF',
                    padding: `${Math.round(fontSize * 0.2)}px ${Math.round(fontSize * 0.42)}px`,
                    borderRadius: `${Math.round(fontSize * 0.34)}px`,
                  }
                : t.style === 'outline'
                ? {
                    color: t.color,
                    WebkitTextStroke: `${Math.max(1.2, fontSize * 0.08)}px ${
                      light ? 'rgba(0,0,0,0.88)' : 'rgba(255,255,255,0.92)'
                    }`,
                    paintOrder: 'stroke fill',
                  }
                : {
                    color: t.color,
                    textShadow: `0 ${Math.max(1, fontSize * 0.06)}px ${Math.max(4, fontSize * 0.25)}px rgba(0,0,0,0.55)`,
                  };

            return (
              <div
                key={t.id}
                onPointerDown={(e) => {
                  if (!editableTexts) return;
                  e.stopPropagation();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  dragTextRef.current = {
                    id: t.id,
                    pointerId: e.pointerId,
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    origX: t.x,
                    origY: t.y,
                    moved: false,
                  };
                  onSelectText?.(t.id);
                }}
                onPointerMove={(e) => {
                  const d = dragTextRef.current;
                  if (!d || d.id !== t.id || d.pointerId !== e.pointerId) return;
                  e.stopPropagation();
                  const dx = e.clientX - d.startClientX;
                  const dy = e.clientY - d.startClientY;
                  if (!d.moved && Math.hypot(dx, dy) > 4) {
                    d.moved = true;
                    onMoveTextStart?.();
                  }
                  if (d.moved && frame.w > 0 && frame.h > 0) {
                    onMoveText?.(
                      t.id,
                      clamp(d.origX + dx / frame.w, 0.04, 0.96),
                      clamp(d.origY + dy / frame.h, 0.04, 0.96)
                    );
                  }
                }}
                onPointerUp={(e) => {
                  const d = dragTextRef.current;
                  if (!d || d.id !== t.id) return;
                  e.stopPropagation();
                  try {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  } catch {
                    // ignore
                  }
                  const wasMoved = d.moved;
                  const wasAlreadySelected = activeTextId === t.id;
                  dragTextRef.current = null;
                  onMoveTextEnd?.(wasMoved);
                  if (!wasMoved && wasAlreadySelected) {
                    onEditText?.(t.id);
                  }
                }}
                onPointerCancel={() => {
                  if (dragTextRef.current?.id === t.id) dragTextRef.current = null;
                }}
                className={`absolute whitespace-pre-wrap text-center font-bold leading-[1.22] select-none ${
                  editableTexts ? 'pointer-events-auto touch-none cursor-grab active:cursor-grabbing' : ''
                } ${isSelected ? 'ring-2 ring-white/80 ring-offset-2 ring-offset-black/40 rounded-lg' : ''}`}
                style={{
                  left: `${t.x * 100}%`,
                  top: `${t.y * 100}%`,
                  transform: 'translate(-50%, -50%)',
                  fontSize,
                  maxWidth: '92%',
                  ...textStyle,
                }}
              >
                {t.text}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

interface CropOverlayProps {
  item: MediaItem;
  stageW: number;
  stageH: number;
  crop: CropRect;
  lockedRatio: number | null;
  onChangeCrop: (next: CropRect) => void;
  onCommitCrop: (next: CropRect) => void;
}

type CropHandle = 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

const CropOverlay: React.FC<CropOverlayProps> = ({
  item,
  stageW,
  stageH,
  crop,
  lockedRatio,
  onChangeCrop,
  onCommitCrop,
}) => {
  const rot = getRotatedDimensions(item.natW || 1000, item.natH || 1000, item.edit.rotationDeg);
  const full = fitSize(rot.w, rot.h, stageW, stageH);
  const dragRef = useRef<{
    handle: CropHandle;
    startX: number;
    startY: number;
    orig: CropRect;
    last: CropRect;
  } | null>(null);

  const startDrag = (handle: CropHandle) => (e: React.PointerEvent) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      handle,
      startX: e.clientX,
      startY: e.clientY,
      orig: { ...crop },
      last: { ...crop },
    };
  };

  const onMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || full.w <= 0 || full.h <= 0) return;
    e.stopPropagation();
    const dx = (e.clientX - d.startX) / full.w;
    const dy = (e.clientY - d.startY) / full.h;
    const o = d.orig;
    const minW = 0.1;
    const minH = 0.1;
    let next: CropRect = { ...o };

    if (d.handle === 'move') {
      next.x = clamp(o.x + dx, 0, 1 - o.w);
      next.y = clamp(o.y + dy, 0, 1 - o.h);
    } else {
      let left = o.x;
      let top = o.y;
      let right = o.x + o.w;
      let bottom = o.y + o.h;

      if (d.handle.includes('w')) left = clamp(o.x + dx, 0, right - minW);
      if (d.handle.includes('e')) right = clamp(o.x + o.w + dx, left + minW, 1);
      if (d.handle.includes('n')) top = clamp(o.y + dy, 0, bottom - minH);
      if (d.handle.includes('s')) bottom = clamp(o.y + o.h + dy, top + minH, 1);

      let w = right - left;
      let h = bottom - top;

      if (lockedRatio && rot.w > 0 && rot.h > 0) {
        // Convert target display ratio to normalized ratio (w/h in 0..1 coordinates)
        const normRatio = lockedRatio / (rot.w / rot.h);
        if (d.handle === 'n' || d.handle === 's') {
          const cx = (left + right) / 2;
          w = clamp(h * normRatio, minW, 1);
          h = w / normRatio;
          left = clamp(cx - w / 2, 0, 1 - w);
          if (d.handle === 'n') top = clamp(bottom - h, 0, 1 - h);
          else bottom = top + h;
        } else {
          // Adjust height to honor locked ratio without exceeding bounds
          let targetH = w / normRatio;
          if (d.handle.includes('n')) {
            if (bottom - targetH < 0) {
              targetH = bottom;
              w = targetH * normRatio;
              left = d.handle.includes('w') ? right - w : left;
            }
            top = bottom - targetH;
          } else {
            if (top + targetH > 1) {
              targetH = 1 - top;
              w = targetH * normRatio;
              left = d.handle.includes('w') ? right - w : left;
            }
            bottom = top + targetH;
          }
          h = bottom - top;
        }
      }

      next = clampCrop({ x: left, y: top, w, h }, 0.08);
    }

    d.last = next;
    onChangeCrop(next);
  };

  const endDrag = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    e.stopPropagation();
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    dragRef.current = null;
    onCommitCrop(d.last);
  };

  const leftPct = crop.x * 100;
  const topPct = crop.y * 100;
  const widthPct = crop.w * 100;
  const heightPct = crop.h * 100;

  return (
    <div
      className="relative select-none touch-none"
      style={{ width: full.w, height: full.h }}
      onPointerMove={onMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      {/* Full uncropped preview behind the scrim */}
      <ImageFrame item={item} stageW={full.w} stageH={full.h} cropOverride={FULL_CROP} showTexts={true} />

      {/* 4 dark scrim curtains outside the active crop rectangle */}
      <div
        className="absolute left-0 right-0 top-0 bg-black/60 pointer-events-none z-40"
        style={{ height: `${topPct}%` }}
      />
      <div
        className="absolute left-0 right-0 bottom-0 bg-black/60 pointer-events-none z-40"
        style={{ height: `${Math.max(0, 100 - topPct - heightPct)}%` }}
      />
      <div
        className="absolute left-0 bg-black/60 pointer-events-none z-40"
        style={{ top: `${topPct}%`, height: `${heightPct}%`, width: `${leftPct}%` }}
      />
      <div
        className="absolute right-0 bg-black/60 pointer-events-none z-40"
        style={{
          top: `${topPct}%`,
          height: `${heightPct}%`,
          width: `${Math.max(0, 100 - leftPct - widthPct)}%`,
        }}
      />

      {/* Active crop frame + rule-of-thirds grid + handles */}
      <div
        onPointerDown={startDrag('move')}
        className="absolute z-50 border border-white/95 cursor-move touch-none"
        style={{
          left: `${leftPct}%`,
          top: `${topPct}%`,
          width: `${widthPct}%`,
          height: `${heightPct}%`,
        }}
      >
        {/* Rule of thirds */}
        <div className="absolute inset-0 pointer-events-none">
          <div className="absolute top-0 bottom-0 left-1/3 w-px bg-white/35" />
          <div className="absolute top-0 bottom-0 left-2/3 w-px bg-white/35" />
          <div className="absolute left-0 right-0 top-1/3 h-px bg-white/35" />
          <div className="absolute left-0 right-0 top-2/3 h-px bg-white/35" />
        </div>

        {/* Corner handles (generous touch targets) */}
        <div onPointerDown={startDrag('nw')} className="absolute -top-3 -left-3 w-8 h-8 flex items-center justify-center cursor-nwse-resize touch-none">
          <span className="w-4 h-4 border-t-[3px] border-l-[3px] border-white rounded-tl-sm" />
        </div>
        <div onPointerDown={startDrag('ne')} className="absolute -top-3 -right-3 w-8 h-8 flex items-center justify-center cursor-nesw-resize touch-none">
          <span className="w-4 h-4 border-t-[3px] border-r-[3px] border-white rounded-tr-sm" />
        </div>
        <div onPointerDown={startDrag('sw')} className="absolute -bottom-3 -left-3 w-8 h-8 flex items-center justify-center cursor-nesw-resize touch-none">
          <span className="w-4 h-4 border-b-[3px] border-l-[3px] border-white rounded-bl-sm" />
        </div>
        <div onPointerDown={startDrag('se')} className="absolute -bottom-3 -right-3 w-8 h-8 flex items-center justify-center cursor-nwse-resize touch-none">
          <span className="w-4 h-4 border-b-[3px] border-r-[3px] border-white rounded-br-sm" />
        </div>

        {/* Edge handles */}
        <div onPointerDown={startDrag('n')} className="absolute -top-2.5 left-1/2 -translate-x-1/2 w-12 h-5 flex items-center justify-center cursor-ns-resize touch-none">
          <span className="w-6 h-1 bg-white rounded-full" />
        </div>
        <div onPointerDown={startDrag('s')} className="absolute -bottom-2.5 left-1/2 -translate-x-1/2 w-12 h-5 flex items-center justify-center cursor-ns-resize touch-none">
          <span className="w-6 h-1 bg-white rounded-full" />
        </div>
        <div onPointerDown={startDrag('w')} className="absolute -left-2.5 top-1/2 -translate-y-1/2 w-5 h-12 flex items-center justify-center cursor-ew-resize touch-none">
          <span className="h-6 w-1 bg-white rounded-full" />
        </div>
        <div onPointerDown={startDrag('e')} className="absolute -right-2.5 top-1/2 -translate-y-1/2 w-5 h-12 flex items-center justify-center cursor-ew-resize touch-none">
          <span className="h-6 w-1 bg-white rounded-full" />
        </div>
      </div>
    </div>
  );
};

interface AdjustSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  onStart: () => void;
  onChange: (v: number) => void;
  onEnd?: () => void;
}

const AdjustSlider: React.FC<AdjustSliderProps> = ({ label, value, min, max, onStart, onChange, onEnd }) => (
  <div className="flex items-center gap-3">
    <span className="w-[78px] text-[12px] font-medium text-white/80 shrink-0">{label}</span>
    <input
      type="range"
      min={min}
      max={max}
      step={1}
      value={value}
      onPointerDown={onStart}
      onPointerUp={onEnd}
      onPointerCancel={onEnd}
      onBlur={onEnd}
      onChange={(e) => onChange(Number(e.target.value))}
      className="flex-1 h-1.5 rounded-full appearance-none bg-white/20 accent-[#00A884] cursor-pointer"
    />
    <span className="w-9 text-right text-[11px] font-mono text-white/75 shrink-0">
      {value > 0 ? `+${value}` : value}
    </span>
  </div>
);

export const MediaEditorModal: React.FC<MediaEditorModalProps> = ({
  files,
  initialCaption = '',
  maxFiles = 10,
  onAddFiles,
  onSend,
  onClose,
  onNotify,
}) => {
  const buildMediaItem = useCallback((file: File): MediaItem => {
    return {
      id: makeItemId(),
      file,
      url: URL.createObjectURL(file),
      natW: 0,
      natH: 0,
      edit: createDefaultEditState(),
      past: [],
      future: [],
      isGif: isGifFile(file),
    };
  }, []);

  const [items, setItems] = useState<MediaItem[]>(() => files.map(buildMediaItem));
  const itemsRef = useRef<MediaItem[]>(items);
  itemsRef.current = items;

  const [activeIndex, setActiveIndex] = useState(0);
  const [tool, setTool] = useState<EditorTool>('preview');
  const [caption, setCaption] = useState(initialCaption);
  const [sending, setSending] = useState(false);

  // Crop state
  const [cropDraft, setCropDraft] = useState<CropRect | null>(null);
  const [cropPreset, setCropPreset] = useState<CropPresetId>('free');
  const straightenPushedRef = useRef(false);

  // Draw state
  const [drawMode, setDrawMode] = useState<DrawToolMode>('pen');
  const [drawColor, setDrawColor] = useState('#FF3B30');
  const [drawSize, setDrawSize] = useState(0.014);
  const [liveStroke, setLiveStroke] = useState<DrawStroke | null>(null);

  // Text state
  const [activeTextId, setActiveTextId] = useState<string | null>(null);
  const [textDraftOpen, setTextDraftOpen] = useState(false);
  const [textDraftValue, setTextDraftValue] = useState('');
  const [textDraftColor, setTextDraftColor] = useState('#FFFFFF');
  const [textDraftStyle, setTextDraftStyle] = useState<TextOverlayStyle>('pill');
  const [textDraftSize, setTextDraftSize] = useState(0.068);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const textInputRef = useRef<HTMLTextAreaElement | null>(null);

  // Adjust state
  const adjustPushedRef = useRef(false);
  const [activePreset, setActivePreset] = useState('original');

  // Swipe carousel state
  const [dragOffsetX, setDragOffsetX] = useState(0);
  const [isSwiping, setIsSwiping] = useState(false);
  const swipeRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    locked: 'h' | 'v' | null;
  } | null>(null);

  // Add-more hidden input
  const addInputRef = useRef<HTMLInputElement | null>(null);

  // Stage sizing via ResizeObserver
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = useState({ w: 360, h: 460 });

  // Mobile keyboard visualViewport inset
  const [kbOffset, setKbOffset] = useState(0);

  // Revoke all object URLs on unmount only
  useEffect(() => {
    return () => {
      for (const it of itemsRef.current) {
        URL.revokeObjectURL(it.url);
      }
    };
  }, []);

  // Measure natural dimensions of newly added items
  useEffect(() => {
    let cancelled = false;
    items.forEach((it) => {
      if (it.natW > 0 && it.natH > 0) return;
      const img = new Image();
      img.onload = () => {
        if (cancelled) return;
        const w = img.naturalWidth || 1000;
        const h = img.naturalHeight || 1000;
        setItems((prev) =>
          prev.map((x) => (x.id === it.id && x.natW === 0 ? { ...x, natW: w, natH: h } : x))
        );
      };
      img.src = it.url;
    });
    return () => {
      cancelled = true;
    };
  }, [items]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        setStageSize({ w: Math.max(120, r.width - 16), h: Math.max(120, r.height - 16) });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [tool, textDraftOpen, items.length]);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const onResize = () => {
      const gap = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      setKbOffset(gap > 40 ? gap : 0);
    };
    onResize();
    vv.addEventListener('resize', onResize);
    vv.addEventListener('scroll', onResize);
    return () => {
      vv.removeEventListener('resize', onResize);
      vv.removeEventListener('scroll', onResize);
    };
  }, []);

  const activeItem = items[activeIndex] || items[0] || null;

  const updateActiveItem = useCallback((fn: (item: MediaItem) => MediaItem) => {
    setItems((prev) =>
      prev.map((it, idx) => (idx === activeIndex ? fn(it) : it))
    );
  }, [activeIndex]);

  const commitEdit = useCallback(
    (mutator: (draft: MediaEditState) => void) => {
      updateActiveItem((it) => {
        const snapshot = cloneEditState(it.edit);
        const next = cloneEditState(it.edit);
        mutator(next);
        return {
          ...it,
          edit: next,
          past: [...it.past.slice(-24), snapshot],
          future: [],
        };
      });
    },
    [updateActiveItem]
  );

  const pushUndoSnapshot = useCallback(() => {
    updateActiveItem((it) => ({
      ...it,
      past: [...it.past.slice(-24), cloneEditState(it.edit)],
      future: [],
    }));
  }, [updateActiveItem]);

  const handleUndo = useCallback(() => {
    updateActiveItem((it) => {
      if (it.past.length === 0) return it;
      const previous = it.past[it.past.length - 1];
      return {
        ...it,
        edit: previous,
        past: it.past.slice(0, -1),
        future: [cloneEditState(it.edit), ...it.future.slice(0, 24)],
      };
    });
    setCropDraft(null);
  }, [updateActiveItem]);

  const handleRedo = useCallback(() => {
    updateActiveItem((it) => {
      if (it.future.length === 0) return it;
      const next = it.future[0];
      return {
        ...it,
        edit: next,
        past: [...it.past.slice(-24), cloneEditState(it.edit)],
        future: it.future.slice(1),
      };
    });
    setCropDraft(null);
  }, [updateActiveItem]);

  const handleExitTool = useCallback(() => {
    if (textDraftOpen) {
      setTextDraftOpen(false);
      setEditingTextId(null);
      return;
    }
    if (tool === 'crop' && cropDraft && activeItem) {
      const prev = activeItem.edit.crop;
      const changed =
        Math.abs(prev.x - cropDraft.x) > 0.002 ||
        Math.abs(prev.y - cropDraft.y) > 0.002 ||
        Math.abs(prev.w - cropDraft.w) > 0.002 ||
        Math.abs(prev.h - cropDraft.h) > 0.002;
      if (changed) commitEdit((d) => { d.crop = clampCrop(cropDraft); });
      setCropDraft(null);
    }
    straightenPushedRef.current = false;
    adjustPushedRef.current = false;
    setActiveTextId(null);
    setLiveStroke(null);
    setTool('preview');
  }, [activeItem, commitEdit, cropDraft, textDraftOpen, tool]);

  // Android / browser Back button support
  useBackHandler('media-editor-text-draft', textDraftOpen, () => {
    setTextDraftOpen(false);
    setEditingTextId(null);
  });
  useBackHandler('media-editor-tool', tool !== 'preview', handleExitTool);
  useBackHandler('media-editor-modal', true, () => {
    if (!sending) onClose();
  });

  // Keyboard shortcuts on desktop
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA';
      if (e.key === 'Escape') {
        e.preventDefault();
        if (textDraftOpen) {
          setTextDraftOpen(false);
          setEditingTextId(null);
        } else if (tool !== 'preview') {
          handleExitTool();
        } else if (!sending) {
          onClose();
        }
        return;
      }
      if (inInput) return;
      if (tool === 'preview') {
        if (e.key === 'ArrowLeft' && activeIndex > 0) setActiveIndex((i) => i - 1);
        if (e.key === 'ArrowRight' && activeIndex < items.length - 1) setActiveIndex((i) => i + 1);
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeIndex, handleExitTool, handleRedo, handleUndo, items.length, onClose, sending, textDraftOpen, tool]);

  const handleOpenTool = (nextTool: EditorTool) => {
    if (!activeItem) return;
    if (activeItem.isGif && nextTool !== 'preview') {
      onNotify?.('Saving edits converts this animated GIF to a still image.', 'info');
    }
    if (nextTool === 'crop') {
      setCropDraft({ ...activeItem.edit.crop });
      setCropPreset('free');
    }
    if (nextTool === 'adjust') {
      const matched = FILTER_PRESETS.find((p) =>
        Object.keys(p.values).every(
          (k) =>
            p.values[k as keyof ImageAdjustments] ===
            activeItem.edit.adjustments[k as keyof ImageAdjustments]
        )
      );
      setActivePreset(matched?.id || '');
    }
    setTool(nextTool);
    if (nextTool === 'text' && activeItem.edit.texts.length === 0) {
      openNewTextDraft();
    }
  };

  const openNewTextDraft = () => {
    setEditingTextId(null);
    setTextDraftValue('');
    setTextDraftColor('#FFFFFF');
    setTextDraftStyle('pill');
    setTextDraftSize(0.068);
    setTextDraftOpen(true);
    window.setTimeout(() => textInputRef.current?.focus(), 40);
  };

  const openEditTextDraft = (t: TextOverlay) => {
    setEditingTextId(t.id);
    setTextDraftValue(t.text);
    setTextDraftColor(t.color);
    setTextDraftStyle(t.style);
    setTextDraftSize(t.sizeRatio);
    setTextDraftOpen(true);
    window.setTimeout(() => textInputRef.current?.focus(), 40);
  };

  const saveTextDraft = () => {
    const clean = textDraftValue.trim();
    if (!clean) {
      if (editingTextId) {
        commitEdit((d) => {
          d.texts = d.texts.filter((x) => x.id !== editingTextId);
        });
      }
      setTextDraftOpen(false);
      setEditingTextId(null);
      setActiveTextId(null);
      return;
    }
    if (editingTextId) {
      commitEdit((d) => {
        d.texts = d.texts.map((x) =>
          x.id === editingTextId
            ? {
                ...x,
                text: clean,
                color: textDraftColor,
                style: textDraftStyle,
                sizeRatio: textDraftSize,
              }
            : x
        );
      });
      setActiveTextId(editingTextId);
    } else {
      const id = makeItemId();
      commitEdit((d) => {
        d.texts.push({
          id,
          text: clean,
          x: 0.5,
          y: 0.5,
          color: textDraftColor,
          sizeRatio: textDraftSize,
          style: textDraftStyle,
        });
      });
      setActiveTextId(id);
    }
    setTextDraftOpen(false);
    setEditingTextId(null);
  };

  const handleDeleteSelectedText = () => {
    if (!activeTextId) return;
    commitEdit((d) => {
      d.texts = d.texts.filter((x) => x.id !== activeTextId);
    });
    setActiveTextId(null);
  };

  const handleRemoveIndex = (idx: number) => {
    const cur = itemsRef.current;
    const removed = cur[idx];
    if (!removed) return;
    URL.revokeObjectURL(removed.url);
    const next = cur.filter((_, i) => i !== idx);
    setItems(next);
    if (next.length === 0) {
      onClose();
      return;
    }
    if (activeIndex >= next.length) {
      setActiveIndex(next.length - 1);
    } else if (idx < activeIndex) {
      setActiveIndex((i) => Math.max(0, i - 1));
    }
    if (tool !== 'preview') {
      setTool('preview');
      setCropDraft(null);
    }
  };

  const handleAddInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files || []);
    e.target.value = '';
    if (picked.length === 0) return;
    const curLen = itemsRef.current.length;
    const valid = onAddFiles(picked, curLen);
    if (valid.length === 0) return;
    const created = valid.map(buildMediaItem);
    setItems((prev) => [...prev, ...created]);
    setActiveIndex(curLen);
  };

  const handleSendAll = async () => {
    if (sending || items.length === 0) return;
    setSending(true);
    try {
      const exported = await Promise.all(
        items.map((it) => exportEditedImage(it.file, it.edit))
      );
      await onSend(exported, caption);
    } catch (err) {
      onNotify?.(
        err instanceof Error ? err.message : 'Could not process edited images.',
        'error'
      );
      setSending(false);
    }
  };

  // Swipe handlers for Preview carousel
  const onStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (tool !== 'preview' || items.length <= 1) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    swipeRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      locked: null,
    };
  };

  const onStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = swipeRef.current;
    if (!s || s.pointerId !== e.pointerId || tool !== 'preview') return;
    const dx = e.clientX - s.startX;
    const dy = e.clientY - s.startY;
    if (!s.locked) {
      if (Math.hypot(dx, dy) < 8) return;
      s.locked = Math.abs(dx) >= Math.abs(dy) ? 'h' : 'v';
      if (s.locked === 'h') setIsSwiping(true);
    }
    if (s.locked === 'h') {
      const atStart = activeIndex === 0 && dx > 0;
      const atEnd = activeIndex === items.length - 1 && dx < 0;
      setDragOffsetX(atStart || atEnd ? dx * 0.3 : dx);
    }
  };

  const onStagePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = swipeRef.current;
    if (!s || s.pointerId !== e.pointerId) return;
    const dx = e.clientX - s.startX;
    const wasH = s.locked === 'h';
    swipeRef.current = null;
    setIsSwiping(false);
    setDragOffsetX(0);
    if (!wasH) return;
    if (dx < -55 && activeIndex < items.length - 1) setActiveIndex((i) => i + 1);
    else if (dx > 55 && activeIndex > 0) setActiveIndex((i) => i - 1);
  };

  const lockedCropRatio = useMemo(
    () => CROP_PRESETS.find((p) => p.id === cropPreset)?.ratio ?? null,
    [cropPreset]
  );

  const liveStrokesForActive = useMemo(() => {
    if (!activeItem) return undefined;
    if (!liveStroke) return undefined;
    return [...activeItem.edit.strokes, liveStroke];
  }, [activeItem, liveStroke]);

  const activeText = activeItem?.edit.texts.find((t) => t.id === activeTextId) || null;
  const activeHasEdits = hasEdits(activeItem?.edit);

  if (!activeItem) return null;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: { duration: 0.18, ease: TG_EASE } }}
      exit={{ opacity: 0, transition: { duration: 0.14 } }}
      className="fixed inset-0 z-[120] bg-black text-white flex flex-col overflow-hidden select-none"
      style={{
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: kbOffset > 0 ? `${kbOffset}px` : 'env(safe-area-inset-bottom)',
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Media preview and editor"
    >
      {/* Hidden input for adding more images */}
      <input
        ref={addInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={handleAddInput}
        className="hidden"
      />

      {/* Top Header */}
      <header className="shrink-0 h-14 px-3 flex items-center justify-between gap-2 bg-black/90 z-40">
        <div className="flex items-center gap-1 min-w-0">
          <button
            type="button"
            onClick={() => (tool === 'preview' ? onClose() : handleExitTool())}
            disabled={sending}
            aria-label={tool === 'preview' ? 'Close preview' : 'Back to preview'}
            className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-white/10 active:bg-white/20 transition-colors"
          >
            {tool === 'preview' ? <X className="w-5 h-5" /> : <ChevronLeft className="w-6 h-6" />}
          </button>

          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[15px] font-semibold tracking-tight">
              {tool === 'preview'
                ? items.length > 1
                  ? `${activeIndex + 1} / ${items.length}`
                  : 'Preview'
                : tool === 'crop'
                ? 'Crop & Rotate'
                : tool === 'draw'
                ? 'Draw'
                : tool === 'text'
                ? 'Text'
                : 'Adjust'}
            </span>
            {tool === 'preview' && activeHasEdits && (
              <span className="px-2 py-0.5 rounded-full bg-[#00A884]/25 text-[#4ADE80] text-[10px] font-semibold uppercase tracking-wide">
                Edited
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1">
          {(tool !== 'preview' || activeHasEdits || activeItem.future.length > 0) && (
            <>
              <button
                type="button"
                onClick={handleUndo}
                disabled={activeItem.past.length === 0}
                aria-label="Undo"
                className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-white/10 disabled:opacity-30 transition-opacity"
              >
                <Undo2 className="w-[18px] h-[18px]" />
              </button>
              <button
                type="button"
                onClick={handleRedo}
                disabled={activeItem.future.length === 0}
                aria-label="Redo"
                className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-white/10 disabled:opacity-30 transition-opacity"
              >
                <Redo2 className="w-[18px] h-[18px]" />
              </button>
            </>
          )}

          {tool === 'preview' ? (
            <button
              type="button"
              onClick={() => handleRemoveIndex(activeIndex)}
              disabled={sending}
              aria-label="Remove this image"
              className="w-9 h-9 rounded-full flex items-center justify-center text-white/80 hover:text-red-400 hover:bg-white/10 transition-colors"
            >
              <Trash2 className="w-[18px] h-[18px]" />
            </button>
          ) : (
            <button
              type="button"
              onClick={handleExitTool}
              className="ml-1 px-3.5 h-8 rounded-full bg-[#00A884] text-white text-[13px] font-semibold flex items-center gap-1 active:scale-95 transition-transform"
            >
              <Check className="w-4 h-4" />
              Done
            </button>
          )}
        </div>
      </header>

      {/* Main Stage */}
      <main
        ref={stageRef}
        onPointerDown={onStagePointerDown}
        onPointerMove={onStagePointerMove}
        onPointerUp={onStagePointerEnd}
        onPointerCancel={onStagePointerEnd}
        className={`relative flex-1 min-h-0 flex items-center justify-center overflow-hidden ${
          tool === 'preview' ? 'touch-pan-y' : 'touch-none'
        }`}
      >
        {tool === 'crop' ? (
          <CropOverlay
            item={activeItem}
            stageW={stageSize.w}
            stageH={stageSize.h}
            crop={cropDraft ?? activeItem.edit.crop}
            lockedRatio={lockedCropRatio}
            onChangeCrop={(next) => setCropDraft(next)}
            onCommitCrop={(next) => {
              setCropDraft(next);
            }}
          />
        ) : tool === 'preview' ? (
          <div className="relative w-full h-full overflow-hidden">
            {/* Swipeable Carousel */}
            <div
              className="flex h-full w-full"
              style={{
                transform: `translate3d(calc(${-activeIndex * 100}% + ${dragOffsetX}px), 0, 0)`,
                transition: isSwiping ? 'none' : 'transform 260ms cubic-bezier(0.32, 0.72, 0, 1)',
              }}
            >
              {items.map((it) => (
                <div
                  key={it.id}
                  className="w-full h-full shrink-0 flex items-center justify-center p-2"
                >
                  <ImageFrame item={it} stageW={stageSize.w} stageH={stageSize.h} showTexts />
                </div>
              ))}
            </div>

            {/* Desktop Prev / Next buttons */}
            {items.length > 1 && (
              <>
                {activeIndex > 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
                    aria-label="Previous image"
                    className="hidden md:flex absolute left-4 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/55 hover:bg-black/75 border border-white/15 items-center justify-center z-30"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                )}
                {activeIndex < items.length - 1 && (
                  <button
                    type="button"
                    onClick={() => setActiveIndex((i) => Math.min(items.length - 1, i + 1))}
                    aria-label="Next image"
                    className="hidden md:flex absolute right-4 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/55 hover:bg-black/75 border border-white/15 items-center justify-center z-30"
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                )}
              </>
            )}
          </div>
        ) : (
          <ImageFrame
            item={activeItem}
            stageW={stageSize.w}
            stageH={stageSize.h}
            liveStrokes={tool === 'draw' ? liveStrokesForActive : undefined}
            drawInteractive={tool === 'draw'}
            drawMode={drawMode}
            drawColor={drawColor}
            drawWidthRatio={drawSize}
            onStrokeStart={() => {
              // No-op until stroke finishes so empty taps don't pollute history
            }}
            onStrokeLive={(s) => setLiveStroke(s)}
            onStrokeCommit={(s) => {
              commitEdit((d) => {
                d.strokes.push(s);
              });
            }}
            showTexts
            editableTexts={tool === 'text'}
            activeTextId={activeTextId}
            onSelectText={(id) => setActiveTextId(id)}
            onEditText={(id) => {
              const target = activeItem.edit.texts.find((t) => t.id === id);
              if (target) openEditTextDraft(target);
            }}
            onMoveTextStart={() => pushUndoSnapshot()}
            onMoveText={(id, x, y) => {
              updateActiveItem((it) => ({
                ...it,
                edit: {
                  ...it.edit,
                  texts: it.edit.texts.map((t) => (t.id === id ? { ...t, x, y } : t)),
                },
              }));
            }}
          />
        )}

        {/* Inline Text Editor Overlay */}
        {textDraftOpen && (
          <div className="absolute inset-0 z-50 bg-black/80 backdrop-blur-sm flex flex-col justify-between p-4">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  setTextDraftOpen(false);
                  setEditingTextId(null);
                }}
                className="px-3 py-1.5 rounded-full text-sm text-white/85 hover:bg-white/10"
              >
                Cancel
              </button>
              <div className="flex items-center gap-1.5">
                {(['plain', 'pill', 'outline'] as TextOverlayStyle[]).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setTextDraftStyle(st)}
                    className={`px-3 py-1 rounded-full text-xs font-semibold capitalize transition-colors ${
                      textDraftStyle === st
                        ? 'bg-white text-black'
                        : 'bg-white/15 text-white/85 hover:bg-white/25'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={saveTextDraft}
                className="px-3.5 py-1.5 rounded-full bg-[#00A884] text-sm font-semibold text-white"
              >
                Apply
              </button>
            </div>

            <div className="flex-1 flex items-center justify-center px-4">
              <textarea
                ref={textInputRef}
                value={textDraftValue}
                onChange={(e) => setTextDraftValue(e.target.value)}
                placeholder="Type text..."
                rows={3}
                maxLength={180}
                className="w-full max-w-md resize-none bg-transparent text-center text-3xl font-bold outline-none placeholder:text-white/35"
                style={
                  textDraftStyle === 'pill'
                    ? {
                        color: isLightHex(textDraftColor) ? '#111111' : '#FFFFFF',
                        backgroundColor: textDraftColor,
                        borderRadius: '14px',
                        padding: '10px 16px',
                      }
                    : textDraftStyle === 'outline'
                    ? {
                        color: textDraftColor,
                        WebkitTextStroke: `2px ${
                          isLightHex(textDraftColor) ? 'rgba(0,0,0,0.88)' : 'rgba(255,255,255,0.92)'
                        }`,
                        paintOrder: 'stroke fill',
                      }
                    : { color: textDraftColor }
                }
              />
            </div>

            <div className="space-y-3">
              <div className="flex items-center gap-3 px-2">
                <span className="text-[11px] font-medium text-white/75 w-10">Size</span>
                <input
                  type="range"
                  min={0.04}
                  max={0.13}
                  step={0.004}
                  value={textDraftSize}
                  onChange={(e) => setTextDraftSize(Number(e.target.value))}
                  className="flex-1 h-1.5 rounded-full appearance-none bg-white/20 accent-[#00A884]"
                />
              </div>
              <div className="flex items-center justify-center gap-2.5 overflow-x-auto py-1">
                {EDITOR_SWATCHES.map((sw) => (
                  <button
                    key={sw}
                    type="button"
                    onClick={() => setTextDraftColor(sw)}
                    aria-label={`Color ${sw}`}
                    className={`w-7 h-7 rounded-full shrink-0 border-2 transition-transform ${
                      textDraftColor === sw ? 'border-white scale-115' : 'border-white/30'
                    }`}
                    style={{ backgroundColor: sw }}
                  />
                ))}
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Bottom Controls */}
      <footer className="shrink-0 bg-neutral-950/95 border-t border-white/10 z-40">
        {tool === 'preview' && (
          <div className="px-3 pt-2 pb-2.5 space-y-2.5 max-w-3xl mx-auto">
            {/* Edit Tool Row */}
            <div className="flex items-center justify-around">
              {[
                { id: 'crop' as EditorTool, label: 'Crop', icon: Crop },
                { id: 'draw' as EditorTool, label: 'Draw', icon: Pen },
                { id: 'text' as EditorTool, label: 'Text', icon: Type },
                { id: 'adjust' as EditorTool, label: 'Adjust', icon: SlidersHorizontal },
              ].map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => handleOpenTool(id)}
                  className="flex flex-col items-center gap-1 px-4 py-1.5 rounded-xl text-white/85 hover:text-white hover:bg-white/10 active:scale-95 transition-all"
                >
                  <Icon className="w-[19px] h-[19px]" />
                  <span className="text-[11px] font-medium">{label}</span>
                </button>
              ))}
            </div>

            {/* Thumbnail Strip (always shows + to add more images) */}
            <div className="flex items-center gap-2 overflow-x-auto py-0.5">
              {items.map((it, idx) => {
                const isActive = idx === activeIndex;
                const edited = hasEdits(it.edit);
                return (
                  <div key={it.id} className="relative shrink-0">
                    <button
                      type="button"
                      onClick={() => setActiveIndex(idx)}
                      aria-label={`Select image ${idx + 1}`}
                      className={`w-12 h-12 rounded-lg overflow-hidden block border-2 transition-all ${
                        isActive ? 'border-[#00A884] scale-105' : 'border-transparent opacity-65 hover:opacity-95'
                      }`}
                    >
                      <img
                        src={it.url}
                        alt=""
                        className="w-full h-full object-cover"
                        style={{ filter: buildFilterString(it.edit.adjustments) }}
                      />
                    </button>
                    {edited && (
                      <span className="absolute bottom-1 left-1 w-2 h-2 rounded-full bg-[#4ADE80] ring-1 ring-black pointer-events-none" />
                    )}
                    {items.length > 1 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemoveIndex(idx);
                        }}
                        aria-label={`Remove image ${idx + 1}`}
                        className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-black/85 border border-white/30 flex items-center justify-center text-white"
                      >
                        <X className="w-2.5 h-2.5" />
                      </button>
                    )}
                  </div>
                );
              })}

              {items.length < maxFiles && (
                <button
                  type="button"
                  onClick={() => addInputRef.current?.click()}
                  aria-label="Add more images"
                  className="w-12 h-12 rounded-lg shrink-0 border border-dashed border-white/35 bg-white/5 hover:bg-white/10 flex items-center justify-center text-white/80 active:scale-95 transition-all"
                >
                  <Plus className="w-5 h-5" />
                </button>
              )}
            </div>

            {/* Caption + Send Row */}
            <div className="flex items-end gap-2">
              <div className="flex-1 min-w-0 flex items-center rounded-3xl bg-white/10 border border-white/12 px-4 min-h-[44px]">
                <input
                  type="text"
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSendAll();
                    }
                  }}
                  placeholder={items.length > 1 ? 'Add a caption for these images...' : 'Add a caption...'}
                  maxLength={2000}
                  disabled={sending}
                  className="w-full bg-transparent text-[15px] text-white placeholder:text-white/45 outline-none py-2"
                />
              </div>

              <button
                type="button"
                onClick={() => void handleSendAll()}
                disabled={sending}
                aria-label={`Send ${items.length} ${items.length === 1 ? 'image' : 'images'}`}
                className="relative h-11 px-4 rounded-full bg-[#00A884] hover:bg-[#00b894] disabled:opacity-60 text-white font-semibold text-sm flex items-center gap-1.5 shrink-0 active:scale-95 transition-all shadow-lg"
              >
                {sending ? (
                  <span className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                ) : (
                  <Send className="w-4 h-4" />
                )}
                <span>Send</span>
                {items.length > 1 && (
                  <span className="ml-0.5 min-w-[20px] h-5 px-1.5 rounded-full bg-white text-[#007a60] text-[11px] font-bold flex items-center justify-center">
                    {items.length}
                  </span>
                )}
              </button>
            </div>
          </div>
        )}

        {tool === 'crop' && (
          <div className="px-3 py-3 space-y-3 max-w-3xl mx-auto">
            {/* Aspect Ratio Presets */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {CROP_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setCropPreset(preset.id);
                    if (!activeItem) return;
                    const rot = getRotatedDimensions(
                      activeItem.natW || 1000,
                      activeItem.natH || 1000,
                      activeItem.edit.rotationDeg
                    );
                    const next = preset.ratio ? fitCropToRatio(rot.w, rot.h, preset.ratio) : { ...FULL_CROP };
                    setCropDraft(next);
                  }}
                  className={`px-3 py-1 rounded-full text-xs font-semibold shrink-0 whitespace-nowrap transition-colors ${
                    cropPreset === preset.id
                      ? 'bg-[#00A884] text-white'
                      : 'bg-white/10 text-white/80 hover:bg-white/20'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            {/* Straighten Slider */}
            <AdjustSlider
              label="Straighten"
              value={Math.round(activeItem.edit.straightenDeg)}
              min={-45}
              max={45}
              onStart={() => {
                if (!straightenPushedRef.current) {
                  pushUndoSnapshot();
                  straightenPushedRef.current = true;
                }
              }}
              onChange={(v) => {
                updateActiveItem((it) => ({
                  ...it,
                  edit: { ...it.edit, straightenDeg: v },
                }));
              }}
              onEnd={() => {
                straightenPushedRef.current = false;
              }}
            />

            {/* Rotate / Flip / Reset */}
            <div className="flex items-center justify-around pt-0.5">
              <button
                type="button"
                onClick={() => {
                  commitEdit((d) => {
                    d.rotationDeg = (d.rotationDeg + 270) % 360;
                    d.crop = { ...FULL_CROP };
                  });
                  setCropDraft({ ...FULL_CROP });
                  setCropPreset('free');
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-xs font-medium"
              >
                <RotateCcw className="w-4 h-4" />
                Rotate L
              </button>
              <button
                type="button"
                onClick={() => {
                  commitEdit((d) => {
                    d.rotationDeg = (d.rotationDeg + 90) % 360;
                    d.crop = { ...FULL_CROP };
                  });
                  setCropDraft({ ...FULL_CROP });
                  setCropPreset('free');
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-xs font-medium"
              >
                <RotateCw className="w-4 h-4" />
                Rotate R
              </button>
              <button
                type="button"
                onClick={() => {
                  commitEdit((d) => {
                    d.flipX = !d.flipX;
                  });
                }}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium ${
                  activeItem.edit.flipX ? 'bg-[#00A884] text-white' : 'bg-white/10 hover:bg-white/20'
                }`}
              >
                <FlipHorizontal2 className="w-4 h-4" />
                Flip
              </button>
              <button
                type="button"
                onClick={() => {
                  commitEdit((d) => {
                    d.rotationDeg = 0;
                    d.straightenDeg = 0;
                    d.flipX = false;
                    d.crop = { ...FULL_CROP };
                  });
                  setCropDraft({ ...FULL_CROP });
                  setCropPreset('free');
                }}
                className="px-3 py-1.5 rounded-full text-xs font-medium text-white/75 hover:text-white hover:bg-white/10"
              >
                Reset
              </button>
            </div>
          </div>
        )}

        {tool === 'draw' && (
          <div className="px-3 py-3 space-y-3 max-w-3xl mx-auto">
            {/* Brush modes */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {[
                  { id: 'pen' as DrawToolMode, label: 'Pen', icon: Pen },
                  { id: 'highlighter' as DrawToolMode, label: 'Marker', icon: Highlighter },
                  { id: 'eraser' as DrawToolMode, label: 'Eraser', icon: Eraser },
                ].map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setDrawMode(id)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                      drawMode === id
                        ? 'bg-[#00A884] text-white'
                        : 'bg-white/10 text-white/80 hover:bg-white/20'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {label}
                  </button>
                ))}
              </div>
              {activeItem.edit.strokes.length > 0 && (
                <button
                  type="button"
                  onClick={() => commitEdit((d) => { d.strokes = []; })}
                  className="text-xs font-medium text-red-400 hover:text-red-300 px-2 py-1"
                >
                  Clear
                </button>
              )}
            </div>

            {/* Stroke Width */}
            <div className="flex items-center gap-3">
              <span className="text-[11px] font-medium text-white/75 w-10">Size</span>
              <input
                type="range"
                min={0.006}
                max={0.042}
                step={0.002}
                value={drawSize}
                onChange={(e) => setDrawSize(Number(e.target.value))}
                className="flex-1 h-1.5 rounded-full appearance-none bg-white/20 accent-[#00A884]"
              />
              <span
                className="rounded-full shrink-0 border border-white/30"
                style={{
                  width: Math.max(8, Math.round(drawSize * 520)),
                  height: Math.max(8, Math.round(drawSize * 520)),
                  backgroundColor: drawMode === 'eraser' ? '#FFFFFF' : drawColor,
                }}
              />
            </div>

            {/* Color Swatches */}
            {drawMode !== 'eraser' && (
              <div className="flex items-center justify-center gap-2.5 overflow-x-auto py-0.5">
                {EDITOR_SWATCHES.map((sw) => (
                  <button
                    key={sw}
                    type="button"
                    onClick={() => setDrawColor(sw)}
                    aria-label={`Brush color ${sw}`}
                    className={`w-7 h-7 rounded-full shrink-0 border-2 transition-transform ${
                      drawColor === sw ? 'border-white scale-115' : 'border-white/30'
                    }`}
                    style={{ backgroundColor: sw }}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {tool === 'text' && (
          <div className="px-3 py-3 space-y-2.5 max-w-3xl mx-auto">
            <p className="text-center text-[11px] text-white/60">
              Drag text on the photo to reposition it
            </p>
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={openNewTextDraft}
                className="px-4 py-2 rounded-full bg-[#00A884] text-white text-xs font-semibold flex items-center gap-1.5"
              >
                <Plus className="w-4 h-4" />
                Add text
              </button>
              {activeText && (
                <>
                  <button
                    type="button"
                    onClick={() => openEditTextDraft(activeText)}
                    className="px-4 py-2 rounded-full bg-white/15 hover:bg-white/25 text-white text-xs font-semibold"
                  >
                    Edit text
                  </button>
                  <button
                    type="button"
                    onClick={handleDeleteSelectedText}
                    className="p-2 rounded-full bg-red-500/20 text-red-400 hover:bg-red-500/30"
                    aria-label="Delete selected text"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {tool === 'adjust' && (
          <div className="px-3 py-3 space-y-2.5 max-w-3xl mx-auto">
            {/* Filter Presets */}
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              {FILTER_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setActivePreset(preset.id);
                    commitEdit((d) => {
                      d.adjustments = { ...preset.values };
                    });
                  }}
                  className="flex flex-col items-center gap-1 shrink-0"
                >
                  <div
                    className={`w-12 h-12 rounded-lg overflow-hidden border-2 transition-all ${
                      activePreset === preset.id ? 'border-[#00A884] scale-105' : 'border-white/15'
                    }`}
                  >
                    <img
                      src={activeItem.url}
                      alt=""
                      className="w-full h-full object-cover"
                      style={{ filter: buildFilterString(preset.values) }}
                    />
                  </div>
                  <span
                    className={`text-[10px] font-medium ${
                      activePreset === preset.id ? 'text-[#4ADE80]' : 'text-white/70'
                    }`}
                  >
                    {preset.label}
                  </span>
                </button>
              ))}
            </div>

            {/* Sliders */}
            <div className="space-y-2">
              {(
                [
                  { key: 'brightness', label: 'Brightness', min: -100, max: 100 },
                  { key: 'contrast', label: 'Contrast', min: -100, max: 100 },
                  { key: 'saturation', label: 'Saturation', min: -100, max: 100 },
                  { key: 'warmth', label: 'Warmth', min: -100, max: 100 },
                  { key: 'fade', label: 'Fade', min: 0, max: 100 },
                ] as const
              ).map(({ key, label, min, max }) => (
                <AdjustSlider
                  key={key}
                  label={label}
                  value={activeItem.edit.adjustments[key]}
                  min={min}
                  max={max}
                  onStart={() => {
                    if (!adjustPushedRef.current) {
                      pushUndoSnapshot();
                      adjustPushedRef.current = true;
                    }
                  }}
                  onChange={(v) => {
                    setActivePreset('');
                    updateActiveItem((it) => ({
                      ...it,
                      edit: {
                        ...it.edit,
                        adjustments: { ...it.edit.adjustments, [key]: v },
                      },
                    }));
                  }}
                  onEnd={() => {
                    adjustPushedRef.current = false;
                  }}
                />
              ))}
            </div>

            {hasAdjustments(activeItem.edit.adjustments) && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setActivePreset('original');
                    commitEdit((d) => {
                      d.adjustments = { ...DEFAULT_ADJUSTMENTS };
                    });
                  }}
                  className="text-xs font-medium text-white/75 hover:text-white px-2 py-0.5"
                >
                  Reset adjustments
                </button>
              </div>
            )}
          </div>
        )}
      </footer>
    </motion.div>
  );
};

export default MediaEditorModal;
