// Vérification de la correspondance entre une fiche et une image trouvée ailleurs (titre, artiste, date, institution).
// Règle : on n’associe une image que si l’objet est le même avec une confiance élevée ; sinon rien (jamais « une image approchante »).
import { tokens, strip } from './util.mjs';

const jacc = (a, b) => { const A = new Set(a), B = new Set(b); if (!A.size || !B.size) return 0; let i = 0; for (const x of A) if (B.has(x)) i++; return i / (A.size + B.size - i); };
const GENERIC = new Set(['untitled', 'portrait', 'landscape', 'study', 'sketch', 'head', 'figure', 'view', 'vase', 'bowl', 'plate', 'fragment', 'sans', 'titre', 'etude', 'paysage', 'tete', 'vue']);
/**
 * rec : fiche du catalogue ; c : candidat {title, creators[], year, inst, inv}
 * → {ok, score, why}
 */
export function sameObject(rec, c) {
  const rt = tokens(rec.t), rtf = tokens(rec.tf), ct = tokens(c.title);
  const tScore = Math.max(jacc(rt, ct), jacc(rtf, ct));
  const informative = [...new Set([...rt, ...rtf])].filter(w => !GENERIC.has(w) && !/^\d+$/.test(w)).length;
  const ra = (rec.a || []).flatMap(a => tokens(a)).filter(w => w.length >= 3), ca = (c.creators || []).flatMap(a => tokens(a)).filter(w => w.length >= 3);
  const aOk = ra.length && ca.length ? ra.some(w => ca.includes(w)) : null;
  const yOk = rec.y0 != null && c.year != null ? Math.abs(rec.y0 - c.year) <= 5 || (rec.y1 != null && c.year >= rec.y0 - 2 && c.year <= rec.y1 + 2) : null;
  const invOk = rec.inv && c.inv ? String(rec.inv).replace(/\s+/g, '').toLowerCase() === String(c.inv).replace(/\s+/g, '').toLowerCase() : null;
  const instOk = rec.inst && c.inst ? jacc(tokens(rec.inst), tokens(c.inst)) >= .34 || tokens(c.inst).some(w => w.length > 4 && tokens(rec.inst).includes(w)) : null;
  // identifiant d’inventaire + institution : preuve la plus forte
  if (invOk && instOk) return { ok: true, score: 1, why: 'même institution et même numéro d’inventaire' };
  if (invOk === true && instOk === null && tScore >= .5) return { ok: true, score: .9, why: 'même numéro d’inventaire et titre proche' };
  if (aOk === false || yOk === false || (invOk === false && instOk === true)) return { ok: false, score: 0, why: aOk === false ? 'artiste différent' : yOk === false ? 'date incompatible' : 'autre numéro d’inventaire' };
  if (tScore >= .99 && aOk && informative >= 1 && yOk !== false) return { ok: true, score: .85 + (yOk ? .1 : 0), why: `titre identique, même artiste${yOk ? ', même date' : ''}` };
  if (tScore >= .75 && aOk && yOk && informative >= 2) return { ok: true, score: .8, why: 'titre très proche, même artiste, même date' };
  return { ok: false, score: tScore, why: 'correspondance insuffisante' };
}
export const plain = s => strip(String(s || '').replace(/<[^>]+>/g, ' '), 300);
