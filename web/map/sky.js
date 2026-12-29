/* The sky and phase tabs share an observer and low-resolution textures. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports)
    module.exports = factory(require('./sky-projection.js'), require('./saturn.js'));
  else root.PlanetSky = factory(root.SkyProjection, root.SaturnDisc);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (P, Saturn) {
  'use strict';
  const rad = Math.PI / 180;
  const bodies = {
    sun: ['太阳', '#ffce76'], moon: ['月球', '#e3e8f4'], mercury: ['水星', '#bcb2a3'],
    venus: ['金星', '#ffe5b3'], mars: ['火星', '#f99c78'], jupiter: ['木星', '#ebc69c'],
    saturn: ['土星', '#e7d49e'], uranus: ['天王星', '#98d9de'], neptune: ['海王星', '#89acff'],
  };
  const names = Object.keys(bodies);
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const maxZoom = 1048576;
  const direction = row => P.ray(row.azimuth_deg, row.altitude_deg);
  const extent = id => id === 'saturn' ? Saturn.outer : 1;
  const angularSize = obj => obj.angular_diameter_arcsec >= 60
    ? (obj.angular_diameter_arcsec / 60).toFixed(2) + '′' : obj.angular_diameter_arcsec.toFixed(2) + '″';

  // Cached discs have zenith at the top. Undo the clockwise bearing of the
  // chosen pole only on the two strips and their magnified views.
  function miniRotation(obj, mode, projected) {
    if (mode === 'projection') return projected;
    if (mode === 'zenith' || !obj.north_angles_deg) return 0;
    return -obj.north_angles_deg[mode === 'north' ? 'celestial' : 'pole'] * rad;
  }

  // The interactive lens projects the texture, labels and Sun arrow directly
  // in this frame, equivalent to rotating the cached thumbnail on the canvas.
  function rotatedBasis({east, north, up}, angle) {
    const c = Math.cos(angle), s = Math.sin(angle);
    return {up, east: east.map((x, i) => c * x + s * north[i]),
      north: north.map((y, i) => c * y - s * east[i])};
  }

  // Project the Sun onto the local right/up plane and use the planet's
  // illuminated fraction for the component towards the observer.
  function lightVector(row, sun) {
    const da = (sun.azimuth_deg - row.azimuth_deg) * rad;
    const h = row.altitude_deg * rad, sh = sun.altitude_deg * rad;
    const x = Math.cos(sh) * Math.sin(da);
    const y = Math.cos(h) * Math.sin(sh) - Math.sin(h) * Math.cos(sh) * Math.cos(da);
    const z = 2 * row.illuminated - 1;
    const k = Math.sqrt(Math.max(0, 1 - z * z)) / (Math.hypot(x, y) || 1);
    return [x * k, y * k, z];
  }

  // Cassini PIA07782 uses planetocentric latitude. Intersect each sight
  // line with Jupiter's oblate surface and illuminate its outward normal.
  function paintJupiter(image, map, basis, sun, lit) {
    const {width, height, data} = image, radius = width / 2;
    const {east, north, up} = basis;
    const q = (71492 / 66854) ** 2 - 1; // NAIF pck00011, BODY599_RADII
    const a = 1 + q * up[2] ** 2;
    for (let j = 0; j < height; j++) {
      const y = (height / 2 - j - .5) / radius;
      for (let i = 0; i < width; i++) {
        const x = (i + .5 - radius) / radius;
        const d = x * east[2] + y * north[2];
        const r2 = x*x + y*y + q*d*d / a;
        if (r2 >= 1 + 1/radius) continue;
        const z = (Math.sqrt(Math.max(0, a * (1 - r2))) - q*d*up[2]) / a;
        const vx = x * east[0] + y * north[0] + z * up[0];
        const vy = x * east[1] + y * north[1] + z * up[1];
        const vz = d + z * up[2];
        const mu = (vx*sun[0] + vy*sun[1] + (1+q)*vz*sun[2]) / Math.sqrt(1 + q*(1+q)*vz*vz);
        const gain = lit ? 1.15 * Math.max(.07, Math.pow(Math.max(0, mu), .4)) : 1;

        // As on the other maps, place the reference meridian at the centre.
        // The cloud pattern is static and does not predict storm drift.
        const u = (.5 + Math.atan2(vy, vx) / (2 * Math.PI)) * map.width - .5;
        const v = clamp((.5 - Math.atan2(vz, Math.hypot(vx, vy)) / Math.PI) * map.height - .5, 0, map.height - 1);
        const col = (Math.floor(u) + map.width) % map.width, row = Math.floor(v);
        const dx = u - Math.floor(u), dy = v - row;
        const left = 4 * (row * map.width + col);
        const right = 4 * (row * map.width + (col + 1) % map.width);
        const stride = row + 1 === map.height ? 0 : 4 * map.width;
        const pixel = 4 * (j * width + i);
        for (let c = 0; c < 3; c++) {
          const top = map.data[left+c] * (1-dx) + map.data[right+c] * dx;
          const bottom = map.data[left+stride+c] * (1-dx) + map.data[right+stride+c] * dx;
          data[pixel+c] = (top * (1-dy) + bottom * dy) * gain;
        }
        data[pixel+3] = 255 * clamp((1 - r2) * radius / 2 + .5, 0, 1);
      }
    }
  }

  const isSunOrMoon = id => id === 'sun' || id === 'moon';

  // Keep the Sun and Moon larger than the planets even in a conjunction.
  // Only the extra size assigned to a small planet can give way to a neighbour.
  function iconRadius(item, visible, planetRadius) {
    const sunMoonRadius = 2 * planetRadius;
    if (isSunOrMoon(item.id)) return Math.max(item.actualRadius, sunMoonRadius);
    if (item.actualRadius >= planetRadius) return item.actualRadius;
    let radius = planetRadius;
    for (const other of visible) {
      if (other === item) continue;
      const space = Math.hypot(item.at.x - other.at.x, item.at.y - other.at.y) - .5;
      const reserved = isSunOrMoon(other.id) ? sunMoonRadius : space / 2;
      radius = Math.min(radius, space - Math.max(reserved, other.actualRadius));
    }
    return Math.max(1, radius, item.actualRadius);
  }

  // Move only the names when objects are close. The projected centres
  // and the two columns of phase thumbnails are independent of this layout.
  function arrange(items, plot) {
    const placed = [];
    for (const item of items) {
      const {x, y} = item.at;
      const w = 24, h = 12;
      let best = null;
      for (let d = h + 11 + item.radius; d < 330 + item.radius; d += 12) {
        for (let i = 0; i < 24; i++) {
          const a = (i % 2 ? 1 : -1) * Math.ceil(i / 2) * Math.PI / 12;
          const px = clamp(x + d * Math.sin(a), w + 2, plot.width - w - 2);
          const py = clamp(y + d * Math.cos(a), h + 2, plot.height - h - 2);
          if (placed.some(p => Math.abs(px-p.x) < w+p.w+3 && Math.abs(py-p.y) < h+p.h+3)) continue;
          if (py + h > plot.height - 29 && px - w < 118) continue;
          if (plot.horizon && ((px - w < 122 && py - h < 54) ||
              (py + h > plot.cy - 3 && py - h < plot.cy + 23))) continue;
          const overlaps = items.some(t => Math.hypot(Math.max(0, Math.abs(px - t.at.x) - w),
            Math.max(0, Math.abs(py - t.at.y) - h)) < t.radius + 7);
          const score = Math.hypot(px - x, py - y) + Math.abs(a) + (overlaps ? 240 : 0);
          if (!best || score < best.score) best = {x: px, y: py, w, h, score};
        }
        if (best && best.score < d + 10) break;
      }
      item.pos = best;
      if (best) placed.push(best);
    }
    return items;
  }

  function nearest(data, selected, below) {
    const v = direction(data[selected]);
    return names.filter(id => id !== selected && (below || data[id].altitude_deg >= 0))
      .map(id => ({id, angle: P.angle(v, direction(data[id]))})).sort((a,b) => a.angle - b.angle)[0];
  }

  function bindSkyHints($) {
    const hint = $('sky-hint'), tools = $('sky-tools');
    let timer;
    function hide() {
      clearTimeout(timer);
      hint.hidden = true;
    }
    function show(control, brief = false) {
      hide();
      hint.querySelector('strong').textContent = control.getAttribute('aria-label');
      hint.querySelector('span').textContent = control.getAttribute('aria-description');
      hint.hidden = false;
      const bounds = $('sky-view').getBoundingClientRect();
      const key = control.getBoundingClientRect();
      const left = key.left - bounds.left + (key.width - hint.offsetWidth) / 2;
      hint.style.left = clamp(left, 6, bounds.width - hint.offsetWidth - 6) + 'px';
      if (brief) timer = setTimeout(hide, 1600);
    }
    for (const control of tools.querySelectorAll('[aria-description]')) {
      control.addEventListener('pointerenter', e => {
        if (e.pointerType !== 'mouse') return;
        hide();
        timer = setTimeout(() => show(control), 220);
      });
      control.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') hide(); });
      control.addEventListener('pointerdown', hide);
      control.addEventListener('pointerup', e => { if (e.pointerType !== 'mouse') show(control, true); });
      control.addEventListener('focus', () => { if (control.matches(':focus-visible')) show(control); });
      control.addEventListener('blur', hide);
    }
    window.addEventListener('keydown', e => { if (e.key === 'Escape') hide(); });
    $('sky-view').addEventListener('pointerdown', hide);
    window.addEventListener('resize', hide);
    return hide;
  }

  function create({$, texture, phaseSettings, writeHash, showSkyCard}) {
    const panel = $('sky-view'), stage = $('sky-stage'), index = $('sky-index');
    const chart = $('sky-chart'), ctx = chart.getContext('2d');
    const sides = [$('sky-left'), $('sky-right')];
    const modes = $('sky-projection'), message = $('sky-status'), readout = $('sky-readout');
    const miniOrientation = $('sky-mini-orientation');
    const defaultOrientation = miniOrientation.value;
    const projection = () => modes.querySelector(':checked').value;
    const headings = $('sky-heading');
    let heading = 'east';
    const hideHint = bindSkyHints($);
    const target = $('sky-target'), zoomText = $('sky-zoom');
    const mobile = matchMedia('(max-width: 900px), (max-width: 950px) and (pointer: coarse)');
    const flags = {phases: true, mini: true, icons: false, below: true, grid: true};
    const items = new Map(), pointers = new Map();
    const inertial = {east: [1, 0, 0], north: [0, 1, 0], up: [0, 0, 1]};
    let selected = '', data, lastKey, frame, axes, focus = '', zoom = 1, tap;
    let offset = {x: 0, y: 0};
    let sideOrder = '', fallbackNote = '';
    const callout = $('sky-callout'), leader = $('sky-leader');
    const outer = $('sky-outer'), outerCanvas = outer.querySelector('canvas');
    let enlarged = '', enlargedData, enlargedMode, enlargedAngle, outerZoom = 1;

    function dismiss(restoreFocus = false) {
      if (!enlarged) return;
      const {thumb} = items.get(enlarged);
      thumb.setAttribute('aria-expanded', 'false');
      enlarged = '';
      enlargedData = null;
      callout.hidden = true;
      leader.setAttribute('hidden', '');
      showSkyCard(null);
      if (restoreFocus) thumb.focus({preventScroll: true});
    }

    function syncCallout() {
      if (!enlarged) return;
      if (!flags.mini || selected !== enlarged || !data) return dismiss();
      const {thumb, name, miniAngle} = items.get(enlarged);
      if (enlargedData === data[enlarged] && enlargedMode === miniOrientation.value && enlargedAngle === miniAngle) return;
      thumb.setAttribute('aria-expanded', 'true');
      callout.setAttribute('aria-label', name + '相位放大');
      callout.hidden = false;
      enlargedData = data[enlarged];
      enlargedMode = miniOrientation.value;
      enlargedAngle = miniAngle;
      outer.hidden = showSkyCard(enlarged, enlargedData, enlargedMode, enlargedAngle);
      if (!outer.hidden) {
        outer.querySelector('h3').textContent = name;
        outer.querySelector('.sky-lit').textContent = (enlargedData.illuminated * 100).toFixed(1) + '%';
        outerCanvas.setAttribute('aria-label', name + '相位');
      }
    }

    function toggleCallout(id) {
      const open = id !== enlarged;
      dismiss();
      if (open && id !== 'sun') enlarged = id;
      outerZoom = 1;
      // Selecting a thumbnail must not change the sky scale or pan the chart.
      if (focus) focus = '';
      choose(id);
    }
    $('sky-dismiss').addEventListener('click', () => dismiss(true));
    panel.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !e.defaultPrevented && enlarged) {
        e.preventDefault();
        dismiss(true);
      }
    });
    for (const button of outer.querySelectorAll('button')) {
      button.addEventListener('click', () => {
        const factor = Number(button.dataset.factor);
        outerZoom = factor ? clamp(outerZoom * factor, .5, 6) : 1;
        schedule();
      });
    }

    // Keep the lens beside its source thumbnail. Its second tether follows
    // the true projected position as the user moves or reprojects the sky.
    function placeCallout(width, height) {
      if (!enlarged) return;
      const item = items.get(enlarged);
      const left = item.thumb.parentElement === sides[0];
      const dir = left ? 1 : -1;
      const base = $('sky-field').getBoundingClientRect();
      const icon = item.mini.getBoundingClientRect();
      const source = item.thumb.getBoundingClientRect();
      const sx = (source.height <= 36 ? (left ? source.right : source.left)
        : (left ? icon.right : icon.left) + dir * 4) - base.left;
      const sy = icon.top + icon.height / 2 - base.top;
      const start = stage.getBoundingClientRect().left - base.left;
      const gap = Math.min(42, Math.max(4, width * .045));
      const w = Math.min(365, width - gap * 2, Math.max(300, width * .32));
      let h = Math.min(306, Math.round(w * .86), height - 14);
      let x = Math.round(start + (left ? gap : width - gap - w));
      const px = start + item.at.x, py = item.at.y;
      const visible = !item.at.excluded && item.at.x >= 0 && item.at.x <= width && py >= 0 && py <= height;
      if (visible && px > x - 26 && px < x + w + 26) {
        if (Math.max(py, height - py) < 225 && width >= 2 * w + gap) {
          x = Math.round(left ? Math.min(px + 55, start + width - w - 5) : Math.max(px - w - 55, start + 5));
        } else {
          h = Math.min(h, Math.max(160, Math.max(py, height - py) - 45));
        }
      }
      let y = clamp(sy - h / 2, 7, height - h - 7);
      if (visible && px > x - 26 && px < x + w + 26 && py > y - 28 && py < y + h + 28) {
        if (py >= height / 2 && py >= h + 36) y = Math.max(7, py - h - 52);
        else if (py + h + 36 < height) y = Math.min(height - h - 7, py + 52);
      }
      y = Math.round(y);
      Object.assign(callout.style, {left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px',
        transformOrigin: (sx - x) + 'px ' + (sy - y) + 'px'});
      const near = left ? x : x + w, gy = clamp(sy + 22, y + 22, y + h - 22);
      const mid = (sx + near) / 2;
      leader.removeAttribute('hidden');
      leader.children[0].setAttribute('d', `M${sx} ${sy} C${mid} ${sy} ${mid} ${gy} ${near} ${gy}`);
      // When the body is outside the viewport, keep only the thumbnail tether.
      const connect = visible && !(px >= x && px <= x + w && py >= y && py <= y + h);
      const vertical = px > x && px < x + w;
      const ax = vertical ? x + w / 2 : px > x ? x + w : x;
      const ay = vertical ? (py > y ? y + h : y) : y + h / 2;
      const mx = (ax + px) / 2, my = (ay + py) / 2;
      leader.children[1].setAttribute('d', !connect ? '' : vertical
        ? `M${ax} ${ay} C${ax} ${my} ${px} ${my} ${px} ${py}`
        : `M${ax} ${ay} C${mx} ${ay} ${mx} ${py} ${px} ${py}`);
      const dot = leader.children[2];
      dot.setAttribute('cx', px);
      dot.setAttribute('cy', py);
      dot.style.display = connect ? '' : 'none';
      if (!outer.hidden) {
        const canvas = outerCanvas, ctx = canvas.getContext('2d');
        const half = canvas.width / 2;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        paintBody(item, ctx, half, half, half * .94 * outerZoom, true, item.miniAngle);
        outer.querySelector('output').value = outerZoom.toFixed(2) + '×';
      }
    }

    function mount() {
      if (panel.hidden) return;
      (mobile.matches ? panel : $('map-left')).append(index);
      schedule();
    }
    mobile.addEventListener('change', mount);
    if (window.ResizeObserver) new ResizeObserver(schedule).observe(stage);
    else window.addEventListener('resize', schedule);

    function facing(id) {
      const az = data[id].azimuth_deg;
      if (az === 0 || az === 180 || az === 360) return heading;
      return az < 180 ? 'east' : 'west';
    }

    function choose(id, center = false) {
      if (!data) return;
      selected = id;
      if (!id) focus = '';
      const horizon = !axes && projection() === 'horizon';
      if (id && !focus && (center || horizon)) {
        const {azimuth_deg: az, altitude_deg: alt} = data[id];
        if (horizon && facing(id) !== heading) {
          setHeading(facing(id));
          reset();
        }
        const {width, height} = stage.getBoundingClientRect();
        const plot = plotFor(width, height);
        const at = plot.point(az, alt);
        // A selected body can be farther below the horizon than the initial strip.
        if ((horizon && (at.excluded || at.x < 0 || at.x > width || at.y < 0)) ||
            (center && (zoom > 1 || offset.x || offset.y)))
          offset = P.translate(plot, at, {x: width/2, y: height/2}, zoom);
      }
      list();
      writeHash();
      schedule();
    }

    function makeItems() {
      for (const [id, [name, color]] of Object.entries(bodies)) {
        const marker = document.createElement('button');
        marker.type = 'button';
        marker.className = 'sky-body';
        marker.dataset.skyBody = id;
        marker.textContent = name;
        marker.style.setProperty('--body-color', color);
        const thumb = document.createElement('button');
        thumb.type = 'button';
        thumb.className = 'sky-thumb';
        thumb.dataset.skyThumb = id;
        thumb.setAttribute('aria-label', id === 'sun' ? '选择太阳' : name + '微缩相位');
        if (id !== 'sun') {
          thumb.setAttribute('aria-expanded', 'false');
          thumb.setAttribute('aria-controls', 'sky-callout');
        }
        thumb.style.setProperty('--body-color', color);
        const mini = document.createElement('canvas');
        mini.className = 'sky-mini';
        mini.width = mini.height = 112;
        mini.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span');
        label.textContent = name;
        thumb.append(mini, label);
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'sky-row';
        row.dataset.skyRow = id;
        row.style.setProperty('--body-color', color);
        row.innerHTML = '<span>' + name + '</span><span></span><span></span>';
        marker.hidden = row.hidden = true;
        marker.addEventListener('click', () => choose(id));
        thumb.addEventListener('click', () => toggleCallout(id));
        row.addEventListener('click', () => choose(id, true));
        $('sky-markers').append(marker);
        $('sky-list').append(row);
        const option = new Option(name, id);
        target.add(option);
        items.set(id, {id, name, color, marker, thumb, mini, row, option});
      }
    }

    function params(common) {
      const query = new URLSearchParams(common);
      query.set('sky', '1');
      query.set('projection', projection());
      if (projection() === 'horizon') query.set('heading', heading);
      query.set('mini-orientation', miniOrientation.value);
      if (selected) query.set('target', selected);
      if (focus) query.set('focus', focus);
      for (const [key, value] of Object.entries(flags)) query.set(key, value ? '1' : '0');
      return query;
    }

    function show(active, query) {
      panel.hidden = !active;
      if (!active) {
        dismiss();
        hideHint();
        pointers.clear();
        tap = null;
        if (index.parentElement !== panel) panel.append(index);
        return;
      }
      if (!items.size) makeItems();
      // Entering from the phase tab starts a full panorama. Only an explicit
      // sky link can restore a different projection or a focused view.
      resetCamera();
      const requested = query?.get('projection');
      const mode = Array.from(modes.querySelectorAll('input')).find(input => input.value === requested);
      (mode || modes.querySelector('input[value=panorama]')).checked = true;
      selected = '';
      if (query) {
        heading = query.get('heading') === 'west' ? 'west' : 'east';
        miniOrientation.value = query.get('mini-orientation');
        if (!miniOrientation.value) miniOrientation.value = defaultOrientation;
        selected = names.includes(query.get('target')) ? query.get('target') : '';
        focus = selected && ['body', 'pair'].includes(query.get('focus')) ? query.get('focus') : '';
        for (const key in flags) if (query.has(key)) flags[key] = query.get(key) === '1';
      }
      for (const key in flags) $('sky-' + key).setAttribute('aria-pressed', String(flags[key]));
      setHeading(heading);
      syncOrientation();
      mount();
    }

    function syncOrientation() {
      miniOrientation.disabled = !flags.mini;
      miniOrientation.setAttribute('aria-description', '左右两侧 · ' + miniOrientation.selectedOptions[0].textContent);
    }
    miniOrientation.addEventListener('change', () => {
      hideHint();
      syncOrientation();
      writeHash();
      schedule();
    });

    function resetCamera() {
      zoom = 1;
      axes = null;
      offset = {x: 0, y: 0};
      focus = '';
    }
    function reset() {
      resetCamera();
      if (data) list();
      schedule();
    }
    for (const key in flags) {
      const button = $('sky-' + key);
      button.addEventListener('click', () => {
        flags[key] = !flags[key];
        button.setAttribute('aria-pressed', String(flags[key]));
        if (key === 'mini') syncOrientation();
        if (key === 'below') reset();
        if (data) list();
        writeHash();
        schedule();
      });
    }
    function setHeading(value) {
      heading = value;
      headings.hidden = projection() !== 'horizon';
      for (const button of headings.children)
        button.setAttribute('aria-pressed', String(button.dataset.heading === heading));
    }
    for (const button of headings.children) button.addEventListener('click', () => {
      if (heading === button.dataset.heading && !axes) return;
      dismiss();
      setHeading(button.dataset.heading);
      if (selected && data && facing(selected) !== heading) selected = '';
      reset();
      writeHash();
    });
    modes.addEventListener('change', () => {
      setHeading(heading);
      if (!focus || projection() === 'horizon') reset();
      writeHash();
      schedule();
    });
    target.addEventListener('change', () => choose(target.value, true));
    $('sky-reset').addEventListener('click', () => { dismiss(); reset(); writeHash(); });
    function inspect(mode) {
      if (!data || !selected) return;
      dismiss();
      focus = mode;
      if (mode === 'body') {
        flags.phases = true;
        $('sky-phases').setAttribute('aria-pressed', 'true');
      }
      list();
      writeHash();
      schedule();
    }
    $('sky-focus').addEventListener('click', () => inspect('body'));
    $('sky-pair').addEventListener('click', () => inspect('pair'));

    function thumbnailDots(count, x) {
      return Array.from({length: count}, (_, i) => {
        const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        dot.setAttribute('cx', x);
        dot.setAttribute('cy', 12 + (2 * i + 1 - count) * 2.25);
        dot.setAttribute('r', 1.45);
        return dot;
      });
    }

    function placeThumbnails(ids) {
      // Keep targets in a stable order while the chart is panned or zoomed.
      // Rebalance only when the horizon filter changes the target list.
      const order = ids.join(',');
      if (order !== sideOrder) {
        const split = Math.ceil(ids.length / 2);
        const buttons = ids.map(id => items.get(id).thumb);
        sides[0].replaceChildren(...buttons.slice(0, split));
        sides[1].replaceChildren(...buttons.slice(split));
        $('sky-mini').querySelector('g').replaceChildren(
          ...thumbnailDots(split, 2.6), ...thumbnailDots(ids.length - split, 21.4));
        sideOrder = order;
      }
      for (const side of sides) side.hidden = !flags.mini || !side.childElementCount;
    }

    function list() {
      const visible = names.filter(key => data[key].altitude_deg >= 0);
      placeThumbnails(flags.below ? names : visible);
      $('sky-count').textContent = '地平线上 ' + visible.length + ' / ' + names.length;
      const note = projection() === 'horizon' && !axes
        ? (heading === 'west' ? '朝西，左南右北。' : '朝东，左北右南。') + '金线标出地平线。'
        : flags.icons ? '图标中心标出实际位置，大小仅作示意。' : '十字标出实际位置，盘面按视直径绘制。';
      $('sky-note').textContent = note +
        '拖动平移，滚轮或双指缩放。高度未计折射。' + fallbackNote;
      if (selected && !flags.below && !visible.includes(selected)) {
        selected = focus = '';
        writeHash();
      }
      const near = selected && nearest(data, selected, flags.below);
      if (focus === 'pair' && !near) {
        focus = '';
        writeHash();
      }
      target.value = selected;
      target.disabled = !flags.below && !visible.length;
      $('sky-focus').disabled = !selected;
      $('sky-pair').disabled = !near;
      $('sky-pair').setAttribute('aria-pressed', String(focus === 'pair'));
      $('sky-focus').setAttribute('aria-pressed', String(focus === 'body'));
      for (const {id, name, marker, thumb, row, option} of items.values()) {
        const obj = data[id], down = obj.altitude_deg < 0;
        const alt = obj.altitude_deg.toFixed(1) + '°', az = obj.azimuth_deg.toFixed(1) + '°';
        row.hidden = false;
        option.disabled = row.disabled = !flags.below && down;
        row.classList.toggle('sky-down', down);
        row.children[1].textContent = alt;
        row.children[2].textContent = az;
        marker.title = row.title = name + ' · 高度 ' + alt + ' · 方位角 ' + az + ' · 视直径 ' + angularSize(obj);
        thumb.title = (id === 'sun' ? '' : '放大相位 · ') + marker.title +
          (id === 'sun' ? '' : ' · 照亮 ' + (obj.illuminated * 100).toFixed(1) + '%');
        for (const node of [row, marker, thumb]) node.setAttribute('aria-pressed', String(selected === id));
      }
      const obj = data[selected];
      readout.textContent = target.disabled ? '当前没有天体位于地平线上方' : !selected ? '' :
        [bodies[selected][0], '视直径 ' + angularSize(obj), '高度 ' + obj.altitude_deg.toFixed(2) + '°',
          '方位角 ' + obj.azimuth_deg.toFixed(2) + '°', selected !== 'sun' && '照亮 ' + (obj.illuminated * 100).toFixed(1) + '%',
          obj.ring && '环面倾角 ' + obj.ring.opening_deg.toFixed(2) + '°',
          near && '距' + bodies[near.id][0] + ' ' + P.format(near.angle / rad), obj.altitude_deg < 0 && '地平线下']
          .filter(Boolean).join('　');
    }

    function plotFor(width, height) {
      return P.projection(projection(), flags.below, width, height, zoom, axes, offset, heading);
    }
    function fit(width, height) {
      if (!focus || !data || !selected) return;
      const obj = data[selected];
      let center = direction(obj);
      const diameter = id => data[id].angular_diameter_arcsec * rad / 3600 * extent(id);
      let size = diameter(selected);
      const near = focus === 'pair' && nearest(data, selected, flags.below);
      if (near) {
        const second = direction(data[near.id]);
        center = P.unit(center.map((x, i) => x + second[i]));
        size = near.angle + Math.max(size, diameter(near.id));
      }
      const view = P.horizontal(center);
      axes = P.frame(view.az, view.alt);
      offset = {x: 0, y: 0};
      zoom = clamp(.64 * Math.min(width, height) / (plotFor(width, height).base * size), 1, maxZoom);
    }

    function invalidateTexture(id) {
      const item = items.get(id);
      if (!item?.texture) return;
      item.painted = null;
      if (item.unlit) item.unlit.painted = null;
      item.miniSource = null;
      schedule();
    }

    function disc(item, obj, span, lit) {
      const {id, color} = item;
      const size = span < 80 ? 144 : span < 280 ? 384 : (obj.ring || id === 'jupiter' ? 1024 : 640);
      const cache = lit ? item : (item.unlit ||= {});
      if (cache.painted === obj && cache.canvas.width >= size) return cache.canvas;
      const surface = cache.canvas ||= document.createElement('canvas');
      surface.width = surface.height = size;
      cache.painted = obj;
      const context = surface.getContext('2d');
      const image = context.createImageData(size, size);
      const light = obj.sun || lightVector(obj, data.sun);
      if (obj.ring) Saturn.paint(image, obj.ring, light, lit, item.texture);
      else if (id === 'jupiter' && item.texture)
        paintJupiter(image, item.texture, obj.horizon_basis, light, lit);
      else {
        const rgb = color.slice(1).match(/../g).map(s => parseInt(s, 16));
        PlanetObservation.paint(image, {
          planet: id, basis: obj.horizon_basis || inertial, sun: light,
          surface: item.texture || {width: 1, height: 1, data: [...rgb, 255]},
          cx: size / 2, cy: size / 2, radius: size / 2, brightness: 1.15, darkside: .07,
          ...phaseSettings(id, item.texture, light),
        });
        if (obj.horizon_basis && !item.texture && !item.loading) {
          item.loading = true;
          texture(id).then(pixels => {
            item.loading = false;
            if (!pixels) return;
            item.texture = pixels;
            invalidateTexture(id);
          });
        }
      }
      context.putImageData(image, 0, 0);
      return surface;
    }

    // The disc already has local zenith up. The projection places its centre
    // on the chart, while only an explicit thumbnail setting rotates the disc.
    function paintBody(item, context, x, y, radius, lit, rotation = 0) {
      const {id, color} = item;
      const span = radius * 2;
      context.save();
      context.translate(x, y);
      if ((lit && id !== 'sun' || id === 'saturn' || id === 'jupiter') && span >= 1) {
        context.rotate(rotation);
        context.imageSmoothingQuality = 'high';
        context.drawImage(disc(item, data[id], span, lit), -radius, -radius, span, span);
      } else {
        context.fillStyle = color;
        const r = radius / extent(id);
        if (id === 'sun' && r > 2) {
          const gradient = context.createRadialGradient(0, 0, 0, 0, 0, r);
          gradient.addColorStop(0, '#fffbe1');
          gradient.addColorStop(.8, '#ffe09b');
          gradient.addColorStop(1, '#ffb54f');
          context.fillStyle = gradient;
        }
        context.beginPath();
        context.arc(0, 0, r, 0, 2 * Math.PI);
        context.fill();
      }
      context.restore();
    }

    function thumbnail(item) {
      const {mini, at, id} = item;
      const angle = miniRotation(data[id], miniOrientation.value, at.rotation);
      if (item.miniSource === data[id] && item.miniAngle === angle) return;
      const layer = mini.getContext('2d');
      layer.clearRect(0, 0, mini.width, mini.height);
      const half = mini.width / 2;
      paintBody(item, layer, half, half, half - 2, true, angle);
      item.miniSource = data[id];
      item.miniAngle = angle;
    }

    function draw() {
      frame = 0;
      if (panel.hidden) return;
      const {width, height} = stage.getBoundingClientRect();
      if (!width || !height) return;
      fit(width, height);
      const dpr = Math.min(devicePixelRatio || 1, 2);
      const w = Math.round(width * dpr), h = Math.round(height * dpr);
      if (chart.width !== w || chart.height !== h) { chart.width = w; chart.height = h; }
      ctx.setTransform(w / width, 0, 0, h / height, 0, 0);
      const plot = plotFor(width, height);
      const scale = P.drawGrid(ctx, plot, flags.grid);
      $('sky-scale').textContent = scale.label;
      $('sky-scale').style.width = scale.length + 'px';
      zoomText.value = +zoom.toFixed(zoom < 10 ? 2 : 0) + '×';
      $('sky-out').disabled = zoom <= 1;
      $('sky-in').disabled = zoom >= maxZoom;
      if (!data) return;
      const visible = [];
      // CSS pixels, including Saturn's rings. Zoomed discs keep their true size.
      const planetRadius = flags.icons ? (plot.compact || height < 270 ? 1.5 : 2) : 0;
      for (const item of items.values()) {
        const {marker, id} = item, obj = data[id];
        const at = item.at = plot.point(obj.azimuth_deg, obj.altitude_deg);
        const diameter = plot.diameter(obj.angular_diameter_arcsec);
        item.actualRadius = diameter * extent(id) / 2;
        item.radius = item.actualRadius;
        marker.dataset.diameter = diameter.toFixed(6);
        marker.dataset.x = at.x.toFixed(4);
        marker.dataset.y = at.y.toFixed(4);
        marker.hidden = true;
        if (obj.altitude_deg < 0 && !flags.below) continue;
        if (flags.mini) thumbnail(item);
        if (at.excluded) continue;
        const r = Math.max(isSunOrMoon(id) ? 2 * planetRadius : planetRadius, item.actualRadius);
        if (at.x < -r || at.x > width + r || at.y < -r || at.y > height + r) continue;
        visible.push(item);
      }
      if (flags.icons) for (const item of visible) item.radius = iconRadius(item, visible, planetRadius);
      const anchors = visible.filter(t => t.at.x >= 0 && t.at.y >= 0 && t.at.x <= width && t.at.y <= height &&
        t.radius < Math.min(width, height) * .46);
      for (const {at, pos, color, marker, radius, actualRadius, id} of arrange(anchors, plot)) {
        if (!pos) continue;
        marker.style.left = pos.x + 'px';
        marker.style.top = pos.y + 'px';
        marker.hidden = false;
        const d = Math.hypot(pos.x - at.x, pos.y - at.y) || 1;
        ctx.strokeStyle = color + (id === selected ? 'ed' : 'a3');
        ctx.lineWidth = 1;
        ctx.beginPath();
        const limb = radius > actualRadius ? radius + 1.5 : radius / extent(id);
        ctx.moveTo(at.x + (pos.x - at.x) * limb/d, at.y + (pos.y - at.y) * limb/d);
        ctx.lineTo(pos.x, pos.y);
        ctx.stroke();
        if (!flags.icons && radius < 3) {
          // An open reticle locates a subpixel body without enlarging its disc.
          ctx.beginPath();
          for (let i = 0; i < 4; i++) {
            const a = i * Math.PI / 2, x = Math.cos(a), y = Math.sin(a);
            ctx.moveTo(at.x + 3*x, at.y + 3*y);
            ctx.lineTo(at.x + 6*x, at.y + 6*y);
          }
          ctx.stroke();
        }
      }
      visible.sort((a,b) => data[b.id].distance_km - data[a.id].distance_km);
      for (const item of visible) {
        const icon = item.radius > item.actualRadius;
        paintBody(item, ctx, item.at.x, item.at.y, item.radius, icon || flags.phases);
      }
      syncCallout();
      placeCallout(width, height);
    }

    function schedule() {
      if (!panel.hidden && !frame) frame = requestAnimationFrame(draw);
    }

    function move(from, to, factor) {
      const {width, height} = stage.getBoundingClientRect();
      const before = plotFor(width, height);
      if (!from) from = to = {x: width / 2,
        y: before.horizon && before.cy > 0 && before.cy < height ? before.cy : height / 2};
      zoom = clamp(zoom * factor, 1, maxZoom);
      offset = P.translate(before, from, to, zoom);
      if (focus) { focus = ''; list(); writeHash(); }
      if (zoom === 1 && factor < 1) reset();
      schedule();
    }
    $('sky-in').addEventListener('click', () => move(null, null, 2));
    $('sky-out').addEventListener('click', () => move(null, null, .5));
    function position(e) {
      const r = stage.getBoundingClientRect();
      return {x: e.clientX - r.left, y: e.clientY - r.top};
    }
    function gesture() {
      const [a, b] = pointers.values();
      return b ? {x: (a.x + b.x)/2, y: (a.y + b.y)/2,
        span: Math.max(4, Math.hypot(a.x - b.x, a.y - b.y))} : a;
    }
    stage.addEventListener('wheel', e => {
      if (!e.deltaY) return;
      e.preventDefault();
      const p = position(e), dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 300 : 1);
      move(p, p, Math.exp(-clamp(dy, -500, 500) * .003));
    }, {passive: false});
    stage.addEventListener('dblclick', e => {
      const p = position(e);
      move(p, p, 2);
    });
    stage.addEventListener('pointerdown', e => {
      if (e.button || pointers.size >= 2) return;
      stage.focus({preventScroll: true});
      stage.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, position(e));
      tap = pointers.size === 1 ? {...position(e), id: e.target.closest('[data-sky-body]')?.dataset.skyBody} : null;
    });
    stage.addEventListener('pointermove', e => {
      if (!pointers.has(e.pointerId)) return;
      const p = position(e);
      if (tap && Math.hypot(p.x - tap.x, p.y - tap.y) < 4) return;
      tap = null;
      const a = gesture();
      pointers.set(e.pointerId, p);
      const b = gesture();
      move(a, b, a.span ? b.span / a.span : 1);
    });
    stage.addEventListener('pointerup', e => {
      if (tap && data && pointers.has(e.pointerId)) {
        let id = tap.id, closest = Infinity;
        if (!id) for (const item of items.values()) {
          if (!item.at || item.at.excluded || data[item.id].altitude_deg < 0 && !flags.below) continue;
          const distance = Math.hypot(item.at.x - tap.x, item.at.y - tap.y);
          if (distance < closest && distance < Math.max(12, item.radius)) {
            closest = distance;
            id = item.id;
          }
        }
        choose(id || '');
      }
      tap = null;
    });
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'])
      stage.addEventListener(event, e => pointers.delete(e.pointerId));
    stage.addEventListener('keydown', e => {
      if (e.altKey || e.metaKey || e.ctrlKey) return;
      const delta = {ArrowLeft: [42,0], ArrowRight: [-42,0], ArrowDown: [0,-42], ArrowUp: [0,42]}[e.key];
      if (delta) {
        const a = {x: stage.clientWidth / 2, y: stage.clientHeight / 2};
        move(a, {x: a.x + delta[0], y: a.y + delta[1]}, 1);
      } else if (e.key === 'Home') $('sky-reset').click();
      else if (e.key === 'Escape') choose('');
      else if (e.key === '+' || e.key === '=') move(null, null, 2);
      else if (e.key === '-') move(null, null, .5);
      else return;
      e.preventDefault();
    });

    function clear(status) {
      dismiss();
      data = null;
      target.disabled = $('sky-focus').disabled = $('sky-pair').disabled = true;
      placeThumbnails([]);
      message.textContent = status;
      readout.textContent = $('sky-count').textContent = $('sky-note').textContent = '';
      for (const {marker, row} of items.values()) marker.hidden = row.hidden = true;
      schedule();
    }

    async function refresh(query, error, signal) {
      if (error) return clear('等待有效的观测信息');
      const key = query.toString();
      if (data && lastKey === key) {
        message.textContent = '';
        list();
        schedule();
        return data;
      }
      message.textContent = '计算天体位置…';
      try {
        const response = await fetch('/api/sky?' + key, {signal});
        const result = await response.json();
        if (signal.aborted) return;
        if (!response.ok) throw new Error(result.error || '无法获取天体位置');
        data = result.bodies;
        for (const [id, url] of Object.entries(result.textures || {})) {
          const item = items.get(id);
          if (!item || item.texture || item.loading) continue;
          item.loading = true;
          texture(id, url).then(pixels => {
            item.loading = false;
            if (pixels) {
              item.texture = pixels;
              invalidateTexture(id);
            }
          });
        }
        lastKey = key;
        message.textContent = '';
        const fallback = result.fallback.map(id => bodies[id][0]).join('、');
        fallbackNote = fallback ? fallback + '采用内置星历。' : '';
        list();
        schedule();
        return data;
      } catch (err) {
        if (!signal.aborted) clear(err.message);
      }
    }

    return {show, params, refresh, invalidateTexture, cached: query => lastKey === query.toString() ? data : null};
  }
  return {create, projection: P.projection, miniRotation, rotatedBasis, lightVector, paintJupiter, iconRadius, arrange, nearest};
});
