import test from 'node:test';
import assert from 'node:assert/strict';
import {
  axisDelta, canScale, copyName, imageKey, locationDraft, matches, modelChoices, placementError, resize, ringDelta, turn,
  wheelPose, wheelSteps,
} from '../src/components/spire/scene/library/placement.js';
import { createLocationLayer } from '../src/components/spire/scene/library/location-layer.js';

const zone = { short_name: 'befallen', zoneidnumber: 36, version: 2 };
const pose = { point: { x: 7, y: 21, z: -4 }, heading: 128, scale: 100, incline: 0, timer: 310 };

test('both object lists prefer local models without excluding secret doors', () => {
  const catalog = { availableModels: ['arch', 'chair', 'gate', 'door1'], objectMap: { CHAIR: 'befallen' } };
  const choices = kind => modelChoices(kind, catalog, zone, [{ name: 'DOOR1' }], [{ objectname: 'CHAIR_ACTORDEF' }]);
  assert.deepEqual(choices('door').map(m => m.name), ['door1', 'gate', 'chair', 'arch']);
  assert.equal(choices('object')[0].name, 'chair');
  assert.deepEqual(choices('door').filter(m => m.here).map(m => m.name), ['door1', 'chair']);
  assert.equal(matches(choices('object')[0], 'BEF chair'), true);
  assert.equal(matches({ id: 4, name: '#a_necro_acolyte' }, 'necro Acolyte'), true);
});

test('NPC portraits only share a thumbnail when the appearance matches', () => {
  const key = fields => imageKey({ kind: 'npc', row: { race: 1, gender: 0, ...fields } });
  assert.equal(key({ id: 1 }), key({ id: 2 }));
  for (const field of ['luclin_hairstyle', 'luclin_haircolor', 'luclin_beard', 'luclin_beardcolor']) {
    assert.notEqual(key({ [field]: 1 }), key({ [field]: 2 }));
  }
});

test('saving during the initial render checks the specific mesh without drawing twice', async () => {
  let finish, disposed = 0, calls = 0;
  const scene = {};
  const layer = createLocationLayer('object', {
    scene,
    instantiateObjects() {
      calls++;
      return new Promise(resolve => { finish = resolve; });
    },
  }, () => {});
  const rows = [7, 8].map(id => ({ id, objectname: 'BOX_ACTORDEF', type: 0, xpos: id, ypos: 1, zpos: 2 }));
  layer.add(rows);
  const visible = layer.addSaved(rows[1]);
  const missing = assert.rejects(layer.addSaved(rows[0]), /Could not display/);
  await Promise.resolve();
  const mesh = { metadata: { placementIndex: 1 }, dispose() { disposed++; } };
  finish([mesh]);
  await Promise.all([visible, missing]);
  assert.deepEqual(mesh.metadata.sceneLocation, { kind: 'object', id: 8 });
  await assert.rejects(layer.addSaved(rows[0]), /Could not display/);
  assert.equal(calls, 1);
  layer.dispose();
  assert.equal(disposed, 1);
});

test('snap, rotation and uniform scale use the initial pose throughout a drag', () => {
  const axis = { x: 0, y: -1, units: 0.1 };
  assert.equal(axisDelta(axis, 202, 17, false, 12), 10.3);
  assert.equal(axisDelta(axis, 202, 17, true, 12), 10);
  assert.equal(ringDelta(1, 0, 0, -1), -128);
  assert.equal(turn(-128, false), 384);
  assert.equal(turn(511, true), 0);
  assert.equal(turn(124, true), 128);
  assert.equal(resize(126, true), 130);
  assert.equal(resize(0.01, false), 1);
  assert.equal(resize(70000, false), 65535);
});

test('placement wheel wraps headings, snaps, and supports fine changes without scaling fixed models', () => {
  const start = { ...pose, heading: 0, entry: { kind: 'door' } };
  const rotated = wheelPose(start, 'heading', -1, true, false);
  assert.equal(Math.round(rotated.heading * 360 / 512), 345);
  assert.equal(wheelPose(start, 'scale', 1, true, false).scale, 110);
  assert.equal(wheelPose(start, 'scale', -1, true, true).scale, 99);
  const fixed = { ...start, entry: { kind: 'npc', row: { race: 49 } } };
  assert.equal(wheelPose(fixed, 'scale', 1, false, false), fixed);
});

test('precision wheel travel resets on reversal, pause and modifier changes', () => {
  const step = wheelSteps();
  const scroll = (deltaY, timeStamp, field = 'heading') => step({ deltaY, timeStamp }, field);
  assert.equal(scroll(-3, 1), 1);
  assert.equal(scroll(-12, 2), 0);
  assert.equal(scroll(-28, 3), 1);
  assert.equal(scroll(2, 4), -1);
  assert.equal(scroll(2, 5, 'scale'), -1);
  assert.equal(scroll(2, 400, 'scale'), -1);
  assert.equal(step({ shiftKey: true, deltaX: -1, deltaMode: 1, timeStamp: 401 }, 'heading'), 1);
});

test('model drops preserve XYZ, zone version and native scale fields', () => {
  const obj = { kind: 'object', row: { name: 'crate' } };
  const prop = locationDraft(zone, { ...pose, entry: obj, scale: 145, incline: 12 });
  assert.deepEqual([prop.xpos, prop.ypos, prop.zpos, prop.heading, prop.size_percentage, prop.incline],
    [-4, 7, 21, 128, 145, 12]);
  assert.equal(prop.objectname, 'CRATE_ACTORDEF');
  const item = { kind: 'groundSpawn', row: { id: 25, idfile: 'it63' } };
  const drop = locationDraft(zone, { ...pose, entry: item });
  assert.deepEqual([drop.version, drop.zoneid, drop.item, drop.name, drop.respawn_timer], [2, 36, 25, 'IT63_ACTORDEF', 310]);
  assert.deepEqual([drop.min_x, drop.max_x, drop.min_y, drop.max_y, drop.max_z], [-4, -4, 7, 7, 21]);
  assert.equal(canScale(item), false);
  assert.ok(placementError({ ...pose, entry: item, timer: -1 }));
});

test('sizing a shared NPC requires a valid independent copy', () => {
  const entry = { kind: 'npc', row: { id: 999, race: 3, name: 'Guard' } };
  const original = { ...pose, entry, name: 'Guard' };
  assert.equal(copyName(original), undefined);
  assert.equal(copyName({ ...original, scale: 135, name: 'Tower Guard' }), 'Tower_Guard');
  assert.equal(placementError(original), '');
  assert.ok(placementError({ ...original, name: '###', scale: 135 }));
  assert.ok(placementError({ ...original, copy: true, name: 'ø'.repeat(33) }));
  assert.equal(canScale({ ...entry, row: { race: 49 } }), false);
  assert.equal(entry.row.name, 'Guard');
});
