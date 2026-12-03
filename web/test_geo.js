/* Projection checks for the Mars map.  No DOM, no server: geo.js is pure.
 *
 *   node web/test_geo.js
 */
'use strict';

const assert = require('assert');
const geo = require('./map/geo.js');

let passed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    return;
  }
  console.error('FAIL ' + name + (detail === undefined ? '' : '  ' + detail));
  process.exitCode = 1;
}

function near(a, b, tolerance) {
  return Math.abs(a - b) <= tolerance;
}

const equirect = {
  projection: 'equirect', width: 1200, height: 700, zoom: 1.4,
  centerLon: 12, centerLat: 18, tileSize: 512, maxTileZoom: 6,
};
const mercator = Object.assign({}, equirect, { projection: 'mercator' });
const globe = {
  projection: 'globe', width: 1000, height: 700, zoom: 0,
  centerLon: 0, centerLat: 0, tileSize: 512, maxTileZoom: 6,
  globe: { lon: 25, lat: -12, zoom: 2.3 },
};

check('wrapLon maps 181 to -179', near(geo.wrapLon(181), -179, 1e-9));
check('wrapLon folds 180 to -180', near(geo.wrapLon(180), -180, 1e-9));
check('wrapLat clamps the pole', near(geo.wrapLat(95), -85, 1e-9));

for (const point of [[0, 0], [12, 18], [-170, 60], [179.5, -30], [-45, -80]]) {
  const projected = geo.project(equirect, point[0], point[1]);
  const back = geo.unproject(equirect, projected.x, projected.y);
  check('equirect round-trip ' + point, back &&
    near(geo.wrapLon(back.lon), geo.wrapLon(point[0]), 1e-6) &&
    near(back.lat, point[1], 1e-6), JSON.stringify(back));
}

for (const point of [[0, 0], [12, 18], [-170, 60], [179.5, -30], [-45, -60]]) {
  const projected = geo.project(mercator, point[0], point[1]);
  const back = geo.unproject(mercator, projected.x, projected.y);
  check('mercator round-trip ' + point, back &&
    near(geo.wrapLon(back.lon), geo.wrapLon(point[0]), 1e-6) &&
    near(back.lat, point[1], 1e-6), JSON.stringify(back));
}

const centre = geo.project(globe, 25, -12);
check('globe centre is at the disc centre',
  near(centre.x, 500, 1e-6) && near(centre.y, 350, 1e-6), JSON.stringify(centre));
check('globe centre is visible', centre.visible);

for (const point of [[25, -12], [40, 0], [10, -30], [25, 30]]) {
  const projected = geo.project(globe, point[0], point[1]);
  const back = geo.unproject(globe, projected.x, projected.y);
  check('globe round-trip ' + point, back &&
    near(geo.wrapLon(back.lon), point[0], 1e-6) &&
    near(back.lat, point[1], 1e-6), JSON.stringify(back));
}

const behind = geo.project(globe, 25 + 180, -12);
check('globe hides the far side', !behind.visible);
check('globe unproject rejects the limb', geo.unproject(globe, 500 + 1000, 350) === null);

const range = geo.equirectTileRange(equirect);
check('tile range uses the next zoom', range.z === 2, range.z);
check('tile range covers the screen', range.x1 > range.x0 && range.y1 >= range.y0,
  JSON.stringify(range));
const rect = geo.equirectTileRect(equirect, range, range.x0, range.y0);
check('tile rectangle is finite',
  Number.isFinite(rect.x) && Number.isFinite(rect.y) && rect.w > 0 && rect.h > 0);

check('equirect fit leaves margins', geo.fitZoom(equirect, 'equirect') < 0.2);
check('mercator fit is square',
  near(geo.fitZoom(mercator, 'mercator'),
    Math.log2(Math.min(mercator.width, mercator.height) * 0.94 / 1024), 1e-9));
const oldMercator = { ...mercator, width: 842, height: 746, centerLat: -40.1736, zoom: -1.149 };
const overview = geo.mapBounds({ ...oldMercator, ...geo.constrainMercator(oldMercator) });
check('old Mercator view restores the entire centered world',
  near(overview.width, 746 * 0.94, 1e-8) && near(overview.top, (746 - overview.height) / 2, 1e-8));
const poleDrag = { ...mercator, centerLat: 84, zoom: 1 };
const poleBounds = geo.mapBounds({ ...poleDrag, ...geo.constrainMercator(poleDrag) });
check('Mercator stops panning at the polar edge', near(poleBounds.top, 0, 1e-8));
check('km per pixel at the equator is finite',
  near(geo.kmPerPixel(equirect, 0),
    2 * Math.PI * geo.MARS_RADIUS_KM / geo.worldWidth(equirect), 1e-9));
check('haversine is symmetric',
  near(geo.haversineKm(10, 20, 30, 40), geo.haversineKm(30, 40, 10, 20), 1e-9));
check('niceStep uses 1-2-5', geo.niceStep(3) === 2 && geo.niceStep(7) === 5);

const fitted = { ...equirect, zoom: -1, centerLon: 0, centerLat: 0 };
const plane = geo.mapBounds(fitted);
check('flat mode rejects coordinates outside its single world',
  geo.unproject(fitted, plane.left - 1, fitted.height / 2) === null);
const seam = geo.projectedPaths(fitted, [[179, 0], [-179, 1]]);
check('outline splits correctly at map seam', seam.length === 2 &&
  seam.every(path => Math.abs(path[1].x - path[0].x) < 5));
const mercFit = { ...fitted, projection: 'mercator' };
const mercBounds = geo.mapBounds(mercFit);
check('Mercator has real edges and excludes polar caps',
  geo.unproject(mercFit, mercFit.width / 2, mercBounds.top - 1) === null &&
  !geo.project(mercFit, 0, 89).visible);

const captions = require('./map/labels.js');
const frame = { left: 0, top: 0, right: 200, bottom: 160 };
const options = captions.positions({x: 110, y: 70}, 80, 15, true);
check('regional caption uses the centre when clear', captions.choose(options, [], frame, true).centered);
const moved = captions.choose(options, [options[0].box], frame, true);
check('ordinary captions avoid occupied boxes', moved && !moved.centered);
const pathCaption = captions.alongPath([[{x: 20, y: 40}, {x: 180, y: 70}]], 50, 15, frame);
check('an outlined feature can use a readable line-aligned caption', pathCaption.along && pathCaption.angle > 0);

console.log(passed + ' passed');
if (process.exitCode) process.exit(process.exitCode);
