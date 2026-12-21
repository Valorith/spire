import { mat4 } from 'gl-matrix';
import { Accessor, WebIO } from '@gltf-transform/core';
import {
  ALL_EXTENSIONS,
  KHRMaterialsSpecular,
  KHRMaterialsUnlit,
} from '@gltf-transform/extensions';
import { Document } from '@gltf-transform/core';
import { ShaderType } from './materials/material';
import {
  createAssetWriter,
  getEQFile,
  getEQFileExists,
  getEQRootDir,
} from '../util/fileHandler';
import {
  PREVIEW_CHARACTER_MODEL_CACHE_VERSION,
  VERSION,
  ZONE_VERSION,
} from '../model/constants';
import { fragmentNameCleaner } from '../util/util';
import { characterMaterialGroups, characterMeshes } from '../util/character-geometry';
import { S3DAnimationWriter, animationMap } from '../util/animation-helper';
import { sharedCharacterAnimations } from './animation/animation';
import { EQGDecoder } from '../eqg/eqg-decoder';
import { PFSArchive } from '../pfs/pfs';
import { Sound } from './sound/sound';
import { Wld, WldType } from './wld/wld';
import { luclinParts } from './luclin-parts';
import { ActorType } from './animation/actor';
import { globals } from '../globals';
import { optimizeBoundingBoxes } from './bsp/region-utils';
import {
  getCharacterHeadOrientationPolicy,
} from '../util/character-texture-orientation';
import {
  getCharacterAnimationCompatibility,
  sharedAnimationArchive,
  STATIC_POSE_ONLY_CHARACTER_MODELS,
} from '../util/character-animation-policy';
import { archiveYield } from '../util/archive-yield';
import { FastGlbBuilder } from '../util/fast-glb';

const io = new WebIO().registerExtensions(ALL_EXTENSIONS);

const yieldToBrowser = () => new Promise((resolve) => setTimeout(resolve, 0));

const isSpirePreview = () => !!globals.characterWorker || (
  typeof window !== 'undefined' && !!window.__spireSagePreview
);

const getActiveSettings = () =>
  globals.gameController?.settings ??
  (typeof window !== 'undefined' ? window.gameController?.settings : null) ??
  {};

const shouldBuildRegionMetadata = () => {
  if (!isSpirePreview()) {
    return true;
  }
  const settings = getActiveSettings();
  return settings.showRegions === true;
};

const isCharacterArchive = (fileName) =>
  /_chr\d*\.s3d$/i.test(fileName) || /^global.*_chr\d*\.s3d$/i.test(fileName);

const isZoneObjectArchive = (fileName) => /_obj\d*\.s3d$/i.test(fileName);

const readWorld = async (handle, name) => {
  const file = await handle.getFile();
  const archive = new PFSArchive();
  archive.openFromFile(await file.arrayBuffer());
  return new Wld(archive.getFile(`${name}.wld`), `${name}.wld`);
};

const buildZoneRegions = async (wld, reportProgress) => {
  const tree = wld.bspTree;
  if (!tree?.nodes.some((node) => node.region?.regionType?.regionTypes?.length)) return [];
  tree.constructRegions(wld);
  const toScene = ([x, y, z]) => [x, z, y];
  return optimizeBoundingBoxes(tree.leafNodes.map((leaf) => ({
    region   : leaf.region.regionType,
    minVertex: toScene(leaf.boundingBoxMin),
    maxVertex: toScene(leaf.boundingBoxMax),
    center   : toScene(leaf.center),
  })), reportProgress);
};

// Zones converted with Show Regions off have no BSP boxes in their cache.
// Read just the zone WLD on demand, without reconverting textures or models.
export const readZoneRegions = async (name) => {
  const root = getEQRootDir();
  if (!root || !/^[a-z0-9_-]+$/i.test(name)) return [];
  const handle = await root.getFileHandle(`${name}.s3d`).catch(() => null);
  return handle ? buildZoneRegions(await readWorld(handle, name), false) : [];
};

// Resolve tracks directly when the donor has never been opened. Share just
// the animation lookup across consumers of the same client and archive.
const sharedTracksByRoot = new WeakMap();
const loadSharedTracks = async (root, name) => {
  const wld = await readWorld(await root.getFileHandle(`${name}.s3d`), name);
  const rigs = new Map(wld.skeletons
    .filter((rig) => Object.values(animationMap).includes(rig?.modelBase))
    .map((rig) => [rig.modelBase, rig]));
  for (const track of wld.tracks) {
    if (track.isPoseAnimation) continue;
    if (!track.isNameParsed) track.parseTrackData();
    rigs.get(track.modelName)?.addTrackData(track);
  }
  // Keep the shared clips independent of the world, meshes and file reader.
  return new Map([...rigs].map(([key, rig]) => [key, sharedCharacterAnimations(rig.animations)]));
};

const getSharedAnimations = async (source, boneCount) => {
  const root = getEQRootDir();
  if (!root) return null;
  if (!sharedTracksByRoot.has(root)) sharedTracksByRoot.set(root, new Map());
  const cache = sharedTracksByRoot.get(root);
  const archive = sharedAnimationArchive(source, boneCount);
  if (!cache.has(archive)) {
    cache.set(archive, loadSharedTracks(root, archive).catch(() => {
      cache.delete(archive);
      return null;
    }));
  }
  return (await cache.get(archive))?.get(source);
};

const shouldSkipPreviewImages = (fileName, zoneName) =>
  isSpirePreview() &&
  fileName !== `${zoneName}.s3d` &&
  !isCharacterArchive(fileName) &&
  !isZoneObjectArchive(fileName);

const getImageProcessor = async () => {
  if (globals.characterWorker) return globals.characterWorker;
  if (typeof window !== 'undefined' && window.imageProcessor) {
    return window.imageProcessor;
  }
  const { imageProcessor } = await import('../../../src/util/image/image-processor');
  return imageProcessor;
};


export class S3DDecoder {
  /** @type {import('../model/file-handle').EQFileHandle} */
  #fileHandle = null;

  /**
   * @type {[Wld]}
   */
  wldFiles = [];

  /**
   * @type {Sound}
   */
  sound = null;

  /**
   *
   * @type {PFSArchive}
   */
  pfsArchive;

  gequip = false;

  constructor(fileHandle, options = {}) {
    this.#fileHandle = fileHandle;
    this.assetWriter = options.assetWriter ?? createAssetWriter(fileHandle?.rootFileHandle);
    this.options = options;
    this.targetExported = false;
  }

  // Dedicated player archives reuse the classic bitmap names with different
  // UV layouts. Keep the material names intact for face and equipment logic.
  archiveTexturePrefix(archive, name) {
    if (/^global4?_chr\.(?:s3d|wld)$/i.test(archive) &&
      this.options.classicFaceModels?.includes(name.slice(0, 3).toLowerCase())) {
      return 'classic_';
    }
    // These bitmaps have different content under identical filenames in
    // neighboring archives. Preserve the archive's texture and UV pairing.
    const source = archive?.toLowerCase().replace(/\.(s3d|wld)$/, '');
    if ((this.options.targetItem || this.options.sharedDoorArchive) && source) {
      return `${source}__`;
    }
    // Acrylia's two Grimling sets also share names. The gargoyle eye
    // bitmap is identical but uses different alpha in Kael and Befallen.
    const sharedSkin = /^(?:(?:wol|ske|sea|sif|dml|gm[fmn]|gol)[a-z]{2,3}\d{4}|garhe0004|chr_eye\d+)$/i;
    const sharedProp = /^(?:gnom(?:deck|sh)\d*|binside|boatbot|barrel(?:top|side)g|wagon(?:top|frnt|side|bak)|cartwheel)$/i;
    const spiritRobe = source === 'sif_chr' && /^slk04\d\d$/i.test(name);
    if (source && /_(chr|obj)\d*$/.test(source) &&
        (spiritRobe || sharedSkin.test(name) || sharedProp.test(name))) {
      return `${source}__`;
    }
    return '';
  }

  requestedMesh(name) {
    // Item numbers share prefixes. IT6 must never import IT60 through IT69.
    if (this.options.targetItem) return name.toLowerCase() === `${this.options.targetItem}_actordef`;
    if (this.options.targetObjects) {
      return this.options.targetObjects.has(name.toLowerCase());
    }
    if (this.options.classicVariantsOnly) {
      return this.options.classicFaceModels.includes(name.slice(0, 3).toLowerCase()) &&
        /^[a-z0-9]{3}(?:01|he\d\d)(?:_|$)/i.test(name);
    }
    return !this.options.targetCharacter || name.toLowerCase().startsWith(this.options.targetCharacter);
  }

  /**
   *
   * @param {FileSystemHandle} file
   */
  async processS3D(file, skipImages = false) {
    console.log('Processing S3D: ', file.name, 'Skip Images: ', skipImages);
    const arrayBuffer = await file.arrayBuffer();
    this.assetWriter.assertCurrent();
    this.pfsArchive = new PFSArchive();
    if (!this.pfsArchive.openFromFile(arrayBuffer)) {
      throw new Error(`Invalid or incomplete archive ${file.name}`);
    }
    this.files = {};
    const images = [];
    const requestedImages = new Map();
    const staticActors = this.options.targetItem || this.options.targetObjects;
    const selective = this.options.classicVariantsOnly || this.options.targetCharacter || staticActors;
    // Preprocess images
    this.shaderMap = {};
    // Read the material lists before inflating any bitmaps. A single model
    // refresh only needs that rig's textures and its appearance alternatives.
    const names = Array.from(this.pfsArchive.files.keys());
    if (selective) names.sort((a, b) => Number(b.endsWith('.wld')) - Number(a.endsWith('.wld')));
    for (const fileName of names) {
      if (selective && !fileName.endsWith('.wld') && !requestedImages.has(fileName.split('.')[0])) {
        if (staticActors) {
          continue;
        }
        const variant = this.options.classicVariantsOnly
          ? /^(?:clk|[a-z0-9]{3}he)/i.test(fileName)
          : fileName.startsWith(this.options.targetCharacter) ||
            (this.options.targetCharacter === 'wolmesh' && fileName.startsWith('wol')) ||
            (this.options.targetCharacter === 'gom' && fileName.startsWith('gol'));
        if (!variant) continue;
      }
      this.files[fileName] = this.pfsArchive.getFile(fileName);

      if (fileName.endsWith('.wld')) {
        console.log(`Processing WLD file - ${fileName}`);
        const wld = new Wld(this.files[fileName], fileName);
        if (selective) {
          const needed = new Set(wld.meshes.filter((mesh) => this.requestedMesh(mesh.name)));
          // A static actor may point to a differently named mesh, e.g.
          // LAUNCH_ACTORDEF references OGLAUNCH101 in Iceclad.
          for (const actor of wld.objects) {
            if (actor.actorType === ActorType.STATIC && this.requestedMesh(actor.name)) {
              const mesh = actor.fragments[0]?.reference;
              if (mesh) needed.add(mesh);
            }
          }
          for (const rig of wld.skeletons) {
            if (rig.modelBase !== this.options.targetCharacter) continue;
            for (const mesh of rig.meshes.concat(rig.secondaryMeshes)) needed.add(mesh);
          }
          for (const mesh of needed) {
            for (const group of mesh.materialGroups) {
              const mat = mesh.materialList.materialList[group.materialIndex];
              for (const bitmap of mat.bitmapInfo?.reference?.bitmapNames ?? []) {
                // The WLD name is referenced by the material. The file name
                // identifies the bytes in the archive. LSK uses SKE files
                // which would overwrite the separate classic skeleton's art.
                const source = bitmap.fileName.split('.')[0].toLowerCase();
                const names = requestedImages.get(source) ?? new Set();
                names.add(bitmap.name.toLowerCase());
                requestedImages.set(source, names);
              }
            }
          }
        }
        for (const mat of wld.materialList.flatMap((ml) => ml.materialList)) {
          for (const bitmapName of mat.bitmapInfo?.reference?.bitmapNames ??
            []) {
            if (this.shaderMap[bitmapName.fileName.toLowerCase()]) {
              continue;
            }
            this.shaderMap[bitmapName.fileName.toLowerCase()] = mat.shaderType;
          }
        }
        this.wldFiles.push(wld);
      }

      if (fileName.endsWith('.bmp') || fileName.endsWith('.dds')) {
        const stem = fileName.slice(0, -4);
        const aliases = requestedImages.get(stem) ?? [stem];
        for (const alias of aliases) {
          const imageName = this.archiveTexturePrefix(file.name, alias) + alias + fileName.slice(-4);
          const data = this.files[fileName].buffer;
          // The image worker takes ownership of each transferred buffer.
          images.push({ name: imageName, sourceName: fileName, data: aliases.size > 1 ? data.slice(0) : data });
        }
        if (this.options.rawImageWrite) {
          await this.assetWriter.write('textures', fileName
            .replace('.bmp', '.dds').toLowerCase(), this.files[fileName].buffer);
        }
        continue;
      }
    }

    // Read just the additional appearances. Importing a second skeleton here
    // would replace the selected rig and its animation tracks.
    for (const { file: supplement, pattern } of this.options.supplementalTextures ?? []) {
      const archive = new PFSArchive();
      archive.openFromFile(await supplement.arrayBuffer());
      for (const name of archive.files.keys()) {
        if (!pattern.test(name)) continue;
        // Both .bmp and .dds become the same .png. Preserve the rig's own
        // artwork and put missing skins beside it, including split heads.
        const stem = name.slice(0, -4);
        const imageName = this.archiveTexturePrefix(file.name, stem) + name;
        if (this.pfsArchive.files.has(stem + '.bmp') || this.pfsArchive.files.has(stem + '.dds')) continue;
        images.push({ name: imageName, sourceName: name, data: archive.getFile(name).buffer });
      }
    }
    for (const image of images) {
      image.shaderType = this.shaderMap[image.sourceName];
    }
    // A targeted worker job exports from the parsed WLD. Let the raw
    // archive and bitmaps go before building the animation graph.
    if (globals.characterWorker) {
      this.pfsArchive = null;
      this.files = null;
    }
    console.log(`Processed - ${file.name}`);
    if (this.options.rawImageWrite) {
      console.log('Using raw image write');
    } else if (!skipImages && images.length) {
      const imageProcessor = await getImageProcessor();
      await imageProcessor.parseImages(images, { writer: this.assetWriter, forceWrite: this.options.forceWrite, archive: file.name });
      console.log(`Done processing images ${file.name} - ${images.length}`);
    }
  }

  async exportSkinnedMeshes(
    wld,
    meshes,
    name,
    skeleton,
    path,
    isCharacterAnimation,
    boneIdx = -1
  ) {
    for (const mesh of meshes) {
      const material = mesh.materialList;
      const rawBaseName = (name || mesh.name).split('_')[0].toLowerCase();
      const primarySkeletonAlias =
        path === 'models' &&
        mesh === skeleton?.meshes?.[0] &&
        !/^[a-z0-9]{3}he\d\d$/.test(rawBaseName) &&
        /^[a-z0-9]{3}$/i.test(`${skeleton?.modelBase ?? ''}`)
          ? skeleton.modelBase.toLowerCase()
          : null;
      const characterAlias = path === 'models'
        ? rawBaseName.match(/^([a-z0-9]{3})(?:mesh|(?:[a-z0-9]{3})?bod)$/)?.[1]
        : null;
      // FISHE00 through FISHE03 are complete fish. Export them as animated
      // bodies, distinct from the old pose-only head files in existing caches.
      const fish = path === 'models' && /^fishe0[0-3]$/.test(rawBaseName);
      // The Luclin skeleton and wolf are requested by mesh name, distinct
      // from the classic three-letter rigs in other archives.
      const byMeshName = this.options.targetCharacter === rawBaseName;
      const baseName = fish
        ? (rawBaseName === 'fishe00' ? 'fis' : `fis${rawBaseName.slice(-2)}`)
        : byMeshName ? rawBaseName : primarySkeletonAlias ?? characterAlias ?? rawBaseName;
      if (!this.requestedMesh(baseName)) {
        continue;
      }
      const scrubbedName = material.name.split('_')[0].toLowerCase();
      const glb = new FastGlbBuilder(scrubbedName);
      const secondary = /he\d+/.test(baseName);
      // Do not let generation order decide whether a known compact rig gets
      // its native pose. Without this marker, a cached GLB can be loaded as a
      // playable character even though it contains POS only, leaving the body
      // folded or in a T-pose at runtime.
      let nativePoseOnly =
        !secondary && STATIC_POSE_ONLY_CHARACTER_MODELS.has(baseName);
      let animationCompatibility = null;

      // Spire reads shared tracks directly from the matching client archive.
      // Serializing that rig again can upload over 70 MB for one character.
      // Preserve the sidecar for standalone exports and nonstandard donors.
      if (!secondary && Object.values(animationMap).includes(baseName)) {
        const source = sharedAnimationArchive(baseName, skeleton.skeleton.length);
        const direct = isSpirePreview() && wld.name.toLowerCase() === `${source}.wld`;
        if (
          !direct && (this.options.forceWrite ||
            !(await getEQFileExists('data', `${baseName}-animations.json`)))
        ) {
          globals.GlobalStore.actions.setLoadingText(
            `Writing shared animations for ${baseName}`
          );
          await this.assetWriter.write(
            'data',
            `${baseName}-animations.json`,
            JSON.stringify(skeleton.serializeAnimations())
          );
        }
      }
      // We need to map this to another skeleton supplied from those other models
      // e.g. ELM maps to a lot of different
      const rigName = baseName === `${skeleton.modelBase}01` ? skeleton.modelBase : baseName;
      const animationSource = animationMap[rigName];
      if (animationSource && !secondary && !nativePoseOnly) {
        // Classic and newer rigs can share a model code. A cached donor
        // alone can give the 25-bone BGM tracks from a 104-bone ELM.
        const existingAnimations =
          wld.skeletons.find((s) => s.modelBase === animationSource)?.animations ??
          (await getSharedAnimations(animationSource, skeleton.skeleton.length)) ??
          (await (globals.characterWorker
            ? globals.characterWorker.readAnimations(animationSource)
            : getEQFile('data', `${animationSource}-animations.json`, 'json')));
        if (existingAnimations) {
          animationCompatibility = getCharacterAnimationCompatibility({
            targetPoseTracks:
              skeleton.animations.pos?.tracksCleanedStripped,
            donorPoseTracks:
              existingAnimations.pos?.tracksCleanedStripped,
            nativeAnimationKeys: Object.keys(skeleton.animations),
          });
          nativePoseOnly = animationCompatibility.useNativePoseOnly;
          if (animationCompatibility.canShareTracks) {
            for (const [key, value] of Object.entries(existingAnimations)) {
              if (!skeleton.animations[key]) {
                skeleton.animations[key] = {
                  ...value,
                  animModelBase: rigName,
                };
              }
            }
          }
        } else {
          console.log(
            `Unmet dependency for animations for ${baseName}. Wanted ${animationSource}`
          );
        }
      }

      const node = glb.addNode(scrubbedName, {
        extras: {
          secondaryMeshes: skeleton.secondaryMeshes.length,
          // In WLD, HE00 may contain a robe, wings or most of the body.
          // Head materials on the main mesh do not make this part optional.
          spireFixedAttachments: mesh.fixed === true,
          spireCharacterSource: wld.name.toLowerCase().replace(/\.wld$/, '.s3d'),
          spireTargetedCharacter: !!this.options.targetCharacter,
          spireHasSplitMesh: path === 'models' && !fish && !mesh.fixed && !secondary && skeleton.meshes.some((part) =>
            part.name.split('_')[0].toLowerCase() === `${baseName.slice(0, 3)}he00`
          ),
          spireMeshPartCount: mesh.parts?.length ?? 1,
          spireCharacterModelCacheVersion:
            PREVIEW_CHARACTER_MODEL_CACHE_VERSION,
          spireNativePoseOnly: nativePoseOnly,
          spireAnimationExactBoneCoverage:
            animationCompatibility?.exactCoverage ?? null,
        },
      });

      if (baseName === 'eye' && mesh.rigidJoints && mesh.parts[0].maxDistance > 0) {
        // This rigid sphere is authored facing sideways at a radius of
        // about 22.6. Fit its diameter to the default spawn size of six.
        const scale = 3 / mesh.parts[0].maxDistance;
        const eyeOrigin = glb.addNode('eye-origin', {
          rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
          scale: [scale, scale, scale],
        });
        glb.addNodeChild(eyeOrigin, node);
        glb.addSceneChild(eyeOrigin);
      } else {
        glb.addSceneChild(node);
      }

      const equipment = isSpirePreview() && path === 'models'
        ? await luclinParts(getEQRootDir(), baseName, skeleton, async (images) => {
          const processor = await getImageProcessor();
          await processor.parseImages(images, { writer: this.assetWriter, forceWrite: this.options.forceWrite });
        }).catch((error) => {
          console.warn('Could not load optional Luclin equipment', baseName, error);
          return { parts: [], tips: [] };
        })
        : { parts: [], tips: [] };
      const parts = [...(mesh.parts ?? [mesh]), ...equipment.parts];
      const materials = this.getFastMaterials(
        material.materialList.concat(equipment.parts.flatMap((part) =>
          part.materialGroups.map((group) => part.materialList.materialList[group.materialIndex]))),
        glb,
        { archive: wld.name }
      );
      const primitiveMap = {};

      for (const { part, group: mat, start, joints: boneIndices } of characterMaterialGroups({ ...mesh, parts })) {
        const matName = part.materialList.materialList[mat.materialIndex].name;
        const gltfMat = materials[matName];
        if (gltfMat === undefined) {
          console.warn(`S3D model had no material link ${matName}`);
          continue;
        }
        const headOrientation = getCharacterHeadOrientationPolicy(matName);
        glb.mergeMaterialExtras(gltfMat, {
          ...(part.appearance && { spireAppearance: part.appearance }),
          spireCharacterHead   : headOrientation.isCharacterHead,
          spireSkinnedVFlipped : true,
          spireRuntimeHeadVFlipped:
            headOrientation.runtimeTextureVFlipped,
        });

        let sharedPrimitive = primitiveMap[matName];
        if (!sharedPrimitive) {
          sharedPrimitive = primitiveMap[matName] = {
            materialIdx : gltfMat,
            indices     : [],
            joints      : [],
            vecs        : [],
            normals     : [],
            uv          : [],
          };
        }

        const { indices: outIndices, joints: outJoints, vecs, normals, uv } = sharedPrimitive;
        const cx = part.center[0], cy = part.center[1], cz = part.center[2];
        const pVerts = part.vertices;
        const pNorms = part.normals;
        const pUvs = part.textureUvCoordinates;
        const pIndices = part.indices;
        for (let i = 0; i < mat.polygonCount; i++) {
          const idc = pIndices[start + i];
          const i1 = idc.v1, i2 = idc.v2, i3 = idc.v3;
          const b1 = boneIdx !== -1 ? boneIdx : boneIndices[i1];
          const b2 = boneIdx !== -1 ? boneIdx : boneIndices[i2];
          const b3 = boneIdx !== -1 ? boneIdx : boneIndices[i3];
          const v1 = pVerts[i1], v2 = pVerts[i2], v3 = pVerts[i3];
          const n1 = pNorms[i1], n2 = pNorms[i2], n3 = pNorms[i3];
          const u1 = pUvs[i1], u2 = pUvs[i2], u3 = pUvs[i3];

          const ln = outIndices.length;
          // Reversed winding order matches the original post-pass swap.
          outIndices.push(ln + 2, ln + 1, ln);
          outJoints.push(b1, 0, 0, 0, b2, 0, 0, 0, b3, 0, 0, 0);
          vecs.push(
            -(v1[0] + cx), v1[2] + cz, v1[1] + cy,
            -(v2[0] + cx), v2[2] + cz, v2[1] + cy,
            -(v3[0] + cx), v3[2] + cz, v3[1] + cy,
          );
          // Double X-negation cancels out cleanly.
          normals.push(
            n1[0], n1[2], n1[1],
            n2[0], n2[2], n2[1],
            n3[0], n3[2], n3[1],
          );
          uv.push(
            u1[0], -u1[1],
            u2[0], -u2[1],
            u3[0], -u3[1],
          );
        }
      }

      const meshPrimitives = [];
      for (const { materialIdx, indices, vecs, normals, uv, joints } of Object.values(primitiveMap)) {
        const primIndices = glb.addAccessor(new Uint16Array(indices), 'SCALAR', 'indices');
        const primPositions = glb.addAccessor(new Float32Array(vecs), 'VEC3', 'attributes', { withMinMax: true });
        const primNormals = glb.addAccessor(new Float32Array(normals), 'VEC3', 'attributes');
        const primJoints = glb.addAccessor(new Uint16Array(joints), 'VEC4', 'attributes');
        const weights = new Float32Array(joints.length);
        for (let i = 0; i < weights.length; i += 4) weights[i] = 1;
        const primWeights = glb.addAccessor(weights, 'VEC4', 'attributes');
        const primUv = glb.addAccessor(new Float32Array(uv), 'VEC2', 'attributes');
        meshPrimitives.push({
          attributes: {
            POSITION: primPositions,
            NORMAL: primNormals,
            TEXCOORD_0: primUv,
            JOINTS_0: primJoints,
            WEIGHTS_0: primWeights,
          },
          indices: primIndices,
          material: materialIdx,
        });
      }
      const gltfMesh = glb.addMesh(baseName, meshPrimitives);

      const animWriter = new S3DAnimationWriter(glb);
      const skeletonNodes = animWriter.addNewSkeleton(skeleton);

      if (isCharacterAnimation) {
        animWriter.applyAnimationToSkeleton(
          skeleton,
          'pos',
          isCharacterAnimation,
          true,
          skeletonNodes
        );
      }

      if (!secondary) {
        // A single playable rig can have 70+ clips. Let the editor render
        // between them without dropping tracks from the cached model.
        const yieldIfBusy = isCharacterAnimation && isSpirePreview() && !globals.characterWorker && archiveYield(this.assetWriter);
        for (const animationKey of Object.keys(skeleton.animations)) {
          animWriter.applyAnimationToSkeleton(
            skeleton,
            animationKey,
            isCharacterAnimation,
            false,
            skeletonNodes
          );
          if (yieldIfBusy) await yieldIfBusy();
        }
      }

      for (const { name: tipName, parent, pose } of equipment.tips) {
        const [x, y, z] = pose.translation;
        const [qx, qy, qz, qw] = pose.rotation;
        const joint = glb.addNode(tipName, {
          translation: [-x, z, -y],
          rotation: [-qx, qz, qy, qw],
          scale: [pose.scale, pose.scale, pose.scale],
        });
        glb.addNodeChild(skeletonNodes[parent], joint);
        skeletonNodes.push(joint);
      }
      const skin = glb.addSkin('mesh-skeleton', skeletonNodes);

      glb.setNodeMesh(node, gltfMesh);
      glb.setNodeSkin(node, skin);
      glb.addNodeChild(node, skeletonNodes[0]);
      const bytes = glb.toGlb();

      await this.assetWriter.write(path, `${baseName}.glb`, bytes);
      if (path === 'models' && baseName === this.options.targetCharacter) {
        this.targetExported = true;
      }
      if (isSpirePreview() && /\d{2}$/.test(baseName)) {
        console.log(
          `[SageCharacterExport] wrote ${baseName}.glb from ${wld.name}:${mesh.name}`
        );
      }
    }
  }

  /**
 * @param {Wld} wld - The WLD file containing sky data
 * @param {boolean} [doExport=true] - Whether to perform the export
 * @param {string} [path='sky'] - Export path
 */
  async exportSky(wld, doExport = true, path = 'sky') {
    const skySkeletons = wld.skeletons;
    const skySkeletonMeshNames = new Set();
  
    skySkeletons.forEach(skeleton => {
      skeleton.skeleton.forEach(bone => {
        if (bone.meshReference?.mesh) {
          skySkeletonMeshNames.add(bone.meshReference.mesh.name);
        }
      });
    });

    // Get meshes not referenced by skeletons
    const skyMeshes = wld.meshes
      .filter(mesh => !skySkeletonMeshNames.has(mesh.name));

    // Gather materials from both skeletons and meshes
    const materialLists = wld.materialList;

    // Export layered sky meshes (LAYER#1_ and LAYER#3_)
    let layerIndex = 1;
    while (true) {
      const layerMeshes = skyMeshes.filter(mesh => 
        new RegExp(`LAYER${layerIndex}[13]_`).test(mesh.name)
      );

      if (layerMeshes.length === 0) {
        break;
      }

      if (doExport) {
        const name = `sky${layerIndex}`;
        const document = new Document(name);
        const buffer = document.createBuffer();
        const scene = document.createScene(name);
        const node = document.createNode(name).setTranslation([0, 0, 0]);
        scene.addChild(node);

        // Add materials
        const materials = await this.getMaterials(materialLists.flatMap(ml => ml.materialList), document, { unlit: true });

        // Process each mesh
        const gltfMesh = document.createMesh(name);
        node.setMesh(gltfMesh);
        for (const mesh of layerMeshes) {


          const primitiveMap = {};
          let polygonIndex = 0;

          for (const matGroup of mesh.materialGroups) {
            const matName = mesh.materialList.materialList[matGroup.materialIndex].name;
            const gltfMat = materials[matName];
            if (!gltfMat) {
              continue;
            }

            let prim = primitiveMap[matName];
            if (!prim) {
              prim = primitiveMap[matName] = {
                gltfPrim: document.createPrimitive(matName)
                  .setMaterial(gltfMat)
                  .setName(matName),
                indices: [],
                vecs   : [],
                normals: [],
                uv     : []
              };
              gltfMesh.addPrimitive(prim.gltfPrim);
            }

            for (let i = 0; i < matGroup.polygonCount; i++) {
              const idc = mesh.indices[polygonIndex];
              const idxArr = [idc.v1, idc.v2, idc.v3];
                      
              const [v1, v2, v3] = idxArr.map((idx) => mesh.vertices[idx]);
              const [n1, n2, n3] = idxArr.map((idx) => mesh.normals[idx]);
              const [u1, u2, u3] = idxArr.map(
                (idx) => mesh.textureUvCoordinates[idx]
              );
    
              const { vecs, normals, uv } = prim;
              const ln = prim.indices.length;
              const newIndices = [ln + 0, ln + 1, ln + 2];
              prim.indices.push(...newIndices);
              vecs.push(
                ...[v1, v2, v3].flatMap((v) => [
                  -1 * (v[0] + mesh.center[0]),
                  v[2] + mesh.center[2],
                  v[1] + mesh.center[1],
                ])
              );
              normals.push(...[n1, n2, n3].flatMap((v) => [v[0] * -1, v[2], v[1]]));
              uv.push(...[u1, u2, u3].flatMap((v) => [v[0], -1 * v[1]]));
              polygonIndex++;
            }
          }

          // Create accessors
          for (const [name, prim] of Object.entries(primitiveMap)) {
            prim.gltfPrim
              .setIndices(document.createAccessor()
                .setType(Accessor.Type.SCALAR)
                .setArray(new Uint16Array(prim.indices))
                .setBuffer(buffer))
              .setAttribute('POSITION', document.createAccessor()
                .setType(Accessor.Type.VEC3)
                .setArray(new Float32Array(prim.vecs))
                .setBuffer(buffer))
              .setAttribute('NORMAL', document.createAccessor()
                .setType(Accessor.Type.VEC3)
                .setArray(new Float32Array(prim.normals))
                .setBuffer(buffer))
              .setAttribute('TEXCOORD_0', document.createAccessor()
                .setType(Accessor.Type.VEC2)
                .setArray(new Float32Array(prim.uv))
                .setBuffer(buffer));
            // Reverse winding order
            const indicesAccessor = prim.gltfPrim.getIndices();
            const indexArray = indicesAccessor.getArray();
            for (let i = 0; i < indexArray.length; i += 3) {
              [indexArray[i], indexArray[i + 2]] = [indexArray[i + 2], indexArray[i]];
            }
            indicesAccessor.setArray(indexArray);
          }
        }

        const bytes = await io.writeBinary(document);
        await this.assetWriter.write(path, `sky${layerIndex}.glb`, bytes);
      }

      layerIndex++;
    }

    // Export skeleton-based sky objects
    for (const skeleton of skySkeletons) {
      if (!doExport) {
        continue;
      }

      const document = new Document(skeleton.modelBase);
      const buffer = document.createBuffer();
      const scene = document.createScene(skeleton.modelBase);
      const rootNode = document.createNode(skeleton.modelBase).setTranslation([0, 0, 0]);
      scene.addChild(rootNode);

      // Add materials
      const materials = await this.getMaterials(materialLists.flatMap(ml => ml.materialList), document);

      const combinedMeshName = fragmentNameCleaner(skeleton);
      const gltfMesh = document.createMesh(combinedMeshName);

      // Process each bone with a mesh
      skeleton.skeleton.forEach((bone, boneIndex) => {
        const mesh = bone.meshReference?.mesh;
        if (!mesh) {
          return;
        }

        // Similar to C# ShiftMeshVertices - assuming this is handled in data prep
        const primitiveMap = {};
        let polygonIndex = 0;

        for (const matGroup of mesh.materialGroups) {
          const matName = mesh.materialList.materialList[matGroup.materialIndex].name;
          const gltfMat = materials[matName];
          if (!gltfMat) {
            continue;
          }

          let prim = primitiveMap[matName];
          if (!prim) {
            prim = primitiveMap[matName] = {
              gltfPrim: document.createPrimitive(matName)
                .setMaterial(gltfMat)
                .setName(matName),
              indices: [],
              vecs   : [],
              normals: [],
              uv     : [],
              joints : [],
              weights: []
            };
            gltfMesh.addPrimitive(prim.gltfPrim);
          }

          for (let i = 0; i < matGroup.polygonCount; i++) {
            const idc = mesh.indices[polygonIndex++];
            const idxArr = [idc.v1, idc.v2, idc.v3];
                  
            prim.indices.push(...idxArr);
            prim.vecs.push(...idxArr.flatMap(idx => [
              mesh.vertices[idx][0] + mesh.center[0],
              mesh.vertices[idx][2] + mesh.center[2],
              mesh.vertices[idx][1] + mesh.center[1]
            ]));
            prim.normals.push(...idxArr.flatMap(idx => [
              -mesh.normals[idx][0],
              mesh.normals[idx][2],
              mesh.normals[idx][1]
            ]));
            prim.uv.push(...idxArr.flatMap(idx => [
              mesh.textureUvCoordinates[idx][0],
              -mesh.textureUvCoordinates[idx][1]
            ]));
            prim.joints.push(...idxArr.flatMap(() => [boneIndex, 0, 0, 0]));
            prim.weights.push(...idxArr.flatMap(() => [1, 0, 0, 0]));
          }
        }

        // Create accessors
        for (const [name, prim] of Object.entries(primitiveMap)) {
          prim.gltfPrim
            .setIndices(document.createAccessor()
              .setType(Accessor.Type.SCALAR)
              .setArray(new Uint16Array(prim.indices))
              .setBuffer(buffer))
            .setAttribute('POSITION', document.createAccessor()
              .setType(Accessor.Type.VEC3)
              .setArray(new Float32Array(prim.vecs))
              .setBuffer(buffer))
            .setAttribute('NORMAL', document.createAccessor()
              .setType(Accessor.Type.VEC3)
              .setArray(new Float32Array(prim.normals))
              .setBuffer(buffer))
            .setAttribute('TEXCOORD_0', document.createAccessor()
              .setType(Accessor.Type.VEC2)
              .setArray(new Float32Array(prim.uv))
              .setBuffer(buffer))
            .setAttribute('JOINTS_0', document.createAccessor()
              .setType(Accessor.Type.VEC4)
              .setArray(new Uint16Array(prim.joints))
              .setBuffer(buffer))
            .setAttribute('WEIGHTS_0', document.createAccessor()
              .setType(Accessor.Type.VEC4)
              .setArray(new Float32Array(prim.weights))
              .setBuffer(buffer));
        }
      });

      // Add skeleton and animations
      const animWriter = new S3DAnimationWriter(document);
      const skeletonNodes = animWriter.addNewSkeleton(skeleton);
      
      rootNode.setMesh(gltfMesh);
      const skin = document.createSkin('sky-skeleton');
      skeletonNodes.forEach(node => skin.addJoint(node));
      rootNode.setSkin(skin).addChild(skeletonNodes[0]);

      // Add animations if requested
      // if (this.options.exportAllAnimationFrames) {
      animWriter.applyAnimationToSkeleton(skeleton, 'pos', false, true, skeletonNodes);
      for (const animationKey of Object.keys(skeleton.animations)) {
        animWriter.applyAnimationToSkeleton(skeleton, animationKey, false, false, skeletonNodes);
      }
      // }

      const bytes = await io.writeBinary(document);
      // A character skeleton can own alternate body meshes such as HUM01
      // (robes). Writing every mesh under the skeleton name silently
      // overwrites hum.glb and makes the requested hum01.glb impossible to
      // resolve at runtime. `baseName` preserves the primary skeleton alias
      // while keeping distinct appearance meshes addressable.
      await this.assetWriter.write(path, `${skeleton.modelBase}.glb`, bytes);
    }
  }
  /**
   *
   * @param {Wld} wld
   */
  async exportModels(
    wld,
    doExport = true,
    path = 'models',
    itemExport = false
  ) {
    for (const track of wld.tracks.filter(
      (t) => !t.isPoseAnimation && !t.isNameParsed
    )) {
      track.parseTrackData();
    }
    globals.GlobalStore.actions.setLoadingTitle('Exporting models');
    const animationSupplierNames = new Set(Object.values(animationMap));
    // Sort these to export animation suppliers first
    wld.skeletons = wld.skeletons.sort((a, _b) => {
      let isAnimationSupplier = false;
      for (const mesh of a.meshes.concat(a.secondaryMeshes)) {
        const baseName = mesh.name.split('_')[0].toLowerCase();
        if (animationSupplierNames.has(baseName)) {
          isAnimationSupplier = true;
          break;
        }
      }
      return isAnimationSupplier ? -1 : 1;
    });
    if (isSpirePreview()) {
      console.log(`[SageCharacterExport] inventory ${JSON.stringify({
        archive: wld.name,
        skeletons: wld.skeletons.map((skeleton) => ({
          modelBase: skeleton?.modelBase ?? null,
          meshes: (skeleton?.meshes ?? []).map((mesh) => mesh?.name).slice(0, 24),
          secondaryMeshes: (skeleton?.secondaryMeshes ?? [])
            .map((mesh) => mesh?.name)
            .slice(0, 24),
        })),
        meshInventory: wld.meshes
          .map((mesh) => mesh?.name)
          .slice(0, 48),
      })}`);
    }

    const skeletonModelBases = new Set(
      wld.skeletons.map((skeleton) => skeleton?.modelBase).filter(Boolean)
    );
    const tracksByModelName = new Map();
    const directTrackModels = new Set();
    for (const track of wld.tracks) {
      const name = track.modelName;
      let list = tracksByModelName.get(name);
      if (!list) {
        list = [];
        tracksByModelName.set(name, list);
      }
      list.push(track);
      if (!track.isPoseAnimation) {
        directTrackModels.add(name);
      }
    }
    const unhandledMeshesByBase = new Map();
    for (const mesh of wld.meshes) {
      if (mesh.isHandled) {
        continue;
      }
      let cleanedName = fragmentNameCleaner(mesh);
      let basename = cleanedName;
      const endsWithNumber = !isNaN(
        parseInt(cleanedName[cleanedName.length - 1])
      );
      if (endsWithNumber) {
        cleanedName = cleanedName.slice(0, cleanedName.length - 2);
        if (cleanedName.length !== 3) {
          cleanedName = cleanedName.slice(0, cleanedName.length - 2);
        }
        basename = cleanedName;
      }
      let bucket = unhandledMeshesByBase.get(basename);
      if (!bucket) {
        bucket = [];
        unhandledMeshesByBase.set(basename, bucket);
      }
      bucket.push(mesh);
    }

    const AnimationSources = {};
    let lastSkeletonYield = performance.now();
    for (const skeleton of wld.skeletons) {
      if (skeleton === null) {
        continue;
      }
      const modelBase = skeleton.modelBase;
      const mappedAnimationSource = animationMap[modelBase];
      const hasMappedSkeleton = mappedAnimationSource
        ? skeletonModelBases.has(mappedAnimationSource)
        : false;
      const hasDirectTracks = directTrackModels.has(modelBase);
      const alternateModel = AnimationSources.hasOwnProperty(modelBase)
        ? AnimationSources[modelBase]
        : !hasDirectTracks && mappedAnimationSource && !hasMappedSkeleton
          ? mappedAnimationSource
          : modelBase;
      if (performance.now() - lastSkeletonYield >= 16) {
        globals.GlobalStore.actions.setLoadingText(`Exporting model ${modelBase}`);
        await new Promise((res) => setTimeout(res, 0));
        lastSkeletonYield = performance.now();
      }
      // TODO: Alternate model bases
      const baseTracks = tracksByModelName.get(modelBase);
      if (baseTracks) {
        for (const t of baseTracks) {
          skeleton.addTrackData(t);
        }
      }
      if (alternateModel !== modelBase) {
        const altTracks = tracksByModelName.get(alternateModel);
        if (altTracks) {
          for (const t of altTracks) {
            skeleton.addTrackData(t);
          }
        }
      }
      const matchingMeshes = unhandledMeshesByBase.get(modelBase);
      if (matchingMeshes) {
        for (const mesh of matchingMeshes) {
          if (!mesh.isHandled) {
            skeleton.addAdditionalMesh(mesh);
          }
        }
      }
    }

    const unassignedTracks = wld.tracks.filter(
      (track) => !track.isPoseAnimation && !track.isProcessed
    );
    if (unassignedTracks.length > 0) {
      console.warn('WldFileCharacters: tracks not assigned', {
        count: unassignedTracks.length,
        sample: unassignedTracks.slice(0, 12).map((track) => track.name),
      });
    }

    for (const skeleton of wld.skeletons) {
      skeleton.buildSkeletonData(true);
      if (!doExport) {
        return;
      }
      await this.exportSkinnedMeshes(
        wld,
        path === 'models' ? characterMeshes(skeleton) : skeleton.meshes.concat(skeleton.secondaryMeshes),
        '',
        skeleton,
        path,
        true
      );
    }
  }

  /**
   *
   * @param {Wld} wld
   * @param {SkeletonHierarchy} skeleton
   * @param {*} path
   * @param {*} itemExport
   */
  async exportSkeletalActor(wld, skeleton, name, path = 'objects') {
    const meshes = [
      ...(skeleton.meshes ?? []),
      ...(skeleton.secondaryMeshes ?? []),
    ];
    let boneIdx = -1;

    for (const [idx, bone] of Object.entries(skeleton.skeleton)) {
      if (
        bone.meshReference &&
        bone.meshReference.mesh &&
        bone.meshReference.mesh.materialList
      ) {
        if (!meshes.includes(bone.meshReference.mesh)) {
          meshes.push(bone.meshReference.mesh);
        }
        boneIdx = +idx;
      }
    }
    skeleton.buildSkeletonData(false);
    await this.exportSkinnedMeshes(
      wld,
      meshes,
      name,
      skeleton,
      path,
      false,
      boneIdx
    );
  }

  /**
   *
   * @param {Wld} wld
   * @param {Mesh} mesh
   * @param {*} path
   * @param {*} itemExport
   */
  async exportStaticActor(wld, mesh, name, path = 'objects') {
    const material = mesh.materialList;
    const scrubbedName = name.split('_')[0].toLowerCase();
    const diskFileName = `${name.split('_')[0].toLowerCase()}.glb`;

    if (!this.options.targetItem) {
      await this.assetWriter.appendObjectMetadata(scrubbedName, wld.name.replace('.wld', ''));
    }

    const document = new Document(scrubbedName);
    const scene = document.createScene(scrubbedName);
    const buffer = document.createBuffer();
    const node = document.createNode(scrubbedName).setTranslation([0, 0, 0]);
    if (path === 'models') {
      node.setExtras({
        spireCharacterSource: wld.name.toLowerCase().replace(/\.wld$/, '.s3d'),
        spireTargetedCharacter: !!this.options.targetCharacter,
        spireCharacterModelCacheVersion: PREVIEW_CHARACTER_MODEL_CACHE_VERSION,
      });
    }
    scene.addChild(node);
    const materials = await this.getMaterials(material.materialList, document, { archive: wld.name });

    // Build a primitiveMap for each material group.
    const primitiveMap = {};

    // Get animation data if it exists.
    const animatedVerticesRef = mesh.animatedVerticesReference?.reference;
    let delay = -1;
    let frames = [];
    if (animatedVerticesRef) {
      delay = animatedVerticesRef.delay; // delay (in ms) per frame, if provided
      frames = animatedVerticesRef.frames; // each frame is an array of [x,y,z] positions
    }

    let polygonIndex = 0;
    // Loop over each material group.
    for (const mat of mesh.materialGroups) {
      let name = mesh.materialList.materialList[mat.materialIndex].name;
      const gltfMat = materials[name];
      if (!gltfMat) {
        console.warn(`S3D model had no material link ${name}`);
        continue;
      }
      // Check if any polygon in this group is not solid.
      let hasNotSolid = false;
      for (let j = 0; j < mat.polygonCount; j++) {
        const idc = mesh.indices[polygonIndex + j];
        if (!idc.isSolid) {
          hasNotSolid = true;
          break;
        }
      }
      name = hasNotSolid ? `${name}-passthrough` : name;

      // If we haven't seen this material group yet, create a new primitive.
      let sharedPrimitive = primitiveMap[name];
      if (!sharedPrimitive) {
        const gltfMesh = document.createMesh(name);
        const materialNode = document.createNode(name).setMesh(gltfMesh);
        node.addChild(materialNode);
        sharedPrimitive = primitiveMap[name] = {
          gltfNode: materialNode,
          gltfMesh: gltfMesh,
          gltfPrim: document
            .createPrimitive(name)
            .setMaterial(gltfMat)
            .setName(name),
          indices       : [],
          vecs          : [],
          normals       : [],
          uv            : [],
          // vertexMapping will hold, in order, the original WLD index for each deduplicated vertex.
          vertexMapping : [],
          // vertexDedupMap maps a JSON key (transformed position + normal) to the deduplicated vertex index.
          vertexDedupMap: new Map(),
        };
        gltfMesh.addPrimitive(sharedPrimitive.gltfPrim);
        if (hasNotSolid) {
          gltfMesh.setExtras({ passThrough: true });
        }
      }

      // Process each polygon (triangle) in the material group.
      const cx = mesh.center[0], cy = mesh.center[1], cz = mesh.center[2];
      const meshVertices = mesh.vertices;
      const meshNormals = mesh.normals;
      const meshUvs = mesh.textureUvCoordinates;
      const dedupMap = sharedPrimitive.vertexDedupMap;
      const vertexMapping = sharedPrimitive.vertexMapping;
      const outVecs = sharedPrimitive.vecs;
      const outNormals = sharedPrimitive.normals;
      const outUv = sharedPrimitive.uv;
      const outIndices = sharedPrimitive.indices;
      for (let j = 0; j < mat.polygonCount; j++) {
        const idc = mesh.indices[polygonIndex];
        for (let k = 0; k < 3; k++) {
          const vIdx = k === 0 ? idc.v1 : k === 1 ? idc.v2 : idc.v3;
          const v = meshVertices[vIdx];
          const n = meshNormals[vIdx];
          const px = v[0] + cx, py = v[2] + cz, pz = v[1] + cy;
          const nx = -n[0], ny = n[2], nz = n[1];
          const key = `${px},${py},${pz}|${nx},${ny},${nz}`;
          let dedupIndex = dedupMap.get(key);
          if (dedupIndex === undefined) {
            dedupIndex = vertexMapping.length;
            dedupMap.set(key, dedupIndex);
            const pos = [px, py, pz];
            const norm = [nx, ny, nz];
            vertexMapping.push({ idx: vIdx, pos, norm });
            outVecs.push(px, py, pz);
            outNormals.push(nx, ny, nz);
            const uv = meshUvs[vIdx];
            outUv.push(uv[0], uv[1]);
          }
          outIndices.push(dedupIndex);
        }
        polygonIndex++;
      }
    }

    // Create accessors for the base geometry.
    for (const [
      name,
      { gltfPrim, indices, vecs, normals, uv },
    ] of Object.entries(primitiveMap)) {
      const primIndices = document
        .createAccessor()
        .setType(Accessor.Type.SCALAR)
        .setArray(new Uint16Array(indices))
        .setBuffer(buffer);
      const primPositions = document
        .createAccessor()
        .setType(Accessor.Type.VEC3)
        .setArray(new Float32Array(vecs))
        .setBuffer(buffer);
      const primNormals = document
        .createAccessor()
        .setType(Accessor.Type.VEC3)
        .setArray(new Float32Array(normals));
      const primUv = document
        .createAccessor()
        .setType(Accessor.Type.VEC2)
        .setArray(new Float32Array(uv));

      gltfPrim
        .setName(name)
        .setIndices(primIndices)
        .setAttribute('POSITION', primPositions)
        .setAttribute('NORMAL', primNormals)
        .setAttribute('TEXCOORD_0', primUv);
    }

    // Build morph targets using the per-primitive vertexMapping.
    if (frames.length > 0) {
      const flipMatrix = mat4.create();
      mat4.scale(flipMatrix, flipMatrix, [-1, 1, 1]); // Flip X axis.
      node.setMatrix(flipMatrix);

      for (const [_name, primData] of Object.entries(primitiveMap)) {
        const { gltfPrim, vertexMapping } = primData;
        // For each animation frame...
        for (let f = 0; f < frames.length; f++) {
          const frame = frames[f];
          const morphPositions = [];
          const morphNormals = [];
          // Loop over the deduplicated vertices in the order of the base accessor.
          for (let i = 0; i < vertexMapping.length; i++) {
            const { idx, pos, norm } = vertexMapping[i];
            const originalIndex = idx;
            const v = frame[originalIndex]; // [x, y, z] from the animated frame
            morphPositions.push(
              v[0] + mesh.center[0] - pos[0],
              v[2] + mesh.center[2] - pos[1],
              v[1] + mesh.center[1] - pos[2]
            );
            morphNormals.push(...norm);
          }
          // Create accessors for morph target data.
          const morphAccessor = document
            .createAccessor()
            .setType(Accessor.Type.VEC3)
            .setArray(new Float32Array(morphPositions))
            .setBuffer(buffer);
          const normalAccessor = document
            .createAccessor()
            .setType(Accessor.Type.VEC3)
            .setArray(new Float32Array(morphNormals))
            .setBuffer(buffer);
          // Create the morph target and add it.
          const target = document.createPrimitiveTarget();
          target.setAttribute('POSITION', morphAccessor);
          target.setAttribute('NORMAL', normalAccessor);
          gltfPrim.addTarget(target);
        }
        // Set default morph weights.
        primData.gltfMesh.setWeights(
          Array.from({ length: frames.length }, () => 0)
        );
      }
      // Optionally, create an animation for morph target weights.
      const numFrames = frames.length;
      const timeArray = frames.map((_, idx) => (idx * delay) / 1000);
      const timeAccessor = document
        .createAccessor()
        .setArray(new Float32Array(timeArray))
        .setType('SCALAR');
      const weightKeyframes = [];
      for (let i = 0; i < numFrames; i++) {
        const frameWeights = new Float32Array(numFrames);
        frameWeights[i] = 1;
        weightKeyframes.push(...frameWeights);
      }
      const weightsAccessor = document
        .createAccessor()
        .setArray(new Float32Array(weightKeyframes))
        .setType('SCALAR');
      const sampler = document
        .createAnimationSampler()
        .setInput(timeAccessor)
        .setOutput(weightsAccessor)
        .setInterpolation('LINEAR');
      const animation = document.createAnimation('MorphAnimation');
      // Instead of targeting the parent node, loop through each primitive and
      // add a channel for the node that actually holds the mesh with morph targets.
      for (const [_, primData] of Object.entries(primitiveMap)) {
        // Only add a channel if this primitive actually has morph targets.

        const channel = document
          .createAnimationChannel()
          .setTargetNode(primData.gltfNode) // target the node that has the mesh with morph targets
          .setTargetPath('weights')
          .setSampler(sampler);
        animation.addSampler(channel.getSampler());
        animation.addChannel(channel);
      }
    }

    const bytes = await io.writeBinary(document);
    const written = await this.assetWriter.write(path, diskFileName, bytes);
    if (written && path === 'models' && diskFileName === `${this.options.targetCharacter}.glb`) {
      this.targetExported = true;
    }
    return written;
  }

  async exportRequestedActors(file, isCancelled) {
    await this.processS3D(file);
    const exported = [];
    for (const wld of this.wldFiles) {
      for (const actor of wld.objects) {
        if (isCancelled()) {
          return exported;
        }
        if (actor.actorType !== ActorType.STATIC || !this.requestedMesh(actor.name)) {
          continue;
        }
        try {
          const mesh = actor.fragments[0]?.reference;
          const path = this.options.targetItem ? 'items' : 'objects';
          if (!mesh || !await this.exportStaticActor(wld, mesh, actor.name, path)) {
            continue;
          }
        } catch (error) {
          if (isCancelled()) {
            return exported;
          }
          this.assetWriter.assertCurrent();
          if (error?.name === 'AbortError') {
            throw error;
          }
          console.warn(`Could not export ${actor.name} from ${file.name}`, error);
          continue;
        }
        // Other archives can retry failed writes without overwriting a
        // successful local definition if the next actor is corrupt.
        const name = actor.name.toLowerCase();
        this.options.targetObjects?.delete(name);
        exported.push(name);
        if (this.options.targetItem) {
          return exported;
        }
      }
    }
    return exported;
  }

  /**
   *
   * @param {Wld} wld
   */
  async exportObjects(wld, path = 'objects') {
    for (const obj of wld.objects) {
      if (path === 'models' && !this.requestedMesh(obj.name)) continue;
      switch (obj.actorType) {
        case ActorType.STATIC:
          await this.exportStaticActor(
            wld,
            obj.fragments[0].reference,
            obj.name,
            path
          );
          break;
        case ActorType.SKELETAL:
          if (path === 'models') {
            // Character WLD skeletons were already exported by exportModels.
            // Exporting their actor definitions again writes each referenced
            // mesh to the same model filename, so the final head fragment can
            // overwrite the complete character body.
            break;
          }
          await this.exportSkeletalActor(
            wld,
            obj.fragments[0].reference,
            obj.name,
            path
          );
          break;
        default:
          break;
      }
    }
  }
  async exportZone(wld) {
    // Create document, buffer, and scene.
    const document = new Document();
    const buffer = document.createBuffer();
    const scene = document.createScene(wld.name);
    const flipMatrix = mat4.create();
    mat4.scale(flipMatrix, flipMatrix, [-1, 1, 1]); // Flip X axis.
    const node = document
      .createNode(`zone-${wld.name.replace('.wld', '')}`)
      .setTranslation([0, 0, 0])
      .setMatrix(flipMatrix);
    scene.addChild(node);

    // Build zone metadata.
    const zoneMetadata = {
      version: ZONE_VERSION,
      objects: {},
      lights : [],
      sounds : [],
      regions: [],
    };

    if (shouldBuildRegionMetadata()) {
      globals.GlobalStore.actions.setLoadingTitle('Preparing zone regions');
      globals.GlobalStore.actions.setLoadingText('Building BSP region metadata...');
      await yieldToBrowser();
      zoneMetadata.regions = await buildZoneRegions(wld, true);
      zoneMetadata.spireRegionsBuilt = true;
      await yieldToBrowser();
    }

    // Process lights.
    const lightWld = this.wldFiles.find((f) => f.type === WldType.Lights);
    if (lightWld) {
      for (const light of lightWld.lights) {
        const [x, y, z] = light.position;
        const l = { x, y: z, z: y, radius: 30 };
        const lightSource = light.reference.lightSource;
        l.r = lightSource.colors?.[0]?.r ?? 1;
        l.g = lightSource.colors?.[0]?.g ?? 1;
        l.b = lightSource.colors?.[0]?.b ?? 1;
        zoneMetadata.lights.push(l);
      }
    }
    if (this.sound) {
      zoneMetadata.sounds = this.sound.sounds;
    }

    // Process object instances.
    const objWld = this.wldFiles.find((f) => f.type === WldType.ZoneObjects);
    if (objWld) {
      const actorInstances = objWld.actors;
      for (const actor of actorInstances) {
        const entry = {
          x      : actor.location.x,
          y      : actor.location.z,
          z      : actor.location.y,
          rotateX: actor.location.rotateX,
          rotateY: actor.location.rotateY + 180,
          rotateZ: actor.location.rotateZ,
          scale  : actor.scaleFactor,
        };
        if (!zoneMetadata.objects[actor.objectName]) {
          zoneMetadata.objects[actor.objectName] = [entry];
        } else {
          zoneMetadata.objects[actor.objectName].push(entry);
        }
      }
    }
    // Write out the zone metadata.
    await this.assetWriter.write(
      'zones',
      `${wld.name.replace('.wld', '.json')}`,
      JSON.stringify(zoneMetadata)
    );

    // --- Build Geometry with Deduplication ---
    const primitiveMap = {};
    const materials = await this.getMaterials(
      wld.materialList.flatMap((a) => a.materialList),
      document
    );

    // Loop over each mesh in the zone.
    let processedMeshes = 0;
    let lastMeshYieldAt = performance.now();
    for (const mesh of wld.meshes) {
      processedMeshes++;
      const now = performance.now();
      if (
        processedMeshes === 1 ||
        processedMeshes === wld.meshes.length ||
        now - lastMeshYieldAt >= 16
      ) {
        globals.GlobalStore.actions.setLoadingText(
          `Exporting zone mesh ${processedMeshes} of ${wld.meshes.length}`
        );
        await yieldToBrowser();
        lastMeshYieldAt = performance.now();
      }
      let polygonIndex = 0;
      // Process each material group within the mesh.
      for (const mat of mesh.materialGroups) {
        if (!mesh.materialList.materialList[mat.materialIndex]) {
          continue;
        }
        // Get the material name and corresponding glTF material.
        let matName = mesh.materialList.materialList[mat.materialIndex].name;
        const gltfMat = materials[matName];
        if (!gltfMat) {
          console.warn(`S3D model had no material link ${matName}`);
          continue;
        }
        // Check if any polygon in this group is non‑solid.
        let hasNotSolid = false;
        for (let i = 0; i < mat.polygonCount; i++) {
          const idc = mesh.indices[polygonIndex + i];
          if (!idc.isSolid) {
            hasNotSolid = true;
            break;
          }
        }
        // Append "-passthrough" if needed.
        matName = hasNotSolid ? `${matName}-passthrough` : matName;
        // Optionally split if too large.
        const endDigitRegex = /-(\d+)$/;
        while (primitiveMap[matName]?.vecs?.length > 20000) {
          if (endDigitRegex.test(matName)) {
            const [, n] = endDigitRegex.exec(matName);
            matName = matName.replace(endDigitRegex, `-${+n + 1}`);
          } else {
            matName += '-0';
          }
        }
        // Get or create a primitive for this material group.
        let sharedPrimitive = primitiveMap[matName];
        if (!sharedPrimitive) {
          const zoneMesh = document.createMesh(matName);
          const materialNode = document.createNode(matName).setMesh(zoneMesh);
          node.addChild(materialNode);
          sharedPrimitive = primitiveMap[matName] = {
            gltfNode: materialNode,
            gltfMesh: zoneMesh,
            gltfPrim: document
              .createPrimitive(matName)
              .setMaterial(gltfMat)
              .setName(matName),
            indices       : [],
            vecs          : [],
            normals       : [],
            uv            : [],
            // Deduplication structures:
            vertexMapping : [], // will store the original WLD vertex indices for each unique vertex
            vertexDedupMap: new Map(),
            polygonCount  : 0,
          };
          zoneMesh.addPrimitive(sharedPrimitive.gltfPrim);
          if (hasNotSolid) {
            sharedPrimitive.gltfNode.setExtras({ passThrough: true });
          }
        }

        // Process each triangle (polygon) in the material group.
        const cx = mesh.center[0], cy = mesh.center[1], cz = mesh.center[2];
        const meshVertices = mesh.vertices;
        const meshNormals = mesh.normals;
        const meshUvs = mesh.textureUvCoordinates;
        const dedupMap = sharedPrimitive.vertexDedupMap;
        const vertexMapping = sharedPrimitive.vertexMapping;
        const outVecs = sharedPrimitive.vecs;
        const outNormals = sharedPrimitive.normals;
        const outUv = sharedPrimitive.uv;
        const outIndices = sharedPrimitive.indices;
        for (let i = 0; i < mat.polygonCount; i++) {
          const idc = mesh.indices[polygonIndex];
          for (let k = 0; k < 3; k++) {
            const vIdx = k === 0 ? idc.v1 : k === 1 ? idc.v2 : idc.v3;
            const v = meshVertices[vIdx];
            const n = meshNormals[vIdx];
            const uv = meshUvs[vIdx];
            const px = v[0] + cx, py = v[2] + cz, pz = v[1] + cy;
            const nx = -n[0], ny = n[2], nz = n[1];
            const u = uv[0], tv = -uv[1];
            const key = `${px},${py},${pz}|${nx},${ny},${nz}|${u},${tv}`;
            let dedupIndex = dedupMap.get(key);
            if (dedupIndex === undefined) {
              dedupIndex = vertexMapping.length;
              dedupMap.set(key, dedupIndex);
              vertexMapping.push(vIdx);
              outVecs.push(px, py, pz);
              outNormals.push(nx, ny, nz);
              outUv.push(u, tv);
            }
            outIndices.push(dedupIndex);
          }
          polygonIndex++;
        }
      }
    }

    // Create accessors for each primitive.
    let processedPrimitives = 0;
    let lastPrimYield = performance.now();
    for (const [
      name,
      { gltfPrim, indices, vecs, normals, uv },
    ] of Object.entries(primitiveMap)) {
      processedPrimitives++;
      if (performance.now() - lastPrimYield >= 16) {
        globals.GlobalStore.actions.setLoadingText(`Preparing zone geometry ${processedPrimitives}`);
        await yieldToBrowser();
        lastPrimYield = performance.now();
      }
      const primIndices = document
        .createAccessor()
        .setType(Accessor.Type.SCALAR)
        .setArray(new Uint16Array(indices))
        .setBuffer(buffer);
      const primPositions = document
        .createAccessor()
        .setType(Accessor.Type.VEC3)
        .setArray(new Float32Array(vecs))
        .setBuffer(buffer);
      const primNormals = document
        .createAccessor()
        .setType(Accessor.Type.VEC3)
        .setArray(new Float32Array(normals));
      const primUv = document
        .createAccessor()
        .setType(Accessor.Type.VEC2)
        .setArray(new Float32Array(uv));

      gltfPrim
        .setName(name)
        .setIndices(primIndices)
        .setAttribute('POSITION', primPositions)
        .setAttribute('NORMAL', primNormals)
        .setAttribute('TEXCOORD_0', primUv);
    }

    // (Optional) Uncomment to compress geometry with Draco.
    // await document.transform(draco({ ...DRACO_DEFAULTS, quantizationVolume: 'scene' }));

    const bytes = await io.writeBinary(document);
    const zoneName = `${wld.name.replace('wld', 'glb')}`;
    await this.assetWriter.write('zones', zoneName, bytes.buffer);
  }

  getFastMaterials(materialList, glb, options = { unlit: false }) {
    const materials = {};
    for (const eqMaterial of materialList) {
      if (materials[eqMaterial.name] !== undefined) continue;
      let [name] = eqMaterial.name.toLowerCase().split(/_mdf/i);
      const bitmapNames = eqMaterial.bitmapInfo?.reference?.bitmapNames ?? [];
      if (bitmapNames.length > 0) name = bitmapNames[0].name;
      const texturePrefix = this.archiveTexturePrefix(options.archive, name);
      let extras = {
        ...(texturePrefix && { spireTexturePrefix: texturePrefix }),
        eqShader: eqMaterial.shaderType,
      };
      if (eqMaterial.bitmapInfo?.reference?.flags?.isAnimated) {
        name = eqMaterial.bitmapInfo.reference.bitmapNames[0].name;
        extras = {
          ...extras,
          animationDelay: eqMaterial.bitmapInfo.reference.animationDelayMs,
          frames: eqMaterial.bitmapInfo.reference.bitmapNames.map((m) => m.name.toLowerCase()),
        };
      }
      let baseColorTexture;
      if (bitmapNames.length > 0) {
        const textureName = texturePrefix + name;
        baseColorTexture = glb.addTexture(textureName.toLowerCase(), {
          mimeType: 'image/png',
          extras: { name: textureName, eqShader: eqMaterial.shaderType },
        });
      }
      let alphaMode = 'OPAQUE';
      let doubleSided = false;
      let alphaCutoff;
      let baseColorFactor;
      switch (eqMaterial.shaderType) {
        case ShaderType.TransparentMasked:
          alphaMode = 'MASK';
          doubleSided = true;
          alphaCutoff = 0.5;
          break;
        case ShaderType.Transparent25:
        case ShaderType.Transparent50:
        case ShaderType.Transparent75:
        case ShaderType.TransparentAdditive:
        case ShaderType.TransparentAdditiveUnlit:
        case ShaderType.TransparentSkydome:
        case ShaderType.TransparentAdditiveUnlitSkydome:
          alphaMode = 'BLEND';
          break;
        case ShaderType.Boundary:
          alphaMode = 'BLEND';
          baseColorFactor = [1, 1, 1, 0];
          extras = { boundary: true };
          break;
        case ShaderType.Invisible:
          alphaMode = 'BLEND';
          baseColorFactor = [1, 1, 1, 0];
          extras = { ...extras, invisible: true };
          break;
        default:
          alphaMode = 'OPAQUE';
          break;
      }
      materials[eqMaterial.name] = glb.addMaterial({
        name,
        doubleSided,
        roughnessFactor: 1,
        metallicFactor: 0,
        baseColorFactor,
        baseColorTexture,
        alphaMode,
        alphaCutoff,
        specularFactor: 0.0,
        specularColorFactor: [0, 0, 0],
        unlit: !!options.unlit,
        extras,
      });
    }
    return materials;
  }

  /**
   *
   * @param {[import('./materials/material-list').MaterialList]}
   * @param {Document} document
   */
  async getMaterials(materialList, document, options = { unlit: false }) {
    const materials = {};
    for (const eqMaterial of materialList) {
      if (materials[eqMaterial.name]) {
        continue;
      }
      let [name] = eqMaterial.name.toLowerCase().split(/_mdf/i);
      const bitmapNames = eqMaterial.bitmapInfo?.reference?.bitmapNames ?? [];
      if (bitmapNames.length > 0) {
        name = bitmapNames[0].name;
      }
      const gltfMaterial = document
        .createMaterial()
        .setDoubleSided(false)
        .setRoughnessFactor(1)
        .setMetallicFactor(0)
        .setName(name);

      const specularExtension = document.createExtension(KHRMaterialsSpecular);
      const specular = specularExtension
        .createSpecular()
        .setSpecularFactor(0.0)
        .setSpecularColorFactor([0, 0, 0]);
      gltfMaterial.setExtension('KHR_materials_specular', specular);

      if (options.unlit) {
        const unlitExtension = document.createExtension(KHRMaterialsUnlit);
        const unlit = unlitExtension.createUnlit();
        gltfMaterial.setExtension('KHR_materials_unlit', unlit);
      }

      const texturePrefix = this.archiveTexturePrefix(options.archive, name);
      let extras = {
        ...(texturePrefix && { spireTexturePrefix: texturePrefix }),
        eqShader: eqMaterial.shaderType,
      };
      if (eqMaterial.bitmapInfo?.reference?.flags?.isAnimated) {
        name = eqMaterial.bitmapInfo.reference.bitmapNames[0].name;
        gltfMaterial.setName(name);
        extras = {
          ...extras,
          animationDelay: eqMaterial.bitmapInfo.reference.animationDelayMs,
          frames        : eqMaterial.bitmapInfo.reference.bitmapNames.map((m) =>
            m.name.toLowerCase()
          ),
        };
      }

      gltfMaterial.setExtras(extras);
      // let image = new Uint8Array(await getEQFile('textures', `${name}.png`));
      // if (!image.byteLength) {
      //   console.log(`No byte length for image: ${name}`);
      //   image = new Uint8Array([
      //     0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00,
      //     0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00,
      //     0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
      //     0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63,
      //     0x68, 0x68, 0x68, 0x00, 0x00, 0x03, 0x04, 0x01, 0x81, 0x4b, 0xd3,
      //     0xd2, 0x10, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
      //     0x42, 0x60, 0x82,
      //   ]);
      // }
      if (bitmapNames.length > 0) {
        const textureName = texturePrefix + name;
        const texture = document
          .createTexture(textureName.toLowerCase())
          // .setImage(image)
          .setURI(`/eq/textures/${textureName}`)
          .setExtras({
            name: textureName,
            eqShader: eqMaterial.shaderType
          })
          .setMimeType('image/png');
        gltfMaterial.setBaseColorTexture(texture);
      }
      switch (eqMaterial.shaderType) {
        case ShaderType.TransparentMasked:
          gltfMaterial
            .setAlphaMode('MASK')
            .setDoubleSided(true)
            .setAlphaCutoff(0.5);
          break;
        case ShaderType.Transparent25:
        case ShaderType.Transparent50:
        case ShaderType.Transparent75:
        case ShaderType.TransparentAdditive:
        case ShaderType.TransparentAdditiveUnlit:
        case ShaderType.TransparentSkydome:
        case ShaderType.TransparentAdditiveUnlitSkydome:
          gltfMaterial.setAlphaMode('BLEND');
          break;
        case ShaderType.Boundary:
          gltfMaterial.setAlphaMode('BLEND');
          gltfMaterial.setAlpha(0);
          gltfMaterial.setExtras({ boundary: true });
          break;
        case ShaderType.Invisible:
          gltfMaterial.setAlphaMode('BLEND');
          gltfMaterial.setAlpha(0);
          gltfMaterial.setExtras({ ...extras, invisible: true });
          break;
        default:
          gltfMaterial.setAlphaMode('OPAQUE');
          break;
      }

      if (
        eqMaterial.ShaderType === ShaderType.TransparentAdditiveUnlit ||
        eqMaterial.ShaderType === ShaderType.DiffuseSkydome ||
        eqMaterial.ShaderType === ShaderType.TransparentAdditiveUnlitSkydome
      ) {
        // gltfMaterial.WithUnlitShader();
      }
      materials[eqMaterial.name] = gltfMaterial;
    }
    return materials;
  }

  async export() {
    /**
     * Textures first
     */

    for (const wld of this.wldFiles) {
      switch (wld.type) {
        case WldType.Zone:
          globals.GlobalStore.actions.setLoadingText('Exporting zone');
          await this.exportZone(wld);
          break;
        case WldType.ZoneObjects:
          break;
        case WldType.Objects:
          globals.GlobalStore.actions.setLoadingText('Exporting zone objects');
          await this.exportObjects(wld, this.options.targetCharacter ? 'models' : 'objects');
          break;
        case WldType.Characters:
          globals.GlobalStore.actions.setLoadingText('Exporting zone models');
          await this.exportModels(wld);
          if (!this.options.classicVariantsOnly) {
            await this.exportObjects(wld, 'models');
          }
          break;
        case WldType.Equipment:
          await this.exportObjects(wld, 'items', true);

          break;
        case WldType.Lights:
          break;
        case WldType.Sky:
          await this.exportSky(wld, true, 'sky');
          break;
        default:
          console.warn('Unknown type', wld.type);
          break;
      }
    }
    // A zone family can distribute characters across several archives.
    // Parsing the first one successfully does not mean the actor was there.
    return !this.options.targetCharacter || this.targetExported;
  }

  async process() {
    console.log('process', this.#fileHandle.name);
    const micro = performance.now();
    if (this.#fileHandle.name.startsWith('gequip')) {
      this.gequip = true;
    }
    // A main zone goes last, but the shared player archives must precede
    // dedicated player archives so their base bodies win on a fresh import.
    const priority = (file) => {
      if (this.#fileHandle.name === 'global_chr') {
        return /^global4?_chr\.s3d$/i.test(file.name) ? 0 : 1;
      }
      return file.name === `${this.#fileHandle.name}.s3d` ? 1 : 0;
    };
    this.#fileHandle.fileHandles.sort((a, b) => priority(a) - priority(b));
    for (const file of this.#fileHandle.fileHandles) {
      const extension = file.name.split('.').pop().toLowerCase();
      switch (extension) {
        case 's3d':
          await this.processS3D(
            file,
            shouldSkipPreviewImages(file.name, this.#fileHandle.name)
          );
          await yieldToBrowser();
          break;
        case 'txt':
          if (file.name.endsWith('_assets.txt') && !this.options.skipSubload) {
            const contents = (await file.text()).split('\r\n');
            for (const line of contents) {
              if (line.endsWith('.eqg')) {
                console.log(`Loading dependent asset ${line}`);
                try {
                  const dir = getEQRootDir();
                  const fh = await dir
                    .getFileHandle(line)
                    .then((f) => f.getFile());
                  this.assetWriter.assertCurrent();
                  const decoder = new EQGDecoder(fh, this.options);
                  await decoder.processEQG(fh);
                  for (const [name, mod] of Object.entries(decoder.models)) {
                    if (!name.includes('ter_')) {
                      await decoder.writeModels(name, mod);
                    }
                  }
                } catch (e) {
                  console.log('Error loading dependent asset', e);
                }
              }
            }
          }
          break;
        case 'eff':
          if (file.name.endsWith('_sounds.eff')) {
            const bank = this.#fileHandle.fileHandles.find((f) =>
              f.name.endsWith('sndbnk.eff')
            );
            if (bank) {
              // Only negative sound IDs need the optional MP3 track list.
              const mp3List = await getEQFile('root', 'mp3index.txt', 'text') || '';
              this.sound = new Sound(
                await file.arrayBuffer(),
                await bank.text(),
                mp3List,
                this.#fileHandle.name.split('.')[0]
              );
            }
          }
          break;
        case 'xmi':
          break;
        case 'emt':
          break;
        case 'eqg':
        case 'zon':
          break;
        default:
          console.warn(
            `Unhandled extension for ${this.#fileHandle.name} - ${extension}`
          );
      }
    }
    console.log(
      `Took ${((performance.now() - micro) / 1000).toFixed(4)} seconds.`
    );
  }
}
