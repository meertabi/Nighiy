export interface CropRect {
  /** Normalized 0..1 coordinates within the rotated/flipped base image. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export type CropPresetId = 'free' | '1:1' | '4:3' | '3:4' | '16:9' | '9:16';

export interface CropPreset {
  id: CropPresetId;
  label: string;
  /** Target width / height ratio, or null for freeform. */
  ratio: number | null;
}

export const CROP_PRESETS: CropPreset[] = [
  { id: 'free', label: 'Free', ratio: null },
  { id: '1:1', label: '1:1', ratio: 1 },
  { id: '4:3', label: '4:3', ratio: 4 / 3 },
  { id: '3:4', label: '3:4', ratio: 3 / 4 },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
  { id: '9:16', label: '9:16', ratio: 9 / 16 },
];

export interface ImageAdjustments {
  brightness: number; // -100..100
  contrast: number; // -100..100
  saturation: number; // -100..100
  warmth: number; // -100..100
  fade: number; // 0..100
}

export const DEFAULT_ADJUSTMENTS: ImageAdjustments = {
  brightness: 0,
  contrast: 0,
  saturation: 0,
  warmth: 0,
  fade: 0,
};

export interface FilterPreset {
  id: string;
  label: string;
  values: ImageAdjustments;
}

export const FILTER_PRESETS: FilterPreset[] = [
  { id: 'original', label: 'Original', values: { ...DEFAULT_ADJUSTMENTS } },
  { id: 'vivid', label: 'Vivid', values: { brightness: 6, contrast: 18, saturation: 32, warmth: 6, fade: 0 } },
  { id: 'warm', label: 'Warm', values: { brightness: 8, contrast: 8, saturation: 14, warmth: 38, fade: 4 } },
  { id: 'cool', label: 'Cool', values: { brightness: 4, contrast: 10, saturation: -4, warmth: -34, fade: 0 } },
  { id: 'bw', label: 'B&W', values: { brightness: 4, contrast: 22, saturation: -100, warmth: 0, fade: 6 } },
  { id: 'fade', label: 'Fade', values: { brightness: 12, contrast: -14, saturation: -16, warmth: 10, fade: 34 } },
];

export interface StrokePoint {
  x: number; // normalized 0..1 of the displayed crop frame
  y: number;
}

export type DrawToolMode = 'pen' | 'highlighter' | 'eraser';

export interface DrawStroke {
  id: string;
  mode: DrawToolMode;
  color: string;
  /** Fraction of the shorter frame side (e.g. 0.012) so stroke weight matches preview and export. */
  widthRatio: number;
  points: StrokePoint[];
}

export type TextOverlayStyle = 'plain' | 'pill' | 'outline';

export interface TextOverlay {
  id: string;
  text: string;
  x: number; // normalized 0..1 center within the displayed crop frame
  y: number;
  color: string;
  /** Fraction of the shorter frame side (e.g. 0.068). */
  sizeRatio: number;
  style: TextOverlayStyle;
}

export interface MediaEditState {
  rotationDeg: number; // multiples of 90 (0, 90, 180, 270)
  straightenDeg: number; // -45..45
  flipX: boolean;
  crop: CropRect;
  adjustments: ImageAdjustments;
  strokes: DrawStroke[];
  texts: TextOverlay[];
}

export const EDITOR_SWATCHES = [
  '#FFFFFF',
  '#111111',
  '#FF3B30',
  '#FF9500',
  '#FFCC00',
  '#34C759',
  '#00A884',
  '#0A84FF',
  '#AF52DE',
  '#FF2D55',
];

export const FULL_CROP: CropRect = { x: 0, y: 0, w: 1, h: 1 };

export function createDefaultEditState(): MediaEditState {
  return {
    rotationDeg: 0,
    straightenDeg: 0,
    flipX: false,
    crop: { ...FULL_CROP },
    adjustments: { ...DEFAULT_ADJUSTMENTS },
    strokes: [],
    texts: [],
  };
}

export function cloneEditState(s: MediaEditState): MediaEditState {
  return {
    rotationDeg: s.rotationDeg,
    straightenDeg: s.straightenDeg,
    flipX: s.flipX,
    crop: { ...s.crop },
    adjustments: { ...s.adjustments },
    strokes: s.strokes.map((st) => ({
      ...st,
      points: st.points.map((p) => ({ x: p.x, y: p.y })),
    })),
    texts: s.texts.map((t) => ({ ...t })),
  };
}

export function isFullCrop(crop: CropRect): boolean {
  const eps = 0.002;
  return crop.x <= eps && crop.y <= eps && crop.w >= 1 - eps && crop.h >= 1 - eps;
}

export function hasAdjustments(adj: ImageAdjustments): boolean {
  return (
    adj.brightness !== 0 ||
    adj.contrast !== 0 ||
    adj.saturation !== 0 ||
    adj.warmth !== 0 ||
    adj.fade !== 0
  );
}

export function hasEdits(state: MediaEditState | undefined | null): boolean {
  if (!state) return false;
  return (
    state.rotationDeg % 360 !== 0 ||
    Math.abs(state.straightenDeg) > 0.05 ||
    state.flipX ||
    !isFullCrop(state.crop) ||
    hasAdjustments(state.adjustments) ||
    state.strokes.length > 0 ||
    state.texts.length > 0
  );
}

/** Build a CSS / Canvas2D filter string from basic adjustment sliders. */
export function buildFilterString(adj: ImageAdjustments): string {
  const brightness = 1 + adj.brightness / 160 + adj.fade / 320;
  const contrast = 1 + adj.contrast / 130 - adj.fade / 260;
  const saturate = Math.max(0, 1 + adj.saturation / 100 - adj.fade / 400);
  const parts: string[] = [];
  if (Math.abs(brightness - 1) > 0.002) parts.push(`brightness(${brightness.toFixed(3)})`);
  if (Math.abs(contrast - 1) > 0.002) parts.push(`contrast(${Math.max(0.2, contrast).toFixed(3)})`);
  if (Math.abs(saturate - 1) > 0.002) parts.push(`saturate(${saturate.toFixed(3)})`);
  if (adj.warmth > 0) {
    const sepia = (adj.warmth / 100) * 0.36;
    parts.push(`sepia(${sepia.toFixed(3)})`);
  } else if (adj.warmth < 0) {
    const hue = (adj.warmth / 100) * 18;
    parts.push(`hue-rotate(${hue.toFixed(1)}deg)`);
  }
  return parts.length > 0 ? parts.join(' ') : 'none';
}

export function getRotatedDimensions(natW: number, natH: number, rotationDeg: number): { w: number; h: number } {
  const norm = ((rotationDeg % 360) + 360) % 360;
  if (norm === 90 || norm === 270) return { w: natH, h: natW };
  return { w: natW, h: natH };
}

export function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function clampCrop(crop: CropRect, minSize = 0.08): CropRect {
  const w = clamp(crop.w, minSize, 1);
  const h = clamp(crop.h, minSize, 1);
  const x = clamp(crop.x, 0, 1 - w);
  const y = clamp(crop.y, 0, 1 - h);
  return { x, y, w, h };
}

/**
 * Compute a centered crop rectangle matching targetRatio (width / height) inside an image
 * of base dimensions (baseW, baseH).
 */
export function fitCropToRatio(baseW: number, baseH: number, targetRatio: number): CropRect {
  if (baseW <= 0 || baseH <= 0) return { ...FULL_CROP };
  const imgRatio = baseW / baseH;
  if (imgRatio > targetRatio) {
    const w = targetRatio / imgRatio;
    return clampCrop({ x: (1 - w) / 2, y: 0, w, h: 1 });
  }
  const h = imgRatio / targetRatio;
  return clampCrop({ x: 0, y: (1 - h) / 2, w: 1, h });
}

/** Draw vector strokes onto a canvas context of size (w, h). Eraser only erases strokes on the stroke canvas. */
export function renderStrokesToCanvas(
  ctx: CanvasRenderingContext2D,
  strokes: DrawStroke[],
  w: number,
  h: number
): void {
  ctx.clearRect(0, 0, w, h);
  if (strokes.length === 0) return;
  const minSide = Math.min(w, h);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;
    const lw = Math.max(1.5, stroke.widthRatio * minSide);
    ctx.save();
    if (stroke.mode === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.globalAlpha = 1;
      ctx.strokeStyle = 'rgba(0,0,0,1)';
      ctx.lineWidth = lw * 1.4;
    } else if (stroke.mode === 'highlighter') {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 0.42;
      ctx.strokeStyle = stroke.color;
      ctx.lineWidth = lw * 2.2;
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.strokeStyle = stroke.color;
      ctx.lineWidth = lw;
    }

    ctx.beginPath();
    if (stroke.points.length === 1) {
      const p = stroke.points[0];
      ctx.fillStyle = stroke.mode === 'eraser' ? 'rgba(0,0,0,1)' : stroke.color;
      ctx.arc(p.x * w, p.y * h, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.moveTo(stroke.points[0].x * w, stroke.points[0].y * h);
      for (let i = 1; i < stroke.points.length - 1; i++) {
        const cur = stroke.points[i];
        const next = stroke.points[i + 1];
        const mx = ((cur.x + next.x) / 2) * w;
        const my = ((cur.y + next.y) / 2) * h;
        ctx.quadraticCurveTo(cur.x * w, cur.y * h, mx, my);
      }
      const last = stroke.points[stroke.points.length - 1];
      ctx.lineTo(last.x * w, last.y * h);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

export function isLightHex(hex: string): boolean {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 > 186;
}

/** Render text overlays onto a canvas context of size (w, h). */
export function renderTextsToCanvas(
  ctx: CanvasRenderingContext2D,
  texts: TextOverlay[],
  w: number,
  h: number
): void {
  if (texts.length === 0) return;
  const minSide = Math.min(w, h);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (const t of texts) {
    const content = t.text.trim();
    if (!content) continue;
    const fontSize = Math.max(12, Math.round(t.sizeRatio * minSide));
    ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    const lines = content.split('\n');
    const lineHeight = fontSize * 1.22;
    const cx = t.x * w;
    const cy = t.y * h;
    const startY = cy - ((lines.length - 1) * lineHeight) / 2;

    if (t.style === 'pill') {
      const padX = fontSize * 0.42;
      const padY = fontSize * 0.2;
      const maxLineW = Math.max(...lines.map((ln) => ctx.measureText(ln).width));
      const boxW = maxLineW + padX * 2;
      const boxH = lines.length * lineHeight + padY * 1.4;
      ctx.save();
      ctx.fillStyle = t.color;
      drawRoundedRectPath(ctx, cx - boxW / 2, cy - boxH / 2, boxW, boxH, fontSize * 0.34);
      ctx.fill();
      ctx.fillStyle = isLightHex(t.color) ? '#111111' : '#FFFFFF';
      lines.forEach((ln, idx) => ctx.fillText(ln, cx, startY + idx * lineHeight));
      ctx.restore();
    } else if (t.style === 'outline') {
      ctx.save();
      ctx.lineWidth = Math.max(2, fontSize * 0.14);
      ctx.lineJoin = 'round';
      ctx.strokeStyle = isLightHex(t.color) ? 'rgba(0,0,0,0.88)' : 'rgba(255,255,255,0.92)';
      ctx.fillStyle = t.color;
      lines.forEach((ln, idx) => {
        const ly = startY + idx * lineHeight;
        ctx.strokeText(ln, cx, ly);
        ctx.fillText(ln, cx, ly);
      });
      ctx.restore();
    } else {
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = Math.max(4, fontSize * 0.25);
      ctx.shadowOffsetY = Math.max(1, fontSize * 0.06);
      ctx.fillStyle = t.color;
      lines.forEach((ln, idx) => ctx.fillText(ln, cx, startY + idx * lineHeight));
      ctx.restore();
    }
  }
  ctx.restore();
}

/** Draw the base image with rotation, flip, straighten zoom-to-fill, and adjustments onto (ctx, outW, outH). */
function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Could not decode image: ${file.name}`));
    };
    img.src = url;
  });
}

const MAX_CANVAS_DIM = 4096;
const MAX_CANVAS_AREA = 16_000_000;

function pickOutputMime(file: File): { mime: string; ext: string; quality: number } {
  const type = (file.type || '').toLowerCase();
  const dotIdx = file.name.lastIndexOf('.');
  const origExt = dotIdx >= 0 ? file.name.slice(dotIdx).toLowerCase() : '';
  if (type === 'image/png' || origExt === '.png') return { mime: 'image/png', ext: '.png', quality: 1 };
  if (type === 'image/webp' || origExt === '.webp') return { mime: 'image/webp', ext: '.webp', quality: 0.92 };
  // Animated GIF / BMP / AVIF fall back to JPEG or PNG cleanly when edited.
  if (type === 'image/gif' || origExt === '.gif') return { mime: 'image/png', ext: '.png', quality: 1 };
  return { mime: 'image/jpeg', ext: origExt === '.jpeg' ? '.jpeg' : '.jpg', quality: 0.92 };
}

function replaceExtension(name: string, nextExt: string): string {
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx <= 0) return `${name}${nextExt}`;
  return `${name.slice(0, dotIdx)}${nextExt}`;
}

/**
 * Exports an image with all non-destructive edits baked in at full resolution (safely capped for mobile canvases).
 * Returns the exact original File untouched if no edits were applied.
 */
export async function exportEditedImage(file: File, state: MediaEditState | undefined): Promise<File> {
  if (!state || !hasEdits(state)) return file;

  const img = await loadImageFromFile(file);
  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  if (!natW || !natH) return file;

  // Step 1: rotated/flipped full canvas
  const rot = getRotatedDimensions(natW, natH, state.rotationDeg);
  const crop = clampCrop(state.crop);

  let targetW = Math.max(1, Math.round(rot.w * crop.w));
  let targetH = Math.max(1, Math.round(rot.h * crop.h));

  // Cap output to stay safe on iOS Safari / Android WebView canvas limits
  const maxDimScale = Math.min(1, MAX_CANVAS_DIM / Math.max(targetW, targetH));
  const areaScale = Math.min(1, Math.sqrt(MAX_CANVAS_AREA / Math.max(1, targetW * targetH)));
  const scale = Math.min(maxDimScale, areaScale);
  targetW = Math.max(1, Math.round(targetW * scale));
  targetH = Math.max(1, Math.round(targetH * scale));

  // Step 2: render cropped + straightened + adjusted photo into output canvas
  const out = document.createElement('canvas');
  out.width = targetW;
  out.height = targetH;
  const octx = out.getContext('2d');
  if (!octx) return file;

  const fullW = targetW / crop.w;
  const fullH = targetH / crop.h;

  // Slight zoom-to-fill when straightening so corners stay filled
  const straightenRad = (state.straightenDeg * Math.PI) / 180;
  let straightScale = 1;
  if (Math.abs(straightenRad) > 0.0005) {
    const absCos = Math.abs(Math.cos(straightenRad));
    const absSin = Math.abs(Math.sin(straightenRad));
    const aspect = rot.w / rot.h;
    straightScale = Math.max(absCos + absSin * aspect, absCos + absSin / aspect);
  }

  octx.save();
  const filter = buildFilterString(state.adjustments);
  if (filter !== 'none' && 'filter' in octx) {
    octx.filter = filter;
  }

  // Translate so the crop top-left sits at (0,0), then transform around the full rotated center
  const fullCenterX = (0.5 - crop.x) * fullW;
  const fullCenterY = (0.5 - crop.y) * fullH;
  octx.translate(fullCenterX, fullCenterY);
  octx.rotate(((state.rotationDeg % 360) * Math.PI) / 180 + straightenRad);
  octx.scale((state.flipX ? -1 : 1) * straightScale, straightScale);

  const normRot = ((state.rotationDeg % 360) + 360) % 360;
  const drawW = normRot === 90 || normRot === 270 ? fullH : fullW;
  const drawH = normRot === 90 || normRot === 270 ? fullW : fullH;
  octx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
  octx.restore();

  // Optional subtle fade veil matching CSS/preview look
  if (state.adjustments.fade > 0) {
    octx.save();
    octx.fillStyle = `rgba(240, 236, 228, ${((state.adjustments.fade / 100) * 0.2).toFixed(3)})`;
    octx.fillRect(0, 0, targetW, targetH);
    octx.restore();
  }

  // Step 3: composite drawing strokes from an isolated canvas so eraser only affects strokes
  if (state.strokes.length > 0) {
    const strokeCanvas = document.createElement('canvas');
    strokeCanvas.width = targetW;
    strokeCanvas.height = targetH;
    const sctx = strokeCanvas.getContext('2d');
    if (sctx) {
      renderStrokesToCanvas(sctx, state.strokes, targetW, targetH);
      octx.drawImage(strokeCanvas, 0, 0);
    }
  }

  // Step 4: composite text overlays
  if (state.texts.length > 0) {
    renderTextsToCanvas(octx, state.texts, targetW, targetH);
  }

  const { mime, ext, quality } = pickOutputMime(file);
  const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, mime, quality));
  if (!blob) return file;

  const outName = replaceExtension(file.name, ext);
  return new File([blob], outName, { type: mime, lastModified: Date.now() });
}
