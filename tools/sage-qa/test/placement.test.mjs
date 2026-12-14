import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dominantSkinBone,
  influencingBoneNames,
  remapHeadSkin,
} from '../../../frontend/eqsage-embed/src/viewer/helpers/headSkinning.js';
import {
  getCharacterHeadOrientationPolicy,
} from '../../../frontend/eqsage-embed/sage/lib/util/character-texture-orientation.js';
import {
  toDoorPlacement,
  toDoorPayload,
  stripDoorEditorFields,
} from '../../../frontend/eqsage-embed/src/components/spire/door-placement.js';

const rig = (...entries) => ({
  bones: entries.map(([name, index]) => ({ name, getIndex: () => index })),
});
const source = rig(['helper', -1], ['Clone of HE', 2], ['ne', 1], ['root', 0]);
const target = rig(['root', 0], ['ne', 2], ['he', 1]);
const clone = (buffers) => ({
  skeleton: source,
  buffers,
  getVerticesData(kind) { return this.buffers[kind]; },
  makeGeometryUnique() { this.buffers = { ...this.buffers }; },
  setVerticesData(kind, values) { this.buffers[kind] = values; },
});

test('head tracking follows the strongest joint across numbered face pieces', () => {
  const skeleton = rig(['helper', -1], ['bone030', 2], ['bone010', 1], ['root', 0]);
  const first = clone({ matricesIndices: [1, 2, 0, 0], matricesWeights: [0.8, 0.2, 0, 0] });
  const second = clone({
    matricesIndices: [2, 0, 0, 0], matricesWeights: [0.5, 0, 0, 0],
    matricesIndicesExtra: [2, 0, 0, 0], matricesWeightsExtra: [0.5, 0, 0, 0],
  });
  first.skeleton = second.skeleton = skeleton;
  assert.equal(dominantSkinBone([first, second]).name, 'bone030');
  assert.equal(dominantSkinBone([clone({})]), undefined);
});

test('head remaps use skin indices, ignore padding and isolate sibling clones', () => {
  const buffers = {
    matricesIndices: new Uint8Array([2, 99, 0, 0]),
    matricesWeights: [0.75, 0, 0, 0],
    matricesIndicesExtra: [1, 0, 0, 0],
    matricesWeightsExtra: [0.25, 0, 0, 0],
  };
  const first = clone(buffers);
  const second = clone(buffers);
  assert.deepEqual(influencingBoneNames(first, source), ['he', 'ne']);
  assert.equal(remapHeadSkin(first, target).pass, true);
  assert.deepEqual([...first.buffers.matricesIndices], [1, 0, 0, 0]);
  assert.deepEqual([...first.buffers.matricesIndicesExtra], [2, 0, 0, 0]);
  assert.deepEqual(influencingBoneNames(first, first.skeleton), ['he', 'ne']);
  assert.deepEqual([...second.buffers.matricesIndices], [2, 99, 0, 0]);
  assert.deepEqual(second.buffers.matricesIndicesExtra, [1, 0, 0, 0]);
  assert.equal(remapHeadSkin(second, source).pass, true);
});

test('incompatible weighted joints leave both sets and the skeleton intact', () => {
  const buffers = {
    matricesIndices: [2, 0, 0, 0],
    matricesWeights: [0.9, 0, 0, 0],
    matricesIndicesExtra: [1, 0, 0, 0],
    matricesWeightsExtra: [0.1, 0, 0, 0],
  };
  const mesh = clone(buffers);
  const result = remapHeadSkin(mesh, rig(['root', 0], ['he', 1]));
  assert.equal(result.pass, false);
  assert.deepEqual(result.unresolvedBones, ['ne']);
  assert.equal(mesh.skeleton, source);
  assert.equal(mesh.buffers, buffers);
  assert.equal(mesh.buffers.matricesIndices[0], 2);
});

test('swapping the same bitmap onto two different head UV layouts preserves each layout', () => {
  const swap = (sourceName) => getCharacterHeadOrientationPolicy({
    name: 'QCFHESK01', metadata: { spireHeadSourceName: sourceName },
  });
  assert.equal(swap('QCFHE0001').geometryUvFlipped, false);
  assert.equal(swap('QCFHE0101').geometryUvFlipped, true);
});

test('door transforms use the live mesh and preserve signed fractional coordinates', () => {
  const door = {
    name: 'TEST', pos_x: 1.125, pos_y: -8.25, pos_z: 9.75,
    size: 100, heading: 511.5, incline: 12, version: 1, zone: 'test',
  };
  assert.deepEqual(stripDoorEditorFields(toDoorPayload(toDoorPlacement(door))), door);
  const mesh = {
    position: { x: 0.03125, y: -2.75, z: -71.125 },
    rotation: { y: -Math.PI / 2 },
    scaling: { y: 1.375 },
  };
  const saved = stripDoorEditorFields(toDoorPayload(toDoorPlacement(door), null, mesh));
  assert.deepEqual(saved, {
    ...door, pos_x: -71.125, pos_y: 0.03125, pos_z: -2.75, heading: 128, size: 138,
  });
});

test('a hinged leaf reaches the opposite jamb at the four EQ headings', () => {
  // DOOR1 spans ten units down local -Z from the hinge. These are the
  // opening directions in Befallen, independent of the inverse encoder.
  for (const [heading, dx, dy] of [
    [0, -10, 0], [128, 0, 10], [256, 10, 0], [384, 0, -10],
  ]) {
    const yaw = toDoorPlacement({ heading }).rotateY * Math.PI / 180;
    assert.ok(Math.abs(-10 * Math.cos(yaw) - dx) < 0.0001);
    assert.ok(Math.abs(-10 * Math.sin(yaw) - dy) < 0.0001);
  }
});

test('editing a shared inclined door preserves its scope and signed tilt', () => {
  const door = toDoorPlacement({ version: -1, heading: 64, incline: -128 });
  assert.equal(door.rotateZ, -90);
  assert.equal(door.rotateY, 315);
  const saved = toDoorPayload(door, { version: 3, short_name: 'example' });
  assert.equal(saved.version, -1);
  assert.equal(saved.incline, -128);
  assert.equal(saved.heading, 64);
});
