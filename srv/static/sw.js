// Service Worker for Denote PWA
const CACHE = 'denote-v5';

const PRECACHE = [
  '/manifest.json',
  '/static/style.css',
  '/static/icons/icon-192.png',
  '/static/icons/icon-512.png'
];

// Fallback for offline
const FALLBACK = new Response('Offline', { status: 503 });

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then(c => {
      // AddAll can fail if one item fails; catch per-item errors
      return Promise.allSettled(
        PRECACHE.map(url =>
          fetch(url).then(r => {
            if (r.ok) c.put(url, r);
          }).catch(() => {})
        )
      );
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request).then(r => {
      // Cache successful responses for common asset types
      const ct = r.headers.get('Content-Type') || '';
      if (r.ok && (ct.startsWith('image/') || ct.startsWith('text/css'))) {
        caches.open(CACHE).then(c => c.put(e.request, r.clone()));
      }
      return r;
    }).catch(() =>
      caches.match(e.request).then(cached => cached || FALLBACK)
    )
  );
});
