/* Shared map, annotation controls and four camera modes for Planets. */
(function () {
  'use strict';

  const G = window.PlanetGeo;
  const O = window.PlanetObservation;
  const L = window.PlanetLabels;
  const PLANETS = {
    moon: { name: '月球', radiusKm: 1737.4, darkside: true, layer: 'optical', basemap: 'color' },
    mercury: { name: '水星', radiusKm: 2439.4, darkside: true, dark: 0, layer: 'optical', basemap: 'color' },
    venus: { name: '金星', radiusKm: 6051.8, darkside: true, layer: 'elevation-phase', basemap: 'color',
      dark: .2, tone: {brightness: 1.2, contrast: 1.2} },
    mars: { name: '火星', radiusKm: 3396.19, darkside: false, layer: 'optical', basemap: 'synthetic' },
  };
  const moon = Object.freeze({enabled: !document.documentElement.hasAttribute('data-moon-preview'),
    phase: '/api/moon/phase', map: '/api/moon/map'});
  const bilingual = () => state.planet === 'mars' || state.planet === 'moon';
  const lunarNorthUp = () => state.planet === 'moon' && $('moon-globe-motion').value === 'north';
  const globeZoom = value => state.planet === 'moon' ? clamp(value, .45, 512) : clamp(value, .6, 40);
  const MODES = ['equirect', 'mercator', 'globe', 'observe'];
  const OBSERVATION_LAYERS = {
    optical: [true, false], 'elevation-phase': [true, true], elevation: [false, true], texture: [false, false],
  };
  const ELEVATION_PALETTES = ['terrain', 'gray', 'thermal', 'viridis', 'cividis', 'coolwarm'];
  const DEFAULT_ORIENTATION = 'planet-north';
  const DEFAULT_DARKSIDE = 0.1;
  const DEFAULT_PROJECTION = 'observe';
  const DEFAULT_ELEVATION_STYLE = { palette: 'gray', reverse: true, scale: 'linear' };
  const originalTone = {brightness: 1, contrast: 1, bias: 0, saturation: 1, warmth: 0};
  function displayDefaults(body, projection = DEFAULT_PROJECTION) {
    const preset = PLANETS[body];
    const relief = projection === 'observe' && preset.layer === 'elevation-phase';
    return {
      basemap: preset.basemap, base: !relief && body !== 'mars', texture: !relief,
      relief, ...DEFAULT_ELEVATION_STYLE, darkside: preset.dark ?? DEFAULT_DARKSIDE,
      tone: {...originalTone, ...preset.tone},
    };
  }
  const emptySource = () => ({ key: '', pixels: null, bounds: null, pending: null, error: '' });
  const $ = (id) => document.getElementById(id);
  const desktop = window.planetsDesktop;
  const pages = desktop?.pages;
  if (desktop) document.documentElement.dataset.desktop = '';
  let labelScale = 1;
  const TILE = G.TILE_SIZE;
  const DISPLAY_MAX_ZOOM = 8;
  const MIN_ZOOM = -2;
  const R2D = 180 / Math.PI;
  /* Classes that are meaningful without a diameter.  Albedo features are
     regions the IAU defines by a centre, not by a size; the size filter must
     not hide them once the reader turns their switch on. */
  const POINT_CLASSES = new Set(['albedo']);
  const REGION_KINDS = new Set(['terra', 'regio', 'planitia', 'planum', 'vastitas', 'tessera', 'mare', 'chaos',
    'oceanus', 'lacus', 'sinus', 'palus']);
  const NAME_OPTIONS = { wrapNames: 'label-wrap', follow: 'label-follow',
    spreadNames: 'label-spread', fullSelected: 'label-full-selected' };
  const LINE_KINDS = new Set(['chasma', 'catena', 'dorsum', 'fossa', 'linea', 'rupes', 'vallis', 'rima']);
  const DEFAULT_DENSITY = 0.5;
  const MAX_DENSITY = 4;
  const lunarChecks = ['satellites', 'label-crater-suffix', 'label-region', 'label-round-outline'];
  const densityMax = () => state.planet === 'moon' ? 1.5 : MAX_DENSITY;

  const canvas = $('map-canvas');
  const stage = $('map-stage');
  const ctx = canvas.getContext('2d', { alpha: false });
  const hasCanvasFilters = 'filter' in ctx;
  let lunarRenderer;

  const state = {
    planet: 'mars',
    planetGeneration: 0,
    observation: {
      report: null, reportKey: '', request: null, zoom: 1, x: 0, y: 0, phase: true,
      orientation: DEFAULT_ORIENTATION, mirror: '', darkside: DEFAULT_DARKSIDE, nightLabels: false, sunArrow: true, earthshine: true,
    },
    elevation: {
      enabled: false, resolution: 'high', fill: true,
      ...DEFAULT_ELEVATION_STYLE, offset: 0, contrast: 1,
      rangeMode: 'global', manualRange: null, viewRange: null,
      dem: null, demRequest: null, demBounds: null, demError: '',
    },
    health: null,
    healthRequest: null,
    featuresRequest: null,
    featureError: '',
    pendingSelection: null,
    pendingFly: null,
    features: [],
    detachedOutlines: new Set(),
    classes: [],
    featureById: new Map(),
    active: new Set(),
    labels: true,
    language: 'zh',
    density: DEFAULT_DENSITY,
    autoDensity: true,
    tagHits: [],
    sourcesOpen: false,
    scaleBar: { x: null, y: null, w: 130, h: 28, visible: true },
    fullscreen: false,
    manualMarks: [], manualLayout: [], manualSeq: 0, selectedMark: null,
    markerStroke: '#030509', markerStrokeWidth: 0.6,
    emphasis: new Set(), labelShift: new Map(),
    flight: 0,
    base: true, texture: true, lighting: false, lowSun: false, direction: 'W',
    contrast: 1, bias: 0,
    graticuleSpacing: 0,
    font: 0,
    classColour: true,
    textColor: '#eef2ff',
    textStroke: '#030509',
    strokeWidth: 1.2,
    bold: false,
    outlines: true,
    rings: false,
    nameFormat: 'smart',
    wrapNames: true,
    spreadNames: true,
    fullSelected: true,
    follow: true,
    avoid: true,
    projection: DEFAULT_PROJECTION,
    zoom: 0,
    centerLon: 0,
    centerLat: 0,
    globe: { lon: 0, lat: 0, roll: 0, zoom: 1 },
    width: 1,
    height: 1,
    dpr: 1,
    brightness: 1, saturation: 1, warmth: 0, basemap: 'color',
    marks: { poles: true, equator: true, meridian: true, graticule: true },
    tiles: new Map(),
    tileFailed: new Set(),
    tileLoading: new Map(),
    source: emptySource(),
    detailSource: emptySource(),
    projected: { key: '', canvas: null },
    selected: null,
    searchTarget: null,
    origin: 'topo',
    hover: null,
    labelHits: [],
    drag: null,
    pointers: new Map(),
    pinch: null,
    pointer: null,
    featureElevations: new Map(),
    pointRequest: null,
    elevationTimer: null,
    ephemerisTimer: null,
    hashTimer: null,
    interacting: false,
    renderQueued: false,
    fitted: false,
    suppressHash: false,
    lastCoords: '',
    changingSource: false,
  };

  /* ── small helpers ──────────────────────────────────────────────────── */

  function clamp(value, low, high) {
    return Math.min(high, Math.max(low, value));
  }

  function formatNumber(value, digits) {
    if (!Number.isFinite(Number(value))) return '—';
    return Number(value).toLocaleString('zh-CN', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }

  function formatResolution(metres) {
    if (!Number.isFinite(metres)) return '—';
    return metres >= 1000 ? `${formatNumber(metres / 1000, 2)} km/px` : `${formatNumber(metres, 0)} m/px`;
  }

  function setChoice(id, value) {
    for (const button of $(id).querySelectorAll('button[data-value]')) {
      button.setAttribute('aria-pressed', String(button.dataset.value === value));
    }
  }

  function bindChoice(id, choose) {
    $(id).addEventListener('click', (event) => {
      const button = event.target.closest('button[data-value]');
      if (button) choose(button.dataset.value);
    });
  }

  const marksByPlanet = new Map();
  const cartographicMarks = state.marks;
  const phaseMarks = {};
  let syncMarkControls;
  let toolPointer = null;
  let searchIndex = -1;
  const workspace = window.createMapWorkspace({
    $, state, clamp, render: requestRender, resizeCanvas: resize, setStatus,
    isMeasuring: () => tools.measure.on, dismissSearch, resetCursor: () => updateCursor(null),
  });
  const tools = window.createMapTools({
    $, state, view, stage, ctx, api, render: requestRender, selectFeature, setStatus,
    setRightTab: setTab, setMapDisclosure: workspace.setMapDisclosure, savePNG, scheduleHash,
  });
  if (!moon.enabled) {
    const entry = $('moon-entry');
    entry.removeAttribute('href');
    entry.setAttribute('aria-disabled', 'true');
    entry.title = pages?.moonHint || '总览可查看月相。把 PlanetPhase-moon-map.zip 放入程序旁的 Data 文件夹，重启即可打开完整月图。';
  }
  const preview = window.createPhasePreview({$, planets: PLANETS, displayDefaults, api, basisFor, navigate,
    writeHash, paintRange: workspace.paintRange});
  const featureTags = window.createFeatureTags({$, state, render: requestRender, locate: selectFeature,
    label: featureSearchName, selection: updateSelectionPanel, setStatus});

  function stopFlight() {
    clearTimeout(state.wheelTimer);
    state.flight++;
    state.pendingFly = null;
    if (state.source.failedKey) state.source.failedKey = null;
    if (state.detailSource.failedKey) state.detailSource.failedKey = null;
    if (!state.drag) state.interacting = false;
  }

  function dismissSearch() {
    $('search-results').hidden = true;
    searchIndex = -1;
  }

  function closeMapOverlays() {
    closeEarthshine();
    featureTags.close();
    workspace.setMapDisclosure($('map-label-options-toggle'), false);
    workspace.setMapDisclosure($('measure-options'), false);
    dismissSearch();
    updateCursor(null);
  }

  function bindSearch() {
    const field = $('search-input'), list = $('search-results');
    let composing = false;
    field.addEventListener('compositionstart', () => { composing = true; });
    field.addEventListener('compositionend', () => { composing = false; showSearchResults(field.value); });
    field.addEventListener('input', () => { if (!composing) showSearchResults(field.value); });
    field.addEventListener('focus', () => showSearchResults(field.value));
    $('search-form').addEventListener('keydown', event => {
      if (composing || event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        field.focus();
        dismissSearch();
      }
      if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      if (list.hidden) showSearchResults(field.value);
      const results = list.querySelectorAll('button');
      if (!results.length) return;
      event.preventDefault();
      const up = event.key === 'ArrowUp';
      searchIndex = searchIndex < 0 ? (up ? results.length - 1 : 0)
        : (searchIndex + (up ? -1 : 1) + results.length) % results.length;
      results.forEach((button, i) => button.classList.toggle('current', i === searchIndex));
      results[searchIndex].scrollIntoView({block: 'nearest'});
    });
    $('search-form').addEventListener('submit', event => {
      event.preventDefault();
      if (composing || !field.value.trim()) return;
      if (list.hidden) showSearchResults(field.value);
      list.querySelectorAll('button')[Math.max(0, searchIndex)]?.click();
    });
    document.addEventListener('pointerdown', event => {
      if (!$('search-form').contains(event.target)) dismissSearch();
    });
  }

  function lunarPhase() {
    return state.planet === 'moon' && observing() && state.observation.phase;
  }

  // The continuous SLDEM atlas is already shaded. Simulated lighting
  // always uses the unshaded global albedo mosaic and the DEM.
  let lunarMap = 'lunar';
  function illuminatedMoon() {
    return state.planet === 'moon' && (lunarPhase() || surfaceMode().terrain);
  }

  function darkGain() {
    return state.planet === 'moon' && !state.observation.earthshine ? 0 : state.observation.darkside;
  }

  function normalizeLayers() {
    if (state.planet === 'moon' && state.health?.textures.lunar) {
      selectBasemap(illuminatedMoon() ? 'color' : lunarMap);
    }
    // A lunar phase always needs albedo. Legacy texture=0 links must not
    // bring back the untextured grey DEM in any projection.
    if (lunarPhase()) {
      state.elevation.enabled = false;
      state.base = true;
    }
    if (state.elevation.enabled) state.base = state.texture = false;
    else if (state.base) state.texture = true;
  }

  function syncDisplay() {
    const phase = observing() && state.observation.phase;
    const relief = state.elevation.enabled;
    const cloud = phase && state.planet === 'venus' && !relief;
    $('light-on').closest('label').hidden = observing();
    $('low-sun-static').closest('label').hidden = phase;
    for (const [id, key] of Object.entries(displayChecks)) {
      const node = $(id);
      node.checked = state[key];
      node.disabled = (id === 'light-on' && state.lowSun) || (id === 'base-on' && lunarPhase()) ||
        (id === 'surface-texture' && (state.base || cloud)) || (id === 'low-sun-static' && phase);
      node.closest('label').dataset.on = String(node.checked && (!node.disabled || key === 'texture' || key === 'base'));
    }
    const showTexture = cloud ? state.basemap === 'synthetic' : state.texture && !relief;
    $('texture-row').hidden = illuminatedMoon() || !(cloud || showTexture) || !Object.keys(state.health?.textures || {}).length;
    $('saturation-row').hidden = $('warmth-row').hidden = $('tone-actions').hidden = !showTexture;
    $('low-sun-direction-row').hidden = phase;
    $('low-sun-direction').disabled = phase || !state.lowSun;
    $('low-sun-direction').value = state.direction;
    for (const [id, key] of Object.entries(toneFields)) {
      $(id).value = state[key];
      $(id + '-value').value = ['brightness', 'saturation'].includes(key)
        ? Math.round(state[key] * 100) + '%' : key === 'warmth' ? String(state[key]) : state[key].toFixed(2);
      workspace.paintRange($(id));
    }
  }

  const displayChecks = {'light-on': 'lighting', 'base-on': 'base', 'surface-texture': 'texture', 'low-sun-static': 'lowSun'};
  const toneFields = {'base-brightness': 'brightness', 'map-contrast': 'contrast', 'shadow-bias': 'bias',
    'map-saturation': 'saturation', 'map-warmth': 'warmth'};
  const toneMemory = new Map();
  const displayMemory = new Map();

  function defaultTone() {
    return displayDefaults(state.planet).tone;
  }

  function rememberDisplay() {
    if (!state.planetGeneration) return;
    rememberTone();
    const {projection, basemap, lighting, base, texture, lowSun, direction} = state;
    const {phase, orientation, mirror, darkside, nightLabels, sunArrow, earthshine} = state.observation;
    const {enabled, resolution, fill, palette, reverse, scale, offset, contrast, manualRange, rangeMode} = state.elevation;
    displayMemory.set(state.planet, {
      map: {projection, basemap, lighting, base, texture, lowSun, direction},
      observation: {phase, orientation, mirror, darkside, nightLabels, sunArrow, earthshine},
      elevation: {enabled, resolution, fill, palette, reverse, scale, offset, contrast, manualRange, rangeMode},
    });
  }

  function restoreDisplay(hash) {
    const saved = displayMemory.get(state.planet);
    const projection = hash?.projection || saved?.map.projection || DEFAULT_PROJECTION;
    const {basemap, base, texture, relief, darkside} = displayDefaults(state.planet, projection);
    Object.assign(state, saved?.map || {
      basemap, base, texture, lighting: false, lowSun: false, direction: 'W',
    }, {projection});
    Object.assign(state.observation, saved?.observation || {
      phase: true, orientation: DEFAULT_ORIENTATION, mirror: '', darkside,
      nightLabels: false, sunArrow: true, earthshine: true,
    });
    Object.assign(state.elevation, saved?.elevation || {
      enabled: relief, resolution: 'high', fill: true, ...DEFAULT_ELEVATION_STYLE,
      offset: 0, contrast: 1, manualRange: null, rangeMode: 'global',
    });
    restoreTone();
  }
  const textureNames = {
    color: ['MDIS 彩色', '默认底图'], enhanced: ['MDIS 增强色', '强化色差 · 非自然色'],
    synthetic: ['地形合成', '高程与影像合成 · 模拟色'],
  };
  const syntheticSources = {
    mercury: 'MDIS 彩色 + USGS DEM',
    venus: 'Magellan 雷达 + GTDR + PDS TOPO',
    mars: 'Viking 彩色 + HRSC/MOLA',
  };

  function textureLabels(cloud) {
    if (cloud) return {
      color: ['默认云层', '浅色云顶'], synthetic: ['合成云层', '程序生成 · 非实时云图'],
    };
    if (state.planet === 'mercury') return textureNames;
    if (state.planet === 'moon') return {
      color: ['全月彩色', 'NASA SVS · 月相光照纹理'],
      lunar: ['全月晕渲', 'LunarMap Lite · 500 m'],
    };
    const color = state.planet === 'mars' ? ['Viking 彩色', '默认底图'] : ['Magellan 雷达', '雷达着色底图'];
    return {color, synthetic: textureNames.synthetic};
  }

  function cloudPreview(syntheticClouds) {
    const preview = document.createElement('canvas');
    preview.width = 84;
    preview.height = 64;
    const context = preview.getContext('2d');
    const image = context.createImageData(84, 64);
    O.paint(image, {planet: 'venus', syntheticClouds, basis: G.globeBasis(0, 0),
      sun: [1, 0, 0], brightness: 1, darkside: 0, cx: 42, cy: 32, radius: 56});
    context.putImageData(image, 0, 0);
    return preview.toDataURL();
  }

  function rememberTone() {
    toneMemory.set(state.planet + '/' + state.basemap,
      Object.fromEntries(Object.keys(originalTone).map(key => [key, state[key]])));
  }

  function restoreTone() {
    Object.assign(state, toneMemory.get(state.planet + '/' + state.basemap) || defaultTone());
  }

  function clearBasemap() {
    lunarRenderer?.clear();
    state.source = emptySource();
    state.detailSource = emptySource();
    state.projected = { key: '', canvas: null };
    for (const job of state.tileLoading.values()) cancelTile(job);
    visibleTiles.clear();
    for (const tile of state.tiles.values()) tile.close?.();
    state.tiles.clear();
    state.tileFailed.clear();
  }

  function selectBasemap(name) {
    const available = Object.hasOwn(textureLabels(false), name) &&
      (!state.health || Object.hasOwn(state.health.textures || {}, name));
    const key = available ? name : 'color';
    if (state.basemap === key) return;
    rememberTone();
    state.basemap = key;
    restoreTone();
    clearBasemap();
  }

  function bindTextures() {
    const pop = $('texture-options');
    const native = $('texture-select');
    $('texture-choice').hidden = !pop.showPopover;
    native.hidden = !!pop.showPopover;
    function choose(name) {
      pop.hidePopover?.();
      if (state.planet === 'moon' && !illuminatedMoon()) lunarMap = name;
      selectBasemap(name);
      updateDisplayControls();
      prepareSurface();
      scheduleHash();
      requestRender();
    }
    native.addEventListener('change', () => choose(native.value));
    for (const key of [...Object.keys(textureNames), 'lunar']) {
      const item = document.createElement('button');
      item.type = 'button';
      item.dataset.texture = key;
      item.innerHTML = '<img alt=""><span><span></span><small></small></span>';
      item.addEventListener('click', () => choose(key));
      pop.append(item);
      native.add(new Option('', key));
    }
    function place() {
      if (!pop.showPopover || !pop.matches(':popover-open')) return;
      const rect = $('texture-row').getBoundingClientRect();
      pop.style.width = rect.width + 'px';
      pop.style.left = clamp(rect.left, 8, innerWidth - pop.offsetWidth - 8) + 'px';
      const below = rect.bottom + 4;
      pop.style.top = Math.max(8, below + pop.offsetHeight < innerHeight - 8
        ? below : rect.top - pop.offsetHeight - 4) + 'px';
    }
    pop.addEventListener('toggle', () => {
      if (!pop.matches(':popover-open')) return;
      for (const item of pop.children) {
        const key = item.dataset.texture;
        if (item.hidden) continue;
        const thumb = item.querySelector('img');
        if (surfaceMode().cloud) thumb.src = cloudPreview(key === 'synthetic');
        else {
          const source = key === 'color' ? state.health.defaultTexture : state.health.textures[key];
          const url = source.cache.max_zoom > 0 ? tileURL(1, 3, 0, key) : tileURL(0, 1, 0, key);
          if (pages) pages.assignImage(thumb, url);
          else thumb.src = url;
        }
      }
      place();
    });
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
  }

  function bindDisplay() {
    function change(key, value) {
      state[key] = value;
      state.projected.key = '';
      if (typeof value === 'boolean') updateDisplayControls();
      else syncDisplay();
      scheduleHash();
      requestRender();
    }
    bindTextures();
    function applyTone(tone) {
      Object.assign(state, tone);
      state.projected.key = '';
      syncDisplay();
      scheduleHash();
      requestRender();
    }
    $('tone-reset').addEventListener('click', () => applyTone(defaultTone()));
    $('tone-soft').addEventListener('click', () => applyTone({
      brightness: 1.05,
      contrast: 1.1, bias: 0.02, saturation: state.basemap === 'enhanced' ? 0.25 : 0.6, warmth: 14,
    }));
    $('base-brightness-reset').addEventListener('click', () => change('brightness', defaultTone().brightness));
    for (const axis of ['h', 'v']) {
      $('disk-mirror-' + axis).addEventListener('click', () => {
        changeObservationSetting('mirror', state.observation.mirror === axis ? '' : axis);
      });
    }
    for (const [id, key] of Object.entries(displayChecks)) {
      $(id).addEventListener('change', e => {
        const checked = e.target.checked;
        if (key === 'base') state.texture = checked;
        if ((key === 'base' || key === 'texture') && checked && state.elevation.enabled) {
          state[key] = checked;
          changeElevationSetting('enabled', false);
        } else change(key, checked);
      });
    }
    $('low-sun-direction').addEventListener('change', e => change('direction', e.target.value));
    for (const [id, key] of Object.entries(toneFields)) {
      $(id).addEventListener('input', e => change(key, e.target.valueAsNumber));
      $(id).addEventListener('dblclick', () => change(key, defaultTone()[key]));
    }
    document.addEventListener('input', e => {
      if (e.target.type === 'range') workspace.paintRange(e.target);
    });
  }

  function observing() {
    return state.projection === 'observe';
  }

  function observationLayer() {
    const { phase } = state.observation;
    if (state.elevation.enabled) return phase ? 'elevation-phase' : 'elevation';
    return phase ? 'optical' : 'texture';
  }

  function api(action, planet = state.planet) {
    return '/api/map/' + planet + '/' + action;
  }

  function basisFor(report, observation) {
    let basis = report && (observation.orientation === 'zenith' ? report.horizon_basis
      : observation.orientation === 'planet-north' ? O.planetNorthBasis(report.basis) : report.basis);
    // Mirror the basis so picking, contours, lighting and export agree, while text stays readable.
    if (basis && observation.mirror) {
      basis = {...basis};
      if (observation.mirror === 'h') basis.east = basis.east.map(n => -n);
      if (observation.mirror === 'v') basis.north = basis.north.map(n => -n);
    }
    return basis;
  }

  function view() {
    const observation = state.observation;
    const observingDisk = observing();
    const basis = basisFor(observation.report, observation);
    const maxTileZoom = state.health && state.health.cache &&
      state.health.cache.available
      ? Number(state.health.cache.max_zoom)
      : 0;
    return {
      projection: state.projection,
      width: state.width,
      height: state.height,
      zoom: state.zoom,
      centerLon: state.centerLon,
      centerLat: state.centerLat,
      tileSize: TILE,
      maxTileZoom,
      globe: observingDisk ? { zoom: observation.zoom } : state.globe,
      northUp: lunarNorthUp(),
      radiusFraction: O.phaseRadius(state.planet),
      radiusKm: PLANETS[state.planet].radiusKm,
      observationBasis: basis,
      diskCenter: observingDisk ? {
        x: state.width / 2 + observation.x * Math.min(state.width, state.height),
        y: state.height / 2 + observation.y * Math.min(state.width, state.height),
      } : null,
    };
  }

  function viewZoom() {
    return observing() ? state.observation.zoom : state.projection === 'globe' ? state.globe.zoom : state.zoom;
  }

  // WebView2 and WebKit can defer animation frames on startup or restore.
  // Race each requested frame against one timer, never run a continuous poll.
  function scheduleFrame(callback) {
    if (!desktop) return requestAnimationFrame(callback);
    let done = false;
    const run = now => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      callback(now);
    };
    const frame = requestAnimationFrame(run);
    const timer = setTimeout(() => {
      cancelAnimationFrame(frame);
      run(performance.now());
    }, 250);
  }

  function requestRender() {
    if (state.renderQueued) return;
    state.renderQueued = true;
    scheduleFrame(() => {
      state.renderQueued = false;
      draw();
    });
  }

  function setStatus(text, error) {
    const node = $('status');
    if (!node) return;
    node.textContent = text || '';
    node.classList.toggle('is-error', Boolean(error));
  }

  function setLoading(text) {
    const node = $('map-loading');
    if (!node) return;
    if (!text && desktop && state.labels && state.featuresRequest && !state.features.length) {
      text = '载入地貌标注…';
    }
    if (text && (!desktop || $('desktop-pack-setup').hidden)) {
      if (node.textContent !== text) node.textContent = text;
      node.hidden = false;
    } else {
      node.hidden = true;
    }
  }

  /* ── colour / class helpers ─────────────────────────────────────────── */

  function classById(id) {
    return state.classes.find((row) => row.id === id) || null;
  }

  function classLabel(cls) {
    if (!cls) return '';
    if (!bilingual() || state.language === 'en') return cls.label_en || cls.label;
    return cls.label || cls.label_en;
  }

  function featureLabel(feature) {
    if (!feature) return '';
    const zh = String(feature.name_zh || '').trim();
    const en = String(feature.name_en || feature.name || '').trim();
    if (!bilingual()) return en;
    if (state.language === 'en') return en || zh;
    if (state.language === 'both' && zh && en && zh !== en) return zh + ' · ' + en;
    return zh || en;
  }

  function featureSearchName(feature) {
    const zh = String(feature.name_zh || '').trim();
    const en = String(feature.name_en || feature.name || '').trim();
    if (!bilingual()) return en;
    if (state.language === 'en') return en || zh;
    if (zh && en && zh !== en) return zh + '（' + en + '）';
    return zh || en;
  }

  function refreshClassChips() {
    const host = $('label-classes');
    host.replaceChildren();
    for (const cls of state.classes.filter(c => c.count)) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'cls-chip';
      chip.dataset.classId = cls.id;
      const swatch = document.createElement('i');
      swatch.style.background = cls.colour;
      const count = document.createElement('small');
      count.textContent = cls.count;
      chip.append(swatch, classLabel(cls), count);
      chip.addEventListener('click', () => {
        if (state.emphasis.delete(cls.id)) state.active.delete(cls.id);
        else if (state.active.has(cls.id)) state.emphasis.add(cls.id);
        else state.active.add(cls.id);
        paintClasses();
        requestRender();
      });
      host.append(chip);
    }
    paintClasses();
  }

  function paintClasses() {
    const chips = $('label-classes').children;
    for (const chip of chips) {
      const id = chip.dataset.classId;
      const emphasis = state.emphasis.has(id);
      const active = state.active.has(id);
      chip.dataset.state = emphasis ? 'emphasis' : active ? 'on' : 'off';
      chip.setAttribute('aria-pressed', emphasis ? 'mixed' : String(active));
      chip.title = (emphasis ? '强调' : active ? '开启' : '关闭') + ' · 点击依次切换关闭、开启、强调';
    }
    $('class-count').textContent = '已选 ' + state.active.size + ' / ' + chips.length;
  }

  function setAllClasses(on) {
    state.active = new Set(state.classes.filter(c => on && c.count).map(c => c.id));
    state.emphasis.clear();
    paintClasses();
    requestRender();
  }

  function outlineAllowed(row) {
    if ($('crater-only-outlines').checked && row.kind !== 'crater') return false;
    if (!$('linear-outline-toggle').checked && LINE_KINDS.has(row.kind)) return false;
    return $('mountain-outline-toggle').checked || !['mons','montes','dorsum'].includes(row.kind);
  }

  function syncAnnotationStyle() {
    state.markerStroke = $('marker-stroke').value;
    state.markerStrokeWidth = Number($('marker-stroke-width').value);
    requestRender();
  }

  function bindAnnotations() {
    for (const id of ['marker-stroke', 'marker-stroke-width', 'outline-color', 'outline-width',
      'outline-style', 'linear-outline-toggle', 'mountain-outline-toggle']) {
      $(id).addEventListener('input', syncAnnotationStyle);
    }
    $('simplify-outlines').addEventListener('change', () => {
      scheduleHash();
      requestRender();
    });
    $('crater-only-outlines').addEventListener('change', requestRender);
    const marks = [...document.querySelectorAll('.mark-chip input')];
    const sync = () => {
      let count = 0;
      for (const input of marks) {
        state.marks[input.id.slice(5)] = input.checked;
        input.closest('label').dataset.on = String(input.checked);
        if (input.checked) count++;
      }
      $('mark-count').textContent = '已选 ' + count + ' / ' + marks.length;
      $('marks-all').textContent = count === marks.length ? '全不选' : '全选';
      const spacing = $('graticule-spacing');
      spacing.disabled = !state.marks.graticule;
      state.graticuleSpacing = [0, 1, 2, 5, 10, 15, 30, 60][spacing.valueAsNumber];
      const text = state.graticuleSpacing ? state.graticuleSpacing + '°' : '自动';
      spacing.setAttribute('aria-valuetext', text);
      $('graticule-spacing-value').value = text;
      requestRender();
    };
    syncMarkControls = () => {
      state.marks = observing() && state.observation.phase ? phaseMarks : cartographicMarks;
      for (const input of marks) input.checked = !!state.marks[input.id.slice(5)];
      sync();
    };
    const change = sync;
    for (const input of marks) input.addEventListener('change', change);
    $('graticule-spacing').addEventListener('input', change);
    $('marks-all').addEventListener('click', () => {
      const all = marks.every(input => input.checked);
      for (const input of marks) input.checked = !all;
      change();
    });
    sync();
  }

  function drawSolarMarks() {
    const report = state.observation.report;
    if (!report) return;
    const camera = view();
    ctx.save();
    clipToMap(ctx, camera);
    if (state.marks.terminator) {
      ctx.strokeStyle = '#ffe3a8';
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 4]);
      const track = G.diameterCircle(...report.subsolar, Math.PI * camera.radiusKm, camera.radiusKm, 360);
      ctx.stroke(projectPath(track, true, camera));
    }
    for (const [key, label, colour] of [['subsolar','日下点','#ffda85'],
      ['subobserver', state.planet === 'moon' ? '天平动点' : '观测中心','#92baff']]) {
      if (!state.marks[key]) continue;
      const p = G.project(camera, ...report[key]);
      if (!p.visible) continue;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
      ctx.fillStyle = colour;
      ctx.fill();
      ctx.font = '12px system-ui';
      ctx.fillText(label, p.x + 6, p.y - 5);
    }
    ctx.restore();
  }

  function updateDensityValue() {
    const node = $('density-value');
    node.textContent = state.density >= densityMax() ? 'MAX' : Math.round(state.density * 100) + '%';
    $('label-density').setAttribute('aria-valuetext', node.textContent);
    workspace.paintRange($('label-density'));
  }

  /* ── camera / UI state ─────────────────────────────────────────────── */

  function nativeMapWidth() {
    if (!surfaceVisible() || !state.health) return 0;
    if (state.elevation.enabled) return state.elevation.dem?.width || 0;
    if (observing() && state.planet === 'venus' && state.observation.phase) return 0;
    const cache = state.health.cache;
    if (!cache.available) return 0;
    return 2 * (cache.tile_size || TILE) * 2 ** (observing() && state.planet !== 'moon' ? Math.min(2, cache.max_zoom) : cache.max_zoom);
  }

  function zoomToNative() {
    const pixels = nativeMapWidth();
    if (!pixels) return;
    stopFlight();
    const camera = view();
    const width = pixels / state.dpr;
    if (G.isDisk(camera)) {
      const unit = G.globeRadius(camera) / viewZoom();
      const next = width / (2 * Math.PI * unit);
      if (observing()) setObservationZoom(next, state.width / 2, state.height / 2);
      else zoomGlobe(next);
    } else {
      state.zoom = clamp(Math.log2(width / (2 * TILE)), MIN_ZOOM, DISPLAY_MAX_ZOOM);
    }
    constrainMapCamera();
    state.projected.key = '';
    scheduleHash();
    requestRender();
  }

  function updateViewLabel() {
    const camera = view(), disk = G.isDisk(camera);
    const factor = (disk ? viewZoom() : 2 ** (state.zoom - G.fitZoom(camera))).toFixed(2) + '×';
    const level = disk ? '' : 'z' + tileRangeForView().z + ' · ';
    const pixels = nativeMapWidth();
    for (const id of ['zoom-label', 'fact-zoom']) {
      const [prefix, button] = $(id).children;
      if (prefix.textContent !== level) prefix.textContent = level;
      if (button.textContent !== factor) button.textContent = factor;
      button.disabled = !pixels;
      button.title = pixels ? '双击按底图原始像素显示（' + (disk ? '盘面中心' : '水平方向') + ' 100%）' : '暂无可用底图';
    }
  }

  function constrainMapCamera() {
    if (state.projection === 'mercator') Object.assign(state, G.constrainMercator(view()));
    if (state.projection === 'equirect') {
      const limit = Math.max(0, 90 - state.height * 180 / G.worldWidth(view()));
      state.centerLat = clamp(state.centerLat, -limit, limit);
    }
  }

  function setGlobe(pose) {
    Object.assign(state.globe, pose);
    state.centerLon = pose.lon;
    state.centerLat = pose.lat;
  }

  function zoomGlobe(next) {
    state.globe.zoom = globeZoom(next);
    // A wheel event can arrive while the primary pointer is still down.
    if (state.drag && !state.pinch) {
      const point = state.pointers.get(state.drag.pointerId);
      if (point) Object.assign(state.drag, {x: point.x, y: point.y, globe: {...state.globe}});
    }
  }

  function fitView() {
    stopFlight();
    state.pointer = null;
    if (observing()) {
      Object.assign(state.observation, { zoom: 1, x: 0, y: 0 });
    } else if (state.projection === 'globe') {
      setGlobe({lon: 0, lat: 0, roll: 0, zoom: 1});
    } else {
      state.centerLon = 0;
      state.centerLat = 0;
      state.zoom = G.fitZoom(view(), state.projection);
    }
    state.fitted = true;
    state.projected.key = '';
    updateViewLabel();
    scheduleHash();
    requestRender();
  }

  function setProjection(projection) {
    if (!MODES.includes(projection)) return;
    if (projection === state.projection) return;
    stopFlight();
    const previous = state.projection;
    const camera = view();
    const relative = previous === 'globe' ? state.globe.zoom
      : 2 ** (state.zoom - G.fitZoom(camera, previous));
    if (previous === 'globe') {
      state.centerLon = state.globe.lon;
      state.centerLat = state.globe.lat;
    }
    if (projection === 'globe') {
      Object.assign(state.globe, {lon: state.centerLon, lat: state.centerLat,
        zoom: globeZoom(relative)});
      if (lunarNorthUp()) state.globe.roll = 0;
    } else {
      // Store the previous atlas scale in flat-map units while observing.
      state.zoom = clamp(G.fitZoom(camera, projection) + Math.log2(relative), MIN_ZOOM, DISPLAY_MAX_ZOOM);
    }
    dismissSearch();
    state.projection = projection;
    constrainMapCamera();
    state.detailSource = emptySource();
    state.pointer = null;
    state.pointers.clear();
    state.pinch = null;
    state.projected.key = '';
    state.drag = null;
    state.interacting = false;
    stage.classList.remove('dragging');
    updateDisplayControls();
    setLoading('');
    setStatus(PLANETS[state.planet].name + (observing() ? ' · 相位模拟' : '地图'));
    updateSelectionPanel();
    updateViewLabel();
    scheduleHash();
    requestRender();
  }

  // Only the native datetime-local field stores the observation time.
  // Keep its compact readout and the two collapsed views in step immediately,
  // even before the ephemeris calculation finishes.
  function syncObservationTime() {
    const text = $('when').value.replace('T', ' ');
    $('when-display').textContent = text || '选择时间';
    $('time-summary').textContent = text || '观测时间';
    $('preview-observer').textContent = text ? '观测信息　' + text : '观测信息';
  }

  function updateObserverDefaults() {
    if (!$('when')) return;
    const tz = parseTz($('tz').value) ?? 8;
    const now = new Date(Date.now() + tz * 3600 * 1000);
    const text = now.toISOString().slice(0, 16);
    $('when').value = text;
    syncObservationTime();
  }

  function parseTz(text) {
    const raw = String(text).trim();
    const offset = /^([+-])(\d{1,2}):([0-5]\d)$/.exec(raw);
    if (offset) {
      const hours = (Number(offset[2]) + Number(offset[3]) / 60) * (offset[1] === '-' ? -1 : 1);
      return Math.abs(hours) <= 14 ? hours : null;
    }
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(raw)) return null;
    const hours = Number(raw);
    return Math.abs(hours) <= 14 ? hours : null;
  }

  function localWhenValue(extraMinutes) {
    const input = $('when');
    if (!input || !input.value) return null;
    const minutes = Number(extraMinutes) || 0;
    const base = new Date(input.value + ':00Z');
    if (Number.isNaN(base.getTime())) return null;
    const shifted = new Date(base.getTime() + minutes * 60000);
    return shifted.toISOString().slice(0, 16);
  }

  function nudgeTime(minutes) {
    const next = localWhenValue(minutes);
    if (next && $('when')) {
      $('when').value = next;
      syncObservationTime();
      scheduleEphemeris();
    }
  }

  function observer() {
    const lat = $('observer-lat').valueAsNumber;
    const lon = $('observer-lon').valueAsNumber;
    const height = $('observer-height').valueAsNumber;
    return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
      && Number.isFinite(height) && height >= -12000 && height <= 100000 ? { lat, lon, height } : null;
  }

  /* ── hash / URL state ──────────────────────────────────────────────── */

  const observerFields = ['when', 'tz', 'observer-lat', 'observer-lon', 'observer-height'];

  function phaseParams() {
    const params = new URLSearchParams();
    for (const id of observerFields) params.set(id, $(id).value);
    for (const id of eventControls) params.set(id, controlValue(id));
    const obs = state.observation;
    params.set('orientation', preview.active ? $('preview-orientation').value : obs.orientation);
    params.set('dark', String(obs.darkside));
    if (obs.mirror) params.set('mirror', obs.mirror);
    return params;
  }

  function navigate(url) {
    clearTimeout(state.hashTimer);
    writeHash();
    const back = preview.active ? history.state?.back : location.pathname + location.hash;
    history.pushState({back}, '', url);
    syncURL();
  }

  function showPreview() {
    const params = new URLSearchParams(location.hash.slice(1));
    if (/^\/sky\/?$/.test(location.pathname)) {
      params.set('sky', '1');
      history.replaceState(history.state, '', '/preview#' + params);
    }
    clearTimeout(state.hashTimer);
    clearTimeout(state.ephemerisTimer);
    state.ephemerisTimer = null;
    state.observation.request?.abort();
    state.observation.request = null;
    state.healthRequest?.abort();
    state.featuresRequest?.abort();
    // Keep the loaded map behind this tab. The normal planet switch releases
    // its data if a different body is opened. Do not start a map on /preview.
    if (!state.health || !state.features.length) {
      clearBasemap();
      resetElevationData();
    }
    closeMapOverlays();
    if (state.fullscreen) workspace.setMapFullscreen(false);
    if (compactLayout.matches && !$('map-left').hidden) $('map-left-divider').click();
    restoreObserver(params);
    const direction = params.get('orientation');
    preview.open(history.state?.back, ['north', 'zenith', 'planet-north'].includes(direction)
      ? direction : DEFAULT_ORIENTATION, state.observation, params);
    preview.links(phaseParams());
    loadObservation();
  }

  function restoreObserver(params) {
    for (const id of observerFields) if (params.has(id)) $(id).value = params.get(id);
    syncObservationTime();
    workspace.updateMapHemispheres();
    state.observation.mirror = ['h', 'v'].includes(params.get('mirror')) ? params.get('mirror') : '';
    const dark = params.get('dark');
    state.observation.darkside = dark?.trim() && Number.isFinite(Number(dark))
      ? clamp(Number(dark), 0, 0.5) : displayDefaults(state.planet).darkside;
    for (const id of eventControls) {
      const value = params.get(id);
      if (value === null) continue;
      if ($(id).type === 'checkbox') $(id).checked = value === '1';
      else if (Array.from($(id).options).some(option => option.value === value)) $(id).value = value;
    }
  }

  function scheduleHash() {
    if (state.suppressHash) return;
    if (state.hashTimer) clearTimeout(state.hashTimer);
    state.hashTimer = setTimeout(() => {
      state.hashTimer = null;
      writeHash();
    }, 260);
  }

  function writeHash() {
    const phase = phaseParams();
    if (preview.active) {
      preview.links(phase);
      history.replaceState(history.state, '', '#' + preview.params(phase));
      return;
    }
    const overview = '/preview#' + preview.params(phase, false);
    if (pages) pages.setLink($('preview-entry'),overview);
    else $('preview-entry').href = overview;
    const params = new URLSearchParams();
    params.set('p', state.projection);
    if (state.observation.mirror) params.set('mirror', state.observation.mirror);
    if (state.pendingSelection?.search) params.set('search', state.pendingSelection.id);
    else if (state.searchTarget != null) params.set('search', state.searchTarget);
    for (const id of eventControls) params.set(id, controlValue(id));
    if (state.projection === 'globe') {
      if (state.planet === 'moon' && !lunarNorthUp()) params.set('motion', 'free');
      params.set('glon', state.globe.lon.toFixed(4));
      params.set('glat', state.globe.lat.toFixed(4));
      if (Math.abs(state.globe.roll) >= .00005) params.set('groll', state.globe.roll.toFixed(4));
      params.set('gz', state.globe.zoom.toFixed(3));
    } else {
      params.set('lon', state.centerLon.toFixed(4));
      params.set('lat', state.centerLat.toFixed(4));
      params.set('z', state.zoom.toFixed(3));
    }
    params.set('lang', state.language);
    if (state.nameFormat !== 'smart') params.set('names', state.nameFormat);
    for (const [key, id] of Object.entries(NAME_OPTIONS)) {
      if (!state[key]) params.set(id, '0');
    }
    params.set('labels', state.labels ? '1' : '0');
    if (!state.autoDensity) params.set('density', state.density.toFixed(2));
    if (state.planet === 'moon') {
      for (const id of lunarChecks) if (!$(id).checked) params.set(id, '0');
      if ($('satellite-full').getAttribute('aria-pressed') === 'false') params.set('satellite-full', '0');
      const emphasis = $('label-crater-emphasis').valueAsNumber;
      if (Number.isFinite(emphasis) && emphasis !== 1.5) params.set('label-crater-emphasis', String(emphasis));
    }
    if (!state.classColour) params.set('class-colour', '0');
    if (!$('simplify-outlines').checked) params.set('simplify-outlines', '0');
    if (!state.scaleBar.visible) params.set('scale', '0');
    for (const id of observerFields) params.set(id, $(id).value);
    if (observing()) {
      const obs = state.observation;
      params.set('oz', obs.zoom.toFixed(3));
      params.set('ox', obs.x.toFixed(4));
      params.set('oy', obs.y.toFixed(4));
      params.set('layer', observationLayer());
      params.set('orientation', obs.orientation);
      params.set('dark', String(obs.darkside));
      params.set('night', obs.nightLabels ? '1' : '0');
      if (!obs.sunArrow) params.set('sun-arrow', '0');
      if (state.planet === 'moon' && !obs.earthshine) params.set('earthshine', '0');
    } else if (state.elevation.enabled) params.set('elevation', '1');
    const elevation = state.elevation;
    if (elevation.resolution !== 'high') params.set('eres', elevation.resolution);
    if (!elevation.fill) params.set('efill', '0');
    if (elevation.enabled || observing()) {
      params.set('palette', elevation.palette);
      params.set('reverse', elevation.reverse ? '1' : '0');
      params.set('escale', elevation.scale);
      if (elevation.contrast !== 1) params.set('econtrast', String(elevation.contrast));
      if (elevation.offset) params.set('eoffset', String(elevation.offset));
      if (elevation.rangeMode !== 'global') params.set('erange', elevation.rangeMode);
      if (elevation.rangeMode === 'manual' && elevation.manualRange) {
        params.set('emin', String(elevation.manualRange[0]));
        params.set('emax', String(elevation.manualRange[1]));
      }
    }
    if (state.basemap !== 'color' || state.planet === 'mars' ||
        (state.health?.textures.lunar && !illuminatedMoon())) params.set('basemap', state.basemap);
    for (const key of Object.values(displayChecks)) params.set(key, state[key] ? '1' : '0');
    for (const key of Object.values(toneFields)) params.set(key, String(state[key]));
    params.set('direction', state.direction);
    const selected = state.pendingSelection?.id ?? state.selected?.id;
    if (selected != null) params.set('sel', selected);
    const next = '#' + params.toString();
    if (location.hash !== next) {
      history.replaceState(null, '', next);
    }
  }

  function readHash() {
    if (!location.hash || location.hash.length < 2) return null;
    const params = new URLSearchParams(location.hash.slice(1));
    const result = {};
    if (MODES.includes(params.get('p'))) {
      result.projection = params.get('p');
    }
    const number = (key) => {
      const value = Number(params.get(key));
      return Number.isFinite(value) ? value : null;
    };
    if (params.has('lon')) result.centerLon = number('lon');
    if (params.has('lat')) result.centerLat = number('lat');
    if (params.has('z')) result.zoom = number('z');
    if (params.has('glon')) result.globeLon = number('glon');
    if (params.has('glat')) result.globeLat = number('glat');
    if (params.has('groll')) result.globeRoll = number('groll');
    if (params.has('gz')) result.globeZoom = number('gz');
    if (['zh', 'en', 'both'].includes(params.get('lang'))) result.language = params.get('lang');
    if (params.has('labels')) result.labels = params.get('labels') !== '0';
    if (params.has('density')) result.density = number('density');
    if (params.has('sel')) result.selected = params.get('sel');
    result.params = params;
    return result;
  }

  function applyHash(hash) {
    if (!hash) return false;
    state.suppressHash = true;
    state.pendingSelection = hash.selected ? {id: hash.selected, search: hash.params.get('search') === hash.selected} : null;
    if (hash.projection) state.projection = hash.projection;
    restoreObserver(hash.params);
    if (hash.centerLon !== null && hash.centerLon !== undefined) {
      state.centerLon = G.wrapLon(hash.centerLon);
    }
    if (hash.centerLat !== null && hash.centerLat !== undefined) {
      state.centerLat = clamp(hash.centerLat, -90, 90);
    }
    if (hash.zoom !== null && hash.zoom !== undefined) {
      state.zoom = clamp(hash.zoom, MIN_ZOOM, DISPLAY_MAX_ZOOM);
    }
    if (hash.globeLon !== null && hash.globeLon !== undefined) {
      state.globe.lon = G.wrapLon(hash.globeLon);
    }
    if (hash.globeLat !== null && hash.globeLat !== undefined) {
      state.globe.lat = clamp(hash.globeLat, -90, 90);
    }
    if (state.planet === 'moon' && state.projection === 'globe') {
      $('moon-globe-motion').value = hash.params.get('motion') === 'free' ? 'free' : 'north';
    }
    state.globe.roll = lunarNorthUp() ? 0 : G.wrapLon(hash.globeRoll ?? 0);
    if (hash.globeZoom !== null && hash.globeZoom !== undefined) {
      state.globe.zoom = globeZoom(hash.globeZoom);
    }
    if (state.projection === 'globe') {
      state.centerLon = state.globe.lon;
      state.centerLat = state.globe.lat;
    } else {
      state.globe.lon = state.centerLon;
      state.globe.lat = state.centerLat;
    }
    if (hash.language) {
      state.language = hash.language;
      $('name-language').value = state.language;
    }
    setNameOptions(hash.params);
    $('simplify-outlines').checked = hash.params.get('simplify-outlines') !== '0';
    if (hash.labels !== undefined) {
      state.labels = Boolean(hash.labels);
      if ($('labels-toggle')) $('labels-toggle').setAttribute('aria-pressed', String(state.labels));
    }
    tools.setScaleBarVisible(hash.params.get('scale') !== '0');
    state.classColour = hash.params.get('class-colour') !== '0';
    $('label-colour').checked = state.classColour;
    state.autoDensity = hash.density == null;
    if (!state.autoDensity) {
      state.density = clamp(hash.density, 0, densityMax());
      if ($('label-density')) $('label-density').value = String(state.density);
      updateDensityValue();
    }
    const params = hash.params;
    if (state.planet === 'moon') lunarLabelOptions(params);
    if (params.has('basemap') && state.planet !== 'moon') selectBasemap(params.get('basemap'));
    for (const key of Object.values(displayChecks)) {
      if (params.has(key)) state[key] = params.get(key) === '1';
    }
    for (const [id, key] of Object.entries(toneFields)) {
      if (params.has(key)) {
        $(id).value = params.get(key);
        state[key] = $(id).valueAsNumber;
      }
    }
    if (['W','S','E','N'].includes(params.get('direction'))) state.direction = params.get('direction');
    const elevation = state.elevation;
    const previousResolution = elevation.resolution, previousFill = elevation.fill;
    if (observing()) {
      const obs = state.observation;
      obs.zoom = O.phaseZoom(state.planet, Number(params.get('oz')) || 1);
      panObservation(Number(params.get('ox')) || 0, Number(params.get('oy')) || 0);
      const layer = params.get('layer');
      [obs.phase, elevation.enabled] = Object.hasOwn(OBSERVATION_LAYERS, layer)
        ? OBSERVATION_LAYERS[layer] : OBSERVATION_LAYERS[PLANETS[state.planet].layer];
      const orientation = params.get('orientation');
      obs.orientation = ['north', 'zenith', 'planet-north'].includes(orientation) ? orientation : DEFAULT_ORIENTATION;
      obs.nightLabels = params.get('night') === '1';
      obs.sunArrow = params.get('sun-arrow') !== '0';
      obs.earthshine = params.get('earthshine') !== '0';
    } else elevation.enabled = params.get('elevation') === '1';
    if (state.planet === 'moon' && !illuminatedMoon() && params.has('basemap')) {
      // Bookmarks for retired lunar layers open on the continuous atlas.
      lunarMap = params.get('basemap') === 'color' ? 'color' : 'lunar';
      selectBasemap(lunarMap);
    }
    if (!elevation.enabled && !params.has('base') && !params.has('texture')) {
      state.base = state.planet !== 'mars';
      state.texture = true;
    }
    elevation.resolution = availableResolution(params.get('eres') === 'low' ? 'low' : 'high');
    elevation.fill = params.get('efill') !== '0';
    const palette = params.get('palette');
    elevation.palette = ELEVATION_PALETTES.includes(palette) ? palette : DEFAULT_ELEVATION_STYLE.palette;
    elevation.reverse = params.has('reverse') ? params.get('reverse') === '1' : DEFAULT_ELEVATION_STYLE.reverse;
    elevation.scale = params.get('escale') === 'log' ? 'log' : DEFAULT_ELEVATION_STYLE.scale;
    elevation.contrast = clamp(Number(params.get('econtrast')) || 1, 0.25, 3);
    elevation.offset = clamp(Number(params.get('eoffset')) || 0, -0.5, 0.5);
    const min = params.has('emin') ? Number(params.get('emin')) : NaN;
    const max = params.has('emax') ? Number(params.get('emax')) : NaN;
    elevation.manualRange = Number.isFinite(min) && Number.isFinite(max) && max - min >= 10 ? [min, max] : null;
    const rangeMode = params.get('erange');
    elevation.rangeMode = rangeMode === 'view' || (rangeMode === 'manual' && elevation.manualRange) ? rangeMode : 'global';
    if (previousResolution !== elevation.resolution || previousFill !== elevation.fill || elevation.dem === false) {
      resetElevationData();
    } else {
      cancelPointRequest();
    }
    constrainMapCamera();
    updateDisplayControls();
    state.fitted = true;
    state.suppressHash = false;
    updateViewLabel();
    return true;
  }

  /* ── basemap: equirectangular tiles ────────────────────────────────── */

  function tileRangeForView() {
    const current = view();
    const boost = clamp(Math.log2(state.dpr || 1), 0, 1);
    // SLDEM uses 256 px until its last level.
    const pixels = state.basemap === 'lunar' ? 256 : (state.health?.cache.tile_size || TILE);
    return G.equirectTileRange(current, current.zoom + boost + Math.log2(TILE / pixels));
  }

  function tileKey(z, x, y) {
    const cols = 2 ** (z + 1);
    return z + '/' + ((x % cols) + cols) % cols + '/' + y;
  }

  function tileURL(z, x, y, key = state.basemap) {
    const cols = Math.pow(2, z + 1);
    const wrapped = ((x % cols) + cols) % cols;
    const cache = key === 'color' ? state.health?.defaultTexture.cache : state.health?.textures[key].cache;
    const query = new URLSearchParams();
    if (key !== 'color') query.set('texture', key);
    if (cache?.built_at) query.set('v', cache.built_at);
    return api('tile/' + z + '/' + wrapped + '/' + y + '.jpg' + (query.toString() ? '?' + query : ''));
  }

  // A frame owns only its visible tiles plus any active texture compositions.
  // Retiring a composition releases the fetches not shared with the next frame.
  const visibleTiles = new Set();
  const activeTiles = new Set();
  const MAX_TILE_REQUESTS = 8;

  function loadTile(z, x, y, owner = visibleTiles) {
    const key = tileKey(z, x, y);
    owner.add(key);
    const cached = state.tiles.get(key);
    if (cached) {
      state.tiles.delete(key);
      state.tiles.set(key, cached);
      return Promise.resolve(cached);
    }
    if (state.tileFailed.has(key)) return Promise.resolve(null);
    let job = state.tileLoading.get(key);
    if (!job) {
      job = {key, url: tileURL(z, x, y), controller: new AbortController()};
      job.promise = new Promise(resolve => { job.resolve = resolve; });
      state.tileLoading.set(key, job);
      queueMicrotask(pumpTiles);
    }
    return job.promise;
  }

  function cancelTile(job) {
    job.controller.abort();
    state.tileLoading.delete(job.key);
    activeTiles.delete(job);
    job.resolve(null);
  }

  function syncTiles() {
    const wanted = key => visibleTiles.has(key) || state.source.pending?.tiles.has(key) ||
      state.detailSource.pending?.tiles.has(key);
    for (const job of state.tileLoading.values()) if (!wanted(job.key)) cancelTile(job);
    for (const key of state.tileFailed) if (!wanted(key)) state.tileFailed.delete(key);
    pumpTiles();
  }

  function pumpTiles() {
    if (activeTiles.size >= MAX_TILE_REQUESTS) return;
    if (!state.source.pixels && state.source.pending) {
      for (const key of state.source.pending.tiles) {
        const job = state.tileLoading.get(key);
        if (job && !activeTiles.has(job)) fetchTile(job);
        if (activeTiles.size >= MAX_TILE_REQUESTS) return;
      }
    }
    for (const key of visibleTiles) {
      const job = state.tileLoading.get(key);
      if (job && !activeTiles.has(job)) fetchTile(job);
      if (activeTiles.size >= MAX_TILE_REQUESTS) return;
    }
    for (const job of state.tileLoading.values()) {
      if (!activeTiles.has(job)) fetchTile(job);
      if (activeTiles.size >= MAX_TILE_REQUESTS) return;
    }
  }

  async function fetchTile(job) {
    activeTiles.add(job);
    const {signal} = job.controller;
    let image = null;
    for (let attempt = 0; attempt < 2 && !signal.aborted; attempt++) {
      try {
        const response = await fetch(job.url, {signal});
        if (!response.ok) throw new Error(response.statusText);
        image = await createImageBitmap(await response.blob());
        break;
      } catch {
        if (signal.aborted) return;
      }
    }
    if (signal.aborted) {
      image?.close();
      return;
    }
    if (image) {
      state.tiles.set(job.key, image);
      if (state.tiles.size > 144) state.tiles.delete(state.tiles.keys().next().value);
    } else state.tileFailed.add(job.key);
    activeTiles.delete(job);
    state.tileLoading.delete(job.key);
    job.resolve(image);
    if (visibleTiles.has(job.key)) requestRender();
    pumpTiles();
  }

  function parentTile(z, x, y) {
    for (let level = z; level >= 0; level -= 1) {
      const factor = 2 ** (z - level);
      const px = Math.floor(x / factor);
      const py = Math.floor(y / factor);
      const image = state.tiles.get(tileKey(level, px, py));
      if (image) {
        const size = image.width / factor;
        return { image, sx: (x - px * factor) * size, sy: (y - py * factor) * size, size };
      }
    }
    return null;
  }

  function drawEquirect() {
    const range = tileRangeForView();
    const maxZoom = state.health && state.health.cache && state.health.cache.available
      ? Number(state.health.cache.max_zoom) : -1;
    if (maxZoom < 0) {
      drawNoBasemap();
      return;
    }
    const camera = view();
    const bounds = G.mapBounds(camera);
    const first = G.equirectTileRect(camera, range, 0, 0);
    const left = Math.max(range.x0, Math.floor((bounds.left - first.x) / first.w));
    const right = Math.min(range.x1, Math.ceil((bounds.left + bounds.width - first.x) / first.w) - 1);
    ctx.save();
    clipToMap(ctx, camera);
    // The world texture stays available while higher-resolution tiles arrive.
    const world = ensureWorldSource(maxZoom);
    if (world.canvas) {
      const x = first.x;
      const w = bounds.width;
      const start = x + Math.floor((bounds.left - x) / w) * w;
      ctx.filter = state.brightness === 1 ? 'none' : `brightness(${state.brightness})`;
      ctx.drawImage(world.canvas, start, bounds.top, w, bounds.height);
      if (start + w < bounds.left + bounds.width) {
        ctx.drawImage(world.canvas, start + w, bounds.top, w, bounds.height);
      }
    }
    ctx.filter = state.brightness === 1 ? 'none' : `brightness(${state.brightness})`;
    let visibleTile = false;
    for (let ty = range.y0; ty <= range.y1; ty += 1) {
      for (let tx = left; tx <= right; tx += 1) {
        const rect = G.equirectTileRect(camera, range, tx, ty);
        if (rect.x + rect.w <= 0 || rect.x >= state.width ||
            rect.y + rect.h <= 0 || rect.y >= state.height) continue;
        if (!state.tiles.has(tileKey(range.z, tx, ty))) loadTile(range.z, tx, ty);
        const source = parentTile(range.z, tx, ty);
        if (!source) continue;
        visibleTile = true;
        const x0 = Math.round(rect.x * state.dpr) / state.dpr;
        const y0 = Math.round(rect.y * state.dpr) / state.dpr;
        const x1 = Math.round((rect.x + rect.w) * state.dpr) / state.dpr;
        const y1 = Math.round((rect.y + rect.h) * state.dpr) / state.dpr;
        ctx.drawImage(source.image, source.sx, source.sy, source.size, source.size, x0, y0, x1 - x0, y1 - y0);
      }
    }
    ctx.restore();
    setLoading(visibleTile || world.canvas ? '' : world.error || '载入底图…');
    /* The pole caps and the map edge get a thin frame so the equirectangular
       picture reads as a map rather than a floating texture. */
    const top = G.project(view(), state.centerLon, 90);
    const bottom = G.project(view(), state.centerLon, -90);
    ctx.save();
    ctx.strokeStyle = 'rgba(150, 175, 205, .12)';
    ctx.lineWidth = 1;
    if (Number.isFinite(top.y) && top.y > 0 && top.y < state.height) {
      ctx.beginPath(); ctx.moveTo(0, top.y); ctx.lineTo(state.width, top.y); ctx.stroke();
    }
    if (Number.isFinite(bottom.y) && bottom.y > 0 && bottom.y < state.height) {
      ctx.beginPath(); ctx.moveTo(0, bottom.y); ctx.lineTo(state.width, bottom.y); ctx.stroke();
    }
    ctx.restore();
  }

  function drawNoBasemap() {
    ctx.save();
    const gradient = ctx.createRadialGradient(
      state.width * 0.5, state.height * 0.48, 10,
      state.width * 0.5, state.height * 0.48, Math.min(state.width, state.height) * 0.55);
    gradient.addColorStop(0, 'rgba(96, 48, 30, .22)');
    gradient.addColorStop(0.55, 'rgba(48, 28, 20, .10)');
    gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, state.width, state.height);
    ctx.restore();
  }

  /* ── basemap: composite source for Mercator and globe ──────────────── */

  function sourceSpec() {
    const maxZoom = state.health.cache.max_zoom;
    if (maxZoom < 3) return null;
    const camera = view(), disk = G.isDisk(camera);
    const local = disk ? camera.globe.zoom >= 2.15 : state.zoom >= 2.6;
    if (!local) return null;

    // At high magnification use the footprint of the active camera. A
    // mirrored, panned lunar phase can be far from the sub-observer point.
    const pole = disk && (G.project(camera, 0, 90).visible ? 90 : G.project(camera, 0, -90).visible ? -90 : 0);
    let west = 180, east = -180, south = 90, north = -90, valid = 0;
    const centre = disk ? G.unproject(camera, state.width / 2, state.height / 2)?.lon
      ?? state.observation.report?.subobserver[0] ?? 0 : state.centerLon;
    let low = Infinity, high = -Infinity;
    const grid = observing() ? 10 : disk ? 5 : 4;
    for (let row = 0; row <= grid; row += 1) {
      for (let col = 0; col <= grid; col += 1) {
        const geo = G.unproject(camera,
          state.width * col / grid, state.height * row / grid);
        if (!geo) continue;
        valid += 1;
        const delta = G.wrapLon(geo.lon - centre);
        low = Math.min(low, delta);
        high = Math.max(high, delta);
        south = Math.min(south, geo.lat);
        north = Math.max(north, geo.lat);
      }
    }
    if (valid < 4 || !(high > low) || (!pole && high - low > 330)) return null;
    const span = high - low;
    const padLon = Math.max(0.2, span * 0.10);
    const padLat = Math.max(0.2, (north - south) * 0.10);
    west = centre + low - padLon;
    east = centre + high + padLon;
    south = clamp(south - padLat, -90, 90);
    north = clamp(north + padLat, -90, 90);
    if (pole) {
      // A polar cap spans all longitudes even when the sample grid misses
      // the pole. Request complete tile rows, independent of the roll angle.
      west = -180;
      east = 180;
      if (pole > 0) north = 90;
      else south = -90;
    }

    let z = disk
      ? Math.round(3 + Math.log2(Math.max(1, camera.globe.zoom)))
      : Math.round(state.zoom + 1);
    z = clamp(z, 3, maxZoom);
    while (z >= 3) {
      const cols = Math.pow(2, z + 1);
      const rows = Math.pow(2, z);
      const tw = 360 / cols;
      const th = 180 / rows;
      let x0 = Math.floor((west + 180) / tw);
      let x1 = Math.floor((east + 180 - 1e-9) / tw);
      let y0 = Math.floor((90 - north) / th);
      let y1 = Math.floor((90 - south - 1e-9) / th);
      y0 = clamp(y0, 0, rows - 1);
      y1 = clamp(y1, y0, rows - 1);
      const across = x1 - x0 + 1;
      const down = y1 - y0 + 1;
      const maxAcross = disk ? 32 : 6;
      if (across <= maxAcross && down <= 6 && across * down <= 36) {
        return {
          z, x0, x1, y0, y1,
          bounds: {
            west: -180 + x0 * tw,
            east: -180 + (x1 + 1) * tw,
            north: 90 - y0 * th,
            south: 90 - (y1 + 1) * th,
            whole: false,
          },
        };
      }
      z -= 1;
    }
    return null;
  }

  function detailForView() {
    const spec = sourceSpec();
    const slot = state.detailSource;
    if (spec && !state.interacting) ensureSource(slot, spec);
    else slot.pending = null;
    return spec && slot.pixels ? slot : null;
  }

  function ensureWorldSource(maxZoom) {
    // Prioritize a complete, eight-tile preview before the detailed world texture.
    const z = Math.min(state.source.pixels ? (state.basemap === 'lunar' ? 3 : 2) : 1, maxZoom);
    ensureSource(state.source, {
      z, x0: 0, x1: 2 ** (z + 1) - 1, y0: 0, y1: 2 ** z - 1,
      bounds: { west: -180, east: 180, north: 90, south: -90 },
    }, true);
    return state.source;
  }

  async function ensureSource(slot, spec, world = false) {
    if (!spec) return;
    const key = [spec.z, spec.x0, spec.x1, spec.y0, spec.y1].join(':');
    if (slot.key === key) { slot.pending = null; return; }
    if (slot.pending?.key === key || slot.failedKey === key) return;
    slot.failedKey = null;
    const request = { key, tiles: new Set() };
    const generation = state.planetGeneration;
    slot.pending = request;
    const current = () => generation === state.planetGeneration &&
      slot.pending === request && slot === (world ? state.source : state.detailSource);
    const cols = spec.x1 - spec.x0 + 1;
    const rows = spec.y1 - spec.y0 + 1;
    const jobs = [];
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const x = spec.x0 + col;
        const y = spec.y0 + row;
        jobs.push(loadTile(spec.z, x, y, request.tiles).then(async (image) => {
          if (image) return { image, sx: 0, sy: 0, size: image.width };
          for (let level = spec.z - 1; world && level >= 0 && current(); level -= 1) {
            const scale = 2 ** (spec.z - level);
            await loadTile(level, Math.floor(x / scale), Math.floor(y / scale), request.tiles);
            const parent = parentTile(spec.z, x, y);
            if (parent) return parent;
          }
          return null;
        }));
      }
    }
    try {
      const tiles = await Promise.all(jobs);
      if (!current()) return;
      if (tiles.some((tile) => !tile)) throw new Error('底图瓦片读取失败');
      const layer = document.createElement('canvas');
      const size = Math.max(...tiles.map(tile => tile.size));
      layer.width = cols * size;
      layer.height = rows * size;
      const layerContext = layer.getContext('2d', { alpha: false, willReadFrequently: true });
      for (const [i, tile] of tiles.entries()) {
        layerContext.drawImage(tile.image, tile.sx, tile.sy, tile.size, tile.size,
          i % cols * size, Math.floor(i / cols) * size, size, size);
      }
      slot.pixels = layerContext.getImageData(0, 0, layer.width, layer.height);
      slot.key = key;
      slot.bounds = spec.bounds;
      if (world) slot.canvas = layer;
      slot.error = '';
    } catch (error) {
      if (!current()) return;
      slot.failedKey = key;
      slot.error = String(error);
    } finally {
      if (current()) {
        slot.pending = null;
        state.projected.key = '';
        requestRender();
      }
    }
  }

  function textureColumn(source, lon) {
    if (!source?.pixels) return -1;
    const { west, east } = source.bounds;
    const u = (((lon - west) % 360) + 360) % 360 / (east - west);
    return u < 1 ? Math.floor(u * source.pixels.width) : -1;
  }

  function textureRow(source, lat) {
    if (!source?.pixels) return -1;
    const { north, south } = source.bounds;
    if (lat > north || lat < south) return -1;
    return Math.min(source.pixels.height - 1, Math.floor((north - lat) / (north - south) * source.pixels.height));
  }

  function paintRasterPixel(output, offset, pixels, x, y, gain) {
    const sample = (y * pixels.width + x) * 4;
    output[offset] = pixels.data[sample] * gain;
    output[offset + 1] = pixels.data[sample + 1] * gain;
    output[offset + 2] = pixels.data[sample + 2] * gain;
    output[offset + 3] = 255;
  }

  function paintMercator(width, height, world, detail, gain) {
    const image = ctx.createImageData(width, height);
    const scale = width / state.width;
    const worldW = G.worldWidth(view()) * scale;
    const pxPerRad = worldW / (Math.PI * 2);
    const lowX = new Int32Array(width).fill(-1);
    const highX = new Int32Array(width).fill(-1);
    for (let x = 0; x < width; x += 1) {
      const fraction = (x + 0.5 - width / 2) / worldW;
      if (Math.abs(fraction) >= 0.5) continue;
      const lon = state.centerLon + fraction * 360;
      lowX[x] = textureColumn(world, lon);
      highX[x] = textureColumn(detail, lon);
    }
    const m0 = G.mercatorY(state.centerLat);
    const pxPerRadY = pxPerRad * (height / state.height) / scale;
    for (let y = 0; y < height; y += 1) {
      const m = m0 - (y + 0.5 - height / 2) / pxPerRadY;
      if (Math.abs(m) > Math.PI) continue;
      const lat = G.mercatorLat(m);
      const lowY = textureRow(world, lat);
      const highY = textureRow(detail, lat);
      for (let x = 0; x < width; x += 1) {
        if (lowX[x] < 0) continue;
        const offset = (y * width + x) * 4;
        if (highY >= 0 && highX[x] >= 0) {
          paintRasterPixel(image.data, offset, detail.pixels, highX[x], highY, gain);
        } else {
          paintRasterPixel(image.data, offset, world.pixels, lowX[x], lowY, gain);
        }
      }
    }
    return image;
  }

  function paintGlobe(width, height, world, detail, gain) {
    const image = ctx.createImageData(width, height);
    const out = image.data;
    const camera = view();
    const basis = G.diskBasis(camera);
    const radius = G.globeRadius(camera);
    const shadeLimb = !state.lighting && !state.lowSun;
    const scaledRadius = radius * (width / state.width);
    const cx = width / 2;
    const cy = height / 2;
    const scaledRadiusY = radius * (height / state.height);
    const x0 = Math.max(0, Math.floor(cx - scaledRadius - 1));
    const x1 = Math.min(width - 1, Math.ceil(cx + scaledRadius + 1));
    const y0 = Math.max(0, Math.floor(cy - scaledRadiusY - 1));
    const y1 = Math.min(height - 1, Math.ceil(cy + scaledRadiusY + 1));
    const inv = 1 / Math.max(1e-9, scaledRadius);
    for (let y = y0; y <= y1; y += 1) {
      const ny = (cy - (y + 0.5)) / scaledRadiusY;
      const ny2 = ny * ny;
      if (ny2 > 1) continue;
      const row = y * width * 4;
      for (let x = x0; x <= x1; x += 1) {
        const nx = (x + 0.5 - cx) * inv;
        const rho2 = nx * nx + ny2;
        if (rho2 > 1) continue;
        const nz = Math.sqrt(1 - rho2);
        const vx = basis.east[0] * nx + basis.north[0] * ny + basis.up[0] * nz;
        const vy = basis.east[1] * nx + basis.north[1] * ny + basis.up[1] * nz;
        const vz = basis.east[2] * nx + basis.north[2] * ny + basis.up[2] * nz;
        const lon = Math.atan2(vy, vx) * R2D;
        const lat = Math.asin(clamp(vz, -1, 1)) * R2D;
        const sx = textureColumn(detail, lon);
        const sy = textureRow(detail, lat);
        const offset = row + x * 4;
        // A soft falloff gives the unlit texture depth, without altering
        // elevation colours or multiplying the directional lighting modes.
        const light = shadeLimb ? gain * (.72 + .28 * nz) : gain;
        if (sx >= 0 && sy >= 0) {
          paintRasterPixel(out, offset, detail.pixels, sx, sy, light);
        } else {
          paintRasterPixel(out, offset, world.pixels, textureColumn(world, lon), textureRow(world, lat), light);
        }
      }
    }
    return image;
  }

  function drawLunarSurface(camera, {lowSun, dynamic, terrain}) {
    if (state.planet !== 'moon' || !G.isDisk(camera) || state.elevation.enabled) return false;
    const obs = state.observation;
    if (terrain && (!state.elevation.dem || (dynamic && !obs.report))) return false;
    if (!state.health.cache?.available) return false;
    try {
      if (lunarRenderer === undefined) {
        lunarRenderer = O.createLunarRenderer();
        lunarRenderer?.canvas.addEventListener('webglcontextlost', () => {
          lunarRenderer = null;
          state.projected = {key: '', canvas: null};
          requestRender();
        }, {once: true});
      }
      if (!lunarRenderer) return false;
      const world = ensureWorldSource(state.health.cache.max_zoom);
      if (!world.pixels) return false;
      const detail = detailForView();
      const needsDEM = terrain || (slopePhase() && loadElevationDEM());
      const slopes = needsDEM ? state.elevation.dem : null;
      const phase = observing() && obs.phase;
      const sun = phase || dynamic ? obs.report.sun : null;
      const direction = lowSun ? state.direction : '';
      const limb = !observing() && !terrain;
      const basis = G.diskBasis(camera);
      const center = G.diskCenter(camera), radius = G.globeRadius(camera);
      // Bound the framebuffer copy into the labelled 2D layer on large
      // displays. Labels and coordinate picking stay in full CSS resolution.
      const budget = state.interacting ? 480000 : 3200000;
      const scale = Math.min(state.interacting ? 1 : state.dpr, Math.sqrt(budget / (state.width * state.height)));
      const width = Math.max(1, Math.round(state.width * scale)), height = Math.max(1, Math.round(state.height * scale));
      const key = ['moon', camera.projection, width, height, radius, center.x, center.y,
        basis.east, basis.north, basis.up, world?.key, detail?.key, limb, phase, terrain, direction,
        sun, darkGain(), state.brightness, slopes && state.elevation.demRequest].join('|');
      if (key !== state.projected.key) {
        const sx = width / state.width, sy = height / state.height;
        const layer = lunarRenderer.draw({
          width, height, cx: center.x * sx, cy: center.y * sy, radius: radius * sx, radiusY: radius * sy,
          basis, surface: world?.pixels || null, detail, slopes: slopes || null, phase, sun, limb, terrain, direction,
          darkside: phase ? darkGain() : 0, radiusKm: camera.radiusKm, brightness: state.brightness,
        });
        if (!layer) return false;
        state.projected = {key, canvas: layer, demRequest: slopes ? state.elevation.demRequest : null};
      }
      setLoading(observing() && obs.request ? '更新观测星历…' : '');
      ctx.drawImage(state.projected.canvas, 0, 0, state.width, state.height);
      return true;
    } catch (error) {
      console.warn('月面改用 Canvas 绘制', error);
      lunarRenderer = null;
      state.projected = {key: '', canvas: null};
      return false;
    }
  }

  function rasterScale(camera) {
    if (state.planet !== 'moon' || !G.isDisk(camera)) return state.interacting ? .6 : state.dpr;
    // Bound the CPU path by pixel count, independently of display density.
    const budget = state.interacting ? (observing() ? 105000 : 230000) : 900000;
    return Math.min(1, Math.sqrt(budget / (state.width * state.height)));
  }

  function drawProjected() {
    const cache = state.health?.cache;
    if (!cache?.available) return;
    const world = ensureWorldSource(cache.max_zoom);
    if (!world.pixels) {
      setLoading(world.error || '载入底图…');
      return;
    }
    setLoading('');
    const detail = detailForView();
    const camera = view();
    const resolution = rasterScale(camera);
    const width = Math.max(1, Math.round(state.width * resolution));
    const height = Math.max(1, Math.round(state.height * resolution));
    const cacheKey = [
      state.projection, state.centerLon, state.centerLat, state.zoom, state.globe.lon,
      state.globe.lat, state.globe.roll, state.globe.zoom, state.lighting, state.lowSun,
      world.key, detail?.key, state.brightness,
      width, height,
    ].join('|');
    if (state.projected.key !== cacheKey) {
      const paint = state.projection === 'mercator' ? paintMercator : paintGlobe;
      paintProjected(cacheKey, paint(width, height, world, detail, state.brightness));
    }
    ctx.drawImage(state.projected.canvas, 0, 0, state.width, state.height);
  }

  function paintProjected(key, image) {
    const previous = state.projected.canvas;
    const layer = previous && previous !== lunarRenderer?.canvas ? previous : document.createElement('canvas');
    if (layer.width !== image.width) layer.width = image.width;
    if (layer.height !== image.height) layer.height = image.height;
    layer.getContext('2d').putImageData(image, 0, 0);
    state.projected = { key, canvas: layer };
  }

  function drawGlobeRim() {
    const camera = view();
    ctx.save();
    ctx.strokeStyle = 'rgba(180, 191, 205, .28)';
    ctx.beginPath();
    ctx.arc(state.width / 2, state.height / 2, G.globeRadius(camera), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  /* ── graticule and geometry marks ─────────────────────────────────── */

  function graticuleStep() {
    if (state.graticuleSpacing) return state.graticuleSpacing;
    if (state.projection === 'globe') {
      return state.globe.zoom >= 8 ? 10 : state.globe.zoom >= 4 ? 15
        : state.globe.zoom >= 2 ? 30 : 60;
    }
    return state.zoom >= 5 ? 10 : state.zoom >= 3 ? 30 : 60;
  }

  function graticuleParallels(step) {
    const n = Math.ceil(90 / step) - 1;
    return Array.from({length: n * 2 + 1}, (_, i) => (i - n) * step);
  }

  function appendPath(path, parts) {
    for (const part of parts) {
      path.moveTo(part[0].x, part[0].y);
      for (let i = 1; i < part.length; i++) path.lineTo(part[i].x, part[i].y);
    }
    return path;
  }

  function projectPath(points, close, camera) {
    return appendPath(new Path2D(), G.projectedPaths(camera, points, close));
  }

  function drawGraticule() {
    drawSolarMarks();
    if (!state.marks.graticule && !state.marks.equator && !state.marks.meridian) {
      drawPoleMarks();
      return;
    }
    const step = graticuleStep();
    const camera = view();
    const globe = G.isDisk(camera);
    const latLimit = globe ? 89.5 : 85;
    ctx.save();
    clipToMap(ctx, camera);
    if (state.marks.graticule) {
      ctx.strokeStyle = globe ? 'rgba(160, 185, 215, .16)' : 'rgba(160, 185, 215, .14)';
      ctx.lineWidth = 0.8;
      for (let lon = -180; lon < 180; lon += step) {
        const points = [];
        for (let lat = -latLimit; lat <= latLimit; lat += 3) points.push([lon, lat]);
        ctx.stroke(projectPath(points, false, camera));
      }
      for (const lat of graticuleParallels(step)) {
        const points = [];
        for (let lon = -180; lon <= 180; lon += 3) points.push([lon, lat]);
        ctx.stroke(projectPath(points, false, camera));
      }
    }
    if (state.marks.equator) {
      ctx.strokeStyle = 'rgba(240, 163, 107, .42)';
      ctx.lineWidth = 1.1;
      const points = [];
      for (let lon = -180; lon <= 180; lon += 2) points.push([lon, 0]);
      ctx.stroke(projectPath(points, false, camera));
    }
    if (state.marks.meridian) {
      ctx.strokeStyle = 'rgba(127, 178, 255, .35)';
      ctx.lineWidth = 1;
      const points = [];
      for (let lat = -latLimit; lat <= latLimit; lat += 2) points.push([0, lat]);
      ctx.stroke(projectPath(points, false, camera));
    }
    ctx.restore();
    drawGraticuleLabels(step);
    drawPoleMarks();
  }

  function drawGraticuleLabels(step) {
    if (!state.marks.graticule || G.isDisk(view())) return;
    const camera = view();
    const bounds = G.mapBounds(camera);
    const left = Math.max(0, bounds.left);
    const right = Math.min(state.width, bounds.left + bounds.width);
    const top = Math.max(0, bounds.top);
    const bottom = Math.min(state.height, bounds.top + bounds.height);
    ctx.save();
    ctx.fillStyle = 'rgba(171, 188, 210, .55)';
    ctx.font = '9px "PingFang SC", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const topY = top >= 12 ? top - 12 : top + 4;
    for (let lon = -180; lon < 180; lon += step) {
      if (lon % (step * 2) !== 0 && step < 30) continue;
      const point = G.project(camera, lon, state.centerLat, 0);
      if (point.x < left + 20 || point.x > right - 20) continue;
      ctx.fillText(G.formatLon(lon === -180 ? 180 : lon), point.x, topY);
    }
    ctx.textAlign = left >= 44 ? 'right' : 'left';
    ctx.textBaseline = 'middle';
    for (const lat of graticuleParallels(step)) {
      const point = G.project(camera, state.centerLon, lat, 0);
      if (point.y < top + 12 || point.y > bottom - 12) continue;
      ctx.fillText(G.formatLat(lat), left >= 44 ? left - 5 : left + 6, point.y);
    }
    ctx.restore();
  }

  function drawPoleMarks() {
    if (!state.marks.poles) return;
    for (const [lat, text] of [[90, 'N'], [-90, 'S']]) {
      if (state.projection === 'mercator' && Math.abs(lat) > 85) continue;
      const point = G.project(view(), state.centerLon, lat, 0);
      if (!point.visible || point.y < 4 || point.y > state.height - 4) continue;
      ctx.save();
      ctx.fillStyle = 'rgba(220, 228, 238, .72)';
      ctx.font = '600 10px "PingFang SC", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.beginPath();
      ctx.arc(point.x, point.y, 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillText(text, point.x, point.y + (lat > 0 ? 10 : -10));
      ctx.restore();
    }
  }

  /* ── labels ────────────────────────────────────────────────────────── */

  // Several Venus records describe only an extent along one parallel or
  // meridian. Keep these guides distinct from a surveyed trace.
  function isExtentGuide(feature) {
    if (state.planet !== 'venus') return false;
    const shape = feature.outline;
    const line = shape?.type === 'LineString' ? shape.coordinates :
      shape?.type === 'MultiLineString' && shape.coordinates.length === 1 ? shape.coordinates[0] : null;
    return line?.length === 2 && (line[0][0] === line[1][0] || line[0][1] === line[1][1]);
  }

  function visibleFeatureList(camera, frame, zoom, layout) {
    const rows = [];
    const hideNight = observing() && state.observation.phase && !state.observation.nightLabels;
    const disk = G.isDisk(camera);
    if (disk && !G.diskBasis(camera)) return rows;
    const lunar = state.planet === 'moon', satellites = $('satellites').checked;
    const maximum = state.density >= MAX_DENSITY;
    const elevation = state.elevation.enabled;
    if (!layout && (state.densitySource !== state.features || state.gateDensity !== state.density ||
        state.gateElevation !== elevation)) {
      state.densitySource = state.features;
      state.gateDensity = state.density;
      state.gateElevation = elevation;
      state.densityGate = L.densityGateSet(state.features, state.density, elevation);
    }
    const minimumSize = Math.max(1, 4 + 18 * (1 - state.density));
    for (const feature of state.features) {
      const selected = feature === state.selected;
      const target = state.searchTarget != null && feature.id === state.searchTarget;
      const tags = featureTags.matches.get(feature.id);
      const forced = target || !!tags;
      if (!forced && (featureTags.only || !state.labels || !state.active.has(feature.class))) continue;
      const satellite = lunar && feature.class === 'crater' && /\s([A-Z])$/.exec(feature.name_en)?.[1];
      if (!forced && satellite && !satellites) continue;
      const position = feature.label_center || feature;
      let point = G.project(camera, position.lon, position.lat);
      const night = (hideNight || (layout && lunarPhase())) && daylight(position) < 0;
      if (!selected && !tags && hideNight && night) continue;
      const apparentPx = Math.max(0, Number(feature.diameter_km) || 0) / G.kmPerPixel(camera, feature.lat);
      const partial = !point.visible;
      if (partial) {
        if (!state.outlines || !feature.outline || apparentPx < 40 || state.detachedOutlines.has(feature) ||
            point.x < -apparentPx || point.x > camera.width + apparentPx ||
            point.y < -apparentPx || point.y > camera.height + apparentPx ||
            (disk && point.depth < -apparentPx / point.radius)) continue;
        const closed = !feature.outline.type?.includes('LineString');
        const paths = outlinePaths(feature).flatMap(line => G.projectedOutline(camera, line, closed, outlineSun()));
        point = L.edgeAnchor(paths, frame);
        if (!point) continue;
      }
      const kind = String(feature.kind || '').split(',')[0].trim().toLowerCase();
      const region = REGION_KINDS.has(layout ? feature.class : kind);
      const size = disk ? apparentPx * Math.sqrt(point.depth) : apparentPx;
      const pointOnly = POINT_CLASSES.has(feature.class) || !feature.diameter_km;
      const landmark = state.emphasis.has(feature.class) || (!layout && feature.priority === 'landmark' && !satellite);
      let score;
      if (layout) {
        if (!forced && !selected && !landmark && (!layout.labels || (!pointOnly && apparentPx / 2 < layout.minRadius))) continue;
        const centre = 1 - Math.hypot(2 * point.x - camera.width, 2 * point.y - camera.height) /
          Math.hypot(camera.width, camera.height);
        score = L.lunarScore(kind, apparentPx / 2, layout.font, feature.priority, centre, !night);
      } else {
        if (!forced && (state.density === 0 || (!selected && !landmark && !region && size < 50 &&
            !state.densityGate.has(feature)))) continue;
        const threshold = minimumSize * (1 - .5 * Math.max(0, L.prominence(feature, elevation) - .4));
        if (!forced && !selected && !landmark && !maximum &&
            (pointOnly ? zoom < 2 && state.density < 0.9 : size < threshold)) continue;
        score = L.labelScore(feature, size, elevation) - 25 * (1 - point.depth) ** 2
          + (region ? 10 : 0) - (partial ? 8 : 0);
      }
      rows.push({ feature, point, kind, region, apparentPx, score, selected, landmark, target, tags, partial, satellite, night,
        detached: state.detachedOutlines.has(feature), guide: isExtentGuide(feature) });
    }
    rows.sort((a, b) => Number(b.selected) - Number(a.selected) || Number(!!b.tags) - Number(!!a.tags)
      || Number(b.landmark) - Number(a.landmark) || b.score - a.score);
    return layout ? L.lunarOrder(rows, layout.overview, zoom) : rows;
  }

  function captionPaths(row, camera) {
    const feature = row.feature;
    const type = feature.outline?.type;
    if (!state.follow || !type || row.detached || row.guide) return [];
    if (type === 'LineString' || type === 'MultiLineString') {
      return outlinePaths(feature).flatMap(line => G.projectedOutline(camera, line, false, outlineSun()));
    }
    if (!LINE_KINDS.has(row.kind) && !['mons', 'sulcus', 'serpens', 'scopulus'].includes(row.kind)) return [];
    const polygons = type === 'MultiPolygon' ? feature.outline.coordinates
      : type === 'Polygon' ? [feature.outline.coordinates] : [];
    return polygons.flatMap(polygon => G.projectedOutline(camera, polygon[0], true, outlineSun()))
      .map(L.centreline).filter(Boolean);
  }

  function layoutLabel(row, camera, frame, occupied, zoom, previous, layout) {
    const format = layout || row.target || (row.selected && state.fullSelected) ? 'full' : state.nameFormat;
    const variants = row.satellite && $('satellite-full').getAttribute('aria-pressed') === 'false' && !row.target && !row.selected
      ? [[row.satellite]] : L.captionVariants(state.captionNames.get(row.feature), state.language, format, zoom);
    let fontSize = state.font || labelScale * (row.landmark || row.region ? 13.5 : row.apparentPx > 80 ? 12.5 : 11.5);
    if (layout) {
      fontSize = layout.font + (row.feature.class === 'mare' ? 2 : 0);
      if (row.kind === 'crater') {
        fontSize += (row.satellite ? -.5 : .5) * layout.emphasis;
        if (state.language !== 'en' && variants[0]?.[0] === row.feature.name_zh) {
          variants[0][0] = L.craterName(variants[0][0], row.feature.name_en, layout.suffix);
        }
      }
    }
    const style = !layout && LINE_KINDS.has(row.kind) ? 'italic' : 'normal';
    const weight = layout ? (row.selected || state.bold ? 700 : 400) : row.landmark || state.bold ? 650 : row.region ? 550 : 450;
    const maxWidth = frame.right - frame.left - 5;
    if (maxWidth <= 0 || !variants.length) return null;
    const paths = variants[0].length === 1 ? captionPaths(row, camera) : [];
    const avoid = state.avoid && state.density <= 3;
    const makeLine = (text, size) => {
      const font = style + ' ' + weight + ' ' + size + 'px "PingFang SC", "Noto Sans SC", system-ui, sans-serif';
      ctx.font = font;
      const width = ctx.measureText(text).width;
      let spacing = 0;
      if (!layout && row.region && state.spreadNames && width < maxWidth) {
        const room = Math.min(row.apparentPx * 0.65, maxWidth) - width;
        spacing = clamp(room / text.length, 0, size * 0.16);
        if (spacing && !('letterSpacing' in ctx)) {
          // Older WebKit canvases can still use measured hair spaces.
          const spaced = Array.from(text).join('\u200a');
          const measured = ctx.measureText(spaced).width;
          if (measured <= width + room) return {text: spaced, font, spacing: 0, width: measured, height: size * 1.25};
          spacing = 0;
        }
      }
      return {text, font, spacing, width: width + spacing * text.length, height: size * 1.25};
    };
    const place = (lines, text) => {
      const width = Math.max(...lines.map(line => line.width));
      const height = lines.reduce((sum, line) => sum + line.height, 0);
      if (width <= 0 || width > maxWidth) return null;
      if (layout?.overview && !row.selected && !row.target && !row.tags) {
        const prior = previous && !previous.along && previous.text === text &&
          (!row.region || previous.centered === layout.centerRegions) ? previous : null;
        const chosen = L.lunarSlot(row, width, height, frame, occupied, layout, prior);
        return chosen && {...chosen, width, height, text, lines, ...row};
      }
      const centerCrater = row.kind === 'crater' && row.apparentPx > (layout ? layout.outlineRadius * 2 : width * 1.5);
      const centered = row.region && (!layout || layout.centerRegions) || centerCrater;
      const candidates = L.positions(row.point, width, height, centered);
      // Reuse a side of the anchor across camera and density changes. Always
      // reproject the anchor and retest bounds, text size and collisions.
      if (previous && previous.selected === row.selected && !previous.along && previous.text === text &&
          previous.centered === candidates[0].centered) {
        const x = row.point.x + previous.x - previous.point.x;
        const y = row.point.y + previous.y - previous.point.y;
        const distance = item => (item.x - x) ** 2 + (item.y - y) ** 2;
        candidates.sort((a, b) => distance(a) - distance(b));
      }
      if (row.selected || row.partial || row.tags) {
        candidates.push(L.box(
          clamp(row.point.x, frame.left + width / 2, frame.right - width / 2),
          clamp(row.point.y - 12, frame.top + height / 2, frame.bottom - height / 2),
          width, height));
      }
      const chosen = L.choose(candidates, occupied, frame, avoid)
        || (row.selected && L.choose(candidates, occupied, frame, false));
      return chosen && { ...chosen, width, height, text, lines, ...row };
    };
    for (const names of variants) {
      const text = names.join(' · ');
      const primary = makeLine(names[0], fontSize);
      if (paths.length) {
        const along = L.pathCaption(paths, text, fontSize, ctx, frame, state.labelShift.get(row.feature.id))
          || L.alongPath(paths, primary.width, primary.height, frame);
        if (along && L.choose([along], occupied, frame, avoid)) {
          return { ...along, width: primary.width, height: primary.height, text, lines: [primary], ...row };
        }
      }
      const lines = [primary];
      if (names.length === 2) lines.push(makeLine(names[1], fontSize * 0.86));
      const wrapAt = Math.min(maxWidth * 0.42, fontSize * 10);
      const wrap = state.wrapNames && names.length === 1 && primary.width > fontSize * 5
        ? L.balancedLines(text, part => ctx.measureText(part).width) : null;
      const wrapped = wrap?.map(part => makeLine(part, fontSize));
      const options = !wrapped ? [lines] : primary.width > wrapAt ? [wrapped, lines] : [lines, wrapped];
      for (const option of options) {
        const label = place(option, text);
        if (label) return label;
      }
      // Keep a selected name readable on narrow screens without squeezing its glyphs.
      if (row.selected) {
        const shortest = wrapped || lines;
        const scale = Math.min(1, maxWidth / Math.max(...shortest.map(line => line.width)));
        const label = place(shortest.map((line, i) => makeLine(line.text,
          fontSize * scale * 0.98 * (names.length === 2 && i ? 0.86 : 1))), text);
        if (label) return label;
      }
    }
    return null;
  }

  function outlinePaths(feature) {
    const outline = feature && feature.outline;
    if (!outline) return [];
    if (outline.type === 'Circle') {
      const [lon, lat] = outline.center;
      const center = feature.label_center || {lon, lat};
      return [G.diameterCircle(center.lon, center.lat, 2 * outline.radius_km, PLANETS[state.planet].radiusKm)];
    }
    const paths = [];
    const add = (coords) => {
      if (!Array.isArray(coords) || coords.length < 2) return;
      if (!Array.isArray(coords[0])) return;
      if (typeof coords[0][0] !== 'number') return;
      paths.push(coords);
    };
    if (Array.isArray(outline)) {
      if (outline.length && Array.isArray(outline[0]) && typeof outline[0][0] === 'number') {
        add(outline);
      } else {
        for (const part of outline) add(part);
      }
      return paths;
    }
    if (typeof outline !== 'object') return paths;
    const type = outline.type;
    const coords = outline.coordinates;
    if (type === 'LineString') add(coords);
    else if (type === 'MultiLineString') for (const part of coords || []) add(part);
    else if (type === 'Polygon') for (const ring of coords || []) add(ring);
    else if (type === 'MultiPolygon') {
      for (const polygon of coords || []) for (const ring of polygon || []) add(ring);
    }
    return paths;
  }

  function clipToMap(context, camera) {
    context.beginPath();
    if (G.isDisk(camera)) {
      const center = G.diskCenter(camera);
      context.arc(center.x, center.y, G.globeRadius(camera), 0, Math.PI * 2);
    } else {
      const bounds = G.mapBounds(camera);
      context.rect(bounds.left, bounds.top, bounds.width, bounds.height);
    }
    context.clip();
  }

  function outlineSun() {
    return observing() && state.observation.phase && !state.observation.nightLabels
      ? state.observation.report?.sun : null;
  }

  function drawFeatureGeometry(row, camera, zoom, layout) {
    const { feature, selected, apparentPx, colours } = row;
    if ($('outline-style').value === 'none' || !outlineAllowed(row)) return;
    const focused = state.hover === feature || colours.highlight || row.partial;
    const closed = ['Polygon', 'MultiPolygon', 'Circle'].includes(feature.outline?.type);
    const simple = !layout && $('simplify-outlines').checked && !focused;
    const showOutline = state.outlines && !row.detached && !(simple && row.guide);
    let paths = showOutline ? outlinePaths(feature) : [];
    let alpha = focused ? 0.95 : 0.62;
    let ring = feature.outline_source === 'diameter';
    if (layout && showOutline && feature.class === 'mare' && layout.round && feature.diameter_km) {
      paths = [G.diameterCircle(feature.lon, feature.lat, feature.diameter_km, camera.radiusKm)];
    }
    if (paths.length && (focused || apparentPx >= (layout ? 2 * layout.outlineRadius : 20))) {
      if (simple && row.kind !== 'crater') {
        // Broad nomenclature regions overlap and often span the whole view.
        // Keep their names at overview scale and introduce local outlines first.
        if (zoom < 2 && closed && (row.region || apparentPx > Math.min(camera.width, camera.height) * .18)
            && !row.landmark) return;
        if (row.point.depth < .28 && !row.landmark) return;
        alpha = closed ? (row.region ? .28 : .37) : .5;
        if (row.landmark) alpha = .48;
      }
    } else if (!layout && (state.rings || (selected && row.kind === 'crater' && state.outlines && !row.detached))
        && apparentPx >= 8) {
      ring = true;
      const center = feature.label_center || feature;
      paths = [G.diameterCircle(center.lon, center.lat, feature.diameter_km, camera.radiusKm)];
    } else return;

    const sun = outlineSun();
    const path = new Path2D();
    for (const line of paths) {
      appendPath(path, G.projectedOutline(camera, line, closed || ring, sun));
    }
    ctx.save();
    clipToMap(ctx, camera);
    ctx.strokeStyle = colours.rim;
    ctx.lineWidth = Math.max(0.6, $('outline-width').valueAsNumber || 1) + (focused ? 1 : 0);
    ctx.lineJoin = 'round';
    ctx.globalAlpha = layout ? (row.night ? .5 : 1) : alpha;
    ctx.setLineDash(ring || row.guide ? [3, 4] : {dash: [6, 4], dot: [1.5, 3]}[$('outline-style').value] || []);
    if (layout) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineWidth += 1.1;
      ctx.strokeStyle = 'rgba(12,14,20,.55)';
      ctx.stroke(path);
      ctx.restore();
    }
    if (focused && row.guide && !ring) {
      // The light guide colour otherwise disappears on Venus's orange surface.
      ctx.save();
      ctx.lineWidth += 2;
      ctx.strokeStyle = 'rgba(0,0,0,.75)';
      ctx.stroke(path);
      ctx.restore();
    }
    ctx.stroke(path);
    ctx.restore();
    return true;
  }

  function drawMarker(point, colour, highlight, shape) {
    ctx.save();
    ctx.shadowColor = highlight ? colour : 'transparent';
    ctx.shadowBlur = highlight ? 7 : 0;
    ctx.fillStyle = colour;
    ctx.beginPath();
    if (shape === 'statio') {
      ctx.moveTo(point.x - 3, point.y);
      ctx.lineTo(point.x + 3, point.y);
      ctx.moveTo(point.x, point.y - 3);
      ctx.lineTo(point.x, point.y + 3);
      ctx.strokeStyle = colour;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
      return;
    }
    if (shape === 'mons' || shape === 'dorsum') {
      ctx.moveTo(point.x, point.y - 3);
      ctx.lineTo(point.x - 3, point.y + 2);
      ctx.lineTo(point.x + 3, point.y + 2);
      ctx.closePath();
    } else ctx.arc(point.x, point.y, highlight ? 3.4 : 2, 0, Math.PI * 2);
    ctx.fill();
    if (state.markerStrokeWidth) {
      ctx.strokeStyle = state.markerStroke;
      ctx.lineWidth = state.markerStrokeWidth + (highlight ? 0.8 : 0);
      ctx.stroke();
    }
    ctx.restore();
  }

  function paintLabel(item, layout) {
    const { point, lines, x, y, width, height, angle, selected } = item;
    const { ink, glow, marker, highlight } = item.colours;
    if (item.spots) {
      ctx.save();
      ctx.font = lines[0].font;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = state.strokeWidth * (layout ? 1 : 2);
      ctx.strokeStyle = state.textStroke;
      ctx.fillStyle = ink;
      for (const spot of item.spots) {
        ctx.save();
        ctx.translate(spot.x, spot.y);
        ctx.rotate(spot.angle);
        if (state.strokeWidth) ctx.strokeText(spot.char, 0, 0);
        if (highlight) {
          ctx.shadowColor = glow;
          ctx.shadowBlur = 8;
        }
        ctx.fillText(spot.char, 0, 0);
        ctx.restore();
      }
      ctx.restore();
      return;
    }
    const nearX = clamp(point.x, x - width / 2, x + width / 2);
    const nearY = clamp(point.y, y - height / 2, y + height / 2);
    const distance = Math.hypot(nearX - point.x, nearY - point.y);
    ctx.save();
    if (!item.along && !item.centered && (selected || distance > (layout ? layout.font * 1.2 : 11))) {
      ctx.beginPath();
      ctx.moveTo(point.x, point.y);
      ctx.lineTo(nearX, nearY);
      ctx.strokeStyle = ink;
      ctx.lineWidth = 0.8;
      ctx.globalAlpha *= highlight ? 0.8 : 0.45;
      ctx.stroke();
      ctx.globalAlpha = layout && item.night ? .5 : 1;
    }
    if (!item.partial && !item.tags && !item.along && (!item.centered || selected) &&
        !(layout && item.outlined && !highlight)) drawMarker(point, marker, highlight, layout && item.feature.class);
    ctx.translate(x, y);
    if (angle) ctx.rotate(angle);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = state.strokeWidth * (layout ? 1 : 2);
    ctx.strokeStyle = state.textStroke;
    ctx.fillStyle = ink;
    let top = -height / 2;
    for (const line of lines) {
      ctx.font = line.font;
      if ('letterSpacing' in ctx) ctx.letterSpacing = line.spacing + 'px';
      const baseline = top + line.height / 2;
      if (state.strokeWidth) ctx.strokeText(line.text, 0, baseline);
      if (highlight) {
        ctx.shadowColor = glow;
        ctx.shadowBlur = 8;
      }
      ctx.fillText(line.text, 0, baseline);
      ctx.shadowBlur = 0;
      top += line.height;
    }
    ctx.restore();
  }

  function drawTags(row) {
    if (row.partial) return;
    const {x, y} = row.point;
    for (const [i, tag] of row.tags.entries()) {
      const radius = 7 + i * 3;
      if (tag.shape === 'native' && !i) {
        drawMarker(row.point, tag.color, true);
        continue;
      }
      ctx.save();
      ctx.translate(x, y);
      ctx.beginPath();
      if (tag.shape === 'square') ctx.rect(-radius, -radius, radius * 2, radius * 2);
      else if (tag.shape === 'cross') {
        ctx.moveTo(-radius, 0); ctx.lineTo(radius, 0);
        ctx.moveTo(0, -radius); ctx.lineTo(0, radius);
      } else if (tag.shape === 'circle' || tag.shape === 'native') ctx.arc(0, 0, radius, 0, Math.PI * 2);
      else {
        const n = tag.shape === 'star' ? 10 : tag.shape === 'diamond' ? 4 : 3;
        for (let j = 0; j < n; j++) {
          const r = n === 10 && j % 2 ? radius * .48 : radius;
          const a = 2 * Math.PI * j / n;
          ctx.lineTo(Math.sin(a) * r, -Math.cos(a) * r);
        }
        ctx.closePath();
      }
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = '#000a';
      ctx.stroke();
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = tag.color;
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawLabels() {
    const previous = state.labelHits;
    state.labelHits = [];
    state.tagHits = [];
    if ((!state.labels && state.searchTarget == null && !featureTags.matches.size) || !state.features.length) return;
    const camera = view();
    const disk = G.isDisk(camera);
    const bounds = disk ? null : G.mapBounds(camera);
    const frame = {
      left: Math.max(0, bounds?.left ?? 0) + 6,
      top: Math.max(0, bounds?.top ?? 0) + 6,
      right: Math.min(state.width, bounds ? bounds.left + bounds.width : state.width) - 6,
      bottom: Math.min(state.height, bounds ? bounds.top + bounds.height : state.height) - 6,
    };
    const area = disk
      ? Math.min(state.width * state.height, Math.PI * G.globeRadius(camera) ** 2)
      : Math.min(state.width, bounds.width) * Math.min(state.height, bounds.height);
    const zoom = disk ? camera.globe.zoom : 2 ** (camera.zoom - G.fitZoom(camera));
    const layout = state.planet === 'moon' ? L.lunarLayout(Math.min(state.width, state.height),
      disk ? Math.PI * G.globeRadius(camera) ** 2 : area, state.font, state.autoDensity ? null : state.density) : null;
    if (layout) {
      layout.overview = disk && state.avoid;
      if (layout.overview && lunarPhase() && !state.observation.nightLabels) {
        const fraction = state.observation.report?.illuminated;
        if (fraction > 0) layout.labels = Math.round(layout.labels * Math.sqrt(fraction));
      }
      layout.centerRegions = $('label-region').checked;
      layout.round = $('label-round-outline').checked;
      layout.emphasis = clamp($('label-crater-emphasis').valueAsNumber || 0, 0, 8);
      layout.suffix = !$('label-crater-suffix').checked;
    }
    if (state.autoDensity) {
      const font = state.font || 12 * labelScale;
      const density = layout?.density ?? Math.round(clamp((DEFAULT_DENSITY + .08 * Math.log2(zoom)) * 12 / font,
        .3, 1) * 100) / 100;
      if (density !== state.density) {
        state.density = density;
        $('label-density').value = String(density);
        updateDensityValue();
      }
    }
    const fraction = state.nameFormat === 'smart' && state.density < 1
      ? clamp(0.6 + Math.log2(zoom) * 0.2, 0.5, 1) : 1;
    const budget = layout ? layout.labels : state.density >= MAX_DENSITY ? Infinity
      : Math.max(4, Math.round(area * state.density * fraction / 3900));
    const occupied = [];
    const origin = stage.getBoundingClientRect();
    for (const node of document.querySelectorAll('.map-find,.map-navigation,#scale-bar,#map-measure-chart,.map-readouts,#touch-detail')) {
      const rect = node.getBoundingClientRect();
      if (rect.width && rect.height) occupied.push({x: rect.left - origin.left,
        y: rect.top - origin.top, w: rect.width, h: rect.height});
    }
    // Reuse unaffected placements on selection. Reserve the expanded name first
    // so only neighbours that collide with it need new positions.
    const cached = new Map(previous.map(label => [label.feature, label]));
    const selectionOnly = state.selectionOnly;
    state.selectionOnly = false;
    const candidates = visibleFeatureList(camera, frame, zoom, layout);
    if (layout?.overview) {
      layout.future = candidates.slice(0, 60);
      layout.future.forEach((row, i) => {
        row.order = i;
        row.marker = L.lunarMarker(row, layout.font);
      });
    }
    if (featureTags.matches.size) state.tagHits = candidates.filter(row => row.tags);
    const firstPass = candidates.length;
    const spacing = !layout && state.avoid ? Math.max(0, 1 - state.density) * 128 : 0;
    for (let i = 0; i < candidates.length; i++) {
      const row = candidates[i];
      if (state.labelHits.length >= budget && !row.landmark && !row.selected && !row.tags) break;
      if (layout?.overview) {
        row.order = i;
        row.marker ||= L.lunarMarker(row, layout.font);
        if (i >= Math.max(60, budget * 2) && !row.landmark && !row.selected && !row.tags) break;
      }
      // A single high-contrast area (e.g. a polar cap) should not consume
      // the entire label budget. Revisit its neighbours if space remains.
      if (i < firstPass && spacing && !row.landmark && !row.selected && !row.target && !row.tags &&
          state.labelHits.some(hit => (hit.point.x - row.point.x) ** 2 +
            (hit.point.y - row.point.y) ** 2 < spacing ** 2)) {
        candidates.push(row);
        continue;
      }
      const old = cached.get(row.feature);
      const resize = old && state.fullSelected && old.selected !== row.selected && state.nameFormat !== 'full';
      const label = selectionOnly && old && !resize && L.choose([old], occupied, frame, state.avoid && state.density <= 3)
        ? {...old, ...row} : layoutLabel(row, camera, frame, occupied, zoom, old, layout);
      if (!label) continue;
      occupied.push(label.box);
      if (layout?.overview) occupied.push(row.marker);
      state.labelHits.push(label);
    }
    const outlineColour = $('outline-color').value;
    for (const label of state.labelHits) {
      const id = label.feature.class;
      const colour = state.classColour ? classById(id)?.colour : null;
      label.colours = L.labelColours(label.kind, colour, label.selected || state.emphasis.has(id),
        state.textColor, outlineColour);
      if (label.satellite && colour && !label.colours.highlight) label.colours.ink = colour;
      if (label.tags) {
        const ink = label.tags[0].color;
        const native = label.tags.find(g => g.shape === 'native');
        Object.assign(label.colours, {ink, glow: ink, highlight: true, rim: native?.color || ink});
      }
    }
    const backToFront = [...state.labelHits].reverse();
    for (const label of backToFront) label.outlined = drawFeatureGeometry(label, camera, zoom, layout);
    for (const row of state.tagHits) drawTags(row);
    for (const label of backToFront) {
      if (layout && label.night) ctx.globalAlpha = .5;
      paintLabel(label, layout);
      if (layout && label.night) ctx.globalAlpha = 1;
    }
  }

  function hitTest(x, y) {
    for (const row of state.tagHits) {
      if (!row.partial && Math.hypot(x - row.point.x, y - row.point.y) <= 9) return row.feature;
    }
    for (let index = 0; index < state.labelHits.length; index += 1) {
      const hit = state.labelHits[index];
      const box = hit.box;
      if (x >= box.x - 4 && x <= box.x + box.w + 4 &&
          y >= box.y - 3 && y <= box.y + box.h + 3) {
        return hit.feature;
      }
      const dx = x - hit.point.x;
      const dy = y - hit.point.y;
      if (dx * dx + dy * dy <= 81) return hit.feature;
    }
    return null;
  }

  /* ── selection and search ────────────────────────────────────────── */

  function updateCursor(feature) {
    stage.style.cursor = tools.measure.on ? 'crosshair' : feature ? 'pointer' : '';
  }

  function tag(text, cls) {
    const span = document.createElement('span');
    span.className = 'tag' + (cls ? ' ' + cls : '');
    span.textContent = text;
    return span;
  }

  const compactLayout = matchMedia('(max-width: 900px), (max-width: 950px) and (pointer: coarse)');
  function showDetail(open) {
    const panel = $('touch-detail');
    panel.hidden = !open || !compactLayout.matches || !state.selected;
    if (panel.hidden) {
      if ($('touch-pin').getAttribute('aria-pressed') !== 'true') {
        panel.classList.remove('placed');
        panel.style.removeProperty('top');
        panel.style.removeProperty('left');
      }
      return;
    }
    $('touch-fold').textContent = featureLabel(state.selected);
    $('touch-content').replaceChildren(...Array.from($('selection-info').children)
      .filter(node => !node.matches('.selection-name, .tag-editor')).map(node => node.cloneNode(true)));
    featureTags.edit($('touch-content'), state.selected);
  }

  function wireCompactControls() {
    $('exit-fullscreen').addEventListener('click', () => workspace.setMapFullscreen(false));
    $('map-copy-coords').addEventListener('click', () => copyCoords(true));
    // On narrow screens the inspector can be dragged away from the point of interest.
    const panel = $('touch-detail'), grip = $('touch-fold'), pin = $('touch-pin');
    let move = null, dragged = false;
    const place = (x, y) => {
      panel.style.left = clamp(x, 4, stage.clientWidth - panel.offsetWidth - 4) + 'px';
      panel.style.top = clamp(y, 4, stage.clientHeight - panel.offsetHeight - 4) + 'px';
    };
    grip.addEventListener('pointerdown', event => {
      dragged = false;
      if (event.button !== 0 || pin.getAttribute('aria-pressed') === 'true') return;
      move = {id: event.pointerId, x: event.clientX, y: event.clientY, left: panel.offsetLeft, top: panel.offsetTop};
      grip.setPointerCapture(event.pointerId);
    });
    grip.addEventListener('pointermove', event => {
      if (move?.id !== event.pointerId) return;
      const dx = event.clientX - move.x, dy = event.clientY - move.y;
      if (!dragged && Math.hypot(dx, dy) < 6) return;
      dragged = true;
      panel.classList.add('placed');
      place(move.left + dx, move.top + dy);
    });
    grip.addEventListener('pointercancel', () => { move = null; });
    grip.addEventListener('pointerup', () => {
      if (dragged) requestRender();
      move = null;
    });
    const fit = () => {
      if (!panel.hidden && panel.classList.contains('placed')) place(panel.offsetLeft, panel.offsetTop);
    };
    new ResizeObserver(fit).observe(panel);
    window.addEventListener('resize', fit);
    $('map-layout-reset').addEventListener('click', () => {
      panel.classList.remove('placed');
      pin.textContent = '固定';
      panel.style.removeProperty('top');
      panel.style.removeProperty('left');
      pin.setAttribute('aria-pressed', 'false');
    });
    for (const [id, side, name] of [['time-summary','left','observer'], ['phase-summary','right','planet']]) {
      $(id).addEventListener('click', () => {
        const divider = $('map-' + side + '-divider');
        if (divider.getAttribute('aria-expanded') !== 'true') divider.click();
        workspace.setMapDisclosure($('map-window-' + name + '-fold'), true);
        $('map-window-' + name).scrollIntoView({block: 'nearest'});
      });
    }
    $('touch-close').addEventListener('click', clearSelection);
    grip.addEventListener('click', event => {
      if (event.detail && dragged) return;
      workspace.setMapDisclosure(grip, $('touch-content').hidden);
      requestRender();
    });
    pin.addEventListener('click', () => {
      const locked = pin.getAttribute('aria-pressed') !== 'true';
      pin.setAttribute('aria-pressed', String(locked));
      pin.textContent = locked ? '解锁' : '固定';
    });
    compactLayout.addEventListener('change', () => showDetail(false));
  }

  function updateSelectionPanel() {
    const host = $('selection-info');
    if (!host) return;
    if (state.selectedMark) return;
    host.innerHTML = '';
    const feature = state.selected;
    if (!feature) {
      host.className = 'selection-info empty';
      host.textContent = '未选中地貌';
      showDetail(false);
      return;
    }
    host.className = 'selection-info';
    const name = document.createElement('div');
    name.className = 'selection-name';
    name.textContent = featureLabel(feature);
    host.appendChild(name);
    if (bilingual() && feature.name_en && feature.name_zh && feature.name_en !== feature.name_zh &&
        state.language === 'zh') {
      const en = document.createElement('div');
      en.className = 'selection-en';
      en.textContent = feature.name_en;
      host.appendChild(en);
    }
    const tags = document.createElement('div');
    tags.className = 'selection-tags';
    const cls = classById(feature.class);
    if (cls) tags.appendChild(tag(classLabel(cls), 'class-tag'));
    if (!cls && feature.kind) tags.appendChild(tag(feature.kind));
    if (tags.children.length) host.appendChild(tags);
    featureTags.edit(host, feature);
    const kv = document.createElement('dl');
    kv.className = 'selection-kv';
    const add = (key, value) => {
      const dt = document.createElement('dt');
      dt.textContent = key;
      const dd = document.createElement('dd');
      dd.textContent = value;
      kv.appendChild(dt);
      kv.appendChild(dd);
    };
    add('经度', G.formatLon(feature.lon));
    add('纬度', G.formatLat(feature.lat));
    if (observing() && state.observation.report) add('盘面位置', visibility(feature));
    if (feature.diameter_km > 0) add('直径', formatNumber(feature.diameter_km, feature.diameter_km < 10 ? 2 : 0) + ' km');
    if (state.detachedOutlines.has(feature)) add('轮廓', '官方轮廓与中心坐标不符，已隐藏轮廓');
    else if (feature.outline_source === 'diameter') add('轮廓', '按官方直径估算的圆形范围');
    else if (isExtentGuide(feature)) add('轮廓', '官方仅提供两个端点，虚线表示大致范围');
    else if (feature.outline_source) add('轮廓来源', feature.outline_source);
    const showingElevation = state.elevation.enabled;
    const storedElevation = state.featureElevations.get(feature.id);
    const elevation = state.health?.dem?.custom ? storedElevation : feature.elevation_m ?? storedElevation;
    if (showingElevation) add('高程', displayedElevation(feature.lon, feature.lat));
    else if (Number.isFinite(elevation)) add('高程', formatElevation(elevation));
    host.appendChild(kv);
    const source = document.createElement('details');
    source.className = 'selection-source';
    source.open = state.sourcesOpen;
    const summary = document.createElement('summary');
    summary.textContent = '命名与来源';
    source.append(summary);
    for (const text of [
      feature.origin, feature.note,
      /^\d+$/.test(feature.id) ? 'IAU / USGS · ' + feature.id : state.planet === 'moon' ? 'Tsukikage 月面目录' : '',
      feature.label_center && '标注中心已按 V5.1 坑缘校准，坐标为名录原值。',
    ]) {
      if (!text) continue;
      const line = document.createElement('p');
      line.textContent = text;
      source.append(line);
    }
    if (source.children.length > 1) host.append(source);
    if (!$('touch-detail').hidden) showDetail(true);
    if (!showingElevation && elevation === undefined) requestFeatureElevation(feature);
  }

  function restoreSelection() {
    const pending = state.pendingSelection;
    if (pending && !state.featureById.size && state.featuresRequest) return;
    selectFeature(pending ? state.featureById.get(pending.id) : null, {search: pending?.search});
  }

  function selectFeature(feature, options) {
    state.pendingSelection = null;
    state.pendingFly = null;
    const target = feature && (options?.search || feature.id === state.searchTarget) ? feature.id : null;
    state.selectionOnly = target === state.searchTarget && !state.renderQueued && !state.interacting && !options?.fly && !!state.labelHits.length;
    state.searchTarget = target;
    state.selectedMark = null;
    state.selected = feature || null;
    if (feature && options?.detail !== false) {
      workspace.setMapDisclosure($('map-window-info-fold'), true);
      setTab('selection');
    }
    updateSelectionPanel();
    if (feature) {
      const pinned = !$('touch-detail').hidden && $('touch-pin').getAttribute('aria-pressed') === 'true';
      showDetail(options?.detail !== false || pinned);
      if (options?.detail !== false) workspace.setMapDisclosure($('touch-fold'), true);
    }
    if (feature && options?.fly) flyTo(feature);
    scheduleHash();
    requestRender();
  }

  function clearSelection() {
    if (state.selected || state.selectedMark || state.pendingSelection) selectFeature(null);
  }

  async function requestFeatureElevation(feature) {
    const cache = state.featureElevations;
    if (cache.has(feature.id)) return;
    cache.set(feature.id, null);
    try {
      const response = await fetch(api(`point?lon=${feature.lon}&lat=${feature.lat}&radius=4`));
      if (!response.ok) throw new Error('高程读取失败');
      const payload = await response.json();
      if (cache !== state.featureElevations) return;
      const value = payload.elevation?.elevation_m;
      if (Number.isFinite(value)) {
        cache.set(feature.id, value);
        if (state.selected === feature && !state.elevation.enabled) {
          // A late point response must not replace a tag editor being used.
          for (const kv of document.querySelectorAll('#selection-info .selection-kv, #touch-content .selection-kv')) {
            const key = document.createElement('dt'), row = document.createElement('dd');
            key.textContent = '高程';
            row.textContent = formatElevation(value);
            kv.append(key, row);
          }
        }
      }
    } catch (error) {
      cache.delete(feature.id);
    }
  }

  function flyTo(feature) {
    stopFlight();
    if (!feature) return;
    if (feature.label_center) feature = {...feature, ...feature.label_center};
    if (observing()) {
      if (!state.observation.report || state.observation.request || state.ephemerisTimer) {
        state.pendingFly = feature.id;
        setStatus('正在计算观测盘面');
        return;
      }
      const camera = view();
      const basis = G.diskBasis(camera);
      if (!basis || O.dot(basis.up, O.vector(feature.lon, feature.lat)) <= 0.02) {
        setStatus(basis ? '该地貌位于观测盘面背面' : '正在计算观测盘面');
        return;
      }
      const point = G.project(camera, feature.lon, feature.lat, Infinity);
      const size = Math.min(state.width, state.height);
      if (state.planet === 'moon') {
        const zoom = Math.max(2.5, state.observation.zoom);
        const scale = zoom / state.observation.zoom;
        state.observation.zoom = zoom;
        panObservation((state.observation.x + (state.width / 2 - point.x) / size) * scale,
          (state.observation.y + (state.height / 2 - point.y) / size) * scale);
      } else {
        state.observation.x += (state.width / 2 - point.x) / size;
        state.observation.y += (state.height / 2 - point.y) / size;
      }
      state.projected.key = '';
      scheduleHash();
      requestRender();
      return;
    }
    const reduced = window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (state.projection === 'globe') {
      const target = {
        lon: feature.lon,
        lat: clamp(feature.lat, -90, 90),
        zoom: Math.max(state.globe.zoom, feature.diameter_km > 700 ? 2.3 : 3.4),
      };
      if (reduced) {
        setGlobe(G.centreGlobe(view(), target.lon, target.lat));
        state.globe.zoom = target.zoom;
        state.projected.key = '';
        updateViewLabel();
        scheduleHash();
        requestRender();
        return;
      }
      animateGlobe(target);
      return;
    }
    const targetZoom = clamp(Math.max(state.zoom,
      feature.diameter_km > 700 ? 2.6 : feature.diameter_km > 100 ? 3.8 : 5), MIN_ZOOM, DISPLAY_MAX_ZOOM);
    if (reduced) {
      state.centerLon = feature.lon;
      state.centerLat = clamp(feature.lat, -85, 85);
      state.zoom = targetZoom;
      state.projected.key = '';
      updateViewLabel();
      scheduleHash();
      requestRender();
      return;
    }
    animateFlat(feature.lon, clamp(feature.lat, -85, 85), targetZoom);
  }

  function animateFlat(lon, lat, zoom) {
    const start = { lon: state.centerLon, lat: state.centerLat, zoom: state.zoom };
    const dLon = G.wrapLon(lon - start.lon);
    const generation = state.planetGeneration;
    const projection = state.projection;
    const flight = ++state.flight;
    const started = performance.now();
    const duration = 320;
    state.interacting = true;
    function step(now) {
      if (flight !== state.flight || generation !== state.planetGeneration || projection !== state.projection) return;
      const t = clamp((now - started) / duration, 0, 1);
      const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      state.centerLon = G.wrapLon(start.lon + dLon * ease);
      state.centerLat = start.lat + (lat - start.lat) * ease;
      state.zoom = start.zoom + (zoom - start.zoom) * ease;
      state.projected.key = '';
      updateViewLabel();
      requestRender();
      if (t < 1) scheduleFrame(step);
      else {
        state.interacting = false;
        scheduleHash();
        requestRender();
      }
    }
    scheduleFrame(step);
  }

  function animateGlobe(target) {
    const start = {...view(), globe: {...state.globe}};
    const generation = state.planetGeneration;
    const flight = ++state.flight;
    const started = performance.now();
    const duration = 340;
    state.interacting = true;
    function step(now) {
      if (flight !== state.flight || generation !== state.planetGeneration || state.projection !== 'globe') return;
      const t = clamp((now - started) / duration, 0, 1);
      const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      setGlobe(G.centreGlobe(start, target.lon, target.lat, ease));
      state.globe.zoom = start.globe.zoom + (target.zoom - start.globe.zoom) * ease;
      state.projected.key = '';
      updateViewLabel();
      requestRender();
      if (t < 1) scheduleFrame(step);
      else {
        state.interacting = false;
        scheduleHash();
        requestRender();
      }
    }
    scheduleFrame(step);
  }

  const searchEntries = new WeakMap();
  const searchKey = text => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  function searchEntry(feature) {
    if (searchEntries.has(feature)) return searchEntries.get(feature);
    const aliases = [feature.name_zh, feature.name_en, feature.name, ...(feature.aliases || [])];
    if (feature.class === 'lunar100') aliases.push(feature.id);
    if (state.planet === 'moon' && feature.class === 'crater' && feature.name_zh) {
      aliases.push(feature.name_zh + '坑', feature.name_zh + '环形坑');
    }
    const names = aliases.filter(Boolean).map(searchKey);
    const fields = names.concat([feature.kind, feature.class].filter(Boolean).map(searchKey));
    const entry = {names, fields};
    searchEntries.set(feature, entry);
    return entry;
  }

  function showSearchResults(query) {
    const host = $('search-results');
    if (!host) return;
    host.innerHTML = '';
    const text = String(query || '').trim();
    if (!text) {
      host.hidden = true;
      return;
    }
    const needle = searchKey(text);
    const rank = item => {
      const {names} = searchEntry(item);
      return names.includes(needle) ? 0 : names.some(n => n.startsWith(needle)) ? 1 : 2;
    };
    const matches = state.features
      .filter(feature => searchEntry(feature).fields.some(field => field.includes(needle)))
      .sort((a, b) => rank(a) - rank(b) || Number(!!b.priority) - Number(!!a.priority) ||
        (b.diameter_km || 0) - (a.diameter_km || 0))
      .slice(0, 12);
    if (!matches.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = '无匹配';
      host.appendChild(empty);
    } else {
      for (const feature of matches) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'search-result';
        const name = document.createElement('b');
        name.textContent = featureSearchName(feature);
        button.appendChild(name);
        const cls = classById(feature.class);
        if (cls) {
          const small = document.createElement('small');
          small.textContent = classLabel(cls);
          button.appendChild(small);
        }
        button.addEventListener('click', () => {
          dismissSearch();
          $('search-input').value = '';
          $('search-input').blur();
          selectFeature(feature, { fly: true, search: true });
        });
        host.appendChild(button);
      }
    }
    searchIndex = -1;
    host.hidden = false;
  }

  /* ── pointer, wheel, touch ─────────────────────────────────────────── */

  function pointerPoint(event) {
    const rect = stage.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function updatePointerReadout(x, y) {
    const geo = G.unproject(view(), x, y);
    if (geo) {
      state.pointer = {x, y, lon: geo.lon, lat: geo.lat};
      $('fact-lon').textContent = G.formatLon(geo.lon);
      $('fact-lat').textContent = G.formatLat(geo.lat);
      requestElevation(geo.lon, geo.lat);
      const coords = G.formatCoord(geo.lon, geo.lat);
      if (coords !== state.lastCoords) {
        state.lastCoords = coords;
        $('map-coords').textContent = coords;
      }
    }
  }

  function cancelPointRequest() {
    clearTimeout(state.elevationTimer);
    state.elevationTimer = null;
    state.pointRequest?.controller.abort();
    state.pointRequest = null;
  }

  function requestElevation(lon, lat) {
    if (state.elevation.enabled) {
      $('fact-elevation').textContent = displayedElevation(lon, lat);
      return;
    }
    const key = lon.toFixed(3) + ',' + lat.toFixed(3);
    if (key === state.pointRequest?.key) return;
    cancelPointRequest();
    const controller = new AbortController();
    state.pointRequest = { key, controller };
    $('fact-elevation').textContent = '—';
    state.elevationTimer = setTimeout(async () => {
      state.elevationTimer = null;
      try {
        const response = await fetch(api(`point?lon=${lon}&lat=${lat}&radius=2`), { signal: controller.signal });
        if (!response.ok) return;
        const { elevation } = await response.json();
        if (!controller.signal.aborted && Number.isFinite(elevation?.elevation_m)) {
          $('fact-elevation').textContent = formatElevation(elevation.elevation_m, Boolean(elevation.source));
        }
      } catch {
        if (!controller.signal.aborted) $('fact-elevation').textContent = '—';
      }
    }, 170);
  }

  function formatElevation(value, estimated = false) {
    return `${estimated ? '约 ' : ''}${value > 0 ? '+' : ''}${formatNumber(value, 0)} m`;
  }

  function displayedElevation(lon, lat) {
    const dem = state.elevation.dem;
    if (!dem) return '—';
    const value = O.demSample(dem, lon, lat);
    return value === null ? '缺测' : formatElevation(value, O.demEstimated(dem, lon, lat));
  }

  let holdTimer, lastTouch = -Infinity;
  function rollbackMeasure(pointer) {
    if (!tools.measure.on) return;
    tools.measure.drag = null;
    tools.measure.shape = pointer.previous;
    tools.refreshProfile();
  }

  function startDrag(event) {
    if (![0, 1].includes(event.button) || state.pointers.size >= 2) return;
    const touch = event.pointerType === 'touch';
    clearTimeout(holdTimer);
    if (toolPointer) {
      if (!touch || !toolPointer.touch) return;
      // The second contact converts a possible stroke to a pinch.
      if (toolPointer.measure) rollbackMeasure(toolPointer);
      state.pointers.set(toolPointer.id, toolPointer.current);
      toolPointer = null;
    }
    event.preventDefault();
    stopFlight();
    const point = pointerPoint(event);
    if (event.button === 0 && !state.drag && !state.pointers.size && !(touch && state.fullscreen)) {
      const previous = touch && tools.measure.shape ? structuredClone(tools.measure.shape) : null;
      const measuring = tools.measureDown(event, point);
      const mark = measuring ? null : event.shiftKey
        ? tools.addManualMarkAt(G.unproject(view(), point.x, point.y))
        : tools.manualAt(point.x, point.y)?.mark;
      const track = !touch && !measuring && !mark && state.labelHits.find(item => item.selected && item.spots &&
        item.spots.some(spot => Math.hypot(spot.x - point.x, spot.y - point.y) < item.height));
      if (track) {
        toolPointer = {id: event.pointerId, track, point, shift: state.labelShift.get(track.feature.id) || 0};
        canvas.setPointerCapture(event.pointerId);
        return;
      }
      if (measuring || mark) {
        canvas.setPointerCapture(event.pointerId);
        const anchor = mark && G.project(view(), mark.lon, mark.lat);
        toolPointer = {id: event.pointerId, mark, measure: measuring, previous, touch, current: point,
          dx: anchor ? anchor.x - point.x : 0, dy: anchor ? anchor.y - point.y : 0};
        if (mark) { tools.selectManualMark(mark); draw(); }
        requestRender();
        return;
      }
    }

    state.drag = {
      x: point.x,
      y: point.y,
      lon: state.centerLon,
      lat: state.centerLat,
      mercY: G.mercatorY(state.centerLat),
      globe: {...state.globe},
      diskX: state.observation.x, diskY: state.observation.y,
      moved: false, touch,
      pointerId: event.pointerId,
    };
    state.pointers.set(event.pointerId, point);
    if (state.pointers.size === 2) {
      const [a, b] = state.pointers.values();
      state.drag.moved = true;
      state.pinch = {
        x: (a.x + b.x) / 2, y: (a.y + b.y) / 2,
        distance: Math.max(12, Math.hypot(a.x - b.x, a.y - b.y)),
      };
    } else if (touch && !state.fullscreen && !tools.measure.on) {
      const drag = state.drag;
      holdTimer = setTimeout(() => {
        if (state.drag !== drag || drag.moved) return;
        const feature = hitTest(point.x, point.y);
        if (feature) {
          drag.moved = true;
          selectFeature(feature, {detail: true});
        }
      }, 480);
    }
    state.interacting = true;
    stage.classList.add('dragging');
    if (canvas.setPointerCapture) {
      try { canvas.setPointerCapture(event.pointerId); } catch (error) { /* no-op */ }
    }
    updateCursor(null);
  }

  function moveDrag(event) {
    const point = pointerPoint(event);
    state.pointers.set(event.pointerId, point);
    if (state.pinch && state.pointers.size >= 2) {
      const [a, b] = state.pointers.values();
      const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
      const distance = Math.max(12, Math.hypot(a.x - b.x, a.y - b.y));
      const last = state.pinch;
      const ratio = distance / last.distance;
      const dx = x - last.x, dy = y - last.y;
      if (observing()) {
        const obs = state.observation;
        setObservationZoom(obs.zoom * ratio, last.x, last.y);
        const unit = Math.min(state.width, state.height);
        panObservation(obs.x + dx / unit, obs.y + dy / unit);
      } else if (state.projection === 'globe') {
        zoomGlobe(state.globe.zoom * ratio);
      } else {
        const anchor = G.unproject(view(), last.x, last.y);
        const merc = state.projection === 'mercator';
        state.zoom = clamp(state.zoom + Math.log2(ratio), merc ? G.fitZoom(view()) : MIN_ZOOM, DISPLAY_MAX_ZOOM);
        const world = G.worldWidth(view());
        const offsetX = anchor ? x - state.width / 2 : dx;
        const offsetY = anchor ? y - state.height / 2 : dy;
        state.centerLon = G.wrapLon((anchor?.lon ?? state.centerLon) - offsetX * 360 / world);
        const lat = anchor?.lat ?? state.centerLat;
        state.centerLat = merc ? G.mercatorLat(G.mercatorY(lat) + offsetY * 2 * Math.PI / world)
          : clamp(lat + offsetY * 360 / world, -90, 90);
      }
      state.pinch = {x, y, distance};
      constrainMapCamera();
      state.projected.key = '';
      updateViewLabel();
      requestRender();
      return;
    }
    if (!state.drag) return;
    const dx = point.x - state.drag.x;
    const dy = point.y - state.drag.y;
    if (!state.drag.moved && Math.hypot(dx, dy) <= (state.drag.touch ? 10 : 3)) return;
    state.drag.moved = true;
    clearTimeout(holdTimer);
    if (observing()) {
      const size = Math.min(state.width, state.height);
      panObservation(state.drag.diskX + dx / size, state.drag.diskY + dy / size);
    } else if (state.projection === 'globe') {
      setGlobe(G.dragGlobe({...view(), globe: state.drag.globe}, state.drag, point));
    } else {
      const world = G.worldWidth(view());
      if (state.projection === 'mercator') {
        state.centerLon = G.wrapLon(state.drag.lon - dx / world * 360);
        const m = state.drag.mercY + dy * Math.PI * 2 / world;
        state.centerLat = clamp(G.mercatorLat(m), -85, 85);
      } else {
        state.centerLon = G.wrapLon(state.drag.lon - dx / world * 360);
        state.centerLat = clamp(state.drag.lat + dy / (world / 2) * 180, -90, 90);
      }
    }
    constrainMapCamera();
    state.projected.key = '';
    updateViewLabel();
    updatePointerReadout(point.x, point.y);
    requestRender();
  }

  function endDrag(event) {
    if (event.pointerType === 'touch') lastTouch = performance.now();
    clearTimeout(holdTimer);
    const point = pointerPoint(event);
    if (toolPointer?.id === event.pointerId) {
      if (toolPointer.measure) {
        if (toolPointer.touch && event.type === 'pointercancel') rollbackMeasure(toolPointer);
        else tools.measureUp();
      }
      if (toolPointer.mark) { tools.selectManualMark(toolPointer.mark); draw(); }
      toolPointer = null;
      requestRender();
      return;
    }
    if (!state.pointers.has(event.pointerId)) return;
    const wasClick = state.drag && !state.drag.moved && event.button === 0;
    const pointerId = event.pointerId;
    state.pointers.delete(pointerId);
    if (state.pointers.size < 2) state.pinch = null;
    if (canvas.releasePointerCapture) {
      try { canvas.releasePointerCapture(pointerId); } catch (error) { /* no-op */ }
    }
    if (state.drag && state.pointers.size === 1) {
      // Continue panning from the remaining finger without jumping or selecting.
      const [id, anchor] = state.pointers.entries().next().value;
      Object.assign(state.drag, {x: anchor.x, y: anchor.y, pointerId: id, moved: true,
        lon: state.centerLon, lat: state.centerLat, mercY: G.mercatorY(state.centerLat),
        globe: {...state.globe},
        diskX: state.observation.x, diskY: state.observation.y});
      return;
    }
    if (state.drag && wasClick && event.type !== 'pointercancel') {
      const feature = hitTest(point.x, point.y);
      const touch = event.pointerType === 'touch';
      if (!touch || !state.fullscreen) {
        updatePointerReadout(point.x, point.y);
        if (feature) selectFeature(feature, {detail: !touch || feature.id === state.selected?.id});
        else clearSelection();
      }
    }
    state.drag = null;
    state.interacting = false;
    stage.classList.remove('dragging');
    scheduleHash();
    requestRender();
  }

  function panObservation(x, y) {
    O.panPhase(state.planet, state.observation, x, y);
  }

  function setObservationZoom(next, x, y) {
    const size = Math.min(state.width, state.height);
    O.zoomPhase(state.planet, state.observation, next, (x - state.width / 2) / size, (y - state.height / 2) / size);
  }

  function zoomAt(delta, x, y, wheel = false) {
    stopFlight();
    if (observing()) {
      const factor = state.planet === 'moon' && wheel ? 1.12 ** -Math.sign(delta) : Math.exp(-delta * .0012);
      setObservationZoom(state.observation.zoom * factor, x, y);
      state.projected.key = '';
      scheduleHash();
      requestRender();
      return;
    }
    if (state.projection === 'globe') {
      zoomGlobe(state.globe.zoom * Math.exp(-delta * (state.planet === 'moon' ? .0016 : .0012)));
      state.projected.key = '';
      updateViewLabel();
      scheduleHash();
      requestRender();
      return;
    }
    const before = G.unproject(view(), x, y);
    const minimum = state.projection === 'mercator' ? G.fitZoom(view()) : MIN_ZOOM;
    const nextZoom = clamp(state.zoom - delta * 0.0016, minimum, DISPLAY_MAX_ZOOM);
    if (before) {
      state.zoom = nextZoom;
      const after = G.project(view(), before.lon, before.lat, 0);
      const world = G.worldWidth(view());
      if (state.projection === 'mercator') {
        const pxPerRad = world / (Math.PI * 2);
        const shiftX = after.x - x;
        const shiftY = after.y - y;
        state.centerLon = G.wrapLon(state.centerLon + shiftX / world * 360);
        const m = G.mercatorY(state.centerLat) - shiftY / pxPerRad;
        state.centerLat = clamp(G.mercatorLat(m), -85, 85);
      } else {
        const shiftX = after.x - x;
        const shiftY = after.y - y;
        state.centerLon = G.wrapLon(state.centerLon + shiftX / world * 360);
        state.centerLat = clamp(state.centerLat - shiftY / (world / 2) * 180, -90, 90);
      }
    } else {
      state.zoom = nextZoom;
    }
    constrainMapCamera();
    state.projected.key = '';
    updateViewLabel();
    scheduleHash();
    requestRender();
  }

  function handleWheel(event) {
    event.preventDefault();
    const point = pointerPoint(event);
    zoomAt(event.deltaY, point.x, point.y, true);
    updatePointerReadout(point.x, point.y);
    state.interacting = true;
    clearTimeout(state.wheelTimer);
    state.wheelTimer = setTimeout(() => {
      if (state.drag) return;
      state.interacting = false;
      requestRender();
    }, 120);
  }

  function handlePointerMove(event) {
    const point = pointerPoint(event);
    if (toolPointer?.id === event.pointerId) {
      toolPointer.current = point;
      if (toolPointer.track) {
        const {track, point: origin, shift} = toolPointer;
        const delta = (point.x - origin.x) * Math.cos(track.tangent)
          + (point.y - origin.y) * Math.sin(track.tangent);
        state.labelShift.set(track.feature.id, clamp(shift + delta / track.range, -1, 1));
      } else if (toolPointer.measure) tools.measureMove(point);
      else {
        const geo = G.unproject(view(), point.x + toolPointer.dx, point.y + toolPointer.dy);
        if (geo) Object.assign(toolPointer.mark, {lon: geo.lon, lat: geo.lat});
      }
      requestRender();
      return;
    }
    if (state.drag) {
      if (state.pointers.has(event.pointerId)) moveDrag(event);
      return;
    }
    if (event.pointerType === 'touch') return;
    updatePointerReadout(point.x, point.y);
    const feature = hitTest(point.x, point.y);
    if (feature !== state.hover) {
      state.hover = feature;
      if (state.outlines) requestRender();
      updateCursor(feature);
    }
  }

  function handlePointerLeave() {
    if (state.drag) return;
    if (state.hover && state.outlines) requestRender();
    state.hover = null;
    updateCursor(null);
  }

  const shading = {canvas: document.createElement('canvas'), key: '', dem: null};

  function drawTerrain(camera, lowSun, dynamic) {
    const dem = state.elevation.dem;
    const sun = dynamic ? state.observation.report?.sun : null;
    if (!dem || (dynamic && !sun)) return;
    const scale = state.planet === 'moon' && G.isDisk(camera) ? rasterScale(camera) : state.interacting ? .5 : state.dpr;
    const width = Math.max(1, Math.round(state.width * scale));
    const height = Math.max(1, Math.round(state.height * scale));
    const direction = lowSun ? state.direction : '';
    const key = JSON.stringify([camera, direction, sun, width, height]);
    if (shading.key !== key || shading.dem !== dem) {
      const layer = shading.canvas;
      layer.width = width;
      layer.height = height;
      const context = layer.getContext('2d');
      const output = context.createImageData(width, height);
      O.paintTerrain(output, camera, O.terrainShader(dem, camera.radiusKm, sun, direction), 1);
      context.putImageData(output, 0, 0);
      shading.key = key;
      shading.dem = dem;
    }
    ctx.globalCompositeOperation = 'multiply';
    ctx.drawImage(shading.canvas, 0, 0, state.width, state.height);
  }

  function surfaceVisible() {
    return state.texture || state.elevation.enabled;
  }

  function surfaceMode() {
    const phase = observing() && state.observation.phase;
    const cloud = phase && state.planet === 'venus' && !state.elevation.enabled;
    const lowSun = !phase && state.lowSun;
    const dynamic = !lowSun && !observing() && state.lighting;
    return {lowSun, dynamic, cloud, terrain: lowSun || dynamic};
  }

  function slopePhase() {
    return (state.planet === 'moon' || (state.planet !== 'venus' && state.basemap === 'synthetic')) && state.texture &&
      observing() && state.observation.phase && !state.elevation.enabled;
  }

  // Image requests depend on the layer and metadata, not on the camera basis.
  // Start the preview while the ephemeris is being computed.
  function prepareSurface() {
    if (!surfaceVisible() || !state.health) return;
    const {cloud, terrain} = surfaceMode();
    if (state.elevation.enabled || terrain || slopePhase()) loadElevationDEM();
    if (!cloud && !state.elevation.enabled && state.health.cache?.available && !state.source.pixels) {
      ensureWorldSource(state.health.cache.max_zoom);
    }
  }

  function applyMapTone(camera, textured) {
    const saturation = textured ? state.saturation : 1;
    const warmth = textured ? state.warmth : 0;
    // Flat tiles normally get their gain through ctx.filter in drawEquirect.
    const gain = !hasCanvasFilters && textured && state.projection === 'equirect' ? state.brightness : 1;
    if (state.contrast === 1 && !state.bias && saturation === 1 && !warmth && gain === 1) return;
    // Preserve black on the night side. Adjust the base before drawing labels,
    // graticules or measurements, and never tint the DEM or default cloud layer.
    const c = state.contrast;
    const stretch = 1 - 2 * state.bias;
    ctx.save();
    clipToMap(ctx, camera);
    if (hasCanvasFilters) {
      if (c !== 1 || state.bias || saturation !== 1) {
        ctx.filter = `saturate(${saturation}) contrast(${c}) brightness(${1 / stretch}) contrast(${stretch})`;
        ctx.drawImage(canvas, 0, 0, state.width, state.height);
        ctx.filter = 'none';
      }
    } else if (c !== 1 || state.bias || saturation !== 1 || gain !== 1) {
      // Older WebKit lacks CanvasRenderingContext2D.filter.
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const data = image.data;
      for (let i = 0; i < data.length; i += 4) {
        const gray = 0.213 * data[i] + 0.715 * data[i + 1] + 0.072 * data[i + 2];
        for (let j = i; j < i + 3; j++) {
          const value = gray + saturation * (data[j] - gray);
          data[j] = (value * gain - 127.5) * c + 127.5 + 255 * state.bias;
        }
      }
      // putImageData ignores the clip. Draw the filtered buffer through it.
      const layer = document.createElement('canvas');
      layer.width = canvas.width;
      layer.height = canvas.height;
      layer.getContext('2d').putImageData(image, 0, 0);
      ctx.drawImage(layer, 0, 0, state.width, state.height);
    }
    if (warmth) {
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = `rgb(${255 + Math.min(warmth, 0)},${255 - Math.abs(warmth) * .42},${255 - Math.max(warmth, 0)})`;
      ctx.fillRect(0, 0, state.width, state.height);
    }
    ctx.restore();
  }

  function drawBase() {
    if (!surfaceVisible()) { setLoading(''); return; }
    if (!state.health) {
      setLoading(state.healthRequest ? '载入地图数据…' : '无法连接本地地图服务');
      return;
    }
    if (observing() && !state.observation.report) {
      setLoading($('ephemeris-error').textContent || '计算观测星历…');
      return;
    }
    const mode = surfaceMode();
    const {cloud, lowSun, dynamic, terrain} = mode;
    const camera = view();
    if (terrain && !state.elevation.dem) {
      const available = loadElevationDEM();
      if (!available || state.elevation.dem === false) {
        setLoading('当前高程数据不可用');
        return;
      }
    }
    ctx.save();
    if (!drawLunarSurface(camera, mode)) {
      if (observing() || state.elevation.enabled) drawSurface();
      else if (state.projection === 'equirect') drawEquirect();
      else drawProjected();
      if (terrain) {
        drawTerrain(camera, lowSun, dynamic);
        if (!state.elevation.dem) setLoading('载入高程数据…');
        else if (dynamic && !state.observation.report) setLoading($('ephemeris-error').textContent || '计算观测星历…');
      }
    }
    ctx.restore();
    applyMapTone(camera, (!cloud || state.basemap === 'synthetic') && !state.elevation.enabled);
    if (state.projection === 'globe') drawGlobeRim();
  }

  function draw() {
    if (preview.active || !state.width || !state.height) return;
    constrainMapCamera();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(canvas.width / state.width, 0, 0, canvas.height / state.height, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.filter = 'none';
    ctx.beginPath();
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, state.width, state.height);
    visibleTiles.clear();
    if (!state.texture || (observing() && state.planet === 'venus' && state.observation.phase)) {
      state.source.pending = null;
    }
    if (!state.texture || (observing() && state.planet !== 'moon') || state.projection === 'equirect') {
      state.detailSource.pending = null;
    }
    drawBase();
    if (observing() && state.observation.sunArrow) {
      O.pointToSun($('map-sun'), G.diskBasis(view()), state.observation.report?.sun);
    } else $('map-sun').hidden = true;
    syncTiles();
    drawGraticule();
    drawLabels();
    const count = state.labelHits.length + (state.labels && !featureTags.only ? state.manualMarks.length : 0);
    const summary = state.featureError || (state.featuresRequest && !state.features.length
      ? '载入地貌标注…' : count + ' / ' + (state.features.length + state.manualMarks.length) + ' 个标注');
    if ($('feature-count').textContent !== summary) $('feature-count').textContent = summary;
    if (featureTags.only) state.manualLayout = [];
    else tools.drawManualMarks();
    tools.drawMapMeasure();
    tools.drawScaleBar();
    updateViewLabel();
    if (!state.pointer) {
      const report = state.observation.report;
      const middle = G.unproject(view(), state.width / 2, state.height / 2);
      const center = middle ? [middle.lon, middle.lat] : observing() ? report?.subobserver : [state.centerLon, state.centerLat];
      if (center) {
        requestElevation(center[0], center[1]);
        $('fact-lon').textContent = G.formatLon(center[0]);
        $('fact-lat').textContent = G.formatLat(center[1]);
        const coords = G.formatCoord(center[0], center[1]);
        if (coords !== state.lastCoords) {
          state.lastCoords = coords;
          $('map-coords').textContent = coords;
        }
      }
    }
  }

  function resize() {
    if (preview.active) return;
    if (desktop) labelScale = parseFloat(getComputedStyle(document.documentElement).fontSize) / 13;
    const rect = stage.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (width === state.width && height === state.height && dpr === state.dpr &&
        canvas.width === Math.round(width * dpr)) {
      return;
    }
    const relativeZoom = state.zoom - G.fitZoom(view());
    state.width = width;
    state.height = height;
    state.dpr = dpr;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    state.projected.key = '';
    tools.drawMapMeasureChart();
    if (!state.fitted || observing() || Math.abs(relativeZoom) <= .001) {
      state.zoom = G.fitZoom(view()) + (state.fitted && observing() ? relativeZoom : 0);
      state.fitted = true;
    }
    constrainMapCamera();
    requestRender();
  }

  /* ── observing data ────────────────────────────────────────────────── */

  function daylight(feature) {
    const report = state.observation.report;
    return report ? O.dot(report.sun, O.vector(feature.lon, feature.lat)) : 0;
  }

  function visibility(feature) {
    const basis = G.diskBasis(view());
    if (!basis || O.dot(basis.up, O.vector(feature.lon, feature.lat)) <= 0.02) return '背面';
    return daylight(feature) < 0 ? '暗部' : '受照';
  }

  function updateDisplayControls() {
    normalizeLayers();
    const obs = state.observation;
    const active = observing();
    const { phase } = obs;
    $('projection').value = state.projection;
    $('moon-globe-field').hidden = !(state.planet === 'moon' && state.projection === 'globe');
    $('observation-display').hidden = !active;
    $('disk-mirrors').hidden = !active;
    $('disk-sun').checked = obs.sunArrow;
    $('disk-sun').closest('label').hidden = !active;
    $('earthshine-tools').hidden = !lunarPhase();
    if (!lunarPhase()) closeEarthshine();
    $('earthshine-toggle').setAttribute('aria-pressed', String(obs.earthshine));
    $('earthshine-brightness').value = obs.darkside;
    $('earthshine-value').value = formatNumber(obs.darkside * 100, 1) + '%';
    for (const axis of ['h', 'v']) {
      $('disk-mirror-' + axis).setAttribute('aria-pressed', String(obs.mirror === axis));
    }
    $('phase-toggle').hidden = !active;
    if (state.health) updateTextureInfo();
    syncDisplay();
    syncMarkControls();
    $('darkside-field').hidden = !active || !phase || lunarPhase() || !PLANETS[state.planet].darkside;
    $('night-labels').hidden = !active || !phase;
    $('elevation-options').hidden = !state.elevation.enabled;
    $('phase-toggle').setAttribute('aria-pressed', String(phase));
    $('elevation-toggle').setAttribute('aria-pressed', String(state.elevation.enabled));
    $('orientation').value = obs.orientation;
    $('darkside').value = obs.darkside;
    $('darkside-value').value = formatNumber(obs.darkside * 100, 1) + '%';
    $('night-labels').setAttribute('aria-pressed', String(obs.nightLabels));
    prepareSurface();
    if (state.elevation.enabled) updateElevationControls();
    workspace.updateMapHemispheres();
    for (const slider of document.querySelectorAll('input[type=range]')) workspace.paintRange(slider);
  }

  // The URL and the data pack can arrive in either order. Resolve the grid
  // before invalidating the current image so an equivalent URL can reuse it.
  function availableResolution(preferred) {
    const variants = state.health?.dem_variants;
    return !variants?.[preferred]?.version && variants?.low?.version ? 'low' : preferred;
  }

  function globalElevationRange() {
    return state.elevation.demBounds || state.health?.relief_range_m || null;
  }

  function elevationRangeForView(camera) {
    const elevation = state.elevation;
    const disk = G.isDisk(camera);
    const center = G.diskCenter(camera);
    const radius = G.globeRadius(camera);
    const bounds = disk ? { left: center.x - radius, top: center.y - radius, width: radius * 2, height: radius * 2 }
      : G.mapBounds(camera);
    const key = JSON.stringify([camera.projection, camera.width, camera.height, bounds,
      disk ? G.diskBasis(camera) : [camera.centerLon, camera.centerLat]]);
    if (elevation.viewRange?.key === key) return;
    const left = Math.max(0, bounds.left);
    const right = Math.min(camera.width, bounds.left + bounds.width);
    const top = Math.max(0, bounds.top);
    const bottom = Math.min(camera.height, bounds.top + bounds.height);
    let min = Infinity;
    let max = -Infinity;
    for (let row = 0; row < 90; row += 1) {
      const y = top + (row + 0.5) * (bottom - top) / 90;
      for (let col = 0; col < 90; col += 1) {
        const x = left + (col + 0.5) * (right - left) / 90;
        const point = G.unproject(camera, x, y);
        if (!point) continue;
        const sample = O.demSample(elevation.dem, point.lon, point.lat);
        if (sample === null) continue;
        min = Math.min(min, sample);
        max = Math.max(max, sample);
      }
    }
    const range = min < max ? [Math.floor(min / 10) * 10, Math.ceil(max / 10) * 10] : null;
    elevation.viewRange = { key, range };
    updateElevationControls();
  }

  function activeElevationRange() {
    const { rangeMode, viewRange, manualRange } = state.elevation;
    const bounds = globalElevationRange();
    if (!bounds) return null;
    if (rangeMode === 'view') return viewRange?.range || bounds;
    if (rangeMode !== 'manual' || !manualRange) return bounds;
    const min = clamp(manualRange[0], bounds[0], bounds[1] - 10);
    const max = clamp(manualRange[1], min + 10, bounds[1]);
    return [min, max];
  }

  function reliefPalette() {
    const { palette, reverse, scale, offset, contrast } = state.elevation;
    return O.paletteTable(palette, reverse, scale, offset, contrast);
  }

  function updateElevationControls() {
    const elevation = state.elevation;
    const bounds = globalElevationRange();
    const variant = state.health?.dem_variants?.[elevation.resolution];
    const product = state.health?.dem;
    const resolution = $('elevation-resolution');
    for (const option of resolution.options) {
      const grid = state.health?.dem_variants?.[option.value];
      if (grid && product) {
        option.textContent = `${product.label || product.name} · ${formatResolution(grid.resolution_m)}`;
      } else option.textContent = option.value === 'high' ? '较细采样' : '较粗采样';
      option.disabled = Boolean(state.health) && !grid?.version;
    }
    resolution.value = elevation.resolution;
    const gridSize = variant?.width;
    const description = product && gridSize
      ? `源 ${formatResolution(product.resolution_m)} · 显示 ${formatResolution(variant.resolution_m)}` : '';
    const metadata = $('elevation-sampling');
    if (metadata.textContent !== description) metadata.textContent = description;
    resolution.title = product && gridSize ? `${product.name} · ${gridSize}×${gridSize / 2} · 赤道采样间距` : '';
    const fill = $('elevation-fill');
    fill.disabled = !variant?.filled_version;
    fill.title = variant?.filled_version ? state.health.dem_fallback : '当前数据没有可用的补缺版本';
    fill.setAttribute('aria-pressed', String(!fill.disabled && elevation.fill));
    setChoice('elevation-range', elevation.rangeMode);
    $('elevation-scale').setAttribute('aria-pressed', String(elevation.scale === 'log'));
    $('elevation-palette').value = elevation.palette;
    $('elevation-invert').setAttribute('aria-pressed', String(elevation.reverse));
    $('elevation-contrast').value = elevation.contrast;
    $('elevation-contrast-value').value = Math.round(elevation.contrast * 100) + '%';
    $('elevation-offset').value = elevation.offset;
    $('elevation-offset').parentElement.style.setProperty('--offset', (elevation.offset + .5) * 100 + '%');
    $('elevation-offset-value').value = (elevation.offset > 0 ? '+' : '') + Math.round(elevation.offset * 100) + '%';

    const table = reliefPalette();
    const stops = Array.from({ length: 25 }, (_, i) => {
      const index = Math.round(1023 * i / 24) * 3;
      return `rgb(${table[index]},${table[index + 1]},${table[index + 2]})`;
    });
    $('elevation-offset').parentElement.style.setProperty('--elevation-gradient', `linear-gradient(to right, ${stops.join(',')})`);
    const range = activeElevationRange();
    for (const [i, side] of ['low', 'high'].entries()) {
      const number = $('elevation-' + side);
      const slider = $('elevation-' + side + '-slider');
      number.disabled = slider.disabled = !bounds;
      if (!bounds) continue;
      number.min = (i ? range[0] + 10 : bounds[0]) / 1000;
      number.max = (i ? bounds[1] : range[1] - 10) / 1000;
      slider.min = bounds[0] / 1000;
      slider.max = bounds[1] / 1000;
      if (document.activeElement !== number) number.value = range[i] / 1000;
      slider.value = range[i] / 1000;
    }
    $('elevation-min').textContent = range ? range[0] / 1000 + ' km' : '—';
    $('elevation-max').textContent = range ? range[1] / 1000 + ' km' : '—';
    if (range) {
      const span = bounds[1] - bounds[0];
      $('elevation-band').style.left = (range[0] - bounds[0]) / span * 100 + '%';
      $('elevation-band').style.right = (bounds[1] - range[1]) / span * 100 + '%';
    }
  }

  function setElevationLimit(index, km) {
    const bounds = globalElevationRange();
    if (!bounds || !Number.isFinite(km)) return;
    const range = [...activeElevationRange()];
    const value = Math.round(km * 100) * 10;
    range[index] = index === 0
      ? clamp(value, bounds[0], range[1] - 10)
      : clamp(value, range[0] + 10, bounds[1]);
    changeElevationSetting('manualRange', range);
  }

  function closeEarthshine() {
    $('earthshine-panel').hidden = true;
    $('earthshine-options').setAttribute('aria-expanded', 'false');
  }

  function bindEarthshine() {
    const menu = $('earthshine-options'), panel = $('earthshine-panel');
    $('earthshine-toggle').addEventListener('click', () =>
      changeObservationSetting('earthshine', !state.observation.earthshine));
    menu.addEventListener('click', () => {
      if (!panel.hidden) return closeEarthshine();
      panel.hidden = false;
      menu.setAttribute('aria-expanded', 'true');
      $('earthshine-brightness').focus({preventScroll: true});
    });
    $('earthshine-brightness').addEventListener('input', event => {
      state.observation.earthshine = true;
      changeObservationSetting('darkside', event.target.valueAsNumber);
    });
    const dismiss = e => {
      if (!panel.hidden && !$('earthshine-tools').contains(e.target)) closeEarthshine();
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    $('earthshine-tools').addEventListener('keydown', e => {
      if (e.key !== 'Escape' || panel.hidden) return;
      e.stopPropagation();
      closeEarthshine();
      menu.focus({preventScroll: true});
    });
  }

  function changeObservationSetting(key, value) {
    state.observation[key] = value;
    updateDisplayControls();
    if (key === 'orientation') updateSelectionPanel();
    state.projected.key = '';
    scheduleHash();
    requestRender();
  }

  function resetElevationData() {
    Object.assign(state.elevation, { dem: null, demRequest: null, demBounds: null, demError: '', viewRange: null });
    cancelPointRequest();
  }

  function refreshElevationReadouts() {
    const point = state.pointer;
    if (point) requestElevation(point.lon, point.lat);
    else cancelPointRequest();
    if (state.selected) updateSelectionPanel();
  }

  function changeElevationSetting(key, value) {
    const elevation = state.elevation;
    if (key === 'enabled') {
      if (value && lunarPhase()) state.observation.phase = false;
      if (!value && !state.texture) {
        state.base = state.planet !== 'mars';
        state.texture = true;
      }
    }
    elevation[key] = value;
    if (key === 'manualRange') elevation.rangeMode = 'manual';
    const sourceChanged = key === 'fill' || key === 'resolution';
    if (sourceChanged || (key === 'enabled' && value && elevation.dem === false)) resetElevationData();
    if (sourceChanged) tools.refreshProfile();
    if (sourceChanged || key === 'enabled') {
      cancelPointRequest();
      refreshElevationReadouts();
    }
    updateDisplayControls();
    state.projected.key = '';
    scheduleHash();
    requestRender();
  }

  function loadElevationDEM() {
    const elevation = state.elevation;
    const variant = state.health.dem_variants?.[elevation.resolution];
    const fill = elevation.fill && Boolean(variant?.filled_version);
    const version = fill ? variant.filled_version : variant?.version;
    if (!version) return false;
    const previous = elevation.demRequest;
    if (previous && previous.get('resolution') === elevation.resolution &&
        previous.get('fill') === (fill ? '1' : '0') && previous.get('v') === String(version)) return true;
    if (previous) resetElevationData();
    const request = new URLSearchParams({ resolution: elevation.resolution, fill: fill ? '1' : '0', v: version });
    elevation.demRequest = request;
    const generation = state.planetGeneration;
    const image = new Image();
    const current = () => generation === state.planetGeneration && elevation.demRequest === request;
    const fail = message => {
      if (!current()) return;
      elevation.dem = false;
      elevation.demError = message;
      requestRender();
    };
    image.onload = () => {
      if (!current()) return;
      try {
        const off = document.createElement('canvas');
        off.width = image.naturalWidth;
        off.height = image.naturalHeight;
        const layer = off.getContext('2d');
        layer.drawImage(image, 0, 0);
        elevation.dem = layer.getImageData(0, 0, off.width, off.height);
        elevation.demBounds = O.demBounds(elevation.dem);
      } catch (error) {
        fail('高程图像素读取失败：' + error.message);
        return;
      }
      updateElevationControls();
      refreshElevationReadouts();
      state.projected.key = '';
      requestRender();
    };
    image.onerror = () => fail('高程图请求或解码失败');
    if (pages) pages.assignImage(image, api('dem.png?' + request));
    else image.src = api('dem.png?' + request);
    return true;
  }

  function drawSurface() {
    const obs = state.observation;
    const elevation = state.elevation;
    const active = observing();
    const phase = active && obs.phase;
    const relief = elevation.enabled;
    // Keep the ordinary phase preview while the optional slope grid loads.
    // Its onload handler invalidates the projection, including after a layer change.
    const slopes = slopePhase() && loadElevationDEM() && elevation.dem;
    if (relief) {
      const available = loadElevationDEM();
      if (!elevation.dem) {
        const status = !available ? '当前分辨率的高程缓存尚未生成'
          : elevation.demError || '载入高程数据…';
        setLoading(status);
        return;
      }
    } else if (state.planet !== 'venus' || !obs.phase) {
      if (!state.health.cache.available) {
        setLoading('未生成底图缓存');
        return;
      }
      const source = ensureWorldSource(state.health.cache.max_zoom);
      if (!source.pixels) {
        setLoading(source.error || '载入底图…');
        return;
      }
    }
    const camera = view();
    if (relief && elevation.rangeMode === 'view' && !state.interacting) elevationRangeForView(camera);
    const reliefRange = relief ? activeElevationRange() : null;
    setLoading(active && obs.request ? '更新观测星历…' : '');
    const disk = G.isDisk(camera);
    const basis = disk ? G.diskBasis(camera) : null;
    const center = G.diskCenter(camera);
    const detail = active && !relief && state.planet === 'moon' ? detailForView() : null;
    const resolution = rasterScale(camera);
    const width = Math.max(1, Math.round(state.width * resolution));
    const height = Math.max(1, Math.round(state.height * resolution));
    const key = [camera.projection, camera.width, camera.height, width, height, state.brightness,
      disk ? [basis.up, basis.east, basis.north, camera.globe.zoom, center.x, center.y]
        : [camera.centerLon, camera.centerLat, camera.zoom], phase, phase && obs.report.sun, phase && darkGain(),
      state.basemap, detail?.key, slopes ? elevation.demRequest : '',
      relief ? [elevation.demRequest, elevation.palette, elevation.reverse, elevation.scale,
        elevation.offset, elevation.contrast, reliefRange] : state.source.key].join('|');
    if (state.projected.key !== key) {
      const output = ctx.createImageData(width, height);
      const settings = { dem: relief ? elevation.dem : null, reliefRange,
        colors: relief ? reliefPalette() : null, brightness: state.brightness };
      if (disk) {
        const scaleX = width / state.width;
        const scaleY = height / state.height;
        const radius = G.globeRadius(camera);
        O.paint(output, { ...settings, basis, sun: obs.report?.sun, phaseLighting: phase,
          cx: center.x * scaleX, cy: center.y * scaleY, radius: radius * scaleX, radiusY: radius * scaleY,
          planet: state.planet, surface: state.source.pixels, detail,
          syntheticClouds: state.basemap === 'synthetic',
          slopes,
          slopeLight: slopes && state.planet !== 'moon' ? O.terrainShader(slopes, camera.radiusKm, obs.report.sun, '', .55) : null,
          darkside: PLANETS[state.planet].darkside ? darkGain() : 0 });
      } else O.paintFlatElevation(output, camera, settings);
      paintProjected(key, output);
    }
    ctx.drawImage(state.projected.canvas, 0, 0, state.width, state.height);
    state.projected.demRequest = relief || slopes ? elevation.demRequest : null;
  }

  const originFields = ['mi-illum', 'mi-phase', 'mi-diameter', 'mi-distance', 'mi-subobserver'];
  const eventControlsKeys = {'rise-set-limb': 'limb', 'transit-definition': 'transit', 'rise-set-refraction': 'refraction'};
  const eventControls = Object.keys(eventControlsKeys);
  function controlValue(id) {
    return $(id).type === 'checkbox' ? Number($(id).checked) : $(id).value;
  }

  function wirePlanetInfo() {
    const pref = 'planet-readout-origin';
    try { if (localStorage.getItem(pref) === 'geo') state.origin = 'geo'; } catch {}
    function switchOrigin() {
      state.origin = state.origin === 'geo' ? 'topo' : 'geo';
      try { localStorage.setItem(pref, state.origin); } catch {}
      updateReadout(state.observation.report);
    }
    for (const id of originFields) {
      const node = $(id);
      node.tabIndex = 0;
      node.setAttribute('role', 'button');
      node.addEventListener('click', switchOrigin);
      node.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        switchOrigin();
      });
    }
    const pop = $('map-planet-settings');
    function position() {
      if (!pop.showPopover || !pop.matches(':popover-open')) return;
      const rect = $('map-window-planet-head').getBoundingClientRect();
      const left = rect.left - pop.offsetWidth - 6;
      const right = rect.right + 6;
      const beside = left >= 8 || right + pop.offsetWidth <= innerWidth - 8;
      pop.style.left = clamp(left >= 8 ? left : beside ? right : rect.right - pop.offsetWidth,
        8, innerWidth - pop.offsetWidth - 8) + 'px';
      pop.style.top = clamp(beside ? rect.top : rect.bottom + 6, 8, innerHeight - pop.offsetHeight - 8) + 'px';
    }
    pop.addEventListener('toggle', position);
    window.addEventListener('resize', position);
    for (const id of eventControls) $(id).addEventListener('change', scheduleEphemeris);
  }

  function updateEvents(report) {
    const events = report?.events;
    const offset = (parseTz($('tz').value) ?? 0) * 3600000;
    const local = iso => iso ? new Date(Math.round((Date.parse(iso) + offset) / 1000) * 1000)
      .toISOString().slice(0, 19).replace('T', ' ') : '';
    const today = local(report?.when_utc).slice(0, 10);
    for (const [id, key] of [['rise','rise_utc'], ['transit','transit_utc'], ['set','set_utc'],
      ['nextrise','next_rise_utc']]) {
      const node = $('mi-' + id);
      const time = local(events?.[key]);
      node.textContent = time.slice(time.startsWith(today) ? 11 : 5) || '—';
      node.title = time || report?.events_error || '该周期内无此事件';
    }
    const alt = events?.transit_elevation_deg;
    $('mi-transit-alt').textContent = Number.isFinite(alt) ? alt.toFixed(2) + '°' : '—';
  }

  const READOUT = {
    'mi-distance': ['distance_au', 4, ' AU'],
    'mi-heliocentric': ['heliocentric_au', 4, ' AU'],
    'mi-velocity': ['orbital_speed_km_s', 2, ' km/s'],
    'mi-light': ['light_time_s', 1, ' s'],
    'mi-diameter': ['angular_diameter_arcsec', 2, '″'],
    'mi-phase': ['phase_angle_deg', 2, '°'],
    'mi-illum': ['illuminated', 2, '%'],
    'mi-elong': ['elongation_deg', 2, '°'],
    'mi-ra': ['ra_deg', 3, '°'],
    'mi-dec': ['dec_deg', 3, '°'],
    'mi-alt': ['altitude_deg', 2, '°'],
    'mi-az': ['azimuth_deg', 2, '°'],
  };

  function updateReadout(report) {
    const origin = state.origin === 'geo' ? report?.geocentric : report;
    for (const [id, [key, digits, unit]] of Object.entries(READOUT)) {
      const value = originFields.includes(id) ? origin?.[key] : report?.[key];
      $(id).textContent = Number.isFinite(value)
        ? formatNumber(key === 'illuminated' ? value * 100 : value, digits) + unit : '—';
    }
    $('mi-subobserver').textContent = origin ? G.formatCoord(...origin.subobserver) : '—';
    if (state.planet === 'moon') {
      $('mi-lunar-phase').textContent = report?.lunar?.phase_name || '—';
      const age = report?.lunar?.age_days;
      $('mi-age').textContent = Number.isFinite(age) ? formatNumber(age, 2) + ' 天' : '—';
      $('mi-distance').textContent = origin ? formatNumber(origin.distance_km, 0) + ' km' : '—';
      $('mi-diameter').textContent = origin ? formatNumber(origin.angular_diameter_arcsec / 60, 2) + '′' : '—';
    }
    updateEvents(report);
    for (const id of originFields) {
      const node = $(id), topo = state.origin === 'topo';
      node.dataset.origin = state.origin;
      node.dataset.originMark = topo ? '站' : '地';
      node.title = topo ? '站心 · 点击统一切换到地心' : '地心 · 点击统一切换到站心';
    }
    $('phase-summary').textContent = PLANETS[state.planet].name + ' · ' + $('mi-illum').textContent;
    $('mi-subsolar').textContent = report ? G.formatCoord(...report.subsolar) : '—';
    $('mi-alt').classList.toggle('below-horizon', Boolean(report && report.altitude_deg < 0));
  }

  function setEphemerisError(message) {
    $('ephemeris-error').hidden = !message;
    $('ephemeris-error').textContent = message;
  }

  async function loadObservation(resuming = false) {
    const obs = state.observation;
    const when = $('when').value;
    const station = observer();
    const zone = parseTz($('tz').value);
    const error = !when || !$('when').validity.valid ? '请输入有效的观测时间'
      : zone === null ? '请输入有效的 UTC 时区偏移'
      : !station ? '请输入有效的观测经纬度和海拔' : '';
    const params = new URLSearchParams({ when, tz: String(zone),
      lat: String(station?.lat), lon: String(station?.lon), height: String(station?.height) });
    if (preview.active) {
      setEphemerisError(error);
      preview.refresh(params, error);
      return;
    }
    if (error) {
      obs.report = null;
      updateReadout(null);
      setEphemerisError(error);
      requestRender();
      return;
    }
    params.set('events', '1');
    for (const id of eventControls) params.set(eventControlsKeys[id], controlValue(id));
    if (resuming && obs.report && obs.reportKey === params.toString()) {
      setEphemerisError('');
      updateReadout(obs.report);
      return;
    }
    if (resuming) {
      obs.report = null;
      updateReadout(null);
    }
    const controller = new AbortController();
    obs.request?.abort();
    obs.request = controller;
    setEphemerisError('');
    if (observing()) setLoading('计算观测星历…');
    try {
      const response = await fetch(api('ephemeris?' + params), { signal: controller.signal });
      const report = await response.json();
      if (!response.ok) throw new Error(report.error || '星历不可用');
      if (obs.request !== controller) return;
      obs.report = report;
      obs.reportKey = params.toString();
      updateReadout(report);
      if (observing()) {
        updateSelectionPanel();
        setStatus(PLANETS[state.planet].name + ' · 相位模拟');
        setLoading('');
      }
    } catch (error) {
      if (obs.request !== controller) return;
      obs.report = null;
      updateReadout(null);
      setEphemerisError(String(error.message || error));
    } finally {
      if (obs.request === controller) {
        obs.request = null;
        const target = state.selectedMark || state.selected;
        if (observing() && obs.report && state.pendingFly != null && state.pendingFly === target?.id) {
          flyTo(target);
        }
      }
      requestRender();
    }
  }

  function scheduleEphemeris() {
    clearTimeout(state.ephemerisTimer);
    if (preview.active) {
      preview.cancel();
      writeHash();
    } else scheduleHash();
    state.observation.request?.abort();
    state.observation.request = null;
    state.ephemerisTimer = setTimeout(() => { state.ephemerisTimer = null; loadObservation(); }, 120);
  }

  function updateDesktopSources() {
    if (!desktop) return;
    const dem = state.health?.dem;
    const spk = state.health?.ephemeris_kernel;
    const pack = state.health?.offline_pack;
    $('desktop-pack-active').textContent = pack || '未导入';
    $('desktop-pack-setup').hidden = !state.health || Boolean(pack);
    $('desktop-pack-setup-import').disabled = state.changingSource;
    $('desktop-pack-import').disabled = state.changingSource;
    if (!$('desktop-pack-setup').hidden) setLoading('');
    $('desktop-dem-active').textContent = dem ? dem.name : '—';
    $('desktop-spk-active').textContent = spk ? `${spk.name} · ${spk.start} 至 ${spk.end}` : 'Astropy / ERFA（内置）';
    $('desktop-dem-import').disabled = state.changingSource;
    $('desktop-spk-import').disabled = state.changingSource;
    $('desktop-dem-reset').disabled = state.changingSource || !dem?.custom;
    $('desktop-spk-reset').disabled = state.changingSource || !spk?.custom;
  }

  async function changeDesktopSource(operation) {
    if (state.changingSource) return;
    const planet = state.planet;
    const isPack = operation === 'import-offline';
    const status = $(isPack && !state.health?.offline_pack ? 'desktop-pack-setup-status' : 'desktop-data-status');
    const isDEM = operation.endsWith('-dem');
    state.changingSource = true;
    status.hidden = false;
    status.textContent = isPack ? '正在等待选择或解压数据包…'
      : operation.startsWith('import-') ? '等待文件选择和导入…' : '正在恢复默认数据…';
    updateDesktopSources();
    try {
      const result = await desktop.changeSource(operation, planet);
      if (result.canceled) {
        status.hidden = true;
        return;
      }
      if (result.error) throw new Error(result.error);
      if (isPack) {
        writeHash();
        await switchPlanet(state.planet, readHash(), false);
        status.hidden = true;
        const message = $('desktop-data-status');
        message.textContent = `已导入 ${result.name}`;
        message.hidden = false;
        return;
      }
      if (!isDEM) {
        state.observation.report = null;
        updateReadout(null);
        scheduleEphemeris();
      } else if (state.planet === planet) {
        state.health = null;
        resetElevationData();
        state.featureElevations = new Map();
        tools.refreshProfile();
        state.projected.key = '';
      }
      if (!isDEM || state.planet === planet) {
        await loadHealth();
      }
      status.textContent = operation.startsWith('import-') ? `已导入 ${result.name}` : '已恢复默认数据';
    } catch (error) {
      status.textContent = `数据未切换。${error.message || error}`;
    } finally {
      state.changingSource = false;
      updateDesktopSources();
      requestRender();
    }
  }

  /* ── data loading / UI wiring ──────────────────────────────────────── */

  function updateTextureInfo() {
    const health = state.health;
    const key = state.basemap;
    const cloud = surfaceMode().cloud;
    const names = textureLabels(cloud);
    Object.assign(health, key === 'color' ? health.defaultTexture : health.textures[key]);
    $('texture-choice').textContent = names[key][0];
    $('texture-select').value = key;
    for (const item of $('texture-options').children) {
      const name = item.dataset.texture;
      const available = Object.hasOwn(names, name) && (name === 'color' || Object.hasOwn(health.textures, name));
      item.hidden = !available;
      item.setAttribute('aria-pressed', String(key === name));
      const option = $('texture-select').querySelector('[value="' + name + '"]');
      option.disabled = option.hidden = !available;
      if (available) {
        const [label, hint] = names[name];
        option.textContent = item.querySelector('span span').textContent = label;
        item.querySelector('small').textContent = hint;
      }
    }
    if (health.cache && health.cache.available) {
      const cache = health.cache;
      $('fact-cache').textContent = `z0–z${cache.max_zoom} · ${formatNumber(cache.tile_count, 0)} 块`;
      $('data-tiles').textContent = formatNumber(cache.tile_count, 0);
      $('data-max-zoom').textContent = `z${cache.max_zoom}`;
    } else {
      $('fact-cache').textContent = '未生成';
      $('data-tiles').textContent = '0';
      $('data-max-zoom').textContent = '—';
      setLoading('底图缓存未生成');
    }
    const colorResolution = health.cache.available
      ? Math.PI * health.radius_km * 1000 / (health.cache.tile_size * 2 ** health.cache.max_zoom)
      : health.color?.resolution_m;
    $('fact-color').textContent = formatResolution(colorResolution);
    $('fact-color').title = health.color ? `源 ${formatResolution(health.color.resolution_m)}` : '';
    $('fact-dem').textContent = formatResolution(health.dem?.resolution_m);
    $('feature-count').textContent = `${formatNumber(health.feature_count, 0)} 个地貌`;
    const sourceBits = [];
    if (cloud) {
      $('source-label').textContent = key === 'synthetic'
        ? '金星合成云层 · 程序生成，非实时云图' : '金星默认云层 · 相位模拟';
      return;
    }
    if (key === 'synthetic') sourceBits.push('地形合成（模拟色） · ' + syntheticSources[state.planet]);
    else if (health.color) sourceBits.push(health.color.name);
    if (health.color_fallback) sourceBits.push(health.color_fallback);
    if (health.dem) sourceBits.push(health.dem.name);
    if (health.dem_fallback) sourceBits.push(health.dem_fallback);
    $('source-label').textContent = sourceBits.join(' · ');
  }

  function applyHealth(health) {
    // Pages can ship a new UI while retaining the desktop map bundle.
    if (pages?.version) health.version = pages.version;
    health.textures ||= {};
    health.defaultTexture = {cache: health.cache, color: health.color, color_fallback: health.color_fallback};
    state.health = health;
    if (state.basemap !== 'color' && !Object.hasOwn(health.textures, state.basemap)) {
      selectBasemap('color');
      setStatus('所选纹理不可用，已切回默认底图');
      scheduleHash();
    }
    state.elevation.resolution = availableResolution(state.elevation.resolution);
    updateDisplayControls();
    updateDesktopSources();
    if (tools.measure.shape) tools.refreshProfile();
    refreshElevationReadouts();
    if (health.version && $('map-version')) $('map-version').textContent = health.version;
    if (desktop && health.offline_error) {
      const alert = $('desktop-pack-alert');
      alert.textContent = health.offline_error;
      alert.hidden = false;
    } else {
      $('desktop-pack-alert').hidden = true;
    }
    $('data-service').textContent = `${health.service || 'mars-map'} ${health.version || ''}`.trim();
    if (health.tile_grid) $('data-tiles').title = health.tile_grid;
    if (health.feature_errors) {
      $('features-error').textContent = `${health.feature_errors} 条标注未载入`;
      $('features-error').classList.add('error');
    }
    if (!observing()) {
      setStatus(PLANETS[state.planet].name + '地图');
      if (health.cache.available && state.projection === 'equirect') setLoading('');
    }
    requestRender();
  }

  function applyFeatures(payload) {
    if (!Array.isArray(payload.features) || (!payload.features.length && (desktop || payload.errors?.length))) {
      throw new Error(payload.errors?.[0] || '地貌目录为空');
    }
    state.featureError = '';
    state.hover = null;
    updateCursor(null);
    state.labelHits = [];
    state.selectionOnly = false;
    state.features = payload.features;
    state.classes = Array.isArray(payload.classes)
      ? payload.classes.map(cls => ({...cls, colour: L.classColour(cls),
        default: state.planet === 'moon' && cls.id === 'statio' ? false : cls.default})) : [];
    const radiusKm = PLANETS[state.planet].radiusKm;
    state.detachedOutlines = new Set(state.features.filter(feature => G.detachedOutline(feature, radiusKm)));
    state.captionNames = L.catalogueNames(state.features, bilingual());
    state.featureById = new Map(state.features.map((feature) => [feature.id, feature]));
    featureTags.loaded();
    const available = new Set(state.classes.filter((cls) => cls.count > 0).map((cls) => cls.id));
    if (!state.__touchedClasses) {
      for (const cls of state.classes) {
        if (cls.default !== false && cls.count > 0) state.active.add(cls.id);
      }
    } else {
      for (const id of Array.from(state.active)) {
        if (!available.has(id)) state.active.delete(id);
      }
    }
    state.__touchedClasses = true;
    setSearchReady(true);
    refreshClassChips();
    $('data-features-file').textContent = (payload.source || '').split('/').pop() || '—';
    $('data-features-count').textContent = formatNumber(payload.total || 0, 0);
    $('data-features-classes').textContent = formatNumber(state.classes.filter((c) => c.count > 0).length, 0);
    $('data-features-format').textContent = `${payload.format || 'planet-features'} v${payload.version || 1}`;
    $('fact-features').textContent = `${formatNumber(payload.total || 0, 0)} 个`;
    $('feature-count').textContent = `${formatNumber(payload.total || 0, 0)} 个地貌`;
    if (payload.errors && payload.errors.length) {
      $('features-error').textContent = payload.errors[0];
      $('features-error').classList.add('error');
    } else {
      $('features-error').textContent = '';
      $('features-error').classList.remove('error');
    }
    const selectedId = state.selected && state.selected.id;
    if (selectedId != null) state.selected = state.featureById.get(selectedId) || null;
    if (!state.selected) state.searchTarget = null;
    if (state.pendingSelection) restoreSelection();
    else updateSelectionPanel();
    if (!$('search-results').hidden) showSearchResults($('search-input').value);
    requestRender();
  }

  // A refresh can supersede another request even without changing planets.
  async function loadMapData(slot, path, apply, message) {
    state[slot]?.abort();
    const request = new AbortController();
    state[slot] = request;
    try {
      const response = await fetch(api(path), {signal: request.signal});
      if (!response.ok) throw new Error(message);
      const payload = await response.json();
      if (request.signal.aborted) return;
      state[slot] = null;
      apply(payload);
    } catch (error) {
      if (request.signal.aborted) return;
      state[slot] = null;
      setStatus(String(error.message || message), true);
      if (slot === 'healthRequest') setLoading(message);
      if (slot === 'featuresRequest') {
        state.featureError = state.features.length ? '标注刷新失败，保留原目录' : '标注加载失败，请刷新标注';
        $('features-error').textContent = String(error.message || message);
        $('features-error').classList.add('error');
        if (!state.features.length) setSearchReady(false);
        requestRender();
      }
    }
  }

  function loadHealth() {
    return loadMapData('healthRequest', 'health', applyHealth, '无法连接本地地图服务');
  }

  function loadFeatures(force) {
    state.featureError = '';
    if (!state.features.length) {
      setSearchReady(false);
      requestRender();
    }
    return loadMapData('featuresRequest', 'features' + (force ? '?reload=1' : ''), applyFeatures, '标注读取失败');
  }

  function planetFromURL() {
    const path = location.pathname.replace(/^\/|\/$/g, '');
    return Object.hasOwn(PLANETS, path) ? path : 'mars';
  }

  function activatePlanetTab(planet) {
    document.title = PLANETS[planet].name + '地图 · PlanetPhase';
    for (const link of document.querySelectorAll('[data-planet]')) {
      if (link.dataset.planet === planet) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }

  function syncURL() {
    stopFlight();
    if (!moon.enabled && planetFromURL() === 'moon') {
      history.replaceState(null, '', '/preview' + location.hash);
    }
    // Both the Windows launcher and the web server start at /. Preserve
    // old Mars bookmarks with an explicit projection and named deep links.
    if (location.pathname === '/' && !new URLSearchParams(location.hash.slice(1)).has('p')) {
      history.replaceState(history.state, '', '/preview' + location.search + location.hash);
    }
    if (/^\/(preview|sky)\/?$/.test(location.pathname)) return showPreview();
    const planet = planetFromURL();
    const hash = readHash();
    const resuming = preview.active;
    if (resuming) {
      clearTimeout(state.ephemerisTimer);
      state.ephemerisTimer = null;
      preview.close();
      resize();
    }
    if (planet !== state.planet || !state.planetGeneration ||
        (resuming && (!hash || !state.health || !state.features.length || state.healthRequest || state.featuresRequest))) {
      clearTimeout(state.hashTimer);
      switchPlanet(planet, hash, true);
    } else if (hash && !state.suppressHash) {
      if (hash.projection && hash.projection !== state.projection) closeMapOverlays();
      if (resuming) activatePlanetTab(planet);
      else state.detailSource = emptySource();
      applyHash(hash);
      tools.refreshProfile();
      restoreSelection();
      state.projected.key = '';
      if (!observing()) setLoading('');
      if (resuming) loadObservation(true);
      else scheduleEphemeris();
      requestRender();
    }
  }

  async function switchPlanet(planet, hash, reset) {
    if (!Object.hasOwn(PLANETS, planet)) return;
    const previous = state.planet;
    rememberDisplay();
    const generation = ++state.planetGeneration;
    stopFlight();
    marksByPlanet.set(state.planet, state.manualMarks);
    toolPointer = null;
    state.manualMarks = marksByPlanet.get(planet) || [];
    state.manualSeq = Math.max(0, ...state.manualMarks.map(mark => mark.id));
    state.emphasis.clear();
    state.labelShift.clear();
    tools.reset();
    shading.dem = null;
    state.planet = planet;
    state.tagHits = [];
    featureTags.switchBody();
    restoreDisplay(hash);
    if (reset) {
      state.centerLon = state.centerLat = 0;
      state.zoom = G.fitZoom(view());
      setGlobe({lon: 0, lat: 0, roll: 0, zoom: 1});
      Object.assign(state.observation, {x: 0, y: 0, zoom: 1});
    }
    state.health = null;
    state.featureError = '';
    state.pendingSelection = null;
    state.features = [];
    state.classes = [];
    state.featureById.clear();
    clearBasemap();
    state.observation.request?.abort();
    Object.assign(state.observation, { request: null, report: null });
    resetElevationData();
    state.active.clear();
    state.__touchedClasses = false;
    state.selected = null;
    state.searchTarget = null;
    state.hover = null;
    state.pointer = null;
    state.labelHits = [];
    state.selectionOnly = false;
    state.featureElevations = new Map();
    state.lastCoords = '';
    state.drag = null;
    state.pinch = null;
    state.pointers.clear();
    state.interacting = false;
    stage.classList.remove('dragging');
    clearTimeout(state.ephemerisTimer);
    state.ephemerisTimer = null;
    updateCursor(null);
    for (const id of ['fact-lon', 'fact-lat', 'fact-elevation', 'map-coords', 'fact-cache',
      'fact-color', 'fact-dem', 'fact-features', 'data-service', 'data-tiles', 'data-max-zoom',
      'data-features-file', 'data-features-count', 'data-features-classes', 'data-features-format']) {
      $(id).textContent = '—';
    }
    for (const id of ['source-label', 'feature-count', 'features-error', 'search-input']) {
      if (id === 'search-input') $(id).value = '';
      else $(id).textContent = '';
    }
    $('search-results').hidden = true;
    setSearchReady(false);
    closeMapOverlays();
    const body = PLANETS[planet];
    $('name-language').closest('label').hidden = !bilingual();
    $('map-window-display-head').querySelector('h2').textContent = planet === 'moon' ? '月面显示' : '行星显示';
    $('orientation').querySelector('[value=planet-north]').textContent = body.name + '北极向上';
    for (const node of document.querySelectorAll('[data-lunar]')) node.hidden = planet !== 'moon';
    for (const node of document.querySelectorAll('[data-nonlunar]')) node.hidden = planet === 'moon';
    $('mark-terminator').nextElementSibling.textContent = planet === 'moon' ? '阴影带' : '晨昏线';
    $('mark-subobserver').nextElementSibling.textContent = planet === 'moon' ? '天平动点' : '观测中心';
    $('label-density').max = densityMax();
    if ((planet === 'moon') !== (previous === 'moon')) resetLabelSettings();
    $('velocity-label').textContent = planet === 'moon' ? '日心速度' : '轨道速度';
    $('subobserver-label').textContent = planet === 'moon' ? '天平动' : '观测中心';
    $('name-language').value = state.language;
    activatePlanetTab(planet);
    $('body-info-title').textContent = body.name + '信息';
    $('map-window-planet').setAttribute('aria-label', body.name + '信息');
    setEphemerisError('');
    refreshClassChips();
    updateReadout(null);
    updateSelectionPanel();
    if (hash) applyHash(hash);
    else {
      updateDisplayControls();
      if (reset) fitView();
    }
    setStatus('载入' + body.name + '地图…');
    setLoading('载入地图…');
    scheduleEphemeris();
    requestRender();
    await Promise.all([loadHealth(), loadFeatures(false)]);
    if (generation !== state.planetGeneration) return;
    updateSearchHint();
    requestRender();
  }

  function bindEvents() {
    $('satellite-full').addEventListener('click', () => {
      satelliteMode($('satellite-full').getAttribute('aria-pressed') !== 'true');
      scheduleHash();
      requestRender();
    });
    for (const id of [...lunarChecks, 'label-crater-emphasis']) $(id).addEventListener('input', () => {
      scheduleHash();
      requestRender();
    });
    for (const id of ['selection-info', 'touch-content']) {
      $(id).addEventListener('toggle', e => {
        if (!e.target.matches('.selection-source')) return;
        state.sourcesOpen = e.target.open;
        for (const node of document.querySelectorAll('.selection-source')) node.open = state.sourcesOpen;
      }, true);
    }
    $('preview-entry').addEventListener('click', event => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (preview.active) return $('preview-phases').click();
      writeHash();
      navigate(pages ? pages.target($('preview-entry')) : $('preview-entry').pathname + $('preview-entry').hash);
    });
    wirePlanetInfo();
    wireCompactControls();
    for (const id of ['zoom-factor', 'fact-zoom-factor']) {
      $(id).addEventListener('dblclick', zoomToNative);
      $(id).addEventListener('click', event => { if (event.detail === 0) zoomToNative(); });
    }
    if (desktop) {
      $('desktop-data').hidden = false;
      for (const [id, operation] of [['dem-import', 'import-dem'], ['dem-reset', 'reset-dem'],
        ['spk-import', 'import-spk'], ['spk-reset', 'reset-spk'], ['pack-import', 'import-offline'],
        ['pack-setup-import', 'import-offline']]) {
        $('desktop-' + id).addEventListener('click', () => changeDesktopSource(operation));
      }
    }
    for (const link of document.querySelectorAll('[data-planet]')) {
      if (!Object.hasOwn(PLANETS, link.dataset.planet) || link.hasAttribute('aria-disabled')) continue;
      link.addEventListener('click', (event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        const planet = link.dataset.planet;
        if (preview.active) return navigate(pages ? pages.target(link) : link.pathname + link.hash);
        if (planet === state.planet) return;
        writeHash();
        clearTimeout(state.hashTimer);
        history.pushState(null, '', pages ? '/' + planet : link.pathname);
        switchPlanet(planet, null, true);
      });
    }
    $('projection').addEventListener('change', (event) => setProjection(event.target.value));
    $('moon-globe-motion').addEventListener('change', () => {
      stopFlight();
      if (lunarNorthUp()) state.globe.roll = 0;
      requestRender();
      scheduleHash();
    });
    $('phase-toggle').addEventListener('click', () => changeObservationSetting('phase', !state.observation.phase));
    bindEarthshine();
    $('disk-sun').addEventListener('change', event => changeObservationSetting('sunArrow', event.target.checked));
    $('elevation-toggle').addEventListener('click', () => changeElevationSetting('enabled', !state.elevation.enabled));
    $('elevation-fill').addEventListener('click', () => changeElevationSetting('fill', !state.elevation.fill));
    $('orientation').addEventListener('change', (event) => changeObservationSetting('orientation', event.target.value));
    $('elevation-scale').addEventListener('click', () => {
      changeElevationSetting('scale', state.elevation.scale === 'log' ? 'linear' : 'log');
    });
    bindChoice('elevation-range', (value) => {
      if (value === 'manual') changeElevationSetting('manualRange', activeElevationRange());
      else changeElevationSetting('rangeMode', value);
    });
    $('elevation-invert').addEventListener('click', () => {
      changeElevationSetting('reverse', !state.elevation.reverse);
    });
    $('elevation-offset').addEventListener('dblclick', () => changeElevationSetting('offset', 0));
    $('elevation-contrast').addEventListener('dblclick', () => changeElevationSetting('contrast', 1));
    $('darkside').addEventListener('input', (event) => changeObservationSetting('darkside', event.target.valueAsNumber));
    $('night-labels').addEventListener('click', () => changeObservationSetting('nightLabels', !state.observation.nightLabels));
    for (const [id, key, event, convert] of [
      ['elevation-resolution', 'resolution', 'change', (n) => n.value],
      ['elevation-palette', 'palette', 'change', (n) => n.value],
      ['elevation-offset', 'offset', 'input', (n) => Number(n.value)],
      ['elevation-contrast', 'contrast', 'input', (n) => Number(n.value)],
    ]) {
      $(id).addEventListener(event, (change) => changeElevationSetting(key, convert(change.target)));
    }
    for (const [i, side] of ['low', 'high'].entries()) {
      const number = $('elevation-' + side);
      const slider = $('elevation-' + side + '-slider');
      number.addEventListener('input', () => {
        if (Number.isFinite(number.valueAsNumber)) setElevationLimit(i, number.valueAsNumber);
      });
      number.addEventListener('change', () => {
        setElevationLimit(i, number.valueAsNumber);
        const range = activeElevationRange();
        if (range) number.value = range[i] / 1000;
      });
      slider.addEventListener('input', () => setElevationLimit(i, slider.valueAsNumber));
      slider.addEventListener('dblclick', () => changeElevationSetting('rangeMode', 'view'));
    }
    bindDisplay();
    $('labels-toggle').addEventListener('click', (event) => {
      state.labels = !state.labels;
      event.currentTarget.setAttribute('aria-pressed', String(state.labels));
      scheduleHash();
      requestRender();
    });
    $('name-language').addEventListener('change', event => {
      state.language = event.target.value;
      refreshClassChips();
      updateSelectionPanel();
      updateSearchHint();
      scheduleHash();
      requestRender();
    });
    const density = $('label-density');
    const setDensity = (value) => {
      state.autoDensity = false;
      state.density = value >= 3.5 ? MAX_DENSITY : Math.min(value, 3);
      updateDensityValue();
      scheduleHash();
      requestRender();
    };
    let detent = 0;
    density.addEventListener('pointerdown', () => { detent = 0; });
    density.addEventListener('pointerup', () => { detent = 0; });
    density.addEventListener('pointercancel', () => { detent = 0; });
    density.addEventListener('input', event => {
      let value = density.valueAsNumber;
      if (event.isTrusted && value > 1 && state.density < 1) detent = 1;
      if (value <= 1) detent = 0;
      if (detent) value = detent;
      if (value > 3) value = value >= 3.5 ? MAX_DENSITY : 3;
      density.value = String(value);
      setDensity(value);
    });
    density.addEventListener('dblclick', () => {
      state.autoDensity = true;
      scheduleHash();
      requestRender();
    });
    $('map-label-reset').addEventListener('click', resetLabelSettings);
    $('classes-all').addEventListener('click', () => setAllClasses(true));
    $('classes-none').addEventListener('click', () => setAllClasses(false));
    $('label-colour').addEventListener('change', (event) => {
      state.classColour = event.target.checked;
      scheduleHash();
      requestRender();
    });
    $('text-color').addEventListener('input', (event) => {
      state.textColor = event.target.value;
      requestRender();
    });
    $('text-stroke').addEventListener('input', (event) => {
      state.textStroke = event.target.value;
      requestRender();
    });
    $('text-stroke-width').addEventListener('input', (event) => {
      state.strokeWidth = Number(event.target.value);
      requestRender();
    });
    $('text-bold').addEventListener('change', (event) => {
      state.bold = event.target.checked;
      requestRender();
    });
    $('outline-toggle').addEventListener('change', (event) => {
      state.outlines = event.target.checked;
      requestRender();
    });
    $('ring-toggle').addEventListener('change', (event) => {
      state.rings = event.target.checked;
      requestRender();
    });
    $('name-format').addEventListener('change', event => {
      state.nameFormat = event.target.value;
      scheduleHash();
      requestRender();
    });
    for (const [key, id] of Object.entries(NAME_OPTIONS)) {
      $(id).addEventListener('change', event => {
        state[key] = event.target.checked;
        scheduleHash();
        requestRender();
      });
    }
    $('label-overlap').addEventListener('change', (event) => {
      state.avoid = !event.target.checked;
      requestRender();
    });
    $('label-font').addEventListener('input', (event) => {
      state.font = Number(event.target.value) || 0;
      requestRender();
    });
    bindAnnotations();
    $('zoom-in').addEventListener('click', () => zoomAt(-420, state.width / 2, state.height / 2));
    $('zoom-out').addEventListener('click', () => zoomAt(420, state.width / 2, state.height / 2));
    $('fit').addEventListener('click', fitView);
    $('export-map').addEventListener('click', exportMap);
    $('map-fullscreen').addEventListener('click', () => workspace.setMapFullscreen(true));
    $('map-copy-link').addEventListener('click', () => { writeHash(); copyText(location.href); });
    bindSearch();
    $('tab-selection').addEventListener('click', () => setTab('selection'));
    $('tab-settings').addEventListener('click', () => setTab('settings'));
    $('copy-coords').addEventListener('click', () => copyCoords());
    $('clear-selection').addEventListener('click', clearSelection);
    $('center-selection').addEventListener('click', () => {
      if (state.selectedMark || state.selected) flyTo(state.selectedMark || state.selected);
    });
    $('features-refresh').addEventListener('click', () => loadFeatures(true));
    $('when').addEventListener('input', syncObservationTime);
    $('when').addEventListener('change', syncObservationTime);
    for (const id of observerFields) {
      $(id).addEventListener('input', () => { if (preview.active) scheduleEphemeris(); });
      $(id).addEventListener('change', () => { if (!preview.active) scheduleEphemeris(); });
    }
    for (const id of ['observer-lat', 'observer-lon']) $(id).addEventListener('input', workspace.updateMapHemispheres);
    $('time-now').addEventListener('click', () => {
      updateObserverDefaults();
      scheduleEphemeris();
    });
    for (const button of document.querySelectorAll('[data-nudge]')) {
      button.addEventListener('click', () => nudgeTime(Number(button.dataset.nudge)));
    }
    canvas.addEventListener('pointerdown', startDrag);
    canvas.addEventListener('pointermove', handlePointerMove);
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('pointerleave', handlePointerLeave);
    canvas.addEventListener('wheel', handleWheel, { passive: false });
    canvas.addEventListener('dblclick', (event) => {
      const point = pointerPoint(event);
      if (state.fullscreen) return workspace.setMapFullscreen(false);
      const pin = tools.manualAt(point.x, point.y);
      if (pin) return tools.editManualMark(pin.mark);
      if (!tools.measure.on && performance.now() - lastTouch > 500) zoomAt(-520, point.x, point.y);
    });
    canvas.addEventListener('contextmenu', (event) => event.preventDefault());
    window.addEventListener('resize', resize);
    if (window.ResizeObserver) new ResizeObserver(() => resize()).observe(stage);
    // History traversal with a different fragment fires both popstate and
    // hashchange. Use one notification so the four previews load only once.
    window.addEventListener('popstate', syncURL);
    window.addEventListener('keydown', event => {
      if (preview.active || event.defaultPrevented || event.isComposing || $('mark-editor').open ||
          event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === 'Escape') {
        if ($('texture-options').showPopover && document.querySelector(':popover-open')) return;
        if (state.fullscreen) workspace.setMapFullscreen(false);
        else if (!$('search-results').hidden) dismissSearch();
        else if (!$('annot-detail').hidden) closeMapOverlays();
        else if (tools.measure.on) tools.setMapMeasure(false);
        else clearSelection();
        return;
      }
      if (/INPUT|SELECT|TEXTAREA/.test(event.target.tagName)) return;
      if (event.key === '+' || event.key === '=') zoomAt(-420, state.width / 2, state.height / 2);
      else if (event.key === '-') zoomAt(420, state.width / 2, state.height / 2);
      else if (event.key === '0') fitView();
      else if (event.key === 'f') workspace.setMapFullscreen(!state.fullscreen);
      else if (event.key.startsWith('Arrow')) {
        const step = event.shiftKey ? 120 : 40;
        const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
        const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;
        panBy(dx, dy);
        event.preventDefault();
      }
    });
  }

  function panBy(dx, dy) {
    stopFlight();
    if (observing()) {
      const size = Math.min(state.width, state.height);
      panObservation(state.observation.x - dx / size, state.observation.y - dy / size);
    } else if (state.projection === 'globe') {
      const center = G.diskCenter(view());
      setGlobe(G.dragGlobe(view(), {x: center.x + dx, y: center.y + dy}, center));
    } else {
      const geo = G.unproject(view(), state.width / 2 + dx, state.height / 2 + dy);
      if (!geo) return;
      state.centerLon = geo.lon;
      state.centerLat = geo.lat;
      constrainMapCamera();
    }
    requestRender();
    scheduleHash();
  }

  function setTab(name) {
    const selection = name === 'selection';
    $('tab-selection').setAttribute('aria-pressed', String(selection));
    $('tab-settings').setAttribute('aria-pressed', String(!selection));
    $('right-selection').hidden = !selection;
    $('right-settings').hidden = selection;
    $('right-actions').hidden = !selection;
  }

  function setNameOptions(params) {
    const format = params?.get('names');
    state.nameFormat = ['full', 'abbr', 'proper'].includes(format) ? format : 'smart';
    $('name-format').value = state.nameFormat;
    for (const [key, id] of Object.entries(NAME_OPTIONS)) {
      state[key] = params?.get(id) !== '0';
      $(id).checked = state[key];
    }
  }

  function satelliteMode(full) {
    $('satellite-full').setAttribute('aria-pressed', String(full));
    $('satellite-full').textContent = full ? 'A' : 'a';
  }

  function lunarLabelOptions(params = new URLSearchParams()) {
    for (const id of lunarChecks) $(id).checked = params.get(id) !== '0';
    satelliteMode(params.get('satellite-full') !== '0');
    const emphasis = Number(params.get('label-crater-emphasis') ?? 1.5);
    $('label-crater-emphasis').value = Number.isFinite(emphasis) ? clamp(emphasis, 0, 8) : 1.5;
  }

  function resetLabelSettings() {
    const lunar = state.planet === 'moon';
    state.emphasis.clear();
    state.labelShift.clear();
    for (const id of ['outline-color','outline-width','marker-stroke','marker-stroke-width']) {
      $(id).value = $(id).defaultValue;
    }
    $('outline-style').value = 'solid';
    $('crater-only-outlines').checked = false;
    $('simplify-outlines').checked = true;
    $('linear-outline-toggle').checked = $('mountain-outline-toggle').checked = true;
    if (lunar) $('marker-stroke').value = '#0c0e14';
    syncAnnotationStyle();
    state.language = 'zh';
    state.autoDensity = true;
    lunarLabelOptions();
    state.density = DEFAULT_DENSITY;
    state.font = 0;
    state.classColour = true;
    state.textColor = '#eef2ff';
    state.textStroke = lunar ? '#0c0e14' : '#030509';
    state.strokeWidth = lunar ? 2 : 1.2;
    state.bold = false;
    state.outlines = true;
    state.rings = false;
    setNameOptions();
    state.avoid = true;
    state.labels = true;
    $('name-language').value = 'zh';
    $('label-density').value = String(DEFAULT_DENSITY);
    $('label-font').value = '';
    $('label-colour').checked = true;
    $('text-color').value = '#eef2ff';
    $('text-stroke').value = state.textStroke;
    $('text-stroke-width').value = state.strokeWidth;
    $('text-bold').checked = false;
    $('outline-toggle').checked = true;
    $('ring-toggle').checked = false;
    $('label-overlap').checked = false;
    $('labels-toggle').setAttribute('aria-pressed', 'true');
    updateDensityValue();
    state.active = new Set(state.classes.filter((cls) => cls.count > 0 && cls.default !== false)
      .map((cls) => cls.id));
    refreshClassChips();
    updateSelectionPanel();
    scheduleHash();
    requestRender();
  }

  function setSearchReady(ready) {
    $('search-input').disabled = !ready;
    $('search-form').querySelector('button[type="submit"]').disabled = !ready;
    updateSearchHint();
  }

  function updateSearchHint() {
    if ($('search-input')) {
      if ($('search-input').disabled) {
        $('search-input').placeholder = state.featureError ? '地貌加载失败' : '载入地貌…';
        return;
      }
      $('search-input').placeholder = bilingual() && state.language === 'en'
        ? 'Search features' : '搜索地貌';
    }
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      setStatus('已复制');
    } catch (error) {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try {
        const copied = document.execCommand('copy');
        setStatus(copied ? '已复制' : '复制失败', !copied);
      }
      catch (err) { setStatus('复制失败', true); }
      area.remove();
    }
  }

  function copyCoords(mapOnly = false) {
    const p = (!mapOnly && state.selectedMark) || state.pointer ||
      G.unproject(view(), state.width / 2, state.height / 2) || state.selected;
    if (!p) return setStatus('暂无可用坐标', true);
    copyText(G.formatCoord(p.lon, p.lat) + '  ' + p.lon.toFixed(5) + ', ' + p.lat.toFixed(5));
  }

  async function savePNG(source, kind) {
    try {
      const name = state.planet + '-' + kind + '-' + Date.now() + '.png';
      const image = await new Promise(resolve => source.toBlob(resolve, 'image/png'));
      if (!image) throw new Error('PNG 编码失败');
      if (desktop?.savePNG) {
        const result = await desktop.savePNG(name, image);
        if (result.canceled) return;
        if (result.error) throw new Error(result.error);
      } else {
        const link = document.createElement('a');
        link.download = name;
        link.href = URL.createObjectURL(image);
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      }
      setStatus('已导出 PNG');
    } catch (error) {
      setStatus('导出失败 · ' + error.message, true);
    }
  }

  async function exportMap() {
    const button = $('export-map');
    button.disabled = true;
    const generation = state.planetGeneration;
    const deadline = performance.now() + 15000;
    try {
      while (generation === state.planetGeneration) {
        draw();
        if (state.labels && state.featureError && !state.features.length) return setStatus(state.featureError, true);
        if (state.health && !state.healthRequest && !state.featuresRequest && !state.changingSource &&
            !state.interacting && !state.observation.request && !state.tileLoading.size &&
            !state.source.pending && !state.detailSource.pending && $('map-loading').hidden &&
            (!observing() || state.observation.report) && !state.ephemerisTimer) {
          await savePNG(canvas, 'map');
          return;
        }
        if (performance.now() > deadline) return setStatus('地图尚未载入，无法导出', true);
        await new Promise(resolve => setTimeout(resolve, 70));
      }
    } finally {
      button.disabled = false;
    }
  }

  /* ── boot ──────────────────────────────────────────────────────────── */

  function init() {
    updateObserverDefaults();
    updateDensityValue();
    bindEvents();
    tools.bind();
    workspace.wireMapWorkspace();
    resize();
    syncURL();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }

  window.PlanetMap = {
    moon, state,
    view,
    fitView,
    setProjection,
    requestRender,
    selectFeature,
    clearSelection,
    loadFeatures,
    loadObservation,
  };
})();
