/**
 * Admin-side helpers for buddy model uploads (runs in the admin's browser, no server work):
 *
 *  - optimizeModelFile(): shrinks the textures inside a .vrm / .glb (max 1024 px, JPEG for
 *    opaque images, PNG when the image has transparency) and repacks the file. VRoid Studio
 *    exports (15–30 MB) usually drop to ~3–6 MB. VRM extensions are preserved untouched.
 *  - checkMateModel(): loads the file exactly like users will (mate engine) and reports
 *    whether it is a VRM or an auto-mapped humanoid GLB — or why it can't be used.
 */
import { loadMateAvatar } from './mateAvatar.ts';

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
  normalized?: boolean;
  min?: number[];
  max?: number[];
  sparse?: { count: number; indices: { bufferView: number; byteOffset?: number; componentType: number }; values: { bufferView: number; byteOffset?: number } };
}
interface GltfJson {
  accessors?: GltfAccessor[];
  meshes?: Array<{ primitives: Array<{ targets?: Array<Record<string, number>> }> }>;
  extensionsRequired?: string[];
  buffers?: Array<{ byteLength: number; uri?: string }>;
  bufferViews?: Array<{ buffer: number; byteOffset?: number; byteLength: number; byteStride?: number; target?: number }>;
  images?: Array<{ bufferView?: number; mimeType?: string; uri?: string; name?: string }>;
  extensionsUsed?: string[];
  [k: string]: unknown;
}

export interface OptimizeResult {
  file: File;
  before: number;
  after: number;
  changed: boolean;
  note: string;
}

const pad4 = (n: number) => (n + 3) & ~3;

function parseGlb(buf: ArrayBuffer): { json: GltfJson; bin: Uint8Array | null } {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('Not a binary glTF / VRM file.');
  let off = 12;
  let json: GltfJson | null = null;
  let bin: Uint8Array | null = null;
  while (off + 8 <= buf.byteLength) {
    const len = dv.getUint32(off, true);
    const type = dv.getUint32(off + 4, true);
    const data = new Uint8Array(buf, off + 8, len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(data)) as GltfJson;
    else if (type === 0x004e4942) bin = data;
    off += 8 + pad4(len);
  }
  if (!json) throw new Error('Broken file (no JSON chunk).');
  return { json, bin };
}

function buildGlb(json: GltfJson, bin: Uint8Array): ArrayBuffer {
  let jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonLen = pad4(jsonBytes.length);
  const binLen = pad4(bin.length);
  const total = 12 + 8 + jsonLen + 8 + binLen;
  const out = new ArrayBuffer(total);
  const dv = new DataView(out);
  const u8 = new Uint8Array(out);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  u8.set(jsonBytes, 20);
  for (let i = 20 + jsonBytes.length; i < 20 + jsonLen; i++) u8[i] = 0x20;
  jsonBytes = new Uint8Array(0);
  const binOff = 20 + jsonLen;
  dv.setUint32(binOff, binLen, true);
  dv.setUint32(binOff + 4, 0x004e4942, true);
  u8.set(bin, binOff + 8);
  return out;
}

async function shrinkImage(bytes: Uint8Array, mime: string, maxSize: number, useWebp: boolean): Promise<{ bytes: Uint8Array; mime: string } | null> {
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime || 'image/png' });
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(blob);
  } catch {
    return null;
  }
  const scale = Math.min(1, maxSize / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  let hasAlpha = false;
  if (mime !== 'image/jpeg') {
    const px = ctx.getImageData(0, 0, w, h).data;
    for (let i = 3; i < px.length; i += 16) {
      if (px[i] < 250) {
        hasAlpha = true;
        break;
      }
    }
  }
  // WebP (with alpha) is ~3–5× smaller than PNG; used when this browser can encode it.
  let outBlob: Blob | null = null;
  let outMime = hasAlpha ? 'image/png' : 'image/jpeg';
  if (useWebp) {
    const webp = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/webp', 0.88));
    if (webp && webp.type === 'image/webp') {
      outBlob = webp;
      outMime = 'image/webp';
    }
  }
  if (!outBlob) outBlob = await new Promise<Blob | null>((res) => canvas.toBlob(res, outMime, 0.86));
  if (!outBlob) return null;
  const outBytes = new Uint8Array(await outBlob.arrayBuffer());
  if (outBytes.length >= bytes.length && scale === 1) return null; // not worth it
  return { bytes: outBytes, mime: outMime };
}

/** Shrinks embedded textures and repacks the GLB/VRM. Returns the original file if nothing helps. */
export async function optimizeModelFile(file: File, maxTexture = 1024): Promise<OptimizeResult> {
  const before = file.size;
  const buf = await file.arrayBuffer();
  const { json, bin } = parseGlb(buf);
  const keep = (note: string): OptimizeResult => ({ file, before, after: before, changed: false, note });
  if (!bin || !json.bufferViews || !json.images?.length) return keep('No embedded textures to optimize.');
  if ((json.buffers?.length || 0) !== 1 || json.buffers?.[0]?.uri) return keep('Multi-buffer file: uploaded as-is.');
  if (json.extensionsUsed?.some((e) => /meshopt|draco/i.test(e))) return keep('Already compressed: uploaded as-is.');

  let views: Array<Uint8Array | null> = json.bufferViews.map(
    (v) => new Uint8Array(bin.buffer, bin.byteOffset + (v.byteOffset || 0), v.byteLength)
  );
  let replaced = 0;
  let morphSaved = 0;

  // 1) Morph targets (face expressions): drop normal/tangent deltas and store position deltas
  //    sparsely (only the vertices that actually move). VRoid faces shrink by ~80–95 %.
  const accessors = json.accessors || [];
  const newViews: Uint8Array[] = [];
  const addView = (bytes: Uint8Array) => {
    newViews.push(bytes);
    return views.length + newViews.length - 1;
  };
  for (const mesh of json.meshes || []) {
    for (const prim of mesh.primitives) {
      if (!prim.targets) continue;
      for (const t of prim.targets) {
        delete t.NORMAL;
        delete t.TANGENT;
        const ai = t.POSITION;
        const acc = ai !== undefined ? accessors[ai] : undefined;
        if (!acc || acc.sparse || acc.bufferView === undefined || acc.componentType !== 5126 || acc.type !== 'VEC3') continue;
        const bvDef = json.bufferViews![acc.bufferView];
        if (bvDef.byteStride && bvDef.byteStride !== 12) continue;
        const src = views[acc.bufferView];
        if (!src) continue;
        const start = src.byteOffset + (acc.byteOffset || 0);
        const f = new Float32Array(src.buffer.slice(start, start + acc.count * 12));
        const idx: number[] = [];
        for (let i = 0; i < acc.count; i++) {
          if (Math.abs(f[i * 3]) > 1e-6 || Math.abs(f[i * 3 + 1]) > 1e-6 || Math.abs(f[i * 3 + 2]) > 1e-6) idx.push(i);
        }
        if (idx.length > acc.count * 0.7) continue;
        const ind = new Uint32Array(Math.max(1, idx.length));
        const val = new Float32Array(Math.max(1, idx.length) * 3);
        idx.forEach((v, k) => {
          ind[k] = v;
          val[k * 3] = f[v * 3];
          val[k * 3 + 1] = f[v * 3 + 1];
          val[k * 3 + 2] = f[v * 3 + 2];
        });
        if (idx.length === 0) {
          ind[0] = 0; // one explicit zero keeps the accessor valid
        }
        morphSaved += acc.count * 12 - (ind.byteLength + val.byteLength);
        delete acc.bufferView;
        delete acc.byteOffset;
        acc.sparse = {
          count: Math.max(1, idx.length),
          indices: { bufferView: addView(new Uint8Array(ind.buffer)), componentType: 5125 },
          values: { bufferView: addView(new Uint8Array(val.buffer)) },
        };
      }
    }
  }
  if (newViews.length) {
    newViews.forEach((v) => json.bufferViews!.push({ buffer: 0, byteLength: v.length }));
    views = views.concat(newViews);
  }

  const webpImages = new Set<number>();
  for (let ii = 0; ii < json.images.length; ii++) {
    const img = json.images[ii];
    if (img.bufferView === undefined) continue;
    const src = views[img.bufferView];
    if (!src) continue;
    const res = await shrinkImage(src, img.mimeType || 'image/png', maxTexture, true);
    if (res) {
      views[img.bufferView] = res.bytes;
      img.mimeType = res.mime;
      if (res.mime === 'image/webp') webpImages.add(ii);
      replaced++;
    }
  }
  if (webpImages.size) {
    // Declare WebP images properly (EXT_texture_webp) so glTF loaders accept them.
    const textures = (json.textures as Array<{ source?: number; extensions?: Record<string, unknown> }> | undefined) || [];
    textures.forEach((t) => {
      if (t.source !== undefined && webpImages.has(t.source)) {
        t.extensions = { ...(t.extensions || {}), EXT_texture_webp: { source: t.source } };
        delete t.source;
      }
    });
    json.extensionsUsed = Array.from(new Set([...(json.extensionsUsed || []), 'EXT_texture_webp']));
    json.extensionsRequired = Array.from(new Set([...(json.extensionsRequired || []), 'EXT_texture_webp']));
  }
  if (!replaced && !morphSaved) return keep('Nothing to optimize — textures and expressions are already small.');

  // 2) Drop buffer views nothing references any more and renumber the rest.
  const used = new Set<number>();
  accessors.forEach((a) => {
    if (a.bufferView !== undefined) used.add(a.bufferView);
    if (a.sparse) {
      used.add(a.sparse.indices.bufferView);
      used.add(a.sparse.values.bufferView);
    }
  });
  (json.images || []).forEach((im) => im.bufferView !== undefined && used.add(im.bufferView));
  const remap = new Map<number, number>();
  const keptViews: Uint8Array[] = [];
  const keptDefs: NonNullable<GltfJson['bufferViews']> = [];
  views.forEach((v, i) => {
    if (!v || !used.has(i)) return;
    remap.set(i, keptViews.length);
    keptViews.push(v);
    keptDefs.push(json.bufferViews![i]);
  });
  accessors.forEach((a) => {
    if (a.bufferView !== undefined) a.bufferView = remap.get(a.bufferView);
    if (a.sparse) {
      a.sparse.indices.bufferView = remap.get(a.sparse.indices.bufferView)!;
      a.sparse.values.bufferView = remap.get(a.sparse.values.bufferView)!;
    }
  });
  (json.images || []).forEach((im) => {
    if (im.bufferView !== undefined) im.bufferView = remap.get(im.bufferView);
  });
  json.bufferViews = keptDefs;

  let size = 0;
  keptViews.forEach((v) => (size = pad4(size) + v.length));
  const out = new Uint8Array(pad4(size));
  let off = 0;
  keptViews.forEach((v, i) => {
    off = pad4(off);
    out.set(v, off);
    json.bufferViews![i].byteOffset = off;
    json.bufferViews![i].byteLength = v.length;
    off += v.length;
  });
  json.buffers![0].byteLength = out.length;
  const glb = buildGlb(json, out);
  const after = glb.byteLength;
  if (after >= before) return keep('Optimization did not reduce the size.');
  const ext = /\.vrm$/i.test(file.name) ? '.vrm' : '.glb';
  const name = file.name.replace(/\.(vrm|glb)$/i, '') + '-opt' + ext;
  return {
    file: new File([glb], name, { type: 'model/gltf-binary' }),
    before,
    after,
    changed: true,
    note: [replaced ? `${replaced} texture(s) resized to ≤ ${maxTexture}px` : '', morphSaved ? 'face expressions packed' : '']
      .filter(Boolean)
      .join(', ') + '.',
  };
}

export interface MateCheckResult {
  ok: boolean;
  kind?: 'vrm' | 'glb';
  message: string;
}

/** Loads the model with the mate engine (no rendering) to make sure the shared animations fit it. */
export async function checkMateModel(file: File): Promise<MateCheckResult> {
  const url = URL.createObjectURL(file);
  try {
    const av = await loadMateAvatar(url);
    const kind = av.report.kind;
    const extras = [av.expressions ? 'face expressions' : null, av.hasSpring ? 'hair/cloth physics' : null]
      .filter(Boolean)
      .join(' + ');
    av.dispose();
    return {
      ok: true,
      kind,
      message:
        (kind === 'vrm' ? 'VRM model ✓' : 'Humanoid GLB ✓ (auto-mapped)') +
        ' — all shared animations will work' +
        (extras ? ` (${extras}).` : '.'),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      message:
        msg === 'no_humanoid_rig'
          ? 'No humanoid skeleton found. Use a .vrm (VRoid Studio / VRoid Hub) or a rigged humanoid .glb.'
          : `Could not read this model: ${msg}`,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}
