import { quat, vec3 } from 'gl-matrix';
import { writeAnimationChannels } from '../../util/animation-channels';

export class EQGAnimationWriter {
  #characterOutputs = new Map();

  /** @type {import('@gltf-transform/core').Document} **/
  document = null;

  /**
   * @type {[import('@gltf-transform/core').Node]}
   */
  skeletonNodes = [];

  /**
   * @type {[import('../model/model').Bone]}
   */
  bones = [];

  /**
   * @type {[Number]}
   */
  boneIndices = [];

  /**
   *
   * @param {import('@gltf-transform/core').Document} doc
   * @param {[import('@gltf-transform/core').Node]} skeletonNodes
   */
  constructor(doc, skeletonNodes, bones, boneIndices) {
    this.document = doc;
    this.skeletonNodes = skeletonNodes;
    this.bones = bones;
    this.boneIndices = boneIndices;
  }

  /**
   * Apply the first frame of the animation directly to the skeleton nodes.
   *
   * @param {import('../model/model').Animation} animation - The animation data.
   * @param {string} name - The name of the animation.
   * @param {number} frameIndex - The frame index to apply (0 for the first frame).
   */
  applyAnimationFrame(animation) {
    if (!animation.boneAnimations.length) {
      return;
    }

    for (const ani of animation.boneAnimations) {
      const node = this.skeletonNodes.find((n) => n.getName() === ani.boneName);
      const bone = this.bones.find((b) => b.name === ani.boneName);
      if (!bone || !node) {
        console.log(`No skeleton target for animation node ${ani.boneName}`);
        continue;
      }

      const scaleVector = vec3.fromValues(
        bone.scaleX,
        bone.scaleZ,
        bone.scaleY
      );

      const rotationQuaternion = quat.fromValues(
        bone.rotX,
        bone.rotZ,
        bone.rotY,
        bone.rotW
      );

      const translationVector = vec3.fromValues(
        bone.x,
        bone.z,
        bone.y
      );

      // Apply transformations directly to the node
      node.setScale(scaleVector);
      node.setRotation(rotationQuaternion);
      node.setTranslation(translationVector);

      console.log(`Applied first frame to node: ${ani.boneName}`);
      
    }
  }
  /**
   *
   * @param {import('../model/model').Animation} animation
   * @param {string} name
   * @param {boolean} character Share matching tracks in this character's document.
   */
  applyAnimation(animation, name, character = false) {
    if (!animation.boneAnimations.length) {
      return;
    }
    const samplers = new Map();
    const q = quat.create();

    const gltfAnimation = this.document.createAnimation(`${name}-nooffset`);
    for (const ani of animation.boneAnimations) {
      const node = this.skeletonNodes.find((n) => n.getName() === ani.boneName);
      const bone = this.bones.find((b) => b.name === ani.boneName);
      if (!bone || !node) {
        console.log(`No skeleton target for animation node ${ani.boneName}`);
        continue;
      }
      // ANI transforms are local. The node hierarchy composes the parents.
      let track = samplers.get(node);
      for (const frame of ani.animationFrames) {
        if (!track) {
          track = { input: [], scale: [], rotation: [], translation: [] };
          samplers.set(node, track);
        }
        quat.set(q, frame.rotX, frame.rotZ, frame.rotY, frame.rotW);
        quat.normalize(q, q);
        track.input.push(frame.ms / 1000);
        track.scale.push(frame.scaleX, frame.scaleZ, frame.scaleY);
        track.rotation.push(q[0], q[1], q[2], q[3]);
        track.translation.push(frame.x, frame.z, frame.y);
      }
    }
    writeAnimationChannels(this.document, gltfAnimation, samplers, character ? this.#characterOutputs : null);
  }
}
