import { setGlobals } from 'sage-core/globals';
import { S3DDecoder } from 'sage-core/s3d/s3d-decoder';
import { EQGDecoder } from 'sage-core/eqg/eqg-decoder';
import { normalizeTextureName, parseTexture } from '../../util/image/shared';
import { convertCharacterTextures } from '../../util/image/character-textures.js';
import { createCharacterTextureProcessor } from './characterTextureProcessor.js';

// Reuse the same hashed module URL on hosted and desktop installations.
// The helper receives only image inputs and returns the finished PNGs.
const textureWorkerName = 'Sage character textures';
const decodeTextures = images => convertCharacterTextures(images, normalizeTextureName, parseTexture);
const beginTextures = createCharacterTextureProcessor(decodeTextures, () =>
  new Worker(import.meta.url, { type: 'module', name: textureWorkerName }));

async function processTextures({ data }) {
  self.postMessage('decoding');
  try {
    const textures = await decodeTextures(data);
    const buffers = new Set(textures.map(t => t.data.buffer ?? t.data));
    self.postMessage(textures, [...buffers]);
  } catch {
    self.postMessage(null);
  }
}

// The main thread owns the user's directory and all writes. This worker
// lives for one client only. Its stable root also keys the donor rig caches.
function read(name) {
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = event => {
      port1.close();
      resolve(event.data);
    };
    self.postMessage(name, [port2]);
  });
}

const source = name => ({
  name,
  async arrayBuffer() {
    const bytes = await read(name);
    if (!bytes) throw new Error('Cannot read ' + name);
    return bytes;
  },
});
const root = {
  async getFileHandle(name) {
    // Optional donors and shared skins expect a missing handle to reject.
    const bytes = await source(name).arrayBuffer();
    return { getFile: async () => ({ name, arrayBuffer: async () => bytes }) };
  },
};

setGlobals({
  gameController: { rootFileSystemHandle: root },
  GlobalStore: { actions: { setLoadingText() {}, setLoadingTitle() {} } },
  characterWorker: {
    async readAnimations(name) {
      const bytes = await read(name + '-animations.json');
      if (!bytes) return null;
      try {
        return JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        return {};
      }
    },
    parseImages: (images, { writer }) => writer.enqueueTextures(images),
  },
});

async function processArchive({ data: { fileName, supplementalTextures, parallelTextures, ...options } }) {
  const assets = [], textures = [], metadata = [];
  const buffers = new Set();
  // Keep partially decoded data private. A crash or unsupported archive
  // can fall back to the regular converter without racing any earlier writes.
  const assetWriter = {
    assertCurrent() {},
    appendObjectMetadata(key, name) { metadata.push([key, name]); },
    write(folder, name, data) {
      const list = folder === 'textures' ? textures : assets;
      list.push({ folder, name, data });
      if (typeof data !== 'string') buffers.add(data.buffer ?? data);
      return true;
    },
  };
  const images = beginTextures(assetWriter.write, parallelTextures);
  assetWriter.enqueueTextures = images.enqueue;
  try {
    const file = {
      name: fileName.slice(0, -4).toLowerCase(),
      fileHandles: [source(fileName)],
      rootFileHandle: root,
    };
    const Decoder = /\.eqg$/i.test(fileName) ? EQGDecoder : S3DDecoder;
    const decoder = new Decoder(file, {
      ...options, forceWrite: true, assetWriter,
      supplementalTextures: supplementalTextures.map(({ name, pattern }) => ({ file: source(name), pattern })),
    });
    let processed;
    try {
      await decoder.process();
      if (decoder.zone) throw new Error('Expected a character archive');
      processed = await decoder.export() !== false;
    } finally {
      // Also drain a failed archive before reusing its helper.
      await images.finish();
    }
    self.postMessage({ processed, assets, textures, metadata }, [...buffers]);
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
}

self.onmessage = self.name === textureWorkerName ? processTextures : processArchive;
