#!/usr/bin/env node
// Notifications PANTHÉON envoyées appli fermée (Web Push), toutes les 10 minutes par GitHub Actions.
// - Clé d’envoi (VAPID) : dérivée de la clé du compte de service (rien de secret n’est stocké) ;
//   la clé publique est publiée dans config/push pour que le jeu puisse s’abonner.
// - Règles Firestore : ajoute, si elle manque, l’autorisation pour push/{uid} (chaque joueur n’écrit que son abonnement),
//   sans rien changer au reste des règles publiées.
// - Envois : « 10 packs pleins » (push.pf arrivé à échéance), et chaque nouvelle annonce (config/news) une seule fois.
// Besoin : secret GitHub FIREBASE_SA (clé de compte de service Firebase, au format JSON).
// Usage : node notifs.mjs --modules /tmp/nm
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const A = {}; const av = process.argv.slice(2); for (let i = 0; i < av.length; i++) if (av[i].startsWith('--')) A[av[i].slice(2)] = av[i + 1] && !av[i + 1].startsWith('--') ? av[++i] : true;
const require = createRequire(path.resolve(A.modules || '/tmp/nm') + '/');
const SUM = process.env.GITHUB_STEP_SUMMARY, sum = m => { console.log(m); if (SUM) fs.appendFileSync(SUM, m + '\n'); };
const raw = process.env.FIREBASE_SA || '';
if (!raw.trim()) { sum('Notifications : secret FIREBASE_SA absent, rien à faire (voir pantheon-catalogue/README.md).'); process.exit(0); }
let sa; try { sa = JSON.parse(raw); } catch { sum('❌ Le secret FIREBASE_SA n’est pas un JSON valide : recollez tout le contenu du fichier de clé.'); process.exit(1); }
if (!sa.private_key || !sa.client_email) { sum('❌ Le secret FIREBASE_SA ne ressemble pas à une clé de compte de service (private_key, client_email manquants).'); process.exit(1); }

const admin = require('firebase-admin'), webpush = require('web-push');
admin.initializeApp({ credential: admin.credential.cert(sa), projectId: sa.project_id });
const db = admin.firestore();
const now = Date.now();

// 1. clé d’envoi (VAPID) : dérivée de la clé du compte de service, donc jamais stockée nulle part ;
//    seule la partie publique est publiée (config/push), pour que le jeu puisse s’abonner
const b64u = b => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const vk = crypto.createHmac('sha256', sa.private_key).update('pantheon-vapid-1').digest();
const ecdh = crypto.createECDH('prime256v1'); ecdh.setPrivateKey(vk);
const v = { pub: b64u(ecdh.getPublicKey(null, 'uncompressed')), priv: b64u(vk) };
const cref = db.doc('config/push'), cp = (await cref.get()).data() || {};
if (cp.vapid !== v.pub) { await cref.set({ vapid: v.pub }, { merge: true }); sum('Clé publique d’envoi publiée dans config/push.'); }
webpush.setVapidDetails('https://pantheonpack.com', v.pub, v.priv);

// 2. règles Firestore : autorisation des abonnements, ajoutée une seule fois
const BLOCK = `
    // Abonnements aux notifications (appli fermée) : chaque joueur n’écrit que le sien ; lus par l’envoi automatique (compte de service)
    match /push/{uid} {
      allow read, delete: if request.auth != null && request.auth.uid == uid;
      allow create, update: if request.auth != null && request.auth.uid == uid
        && request.resource.data.keys().hasOnly(['s', 'pf', 'pk', 'an', 't'])
        && request.resource.data.s is string && request.resource.data.s.size() < 2000
        && request.resource.data.pf is number;
    }
`;
let rulesOk = !!cp.rules;
if (!rulesOk) {
  try {
    const rs = await admin.securityRules().getFirestoreRuleset();
    const src = rs.source.map(f => f.content).join('\n');
    if (/match\s+\/push\/\{uid\}/.test(src)) rulesOk = true;
    else {
      const m = src.match(/match\s+\/databases\/\{database\}\/documents\s*\{[^\n]*\n/);
      if (!m) throw new Error('bloc « match /databases/{database}/documents » introuvable dans les règles publiées');
      const i = m.index + m[0].length, next = src.slice(0, i) + BLOCK + src.slice(i);
      await admin.securityRules().releaseFirestoreRulesetFromSource(next);
      rulesOk = true; sum('✅ Règles Firestore : autorisation des abonnements ajoutée (le reste des règles est inchangé).');
    }
    if (rulesOk) await cref.set({ rules: true }, { merge: true });
  } catch (e) {
    sum('⚠️ Règles Firestore non modifiables automatiquement (' + (e.code || '') + ' ' + e.message + ').\nÀ coller dans Firestore → Règles, juste après la ligne « match /databases/{database}/documents { » :\n```' + BLOCK + '```');
  }
}

// 3. envois
const PAYLOAD = {
  packs: { title: 'PANTHÉON · vos 10 packs sont prêts', body: 'Votre stock est plein : venez les ouvrir pour ne pas perdre de packs.', tag: 'packs', url: 'https://pantheonpack.com/' },
};
let sent = 0, gone = 0, fail = 0;
async function send(doc, p, ttl) {
  let sub; try { sub = JSON.parse(doc.get('s')); } catch { await doc.ref.delete(); gone++; return false; }
  try { await webpush.sendNotification(sub, JSON.stringify(p), { TTL: ttl, urgency: 'normal', topic: p.tag }); sent++; return true; }
  catch (e) { if (e.statusCode === 404 || e.statusCode === 410) { await doc.ref.delete(); gone++; } else { fail++; console.log('échec', e.statusCode || '', String(e.body || e.message).slice(0, 160)); } return false; }
}
// 3a. packs pleins : échéance passée, pas encore prévenu
const due = await db.collection('push').where('pf', '>', 0).where('pf', '<=', now).get();
for (const d of due.docs) {
  if (d.get('pk') !== false && now - d.get('pf') < 12 * 3600e3) await send(d, PAYLOAD.packs, 6 * 3600);
  await d.ref.set({ pf: 0 }, { merge: true });
}
// 3b. annonces : chaque nouvelle annonce une fois (la première fois, on retient seulement la dernière annonce)
const nd = (await db.doc('config/news').get()).data();
const nt = nd && nd.t && nd.t.toMillis ? nd.t.toMillis() : +(nd && nd.t) || 0;
let ann = 0;
if (nt && cp.news == null) await cref.set({ news: nt }, { merge: true });
else if (nt && nt > cp.news) {
  await cref.set({ news: nt }, { merge: true });
  if (nd.m && now - nt < 48 * 3600e3) {
    const all = await db.collection('push').get(), p = { title: 'PANTHÉON · annonce', body: String(nd.m).slice(0, 180), tag: 'news', url: 'https://pantheonpack.com/' };
    for (const d of all.docs) if (d.get('an') !== false && await send(d, p, 24 * 3600)) ann++;
  }
}
const total = (await db.collection('push').count().get()).data().count;
sum(`Notifications : ${total} appareil(s) abonné(s) · packs pleins prévenus : ${due.size} · annonce envoyée à ${ann} · abonnements expirés retirés : ${gone} · échecs : ${fail} · règles : ${rulesOk ? 'ok' : 'à ajouter'}`);
process.exit(0);
