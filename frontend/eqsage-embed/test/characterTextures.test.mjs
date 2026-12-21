import assert from 'node:assert/strict';
import test from 'node:test';
import { convertCharacterTextures } from '../src/util/image/character-textures.js';

const normalize = name => name.toLowerCase().replace(/\.\w+$/, '.png');
const bytes = n => Uint8Array.of(n).buffer;

test('aliases share a pending PNG while replacements keep archive order across batches', async t => {
  const first = bytes(1);
  const second = bytes(2);
  const gate = Promise.withResolvers();
  const parse = t.mock.fn(async (name, shader, data) => {
    if (data === first) await gate.promise;
    return new Uint8Array(data);
  });
  const pending = convertCharacterTextures([
    { name: 'Face.BMP', data: first },
    { name: 'Chest.dds', data: second },
    { name: 'Hair.bmp', data: bytes(1) },
    { name: 'face.dds', data: bytes(3) },
    { name: 'FACE.bmp', data: first },
  ], normalize, parse);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(parse.mock.calls.map(c => c.arguments), [
    ['face.png', undefined, first, true], ['chest.png', undefined, second, true],
  ]);
  gate.resolve();
  const textures = await pending;
  assert.equal(parse.mock.callCount(), 3);
  assert.deepEqual(textures.map(({ folder, name, data }) => [folder, name, data[0]]), [
    ['textures', 'face.png', 1], ['textures', 'chest.png', 2], ['textures', 'hair.png', 1],
    ['textures', 'face.png', 3], ['textures', 'face.png', 1],
  ]);
  assert.equal(textures[0].data, textures[2].data);
  assert.equal(textures[0].data, textures[4].data);
});

test('an unspecified shader is distinct from diffuse and masked shaders', async t => {
  const images = [undefined, 0, 6, undefined, 0, 6].map((shaderType, i) => ({
    name: i + '.bmp', shaderType, data: bytes(1),
  }));
  const parse = t.mock.fn(async (name, shader) => Uint8Array.of(shader ?? 255));
  const textures = await convertCharacterTextures(images, normalize, parse);
  assert.equal(parse.mock.callCount(), 3);
  assert.deepEqual(textures.map(texture => texture.data[0]), [255, 0, 6, 255, 0, 6]);
});

test('sample collisions compare unaligned views through the last byte and retain every match', async t => {
  // All samples at multiples of four are identical across these entries.
  const archive = new Uint8Array(395);
  const a = archive.subarray(1, 132);
  const b = archive.subarray(132, 263);
  const c = archive.subarray(263, 394);
  archive[0] = archive[394] = 255;
  b[67] = 1;
  c[130] = 1;
  const images = [a, b, c, new ArrayBuffer(131), new DataView(archive.buffer, 132, 131)]
    .map((data, i) => ({ name: i + '.dds', data }));
  const parse = t.mock.fn(async (name, shader, data) => data);
  const textures = await convertCharacterTextures(images, normalize, parse);
  assert.equal(parse.mock.callCount(), 3);
  [a, b, c, a, b].forEach((view, i) => assert.equal(textures[i].data, view));
});

test('null decodes omit only their aliases and a later conversion starts fresh', async t => {
  const images = [
    { name: 'a.bmp', data: bytes(1) }, { name: 'b.bmp', data: bytes(2) },
    { name: 'c.bmp', data: bytes(1) },
  ];
  const parse = t.mock.fn(async () => Uint8Array.of(1));
  parse.mock.mockImplementationOnce(async () => null);
  const run = () => convertCharacterTextures(images, normalize, parse);
  assert.deepEqual(await run(), [{ folder: 'textures', name: 'b.png', data: Uint8Array.of(1) }]);
  assert.equal(parse.mock.callCount(), 2);
  assert.equal((await run()).length, 3);
  assert.equal(parse.mock.callCount(), 4);
});

test('a shared rejection drains the batch and leaves the next call retryable', async t => {
  const images = [
    { name: 'a.bmp', data: bytes(1) }, { name: 'b.bmp', data: bytes(1) },
    { name: 'c.bmp', data: bytes(2) }, { name: 'a.dds', data: bytes(3) },
  ];
  const finished = [];
  const parse = t.mock.fn(async name => {
    await new Promise(resolve => setImmediate(resolve));
    finished.push(name);
    return Uint8Array.of(1);
  });
  const run = () => convertCharacterTextures(images, normalize, parse);
  const error = new Error('decode failed');
  for (const fail of [() => { throw error; }, () => Promise.reject(error)]) {
    parse.mock.mockImplementationOnce(fail);
    await assert.rejects(run(), error);
  }
  assert.deepEqual(finished, ['c.png', 'c.png']);
  assert.equal(parse.mock.callCount(), 4);
  assert.equal((await run()).length, 4);
  assert.equal(parse.mock.callCount(), 7);
});
