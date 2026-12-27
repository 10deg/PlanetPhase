'use strict';
/* Adapted from Tsukikage's map workspace (MIT). */
window.createMapTools = function ({$, state, view, stage, ctx, api, render, selectFeature, setStatus,
  setRightTab, setMapDisclosure, savePNG, scheduleHash}) {

  const G = window.PlanetGeo;
  const { vector: unitVector, dot: dot3 } = window.PlanetObservation;
  const { wrapLon, clamp, formatCoord } = G;
  const screenToLonLat = (x, y) => G.unproject(view(), x, y);
  const lonlatToScreen = (lon, lat) => G.project(view(), lon, lat, Infinity);

  function cross3(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0]];
  }
  function insideScreen(point, margin) {
    const pad = margin ?? 12;
    return point.x >= -pad && point.x <= state.width + pad
      && point.y >= -pad && point.y <= state.height + pad;
  }
  const measure = {
    on: false,
    shape: null,        // {kind:'line', a, b} | {kind:'circle', lon, lat, radiusKm, angle}
    drag: null,
    profile: null,      // the last /api/map/profile answer
    request: null,      // only the newest answer may replace the chart
    timer: null,
    //: The chart's own box, in stage pixels.  The old fixed 248x96 panel is the
    //: default; the top strip moves it and the bottom-right grip resizes it.
    chart: { left: null, top: null, width: 252, height: 112 },
    chartDrag: null,
  };

  /** Handles are screen-sized, like every control on this map. */
  const MEASURE_HANDLE_PX = 4.5;
  const MEASURE_GRAB_PX = 12;
  /** Points drawn along a line or round a rim. */
  const MEASURE_POINTS = 96;

  function measureAngle(a, b) {
    const u = unitVector(a.lon, a.lat), v = unitVector(b.lon, b.lat);
    const cross = cross3(u, v);
    return Math.atan2(Math.hypot(cross[0], cross[1], cross[2]),
      clamp(dot3(u, v), -1, 1));
  }

  function measureDistanceKm(a, b) {
    return measureAngle(a, b) * view().radiusKm;
  }

  /** The tangent frame a circle about one point is drawn in. */
  function measureBasis(lonDeg, latDeg) {
    const pole = unitVector(lonDeg, latDeg);
    const helper = Math.abs(pole[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const raw = cross3(pole, helper);
    const norm = Math.hypot(raw[0], raw[1], raw[2]) || 1;
    const east = raw.map((value) => value / norm);
    return { pole, east, north: cross3(pole, east) };
  }

  function measureCirclePoint(lonDeg, latDeg, radiusKm, theta) {
    const { pole, east, north } = measureBasis(lonDeg, latDeg);
    const turn = Math.max(0, radiusKm) / view().radiusKm;
    const c = Math.cos(turn), s = Math.sin(turn);
    const ct = Math.cos(theta), st = Math.sin(theta);
    const v = [
      c * pole[0] + s * (ct * east[0] + st * north[0]),
      c * pole[1] + s * (ct * east[1] + st * north[1]),
      c * pole[2] + s * (ct * east[2] + st * north[2]),
    ];
    return {
      lon: Math.atan2(v[1], v[0]) * 180 / Math.PI,
      lat: Math.asin(clamp(v[2], -1, 1)) * 180 / Math.PI,
    };
  }

  function measureAzimuth(lonDeg, latDeg, point) {
    const { pole, east, north } = measureBasis(lonDeg, latDeg);
    const v = unitVector(point.lon, point.lat);
    const along = dot3(v, pole);
    const t = [v[0] - along * pole[0], v[1] - along * pole[1], v[2] - along * pole[2]];
    const norm = Math.hypot(t[0], t[1], t[2]) || 1;
    return Math.atan2(dot3(t, north) / norm, dot3(t, east) / norm);
  }

  /** A point *t* of the way along the ground line from a to b. */
  function measureLinePoint(a, b, t) {
    const u = unitVector(a.lon, a.lat), v = unitVector(b.lon, b.lat);
    const angle = measureAngle(a, b);
    const wa = angle > 1e-9 ? Math.sin((1 - t) * angle) / Math.sin(angle) : 1 - t;
    const wb = angle > 1e-9 ? Math.sin(t * angle) / Math.sin(angle) : t;
    const x = [
      wa * u[0] + wb * v[0], wa * u[1] + wb * v[1], wa * u[2] + wb * v[2],
    ];
    return {
      lon: Math.atan2(x[1], x[0]) * 180 / Math.PI,
      lat: Math.asin(clamp(x[2], -1, 1)) * 180 / Math.PI,
    };
  }

  function measureText(shape) {
    if (!shape) return '';
    const km = shape.kind === 'line'
      ? measureDistanceKm(shape.a, shape.b) : shape.radiusKm;
    return measureTextKm(km);
  }

  function measureTextKm(km) {
    if (!(km > 0)) return '—';
    if (km >= 100) return `${Math.round(km)} km`;
    if (km >= 10) return `${km.toFixed(1)} km`;
    if (km >= 1) return `${km.toFixed(2)} km`;
    return `${Math.round(km * 1000)} m`;
  }


  function measurePath(points) {
    return G.projectedPaths(view(), points.map(({lon, lat}) => [lon, lat]));
  }

  /** The shape in screen pixels: its paths, handles and the caption anchor. */
  function measureScreen(shape) {
    if (!shape) return null;
    if (shape.kind === 'line') {
      const points = [];
      for (let index = 0; index <= MEASURE_POINTS; index += 1) {
        points.push(measureLinePoint(shape.a, shape.b, index / MEASURE_POINTS));
      }
      const a = lonlatToScreen(shape.a.lon, shape.a.lat);
      const b = lonlatToScreen(shape.b.lon, shape.b.lat);
      const handles = [];
      if (a.visible !== false) handles.push({ kind: 'a', at: a });
      if (b.visible !== false) handles.push({ kind: 'b', at: b });
      if (!handles.length) return null;
      return {
        kind: 'line', segments: measurePath(points), handles,
        caption: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        away: (() => {
          const dx = b.x - a.x, dy = b.y - a.y;
          const length = Math.hypot(dx, dy);
          return length > 1e-6 ? { x: -dy / length, y: dx / length } : { x: 0, y: -1 };
        })(),
      };
    }
    const rim = [];
    for (let index = 0; index <= MEASURE_POINTS; index += 1) {
      rim.push(measureCirclePoint(shape.lon, shape.lat, shape.radiusKm,
        2 * Math.PI * index / MEASURE_POINTS));
    }
    const centre = lonlatToScreen(shape.lon, shape.lat);
    if (centre.visible === false) return null;
    const edge = measureCirclePoint(shape.lon, shape.lat, shape.radiusKm, shape.angle);
    const handleAt = lonlatToScreen(edge.lon, edge.lat);
    const handles = [{ kind: 'centre', at: centre }];
    if (handleAt.visible !== false) handles.push({ kind: 'radius', at: handleAt });
    const anchor = handleAt.visible !== false ? handleAt : centre;
    const dx = anchor.x - centre.x, dy = anchor.y - centre.y;
    const length = Math.hypot(dx, dy);
    return {
      kind: 'circle', segments: measurePath(rim), handles,
      caption: anchor,
      away: length > 1e-6 ? { x: dx / length, y: dy / length } : { x: 0, y: -1 },
    };
  }

  function drawMapMeasure() {
    if (!measure.on || !measure.shape) return;
    const screen = measureScreen(measure.shape);
    if (!screen) return;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const stroke = (width, colour) => {
      ctx.lineWidth = width;
      ctx.strokeStyle = colour;
      ctx.stroke();
    };
    for (const segment of screen.segments) {
      ctx.beginPath();
      segment.forEach((point, index) => {
        if (index) ctx.lineTo(point.x, point.y);
        else ctx.moveTo(point.x, point.y);
      });
      stroke(4, 'rgba(8, 10, 14, .8)');
      stroke(1.8, '#ffffff');
    }
    if (screen.kind === 'circle') {
      const handles = screen.handles;
      const centre = handles[0].at;
      const edge = handles[1] && handles[1].at;
      if (edge) {
        ctx.beginPath();
        ctx.moveTo(centre.x, centre.y);
        ctx.lineTo(edge.x, edge.y);
        stroke(1.1, 'rgba(255, 255, 255, .65)');
      }
    }
    for (const handle of screen.handles) {
      ctx.beginPath();
      ctx.arc(handle.at.x, handle.at.y, MEASURE_HANDLE_PX, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = 'rgba(8, 10, 14, .9)';
      ctx.stroke();
    }
    const text = measureText(measure.shape);
    ctx.font = '12px "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const half = ctx.measureText(text).width / 2 + 4;
    let x = screen.caption.x + screen.away.x * 14;
    let y = screen.caption.y + screen.away.y * 14;
    x = clamp(x, half, state.width - half);
    y = clamp(y, 12, state.height - 12);
    ctx.lineWidth = 3.6;
    ctx.strokeStyle = 'rgba(8, 10, 14, .9)';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, x, y);
    ctx.restore();
  }


  function measurePayload() {
    const shape = measure.shape;
    if (!shape || !state.health) return null;
    const {resolution, fill} = state.elevation;
    const variant = state.health.dem_variants[resolution];
    const params = new URLSearchParams({kind: shape.kind, resolution,
      fill: fill && variant?.filled_version ? '1' : '0'});
    const a = shape.a || shape;
    params.set('lon', a.lon);
    params.set('lat', a.lat);
    if (shape.kind === 'line') {
      if (measureDistanceKm(a, shape.b) < .001) return null;
      params.set('lon2', shape.b.lon);
      params.set('lat2', shape.b.lat);
    } else {
      if (shape.radiusKm < .001) return null;
      params.set('radius', shape.radiusKm);
    }
    return params;
  }

  function measureSchedule(delay = 0) {
    if (!(delay > 0)) {
      if (measure.timer !== null) clearTimeout(measure.timer);
      measure.timer = setTimeout(() => {
        measure.timer = null;
        measureFetch();
      }, 0);
      return;
    }
    // One request per interval while the shape is being dragged; the chart is
    // meant to be watched changing, so a trailing debounce is the wrong shape.
    if (measure.timer !== null) return;
    measure.timer = setTimeout(() => {
      measure.timer = null;
      measureFetch();
    }, delay);
  }

  function cancelProfile() {
    clearTimeout(measure.timer);
    measure.timer = null;
    measure.request?.abort();
    measure.request = null;
  }

  async function measureFetch() {
    cancelProfile();
    const payload = measurePayload();
    if (!payload) {
      measure.profile = null;
      drawMapMeasureChart();
      return;
    }
    const request = new AbortController();
    measure.request = request;
    try {
      const response = await fetch(api('profile?' + payload), {signal: request.signal});
      const body = await response.json();
      if (!response.ok || body.error) throw new Error(body.error || 'profile failed');
      if (request.signal.aborted) return;
      measure.profile = body;
      drawMapMeasureChart();
    } catch (error) {
      if (request.signal.aborted) return;
      measure.profile = null;
      drawMapMeasureChart();
      setStatus('高程剖面读取失败：' + String(error.message || error), 'error');
    } finally {
      if (measure.request === request) measure.request = null;
    }
  }

  /** A round axis interval that is close to ``span / target``. */
  function measureAxisStep(span, target) {
    const raw = Math.max(1e-9, Number(span) / Math.max(1, target));
    const power = Math.pow(10, Math.floor(Math.log10(raw)));
    const scaled = raw / power;
    const multiplier = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10;
    return multiplier * power;
  }

  /** One tick label, with as many decimals as the interval needs. */
  function measureAxisText(value, step) {
    const decimals = Math.min(3, (String(Number(step.toFixed(3))).split('.')[1] || '').length);
    const text = Number(value).toFixed(decimals);
    return /^-0(\.0+)?$/.test(text) ? text.slice(1) : text;
  }

  /** Put the chart where the reader last dragged it, inside the stage. */
  function applyMeasureChartBox() {
    const box = $('map-measure-chart');
    const canvas = $('map-measure-chart-canvas');
    if (!box || !canvas) return;
    const chart = measure.chart;
    chart.width = clamp(chart.width, 180, Math.max(180, state.width - 8));
    chart.height = clamp(chart.height, 84, Math.max(84, state.height - 8));
    const left = chart.left ?? (state.width - chart.width) / 2;
    chart.left = clamp(left, 4, Math.max(4, state.width - chart.width - 4));
    const top = chart.top ?? ($('map-header').getBoundingClientRect().bottom - $('map-stage').getBoundingClientRect().top + 6);
    chart.top = clamp(top, 4, Math.max(4, state.height - chart.height - 4));
    box.style.left = `${chart.left}px`;
    box.style.top = `${chart.top}px`;
    box.style.width = `${chart.width}px`;
    box.style.height = `${chart.height}px`;
    canvas.style.width = '100%';
    canvas.style.height = `${Math.max(48, chart.height - 15)}px`;
  }

  function wireMeasureChart() {
    const box = $('map-measure-chart');
    const bar = $('map-measure-chart-bar');
    const grip = $('map-measure-chart-resize');
    if (!box) return;
    // The chart floats over the map; without this the stage would also start a
    // pan or a new measurement under the pointer.
    box.addEventListener('pointerdown', (event) => event.stopPropagation());
    const begin = (event, mode) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const chart = measure.chart;
      measure.chartDrag = {
        mode,
        startX: event.clientX,
        startY: event.clientY,
        chart: { ...chart },
      };
    };
    if (bar) bar.addEventListener('pointerdown', (event) => begin(event, 'move'));
    if (grip) grip.addEventListener('pointerdown', (event) => begin(event, 'resize'));
    window.addEventListener('pointermove', (event) => {
      const drag = measure.chartDrag;
      if (!drag) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (drag.mode === 'move') {
        measure.chart.left = drag.chart.left + dx;
        measure.chart.top = drag.chart.top + dy;
      } else {
        measure.chart.width = drag.chart.width + dx;
        measure.chart.height = drag.chart.height + dy;
      }
      applyMeasureChartBox();
      drawMapMeasureChart();
      event.preventDefault();
    });
    const end = () => {
      if (!measure.chartDrag) return;
      measure.chartDrag = null;
      applyMeasureChartBox();
    };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  function drawMapMeasureChart() {
    const box = $('map-measure-chart');
    const canvas = $('map-measure-chart-canvas');
    const profile = measure.profile;
    const usable = !!(measure.on && measure.shape && profile
      && Array.isArray(profile.heights_km) && profile.heights_km.length > 1);
    $('profile-save').disabled = !usable || !!measure.drag;
    if (box) box.hidden = !usable;
    if (!canvas || !usable) return;
    applyMeasureChartBox();
    const dpr = Number(state.dpr) || window.devicePixelRatio || 1;
    const width = Math.max(120, Math.round(canvas.clientWidth || 248));
    const height = Math.max(56, Math.round(canvas.clientHeight || 96));
    paintProfile(canvas, profile, width, height, dpr);
  }

  // A fresh, larger backing store keeps the exported axes crisp on non-Retina displays.
  function paintProfile(canvas, profile, width, height, dpr) {
    const wantW = Math.round(width * dpr), wantH = Math.round(height * dpr);
    if (canvas.width !== wantW || canvas.height !== wantH) {
      canvas.width = wantW;
      canvas.height = wantH;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const bg = $('profile-bg').value;
    const ink = bg === 'white' ? '18, 25, 35' : '255, 255, 255';
    if (bg === 'black' || bg === 'white') {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, height);
    }
    const heights = profile.heights_km;
    const distances = (profile.distance_km || []).map(Number);
    const left = distances.length === heights.length ? distances[0] : 0;
    const right = distances.length === heights.length
      ? distances[distances.length - 1] : heights.length - 1;
    let low = profile.min_km;
    let high = profile.max_km;
    if (!(high > low)) { high = low + 0.001; }
    const pad = Math.max(0.02, 0.12 * (high - low));
    low -= pad;
    high += pad;
    const x0 = 31, x1 = width - 16;
    const y0 = 15, y1 = height - 24;
    const mapX = (value) => {
      if (!(right > left)) return (x0 + x1) / 2;
      return x0 + (value - left) / (right - left) * (x1 - x0);
    };
    const mapY = (value) => y1 - (value - low) / (high - low) * (y1 - y0);

    const capacity = Math.max(2, Math.floor((x1 - x0) / 42));
    const step = profileInterval();
    const span = right - left;
    // Preserve the requested ticks. Thin only the labels when the plot is narrow,
    // and bound subpixel tick generation even for a very long transect.
    const xStep = step ? step * Math.max(1, Math.ceil(span / (step * (x1 - x0))))
      : measureAxisStep(span, capacity);
    const labelStep = xStep * Math.max(1, Math.ceil(span / (xStep * capacity)));
    const yStep = measureAxisStep(high - low, Math.max(2, Math.floor((y1 - y0) / 20)));
    ctx.font = '8px "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif';
    ctx.lineWidth = 0.6;
    ctx.strokeStyle = `rgba(${ink}, .16)`;
    for (let value = Math.ceil(left / labelStep) * labelStep;
         value <= right + 1e-9; value += labelStep) {
      const x = mapX(value);
      ctx.beginPath();
      ctx.moveTo(x, y0);
      ctx.lineTo(x, y1);
      ctx.stroke();
    }
    for (let value = Math.ceil(low / yStep) * yStep;
         value <= high + 1e-9; value += yStep) {
      const y = mapY(value);
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.lineTo(x1, y);
      ctx.stroke();
    }
    ctx.strokeStyle = `rgba(${ink}, .42)`;
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x0, y1);
    ctx.lineTo(x1, y1);
    ctx.stroke();

    ctx.beginPath();
    heights.forEach((value, index) => {
      const x = mapX(distances.length === heights.length ? distances[index] : index);
      if (value == null) return;
      const y = mapY(value);
      if (index && heights[index - 1] != null) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    ctx.strokeStyle = `rgb(${ink})`;
    ctx.lineWidth = 1.4;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();

    // Short ticks on the two axes: the grid says where the values are, these
    // say that the axes are ruled.
    ctx.strokeStyle = `rgba(${ink}, .42)`;
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    for (let value = Math.ceil(left / xStep) * xStep;
         value <= right + 1e-9; value += xStep) {
      const x = mapX(value);
      ctx.moveTo(x, y1);
      ctx.lineTo(x, y1 + 2);
    }
    for (let value = Math.ceil(low / yStep) * yStep;
         value <= high + 1e-9; value += yStep) {
      const y = mapY(value);
      ctx.moveTo(x0 - 2, y);
      ctx.lineTo(x0, y);
    }
    ctx.stroke();
    ctx.fillStyle = `rgba(${ink}, .68)`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let value = Math.ceil(low / yStep) * yStep;
         value <= high + 1e-9; value += yStep) {
      const y = mapY(value);
      if (y < y0 - 1 || y > y1 + 1) continue;
      ctx.fillText(measureAxisText(value, yStep), x0 - 3, y);
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let value = Math.ceil(left / labelStep) * labelStep;
         value <= right + 1e-9; value += labelStep) {
      const x = mapX(value);
      if (x < x0 - 1 || x > x1 + 1) continue;
      ctx.fillText(measureAxisText(value, labelStep), x, y1 + 2);
    }

    // The transform already carries dpr: the size is CSS pixels, not device ones.
    ctx.font = '9px "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif';
    ctx.fillStyle = `rgba(${ink}, .82)`;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillText('高程 km', 6, 2);
    ctx.textAlign = 'right';
    ctx.fillText(`最高 ${Number(profile.max_km).toFixed(2)}　最低 ${Number(profile.min_km).toFixed(2)}`,
      width - 6, 2);
    ctx.textBaseline = 'bottom';
    ctx.textAlign = 'center';
    ctx.fillText('距离 km', (x0 + x1) / 2, height - 1);
  }

  function profileInterval() {
    const step = Number($('profile-step').value);
    return Number.isFinite(step) && step >= 0.001 ? step : 0;
  }

  function profileWidth() {
    const distances = measure.profile?.distance_km;
    const step = profileInterval();
    if (!step || !distances?.length) return 0;
    const span = distances[distances.length - 1] - distances[0];
    return Math.ceil(54 + 42 * span / step);
  }

  function wireProfileSettings() {
    const toggle = $('measure-options'), panel = $('measure-settings');
    const close = () => setMapDisclosure(toggle, false);
    toggle.addEventListener('click', () => {
      if (panel.hidden) {
        setMapDisclosure($('map-label-options-toggle'), false);
        // Reopen under the measurement buttons, retaining the chosen size.
        if (panel.parentElement !== $('measure-home')) {
          $('measure-home').appendChild(panel);
          for (const key of ['left', 'top', 'z-index']) panel.style.removeProperty(key);
        }
      }
      setMapDisclosure(toggle, panel.hidden);
    });
    $('measure-close').addEventListener('click', close);
    document.addEventListener('pointerdown', event => {
      if (!panel.hidden && !event.target.closest('#measure-settings, #measure-options')) close();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !panel.hidden) {
        event.preventDefault();
        event.stopPropagation();
        close();
        toggle.focus({preventScroll: true});
      }
    });
    $('profile-bg').addEventListener('change', drawMapMeasureChart);
    $('profile-step').addEventListener('input', drawMapMeasureChart);
    $('profile-step').addEventListener('change', event => {
      if (!event.target.validity.valid) event.target.value = '';
      // Expand only on commit, keeping the chart on-screen and draggable.
      if (measure.profile && profileInterval()) {
        const chart = measure.chart;
        chart.width = Math.max(chart.width, Math.min(profileWidth(), state.width - 8));
      }
      drawMapMeasureChart();
    });
    $('profile-save').addEventListener('click', () => {
      if (!measure.profile || $('profile-save').disabled) return;
      const canvas = document.createElement('canvas');
      const source = $('map-measure-chart-canvas');
      const width = Math.max(source.clientWidth, Math.min(1350, profileWidth()));
      const height = Math.max(source.clientHeight, Math.round(width / 4));
      paintProfile(canvas, measure.profile, width, height, Math.min(3, 4096 / Math.max(width, height)));
      savePNG(canvas, 'profile');
    });
  }

  /** Distance from a point to one screen-space segment. */
  function pointSegmentDistance(x, y, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = dx * dx + dy * dy;
    if (!(length > 1e-12)) return Math.hypot(x - a.x, y - a.y);
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / length));
    return Math.hypot(x - (a.x + dx * t), y - (a.y + dy * t));
  }

  function measureHitTest(x, y) {
    if (!measure.on) return null;
    const screen = measureScreen(measure.shape);
    if (!screen) return null;
    for (const handle of screen.handles) {
      if (Math.hypot(x - handle.at.x, y - handle.at.y) <= MEASURE_GRAB_PX) {
        return handle.kind;
      }
    }
    // A drawn line can be grabbed anywhere along it, not only at its endpoints.
    if (screen.kind === 'line') {
      for (const segment of screen.segments) {
        for (let index = 1; index < segment.length; index += 1) {
          if (pointSegmentDistance(x, y, segment[index - 1], segment[index])
              <= MEASURE_GRAB_PX) {
            return 'move';
          }
        }
      }
    }
    return null;
  }

  const button = $('map-measure');
  const rulerTitle = button.title;
  const rulerIcon = button.querySelector('svg').innerHTML;
  const compass = '<circle cx="12" cy="6" r="2.5"/><path d="M12 2v1.5M10.8 8.3 5 21M13.2 8.3 19 21M4 12q8 8 16 0"/>';

  function wireMeasureButton() {
    let pointer = '';
    button.addEventListener('pointerdown', e => { pointer = e.pointerType; });
    button.addEventListener('pointercancel', () => { pointer = ''; });
    button.addEventListener('keydown', () => { pointer = ''; });
    button.addEventListener('click', e => {
      const touch = (pointer || e.pointerType) === 'touch';
      pointer = '';
      const circle = touch && measure.on && !measure.circle;
      setMapMeasure(!measure.on || circle, circle, touch);
    });
  }

  function setMapMeasure(on, circle = false, touch = false) {
    measure.on = !!on;
    if (!measure.on || measure.circle !== circle) {
      measure.circle = circle;
      measure.shape = null;
      measure.drag = null;
      measure.profile = null;
      cancelProfile();
    }
    stage.style.cursor = measure.on ? 'crosshair' : '';
    button.setAttribute('aria-pressed', String(measure.on));
    button.dataset.tool = !on ? 'off' : circle ? 'circle' : 'line';
    button.querySelector('svg').innerHTML = circle ? compass : rulerIcon;
    button.setAttribute('aria-label', touch && on ? (circle ? '画圆测量' : '直线测量') : '测量');
    button.title = !touch ? rulerTitle : !on ? '点按启用直线测量' :
      circle ? '从圆心拖动测量半径，再点关闭测量' : '单指拖动测距，再点切换画圆';
    drawMapMeasureChart();
    render();
  }

  /** Pointer down in measure mode: a handle moves, anything else starts a shape. */
  function measureDown(event, point) {
    if (!measure.on) return false;
    const hit = measureHitTest(point.x, point.y);
    if (hit) {
      if (hit === 'move') {
        const ground = screenToLonLat(point.x, point.y);
        if (!ground || measure.shape.kind !== 'line') return false;
        measure.drag = {
          mode: 'move', ground,
          start: {
            a: { ...measure.shape.a },
            b: { ...measure.shape.b },
          },
        };
      } else {
        measure.drag = { mode: hit };
      }
      cancelProfile();
      return true;
    }
    const ground = screenToLonLat(point.x, point.y);
    if (!ground) return false;
    cancelProfile();
    if (event.shiftKey || (event.pointerType === 'touch' && measure.circle)) {
      measure.shape = {
        kind: 'circle', lon: ground.lon, lat: ground.lat, radiusKm: 0, angle: 0,
      };
      measure.drag = { mode: 'new-circle' };
    } else {
      measure.shape = {
        kind: 'line', a: { lon: ground.lon, lat: ground.lat },
        b: { lon: ground.lon, lat: ground.lat },
      };
      measure.drag = { mode: 'new-line' };
    }
    measure.profile = null;
    drawMapMeasureChart();
    return true;
  }

  function measureMove(point) {
    const drag = measure.drag;
    const shape = measure.shape;
    if (!drag || !shape) return false;
    const ground = screenToLonLat(point.x, point.y);
    if (!ground) return true;
    if (drag.mode === 'new-line') {
      shape.b = { lon: ground.lon, lat: ground.lat };
    } else if (drag.mode === 'a') {
      shape.a = { lon: ground.lon, lat: ground.lat };
    } else if (drag.mode === 'b') {
      shape.b = { lon: ground.lon, lat: ground.lat };
    } else if (drag.mode === 'centre') {
      shape.lon = ground.lon;
      shape.lat = ground.lat;
    } else if (drag.mode === 'radius' || drag.mode === 'new-circle') {
      shape.radiusKm = measureDistanceKm(
        { lon: shape.lon, lat: shape.lat }, ground);
      shape.angle = measureAzimuth(shape.lon, shape.lat, ground);
    } else if (drag.mode === 'move') {
      // Move the whole line by the ground offset under the pointer.  Applying
      // the offset to both endpoints keeps its length and bearing.
      const dLon = wrapLon(ground.lon - drag.ground.lon);
      const dLat = ground.lat - drag.ground.lat;
      shape.a = {
        lon: wrapLon(drag.start.a.lon + dLon),
        lat: clamp(drag.start.a.lat + dLat, -89.9, 89.9),
      };
      shape.b = {
        lon: wrapLon(drag.start.b.lon + dLon),
        lat: clamp(drag.start.b.lat + dLat, -89.9, 89.9),
      };
    }
    measureSchedule(160);
    return true;
  }

  function measureUp() {
    if (!measure.drag) return false;
    const drag = measure.drag;
    measure.drag = null;
    const shape = measure.shape;
    if (shape) {
      // Only a click with no drag at all is discarded: a 0.1 km feature is a
      // perfectly good measurement, and the old 0.5 km floor was deleting it.
      const tiny = shape.kind === 'line'
        ? measureDistanceKm(shape.a, shape.b) < 0.001
        : !(shape.radiusKm > 0.001);
      const fresh = drag.mode === 'new-line' || drag.mode === 'new-circle';
      if (tiny && fresh) measure.shape = null;
    }
    if (measure.shape) setStatus(`测量：${measureText(measure.shape)}`);
    refreshProfile();
    return true;
  }
  function layoutMapScale(node, box, minW, minH, defaultY) {
    const usableW = Math.max(1, state.width - 8);
    const usableH = Math.max(1, state.height - 8);
    box.w = clamp(box.w, Math.min(minW, usableW), usableW);
    box.h = clamp(box.h, Math.min(minH, usableH), usableH);
    box.left = clamp(box.x ?? 12, 4, Math.max(4, state.width - box.w - 4));
    box.top = clamp(box.y ?? defaultY, 4, Math.max(4, state.height - box.h - 4));
    Object.assign(node.style, { left: `${box.left}px`, top: `${box.top}px`,
      width: `${box.w}px`, height: `${box.h}px` });
  }

  function bindMapScaleWidget(id, gripId, box, draw, twoAxes) {
    const widget = $(id), grip = $(gripId);
    let drag = null;
    widget.addEventListener('pointerdown', event => {
      if (event.button !== 0 || (event.target !== grip && event.target?.closest?.('button'))) return;
      drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY,
        left: box.left, top: box.top, w: box.w, h: box.h, resize: event.target === grip };
      widget.setPointerCapture(event.pointerId);
      event.stopPropagation();
      event.preventDefault();
    });
    widget.addEventListener('pointermove', event => {
      if (drag?.pointer !== event.pointerId) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (drag.resize) {
        box.x = drag.left;
        box.y = drag.top;
        box.w = Math.min(state.width - drag.left - 4, drag.w + dx);
        if (twoAxes) box.h = Math.min(state.height - drag.top - 4, drag.h + dy);
      } else {
        box.x = clamp(drag.left + dx, 4, Math.max(4, state.width - box.w - 4));
        box.y = clamp(drag.top + dy, 4, Math.max(4, state.height - box.h - 4));
      }
      draw();
      event.stopPropagation();
    });
    const end = event => {
      if (drag?.pointer !== event.pointerId) return;
      drag = null;
      event.stopPropagation();
    };
    widget.addEventListener('pointerup', end);
    widget.addEventListener('pointercancel', end);
    widget.addEventListener('lostpointercapture', end);
  }

  function setScaleBarVisible(visible) {
    state.scaleBar.visible = visible;
    $('scale-bar').hidden = !visible;
    $('scale-close').hidden = true;
    $('map-scale-toggle').setAttribute('aria-pressed', String(visible));
    if (visible) drawScaleBar();
  }

  function drawScaleBar() {
    const box = state.scaleBar;
    if (!box.visible) return;
    layoutMapScale($('scale-bar'), box, 72, 28, state.height - 42);
    const x = box.left + box.w / 2, y = box.top + box.h / 2;
    const sample = (cx, cy) => {
      const a = screenToLonLat(cx - .5, cy), b = screenToLonLat(cx + .5, cy);
      const distance = a && b ? measureDistanceKm(a, b) : 0;
      return distance > 1e-10 ? distance : 0;
    };
    const kmPerPixel = sample(x, y) || sample(state.width / 2, state.height / 2);
    if (!(kmPerPixel > 0)) {
      $('scale-label').textContent = '';
      $('scale-rule').style.width = '0';
      return;
    }
    const roughStep = Math.max(.001, 14 * kmPerPixel);
    const power = 10 ** Math.floor(Math.log10(roughStep));
    const step = (roughStep >= 5 * power ? 5 : roughStep >= 2 * power ? 2 : 1) * power;
    const km = Math.max(step, Math.floor(Math.max(1, box.w - 22) * kmPerPixel / step) * step);
    if (km >= 1) {
      const digits = km >= 100 ? 0 : km >= 10 ? 1 : 2;
      $('scale-label').textContent = `${km.toFixed(digits)} km`;
    } else {
      $('scale-label').textContent = `${Math.round(km * 1000)} m`;
    }
    $('scale-rule').style.width = `${Math.min(box.w - 20, km / kmPerPixel)}px`;
  }

  const MANUAL_COLOUR = '#ff5a52';
  const MANUAL_LIMIT = 10;

  function drawManualMarks() {
    state.manualLayout = [];
    if (!state.labels || !state.manualMarks.length) return;
    const autoSize = (state.font || 13);
    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const mark of state.manualMarks) {
      if (!Number.isFinite(mark.lon) || !Number.isFinite(mark.lat)) continue;
      const point = lonlatToScreen(mark.lon, mark.lat);
      if (point.visible === false) continue;
      if (!insideScreen(point, 40)) continue;
      const fontPx = mark.size || autoSize;
      ctx.font = `${mark.bold ? 'bold ' : ''}${fontPx}px ${mark.face || 'system-ui'}, sans-serif`;
      const radius = Math.max(2.2, fontPx * 0.15);
      const width = Math.max(fontPx * 1.4, ctx.measureText(mark.text).width) + 7;
      const height = fontPx * 1.35;
      let labelX = point.x + radius + 5;
      if (labelX + width > state.width - 2) {
        labelX = point.x - radius - 5 - width;
      }
      labelX = Math.max(2, Math.min(state.width - width - 2, labelX));
      let labelY = point.y - height / 2;
      labelY = Math.max(2, Math.min(state.height - height - 2, labelY));
      ctx.beginPath();
      ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = mark.color || MANUAL_COLOUR;
      ctx.fill();
      if (mark === state.selectedMark && !state.fullscreen) {
        ctx.strokeStyle = '#ffda85';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(point.x, point.y, radius + 3, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
      }
      const markerStroke = Number(state.markerStrokeWidth) || 0;
      if (markerStroke >= 0.6) {
        ctx.lineWidth = markerStroke;
        ctx.strokeStyle = state.markerStroke || '#030509';
        ctx.stroke();
      }
      if (mark.strokeWidth > 0) {
        ctx.lineWidth = mark.strokeWidth;
        ctx.strokeStyle = mark.stroke;
        ctx.strokeText(mark.text, labelX + 3, labelY + height / 2);
      }
      ctx.fillStyle = mark.color || MANUAL_COLOUR;
      ctx.fillText(mark.text, labelX + 3, labelY + height / 2);
      state.manualLayout.push({
        mark, x: point.x, y: point.y, radius,
        left: labelX, top: labelY, right: labelX + width, bottom: labelY + height,
      });
    }
    ctx.restore();
  }

  function manualAt(sx, sy) {
    for (let index = state.manualLayout.length - 1; index >= 0; index -= 1) {
      const item = state.manualLayout[index];
      if (Math.hypot(sx - item.x, sy - item.y) <= item.radius + 5) return item;
      if (sx >= item.left - 2 && sx <= item.right + 2
          && sy >= item.top - 2 && sy <= item.bottom + 2) return item;
    }
    return null;
  }

  function addManualMarkAt(geo) {
    if (!state.labels) {
      setStatus('先打开行星表面地貌标注，再添加手动标记', 'error');
      return null;
    }
    if (!geo) {
      setStatus('这里不在行星表面上，取不到经纬度', 'error');
      return null;
    }
    if (state.manualMarks.length >= MANUAL_LIMIT) {
      setStatus(`手动标记最多 ${MANUAL_LIMIT} 个`, 'error');
      return null;
    }
    const used = new Set(state.manualMarks.map((mark) => mark.number));
    let number = 1;
    while (used.has(number)) number += 1;
    state.manualSeq += 1;
    const mark = {
      id: state.manualSeq, number, lon: geo.lon, lat: geo.lat,
      text: `标记点${number}`, stroke: '#0c0e14', strokeWidth: Math.min(6, Math.max(1.4, Math.round((state.font || 13) * 2.2) / 10)),
    };
    state.manualMarks.push(mark);
    updateManualCount();
    selectManualMark(mark);
    setStatus(`已添加手动标记：${formatCoord(mark.lon, mark.lat)}`);
    return mark;
  }

  function updateManualCount() {
    const button = $('manual-clear');
    const count = state.manualMarks.length;
    button.disabled = !count;
    $('manual-clear-right').disabled = !count;
    button.title = `清空手动标记（${count}/${MANUAL_LIMIT}） · Shift + 点击添加，拖动文字移动，双击编辑`;
  }

  function clearManualMarks() {
    if (!state.manualMarks.length) {
      setStatus('还没有手动标记');
      return;
    }
    const count = state.manualMarks.length;
    if (state.selectedMark) selectFeature(null);
    state.manualMarks = [];
    state.manualSeq = 0;
    updateManualCount();
    render();
    setStatus(`已清空 ${count} 个手动标记`);
  }

  function selectManualMark(mark) {
    state.selected = null;
    state.pendingSelection = state.pendingFly = null;
    state.searchTarget = null;
    $('touch-detail').hidden = true;
    scheduleHash();
    setMapDisclosure($('map-window-info-fold'), true);
    state.selectedMark = mark;
    setRightTab('selection');
    const panel = $('selection-info');
    panel.className = 'selection-info';
    panel.innerHTML = '';
    const name = document.createElement('h3');
    name.textContent = mark.text;
    panel.appendChild(name);
    const facts = document.createElement('dl');
    for (const [label, value] of [
      ['类型', '手动标记'], ['坐标', formatCoord(mark.lon, mark.lat)],
      ['字体', ({serif: '衬线', monospace: '等宽'})[mark.face] || '无衬线'],
      ['字号', (mark.size ? mark.size + ' px' : '自动') + (mark.bold ? ' · 粗体' : '')],
      ['颜色', mark.color || MANUAL_COLOUR],
      ['描边', mark.strokeWidth ? mark.stroke + ' · ' + mark.strokeWidth + ' px' : '关闭'],
    ]) {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = label;
      dd.textContent = value;
      facts.appendChild(dt);
      facts.appendChild(dd);
    }
    panel.appendChild(facts);
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = '编辑标记';
    edit.addEventListener('click', () => editManualMark(mark));
    panel.appendChild(edit);
    render();
  }

  function editManualMark(mark) {
    selectManualMark(mark);
    $('mark-text').value = mark.text;
    $('mark-face').value = mark.face || 'sans-serif';
    $('mark-size').value = mark.size || '';
    $('mark-color').value = mark.color || MANUAL_COLOUR;
    $('mark-bold').checked = !!mark.bold;
    $('mark-stroke').value = mark.stroke;
    $('mark-stroke-width').value = mark.strokeWidth;
    $('mark-editor').showModal();
    $('mark-text').select();
  }

  function wireMarkEditor() {
    $('mark-cancel').addEventListener('click', () => $('mark-editor').close());
    $('mark-form').addEventListener('submit', event => {
      event.preventDefault();
      const mark = state.selectedMark;
      const text = $('mark-text').value.trim();
      if (!text || !mark) {
        $('mark-text').select();
        return;
      }
      Object.assign(mark, {
        text, size: Number($('mark-size').value), face: $('mark-face').value,
        color: $('mark-color').value, bold: $('mark-bold').checked,
        stroke: $('mark-stroke').value, strokeWidth: $('mark-stroke-width').valueAsNumber,
      });
      $('mark-editor').close();
      selectManualMark(mark);
    });
  }

  function bind() {
    wireMarkEditor();
    wireMeasureChart();
    wireProfileSettings();
    $('manual-clear').addEventListener('click', clearManualMarks);
    $('manual-clear-right').addEventListener('click', clearManualMarks);
    wireMeasureButton();
    bindMapScaleWidget('scale-bar', 'scale-grip', state.scaleBar, drawScaleBar, false);
    $('map-scale-toggle').addEventListener('click', () => {
      setScaleBarVisible(!state.scaleBar.visible);
      scheduleHash();
    });
  }
  function reset() {
    setMapMeasure(false);
    state.manualLayout = [];
    state.selectedMark = null;
    updateManualCount();
  }
  function refreshProfile() {
    cancelProfile();
    measure.profile = null;
    drawMapMeasureChart();
    if (measure.shape) measureSchedule();
  }
  return { bind, reset, drawManualMarks, drawMapMeasure, drawMapMeasureChart, drawScaleBar,
    setScaleBarVisible, measure, measureDown, measureMove, measureUp, setMapMeasure,
    manualAt, addManualMarkAt, selectManualMark, editManualMark, refreshProfile };
};
