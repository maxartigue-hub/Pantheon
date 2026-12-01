// Tests hors ligne : les API sont simulées avec des réponses au format documenté de chaque service.
// Vérifie la collecte de bout en bout, la reprise après interruption, la détection des doublons, les droits des images et l’index.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setFetch, setGap, NET } from '../lib/http.mjs';
import { run } from '../collect.mjs';
import { readShard, shardNumbers } from '../lib/store.mjs';
import { years, category, civilisation } from '../lib/util.mjs';

const R = []; const ok = (n, v, x) => { R.push([n, !!v]); console.log((v ? '  OK  ' : '  KO  ') + n + (x !== undefined && !v ? ' → ' + JSON.stringify(x).slice(0, 300) : '')); };
for (const h of ['archive.org', 'query.wikidata.org', 'www.wikidata.org', 'commons.wikimedia.org', 'collectionapi.metmuseum.org', 'api.artic.edu', 'openaccess-api.clevelandart.org', 'api.europeana.eu', 'api.si.edu', 'www.loc.gov']) setGap(h, 0);
const J = (o, st = 200) => ({ ok: st < 400, status: st, headers: { get: () => null }, text: async () => typeof o === 'string' ? o : JSON.stringify(o) });
const calls = []; let fail500 = new Set(), sparqlSat = 0;
const IAITEMS = { muse1: 1800, muse2: 300 };
function iaItem(col, i) {
  const lic = i % 4 === 0 ? 'https://creativecommons.org/publicdomain/zero/1.0/' : i % 4 === 1 ? 'https://creativecommons.org/licenses/by-nc/4.0/' : '';
  return { identifier: `${col}-${i}`, title: i % 50 === 7 ? 'Portrait of a Lady' : `${col === 'muse1' ? 'Engraving' : 'Vase'} n° ${i}`, creator: i % 3 ? `Artiste ${i % 17}` : undefined, date: i % 5 ? `${1500 + (i % 400)}` : 'ca. 1650', subject: col === 'muse1' ? ['engraving', 'prints'] : ['ceramics', 'Greek'], licenseurl: lic || undefined, collection: [col], description: `Description ${i}` };
}
function fake(url) {
  calls.push(url); const u = new URL(url), q = u.searchParams;
  if (u.host === 'archive.org' && u.pathname.includes('/scrape')) {
    const query = q.get('q'), cur = +(q.get('cursor') || 0);
    if (query.startsWith('mediatype:collection')) return cur ? J({ items: [{ identifier: 'muse2', title: 'Second museum', item_count: 300 }, { identifier: 'brisee', title: 'Collection en panne' }], count: 2, total: 3 }) : J({ items: [{ identifier: 'muse1', title: 'Musée des estampes', item_count: 1800 }], count: 1, cursor: '1', total: 3 });
    if (query.startsWith('mediatype:texts')) return J({ items: [{ identifier: 'catalogue-vente-1890', title: 'Catalogue de la vente X', date: '1890' }, { identifier: 'cat-raisonne-1', title: 'Catalogue raisonné' }], count: 2, total: 2 });
    const m = query.match(/collection:"([^"]+)"/), col = m ? m[1] : '_art';
    if (col === 'brisee') return J({ error: 'boom' }, 500);
    const n = col === '_art' ? 120 : IAITEMS[col], per = 1000, items = [];
    for (let i = cur; i < Math.min(n, cur + per); i++) items.push(col === '_art' ? { identifier: `art-${i}`, title: `Peinture ancienne ${i}`, creator: 'Anonyme', date: '1420', subject: ['painting'] } : iaItem(col, i));
    return J({ items, count: items.length, total: n, ...(cur + per < n ? { cursor: String(cur + per) } : {}) });
  }
  if (u.host === 'archive.org' && u.pathname.startsWith('/metadata/')) return J({ files: [{ name: 'image.jpg', source: 'original', format: 'JPEG', width: '3000', height: '2000', size: '2500000' }, { name: '__ia_thumb.jpg', source: 'derivative' }] });
  if (u.host === 'query.wikidata.org') {
    const sq = q.get('query'), cls = (sq.match(/wdt:P31 wd:(Q\d+)/) || [])[1], yr = sq.match(/YEAR\(\?inc\) >= (-?\d+) && YEAR\(\?inc\) < (-?\d+)/), off = +((sq.match(/OFFSET (\d+)/) || [])[1] || 0);
    if (cls === 'Q3305213' && yr && +yr[1] === 1500 && +yr[2] === 1525) {
      // tranche saturée : 4 000 lignes → doit être coupée en deux
      if (!sparqlSat++) return J({ results: { bindings: Array.from({ length: 4000 }, (_, i) => row(`Q9${i}`, `Tableau ${i}`, 1500 + (i % 25), 'Peintre X')) } });
      return J({ results: { bindings: Array.from({ length: 30 }, (_, i) => row(`Q8${yr[1]}${i}`, `Tableau ${yr[1]}-${i}`, +yr[1], 'Peintre Y')) } });
    }
    if (cls === 'Q860861' && yr && +yr[1] === 1600 && +yr[2] === 1625) return J('Query timeout', 500);   // délai dépassé → tranche coupée
    if (cls === 'Q3305213' && yr && +yr[1] === 1500 && +yr[2] === 1512) return J({ results: { bindings: [row('Q12418', 'La Joconde', 1503, 'Léonard de Vinci', 'Mona Lisa', 'Mona Lisa.jpg'), row('Q2', 'Les Ménines bis', 1656, 'Velázquez', null, null, '436105')] } });
    return J({ results: { bindings: [] } });
  }
  if (u.host === 'commons.wikimedia.org') {
    const titles = q.get('titles').split('|');
    const pages = {}; titles.forEach((t, i) => { pages[-1 - i] = t.includes('Inexistant') ? { title: t, missing: '' } : { title: t, imageinfo: [{ url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/X.jpg', thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/X.jpg/960px-X.jpg', width: 7000, height: 10000, mime: 'image/jpeg', extmetadata: { LicenseShortName: { value: 'Public domain' }, Artist: { value: '<a href="x">C2RMF</a>' } } }] }; });
    return J({ query: { pages } });
  }
  if (u.host === 'collectionapi.metmuseum.org') {
    if (u.pathname.endsWith('/objects')) return J({ total: 40, objectIDs: Array.from({ length: 40 }, (_, i) => 436100 + i) });
    const id = +u.pathname.split('/').pop(); if (id % 13 === 0) return J({ message: 'Not a valid object' }, 404);
    if (id === 436107) return J({ objectID: id, isPublicDomain: true, primaryImage: '', title: 'Portrait of a Lady', artistDisplayName: 'Artiste 7', objectDate: '1507', objectBeginDate: 1507, objectEndDate: 1507, medium: 'Oil on wood', classification: 'Paintings', accessionNumber: '29.100.7', objectURL: 'https://www.metmuseum.org/art/collection/search/436107' });   // même titre, même artiste, même année qu’un objet d’Internet Archive
    return J({ objectID: id, isPublicDomain: id % 2 === 0, primaryImage: `https://images.metmuseum.org/CRDImages/ep/original/${id}.jpg`, primaryImageSmall: `https://images.metmuseum.org/CRDImages/ep/web-large/${id}.jpg`, title: id === 436105 ? 'Les Ménines bis' : `Objet du Met ${id}`, artistDisplayName: id === 436105 ? 'Velázquez' : 'Unknown Egyptian', objectDate: 'ca. 1450 B.C.', objectBeginDate: -1460, objectEndDate: -1440, culture: 'Egyptian', period: 'New Kingdom', medium: 'Faience', dimensions: 'H. 10 cm', classification: 'Ceramics', accessionNumber: `26.7.${id}`, creditLine: 'Rogers Fund, 1926', objectURL: `https://www.metmuseum.org/art/collection/search/${id}`, objectWikidata_URL: '' });
  }
  if (u.host === 'api.artic.edu') {
    const p = +q.get('page');
    return J({ pagination: { total: 150, limit: 100, total_pages: 2, current_page: p }, config: { iiif_url: 'https://www.artic.edu/iiif/2' }, data: Array.from({ length: p === 1 ? 100 : 50 }, (_, i) => ({ id: p * 1000 + i, title: `Œuvre AIC ${p}-${i}`, artist_display: 'Kitagawa Utamaro\nJapanese, 1753–1806', date_display: 'c. 1790', date_start: 1790, date_end: 1790, place_of_origin: 'Japan', medium_display: 'Color woodblock print', classification_title: 'print', artwork_type_title: 'Print', image_id: i % 5 ? `img-${p}-${i}` : null, is_public_domain: i % 2 === 0, main_reference_number: `1925.${p}${i}`, credit_line: 'Clarence Buckingham Collection' })) });
  }
  if (u.host === 'openaccess-api.clevelandart.org') {
    const skip = +q.get('skip'); const n = Math.max(0, Math.min(500, 700 - skip));
    return J({ info: { total: 700 }, data: Array.from({ length: n }, (_, i) => ({ id: skip + i + 1, accession_number: `1916.${skip + i}`, share_license_status: i % 3 ? 'CC0' : 'Copyrighted', title: `Masque ${skip + i}`, creation_date: '1800s', creators: [], culture: ['Africa, Central, Kongo'], technique: 'wood', type: 'Mask', department: 'African Art', images: { web: { url: `https://openaccess-cdn.clevelandart.org/x${i}/web.jpg`, width: '893', height: '1000' } }, url: `https://clevelandart.org/art/1916.${skip + i}` })) });
  }
  if (u.host === 'api.europeana.eu') {
    const c = q.get('cursor'); const page = c === '*' ? 0 : +c;
    return J({ success: true, totalResults: 250, itemsCount: 100, ...(page < 2 ? { nextCursor: String(page + 1) } : {}), items: Array.from({ length: page < 2 ? 100 : 50 }, (_, i) => ({ id: `/2021/item_${page}_${i}`, title: [`Icône ${page}-${i}`], dcCreator: ['Anonyme'], year: ['1550'], dataProvider: ['Musée byzantin'], country: ['Greece'], edmPreview: [`https://api.europeana.eu/thumbnail/v2/url.json?uri=x${i}`], edmIsShownBy: [`https://example.org/full${i}.jpg`], rights: [i % 2 ? 'http://creativecommons.org/publicdomain/mark/1.0/' : 'http://creativecommons.org/licenses/by-sa/4.0/'], type: 'IMAGE', guid: `https://www.europeana.eu/item/2021/item_${page}_${i}` })) });
  }
  if (u.host === 'www.loc.gov') {
    const p = +q.get('sp');
    return J({ results: Array.from({ length: p === 1 ? 100 : 20 }, (_, i) => ({ id: `http://www.loc.gov/item/${p}${i}/`, title: `Photographie ${p}-${i}`, date: i % 2 ? '1898' : '1950', image_url: [`https://tile.loc.gov/x${i}_150px.jpg#h=150`, `https://tile.loc.gov/x${i}_1024px.jpg`], url: `https://www.loc.gov/item/${p}${i}/`, original_format: ['photo, print, drawing'] })), pagination: { of: 120, next: p === 1 ? 'x' : null } });
  }
  return J({}, 404);
}
function row(q, label, y, creator, orig, file, met) {
  const b = { item: { value: 'http://www.wikidata.org/entity/' + q }, itemLabel: { value: label }, date: { value: `${y}-01-01T00:00:00Z` }, precision: { value: '9' }, creators: { value: creator }, collection: { value: 'Musée du Louvre' }, inventory: { value: 'INV ' + q } };
  if (orig) b.orig = { value: orig }; if (file) b.image = { value: 'http://commons.wikimedia.org/wiki/Special:FilePath/' + encodeURIComponent(file) }; if (met) b.metid = { value: met };
  return b;
}
setFetch(async url => fake(url));

// ---------- unités ----------
ok('années : « ca. 1650 » incertaine', years('ca. 1650').y0 === 1650 && !years('ca. 1650').certain);
ok('années : « 1650-55 »', years('1650-55').y1 === 1655);
ok('années : « 500 av. J.-C. »', years('500 av. J.-C.').y0 === -500);
ok('années : « 15e siècle »', years('15e siècle').y0 === 1401 && years('15e siècle').y1 === 1500);
ok('années : texte ambigu → rien d’inventé', years('n° 12') === null && years('inconnue') === null);
ok('catégories', category('Color woodblock print') === 'estampe' && category('Faience', 'Ceramics') === 'ceramique' && category('oil on canvas') === 'peinture' && category('Mask') === 'rituel');
ok('civilisations nommées seulement', civilisation('Egyptian') === 'Égypte ancienne' && civilisation('Africa, Central, Kongo') === 'Afrique subsaharienne' && civilisation('lorem') === null);

// ---------- collecte complète ----------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-')), out = path.join(dir, 'catalog');
const seed = path.join(dir, 'cartes.json');
fs.writeFileSync(seed, JSON.stringify([{ i: 0, k: 'a', n: 'Léonard de Vinci', t: '1452–1519' }, { i: 1, k: 'w', a: 0, n: 'La Joconde', t: '1503' }, { i: 2, k: 'w', a: 0, n: 'La Cène', t: '1498' }]));
const quiet = () => { };
let st = await run(['--out', out, '--minutes', '0.25', '--seed', seed], { log: quiet, cfg: { flushMs: 500, europeanaKey: 'test' } });
const S1 = JSON.parse(fs.readFileSync(path.join(out, 'meta/state.json'))), A1 = st.total;
ok('première exécution : objets enregistrés', st.total > 1500, st.total);
ok('Internet Archive interrogé en premier (découverte des collections)', calls.findIndex(u => u.includes('archive.org')) < calls.findIndex(u => u.includes('wikidata')));
ok('IA : collections découvertes par pagination (curseur)', S1.sources.ia.cols.filter(c => c.id !== '_art').length === 3);

let st2 = st;
for (let i = 0; i < 4; i++) st2 = await run(['--out', out, '--minutes', '0.25'], { log: quiet, cfg: { flushMs: 500, europeanaKey: 'test' } });
const S = JSON.parse(fs.readFileSync(path.join(out, 'meta/state.json')));
ok('IA : collection en panne abandonnée après 3 échecs, sans bloquer le reste', S.sources.ia.cols.find(c => c.id === 'brisee').done === true && S.sources.ia.cols.find(c => c.id === 'brisee').fail === 3);
ok('reprise : chaque exécution continue là où la précédente s’est arrêtée', st2.total >= A1 && S.runs.length >= 2, [A1, st2.total, S.runs.length]);
ok('IA : toutes les images des collections récoltées, sans doublon', st2.sources.ia.items === 1800 + 300 + 120, st2.sources.ia.items);
ok('IA : ouvrages numérisés repérés (catalogues), listés à part', S.sources.ia.docs === 2 && fs.existsSync(path.join(out, 'meta/ia-docs/0.json')));
ok('IA : meilleure résolution récupérée (API metadata)', S.sources.ia.enrich > 0);
ok('Wikidata : tranche saturée coupée en deux', calls.some(u => /wd:Q3305213 .*YEAR\(\?inc\) >= 1500 && YEAR\(\?inc\) < 1512\)/.test(decodeURIComponent(u))));
ok('Wikidata : tranche en délai dépassé coupée en deux', calls.some(u => /wd:Q860861 .*YEAR\(\?inc\) >= 1600 && YEAR\(\?inc\) < 1612\)/.test(decodeURIComponent(u))));
ok('Wikidata : toutes les tranches traitées', S.sources.wikidata.done === true, S.sources.wikidata.queue && S.sources.wikidata.queue.length);
ok('Met : objets récupérés, 404 ignorés', S.sources.met.done && S.sources.met.imported + (S.sources.met.merged || 0) === 37, [S.sources.met.imported, S.sources.met.merged]);
ok('AIC, Cleveland, Europeana, Library of Congress : terminés', S.sources.aic.done && S.sources.cma.done && S.sources.europeana.done && S.sources.loc.done);
ok('Smithsonian sans clé : en attente, signalé', /SI_KEY/.test(S.sources.si.note || ''));
// lecture des fiches
const all = []; for (const n of shardNumbers(out, 'f')) all.push(...readShard(out, 'f', n));
const find = p => all.find(p);
const jo = find(r => r && r.ext && r.ext.wikidata === 'Q12418');
ok('amorce : la carte « La Joconde » complétée par la fiche Wikidata (fusion)', jo && jo.st === 'i' && jo.src.some(s => s.s === 'pantheon') && jo.tf === 'La Joconde' && jo.t === 'Mona Lisa', jo && [jo.st, jo.src, jo.tf, jo.t]);
ok('Commons : licence exacte, auteur de la photo, taille réelle', jo && jo.img && jo.img.lic === 'Public domain' && jo.img.pd && jo.img.w === 7000 && /C2RMF/.test(jo.img.att || ''), jo && jo.img);
const men = all.filter(r => r && /Ménines bis/.test(r.t || ''));
ok('doublon par identifiant de musée (Wikidata P3634 = objet du Met) : fusionné en une seule fiche', men.length === 1 && men[0].src.length === 2, men.map(r => r.src));
ok('copie possible entre deux institutions (même titre, même artiste, même année) : signalée sans fusion', all.some(r => r && r.pdup != null && r.src[0].s === 'met' && /Portrait of a Lady/.test(r.t)) && all.filter(r => r && /Portrait of a Lady/.test(r.t || '')).length >= 2);
ok('aucune donnée inventée : artiste absent = champ absent', all.filter(r => r && r.src[0].s === 'ia' && !r.a).length > 0 && all.every(r => !r || r.a === undefined || r.a.length));
const nc = find(r => r && r.ext && r.ext.ia === 'muse1-1');
ok('droits : image non commerciale non affichée', nc && nc.img && !nc.img.pd && /non commerciale/.test(nc.img.lic));
const old = find(r => r && r.ext && r.ext.ia === 'art-3');
ok('droits : peinture de 1420 → domaine public présumé, signalé « à confirmer »', old && old.img.pd && /présumé/.test(old.img.lic) && old.inc.includes('droits'));
const metNP = find(r => r && r.ext && r.ext.met === '436101');
ok('Met : image non libre jamais enregistrée', metNP && !metNP.img);
ok('dates incertaines signalées', all.filter(r => r && r.inc && r.inc.includes('date')).length > 10);
// index
const fx = JSON.parse(fs.readFileSync(path.join(out, 'x/facets.json')));
ok('index : toutes les œuvres, images d’abord', fx.all.n === st2.total && JSON.parse(fs.readFileSync(path.join(out, 'x/all/all/0.json'))).length === Math.min(5000, st2.total));
ok('facettes : catégories, siècles, périodes, civilisations, institutions, artistes, sources', ['c', 'p', 'e', 'v', 'i', 'a', 's', 'im', 'st'].every(k => Array.isArray(fx[k]) && fx[k].length) && JSON.parse(fs.readFileSync(path.join(out, 'x/a.json'))).length >= fx.a.length);
const pf = JSON.parse(fs.readFileSync(path.join(out, 'q/_prefixes.json'))), q = JSON.parse(fs.readFileSync(path.join(out, pf.en === 3 ? 'q/en/eng.json' : 'q/en.json')));
ok('recherche par préfixe (« engraving »)', Array.isArray(q.engraving) && q.engraving.length > 100);
ok('tableau de suivi : importés / identifiés / restant à traiter, IA à part', st2.statuts.importes > 0 && st2.statuts.identifies >= 1 && st2.internet_archive && st2.internet_archive.items === 2220 && st2.ouvrages_reperes_ia.reperes === 2);
ok('tableau de suivi : erreurs consignées', st2.erreurs.total > 0 && st2.erreurs.dernieres.length > 0);
// verrou
fs.writeFileSync(path.join(out, 'meta/.lock'), JSON.stringify({ t: Date.now() }));
ok('verrou : deux collectes ne tournent jamais en même temps', (await run(['--out', out, '--minutes', '0.1'], { log: quiet })) === null);
fs.unlinkSync(path.join(out, 'meta/.lock'));
const n = R.filter(r => r[1]).length; console.log(`\nRÉSULTAT ${n} / ${R.length}  (${NET.requests} requêtes simulées)`);
fs.rmSync(dir, { recursive: true, force: true });
process.exit(n === R.length ? 0 : 1);
