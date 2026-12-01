#!/usr/bin/env node
// Télécharge les jeux de données complets qui doivent être (re)lus : jamais lus, lecture inachevée, ou dernière lecture il y a plus de 7 jours.
// Usage : node dumps-fetch.mjs --out ../dumps --catalog ../catalog [--all]
// Dépôts GitHub : clone superficiel (avec Git LFS si nécessaire) ; autres : téléchargement direct. Un échec n’arrête pas les autres.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DUMPS } from './sources/dumps.mjs';

const A = {}; const av = process.argv.slice(2); for (let i = 0; i < av.length; i++) if (av[i].startsWith('--')) A[av[i].slice(2)] = av[i + 1] && !av[i + 1].startsWith('--') ? av[++i] : true;
const out = path.resolve(A.out || 'dumps'), cat = path.resolve(A.catalog || 'catalog');
const SRCNAME = { met: 'metd' };
let state = {}; try { state = JSON.parse(fs.readFileSync(path.join(cat, 'meta', 'state.json'), 'utf8')).sources || {}; } catch { }
const git = (args, opt = {}) => execFileSync('git', args, { stdio: 'inherit', timeout: 1800e3, ...opt });
fs.mkdirSync(out, { recursive: true });
for (const [name, d] of Object.entries(DUMPS)) {
  const S = state[SRCNAME[name] || name] || {};
  const fresh = S.done && S.lastImport && Date.now() - Date.parse(S.lastImport) < 7 * 864e5;
  if (fresh && !A.all) { console.log(`${name} : à jour (lu le ${S.lastImport.slice(0, 10)})`); continue; }
  const dir = path.join(out, name), t0 = Date.now();
  try {
    if (d.repo) {
      const env = { ...process.env, GIT_LFS_SKIP_SMUDGE: '1' };
      if (fs.existsSync(path.join(dir, '.git'))) { git(['-C', dir, 'fetch', '-q', '--depth', '1', 'origin'], { env }); git(['-C', dir, 'reset', '-q', '--hard', 'FETCH_HEAD'], { env }); }
      else { fs.rmSync(dir, { recursive: true, force: true }); git(['clone', '-q', '--depth', '1', `https://github.com/${d.repo}`, dir], { env }); }
      if (d.lfs) git(['-C', dir, 'lfs', 'pull', '--include', d.files.join(',')]);
    } else if (d.url) {
      fs.mkdirSync(dir, { recursive: true });
      const r = await fetch(d.url, { headers: { 'User-Agent': 'PantheonCatalogue/1.0 (' + (process.env.CONTACT || 'collecte automatique') + ')' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const tmp = path.join(dir, d.files[0] + '.part'); await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(tmp)); fs.renameSync(tmp, path.join(dir, d.files[0]));
    }
    const sz = d.files.reduce((s, f) => { try { return s + fs.statSync(path.join(dir, f)).size; } catch { return s; } }, 0);
    console.log(`${name} : ${(sz / 1e6).toFixed(0)} Mo en ${Math.round((Date.now() - t0) / 1000)} s`);
  } catch (e) { console.log(`${name} : échec du téléchargement (${e.message}) — la source sera retentée au prochain passage`); }
}
