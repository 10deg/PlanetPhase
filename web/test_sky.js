/* Offline checks of the sky projections, the limb and the leader layout. */
'use strict';

const assert = require('node:assert/strict');
const S = require('./map/sky.js');
const P = require('./map/sky-projection.js');
const Saturn = require('./map/saturn.js');
const O = require('./map/observation.js');
const G = require('./map/geo.js');
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-8, x + ' ≠ ' + y);

const pano = S.projection('panorama', true, 900, 600);
near(pano.point(180, 0).x, 450);
near(pano.point(180, 0).y, 300);
assert.ok(pano.point(90, 45).x < 450 && pano.point(90, 45).y < 300);
const eq = S.projection('equidistant', true, 900, 600);
const area = S.projection('equal-area', true, 900, 600);
near(eq.radius(0), eq.r / 2);
near(area.radius(0), area.r / Math.sqrt(2));
for (const p of [eq, area]) {
  near(p.point(90, 90).x, p.cx);
  near(p.point(90, 90).y, p.cy);
  near(p.point(0, 0).y, p.cy - p.radius(0));
  near(p.point(90, 0).x, p.cx - p.radius(0));
  near(p.point(270, 0).x, p.cx + p.radius(0));
  near(p.point(180, -90).y, p.cy + p.r);
  const upper = S.projection(p.type, false, 900, 600);
  near(upper.radius(0), upper.r);
  for (const az of [0, 90, 120, 270]) {
    const a = p.point(az, 0), b = p.point(az, 10);
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    near((b.x - a.x) / d, Math.sin(a.rotation));
    near((b.y - a.y) / d, -Math.cos(a.rotation));
  }
}
for (const heading of ['east', 'west']) {
  const az = heading === 'east' ? 90 : 270;
  for (const below of [false, true]) {
    const view = (z = 1, offset) => P.projection('horizon', below, 1138, 546, z, null, offset, heading);
    const dome = view();
    for (const d of [-90, -45, 0, 45, 90]) {
      const base = dome.point((az + d) % 360, 0);
      near(base.x, dome.cx + d * dome.r / 90);
      near(base.y, dome.cy);
      assert.equal(base.excluded, false);
    }
    for (const alt of [0, 5, 15, 60, 90]) {
      const rim = dome.point(az - 90, alt);
      near(Math.hypot(rim.x - dome.cx, rim.y - dome.cy), dome.r);
      near(dome.point(az, alt).y, dome.cy - alt * dome.r / 90);
    }
    assert.ok(dome.point(az + 180, 34).excluded);
    assert.equal(dome.point(az, -6).excluded, !below);
    const anchor = dome.point(az + 20, 2);
    const target = {x: 560, y: 272};
    const close = view(600, P.translate(dome, anchor, target, 600));
    const p = close.point(az + 20, 2);
    near(p.x, target.x);
    near(p.y, target.y);
    near(p.rotation, anchor.rotation);
    near(P.angle(close.unproject(p.x, p.y), P.ray(az + 20, 2)), 0);
  }
}
const tangent = G.globeBasis(0, 0);
// The same sky angle rotates a cached disc and the interactive camera.
const row = {north_angles_deg: {pole: 64, celestial: -30}};
near(S.miniRotation(row, 'projection', .71), .71);
near(S.miniRotation(row, 'zenith', .71), 0);
near(S.miniRotation(row, 'north', .71), Math.PI/6);
near(S.miniRotation({}, 'planet-north', .71), 0); // radially symmetric Sun
const tilted = S.rotatedBasis(tangent, 64 * Math.PI/180);
const aligned = S.rotatedBasis(tilted, S.miniRotation(row, 'planet-north', .71));
for (const k of ['east', 'north', 'up']) {
  for (let i = 0; i < 3; i++) near(aligned[k][i], tangent[k][i]);
}
near(O.dot(tilted.east, tangent.north), Math.sin(64 * Math.PI/180));
near(O.sunAngle(tangent, tangent.east), 0);
near(O.sunAngle(tangent, tangent.north), -Math.PI / 2);
assert.equal(O.sunAngle(tangent, tangent.up), null);
const ray = [0, .6, .8];
near(O.sunAngle({...tangent, east: [0, -1, 0]}, ray), Math.atan2(-.8, -.6));
near(O.sunAngle({...tangent, north: [0, 0, -1]}, ray), Math.atan2(.8, .6));
const light = S.lightVector({altitude_deg: 0, azimuth_deg: 350, illuminated: .75},
  {altitude_deg: 0, azimuth_deg: 10});
near(light[0], Math.sqrt(.75));
near(light[1], 0);
near(light[2], .5);
// A conjunction should never make a distant planet look larger than the Sun.
const small = {id:'mercury', at:{x:0, y:0}, actualRadius:.01};
const close = {id:'venus', at:{x:3.5, y:0}, actualRadius:.1};
const large = {id:'moon', at:{x:25.25, y:0}, actualRadius:20};
const sun = {id:'sun', at:{x:6, y:0}, actualRadius:.75};
for (const r of [1.5, 2]) {
  near(S.iconRadius(small, [small], r), r);
  for (const id of ['sun', 'moon']) {
    const body = {...sun, id, at:close.at};
    near(S.iconRadius(body, [small, body], r), 2 * r);
    near(S.iconRadius(small, [body, small], r), 1);
  }
}
near(S.iconRadius(small, [small, sun], 2), 1.5);
near(S.iconRadius(small, [small, close], 2), 1.5);
near(S.iconRadius(close, [close, small], 2), 1.5);
near(S.iconRadius(close, [small, close, large], 2), 1.25);
near(S.iconRadius(large, [small, close, large], 2), 20);
near(S.iconRadius({...small, actualRadius:5}, [close], 2), 5);
assert.deepEqual(small.at, {x:0, y:0});
const group = Array.from({length: 9}, (_, i) => ({at: pano.point(140 + i, 32), radius: .01}));
const anchors = structuredClone(group).map(t => t.at);
S.arrange(group, pano);
assert.deepEqual(group.map(t => t.at), anchors);
for (let i = 0; i < group.length; i++) {
  const p = group[i].pos;
  assert.ok(p.y < pano.cy);
  for (const {pos} of group.slice(0, i))
    assert.ok(Math.abs(p.x - pos.x) >= 49 || Math.abs(p.y - pos.y) >= 26);
}
for (const type of ['panorama', 'equidistant', 'equal-area']) {
  const focus = P.frame(359.998, 44);
  const narrow = P.projection(type, true, 800, 500, 18000, focus);
  const p = narrow.point(.001, 44);
  near(P.angle(narrow.unproject(p.x, p.y), P.ray(.001, 44)), 0);
  near(narrow.diameter(1800) / narrow.diameter(9), 200);
  const at = narrow.point(359.998, 44 + 10/3600);
  assert.ok(Math.abs((250-at.y)/narrow.diameter(10) - 1) < 1e-8);
  const before = narrow.unproject(310, 295);
  const moved = P.translate(narrow, {x:310, y:295}, {x:320, y:380}, 42000);
  const view = P.projection(type, true, 800, 500, 42000, focus, moved);
  near(P.angle(view.unproject(320, 380), before), 0);
  for (const below of [true, false]) {
    const full = P.projection(type, below, 1138, 546);
    const start = {x:594, y:348}, end = {x:724, y:418};
    const pan = P.translate(full, start, end, 1);
    const dragged = P.projection(type, below, 1138, 546, 1, null, pan);
    const pinch = P.translate(dragged, end, start, 4);
    const enlarged = P.projection(type, below, 1138, 546, 4, null, pinch);
    for (const [az,alt] of [[15,10],[140,12],[310,-20],[285,50],[0,0],[359.999,89.99]]) {
      const a = full.point(az,alt), b = dragged.point(az,alt), c = enlarged.point(az,alt);
      near(b.x-a.x, 130);
      near(b.y-a.y, 70);
      near(b.rotation, a.rotation);
      near(c.x - start.x, 4 * (b.x - end.x));
      near(c.y - start.y, 4 * (b.y - end.y));
    }
  }
}
near(P.angle(P.ray(359.99, 0), P.ray(.01, 0)) * 180 / Math.PI, .02);
// A two-band map with a red north and blue south tests the latitude
// convention, the oblate outline and the projected pole direction.
{
  const map = {width: 2, height: 2, data: new Uint8ClampedArray([
    200,0,0,255, 200,0,0,255, 0,0,200,255, 0,0,200,255,
  ])};
  const image = {width:201, height:201, data:new Uint8ClampedArray(201*201*4)};
  const pixel = (x, y, channel = 3) => image.data[4*((100-y)*201 + 100+x) + channel];
  const basis = {east:[0,1,0], north:[0,0,1], up:[1,0,0]};
  S.paintJupiter(image, map, basis, [1,0,0], true);
  assert.equal(pixel(97, 0), 255);
  assert.equal(pixel(0, 97), 0);
  assert.ok(pixel(0, 60, 0) > pixel(0, 60, 2));
  assert.equal(pixel(0, 60, 0), pixel(0, -60, 2));
  image.data.fill(0);
  S.paintJupiter(image, map, {east:[0,0,1], north:[0,-1,0], up:[1,0,0]}, [1,0,0], false);
  assert.equal(pixel(97, 0), 0);
  assert.equal(pixel(0, 97), 255);
  assert.ok(pixel(60, 0, 0) > pixel(60, 0, 2));
}
// A ray in the Cassini division is dimmer than either main ring. When
// viewed edge-on the wings disappear; crossing the plane swaps near/far.
const size = 501, half = 250;
function ring(z) {
  const image = {width:size, height:size, data:new Uint8ClampedArray(size*size*4)};
  Saturn.paint(image, {pole:[0, Math.sqrt(1-z*z), z]}, [0,0,1], false);
  return (x,y,channel=3) => image.data[4*((half-y)*size + half+x) + channel];
}
const face = ring(.4), reverse = ring(-.4), edge = ring(0);
const km = distance => Math.round(distance / 136770 * size/2);
assert.ok(face(km(110000),0) > 230 && face(km(128000),0) > 180);
assert.ok(face(km(120000),0) < 30);
assert.ok(edge(km(110000),0) === 0);
assert.ok(face(0,-75,2) > face(0,75,2));
assert.equal(face(0,-75,2), reverse(0,75,2));
console.log('Angular sizes, sky zoom, labels, Jupiter cloud bands and Saturn ring occultations passed');
