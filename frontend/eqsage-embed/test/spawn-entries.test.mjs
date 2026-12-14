import test from 'node:test';
import assert from 'node:assert/strict';
import { dropSpawnEntry, makeSpawnEntry, splitChances } from '../src/components/spire/nav-bar/spawn-nav/spawn-entries.js';

const entry = (id, chance) => makeSpawnEntry(23, { id }, chance);
const chances = rows => rows.map(row => row.chance);

test('NPC drops rebalance one roll, preserving disabled entries and the original draft', () => {
  const original = [entry(1, 75), entry(2, 25), entry(3, 0)];
  const draft = dropSpawnEntry(23, original, { id: 4 });
  assert.deepEqual(chances(draft), [50, 17, 0, 33]);
  assert.deepEqual(chances(splitChances(draft, 4, 60)), [30, 10, 0, 60]);
  assert.deepEqual(chances(original), [75, 25, 0]);
  assert.equal(dropSpawnEntry(23, original, { id: 1 }), original);
});

test('new NPCs inherit shared restrictions and leave conditional or weighted rolls intact', () => {
  const night = { ...entry(1, 100), min_time: 18, max_time: 6, content_flags: 'event' };
  const draft = dropSpawnEntry(23, [night], { id: 2 });
  assert.deepEqual(chances(draft), [50, 50]);
  assert.equal(draft[1].min_time, 18);
  assert.equal(draft[1].content_flags, 'event');
  const mixed = [{ ...night, chance: 60 }, entry(2, 40)];
  assert.deepEqual(chances(dropSpawnEntry(23, mixed, { id: 3 })), [60, 40, 50]);
  assert.deepEqual(chances(dropSpawnEntry(23, [entry(1, 3), entry(2, 1)], { id: 3 })), [3, 1, 2]);
});
