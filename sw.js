/* sw.js — DRAPE Service Worker
   Strategy:
   - App shell (HTML/CSS/JS): Cache-first with network fallback
   - GLB models:              Network-first with cache fallback (large, update often)
   - TF.js / Three.js CDN:   Cache-first (versioned URLs, safe to cache long-term)
*/

const CACHE_NAME    = 'drape-v1';
const MODEL_CACHE   = 'drape-models-v1';

/* ── Files to pre-cache on install (app shell) ── */
const SHELL_ASSETS = [
  '/index.html',
  '/qr.html',
  '/css/style.css',
  '/js/ui.js',
  '/js/camera.js',
  '/js/renderer.js',
  '/js/tracking.js',
  '/js/qr.js',
  '/manifest.json',
];

/* ── Install: cache shell ── */
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

/* ── Activate: clear old caches ── */
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys
          .filter(k => k !== CACHE_NAME && k !== MODEL_CACHE)
          .map(k => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

/* ── Fetch: route by strategy ── */
self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);

  // Skip non-GET and cross-origin (CDN scripts handled separately below)
  if (request.method !== 'GET') return;

  // GLB models — network-first (devs update models frequently)
  if (url.pathname.endsWith('.glb')) {
    event.respondWith(_networkFirst(request, MODEL_CACHE));
    return;
  }

  // TF.js / Three.js CDN — cache-first (versioned, immutable)
  if (url.hostname === 'cdn.jsdelivr.net') {
    event.respondWith(_cacheFirst(request, CACHE_NAME));
    return;
  }

  // App shell — cache-first with network fallback
  if (url.origin === self.location.origin) {
    event.respondWith(_cacheFirst(request, CACHE_NAME));
    return;
  }
});

/* ── Cache-first strategy ── */
async function _cacheFirst(request, cacheName) {
  const cached = await caches.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(cacheName);
      cache.put(request, response.clone());
    }
    return response;
  } catch (_) {
    return new Response('Offline', { status: 503 });
  }
}

/* ── Network-first strategy ── */
async function _networkFirst(request, cacheName) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(cacheName);
      cache.put(request, response.clone());
    }
    return response;
  } catch (_) {
    const cached = await caches.match(request);
    return cached || new Response('Offline', { status: 503 });
  }
}
