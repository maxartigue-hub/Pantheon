#!/usr/bin/env node
// PANTHÉON — collecte du catalogue universel.
// Usage : node collect.mjs [--out ../catalog] [--minutes 45] [--sources ia,wikidata,met] [--seed cartes.json] [--index-only] [--reset ia]
// Chaque exécution reprend là où la précédente s’est arrêtée (état dans catalog/meta/state.json).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store, SZ } from './lib/store.mjs';
import { buildIndex } from './lib/index.mjs';
import { NET } from './lib/http.mjs';
import { sleep } from './lib/util.mjs';
import ia from './sources/ia.mjs';
import iab from './sources/iabooks.mjs';
import { imgfind, imgcheck } from './sources/images.mjs';
import wikidata, { commons } from './sources/wikidata.mjs';
import { met, aic, cma, europeana, si, loc } from './sources/museums.mjs';
import pantheon from './sources/pantheon.mjs';
import { nga, metDump, moma, aicDump, walters, tate, nypl, joconde } from './sources/dumps.mjs';
import { rijks, vam, smk } from './sources/more.mjs';
import parismusees from './sources/parismusees.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DUMPSRC = new Set(['nga', 'metd', 'moma', 'aicd', 'walters', 'tate', 'nypl', 'joconde']);
const SOURCES = { pantheon, ia, iab, imgfind, imgcheck, wikidata, commons, met, aic, cma, europeana, si, loc, nga, metd: metDump, moma, aicd: aicDump, walters, tate, nypl, joconde, rijks, vam, smk, parismusees };

export async function run(argv = process.argv.slice(2), opts = {}) {
  const A = {}; for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) { const k = argv[i].slice(2); A[k] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; }
  const cfg = { ...JSON.parse(fs.readFileSync(path.join(HERE, 'config.json'), 'utf8')), ...(opts.cfg || {}) };
  if (A.seed) cfg.seed = A.seed;
  cfg.dumps = path.resolve(A.dumps || cfg.dumps || path.join(HERE, '..', 'dumps'));
  const out = path.resolve(A.out || path.join(HERE, '..', 'catalog'));
  const minutes = +(A.minutes || cfg.minutesParDefaut || 45);
  const log = opts.log || (m => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`));
  fs.mkdirSync(path.join(out, 'meta'), { recursive: true });
  const lock = path.join(out, 'meta', '.lock');
  try { const l = JSON.parse(fs.readFileSync(lock, 'utf8')); if (Date.now() - l.t < 2 * 3600e3 && !A.force) { log('Une autre collecte est en cours (verrou récent) : arrêt.'); return null; } } catch { }
  fs.writeFileSync(lock, JSON.stringify({ t: Date.now(), pid: process.pid }));
  const store = new Store(out), t0 = Date.now();
  try {
    if (A.reset) for (const s of String(A.reset).split(',')) { delete store.state.sources[s]; log(`Source réinitialisée : ${s}`); }
    if (!A['index-only']) {
      const reserve = Math.min(5 * 60e3, minutes * 60e3 * .15), until = t0 + minutes * 60e3 - reserve;
      let last = Date.now();
      const order = (A.sources ? String(A.sources).split(',') : cfg.ordre).filter(s => SOURCES[s]);
      if (cfg.seed && !order.includes('pantheon')) order.unshift('pantheon');
      const ctxOf = (name, lim = until) => ({
        store, cfg, until: lim, log, S: store.src(name),
        put: (r, o) => store.put(r, o), get: k => store.get(k), touch: k => store.dirty.add(Math.floor(k / SZ)),
        checkpoint: async () => { if (Date.now() - last > (cfg.flushMs || 60e3)) { last = Date.now(); await store.flush(); } },
        doc: items => { const S = store.src('ia'); S.docShard ||= 0; const f = `meta/ia-docs/${S.docShard}.json`; const cur = store.readJSON(f) || []; cur.push(...items); store.writeJSON(f, cur.slice(0, 1000)); if (cur.length >= 1000) { S.docShard++; if (cur.length > 1000) store.writeJSON(`meta/ia-docs/${S.docShard}.json`, cur.slice(1000)); } }
      });
      log(`Collecte : ${order.join(', ')} — ${minutes} min, sortie ${out}`);
      if (order[0] === 'pantheon') { const c = ctxOf('pantheon'); await SOURCES.pantheon(c); c.S.runs++; c.S.last = new Date().toISOString(); order.shift(); }
      const runOne = async (name, lim) => {
        const ctx = ctxOf(name, lim), S = ctx.S, t = Date.now(), e0 = (NET.bySource[name] || {}).errors || 0;
        try {
          if (name === 'commons') { while (Date.now() < ctx.until) { const q = (store.src('wikidata').commonsQ || []).length; if (q) await commons(ctx); else { if (store.src('wikidata').done || !order.includes('wikidata')) break; await sleep(4000); } } }
          else await SOURCES[name](ctx);
        } catch (e) { S.errors++; (store.state.lastErrors ||= []).push({ t: new Date().toISOString(), src: name, msg: 'arrêt inattendu : ' + e.message }); log(`${name} : erreur ${e.stack || e.message}`); }
        S.runs++; S.last = new Date().toISOString(); S.errors += ((NET.bySource[name] || {}).errors || 0) - e0; S.lastSeconds = Math.round((Date.now() - t) / 1000);
        log(`${name} : ${S.imported} importés au total, ${S.merged} fusions, ${S.errors} erreurs${S.note ? ' — ' + S.note : ''}`);
      };
      // les jeux de données complets (lecture de fichiers, gourmande en mémoire) passent l’un après l’autre ; les API tournent en parallèle
      // 1er temps : jeux de données complets (l’un après l’autre) et collectes par API ; 2e temps (dernier tiers) : travaux sur le catalogue
      // lui-même — illustrations d’ouvrages, recherche et vérification d’images — qui profitent ainsi des fiches qui viennent d’arriver
      const POST = new Set(['iab', 'imgfind', 'imgcheck']);
      const lane = order.filter(n => DUMPSRC.has(n)), net = order.filter(n => !DUMPSRC.has(n) && !POST.has(n)), post = order.filter(n => POST.has(n));
      const until1 = post.length ? t0 + (until - t0) * (cfg.partPrincipale ?? .62) : until;
      await Promise.all([(async () => { for (const n of lane) { if (Date.now() > until1) break; await runOne(n, until1); } })(), ...net.map(n => runOne(n, until1))]);
      await store.flush();
      await Promise.all(post.map(n => runOne(n, until)));
    }
    store.state.lastErrors = [...(store.state.lastErrors || []), ...NET.log].slice(-100);
    const run = { date: new Date().toISOString(), secondes: Math.round((Date.now() - t0) / 1000), ajoutes: store.added, fusionnes: store.mergedNow, requetes: NET.requests, erreurs: NET.errors };
    store.state.runs = [...(store.state.runs || []), run].slice(-200);
    await store.flush();
    const st = buildIndex(store);
    log(`Index : ${st.total} objets (${st.statuts.importes} importés, ${st.statuts.identifies} identifiés), ${st.images.visibles} images affichables, ${st.doublons.fusionnes} doublons fusionnés, ${st.doublons.signales} signalés`);
    return st;
  } finally { try { fs.unlinkSync(lock); } catch { } }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run().then(st => process.exit(st ? 0 : 0)).catch(e => { console.error(e); process.exit(1); });
