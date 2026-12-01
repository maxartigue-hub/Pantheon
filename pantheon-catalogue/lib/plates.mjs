// Illustrations dans les livres numérisés : lecture du texte océrisé avec positions (DjVu XML ou hOCR),
// repérage des planches sur l’image de la page (zones sombres sans texte), légende voisine, analyse de la légende.
import { tokens, strip } from './util.mjs';

const num = s => +s;
const ent = s => String(s).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n));
const box = (a, b, c, d) => ({ x0: Math.min(a, c), y0: Math.min(b, d), x1: Math.max(a, c), y1: Math.max(b, d) });

/** pages d’un fichier DjVu XML (Internet Archive *_djvu.xml) : dimensions, lignes et mots positionnés */
export function parseDjvu(xml) {
  const pages = [];
  for (const m of xml.matchAll(/<OBJECT\b([^>]*)>([\s\S]*?)<\/OBJECT>/g)) {
    const at = m[1], w = num((at.match(/width="(\d+)"/) || [])[1]), h = num((at.match(/height="(\d+)"/) || [])[1]);
    const lines = [];
    for (const l of m[2].matchAll(/<LINE>([\s\S]*?)<\/LINE>/g)) {
      const ws = [...l[1].matchAll(/<WORD coords="(\d+),(\d+),(\d+),(\d+)[^"]*"[^>]*>([\s\S]*?)<\/WORD>/g)].map(x => ({ ...box(+x[1], +x[2], +x[3], +x[4]), t: ent(x[5]).trim() })).filter(x => x.t);
      if (ws.length) lines.push(lineOf(ws));
    }
    pages.push({ w, h, lines, n: lines.reduce((s, l) => s + l.words.length, 0) });
  }
  return pages;
}
/** pages d’un fichier hOCR (Internet Archive *_hocr.html) */
export function parseHocr(html) {
  const pages = [], parts = html.split(/<div[^>]*class=['"]ocr_page['"]/).slice(1);
  for (const part of parts) {
    const bb = (part.match(/bbox (\d+) (\d+) (\d+) (\d+)/) || []).map(Number);
    const lines = [];
    for (const l of part.split(/<span[^>]*class=['"]ocr_(?:line|caption|header|textfloat)['"]/).slice(1)) {
      const ws = [...l.matchAll(/class=['"]ocrx_word['"][^>]*title=['"]bbox (\d+) (\d+) (\d+) (\d+)[^'"]*['"][^>]*>([\s\S]*?)<\/span>/g)].map(x => ({ ...box(+x[1], +x[2], +x[3], +x[4]), t: ent(x[5].replace(/<[^>]+>/g, '')).trim() })).filter(x => x.t);
      if (ws.length) lines.push(lineOf(ws));
    }
    pages.push({ w: bb[3] || 0, h: bb[4] || 0, lines, n: lines.reduce((s, l) => s + l.words.length, 0) });
  }
  return pages;
}
function lineOf(ws) { return { x0: Math.min(...ws.map(w => w.x0)), y0: Math.min(...ws.map(w => w.y0)), x1: Math.max(...ws.map(w => w.x1)), y1: Math.max(...ws.map(w => w.y1)), t: ws.map(w => w.t).join(' '), words: ws }; }

/**
 * Repère les illustrations d’une page : image en gris {w,h,g} de la page (basse résolution) + lignes océrisées (coordonnées de la page).
 * Renvoie des zones {x,y,w,h} en coordonnées de la page d’origine, du plus grand au plus petit, avec la légende voisine.
 */
export function findPlates(page, img, opt = {}) {
  const { w: W, h: H, g } = img, s = W / (page.w || W), B = Math.max(3, Math.round(W / 64));
  // niveau du papier et seuil d’encre
  const hist = new Uint32Array(256); for (let i = 0; i < g.length; i++) hist[g[i]]++;
  let acc = 0, p90 = 255; for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= g.length * .9) { p90 = v; break; } }
  const thr = Math.max(40, p90 - 45);
  // masque du texte (lignes océrisées, légèrement élargies)
  const tm = new Uint8Array(W * H);
  for (const l of page.lines || []) for (const wd of l.words) {
    const x0 = Math.max(0, Math.floor(wd.x0 * s) - 2), x1 = Math.min(W - 1, Math.ceil(wd.x1 * s) + 2), y0 = Math.max(0, Math.floor(wd.y0 * s) - 2), y1 = Math.min(H - 1, Math.ceil(wd.y1 * s) + 2);
    for (let y = y0; y <= y1; y++) tm.fill(1, y * W + x0, y * W + x1 + 1);
  }
  const gw = Math.ceil(W / B), gh = Math.ceil(H / B), pic = new Uint8Array(gw * gh);
  for (let by = 0; by < gh; by++) for (let bx = 0; bx < gw; bx++) {
    let n = 0, ink = 0, txt = 0, sum = 0, sq = 0;
    for (let y = by * B; y < Math.min(H, by * B + B); y++) for (let x = bx * B; x < Math.min(W, bx * B + B); x++) { const i = y * W + x, v = g[i]; n++; sum += v; sq += v * v; if (tm[i]) txt++; else if (v < thr) ink++; }
    const mean = sum / n, sd = Math.sqrt(Math.max(0, sq / n - mean * mean));
    if (txt / n > .25) continue;
    if (ink / n > .12 || (mean < p90 - 22 && sd > 6) || sd > 32) pic[by * gw + bx] = 1;
  }
  // fermeture (combler les trous d’une gravure claire), puis composantes connexes
  const dil = new Uint8Array(gw * gh), cl = new Uint8Array(gw * gh);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { let v = 0; for (let dy = -1; dy <= 1 && !v; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy, xx = x + dx; if (yy >= 0 && yy < gh && xx >= 0 && xx < gw && pic[yy * gw + xx]) { v = 1; break; } } dil[y * gw + x] = v; }
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { let v = 1; for (let dy = -1; dy <= 1 && v; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy, xx = x + dx; if (yy >= 0 && yy < gh && xx >= 0 && xx < gw && !dil[yy * gw + xx]) { v = 0; break; } } cl[y * gw + x] = v || pic[y * gw + x]; }
  const seen = new Uint8Array(gw * gh), comps = [];
  for (let i = 0; i < gw * gh; i++) {
    if (!cl[i] || seen[i]) continue;
    const st = [i]; seen[i] = 1; let c = 0, x0 = gw, y0 = gh, x1 = 0, y1 = 0;
    while (st.length) { const j = st.pop(), x = j % gw, y = (j / gw) | 0; c++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy, xx = x + dx; if (yy < 0 || yy >= gh || xx < 0 || xx >= gw) continue; const k = yy * gw + xx; if (cl[k] && !seen[k]) { seen[k] = 1; st.push(k); } } }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1, area = bw * bh;
    if (c < 12 || area < gw * gh * (opt.minArea ?? .04) || c / area < .35) continue;
    if ((bw / bh > 9 || bh / bw > 9)) continue;                          // ombre de reliure, filet
    if (bw >= gw - 1 && bh >= gh - 1 && c / area > .97) continue;         // page entièrement sombre : carton, feuille de garde
    comps.push({ x0, y0, x1, y1, c });
  }
  comps.sort((a, b) => b.c - a.c);
  return comps.slice(0, opt.max || 4).map(k => {
    const pad = B * .5, x = Math.max(0, (k.x0 * B - pad) / s), y = Math.max(0, (k.y0 * B - pad) / s);
    const x2 = Math.min(page.w || W / s, ((k.x1 + 1) * B + pad) / s), y2 = Math.min(page.h || H / s, ((k.y1 + 1) * B + pad) / s);
    const r = { x: Math.round(x), y: Math.round(y), w: Math.round(x2 - x), h: Math.round(y2 - y) };
    r.share = (r.w * r.h) / ((page.w || W / s) * (page.h || H / s));
    r.caption = captionOf(page, r);
    return r;
  });
}
/** lignes de texte juste sous la planche (ou juste au-dessus), qui la chevauchent horizontalement */
function captionOf(page, r) {
  const PH = page.h || 1, ov = l => Math.min(l.x1, r.x + r.w) - Math.max(l.x0, r.x) > Math.min(l.x1 - l.x0, r.w) * .3;
  const below = (page.lines || []).filter(l => l.y0 >= r.y + r.h - PH * .01 && l.y0 <= r.y + r.h + PH * .16 && ov(l)).sort((a, b) => a.y0 - b.y0);
  const above = (page.lines || []).filter(l => l.y1 <= r.y + PH * .01 && l.y1 >= r.y - PH * .1 && ov(l)).sort((a, b) => b.y1 - a.y1);
  const take = ls => { const out = []; let last = null; for (const l of ls) { if (last && Math.abs(l.y0 - last.y1) > (last.y1 - last.y0) * 2.2) break; out.push(l); last = l; if (out.length >= 3) break; } return out; };
  const b = take(below), a = take(above).reverse();
  const pick = b.length ? b : a;
  return pick.length ? pick.map(l => l.t).join(' ').replace(/\s+/g, ' ').trim() : null;
}

const PLATE = /^(?:(?:plate|pl\.|planche|fig(?:ure|\.)?|tafel|taf\.|tav(?:ola|\.)|lam(?:ina|\.)|abb(?:ildung|\.)|no\.?|n°|nr\.?|cat\.?)\s*[ivxlcdm\d]+[a-z]?\b\.?\s*[-—–:.]?\s*)+/i;
const STOPCAP = /\b(in the (?:collection|possession) of|collection of|from (?:a|the) (?:photograph|painting|drawing|engraving)|photograph(?:ed)? by|photo\.?|reproduced by|by permission|by courtesy|courtesy of|d'après (?:une|la) photographie|cliché|phot\.)\b.*$/i;
const isCaps = s => /[A-Z]/.test(s) && s === s.toUpperCase() && /^[A-ZÀ-ÖØ-Þ' .,\-]{3,70}$/.test(s);
/** légende → {texte, n° de planche, artiste, titre, année, lieu} ; ne devine pas : renvoie ce qui est lisible */
export function parseCaption(cap) {
  if (!cap) return null;
  let t = strip(String(cap).replace(/\s*[|¦]\s*/g, ' '), 400);
  const pl = (t.match(PLATE) || [''])[0].trim();
  t = t.replace(PLATE, '').trim();
  const where = (t.match(/\(([^()]*(?:museum|musée|museo|gallery|galerie|galleria|louvre|collection|coll\.|sammlung|pinakothek|prado|uffizi|offices|hermitage)[^()]*)\)/i) || [])[1] || null;
  t = t.replace(STOPCAP, '').replace(/\(([^()]*(?:museum|musée|museo|gallery|galerie|galleria|louvre|collection|coll\.|sammlung|pinakothek|prado|uffizi|offices|hermitage)[^()]*)\)/ig, '').trim();
  const year = (t.match(/\b(1[0-9]{3})\b/) || [])[1] || null;
  const C = [], name = x => !/^(the|a|an|la|le|les|l'|il|lo|der|die|das|el|un|une|portrait|view|vue|landscape|paysage|head|t[eê]te|study|[ée]tude|scene|sc[eè]ne|saint|st\.|madonna|virgin|vierge)\b/i.test(x.trim()) && /^\p{Lu}[\p{Ll}'’\-]+(?:\s+(?:(?:van|von|de|da|di|del|della|der|ter|le|la|du)\s+)?\p{Lu}[\p{Ll}'’\-]+){0,3}\.?$/u.test(x.trim());
  let m;
  if ((m = t.match(/^([^.:—–,]{3,70}?)\s*[.:—–,]\s*[—–-]?\s*(.+)$/)) && isCaps(m[1].trim())) {
    C.push({ artist: m[1], title: m[2] });
    if (name(m[2]) || isCaps(m[2].replace(/[.\s]+$/, ''))) C.push({ artist: m[2], title: m[1] });             // « PORTRAIT OF A LADY — Gilbert Stuart » : les deux lectures sont possibles
  }
  else if ((m = t.match(/^(.{3,160}?)[,.]?\s+(?:by|par|von|di|de la main de|painted by|from the painting by|after)\s+(\p{Lu}[^,.;()]{2,60})/u))) C.push({ title: m[1], artist: m[2] });
  else if ((m = t.match(/^(.{3,160}?)\s+[—–]\s+(\p{Lu}[^,.;()]{2,60})\.?$/u))) { C.push({ title: m[1], artist: m[2] }); if (name(m[1]) && !name(m[2])) C.push({ title: m[2], artist: m[1] }); }
  else if ((m = t.match(/^(\p{Lu}[\p{L}'’ .\-]{2,50}?)\s*:\s*(.{3,160})$/u))) C.push({ artist: m[1], title: m[2] });
  else C.push({ artist: null, title: t });
  const clean = x => x ? x.replace(/,?\s*\b1[0-9]{3}\b\.?\s*$/, '').replace(/^[\s"'“”«»—–\-.,:;]+|[\s"'“”«»—–\-.,:;]+$/g, '').replace(/\s+/g, ' ').trim() || null : null;
  const capz = a => a && isCaps(a) ? a.toLowerCase().replace(/(^|[\s'\-])(\p{Ll})/gu, (x, b, c) => b + c.toUpperCase()).replace(/\b(Van|Von|De|Da|Di|Del|Della|Le|La|Du|Der|Ter|Ten)\b/g, x => x.toLowerCase()) : a;
  const cands = C.map(c => ({ artist: capz(clean(c.artist)), title: clean(c.title) })).filter(c => c.title);
  const tc = s => s && isCaps(s) ? s.charAt(0) + s.slice(1).toLowerCase() : s;
  for (const c of cands) c.title = tc(c.title);
  const f = cands[0] || { artist: null, title: null };
  return { txt: t, plate: pl || null, artist: f.artist, title: f.title, cands, sure: cands.length === 1 && !!f.artist, year: year ? +year : null, where };
}
/** clés de rapprochement d’une légende avec les fiches du catalogue (même logique que keys().fzn) */
export function captionKeys(c, hash) {
  const out = [];
  for (const x of (c && c.cands) || []) {
    const ti = tokens(x.title).sort().join(' '); if (!ti) continue;
    for (const a of tokens(x.artist || '').filter(y => y.length >= 3)) out.push({ key: hash(`${a}|${ti}`, 16), cand: x });
  }
  return out;
}
