(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./geo.js'));
  else root.PlanetObservation = factory(root.PlanetGeo);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (geo) {
  'use strict';

  const PALETTES = {
    terrain: ['21304f', '37657e', '75a08a', 'c5b380', 'a66c49', 'fbefd9'],
    thermal: ['231335', '4f277e', 'a53572', 'db654e', 'f4ad60', 'fcf4bc'],
    gray: ['181818', 'f7f7f7'],
    viridis: ['440154', '414487', '2a788e', '22a884', '7ad151', 'fde725'],
    cividis: ['00224e', '35456c', '666870', '948e77', 'c8b866', 'fee838'],
    coolwarm: ['3b4cc0', '7b9ff9', 'c0d4f5', 'f2cbb7', 'ee8468', 'b40426'],
  };
  const R2D = 180 / Math.PI;
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  function planetNorthBasis(basis) {
    const [x, y, z] = basis.up;
    const length = Math.hypot(x, y);
    if (length < 1e-10) return basis;
    return {
      up: basis.up,
      east: [-y / length, x / length, 0],
      north: [-x * z / length, -y * z / length, length],
    };
  }

  function vector(lon, lat) {
    const l = lon / R2D;
    const p = lat / R2D;
    return [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
  }

  function palette(key, reverse) {
    const stops = PALETTES[key] || PALETTES.terrain;
    return reverse ? stops.slice().reverse() : stops;
  }

  function paletteTable(key, reverse, scale = 'linear', offset = 0, contrast = 1) {
    const colors = palette(key, false).map((hex) =>
      [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)));
    const table = new Uint8ClampedArray(1024 * 3);
    for (let i = 0; i < 1024; i += 1) {
      const fraction = (reverse ? 1023 - i : i) / 1023;
      const distributed = scale === 'log' ? Math.log1p(9 * fraction) / Math.LN10 : fraction;
      const level = (distributed - 0.5) * contrast + 0.5;
      const position = clamp(level + offset, 0, 1) * (colors.length - 1);
      const lower = Math.min(Math.floor(position), colors.length - 2);
      const t = position - lower;
      for (let channel = 0; channel < 3; channel += 1) {
        table[3 * i + channel] = colors[lower][channel] * (1 - t) + colors[lower + 1][channel] * t;
      }
    }
    return table;
  }

  function demColumn(dem, lon) {
    return Math.floor((geo.wrapLon(lon) + 180) / 360 * dem.width);
  }

  function demRow(dem, lat) {
    return clamp(Math.floor((90 - lat) / 180 * dem.height), 0, dem.height - 1);
  }

  function demOffset(dem, lon, lat) {
    return (demRow(dem, lat) * dem.width + demColumn(dem, lon)) * 4;
  }

  function demSample(dem, lon, lat) {
    const offset = demOffset(dem, lon, lat);
    const raw = dem.data[offset] * 256 + dem.data[offset + 1];
    return raw ? raw - 32768 : null;
  }

  function demEstimated(dem, lon, lat) {
    return dem.data[demOffset(dem, lon, lat) + 2] === 1;
  }

  function demBounds(dem) {
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < dem.data.length; i += 4) {
      const raw = dem.data[i] * 256 + dem.data[i + 1];
      if (!raw) continue;
      min = Math.min(min, raw - 32768);
      max = Math.max(max, raw - 32768);
    }
    return min < max ? [Math.floor(min / 100) * 100, Math.ceil(max / 100) * 100] : null;
  }

  function paintDemPixel(output, pixel, data, sample, minimum, span, colors, gain) {
    const raw = data[sample] * 256 + data[sample + 1];
    if (!raw) {
      output[pixel] = 24 * gain;
      output[pixel + 1] = 29 * gain;
      output[pixel + 2] = 38 * gain;
      return;
    }
    const index = 3 * Math.round(1023 * clamp((raw - 32768 - minimum) / span, 0, 1));
    output[pixel] = colors[index] * gain;
    output[pixel + 1] = colors[index + 1] * gain;
    output[pixel + 2] = colors[index + 2] * gain;
  }

  function paintFlatElevation(image, view, { dem, reliefRange, colors, brightness }) {
    const { width, height, data } = image;
    const columns = new Int32Array(width).fill(-1);
    for (let x = 0; x < width; x += 1) {
      const point = geo.unproject(view, (x + 0.5) * view.width / width, view.height / 2);
      if (point) columns[x] = demColumn(dem, point.lon) * 4;
    }
    const minimum = reliefRange[0];
    const span = reliefRange[1] - minimum;
    for (let y = 0; y < height; y += 1) {
      const point = geo.unproject(view, view.width / 2, (y + 0.5) * view.height / height);
      if (!point) continue;
      const row = demRow(dem, point.lat) * dem.width * 4;
      for (let x = 0; x < width; x += 1) {
        if (columns[x] < 0) continue;
        const pixel = (y * width + x) * 4;
        paintDemPixel(data, pixel, dem.data, row + columns[x], minimum, span, colors, brightness);
        data[pixel + 3] = 255;
      }
    }
    return image;
  }

  function paint(image, settings) {
    const { width, height, data } = image;
    const { basis, sun, cx, cy, radius, planet, surface, dem, reliefRange, colors,
      radiusY = radius, phaseLighting = !dem, darkside, brightness } = settings;
    const solarX = phaseLighting ? dot(basis.east, sun) : 0;
    const solarY = phaseLighting ? dot(basis.north, sun) : 0;
    const solarZ = phaseLighting ? dot(basis.up, sun) : 0;
    const xStart = Math.max(0, Math.floor(cx - radius - 1));
    const xEnd = Math.min(width, Math.ceil(cx + radius + 1));
    const yStart = Math.max(0, Math.floor(cy - radiusY - 1));
    const yEnd = Math.min(height, Math.ceil(cy + radiusY + 1));
    const opticalClouds = planet === 'venus' && !dem && phaseLighting;
    const falloff = opticalClouds ? 0.38 : 0.55;
    const source = dem || surface;
    const minimum = dem ? reliefRange[0] : 0;
    const span = dem ? reliefRange[1] - minimum : 1;
    for (let y = yStart; y < yEnd; y += 1) {
      const ny = (cy - y - 0.5) / radiusY;
      for (let x = xStart; x < xEnd; x += 1) {
        const nx = (x + 0.5 - cx) / radius;
        const squared = nx * nx + ny * ny;
        const radial = Math.sqrt(squared);
        if ((radial - 1) * radius >= 0.5) continue;
        const nz = Math.sqrt(Math.max(0, 1 - squared));
        const pixel = (y * width + x) * 4;
        data[pixel + 3] = 255 * clamp((1 - radial) * radius + 0.5, 0, 1);

        let gain = brightness;
        if (phaseLighting) {
          const incidence = solarX * nx + solarY * ny + solarZ * nz;
          const lit = incidence > 0 ? Math.pow(incidence, falloff) : 0;
          gain = brightness * Math.max(lit, darkside);
        }

        let sample = 0;
        if (source && !opticalClouds) {
          const vx = basis.east[0] * nx + basis.north[0] * ny + basis.up[0] * nz;
          const vy = basis.east[1] * nx + basis.north[1] * ny + basis.up[1] * nz;
          const vz = basis.east[2] * nx + basis.north[2] * ny + basis.up[2] * nz;
          const longitude = Math.atan2(vy, vx);
          const latitude = Math.asin(clamp(vz, -1, 1));
          const sx = Math.floor((longitude / (2 * Math.PI) + 0.5) * source.width) % source.width;
          const sy = clamp(Math.floor((0.5 - latitude / Math.PI) * source.height), 0, source.height - 1);
          sample = (sy * source.width + sx) * 4;
        }
        if (dem) {
          paintDemPixel(data, pixel, dem.data, sample, minimum, span, colors, gain);
          continue;
        }

        if (opticalClouds) {
          const cloud = (0.81 + 0.19 * Math.sqrt(nz)) * gain;
          data[pixel] = 255 * cloud;
          data[pixel + 1] = 247 * cloud;
          data[pixel + 2] = 225 * cloud;
        } else if (planet === 'mercury' && phaseLighting) {
          const p = source.data;
          const gray = 0.213 * p[sample] + 0.715 * p[sample + 1] + 0.072 * p[sample + 2];
          data[pixel] = gray * gain;
          data[pixel + 1] = gray * gain;
          data[pixel + 2] = gray * gain;
        } else {
          for (let channel = 0; channel < 3; channel += 1) {
            data[pixel + channel] = source.data[sample + channel] * gain;
          }
        }
      }
    }
    return image;
  }

  return { palette, paletteTable, demSample, demEstimated, demBounds, paint, paintFlatElevation, dot, vector, planetNorthBasis };
});
