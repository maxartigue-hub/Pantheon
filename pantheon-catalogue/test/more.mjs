// Tests hors ligne : Rijksmuseum (OAI-PMH / EDM), Victoria and Albert Museum (API v2), SMK (API v1), base Joconde (export).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setFetch, setGap } from '../lib/http.mjs';
import { run } from '../collect.mjs';
import { readShard } from '../lib/store.mjs';
import { showable, imgUrl } from '../lib/schema.mjs';

const R = []; const ok = (n, v, x) => { R.push([n, !!v]); console.log((v ? '  OK  ' : '  KO  ') + n + (x !== undefined && !v ? ' → ' + JSON.stringify(x).slice(0, 400) : '')); };
for (const h of ['data.rijksmuseum.nl', 'api.vam.ac.uk', 'api.smk.dk']) setGap(h, 0);
const resp = (b, st = 200) => ({ ok: st < 400, status: st, headers: { get: () => null }, text: async () => typeof b === 'string' ? b : JSON.stringify(b) });
const edm = (id, inv, title, creator, date) => `<record><header><identifier>https://id.rijksmuseum.nl/${id}</identifier><datestamp>2024-08-30T14:20:05Z</datestamp></header><metadata><rdf:RDF><ore:Aggregation rdf:about="https://id.rijksmuseum.nl/${id}#aggregation"><edm:aggregatedCHO><edm:ProvidedCHO rdf:about="https://id.rijksmuseum.nl/${id}"><dc:identifier>${inv}</dc:identifier><dc:title xml:lang="nl">Titel</dc:title><dc:title xml:lang="en">${title}</dc:title><dc:creator rdf:resource="https://id.rijksmuseum.nl/2103429"/><dc:type rdf:resource="https://id.rijksmuseum.nl/2208"/><dcterms:created xml:lang="en">${date}</dcterms:created><dcterms:extent>453.5cm x 379.5cm</dcterms:extent></edm:ProvidedCHO></edm:aggregatedCHO><edm:provider>Rijksmuseum</edm:provider><edm:rights rdf:resource="http://creativecommons.org/publicdomain/mark/1.0/"/><edm:isShownBy><edm:WebResource rdf:about="https://iiif.micr.io/AbCdE/full/max/0/default.jpg"/></edm:isShownBy><edm:isShownAt><edm:WebResource rdf:about="https://www.rijksmuseum.nl/nl/collectie/${inv}"><dc:format>text/html</dc:format></edm:WebResource></edm:isShownAt></ore:Aggregation><rdf:Description rdf:about="https://id.rijksmuseum.nl/2103429"><skos:prefLabel xml:lang="en">${creator}</skos:prefLabel></rdf:Description><rdf:Description rdf:about="https://id.rijksmuseum.nl/2208"><skos:prefLabel>schilderijen</skos:prefLabel><skos:prefLabel xml:lang="en">paintings</skos:prefLabel></rdf:Description></rdf:RDF></metadata></record>`;
let vamCalls = 0;
setFetch(async url => {
  const u = new URL(url), q = u.searchParams;
  if (u.host === 'data.rijksmuseum.nl') {
    if (!q.get('resumptionToken')) return resp(`<OAI-PMH><ListRecords>${edm(200107928, 'SK-C-5', 'The Night Watch', 'Rembrandt van Rijn', '1642')}${edm(200108293, 'SK-C-109', 'Italian Landscape with a Draughtsman', 'Jan Both', 'c. 1650')}<resumptionToken completeListSize="3">TOKEN2</resumptionToken></ListRecords></OAI-PMH>`);
    return resp(`<OAI-PMH><ListRecords>${edm(200100001, 'SK-A-1', 'The Milkmaid', 'Johannes Vermeer', 'c. 1660')}<resumptionToken completeListSize="3"></resumptionToken></ListRecords></OAI-PMH>`);
  }
  if (u.host === 'api.vam.ac.uk') {
    vamCalls++; const a = +q.get('year_made_from'), b = +q.get('year_made_to');
    if (a <= -2900 && b >= -2600) return resp({ info: { record_count: 20000, pages: 200 }, records: [] });
    if (a <= 1605 && b >= 1605) return resp({ info: { record_count: 2, pages: 1 }, records: [
      { systemNumber: 'O1', accessionNumber: 'B.370:1', objectType: 'Cabinet', _primaryTitle: 'Cabinet on stand', _primaryMaker: { name: 'Unknown', association: 'maker' }, _primaryDate: '1600-1610', _primaryPlace: 'Antwerp', _images: { _iiif_image_base_url: 'https://framemark.vam.ac.uk/collections/2014GV9658/' } },
      { systemNumber: 'O2', accessionNumber: 'C.12', objectType: 'Dish', _primaryTitle: '', _primaryMaker: { name: 'Bernard Palissy', association: 'attributed to' }, _primaryDate: '1605', _primaryPlace: 'France', _images: {} }] });
    return resp({ info: { record_count: 0, pages: 0 }, records: [] });
  }
  if (u.host === 'api.smk.dk') return resp({ offset: 0, rows: 1000, found: 2, items: [
    { object_number: 'KMS1', titles: [{ title: 'Kampen mellem titanerne', language: 'da' }, { title: 'The Fall of the Titans', language: 'en' }], production: [{ creator: 'Cornelis Cornelisz. van Haarlem' }], production_date: [{ start: '1588-01-01', end: '1590-12-31', period: '1588-1590' }], object_names: [{ name: 'Maleri' }], techniques: ['Olie på lærred'], public_domain: true, has_image: true, image_iiif_id: 'https://iip.smk.dk/iiif/jp2/KMS1.tif.jp2', image_width: 4000, image_height: 3000, frontend_url: 'https://open.smk.dk/artwork/image/KMS1' },
    { object_number: 'KMS9999', titles: [{ title: 'Moderne værk' }], production: [{ creator: 'Living Artist' }], production_date: [{ start: '1990', end: '1990', period: '1990' }], object_names: [{ name: 'Maleri' }], public_domain: false, has_image: true, image_thumbnail: 'https://iip-thumb.smk.dk/x.jpg' }] });
  return resp({}, 404);
});
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'more-')), out = path.join(tmp, 'catalog'), dd = path.join(tmp, 'dumps');
fs.mkdirSync(path.join(dd, 'joconde'), { recursive: true });
fs.writeFileSync(path.join(dd, 'joconde', 'joconde.jsonl'), [
  { reference: '000PE001234', titre: 'Les Glaneuses', auteur: 'MILLET Jean-François (peintre)', date_creation: '1857', domaine: ['peinture'], denomination: 'tableau', materiaux_techniques: 'huile sur toile', mesures: 'H. 83.5 ; L. 110', nom_officiel_musee: "musée d'Orsay", ville: 'Paris', numero_inventaire: 'RF 592', ancienne_appartenance: 'Mme Pommery ; legs 1890', ecole_pays: 'France', periode_de_creation: '3e quart 19e siècle' },
  { reference: '07380012345', denomination: 'statuette', domaine: ['archéologie'], epoque: 'Egypte ancienne ; Nouvel Empire', materiaux_techniques: 'bronze', nom_officiel_musee: 'musée X', ville: 'Lyon', numero_inventaire: 'E 501', manquant: 'oui' }
].map(o => JSON.stringify(o)).join('\n') + '\n');
await run(['--out', out, '--sources', 'rijks,vam,smk,joconde', '--minutes', '2', '--dumps', dd], { log: () => { } });
const all = readShard(out, 'f', 0).filter(Boolean), by = t => all.find(r => r.t === t), st = JSON.parse(fs.readFileSync(path.join(out, 'meta', 'state.json'), 'utf8')).sources;
const nw = by('The Night Watch');
ok('Rijksmuseum : titre anglais, créateur résolu, type, dimensions', nw && nw.a[0] === 'Rembrandt van Rijn' && nw.c === 'peinture' && nw.dim === '453.5cm x 379.5cm' && nw.inv === 'SK-C-5', nw);
ok('Rijksmuseum : image IIIF (micr.io) du domaine public', nw && nw.img.iiif === 'https://iiif.micr.io/AbCdE' && showable(nw.img) && /iiif\.micr\.io\/AbCdE\/full\/!960,960/.test(imgUrl(nw.img)));
ok('Rijksmuseum : jeton de reprise suivi jusqu’au bout (3 fiches)', st.rijks.done && st.rijks.imported === 3 && st.rijks.total === 3, st.rijks);
const cab = by('Cabinet on stand'), dish = all.find(r => r.inv === 'C.12');
ok('V&A : fiches, artiste « Unknown » écarté, attribution signalée', cab && !cab.a && dish && dish.a[0] === 'Bernard Palissy' && dish.inc.includes('artiste'));
ok('V&A : image protégée → lien seulement', cab && cab.img && !showable(cab.img));
ok('V&A : tranche saturée coupée en deux', st.vam.slices.some(s => s.done === 'coupée'));
const kms = all.find(r => r.inv === 'KMS1'), mod = all.find(r => r.inv === 'KMS9999');
ok('SMK : titre anglais, dates, image libre si domaine public seulement', kms && kms.t === 'The Fall of the Titans' && kms.y0 === 1588 && kms.y1 === 1590 && showable(kms.img) && mod && !showable(mod.img), [kms, mod]);
const gl = by('Les Glaneuses'), eg = all.find(r => r.inv === 'E 501');
ok('Joconde : auteur remis dans l’ordre, musée, inventaire, historique', gl && gl.a[0] === 'Jean-François Millet' && gl.inst === "musée d'Orsay, Paris" && gl.inv === 'RF 592' && /Pommery/.test(gl.hist) && gl.ecole === 'France', gl);
ok('Joconde : objet sans titre (dénomination), civilisation, objet manquant signalé', eg && eg.t === 'statuette' && eg.civ === 'Égypte ancienne' && /manquant/.test(eg.etat), eg);
const pass = R.filter(r => r[1]).length; console.log(`RÉSULTAT ${pass} / ${R.length}  (V&A : ${vamCalls} requêtes)`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(pass === R.length ? 0 : 1);
