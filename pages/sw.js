'use strict';
const root = self.registration.scope;
const prefix = 'planetphase:' + root + ':';
const store = prefix + 'files';
const shell = prefix + '__VERSION__';
const files = __FILES__;
const url = name => new URL(name,root).href;
const shellPaths = Object.keys(files).filter(name=>!name.endsWith('.bin'));
const shellURLs = new Set(shellPaths.map(url));
const binaries = Object.keys(files).filter(name=>name.endsWith('.bin'));

// Only the small application shell is needed to install on a first visit.
// The page streams and verifies the phase files first, then the rest.
async function matches(response, expected) {
  if (!response?.ok) return false;
  const bytes = await response.clone().arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('') === expected;
}
async function install() {
  const next = await caches.open(shell);
  const prior = (await caches.keys()).filter(k=>k.startsWith(prefix) && k!==store && k!==shell);
  const data = await caches.open(store);
  async function copy(name,dest) {
    const key = url(name);
    // Binary URLs include a hash and the caller only stores verified files.
    if (dest === data && await data.match(key)) return;
    for (const old of prior) {
      const hit = await (await caches.open(old)).match(key);
      if (await matches(hit, files[name])) return dest.put(key,hit);
    }
    const response = await fetch(key,{cache:'reload'});
    if (!await matches(response,files[name])) throw Error('Incomplete update: '+name);
    await dest.put(key,response);
  }
  await Promise.all(shellPaths.map(name=>copy(name,next)));
  if (self.registration.active) {
    // The existing offline release stays active until all new files are safe.
    const pending = binaries.slice();
    const fill = async () => { while (pending.length) await copy(pending.shift(),data); };
    await Promise.all([fill(),fill(),fill()]);
  }
  await self.skipWaiting();
}
self.addEventListener('install',event=>event.waitUntil(install()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  const old = (await caches.keys()).filter(k=>k.startsWith(prefix) && k!==store && k!==shell);
  for (const k of old) await caches.delete(k);
  const live = new Set(binaries.map(url));
  const data = await caches.open(store);
  for (const req of await data.keys()) if (!live.has(req.url)) await data.delete(req);
  await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
  const req = event.request;
  if (req.method !== 'GET') return;
  const target = new URL(req.url);
  target.search = ''; target.hash = '';
  const key = target.href === root ? url('index.html') : target.href;
  if (!shellURLs.has(key)) return;
  event.respondWith((async()=>{
    const hit = await (await caches.open(shell)).match(key);
    return hit || fetch(req);
  })());
});
