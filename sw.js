'use strict';
/* Offline support: keep the app itself and the text-reader files so the page opens without a connection.
   Price lookups always go to the network (stale prices would be misleading), so they are never cached. */
const VERSION = 'v56';
const SHELL = `card-scanner-shell-${VERSION}`;
const LIBS = `card-scanner-libs-${VERSION}`;
// The text reader's files keep their own saved copy across app updates (several MB); change this with vendor/tesseract/VERSION.
const VENDOR = 'card-scanner-tesseract-5.1.1';
// No 'index.html' or 'privacy.html' here: the host redirects those to '/' and '/privacy', and a page saved from a redirect
// can't be shown ("This site can't be reached").
const FILES = ['./', 'theme.js', 'app.js', 'style.css', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'icon-maskable-512.png', 'favicon-32.png', 'privacy', 'privacy.js'];
const LIB_HOSTS = ['cdn.jsdelivr.net', 'tessdata.projectnaptha.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== SHELL && k !== LIBS && k !== VENDOR).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // The Top 10 data changes daily: ask the network first so it's always current, and use the saved copy only when offline.
  // The artwork index is big and changes rarely: it is requested as index.bin?v=<hash>, so a saved copy is always the right one.
  if (url.origin === self.location.origin && /\/data\/art\/index\.bin$/.test(url.pathname)) {
    e.respondWith(caches.open(SHELL).then(async c => (await c.match(req)) || fetch(req).then(res => { if (res && res.ok) c.put(req, res.clone()); return res; })));
    return;
  }
  if (url.origin === self.location.origin && /\/data\//.test(url.pathname)) {
    e.respondWith(fetch(req).then(res => {
      if (res && res.ok) { const copy = res.clone(); caches.open(SHELL).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.open(SHELL).then(c => c.match(req)).then(hit => hit || Response.error())));
    return;
  }

  // Server pieces: live answers (eBay listings, alerts) are never saved; the card and set web pages are fetched fresh and
  // their saved copy is used only offline.
  if (url.origin === self.location.origin && /^\/api\//.test(url.pathname)) return;
  if (url.origin === self.location.origin && /^\/(cards|sets)(\/|$)|^\/sitemap\.xml$/.test(url.pathname)) {
    e.respondWith(fetch(req).then(res => {
      if (res && res.ok) { const copy = res.clone(); caches.open(SHELL).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.open(SHELL).then(c => c.match(req)).then(hit => hit || Response.error())));
    return;
  }

  // The text reader's own files (vendor/, a fixed version per folder; the core is several MB): saved copy first, so it
  // downloads once.
  if (url.origin === self.location.origin && /^\/vendor\//.test(url.pathname)) {
    e.respondWith(caches.open(VENDOR).then(async cache => {
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    }));
    return;
  }

  // The app's own files: show the saved copy straight away and refresh it in the background.
  if (url.origin === self.location.origin) {
    e.respondWith(caches.open(SHELL).then(async cache => {
      let hit = await cache.match(req, { ignoreSearch: true });
      if (hit && hit.redirected) { cache.delete(req, { ignoreSearch: true }); hit = null; }   // a saved redirect can't be shown: use the network
      const net = fetch(req).then(res => { if (res && res.ok && !res.redirected) cache.put(req, res.clone()); return res; }).catch(() => null);
      if (hit) { e.waitUntil(net); return hit; }
      return (await net) || (req.mode === 'navigate' ? cache.match('./') : Response.error());
    }));
    return;
  }

  // Text reader and fonts: big, versioned files, so saved copies are used first.
  if (LIB_HOSTS.includes(url.hostname)) {
    e.respondWith(caches.open(LIBS).then(async cache => {
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
      return res;
    }));
  }
  // Everything else (price APIs, card images) goes straight to the network.
});

// Price-drop alerts: the push carries no data, it only wakes this worker, which fetches the message for this phone
// (looked up by a hash of its push address) and shows it. Tapping it opens the wish list.
async function endpointHash() {
  const sub = await self.registration.pushManager.getSubscription();
  if (!sub) return '';
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sub.endpoint));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
self.addEventListener('push', e => {
  e.waitUntil((async () => {
    let m = { title: 'Cardside', body: 'A card on your wish list got cheaper.', url: '/?view=wishlist' };
    try { const k = await endpointHash(); const r = k && await fetch('/api/alerts/msg?k=' + k, { cache: 'no-store' }); if (r && r.ok) m = { ...m, ...(await r.json()) }; } catch (x) {}
    await self.registration.showNotification(m.title, { body: m.body, icon: '/icon-192.png', badge: '/favicon-32.png', tag: 'price-drop', data: { url: m.url } });
  })());
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => new URL(c.url).origin === self.location.origin);
    return open ? open.navigate(url).then(c => (c || open).focus()) : self.clients.openWindow(url);
  }));
});
