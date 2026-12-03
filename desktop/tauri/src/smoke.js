
function verifyPlanetPhase(level) {
  window.addEventListener('load', async () => {
    let report;
    try {
      const base = level === 'base';
      if (!window.planetsDesktop || document.querySelector('#map-left #projection')?.value !== 'observe') {
        throw new Error('桌面地图和相位模拟未初始化');
      }
      const observer = document.getElementById('left-observer');
      const display = document.getElementById('left-display');
      if (observer.hidden || !display.hidden || !observer.querySelector('#observation-readout')
        || Number(document.getElementById('darkside').value) !== 0.1) {
        throw new Error('观测标签页或地照默认值不正确');
      }
      document.getElementById('left-tab-display').click();
      const orientation = document.getElementById('observation-display');
      const night = document.getElementById('night-labels');
      if (!observer.hidden || display.hidden || orientation.nextElementSibling?.id !== 'brightness-field'
        || night.nextElementSibling?.classList.contains('label-density') !== true) {
        throw new Error('显示设置或暗部标注位置不正确');
      }
      night.click();
      if (night.getAttribute('aria-pressed') !== 'true') throw new Error('暗部标注无法启用');
      night.click();
      await Promise.all(['mercury', 'venus', 'mars'].map(async body => {
        const api = '/api/map/' + body + '/';
        const state = await (await fetch(api + 'health')).json();
        const dem = await fetch(api + 'dem.png', { method: 'HEAD' });
        const tile = await fetch(api + 'tile/0/0/0.jpg', { method: 'HEAD' });
        const report = await (await fetch(api + 'ephemeris?when=2026-12-03T12%3A00')).json();
        if (!state.offline_pack || !state.cache.available || !dem.ok || !tile.ok
          || base !== (state.cache.max_zoom === 2) || Boolean(state.dem_variants.high.version) === base
          || (level === 'portable' && state.offline_pack !== 'PlanetPhase-offline-data.zip')
          || report.ephemeris !== 'de440s.bsp' || !Number.isFinite(report.phase_angle_deg)) {
          throw new Error(body + ' 离线地图或星历校验失败');
        }
      }));
      document.getElementById('elevation-toggle').click();
      const deadline = Date.now() + 20000;
      while (!window.PlanetMap.state.elevation.dem && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      const source = document.getElementById('elevation-resolution').selectedOptions[0]?.textContent;
      if (window.PlanetMap.state.elevation.dem?.width !== (base ? 1024 : 4096)
        || !source?.includes('HRSC/MOLA') || !source?.includes('km/px')) {
        throw new Error('高程地图未按预期分辨率显示');
      }
      const invalid = await window.planetsDesktop.changeSource('invalid', 'mars');
      const invalidPNG = await window.planetsDesktop.savePNG('map.png', new Blob(['invalid']));
      if (invalid.error !== '无效的数据操作' || invalidPNG.error !== '无法保存无效或过大的 PNG'
        || parseFloat(getComputedStyle(document.body).fontSize) < 15
        || !Array.from(document.querySelectorAll('.map-header, .layer-panel, .info-panel'))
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
