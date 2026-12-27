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

  // Both the preview and the atlas store offsets in units of the shorter
  // viewport dimension, so the same point stays centred when opening a map.
  const phaseRadius = body => body === 'moon' ? .44 : .42;
  const phaseZoom = (body, value) => body === 'moon' ? clamp(value, .1, 10) : clamp(value, .6, 8);

  function panPhase(body, view, x, y) {
    const radius = phaseRadius(body) * view.zoom;
    const limit = body === 'moon' ? Math.min(radius, Math.max(.28, (view.zoom - 1) / 2)) : radius;
    view.x = clamp(x, -limit, limit);
    view.y = clamp(y, -limit, limit);
  }

  function zoomPhase(body, view, next, x, y) {
    const zoom = phaseZoom(body, next);
    const ratio = zoom / view.zoom;
    view.zoom = zoom;
    panPhase(body, view, view.x * ratio + x * (1 - ratio), view.y * ratio + y * (1 - ratio));
  }

  // The apparent solar direction lies along the projected body-to-Sun
  // vector. Screen y increases downwards. At exact syzygy it is undefined.
  function sunAngle(basis, sun) {
    if (!basis || !sun) return null;
    const x = dot(basis.east, sun), y = -dot(basis.north, sun);
    return Math.hypot(x, y) < 1e-8 ? null : Math.atan2(y, x);
  }

  function pointToSun(element, basis, sun) {
    const angle = sunAngle(basis, sun);
    if (element.hidden !== (angle === null)) element.hidden = angle === null;
    if (angle === null) return;
    element.style.transform = 'rotate(' + angle + 'rad)';
    const degrees = Math.round((angle * R2D + 450) % 360) % 360;
    const title = '太阳方向 · 从画面正上方顺时针 ' + degrees + '°';
    if (element.title !== title) {
      element.title = title;
      element.setAttribute('aria-label', title);
    }
  }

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

  // A fixed illustrative cloud field, independent of radar and topography.
  // Integer longitude periods close the seam. Warp the bands with latitude
  // and fade their longitudinal variation where the meridians converge.
  let cloudMap;
  function venusClouds() {
    if (cloudMap) return cloudMap;
    const width = 1536, height = width / 2;
    const data = new Uint8ClampedArray(width * height * 4);
    const grid = new Float32Array(256 * 256);
    let seed = 60518;
    for (let i = 0; i < grid.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      grid[i] = seed / 2147483648 - 1;
    }
    function noise(u, v, period, rows) {
      const x = u * period, y = v * rows;
      const i = Math.floor(x), j = Math.floor(y);
      const a = i & (period - 1), b = (i + 1) & (period - 1);
      const top = (j & 255) * 256, bottom = ((j + 1) & 255) * 256;
      const dx = x - i, dy = y - j;
      const fx = dx * dx * (3 - 2 * dx), fy = dy * dy * (3 - 2 * dy);
      return (grid[top+a] * (1-fx) + grid[top+b] * fx) * (1-fy)
        + (grid[bottom+a] * (1-fx) + grid[bottom+b] * fx) * fy;
    }
    for (let y = 0; y < height; y++) {
      const v = (y + .5) / height, lat = Math.PI * (.5 - v);
      const shear = .19 * Math.cos(2 * lat), weight = Math.cos(lat);
      for (let x = 0; x < width; x++) {
        const u = (x + .5) / width + shear;
        const flow = noise(u, v, 4, 7);
        const t = v + .043 * flow + .01 * noise(u, v, 16, 11);
        const band = .43 * noise(u, t, 8, 19) + .28 * noise(u, t, 16, 55)
          + .17 * noise(u, t, 32, 113) + .12 * noise(u, t, 128, 235);
        const density = weight * (flow * .34 + band + .16 * Math.cos(t * 38));
        const i = (y * width + x) * 4;
        data[i] = 242 + 25 * density;
        data[i + 1] = 223 + 42 * density;
        data[i + 2] = 181 + 60 * density;
        data[i + 3] = 255;
      }
    }
    cloudMap = {width, height, data};
    return cloudMap;
  }

  // Decode before interpolation: the high and low bytes must carry together.
  const heights = new WeakMap();
  function lunarHeights(image) {
    if (!heights.has(image)) {
      const {width, height, data} = image;
      const metres = new Float32Array(width * height);
      for (let i = 0; i < metres.length; i++) {
        const value = data[4 * i] * 256 + data[4 * i + 1];
        metres[i] = value ? value - 32768 : NaN;
      }
      heights.set(image, metres);
    }
    return heights.get(image);
  }

  // Tsukikage's lunar-Lambert model blends Lambert and Lommel-Seeliger.
  // Evaluate the McEwen phase-angle weight once per disk, also for WebGL.
  const lunarRadius = 1737400;
  const lunarStretch = 25;
  const stretch = Math.asinh(lunarStretch);
  function lunarWeight(sun, view) {
    const a = Math.acos(clamp(dot(sun, view), -1, 1)) * R2D;
    return clamp(1 + a * (-.019 + a * (.000242 - a * .00000146)), 0, 1);
  }
  function lunarReflectance(incidence, emission, weight) {
    if (incidence <= 0) return 0;
    const disk = 2 * incidence / Math.max(.001, incidence + Math.max(0, emission));
    return Math.asinh(lunarStretch * (incidence + weight * (disk - incidence))) / stretch;
  }

  function lunarLight(dem, sun, view) {
    const weight = lunarWeight(sun, view);
    if (!dem) return (x, y, z) => lunarReflectance(
      x * sun[0] + y * sun[1] + z * sun[2], x * view[0] + y * view[1] + z * view[2], weight);
    const {width, height} = dem, metres = lunarHeights(dem);
    const scale = width / (2 * Math.PI), step = lunarRadius / scale;
    function sample(u, v) {
      v = clamp(v, 0, height - 1);
      const i = Math.floor(u), j = Math.floor(v);
      const a = (i + width) % width, b = (a + 1) % width;
      const row = j * width, next = Math.min(j + 1, height - 1) * width;
      const top = metres[row + a] + (metres[row + b] - metres[row + a]) * (u - i);
      const bottom = metres[next + a] + (metres[next + b] - metres[next + a]) * (u - i);
      return top + (bottom - top) * (v - j);
    }
    return (x, y, z, lon, lat) => {
      const radial = x * sun[0] + y * sun[1] + z * sun[2];
      if (radial < -.15) return 0;
      const u = lon * scale + width / 2 - .5, v = height / 2 - lat * scale - .5;
      const h = sample(u, v);
      const c = Math.sqrt(x*x + y*y), ex = -y / Math.max(c, 1e-6), ey = x / Math.max(c, 1e-6);
      const dx = (sample(u + 1, v) - sample(u - 1, v)) / (2 * step * Math.max(.02, c)) || 0;
      const dy = (sample(u, v - 1) - sample(u, v + 1)) / (2 * step) || 0;
      const nx = x - dx * ex + dy * z * ey, ny = y - dx * ey - dy * z * ex, nz = z - dy * c;
      const incidence = nx * sun[0] + ny * sun[1] + nz * sun[2];
      if (incidence <= 0) return 0;
      // March a straight ray in body coordinates, including lunar curvature.
      // Only grazing rays need distant samples. Stop above the highest terrain.
      if (radial < .35 && Number.isFinite(h)) {
        const r = lunarRadius + h;
        for (let d = step; d <= 220000; d += Math.max(step, d * .16)) {
          const qx = r * x + d * sun[0], qy = r * y + d * sun[1], qz = r * z + d * sun[2];
          const length = Math.sqrt(qx*qx + qy*qy + qz*qz);
          const altitude = length - lunarRadius;
          if (altitude > 12000) break;
          if (sample(Math.atan2(qy, qx) * scale + width / 2 - .5,
              height / 2 - Math.asin(qz / length) * scale - .5) > altitude + 10) return 0;
        }
      }
      const norm = 1 / Math.sqrt(1 + dx * dx + dy * dy);
      return lunarReflectance(incidence * norm, (nx * view[0] + ny * view[1] + nz * view[2]) * norm, weight);
    };
  }

  function paint(image, settings) {
    const { width, height, data } = image;
    const { basis, sun, cx, cy, radius, planet, surface, dem, reliefRange, colors,
      radiusY = radius, phaseLighting = !dem, darkside, brightness, contrast = 1 } = settings;
    const solarX = phaseLighting ? dot(basis.east, sun) : 0;
    const solarY = phaseLighting ? dot(basis.north, sun) : 0;
    const solarZ = phaseLighting ? dot(basis.up, sun) : 0;
    const xStart = Math.max(0, Math.floor(cx - radius - 1));
    const xEnd = Math.min(width, Math.ceil(cx + radius + 1));
    const yStart = Math.max(0, Math.floor(cy - radiusY - 1));
    const yEnd = Math.min(height, Math.ceil(cy + radiusY + 1));
    const opticalClouds = planet === 'venus' && !dem && phaseLighting;
    const falloff = opticalClouds ? 0.38 : 0.55;
    const source = opticalClouds ? (settings.syntheticClouds ? venusClouds() : null) : dem || surface;
    const moon = phaseLighting && planet === 'moon' && lunarLight(settings.slopes || surface?.slopes || dem, sun, basis.up);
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
        if (phaseLighting && !moon && !settings.slopeLight) {
          const incidence = solarX * nx + solarY * ny + solarZ * nz;
          const lit = incidence > 0 ? Math.pow(incidence, falloff) : 0;
          gain = brightness * Math.max(lit, darkside);
        }

        let sample = 0, pixels = source?.data;
        if (source) {
          const vx = basis.east[0] * nx + basis.north[0] * ny + basis.up[0] * nz;
          const vy = basis.east[1] * nx + basis.north[1] * ny + basis.up[1] * nz;
          const vz = basis.east[2] * nx + basis.north[2] * ny + basis.up[2] * nz;
          const longitude = Math.atan2(vy, vx);
          const latitude = Math.asin(clamp(vz, -1, 1));
          if (moon) {
            gain *= Math.max(darkside, moon(vx, vy, vz, longitude, latitude));
          } else if (phaseLighting && settings.slopeLight) {
            // Replace spherical incidence; applying both would darken the limb twice.
            gain *= Math.max(darkside, settings.slopeLight(longitude * R2D, latitude * R2D));
          }
          const sx = Math.floor((longitude / (2 * Math.PI) + 0.5) * source.width) % source.width;
          const sy = clamp(Math.floor((0.5 - latitude / Math.PI) * source.height), 0, source.height - 1);
          sample = (sy * source.width + sx) * 4;
          if (settings.detail) {
            const {pixels: local, bounds: b} = settings.detail;
            const u = ((longitude * R2D - b.west + 720) % 360) / (b.east - b.west);
            const v = (b.north - latitude * R2D) / (b.north - b.south);
            if (u < 1 && v >= 0 && v < 1) {
              pixels = local.data;
              sample = 4 * (Math.floor(v * local.height) * local.width + Math.floor(u * local.width));
            }
          }
        }
        if (opticalClouds) gain *= .81 + .19 * Math.sqrt(nz);
        if (dem) {
          paintDemPixel(data, pixel, dem.data, sample, minimum, span, colors, gain);
        } else if (opticalClouds && !source) {
          data[pixel] = 255 * gain;
          data[pixel + 1] = 247 * gain;
          data[pixel + 2] = 225 * gain;
        } else {
          for (let channel = 0; channel < 3; channel += 1) {
            data[pixel + channel] = pixels[sample + channel] * gain;
          }
        }
        // Miniatures skip the full map's canvas filters. Apply its contrast
        // curve to the same clamped RGB samples, leaving limb coverage intact.
        if (contrast !== 1) {
          for (let i = pixel; i < pixel + 3; i++) data[i] = (data[i] - 127.5) * contrast + 127.5;
        }
      }
    }
    return image;
  }

  // The lunar camera, DEM gradients and imagery use the same body-fixed
  // frame as paint() and terrainShader(). Keep the textures resident through
  // gestures. Only the camera uniforms change during a drag or wheel burst.
  function createLunarRenderer() {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', {
      antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true,
    });
    if (!gl) return null;
    const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const program = gl.createProgram();
    function attach(type, code) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, '#version 300 es\n' + code);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    attach(gl.VERTEX_SHADER, `
      void main() {
        vec2 p = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.);
        gl_Position = vec4(p, 0., 1.);
      }`);
    attach(gl.FRAGMENT_SHADER, `
      precision highp float;
      uniform vec2 center, radius, direction;
      uniform vec3 east, north, up, sun;
      uniform vec4 bounds;
      uniform float gain, dark, spacing, weight;
      uniform bool phase, limb, bare, terrain, useDetail, useSlope;
      uniform highp sampler2D world, detail, dem;
      out vec4 pixel;
      const float pi = 3.141592653589793;
      const float R = ${lunarRadius}.;

      vec2 coordinates(vec3 p) {
        return vec2(atan(p.y, p.x) / (2. * pi), -atan(p.z, length(p.xy)) / pi) + .5;
      }

      bool shadowed(vec3 p, float h) {
        vec3 start = (R + h) * p;
        float d = spacing;
        for (int i = 0; i < 32 && d <= 220000.; ++i) {
          vec3 q = start + d * sun;
          float altitude = length(q) - R;
          if (altitude > 12000.) break;
          if (textureLod(dem, coordinates(q), 0.).r > altitude + 10.) return true;
          d += max(spacing, d * .16);
        }
        return false;
      }

      float light(vec3 p, vec2 uv) {
        float radial = dot(p, sun);
        if (radial < (phase ? -.15 : -.04)) return 0.;
        vec2 slope = vec2(0.);
        float h = 0.;
        float c = length(p.xy);
        if (useSlope) {
          vec2 size = vec2(textureSize(dem, 0));
          vec2 x = vec2(1. / size.x, 0.), y = vec2(0., 1. / size.y);
          h = texture(dem, uv).r;
          if (!isnan(h)) {
            vec4 s = vec4(texture(dem, uv + x).r, texture(dem, uv - x).r,
                          texture(dem, uv - y).r, texture(dem, uv + y).r);
            s = mix(s, vec4(h), isnan(s));
            slope = vec2(s.x - s.y, s.z - s.w);
            slope /= 2. * spacing * vec2(max(.02, c), 1.);
          }
        }
        float norm = inversesqrt(1. + dot(slope, slope));
        if (dot(direction, direction) > 0.)
          return clamp((.65 - 3.6 * dot(slope, direction)) * norm, .06, 1.);
        if (dot(sun, sun) == 0.)
          return clamp((.70 + 1.8 * (slope.x - slope.y)) * norm, .08, 1.);
        vec3 e = vec3(-p.y, p.x, 0.) / max(.000001, c);
        vec3 normal = (p - slope.x * e - slope.y * cross(p, e)) * norm;
        float incidence = dot(normal, sun);
        if (!phase) return sqrt(clamp(incidence, 0., 1.));
        if (incidence <= 0.) return 0.;
        if (useSlope && radial < .35 && !isnan(h) && shadowed(p, h)) return 0.;
        float disk = 2. * incidence / max(.001, incidence + max(0., dot(normal, up)));
        const float stretch = ${lunarStretch}.;
        return asinh(stretch * mix(incidence, disk, weight)) / asinh(stretch);
      }
      void main() {
        vec2 xy = (gl_FragCoord.xy - center) / radius;
        float r2 = dot(xy, xy);
        float alpha = clamp((1. - sqrt(r2)) * radius.x + .5, 0., 1.);
        if (alpha <= 0.) { pixel = vec4(0.); return; }
        float z = sqrt(max(0., 1. - r2));
        vec3 p = normalize(east * xy.x + north * xy.y + up * z);
        vec2 uv = coordinates(p);
        vec2 local = vec2(fract(uv.x - bounds.x), uv.y - bounds.y) / bounds.zw;
        bool inside = useDetail && local.x < 1. && local.y >= 0. && local.y < 1.;
        vec3 rgb = bare ? vec3(1.) : (inside ? texture(detail, local).rgb : texture(world, uv).rgb);
        float brightness = limb ? .72 + .28 * z : 1.;
        if (phase || terrain) brightness *= max(dark, light(p, uv));
        pixel = vec4(min(vec3(1.), rgb * (brightness * gain)) * alpha, alpha);
      }`);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn('月面着色器初始化失败', gl.getProgramInfoLog(program));
      gl.deleteProgram(program);
      return null;
    }
    gl.useProgram(program);
    const loc = {};
    for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
      const name = gl.getActiveUniform(program, i).name;
      loc[name] = gl.getUniformLocation(program, name);
    }
    const textures = ['world', 'detail', 'dem'].map((name, unit) => {
      gl.uniform1i(loc[name], unit);
      const handle = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, handle);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, name === 'detail' ? gl.CLAMP_TO_EDGE : gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      let last;
      const upload = image => {
        if (image === last) return;
        gl.activeTexture(gl.TEXTURE0 + unit);
        if (image && name === 'dem') {
          // Interpolate signed metres on the GPU. Filtering the two packed
          // bytes separately rounds away small slopes at high magnification.
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, image.width, image.height, 0, gl.RED, gl.FLOAT, lunarHeights(image));
        } else {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, image?.width || 1, image?.height || 1,
            0, gl.RGBA, gl.UNSIGNED_BYTE, image?.data || null);
        }
        if (image && gl.getError() !== gl.NO_ERROR) throw new Error('月面纹理上传失败');
        last = image;
      };
      upload(null);
      return upload;
    });
    function draw({width, height, basis, cx, cy, radius, radiusY, surface, detail, slopes,
      radiusKm, phase, sun, darkside, brightness, limb, terrain, direction}) {
      if (gl.isContextLost() || Math.max(width, height, surface?.width || 0, detail?.pixels.width || 0,
          detail?.pixels.height || 0, slopes?.width || 0) > limit) return null;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      gl.viewport(0, 0, width, height);
      if (surface) textures[0](surface);
      textures[1](detail?.pixels || null);
      // Switching from phase to an unlit globe and back reuses the same DEM.
      if (slopes) textures[2](slopes);
      const b = detail?.bounds;
      if (b) gl.uniform4f(loc.bounds, (b.west + 180) / 360, (90 - b.north) / 180,
        (b.east - b.west) / 360, (b.north - b.south) / 180);
      else gl.uniform4f(loc.bounds, 0, 0, 1, 1);
      gl.uniform2f(loc.center, cx, height - cy);
      gl.uniform2f(loc.radius, radius, radiusY);
      for (const axis of ['east', 'north', 'up']) gl.uniform3fv(loc[axis], basis[axis]);
      gl.uniform3fv(loc.sun, sun || [0, 0, 0]);
      gl.uniform1f(loc.weight, phase ? lunarWeight(sun, basis.up) : 0);
      gl.uniform2f(loc.direction, direction === 'E' ? 1 : direction === 'W' ? -1 : 0,
        direction === 'N' ? 1 : direction === 'S' ? -1 : 0);
      gl.uniform1f(loc.spacing, 2 * Math.PI * radiusKm * 1000 / (slopes?.width || 1));
      gl.uniform1f(loc.gain, brightness);
      gl.uniform1f(loc.dark, darkside || 0);
      gl.uniform1i(loc.limb, !!limb);
      gl.uniform1i(loc.phase, !!phase);
      gl.uniform1i(loc.bare, !surface);
      gl.uniform1i(loc.terrain, !!terrain);
      gl.uniform1i(loc.useSlope, !!slopes);
      gl.uniform1i(loc.useDetail, !!detail);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return canvas;
    }
    return {draw, canvas, clear() {
      for (const upload of textures) upload(null);
      canvas.width = canvas.height = 1;
    }};
  }

  // The packed grid is north-up and uses metres. Central differences are
  // evaluated in the local east/north frame with latitude-dependent spacing.
  function terrainShader(dem, radiusKm, sun, direction, falloff = .5) {
    const {width, height, data} = dem;
    const spacing = 2 * Math.PI * radiusKm * 1000 / width;
    const read = (x, y) => {
      const i = (y * width + x) * 4;
      return data[i] * 256 + data[i + 1];
    };
    const east = direction === 'E' ? 1 : direction === 'W' ? -1 : 0;
    const north = direction === 'N' ? 1 : direction === 'S' ? -1 : 0;
    return (lon, lat) => {
      const x = demColumn(dem, lon), y = demRow(dem, lat);
      const h = read(x, y);
      const phi = lat / R2D;
      const c = Math.cos(phi);
      const dx = h ? ((read((x + 1) % width, y) || h) - (read((x + width - 1) % width, y) || h))
        / (2 * spacing * Math.max(0.02, c)) : 0;
      const dy = h ? ((read(x, Math.max(0, y - 1)) || h) - (read(x, Math.min(height - 1, y + 1)) || h))
        / (2 * spacing) : 0;
      const normal = Math.sqrt(1 + dx * dx + dy * dy);
      if (direction) {
        // Fixed grazing light, normalized for legibility on shallow slopes.
        return clamp((0.65 - 3.6 * (dx * east + dy * north)) / normal, 0.06, 1);
      }
      if (!sun) return clamp((0.70 + 1.8 * dx - 1.8 * dy) / normal, 0.08, 1);
      const l = lon / R2D, s = Math.sin(phi);
      const radial = sun[0] * Math.cos(l) + sun[1] * Math.sin(l);
      const up = c * radial + s * sun[2];
      const e = -sun[0] * Math.sin(l) + sun[1] * Math.cos(l);
      const n = c * sun[2] - s * radial;
      const incidence = (up - dx * e - dy * n) / normal;
      return up < -0.04 ? 0 : Math.pow(clamp(incidence, 0, 1), falloff);
    };
  }

  function paintTerrain(image, view, shader, gain = 1) {
    const {width, height, data} = image;
    const disk = geo.isDisk(view);
    const basis = disk ? geo.diskBasis(view) : null;
    const center = geo.diskCenter(view);
    const radius = geo.globeRadius(view);
    const columns = new Float64Array(width);
    if (!disk) {
      for (let x = 0; x < width; x++) {
        columns[x] = geo.unproject(view, (x + .5) * view.width / width, view.height / 2)?.lon ?? NaN;
      }
    }
    for (let y = 0; y < height; y++) {
      const sy = (y + .5) * view.height / height;
      const ny = (center.y - sy) / radius;
      let lat = disk ? 0 : geo.unproject(view, view.width / 2, sy)?.lat;
      if (!Number.isFinite(lat)) continue;
      for (let x = 0; x < width; x++) {
        let lon = columns[x];
        if (disk) {
          const nx = ((x + .5) * view.width / width - center.x) / radius;
          const nz2 = 1 - nx * nx - ny * ny;
          if (nz2 < 0 || !basis) continue;
          const nz = Math.sqrt(nz2);
          const vx = basis.east[0] * nx + basis.north[0] * ny + basis.up[0] * nz;
          const vy = basis.east[1] * nx + basis.north[1] * ny + basis.up[1] * nz;
          const vz = basis.east[2] * nx + basis.north[2] * ny + basis.up[2] * nz;
          lon = Math.atan2(vy, vx) * R2D;
          lat = Math.asin(clamp(vz, -1, 1)) * R2D;
        }
        if (!Number.isFinite(lon)) continue;
        const i = (y * width + x) * 4;
        data[i] = data[i + 1] = data[i + 2] = 255 * shader(lon, lat) * gain;
        data[i + 3] = 255;
      }
    }
    return image;
  }

  return { phaseRadius, phaseZoom, panPhase, zoomPhase, sunAngle, pointToSun, createLunarRenderer, terrainShader, paintTerrain,
    venusClouds, palette, paletteTable, demSample, demEstimated, demBounds, paint, paintFlatElevation, dot, vector, planetNorthBasis };
});
