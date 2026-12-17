/* Caches the app shell so FreeSpotify opens with no signal. Playback always
   needs the network - this caches nothing from YouTube.

   Bump VERSION whenever you publish, or phones keep the old shell. */
const VERSION = 'fs-2';
const SHELL = [
  './', './index.html', './style.css', './app.js', './config.js',
  './manifest.json', './icon-180.png', './icon-192.png', './icon-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // YouTube, the Data API and thumbnails: never cached, never intercepted.
  if (url.origin !== location.origin) return;

  // The playlists should be fresh when the site is republished.
  if (url.pathname.endsWith('/playlists.json')) {
    e.respondWith(
      fetch(req).then(r => {
        const copy = r.clone();
        caches.open(VERSION).then(c => c.put(req, copy));
        return r;
      }).catch(() => caches.match(req))
    );
    return;
  }

  // Shell: serve from cache at once, refresh it in the background.
  e.respondWith(
    caches.match(req).then(hit => {
      const net = fetch(req).then(r => {
        if (r && r.status === 200) {
          const copy = r.clone();
          caches.open(VERSION).then(c => c.put(req, copy));
        }
        return r;
      }).catch(() => hit);
      return hit || net;
    })
  );
});
