#!/usr/bin/env node
// Images des cartes du jeu, calculées une fois pour tous les visiteurs.
// Ouvre le jeu dans Chrome sans écran (puppeteer-core + Chrome du système), lance sa propre recherche d’images
// (Wikipédia, Wikidata, Wikimedia Commons, mêmes vérifications que dans le navigateur des joueurs), puis écrit img/cartes.json.
// Vérifie aussi un échantillon des images du musée universel, source par source (img/diagnostic.json).
// Usage : node cartes-images.mjs --root . [--catalog catalog] [--minutes 40]
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { readShard, shardNumbers } from './lib/store.mjs';

const A = {}; const av = process.argv.slice(2); for (let i = 0; i < av.length; i++) if (av[i].startsWith('--')) A[av[i].slice(2)] = av[i + 1] && !av[i + 1].startsWith('--') ? av[++i] : true;
const root = path.resolve(A.root || '.'), cat = path.resolve(A.catalog || path.join(root, 'catalog')), minutes = +(A.minutes || 40);
const out = path.join(root, 'img'); fs.mkdirSync(out, { recursive: true });
const require = createRequire(path.resolve(A.modules || '/tmp/pp') + '/');
const puppeteer = require('puppeteer-core');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.gz': 'application/gzip' };
const srv = http.createServer((q, r) => {
  const f = path.join(root, decodeURIComponent(q.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
}).listen(8123);

const t0 = Date.now(), log = m => console.log(`[${Math.round((Date.now() - t0) / 1000)} s] ${m}`);
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage();
page.on('pageerror', e => log('erreur de page : ' + e.message));
// Wikimedia demande aux robots de s’identifier ; un navigateur « sans écran » anonyme est vite limité
await page.setUserAgent('PantheonCatalogue/1.0 (https://pantheonpack.com ; images des cartes, une fois par semaine) ' + (process.env.CONTACT || ''));
const ST = {}; page.on('response', r => { try { const h = new URL(r.url()).host; if (/wiki/.test(h)) { const k = h + ' ' + r.status(); ST[k] = (ST[k] || 0) + 1; } } catch { } });
await page.goto('http://localhost:8123/index.html', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => typeof w3All === 'function' && typeof A !== 'undefined' && A.length > 0, { timeout: 120000 });
const total = await page.evaluate(() => A.length);
log(`jeu chargé : ${total} cartes`);
await page.evaluate(() => { WKOFF = false; for (const k in WKS) delete WKS[k]; for (const k in WK) if (!WK[k][0]) delete WK[k]; w3All(false); });   // rythme lent : une carte à la fois
let last = '';
while (Date.now() - t0 < minutes * 60e3) {
  await new Promise(r => setTimeout(r, 10000));
  const s = await page.evaluate(() => ({ on: W3BG.on, q: W3BG.q.length, act: WKA, off: WKOFF, st: wkStats() }));
  const line = `reste ${s.q}, trouvées ${s.st.y}, sans image ${s.st.n}${s.off ? ' — réseau coupé' : ''} | réponses : ${JSON.stringify(ST)}`; if (line !== last) { log(line); last = line; }
  if (s.off || (!s.on && s.act === 0 && s.q === 0)) break;
}
// une seconde passe pour les échecs passagers
await page.evaluate(() => { WKOFF = false; for (const k in WKS) delete WKS[k]; w3All(false); });
for (let i = 0; i < 400 && Date.now() - t0 < (minutes + 12) * 60e3; i++) { await new Promise(r => setTimeout(r, 5000)); const s = await page.evaluate(() => ({ on: W3BG.on, act: WKA, q: W3BG.q.length })); if (!s.on && !s.act && !s.q) break; }
const res = await page.evaluate(() => {
  const o = {}; let y = 0, n = 0;
  for (const a of A) { const e = WK[wkKey(a)]; if (e && e[0]) { o[wkKey(a)] = [e[0], e[2] || 0, e[3] || 0, ...(e[4] != null && e[4] >= 0 ? [e[4], e[5]] : [])]; y++; } else n++; }
  return { images: o, y, n };
});
await browser.close();
// les images trouvées lors des passages précédents (ou par la construction des cartes) restent, si celle-ci n’en a pas trouvé
try { const old = JSON.parse(fs.readFileSync(path.join(out, 'cartes.json'), 'utf8')).images || {}; for (const [k, v] of Object.entries(old)) if (v && v[0] && !res.images[k]) { res.images[k] = v; res.y++; res.n--; } } catch { }
fs.writeFileSync(path.join(out, 'cartes.json'), JSON.stringify({ genere: new Date().toISOString(), cartes: total, avec_image: res.y, sans_image: res.n, images: res.images }));
log(`cartes : ${res.y} avec image, ${res.n} sans (œuvres protégées ou introuvables) | réponses : ${JSON.stringify(ST)}`);

// --- échantillon des images du musée universel, par source
const diag = { genere: new Date().toISOString(), sources: {} };
if (fs.existsSync(path.join(cat, 's'))) {
  const per = {}, nums = shardNumbers(cat, 's');
  for (let i = 0; i < nums.length; i += Math.max(1, Math.floor(nums.length / 60))) {
    for (const r of readShard(cat, 's', nums[i]) || []) { if (!r || r[9] !== 1 || !r[8]) continue; const s = String(r[11] || '').split(',').pop(); (per[s] ||= []); if (per[s].length < 12) per[s].push(r[8]); }
  }
  for (const [s, urls] of Object.entries(per)) {
    const res2 = [];
    for (const u of urls) { try { const r = await fetch(u, { redirect: 'follow', headers: { 'User-Agent': 'PantheonCatalogue/1.0' } }); const b = await r.arrayBuffer(); res2.push({ u, st: r.status, type: r.headers.get('content-type'), octets: b.byteLength }); } catch (e) { res2.push({ u, st: 0, err: e.message }); } }
    const ok = res2.filter(x => x.st === 200 && /^image\//.test(x.type || '') && x.octets > 800).length;
    diag.sources[s] = { testees: res2.length, valides: ok, exemples: res2.slice(0, 4) };
    log(`images du musée — ${s} : ${ok}/${res2.length} valides`);
  }
}
fs.writeFileSync(path.join(out, 'diagnostic.json'), JSON.stringify(diag, null, 1));
srv.close();
