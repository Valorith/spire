import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as nextTick } from 'node:timers/promises';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { Scene } from '@babylonjs/core/scene.js';

// Use the real marker and appearance queues without a browser or client files.
const stub = 'data:text/javascript,export class BabylonSpawn { initializeCharacter() {} dispose() {} }';
const { BabylonSpawn } = await import(stub);
const hooks = registerHooks({
  resolve(id, context, next) {
    if (id === '../models/BabylonSpawn') return { url: stub, shortCircuit: true };
    if (id === '@bjs') return { url: 'data:text/javascript,export default {}', shortCircuit: true };
    if (id.startsWith('.') && !id.endsWith('.js')) id += '.js';
    return next(id, context);
  },
});
const { liveMarkers } = await import('../src/viewer/helpers/liveMarkers.js');
hooks.deregister();

const row = (id, race, texture = 0) => [id, 1, 0, 0, 0, 0, 'Guard', 0, 0, race, 0, texture, 6, 0, 1, id];

function layer(t, resolveAvailableSpawnModel, prefetchSpawnModel) {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const frames = [], progress = [];
  globalThis.requestAnimationFrame = callback => frames.push(callback);
  const controller = {
    ZoneController: { scene }, CameraController: {},
    SpawnController: { resolveAvailableSpawnModel, prefetchSpawnModel },
  };
  let markers;
  function connect() {
    markers?.dispose();
    markers = liveMarkers(controller, () => {}, () => {}, (...counts) => progress.push(counts));
  }
  connect();
  t.after(() => {
    markers.dispose();
    engine.dispose();
    delete globalThis.requestAnimationFrame;
  });
  const snapshot = (...changes) => markers.apply({ full: true, changes, removed: [] });
  return { scene, connect, suspend: () => markers.suspend(), snapshot, progress, frames };
}

test('Live counts distinct appearances, including missing models and cached poses on resume', async t => {
  const body = Promise.withResolvers(), missing = Promise.withResolvers();
  const load = t.mock.fn(({ race }) => race === 1 ? body.promise : missing.promise);
  const { scene, suspend, snapshot, progress } = layer(t, load);
  const mesh = new Mesh('body', scene);
  mesh.setVerticesData('position', [-1, 0, 0, 1, 0, 0, 0, 2, 0]);
  mesh.setIndices([0, 1, 2]);
  t.mock.method(BabylonSpawn.prototype, 'initializeCharacter', function () {
    Object.assign(this, {
      rootNode: mesh, getVisibleModelMeshes: () => [mesh], getPreferredVisualAnimationGroup: () => null,
      hideInvisibleBoundaryMeshes() {}, normalizeToSpawnGround() {},
    });
    return true;
  });

  snapshot(row(1, 1), row(2, 1, 255), row(3, 2), row(4, 0));
  snapshot(row(2, 1, 255), row(3, 2));
  assert.deepEqual(progress, [[0, 2]]);
  body.resolve('hum');
  await nextTick();
  snapshot(row(2, 1), row(3, 2));
  assert.deepEqual(progress, [[0, 2], [1, 2]]);
  missing.resolve(null);
  await nextTick();
  snapshot(row(2, 1), row(3, 2), row(5, 2));
  suspend();
  suspend();
  snapshot(row(6, 1));
  snapshot();
  assert.equal(load.mock.callCount(), 2);
  assert.deepEqual(progress, [[0, 2], [1, 2], [2, 2], [0, 0], [1, 1], [0, 0]]);
});

test('Live reconciles additions, removals and suspension while appearances are pending', async t => {
  const replaced = Promise.withResolvers(), pending = Promise.withResolvers();
  const loads = [null, replaced.promise, pending.promise];
  const { snapshot, suspend, progress } = layer(t, () => loads.shift());
  snapshot(row(1, 1));
  await nextTick();
  snapshot(row(1, 1), row(2, 2));
  snapshot(row(2, 2));
  snapshot(row(2, 3));
  replaced.reject(new Error('obsolete read'));
  await nextTick();
  assert.deepEqual(progress, [[0, 1], [1, 1], [1, 2], [0, 1]]);
  suspend();
  pending.resolve(null);
  await nextTick();
  assert.deepEqual(progress, [[0, 1], [1, 1], [1, 2], [0, 1], [0, 0]]);
});

test('Live waits through prefetch and a retry before counting a failed appearance', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const load = t.mock.fn(async () => { throw new Error('read failed'); });
  const { snapshot, progress, frames } = layer(t, load, async () => {});
  snapshot(row(1, 1));
  await nextTick();
  assert.deepEqual(progress, [[0, 1]]);
  frames.shift()();
  await nextTick();
  snapshot(row(2, 1));
  assert.equal(load.mock.callCount(), 2);
  assert.equal(warn.mock.callCount(), 1);
  assert.deepEqual(progress, [[0, 1], [1, 1]]);
});

test('Live ignores stale loads after same-key repop and instance replacement', async t => {
  const old = Promise.withResolvers(), current = Promise.withResolvers(), late = Promise.withResolvers();
  const requests = [old.promise, current.promise, late.promise, null];
  const { connect, snapshot, progress } = layer(t, () => requests.shift());
  snapshot(row(1, 1));
  snapshot();
  snapshot(row(2, 1));
  old.resolve(null);
  await nextTick();
  assert.deepEqual(progress, [[0, 1], [0, 0], [0, 1]]);
  current.resolve(null);
  await nextTick();
  snapshot(row(3, 2));
  connect();
  snapshot(row(4, 2));
  late.resolve(null);
  await nextTick();
  assert.deepEqual(progress, [[0, 1], [0, 0], [0, 1], [1, 1], [0, 1], [0, 1], [1, 1]]);
});
