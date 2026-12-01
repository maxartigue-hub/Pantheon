// Lecture en flux de gros fichiers CSV (guillemets, retours à la ligne dans les champs, BOM) et NDJSON,
// sans dépendance et sans charger le fichier entier en mémoire.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';

function open(file) {
  const s = fs.createReadStream(file);
  return /\.gz$/.test(file) ? s.pipe(zlib.createGunzip()) : s;
}

/** lignes d’un CSV sous forme de tableaux ; la première ligne (en-têtes) incluse */
export async function* csvRows(file, sep = ',') {
  let row = [], field = '', q = false, pendQ = false, first = true;
  for await (const chunk of open(file)) {
    let s = chunk.toString('utf8');
    if (first) { s = s.replace(/^﻿/, ''); first = false; }
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (q) {
        if (pendQ) { pendQ = false; if (c === '"') { field += '"'; i++; continue; } q = false; continue; }
        if (c === '"') { pendQ = true; i++; continue; }
        const j = s.indexOf('"', i); if (j < 0) { field += s.slice(i); i = s.length; continue; }
        field += s.slice(i, j); i = j; continue;
      }
      if (c === '"' && field === '') { q = true; i++; continue; }
      if (c === sep) { row.push(field); field = ''; i++; continue; }
      if (c === '\n' || c === '\r') {
        if (c === '\r' && s[i + 1] === '\n') i++;
        row.push(field); field = ''; i++;
        if (!(row.length === 1 && row[0] === '')) yield row;
        row = []; continue;
      }
      field += c; i++;
    }
  }
  if (pendQ) q = false;
  if (field !== '' || row.length) { row.push(field); yield row; }
}

/** objets {en-tête: valeur} ; les valeurs vides deviennent null */
export async function* csvObjects(file, sep = ',') {
  let H = null;
  for await (const r of csvRows(file, sep)) {
    if (!H) { H = r.map(h => h.trim()); continue; }
    const o = {}; for (let i = 0; i < H.length; i++) { const v = r[i]; o[H[i]] = v == null || v === '' ? null : v; }
    yield o;
  }
}

/** une ligne JSON par objet */
export async function* ndjson(file) {
  let buf = '';
  for await (const chunk of open(file)) {
    buf += chunk.toString('utf8');
    let j; while ((j = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, j).trim(); buf = buf.slice(j + 1); if (line) { try { yield JSON.parse(line); } catch { yield { __bad: line.slice(0, 200) }; } } }
  }
  if (buf.trim()) { try { yield JSON.parse(buf); } catch { yield { __bad: buf.slice(0, 200) }; } }
}

/** signature d’un fichier (taille + empreinte du début et de la fin) : une nouvelle version du jeu de données relance l’import en mode mise à jour */
export function sig(...files) {
  return files.map(f => {
    try {
      const st = fs.statSync(f), fd = fs.openSync(f, 'r'), n = Math.min(st.size, 1 << 20), a = Buffer.alloc(n), b = Buffer.alloc(n);
      fs.readSync(fd, a, 0, n, 0); fs.readSync(fd, b, 0, n, Math.max(0, st.size - n)); fs.closeSync(fd);
      return st.size + ':' + createHash('sha1').update(a).update(b).digest('hex').slice(0, 12);
    } catch { return '0'; }
  }).join('|');
}
