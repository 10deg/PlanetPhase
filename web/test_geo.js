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
const fine = geo.equirectTileRange(equirect, equirect.zoom + 2);
const topLeft = geo.equirectTileRect(equirect, fine, fine.x0, fine.y0);
const bottomRight = geo.equirectTileRect(equirect, fine, fine.x1, fine.y1);
check('small tiles on high-DPI displays still cover the full viewport',
  fine.z === range.z + 2 && fine.screenTile === range.screenTile / 4 &&
  topLeft.x <= 0 && topLeft.y <= 0 && bottomRight.x + bottomRight.w >= equirect.width &&
  bottomRight.y + bottomRight.h >= equirect.height);

check('equirect fit places both poles at the viewport edges',
  near(geo.worldWidth({...equirect, zoom: geo.fitZoom(equirect)}) / 2, equirect.height, 1e-8));
for (const [width, height] of [[1200, 700], [700, 1200], [812.5, 610.25], [960, 960]]) {
  const view = {...mercator, width, height, centerLat: 0, centerLon: 0};
  view.zoom = geo.fitZoom(view);
  const frame = geo.mapBounds(view);
  check('Mercator covers the viewport at fit ' + width + '×' + height,
    near(frame.width, Math.max(width, height), 1e-8) && frame.left <= 1e-8 && frame.top <= 1e-8 &&
    [0.5, width - 0.5].every(x => [0.5, height - 0.5].every(y => geo.unproject(view, x, y))));
  const dx = geo.project(view, .001, 0).x - width / 2;
  const dy = height / 2 - geo.project(view, 0, .001).y;
  check('Mercator preserves scale at the equator ' + width + '×' + height, near(dx, dy, 1e-8));
}
const oldMercator = { ...mercator, width: 842, height: 746, centerLat: -40.1736, zoom: -1.149 };
const overview = geo.mapBounds({ ...oldMercator, ...geo.constrainMercator(oldMercator) });
check('old Mercator view fills the width and stops at the southern edge',
  near(overview.width, 842, 1e-8) && near(overview.top + overview.height, 746, 1e-8));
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
const autoMoon = captions.lunarLayout(680, Math.PI * 300 ** 2, 0);
check('disk type and density scale with apparent lunar area',
  autoMoon.font === 10 && autoMoon.labels === 43 && autoMoon.density === .58);
const normalMoon = captions.lunarLayout(1000, 1, 13, .5);
const denseMoon = captions.lunarLayout(1000, 1, 13, 1.5);
check('lunar density slider at the centre and MAX',
  normalMoon.labels === 30 && normalMoon.minRadius === 1.5 && normalMoon.outlineRadius === 9 &&
  denseMoon.labels === 300 && denseMoon.minRadius === .15);
check('satellite crater name and suffix match Tsukikage',
  captions.craterName('阿贝坑B', 'Abbe B', false) === '阿贝 B' &&
  captions.craterName('阿贝 B坑', 'Abbe B', true) === '阿贝 B坑' &&
  captions.craterName('哥白尼', 'Copernicus', true) === '哥白尼坑');
const moonRows = [
  {feature: {name_zh: '弗拉姆斯蒂德坑P', diameter_km: 112, class: 'crater'}, satellite: 'P'},
  {feature: {name_zh: '第谷', diameter_km: 85, class: 'crater'}, point: {depth: .7}},
  {feature: {name_zh: '开普勒', diameter_km: 31, class: 'crater'}, point: {depth: .9}},
];
check('landmarks outrank larger satellites on the full Moon',
  captions.lunarOrder(moonRows, true, 1).map(row => row.feature.name_zh).join('/') === '第谷/开普勒/弗拉姆斯蒂德坑P');
const colour = id => captions.classColour({id, colour: '#123456'});
for (const [id, expected] of Object.entries({
  crater: '#a8c6e8', mons: '#dcc98a', dorsum: '#bfa886', rupes: '#d4a179',
  vallis: '#c8a0d4', catena: '#9aa8cc', palus: '#a9b47a', albedo: '#c9c9dc',
})) check(id + ' matches the Moon palette', colour(id) === expected);
check('Mercury descriptor codes resolve by English term',
  captions.classColour({id: 'aa', label_en: 'Crater, craters'}) === colour('crater'));
check('related landforms use the same palette across planets',
  colour('chasma') === colour('vallis') && colour('fossa') === colour('rima') &&
  colour('planitia') === colour('mare') && colour('tholus') === colour('dome'));
check('custom classes keep their catalogue colour', colour('custom') === '#123456');
const crater = captions.labelColours('crater', colour('crater'), false);
check('crater text is brighter than its blue marker and rim',
  crater.ink === '#e6f4ff' && crater.marker === '#a8c6e8' && crater.rim === crater.marker);
const highlighted = captions.labelColours('mons', colour('mons'), true);
check('highlight keeps the class hue for the rim, marker and glow',
  highlighted.ink === '#ffffff' && highlighted.marker === colour('mons') &&
  highlighted.glow === highlighted.marker && highlighted.rim === highlighted.marker);
const plain = captions.labelColours('crater', null, false, '#112233', '#334455');
check('disabling colours honours both custom inputs',
  plain.ink === '#112233' && plain.marker === plain.ink && plain.rim === '#334455');

const frame = { left: 0, top: 0, right: 200, bottom: 160 };
const options = captions.positions({x: 110, y: 70}, 80, 15, true);
check('regional caption uses the centre when clear', captions.choose(options, [], frame, true).centered);
const moved = captions.choose(options, [options[0].box], frame, true);
check('ordinary captions avoid occupied boxes', moved && !moved.centered);
const pathCaption = captions.alongPath([[{x: 20, y: 40}, {x: 180, y: 70}]], 50, 15, frame);
check('an outlined feature can use a readable line-aligned caption', pathCaption.along && pathCaption.angle > 0);

check('the short route across the seam uses the selected planet radius',
  near(geo.haversineKm(179, 0, -179, 0, 6051.8), 6051.8 * Math.PI / 90, 1e-9));
const curved = captions.pathCaption([[{x: 20, y: 40}, {x: 180, y: 70}]], '峡谷', 12,
  {measureText: () => ({width: 12})}, frame);
check('each glyph follows the path in reading order',
  curved?.spots.length === 2 && curved.spots[1].x > curved.spots[0].x && curved.spots[1].y > curved.spots[0].y);
const catalogue = [
  {class: 'crater', diameter_km: 240}, {class: 'crater', diameter_km: 8, priority: true},
  {class: 'valley', diameter_km: 32},
];
const kept = captions.densityGateSet(catalogue, 0.5);
check('sparse labels retain priority within each class',
  kept.size === 2 && kept.has(catalogue[1]) && kept.has(catalogue[2]));
const flatFeature = {class: 'crater', diameter_km: 140, contrast: 5, relief: 10};
const bright = {class: 'crater', diameter_km: 70, contrast: 95, relief: 10};
const deep = {class: 'crater', diameter_km: 70, contrast: 5, relief: 90};
check('a distinctive optical feature and high local relief can both displace a larger flat feature',
  [deep, bright].every(f => captions.densityGateSet([flatFeature, f], .5).has(f) &&
    captions.labelScore(f, 35) > captions.labelScore(flatFeature, 70)));
check('the elevation view reorders the same visible features by local relief',
  captions.densityGateSet([bright, deep], .5, true).has(deep) &&
  captions.labelScore(deep, 35, true) > captions.labelScore(bright, 35, true));

const namingFeatures = [
  {kind: 'Planitia, planitiae', name_en: 'Caloris Planitia'},
  {kind: 'Mons, montes', name_en: 'Caloris Montes'},
  {kind: 'Vallis, valles', name_en: 'Valles Marineris', name_zh: '水手谷'},
  {kind: 'Rupes, rupēs', name_en: 'Enterprise Rupēs'},
  {kind: 'Crater, craters', name_en: 'Sholem Aleichem'},
  {kind: 'Albedo Feature', name_en: 'Solitudo Hermae Trismegisti'},
  {kind: 'Terra, terrae', name_en: 'Aphrodite Terra', name_zh: '测试高地'},
  {kind: 'Patera, paterae', name_en: 'Payne-Gaposchkin Patera'},
];
const displayNames = captions.catalogueNames(namingFeatures, true);
const display = (i, zoom, mode = 'smart', lang = 'en') =>
  captions.captionVariants(displayNames.get(namingFeatures[i]), lang, mode, zoom)[0].join('/');
check('names that collide keep distinct descriptors at all zooms',
  display(0, 1) === 'Caloris Pl.' && display(1, 1, 'proper') === 'Caloris M.');
check('smart names progress from proper name to type abbreviation to full name',
  display(2, 1) === 'Marineris' && display(2, 2) === 'V. Marineris' && display(2, 5) === 'Valles Marineris');
check('forced styles take precedence over zoom and preserve accents in full names',
  display(3, 1, 'full') === 'Enterprise Rupēs' && display(3, 7, 'abbr') === 'Enterprise R.' &&
  display(7, 5, 'proper') === 'Payne-Gaposchkin');
check('multiword proper names and albedo features remain intact',
  display(4, 1) === 'Sholem Aleichem' && display(5, 1) === 'Solitudo Hermae Trismegisti');
check('only Mars uses bilingual captions, with the short Chinese name first',
  display(2, 1, 'smart', 'both') === '水手谷/Marineris' &&
  !captions.catalogueNames(namingFeatures, false).get(namingFeatures[6]).zh);
check('caption choices do not mutate the searchable feature',
  namingFeatures[2].name_en === 'Valles Marineris' && Object.keys(namingFeatures[2]).length === 3);
const wrap = text => captions.balancedLines(text, part => part.length);
check('wrapping preserves hyphens and respects word boundaries',
  wrap('Payne-Gaposchkin').join('/') === 'Payne-/Gaposchkin' &&
  wrap('Solitudo Hermae Trismegisti').join('/') === 'Solitudo Hermae/Trismegisti' &&
  !wrap('Enterprise R.') && !wrap('Rachmaninoff'));
const contour = [{x: 10, y: 10}, {x: 110, y: 10}, {x: 110, y: 30}, {x: 10, y: 30}, {x: 10, y: 10}];
const axis = captions.centreline(contour);
check('long contours have a centreline, round or split contours fall back to horizontal',
  axis[0].x < axis.at(-1).x && axis.every(p => p.y === 20) &&
  !captions.centreline(contour.slice(1)) && !captions.centreline(contour.map(p => ({x: p.x / 5, y: p.y}))));
check('nearly vertical tracks do not turn a name on its side',
  !captions.pathCaption([[{x: 35, y: 15}, {x: 36, y: 115}]], 'Rupes', 11,
    {measureText: () => ({width: 8})}, frame));

const disk = { ...globe, globe: { lon: 0, lat: 0, zoom: 1 } };
const lunar = {...disk, height: 800, radiusFraction: .44, northUp: true,
  globe: {lon: 170, lat: 10, roll: 0, zoom: 1}};
assert.equal(geo.globeRadius(lunar), 352);
assert.deepStrictEqual(geo.dragGlobe(lunar, {x: 999, y: 0}, {x: 647, y: 352}),
  {lon: -100, lat: 89, roll: 0, zoom: 1});
assert.deepStrictEqual(geo.centreGlobe(lunar, -170, 20, .5),
  {lon: -180, lat: 15, roll: 0, zoom: 1});
const sameFrame = (a, b) => ['up', 'east', 'north'].every(axis =>
  geo.diskBasis(a)[axis].every((value, i) => near(value, geo.diskBasis(b)[axis][i], 1e-9)));
const grab = {x: 600, y: 315}, drop = {x: 725, y: 440};
for (const [lon, lat, roll] of [[31, 70, 0], [179, 12, -44], [-21, -90, 87], [71, 90, 0]]) {
  const start = {...disk, globe: {lon, lat, roll, zoom: 1}};
  const ground = geo.unproject(start, grab.x, grab.y);
  const moved = {...disk, globe: geo.dragGlobe(start, grab, drop)};
  const point = geo.project(moved, ground.lon, ground.lat);
  check('grabbed ground follows the pointer at ' + [lon, lat, roll],
    near(point.x, drop.x, 1e-8) && near(point.y, drop.y, 1e-8) && point.visible);
  const back = {...disk, globe: geo.dragGlobe(moved, drop, grab)};
  check('reversing an arc restores the entire orientation at ' + [lon, lat], sameFrame(start, back));
}
const mid = geo.diskCenter(disk), r = geo.globeRadius(disk);
const polar = {...disk, globe: {...disk.globe, lat: 80}};
const through = {...disk, globe: geo.dragGlobe(polar, mid, {x: mid.x, y: mid.y + r / 2})};
check('a 30 degree vertical drag crosses the pole without flipping screen right',
  near(through.globe.lat, 70, 1e-9) && near(Math.abs(through.globe.lon), 180, 1e-9) &&
  near(geo.diskBasis(through).east[1], 1, 1e-9));
const antipode = {...disk, globe: geo.centreGlobe(disk, 180, 0)};
check('the antipodal search result can be centred', geo.project(antipode, 180, 0).depth > .999999);
const limbDrag = {...disk, globe: geo.dragGlobe(disk, mid, {x: mid.x + 2*r, y: mid.y})};
check('dragging outside stops at the limb without breaking picking',
  near(geo.project(limbDrag, 0, 0).x, mid.x + r, 1e-8) &&
  geo.unproject(limbDrag, mid.x + r + 1, mid.y) === null);
const rolled = {...disk, globe: {...disk.globe, roll: 90}};
check('rolling in place changes the north vector used by both projections',
  near(geo.project(rolled, 0, 30).x, mid.x + r / 2, 1e-8) &&
  near(geo.unproject(rolled, mid.x + r / 2, mid.y).lat, 30, 1e-8));
const track = [[-50, 0], [50, 0]];
const lit = geo.projectedOutline(disk, track, false, [0, 1, 0]);
check('phase outlines stop at the terminator unless night labels are enabled',
  lit.length === 1 && near(lit[0][0].x, disk.width / 2, 1e-6) &&
  lit[0].every(p => p.x >= disk.width / 2) &&
  geo.projectedOutline(disk, track, false)[0][0].x < disk.width / 2);
const meridian = geo.projectedOutline(disk, [[70, -55], [70, 55]], false)[0];
check('sparse meridians follow the projected surface instead of crossing it as a chord',
  Math.max(...meridian.map(p => p.x)) > meridian[0].x + 100);
check('an arc behind the limb cannot link two visible segments',
  geo.projectedOutline(disk, [[80, 0], [100, 0], [80, 20]], false).length === 2);
const dateline = { ...disk, globe: { ...disk.globe, lon: 180 } };
const cut = [[180, -30], [-180, 30], [175, 25], [175, -25], [180, -30]];
const edge = geo.projectedOutline(dateline, cut, true).flat();
check('discard polygon closure along the antimeridian but retain actual line features',
  edge.length > 2 && edge.filter(p => near(p.x, disk.width / 2, 1e-6)).length === 2 &&
  geo.projectedOutline(dateline, cut.slice(0, 2), false).length === 1);
for (const [planet, radius, expected] of [
  ['mars', 3396.19, ['Luwuk', 'Poso']],
  ['mercury', 2439.4, ['Akademik Rupes', 'Challenger Rupes', 'Lorde', 'MacNicol']],
  ['venus', 6051.8, ['Daura Chasma']],
]) {
  const file = require('node:path').join(__dirname, '..', 'data', planet + '_features.json');
  // GitHub distributes the same catalogues in XZ containers.
  const features = require('node:fs').existsSync(file) ? require(file).features :
    JSON.parse(require('node:child_process').execFileSync(
      process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
      ['-c', 'import lzma,sys; sys.stdout.buffer.write(lzma.open(sys.argv[1]).read())', file + '.xz'],
      {encoding: 'utf8', maxBuffer: 8 * 1024 * 1024})).features;
  const hidden = features.filter(f => geo.detachedOutline(f, radius)).map(f => f.name_en).sort();
  check(planet + ' suppresses only outlines inconsistent with their centres',
    hidden.join(',') === expected.join(','), hidden);
}
const trace = {lon: 179, lat: 0, diameter_km: 80, outline: {type: 'LineString', coordinates: [[175, 0], [-176, 0]]}};
check('a sparse trace spanning the centre survives the distance check across 180°',
  !geo.detachedOutline(trace, 2439.4));
trace.outline.coordinates = [[-180, 0], [-179, 0]];
check('outline distances use the radius of the displayed body',
  !geo.detachedOutline(trace, 2439.4) && geo.detachedOutline(trace, 6051.8));

console.log(passed + ' passed');
if (process.exitCode) process.exit(process.exitCode);
