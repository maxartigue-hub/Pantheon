// Tests hors ligne : illustrations d’ouvrages (Internet Archive) et jeux de données complets des musées.
// Les pages sont des images synthétiques (planche texturée + légende), le texte océrisé est au format DjVu XML d’Internet Archive.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setFetch, setGap } from '../lib/http.mjs';
import { run } from '../collect.mjs';
import { encodePNG, decodePNG } from '../lib/png.mjs';
import { parseDjvu, findPlates, parseCaption } from '../lib/plates.mjs';
import { readShard } from '../lib/store.mjs';
import { imgUrl, showable } from '../lib/schema.mjs';

const R = []; const ok = (n, v, x) => { R.push([n, !!v]); console.log((v ? '  OK  ' : '  KO  ') + n + (x !== undefined && !v ? ' → ' + JSON.stringify(x).slice(0, 400) : '')); };
for (const h of ['archive.org', 'iiif.archive.org']) setGap(h, 0);

// ---------- ouvrage synthétique : 6 pages de 2400 × 3200, rendues en 360 × 480
const PW = 2400, PH = 3200, IW = 360, IH = 480, sc = IW / PW;
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function words(txt, x, y, h = 60) { let cx = x; return txt.split(' ').map(w => { const ww = w.length * 34; const o = { x0: cx, y0: y, x1: cx + ww, y1: y + h, t: w }; cx += ww + 30; return o; }); }
const PAGES = [
  { lines: [words('CATALOGUE OF PAINTINGS', 300, 600)] },                                   // couverture
  { lines: [] },
  { plate: [400, 400, 1600, 1600], lines: [words('PLATE XII. REMBRANDT. — The Night Watch', 420, 2080)] },
  { plate: [300, 500, 1800, 1500], lines: [words('FRANS HALS. — Portrait of a Man', 320, 2080)] },
  { lines: [] },                                                                              // page blanche
  { lines: Array.from({ length: 40 }, (_, i) => words('lorem ipsum dolor sit amet consectetur adipiscing elit', 200, 200 + i * 70, 50)) },
];
function render(p) {
  const g = new Uint8Array(IW * IH); for (let i = 0; i < g.length; i++) g[i] = 232 + Math.floor(rnd() * 8);
  if (p.plate) { const [x, y, w, h] = p.plate.map(v => Math.round(v * sc)); for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) g[yy * IW + xx] = 50 + Math.floor(rnd() * 150); }
  for (const l of p.lines) for (const w of l) for (let yy = Math.round(w.y0 * sc); yy < Math.round(w.y1 * sc); yy++) for (let xx = Math.round(w.x0 * sc); xx < Math.round(w.x1 * sc); xx++) if (rnd() < .45) g[yy * IW + xx] = 30;
  return encodePNG(IW, IH, g);
}
const djvu = '<DjVuXML><BODY>' + PAGES.map((p, i) => `<OBJECT data="file://x/b_${i}.djvu" height="${PH}" type="image/x.djvu" width="${PW}"><HIDDENTEXT><PAGECOLUMN><REGION><PARAGRAPH>${p.lines.map(l => `<LINE>${l.map(w => `<WORD coords="${w.x0},${w.y1},${w.x1},${w.y0},${w.y1 - 5}">${w.t.replace(/&/g, '&amp;')}</WORD>`).join(' ')}</LINE>`).join('')}</PARAGRAPH></REGION></PAGECOLUMN></HIDDENTEXT></OBJECT>`).join('') + '</BODY></DjVuXML>';
const SVC = i => `https://iiif.archive.org/image/iiif/3/catalogue-1900%24${i}`;
const manifest = { '@context': 'http://iiif.io/api/presentation/3/context.json', type: 'Manifest', items: PAGES.map((_, i) => ({ id: `c${i}`, type: 'Canvas', width: PW, height: PH, label: { none: [`p. ${i}`] }, items: [{ type: 'AnnotationPage', items: [{ type: 'Annotation', motivation: 'painting', body: { id: SVC(i) + '/full/max/0/default.jpg', type: 'Image', width: PW, height: PH, service: [{ id: SVC(i), type: 'ImageService3' }] } }] }] })) };

// ---------- unités
const pages = parseDjvu(djvu);
ok('DjVu XML : 6 pages, dimensions et lignes', pages.length === 6 && pages[2].w === PW && pages[2].lines.length === 1 && pages[5].n > 300);
const im2 = decodePNG(render(PAGES[2]));
ok('PNG : lecture de l’image produite', im2.w === IW && im2.h === IH);
const pl = findPlates(pages[2], im2);
const tgt = PAGES[2].plate, near = (a, b, tol) => Math.abs(a - b) <= tol;
ok('planche repérée à sa place exacte (± 3 %)', pl.length === 1 && near(pl[0].x, tgt[0], 80) && near(pl[0].y, tgt[1], 80) && near(pl[0].w, tgt[2], 140) && near(pl[0].h, tgt[3], 140), pl);
ok('légende lue sous la planche', pl[0] && /REMBRANDT/.test(pl[0].caption || ''), pl[0]);
ok('page blanche : aucune planche', findPlates(pages[4], decodePNG(render(PAGES[4]))).length === 0);
ok('page de texte : aucune planche (le texte n’est pas une illustration)', findPlates(pages[5], decodePNG(render(PAGES[5]))).length === 0, findPlates(pages[5], decodePNG(render(PAGES[5]))));
const c = parseCaption('PLATE XII. REMBRANDT. — The Night Watch');
ok('légende : numéro de planche, artiste, titre', c.plate === 'PLATE XII.' && c.artist === 'Rembrandt' && c.title === 'The Night Watch', c);

// ---------- de bout en bout : catalogue d’amorce (La Ronde de nuit sans image), puis dépouillement de l’ouvrage
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'iab-')), out = path.join(tmp, 'catalog'), cards = path.join(tmp, 'cards.json');
fs.writeFileSync(cards, JSON.stringify([{ i: 0, k: 'a', n: 'Rembrandt' }, { i: 1, k: 'w', a: 0, n: 'The Night Watch', t: '1642' }]));
const calls = [];
const resp = (body, st = 200, type = 'application/json') => ({ ok: st < 400, status: st, headers: { get: () => null }, text: async () => typeof body === 'string' ? body : JSON.stringify(body), arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) });
setFetch(async url => {
  calls.push(url); const u = new URL(url);
  if (u.pathname.includes('/scrape')) return resp({ items: [{ identifier: 'catalogue-1900', title: 'Catalogue of paintings', year: '1900' }, { identifier: 'recent-1990', title: 'Modern catalogue', year: '1990' }], total: 2 });
  if (u.pathname === '/metadata/catalogue-1900') return resp({ metadata: { identifier: 'catalogue-1900', title: 'Catalogue of paintings', year: '1900', creator: 'Musée X' }, files: [{ name: 'catalogue-1900_djvu.xml' }, { name: 'catalogue-1900.pdf' }] });
  if (u.pathname === '/metadata/recent-1990') return resp({ metadata: { identifier: 'recent-1990', title: 'Modern catalogue', year: '1990' }, files: [{ name: 'recent-1990_djvu.xml' }] });
  if (u.pathname.endsWith('_djvu.xml')) return resp(djvu, 200, 'text/xml');
  if (u.pathname.endsWith('/manifest.json')) return resp(manifest);
  const m = decodeURIComponent(u.pathname).match(/catalogue-1900\$(\d+)\/full\/360,\/0\/gray\.png$/);
  if (m) return resp(render(PAGES[+m[1]]), 200, 'image/png');
  return resp({ error: 'not found' }, 404);
});
await run(['--out', out, '--sources', 'iab', '--seed', cards, '--minutes', '2', '--dumps', path.join(tmp, 'none')], { log: () => { } });
const st = JSON.parse(fs.readFileSync(path.join(out, 'meta', 'state.json'), 'utf8')).sources.iab;
ok('ouvrage récent (1990) écarté pour raison de droits', st.books.find(b => b.id === 'recent-1990')?.done === 'droits' && !calls.some(u => u.includes('recent-1990_djvu')));
ok('pages de texte courant non téléchargées (économie de requêtes)', !calls.some(u => /%245\/full|\$5\/full/.test(u)), calls.filter(u => /gray/.test(u)));
ok('2 illustrations repérées, 1 associée, 1 nouvelle fiche', st.plates === 2 && st.matched === 1 && st.created === 1, { p: st.plates, m: st.matched, c: st.created, n: st.nocap });
const all = readShard(out, 'f', 0).filter(Boolean);
const nw = all.find(r => /Night Watch/.test(r.t)), fh = all.find(r => /Portrait of a Man/.test(r.t || ''));
ok('La Ronde de nuit : image découpée (région IIIF), page et droits', nw && nw.img && nw.img.rg && nw.img.page === 'https://archive.org/details/catalogue-1900/page/n2' && /1900/.test(nw.img.lic) && showable(nw.img), nw && nw.img);
ok('adresse de l’image = découpe de la page exacte', nw && /catalogue-1900%242\/\d+,\d+,\d+,\d+\/!960,960\/0\/default\.jpg$/.test(imgUrl(nw.img)), nw && imgUrl(nw.img));
ok('source « illustration d’ouvrage » ajoutée à la fiche', nw && nw.src.some(s => s.s === 'iab' && s.id === 'catalogue-1900#n2'));
ok('nouvelle fiche d’après la légende : artiste et titre signalés à vérifier', fh && fh.a[0] === 'Frans Hals' && fh.inc.includes('titre') && fh.inc.includes('artiste') && fh.lu === 'légende océrisée', fh);
const s0 = readShard(out, 's', 0).filter(Boolean), sw = s0.find(r => /Night Watch/.test(r[1]));
ok('résumé : vignette découpée affichable', sw && sw[9] === 1 && /\/!400,400\//.test(sw[8]), sw);
const stats = JSON.parse(fs.readFileSync(path.join(out, 'meta', 'stats.json'), 'utf8'));
ok('tableau de suivi : volet « ouvrages d’Internet Archive »', stats.internet_archive && stats.internet_archive.ouvrages && stats.internet_archive.ouvrages.illustrations === 2, stats.internet_archive);
// reprise : un deuxième passage ne retraite pas l’ouvrage terminé
const n0 = calls.length; await run(['--out', out, '--sources', 'iab', '--minutes', '1', '--dumps', path.join(tmp, 'none')], { log: () => { } });
ok('reprise : ouvrage déjà dépouillé non retéléchargé', !calls.slice(n0).some(u => u.includes('_djvu.xml')));

// ---------- jeux de données complets (format des fichiers publiés)
const dd = path.join(tmp, 'dumps'); fs.mkdirSync(path.join(dd, 'walters'), { recursive: true }); fs.mkdirSync(path.join(dd, 'nga', 'data'), { recursive: true });
fs.writeFileSync(path.join(dd, 'walters', 'art.csv'), 'ObjectID,AccessionNumber,ObjectName,DateBeginYear,DateEndYear,DateText,Title,Dimensions,Medium,Style,Culture,Inscriptions,Classification,Period,ResourceURL,Description,CreditLine,Keywords,Provenance,Dynasty,Reign,GeographyID,RelatedObjects,Images,CollectionID,MuseumLocation,Creators,Exhibitions\n269,54.1561,statuettes (statues),-332,-30,late 4th-late 1st century BCE (Hellenistic),Dog,"H: 2 9/16 in. (6.5 cm)",bronze,,Greek,,,,https://purl.thewalters.org/art/54.1561,"<p>This seated dog wears a double collar.</p><p>For the latest information about this object, see the site.</p>",Walters,,"Dikran Kelekian, New York",,,,,,GRC|ROM,,2185,\n');
fs.writeFileSync(path.join(dd, 'walters', 'media.csv'), 'ObjectID,AccessionNumber,MediaXrefID,ImageURL,Filename,MediaType,MediaView,Rank,IsPrimary\n269,54.1561,1,https://art.thewalters.org/images/raw/dog.jpg,dog.jpg,Image,Front,1,1\n');
fs.writeFileSync(path.join(dd, 'walters', 'creators.csv'), 'id,sort_name,name,CreatorURL,gender,biography,date,CreatorArt\n2185,"Greek","Greek workshop",,,,,269\n');
const N = path.join(dd, 'nga', 'data');
fs.writeFileSync(path.join(N, 'objects.csv'), 'objectid,uuid,accessioned,accessionnum,locationid,title,displaydate,beginyear,endyear,visualbrowsertimespan,medium,dimensions,inscription,markings,attributioninverted,attribution,provenancetext,creditline,classification,subclassification,visualbrowserclassification,parentid,isvirtual,departmentabbr,portfolio,series,volume,watermarks,lastdetectedmodification,wikidataid,customprinturl\n7,u7,1,1937.1.6.b,,Madonna [middle panel],c. 1310,1310,1310,,tempera on panel,82 x 50 cm,,,,Giotto,"Provenance text",Kress,Painting,,painting,,0,,,,,,,Q20173186,\n8,u8,1,1937.1.6.c,,Saint [side panel],c. 1310,1310,1310,,tempera on panel,82 x 30 cm,,,,Giotto,,Kress,Painting,,painting,,0,,,,,,,Q20173186,\n');
fs.writeFileSync(path.join(N, 'published_images.csv'), 'uuid,iiifurl,iiifthumburl,viewtype,sequence,width,height,maxpixels,openaccess,created,modified,depictstmsobjectid,assistivetext\ni7,https://api.nga.gov/iiif/i7,x,primary,0,3000,4000,,1,,,7,\ni8,https://api.nga.gov/iiif/i8,x,primary,0,3000,4000,,0,,,8,\n');
fs.writeFileSync(path.join(N, 'constituents.csv'), 'constituentid,uuid,ulanid,preferreddisplayname,forwarddisplayname,lastname,displaydate,artistofngaobject,beginyear,endyear,visualbrowsertimespan,nationality,visualbrowsernationality,constituenttype,wikidataid\n1,c1,,"Giotto",Giotto,,,1,,,,,,individual,\n2,c2,,"Kress, Samuel",Samuel Kress,,,0,,,,,,individual,\n');
fs.writeFileSync(path.join(N, 'objects_constituents.csv'), 'objectid,constituentid,displayorder,roletype,role,prefix,suffix,displaydate,beginyear,endyear,country,zipcode\n7,1,1,artist,artist,,,,,,,\n7,2,2,owner,previous owner,,,1930-1937,,,,\n8,1,1,artist,artist,,,,,,,\n');
fs.writeFileSync(path.join(N, 'objects_terms.csv'), 'termid,objectid,termtype,term,visualbrowsertheme,visualbrowserstyle\n1,7,School,Italian,,\n');
const out2 = path.join(tmp, 'cat2');
await run(['--out', out2, '--sources', 'walters,nga', '--minutes', '2', '--dumps', dd], { log: () => { } });
const f2 = readShard(out2, 'f', 0).filter(Boolean);
const dog = f2.find(r => r.t === 'Dog'), p7 = f2.find(r => r.inv === '1937.1.6.b'), p8 = f2.find(r => r.inv === '1937.1.6.c');
ok('Walters : fiche, date av. J.-C., culture, image CC0, description nettoyée', dog && dog.y0 === -332 && dog.civ === 'Grèce antique' && showable(dog.img) && !/latest information/.test(dog.desc) && dog.a[0] === 'Greek workshop', dog);
ok('NGA : image IIIF compacte, CC0 seulement si accès ouvert', p7 && p7.img.iiif === 'https://api.nga.gov/iiif/i7' && !p7.img.u && showable(p7.img) && p8 && !showable(p8.img), [p7 && p7.img, p8 && p8.img]);
ok('NGA : historique des propriétaires et école', p7 && /Samuel Kress \(1930-1937\)/.test(p7.hist) && p7.ecole === 'Italian');
ok('NGA : deux panneaux partageant un identifiant Wikidata restent deux fiches distinctes', p7 && p8 && p7 !== p8 && f2.filter(r => r.src[0].s === 'nga').length === 2);
const st2 = JSON.parse(fs.readFileSync(path.join(out2, 'meta', 'state.json'), 'utf8')).sources;
await run(['--out', out2, '--sources', 'walters,nga', '--minutes', '2', '--dumps', dd], { log: () => { } });
const st3 = JSON.parse(fs.readFileSync(path.join(out2, 'meta', 'state.json'), 'utf8')).sources;
ok('jeu de données inchangé : pas de réimport', st3.walters.note === 'à jour' && st3.walters.imported === st2.walters.imported);
fs.appendFileSync(path.join(dd, 'walters', 'art.csv'), '270,54.2,vase,-500,-480,ca. 500 BCE,Amphora,,terracotta,,Greek,,,,,,,,,,,,,,,,,\n');
await run(['--out', out2, '--sources', 'walters', '--minutes', '2', '--dumps', dd], { log: () => { } });
const f3 = readShard(out2, 'f', 0).filter(Boolean);
ok('fichier publié modifié : mise à jour, nouvelle fiche ajoutée, sans doublon', f3.filter(r => r.t === 'Amphora').length === 1 && f3.filter(r => r.t === 'Dog').length === 1);
const s2 = JSON.parse(fs.readFileSync(path.join(out2, 'meta', 'stats.json'), 'utf8'));
ok('lots compressés et format annoncé au jeu', s2.format === 'gz' && fs.existsSync(path.join(out2, 'f', '0.json.gz')) && !fs.existsSync(path.join(out2, 'f', '0.json')));

// ---------- recherche automatique d’images puis vérification
const dd3 = path.join(tmp, 'dumps3'); fs.mkdirSync(path.join(dd3, 'walters'), { recursive: true });
fs.writeFileSync(path.join(dd3, 'walters', 'art.csv'), 'ObjectID,AccessionNumber,ObjectName,DateBeginYear,DateEndYear,DateText,Title,Dimensions,Medium,Style,Culture,Inscriptions,Classification,Period,ResourceURL,Description,CreditLine,Keywords,Provenance,Dynasty,Reign,GeographyID,RelatedObjects,Images,CollectionID,MuseumLocation,Creators,Exhibitions\n1,37.1,painting,1500,1510,ca. 1505,Madonna with Child,,oil,,,,,,,,,,,,,,,,,,,\n2,37.2,painting,1600,1600,1600,Still life,,oil,,,,,,,,,,,,,,,,,,,\n3,37.3,painting,1600,1600,1600,Kitchen scene,,oil,,,,,,,,,,,,,,,,,,,\n');
fs.writeFileSync(path.join(dd3, 'walters', 'media.csv'), 'ObjectID,AccessionNumber,MediaXrefID,ImageURL,Filename,MediaType,MediaView,Rank,IsPrimary\n2,37.2,1,https://art.thewalters.org/images/raw/ok.jpg,ok.jpg,Image,Front,1,1\n3,37.3,1,https://art.thewalters.org/images/raw/gone.jpg,gone.jpg,Image,Front,1,1\n');
fs.writeFileSync(path.join(dd3, 'walters', 'creators.csv'), 'id,sort_name,name,CreatorURL,gender,biography,date,CreatorArt\n');
const cards3 = path.join(tmp, 'cards3.json');
fs.writeFileSync(cards3, JSON.stringify([{ i: 0, k: 'a', n: 'Artiste Trois' }, { i: 1, k: 'w', a: 0, n: 'Portrait of a Lady with a Fan', t: '1650' }, { i: 2, k: 'a', n: 'Vincent van Gogh' }, { i: 3, k: 'w', a: 2, n: 'Sunflowers in a Vase', t: '1888' }, { i: 4, k: 'a', n: 'Pierre Inconnu' }, { i: 5, k: 'w', a: 4, n: 'Landscape with River', t: '1700' }]));
const heads = [];
setFetch(async (url, o = {}) => {
  const u = new URL(url);
  if (u.host === 'archive.org' && u.pathname.includes('/scrape')) return resp({ items: [
    { identifier: 'pl-1', title: 'Portrait of a Lady with a Fan', creator: 'Artiste Trois', date: '1650', licenseurl: 'https://creativecommons.org/publicdomain/zero/1.0/' },
    { identifier: 'ls-9', title: 'Landscape with River', creator: 'Someone Else', date: '1700', licenseurl: 'https://creativecommons.org/publicdomain/zero/1.0/' }] });
  if (u.host === 'query.wikidata.org') return resp({ results: { bindings: [{ item: { value: 'http://www.wikidata.org/entity/Q777' }, inv: { value: '37.1' }, collLabel: { value: 'Walters Art Museum' }, img: { value: 'http://commons.wikimedia.org/wiki/Special:FilePath/Madonna%20W.jpg' }, itemLabel: { value: 'Madonna and Child' }, date: { value: '1505-01-01T00:00:00Z' } }] } });
  if (u.host === 'commons.wikimedia.org' && u.searchParams.get('generator') === 'search') {
    const s = u.searchParams.get('gsrsearch');
    if (/Sunflowers/.test(s)) return resp({ query: { pages: { 1: { title: 'File:Van Gogh - Sunflowers.jpg', imageinfo: [{ url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/VG.jpg', thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/VG.jpg/960px-VG.jpg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:VG.jpg', mime: 'image/jpeg', width: 2000, height: 2500, extmetadata: { ObjectName: { value: 'Sunflowers in a Vase' }, Artist: { value: '<a>Vincent van Gogh</a>' }, DateTimeOriginal: { value: '1888' }, LicenseShortName: { value: 'Public domain' } } }] } } } });
    return resp({ query: { pages: {} } });
  }
  if (u.host === 'art.thewalters.org') { heads.push((o.method || 'GET') + ' ' + u.pathname); return u.pathname.endsWith('gone.jpg') ? { ok: false, status: 404, headers: { get: () => 'text/html' } } : { ok: true, status: 200, headers: { get: k => /type/i.test(k) ? 'image/jpeg' : '120000' } }; }
  return resp({}, 404);
});
for (const h of ['query.wikidata.org', 'commons.wikimedia.org', 'art.thewalters.org']) setGap(h, 0);
const out3 = path.join(tmp, 'cat3');
await run(['--out', out3, '--sources', 'walters,imgfind', '--seed', cards3, '--minutes', '2', '--dumps', dd3], { log: () => { } });
const f4 = readShard(out3, 'f', 0).filter(Boolean), by = t => f4.find(r => r.t === t);
const st4 = JSON.parse(fs.readFileSync(path.join(out3, 'meta', 'state.json'), 'utf8')).sources;
ok('image trouvée d’abord sur Internet Archive (titre, artiste, date identiques, CC0)', by('Portrait of a Lady with a Fan')?.img?.page === 'https://archive.org/details/pl-1' && /Internet Archive/.test(by('Portrait of a Lady with a Fan').img.via), by('Portrait of a Lady with a Fan'));
ok('artiste différent : image refusée', !by('Landscape with River')?.img);
ok('Wikidata par numéro d’inventaire + institution → image Commons, licence vérifiée ensuite', by('Madonna with Child')?.img?.file === 'Madonna W.jpg' && by('Madonna with Child').ext.wikidata === 'Q777' && st4.wikidata.commonsQ.length === 1, by('Madonna with Child'));
ok('Wikimedia Commons : titre + artiste, domaine public', /VG\.jpg/.test(by('Sunflowers in a Vase')?.img?.u || '') && /Commons/.test(by('Sunflowers in a Vase').img.via));
ok('fiches cherchées marquées (pas de nouvelle recherche avant 90 jours)', by('Landscape with River')?.it);
await run(['--out', out3, '--sources', 'imgcheck', '--minutes', '2', '--dumps', dd3], { log: () => { } });
await run(['--out', out3, '--sources', 'imgcheck', '--minutes', '2', '--dumps', dd3, '--reset', 'imgcheck'], { log: () => { } });
const f5 = readShard(out3, 'f', 0).filter(Boolean);
ok('vérification : image disponible confirmée', f5.find(r => r.t === 'Still life')?.img?.ck);
ok('vérification : image introuvable deux fois → retirée (conservée pour mémoire) et recherchée à nouveau', !f5.find(r => r.t === 'Kitchen scene').img && f5.find(r => r.t === 'Kitchen scene').img0?.why && !f5.find(r => r.t === 'Kitchen scene').it, f5.find(r => r.t === 'Kitchen scene'));

const pass = R.filter(r => r[1]).length; console.log(`RÉSULTAT ${pass} / ${R.length}`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(pass === R.length ? 0 : 1);
