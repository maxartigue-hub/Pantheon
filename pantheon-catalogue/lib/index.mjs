// Index de navigation (facettes paginées), index de recherche par préfixe et tableau de suivi.
// Le jeu ne télécharge jamais le catalogue entier : il lit une page de facette (≤ 5 000 numéros) puis les seuls lots de résumés utiles.
import fs from 'node:fs';
import path from 'node:path';
import { CATS, centuryLabel, era, slug, tokens } from './util.mjs';
import { SRC, STATUS } from './schema.mjs';
import { NET } from './http.mjs';
import { readShard, shardNumbers } from './store.mjs';

const PAGE = 5000, CAP = 2500;
/** format des lots publiés (gz dès qu’un lot compressé existe ; le jeu lit les deux) */
const require_gz = dir => { try { return fs.readdirSync(path.join(dir, 's')).some(f => f.endsWith('.json.gz')); } catch { return false; } };
const ERA = ['Préhistoire', 'Antiquité', 'Moyen Âge', 'Époque moderne', 'XIXe – début XXe siècle', 'Époque contemporaine', 'inconnue'];
export function buildIndex(store) {
  const dir = store.dir, tmp = path.join(dir, '.idx-tmp');
  fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true });
  const F = { c: new Map(), p: new Map(), e: new Map(), v: new Map(), i: new Map(), a: new Map(), s: new Map(), im: new Map(), st: new Map() }, L = {};
  const Q = new Map(), all = [];
  const st = { total: 0, status: { i: 0, r: 0, t: 0 }, images: { visibles: 0, protegees: 0, sans: 0 }, bySource: {} };
  const push = (f, v, label, k, im) => { let e = F[f].get(v); if (!e) { e = { l: label, a: [], b: [] }; F[f].set(v, e); } (im === 1 ? e.a : e.b).push(k); };
  for (const n of shardNumbers(dir, 's')) {
    const arr = readShard(dir, 's', n); if (!arr) continue;
    for (const r of arr) {
      if (!r) continue;
      const [k, t, a, , c, p, v, inst, , im, stt, srcs, y, tf] = r;
      st.total++; st.status[stt] = (st.status[stt] || 0) + 1;
      st.images[im === 1 ? 'visibles' : im === 2 ? 'protegees' : 'sans']++;
      all.push([k, im]);
      push('c', c, CATS[c] || c, k, im);
      push('p', String(p || 0), centuryLabel(p), k, im);
      const er = era(y); push('e', slug(er), er, k, im);
      push('v', v ? slug(v) : 'inconnue', v || 'Civilisation non précisée', k, im);
      if (inst) push('i', slug(inst), inst, k, im);
      if (a) push('a', slug(a), a, k, im);
      for (const s of String(srcs || '').split(',').filter(Boolean)) { push('s', s, SRC[s] || s, k, im); const b = st.bySource[s] ||= { items: 0, images: 0 }; b.items++; if (im === 1) b.images++; }
      push('im', String(im || 0), im === 1 ? 'Avec image' : im === 2 ? 'Image protégée (lien vers la source)' : 'Sans image', k, im);
      push('st', stt, STATUS[stt] || stt, k, im);
      for (const w of tokens([t, tf, a, v, inst].filter(Boolean).join(' '))) { let e = Q.get(w); if (!e) { e = [[], []]; Q.set(w, e); } const l = e[im === 1 ? 0 : 1]; if (l.length < CAP) l.push(k); }
    }
  }
  const W = (f, v) => { const fp = path.join(tmp, f); fs.mkdirSync(path.dirname(fp), { recursive: true }); fs.writeFileSync(fp, JSON.stringify(v)); };
  const pages = (base, list) => { const n = Math.max(1, Math.ceil(list.length / PAGE)); for (let i = 0; i < n; i++) W(`${base}/${i}.json`, list.slice(i * PAGE, (i + 1) * PAGE)); return n; };
  // toutes les œuvres : celles qui ont une image d’abord
  const allL = [...all.filter(x => x[1] === 1).map(x => x[0]), ...all.filter(x => x[1] !== 1).map(x => x[0])];
  const facets = { all: { n: allL.length, pg: pages('x/all/all', allL) } };
  for (const [f, m] of Object.entries(F)) {
    const vals = [...m.entries()].map(([v, e]) => ({ v, l: e.l, n: e.a.length + e.b.length, img: e.a.length, list: [...e.a, ...e.b] }));
    vals.sort((x, y) => f === 'p' ? (+x.v || 9999) - (+y.v || 9999) : f === 'e' ? ERA.indexOf(x.l) - ERA.indexOf(y.l) : y.n - x.n);
    L[f] = vals.slice(0, f === 'a' ? 6000 : f === 'i' ? 800 : 400).map(x => ({ v: x.v, l: x.l, n: x.n, img: x.img, pg: pages(`x/${f}/${x.v}`, x.list) }));
  }
  const { a: AL, ...rest } = L;
  W('x/facets.json', { ...facets, ...rest, a: (AL || []).slice(0, 300) });
  W('x/a.json', AL || []);                                     // répertoire complet des artistes (chargé seulement à la demande)
  // recherche : un fichier par préfixe de deux lettres, redécoupé en trois lettres s’il devient trop lourd
  const byP = new Map();
  for (const [w, [a, b]] of Q) { const p = w.slice(0, 2); let o = byP.get(p); if (!o) { o = {}; byP.set(p, o); } o[w] = [...a, ...b].slice(0, CAP); }
  const pref = {};
  for (const [p, o] of byP) {
    const js = JSON.stringify(o);
    if (js.length < 1.5e6) { W(`q/${p}.json`, o); pref[p] = 2; continue; }
    const sub = new Map(); for (const [w, l] of Object.entries(o)) { const k = w.length < 3 ? '_' : w.slice(0, 3); let x = sub.get(k); if (!x) { x = {}; sub.set(k, x); } x[w] = l; }
    for (const [k, x] of sub) W(`q/${p}/${k}.json`, x); pref[p] = 3;
  }
  W('q/_prefixes.json', pref);
  // remplacement des anciens index
  for (const d of ['x', 'q']) { fs.rmSync(path.join(dir, d), { recursive: true, force: true }); fs.renameSync(path.join(tmp, d), path.join(dir, d)); }
  fs.rmSync(tmp, { recursive: true, force: true });
  return stats(store, st, L, F.a.size);
}
/** état d’une source sans ses files d’attente (le tableau de suivi reste léger) */
const scal = o => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v == null || typeof v !== 'object'));
function stats(store, st, L, nA) {
  const S = store.state, src = {};
  // les jeux de données complets écrivent sous le nom du musée (aicd → aic, metd → met) : leurs fiches sont comptées sous ce nom
  const ALIAS = { aicd: 'aic', metd: 'met' }, counted = new Set();
  for (const [k, v] of Object.entries(S.sources)) { const b = st.bySource[ALIAS[k] || k]; counted.add(ALIAS[k] || k); src[k] = { nom: SRC[k] || k, ...scal(v), ...(b || { items: 0, images: 0 }), ...(ALIAS[k] && S.sources[ALIAS[k]] ? { partage: ALIAS[k] } : {}), reseau: NET.bySource[k] || null }; }
  for (const [k, b] of Object.entries(st.bySource)) if (!counted.has(k) && !S.sources[k]) src[k] = { nom: SRC[k] || k, ...b };
  const out = {
    genere: new Date().toISOString(), format: require_gz(store.dir) ? 'gz' : 'json',
    total: st.total, statuts: { importes: st.status.i || 0, identifies: st.status.r || 0, a_traiter_dans_le_catalogue: st.status.t || 0 },
    references_reperees_restant_a_traiter: Object.values(S.sources).reduce((n, s) => n + (s.total != null ? Math.max(0, s.total - (s.seen || 0)) : 0), 0),
    images: st.images,
    sources: src,
    internet_archive: S.sources.ia || S.sources.iab ? {
      ...scal(S.sources.ia || {}), items: (st.bySource.ia || {}).items || 0, images: (st.bySource.ia || {}).images || 0,
      collections: S.sources.ia ? { reperees: (S.sources.ia.cols || []).length, terminees: (S.sources.ia.cols || []).filter(c => c.done).length, total_connu: S.sources.ia.colsTotal ?? null } : null,
      ouvrages: S.sources.iab ? (b => ({
        reperes: (b.books || []).length, total_connu: b.booksTotal ?? null, depouilles: (b.books || []).filter(x => x.done === true).length,
        ecartes: (b.books || []).filter(x => x.done && x.done !== true).reduce((o, x) => (o[x.done] = (o[x.done] || 0) + 1, o), {}),
        pages_analysees: b.pages || 0, illustrations: b.plates || 0, associees: b.matched || 0, nouvelles_fiches: b.created || 0, sans_legende_exploitable: b.nocap || 0,
        fiches_avec_illustration: (st.bySource.iab || {}).items || 0
      }))(S.sources.iab) : null
    } : null,
    categories: (L.c || []).map(x => ({ l: x.l, n: x.n, img: x.img })),
    periodes: (L.e || []).map(x => ({ l: x.l, n: x.n, img: x.img })),
    siecles: (L.p || []).map(x => ({ l: x.l, n: x.n })),
    civilisations: (L.v || []).slice(0, 40).map(x => ({ l: x.l, n: x.n })),
    institutions: (L.i || []).length, artistes: nA,
    ouvrages_reperes_ia: S.sources.ia ? { reperes: S.sources.ia.docs || 0, total_connu: S.sources.ia.docsTotal || null, depouilles: 0 } : null,
    doublons: { fusionnes: S.dups.merged, signales: S.dups.possible },
    erreurs: { total: Object.values(S.sources).reduce((n, s) => n + (s.errors || 0), 0), dernieres: (S.lastErrors || []).slice(-25) },
    executions: (S.runs || []).slice(-30)
  };
  store.writeJSON('meta/stats.json', out, true);
  return out;
}
