// Recherche automatique d’images pour les fiches qui n’en ont pas encore, puis vérification régulière des images.
// Ordre de recherche : Internet Archive d’abord, puis Wikidata (numéro d’inventaire + institution), puis Wikimedia Commons.
// Une image n’est associée que si l’objet est le même avec une confiance élevée (lib/match.mjs) et si sa licence permet l’affichage.
import { get, probe, logError } from '../lib/http.mjs';
import { showable } from '../lib/schema.mjs';
import { SZ } from '../lib/store.mjs';
import { sameObject, plain } from '../lib/match.mjs';
import { lic as iaLic } from './ia.mjs';
import { first, list, years, tokens, strip } from '../lib/util.mjs';

const day = () => new Date().toISOString().slice(0, 10);
const old = (d, days) => !d || (Date.now() - Date.parse(d)) / 864e5 > days;
const q = s => '"' + String(s).replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) + '"';

/** prochaines fiches sans image libre, en reprenant le parcours là où il s’était arrêté */
function nextBatch(ctx, n, pred) {
  const S = ctx.S, total = ctx.store.state.total || 0, out = [];
  let k = S.cursor || 0, guard = 0;
  while (out.length < n && guard++ < total) {
    if (k >= total) { k = 0; S.cycle = (S.cycle || 0) + 1; }
    const r = ctx.get(k); if (r && pred(r)) out.push([k, r]);
    k++;
    if (guard % 20000 === 0 && ctx.store.shards.size > 300) ctx.store.shards.clear();
  }
  S.cursor = k; return out;
}

export async function imgfind(ctx) {
  const S = ctx.S, cfg = ctx.cfg, max = cfg.imgFindPerRun ?? 3000, left = () => Date.now() < ctx.until;
  S.found ||= 0; S.byWay ||= {}; S.tried ||= 0;
  const need = r => r.t && !(r.img && showable(r.img)) && !(r.img && r.img.file && !r.img.lic) && old(r.it, cfg.imgRetryDays ?? 90);
  let done = 0;
  while (done < max && left()) {
    const batch = nextBatch(ctx, 20, need); if (!batch.length) { S.note = 'toutes les fiches sans image ont été cherchées récemment'; break; }
    done += batch.length; S.tried += batch.length;
    const pending = new Map(batch);
    const hit = (k, r, img, way, why) => { r.img = { ...img, via: `recherche automatique — ${way}`, conf: why }; r.it = day(); ctx.touch(k); pending.delete(k); S.found++; S.byWay[way] = (S.byWay[way] || 0) + 1; };
    // A. Internet Archive : images dont le titre correspond (une requête pour 20 fiches)
    {
      const ts = batch.map(([, r]) => r.t).filter(t => tokens(t).length >= 1);
      const j = ts.length ? await get(`https://archive.org/services/search/v1/scrape?fields=identifier,title,creator,date,year,licenseurl,rights&count=100&q=${encodeURIComponent(`mediatype:image AND title:(${ts.map(q).join(' OR ')})`)}`, { src: 'imgfind', timeout: 60000 }) : null;
      for (const m of (j && j.items) || []) {
        const c = { title: first(m.title), creators: list(m.creator), year: years(first(m.date) || first(m.year))?.y0 ?? null };
        for (const [k, r] of [...pending]) {
          const v = sameObject(r, c); if (!v.ok) continue;
          const L = iaLic(m); if (L.nc || !(L.pd || /^cc/i.test(L.lic))) continue;
          hit(k, r, { u: `https://archive.org/services/img/${m.identifier}`, th: `https://archive.org/services/img/${m.identifier}`, lic: L.lic, pd: L.pd, page: `https://archive.org/details/${m.identifier}` }, 'Internet Archive', v.why);
          (r.src ||= []).push({ s: 'ia', id: m.identifier, u: `https://archive.org/details/${m.identifier}`, at: day() });
        }
      }
    }
    // B. Wikidata : même numéro d’inventaire, collection concordante → image Commons (licence vérifiée ensuite)
    const inv = [...pending].filter(([, r]) => r.inv && r.inst);
    if (inv.length && left()) {
      const vals = [...new Set(inv.map(([, r]) => r.inv))].map(v => JSON.stringify(String(v))).join(' ');
      const sparql = `SELECT ?item ?inv ?collLabel ?img ?itemLabel ?creatorLabel ?date WHERE { VALUES ?inv { ${vals} } ?item wdt:P217 ?inv . OPTIONAL { ?item wdt:P195 ?coll } OPTIONAL { ?item wdt:P18 ?img } OPTIONAL { ?item wdt:P170 ?creator } OPTIONAL { ?item wdt:P571 ?date } SERVICE wikibase:label { bd:serviceParam wikibase:language "en,fr,de,nl,it,es". } }`;
      const j = await get(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`, { src: 'imgfind', timeout: 60000 });
      const W = ctx.store.src('wikidata'); W.commonsQ ||= [];
      for (const b of (j && j.results && j.results.bindings) || []) {
        const v = x => b[x] && b[x].value, file = v('img') ? decodeURIComponent(v('img').split('/').pop()).replace(/_/g, ' ') : null;
        for (const [k, r] of [...pending]) {
          if (String(r.inv) !== v('inv')) continue;
          const m = sameObject(r, { title: v('itemLabel'), creators: [v('creatorLabel')].filter(Boolean), year: v('date') ? +v('date').slice(0, 5).replace(/^\+/, '') : null, inst: v('collLabel'), inv: v('inv') });
          if (!m.ok) continue;
          const qid = v('item').split('/').pop(); r.ext = { ...(r.ext || {}), wikidata: qid };
          if (!file) { pending.delete(k); r.it = day(); ctx.touch(k); continue; }       // même objet, mais sans image sur Wikidata
          hit(k, r, { file, u: `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}?width=960`, th: `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}?width=330`, page: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(file.replace(/ /g, '_'))}` }, 'Wikidata (numéro d’inventaire)', m.why);
          if (W.commonsQ.length < 300000) W.commonsQ.push(k);                           // licence exacte lue ensuite sur Commons
        }
      }
    }
    // C. Wikimedia Commons : recherche titre + artiste dans les fichiers (une requête par fiche, budget limité)
    for (const [k, r] of [...pending]) {
      if (!left() || !r.a || !r.a.length || tokens(r.t).length < 2) continue;
      const au = tokens(r.a[0]).filter(w => w.length >= 3).slice(-1)[0]; if (!au) continue;
      const j = await get(`https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=5&gsrsearch=${encodeURIComponent(q(r.tf && tokens(r.t).length < 2 ? r.tf : r.t) + ' ' + au)}&prop=imageinfo&iiprop=url%7Csize%7Cmime%7Cextmetadata&iiurlwidth=960&iiextmetadatafilter=ObjectName%7CArtist%7CDateTimeOriginal%7CLicenseShortName%7CCredit`, { src: 'imgfind' });
      for (const p of Object.values((j && j.query && j.query.pages) || {})) {
        const ii = p.imageinfo && p.imageinfo[0]; if (!ii || !/^image\/(jpeg|png|webp|tiff)/.test(ii.mime || '')) continue;
        const em = ii.extmetadata || {}, L = plain(em.LicenseShortName?.value) || '';
        const c = { title: plain(em.ObjectName?.value) || String(p.title).replace(/^File:/, '').replace(/\.[a-z]+$/i, ''), creators: [plain(em.Artist?.value)].filter(Boolean), year: years(plain(em.DateTimeOriginal?.value))?.y0 ?? null };
        const m = sameObject(r, c); if (!m.ok) continue;
        const img = { u: ii.thumburl || ii.url, th: (ii.thumburl || '').replace(/\/960px-/, '/330px-') || ii.url, full: ii.url, w: ii.width, h: ii.height, lic: L || 'licence non précisée sur Commons', pd: /public domain|cc0|pdm/i.test(L), att: plain(em.Artist?.value), page: ii.descriptionurl };
        if (!showable(img)) continue;
        hit(k, r, img, 'Wikimedia Commons', m.why); break;
      }
    }
    for (const [k, r] of pending) { r.it = day(); ctx.touch(k); }
    await ctx.checkpoint();
  }
  ctx.log(`Images : ${S.tried} fiches cherchées, ${S.found} images associées (${Object.entries(S.byWay).map(([a, b]) => a + ' ' + b).join(', ') || 'aucune'})`);
}

/** vérification : l’image existe-t-elle toujours, est-ce bien une image, quelle taille ? (cycle de 180 jours) */
export async function imgcheck(ctx) {
  const S = ctx.S, cfg = ctx.cfg, max = cfg.imgCheckPerRun ?? 4000, left = () => Date.now() < ctx.until;
  S.ok ||= 0; S.broken ||= 0; S.checked ||= 0;
  const need = r => r.img && showable(r.img) && (r.img.bad || old(r.img.ck, cfg.imgCheckDays ?? 180));   // une image en échec est revérifiée au passage suivant
  let n = 0;
  while (n < max && left()) {
    const batch = nextBatch(ctx, 50, need); if (!batch.length) break;
    for (const [k, r] of batch) {
      if (!left()) break; n++; S.checked++;
      const im = r.img;
      let good = false, why = '';
      if (im.iiif) {
        const p = await probe(im.iiif + '/info.json', { src: 'imgcheck' });
        if (p.status === 0) { S.unknown = (S.unknown || 0) + 1; continue; }
        good = p.status === 200; why = good ? '' : `IIIF : HTTP ${p.status}`;
      } else {
        const p = await probe(im.u || im.th, { src: 'imgcheck' });
        good = (p.status === 200 || p.status === 206) && /^image\//.test(p.type); why = p.status ? `HTTP ${p.status} ${p.type}` : p.err;
        if (p.status === 0) { S.unknown = (S.unknown || 0) + 1; continue; }        // réseau : on ne conclut rien
      }
      if (good) { im.ck = day(); delete im.bad; S.ok++; }
      else {
        im.bad = (im.bad || 0) + 1; im.ck = day();
        if (im.bad >= 2) { r.img0 = { ...im, retire: day(), why }; r.img = null; delete r.it; S.broken++; logError('imgcheck', `image retirée (${why}) : fiche ${k}`); }
      }
      ctx.touch(k);
    }
    await ctx.checkpoint();
  }
  ctx.log(`Vérification des images : ${S.checked} contrôlées au total, ${S.broken} retirées (introuvables), ${S.ok} valides`);
}
