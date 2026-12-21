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
    'export const getEQFile = null, getEQFileVersion = () => ({});',
    'export const getEQFileExists = (...args) => window.exists(...args);',
    'export const getWrittenTextureMeta = () => null, takeHandoffLiveModel = () => null;',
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
const { BabylonSpawn } = await import('../src/viewer/models/BabylonSpawn.js');
hooks.deregister();

const human = { race: 1, gender: 0 };
const rig = { rootNodes: [{ metadata: { spireCharacterModelCacheVersion: 1 } }] };
const load = () => controller.getAssetContainer('hum', false, { livePose: true });
const loadAlias = () => controller.getAssetContainer('ala', false, { livePose: true });

test.beforeEach(t => {
  controller.setGameController({ currentScene: {} });
  controller.clearAssetContainer();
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

test('generating a Live alias also satisfies a pending lookup of its native rig', async t => {
  const conversion = Promise.withResolvers();
  let ready = false;
  window.exists = async (folder, file) => ready && folder === 'models' && file === 'hum.glb';
  window.archive = t.mock.fn(model => model === 'hum' ? conversion.promise : false);
  t.mock.method(controller, 'loadAssetContainerFromEQ', async (_, file) =>
    file === 'hum.glb' && ready ? rig : null);
  const ala = loadAlias();
  await nextTick();
  const hum = controller.resolveAvailableSpawnModel(human);
  await nextTick();
  assert.deepEqual(window.archive.mock.calls.map(call => call.arguments[0]), ['ala', 'hum', 'hum']);
  ready = true;
  conversion.resolve(true);
  assert.equal(await ala, rig);
  assert.equal(await hum, 'hum');
  assert.equal(await load(), rig);
});

test('an alias conversion clears a previously confirmed absence of its native rig', async t => {
  let ready = false;
  window.exists = async (folder, file) => folder === 'models' && (file === 'huf.glb' || (file === 'hum.glb' && ready));
  assert.equal(await controller.resolveAvailableSpawnModel(human), 'huf');
  window.archive = async model => {
    if (model !== 'hum') return false;
    ready = true;
    return true;
  };
  t.mock.method(controller, 'loadAssetContainerFromEQ', async (_, file) =>
    file === 'hum.glb' && ready ? rig : null);
  assert.equal(await loadAlias(), rig);
  assert.equal(await controller.resolveAvailableSpawnModel(human), 'hum');
});

test('Edit can group other spawns and use a fallback when one archive cannot be read', async () => {
  window.exists = async (folder, file) => folder === 'models' && file === 'huf.glb';
  window.archive = async model => {
    if (model === 'hum') throw new DOMException('Busy', 'NotReadableError');
    return false;
  };
  const spawns = [0, 1].map(gender => ({
    id: gender + 1,
    spawnentries: [{ npc_type: { ...human, gender }, chance: 100 }],
  }));
  const grouped = await controller.groupSpawnsByModel(spawns, controller.spawnLoadToken);
  assert.deepEqual(grouped.spawnList.huf.map(spawn => spawn.id), [1, 2]);
  window.exists = async () => true;
  assert.equal(await controller.resolveAvailableSpawnModel(human), 'hum');
});

test('Edit isolates a group without a usable source and propagates cancellation', async () => {
  const spawns = [{ id: 7, spawnentries: [{ npc_type: human, chance: 100 }] }];
  const group = () => controller.groupSpawnsByModel(spawns, controller.spawnLoadToken);
  window.archive = async () => { throw new Error('unreadable'); };
  const grouped = await group();
  assert.deepEqual(grouped.unresolvedModelSpawns, [{ ...human, spawnId: 7 }]);
  assert.equal(grouped.count, 0);
  window.archive = async () => { throw new DOMException('cancelled', 'AbortError'); };
  await assert.rejects(group(), { name: 'AbortError' });
});

test('Edit joining a failed Live import still falls back while Live can retry', async t => {
  let ready = false;
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async (_, file) => {
    if (file === 'dkm.glb' && !ready) throw new Error('bad native model');
    return rig;
  });
  const live = () => controller.getAssetContainer('dkm', false, { livePose: true });
  const first = live();
  const edit = controller.getAssetContainer('dkm');
  await Promise.all([assert.rejects(first, /bad native model/), edit.then(result => assert.equal(result, rig))]);
  assert.deepEqual(read.mock.calls.map(call => call.arguments[1]),
    ['dkm.glb', 'dkm.glb', 'dkm.glb', 'dkm.glb', 'hum.glb']);
  ready = true;
  assert.equal(await live(), rig);
  assert.equal(read.mock.calls.at(-1).arguments[1], 'dkm.glb');
  assert.equal(controller.resolvedModelAssets.dkm, 'dkm');
});

test('recovering the native model retires the temporary fallback diagnostic', async t => {
  t.mock.method(controller, 'loadAssetContainerFromEQ', async () => rig);
  controller.assetFallbacks.ala = 'hum.glb';
  assert.equal(await loadAlias(), rig);
  assert.equal(controller.resolvedModelAssets.ala, 'ala');
  assert.equal(controller.assetFallbacks.ala, undefined);
});

test('Edit still tries a fallback rig after both native reads fail', async t => {
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async (_, file) => {
    if (file === 'dkm.glb') throw new Error('bad native model');
    return rig;
  });
  assert.equal(await controller.getAssetContainer('dkm'), rig);
  assert.deepEqual(read.mock.calls.map(call => call.arguments[1]), ['dkm.glb', 'dkm.glb', 'hum.glb']);
});

test('a failed optional head falls back for both callers and is retried on the next spawn', async t => {
  window.gameController = { SpawnController: controller };
  const actor = new BabylonSpawn({}, 'hum');
  actor.instanceContainer = { __spireHasSplitMesh: true };
  let ready = false;
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async (_, file) => {
    if (!ready && file === 'humhe03.glb') throw new DOMException('locked', 'NotReadableError');
    return rig;
  });
  const head = () => actor.getSecondaryHeadContainer('03');
  assert.deepEqual(await Promise.all([head(), head()]), [rig, rig]);
  assert.equal(actor.secondaryHeadAsset, 'humhe00');
  ready = true;
  assert.equal(await head(), rig);
  assert.equal(actor.secondaryHeadAsset, 'humhe03');
  assert.deepEqual(read.mock.calls.map(call => call.arguments[1]),
    ['humhe03.glb', 'humhe03.glb', 'humhe00.glb', 'humhe03.glb']);
});

test('an unreadable robe lets Live use the base body and recover the robe later', async t => {
  window.gameController = { SpawnController: controller };
  let ready = false;
  t.mock.method(controller, 'loadAssetContainerFromEQ', async (_, file) => {
    if (!ready && file === 'hum01.glb') throw new DOMException('locked', 'NotReadableError');
    return rig;
  });
  const instantiate = t.mock.method(controller, 'instantiateSpawnModel', () => ({ rootNodes: [], animationGroups: [] }));
  t.mock.method(console, 'log', () => {});
  const body = () => new BabylonSpawn({ texture: 10 }, 'hum').loadSpawnModel(true, true);
  await body();
  ready = true;
  await body();
  assert.deepEqual(instantiate.mock.calls.map(call => call.arguments[0]), ['hum', 'hum01']);
});

test('an unreadable character with an object alias can still load its object', async t => {
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async (folder) => {
    if (folder === 'models') throw new DOMException('locked', 'NotReadableError');
    return rig;
  });
  assert.equal(await controller.getAssetContainer('brl'), rig);
  assert.deepEqual(read.mock.calls.at(-1).arguments.slice(0, 2), ['objects', 'obj_barrel_wood_.glb']);
});

test('cancelling an optional import never starts a retry or a substitute', async t => {
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async () => {
    throw new DOMException('cancelled', 'AbortError');
  });
  await assert.rejects(controller.getAssetContainer('brl', false, { optional: true }), { name: 'AbortError' });
  assert.equal(read.mock.callCount(), 1);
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

test('a late successful conversion cannot evict a replacement or trigger a third read', async t => {
  const conversion = Promise.withResolvers();
  window.archive = t.mock.fn(() => conversion.promise);
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async () => rig);
  read.mock.mockImplementationOnce(async () => null);
  const stale = load();
  await nextTick();
  assert.equal(window.archive.mock.callCount(), 1);
  controller.invalidateAssetFiles('models', ['hum.glb']);
  const replacement = load();
  assert.equal(await replacement, rig);
  const available = Promise.resolve(true);
  controller.modelAvailabilityPromises.hum = available;
  conversion.resolve(true);
  const result = await stale;
  assert.equal(read.mock.callCount(), 2);
  assert.equal(load(), replacement);
  assert.equal(controller.modelAvailabilityPromises.hum, available);
  assert.equal(result, null);
});

test('a late texture refresh cannot dispose the replacement or clear its diagnostics', async t => {
  const refresh = Promise.withResolvers();
  const rebuild = t.mock.method(controller, 'rebuildCharacter', () => refresh.promise);
  const shared = { ...rig, dispose: t.mock.fn() };
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async () => shared);
  const path = '/eq/models/hum.glb';
  window.__spireSageMissingModelTextures = { [path]: ['old.png'] };
  const stale = load();
  await nextTick();
  assert.equal(rebuild.mock.callCount(), 1);
  controller.clearAssetContainer();
  delete window.__spireSageMissingModelTextures[path];
  const replacement = load();
  assert.equal(await replacement, shared);
  window.__spireSageMissingModelTextures[path] = ['new.png'];
  refresh.resolve(true);
  await stale;
  assert.equal(shared.dispose.mock.callCount(), 0);
  assert.deepEqual(window.__spireSageMissingModelTextures[path], ['new.png']);
  assert.equal(load(), replacement);
  assert.equal(read.mock.callCount(), 2);
});

function pendingHumRefresh(t) {
  const refresh = Promise.withResolvers();
  const rebuild = t.mock.method(controller, 'rebuildCharacter', () => refresh.promise);
  const stale = { ...rig, dispose: t.mock.fn() };
  const path = '/eq/models/hum.glb';
  window.__spireSageMissingModelTextures = { [path]: ['old.png'] };
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async (_, file) =>
    file === 'ala.glb' ? null : window.__spireSageMissingModelTextures[path] ? stale : rig);
  return { refresh, rebuild, stale, path, read };
}

test('Live ALA and HUM share one texture refresh and both retain the corrected HUM rig', async t => {
  const { refresh, rebuild, stale, read } = pendingHumRefresh(t);
  const ala = loadAlias();
  await nextTick();
  assert.equal(rebuild.mock.callCount(), 1);
  const hum = load();
  await nextTick();
  refresh.resolve(true);
  assert.equal(await ala, rig);
  assert.equal(await hum, rig);
  assert.equal(loadAlias(), ala);
  assert.equal(load(), hum);
  assert.equal(controller.resolvedModelAssets.ala, 'hum');
  assert.equal(controller.assetFallbacks.ala, 'hum.glb');
  assert.deepEqual(controller.missingAssets, {});
  assert.equal(rebuild.mock.callCount(), 1);
  assert.equal(stale.dispose.mock.callCount(), 1);
  assert.deepEqual(read.mock.calls.map(call => call.arguments[1]), ['ala.glb', 'hum.glb', 'hum.glb']);
});

for (const reason of ['missing GLB', 'stale head orientation']) {
  test(`Live ALA and HUM share one archive conversion for a ${reason}`, async t => {
    const conversion = Promise.withResolvers();
    const stale = reason === 'missing GLB' ? null : { ...rig, dispose: t.mock.fn() };
    let ready = false;
    window.archive = t.mock.fn(model => model === 'hum' ? conversion.promise : false);
    const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async (_, file) =>
      file === 'ala.glb' ? null : ready ? rig : stale);
    t.mock.method(controller, 'getStaleHeadOrientationMaterials', container =>
      container === stale ? [{ name: 'head' }] : []);
    const hum = load();
    const ala = loadAlias();
    await nextTick();
    ready = true;
    conversion.resolve(true);
    assert.equal(await hum, rig);
    assert.equal(await ala, rig);
    assert.equal(load(), hum);
    assert.equal(loadAlias(), ala);
    assert.equal(controller.assetFallbacks.ala, 'hum.glb');
    assert.equal(window.archive.mock.calls.filter(call => call.arguments[0] === 'hum').length, 1);
    assert.equal(read.mock.callCount(), 3);
    if (stale) assert.equal(stale.dispose.mock.callCount(), 1);
  });
}

test('an Edit request during a Live refresh promotes the replacement to a full rig for both', async t => {
  const { refresh, rebuild, read } = pendingHumRefresh(t);
  const live = load();
  await nextTick();
  const edit = controller.getAssetContainer('hum');
  await nextTick();
  refresh.resolve(true);
  assert.equal(await live, rig);
  assert.equal(await edit, rig);
  assert.equal(load(), edit);
  assert.equal(controller.getAssetContainer('hum'), edit);
  assert.equal(rebuild.mock.callCount(), 1);
  assert.deepEqual(read.mock.calls.map(call => call.arguments[4]), [true, false]);
});

test('Edit joining a healthy Live import still gets a full rig', async t => {
  const reduced = { ...rig };
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async (_, file, scene, skin, livePose) =>
    livePose ? reduced : rig);
  const live = load();
  const edit = controller.getAssetContainer('hum');
  assert.equal(await live, reduced);
  assert.equal(await edit, rig);
  assert.equal(load(), edit);
  assert.deepEqual(read.mock.calls.map(call => call.arguments[4]), [true, false]);
});

for (const model of ['hum', 'dkm']) {
  test(`Edit tries a full native ${model} import when the shared Live pose fails`, async t => {
    const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async (_, file, scene, skin, live) => {
      if (live) throw new Error('reduced import failed');
      return rig;
    });
    const live = controller.getAssetContainer(model, false, { livePose: true });
    const edit = controller.getAssetContainer(model);
    await assert.rejects(live, /reduced import failed/);
    assert.equal(await edit, rig);
    assert.deepEqual(read.mock.calls.map(({ arguments: args }) => [args[1], !!args[4]]),
      [[`${model}.glb`, true], [`${model}.glb`, true], [`${model}.glb`, false]]);
    assert.equal(controller.resolvedModelAssets[model], model);
  });
}

test('failed full reads after a shared conversion do not poison Live or Edit on repop', async t => {
  const conversion = Promise.withResolvers();
  window.archive = () => conversion.promise;
  let ready = false;
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async () => {
    if (!ready) throw new DOMException('file locked', 'NotReadableError');
    return rig;
  });
  read.mock.mockImplementationOnce(async () => null);
  const live = load();
  await nextTick();
  const edit = controller.getAssetContainer('hum');
  await nextTick();
  conversion.resolve(true);
  const failed = await Promise.allSettled([live, edit]);
  assert.equal(failed[0].reason?.name, 'NotReadableError');
  assert.deepEqual(read.mock.calls.map(call => !!call.arguments[4]), [true, false, false]);
  ready = true;
  assert.equal(await load(), rig);
  assert.equal(await controller.getAssetContainer('hum'), rig);
  assert.equal(await load(), rig);
  assert.equal(read.mock.callCount(), 5);
});

test('invalidating just the Live alias leaves its shared full HUM refresh available for Edit', async t => {
  const { refresh, rebuild, stale, read } = pendingHumRefresh(t);
  assert.equal(await controller.getCachedAssetContainer('models', 'hum.glb'), stale);
  const ala = loadAlias();
  await nextTick();
  assert.equal(rebuild.mock.callCount(), 1);
  const edit = controller.getAssetContainer('hum');
  controller.invalidateAssetFiles('models', ['ala.glb']);
  refresh.resolve(true);
  assert.equal(await ala, null);
  assert.equal(await edit, rig);
  assert.equal(load(), edit);
  assert.equal(read.mock.calls.at(-1).arguments[4], false);
  assert.equal(read.mock.callCount(), 3);
  assert.equal(rebuild.mock.callCount(), 1);
  assert.deepEqual(controller.resolvedModelAssets, { hum: 'hum' });
});

test('explicit HUM invalidation cancels both consumers of a pending texture refresh', async t => {
  const { refresh, rebuild, stale, path, read } = pendingHumRefresh(t);
  const hum = load();
  const ala = loadAlias();
  await nextTick();
  controller.invalidateAssetFiles('models', ['hum.glb']);
  delete window.__spireSageMissingModelTextures[path];
  const replacement = load();
  assert.equal(await replacement, rig);
  window.__spireSageMissingModelTextures[path] = ['new.png'];
  refresh.resolve(true);
  assert.deepEqual(await Promise.all([hum, ala]), [null, null]);
  assert.equal(load(), replacement);
  assert.deepEqual(window.__spireSageMissingModelTextures[path], ['new.png']);
  assert.equal(stale.dispose.mock.callCount(), 0);
  assert.equal(rebuild.mock.callCount(), 1);
  assert.equal(read.mock.callCount(), 3);
});

test('a direct head refresh loses ownership when its raw GLB is invalidated', async t => {
  const refresh = Promise.withResolvers();
  window.archive = t.mock.fn(() => refresh.promise);
  const shared = { ...rig, dispose: t.mock.fn() };
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async () => shared);
  const check = t.mock.method(controller, 'getStaleHeadOrientationMaterials', () => []);
  check.mock.mockImplementationOnce(() => [{ name: 'head' }]);
  const stale = controller.getFirstAssetContainer('models', ['hum.glb'], 'hum');
  await nextTick();
  assert.equal(window.archive.mock.callCount(), 1);
  controller.invalidateAssetFiles('models', ['hum.glb']);
  const replacement = controller.getAssetContainer('hum');
  assert.equal(await replacement, shared);
  refresh.resolve(true);
  assert.equal(await stale, null);
  assert.equal(shared.dispose.mock.callCount(), 0);
  assert.equal(controller.getAssetContainer('hum'), replacement);
  assert.equal(read.mock.callCount(), 2);
});

test('an old fallback cannot overwrite a native rig after its model is invalidated', async t => {
  const fallback = Promise.withResolvers();
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async () => rig);
  read.mock.mockImplementationOnce(async () => null);
  read.mock.mockImplementationOnce(() => fallback.promise, 1);
  const stale = controller.getAssetContainer('ala');
  await nextTick();
  assert.deepEqual(read.mock.calls.map(call => call.arguments[1]), ['ala.glb', 'hum.glb']);
  controller.invalidateAssetFiles('models', ['ala.glb']);
  const replacement = controller.getAssetContainer('ala');
  assert.equal(await replacement, rig);
  fallback.resolve(rig);
  await stale;
  assert.deepEqual(controller.resolvedModelAssets, { ala: 'ala' });
  assert.deepEqual(controller.assetFallbacks, {});
  assert.equal(controller.getAssetContainer('ala'), replacement);
});

test('invalidating a pending alias target refreshes its consumer and leaves unrelated rigs alone', async t => {
  const pending = Promise.withResolvers();
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async (_, file) =>
    file === 'ala.glb' ? null : rig);
  read.mock.mockImplementationOnce(() => pending.promise, 1);
  const stale = controller.getAssetContainer('ala');
  await nextTick();
  assert.equal(read.mock.calls[1].arguments[1], 'hum.glb');
  const unrelated = controller.getAssetContainer('huf');
  assert.equal(await unrelated, rig);
  controller.invalidateAssetFiles('models', ['hum.glb']);
  const replacement = controller.getAssetContainer('ala');
  pending.resolve(null);
  assert.equal(await stale, null);
  assert.equal(await replacement, rig);
  assert.equal(controller.resolvedModelAssets.ala, 'hum');
  assert.equal(controller.assetFallbacks.ala, 'hum.glb');
  assert.deepEqual(controller.missingAssets, {});
  assert.equal(controller.getAssetContainer('huf'), unrelated);
  assert.equal(read.mock.callCount(), 4);
});

test('a replaced availability lookup cannot evict its successor when it rejects', async t => {
  const pending = Promise.withResolvers();
  const lookup = t.mock.method(controller, 'hasSpawnAsset', async () => true);
  lookup.mock.mockImplementationOnce(() => pending.promise);
  const stale = controller.resolveAvailableSpawnModel(human);
  controller.invalidateAssetFiles('models', ['hum.glb']);
  const replacement = controller.resolveAvailableSpawnModel(human);
  pending.reject(new Error('old lookup'));
  await assert.rejects(stale, /old lookup/);
  assert.equal(await replacement, 'hum');
  assert.equal(await controller.resolveAvailableSpawnModel(human), 'hum');
  assert.equal(lookup.mock.callCount(), 2);
});

test('a late availability miss cannot start a fallback lookup in a replacement cache', async t => {
  const pending = Promise.withResolvers();
  const lookup = t.mock.method(controller, 'hasSpawnAsset', async () => true);
  lookup.mock.mockImplementationOnce(() => pending.promise);
  const stale = controller.resolveAvailableSpawnModel(human);
  controller.clearAssetContainer();
  assert.equal(await controller.resolveAvailableSpawnModel(human), 'hum');
  pending.resolve(false);
  await stale;
  assert.deepEqual(lookup.mock.calls.map(call => call.arguments[0]), ['hum', 'hum']);
  assert.deepEqual(Object.keys(controller.modelAvailabilityPromises), ['hum']);
});

test('changing clients in the same scene invalidates cached rigs and availability', async t => {
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async () => ({ ...rig }));
  window.exists = t.mock.fn(async () => true);
  controller.gc.rootFileSystemHandle = { name: 'A' };
  assert.equal(await controller.resolveAvailableSpawnModel(human), 'hum');
  const old = await load();
  controller.gc.rootFileSystemHandle = { name: 'B' };
  assert.equal(await controller.resolveAvailableSpawnModel(human), 'hum');
  assert.notEqual(await load(), old);
  assert.equal(read.mock.callCount(), 2);
  assert.equal(window.exists.mock.callCount(), 4);
});

test('a delayed availability miss from the old client cannot convert against the new root', async t => {
  const probe = Promise.withResolvers();
  controller.gc.rootFileSystemHandle = { name: 'A' };
  window.exists = t.mock.fn(() => probe.promise);
  window.archive = t.mock.fn(async () => false);
  const stale = controller.resolveAvailableSpawnModel(human);
  assert.equal(window.exists.mock.callCount(), 2);
  controller.clearAssetContainer();
  controller.gc.rootFileSystemHandle = { name: 'B' };
  window.exists.mock.mockImplementation(async () => true);
  assert.equal(await controller.resolveAvailableSpawnModel(human), 'hum');
  probe.resolve(false);
  assert.equal(await stale, null);
  assert.equal(window.archive.mock.callCount(), 0);
  assert.equal(window.exists.mock.callCount(), 4);
});

test('an old availability conversion cannot probe the replacement client on completion', async t => {
  const conversion = Promise.withResolvers();
  controller.gc.rootFileSystemHandle = { name: 'A' };
  window.exists = t.mock.fn(async () => false);
  window.archive = t.mock.fn(() => conversion.promise);
  const stale = controller.resolveAvailableSpawnModel(human);
  await nextTick();
  assert.equal(window.archive.mock.calls[0].arguments[2], controller.gc.rootFileSystemHandle);
  controller.clearAssetContainer();
  controller.gc.rootFileSystemHandle = { name: 'B' };
  conversion.resolve(true);
  assert.equal(await stale, null);
  assert.equal(window.exists.mock.callCount(), 2);
});

test('a late raw import disposes only the abandoned container after a same-scene cache clear', async t => {
  const pending = Promise.withResolvers();
  const abandoned = { ...rig, dispose: t.mock.fn() };
  const active = { ...rig, dispose: t.mock.fn() };
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async () => active);
  read.mock.mockImplementationOnce(() => pending.promise);
  const stale = load();
  controller.clearAssetContainer();
  const replacement = load();
  assert.equal(await replacement, active);
  pending.resolve(abandoned);
  assert.equal(await stale, null);
  assert.equal(abandoned.dispose.mock.callCount(), 1);
  assert.equal(active.dispose.mock.callCount(), 0);
  assert.equal(load(), replacement);
  assert.equal(read.mock.callCount(), 2);
});

test('a late raw import must not dispose a template shared with a pending replacement', async t => {
  const pending = Promise.withResolvers();
  const next = Promise.withResolvers();
  const shared = { ...rig, dispose: t.mock.fn() };
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', () => next.promise);
  read.mock.mockImplementationOnce(() => pending.promise);
  const stale = load();
  controller.invalidateAssetFiles('models', ['hum.glb']);
  const replacement = load();
  pending.resolve(shared);
  assert.equal(await stale, null);
  next.resolve(shared);
  assert.equal(await replacement, shared);
  assert.equal(shared.dispose.mock.callCount(), 0);
  assert.equal(load(), replacement);
});

test('a superseded EQG skin import disposes its private regenerated variant', async t => {
  const variant = Promise.withResolvers();
  const original = { ...rig, dispose: t.mock.fn() };
  const abandoned = { ...rig, dispose: t.mock.fn() };
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', () => variant.promise);
  read.mock.mockImplementationOnce(async () => original);
  window.archive = t.mock.fn(async () => true);
  const stale = controller.getCachedAssetContainer('models', 'hum01.glb', 1, true);
  await nextTick();
  assert.equal(read.mock.callCount(), 2);
  controller.invalidateAssetFiles('models', ['hum01.glb']);
  variant.resolve(abandoned);
  assert.equal(await stale, null);
  assert.equal(original.dispose.mock.callCount(), 1);
  assert.equal(abandoned.dispose.mock.callCount(), 1);
  assert.equal(window.archive.mock.callCount(), 1);
});

test('a scene change discards an in-flight miss without caching it in the new scene', async t => {
  const pending = Promise.withResolvers();
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async () => rig);
  read.mock.mockImplementationOnce(() => pending.promise);
  window.archive = t.mock.fn(async () => false);
  const stale = load();
  controller.gc.currentScene = {};
  const replacement = load();
  pending.resolve(null);
  await stale;
  assert.equal(await replacement, rig);
  assert.equal(window.archive.mock.callCount(), 0);
  assert.deepEqual(controller.missingAssets, {});
  assert.equal(load(), replacement);
});

test('a current rebuild retains its request and Live can still reuse a later full rig', async t => {
  const live = { ...rig };
  const full = { ...rig };
  const read = t.mock.method(controller, 'loadAssetContainerFromEQ', async (_, file, scene, skin, livePose) =>
    livePose ? live : full);
  read.mock.mockImplementationOnce(async () => null);
  window.archive = async () => true;
  const request = load();
  assert.equal(await request, live);
  assert.equal(load(), request);
  const edit = controller.getAssetContainer('hum');
  assert.equal(await edit, full);
  assert.equal(load(), edit);
  assert.equal(read.mock.callCount(), 3);
});
