/* Dedicated worker. Static assets are mounted once. Browser-selected files
 * use random access through WORKERFS, including large strip-based BigTIFFs. */
'use strict';
let modulePP, FS, database, scope, activePack;
let spk, currentPeriod, customSPK, hasMoon, loadedMoon;
const mounted = new Set();
const periods = new Map();
const assetRequests = new Map();
const decoder = new TextDecoder();
const planets = ['moon', 'mercury', 'venus', 'mars'];
const moonFile = 'PlanetPhase-moon-map.zip';
const storageError = '浏览器无法保存离线数据，请检查隐私设置和可用空间。';
const report = (id, message) => postMessage({id, progress: message});

function api(op, arg = null) {
  const status = modulePP.ccall('request', 'number', ['string', 'string'],
    [op, op === 'get' ? arg : JSON.stringify(arg)]);
  const start = modulePP._body(), end = start + modulePP._length();
  try {
    const mime = modulePP.UTF8ToString(modulePP._mime());
    const bytes = modulePP.HEAPU8.subarray(start, end);
    if (op === 'get') return {status, mime, bytes: bytes.slice()};
    if (op === 'read' && status === 200) return bytes; // consumed synchronously, before the next call
    const value = JSON.parse(decoder.decode(bytes));
    if (status >= 400) throw new Error(value.error);
    return value;
  } finally {
    if (op !== 'read') modulePP._releaseReply();
  }
}

function openStore() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(scope, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('sources');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
}

function record(key, value, keyOnly=false) {
  const write = value !== undefined;
  if (!database) {
    if (write) throw new Error(storageError);
    return null;
  }
  return new Promise((resolve, reject) => {
    const tx = database.transaction('sources', write ? 'readwrite' : 'readonly');
    const store = tx.objectStore('sources');
    const request = keyOnly ? store.getKey(key) : !write ? store.get(key) :
      value === null ? store.delete(key) : store.put(value, key);
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(new Error(storageError));
  });
}

function mount(path, blobs) {
  FS.mkdirTree(path);
  FS.mount(modulePP.WORKERFS, {blobs}, path);
  // Minizip and SQLite issue many small reads. Keep a bounded read-ahead
  // window for each immutable file so a 1 GiB pack isn't copied into RAM.
  for (const {name, data} of blobs) {
    if (data.size < 2**20 || !/\.(zip|sqlite)$/i.test(name)) continue;
    const node = FS.lookupPath(path + '/' + name).node;
    const reader = new FileReaderSync();
    const block = name.endsWith('.zip') ? 1024 * 1024 : 128 * 1024;
    const cache = new Map();
    node.stream_ops = {...node.stream_ops, read(stream, buffer, offset, size, position) {
      let count = 0;
      while (count < size && position < data.size) {
        const start = Math.floor(position / block) * block;
        let part = cache.get(start);
        if (!part) {
          part = new Uint8Array(reader.readAsArrayBuffer(data.slice(start,start + block)));
          if (cache.size >= 6) cache.delete(cache.keys().next().value);
          cache.set(start,part);
        }
        const delta = position - start;
        const n = Math.min(part.length - delta, size - count);
        if (n <= 0) break;
        buffer.set(part.subarray(delta,delta+n),offset + count);
        count += n;
        position += n;
      }
      return count;
    }};
  }
}
function withFile(data, name, fn) {
  mount('/input', [{name, data}]);
  try { return fn(); }
  finally { FS.unmount('/input'); }
}

function loadPackage(buffer) {
  const length = new DataView(buffer).getUint32(0, true);
  const index = JSON.parse(decoder.decode(new Uint8Array(buffer, 4, length)));
  let offset = 4 + length;
  for (const [path, size] of index) {
    if (!/^(MapData|Interface|Tiles)\/[\w.-]+$/.test(path)) throw Error('内置数据目录有误');
    const name = '/builtin/' + path;
    FS.mkdirTree(name.slice(0, name.lastIndexOf('/')));
    FS.writeFile(name, new Uint8Array(buffer, offset, size), {canOwn: true});
    offset += size;
  }
  if (offset !== buffer.byteLength) throw new Error('内置资源不完整');
}

// All network and cache I/O is shared with the page's background downloads.
// Asset replies bypass the serial command queue, which may be awaiting one.
function requestAsset(key) {
  return new Promise((resolve,reject) => {
    assetRequests.set(key,{resolve,reject});
    postMessage({asset:key});
  });
}
async function requireGroup(key) {
  if (mounted.has(key)) return;
  loadPackage(await requestAsset(key));
  mounted.add(key);
}
function usePeriod(key,bytes) {
  periods.set(key,bytes);
  const path = '/builtin/MapData/de440s.bsp';
  if (currentPeriod) FS.unlink(path);
  FS.writeFile(path,new Uint8Array(bytes),{canOwn:true});
  if (currentPeriod) api('change',{operation:'reset-spk',planet:'mars'});
  currentPeriod = key;
}
async function selectPeriod(when) {
  if (customSPK || activePack || spk.periods.length === 1) return;
  const year = Number(when?.slice(0,4)) || new Date().getUTCFullYear();
  const index = Math.floor((year-Number(spk.periods[0].slice(3)))/5);
  const key = spk.periods[Math.max(0,Math.min(index,spk.periods.length-1))];
  if (key !== currentPeriod) usePeriod(key,periods.get(key) || await requestAsset(key));
}

async function getResource(url) {
  if (!/^\/(api\/|static\/)/.test(url)) throw Error('未知资源');
  const [path,query] = url.split('?');
  const params = new URLSearchParams(query);
  const match = /^\/api\/map\/(moon|mercury|venus|mars)\/(.+)$/.exec(path);
  const body = match?.[1], action = match?.[2];
  const sky = path === '/api/sky', report = action === 'ephemeris' || path === '/api/moon/phase';
  if (sky || report) await selectPeriod(params.get('when'));
  if (path.startsWith('/static/')) await requireGroup('sky');
  const health = action === 'health' || path === '/api/moon/map';
  const firstTile = action?.startsWith('tile/0/') &&
    (body === 'mars' ? params.get('texture') === 'synthetic' :
      (body === 'moon' || body === 'mercury') && !params.has('texture'));
  const low = action === 'dem.png' && params.get('resolution') === 'low' && body !== 'mercury';
  if (hasMoon && !loadedMoon && (path === '/api/moon/map' ||
      (body === 'moon' && !report && !firstTile && !low))) {
    postMessage({lunar:'正在解压并校验月面地图…'});
    try {
      const ready = await restart(true);
      if (!loadedMoon) throw Error(ready.warnings.join(' ') || '无法载入月面地图，请重新导入补充包。');
    } finally { postMessage({lunar:''}); }
  }
  if (body && !report && !health && !firstTile && !low && !(body === 'moon' && loadedMoon)) {
    await requireGroup(body);
    if (action === 'features' && body !== 'moon') await requireGroup('labels');
  }
  const result = api('get',url);
  // The settings show the full supported calendar, never the overlap of
  // the currently mounted excerpt. Custom ephemerides retain their own dates.
  const kernelInfo = !customSPK && !activePack && spk.periods.length > 1;
  const zoom = hasMoon && !loadedMoon && (sky || (report && (body === 'moon' || !body)));
  if ((health && kernelInfo) || zoom || ((sky || report) && kernelInfo && result.status===400)) {
    const data = JSON.parse(decoder.decode(result.bytes));
    if (result.status === 200) {
      if (health) Object.assign(data.ephemeris_kernel,{start:spk.start,end:spk.end});
      if (zoom) (sky ? data.bodies.moon : data).max_tile_zoom = spk.moonZoom;
    } else if (kernelInfo && data.error?.startsWith('当前星历的可用日期')) {
      data.error = '当前星历的可用日期约为 '+spk.start+' 至 '+spk.end+'（UTC）';
    }
    result.bytes = new TextEncoder().encode(JSON.stringify(data));
  }
  return result;
}

async function restoreDEM(planet, source) {
  const {entry, high, low} = source;
  if (!/^[a-f0-9]{32}$/.test(entry.asset)) throw Error('高程记录无效');
  const path = '/profile/imports/' + entry.asset;
  FS.mkdirTree(path);
  for (const [name, bytes] of [['low', low], ['high', high]]) {
    FS.writeFile(path + '/' + name + '.png', new Uint8Array(bytes), {canOwn:true});
  }
  FS.writeFile(path + '/.planetphase-import', '1');
  api('restore-dem', {planet, entry});
}

async function packRoot() {
  if (!navigator.storage?.getDirectory) throw Error('当前浏览器不支持高清包的本地存储');
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(scope, {create:true});
}

async function mountPack(root, src, validate) {
  if (!/^[a-f0-9]{32}$/.test(src.id)) throw Error('无效的数据包记录');
  const folder = await root.getDirectoryHandle(src.id);
  const blobs = [];
  for (const name of src.names) {
    if (!/^(cache|kernels)\/[\w.-]+$/.test(name)) throw Error('文件名无效');
    const handle = await folder.getFileHandle(name.replace('/', '-'));
    blobs.push({name, data:await handle.getFile()});
  }
  const path = '/packs/' + src.id;
  mount(path, blobs);
  try { api('activate', {...src, validate}); }
  catch (e) { FS.unmount(path); throw e; }
  if (activePack) FS.unmount('/packs/' + activePack.id);
  activePack = src;
}

async function installHD(file, id) {
  const root = await packRoot();
  const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), b=>b.toString(16).padStart(2,'0')).join('');
  const folder = await root.getDirectoryHandle(key, {create:true});
  const old = activePack;
  let activated = false, saved = false;
  mount('/input', [{name:'package.zip', data:file}]);
  try {
    const entries = api('inspect');
    const names = Object.keys(entries);
    const total = Object.values(entries).reduce((a,b)=>a+b,0);
    const estimate = await navigator.storage.estimate?.();
    if (estimate && estimate.quota - estimate.usage < total) throw Error('浏览器可用空间不足以解压高清包');
    let written = 0;
    for (const [name,size] of Object.entries(entries)) {
      report(id, '正在解压高清地图 ' + Math.floor(100 * written/total) + '%');
      const out = await folder.getFileHandle(name.replace('/', '-'), {create:true});
      const handle = await out.createSyncAccessHandle();
      try {
        api('member', name);
        for (let n = 0; n < size;) {
          const bytes = api('read');
          // OPFS may accept only a prefix of a chunk. Never advance the
          // archive until the whole buffer has reached the destination.
          for (let offset = 0; offset < bytes.length;) {
            const count = handle.write(bytes.subarray(offset), {at:n});
            if (!count) throw Error('浏览器写入空间不足，请使用普通窗口并检查磁盘空间。');
            n += count;
            written += count;
            offset += count;
          }
        }
        handle.flush();
      } finally { handle.close(); }
    }
    const source = {id:key, names, name:file.name};
    report(id, '正在核对瓦片、高程和星历…');
    await mountPack(root, source, true);
    activated = true;
    await record('hd', source);
    saved = true;
    if (old) await root.removeEntry(old.id, {recursive:true}).catch(()=>{});
    return {name:file.name};
  } finally {
    api('close');
    FS.unmount('/input');
    if (!saved) {
      if (activated) await restart();
      await root.removeEntry(key, {recursive:true}).catch(()=>{});
    }
  }
}

async function restore(withMoon=false) {
  const warnings = [];
  let lunar = null;
  customSPK = false;
  hasMoon = false;
  try {
    if (withMoon) lunar = await record('moon-zip');
    else hasMoon = !!(await record('moon-zip',undefined,true));
  } catch { warnings.push(storageError); }
  if (lunar) mount('/Data', [{name:moonFile, data:new Blob([lunar])}]);
  const ready = api('init');
  loadedMoon = ready.moon;
  if (withMoon) hasMoon = loadedMoon;
  if (lunar) FS.unmount('/Data');
  if (ready.warning) warnings.push(ready.warning);
  try {
    const hd = await record('hd');
    if (hd) await mountPack(await packRoot(), hd, false);
  } catch (e) { warnings.push('高清数据未能载入，已使用内置地图。' + e.message); }
  try {
    const spk = await record('spk');
    if (spk) {
      withFile(new Blob([spk.bytes]), 'ephemeris.bsp', ()=>
        api('change', {operation:'import-spk', planet:'mars', name:spk.name}));
      customSPK = true;
    }
  } catch { warnings.push('自定义星历无法读取，已恢复默认星历。'); }
  for (const key of planets) {
    try {
      const dem = await record(key);
      if (dem) await restoreDEM(key, dem);
    } catch { warnings.push('部分高程记录无效，已恢复默认高程。'); }
  }
  return {moon:hasMoon, warnings, persistent:!!database};
}

async function restart(withMoon=loadedMoon) {
  if (activePack) FS.unmount('/packs/' + activePack.id);
  activePack = null;
  return restore(withMoon);
}

async function boot({wasm, bundle, epoch, period, calendar, namespace}) {
  scope = namespace;
  spk = calendar;
  const [mod, db] = await Promise.all([
    PlanetCore({wasmBinary:new Uint8Array(wasm)}), openStore().catch(()=>null),
  ]);
  modulePP = mod; FS = mod.FS; database = db;
  FS.mkdirTree('/profile/imports');
  loadPackage(bundle);
  usePeriod(period, epoch);
  return restore();
}

async function change({operation, planet, file}, id) {
  if (!database) throw new Error(storageError);
  if (operation === 'remove-moon') { await record('moon-zip', null); return {reload:true}; }
  if (operation === 'import-moon') {
    if (!file || file.size > 128 * 1024 * 1024) throw Error('请选择配套的 PlanetPhase-moon-map.zip');
    report(id, '正在核对月面纹理、高程、底图和地貌目录…');
    const bytes = await file.arrayBuffer();
    withFile(new Blob([bytes]), moonFile, ()=>api('check-moon'));
    await record('moon-zip', bytes);
    return {reload:true};
  }
  if (!planets.includes(planet)) throw Error('无效的行星');
  if (operation === 'import-offline') return installHD(file, id);
  const arg = {operation, planet, name:file?.name};
  const spk = operation.endsWith('-spk');
  const key = spk ? 'spk' : planet;
  let saved = null, result;
  if (file) {
    if (spk && file.size > 1024**3) throw Error('星历文件超过 1 GiB');
    result = withFile(file, spk?'ephemeris.bsp':'surface.tif', ()=>api('change', arg));
  } else result = api('change', arg);
  try {
    if (file && spk) saved = {name:file.name, bytes:await file.arrayBuffer()};
    else if (file) {
      const read = name => FS.readFile('/profile/imports/'+result.entry.asset+'/'+name+'.png').buffer;
      saved = {entry:result.entry, low:read('low'), high:read('high')};
    }
    await record(key, saved);
    if (spk) customSPK = !!saved;
  } catch (e) {
    await restart();
    throw e;
  }
  return result;
}

// Serialise commands across IndexedDB transactions and ZIP validation. An
// aborted view must never commit an obsolete reply to a newly selected map.
let tail = Promise.resolve();
self.onmessage = ({data}) => {
  if (data.asset) {
    const request = assetRequests.get(data.asset);
    assetRequests.delete(data.asset);
    if (data.error) request.reject(Error(data.error));
    else request.resolve(data.bytes);
    return;
  }
  tail = tail.then(async () => {
    const {id, kind, value} = data;
    try {
      if (kind === 'get') {
        const result = await getResource(value);
        postMessage({id, value:result}, [result.bytes.buffer]);
      } else {
        const result = kind === 'boot' ? await boot(value) : await change(value,id);
        postMessage({id, value:result});
      }
    } catch (error) {
      postMessage({id,error:error.message || String(error)});
    }
  });
};
