#!/usr/bin/env node
/* Node-side checks for the Venus label projection.  No browser or server. */
'use strict';

const assert = require('assert');
const path = require('path');
const V = require(path.join(__dirname, 'venus', 'projection.js'));

function close(a, b, epsilon = 1e-9) {
  assert.ok(Math.abs(a - b) <= epsilon, `${a} != ${b}`);
}

// Identity body axes, camera on the +x axis, north up.
const report = {
  body_axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  screen: { right: [0, 1, 0], up: [0, 0, 1], view: [1, 0, 0] },
  sun: [1, 0, 0],
  subsolar: { lon: 0, lat: 0 },
};
const width = 1000;
const rf = V.RADIUS_FRACTION;

const center = V.projectLonLat(0, 0, report, width, rf);
close(center.x, 500);
close(center.y, 500);
close(center.depth, 1);

const east = V.projectLonLat(90, 0, report, width, rf);
close(east.x, 500 + width * rf);
close(east.y, 500);
close(east.depth, 0);

const north = V.projectLonLat(0, 90, report, width, rf);
close(north.x, 500);
close(north.y, 500 - width * rf);

const far = V.projectLonLat(180, 0, report, width, rf);
close(far.depth, -1);

// The terminator sits at 90 degrees from the subsolar point.
close(V.litLonLat(0, 0, report), 1);
close(V.litLonLat(90, 0, report), 0);
assert.ok(V.litLonLat(-100, 0, report) < 0);

// Body vectors are unit length and follow east-positive lon.
const vector = V.bodyVector(90, 0);
close(vector[0], 0);
close(vector[1], 1);
close(V.dot(vector, vector), 1);

// A tilted body axis still projects a unit vector into the disk.
const tilted = {
  body_axes: [[1, 0, 0], [0, 0, 1], [0, -1, 0]],
  screen: { right: [0, 1, 0], up: [0, 0, 1], view: [1, 0, 0] },
  sun: [1, 0, 0],
  subsolar: { lon: 0, lat: 0 },
};
const pole = V.projectLonLat(0, 90, tilted, width, rf);
close(pole.x, 500 - width * rf);
close(pole.y, 500);
close(pole.depth, 0);

const sub = V.subSolar(report, width, rf);
close(sub.x, 500);
close(sub.y, 500);

console.log('venus projection: ok');
