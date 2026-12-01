// Autres collections ouvertes sans clé : Rijksmuseum (OAI-PMH, EDM), Victoria and Albert Museum (API v2), SMK – Statens Museum for Kunst (API v1).
import { get } from '../lib/http.mjs';
import { record } from '../lib/schema.mjs';
import { strip, first, list } from '../lib/util.mjs';

const ent = s => String(s ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&');
const yr = v => { const m = String(v ?? '').match(/-?\d{1,4}/); const n = m ? +m[0] : NaN; return Number.isFinite(n) && n !== 0 && Math.abs(n) < 2100 ? n : null; };
const freeLic = u => /publicdomain\/(zero|mark)/.test(u || '') ? { lic: /zero/.test(u) ? 'CC0' : 'PDM (domaine public)', pd: true } : /licenses\/by(-sa)?\//.test(u || '') ? { lic: /by-sa/.test(u) ? 'CC BY-SA' : 'CC BY', pd: false } : { lic: u ? 'Droits : ' + u : 'droits non précisés', pd: false };

// ---------------------------------------------------------------- Rijksmuseum : moissonnage OAI-PMH au format EDM (50 fiches par page, jetons sans expiration)
/** une fiche EDM (rdf:RDF) → champs bruts ; les références (créateur, type, matériau) sont résolues par leur libellé dans le même document */
export function parseEdm(xml) {
  const L = {};
  for (const m of xml.matchAll(/<([\w:]+)\s+rdf:about="([^"]+)"[^>]*>([\s\S]*?)<\/\1>/g)) {
    const labs = [...m[3].matchAll(/<skos:prefLabel(?:\s+xml:lang="([\w-]+)")?[^>]*>([^<]+)<\/skos:prefLabel>/g)].map(x => ({ l: x[1] || '', v: ent(x[2]).trim() }));
    if (labs.length) L[m[2]] = (labs.find(x => x.l === 'en') || labs.find(x => x.l === 'nl') || labs[0]).v;
  }
  const cho = (xml.match(/<edm:ProvidedCHO\b[\s\S]*?<\/edm:ProvidedCHO>/) || [''])[0];
  const lit = (tag, x = cho) => [...x.matchAll(new RegExp(`<${tag}(?:\\s+xml:lang="([\\w-]+)")?(?:\\s[^>]*)?>([^<]*)</${tag}>`, 'g'))].map(m => ({ l: m[1] || '', v: ent(m[2]).trim() })).filter(m => m.v);
  const res = (tag, x = cho) => [...x.matchAll(new RegExp(`<${tag}\\s+rdf:resource="([^"]+)"\\s*/>`, 'g'))].map(m => m[1]);
  const pick = a => (a.find(x => x.l === 'en') || a.find(x => x.l === 'nl') || a[0] || {}).v || null;
  const agg = (xml.match(/<ore:Aggregation\b[\s\S]*?<\/ore:Aggregation>/) || [''])[0];
  const about = (tag) => (agg.match(new RegExp(`<${tag}>\\s*<edm:WebResource\\s+rdf:about="([^"]+)"`)) || agg.match(new RegExp(`<${tag}\\s+rdf:resource="([^"]+)"`)) || [])[1] || null;
  return {
    title: pick(lit('dc:title')), id: pick(lit('dc:identifier')), creators: [...lit('dc:creator').map(x => x.v), ...res('dc:creator').map(u => L[u]).filter(Boolean)],
    date: pick(lit('dcterms:created')) || pick(lit('dc:date')), types: [...lit('dc:type').map(x => x.v), ...res('dc:type').map(u => L[u]).filter(Boolean)],
    medium: [...lit('dcterms:medium').map(x => x.v), ...res('dcterms:medium').map(u => L[u]).filter(Boolean)], extent: lit('dcterms:extent').map(x => x.v).join(' ; ') || null,
    desc: pick(lit('dc:description')), places: res('dcterms:spatial').map(u => L[u]).filter(Boolean),
    shownBy: about('edm:isShownBy'), object: about('edm:object'), shownAt: about('edm:isShownAt'), rights: res('edm:rights', agg)[0] || res('dc:rights')[0] || null
  };
}
export async function rijks(ctx) {
  const S = ctx.S, left = () => Date.now() < ctx.until;
  if (S.done) { S.note = 'moisson terminée (relancée dans 30 jours)'; if (Date.now() - Date.parse(S.last || 0) < 30 * 864e5) return; S.done = false; S.token = null; }
  while (left()) {
    const u = S.token ? `https://data.rijksmuseum.nl/oai?verb=ListRecords&resumptionToken=${encodeURIComponent(S.token)}` : 'https://data.rijksmuseum.nl/oai?verb=ListRecords&metadataPrefix=edm';
    const x = await get(u, { src: 'rijks', json: false, timeout: 90000 });
    if (!x) { S.errors++; break; }
    for (const rec of x.split(/<record>/).slice(1)) {
      const id = ((rec.match(/<identifier>([^<]+)<\/identifier>/) || [])[1] || '').split('/').pop(); if (!id || /status="deleted"/.test(rec)) continue;
      S.seen++;
      const e = parseEdm(rec), L = freeLic(e.rights), im = e.shownBy || e.object;
      const iiif = im && (im.match(/^(https:\/\/iiif\.micr\.io\/[^/]+)\//) || [])[1];
      const r = record({
        t: e.title, a: e.creators, d: e.date, dateUncertain: /\b(c\.|ca\.?|circa|or)\b/i.test(e.date || ''), catLabels: [...e.types, ...e.medium], scat: e.types[0] || null,
        mat: e.medium.join(', ') || null, dim: e.extent, desc: e.desc, pays: e.places.join(', ') || null, inst: 'Rijksmuseum, Amsterdam', inv: e.id,
        img: im ? (iiif ? { iiif, ...L, att: 'Rijksmuseum' } : { u: im, ...L, att: 'Rijksmuseum' }) : null,
        src: { s: 'rijks', id, u: e.shownAt || `https://id.rijksmuseum.nl/${id}` }, ext: { rijks: e.id || id }
      });
      const o = ctx.put(r); if (o.op === 'add') { S.imported++; if (r.img && L.pd) S.images++; } else if (o.op === 'merge') S.merged++;
    }
    const tk = x.match(/<resumptionToken[^>]*completeListSize="(\d+)"[^>]*>([^<]*)<\/resumptionToken>/) || x.match(/<resumptionToken[^>]*>([^<]*)<\/resumptionToken>/);
    if (tk && tk.length === 3) S.total = +tk[1];
    const token = tk ? tk[tk.length - 1].trim() : '';
    if (!token) { S.done = true; S.token = null; break; }
    S.token = token; await ctx.checkpoint();
  }
}

// ---------------------------------------------------------------- Victoria and Albert Museum : API v2 par tranches d’années (au plus ~10 000 résultats par requête)
export async function vam(ctx) {
  const S = ctx.S, left = () => Date.now() < ctx.until;
  if (!S.slices) { S.slices = []; for (let y = -3000; y < 2030; y += y < 1000 ? 500 : y < 1500 ? 50 : 10) S.slices.push({ a: y, b: y + (y < 1000 ? 499 : y < 1500 ? 49 : 9), page: 1 }); }
  for (const sl of S.slices) {
    if (sl.done || !left()) continue;
    while (left()) {
      const j = await get(`https://api.vam.ac.uk/v2/objects/search?page_size=100&page=${sl.page}&year_made_from=${sl.a}&year_made_to=${sl.b}&response_format=json`, { src: 'vam', timeout: 60000 });
      if (!j || !j.info) { S.errors++; sl.fail = (sl.fail || 0) + 1; if (sl.fail >= 3) sl.done = 'erreur'; break; }
      const n = +j.info.record_count || 0;
      if (sl.page === 1 && n > 9900 && sl.b > sl.a) {                       // tranche trop grosse : on la coupe en deux
        const mid = Math.floor((sl.a + sl.b) / 2); S.slices.push({ a: sl.a, b: mid, page: 1 }, { a: mid + 1, b: sl.b, page: 1 }); sl.done = 'coupée'; break;
      }
      sl.n = n;
      for (const o of j.records || []) {
        S.seen++;
        const im = o._images || {}, base = im._iiif_image_base_url ? String(im._iiif_image_base_url).replace(/\/$/, '') : null;
        const r = record({
          t: o._primaryTitle || o.objectType, a: o._primaryMaker && o._primaryMaker.name && !/^unknown$/i.test(o._primaryMaker.name) ? [o._primaryMaker.name] : [],
          attrib: /attributed|workshop|style|after|circle/i.test(o._primaryMaker?.association || ''), d: o._primaryDate, catLabels: [o.objectType], scat: o.objectType,
          pays: o._primaryPlace, inst: 'Victoria and Albert Museum, Londres', inv: o.accessionNumber,
          img: base ? { iiif: base, lic: '© Victoria and Albert Museum, London (réutilisation encadrée : lien seulement)' } : null,
          src: { s: 'vam', id: o.systemNumber, u: `https://collections.vam.ac.uk/item/${o.systemNumber}/` }, ext: { vam: o.systemNumber }
        });
        const p = ctx.put(r); if (p.op === 'add') S.imported++; else if (p.op === 'merge') S.merged++;
      }
      if (sl.page >= (+j.info.pages || 1) || !(j.records || []).length || sl.page * 100 >= 10000) { sl.done = true; break; }
      sl.page++; await ctx.checkpoint();
    }
  }
  S.total = S.slices.filter(s => s.n != null && s.done !== 'coupée').reduce((t, s) => t + s.n, 0) || null;
  if (S.slices.every(s => s.done)) S.done = true;
}

// ---------------------------------------------------------------- SMK – Statens Museum for Kunst (Copenhague) : API v1, images des œuvres du domaine public libres
export async function smk(ctx) {
  const S = ctx.S, left = () => Date.now() < ctx.until;
  S.offset ||= 0;
  while (!S.done && left()) {
    const j = await get(`https://api.smk.dk/api/v1/art/search/?keys=*&offset=${S.offset}&rows=1000&lang=en`, { src: 'smk', timeout: 90000 });
    if (!j || !Array.isArray(j.items)) { S.errors++; break; }
    if (j.found != null) S.total = +j.found;
    for (const o of j.items) {
      S.seen++;
      const t = (o.titles || []).find(x => /en/i.test(x.language || '')) || (o.titles || [])[0] || {};
      const pd = o.public_domain === true, pdte = (o.production_date || [])[0] || {};
      const iiif = o.image_iiif_id ? String(o.image_iiif_id).replace(/\/$/, '') : null;
      const r = record({
        t: t.title, a: (o.production || []).map(p => p.creator).filter(c => c && !/^(ubekendt|unknown)$/i.test(c)),
        d: pdte.period || null, y0: yr(pdte.start), y1: yr(pdte.end), catLabels: [...(o.object_names || []).map(x => x.name), ...list(o.techniques)], scat: first((o.object_names || []).map(x => x.name)),
        mat: list(o.techniques).join(', ') || list(o.materials).join(', ') || null, dim: (o.dimensions || []).map(d => `${d.type || ''} ${d.value || ''} ${d.unit || ''}`.trim()).join(' ; ') || null,
        inst: 'Statens Museum for Kunst, Copenhague', inv: o.object_number, coll: o.credit_line ? strip(list(o.credit_line).join(' '), 200) : null,
        img: o.has_image && (iiif || o.image_thumbnail) ? { ...(iiif ? { iiif } : { u: o.image_native || o.image_thumbnail, th: o.image_thumbnail }), w: +o.image_width || null, h: +o.image_height || null, lic: pd ? 'Domaine public (SMK Open)' : 'Droits réservés (œuvre protégée)', pd } : null,
        src: { s: 'smk', id: o.object_number, u: o.frontend_url || `https://open.smk.dk/artwork/image/${String(o.object_number || '').toLowerCase()}` }, ext: { smk: o.object_number }
      });
      const p = ctx.put(r); if (p.op === 'add') { S.imported++; if (pd && r.img) S.images++; } else if (p.op === 'merge') S.merged++;
    }
    S.offset += j.items.length;
    if (!j.items.length || (S.total && S.offset >= S.total)) S.done = true;
    await ctx.checkpoint();
  }
}
