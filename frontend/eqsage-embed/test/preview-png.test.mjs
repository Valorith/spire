import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { CompressionStream } from 'node:stream/web';
import test from 'node:test';
import { Script } from 'node:vm';
import Jimp from 'jimp';

// Supply decoded surfaces in place of the browser-only decoder imports.
// The PNG encoder, mask calculation and DDS flip run from the real module.
const source = await readFile(new URL('../src/util/image/shared.js', import.meta.url), 'utf8');
const textureModule = new Script(source.replace(/^import .*$/gm, '').replace(/^export /gm, '') +
  '\n({ parseTexture, ShaderType })');
const bmp = new Uint8Array([0x42, 0x4d]).buffer;
const fallback = new Uint8Array([42]);

function decoder(data, width, height, stream = CompressionStream) {
  class Image {
    static MIME_PNG = 'image/png';
    static read() {
      return { bitmap: { data: data.slice(), width, height }, getBufferAsync: Image.prototype.getBufferAsync };
    }
    constructor(w, h) {
      this.bitmap = { width: w, height: h, data: new Uint8Array(w * h * 4) };
    }
    getBufferAsync(mime) {
      assert.equal(mime, Image.MIME_PNG);
      return fallback;
    }
  }
  return textureModule.runInNewContext({
    Jimp: Image, Uint8Array, Response, CompressionStream: stream, console,
    convertDDS2Jimp: () => [data, { mipmaps: [{ width, height }] }],
    textureAlphaMode: () => 'normal',
  });
}

test('preview BMP preserves masked RGB and every alpha value, including low alpha', async () => {
  const pixels = new Uint8Array(257 * 4);
  pixels.set([1, 18, 231, 255]);
  for (let a = 0; a < 256; a++) {
    pixels.set([249 - a, a * 13, 73 + a, a], (a + 1) * 4);
  }
  const { parseTexture, ShaderType } = decoder(pixels, 257, 1);
  const png = await parseTexture('mask.bmp', ShaderType.TransparentMasked, bmp, true);
  const { bitmap } = await Jimp.read(Buffer.from(png));
  pixels[3] = 0;
  assert.deepEqual(bitmap.data, Buffer.from(pixels));
  const passthrough = await parseTexture('replacement.bmp', ShaderType.Diffuse, png.buffer, true);
  assert.deepEqual(passthrough, png);
});

test('preview DDS preserves row order after the vertical flip and exact RGBA values', async () => {
  const pixels = new Uint8Array([
    255, 7, 211, 0,  5, 47, 89, 1,
    17, 99, 0, 127,  9, 0, 231, 255,
    0, 91, 3, 254,   1, 253, 22, 32,
  ]);
  const { parseTexture, ShaderType } = decoder(pixels, 2, 3);
  const png = await parseTexture('race.dds', ShaderType.Diffuse, new ArrayBuffer(4), true);
  const { bitmap } = await Jimp.read(Buffer.from(png));
  assert.equal(bitmap.width, 2);
  assert.equal(bitmap.height, 3);
  assert.deepEqual(bitmap.data, Buffer.concat([pixels.slice(16), pixels.slice(8, 16), pixels.slice(0, 8)]));
});

test('non-preview, unavailable deflate and oversized textures still use Jimp', async () => {
  const unavailable = class {
    constructor() { throw new Error('unsupported compression format'); }
  };
  for (const [preview, stream, size] of [
    [false, CompressionStream, 1],
    [true, null, 1],
    [true, unavailable, 1],
    [true, CompressionStream, 1025],
  ]) {
    const { parseTexture } = decoder(new Uint8Array(size * size * 4), size, size, stream);
    assert.equal(await parseTexture('race.bmp', 0, bmp, preview), fallback);
  }
});
