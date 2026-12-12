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
      cfg: () => [],
    },
    SpireQueryBuilder: Query,
    SpireApiTypes: {
      GridApi: Endpoint, GridEntryApi: Endpoint, Spawn2Api: Endpoint, SpawnentryApi: Endpoint,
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
    updateSpawn2: async ({ spawn2 }) => { writes.push(spawn2); return { data: spawn2 }; },
  }), 'spawn', 9);
  const saved = await client.save(initial, { _condition: 0, content_flags: null });
  assert.deepEqual(saved, { id: 9, _condition: 0, content_flags: null, x: -5 });
  latest._condition = 7;
  assert.equal(await client.save(initial, { _condition: 2 }), null);
  assert.equal(writes.length, 1);
});

test('spawn group failures restore prior chances and delete only newly created associations', async () => {
  const rows = [1, 2].map((npc_id) => ({ spawngroup_id: 4, npc_id, chance: 50 }));
  const calls = [];
  const api = bridge({
    listSpawnentries: () => ({ data: rows }),
    createSpawnentry({ spawnentry }) { calls.push(['add', spawnentry.npc_id]); },
    updateSpawnentry({ spawnentry }, { query }) { calls.push(['change', query.npcID, spawnentry.chance]); },
    deleteSpawnentry({ id }, { query }) {
      assert.equal(id, 4);
      calls.push(['delete', query.npcID]);
      if (query.npcID === 2) throw new Error('rejected');
    },
  });
  await assert.rejects(saveSpawnEntries(api, 4, rows, [
    { ...rows[0], chance: 75 }, { npc_id: 3, npc_type: { id: 3 }, chance: 25 },
  ]), /Try again/);
  assert.deepEqual(calls, [['add', 3], ['change', 1, 75], ['delete', 2], ['change', 1, 50], ['delete', 3]]);
  calls.length = 0;
  await assert.rejects(saveSpawnEntries(api, 4, [], rows), /changed/);
  assert.deepEqual(calls, []);
});

test('deleting a spawn checks pending writes and the latest server row', async () => {
  const removed = [];
  const saved = { ...spawn, x: 20 };
  const api = {
    getSpawn2: () => ({ data: saved }),
    deleteSpawn2: ({ id }) => removed.push(id),
  };
  await assert.rejects(deleteSpawn(api, spawn, async () => null), /changed/);
  await assert.rejects(deleteSpawn(api, spawn, async () => undefined), /changed/);
  assert.deepEqual(removed, []);
  await deleteSpawn(api, spawn, async () => saved);
  assert.deepEqual(removed, [spawn.id]);
});

test('grid changes preserve unrelated edits and reject stale points or renumbering', async () => {
  const original = { gridid: 2, zoneid: 36, number: 1, x: 0, pause: 5 };
  const latest = { ...original, pause: 20 };
  const grid = { id: 2, zoneid: 36, type: 0, type_2: 1 };
  const calls = [];
  const editor = gridEditor(bridge({
    getGridEntry: () => ({ data: latest }),
    listGridEntries: () => ({ data: [latest] }),
    getGrid: () => ({ data: { ...grid, type_2: 2 } }),
    updateGridEntry({ gridEntry }) { calls.push(gridEntry); return { data: gridEntry }; },
    updateGrid({ grid }) { calls.push(grid); return { data: grid }; },
    deleteGridEntry() { calls.push('delete'); },
  }), 36);
  await assert.rejects(editor.update(original, { pause: 0 }), /changed/);
  await assert.rejects(editor.saveGrid(grid, { type_2: 0 }), /changed/);
  await assert.rejects(editor.deletePoint([original], 0), /changed/);
  await assert.rejects(editor.add({ ...spawn, pathgrid: 2 }, []), /changed/);
  assert.deepEqual(calls, []);
  assert.deepEqual(await editor.update(original, { x: 3 }), { ...latest, x: 3 });
  assert.deepEqual(await editor.saveGrid(grid, { type: 4 }), { ...grid, type: 4, type_2: 2 });
});

test('a failed first grid link removes the new waypoint and grid in reverse order', async () => {
  const calls = [];
  const editor = gridEditor(bridge({
    listGrids(query) {
      assert.equal(query.direction, 'desc');
      return { data: [{ id: 53 }] };
    },
    getSpawn2() { return { data: spawn }; },
    createGrid({ grid }) { calls.push(['grid', grid.id, grid.zoneid]); return { data: grid }; },
    createGridEntry({ gridEntry }) { calls.push(['point', gridEntry.x]); return { data: gridEntry }; },
    updateSpawn2({ spawn2 }) { calls.push(['link', spawn2.pathgrid]); throw new Error('rejected'); },
    deleteGridEntry({ id }, { query }) { calls.push(['remove', id, query.zoneid, query.number]); },
    deleteGrid({ id }, { query }) { calls.push(['unlink', id, query.zoneid]); },
  }), 36);
  await assert.rejects(editor.add(spawn, []), /rejected/);
  assert.deepEqual(calls, [['grid', 54, 36], ['point', 0], ['link', 54], ['remove', 54, 36, 1], ['unlink', 54, 36]]);
});

test('an interrupted waypoint delete restores shifted IDs and the removed point', async () => {
  const original = [1, 2, 3, 4].map((number) => ({ number, x: number * 10, gridid: 2, zoneid: 45 }));
  const rows = new Map(original.map((row) => [row.number, row]));
  const editor = gridEditor(bridge({
    listGridEntries: () => ({ data: [...rows.values()] }),
    deleteGridEntry(_, { query }) { rows.delete(query.number); },
    updateGridEntry({ gridEntry }, { query }) {
      if (query.number === 4) throw new Error('interrupted');
      assert.ok(!rows.has(gridEntry.number));
      rows.delete(query.number);
      rows.set(gridEntry.number, gridEntry);
    },
    createGridEntry({ gridEntry }) { rows.set(gridEntry.number, gridEntry); },
  }), 45);
  await assert.rejects(editor.deletePoint(original, 0), /interrupted/);
  assert.deepEqual([...rows.values()].sort((a, b) => a.number - b.number), original);
});

test('grid reads and waypoint renumbering target a single zone and old point number', async () => {
  const calls = [];
  const grid = { id: 9, zoneid: 36 };
  const editor = gridEditor(bridge({
    getGrid({ id }, { query }) {
      assert.equal(query.zoneid, 36);
      return { data: { ...grid, id } };
    },
    listGridEntries: () => ({ data: [
      { gridid: 9, zoneid: 37, number: 1 },
      ...[3, 1, 2].map((number) => ({ gridid: 9, zoneid: 36, number })),
    ] }),
    deleteGridEntry({ id }, { query }) { calls.push([id, query.zoneid, query.number]); },
    updateGridEntry({ gridEntry }, { query }) {
      calls.push([gridEntry.gridid, query.zoneid, query.number, gridEntry.number]);
    },
  }), 36);
  const { points } = await editor.read(9);
  assert.deepEqual(points.map((p) => p.number), [1, 2, 3]);
  assert.deepEqual((await editor.deletePoint(points, 0)).map((p) => p.number), [1, 2]);
  assert.deepEqual(calls, [[9, 36, 1], [9, 36, 2, 1], [9, 36, 3, 2]]);
  assert.deepEqual(points.map((p) => p.number), [1, 2, 3]);
});
