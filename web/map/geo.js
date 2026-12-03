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

  /** Orthonormal basis for an orthographic globe view. */
  function globeBasis(lon, lat) {
    const lo = Number(lon) * DEG;
    const la = Number(lat) * DEG;
    const cl = Math.cos(la);
    const up = [cl * Math.cos(lo), cl * Math.sin(lo), Math.sin(la)];
    const east = [-Math.sin(lo), Math.cos(lo), 0];
    const north = [
      up[1] * east[2] - up[2] * east[1],
      up[2] * east[0] - up[0] * east[2],
      up[0] * east[1] - up[1] * east[0],
    ];
    return { up, east, north };
  }

  function globeRadius(view) {
    const globe = view.globe || {};
    return Math.min(view.width, view.height) * 0.42 * (Number(globe.zoom) || 1);
  }

  function isDisk(view) {
    return view.projection === 'globe' || view.projection === 'observe';
  }

  function diskBasis(view) {
    if (view.projection === 'observe') return view.observationBasis;
    const globe = view.globe || {};
    return globeBasis(globe.lon, globe.lat);
  }

  function diskCenter(view) {
    return view.diskCenter || { x: view.width / 2, y: view.height / 2 };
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
      const basis = diskBasis(view);
      if (!basis) return null;
      const center = diskCenter(view);
      const radius = globeRadius(view);
      if (radius <= 0) return null;
      const dx = (x - center.x) / radius;
      const dy = (center.y - y) / radius;
      const rho2 = dx * dx + dy * dy;
      if (rho2 > 1) return null;
      const dz = Math.sqrt(Math.max(0, 1 - rho2));
      const v = [
        basis.east[0] * dx + basis.north[0] * dy + basis.up[0] * dz,
        basis.east[1] * dx + basis.north[1] * dy + basis.up[1] * dz,
        basis.east[2] * dx + basis.north[2] * dy + basis.up[2] * dz,
      ];
      const depth = v[0] * basis.up[0] + v[1] * basis.up[1] + v[2] * basis.up[2];
      if (depth <= 0) return null;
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

  function projectedPaths(view, points, closed = false) {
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

  function haversineKm(lon1, lat1, lon2, lat2) {
    const dLon = wrapLon(lon2 - lon1) * DEG;
    const dLat = (lat2 - lat1) * DEG;
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(dLon / 2) ** 2;
    return 2 * MARS_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function fitZoom(view, projection) {
    const width = Math.max(1, view.width);
    const height = Math.max(1, view.height);
    const tile = view.tileSize || TILE_SIZE;
    const mode = projection || view.projection;
    let zoom;
    if (mode === 'mercator') {
      zoom = Math.log2(Math.min(width, height) * 0.94 / (2 * tile));
    } else {
      zoom = Math.log2(Math.min(width / (2 * tile), height / tile) * 0.96);
    }
    return clamp(zoom, -2, 8);
  }

  function constrainMercator(view) {
    const zoom = Math.max(view.zoom, fitZoom(view, 'mercator'));
    const width = worldWidth({ ...view, zoom });
    const limit = Math.max(0, Math.PI * (1 - view.height / width));
    const centerLat = limit ? mercatorLat(clamp(mercatorY(view.centerLat), -limit, limit)) : 0;
    return { zoom, centerLat };
  }

  /** Tile grid visible in an equirectangular view. */
  function equirectTileRange(view) {
    const maxZoom = Number.isFinite(view.maxTileZoom) ? view.maxTileZoom : 6;
    const zoom = clamp(Math.ceil(Number(view.zoom) || 0), 0, maxZoom);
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
    globeRadius,
    isDisk,
    diskBasis,
    diskCenter,
    project,
    unproject,
    projectedPaths,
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
