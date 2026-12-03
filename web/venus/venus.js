/* Venus phase page: one request renders the disk, the browser only places
 * labels with the same body axes the renderer used. */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const V = window.VenusProjection;

  const dom = {
    shell: $('shell'),
    stage: $('stage'),
    wrap: $('disk-wrap'),
    disk: $('disk'),
    labels: $('labels'),
    loading: $('loading'),
    tip: $('label-tip'),
    when: $('when'),
    tz: $('tz'),
    now: $('now'),
    nudges: $('nudges'),
    illum: $('illum-value'),
    illumBar: $('illum-bar'),
    apparition: $('apparition'),
    phaseAngle: $('phase-angle'),
    diameter: $('diameter'),
    distance: $('distance'),
    elongation: $('elongation'),
    magnitude: $('magnitude'),
    subsolar: $('subsolar'),
    utc: $('utc-label'),
    textureLabel: $('texture-label'),
    textureToggle: $('texture-toggle'),
    elevLegend: $('elev-legend'),
    labelsToggle: $('labels-toggle'),
    subsolarToggle: $('subsolar-toggle'),
    darkLabels: $('dark-labels-toggle'),
    brightness: $('brightness'),
    brightnessLabel: $('brightness-label'),
    darkBrightness: $('dark-brightness'),
    darkBrightnessLabel: $('dark-brightness-label'),
    density: $('density'),
    densityLabel: $('density-label'),
    classesToggle: $('classes-toggle'),
    classPanel: $('class-panel'),
    classCount: $('class-count'),
    selectedEmpty: $('selected-empty'),
    selectedCard: $('selected-card'),
    selectedName: $('selected-name'),
    selectedKind: $('selected-kind'),
    selectedLon: $('selected-lon'),
    selectedLat: $('selected-lat'),
    selectedDiameter: $('selected-diameter'),
    selectedElevation: $('selected-elevation'),
    selectedVisible: $('selected-visible'),
    selectedClear: $('selected-clear'),
    searchForm: $('search-form'),
    searchInput: $('search-input'),
    searchResults: $('search-results'),
    featureTotal: $('feature-total'),
    sourceLabel: $('source-label'),
    fullscreen: $('fullscreen'),
  };

  const state = {
    when: new Date(),
    tz: -new Date().getTimezoneOffset() / 60,
    texture: 'color',
    brightness: 1,
    ambient: 0.012,
    labels: true,
    darkLabels: false,
    subsolar: true,
    density: 0.3,
    classes: new Set(),
    classMeta: new Map(),
    classList: [],
    features: [],
    report: null,
    imageWidth: 1000,
    radiusFraction: V.RADIUS_FRACTION,
    imageReady: false,
    selected: null,
    hover: null,
    hits: [],
    labelBoxes: [],
    cssSize: 0,
    dpr: 1,
    token: 0,
    abort: null,
    debounce: null,
    health: null,
    elevationCache: new Map(),
    searchIndex: 0,
    searchItems: [],
  };

  // ── time ──────────────────────────────────────────────────────────────
  function pad(value) {
    return String(value).padStart(2, '0');
  }

  function formatInput(date) {
    const local = new Date(date.getTime() + state.tz * 3600 * 1000);
    return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`
      + `T${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}`;
  }

  function formatUTC(date) {
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
      + ` ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
  }

  function syncInput() {
    dom.when.value = formatInput(state.when);
  }

  function readInput() {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(dom.when.value || '');
    if (!match) return null;
    const [, year, month, day, hour, minute] = match;
    const value = Date.UTC(+year, +month - 1, +day, +hour, +minute)
      - state.tz * 3600 * 1000;
    if (!Number.isFinite(value)) return null;
    return new Date(value);
  }

  function setWhen(date, options = {}) {
    if (!date || !Number.isFinite(date.getTime())) return;
    const year = date.getUTCFullYear();
    if (year < 1800 || year > 2199) return;
    state.when = new Date(Math.round(date.getTime() / 60000) * 60000);
    syncInput();
    if (options.immediate) refresh();
    else scheduleRefresh();
  }

  function nudge(minutes) {
    setWhen(new Date(state.when.getTime() + minutes * 60000), { immediate: true });
  }

  // ── readouts ──────────────────────────────────────────────────────────
  function fmt(value, digits = 1, suffix = '') {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
    return Number(value).toFixed(digits) + suffix;
  }

  function lonText(lon) {
    if (!Number.isFinite(Number(lon))) return '—';
    const value = ((Number(lon) + 180) % 360 + 360) % 360 - 180;
    return `${Math.abs(value).toFixed(1)}°${value >= 0 ? 'E' : 'W'}`;
  }

  function latText(lat) {
    if (!Number.isFinite(Number(lat))) return '—';
    return `${Math.abs(Number(lat)).toFixed(1)}°${Number(lat) >= 0 ? 'N' : 'S'}`;
  }

  function updateReadouts() {
    const report = state.report;
    if (!report) return;
    const illum = report.illuminated;
    dom.illum.textContent = `${(illum * 100).toFixed(1)}%`;
    dom.illumBar.style.width = `${Math.max(0, Math.min(100, illum * 100))}%`;
    dom.apparition.textContent = report.apparition || '—';
    dom.apparition.className = 'tag' + (report.apparition === '合' ? '' : ' phase');
    dom.phaseAngle.textContent = fmt(report.phase_angle_deg, 1, '°');
    dom.diameter.textContent = fmt(report.angular_diameter_arcsec, 2, '″');
    dom.distance.textContent = fmt(report.distance_au, 4, ' AU');
    dom.elongation.textContent = fmt(report.elongation_deg, 1, '°');
    dom.magnitude.textContent = fmt(report.magnitude, 2);
    dom.subsolar.textContent = report.subsolar
      ? `${lonText(report.subsolar.lon)} ${latText(report.subsolar.lat)}`
      : '—';
    dom.utc.textContent = formatUTC(state.when);
    const textureName = state.texture === 'elevation' ? '高程' : '彩色';
    dom.textureLabel.textContent = `${textureName} · ${state.imageWidth}px`;
    dom.elevLegend.hidden = state.texture !== 'elevation';
  }

  // ── data loading ──────────────────────────────────────────────────────
  async function getJSON(url, signal) {
    const response = await fetch(url, { signal, headers: { Accept: 'application/json' } });
    if (!response.ok) {
      let message = `HTTP ${response.status}`;
      try {
        const body = await response.json();
        if (body && body.error) message = body.error;
      } catch (error) { /* keep the status text */ }
      throw new Error(message);
    }
    return response.json();
  }

  async function loadFeatures() {
    try {
      const payload = await getJSON('/api/features');
      state.features = payload.features || [];
      state.classList = payload.classes || [];
      state.classMeta = new Map(state.classList.map((item) => [item.id, item]));
      for (const item of state.classList) {
        if (item.default !== false) state.classes.add(item.id);
      }
      buildClassChips();
      dom.featureTotal.textContent = `${payload.total || state.features.length} 个地貌 · `
        + `${state.classList.length} 类`;
      dom.featureTotal.title = payload.source || '';
      if (payload.errors && payload.errors.length) {
        console.warn('feature catalogue:', payload.errors);
      }
    } catch (error) {
      console.error(error);
      dom.featureTotal.textContent = '地貌数据加载失败';
    }
  }

  async function loadHealth() {
    try {
      const health = await getJSON('/api/health');
      state.health = health;
      const sources = health.textures && health.textures.sources;
      const name = sources && sources.colour ? sources.colour.split('/').pop() : '';
      dom.sourceLabel.textContent = name
        ? `${name} · IAU/USGS + LPND` : 'IAU/USGS + LPND';
      dom.sourceLabel.title = JSON.stringify(health.textures || {}, null, 2);
    } catch (error) {
      console.warn(error);
    }
  }

  // ── view request ──────────────────────────────────────────────────────
  function scheduleRefresh(delay = 70) {
    if (state.debounce) clearTimeout(state.debounce);
    state.debounce = setTimeout(() => {
      state.debounce = null;
      refresh();
    }, delay);
  }

  async function refresh() {
    if (!state.report) dom.loading.hidden = false;
    if (state.abort) state.abort.abort();
    const controller = new AbortController();
    state.abort = controller;
    const token = ++state.token;
    const width = 1000;
    const query = new URLSearchParams({
      when: state.when.toISOString(),
      width: String(width),
      texture: state.texture,
      ambient: String(state.ambient),
      brightness: String(state.brightness),
    });
    try {
      const data = await getJSON(`/api/view?${query}`, controller.signal);
      if (token !== state.token) return;
      state.report = data.report;
      state.imageWidth = data.width;
      state.radiusFraction = data.radius_fraction || V.RADIUS_FRACTION;
      updateReadouts();
      const image = new Image();
      image.decoding = 'async';
      const loaded = new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () => reject(new Error('disk image failed'));
      });
      image.src = data.image;
      await loaded;
      if (token !== state.token) return;
      dom.disk.src = data.image;
      state.imageReady = true;
      dom.loading.hidden = true;
      dom.loading.textContent = '…';
      scheduleLabels();
      if (state.selected) updateSelectedVisibility();
    } catch (error) {
      if (error.name === 'AbortError') return;
      console.error(error);
      dom.loading.hidden = false;
      dom.loading.textContent = '加载失败';
    }
  }

  // ── canvas sizing ─────────────────────────────────────────────────────
  function resizeCanvases() {
    const rect = dom.wrap.getBoundingClientRect();
    const size = Math.max(1, Math.round(rect.width));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    state.cssSize = size;
    state.dpr = dpr;
    const canvas = dom.labels;
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    drawLabels();
  }

  // ── labels ────────────────────────────────────────────────────────────
  let labelFrame = null;

  function scheduleLabels() {
    if (labelFrame) cancelAnimationFrame(labelFrame);
    labelFrame = requestAnimationFrame(() => {
      labelFrame = null;
      drawLabels();
    });
  }

  function projectFeature(feature) {
    return V.projectLonLat(feature.lon, feature.lat, state.report,
      state.cssSize, state.radiusFraction);
  }

  function featureLit(feature) {
    return V.litLonLat(feature.lon, feature.lat, state.report);
  }

  function classLabel(feature) {
    const meta = state.classMeta.get(feature.class);
    return meta ? meta.label : feature.class;
  }

  function classColour(feature) {
    const meta = state.classMeta.get(feature.class);
    return meta ? meta.colour : '#9aa7bd';
  }

  function featureName(feature) {
    return feature.name_zh || feature.name_en || feature.name || feature.id;
  }

  /* Label selection, scoring and four-way collision avoidance follow
   * web/map/map.js (scoreFeature / visibleFeatureList / drawLabels), with the
   * map's zoom thresholds translated to rendered kilometres on the disk. */
  function kmPerPixel() {
    return 6051.8 / Math.max(1, state.cssSize * state.radiusFraction);
  }

  function apparentSize(feature) {
    return Math.max(0, Number(feature.diameter_km) || 0) / kmPerPixel();
  }

  function minDiameterForDisk() {
    // Mars uses a zoom-dependent diameter floor so the map is not buried in
    // names for features a few pixels across.  On the disk the same rule is
    // simply 3 rendered pixels of surface.
    return 3.0 * kmPerPixel();
  }

  function labelFontSize(feature, apparentPx) {
    let size = Math.max(11.5, Math.min(16, state.cssSize * 0.016));
    if (apparentPx > 120) size += 1.2;
    else if (apparentPx > 50) size += 0.6;
    if (feature.id === state.selected) size += 1;
    return Math.round(size * 2) / 2;
  }

  function scoreFeature(feature, apparentPx) {
    const diameter = Math.max(0, Number(feature.diameter_km) || 0);
    let score = Math.log10(diameter + 1) * 120;
    score += Math.min(70, apparentPx * 0.25);
    const kind = String(feature.kind || '').split(',')[0].trim();
    if (['Mons', 'Vallis', 'Chasma', 'Planitia', 'Planum', 'Tholus',
      'Tessera', 'Corona', 'Regio', 'Terra'].includes(kind)) score += 12;
    return score;
  }

  function visibleFeatureList() {
    const rows = [];
    const threshold = minDiameterForDisk();
    for (const feature of state.features) {
      const selected = feature.id === state.selected;
      if (!selected && !state.classes.has(feature.class)) continue;
      if (!selected && !state.labels) continue;
      const point = projectFeature(feature);
      if (!point || point.depth < 0.03) continue;
      if (Math.hypot(point.x - state.cssSize / 2, point.y - state.cssSize / 2)
        > state.cssSize * state.radiusFraction * 0.985) continue;
      const lit = featureLit(feature);
      if (lit < 0.04 && !selected && !state.darkLabels) continue;
      const apparentPx = apparentSize(feature);
      if (!selected) {
        if (feature.diameter_km <= 0) continue;
        if (feature.diameter_km < threshold) continue;
      }
      rows.push({
        feature, point, lit, apparentPx,
        score: selected ? 1e12 : scoreFeature(feature, apparentPx),
      });
    }
    rows.sort((a, b) => b.score - a.score);
    const budget = Math.min(160, Math.max(Math.min(4, rows.length),
      Math.ceil(rows.length * state.density)));
    let chosen = rows.slice(0, budget);
    if (state.selected) {
      const picked = rows.find((row) => row.feature.id === state.selected);
      if (picked && !chosen.includes(picked)) {
        chosen = chosen.slice(0, Math.max(0, budget - 1)).concat([picked]);
      }
    }
    return chosen;
  }

  function buildLabelLayout() {
    const size = state.cssSize;
    const radius = size * state.radiusFraction;
    const ctx = dom.labels.getContext('2d');
    const bodyFont = getComputedStyle(document.body).fontFamily;
    const result = { labels: [], hits: [] };
    if (!state.report || !size) return result;

    // Every visible feature is a hit target, including those too small for a
    // persistent name.  This is the Mars map's label-hit contract.
    for (const feature of state.features) {
      const selected = feature.id === state.selected;
      if (!selected && !state.classes.has(feature.class)) continue;
      const point = projectFeature(feature);
      if (!point || point.depth < 0.03) continue;
      if (Math.hypot(point.x - size / 2, point.y - size / 2) > radius * 0.985) continue;
      result.hits.push({
        feature, x: point.x, y: point.y, depth: point.depth, lit: featureLit(feature),
      });
    }

    const rows = visibleFeatureList();
    if (!rows.length) return result;
    const occupied = [];
    for (const row of rows) {
      const feature = row.feature;
      const selected = feature.id === state.selected;
      const text = featureName(feature);
      if (!text) continue;
      const fontSize = labelFontSize(feature, row.apparentPx);
      ctx.font = `600 ${fontSize}px ${bodyFont}`;
      const width = ctx.measureText(text).width;
      const height = fontSize + 5;
      const gap = selected ? 11 : 8;
      const point = row.point;
      const candidates = [
        { x: point.x + gap, y: point.y - height / 2, align: 'left' },
        { x: point.x - gap - width, y: point.y - height / 2, align: 'right' },
        { x: point.x - width / 2, y: point.y - gap - height, align: 'center' },
        { x: point.x - width / 2, y: point.y + gap, align: 'center' },
      ];
      const pad = 3;
      let chosen = null;
      for (const candidate of candidates) {
        const x = Math.max(4, Math.min(size - width - 4, candidate.x));
        const y = Math.max(4, Math.min(size - height - 4, candidate.y));
        const cx = x + width / 2 - size / 2;
        const cy = y + height / 2 - size / 2;
        if (Math.hypot(cx, cy) > radius * 1.06) continue;
        const box = { x, y, w: width, h: height, align: candidate.align };
        const hit = occupied.some((other) => !(
          box.x > other.x + other.w + pad || box.x + box.w + pad < other.x ||
          box.y > other.y + other.h + pad || box.y + box.h + pad < other.y
        ));
        if (!hit || selected) { chosen = box; break; }
      }
      if (!chosen && selected) {
        const candidate = candidates[0];
        chosen = {
          x: Math.max(4, Math.min(size - width - 4, candidate.x)),
          y: Math.max(4, Math.min(size - height - 4, candidate.y)),
          w: width, h: height, align: candidate.align,
        };
      }
      if (!chosen) continue;
      occupied.push(chosen);
      result.labels.push({ ...row, text, fontSize, box: chosen, selected });
    }
    result.labels.sort((a, b) => Number(a.selected) - Number(b.selected));
    return result;
  }

  function labelAlpha(lit, selected) {
    if (selected) return 1;
    if (lit < 0.04) {
      if (!state.darkLabels) return 0;
      return 0.62 + 0.25 * Math.min(1, state.ambient / 0.12);
    }
    return 0.46 + 0.54 * Math.max(0, Math.min(1, lit));
  }

  function drawMarker(point, colour, selected, alpha) {
    if (alpha <= 0) return;
    const ctx = dom.labels.getContext('2d');
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.shadowColor = 'rgba(0, 0, 0, 0.75)';
    ctx.shadowBlur = 3;
    ctx.fillStyle = colour;
    ctx.strokeStyle = selected ? '#fff4ea' : 'rgba(5, 7, 11, 0.92)';
    ctx.lineWidth = selected ? 1.8 : 1;
    ctx.beginPath();
    if (selected) {
      ctx.arc(point.x, point.y, 5.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(point.x, point.y, 9.4, 0, Math.PI * 2);
      ctx.strokeStyle = colour;
      ctx.lineWidth = 1;
      ctx.stroke();
    } else {
      ctx.arc(point.x, point.y, 2.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawSelectedRing(feature, point) {
    const diameter = Math.max(0, Number(feature.diameter_km) || 0);
    if (diameter <= 0) return;
    const radiusPx = (diameter / 2) / kmPerPixel();
    const limit = state.cssSize * state.radiusFraction * 0.9;
    if (radiusPx < 4 || radiusPx > limit) return;
    const ctx = dom.labels.getContext('2d');
    ctx.save();
    ctx.strokeStyle = classColour(feature);
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(point.x, point.y, radiusPx, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  function drawLabelText(item, bodyFont) {
    const { feature, box, lit, selected, fontSize, text } = item;
    const hovered = state.hover === feature.id;
    const alpha = labelAlpha(lit, selected);
    if (alpha <= 0) return;
    const ctx = dom.labels.getContext('2d');
    const colour = classColour(feature);
    const point = item.point;
    ctx.save();
    ctx.globalAlpha = alpha;
    if (selected) {
      ctx.fillStyle = 'rgba(8, 12, 18, 0.78)';
      ctx.strokeStyle = colour;
      ctx.lineWidth = 1;
      roundedRect(ctx, box.x - 5, box.y - 2, box.w + 10, box.h + 4, 5);
      ctx.fill();
      ctx.globalAlpha = alpha * 0.55;
      ctx.stroke();
      ctx.globalAlpha = alpha * 0.34;
      ctx.beginPath();
      ctx.moveTo(point.x, point.y);
      ctx.lineTo(box.align === 'right' ? box.x + box.w : box.x, box.y + box.h / 2);
      ctx.stroke();
      ctx.globalAlpha = alpha;
    }
    ctx.font = `600 ${fontSize}px ${bodyFont}`;
    ctx.textAlign = box.align;
    ctx.textBaseline = 'middle';
    const textX = box.align === 'left' ? box.x
      : box.align === 'right' ? box.x + box.w : box.x + box.w / 2;
    const textY = box.y + box.h / 2;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(2, 4, 9, 0.92)';
    ctx.lineJoin = 'round';
    ctx.strokeText(text, textX, textY);
    ctx.fillStyle = selected ? '#fff4e4' : hovered ? '#ffffff' : '#e6ebf5';
    ctx.fillText(text, textX, textY);
    ctx.restore();
  }

  function drawLabels() {
    const size = state.cssSize;
    const ctx = dom.labels.getContext('2d');
    if (!size) return;
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    const layout = buildLabelLayout();
    state.hits = layout.hits;
    state.labelBoxes = layout.labels.map((item) => ({
      id: item.feature.id, x: item.box.x, y: item.box.y,
      w: item.box.w, h: item.box.h,
    }));
    if (!state.report) return;
    const bodyFont = getComputedStyle(document.body).fontFamily;

    // subsolar marker
    if (state.subsolar) {
      const sub = V.subSolar(state.report, size, state.radiusFraction);
      if (sub.depth > 0.02) {
        const x = sub.x;
        const y = sub.y;
        const fontSize = Math.max(9.5, Math.min(16, size * 0.016) - 1.5);
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 204, 126, 0.9)';
        ctx.fillStyle = '#ffd594';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(x, y, 3.2, 0, Math.PI * 2);
        ctx.fill();
        for (let index = 0; index < 8; index += 1) {
          const angle = index * Math.PI / 4;
          ctx.beginPath();
          ctx.moveTo(x + Math.cos(angle) * 5.5, y + Math.sin(angle) * 5.5);
          ctx.lineTo(x + Math.cos(angle) * 8.5, y + Math.sin(angle) * 8.5);
          ctx.stroke();
        }
        ctx.font = `500 ${fontSize}px ${bodyFont}`;
        ctx.strokeStyle = 'rgba(3, 5, 10, 0.9)';
        ctx.lineWidth = 3;
        ctx.fillStyle = '#ffd594';
        ctx.strokeText('日下点', x + 11, y + 13);
        ctx.fillText('日下点', x + 11, y + 13);
        ctx.restore();
      }
    }

    if (!layout.labels.length) {
      if (state.hover) drawHover(state.features.find((item) => item.id === state.hover));
      return;
    }

    const selectedItem = layout.labels.find((item) => item.selected);
    if (selectedItem) drawSelectedRing(selectedItem.feature, selectedItem.point);

    for (const item of layout.labels) {
      drawMarker(item.point, classColour(item.feature), item.selected,
        labelAlpha(item.lit, item.selected));
    }
    for (const item of layout.labels) {
      if (!item.selected) drawLabelText(item, bodyFont);
    }
    if (selectedItem) drawLabelText(selectedItem, bodyFont);
    if (state.hover) {
      const feature = state.features.find((item) => item.id === state.hover);
      if (feature) drawHover(feature);
    }
  }

  function drawHover(feature) {
    const point = projectFeature(feature);
    if (!point || point.depth <= 0.02) return;
    const ctx = dom.labels.getContext('2d');
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(point.x, point.y, 9, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  function roundedRect(ctx, x, y, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + width, y, x + width, y + height, r);
    ctx.arcTo(x + width, y + height, x, y + height, r);
    ctx.arcTo(x, y + height, x, y, r);
    ctx.arcTo(x, y, x + width, y, r);
    ctx.closePath();
  }

  // ── hover and selection ───────────────────────────────────────────────
  function pointFromEvent(event) {
    const rect = dom.labels.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function hitAt(x, y) {
    for (const box of state.labelBoxes) {
      if (x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h) {
        return box.id;
      }
    }
    let best = null;
    let bestDistance = 14;
    for (const hit of state.hits) {
      const distance = Math.hypot(x - hit.x, y - hit.y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = hit.feature.id;
      }
    }
    return best;
  }

  function onPointerMove(event) {
    if (!state.report) return;
    const point = pointFromEvent(event);
    const id = hitAt(point.x, point.y);
    if (id !== state.hover) {
      state.hover = id;
      scheduleLabels();
    }
    if (id) {
      const feature = state.features.find((item) => item.id === id);
      if (feature) {
        dom.tip.hidden = false;
        dom.tip.textContent = `${featureName(feature)} · ${classLabel(feature)}`;
        dom.tip.style.left = `${point.x}px`;
        dom.tip.style.top = `${point.y}px`;
      }
      dom.labels.style.cursor = 'pointer';
    } else {
      dom.tip.hidden = true;
      dom.labels.style.cursor = 'default';
    }
  }

  function onPointerLeave() {
    if (state.hover) {
      state.hover = null;
      scheduleLabels();
    }
    dom.tip.hidden = true;
    dom.labels.style.cursor = 'default';
  }

  function onPointerClick(event) {
    if (!state.report) return;
    const point = pointFromEvent(event);
    const id = hitAt(point.x, point.y);
    if (id) selectFeature(id);
    else clearSelected();
  }

  function selectFeature(id) {
    const feature = state.features.find((item) => item.id === id);
    if (!feature) return;
    state.selected = id;
    if (!state.classes.has(feature.class)) {
      state.classes.add(feature.class);
      buildClassChips();
    }
    dom.selectedEmpty.hidden = true;
    dom.selectedCard.hidden = false;
    dom.selectedName.textContent = featureName(feature);
    const meta = state.classMeta.get(feature.class);
    dom.selectedKind.textContent = meta ? meta.label : feature.class;
    dom.selectedKind.title = feature.kind || '';
    dom.selectedLon.textContent = lonText(feature.lon);
    dom.selectedLat.textContent = latText(feature.lat);
    dom.selectedDiameter.textContent = feature.diameter_km
      ? `${Number(feature.diameter_km).toFixed(1)} km` : '—';
    updateSelectedVisibility();
    loadElevation(feature);
    scheduleLabels();
  }

  function updateSelectedVisibility() {
    if (!state.selected || !state.report) return;
    const feature = state.features.find((item) => item.id === state.selected);
    if (!feature) return;
    const point = projectFeature(feature);
    if (!point || point.depth <= 0.02) {
      dom.selectedVisible.textContent = '背面';
      return;
    }
    const lit = featureLit(feature);
    dom.selectedVisible.textContent = lit < 0.02 ? '正面 · 暗面' : '正面 · 亮面';
  }

  async function loadElevation(feature) {
    if (state.elevationCache.has(feature.id)) {
      dom.selectedElevation.textContent = state.elevationCache.get(feature.id);
      return;
    }
    dom.selectedElevation.textContent = '…';
    try {
      const query = new URLSearchParams({ lon: feature.lon, lat: feature.lat });
      const result = await getJSON(`/api/point?${query}`);
      if (state.selected !== feature.id) return;
      const text = Number.isFinite(Number(result.elevation_m))
        ? `${Math.round(result.elevation_m).toLocaleString('en-US')} m` : '—';
      state.elevationCache.set(feature.id, text);
      dom.selectedElevation.textContent = text;
    } catch (error) {
      if (state.selected === feature.id) dom.selectedElevation.textContent = '—';
    }
  }

  function clearSelected() {
    state.selected = null;
    dom.selectedEmpty.hidden = false;
    dom.selectedCard.hidden = true;
    scheduleLabels();
  }

  // ── classes ───────────────────────────────────────────────────────────
  function buildClassChips() {
    if (!state.classList.length) return;
    dom.classPanel.innerHTML = '';
    let enabled = 0;
    for (const meta of state.classList) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'class-chip' + (state.classes.has(meta.id) ? ' active' : '');
      button.dataset.id = meta.id;
      button.setAttribute('aria-pressed', String(state.classes.has(meta.id)));
      button.title = `${meta.label_en || meta.id} · ${meta.count || 0}`;
      const swatch = document.createElement('span');
      swatch.className = 'swatch';
      swatch.style.background = meta.colour || '#9aa7bd';
      const label = document.createElement('span');
      label.textContent = meta.label || meta.id;
      const count = document.createElement('b');
      count.textContent = String(meta.count || 0);
      button.append(swatch, label, count);
      button.addEventListener('click', () => {
        if (state.classes.has(meta.id)) state.classes.delete(meta.id);
        else state.classes.add(meta.id);
        button.classList.toggle('active', state.classes.has(meta.id));
        button.setAttribute('aria-pressed', String(state.classes.has(meta.id)));
        updateClassCount();
        scheduleLabels();
      });
      dom.classPanel.append(button);
      if (state.classes.has(meta.id)) enabled += 1;
    }
    updateClassCount();
    dom.classCount.textContent = `${enabled}/${state.classList.length}`;
  }

  function updateClassCount() {
    let enabled = 0;
    for (const meta of state.classList) {
      if (state.classes.has(meta.id)) enabled += 1;
    }
    dom.classCount.textContent = `${enabled}/${state.classList.length}`;
  }

  function toggleClasses(force) {
    const show = force === undefined ? dom.classPanel.hidden : force;
    dom.classPanel.hidden = !show;
    dom.classesToggle.setAttribute('aria-expanded', String(show));
  }

  // ── search ────────────────────────────────────────────────────────────
  function searchFeatures(query) {
    const text = query.trim().toLowerCase();
    if (!text) return [];
    const words = text.split(/\s+/);
    return state.features
      .filter((feature) => {
        const meta = state.classMeta.get(feature.class);
        const haystack = (`${feature.name_en || ''} ${feature.name_zh || ''} `
          + `${feature.kind || ''} ${meta ? meta.label : ''}`).toLowerCase();
        return words.every((word) => haystack.includes(word));
      })
      .slice(0, 9);
  }

  function renderSearch() {
    const query = dom.searchInput.value;
    const rows = searchFeatures(query);
    state.searchItems = rows;
    state.searchIndex = 0;
    dom.searchResults.innerHTML = '';
    if (!query.trim() || !rows.length) {
      if (query.trim()) {
        const empty = document.createElement('div');
        empty.className = 'search-empty';
        empty.textContent = '无匹配';
        dom.searchResults.append(empty);
      }
      dom.searchResults.hidden = !query.trim();
      return;
    }
    for (const feature of rows) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'search-item';
      button.dataset.id = feature.id;
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = classColour(feature);
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = featureName(feature);
      const kind = document.createElement('span');
      kind.className = 'kind';
      let far = false;
      if (state.report) {
        const point = projectFeature(feature);
        const size = state.cssSize;
        far = !point || point.depth <= 0.02
          || Math.hypot(point.x - size / 2, point.y - size / 2) > size * state.radiusFraction;
      }
      if (far) {
        kind.textContent = '背面';
        kind.classList.add('far');
      } else {
        kind.textContent = classLabel(feature);
      }
      button.append(dot, name, kind);
      button.addEventListener('click', () => {
        selectFeature(feature.id);
        dom.searchInput.value = featureName(feature);
        dom.searchResults.hidden = true;
      });
      dom.searchResults.append(button);
    }
    dom.searchResults.hidden = false;
  }

  // ── wiring ────────────────────────────────────────────────────────────
  function wire() {
    dom.when.addEventListener('change', () => {
      const value = readInput();
      if (value) setWhen(value, { immediate: true });
    });
    dom.tz.addEventListener('change', () => {
      const value = Math.max(-14, Math.min(14, Number(dom.tz.value) || 0));
      state.tz = value;
      dom.tz.value = String(value);
      const read = readInput();
      if (read) setWhen(read, { immediate: true });
      else setWhen(state.when, { immediate: true });
    });
    dom.now.addEventListener('click', () => {
      setWhen(new Date(), { immediate: true });
    });
    dom.nudges.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-nudge]');
      if (!button) return;
      nudge(Number(button.dataset.nudge));
    });
    dom.textureToggle.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-texture]');
      if (!button || button.dataset.texture === state.texture) return;
      state.texture = button.dataset.texture;
      for (const item of dom.textureToggle.querySelectorAll('button')) {
        item.classList.toggle('active', item.dataset.texture === state.texture);
      }
      updateReadouts();
      refresh();
    });
    dom.labelsToggle.addEventListener('change', () => {
      state.labels = dom.labelsToggle.checked;
      scheduleLabels();
    });
    dom.subsolarToggle.addEventListener('change', () => {
      state.subsolar = dom.subsolarToggle.checked;
      scheduleLabels();
    });
    dom.darkLabels.addEventListener('change', () => {
      state.darkLabels = dom.darkLabels.checked;
      scheduleLabels();
    });
    dom.brightness.addEventListener('input', () => {
      state.brightness = Math.max(0.4, Math.min(1.8, Number(dom.brightness.value) || 1));
      dom.brightnessLabel.textContent = `${Math.round(state.brightness * 100)}%`;
      scheduleRefresh(90);
    });
    dom.darkBrightness.addEventListener('input', () => {
      state.ambient = Math.max(0, Math.min(0.3, Number(dom.darkBrightness.value) || 0));
      dom.darkBrightnessLabel.textContent = `${(state.ambient * 100).toFixed(1)}%`;
      scheduleLabels();
      scheduleRefresh(90);
    });
    dom.density.addEventListener('input', () => {
      state.density = Math.max(0.05, Math.min(1, Number(dom.density.value) || 0.3));
      dom.densityLabel.textContent = `${Math.round(state.density * 100)}%`;
      scheduleLabels();
    });
    dom.classesToggle.addEventListener('click', () => toggleClasses());
    dom.selectedClear.addEventListener('click', clearSelected);

    dom.labels.addEventListener('mousemove', onPointerMove);
    dom.labels.addEventListener('mouseleave', onPointerLeave);
    dom.labels.addEventListener('click', onPointerClick);

    dom.searchInput.addEventListener('input', renderSearch);
    dom.searchInput.addEventListener('focus', renderSearch);
    dom.searchForm.addEventListener('submit', (event) => {
      event.preventDefault();
      if (state.searchItems.length) {
        selectFeature(state.searchItems[0].id);
        dom.searchResults.hidden = true;
      }
    });
    dom.searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        dom.searchResults.hidden = true;
        dom.searchInput.blur();
      } else if (event.key === 'ArrowDown' && state.searchItems.length) {
        event.preventDefault();
        state.searchIndex = Math.min(state.searchItems.length - 1, state.searchIndex + 1);
        highlightSearchItem();
      } else if (event.key === 'ArrowUp' && state.searchItems.length) {
        event.preventDefault();
        state.searchIndex = Math.max(0, state.searchIndex - 1);
        highlightSearchItem();
      } else if (event.key === 'Enter' && state.searchItems.length) {
        event.preventDefault();
        selectFeature(state.searchItems[state.searchIndex].id);
        dom.searchResults.hidden = true;
      }
    });
    document.addEventListener('click', (event) => {
      if (!dom.searchForm.contains(event.target)) dom.searchResults.hidden = true;
    });

    dom.fullscreen.addEventListener('click', () => {
      document.body.classList.toggle('fullscreen');
      dom.fullscreen.textContent = document.body.classList.contains('fullscreen')
        ? '退出全屏' : '全屏';
      setTimeout(resizeCanvases, 60);
    });

    const resize = new ResizeObserver(() => resizeCanvases());
    resize.observe(dom.wrap);
    window.addEventListener('resize', () => resizeCanvases());
  }

  function highlightSearchItem() {
    const items = dom.searchResults.querySelectorAll('.search-item');
    items.forEach((item, index) => item.classList.toggle('active', index === state.searchIndex));
    const active = items[state.searchIndex];
    if (active) active.scrollIntoView({ block: 'nearest' });
  }

  // ── boot ──────────────────────────────────────────────────────────────
  async function boot() {
    state.tz = Math.round(-new Date().getTimezoneOffset() / 60);
    dom.tz.value = String(state.tz);
    setWhen(new Date());
    wire();
    resizeCanvases();
    await loadHealth();
    await loadFeatures();
    refresh();
  }

  boot();
}());
