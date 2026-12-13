import assert from 'node:assert/strict';
import test from 'node:test';
import { connectRegionBoxes } from '../sage/lib/s3d/bsp/region-pairs.js';

function pairs(group) {
  const edges = [];
  connectRegionBoxes(group, (i, j) => edges.push([Math.min(i, j), Math.max(i, j)]));
  return edges.sort(([i, j], [k, l]) => i - k || j - l);
}

test('region sweep retains original indices, face contacts and the containment tolerance', () => {
  const box = (minVertex, maxVertex) => ({ minVertex, maxVertex });
  const base = box([0, 0, 0], [100, 100, 100]);
  assert.deepEqual(pairs([box([100, 50, 10], [150, 120, 90]), base]), [[0, 1]]);
  assert.deepEqual(pairs([box([100, 100, 0], [200, 200, 100]), base]), []);
  assert.deepEqual(pairs([base, box([110, 40, 40], [120, 50, 50])]), [[0, 1]]);
  assert.deepEqual(pairs([base, box([110, 40, 40], [121, 50, 50])]), []);
});

test('region sweep agrees with an all-pairs search for flat and overlapping regions', () => {
  let seed = 77;
  const random = () => (seed = (seed * 16807) % 2147483647) % 61;
  const group = Array.from({ length: 260 }, (_, i) => {
    const minVertex = [random() - 30, i % 3 ? random() : 0, random() - 30];
    const maxVertex = minVertex.map((min, axis) => min + (axis === 1 && i % 3 === 0 ? 0 : random()));
    return { minVertex, maxVertex };
  });
  const inside = (a, b) => a.minVertex.every((low, k) => low + 20 >= b.minVertex[k]) &&
    a.maxVertex.every((high, k) => high <= b.maxVertex[k] + 20);
  const expected = [];
  for (const [i, a] of group.entries()) {
    for (let j = i + 1; j < group.length; j++) {
      const b = group[j];
      const overlap = a.minVertex.map((low, k) =>
        Math.min(a.maxVertex[k], b.maxVertex[k]) - Math.max(low, b.minVertex[k]));
      const face = overlap.includes(0) && overlap.filter(distance => distance > 0).length === 2;
      if (face || inside(a, b) || inside(b, a)) expected.push([i, j]);
    }
  }
  assert.deepEqual(pairs(group), expected);
});
