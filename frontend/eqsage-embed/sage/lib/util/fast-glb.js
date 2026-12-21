// Direct zero-graph glTF 2.0 binary (.glb) builder for character exports.
// Produces the same glTF 2.0 JSON and binary buffers as @gltf-transform/core
// without constructing tens of thousands of GraphNode/GraphEdge objects.

const COMPONENT_TYPE = {
  Uint16Array: 5123,
  Uint32Array: 5125,
  Float32Array: 5126,
};

const TYPE_SIZE = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT4: 16,
};

const TARGET_ARRAY_BUFFER = 34962;
const TARGET_ELEMENT_ARRAY_BUFFER = 34963;

const textEncoder = new TextEncoder();

function hashWords(u32, tag) {
  let h = (2166136261 ^ tag ^ u32.length) >>> 0;
  const len = u32.length;
  // Sample up to 16 evenly spaced words plus first and last for O(1) hashing.
  if (len <= 16) {
    for (let i = 0; i < len; i++) {
      h = Math.imul(h ^ u32[i], 16777619) >>> 0;
    }
  } else {
    const step = (len - 1) / 15;
    for (let k = 0; k < 16; k++) {
      h = Math.imul(h ^ u32[(k * step) | 0], 16777619) >>> 0;
    }
  }
  return h;
}

function sameWords(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function computeMinMax(arr, width) {
  const min = new Array(width).fill(Infinity);
  const max = new Array(width).fill(-Infinity);
  for (let i = 0; i < arr.length; i += width) {
    for (let c = 0; c < width; c++) {
      const v = arr[i + c];
      if (v < min[c]) min[c] = v;
      if (v > max[c]) max[c] = v;
    }
  }
  return { min, max };
}

export class FastGlbBuilder {
  constructor(sceneName) {
    this.sceneName = sceneName;
    this.sceneNodes = [];
    this.nodes = [];
    this.meshes = [];
    this.skins = [];
    this.materials = [];
    this.textures = [];
    this.images = [];
    this.animations = [];
    this.accessors = [];
    this.extensionsUsed = new Set();

    // Three binary streams by glTF bufferView target: indices, attributes, general (animations/IBM).
    this._streams = {
      indices: { target: TARGET_ELEMENT_ARRAY_BUFFER, chunks: [], byteLength: 0 },
      attributes: { target: TARGET_ARRAY_BUFFER, chunks: [], byteLength: 0 },
      data: { target: undefined, chunks: [], byteLength: 0 },
    };
    this._outputDedup = new Map();
  }

  addNode(name, { translation, rotation, scale, extras } = {}) {
    const idx = this.nodes.length;
    const node = { name };
    if (translation && (translation[0] !== 0 || translation[1] !== 0 || translation[2] !== 0)) {
      node.translation = Array.from(translation);
    }
    if (rotation && (rotation[0] !== 0 || rotation[1] !== 0 || rotation[2] !== 0 || rotation[3] !== 1)) {
      node.rotation = Array.from(rotation);
    }
    if (scale && (scale[0] !== 1 || scale[1] !== 1 || scale[2] !== 1)) {
      node.scale = Array.from(scale);
    }
    if (extras && Object.keys(extras).length) {
      node.extras = extras;
    }
    this.nodes.push(node);
    return idx;
  }

  addSceneChild(nodeIdx) {
    this.sceneNodes.push(nodeIdx);
  }

  addNodeChild(parentIdx, childIdx) {
    const parent = this.nodes[parentIdx];
    if (!parent.children) parent.children = [];
    parent.children.push(childIdx);
  }

  setNodeMesh(nodeIdx, meshIdx) {
    this.nodes[nodeIdx].mesh = meshIdx;
  }

  setNodeSkin(nodeIdx, skinIdx) {
    this.nodes[nodeIdx].skin = skinIdx;
  }

  setNodeExtras(nodeIdx, extras) {
    if (extras && Object.keys(extras).length) {
      this.nodes[nodeIdx].extras = extras;
    }
  }

  addTexture(name, { mimeType = 'image/png', extras } = {}) {
    const imgIdx = this.images.length;
    const img = { name, mimeType };
    if (extras && Object.keys(extras).length) img.extras = extras;
    this.images.push(img);
    const texIdx = this.textures.length;
    this.textures.push({ source: imgIdx, sampler: 0 });
    return texIdx;
  }

  addMaterial({
    name,
    doubleSided = false,
    roughnessFactor = 1,
    metallicFactor = 0,
    baseColorFactor,
    baseColorTexture,
    normalTexture,
    alphaMode = 'OPAQUE',
    alphaCutoff,
    specularFactor,
    specularColorFactor,
    unlit = false,
    extras,
  }) {
    const mat = { name };
    const pbr = {};
    if (baseColorFactor) pbr.baseColorFactor = baseColorFactor;
    if (metallicFactor !== 1) pbr.metallicFactor = metallicFactor;
    if (roughnessFactor !== 1) pbr.roughnessFactor = roughnessFactor;
    if (baseColorTexture != null) pbr.baseColorTexture = { index: baseColorTexture };
    if (Object.keys(pbr).length) mat.pbrMetallicRoughness = pbr;
    if (normalTexture != null) mat.normalTexture = { index: normalTexture };
    if (alphaMode && alphaMode !== 'OPAQUE') mat.alphaMode = alphaMode;
    if (alphaMode === 'MASK' && alphaCutoff != null && alphaCutoff !== 0.5) {
      mat.alphaCutoff = alphaCutoff;
    }
    if (doubleSided) mat.doubleSided = true;
    const extensions = {};
    if (specularFactor != null || specularColorFactor != null) {
      this.extensionsUsed.add('KHR_materials_specular');
      const spec = {};
      if (specularFactor != null && specularFactor !== 1) spec.specularFactor = specularFactor;
      if (specularColorFactor && (specularColorFactor[0] !== 1 || specularColorFactor[1] !== 1 || specularColorFactor[2] !== 1)) {
        spec.specularColorFactor = specularColorFactor;
      }
      extensions.KHR_materials_specular = spec;
    }
    if (unlit) {
      this.extensionsUsed.add('KHR_materials_unlit');
      extensions.KHR_materials_unlit = {};
    }
    if (Object.keys(extensions).length) mat.extensions = extensions;
    if (extras && Object.keys(extras).length) mat.extras = extras;
    const idx = this.materials.length;
    this.materials.push(mat);
    return idx;
  }

  mergeMaterialExtras(matIdx, extraFields) {
    const mat = this.materials[matIdx];
    mat.extras = { ...(mat.extras ?? {}), ...extraFields };
  }

  getMaterialExtras(matIdx) {
    return this.materials[matIdx]?.extras ?? {};
  }

  cloneMaterial(matIdx, overrides = {}) {
    const src = this.materials[matIdx];
    const copy = structuredClone(src);
    if (overrides.name != null) copy.name = overrides.name;
    if (overrides.alphaMode != null) {
      if (overrides.alphaMode === 'OPAQUE') delete copy.alphaMode;
      else copy.alphaMode = overrides.alphaMode;
    }
    if (overrides.baseColorTexture !== undefined) {
      copy.pbrMetallicRoughness ??= {};
      if (overrides.baseColorTexture == null) delete copy.pbrMetallicRoughness.baseColorTexture;
      else copy.pbrMetallicRoughness.baseColorTexture = { index: overrides.baseColorTexture };
    }
    if (overrides.normalTexture !== undefined) {
      if (overrides.normalTexture == null) delete copy.normalTexture;
      else copy.normalTexture = { index: overrides.normalTexture };
    }
    const idx = this.materials.length;
    this.materials.push(copy);
    return idx;
  }

  addAccessor(array, type, streamName = 'data', { withMinMax = false } = {}) {
    const componentType = COMPONENT_TYPE[array.constructor.name];
    if (!componentType) throw new Error('Unsupported accessor array: ' + array.constructor.name);
    const width = TYPE_SIZE[type];
    const stream = this._streams[streamName];
    const align = (4 - (stream.byteLength & 3)) & 3;
    if (align) {
      stream.chunks.push(new Uint8Array(align));
      stream.byteLength += align;
    }
    const byteOffset = stream.byteLength;
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    stream.chunks.push(bytes);
    stream.byteLength += bytes.byteLength;

    const acc = {
      bufferView: streamName, // resolved to numeric bufferView index in toGlb()
      byteOffset,
      componentType,
      count: array.length / width,
      type,
    };
    if (withMinMax && array.length > 0) {
      const { min, max } = computeMinMax(array, width);
      acc.min = min;
      acc.max = max;
    }
    const idx = this.accessors.length;
    this.accessors.push(acc);
    return idx;
  }

  // Deduplicate character animation output accessors across clips using exact
  // IEEE-754 bit patterns (preserving signed zero).
  addDedupFloatAccessor(array, type, pathTag) {
    const u32 = new Uint32Array(array.buffer, array.byteOffset, array.byteLength >>> 2);
    const hash = hashWords(u32, pathTag);
    let bucket = this._outputDedup.get(hash);
    if (bucket) {
      for (let i = 0; i < bucket.length; i++) {
        const entry = bucket[i];
        if (entry.pathTag === pathTag && sameWords(entry.u32, u32)) {
          return entry.index;
        }
      }
    } else {
      bucket = [];
      this._outputDedup.set(hash, bucket);
    }
    const index = this.addAccessor(array, type, 'data');
    if (bucket.length < 16) bucket.push({ pathTag, u32, index });
    return index;
  }

  addMesh(name, primitives) {
    const idx = this.meshes.length;
    this.meshes.push({ name, primitives });
    return idx;
  }

  addSkin(name, joints, inverseBindMatrices = undefined) {
    const skin = { name, joints };
    if (inverseBindMatrices != null) skin.inverseBindMatrices = inverseBindMatrices;
    const idx = this.skins.length;
    this.skins.push(skin);
    return idx;
  }

  // Write all tracks for one animation clip directly into glTF channels/samplers.
  // Each entry in `tracks` is [nodeIdx, { input: Float32Array, scale: Float32Array, rotation: Float32Array, translation: Float32Array }].
  addAnimation(name, tracks, deduplicate = true) {
    const channels = [];
    const samplers = [];
    const timesByLen = new Map();
    const samplerByKey = new Map();

    for (const [nodeIdx, track] of tracks) {
      const input = track.input instanceof Float32Array ? track.input : new Float32Array(track.input);
      const inputU32 = new Uint32Array(input.buffer, input.byteOffset, input.byteLength >>> 2);
      let timeAcc;
      const prevTime = timesByLen.get(inputU32.length);
      if (prevTime && sameWords(prevTime.u32, inputU32)) {
        timeAcc = prevTime.index;
      } else {
        timeAcc = this.addAccessor(input, 'SCALAR', 'data', { withMinMax: true });
        if (deduplicate) timesByLen.set(inputU32.length, { u32: inputU32, index: timeAcc });
      }

      const emit = (path, pathTag, type, raw) => {
        const arr = raw instanceof Float32Array ? raw : new Float32Array(raw);
        const outAcc = deduplicate
          ? this.addDedupFloatAccessor(arr, type, pathTag)
          : this.addAccessor(arr, type, 'data');
        let samplerIdx;
        if (deduplicate) {
          const sKey = outAcc < 1048576 ? timeAcc * 1048576 + outAcc : `${timeAcc}:${outAcc}`;
          samplerIdx = samplerByKey.get(sKey);
          if (samplerIdx === undefined) {
            samplerIdx = samplers.length;
            samplers.push({ input: timeAcc, output: outAcc });
            samplerByKey.set(sKey, samplerIdx);
          }
        } else {
          samplerIdx = samplers.length;
          samplers.push({ input: timeAcc, output: outAcc });
        }
        channels.push({ sampler: samplerIdx, target: { node: nodeIdx, path } });
      };

      emit('scale', 1, 'VEC3', track.scale);
      emit('rotation', 2, 'VEC4', track.rotation);
      emit('translation', 3, 'VEC3', track.translation);
    }

    const anim = { name, channels, samplers };
    const idx = this.animations.length;
    this.animations.push(anim);
    return idx;
  }

  toGlb() {
    const bufferViews = [];
    const streamIndex = {};
    const binParts = [];
    let binOffset = 0;

    for (const key of ['indices', 'attributes', 'data']) {
      const stream = this._streams[key];
      if (!stream.byteLength) continue;
      const align = (4 - (binOffset & 3)) & 3;
      if (align) {
        binParts.push(new Uint8Array(align));
        binOffset += align;
      }
      streamIndex[key] = bufferViews.length;
      const bv = { buffer: 0, byteOffset: binOffset, byteLength: stream.byteLength };
      if (stream.target != null) bv.target = stream.target;
      bufferViews.push(bv);
      for (let i = 0; i < stream.chunks.length; i++) {
        binParts.push(stream.chunks[i]);
      }
      binOffset += stream.byteLength;
    }

    for (let i = 0; i < this.accessors.length; i++) {
      const acc = this.accessors[i];
      acc.bufferView = streamIndex[acc.bufferView];
      if (acc.byteOffset === 0) delete acc.byteOffset;
    }

    const binPad = (4 - (binOffset & 3)) & 3;
    const totalBinLength = binOffset + binPad;

    const json = {
      asset: { generator: 'Spire FastGLB 1.0', version: '2.0' },
    };
    if (this.accessors.length) json.accessors = this.accessors;
    if (bufferViews.length) json.bufferViews = bufferViews;
    if (this.textures.length) {
      json.samplers = [{ wrapS: 10497, wrapT: 10497 }];
      json.textures = this.textures;
      json.images = this.images;
    }
    if (totalBinLength > 0) json.buffers = [{ byteLength: binOffset }];
    if (this.materials.length) json.materials = this.materials;
    if (this.meshes.length) json.meshes = this.meshes;
    if (this.nodes.length) json.nodes = this.nodes;
    if (this.skins.length) json.skins = this.skins;
    if (this.animations.length) json.animations = this.animations;
    json.scene = 0;
    json.scenes = [{ name: this.sceneName, nodes: this.sceneNodes }];
    if (this.extensionsUsed.size) json.extensionsUsed = [...this.extensionsUsed];

    const jsonBytes = textEncoder.encode(JSON.stringify(json));
    const jsonPad = (4 - (jsonBytes.byteLength & 3)) & 3;
    const paddedJsonLen = jsonBytes.byteLength + jsonPad;
    const hasBin = totalBinLength > 0;
    const totalLength = 12 + 8 + paddedJsonLen + (hasBin ? 8 + totalBinLength : 0);

    const glb = new Uint8Array(totalLength);
    const view = new DataView(glb.buffer);
    view.setUint32(0, 0x46546c67, true); // 'glTF'
    view.setUint32(4, 2, true);
    view.setUint32(8, totalLength, true);

    view.setUint32(12, paddedJsonLen, true);
    view.setUint32(16, 0x4e4f534a, true); // 'JSON'
    glb.set(jsonBytes, 20);
    for (let i = 0; i < jsonPad; i++) glb[20 + jsonBytes.byteLength + i] = 0x20;

    if (hasBin) {
      let off = 20 + paddedJsonLen;
      view.setUint32(off, totalBinLength, true);
      view.setUint32(off + 4, 0x004e4942, true); // 'BIN\0'
      off += 8;
      for (let i = 0; i < binParts.length; i++) {
        const chunk = binParts[i];
        glb.set(chunk, off);
        off += chunk.byteLength;
      }
    }

    return glb;
  }
}
