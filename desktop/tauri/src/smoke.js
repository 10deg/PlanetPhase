
function verifyPlanetPhase(level) {
  const lite = level.startsWith('lite'), mixed = level.startsWith('lite-lowres');
  const previewOnly = mixed && !level.startsWith('lite-lowres-moon');
  const detail = level.startsWith('lite-4096') || mixed;
  async function verifySurface(relief) {
    const state = window.PlanetMap.state;
    const elevation = state.elevation;
    if (elevation.enabled !== relief) document.getElementById('elevation-toggle').click();
    if (elevation.enabled !== relief) throw new Error('未能切换高程图层');

    // The API probes below use separate requests. Only the map's own state
    // can tell us whether the current raster made it onto the canvas.
    const deadline = performance.now() + 20000;
    for (;;) {
      const needsDem = relief || (state.basemap === 'synthetic' && state.observation.phase);
      const error = document.getElementById('ephemeris-error').textContent;
      if (error) throw new Error('地图星历加载失败，' + error);
      if (needsDem && elevation.demError) throw new Error(elevation.demError);
      if (!relief && state.source.error) throw new Error(state.source.error);
      let waiting;
      if (!state.health) waiting = '地图元数据';
      else if (needsDem && !elevation.demRequest) waiting = '发起高程请求';
      else if (needsDem && !elevation.dem) waiting = '高程图下载或解码';
      else if (!relief && (!state.source.pixels || state.source.pending)) waiting = '光学底图拼接';
      else if (!state.observation.report) waiting = '地图星历';
      else if (!state.features.length || state.featuresRequest ||
               document.getElementById('search-input').disabled) waiting = '地貌目录';
      else if (state.densitySource !== state.features || state.gateElevation !== relief) waiting = '标注优先级';
      else if (!state.projected.key || !state.projected.canvas ||
               state.projected.demRequest !== (needsDem ? elevation.demRequest : null)) {
        waiting = relief ? '首次绘制高程图' : '绘制光学底图';
      }
      else break;
      if (performance.now() >= deadline) {
        throw new Error('等待' + waiting + '超时，' + state.planet + ' / ' + elevation.resolution);
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }

    if (!relief) return;
    const expectedWidth = detail ? 2048 : lite ? 512 : level === 'base' ? 1024 : 4096;
    const { width, height } = elevation.dem;
    if (width !== expectedWidth || height !== expectedWidth / 2) {
      throw new Error(`高程图尺寸为 ${width}×${height}，预期 ${expectedWidth}×${expectedWidth / 2}`);
    }
    const source = document.getElementById('elevation-resolution').selectedOptions[0]?.textContent;
    if (!source?.includes('HRSC/MOLA') || !source.includes('km/px')) {
      throw new Error('高程数据源或采样间距显示异常，' + (source || '未选中数据源'));
    }
  }

  async function verifyLabels() {
    const map = window.PlanetMap;
    const state = map.state;
    const wait = async (condition, reason) => {
      const deadline = performance.now() + 30000;
      while (!condition()) {
        if (state.featureError) throw new Error(state.featureError);
        if (performance.now() >= deadline) throw new Error(state.planet + ' 等待' + reason + '超时');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    };
    // Fixed viewpoints avoid dependence on the current phase and the clock.
    for (const [body, id, invalidId] of [
      ['moon', '1296', null],
      ['mercury', '16099', '16065'], ['venus', '16207', '1425'], ['mars', '4453', '16043'],
    ]) {
      if (previewOnly && body === 'moon') continue;
      document.querySelector('.planet-nav [data-planet="' + body + '"]').click();
      map.setProjection('globe');
      await wait(() => state.health?.body === body && state.features.length && !state.featuresRequest &&
        state.labelHits.length > 0 && !state.renderQueued, '当前行星地貌首帧');
      if (mixed && body === 'moon') {
        await wait(() => state.basemap === 'lunar' && state.source.pixels && !state.source.pending,
          'LunarMap Lite 全月晕渲');
        if (state.source.error || state.tileFailed.size) throw new Error('全月晕渲瓦片读取失败');
      }
      const feature = state.featureById.get(id);
      if (!feature?.outline || (invalidId && !state.detachedOutlines.has(state.featureById.get(invalidId))) ||
          state.detachedOutlines.has(feature) || !state.features.every(f =>
            [f.relief, f.contrast].every(n => Number.isFinite(n) && n >= 0 && n <= 100))) {
        throw new Error(body + ' 地貌轮廓、异常筛选或优先级数据缺失');
      }
      Object.assign(state.globe, {lon: feature.lon, lat: feature.lat, zoom: 5});
      map.selectFeature(feature, {search: true, detail: false});
      await wait(() => state.labelHits.some(row => row.feature === feature && row.selected &&
        !row.detached && row.score > 0) && !state.renderQueued, '选中地貌绘制');
    }
  }

  window.addEventListener('load', async () => {
    let report;
    try {
      const base = level === 'base';
      if (!window.planetsDesktop || document.getElementById('phase-preview').hidden ||
          document.getElementById('preview-phases').getAttribute('aria-selected') !== 'true') {
        throw new Error('启动时未打开总览的相位预览');
      }
      const deadline = performance.now() + 30000;
      while (document.querySelectorAll('.phase-map[href]').length !== (previewOnly ? 3 : 4) ||
             document.querySelector('[data-preview-body=moon][aria-busy]')) {
        if (performance.now() > deadline) throw new Error('总览相位预览加载超时');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      if (previewOnly && !document.querySelector('[data-preview-body=moon] .phase-map[aria-disabled=true]:not([href])')) {
        throw new Error('月相总览未禁用完整地图入口');
      }
      document.getElementById('preview-sky').click();
      while (!document.querySelector('[data-sky-thumb=mars]')) {
        if (performance.now() > deadline) throw new Error('天空示意图加载超时');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      document.querySelector('[data-sky-thumb=mars]').click();
      while (!document.querySelector('#sky-callout .phase-map[href]')) {
        if (performance.now() > deadline) throw new Error('天空示意图相位窗口加载超时');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      document.querySelector('#sky-callout .phase-map').click();
      if (location.pathname !== '/mars' || document.querySelector('#map-left #projection')?.value !== 'observe') {
        throw new Error('桌面地图和相位模拟未初始化');
      }
      const observer = document.querySelector('#map-window-observer #observer-height');
      const display = document.getElementById('map-display');
      const moon = document.querySelector('.planet-nav [data-planet="moon"]');
      if (!moon || window.PlanetMap.moon.enabled === previewOnly || !document.querySelector('#preview-entry') ||
          (previewOnly && (moon.hasAttribute('href') || moon.getAttribute('aria-disabled') !== 'true'))) {
        throw new Error('月球入口状态与补充包不符');
      }
      if (!observer || observer.value !== '0' || display.hidden
        || !document.querySelector('#map-right #planet-info')
        || Number(document.getElementById('darkside').value) !== 0.1) {
        throw new Error('观测信息、行星显示或暗部亮度初始化失败');
      }
      const night = document.getElementById('night-labels');
      document.getElementById('map-label-options-toggle').click();
      if (document.getElementById('map-label-appearance').hidden || night.hidden) {
        throw new Error('标注设置未展开');
      }
      night.click();
      if (night.getAttribute('aria-pressed') !== 'true') throw new Error('暗部标注无法启用');
      night.click();
      document.getElementById('annot-detail-fold').click();
      await Promise.all(['moon', 'mercury', 'venus', 'mars'].map(async body => {
        const api = '/api/map/' + body + '/';
        const state = await (await fetch(api + 'health')).json();
        const dem = await fetch(api + 'dem.png', { method: 'HEAD' });
        const tile = await fetch(api + 'tile/0/0/0.jpg', { method: 'HEAD' });
        const report = await (await fetch(api + 'ephemeris?when=2026-12-03T12%3A00&events=1')).json();
        if (mixed && !previewOnly && body === 'moon') {
          if (!state.textures.lunar || state.textures.wac) throw new Error('月面底图配置错误');
          for (const x of [0, 1]) {
            const response = await fetch(api + 'tile/0/' + x + '/0.jpg?texture=lunar');
            if (!response.ok) throw new Error('全月晕渲瓦片读取失败');
            const bitmap = await createImageBitmap(await response.blob());
            bitmap.close();
          }
        }
        const zoom = mixed ? {moon: previewOnly ? 0 : 3, mercury: 0, venus: 1, mars: 1}[body]
          : body === 'moon' ? 3 : 2;
        const high = zoom === 0 ? 0 : body === 'moon' ? 4096 : 2048;
        const grids = state.dem_variants;
        if (!state.offline_pack || !state.cache.available || !dem.ok || !tile.ok
          || (lite && (state.cache.format !== 'webp' || tile.headers.get('content-type') !== 'image/webp'))
          || (lite && !detail && (state.cache.max_zoom > 1 || state.dem_variants.high.version || state.dem_variants.low.width !== 512))
          || (detail && (state.cache.max_zoom !== zoom || !grids.low.version || grids.low.width !== 1024 ||
            (grids.high.version ? grids.high.width : 0) !== high))
          || (!lite && body !== 'moon' && (base !== (state.cache.max_zoom === 2) || Boolean(state.dem_variants.high.version) === base))
          || (body === 'moon' && (!report.lunar?.phase_name || !state.dem_variants.low.version))
          || (level === 'portable' && state.offline_pack !== 'PlanetPhase-offline-data.zip')
          || !report.events?.transit_utc || !Number.isFinite(report.geocentric?.distance_au)
          || report.ephemeris !== (lite && !level.endsWith('-de440s') ? 'Astropy / ERFA' : 'de440s.bsp') ||
          !Number.isFinite(report.phase_angle_deg)) {
          throw new Error(body + ' 离线地图或星历校验失败');
        }
      }));
      await verifySurface(true);
      await verifySurface(false);
      await verifyLabels();
      const invalid = await window.planetsDesktop.changeSource('invalid', 'mars');
      const invalidPNG = await window.planetsDesktop.savePNG('map.png', new Blob(['invalid']));
      const invalidTags = await window.planetsDesktop.saveTags(new Blob(['{}']));
      if (invalid.error !== '无效的数据操作' || invalidPNG.error !== '无法保存无效或过大的 PNG'
        || invalidTags.error !== '无法保存无效或过大的标签文件'
        || !document.getElementById('map-measure')
        || !document.getElementById('map-layout-reset')
        || !Array.from(document.querySelectorAll('.map-header, .map-sidebar, .info-panel'))
          .every(panel => panel.scrollWidth <= panel.clientWidth + 1)) {
        throw new Error('桌面文件桥接或窗口排版校验失败');
      }
      const engine = navigator.userAgent.includes('Windows') ? 'WebView2' : 'WebKit';
      report = { ok: true, message: `PlanetPhase ${engine} smoke test passed (${level}, ${innerWidth}×${innerHeight})` };
    } catch (error) {
      report = { ok: false, message: String(error.message || error) };
    }
    await fetch('/_desktop/smoke', {
      method: 'POST', headers: { 'X-PlanetPhase': '1' }, body: JSON.stringify(report),
    });
  }, { once: true });
}
