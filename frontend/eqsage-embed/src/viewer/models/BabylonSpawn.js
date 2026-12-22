import BABYLON from '@bjs';
import { Unzlib, unzlibSync } from 'fflate';
import { configureNewMaterial } from '../util/new-material';
import { influencingBoneNames, isPrimaryHeadBone, remapHeadSkin } from '../helpers/headSkinning';
import { spawnPreviewEntry, spawnYaw } from '../helpers/spawnPlacement';
import { createPoseBoundsSampler } from '../helpers/poseBounds';
import { Spawn } from './Spawn';
import { eqtoBabylonVector } from '../util/vector';
import { AnimationNames, mapAnimations } from '../helpers/animationUtils';
import {
  contactFrames,
  evaluateAnimatedBoundsSafety,
  evaluateHeadRotationSafety,
  inspectAnimationGroupVitality,
  inspectAnimationSetVitality,
  isNeutralIdleAnimationName,
  isStaticPoseOnlyCharacterModel,
  isStaticProp,
  retargetDetachedAnimationTargets,
  selectPreferredVisualAnimationGroup,
  zoneSpawnCloneOptions,
} from '../helpers/animationValidation';
import {
  getCharacterBodyModelVariation,
  PREVIEW_INVISIBLE_ACTOR_GUIDES,
} from '../common/raceModelResolution';
import raceModelMetadata from '../common/raceModelMetadata.json';
import { evaluateNameplatePlacement } from '../helpers/nameplateValidation';
import { NAMEPLATE_HEAD_CLEARANCE } from '../helpers/spawnNameplateLayout';
import { cleanNameplateName, createSpawnNameplate, zoomNameplate } from '../helpers/spawnNameplate';
import {
  defaultSkinSlot,
  isCharacterAppearanceMaterialName,
  isInvisibleBoundaryMaterial,
  usesEffectGuide,
} from '../helpers/appearanceValidation';
import {
  getEQFile,
  getEQFileVersion,
  getEQFileExists,
  getWrittenTextureMeta,
} from 'sage-core/util/fileHandler';
import { getCharacterHeadOrientationPolicy } from 'sage-core/util/character-texture-orientation';
import { BREAKABLE_MODELS, getSpawnScale, zoneSpawnScale } from 'sage-core/util/character-geometry';

const {
  Color3,
  Vector3,
  Texture,
  Mesh,
  AbstractMesh,
  StandardMaterial,
  PBRMaterial,
  DynamicTexture,
  MeshBuilder,
  Ray,
} = BABYLON;

// Approximate sRGB tints measured relative to untinted hair in Spire's
// facial appearance sprites. The Luclin equipment textures are grayscale.
export const hairTints = [
  '#573216', '#7d5028', '#925f3f', '#e19968', '#b4150a', '#fb6523',
  '#ff9c56', '#e9ce34', '#fdfaa5', '#fffeb8', '#ffffd8', '#fffffc',
  '#ffffff', '#fffffe', '#e1e0d7', '#c6e4e7', '#72a49c', '#4c746f',
  '#212324', '#feffff', '#faffff', '#fff9ff', '#fcfff9', '#7dd76e',
];
const tintedMaterials = new WeakMap();

const INVISIBLE_SPAWN_MODELS = new Set(['tpf', 'tpm', 'tpn']);
const textureExistsCache = new WeakMap();
const transparentSentinelTextureCache = new WeakMap();
const modelExistsCache = new WeakMap();
const animationSafetyByAsset = new WeakMap();
const pendingAppearanceMaterialsByScene = new WeakMap();
const APPEARANCE_TEXTURE_DECODE_ATTEMPTS = 2;
const APPEARANCE_TEXTURE_DECODE_TIMEOUT_MS = 10000;
const FOOT_MATERIAL_PATTERN = /ft(?:\d{2}|sk)\d{2}$/i;
const HEAD_MATERIAL_PATTERN = /^[a-z0-9]{3}he(?:\d{2}|sk)\d{2}$/i;
const HEAD_BONE_PATTERN = /^(?:he|ne|fa|head_point|hair_point)/i;
const BODY_VARIANT_CLOTHING_PREFIX_PATTERN = /(?:ch|fa|ua|lg|ft)$/i;
const POSE_ANIMATION_PATTERN = /^(?:Clone of )?pos$/i;
const ZONE_GROUND_SNAP_MAX_DROP = 14;
const ZONE_GROUND_RAY_START_OFFSET = 1.5;
const ZONE_GROUND_RAY_LENGTH = 64;
const ZONE_GROUND_SNAP_DISABLED_MODELS = new Set([
  ...INVISIBLE_SPAWN_MODELS,
  'ael',
  'avi',
  'bac',
  'bat',
  'beh',
  'boat',
  'btn',
  'cdr',
  'dke',
  'drk',
  'eey',
  'ele',
  'eve',
  'eye',
  'faf',
  'fam',
  'fdr',
  'fis',
  'fry',
  'gri',
  'gsp',
  'hip',
  'imp',
  'launch',
  'launchm',
  'nbt',
  'pre',
  'sha',
  'ship',
  'shp',
  'swo',
  'wel',
  'wil',
]);
const SEPARATE_HEAD_MODELS = new Set(['ghu', 'zof', 'zom']);
const DOUBLE_SIDED_SPAWN_MODELS = new Set(['brf', 'frf', 'ghu', 'goj']);
const COMPACT_NATIVE_NEUTRAL_ROTATIONS = new Map([
  ['qcf', { axis: 'z', amount: 0.65 }],
  ['clm', { axis: 'z', amount: 0.15 }],
  ['com', { axis: 'x', amount: 1, thigh: 0.34 }],
  ['cof', { axis: 'x', amount: 1, thigh: 0.4 }],
  // CLF's bicep nodes use a different local basis from CLM. Rotating around
  // local Z only twists the arms in depth; local X lowers them visibly.
  ['clf', { axis: 'x', amount: 1, thigh: 0.4 }],
]);

const getPendingAppearanceMaterials = (scene) => {
  let pending = pendingAppearanceMaterialsByScene.get(scene);
  if (!pending) {
    pending = new Map();
    pendingAppearanceMaterialsByScene.set(scene, pending);
  }
  return pending;
};

// The converter writes lowercase PNGs. WLD material names retain their
// original case, which matters on browser storage and case-sensitive disks.
const getAppearanceTextureData = async (name, attempts = 3) => {
  const fileName = name.toLowerCase();
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const textureData = await getEQFile('textures', fileName).catch(() => false);
    if ((textureData?.byteLength ?? 0) > 0) {
      return textureData;
    }
    if (attempt < attempts) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 40));
    }
  }
  return false;
};

const startAppearanceTextureDecode = ({
  name,
  scene,
  sourceTexture,
  textureData,
  material,
  assignTexture,
}) => {
  let attempt = 0;
  const startAttempt = () => {
    attempt++;
    if (material.isDisposed?.()) {
      material.metadata.spireAppearanceTexturePending = false;
      return null;
    }
    // Blob URLs give Babylon an independently decodable browser image with a
    // real MIME type and a unique cache key. Revoke the URL after Babylon has
    // uploaded the pixels; the GPU texture remains valid.
    const objectUrl = URL.createObjectURL(
      new Blob([textureData], { type: 'image/png' })
    );
    let texture = null;
    let settled = false;
    const finish = (success, error = null) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      URL.revokeObjectURL(objectUrl);
      material.metadata.spireAppearanceTextureDecodeAttempts = attempt;
      if (success && texture?.isReady?.()) {
        material.metadata.spireAppearanceTexturePending = false;
        material.metadata.spireAppearanceTextureDecodeFailed = false;
        material.metadata.spireAppearanceTextureDecodeLastError = null;
        return;
      }
      material.metadata.spireAppearanceTextureDecodeLastError =
        error ? `${error}` : 'unknown decode failure';
      texture?.dispose?.();
      if (
        attempt < APPEARANCE_TEXTURE_DECODE_ATTEMPTS &&
        !material.isDisposed?.()
      ) {
        queueMicrotask(() => startAttempt());
        return;
      }
      material.metadata.spireAppearanceTexturePending = false;
      material.metadata.spireAppearanceTextureDecodeFailed = true;
    };
    const timeout = setTimeout(
      () => finish(false, 'decode timeout'),
      APPEARANCE_TEXTURE_DECODE_TIMEOUT_MS
    );
    try {
      texture = new Texture(
        objectUrl,
        scene,
        sourceTexture.noMipMap,
        sourceTexture.invertY,
        sourceTexture.samplingMode,
        () => finish(true),
        (message, exception) =>
          finish(false, exception?.message ?? message ?? 'image decode error')
      );
      if (settled) {
        texture.dispose?.();
        return texture;
      }
      // Preserve the EQ material name for diagnostics.
      texture.name = name;
      assignTexture(material, texture);
      queueMicrotask(() => {
        if (texture?.isReady?.()) {
          finish(true);
        }
      });
    } catch (_error) {
      finish(false, _error?.message ?? 'texture construction error');
    }
    return texture;
  };
  return startAttempt();
};

const SECONDARY_HEAD_MODEL_PREFIXES = [
  'all',
  'avi',
  'bea',
  'bgm',
  'brf',
  'bri',
  'bam',
  'baf',
  'erm',
  'erf',
  'elf',
  'elm',
  'frg',
  'fro',
  'gnf',
  'gnm',
  'trf',
  'trm',
  'hum',
  'huf',
  'daf',
  'dam',
  'dwf',
  'dwm',
  'haf',
  'ikf',
  'ikm',
  'ham',
  'hif',
  'him',
  'hof',
  'hom',
  'ogm',
  'ogf',
  'orc',
  'gia',
  'yak',
  'kem',
  'kef',
  'tri',
  'tun',
  'ghu',
  'zof',
  'zom',
  'qcm',
  'qcf',
  'clm',
  'clf',
];
const shouldAttachSecondaryMesh = (modelName, materialName) =>
  HEAD_MATERIAL_PATTERN.test(materialName) ||
  (modelName === 'ghu' && /^ghulg\d{4}$/i.test(materialName));

const isSecondaryHeadMaterial = (material) =>
  material?.metadata?.secondaryHead === true ||
  material?.metadata?.spireSecondaryHead === true;

const markSecondaryHeadMaterial = (material) => {
  if (!material) {
    return;
  }

  material.metadata = {
    ...material.metadata,
    secondaryHead      : true,
    spireSecondaryHead: true,
  };
  // Older split WLD exports used lowercase names and baked negative V
  // coordinates into the secondary head without recording the conversion.
  // A second runtime flip puts the eyes at the chin on those cached heads.
  if (/^(all|bea|bgm|bri)he\d{4}$/.test(material.name) &&
      material.metadata.gltf?.extras?.spireSkinnedVFlipped === undefined &&
      material.metadata.extras?.spireSkinnedVFlipped === undefined) {
    material.metadata.spireSkinnedVFlipped ??= true;
  }
  material.subMaterials?.forEach?.(markSecondaryHeadMaterial);
};

const isCharacterHeadMaterial = (material) =>
  material?.metadata?.gltf?.extras?.spireCharacterHead === true ||
  material?.metadata?.extras?.spireCharacterHead === true ||
  material?.metadata?.spireCharacterHead === true ||
  getCharacterHeadOrientationPolicy(material).isCharacterHead;

const isUsableWorldY = (value) =>
  Number.isFinite(value) && Math.abs(value) < 1000000;

const getCachedTextureExists = async (name) => {
  const fileName = name.toLowerCase();
  const version = getEQFileVersion('textures', fileName);
  if (getWrittenTextureMeta?.(version)?.exists) return true;
  if (textureExistsCache.has(version)) return textureExistsCache.get(version);
  const promise = (async () => {
    // A File System Access handle becomes visible when it is created, before
    // its writer necessarily closes. Never classify a zero-byte in-progress
    // texture as ready for Babylon.
    const deadline = performance.now() + 5000;
    do {
      const data = await getEQFile('textures', fileName).catch(() => false);
      if (data === false || data == null) return false;
      if (data?.byteLength > 0) return true;
      if (!((data instanceof ArrayBuffer || ArrayBuffer.isView(data)) && data.byteLength === 0)) {
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    } while (performance.now() < deadline);
    return false;
  })();
  textureExistsCache.set(version, promise);
  const exists = await promise;
  if (!exists && textureExistsCache.get(version) === promise) {
    // Missing character textures can be produced later by an on-demand
    // archive refresh. Negative cache entries must never outlive that event.
    textureExistsCache.delete(version);
  }
  return exists;
};

// Reusable scratch buffer for small-IDAT PNGs (e.g. all-transparent 256x256
// sentinels whose entire IDAT is < 2 KB) so fflate never repeatedly doubles
// output buffers on the main thread.
let pngInflateScratch = null;

// Pure-JS streaming PNG alpha inspector for 8-bit non-interlaced PNGs (which
// includes every texture produced by Sage). Avoids OffscreenCanvas +
// getImageData GPU readbacks and stops inflating as soon as any opaque pixel
// is found (row 0 on nearly all textures). Returns null for uncommon PNG
// variants so callers fall back to ImageBitmap.
const checkPngAllTransparentFast = (bytes) => {
  if (bytes.byteLength < 33) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(12, false) !== 0x49484452) return null; // IHDR
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  const bitDepth = bytes[24];
  const colorType = bytes[25];
  const compression = bytes[26];
  const filter = bytes[27];
  const interlace = bytes[28];
  if (width <= 0 || height <= 0 || compression !== 0 || filter !== 0 || interlace !== 0) return null;

  // Collect IDAT chunks and check for tRNS.
  const idatParts = [];
  let idatTotal = 0;
  let hasTrns = false;
  let pos = 8;
  while (pos + 12 <= bytes.byteLength) {
    const len = view.getUint32(pos, false);
    const type = view.getUint32(pos + 4, false);
    const dataStart = pos + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > bytes.byteLength) return null;
    if (type === 0x74524e53) { // tRNS
      hasTrns = true;
    } else if (type === 0x49444154) { // IDAT
      if (len > 0) {
        idatParts.push(bytes.subarray(dataStart, dataEnd));
        idatTotal += len;
      }
    } else if (type === 0x49454e44) { // IEND
      break;
    }
    pos = dataEnd + 4;
  }

  // Opaque grayscale (0) or RGB (2) without tRNS can never be transparent.
  if ((colorType === 0 || colorType === 2) && !hasTrns) return false;
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 4) || !idatTotal) return null;

  const bpp = colorType === 6 ? 4 : 2;
  const stride = width * bpp;
  const rowBytes = stride + 1;
  const expected = height * rowBytes;
  const alphaOff = bpp - 1;
  let prev = new Uint8Array(stride);
  let curr = new Uint8Array(stride);
  let rowsDone = 0;
  let foundOpaque = false;
  let failed = false;

  const inspectRow = (raw, rowStart) => {
    const filterType = raw[rowStart];
    const src = rowStart + 1;
    if (filterType === 0) {
      for (let x = 0; x < stride; x++) curr[x] = raw[src + x];
    } else if (filterType === 1) {
      for (let x = 0; x < bpp; x++) curr[x] = raw[src + x];
      for (let x = bpp; x < stride; x++) curr[x] = (raw[src + x] + curr[x - bpp]) & 255;
    } else if (filterType === 2) {
      for (let x = 0; x < stride; x++) curr[x] = (raw[src + x] + prev[x]) & 255;
    } else if (filterType === 3) {
      for (let x = 0; x < bpp; x++) curr[x] = (raw[src + x] + (prev[x] >>> 1)) & 255;
      for (let x = bpp; x < stride; x++) curr[x] = (raw[src + x] + ((curr[x - bpp] + prev[x]) >>> 1)) & 255;
    } else if (filterType === 4) {
      for (let x = 0; x < bpp; x++) curr[x] = (raw[src + x] + prev[x]) & 255;
      for (let x = bpp; x < stride; x++) {
        const a = curr[x - bpp], b = prev[x], c = prev[x - bpp];
        const p = a + b - c;
        const pa = p >= a ? p - a : a - p;
        const pb = p >= b ? p - b : b - p;
        const pc = p >= c ? p - c : c - p;
        const pr = pa <= pb && pa <= pc ? a : (pb <= pc ? b : c);
        curr[x] = (raw[src + x] + pr) & 255;
      }
    } else {
      failed = true;
      return;
    }
    for (let x = alphaOff; x < stride; x += bpp) {
      if (curr[x] !== 0) {
        foundOpaque = true;
        return;
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
    rowsDone++;
  };

  // Single-shot inflate into a reusable scratch buffer for small IDATs
  // (typical for all-transparent sentinels and small textures).
  if (idatParts.length === 1 && idatTotal <= 4096 && expected <= 262400) {
    if (!pngInflateScratch || pngInflateScratch.byteLength < expected) {
      pngInflateScratch = new Uint8Array(262400);
    }
    let raw;
    try {
      raw = unzlibSync(idatParts[0], { out: pngInflateScratch.subarray(0, expected) });
    } catch {
      return null;
    }
    if (raw.byteLength < expected) return null;
    for (let y = 0; y < height && !foundOpaque && !failed; y++) {
      inspectRow(raw, y * rowBytes);
    }
    if (foundOpaque) return false;
    return failed ? null : true;
  }

  const rowBuf = new Uint8Array(rowBytes);
  let rowPos = 0;
  const decomp = new Unzlib();
  decomp.ondata = (chunk) => {
    if (foundOpaque || failed || !chunk.byteLength) return;
    let off = 0;
    const len = chunk.byteLength;
    while (off < len && rowsDone < height && !foundOpaque && !failed) {
      if (rowPos === 0 && len - off >= rowBytes) {
        inspectRow(chunk, off);
        off += rowBytes;
      } else {
        const take = Math.min(rowBytes - rowPos, len - off);
        rowBuf.set(chunk.subarray(off, off + take), rowPos);
        rowPos += take;
        off += take;
        if (rowPos === rowBytes) {
          rowPos = 0;
          inspectRow(rowBuf, 0);
        }
      }
    }
  };

  try {
    let step = 256;
    for (let p = 0; p < idatParts.length && !foundOpaque && !failed; p++) {
      const part = idatParts[p];
      const isLastPart = p === idatParts.length - 1;
      for (let off = 0; off < part.byteLength && !foundOpaque && !failed; ) {
        const end = Math.min(part.byteLength, off + step);
        const isFinal = isLastPart && end === part.byteLength;
        decomp.push(part.subarray(off, end), isFinal);
        off = end;
        if (step < 32768) step = Math.min(32768, step * 4);
      }
    }
  } catch {
    return null;
  }

  if (foundOpaque) return false;
  if (failed || rowsDone < height) return null;
  return true;
};

const getCachedTransparentSentinelTexture = async (name) => {
  const fileName = name.toLowerCase();
  const version = getEQFileVersion('textures', fileName);
  const writtenMeta = getWrittenTextureMeta?.(version);
  if (typeof writtenMeta?.transparent === 'boolean') return writtenMeta.transparent;
  const alternative = defaultSkinSlot(fileName);
  const fallback = alternative && getEQFileVersion('textures', alternative);
  const cached = transparentSentinelTextureCache.get(version);
  if (cached && cached.fallback === fallback) return cached.promise;
  const unavailable = () => {
    if (transparentSentinelTextureCache.get(version)?.promise === promise) {
      transparentSentinelTextureCache.delete(version);
    }
    return false;
  };
  const promise = getEQFile('textures', fileName)
    .then(async (data) => {
      // Use the same source as GLB hydration when an SK slot is absent.
      if (!data && alternative) {
        data = await getEQFile('textures', alternative);
      }
      if (!data) {
        return unavailable();
      }
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
      if (
        bytes.byteLength < 24 ||
        bytes[0] !== 0x89 ||
        bytes[1] !== 0x50 ||
        bytes[2] !== 0x4e ||
        bytes[3] !== 0x47
      ) {
        return unavailable();
      }
      const view = new DataView(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength
      );
      const width = view.getUint32(16, false);
      const height = view.getUint32(20, false);
      if (width <= 0 || height <= 0) {
        return unavailable();
      }

      const fastResult = checkPngAllTransparentFast(bytes);
      if (fastResult !== null) {
        return fastResult;
      }

      // Character archives use fully transparent PNGs as sentinels for
      // exposed skin. Most classic sentinels are 8x8, but later race
      // archives contain the same marker at 32-256px. Dimensions therefore
      // cannot determine intent: several valid EQ textures (teeth, eyes,
      // and effect details) are also 8x8. Decode every candidate and only
      // classify an image whose complete alpha channel is transparent.
      const blob = new Blob([bytes], { type: 'image/png' });
      let bitmap = null;
      let objectUrl = null;
      try {
        if (typeof createImageBitmap === 'function') {
          bitmap = await createImageBitmap(blob);
        } else if (
          typeof document !== 'undefined' &&
          typeof URL !== 'undefined' &&
          typeof URL.createObjectURL === 'function'
        ) {
          objectUrl = URL.createObjectURL(blob);
          bitmap = await new Promise((resolve, reject) => {
            const image = document.createElement('img');
            image.onload = () => resolve(image);
            image.onerror = () => reject(new Error(`Unable to decode ${fileName}`));
            image.src = objectUrl;
          });
        } else {
          return false;
        }
        const canvas = typeof OffscreenCanvas === 'function'
          ? new OffscreenCanvas(bitmap.width, bitmap.height)
          : Object.assign(document.createElement('canvas'), {
            width : bitmap.width,
            height: bitmap.height,
            });
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) {
          return unavailable();
        }
        context.drawImage(bitmap, 0, 0);
        const pixels = context.getImageData(
          0,
          0,
          bitmap.width,
          bitmap.height
        ).data;
        for (let index = 3; index < pixels.length; index += 4) {
          if (pixels[index] !== 0) {
            return false;
          }
        }
        return true;
      } finally {
        bitmap.close?.();
        if (objectUrl) {
          URL.revokeObjectURL(objectUrl);
        }
      }
    })
    .catch(unavailable);
  transparentSentinelTextureCache.set(version, { promise, fallback });
  return promise;
};

const getSkinFallbackTextureName = async (prefix, textNum) => {
  // Some models have no SK texture for a particular UV slot. In those cases
  // the same slot from appearance 00 is the canonical exposed-skin texture.
  // Keep the slot number stable so we never substitute an incompatible UV
  // layout merely because another SK texture happens to exist.
  for (const candidate of [
    `${prefix}sk${textNum}`,
    `${prefix}00${textNum}`,
  ]) {
    const fileName = `${candidate}.png`;
    if (
      await getCachedTextureExists(fileName) &&
      !(await getCachedTransparentSentinelTexture(fileName))
    ) {
      return candidate;
    }
  }
  return null;
};

const getBodyVariantCoverageTextureName = async (
  prefix,
  textNum,
  maximumStandardTexture
) => {
  if (!BODY_VARIANT_CLOTHING_PREFIX_PATTERN.test(prefix)) {
    return null;
  }
  for (let texture = maximumStandardTexture; texture >= 1; texture--) {
    const candidate = `${prefix}${texture.toString().padStart(2, '0')}${textNum}`;
    const fileName = `${candidate}.png`;
    if (
      await getCachedTextureExists(fileName) &&
      !(await getCachedTransparentSentinelTexture(fileName))
    ) {
      return candidate;
    }
  }
  return null;
};

const getCachedModelExists = async (fileName) => {
  const version = getEQFileVersion('models', fileName);
  if (modelExistsCache.has(version)) return modelExistsCache.get(version);
  const promise = getEQFileExists('models', fileName).catch(() => false);
  modelExistsCache.set(version, promise);
  return promise;
};

const texturePrefixFor = (material) =>
  material?.metadata?.gltf?.extras?.spireTexturePrefix ??
  material?.metadata?.extras?.spireTexturePrefix ?? '';

const isTransparentSentinelMaterial = async (material) => {
  if (!material?.name) {
    return false;
  }
  if (material.metadata?.transparentTextureSentinel === true) {
    return true;
  }
  const isTransparentSentinel = await getCachedTransparentSentinelTexture(
    `${texturePrefixFor(material)}${material.name}.png`
  );
  if (isTransparentSentinel) {
    material.metadata = {
      ...(material.metadata ?? {}),
      transparentTextureSentinel: true,
    };
  }
  return isTransparentSentinel;
};

const suppressTransparentSentinelMaterial = (material) => {
  if (!material || material.metadata?.transparentTextureSentinel !== true) {
    return;
  }
  material.metadata = {
    ...(material.metadata ?? {}),
    transparentTextureSentinel: true,
    transparentTextureSentinelSuppressed: true,
  };
  // Some converted GLBs do not preserve the PNG alpha mode, which makes a
  // fully transparent layer render as opaque white. If no compatible skin
  // texture exists, keep the intentional layer invisible at the material
  // level instead of relying on the imported alpha configuration.
  material.alpha = 0;
  material.disableColorWrite = true;
  material.disableDepthWrite = true;
};

/** @typedef {import('@babylonjs/core/Meshes').Mesh} Mesh */

export class BabylonSpawn {
  /** @type {Spawn} */
  spawn = null;

  /** @type {Mesh} */
  rootNode = null;

  /** @type {TransformNode} */
  transform = null;

  modelName = '';

  /** @type {Mesh} */
  nameplateMesh = null;

  nameplateRequired = false;

  nameplateValidationRepresentative = false;

  /** @type {Node} */
  parentNode = null;

  /** @type {import('@babylonjs/core').AnimationGroup[]} */
  animationGroups = [];

  /** @type {import('@babylonjs/core').InstantiatedEntries | null} */
  instanceContainer = null;

  /**
   * @type {Object.<number, import('@babylonjs/core').AnimationGroup>}
   */
  animationMap = {};

  /** @type {Animatable[]} */
  animatables = [];

  hasAttachedSecondaryHead = false;

  loopedAnimation = AnimationNames.Idle;

  animating = false;
  canAnimate = false;
  animatingIndex = AnimationNames.Idle;
  postInitializeTimer = null;
  disposed = false;
  selectedAnimationPromoted = false;
  selectedAnimationPromotionFailed = false;
  selectedAnimationPromotionPromise = null;
  selectedVisualAnimationName = null;
  neutralIdleCandidateNames = [];
  neutralIdleSelectionPass = true;

  /**
   * @param {object} spawnData
   * @param {Node} parentNode
   * @param {Material} sphereMat
   *
   */
  constructor(spawnEntry, modelName, parentNode, sphereMat) {
    this.modelName = modelName;
    this.spawnEntry = spawnEntry;
    this.metadata = {
      spawn        : this.spawnEntry,
      emissiveColor: spawnEntry.grid?.length
        ? new Color3(0, 1, 1)
        : new Color3(1, 1, 1),
    };
    this.spawn = new Spawn(spawnEntry);
    this.parentNode = parentNode;
    this.sphereMat = sphereMat;
  }

  setLods(value) {
    if (!this.rootNode || !this.instance) {
      return;
    }
    this.rootNode.getLODLevels().forEach((lod) => {
      this.rootNode.removeLODLevel(lod.mesh);
    });
    this.rootNode.addLODLevel(value, this.instance);
  }

  secondaryHelm = (name) => {
    return SECONDARY_HEAD_MODEL_PREFIXES.some((l) => name.startsWith(l));
  };

  shouldAttachSecondaryHead(modelName) {
    return this.secondaryHelm(modelName);
  }

  hasIntegratedHeadMeshes({ skinOnly = false } = {}) {
    return (this.rootNode?.getChildMeshes?.(false) ?? []).some((mesh) =>
      (!skinOnly || this.getMeshMaterialNames(mesh).some((name) =>
        /^[a-z0-9]{3}hesk\d{2}$/i.test(name)
      )) && this.isIntegratedHeadMesh(mesh)
    );
  }

  async getSecondaryHeadContainer(variation) {
    if (this.modelName === 'fis') return null;
    if (this.instanceContainer?.__spireFixedAttachments) return null;
    // A substituted body can itself be a split rig. Only use heads belonging
    // to that body, never the requested race's incompatible skeleton.
    const resolved = String(this.resolvedModelAsset || this.modelName).toLowerCase();
    const model = resolved.startsWith(this.modelName) ? this.modelName : resolved;
    this.headModelName = model;
    const split = this.instanceContainer?.__spireHasSplitMesh;
    const known = split || this.shouldAttachSecondaryHead(model);
    // A freshly converted whole WLD can coexist with an unrelated HE00
    // from an older zone. Keep probing when older files lack this flag.
    if (split === false && !known && variation === '00') return null;
    // A newer integrated HESK body can coexist with stale classic HE files
    // (e.g. KEM/KEF). Numeric HE details on split rigs like CLM are partial.
    if (!split && this.hasIntegratedHeadMeshes({ skinOnly: known })) return null;

    // Some zones request a helm that the local archive doesn't supply.
    // A split rig still needs its default head in that case.
    const controller = window.gameController.SpawnController;
    const skin = Number(this.spawnEntry.texture);
    for (const suffix of new Set([variation, '00'])) {
      const name = `${model}he${suffix}`;
      if (!known && !(await getCachedModelExists(`${name}.glb`))) continue;
      // EQG uses the helm number for the mesh and the body skin for its
      // colors. A dark unicorn still uses HE00 for its mane and horn.
      const container = skin > 0 && this.instanceContainer?.__spireEqgSkinModels?.[skin]
        ? await controller.getCachedAssetContainer('models', `${name}.glb`, skin)
        : await controller.getAssetContainer(name, true);
      if (container) {
        this.secondaryHeadAsset = name;
        return container;
      }
    }
    return null;
  }

  skipTextureSwap(modelName) {
    return ['tri', 'tun', 'els', 'rhi', 'ogs', 'aelobject02'].some((l) =>
      modelName.startsWith(l)
    );
  }

  isInvisibleBoundaryMesh(mesh) {
    if (!mesh) {
      return false;
    }

    if (INVISIBLE_SPAWN_MODELS.has(this.modelName)) {
      return true;
    }

    if (isInvisibleBoundaryMaterial(mesh.material)) {
      return true;
    }

    return mesh.material?.subMaterials?.some?.(isInvisibleBoundaryMaterial) === true;
  }

  hideInvisibleBoundaryMeshes() {
    const meshes = [
      ...(typeof this.rootNode?.getTotalVertices === 'function' ? [this.rootNode] : []),
      ...(this.rootNode?.getChildMeshes?.(false) ?? []),
    ].filter((mesh) => mesh?.name !== 'nameplate' && mesh?.id !== 'textPlane');

    let hiddenCount = 0;
    for (const mesh of meshes) {
      if (this.effectGuide && mesh === this.rootNode && !mesh.getTotalVertices()) continue;
      if (!this.isInvisibleBoundaryMesh(mesh)) {
        continue;
      }

      mesh.metadata = {
        ...mesh.metadata,
        spawn: this.metadata?.spawn ?? this.spawnEntry,
        hiddenBoundary: true,
      };
      mesh.isPickable = false;
      mesh.isVisible = false;
      mesh.visibility = 0;
      mesh.setEnabled?.(false);
      hiddenCount++;
    }

    if (hiddenCount > 0) {
      this.metadata.hiddenBoundaryModel = true;
    }

    return hiddenCount;
  }

  getMaterialTexture(material) {
    return material?.albedoTexture ??
      material?._albedoTexture ??
      material?.diffuseTexture ??
      material?._diffuseTexture ??
      null;
  }

  setMaterialTexture(material, texture) {
    if ('albedoTexture' in material) {
      material.albedoTexture = texture;
    } else if ('diffuseTexture' in material) {
      material.diffuseTexture = texture;
    } else {
      material._albedoTexture = texture;
    }
    material.markAsDirty?.(BABYLON.Material?.TextureDirtyFlag ?? 1);
  }

  applyTextureVFlip(texture) {
    texture.vScale = -Math.abs(texture.vScale || 1);
    texture.vOffset = 1;
  }

  clearTextureVFlip(texture) {
    texture.vScale = Math.abs(texture.vScale || 1);
    texture.vOffset = 0;
  }

  applyHeadTextureOrientation(rootNode, multiMaterial = null) {
    const bindings = this.getMaterialBindings(rootNode, multiMaterial);
    for (const { material } of bindings) {
      if (!isCharacterHeadMaterial(material)) {
        continue;
      }
      const policy = getCharacterHeadOrientationPolicy(material);
      const geometryUvFlipped =
        material.metadata?.gltf?.extras?.spireSkinnedVFlipped === true ||
        material.metadata?.extras?.spireSkinnedVFlipped === true ||
        material.metadata?.spireSkinnedVFlipped === true;
      const desiredEffectiveVFlip =
        policy.geometryUvFlipped !== policy.runtimeTextureVFlipped;
      const needsRuntimeTextureVFlip =
        geometryUvFlipped !== desiredEffectiveVFlip;
      const texture = this.getMaterialTexture(material);
      if (!texture) continue;
      const { vScale, vOffset } = texture;
      if (needsRuntimeTextureVFlip) {
        this.applyTextureVFlip(texture);
      } else {
        this.clearTextureVFlip(texture);
      }
      // A crowd shares these materials. Most are already oriented.
      if (texture.vScale !== vScale || texture.vOffset !== vOffset) {
        material.markAsDirty?.(BABYLON.Material?.TextureDirtyFlag ?? 1);
      }
    }
  }

  applyMaterialRenderSettings(rootNode, multiMaterial = null) {
    if (!DOUBLE_SIDED_SPAWN_MODELS.has(this.modelName)) {
      return;
    }

    const bindings = this.getMaterialBindings(rootNode, multiMaterial);
    for (const { material } of bindings) {
      if (!material) {
        continue;
      }
      material.backFaceCulling = false;
      if ('twoSidedLighting' in material) {
        material.twoSidedLighting = true;
      }
    }
  }

  getMaterialBindings(rootNode, multiMaterial = null) {
    const bindings = [];
    const addMaterial = (material, assign) => {
      if (!material) {
        return;
      }
      bindings.push({ assign, material });
    };

    if (multiMaterial?.subMaterials) {
      multiMaterial.subMaterials.forEach((material, index) => {
        addMaterial(material, (replacement) => {
          multiMaterial.subMaterials[index] = replacement;
        });
      });
      return bindings;
    }

    const meshes = [
      ...(typeof rootNode?.getTotalVertices === 'function' ? [rootNode] : []),
      ...(rootNode?.getChildMeshes?.(false) ?? []),
    ].filter((mesh) => mesh?.name !== 'nameplate' && mesh?.id !== 'textPlane');

    for (const mesh of meshes) {
      if (mesh.material?.subMaterials) {
        mesh.material.subMaterials.forEach((material, index) => {
          addMaterial(material, (replacement) => {
            mesh.material.subMaterials[index] = replacement;
          });
        });
        continue;
      }
      addMaterial(mesh.material, (replacement) => {
        mesh.material = replacement;
      });
    }

    return bindings;
  }

  async createAppearanceMaterial({
    scene, material, sourceTexture, newFullName, headSourceName, pendingMaterialKey,
  }) {
    const textureData = await getAppearanceTextureData(`${newFullName}.png`);
    if (!textureData?.byteLength || scene.isDisposed) {
      return null;
    }
    return configureNewMaterial(scene, () => this.cloneAppearanceMaterial({
      scene, material, sourceTexture, newFullName, headSourceName, pendingMaterialKey, textureData,
    }));
  }

  cloneAppearanceMaterial({
    scene, material, sourceTexture, newFullName, headSourceName, pendingMaterialKey, textureData,
  }) {
    const MaterialClass = typeof PBRMaterial === 'function' ? PBRMaterial : StandardMaterial;
    const newMat = material.clone?.(newFullName) ?? new MaterialClass(newFullName, scene);
    newMat.name = newFullName.slice(texturePrefixFor(material).length);
    if ('metallic' in newMat) {
      newMat.metallic = 0;
    }
    if ('roughness' in newMat) {
      newMat.roughness = 1;
    }
    newMat.metadata = material.metadata
      ? { ...material.metadata }
      : null;
    if (newMat.metadata) {
      delete newMat.metadata.transparentTextureSentinel;
      delete newMat.metadata.transparentTextureSentinelSuppressed;
    }
    if (headSourceName) {
      newMat.metadata = {
        ...newMat.metadata,
        spireHeadSourceName: headSourceName,
        spireHeadSourceId  : material.metadata?.spireHeadSourceId ?? material.uniqueId,
        spireHeadSwapKey   : pendingMaterialKey,
      };
    }
    if (isSecondaryHeadMaterial(material)) {
      markSecondaryHeadMaterial(newMat);
    }
    newMat.metadata = { ...newMat.metadata, spireAppearanceTexturePending: true, spireAppearanceTextureDecodeFailed: false };
    const clonedTexture = this.getMaterialTexture(newMat);
    const newTexture = startAppearanceTextureDecode({
      name         : newFullName,
      scene,
      sourceTexture,
      textureData,
      material     : newMat,
      assignTexture: (targetMaterial, targetTexture) =>
        this.setMaterialTexture(targetMaterial, targetTexture),
    });
    // Babylon clones the original diffuse texture along with the material.
    // Release only that private copy once no material slot uses it.
    if (clonedTexture && clonedTexture !== sourceTexture &&
        newMat.hasTexture?.(clonedTexture) === false) {
      clonedTexture.dispose();
    }
    if (!newTexture) {
      newMat.dispose?.();
      return null;
    }
    return newMat;
  }

  async applyTextureSwaps(rootNode, multiMaterial = null) {
    const texture = Number(this.spawnEntry.texture ?? 0);
    this.appearanceTextureDecodeFailureCount = 0;
    this.appearanceTextureDecodeFailures = [];
    this.bodyVariantTextureFallbackApplied = false;
    this.bodyVariantTextureFallbackAppliedCount = 0;
    this.bodyVariantTextureFallbackAvailableCount = 0;
    this.bodyVariantTextureCoverageRequiredCount = 0;
    this.bodyVariantTextureCoverageAppliedCount = 0;
    const canSwapBodyTexture =
      !this.skipTextureSwap(this.modelName);
    const rawFace = Math.trunc(Number(this.spawnEntry.face ?? 0));
    const face = Number.isFinite(rawFace) && rawFace >= 0 && rawFace <= 9
      ? rawFace
      : 0;
    const helmTexture = this.secondaryHeadAsset?.endsWith('he00')
      ? 0
      : Math.max(0, Math.trunc(Number(this.spawnEntry.helmtexture ?? 0)));
    const bindings = this.getMaterialBindings(rootNode, multiMaterial);

    // Warm sentinel and primary candidate existence/transparency lookups in
    // parallel so OPFS reads overlap instead of stalling sequentially per slot.
    // Reuse each pre-warmed source sentinel result directly so a transient read
    // failure is observed once instead of retried inside the same apply() call.
    const prewarm = [];
    const prewarmedSourceSentinel = new Map();
    for (const { material } of bindings) {
      const sourceTexture = this.getMaterialTexture(material);
      if (!sourceTexture || !material?.name) continue;
      if (!prewarmedSourceSentinel.has(material)) {
        const check = isTransparentSentinelMaterial(material);
        prewarmedSourceSentinel.set(material, check);
        prewarm.push(check);
      }
      const isHead = HEAD_MATERIAL_PATTERN.test(material.name);
      if (!isHead && !isCharacterAppearanceMaterialName(material.name)) continue;
      const texturePrefix = texturePrefixFor(material);
      const prefix = texturePrefix + material.name.slice(0, material.name.length - 4);
      const suffix = material.name.slice(material.name.length - 4);
      const textVer = suffix.slice(0, 2);
      const textNum = suffix.slice(2, 4);
      if (isHead) {
        if (this.hasAttachedSecondaryHead && !isSecondaryHeadMaterial(material)) continue;
        const cands = [];
        if (/^golhe\d{4}$/i.test(material.name) && /^(?:gol|gom)$/.test(this.modelName)) {
          cands.push(`${prefix}${String(helmTexture || texture).padStart(2, '0')}${textNum}`);
        } else if (texturePrefix === 'classic_') {
          cands.push(`${prefix}${textVer}${face}${textNum.slice(-1)}`);
        } else if (helmTexture > 0) {
          cands.push(`${prefix}${helmTexture.toString().padStart(2, '0')}${textNum}`);
        } else {
          cands.push(`${prefix}sk${face}${textNum.slice(-1)}`, `${prefix}sk${textNum}`);
          if (face > 0) cands.push(`${prefix}${face.toString().padStart(2, '0')}${textNum}`);
        }
        for (const c of new Set(cands)) {
          prewarm.push(getCachedTextureExists(`${c}.png`).then(ok => ok && getCachedTransparentSentinelTexture(`${c}.png`)));
        }
      } else if (canSwapBodyTexture) {
        const isVariationTexture = texture >= 10;
        const useBodyVariantTextureFallback = isVariationTexture && this.bodyVariantFallback === true;
        if (!isVariationTexture || useBodyVariantTextureFallback || /^clk/i.test(material.name)) {
          let text = useBodyVariantTextureFallback ? texture : isVariationTexture ? texture - 10 : texture;
          if (/^clk/i.test(material.name)) text += 4;
          const thisText = text.toString().padStart(2, '0');
          if (thisText !== textVer) {
            const candidate = `${prefix}${thisText}${textNum}.png`;
            prewarm.push(getCachedTextureExists(candidate).then(ok => ok && getCachedTransparentSentinelTexture(candidate)));
          }
        }
      }
    }
    if (prewarm.length) await Promise.all(prewarm);

    for (const { assign, material } of bindings) {
      const sourceTexture = this.getMaterialTexture(material);
      if (!sourceTexture || !material?.name) {
        continue;
      }
      // Mark unresolved sentinels as well as successfully substituted ones so
      // the validation campaign reports a real placeholder instead of merely
      // flagging every legitimate tiny EQ texture.
      const sourceIsTransparentSentinel = prewarmedSourceSentinel.has(material)
        ? await prewarmedSourceSentinel.get(material)
        : await isTransparentSentinelMaterial(material);

      const isHead = HEAD_MATERIAL_PATTERN.test(material.name);
      if (!isHead && !isCharacterAppearanceMaterialName(material.name)) {
        // Race ids can resolve to static props (ships, launches, beds, etc.).
        // Their material names do not use the character appearance suffix
        // convention, so preserve the imported texture verbatim.
        if (sourceIsTransparentSentinel) {
          suppressTransparentSentinelMaterial(material);
        }
        continue;
      }
      const texturePrefix = texturePrefixFor(material);
      const prefix = texturePrefix + material.name.slice(0, material.name.length - 4);
      const suffix = material.name.slice(material.name.length - 4);
      const textVer = suffix.slice(0, 2);
      const textNum = suffix.slice(2, 4);
      let newFullName = null;
      let bodyVariantTextureCandidate = null;
      let bodyVariantCoverageCandidate = null;
      const recordBodyVariantAssignment = (assignedName) => {
        const normalized = `${assignedName ?? ''}`.toLowerCase();
        if (
          bodyVariantTextureCandidate &&
          normalized === bodyVariantTextureCandidate.toLowerCase()
        ) {
          this.bodyVariantTextureFallbackAppliedCount++;
        }
        if (
          bodyVariantCoverageCandidate &&
          normalized === bodyVariantCoverageCandidate.toLowerCase()
        ) {
          this.bodyVariantTextureCoverageAppliedCount++;
        }
      };

      if (isHead) {
        if (
          this.hasAttachedSecondaryHead &&
          !isSecondaryHeadMaterial(material)
        ) {
          continue;
        }

        const headTextureCandidates = [];
        if (/^golhe\d{4}$/i.test(material.name) && /^(?:gol|gom)$/.test(this.modelName)) {
          // Golem heads and bodies are cut from the same stone texture set.
          const stone = helmTexture || texture;
          headTextureCandidates.push(`${prefix}${String(stone).padStart(2, '0')}${textNum}`);
        } else if (texturePrefix === 'classic_') {
          // Classic split heads use e.g. HUMHE0041 for face four, slot one.
          headTextureCandidates.push(`${prefix}${textVer}${face}${textNum.slice(-1)}`);
        } else if (helmTexture > 0) {
          headTextureCandidates.push(
            `${prefix}${helmTexture.toString().padStart(2, '0')}${textNum}`
          );
        } else {
          const faceTextureSuffix = `${face}${textNum.slice(-1)}`;
          headTextureCandidates.push(
            `${prefix}sk${faceTextureSuffix}`,
            `${prefix}sk${textNum}`
          );
          if (face > 0) {
            headTextureCandidates.push(
              `${prefix}${face.toString().padStart(2, '0')}${textNum}`
            );
          }
        }

        for (const candidate of new Set(headTextureCandidates)) {
          if (!(await getCachedTextureExists(`${candidate}.png`))) {
            continue;
          }
          if (await getCachedTransparentSentinelTexture(`${candidate}.png`)) {
            const skinMaterialName = await getSkinFallbackTextureName(
              prefix,
              textNum
            );
            if (skinMaterialName) {
              newFullName = skinMaterialName;
              break;
            }
            continue;
          }
          newFullName = candidate;
          break;
        }
      } else {
        const usesSkinMaterial = textVer.toLowerCase() === 'sk';
        if (!canSwapBodyTexture) {
          // Models in the texture-swap exclusion list retain their native SK
          // materials. Restore those materials when a reusable audit instance
          // previously applied a numeric appearance.
          if (usesSkinMaterial) {
            if (sourceIsTransparentSentinel) {
              suppressTransparentSentinelMaterial(material);
            }
            continue;
          }
          const skinMaterialName = `${prefix}sk${textNum}`;
          const skinMaterialExists = await getCachedTextureExists(
            `${skinMaterialName}.png`
          );
          const skinMaterialIsTransparent = skinMaterialExists &&
            await getCachedTransparentSentinelTexture(`${skinMaterialName}.png`);
          if (skinMaterialExists && !skinMaterialIsTransparent) {
            newFullName = skinMaterialName;
          } else {
            // Non-character and texture-swap-excluded models can contain
            // intentionally transparent decorative layers whose names do not
            // follow the four-character appearance suffix convention. Leaving
            // those layers active makes converted GLBs render opaque white.
            if (sourceIsTransparentSentinel) {
              suppressTransparentSentinelMaterial(material);
            }
            continue;
          }
        } else {
          const isVariationTexture = texture >= 10;
          const useBodyVariantTextureFallback =
            isVariationTexture && this.bodyVariantFallback === true;
          const maximumStandardTexture = Math.max(
            1,
            Math.min(
              9,
              Number(raceModelMetadata[this.modelName]?.maxTexture ?? 4)
            )
          );
          let text = useBodyVariantTextureFallback
            ? texture
            : isVariationTexture
              ? texture - 10
              : texture;
          if (/^clk/i.test(material.name)) {
            text += 4;
          } else if (isVariationTexture && !useBodyVariantTextureFallback) {
            continue;
          }
          const thisText = text.toString().padStart(2, '0');
          if (thisText === textVer) {
            // A model may ship with its requested numeric appearance already
            // assigned. Do not bypass sentinel resolution merely because no
            // material-name swap is otherwise required.
            if (!sourceIsTransparentSentinel) {
              continue;
            }
            newFullName = await getSkinFallbackTextureName(prefix, textNum);
            if (!newFullName) {
              suppressTransparentSentinelMaterial(material);
              continue;
            }
          } else {
            newFullName = `${prefix}${thisText}${textNum}`;
            if (!(await getCachedTextureExists(`${newFullName}.png`))) {
              // A numeric appearance is optional per UV slot. Do not attempt
              // to decode a filename the archive never supplied; retain the
              // imported native material unless the high-numbered body-model
              // fallback can prove a compatible standard clothing texture.
              newFullName = null;
              if (
                useBodyVariantTextureFallback &&
                BODY_VARIANT_CLOTHING_PREFIX_PATTERN.test(prefix)
              ) {
                this.bodyVariantTextureCoverageRequiredCount++;
                bodyVariantCoverageCandidate =
                  await getBodyVariantCoverageTextureName(
                    prefix,
                    textNum,
                    maximumStandardTexture
                  );
                // A high-numbered appearance may omit a numeric clothing
                // variant while the imported native SK material is already a
                // complete, non-transparent texture. Count that real source
                // material as deterministic coverage instead of replacing it
                // with white or reporting a false unresolved fallback. A
                // transparent sentinel remains unresolved and still fails QA.
                if (
                  !bodyVariantCoverageCandidate &&
                  !sourceIsTransparentSentinel
                ) {
                  bodyVariantCoverageCandidate = material.name;
                }
                newFullName = bodyVariantCoverageCandidate;
              }
              if (!newFullName) {
                if (sourceIsTransparentSentinel) {
                  suppressTransparentSentinelMaterial(material);
                }
                continue;
              }
            } else if (
              useBodyVariantTextureFallback &&
              !(await getCachedTransparentSentinelTexture(`${newFullName}.png`))
            ) {
              bodyVariantTextureCandidate = newFullName;
              this.bodyVariantTextureFallbackAvailableCount++;
            }
            if (
              newFullName &&
              await getCachedTransparentSentinelTexture(`${newFullName}.png`)
            ) {
              newFullName = await getSkinFallbackTextureName(prefix, textNum);
              if (!newFullName) {
                // Preserve the currently assigned material instead of
                // replacing it with an unresolved transparent placeholder.
                if (sourceIsTransparentSentinel) {
                  suppressTransparentSentinelMaterial(material);
                }
                continue;
              }
            }
          }
        }
      }

      if (!newFullName || newFullName === texturePrefix + material.name) {
        recordBodyVariantAssignment(newFullName);
        if (sourceIsTransparentSentinel) {
          suppressTransparentSentinelMaterial(material);
        }
        continue;
      }

      const scene = rootNode.getScene();
      const pendingAppearanceMaterials = getPendingAppearanceMaterials(scene);
      // Only HE swaps use the head cache. The broader UV metadata also
      // covers FA slots, which can be forearm armor on player models.
      const headSourceName = isHead
        ? material.metadata?.spireHeadSourceName ?? material.name
        : null;
      // A face bitmap may be shared by integrated and separate heads with
      // opposite UV layouts. Reuse only a swap from the same source material.
      const pendingMaterialKey = headSourceName
        ? `${newFullName.toLowerCase()}:${material.metadata?.spireHeadSourceId ?? material.uniqueId}`
        : newFullName.toLowerCase();
      const pendingMaterialPromise = pendingAppearanceMaterials.get(
        pendingMaterialKey
      );
      if (pendingMaterialPromise) {
        const pendingMaterial = await pendingMaterialPromise;
        if (pendingMaterial) {
          if (isSecondaryHeadMaterial(material)) {
            markSecondaryHeadMaterial(pendingMaterial);
          }
          assign(pendingMaterial);
          recordBodyVariantAssignment(pendingMaterial.name);
        } else if (sourceIsTransparentSentinel) {
          suppressTransparentSentinelMaterial(material);
        }
        if (!pendingMaterial) {
          this.appearanceTextureDecodeFailureCount++;
          this.appearanceTextureDecodeFailures.push(newFullName);
        }
        continue;
      }

      let existing = scene.materials.find((entry) =>
        texturePrefixFor(entry) + entry.name === newFullName &&
        (!headSourceName || entry.metadata?.spireHeadSwapKey === pendingMaterialKey)
      );
      // On a cache miss, do not yield until the creation promise is registered.
      // Otherwise every concurrent spawn of this model clones the same material.
      if (
        existing &&
        !isHead &&
        canSwapBodyTexture &&
        (await isTransparentSentinelMaterial(existing))
      ) {
        // Player-race archives include transparent numeric
        // materials to mean "show the native skin for this body slot". These
        // materials are present in the GLB, so merely checking for a matching
        // material name incorrectly selects the transparent sentinel and
        // Babylon renders the body section white. Resolve it to the matching
        // SK material before assigning the swap.
        const skinMaterialName = await getSkinFallbackTextureName(
          prefix,
          textNum
        );
        const skinMaterial = skinMaterialName && scene.materials.find(
          (entry) => entry.name.toLowerCase() === skinMaterialName.toLowerCase()
        );
        if (
          !skinMaterial ||
          (await isTransparentSentinelMaterial(skinMaterial))
        ) {
          // Never assign a transparent sentinel when the archive has no safe
          // same-UV fallback. Retaining the current material is deterministic
          // and avoids Babylon's opaque-white rendering of transparent RGB.
          if (sourceIsTransparentSentinel) {
            suppressTransparentSentinelMaterial(material);
          }
          continue;
        }
        newFullName = skinMaterial.name;
        existing = skinMaterial;
      }
      if (existing) {
        if (isSecondaryHeadMaterial(material)) {
          markSecondaryHeadMaterial(existing);
        }
        assign(existing);
        recordBodyVariantAssignment(existing.name);
        continue;
      }

      const materialCreationPromise = this.createAppearanceMaterial({
        scene, material, sourceTexture, newFullName, headSourceName, pendingMaterialKey,
      });
      pendingAppearanceMaterials.set(
        pendingMaterialKey,
        materialCreationPromise
      );
      let newMat = null;
      try {
        newMat = await materialCreationPromise;
      } finally {
        if (
          pendingAppearanceMaterials.get(pendingMaterialKey) ===
          materialCreationPromise
        ) {
          pendingAppearanceMaterials.delete(pendingMaterialKey);
        }
      }
      if (!newMat) {
        // Retain a known-good source (or suppress an intentional transparent
        // sentinel) if material construction fails before Babylon can begin
        // its asynchronous decode.
        if (sourceIsTransparentSentinel) {
          suppressTransparentSentinelMaterial(material);
        }
        this.appearanceTextureDecodeFailureCount++;
        this.appearanceTextureDecodeFailures.push(newFullName);
        continue;
      }
      assign(newMat);
      recordBodyVariantAssignment(newMat.name);
    }

    const bodyVariantResolvedAssignmentCount =
      this.bodyVariantTextureFallbackAppliedCount +
      this.bodyVariantTextureCoverageAppliedCount;
    this.bodyVariantTextureFallbackApplied =
      this.bodyVariantFallback === true &&
      bodyVariantResolvedAssignmentCount > 0 &&
      this.bodyVariantTextureFallbackAppliedCount ===
        this.bodyVariantTextureFallbackAvailableCount &&
      this.bodyVariantTextureCoverageAppliedCount ===
        this.bodyVariantTextureCoverageRequiredCount;
    this.applyHeadTextureOrientation(rootNode, multiMaterial);
  }

  getModelTopWorldY() {
    let maximumY = Number.NEGATIVE_INFINITY;
    for (const mesh of this.getVisibleModelMeshes()) {
      try {
        mesh.computeWorldMatrix?.(true);
        mesh.refreshBoundingInfo?.(true, true);
        const meshMaximumY =
          mesh.getBoundingInfo?.()?.boundingBox?.maximumWorld?.y;
        if (isUsableWorldY(meshMaximumY)) {
          maximumY = Math.max(maximumY, meshMaximumY);
        }
      } catch (_error) {}
    }
    return Number.isFinite(maximumY) ? maximumY : null;
  }

  getRootLocalYFromWorldY(worldY) {
    if (!this.rootNode || !isUsableWorldY(worldY)) {
      return null;
    }

    try {
      this.rootNode.computeWorldMatrix?.(true);
      const rootWorldPosition = this.rootNode.getAbsolutePosition?.();
      const inverseWorldMatrix = this.rootNode.getWorldMatrix?.()?.clone?.();
      inverseWorldMatrix?.invert?.();
      if (!rootWorldPosition || !inverseWorldMatrix) {
        return null;
      }

      const localPoint = Vector3.TransformCoordinates(
        new Vector3(rootWorldPosition.x, worldY, rootWorldPosition.z),
        inverseWorldMatrix
      );
      return isUsableWorldY(localPoint?.y) ? localPoint.y : null;
    } catch (_error) {
      return null;
    }
  }

  getModelTopLocalY() {
    const topWorldY = this.getModelTopWorldY();
    const topLocalY = this.getRootLocalYFromWorldY(topWorldY);
    if (Number.isFinite(topLocalY)) {
      return topLocalY;
    }

    return this.getLocalVerticalBounds().maximumY;
  }

  getNameplateOffsetY(planeHeight = 0) {
    // Before the first rendered frame, the packed bind pose can be only
    // waist high. Keep labels clear of the entire idle, including clones
    // at different scales that share the same animation measurements.
    const clipTop = this.getActiveAnimationBounds()?.topY;
    // Small breathing and head motions can peak between sampled frames.
    const maximumY = Number.isFinite(clipTop) ? clipTop + 0.05 : this.getModelTopLocalY();
    const scaleY = Math.abs(Number(this.rootNode?.scaling?.y ?? 1)) || 1;
    const halfPlaneHeight = Math.max(0, Number(planeHeight) || 0) / 2;
    return Number.isFinite(maximumY)
      ? maximumY + NAMEPLATE_HEAD_CLEARANCE / scaleY + halfPlaneHeight
      : 2.5 + halfPlaneHeight;
  }

  isNameplateEligible() {
    return !INVISIBLE_SPAWN_MODELS.has(this.modelName);
  }

  updateNameplatePosition() {
    if (!this.nameplateMesh) {
      return;
    }

    const plane = this.nameplateMesh;
    plane.metadata.baseY = this.getNameplateOffsetY(plane.metadata.planeHeight);
    zoomNameplate(plane, plane.scaling.y);
  }

  inspectNameplate() {
    const expectedLines = this.getNameplateLines();
    const plane = this.nameplateMesh;
    const material = plane?.material;
    const texture =
      material?.diffuseTexture ??
      material?._diffuseTexture ??
      material?.emissiveTexture ??
      material?._emissiveTexture;
    const planeHeight = Number(plane?.metadata?.planeHeight ?? 0) * (plane?.scaling.y ?? 1);
    const bodyTopLocalY = this.getModelTopLocalY();
    const placement = evaluateNameplatePlacement({
      bodyTopLocalY,
      nameplateCenterLocalY: plane?.position?.y,
      planeHeight,
      rootScaleY: this.rootNode?.scaling?.y,
      requiredWorldClearance: NAMEPLATE_HEAD_CLEARANCE,
    });
    const textureSize = texture?.getSize?.() ?? {};
    const renderedLines = Array.isArray(plane?.metadata?.textLines)
      ? plane.metadata.textLines
      : [];
    const textMatches =
      renderedLines.length === expectedLines.length &&
      renderedLines.every((line, index) => line === expectedLines[index]);
    const centered =
      Math.abs(Number(plane?.position?.x ?? Infinity)) <= 0.001 &&
      Math.abs(Number(plane?.position?.z ?? Infinity)) <= 0.001;
    const present = !!plane && !plane.isDisposed?.();
    const visible =
      present &&
      plane.isVisible !== false &&
      plane.visibility !== 0 &&
      plane.isEnabled?.() !== false;
    const textured =
      !!texture &&
      texture.isReady?.() !== false &&
      Number(textureSize.width ?? 0) > 1 &&
      Number(textureSize.height ?? 0) > 1;
    const attached = plane?.parent === this.rootNode;
    const billboarded = Number(plane?.billboardMode ?? 0) !== 0;

    return {
      required: this.nameplateRequired === true,
      validationRepresentative:
        this.nameplateValidationRepresentative === true,
      present,
      visible,
      textured,
      attached,
      centered,
      billboarded,
      textMatches,
      expectedLines,
      renderedLines,
      textureWidth: Number(textureSize.width ?? 0),
      textureHeight: Number(textureSize.height ?? 0),
      placement,
      pass:
        present &&
        visible &&
        textured &&
        attached &&
        centered &&
        billboarded &&
        textMatches &&
        placement.pass,
    };
  }

  getNameplateLines() {
    const entries = Array.isArray(this.spawnEntry.spawnentries)
      ? this.spawnEntry.spawnentries
      : [];
    const entry = spawnPreviewEntry(entries, this.spawnEntry.npcTypeId);
    if (!entry?.npc_type) {
      return ['No Associated Spawns'];
    }

    return [cleanNameplateName(entry.npc_type.name) || 'Unknown NPC'];
  }

  getVisibleModelMeshes() {
    const meshes = [
      ...(typeof this.rootNode?.getTotalVertices === 'function' ? [this.rootNode] : []),
      ...(this.rootNode?.getChildMeshes?.(false) ?? []),
    ];

    return meshes.filter((mesh) =>
      mesh?.name !== 'nameplate' &&
      mesh?.id !== 'textPlane' &&
      mesh?.metadata?.nameplate !== true &&
      mesh?.metadata?.hiddenBoundary !== true &&
      mesh?.isVisible !== false &&
      mesh?.visibility !== 0 &&
      mesh?.isEnabled?.() !== false &&
      typeof mesh.getTotalVertices === 'function' &&
      mesh.getTotalVertices() > 0
    );
  }

  getMeshMaterialNames(mesh) {
    const names = [];
    const addName = (material) => {
      if (material?.name) {
        names.push(material.name);
      }
    };

    addName(mesh?.material);
    mesh?.material?.subMaterials?.forEach?.(addName);
    if (mesh?.name) {
      names.push(mesh.name);
    }
    return names;
  }

  isFootMesh(mesh) {
    // In flight the wingtips can travel well below the feet. Use the
    // lowest part of the entire cycle as the anchor for airborne actors.
    if (this.spawnEntry.__spireSpawnId > 0 && !this.shouldSnapToZoneGround()) return false;
    return this.getMeshMaterialNames(mesh).some((name) =>
      FOOT_MATERIAL_PATTERN.test(name)
    );
  }

  getGroundReferenceMeshes() {
    const meshes = this.getVisibleModelMeshes();
    const footMeshes = meshes.filter((mesh) => this.isFootMesh(mesh));
    return footMeshes.length > 0 ? footMeshes : meshes;
  }

  getGroundReferenceWorldY() {
    let minimumY = Number.POSITIVE_INFINITY;
    for (const mesh of this.getGroundReferenceMeshes()) {
      try {
        mesh.computeWorldMatrix?.(true);
        mesh.refreshBoundingInfo?.(true, true);
        const meshMinimumY =
          mesh.getBoundingInfo?.()?.boundingBox?.minimumWorld?.y;
        if (isUsableWorldY(meshMinimumY)) {
          minimumY = Math.min(minimumY, meshMinimumY);
        }
      } catch (_error) {}
    }
    return Number.isFinite(minimumY) ? minimumY : null;
  }

  getActiveAnimationBounds() {
    const safety = this.animationBoundsSafety;
    return safety?.pass && this.animationGroups.some((group) =>
      group.name === safety.clip && (group.isPlaying || group === this.suspendedIdle))
      ? safety
      : null;
  }

  getAnimationGroundY() {
    const groundY = this.getActiveAnimationBounds()?.groundY;
    return Number.isFinite(groundY)
      ? this.rootNode.position.y + groundY * this.rootNode.scaling.y
      : null;
  }

  getLocalVerticalBounds() {
    const visibleMeshes = this.getVisibleModelMeshes();
    const groundMeshes = this.getGroundReferenceMeshes();
    let minimumY = Number.POSITIVE_INFINITY;
    let maximumY = Number.NEGATIVE_INFINITY;

    for (const mesh of groundMeshes) {
      try {
        mesh.computeWorldMatrix?.(true);
        mesh.refreshBoundingInfo?.(true, true);
        const meshMinimumY = mesh.getBoundingInfo?.()?.boundingBox?.minimum?.y;
        if (isUsableWorldY(meshMinimumY)) {
          minimumY = Math.min(minimumY, meshMinimumY);
        }
      } catch (_error) {}
    }

    for (const mesh of visibleMeshes) {
      try {
        mesh.computeWorldMatrix?.(true);
        mesh.refreshBoundingInfo?.(true, true);
        const meshMaximumY = mesh.getBoundingInfo?.()?.boundingBox?.maximum?.y;
        if (isUsableWorldY(meshMaximumY)) {
          maximumY = Math.max(maximumY, meshMaximumY);
        }
      } catch (_error) {}
    }

    return {
      minimumY: Number.isFinite(minimumY) ? minimumY : null,
      maximumY: Number.isFinite(maximumY) ? maximumY : null,
    };
  }

  getAnimationBaseName(animationGroup) {
    return `${animationGroup?.name ?? ''}`.replace(/^Clone of /, '');
  }

  isPoseAnimation(animationGroup) {
    return POSE_ANIMATION_PATTERN.test(`${animationGroup?.name ?? ''}`);
  }

  getPlayableAnimationGroups() {
    return this.animationGroups.filter(
      (animationGroup) =>
        !this.isPoseAnimation(animationGroup) &&
        animationGroup?.targetedAnimations?.length > 0
    );
  }

  getPreferredVisualAnimationGroup() {
    if (this.nativePoseOnly) {
      return null;
    }
    if (this.restingPose) return this.restingPose;
    return selectPreferredVisualAnimationGroup(this.animationGroups);
  }

  recordVisualAnimationSelection(animationGroup) {
    const poseGroup = this.animationGroups.find((group) =>
      this.isPoseAnimation(group)
    ) ?? null;
    this.neutralIdleCandidateNames = this.getPlayableAnimationGroups()
      .filter((group) => isNeutralIdleAnimationName(group?.name))
      .filter((group) =>
        inspectAnimationGroupVitality(group, poseGroup).dynamicTargetCount > 0
      )
      .map((group) => group.name);
    this.selectedVisualAnimationName = animationGroup?.name ?? null;
    this.neutralIdleSelectionPass =
      this.neutralIdleCandidateNames.length === 0 ||
      isNeutralIdleAnimationName(this.selectedVisualAnimationName);
  }

  isDynamicVisualAnimationGroup(animationGroup) {
    if (!animationGroup) {
      return false;
    }
    const poseGroup = this.animationGroups.find((group) =>
      this.isPoseAnimation(group)
    ) ?? null;
    return inspectAnimationGroupVitality(
      animationGroup,
      poseGroup
    ).dynamicTargetCount > 0;
  }

  synchronizeSkeletonPose({ refreshBounds = true } = {}) {
    if (!this.rootNode) {
      return;
    }
    const nodes = [
      this.rootNode,
      ...(this.rootNode.getDescendants?.(false) ?? []),
    ];
    for (const node of nodes) {
      node.computeWorldMatrix?.(true);
    }
    const skeletons = new Set([
      ...(this.instanceContainer?.skeletons ?? []),
      ...nodes.map((node) => node?.skeleton).filter(Boolean),
    ]);
    for (const skeleton of skeletons) {
      skeleton.prepare?.(true);
    }
    if (refreshBounds) {
      for (const node of nodes) node.refreshBoundingInfo?.(true, true);
    }
  }

  getVisualBounds(samplers) {
    if (!this.rootNode) {
      return null;
    }
    const meshes = [
      ...(typeof this.rootNode.getTotalVertices === 'function'
        ? [this.rootNode]
        : []),
      ...(this.rootNode.getChildMeshes?.(false) ?? []),
    ].filter(
      (mesh) =>
        mesh?.name !== 'nameplate' &&
        mesh?.id !== 'textPlane' &&
        mesh?.metadata?.hiddenBoundary !== true &&
        mesh?.isVisible !== false &&
        mesh?.visibility !== 0 &&
        (typeof mesh?.getTotalVertices !== 'function' ||
          mesh.getTotalVertices() > 0)
    );

    const minimum = { x: Infinity, y: Infinity, z: Infinity };
    const maximum = { x: -Infinity, y: -Infinity, z: -Infinity };
    let footY = Infinity;
    for (const mesh of meshes) {
      try {
        mesh.computeWorldMatrix?.(true);
        if (samplers && !samplers.has(mesh)) samplers.set(mesh, createPoseBoundsSampler(mesh));
        let box = samplers?.get(mesh)?.();
        if (!box) {
          mesh.refreshBoundingInfo?.(true, true);
          box = mesh.getBoundingInfo?.()?.boundingBox;
        }
        const minimumWorld = box?.minimumWorld;
        const maximumWorld = box?.maximumWorld;
        if (!minimumWorld || !maximumWorld) {
          continue;
        }
        if (this.isFootMesh(mesh)) footY = Math.min(footY, minimumWorld.y);
        for (const axis of ['x', 'y', 'z']) {
          minimum[axis] = Math.min(minimum[axis], Number(minimumWorld[axis]));
          maximum[axis] = Math.max(maximum[axis], Number(maximumWorld[axis]));
        }
      } catch (_error) {}
    }
    if (![...Object.values(minimum), ...Object.values(maximum)].every(Number.isFinite)) {
      return null;
    }
    return {
      minimum,
      maximum,
      groundY: Number.isFinite(footY) ? footY : minimum.y,
      width : maximum.x - minimum.x,
      height: maximum.y - minimum.y,
      depth : maximum.z - minimum.z,
    };
  }

  getVisualMaxDimension() {
    const bounds = this.getVisualBounds();
    return bounds
      ? Math.max(bounds.width, bounds.height, bounds.depth)
      : null;
  }

  captureAnimationTargetValues(animationGroups = this.animationGroups) {
    const owners = new Map();
    for (const group of animationGroups ?? []) {
      for (const targetedAnimation of group?.targetedAnimations ?? []) {
        const path = targetedAnimation?.animation?.targetPropertyPath ?? [];
        let owner = targetedAnimation?.target;
        for (let index = 0; owner && index < path.length - 1; index++) {
          owner = owner[path[index]];
        }
        const property = path[path.length - 1];
        if (!owner || !property || owner[property] === undefined) {
          continue;
        }
        const properties = owners.get(owner) ?? new Map();
        if (!properties.has(property)) {
          const value = owner[property];
          properties.set(
            property,
            value?.clone?.() ??
              (ArrayBuffer.isView(value) ? value.slice() : value)
          );
          owners.set(owner, properties);
        }
      }
    }
    return owners;
  }

  restoreAnimationTargetValues(snapshot) {
    for (const [owner, properties] of snapshot ?? []) {
      for (const [property, value] of properties) {
        if (owner[property]?.copyFrom && value) {
          owner[property].copyFrom(value);
        } else {
          owner[property] = value?.clone?.() ??
            (ArrayBuffer.isView(value) ? value.slice() : value);
        }
        owner.markAsDirty?.(property);
      }
    }
  }

  applyAnimationGroupFrame(animationGroup, frame) {
    let appliedTargetCount = 0;
    for (const targetedAnimation of animationGroup?.targetedAnimations ?? []) {
      const animation = targetedAnimation?.animation;
      const path = animation?.targetPropertyPath ?? [];
      let owner = targetedAnimation?.target;
      for (let index = 0; owner && index < path.length - 1; index++) {
        owner = owner[path[index]];
      }
      const property = path[path.length - 1];
      if (
        !owner ||
        !property ||
        owner[property] === undefined ||
        typeof animation?.evaluate !== 'function'
      ) {
        continue;
      }
      const value = animation.evaluate(frame);
      if (owner[property]?.copyFrom && value) {
        owner[property].copyFrom(value);
      } else {
        owner[property] = value?.clone?.() ?? value;
      }
      owner.markAsDirty?.(property);
      appliedTargetCount++;
    }
    return appliedTargetCount;
  }

  captureHeadReference(snapshot, standing = null) {
    // EQ's POS clip defines the visible rest orientation. A neck and head
    // can counter-rotate by nearly 180 degrees (GHU), so compare the final
    // transform including the parent chain instead of either local track.
    const pose = this.animationGroups.find((group) => this.isPoseAnimation(group)) ?? standing;
    const reference = [];
    try {
      if (pose) this.applyAnimationGroupFrame(pose, Number(pose.from ?? 0));
      for (const [node, properties] of snapshot) {
        const targetName = String(node.name ?? '').replace(/^Clone of /i, '').trim();
        if (!isPrimaryHeadBone(targetName)) continue;
        if (pose) node.computeWorldMatrix?.(true);
        const world = pose && node.absoluteRotationQuaternion?.clone?.();
        const baselineQuaternion = world || properties.get('rotationQuaternion');
        if (baselineQuaternion) {
          reference.push({
            node, targetName, baselineQuaternion, world: !!world,
            local: node.rotationQuaternion?.clone?.(),
          });
        }
      }
    } finally {
      if (pose) this.restoreAnimationTargetValues(snapshot);
    }
    return reference;
  }

  inspectPrimaryHeadRotationSafety(reference, allowYaw = false, relativeToNeck = false) {
    const samples = [];
    for (const { node, targetName, baselineQuaternion, world, local } of reference) {
      const useWorld = world && !(relativeToNeck && local);
      if (useWorld) node.computeWorldMatrix(true);
      const result = evaluateHeadRotationSafety({
        baselineQuaternion: relativeToNeck && local ? local : baselineQuaternion,
        currentQuaternion: useWorld ? node.absoluteRotationQuaternion : node.rotationQuaternion,
        allowWorldYaw: useWorld && allowYaw,
      });
      if (result.measurable) {
        samples.push({ targetName, ...result });
      }
    }
    return {
      pass: samples.every((sample) => sample.pass),
      measurable: samples.length > 0,
      samples,
      maximumAngleDegrees: samples.reduce(
        (maximum, sample) => Math.max(maximum, sample.angleDegrees ?? 0),
        0
      ),
    };
  }

  validateAnimationBounds(animationGroup) {
    if (!window.__spireSagePreview || !animationGroup) {
      return { pass: true, measurable: false, samples: [] };
    }
    const safetyCacheKey = [
      this.loadedModelVariation ?? this.modelName,
      this.secondaryHeadAsset ?? 'integrated',
      this.appearanceBoundsKey,
      animationGroup.name ?? 'unnamed',
    ].join(':').toLowerCase();
    const cachedResult = this.animationSafetyCache.get(safetyCacheKey);
    if (cachedResult) {
      const result = { ...cachedResult, cached: true };
      this.animationBoundsSafety = result;
      return result;
    }
    const snapshot = this.captureAnimationTargetValues();
    const native = !this.previewAnimationDonor?.expected;
    const clip = animationGroup.name.replace(/^Clone of /i, '').toLowerCase();
    // The dragon has no POS. Its articulated neck counter-rotates the skull
    // during the second idle. Measure the final orientation against STND.
    const standing = native && clip === 'idle_ba_2_mdr.ani-nooffset'
      ? this.animationGroups.find((group) => /stnd_ba_1_mdr\.ani-nooffset$/i.test(group.name))
      : null;
    const headReference = this.captureHeadReference(snapshot, standing);
    // NBT rolls its whole body and LEE curls up in its native idle. Still
    // require an upright first frame, then check the head against the neck.
    const rolls = native && clip === 'o01' && ['nbt', 'lee'].includes(this.modelName);
    // Classic skeletons are packed close to the origin before their POS
    // transforms are applied. Measure growth against the assembled model.
    const pose = this.animationGroups.find((group) => this.isPoseAnimation(group));
    if (pose) this.applyAnimationGroupFrame(pose, Number(pose.from ?? 0));
    this.synchronizeSkeletonPose({ refreshBounds: false });
    const samplers = new Map();
    const baselineBounds = this.getVisualBounds(samplers);
    const baselineMaxDimension = baselineBounds
      ? Math.max(baselineBounds.width, baselineBounds.height, baselineBounds.depth)
      : null;
    // The stopped animation's bind pose can contain detached helper nodes far
    // outside the rendered clip. Build the camera envelope only from frames
    // that the user can actually see.
    let framingBounds = null;
    const mergeFramingBounds = (bounds) => {
      if (!bounds) {
        return;
      }
      if (!framingBounds) {
        framingBounds = JSON.parse(JSON.stringify(bounds));
        return;
      }
      for (const axis of ['x', 'y', 'z']) {
        framingBounds.minimum[axis] = Math.min(
          framingBounds.minimum[axis],
          bounds.minimum[axis]
        );
        framingBounds.maximum[axis] = Math.max(
          framingBounds.maximum[axis],
          bounds.maximum[axis]
        );
      }
      framingBounds.width = framingBounds.maximum.x - framingBounds.minimum.x;
      framingBounds.height = framingBounds.maximum.y - framingBounds.minimum.y;
      framingBounds.depth = framingBounds.maximum.z - framingBounds.minimum.z;
    };
    const from = Number(animationGroup.from ?? 0);
    const to = Number(animationGroup.to ?? from);
    const samples = [];
    let pass = true;
    let lowestContact = Infinity;
    let highestContact = -Infinity;
    let lowestTop = Infinity;
    const measureFrame = (frame) => {
      this.applyAnimationGroupFrame(animationGroup, frame);
      this.synchronizeSkeletonPose({ refreshBounds: false });
      const bounds = this.getVisualBounds(samplers);
      if (bounds) {
        lowestContact = Math.min(lowestContact, bounds.groundY);
        highestContact = Math.max(highestContact, bounds.groundY);
        lowestTop = Math.min(lowestTop, bounds.maximum.y);
        mergeFramingBounds(bounds);
      }
      return bounds;
    };
    try {
      // Include the midpoint because many EQ locomotion clips reach their
      // largest root translation there. The additional endpoint sample gives
      // model viewers a stable envelope without tracking the camera every frame.
      for (const fraction of [0, 0.1, 0.37, 0.5, 0.63, 0.9]) {
        const frame = Number.isFinite(from) && Number.isFinite(to)
          ? from + (to - from) * fraction
          : 0;
        const currentBounds = measureFrame(frame);
        const boundsResult = evaluateAnimatedBoundsSafety({
          baselineMaxDimension,
          currentMaxDimension: currentBounds
            ? Math.max(currentBounds.width, currentBounds.height, currentBounds.depth)
            : null,
        });
        // Require a correctly facing initial pose. Native idles can turn
        // horizontally mid-clip (GDM). Donor clips retain the full check.
        const headRotation = this.inspectPrimaryHeadRotationSafety(
          headReference,
          fraction > 0 && native,
          fraction > 0 && rolls
        );
        const samplePass = boundsResult.pass && headRotation.pass;
        samples.push({
          fraction,
          frame,
          ...boundsResult,
          pass: samplePass,
          headRotation,
        });
        if (!samplePass) {
          pass = false;
          break;
        }
      }
      // An Iksar's head can rise and fall entirely between safety samples.
      // Measure the key poses once per rig before placing its nameplates.
      const inZone = this.spawnEntry.__spireSpawnId > 0;
      if (pass && inZone) {
        for (const frame of contactFrames(animationGroup)) measureFrame(frame);
      }
      // Large articulated motions can peak between keys, even with still feet.
      const scale = Math.abs(this.rootNode.scaling.y);
      const footTravel = highestContact - lowestContact;
      const topTravel = (framingBounds?.maximum.y ?? -Infinity) - lowestTop;
      const largeMotion = footTravel > 0.75 * scale || topTravel > 2 * scale;
      const measureLabel = inZone && (topTravel > 0.5 * scale || footTravel > 0.1 * scale);
      if (pass && (largeMotion || measureLabel) && Number.isFinite(to - from) && to > from) {
        const steps = largeMotion ? Math.min(512, Math.ceil((to - from) * 2))
          : Math.min(96, Math.ceil(to - from));
        for (let step = 1; step <= steps; step++) {
          measureFrame(from + (to - from) * step / steps);
        }
      }
    } finally {
      this.restoreAnimationTargetValues(snapshot);
      this.synchronizeSkeletonPose();
    }
    this.rootNode.computeWorldMatrix?.(true);
    const framingOrigin = this.rootNode.getAbsolutePosition?.() ??
      this.rootNode.position ?? { x: 0, y: 0, z: 0 };
    const relativeFramingBounds = framingBounds
      ? {
        minimum: {
          x: framingBounds.minimum.x - Number(framingOrigin.x ?? 0),
          y: framingBounds.minimum.y - Number(framingOrigin.y ?? 0),
          z: framingBounds.minimum.z - Number(framingOrigin.z ?? 0),
        },
        maximum: {
          x: framingBounds.maximum.x - Number(framingOrigin.x ?? 0),
          y: framingBounds.maximum.y - Number(framingOrigin.y ?? 0),
          z: framingBounds.maximum.z - Number(framingOrigin.z ?? 0),
        },
        width : framingBounds.width,
        height: framingBounds.height,
        depth : framingBounds.depth,
      }
      : null;
    const result = {
      pass,
      measurable: samples.some((sample) => sample.measurable),
      baselineMaxDimension,
      framingBounds: relativeFramingBounds,
      clip: animationGroup.name,
      // Store the support point in model units. Clones can differ in size,
      // heading and elevation while sharing the same validated idle clip.
      localHeight: relativeFramingBounds && this.rootNode.scaling.y
        ? relativeFramingBounds.height / Math.abs(this.rootNode.scaling.y)
        : null,
      localSpan: relativeFramingBounds && this.rootNode.scaling.y
        ? Math.hypot(relativeFramingBounds.width, relativeFramingBounds.depth) / Math.abs(this.rootNode.scaling.y)
        : null,
      localRadius: relativeFramingBounds && this.rootNode.scaling.y
        ? Math.hypot(...['x', 'y', 'z'].map(axis => Math.max(
          Math.abs(relativeFramingBounds.minimum[axis]), Math.abs(relativeFramingBounds.maximum[axis])
        ))) / Math.abs(this.rootNode.scaling.y)
        : null,
      groundY: Number.isFinite(lowestContact) && this.rootNode.scaling.y
        ? (lowestContact - framingOrigin.y) / this.rootNode.scaling.y
        : null,
      topY: relativeFramingBounds && this.rootNode.scaling.y
        ? relativeFramingBounds.maximum.y / this.rootNode.scaling.y
        : null,
      headOrientationPass: samples.every((sample) => sample.headRotation?.pass !== false),
      samples,
    };
    this.animationSafetyCache.set(safetyCacheKey, result);
    this.animationBoundsSafety = result;
    return result;
  }

  applyAnimationBoundsFallback() {
    const snapshot = this.captureAnimationTargetValues();
    const headReference = this.captureHeadReference(snapshot);
    const baselineMaxDimension = this.getVisualMaxDimension();
    this.neutralSkeletonPoseApplied = false;
    this.applyNeutralSkeletonPose();
    this.synchronizeSkeletonPose();
    const fallbackHeadSafe = this.inspectPrimaryHeadRotationSafety(headReference).pass;
    const fallbackSafety = evaluateAnimatedBoundsSafety({
      baselineMaxDimension,
      currentMaxDimension: this.getVisualMaxDimension(),
    });
    const fallbackSafe = fallbackHeadSafe && fallbackSafety.pass;
    if (!fallbackSafe) {
      this.restoreAnimationTargetValues(snapshot);
      // The neutral pose can set these before the head and bounds checks.
      this.neutralSkeletonPoseApplied = false;
      this.staticPreviewPoseTargetCount = 0;
      this.staticPreviewPoseMaxDelta = 0;
      this.synchronizeSkeletonPose();
    } else {
      this.staticPreviewPoseTargetCount = Math.max(
        1,
        Number(this.staticPreviewPoseTargetCount ?? 0)
      );
    }
    this.animationBoundsRejected = true;
    this.animationBoundsFallbackSafe = fallbackSafe;
    this.staticPreviewPoseApplied = fallbackSafe;
    this.releaseStaticAnimationResources();
    if (this.rootNode?.metadata) {
      this.rootNode.metadata.animationBoundsRejected = true;
      this.rootNode.metadata.animationBoundsFallbackSafe = fallbackSafe;
      this.rootNode.metadata.animationBoundsSafety = this.animationBoundsSafety;
    }
  }

  applyNeutralSkeletonPose() {
    if (this.neutralSkeletonPoseApplied) {
      return true;
    }
    const playableGroups = this.getPlayableAnimationGroups();
    const nativePoseGroup = this.animationGroups.find((group) =>
      this.isPoseAnimation(group)
    );
    const basePoseGroup = this.nativePoseOnly
      ? nativePoseGroup
      : playableGroups.find(
        (group) => this.getAnimationBaseName(group) === 'p04'
      ) ?? playableGroups[0];
    if (!basePoseGroup?.targetedAnimations?.length) {
      return false;
    }
    this.animationGroups.forEach((group) => group.stop());
    const frame = Number(basePoseGroup.from ?? 0);
    let appliedTargetCount = 0;
    for (const targetedAnimation of basePoseGroup.targetedAnimations) {
      const animation = targetedAnimation.animation;
      const target = targetedAnimation.target;
      const path = animation?.targetPropertyPath ?? [];
      if (!target || path.length === 0 || typeof animation.evaluate !== 'function') {
        continue;
      }
      let owner = target;
      for (let index = 0; index < path.length - 1; index++) {
        owner = owner?.[path[index]];
      }
      const property = path[path.length - 1];
      if (!owner || owner[property] === undefined) {
        continue;
      }
      const value = animation.evaluate(frame);
      if (owner[property]?.copyFrom && value) {
        owner[property].copyFrom(value);
      } else {
        owner[property] = value?.clone?.() ?? value;
      }
      appliedTargetCount++;
    }
    if (this.nativePoseOnly) {
      const compactModelName = `${this.modelName ?? ''}`
        .slice(0, 3)
        .toLowerCase();
      const compactArmRotation =
        COMPACT_NATIVE_NEUTRAL_ROTATIONS.get(compactModelName);
      if (compactArmRotation) {
        // Resolve the instantiated nodes, rather than relying only on the
        // animation target list. Imported pose tracks can target wrapper nodes
        // while the skinned hierarchy uses their instantiated descendants.
        const poseTargets = [
          this.rootNode,
          ...(this.rootNode?.getDescendants?.(false) ?? []),
          ...basePoseGroup.targetedAnimations.map(({ target }) => target),
        ];
        const findPoseTarget = (name) => poseTargets.find(
          (target) =>
            `${target?.name}`.replace(/^Clone of /, '').toLowerCase() === name
        );
        const leftBicep = findPoseTarget('bi_l');
        const rightBicep = findPoseTarget('bi_r');
        this.compactNativeArmTargetCount =
          Number(!!leftBicep) + Number(!!rightBicep);
        if (leftBicep?.rotate && rightBicep?.rotate) {
          const rotationAxis =
            compactArmRotation.axis === 'x'
              ? BABYLON.Axis.X
              : compactArmRotation.axis === 'y'
                ? BABYLON.Axis.Y
                : BABYLON.Axis.Z;
          leftBicep.rotate(
            rotationAxis,
            compactArmRotation.amount,
            BABYLON.Space.LOCAL
          );
          rightBicep.rotate(
            rotationAxis,
            -compactArmRotation.amount,
            BABYLON.Space.LOCAL
          );
          appliedTargetCount += 2;
          this.compactNativeArmNeutralized = true;
          this.compactNativeArmNeutralRotation = compactArmRotation.amount;
          this.compactNativeArmNeutralAxis = compactArmRotation.axis;
        }
        // These three pose-only rigs also have splayed thighs in their bind
        // pose. Bring the boots under the shoulders before measuring contact.
        if (compactArmRotation.thigh) {
          const left = findPoseTarget('th_l');
          const right = findPoseTarget('th_r');
          if (left?.rotate && right?.rotate) {
            left.rotate(BABYLON.Axis.X, compactArmRotation.thigh, BABYLON.Space.LOCAL);
            right.rotate(BABYLON.Axis.X, -compactArmRotation.thigh, BABYLON.Space.LOCAL);
            appliedTargetCount += 2;
          }
        }
      }
      this.neutralSkeletonPoseApplied = appliedTargetCount > 0;
      this.staticPreviewPoseApplied = appliedTargetCount > 0;
      this.staticPreviewPoseTargetCount = appliedTargetCount;
      this.staticPreviewPoseMaxDelta = appliedTargetCount > 0 ? 1 : 0;
      if (this.rootNode?.metadata) {
        this.rootNode.metadata.compactNativeArmNeutralized =
          this.compactNativeArmNeutralized === true;
        this.rootNode.metadata.compactNativeArmTargetCount =
          this.compactNativeArmTargetCount ?? 0;
      }
      this.synchronizeSkeletonPose();
      return this.neutralSkeletonPoseApplied;
    }
    const poseTargets = [
      ...new Set(basePoseGroup.targetedAnimations.map(({ target }) => target)),
    ];
    const leftClavicle = poseTargets.find(
      (target) => `${target?.name}`.replace(/^Clone of /, '').toLowerCase() === 'biclavl'
    );
    const rightClavicle = poseTargets.find(
      (target) => `${target?.name}`.replace(/^Clone of /, '').toLowerCase() === 'biclavr'
    );
    if (!leftClavicle || !rightClavicle) {
      return false;
    }
    leftClavicle.rotate(BABYLON.Axis.Z, 1, BABYLON.Space.LOCAL);
    rightClavicle.rotate(BABYLON.Axis.Z, -1, BABYLON.Space.LOCAL);
    this.neutralSkeletonPoseApplied = true;
    this.staticPreviewPoseApplied = true;
    this.staticPreviewPoseTargetCount = appliedTargetCount + 2;
    this.staticPreviewPoseMaxDelta = 1;
    this.synchronizeSkeletonPose();
    return true;
  }

  shouldSnapToZoneGround() {
    return !ZONE_GROUND_SNAP_DISABLED_MODELS.has(this.modelName);
  }

  getZoneGroundWorldY(targetY) {
    if (
      !this.shouldSnapToZoneGround() ||
      !this.rootNode ||
      typeof Ray !== 'function' ||
      typeof Vector3 !== 'function'
    ) {
      return null;
    }

    const zone = window.gameController?.ZoneController;
    if (!zone?.scene || zone.scene !== this.rootNode.getScene()) return null;

    const origin = new Vector3(
      this.rootNode.position.x,
      Number(targetY) + ZONE_GROUND_RAY_START_OFFSET,
      this.rootNode.position.z
    );
    const ray = new Ray(
      origin,
      new Vector3(0, -1, 0),
      ZONE_GROUND_RAY_LENGTH
    );
    const pickResults = zone.surfaceIntersections(ray, zone.floorMeshes());

    const requestedY = Number(targetY);
    const groundY = pickResults
      .filter((result) => result?.hit)
      .map((result) => result.pickedPoint?.y)
      .filter((y) => {
        if (!isUsableWorldY(y)) {
          return false;
        }
        const drop = requestedY - y;
        return drop >= -0.25 && drop <= ZONE_GROUND_SNAP_MAX_DROP;
      })
      .reduce(
        (highestY, y) => Math.max(highestY, y),
        Number.NEGATIVE_INFINITY
      );
    if (!isUsableWorldY(groundY)) {
      return null;
    }

    return groundY;
  }

  normalizeToSpawnGround(
    targetY = this.rootNode?.position?.y,
    { clearance = 0, snapToZone = true } = {}
  ) {
    if (!this.rootNode || !Number.isFinite(Number(targetY))) {
      return 0;
    }

    // A wing beat or lifted foot must not pull the entire actor up or down.
    const minimumY = this.getAnimationGroundY() ?? this.getGroundReferenceWorldY();
    if (!Number.isFinite(minimumY)) {
      return 0;
    }

    const requestedTargetY = Number(targetY);
    const zoneGroundY = snapToZone
      ? this.getZoneGroundWorldY(requestedTargetY)
      : null;
    const effectiveTargetY = Number.isFinite(zoneGroundY)
      ? zoneGroundY
      : requestedTargetY;
    const targetClearance = Math.max(0, Number(clearance) || 0);
    const offsetY = effectiveTargetY + targetClearance - minimumY;
    const previousGroundOffset = Number(this.rootNode.metadata?.groundOffsetY ?? 0);
    this.rootNode.metadata = {
      ...this.rootNode.metadata,
      groundOffsetY        : Math.abs(offsetY) <= 0.001
        ? previousGroundOffset
        : previousGroundOffset + offsetY,
      groundClearanceY     : targetClearance,
      lastGroundCorrectionY: Math.abs(offsetY) <= 0.001 ? 0 : offsetY,
      requestedSpawnGroundY: requestedTargetY,
      spawnGroundY         : effectiveTargetY,
      zoneGroundY          : Number.isFinite(zoneGroundY) ? zoneGroundY : null,
    };
    if (Math.abs(offsetY) <= 0.001) {
      return 0;
    }

    this.rootNode.position.y += offsetY;
    if (this.instance) {
      this.instance.position.copyFrom(this.rootNode.position);
    }
    return offsetY;
  }

  normalizeAnimatedGroundPose(options = {}) {
    this.normalizeToSpawnGround(this.spawn.z, {
      // Leave room for numerical error in skinned poses. The zone loads
      // terrain and doors before the actors, so this can be done once.
      clearance: this.spawnEntry.__spireSpawnId > 0 ? 0.03 : 0,
      snapToZone: this.rootNode?.metadata?.preserveRequestedGroundY !== true,
      ...options,
    });
    this.updateNameplatePosition();
  }

  attachSecondaryMeshes(secondaryModel, targetSkeleton) {
    const secondaryRootNode = secondaryModel?.rootNodes?.[0];
    const secondaryMeshes = (secondaryRootNode?.getChildMeshes?.(false) ?? [])
      .filter((mesh) =>
        !SEPARATE_HEAD_MODELS.has(this.headModelName) ||
        this.getMeshMaterialNames(mesh).some((name) =>
          shouldAttachSecondaryMesh(this.headModelName, name)
        )
      );
    const remaps = secondaryMeshes.map((mesh) => remapHeadSkin(mesh, targetSkeleton));
    for (const [index, mesh] of secondaryMeshes.entries()) {
      const skeletonRemap = remaps[index];
      if (!skeletonRemap.pass) {
        this.secondaryHeadBoneRemapFailureCount =
          (this.secondaryHeadBoneRemapFailureCount ?? 0) + 1;
        this.secondaryHeadBoneRemapFailures = [
          ...(this.secondaryHeadBoneRemapFailures ?? []),
          {
            mesh: mesh.name,
            unresolvedBones: skeletonRemap.unresolvedBones,
          },
        ];
      }
    }
    // Leave the entire incompatible head on the temporary root for disposal.
    if (remaps.some((result) => !result.pass)) return [];
    for (const [index, mesh] of secondaryMeshes.entries()) {
      const skeletonRemap = remaps[index];
      mesh.parent = this.rootNode;
      markSecondaryHeadMaterial(mesh.material);
      mesh.metadata = {
        ...mesh.metadata,
        spawn: this.metadata?.spawn ?? this.spawnEntry,
        secondaryHead: true,
        secondaryHeadBoneRemapped: true,
        secondaryHeadBoneRemappedIndexCount:
          skeletonRemap.remappedIndexCount,
      };
    }
    return secondaryMeshes;
  }

  getMeshInfluencingBoneNames(mesh) {
    return influencingBoneNames(mesh, mesh?.skeleton ?? this.rootNode?.skeleton);
  }

  isIntegratedHeadMesh(mesh) {
    if (
      !this.getMeshMaterialNames(mesh).some((name) =>
        HEAD_MATERIAL_PATTERN.test(name)
      )
    ) {
      return false;
    }

    const boneNames = this.getMeshInfluencingBoneNames(mesh);
    if (boneNames.length === 0) {
      return true;
    }
    return boneNames.some((name) => HEAD_BONE_PATTERN.test(name));
  }

  hideIntegratedHeadMeshes() {
    if (this.headModelName === 'ghu') {
      return;
    }

    const meshes = this.rootNode?.getChildMeshes?.(false) ?? [];
    for (const mesh of meshes) {
      if (mesh.metadata?.secondaryHead === true) {
        continue;
      }
      if (!this.isIntegratedHeadMesh(mesh)) {
        continue;
      }
      mesh.metadata = {
        ...mesh.metadata,
        replacedBySecondaryHead: true,
      };
      mesh.isPickable = false;
      mesh.isVisible = false;
      mesh.visibility = 0;
      mesh.setEnabled?.(false);
    }
  }

  wearsRobe(modelName) {
    return [
      'daf01',
      'dam01',
      'erf01',
      'erm01',
      'gnf01',
      'gnm01',
      'huf01',
      'hum01',
      'ikf01',
      'ikm01',
      'hif01',
      'him01',
    ].includes(modelName);
  }

  /**
   * @returns {boolean}
   */
  async loadSpawnModel(zoneCrowd, livePose = false) {
    const guide = window.__spireSagePreview && PREVIEW_INVISIBLE_ACTOR_GUIDES[this.modelName];
    this.isInvisibleGuide = !!guide;
    const baseModel = guide || this.modelName;
    // EQG layouts use the whole skin number. Only WLD robes select a body
    // variant by the tens digit (which can also match a stale EQG mesh).
    const hasEqgSource = raceModelMetadata[baseModel]?.sourceFiles?.includes(`${baseModel}.eqg`);
    const modelVariation = guide || hasEqgSource
      ? baseModel
      : getCharacterBodyModelVariation(baseModel, this.spawnEntry.texture, this.spawnEntry.helmtexture);
    this.requestedModelVariation = modelVariation;
    this.loadedModelVariation = null;
    this.bodyVariantFallback = false;

    let assetContainer = null;
    if (window.__spireSagePreview && modelVariation !== baseModel) {
      assetContainer =
        await window.gameController.SpawnController.getAssetContainer(
          modelVariation,
          false,
          { optional: true, generateIfMissing: true, livePose }
        );
      if (assetContainer) {
        this.loadedModelVariation = modelVariation;
      }
    }
    if (!assetContainer) {
      assetContainer =
        await window.gameController.SpawnController.getAssetContainer(
          baseModel, false, { livePose }
        );
      if (assetContainer) {
        this.loadedModelVariation = baseModel;
        this.bodyVariantFallback = baseModel !== modelVariation;
      }
    }
    if (!assetContainer) {
      console.warn('Asset container not found for', modelVariation);
      return;
    }
    // EQG layouts index skins directly, independently of the classic WLD
    // tens digit convention. Cache the resulting model by mesh AND skin.
    const skin = await window.gameController.SpawnController.getEqgSkin(
      assetContainer, this.spawnEntry.texture, livePose
    );
    if (skin) {
      assetContainer = skin.container;
      this.requestedModelVariation = skin.model;
      this.loadedModelVariation = skin.model;
      this.bodyVariantFallback = false;
    }
    // Cache only for clones of this exact imported rig. The same model code
    // can resolve to another archive, donor or skeleton on a zone change.
    if (!animationSafetyByAsset.has(assetContainer)) {
      animationSafetyByAsset.set(assetContainer, new Map());
    }
    this.animationSafetyCache = animationSafetyByAsset.get(assetContainer);
    const cloneOptions = zoneCrowd
      ? zoneSpawnCloneOptions(assetContainer, livePose === 'corpse', livePose === true) : undefined;
    if (livePose === true) this.liveSkeleton = assetContainer.skeletons?.[0];
    this.instanceContainer =
      window.gameController.SpawnController.instantiateSpawnModel?.(
        this.loadedModelVariation ?? this.modelName, assetContainer, undefined, cloneOptions
      ) ?? assetContainer.instantiateModelsToScene(undefined, false, cloneOptions);
    this.animationGroups = this.instanceContainer.animationGroups;
    this.previewAnimationDonor =
      this.instanceContainer.__spirePreviewAnimationDonor ?? null;
    this.resolvedModelAsset =
      this.instanceContainer.__spireResolvedModelAsset ??
      this.loadedModelVariation ??
      this.modelName;
    // Only add a marker for a known effect with no visible character art.
    this.effectGuide = !!window.__spireSagePreview &&
      usesEffectGuide(this.resolvedModelAsset, assetContainer);
    this.isInvisibleGuide ||= this.effectGuide;
    this.rootNode = this.instanceContainer.rootNodes[0];

    if (!this.rootNode) {
      console.log('No root node for container spawn', this.spawn);
      return false;
    }
    this.rootNode.metadata = {
      ...this.rootNode.metadata,
      requestedModelVariation: this.requestedModelVariation,
      loadedModelVariation   : this.loadedModelVariation,
      bodyVariantFallback    : this.bodyVariantFallback,
    };
    this.animationRetargeting = retargetDetachedAnimationTargets(
      this.animationGroups,
      [this.rootNode, ...(this.rootNode.getDescendants?.(false) ?? [])]
    );
    this.animationMap = mapAnimations(this.animationGroups);
    // The first moving clip can be a destruction sequence. Leave props
    // intact on load and keep those clips available in Model Review.
    this.restingPose = null;
    this.restingPoseApplied = false;
    if (BREAKABLE_MODELS.has(this.resolvedModelAsset)) {
      this.restingPose = this.animationGroups.find((group) => this.isPoseAnimation(group));
    } else if (this.resolvedModelAsset === 'asm' ||
        (this.animationGroups.some((group) => /^crmp_/i.test(this.getAnimationBaseName(group))) &&
         /^crmp_/i.test(this.getAnimationBaseName(selectPreferredVisualAnimationGroup(this.animationGroups))))) {
      // Many EQG props have a static STND and only move when they crumple.
      this.restingPose = this.animationGroups.find((group) => /stnd_/i.test(group.name));
    }
    const importedModelNodes = [
      this.rootNode,
      ...(this.rootNode.getDescendants?.(false) ?? []),
    ];
    const staticPoseOnlyByPolicy = isStaticPoseOnlyCharacterModel(
      this.requestedModelVariation,
      this.loadedModelVariation,
      this.resolvedModelAsset,
      this.modelName
    );
    const hasPlayablePreviewAnimationDonor =
      this.previewAnimationDonor?.expected === true &&
      this.previewAnimationDonor?.pass === true;
    this.staticProp = this.effectGuide || isStaticProp(this.resolvedModelAsset, this.instanceContainer);
    this.nativePoseOnly =
      this.staticProp ||
      staticPoseOnlyByPolicy ||
      (
        !hasPlayablePreviewAnimationDonor &&
        (
          this.instanceContainer.__spireNativePoseOnly === true ||
          importedModelNodes.some((node) =>
            node?.metadata?.gltf?.extras?.spireNativePoseOnly === true ||
            node?.metadata?.extras?.spireNativePoseOnly === true ||
            node?.metadata?.spireNativePoseOnly === true
          )
        )
      );
    return true;
  }

  selectAppearanceParts(root) {
    // Two actors with the same body and head can have different peaks in
    // their idle clip. Share measurements only across identical geometry.
    this.appearanceBoundsKey = '';
    this.appearanceStyles = Object.create(null);
    for (const mesh of root.getChildMeshes(false)) {
      const metadata = mesh.material?.metadata;
      const part = (metadata?.gltf?.extras ?? metadata?.extras)?.spireAppearance;
      if (!part) continue;
      (this.appearanceStyles[part.field] ??= new Set()).add(part.style);
      // Discard only this instance's unused primitives. Siblings in a crowd
      // can have independent styles and still share materials and textures.
      const fallback = part.field === 'luclin_hairstyle' ? 0 : 255;
      if (Number(this.spawnEntry[part.field] ?? fallback) !== part.style) {
        mesh.dispose(false, false);
        continue;
      }
      this.appearanceBoundsKey += `/${part.field}=${part.style}`;
      const field = part.field === 'luclin_hairstyle' ? 'luclin_haircolor' : 'luclin_beardcolor';
      const defaultTint = /^(?:dam|daf)$/.test(this.modelName) ? 12 : 0;
      const tint = hairTints[this.spawnEntry[field]] ?? hairTints[defaultTint];
      const source = mesh.material;
      if (tint === '#ffffff' || !source.albedoColor) continue;
      if (!tintedMaterials.has(source)) tintedMaterials.set(source, new Map());
      const cache = tintedMaterials.get(source);
      if (!cache.has(tint)) {
        cache.set(tint, configureNewMaterial(source.getScene(), () => {
          const material = source.clone(source.name);
          const texture = material.albedoTexture;
          material.albedoTexture = source.albedoTexture;
          if (texture && texture !== source.albedoTexture && !material.hasTexture(texture)) texture.dispose();
          material.albedoColor = Color3.FromHexString(tint).toLinearSpace();
          material.metadata = source.metadata;
          return material;
        }));
      }
      mesh.material = cache.get(tint);
    }
  }

  // Also used by Play Mode. Build the dressed rig without registering a
  // selectable NPC, a nameplate, a glow target or an idle animation.
  async initializeCharacter(zoneCrowd, hidden = false, { livePose = false } = {}) {
    if (!await this.loadSpawnModel(zoneCrowd, livePose)) {
      return false;
    }
    if (hidden) this.rootNode.setEnabled(false);
    const spawnId = this.spawnEntry.__spireSpawnId ?? this.spawn.id;
    this.rootNode.id = `spawn_${spawnId}`;
    this.rootNode.name = this.spawn.name;
    this.selectAppearanceParts(this.rootNode);
    for (const mesh of this.rootNode.getChildMeshes()) {
      mesh.checkCollisions = true;
      mesh.name = mesh.material?.name ?? mesh.name;
      mesh.metadata = {
        spawn: this.metadata?.spawn ?? this.spawnEntry,
      };
    }

    this.rootNode.position.setAll(0);
    this.rootNode.scaling.setAll(1);
    this.rootNode.rotationQuaternion = null;
    this.rootNode.rotation.setAll(0);

    const instanceSkeleton = this.instanceContainer.skeletons[0];
    const skeletonRoot = this.rootNode.getChildren(undefined, true)[0];

    const variation =
      this.spawnEntry.helmtexture?.toString().padStart(2, '0') ?? '00';
    const container = await this.getSecondaryHeadContainer(variation);
    if (container) {
      const secondaryModel = container.instantiateModelsToScene();
      try {
        this.hasAttachedSecondaryHead =
          this.attachSecondaryMeshes(secondaryModel, instanceSkeleton).length > 0;
        if (!this.hasAttachedSecondaryHead) this.secondaryHeadAsset = null;
        if (
          this.hasAttachedSecondaryHead &&
          SEPARATE_HEAD_MODELS.has(this.headModelName)
        ) {
          this.hideIntegratedHeadMeshes();
        }
      } finally {
        // Selected head meshes have been reparented to the primary root. The
        // remaining root, skeleton and animation entries are temporary and
        // otherwise accumulate once per spawned NPC.
        secondaryModel.dispose();
      }
    }

    // Standalone model previews use a synthetic size of six.
    const scale = this.spawnEntry.__spireSpawnId > 0
      ? await zoneSpawnScale(window.gameController.rootFileSystemHandle, this.spawn)
      : getSpawnScale(this.spawn.size);
    this.scale = scale;

    const hasAnimatedPose = this.getPlayableAnimationGroups().length > 0;
    const childMeshes = this.rootNode.getChildMeshes(false);
    // Babylon cannot merge vertex-colored details with textured primitives
    // that have no color attribute. Keep their original materials intact.
    const keepHierarchy = (!!instanceSkeleton && window.__spireSagePreview &&
      (hasAnimatedPose || this.nativePoseOnly)) ||
      childMeshes.some((mesh) => mesh.isVerticesDataPresent?.('color'));
    const merged = keepHierarchy
      ? null
      : Mesh.MergeMeshes(
        childMeshes,
        true,
        true,
        undefined,
        true,
        true
      );
    if (merged) {
      if (skeletonRoot && instanceSkeleton) {
        skeletonRoot.parent = merged;
        skeletonRoot.skeleton = instanceSkeleton;
        skeletonRoot.skeleton.name = `${this.spawn.name}_skeleton`;
      }
      this.rootNode.dispose();
      this.rootNode = merged;
      this.rootNode.skeleton = skeletonRoot?.skeleton ?? instanceSkeleton;

      await this.applyTextureSwaps(merged, merged.material);
      this.applyMaterialRenderSettings(merged, merged.material);
    } else if (keepHierarchy) {
      this.rootNode.skeleton = instanceSkeleton;
      await this.applyTextureSwaps(this.rootNode);
      this.applyMaterialRenderSettings(this.rootNode);
    }
    this.rootNode.parent = this.parentNode;
    return true;
  }

  async initializeSpawn({ zoneCrowd, deferAnimation, deferNameplate, patrol = false } = {}) {
    if (!await this.initializeCharacter(zoneCrowd)) return false;
    const spawnId = this.spawnEntry.__spireSpawnId ?? this.spawn.id;
    const scale = this.scale;
    const useLodProxy = !window.__spireSagePreview;
    if (useLodProxy) {
      const sphere = MeshBuilder.CreateSphere(
        this.spawn.name,
        { diameter: 3, segments: 32 },
        this.currentScene
      );
      sphere.metadata = { ...this.metadata, onlyOccluded: false };
      sphere.position = this.rootNode.position.clone();
      sphere.parent = this.parentNode;
      sphere.isPickable = true;
      this.instance = sphere;
    } else {
      this.instance = null;
    }
    this.rootNode.metadata = {
      ...this.metadata,
      onlyOccluded: true,
      spawnRoot   : true,
      requestedModelVariation: this.requestedModelVariation,
      loadedModelVariation: this.loadedModelVariation,
      resolvedModelAsset: this.resolvedModelAsset,
      bodyVariantFallback: this.bodyVariantFallback === true,
      bodyVariantTextureFallbackApplied:
        this.bodyVariantTextureFallbackApplied === true,
      bodyVariantTextureFallbackAppliedCount:
        this.bodyVariantTextureFallbackAppliedCount ?? 0,
      bodyVariantTextureFallbackAvailableCount:
        this.bodyVariantTextureFallbackAvailableCount ?? 0,
      bodyVariantTextureCoverageRequiredCount:
        this.bodyVariantTextureCoverageRequiredCount ?? 0,
      bodyVariantTextureCoverageAppliedCount:
        this.bodyVariantTextureCoverageAppliedCount ?? 0,
      nativePoseOnly: this.nativePoseOnly === true,
      previewAnimationDonorExpected:
        this.previewAnimationDonor?.expected === true,
      previewAnimationDonorPass:
        this.previewAnimationDonor?.pass === true,
      previewAnimationDonorName:
        this.previewAnimationDonor?.donorName ?? null,
      previewAnimationDonorFailureReason:
        this.previewAnimationDonor?.failureReason ?? null,
      previewAnimationDonorGroupCount:
        this.previewAnimationDonor?.attachedGroupCount ?? 0,
      previewAnimationDonorTargetCount:
        this.previewAnimationDonor?.attachedTargetCount ?? 0,
      previewAnimationDonorBindRelativeTargetCount:
        this.previewAnimationDonor?.bindRelativeTargetCount ?? 0,
      previewAnimationDonorBindLockedRotationTargetNames:
        this.previewAnimationDonor?.bindLockedRotationTargetNames ?? [],
      previewAnimationDonorUnmatchedTargetNames:
        this.previewAnimationDonor?.unmatchedTargetNames ?? [],
      compactNativeArmNeutralized:
        this.compactNativeArmNeutralized === true,
    };
    if (this.instance) {
      this.rootNode.addLODLevel(window.gameController.settings.spawnLOD, this.instance);
    }

    const glowMeshes =
      typeof this.rootNode.getChildMeshes === 'function'
        ? this.rootNode.getChildMeshes(false)
        : [];
    const rootGlowMeshes = glowMeshes.length > 0 ? glowMeshes : [this.rootNode];
    for (const glowMesh of rootGlowMeshes) {
      window.gameController.ZoneController.glowLayer.addIncludedOnlyMesh(
        glowMesh
      );
    }
    if (this.instance) {
      window.gameController.ZoneController.glowLayer.addIncludedOnlyMesh(
        this.instance
      );
    }

    this.rootNode.id = `spawn_${spawnId}`;
    this.rootNode.name = this.spawn.name;

    this.rootNode.position = eqtoBabylonVector(
      this.spawn.x,
      this.spawn.y,
      this.spawn.z
    );
    this.rootNode.scaling.z = scale;
    this.rootNode.scaling.x = scale;
    this.rootNode.scaling.y = Math.abs(scale);
    this.rootNode.rotation = new Vector3(0, spawnYaw(this.spawn.heading), 0);
    if (this.instance) {
      this.instance.position.copyFrom(this.rootNode.position);
    }

    this.rootNode.isPickable = true;
    this.rootNode.babylonSpawn = this;
    this.rootNode.getChildMeshes?.(false).forEach((mesh) => {
      mesh.babylonSpawn = this;
      mesh.metadata = {
        ...mesh.metadata,
        ...this.metadata,
        spawn: this.metadata?.spawn ?? this.spawnEntry,
      };
    });
    this.rootNode.forceRenderingWhenOccluded = true;
    if (AbstractMesh?.OCCLUSION_TYPE_OPTIMISTIC !== undefined) {
      this.rootNode.occlusionType = AbstractMesh.OCCLUSION_TYPE_OPTIMISTIC;
    }
    this.hideInvisibleBoundaryMeshes();
    if (this.effectGuide) this.createEffectGuide();
    else if (this.isInvisibleGuide) this.applyInvisibleGuide();
    // Measure the selected pose before exposing the zone. Using the unposed
    // limbs here leaves actors below the floor until a later render pass.
    // The standalone reviewer primes the pose separately.
    if (deferAnimation && !zoneCrowd) this.normalizeToSpawnGround(this.spawn.z);
    if (!this.isNameplateEligible()) {
      this.previewNameplateDeferred = false;
    } else if (!deferNameplate) {
      this.createNameplate();
    } else {
      this.previewNameplateDeferred = true;
    }

    if (deferAnimation) {
      this.previewAnimationDeferred = true;
    } else {
      // Measure the posed skeleton and nameplate before walking. Once the
      // route owns this character a delayed idle reset would move it back.
      this.startInitialAnimation({ keepClips: patrol, schedulePostInitialize: !patrol });
    }

    return true;
  }

  createEffectGuide() {
    // Keep collision meshes hidden and unpickable. Give this spawn a
    // separate, camera-facing marker with an unambiguous center.
    const scene = this.currentScene;
    const icon = new DynamicTexture('effect-guide', { width: 128, height: 128 }, scene, false);
    const ctx = icon.getContext();
    ctx.translate(64, 64);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = 'rgba(9, 30, 46, .84)';
    ctx.fillRect(-42, -42, 84, 84);
    ctx.strokeStyle = '#5ce6ff';
    ctx.lineWidth = 6;
    ctx.strokeRect(-36, -36, 72, 72);
    ctx.fillStyle = '#c0faff';
    ctx.fillRect(-12, -12, 24, 24);
    icon.hasAlpha = true;
    icon.update();
    const material = new StandardMaterial('effect-guide', scene);
    material.disableLighting = true;
    material.emissiveColor = Color3.White();
    material.diffuseTexture = icon;
    material.useAlphaFromDiffuseTexture = true;
    material.backFaceCulling = false;
    const marker = MeshBuilder.CreatePlane('effect-guide', { size: 1.6 }, scene);
    marker.parent = this.rootNode;
    marker.billboardMode = Mesh.BILLBOARDMODE_ALL;
    marker.material = material;
    marker.metadata = { spawn: this.spawnEntry };
    marker.babylonSpawn = this;
    this.effectMaterial = material;
  }

  applyInvisibleGuide() {
    // Keep guide materials local to this instance. Never tint shared art.
    this.guideMaterials = new Map();
    for (const { material, assign } of this.getMaterialBindings(this.rootNode)) {
      if (!this.guideMaterials.has(material)) {
        const guide = new StandardMaterial(material.name, this.currentScene);
        guide.metadata = material.metadata;
        guide.diffuseTexture = this.getMaterialTexture(material);
        guide.diffuseColor = new Color3(0.15, 0.7, 0.9);
        guide.emissiveColor = new Color3(0.06, 0.42, 0.58);
        guide.specularColor = Color3.Black();
        guide.alpha = 0.46;
        this.guideMaterials.set(material, guide);
      }
      assign(this.guideMaterials.get(material));
    }
  }

  isInFrustum(planes) {
    const radius = this.animationBoundsSafety?.localRadius * Math.abs(this.rootNode.scaling.y);
    // Allow headroom for motion between samples near the viewport edge.
    return !radius || planes.every(plane => plane.dotCoordinate(this.rootNode.position) >= -radius * 1.25);
  }

  setBodyCulled(culled, still = false) {
    this.bodyCulled = culled;
    const paused = culled || still;
    if (paused === !!this.idlePaused) return;
    this.idlePaused = paused;
    if (paused) {
      this.suspendedIdle = this.animationGroups.find(group => group.isPlaying);
      if (this.suspendedIdle) {
        this.suspendedIdle.pause();
        // Babylon skips skeleton preparation for meshes outside the view.
        // Capture the last evaluated pose once, so a pick, label or floor
        // check sees the paused actor instead of its packed bind pose.
        this.synchronizeSkeletonPose({ refreshBounds: false });
      }
    } else {
      // play resumes the existing animatables and clears the group's pause
      // state. restart alone leaves isPlaying false after an approach.
      if (this.suspendedIdle?.isStarted) this.suspendedIdle.play();
      this.suspendedIdle = null;
    }
  }

  startInitialAnimation({ schedulePostInitialize = true, keepClips = false } = {}) {
    if (this.disposed || !this.rootNode) {
      return;
    }
    this.previewAnimationDeferred = false;
    // The clip below may replace one that was paused for a distant view.
    if (this.idlePaused) {
      this.setBodyCulled(false);
      window.gameController?.SpawnController?.markRenderLayoutDirty?.();
    }
    const anim = this.getPreferredVisualAnimationGroup();
    this.recordVisualAnimationSelection(anim);
    if (anim && this.isDynamicVisualAnimationGroup(anim)) {
      const boundsSafety = this.validateAnimationBounds(anim);
      if (boundsSafety.pass) {
        if (!keepClips) {
          this.retainSelectedVisualAnimationResources(anim);
        }
        this.disableLoopedAnimation();
        anim.play(true);
      } else {
        console.warn('[SageAnimation] rejected unsafe animation', {
          modelName: this.modelName,
          spawnId: this.spawnEntry.__spireSpawnId ?? this.spawn.id,
          animation: anim.name,
          boundsSafety,
        });
        this.animationHeadOrientationRejected =
          boundsSafety.headOrientationPass === false;
        this.applyAnimationBoundsFallback();
      }
    } else if (!this.applyStaticAnimationPose()) {
      this.applyNeutralSkeletonPose();
    }
    this.normalizeAnimatedGroundPose();
    if (!schedulePostInitialize) {
      return;
    }
    const initializedRoot = this.rootNode;
    this.postInitializeTimer = setTimeout(() => {
      this.postInitializeTimer = null;
      if (
        this.disposed ||
        !initializedRoot ||
        this.rootNode !== initializedRoot ||
        initializedRoot.isDisposed?.()
      ) {
        return;
      }
      this.normalizeAnimatedGroundPose();
      initializedRoot.refreshBoundingInfo?.(true, true);
      this.playAnimation();
      this.normalizeAnimatedGroundPose();
    }, 1000);
  }

  applyStaticAnimationPose() {
    if (this.disposed || !this.rootNode) {
      return false;
    }
    if (this.restingPoseApplied) {
      return true;
    }
    const animationGroup = this.getPreferredVisualAnimationGroup();
    if (!animationGroup?.targetedAnimations?.length) {
      return this.applyNeutralSkeletonPose();
    }
    const from = Number(animationGroup.from ?? 0);
    const to = Number(animationGroup.to ?? from);
    const frame = Number.isFinite(from) && Number.isFinite(to)
      ? from + (to - from) * 0.37
      : 0;
    let appliedTargetCount = 0;
    let maxValueDelta = 0;
    for (const targetedAnimation of animationGroup.targetedAnimations) {
      const animation = targetedAnimation.animation;
      const target = targetedAnimation.target;
      const path = animation?.targetPropertyPath ?? [];
      if (!target || path.length === 0 || typeof animation.evaluate !== 'function') {
        continue;
      }
      let owner = target;
      for (let index = 0; index < path.length - 1; index++) {
        owner = owner?.[path[index]];
      }
      const property = path[path.length - 1];
      if (!owner || owner[property] === undefined) {
        continue;
      }
      const previousValue = owner[property];
      const value = animation.evaluate(frame);
      const previousComponents = previousValue?.asArray?.() ??
        previousValue?.toArray?.() ??
        (Number.isFinite(previousValue) ? [previousValue] : []);
      const nextComponents = value?.asArray?.() ??
        value?.toArray?.() ??
        (Number.isFinite(value) ? [value] : []);
      for (
        let index = 0;
        index < Math.min(previousComponents.length, nextComponents.length);
        index++
      ) {
        maxValueDelta = Math.max(
          maxValueDelta,
          Math.abs(nextComponents[index] - previousComponents[index])
        );
      }
      if (previousValue?.copyFrom && value) {
        previousValue.copyFrom(value);
      } else {
        owner[property] = value?.clone?.() ?? value;
      }
      target.markAsDirty?.(property);
      appliedTargetCount++;
    }
    this.synchronizeSkeletonPose();
    this.previewAnimationDeferred = false;
    this.staticPreviewPoseApplied = appliedTargetCount > 0 &&
      (maxValueDelta > 0.00001 || animationGroup === this.restingPose);
    this.staticPreviewPoseTargetCount = appliedTargetCount;
    this.staticPreviewPoseMaxDelta = maxValueDelta;
    if (this.staticPreviewPoseApplied) {
      // Props such as boxes and vases have break clips but no moving idle.
      // Only keep a stationary pose after releasing the instance's clips.
      this.restingPoseApplied = animationGroup === this.restingPose &&
        !this.isDynamicVisualAnimationGroup(animationGroup);
      this.restingPose = null;
      this.releaseStaticAnimationResources();
    }
    return this.staticPreviewPoseApplied;
  }

  releaseStaticAnimationResources() {
    // Bulk zone previews keep one live animation per model and pose duplicate
    // NPCs at a representative frame. Once that frame has been applied, their
    // cloned animation groups are no longer needed and otherwise dominate both
    // scene bookkeeping and memory in spawn-heavy zones.
    for (const animationGroup of this.animationGroups) {
      animationGroup?.stop?.();
      animationGroup?.dispose?.();
    }
    this.animationGroups = [];
    this.animationMap = {};
    this.animatables = [];
    if (this.instanceContainer) {
      this.instanceContainer.animationGroups = [];
    }
  }

  retainSelectedVisualAnimationResources(selectedAnimationGroup) {
    if (!selectedAnimationGroup || this.animationGroups.length <= 1) {
      return;
    }
    let disposedGroupCount = 0;
    for (const animationGroup of this.animationGroups) {
      if (animationGroup === selectedAnimationGroup) {
        continue;
      }
      animationGroup?.stop?.();
      animationGroup?.dispose?.();
      disposedGroupCount++;
    }
    this.animationGroups = [selectedAnimationGroup];
    this.animationMap = mapAnimations(this.animationGroups);
    this.animatables = [];
    this.animationResourcePrunedCount =
      Number(this.animationResourcePrunedCount ?? 0) + disposedGroupCount;
    if (this.instanceContainer) {
      this.instanceContainer.animationGroups = this.animationGroups;
    }
  }

  async promoteToLiveAnimation() {
    if (this.disposed || !this.rootNode) {
      return false;
    }
    const existingAnimation = this.getPreferredVisualAnimationGroup();
    if (existingAnimation && this.isDynamicVisualAnimationGroup(existingAnimation)) {
      this.startInitialAnimation({ schedulePostInitialize: false });
      return true;
    }
    if (this.restingPoseApplied || this.nativePoseOnly || this.animationBoundsRejected) {
      return false;
    }
    if (this.selectedAnimationPromotionPromise) {
      return this.selectedAnimationPromotionPromise;
    }

    this.selectedAnimationPromotionPromise = (async () => {
      const modelVariation = this.loadedModelVariation ?? this.modelName;
      const assetContainer =
        await window.gameController?.SpawnController?.getAssetContainer?.(
          modelVariation
        );
      if (!assetContainer || this.disposed || !this.rootNode) {
        this.selectedAnimationPromotionFailed = true;
        return false;
      }

      const temporaryInstance = window.gameController.SpawnController
        .instantiateSpawnModel(modelVariation, assetContainer);
      const animationGroups = [...(temporaryInstance.animationGroups ?? [])];
      const animationRetargeting = retargetDetachedAnimationTargets(
        animationGroups,
        [this.rootNode, ...(this.rootNode.getDescendants?.(false) ?? [])]
      );
      const animationVitality = inspectAnimationSetVitality(animationGroups);
      const canPromote =
        animationGroups.length > 0 &&
        animationRetargeting.unresolvedTargetCount === 0 &&
        animationVitality.dynamicGroupCount > 0;

      if (!canPromote) {
        for (const animationGroup of animationGroups) {
          animationGroup?.dispose?.();
        }
        temporaryInstance.animationGroups = [];
        temporaryInstance.dispose?.();
        this.selectedAnimationPromotionFailed = true;
        return false;
      }

      // The cloned roots and skeletons are temporary; only their animation
      // groups are retained after all targets have been deterministically
      // rebound to this spawn's existing nodes.
      temporaryInstance.animationGroups = [];
      temporaryInstance.dispose?.();
      this.animationGroups = animationGroups;
      this.animationMap = mapAnimations(animationGroups);
      this.animationRetargeting = animationRetargeting;
      if (this.instanceContainer) {
        this.instanceContainer.animationGroups = animationGroups;
      }
      this.staticPreviewPoseApplied = false;
      this.selectedAnimationPromoted = true;
      this.selectedAnimationPromotionFailed = false;
      this.startInitialAnimation({ schedulePostInitialize: false });
      return true;
    })();

    try {
      return await this.selectedAnimationPromotionPromise;
    } finally {
      this.selectedAnimationPromotionPromise = null;
    }
  }

  demoteSelectedLiveAnimation() {
    if (!this.selectedAnimationPromoted) {
      return false;
    }
    const applied = this.applyStaticAnimationPose();
    this.selectedAnimationPromoted = false;
    return applied;
  }

  enableLoopedAnimation() {
    this.animationMap[this.loopedAnimation]?.play(
      this.loopedAnimation !== AnimationNames['Shuffle Feet']
    );
    this.animating = true;
  }

  disableLoopedAnimation(removeAnimatables = false) {
    if (removeAnimatables) {
      const startIdx =
        window.gameController.currentScene._activeAnimatables.findIndex(
          (ag) => this.animatables[0] === ag
        );
      if (startIdx > -1) {
        window.gameController.currentScene._activeAnimatables.splice(
          startIdx,
          this.animatables.length
        );
      }
    }

    this.animationMap[this.loopedAnimation]?.stop();
    this.animating = false;
  }

  swapLoopedAnimation(newIdx) {
    if (
      newIdx === this.loopedAnimation &&
      this.animationMap[newIdx]?.isPlaying
    ) {
      return;
    }
    this.disableLoopedAnimation();
    this.loopedAnimation = newIdx;
    this.enableLoopedAnimation();
  }

  playAnimation(idx, _speed = 0) {
    if (!this.rootNode.isEnabled()) {
      return;
    }

    const anim = this.getPreferredVisualAnimationGroup();

    if (anim && this.isDynamicVisualAnimationGroup(anim)) {
      this.disableLoopedAnimation();
      anim.play(true);
      this.normalizeAnimatedGroundPose();
    } else {
      if (!this.applyStaticAnimationPose()) {
        this.applyNeutralSkeletonPose();
      }
      this.normalizeAnimatedGroundPose();
    }
  }

  dispose() {
    this.disposed = true;
    this.selectedAnimationPromotionPromise = null;
    if (this.postInitializeTimer !== null) {
      clearTimeout(this.postInitializeTimer);
      this.postInitializeTimer = null;
    }
    this.disposeNameplate();
    const rootNode = this.rootNode;
    this.rootNode = null;
    // instantiateModelsToScene returns ownership of its root nodes, cloned
    // skeletons and cloned animation groups. Disposing only the visible root
    // leaves the latter two registered with the scene across zone changes.
    this.instanceContainer?.dispose?.();
    this.instanceContainer = null;
    this.effectMaterial?.dispose(false, true);
    this.effectMaterial = null;
    for (const material of this.guideMaterials?.values() ?? []) material.dispose();
    this.guideMaterials = null;
    if (rootNode && !rootNode.isDisposed?.()) {
      rootNode.dispose();
    }
    this.animationGroups = [];
    this.animationMap = {};
    this.animatables = [];
    this.instance?.dispose();
    this.instance = null;
  }

  disposeNameplate() {
    this.nameplateMesh?.dispose?.();
    this.nameplateMesh = null;
  }

  createNameplate({ validationRepresentative = false } = {}) {
    if (!this.isNameplateEligible()) {
      this.nameplateRequired = false;
      this.nameplateValidationRepresentative = false;
      this.previewNameplateDeferred = false;
      this.disposeNameplate();
      return;
    }
    this.nameplateRequired = true;
    this.nameplateValidationRepresentative = validationRepresentative === true;
    this.previewNameplateDeferred = false;
    if (
      typeof DynamicTexture !== 'function' ||
      typeof StandardMaterial !== 'function' ||
      !MeshBuilder?.CreatePlane
    ) {
      return;
    }

    this.disposeNameplate();

    const textLines = this.getNameplateLines();
    if (!textLines.length) {
      return;
    }

    this.nameplateMesh = createSpawnNameplate(
      this.rootNode,
      this.metadata?.spawn ?? this.spawnEntry,
      textLines
    );
    this.updateNameplatePosition();
  }

  // eslint-disable-next-line
  updateTextures() {}
}
