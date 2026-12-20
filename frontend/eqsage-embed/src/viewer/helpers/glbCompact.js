import { retainLivePoseClips } from './animationValidation.js';

const ACCESSOR_COMPONENT_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const ACCESSOR_TYPE_COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

// Drop unreferenced animation binary data after retainLivePoseClips trims clips
// for Live mode. Geometry, image, interleaved, and sparse bufferViews stay intact.
export function compactGlbBinParts(gltf, origBin) {
  const views = gltf.bufferViews;
  const accessors = gltf.accessors;
  if (!views?.length || !accessors?.length || origBin.byteLength < 65536) return null;

  const keepWhole = new Set();
  for (const img of gltf.images ?? []) {
    if (Number.isInteger(img.bufferView)) keepWhole.add(img.bufferView);
  }
  const accessorRefsByView = new Map();
  for (let i = 0; i < accessors.length; i++) {
    const acc = accessors[i];
    if (acc.sparse) {
      if (Number.isInteger(acc.bufferView)) keepWhole.add(acc.bufferView);
      if (Number.isInteger(acc.sparse.indices?.bufferView)) keepWhole.add(acc.sparse.indices.bufferView);
      if (Number.isInteger(acc.sparse.values?.bufferView)) keepWhole.add(acc.sparse.values.bufferView);
      continue;
    }
    const bvIdx = acc.bufferView;
    if (!Number.isInteger(bvIdx)) continue;
    const bv = views[bvIdx];
    if (!bv || bv.buffer !== 0) return null;
    const compBytes = ACCESSOR_COMPONENT_BYTES[acc.componentType];
    const numComps = ACCESSOR_TYPE_COMPONENTS[acc.type];
    if (!compBytes || !numComps || !Number.isInteger(acc.count) || acc.count < 0) return null;
    if (bv.target !== undefined || bv.byteStride !== undefined ||
        ((acc.type === 'MAT2' || acc.type === 'MAT3') && compBytes < 4)) {
      keepWhole.add(bvIdx);
      continue;
    }
    const accOffset = acc.byteOffset ?? 0;
    const accLen = acc.count * numComps * compBytes;
    const absStart = (bv.byteOffset ?? 0) + accOffset;
    if (absStart < 0 || absStart + accLen > origBin.byteLength) return null;
    let list = accessorRefsByView.get(bvIdx);
    if (!list) {
      list = [];
      accessorRefsByView.set(bvIdx, list);
    }
    list.push({ acc, absStart, accLen });
  }

  let estimatedKept = 0;
  for (const bvIdx of keepWhole) estimatedKept += views[bvIdx]?.byteLength ?? 0;
  for (const [bvIdx, list] of accessorRefsByView) {
    if (keepWhole.has(bvIdx)) continue;
    for (const item of list) estimatedKept += item.accLen;
  }
  if (origBin.byteLength - estimatedKept < 65536) return null;

  const newViews = [];
  const parts = [];
  let binLength = 0;
  const appendPart = (slice) => {
    const pad = (4 - (binLength % 4)) % 4;
    if (pad) {
      parts.push(new Uint8Array(pad));
      binLength += pad;
    }
    const offset = binLength;
    parts.push(slice);
    binLength += slice.byteLength;
    return offset;
  };

  const viewRemap = new Map();
  for (const bvIdx of keepWhole) {
    const bv = views[bvIdx];
    if (!bv || bv.buffer !== 0) return null;
    const start = bv.byteOffset ?? 0;
    const end = start + bv.byteLength;
    if (start < 0 || end > origBin.byteLength) return null;
    const newOffset = appendPart(origBin.subarray(start, end));
    viewRemap.set(bvIdx, newViews.length);
    newViews.push({ ...bv, byteOffset: newOffset });
  }

  // Remap kept whole bufferView references BEFORE assigning packedViewIdx.
  for (const acc of accessors) {
    if (acc.sparse) {
      if (Number.isInteger(acc.bufferView) && viewRemap.has(acc.bufferView)) {
        acc.bufferView = viewRemap.get(acc.bufferView);
      }
      if (Number.isInteger(acc.sparse.indices?.bufferView)) {
        acc.sparse.indices.bufferView = viewRemap.get(acc.sparse.indices.bufferView);
      }
      if (Number.isInteger(acc.sparse.values?.bufferView)) {
        acc.sparse.values.bufferView = viewRemap.get(acc.sparse.values.bufferView);
      }
    } else if (Number.isInteger(acc.bufferView) && viewRemap.has(acc.bufferView)) {
      acc.bufferView = viewRemap.get(acc.bufferView);
    }
  }
  for (const img of gltf.images ?? []) {
    if (Number.isInteger(img.bufferView) && viewRemap.has(img.bufferView)) {
      img.bufferView = viewRemap.get(img.bufferView);
    }
  }

  let packedViewIdx = -1;
  let packedViewStart = 0;
  let packedViewLen = 0;
  const sliceMap = new Map();
  for (const [bvIdx, list] of accessorRefsByView) {
    if (keepWhole.has(bvIdx)) continue;
    if (packedViewIdx === -1) {
      const pad = (4 - (binLength % 4)) % 4;
      if (pad) {
        parts.push(new Uint8Array(pad));
        binLength += pad;
      }
      packedViewStart = binLength;
      packedViewIdx = newViews.length;
      newViews.push({ buffer: 0, byteOffset: packedViewStart, byteLength: 0 });
    }
    for (const { acc, absStart, accLen } of list) {
      const key = `${absStart}:${accLen}`;
      let relOffset = sliceMap.get(key);
      if (relOffset === undefined) {
        const absOff = appendPart(origBin.subarray(absStart, absStart + accLen));
        relOffset = absOff - packedViewStart;
        sliceMap.set(key, relOffset);
        packedViewLen = binLength - packedViewStart;
      }
      acc.bufferView = packedViewIdx;
      acc.byteOffset = relOffset;
    }
  }
  if (packedViewIdx !== -1) {
    newViews[packedViewIdx].byteLength = packedViewLen;
  }

  gltf.bufferViews = newViews;
  return { parts, binLength };
}

function isUsableNonTinyPng(bytes) {
  if (!bytes || bytes.byteLength < 24) return false;
  if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const w = view.getUint32(16, false);
  const h = view.getUint32(20, false);
  return w > 8 && h > 8;
}

function textureBaseName(value) {
  return `${value ?? ''}`.replace(/\\/g, '/').split('/').filter(Boolean).at(-1) ?? '';
}

// Build a compact transient Live GLB off the main thread right after export so
// cold Live loads skip parsing multi-megabyte full GLB JSON and reading back
// freshly converted textures on the main thread. Never replaces the full GLB
// persisted to OPFS.
export function buildLiveGlbFromFull(fullBytes, textureMap) {
  const source = fullBytes instanceof Uint8Array ? fullBytes : new Uint8Array(fullBytes);
  if (source.byteLength < 28 || source[0] !== 0x67 || source[1] !== 0x6c || source[2] !== 0x54 || source[3] !== 0x46) {
    return null;
  }
  const view = new DataView(source.buffer, source.byteOffset, source.byteLength);
  if (view.getUint32(4, true) !== 2) return null;

  let jsonData = null;
  let binData = null;
  let offset = 12;
  while (offset + 8 <= source.byteLength) {
    const len = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const end = start + len;
    if (end > source.byteLength) return null;
    if (type === 0x4e4f534a) jsonData = source.subarray(start, end);
    else if (type === 0x004e4942) binData = source.subarray(start, end);
    offset = end;
  }
  if (!jsonData) return null;

  const gltf = JSON.parse(textDecoder.decode(jsonData).replace(/\0+$/g, '').trimEnd());
  if (!retainLivePoseClips({ json: gltf })) return null;

  binData ??= new Uint8Array(0);
  gltf.buffers = gltf.buffers?.length ? gltf.buffers : [{ byteLength: 0 }];
  gltf.bufferViews = gltf.bufferViews ?? [];

  let binParts = [binData];
  let binLength = binData.byteLength;
  const compacted = compactGlbBinParts(gltf, binData);
  if (compacted) {
    binParts = compacted.parts;
    binLength = compacted.binLength;
  }

  let fullyHydrated = true;
  const embeddedByKey = new Map();
  for (const image of gltf.images ?? []) {
    if (image.bufferView !== undefined) continue;
    if (image.extras?.spireEqgTextures || image.uri) {
      fullyHydrated = false;
      continue;
    }
    const rawName = image.name || image.extras?.name;
    const key = textureBaseName(rawName).toLowerCase().replace(/\.\w+$/, '');
    if (!key) continue;

    if (embeddedByKey.has(key)) {
      image.bufferView = embeddedByKey.get(key);
      image.mimeType = 'image/png';
      delete image.uri;
      continue;
    }
    const tex = textureMap?.get(`${key}.png`);
    const texBytes = tex ? (tex instanceof Uint8Array ? tex : new Uint8Array(tex)) : null;
    if (!isUsableNonTinyPng(texBytes)) {
      fullyHydrated = false;
      continue;
    }
    const pad = (4 - (binLength % 4)) % 4;
    if (pad) {
      binParts.push(new Uint8Array(pad));
      binLength += pad;
    }
    const bvIdx = gltf.bufferViews.length;
    gltf.bufferViews.push({
      buffer: 0,
      byteLength: texBytes.byteLength,
      byteOffset: binLength,
      name: `${rawName}_image`,
    });
    binParts.push(texBytes);
    binLength += texBytes.byteLength;
    embeddedByKey.set(key, bvIdx);
    image.bufferView = bvIdx;
    image.mimeType = 'image/png';
    delete image.uri;
  }

  const finalPad = (4 - (binLength % 4)) % 4;
  if (finalPad) {
    binParts.push(new Uint8Array(finalPad));
    binLength += finalPad;
  }
  gltf.buffers[0].byteLength = binLength;

  const jsonBytes = textEncoder.encode(JSON.stringify(gltf));
  const paddedJsonLen = Math.ceil(jsonBytes.byteLength / 4) * 4;
  const totalLength = 12 + 8 + paddedJsonLen + 8 + binLength;
  const output = new Uint8Array(totalLength);
  const outView = new DataView(output.buffer);
  outView.setUint32(0, 0x46546c67, true);
  outView.setUint32(4, 2, true);
  outView.setUint32(8, totalLength, true);
  outView.setUint32(12, paddedJsonLen, true);
  outView.setUint32(16, 0x4e4f534a, true);
  output.fill(0x20, 20, 20 + paddedJsonLen);
  output.set(jsonBytes, 20);

  let writeOff = 20 + paddedJsonLen;
  outView.setUint32(writeOff, binLength, true);
  outView.setUint32(writeOff + 4, 0x004e4942, true);
  writeOff += 8;
  for (let i = 0; i < binParts.length; i++) {
    const part = binParts[i];
    output.set(part, writeOff);
    writeOff += part.byteLength;
  }
  return { data: output, fullyHydrated };
}
