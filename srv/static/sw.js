// Service Worker for Denote PWA
const CACHE_NAME = 'denote-v4';

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  // Must call respondWith for Chrome to consider this a valid fetch handler
  event.respondWith(
    fetch(event.request).catch(() => caches.match(event.request))
  );
});
