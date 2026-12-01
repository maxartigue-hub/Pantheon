#!/usr/bin/env node
// Abonnement Mécène (4,99 €/mois, encaissé par Stripe) → avantages dans le jeu.
// À chaque passage (avec les notifications) :
//  1. lit les paiements Stripe terminés depuis le dernier passage ; chaque paiement porte l’identifiant du joueur
//     (client_reference_id, ajouté par le jeu au lien de paiement) ;
//  2. met à jour subs/{uid} : { sub, cus, st, end, t } — « end » = fin de la période payée + 2 jours de grâce ;
//     le jeu active les avantages tant que end est dans le futur ; seul ce script écrit (règle « write: if false ») ;
//  3. ajoute, si elle manque, la règle Firestore : chaque joueur lit seulement son propre abonnement ;
//  4. publie config/mecene { lien, portail } (lien de paiement et portail client Stripe) depuis les variables du dépôt.
// Secrets / variables GitHub : STRIPE_KEY (clé restreinte Stripe, lecture seule : Checkout Sessions et Subscriptions),
// FIREBASE_SA (déjà utilisé), MECENE_LIEN et MECENE_PORTAIL (variables du dépôt, non secrètes).
// Usage : node mecenes.mjs --modules /tmp/nm
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const A = {}; const av = process.argv.slice(2); for (let i = 0; i < av.length; i++) if (av[i].startsWith('--')) A[av[i].slice(2)] = av[i + 1] && !av[i + 1].startsWith('--') ? av[++i] : true;
const require = createRequire(path.resolve(A.modules || '/tmp/nm') + '/');
const SUM = process.env.GITHUB_STEP_SUMMARY, sum = m => { console.log(m); if (SUM) fs.appendFileSync(SUM, m + '\n'); };
const raw = process.env.FIREBASE_SA || '', KEY = (process.env.STRIPE_KEY || '').trim();
const LIEN = (process.env.MECENE_LIEN || '').trim(), PORTAIL = (process.env.MECENE_PORTAIL || '').trim();
if (!raw.trim()) { sum('Mécènes : secret FIREBASE_SA absent, rien à faire.'); process.exit(0); }
const sa = JSON.parse(raw);
const admin = require('firebase-admin');
admin.initializeApp({ credential: admin.credential.cert(sa), projectId: sa.project_id });
const db = admin.firestore(), now = Date.now(), GRACE = 2 * 864e5;

// 4. lien de paiement et portail (publics), lus par le jeu
const okUrl = u => /^https:\/\/(buy\.stripe\.com|billing\.stripe\.com|checkout\.stripe\.com)\//.test(u);
{
  const ref = db.doc('config/mecene'), cur = (await ref.get()).data() || {}, nx = {};
  if (LIEN && okUrl(LIEN) && cur.lien !== LIEN) nx.lien = LIEN;
  if (PORTAIL && okUrl(PORTAIL) && cur.portail !== PORTAIL) nx.portail = PORTAIL;
  if (Object.keys(nx).length) { await ref.set(nx, { merge: true }); sum('Mécènes : liens Stripe publiés dans config/mecene.'); }
  if ((LIEN && !okUrl(LIEN)) || (PORTAIL && !okUrl(PORTAIL))) sum('⚠️ MECENE_LIEN / MECENE_PORTAIL : adresse Stripe attendue (https://buy.stripe.com/… ou https://billing.stripe.com/…).');
}

// 3. règle Firestore : lecture de son propre abonnement, aucune écriture côté joueur
const BLOCK = `
    // Abonnement Mécène : chaque joueur lit le sien ; seul l’envoi automatique (compte de service) l’écrit
    match /subs/{uid} {
      allow read: if request.auth != null && request.auth.uid == uid;
      allow write: if false;
    }
`;
const meta = db.doc('meta/stripe'), M = (await meta.get()).data() || {};
let rulesOk = !!M.rules;
if (!rulesOk) {
  try {
    const rs = await admin.securityRules().getFirestoreRuleset();
    const src = rs.source.map(f => f.content).join('\n');
    if (/match\s+\/subs\/\{uid\}/.test(src)) rulesOk = true;
    else {
      const m = src.match(/match\s+\/databases\/\{database\}\/documents\s*\{[^\n]*\n/);
      if (!m) throw new Error('bloc « match /databases/{database}/documents » introuvable');
      const i = m.index + m[0].length;
      await admin.securityRules().releaseFirestoreRulesetFromSource(src.slice(0, i) + BLOCK + src.slice(i));
      rulesOk = true; sum('✅ Règles Firestore : lecture de l’abonnement Mécène ajoutée (le reste est inchangé).');
    }
    await meta.set({ rules: true }, { merge: true });
  } catch (e) { sum('⚠️ Règle Mécène non ajoutée automatiquement (' + e.message + '). À coller après « match /databases/{database}/documents { » :\n```' + BLOCK + '```'); }
}

if (!KEY) { sum('Mécènes : secret STRIPE_KEY absent — abonnements non vérifiés (voir pantheon-catalogue/README.md).'); process.exit(0); }
if (!/^(rk|sk)_(live|test)_/.test(KEY)) { sum('❌ STRIPE_KEY ne ressemble pas à une clé Stripe (rk_live_… attendue, clé restreinte en lecture seule).'); process.exit(1); }
const api = async (p, q = {}) => {
  const u = 'https://api.stripe.com/v1/' + p + (Object.keys(q).length ? '?' + new URLSearchParams(q) : '');
  for (let t = 0; t < 4; t++) {
    const r = await fetch(u, { headers: { Authorization: 'Bearer ' + KEY } });
    if (r.status === 429 || r.status >= 500) { await new Promise(s => setTimeout(s, 1500 * (t + 1))); continue; }
    const j = await r.json();
    if (!r.ok) throw new Error((j.error && j.error.message) || ('HTTP ' + r.status));
    return j;
  }
  throw new Error('Stripe indisponible');
};
const periodEnd = s => s.current_period_end || (s.items && s.items.data && s.items.data[0] && s.items.data[0].current_period_end) || 0;
const state = s => {
  const alive = ['active', 'trialing', 'past_due'].includes(s.status);
  return { sub: s.id, cus: typeof s.customer === 'string' ? s.customer : (s.customer && s.customer.id) || '', st: alive ? (s.cancel_at_period_end ? 'annule' : s.status) : s.status, end: alive ? periodEnd(s) * 1000 + GRACE : 0, t: now };
};

// 1. nouveaux paiements (avec l’identifiant du joueur)
let last = +M.last || 0, nNew = 0, maxC = last;
const found = new Map();
let after = null;
for (let page = 0; page < 20; page++) {
  const q = { limit: '100', status: 'complete', 'created[gt]': String(Math.max(0, last - 3600)) };
  if (after) q.starting_after = after;
  const j = await api('checkout/sessions', q);
  for (const c of j.data) {
    maxC = Math.max(maxC, c.created);
    const uid = String(c.client_reference_id || '');
    if (c.mode === 'subscription' && c.subscription && /^[A-Za-z0-9]{10,40}$/.test(uid)) found.set(uid, typeof c.subscription === 'string' ? c.subscription : c.subscription.id);
  }
  if (!j.has_more || !j.data.length) break;
  after = j.data[j.data.length - 1].id;
}
// 2. état de chaque abonnement (nouveaux, et ceux déjà connus)
const known = await db.collection('subs').get();
const todo = new Map(known.docs.map(d => [d.id, d.get('sub')]));
for (const [u, s] of found) { if (todo.get(u) !== s) nNew++; todo.set(u, s); }
let act = 0, upd = 0, err = 0;
for (const [uid, sid] of todo) {
  if (!sid) continue;
  try {
    const s = await api('subscriptions/' + encodeURIComponent(sid));
    const nx = state(s), ref = db.doc('subs/' + uid), cur = known.docs.find(d => d.id === uid);
    const c = cur ? cur.data() : null;
    if (!c || c.sub !== nx.sub || c.st !== nx.st || c.end !== nx.end) { await ref.set(nx); upd++; }
    if (nx.end > now) act++;
  } catch (e) { err++; console.log('abonnement', sid, e.message); }
}
await meta.set({ last: maxC, t: now }, { merge: true });
sum(`Mécènes : ${act} abonnement(s) actif(s) · nouveaux paiements : ${nNew} · fiches mises à jour : ${upd} · erreurs : ${err} · règle : ${rulesOk ? 'ok' : 'à ajouter'}`);
process.exit(0);
