// Internet Archive — source prioritaire.
// 1. Découverte des collections liées aux musées, à l’art, à l’archéologie, à la photographie… (API « scrape », pagination par curseur)
// 2. Récolte de toutes les images de chaque collection découverte, plus une requête transversale par sujets artistiques
// 3. Repérage des ouvrages numérisés utiles (catalogues de musées, de ventes, catalogues raisonnés) : listés pour analyse, pas encore dépouillés
// 4. Enrichissement : fichier image en meilleure résolution via l’API « metadata » (dans la limite du temps)
import { get, logError } from '../lib/http.mjs';
import { record } from '../lib/schema.mjs';
import { first, list, joinL, strip, years } from '../lib/util.mjs';

const SCRAPE = 'https://archive.org/services/search/v1/scrape';
const F_ITEM = 'identifier,title,creator,date,year,subject,description,licenseurl,rights,collection,language,coverage,publisher,source,contributor,mediatype';
const COLQ = 'mediatype:collection AND (subject:(museum OR museums OR musée OR museo OR "art" OR "fine arts" OR painting OR sculpture OR "art history" OR archaeology OR antiquities OR numismatics OR coins OR ethnography OR "decorative arts" OR "photograph collections" OR photographs OR prints OR engravings OR manuscripts OR "illuminated manuscripts" OR textiles OR ceramics OR "cultural heritage" OR "historical artifacts") OR title:(museum OR musée OR museo OR museum\'s OR gallery OR galerie OR "art collection" OR archaeology OR antiquities))';
const ARTQ = 'mediatype:image AND subject:(painting OR paintings OR sculpture OR drawing OR drawings OR engraving OR etching OR lithograph OR woodcut OR "ukiyo-e" OR fresco OR mosaic OR manuscript OR "illuminated manuscript" OR tapestry OR textile OR ceramics OR porcelain OR pottery OR jewelry OR goldsmith OR coin OR medal OR armor OR "musical instrument" OR "scientific instrument" OR antiquities OR archaeology OR artifact OR "decorative arts" OR furniture OR icon OR mask OR "historic photograph")';
const DOCQ = 'mediatype:texts AND subject:("exhibition catalogs" OR "art catalogs" OR "auction catalogs" OR "sale catalogs" OR "catalogues raisonnés" OR "catalogue raisonné" OR "museum catalogs" OR "art -- catalogs" OR "art -- private collections" OR "painting -- catalogs" OR "sculpture -- catalogs" OR "antiquities -- catalogs")';

export function lic(m) {
  const u = String(first(m.licenseurl) || '').toLowerCase(), r = String(joinL(m.rights) || '');
  if (/publicdomain\/zero/.test(u)) return { lic: 'CC0', pd: true };
  if (/publicdomain\/mark/.test(u)) return { lic: 'PDM (domaine public)', pd: true };
  if (/licenses\/by-sa\//.test(u)) return { lic: 'CC BY-SA', pd: false };
  if (/licenses\/by\//.test(u)) return { lic: 'CC BY', pd: false };
  if (/licenses\/by-nc|licenses\/by-nd/.test(u)) return { lic: 'Creative Commons (non commerciale ou sans modification)', pd: false, nc: true };
  if (/no known (copyright )?restrictions|public domain|domaine public|cc0/i.test(r)) return { lic: 'Domaine public (déclaré par la source)', pd: true };
  return { lic: r ? strip(r, 160) : 'droits non précisés', pd: false };
}
const TWO_D = new Set(['peinture', 'dessin', 'estampe', 'manuscrit', 'carte', 'affiche', 'livre', 'photographie', 'mosaique']);
export function mapItem(m, col) {
  const id = m.identifier; if (!id) return null;
  const L = lic(m), yy = years(first(m.date) || first(m.year));
  const rec = record({
    t: first(m.title), a: list(m.creator).slice(0, 6), d: first(m.date) || first(m.year), y0: yy?.y0, y1: yy?.y1, dateUncertain: yy && !yy.certain,
    desc: joinL(m.description, ' '), scat: joinL(list(m.subject).slice(0, 8)), catLabels: list(m.subject), civText: joinL(m.coverage),
    coll: col ? col.title || col.id : joinL(m.collection), lang: first(m.language),
    img: { th: `https://archive.org/services/img/${id}`, u: `https://archive.org/services/img/${id}`, lic: L.lic, pd: L.pd, page: `https://archive.org/details/${id}` },
    src: { s: 'ia', id, u: `https://archive.org/details/${id}`, col: col ? col.id : null },
    ext: { ia: id }
  });
  // reproduction d’une œuvre en deux dimensions antérieure à 1880 : domaine public présumé (signalé comme tel)
  if (rec.img && !rec.img.pd && !L.nc && rec.y1 != null && rec.y1 < 1880 && TWO_D.has(rec.c)) { rec.img.pd = true; rec.img.lic = 'Domaine public présumé (œuvre antérieure à 1880 — à confirmer)'; (rec.inc ||= []).push('droits'); }
  return rec;
}
async function scrape(q, fields, cursor, ctx) {
  const u = `${SCRAPE}?fields=${encodeURIComponent(fields)}&q=${encodeURIComponent(q)}&count=${ctx.cfg.iaCount || 1000}${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`;
  return get(u, { src: 'ia', timeout: 90000 });
}
export default async function ia(ctx) {
  const S = ctx.S, cfg = ctx.cfg;
  S.phase ||= 'collections'; S.cols ||= []; S.enrichQ ||= []; S.docs ||= 0; S.docCursor ||= null; S.colsTotal ||= null;
  const left = () => Date.now() < ctx.until;
  // 1. collections
  while (S.phase === 'collections' && left()) {
    const j = await scrape(COLQ, 'identifier,title,item_count,subject', S.colCursor, ctx);
    if (!j) { S.errors++; break; }
    if (j.total != null) S.colsTotal = j.total;
    for (const c of j.items || []) if (c.identifier && !S.cols.some(x => x.id === c.identifier)) S.cols.push({ id: c.identifier, title: first(c.title) || c.identifier, n: +c.item_count || null, cursor: null, done: false, seen: 0 });
    S.colCursor = j.cursor || null; ctx.log(`IA : ${S.cols.length} collections repérées`);
    if (!j.cursor) { S.phase = 'items'; for (const c of cfg.iaSeedCollections || []) if (!S.cols.some(x => x.id === c)) S.cols.unshift({ id: c, title: c, cursor: null, done: false, seen: 0 }); S.cols.push({ id: '_art', title: 'Recherche transversale (sujets artistiques)', q: ARTQ, cursor: null, done: false, seen: 0 }); }
    await ctx.checkpoint();
  }
  // 2. images, collection par collection
  for (const col of S.cols) {
    if (col.done || !left()) continue;
    const q = col.q || `collection:"${col.id}" AND mediatype:image`;
    while (left()) {
      const j = await scrape(q, F_ITEM, col.cursor, ctx);
      if (!j) { S.errors++; col.fail = (col.fail || 0) + 1; if (col.fail >= 3) { col.done = true; logError('ia', `collection abandonnée après 3 échecs : ${col.id}`); } break; }
      if (j.total != null) col.total = j.total;
      for (const m of j.items || []) { S.seen++; col.seen++; const r = mapItem(m, col); if (!r) continue; const o = ctx.put(r); if (o.op === 'add') { S.imported++; if (r.img && r.img.pd) S.images++; if (S.enrichQ.length < 200000) S.enrichQ.push(o.k); } else if (o.op === 'merge') S.merged++; }
      col.cursor = j.cursor || null;
      if (!j.cursor) { col.done = true; break; }
      await ctx.checkpoint();
    }
    await ctx.checkpoint();
  }
  S.total = S.cols.reduce((n, c) => n + (c.total || 0), 0) || null;
  if (S.cols.length && S.cols.every(c => c.done) && S.phase === 'items') S.phase = 'docs';
  // 3. ouvrages numérisés à dépouiller (catalogues) : simplement repérés
  while ((S.phase === 'docs' || S.cols.every(c => c.done)) && !S.docsDone && left()) {
    const j = await scrape(DOCQ, 'identifier,title,creator,date,subject,collection,language', S.docCursor, ctx);
    if (!j) { S.errors++; break; }
    ctx.doc((j.items || []).map(m => ({ id: m.identifier, t: first(m.title), a: joinL(m.creator), d: first(m.date), lang: first(m.language), u: `https://archive.org/details/${m.identifier}` })));
    S.docs += (j.items || []).length; S.docsTotal = j.total ?? S.docsTotal;
    S.docCursor = j.cursor || null; if (!j.cursor) S.docsDone = true;
    await ctx.checkpoint();
  }
  // 4. image en meilleure résolution (API metadata), pour les fiches qui n’ont qu’une vignette
  S.enrich ||= 0;
  const max = cfg.iaEnrichPerRun ?? 1500; let n = 0;
  while (S.enrichQ.length && left() && n < max) {
    const k = S.enrichQ.shift(), r = ctx.get(k), id = r?.ext?.ia; if (!r || !id || !r.img || r.img.full) continue; n++;
    const j = await get(`https://archive.org/metadata/${encodeURIComponent(id)}`, { src: 'ia' });
    if (!j || !Array.isArray(j.files)) continue;
    const imgs = j.files.filter(f => /\.(jpe?g|png)$/i.test(f.name || '') && !/__ia_thumb|_thumb\.|_itemimage/i.test(f.name));
    const best = imgs.filter(f => f.source === 'original').sort((a, b) => (+b.width || +b.size || 0) - (+a.width || +a.size || 0))[0] || imgs.sort((a, b) => (+b.size || 0) - (+a.size || 0))[0];
    if (best) { r.img.full = `https://archive.org/download/${encodeURIComponent(id)}/${encodeURIComponent(best.name)}`; if (+best.size) r.img.sz = +best.size; if (+best.width) { r.img.w = +best.width; r.img.h = +best.height || null; } ctx.touch(k); S.enrich++; }
    if (n % 200 === 0) await ctx.checkpoint();
  }
  ctx.log(`IA : ${S.imported} fiches importées au total, ${S.cols.filter(c => c.done).length}/${S.cols.length} collections terminées, ${S.docs} ouvrages repérés`);
}
