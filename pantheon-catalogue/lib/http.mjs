// Requêtes HTTP polies : un rythme par hôte, reprises progressives, respect de Retry-After, délais, comptage des erreurs.
import { sleep } from './util.mjs';

const UA = `PantheonCatalogue/1.0 (+https://github.com/maxartigue-hub/Pantheon; ${process.env.CONTACT || 'contact via le dépôt GitHub'}) node/${process.versions.node}`;
const hosts = new Map();           // hôte → {next, gap}
const GAP = {                      // intervalle minimal entre deux requêtes vers un même hôte (ms)
  'archive.org': 350, 'iiif.archive.org': 350, 'query.wikidata.org': 1200, 'www.wikidata.org': 250, 'commons.wikimedia.org': 250,
  'collectionapi.metmuseum.org': 120, 'api.artic.edu': 1100, 'openaccess-api.clevelandart.org': 300, 'api.europeana.eu': 300,
  'api.si.edu': 400, 'www.loc.gov': 1000, 'data.rijksmuseum.nl': 800, 'api.vam.ac.uk': 500, 'api.smk.dk': 500, 'iiif.archive.org': 350, 'data.culture.gouv.fr': 1000
};
export const NET = { requests: 0, errors: 0, bySource: {}, log: [] };
let fetchImpl = (...a) => fetch(...a);
export function setFetch(f) { fetchImpl = f; }          // tests hors ligne
export function setGap(h, ms) { GAP[h] = ms; }

function note(src, k) { const s = NET.bySource[src] ||= { requests: 0, errors: 0, retries: 0 }; s[k]++; }
export function logError(src, msg, extra) {
  NET.errors++; note(src, 'errors');
  NET.log.push({ t: new Date().toISOString(), src, msg: String(msg).slice(0, 300), ...(extra || {}) });
  if (NET.log.length > 400) NET.log.splice(0, NET.log.length - 400);
}
async function turn(host) {
  const h = hosts.get(host) || { next: 0 }; const gap = GAP[host] ?? 500;
  const wait = Math.max(0, h.next - Date.now()); h.next = Math.max(Date.now(), h.next) + gap; hosts.set(host, h);
  if (wait) await sleep(wait);
}
/**
 * Récupère une URL (JSON par défaut). En cas d’échec définitif : renvoie null et consigne l’erreur (la collecte continue).
 * opts : {src, json=true, tries=5, timeout=45000, headers}
 */
export async function get(url, opts = {}) {
  const { src = 'web', json = true, bin = false, tries = 5, timeout = 45000, headers = {} } = opts;
  const host = new URL(url).host;
  for (let k = 0; k < tries; k++) {
    await turn(host);
    NET.requests++; note(src, 'requests');
    const ac = new AbortController(), to = setTimeout(() => ac.abort(), timeout);
    try {
      const r = await fetchImpl(url, { headers: { 'User-Agent': UA, 'Api-User-Agent': UA, Accept: bin ? 'image/png,image/*;q=0.8' : json ? 'application/json, application/sparql-results+json;q=0.9' : '*/*', ...headers }, signal: ac.signal });
      clearTimeout(to);
      if (r.status === 404) return null;
      if (r.status === 429 || r.status >= 500) {
        const ra = +(r.headers?.get?.('retry-after') || 0);
        const wait = ra ? ra * 1000 : Math.min(120000, 1500 * 2 ** k + Math.random() * 500);
        note(src, 'retries'); const h = hosts.get(host); if (h) h.next = Date.now() + wait;
        if (k === tries - 1) { logError(src, `HTTP ${r.status} après ${tries} essais`, { url }); return null; }
        continue;
      }
      if (!r.ok) { logError(src, `HTTP ${r.status}`, { url }); return null; }
      if (bin) return Buffer.from(await r.arrayBuffer());
      if (!json) return await r.text();
      const txt = await r.text();
      try { return JSON.parse(txt); } catch (e) { logError(src, 'réponse non JSON', { url, debut: txt.slice(0, 120) }); return null; }
    } catch (e) {
      clearTimeout(to);
      if (k === tries - 1) { logError(src, `réseau : ${e.name === 'AbortError' ? 'délai dépassé' : e.message}`, { url }); return null; }
      note(src, 'retries'); await sleep(Math.min(60000, 1000 * 2 ** k));
    }
  }
  return null;
}

/** vérifie qu’une image existe : statut, type, taille (requête HEAD, ou GET partiel si HEAD est refusé) */
export async function probe(url, opts = {}) {
  const { src = 'web', timeout = 30000 } = opts; let host;
  try { host = new URL(url).host; } catch { return { status: 0, err: 'adresse invalide' }; }
  for (const method of ['HEAD', 'GET']) {
    await turn(host); NET.requests++; note(src, 'requests');
    const ac = new AbortController(), to = setTimeout(() => ac.abort(), timeout);
    try {
      const r = await fetchImpl(url, { method, headers: { 'User-Agent': UA, ...(method === 'GET' ? { Range: 'bytes=0-4095' } : {}) }, signal: ac.signal, redirect: 'follow' });
      clearTimeout(to);
      if (method === 'HEAD' && (r.status === 405 || r.status === 403 || r.status === 501)) continue;
      const type = r.headers?.get?.('content-type') || '', len = +(r.headers?.get?.('content-length') || 0);
      try { r.body?.cancel?.(); } catch { }
      return { status: r.status, type, len };
    } catch (e) { clearTimeout(to); if (method === 'GET') return { status: 0, err: e.name === 'AbortError' ? 'délai dépassé' : e.message }; }
  }
  return { status: 0, err: 'sans réponse' };
}
