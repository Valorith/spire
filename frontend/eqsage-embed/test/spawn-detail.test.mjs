import assert from 'node:assert/strict';
import test from 'node:test';
import { belowSpawnDetail } from '../src/viewer/helpers/spawnPlacement.js';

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
