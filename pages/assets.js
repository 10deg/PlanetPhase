/* Shared by the interactive reader and background cache. One in-flight
 * download per content-addressed URL, even if a map opens during prefetch. */
function createPageAssets(config, file, viewHash) {
  const $ = id=>document.getElementById(id);
  const {files,spk} = config;
  const root = new URL('./',location.href).href;
  const when = new URLSearchParams(viewHash.slice(1)).get('when');
  const year = Number(when?.slice(0,4)) || new Date().getUTCFullYear();
  const index = Math.floor((year-Number(spk.periods[0].slice(3)))/5);
  const period = spk.periods.length===1 ? spk.periods[0] :
    spk.periods[Math.max(0,Math.min(index,spk.periods.length-1))];
  const initial = ['phase','wasm',period];
  const all = Object.keys(files);
  const pending = new Map(), saved = new Set(), received = new Map();
  const info = $('map-version'), blank = $('pp-loading'), progress = $('pp-cache');
  const totalBytes = all.reduce((n,key)=>n+files[key].size,0);
  let cache, service, started = false, working = false, downloading = false;
  let lunar = '', stage = '', failed = false;
  const url = key=>new URL(files[key].name,root).href;
  const mib = n=>(n/1048576).toFixed(1);
  function amount(keys) {
    const total = keys.reduce((n,k)=>n+files[k].size,0);
    const read = keys.reduce((n,k)=>n+(saved.has(k)?files[k].size:received.get(k)||0),0);
    return mib(read)+' / '+mib(total)+' MiB';
  }
  function render() {
    if (!started) {
      blank.textContent = 'PlanetPhase　'+(stage || (downloading?'正在下载相位数据 ':'正在读取相位数据 ')+amount(initial));
      return;
    }
    let message = '';
    if (file) info.title = '单文件离线版';
    else if (!cache || !service) info.title = '浏览器未确认离线缓存';
    else if (saved.size===all.length && service.controller) info.title = '基础数据已缓存，可离线打开';
    else if (failed) {
      message = '离线缓存未完成，点击重试';
      info.title = message;
    } else {
      message = saved.size===all.length ? '正在确认离线缓存…' : '正在缓存地图和星历 '+amount(all);
      info.title = message;
    }
    const percent = Math.min(99,Math.floor(100*all.reduce((n,k)=>n+
      (saved.has(k)?files[k].size:received.get(k)||0),0)/totalBytes));
    progress.title = lunar || message;
    progress.setAttribute('aria-label',progress.title);
    progress.textContent = lunar ? '月图…' : failed ? '重试缓存' : '缓存 '+percent+'%';
    progress.style.setProperty('--cached',(lunar?100:percent)+'%');
    progress.hidden = !progress.title;
    progress.disabled = !failed || !!lunar;
  }
  async function openStore() {
    if (file) return;
    try {
      service = navigator.serviceWorker;
      if (!service) return;
      service.addEventListener('controllerchange',render);
      // Do not block the first frame on SW installation or an update check.
      service.register('./sw.js',{scope:'./',updateViaCache:'none'})
        .catch(()=>{if (!service.controller) service=null; render();});
      cache = await caches.open('planetphase:'+root+':files');
      const known = new Set((await cache.keys()).map(r=>r.url));
      for (const k of all) if (known.has(url(k))) saved.add(k);
    } catch { cache=null; }
  }
  async function checked(key, bytes) {
    const meta = files[key];
    if (bytes.length !== meta.size) return false;
    if (!globalThis.crypto?.subtle) return true;
    const hash = await crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')===meta.sha;
  }
  async function read(key) {
    const {size} = files[key];
    if (file) {
      const src = atob($('pp-'+key).textContent);
      const bytes = new Uint8Array(src.length);
      for (let i=0;i<src.length;i++) bytes[i]=src.charCodeAt(i);
      received.set(key,bytes.length);
      return bytes;
    }
    const path = url(key);
    if (cache && saved.has(key)) {
      const hit = await cache.match(path);
      if (hit) {
        const bytes = new Uint8Array(await hit.arrayBuffer());
        if (await checked(key,bytes)) return bytes;
        await cache.delete(path);
      }
      saved.delete(key);
    }
    downloading = true;
    received.set(key,0);
    render();
    const response = await fetch(path,{priority:started && working ? 'low' : 'high'});
    if (!response.ok) throw Error('缺少离线资源 '+key);
    const reader = response.body.getReader(), bytes = new Uint8Array(size);
    let count = 0;
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      if (count + value.length > size) {
        await reader.cancel();
        throw Error('离线资源大小有误 '+key);
      }
      bytes.set(value,count);
      count+=value.length;
      received.set(key,count);
      render();
    }
    if (!await checked(key,bytes)) throw Error('离线资源校验失败 '+key);
    if (cache) {
      try {
        await cache.put(path,new Response(bytes));
        saved.add(key);
      } catch { failed=true; }
    }
    return bytes;
  }
  function obtain(key) {
    if (!Object.hasOwn(files,key)) throw Error('未知资源 '+key);
    if (!pending.has(key)) pending.set(key,read(key).finally(()=>pending.delete(key)));
    return pending.get(key);
  }
  function expand(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).arrayBuffer();
  }
  async function prime() {
    render();
    await openStore();
    const parts = await Promise.all(initial.map(obtain));
    stage='正在解压相位数据…'; render();
    const [bundle,wasm,epoch] = await Promise.all(parts.map(expand));
    stage='正在初始化星历和地形…'; render();
    return {wasm,bundle,epoch,period,calendar:spk,namespace:'planetphase-pages-v1'};
  }
  async function fill() {
    if (working || !cache || !service) return;
    working = true; failed = false;
    const missing = all.filter(k=>!saved.has(k));
    const next = async ()=>{
      while (missing.length && !failed) {
        const key = missing.shift();
        if (!saved.has(key)) {
          try { await obtain(key); } catch { failed=true; }
        }
      }
    };
    await Promise.all([next(),next()]);
    working = false;
    render();
  }
  function background() {
    started = true;
    // The desktop brand has room for a percentage. On compact layouts
    // only a thin strip at the top is shown, clear of the disc controls.
    const place = () => {
      const parent = info.getClientRects().length ? info.parentNode : document.body;
      if (parent === progress.parentNode) return;
      if (parent === document.body) parent.append(progress);
      else info.after(progress);
    };
    place();
    new ResizeObserver(place).observe(info);
    render();
    if (file) return;
    progress.onclick = fill;
    window.addEventListener('online',fill);
    // Give the four discs priority over background map and ephemeris traffic.
    requestAnimationFrame(()=>requestAnimationFrame(fill));
    setTimeout(()=>{if (service && !service.controller) {failed=true;render();}},30000);
  }
  return {prime, background, load:async key=>expand(await obtain(key)),
    lunar:message=>{lunar=message;render();}};
}
