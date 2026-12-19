import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { Document } from '@gltf-transform/core';
import { readSkinLayout } from '../sage/lib/eqg/model/skin-layout.js';
import { PFSArchive } from '../sage/lib/pfs/pfs.js';

// The decoder and its zone readers use extensionless imports under Vite.
const sage = new URL('../sage/lib/', import.meta.url).href;
const hooks = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(sage) && id.startsWith('.') && !id.endsWith('.js')) id += '.js';
    return next(id, context);
  },
});
const { EQGDecoder } = await import('../sage/lib/eqg/eqg-decoder.js');
const { EQGAnimationWriter } = await import('../sage/lib/eqg/gltf-export/eqg-animation.js');
test.after(() => hooks.deregister());

globalThis.window = {};
test.after(() => { delete globalThis.window; });

test('EQG characters reuse exact tracks while retaining local axes, independent clips and object data', () => {
  for (const character of [true, false]) {
    const doc = new Document();
    const node = doc.createNode('head');
    const writer = new EQGAnimationWriter(doc, [node], [{ name: 'head' }], [0]);
    const frame = { x: 1, y: 2, z: 3, scaleX: 4, scaleY: 5, scaleZ: 6, rotX: 0, rotY: 2, rotZ: 0, rotW: 0 };
    const animation = { boneAnimations: [{ boneName: 'head', animationFrames: [{ ...frame, ms: 0 },
      { ...frame, ms: 500, y: 7 }] }] };
    for (const name of ['walk', 'idle']) writer.applyAnimation(animation, name, character);
    const [walk, idle] = doc.getRoot().listAnimations();
    assert.equal(walk.getName(), 'walk-nooffset');
    assert.equal(idle.getName(), 'idle-nooffset');
    const values = {
      translation: [1, 3, 2, 1, 3, 7],
      scale: [4, 6, 5, 4, 6, 5],
      rotation: [0, 0, 1, 0, 0, 0, 1, 0],
    };
    assert.equal(walk.listChannels().length, 3);
    for (const channel of walk.listChannels()) {
      const path = channel.getTargetPath();
      const a = channel.getSampler();
      const b = idle.listChannels().find(c => c.getTargetPath() === path).getSampler();
      assert.equal(channel.getTargetNode(), node);
      assert.deepEqual([...a.getInput().getArray()], [0, .5]);
      assert.deepEqual([...a.getOutput().getArray()], values[path]);
      assert.notEqual(a, b);
      assert.equal(a.getOutput() === b.getOutput(), character);
    }
  }
});

function characterArchive() {
  const pfs = new PFSArchive();
  const slot = 'C_ABC_S01_M01\0';
  const strings = new TextEncoder().encode(slot + 'body.dds\0normal.bmp\0');
  const layout = new Uint8Array(16 + strings.length + 32);
  const data = new DataView(layout.buffer);
  [0x4c475145, 4, strings.length, 1].forEach((n, i) => data.setUint32(4 * i, n, true));
  layout.set(strings, 16);
  data.setUint32(16 + strings.length + 4, slot.length, true);
  data.setUint32(16 + strings.length + 8, slot.length + 9, true);
  pfs.setFile('abc.lay', layout);
  pfs.setFile('body.dds', Uint8Array.of(1, 2));
  pfs.setFile('normal.bmp', Uint8Array.of(3, 4));
  pfs.setFile('c_abc_eye.dds', Uint8Array.of(5));
  return pfs.saveToFile().buffer;
}

test('a deferred skin resolves native PNGs to the same archive-scoped file as the base model', async t => {
  window.imageProcessor = { parseImages: t.mock.fn() };
  const pfs = new PFSArchive();
  pfs.setFile('body.png', Uint8Array.of(1, 2));
  const data = pfs.saveToFile().buffer;
  const base = new EQGDecoder({ name: 'abc' }, { targetCharacter: 'abc' });
  const write = t.mock.method(base.assetWriter, 'write', async () => {});
  await base.processBuffer('abc.eqg', data);
  assert.equal(write.mock.calls[0].arguments[1], 'abc__body.png');

  const skin = new EQGDecoder({ name: 'abc' }, { targetCharacter: 'abc', eqgSkinModel: 'abc01' });
  const read = t.mock.method(PFSArchive.prototype, 'getFile');
  await skin.processBuffer('abc.eqg', data, true);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(skin.modelImages.get('body'), 'abc__body');
});

test('a deferred EQG body reuses textures while preserving layout and scoped material names', async t => {
  const data = characterArchive();
  const convert = t.mock.fn();
  window.imageProcessor = { parseImages: convert };
  const base = new EQGDecoder({ name: 'abc' }, { targetCharacter: 'abc' });
  await base.processBuffer('abc.eqg', data);
  assert.deepEqual(convert.mock.calls[0].arguments[0].map(image => image.name),
    ['abc__body.dds', 'abc__normal.bmp', 'c_abc_eye.dds']);

  const read = t.mock.method(PFSArchive.prototype, 'getFile');
  const skin = new EQGDecoder({ name: 'abc' }, { targetCharacter: 'abc', eqgSkinModel: 'abc01' });
  await skin.processBuffer('abc.eqg', data, true);
  assert.deepEqual(read.mock.calls.map(call => call.arguments[0]), ['abc.lay']);
  assert.equal(convert.mock.callCount(), 1);
  assert.deepEqual(skin.modelImages, base.modelImages);
  const layout = readSkinLayout(skin.files, 'abc');
  assert.deepEqual(layout, readSkinLayout(base.files, 'abc'));
  assert.deepEqual(layout.materials[0], { diffuse: { 1: 'body' }, normal: { 1: 'normal' } });
});

test('raw texture extraction still receives the original bytes when image conversion is skipped', async t => {
  const decoder = new EQGDecoder({ name: 'abc' }, { eqgSkinModel: 'abc01', rawImageWrite: true });
  const writes = t.mock.method(decoder.assetWriter, 'write', async () => {});
  await decoder.processBuffer('abc.eqg', characterArchive(), true);
  assert.deepEqual(writes.mock.calls.map(({ arguments: [, name, bytes] }) => [name, ...new Uint8Array(bytes)]),
    [['body.dds', 1, 2], ['normal.dds', 3, 4], ['c_abc_eye.dds', 5]]);
});

test('EQG yields after busy slices and abandons the old client before decoding another entry', async t => {
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const original = PFSArchive.prototype.getFile;
  const read = t.mock.method(PFSArchive.prototype, 'getFile', function (name) {
    elapsed += 10;
    return original.call(this, name);
  });
  globalThis.scheduler = { async yield() { window.__spireSageRootFileSystemHandle = {}; } };
  t.after(() => {
    delete globalThis.scheduler;
    delete window.__spireSageRootFileSystemHandle;
  });
  const decoder = new EQGDecoder({ name: 'abc' });
  await assert.rejects(decoder.processBuffer('abc.eqg', characterArchive(), true), { name: 'AbortError' });
  assert.equal(read.mock.callCount(), 1);
});

test('animation export shares the work budget and emits identical GLB bytes across yields', async t => {
  const root = {
    async getDirectoryHandle() { return this; },
    async getFileHandle() { throw new Error('uncached'); },
  };
  let elapsed = 0;
  const yields = [];
  t.mock.method(performance, 'now', () => elapsed);
  window.__spireSageRootFileSystemHandle = root;
  globalThis.scheduler = { async yield() { yields.push(elapsed); } };
  t.after(() => {
    delete globalThis.scheduler;
    delete window.__spireSageRootFileSystemHandle;
  });

  const exportModel = async clipCost => {
    const decoder = new EQGDecoder({ name: 'abc', rootFileHandle: root });
    const bone = {
      name: 'root', children: [], x: 0, y: 0, z: 0,
      rotX: 0, rotY: 0, rotZ: 0, rotW: 1, scaleX: 1, scaleY: 1, scaleZ: 1,
    };
    const geometry = {
      polys: [{ material: 0, verts: [0, 1, 2] }],
      mats: [{ name: 'body', shader: 'Opaque_Default.fx', properties: [] }],
      verts: [[0, 0, 0], [1, 0, 0], [0, 1, 0]].map(pos => ({ pos, nor: [0, 0, 1], tex: [0, 0] })),
    };
    for (let i = 0; i < 5; ++i) {
      decoder.animations['clip' + i] = { boneAnimations: [{
        boneName: 'root',
        get animationFrames() {
          elapsed += clipCost;
          return [{ ...bone, ms: 0 }, { ...bone, ms: 200, x: i + 1 }];
        },
      }] };
    }
    let output;
    decoder.assetWriter.write = async (dir, file, bytes) => { output = new Uint8Array(bytes); };
    elapsed += 7; // The preceding import has nearly used up the first slice.
    await decoder.writeModels('abc', { name: 'abc', bones: [bone], geometry }, 'models');
    return output;
  };
  const uninterrupted = await exportModel(0);
  assert.ok(uninterrupted.length > 0);
  assert.deepEqual(yields, []);
  elapsed = 0;
  assert.deepEqual(await exportModel(3), uninterrupted);
  assert.deepEqual(yields, [10, 19]);
});
