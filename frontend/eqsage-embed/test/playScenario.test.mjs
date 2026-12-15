import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { doorChain, indexDoors } from '../src/viewer/helpers/doorLinks.js';
import { PlayDoors } from '../src/viewer/helpers/playDoors.js';
import { defaultScenario, doorAccess, eligibleEntries, rangeContacts, spawnScenario, testTrap }
  from '../src/viewer/helpers/playScenario.js';
import { defaultView, visibleInView } from '../src/viewer/helpers/sceneVisibility.js';

const rule = { ...defaultScenario, rules: true, expansion: 2, hour: 21 };
const entry = (id, extras) => ({ npc_type: { id }, npc_id: id, chance: 100, ...extras });

test('night windows include midnight, both ends and the condition threshold', () => {
  const spawn = { _condition: 5, cond_value: 2, spawnentries: [
    entry(8, { min_time: 19, max_time: 4, min_expansion: 2, max_expansion: 2, condition_value_filter: 2 }),
    entry(9, { min_time: 5, max_time: 18, condition_value_filter: 2 }),
  ] };
  const options = { ...rule, conditions: { 5: 2 } };
  assert.deepEqual(eligibleEntries(spawn, rule), []);
  for (const hour of [19, 24, 1, 4]) assert.equal(eligibleEntries(spawn, { ...options, hour })[0].npc_id, 8);
  assert.equal(eligibleEntries(spawn, { ...options, hour: 5 })[0].npc_id, 9);
  assert.deepEqual(eligibleEntries(spawn, { ...options, expansion: 3 }), []);
  assert.deepEqual(eligibleEntries(spawn, { ...options, conditions: { 5: 3 } }), []);
});

test('weighted rolls respect flags, group limits and disabled entries, repeatably', () => {
  const spawn = { id: 9, spawngroup_id: 2, spawngroup: { spawn_limit: 1 }, spawnentries: [
    entry(5, { chance: 0 }), entry(6, { content_flags: 'new' }), entry(7, { content_flags_disabled: 'new' }),
  ] };
  const rows = [spawn, { ...spawn, id: 27 }];
  for (const flags of [[], ['new']]) {
    const options = { ...rule, flags };
    const { winners, hidden } = spawnScenario(rows, options);
    assert.equal(hidden.size, 1);
    assert.deepEqual([...winners.values()], [flags.length ? 6 : 7]);
    assert.deepEqual(spawnScenario(rows, options).winners, winners);
  }
  assert.deepEqual(spawnScenario(rows, defaultScenario).hidden, new Set());
});

test('a simulated portal activates linked hinges only and reset stops the animation', () => {
  const mesh = (id, opentype) => ({
    dataReference: { id, opentype, disable_timer: 1 },
    position: new Vector3(-2, 0, 6), rotation: Vector3.Zero(),
    getBoundingInfo: () => ({ boundingBox: { centerWorld: new Vector3(0, 4, 6) } }),
    isDisposed: () => false, computeWorldMatrix() {},
  });
  const portal = mesh(1, 57), linked = mesh(2, 6), other = mesh(3, 0);
  const doors = new PlayDoors([portal, linked, other]);
  const world = { cast: () => ({ mesh: portal, distance: 6 }) };
  const feet = Vector3.Zero();
  const ray = { origin: new Vector3(0, 4, 0), direction: new Vector3(0, 0, 1) };
  assert.equal(doors.use(world, feet, 0, ray), false);
  assert.equal(doors.use(world, feet, 0, ray, () => ({ allowed: true, linked: new Set([2]) })), true);
  assert.equal(doors.update(0.1, feet), true);
  assert.notEqual(linked.rotation.y, 0);
  assert.equal(other.rotation.y, 0);
  assert.equal(portal.rotation.y, 0);
  doors.reset();
  assert.equal(doors.update(0.1, feet), false);
  assert.equal(linked.rotation.y, 0);
});

test('preview keys honor key ring, pick skill, guild and trigger-only doors', () => {
  const door = { keyitem: 90, lockpick: 33 };
  const ring = new Set();
  assert.equal(doorAccess(door, rule, ring).allowed, false);
  assert.equal(doorAccess(door, { ...rule, pick: 33 }, ring).allowed, true);
  const held = { ...rule, keys: [90] };
  assert.equal(doorAccess({ ...door, nokeyring: 1 }, held, ring).allowed, true);
  assert.equal(ring.size, 0);
  assert.equal(doorAccess(door, held, ring).allowed, true);
  assert.equal(doorAccess(door, rule, ring).allowed, true);
  assert.equal(doorAccess({ ...door, guild: 5 }, held, ring).allowed, false);
  assert.equal(doorAccess({ ...door, triggertype: 255 }, held, ring).allowed, false);
});

test('paired door links use client numbers and reject long loops and ambiguous links', () => {
  const a = { id: 100, doorid: 1, triggerdoor: 2, triggertype: 1 };
  const b = { id: 200, doorid: 2, triggerdoor: 1, triggertype: 255 };
  const c = { id: 300, doorid: 3, triggerdoor: 1 };
  const doors = indexDoors([a,b]);
  assert.deepEqual(doorChain(a, doors), { links: [b], problem: '' });
  assert.match(doorChain({ ...a, triggertype: 0 }, doors).problem, /requires/);
  assert.match(doorChain(a, indexDoors([a,b,{ ...c, doorid: 258 }])).problem, /Ambiguous/);
  assert.match(doorChain(a, indexDoors([a,{ ...b, triggerdoor: 3 },c])).problem, /loop/);
});

test('traps use horizontal radius, vertical tolerance and unconditional zero chance', () => {
  const row = { x: 2, y: 4, z: 9, radius: 5, maxzdiff: 1, chance: 0 };
  const feet = new Vector3(7, 8, 6);
  assert.equal(testTrap(row, feet), true);
  assert.equal(testTrap(row, new Vector3(7, 7, 6)), false);
  assert.equal(testTrap({ ...row, chance: 35 }, feet, () => 0.5), false);
});

test('sight gates aggro and assistance, floor isolation takes precedence over layer filters', () => {
  const a = { npc: { aggroradius: 10 }, point: new Vector3(0,0,8) };
  const b = { npc: { assistradius: 12 }, point: new Vector3(0,0,18) };
  const seen = rangeContacts([a,b], Vector3.Zero(), () => true);
  assert.deepEqual(seen, { aggro: [a], assist: [{ from: a, peer: b }] });
  assert.deepEqual(rangeContacts([a,b], Vector3.Zero(), () => false).aggro, []);
  const view = { ...defaultView, floor: -30, depth: 5 };
  assert.equal(visibleInView(view,'npc',1,-36), false);
  assert.equal(visibleInView({ ...view, isolated: new Set(['npc/1']) },'npc',1,-36), true);
});
