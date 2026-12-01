#!/usr/bin/env node
// PANTHÉON — cartes du jeu construites à partir des sources ouvertes (s’exécute sur GitHub, qui a accès au réseau).
//  1. Images des 1 316 cartes d’origine : article Wikipédia vérifié (requêtes groupées par 50), image Wikidata (P18),
//     puis recherche parmi les œuvres du peintre sur Wikidata. Seules les images libres de Wikimedia Commons sont gardées.
//  2. Célébrité de chaque œuvre et de chaque peintre : nombre de Wikipédias qui lui consacrent un article (Wikidata).
//  3. Toutes les peintures du musée universel deviennent des cartes, à la suite des cartes existantes, dans un ordre
//     qui ne change jamais (les collections des joueurs restent valables) ; les peintres qui manquent sont créés.
//  4. Raretés réévaluées d’après la célébrité, pour un nombre de Légendaires et d’Ultra Légendaires choisi.
// Sorties : cartes/cartes.json (cartes ajoutées, raretés, ordre des peintres), img/cartes.json (images des cartes d’origine), cartes/rapport.json
// Usage : node cartes-build.mjs --root . --catalog catalog [--minutes 50]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readShard, shardNumbers } from './lib/store.mjs';

const A0 = {}; const av = process.argv.slice(2); for (let i = 0; i < av.length; i++) if (av[i].startsWith('--')) A0[av[i].slice(2)] = av[i + 1] && !av[i + 1].startsWith('--') ? av[++i] : true;
const HERE = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(A0.root || '.'), cat = path.resolve(A0.catalog || path.join(root, 'catalog'));
const OUTC = path.join(root, 'cartes'), OUTI = path.join(root, 'img'); fs.mkdirSync(OUTC, { recursive: true }); fs.mkdirSync(OUTI, { recursive: true });
const t0 = Date.now(), log = m => console.log(`[${Math.round((Date.now() - t0) / 1000)} s] ${m}`);
const UA = 'PantheonCartes/1.0 (https://pantheonpack.com; construction hebdomadaire des cartes) ' + (process.env.CONTACT || '');
const CORE = JSON.parse(fs.readFileSync(path.join(HERE, 'amorce-cartes.json'), 'utf8'));
const { WKT, W3AL } = JSON.parse(fs.readFileSync(path.join(HERE, 'cartes-jeu.json'), 'utf8'));
// raretés : quelques Légendaires et Ultra Légendaires de plus à mesure que le jeu grandit (≈ 0,37 % des œuvres)
// nouvelles cartes : seulement des œuvres dont l’image s’affiche (ou très célèbres), au plus « maxNew » par construction et
// « plafond » au total, pour que le jeu reste fluide sur téléphone ; les autres restent consultables dans le Musée universel
const CFG = { worksUL: 32, worksL: 320, worksE: 1600, worksR: 4300, paintUL: 10, paintL: 85, paintE: 320, paintR: 1050,
  maxNew: +(A0.max || 20000), plafond: +(A0.plafond || 160000), celebre: 4 };

// ---------------------------------------------------------------- réseau poli
const gap = { 'fr.wikipedia.org': 150, 'en.wikipedia.org': 150, 'commons.wikimedia.org': 150, 'www.wikidata.org': 150, 'query.wikidata.org': 1100 }, next = {};
const stats = {};
async function get(url, opt = {}) {
  if (process.env.HORS_LIGNE) return null;              // essai local sans réseau
  const h = new URL(url).host;
  for (let k = 0; k < 6; k++) {
    const w = Math.max(0, (next[h] || 0) - Date.now()); next[h] = Math.max(Date.now(), next[h] || 0) + (gap[h] ?? 300); if (w) await new Promise(r => setTimeout(r, w));
    try {
      const r = await fetch(url, { method: opt.body ? 'POST' : 'GET', body: opt.body, headers: { 'User-Agent': UA, 'Api-User-Agent': UA, Accept: 'application/json, application/sparql-results+json', ...(opt.body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) } });
      const sk = h + ' ' + r.status; stats[sk] = (stats[sk] || 0) + 1;
      if (r.status === 429 || r.status >= 500) { const ra = +(r.headers.get('retry-after') || 0); await new Promise(z => setTimeout(z, ra ? ra * 1000 : 2000 * 2 ** k)); continue; }
      if (!r.ok) return null;
      return await r.json();
    } catch (e) { stats[h + ' réseau'] = (stats[h + ' réseau'] || 0) + 1; await new Promise(z => setTimeout(z, 1500 * 2 ** k)); }
  }
  return null;
}
const sparql = q => get('https://query.wikidata.org/sparql', { body: 'format=json&query=' + encodeURIComponent(q) });

// ---------------------------------------------------------------- textes
const N = s => String(s ?? '').toLowerCase().replace(/[’`]/g, "'").normalize('NFD').replace(/[̀-ͯ]/g, '');
const STOP = new Set(['les', 'des', 'une', 'dans', 'avec', 'sur', 'aux', 'par', 'pour', 'the', 'and', 'von', 'van', 'der', 'den', 'del', 'della', 'peintre', 'tableau', 'with', 'from']);
const tok = s => N(s).replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').split(' ').filter(w => w.length > 2 && !STOP.has(w));
const jac = (a, b) => { const A = new Set(a), B = new Set(b); if (!A.size || !B.size) return 0; let i = 0; for (const x of A) if (B.has(x)) i++; return i / (A.size + B.size - i); };
const slug = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const PAINTER = /peintre|painter|artiste|artist|graveur|engraver|dessinat|illustrat|aquarell|sculpt|photograph|lithograph|enlumineur|miniaturist|calligraph|muraliste|pastelliste|portraitiste|plasticien|graffeur|mangaka|maler|pittore|pintor/;
const WORKD = /tableau|peinture|painting|fresque|fresco|oeuvre|retable|altarpiece|triptyque|triptych|polyptyque|toile|panneau|huile|portrait|vitrail|mosaique|tapisserie|gravure|estampe|dessin|print|drawing|icone|miniature|ukiyo|estampe|serie de|cycle/;
const BAD = /\b(film|album|chanson|song|roman|novel|commune|ville|city|serie televisee|tv series|personnage|character|navire|ship|jeu video|video game|groupe de musique|band|famille|family name|patronyme|prenom|given name|asteroide|asteroid|genre|espece|species)\b/;
const names = a => { const p = a.k === 'w' ? CORE[a.a] : a; if (!p) return []; const l = (W3AL[p.n] || []).slice(); const t = tok(p.n); if (t.length) l.push(t[t.length - 1]); return [...new Set(l.map(N))].filter(x => x.length > 2); };
const fileOf = u => { const m = String(u || '').match(/\/wikipedia\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/]+)/); return m ? decodeURIComponent(m[1]).replace(/_/g, ' ') : null; };
const fileOfP18 = u => { const m = String(u || '').match(/Special:FilePath\/(.+)$/); return m ? decodeURIComponent(m[1]).replace(/_/g, ' ') : null; };

// ---------------------------------------------------------------- 1. cartes d’origine → articles Wikipédia (par 50)
async function wikiBatch(lang, titles) {
  const out = new Map();
  for (let i = 0; i < titles.length; i += 50) {
    const part = titles.slice(i, i + 50);
    const j = await get(`https://${lang}.wikipedia.org/w/api.php`, { body: `action=query&format=json&formatversion=2&redirects=1&prop=pageprops%7Cpageimages%7Cdescription&ppprop=wikibase_item%7Cdisambiguation&piprop=thumbnail%7Cname&pithumbsize=500&pilicense=free&titles=${encodeURIComponent(part.join('|'))}` });
    if (!j || !j.query) continue;
    const map = {}; for (const x of j.query.normalized || []) map[x.from] = x.to; for (const x of j.query.redirects || []) map[x.from] = x.to;
    const P = {}; for (const p of j.query.pages || []) P[p.title] = p;
    for (const t of part) { let f = t, g = 0; while (map[f] && g++ < 4) f = map[f]; const p = P[f]; if (p && !p.missing && !(p.pageprops && 'disambiguation' in p.pageprops)) out.set(t, p); }
  }
  return out;
}
const R = {};            // index de carte → {q, file, via, sl}
async function core() {
  const cand = new Map();
  for (const a of CORE) {
    const t = WKT[a.n] || a.n, base = t.replace(/ \([^)]*\)$/, ''), l = [t];
    if (a.k === 'w') { const p = CORE[a.a]; if (p) l.push(`${base} (${p.n})`, `${base} (tableau)`, `${base} (${(WKT[p.n] || p.n).replace(/ \([^)]*\)$/, '')})`); } else l.push(`${base} (peintre)`);
    cand.set(a.i, [...new Set(l)]);
  }
  const all = [...new Set([...cand.values()].flat())];
  log(`cartes d’origine : ${CORE.length}, ${all.length} titres à vérifier sur Wikipédia`);
  const FR = await wikiBatch('fr', all);
  for (const a of CORE) {
    for (const t of cand.get(a.i)) {
      const p = FR.get(t); if (!p) continue;
      const d = N(p.description || ''), ttl = N(p.title);
      if (BAD.test(d)) continue;
      const ok = a.k === 'a' ? PAINTER.test(d) : (names(a).some(n => (d + ' ' + ttl).includes(n)) || WORKD.test(d));
      if (!ok) continue;
      R[a.i] = { q: p.pageprops?.wikibase_item || null, file: fileOf(p.thumbnail?.source), via: 'wikipedia', page: p.title };
      break;
    }
  }
  log(`articles Wikipédia vérifiés : ${Object.keys(R).length} / ${CORE.length}`);
  // 2. image Wikidata (P18) et célébrité de tous les éléments trouvés
  const qs = [...new Set(Object.values(R).map(x => x.q).filter(Boolean))];
  const Q = await qInfo(qs);
  for (const [i, x] of Object.entries(R)) { const q = Q.get(x.q); if (!q) continue; x.sl = q.sl; if (q.file) { x.file = q.file; x.via = 'wikidata'; } }
  // 3. œuvres encore sans image : parmi les œuvres du peintre sur Wikidata (titre français ou anglais)
  const miss = CORE.filter(a => a.k === 'w' && !(R[a.i] && R[a.i].file));
  const byP = new Map(); for (const a of miss) { const pq = R[a.a]?.q; if (pq) (byP.get(pq) || byP.set(pq, []).get(pq)).push(a); }
  log(`œuvres sans image après Wikipédia : ${miss.length} ; recherche parmi les œuvres de ${byP.size} peintres sur Wikidata`);
  for (const [pq, list] of byP) {
    const j = await sparql(`SELECT ?w ?l ?img ?sl WHERE { ?w wdt:P170 wd:${pq} . ?w rdfs:label ?l . FILTER(LANG(?l) IN ("fr","en","de","it","es","nl")) OPTIONAL { ?w wdt:P18 ?img } ?w wikibase:sitelinks ?sl }`);
    const rows = (j?.results?.bindings || []).map(b => ({ q: b.w.value.split('/').pop(), l: b.l.value, file: b.img ? fileOfP18(b.img.value) : null, sl: +b.sl.value }));
    for (const a of list) {
      const want = [tok(a.n), a.q ? tok(a.q) : null].filter(Boolean);
      let best = null;
      for (const r of rows) { const s = Math.max(...want.map(w => jac(w, tok(r.l)))); if (s >= .75 && (!best || s > best.s || (s === best.s && r.sl > best.sl))) best = { ...r, s }; }
      if (best) { R[a.i] = { ...(R[a.i] || {}), q: best.q, sl: Math.max(best.sl, R[a.i]?.sl || 0), ...(best.file ? { file: best.file, via: 'wikidata-oeuvres' } : {}) }; }
    }
  }
  // 4. dernier recours : article de la Wikipédia anglaise (requête anglaise fournie par la carte)
  const miss2 = CORE.filter(a => !(R[a.i] && R[a.i].file) && a.q);
  if (miss2.length) {
    const EN = await wikiBatch('en', miss2.map(a => a.q));
    for (const a of miss2) { const p = EN.get(a.q); if (!p) continue; const d = N(p.description || ''); if (BAD.test(d) || !(names(a).some(n => (d + ' ' + N(p.title)).includes(n)) || WORKD.test(d))) continue; const f = fileOf(p.thumbnail?.source); if (f) R[a.i] = { ...(R[a.i] || {}), q: R[a.i]?.q || p.pageprops?.wikibase_item || null, file: f, via: 'wikipedia-en' }; }
  }
  log(`cartes d’origine avec image : ${CORE.filter(a => R[a.i]?.file).length} / ${CORE.length}`);
}
async function qInfo(qs) {
  const M = new Map();
  for (let i = 0; i < qs.length; i += 250) {
    const j = await sparql(`SELECT ?item ?img ?sl WHERE { VALUES ?item { ${qs.slice(i, i + 250).map(q => 'wd:' + q).join(' ')} } OPTIONAL { ?item wdt:P18 ?img } ?item wikibase:sitelinks ?sl }`);
    for (const b of j?.results?.bindings || []) { const q = b.item.value.split('/').pop(); const o = M.get(q) || { sl: +b.sl.value, file: null }; if (!o.file && b.img) o.file = fileOfP18(b.img.value); M.set(q, o); }
  }
  return M;
}
/** tailles réelles et vignettes de Commons (50 fichiers par requête) */
async function commonsInfo(files) {
  const M = new Map(), list = [...new Set(files.filter(Boolean))];
  for (let i = 0; i < list.length; i += 50) {
    const part = list.slice(i, i + 50);
    // POST : 50 noms de fichiers dépassent la longueur maximale d’une adresse (erreur 414)
    const j = await get('https://commons.wikimedia.org/w/api.php', { body: `action=query&format=json&formatversion=2&prop=imageinfo&iiprop=url%7Csize%7Cmime&iiurlwidth=500&titles=${encodeURIComponent(part.map(f => 'File:' + f).join('|'))}` });
    if (!j || !j.query) continue;
    const map = {}; for (const x of j.query.normalized || []) map[x.from] = x.to;
    const P = {}; for (const p of j.query.pages || []) P[p.title] = p;
    for (const f of part) { const p = P[map['File:' + f] || 'File:' + f], ii = p && p.imageinfo && p.imageinfo[0]; if (ii && /^image\/(jpeg|png|webp|tiff|gif)/.test(ii.mime || '') && /^https:\/\/(upload|thumb)\.wikimedia\.org\/wikipedia\/commons\//.test(ii.thumburl || ii.url)) M.set(f, { u: ii.thumburl || ii.url, o: ii.url, w: ii.width || 0, h: ii.height || 0 }); }
  }
  return M;
}

// ---------------------------------------------------------------- 5. peintures du musée universel
function museumPaintings() {
  const out = [];
  if (!fs.existsSync(path.join(cat, 'f'))) return out;
  for (const n of shardNumbers(cat, 'f')) {
    const sh = readShard(cat, 'f', n) || [];
    for (let i = 0; i < sh.length; i++) {
      const r = sh[i]; if (!r || r.st !== 'i') continue;
      const srcs = (r.src || []).map(s => s.s);
      if (srcs.includes('pantheon')) continue;                                   // déjà une carte d’origine
      const isP = r.c === 'peinture' || (r.c === 'dessin' && /painting|tableau|peinture/i.test(r.scat || '') && /oil|huile|tempera|panel|canvas|toile/i.test(r.mat || ''));
      if (!isP || (r.inc || []).includes('catégorie') || !r.t) continue;
      const im = r.img, free = im && (im.pd || /^(cc0|cc[- ]?by(?![- ]?nc)|public domain|domaine public|pdm|no known)/i.test(String(im.lic || '').trim()) && !/(^|[\s(-])nc([\s)-]|$)|non[- ]?commerci/i.test(String(im.lic || '')));
      const u = im && free ? (im.th || (im.iiif ? im.iiif + '/' + (im.rg || 'full') + '/!500,500/0/default.jpg' : im.u)) : null;
      const U = im && free ? (im.iiif ? im.iiif + '/' + (im.rg || 'full') + '/!1100,1100/0/default.jpg' : im.u || im.full) : null;
      out.push({ k: n * 500 + i, key: (r.src[0].s + ':' + r.src[0].id), t: r.t, a: r.a && r.a[0] ? r.a[0] : null, d: r.d || (r.y0 != null ? String(r.y0) : ''), y: r.y0 ?? null,
        inst: r.inst || null, inv: r.inv || null, q: r.ext?.wikidata || null, u, U, w: im?.w || 0, h: im?.h || 0, src: r.src[0].u || null, rs: !!(im && (im.iiif || im.th)) });
    }
  }
  return out;
}
const COLLQ = { 'national gallery of art, washington': 'Q214867', 'walters art museum, baltimore': 'Q210081', 'tate': 'Q430682', 'art institute of chicago': 'Q239303', 'metropolitan museum of art, new york': 'Q160236', 'rijksmuseum, amsterdam': 'Q190804', 'statens museum for kunst, copenhague': 'Q671384', 'new york public library': 'Q219555' };

// ---------------------------------------------------------------- 6. assemblage, raretés
function tiers(list, score, sizes) {
  const s = list.slice().sort((x, y) => score(y) - score(x));
  const [u, l, e, r] = sizes; const R = new Map();
  s.forEach((x, i) => R.set(x, i < u ? 5 : i < u + l ? 4 : i < u + l + e ? 3 : i < u + l + e + r ? 2 : 1));
  return R;
}
const hue = s => parseInt(crypto.createHash('md5').update(String(s)).digest('hex').slice(0, 4), 16) % 360;

async function main() {
  await core();
  // peintures du musée
  const MP = museumPaintings();
  log(`peintures du musée universel retenues : ${MP.length}`);
  // identifiants Wikidata manquants : même institution et même numéro d’inventaire
  const noQ = MP.filter(m => !m.q && m.inv && COLLQ[N(m.inst || '')]);
  const byC = new Map(); for (const m of noQ) { const c = COLLQ[N(m.inst)]; (byC.get(c) || byC.set(c, []).get(c)).push(m); }
  for (const [c, list] of byC) {
    for (let i = 0; i < list.length; i += 200) {
      const part = list.slice(i, i + 200);
      const j = await sparql(`SELECT ?item ?inv WHERE { VALUES ?inv { ${part.map(m => JSON.stringify(String(m.inv))).join(' ')} } ?item wdt:P217 ?inv ; wdt:P195 wd:${c} . }`);
      const M = new Map((j?.results?.bindings || []).map(b => [b.inv.value, b.item.value.split('/').pop()]));
      for (const m of part) if (M.has(String(m.inv))) m.q = M.get(String(m.inv));
    }
  }
  const QI = await qInfo([...new Set(MP.map(m => m.q).filter(Boolean))]);
  for (const m of MP) { const q = QI.get(m.q); if (q) { m.sl = q.sl; if (q.file && (!m.u || !m.rs)) m.file = q.file; } else m.sl = 0; }
  log(`peintures du musée reliées à Wikidata : ${MP.filter(m => m.q).length}`);
  // doublons avec les cartes d’origine (même élément Wikidata) : l’image du musée profite à la carte existante
  const coreQ = new Map(); for (const [i, x] of Object.entries(R)) if (x.q) coreQ.set(x.q, +i);
  const dupe = new Set(); for (const m of MP) if (m.q && coreQ.has(m.q)) { dupe.add(m); const i = coreQ.get(m.q); if (!R[i].file && m.u) R[i].direct = { u: m.u, w: m.w, h: m.h }; }
  // images Commons (cartes d’origine + peintures du musée sans image libre)
  const CI = await commonsInfo([...Object.values(R).map(x => x.file), ...MP.map(m => m.file)]);
  // fichier existant : l’ordre des cartes ajoutées ne change jamais (les collections des joueurs restent valables)
  const prevPath = path.join(OUTC, 'cartes.json');
  let prev = null; try { prev = JSON.parse(fs.readFileSync(prevPath, 'utf8')); if (prev.v !== 2) prev = null; } catch { }
  const base = CORE.length, add = prev && prev.base === base ? prev.cartes.slice() : [];
  const INST = prev && prev.inst ? prev.inst.slice() : [], instIdx = s => { if (!s) return -1; let k = INST.indexOf(s); if (k < 0) { INST.push(s); k = INST.length - 1; } return k; };
  const have = new Map(add.map((c, j) => [c[0] === 'w' ? c[6] : 'a:' + N(c[1]), j]));
  const coreP = new Map(CORE.filter(a => a.k === 'a').map(a => [N(a.n), a.i]));
  for (const a of CORE.filter(a => a.k === 'a')) for (const al of W3AL[a.n] || []) if (!coreP.has(N(al))) coreP.set(N(al), a.i);
  // un peintre déjà en carte, écrit autrement (« Rembrandt » / « Rembrandt Harmensz. van Rijn », « Titien » / « Titian »)
  const aliasSets = []; for (const a of CORE.filter(a => a.k === 'a')) { aliasSets.push([tok(a.n), a.i]); for (const al of W3AL[a.n] || []) aliasSets.push([tok(al), a.i]); }
  const fuzzy = name => { const T = new Set(tok(name)); const hit = new Set(aliasSets.filter(([s]) => s.length && s.every(w => T.has(w))).map(([, i]) => i)); return hit.size === 1 ? [...hit][0] : null; };
  // attributions (« atelier de », « d’après », « école française du XVIIIe siècle »…) et anonymes : carte « Anonyme », le texte d’origine reste sur l’œuvre
  const ANON = /\b(unknown|anonymous|anonyme|inconnu|unidentified|workshop|studio|atelier|circle|cercle|follower|suiveur|school|ecole|style|manner|maniere|after|d'apres|attributed|attribue|copy|copie|imitator|entourage|century|siecle|master of|maitre de|artist|artiste)\b/;
  const painterIdx = name => {
    const n = N(name || '');
    if (!name || ANON.test(n) || n.length < 3) return null;
    if (coreP.has(n)) return coreP.get(n);
    const fz = fuzzy(name); if (fz != null) { coreP.set(n, fz); return fz; }
    if (have.has('a:' + n)) return base + have.get('a:' + n);
    add.push(['a', name, 1, hue(name)]); have.set('a:' + n, add.length - 1);
    return base + add.length - 1;
  };
  const anonIdx = () => { const n = 'a:' + N('Anonyme'); if (have.has(n)) return base + have.get(n); add.push(['a', 'Anonyme', 1, 40]); have.set(n, add.length - 1); return base + add.length - 1; };
  // adresses d’images raccourcies (préfixes connus, taille standard) : fichier plus léger pour les téléphones
  const PFX = ['https://api.nga.gov/iiif/', 'https://thumb.wikimedia.org/wikipedia/commons/thumb/', 'https://upload.wikimedia.org/wikipedia/commons/thumb/', 'https://upload.wikimedia.org/wikipedia/commons/', 'https://art.thewalters.org/images/raw/', 'https://images.nypl.org/index.php?id=', 'https://images.metmuseum.org/CRDImages/', 'https://iiif.micr.io/', 'https://www.artic.edu/iiif/2/', 'https://openaccess-cdn.clevelandart.org/'];
  const SUF = '/full/!500,500/0/default.jpg';
  const enc = u => { if (!u) return ''; u = String(u).replace(/\?utm_[^#]*$/, ''); const k = PFX.findIndex(p => u.startsWith(p)); if (k >= 0) u = '^' + k + u.slice(PFX[k].length); return u.split(SUF).join('~'); };
  const shows = m => !!(m.u || (m.file && CI.get(m.file)));
  const room = Math.max(0, Math.min(CFG.maxNew, CFG.plafond - base - add.length));
  const cand = MP.filter(m => !dupe.has(m) && !have.has(m.key) && (shows(m) || (m.sl || 0) >= CFG.celebre));
  // musées de la Ville de Paris (Paris Musées, images libres) : ajoutés en priorité parmi les œuvres illustrées
  const PMI = /Petit Palais|Ville de Paris|Carnavalet|Victor Hugo|Cognacq|Vie romantique|Maison de Balzac|Art moderne de Paris|Cernuschi|Zadkine/i, pmP = m => PMI.test(m.inst || '') ? 1 : 0;
  const fresh = cand.sort((x, y) => (shows(y) - shows(x)) || (pmP(y) - pmP(x)) || ((y.sl || 0) - (x.sl || 0)) || (x.k - y.k)).slice(0, room);
  log(`dont musées de la Ville de Paris : ${fresh.filter(pmP).length} (sur ${cand.filter(m => pmP(m) && shows(m)).length} illustrées possibles)`);
  log(`nouvelles cartes possibles : ${cand.length} (avec image ou célèbres), ajoutées cette fois : ${fresh.length} (place : ${room})`);
  const slOf = new Map();
  for (const m of fresh) {
    let pi = painterIdx(m.a), attr = null;
    if (pi == null) { pi = anonIdx(); attr = m.a || 'Artiste inconnu'; }
    const ci = m.file ? CI.get(m.file) : null, useC = ci && (!m.u || !m.rs);
    const u = useC ? ci.u : m.u || '';
    // [type, titre, peintre (indice), date, rareté, image, clé du musée, institution (indice), attribution d’origine si anonyme]
    const c = ['w', m.t, pi, m.d || '', 1, enc(u), m.key, instIdx(m.inst)]; if (attr) c.push(attr);
    add.push(c); have.set(m.key, add.length - 1); slOf.set(add.length - 1, m.sl || 0);
  }
  // célébrité et raretés (cartes d’origine + cartes ajoutées), œuvres et peintres séparément
  const W = [], P = [];
  for (const a of CORE) (a.k === 'w' ? W : P).push({ i: a.i, sl: R[a.i]?.sl ?? 0, old: a.r });
  add.forEach((c, j) => { if (c[0] === 'w') W.push({ i: base + j, sl: slOf.get(j) || 0, old: c[4] || 1 }); });
  // un peintre ajouté vaut sa peinture la plus célèbre
  const pScore = new Map(); add.forEach((c, j) => { if (c[0] === 'w' && c[2] >= base) pScore.set(c[2], Math.max(pScore.get(c[2]) || 0, slOf.get(j) || 0)); });
  add.forEach((c, j) => { if (c[0] === 'a') P.push({ i: base + j, sl: c[1] === 'Anonyme' ? -1 : pScore.get(base + j) || 0, old: c[2] || 1 }); });
  const sc = x => x.sl * 10 + x.old;   // à célébrité égale, l’ancienne rareté départage
  const TW = tiers(W, sc, [CFG.worksUL, CFG.worksL, CFG.worksE, CFG.worksR]), TP = tiers(P, sc, [CFG.paintUL, CFG.paintL, CFG.paintE, CFG.paintR]);
  const rar = {};
  for (const x of W) { let r = TW.get(x); if (x.i < base && !R[x.i]?.q) r = Math.max(CORE[x.i].r, r); if (x.i < base) rar[x.i] = r; else add[x.i - base][4] = r; }
  for (const x of P) { const r = TP.get(x); if (x.i < base) rar[x.i] = r; else add[x.i - base][2] = r; }
  // ordre de célébrité de tous les peintres : le jeu en déduit niveau et puissance
  const pf = P.slice().sort((x, y) => sc(y) - sc(x) || x.i - y.i).map(x => x.i);
  // images des cartes d’origine
  const img = {};
  for (const a of CORE) { const x = R[a.i]; if (!x) continue; const ci = x.file ? CI.get(x.file) : null; const v = ci || x.direct; if (v && v.u) img[slug(a.n)] = [String(v.u).replace(/\?utm_[^#]*$/, ''), v.w || 0, v.h || 0]; }
  const count = (arr, T) => arr.reduce((o, x) => (o[T.get(x)] = (o[T.get(x)] || 0) + 1, o), {});
  const out = { v: 2, genere: new Date().toISOString(), base, pfx: PFX, suf: SUF, inst: INST, cartes: add, raretes: rar, peintres: pf, regles: CFG };
  fs.writeFileSync(prevPath, JSON.stringify(out));
  // images déjà trouvées par la recherche du jeu (workflow « Images des cartes ») : gardées, complétées par celles-ci
  try { const old = JSON.parse(fs.readFileSync(path.join(OUTI, 'cartes.json'), 'utf8')).images || {}; for (const [k, v] of Object.entries(old)) if (v && v[0] && !img[k]) img[k] = v; } catch { }
  fs.writeFileSync(path.join(OUTI, 'cartes.json'), JSON.stringify({ genere: out.genere, cartes: CORE.length, avec_image: Object.keys(img).length, sans_image: CORE.length - Object.keys(img).length, images: img }));
  const rep = {
    genere: out.genere, cartes_origine: CORE.length, cartes_origine_avec_image: Object.keys(img).length,
    sans_image: CORE.filter(a => !img[slug(a.n)]).map(a => a.n).slice(0, 400),
    peintures_musee: MP.length, doublons_avec_cartes_origine: dupe.size, cartes_ajoutees: add.length,
    oeuvres_ajoutees: add.filter(c => c[0] === 'w').length, peintres_ajoutes: add.filter(c => c[0] === 'a').length,
    oeuvres_ajoutees_avec_image: add.filter(c => c[0] === 'w' && c[5]).length, oeuvres_anonymes: add.filter(c => c[0] === 'w' && c[8]).length,
    taille_octets: fs.statSync(prevPath).size,
    raretes_oeuvres: count(W, TW), raretes_peintres: count(P, TP),
    ultra_legendaires: W.filter(x => TW.get(x) === 5).sort((a, b) => b.sl - a.sl).map(x => (x.i < base ? CORE[x.i].n : add[x.i - base][1]) + ' (' + x.sl + ')'),
    legendaires_exemples: W.filter(x => TW.get(x) === 4).sort((a, b) => b.sl - a.sl).slice(0, 80).map(x => (x.i < base ? CORE[x.i].n : add[x.i - base][1]) + ' (' + x.sl + ')'),
    peintres_ul_l: P.filter(x => TP.get(x) >= 4).sort((a, b) => b.sl - a.sl).map(x => (x.i < base ? CORE[x.i].n : add[x.i - base][1]) + ' ' + TP.get(x)),
    reseau: stats, secondes: Math.round((Date.now() - t0) / 1000)
  };
  fs.writeFileSync(path.join(OUTC, 'rapport.json'), JSON.stringify(rep, null, 1));
  log(`terminé : ${rep.cartes_origine_avec_image}/${CORE.length} cartes d’origine avec image ; ${rep.oeuvres_ajoutees} peintures et ${rep.peintres_ajoutes} peintres ajoutés (${rep.oeuvres_ajoutees_avec_image} peintures avec image) ; fichier ${(rep.taille_octets / 1e6).toFixed(1)} Mo`);
  log('réseau : ' + JSON.stringify(stats));
}
await main();
