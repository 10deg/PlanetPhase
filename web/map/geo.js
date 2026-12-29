/* Pure projection maths shared by the browser page and the Node tests.
 *
 * No DOM, no fetch, no globals beyond the UMD export.  The map has four
 * projections and every label, graticule point, marker and pointer inverse
 * goes through these functions, so they are the one part of the page that can
 * be tested without a browser.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PlanetGeo = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const TILE_SIZE = 512;
  const MARS_RADIUS_KM = 3396.19;
  const MERCATOR_LIMIT = 85.05112878;
  const TWO_PI = Math.PI * 2;
  const DEG = Math.PI / 180;

  function clamp(value, low, high) {
    return Math.min(high, Math.max(low, value));
  }

  function wrapLon(lon) {
    const value = ((Number(lon) + 180) % 360 + 360) % 360 - 180;
    return value === -180 ? -180 : value;
  }

  function wrapLat(lat, limit) {
    const edge = limit === undefined ? 90 : limit;
    const period = edge * 2;
    let value = ((Number(lat) + edge) % period + period) % period - edge;
    if (value <= -edge) value = -edge;
    return value;
  }

  function mercatorY(lat) {
    const value = clamp(Number(lat), -MERCATOR_LIMIT, MERCATOR_LIMIT) * DEG;
    return Math.log(Math.tan(Math.PI * 0.25 + value * 0.5));
  }

  function mercatorLat(y) {
    return (2 * Math.atan(Math.exp(clamp(y, -Math.PI, Math.PI))) - Math.PI * 0.5) / DEG;
  }

  function worldWidth(view) {
    const tile = view.tileSize || TILE_SIZE;
    return tile * 2 * Math.pow(2, Number(view.zoom) || 0);
  }

  function mapBounds(view) {
    const width = worldWidth(view);
    const left = (view.width - width) / 2;
    const top = view.projection === 'mercator'
      ? view.height / 2 + (mercatorY(view.centerLat) - Math.PI) * width / TWO_PI
      : view.height / 2 + (view.centerLat - 90) * width / 360;
    return { left, top, width, height: view.projection === 'mercator' ? width : width / 2 };
  }

  const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
  const cross = (a, b) => [
    a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0],
  ];

  /** World vectors for the view centre, screen right and screen up. */
  function globeBasis(lon, lat, roll = 0) {
    const lo = Number(lon) * DEG;
    const la = Number(lat) * DEG;
    const cl = Math.cos(la);
    const up = [cl * Math.cos(lo), cl * Math.sin(lo), Math.sin(la)];
    const east = [-Math.sin(lo), Math.cos(lo), 0];
    const north = cross(up, east);
    if (!roll) return { up, east, north };
    const c = Math.cos(roll * DEG), s = Math.sin(roll * DEG);
    const right = east.map((v, i) => c * v + s * north[i]);
    return { up, east: right, north: cross(up, right) };
  }

  function globeRadius(view) {
    const globe = view.globe || {};
    return Math.min(view.width, view.height) * (view.radiusFraction || .42) * (Number(globe.zoom) || 1);
  }

  function isDisk(view) {
    return view.projection === 'globe' || view.projection === 'observe';
  }

  // A frame can project thousands of labels and outline vertices.
  let lastGlobe;
  function diskBasis(view) {
    if (view.projection === 'observe') return view.observationBasis;
    const {lon, lat, roll = 0} = view.globe || {};
    if (!lastGlobe || lastGlobe.lon !== lon || lastGlobe.lat !== lat || lastGlobe.roll !== roll) {
      lastGlobe = {lon, lat, roll, basis: globeBasis(lon, lat, roll)};
    }
    return lastGlobe.basis;
  }

  function diskCenter(view) {
    return view.diskCenter || { x: view.width / 2, y: view.height / 2 };
  }

  // Lift the pointer onto the visible hemisphere. Only a drag can continue
  // outside the disc; picking and coordinate readout still reject empty space.
  function diskVector(view, x, y, drag = false) {
    const basis = diskBasis(view);
    const center = diskCenter(view);
    const radius = globeRadius(view);
    if (!basis || radius <= 0) return null;
    let dx = (x - center.x) / radius, dy = (center.y - y) / radius;
    const r2 = dx * dx + dy * dy;
    if (r2 > 1) {
      if (!drag) return null;
      const length = Math.sqrt(r2);
      dx /= length;
      dy /= length;
    }
    const dz = Math.sqrt(Math.max(0, 1 - r2));
    return basis.up.map((v, i) => basis.east[i] * dx + basis.north[i] * dy + v * dz);
  }

  // Rotate the full camera frame along the shortest arc. Keeping its right
  // vector prevents north-up snapping when the centre crosses a pole.
  function rotateFrame(view, from, to, fraction = 1) {
    const basis = diskBasis(view);
    let axis = cross(from, to);
    const length = Math.hypot(...axis), cosine = dot(from, to);
    if (length < 1e-12) {
      if (cosine >= 0) return {...view.globe};
      // At opposite limbs the path through the disc centre is well defined.
      axis = Math.abs(dot(from, basis.up)) < .5 ? cross(from, basis.up) : basis.north;
    }
    const norm = Math.hypot(...axis);
    axis = axis.map(v => v / norm);
    const angle = fraction * Math.atan2(length, cosine);
    const c = Math.cos(angle), s = Math.sin(angle);
    function rotate(v) {
      const tangent = cross(axis, v);
      const axial = (1 - c) * dot(axis, v);
      return v.map((value, i) => c * value + s * tangent[i] + axial * axis[i]);
    }
    const [x, y, z] = rotate(basis.up);
    const right = rotate(basis.east);
    const horizontal = Math.hypot(x, y);
    const lon = horizontal < 1e-12 ? view.globe.lon : wrapLon(Math.atan2(y, x) / DEG);
    const lat = Math.atan2(z, horizontal) / DEG;
    const local = globeBasis(lon, lat);
    const roll = Math.atan2(dot(right, local.north), dot(right, local.east)) / DEG;
    return {lon, lat, roll, zoom: view.globe.zoom};
  }

  function dragGlobe(view, start, end) {
    if (view.northUp) {
      // LunarMap maps a drag of one radius to a quarter turn, including
      // drags that start outside the limb. Neither axis rolls the camera.
      const degrees = 90 / Math.max(1, globeRadius(view));
      const {lon, lat, zoom} = view.globe;
      return {lon: wrapLon(lon - (end.x - start.x) * degrees),
        lat: clamp(lat + (end.y - start.y) * degrees, -89, 89), roll: 0, zoom};
    }
    // Inverse camera rotation puts the grabbed ground point under the pointer.
    return rotateFrame(view, diskVector(view, end.x, end.y, true),
      diskVector(view, start.x, start.y, true));
  }

  function centreGlobe(view, lon, lat, fraction = 1) {
    if (view.northUp) {
      const from = view.globe;
      return {lon: wrapLon(from.lon + wrapLon(lon - from.lon) * fraction),
        lat: from.lat + (lat - from.lat) * fraction, roll: 0, zoom: from.zoom};
    }
    return rotateFrame(view, diskBasis(view).up, globeBasis(lon, lat).up, fraction);
  }

  /** Project a lon/lat into screen pixels. */
  function project(view, lon, lat, margin) {
    const pad = margin === undefined ? 0 : Number(margin);
    if (isDisk(view)) {
      const basis = diskBasis(view);
      if (!basis) return { visible: false, depth: -1 };
      const center = diskCenter(view);
      const lo = Number(lon) * DEG;
      const la = Number(lat) * DEG;
      const cl = Math.cos(la);
      const v = [cl * Math.cos(lo), cl * Math.sin(lo), Math.sin(la)];
      const depth = v[0] * basis.up[0] + v[1] * basis.up[1] + v[2] * basis.up[2];
      const radius = globeRadius(view);
      const x = center.x + radius *
        (v[0] * basis.east[0] + v[1] * basis.east[1] + v[2] * basis.east[2]);
      const y = center.y - radius *
        (v[0] * basis.north[0] + v[1] * basis.north[1] + v[2] * basis.north[2]);
      const visible = depth > 0.02 &&
        x >= -pad && x <= view.width + pad && y >= -pad && y <= view.height + pad;
      return { x, y, visible, depth, radius };
    }
    const width = worldWidth(view);
    const dx = wrapLon(Number(lon) - Number(view.centerLon));
    let x;
    let y;
    if (view.projection === 'mercator') {
      const pxPerRad = width / TWO_PI;
      x = view.width / 2 + dx / 360 * width;
      y = view.height / 2 +
        (mercatorY(view.centerLat) - mercatorY(lat)) * pxPerRad;
    } else {
      const height = width / 2;
      x = view.width / 2 + dx / 360 * width;
      y = view.height / 2 + (Number(view.centerLat) - Number(lat)) / 180 * height;
    }
    const visible = (view.projection !== 'mercator' || Math.abs(lat) <= MERCATOR_LIMIT) &&
      x >= -pad && x <= view.width + pad &&
      y >= -pad && y <= view.height + pad;
    return { x, y, visible, depth: 1, radius: 0 };
  }

  /** Inverse projection: screen pixels -> lon/lat, or null outside the globe. */
  function unproject(view, x, y) {
    if (isDisk(view)) {
      const v = diskVector(view, x, y);
      if (!v || dot(v, diskBasis(view).up) <= 0) return null;
      return {
        lon: wrapLon(Math.atan2(v[1], v[0]) / DEG),
        lat: Math.asin(clamp(v[2], -1, 1)) / DEG,
      };
    }
    const width = worldWidth(view);
    if (Math.abs(x - view.width / 2) > width / 2) return null;
    const lon = wrapLon(view.centerLon + (x - view.width / 2) / width * 360);
    let lat;
    if (view.projection === 'mercator') {
      const m = mercatorY(view.centerLat) - (y - view.height / 2) * TWO_PI / width;
      if (Math.abs(m) > Math.PI) return null;
      lat = mercatorLat(m);
    } else {
      const height = width / 2;
      lat = Number(view.centerLat) - (y - view.height / 2) / height * 180;
    }
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) return null;
    return { lon, lat };
  }

  function projectedPaths(view, points, closed = false, sun = null) {
    if (points.length < 2) return [];
    const disk = isDisk(view);
    const world = disk ? 0 : worldWidth(view);
    const parts = [];
    let path = [];
    let previous = null;
    const end = points.length + Number(closed);
    for (let i = 0; i < end; i += 1) {
      const [lon, lat] = points[i % points.length];
      const point = project(view, lon, lat, Infinity);
      if (disk) {
        if (sun) {
          const c = Math.cos(lat * DEG);
          const light = c * (sun[0] * Math.cos(lon * DEG) + sun[1] * Math.sin(lon * DEG)) +
            sun[2] * Math.sin(lat * DEG);
          point.depth = Math.min(point.depth, light);
        }
        if (previous && (previous.depth > 0) !== (point.depth > 0)) {
          const f = previous.depth / (previous.depth - point.depth);
          path.push({
            x: previous.x + f * (point.x - previous.x),
            y: previous.y + f * (point.y - previous.y),
          });
          if (point.depth <= 0) {
            if (path.length >= 2) parts.push(path);
            path = [];
          }
        }
        if (point.depth > 0) path.push(point);
      } else {
        if (previous && Math.abs(point.x - previous.x) > world / 2) {
          const shift = Math.sign(previous.x - point.x) * world;
          path.push({ x: point.x + shift, y: point.y });
          parts.push(path);
          path = [{ x: previous.x - shift, y: previous.y }];
        }
        path.push(point);
      }
      previous = point;
    }
    if (path.length >= 2) parts.push(path);
    return parts;
  }

  // USGS polygons may be cut into pieces along the antimeridian. The edges
  // closing those pieces (including the return via a pole) are not terrain.
  // Subdivide sparse geographic arcs before orthographic projection, otherwise
  // a long meridian becomes a chord through the disk.
  function projectedOutline(view, points, closed, sun = null) {
    if (points.length < 2) return [];
    const disk = isDisk(view);
    const step = disk ? Math.min(2, 65 / Math.sqrt(globeRadius(view))) : Infinity;
    const result = [];
    let segment = [points[0]];
    const flush = () => {
      if (segment.length > 1) result.push(...projectedPaths(view, segment, false, sun));
    };
    for (let i = 1; i < points.length + Number(closed); i++) {
      const a = points[i - 1], b = points[i % points.length];
      const dx = wrapLon(b[0] - a[0]), dy = b[1] - a[1];
      if (!dx && !dy) continue;
      if (closed && Math.abs(Math.abs(a[0]) - 180) < 1e-4 && Math.abs(Math.abs(b[0]) - 180) < 1e-4) {
        flush();
        segment = [b];
        continue;
      }
      const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / step);
      for (let j = 1; j < steps; j++) {
        segment.push([a[0] + dx * j / steps, a[1] + dy * j / steps]);
      }
      segment.push(b);
    }
    flush();
    return result;
  }

  // A group's centre can fall between its members. Only check single crater
  // rims and linear traces. Allow one whole diameter plus rounding error.
  function detachedOutline(feature, radiusKm) {
    const shape = feature.outline;
    if (!shape || !(feature.diameter_km > 0)) return false;
    const limit = feature.diameter_km + 0.5;
    const distance = ([lon, lat]) => haversineKm(feature.lon, feature.lat, lon, lat, radiusKm);
    if (shape.type === 'Polygon' && (feature.class === 'aa' || feature.class === 'crater')) {
      return shape.coordinates[0].every(point => distance(point) > limit);
    }
    if (shape.type !== 'MultiLineString' && shape.type !== 'LineString') return false;
    const lines = shape.type === 'LineString' ? [shape.coordinates] : shape.coordinates;
    return lines.every(line => {
      if (line.length < 2) return true;
      // A sparse line may pass through the centre with both ends far away.
      // The triangle inequality gives a lower bound for the entire segment.
      let previous = distance(line[0]);
      if (previous <= limit) return false;
      for (let i = 1; i < line.length; i++) {
        const current = distance(line[i]);
        if (current <= limit || previous + current <= 2 * limit +
            haversineKm(...line[i - 1], ...line[i], radiusKm)) return false;
        previous = current;
      }
      return true;
    });
  }

  function diameterCircle(lon, lat, diameterKm, radiusKm, samples = 72) {
    const angular = (diameterKm / 2) / radiusKm;
    const latitude = lat * DEG;
    const sinLat = Math.sin(latitude);
    const cosLat = Math.cos(latitude);
    const sinRadius = Math.sin(angular);
    const cosRadius = Math.cos(angular);
    return Array.from({ length: samples }, (_, index) => {
      const bearing = index * TWO_PI / samples;
      const endpoint = Math.asin(clamp(sinLat * cosRadius + cosLat * sinRadius * Math.cos(bearing), -1, 1));
      const delta = Math.atan2(Math.sin(bearing) * sinRadius * cosLat,
        cosRadius - sinLat * Math.sin(endpoint));
      return [wrapLon(lon + delta / DEG), endpoint / DEG];
    });
  }

  function kmPerPixel(view, lat) {
    const bodyRadius = view.radiusKm || MARS_RADIUS_KM;
    const circumference = TWO_PI * bodyRadius;
    if (isDisk(view)) {
      const radius = globeRadius(view);
      return radius > 0 ? bodyRadius / radius : 0;
    }
    const width = worldWidth(view);
    const latitude = Number.isFinite(lat) ? lat : view.centerLat;
    return circumference * Math.max(0.02, Math.cos(Number(latitude) * DEG)) / width;
  }

  function haversineKm(lon1, lat1, lon2, lat2, radiusKm = MARS_RADIUS_KM) {
    const dLon = wrapLon(lon2 - lon1) * DEG;
    const dLat = (lat2 - lat1) * DEG;
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(dLon / 2) ** 2;
    return 2 * radiusKm * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function fitZoom(view, projection) {
    const tile = view.tileSize || TILE_SIZE;
    // At ±85.051° the Mercator world is square. Cover the rectangular
    // viewport with one uniform scale and pan to reach the clipped latitudes.
    const width = (projection || view.projection) === 'mercator'
      ? Math.max(1, view.width, view.height)
      : 2 * Math.max(1, view.height);
    return clamp(Math.log2(width / (2 * tile)), -2, 8);
  }

  function constrainMercator(view) {
    const zoom = Math.max(view.zoom, fitZoom(view, 'mercator'));
    const width = worldWidth({ ...view, zoom });
    const limit = Math.max(0, Math.PI * (1 - view.height / width));
    const centerLat = limit ? mercatorLat(clamp(mercatorY(view.centerLat), -limit, limit)) : 0;
    return { zoom, centerLat };
  }

  /** Choose a sampling level without changing the camera's geographic footprint. */
  function equirectTileRange(view, sampleZoom = view.zoom) {
    const maxZoom = Number.isFinite(view.maxTileZoom) ? view.maxTileZoom : 6;
    const zoom = clamp(Math.ceil(Number(sampleZoom) || 0), 0, maxZoom);
    const cols = Math.pow(2, zoom + 1);
    const rows = Math.pow(2, zoom);
    const scale = Math.pow(2, (Number(view.zoom) || 0) - zoom);
    const screenTile = (view.tileSize || TILE_SIZE) * scale;
    const cx = (Number(view.centerLon) + 180) / 360 * cols;
    const cy = (90 - Number(view.centerLat)) / 180 * rows;
    const halfCols = view.width / (2 * screenTile);
    const halfRows = view.height / (2 * screenTile);
    return {
      z: zoom,
      cols,
      rows,
      scale,
      screenTile,
      x0: Math.floor(cx - halfCols) - 1,
      x1: Math.ceil(cx + halfCols) + 1,
      y0: Math.max(0, Math.floor(cy - halfRows) - 1),
      y1: Math.min(rows - 1, Math.ceil(cy + halfRows) + 1),
    };
  }

  /** Screen rectangle of one unwrapped tile index. */
  function equirectTileRect(view, range, tx, ty) {
    const worldW = (view.tileSize || TILE_SIZE) * range.cols;
    const worldH = (view.tileSize || TILE_SIZE) * range.rows;
    const camX = (Number(view.centerLon) + 180) / 360 * worldW;
    const camY = (90 - Number(view.centerLat)) / 180 * worldH;
    const size = (view.tileSize || TILE_SIZE) * range.scale;
    return {
      x: (tx * (view.tileSize || TILE_SIZE) - camX) * range.scale + view.width / 2,
      y: (ty * (view.tileSize || TILE_SIZE) - camY) * range.scale + view.height / 2,
      w: size,
      h: size,
    };
  }

  function formatLon(lon) {
    const value = wrapLon(lon);
    if (Math.abs(value) < 0.05) return '0°';
    return Math.abs(value).toFixed(1) + '°' + (value > 0 ? 'E' : 'W');
  }

  function formatLat(lat) {
    if (Math.abs(lat) < 0.05) return '0°';
    return Math.abs(lat).toFixed(1) + '°' + (lat > 0 ? 'N' : 'S');
  }

  function formatCoord(lon, lat) {
    return formatLon(lon) + '  ' + formatLat(lat);
  }

  /** A 1-2-5 step just below an approximate pixel budget. */
  function niceStep(value) {
    const exponent = Math.floor(Math.log10(Math.max(1e-9, value)));
    const base = Math.pow(10, exponent);
    const fraction = value / base;
    const nice = fraction >= 5 ? 5 : fraction >= 2 ? 2 : 1;
    return nice * base;
  }

  return {
    TILE_SIZE,
    MARS_RADIUS_KM,
    MERCATOR_LIMIT,
    clamp,
    wrapLon,
    wrapLat,
    mercatorY,
    mercatorLat,
    worldWidth,
    mapBounds,
    globeBasis,
    dragGlobe,
    centreGlobe,
    globeRadius,
    isDisk,
    diskBasis,
    diskCenter,
    project,
    unproject,
    projectedPaths,
    projectedOutline,
    detachedOutline,
    diameterCircle,
    kmPerPixel,
    haversineKm,
    fitZoom,
    constrainMercator,
    equirectTileRange,
    equirectTileRect,
    formatLon,
    formatLat,
    formatCoord,
    niceStep,
  };
});
