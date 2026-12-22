/* Diana service worker: cache app shell agar bisa dibuka offline.
 * API requests (script.google.com) are not touched; offline writes are queued by js/outbox.js. */
const VERSION = 'diana-shell-v31';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/api.js', 'js/store.js', 'js/pin.js', 'js/ui.js', 'js/format.js',
  'js/views/home.js', 'js/views/txlist.js', 'js/views/add.js', 'js/views/raw.js', 'js/views/more.js',
  'js/views/accounts.js', 'js/views/setup.js', 'js/data.js', 'js/views/budget.js', 'js/views/health.js', 'js/views/checklist.js',
  'js/views/review.js', 'js/views/parser.js', 'js/views/rules.js', 'js/views/insights.js', 'js/outbox.js', 'js/views/import.js', 'js/stmt.js', 'js/views/plan.js', 'js/views/help.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Stale-while-revalidate: tampil instan dari cache (target buka ≤ 2 dtk), versi baru diambil di latar.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    const cached = await cache.match(e.request, { ignoreSearch: true });
    const network = fetch(e.request).then((res) => {
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    }).catch(() => null);
    if (cached) { e.waitUntil(network); return cached; }
    return (await network) || (await cache.match('index.html')) || Response.error();
  }));
});
