import assert from 'node:assert/strict';
import test from 'node:test';
import { Bone } from '@babylonjs/core/Bones/bone.js';
import { Skeleton } from '@babylonjs/core/Bones/skeleton.js';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { Scene } from '@babylonjs/core/scene.js';
import { createPoseBoundsSampler } from '../src/viewer/helpers/poseBounds.js';

test('sampled pose bounds agree with Babylon through changes in rotation, scale and translation', t => {
  const engine = new NullEngine();
  t.after(() => engine.dispose());
  const scene = new Scene(engine);
  const mesh = new Mesh('actor', scene);
  const skeleton = new Skeleton('character', 'character', scene);
  mesh.skeleton = skeleton;
  const bones = [0, 1, 2, 3].map(i => new Bone('joint' + i, skeleton, null, Matrix.Identity()));
  mesh.setVerticesData('position', [1, 2, 3, -2, 3, 4, 1, -3, 0, 0, 0, 5]);
  mesh.setVerticesData('matricesIndices', [0, 0, 0, 0, 1, 0, 0, 0, 2, 3, 0, 0, 1, 3, 2, 0]);
  mesh.setVerticesData('matricesWeights', [1, 0, 0, 0, 0.75, 0.25, 0, 0, 0.5, 0.5, 0, 0, 0.4, 0.3, 0.2, 0.1]);
  mesh.setIndices([0, 1, 2, 1, 2, 3]);
  mesh.scaling.set(-1, 1.75, 2);
  mesh.rotation.set(0.1, -2, 0.2);
  mesh.position.set(100, -10, 200);
  mesh.computeWorldMatrix(true);
  const sample = createPoseBoundsSampler(mesh);
  for (let frame = 0; frame < 16; frame++) {
    bones.forEach((bone, i) => {
      bone.setPosition(new Vector3(i * frame, -frame, i));
      bone.setRotation(new Vector3(0.3 * frame, i, frame - i));
      bone.setScale(new Vector3(1, 1 + frame / 16, 1));
    });
    skeleton.prepare(true);
    const actual = sample();
    mesh.refreshBoundingInfo(true, true);
    const reference = mesh.getBoundingInfo().boundingBox;
    for (const key of ['minimumWorld', 'maximumWorld']) {
      assert.ok(Vector3.Distance(actual[key], reference[key]) < 0.0001, key + ' at frame ' + frame);
    }
  }
  mesh.numBoneInfluencers = 8;
  assert.equal(createPoseBoundsSampler(mesh), null);
});

test('unsupported geometry stays on the regular bounding path', () => {
  assert.equal(createPoseBoundsSampler({}), null);
  assert.equal(createPoseBoundsSampler({ skeleton: {}, morphTargetManager: {} }), null);
  assert.equal(createPoseBoundsSampler({ skeleton: {}, getVerticesData: () => null }), null);
});
