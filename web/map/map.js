/* Shared map, annotation controls and four camera modes for Planets. */
(function () {
  'use strict';

  const G = window.PlanetGeo;
  const O = window.PlanetObservation;
  const L = window.PlanetLabels;
  const PLANETS = {
    mercury: { name: '水星', radiusKm: 2439.4, accent: '#b7bac5', darkside: true },
    venus: { name: '金星', radiusKm: 6051.8, accent: '#dfc58e', darkside: true },
    mars: { name: '火星', radiusKm: 3396.19, accent: '#e07a4f', darkside: false },
  };
  const MODES = ['equirect', 'mercator', 'globe', 'observe'];
  const OBSERVATION_LAYERS = {
    optical: [true, false], 'elevation-phase': [true, true], elevation: [false, true], texture: [false, false],
  };
  const ELEVATION_PALETTES = ['terrain', 'gray', 'thermal', 'viridis', 'cividis', 'coolwarm'];
  const DEFAULT_ORIENTATION = 'planet-north';
  const DEFAULT_DARKSIDE = 0.1;
  const DEFAULT_PROJECTION = 'observe';
  const DEFAULT_ELEVATION_STYLE = { palette: 'gray', reverse: true, scale: 'linear' };
  const emptySource = () => ({ key: '', pixels: null, bounds: null, pending: null, error: '' });
  const $ = (id) => document.getElementById(id);
  const desktop = window.planetsDesktop;
  if (desktop) document.documentElement.dataset.desktop = '';
  let labelScale = 1;
  const TILE = G.TILE_SIZE;
  const DISPLAY_MAX_ZOOM = 8;
  const MIN_ZOOM = -2;
  const R2D = 180 / Math.PI;
  const CLASS_FALLBACK = [
    '#e07a4f', '#e6b566', '#86c5a6', '#7fb2ff', '#c39bea', '#ef8fa8',
    '#9fc4d8', '#c7d18a', '#d89a6a', '#8f9bb3', '#b8a1ff', '#f0c674',
  ];
  /* Classes that are meaningful without a diameter.  Albedo features are
     regions the IAU defines by a centre, not by a size; the size filter must
     not hide them once the reader turns their switch on. */
  const POINT_CLASSES = new Set(['albedo']);
  const REGION_KINDS = new Set(['terra', 'regio', 'planitia', 'planum', 'vastitas', 'tessera', 'mare', 'chaos']);
  const LINE_KINDS = new Set(['chasma', 'catena', 'dorsum', 'fossa', 'linea', 'rupes', 'vallis']);
  const DEFAULT_DENSITY = 0.35;
  const MAX_DENSITY = 4;

  const canvas = $('map-canvas');
  const stage = $('map-stage');
  const ctx = canvas.getContext('2d', { alpha: false });

  const state = {
    planet: 'mars',
    planetGeneration: 0,
    observation: {
      report: null, request: null, zoom: 1, x: 0, y: 0, phase: true,
      orientation: DEFAULT_ORIENTATION, darkside: DEFAULT_DARKSIDE, nightLabels: false,
    },
    elevation: {
      enabled: false, resolution: 'high', fill: true,
      ...DEFAULT_ELEVATION_STYLE, offset: 0, contrast: 1,
      rangeMode: 'global', manualRange: null, viewRange: null,
      dem: null, demRequest: null, demBounds: null,
    },
    health: null,
    features: [],
    classes: [],
    featureById: new Map(),
    active: new Set(),
    labels: true,
    language: 'zh',
    density: DEFAULT_DENSITY,
    scaleBar: true,
    font: 0,
    classColour: true,
    textColor: '#eef2ff',
    textStroke: '#030509',
    strokeWidth: 1.2,
    bold: false,
    outlines: true,
    rings: false,
    follow: true,
    avoid: true,
    projection: DEFAULT_PROJECTION,
    zoom: 0,
    centerLon: 0,
    centerLat: 0,
    globe: { lon: 0, lat: 0, zoom: 1 },
    width: 1,
    height: 1,
    dpr: 1,
    brightness: 1,
    marks: { poles: true, equator: true, meridian: true, graticule: true },
    tiles: new Map(),
    tileFailed: new Set(),
    tileLoading: new Map(),
    source: emptySource(),
    detailSource: emptySource(),
    projected: { key: '', canvas: null },
    selected: null,
    hover: null,
    labelHits: [],
    drag: null,
    pointers: new Map(),
    pinch: null,
    pointer: null,
    featureElevations: new Map(),
    pointElevationKey: '',
    elevationTimer: null,
    ephemerisTimer: null,
    hashTimer: null,
    interacting: false,
    renderQueued: false,
    fitted: false,
    suppressHash: false,
    lastCoords: '',
    starCanvas: null,
    starKey: '',
    changingSource: false,
  };

  /* ── small helpers ──────────────────────────────────────────────────── */

  function clamp(value, low, high) {
    return Math.min(high, Math.max(low, value));
  }

  function escapeHTML(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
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

  function setAnnotationExpanded(open) {
    $('map-label-bar').dataset.collapsed = String(!open);
    $('classes-toggle').setAttribute('aria-expanded', String(open));
  }

  function setMobilePanel(panel) {
    $('map-shell').dataset.panel = panel;
    $('mobile-controls').setAttribute('aria-expanded', String(panel === 'controls'));
    $('mobile-details').setAttribute('aria-expanded', String(panel === 'details'));
  }

  function closeMapOverlays() {
    setAnnotationExpanded(false);
    setMobilePanel('');
    $('search-results').hidden = true;
    showTooltip(null, 0, 0);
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

  function view() {
    const observation = state.observation;
    const observingDisk = observing();
    const report = observation.report;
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
      radiusKm: PLANETS[state.planet].radiusKm,
      observationBasis: report && (observation.orientation === 'zenith' ? report.horizon_basis
        : observation.orientation === 'planet-north' ? O.planetNorthBasis(report.basis) : report.basis),
      diskCenter: observingDisk ? {
        x: state.width / 2 + observation.x * Math.min(state.width, state.height),
        y: state.height / 2 + observation.y * Math.min(state.width, state.height),
      } : null,
    };
  }

  function viewZoom() {
    return observing() ? state.observation.zoom : state.projection === 'globe' ? state.globe.zoom : state.zoom;
  }

  function requestRender() {
    if (state.renderQueued) return;
    state.renderQueued = true;
    requestAnimationFrame(() => {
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

  function classColour(feature) {
    if (!feature) return state.textColor;
    if (!state.classColour) return state.textColor;
    const found = classById(feature.class);
    if (found && found.colour) return found.colour;
    const index = state.classes.findIndex((row) => row.id === feature.class);
    return CLASS_FALLBACK[(index < 0 ? 0 : index) % CLASS_FALLBACK.length];
  }

  function classLabel(cls) {
    if (!cls) return '';
    if (state.planet !== 'mars' || state.language === 'en') return cls.label_en || cls.label;
    return cls.label || cls.label_en;
  }

  function featureLabel(feature) {
    if (!feature) return '';
    const zh = String(feature.name_zh || '').trim();
    const en = String(feature.name_en || feature.name || '').trim();
    if (state.planet !== 'mars') return en;
    if (state.language === 'en') return en || zh;
    if (state.language === 'both' && zh && en && zh !== en) return zh + ' · ' + en;
    return zh || en;
  }

  function featureSearchName(feature) {
    const zh = String(feature.name_zh || '').trim();
    const en = String(feature.name_en || feature.name || '').trim();
    if (state.planet !== 'mars') return en;
    if (state.language === 'en') return en || zh;
    if (zh && en && zh !== en) return zh + '（' + en + '）';
    return zh || en;
  }

  function refreshClassChips() {
    const host = $('label-classes');
    if (!host) return;
    host.innerHTML = '';
    const usable = state.classes.filter((row) => row.count > 0);
    if (!usable.length) {
      const empty = document.createElement('span');
      empty.className = 'class-empty';
      empty.textContent = '0 类';
      host.appendChild(empty);
      return;
    }
    for (const cls of usable) {
      const chip = document.createElement('label');
      chip.className = 'cls-chip';
      chip.dataset.on = String(state.active.has(cls.id));
      chip.title = `${classLabel(cls)} · ${cls.count}`;
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = state.active.has(cls.id);
      input.dataset.classId = cls.id;
      const swatch = document.createElement('i');
      swatch.style.background = cls.colour || '#e07a4f';
      swatch.style.color = cls.colour || '#e07a4f';
      const text = document.createElement('span');
      text.textContent = classLabel(cls);
      const count = document.createElement('small');
      count.textContent = String(cls.count);
      chip.appendChild(input);
      chip.appendChild(swatch);
      chip.appendChild(text);
      chip.appendChild(count);
      input.addEventListener('change', () => {
        if (input.checked) state.active.add(cls.id);
        else state.active.delete(cls.id);
        chip.dataset.on = String(input.checked);
        requestRender();
      });
      host.appendChild(chip);
    }
  }

  function setAllClasses(on) {
    for (const input of document.querySelectorAll('#label-classes input[data-class-id]')) {
      input.checked = on;
      const chip = input.closest('.cls-chip');
      if (chip) chip.dataset.on = String(on);
      if (on) state.active.add(input.dataset.classId);
      else state.active.delete(input.dataset.classId);
    }
    requestRender();
  }

  function updateDensityValue() {
    const node = $('density-value');
    node.textContent = state.density >= MAX_DENSITY ? 'MAX' : Math.round(state.density * 100) + '%';
    $('label-density').setAttribute('aria-valuetext', node.textContent);
  }

  /* ── camera / UI state ─────────────────────────────────────────────── */

  function updateViewLabel() {
    const node = $('zoom-label');
    if (!node) return;
    let text;
    if (G.isDisk(view())) {
      text = viewZoom().toFixed(2) + '×';
    } else {
      text = Math.pow(2, state.zoom).toFixed(2) + '×';
    }
    node.textContent = text;
    const zoomFact = $('fact-zoom');
    if (zoomFact) zoomFact.textContent = text;
  }

  function constrainMapCamera() {
    if (state.projection === 'mercator') Object.assign(state, G.constrainMercator(view()));
  }

  function fitView() {
    if (observing()) {
      Object.assign(state.observation, { zoom: 1, x: 0, y: 0 });
    } else if (state.projection === 'globe') {
      state.globe.zoom = 1;
      state.globe.lon = 0;
      state.globe.lat = 0;
      state.centerLon = 0;
      state.centerLat = 0;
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
    const previous = state.projection;
    if (previous !== 'globe' && previous !== 'observe' &&
        projection !== 'globe' && projection !== 'observe') {
      const camera = view();
      const fit = G.fitZoom(camera, previous);
      if (Math.abs(state.zoom - fit) < 0.06) state.zoom = G.fitZoom(camera, projection);
    }
    closeMapOverlays();
    if (projection === 'globe') {
      state.globe.lon = state.centerLon;
      state.globe.lat = state.centerLat;
      state.globe.zoom = clamp(Math.pow(2, state.zoom - 2.6), 1, 8);
    } else if (state.projection === 'globe') {
      /* Only a globe camera needs to be carried back to a flat projection.
         A flat -> flat switch must keep the reader's current centre. */
      state.centerLon = state.globe.lon;
      state.centerLat = clamp(state.globe.lat, -85, 85);
    }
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

  function updateObserverDefaults() {
    if (!$('when')) return;
    const tz = parseTz($('tz').value) ?? 8;
    const now = new Date(Date.now() + tz * 3600 * 1000);
    const text = now.toISOString().slice(0, 16);
    $('when').value = text;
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
      scheduleEphemeris();
    }
  }

  function observer() {
    const lat = $('observer-lat').valueAsNumber;
    const lon = $('observer-lon').valueAsNumber;
    return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
      ? { lat, lon } : null;
  }

  /* ── hash / URL state ──────────────────────────────────────────────── */

  function scheduleHash() {
    if (state.suppressHash) return;
    if (state.hashTimer) clearTimeout(state.hashTimer);
    state.hashTimer = setTimeout(() => {
      state.hashTimer = null;
      writeHash();
    }, 260);
  }

  function writeHash() {
    const params = new URLSearchParams();
    params.set('p', state.projection);
    if (state.projection === 'globe') {
      params.set('glon', state.globe.lon.toFixed(4));
      params.set('glat', state.globe.lat.toFixed(4));
      params.set('gz', state.globe.zoom.toFixed(3));
    } else {
      params.set('lon', state.centerLon.toFixed(4));
      params.set('lat', state.centerLat.toFixed(4));
      params.set('z', state.zoom.toFixed(3));
    }
    params.set('lang', state.language);
    params.set('labels', state.labels ? '1' : '0');
    params.set('density', state.density.toFixed(2));
    if (!state.classColour) params.set('class-colour', '0');
    if (!state.scaleBar) params.set('scale', '0');
    params.set('when', $('when').value);
    for (const id of ['tz', 'observer-lat', 'observer-lon']) params.set(id, $(id).value);
    if (observing()) {
      const obs = state.observation;
      params.set('oz', obs.zoom.toFixed(3));
      params.set('ox', obs.x.toFixed(4));
      params.set('oy', obs.y.toFixed(4));
      params.set('layer', observationLayer());
      params.set('orientation', obs.orientation);
      params.set('dark', String(obs.darkside));
      params.set('night', obs.nightLabels ? '1' : '0');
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
    if (state.selected) params.set('sel', state.selected.id);
    const next = '#' + params.toString();
    if (window.location.hash !== next) {
      history.replaceState(null, '', next);
    }
  }

  function readHash() {
    if (!window.location.hash || window.location.hash.length < 2) return null;
    const params = new URLSearchParams(window.location.hash.slice(1));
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
    if (hash.projection) state.projection = hash.projection;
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
      state.globe.lat = clamp(hash.globeLat, -89, 89);
    }
    if (hash.globeZoom !== null && hash.globeZoom !== undefined) {
      state.globe.zoom = clamp(hash.globeZoom, 0.6, 40);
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
      setChoice('name-language', state.language);
    }
    if (hash.labels !== undefined) {
      state.labels = Boolean(hash.labels);
      if ($('labels-toggle')) $('labels-toggle').setAttribute('aria-pressed', String(state.labels));
    }
    state.scaleBar = hash.params.get('scale') !== '0';
    $('scale-toggle').checked = state.scaleBar;
    state.classColour = hash.params.get('class-colour') !== '0';
    $('label-colour').checked = state.classColour;
    if (hash.density !== null && hash.density !== undefined) {
      state.density = clamp(hash.density, 0, MAX_DENSITY);
      if ($('label-density')) $('label-density').value = String(state.density);
      updateDensityValue();
    }
    const params = hash.params;
    for (const id of ['when', 'tz', 'observer-lat', 'observer-lon']) {
      if (params.has(id)) $(id).value = params.get(id);
    }
    const elevation = state.elevation;
    if (observing()) {
      const obs = state.observation;
      obs.zoom = clamp(Number(params.get('oz')) || 1, 0.6, 8);
      obs.x = clamp(Number(params.get('ox')) || 0, -3.36, 3.36);
      obs.y = clamp(Number(params.get('oy')) || 0, -3.36, 3.36);
      const layer = params.get('layer');
      [obs.phase, elevation.enabled] = Object.hasOwn(OBSERVATION_LAYERS, layer)
        ? OBSERVATION_LAYERS[layer] : OBSERVATION_LAYERS.optical;
      const orientation = params.get('orientation');
      obs.orientation = ['north', 'zenith', 'planet-north'].includes(orientation) ? orientation : DEFAULT_ORIENTATION;
      const darkside = params.get('dark');
      obs.darkside = darkside?.trim() && Number.isFinite(Number(darkside))
        ? clamp(Number(darkside), 0, 0.5) : DEFAULT_DARKSIDE;
      obs.nightLabels = params.get('night') === '1';
    } else elevation.enabled = params.get('elevation') === '1';
    elevation.resolution = params.get('eres') === 'low' ? 'low' : 'high';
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
    resetElevationData();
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
    const range = G.equirectTileRange(Object.assign({}, current, {
      zoom: current.zoom + boost,
    }));
    /* The extra level is only a resolution choice.  The tile geometry still
       has to use the camera's real zoom, or a 2x display would draw a world
       twice as large as the labels and graticule. */
    range.scale = Math.pow(2, state.zoom - range.z);
    range.screenTile = TILE * range.scale;
    return range;
  }

  function tileKey(z, x, y) {
    const cols = 2 ** (z + 1);
    return z + '/' + ((x % cols) + cols) % cols + '/' + y;
  }

  function tileURL(z, x, y) {
    const cols = Math.pow(2, z + 1);
    const wrapped = ((x % cols) + cols) % cols;
    const built = state.health && state.health.cache && state.health.cache.built_at;
    const version = built ? '?v=' + encodeURIComponent(built) : '';
    return api('tile/' + z + '/' + wrapped + '/' + y + '.jpg' + version);
  }

  function loadTile(z, x, y) {
    const key = tileKey(z, x, y);
    const cached = state.tiles.get(key);
    if (cached) {
      state.tiles.delete(key);
      state.tiles.set(key, cached);
      return Promise.resolve(cached);
    }
    if (state.tileFailed.has(key)) return Promise.resolve(null);
    if (state.tileLoading.has(key)) return state.tileLoading.get(key);
    const generation = state.planetGeneration;
    const image = new Image();
    image.decoding = 'async';
    const request = new Promise((resolve) => {
      const complete = (result) => {
        if (generation !== state.planetGeneration) {
          resolve(null);
          return;
        }
        state.tileLoading.delete(key);
        if (result) {
          state.tiles.set(key, result);
          if (state.tiles.size > 144) state.tiles.delete(state.tiles.keys().next().value);
        } else {
          state.tileFailed.add(key);
        }
        resolve(result);
        if (state.projection === 'equirect') requestRender();
      };
      image.onload = () => complete(image);
      image.onerror = () => complete(null);
    });
    state.tileLoading.set(key, request);
    image.src = tileURL(z, x, y);
    return request;
  }

  function parentTile(z, x, y) {
    for (let level = z; level >= 0; level -= 1) {
      const factor = 2 ** (z - level);
      const px = Math.floor(x / factor);
      const py = Math.floor(y / factor);
      const image = state.tiles.get(tileKey(level, px, py));
      if (image) {
        const size = TILE / factor;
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
    const local = state.projection === 'globe'
      ? state.globe.zoom >= 2.15
      : state.zoom >= 2.6;
    if (!local) return null;

    let west = 180, east = -180, south = 90, north = -90, valid = 0;
    const centre = state.projection === 'globe' ? state.globe.lon : state.centerLon;
    let low = Infinity, high = -Infinity;
    const grid = state.projection === 'globe' ? 5 : 4;
    for (let row = 0; row <= grid; row += 1) {
      for (let col = 0; col <= grid; col += 1) {
        const geo = G.unproject(view(),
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
    if (valid < 4 || !(high > low) || high - low > 330) return null;
    const span = high - low;
    const padLon = Math.max(0.2, span * 0.10);
    const padLat = Math.max(0.2, (north - south) * 0.10);
    west = centre + low - padLon;
    east = centre + high + padLon;
    south = clamp(south - padLat, -89.9, 89.9);
    north = clamp(north + padLat, -89.9, 89.9);

    let z = state.projection === 'globe'
      ? Math.round(3 + Math.log2(Math.max(1, state.globe.zoom)))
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
      if (across <= 6 && down <= 6 && across * down <= 36) {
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

  function ensureWorldSource(maxZoom) {
    const z = Math.min(2, maxZoom);
    ensureSource(state.source, {
      z, x0: 0, x1: 2 ** (z + 1) - 1, y0: 0, y1: 2 ** z - 1,
      bounds: { west: -180, east: 180, north: 90, south: -90 },
    }, true);
    return state.source;
  }

  async function ensureSource(slot, spec, world = false) {
    if (!spec) return;
    const key = [spec.z, spec.x0, spec.x1, spec.y0, spec.y1].join(':');
    if (slot.key === key || slot.pending?.key === key || slot.failedKey === key) return;
    // Limit detail composition to one job. Its tiles can still serve a later view.
    if (slot.pending) return;
    const request = { key };
    const generation = state.planetGeneration;
    slot.pending = request;
    const current = () => generation === state.planetGeneration &&
      slot === (world ? state.source : state.detailSource);
    const cols = spec.x1 - spec.x0 + 1;
    const rows = spec.y1 - spec.y0 + 1;
    const jobs = [];
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const x = spec.x0 + col;
        const y = spec.y0 + row;
        jobs.push(loadTile(spec.z, x, y).then(async (image) => {
          if (image) return { image, sx: 0, sy: 0, size: TILE };
          for (let level = spec.z - 1; world && level >= 0 && current(); level -= 1) {
            const scale = 2 ** (spec.z - level);
            await loadTile(level, Math.floor(x / scale), Math.floor(y / scale));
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
      layer.width = cols * TILE;
      layer.height = rows * TILE;
      const layerContext = layer.getContext('2d', { alpha: false, willReadFrequently: true });
      for (const [i, tile] of tiles.entries()) {
        layerContext.drawImage(tile.image, tile.sx, tile.sy, tile.size, tile.size,
          i % cols * TILE, Math.floor(i / cols) * TILE, TILE, TILE);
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
    const basis = G.globeBasis(state.globe.lon, state.globe.lat);
    const radius = Math.min(state.width, state.height) * 0.42 * state.globe.zoom;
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
        if (sx >= 0 && sy >= 0) {
          paintRasterPixel(out, offset, detail.pixels, sx, sy, gain);
        } else {
          paintRasterPixel(out, offset, world.pixels, textureColumn(world, lon), textureRow(world, lat), gain);
        }
      }
    }
    return image;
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
    const spec = sourceSpec();
    const detail = spec ? state.detailSource : null;
    if (spec && !state.interacting) ensureSource(detail, spec);
    const resolution = state.interacting ? 0.6 : 1;
    const width = Math.max(1, Math.round(state.width * resolution));
    const height = Math.max(1, Math.round(state.height * resolution));
    const cacheKey = [
      state.projection, state.centerLon, state.centerLat, state.zoom, state.globe.lon,
      state.globe.lat, state.globe.zoom, world.key, detail?.key, state.brightness,
      width, height,
    ].join('|');
    if (state.projected.key !== cacheKey) {
      const paint = state.projection === 'mercator' ? paintMercator : paintGlobe;
      paintProjected(cacheKey, paint(width, height, world, detail, state.brightness));
    }
    ctx.drawImage(state.projected.canvas, 0, 0, state.width, state.height);
  }

  function paintProjected(key, image) {
    const layer = state.projected.canvas || document.createElement('canvas');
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
    if (state.projection === 'globe') {
      return state.globe.zoom >= 8 ? 10 : state.globe.zoom >= 4 ? 15
        : state.globe.zoom >= 2 ? 30 : 60;
    }
    return state.zoom >= 5 ? 10 : state.zoom >= 3 ? 30 : 60;
  }

  function graticuleParallels(step) {
    if (step >= 60) return [-60, 0, 60];
    if (step >= 30) return [-60, -30, 0, 30, 60];
    if (step >= 15) return Array.from({ length: 11 }, (_, i) => -75 + i * 15);
    return Array.from({ length: 17 }, (_, i) => -80 + i * 10);
  }

  function projectPath(points, close, camera) {
    const path = new Path2D();
    for (const part of G.projectedPaths(camera, points, close)) {
      path.moveTo(part[0].x, part[0].y);
      for (const point of part.slice(1)) path.lineTo(point.x, point.y);
    }
    return path;
  }

  function drawGraticule() {
    if (observing() && state.observation.phase) return;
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

  function visibleFeatureList(camera) {
    const rows = [];
    const hideNight = observing() && state.observation.phase && !state.observation.nightLabels;
    const maximum = state.density >= MAX_DENSITY;
    const minimumSize = Math.max(1, 4 + 18 * (1 - state.density));
    for (const feature of state.features) {
      const selected = feature === state.selected;
      if (!selected && !state.active.has(feature.class)) continue;
      const point = G.project(camera, feature.lon, feature.lat);
      if (!point.visible || (!selected && hideNight && daylight(feature) < 0)) continue;
      const kind = String(feature.kind || '').split(',')[0].trim().toLowerCase();
      const region = REGION_KINDS.has(kind);
      const apparentPx = Math.max(0, Number(feature.diameter_km) || 0) / G.kmPerPixel(camera, feature.lat);
      const size = G.isDisk(camera) ? apparentPx * Math.sqrt(point.depth) : apparentPx;
      const pointOnly = POINT_CLASSES.has(feature.class) || !feature.diameter_km;
      const landmark = feature.priority === 'landmark';
      if (!selected && !landmark && (state.density === 0 || (!maximum &&
          (pointOnly ? viewZoom() < 2 && state.density < 0.9 : size < minimumSize)))) continue;
      const score = Math.log2(1 + size) * 20 + (region ? 14 : LINE_KINDS.has(kind) ? 5 : 0);
      rows.push({ feature, point, kind, region, apparentPx, score, selected, landmark });
    }
    rows.sort((a, b) => Number(b.selected) - Number(a.selected) || Number(b.landmark) - Number(a.landmark) || b.score - a.score);
    return rows;
  }

  function layoutLabel(row, camera, frame, occupied) {
    const text = featureLabel(row.feature);
    if (!text) return null;
    const fontSize = state.font || labelScale * (row.landmark || row.region ? 13.5 : row.apparentPx > 80 ? 12.5 : 11.5);
    const style = LINE_KINDS.has(row.kind) ? 'italic' : 'normal';
    const weight = row.selected || row.landmark || state.bold ? 650 : row.region ? 550 : 450;
    const font = `${style} ${weight} ${fontSize}px "PingFang SC", "Noto Sans SC", system-ui, sans-serif`;
    ctx.font = font;
    const maxWidth = frame.right - frame.left - 5;
    const width = Math.min(ctx.measureText(text).width, maxWidth);
    const height = fontSize * 1.3;
    if (width <= 0) return null;
    const centerCrater = row.kind === 'crater' && row.apparentPx > width * 1.5;
    const candidates = L.positions(row.point, width, height, row.region || centerCrater);
    if (state.follow && state.outlines && LINE_KINDS.has(row.kind) && !row.selected &&
        ['LineString', 'MultiLineString'].includes(row.feature.outline?.type)) {
      const paths = outlinePaths(row.feature).flatMap((line) => G.projectedPaths(camera, line));
      const along = L.alongPath(paths, width, height, frame);
      if (along) candidates.unshift(along);
    }
    if (row.selected) {
      candidates.push(L.box(
        clamp(row.point.x, frame.left + width / 2, frame.right - width / 2),
        clamp(row.point.y - 12, frame.top + height / 2, frame.bottom - height / 2),
        width, height));
    }
    const chosen = L.choose(candidates, occupied, frame, state.avoid && (state.density <= 1 || row.landmark));
    return chosen && { ...chosen, width, height, text, font, ...row };
  }

  function outlinePaths(feature) {
    const outline = feature && feature.outline;
    if (!outline) return [];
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

  function drawFeatureGeometry(row, camera) {
    const { feature, selected, apparentPx } = row;
    const paths = state.outlines ? outlinePaths(feature) : [];
    ctx.save();
    clipToMap(ctx, camera);
    ctx.strokeStyle = classColour(feature);
    ctx.lineWidth = selected ? 1.45 : 0.9;
    if (selected) {
      ctx.shadowColor = PLANETS[state.planet].accent;
      ctx.shadowBlur = 6;
    }
    if (paths.length && (selected || apparentPx >= 20)) {
      const closed = ['Polygon', 'MultiPolygon'].includes(feature.outline?.type);
      ctx.globalAlpha = selected ? 0.88 : 0.33;
      for (const path of paths) ctx.stroke(projectPath(path, closed, camera));
    } else if ((state.rings || (selected && state.outlines)) && apparentPx >= 8) {
      ctx.globalAlpha = selected ? 0.66 : 0.2;
      ctx.setLineDash([3, 4]);
      const ring = G.diameterCircle(feature.lon, feature.lat, feature.diameter_km, camera.radiusKm);
      ctx.stroke(projectPath(ring, true, camera));
    }
    ctx.restore();
  }

  function drawMarker(point, colour, selected) {
    ctx.save();
    ctx.shadowColor = selected ? PLANETS[state.planet].accent : 'rgba(0, 0, 0, .75)';
    ctx.shadowBlur = selected ? 8 : 3;
    ctx.fillStyle = selected ? '#fff4ea' : colour;
    ctx.beginPath();
    ctx.arc(point.x, point.y, selected ? 3.4 : 2, 0, Math.PI * 2);
    ctx.fill();
    if (!selected) {
      ctx.strokeStyle = 'rgba(5, 7, 11, .92)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();
  }

  function paintLabel(item) {
    const { point, text, font, x, y, width, height, angle, selected } = item;
    const colour = classColour(item.feature);
    const nearX = clamp(point.x, x - width / 2, x + width / 2);
    const nearY = clamp(point.y, y - height / 2, y + height / 2);
    const distance = Math.hypot(nearX - point.x, nearY - point.y);
    ctx.save();
    if (!item.along && !item.centered && (selected || distance > 11)) {
      ctx.beginPath();
      ctx.moveTo(point.x, point.y);
      ctx.lineTo(nearX, nearY);
      ctx.strokeStyle = colour;
      ctx.lineWidth = 0.8;
      ctx.globalAlpha = selected ? 0.8 : 0.45;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    if (!item.along && (!item.centered || selected)) drawMarker(point, colour, selected);
    ctx.translate(x, y);
    if (angle) ctx.rotate(angle);
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    if (state.strokeWidth > 0) {
      ctx.lineWidth = state.strokeWidth * 2;
      ctx.strokeStyle = state.textStroke;
      ctx.strokeText(text, 0, 0, width);
    }
    ctx.fillStyle = selected ? '#ffffff' : colour;
    if (selected) {
      ctx.shadowColor = state.classColour ? colour : PLANETS[state.planet].accent;
      ctx.shadowBlur = 8;
    }
    ctx.fillText(text, 0, 0, width);
    ctx.restore();
  }

  function drawLabels() {
    state.labelHits = [];
    if (!state.labels || !state.features.length) return;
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
    const budget = state.density >= MAX_DENSITY ? Infinity
      : Math.max(4, Math.round(area * state.density / 3900));
    const occupied = [];
    for (const row of visibleFeatureList(camera)) {
      if (occupied.length >= budget && !row.landmark && !row.selected) break;
      const label = layoutLabel(row, camera, frame, occupied);
      if (!label) continue;
      occupied.push(label.box);
      state.labelHits.push(label);
    }
    for (const label of state.labelHits) drawFeatureGeometry(label, camera);
    for (const label of [...state.labelHits].reverse()) paintLabel(label);
  }

  function hitTest(x, y) {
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

  /* ── tooltip, selection, search ────────────────────────────────────── */

  function showTooltip(feature, x, y) {
    const node = $('map-tooltip');
    if (!node) return;
    if (!feature) {
      node.hidden = true;
      stage.style.cursor = '';
      return;
    }
    const cls = classById(feature.class);
    const parts = [];
    parts.push('<b>' + escapeHTML(featureLabel(feature)) + '</b>');
    if (state.planet === 'mars' && state.language === 'zh' && feature.name_zh && feature.name_en &&
        feature.name_en !== feature.name_zh) {
      parts.push('<span class="muted">' + escapeHTML(feature.name_en) + '</span>');
    }
    const meta = [];
    if (cls) meta.push(escapeHTML(classLabel(cls)));
    if (!cls && feature.kind) meta.push(escapeHTML(feature.kind));
    if (feature.diameter_km > 0) meta.push(formatNumber(feature.diameter_km, 0) + ' km');
    if (meta.length) parts.push('<span class="muted">' + meta.join(' · ') + '</span>');
    parts.push('<span class="muted">' + G.formatCoord(feature.lon, feature.lat) + '</span>');
    node.innerHTML = parts.join('<br>');
    node.hidden = false;
    const padding = 14;
    const width = node.offsetWidth || 220;
    const height = node.offsetHeight || 60;
    let left = x + padding;
    let top = y + padding;
    if (left + width > state.width - 8) left = x - width - padding;
    if (top + height > state.height - 8) top = y - height - padding;
    node.style.left = clamp(left, 8, state.width - width - 8) + 'px';
    node.style.top = clamp(top, 8, state.height - height - 8) + 'px';
    stage.style.cursor = 'pointer';
  }

  function tag(text, cls) {
    const span = document.createElement('span');
    span.className = 'tag' + (cls ? ' ' + cls : '');
    span.textContent = text;
    return span;
  }

  function updateSelectionPanel() {
    const host = $('selection-info');
    if (!host) return;
    host.innerHTML = '';
    const feature = state.selected;
    if (!feature) {
      host.className = 'selection-info empty';
      host.textContent = '—';
      return;
    }
    host.className = 'selection-info';
    const name = document.createElement('div');
    name.className = 'selection-name';
    name.textContent = featureLabel(feature);
    host.appendChild(name);
    if (state.planet === 'mars' && feature.name_en && feature.name_zh && feature.name_en !== feature.name_zh &&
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
    if (feature.note) {
      const note = document.createElement('p');
      note.className = 'selection-note';
      note.textContent = feature.note;
      host.appendChild(note);
    }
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
    if (feature.diameter_km > 0) add('直径', formatNumber(feature.diameter_km, 0) + ' km');
    if (feature.outline_source) add('轮廓来源', feature.outline_source);
    const showingElevation = state.elevation.enabled;
    const storedElevation = state.featureElevations.get(feature.id);
    const elevation = state.health?.dem?.custom ? storedElevation : feature.elevation_m ?? storedElevation;
    if (showingElevation) add('高程', displayedElevation(feature.lon, feature.lat));
    else if (Number.isFinite(elevation)) add('高程', formatElevation(elevation));
    host.appendChild(kv);
    if (!showingElevation && elevation === undefined) requestFeatureElevation(feature);
  }

  function selectFeature(feature, options) {
    state.selected = feature || null;
    updateSelectionPanel();
    if (feature && options && options.fly) flyTo(feature);
    scheduleHash();
    requestRender();
  }

  function clearSelection() {
    if (!state.selected) return;
    state.selected = null;
    updateSelectionPanel();
    scheduleHash();
    requestRender();
  }

  async function requestFeatureElevation(feature) {
    if (state.featureElevations.has(feature.id)) return;
    const generation = state.planetGeneration;
    state.featureElevations.set(feature.id, null);
    try {
      const response = await fetch(api(`point?lon=${feature.lon}&lat=${feature.lat}&radius=4`));
      if (!response.ok) throw new Error('高程读取失败');
      const payload = await response.json();
      if (generation !== state.planetGeneration) return;
      const value = payload.elevation?.elevation_m;
      if (Number.isFinite(value)) {
        state.featureElevations.set(feature.id, value);
        if (state.selected === feature) updateSelectionPanel();
      }
    } catch (error) {
      if (generation === state.planetGeneration) state.featureElevations.delete(feature.id);
    }
  }

  function flyTo(feature) {
    if (!feature) return;
    if (observing()) {
      const camera = view();
      const basis = G.diskBasis(camera);
      if (!basis || O.dot(basis.up, O.vector(feature.lon, feature.lat)) <= 0.02) {
        setStatus(basis ? '该地貌位于观测盘面背面' : '正在计算观测盘面');
        return;
      }
      const point = G.project(camera, feature.lon, feature.lat, Infinity);
      const size = Math.min(state.width, state.height);
      state.observation.x += (state.width / 2 - point.x) / size;
      state.observation.y += (state.height / 2 - point.y) / size;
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
        lat: clamp(feature.lat, -88, 88),
        zoom: clamp(Math.max(state.globe.zoom, feature.diameter_km > 700 ? 2.3 : 3.4), 1, 14),
      };
      if (reduced) {
        state.globe.lon = target.lon;
        state.globe.lat = target.lat;
        state.globe.zoom = target.zoom;
        state.centerLon = target.lon;
        state.centerLat = target.lat;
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
    const started = performance.now();
    const duration = 320;
    state.interacting = true;
    function step(now) {
      if (generation !== state.planetGeneration || projection !== state.projection) return;
      const t = clamp((now - started) / duration, 0, 1);
      const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      state.centerLon = G.wrapLon(start.lon + dLon * ease);
      state.centerLat = start.lat + (lat - start.lat) * ease;
      state.zoom = start.zoom + (zoom - start.zoom) * ease;
      state.projected.key = '';
      updateViewLabel();
      requestRender();
      if (t < 1) requestAnimationFrame(step);
      else {
        state.interacting = false;
        scheduleHash();
        requestRender();
      }
    }
    requestAnimationFrame(step);
  }

  function animateGlobe(target) {
    const start = {
      lon: state.globe.lon, lat: state.globe.lat, zoom: state.globe.zoom,
    };
    const dLon = G.wrapLon(target.lon - start.lon);
    const generation = state.planetGeneration;
    const started = performance.now();
    const duration = 340;
    state.interacting = true;
    function step(now) {
      if (generation !== state.planetGeneration || state.projection !== 'globe') return;
      const t = clamp((now - started) / duration, 0, 1);
      const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      state.globe.lon = G.wrapLon(start.lon + dLon * ease);
      state.globe.lat = start.lat + (target.lat - start.lat) * ease;
      state.globe.zoom = start.zoom + (target.zoom - start.zoom) * ease;
      state.centerLon = state.globe.lon;
      state.centerLat = state.globe.lat;
      state.projected.key = '';
      updateViewLabel();
      requestRender();
      if (t < 1) requestAnimationFrame(step);
      else {
        state.interacting = false;
        scheduleHash();
        requestRender();
      }
    }
    requestAnimationFrame(step);
  }

  function featureMatches(feature, query) {
    const needle = query.toLowerCase();
    const fields = [feature.name_zh, feature.name_en, feature.name, feature.kind, feature.class];
    for (const alias of feature.aliases || []) fields.push(alias);
    return fields.some((field) => String(field || '').toLowerCase().includes(needle));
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
    const matches = state.features
      .filter((feature) => featureMatches(feature, text))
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
        const name = document.createElement('span');
        name.textContent = featureSearchName(feature);
        button.appendChild(name);
        const cls = classById(feature.class);
        if (cls) {
          const small = document.createElement('small');
          small.textContent = classLabel(cls);
          button.appendChild(small);
        }
        button.addEventListener('click', () => {
          host.hidden = true;
          $('search-input').value = '';
          selectFeature(feature, { fly: true });
        });
        host.appendChild(button);
      }
    }
    host.hidden = false;
  }

  /* ── pointer, wheel, touch ─────────────────────────────────────────── */

  function pointerPoint(event) {
    const rect = stage.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function updatePointerReadout(x, y) {
    const geo = G.unproject(view(), x, y);
    state.pointer = geo ? { x, y, lon: geo.lon, lat: geo.lat } : null;
    if (geo) {
      $('fact-lon').textContent = G.formatLon(geo.lon);
      $('fact-lat').textContent = G.formatLat(geo.lat);
      requestElevation(geo.lon, geo.lat);
      const coords = G.formatCoord(geo.lon, geo.lat);
      if (coords !== state.lastCoords) {
        state.lastCoords = coords;
        $('map-coords').textContent = coords;
      }
    } else {
      state.lastCoords = '';
      state.pointElevationKey = '';
      $('fact-lon').textContent = '—';
      $('fact-lat').textContent = '—';
      $('fact-elevation').textContent = '—';
      $('map-coords').textContent = '—';
    }
  }

  function requestElevation(lon, lat) {
    if (state.elevation.enabled) {
      $('fact-elevation').textContent = displayedElevation(lon, lat);
      return;
    }
    const key = lon.toFixed(3) + ',' + lat.toFixed(3);
    if (key === state.pointElevationKey) return;
    state.pointElevationKey = key;
    if (state.elevationTimer) clearTimeout(state.elevationTimer);
    const generation = state.planetGeneration;
    state.elevationTimer = setTimeout(async () => {
      state.elevationTimer = null;
      try {
        const response = await fetch(api(`point?lon=${lon}&lat=${lat}&radius=2`));
        if (generation !== state.planetGeneration || key !== state.pointElevationKey) return;
        if (!response.ok) {
          $('fact-elevation').textContent = '—';
          return;
        }
        const payload = await response.json();
        if (generation !== state.planetGeneration || key !== state.pointElevationKey) return;
        if (payload.elevation && Number.isFinite(payload.elevation.elevation_m)) {
          $('fact-elevation').textContent = formatElevation(payload.elevation.elevation_m, Boolean(payload.elevation.source));
        } else {
          $('fact-elevation').textContent = '—';
        }
      } catch (error) {
        if (generation === state.planetGeneration && key === state.pointElevationKey) $('fact-elevation').textContent = '—';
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

  function startDrag(event) {
    if (event.button !== undefined && event.button !== 0) return;
    const point = pointerPoint(event);
    state.drag = {
      x: point.x,
      y: point.y,
      lon: state.centerLon,
      lat: state.centerLat,
      mercY: G.mercatorY(state.centerLat),
      globeLon: state.globe.lon,
      globeLat: state.globe.lat,
      globeZoom: state.globe.zoom,
      diskX: state.observation.x, diskY: state.observation.y,
      moved: false,
      pointerId: event.pointerId,
    };
    state.pointers.set(event.pointerId, point);
    if (state.pointers.size === 2) {
      const values = Array.from(state.pointers.values());
      state.pinch = {
        distance: Math.hypot(values[0].x - values[1].x, values[0].y - values[1].y),
        zoom: viewZoom(),
      };
    }
    state.interacting = true;
    stage.classList.add('dragging');
    if (canvas.setPointerCapture) {
      try { canvas.setPointerCapture(event.pointerId); } catch (error) { /* no-op */ }
    }
    showTooltip(null, 0, 0);
  }

  function moveDrag(event) {
    const point = pointerPoint(event);
    state.pointers.set(event.pointerId, point);
    if (state.pinch && state.pointers.size >= 2) {
      const values = Array.from(state.pointers.values());
      const distance = Math.hypot(values[0].x - values[1].x, values[0].y - values[1].y);
      const ratio = distance / Math.max(1, state.pinch.distance);
      state.drag.moved = true;
      if (observing()) {
        setObservationZoom(clamp(state.pinch.zoom * ratio, 0.6, 8), state.width / 2, state.height / 2);
      } else if (state.projection === 'globe') {
        state.globe.zoom = clamp(state.pinch.zoom * ratio, 0.6, 40);
      } else {
        state.zoom = clamp(state.pinch.zoom + Math.log2(ratio), MIN_ZOOM, DISPLAY_MAX_ZOOM);
      }
      constrainMapCamera();
      state.projected.key = '';
      updateViewLabel();
      requestRender();
      return;
    }
    if (!state.drag) return;
    const dx = point.x - state.drag.x;
    const dy = point.y - state.drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) state.drag.moved = true;
    if (observing()) {
      const size = Math.min(state.width, state.height);
      const bound = state.observation.zoom * 0.42;
      state.observation.x = clamp(state.drag.diskX + dx / size, -bound, bound);
      state.observation.y = clamp(state.drag.diskY + dy / size, -bound, bound);
    } else if (state.projection === 'globe') {
      const radius = Math.min(state.width, state.height) * 0.42 * state.globe.zoom;
      const factor = 1.25 * R2D / Math.max(1, radius);
      state.globe.lon = G.wrapLon(state.drag.globeLon - dx * factor);
      state.globe.lat = clamp(state.drag.globeLat + dy * factor, -89, 89);
      state.centerLon = state.globe.lon;
      state.centerLat = state.globe.lat;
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
    const point = pointerPoint(event);
    const wasClick = state.drag && !state.drag.moved;
    const pointerId = event.pointerId;
    state.pointers.delete(pointerId);
    if (state.pointers.size < 2) state.pinch = null;
    if (canvas.releasePointerCapture) {
      try { canvas.releasePointerCapture(pointerId); } catch (error) { /* no-op */ }
    }
    if (state.drag && wasClick && event.type !== 'pointercancel') {
      const feature = hitTest(point.x, point.y);
      if (feature) selectFeature(feature);
      else clearSelection();
    }
    state.drag = null;
    state.interacting = false;
    stage.classList.remove('dragging');
    scheduleHash();
    requestRender();
  }

  function setObservationZoom(next, x, y) {
    const obs = state.observation;
    const scale = next / obs.zoom;
    const size = Math.min(state.width, state.height);
    const bound = 0.42 * next;
    obs.x = clamp(obs.x * scale + (x - state.width / 2) / size * (1 - scale), -bound, bound);
    obs.y = clamp(obs.y * scale + (y - state.height / 2) / size * (1 - scale), -bound, bound);
    obs.zoom = next;
  }

  function zoomAt(delta, x, y) {
    if (observing()) {
      setObservationZoom(clamp(state.observation.zoom * Math.exp(-delta * 0.0012), 0.6, 8), x, y);
      state.projected.key = '';
      scheduleHash();
      requestRender();
      return;
    }
    if (state.projection === 'globe') {
      const next = clamp(state.globe.zoom * Math.exp(-delta * 0.0012), 0.6, 40);
      state.globe.zoom = next;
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
    zoomAt(event.deltaY, point.x, point.y);
  }

  function handlePointerMove(event) {
    const point = pointerPoint(event);
    if (state.drag) {
      moveDrag(event);
      return;
    }
    updatePointerReadout(point.x, point.y);
    const feature = hitTest(point.x, point.y);
    if (feature !== state.hover) {
      state.hover = feature;
      showTooltip(feature, point.x, point.y);
    } else if (feature) {
      showTooltip(feature, point.x, point.y);
    }
  }

  function handlePointerLeave() {
    if (state.drag) return;
    state.hover = null;
    state.pointer = null;
    showTooltip(null, 0, 0);
    $('map-coords').textContent = '—';
  }

  /* ── scale / coords / readouts ─────────────────────────────────────── */

  function updateScaleBar() {
    const scale = $('scale-bar');
    scale.hidden = !state.scaleBar || (observing() && !state.observation.report);
    const kmPerPx = G.kmPerPixel(view(), state.centerLat);
    if (!(kmPerPx > 0) || scale.hidden) {
      $('scale-label').textContent = '';
      return;
    }
    const target = 112;
    let km = G.niceStep(kmPerPx * target);
    let px = km / kmPerPx;
    if (px > 190) {
      km = G.niceStep(kmPerPx * 190);
      px = km / kmPerPx;
    }
    const text = Math.round(km).toLocaleString('zh-CN', { maximumFractionDigits: 0 }) + ' km';
    $('scale-label').textContent = text;
    $('scale-rule').style.width = clamp(px, 20, 200).toFixed(0) + 'px';
  }

  function drawBackground() {
    const key = state.width + 'x' + state.height;
    if (!state.starCanvas || state.starKey !== key) {
      const off = document.createElement('canvas');
      off.width = Math.max(1, Math.round(state.width));
      off.height = Math.max(1, Math.round(state.height));
      const octx = off.getContext('2d');
      octx.fillStyle = '#05060a';
      octx.fillRect(0, 0, off.width, off.height);
      const gradient = octx.createRadialGradient(
        off.width * 0.5, off.height * 0.5, 1,
        off.width * 0.5, off.height * 0.5, Math.max(off.width, off.height) * 0.7);
      gradient.addColorStop(0, 'rgba(32, 24, 20, .26)');
      gradient.addColorStop(0.55, 'rgba(10, 13, 19, .12)');
      gradient.addColorStop(1, 'rgba(2, 3, 6, 0)');
      octx.fillStyle = gradient;
      octx.fillRect(0, 0, off.width, off.height);
      let seed = 0x9e3779b9;
      const random = () => {
        seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      for (let i = 0; i < 230; i += 1) {
        const x = random() * off.width;
        const y = random() * off.height;
        const radius = random() < 0.9 ? 0.4 + random() * 0.7 : 0.9 + random();
        octx.fillStyle = `rgba(${190 + Math.floor(random() * 60)}, ${200 + Math.floor(random() * 40)}, 255, ${0.12 + random() * 0.4})`;
        octx.beginPath();
        octx.arc(x, y, radius, 0, Math.PI * 2);
        octx.fill();
      }
      state.starCanvas = off;
      state.starKey = key;
    }
    ctx.drawImage(state.starCanvas, 0, 0, state.width, state.height);
  }

  function draw() {
    if (!state.width || !state.height) return;
    constrainMapCamera();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(canvas.width / state.width, 0, 0, canvas.height / state.height, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.filter = 'none';
    ctx.beginPath();
    if (observing()) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, state.width, state.height);
    } else drawBackground();
    if (observing() || state.elevation.enabled) drawSurface();
    else if (state.projection === 'equirect') drawEquirect();
    else drawProjected();
    if (state.projection === 'globe') drawGlobeRim();
    drawGraticule();
    drawLabels();
    updateScaleBar();
    updateViewLabel();
    if (!state.pointer) {
      const report = state.observation.report;
      const center = observing() ? report && report.subobserver : [state.centerLon, state.centerLat];
      if (center) {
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
    if (desktop) labelScale = parseFloat(getComputedStyle(document.documentElement).fontSize) / 13;
    const rect = stage.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (width === state.width && height === state.height && dpr === state.dpr &&
        canvas.width === Math.round(width * dpr)) {
      return;
    }
    const fittedMercator = state.projection === 'mercator' && Math.abs(state.zoom - G.fitZoom(view())) <= 0.001;
    state.width = width;
    state.height = height;
    state.dpr = dpr;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    state.projected.key = '';
    state.starKey = '';
    if (!state.fitted || fittedMercator) {
      state.zoom = G.fitZoom(view(), state.projection);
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
    const obs = state.observation;
    const active = observing();
    const { phase } = obs;
    $('projection').value = state.projection;
    $('observation-display').hidden = !active;
    $('phase-toggle').hidden = !active;
    $('map-layer-label').textContent = active ? '盘面' : '底图';
    $('darkside-field').hidden = !active || !phase || !PLANETS[state.planet].darkside;
    $('night-labels').hidden = !active || !phase;
    $('elevation-options').hidden = !state.elevation.enabled;
    $('geometry-settings').hidden = active && phase;
    $('phase-toggle').setAttribute('aria-pressed', String(phase));
    $('elevation-toggle').setAttribute('aria-pressed', String(state.elevation.enabled));
    $('orientation').value = obs.orientation;
    $('darkside').value = obs.darkside;
    $('darkside-value').value = formatNumber(obs.darkside * 100, 1) + '%';
    $('night-labels').setAttribute('aria-pressed', String(obs.nightLabels));
    if (state.elevation.enabled) updateElevationControls();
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
    $('elevation-offset-value').value = (elevation.offset > 0 ? '+' : '') + Math.round(elevation.offset * 100) + '%';

    const table = reliefPalette();
    const stops = Array.from({ length: 25 }, (_, i) => {
      const index = Math.round(1023 * i / 24) * 3;
      return `rgb(${table[index]},${table[index + 1]},${table[index + 2]})`;
    });
    $('elevation-offset').style.setProperty('--elevation-gradient', `linear-gradient(to right, ${stops.join(',')})`);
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

  function changeObservationSetting(key, value) {
    state.observation[key] = value;
    updateDisplayControls();
    if (key === 'orientation') updateSelectionPanel();
    state.projected.key = '';
    scheduleHash();
    requestRender();
  }

  function resetElevationData() {
    Object.assign(state.elevation, { dem: null, demRequest: null, demBounds: null, viewRange: null });
    state.pointElevationKey = '';
  }

  function refreshElevationReadouts() {
    const point = state.pointer;
    if (point) requestElevation(point.lon, point.lat);
    else $('fact-elevation').textContent = '—';
    if (state.selected) updateSelectionPanel();
  }

  function changeElevationSetting(key, value) {
    const elevation = state.elevation;
    elevation[key] = value;
    if (key === 'manualRange') elevation.rangeMode = 'manual';
    const sourceChanged = key === 'fill' || key === 'resolution';
    if (sourceChanged || (key === 'enabled' && value && elevation.dem === false)) resetElevationData();
    if (sourceChanged || key === 'enabled') {
      state.pointElevationKey = '';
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
    if (elevation.demRequest) return true;
    const request = new URLSearchParams({ resolution: elevation.resolution, fill: fill ? '1' : '0', v: version });
    elevation.demRequest = request;
    const generation = state.planetGeneration;
    const image = new Image();
    image.onload = () => {
      if (generation !== state.planetGeneration || elevation.demRequest !== request) return;
      const off = document.createElement('canvas');
      off.width = image.naturalWidth;
      off.height = image.naturalHeight;
      const layer = off.getContext('2d');
      layer.drawImage(image, 0, 0);
      elevation.dem = layer.getImageData(0, 0, off.width, off.height);
      elevation.demBounds = O.demBounds(elevation.dem);
      updateElevationControls();
      refreshElevationReadouts();
      state.projected.key = '';
      requestRender();
    };
    image.onerror = () => {
      if (generation !== state.planetGeneration || elevation.demRequest !== request) return;
      elevation.dem = false;
      requestRender();
    };
    image.src = api('dem.png?' + request);
    return true;
  }

  function drawSurface() {
    const obs = state.observation;
    const elevation = state.elevation;
    const active = observing();
    const phase = active && obs.phase;
    const relief = elevation.enabled;
    if (!state.health) return;
    if (active && !obs.report) {
      setLoading($('ephemeris-error').textContent || '计算观测星历…');
      return;
    }
    if (relief) {
      const available = loadElevationDEM();
      if (!elevation.dem) {
        const status = !available ? '当前分辨率的高程缓存尚未生成'
          : elevation.dem === false ? '高程数据读取失败' : '载入高程数据…';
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
    const resolution = state.interacting ? 0.6 : 1;
    const width = Math.max(1, Math.round(state.width * resolution));
    const height = Math.max(1, Math.round(state.height * resolution));
    const key = [camera.projection, camera.width, camera.height, width, height, state.brightness,
      disk ? [basis.up, basis.east, basis.north, camera.globe.zoom, center.x, center.y]
        : [camera.centerLon, camera.centerLat, camera.zoom], phase, phase && obs.report.sun, phase && obs.darkside,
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
          planet: state.planet, surface: state.source.pixels,
          darkside: PLANETS[state.planet].darkside ? obs.darkside : 0 });
      } else O.paintFlatElevation(output, camera, settings);
      paintProjected(key, output);
    }
    ctx.drawImage(state.projected.canvas, 0, 0, state.width, state.height);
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
    for (const [id, [key, digits, unit]] of Object.entries(READOUT)) {
      const value = report && report[key];
      $(id).textContent = Number.isFinite(value)
        ? formatNumber(key === 'illuminated' ? value * 100 : value, digits) + unit : '—';
    }
    $('mi-subobserver').textContent = report ? G.formatCoord(...report.subobserver) : '—';
    $('mi-subsolar').textContent = report ? G.formatCoord(...report.subsolar) : '—';
    $('mi-alt').classList.toggle('below-horizon', Boolean(report && report.altitude_deg < 0));
  }

  function setEphemerisError(message) {
    $('ephemeris-error').hidden = !message;
    $('ephemeris-error').textContent = message;
  }

  async function loadObservation() {
    const obs = state.observation;
    const when = $('when').value;
    const station = observer();
    const zone = parseTz($('tz').value);
    const error = !when || !$('when').validity.valid ? '请输入有效的观测时间'
      : zone === null ? '请输入有效的 UTC 时区偏移'
      : !station ? '请输入有效的观测经纬度' : '';
    if (error) {
      obs.report = null;
      updateReadout(null);
      setEphemerisError(error);
      requestRender();
      return;
    }
    const params = new URLSearchParams({ when, tz: String(zone),
      lat: String(station.lat), lon: String(station.lon) });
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
      if (obs.request === controller) obs.request = null;
      requestRender();
    }
  }

  function scheduleEphemeris() {
    clearTimeout(state.ephemerisTimer);
    state.observation.request?.abort();
    state.observation.request = null;
    state.ephemerisTimer = setTimeout(loadObservation, 120);
    scheduleHash();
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
    $('desktop-spk-active').textContent = spk ? `${spk.name} · ${spk.start} 至 ${spk.end}` : '—';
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
        resetElevationData();
        state.featureElevations.clear();
        state.projected.key = '';
      }
      if (!isDEM || state.planet === planet) {
        await loadHealth();
        refreshElevationReadouts();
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

  function applyHealth(health) {
    state.health = health;
    const variants = health.dem_variants;
    if (!variants?.[state.elevation.resolution]?.version && variants?.low?.version) {
      state.elevation.resolution = 'low';
    }
    updateDisplayControls();
    updateDesktopSources();
    if (health.version && $('map-version')) $('map-version').textContent = health.version;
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
    if (desktop && health.offline_error) {
      const alert = $('desktop-pack-alert');
      alert.textContent = health.offline_error;
      alert.hidden = false;
    } else {
      $('desktop-pack-alert').hidden = true;
    }
    const colorResolution = health.cache.available
      ? Math.PI * health.radius_km * 1000 / (health.cache.tile_size * 2 ** health.cache.max_zoom)
      : health.color?.resolution_m;
    $('fact-color').textContent = formatResolution(colorResolution);
    $('fact-color').title = health.color ? `源 ${formatResolution(health.color.resolution_m)}` : '';
    $('fact-dem').textContent = formatResolution(health.dem?.resolution_m);
    $('feature-count').textContent = `${formatNumber(health.feature_count, 0)} 个地貌`;
    const sourceBits = [];
    if (health.color) sourceBits.push(health.color.name);
    if (health.color_fallback) sourceBits.push(health.color_fallback);
    if (health.dem) sourceBits.push(health.dem.name);
    if (health.dem_fallback) sourceBits.push(health.dem_fallback);
    $('source-label').textContent = sourceBits.join(' · ');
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
    state.features = Array.isArray(payload.features) ? payload.features : [];
    state.classes = Array.isArray(payload.classes) ? payload.classes : [];
    state.featureById = new Map(state.features.map((feature) => [feature.id, feature]));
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
    if (selectedId) state.selected = state.featureById.get(selectedId) || null;
    updateSelectionPanel();
    requestRender();
  }

  async function loadHealth() {
    const generation = state.planetGeneration;
    try {
      const response = await fetch(api('health'));
      if (!response.ok) throw new Error('健康检查失败');
      const payload = await response.json();
      if (generation === state.planetGeneration) applyHealth(payload);
    } catch (error) {
      if (generation !== state.planetGeneration) return;
      setStatus('无法连接本地地图服务', true);
      setLoading('');
    }
  }

  async function loadFeatures(force) {
    const generation = state.planetGeneration;
    try {
      const response = await fetch(api('features' + (force ? '?reload=1' : '')));
      if (!response.ok) throw new Error('标注读取失败');
      const payload = await response.json();
      if (generation === state.planetGeneration) applyFeatures(payload);
    } catch (error) {
      if (generation === state.planetGeneration) setStatus(String(error.message || error), true);
    }
  }

  function planetFromURL() {
    const path = window.location.pathname.replace(/^\/|\/$/g, '');
    return Object.hasOwn(PLANETS, path) ? path : 'mars';
  }

  async function switchPlanet(planet, hash, reset) {
    const generation = ++state.planetGeneration;
    state.planet = planet;
    state.health = null;
    state.features = [];
    state.classes = [];
    state.featureById.clear();
    state.source = emptySource();
    state.detailSource = emptySource();
    state.projected = { key: '', canvas: null };
    state.observation.request?.abort();
    Object.assign(state.observation, { request: null, report: null });
    resetElevationData();
    Object.assign(state.elevation, { manualRange: null, rangeMode: 'global' });
    state.tiles.clear();
    state.tileFailed.clear();
    state.tileLoading.clear();
    state.active.clear();
    state.__touchedClasses = false;
    state.selected = null;
    state.hover = null;
    state.pointer = null;
    state.labelHits = [];
    state.featureElevations.clear();
    state.pointElevationKey = '';
    state.lastCoords = '';
    state.drag = null;
    state.pinch = null;
    state.pointers.clear();
    state.interacting = false;
    stage.classList.remove('dragging');
    clearTimeout(state.elevationTimer);
    clearTimeout(state.ephemerisTimer);
    showTooltip(null, 0, 0);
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
    $('name-language').hidden = planet !== 'mars';
    setChoice('name-language', state.language);
    document.title = body.name + '地图 · PlanetPhase';
    document.body.style.setProperty('--accent', body.accent);
    $('body-info-title').textContent = body.name + '信息';
    $('observation-readout').open = false;
    setEphemerisError('');
    for (const link of document.querySelectorAll('[data-planet]')) {
      if (link.dataset.planet === planet) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    refreshClassChips();
    updateReadout(null);
    updateSelectionPanel();
    updateDisplayControls();
    if (hash) applyHash(hash);
    else if (reset) fitView();
    setStatus('载入' + body.name + '地图…');
    setLoading('载入地图…');
    scheduleEphemeris();
    requestRender();
    await Promise.all([loadHealth(), loadFeatures(false)]);
    if (generation !== state.planetGeneration) return;
    if (hash && hash.selected) {
      const selected = state.featureById.get(hash.selected);
      if (selected) selectFeature(selected);
    }
    updateSearchHint();
    requestRender();
  }

  function bindSidebar(side) {
    const shell = $('map-shell');
    const separator = $('split-' + side);
    const panel = $('map-' + side);
    const other = $(side === 'left' ? 'map-right' : 'map-left');
    const direction = side === 'left' ? 1 : -1;
    const minimum = 190;
    let previous = null;
    let drag = null;
    const width = () => Math.round(panel.getBoundingClientRect().width);
    const limit = () => Math.max(minimum, Math.min(560, shell.clientWidth - other.offsetWidth - 280));
    const setWidth = (requested) => {
      const value = requested < 95 ? 0 : clamp(Math.round(requested), minimum, limit());
      shell.style.setProperty('--panel-' + side, value + 'px');
      shell.setAttribute('data-hide-' + side, String(value === 0));
      separator.dataset.collapsed = String(value === 0);
      separator.setAttribute('aria-valuenow', value);
      separator.setAttribute('aria-valuetext', value ? value + ' 像素' : '已收起');
      separator.setAttribute('aria-valuemax', limit());
    };
    const toggle = () => {
      const current = width();
      if (current) previous = current;
      setWidth(current ? 0 : previous || 280);
    };
    separator.setAttribute('aria-valuemin', '0');
    separator.title = '拖动调整宽度，拖到边缘收起，点击收起的分隔条展开';
    separator.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      drag = { id: event.pointerId, x: event.clientX, width: width(), moved: false };
      separator.setPointerCapture(event.pointerId);
      separator.classList.add('dragging');
    });
    separator.addEventListener('pointermove', (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      const shift = (event.clientX - drag.x) * direction;
      if (!drag.moved && Math.abs(shift) < 4) return;
      drag.moved = true;
      if (drag.width) previous = drag.width;
      setWidth(drag.width + shift);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      separator.addEventListener(type, (event) => {
        if (!drag || drag.id !== event.pointerId) return;
        if (type === 'pointerup' && !drag.moved && !drag.width) toggle();
        drag = null;
        separator.classList.remove('dragging');
      });
    }
    separator.addEventListener('keydown', (event) => {
      const current = width();
      switch (event.key) {
        case 'Enter':
        case ' ': toggle(); break;
        case 'Home': if (current) toggle(); break;
        case 'End': setWidth(limit()); break;
        case 'ArrowLeft':
        case 'ArrowRight': {
          const step = (event.key === 'ArrowRight' ? 1 : -1) * direction;
          if (step > 0 || current) setWidth(current ? (current === minimum && step < 0 ? 0 : current + 20 * step) : minimum);
          break;
        }
        default: return;
      }
      event.preventDefault();
      event.stopPropagation();
    });
    new ResizeObserver(() => {
      if (separator.offsetWidth === 0) return;
      const current = width();
      if (current > limit()) setWidth(limit());
      else {
        separator.setAttribute('aria-valuenow', current);
        separator.setAttribute('aria-valuemax', limit());
      }
    }).observe(shell);
    return () => {
      if (separator.offsetWidth && separator.dataset.collapsed === 'true') toggle();
    };
  }

  function bindEvents() {
    bindSidebar('left');
    bindLeftTabs();
    const openRight = bindSidebar('right');
    if (desktop) {
      $('desktop-data-open').hidden = false;
      $('desktop-data').hidden = false;
      $('desktop-data-open').addEventListener('click', () => {
        setTab('settings');
        setMobilePanel('details');
        openRight();
      });
      for (const [id, operation] of [['dem-import', 'import-dem'], ['dem-reset', 'reset-dem'],
        ['spk-import', 'import-spk'], ['spk-reset', 'reset-spk'], ['pack-import', 'import-offline'],
        ['pack-setup-import', 'import-offline']]) {
        $('desktop-' + id).addEventListener('click', () => changeDesktopSource(operation));
      }
    }
    for (const link of document.querySelectorAll('[data-planet]')) {
      link.addEventListener('click', (event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        const planet = link.dataset.planet;
        if (planet === state.planet) return;
        writeHash();
        clearTimeout(state.hashTimer);
        history.pushState(null, '', link.pathname);
        switchPlanet(planet, null, true);
      });
    }
    $('projection').addEventListener('change', (event) => setProjection(event.target.value));
    $('phase-toggle').addEventListener('click', () => changeObservationSetting('phase', !state.observation.phase));
    $('elevation-toggle').addEventListener('click', () => changeElevationSetting('enabled', !state.elevation.enabled));
    $('elevation-fill').addEventListener('click', () => changeElevationSetting('fill', !state.elevation.fill));
    $('orientation').addEventListener('change', (event) => changeObservationSetting('orientation', event.target.value));
    $('elevation-scale').addEventListener('click', () => {
      changeElevationSetting('scale', state.elevation.scale === 'log' ? 'linear' : 'log');
    });
    $('scale-toggle').addEventListener('change', (event) => {
      state.scaleBar = event.currentTarget.checked;
      scheduleHash();
      requestRender();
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
    }
    for (const [id, panel] of [['mobile-controls', 'controls'], ['mobile-details', 'details']]) {
      $(id).addEventListener('click', () => setMobilePanel($('map-shell').dataset.panel === panel ? '' : panel));
    }
    $('base-brightness').addEventListener('input', (event) => {
      state.brightness = Number(event.target.value);
      state.projected.key = '';
      requestRender();
    });
    $('base-brightness').addEventListener('dblclick', () => {
      $('base-brightness').value = '1';
      state.brightness = 1;
      state.projected.key = '';
      requestRender();
    });
    $('labels-toggle').addEventListener('click', (event) => {
      state.labels = !state.labels;
      event.currentTarget.setAttribute('aria-pressed', String(state.labels));
      scheduleHash();
      requestRender();
    });
    bindChoice('name-language', (value) => {
      state.language = value;
      setChoice('name-language', value);
      refreshClassChips();
      updateSelectionPanel();
      updateSearchHint();
      scheduleHash();
      requestRender();
    });
    const density = $('label-density');
    const setDensity = (value) => {
      state.density = value >= 3.5 ? MAX_DENSITY : Math.min(value, 3);
      updateDensityValue();
      scheduleHash();
      requestRender();
    };
    density.addEventListener('input', () => setDensity(Number(density.value)));
    density.addEventListener('dblclick', () => {
      density.value = '1';
      setDensity(1);
    });
    $('map-label-reset').addEventListener('click', resetLabelSettings);
    $('classes-toggle').addEventListener('click', () => {
      setAnnotationExpanded($('map-label-bar').dataset.collapsed === 'true');
    });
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
    $('label-follow').addEventListener('change', (event) => {
      state.follow = event.target.checked;
      requestRender();
    });
    $('label-overlap').addEventListener('change', (event) => {
      state.avoid = !event.target.checked;
      requestRender();
    });
    $('label-font').addEventListener('input', (event) => {
      state.font = Number(event.target.value) || 0;
      requestRender();
    });
    for (const [id, key] of [['mark-poles', 'poles'], ['mark-equator', 'equator'],
      ['mark-meridian', 'meridian'], ['mark-graticule', 'graticule']]) {
      $(id).addEventListener('change', (event) => {
        state.marks[key] = event.target.checked;
        event.target.closest('.mark-chip').dataset.on = String(event.target.checked);
        requestRender();
      });
      eventChip($(id));
    }
    $('marks-toggle').addEventListener('click', toggleAllMarks);
    $('marks-toggle').addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        toggleAllMarks();
      }
    });
    $('zoom-in').addEventListener('click', () => zoomAt(-420, state.width / 2, state.height / 2));
    $('zoom-out').addEventListener('click', () => zoomAt(420, state.width / 2, state.height / 2));
    $('fit').addEventListener('click', fitView);
    $('export-map').addEventListener('click', exportMap);
    $('map-fullscreen').addEventListener('click', enterFullscreen);
    $('map-exit-fullscreen').addEventListener('click', exitFullscreen);
    $('search-form').addEventListener('submit', (event) => {
      event.preventDefault();
      const query = $('search-input').value.trim();
      if (!query) { $('search-results').hidden = true; return; }
      const feature = state.features.find((row) => featureMatches(row, query));
      if (feature) {
        $('search-results').hidden = true;
        selectFeature(feature, { fly: true });
      } else {
        showSearchResults(query);
      }
    });
    $('search-input').addEventListener('input', (event) => showSearchResults(event.target.value));
    $('search-input').addEventListener('focus', () => {
      if ($('search-input').value.trim()) showSearchResults($('search-input').value);
    });
    document.addEventListener('click', (event) => {
      if (!$('search-form').contains(event.target)) $('search-results').hidden = true;
      if (!$('annot-detail').contains(event.target) && !$('map-label-bar').contains(event.target)) {
        setAnnotationExpanded(false);
      }
    });
    $('tab-selection').addEventListener('click', () => setTab('selection'));
    $('tab-settings').addEventListener('click', () => setTab('settings'));
    $('copy-coords').addEventListener('click', copyCoords);
    $('clear-selection').addEventListener('click', clearSelection);
    $('center-selection').addEventListener('click', () => {
      if (state.selected) flyTo(state.selected);
    });
    $('features-refresh').addEventListener('click', () => loadFeatures(true));
    $('when').addEventListener('change', scheduleEphemeris);
    $('tz').addEventListener('change', scheduleEphemeris);
    $('observer-lat').addEventListener('change', scheduleEphemeris);
    $('observer-lon').addEventListener('change', scheduleEphemeris);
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
      zoomAt(-520, point.x, point.y);
    });
    canvas.addEventListener('contextmenu', (event) => event.preventDefault());
    window.addEventListener('resize', resize);
    if (window.ResizeObserver) {
      new ResizeObserver(() => resize()).observe(stage);
    }
    function syncURL() {
      const planet = planetFromURL();
      const hash = readHash();
      if (planet !== state.planet) {
        clearTimeout(state.hashTimer);
        switchPlanet(planet, hash, true);
      } else if (hash && !state.suppressHash) {
        if (hash.projection && hash.projection !== state.projection) closeMapOverlays();
        state.detailSource = emptySource();
        applyHash(hash);
        selectFeature(hash.selected ? state.featureById.get(hash.selected) : null);
        state.projected.key = '';
        if (!observing()) setLoading('');
        scheduleEphemeris();
        requestRender();
      }
    }
    window.addEventListener('popstate', syncURL);
    window.addEventListener('hashchange', syncURL);
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' && event.target && /INPUT|SELECT|TEXTAREA/.test(event.target.tagName)) return;
      if (event.key === '+' || event.key === '=') {
        zoomAt(-420, state.width / 2, state.height / 2);
      } else if (event.key === '-') {
        zoomAt(420, state.width / 2, state.height / 2);
      } else if (event.key === '0') {
        fitView();
      } else if (event.key === 'Escape') {
        if ($('map-label-bar').dataset.collapsed !== 'true' || $('map-shell').dataset.panel ||
            !$('search-results').hidden) closeMapOverlays();
        else clearSelection();
      } else if (event.key === 'f') {
        if (document.fullscreenElement) exitFullscreen();
        else enterFullscreen();
      }
    });
    document.addEventListener('fullscreenchange', () => {
      const full = Boolean(document.fullscreenElement);
      document.body.classList.toggle('fullscreen', full);
      $('map-exit-fullscreen').hidden = !full;
      setTimeout(resize, 60);
    });
  }

  function eventChip(input) {
    const chip = input.closest('.mark-chip');
    if (chip) chip.dataset.on = String(input.checked);
  }

  function toggleAllMarks() {
    const inputs = ['mark-poles', 'mark-equator', 'mark-meridian', 'mark-graticule'];
    const anyOn = inputs.some((id) => $(id).checked);
    for (const id of inputs) {
      $(id).checked = !anyOn;
      const map = { 'mark-poles': 'poles', 'mark-equator': 'equator',
        'mark-meridian': 'meridian', 'mark-graticule': 'graticule' };
      state.marks[map[id]] = !anyOn;
      eventChip($(id));
    }
    $('marks-toggle').setAttribute('aria-pressed', String(!anyOn));
    requestRender();
  }

  function bindLeftTabs() {
    const tabs = Array.from($('left-tabs').querySelectorAll('[role="tab"]'));
    const select = (chosen) => {
      for (const tab of tabs) {
        const active = tab === chosen;
        tab.setAttribute('aria-selected', String(active));
        tab.tabIndex = active ? 0 : -1;
        $(tab.getAttribute('aria-controls')).hidden = !active;
      }
      $('map-left').scrollTop = 0;
    };
    for (const tab of tabs) {
      tab.addEventListener('click', () => select(tab));
      tab.addEventListener('keydown', (event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        let next = tabs[1 - tabs.indexOf(tab)];
        if (event.key === 'Home') next = tabs[0];
        if (event.key === 'End') next = tabs[1];
        select(next);
        next.focus();
      });
    }
  }

  function setTab(name) {
    const selection = name === 'selection';
    $('tab-selection').setAttribute('aria-pressed', String(selection));
    $('tab-settings').setAttribute('aria-pressed', String(!selection));
    $('right-selection').hidden = !selection;
    $('right-settings').hidden = selection;
  }

  function resetLabelSettings() {
    state.language = 'zh';
    state.density = DEFAULT_DENSITY;
    state.font = 0;
    state.classColour = true;
    state.textColor = '#eef2ff';
    state.textStroke = '#030509';
    state.strokeWidth = 1.2;
    state.bold = false;
    state.outlines = true;
    state.rings = false;
    state.follow = true;
    state.avoid = true;
    state.labels = true;
    setChoice('name-language', 'zh');
    $('label-density').value = String(DEFAULT_DENSITY);
    $('label-font').value = '';
    $('label-colour').checked = true;
    $('text-color').value = '#eef2ff';
    $('text-stroke').value = '#030509';
    $('text-stroke-width').value = '1.2';
    $('text-bold').checked = false;
    $('outline-toggle').checked = true;
    $('ring-toggle').checked = false;
    $('label-follow').checked = true;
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
    if (ready) updateSearchHint();
    else $('search-input').placeholder = '载入地貌…';
  }

  function updateSearchHint() {
    if ($('search-input')) {
      $('search-input').placeholder = state.planet === 'mars' && state.language === 'en'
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
      try { document.execCommand('copy'); setStatus('已复制'); }
      catch (err) { setStatus('复制失败', true); }
      area.remove();
    }
  }

  function copyCoords() {
    if (!state.pointer) {
      setStatus('指针不在行星盘面上', true);
      return;
    }
    copyText(`${G.formatCoord(state.pointer.lon, state.pointer.lat)}  ` +
      `${state.pointer.lon.toFixed(5)}, ${state.pointer.lat.toFixed(5)}`);
  }

  async function exportMap() {
    try {
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const name = `${state.planet}-map-${stamp}.png`;
      if (desktop?.savePNG) {
        const image = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (!image) throw new Error('PNG 编码失败');
        const result = await desktop.savePNG(name, image);
        if (result.canceled) return;
        if (result.error) throw new Error(result.error);
      } else {
        const link = document.createElement('a');
        link.download = name;
        link.href = canvas.toDataURL('image/png');
        link.click();
      }
      setStatus('已导出 PNG');
    } catch (error) {
      setStatus('导出失败', true);
    }
  }

  function enterFullscreen() {
    const target = document.documentElement;
    if (target.requestFullscreen) {
      target.requestFullscreen().catch(() => {});
    } else {
      document.body.classList.add('fullscreen');
      $('map-exit-fullscreen').hidden = false;
      setTimeout(resize, 60);
    }
  }

  function exitFullscreen() {
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    } else {
      document.body.classList.remove('fullscreen');
      $('map-exit-fullscreen').hidden = true;
      setTimeout(resize, 60);
    }
  }

  /* ── boot ──────────────────────────────────────────────────────────── */

  function init() {
    updateObserverDefaults();
    updateDensityValue();
    bindEvents();
    resize();
    switchPlanet(planetFromURL(), readHash(), true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }

  window.PlanetMap = {
    state,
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
