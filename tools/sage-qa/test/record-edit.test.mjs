import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeRecord, RecordConflict, requireUnchanged } from '../../../frontend/eqsage-embed/src/components/spire/record-edit.js';
import { createSpawnWriter, saveSpawnPosition } from '../../../frontend/eqsage-embed/src/components/spire/nav-bar/spawn-nav/spawn-edits.js';
import {
  newLocation, locationError, placeAt, positionOf, objectPlacement, locationApi,
} from '../../../frontend/eqsage-embed/src/components/spire/drawers/location-data.js';

const zone = { short_name: 'airplane', zoneidnumber: 71, version: 3 };
const point = { x: 12.625, y: -1.25, z: -41.375 };

test('placed records round-trip EQ positions and honor trap integer coordinates', () => {
  for (const kind of ['zonePoint', 'object', 'trap']) {
    const row = newLocation(kind, zone, []);
    assert.equal(row.version, 3);
    assert.equal(positionOf(kind, row), null);
    Object.assign(row, placeAt(kind, row, point));
    assert.deepEqual(positionOf(kind, row), kind === 'trap' ? { x: 13, y: -1, z: -41 } : point);
    if (kind === 'object') {
      assert.equal(row.zoneid, 71);
      assert.equal(row.xpos, -41.375);
    } else {
      assert.equal(row.zone, 'airplane');
      assert.equal(row.x, kind === 'trap' ? -41 : -41.375);
    }
  }
});

test('object transforms use EQ headings and distinct static and interactive scales', () => {
  const row = { xpos: 5, ypos: -9, zpos: 11, size_percentage: 150, type: 0, heading: 128, incline: 64 };
  const { x, y, z, scale, rotateY, rotateZ } = objectPlacement(row);
  assert.deepEqual([x, y, z, scale, rotateY, rotateZ], [-9, 11, 5, 1.5, 270, 45]);
  assert.equal(objectPlacement({ ...row, size_percentage: 0 }).scale, 1);
  assert.equal(objectPlacement({ ...row, type: 2, size: 1.25 }).scale, 1.25);
});

test('zone points reserve existing numbers and reject incomplete exits', () => {
  const rows = [{ id: 1, number: 1 }, { id: 2, number: 3 }];
  const row = newLocation('zonePoint', zone, rows);
  assert.equal(row.number, 2);
  Object.assign(row, placeAt('zonePoint', row, point));
  assert.ok(locationError('zonePoint', row, rows));
  row.target_zone_id = 19;
  assert.equal(locationError('zonePoint', row, rows), false);
  assert.ok(locationError('zonePoint', { ...row, width: 0 }, rows));
  assert.ok(locationError('zonePoint', { ...row, number: 1 }, rows));
  assert.ok(locationError('zonePoint', { ...row, min_expansion: 7, max_expansion: 6 }, rows));
});

test('approving a full-row patch preserves remote edits and blocks conflicts or changed identities', () => {
  const original = { id: 1, version: 3, zone: 'airplane', x: 5, trigger: 3 };
  const remote = { ...original, trigger: 4 };
  assert.deepEqual(mergeRecord(original, remote, { x: 8 }), { ...remote, x: 8 });
  assert.deepEqual(mergeRecord(original, remote, { trigger: 4 }), remote);
  assert.throws(() => mergeRecord(original, remote, { trigger: 9 }), RecordConflict);
  assert.throws(() => mergeRecord(original, { ...remote, version: -1 }, { x: 8 }), RecordConflict);
  assert.throws(() => mergeRecord(original, null, { x: 8 }), RecordConflict);
  assert.throws(() => requireUnchanged(original, remote), RecordConflict);
});

test('location saves guard zone membership, ignore relationships and recheck destructive operations', async () => {
  const original = { ...newLocation('object', zone, []), id: 123, objectname: 'CLOCK',
    xpos: 14, ypos: 12, zpos: 28, unknown_76: 81 };
  let stored = { ...original, unknown_76: 89, item: { id: 1 }, zone: { id: 33 } };
  let writes = 0;
  const api = locationApi({
    SpireApi: { cfg: () => [] }, SpireApiTypes: { ObjectApi: class {
      async getObject() { return { data: stored }; }
      async updateObject({ object }) { writes++; return { data: object }; }
      async deleteObject() { writes++; }
    } },
  }, 'object', zone);
  assert.deepEqual(await api.save(original, { ...original, xpos: 0 }), { ...original, xpos: 0, unknown_76: 89 });
  await assert.rejects(api.remove(original), RecordConflict);
  stored = { ...original, zoneid: 72 };
  await assert.rejects(api.save(original, { ...original, ypos: 2 }), RecordConflict);
  assert.equal(writes, 1);
});

test('a server-rounded spawn and newer unrelated values survive a queued edit', async () => {
  const original = { id: 8, zone: 'airplane', version: 3, spawngroup_id: 14, x: 1, y: 2, variance: 5 };
  let remote = { ...original, variance: 11, spawnentries: [{ npc_id: 7 }] };
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  const calls = [];
  const api = {
    async getSpawn2() { return { data: remote }; },
    async updateSpawn2({ spawn2 }) {
      calls.push(spawn2);
      await waiting;
      remote = { ...spawn2, x: Math.fround(spawn2.x) };
      return { data: remote };
    },
  };
  const results = [];
  const writer = createSpawnWriter({
    save: (row, saved) => saveSpawnPosition(api, row, saved),
    settled: (row, failed, conflict) => results.push({ row, failed, conflict }),
  });
  writer.change(original, { x: 1.1 });
  const first = writer.flush(original.id);
  writer.change(original, { y: 12 });
  release();
  await first;
  assert.deepEqual(calls, [{ ...original, x: 1.1, variance: 11 }, { ...original, variance: 11, x: Math.fround(1.1), y: 12 }]);
  assert.deepEqual(results[0], { row: remote, failed: false, conflict: false });
  const saved = remote;
  remote = { ...remote, x: 250 };
  writer.change(saved, { x: 11 });
  await writer.flushAll();
  assert.deepEqual(results[1], { row: remote, failed: true, conflict: true });
  assert.equal(calls.length, 2);
});
