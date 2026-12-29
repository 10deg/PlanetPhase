'use strict';
const root = self.registration.scope;
const prefix = 'planetphase:' + root + ':';
const store = prefix + 'files';
const shell = prefix + '1.1.2-8ad358422c7db2c4';
const files = {"wasm-a0db8de09f0e1574.bin": "a0db8de09f0e1574d62e3c48f61292afe86e2cf2da6bd1e8e09da1f62246b967", "phase-b28436222f4b7908.bin": "b28436222f4b79088843ea0337b2b5b032093779e7c78c756f1c53d1646a887c", "sky-e1c45f0482bb3662.bin": "e1c45f0482bb36623f0bb19cc3c306153c940cd402fa8ba29dcd639df51d94b6", "mars-27ee694c5b7d7442.bin": "27ee694c5b7d744297ea16048106cc3f749ab821653b2739be743ad8d93adff0", "mercury-f5eb081c159a6fa0.bin": "f5eb081c159a6fa0c7339c01409231898bea61857c04fa82a54ef24349fa6851", "moon-bc156a92aaef76a3.bin": "bc156a92aaef76a34e1969e94adec230773b8f06adc18d3c9e2b9b588c2e6bcb", "labels-7f96987e7c63327f.bin": "7f96987e7c63327fa25b30a39b3ad6d3521017da57f0f17e300303a233da4fba", "venus-ec47abe865eaa980.bin": "ec47abe865eaa980f3806d9cd91f35f5b6e6188745ee69b980c07072ae8f3f27", "spk1975-9ba28867d9cd1e4d.bin": "9ba28867d9cd1e4df07f6ae8ea5b42e0b6afc42809c4a7a9be2fac7d5360edc3", "spk1980-51c5952decfa4022.bin": "51c5952decfa4022291a82f1de6ea1afdc1badc72b4fda6f2b6bff20ffb5e5bd", "spk1985-b8c698583ff3ed94.bin": "b8c698583ff3ed9491cb801b8d4559fac7b491619f3ecd5ff9cb8b1a26d5ce9c", "spk1990-7c1bb8e9a2cf66d0.bin": "7c1bb8e9a2cf66d0e2b0f1f6ce03bbfeed7cbfd0fe687172d84d3ed924a57ad7", "spk1995-2f5ca0eee08900c8.bin": "2f5ca0eee08900c8686300312a74d61d2fef3045ad2bcf13a90bacabba8361fc", "spk2000-89236b86d2bbf23f.bin": "89236b86d2bbf23f6b19b946a46f29395cdd3ac8876429f512d3ca1e787d3cd3", "spk2005-99cb9acdae1b381c.bin": "99cb9acdae1b381ca802f9e5af16b80ee1045a6cf2651b216fc0e30f12194110", "spk2010-dc723d7ed4ddf0c8.bin": "dc723d7ed4ddf0c83d5b7715a6f699e1b15f3490c113e413ae1172226147c048", "spk2015-605039aab42e1784.bin": "605039aab42e17848e1c49ed299bbf9792d4c36fdcae8ded0c8e19bf85525ec2", "spk2020-c47d1111ffc0d5dc.bin": "c47d1111ffc0d5dc8de81f932cf909604d3abe96afc0fa6b0f882d7d569b78c6", "spk2025-30034b00b79c883d.bin": "30034b00b79c883d31216d0c69631caf3e20daad8a4fea5f8887ebadfa1fb60e", "spk2030-a6f545489adfc72e.bin": "a6f545489adfc72e45dbbcbb9fdfc1b33b842425265571909eca9461cd5d04d1", "spk2035-6a34143ecc40f3e8.bin": "6a34143ecc40f3e87be2ad8e2606295e5ecc7bc497b0436addb391a486fded7b", "spk2040-9ff930e0177b245d.bin": "9ff930e0177b245db5b733398433a4bb9d5838d740cc05da8a9bdd6a43757a27", "spk2045-61e79f7e0c8e366e.bin": "61e79f7e0c8e366e64877daf58ce969b2092ff28a2ada4d9dd43642063e1872d", "spk2050-8a00594ac90bb069.bin": "8a00594ac90bb0692bfd89b3f6a1cdbfc6728e4ce593ae952cde7f38a81d1cc8", "spk2055-06a6f31259a60410.bin": "06a6f31259a60410e7f6e275eeeb4a0a8e1b24dd893838b522c026be68d8e91f", "spk2060-3afcf3ca2717e858.bin": "3afcf3ca2717e858a7c923ea8cd5458122b8b55bfeed130a44427ee454902d91", "spk2065-ac6a060c7e7c47fc.bin": "ac6a060c7e7c47fcdd11829e28da6f2b21241e87ef1f77cb658ca26b8b72c63a", "spk2070-644c30b46d3a29db.bin": "644c30b46d3a29db89e81f458ed5138591873cde804d48af1985696b19f176fe", "spk2075-de5d43ebecffc6fa.bin": "de5d43ebecffc6fa5d9f7b4aec1edccdfd27a8e82486d6fa2b8f47f87ea44014", "index.html": "95294c64b8ad29a9cb034c35bd1188252e6949280b614999ed1ef19c27a8f50f", "icon-192.png": "9f749999b8f7f46961d1315b75eefe4a3eb646ebd5a45fc4512f5995ffe0cb5e", "icon-512.png": "d8bc5951bc438b97df670a6a8a0585e91fc78861372c4047d112f42d8c4593ef", "manifest.webmanifest": "152d11471dc06547d9dcc3b28eb294ba64d7fe0923b100f1e0e2051e591a19fd"};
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
