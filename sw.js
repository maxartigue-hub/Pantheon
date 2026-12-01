/* PANTHÉON — service worker : le jeu s’ouvre comme une application et reste utilisable avec une connexion faible.
   Page : réseau d’abord (mises à jour immédiates), copie de secours sinon. Cartes : dernière version, copie locale si hors ligne ; icônes : copie locale.
   Les images des œuvres (autres sites) ne sont pas stockées ici : le navigateur s’en charge. */
const V = 'pantheon-v27-1', SHELL = ['./', 'index.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).catch(() => {})); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin) return;
  if (/\/catalog\//.test(u.pathname)) return;                                  // musée universel : trop volumineux, laissé au cache du navigateur
  const page = r.mode === 'navigate' || /\/(index\.html)?$/.test(u.pathname);
  if (page) {
    e.respondWith(fetch(r).then(res => { const c = res.clone(); caches.open(V).then(x => x.put('index.html', c)); return res; }).catch(() => caches.match('index.html').then(x => x || caches.match('./'))));
    return;
  }
  if (/\/(cartes|img)\//.test(u.pathname)) {                                    // cartes : toujours la dernière version, copie si hors ligne
    e.respondWith(fetch(r).then(res => { if (res.ok) { const c = res.clone(); caches.open(V).then(x => x.put(r, c)); } return res; }).catch(() => caches.match(r)));
    return;
  }
  if (/\/icons\//.test(u.pathname) || /manifest\.webmanifest$/.test(u.pathname)) {
    e.respondWith(caches.open(V).then(async c => { const hit = await c.match(r); const net = fetch(r).then(res => { if (res.ok) c.put(r, res.clone()); return res; }).catch(() => hit); return hit || net; }));
  }
});

// notifications : un toucher ouvre (ou remet au premier plan) le jeu
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || './';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(L => {
    for (const c of L) if (c.url.split('#')[0].startsWith(self.registration.scope)) return c.focus();
    return self.clients.openWindow(url);
  }));
});
// notifications envoyées appli fermée (Web Push, par l’envoi automatique toutes les 10 minutes)
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { notification: { body: e.data && e.data.text() } }; }
  const n = d.notification || d;
  e.waitUntil(self.registration.showNotification(n.title || 'PANTHÉON', { body: n.body || '', icon: 'icons/icon-192.png', badge: 'icons/favicon-48.png', tag: n.tag || 'pantheon', renotify: true, data: { url: d.url || (d.fcmOptions && d.fcmOptions.link) || './' } }));
});
