// Musées et bibliothèques en accès ouvert : Metropolitan Museum, Art Institute of Chicago, Cleveland Museum of Art,
// Europeana (clé API), Smithsonian (clé API), Library of Congress. Chaque source reprend là où elle s’était arrêtée.
import { get } from '../lib/http.mjs';
import { record } from '../lib/schema.mjs';
import { first, list, joinL, strip } from '../lib/util.mjs';

const count = (S, o, r) => { if (o.op === 'add') { S.imported++; if (r.img && (r.img.pd || r.img.lic)) S.images++; } else if (o.op === 'merge') S.merged++; };
const licUrl = u => { u = String(u || '').toLowerCase();
  if (/publicdomain\/zero/.test(u)) return ['CC0', true]; if (/publicdomain\/mark/.test(u)) return ['PDM (domaine public)', true];
  if (/licenses\/by-sa/.test(u)) return ['CC BY-SA', false]; if (/licenses\/by\//.test(u)) return ['CC BY', false];
  if (/rightsstatements\.org\/vocab\/noc-/.test(u)) return ['Pas de droit d’auteur connu (rightsstatements.org)', true];
  return [u || 'droits non précisés', false]; };

/* ---------------- Metropolitan Museum of Art ---------------- */
export function mapMet(o) {
  if (!o || !o.objectID || !o.title) return null;
  const pd = !!o.isPublicDomain && !!(o.primaryImage || o.primaryImageSmall);
  return record({
    t: o.title, a: o.artistDisplayName ? [o.artistDisplayName + (o.artistDisplayBio ? ` (${o.artistDisplayBio})` : '')] : [], attrib: /attributed|workshop|follower|style of|circle of/i.test(o.artistPrefix || o.artistRole || ''),
    d: o.objectDate, y0: Number.isFinite(o.objectBeginDate) && (o.objectBeginDate || o.objectEndDate) ? o.objectBeginDate : null, y1: Number.isFinite(o.objectEndDate) && (o.objectBeginDate || o.objectEndDate) ? o.objectEndDate : null,
    dateUncertain: /ca\.|circa|\?|or |–|-/.test(o.objectDate || ''),
    civText: [o.culture, o.period, o.dynasty, o.reign].filter(Boolean).join(' · ') || null, pays: [o.country, o.region, o.city].filter(Boolean).join(', ') || null,
    scat: [o.classification, o.objectName].filter(Boolean).join(' — ') || null, catLabels: [o.classification, o.objectName, o.department, o.medium],
    mat: o.medium, dim: o.dimensions, inst: 'The Metropolitan Museum of Art, New York', inv: o.accessionNumber, hist: o.creditLine ? 'Acquisition : ' + o.creditLine : null,
    mvt: null, desc: null,
    img: pd ? { u: o.primaryImageSmall || o.primaryImage, th: o.primaryImageSmall || o.primaryImage, full: o.primaryImage || null, lic: 'CC0 (Met Open Access)', pd: true, page: o.objectURL } : null,
    src: { s: 'met', id: String(o.objectID), u: o.objectURL || `https://www.metmuseum.org/art/collection/search/${o.objectID}` },
    ext: { met: String(o.objectID), ...(o.objectWikidata_URL ? { wikidata: (o.objectWikidata_URL.match(/Q\d+/) || [])[0] } : {}) }
  });
}
export async function met(ctx) {
  const S = ctx.S, B = 'https://collectionapi.metmuseum.org/public/collection/v1';
  if (!S.ids) {
    const j = await get(`${B}/objects`, { src: 'met', timeout: 120000 });
    if (!j || !Array.isArray(j.objectIDs)) { S.errors++; return; }
    S.ids = 'meta/met-ids.json'; ctx.store.writeJSON(S.ids, j.objectIDs); S.total = j.objectIDs.length; S.cursor = 0;
  }
  const ids = ctx.store.readJSON(S.ids) || [];
  while (S.cursor < ids.length && Date.now() < ctx.until) {
    const id = ids[S.cursor]; const o = await get(`${B}/objects/${id}`, { src: 'met' });
    S.cursor++; S.seen++;
    if (o) { const r = mapMet(o); if (r) count(S, ctx.put(r), r); }
    if (S.cursor % 250 === 0) await ctx.checkpoint();
  }
  if (S.cursor >= ids.length) S.done = true;
}

/* ---------------- Art Institute of Chicago ---------------- */
const AICF = 'id,title,artist_title,artist_display,date_display,date_start,date_end,place_of_origin,medium_display,dimensions,classification_title,artwork_type_title,department_title,style_title,image_id,is_public_domain,credit_line,main_reference_number,provenance_text,description,short_description,inscriptions,exhibition_history';
export function mapAic(a, iiif) {
  if (!a || !a.id || !a.title) return null;
  const base = a.image_id ? `${iiif || 'https://www.artic.edu/iiif/2'}/${a.image_id}` : null;
  return record({
    t: a.title, a: a.artist_display ? [a.artist_display.replace(/\n/g, ', ')] : (a.artist_title ? [a.artist_title] : []),
    d: a.date_display, y0: a.date_start ?? null, y1: a.date_end ?? null, dateUncertain: /c\.|circa|\?/i.test(a.date_display || ''),
    pays: a.place_of_origin, civText: a.place_of_origin, mat: a.medium_display, dim: a.dimensions, scat: [a.artwork_type_title, a.classification_title].filter(Boolean).join(' — ') || null,
    catLabels: [a.artwork_type_title, a.classification_title, a.medium_display], mvt: a.style_title, inst: 'Art Institute of Chicago', inv: a.main_reference_number,
    hist: a.credit_line ? 'Acquisition : ' + a.credit_line : null, prov: a.provenance_text, desc: a.short_description || a.description,
    img: base && a.is_public_domain ? { u: `${base}/full/843,/0/default.jpg`, th: `${base}/full/400,/0/default.jpg`, full: `${base}/full/1686,/0/default.jpg`, iiif: base, lic: 'CC0 (Art Institute of Chicago)', pd: true, page: `https://www.artic.edu/artworks/${a.id}` } : null,
    src: { s: 'aic', id: String(a.id), u: `https://www.artic.edu/artworks/${a.id}` }, ext: { aic: String(a.id) }
  });
}
export async function aic(ctx) {
  const S = ctx.S; S.page ||= 1;
  while (!S.done && Date.now() < ctx.until) {
    const j = await get(`https://api.artic.edu/api/v1/artworks?page=${S.page}&limit=100&fields=${AICF}`, { src: 'aic', headers: { 'AIC-User-Agent': 'PantheonCatalogue (github.com/maxartigue-hub/Pantheon)' } });
    if (!j || !Array.isArray(j.data)) { S.errors++; break; }
    if (j.pagination) S.total = j.pagination.total ?? S.total;
    for (const a of j.data) { S.seen++; const r = mapAic(a, j.config && j.config.iiif_url); if (r) count(S, ctx.put(r), r); }
    if (!j.data.length || (j.pagination && S.page >= j.pagination.total_pages)) S.done = true; else S.page++;
    await ctx.checkpoint();
  }
}

/* ---------------- Cleveland Museum of Art ---------------- */
export function mapCma(o) {
  if (!o || !o.id || !o.title) return null;
  const im = o.images || {}, web = im.web || null, cc0 = String(o.share_license_status || '').toUpperCase() === 'CC0';
  return record({
    t: o.title, a: (o.creators || []).map(c => c.description).filter(Boolean), d: o.creation_date, y0: o.creation_date_earliest ?? null, y1: o.creation_date_latest ?? null,
    dateUncertain: /c\.|circa|\?/i.test(o.creation_date || ''), civText: joinL(o.culture), mat: o.technique, dim: o.measurements, scat: [o.type, o.department].filter(Boolean).join(' — ') || null,
    catLabels: [o.type, o.technique, o.department], inst: 'Cleveland Museum of Art', inv: o.accession_number,
    prov: (o.provenance || []).map(p => [p.description, p.date].filter(Boolean).join(', ')).filter(Boolean).join(' ; ') || null,
    hist: o.creditline ? 'Acquisition : ' + o.creditline : null, desc: o.wall_description || o.description || null, ctx: o.fun_fact || o.did_you_know || null,
    img: web && web.url && cc0 ? { u: web.url, th: web.url, full: (im.print && im.print.url) || (im.full && im.full.url) || web.url, w: +web.width || null, h: +web.height || null, lic: 'CC0 (Cleveland Museum of Art)', pd: true, page: o.url } : null,
    src: { s: 'cma', id: String(o.id), u: o.url || `https://www.clevelandart.org/art/${o.accession_number}` }, ext: { cma: String(o.id) }
  });
}
export async function cma(ctx) {
  const S = ctx.S; S.skip ||= 0;
  while (!S.done && Date.now() < ctx.until) {
    const j = await get(`https://openaccess-api.clevelandart.org/api/artworks/?skip=${S.skip}&limit=500`, { src: 'cma', timeout: 90000 });
    if (!j || !Array.isArray(j.data)) { S.errors++; break; }
    if (j.info && j.info.total != null) S.total = j.info.total;
    for (const o of j.data) { S.seen++; const r = mapCma(o); if (r) count(S, ctx.put(r), r); }
    S.skip += j.data.length; if (!j.data.length || (S.total != null && S.skip >= S.total)) S.done = true;
    await ctx.checkpoint();
  }
}

/* ---------------- Europeana (clé gratuite : EUROPEANA_KEY) ---------------- */
export function mapEuro(o) {
  if (!o || !o.id) return null;
  const [lic, pd] = licUrl(first(o.rights)), img = first(o.edmIsShownBy) || first(o.edmPreview);
  return record({
    t: first(o.title) || first(o.dcTitleLangAware && Object.values(o.dcTitleLangAware)[0]), a: list(o.dcCreator).slice(0, 4), d: first(o.year),
    desc: first(o.dcDescription), inst: first(o.dataProvider), pays: first(o.country), scat: first(o.dcType) || null, catLabels: list(o.dcType).concat(list(o.dcSubject)),
    lang: first(o.language),
    img: img ? { u: first(o.edmPreview) || img, th: first(o.edmPreview) || img, full: first(o.edmIsShownBy) || null, lic, pd, page: o.guid } : null,
    src: { s: 'europeana', id: o.id, u: o.guid || `https://www.europeana.eu/item${o.id}` }, ext: { europeana: o.id }
  });
}
export async function europeana(ctx) {
  const S = ctx.S, key = process.env.EUROPEANA_KEY || ctx.cfg.europeanaKey;
  if (!key) { S.note = 'clé EUROPEANA_KEY manquante : source en attente'; return; }
  S.cursor ||= '*';
  while (!S.done && Date.now() < ctx.until) {
    const j = await get(`https://api.europeana.eu/record/v2/search.json?wskey=${encodeURIComponent(key)}&query=${encodeURIComponent(ctx.cfg.europeanaQuery || '*')}&qf=TYPE:IMAGE&reusability=open&media=true&rows=100&profile=standard&cursor=${encodeURIComponent(S.cursor)}`, { src: 'europeana' });
    if (!j || j.success === false || !Array.isArray(j.items)) { S.errors++; break; }
    S.total = j.totalResults ?? S.total;
    for (const o of j.items) { S.seen++; const r = mapEuro(o); if (r) count(S, ctx.put(r), r); }
    if (!j.nextCursor || !j.items.length) S.done = true; else S.cursor = j.nextCursor;
    await ctx.checkpoint();
  }
}

/* ---------------- Smithsonian Open Access (clé api.data.gov : SI_KEY) ---------------- */
export function mapSi(o) {
  const c = o && o.content; if (!c) return null;
  const dn = c.descriptiveNonRepeating || {}, fr = c.freetext || {}, ix = c.indexedStructured || {};
  const media = ((dn.online_media || {}).media || []).find(m => m.type === 'Images' || /image/i.test(m.type || '')) || null;
  const cc0 = media && /cc0/i.test(String((media.usage || {}).access || (dn.metadata_usage || {}).access || ''));
  const lab = (arr, rx) => (arr || []).filter(x => !rx || rx.test(x.label || '')).map(x => x.content).filter(Boolean);
  return record({
    t: (dn.title && dn.title.content) || o.title, a: lab(fr.name).slice(0, 3), d: lab(fr.date)[0] || first(ix.date),
    civText: joinL(ix.culture) || joinL(ix.place), pays: joinL(ix.place), scat: joinL(ix.object_type), catLabels: list(ix.object_type),
    mat: joinL(lab(fr.physicalDescription, /medium|material/i)), dim: joinL(lab(fr.physicalDescription, /dimension/i)),
    inst: dn.data_source || o.unitCode || 'Smithsonian Institution', inv: lab(fr.identifier, /inventory|accession|id number|catalog/i)[0],
    hist: joinL(lab(fr.creditLine)), desc: joinL(lab(fr.notes).slice(0, 2), ' '),
    img: media && cc0 ? { u: media.content, th: media.thumbnail || media.content, full: ((media.resources || []).find(x => /high|full|tiff|jpeg/i.test(x.label || '')) || {}).url || media.content, lic: 'CC0 (Smithsonian Open Access)', pd: true, page: dn.record_link } : null,
    src: { s: 'si', id: String(o.id), u: dn.record_link || null }, ext: { si: String(o.id) }
  });
}
export async function si(ctx) {
  const S = ctx.S, key = process.env.SI_KEY || ctx.cfg.siKey;
  if (!key) { S.note = 'clé SI_KEY (api.data.gov) manquante : source en attente'; return; }
  S.start ||= 0;
  while (!S.done && Date.now() < ctx.until) {
    const j = await get(`https://api.si.edu/openaccess/api/v1.0/search?q=${encodeURIComponent(ctx.cfg.siQuery || 'online_media_type:"Images"')}&start=${S.start}&rows=100&api_key=${encodeURIComponent(key)}`, { src: 'si' });
    const rows = j && j.response && j.response.rows; if (!Array.isArray(rows)) { S.errors++; break; }
    S.total = j.response.rowCount ?? S.total;
    for (const o of rows) { S.seen++; const r = mapSi(o); if (r) count(S, ctx.put(r), r); }
    S.start += rows.length; if (!rows.length || (S.total != null && S.start >= S.total)) S.done = true;
    await ctx.checkpoint();
  }
}

/* ---------------- Library of Congress (photographies, estampes, dessins) ---------------- */
export function mapLoc(o) {
  if (!o || !o.id || !o.title) return null;
  const imgs = list(o.image_url), big = imgs.length ? imgs[imgs.length - 1].split('#')[0] : null, small = imgs.length ? imgs[0].split('#')[0] : null;
  const r = record({
    t: o.title, a: list(o.contributor || o.contributor_names).slice(0, 3), d: o.date, desc: joinL(o.description, ' '),
    scat: joinL(o.original_format), catLabels: list(o.original_format).concat(list(o.subject)), pays: joinL(o.location), inst: 'Library of Congress',
    img: big ? { u: big, th: small || big, full: big, lic: 'Library of Congress — droits à vérifier sur la notice', pd: false, page: o.url || o.id } : null,
    src: { s: 'loc', id: String(o.id).replace(/^https?:\/\/www\.loc\.gov\//, ''), u: o.url || o.id }, ext: { loc: String(o.id).replace(/^https?:\/\/www\.loc\.gov\//, '') }
  });
  if (r.img && r.y1 != null && r.y1 < 1926) { r.img.pd = true; r.img.lic = 'Domaine public présumé aux États-Unis (publication antérieure à 1926 — à confirmer)'; (r.inc ||= []).push('droits'); }
  return r;
}
export async function loc(ctx) {
  const S = ctx.S; S.page ||= 1;
  while (!S.done && Date.now() < ctx.until) {
    const j = await get(`https://www.loc.gov/photos/?fo=json&c=100&sp=${S.page}&at=results,pagination`, { src: 'loc' });
    if (!j || !Array.isArray(j.results)) { S.errors++; break; }
    if (j.pagination) S.total = j.pagination.of ?? j.pagination.total ?? S.total;
    for (const o of j.results) { S.seen++; const r = mapLoc(o); if (r) count(S, ctx.put(r), r); }
    if (!j.results.length || !(j.pagination && j.pagination.next)) S.done = true; else S.page++;
    await ctx.checkpoint();
  }
}
