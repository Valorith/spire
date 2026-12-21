import { processImageBatches } from './image-batches.js';

// A few samples narrow the search. Only an exact match can share a PNG.
function sample(bytes) {
  const step = Math.max(1, Math.floor(bytes.byteLength / 32));
  let hash = bytes.byteLength;
  for (let i = 0; i < bytes.byteLength; i += step) {
    hash = (hash * 31 + bytes.getUint8(i)) | 0;
  }
  return hash;
}

function sameBytes(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  if (a.buffer === b.buffer && a.byteOffset === b.byteOffset) return true;
  // DataView also permits unaligned archive entries.
  let i = 0;
  for (; i + 4 <= a.byteLength; i += 4) {
    if (a.getUint32(i) !== b.getUint32(i)) return false;
  }
  for (; i < a.byteLength; i++) {
    if (a.getUint8(i) !== b.getUint8(i)) return false;
  }
  return true;
}

const workerBatchSize = 4;

export async function convertCharacterTextures(images, normalizeTextureName, parseTexture) {
  const decodes = new Map();
  const textures = [];
  await processImageBatches(images, normalizeTextureName, async ({ name, shaderType, data }) => {
    const file = normalizeTextureName(name);
    const bytes = new DataView(data.buffer ?? data, data.byteOffset, data.byteLength);
    const key = sample(bytes);
    let bucket = decodes.get(key);
    if (!bucket) {
      bucket = [];
      decodes.set(key, bucket);
    }
    let match = bucket.find(entry => entry.shaderType === shaderType && sameBytes(entry.bytes, bytes));
    if (!match) {
      // Limit comparisons when a large set of different skins has the
      // same sampled pixels. Eviction can only cause an extra decode.
      if (bucket.length >= 8) bucket.shift();
      const png = Promise.resolve().then(() => parseTexture(file, shaderType, data, true));
      match = { shaderType, bytes, png };
      bucket.push(match);
    }

    // Reserve the source position before waiting, including repeated paths.
    const texture = { folder: 'textures', name: file, data: null };
    textures.push(texture);
    const png = await match.png;
    texture.data = png;
    if (png && typeof png._allTransparent === 'boolean') {
      texture.transparent = png._allTransparent;
    }
  }, workerBatchSize);
  return textures.filter(texture => texture.data);
}
