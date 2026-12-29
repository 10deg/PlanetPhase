/* Run against a local atlas with built caches: node tests/map_ui.cjs [port] */
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

async function checkPhasePreview(browser, port) {
  const page = await browser.newPage({viewport: {width: 1350, height: 866}});
  const errors = [], requests = [];
  page.setDefaultTimeout(12000);
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => {
    const url = new URL(req.url());
    if (url.pathname.startsWith('/api/')) requests.push(url);
  });
  const ready = () => page.waitForFunction(() =>
    document.querySelectorAll('.phase-card:not([aria-busy]) .phase-map[href]').length === 4 &&
    [...document.querySelectorAll('.phase-percent')].every(e => e.textContent.endsWith('%')));
  const moon = page.locator('[data-preview-body="moon"]');
  // A slow elevation tile must not hold up the preview or its navigation.
  let releaseTerrain;
  const terrain = new Promise(resolve => { releaseTerrain = resolve; });
  await page.route('**/moon/dem.png?resolution=low', async route => {
    await terrain;
    await route.continue();
  });
  await page.goto('http://127.0.0.1:' + port +
    '/preview#when=2026-12-01T07%3A00&tz=%2B8&observer-lat=39.9&observer-lon=116.4&observer-height=100&mirror=h',
    {waitUntil: 'domcontentloaded'});
  await ready();
  assert.equal(requests.filter(u => u.pathname.endsWith('/ephemeris') &&
    u.searchParams.has('preview') && !u.searchParams.has('events')).length, 4);
  assert.equal(requests.filter(u => u.pathname.includes('/tile/0/')).length, 6);
  assert.deepEqual(requests.filter(u => u.pathname.endsWith('/dem.png')).map(u => u.pathname + u.search).sort(),
    ['/api/map/mars/dem.png?resolution=low', '/api/map/moon/dem.png?resolution=low',
      '/api/map/venus/dem.png?resolution=low&fill=1']);
  assert.deepEqual(requests.filter(u => u.pathname.startsWith('/api/map/mars/tile/')).map(u => u.searchParams.get('texture')),
    ['synthetic', 'synthetic']);
  assert.ok(await page.evaluate(() => {
    const path = id => document.getElementById('map-icon-' + id).getAttribute('d');
    return [...document.querySelectorAll('[data-action=labels] svg path')].every(p => p.getAttribute('d') === path('terrain')) &&
      document.querySelector('[data-preview-body=moon] [data-adjust=darkside] svg path').getAttribute('d') === path('earthshine');
  }));
  const venus = page.locator('[data-preview-body=venus]');
  assert.equal(await venus.locator('[data-slider=brightness]').inputValue(), '1.2');
  assert.equal(await venus.locator('[data-slider=darkside]').inputValue(), '0.2');
  assert.ok(await venus.locator('canvas').evaluate(canvas => {
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let lit = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] !== pixels[i+1] || pixels[i] !== pixels[i+2]) return false;
      if (pixels[i] > 40) lit++;
    }
    return lit > 100;
  }));
  assert.ok(await page.locator('#map-shell #phase-preview').isVisible());
  assert.equal(await page.locator('.planet-nav a:visible').count(), 5);
  assert.equal(await page.getAttribute('#preview-entry', 'aria-current'), 'page');
  assert.equal(await page.getAttribute('#preview-phases', 'aria-selected'), 'true');
  assert.equal(await page.innerText('#preview-phases'), '相位预览');
  assert.equal(await page.innerText('#preview-sky'), '天空示意图');
  assert.deepEqual(await page.locator('#preview-scale option').allTextContents(), ['相同直径', '真实大小']);
  assert.equal(await page.locator('.preview-caption').count(), 0);
  assert.equal(requests.length, 13);
  await venus.locator('[data-adjust=brightness]').click();
  for (let i = 0; i < 4; i++) await venus.locator('[data-slider=brightness]').press('ArrowLeft');
  const venusBrightness = value => page.waitForFunction(expected =>
    new URLSearchParams(document.querySelector('[data-preview-body=venus] .phase-map').hash.slice(1)).get('brightness') === expected, value);
  await venusBrightness('1');
  await venus.locator('[data-action=reset]').click();
  await venusBrightness('1.2');
  // Reset also clears the per-card mirror inherited from the link.
  await venus.locator('[data-mirror=h]').click();
  assert.ok(await page.locator('.phase-card').evaluateAll(cards => cards.every(card => {
    const rect = selector => card.querySelector(selector).getBoundingClientRect();
    const box = card.getBoundingClientRect(), disc = rect('.phase-disc'), zoom = rect('.phase-zoom');
    const mirror = rect('[data-mirror=h]'), orientation = rect('.phase-orientation');
    const radius = Number(card.querySelector('canvas').dataset.diameter) / 2;
    const dx = Math.max(0, zoom.left - disc.left - disc.width / 2);
    const dy = Math.max(0, zoom.top - disc.top - disc.height / 2);
    return disc.height >= .85 * card.clientHeight && Math.hypot(dx, dy) >= radius &&
      box.bottom - zoom.bottom < 12 && box.right - zoom.right < 12 && zoom.left >= box.left &&
      rect('.phase-map').left >= disc.left && rect('.phase-map').right < disc.right &&
      rect('.phase-adjust [data-action=labels]').bottom < zoom.top &&
      zoom.left <= mirror.left && mirror.right <= rect('[data-mirror=v]').left &&
      rect('[data-mirror=v]').right <= orientation.left && orientation.right <= rect('[data-action=out]').left &&
      [...card.querySelectorAll('.phase-key')].every(key => key.querySelector('svg path').getAttribute('d').length > 2);
  })));
  assert.equal(await page.locator('#map-left #phase-index .phase-stats:visible').count(), 4);
  assert.equal(await page.locator('.phase-card .phase-stats').count(), 0);
  assert.ok(await page.locator('.phase-stats').evaluateAll(groups => groups.every(group => {
    const values = [...group.querySelectorAll('dd')];
    return values.length === 6 && new Set(values.map(v => getComputedStyle(v).fontSize)).size === 1 &&
      group.querySelector('.phase-elongation').textContent.endsWith('°') &&
      Number.isFinite(Number(group.querySelector('.phase-mag').textContent));
  })));
  await page.waitForFunction(() => document.querySelector('[data-preview-body=moon] canvas').width > 288);
  const before = await moon.locator('canvas').evaluate(canvas => canvas.toDataURL());
  releaseTerrain();
  await page.waitForFunction(previous => {
    const canvas = document.querySelector('[data-preview-body=moon] canvas');
    return canvas.width > 288 && canvas.toDataURL() !== previous;
  }, before);
  const shaded = await moon.locator('canvas').evaluate(canvas => canvas.toDataURL());
  await page.selectOption('#preview-orientation', 'north');
  await page.waitForFunction(previous =>
    document.querySelector('[data-preview-body="moon"] canvas').toDataURL() !== previous, shaded);
  assert.equal(requests.length, 13);
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('.phase-card canvas')].every(c =>
    c.width > 0 && c.getContext('2d').getImageData(c.width/2,c.height/2,1,1).data[3] > 0)));
  await page.setViewportSize({width: 390, height: 844});
  await page.click('#phase-index-toggle');
  assert.ok(await page.locator('#phase-index').isVisible());
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#phase-index').isHidden());
  assert.equal(await page.locator('.planet-nav a:visible').count(), 5);
  assert.ok(await page.evaluate(() => {
    const grid = document.getElementById('phase-preview');
    return grid.scrollWidth <= grid.clientWidth;
  }));
  await page.fill('#observer-lat', '99');
  await page.waitForSelector('#ephemeris-error');
  assert.equal(await page.locator('.phase-card[aria-busy]').count(), 0);
  assert.equal(await page.locator('.phase-map[href]').count(), 0);
  await page.fill('#observer-lat', '39.9');
  await page.selectOption('#preview-orientation', 'zenith');
  await page.click('[data-nudge="+60"]');
  await page.waitForFunction(() => document.querySelector('[data-stats-body="moon"] .phase-percent').textContent === '53.1%');
  await ready();
  assert.equal(requests.filter(u => u.pathname.includes('/tile/')).length, 6);
  for (const body of ['moon', 'mercury', 'venus', 'mars']) {
    const href = new URL(await page.locator('[data-preview-body="' + body + '"] .phase-map').getAttribute('href'), page.url());
    assert.equal(href.pathname, '/' + body);
    const p = new URLSearchParams(href.hash.slice(1));
    for (const [k,v] of Object.entries({when: '2026-12-01T08:00', tz: '+8', p: 'observe',
      'observer-lat': '39.9', 'observer-height': '100', orientation: 'zenith', mirror: 'h'})) assert.equal(p.get(k), v);
  }
  await moon.locator('.phase-map').click();
  await page.waitForFunction(() => PlanetMap.state.planet === 'moon' && PlanetMap.state.observation.report?.lunar);
  await page.click('#map-left-divider');
  await page.click('#preview-entry');
  await ready();
  await page.click('#moon-entry');
  await page.waitForFunction(() => location.pathname === '/moon' && PlanetMap.state.observation.report?.lunar);
  assert.ok(await page.locator('#map-left').isHidden());
  await page.setViewportSize({width: 1350, height: 866});
  await page.waitForFunction(() => PlanetMap.state.features.length && PlanetMap.state.source.pixels);
  assert.equal(await page.inputValue('#orientation'), 'zenith');
  await page.fill('#search-input', '哥白尼环形坑');
  assert.match(await page.innerText('.search-result:first-child'), /哥白尼/);
  await page.fill('#search-input', 'Copernicus');
  await page.click('.search-result:first-child');
  await page.waitForFunction(() => PlanetMap.state.selected?.id === '1296' && !PlanetMap.state.interacting);
  await page.click('#selection-info summary');
  await page.waitForFunction(() => PlanetMap.state.sourcesOpen);
  await page.click('#selection-info .tag-editor > button');
  assert.ok(await page.locator('#selection-info details[open]').isVisible());
  await page.click('#tag-open');
  await page.fill('#tag-group-name', '下弦月');
  await page.click('#tag-save');
  await page.click('#tag-open');
  await page.click('#selection-info .tag-editor > button');
  await page.click('#tag-open');
  await page.selectOption('#tag-list .tag-row:last-child select', 'star');
  await page.click('#tag-modes [data-mode="only"]');
  await page.waitForFunction(() => {
    const {tagHits, labelHits} = PlanetMap.state;
    return tagHits.length === 1 && tagHits[0].tags.length === 2 && labelHits.every(h => h.feature.id === '1296');
  });
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#tag-export')]);
  assert.equal(download.suggestedFilename(), 'moon-feature-tags.json');
  await page.setInputFiles('#tag-file', await download.path());
  await page.click('#tag-merge');
  assert.equal(await page.locator('#tag-list .tag-row').count(), 2);
  await page.click('#tag-open');
  await page.goBack();
  await ready();
  assert.equal(new URL(page.url()).pathname, '/preview');
  assert.equal(await page.inputValue('#when'), '2026-12-01T08:00');
  await page.click('[data-preview-body="mars"] .phase-map');
  await page.waitForFunction(() => PlanetMap.state.planet === 'mars' && PlanetMap.state.features.length);
  assert.equal(await page.getAttribute('#tag-visible', 'data-mode'), 'off');
  await page.click('#preview-entry');
  await ready();
  await page.click('.planet-nav [data-planet="mars"]');
  await page.waitForFunction(() => location.pathname === '/mars' && PlanetMap.state.features.length);
  await page.click('[data-planet="moon"]');
  await page.waitForFunction(() => PlanetMap.state.planet === 'moon' && PlanetMap.state.features.length);
  assert.equal(await page.getAttribute('#tag-visible', 'data-mode'), 'only');
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Lightweight phase preview, history, lunar search and tag exchange passed');
}

async function checkDisplayDefaults(browser, port) {
  const page = await browser.newPage({viewport: {width: 1536, height: 882}, deviceScaleFactor: 2});
  page.setDefaultTimeout(12000);
  const host = 'http://127.0.0.1:' + port;
  const time = 'when=2026-12-26T20%3A00&tz=%2B8&observer-lat=39.9&observer-lon=116.4';
  const tiles = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => {
    if (req.url().includes('/tile/1/')) tiles.push(new URL(req.url()).pathname);
  });
  const ready = planet => page.waitForFunction(p => {
    const s = window.PlanetMap?.state;
    return s?.health?.body === p && s.features.length && s.observation.report && !s.renderQueued;
  }, planet);
  const display = () => page.evaluate(() => {
    const s = PlanetMap.state, e = s.elevation, o = s.observation;
    return [o.phase, s.base, s.texture, e.enabled, s.basemap, e.palette, e.reverse, o.darkside, s.brightness, s.contrast];
  });
  try {
    await page.goto(host + '/preview#size=angular&' + time);
    assert.equal(await page.innerText('#preview-entry'), '总览');
    const sharp = () => page.waitForFunction(() => {
      const canvas = document.querySelector('[data-preview-body=moon] canvas');
      return canvas.width > 600 && Math.abs(canvas.width - canvas.clientWidth * devicePixelRatio) <= 1;
    });
    await sharp();
    await page.waitForFunction(() => performance.getEntriesByType('resource').filter(r => r.name.includes('/tile/1/')).length === 8);
    assert.equal(tiles.length, 8);
    assert.ok(tiles.every(path => path.includes('/moon/')));
    const moon = page.locator('[data-preview-body=moon]');
    await moon.locator('[data-action=in]').click();
    await sharp();
    assert.equal(tiles.length, 8);
    await page.setViewportSize({width: 1215, height: 882});
    await page.click('[data-preview-body=venus] .phase-map');
    await ready('venus');
    assert.deepEqual(await display(), [true, false, false, true, 'color', 'gray', true, .2, 1.2, 1.2]);
    assert.ok(await page.isHidden('label:has(#light-on)'));
    await page.locator('#elevation-offset').scrollIntoViewIfNeeded();
    for (const [track, id, start, end] of [
      ['range', 'low-slider', 0, .2], ['range', 'high-slider', 1, .8], ['color', 'offset', .5, .7],
    ]) {
      const box = await page.locator('.elevation-' + track + '-track').boundingBox();
      const slider = page.locator('#elevation-' + id);
      const value = await slider.inputValue();
      await page.mouse.move(box.x + start * box.width, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + end * box.width, box.y + box.height / 2, {steps: 5});
      await page.mouse.up();
      assert.notEqual(await slider.inputValue(), value);
    }
    await page.click('[data-planet=mercury]');
    await ready('mercury');
    assert.deepEqual(await display(), [true, true, true, false, 'color', 'gray', true, 0, 1, 1]);
    await page.click('[data-planet=mars]');
    await ready('mars');
    const source = await page.evaluate(() => PlanetMap.state.health.textures.synthetic ? 'synthetic' : 'color');
    assert.deepEqual(await display(), [true, false, true, false, source, 'gray', true, .1, 1, 1]);
    await page.setViewportSize({width: 1004, height: 882});
    await page.click('[data-planet=moon]');
    await ready('moon');
    assert.deepEqual(await display(), [true, true, true, false, 'color', 'gray', true, .1, 1, 1]);
    assert.ok(await page.isDisabled('#surface-texture'));
    assert.equal(await page.getAttribute('#night-labels use', 'href'), '#map-icon-moon');
    assert.equal(await page.getAttribute('#earthshine-toggle use', 'href'), '#map-icon-earthshine');
    assert.equal(await page.getAttribute('#labels-toggle use', 'href'), '#map-icon-terrain');
    await page.click('#map-label-options-toggle');
    await page.waitForFunction(() => {
      const bar = document.querySelector('.map-find').getBoundingClientRect();
      const panel = document.querySelector('#annot-detail').getBoundingClientRect();
      return panel.width && Math.abs(bar.left - panel.left) < 1 && Math.abs(bar.right - panel.right) < 1;
    });
    await page.click('#map-label-options-toggle');
    assert.ok(await page.evaluate(() => {
      const rect = id => document.getElementById(id).getBoundingClientRect();
      const h = rect('disk-mirror-h'), v = rect('disk-mirror-v'), z = rect('zoom-out');
      return h.right <= v.left && v.right <= z.left && h.y === z.y &&
        rect('map-header').bottom <= rect('map-sun').top && !PlanetMap.state.active.has('statio');
    }));
    await page.click('#earthshine-options');
    await page.press('#earthshine-brightness', 'ArrowRight');
    await page.press('#earthshine-brightness', 'Escape');
    assert.ok(await page.isHidden('#earthshine-panel'));
    await page.click('#earthshine-toggle');
    await page.waitForFunction(() => location.hash.includes('earthshine=0') && location.hash.includes('dark=0.105'));
    await page.reload();
    await ready('moon');
    assert.equal(await page.getAttribute('#earthshine-toggle', 'aria-pressed'), 'false');
    await page.evaluate(() => { location.hash = 'p=observe&layer=texture&base=1&texture=0'; });
    await page.waitForFunction(() => !PlanetMap.state.observation.phase);
    assert.ok(await page.isChecked('#surface-texture'));
    await page.click('#phase-toggle');
    assert.ok(await page.isDisabled('#surface-texture'));
    assert.deepEqual(errors, []);
    console.log('Retina phase refinement, per-body display defaults, elevation handles, lunar controls and legacy links passed');
  } finally { await page.close(); }
}

async function checkMiniSimulators(browser, port) {
  const page = await browser.newPage({viewport: {width: 1380, height: 740}, hasTouch: true});
  page.setDefaultTimeout(10000);
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => { if (req.url().includes('/api/')) requests.push(req.url()); });
  const moon = page.locator('[data-preview-body="moon"]');
  const mars = page.locator('[data-preview-body="mars"]');
  const disc = moon.locator('canvas');
  const params = async card => new URL(await card.locator('.phase-map').getAttribute('href'), page.url()).hash;
  const ready = () => page.waitForFunction(() => document.querySelectorAll('.phase-map[href]').length === 4);
  const zoomed = () => page.waitForFunction(() =>
    parseFloat(document.querySelector('[data-preview-body="moon"] .phase-zoom output').value) > 1);
  const original = () => page.waitForFunction(() =>
    document.querySelector('[data-preview-body="moon"] .phase-zoom output').value === '1.00×');
  try {
    await page.goto('http://127.0.0.1:' + port + '/preview#when=2026-12-01T08%3A00&tz=%2B8');
    await ready();
    await page.waitForFunction(() => {
      const canvas = document.querySelector('[data-preview-body=mars] canvas');
      return Math.abs(canvas.width - canvas.clientWidth * devicePixelRatio) <= 1 &&
        performance.getEntriesByType('resource').some(r => r.name.includes('/mars/dem.png'));
    });
    const image = c => c.locator('canvas').evaluate(el => el.toDataURL());
    const start = await image(moon), other = await image(mars), otherLink = await params(mars);
    const url = page.url();
    assert.equal(await page.locator('a.phase-card, a .phase-disc').count(), 0);
    await moon.locator('[data-action=in]').click();
    await zoomed();
    await moon.locator('[data-action=reset]').click();
    await original();
    await moon.locator('h3').click();
    await disc.click();
    const box = await disc.boundingBox();
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    // Wheel coordinates are reported in whole CSS pixels.
    await page.mouse.move(Math.round(cx + 35), Math.round(cy + 20));
    const coords = moon.locator('.phase-coords');
    const ground = await coords.textContent();
    assert.match(ground, /°/);
    await page.mouse.wheel(0, -200);
    await zoomed();
    assert.equal(await coords.textContent(), ground);
    assert.notEqual(await image(moon), start);
    await page.mouse.down();
    await page.mouse.move(cx + 80, cy - 10, {steps: 5});
    await page.mouse.up();
    await page.waitForFunction(() => {
      const hash = document.querySelector('[data-preview-body="moon"] .phase-map').hash;
      return Number(new URLSearchParams(hash.slice(1)).get('ox')) > .05;
    });
    await disc.dblclick();
    await original();
    await disc.press('+');
    await zoomed();
    await disc.press('ArrowRight');
    await moon.locator('[data-mirror="v"]').click();
    const magnitude = await page.textContent('[data-stats-body=moon] .phase-mag');
    await moon.locator('[data-adjust=brightness]').click();
    await moon.locator('[data-slider="brightness"]').press('ArrowRight');
    await moon.locator('[data-adjust=darkside]').click();
    assert.ok(await moon.locator('[data-slider=brightness]').isHidden());
    await moon.locator('[data-slider="darkside"]').press('ArrowRight');
    await page.keyboard.press('Escape');
    assert.ok(await moon.locator('[data-slider=darkside]').isHidden());
    assert.equal(await page.textContent('[data-stats-body=moon] .phase-mag'), magnitude);
    await page.waitForFunction(() =>
      document.querySelector('[data-preview-body="moon"] .phase-map').hash.includes('dark=0.105'));
    const adjusted = new URLSearchParams((await params(moon)).slice(1));
    assert.equal(adjusted.get('mirror'), 'v');
    assert.equal(adjusted.get('brightness'), '1.05');
    assert.equal(adjusted.get('oz'), '1.250');
    assert.equal(adjusted.get('ox'), '-0.0600');
    assert.ok(await image(mars) === other, 'Changing the Moon must not affect the Mars disk');
    assert.equal(await params(mars), otherLink);
    assert.equal(page.url(), url);
    assert.equal(requests.length, 13);

    await page.click('[data-nudge="+60"]');
    await page.waitForFunction(() => document.querySelector('.phase-percent').textContent !== '53.1%');
    await ready();
    assert.equal(requests.length, 17);
    await page.mouse.move(cx, cy);
    const center = await coords.textContent();
    await moon.locator('.phase-map').click();
    await page.waitForFunction(() => location.pathname === '/moon' && PlanetMap.state.observation.report?.lunar);
    const opened = await page.evaluate(() => {
      const v = PlanetMap.view(), s = PlanetMap.state;
      const p = PlanetGeo.unproject(v, v.width / 2, v.height / 2);
      return [PlanetGeo.formatCoord(p.lon, p.lat), s.observation.zoom, s.observation.mirror, s.brightness, s.observation.darkside];
    });
    assert.deepEqual(opened, [center, 1.25, 'v', 1.05, .105]);
    await page.goBack();
    await ready();
    assert.equal(await moon.locator('[data-mirror="v"]').getAttribute('aria-pressed'), 'true');
    await moon.locator('[data-action="reset"]').click();
    await original();
    assert.equal(await moon.locator('[data-slider="brightness"]').inputValue(), '1');
    await page.setViewportSize({width: 390, height: 844});
    await disc.tap();
    assert.match(await coords.textContent(), /°/);
    const r = await disc.boundingBox(), session = await page.context().newCDPSession(page);
    const pinch = (type, distance) => session.send('Input.dispatchTouchEvent', {type,
      touchPoints: type === 'touchEnd' ? [] : [-1, 1].map((dir, id) =>
        ({x: r.x + r.width / 2 + distance * dir, y: r.y + r.height / 2, id}))});
    await pinch('touchStart', 22);
    await pinch('touchMove', 45);
    await pinch('touchEnd');
    await zoomed();
    assert.ok(await page.locator('.phase-card').evaluateAll(nodes => nodes.every(node =>
      node.getBoundingClientRect().bottom <= innerHeight)));
    await moon.locator('[data-action=expand]').tap();
    assert.equal(await page.locator('.phase-card:visible').count(), 1);
    assert.ok(await moon.locator('[data-action=labels]').isVisible());
    const toolbar = moon.locator('.phase-zoom');
    assert.ok(await moon.locator('.phase-key:visible,.phase-orientation').evaluateAll(keys => keys.every(key => {
      const box = key.getBoundingClientRect();
      return box.width >= 40 && box.height >= 40 && box.left >= 0 && box.right <= innerWidth;
    })));
    await toolbar.locator('[data-mirror=h]').tap();
    assert.equal(await toolbar.locator('[data-mirror=h]').getAttribute('aria-pressed'), 'true');
    await toolbar.locator('[data-mirror=v]').tap();
    assert.equal(await toolbar.locator('[data-mirror=h]').getAttribute('aria-pressed'), 'false');
    assert.equal(await toolbar.locator('[data-mirror=v]').getAttribute('aria-pressed'), 'true');
    await toolbar.locator('.phase-orientation').selectOption('zenith');
    await toolbar.locator('[data-action=reset]').tap();
    await original();
    await page.setViewportSize({width: 568, height: 320});
    await moon.locator('[data-adjust=brightness]').tap();
    const slider = moon.locator('[data-slider=brightness]');
    const track = await slider.boundingBox();
    assert.ok(track.y + track.height < (await toolbar.boundingBox()).y);
    const slide = (type, fraction) => session.send('Input.dispatchTouchEvent', {type,
      touchPoints: type === 'touchEnd' ? [] : [{x: track.x + track.width * fraction, y: track.y + track.height / 2}]});
    await slide('touchStart', .25);
    await slide('touchMove', .75);
    await slide('touchEnd');
    assert.ok(Number(await slider.inputValue()) > 1.8);
    await toolbar.locator('[data-action=in]').tap();
    await zoomed();
    assert.ok(await slider.isHidden());
    await moon.locator('[data-action=expand]').tap();
    assert.equal(await page.locator('.phase-card:visible').count(), 4);
    await page.click('#preview-reset');
    await original();
    assert.equal(new URL(page.url()).pathname, '/preview');
    assert.deepEqual(errors, []);
    console.log('Independent preview gestures, live display controls, coordinates and explicit map handoff passed');
  } finally { await page.close(); }
}

async function checkSkyAndLabels(browser, port) {
  const page = await browser.newPage({viewport: {width: 1400, height: 882}, hasTouch: true});
  page.setDefaultTimeout(12000);
  const requests = [], errors = [];
  let jupiterLoads = 0;
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => {
    const u = new URL(req.url());
    if (u.pathname.startsWith('/api/')) requests.push(u);
    if (u.pathname === '/static/jupiter-pia07782.jpg') jupiterLoads++;
  });
  const host = 'http://127.0.0.1:' + port;
  const date = '#when=2026-12-26T18%3A26&tz=%2B8&observer-lat=39.9&observer-lon=116.4';
  const moon = page.locator('[data-preview-body=moon]');
  const arrow = moon.locator('.solar-pointer');
  const currentAngle = () => arrow.evaluate(el => parseFloat(el.style.transform.slice(7)));
  const labels = moon.locator('[data-action=labels]');
  const ready = () => page.waitForFunction(() => document.querySelectorAll('.phase-map[href]').length === 4);
  const allSky = () => page.waitForFunction(() => document.querySelectorAll('.sky-body:not([hidden])').length === 9);
  const currentProjection = () => page.inputValue('#sky-projection input:checked');
  const noTarget = async () => {
    assert.equal(await page.inputValue('#sky-target'), '');
    assert.ok(await page.isEnabled('#sky-target'));
    assert.equal(await page.textContent('#sky-readout'), '');
    assert.ok(await page.isDisabled('#sky-focus'));
    assert.ok(await page.isDisabled('#sky-pair'));
    assert.equal(await page.locator(':is(.sky-row, .sky-body, .sky-thumb, #sky-focus, #sky-pair)[aria-pressed=true]').count(), 0);
    const hash = new URLSearchParams(new URL(page.url()).hash.slice(1));
    assert.ok(!hash.has('target') && !hash.has('focus'));
  };
  try {
    await page.goto(host + '/' + date);
    await ready();
    assert.equal(new URL(page.url()).pathname, '/preview');
    assert.equal(await page.getAttribute('#preview-phases', 'aria-selected'), 'true');
    assert.equal(await page.locator('[data-preview-body=mercury] [data-slider=darkside]').inputValue(), '0');
    assert.match(await page.getAttribute('[data-preview-body=mercury] .phase-map', 'href'), /[&]dark=0(?:&|$)/);
    assert.equal(jupiterLoads, 0);
    assert.equal(await page.locator('.phase-labels button').count(), 0);
    assert.equal(await page.locator('[data-action=labels][aria-pressed=false]').count(), 4);
    assert.equal(await page.locator('.solar-pointer:visible').count(), 4);
    assert.equal(await moon.locator('[data-adjust=darkside]').getAttribute('aria-label'), '地照');
    await moon.locator('.phase-orientation').selectOption('zenith');
    await page.waitForFunction(() => document.querySelector('.phase-map').hash.includes('orientation=zenith'));
    assert.equal(await page.locator('[data-preview-body=mars] .phase-orientation').inputValue(), '');
    const before = await currentAngle();
    await moon.locator('[data-mirror=h]').click();
    await page.waitForFunction(() => document.querySelector('.phase-map').hash.includes('mirror=h'));
    assert.ok(Math.abs(Math.cos(before) + Math.cos(await currentAngle())) < 1e-5);
    assert.equal(await page.locator('[data-action=sun]').count(), 0);
    assert.ok(await arrow.isVisible());
    assert.equal(requests.length, 13);
    await labels.click();
    const first = moon.locator('.phase-labels button').first();
    await first.waitFor();
    assert.equal(requests.length, 14);
    assert.equal(requests.at(-1).pathname, '/api/map/moon/features');
    assert.equal(requests.at(-1).searchParams.get('preview'), '1');
    const id = await first.getAttribute('data-feature');
    const name = await first.textContent();
    await first.tap();
    const info = moon.locator('.phase-info');
    await info.waitFor();
    assert.ok((await info.innerText()).includes(name));
    assert.match(await info.innerText(), /km.*\n.*°/);
    assert.equal(new URL(page.url()).pathname, '/preview');
    assert.equal(new URL(await moon.locator('.phase-map').getAttribute('href'), host).hash.includes('sel=' + id), true);
    await labels.click();
    assert.ok(await info.isHidden());
    assert.equal(await moon.locator('[data-feature]').count(), 0);
    await labels.click();
    await first.waitFor();
    assert.equal(requests.length, 14);
    const bottom = await moon.locator('[data-feature]').evaluateAll(buttons => {
      const last = buttons.sort((a,b) => b.offsetTop - a.offsetTop)[0];
      return last.dataset.feature;
    });
    const lowLabel = moon.locator('[data-feature="' + bottom + '"]');
    await lowLabel.tap();
    await info.waitFor();
    const infoBox = await info.boundingBox();
    assert.ok(infoBox.y + infoBox.height < (await lowLabel.boundingBox()).y);
    await page.keyboard.press('Escape');
    assert.ok(await info.isHidden());
    await first.tap();
    await moon.locator('.phase-map').click();
    await page.waitForFunction(() => location.pathname === '/moon' && PlanetMap.state.observation.report?.lunar);
    await page.waitForFunction(expected => PlanetMap.state.selected?.id === expected, id);
    assert.equal(await page.inputValue('#orientation'), 'zenith');
    await page.click('#earthshine-options');
    assert.equal(await page.innerText('#earthshine-panel label'), '地照亮度');
    await page.click('#earthshine-toggle');
    assert.equal(await page.getAttribute('#earthshine-toggle', 'aria-pressed'), 'false');
    await page.click('#earthshine-toggle');
    await page.click('#map-label-options-toggle');
    if (!await page.isVisible('#map-label-appearance')) await page.click('#map-style-open');
    assert.ok(await page.isChecked('#disk-sun'));
    await page.click('#disk-sun');
    await page.waitForSelector('#map-sun', {state: 'hidden'});
    await page.click('#disk-sun');
    await page.waitForSelector('#map-sun');
    await page.click('#map-label-options-toggle');
    await page.click('#preview-entry');
    await page.click('#preview-sky');
    await allSky();
    assert.equal(await page.inputValue('#sky-mini-orientation'), 'zenith');
    assert.equal(await page.getAttribute('#preview-entry', 'aria-current'), 'page');
    assert.equal(await page.locator('#sky-entry').count(), 0);
    assert.equal(await page.locator('.phase-card:visible').count(), 0);
    assert.equal(await page.getAttribute('#preview-sky', 'aria-selected'), 'true');
    assert.ok(await page.locator('#preview-phase-tools').isHidden());
    assert.ok(await page.locator('#phase-index').isHidden());
    assert.ok(!(await page.getAttribute('#preview-entry', 'href')).includes('sky=1'));
    assert.match(await page.innerText('#sky-count'), /3 \/ 9/);
    await noTarget();
    assert.equal(await currentProjection(), 'panorama');
    await page.click('#sky-projection input[value=horizon]');
    await page.click('[data-heading=west]');
    await page.click('#sky-in');
    await page.waitForFunction(() => document.querySelector('#sky-zoom').value === '2×');
    await page.locator('#preview-sky').press('ArrowLeft');
    assert.ok(await page.locator('#sky-stage').isHidden());
    await ready();
    assert.equal(await page.locator('.phase-card:visible').count(), 4);
    await page.click('#preview-sky');
    await allSky();
    assert.equal(await currentProjection(), 'panorama');
    assert.equal(await page.innerText('#sky-zoom'), '1×');
    assert.ok(await page.isHidden('#sky-heading'));
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('projection'), 'panorama');
    await page.click('#moon-entry');
    await page.waitForFunction(() => location.pathname === '/moon' && PlanetMap.state.observation.report?.lunar);
    assert.equal(await page.inputValue('#orientation'), 'zenith');
    await page.click('#preview-entry');
    await ready();
    assert.equal(await page.getAttribute('#preview-phases', 'aria-selected'), 'true');
    assert.ok(await page.locator('#sky-stage').isHidden());
    assert.ok(!new URLSearchParams(new URL(page.url()).hash.slice(1)).has('sky'));

    await page.goto('about:blank');
    requests.length = 0;
    jupiterLoads = 0;
    await page.goto(host + '/sky' + date);
    await allSky();
    await noTarget();
    assert.equal(new URL(page.url()).pathname, '/preview');
    assert.equal(await page.title(), '天空示意图 · PlanetPhase');
    assert.equal(await page.locator('.phase-map[href]').count(), 0);
    assert.deepEqual(requests.map(u => u.pathname).filter(path => !path.includes('/tile/')).sort(),
      ['/api/map/mars/dem.png', '/api/map/moon/dem.png', '/api/map/venus/dem.png', '/api/sky']);
    assert.equal(await page.locator('#sky-list button').count(), 9);
    assert.equal(await currentProjection(), 'panorama');
    assert.equal(await page.locator('#sky-projection input[type=radio]').count(), 4);
    assert.equal(await page.locator('#sky-tools .sky-layers button[aria-label] svg').count(), 5);
    const miniOrientation = page.locator('#sky-mini-orientation');
    assert.equal(await miniOrientation.inputValue(), 'zenith');
    const hint = page.locator('#sky-hint');
    const checkToolbar = async () => {
      assert.ok(await page.locator('.preview-head').evaluate(el => el.scrollWidth <= el.clientWidth));
      assert.equal(await page.locator('#sky-tools .sky-display [aria-description]').count(), 10);
      assert.equal(await page.locator('#sky-tools :is(button,input,select)').count(), 13);
      assert.equal(await page.locator('#sky-tools .sky-key svg').count(), 13);
      assert.ok(await miniOrientation.isVisible());
      assert.ok(await page.locator('#sky-tools svg *').evaluateAll(nodes => nodes.every(node =>
        ['fill','stroke'].every(attr => !node.hasAttribute(attr) || ['none','currentColor'].includes(node.getAttribute(attr))))));
    };
    await checkToolbar();
    await page.hover('#sky-icons');
    await hint.waitFor();
    assert.match(await hint.innerText(), /相位图标.*十字标/);
    await page.mouse.move(0, 0);
    await hint.waitFor({state:'hidden'});
    // The central clouds have both pale zones and brown belts. A shaded
    // solid disc cannot produce this colour range away from the limb.
    const hasClouds = selector => {
      const c = document.querySelector(selector);
      const span = Math.floor(Math.min(c.width, c.height) * (c.id === 'sky-chart' ? .3 : .5));
      const pixels = c.getContext('2d').getImageData((c.width-span)/2, (c.height-span)/2, span, span).data;
      let pale = 0, brown = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i+2] > 160 && pixels[i]-pixels[i+2] < 10) pale++;
        if (pixels[i]-pixels[i+2] > 40) brown++;
      }
      return pale > span && brown > span;
    };
    await page.waitForFunction(hasClouds, '[data-sky-thumb=jupiter] canvas');
    await page.click('[data-sky-thumb=jupiter]');
    await page.waitForFunction(hasClouds, '#sky-outer canvas');
    // Both strips and the open lens rotate together. The chart and cached
    // textures stay put, even while the selected target remains highlighted.
    const skyPixels = () => page.evaluate(() => {
      const pixels = selector => document.querySelector(selector).toDataURL();
      return [pixels('#sky-chart'), pixels('[data-sky-thumb=moon] canvas'),
        pixels('[data-sky-thumb=jupiter] canvas'), pixels('#sky-outer canvas')];
    });
    const beforeTurn = await skyPixels();
    // Changing the chart projection must not turn the observer's view.
    await page.click('#sky-projection input[value=equal-area]');
    await page.waitForFunction(previous => document.querySelector('#sky-chart').toDataURL() !== previous,
      beforeTurn[0]);
    const acrossProjections = await skyPixels();
    for (const i of [1, 2, 3]) assert.ok(beforeTurn[i] === acrossProjections[i]);
    await miniOrientation.selectOption('projection');
    await page.waitForFunction(previous => document.querySelector('#sky-outer canvas').toDataURL() !== previous,
      beforeTurn[3]);
    await miniOrientation.selectOption('zenith');
    await page.click('#sky-projection input[value=panorama]');
    await page.waitForFunction(previous => document.querySelector('#sky-outer canvas').toDataURL() === previous,
      beforeTurn[3]);
    const beforeRequests = requests.length;
    await miniOrientation.selectOption('planet-north');
    await page.waitForFunction(previous => document.querySelector('#sky-outer canvas').toDataURL() !== previous,
      beforeTurn[3]);
    const afterTurn = await skyPixels();
    assert.ok(beforeTurn[0] === afterTurn[0]);
    for (const i of [1, 2, 3]) assert.ok(beforeTurn[i] !== afterTurn[i]);
    assert.equal(requests.length, beforeRequests);
    assert.equal(await page.inputValue('#sky-target'), 'jupiter');
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('mini-orientation'), 'planet-north');
    assert.equal(await page.innerText('#sky-zoom'), '1×');
    await page.click('#sky-focus');
    assert.ok(await page.isHidden('#sky-callout'));
    await page.waitForFunction(hasClouds, '#sky-chart');
    const zoom = await page.innerText('#sky-zoom');
    await page.click('#sky-grid');
    assert.equal(await page.getAttribute('#sky-grid', 'aria-pressed'), 'false');
    assert.equal(await page.innerText('#sky-zoom'), zoom);
    assert.equal(await page.getAttribute('#sky-focus', 'aria-pressed'), 'true');
    await page.locator('#sky-stage').click({position: {x: 20, y: 25}});
    await noTarget();
    assert.equal(await page.innerText('#sky-zoom'), zoom);
    await page.click('#sky-grid');
    await page.click('#sky-reset');
    await allSky();
    assert.equal(jupiterLoads, 1);
    const diameters = selector => page.locator(selector).evaluateAll(nodes => nodes.map(n => +n.dataset.diameter));
    const size = await diameters('.sky-body');
    assert.ok(size[1] > 1 && size[2] < .1 && size[1] / size[2] > 400);
    assert.equal(await page.locator('.sky-mini:visible').count(), 9);
    const sidePositions = () => page.locator('.sky-side .sky-thumb:visible').evaluateAll(buttons => {
      const stage = document.getElementById('sky-stage').getBoundingClientRect();
      return buttons.map(button => {
        const box = button.getBoundingClientRect();
        const disc = button.querySelector('.sky-mini').getBoundingClientRect();
        const side = box.right <= stage.left ? 'left' : box.left >= stage.right ? 'right' : 'overlap';
        return {id:button.dataset.skyThumb, x:box.x, y:box.y, side, diameter:disc.width,
          width:box.width, height:box.height, fits:box.top >= stage.top - .1 && box.bottom <= stage.bottom + .1};
      });
    });
    const sides = await sidePositions();
    assert.equal(sides.filter(p => p.side === 'left').length, 5);
    assert.equal(sides.filter(p => p.side === 'right').length, 4);
    const miniDots = () => page.locator('#sky-mini circle').evaluateAll(dots =>
      [true, false].map(left => dots.filter(dot => (dot.cx.baseVal.value < 12) === left).length));
    assert.deepEqual(await miniDots(), [5, 4]);
    assert.ok(sides.every(p => p.fits && p.diameter <= 32 && p.width <= 56));
    assert.equal(await page.locator('#sky-stage .sky-mini').count(), 0);
    await page.click('#sky-projection input[value=horizon]');
    await page.waitForSelector('#sky-heading [data-heading=east][aria-pressed=true]');
    await page.waitForSelector('[data-sky-body=neptune]', {state:'hidden'});
    assert.ok(await page.isVisible('[data-sky-body=uranus]'));
    await page.tap('#sky-heading [data-heading=west]');
    await page.waitForSelector('[data-sky-body=neptune]');
    assert.ok(await page.isHidden('[data-sky-body=uranus]'));
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('heading'), 'west');
    assert.deepEqual(await sidePositions(), sides);
    await page.click('[data-sky-thumb=uranus]');
    await page.waitForSelector('#sky-heading [data-heading=east][aria-pressed=true]');
    await page.waitForSelector('#sky-outer canvas');
    assert.ok(await page.isVisible('[data-sky-body=uranus]'));
    await page.click('#sky-dismiss');
    await page.click('#sky-projection input[value=panorama]');
    await allSky();
    assert.ok(await page.isHidden('#sky-heading'));
    await page.click('[data-sky-thumb=mars]');
    await page.waitForSelector('#sky-callout [data-preview-body=mars] .phase-map[href]');
    const checkDirection = mode => page.waitForFunction(value =>
      new URLSearchParams(document.querySelector('#sky-card .phase-map').hash.slice(1)).get('orientation') === value, mode);
    await checkDirection('planet-north');
    await miniOrientation.selectOption('north');
    await checkDirection('north');
    await page.selectOption('#sky-card .phase-orientation', 'planet-north');
    await checkDirection('planet-north');
    assert.equal(await miniOrientation.inputValue(), 'north');
    await miniOrientation.selectOption('zenith');
    await checkDirection('zenith');
    assert.equal(await page.inputValue('#sky-card .phase-orientation'), '');
    assert.equal(new URL(page.url()).pathname, '/preview');
    assert.ok(await page.isVisible('#sky-leader'));
    assert.match(await page.getAttribute('#sky-leader .sky-stem', 'd'), /C/);
    await page.click('#sky-callout [data-action=in]');
    await page.waitForFunction(() => document.querySelector('#sky-card .phase-zoom output').value === '1.25×');
    assert.equal(await page.innerText('#sky-zoom'), '1×');
    await page.click('#sky-dismiss');
    assert.equal(await page.locator('#preview-grid .phase-card').count(), 4);
    assert.ok(await page.isHidden('#sky-leader'));
    assert.equal(await page.inputValue('#sky-target'), 'mars');
    assert.equal(await page.getAttribute('[data-sky-body=mars]', 'aria-pressed'), 'true');
    assert.equal(await page.getAttribute('[data-sky-row=mars]', 'aria-pressed'), 'true');
    assert.ok(await page.locator('.sky-mini').evaluateAll(nodes => nodes.every(c =>
      c.getContext('2d').getImageData(c.width / 2,c.height / 2,1,1).data[3] > 220)));
    // Venus is illuminated from the left at this time. Compare the limbs
    // so a thin leader line through the centre cannot pass for a phase.
    const coordinates = () => page.locator('.sky-body').evaluateAll(nodes =>
      nodes.map(n => [+n.dataset.x, +n.dataset.y]));
    const venusIconMatches = expected => {
      const {x,y} = document.querySelector('[data-sky-body=venus]').dataset;
      const ctx = document.getElementById('sky-chart').getContext('2d');
      const pixels = ctx.getImageData(Math.round(x)-2, Math.round(y)-2, 4, 4).data;
      let contrast = 0;
      for (let row = 0; row < 4; row++) contrast += pixels[16*row] - pixels[16*row+12];
      return (contrast / 4 > 60) === expected;
    };
    const centres = await coordinates();
    const checkIconState = async enabled => {
      assert.equal(await page.getAttribute('#sky-icons', 'aria-pressed'), String(enabled));
      assert.equal(await page.isVisible('#sky-icons .when-on'), enabled);
      assert.equal(await page.isVisible('#sky-icons .when-off'), !enabled);
    };
    await checkIconState(false);
    assert.ok(await page.evaluate(venusIconMatches, false));
    await page.click('#sky-icons');
    await checkIconState(true);
    await page.waitForFunction(venusIconMatches, true);
    // The fully lit Sun and Jupiter should occupy about 50 and 13
    // square pixels respectively, even with Mercury beside the Sun.
    const [sunArea, jupiterArea] = await page.evaluate(() => {
      const ctx = document.getElementById('sky-chart').getContext('2d');
      return ['sun', 'jupiter'].map(id => {
        const {x,y} = document.querySelector('[data-sky-body=' + id + ']').dataset;
        const pixels = ctx.getImageData(Math.round(x)-5, Math.round(y)-5, 10, 10).data;
        let bright = 0;
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 110) bright++;
        return bright;
      });
    });
    assert.ok(sunArea >= 40 && sunArea <= 62, 'Sun area: ' + sunArea);
    assert.ok(jupiterArea >= 6 && jupiterArea <= 18, 'Jupiter area: ' + jupiterArea);
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('icons'), '1');
    assert.doesNotMatch(await page.innerText('#sky-note'), /十字/);
    assert.deepEqual(await coordinates(), centres);
    assert.deepEqual(await diameters('.sky-body'), size);
    assert.deepEqual(await sidePositions(), sides);
    const panorama = await page.locator('#sky-stage').boundingBox();
    await page.mouse.click(panorama.x + centres[3][0], panorama.y + centres[3][1]);
    assert.equal(await page.inputValue('#sky-target'), 'venus');
    await page.click('#sky-phases');
    await page.click('#sky-mini');
    await page.waitForSelector('.sky-mini:visible', {state:'hidden'});
    assert.ok(await miniOrientation.isDisabled());
    await page.waitForFunction(w => document.getElementById('sky-chart').width > w, panorama.width);
    await page.waitForFunction(venusIconMatches, true);
    // Hiding the two columns gives the panorama more room. All discs
    // must still have the same angular ratios on that wider chart.
    const full = await diameters('.sky-body');
    for (let i = 1; i < size.length; i++) assert.ok(Math.abs(full[i]/full[0] - size[i]/size[0]) < .00001);
    await page.click('#sky-icons');
    await checkIconState(false);
    await page.waitForFunction(venusIconMatches, false);
    assert.match(await page.innerText('#sky-note'), /十字/);
    await page.click('#sky-icons');
    await page.click('#sky-phases');
    await page.click('#sky-mini');
    assert.ok(await miniOrientation.isEnabled());
    assert.equal(await miniOrientation.inputValue(), 'zenith');
    await page.click('#preview-entry');
    await ready();
    assert.equal(await page.getAttribute('#preview-phases', 'aria-selected'), 'true');
    assert.equal(await page.title(), '相位预览 · PlanetPhase');
    const originalSizes = await diameters('.phase-disc canvas');
    assert.ok(await page.locator('.phase-stats').evaluateAll(rows => rows.every(row =>
      row.querySelector('.phase-mag').textContent !== '—' && row.querySelector('.phase-elongation').textContent.endsWith('°'))));
    await page.selectOption('#preview-scale', 'angular');
    await page.waitForFunction(() => +document.querySelector('[data-preview-body=mercury] canvas').dataset.diameter < 1);
    const small = await diameters('.phase-disc canvas');
    for (let i = 1; i < 4; i++) assert.ok(Math.abs(small[i] / small[0] - size[i + 1] / size[1]) < 1e-5);
    await page.click('[data-preview-body=venus] .phase-fit');
    await page.waitForFunction(() => +document.querySelector('[data-preview-body=venus] canvas').dataset.diameter > 200);
    const large = await diameters('.phase-disc canvas');
    assert.ok(Math.abs(large[2] - small[0]) < 1);
    assert.ok(Math.abs(large[1] / large[2] - small[1] / small[2]) < .001);
    await page.selectOption('#preview-scale', 'equal');
    await page.waitForFunction(() => +document.querySelector('[data-preview-body=mercury] canvas').dataset.diameter > 200);
    assert.deepEqual(await diameters('.phase-disc canvas'), originalSizes);
    await page.click('#preview-sky');
    await allSky();
    await page.click('[data-sky-row=venus]');
    assert.match(await page.innerText('#sky-readout'), /金星.*照亮.*地平线下/);
    const pose = () => page.locator('[data-sky-body=moon]').evaluate(el => el.dataset.x + ' ' + el.dataset.y);
    const positions = [await pose()];
    for (const type of ['equal-area', 'equidistant']) {
      if (type === 'equal-area') await page.click('#sky-projection input[value=equal-area]');
      else {
        await page.locator('#sky-projection input:checked').press('ArrowLeft');
        await hint.waitFor();
        assert.match(await hint.innerText(), /方位等距/);
        await page.keyboard.press('Escape');
        assert.ok(await hint.isHidden());
      }
      assert.equal(await currentProjection(), type);
      assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('projection'), type);
      await page.waitForFunction(last => {
        const node = document.querySelector('[data-sky-body=moon]');
        return node.dataset.x + ' ' + node.dataset.y !== last;
      }, positions.at(-1));
      positions.push(await pose());
    }
    assert.equal(new Set(positions).size, 3);
    const beforeDrag = await coordinates();
    const bounds = await page.locator('#sky-stage').boundingBox();
    await page.mouse.move(bounds.x + 390,bounds.y + 315);
    await page.mouse.down();
    await page.mouse.move(bounds.x + 520,bounds.y + 385,{steps:6});
    await page.mouse.up();
    await page.waitForFunction(x => +document.querySelector('.sky-body').dataset.x > x + 129, beforeDrag[0][0]);
    const afterDrag = await coordinates();
    assert.equal(await page.inputValue('#sky-target'), 'venus');
    assert.deepEqual(await sidePositions(), sides);
    for (const [i,[px,py]] of afterDrag.entries()) {
      assert.ok(Math.abs(px-beforeDrag[i][0]-130) < .01 && Math.abs(py-beforeDrag[i][1]-70) < .01);
    }
    await page.click('#sky-reset');
    assert.equal(requests.filter(u => u.pathname === '/api/sky').length, 1);
    assert.equal(jupiterLoads, 1);
    assert.equal(requests.filter(u => u.pathname.includes('/tile/')).length, 6);
    await page.click('#sky-below');
    await page.waitForFunction(() => document.querySelectorAll('.sky-body:not([hidden])').length === 3);
    assert.equal(await page.locator('.sky-mini:visible').count(), 3);
    assert.deepEqual(await miniDots(), [2, 1]);
    await noTarget();
    await page.click('#sky-below');
    await allSky();
    assert.deepEqual(await miniDots(), [5, 4]);
    await page.selectOption('#sky-target', 'saturn');
    await page.click('#sky-focus');
    const saturn = page.locator('[data-sky-body=saturn]');
    await page.waitForFunction(() => +document.querySelector('[data-sky-body=saturn]').dataset.diameter > 100);
    assert.deepEqual(await sidePositions(), sides);
    assert.equal(await page.getAttribute('[data-sky-thumb=saturn]', 'aria-pressed'), 'true');
    assert.match(await page.innerText('#sky-readout'), /环面倾角/);
    assert.ok(await page.evaluate(() => {
      const c = document.getElementById('sky-chart'), ctx = c.getContext('2d');
      return ctx.getImageData(c.width / 2, c.height / 2, 1, 1).data[0] > 120;
    }));
    const box = await page.locator('#sky-stage').boundingBox();
    const x = box.x + box.width/2, y = box.y + box.height/2;
    await page.mouse.move(x,y);
    await page.mouse.wheel(0, -160);
    await page.waitForFunction(() => +document.querySelector('[data-sky-body=saturn]').dataset.diameter > 190);
    assert.ok(Math.abs(+await saturn.getAttribute('data-x') - box.width / 2) < 2);
    await page.mouse.down();
    await page.mouse.move(x + 70, y + 15, {steps: 6});
    await page.mouse.up();
    await page.waitForFunction(w => +document.querySelector('[data-sky-body=saturn]').dataset.x > w/2 + 60, box.width);
    await page.click('#sky-pair');
    await page.waitForSelector('[data-sky-body=neptune]');
    assert.match(await page.innerText('#sky-readout'), /距海王星/);
    assert.ok(await saturn.isVisible());
    await page.click('#sky-reset');
    await allSky();
    assert.equal(requests.length, 10);
    await page.setViewportSize({width: 568, height: 320});
    await page.waitForSelector('#preview-observer');
    await checkToolbar();
    const landscape = await sidePositions();
    assert.equal(landscape.length, 9);
    assert.ok(landscape.every(p => p.fits && p.side !== 'overlap' && p.diameter <= 24));
    await page.tap('#preview-observer');
    assert.ok(await page.locator('#map-observer').evaluate(node => {
      const r = node.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
    }));
    await page.tap('#preview-observer');
    await page.setViewportSize({width: 390, height: 844});
    await page.waitForSelector('#sky-view #sky-index');
    await checkToolbar();
    await page.tap('#sky-grid');
    await hint.waitFor();
    assert.match(await hint.innerText(), /网格/);
    assert.ok(await hint.evaluate(el => el.getBoundingClientRect().right <= innerWidth));
    await page.tap('#sky-grid');
    const mobileSides = await sidePositions();
    assert.equal(mobileSides.length, 9);
    assert.ok(mobileSides.every(p => p.fits && p.side !== 'overlap' && p.diameter <= 24 &&
      p.width >= 40 && p.height >= 44));
    assert.ok(await page.locator('#sky-inspect').evaluate(node => node.getBoundingClientRect().bottom <= innerHeight));
    assert.ok(await page.locator('#phase-preview').evaluate(node => node.scrollHeight <= node.clientHeight + 1));
    await page.locator('[data-sky-body=saturn]').tap();
    assert.match(await page.innerText('#sky-readout'), /土星/);
    await page.locator('#sky-stage').tap({position: {x: 10, y: 12}});
    await noTarget();
    await page.locator('[data-sky-thumb=saturn]').tap();
    await page.waitForSelector('#sky-outer canvas');
    assert.ok(await page.locator('#sky-callout').evaluate(node => {
      const box = node.getBoundingClientRect();
      const field = node.parentElement.getBoundingClientRect();
      return box.left >= field.left && box.right <= field.right && box.top >= field.top && box.bottom <= field.bottom;
    }));
    await page.click('[data-nudge="+60"]');
    await page.waitForFunction(() => document.querySelector('[data-sky-row=moon]').innerText.includes('°') &&
      !document.querySelector('#sky-status').textContent && document.querySelector('[data-sky-row=moon]').innerText.indexOf('-11.6°') === -1);
    await page.reload();
    await allSky();
    assert.equal(await currentProjection(), 'equidistant');
    assert.equal(await miniOrientation.inputValue(), 'zenith');
    assert.equal(await page.inputValue('#sky-target'), 'saturn');
    assert.equal(await page.getAttribute('#sky-phases', 'aria-pressed'), 'true');
    await checkIconState(true);
    assert.doesNotMatch(await page.innerText('#sky-note'), /十字/);
    assert.equal(await page.inputValue('#when'), '2026-12-26T19:26');
    await page.fill('#observer-lat', '96');
    await page.waitForSelector('#ephemeris-error');
    assert.equal(await page.locator('.sky-body:visible').count(), 0);
    // A close pair should keep the same separation in units of Saturn's
    // equatorial diameter during a pinch. Only the names can be displaced.
    const skyResponse = page.waitForResponse(r => new URL(r.url()).pathname === '/api/sky');
    await page.goto(host + '/preview#sky=1&target=saturn&focus=pair&phases=1&icons=1&projection=equal-area' +
      '&when=2020-12-22T01%3A00&tz=%2B8&observer-lat=39.9&observer-lon=116.4');
    await page.waitForSelector('[data-sky-body=jupiter]');
    // DE440s and ERFA round to 6.12′ and 6.13′ respectively. Compare both
    // the readout and projected positions to the actual horizontal coordinates.
    const {bodies: {saturn: s, jupiter: j}} = await (await skyResponse).json();
    const rad = Math.PI / 180;
    const [h, k, az] = [s.altitude_deg, j.altitude_deg, s.azimuth_deg - j.azimuth_deg].map(x => x * rad);
    const minutes = Math.acos(Math.sin(h)*Math.sin(k) + Math.cos(h)*Math.cos(k)*Math.cos(az)) * 60 / rad;
    assert.ok(Math.abs(minutes - 6.125) < .01);
    assert.ok((await page.innerText('#sky-readout')).includes('距木星 ' + minutes.toFixed(2) + '′'));
    const separation = () => page.evaluate(() => {
      const [s, j] = ['saturn', 'jupiter'].map(id => document.querySelector('[data-sky-body=' + id + ']').dataset);
      return Math.hypot(s.x-j.x, s.y-j.y) / s.diameter;
    });
    const gap = await separation();
    assert.ok(Math.abs(gap * s.angular_diameter_arcsec / 60 - minutes) < .01);
    const beforePinch = +await saturn.getAttribute('data-diameter');
    const stage = await page.locator('#sky-stage').boundingBox();
    const session = await page.context().newCDPSession(page);
    const pinch = (type, span) => session.send('Input.dispatchTouchEvent', {type,
      touchPoints: type === 'touchEnd' ? [] : [-1, 1].map((dir, id) =>
        ({x: stage.x + stage.width / 2 + span * dir, y: stage.y + stage.height / 2, id}))});
    await pinch('touchStart', 60);
    await pinch('touchMove', 85);
    await pinch('touchEnd', 0);
    await page.waitForFunction(d => +document.querySelector('[data-sky-body=saturn]').dataset.diameter > d*1.3, beforePinch);
    assert.ok(Math.abs(await separation() - gap) < .001);
    assert.equal(await page.inputValue('#sky-target'), 'saturn');
    assert.deepEqual(errors, []);
    console.log('Preview labels, solar arrows, angular sizes, Saturn rings and pinch zoom on a close pair passed');
  } finally { await page.close(); }
}

async function checkLunarBase(browser, port) {
  const page = await browser.newPage({viewport: {width: 1280, height: 800}});
  const errors = [], tiles = [];
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => {
    if (req.url().includes('/moon/tile/')) tiles.push(new URL(req.url()).pathname);
  });
  await page.addInitScript(() => {
    // Older WebViews still need the software renderer with just the base pack.
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, ...args) {
      return type === 'webgl2' ? null : getContext.call(this, type, ...args);
    };
    window.planetsDesktop = {
      async saveTags(blob) {
        window.exportedTags = JSON.parse(await blob.text());
        return {};
      },
    };
  });
  await page.route('**/api/map/moon/health', async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.offline_pack = 'base';
    json.cache.max_zoom = 0;
    json.dem_variants.high.version = null;
    await route.fulfill({response, json});
  });
  await page.goto('http://127.0.0.1:' + port + '/moon#p=observe&when=2026-12-01T08%3A00&tz=8');
  await page.waitForFunction(() => {
    const s = window.PlanetMap?.state;
    return s?.features.length && s.source.pixels && s.elevation.dem?.width === 1024 &&
      s.projected.demRequest === s.elevation.demRequest && s.observation.report?.lunar;
  });
  assert.equal(await page.innerText('#mi-lunar-phase'), '下弦月');
  assert.ok(await page.evaluate(() => {
    const {canvas} = PlanetMap.state.projected;
    return canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[3] === 255;
  }));
  assert.equal(tiles.length, 2);
  assert.ok(tiles.every(name => name.includes('/tile/0/')));
  await page.fill('#search-input', 'Copernicus A');
  await page.click('.search-result:first-child');
  await page.waitForFunction(() => PlanetMap.state.selected?.name_en === 'Copernicus A');
  await page.click('#selection-info summary');
  await page.waitForFunction(() => PlanetMap.state.sourcesOpen);
  await page.fill('#search-input', 'Copernicus');
  await page.click('.search-result:first-child');
  assert.match(await page.innerText('#selection-info .selection-source'), /Polish astronomer/);
  await page.click('#selection-info .tag-editor > button');
  await page.click('#tag-open');
  await page.click('#tag-export');
  await page.waitForFunction(() => window.exportedTags?.features[0]?.feature_id === '1296');
  await page.click('#tag-open');
  await page.reload();
  await page.waitForFunction(() => window.PlanetMap?.state.tagHits.length === 1);
  assert.equal(await page.getAttribute('#tag-visible', 'data-mode'), 'highlight');
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Lunar base maps, satellite craters, native tag export and persistence passed');
}

async function checkLunarCamera(browser, port) {
  const page = await browser.newPage({viewport: {width: 1360, height: 840}});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(12000);
  const time = '&when=2026-12-01T08%3A00&tz=%2B8&labels=0';
  const ready = (mode, zoom) => page.waitForFunction(([mode, zoom]) => {
    const s = window.PlanetMap?.state;
    return location.pathname === '/moon' && s?.projection === mode && s.projected.key &&
      s.source.pixels && !s.source.pending && !s.renderQueued && !s.interacting &&
      (mode === 'globe' ? s.globe.zoom === zoom :
        s.observation.report?.lunar && !s.observation.request && s.observation.zoom === zoom);
  }, [mode, zoom]);
  const pose = () => page.evaluate(() => PlanetMap.state.globe);
  const point = (dx = 0, dy = 0) => page.evaluate(([dx, dy]) => {
    const v = PlanetMap.view();
    return PlanetGeo.unproject(v, v.width / 2 + dx, v.height / 2 + dy);
  }, [dx, dy]);
  try {
    await page.goto('http://127.0.0.1:' + port + '/moon#p=globe&glon=15&glat=20&gz=1&groll=-24' + time);
    await ready('globe', 1);
    assert.equal(await page.inputValue('#moon-globe-motion'), 'north');
    const box = await page.locator('#map-canvas').boundingBox();
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    const degree = 90 / (.44 * Math.min(box.width, box.height));
    const drag = async () => {
      await page.mouse.move(cx + 70, cy - 90);
      await page.mouse.down();
      await page.mouse.move(cx + 145, cy - 57, {steps: 5});
      await page.mouse.up();
    };
    await drag();
    const moved = await pose();
    assert.ok(Math.abs(moved.lon - (15 - 75 * degree)) < .001);
    assert.ok(Math.abs(moved.lat - (20 + 33 * degree)) < .001);
    assert.equal(moved.roll, 0);
    await page.selectOption('#moon-globe-motion', 'free');
    await drag();
    assert.ok(Math.abs((await pose()).roll) > .1);
    await page.selectOption('#moon-globe-motion', 'north');
    assert.equal((await pose()).roll, 0);
    const detail = await page.evaluate(() => PlanetMap.state.health.cache.max_zoom >= 3);
    if (detail) {
      await page.evaluate(t => { location.hash = 'p=globe&glon=179&glat=0&gz=8' + t; }, time);
      await ready('globe', 8);
      await page.waitForFunction(() => {
        const d = PlanetMap.state.detailSource;
        return d.pixels && !d.pending && d.bounds.west < 180 && d.bounds.east > 180;
      });
    }

    await page.evaluate(t => { location.hash = 'p=observe&oz=1' + t; }, time);
    await ready('observe', 1);
    await page.waitForFunction(() => PlanetMap.state.elevation.dem && !PlanetMap.state.renderQueued);
    // At last quarter the left side is lit. Check the actual composited
    // pixels as well as the camera, with WebGL enabled when available.
    const lighting = await page.evaluate(() => {
      const {projected, width, height} = PlanetMap.state;
      const gl = projected.canvas.getContext('webgl2');
      const available = !!document.createElement('canvas').getContext('webgl2');
      const ctx = document.getElementById('map-canvas').getContext('2d');
      const sample = offset => ctx.getImageData(width / 2 + offset, height / 2, 1, 1).data[0];
      return {left: sample(-180), right: sample(180), valid: !available || (!!gl && gl.getError() === gl.NO_ERROR)};
    });
    assert.ok(lighting.valid && lighting.left > lighting.right + 35, JSON.stringify(lighting));
    const before = await point(75, 35);
    await page.mouse.move(cx + 75, cy + 35);
    await page.mouse.wheel(0, -100);
    await ready('observe', 1.12);
    const after = await point(75, 35);
    assert.ok(Math.hypot(after.lon - before.lon, after.lat - before.lat) < .02);
    await page.evaluate(t => { location.hash = 'p=observe&oz=5&ox=-.98&oy=.3&mirror=h' + t; }, time);
    await ready('observe', 5);
    const center = await point();
    assert.ok(Math.abs(center.lon + 20) < 2 && Math.abs(center.lat - 10) < 2, JSON.stringify(center));
    if (detail) await page.waitForFunction(({lon, lat}) => {
      const {pending, pixels, bounds: b} = PlanetMap.state.detailSource;
      return pixels && !pending && b.west < lon && b.east > lon && b.north > lat && b.south < lat;
    }, center);
    const saved = await page.evaluateHandle(() => {
      const {features, source, elevation, observation} = PlanetMap.state;
      return {features, image: source.pixels, dem: elevation.dem, report: observation.report};
    });
    await page.click('#preview-entry');
    await page.waitForSelector('#preview-entry[aria-current="page"]');
    await page.click('#moon-entry');
    await ready('observe', 5);
    assert.ok(await page.evaluate(previous => {
      const s = PlanetMap.state;
      return previous.features === s.features && previous.image === s.source.pixels &&
        previous.dem === s.elevation.dem && previous.report === s.observation.report;
    }, saved));
    assert.equal(await page.evaluate(() => PlanetMap.state.observation.mirror), 'h');
    assert.deepEqual(await point(), center);
    await page.click('#preview-entry');
    await page.click('[data-nudge="+60"]');
    await page.click('#moon-entry');
    await ready('observe', 5);
    assert.equal(await page.inputValue('#when'), '2026-12-01T09:00');
    assert.ok(await page.evaluate(previous => {
      const s = PlanetMap.state;
      return previous.report !== s.observation.report && previous.image === s.source.pixels;
    }, saved));
    await saved.dispose();
    assert.deepEqual(errors, []);
    console.log('Lunar north-up and free rotation, pointer zoom, detailed strips and preview return passed');
  } finally { await page.close(); }
}

async function checkElevationStartup(browser, port) {
  const page = await browser.newPage({ viewport: { width: 1024, height: 720 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const wait = condition => page.waitForFunction(condition, null, { polling: 30, timeout: 8000 });
  let releaseHealth, releaseObservation;
  const health = new Promise(resolve => { releaseHealth = resolve; });
  const observation = new Promise(resolve => { releaseObservation = resolve; });
  let requests = 0;
  await page.addInitScript(() => { window.planetsDesktop = {}; });
  await page.route('**/api/map/mars/health', async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.offline_pack = 'base';
    json.dem_variants.high.version = null;
    await health;
    await route.fulfill({ response, json });
  });
  let resolveAxis;
  const observerAxis = new Promise(resolve => { resolveAxis = resolve; });
  await page.route('**/api/map/mars/ephemeris?*', async route => {
    const response = await route.fetch();
    resolveAxis((await response.json()).basis.up);
    await observation;
    await route.fulfill({response});
  });
  await page.route('**/api/map/mars/dem.png?*', async route => {
    requests++;
    await route.continue();
  });
  try {
    await page.goto('http://127.0.0.1:' + port + '/mars#p=observe&basemap=color');
    await wait(() => window.PlanetMap?.state.observation.request && !PlanetMap.state.renderQueued);
    // Hold the animation frame queue while the layer is activated before metadata.
    await page.evaluate(() => {
      window.requestAnimationFrame = () => 0;
      document.getElementById('elevation-toggle').click();
    });
    assert.equal(requests, 0);
    releaseHealth();
    await wait(() => PlanetMap.state.elevation.dem?.width === 1024);
    assert.ok(await page.evaluate(() => !PlanetMap.state.observation.report &&
      PlanetMap.state.elevation.resolution === 'low' && !PlanetMap.state.projected.demRequest));
    await wait(() => PlanetMap.state.features.length > 0);
    await page.evaluate(axis => {
      const target = PlanetMap.state.features.find(f => {
        const dot = PlanetObservation.dot(axis, PlanetObservation.vector(f.lon, f.lat));
        return dot > .65 && dot < .85;
      });
      PlanetMap.selectFeature(target, {fly: true, search: true, detail: false});
    }, await observerAxis);
    releaseObservation();
    await wait(() => {
      const s = PlanetMap.state;
      return s.projected.demRequest === s.elevation.demRequest && s.projected.canvas &&
        !s.renderQueued && document.getElementById('map-loading').hidden;
    });
    assert.equal(requests, 1);
    assert.ok(await page.evaluate(() => {
      const s = PlanetMap.state;
      const point = PlanetGeo.project(PlanetMap.view(), s.selected.lon, s.selected.lat);
      return Math.hypot(point.x - s.width / 2, point.y - s.height / 2) < 1;
    }));
    await page.evaluate(() => document.getElementById('elevation-toggle').click());
    await wait(() => {
      const s = PlanetMap.state;
      return s.source.pixels && !s.source.pending && !s.renderQueued && s.projected.key &&
        s.projected.demRequest === null && document.getElementById('map-loading').hidden;
    });
    await page.evaluate(() => { location.hash = 'p=equirect&elevation=1&eres=high'; });
    await wait(() => {
      const s = PlanetMap.state;
      return s.projection === 'equirect' && s.elevation.resolution === 'low' &&
        s.projected.demRequest && s.projected.demRequest === s.elevation.demRequest;
    });
    assert.equal(requests, 1, 'the base grid should be reused when restoring a high-resolution URL');
    assert.deepEqual(errors, []);
    console.log('Desktop elevation before metadata, delayed observation and suspended frames passed');
  } finally {
    releaseHealth();
    releaseObservation();
    await page.close();
  }
}

async function checkGlobeGestures(browser, port) {
  const page = await browser.newPage({viewport: {width: 1470, height: 940}, hasTouch: true});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  try {
    const ready = () => page.waitForFunction(() =>
      window.PlanetMap?.state.projection === 'globe' && PlanetMap.state.source.pixels && !PlanetMap.state.renderQueued);
    const pose = () => page.evaluate(() => PlanetMap.state.globe);
    const orientation = ({lon, lat, roll}) => [lon, lat, roll];
    await page.goto('http://127.0.0.1:' + port + '/mercury#p=globe&glon=31&glat=70&gz=1&labels=0');
    await ready();
    const canvas = page.locator('#map-canvas');
    const box = await canvas.boundingBox();
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    const initial = await pose();
    await page.mouse.move(cx + 166, cy - 68);
    await page.mouse.wheel(0, -365);
    await page.waitForFunction(() => PlanetMap.state.globe.zoom > 1.5);
    assert.deepEqual(orientation(await pose()), orientation(initial));
    await page.mouse.wheel(0, 365);
    await page.waitForFunction(() => Math.abs(PlanetMap.state.globe.zoom - 1) < 1e-6);
    const ground = await page.evaluate(() => {
      const v = PlanetMap.view();
      return PlanetGeo.unproject(v, v.width / 2 + 120, v.height / 2 - 35);
    });
    await page.mouse.move(cx + 120, cy - 35);
    await page.mouse.down();
    await page.mouse.move(cx + 225, cy + 90, {steps: 7});
    await page.mouse.up();
    const error = () => page.evaluate(a => {
      const v = PlanetMap.view(), q = PlanetGeo.project(v, a.lon, a.lat);
      return Math.hypot(q.x - v.width / 2 - 225, q.y - v.height / 2 - 90);
    }, ground);
    assert.ok(await error() < 1);
    await page.waitForFunction(() => location.hash.includes('groll='));
    await page.reload();
    await ready();
    assert.ok(await error() < 1);
    const rotated = await pose();
    const session = await page.context().newCDPSession(page);
    const pinch = (type, x1, x2) => session.send('Input.dispatchTouchEvent', {
      type, touchPoints: type === 'touchEnd' ? [] :
        [x1, x2].map((x, id) => ({x: cx + x, y: cy - 65, id})),
    });
    await pinch('touchStart', 30, 110);
    await pinch('touchMove', 12, 172);
    await pinch('touchEnd');
    await page.waitForFunction(() => PlanetMap.state.globe.zoom > 1.9 && !PlanetMap.state.drag);
    assert.deepEqual(orientation(await pose()), orientation(rotated));
    // Pointer events let us release only one finger and continue the gesture.
    const pointer = (type, pointerId, x, y) => canvas.dispatchEvent(type, {
      pointerId, pointerType: 'touch', button: 0, clientX: cx + x, clientY: cy + y,
    });
    await pointer('pointerdown', 41, 12, 15);
    await pointer('pointerdown', 42, 120, 15);
    await pointer('pointermove', 42, 160, 15);
    await pointer('pointerup', 42, 160, 15);
    const handoff = await pose();
    await pointer('pointermove', 41, 12, 15);
    assert.deepEqual(await pose(), handoff);
    await pointer('pointermove', 41, 55, 35);
    await pointer('pointerup', 41, 55, 35);
    assert.notDeepEqual(orientation(await pose()), orientation(handoff));
    assert.equal((await pose()).zoom, handoff.zoom);
    await page.click('#fit');
    assert.deepEqual(await pose(), {lon: 0, lat: 0, roll: 0, zoom: 1});
    if (await page.evaluate(() => PlanetMap.state.health.cache.max_zoom >= 3)) {
      await page.evaluate(() => { location.hash = 'p=globe&glon=179&glat=90&groll=-42&gz=16&labels=0'; });
      await page.waitForFunction(() => {
        const s = PlanetMap.state, bounds = s.detailSource.bounds;
        return s.globe.lat === 90 && s.detailSource.pixels && bounds.north === 90 &&
          bounds.west === -180 && bounds.east === 180 && !s.detailSource.pending;
      });
      assert.equal((await pose()).roll, -42);
    }
    assert.deepEqual(errors, []);
    console.log('Globe centre zoom, 3D grab, shared orientation and pinch handoff passed');
  } finally {
    await page.close();
  }
}

async function checkMercuryTextures(browser, port) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    const link = 'http://127.0.0.1:' + port + '/mercury#p=observe&labels=0&when=2026-12-20T00%3A39&tz=%2B8';
    await page.goto(link);
    const ready = key => page.waitForFunction(k => {
      const s = window.PlanetMap?.state;
      return s?.basemap === k && s.observation.report && s.source.pixels?.width === 4096 &&
        !s.renderQueued && !s.source.pending && !s.tileLoading.size;
    }, key, { timeout: 18000 });
    await ready('color');
    assert.equal(await page.inputValue('#darkside'), '0');
    assert.equal(await page.locator('[data-texture=bdr], #texture-select option[value=bdr]').count(), 0);
    assert.ok(await page.evaluate(() => !('bdr' in PlanetMap.state.health.textures)));
    await page.goto(link + '&basemap=bdr&dark=0.15');
    await page.reload();
    await ready('color');
    assert.equal(await page.inputValue('#darkside'), '0.15');
    if (!await page.isVisible('#texture-row')) {
      console.log('No optional textures installed');
      return;
    }
    const switchTo = async name => {
      await page.click('#texture-choice');
      await page.click('#texture-options [data-texture="' + name + '"]');
      await ready(name);
    };
    const photo = () => page.locator('#map-canvas').screenshot();
    const before = await photo();
    if (await page.evaluate(() => !!PlanetMap.state.health.textures.synthetic)) {
      await switchTo('synthetic');
      await page.waitForFunction(() => {
        const s = PlanetMap.state;
        return s.elevation.dem && s.projected.demRequest === s.elevation.demRequest;
      });
      assert.ok((await page.innerText('#source-label')).includes('地形合成'));
      assert.notDeepEqual(await photo(), before);
      await page.waitForFunction(() => location.hash.includes('basemap=synthetic'));
      await page.reload();
      await ready('synthetic');
      assert.equal(await page.inputValue('#texture-select'), 'synthetic');
    }
    await switchTo('color');
    assert.ok(await page.isEnabled('#map-saturation'));
    await page.click('#tone-soft');
    await switchTo('enhanced');
    assert.equal(await page.inputValue('#map-warmth'), '0');
    const vivid = await photo();
    assert.notDeepEqual(vivid, before);
    await page.click('#tone-soft');
    assert.notDeepEqual(vivid, await photo());
    await page.waitForFunction(() => location.hash.includes('basemap=enhanced') && location.hash.includes('warmth=14'));
    await page.reload();
    await ready('enhanced');
    assert.equal(await page.inputValue('#map-saturation'), '0.25');
    await page.click('#tone-reset');
    assert.equal(await page.inputValue('#map-warmth'), '0');
    // A slow previous composition must never reappear after a rapid switch.
    await page.evaluate(() => {
      for (const key of ['color', 'enhanced', 'color', 'enhanced']) {
        document.querySelector('[data-texture="' + key + '"]').click();
      }
    });
    await ready('enhanced');
    assert.ok((await page.innerText('#source-label')).includes('EnhancedColor'));
    await page.click('[data-planet="mars"]');
    await page.waitForFunction(() => PlanetMap.state.health?.body === 'mars');
    assert.equal(await page.isVisible('#texture-row'),
      await page.evaluate(() => !!PlanetMap.state.health.textures.synthetic));
    assert.equal(await page.textContent('#texture-choice'),
      await page.isVisible('#texture-row') ? '地形合成' : 'Viking 彩色');
    assert.equal(await page.inputValue('#map-saturation'), '1');
    assert.deepEqual(errors, []);
    console.log('Mercury texture switching, colour, URL, reset and cache isolation passed');
  } finally {
    await page.close();
  }
}

async function checkPlanetTextures(browser, port) {
  const page = await browser.newPage({ viewport: {width: 1440, height: 900} });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const ready = (planet, key, phase = true) => page.waitForFunction(([planet, key, phase]) => {
    const s = window.PlanetMap?.state;
    const clouds = phase && planet === 'venus';
    const slopes = phase && planet === 'mars' && key === 'synthetic';
    return s?.health?.body === planet && s.basemap === key && s.observation.report &&
      s.observation.phase === phase && (clouds || s.source.pixels?.width === 4096) &&
      (!slopes || (s.elevation.dem && s.projected.demRequest === s.elevation.demRequest)) &&
      !s.renderQueued && !s.source.pending && !s.tileLoading.size;
  }, [planet, key, phase], {timeout: 18000});
  try {
    for (const planet of ['venus', 'mars']) {
      const link = 'http://127.0.0.1:' + port + '/' + planet + '#p=observe&labels=0&when=2026-12-20T00%3A39&tz=%2B8';
      await page.goto(link + '&layer=optical&basemap=color');
      await ready(planet, 'color');
      if (await page.evaluate(() => !!PlanetMap.state.health.textures.synthetic)) {
        const photo = () => page.locator('#map-canvas').screenshot();
        const original = await photo();
        await page.click('#texture-choice');
        assert.deepEqual(await page.locator('#texture-options button:visible').evaluateAll(
          items => items.map(item => item.dataset.texture)), ['color', 'synthetic']);
        await page.click('[data-texture="synthetic"]');
        await ready(planet, 'synthetic');
        assert.notDeepEqual(await photo(), original);
        if (planet === 'venus') {
          assert.equal(await page.textContent('#texture-choice'), '合成云层');
          assert.match(await page.innerText('#source-label'), /非实时云图/);
          const surface = () => page.evaluate(() => PlanetMap.state.projected.canvas.toDataURL());
          const clouds = await surface();
          await page.click('#phase-toggle');
          await ready(planet, 'synthetic', false);
          assert.equal(await page.textContent('#texture-choice'), '地形合成');
          assert.ok(await surface() !== clouds);
          await page.click('#phase-toggle');
          await ready(planet, 'synthetic');
          assert.ok(await surface() === clouds, 'Returning to phase must restore the same cloud map');
        }
        const before = await photo();
        await page.click('#tone-soft');
        await page.waitForFunction(() => location.hash.includes('basemap=synthetic') && location.hash.includes('warmth=14'));
        assert.notDeepEqual(await photo(), before);
        await page.reload();
        await ready(planet, 'synthetic');
        assert.equal(await page.inputValue('#texture-select'), 'synthetic');
        assert.equal(await page.inputValue('#map-warmth'), '14');
      }
      // A link shared with an older, default-only offline pack must still open.
      await page.route('**/api/map/' + planet + '/health', async route => {
        const response = await route.fetch();
        const json = await response.json();
        delete json.textures;
        await route.fulfill({response, json});
      });
      await page.goto('about:blank');
      await page.goto(link + '&layer=optical&basemap=synthetic');
      await ready(planet, 'color');
      assert.ok(!await page.isVisible('#texture-row'));
      assert.equal(await page.inputValue('#texture-select'), 'color');
    }
    assert.deepEqual(errors, []);
    console.log('Venus and Mars materials, phase, tone, shared links and old pack fallback passed');
  } finally {
    await page.close();
  }
}

async function checkDesktopAnnotations(browser, port) {
  const page = await browser.newPage({viewport: {width: 1024, height: 720}});
  const wait = condition => page.waitForFunction(condition, null, {polling: 40, timeout: 15000});
  await page.addInitScript(() => {
    window.planetsDesktop = {async savePNG() { window.saved = true; return {}; }};
  });
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route('**/api/map/mars/health', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: {...await response.json(), offline_pack: 'full'} });
  });
  await page.route('**/api/map/mars/features', async route => {
    await pending;
    await route.abort();
  });
  try {
    await page.goto('http://127.0.0.1:' + port + '/mars#p=globe&glon=-133.8&glat=18.65&gz=2');
    await wait(() => PlanetMap.state.projected.key && !PlanetMap.state.renderQueued &&
      !PlanetMap.state.source.pending && !PlanetMap.state.tileLoading.size);
    assert.equal(await page.innerText('#map-loading'), '载入地貌标注…');
    await wait(() => {
      const notice = document.querySelector('#map-loading').getBoundingClientRect();
      return notice.top > document.querySelector('#map-header').getBoundingClientRect().bottom &&
        notice.bottom <= document.querySelector('#map-stage').getBoundingClientRect().bottom;
    });
    assert.ok(await page.isDisabled('#search-input'));
    await page.evaluate(() => {
      window.requestAnimationFrame = () => 0;
      document.getElementById('export-map').click();
    });
    release();
    await wait(() => PlanetMap.state.featureError && !document.getElementById('export-map').disabled &&
      document.getElementById('map-loading').hidden);
    assert.ok(await page.evaluate(() => !window.saved));
    assert.equal(await page.getAttribute('#search-input', 'placeholder'), '地貌加载失败');
    await page.evaluate(() => PlanetMap.loadFeatures(true));
    await wait(() => {
      const s = PlanetMap.state;
      return !s.renderQueued && !s.featureError && s.densitySource === s.features &&
        s.labelHits.some(l => l.feature.id === '4453' && l.feature.relief > 0 && l.feature.outline);
    });
    assert.ok(await page.isEnabled('#search-input'));
    assert.ok(await page.evaluate(() => {
      const s = PlanetMap.state;
      return s.detachedOutlines.has(s.featureById.get('16043')) && s.gateElevation === false;
    }));
    console.log('Delayed desktop annotations, failed first catalogue, export guard and retry passed');
  } finally {
    release();
    await page.close();
  }
}

async function checkDesktopOrdering(browser, port) {
  const page = await browser.newPage({viewport: {width: 1024, height: 720}});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const wait = condition => page.waitForFunction(condition, null, {polling: 30, timeout: 10000});
  await page.addInitScript(() => {
    window.planetsDesktop = {
      async savePNG(name) {
        const s = PlanetMap.state;
        window.savedMap = {name, selected: s.selected?.id, ready: !!s.source.pixels && !s.featuresRequest};
        return {};
      },
    };
    // Simulate a delayed backend reply even when the original request was cancelled.
    const get = window.fetch;
    window.fetch = async (url, options) => {
      if (url.endsWith('/mars/health')) await new Promise(done => { window.releaseHealth = done; });
      if (url.endsWith('/mars/features')) {
        const data = await (await get(url)).json();
        data.features = data.features.slice(0, 1);
        await new Promise(done => { window.releaseFeatures = done; });
        return Response.json(data);
      }
      return get(url, options);
    };
  });
  try {
    await page.goto('http://127.0.0.1:' + port + '/mars#p=equirect&sel=2071&search=2071');
    await wait(() => !!window.releaseHealth && !!window.releaseFeatures);
    await page.evaluate(() => PlanetMap.loadFeatures(true));
    assert.equal(await page.evaluate(() => PlanetMap.state.selected?.name_en), 'Gale');
    await page.evaluate(() => {
      window.requestAnimationFrame = () => 0;
      const target = PlanetMap.state.features.find(f => f.name_en === 'Olympus Mons');
      PlanetMap.selectFeature(target, {fly: true, search: true, detail: false});
      window.releaseFeatures();
      document.getElementById('export-map').click();
    });
    await wait(() => !PlanetMap.state.interacting);
    assert.ok(await page.evaluate(() => {
      const s = PlanetMap.state;
      return !window.savedMap && s.selected?.name_en === 'Olympus Mons' &&
        Math.abs(s.centerLon - s.selected.lon) < .001 && s.features.length > 1;
    }));
    await page.evaluate(() => window.releaseHealth());
    await wait(() => !!window.savedMap && !PlanetMap.state.renderQueued);
    const result = await page.evaluate(() => window.savedMap);
    assert.ok(result.ready && result.name.startsWith('mars-map-'));
    assert.equal(result.selected, '4453');
    // Returning to a planet creates a new generation, even if the first
    // catalogue is still in transit.
    await page.evaluate(() => {
      for (const planet of ['mercury', 'venus', 'mercury']) {
        document.querySelector('[data-planet="' + planet + '"]').click();
      }
    });
    await wait(() => {
      const s = PlanetMap.state;
      return s.planet === 'mercury' && s.health?.body === 'mercury' && s.features.length &&
        !s.renderQueued && !s.featuresRequest && s.source.pixels && !s.source.pending;
    });
    assert.ok(await page.evaluate(() => !PlanetMap.state.selected &&
      PlanetMap.state.features.some(f => f.name_en === 'Caloris Planitia')));
    assert.deepEqual(errors, []);
    console.log('Out-of-order catalogue, delayed metadata, desktop search and export passed');
  } finally {
    await page.close();
  }
}

async function check(page, port) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack));
  page.on('response', response => {
    if (response.status() >= 400) errors.push(response.status() + ' ' + response.url());
  });
  const click = id => page.locator('#' + id).click();
  const visible = id => page.locator('#' + id).isVisible();
  const projection = mode => page.selectOption('#projection', mode);
  const settle = async () => {
    await page.waitForFunction(() => {
      const s = window.PlanetMap?.state;
      return s?.health && s.features.length && s.observation.report && !s.renderQueued &&
        !s.tileLoading.size && !s.source.pending && !s.detailSource.pending && !s.interacting &&
        document.querySelector('#map-loading').hidden;
    }).catch(async error => {
      const pending = await page.evaluate(() => {
        const s = window.PlanetMap?.state;
        return {planet: s?.planet, mode: s?.projection, features: s?.features.length,
          health: !!s?.health, report: !!s?.observation.report, tiles: s?.tileLoading.size,
          source: !!s?.source.pending, detail: !!s?.detailSource.pending, interacting: s?.interacting,
          loading: document.querySelector('#map-loading')?.innerText,
          status: document.querySelector('#status')?.innerText};
      });
      console.error(pending, errors);
      throw error;
    });
    assert.deepEqual(errors, []);
  };
  const frame = async () => {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const download = async id => {
    const [file] = await Promise.all([page.waitForEvent('download'), click(id)]);
    assert.match(file.suggestedFilename(), /\.png$/);
    assert.equal(await file.failure(), null);
    return file;
  };
  await page.goto('http://127.0.0.1:' + port + '/mars');
  await settle();
  assert.ok(await page.isEnabled('.planet-nav a[data-planet="moon"]'));
  assert.ok(await page.evaluate(() => PlanetMap.moon.enabled && !!PlanetMap.moon.phase && !!PlanetMap.moon.map));
  assert.match(await page.innerText('#mi-transit'), /[0-9]{2}:[0-9]{2}:[0-9]{2}/);
  await click('mi-phase');
  assert.equal(await page.getAttribute('#mi-diameter', 'data-origin'), 'geo');
  await page.locator('#mi-illum').press('Enter');
  assert.equal(await page.getAttribute('#mi-phase', 'data-origin'), 'topo');
  await click('map-planet-settings-open');
  const changed = page.waitForResponse(r => r.url().includes('transit=highest'));
  await page.selectOption('#transit-definition', 'highest');
  assert.ok((await (await changed).json()).events.transit_utc);
  await page.keyboard.press('Escape');
  const basis = await page.evaluate(() => PlanetMap.view().observationBasis);
  for (const [axis, key] of [['h', 'east'], ['v', 'north']]) {
    await click('disk-mirror-' + axis);
    const mirrored = await page.evaluate(() => PlanetMap.view().observationBasis);
    assert.ok(basis[key].every((v,i) => v === -mirrored[key][i]));
    const other = key === 'east' ? 'north' : 'east';
    assert.deepEqual(basis[other], mirrored[other]);
  }
  await click('disk-mirror-v');
  // Switching after a resize must fit the globe to the new workspace.
  await page.setViewportSize({width: 390, height: 720});
  await frame();
  await page.setViewportSize({width: 1024, height: 720});
  await frame();
  await projection('globe');
  await settle();
  assert.equal(await page.evaluate(() => PlanetMap.state.globe.zoom), 1);
  await page.setViewportSize({width: 1440, height: 900});
  await frame();
  await projection('observe');
  await settle();
  const header = await page.locator('#map-window-observer-head').boundingBox();
  await page.mouse.move(header.x + 30, header.y + 15);
  await page.mouse.down();
  await page.mouse.move(600, 240, {steps: 8});
  await page.mouse.up();
  assert.ok(await page.locator('#map-window-layer #map-window-observer').isVisible());
  await click('map-layout-reset');
  assert.ok(await page.locator('#map-left #map-window-observer').isVisible());
  assert.ok(await page.locator('#map-window-info-head > #right-tabs:first-child').count());
  assert.ok(await page.evaluate(() => {
    const measure = document.querySelector('#map-measure');
    return parseFloat(getComputedStyle(measure).borderRightWidth) > 0 &&
      Math.abs(measure.getBoundingClientRect().right -
        document.querySelector('#measure-options').getBoundingClientRect().left) < 0.5;
  }));
  for (const width of [196, 236, 270]) {
    await page.evaluate(w => { document.querySelector('#map-left').style.width = w + 'px'; }, width);
    await frame();
    const layout = await page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      return [rect('#tz').top >= rect('#when').bottom,
        rect('[data-nudge="+1"]').top >= rect('[data-nudge="-1"]').bottom];
    });
    assert.deepEqual(layout, [width === 196, width !== 270]);
  }
  await page.evaluate(() => document.querySelector('#map-left').style.removeProperty('width'));
  for (const planet of ['moon', 'mercury', 'venus', 'mars']) {
    await page.click('[data-planet="' + planet + '"]');
    await settle();
    assert.equal(await page.evaluate(() => document.querySelector('#name-language').closest('label').hidden),
      !['moon', 'mars'].includes(planet));
    await click('map-label-options-toggle');
    assert.equal(await visible('simplify-outlines'), planet !== 'moon');
    if (planet === 'moon') {
      assert.ok(await page.isChecked('#label-region'));
      assert.ok(await page.isChecked('#label-round-outline'));
      assert.equal(await page.getAttribute('#satellite-full', 'aria-pressed'), 'true');
      assert.equal(await page.inputValue('#text-stroke-width'), '2');
    }
    assert.ok(await page.evaluate(() => PlanetMap.state.features.every(f =>
      [f.contrast, f.relief].every(score => Number.isFinite(score) && score >= 0 && score <= 100))));
    assert.deepEqual(await page.evaluate(() => Array.from(PlanetMap.state.detachedOutlines,
      feature => feature.name_en).sort()), {
      moon: ['Rimae Vasco da Gama'],
      mercury: ['Akademik Rupes', 'Challenger Rupes', 'Lorde', 'MacNicol'],
      venus: ['Daura Chasma'],
      mars: ['Luwuk', 'Poso'],
    }[planet]);
    assert.ok(await page.locator('.annotation-modes > button#night-labels').isVisible());
    await click('night-labels');
    assert.equal(await page.getAttribute('#night-labels', 'aria-pressed'), 'true');
    await click('night-labels');
    await click('annot-detail-fold');
    const craterId = planet === 'mercury' ? 'aa' : 'crater';
    const swatch = page.locator('#label-classes [data-class-id="' + craterId + '"] i');
    assert.equal(await swatch.evaluate(node => node.style.backgroundColor), 'rgb(168, 198, 232)');
    for (const mode of ['observe', 'equirect', 'mercator', 'globe']) {
      await projection(mode);
      await settle();
      assert.equal(await page.evaluate(() => PlanetMap.state.planet), planet);
      assert.equal(await page.evaluate(() => PlanetMap.state.projection), mode);
      const pixels = await page.evaluate(() => {
        const c = document.querySelector('#map-canvas');
        const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let count = 0;
        for (let i = 0; i < data.length; i += 52) if (data[i] > 10) count++;
        return count;
      });
      assert.ok(pixels > 30, planet + ' ' + mode + ' is empty');
      await click('elevation-toggle');
      await page.waitForFunction(() => !!PlanetMap.state.elevation.dem);
      await settle();
      await click('elevation-toggle');
      await settle();
    }
    console.log(planet, 'four projections and elevation passed');
    await projection('observe');
  }
  await click('map-label-options-toggle');
  for (const pane of ['map-label-appearance', 'map-label-classes', 'mark-bar']) assert.ok(await visible(pane));
  await page.click('label:has(#label-colour)');
  await frame();
  assert.ok(await page.evaluate(() => {
    const s = PlanetMap.state;
    return s.labelHits.length > 0 && s.labelHits.every(label =>
      label.colours.marker === s.textColor && label.colours.rim === document.querySelector('#outline-color').value);
  }));
  await page.click('label:has(#label-colour)');
  await frame();
  assert.ok(await page.evaluate(() => PlanetMap.state.labelHits.some(label =>
    label.colours.marker === label.colours.rim && label.colours.marker !== PlanetMap.state.textColor)));
  await projection('equirect');
  await click('fit');
  await settle();
  assert.equal(await page.inputValue('#name-format'), 'smart');
  await page.selectOption('#name-language', 'en');
  await page.selectOption('#name-format', 'proper');
  await frame();
  const shortName = await page.evaluate(() => {
    const hit = PlanetMap.state.labelHits.find(l => l.feature.name_en !== l.text && !l.along);
    PlanetMap.selectFeature(hit.feature, {detail: false});
    return hit.text;
  });
  await frame();
  const selectedText = () => page.evaluate(() => PlanetMap.state.labelHits.find(l => l.selected)?.text);
  const selectedName = await page.evaluate(() => PlanetMap.state.selected.name_en);
  assert.notEqual(shortName, selectedName);
  assert.equal(await selectedText(), selectedName);
  for (const id of ['label-full-selected', 'label-follow', 'label-spread', 'label-wrap', 'simplify-outlines']) {
    await page.click('label:has(#' + id + ')');
  }
  await frame();
  assert.equal(await selectedText(), shortName);
  assert.ok(await page.evaluate(() => PlanetMap.state.labelHits.every(l =>
    !l.along && l.lines.length === 1 && !l.lines[0].spacing)));
  await page.waitForFunction(() => location.hash.includes('names=proper') &&
    location.hash.includes('label-full-selected=0') && location.hash.includes('simplify-outlines=0'));
  await page.selectOption('#name-format', 'full');
  await frame();
  assert.ok(await page.evaluate(() => PlanetMap.state.labelHits.every(l => l.text === l.feature.name_en)));
  await page.selectOption('#name-language', 'both');
  await frame();
  assert.ok(await page.evaluate(() => PlanetMap.state.labelHits.some(l =>
    l.lines.length === 2 && l.lines[0].text === l.feature.name_zh && l.lines[1].text === l.feature.name_en &&
    l.lines[0].height > l.lines[1].height)));
  await page.evaluate(() => PlanetMap.clearSelection());
  await click('map-label-reset');
  await frame();
  assert.equal(await page.inputValue('#name-format'), 'smart');
  assert.ok(await page.isChecked('#simplify-outlines'));
  assert.ok(await page.isChecked('#label-full-selected') && await page.isChecked('#label-follow') &&
    await page.isChecked('#label-spread') && await page.isChecked('#label-wrap'));
  console.log('Smart labels, selection, bilingual layout and reset passed');
  const chip = page.locator('#label-classes button').first();
  for (let i = 0; i < 3; i++) await chip.click();
  await click('annot-detail-fold');
  await projection('equirect');
  await page.click('label:has(#light-on)');
  await settle();
  await page.click('label:has(#low-sun-static)');
  await page.selectOption('#low-sun-direction', 'N');
  await settle();
  await page.click('label:has(#low-sun-static)');
  await page.click('label:has(#light-on)');
  await click('fit');
  assert.ok(await page.evaluate(() => Math.abs(PlanetGeo.mapBounds(PlanetMap.view()).height - PlanetMap.state.height) < 0.01));
  await page.dblclick('#zoom-factor');
  await settle();
  assert.ok(await page.evaluate(() => Math.abs(PlanetGeo.worldWidth(PlanetMap.view()) * PlanetMap.state.dpr -
    1024 * 2 ** PlanetMap.state.health.cache.max_zoom) < .01));
  await click('fit');
  await click('labels-toggle');
  await click('tab-settings');
  await page.fill('#search-input', 'Olympus Mons');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await settle();
  assert.ok(await visible('right-selection'));
  assert.equal(await page.evaluate(() => PlanetMap.state.selected?.name_en), 'Olympus Mons');
  await page.waitForFunction(() => PlanetMap.state.labelHits.length === 1 &&
    PlanetMap.state.labelHits[0].feature === PlanetMap.state.selected);
  await click('zoom-in');
  await settle();
  assert.equal(await page.evaluate(() => PlanetMap.state.labelHits.length), 1);
  await click('clear-selection');
  await frame();
  assert.equal(await page.evaluate(() => PlanetMap.state.labelHits.length), 0);
  await click('labels-toggle');
  const box = await page.locator('#map-canvas').boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await click('map-measure');
  for (const circle of [false, true]) {
    const kind = circle ? 'circle' : 'line';
    const sampled = page.waitForResponse(r => r.url().includes('/profile?kind=' + kind) && r.ok());
    if (circle) await page.keyboard.down('Shift');
    await page.mouse.move(x - 110, y + (circle ? 110 : 0));
    await page.mouse.down();
    await page.mouse.move(x + 110, y - 50, {steps: 5});
    await page.mouse.up();
    if (circle) await page.keyboard.up('Shift');
    assert.equal((await (await sampled).json()).kind, kind);
    await page.waitForSelector('#map-measure-chart');
    await click('measure-options');
    await page.selectOption('#profile-bg', circle ? 'white' : 'black');
    await download('profile-save');
    if (circle) {
      await click('measure-close');
    } else {
      await page.keyboard.press('Escape');
      assert.ok(!await visible('measure-settings'));
      assert.equal(await page.getAttribute('#map-measure', 'aria-pressed'), 'true');
    }
  }
  await click('map-measure');
  await page.keyboard.down('Shift');
  await page.mouse.click(x, y);
  await page.keyboard.up('Shift');
  await page.mouse.dblclick(x, y);
  await page.fill('#mark-text', '手动点');
  await page.fill('#mark-stroke-width', '0');
  await page.click('#mark-form button[type=submit]');
  assert.match(await page.innerText('#selection-info'), /手动点/);
  assert.equal(await page.evaluate(() => PlanetMap.state.selectedMark.strokeWidth), 0);
  await page.mouse.move(x+28,y);
  await page.mouse.down();
  await page.mouse.move(x+82,y+23,{steps:4});
  await page.mouse.up();
  await frame();
  const anchor = await page.evaluate(() => PlanetMap.state.manualLayout[0].x);
  assert.ok(Math.abs(anchor - box.width / 2 - 54) < 2);
  await click('map-fullscreen');
  await page.keyboard.press('Escape');
  await click('map-fullscreen');
  await page.mouse.dblclick(x, y);
  assert.ok(await visible('map-header'));
  await click('map-scale-toggle');
  assert.ok(!await visible('scale-bar'));
  await click('map-scale-toggle');
  await download('export-map');
  await page.locator('#base-brightness').press('ArrowRight');
  const brightness = await page.inputValue('#base-brightness');
  assert.notEqual(brightness, '1');
  await page.click('[data-planet="venus"]');
  await settle();
  assert.equal(await page.evaluate(() => PlanetMap.state.manualMarks.length), 0);
  assert.equal(await page.inputValue('#base-brightness'), '1.2');
  await page.click('[data-planet="mars"]');
  await settle();
  assert.equal(await page.evaluate(() => PlanetMap.state.manualMarks.length), 1);
  assert.equal(await page.inputValue('#base-brightness'), brightness);
  await click('manual-clear-right');
  assert.equal(await page.evaluate(() => PlanetMap.state.manualMarks.length), 0);
  for (const width of [1280, 1024, 900, 390, 320]) {
    await page.setViewportSize({width, height: 720});
    await frame();
    const overflow = await page.evaluate(() => [...document.querySelectorAll('html, .map-header, .map-sidebar, .map-window-body')]
      .filter(n => n.clientWidth && n.scrollWidth > n.clientWidth + 2)
      .map(n => [n.id, n.scrollWidth, n.clientWidth]));
    assert.deepEqual(overflow, [], 'overflow at ' + width + ': ' + JSON.stringify(overflow));
    if (width <= 900) {
      await click('map-left-divider');
      assert.ok(await visible('map-left'));
      await click('map-right-divider');
      assert.ok(!await visible('map-left') && await visible('map-right'));
      await click('map-right-divider');
    }
  }
  assert.deepEqual(errors, []);
  console.log('Map workspace, search, measurement, marking, downloads and responsive layout passed');
}

async function checkTouch(browser, port) {
  const page = await browser.newPage({viewport: {width: 390, height: 740}, hasTouch: true, isMobile: true});
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack));
  page.setDefaultTimeout(7000);
  const tap = id => page.tap('#' + id);
  const visible = id => page.locator('#' + id).isVisible();
  const session = await page.context().newCDPSession(page);
  const fingers = (type, ...points) => session.send('Input.dispatchTouchEvent', {
    type: 'touch' + type, touchPoints: points.map(([x,y], id) => ({x,y,id})),
  });
  const drag = async () => {
    await fingers('Start', [120,300]);
    await fingers('Move', [215,395]);
    await fingers('End');
  };
  await page.goto('http://127.0.0.1:' + port + '/mars#p=equirect');
  await page.waitForFunction(() => window.PlanetMap?.state.observation.report && PlanetMap.state.labelHits.length > 2);
  await tap('time-summary');
  await page.locator('#base-brightness').press('ArrowRight');
  await tap('base-brightness-reset');
  assert.equal(await page.inputValue('#base-brightness'), '1');
  await tap('map-left-divider');
  const [x,y] = await page.evaluate(() => {
    const c = document.querySelector('#map-canvas').getBoundingClientRect();
    const h = PlanetMap.state.labelHits.find(l => l.x > 65 && l.x < 280 && l.y > 140 && l.y < 470 && !l.along);
    return [h.x+c.x, h.y+c.y];
  });
  await page.touchscreen.tap(x,y);
  assert.ok(await page.evaluate(() => !!PlanetMap.state.selected));
  assert.ok(!await visible('touch-detail'));
  await page.touchscreen.tap(x,y);
  await page.waitForSelector('#touch-detail');
  const grip = await page.locator('#touch-fold').boundingBox();
  await fingers('Start', [grip.x + 40, grip.y + 12]);
  await fingers('Move', [grip.x + 50, grip.y - 90]);
  await fingers('End');
  const moved = await page.locator('#touch-fold').boundingBox();
  assert.ok(moved.y < grip.y - 50);
  await tap('touch-pin');
  assert.equal(await page.getAttribute('#touch-pin','aria-pressed'), 'true');
  await tap('touch-fold');
  assert.ok(!await visible('touch-content'));
  await tap('touch-pin');
  await tap('touch-close');
  await fingers('Start', [x,y]);
  await page.waitForSelector('#touch-content');
  await fingers('End');
  await tap('touch-close');
  await tap('map-measure');
  for (const kind of ['line','circle']) {
    assert.equal(await page.getAttribute('#map-measure', 'data-tool'), kind);
    const response = page.waitForResponse(r => r.url().includes('/profile?kind=' + kind) && r.ok());
    await drag();
    const profile = await (await response).json();
    assert.equal(profile.kind, kind);
    await page.waitForSelector('#map-measure-chart');
    const before = await page.evaluate(() => PlanetMap.state.zoom);
    await fingers('Start', [70,280]);
    await fingers('Start', [70,280],[200,280]);
    await fingers('Move', [60,280],[250,300]);
    await fingers('End');
    await page.waitForSelector('#map-measure-chart');
    assert.ok(await page.evaluate(z => PlanetMap.state.zoom > z && !PlanetMap.state.drag, before));
    await tap('map-measure');
    assert.ok(!await visible('map-measure-chart'));
  }
  assert.equal(await page.getAttribute('#map-measure', 'data-tool'), 'off');
  await tap('map-fullscreen');
  await tap('exit-fullscreen');
  await tap('map-header-grip');
  assert.ok(!await visible('phase-summary') && await visible('map-copy-coords'));
  const swipeSlider = async (track, id, from, to) => {
    const node = page.locator(track);
    await node.scrollIntoViewIfNeeded();
    const box = await node.boundingBox();
    const point = fraction => [box.x + box.width * fraction, box.y + box.height / 2];
    const before = await page.inputValue(id);
    await fingers('Start', point(from));
    await fingers('Move', point((from + to) / 2));
    await fingers('Move', point(to));
    await fingers('End');
    assert.notEqual(await page.inputValue(id), before);
  };
  const host = 'http://127.0.0.1:' + port;
  await page.goto(host + '/moon#p=observe');
  await tap('earthshine-options');
  await swipeSlider('#earthshine-brightness', '#earthshine-brightness', .2, .6);
  // The menu must clear the mirror row when the header wraps.
  await tap('disk-mirror-h');
  assert.equal(await page.getAttribute('#disk-mirror-h', 'aria-pressed'), 'true');
  assert.ok(!await visible('earthshine-panel'));
  await page.setViewportSize({width: 320, height: 690});
  await tap('map-label-options-toggle');
  for (const id of ['map-style-open', 'map-classes-open', 'map-geometry-open']) {
    if (await page.getAttribute('#' + id, 'aria-expanded') !== 'true') await tap(id);
  }
  await tap('night-labels');
  assert.equal(await page.getAttribute('#night-labels', 'aria-pressed'), 'true');
  await page.waitForFunction(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const pane = rect('#map-annotation-panes'), menu = rect('#annot-detail'), bar = rect('.map-find');
    return Math.abs(menu.right - bar.right) < 1 && pane.bottom < rect('.map-readouts').top &&
      rect('#map-sun').left >= menu.right && rect('#map-sun').top >= rect('#map-header').bottom;
  });
  await page.setViewportSize({width: 390, height: 740});
  await page.goto(host + '/venus#p=observe');
  await page.waitForFunction(() => window.PlanetMap?.state.elevation.dem);
  await tap('map-left-divider');
  await swipeSlider('.elevation-range-track', '#elevation-low-slider', .01, .2);
  await swipeSlider('.elevation-range-track', '#elevation-high-slider', .99, .8);
  await swipeSlider('.elevation-color-track', '#elevation-offset', .5, .3);
  assert.deepEqual(errors, []);
  console.log('Touch selection, long press, pinch, measurement and compact controls passed');
  await page.close();
}

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH || undefined});
  try {
    const page = await browser.newPage({viewport: {width: 1440, height: 900}});
    page.setDefaultTimeout(12000);
    const port = process.argv[2] || '8770';
    await checkPhasePreview(browser, port);
    await checkDisplayDefaults(browser, port);
    await checkMiniSimulators(browser, port);
    await checkSkyAndLabels(browser, port);
    await checkLunarBase(browser, port);
    await checkLunarCamera(browser, port);
    await checkElevationStartup(browser, port);
    await checkDesktopAnnotations(browser, port);
    await checkDesktopOrdering(browser, port);
    await checkTouch(browser, port);
    await checkGlobeGestures(browser, port);
    await checkMercuryTextures(browser, port);
    await checkPlanetTextures(browser, port);
    await check(page, port);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
