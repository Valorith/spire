import { canUseSceneShortcut } from '../common/shortcuts';
import BABYLON from '@bjs';
import { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import { setGlobals } from 'sage-core';
import { cameraController } from './CameraController';
import { spawnController } from './SpawnController';
import { skyController } from './SkyController';
import { zoneController } from './ZoneController';

import { GlobalStore } from '../../state';
import {
  getEQDir,
  getEQFile,
  getEQFileDirectoryRevision,
  getEQFileVersion,
  getEQRootDir,
  getFiles,
} from 'sage-core/util/fileHandler';
import { assetUrl } from '../../embed-config';
import { defaultSkinSlot } from '../helpers/appearanceValidation';
import { compactGlbBinParts } from '../helpers/glbCompact';
import { textureAnimationMap } from '../helpers/textureAnimationMap';
import { getCharacterHeadOrientationPolicy } from 'sage-core/util/character-texture-orientation';

const { Engine, ThinEngine, Database, SceneLoader, GLTFLoader } =
  BABYLON;

const createNoopController = () => ({
  scene: null,
  project: {},
  metadata: {},
  setGameController() {},
  dispose() {},
  setupSpawnController() {},
  sceneMouseDown() {},
  sceneMouseUp() {},
  setSpawnLOD() {},
  addSpawns() {},
  updateSpawn() {},
  deleteSpawn() {},
  npcLight() {},
  moveSpawn() {},
  addClickCallback() {},
  removeClickCallback() {},
  showSpawnPath() {},
  clearAssetContainer() {},
  disposeModel() {},
  swapBackground() {},
  toggleOpen() {},
  showRegions() {},
  setFlySpeed() {},
  setClipPlane() {},
  setGlow() {},
  async loadModel() {},
  async addBackgroundMesh() {
    return null;
  },
  async addExportModel() {
    return null;
  },
  async addObject() {
    return null;
  },
  async getAssetContainer() {
    return null;
  },
  exportModel() {},
  exportSTL() {},
  exportFBX() {},
});

/**
 * @typedef Spire
 * @property {import ('../../../../spire/frontend/src/app/api/spire-api')} SpireApi
 * @property {import ('../../../../spire/frontend/src/app/api')} SpireApiTypes
 * @property {import ('../../../../spire/frontend/src/app/api/spire-query-builder').SpireQueryBuilder} SpireQueryBuilder
 * @property {import ('../../../../spire/frontend/src/app/zones').Zones} Zones
 * @property {import ('../../../../spire/frontend/src/app/spawn').Spawn} Spawn
 * @property {import ('../../../../spire/frontend/src/app/grid').Grid} Grid
 * @property {import ('../../../../spire/frontend/src/app/npcs').Npcs} Npcs
 */

Database.IDBStorageEnabled = true;
SceneLoader.ShowLoadingScreen = false;
const SPIRE_SAGE_VIEWER_BUILD = 'spire-sage-zone-texture-cache-v3';
if (window.__spireSagePreview) {
  window.__spireSageViewerBuild = SPIRE_SAGE_VIEWER_BUILD;
}

const params = new Proxy(new URLSearchParams(window.location.search), {
  get: (searchParams, prop) => searchParams.get(prop),
});

const textureAliasCache = new Map();
const textureAnimationSuffixIndex = (() => {
  const map = new Map();
  for (const key of Object.keys(textureAnimationMap)) {
    const add = (suffix) => {
      if (!suffix) return;
      let list = map.get(suffix);
      if (!list) {
        list = [];
        map.set(suffix, list);
      }
      list.push(key);
    };
    add(key);
    let idx = key.indexOf('_');
    while (idx !== -1) {
      add(key.slice(idx + 1));
      idx = key.indexOf('_', idx + 1);
    }
  }
  return map;
})();
const missingTextureWarnings = new Set();
let textureFileIndexPromise = null;
let textureFileIndex = null;
let textureFileIndexPromiseRevision = -1;
let textureFileIndexRevision = -1;
const patchedGltfLoaders = new WeakSet();

// Keep Sage's normal exact texture lookup as the first candidate. These
// aliases only cover client archive inconsistencies where the generated GLB
// references a material family that is not present as extracted texture files.
const MODEL_TEXTURE_PREFIX_ALIASES = {
  lsk: ['ske'],
  sde: ['den'],
};

const normalizeTextureLookupKey = (value) =>
  `${value ?? ''}`
    .toLowerCase()
    .replace(/\.\w+$/, '')
    .replace(/[^a-z0-9]/g, '');

const textureBaseName = (value) =>
  `${value ?? ''}`
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .at(-1) ?? '';

const buildTextureCandidates = (rawName, { allowCharacterFallbacks = true } = {}) => {
  const base = textureBaseName(rawName).toLowerCase().replace(/\.\w+$/, '');
  if (!base) {
    return [];
  }

  const candidates = new Set([base]);
  candidates.add(base.replace(/-/g, '_'));
  candidates.add(base.replace(/_/g, '-'));
  candidates.add(base.replace(/[^a-z0-9]/g, ''));

  if (allowCharacterFallbacks) {
    const alternative = defaultSkinSlot(base);
    if (alternative) {
      candidates.add(alternative);
    }
    const modelPrefix = base.slice(0, 3);
    for (const aliasPrefix of MODEL_TEXTURE_PREFIX_ALIASES[modelPrefix] ?? []) {
      candidates.add(`${aliasPrefix}${base.slice(3)}`);
    }

    if (/^[a-z0-9]{3}[lr][_-]?eye$/.test(base)) {
      candidates.add('chr_eye001');
    }
    if (/^[a-z0-9]{3}[lr]_\d{2}$/.test(base)) {
      candidates.add(base.replace(/([lr])_\d{2}$/, '$1_eye'));
      candidates.add('chr_eye001');
    }
    const characterTexture = base.match(/^([a-z0-9]{3}[a-z]{2})(\d{2})(\d{2})$/);
    if (characterTexture) {
      const [, prefix, variant, slot] = characterTexture;
      candidates.add(`${prefix}01${slot}`);
      candidates.add(`${prefix}${variant}01`);
      candidates.add(`${prefix}0001`);
      candidates.add(`${prefix}0101`);
      candidates.add(`${prefix}sk${slot}`);
      candidates.add(`${prefix}sk01`);
    }
    const aliasedCharacterTexture = base.match(/^([a-z0-9]{3})([a-z]{2})(\d{2})(\d{2})$/);
    if (aliasedCharacterTexture) {
      const [, modelPrefix, part, variant, slot] = aliasedCharacterTexture;
      for (const aliasPrefix of MODEL_TEXTURE_PREFIX_ALIASES[modelPrefix] ?? []) {
        const prefix = `${aliasPrefix}${part}`;
        candidates.add(`${prefix}${variant}${slot}`);
        candidates.add(`${prefix}01${slot}`);
        candidates.add(`${prefix}${variant}01`);
        candidates.add(`${prefix}0001`);
        candidates.add(`${prefix}0101`);
        candidates.add(`${prefix}sk${slot}`);
        candidates.add(`${prefix}sk01`);
      }
    }
  }

  for (const candidate of [...candidates]) {
    if (candidate.includes('_')) {
      candidates.add(candidate.replace(/^[^_]+_/, ''));
    }
  }

  const suffixMatches = textureAliasCache.get(base);
  if (suffixMatches) {
    suffixMatches.forEach((match) => candidates.add(match));
  } else {
    const matches = textureAnimationSuffixIndex.get(base) ?? [];
    textureAliasCache.set(base, matches);
    matches.forEach((match) => candidates.add(match));
  }

  return [...candidates];
};

const getTextureMimeType = (name) =>
  name.endsWith('.jpg') || name.endsWith('.jpeg') ? 'image/jpeg' : 'image/png';

const isIgnorableMissingTexture = (name) =>
  /^(?:m000\d+|none)$/i.test(`${name ?? ''}`);

const fallbackPngData = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00,
  0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00,
  0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
  0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63,
  0x68, 0x68, 0x68, 0x00, 0x00, 0x03, 0x04, 0x01, 0x81, 0x4b, 0xd3,
  0xd2, 0x10, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

const toUint8Array = (data) =>
  data instanceof Uint8Array ? data : new Uint8Array(data);

const getPngDimensions = (data) => {
  const bytes = toUint8Array(data);
  if (
    bytes.byteLength < 24 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    height: view.getUint32(20, false),
    width : view.getUint32(16, false),
  };
};

const isTinyPngTexture = (data, fileName = '') => {
  if (!/\.png$/i.test(fileName)) {
    return false;
  }
  const dimensions = getPngDimensions(data);
  return !!dimensions && dimensions.width <= 8 && dimensions.height <= 8;
};

const getCharacterSkinTextureCandidates = (rawName) => {
  const base = textureBaseName(rawName).toLowerCase().replace(/\.\w+$/, '');
  // Classic character archives use small fully-transparent numeric textures
  // as "show skin here" sentinels. This applies to armor variants as well as
  // texture 00, so resolve every numeric variant back to the matching SK slot.
  const match = base.match(/^([a-z0-9]{3})([a-z]{2})(\d{2})(\d{2})$/);
  if (!match) {
    return [];
  }

  const [, modelPrefix, part, , slot] = match;
  const prefixes = [
    modelPrefix,
    ...(MODEL_TEXTURE_PREFIX_ALIASES[modelPrefix] ?? []),
  ];
  const candidates = [];
  for (const prefix of prefixes) {
    const texturePrefix = `${prefix}${part}`;
    candidates.push(`${texturePrefix}sk${slot}`);
    candidates.push(`${texturePrefix}00${slot}`);
    candidates.push(`${texturePrefix}sk01`);
  }
  return candidates.filter(
    (candidate, index) =>
      candidate &&
      candidate !== base &&
      candidates.indexOf(candidate) === index
  );
};

const yieldToBrowser = () => new Promise((resolve) => setTimeout(resolve, 0));

const syncViewportCanvas = (canvas, engine) => {
  if (!canvas) {
    return;
  }

  if (window.__spireSagePreview) {
    for (const element of [
      document.documentElement,
      document.body,
      document.getElementById('app'),
    ]) {
      if (!element) {
        continue;
      }
      element.style.zoom = '1';
      element.style.transform = 'none';
      element.style.transformOrigin = '0 0';
      element.style.width = '100vw';
      element.style.height = '100vh';
      element.style.overflow = 'hidden';
    }
  }

  Object.assign(canvas.style, {
    bottom   : '0',
    display  : 'block',
    height   : '100vh',
    left     : '0',
    maxHeight: 'none',
    maxWidth : 'none',
    minHeight: '100vh',
    minWidth : '100vw',
    position : 'fixed',
    right    : '0',
    top      : '0',
    width    : '100vw',
  });
  const bounds = canvas.getBoundingClientRect();
  if (engine && bounds.width && bounds.height) {
    // Setting canvas.width first makes Babylon skip its resize, leaving
    // WebGPU's depth and multisample textures at the previous size.
    // Past a 4K frame, more pixels cost speed and add nothing visible.
    const budget = Math.sqrt(3840 * 2160 / (bounds.width * bounds.height));
    const ratio = Math.min(window.devicePixelRatio || 1, Math.max(1, budget));
    const scale = 1 / ratio;
    if (engine.getHardwareScalingLevel() !== scale) {
      engine.setHardwareScalingLevel(scale);
    }
    // The docked panel can leave a fractional CSS height. Babylon's
    // resize() rounds clientHeight before scaling and truncates again.
    engine.setSize(Math.round(bounds.width * ratio), Math.round(bounds.height * ratio));
  }

  if (window.__spireSagePreview) {
    const stats = {
      attributeHeight: canvas.height,
      attributeWidth : canvas.width,
      boundsHeight   : Math.round(bounds.height),
      boundsWidth    : Math.round(bounds.width),
      cssHeight      : canvas.style.height,
      cssWidth       : canvas.style.width,
      devicePixelRatio: window.devicePixelRatio,
      innerHeight    : window.innerHeight,
      innerWidth     : window.innerWidth,
    };
    window.__spireSageCanvasStats = stats;
    const statsKey = JSON.stringify(stats);
    if (window.__spireSageCanvasStatsKey !== statsKey) {
      window.__spireSageCanvasStatsKey = statsKey;
      console.log('[SageCanvas] synced', statsKey);
    }
  }
};

// Diagnostics drive automatic character refresh. An old read can finish
// after the same file has been replaced or a different client is open.
const latestTextureReports = new WeakMap();
const readEQAsset = async (folder, file, skin, refreshModel, prepareModel, preloadedBuffer = null) => {
  const root = getEQRootDir();
  const url = `/eq/${folder}/${file}`;
  const model = /\.glb$/i.test(file);
  const version = model && window.__spireSagePreview && getEQFileVersion(folder, file);
  const missing = [];
  if (version) latestTextureReports.set(version, missing);
  const fileBuffer = preloadedBuffer ?? await getEQFile(folder, file);
  if (root !== getEQRootDir()) return null;
  if (!model) return fileBuffer || (await getTextureFileData(url))?.data;
  if (!fileBuffer) return null;
  const result = await hydrateMissingGlbImages(url, fileBuffer, {
    root, skin, refreshModel, prepareModel, missingPreviewTextures: missing,
  });
  if (root !== getEQRootDir()) return null;
  if (result && version && latestTextureReports.get(version) === missing &&
      version === getEQFileVersion(folder, file)) {
    const reports = window.__spireSageMissingModelTextures ??= {};
    if (missing.length) reports[url] = missing;
    else delete reports[url];
  }
  return result;
};

const hydrateMissingGlbImages = async (url, fileBuffer, {
  root, skin, refreshModel, prepareModel, missingPreviewTextures,
}) => {
  const isZone = /\/eq\/zones\//i.test(url);
  // The embedded editor can regenerate an interrupted zone conversion.
  // Keep the original pass-through behavior for other loaders and models.
  const canRebuild = isZone && window.__spireSagePreview;
  const invalid = canRebuild ? null : fileBuffer;

  const source = toUint8Array(fileBuffer);
  if (
    source.byteLength < 20 ||
    source[0] !== 0x67 ||
    source[1] !== 0x6c ||
    source[2] !== 0x54 ||
    source[3] !== 0x46
  ) {
    return invalid;
  }

  const view = new DataView(source.buffer, source.byteOffset, source.byteLength);
  const version = view.getUint32(4, true);
  if (version !== 2 || (canRebuild && view.getUint32(8, true) !== source.byteLength)) {
    return invalid;
  }

  const chunks = [];
  let jsonChunk = null;
  let offset = 12;
  while (offset + 8 <= source.byteLength) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > source.byteLength) {
      return invalid;
    }
    const data = source.subarray(dataStart, dataEnd);
    const chunk = { length, type, data };
    chunks.push(chunk);
    if (type === 0x4e4f534a) {
      jsonChunk = chunk;
    }
    offset = dataEnd;
  }

  if (!jsonChunk || (canRebuild && offset !== source.byteLength)) {
    return invalid;
  }

  const jsonText = new TextDecoder()
    .decode(jsonChunk.data)
    .replace(/\0+$/g, '')
    .trimEnd();
  let gltf;
  try {
    gltf = JSON.parse(jsonText);
  } catch (error) {
    if (canRebuild) return null;
    throw error;
  }
  // Older conversions of unversioned EQTZP zones wrote a complete GLB
  // containing a scene root but no terrain. Rebuild it on the next visit.
  if (canRebuild && gltf.scenes?.length && !gltf.meshes?.length) return null;
  // Inspect the JSON we already decoded before fetching external textures
  // and allocating a second copy of a model that needs to be replaced.
  if (refreshModel) {
    const replacement = await refreshModel(gltf);
    if (root !== getEQRootDir()) return null;
    if (replacement) return replacement;
  }
  const images = gltf.images ?? [];
  let binChunk = chunks.find((chunk) => chunk.type === 0x004e4942);
  if (!binChunk) {
    binChunk = {
      length: 0,
      type  : 0x004e4942,
      data  : new Uint8Array(0),
    };
    chunks.push(binChunk);
  }

  gltf.buffers = gltf.buffers?.length ? gltf.buffers : [{ byteLength: 0 }];
  gltf.bufferViews = gltf.bufferViews ?? [];
  const usedMaterialIndices = new Set(
    (gltf.meshes ?? []).flatMap((mesh) =>
      (mesh.primitives ?? [])
        .map((primitive) => primitive.material)
        .filter(Number.isInteger)
    )
  );
  const usedTextureIndices = new Set();
  const collectTextureIndices = (value, propertyName = '') => {
    if (!value || typeof value !== 'object') {
      return;
    }
    if (
      /texture$/i.test(propertyName) &&
      Number.isInteger(value.index)
    ) {
      usedTextureIndices.add(value.index);
    }
    for (const [key, child] of Object.entries(value)) {
      collectTextureIndices(child, key);
    }
  };
  for (const materialIndex of usedMaterialIndices) {
    collectTextureIndices(gltf.materials?.[materialIndex]);
  }
  const usedImageIndices = new Set(
    Array.from(usedTextureIndices)
      .map((textureIndex) => gltf.textures?.[textureIndex]?.source)
      .filter(Number.isInteger)
  );
  // A zone is loaded from a blob URL, so a relative "rock.png" cannot be
  // resolved by the browser. Embed external cache images in the GLB once,
  // even when hundreds of prop materials refer to the same texture.
  const placeholders = isZone && window.__spireSagePlaceholderZoneTextures;
  const groups = new Map();
  for (const [index, image] of images.entries()) {
    if (image.bufferView !== undefined) continue;
    const variant = image.extras?.spireEqgTextures?.[skin];
    if (variant) {
      image.name = variant;
      image.extras.name = variant;
      delete image.uri;
    }
    if (image.uri && (!isZone || /^(?:[a-z]+:|\/\/)/i.test(image.uri))) continue;
    const name = image.uri || image.name || image.extras?.name;
    const key = textureBaseName(name).toLowerCase().replace(/\.\w+$/, '');
    // Older EQG exports retained unnamed records for numeric properties.
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, { name, images: [], used: false });
    const group = groups.get(key);
    group.images.push(image);
    group.used ||= usedImageIndices.has(index);
  }
  const groupEntries = Array.from(groups.values());
  const allowCharacterFallbacks = /\/eq\/models\//i.test(url);
  const resolvedTextures = new Array(groupEntries.length);
  if (!placeholders && groupEntries.length > 0) {
    // Hydrate unique external textures with bounded concurrency instead of
    // fetching hundreds of zone textures strictly one-by-one.
    let nextIndex = 0;
    const workerCount = Math.min(12, groupEntries.length);
    const worker = async () => {
      while (nextIndex < groupEntries.length && root === getEQRootDir()) {
        const idx = nextIndex++;
        resolvedTextures[idx] = await getTextureFileData(groupEntries[idx].name, {
          allowCharacterFallbacks,
        });
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    if (root !== getEQRootDir()) return null;
  }

  // Filter the transient Live document before assembling the binary chunk so
  // omitted emote/combat tracks are not copied or parsed by Babylon.
  let binParts = [binChunk.data];
  let binLength = binChunk.data.byteLength;
  let binCompacted = false;
  let prepared = null;
  if (groupEntries.length > 0 && prepareModel) {
    prepared = prepareModel(gltf);
    if (prepared) {
      const compacted = compactGlbBinParts(gltf, binChunk.data);
      if (compacted) {
        binParts = compacted.parts;
        binLength = compacted.binLength;
        binCompacted = true;
        if (typeof prepared === 'object') prepared.binCompacted = true;
      }
    }
  }

  let appendedImages = 0;
  for (let i = 0; i < groupEntries.length; i++) {
    const { name, images, used } = groupEntries[i];
    const texture = placeholders ? null : resolvedTextures[i];
    if (!texture && !isIgnorableMissingTexture(name)) {
      if (!isZone && !window.__spireSagePreview) continue;
      if (used && !placeholders) missingPreviewTextures.push(name);
    }

    const mimeType = texture ? getTextureMimeType(texture.fileName) : 'image/png';
    const textureBytes = texture ? toUint8Array(texture.data) : fallbackPngData;
    const padLength = (4 - (binLength % 4)) % 4;
    if (padLength) {
      binParts.push(new Uint8Array(padLength));
      binLength += padLength;
    }
    for (const image of images) {
      image.bufferView = gltf.bufferViews.length;
      image.mimeType = mimeType;
      delete image.uri;
    }
    gltf.bufferViews.push({
      buffer    : 0,
      byteLength: textureBytes.byteLength,
      byteOffset: binLength,
      name      : `${name}_image`,
    });
    binParts.push(textureBytes);
    binLength += textureBytes.byteLength;
    appendedImages++;
  }

  if (appendedImages === 0 && !binCompacted && !prepared) {
    return fileBuffer;
  }

  const finalPadLength = (4 - (binLength % 4)) % 4;
  if (finalPadLength) {
    binParts.push(new Uint8Array(finalPadLength));
    binLength += finalPadLength;
  }
  binChunk.length = binLength;
  gltf.buffers[0].byteLength = binLength;

  const encoder = new TextEncoder();
  const jsonBytes = encoder.encode(JSON.stringify(gltf));
  const paddedJsonLength = Math.ceil(jsonBytes.byteLength / 4) * 4;
  const totalLength = 12 + chunks.reduce((sum, chunk) => {
    return sum + 8 + (chunk === jsonChunk ? paddedJsonLength : chunk.length);
  }, 0);
  const output = new Uint8Array(totalLength);
  const outputView = new DataView(output.buffer);
  output.set(source.subarray(0, 12), 0);
  outputView.setUint32(8, totalLength, true);

  let writeOffset = 12;
  for (const chunk of chunks) {
    if (chunk === jsonChunk) {
      outputView.setUint32(writeOffset, paddedJsonLength, true);
      outputView.setUint32(writeOffset + 4, chunk.type, true);
      output.fill(0x20, writeOffset + 8, writeOffset + 8 + paddedJsonLength);
      output.set(jsonBytes, writeOffset + 8);
      writeOffset += 8 + paddedJsonLength;
      continue;
    }

    outputView.setUint32(writeOffset, chunk.length, true);
    outputView.setUint32(writeOffset + 4, chunk.type, true);
    // Write straight to the final GLB to avoid copying the entire zone twice.
    let start = writeOffset + 8;
    for (const part of chunk === binChunk ? binParts : [chunk.data]) {
      output.set(part, start);
      start += part.byteLength;
    }
    writeOffset += 8 + chunk.length;
  }

  return output.buffer;
};

const getTextureFileIndex = async () => {
  const currentRevision = getEQFileDirectoryRevision('textures');
  if (textureFileIndex && textureFileIndexRevision === currentRevision) {
    return textureFileIndex;
  }
  if (
    !textureFileIndexPromise ||
    textureFileIndexPromiseRevision !== currentRevision
  ) {
    textureFileIndexPromiseRevision = currentRevision;
    textureFileIndexPromise = (async () => {
      const index = new Map();
      const textureDir = await getEQDir('textures');
      if (!textureDir) {
        return index;
      }

      const fileNames = await getFiles(
        textureDir,
        (name) => /\.(?:png|jpe?g)$/i.test(name),
        true
      );
      const priorityOf = (name) => {
        const lower = name.toLowerCase();
        if (lower.endsWith('.png')) return 3;
        if (lower.endsWith('.jpg')) return 2;
        return 1;
      };
      const priorities = new Map();
      const register = (key, fileName, priority) => {
        if (!key) return;
        if ((priorities.get(key) ?? 0) < priority) {
          index.set(key, fileName);
          priorities.set(key, priority);
        }
      };
      fileNames.forEach((fileName) => {
        const priority = priorityOf(`${fileName}`);
        const baseName = `${fileName}`.toLowerCase().replace(/\.\w+$/, '');
        register(baseName, fileName, priority);
        register(normalizeTextureLookupKey(baseName), fileName, priority);
      });

      return index;
    })()
      .then((index) => {
        if (getEQFileDirectoryRevision('textures') === currentRevision) {
          textureFileIndex = index;
          textureFileIndexRevision = currentRevision;
        }
        return index;
      })
      .finally(() => {
        if (textureFileIndexPromiseRevision === currentRevision) {
          textureFileIndexPromise = null;
          textureFileIndexPromiseRevision = -1;
        }
      });
  }

  return textureFileIndexPromise;
};

const resolveTinyCharacterTexture = async (rawName, texture, options = {}, textureIndex = null) => {
  if (
    !options.allowCharacterFallbacks ||
    !isTinyPngTexture(texture?.data, texture?.fileName)
  ) {
    return null;
  }

  // Tiny accessory textures have no skin slots. Avoid indexing the whole
  // textures directory while the next character is still being converted.
  const candidates = getCharacterSkinTextureCandidates(rawName);
  if (!candidates.length) return null;
  const index = textureIndex ?? await getTextureFileIndex();
  if (index.size > 0) {
    for (const candidate of candidates) {
      const indexedFileName = index.get(candidate) ?? index.get(normalizeTextureLookupKey(candidate));
      if (!indexedFileName) continue;
      const data = await getEQFile('textures', indexedFileName);
      if (data && !isTinyPngTexture(data, indexedFileName)) {
        return { data, fileName: indexedFileName };
      }
    }
    return null;
  }

  for (const candidate of candidates) {
    for (const extension of ['png', 'jpg', 'jpeg']) {
      const fileName = `${candidate}.${extension}`;
      const data = await getEQFile('textures', fileName);
      if (data && !isTinyPngTexture(data, fileName)) {
        return { data, fileName };
      }
    }
  }

  return null;
};

const getTextureFileData = async (rawName, options = {}) => {
  const candidates = buildTextureCandidates(rawName, options);
  if (!candidates.length) {
    return null;
  }

  // Fast path: check the primary .png name directly first (avoids building the
  // full directory index when every texture matches its exact PNG filename).
  const exactPng = `${candidates[0]}.png`;
  const exactData = await getEQFile('textures', exactPng);
  if (exactData) {
    const texture = { data: exactData, fileName: exactPng };
    const replacement = await resolveTinyCharacterTexture(rawName, texture, options);
    return replacement ?? texture;
  }

  if (isIgnorableMissingTexture(rawName)) {
    return null;
  }

  // Consult the cached directory index in O(1) instead of probing dozens of
  // candidate × extension combinations sequentially through the FS bridge.
  const textureIndex = await getTextureFileIndex();
  if (textureIndex.size > 0) {
    for (const candidate of candidates) {
      const indexedFileName =
        textureIndex.get(candidate) ??
        textureIndex.get(normalizeTextureLookupKey(candidate));
      if (!indexedFileName || indexedFileName.toLowerCase() === exactPng) {
        continue;
      }

      const data = await getEQFile('textures', indexedFileName);
      if (data) {
        const texture = { data, fileName: indexedFileName };
        const replacement = await resolveTinyCharacterTexture(rawName, texture, options, textureIndex);
        return replacement ?? texture;
      }
    }
    return null;
  }

  for (const candidate of candidates) {
    for (const extension of ['png', 'jpg', 'jpeg']) {
      const fileName = `${candidate}.${extension}`;
      if (fileName === exactPng) continue;
      const data = await getEQFile('textures', fileName);
      if (data) {
        const texture = { data, fileName };
        const replacement = await resolveTinyCharacterTexture(rawName, texture, options);
        return replacement ?? texture;
      }
    }
  }

  return null;
};

const patchGltfImageLoader = (controller, loaderCandidate) => {
  const loader = loaderCandidate?._loader ?? loaderCandidate;

  if (!loader || patchedGltfLoaders.has(loader)) {
    return false;
  }

  if (typeof loader.loadImageAsync !== 'function') {
    return false;
  }

  const originalLoadImageAsync = loader.loadImageAsync;

  loader.loadImageAsync = async function (context, image) {
    if (image?.uri || image?.bufferView !== undefined) {
      return originalLoadImageAsync.apply(this, arguments);
    }

    if (controller.ZoneBuilderController?.scene) {
      try {
        const result = await originalLoadImageAsync.apply(this, arguments);
        return result;
      } catch (e) {
        console.warn('Error with image', image);
      }
    }
    if (!image._data) {
      const resolvedTexture = await getTextureFileData(image.name);
      const data = resolvedTexture?.data;

      if (data) {
        image._data = data;
      } else {
        try {
          const res = await originalLoadImageAsync.call(this, context, image);
          if (res) {
            return res;
          }
        } catch {}
        if (
          !isIgnorableMissingTexture(image.name) &&
          !missingTextureWarnings.has(image.name)
        ) {
          missingTextureWarnings.add(image.name);
          console.warn(`Missing texture ${image.name}`);
        }

        image._data = fallbackPngData.buffer;
      }
    }

    return image._data;
  };

  patchedGltfLoaders.add(loader);
  return true;
};

class EQDatabase extends Database {
  async loadImage(url, image, ..._rest) {
    const assignBlobUrl = (blob) => {
      const objectUrl = URL.createObjectURL(blob);
      const cleanup = () => URL.revokeObjectURL(objectUrl);
      image.addEventListener('load', cleanup, { once: true });
      image.addEventListener('error', cleanup, { once: true });
      image.src = objectUrl;
    };
    if (url.startsWith('http') || url.startsWith(assetUrl('static'))) {
      const res = await fetch(url).then((a) => a.arrayBuffer());
      assignBlobUrl(new Blob([res], { type: 'image/png' }));
      return;
    }
    const resolvedTexture = await getTextureFileData(url);
    if (!resolvedTexture) {
      return;
    }
    assignBlobUrl(
      new Blob([resolvedTexture.data], {
        type: getTextureMimeType(resolvedTexture.fileName),
      })
    );
  }

  async open(success, _failure) {
    try {
      await success();
    } catch (e) {
      console.log('err in open', e);
    }
  }
  async loadFile(
    url,
    sceneLoaded,
    _progressCallBack,
    errorCallback,
    _useArrayBuffer
  ) {
    if (url.startsWith('blob')) {
      const res = await fetch(url)
        .then((a) => a.arrayBuffer())
        .catch(() => null);
      if (res) {
        await sceneLoaded(res);
      } else {
        errorCallback();
      }
      return;
    }
    const [, eq, folder, file] = url.split('/');
    if (eq === 'eq') {
      const fileBuffer = await readEQAsset(folder, file).catch(error => {
        console.warn('Could not read EQ asset', url, error);
        return null;
      });
      if (!fileBuffer) {
        console.log('No bytes', url);
        errorCallback();
        return;
      }
      try {
        await yieldToBrowser();
        await sceneLoaded(fileBuffer);
      } catch (e) {
        console.warn(e);
      }
      return;
    }

    const fileBuffer = (await getTextureFileData(url))?.data;
    if (!fileBuffer) {
      console.log('No bytes for png', url);
      errorCallback();
      return;
    }
    await sceneLoaded(fileBuffer);

    // console.log('No bytes', url);
    // errorCallback();
  }
}

export class GameController {
  /** @type {Engine & WebGPUEngine} */
  engine = null;
  engineGeneration = 0;
  /** @type {Scene} */
  #scene = null;
  #nextSpawnFrame = null;
  #lastFrame = 0;
  #lastTick = 0;
  #frameCost = 0;
  frameTime = 16;
  /** @type {HTMLCanvasElement} */
  canvas = null;

  loading = false;

  /** @type {Spire} */
  Spire = null;

  /**
   * @type {FileSystemDirectoryHandle}
   */
  rootFileSystemHandle = null;

  addToast(message) {
    console.log(message);
  }

  showUi = params.ui === 'true';
  dev = import.meta.env?.VITE_DEV === 'true';

  CameraController = cameraController;
  SkyController = skyController;
  SpawnController = spawnController;
  ZoneController = zoneController;
  ModelController = createNoopController();
  ZoneBuilderController = createNoopController();

  videoElement = null;
  gltfPluginObserver = null;

  constructor() {
    const controller = this;
    this.CameraController.setGameController(this);
    this.SkyController.setGameController(this);
    this.SpawnController.setGameController(this);
    this.ZoneController.setGameController(this);
    this.ModelController.setGameController(this);
    this.ZoneBuilderController.setGameController(this);

    this.keyDown = this.keyDown.bind(this);
    this.resize = this.resize.bind(this);
    this.sceneMouseDown = this.sceneMouseDown.bind(this);
    this.sceneMouseUp = this.sceneMouseUp.bind(this);
    this.renderLoop = this.renderLoop.bind(this);

    const origCreate = ThinEngine.prototype.createTexture;
    ThinEngine.prototype.createTexture = function (
      url,
      noMipmap,
      _invertY,
      scene,
      samplingMode,
      onLoad,
      onError,
      buffer,
      fallback,
      format,
      forcedExtension,
      mimeType,
      loaderOptions,
      creationFlags,
      useSRGBBuffer
    ) {
      const normalizedTextureName = `${url ?? ''}`
        .split(/[\\/]/)
        .pop()
        ?.replace(/\s+\(Base Color\)$/i, '')
        .replace(/\.(?:png|dds|bmp)$/i, '');
      const headOrientation =
        getCharacterHeadOrientationPolicy(normalizedTextureName);
      const isInlineTextureUrl = /^(?:blob:|data:)/i.test(`${url ?? ''}`);
      const doFlip = headOrientation.isCharacterHead || isInlineTextureUrl
        ? Boolean(_invertY)
        : controller.ZoneBuilderController?.scene ||
          (!url?.includes('eq/models') &&
            !/\w+(?:\d{4}|sk\d{2})(?:\s+\(Base Color\))?$/i.test(url));
      const internalTexture = origCreate.call(
        this,
        url,
        noMipmap,
        doFlip,
        scene,
        samplingMode,
        onLoad,
        onError,
        buffer,
        fallback,
        format,
        forcedExtension,
        mimeType,
        loaderOptions,
        creationFlags,
        useSRGBBuffer
      );
      if (internalTexture) {
        internalTexture._spireSageRequestedInvertY = Boolean(_invertY);
        internalTexture._spireSageUploadInvertY = doFlip;
        internalTexture._spireSageTextureName = normalizedTextureName;
      }
      return internalTexture;
    };

    // Both WebGL and WebGPU load local assets through the base engine.
    AbstractEngine.OfflineProviderFactory = (
      urlToScene,
      callbackManifestChecked,
      disableManifestCheck = false
    ) => {
      return new EQDatabase(
        urlToScene,
        callbackManifestChecked,
        disableManifestCheck
      );
    };

    this.gltfPluginObserver = SceneLoader?.OnPluginActivatedObservable?.add(
      (plugin) => {
        patchGltfImageLoader(controller, plugin);
      }
    );
    patchGltfImageLoader(controller, GLTFLoader?.prototype);
  }

  get currentScene() {
    return (
      zoneController.scene ??
      this.ModelController?.scene ??
      this.ZoneBuilderController?.scene
    );
  }

  async loadEngine(canvas, webgpu = false) {
    this.dispose();
    const generation = this.engineGeneration;
    this.canvas = canvas;
    syncViewportCanvas(this.canvas);
    if (webgpu) {
      // Load WebGPUEngine lazily so default WebGL sessions avoid pulling it.
      const { WebGPUEngine } = await import('@babylonjs/core/Engines/webgpuEngine');
      if (generation !== this.engineGeneration) return;
      // Browsers may expose navigator.gpu even without a usable adapter.
      // Check before creating an engine or fetching the shader compilers.
      const supported = await WebGPUEngine.IsSupportedAsync;
      if (generation !== this.engineGeneration) return;
      if (!supported) throw new Error('No WebGPU adapter available');
      // Babylon's modular WebGPU entry point omits the implementations
      // for render targets and dynamic textures such as actor labels.
      await import('@babylonjs/core/Engines/WebGPU/Extensions/index.js');
      if (generation !== this.engineGeneration) return;
      // The scene fills the window. Blend water and glass inside the scene,
      // then present an opaque canvas so the menu artwork can't show through.
      const engine = new WebGPUEngine(canvas, { premultipliedAlpha: false });
      const amd = window.define?.amd;
      try {
        if (window.define) {
          window.define.amd = undefined;
        }
        await engine.initAsync();
      } catch (error) {
        // Babylon 7's WebGPU dispose assumes that initAsync created the
        // device and timestamp queries. Early failures still own the base
        // engine's listeners and registry entry.
        try {
          engine.dispose();
        } catch {
          AbstractEngine.prototype.dispose.call(engine);
        }
        throw error;
      } finally {
        if (window.define && amd !== undefined) {
          window.define.amd = amd;
        }
      }
      if (generation !== this.engineGeneration) {
        engine.dispose();
        return;
      }
      this.engine = engine;
    } else {
      this.engine = new Engine(canvas, undefined, { alpha: false });
    }
    this.engineInitialized = true;
    this.engine.disableManifestCheck = true;
    this.engine.enableOfflineSupport = true;
    this.loading = false;
    // Sleep, a driver update or too many 3D tabs can take the GPU away.
    this.engine.onContextLostObservable?.add(() => {
      this.openAlert?.('The graphics device was reset. Restoring the scene.', 'warning');
    });
    this.resize();
    // Babylon schedules WebGL frames with the display and submits WebGPU
    // commands at the end of each engine frame.
    this.engine.runRenderLoop(this.renderLoop);
  }

  async loadEQGltfFile(folder, file, skin, refreshModel, prepareModel, preloadedBuffer = null) {
    return readEQAsset(folder, file, skin, refreshModel, prepareModel, preloadedBuffer);
  }

  resize() {
    syncViewportCanvas(this.canvas, this.engine);
    this.ZoneController.resizeOverview();
    this.CameraController.refitSelection();
  }

  setLoading(val) {
    this.loading = val;
    GlobalStore.actions.setLoading(val);
  }

  get exploreMode() {
    return GlobalStore.getState().exploreMode;
  }

  get state() {
    return GlobalStore.getState();
  }

  get actions() {
    return GlobalStore.actions;
  }

  renderLoop() {
    if (this.currentScene && this.currentScene?.activeCamera && !this.loading) {
      // Actors arrive while the user is already working in the zone. Leave
      // them at least as much time as the last frame took, measured from the
      // next animation tick. A slow GPU draws after render() returns.
      const now = performance.now();
      const gap = now - this.#lastTick;
      this.#lastTick = now;
      if (this.SpawnController.spawnUpdates.size) {
        // A late tick reveals a busy GPU even when the draw calls were quick.
        this.#nextSpawnFrame ??= now + Math.min(100, Math.max(this.#frameCost, gap < 24 ? 0 : gap));
        if (now < this.#nextSpawnFrame) {
          return;
        }
      }
      this.#nextSpawnFrame = null;
      // The engine only measures the last tick. Skipped ticks still count
      // as time for anything that moves.
      this.frameTime = this.#lastFrame ? now - this.#lastFrame : 16;
      this.#lastFrame = now;
      try {
        this.currentScene.render();
      } catch (e) {
        console.warn(e);
      }
      const cost = performance.now() - now;
      this.#frameCost = cost < 6 ? 0 : cost;
    }
  }

  async togglePip() {
    try {
      if (!this.videoElement) {
        this.videoElement = document.createElement('video');
        this.videoElement.style.display = 'none';
        document.body.appendChild(this.videoElement);

        const stream = this.canvas.captureStream(60);
        this.videoElement.srcObject = stream;
        await this.videoElement.play();
      }

      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await this.videoElement.requestPictureInPicture();
      }
    } catch (error) {
      this.openAlert('Could not create a Picture In Picture session');
      console.error('An error occurred with Picture-in-Picture:', error);
    }
  }

  async keyDown(e) {
    switch (`${e?.key}`?.toLowerCase?.()) {
      case 'i': {
        // A stray key press must not open Babylon's debug panels in Spire.
        if (!this.currentScene || window.__spireSagePreview) {
          break;
        }
        if (!canUseSceneShortcut(e) || this.ZoneController?.pickingRaycast) {
          return;
        }
        let inspector;
        await import('@babylonjs/inspector').then((i) => {
          inspector = i.Inspector;
        });
        if (inspector.IsVisible) {
          inspector.Hide();
        } else {
          inspector.Show(zoneController.scene, {
            embedMode: true,
            overlay  : true,
          });
        }
        break;
      }
      default:
        break;
    }
  }

  sceneMouseDown(e) {
    this.SpawnController.sceneMouseDown(e);
    this.CameraController.sceneMouseDown(e);
  }

  sceneMouseUp(e) {
    this.CameraController.sceneMouseUp(e);
  }

  dispose() {
    this.engineGeneration++;
    this.engine?.stopRenderLoop(this.renderLoop);
    this.ZoneController.cancelPendingLoad();
    if (this.ZoneController.scene) {
      this.ZoneController.dispose();
    }
    if (this.ModelController?.scene) {
      this.ModelController.dispose();
    }
    if (this.ZoneBuilderController?.scene) {
      this.ZoneBuilderController.dispose();
    }
    this.CameraController.dispose();
    this.SkyController.dispose();
    this.engine?.dispose();
    this.engine = null;
    this.engineInitialized = false;
    this.canvas = null;
    this.#scene = null;
    this.aabbTree = null;
  }
}

export const gameController = new GameController();
setGlobals({ gameController });
window.gc = window.gameController = gameController;
