import zlib from 'node:zlib';

/**
 * Round 43: still preview (PNG) of an animated GIF sticker - the first frame, scaled down.
 *
 * Animated getstickerpack.com packs are 512x512 GIFs of 1-4 MB each. The sticker panel grid shows
 * dozens of them at once, so it gets this small still PNG instead (like Telegram's thumbnails), and the
 * full animation is only loaded for a sticker that is actually shown in a chat.
 * Dependency-free: a minimal GIF87a/89a decoder (first image only, LZW, interlace, transparency)
 * and a PNG encoder on node:zlib. Throws on anything malformed; callers fall back to the emoji.
 */

const MAX_SIDE = 4096;

export function isGif(buf: Buffer): boolean {
  return buf.length > 13 && buf.toString('ascii', 0, 4) === 'GIF8';
}

function lzwDecode(data: Buffer, minCodeSize: number, pixelCount: number): Uint8Array {
  if (minCodeSize < 2 || minCodeSize > 8) throw new Error('bad LZW code size');
  const out = new Uint8Array(pixelCount);
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  const prefix = new Int32Array(4096);
  const suffix = new Uint8Array(4096);
  const lengths = new Uint16Array(4096);
  for (let i = 0; i < clear; i++) {
    prefix[i] = -1;
    suffix[i] = i;
    lengths[i] = 1;
  }
  let codeSize = minCodeSize + 1;
  let next = eoi + 1;
  let prev = -1;
  let bitBuf = 0;
  let bitCnt = 0;
  let op = 0;
  const stack = new Uint8Array(4097);
  for (let ip = 0; ip < data.length && op < pixelCount; ) {
    while (bitCnt < codeSize && ip < data.length) {
      bitBuf |= data[ip++] << bitCnt;
      bitCnt += 8;
    }
    if (bitCnt < codeSize) break;
    const code = bitBuf & ((1 << codeSize) - 1);
    bitBuf >>>= codeSize;
    bitCnt -= codeSize;
    if (code === clear) {
      codeSize = minCodeSize + 1;
      next = eoi + 1;
      prev = -1;
      continue;
    }
    if (code === eoi) break;
    let cur = code;
    let first: number;
    if (code >= next) {
      if (prev < 0 || code > next) throw new Error('bad LZW stream');
      cur = prev; // KwKwK case: prev + first(prev)
    }
    // unwind cur into the stack
    let sp = 0;
    let c = cur;
    while (c >= 0) {
      stack[sp++] = suffix[c];
      c = prefix[c];
      if (sp > 4096) throw new Error('bad LZW chain');
    }
    first = stack[sp - 1];
    while (sp > 0 && op < pixelCount) out[op++] = stack[--sp];
    if (code >= next && op < pixelCount) out[op++] = first;
    if (prev >= 0 && next < 4096) {
      prefix[next] = prev;
      suffix[next] = first;
      lengths[next] = lengths[prev] + 1;
      next++;
      if (next === 1 << codeSize && codeSize < 12) codeSize++;
    }
    prev = code;
  }
  return out;
}

/** First frame of a GIF as RGBA (full logical screen, transparent where the frame does not paint). */
function decodeFirstFrame(buf: Buffer): { w: number; h: number; rgba: Uint8Array } {
  if (!isGif(buf)) throw new Error('not a GIF');
  const w = buf.readUInt16LE(6);
  const h = buf.readUInt16LE(8);
  if (!w || !h || w > MAX_SIDE || h > MAX_SIDE) throw new Error('bad GIF size');
  const flags = buf[10];
  let p = 13;
  let gct: Buffer | null = null;
  if (flags & 0x80) {
    const n = 3 * (1 << ((flags & 7) + 1));
    gct = buf.subarray(p, p + n);
    p += n;
  }
  let transparent = -1;
  while (p < buf.length) {
    const b = buf[p++];
    if (b === 0x21) {
      const label = buf[p++];
      if (label === 0xf9 && buf[p] >= 4) {
        const packed = buf[p + 1];
        if (packed & 1) transparent = buf[p + 4];
      }
      // skip sub-blocks
      while (p < buf.length) {
        const len = buf[p++];
        if (!len) break;
        p += len;
      }
      continue;
    }
    if (b === 0x2c) {
      const fx = buf.readUInt16LE(p);
      const fy = buf.readUInt16LE(p + 2);
      const fw = buf.readUInt16LE(p + 4);
      const fh = buf.readUInt16LE(p + 6);
      const iflags = buf[p + 8];
      p += 9;
      let ct = gct;
      if (iflags & 0x80) {
        const n = 3 * (1 << ((iflags & 7) + 1));
        ct = buf.subarray(p, p + n);
        p += n;
      }
      if (!ct) throw new Error('GIF has no colour table');
      if (!fw || !fh || fw > MAX_SIDE || fh > MAX_SIDE) throw new Error('bad frame size');
      const minCode = buf[p++];
      const parts: Buffer[] = [];
      let terminated = false;
      while (p < buf.length) {
        const len = buf[p++];
        if (!len) {
          terminated = true;
          break;
        }
        if (p + len > buf.length) break;
        parts.push(buf.subarray(p, p + len));
        p += len;
      }
      // R47: the first frame is decoded while the GIF is still downloading -> only once it is complete.
      if (!terminated) throw new Error('GIF frame is incomplete');
      const idx = lzwDecode(Buffer.concat(parts), minCode, fw * fh);
      const interlaced = (iflags & 0x40) !== 0;
      const rowOrder: number[] = [];
      if (interlaced) {
        for (const [start, step] of [
          [0, 8],
          [4, 8],
          [2, 4],
          [1, 2],
        ]) {
          for (let y = start; y < fh; y += step) rowOrder.push(y);
        }
      } else {
        for (let y = 0; y < fh; y++) rowOrder.push(y);
      }
      const rgba = new Uint8Array(w * h * 4);
      for (let r = 0; r < fh; r++) {
        const y = fy + rowOrder[r];
        if (y >= h) continue;
        for (let x = 0; x < fw; x++) {
          const xx = fx + x;
          if (xx >= w) continue;
          const ci = idx[r * fw + x];
          if (ci === transparent) continue;
          if (ci * 3 + 2 >= ct.length) continue;
          const o = (y * w + xx) * 4;
          rgba[o] = ct[ci * 3];
          rgba[o + 1] = ct[ci * 3 + 1];
          rgba[o + 2] = ct[ci * 3 + 2];
          rgba[o + 3] = 255;
        }
      }
      return { w, h, rgba };
    }
    if (b === 0x3b) break;
    throw new Error('bad GIF block');
  }
  throw new Error('GIF has no image');
}

/** Area-average downscale (premultiplied alpha, so transparent edges stay clean). */
function downscale(src: Uint8Array, w: number, h: number, maxSide: number): { w: number; h: number; rgba: Uint8Array } {
  const scale = Math.min(1, maxSide / Math.max(w, h));
  if (scale >= 1) return { w, h, rgba: src };
  const nw = Math.max(1, Math.round(w * scale));
  const nh = Math.max(1, Math.round(h * scale));
  const out = new Uint8Array(nw * nh * 4);
  const sx = w / nw;
  const sy = h / nh;
  for (let y = 0; y < nh; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < nw; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;
      for (let yy = y0; yy < y1 && yy < h; yy++) {
        for (let xx = x0; xx < x1 && xx < w; xx++) {
          const o = (yy * w + xx) * 4;
          const al = src[o + 3];
          r += src[o] * al;
          g += src[o + 1] * al;
          b += src[o + 2] * al;
          a += al;
          n++;
        }
      }
      const o = (y * nw + x) * 4;
      if (a > 0) {
        out[o] = Math.round(r / a);
        out[o + 1] = Math.round(g / a);
        out[o + 2] = Math.round(b / a);
        out[o + 3] = Math.round(a / n);
      }
    }
  }
  return { w: nw, h: nh, rgba: out };
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function encodePng(w: number, h: number, rgba: Uint8Array): Buffer {
  // R47: per-row adaptive filter (None / Sub / Up / Paeth, smallest sum of |bytes|) like libpng -
  // sticker thumbnails come out ~30-40% smaller than with filter None.
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  const cand = [new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride)];
  const types = [0, 1, 2, 4];
  for (let y = 0; y < h; y++) {
    const row = y * stride;
    const prev = row - stride;
    let best = 0;
    let bestSum = Infinity;
    for (let t = 0; t < 4; t++) {
      const out = cand[t];
      let sum = 0;
      for (let i = 0; i < stride; i++) {
        const x = rgba[row + i];
        const a = i >= 4 ? rgba[row + i - 4] : 0;
        const b = y > 0 ? rgba[prev + i] : 0;
        const c = y > 0 && i >= 4 ? rgba[prev + i - 4] : 0;
        const v = types[t] === 0 ? x : types[t] === 1 ? x - a : types[t] === 2 ? x - b : x - paeth(a, b, c);
        const byte = v & 0xff;
        out[i] = byte;
        sum += byte < 128 ? byte : 256 - byte;
        if (sum >= bestSum) break;
      }
      if (sum < bestSum) {
        bestSum = sum;
        best = t;
      }
    }
    // recompute the winner fully (its loop may have been cut short only if it was not the best)
    const out = cand[best];
    for (let i = 0; i < stride; i++) {
      const x = rgba[row + i];
      const a = i >= 4 ? rgba[row + i - 4] : 0;
      const b = y > 0 ? rgba[prev + i] : 0;
      const c = y > 0 && i >= 4 ? rgba[prev + i - 4] : 0;
      const tt = types[best];
      out[i] = (tt === 0 ? x : tt === 1 ? x - a : tt === 2 ? x - b : x - paeth(a, b, c)) & 0xff;
    }
    raw[y * (stride + 1)] = types[best];
    Buffer.from(out.buffer, out.byteOffset, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** PNG still of the GIF's first frame, longest side at most `maxSide` px. */
export function gifFirstFramePng(gif: Buffer, maxSide = 192): Buffer {
  const f = decodeFirstFrame(gif);
  const s = downscale(f.rgba, f.w, f.h, maxSide);
  return encodePng(s.w, s.h, s.rgba);
}

// ---------------------------------------------------------------------------------------------
// Round 47: still preview of a static PNG sticker (getstickerpack originals are 512 px PNGs of
// 100-500 KB; the chat bubble / sticker panel only need ~192 px). Minimal PNG decoder: 8-bit
// gray / RGB / palette (1-8 bit) / gray+alpha / RGBA, 16-bit (high byte), interlace not supported
// (throws -> caller serves the original file).
// ---------------------------------------------------------------------------------------------
function decodePng(buf: Buffer): { w: number; h: number; rgba: Uint8Array } {
  if (buf.length < 33 || buf[0] !== 0x89 || buf.toString('ascii', 1, 4) !== 'PNG') throw new Error('not png');
  let pos = 8;
  let w = 0;
  let h = 0;
  let depth = 0;
  let ctype = 0;
  let interlace = 0;
  let palette: Buffer | null = null;
  let trns: Buffer | null = null;
  const idat: Buffer[] = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      depth = data[8];
      ctype = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  if (!w || !h || w > MAX_SIDE || h > MAX_SIDE) throw new Error('bad size');
  if (interlace) throw new Error('interlaced');
  const channels = ctype === 0 ? 1 : ctype === 2 ? 3 : ctype === 3 ? 1 : ctype === 4 ? 2 : ctype === 6 ? 4 : 0;
  if (!channels) throw new Error('bad color type');
  if (ctype === 3 && !palette) throw new Error('no palette');
  if (![1, 2, 4, 8, 16].includes(depth) || (depth < 8 && ctype !== 0 && ctype !== 3)) throw new Error('bad depth');
  const bitsPP = channels * depth;
  const bpp = Math.max(1, bitsPP >> 3);
  const stride = Math.ceil((w * bitsPP) / 8);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  if (raw.length < (stride + 1) * h) throw new Error('short data');
  const px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const row = y * stride;
    const prev = row - stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i];
      const a = i >= bpp ? px[row + i - bpp] : 0;
      const b = y > 0 ? px[prev + i] : 0;
      const c = y > 0 && i >= bpp ? px[prev + i - bpp] : 0;
      px[row + i] = (f === 0 ? x : f === 1 ? x + a : f === 2 ? x + b : f === 3 ? x + ((a + b) >> 1) : x + paeth(a, b, c)) & 0xff;
    }
  }
  const rgba = new Uint8Array(w * h * 4);
  const sample = (row: number, idx: number): number => {
    if (depth === 8) return px[row + idx];
    if (depth === 16) return px[row + idx * 2];
    const perByte = 8 / depth;
    const byte = px[row + Math.floor(idx / perByte)];
    const shift = 8 - depth * ((idx % perByte) + 1);
    return (byte >> shift) & ((1 << depth) - 1);
  };
  for (let y = 0; y < h; y++) {
    const row = y * stride;
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (ctype === 3) {
        const k = sample(row, x);
        rgba[o] = palette![k * 3] ?? 0;
        rgba[o + 1] = palette![k * 3 + 1] ?? 0;
        rgba[o + 2] = palette![k * 3 + 2] ?? 0;
        rgba[o + 3] = trns && k < trns.length ? trns[k] : 255;
      } else if (ctype === 0 || ctype === 4) {
        let g = sample(row, x * channels);
        if (depth < 8) g = Math.round((g * 255) / ((1 << depth) - 1));
        rgba[o] = rgba[o + 1] = rgba[o + 2] = g;
        rgba[o + 3] = ctype === 4 ? sample(row, x * 2 + 1) : 255;
      } else {
        rgba[o] = sample(row, x * channels);
        rgba[o + 1] = sample(row, x * channels + 1);
        rgba[o + 2] = sample(row, x * channels + 2);
        rgba[o + 3] = ctype === 6 ? sample(row, x * 4 + 3) : 255;
      }
    }
  }
  return { w, h, rgba };
}

/** Small PNG still of a static PNG sticker (longest side `maxSide`). Throws if it can't be decoded. */
export function pngThumbnail(png: Buffer, maxSide = 192): Buffer {
  const f = decodePng(png);
  const s = downscale(f.rgba, f.w, f.h, maxSide);
  return encodePng(s.w, s.h, s.rgba);
}
