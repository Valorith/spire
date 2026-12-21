import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { initialLayout, entityPoint, layoutPositions, layoutRows, arrange } from '../src/components/spire/scene/workspace/layout.js';
import { createJournal, observeEdits } from '../src/components/spire/scene/workspace/journal.js';
import { patchRecord, writeLayout } from '../src/components/spire/record-edit.js';
import { checkScene } from '../src/components/spire/scene/workspace/scene-checks.js';

test('scene checks distinguish missing records from models that are intentionally hidden or still loading', () => {
  const coords = { x: 5, y: 7, z: 0 };
  const door = { pos_x: 10, pos_y: 9, pos_z: 2, opentype: 50 };
  const data = {
    spawns: [{ ...coords, id: 11, spawngroup: {}, spawnentries: [] }],
    doors: [{ ...door, id: 2, doorid: 12, triggerdoor: 3 }, { ...door, id: 3, doorid: 12 }],
    locations: {
      trap: [{ ...coords, id: 5, radius: 10, chance: 102 }],
      object: [{ id: 50, xpos: 1, ypos: 2, zpos: 3, objectname: 'CHEST' }],
      ready: { object: false },
    },
    zones: [],
  };
  const issues = checkScene(data);
  assert.deepEqual(issues.map(i => i.reason), [
    'Empty spawn group', 'Duplicate door number', 'Missing door #3', 'Duplicate door number',
    'Invalid trap chance or height',
  ]);
  assert.equal(issues[2].action, 'doorBehavior');
  data.locations.ready.object = true;
  assert.equal(checkScene(data).at(-1).reason, 'Model unavailable in scene');
  assert.deepEqual(checkScene({ ...data, models: new Set(['object/50']) }), issues);
});

test('only a loaded waypoint list can establish that a patrol has no points', () => {
  const data = {
    spawns: [{ id: 1, pathgrid: 7, x: 5, y: 7, z: 0 }],
    doors: [], locations: {}, zones: [],
  };
  const patrols = extra => checkScene({ ...data, ...extra }).filter(issue => issue.action === 'patrol');
  assert.deepEqual(patrols({ waypointsLoaded: false }), []);
  assert.deepEqual(patrols({ failures: ['waypoints'] }), []);
  assert.equal(patrols({ waypointsLoaded: true })[0].reason, 'No points for grid #7');
});

function target(x, id) {
  const row = { id, x, y: 5, z: -10, heading: 128, version: 0, zone: 'befallen', spawngroup_id: 7 };
  return { kind: 'npc', point: entityPoint('npc', row), row, npc: { id: 48, size: 0 }, nativeSize: 6 };
}

test('a group rotates around its center, retains heights, and guards each spawn independently', () => {
  const items = [target(-10, 1), target(10, 2)];
  const origin = initialLayout(items);
  const pose = { ...origin, heading: 128 };
  const next = layoutPositions(items, pose, origin);
  assert.deepEqual(next.map(i => Math.round(i.point.x)), [15, -5]);
  assert.equal(next[0].heading, 256);
  const rows = layoutRows(next, pose, origin);
  assert.deepEqual(rows.map(r => r.id), [1, 2]);
  assert.equal(rows[1].expected.spawngroup_id, 7);
  assert.equal('z' in rows[0].changes, false);
  assert.equal(rows[1].changes.y, -5);
  const aligned = arrange(items, pose, origin, 'align', 'x');
  const snapped = arrange(items, aligned, origin, 'floor', undefined, () => -12);
  for (const { point } of layoutPositions(items, snapped, origin)) {
    assert.equal(point.x, 5);
    assert.equal(point.y, -12);
  }
});

test('moving an NPC never rescales its shared type and an explicit resize is a separate guarded change', () => {
  const items = [target(10, 1)];
  const origin = initialLayout(items);
  const pose = { ...origin, point: new Vector3(1, 2, 3) };
  const rows = () => layoutRows(layoutPositions(items, pose, origin), pose, origin);
  assert.deepEqual(rows().map(r => r.changes), [{ x: 3, y: 1, z: 2 }]);
  pose.scale = 150;
  assert.deepEqual(rows()[0], { id: 48, resource: 'npc_type', expected: { size: 0 }, changes: { size: 9 } });
});

test('saved history compares with server rounding, refuses stale undo and invalidates redo after edits', async () => {
  const journal = createJournal();
  const calls = [];
  let stale = false;
  const api = { async patch(path, body) {
    calls.push(body);
    if (stale) throw { response: { status: 409 } };
    return { data: { id: 1, version: 0, x: Math.fround(body.changes.x) } };
  } };
  const Spire = { SpireApi: { v1: () => api } };
  const stop = observeEdits(Spire, journal);
  const update = () => patchRecord(Spire, 'spawn_2', 1, { version: 0, x: 4 }, { x: 0.45 }, ['version']);
  const replay = redo => journal.replay(redo, rows => writeLayout(Spire, rows, { replay: true }));
  await update();
  stale = true;
  await assert.rejects(replay(false), /changed/);
  assert.equal(journal.snapshot().past.length, 1);
  stale = false;
  await replay(false);
  assert.deepEqual(calls.at(-1), { expected: { version: 0, x: Math.fround(0.45) }, changes: { x: 4 } });
  await replay(true);
  assert.deepEqual(calls.at(-1).changes, { x: Math.fround(0.45) });
  await replay(false);
  assert.equal(journal.snapshot().future.length, 1);
  await update();
  assert.equal(journal.snapshot().future.length, 0);
  stop();
  await update();
  assert.equal(journal.snapshot().past.length, 1);
});
