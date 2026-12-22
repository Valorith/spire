import assert from 'node:assert/strict';
import test from 'node:test';
import { belowSpawnDetail, idleTooSmall, spawnRingScale } from '../src/viewer/helpers/spawnPlacement.js';

test('zone detail responds to body scale, zoom, distance and long horizontal silhouettes', () => {
  const bounds = { pass: true, localHeight: 6, localSpan: 4 };
  assert.ok(belowSpawnDetail(bounds, 1, 3500, 1000));
  assert.ok(!belowSpawnDetail(bounds, 1, 3000, 1000));
  assert.ok(!belowSpawnDetail(bounds, 2, 3500, 1000));
  assert.ok(!belowSpawnDetail(bounds, 1, 3500, 1500));
  assert.ok(!belowSpawnDetail({ ...bounds, localSpan: 15 }, 1, 3500, 1000));
  assert.ok(!belowSpawnDetail({ ...bounds, pass: false }, 1, 3500, 1000));
  assert.ok(!belowSpawnDetail(undefined, 1, 3500, 1000));
});

test('selection rings fit sloped floors and asymmetric panels without growing on refocus', () => {
  // A perspective view with projected coordinates x / z and y / z.
  const matrix = { m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0] };
  const edges = { left: -1, right: 1, bottom: -1, top: 1 };
  const center = { x: 0, y: 0, z: 4 };
  const vertices = [-2, 0, 0, 2, 0, 0, 0, -0.5, -2, 0, 0.5, 2];
  assert.equal(spawnRingScale(vertices, center, matrix, edges), 1);
  assert.equal(spawnRingScale(vertices, { ...center, y: -3 }, matrix, edges), 0.4);
  assert.equal(spawnRingScale(vertices, center, matrix, { ...edges, right: 0.25 }), 0.5);
  assert.equal(spawnRingScale(vertices, center, matrix, { ...edges, left: -0.125 }), 0.25);
});

test('idle motion stops only while a body is a few pixels tall', () => {
  const bounds = { pass: true, localHeight: 6 };
  assert.ok(idleTooSmall(bounds, 1, 600, 1000));
  assert.ok(!idleTooSmall(bounds, 1, 450, 1000));
  assert.ok(idleTooSmall(bounds, 1, 450, 1000, true));
  assert.ok(!idleTooSmall(bounds, 1, 390, 1000, true));
  assert.ok(!idleTooSmall({ ...bounds, pass: false }, 1, 600, 1000));
});
