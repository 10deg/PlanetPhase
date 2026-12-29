/* Check shared projection, phase pixels and elevation palette behaviour offline. */
'use strict';

const assert = require('node:assert/strict');
const O = require('./map/observation.js');
const G = require('./map/geo.js');

for (const body of ['moon', 'mercury', 'venus', 'mars']) {
  const view = {zoom: 1, x: .02, y: -.03};
  O.zoomPhase(body, view, 2, .15, -.12);
  assert.ok(Math.abs((.15 - view.x) / view.zoom - .13) < 1e-10);
  assert.ok(Math.abs((-.12 - view.y) / view.zoom + .09) < 1e-10);
  O.zoomPhase(body, view, 20, 0, 0);
  assert.equal(view.zoom, body === 'moon' ? 10 : 8);
  O.zoomPhase(body, view, 0, 0, 0);
  assert.equal(view.zoom, body === 'moon' ? .1 : .6);
}

const basis = G.globeBasis(45, 20);
const camera = {
  width: 400, height: 400, projection: 'observe', observationBasis: basis,
  globe: { zoom: 1.7 }, diskCenter: { x: 177, y: 215 }, radiusKm: 2439.4,
};
const center = G.project(camera, 45, 20);
assert.ok(Math.abs(center.x - 177) < 1e-9 && Math.abs(center.y - 215) < 1e-9);
for (const [lon, lat] of [[40, 45], [80, 20], [15, -20]]) {
  const p = G.project(camera, lon, lat);
  const back = G.unproject(camera, p.x, p.y);
  assert.ok(Math.abs(back.lon - lon) < 1e-9);
  assert.ok(Math.abs(back.lat - lat) < 1e-9);
}
assert.equal(G.project(camera, 225, -20).visible, false);
assert.equal(G.kmPerPixel(camera, 0), camera.radiusKm / G.globeRadius(camera));
const poleUp = O.planetNorthBasis({ up: basis.up, east: basis.north, north: basis.east.map(n => -n) });
const polePoint = G.project({ ...camera, globe: { zoom: 1 }, observationBasis: poleUp }, 45, 90);
assert.ok(polePoint.visible && Math.abs(polePoint.x - center.x) < 1e-9 && polePoint.y < center.y);

function paint(planet, sun, overrides = {}) {
  const image = { width: 25, height: 25, data: new Uint8ClampedArray(25 * 25 * 4) };
  const surface = { width: 2, height: 1, data: new Uint8ClampedArray([180, 180, 180, 255, 180, 180, 180, 255]) };
  return O.paint(image, {
    planet, sun, basis, surface, cx: 12.5, cy: 12.5, radius: 10, brightness: 1,
    darkside: 0, reliefRange: planet === 'mars' ? null : [-6000, 5000], ...overrides,
  }).data;
}

const at = (data, x, y = 12) => [...data.slice((y * 25 + x) * 4, (y * 25 + x) * 4 + 4)];
// A local lunar strip may straddle 180°. Either side must sample the strip,
// while the rest of the disk continues to use the global image.
const strip = {
  pixels: {width: 2, height: 1, data: [25, 30, 40, 255, 75, 80, 90, 255]},
  bounds: {west: 168, east: 192, north: 8, south: -8},
};
const wrapped = paint('moon', null, {basis: G.globeBasis(180, 0), phaseLighting: false, detail: strip});
assert.deepEqual(at(wrapped, 11), [25, 30, 40, 255]);
assert.deepEqual(at(wrapped, 13), [75, 80, 90, 255]);
assert.deepEqual(at(wrapped, 16), [180, 180, 180, 255]);
for (const planet of ['moon', 'mercury', 'venus', 'mars']) {
  const half = paint(planet, basis.east);
  assert.deepEqual(at(half, 0), [0, 0, 0, 0]);
  assert.deepEqual(at(half, 8), [0, 0, 0, 255]);
  assert.ok(at(half, 16)[0] > 50);
  const full = paint(planet, basis.up);
  assert.ok(at(full, 12)[0] > 150);
  const newPhase = paint(planet, basis.up.map((x) => -x));
  assert.deepEqual(at(newPhase, 12), [0, 0, 0, 255]);
}
// The full Moon has no artificial radial falloff. At grazing incidence a
// ridge can shadow a level point even though its local normal faces the Sun.
const faceOn = G.globeBasis(0, 0);
const fullMoon = paint('moon', faceOn.up, {basis: faceOn});
assert.equal(at(fullMoon, 12)[0], at(fullMoon, 21)[0]);
function lunarRelief(ridge) {
  const width = 1024, height = width / 2;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data[4 * i] = 128;
  // Two cells wide, about 30 km from the centre point. No change in local slope.
  for (let y = 0; y < height; y++) {
    for (let x = ridge; x < ridge + 2; x++) data[4 * (y * width + x)] += 10;
  }
  return {width, height, data};
}
const lowSun = [.03, Math.sqrt(1 - .03 ** 2), 0];
const ridge = {basis: faceOn, slopes: lunarRelief(514), darkside: .1};
assert.equal(at(paint('moon', lowSun, ridge), 12)[0], 18);
assert.equal(at(paint('moon', lowSun, {...ridge, darkside: 0}), 12)[0], 0);
assert.ok(at(paint('moon', [lowSun[0], -lowSun[1], 0], ridge), 12)[0] > 18);
assert.ok(at(paint('moon', [.2, Math.sqrt(.96), 0], ridge), 12)[0] > 18);
// The shadow of a ridge on the opposite side of the longitude seam is identical.
const seam = {basis: G.globeBasis(180, 0), slopes: lunarRelief(2), darkside: .1};
assert.equal(at(paint('moon', lowSun.map(v => -v), seam), 12)[0], 18);

// The simulated cloud top covers the ground only in optical phase mode.
const cloudy = paint('venus', basis.east, { syntheticClouds: true });
assert.notDeepEqual(cloudy, paint('venus', basis.east));
assert.deepEqual(at(cloudy, 8), [0, 0, 0, 255]);
assert.deepEqual(cloudy, paint('venus', basis.east, { syntheticClouds: true, surface: null }));
assert.deepEqual(paint('venus', basis.up, { syntheticClouds: true, phaseLighting: false }),
  paint('venus', basis.up, { phaseLighting: false }));
const clouds = O.venusClouds();
assert.equal(clouds, O.venusClouds());
for (let y = 0; y < clouds.height; y++) {
  const offset = y * clouds.width * 4;
  for (let channel = 0; channel < 3; channel++) {
    const first = offset + channel, last = first + 4 * (clouds.width - 1);
    assert.ok(Math.abs(clouds.data[first] - clouds.data[last]) <= 4);
  }
}
const brightened = paint('mercury', basis.east, { darkside: 0.25 });
assert.equal(at(brightened, 8)[0], 45);
assert.equal(at(brightened, 16)[0], at(paint('mercury', basis.east), 16)[0]);
const textureSettings = {
  surface: { width: 1, height: 1, data: [76, 122, 154, 255] }, phaseLighting: false,
};
// Switching to enhanced colour must survive Mercury's phase lighting.
assert.deepEqual(at(paint('mercury', basis.up, {surface: textureSettings.surface}), 12), [76, 122, 154, 255]);
for (const planet of ['mercury', 'venus', 'mars']) {
  assert.deepEqual(at(paint(planet, basis.east, textureSettings), 8), [76, 122, 154, 255]);
}

const demValue = 32768 - 6000;
const dem = { width: 1, height: 1, data: new Uint8ClampedArray([demValue >> 8, demValue & 255, 0, 255]) };
assert.equal(O.demSample(dem, 180, 90), -6000);
const cells = { width: 2, height: 1, data: [0, 0, 0, 255, 128, 0, 1, 255] };
assert.equal(O.demSample(cells, -90, 0), null);
assert.equal(O.demSample(cells, 90, 0), 0);
assert.equal(O.demEstimated(cells, 90, 0), true);
for (const projection of ['equirect', 'mercator']) {
  const flat = { width: 12, height: 10, tileSize: 4, zoom: 0, centerLat: 0, centerLon: 0, projection };
  const image = { width: 12, height: 10, data: new Uint8ClampedArray(12 * 10 * 4) };
  const colors = O.paletteTable('gray', false);
  const settings = { dem: cells, reliefRange: [-100, 100], colors, brightness: 1 };
  const pixel = (x, y) => [...image.data.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)];
  O.paintFlatElevation(image, flat, settings);
  assert.deepEqual(pixel(0, 5), [0, 0, 0, 0]);
  assert.deepEqual(pixel(4, 5), [24, 29, 38, 255]);
  assert.deepEqual(pixel(8, 5), [colors[1536], colors[1537], colors[1538], 255]);
  O.paintFlatElevation(image, { ...flat, centerLon: 180 }, settings);
  assert.deepEqual(pixel(8, 5), [24, 29, 38, 255]);
}
const linear = O.paletteTable('gray', false);
const soft = O.paletteTable('gray', false, 'linear', 0, 0.5);
const strong = O.paletteTable('gray', false, 'linear', 0, 2);
assert.ok(soft[0] > linear[0] && soft[3069] < linear[3069]);
assert.ok(strong[768] < linear[768] && strong[2304] > linear[2304]);
const log = O.paletteTable('gray', false, 'log');
const shifted = O.paletteTable('gray', false, 'linear', 0.25);
assert.ok(log[300] > linear[300] && shifted[0] > linear[0]);
assert.equal(O.paletteTable('gray', true, 'linear', 0.25)[1023 * 3], shifted[0]);
const shadeA = paint('venus', basis.up, { dem, colors: O.paletteTable('terrain', false) });
const shadeB = paint('venus', basis.east, { dem, colors: O.paletteTable('terrain', false), darkside: 0.5 });
assert.deepEqual(shadeA, shadeB);
const inverted = paint('venus', basis.up, { dem, colors: O.paletteTable('terrain', true) });
assert.deepEqual(at(shadeA, 12), [33, 48, 79, 255]);
const contrasted = paint('venus', basis.up, { dem, colors: O.paletteTable('terrain', false), contrast: 1.2 });
assert.deepEqual(at(contrasted, 12), [14, 32, 69, 255]);
assert.equal(at(contrasted, 2)[3], at(shadeA, 2)[3]);
assert.deepEqual(at(inverted, 12), [251, 239, 217, 255]);
assert.notDeepEqual(at(shadeA, 12), at(paint('venus', basis.up, { dem, colors: O.paletteTable('gray', false) }), 12));
for (const planet of ['mercury', 'venus']) {
  const colors = O.paletteTable('terrain', false);
  const settings = { dem, colors, phaseLighting: true };
  const half = paint(planet, basis.east, settings);
  assert.deepEqual(at(half, 8), [0, 0, 0, 255]);
  assert.ok(at(half, 16)[0] > 15);
  const flipped = paint(planet, basis.east.map(x => -x), settings);
  assert.deepEqual(at(flipped, 16), [0, 0, 0, 255]);
  assert.deepEqual(at(flipped, 8), at(half, 16));
  const reverse = O.paletteTable('terrain', true);
  const litReverse = paint(planet, basis.up, { ...settings, colors: reverse });
  assert.deepEqual(at(litReverse, 12), [251, 239, 217, 255]);
  const earthshine = paint(planet, basis.east, { ...settings, colors: reverse, darkside: 0.25 });
  assert.deepEqual(at(earthshine, 8), [63, 60, 54, 255]);
}
const terrain = {width: 8, height: 4, data: new Uint8ClampedArray(8 * 4 * 4)};
for (let i = 0; i < terrain.data.length; i += 4) terrain.data[i] = 128;
const sunlight = O.terrainShader(terrain, 3396.19, [1, 0, 0], null);
assert.equal(sunlight(0, 0), 1);
assert.equal(sunlight(180, 0), 0);
// A level synthetic surface must match the original phase, including the night floor.
for (const sun of [basis.east, basis.up]) {
  const slopeLight = O.terrainShader(terrain, 2439.4, sun, '', .55);
  const original = paint('mercury', sun, {darkside: .1});
  const generated = paint('mercury', sun, {darkside: .1, slopeLight});
  for (const x of [6, 12, 18]) assert.deepEqual(at(generated, x), at(original, x));
}
terrain.data[(2 * 8 + 5) * 4] = 132;
const eastLight = O.terrainShader(terrain, 2439.4, [0, 1, 0], '', .55);
const westLight = O.terrainShader(terrain, 2439.4, [0, -1, 0], '', .55);
assert.ok(westLight(0, 0) > eastLight(0, 0));
const grazing = direction => O.terrainShader(terrain, 3396.19, null, direction)(0, 0);
assert.ok(grazing('W') > grazing('E'));
console.log('observation projection, phase, terrain lighting and DEM palette: OK');
