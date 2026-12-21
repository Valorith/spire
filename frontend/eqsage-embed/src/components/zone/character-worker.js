import { setGlobals } from 'sage-core/globals';
import { S3DDecoder } from 'sage-core/s3d/s3d-decoder';
import { EQGDecoder } from 'sage-core/eqg/eqg-decoder';
import { normalizeTextureName, parseTexture } from '../../util/image/shared';
import { convertCharacterTextures } from '../../util/image/character-textures.js';
import { createCharacterTextureProcessor } from './characterTextureProcessor.js';
import { buildLiveGlbFromFull } from '../../viewer/helpers/glbCompact.js';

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

let syncWriteUnsupported = false;

async function processArchive({ data: { fileName, supplementalTextures, parallelTextures, texturesDir, ...options } }) {
  const assets = [], textures = [], writtenTextures = [], metadata = [];
  const buffers = new Set();
  let canSyncWrite = Boolean(
    !syncWriteUnsupported &&
    texturesDir &&
    typeof FileSystemFileHandle !== 'undefined' &&
    typeof FileSystemFileHandle.prototype.createSyncAccessHandle === 'function'
  );
  const pendingTextures = [];

  const fallbackTexture = (name, data, transparent) => {
    const item = { folder: 'textures', name, data };
    if (typeof transparent === 'boolean') item.transparent = transparent;
    textures.push(item);
    if (typeof data !== 'string') buffers.add(data.buffer ?? data);
  };

  // Keep partially decoded data private. A crash or unsupported archive
  // can fall back to the regular converter without racing any earlier writes.
  const assetWriter = {
    assertCurrent() {},
    appendObjectMetadata(key, name) { metadata.push([key, name]); },
    write(folder, name, data, transparent) {
      if (folder === 'textures') {
        if (canSyncWrite && !/[/\\\0]/.test(name) && /\.png$/i.test(name) &&
            (ArrayBuffer.isView(data) || data instanceof ArrayBuffer)) {
          pendingTextures.push({ name, data, transparent });
          return true;
        }
        fallbackTexture(name, data, transparent);
        return true;
      }
      assets.push({ folder, name, data });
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
    // Build compact transient Live GLB variants in the worker while the freshly
    // converted textures are still in memory, before writing and releasing them.
    const liveAssets = [];
    if (processed && assets.length) {
      const textureMap = new Map();
      for (let i = 0; i < pendingTextures.length; i++) {
        textureMap.set(pendingTextures[i].name.toLowerCase(), pendingTextures[i].data);
      }
      for (let i = 0; i < textures.length; i++) {
        textureMap.set(textures[i].name.toLowerCase(), textures[i].data);
      }
      for (const asset of assets) {
        if (asset.folder !== 'models' || !/\.glb$/i.test(asset.name)) continue;
        try {
          const built = buildLiveGlbFromFull(asset.data, textureMap);
          if (built) {
            liveAssets.push({ name: asset.name, data: built.data, fullyHydrated: built.fullyHydrated });
            buffers.add(built.data.buffer);
          }
        } catch {
          // Fall back to standard main-thread hydration if trimming fails.
        }
      }
    }
    // Write textures directly to the OPFS textures cache sequentially per worker
    // only after conversion succeeds, keeping main-thread IPC and RAM minimal.
    for (let i = 0; i < pendingTextures.length; i++) {
      const { name, data, transparent } = pendingTextures[i];
      pendingTextures[i] = null;
      if (!canSyncWrite) {
        fallbackTexture(name, data, transparent);
        continue;
      }
      try {
        const fh = await texturesDir.getFileHandle(name, { create: true });
        const access = await fh.createSyncAccessHandle();
        try {
          access.truncate(0);
          if (access.write(data, { at: 0 }) !== data.byteLength) {
            throw new Error('Incomplete texture write');
          }
        } finally {
          access.close();
        }
        writtenTextures.push({ name, transparent });
      } catch (error) {
        if (error?.name !== 'NoModificationAllowedError') {
          canSyncWrite = false;
          syncWriteUnsupported = true;
        }
        fallbackTexture(name, data, transparent);
      }
    }
    self.postMessage({ processed, assets, textures, writtenTextures, liveAssets, metadata }, [...buffers]);
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
}

self.onmessage = self.name === textureWorkerName ? processTextures : processArchive;
