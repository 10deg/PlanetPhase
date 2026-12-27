/* The chart is a fixed projection. Pan and zoom operate only in its plane.
   Explicit target/close-pair views can choose their own tangent frame. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SkyProjection = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const pi = Math.PI, rad = pi / 180;
  const clamp = (x, min, max) => Math.max(min, Math.min(x, max));
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
  const unit = a => { const m = Math.hypot(...a); return a.map(x => x / m); };
  const angle = (a, b) => Math.atan2(Math.hypot(...cross(a, b)), dot(a, b));
  function ray(az, alt) {
    const a = az * rad, h = alt * rad;
    return [Math.sin(a) * Math.cos(h), Math.cos(a) * Math.cos(h), Math.sin(h)];
  }
  function horizontal(v) {
    return {az: (Math.atan2(v[0], v[1]) / rad + 360) % 360,
      alt: Math.atan2(v[2], Math.hypot(v[0], v[1])) / rad};
  }
  function frame(az, alt) {
    return [ray(az + 90, 0), ray(az, alt + 90), ray(az, alt)];
  }
  // Store offsets in projection units so resizing preserves the centre.
  // The projected point under "from" must land under "to" at the new scale.
  function translate(plot, from, to, zoom) {
    const {width, height, offset, scale, base} = plot;
    const x = offset.x + (to.x - width/2) / (base * zoom) - (from.x - width/2) / scale;
    const y = offset.y + (to.y - height/2) / (base * zoom) - (from.y - height/2) / scale;
    if (plot.pano) {
      const extent = (plot.fixed && !plot.below ? pi / 4 : pi / 2);
      return {x: clamp(x, -pi, pi), y: clamp(y, -extent, extent)};
    }
    if (plot.horizon) {
      // The centre of the semicircle is on the horizon, below the viewport centre.
      const dy = plot.below ? y + plot.shift : Math.max(0, y + plot.shift);
      const k = (pi / 2) / Math.max(pi / 2, Math.hypot(x, dy));
      return {x: x * k, y: dy * k - plot.shift};
    }
    const max = plot.radius(plot.fixed ? plot.min : -90) / plot.scale;
    const k = max / Math.max(max, Math.hypot(x, y));
    return {x: x * k, y: y * k};
  }
  function projection(type, below, width, height, zoom = 1, axes = null, offset = {x: 0, y: 0}, heading = 'east') {
    const pano = type === 'panorama', area = type === 'equal-area';
    const compact = width < 560, pad = compact ? 23 : 32;
    const min = below ? -90 : 0, fixed = !axes;
    // An equidistant view centred on the eastern or western horizon maps
    // the visible quadrant to a semicircle, with linear azimuth along its base.
    const horizon = fixed && type === 'horizon';
    const bearing = heading === 'west' ? 270 : 90;
    const depth = below ? 1/6 : 0; // include 15° below centre in the initial framing
    const half = Math.max(1, horizon ? Math.min(width/2 - pad, (height - 2*pad) / (1 + depth))
      : Math.min(width, height) / 2 - pad);
    const r = half * zoom;
    const distance = d => area ? 2 * Math.sin(d / 2) : d;
    const base = pano ? Math.max(1, Math.min((width/2 - pad) / pi, (height - 2 * pad) / ((90 - min) * rad)))
      : half / distance((horizon ? 90 : 90 - min) * rad);
    const scale = base * zoom;
    const cx = width/2 + offset.x * scale;
    const shift = horizon ? pi/4 * (1 - depth) : fixed && pano && !below ? pi/4 : 0;
    const cy = height/2 + (offset.y + shift) * scale;
    // Keep the ground a narrow strip on tall screens. Dragging up exposes
    // the rest of the lower hemisphere without changing the projection.
    const bottom = horizon ? Math.min(height, below ? height/2 + r * (1 + depth)/2 + Math.abs(offset.y)*scale : cy) : height;
    const home = fixed && zoom < 1.6;
    axes ||= horizon ? frame(bearing, 0) : frame(180, pano ? 0 : 90);
    const [right, top, forward] = axes;
    function screen(v) {
      const x = dot(v, right), y = dot(v, top), z = dot(v, forward);
      const l = Math.hypot(x, y);
      if (pano) return {x: cx + scale * Math.atan2(x, z), y: cy - scale * Math.atan2(y, Math.hypot(x, z))};
      if (l < 1e-14) return {x: cx, y: z > 0 ? cy : cy + distance(pi) * scale};
      const k = scale * distance(Math.atan2(l, z)) / l;
      return {x: cx + k * x, y: cy - k * y};
    }
    function point(az, alt) {
      if (fixed && !horizon) {
        if (pano) return {x: cx + (az - 180) * rad * scale, y: cy - alt * rad * scale, rotation: 0};
        const a = az * rad, d = radius(alt);
        return {x: cx - d * Math.sin(a), y: cy - d * Math.cos(a), rotation: pi - a};
      }
      const v = ray(az, alt);
      const p = screen(v);
      if (horizon) p.excluded = dot(v, forward) < -1e-12 || p.y > bottom + 1e-7;
      const n = screen(ray(az, alt + .00001));
      let dx = n.x - p.x;
      if (pano && Math.abs(dx) > pi * scale) dx -= Math.sign(dx) * 2 * pi * scale;
      p.rotation = Math.atan2(dx, p.y - n.y);
      return p;
    }
    function local(px, py) {
      const x = (px - cx) / scale, y = (cy - py) / scale;
      if (pano) {
        const lon = clamp(x, -pi, pi), lat = clamp(y, -pi / 2, pi / 2);
        return [Math.sin(lon) * Math.cos(lat), Math.sin(lat), Math.cos(lon) * Math.cos(lat)];
      }
      const d = Math.hypot(x, y);
      const t = area ? 2 * Math.asin(Math.min(1, d / 2)) : Math.min(pi, d);
      const k = d ? Math.sin(t) / d : 0;
      return [x * k, y * k, Math.cos(t)];
    }
    function unproject(x, y) {
      const [a, b, c] = local(x, y);
      return right.map((v, i) => a * v + b * top[i] + c * forward[i]);
    }
    const radius = alt => scale * distance((90 - alt) * rad);
    const diameter = arcsec => scale * rad * arcsec / 3600;
    return {type, width, height, below, zoom, home, compact, pano, horizon, bearing, shift, bottom, cx, cy, r, min, scale, base,
      axes, fixed, offset, screen, local, point, unproject, radius, diameter};
  }

  function format(deg) {
    const abs = Math.abs(deg);
    if (!abs) return '0°';
    if (abs >= 1) return +deg.toFixed(2) + '°';
    if (abs >= 1 / 60) return +(deg * 60).toFixed(2) + '′';
    return +(deg * 3600).toFixed(2) + '″';
  }
  function interval(deg) {
    for (const scale of [1, 60, 3600])
      if (deg * scale >= .9 || scale === 3600) {
        for (const step of [60, 45, 30, 20, 15, 10, 5, 2, 1, .5, .2, .1, .05, .02, .01])
          if (step <= deg * scale) return step / scale;
      }
    return .01 / 3600;
  }

  const gold = '#e5b867', ink = '#afc1d9';
  const cardinal = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];

  function drawHorizon(ctx, plot, grid, text, center, span) {
    const {width, height, cx, cy, r, scale, bottom, bearing, compact, home, min} = plot;
    const start = bearing - 90, end = bearing + 90;
    const line = cy >= 0 && cy <= height;
    const pixels = scale * rad;
    ctx.fillStyle = '#080d16';
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, Math.max(0, bottom));
    ctx.clip();
    const rimVisible = r <= Math.hypot(Math.max(cx, width - cx), Math.max(cy, height - cy));
    if (rimVisible) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, 2*pi);
      ctx.clip();
    }
    const sky = ctx.createLinearGradient(0, cy - r, 0, cy);
    sky.addColorStop(0, '#0b172b');
    sky.addColorStop(.8, '#19314e');
    sky.addColorStop(1, '#2b4763');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, clamp(cy, 0, height));
    if (bottom > cy) {
      const ground = ctx.createLinearGradient(0, cy, 0, bottom);
      ground.addColorStop(0, '#211d21');
      ground.addColorStop(1, '#10131b');
      ctx.fillStyle = ground;
      ctx.fillRect(0, cy, width, bottom - cy);
    }

    // Sample only the angles near the viewport. This keeps grid density
    // bounded even at arcsecond zoom, including the western 360° seam.
    const lo = Math.max(min, center.alt - span), hi = Math.min(90, center.alt + span);
    const cos = Math.max(.001, Math.cos(center.alt * rad));
    const az = bearing + (center.az - bearing + 540) % 360 - 180;
    const left = Math.max(start, az - 2*span/cos), right = Math.min(end, az + 2*span/cos);
    const step = home ? (r < 220 ? 30 : 15) : Math.min(15, interval(66 / pixels));
    const azStep = home ? (r < 220 ? 45 : 15) : Math.min(15, interval(85 / pixels / cos));
    const axisLabels = [];
    const degrees = value => +value.toFixed(6) + '°';
    function curve(level, value, from, to) {
      const n = clamp(Math.ceil((to - from) * Math.sqrt(pixels) / 3), 12, 240);
      let mark;
      ctx.beginPath();
      for (let k = 0; k <= n; k++) {
        const t = from + (to - from) * k / n;
        const p = plot.screen(level ? ray(t, value) : ray(value, t));
        if (k) ctx.lineTo(p.x, p.y);
        else ctx.moveTo(p.x, p.y);
        if (p.x > 32 && p.x < width - 32 && p.y > 21 && p.y < bottom - 10 &&
            (!mark || (level ? p.x < mark.x : p.y > mark.y))) mark = p;
      }
      ctx.strokeStyle = level || value === bearing ? '#91b2da48' : '#829bc430';
      ctx.lineWidth = 1;
      ctx.stroke();
      if (!home && mark && (level || !line)) axisLabels.push([degrees(value), mark.x, mark.y - 9]);
    }
    if (grid) {
      const levels = [];
      if (home && r >= 300) levels.push(5, 10);
      for (let i = Math.ceil(lo / step); i <= Math.floor(hi / step); i++) {
        if (i && Math.abs(i * step) < 90) levels.push(i * step);
      }
      for (const alt of levels) {
        curve(true, alt, left, right);
        if (home && alt > 0) {
          const edge = plot.screen(ray(start, alt));
          axisLabels.push([degrees(alt), edge.x - 16*Math.cos(alt*rad), edge.y - 13*Math.sin(alt*rad)]);
        }
      }
      for (let i = Math.ceil(left / azStep); i <= Math.floor(right / azStep); i++) {
        const a = i * azStep;
        if (a > start && a < end) curve(false, a, lo, hi);
      }
    }
    ctx.restore();
    if (rimVisible) {
      ctx.strokeStyle = '#55779a';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, r, pi, 2*pi);
      ctx.stroke();
    }
    if (line) {
      ctx.strokeStyle = gold;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(cx - r, cy);
      ctx.lineTo(cx + r, cy);
      ctx.stroke();
      const tick = home ? (r < 220 ? 15 : 5) : interval(16 / pixels);
      const label = home ? (r < 320 ? 45 : 15) : interval(88 / pixels);
      const first = Math.max(start, bearing - cx / pixels);
      const last = Math.min(end, bearing + (width-cx) / pixels);
      ctx.beginPath();
      for (let i = Math.ceil(first / tick); i <= Math.floor(last / tick); i++) {
        const a = i * tick, x = cx + (a - bearing) * pixels;
        const major = Math.abs(a/label - Math.round(a/label)) < 1e-6;
        if (!grid && !major) continue;
        ctx.moveTo(x, cy);
        ctx.lineTo(x, cy + (major ? 5 : 2));
      }
      ctx.strokeStyle = '#e5b867ab';
      ctx.lineWidth = 1;
      ctx.stroke();
      for (let i = Math.ceil(first / label); i <= Math.floor(last / label); i++) {
        const a = i * label, x = cx + (a - bearing) * pixels;
        const dir = cardinal[(a / 45) % 8];
        if (home && dir && (r >= 100 || a % 90 === 0)) {
          text(dir, x, cy + 16, a === bearing ? gold : '#e3edff');
          if (grid && !compact && r >= 320) text(degrees(a), x, cy + 31);
        } else if (grid && (!home || r >= 100)) text(degrees(a), x, cy + 16);
      }
      text('0°', cx - r - (compact ? 11 : 14), cy, gold);
    }
    text('天顶', cx, cy - r - 13, '#dae7fc');
    for (const args of axisLabels) text(...args);
  }

  let backdrop;
  function background(ctx, plot, center, span) {
    const {width, height, pano, cx, cy, scale, fixed, axes} = plot;
    ctx.fillStyle = '#080d16';
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.beginPath();
    const outer = plot.radius(fixed ? plot.min : -90);
    const far = Math.hypot(Math.max(cx, width - cx), Math.max(cy, height - cy));
    if (pano) ctx.rect(cx - pi * scale, cy - pi / 2 * scale, 2 * pi * scale,
      fixed && !plot.below ? pi/2 * scale : pi * scale);
    else if (outer < far) ctx.arc(cx, cy, outer, 0, 2 * pi);
    else ctx.rect(0, 0, width, height);
    ctx.clip();
    const sky = '#10213a', ground = plot.below ? '#19171b' : '#080d16';
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    if (fixed) {
      const rim = plot.radius(0);
      const gradient = pano ? ctx.createLinearGradient(0, cy - rim, 0, cy)
        : ctx.createRadialGradient(cx, cy, 0, cx, cy, rim);
      gradient.addColorStop(0, '#0b172b');
      gradient.addColorStop(1, '#1e344e');
      ctx.fillStyle = gradient;
      if (pano || rim >= far) ctx.fillRect(0, 0, width, pano ? Math.max(0, cy) : height);
      else {
        ctx.beginPath();
        ctx.arc(cx, cy, rim, 0, 2 * pi);
        ctx.fill();
      }
    } else if (Math.abs(center.alt) > span) {
      ctx.fillStyle = center.alt > 0 ? sky : ground;
      ctx.fillRect(0, 0, width, height);
    } else {
      // Only the backdrop is sampled coarsely. The horizon, positions,
      // labels and phase discs are drawn in floating-point screen space.
      backdrop ||= document.createElement('canvas');
      const w = backdrop.width = Math.ceil(width / 3), h = backdrop.height = Math.ceil(height / 3);
      const layer = backdrop.getContext('2d');
      layer.fillStyle = sky;
      for (let j = 0; j < h; j++) {
        let start = -1;
        for (let i = 0; i <= w; i++) {
          const v = plot.local((i + .5) * width / w, (j + .5) * height / h);
          const above = i < w && v[0] * axes[0][2] + v[1] * axes[1][2] + v[2] * axes[2][2] >= 0;
          if (above && start < 0) start = i;
          if (!above && start >= 0) { layer.fillRect(start, j, i - start, 1); start = -1; }
        }
      }
      ctx.drawImage(backdrop, 0, 0, width, height);
    }
    ctx.restore();
  }

  function drawGrid(ctx, plot, grid) {
    const {width, height, cx, cy, compact, home, min, pano, scale, fixed} = plot;
    const center = horizontal(plot.unproject(width / 2, height / 2));
    const span = Math.min(180, Math.hypot(width, height) / (scale * rad));
    if (!plot.horizon) background(ctx, plot, center, span);
    let lo = Math.max(min, center.alt - span), hi = Math.min(90, center.alt + span);
    // For a polar map the visible radial interval determines the altitude
    // bounds, even at the compressed outer edge of the equal-area projection.
    if (fixed && !pano && !plot.horizon) {
      const altitude = d => 90 - (plot.type === 'equal-area'
        ? 2 * Math.asin(Math.min(1, d / (2 * scale))) : d / scale) / rad;
      lo = Math.max(min, altitude(Math.hypot(Math.max(cx, width-cx), Math.max(cy, height-cy))));
      hi = altitude(Math.hypot(Math.max(0, -cx, cx-width), Math.max(0, -cy, cy-height)));
    }
    const cos = fixed ? (pano ? 1 : Math.max(.00001, Math.hypot(cx - width/2, cy - height/2)/scale))
      : Math.max(.00001, Math.cos(center.alt * rad));
    const extent = Math.min(180, 2 * span / cos);
    const left = home ? 0 : fixed && pano ? Math.max(0, 180 - cx/scale/rad) : center.az - extent;
    const right = home ? 360 : fixed && pano ? Math.min(360, 180 + (width-cx)/scale/rad) : center.az + extent;
    const step = home ? 30 : Math.min(30, interval(100 / scale / rad));
    const azStep = home ? 45 : Math.min(45, interval(105 / scale / rad / cos));
    const labels = [];
    function text(s, x, y, color = ink) {
      if (x < 9 || y < 6 || x > width - 9 || y > height - 6) return;
      if (plot.horizon && x < 138 && (y < 58 || y > height - 33)) return;
      const w = ctx.measureText(s).width / 2 + 5;
      if (x < w || x > width - w ||
          labels.some(p => Math.abs(p.x - x) < w + p.w && Math.abs(p.y - y) < 13)) return;
      ctx.fillStyle = color;
      ctx.fillText(s, x, y);
      labels.push({x,y,w});
    }
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.font = (compact ? '11' : '12') + 'px system-ui,sans-serif';
    const stepSize = interval(Math.min(100, width / 5) / scale / rad);
    const ruler = {length: stepSize * scale * rad, label: format(stepSize)};
    if (plot.horizon) {
      drawHorizon(ctx, plot, grid, text, center, span);
      return ruler;
    }
    function arc(altitude, value, start, end, name) {
      const horizon = altitude && value === 0;
      if (!grid && !horizon) return;
      const count = clamp(Math.ceil((end - start) / 2), 46, 220);
      let previous, mark;
      ctx.beginPath();
      // Exact primitives keep straight grid lines straight and altitude
      // circles concentric at every offset, even near the panorama seam.
      if (fixed && !pano && altitude) ctx.arc(cx, cy, plot.radius(value), 0, 2*pi);
      else if (fixed) {
        const a = altitude ? plot.point(start, value) : plot.point(value, start);
        const b = altitude ? plot.point(end, value) : plot.point(value, end);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      for (let k = 0; k <= count; k++) {
        const t = start + (end - start) * k / count;
        if (fixed && home) break;
        const az = altitude ? t : value, alt = altitude ? value : t;
        const p = fixed ? plot.point(az, alt) : plot.screen(ray(az, alt));
        if (!fixed) {
          if (previous && Math.hypot(p.x - previous.x, p.y - previous.y) < scale * 1.5)
            ctx.lineTo(p.x,p.y);
          else ctx.moveTo(p.x,p.y);
        }
        if (p.x > 44 && p.x < width - 44 && p.y > 19 && p.y < height - 9 &&
          (!mark || (altitude ? p.x < mark.x : p.y < mark.y))) mark = p;
        previous = p;
      }
      ctx.strokeStyle = horizon ? gold : '#829bc42f';
      ctx.lineWidth = horizon ? 1.4 : 1;
      ctx.stroke();
      if (!home && mark) text(name, mark.x, mark.y - 9, horizon ? gold : ink);
    }
    if (lo <= 0 && hi >= 0) arc(true, 0, left, right, '地平线');
    if (lo <= hi) {
      for (let i = Math.ceil(lo / step); i <= Math.floor(hi / step); i++) {
        const alt = i * step;
        if (i) arc(true, alt, left, right, +alt.toFixed(5) + '°');
        if (home && (grid || !i)) {
          const p = plot.point(pano ? 0 : 328, alt);
          if (pano) text(alt + '°', p.x - 16, p.y, i ? ink : gold);
          else if (i && alt < 90 && alt > min) text(alt + '°', p.x, p.y);
        }
      }
      for (let i = Math.ceil(left / azStep); i <= Math.floor(right / azStep); i++) {
        const az = i * azStep;
        arc(false, az, lo, hi, +((az + 360) % 360).toFixed(5) + '°');
      }
    }
    if (home) {
      for (let i = 0; i <= (pano ? 8 : 7); i++) {
        if (compact && pano && i % 2) continue;
        const a = i * pi / 4;
        const x = pano ? plot.point(i * 45, 0).x : cx - (plot.r + 13) * Math.sin(a);
        const y = pano ? cy - scale * pi / 2 - 13 : cy - (plot.r + 13) * Math.cos(a);
        text(cardinal[i % 8], x, y, '#dae7fc');
        if (pano) text(i * 45 + '°', x, plot.point(0, min).y + 13);
      }
      if (!pano && grid) text('天顶', cx, cy);
      const rim = plot.point(pano ? 0 : 180, 0);
      text('地平线', pano ? rim.x + 31 : cx, rim.y - 11, gold);
    }
    return ruler;
  }
  return {projection, frame, ray, unit, translate, horizontal, angle, format, drawGrid};
});
