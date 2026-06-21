// Service Worker for Denote PWA
const NAME = 'denote-v6';

// Cache a static file during install so Firefox sees useful caching
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(NAME).then(c =>
      c.addAll([
        '/static/style.css',
        '/static/icons/icon-192.png'
      ]).catch(() => Promise.resolve())
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  // Serve cached static assets, network-first for everything else
  if (url.pathname.startsWith('/static/')) {
    e.respondWith(
      caches.match(e.request).then(cached => cached || fetch(e.request))
    );
  } else {
    e.respondWith(
      fetch(e.request).catch(() => new Response('Offline', { status: 503 }))
    );
  }
});
