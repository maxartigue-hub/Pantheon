#!/usr/bin/env node
// Diagnostic : déroule la recherche d’images du jeu, étape par étape, pour quelques cartes (dans Chrome sans écran).
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
const root = path.resolve(process.argv[2] || '.'), names = (process.argv[3] || 'La Joconde|Léonard de Vinci|La Nuit étoilée|Claude Monet|Les Nymphéas|Guernica|Le Cri|Frida Kahlo').split('|');
const require = createRequire('/tmp/pp/'); const puppeteer = require('puppeteer-core');
const srv = http.createServer((q, r) => { const f = path.join(root, decodeURIComponent(q.url.split('?')[0]).replace(/^\/+/, '') || 'index.html'); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'Content-Type': /\.html$/.test(f) ? 'text/html; charset=utf-8' : 'application/json' }); fs.createReadStream(f).pipe(r); }).listen(8124);
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const pg = await b.newPage(); pg.on('pageerror', e => console.log('erreur de page : ' + e.message)); pg.on('console', m => { if (/error|erreur/i.test(m.text())) console.log('console : ' + m.text().slice(0, 300)); });
await pg.goto('http://localhost:8124/index.html', { waitUntil: 'domcontentloaded' });
await pg.waitForFunction(() => typeof w3Wiki === 'function' && typeof A !== 'undefined' && A.length > 0, { timeout: 120000 });
for (const n of names) {
  const r = await pg.evaluate(async n => {
    const a = A.find(x => x.n === n); if (!a) return { n, introuvable: true };
    const steps = [];
    for (const t of wkTitles(a)) {
      let st = 0, j = null, err = null;
      try { const r = await fetch(wkUrl(t), { headers: { Accept: 'application/json' } }); st = r.status; try { j = await r.json(); } catch (e) { err = 'json: ' + e.message; } } catch (e) { err = e.message; }
      steps.push({ t, url: wkUrl(t), st, err, type: j && j.type, desc: j && j.description, th: j && j.thumbnail && j.thumbnail.source, ok: j ? w3Ok(a, j.description, j.extract) : null, names: w3Names(a) });
    }
    const R = {};
    for (const [k, f] of [['wiki', w3Wiki], ['search', w3Search], ['data', w3Data], ['commons', w3Commons]]) { try { R[k] = await f(a); } catch (e) { R[k] = 'ERREUR ' + e.message; } }
    return { n, k: a.k, cle: wkKey(a), cache: WK[wkKey(a)] || null, own: imgSrc(a) || null, steps, R };
  }, n);
  console.log(JSON.stringify(r, null, 1));
}
await b.close(); srv.close();
