// Internet Archive — illustrations des ouvrages numérisés (catalogues de musées, de ventes, catalogues raisonnés, histoires de l’art…).
// Pour chaque ouvrage du domaine public :
//  1. texte océrisé avec positions (DjVu XML ou hOCR) et liste des pages IIIF (manifeste) ;
//  2. pages pauvres en texte : image de la page en basse résolution, repérage des planches (zones illustrées sans texte) ;
//  3. légende voisine → artiste, titre, année ; rapprochement avec une fiche du catalogue qui n’a pas encore d’image libre,
//     sinon nouvelle fiche « d’après la légende » (signalée) ;
//  4. l’illustration est isolée par découpe IIIF (région exacte de la page), avec l’ouvrage, la page et les droits.
import { get, logError } from '../lib/http.mjs';
import { record, keys, showable } from '../lib/schema.mjs';
import { decodePNG, isPNG } from '../lib/png.mjs';
import { parseDjvu, parseHocr, findPlates, parseCaption, captionKeys } from '../lib/plates.mjs';
import { first, hash, tokens, strip } from '../lib/util.mjs';
import { SZ } from '../lib/store.mjs';

const SCRAPE = 'https://archive.org/services/search/v1/scrape';
// ouvrages illustrés d’art et d’archéologie, publiés avant 1931 (domaine public aux États-Unis en 2026)
export const BOOKQ = 'mediatype:texts AND year:[1500 TO 1930] AND (subject:("exhibition catalogs" OR "art catalogs" OR "auction catalogs" OR "sale catalogs" OR "catalogues raisonnés" OR "catalogue raisonné" OR "museum catalogs" OR "art -- catalogs" OR "art -- private collections" OR "painting -- catalogs" OR "paintings -- catalogs" OR "sculpture -- catalogs" OR "art -- history" OR "painting -- history" OR "art, italian" OR "art, french" OR "art, dutch" OR "art, flemish" OR "art, german" OR "art, spanish" OR "art, english" OR "art, japanese" OR "art, chinese" OR "art, egyptian" OR "art, greek" OR "antiquities" OR "archaeology" OR "decorative arts" OR "porcelain" OR "pottery" OR "furniture" OR "tapestry" OR "goldsmithing" OR "numismatics" OR "coins" OR "arms and armor" OR "illumination of books and manuscripts" OR "portraits" OR "engravings" OR "prints") OR title:(catalogue OR catalog OR "collection of" OR galerie OR gallery OR musée OR museum))';
const YEAR_MAX = new Date().getUTCFullYear() - 96;        // 2026 → 1930 : publications entrées dans le domaine public américain

export function bookYear(md) { const y = +String(first(md.year) || first(md.date) || '').match(/\d{4}/)?.[0]; return y || null; }
/** droits : ouvrage publié avant l’entrée dans le domaine public américain, ou déclaré libre par Internet Archive */
export function bookRights(md) {
  const y = bookYear(md), st = String(first(md['possible-copyright-status']) || ''), lic = String(first(md.licenseurl) || '');
  if (/publicdomain/.test(lic)) return { ok: true, lic: 'Domaine public (déclaré par Internet Archive)' };
  if (y && y <= YEAR_MAX) return { ok: true, lic: `Domaine public (ouvrage publié en ${y}, avant ${YEAR_MAX + 1})` };
  if (/NOT_IN_COPYRIGHT/i.test(st)) return { ok: true, lic: 'Domaine public (hors droits selon Internet Archive)' };
  return { ok: false, why: y ? `ouvrage de ${y}, possiblement protégé` : 'date de publication inconnue' };
}
/** pages du manifeste IIIF (v2 ou v3) : service d’image, largeur, hauteur */
export function manifestPages(j) {
  const out = [];
  const v3 = Array.isArray(j?.items) ? j.items : null;
  if (v3) for (const c of v3) {
    const body = c?.items?.[0]?.items?.[0]?.body || {}, sv = [].concat(body.service || [])[0] || {};
    out.push({ svc: String(sv.id || sv['@id'] || '').replace(/\/info\.json$/, ''), w: +c.width || +body.width || 0, h: +c.height || +body.height || 0, label: typeof c.label === 'object' ? Object.values(c.label).flat()[0] : c.label });
  } else for (const c of j?.sequences?.[0]?.canvases || []) {
    const res = c?.images?.[0]?.resource || {}, sv = res.service || {};
    out.push({ svc: String(sv['@id'] || sv.id || '').replace(/\/info\.json$/, ''), w: +c.width || +res.width || 0, h: +c.height || +res.height || 0, label: c.label });
  }
  return out.filter(p => p.svc);
}

/** table de rapprochement : clés artiste|titre des fiches qui n’ont pas encore d’image libre (construite une fois par passage) */
function buildMatchIndex(ctx) {
  const M = new Map(), AU = new Set(), store = ctx.store;
  const last = Math.ceil((store.state.total || 0) / SZ);
  for (let n = 0; n < last; n++) {
    const sh = store.shard(n);
    for (let i = 0; i < sh.length; i++) {
      const r = sh[i]; if (!r || !r.a || !r.a.length) continue;
      const k = n * SZ + i; for (const t of tokens(r.a[0])) AU.add(t);
      if (r.img && showable(r.img)) continue;
      for (const f of keys(r).fzn) if (!M.has(f)) M.set(f, k); else M.set(f, -1);   // -1 : clé ambiguë (plusieurs fiches), pas de rapprochement
    }
    if (store.shards.size > 300) store.shards.clear();
  }
  return { M, AU };
}

export default async function iabooks(ctx) {
  const S = ctx.S, cfg = ctx.cfg, left = () => Date.now() < ctx.until;
  S.books ||= []; S.cursor ??= null; S.pages ||= 0; S.plates ||= 0; S.matched ||= 0; S.created ||= 0; S.nocap ||= 0; S.skipped ||= 0;
  // 1. liste d’ouvrages (et ceux déjà repérés par la source « ia »)
  while (!S.listDone && S.books.filter(b => !b.done).length < 400 && left()) {
    const u = `${SCRAPE}?fields=${encodeURIComponent('identifier,title,year,date,creator,possible-copyright-status,licenseurl,imagecount')}&q=${encodeURIComponent(cfg.iabQuery || BOOKQ)}&count=1000${S.cursor ? '&cursor=' + encodeURIComponent(S.cursor) : ''}`;
    const j = await get(u, { src: 'iab', timeout: 90000 });
    if (!j) { S.errors++; break; }
    if (j.total != null) S.booksTotal = j.total;
    const have = new Set(S.books.map(b => b.id));
    for (const m of j.items || []) if (m.identifier && !have.has(m.identifier)) S.books.push({ id: m.identifier, t: strip(first(m.title), 200), y: bookYear(m) });
    S.cursor = j.cursor || null; if (!j.cursor) S.listDone = true;
    await ctx.checkpoint();
  }
  if (S.books.length > 5000) S.books = [...S.books.filter(b => !b.done), ...S.books.filter(b => b.done).slice(-1000)];
  const todo = S.books.filter(b => !b.done);
  if (!todo.length) { S.note = S.listDone ? 'tous les ouvrages repérés ont été dépouillés' : 'aucun ouvrage à traiter pour l’instant'; return; }
  const idx = buildMatchIndex(ctx);
  const maxBooks = cfg.iabBooksPerRun ?? 60, maxPages = cfg.iabPagesPerBook ?? 400;
  let nb = 0;
  for (const b of todo) {
    if (!left() || nb >= maxBooks) break; nb++;
    try { await book(ctx, b, idx, maxPages); }
    catch (e) { b.err = (b.err || 0) + 1; S.errors++; logError('iab', `${b.id} : ${e.message}`); if (b.err >= 3) b.done = 'erreur'; }
    await ctx.checkpoint();
  }
  S.total = S.booksTotal ?? null;
  S.booksDone = S.books.filter(b => b.done === true).length;
  ctx.log(`IA ouvrages : ${S.books.filter(b => b.done === true).length} dépouillés, ${S.plates} illustrations repérées, ${S.matched} associées à une fiche, ${S.created} nouvelles fiches d’après la légende`);
}

async function book(ctx, b, idx, maxPages) {
  const S = ctx.S, left = () => Date.now() < ctx.until;
  if (!b.meta) {
    const j = await get(`https://archive.org/metadata/${encodeURIComponent(b.id)}`, { src: 'iab' });
    if (!j || !j.metadata) throw new Error('métadonnées indisponibles');
    const R = bookRights(j.metadata); b.y = bookYear(j.metadata) || b.y;
    if (!R.ok) { b.done = 'droits'; b.why = R.why; S.skipped++; return; }
    const files = (j.files || []).map(f => f.name);
    const ocr = files.find(f => /_djvu\.xml$/i.test(f)) || files.find(f => /_hocr\.html$/i.test(f));
    if (!ocr) { b.done = 'sans texte'; S.skipped++; return; }
    b.meta = { lic: R.lic, ocr, t: strip(first(j.metadata.title), 200) || b.t, a: strip([].concat(j.metadata.creator || [])[0], 160) };
  }
  const txt = await get(`https://archive.org/download/${encodeURIComponent(b.id)}/${encodeURIComponent(b.meta.ocr)}`, { src: 'iab', json: false, timeout: 240000 });
  if (!txt) throw new Error('texte océrisé indisponible');
  const pages = /_djvu\.xml$/i.test(b.meta.ocr) ? parseDjvu(txt) : parseHocr(txt);
  const man = await get(`https://iiif.archive.org/iiif/3/${encodeURIComponent(b.id)}/manifest.json`, { src: 'iab', timeout: 90000 });
  const mp = manifestPages(man);
  if (!mp.length) throw new Error('manifeste IIIF indisponible');
  if (Math.abs(mp.length - pages.length) > 2) { b.done = 'pages non alignées'; b.why = `${pages.length} pages océrisées pour ${mp.length} images`; S.skipped++; return; }
  b.np = mp.length; b.from ||= 2; b.found ||= 0; b.ok ||= 0;
  for (let i = b.from; i < Math.min(mp.length, pages.length) && left(); i++) {
    b.from = i + 1;
    const pg = pages[i], pm = mp[i];
    if (pg.n > 140) continue;                                       // page de texte courant
    if ((b.scanned = (b.scanned || 0) + 1) > maxPages) break;
    S.pages++;
    let png = await get(`${pm.svc}/full/360,/0/gray.png`, { src: 'iab', json: false, bin: true, timeout: 60000 });
    if (!png || !isPNG(png)) png = await get(`${pm.svc}/full/360,/0/default.png`, { src: 'iab', json: false, bin: true, timeout: 60000 });
    if (!png || !isPNG(png)) { b.nopng = (b.nopng || 0) + 1; if (b.nopng > 5) { b.done = 'images de pages illisibles'; S.skipped++; return; } continue; }
    let im; try { im = decodePNG(png); } catch { continue; }
    const scaleX = (pm.w || pg.w) / (pg.w || pm.w || 1), scaleY = (pm.h || pg.h) / (pg.h || pm.h || 1);
    for (const r of findPlates(pg, im)) {
      if (r.share < .05) continue;
      S.plates++; b.found++;
      const region = [r.x * scaleX, r.y * scaleY, r.w * scaleX, r.h * scaleY].map(Math.round), rg = region.join(',');
      const page = `https://archive.org/details/${b.id}/page/n${i}`;
      const img = { iiif: pm.svc, rg, w: region[2], h: region[3], lic: b.meta.lic, pd: true, page, livre: b.id, p: i, via: 'illustration d’ouvrage (Internet Archive)', att: b.meta.t ? `${b.meta.t}${b.y ? ' (' + b.y + ')' : ''}` : null };
      const cap = parseCaption(r.caption);
      if (!cap || !cap.title) { S.nocap++; continue; }
      // rapprochement : même artiste et mêmes mots du titre, une seule fiche candidate
      let hit = null;
      for (const { key, cand } of captionKeys(cap, hash)) { const k = idx.M.get(key); if (k != null && k >= 0) { hit = { k, cand, key }; break; } }
      if (hit) {
        const rec = ctx.get(hit.k);
        if (rec && !(rec.img && showable(rec.img))) {
          rec.img = { ...img, cap: strip(r.caption, 300), conf: cap.year && rec.y0 && Math.abs(cap.year - rec.y0) > 3 ? 'date de la légende différente' : 'artiste et titre identiques' };
          (rec.src ||= []).push({ s: 'iab', id: `${b.id}#n${i}`, u: page, at: new Date().toISOString().slice(0, 10) });
          ctx.touch(hit.k); S.matched++; b.ok++; idx.M.delete(hit.key);
        }
        continue;
      }
      // nouvelle fiche, seulement si la légende se lit sans ambiguïté (artiste et titre d’au moins deux mots)
      let c = cap.sure ? cap.cands[0] : null;
      if (!c && cap.cands.length > 1) { const known = cap.cands.filter(x => tokens(x.artist || '').some(t => idx.AU.has(t))); if (known.length === 1) c = known[0]; }
      if (!c || !c.artist || tokens(c.title).length < 2) { S.nocap++; continue; }
      const rec = record({
        t: c.title, a: [c.artist], d: cap.year ? String(cap.year) : null, dateUncertain: true, catLabels: [c.title, b.meta.t],
        desc: `Légende de l’ouvrage : « ${strip(r.caption, 300)} »`, inst: cap.where || null, coll: b.meta.t, img: { ...img, cap: strip(r.caption, 300) },
        src: { s: 'iab', id: `${b.id}#n${i}`, u: page }, inc: ['titre', 'artiste', 'date', 'catégorie'],
      });
      rec.lu = 'légende océrisée';                                   // affiché : titre et artiste lus sur la légende, à vérifier
      const o = ctx.put(rec); if (o.op === 'add') { S.created++; S.imported++; b.ok++; } else if (o.op === 'merge') { S.merged++; b.ok++; }
    }
    if (S.pages % 25 === 0) await ctx.checkpoint();
  }
  if (b.from >= Math.min(mp.length, pages.length) || (b.scanned || 0) > maxPages) { b.done = true; S.seen++; }
}
