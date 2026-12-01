// Fiche normalisée d’un objet du catalogue. Une donnée inconnue est simplement absente (jamais inventée) ;
// le jeu l’affiche « inconnu ». Les données douteuses sont listées dans `inc`, les valeurs contradictoires dans `conf`.
import { strip, clean, years, century, category, civilisation, norm, slug, hash, tokens, list, first } from './util.mjs';

export const STATUS = { i: 'importé', r: 'identifié', t: 'à traiter' };
/** ordre des colonnes du résumé (fichiers s/*.json) — partagé avec le jeu */
export const SUMMARY = ['k', 't', 'a', 'd', 'c', 'p', 'v', 'i', 'th', 'im', 'st', 's', 'y', 'to'];
export const SRC = { pantheon: 'Cartes PANTHÉON', ia: 'Internet Archive', iab: 'Internet Archive — illustrations d’ouvrages', wikidata: 'Wikidata', commons: 'Wikimedia Commons', met: 'Metropolitan Museum of Art', aic: 'Art Institute of Chicago', cma: 'Cleveland Museum of Art', europeana: 'Europeana', si: 'Smithsonian', loc: 'Library of Congress', nga: 'National Gallery of Art', moma: 'MoMA', walters: 'Walters Art Museum', tate: 'Tate', nypl: 'New York Public Library', rijks: 'Rijksmuseum', vam: 'Victoria and Albert Museum', joconde: 'POP — base Joconde', gallica: 'Gallica (BnF)', parismusees: 'Paris Musées', smk: 'Statens Museum for Kunst', aicd: 'Art Institute of Chicago (liste complète)', metd: 'Metropolitan Museum of Art (jeu complet)', imgfind: 'Recherche automatique d’images', imgcheck: 'Vérification des images' };

/**
 * f : champs bruts déjà extraits par une source.
 *  t, tf, a(liste ou texte), d (texte de date), y0, y1, civ, pays, mvt, cat (code) | catLabels, scat, mat, dim, desc, ctx, prov, inst, inv,
 *  etat, hist, ventes, img{u,th,full,iiif,w,h,lic,att,pd,page}, src{s,id,u}, ext{}, inc[]
 */
export function record(f) {
  const a = list(f.a).map(x => strip(x, 160)).filter(Boolean);
  const yy = f.y0 != null || f.y1 != null ? { y0: f.y0 ?? f.y1, y1: f.y1 ?? f.y0, certain: !f.dateUncertain } : years(f.d);
  const inc = new Set(f.inc || []);
  if (yy && !yy.certain) inc.add('date');
  if (f.attrib) inc.add('artiste');
  const cat = f.cat || category(f.scat, ...(list(f.catLabels)), f.mat, f.t);
  const rec = {
    st: f.st || 'i',
    t: strip(f.t, 300) || null,
    tf: f.tf && norm(f.tf) !== norm(f.t) ? strip(f.tf, 300) : null,
    a: a.length ? a : null,
    d: strip(f.d, 120) || (yy ? (yy.y0 === yy.y1 ? String(yy.y0) : `${yy.y0}–${yy.y1}`) : null),
    y0: yy ? yy.y0 : null, y1: yy ? yy.y1 : null,
    p: yy ? century(Math.round((yy.y0 + yy.y1) / 2)) : 0,
    civ: f.civ || civilisation(f.civText, f.pays, f.scat, f.t) || null,
    cult: strip(f.civText, 120),
    pays: strip(f.pays, 160), mvt: strip(f.mvt, 120), ecole: strip(f.ecole, 120),
    c: cat, scat: strip(f.scat, 120), mat: strip(f.mat, 300), dim: strip(f.dim, 300),
    desc: strip(f.desc, 700), ctx: strip(f.ctx, 700), prov: strip(f.prov, 900),
    inst: strip(f.inst, 200), inv: strip(f.inv, 120), etat: strip(f.etat, 200), hist: strip(f.hist, 900),
    ventes: Array.isArray(f.ventes) && f.ventes.length ? f.ventes : null,
    img: f.img && (f.img.u || f.img.iiif) ? compactImg(f.img) : null,
    src: [clean({ ...f.src, at: new Date().toISOString().slice(0, 10) })],
    ext: f.ext && Object.keys(f.ext).length ? f.ext : null,
    inc: inc.size ? [...inc] : null,
    coll: strip(f.coll, 200), lang: f.lang || null
  };
  if (!rec.t) rec.t = rec.tf || null;
  return clean(rec);
}
/** image IIIF : seule l’adresse de base est stockée, les tailles se déduisent (fiches plus légères) */
export function compactImg(im) {
  const o = { ...im }; delete o.alt;
  if (o.iiif) { o.iiif = String(o.iiif).replace(/\/(info\.json)?$/, ''); for (const k of ['u', 'th', 'full']) if (o[k] && String(o[k]).startsWith(o.iiif + '/')) delete o[k]; }
  return clean(o);
}
/** adresse d’affichage d’une image : taille demandée (vignette ~400 px, affichage ~960 px, pleine résolution) */
export function imgUrl(im, size = 'u') {
  if (!im) return null;
  if (im[size]) return im[size];
  if (im.iiif) return im.iiif + '/' + (im.rg || 'full') + (size === 'th' ? '/!400,400/0/default.jpg' : size === 'full' ? '/max/0/default.jpg' : '/!960,960/0/default.jpg');
  return im.u || im.th || im.full || null;
}
/** clés de reconnaissance d’un même objet */
export function keys(r) {
  const K = { src: [], ext: [], img: [], fz: null };
  for (const s of r.src || []) if (s.s && s.id) K.src.push(`${s.s}:${s.id}`);
  for (const [k, v] of Object.entries(r.ext || {})) for (const x of list(v)) K.ext.push(`${k}:${String(x).trim().toLowerCase()}`);
  if (r.inst && r.inv) K.ext.push(`inv:${slug(r.inst)}|${norm(r.inv).replace(/\s+/g, '')}`);
  if (r.img) { const id = r.img.rg ? 'rg:' + r.img.iiif + '|' + r.img.rg : imgId(r.img.iiif ? r.img.iiif + '/' : (r.img.full || r.img.u)); if (id) K.img.push(id); }
  const ti = tokens(r.t).sort().join(' '), au = r.a && r.a.length ? tokens(r.a[0]).slice(-1)[0] || '' : '';
  // même artiste nommé, même titre, même année : copie, réplique, épreuve ou variante possible (signalée, jamais fusionnée)
  if (ti && au && !/^(untitled|sans titre|ohne titel|senza titolo|sin titulo|title not known)$/.test(ti)) K.fz = hash(`${au}|${ti}|${r.y0 ?? ''}`, 16);
  K.fzn = au ? [r.t, r.tf].filter(Boolean).map(x => tokens(x).sort().join(' ')).filter(Boolean).map(x => hash(`${au}|${x}`, 16)) : [];
  return K;
}
/** identité d’une image : nom de fichier Commons, identifiant IIIF ou Internet Archive */
export function imgId(u) {
  if (!u) return null;
  let m = String(u).match(/(?:upload|thumb)\.wikimedia\.org\/wikipedia\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?#]+)/);
  if (m) return 'commons:' + decodeURIComponent(m[1]).replace(/ /g, '_').toLowerCase();
  m = String(u).match(/Special:FilePath\/([^?#]+)/); if (m) return 'commons:' + decodeURIComponent(m[1]).replace(/ /g, '_').toLowerCase();
  m = String(u).match(/archive\.org\/(?:download|services\/img|details)\/([^/?#]+)/); if (m) return 'ia:' + m[1].toLowerCase();
  m = String(u).match(/\/iiif\/(?:2|3)\/([^/]+)\//); if (m) return 'iiif:' + m[1].toLowerCase();
  return 'url:' + String(u).replace(/^https?:\/\//, '').toLowerCase();
}
/** fusion : on complète, on ne remplace pas ; un désaccord est consigné, pas tranché */
export function merge(base, add) {
  const conf = new Set(base.conf || []);
  for (const [k, v] of Object.entries(add)) {
    if (v == null) continue;
    if (k === 'src') { const have = new Set((base.src || []).map(s => s.s + ':' + s.id)); base.src = [...(base.src || []), ...v.filter(s => !have.has(s.s + ':' + s.id))]; continue; }
    if (k === 'ext') { base.ext = { ...(v || {}), ...(base.ext || {}) }; continue; }
    if (k === 'inc') { base.inc = [...new Set([...(base.inc || []), ...v])]; continue; }
    if (k === 'img') { if (!base.img || (!base.img.pd && v.pd) || (!base.img.w && v.w)) base.img = v; continue; }
    if (k === 'st') { if (base.st !== 'i') base.st = v; continue; }
    if (base[k] == null || (Array.isArray(base[k]) && !base[k].length)) { base[k] = v; continue; }
    if (['t', 'd', 'inst', 'inv'].includes(k) && typeof v === 'string' && norm(v) !== norm(base[k])) conf.add(k);
  }
  if (conf.size) base.conf = [...conf];
  return base;
}
export function summary(k, r) {
  return [k, r.tf || r.t || null, r.a ? r.a[0] : null, r.d || null, r.c || 'autre', r.p || 0, r.civ || null, r.inst || null,
    r.img && showable(r.img) ? imgUrl(r.img, 'th') : null, r.img ? (showable(r.img) ? 1 : 2) : 0, r.st || 'i', (r.src || []).map(s => s.s).filter((x, i, l) => l.indexOf(x) === i).join(','), r.y0 ?? null, r.tf ? r.t : null];
}
/** une image s’affiche seulement si elle est libre (domaine public, CC0, CC BY, CC BY-SA, PDM) ou présumée libre (œuvre ancienne, signalé) */
export function showable(img) {
  if (!img || !(img.u || img.iiif)) return false;
  if (img.pd) return true;
  if (/(^|[\s(-])nc([\s)-]|$)|non[- ]?commerci|pas d.utilisation commerciale/i.test(String(img.lic || ''))) return false;   // licences non commerciales : lien seulement
  return /^(cc0|cc[- ]?by(?:[- ]sa)?(?:[- ][\d.]+)?|public domain|domaine public|pdm|pd-?\w*|no known (?:u\.?s\.? )?(?:copyright )?restrictions)/i.test(String(img.lic || '').trim());
}
export { first };
