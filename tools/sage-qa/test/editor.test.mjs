import test from 'node:test';
import assert from 'node:assert/strict';
import { selectPreferredVisualAnimationGroup, zoneSpawnCloneOptions } from '../../../frontend/eqsage-embed/src/viewer/helpers/animationValidation.js';
import { defaultSkinSlot } from '../../../frontend/eqsage-embed/src/viewer/helpers/appearanceValidation.js';
import { spawnPreviewEntry, spawnWeightLabel, spawnYaw } from '../../../frontend/eqsage-embed/src/viewer/helpers/spawnPlacement.js';
import { createSpawnWriter, deleteSpawn, spawnPayload } from '../../../frontend/eqsage-embed/src/components/spire/nav-bar/spawn-nav/spawn-edits.js';
import { propertyApi, propertyChanges } from '../../../frontend/eqsage-embed/src/components/spire/nav-bar/spawn-nav/spawn-properties.js';
import { gridEditor } from '../../../frontend/eqsage-embed/src/components/spire/nav-bar/spawn-nav/grid-edits.js';
import { saveSpawnEntries, validChances } from '../../../frontend/eqsage-embed/src/components/spire/nav-bar/spawn-nav/spawn-entries.js';

import { doorEdits, newDoor } from '../../../frontend/eqsage-embed/src/components/spire/door-edits.js';
import { groundCenter, moveGroundSpawn, newGroundSpawn, groundSpawnError } from '../../../frontend/eqsage-embed/src/components/spire/drawers/ground-spawn.js';

test('zone crowds clone idle and fallback clips without losing poses, geometry or donor animations', () => {
  const clip = (name, end = 1) => ({
    name,
    targetedAnimations: [{
      target: { name: 'bone' },
      animation: { targetProperty: 'position', getKeys: () => [{ value: 0 }, { value: end }] },
    }],
  });
  const [swim, pose, stand, combat, neutral, idle] = [
    clip('swm'), clip('POS', 0), clip('STND_NoOffset'), clip('p01'), clip('p04'), clip('o01'),
  ];
  const groups = Object.freeze([swim, pose, stand, combat, neutral, idle]);
  const container = { animationGroups: groups };
  const options = zoneSpawnCloneOptions(container);
  assert.equal(zoneSpawnCloneOptions(container), options);
  const kept = groups.filter(options.predicate);
  assert.deepEqual(kept, [pose, stand, neutral, idle]);
  assert.equal(selectPreferredVisualAnimationGroup(kept), selectPreferredVisualAnimationGroup(groups));
  assert.equal(options.predicate({ name: 'swm' }), true);
  assert.equal(groups.length, 6);
  assert.equal(zoneSpawnCloneOptions({ animationGroups: [pose] }), undefined);
  assert.equal(zoneSpawnCloneOptions({ animationGroups: [pose, clip('o01', 0)] }), undefined);
  assert.equal(zoneSpawnCloneOptions({ ...container, __spirePreviewAnimationDonor: { donorContainer: {} } }), undefined);

  const unusual = [swim, combat, clip('o01', 0), clip('a03')];
  const filtered = unusual.filter(zoneSpawnCloneOptions({ animationGroups: unusual }).predicate);
  assert.deepEqual(filtered, unusual.slice(0, 3));
  assert.equal(selectPreferredVisualAnimationGroup(filtered), combat);
});

test('orders door updates across drawer mounts and never repeats a rejected field in the next request', async () => {
  const node = {};
  const saved = { id: 91, zone: 'a', version: -1, pos_x: 3, pos_y: 7, content_flags: 'private' };
  const requests = [];
  const render = () => {};
  const request = async (body) => {
    requests.push(body);
    if (requests.length === 1) throw new Error('no');
    return { data: body };
  };
  const first = doorEdits(node).save(saved, { pos_x: 99 }, request, render);
  const second = doorEdits(node).save(saved, { pos_y: 2 }, request, render);
  assert.deepEqual(doorEdits(node).draft(saved), { ...saved, pos_x: 99, pos_y: 2 });
  assert.deepEqual(doorEdits({}).draft(saved), saved);
  await assert.rejects(first, /no/);
  await second;
  await doorEdits(node).flush();
  assert.deepEqual(requests[1], { id: 91, zone: 'a', version: -1, pos_x: 3, pos_y: 2, content_flags: 'private' });
  assert.deepEqual(saved, requests[1]);
  assert.deepEqual(doorEdits(node).draft(saved), saved);
});

test('new doors retain zone version and select an unused client door number within one byte', () => {
  const zone = { short_name: 'befallen', version: 1 };
  const row = newDoor(zone, 'DOOR1', [{ doorid: 32767 }, { doorid: 1 }], { x: 5, y: -7, z: 8 });
  assert.equal(row.doorid, 2);
  const full = Array.from({ length: 255 }, (_, n) => ({ doorid: n + 1 }));
  assert.throws(() => newDoor(zone, 'DOOR1', full, {}), /No free/);
  const gap = full.filter(({ doorid }) => doorid !== 89);
  assert.equal(newDoor(zone, 'DOOR1', gap, {}).doorid, 89);
  assert.throws(() => newDoor(zone, 'DOOR1', [...gap, { doorid: 345 }], {}), /No free/);
  assert.equal(row.version, 1);
  assert.equal(row.zone, 'befallen');
  assert.deepEqual([row.pos_x, row.pos_y, row.pos_z], [8, 5, -7]);
});

test('ground item placement swaps horizontal axes and translates full areas without shrinking them', () => {
  const item = { ...newGroundSpawn({ zoneidnumber: 13, version: 2 }), item: 1, name: 'IT1_ACTORDEF' };
  assert.equal(groundCenter(item), null);
  assert.ok(groundSpawnError(item));
  const placed = { ...item, ...moveGroundSpawn(item, { x: 8, y: 1.25, z: -5 }) };
  assert.equal(groundSpawnError(placed), false);
  assert.equal(placed.min_x, -5);
  assert.equal(placed.min_y, 8);
  assert.equal(placed.max_z, 1.25);
  const target = { x: 5, y: -30, z: -15 };
  const moved = moveGroundSpawn({ ...placed, max_x: 5, max_y: 10 }, target);
  assert.deepEqual(moved, { min_x: -20, max_x: -10, min_y: 4, max_y: 6, max_z: -30 });
  assert.deepEqual(groundCenter(moved), target);
  assert.deepEqual(moveGroundSpawn({ ...item, max_x: 100, min_y: 7, max_y: 17 }, target), {
    min_x: -15, max_x: -15, min_y: 0, max_y: 10, max_z: -30,
  });
  assert.equal(groundCenter({ ...placed, max_z: 1e39 }), null);
  assert.match(groundSpawnError({ ...placed, heading: -1e39 }), /out of range/);
  assert.ok(groundSpawnError({ ...placed, min_x: 4 }));
  assert.ok(groundSpawnError({ ...placed, min_expansion: 4, max_expansion: 1 }));
});

const spawn = {
  id: 1, spawngroup_id: 4, zone: 'befallen', version: 1, pathgrid: 0,
  x: 0, y: -2, z: 4, heading: 0, respawntime: 120, variance: 0,
  content_flags: 'custom', _condition: 0,
};

test('spawn payload keeps full row including zero values and excludes NPC and visual data', () => {
  assert.deepEqual(spawnPayload({
    ...spawn, name: 'test', npcTypeId: 16, grid: [{ number: 1 }], spawnentries: [{}],
  }), spawn);
});

test('character skin aliases keep the part and UV slot without affecting props or variants', () => {
  assert.equal(defaultSkinSlot('IKMLGSK01'), 'ikmlg0001');
  assert.equal(defaultSkinSlot('ikmhnsk04.png'), 'ikmhn0004.png');
  assert.equal(defaultSkinSlot('ikmfa0102'), null);
  assert.equal(defaultSkinSlot('desk01.png'), null);
});

test('spawn previews prefer a resolved selection and fall back to the first loaded NPC', () => {
  const missing = { npc_id: 5, npc_type: null };
  const first = { npc_id: 6, npc_type: { id: 6 } };
  const second = { npc_id: 7, npc_type: { id: 7 } };
  const entries = Object.freeze([null, missing, first, second]);
  assert.equal(spawnPreviewEntry(entries), first);
  assert.equal(spawnPreviewEntry(entries, 7), second);
  assert.equal(spawnPreviewEntry(entries, 5), first);
  assert.equal(spawnPreviewEntry(entries, 42), first);
  assert.equal(spawnPreviewEntry([missing]), undefined);
  assert.equal(spawnPreviewEntry([]), undefined);
  assert.equal(spawnPreviewEntry(undefined, 7), undefined);
});

test('a spawn weight is a percentage only for comparable entries totaling 100', () => {
  const entry = { chance: 30, min_time: 2 };
  assert.equal(spawnWeightLabel(entry, [entry, { chance: 70, min_time: 2 }]), '30%');
  assert.equal(spawnWeightLabel(entry, [entry, { chance: 70, min_time: 8 }]), 'Weight 30');
  assert.equal(spawnWeightLabel(entry, [entry]), 'Weight 30');
  const weights = [{ chance: -5 }, { chance: 105 }];
  assert.equal(spawnWeightLabel(weights[0], weights), 'Weight -5');
  assert.equal(spawnWeightLabel(weights[1], weights), 'Weight 105');
});

test('spawn rotation is finite with missing headings and uses EQ turns', () => {
  assert.equal(spawnYaw(undefined), 0);
  assert.equal(spawnYaw(Number.NaN), 0);
  assert.equal(spawnYaw(128), -Math.PI / 2);
  assert.equal(spawnYaw(512), -Math.PI * 2);
});

test('rapid coordinate edits coalesce by spawn and flush on selection change', async () => {
  const rows = [];
  const writer = createSpawnWriter({ save: (row) => rows.push(row), settled() {} });
  writer.change(spawn, { x: -0.125 });
  writer.change(spawn, { y: 2.5 });
  writer.change({ ...spawn, id: 2 }, { z: 0 });
  assert.equal(writer.hasChanges(), true);
  await writer.flushAll();
  assert.deepEqual(rows, [{ ...spawn, x: -0.125, y: 2.5 }, { ...spawn, id: 2, z: 0 }]);
  assert.equal(writer.hasChanges(), false);
});

test('return to the original position during a slow write issues a compensating save', async () => {
  const rows = [];
  let release;
  const writer = createSpawnWriter({
    async save(row) {
      rows.push(row);
      if (rows.length === 1) await new Promise((resolve) => { release = resolve; });
    },
    settled(row, failed) {
      assert.equal(failed, false);
      assert.deepEqual(row, spawn);
    },
  });
  writer.change(spawn, { x: 12 });
  const saving = writer.flush(1);
  writer.change(spawn, { x: 17 });
  writer.change(spawn, { x: 0 });
  assert.equal(rows.length, 1);
  release();
  await saving;
  assert.deepEqual(rows.map((row) => row.x), [12, 0]);
  assert.equal(writer.hasChanges(), false);
});

test('failed late writes roll back to the last confirmed values and permit retry', async () => {
  let release;
  const settled = [];
  const writer = createSpawnWriter({
    async save(row) {
      if (row.x === 9) await new Promise((resolve) => { release = resolve; });
      if (row.x === 15) throw new Error('rejected');
    },
    settled(row, failed) { settled.push([row.x, failed]); },
  });
  writer.change(spawn, { x: 9 });
  const saving = writer.flush(1);
  writer.change(spawn, { x: 15 });
  release();
  await saving;
  writer.change({ ...spawn, x: 9 }, { x: 1 });
  await writer.flushAll();
  assert.deepEqual(settled, [[9, true], [1, false]]);
});

test('a failed position flush settles once while pointer changes arrive and allows a later edit', async () => {
  const attempts = [];
  const outcomes = [];
  let reads = 0;
  let offline = true;
  const writer = createSpawnWriter({
    async save(row) {
      attempts.push(row.x);
      if (!offline) return row;
      // Stop generating input after four writes so a regression cannot hang the test.
      if (attempts.length <= 4) writer.change(spawn, { x: row.x + 1 });
      throw new Error('write failed');
    },
    async read() {
      if (++reads <= 4) writer.change(spawn, { x: 100 + reads });
      return spawn;
    },
    settled(row, failed) { outcomes.push([row.x, failed]); },
  });
  writer.change(spawn, { x: 20 });
  const pending = writer.flush(spawn.id);
  const draining = writer.flushAll();
  assert.equal(await pending, null);
  assert.deepEqual(await draining, [null]);
  assert.deepEqual(attempts, [20]);
  assert.equal(reads, 1);
  assert.deepEqual(outcomes, [[spawn.x, true]]);
  assert.equal(writer.hasChanges(), false);
  offline = false;
  writer.change(spawn, { x: 30 });
  assert.equal((await writer.flush(spawn.id)).x, 30);
  assert.deepEqual(attempts, [20, 30]);
  assert.deepEqual(outcomes, [[spawn.x, true], [30, false]]);
});

test('an unchanged position after a lost response cannot confirm a sub-float32 move', async () => {
  const start = { ...spawn, x: 10 };
  const attempts = [];
  const outcomes = [];
  const writer = createSpawnWriter({
    async save(row) {
      attempts.push(row.x);
      throw new Error('response lost');
    },
    read: async () => start,
    settled: (...args) => outcomes.push(args),
  });
  writer.change(start, { x: 10.0000001 });
  const saving = writer.flush(start.id);
  writer.change(start, { x: 12 });
  assert.equal(await saving, null);
  assert.deepEqual(attempts, [10.0000001]);
  assert.deepEqual(outcomes, [[start, true, false, false]]);
  assert.equal(writer.hasChanges(), false);
});

test('spawn group chance validation rejects duplicates, fractions and negative offsets', () => {
  const list = (a, b) => [{ npc_id: 1, chance: a }, { npc_id: 2, chance: b }];
  assert.ok(validChances(list(100, 0)));
  assert.ok(validChances(list(10, 95)));
  assert.ok(validChances(list(1, 2)));
  assert.ok(!validChances(list(0, 0)));
  assert.ok(!validChances(list(1, 32768)));
  assert.ok(!validChances(list(-1, 101)));
  assert.ok(!validChances(list(99.5, 0.5)));
  assert.ok(!validChances(list('', 100)));
  assert.ok(!validChances([{ npc_id: 1, chance: 50 }, { npc_id: 1, chance: 50 }]));
});

class Query {
  where(key, _, value) { this[key] = value; return this; }
  get() { return this; }
  limit() { return this; }
  orderBy() { return this; }
  orderDirection(value) { this.direction = value; return this; }
  select() { return this; }
}

const bridge = (api) => {
  class Endpoint { constructor() { return api; } }
  return {
    SpireApi: {
      cfg: () => [], v1: () => api,
    },
    SpireQueryBuilder: Query,
    SpireApiTypes: {
      GridApi: Endpoint, Spawn2Api: Endpoint, SpawnentryApi: Endpoint,
    },
  };
};

test('spawn properties handle empty flags, signed expansion limits and invalid number drafts', () => {
  const spawn = { content_flags: 'season', animation: 64, min_expansion: 1, max_expansion: 4 };
  const { values, invalid } = propertyChanges('spawn', spawn, {
    content_flags: '  ', animation: '0', min_expansion: '9', max_expansion: '-1',
  });
  assert.equal(invalid.size, 0);
  assert.deepEqual(values, { content_flags: null, animation: 0, min_expansion: 9, max_expansion: -1 });
  assert.equal(propertyChanges('spawn', spawn, { min_expansion: 9 }).invalid.size, 2);
  assert.equal(propertyChanges('npc', {}, { level: '', name: '  ', texture: 256, size: '2.5' }).invalid.size, 3);
  assert.equal(propertyChanges('group', { min_x: 10 }, { max_x: '4' }).invalid.size, 2);
});

test('spawn property writes preserve unrelated concurrent changes and reject overlapping edits', async () => {
  const initial = { id: 9, _condition: 1, content_flags: 'season', x: 3 };
  const latest = { ...initial, spawnentries: [], x: -5 };
  const writes = [];
  const client = propertyApi(bridge({
    getSpawn2: async () => ({ data: latest }),
    async patch(url, request) {
      assert.equal(url, 'sage-edit/spawn_2/9');
      writes.push(request);
      return { data: { ...spawnPayload(latest), ...request.changes } };
    },
  }), 'spawn', 9);
  const saved = await client.save(initial, { _condition: 0, content_flags: null });
  assert.deepEqual(saved, { id: 9, _condition: 0, content_flags: null, x: -5 });
  latest._condition = 7;
  assert.deepEqual(writes[0], {
    expected: { id: 9, _condition: 1, content_flags: 'season' }, changes: { _condition: 0, content_flags: null },
  });
  await assert.rejects(client.save(initial, { _condition: 2 }), /changed/);
  assert.equal(writes.length, 1);
});

test('spawn entries use one guarded batch and never compensate an unacknowledged write', async () => {
  const rows = [1, 2].map((npc_id) => ({ spawngroup_id: 4, npc_id, chance: 50 }));
  const calls = [];
  const api = bridge({
    async post(url, body) {
      calls.push([url, JSON.parse(JSON.stringify(body))]);
      if (calls.length > 1) throw { response: { status: 409 } };
      throw new Error('lost response');
    },
  });
  await assert.rejects(saveSpawnEntries(api, 4, rows, [
    { ...rows[0], chance: 75 }, { npc_id: 3, npc_type: { id: 3 }, chance: 25 },
  ]), /Could not confirm the spawn entries/);
  assert.deepEqual(calls, [['sage-edit/spawnentry', {
    group_id: 4, expected: rows, entries: [
      { ...rows[0], chance: 75 }, { spawngroup_id: 4, npc_id: 3, chance: 25 },
    ],
  }]]);
  await assert.rejects(saveSpawnEntries(api, 4, [], rows), /changed/);
  assert.equal(calls.length, 2);
});

test('entry saves distinguish rejected input, stale records and an unknown write outcome', async () => {
  const rows = [{ spawngroup_id: 4, npc_id: 8, chance: 100 }];
  for (const [status, detail, expected] of [
    [400, 'Invalid entry weight', 'Invalid entry weight'],
    [403, '', 'Could not save spawn entries'],
    [409, 'Spawn entries changed. Reload the zone.', 'Spawn entries changed. Reload the zone.'],
    [408, 'Timeout', 'Could not confirm the spawn entries. Reload the zone before saving.'],
    [502, 'Unavailable', 'Could not confirm the spawn entries. Reload the zone before saving.'],
  ]) {
    const api = bridge({ async post() { throw { response: { status, data: { error: detail } } }; } });
    await assert.rejects(saveSpawnEntries(api, 4, [], rows), { message: expected });
  }
});

test('deleting a spawn checks pending writes and the latest server row', async () => {
  const removed = [];
  const saved = { ...spawn, x: 20 };
  const api = {
    SpireApi: { v1: () => ({
      async delete(url, { data: { expected } }) {
        assert.equal(url, 'sage-edit/spawn_2/' + spawn.id);
        if (expected.x !== saved.x) throw { response: { status: 409 } };
        assert.deepEqual(expected, spawnPayload(saved));
        removed.push(expected.id);
        return { data: { id: expected.id } };
      },
    }) },
  };
  await assert.rejects(deleteSpawn(api, spawn, async () => null), /save the spawn position/);
  await assert.rejects(deleteSpawn(api, spawn, async () => undefined), /changed/);
  assert.deepEqual(removed, []);
  await deleteSpawn(api, spawn, async () => saved);
  assert.deepEqual(removed, [spawn.id]);
});

test('waypoint writes guard the composite key and only send edited fields', async () => {
  const point = { gridid: 2, zoneid: 36, number: 1, x: 0, pause: 5 };
  const path = { points: [point], revision: 'saved' };
  const latest = { ...point, pause: 20 };
  const editor = gridEditor(bridge({
    async patch(url, { changes, expected, expected_path, revision }) {
      assert.equal(url, 'sage-edit/grid_entry/2');
      assert.equal(revision, path.revision);
      assert.deepEqual(expected_path, [point]);
      assert.deepEqual(expected, { zoneid: 36, number: 1, x: 0 });
      if (latest.x !== expected.x) throw { response: { status: 409 } };
      Object.assign(latest, changes);
      return { data: latest };
    },
  }), 36);
  assert.deepEqual(await editor.update(point, { x: 5 }, path), { ...point, pause: 20, x: 5 });
  await assert.rejects(editor.update(point, { x: 7 }, path), /changed/);
  for (const wrong of [{ zoneid: 37 }, { number: 2 }, { gridid: 3 }]) {
    const mismatched = gridEditor(bridge({ patch: async () => ({ data: { ...point, ...wrong } }) }), 36);
    await assert.rejects(mismatched.update(point, { x: 6 }, path), /Unexpected edit response/);
  }
});

test('lost first grid response never triggers destructive cleanup and the link can be re-read', async () => {
  const calls = [];
  const editor = gridEditor(bridge({
    async post(url, body) {
      calls.push([url, body]);
      throw new Error('response lost');
    },
    getSpawn2: () => ({ data: { ...spawn, pathgrid: 6 } }),
  }), 45);
  await assert.rejects(editor.add({ ...spawn, x: 15, pathgrid: 0 }, null), /response lost/);
  assert.equal(await editor.currentPath(spawn), 6);
  assert.deepEqual(calls, [['sage-edit/grid_entry', {
    action: 'add', zoneid: 45, gridid: 0, spawn_id: spawn.id, expected: [],
    point: { x: 15, y: spawn.y, z: spawn.z, heading: -1, pause: 0, centerpoint: 0 },
  }]]);
});

test('an interrupted waypoint delete sends no follow-up writes and leaves the snapshot intact', async () => {
  const rows = [1, 2, 3].map((number) => ({ number, gridid: 3, zoneid: 45 }));
  const calls = [];
  const editor = gridEditor(bridge({
    async post(url, body) {
      calls.push([url, body]);
      throw new Error('interrupted');
    },
  }), 45);
  await assert.rejects(editor.deletePoint({ points: rows, revision: 'original' }, 0), /interrupted/);
  assert.deepEqual(calls, [['sage-edit/grid_entry', {
    action: 'delete', zoneid: 45, gridid: 3, number: 1, expected: rows, revision: 'original',
  }]]);
  assert.deepEqual(rows.map((p) => p.number), [1, 2, 3]);
});

test('grid reads and waypoint renumbering target a single zone and old point number', async () => {
  const calls = [];
  const grid = { id: 9, zoneid: 36 };
  const editor = gridEditor(bridge({
    get(url, { params }) {
      assert.equal(url, 'sage-edit/grid_entry/9');
      assert.deepEqual(params, { zoneid: 36 });
      return { data: { grid, revision: 'v1', points: [1, 2, 3].map((number) => ({ gridid: 9, zoneid: 36, number })) } };
    },
    async post(url, { gridid, zoneid, number, expected, revision, action, point }) {
      calls.push([url, gridid, zoneid, number, revision]);
      if (action === 'add') {
        return { data: { revision: 'v3', points: [...expected, { ...point, number: 3, gridid, zoneid }] } };
      }
      return { data: { revision: 'v2', points: expected.slice(1).map((point) => ({ ...point, number: point.number - 1 })) } };
    },
  }), 36);
  const original = await editor.read(9);
  const deleted = await editor.deletePoint(original, 0);
  assert.deepEqual(deleted.points.map((p) => p.number), [1, 2]);
  const added = await editor.add({ ...spawn, pathgrid: 9 }, deleted, { x: 8, y: 4, z: 0 });
  assert.equal(added.revision, 'v3');
  const { x, y, z } = added.points[2];
  assert.deepEqual({ x, y, z }, { x: 8, y: 4, z: 0 });
  assert.deepEqual(calls, [
    ['sage-edit/grid_entry', 9, 36, 1, 'v1'],
    ['sage-edit/grid_entry', 9, 36, undefined, 'v2'],
  ]);
  assert.deepEqual(original.points.map((p) => p.number), [1, 2, 3]);
});

test('grid snapshots reject missing revisions, duplicate numbers and cross-zone rows', async () => {
  const grid = { id: 9, zoneid: 36 };
  const point = { gridid: 9, zoneid: 36, number: 1 };
  for (const malformed of [
    { revision: '' }, { grid: { ...grid, id: 8 } }, { points: [point, point] },
    { points: [{ ...point, zoneid: 37 }] }, { points: [{ ...point, gridid: 1 }] },
  ]) {
    const data = { grid, revision: 'v1', points: [point], ...malformed };
    const editor = gridEditor(bridge({ get: () => ({ data }) }), 36);
    await assert.rejects(editor.read(9), /Unexpected grid response/);
  }
});
