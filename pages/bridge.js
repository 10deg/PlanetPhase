/* The UI receives a local fetch, URL and history adapter. No global browser
 * API is replaced. Hash-based deep links also work from a file:// bookmark. */
async function launchPages(startUI, config) {
  'use strict';
  const $ = id => document.getElementById(id);
  const file = location.protocol === 'file:';
  const pending = new Map();
  const moonFile = 'PlanetPhase-moon-map.zip';
  const moonHint = '总览可查看月相。点击下载或导入月面地图补充包。';
  const blank = $('pp-loading');
  let seq = 0, stopped;
  const script = $('pp-worker');
  const objectURL = URL.createObjectURL(new Blob([script.textContent], {type:'text/javascript'}));
  const worker = new Worker(objectURL, {name:'PlanetPhase'});
  script.remove();
  function fail(reason) {
    stopped = reason;
    for (const task of pending.values()) task.reject(reason);
    pending.clear();
    blank.hidden = false;
    blank.textContent = 'PlanetPhase 无法启动。' + reason.message + ' 请刷新页面重试。';
    console.error(reason);
  }
  worker.onerror = e => fail(new Error(e.message || '浏览器未能运行离线计算模块。'));
  worker.onmessage = ({data:{id, progress, error, value, asset, lunar}}) => {
    if (asset) {
      assets.load(asset).then(bytes=>worker.postMessage({asset,bytes},[bytes]),
                              e=>worker.postMessage({asset,error:e.message}));
      return;
    }
    if (lunar !== undefined) { assets.lunar(lunar); return; }
    const task = pending.get(id);
    if (!task) return;
    if (progress) return task.progress?.(progress);
    pending.delete(id);
    if (error) task.reject(Error(error));
    else task.resolve(value);
  };

  function call(kind, value, {signal, progress, transfer = []} = {}) {
    if (stopped) return Promise.reject(stopped);
    const id = ++seq;
    function abort() {
      const task = pending.get(id);
      pending.delete(id);
      task?.reject(new DOMException('已取消', 'AbortError'));
    }
    return new Promise((resolve, reject) => {
      pending.set(id, {resolve, reject, progress});
      if (signal?.aborted) return abort();
      signal?.addEventListener('abort', abort, {once:true});
      worker.postMessage({id, kind, value}, transfer);
    }).finally(() => {
      pending.delete(id);
      signal?.removeEventListener('abort', abort);
    });
  }

  const localFetch = async (path, options={}) => {
    const {bytes, status, mime} = await call('get',path,options);
    return new Response(bytes, {status,headers:{'Content-Type':mime}});
  };
  async function imageURL(path) {
    const response = await localFetch(path);
    if (!response.ok) throw Error('图像不可用');
    return URL.createObjectURL(await response.blob());
  }
  async function loadImage(path) {
    const image = new Image();
    const url = await imageURL(path);
    try {
      image.src = url;
      await image.decode();
      return image;
    } finally { URL.revokeObjectURL(url); }
  }
  const images = new WeakMap();
  async function assignImage(image, path) {
    const key = {};
    images.set(image, key);
    try {
      const url = await imageURL(path);
      if (images.get(image) !== key) return URL.revokeObjectURL(url);
      const done = () => {
        URL.revokeObjectURL(url);
        image.removeEventListener('load', done);
        image.removeEventListener('error', done);
      };
      image.addEventListener('load', done);
      image.addEventListener('error', done);
      image.src = url;
    } catch {
      if (images.get(image) === key) image.dispatchEvent(new Event('error'));
    }
  }
  const pathFromHash = raw => {
    const m = /^#\/(preview|sky|moon|mars|venus|mercury)(?:\?(.*))?$/.exec(raw);
    return m ? '/' + m[1] + (m[2] ? '#' + m[2] : '') : '/' + raw;
  };
  // Keep the camera and observation settings on the current entry. Only
  // navigating to a different map adds an entry or changes the address.
  const base = location.href.split('#')[0];
  const view = () => history.state?.ppView || pathFromHash(location.hash);
  const address = path => {
    const page = path.split('#')[0];
    return page==='/' || page==='/preview' ? base : base+'#'+page;
  };
  const targets = new WeakMap();
  function setLink(link,path) {
    targets.set(link,path);
    const url = address(path);
    if (link.getAttribute('href')!==url) link.setAttribute('href',url);
  }
  const route = {
    get href(){ return base+'#'+view().replace('#','?'); },
    get pathname(){ return view().split('#')[0]; },
    get hash(){
      const path = view();
      return path.includes('#') ? path.slice(path.indexOf('#')) : '';
    },
    search:'',
  };
  const routeHistory = {
    get state(){return history.state;},
    pushState(data,title,path){ history.pushState({...data,ppView:path},title,address(path)); },
    replaceState(data,title,url){
      const path = url.startsWith('#') ? route.pathname+url : url;
      const target = address(path);
      if (target!==location.href) history.replaceState({...data,ppView:path},title,target);
      else if (history.state?.ppView!==path) history.replaceState({...data,ppView:path},title);
    },
  };
  // Continue accepting previously shared full URLs, including file:// links.
  if (location.hash.includes('?')) routeHistory.replaceState(history.state,'',pathFromHash(location.hash));
  const assets = createPageAssets(config,file,route.hash);

  function pick(accept) {
    return new Promise(resolve=>{
      const input = document.createElement('input');
      input.type = 'file'; input.accept = accept;
      input.onchange = () => resolve(input.files[0]);
      input.oncancel = () => resolve(null);
      input.click();
    });
  }
  async function changeSource(operation, planet) {
    const filter = {'import-dem':'.tif,.tiff','import-spk':'.bsp','import-offline':'.zip'}[operation];
    const selected = filter && await pick(filter);
    if (filter && !selected) return {canceled:true};
    const progress = message => { $('desktop-data-status').textContent = message; };
    const result = await call('change', {operation,planet,file:selected}, {progress});
    if (filter) navigator.storage?.persist?.().catch(()=>{});
    return result;
  }

  function moonSettings(ready) {
    const dialog = $('pp-moon'), status = $('pp-message'), entry = $('moon-entry');
    const progress = message => {status.textContent = message;};
    let busy = false;
    let controller;
    const open = () => {
      if (dialog.open) return;
      $('pp-remove').hidden = !ready.moon;
      $('pp-download').hidden = ready.moon || file;
      $('pp-link').hidden = !file || ready.moon;
      $('pp-import').hidden = ready.moon;
      $('pp-summary').textContent = ready.moon
        ? '已安装高清月相、全月晕渲和完整地貌目录。移除补充包后仍可使用总览中的低分辨率月相。'
        : '补充包包含高清月相、LunarMap Lite 连续底图和完整月面地貌目录。安装后会自动重新载入，保留观测时间和地点。';
      progress(ready.persistent ? '' : '当前浏览器禁止存储数据。请用普通浏览窗口打开本地 Pages 版。');
      dialog.showModal();
    };
    const close = () => {
      if (controller) controller.abort();
      if (!busy) dialog.close();
    };
    dialog.addEventListener('cancel', e => {e.preventDefault();close();});
    $('pp-cancel').onclick = close;
    $('pp-manage').onclick = open;
    if (!ready.moon) {
      const enable = node => {
        node.tabIndex = 0;
        node.title = moonHint;
        node.setAttribute('aria-label', '月球，下载或导入月面地图补充包');
        node.style.cursor = 'pointer';
        const activate = event => {
          if (event.type === 'keydown' && !['Enter',' '].includes(event.key)) return;
          event.stopPropagation(); event.preventDefault(); open();
        };
        node.addEventListener('click',activate,true);
        node.addEventListener('keydown',activate,true);
      };
      enable(entry);
      for (const link of document.querySelectorAll('[data-preview-body=moon] .phase-map')) enable(link);
    }
    async function install(kind) {
      if (busy) return;
      busy = true;
      const buttons = [...dialog.querySelectorAll('button:not(#pp-cancel)')];
      for (const btn of buttons) btn.disabled = true;
      try {
        let pack;
        if (kind === 'pick') {
          pack = await pick('.zip');
          if (!pack) return;
        } else if (kind === 'download') {
          controller = new AbortController();
          progress('正在下载月面地图补充包…');
          const response = await fetch('./'+moonFile, {signal:controller.signal,cache:'no-store'});
          if (!response.ok) throw Error('未能下载，请检查网络或选择已下载的 ZIP。');
          const reader = response.body.getReader(), parts = [];
          let count = 0;
          for (;;) {
            const {done,value} = await reader.read();
            if (done) break;
            parts.push(value);
            count += value.length;
            if (count > config.moonSize) {await reader.cancel();throw Error('补充包大小有误');}
            progress('正在下载 ' + (count/1048576).toFixed(1)+' / '+(config.moonSize/1048576).toFixed(1)+' MiB');
          }
          if (count !== config.moonSize) throw Error('月面地图下载不完整，请重试。');
          pack = new Blob(parts);
        }
        controller = null;
        $('pp-cancel').disabled = true;
        progress('正在更新本地数据…');
        const op = kind === 'remove' ? 'remove-moon' : 'import-moon';
        const result = await call('change',{operation:op,file:pack}, {progress});
        if (result.reload) {
          if (kind !== 'remove') navigator.storage?.persist?.().catch(()=>{});
          progress('已完成，正在载入…');
          location.reload();
        }
      } catch (e) {
        if (e.name === 'AbortError') dialog.close();
        else progress('未更改月面数据。' + e.message);
      } finally {
        busy = false;
        controller = null;
        for (const btn of buttons) btn.disabled = false;
        $('pp-cancel').disabled = false;
      }
    }
    $('pp-download').onclick = () => install('download');
    $('pp-import').onclick = () => install('pick');
    $('pp-remove').onclick = () => install('remove');
  }

  try {
    const data = await assets.prime();
    const ready = await call('boot',data,{transfer:[data.wasm,data.bundle,data.epoch]});
    URL.revokeObjectURL(objectURL);
    document.documentElement.toggleAttribute('data-moon-preview',!ready.moon);
    for (const a of document.querySelectorAll('.planet-nav a')) setLink(a,a.getAttribute('href'));
    const pages = Object.freeze({version:config.version,moonHint,assignImage,loadImage,setLink,
      target:a=>targets.get(a) || pathFromHash(a.hash)});
    Object.defineProperty(window,'planetsDesktop',{value:Object.freeze({pages,changeSource})});
    // Keep the existing map and tags PNG/JSON downloads in the browser.
    document.body.classList.remove('pp-starting');
    blank.hidden = true;
    startUI(localFetch, route, routeHistory);
    moonSettings(ready);
    assets.background();
    if (ready.warnings.length) {
      blank.hidden = false;
      blank.textContent = ready.warnings.join(' ') + ' 点击关闭';
      blank.onclick = () => { blank.hidden = true; };
    }
  } catch (error) { fail(error); }
}
