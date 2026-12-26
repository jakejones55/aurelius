// Keeps the app itself available offline. Notes are never handled here.
const CACHE = 'aurelius-app';
const FILES = [
  './', 'css/app.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
  ...['app', 'ask', 'ai', 'backup', 'crypto', 'dates', 'dropbox', 'editor', 'files', 'markdown', 'panels', 'prompts', 'settings', 'store', 'sync', 'templates', 'ui'].map((f) => `js/${f}.js`),
  ...['cardo-regular', 'cardo-italic', 'cardo-bold', 'national-park-regular', 'national-park-bold'].map((f) => `fonts/${f}.woff`),
];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)));
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Network first, so updates arrive right away; the saved copy is used when offline.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(e.request);
      // An address with a query can hold a one-time sign-in code, so it is never kept.
      if (res.ok && !url.search) e.waitUntil(cache.put(e.request, res.clone()));
      return res;
    } catch {
      return (await cache.match(e.request, { ignoreSearch: true })) || Response.error();
    }
  })());
});
