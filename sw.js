'use strict';
/* Offline support: keep the app itself and the text-reader files so the page opens without a connection.
   Price lookups always go to the network (stale prices would be misleading), so they are never cached. */
const VERSION = 'v42';
const SHELL = `card-scanner-shell-${VERSION}`;
const LIBS = `card-scanner-libs-${VERSION}`;
const FILES = ['./', 'index.html', 'app.js', 'style.css', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'icon-maskable-512.png', 'favicon-32.png', 'privacy.html'];
const LIB_HOSTS = ['cdn.jsdelivr.net', 'tessdata.projectnaptha.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== SHELL && k !== LIBS).map(k => caches.delete(k))))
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

  // The app's own files: show the saved copy straight away and refresh it in the background.
  if (url.origin === self.location.origin) {
    e.respondWith(caches.open(SHELL).then(async cache => {
      const hit = await cache.match(req, { ignoreSearch: true });
      const net = fetch(req).then(res => { if (res && res.ok) cache.put(req, res.clone()); return res; }).catch(() => null);
      if (hit) { e.waitUntil(net); return hit; }
      return (await net) || (req.mode === 'navigate' ? cache.match('index.html') : Response.error());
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
