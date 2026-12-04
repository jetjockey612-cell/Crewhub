// Crew Hub service worker. Bump VERSION on every release so phones drop old copies.
const VERSION = '1.9.0';
const CACHE = 'crew-hub-' + VERSION;
const CORE = ['./', 'index.html', 'crew-tools.html', 'trip-coordination.html', 'fbo-fuel.html', 'oooi.html','brake-cooling.html','pressurization.html','trend.html','uplift.html','quickref.html','holdover.html','hot-data.js','quick-reference.pdf','pressurization-page.jpg','airports.js', 'hub-trips.js', 'hero.jpg',
  'pdf.min.js', 'pdf.worker.min.js', 'icon-180.png', 'icon-512.png', 'manifest.webmanifest'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(CORE.map(u => fetch(u, { cache: 'reload' }).then(r => { if (!r.ok) throw new Error(u); return c.put(u, r); })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith('crew-hub-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('message', e => { if (e.data === 'version') e.source.postMessage({ version: VERSION }); });

function networkFirst(req) {
  const cached = () => caches.match(req, { ignoreSearch: true });
  return new Promise(resolve => {
    let done = false;
    const timer = setTimeout(() => cached().then(r => { if (r && !done) { done = true; resolve(r); } }), 3000);
    fetch(req.url, { cache: 'no-cache' }).then(res => {   // revalidate: GitHub Pages' 10 min browser cache must not serve an old page
      clearTimeout(timer);
      if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      if (!done) { done = true; resolve(res); }
    }).catch(() => {
      clearTimeout(timer);
      cached().then(r => { if (!done) { done = true; resolve(r || Response.error()); } });
    });
  });
}
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.searchParams.has('hubfresh') || /\/ping-\d+\.txt$/.test(u.pathname)) return;   // update + signal checks: never answer from the saved copy
  e.respondWith(networkFirst(e.request));
});
