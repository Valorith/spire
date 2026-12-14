import test from 'node:test';
import assert from 'node:assert/strict';
import { doorEdits, patchDoor } from '../src/components/spire/door-edits.js';
import { RecordConflict } from '../src/components/spire/record-edit.js';
import { patrolRoute, patrolSample } from '../src/viewer/helpers/patrol.js';
import { spawnYaw } from '../src/viewer/helpers/spawnPlacement.js';
import { projectNameplate, separateNameplates, sizeWorldNameplate } from '../src/viewer/helpers/spawnNameplateLayout.js';

test('an exception drawing a door drops just that preview and never sends its edit', async () => {
  const edits = doorEdits({});
  const door = { id: 9, lockpick: 10, keyitem: 4 };
  const sent = [];
  const save = async payload => {
    sent.push(payload);
    return { data: payload };
  };
  const first = edits.save(door, { keyitem: 25 }, save, () => {});
  const broken = edits.save(door, { lockpick: 60 }, save, () => { throw new Error('mesh disposed'); });
  assert.deepEqual(edits.draft(door), { ...door, keyitem: 25 });
  await assert.rejects(broken, /mesh disposed/);
  await first;
  assert.equal(edits.saving, false);
  await edits.flush();
  assert.deepEqual(sent, [{ id: 9, lockpick: 10, keyitem: 25 }]);
  assert.deepEqual(edits.draft(door), sent[0]);
});

test('Play waits for edits added during a door redraw even if a nested preview fails', async () => {
  const edits = doorEdits({});
  const door = { id: 7, lockpick: 0, keyitem: 0 };
  let rejected, next;
  const save = async payload => ({ data: payload });
  const first = edits.save(door, { keyitem: 2 }, save, () => {
    if (door.keyitem !== 2) return;
    rejected = assert.rejects(edits.save(door, { keyitem: 8 }, save, () => {
      throw new Error('preview unavailable');
    }), /preview unavailable/);
    next = edits.save(door, { lockpick: 20 }, save, () => {});
  });
  await edits.flush();
  assert.equal(edits.saving, false);
  assert.deepEqual(door, { id: 7, lockpick: 20, keyitem: 2 });
  await Promise.all([first, rejected, next]);
});

test('retrying an acknowledged key edit is idempotent and guards the rest of the lock', async () => {
  const door = { id: 9, name: 'DOOR', zone: 'befallen', version: 0, doorid: 3, opentype: 0,
    keyitem: 4, lockpick: 35, nokeyring: 0 };
  let current = { ...door };
  let writes = 0;
  const read = { getDoor: async () => ({ data: current }) };
  const api = { SpireApi: { v1: () => ({
    async patch(path, { expected, changes }) {
      writes++;
      assert.equal(path, 'sage-edit/door/9');
      assert.deepEqual(expected, door);
      current = { ...door, ...changes };
      throw new Error('response lost');
    },
  }) } };
  const save = () => patchDoor(api, read, door, { keyitem: 24, lockpick: 0 }, ['keyitem', 'nokeyring', 'lockpick']);
  await assert.rejects(save, /response lost/);
  assert.equal((await save()).data.keyitem, 24);
  for (const changes of [{ keyitem: 25 }, { nokeyring: 1 }, { name: 'OTHER' }]) {
    current = { ...door, ...changes };
    await assert.rejects(save, RecordConflict);
  }
  assert.equal(writes, 1);
});

test('crowded labels preserve focus, stack positions, depth order and a two-row shift limit', () => {
  const view = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
  const plane = (x, y, depth, width = 20, focused = false, stack = null) => ({
    parent: { position: { x: x * depth / 100, y: y * depth / 100, z: depth }, scaling: { y: 1 } },
    position: { y: 0 }, scaling: { y: 1 }, metadata: { textWidth: width * depth / 100, stack },
    renderingGroupId: Number(focused),
  });
  for (const count of [0, 500]) {
    // The focused label spans multiple cells and crosses both axes. The
    // nearer source wins even though it follows its neighbor in the input.
    const labels = [
      plane(175, -1, 125), plane(175, -1, 100), plane(0, -1, 200, 350, true),
      plane(-175, -1, 100), plane(-175, 23, 50, 20, false, {}), plane(-175, 47, 50, 20, false, {}),
      plane(193, -1, 150), plane(0, 20, 100),
    ];
    const crowd = Array.from({ length: count }, (_, i) => plane(i % 25 * 40 - 480, 100 + i % 6 * 24, 100));
    separateNameplates([...labels, ...crowd], view, 100, 1024, 600);
    assert.deepEqual(labels.map(m => projectNameplate(m, view, 100).top), [47, 23, -1, 47, 23, 47, -1, 20]);
  }
});

test('label projection uses the final billboard center for zoom, stacked names and camera pitch', () => {
  const plane = {
    parent: { position: { x: 0, y: 2, z: 80 }, scaling: { y: 2 }, isEnabled: () => true },
    scaling: { setAll(n) { this.y = n; } }, position: {}, metadata: { baseY: 3, stackOffset: 1, textWidth: 3 },
    isDisposed: () => false, renderingGroupId: 0,
  };
  const view = [1,0,0,0, 0,0.8,0.6,0, 0,-0.6,0.8,0, 0,0,0,1];
  const planes = [];
  sizeWorldNameplate(plane, view, 800, 1200, planes);
  assert.equal(planes.length, 1);
  const y = 2 + 2 * plane.position.y;
  assert.ok(y > 10);
  const { top, depth } = projectNameplate(plane, view, 800);
  assert.equal(depth, 0.6 * y + 0.8 * 80);
  assert.ok(Math.abs(top - (0.8 * y - 0.6 * 80) * 800 / depth) < 1e-6);
  const other = { ...plane, position: { ...plane.position } };
  separateNameplates([plane, other], view, 800, 1200, 1200);
  assert.ok(other.position.y > plane.position.y);
});

test('every patrol leg points the model and placement arrow toward its destination', () => {
  const from = { x: 12, y: -6, z: 0 };
  for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1], [3, 5], [-4, -3]]) {
    const to = { x: from.x + dx, y: from.y + dy, z: 0 };
    const { legs } = patrolRoute([from, to], 3, 1, false);
    for (const { from: a, to: b, heading } of legs) {
      const yaw = spawnYaw(heading);
      // Rotate the -X forward vector around Babylon Y. EQ X maps to Z.
      const length = Math.hypot(dx, dy);
      assert.ok(Math.abs(-Math.cos(yaw) - (b.y - a.y) / length) < 1e-6);
      assert.ok(Math.abs(Math.sin(yaw) - (b.x - a.x) / length) < 1e-6);
    }
  }
});

test('patrol leg timing, heading, repeat points, pauses and return path', () => {
  const a = { x: 0, y: 0, z: 0, number: 1, pause: 0 };
  const b = { x: -10, y: 0, z: 0, number: 2, pause: 4, heading: 73 };
  const c = { x: -10, y: 3, z: 4, number: 3, pause: 0, heading: -1 };
  const route = patrolRoute([a, b, c], 3, 5, true);
  assert.equal(route.duration, 14);
  assert.deepEqual(patrolSample(route, 1), { x: -5, y: 0, z: 0, moving: true, number: 2, heading: 128 });
  assert.equal(patrolSample(route, 3).heading, 73);
  assert.equal(patrolSample(route, 6.5).z, 2);
  assert.equal(patrolSample(route, 14).number, 1);
  assert.equal(patrolSample(route, 14).moving, false);
  assert.equal(patrolRoute([a,b,c], 4, 5, false).duration, 3);
  assert.equal(patrolRoute([a,b], 0, 5, false).duration, 4);
  assert.equal(patrolSample(patrolRoute([a,a], 0, 5, true), 0), null);
});
