import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as nextTick } from 'node:timers/promises';

// Let Node load the real controller, replacing Vite's browser dependencies
// and the client file/archive bridge.
const stubs = {
  '@bjs': 'export default { Color3: class {} }',
  '../../state': 'export const GlobalStore = {}',
  'sage-core/util/fileHandler': [
    'export const getEQFile = null, getEQFileDirectoryRevision = null;',
    'export const getEQFileExists = (...args) => window.exists(...args);',
  ].join('\n'),
  '../../components/zone/processZone': [
    'export const GLOBAL_VERSION = 0, characterModelSources = () => [], processGlobal = null;',
    'export const processCharacterModelArchive = (...args) => window.archive(...args);',
  ].join('\n'),
};
const hooks = registerHooks({
  resolve(id, context, next) {
    if (stubs[id]) return { url: 'data:text/javascript,' + encodeURIComponent(stubs[id]), shortCircuit: true };
    if (id.endsWith('.json')) return { ...next(id, context), importAttributes: { type: 'json' } };
    if (/^(?:\.|sage-core\/|@babylonjs\/)/.test(id) && !id.endsWith('.js')) id += '.js';
    return next(id, context);
  },
});
const { spawnController: controller } = await import('../src/viewer/controllers/SpawnController.js');
const { liveModels } = await import('../src/viewer/helpers/liveModels.js');
hooks.deregister();

const human = { race: 1, gender: 0 };
const rig = { rootNodes: [{ metadata: { spireCharacterModelCacheVersion: 1 } }] };
const load = () => controller.getAssetContainer('hum', false, { livePose: true });

test.beforeEach(t => {
  controller.setGameController({ currentScene: {} });
  controller.clearAssetContainer();
  controller.modelAvailabilityPromises = {};
  globalThis.window = { __spireSagePreview: true, exists: async () => false, archive: async () => false };
  t.after(() => { delete globalThis.window; });
  t.mock.method(console, 'warn', () => {});
});

test('a rejected archive lookup is shared only in flight and the next Live lookup can recover', async t => {
  let ready = false;
  window.exists = async () => ready;
  window.archive = t.mock.fn(async () => {
    ready = true;
    return true;
  });
  window.archive.mock.mockImplementationOnce(async () => { throw new Error('archive read failed'); });
  const resolve = () => controller.resolveAvailableSpawnModel(human);
  await Promise.all([assert.rejects(resolve(), /archive read failed/), assert.rejects(resolve(), /archive read failed/)]);
  assert.equal(window.archive.mock.callCount(), 1);
  assert.equal(await resolve(), 'hum');
  assert.equal(await resolve(), 'hum');
  assert.equal(window.archive.mock.callCount(), 2);
});

test('Live retries model conversion after a rejected archive and reuses the recovered rig', async t => {
  let ready = false;
  window.archive = async () => {
    if (!ready) throw new Error('conversion failed');
    return true;
  };
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async () => ready ? rig : null);
  const first = load();
  assert.equal(load(), first);
  await assert.rejects(first, /conversion failed/);
  ready = true;
  assert.equal(await load(), rig);
  assert.equal(await load(), rig);
  assert.equal(read.mock.callCount(), 2);
});

test('Live retries the actual file after both bridge reads fail and reuses it on repop', async t => {
  window.exists = async () => true;
  window.gameController = { SpawnController: controller };
  const frames = [];
  globalThis.requestAnimationFrame = callback => frames.push(callback);
  t.after(() => { delete globalThis.requestAnimationFrame; });
  const positions = { actors: new Map() };
  const models = liveModels(window.gameController, controller.currentScene, positions);
  t.after(() => models.dispose());
  // Stop at the handoff to Babylon. Mesh instantiation needs a renderer.
  const instantiate = t.mock.method(controller, 'instantiateSpawnModel', () => ({ rootNodes: [], animationGroups: [] }));
  t.mock.method(console, 'log', () => {});
  let ready = false;
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async () => {
    if (!ready) throw new Error('bridge unavailable');
    return rig;
  });
  const first = load();
  positions.actors.set(1, { ...human, size: 6 });
  models.reconcile();
  await assert.rejects(first, /bridge unavailable/);
  await nextTick();
  assert.equal(read.mock.callCount(), 2);
  assert.equal(frames.length, 1);
  ready = true;
  frames.shift()();
  await nextTick();
  assert.equal(instantiate.mock.calls[0].arguments[1], rig);
  positions.actors.clear();
  models.reconcile();
  positions.actors.set(2, { ...human, size: 6 });
  models.reconcile();
  await nextTick();
  assert.equal(instantiate.mock.callCount(), 2);
  assert.equal(read.mock.callCount(), 3);
  assert.equal(frames.length, 0);
});

test('a confirmed missing archive stays a normal cached miss', async t => {
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async () => null);
  assert.equal(await load(), null);
  assert.equal(await load(), null);
  assert.equal(read.mock.callCount(), 1);
});

test('Edit still tries a fallback rig after both native reads fail', async t => {
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async (_, file) => {
    if (file === 'dkm.glb') throw new Error('bad native model');
    return rig;
  });
  assert.equal(await controller.getAssetContainer('dkm'), rig);
  assert.deepEqual(read.mock.calls.map(call => call.arguments[1]), ['dkm.glb', 'dkm.glb', 'hum.glb']);
});

test('a late failure cannot evict a newer model after invalidation', async t => {
  const old = Promise.withResolvers();
  const read = t.mock.method(controller, 'getFirstAssetContainer', async () => rig);
  read.mock.mockImplementationOnce(() => old.promise);
  const stale = load();
  controller.invalidateAssetFiles('models', ['hum.glb']);
  const replacement = load();
  old.reject(new Error('stale read'));
  await assert.rejects(stale, /stale read/);
  assert.equal(await replacement, rig);
  assert.equal(load(), replacement);
});
