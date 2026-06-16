// Service Worker for Denote PWA
// Minimal SW for PWA install qualification.
// Pre-caching disabled because the auth proxy requires cookies
// that aren't available in SW install/activate context.

self.addEventListener('install', (e) => {
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (e) => {
  // Only intercept GET requests
  if (e.request.method !== 'GET') return;
  // Network-first with offline fallback
  e.respondWith(
    fetch(e.request).catch(() =>
      new Response('Offline', { status: 503 })
    )
  );
});
