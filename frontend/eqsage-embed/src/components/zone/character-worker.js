import { setGlobals } from 'sage-core/globals';
import { S3DDecoder } from 'sage-core/s3d/s3d-decoder';
import { EQGDecoder } from 'sage-core/eqg/eqg-decoder';
import { normalizeTextureName, parseTexture } from '../../util/image/shared';
import { processImageBatches } from '../../util/image/image-batches';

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
    async parseImages(images, { writer }) {
      await processImageBatches(images, normalizeTextureName, async ({ name, shaderType, data }) => {
        const file = normalizeTextureName(name);
        const png = await parseTexture(file, shaderType, data, true);
        if (png) await writer.write('textures', file, png);
      });
    },
  },
});

self.onmessage = async ({ data: { fileName, supplementalTextures, ...options } }) => {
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
    await decoder.process();
    if (decoder.zone) throw new Error('Expected a character archive');
    const processed = await decoder.export() !== false;
    self.postMessage({ processed, assets, textures, metadata }, [...buffers]);
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
