// Jeux de données complets publiés par les musées et bibliothèques (fichiers CSV / JSON en accès ouvert sur GitHub).
// Beaucoup plus rapides que les API : des centaines de milliers de fiches en quelques minutes, sans limite de requêtes.
// Les fichiers sont téléchargés à part (voir dumps-fetch.mjs) dans un dossier `dumps/` ; chaque source lit le sien,
// reprend à la ligne où elle s’était arrêtée, et se met à jour quand le fichier publié change.
import fs from 'node:fs';
import path from 'node:path';
import { record } from '../lib/schema.mjs';
import { csvObjects, ndjson, sig } from '../lib/csv.mjs';
import { strip, list } from '../lib/util.mjs';

/** dépôts publics : nom du dossier, dépôt GitHub, fichiers utilisés, fichiers stockés avec Git LFS */
export const DUMPS = {
  nga: { repo: 'NationalGalleryOfArt/opendata', files: ['data/objects.csv', 'data/published_images.csv', 'data/constituents.csv', 'data/objects_constituents.csv', 'data/objects_terms.csv'], lfs: false, label: 'National Gallery of Art (Washington)' },
  met: { repo: 'metmuseum/openaccess', files: ['MetObjects.csv'], lfs: true, label: 'Metropolitan Museum of Art (jeu complet)' },
  moma: { repo: 'MuseumofModernArt/collection', files: ['Artworks.csv'], lfs: true, label: 'Museum of Modern Art (New York)' },
  aicd: { repo: 'art-institute-of-chicago/api-data', files: ['getting-started/allArtworks.jsonl'], lfs: false, label: 'Art Institute of Chicago (liste complète)' },
  walters: { repo: 'WaltersArtMuseum/api-thewalters-org', files: ['art.csv', 'media.csv', 'creators.csv'], lfs: false, label: 'Walters Art Museum (Baltimore)' },
  tate: { repo: 'tategallery/collection', files: ['artwork_data.csv'], lfs: false, label: 'Tate (Royaume-Uni)' },
  joconde: { url: 'https://data.culture.gouv.fr/api/explore/v2.1/catalog/datasets/base-joconde-extrait/exports/jsonl', files: ['joconde.jsonl'], label: 'Base Joconde — collections des musées de France (POP)' },
  nypl: { repo: 'NYPL-publicdomain/data-and-utilities', files: ['items/pd_items_1.ndjson', 'items/pd_items_2.ndjson', 'items/pd_items_3.ndjson', 'items/pd_items_4.ndjson'], lfs: false, label: 'New York Public Library (domaine public)' },
};

const yr = v => { if (v == null || v === '') return null; const n = Math.round(+v); return Number.isFinite(n) && n !== 0 && Math.abs(n) < 2100 ? n : null; };
const unsure = t => /\b(c\.|ca\.?|circa|about|probably|vers|\?|after|before|or later|or earlier)/i.test(String(t || ''));
const attrib = t => /\b(attributed|attribu|follower|circle of|workshop|atelier|school of|style of|manner of|after |copy after|imitator|entourage)/i.test(String(t || ''));
/** « Nom, Prénom (1588-1664) » → « Prénom Nom » ; un nom plus complexe reste tel quel */
function person(n) {
  let s = String(n || '').replace(/\s*\((?:[^()]*\d{3,4}[^()]*|active[^()]*|fl\.[^()]*)\)\s*$/i, '').replace(/,\s*(?:\d{3,4}\??-?(?:\d{3,4})?\??|active.*|fl\..*|b\. \d+|d\. \d+)\.?$/i, '').trim();
  const m = s.match(/^([^,]+),\s*([^,]+)$/); if (m && !/\b(inc|ltd|co|company|and|&|publisher|photographer)\b/i.test(s)) s = m[2] + ' ' + m[1];
  return strip(s, 160);
}

/** boucle commune : lecture en flux, reprise à la ligne, mise à jour quand le fichier change */
async function each(ctx, name, files, iter, map) {
  const S = ctx.S, ff = files.map(f => path.join(ctx.cfg.dumps, name, f));
  const miss = ff.filter(f => !fs.existsSync(f) || fs.statSync(f).size < 200);
  if (miss.length && S.done) { S.note = 'à jour (jeu de données lu lors d’un passage précédent ; nouvelle lecture chaque semaine)'; return true; }
  if (miss.length) { S.note = 'jeu de données absent ou non téléchargé (' + miss.map(f => path.basename(f)).join(', ') + ')'; return false; }
  const g = sig(...ff);
  if (S.done && S.sig === g) { S.note = 'à jour'; return true; }
  if (S.sig && S.sig !== g) { S.cursor = 0; S.done = false; S.mode = 'mise à jour'; }
  S.sig = g; S.note = null;
  const from = S.cursor || 0; let i = 0, n0 = S.imported;
  for await (const row of iter(ff)) {
    if (i++ < from) continue;
    S.seen++;
    let r = null; try { r = map(row); } catch (e) { S.errors++; (ctx.store.state.lastErrors ||= []).push({ t: new Date().toISOString(), src: name, msg: 'ligne ' + i + ' : ' + e.message }); }
    if (r) { const o = ctx.put(r); if (o.op === 'add') S.imported++; else if (o.op === 'merge') S.merged++; else if (o.op === 'update') S.updated = (S.updated || 0) + 1; if (r.img && o.op !== 'skip') S.images++; }
    if (i % 2000 === 0) { S.cursor = i; await ctx.checkpoint(); if (Date.now() > ctx.until) { S.note = `interrompu à la ligne ${i} : reprise au prochain passage`; return false; } }
  }
  S.cursor = 0; S.total = i; S.done = true; S.mode = null; S.lastImport = new Date().toISOString();
  ctx.log(`${name} : ${i} lignes lues, ${S.imported - n0} nouvelles fiches`);
  return true;
}
const csvIter = f => async function* (ff) { yield* csvObjects(ff[f]); };

// ---------------------------------------------------------------- National Gallery of Art (CC0, images IIIF en accès ouvert)
export async function nga(ctx) {
  const S = ctx.S, base = path.join(ctx.cfg.dumps, 'nga', 'data');
  if (!fs.existsSync(path.join(base, 'objects.csv'))) { S.note = S.done ? 'à jour (nouvelle lecture chaque semaine)' : 'jeu de données absent (dumps/nga)'; return; }
  // tables auxiliaires en mémoire (quelques dizaines de Mo)
  const C = new Map(); for await (const c of csvObjects(path.join(base, 'constituents.csv'))) C.set(c.constituentid, c);
  const OC = new Map(); for await (const x of csvObjects(path.join(base, 'objects_constituents.csv'))) { (OC.get(x.objectid) || OC.set(x.objectid, []).get(x.objectid)).push(x); }
  const IM = new Map(); for await (const m of csvObjects(path.join(base, 'published_images.csv'))) {
    if (m.viewtype !== 'primary') continue; const o = IM.get(m.depictstmsobjectid); if (!o || (+m.sequence || 0) < (+o.sequence || 0)) IM.set(m.depictstmsobjectid, m);
  }
  const T = new Map(); for await (const t of csvObjects(path.join(base, 'objects_terms.csv'))) {
    if (!['School', 'Style', 'Place Executed'].includes(t.termtype)) continue; const o = T.get(t.objectid) || T.set(t.objectid, {}).get(t.objectid); (o[t.termtype] ||= []).push(t.term);
  }
  await each(ctx, 'nga', ['data/objects.csv'], csvIter(0), o => {
    if (o.isvirtual === '1') return null;
    const ppl = (OC.get(o.objectid) || []).sort((a, b) => (+a.displayorder || 0) - (+b.displayorder || 0));
    const art = ppl.filter(x => x.roletype === 'artist' && /^(artist|painter|sculptor|author|maker)$/i.test(x.role || 'artist')).map(x => C.get(x.constituentid)).filter(Boolean);
    const owners = ppl.filter(x => x.roletype === 'owner').map(x => { const c = C.get(x.constituentid); return c ? (c.forwarddisplayname || c.preferreddisplayname) + (x.displaydate ? ' (' + x.displaydate + ')' : '') : null; }).filter(Boolean);
    const m = IM.get(o.objectid), t = T.get(o.objectid) || {};
    const img = m ? {
      u: m.iiifurl + '/full/!960,960/0/default.jpg', th: m.iiifurl + '/full/!400,400/0/default.jpg', full: m.iiifurl + '/full/max/0/default.jpg', iiif: m.iiifurl,
      w: +m.width || null, h: +m.height || null, lic: m.openaccess === '1' ? 'CC0 (accès ouvert de la National Gallery of Art)' : 'Droits réservés (image non publiée en accès ouvert)', att: 'Courtesy National Gallery of Art, Washington', alt: strip(m.assistivetext, 300)
    } : null;
    return record({
      t: o.title, d: o.displaydate, y0: yr(o.beginyear), y1: yr(o.endyear), dateUncertain: unsure(o.displaydate),
      a: art.length ? art.map(c => c.forwarddisplayname || c.preferreddisplayname) : (o.attribution ? [o.attribution] : []), attrib: attrib(o.attribution),
      catLabels: [o.classification, o.subclassification, o.visualbrowserclassification], scat: [o.classification, o.subclassification].filter(Boolean).join(' — '),
      mat: o.medium, dim: o.dimensions, prov: o.provenancetext, hist: owners.length ? owners.join(' ; ') : null,
      ecole: list(t.School).join(', ') || null, mvt: list(t.Style).join(', ') || null, pays: list(t['Place Executed']).join(', ') || null,
      civText: list(t.School).join(' '), desc: o.inscription ? 'Inscription : ' + o.inscription : null,
      inst: 'National Gallery of Art, Washington', inv: o.accessionnum, coll: o.creditline, img,
      src: { s: 'nga', id: o.objectid, u: `https://www.nga.gov/collection/art-object-page.${o.objectid}.html` },
      ext: o.wikidataid ? { wikidata: o.wikidataid, nga: o.objectid } : { nga: o.objectid }
    });
  });
}

// ---------------------------------------------------------------- Metropolitan Museum of Art (CC0 ; images ajoutées ensuite par l’API)
export async function metDump(ctx) {
  await each(ctx, 'met', ['MetObjects.csv'], csvIter(0), o => {
    const id = o['Object ID']; if (!id) return null;
    const names = list((o['Artist Display Name'] || '').split('|')), roles = list((o['Artist Role'] || '').split('|'));
    const wd = (o['Object Wikidata URL'] || '').match(/Q\d+/);
    return record({
      t: o.Title || o['Object Name'], d: o['Object Date'], y0: yr(o['Object Begin Date']), y1: yr(o['Object End Date']), dateUncertain: unsure(o['Object Date']),
      a: names.filter((n, i) => !roles[i] || /artist|maker|painter|sculptor|designer|engraver|photographer|potter|goldsmith|silversmith/i.test(roles[i])),
      attrib: /attributed|workshop|circle|follower|style of/i.test(o['Artist Prefix'] || ''),
      catLabels: [o.Classification, o['Object Name'], o.Medium], scat: o['Object Name'], mat: o.Medium, dim: o.Dimensions,
      civText: [o.Culture, o.Period, o.Dynasty].filter(Boolean).join(' '), ctx: [o.Period, o.Dynasty, o.Reign].filter(Boolean).join(' ; ') || null,
      pays: [o.City, o.State, o.Country, o.Region].filter(Boolean).join(', ') || null, inst: 'Metropolitan Museum of Art, New York', inv: o['Object Number'], coll: o['Credit Line'],
      img: null, src: { s: 'met', id: String(id), u: o['Link Resource'] || `https://www.metmuseum.org/art/collection/search/${id}` },
      ext: wd ? { wikidata: wd[0], met: String(id) } : { met: String(id) }
    });
  });
}

// ---------------------------------------------------------------- MoMA (données CC0 ; images protégées : lien seulement)
export async function moma(ctx) {
  await each(ctx, 'moma', ['Artworks.csv'], csvIter(0), o => {
    if (!o.ObjectID) return null;
    return record({
      t: o.Title, d: o.Date, dateUncertain: unsure(o.Date), a: (() => { const n = (o.ConstituentID || '').split(',').length, p = (o.Artist || '').split(/,\s*/); return n > 1 && p.length === n ? p : list(o.Artist); })(),
      catLabels: [o.Classification, o.Medium], scat: o.Classification, mat: o.Medium, dim: o.Dimensions,
      inst: 'Museum of Modern Art, New York', inv: o.AccessionNumber, coll: o.CreditLine,
      img: o.ImageURL ? { u: o.ImageURL, lic: 'Droits réservés (MoMA)' } : null,
      src: { s: 'moma', id: o.ObjectID, u: o.URL || null }, ext: { moma: o.ObjectID }
    });
  });
}

// ---------------------------------------------------------------- Art Institute of Chicago : liste complète (titres, artistes, inventaires)
export async function aicDump(ctx) {
  await each(ctx, 'aicd', ['getting-started/allArtworks.jsonl'], async function* (ff) { yield* ndjson(ff[0]); }, o => {
    if (!o || o.__bad || o.id == null) return null;
    return record({
      t: o.title, a: o.artist_title ? [o.artist_title] : [], catLabels: [o.department_title], scat: o.department_title, inc: ['catégorie'],
      inst: 'Art Institute of Chicago', inv: o.main_reference_number,
      src: { s: 'aic', id: String(o.id), u: `https://www.artic.edu/artworks/${o.id}` }, ext: { aic: String(o.id) }
    });
  });
}

// ---------------------------------------------------------------- Walters Art Museum (CC0, données et images)
export async function walters(ctx) {
  const S = ctx.S, base = path.join(ctx.cfg.dumps, 'walters');
  if (!fs.existsSync(path.join(base, 'art.csv'))) { S.note = S.done ? 'à jour (nouvelle lecture chaque semaine)' : 'jeu de données absent (dumps/walters)'; return; }
  const CR = new Map(); for await (const c of csvObjects(path.join(base, 'creators.csv'))) CR.set(c.id, c);
  const ME = new Map(); for await (const m of csvObjects(path.join(base, 'media.csv'))) { if (m.MediaType !== 'Image' || !m.ImageURL) continue; const o = ME.get(m.ObjectID); if (!o || (m.IsPrimary === '1' && o.IsPrimary !== '1') || (+m.Rank || 99) < (+o.Rank || 99) && o.IsPrimary !== '1') ME.set(m.ObjectID, m); }
  await each(ctx, 'walters', ['art.csv'], csvIter(0), o => {
    if (!o.ObjectID) return null;
    const cr = list((o.Creators || '').split(/[|,;]/)).map(id => CR.get(id.trim())).filter(Boolean).map(c => c.name);
    const m = ME.get(o.ObjectID);
    const desc = strip(String(o.Description || '').replace(/<p>\s*For the latest information[\s\S]*$/i, ''), 700);
    return record({
      t: o.Title || o.ObjectName, d: o.DateText, y0: yr(o.DateBeginYear), y1: yr(o.DateEndYear), dateUncertain: unsure(o.DateText),
      a: cr, catLabels: [o.Classification, o.ObjectName, o.Medium], scat: o.ObjectName, mat: o.Medium, dim: o.Dimensions,
      civText: [o.Culture, o.Period, o.Dynasty].filter(Boolean).join(' '), mvt: o.Style, ctx: [o.Period, o.Dynasty, o.Reign].filter(Boolean).join(' ; ') || null,
      desc, prov: o.Provenance, inst: 'Walters Art Museum, Baltimore', inv: o.AccessionNumber, coll: o.CreditLine,
      img: m ? { u: m.ImageURL, full: m.ImageURL, lic: 'CC0 (Walters Art Museum)', att: 'Walters Art Museum, Baltimore' } : null,
      src: { s: 'walters', id: o.ObjectID, u: o.ResourceURL || `https://art.thewalters.org/detail/${o.ObjectID}` }, ext: { walters: o.ObjectID }
    });
  });
}

// ---------------------------------------------------------------- Tate (données CC0 ; vignettes sous licence non commerciale : lien seulement)
export async function tate(ctx) {
  await each(ctx, 'tate', ['artwork_data.csv'], csvIter(0), o => {
    if (!o.id) return null;
    const t = /^\[?title not known\]?$/i.test(o.title || '') ? null : o.title;
    const d = /not known/i.test(o.dateText || '') ? null : o.dateText;
    return record({
      t: t || null, d, y0: d ? yr(o.year) : null, y1: d ? yr(o.year) : null, dateUncertain: unsure(d),
      a: o.artist ? [person(o.artist)] : [], attrib: /after|circle|follower|attributed|studio|workshop/i.test(o.artistRole || ''),
      catLabels: [o.medium], mat: o.medium, dim: o.dimensions, inst: 'Tate', inv: o.accession_number, coll: o.creditLine,
      img: o.thumbnailUrl ? { u: o.thumbnailUrl.replace(/^http:/, 'https:'), lic: (o.thumbnailCopyright ? o.thumbnailCopyright + ' — ' : '') + 'Photo © Tate (CC BY-NC-ND 3.0)' } : null,
      src: { s: 'tate', id: o.id, u: (o.url || '').replace(/^http:/, 'https:') || null }, ext: { tate: o.accession_number }, inc: t ? null : ['titre']
    });
  });
}

// ---------------------------------------------------------------- New York Public Library : 190 000 documents du domaine public
export async function nypl(ctx) {
  const files = DUMPS.nypl.files;
  await each(ctx, 'nypl', files, async function* (ff) { for (const f of ff) yield* ndjson(f); }, o => {
    if (!o || o.__bad || !o.UUID) return null;
    const rt = list(o.resourceType); if (rt.some(r => /notated music|sound recording|moving image/i.test(r))) return null;
    const cap = list(o.captures)[0], id = cap && (cap.match(/[?&]id=([^&]+)/) || [])[1];
    const contrib = (o.contributor || []).filter(c => c && c.contributorName && (!c.contributorRole || !c.contributorRole.length || c.contributorRole.some(r => !/publisher|printer|distributor|owner|donor|former owner|bookseller/i.test(r))));
    const notes = (o.note || []).filter(n => n && /content|general|^$/i.test(n.type || '')).map(n => n.text);
    const ds = list(o.date)[0];
    return record({
      t: o.title, d: ds, y0: yr(o.dateStart), y1: yr(o.dateEnd) ?? yr(o.dateStart), dateUncertain: unsure(ds) || !!(o.dateEnd && o.dateStart && o.dateEnd !== o.dateStart),
      a: contrib.map(c => person(c.contributorName)),
      catLabels: [...(o.genre || []).map(g => g && (g.text || g)), ...rt, ...list(o.physicalDescriptionForm)], scat: (o.genre || []).map(g => g && (g.text || g)).filter(Boolean).slice(0, 2).join(', ') || rt[0] || null,
      mat: list(o.physicalDescriptionForm).join(', ') || null, dim: list(o.physicalDescriptionExtent)[0] || null,
      desc: list(o.description)[0] || notes[0] || null, ctx: (o.subjectTemporal || []).map(s => s && s.text).filter(Boolean).join(' ; ') || null,
      pays: list(o.placeOfPublication).map(p => p.replace(/[\s:;,[\]]+$/g, '').replace(/^\[/, '')).join(', ') || null,
      civText: (o.subjectGeographic || []).map(s => s && s.text).filter(Boolean).slice(0, 3).join(' '),
      inst: 'New York Public Library', inv: o.identifierAccessionNumber || o.identifierCallNumber, coll: o.collectionTitle,
      img: id ? { u: `https://images.nypl.org/index.php?id=${id}&t=w`, th: `https://images.nypl.org/index.php?id=${id}&t=r`, full: `https://images.nypl.org/index.php?id=${id}&t=g`, lic: 'No known U.S. copyright restrictions (domaine public, NYPL)', att: 'The New York Public Library' } : null,
      src: { s: 'nypl', id: o.UUID, u: String(o.digitalCollectionsURL || `https://digitalcollections.nypl.org/items/${o.UUID}`).replace(/^http:/, 'https:') },
      ext: { nypl: o.UUID }
    });
  });
}


// ---------------------------------------------------------------- Base Joconde : catalogue collectif des musées de France (export complet, Licence Ouverte)
// Pas d’adresse d’image dans l’export : la notice POP est liée ; la recherche automatique d’images prend le relais (Wikidata, Commons…).
const J = v => Array.isArray(v) ? v.filter(Boolean).join(' ; ') || null : (v == null || v === '' ? null : String(v));
/** « MONET Claude (peintre) ; ATELIER X » → noms lisibles */
function jauteurs(v) {
  return list(String(J(v) || '').split(/\s*;\s*/)).map(a => a.replace(/\s*\((?:[^()]*)\)\s*$/, '').trim()).filter(a => a && !/^(anonyme|inconnu|auteur inconnu)$/i.test(a))
    .map(a => { const m = a.match(/^([A-ZÀ-ÖØ-Þ' \-]{2,})\s+(\p{Lu}[\p{Ll}'\- ]+.*)$/u); return m ? `${m[2]} ${m[1].toLowerCase().replace(/(^|[\s'\-])(\p{Ll})/gu, (x, b, c) => b + c.toUpperCase())}` : a; });
}
export async function joconde(ctx) {
  await each(ctx, 'joconde', ['joconde.jsonl'], async function* (ff) { yield* ndjson(ff[0]); }, o => {
    if (!o || o.__bad || !o.reference) return null;
    const au = jauteurs(o.auteur), prec = J(o.precisions_sur_l_auteur) || '';
    const d = J(o.date_creation) || J(o.millesime_de_creation) || J(o.periode_de_creation);
    return record({
      t: J(o.titre) || J(o.appellation) || J(o.denomination), a: au, attrib: /attribu|d'apr[eè]s|atelier|entourage|[ée]cole|suiveur|copie/i.test(prec + ' ' + J(o.auteur)),
      d, dateUncertain: /vers|\?|entre|probable|attribu/i.test(String(d || '')) || !J(o.date_creation),
      catLabels: [J(o.domaine), J(o.denomination), J(o.materiaux_techniques)], scat: J(o.denomination), mat: J(o.materiaux_techniques), dim: J(o.mesures),
      civText: [J(o.epoque), J(o.ecole_pays), J(o.geographie_historique), J(o.periode_de_creation)].filter(Boolean).join(' '), ecole: J(o.ecole_pays),
      ctx: [J(o.periode_de_creation), J(o.epoque), J(o.utilisation)].filter(Boolean).join(' ; ') || null, pays: J(o.lieu_de_creation_utilisation),
      desc: J(o.description), prov: [J(o.decouverte_collecte), J(o.precisions_decouverte_collecte)].filter(Boolean).join(' ; ') || null, hist: J(o.ancienne_appartenance),
      etat: /oui|manquant/i.test(J(o.manquant) || '') ? 'Signalé manquant par le musée' + (J(o.manquant_com) ? ' — ' + J(o.manquant_com) : '') : null,
      inst: [J(o.nom_officiel_musee) || J(o.appellation_musee_de_france), J(o.ville)].filter(Boolean).join(', ') || null, inv: J(o.numero_inventaire),
      src: { s: 'joconde', id: o.reference, u: `https://pop.culture.gouv.fr/notice/joconde/${o.reference}` }, ext: { joconde: o.reference }, lang: 'fr'
    });
  });
}
