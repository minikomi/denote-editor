// Service Worker for Denote PWA
// Avoids caching authenticated pages — serves as PWA install trigger only

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  // Only intercept GET requests
  if (event.request.method !== 'GET') return;
  
  // Network first; never call respondWith with undefined
  event.respondWith(
    fetch(event.request).catch(() => {
      // Return something minimal on fetch failure rather than undefined
      return new Response('Offline', { status: 503, statusText: 'Service Unavailable' });
    })
  );
});
