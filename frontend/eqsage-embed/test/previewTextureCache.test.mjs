import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import Jimp from 'jimp';

// Keep the file bridge and both texture loaders real. Stub the renderer
// and the other controllers that GameController wires up at import time.
const stubs = {
  '@bjs': 'export default { Database: class {}, ThinEngine: class {}, SceneLoader: {}, Color3: class {} }',
  '@babylonjs/core/Engines/abstractEngine': 'export const AbstractEngine = {}',
  '../../state': 'export const GlobalStore = {}',
  './CameraController': 'export const cameraController = { setGameController() {} }',
  './SkyController': 'export const skyController = { setGameController() {} }',
  './SpawnController': 'export const spawnController = { setGameController() {} }',
  './ZoneController': 'export const zoneController = { setGameController() {} }',
};
globalThis.window = { __spireSagePreview: true, location: { search: '' } };
test.after(() => { delete globalThis.window; });
const hooks = registerHooks({
  resolve(id, context, next) {
    if (stubs[id]) return { url: 'data:text/javascript,' + encodeURIComponent(stubs[id]), shortCircuit: true };
    if (id === 'sage-core') id = 'sage-core/globals.js';
    if (id.endsWith('.json')) return { ...next(id, context), importAttributes: { type: 'json' } };
    if (/^(?:\.|sage-core\/|@babylonjs\/)/.test(id) && !id.endsWith('.js')) id += '.js';
    return next(id, context);
  },
});
const { gameController } = await import('../src/viewer/controllers/GameController.js');
const { BabylonSpawn } = await import('../src/viewer/models/BabylonSpawn.js');
hooks.deregister();

function client(files) {
  return {
    async getDirectoryHandle() { return this; },
    async getFileHandle(name) {
      if (!files[name]) throw new DOMException(name, 'NotFoundError');
      return { getFile: async () => ({ arrayBuffer: files[name] }) };
    },
  };
}

// Only images referenced by a mesh contribute to missing texture reports.
const json = JSON.stringify({
  asset: { version: '2.0' },
  meshes: [{ primitives: [{ material: 0 }] }],
  materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
  textures: [{ source: 0 }],
  images: [{ name: 'cloth.png' }],
});
const model = Buffer.alloc(20 + Math.ceil(json.length / 4) * 4, 0x20);
model.write('glTF');
model.writeUInt32LE(2, 4);
model.writeUInt32LE(model.length, 8);
model.writeUInt32LE(model.length - 20, 12);
model.write('JSON', 16);
model.write(json, 20);
const png = Uint8Array.from(await new Jimp(1, 1, 0).getBufferAsync(Jimp.MIME_PNG));

for (const switchClient of [false, true]) {
  const scope = switchClient ? 'another client' : 'the same version';
  test(`a late GLB success preserves newer missing textures on ${scope}`, async () => {
    const opened = Promise.withResolvers();
    const pending = Promise.withResolvers();
    const files = { 'hum.glb': () => { opened.resolve(); return pending.promise; } };
    gameController.rootFileSystemHandle = client(files);
    window.__spireSageMissingModelTextures = {};
    const load = () => gameController.loadEQGltfFile('models', 'hum.glb');
    const missing = () => window.__spireSageMissingModelTextures['/eq/models/hum.glb'];
    const stale = load();
    await opened.promise;
    if (switchClient) gameController.rootFileSystemHandle = client(files);
    files['hum.glb'] = () => model.buffer;
    await load();
    assert.deepEqual(missing(), ['cloth.png']);
    files['cloth.png'] = () => png.buffer;
    pending.resolve(model.buffer);
    if (switchClient) assert.equal(await stale, null);
    else assert.ok(Buffer.from(await stale).includes(png));
    assert.deepEqual(missing(), ['cloth.png']);
    await load();
    assert.equal(missing(), undefined);
  });
}

test('a transient sentinel read failure can recover on the same texture version', async t => {
  const read = t.mock.fn(async () => png.buffer);
  read.mock.mockImplementationOnce(async () => { throw new DOMException('Busy', 'NotReadableError'); });
  gameController.rootFileSystemHandle = client({ 'sail.png': read });
  globalThis.createImageBitmap = t.mock.fn(async blob =>
    (await Jimp.read(Buffer.from(await blob.arrayBuffer()))).bitmap);
  globalThis.OffscreenCanvas = class {
    getContext() { return this; }
    drawImage(bitmap) { this.bitmap = bitmap; }
    getImageData() { return this.bitmap; }
  };
  t.after(() => { delete globalThis.createImageBitmap; delete globalThis.OffscreenCanvas; });
  const spawn = new BabylonSpawn({}, 'ship');
  const apply = async () => {
    const material = { name: 'sail', albedoTexture: {}, alpha: 1 };
    await spawn.applyTextureSwaps(null, { subMaterials: [material] });
    return material.alpha;
  };
  assert.equal(await apply(), 1);
  assert.equal(await apply(), 0);
  assert.equal(await apply(), 0);
  assert.equal(read.mock.callCount(), 2);
  // 8-bit non-interlaced RGBA PNGs use the pure-JS alpha inspector without GPU/bitmap decode.
  assert.equal(createImageBitmap.mock.callCount(), 0);
});
