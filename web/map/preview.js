/* Start with a low-resolution world per surface, shared across every time step.
   Miniature catalogues are loaded only when the user turns on labels. */
window.createPhasePreview = function ({$, planets, displayDefaults, api, basisFor, navigate, writeHash, paintRange}) {
  const O = window.PlanetObservation;
  const pages = window.planetsDesktop?.pages;
  function setLink(link, path) {
    if (pages) pages.setLink(link,path);
    else link.href = path;
  }
  const page = $('phase-preview');
  const controls = $('map-observer');
  const orientation = $('preview-orientation');
  const cards = new Map(), textures = new Map();
  const tabs = [...document.querySelectorAll('.planet-nav [data-planet]')];
  const plain = {width: 1, height: 1, data: [195, 199, 205, 255]};
  const home = {zoom: 1, x: 0, y: 0};
  const defaults = Object.fromEntries(Object.keys(planets).map(body => [body, displayDefaults(body)]));
  const sky = PlanetSky.create({$, texture, phaseSettings, writeHash, showSkyCard});
  const scale = $('preview-scale');
  const grid = $('preview-grid');
  const index = $('phase-index');
  const narrow = matchMedia('(max-width: 900px), (max-width: 950px) and (pointer: coarse)');
  const nav = $('preview-entry').closest('.planet-nav');
  function placeNavigation() {
    // On phones the sidebar is a closed drawer. Move the existing controls,
    // including their handlers and disabled state, out of it on a full map.
    if (narrow.matches && page.hidden) {
      $('map-shell').before(nav);
      $('preview-entry').setAttribute('aria-label','返回总览');
    } else {
      $('preview-controls').before(nav);
      $('preview-entry').removeAttribute('aria-label');
    }
  }
  function layoutIndex() {
    placeNavigation();
    if (narrow.matches) index.setAttribute('popover', 'auto');
    else index.removeAttribute('popover');
  }
  narrow.addEventListener('change', layoutIndex);
  layoutIndex();
  const subTabs = [$('preview-phases'), $('preview-sky')];
  const angular = () => !skyOpen && scale.value === 'angular';
  const placeholder = document.createComment('phase card');
  let skyCard = null;
  let activeRequest, folded, previousMap, sharedParams, lastParams, lastError;
  let skyOpen = false, comparisonZoom = 1, moonDiameter = 0;
  // Reuse the live phase window and its controls in the sky. The other
  // three cards stay idle. Restore the exact grid slot on close or tab change.
  function showSkyCard(body, data, mode, angle) {
    const card = cards.get(body) || null;
    if (skyCard !== card) {
      closeAdjustment();
      if (skyCard) {
        skyCard.pointers.clear();
        skyCard.skyView = null;
        syncCompass(skyCard);
        placeholder.replaceWith(skyCard.root);
      }
      skyCard = card;
      if (card) {
        card.root.replaceWith(placeholder);
        $('sky-card').append(card.root);
      }
    }
    if (!card) return false;
    // Keep an individual adjustment inside the lens until the shared standard
    // changes. The phase grid keeps its own orientation throughout.
    const override = card.skyView?.mode === mode ? card.skyView.orientation : '';
    card.skyView = {mode, angle, orientation: override};
    syncCompass(card);
    if (card.report?.data !== data) {
      card.link.removeAttribute('href');
      card.root.setAttribute('aria-busy', 'true');
      card.report = {data, surface: null};
      texture(body).then(surface => {
        if (skyCard === card && card.report?.data === data) showReport(card, {data, surface});
      });
    }
    redraw(card);
    return true;
  }
  if (window.ResizeObserver) new ResizeObserver(() => {
    if (skyCard) redraw(skyCard);
  }).observe($('sky-card'));
  $('sky-callout').addEventListener('animationend', () => { if (skyCard) redraw(skyCard); });
  function redrawAll() {
    if (!page.hidden && !skyOpen) for (const card of cards.values()) redraw(card);
  }
  function expandCard(active) {
    closeAdjustment();
    for (const card of cards.values()) {
      const open = active === card;
      card.root.classList.toggle('expanded', open);
      const button = card.root.querySelector('[data-action=expand]');
      button.title = open ? '收起' : '展开调整';
      button.setAttribute('aria-label', button.title);
      button.setAttribute('aria-expanded', String(open));
      button.innerHTML = icon(open ? 'minus' : 'expand');
    }
    redrawAll();
  }
  function layoutCards() {
    if (!grid.clientWidth || !grid.clientHeight) return;
    const compact = grid.clientWidth < 600 || grid.clientHeight < (matchMedia('(pointer:coarse)').matches ? 576 : 530);
    grid.classList.toggle('compact', compact);
    if (!compact && grid.querySelector('.expanded')) expandCard(null);
    redrawAll();
  }
  if (window.ResizeObserver) new ResizeObserver(layoutCards).observe(grid);
  else window.addEventListener('resize', layoutCards);

  for (const option of $('orientation').options) orientation.add(option.cloneNode(true));
  orientation.addEventListener('change', () => {
    writeHash();
    redrawAll();
  });
  $('preview-reset').addEventListener('click', () => {
    for (const card of cards.values()) resetView(card);
    writeHash();
  });
  function setScale(value) {
    scale.value = value === 'angular' ? 'angular' : 'equal';
    grid.classList.toggle('angular', scale.value === 'angular');
    for (const card of cards.values()) card.point = null;
    redrawAll();
  }
  scale.addEventListener('change', () => { setScale(scale.value); writeHash(); });
  function switchTab(useSky, query) {
    closeAdjustment();
    skyOpen = useSky;
    for (const [i, tab] of subTabs.entries()) {
      const selected = i === Number(useSky);
      tab.tabIndex = selected ? 0 : -1;
      tab.setAttribute('aria-selected', String(selected));
    }
    grid.hidden = index.hidden = $('preview-phase-tools').hidden = useSky;
    $('sky-tools').hidden = !useSky;
    $('preview-observer').setAttribute('aria-expanded', 'false');
    sky.show(useSky, query);
    if (!useSky) layoutCards();
    document.title = subTabs[Number(useSky)].textContent + ' · PlanetPhase';
  }
  for (const [i, tab] of subTabs.entries()) {
    tab.addEventListener('click', () => {
      if (skyOpen === Boolean(i)) return;
      switchTab(Boolean(i));
      writeHash();
      if (lastParams) refresh(lastParams, lastError);
    });
    tab.addEventListener('keydown', e => {
      if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
      e.preventDefault();
      const other = subTabs[e.key === 'Home' ? 0 : e.key === 'End' ? 1 : 1 - i];
      other.focus();
      other.click();
    });
  }
  $('preview-observer').addEventListener('click', e => {
    const button = e.currentTarget;
    button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') !== 'true'));
  });
  controls.addEventListener('focusin', () => {
    // A phone keyboard can make a tall viewport short enough to show the
    // disclosure. Never collapse the field that is currently being edited.
    if (!page.hidden && narrow.matches) $('preview-observer').setAttribute('aria-expanded', 'true');
  });
  function params(common, useSky = skyOpen) {
    const query = useSky ? sky.params(common) : new URLSearchParams(common);
    if (scale.value === 'angular') query.set('size', 'angular');
    return query;
  }

  const iconPaths = {
    // Shared controls from Tsukikage's web/static/workspace.js (MIT, © 2026 10deg).
    sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM12 3v2m0 14v2M3 12h2m14 0h2M6 6l1.5 1.5m9 9L18 18M6 18l1.5-1.5m9-9L18 6',
    moon: $('map-icon-moon').getAttribute('d'),
    earthshine: $('map-icon-earthshine').getAttribute('d'),
    horizontal: 'M12 4v16m-3-13-5 5 5 5Zm6 0 5 5-5 5Z',
    vertical: 'M4 12h16m-13-3 5-5 5 5Zm0 6 5 5 5-5Z',
    terrain: $('map-icon-terrain').getAttribute('d'),
    minus: 'M6 12h12',
    expand: 'M6 12h12m-6-6v12',
    fit: 'M9 4H4v5m11-5h5v5m0 6v5h-5m-6 0H4v-5',
    reset: 'M5 10a7 7 0 1 1 .6 6M5 5v5h5',
    close: 'm6 6 12 12M18 6 6 18',
    map: 'M2.5 5.5 9 3l6 2.5L21.5 3v15.5L15 21l-6-2.5L2.5 21zM9 3v15.5M15 5.5V21',
    north: $('map-icon-north').getAttribute('d'),
  };
  const icon = key => `<svg class="phase-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${iconPaths[key]}"/></svg>`;
  index.querySelector('[popovertargetaction="hide"]').innerHTML = icon('close');

  function adjustment(body, label, key, min, max, step) {
    const id = body + '-' + key + '-panel';
    const glyph = key === 'brightness' ? 'sun' : body === 'moon' ? 'earthshine' : 'moon';
    return `<div class="phase-control">
      <button type="button" class="phase-key" aria-label="${label}" aria-expanded="false"
        aria-controls="${id}" data-adjust="${key}">${icon(glyph)}</button>
      <label id="${id}" class="phase-slider" hidden>${label}
        <input type="range" min="${min}" max="${max}" step="${step}" data-slider="${key}" aria-label="${label}">
        <output></output>
      </label>
    </div>`;
  }

  let activeAdjustment;
  function closeAdjustment() {
    if (!activeAdjustment) return;
    activeAdjustment.setAttribute('aria-expanded', 'false');
    activeAdjustment.nextElementSibling.hidden = true;
    activeAdjustment = null;
  }
  function toggleAdjustment(button) {
    const opening = activeAdjustment !== button;
    closeAdjustment();
    if (!opening) return;
    activeAdjustment = button;
    button.setAttribute('aria-expanded', 'true');
    const panel = button.nextElementSibling;
    panel.hidden = false;
    panel.querySelector('input').focus({preventScroll: true});
  }
  function dismissOutside(event) {
    if (activeAdjustment && !activeAdjustment.parentElement.contains(event.target)) closeAdjustment();
  }
  document.addEventListener('pointerdown', dismissOutside);
  document.addEventListener('focusin', dismissOutside);
  document.addEventListener('keydown', e => {
    if (activeAdjustment && e.key === 'Escape') {
      const button = activeAdjustment;
      closeAdjustment();
      button.focus({preventScroll: true});
    }
  });


  for (const [body, planet] of Object.entries(planets)) {
    const stats = document.createElement('section');
    stats.className = 'phase-stats';
    stats.dataset.statsBody = body;
    stats.setAttribute('aria-label', planet.name + '观测数据');
    stats.innerHTML = `
      <header><h3>${planet.name}</h3><span class="phase-status" role="status"></span></header>
      <dl>
        <dt>照亮比例</dt><dd class="phase-percent">—</dd>
        <dt title="估算亮度，数值越小越亮。未计大气消光${body === 'moon' ? '，新月附近误差较大' : ''}">视星等</dt><dd class="phase-mag">—</dd>
        <dt>视直径</dt><dd class="phase-diameter">—</dd>
        <dt title="天体与太阳在天空中的角距离">日距角</dt><dd class="phase-elongation">—</dd>
        <dt>高度</dt><dd class="phase-altitude">—</dd>
        <dt>方位角</dt><dd class="phase-azimuth">—</dd>
      </dl>`;
    index.append(stats);

    const root = document.createElement('article');
    root.dataset.previewBody = body;
    root.className = 'phase-card';
    root.setAttribute('aria-label', planet.name + '相位模拟');
    root.innerHTML = `
      <header class="phase-bar">
        <h3>${planet.name}</h3>
        <a class="phase-map phase-key" aria-label="打开${planet.name}地图" title="以当前预览设置打开${planet.name}地图">${icon('map')}</a>
        <button type="button" class="phase-key" data-action="expand" aria-label="展开调整" title="展开调整" aria-expanded="false">${icon('expand')}</button>
        <button type="button" class="phase-key phase-fit" data-action="fit" aria-label="适合窗口"
          title="将${planet.name}放至适合窗口的大小，其他天体按比例联动">${icon('fit')}</button>
      </header>
      <div class="phase-disc">
        <canvas width="288" height="288" tabindex="0" aria-label="${planet.name}盘面，方向键平移，加减键缩放，Home 键复位"></canvas>
        <div class="phase-labels"></div>
        <i class="phase-reticle" hidden></i>
        <span class="phase-coords"></span>
      </div>
      <div class="solar-pointer" role="img" aria-label="太阳方向" hidden>
        <svg viewBox="0 0 48 48"><use href="#sun-direction"/></svg>
      </div>
      <div class="phase-adjust" role="group" aria-label="${planet.name}显示设置">
        ${adjustment(body, '盘面亮度', 'brightness', .4, 3, .05)}
        ${planet.darkside ? adjustment(body, body === 'moon' ? '地照' : '暗部', 'darkside', 0, .5, .005) : ''}
        <span class="phase-divider"></span>
        <button type="button" class="phase-key" data-action="labels" aria-label="地貌标注" aria-pressed="false"
          aria-description="点击标注查看地貌信息">${icon('terrain')}</button>
      </div>
      <div class="phase-zoom" role="group" aria-label="${planet.name}镜像、朝向和缩放">
        <button type="button" class="phase-key" data-mirror="h" aria-label="水平镜像" aria-pressed="false">${icon('horizontal')}</button>
        <button type="button" class="phase-key" data-mirror="v" aria-label="垂直镜像" aria-pressed="false">${icon('vertical')}</button>
        <label class="phase-key phase-compass">
          ${icon('north')}
          <select aria-label="${planet.name}盘面朝向" class="phase-orientation">
            <option value="">跟随默认朝向</option>
            <option value="planet-north">${planet.name}北极向上</option>
            <option value="north">天球北向上</option>
            <option value="zenith">天顶向上</option>
          </select>
        </label>
        <span class="phase-divider"></span>
        <button type="button" class="phase-key" data-action="out" aria-label="缩小" title="缩小">${icon('minus')}</button>
        <output>1.00×</output>
        <button type="button" class="phase-key" data-action="in" aria-label="放大" title="放大">${icon('expand')}</button>
        <button type="button" class="phase-key" data-action="reset" aria-label="复位" title="恢复本窗口的视角和显示设置">${icon('reset')}</button>
      </div>
      <aside class="phase-info" aria-live="polite" hidden>
        <button type="button" data-action="close" aria-label="关闭地貌信息">${icon('close')}</button>
        <strong></strong><div></div><div></div>
      </aside>`;
    $('preview-grid').append(root);
    const canvas = root.querySelector('canvas'), ctx = canvas.getContext('2d');
    const card = {
      root, body, stats, canvas, ctx, disc: canvas.parentElement, quick: ctx.createImageData(canvas.width, canvas.height),
      view: {...home, brightness: defaults[body].tone.brightness, orientation: '', labels: false},
      offset: {x: 0, y: 0},
      frame: 0, report: null, pointers: new Map(),
      labels: root.querySelector('.phase-labels'), info: root.querySelector('.phase-info'),
      reticle: root.querySelector('.phase-reticle'),
      obstacles: root.querySelectorAll('.phase-bar, .phase-zoom, .phase-adjust, .solar-pointer'),
      arrow: root.querySelector('.solar-pointer'), select: root.querySelector('.phase-orientation'),
      link: root.querySelector('.phase-map'), tab: tabs.find(t => t.dataset.planet === body),
      status: stats.querySelector('.phase-status'), coords: root.querySelector('.phase-coords'),
      // Draw equal apparent sizes at 1× while keeping the atlas's pan units.
      unit: .46 / O.phaseRadius(body),
    };
    if (card.tab.hasAttribute('aria-disabled')) {
      card.link.setAttribute('aria-disabled', 'true');
      card.link.title = card.tab.title;
      card.link.setAttribute('aria-label', '完整月球地图需要月面补充包');
    }
    cards.set(body, card);
    bindControls(card);
  }

  async function loadImage(url) {
    if (pages) return pages.loadImage(url);
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  }

  async function loadTerrain(body, fill = false) {
    const url = api('dem.png?resolution=low', body);
    const image = await (fill ? loadImage(url + '&fill=1').catch(() => loadImage(url)) : loadImage(url));
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  }

  async function loadSurface(body, level, basemap = 'color', imageURL) {
    const query = basemap === 'color' ? '' : '?texture=' + basemap;
    const rows = imageURL ? 1 : 2 ** level, columns = imageURL ? 1 : 2 * rows;
    const images = await Promise.all(Array.from({length: rows * columns}, (_, i) =>
      loadImage(imageURL || api(`tile/${level}/${i % columns}/${Math.floor(i / columns)}.jpg` + query, body))));
    const world = document.createElement('canvas');
    world.width = imageURL ? images[0].naturalWidth : 1024 * rows;
    world.height = imageURL ? images[0].naturalHeight : world.width / 2;
    const ctx = world.getContext('2d');
    const w = world.width / columns, h = world.height / rows;
    images.forEach((image, i) => ctx.drawImage(image, w * (i % columns), h * Math.floor(i / columns), w, h));
    const {width, height, data} = ctx.getImageData(0, 0, world.width, world.height);
    return {width, height, data, basemap};
  }

  async function loadMaterial(body, imageURL) {
    if (body === 'jupiter') imageURL = '/static/jupiter-pia07782.jpg';
    if (imageURL) return loadSurface(body, 0, 'color', imageURL);
    const preset = defaults[body];
    if (preset.relief) {
      const dem = await loadTerrain(body, true);
      const reliefRange = O.demBounds(dem);
      if (!reliefRange) throw new Error('缺少有效的高程数据');
      return {dem, reliefRange, colors: O.paletteTable(preset.palette, preset.reverse, preset.scale)};
    }
    // An older offline pack may only contain the original colour mosaic.
    const surface = loadSurface(body, 0, preset.basemap).catch(error => {
      if (preset.basemap === 'color') throw error;
      return loadSurface(body, 0);
    });
    if (body === 'moon' || preset.basemap === 'synthetic') {
      // Optional slopes should not delay the first view or map navigation.
      Promise.all([surface, loadTerrain(body)]).then(([material, slopes]) => {
        if (body !== 'moon' && material.basemap !== 'synthetic') return;
        material.slopes = slopes;
        const card = cards.get(body);
        if (card.report?.surface === material) redraw(card);
        sky.invalidateTexture(body);
      }).catch(() => {});
    }
    return surface;
  }

  function texture(body, imageURL) {
    if (!textures.has(body)) {
      textures.set(body, loadMaterial(body, imageURL).catch(() => {
        textures.delete(body);
        return null;
      }));
    }
    return textures.get(body);
  }

  function phaseSettings(body, material, sun) {
    const preset = defaults[body];
    if (!preset) return {};
    const slopes = material?.slopes;
    return {
      ...preset.tone, phaseLighting: true, darkside: planets[body].darkside ? preset.darkside : 0,
      dem: material?.dem, reliefRange: material?.reliefRange, colors: material?.colors,
      slopes, slopeLight: slopes && body !== 'moon'
        ? O.terrainShader(slopes, planets[body].radiusKm, sun, '', .55) : null,
    };
  }

  // Equal-size views retain their individual cameras. The comparison has
  // a common pixels-per-arcsecond scale, initially fitting the Moon.
  function pose(card) {
    if (!angular()) return card.view;
    const diameter = card.report?.data.angular_diameter_arcsec || 0;
    return {zoom: comparisonZoom * diameter / (moonDiameter || 1900), ...card.offset};
  }

  function pan(card, dx, dy) {
    const {view, body} = card;
    if (!angular()) return O.panPhase(body, view, view.x + dx, view.y + dy);
    const r = O.phaseRadius(body) * pose(card).zoom;
    card.offset.x = Math.max(-r, Math.min(r, card.offset.x + dx));
    card.offset.y = Math.max(-r, Math.min(r, card.offset.y + dy));
  }
  function compareZoom(factor, card, x, y) {
    const next = Math.max(.25, Math.min(1024, comparisonZoom * factor));
    const ratio = next / comparisonZoom;
    comparisonZoom = next;
    for (const other of cards.values()) {
      const dx = other.offset.x - (card === other ? x : 0);
      const dy = other.offset.y - (card === other ? y : 0);
      pan(other, dx * (ratio - 1), dy * (ratio - 1));
    }
    redrawAll();
  }
  function resetComparison() {
    comparisonZoom = 1;
    for (const card of cards.values()) card.offset = {x: 0, y: 0};
    redrawAll();
  }
  function cardOrientation(card) {
    return card.skyView ? card.skyView.orientation || card.skyView.mode : card.view.orientation || orientation.value;
  }
  function camera(card) {
    const {body, view, report} = card;
    const lens = pose(card);
    const mode = cardOrientation(card);
    const projected = mode === 'projection';
    const data = projected ? {...report.data,
      horizon_basis: PlanetSky.rotatedBasis(report.data.horizon_basis, card.skyView.angle)} : report.data;
    return {
      projection: 'observe', width: 1, height: 1, radiusFraction: O.phaseRadius(body),
      diskCenter: lens, globe: lens,
      observationBasis: basisFor(data, {orientation: projected ? 'zenith' : mode, mirror: view.mirror}),
    };
  }

  // A disc smaller than a pixel can miss every pixel centre. Integrate a
  // small sample of its phase into the covered pixels without enlarging it.
  function paintSmall(card, image, settings) {
    const {ctx} = card;
    const {cx, cy, radius, radiusY} = settings;
    const sample = card.sample ||= ctx.createImageData(48, 48);
    const size = sample.width;
    O.paint(sample, {...settings, cx: size/2, cy: size/2, radius: size/2, radiusY: size/2});
    const left = Math.floor(cx - radius), top = Math.floor(cy - radius);
    const w = Math.ceil(cx + radius) - left, h = Math.ceil(cy + radiusY) - top;
    const bins = new Float32Array(4 * w * h);
    for (let j = 0; j < size; j++) {
      const y = Math.floor(cy + radiusY * ((2*j+1)/size - 1)) - top;
      for (let i = 0; i < size; i++) {
        const x = Math.floor(cx + radius * ((2*i+1)/size - 1)) - left;
        const a = (y*w + x) * 4, b = (j*size + i) * 4;
        for (let k = 0; k < 3; k++) bins[a+k] += sample.data[b+k] * sample.data[b+3];
        bins[a+3] += sample.data[b+3];
      }
    }
    for (let i = 0; i < w*h; i++) {
      const a = i*4, b = ((top + Math.floor(i/w)) * image.width + left + i%w) * 4;
      if (!bins[a+3]) continue;
      for (let k = 0; k < 3; k++) image.data[b+k] = bins[a+k] / bins[a+3];
      image.data[b+3] = bins[a+3] * (4 * radius * radiusY) / (size * size);
    }
  }

  function paint(card, refine = false) {
    const {view, body, canvas, ctx, report, quick} = card;
    if (!report || page.hidden || (skyOpen && card !== skyCard)) return;
    const lens = camera(card);
    const {width, height} = card.disc.getBoundingClientRect();
    if (!width || !height) return;
    const unit = Math.min(width, height) * card.unit;
    const radius = PlanetGeo.globeRadius(lens);
    const {x, y} = lens.diskCenter;
    // Expand into the margins only when panning or zooming needs it.
    const offset = Math.max(Math.abs(x), Math.abs(y));
    const extent = Math.ceil(2 * unit * (radius + offset) + 2);
    // A sub-arcminute planet needs only a small patch of the comparison
    // window. Its on-screen position and scale still use the full viewport.
    const span = angular() ? extent : Math.max(Math.min(width, height), extent);
    canvas.style.setProperty('--span', span + 'px');
    const dpr = Math.min(2, devicePixelRatio || 1);
    const diameter = 2 * radius * unit * dpr;
    let image = quick;
    if (refine) {
      const pixels = side => Math.max(1, Math.min(1024, Math.round(dpr * Math.min(side, span))));
      const w = pixels(width), h = pixels(height);
      if (card.sharp?.width !== w || card.sharp.height !== h) card.sharp = ctx.createImageData(w, h);
      image = card.sharp;
      // Start with just two tiles. After settling, prefer finer textures for
      // large/high-DPI discs. Only the Moon needs a second refinement here.
      const needsDetail = angular() || view.zoom >= 2 || diameter > 550;
      const wanted = body === 'moon' && diameter > 900 ? 2 : 1;
      const level = card.detail ? 2 : 1;
      if (needsDetail && diameter > 1024 / Math.PI && report.surface?.data &&
          level <= Math.min(wanted, report.data.max_tile_zoom ?? wanted) && (card.requestedLevel || 0) < level) {
        card.requestedLevel = level;
        loadSurface(body, level, report.surface.basemap).then(surface => {
          card.detail = surface;
          if (!card.frame && !card.pointers.size && card.image === card.sharp) paint(card, true);
        }).catch(() => {}); // Small offline packs can lack the optional zoom level.
      }
    }
    card.image = image;
    if (canvas.width !== image.width) canvas.width = image.width;
    if (canvas.height !== image.height) canvas.height = image.height;
    const sx = unit * canvas.width / Math.min(width, span);
    const sy = unit * canvas.height / Math.min(height, span);
    canvas.dataset.diameter = (2 * radius * unit).toFixed(4);
    card.reticle.hidden = !angular() || radius * unit > 6;
    if (!card.reticle.hidden) {
      card.reticle.style.left = width / 2 + x * unit + 'px';
      card.reticle.style.top = height / 2 + y * unit + 'px';
    }
    image.data.fill(0);
    const settings = {
      ...phaseSettings(body, report.surface, report.data.sun),
      planet: body, surface: card.detail || report.surface || plain,
      basis: lens.observationBasis,
      sun: report.data.sun, cx: canvas.width / 2 + x * sx, cy: canvas.height / 2 + y * sy,
      radius: radius * sx, radiusY: radius * sy, brightness: view.brightness,
      darkside: planets[body].darkside ? view.darkside : 0,
    };
    if (angular() && Math.max(settings.radius, settings.radiusY) < 6) paintSmall(card, image, settings);
    else O.paint(image, settings);
    ctx.putImageData(image, 0, 0);
    // Refinement changes only raster samples. Preserve focus and pointer
    // targets on the existing HTML labels.
    if (refine) return;
    O.pointToSun(card.arrow, lens.observationBasis, report.data.sun);
    if (view.labels && card.catalogue) drawLabels(card, lens, width, height, unit);
    showPoint(card);
  }

  function showPoint(card) {
    const p = card.point;
    const ground = p && card.report && PlanetGeo.unproject(camera(card), p.x, p.y);
    card.coords.textContent = ground ? PlanetGeo.formatCoord(ground.lon, ground.lat) : '';
  }

  async function setLabels(card, enabled) {
    const button = card.root.querySelector('[data-action=labels]');
    card.view.labels = enabled;
    button.setAttribute('aria-pressed', String(enabled));
    button.setAttribute('aria-label', '地貌标注');
    button.removeAttribute('aria-busy');
    button.removeAttribute('title');
    if (!enabled) {
      card.labelsRequest?.abort();
      card.labelsRequest = null;
      card.labels.replaceChildren();
      card.hits = [];
      showFeature(card, null);
      return;
    }
    if (card.catalogue) return redraw(card);
    const controller = new AbortController();
    card.labelsRequest = controller;
    button.setAttribute('aria-busy', 'true');
    try {
      const response = await fetch(api('features?preview=1', card.body), {signal: controller.signal});
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok || !data.features?.length) throw new Error(data.error || '没有可用的地貌标注');
      card.catalogue = data;
      card.byId = new Map(data.features.map(f => [f.id, f]));
      redraw(card);
    } catch (error) {
      if (controller.signal.aborted) return;
      card.view.labels = false;
      button.setAttribute('aria-label', '重试标注');
      button.setAttribute('aria-pressed', 'false');
      button.title = error.message;
    } finally {
      if (controller === card.labelsRequest) {
        card.labelsRequest = null;
        button.removeAttribute('aria-busy');
      }
    }
  }

  function showFeature(card, id) {
    const f = card.byId?.get(id);
    card.selected = f?.id;
    card.info.hidden = !f;
    if (f) {
      card.info.classList.toggle('above', !!card.hits.find(hit => hit.id === id)?.lower);
      const names = [...new Set([f.name_zh, f.name_en].filter(Boolean))];
      card.info.querySelector('strong').textContent = names.join(' · ');
      const [type, position] = card.info.querySelectorAll('div');
      type.textContent = [card.catalogue.classes[f.class],
        f.diameter_km > 0 ? '直径 / 长度 ' + f.diameter_km + ' km' : ''].filter(Boolean).join(' · ');
      position.textContent = PlanetGeo.formatCoord(f.lon, f.lat);
    }
    for (const item of card.labels.children) item.setAttribute('aria-pressed', String(item.dataset.feature === id));
    updateLink(card);
  }

  function drawLabels(card, lens, width, height, unit) {
    const L = PlanetLabels;
    const frame = {left: 4, top: 3, right: width - 4, bottom: height - 4};
    const disc = card.disc.getBoundingClientRect();
    const occupied = [];
    for (const control of card.obstacles) {
      const box = control.getBoundingClientRect();
      if (box.width) occupied.push({x: box.left - disc.left, y: box.top - disc.top, w: box.width, h: box.height});
    }
    const budget = Math.min(24, Math.max(5, Math.floor(width * height / 8700)));
    const nodes = document.createDocumentFragment();
    card.ctx.font = '12px system-ui, sans-serif';
    card.hits = [];
    // Only the small catalogue is scanned, in prominence order. Coordinates
    // share the disc projection, including the user's pan and reflections.
    for (const f of card.catalogue.features) {
      const anchor = f.label_center || f;
      const point = PlanetGeo.project(lens, anchor.lon, anchor.lat, Infinity);
      if (point.depth < .1) continue;
      const x = width / 2 + point.x * unit, y = height / 2 + point.y * unit;
      if (x < 5 || x > width - 5 || y < 5 || y > height - 5) continue;
      if (occupied.some(b => x > b.x - 6 && x < b.x + b.w + 6 && y > b.y - 6 && y < b.y + b.h + 6)) continue;
      const name = card.body === 'moon' && f.class === 'crater' && f.name_zh
        ? L.craterName(f.name_zh, f.name_en, false) : f.name_zh || f.name_en;
      const w = Math.ceil(card.ctx.measureText(name).width) + 6;
      const match = L.choose(L.positions({x, y}, w, 18, false), occupied, frame, true);
      if (!match) continue;
      occupied.push(match.box, {x: x - 4, y: y - 4, w: 8, h: 8});
      const label = document.createElement('button');
      label.type = 'button';
      label.dataset.feature = f.id;
      label.textContent = name;
      label.setAttribute('aria-pressed', String(f.id === card.selected));
      label.style.left = match.box.x + 'px';
      label.style.top = match.box.y + 'px';
      label.style.width = w + 'px';
      label.style.setProperty('--dot-x', (x - match.box.x) + 'px');
      label.style.setProperty('--dot-y', (y - match.box.y) + 'px');
      nodes.append(label);
      const lower = y > height / 2;
      card.hits.push({x, y, lower, id: f.id});
      if (card.selected === f.id) card.info.classList.toggle('above', lower);
      if (card.hits.length >= budget) break;
    }
    card.labels.replaceChildren(nodes);
  }

  function settle(card) {
    clearTimeout(card.refineTimer);
    card.refineTimer = setTimeout(() => {
      if (!card.frame && !card.pointers.size) paint(card, true);
    }, 160);
  }

  function redraw(card) {
    if (card.frame) return;
    card.frame = requestAnimationFrame(() => {
      card.frame = 0;
      if (page.hidden || (skyOpen && card !== skyCard)) return;
      const z = angular() ? comparisonZoom : card.view.zoom;
      card.root.querySelector('.phase-zoom output').value = z.toFixed(z >= 100 ? 0 : 2) + '×';
      updateLink(card);
      paint(card);
      settle(card);
    });
  }

  function syncCompass(card) {
    card.select.options[0].textContent = card.skyView ? '跟随两侧朝向' : '跟随默认朝向';
    card.select.value = (card.skyView || card.view).orientation;
    card.select.parentElement.dataset.hint = '朝向 · ' + card.select.selectedOptions[0].textContent;
  }
  function syncControls(card) {
    const {root, view} = card;
    syncCompass(card);
    root.querySelector('[data-action=labels]').setAttribute('aria-pressed', String(view.labels));
    for (const slider of root.querySelectorAll('[data-slider]')) {
      const key = slider.dataset.slider;
      const value = view[key];
      slider.value = value;
      slider.nextElementSibling.value = Number((value * 100).toFixed(1)) + '%';
      const button = slider.parentElement.previousElementSibling;
      button.dataset.hint = button.getAttribute('aria-label') + ' · ' + slider.nextElementSibling.value;
      const preset = defaults[card.body];
      button.classList.toggle('changed', value !== (key === 'brightness' ? preset.tone.brightness : preset.darkside));
      paintRange(slider);
    }
    for (const button of root.querySelectorAll('[data-mirror]')) {
      button.setAttribute('aria-pressed', String(view.mirror === button.dataset.mirror));
    }
  }

  function resetView(card) {
    card.point = null;
    if (angular()) resetComparison();
    const preset = defaults[card.body];
    Object.assign(card.view, home, {brightness: preset.tone.brightness, mirror: '', darkside: preset.darkside});
    (card.skyView || card.view).orientation = '';
    setLabels(card, false);
    syncControls(card);
    redraw(card);
  }

  function bindControls(card) {
    const {body, root, canvas, disc, pointers, view} = card;
    card.select.addEventListener('change', () => {
      (card.skyView || view).orientation = card.select.value;
      syncCompass(card);
      redraw(card);
    });
    const zoom = (factor, x = 0, y = 0) => {
      if (angular()) return compareZoom(factor, card, x, y);
      O.zoomPhase(body, view, view.zoom * factor, x, y);
      redraw(card);
    };
    card.link.addEventListener('click', event => {
      if (!card.link.hasAttribute('href') || event.button || event.ctrlKey || event.metaKey ||
          event.altKey || event.shiftKey) return;
      event.preventDefault();
      updateLink(card);
      navigate(pages ? pages.target(card.link) : card.link.getAttribute('href'));
    });
    root.addEventListener('click', e => {
      const button = e.target.closest('button');
      if (!button) return;
      const {action, mirror, feature} = button.dataset;
      if (button.dataset.adjust) toggleAdjustment(button);
      else if (action === 'expand') expandCard(root.classList.contains('expanded') ? null : card);
      else if (action === 'fit' && card.report) {
        card.offset = {x: 0, y: 0};
        compareZoom(1 / pose(card).zoom, card, 0, 0);
      } else if (action === 'reset') resetView(card);
      else if (action === 'labels') setLabels(card, !view.labels);
      else if (action === 'close') showFeature(card, null);
      else if (feature) showFeature(card, feature);
      else if (mirror) {
        view.mirror = view.mirror === mirror ? '' : mirror;
        syncControls(card);
        redraw(card);
      } else if (action === 'in' || action === 'out') zoom(action === 'in' ? 1.25 : .8);
    });
    root.addEventListener('input', e => {
      const key = e.target.dataset.slider;
      if (key) {
        view[key] = e.target.valueAsNumber;
        syncControls(card);
        redraw(card);
      }
    });
    root.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !activeAdjustment && !card.info.hidden) {
        showFeature(card, null);
        canvas.focus({preventScroll: true});
        e.preventDefault();
      }
    });
    canvas.addEventListener('keydown', e => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const offsets = {ArrowLeft: [.06, 0], ArrowRight: [-.06, 0], ArrowUp: [0, .06], ArrowDown: [0, -.06]};
      if (e.key === 'Home') resetView(card);
      else if (e.key === '+' || e.key === '=') zoom(1.25);
      else if (e.key === '-') zoom(.8);
      else if (offsets[e.key]) {
        const [dx, dy] = offsets[e.key];
        pan(card, dx, dy);
        redraw(card);
      } else return;
      e.preventDefault();
    });

    const point = e => {
      const r = disc.getBoundingClientRect();
      const unit = Math.min(r.width, r.height) * card.unit;
      return {x: (e.clientX - r.left - r.width / 2) / unit, y: (e.clientY - r.top - r.height / 2) / unit};
    };
    disc.addEventListener('wheel', e => {
      if (!card.report || !e.deltaY || e.metaKey) return;
      e.preventDefault();
      const p = card.point = point(e);
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 288 : 1);
      zoom(Math.exp(-Math.max(-360, Math.min(360, delta)) * .0016), p.x, p.y);
    }, {passive: false});
    disc.addEventListener('dblclick', () => {
      if (angular()) return resetComparison();
      Object.assign(view, home);
      redraw(card);
    });
    canvas.addEventListener('blur', () => canvas.removeAttribute('data-pointer-focus'));
    disc.addEventListener('pointerdown', e => {
      if (e.button || !card.report || pointers.size >= 2) return;
      e.preventDefault();
      // Explicit focus keeps the arrow/zoom shortcuts working after a drag.
      // Browsers may match :focus-visible even for this pointer-driven focus.
      canvas.setAttribute('data-pointer-focus', '');
      canvas.focus({preventScroll: true});
      disc.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, point(e));
      card.tap = pointers.size === 1 ? {x: e.clientX, y: e.clientY, id: e.target.closest('[data-feature]')?.dataset.feature} : null;
      card.point = pointers.size === 1 ? pointers.get(e.pointerId) : null;
      showPoint(card);
    });
    const gesture = () => {
      const [a, b] = pointers.values();
      return b ? {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2,
        span: Math.max(.03, Math.hypot(a.x - b.x, a.y - b.y))} : a;
    };
    disc.addEventListener('pointermove', e => {
      if (!pointers.has(e.pointerId)) {
        if (!pointers.size && e.pointerType === 'mouse') {
          card.point = point(e);
          showPoint(card);
        }
        return;
      }
      if (card.tap && Math.hypot(e.clientX - card.tap.x, e.clientY - card.tap.y) > 5) card.tap = null;
      const prev = gesture();
      pointers.set(e.pointerId, point(e));
      const next = gesture();
      if (next.span) zoom(next.span / prev.span, prev.x, prev.y);
      pan(card, next.x - prev.x, next.y - prev.y);
      card.point = next.span ? null : next;
      redraw(card);
    });
    disc.addEventListener('pointerup', e => {
      if (!pointers.has(e.pointerId) || !card.tap || !view.labels) return;
      const r = disc.getBoundingClientRect();
      const hit = card.hits?.find(h => Math.hypot(e.clientX - r.left - h.x, e.clientY - r.top - h.y) <= 10);
      showFeature(card, card.tap.id || hit?.id);
      card.tap = null;
    });
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      disc.addEventListener(event, e => {
        if (pointers.delete(e.pointerId) && !pointers.size) settle(card);
      });
    }
    disc.addEventListener('pointerleave', e => {
      if (!pointers.size && e.pointerType === 'mouse') {
        card.point = null;
        showPoint(card);
      }
    });
  }

  function updateLink(card) {
    const {body, view, tab, link} = card;
    if (tab.hasAttribute('aria-disabled')) return;
    const dest = new URLSearchParams(sharedParams);
    dest.set('p', 'observe');
    const planet = planets[body];
    const preset = defaults[body];
    dest.set('layer', planet.layer);
    dest.set('base', preset.base ? '1' : '0');
    dest.set('texture', preset.texture ? '1' : '0');
    dest.set('basemap', card.report?.surface?.basemap || preset.basemap);
    if (preset.relief) {
      dest.set('palette', preset.palette);
      dest.set('reverse', preset.reverse ? '1' : '0');
      dest.set('escale', preset.scale);
    }
    const mode = cardOrientation(card);
    // A sky projection has no equivalent on a full map. Keep that map's
    // original preview direction unless the user chose a standard.
    dest.set('orientation', mode === 'projection' ? view.orientation || orientation.value : mode);
    dest.delete('sun-arrow');
    if (card.selected) dest.set('sel', card.selected);
    const lens = pose(card);
    const z = angular() ? O.phaseZoom(body, Math.max(1, lens.zoom)) : lens.zoom;
    const ratio = lens.zoom ? z / lens.zoom : 1;
    dest.set('oz', z.toFixed(3));
    dest.set('ox', (lens.x * ratio).toFixed(4));
    dest.set('oy', (lens.y * ratio).toFixed(4));
    for (const [key, value] of Object.entries(preset.tone)) dest.set(key, String(value));
    dest.set('brightness', String(view.brightness));
    dest.set('dark', String(view.darkside));
    if (view.mirror) dest.set('mirror', view.mirror);
    else dest.delete('mirror');
    if (card.report && !card.root.hasAttribute('aria-busy')) setLink(link,'/' + body + '#' + dest);
    else link.removeAttribute('href');
    if ((pages ? '/' + body : tab.pathname) === previousMap?.pathname) {
      // The former map tab always returns to its own camera.
      const original = new URLSearchParams(previousMap.hash.slice(1));
      for (const [key, value] of sharedParams) {
        if (!['dark', 'mirror', 'orientation'].includes(key)) original.set(key, value);
      }
      setLink(tab,'/' + body + '#' + original);
    } else setLink(tab,'/' + body + '#' + dest);
  }

  function links(common) {
    sharedParams = common;
    // The main entry always opens phases. Explicit sky links and browser
    // history can still restore a particular sky view.
    setLink($('preview-entry'),'/preview#' + params(common, false));
    for (const card of cards.values()) updateLink(card);
  }

  function showReport(card, report) {
    const {root, body} = card;
    card.report = report;
    const {data, surface} = report;
    if (body === 'moon' && moonDiameter !== data.angular_diameter_arcsec) {
      moonDiameter = data.angular_diameter_arcsec;
      if (angular()) redrawAll();
    }
    root.removeAttribute('aria-busy');
    const [percent, magnitude, diameter, elongation, altitude, azimuth] = card.stats.querySelectorAll('dd');
    percent.textContent = (data.illuminated * 100).toFixed(1) + '%';
    magnitude.textContent = Number.isFinite(data.magnitude) ? data.magnitude.toFixed(2) : '—';
    elongation.textContent = Number.isFinite(data.elongation_deg) ? data.elongation_deg.toFixed(1) + '°' : '—';
    diameter.textContent = body === 'moon' ? (data.angular_diameter_arcsec / 60).toFixed(2) + '′'
      : data.angular_diameter_arcsec.toFixed(2) + '″';
    altitude.textContent = data.altitude_deg.toFixed(1) + '°';
    altitude.classList.toggle('below-horizon', data.altitude_deg < 0);
    azimuth.textContent = data.azimuth_deg.toFixed(1) + '°';
    card.status.textContent =
      !surface ? '无底图 · 仅示相位' : data.altitude_deg < 0 ? '地平线下' : '地平线上';
    updateLink(card);
    paint(card);
    settle(card);
  }

  function reset(card, message) {
    card.report = card.point = null;
    card.arrow.hidden = true;
    card.reticle.hidden = true;
    card.labels.replaceChildren();
    card.info.hidden = true;
    card.selected = null;
    card.root.removeAttribute('aria-busy');
    card.ctx.clearRect(0, 0, card.canvas.width, card.canvas.height);
    for (const value of card.stats.querySelectorAll('dd')) value.textContent = '—';
    card.coords.textContent = '';
    card.status.textContent = message;
    card.link.removeAttribute('href');
  }

  function cancel() {
    activeRequest?.abort();
    activeRequest = null;
  }

  function refresh(params, error) {
    cancel();
    lastParams = new URLSearchParams(params);
    lastError = error;
    activeRequest = new AbortController();
    const {signal} = activeRequest;
    if (skyOpen) return sky.refresh(lastParams, error, signal);
    if (error) {
      for (const card of cards.values()) reset(card, '等待有效的观测信息');
      return;
    }
    params = new URLSearchParams(params);
    const cached = sky.cached(params);
    params.set('preview', '1');
    const key = params.toString();
    for (const [body, card] of cards) {
      const last = card.report;
      if (last?.key === key && last.surface) {
        showReport(card, last);
        continue;
      }
      card.root.setAttribute('aria-busy', 'true');
      card.link.removeAttribute('href');
      card.status.textContent = '计算中…';
      const fetchReport = () => fetch(api('ephemeris?' + params, body), {signal}).then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || '星历不可用');
        return data;
      });
      const report = cached?.[body] || fetchReport();
      Promise.all([report, texture(body)]).then(([data, surface]) => {
        if (!signal.aborted) showReport(card, {key, data, surface});
      }).catch(err => {
        if (!signal.aborted) reset(card, err.message || '未能载入预览');
      });
    }
  }

  function open(back, direction, {mirror, darkside}, params) {
    cancel();
    if (page.hidden) {
      folded = controls.hidden;
      $('preview-controls').append(controls);
      controls.hidden = false;
      $('preview-controls').hidden = false;
      for (const tab of tabs) tab.removeAttribute('aria-current');
      page.hidden = false;
      placeNavigation();
      document.body.classList.add('previewing');
    }
    switchTab(params.get('sky') === '1', params);
    setScale(params.get('size'));
    $('preview-entry').setAttribute('aria-current', 'page');
    previousMap = back ? new URL(back, location.href) : null;
    orientation.value = direction;
    for (const card of cards.values()) {
      // A setting transferred to one full map must not affect its neighbours
      // when the user comes back to the preview tab.
      card.view.mirror ??= mirror;
      const inheritDark = previousMap ? previousMap.pathname === '/' + card.body : card.body === 'moon' && params.has('dark');
      card.view.darkside ??= inheritDark ? darkside : defaults[card.body].darkside;
      syncControls(card);
    }
  }

  function close() {
    if (page.hidden) return;
    closeAdjustment();
    index.hidden = true;
    cancel();
    skyOpen = false;
    sky.show(false);
    for (const card of cards.values()) {
      clearTimeout(card.refineTimer);
      card.report = card.point = null;
      card.pointers.clear();
      card.coords.textContent = '';
    }
    $('map-window-observer').append(controls);
    controls.hidden = folded;
    page.hidden = true;
    placeNavigation();
    $('preview-controls').hidden = true;
    $('preview-entry').removeAttribute('aria-current');
    for (const tab of tabs) if (tab.hasAttribute('href')) setLink(tab,'/' + tab.dataset.planet);
    document.body.classList.remove('previewing');
  }

  return {open, close, cancel, refresh, links, params, get active() { return !page.hidden; }};
};
