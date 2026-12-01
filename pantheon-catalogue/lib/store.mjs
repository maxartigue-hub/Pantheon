// Stockage par lots : fiches complètes (f/N.json) et résumés (s/N.json) de 500 objets, clés de reconnaissance,
// état de reprise. Toute écriture passe par un fichier temporaire puis un renommage (pas de fichier à moitié écrit).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { keys, merge, summary } from './schema.mjs';

export const SZ = 500;
const REPRO = new Set(['estampe', 'photographie', 'livre', 'affiche', 'carte']);
/** une référence (carte du jeu) et une fiche de musée désignent-elles la même œuvre ? */
export function refCompatible(ref, rec) {
  if (ref.y0 != null && rec.y0 != null && Math.abs(ref.y0 - rec.y0) > 2 && !(rec.y1 != null && ref.y0 >= rec.y0 - 2 && ref.y0 <= rec.y1 + 2)) return false;
  if (REPRO.has(rec.c) && !REPRO.has(ref.c)) return false;
  return true;
}
/** lots f/ et s/ compressés (gzip) : quatre à cinq fois moins de place ; l’ancien format .json reste lisible */
export function readShard(dir, kind, n) {
  try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, kind, n + '.json.gz'))).toString('utf8')); } catch { }
  try { return JSON.parse(fs.readFileSync(path.join(dir, kind, n + '.json'), 'utf8')); } catch { return null; }
}
export function shardNumbers(dir, kind) {
  let l = []; try { l = fs.readdirSync(path.join(dir, kind)); } catch { }
  return [...new Set(l.map(f => (f.match(/^(\d+)\.json(?:\.gz)?$/) || [])[1]).filter(Boolean).map(Number))].sort((a, b) => a - b);
}
export class Store {
  constructor(dir) {
    this.dir = dir; this.shards = new Map(); this.dirty = new Set();
    for (const d of ['f', 's', 'meta']) fs.mkdirSync(path.join(dir, d), { recursive: true });
    this.state = this.readJSON('meta/state.json') || { version: 1, created: new Date().toISOString(), total: 0, sources: {}, runs: [], dups: { merged: 0, possible: 0 } };
    this.state.dups ||= { merged: 0, possible: 0 };
    this.K = { src: this.loadMap('src'), ext: this.loadMap('ext'), img: this.loadMap('img'), fz: this.loadMap('fz'), ref: this.loadMap('ref') };
    this.added = 0; this.mergedNow = 0;
  }
  p(f) { return path.join(this.dir, f); }
  readJSON(f) { try { return JSON.parse(fs.readFileSync(this.p(f), 'utf8')); } catch { return null; } }
  writeJSON(f, v, pretty) {
    const fp = this.p(f); fs.mkdirSync(path.dirname(fp), { recursive: true });
    const tmp = fp + '.tmp', txt = pretty ? JSON.stringify(v, null, 1) : JSON.stringify(v);
    fs.writeFileSync(tmp, /\.gz$/.test(fp) ? zlib.gzipSync(txt, { level: 7 }) : txt); fs.renameSync(tmp, fp);
  }
  loadMap(kind) {
    const m = new Map();
    let txt = null;
    try { txt = zlib.gunzipSync(fs.readFileSync(this.p(`meta/keys-${kind}.tsv.gz`))).toString('utf8'); } catch { try { txt = fs.readFileSync(this.p(`meta/keys-${kind}.tsv`), 'utf8'); } catch { } }
    if (txt) for (const line of txt.split('\n')) { if (!line) continue; const i = line.lastIndexOf('\t'); m.set(line.slice(0, i), +line.slice(i + 1)); }
    return m;
  }
  async saveMaps() {
    for (const [kind, m] of Object.entries(this.K)) {
      const fp = this.p(`meta/keys-${kind}.tsv.gz`), tmp = fp + '.tmp', gz = zlib.createGzip({ level: 4 }), out = fs.createWriteStream(tmp);
      const done = new Promise((res, rej) => { out.on('finish', res); out.on('error', rej); }); gz.pipe(out);
      let buf = ''; for (const [k, v] of m) { buf += k.replace(/[\t\n]/g, ' ') + '\t' + v + '\n'; if (buf.length > 1 << 20) { if (!gz.write(buf)) await new Promise(r => gz.once('drain', r)); buf = ''; } }
      gz.end(buf); await done; fs.renameSync(tmp, fp); try { fs.unlinkSync(this.p(`meta/keys-${kind}.tsv`)); } catch { }
    }
  }
  shard(n) {
    if (!this.shards.has(n)) this.shards.set(n, readShard(this.dir, 'f', n) || []);
    return this.shards.get(n);
  }
  get(k) { return this.shard(Math.floor(k / SZ))[k % SZ]; }
  /** ajoute ou fusionne ; renvoie {k, op:'add'|'merge'|'skip'} */
  put(rec, { refresh = false } = {}) {
    const K = keys(rec);
    // même fiche de la même source (nouvelle passe, autre jeu de données du même musée) : on complète ce qui manquait, sans compter de doublon
    for (const s of K.src) if (this.K.src.has(s)) { const k = this.K.src.get(s); return this.update(k, rec, K); }
    // identifiants institutionnels (Wikidata, numéro d’objet d’un musée, institution + numéro d’inventaire) : même objet → fusion
    let twin = null;
    for (const e of K.ext) {
      const k = this.K.ext.get(e); if (k == null) continue;
      const b = this.get(k), mine = new Set(rec.src.map(s => s.s));
      // déjà une autre fiche de la même source sous ce même identifiant (panneaux d’un retable, épreuves d’une même estampe…) : objets distincts
      if (b && (b.src || []).some(s => mine.has(s.s) && s.s !== 'pantheon')) { twin = k; continue; }
      return this.mergeInto(k, rec, K);
    }
    // une simple référence (carte du jeu, sans fiche de musée) est complétée par la première vraie fiche correspondante
    // … à condition que ce soit bien la même œuvre : date compatible, et pas une estampe ou une photographie « d’après » un tableau
    if (rec.st !== 'r') for (const f of K.fzn) if (this.K.ref.has(f)) {
      const k = this.K.ref.get(f), b = this.get(k);
      if (b && !refCompatible(b, rec)) continue;
      for (const [x, y] of this.K.ref) if (y === k) this.K.ref.delete(x); return this.mergeInto(k, rec, K);
    }
    const k = this.state.total++;
    // même titre, même artiste, même année — ou même photographie : signalé, jamais fusionné (copie, réplique, variante, ou photo montrant plusieurs objets)
    // signalé seulement entre institutions différentes : dans une même source, deux numéros distincts sont deux objets (épreuves, pendants, répliques connues du musée)
    let sim = K.fz && this.K.fz.has(K.fz) ? this.K.fz.get(K.fz) : K.img.map(i => this.K.img.get(i)).find(x => x != null);
    if (sim != null) { const b = this.get(sim), mine = new Set(rec.src.map(s => s.s)); if (!b || (b.src || []).some(s => mine.has(s.s))) sim = null; }
    if (sim != null) { rec.pdup = sim; this.state.dups.possible++; }
    const n = Math.floor(k / SZ), sh = this.shard(n); sh[k % SZ] = rec; this.dirty.add(n);
    this.index(k, K); this.added++;
    return { k, op: 'add' };
  }
  update(k, rec, K) {
    const base = this.get(k); if (!base) return { k, op: 'skip' };
    const before = JSON.stringify(base); merge(base, rec);
    if (JSON.stringify(base) === before) return { k, op: 'skip' };
    this.dirty.add(Math.floor(k / SZ)); this.index(k, K);
    return { k, op: 'update' };
  }
  mergeInto(k, rec, K) {
    const base = this.get(k); if (!base) return { k, op: 'skip' };
    if (base.st === 'r' && rec.st !== 'r') {          // la fiche de source remplace la simple référence, qui garde son titre français
      const old = { ...base }; for (const x of Object.keys(base)) delete base[x]; Object.assign(base, rec);
      if (!base.tf && old.t && old.t !== base.t) base.tf = old.t;
      merge(base, { src: old.src, a: old.a, d: old.d, y0: old.y0, y1: old.y1, p: old.p });
    } else merge(base, rec); this.dirty.add(Math.floor(k / SZ)); this.index(k, K);
    this.state.dups.merged++; this.mergedNow++;
    return { k, op: 'merge' };
  }
  index(k, K) {
    for (const s of K.src) this.K.src.set(s, k);
    for (const e of K.ext) if (!this.K.ext.has(e)) this.K.ext.set(e, k);
    for (const i of K.img) if (!this.K.img.has(i)) this.K.img.set(i, k);
    if (K.fz && !this.K.fz.has(K.fz)) this.K.fz.set(K.fz, k);
    const r = this.get(k); if (r && r.st === 'r') for (const f of K.fzn) if (!this.K.ref.has(f)) this.K.ref.set(f, k);
  }
  async flush() {
    for (const n of this.dirty) {
      const sh = this.shard(n); this.writeJSON(`f/${n}.json.gz`, sh);
      this.writeJSON(`s/${n}.json.gz`, sh.map((r, i) => r ? summary(n * SZ + i, r) : null));
      for (const x of ['f', 's']) try { fs.unlinkSync(this.p(`${x}/${n}.json`)); } catch { }
    }
    this.dirty.clear();
    if (this.shards.size > 200) this.shards.clear();      // mémoire bornée sur de très longues collectes
    await this.saveMaps();
    this.writeJSON('meta/state.json', this.state, true);
  }
  src(name) { return this.state.sources[name] ||= { cursor: null, done: false, imported: 0, merged: 0, seen: 0, images: 0, total: null, errors: 0, runs: 0, last: null, note: null }; }
}
