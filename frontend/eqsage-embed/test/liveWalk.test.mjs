import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as nextTick } from 'node:timers/promises';
import { Ray } from '@babylonjs/core/Culling/ray.core.js';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { Scene } from '@babylonjs/core/scene.js';
import { zoneSpawnCloneOptions } from '../src/viewer/helpers/animationValidation.js';
import { LivePositions } from '../src/viewer/helpers/livePositions.js';
import { pickLiveActor } from '../src/viewer/helpers/liveSelection.js';
import { bakeLiveWalk, liveWalkHit, stepLiveWalk, updateLiveWalk } from '../src/viewer/helpers/liveWalk.js';

// Replace only the browser's character loader. Exercise the real queue,
// Babylon mesh buffers and walk sampler without a configured game client.
const stub = 'data:text/javascript,export class BabylonSpawn { initializeCharacter() {} dispose() {} }';
const { BabylonSpawn } = await import(stub);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '../models/BabylonSpawn') return { url: stub, shortCircuit: true };
    return next(specifier, context);
  },
});
const { liveModels } = await import('../src/viewer/helpers/liveModels.js');
hooks.deregister();

const attribute = 'bakedVertexAnimationSettingsInstanced';

function makePart(t) {
  const engine = new NullEngine();
  t.after(() => engine.dispose());
  return new Mesh('body', new Scene(engine));
}

test('Edit, moving and dead actors cache separate options for the exact animation set', () => {
  const clips = ['o01', 'p04', 'l01', 'd05', 'c01', 'l02', 'l09'].map(name => ({
    name, from: 0, to: 60,
    targetedAnimations: [{ animation: { getKeys: () => [{ value: 0 }, { value: 1 }] } }],
  }));
  const container = { animationGroups: clips };
  for (const [death, walk] of [[false, true], [true, false], [false, false], [true, true]]) {
    const options = zoneSpawnCloneOptions(container, death, walk);
    assert.equal(options.predicate(clips[2]), walk);
    assert.equal(options.predicate(clips[3]), death);
    assert.equal(options.predicate(clips[4]), false);
    assert.equal(options.predicate(clips[5]), walk);
    assert.equal(options.predicate(clips[6]), walk);
    assert.equal(zoneSpawnCloneOptions(container, death, walk), options);
    assert.notEqual(zoneSpawnCloneOptions({ animationGroups: [...clips] }, death, walk), options);
  }
});

const row = (id, race, x, texture = 0, kind = 1, size = 6, level = 1) =>
  [id, kind, x, 40, 10, 0, 'Guard', 0, 0, race, 0, texture, size, 0, level, id];

function roster(t, scene, resolveAvailableSpawnModel) {
  const positions = new LivePositions();
  const models = liveModels({ SpawnController: { resolveAvailableSpawnModel } }, scene, positions);
  t.after(() => models.dispose());
  const apply = (changes, removed = []) => {
    if (positions.apply({ changes, removed, full: !positions.haveSnapshot }, 0)) models.reconcile();
    for (const a of positions.actors.values()) a.groundY = a.z;
  };
  return { models, positions, apply, actor: id => positions.actors.get(id) };
}

test('Live prioritizes the nearest member, selection and camera changes across three appearance slots', async t => {
  const scene = { activeCamera: { position: { x: 40, y: 10, z: 0 } } };
  const started = [], ready = [], frames = [];
  globalThis.requestAnimationFrame = callback => frames.push(callback);
  t.after(() => { delete globalThis.requestAnimationFrame; });
  const { models, apply, actor } = roster(t, scene, ({ race }) => {
    started.push(race);
    return new Promise(resolve => ready.push(resolve));
  });
  const finish = async () => {
    ready.shift()(null);
    await nextTick();
    frames.shift()?.();
  };
  apply([row(1, 1, 500), row(2, 2, 900), row(3, 3, 20), row(4, 4, 4), row(5, 5, 1), row(6, 2, 0)]);
  assert.deepEqual(started, [2, 5]);
  models.prioritize(actor(1));
  apply([row(1, 6, 500)]);
  assert.deepEqual(started, [2, 5]);
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.deepEqual(started, [2, 5, 6]);
  assert.equal(frames.length, 0);
  scene.activeCamera.position.z = 19;
  await finish();
  assert.deepEqual(started, [2, 5, 6, 3]);
  models.dispose();
  while (ready.length) await finish();
  assert.equal(started.length, 4);
});

test('Live discards a stale third load and reuses its slot while the first two are blocked', async t => {
  const frames = [], blocked = Promise.withResolvers(), third = Promise.withResolvers();
  globalThis.requestAnimationFrame = callback => frames.push(callback);
  t.after(() => { delete globalThis.requestAnimationFrame; });
  const init = t.mock.method(BabylonSpawn.prototype, 'initializeCharacter', () => false);
  const { apply, models } = roster(t, {}, ({ race }) => race === 3 ? third.promise : blocked.promise);
  apply([row(1, 1, 0), row(2, 2, 0)]);
  apply([row(3, 3, 0)]);
  assert.equal(frames.length, 1);
  frames.shift()();
  apply([], [3]);
  apply([row(3, 3, 0)]);
  assert.equal(frames.length, 0);
  third.resolve('hum');
  await nextTick();
  assert.equal(init.mock.callCount(), 0);
  frames.shift()();
  await nextTick();
  assert.equal(init.mock.callCount(), 1);
  models.dispose();
  blocked.resolve('hum');
  await nextTick();
  assert.equal(init.mock.callCount(), 1);
  assert.equal(frames.length, 0);
});

test('a warm cache cannot refill more than one slot during the same paint', async t => {
  const frames = [], started = [];
  globalThis.requestAnimationFrame = callback => frames.push(callback);
  t.after(() => { delete globalThis.requestAnimationFrame; });
  const { apply } = roster(t, {}, async ({ race }) => {
    started.push(race);
    return null;
  });
  apply([1, 2, 3, 4, 5].map(n => row(n, n, n)));
  await nextTick();
  assert.deepEqual(started, [1, 2]);
  for (let expected = 3; expected <= 5; expected++) {
    assert.equal(frames.length, 1);
    frames.shift()();
    await nextTick();
    assert.equal(started.length, expected);
  }
  assert.equal(frames.length, 0);
});

test('warm poses yield to paint, prioritize the latest selection and stop after exit', async t => {
  const frames = [], idle = [], started = [];
  globalThis.requestAnimationFrame = callback => frames.push(callback);
  globalThis.requestIdleCallback = (callback, { timeout }) => {
    assert.ok(timeout > 0 && timeout <= 33);
    idle.push(callback);
  };
  t.after(() => { delete globalThis.requestAnimationFrame; delete globalThis.requestIdleCallback; });
  const { apply, actor, models } = roster(t, {}, async ({ race }) => {
    started.push(race);
    return null;
  });
  apply([1, 2, 3, 4].map(n => row(n, n, n)));
  await nextTick();
  frames.shift()();
  models.prioritize(actor(4));
  assert.deepEqual(started, [1, 2]);
  assert.equal(idle.length, 1);
  idle.shift()();
  await nextTick();
  assert.deepEqual(started, [1, 2, 4]);
  frames.shift()();
  models.dispose();
  idle.shift()();
  await nextTick();
  assert.deepEqual(started, [1, 2, 4]);
  assert.equal(frames.length, 0);
});

test('Live retries a rejected appearance once and discards obsolete work', async t => {
  const frames = [], attempts = [], warn = t.mock.method(console, 'warn', () => {});
  globalThis.requestAnimationFrame = callback => frames.push(callback);
  t.after(() => { delete globalThis.requestAnimationFrame; });
  const { apply } = roster(t, {}, async ({ race }) => {
    attempts.push(race);
    if (race !== 3) throw new Error('failed asset read');
    return null; // missing archive
  });
  apply([row(1, 1, 0), row(2, 2, 0), row(3, 3, 0), row(4, 1, 0)]);
  await nextTick();
  apply([], [2]);
  for (let i = 0; i < 4; i++) {
    for (const callback of frames.splice(0)) callback();
    await nextTick();
  }
  assert.deepEqual(attempts, [1, 2, 3, 1]);
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(frames.length, 0);
});

test('Live shares default textures and only re-uploads changed appearances', t => {
  const npc = makePart(t), player = new Mesh('player', npc.getScene());
  const { models, apply, actor } = roster(t, npc.getScene(), () => null);
  apply([row(1, 1, 1), row(2, 1, 2, 255), row(3, 1, 3, 2, 0)]);
  assert.equal(actor(1).model, actor(2).model);
  assert.notEqual(actor(1).model, actor(3).model);
  actor(1).model.parts.push(npc);
  actor(3).model.parts.push(player);
  const draw = () => models.draw([true, true]);
  draw();
  const npcUpload = t.mock.method(npc, 'thinInstanceBufferUpdated');
  const playerUpload = t.mock.method(player, 'thinInstanceBufferUpdated');
  apply([row(1, 1, 1, 0, 1, 6, 2)]);
  draw();
  assert.equal(npcUpload.mock.callCount(), 0);
  apply([], [1]);
  draw();
  assert.equal(npcUpload.mock.callCount(), 1);
  assert.equal(actor(2).drawIndex, 0);
  assert.equal(npc.thinInstanceCount, 1);
  apply([row(2, 1, 2, 255, 1, 12)]);
  draw();
  assert.equal(actor(2).scale, 2);
  assert.equal(npcUpload.mock.callCount(), 2);
  models.refilter(1);
  models.draw([true, false]);
  assert.equal(npc.isEnabled(), false);
  assert.equal(playerUpload.mock.callCount(), 0);
});

function rigSource(t) {
  const source = makePart(t), scene = source.getScene();
  Object.assign(scene.getEngine().getCaps(), { textureFloat: true, maxVertexTextureImageUnits: 4 });
  source.setVerticesData('position', [-1, 0, 0, 1, 0, 0, 0, 2, 0]);
  source.setVerticesData('matricesIndices', new Float32Array(12));
  source.setVerticesData('matricesWeights', [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
  source.setIndices([0, 1, 2]);
  source.scaling.x = -1;
  globalThis.requestAnimationFrame = callback => setImmediate(callback);
  t.after(() => { delete globalThis.requestAnimationFrame; });
  return source;
}

async function sampleRig(t, fail = false, fallback = false) {
  const source = rigSource(t), scene = source.getScene();
  const vertices = Array.from(source.getVerticesData('position'));
  const matrices = new Float32Array(32);
  Matrix.Identity().copyToArray(matrices);
  Matrix.Identity().copyToArray(matrices, 16);
  source.skeleton = { bones: [{}], getTransformMatrices: () => matrices };
  const skin = t.mock.method(source, 'getPositionData');
  const clip = { name: 'l01', from: 0, to: 6, targetedAnimations: [{
    animation: { framePerSecond: 30, getKeys: () => [{ value: 0 }, { value: 1 }] },
  }] };
  const loaded = Promise.withResolvers();
  t.mock.method(BabylonSpawn.prototype, 'initializeCharacter', function () {
    Object.assign(this, {
      rootNode: source, liveSkeleton: source.skeleton,
      animationGroups: fallback ? [clip, { ...clip, name: 'l02' }] : [clip],
      getVisibleModelMeshes: () => [source], getPreferredVisualAnimationGroup: () => null,
      hideInvisibleBoundaryMeshes() {}, normalizeToSpawnGround() {}, synchronizeSkeletonPose() {},
      captureAnimationTargetValues: () => matrices.slice(),
      restoreAnimationTargetValues: saved => matrices.set(saved),
      applyAnimationGroupFrame(current, frame) {
        const invalid = current === clip && frame > 1;
        Matrix.Translation(0, invalid && fail === 'bounds' ? 999 : 1 + frame / 5, 0).copyToArray(matrices);
        if (invalid && fail === true) throw new Error('malformed frame');
      },
    });
    return true;
  });
  t.mock.method(BabylonSpawn.prototype, 'dispose', loaded.resolve);
  const { models, apply, actor } = roster(t, scene, () => 'hum');
  apply([row(1, 1, 0)]);
  await loaded.promise;
  await nextTick();
  models.draw([true, true]);
  const group = actor(1).model;
  assert.equal(group.parts.length, 1);
  assert.deepEqual(Array.from(source.getIndices()), [0, 1, 2]);
  assert.deepEqual(Array.from(group.parts[0].getIndices()), [0, 2, 1]);
  return { group, part: group.parts[0], skin, vertices, apply };
}

// Like an AssetContainer, clone the mesh, rig and animation targets on
// every opening, but share the imported geometry and native tracks.
function reopenRig(t, boneCount = 1, frames = 6) {
  const source = rigSource(t), scene = source.getScene();
  const liveSkeleton = { bones: Array(boneCount).fill({}) };
  const keys = [{ value: 0 }, { value: 1 }];
  const animation = { framePerSecond: 30, getKeys: () => keys, targetProperty: 'position' };
  const sample = t.mock.fn();
  async function open({ key = '1/0/0/false', actor, track = animation, idle = 0, stale = () => false } = {}) {
    const body = source.clone('actor');
    const matrices = new Float32Array((boneCount + 1) * 16);
    Matrix.Translation(0, idle, 0).copyToArray(matrices);
    body.skeleton = { ...liveSkeleton, getTransformMatrices: () => matrices };
    const group = { key };
    await bakeLiveWalk({
      rootNode: body, liveSkeleton, scale: 1,
      animationGroups: [{ name: 'l01', from: 0, to: frames, targetedAnimations: [{ animation: track, target: body }] }],
      captureAnimationTargetValues: () => matrices.slice(),
      restoreAnimationTargetValues: saved => matrices.set(saved),
      synchronizeSkeletonPose() {},
      applyAnimationGroupFrame(_, frame) {
        sample();
        Matrix.Translation(0, 1 + frame / frames, 0).copyToArray(matrices);
      },
      ...actor,
    }, [body], group, stale);
    body.dispose();
    return group;
  }
  return { open, source, sample, animation, scene };
}

test('reopening Live reuses native samples and bounds with fresh GPU and playback state', async t => {
  const { open, sample, scene } = reopenRig(t);
  const first = await open();
  const { matrices, manager } = first.walk;
  const texture = manager.texture;
  stepLiveWalk(first.walk, 100);
  manager.dispose(true);
  assert.equal(scene.textures.includes(texture), false);
  const second = await open();
  assert.equal(sample.mock.callCount(), 6);
  assert.equal(second.walk.matrices, matrices);
  assert.equal(second.top, first.top);
  assert.equal(second.radius, first.radius);
  assert.notEqual(second.walk.manager, manager);
  assert.notEqual(second.walk.manager.texture, texture);
  assert.equal(second.walk.index, 0);
  second.walk.manager.dispose(true);
  assert.equal(scene.textures.length, 0);
  assert.equal(scene.meshes.length, 1);
  // Exercise the same disposal signal while the test still owns the
  // template. A lingering reference to a scene must not keep its cycles.
  scene.onDisposeObservable.notifyObservers(scene);
  const reopened = await open();
  assert.notEqual(reopened.walk.matrices, matrices);
  reopened.walk.manager.dispose(true);
});

test('walk reuse requires the same rig, dressed buffers, pose, orientation, scale and native animation', async t => {
  const { open, source, animation } = reopenRig(t);
  const first = (await open()).walk.matrices;
  for (const options of [
    { key: '1/0/2/false' }, { actor: { liveSkeleton: {} } }, { actor: { scale: 2 } },
    { actor: { secondaryHeadAsset: 'humhe01' } }, { actor: { appearanceBoundsKey: '/hair=1' } },
    { track: { ...animation } }, { idle: .125 },
  ]) {
    const group = await open(options);
    assert.notEqual(group.walk.matrices, first);
    if (options.idle) assert.equal(group.walk.matrices[13], options.idle);
    group.walk.manager.dispose(true);
  }
  source.rotation.y = Math.PI;
  assert.notEqual((await open()).walk.matrices, first);
  source.rotation.y = 0;
  source.setVerticesData('position', [-2, 0, 0, 2, 0, 0, 0, 4, 0]);
  const changed = await open();
  assert.equal(changed.radius, 2);
  assert.notEqual(changed.walk.matrices, first);
  const donor = { actor: { previewAnimationDonor: { expected: true, donorName: 'hum' } } };
  assert.notEqual((await open(donor)).walk.matrices, (await open(donor)).walk.matrices);
  source.metadata = { secondaryHeadBoneRemappedIndexCount: 10 };
  assert.notEqual((await open()).walk.matrices, (await open()).walk.matrices);
  source.metadata = null;
  source.setVerticesData('position', source.getVerticesData('position'), true);
  assert.notEqual((await open()).walk.matrices, (await open()).walk.matrices);
});

test('interrupted cycles never populate the cache and changing the animation keys forces resampling', async t => {
  const { open, sample, animation } = reopenRig(t);
  const aborted = await open({ stale: () => sample.mock.callCount() > 0 });
  assert.equal(aborted.walk, undefined);
  const before = sample.mock.callCount();
  const valid = await open();
  assert.equal(sample.mock.callCount(), before + 6);
  const next = [{ value: 1 }, { value: 3 }];
  animation.getKeys = () => next;
  assert.notEqual((await open()).walk.matrices, valid.walk.matrices);
});

test('scene samples evict the least recently used appearance and enforce the byte cap', async t => {
  for (const [bones, frames, capacity] of [[1, 6, 32], [1024, 48, 3]]) {
    const { open, scene } = reopenRig(t, bones, frames);
    scene.getEngine().getCaps().maxTextureSize = 8192;
    const cycle = async key => {
      const { walk } = await open({ key });
      walk.manager.dispose(true);
      return walk.matrices;
    };
    const first = await cycle(0), second = await cycle(1);
    for (let i = 2; i < capacity; i++) await cycle(i);
    assert.equal(await cycle(0), first);
    await cycle(capacity);
    assert.equal(await cycle(0), first);
    assert.notEqual(await cycle(1), second);
    assert.equal(scene.textures.length, 0);
  }
});

test('Live uploads bind vertices once, bounds the cycle and frees its texture at despawn', async t => {
  const { group, part, skin, vertices, apply } = await sampleRig(t);
  assert.equal(skin.mock.callCount(), 0);
  assert.deepEqual(Array.from(part.getVerticesData('position')), vertices);
  assert.equal(part.numBoneInfluencers, 1);
  assert.equal(group.top, 3);
  assert.equal(group.radius, 1);
  assert.equal(part.bakedVertexAnimationManager, group.walk.manager);
  const dispose = t.mock.method(group.walk.manager.texture, 'dispose');
  apply([], [1]);
  assert.equal(dispose.mock.callCount(), 1);
  assert.equal(part.isDisposed(), true);
});

test('Live restores the standing fallback after a failed walk sample', async t => {
  const { group, part, skin } = await sampleRig(t, true);
  assert.equal(skin.mock.callCount(), 1);
  assert.equal(group.walk, undefined);
  assert.equal(group.top, 2);
  assert.deepEqual(Array.from(part.getVerticesData('position')), [1, 0, 0, -1, 0, 0, 0, 2, 0]);
});

for (const failure of ['bounds', true]) {
  test(`Live restores the idle pose and tries the run after ${failure === true ? 'a sample error' : 'invalid walk bounds'}`, async t => {
    const { group, skin } = await sampleRig(t, failure, true);
    assert.equal(skin.mock.callCount(), 0);
    assert.equal(group.top, 3);
    assert.equal(group.walk.matrices[13], 0);
    assert.equal(group.walk.matrices[group.walk.stride + 13], 0);
  });
}

test('Live advances the authored cycle at frame centers and wraps without playing the idle row', () => {
  const walk = { count: 4, seconds: 2, manager: {} };
  for (const [ms, frame] of [[0, 0], [499, 0], [500, 1], [1999, 3], [2000, 0], [6500, 1]]) {
    stepLiveWalk(walk, ms);
    assert.equal(walk.index, frame);
    assert.equal(walk.manager.time, frame + .5);
  }
});

test('Live keeps per-actor phases through growth and filtering and skips unchanged uploads', t => {
  const part = makePart(t);
  const bind = t.mock.method(part, 'thinInstanceSetBuffer');
  const upload = t.mock.method(part, 'thinInstanceBufferUpdated');
  const player = { id: 5, category: 0, drawIndex: 0, walking: true };
  const npc = { id: 6, category: 1, drawIndex: 1, walking: true };
  const group = { walk: { count: 4 }, members: [player], parts: [part], buffer: new Float32Array(16) };
  const settings = () => Array.from(part.getVertexBuffer(attribute).getData());
  updateLiveWalk(group, [true, true]);
  assert.deepEqual(settings(), [1, 4, 1, 1]);
  group.members.push(npc);
  group.buffer = new Float32Array(32);
  updateLiveWalk(group, [true, true]);
  assert.deepEqual(settings(), [1, 4, 1, 1, 1, 4, 2, 1]);
  assert.equal(group.walk.active, true);

  npc.drawIndex = 0;
  updateLiveWalk(group, [false, true]);
  assert.deepEqual(settings().slice(0, 4), [1, 4, 2, 1]);
  updateLiveWalk(group, [false, true]);
  assert.equal(bind.mock.callCount(), 2);
  assert.equal(upload.mock.callCount(), 1);
  npc.walking = false;
  updateLiveWalk(group, [false, true]);
  assert.deepEqual(settings().slice(0, 4), [0, 0, 0, 0]);
  assert.equal(group.walk.active, false);
  assert.equal(upload.mock.callCount(), 2);
});

test('Live compares label, posed triangle and wall depths without skinning distant bodies', t => {
  const part = makePart(t);
  part.material = new StandardMaterial('body', part.getScene());
  part.setVerticesData('position', [-1, 0, 0, 1, 0, 0, 0, 2, 0]);
  part.setVerticesData('matricesIndices', new Float32Array(12));
  part.setVerticesData('matricesWeights', [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
  part.setIndices([0, 1, 2]);
  const buffer = Matrix.Scaling(2, 2, 2).setTranslationFromFloats(0, 0, 10).m;
  const model = { parts: [part], buffer, top: 2, radius: 1 };
  const body = { id: 1, category: 0, x: 10, y: 0, groundY: 0, scale: 2, drawIndex: 0, model };
  const label = { id: 2, category: 0 };
  const actors = new Map([[1, body], [2, label]]);
  const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0 }) };
  const scene = {
    getEngine: () => ({ getRenderingCanvas: () => canvas }),
    createPickingRay: x => new Ray(new Vector3(x, 2, 0), Vector3.Forward()),
  };
  const pick = (text, wall = Infinity, x = 0) => {
    const zone = { scene, getSurfaceMeshes: () => [], pickVisibleSurface: () => ({ distance: wall }) };
    const plates = { pick: (_, limit) => text < limit && { actor: label, distance: text } };
    return pickLiveActor(zone, { clientX: x, clientY: 0 }, actors, [true], plates)?.id;
  };
  assert.equal(pick(10.5), body.id);
  assert.equal(pick(9.5), label.id);
  assert.equal(pick(10.5, 9.5), undefined);
  // A step moves the scaled triangle from depth 10 to 9, ahead of the text.
  const matrices = new Float32Array(32);
  Matrix.Translation(0, 0, -.5).copyToArray(matrices, 16);
  model.walk = { matrices, settings: [1, 1, 0, 1], stride: 16, count: 1, index: 0 };
  assert.equal(pick(9.5), body.id);
  assert.equal(pick(8.5), label.id);
  assert.equal(pick(9.5, 8.5), undefined);
  assert.equal(pick(9.5, Infinity, 1.5), label.id); // Inside the sphere, outside the triangle.
  const skin = t.mock.method(part, 'getVerticesData');
  assert.equal(pick(3), label.id);
  assert.equal(pick(9.5, 3), undefined);
  assert.equal(skin.mock.callCount(), 0);
});

test('Live picks the weighted triangle at the displayed stride and returns world distance', t => {
  const part = makePart(t);
  part.setVerticesData('position', [-1, -1, 0, 1, -1, 0, 0, 1, 0]);
  part.setVerticesData('matricesIndices', [0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0]);
  part.setVerticesData('matricesWeights', [.25, .75, 0, 0, .25, .75, 0, 0, .25, .75, 0, 0]);
  part.setIndices([0, 1, 2]);
  // The first bone stays still. The second carries 75% of each vertex.
  const matrices = new Float32Array(3 * 32);
  for (const [row, x, z] of [[0, 0, 2], [1, -4, 6], [2, 4, 10]]) {
    Matrix.Translation(0, 0, 2).copyToArray(matrices, row * 32);
    Matrix.Translation(x, 0, z).copyToArray(matrices, row * 32 + 16);
  }
  const walk = { matrices, count: 2, stride: 32, seconds: 1, manager: {} };
  const actor = { id: 5, walking: true, category: 0, drawIndex: 1, scale: 2, model: { walk } };
  const idle = { ...actor, walking: false, drawIndex: 0 };
  updateLiveWalk({ walk, parts: [part], members: [idle, actor], buffer: new Float32Array(32) }, [true]);
  const pick = (target, x, z = 0) => liveWalkHit(new Ray(new Vector3(x, 0, z), Vector3.Forward()), part, target);
  stepLiveWalk(walk, 0);
  assert.equal(pick(idle, 0), 4);
  assert.equal(pick(actor, 0), Infinity);
  assert.equal(pick(actor, 3), 16);
  assert.equal(pick(actor, 3, 9), Infinity);
  stepLiveWalk(walk, 500);
  assert.equal(pick(actor, 3), Infinity);
  assert.equal(pick(actor, -3), 10);
  assert.equal(pick(idle, 0), 4);
});
