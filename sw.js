'use strict';
const root = self.registration.scope;
const prefix = 'planetphase:' + root + ':';
const cacheName = prefix + '1.1.1-a9316e55b7a949d8';
const base = new URL('./index.html', root).href;
const paths = ["data-e6cc79b971467a72.bin", "wasm-a0db8de09f0e1574.bin", "index.html", "icon-192.png", "icon-512.png", "manifest.webmanifest"].map(file => new URL(file, root).href);
self.addEventListener('install', event => {
  // Cache only the base edition. A failed update leaves the running revision intact.
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(paths.map(path => new Request(path, {cache:'reload'})));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const name of await caches.keys()) {
    if (name.startsWith(prefix) && name !== cacheName) await caches.delete(name);
  }
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  url.search = ''; url.hash = '';
  const key = url.href === root ? base : url.href;
  if (!paths.includes(key)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    const hit = await cache.match(key);
    if (hit) return hit;
    const fresh = await fetch(req);
    if (fresh.ok) await cache.put(key,fresh.clone());
    return fresh;
  })());
});
