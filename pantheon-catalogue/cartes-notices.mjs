#!/usr/bin/env node
// Notices des œuvres, préparées une fois pour tous les visiteurs.
// Ouvre le jeu dans Chrome sans écran et lance sa propre recherche de notice (ntcFind : Wikipédia FR, article relié par Wikidata
// ou titre vérifié — nom du peintre et vocabulaire de la peinture présents dans l’article), pour toutes les œuvres d’origine
// et un échantillon des œuvres ajoutées. Rien n’est rédigé : seul le début de l’article est repris, avec sa source.
// Écrit cartes/notices.json ({ genere, notices: { clé: [langue, titre de l’article, texte] } }).
// Usage : node cartes-notices.mjs --root . [--minutes 45] [--echantillon 300] [--modules /tmp/pp]
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';

const A = {}; const av = process.argv.slice(2); for (let i = 0; i < av.length; i++) if (av[i].startsWith('--')) A[av[i].slice(2)] = av[i + 1] && !av[i + 1].startsWith('--') ? av[++i] : true;
const root = path.resolve(A.root || '.'), minutes = +(A.minutes || 55), sample = +(A.echantillon || 300);
const require = createRequire(path.resolve(A.modules || '/tmp/pp') + '/');
const puppeteer = require('puppeteer-core');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css' };
const srv = http.createServer((q, r) => {
  const f = path.join(root, decodeURIComponent(q.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
}).listen(8124);

const t0 = Date.now(), log = m => console.log(`[${Math.round((Date.now() - t0) / 1000)} s] ${m}`);
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage();
page.on('pageerror', e => log('erreur de page : ' + e.message));
await page.setUserAgent('PantheonCatalogue/1.0 (https://pantheonpack.com ; notices des œuvres, une fois par semaine) ' + (process.env.CONTACT || ''));
const ST = {}; page.on('response', r => { try { const h = new URL(r.url()).host; if (/wiki/.test(h)) { const k = h + ' ' + r.status(); ST[k] = (ST[k] || 0) + 1; } } catch { } });
await page.goto('http://localhost:8124/index.html', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => typeof ntcFind === 'function' && typeof A !== 'undefined' && A.length > 1000 && typeof C23 !== 'undefined' && C23.ok, { timeout: 180000 });
log(`jeu chargé : ${await page.evaluate(() => A.length)} cartes`);
// la recherche d’images du jeu est mise en pause : toutes les requêtes vont aux notices, à un rythme que Wikimédia accepte
await page.evaluate(() => { try { WKOFF = true; if (typeof W3BG != 'undefined') { W3BG.on = false; W3BG.q.length = 0; } } catch (e) { } });

// file d’attente : toutes les œuvres d’origine, puis un échantillon régulier des œuvres ajoutées (Wikidata et musées)
const queue = await page.evaluate(n => {
  const core = A.filter(a => !a.x && a.k == 'w').map(a => a.i), add = A.filter(a => a.x && a.k == 'w'), st = Math.max(1, Math.floor(add.length / n));
  const s = []; for (let i = 0; i < add.length && s.length < n; i += st) s.push(add[i].i);
  return { core, sample: s };
}, sample);
log(`${queue.core.length} œuvres d’origine, échantillon de ${queue.sample.length} œuvres ajoutées`);

let old = {}; try { old = JSON.parse(fs.readFileSync(path.join(root, 'cartes', 'notices.json'), 'utf8')).notices || {}; } catch { }
const out = {}, seen = new Set(), stat = { core: [0, 0], ajout: [0, 0], wikidata: [0, 0], err: 0 }, ex = [];
const ids = queue.core.map(i => [i, 'core']).concat(queue.sample.map(i => [i, 'ajout']));
for (const [i, kind] of ids) {
  if (Date.now() - t0 > minutes * 60e3) { log('temps écoulé : arrêt'); break; }
  const r = await page.evaluate(async i => {
    const a = A[i], k = ntcKey(a), wd = !!(a.m && /^wikidata:Q/.test(a.m));
    try { const f = await ntcFind(a); return { k, wd, f: f ? [f.l, f.t, ntcCut(f.x)] : null, n: a.n, p: A[a.a] && A[a.a].n }; }
    catch (e) { return { k, wd, err: String(e && e.message || e) }; }
  }, i);
  if (r.err) { stat.err++; if (old[r.k]) out[r.k] = old[r.k]; }
  else seen.add(r.k);
  else {
    stat[kind][1]++; if (r.wd) stat.wikidata[1]++;
    if (r.f) { out[r.k] = r.f; stat[kind][0]++; if (r.wd) stat.wikidata[0]++; if (ex.length < 12 && (ex.length < 6 || kind == 'ajout')) ex.push(`${r.n} (${r.p}) → ${r.f[0]}:${r.f[1]} — ${r.f[2].slice(0, 110)}…`); }
  }
  const done = stat.core[1] + stat.ajout[1] + stat.err;
  if (done % 100 == 0) log(`${done}/${ids.length} — trouvées : origine ${stat.core[0]}/${stat.core[1]}, ajoutées ${stat.ajout[0]}/${stat.ajout[1]} | réponses : ${JSON.stringify(ST)}`);
  await new Promise(r => setTimeout(r, 900));
}
await browser.close(); srv.close();
for (const [k, v] of Object.entries(old)) if (!out[k] && !seen.has(k)) out[k] = v;   // notices des passages précédents conservées, sauf celles réexaminées et refusées
fs.writeFileSync(path.join(root, 'cartes', 'notices.json'), JSON.stringify({ genere: new Date().toISOString(), source: 'Wikipédia (début des articles, CC BY-SA), articles vérifiés', notices: out }));
const rep = { genere: new Date().toISOString(), origine: { trouvees: stat.core[0], testees: stat.core[1] }, ajoutees_echantillon: { trouvees: stat.ajout[0], testees: stat.ajout[1] }, reliees_wikidata: { trouvees: stat.wikidata[0], testees: stat.wikidata[1] }, erreurs: stat.err, total_publie: Object.keys(out).length, exemples: ex, reponses: ST };
fs.writeFileSync(path.join(root, 'cartes', 'notices-rapport.json'), JSON.stringify(rep, null, 1));
log(JSON.stringify(rep, null, 1));
