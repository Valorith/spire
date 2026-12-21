import { SkeletonHierarchy } from "../s3d/animation/skeleton"; // eslint-disable-line
import { Animation } from '../s3d/animation/animation';
import { quat } from 'gl-matrix';
import { needsHipScaleRepair } from './character-geometry.js';
import { writeAnimationChannels } from './animation-channels.js';

export const animationMap = {
  hum: 'elm',
  huf: 'elf',
  bam: 'elm',
  baf: 'elf',
  erm: 'elm',
  erf: 'elf',
  him: 'elm',
  hif: 'elf',
  dam: 'elm',
  daf: 'elf',
  ham: 'elm',
  haf: 'elf',
  trm: 'ogf',
  trf: 'ogf',
  ogm: 'ogf',
  hom: 'dwm',
  hof: 'dwf',
  gnm: 'dwm',
  gnf: 'dwf',
  brm: 'elm',
  brf: 'elf',
  gom: 'gia',
  gol: 'gia',
  bet: 'spi',
  cpf: 'cpm',
  frg: 'fro',
  frf: 'frm',
  shf: 'shm',
  gam: 'gar',
  ghu: 'gob',
  fpm: 'elm',
  imp: 'gar',
  gri: 'drk',
  kob: 'wer',
  lif: 'lim',
  min: 'gnn',
  bgm: 'elm',
  pif: 'faf',
  bgg: 'kgo',
  ske: 'elm',
  tig: 'lim',
  hhm: 'elm',
  zom: 'elm',
  zof: 'elf',
  qcm: 'elm',
  qcf: 'elf',
  pum: 'lim',
  ngm: 'elm',
  egm: 'elm',
  rim: 'dwm',
  rif: 'dwf',
  sku: 'rat',
  sph: 'drk',
  arm: 'rat',
  clm: 'dwm',
  clf: 'dwf',
  hlm: 'elm',
  hlf: 'elf',
  grm: 'ogf',
  grf: 'ogf',
  okm: 'ogf',
  okf: 'ogf',
  kam: 'dwm',
  kaf: 'dwf',
  fem: 'elm',
  fef: 'elf',
  gfm: 'elm',
  gff: 'elf',
  stc: 'lim',
  ikf: 'ikm',
  icm: 'ikm',
  icf: 'ikm',
  icn: 'ikm',
  ero: 'elf',
  tri: 'elm',
  bri: 'dwm',
  fdf: 'fdr',
  ssk: 'srw',
  vrf: 'vrm',
  wur: 'dra',
  iks: 'ikm',
  ikh: 'rea',
  fmo: 'drk',
  btm: 'rhi',
  sde: 'dml',
  tot: 'sca',
  spc: 'spe',
  ena: 'elm',
  yak: 'gnn',
  com: 'dwm',
  cof: 'dwf',
  cok: 'dwm',
  dr2: 'trk',
  hag: 'elf',
  sir: 'elf',
  stg: 'fsg',
  ccd: 'trk',
  abh: 'elf',
  bwd: 'trk',
  gdr: 'dra',
  pri: 'trk',
};

const loopedAnimationKeys = [
  'pos', // name is used for animated objects
  'p01', // Stand
  'l01', // Walk
  'l02', // Run
  'l05', // falling
  'l06', // crouch walk
  'l07', // climbing
  'l09', // swim treading
  'p03', // rotating
  'p06', // swim
  'p07', // sitting
  'p08', // stand (arms at sides)
  'sky',
];

const HEAD_POSE_LOCKED_CHARACTER_MODELS = new Set([
  'erf',
  'erm',
  'gnf',
  'gnm',
  'huf',
  'hum',
]);

const shouldUsePoseForCharacterHeadBone = (skeleton, boneName, animationKey) =>
  animationKey !== 'pos' &&
  HEAD_POSE_LOCKED_CHARACTER_MODELS.has(
    `${skeleton?.modelBase ?? ''}`.toLowerCase()
  ) &&
  /^(?:ne|neneck|he|fa|head_point|hair_point)/i.test(boneName);

/**
 *
 * @param {SkeletonHierarchy} skeletonModelBase
 * @param {int | null} instanceIndex
 * @returns
 */
const getSkeletonName = (skeletonModelBase, instanceIndex = null) => {
  if (skeletonModelBase === null) {
    return null;
  }

  if (instanceIndex !== null) {
    return `${skeletonModelBase}_${String(instanceIndex).padStart(3, '0')}`;
  }
  return skeletonModelBase;
};

/**
 *
 * @param {string} skeleton
 * @param {int | null} instanceIndex
 * @returns
 */
export const getSkeletonNameFromSkeleton = (skeleton, instanceIndex = null) => {
  if (skeleton === null || skeleton === undefined) {
    return null;
  }
  return getSkeletonName(skeleton.modelBase, instanceIndex);
};

export class S3DAnimationWriter {
  /** @type {Object.<string, [Node]>} **/
  skeletons = {};
  /** @type {Object.<string, Object.<string, string>>} **/
  skeletonChildrenAttachBones = {};
  /** @type {Document} **/
  document = null;

  samplers = new Map();
  #characterOutputs = new Map();
  #rotation = quat.create();

  constructor(doc) {
    this.document = doc;
    this._fast = typeof doc?.addAnimation === 'function';
  }

  /**
   * @param {SkeletonHierarchy} skeleton
   * @param {string} parent
   * @param {string} attachBoneName
   * @returns {[Node]}
   */
  addNewSkeleton(
    skeleton,
    parent = null,
    attachBoneName = null,
    instanceIndex = null
  ) {
    const skeletonNodes = [];
    const duplicateNameDictionary = {};
    const skeletonName = getSkeletonNameFromSkeleton(skeleton, instanceIndex);
    const boneNamePrefix = instanceIndex !== null ? `${skeletonName}_` : '';
    for (const bone of skeleton.skeleton) {
      const boneName = bone.cleanedName;
      let nodeName;
      if (duplicateNameDictionary.hasOwnProperty(boneName)) {
        nodeName = `${boneNamePrefix}${boneName}_${String(
          duplicateNameDictionary[boneName]
        ).padStart(2, '0')}`;
        duplicateNameDictionary[boneName] =
          duplicateNameDictionary[boneName] + 1;
      } else {
        nodeName = `${boneNamePrefix}${boneName}`;
        duplicateNameDictionary[boneName] = 0;
      }
      skeletonNodes.push(
        this._fast ? this.document.addNode(nodeName) : this.document.createNode(nodeName)
      );
    }

    for (let i = 0; i < skeletonNodes.length; i++) {
      const node = skeletonNodes[i];
      const bone = skeleton.skeleton[i];
      if (this._fast) {
        for (const bIndex of bone.children) this.document.addNodeChild(node, skeletonNodes[bIndex]);
      } else {
        bone.children.forEach((bIndex) => node.addChild(skeletonNodes[bIndex]));
      }
    }

    this.skeletons[skeletonName] = skeletonNodes;
    return skeletonNodes;
  }

  /**
   *
   * @param {Node} node
   * @param {*} boneTransform
   * @param {*} animationKey
   * @param {*} timeMs
   * @param {*} staticPose
   */
  applyBoneTransformation(
    node,
    boneTransform,
    animationKey,
    timeMs,
    staticPose,
    gltfAnimation
  ) {
    // Tens of thousands of bone frames per rig. Reuse the quaternion
    // while keeping gl-matrix's rounding before normalization.
    const q = this.#rotation;
    const r = boneTransform.rotation;
    quat.set(q,
      (r[0] * -1 * Math.PI) / 180,
      (r[2] * Math.PI) / 180,
      (r[1] * Math.PI) / 180,
      (r[3] * Math.PI) / 180
    );
    quat.normalize(q, q);

    let track = this.samplers.get(node);
    if (!track) {
      track = { input: [], scale: [], rotation: [], translation: [] };
      this.samplers.set(node, track);
    }
    const scale = boneTransform.scale;
    const t = boneTransform.translation;
    track.input.push(timeMs / 1000);
    track.scale.push(scale, scale, scale);
    track.rotation.push(q[0], q[1], q[2], q[3]);
    track.translation.push(-t[0], t[2], -t[1]);
  }

  /**
   * @param {SkeletonHierarchy} skeleton
   * @param {string} animationKey
   * @param {bool} isCharacterAnimation
   * @param {bool} staticPose
   * @param {Node} parentNode
   * @param {int | null} instanceIndex
   * @returns
   */
  applyAnimationToSkeleton(
    skeleton,
    animationKey,
    isCharacterAnimation,
    staticPose,
    skeletonNodes
  ) {
    if (isCharacterAnimation && !staticPose && animationKey === 'pos') {
      return;
    }

    // skeletonNodes.ForEach(node => node.SetLocalTransform(new AffineTransform(MirrorXAxisMatrix), false));
    const animation = skeleton.animations[animationKey];
    /**
     * @type {Object.<string, import('../s3d/animation/track').TrackFragment>}
     */
    const trackArray = isCharacterAnimation
      ? animation.tracksCleanedStripped
      : animation.tracksCleaned;
    /**
     * @type {Object.<string, import('../s3d/animation/track').TrackFragment>}
     */
    const poseArray = isCharacterAnimation
      ? skeleton.animations['pos'].tracksCleanedStripped
      : skeleton.animations['pos'].tracksCleaned;
    if (poseArray === null) {
      return;
    }

    const skeletonChildrenAttachBones =
      this.skeletonChildrenAttachBones[skeleton.model];
    const hasChildren = !!skeletonChildrenAttachBones;
    const gltfAnimation = this._fast ? null : this.document.createAnimation(animationKey);

    let boneNames = this._boneNames;
    if (!boneNames || this._boneNamesSkeleton !== skeleton || this._boneNamesChar !== isCharacterAnimation) {
      boneNames = skeleton.skeleton.map((_, i) => isCharacterAnimation
        ? Animation.CleanBoneAndStripBase(skeleton.boneMapping[i], skeleton.modelBase)
        : Animation.CleanBoneName(skeleton.boneMapping[i]));
      this._boneNames = boneNames;
      this._boneNamesSkeleton = skeleton;
      this._boneNamesChar = isCharacterAnimation;
    }

    const degToRad = Math.PI / 180;
    const isLooped = loopedAnimationKeys.includes(animationKey);
    const q = this.#rotation;

    for (let i = 0; i < skeleton.skeleton.length; i++) {
      const boneName = boneNames[i];
      if (
        staticPose ||
        shouldUsePoseForCharacterHeadBone(skeleton, boneName, animationKey) ||
        !trackArray.hasOwnProperty(boneName)
      ) {
        if (!poseArray.hasOwnProperty(boneName)) {
          continue;
        }

        const poseTransform = poseArray[boneName].trackDefFragment.frames.at(0);
        if (poseTransform === null) {
          continue;
        }
        if (this._fast && !hasChildren && !this.samplers.has(skeletonNodes[i])) {
          const r = poseTransform.rotation;
          quat.set(q, -r[0] * degToRad, r[2] * degToRad, r[1] * degToRad, r[3] * degToRad);
          quat.normalize(q, q);
          const s = poseTransform.scale;
          const t = poseTransform.translation;
          this.samplers.set(skeletonNodes[i], {
            input: new Float32Array([0]),
            scale: new Float32Array([s, s, s]),
            rotation: new Float32Array([q[0], q[1], q[2], q[3]]),
            translation: new Float32Array([-t[0], t[2], -t[1]]),
          });
          continue;
        }
        this.applyBoneTransformation(
          skeletonNodes[i],
          poseTransform,
          animationKey,
          0,
          staticPose,
          gltfAnimation
        );
        if (
          hasChildren &&
          Object.values(skeletonChildrenAttachBones).some((c) => c === boneName)
        ) {
          for (const [key, _value] of Object.entries(
            skeletonChildrenAttachBones
          ).filter((c) => c[1] === boneName)) {
            const childSkeleton = this.skeletons[key];
            for (const childBone of childSkeleton) {
              this.applyBoneTransformation(
                childBone,
                poseTransform,
                animationKey,
                0,
                staticPose,
                gltfAnimation
              );
            }
          }
        }
        continue;
      }

      const frames = trackArray[boneName].trackDefFragment.frames;
      const count = Math.min(animation.frameCount, frames.length);
      const poseScale = poseArray[boneName]?.trackDefFragment?.frames?.at(0)?.scale;
      const add = isCharacterAnimation
        ? animation.animationTimeMs / animation.frameCount
        : skeleton.skeleton[i].track.frameMs;
      const appendLoop = isLooped && count === animation.frameCount && count > 0;

      if (this._fast && !hasChildren && count > 0 && !this.samplers.has(skeletonNodes[i])) {
        const total = count + (appendLoop ? 1 : 0);
        const input = new Float32Array(total);
        const scale = new Float32Array(total * 3);
        const rotation = new Float32Array(total * 4);
        const translation = new Float32Array(total * 3);
        let totalTimeForBone = 0;
        for (let frame = 0; frame < count; frame++) {
          const transform = frames.at(frame);
          const s = isCharacterAnimation && needsHipScaleRepair(boneName, poseScale, transform.scale)
            ? poseScale : transform.scale;
          const r = transform.rotation;
          quat.set(q, -r[0] * degToRad, r[2] * degToRad, r[1] * degToRad, r[3] * degToRad);
          quat.normalize(q, q);
          const t = transform.translation;
          input[frame] = totalTimeForBone / 1000;
          const i3 = frame * 3;
          scale[i3] = s; scale[i3 + 1] = s; scale[i3 + 2] = s;
          const i4 = frame * 4;
          rotation[i4] = q[0]; rotation[i4 + 1] = q[1]; rotation[i4 + 2] = q[2]; rotation[i4 + 3] = q[3];
          translation[i3] = -t[0]; translation[i3 + 1] = t[2]; translation[i3 + 2] = -t[1];
          totalTimeForBone += add;
        }
        if (appendLoop) {
          input[count] = animation.animationTimeMs / 1000;
          const i3 = count * 3;
          scale[i3] = scale[0]; scale[i3 + 1] = scale[1]; scale[i3 + 2] = scale[2];
          const i4 = count * 4;
          rotation[i4] = rotation[0]; rotation[i4 + 1] = rotation[1]; rotation[i4 + 2] = rotation[2]; rotation[i4 + 3] = rotation[3];
          translation[i3] = translation[0]; translation[i3 + 1] = translation[1]; translation[i3 + 2] = translation[2];
        }
        this.samplers.set(skeletonNodes[i], { input, scale, rotation, translation });
        continue;
      }

      let totalTimeForBone = 0;
      const frameTransform = (index) => {
        const transform = frames.at(index);
        return isCharacterAnimation && needsHipScaleRepair(boneName, poseScale, transform.scale)
          ? { ...transform, scale: poseScale }
          : transform;
      };
      for (let frame = 0; frame < count; frame++) {
        const boneTransform = frameTransform(frame);
        this.applyBoneTransformation(
          skeletonNodes[i],
          boneTransform,
          animationKey,
          totalTimeForBone,
          staticPose,
          gltfAnimation
        );

        if (
          frame === animation.frameCount - 1 &&
          isLooped
        ) {
          this.applyBoneTransformation(
            skeletonNodes[i],
            frameTransform(0),
            animationKey,
            animation.animationTimeMs,
            staticPose,
            gltfAnimation
          );
        }

        if (
          hasChildren &&
          Object.values(skeletonChildrenAttachBones).some((c) => c === boneName)
        ) {
          for (const [key, _value] in Object.entries(
            skeletonChildrenAttachBones
          ).filter((c) => c[1] === boneName)) {
            const childSkeleton = this.skeletons[key];
            this.applyBoneTransformation(
              childSkeleton[0],
              boneTransform,
              animationKey,
              0,
              staticPose,
              gltfAnimation
            );
          }
        }

        totalTimeForBone += add;
      }
    }

    if (this._fast) {
      this.document.addAnimation(animationKey, this.samplers, isCharacterAnimation);
    } else {
      writeAnimationChannels(this.document, gltfAnimation, this.samplers,
        isCharacterAnimation ? this.#characterOutputs : null);
    }
    this.samplers.clear();
  }
}
