/* Voltariff service worker: keeps the app shell available offline.
   Price data is not cached here; app.js keeps the last prices in localStorage. */
const CACHE = 'voltariff-v1';
const SHELL = [
  './',
  'index.html',
  'style.css',
  'app.js',
  'favicon.svg',
  'apple-touch-icon.png',
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png',
  'manifest.webmanifest',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Network first, so a new deploy shows up on the next load; the cache is only the offline fallback.
// Cross-origin requests (the price API, analytics) are left to the browser.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  const isPage = req.mode === 'navigate';
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          // Pages are stored under one key, so ?lang= and ?now= don't pile up copies.
          caches.open(CACHE).then((c) => c.put(isPage ? './' : req, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(isPage ? './' : req, { ignoreSearch: true })
          .then((hit) => hit || Response.error())
      )
  );
});
