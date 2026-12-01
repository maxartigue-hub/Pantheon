// Amorce : les cartes du jeu (peintres et œuvres) deviennent des références « identifiées ».
// Elles n’ont pas encore de fiche de musée : la première fiche correspondante trouvée (Wikidata, musée…) les complète.
import fs from 'node:fs';
import { record } from '../lib/schema.mjs';

export default async function pantheon(ctx) {
  const S = ctx.S, file = ctx.cfg.seed;
  if (!file || S.done) return;
  let A; try { A = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { S.note = 'fichier des cartes introuvable : ' + file; return; }
  const P = new Map(A.filter(a => a.k === 'a').map(a => [a.i, a]));
  for (const w of A.filter(a => a.k === 'w')) {
    const p = P.get(w.a); S.seen++;
    const r = record({ st: 'r', t: w.n, a: p ? [p.n] : [], d: w.t || null, cat: undefined, catLabels: [w.n], src: { s: 'pantheon', id: 'w' + w.i, u: null, carte: w.i }, inc: ['catégorie'] });
    if (!/(fresque|sculpt|statue|mosa|tapisser|retable|gravure|estampe)/i.test(w.n)) r.c = 'peinture';
    const o = ctx.put(r); if (o.op === 'add') S.imported++;
  }
  S.total = S.seen; S.done = true;
  ctx.log(`Amorce : ${S.imported} références issues des cartes du jeu`);
}
