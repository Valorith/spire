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
    this._fast = typeof doc?.addAnimation === 'function';
    this.skeletonNodes = skeletonNodes;
    this.bones = bones;
    this.boneIndices = boneIndices;
    this._boneByName = new Map();
    for (const b of bones) {
      if (!this._boneByName.has(b.name)) this._boneByName.set(b.name, b);
    }
    this._nodeByName = new Map();
    for (const n of skeletonNodes) {
      const name = this._fast ? doc.nodes[n].name : n.getName();
      if (!this._nodeByName.has(name)) this._nodeByName.set(name, n);
    }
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

    const gltfAnimation = this._fast ? null : this.document.createAnimation(`${name}-nooffset`);
    for (const ani of animation.boneAnimations) {
      const node = this._nodeByName.get(ani.boneName);
      const bone = this._boneByName.get(ani.boneName);
      if (bone === undefined || node === undefined) {
        continue;
      }
      // ANI transforms are local. The node hierarchy composes the parents.
      let track = samplers.get(node);
      const frames = ani.animationFrames;
      if (!track && frames.length) {
        const len = frames.length;
        const input = new Float32Array(len);
        const scale = new Float32Array(len * 3);
        const rotation = new Float32Array(len * 4);
        const translation = new Float32Array(len * 3);
        for (let i = 0; i < len; i++) {
          const frame = frames[i];
          quat.set(q, frame.rotX, frame.rotZ, frame.rotY, frame.rotW);
          quat.normalize(q, q);
          input[i] = frame.ms / 1000;
          const i3 = i * 3;
          scale[i3] = frame.scaleX;
          scale[i3 + 1] = frame.scaleZ;
          scale[i3 + 2] = frame.scaleY;
          const i4 = i * 4;
          rotation[i4] = q[0];
          rotation[i4 + 1] = q[1];
          rotation[i4 + 2] = q[2];
          rotation[i4 + 3] = q[3];
          translation[i3] = frame.x;
          translation[i3 + 1] = frame.z;
          translation[i3 + 2] = frame.y;
        }
        samplers.set(node, { input, scale, rotation, translation });
      } else {
        for (const frame of frames) {
          if (!track) {
            track = { input: [], scale: [], rotation: [], translation: [] };
            samplers.set(node, track);
          } else if (track.input instanceof Float32Array) {
            track = {
              input: Array.from(track.input),
              scale: Array.from(track.scale),
              rotation: Array.from(track.rotation),
              translation: Array.from(track.translation),
            };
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
    }
    if (this._fast) {
      this.document.addAnimation(`${name}-nooffset`, samplers, character);
    } else {
      writeAnimationChannels(this.document, gltfAnimation, samplers, character ? this.#characterOutputs : null);
    }
  }
}
