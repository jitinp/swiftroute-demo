// Offline support: keeps a copy of the whole app (page, scripts, styles, data) on the device,
// so it opens and runs with no signal, e.g. a driver reloading the app in a dead zone.
// Strategy: network first (so a new version shows up straight away), falling back to the saved
// copy when the network fails or takes more than 3 s. Every successful fetch refreshes the copy.
// Actions taken offline are already queued in localStorage by sync.js and sent when back online.
const V = '17'; // must equal the ?v= stamp in index.html and js/*.js (bump together)
const CACHE = 'swiftroute-v' + V;
const FILES = [
  './', 'index.html', `css/app.css?v=${V}`,
  ...['app', 'ai', 'config', 'ctx', 'impact', 'parser', 'perf', 'rules', 'state', 'sync', 'views_ops', 'views_v1'].map(f => `js/${f}.js?v=${V}`),
  'data/day.json', 'data/history.json', 'data/address_book.json', 'data/parser_report.json',
  'data/sample_merchant_orders.csv', 'data/sim_day_orders.csv',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('swiftroute-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return; // the AI proxy and other sites: untouched
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const network = fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); return res; });
    const timeout = new Promise(r => setTimeout(r, 3000, null));
    try {
      const res = await Promise.race([network, timeout]);
      if (res) return res;
    } catch { /* offline: fall through to the saved copy */ }
    const saved = await cache.match(req) || (req.mode === 'navigate' && await cache.match('./'));
    if (saved) return saved;
    return network; // nothing saved: wait for the network (or fail) as a normal page would
  })());
});
