/* Orthographic rays in the local horizon frame, in units of Saturn's
   equatorial radius. Ring boundaries from the PDS Ring-Moon Systems Node:
   https://pds-rings.seti.org/saturn/saturn_tables.html */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SaturnDisc = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const R = 60268, outer = 136770 / R, q = (R / 54364) ** 2 - 1;
  function opacity(r) {
    if (r < 74491 || r > 136770 || r > 133423 && r < 133745) return 0;
    if (r < 91975) return .24;   // C
    if (r < 117570) return .96;  // B
    if (r < 122050) return .06;  // Cassini division
    return .79;                  // A
  }

  function paint(image, ring, light, phases, bands) {
    const {width, height, data} = image;
    const [px, py, pz] = ring.pole, [sx, sy, sz] = light;
    const ns = px * sx + py * sy + pz * sz, aa = 1 + q * pz * pz;
    const radius = width / (2 * outer);
    const reflected = pz * ns >= 0;
    const illumination = (reflected ? .82 : .39) + .32 * Math.sqrt(Math.abs(ns));
    for (let j = 0; j < height; j++) {
      const y = (height / 2 - j - .5) / radius;
      for (let i = 0; i < width; i++) {
        const x = (i + .5 - width / 2) / radius;
        const r2 = x*x + y*y, d = px*x + py*y;
        if (r2 > outer * outer) continue;
        const b = q * d * pz, disc = b*b - aa * (r2 + q*d*d - 1);
        const z = disc >= 0 ? (Math.sqrt(disc) - b) / aa : -Infinity;
        let red = 0, green = 0, blue = 0, alpha = 0;
        if (disc >= 0) {
          const lat = d + pz*z;
          const mu = (x*sx + y*sy + z*sz + q*lat*ns) / Math.sqrt(1 + q*(2 + q)*lat*lat);
          let gain = phases ? Math.max(.085, Math.pow(Math.max(0, mu), .42)) : 1;
          if (phases) {
            if (!bands) gain *= 1.07 - .15 * lat*lat + .033 * Math.cos(22 * lat) + .014 * Math.sin(55 * lat);
            const t = -lat / ns;
            if (t > 0 && Number.isFinite(t))
              gain *= 1 - .72 * opacity(R * Math.hypot(x + sx*t, y + sy*t, z + sz*t));
          }
          red = 239 * gain; green = 210 * gain; blue = 158 * gain; alpha = 1;
          if (phases && bands) {
            // The schematic is axisymmetric and uses planetocentric latitude.
            const phi = Math.asin(Math.max(-1, Math.min(1, lat / Math.sqrt(r2 + z*z))));
            const row = Math.min(bands.height - 1, Math.floor((.5 - phi / Math.PI) * bands.height));
            const p = 4 * row * bands.width;
            red = bands.data[p] * gain; green = bands.data[p+1] * gain; blue = bands.data[p+2] * gain;
          }
        }
        // Ray-plane depth decides whether this part of the ring occults
        // the globe. The opposite half is automatically hidden by it.
        const rz = -d / pz;
        if (rz > z && Number.isFinite(rz)) {
          const km = R * Math.sqrt(r2 + rz*rz);
          const a = opacity(km);
          if (a) {
            let gain = 1;
            if (phases) {
              const along = x*sx + y*sy + rz*sz;
              const shadow = along < 0 && r2 + rz*rz - along*along / (1 + q*ns*ns) < 1;
              gain = shadow ? .14 : illumination * (.96 + .036*Math.cos(km/690) + .022*Math.sin(km/190));
            }
            const weight = a / (alpha + a * (1 - alpha));
            red += (224 * gain - red) * weight;
            green += (211 * gain - green) * weight;
            blue += (185 * gain - blue) * weight;
            alpha += a * (1 - alpha);
          }
        }
        if (alpha) {
          const k = (j * width + i) * 4;
          data[k] = red; data[k+1] = green; data[k+2] = blue; data[k+3] = 255 * alpha;
        }
      }
    }
    return image;
  }
  return {outer, opacity, paint};
});
