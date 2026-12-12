import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeRecord, RecordConflict } from '../../../frontend/eqsage-embed/src/components/spire/record-edit.js';
import { committedSpawn, createSpawnWriter, PositionSaveFailed, saveSpawnPosition } from '../../../frontend/eqsage-embed/src/components/spire/nav-bar/spawn-nav/spawn-edits.js';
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
});

test('location saves guard zone membership, ignore relationships and recheck destructive operations', async () => {
  const original = { ...newLocation('object', zone, []), id: 123, objectname: 'CLOCK',
    xpos: 14, ypos: 12, zpos: 28, unknown_76: 81 };
  let stored = { ...original, unknown_76: 89, item: { id: 1 }, zone: { id: 33 } };
  let writes = 0;
  const api = locationApi({
    SpireApi: { cfg: () => [], v1: () => ({
      async delete(url, { data: { expected } }) {
        assert.equal(url, 'sage-edit/object/123');
        assert.deepEqual(expected, original);
        throw { response: { status: 409 } };
      },
      async patch(url, { changes, expected }) {
        assert.equal(url, 'sage-edit/object/123');
        assert.deepEqual(expected, { id: 123, xpos: 14, zoneid: 71, version: 3 });
        assert.deepEqual(changes, { xpos: 0 });
        writes++;
        return { data: { ...stored, ...changes } };
      },
    }) }, SpireApiTypes: { ObjectApi: class {
      async getObject() { return { data: stored }; }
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
  let remote = { ...original, variance: 11 };
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  const calls = [];
  const api = {
    async patch(url, { changes, expected }) {
      assert.equal(url, 'sage-edit/spawn_2/8');
      if (Object.keys(expected).some((key) => remote[key] !== expected[key])) throw { response: { status: 409 } };
      calls.push(changes);
      await waiting;
      remote = { ...remote, ...changes, x: Math.fround(changes.x ?? remote.x) };
      return { data: remote };
    },
  };
  const results = [];
  const writer = createSpawnWriter({
    save: (row, saved) => saveSpawnPosition({ SpireApi: { v1: () => api } }, row, saved),
    read: async () => remote,
    settled: (row, failed, conflict) => results.push({ row, failed, conflict }),
  });
  writer.change(original, { x: 1.1 });
  const first = writer.flush(original.id);
  writer.change(original, { y: 12 });
  release();
  await first;
  assert.deepEqual(calls, [{ x: 1.1 }, { y: 12 }]);
  assert.deepEqual(results[0], { row: remote, failed: false, conflict: false });
  const saved = remote;
  remote = { ...remote, x: 250 };
  writer.change(saved, { x: 11 });
  await writer.flushAll();
  assert.deepEqual(results[1], { row: remote, failed: true, conflict: true });
  assert.equal(calls.length, 2);
});

test('a queued edit cannot silently replace a concurrent change returned by the prior write', async () => {
  for (const lost of [false, true]) {
    const start = { id: 8, x: 10, y: 15 };
    const remote = { ...start, x: 20, y: 99 };
    const attempted = [];
    const outcomes = [];
    const writer = createSpawnWriter({
      async save(row) {
        attempted.push([row.x, row.y]);
        if (lost) throw new Error('lost acknowledgement');
        return remote;
      },
      read: () => remote,
      settled: (...args) => outcomes.push(args),
    });
    writer.change(start, { x: 20 });
    const pending = writer.flush(8);
    writer.change(start, { y: 25 });
    assert.equal(await pending, null);
    assert.deepEqual(attempted, [[20, 15]]);
    assert.deepEqual(outcomes, [[remote, true, true, false]]);
  }
});

test('a queued coordinate restored during a timer save accepts rounding and detects a real conflict', async () => {
  for (const lost of [false, true]) {
    for (const conflict of [false, true]) {
      const start = { id: 8, x: 12.1, respawntime: 500 };
      const remote = { ...start, x: conflict ? 30 : Math.fround(start.x), respawntime: 600 };
      const outcomes = [];
      const writes = [];
      const writer = createSpawnWriter({
        async save(row) {
          writes.push(row);
          if (lost) throw new Error('lost acknowledgement');
          return remote;
        },
        read: () => remote,
        settled: (...args) => outcomes.push(args),
      });
      writer.change(start, { respawntime: 600 });
      const pending = writer.flush(8);
      writer.change(start, { x: 24 });
      writer.change(start, { x: start.x });
      assert.deepEqual(await pending, conflict ? null : remote);
      assert.deepEqual(writes, [{ ...start, respawntime: 600 }]);
      assert.deepEqual(outcomes, [[remote, conflict, conflict, false]]);
    }
  }
});

test('an undo entered while the acknowledgement was lost is written against the actual saved position', async () => {
  for (const readFails of [false, true]) {
    const start = { id: 8, zone: 'airplane', x: 10 };
    let remote = start;
    const attempted = [];
    const outcomes = [];
    const writer = createSpawnWriter({
      async save(row, saved) {
        attempted.push([saved.x, row.x]);
        remote = row;
        if (attempted.length === 1) throw new Error('lost response');
        return row;
      },
      async read() {
        if (readFails) throw new Error('offline');
        return remote;
      },
      settled: (...args) => outcomes.push(args),
    });
    writer.change(start, { x: 20 });
    const pending = writer.flush(8);
    writer.change(start, { x: 10 });
    const result = await pending;
    assert.deepEqual(attempted, readFails ? [[10, 20]] : [[10, 20], [20, 10]]);
    assert.equal(result?.x ?? null, readFails ? null : 10);
    assert.equal(remote.x, readFails ? 20 : 10);
    assert.deepEqual(outcomes, [[start, readFails, false, readFails]]);
  }
});

test('dependent edits recheck an unconfirmed position and share one recovery read', async () => {
  const start = { id: 8, zone: 'airplane', x: 10 };
  const remote = { ...start, x: 20 };
  const outcomes = [];
  let writes = 0;
  let reads = 0;
  const writer = createSpawnWriter({
    async save() {
      writes++;
      throw new Error('lost response');
    },
    async read() {
      if (++reads <= 2) throw new Error('offline');
      return remote;
    },
    settled: (...args) => outcomes.push(args),
  });
  writer.change(start, { x: 20 });
  const dependent = () => committedSpawn(start, writer.flush);
  await assert.rejects(dependent(), PositionSaveFailed);
  assert.equal(writer.hasChanges(), false);
  await assert.rejects(dependent(), PositionSaveFailed);
  assert.deepEqual(await Promise.all([dependent(), dependent()]), [remote, remote]);
  assert.equal(writes, 1);
  assert.equal(reads, 3);
  assert.deepEqual(outcomes, [[start, true, false, true], [start, true, false, true], [remote, false, false, false]]);
  assert.equal(await writer.flush(8), undefined);
});

test('recovery accepts the stored float32 value of explicit input without a second write', async () => {
  for (const key of ['x', 'y', 'z', 'heading']) {
    const start = { id: 8, [key]: 12.1 };
    const rounded = Math.fround(start[key]);
    assert.notEqual(rounded, start[key]);
    const current = { ...start, [key]: rounded };
    for (const target of [start[key], 14.3]) {
      const writes = [];
      const outcomes = [];
      let offline = true;
      let resume;
      const pending = new Promise((resolve) => { resume = resolve; });
      const writer = createSpawnWriter({
        async save(row, saved) {
          writes.push([saved[key], row[key]]);
          if (offline) throw new Error('lost response');
          return row;
        },
        async read() {
          if (offline) throw new Error('offline');
          return pending;
        },
        settled: (...args) => outcomes.push(args),
      });
      writer.change(start, { [key]: 20 });
      assert.equal(await writer.flush(8), null);
      offline = false;
      writer.change(start, { [key]: 18 });
      const recovery = writer.flush(8);
      writer.change(start, { [key]: target });
      resume(current);
      const restored = target === start[key];
      const expected = restored ? current : { ...current, [key]: target };
      assert.deepEqual(await recovery, expected);
      assert.deepEqual(writes, restored ? [[12.1, 20]] : [[12.1, 20], [rounded, target]]);
      assert.deepEqual(outcomes, [[start, true, false, true], [expected, false, false, false]]);
      assert.equal(writer.hasChanges(), false);
    }
  }
});

test('recovery distinguishes a matching rounded move from different coordinates and integer timers', async () => {
  for (const [key, target, stored, conflict] of [
    ['x', 20.1, Math.fround(20.1), false],
    ['x', 20.1, Math.fround(20.100002), true],
    ['respawntime', 16777217, 16777216, true],
    ['variance', 16777217, 16777216, true],
  ]) {
    const start = { id: 8, [key]: 10 };
    const current = { ...start, [key]: stored };
    const outcomes = [];
    let writes = 0;
    let offline = true;
    const writer = createSpawnWriter({
      async save() {
        writes++;
        throw new Error('lost response');
      },
      async read() {
        if (offline) throw new Error('offline');
        return current;
      },
      settled: (...args) => outcomes.push(args),
    });
    writer.change(start, { [key]: target });
    assert.equal(await writer.flush(8), null);
    offline = false;
    writer.change(start, { [key]: target });
    assert.deepEqual(await writer.flush(8), conflict ? null : current);
    assert.deepEqual(outcomes, [[start, true, false, true], [current, conflict, conflict, false]]);
    assert.equal(writes, 1);
  }
});

test('returning to the original value during a recovery read is still explicit input', async () => {
  const start = { id: 8, zone: 'airplane', x: 10, y: 5 };
  const remote = { ...start, x: 20 };
  const outcomes = [];
  const writes = [];
  let resume;
  const pending = new Promise((resolve) => { resume = resolve; });
  let offline = true;
  const writer = createSpawnWriter({
    async save(row) {
      writes.push(row.x);
      if (offline) throw new Error('lost response');
      return row;
    },
    async read() {
      if (offline) throw new Error('offline');
      return pending;
    },
    settled: (...args) => outcomes.push(args),
  });
  writer.change(start, { x: 20 });
  assert.equal(await writer.flush(8), null);
  offline = false;
  writer.change(start, { x: 12 });
  const recovery = writer.flush(8);
  writer.change(start, { x: 10 });
  resume(remote);
  assert.equal(await recovery, null);
  assert.deepEqual(writes, [20]);
  assert.deepEqual(outcomes, [[start, true, false, true], [remote, true, true, false]]);
  assert.equal(writer.hasChanges(), false);
  writer.change(remote, { x: 10 });
  assert.deepEqual(await writer.flush(8), start);
  assert.deepEqual(writes, [20, 10]);
});

test('new input after an unknown save is compared to the recovered row before writing', async () => {
  for (const concurrent of [false, true]) {
    const start = { id: 8, zone: 'airplane', x: 10, y: 11 };
    const remote = { ...start, x: 20, y: concurrent ? 33 : 11 };
    const writes = [];
    let offline = true;
    const writer = createSpawnWriter({
      async save(row, before) {
        writes.push([before, row]);
        if (offline) throw new Error('lost response');
        return row;
      },
      async read() {
        if (offline) throw new Error('offline');
        return remote;
      },
      settled() {},
    });
    writer.change(start, { x: 20 });
    assert.equal(await writer.flush(8), null);
    offline = false;
    writer.change(start, { y: 25 });
    const result = await writer.flush(8);
    assert.deepEqual(result, concurrent ? null : { ...remote, y: 25 });
    assert.deepEqual(writes.slice(1), concurrent ? [] : [[remote, { ...remote, y: 25 }]]);
  }
});
