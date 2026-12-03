/* Projection maths shared by the Venus phase page and the Node test.
 *
 * The server returns the IAU body axes and the screen basis it rendered with.
 * The browser uses exactly the same vectors to place labels, so a label can
 * never drift from the texture it names.  No DOM, no fetch.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VenusProjection = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEG = Math.PI / 180;
  const RADIUS_FRACTION = 0.46;

  function dot(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  }

  /** Body-fixed unit vector: x at lon 0, y at 90 deg east, z at the north pole. */
  function bodyVector(lon, lat) {
    const lo = Number(lon) * DEG;
    const la = Number(lat) * DEG;
    const c = Math.cos(la);
    return [c * Math.cos(lo), c * Math.sin(lo), Math.sin(la)];
  }

  /** Body-fixed -> ICRF.  ``axes`` is [bx, by, bz], each an ICRF vector. */
  function toIcrf(axes, vector) {
    const x = vector[0];
    const y = vector[1];
    const z = vector[2];
    return [
      axes[0][0] * x + axes[1][0] * y + axes[2][0] * z,
      axes[0][1] * x + axes[1][1] * y + axes[2][1] * z,
      axes[0][2] * x + axes[1][2] * y + axes[2][2] * z,
    ];
  }

  /** Screen coordinates in the square render's pixel grid. */
  function projectBody(axes, screen, vector, width, radiusFraction) {
    const rf = radiusFraction === undefined ? RADIUS_FRACTION : Number(radiusFraction);
    const icrf = toIcrf(axes, vector);
    const x = dot(icrf, screen.right);
    const y = dot(icrf, screen.up);
    const depth = dot(icrf, screen.view);
    const radius = width * rf;
    return {
      x: width / 2 + x * radius,
      y: width / 2 - y * radius,
      depth,
      xUnit: x,
      yUnit: y,
    };
  }

  function projectLonLat(lon, lat, report, width, radiusFraction) {
    return projectBody(report.body_axes, report.screen, bodyVector(lon, lat),
                       width, radiusFraction);
  }

  function litLonLat(lon, lat, report) {
    return dot(toIcrf(report.body_axes, bodyVector(lon, lat)), report.sun);
  }

  function subSolar(report, width, radiusFraction) {
    const subsolar = report.subsolar || {};
    const point = projectLonLat(subsolar.lon, subsolar.lat, report, width,
                                radiusFraction);
    point.lit = litLonLat(subsolar.lon, subsolar.lat, report);
    return point;
  }

  return {
    DEG,
    RADIUS_FRACTION,
    dot,
    bodyVector,
    toIcrf,
    projectBody,
    projectLonLat,
    litLonLat,
    subSolar,
  };
});
