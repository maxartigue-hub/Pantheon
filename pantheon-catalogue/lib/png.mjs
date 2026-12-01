// Lecture et écriture minimales du format PNG (sans dépendance), en niveaux de gris.
// Sert à analyser les pages numérisées en basse résolution pour y repérer les illustrations.
import zlib from 'node:zlib';

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export const isPNG = b => b && b.length > 8 && Buffer.from(b.subarray(0, 8)).equals(SIG);

/** décode un PNG non entrelacé (gris, gris+alpha, RVB, RVBA, palette ; 8 bits, ou 1/2/4 bits pour gris et palette) → {w, h, g} (gris 0–255) */
export function decodePNG(buf) {
  buf = Buffer.from(buf);
  if (!isPNG(buf)) throw new Error('pas un PNG');
  let p = 8, w = 0, h = 0, depth = 8, ct = 0, inter = 0, pal = null; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len); p += 12 + len;
    if (type === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); depth = d[8]; ct = d[9]; inter = d[12]; }
    else if (type === 'PLTE') pal = d;
    else if (type === 'IDAT') idat.push(d);
    else if (type === 'IEND') break;
  }
  if (inter) throw new Error('PNG entrelacé non pris en charge');
  if (depth === 16) throw new Error('PNG 16 bits non pris en charge');
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct]; if (!ch) throw new Error('type de couleur inconnu');
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = Math.max(1, (ch * depth) >> 3), stride = Math.ceil(w * ch * depth / 8);
  const cur = Buffer.alloc(stride), prev = Buffer.alloc(stride), g = new Uint8Array(w * h);
  let q = 0;
  for (let y = 0; y < h; y++) {
    const f = raw[q++]; raw.copy(cur, 0, q, q + stride); q += stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = cur[i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[i] = v & 255;
    }
    for (let x = 0; x < w; x++) {
      let v;
      if (depth < 8) { const bit = x * depth, byte = cur[bit >> 3], sh = 8 - depth - (bit & 7), m = (1 << depth) - 1, s = (byte >> sh) & m; v = ct === 3 ? s : Math.round(s * 255 / m); if (ct === 3) { const o = v * 3; v = pal ? (pal[o] * 299 + pal[o + 1] * 587 + pal[o + 2] * 114) / 1000 : 0; } }
      else if (ct === 0 || ct === 4) v = cur[x * ch];
      else if (ct === 3) { const o = cur[x] * 3; v = pal ? (pal[o] * 299 + pal[o + 1] * 587 + pal[o + 2] * 114) / 1000 : 0; }
      else { const o = x * ch; v = (cur[o] * 299 + cur[o + 1] * 587 + cur[o + 2] * 114) / 1000; }
      g[y * w + x] = v;
    }
    cur.copy(prev);
  }
  return { w, h, g };
}

const CRC = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
function crc(b) { let c = -1; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function chunk(type, d) { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(type, 'latin1'), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); }
/** encode une image en niveaux de gris (tests, aperçus) */
export function encodePNG(w, h, g) {
  const hd = Buffer.alloc(13); hd.writeUInt32BE(w, 0); hd.writeUInt32BE(h, 4); hd[8] = 8; hd[9] = 0;
  const raw = Buffer.alloc((w + 1) * h); for (let y = 0; y < h; y++) { raw[y * (w + 1)] = 0; for (let x = 0; x < w; x++) raw[y * (w + 1) + 1 + x] = g[y * w + x]; }
  return Buffer.concat([SIG, chunk('IHDR', hd), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
