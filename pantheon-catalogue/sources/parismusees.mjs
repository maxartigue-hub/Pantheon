// Paris Musées — peintures des quatorze musées de la Ville de Paris.
// Leurs reproductions sont en Open Content (CC0) et ont été versées sur Wikimedia Commons et Wikidata (partenariat Paris Musées –
// Wikimédia France) : on les lit sur Wikidata, musée par musée, avec la même fiche que la source Wikidata (mêmes clés, donc
// pas de doublon quand la collecte générale de Wikidata arrive aux mêmes tableaux). Images : fichiers Commons (libres).
// Le portail parismuseescollections.paris.fr demande 10 s entre deux pages et son API une clé : Wikidata est plus direct.
import { get } from '../lib/http.mjs';
import { mapRow } from './wikidata.mjs';

/** musées de Paris Musées (identifiants Wikidata relevés lors du versement des peintures sur Commons, 2021) */
export const PM = {
  Q820892: 'Petit Palais', Q59546080: 'Musée des Beaux-Arts de la Ville de Paris', Q640447: 'Musée Carnavalet', Q2599177: 'Maison de Victor Hugo',
  Q1572452: 'Musée Cognacq-Jay', Q2714932: 'Musée de la Vie romantique', Q547789: 'Maison de Balzac', Q857276: 'Musée d’Art moderne de Paris',
  Q1667022: 'Musée Cernuschi', Q2613771: 'Musée Zadkine'
};
const TYPES = 'wd:Q3305213 wd:Q134194 wd:Q79218 wd:Q132137';
const LIMIT = 3000;
const LANG = 'fr,mul,en';
function query(m, off) {
  return `SELECT ?item ?itemLabel ?itemDescription (SAMPLE(?ti) AS ?orig) (SAMPLE(?img) AS ?image) (SAMPLE(?inc2) AS ?date) (SAMPLE(?prec) AS ?precision)
 (GROUP_CONCAT(DISTINCT ?creatorLabel; separator="|") AS ?creators) (SAMPLE(?collLabel) AS ?collection) (SAMPLE(?inv) AS ?inventory)
 (GROUP_CONCAT(DISTINCT ?matLabel; separator="|") AS ?materials) (SAMPLE(?movLabel) AS ?movement) (SAMPLE(?genreLabel) AS ?genre)
 (SAMPLE(?h) AS ?height) (SAMPLE(?hu) AS ?hunit) (SAMPLE(?w) AS ?width) (SAMPLE(?wu) AS ?wunit)
WHERE {
 VALUES ?cls { ${TYPES} } ?item wdt:P31 ?cls ; wdt:P195 wd:${m} .
 BIND(wd:${m} AS ?coll)
 OPTIONAL { ?item p:P571/psv:P571 [ wikibase:timeValue ?inc2 ; wikibase:timePrecision ?prec ] }
 OPTIONAL { ?item wdt:P1476 ?ti } OPTIONAL { ?item wdt:P18 ?img } OPTIONAL { ?item wdt:P170 ?creator }
 OPTIONAL { ?item wdt:P217 ?inv } OPTIONAL { ?item wdt:P186 ?mat } OPTIONAL { ?item wdt:P135 ?mov } OPTIONAL { ?item wdt:P136 ?genre }
 OPTIONAL { ?item p:P2048/psv:P2048 [ wikibase:quantityAmount ?h ; wikibase:quantityUnit ?hu ] }
 OPTIONAL { ?item p:P2049/psv:P2049 [ wikibase:quantityAmount ?w ; wikibase:quantityUnit ?wu ] }
 SERVICE wikibase:label { bd:serviceParam wikibase:language "${LANG}". }
} GROUP BY ?item ?itemLabel ?itemDescription ORDER BY ?item LIMIT ${LIMIT}${off ? ' OFFSET ' + off : ''}`;
}
/** autres musées rattachés à Paris Musées sur Wikidata (exploitant, organisation mère ou « fait partie de ») */
const MORE = `SELECT DISTINCT ?m WHERE { ?pm rdfs:label "Paris Musées"@fr . { ?m wdt:P137 ?pm } UNION { ?m wdt:P749 ?pm } UNION { ?m wdt:P361 ?pm } }`;
const sparql = q => get(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(q)}`, { src: 'parismusees', timeout: 75000, tries: 3 });

export default async function parismusees(ctx) {
  const S = ctx.S;
  if (!S.queue) {
    const ms = new Set(Object.keys(PM));
    const j = await sparql(MORE);
    for (const b of j?.results?.bindings || []) { const q = (b.m.value.match(/Q\d+$/) || [])[0]; if (q) ms.add(q); }
    S.queue = [...ms].map(m => ({ m, off: 0 })); S.planned = S.queue.length; S.musees = [...ms];
  }
  const W = ctx.store.src('wikidata'); W.commonsQ ||= [];
  while (S.queue.length && Date.now() < ctx.until) {
    const t = S.queue[0];
    const j = await sparql(query(t.m, t.off));
    if (!j || !j.results) { S.errors++; t.err = (t.err || 0) + 1; S.queue.push(S.queue.shift()); if (t.err > 3) { S.queue.pop(); (S.failed ||= []).push(t); } await ctx.checkpoint(); continue; }
    const rows = j.results.bindings || [];
    for (const b of rows) {
      S.seen++; const r = mapRow(b, 'Q3305213'); if (!r) continue;
      if (!r.inst) r.inst = PM[t.m] || null;
      const o = ctx.put(r);
      if (o.op === 'add') { S.imported++; if (r.img) { S.images++; if (W.commonsQ.length < 300000) W.commonsQ.push(o.k); } } else if (o.op === 'merge' || o.op === 'update') S.merged++;
    }
    S.queue.shift(); S.bucketsDone = (S.bucketsDone || 0) + 1;
    if (rows.length >= LIMIT) S.queue.unshift({ ...t, off: t.off + LIMIT });
    await ctx.checkpoint();
  }
  if (!S.queue.length) S.done = true;
  ctx.log(`Paris Musées : ${S.imported} fiches ajoutées, ${S.merged} déjà connues, ${S.queue.length} requêtes restantes`);
}
