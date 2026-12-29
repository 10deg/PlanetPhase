'use strict';

const assert = require('node:assert/strict');
const tags = require('./map/feature-tags.js');
const labels = require('./map/labels.js');
const rows = [
  {id: '1296', class: 'crater', name_en: 'Copernicus', name_zh: '哥白尼', lon: -20.08, lat: 9.62, diameter_km: 93},
  {id: 'L1', class: 'lunar100', name_en: 'Moon', lon: 0, lat: 0, diameter_km: 3474.8},
  {id: 'dome:Test:2:1', class: 'dome', name_en: 'Test', lon: 2, lat: 1, diameter_km: 9},
];
const catalogue = new Map(rows.map(row => [row.id, row]));
const plan = tags.initial();
const group = plan.groups[0];
group.ids = [...catalogue.keys()];
group.order = group.ids.slice().reverse();
group.sort = 'size';
plan.groups.push({...group, name: '下弦月', ids: ['1296'], order: ['1296'], shape: 'star', enabled: false});
plan.order.unshift('下弦月');
assert.deepEqual(tags.members(group, catalogue), ['L1','1296', rows[2].id]);
assert.deepEqual(tags.groups(plan).map(g => g.name), plan.order);
const file = tags.encode(plan, 'moon', catalogue);
assert.equal(file.version, 4);
assert.equal(file.features[1].lunar100, 1);
const result = tags.decode(JSON.parse(JSON.stringify(file)), 'moon', catalogue);
assert.deepEqual(result.groups, plan.groups);
assert.deepEqual(result.order, plan.order);
assert.deepEqual(tags.encode(result, 'moon', catalogue), file);
assert.throws(() => tags.decode(file, 'mars', catalogue), /当前天体/);
assert.throws(() => tags.decode({...file, features: [...file.features, file.features[0]]}, 'moon', catalogue), /重复/);
assert.throws(() => tags.decode({...file, tags: [{...file.tags[0], color: 'bad'}]}, 'moon', catalogue), /样式/);
assert.throws(() => tags.decode({...file, tags: [{...file.tags[0], manualOrder: [900]}, file.tags[1]]}, 'moon', catalogue), /无效/);
const old = {...file, version: 1, manualOrder: undefined, creationOrder: undefined,
  features: [{...file.features[0], tags: ['观测计划']}]};
const imported = tags.decode(old, 'moon', catalogue);
const noId = {...file.features[2], lon: 2.0000051};
assert.deepEqual(tags.decode({...old, features: [noId]}, 'moon', catalogue).groups[0].ids, [rows[2].id]);
assert.throws(() => tags.decode({...old, features: [{...noId, lon: 2.1}]}, 'moon', catalogue), /找不到/);
tags.merge(imported, result);
tags.merge(imported, result);
assert.equal(imported.groups.length, 2);
assert.deepEqual(imported.groups[0].ids, group.ids);
assert.equal(imported.groups[1].shape, 'star');
assert.deepEqual(imported.groups[0].order, ['1296', rows[2].id, 'L1']);
const frame = {left: 10, top: 10, right: 110, bottom: 60};
const anchor = labels.edgeAnchor([
  [{x: 40, y: 30}, {x: 75, y: 30}], [{x: -50, y: 50}, {x: 150, y: 50}],
], frame);
assert.ok(anchor.visible && Math.abs(anchor.x - 60) < 1e-8 && anchor.y === 50);
assert.equal(labels.edgeAnchor([[{x: 100, y: 50}, {x: 199, y: 50}]], frame), null);
assert.equal(labels.edgeAnchor([[{x: -1, y: 0}, {x: -1, y: 80}]], frame), null);
console.log('Feature tag exchange, catalogue sorting and clipped label anchors passed');
