/* Jadwal service worker - offline map & pathfinding.
 * App shell + Leaflet + road graph: cache-first (works with no internet after the first visit).
 * Map tiles (OpenFreeMap vector / OSM raster fallback): only tiles you have already viewed are kept
 * (no bulk pre-downloading, per tile-server policies). The party relays are never cached. */
const VERSION = 'jadwal-v7';
const SHELL = [
  './', 'index.html', 'css/style.css', 'js/graph.js', 'js/algorithms.js', 'js/conditions.js', 'js/trip.js', 'js/relay.js', 'js/party.js',
  'js/basemap.js', 'js/drive.js', 'js/tripui.js', 'js/app.js',
  'manifest.webmanifest', 'icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/4.7.1/maplibre-gl.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/4.7.1/maplibre-gl.min.js',
  'https://cdn.jsdelivr.net/npm/@maplibre/maplibre-gl-leaflet@0.0.22/leaflet-maplibre-gl.min.js',
];
const TILE_CACHE = 'jadwal-tiles-v2', MAX_TILES = 1500;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: 'no-cache' })).catch(() => null))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== TILE_CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function trimTiles() {
  const c = await caches.open(TILE_CACHE), keys = await c.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await c.delete(keys[i]);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // map tiles, vector style, fonts and sprites: cache-first, only what was actually viewed
  const isTile = /tile\.openstreetmap\.org|tiles\.openfreemap\.org/.test(url.host);
  if (isTile) {
    e.respondWith(caches.open(TILE_CACHE).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res.ok || res.type === 'opaque') { c.put(req, res.clone()); trimTiles(); }
        return res;
      } catch (err) { return new Response('', { status: 504 }); }
    }));
    return;
  }
  // road graph & app files: network first when online (to get updates), cache as fallback
  if (url.origin === location.origin || url.host === 'cdnjs.cloudflare.com' || url.host === 'cdn.jsdelivr.net') {
    // no-cache: ask the server every time, so a phone never mixes new and old app files
    e.respondWith(fetch(req, { cache: 'no-cache' }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true })));
  }
});
