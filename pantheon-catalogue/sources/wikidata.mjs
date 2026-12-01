// Wikidata — œuvres et objets patrimoniaux, découpés par type d’objet et par tranche de dates.
// Une tranche qui renvoie le maximum de lignes (ou dépasse le délai du service) est coupée en deux, jusqu’à l’année,
// puis paginée. Les objets sans date sont parcourus page par page.
import { get, logError } from '../lib/http.mjs';
import { record } from '../lib/schema.mjs';
import { list } from '../lib/util.mjs';

/** types d’objets (P31 direct) — uniquement des identifiants vérifiés */
export const CLASSES = {
  Q3305213: 'peinture', Q860861: 'sculpture', Q179700: 'sculpture', Q93184: 'dessin', Q11060274: 'estampe', Q125191: 'photographie',
  Q133067: 'mosaique', Q134194: 'peinture', Q184296: 'textile', Q48498: 'manuscrit', Q87167: 'manuscrit', Q132137: 'peinture',
  Q79218: 'peinture', Q220659: 'archeologie', Q191851: 'ceramique', Q4006: 'carte', Q429785: 'affiche', Q41207: 'monnaie',
  Q4502142: null, Q838948: null
};
const LIMIT = 4000;
const UNIT = { Q174728: 'cm', Q11573: 'm', Q174789: 'mm', Q218593: 'in' };
const LANG = 'fr,mul,en,de,es,it,nl,pt,ru,ja,zh,ar';
function query(cls, y0, y1, off) {
  const when = y0 === null ? `FILTER NOT EXISTS { ?item wdt:P571 [] }` : `?item wdt:P571 ?inc . FILTER(YEAR(?inc) >= ${y0} && YEAR(?inc) < ${y1})`;
  return `SELECT ?item ?itemLabel ?itemDescription (SAMPLE(?ti) AS ?orig) (SAMPLE(?img) AS ?image) (SAMPLE(?inc2) AS ?date) (SAMPLE(?prec) AS ?precision)
 (GROUP_CONCAT(DISTINCT ?creatorLabel; separator="|") AS ?creators) (SAMPLE(?collLabel) AS ?collection) (SAMPLE(?inv) AS ?inventory)
 (SAMPLE(?countryLabel) AS ?country) (SAMPLE(?cultLabel) AS ?culture) (GROUP_CONCAT(DISTINCT ?matLabel; separator="|") AS ?materials) (SAMPLE(?movLabel) AS ?movement)
 (SAMPLE(?genreLabel) AS ?genre) (SAMPLE(?h) AS ?height) (SAMPLE(?hu) AS ?hunit) (SAMPLE(?w) AS ?width) (SAMPLE(?wu) AS ?wunit) (SAMPLE(?met) AS ?metid) (SAMPLE(?locLabel) AS ?location)
WHERE {
 ?item wdt:P31 wd:${cls} . ${when}
 OPTIONAL { ?item p:P571/psv:P571 [ wikibase:timeValue ?inc2 ; wikibase:timePrecision ?prec ] }
 OPTIONAL { ?item wdt:P1476 ?ti } OPTIONAL { ?item wdt:P18 ?img } OPTIONAL { ?item wdt:P170 ?creator }
 OPTIONAL { ?item wdt:P195 ?coll } OPTIONAL { ?item wdt:P217 ?inv } OPTIONAL { ?item wdt:P495 ?country } OPTIONAL { ?item wdt:P2596 ?cult }
 OPTIONAL { ?item wdt:P186 ?mat } OPTIONAL { ?item wdt:P135 ?mov } OPTIONAL { ?item wdt:P136 ?genre } OPTIONAL { ?item wdt:P276 ?loc }
 OPTIONAL { ?item p:P2048/psv:P2048 [ wikibase:quantityAmount ?h ; wikibase:quantityUnit ?hu ] }
 OPTIONAL { ?item p:P2049/psv:P2049 [ wikibase:quantityAmount ?w ; wikibase:quantityUnit ?wu ] }
 OPTIONAL { ?item wdt:P3634 ?met }
 SERVICE wikibase:label { bd:serviceParam wikibase:language "${LANG}". }
} GROUP BY ?item ?itemLabel ?itemDescription LIMIT ${LIMIT}${off ? ' OFFSET ' + off : ''}`;
}
const v = (b, k) => b[k] ? b[k].value : null;
const qid = u => (String(u || '').match(/Q\d+$/) || [])[0] || null;
export function mapRow(b, cls) {
  const q = qid(v(b, 'item')); if (!q) return null;
  const label = v(b, 'itemLabel'), title = label && label !== q ? label : null, orig = v(b, 'orig');
  const file = v(b, 'image') ? decodeURIComponent(v(b, 'image').split('/Special:FilePath/')[1] || '') : null;
  const d = v(b, 'date'), pr = +v(b, 'precision') || 0;
  let y = null; if (d) { const m = d.match(/^(-?)(\d+)-/); if (m) y = (m[1] ? -1 : 1) * +m[2]; }
  let y0 = y, y1 = y, unc = false;
  if (y != null && pr && pr < 9) { const span = pr === 8 ? 10 : pr === 7 ? 100 : pr === 6 ? 1000 : 10000; if (y > 0) { y0 = pr === 7 ? Math.floor((y - 1) / 100) * 100 + 1 : Math.floor(y / span) * span; y1 = y0 + span - 1; } else { y1 = pr === 7 ? -(Math.floor((-y - 1) / 100) * 100 + 1) : -Math.floor(-y / span) * span; y0 = y1 - span + 1; } unc = true; }
  const dim = (() => { const h = v(b, 'height'), w = v(b, 'width'), hu = UNIT[qid(v(b, 'hunit'))], wu = UNIT[qid(v(b, 'wunit'))]; if (!h && !w) return null; const f = x => (+x).toLocaleString('fr-FR', { maximumFractionDigits: 1 }); return [h ? `${f(h)} ${hu || '(unité non précisée)'}` : 'hauteur inconnue', w ? `${f(w)} ${wu || '(unité non précisée)'}` : 'largeur inconnue'].join(' × '); })();
  return record({
    t: orig || title || null, tf: title, a: list((v(b, 'creators') || '').split('|')).filter(x => !/^Q\d+$/.test(x)),
    d: y == null ? null : (y0 === y1 ? String(y) : `${y0}–${y1}`), y0, y1, dateUncertain: unc,
    desc: v(b, 'itemDescription'), cat: CLASSES[cls] || undefined, scat: v(b, 'genre'), catLabels: [v(b, 'itemDescription')],
    mat: list((v(b, 'materials') || '').split('|')).filter(x => !/^Q\d+$/.test(x)).join(', ') || null, mvt: v(b, 'movement'),
    pays: v(b, 'country'), civText: v(b, 'culture'), dim,
    inst: v(b, 'collection'), inv: v(b, 'inventory'), etat: null,
    img: file ? { u: `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}?width=960`, th: `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}?width=330`, full: `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}`, lic: 'Wikimedia Commons (licence libre — détail à vérifier)', file, page: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(file.replace(/ /g, '_'))}` } : null,
    src: { s: 'wikidata', id: q, u: `https://www.wikidata.org/wiki/${q}` },
    ext: { wikidata: q, ...(v(b, 'metid') ? { met: v(b, 'metid') } : {}) }
  });
}
function initQueue(S, cfg) {
  const cls = Object.keys(CLASSES).filter(c => !cfg.wikidataClasses || cfg.wikidataClasses.includes(c));
  const B = [[-50000, -3000], [-3000, -1000], [-1000, -500], [-500, 0], [0, 500], [500, 1000], [1000, 1200], [1200, 1400]];
  for (let y = 1400; y < 2100; y += 25) B.push([y, y + 25]);
  S.queue = [];
  for (const c of cls) { for (const [a, b] of B) S.queue.push({ c, y0: a, y1: b, off: 0 }); S.queue.push({ c, y0: null, y1: null, off: 0 }); }
  S.planned = S.queue.length;
}
export default async function wikidata(ctx) {
  const S = ctx.S; if (!S.queue) initQueue(S, ctx.cfg);
  S.commonsQ ||= [];
  while (S.queue.length && Date.now() < ctx.until) {
    const t = S.queue[0];
    const j = await get(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query(t.c, t.y0, t.y1, t.off))}`, { src: 'wikidata', timeout: 75000, tries: 2 });
    if (!j || !j.results) {
      // délai dépassé ou erreur : on découpe la tranche (si possible), sinon on la met de côté
      S.queue.shift(); S.errors++;
      if (t.y0 !== null && t.y1 - t.y0 > 1) { const m = Math.floor((t.y0 + t.y1) / 2); S.queue.unshift({ ...t, y0: t.y0, y1: m, off: 0 }, { ...t, y0: m, y1: t.y1, off: 0 }); }
      else (S.failed ||= []).push(t);
      await ctx.checkpoint(); continue;
    }
    const rows = j.results.bindings || [];
    for (const b of rows) { S.seen++; const r = mapRow(b, t.c); if (!r) continue; const o = ctx.put(r); if (o.op === 'add') { S.imported++; if (r.img) { S.images++; if (S.commonsQ.length < 300000) S.commonsQ.push(o.k); } } else if (o.op === 'merge') { S.merged++; if (r.img && S.commonsQ.length < 300000) S.commonsQ.push(o.k); } }
    S.queue.shift(); S.bucketsDone = (S.bucketsDone || 0) + 1;
    if (rows.length >= LIMIT) {
      if (t.y0 !== null && t.y1 - t.y0 > 1) { const m = Math.floor((t.y0 + t.y1) / 2); S.queue.unshift({ ...t, y1: m, off: 0 }, { ...t, y0: m, off: 0 }); }   // tranche saturée : on la refait en deux moitiés
      else S.queue.unshift({ ...t, off: t.off + LIMIT });                                                                                                        // une seule année ou sans date : page suivante
    }
    await ctx.checkpoint();
  }
  if (!S.queue.length) S.done = true;
  ctx.log(`Wikidata : ${S.imported} fiches, ${S.queue.length} tranches restantes`);
}
/** Wikimedia Commons : licence exacte, auteur de la photo, dimensions et vignettes réelles (50 fichiers par requête) */
export async function commons(ctx) {
  const W = ctx.store.src('wikidata'), S = ctx.S; const Q = W.commonsQ || [];
  while (Q.length && Date.now() < ctx.until) {
    const ks = Q.splice(0, 50), recs = ks.map(k => [k, ctx.get(k)]).filter(([, r]) => r && r.img && r.img.file);
    if (!recs.length) continue;
    const titles = [...new Set(recs.map(([, r]) => 'File:' + r.img.file))];
    const j = await get(`https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=url%7Csize%7Cmime%7Cextmetadata&iiurlwidth=960&iiextmetadatafilter=LicenseShortName%7CArtist%7CCredit%7CAttributionRequired%7CUsageTerms&titles=${encodeURIComponent(titles.join('|'))}`, { src: 'commons' });
    if (!j || !j.query) { S.errors++; Q.unshift(...ks); break; }
    const norm = {}; for (const n of j.query.normalized || []) norm[n.from] = n.to;
    const P = {}; for (const p of Object.values(j.query.pages || {})) P[p.title] = p;
    for (const [k, r] of recs) {
      const p = P[norm['File:' + r.img.file] || 'File:' + r.img.file], ii = p && p.imageinfo && p.imageinfo[0];
      S.seen++;
      if (!ii) { if (p && p.missing !== undefined) { r.img = null; ctx.touch(k); } continue; }   // fichier supprimé de Commons : pas d’image plutôt qu’une image cassée
      const em = ii.extmetadata || {}, L = em.LicenseShortName?.value || em.UsageTerms?.value || null;
      r.img.u = ii.thumburl || r.img.u; r.img.th = (ii.thumburl || '').replace(/\/960px-/, '/330px-') || r.img.th; r.img.full = ii.url || r.img.full;
      r.img.w = ii.width || null; r.img.h = ii.height || null;
      r.img.lic = L ? String(L).replace(/<[^>]*>/g, '').trim() : 'licence non précisée sur Commons';
      r.img.pd = /public domain|domaine public|cc0|pdm|no restrictions/i.test(r.img.lic);
      const art = [em.Artist?.value, em.Credit?.value].filter(Boolean).map(x => String(x).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
      if (em.AttributionRequired?.value === 'true' || art.length) r.img.att = art.join(' — ').slice(0, 300) || null;
      ctx.touch(k); S.imported++;
    }
    await ctx.checkpoint();
  }
  S.total = (S.seen || 0) + Q.length;
}
