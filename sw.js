// Service worker: guarda la app en la tablet para que funcione sin internet.
// La versión queda fija: los archivos se sirven siempre desde la caché "ruleta-app",
// que solo se llena en la primera instalación o cuando un administrador toca
// "Buscar actualización" en el panel. Nunca se actualiza sola.
const CACHE = 'ruleta-app';

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      if (!(await cache.match('./index.html'))) {
        const list = await (await fetch('./precache.json', { cache: 'no-store' })).json();
        await cache.addAll(list.map((u) => new Request(u, { cache: 'reload' })));
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // La actualización manual y la lista de archivos van siempre a la red.
  if (url.searchParams.has('__update') || url.pathname.endsWith('/precache.json')) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      let hit = await cache.match(req, { ignoreSearch: true });
      if (!hit && req.mode === 'navigate') hit = await cache.match('./index.html');
      return hit || fetch(req);
    })(),
  );
});
