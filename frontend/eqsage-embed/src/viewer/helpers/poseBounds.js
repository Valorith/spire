import { BoundingBox } from '@babylonjs/core/Culling/boundingBox.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';

const preparedGeometryCache = new WeakMap();

function prepareMeshSkinData(mesh) {
  const position = mesh.getVerticesData('position');
  const joint = mesh.getVerticesData('matricesIndices');
  const weight = mesh.getVerticesData('matricesWeights');
  if (!position?.length || joint?.length !== position.length / 3 * 4 ||
      weight?.length !== joint.length) return null;

  const geom = mesh.geometry;
  const cached = geom && preparedGeometryCache.get(geom);
  if (cached && cached.position === position && cached.joint === joint && cached.weight === weight) {
    return cached;
  }

  // Group single-bone rigid vertices by bone index once per geometry so each
  // frame hoists matrix loads per bone and skips weight branching while
  // producing bit-for-bit identical bounds.
  const byBone = new Map();
  const blendedPos = [];
  const blendedJoints = [];
  const blendedWeights = [];
  let hasZeroWeight = false;

  for (let p = 0, i = 0; p < position.length; p += 3, i += 4) {
    const x = position[p], y = position[p + 1], z = position[p + 2];
    const w0 = weight[i];
    const w1 = weight[i + 1];
    const w2 = weight[i + 2];
    const w3 = weight[i + 3];
    if (w0 > 0 && w1 === 0 && w2 === 0 && w3 === 0) {
      const b = joint[i];
      let list = byBone.get(b);
      if (!list) {
        list = [];
        byBone.set(b, list);
      }
      list.push(x, y, z);
    } else {
      const sum = (w0 > 0 ? w0 : 0) + (w1 > 0 ? w1 : 0) + (w2 > 0 ? w2 : 0) + (w3 > 0 ? w3 : 0);
      if (!sum) {
        hasZeroWeight = true;
        break;
      }
      blendedPos.push(x, y, z);
      blendedJoints.push(joint[i] * 16, joint[i + 1] * 16, joint[i + 2] * 16, joint[i + 3] * 16);
      blendedWeights.push(w0, w1, w2, w3, sum);
    }
  }

  let prepared;
  if (hasZeroWeight) {
    prepared = { position, joint, weight, hasZeroWeight: true };
  } else {
    const boneCount = byBone.size;
    const boneMatrixOffsets = new Int32Array(boneCount);
    const boneEnds = new Int32Array(boneCount);
    let totalRigidFloats = 0;
    for (const list of byBone.values()) totalRigidFloats += list.length;
    const rigidPos = new Float32Array(totalRigidFloats);
    let bIdx = 0;
    let rOff = 0;
    for (const [b, list] of byBone) {
      boneMatrixOffsets[bIdx] = b * 16;
      for (let k = 0; k < list.length; k++) rigidPos[rOff++] = list[k];
      boneEnds[bIdx] = rOff;
      bIdx++;
    }
    const blendedCount = blendedPos.length / 3;
    prepared = {
      position, joint, weight, hasZeroWeight: false,
      boneCount, boneMatrixOffsets, boneEnds, rigidPos,
      bPos: blendedCount ? new Float32Array(blendedPos) : null,
      bJoints: blendedCount ? new Int32Array(blendedJoints) : null,
      bWeights: blendedCount ? new Float32Array(blendedWeights) : null,
    };
  }
  if (geom) preparedGeometryCache.set(geom, prepared);
  return prepared;
}

// During an idle check the skeleton changes, but its bind vertices and
// influences do not. Pre-group single-bone vertices by bone once per
// geometry so each frame hoists matrix loads per bone and skips weight
// branching while producing bit-for-bit identical bounds.
// Use Babylon directly for morphs and extended or incomplete vertex data.
export function createPoseBoundsSampler(mesh) {
  if (!mesh.skeleton || mesh.morphTargetManager || mesh.numBoneInfluencers > 4) return null;
  const prepared = prepareMeshSkinData(mesh);
  if (!prepared) return null;
  if (prepared.hasZeroWeight) return () => null;
  const { boneCount, boneMatrixOffsets, boneEnds, rigidPos, bPos, bJoints, bWeights } = prepared;

  const min = new Vector3();
  const max = new Vector3();
  const box = new BoundingBox(min, max);

  return () => {
    const matrices = mesh.skeleton.getTransformMatrices(mesh);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    let p = 0;
    for (let b = 0; b < boneCount; b++) {
      const m = boneMatrixOffsets[b];
      const m0 = matrices[m], m1 = matrices[m + 1], m2 = matrices[m + 2];
      const m4 = matrices[m + 4], m5 = matrices[m + 5], m6 = matrices[m + 6];
      const m8 = matrices[m + 8], m9 = matrices[m + 9], m10 = matrices[m + 10];
      const m12 = matrices[m + 12], m13 = matrices[m + 13], m14 = matrices[m + 14];
      const end = boneEnds[b];
      for (; p < end; p += 3) {
        const x = rigidPos[p], y = rigidPos[p + 1], z = rigidPos[p + 2];
        const sx = Math.fround(x * m0 + y * m4 + z * m8 + m12);
        const sy = Math.fround(x * m1 + y * m5 + z * m9 + m13);
        const sz = Math.fround(x * m2 + y * m6 + z * m10 + m14);
        if (sx < minX) minX = sx;
        if (sy < minY) minY = sy;
        if (sz < minZ) minZ = sz;
        if (sx > maxX) maxX = sx;
        if (sy > maxY) maxY = sy;
        if (sz > maxZ) maxZ = sz;
      }
    }

    if (bPos) {
      for (let bp = 0, bi = 0, bw = 0; bp < bPos.length; bp += 3, bi += 4, bw += 5) {
        const x = bPos[bp], y = bPos[bp + 1], z = bPos[bp + 2];
        let sx = 0, sy = 0, sz = 0;
        const w0 = bWeights[bw];
        if (w0 > 0) {
          const m = bJoints[bi];
          sx += w0 * (x * matrices[m] + y * matrices[m + 4] + z * matrices[m + 8] + matrices[m + 12]);
          sy += w0 * (x * matrices[m + 1] + y * matrices[m + 5] + z * matrices[m + 9] + matrices[m + 13]);
          sz += w0 * (x * matrices[m + 2] + y * matrices[m + 6] + z * matrices[m + 10] + matrices[m + 14]);
        }
        const w1 = bWeights[bw + 1];
        if (w1 > 0) {
          const m = bJoints[bi + 1];
          sx += w1 * (x * matrices[m] + y * matrices[m + 4] + z * matrices[m + 8] + matrices[m + 12]);
          sy += w1 * (x * matrices[m + 1] + y * matrices[m + 5] + z * matrices[m + 9] + matrices[m + 13]);
          sz += w1 * (x * matrices[m + 2] + y * matrices[m + 6] + z * matrices[m + 10] + matrices[m + 14]);
        }
        const w2 = bWeights[bw + 2];
        if (w2 > 0) {
          const m = bJoints[bi + 2];
          sx += w2 * (x * matrices[m] + y * matrices[m + 4] + z * matrices[m + 8] + matrices[m + 12]);
          sy += w2 * (x * matrices[m + 1] + y * matrices[m + 5] + z * matrices[m + 9] + matrices[m + 13]);
          sz += w2 * (x * matrices[m + 2] + y * matrices[m + 6] + z * matrices[m + 10] + matrices[m + 14]);
        }
        const w3 = bWeights[bw + 3];
        if (w3 > 0) {
          const m = bJoints[bi + 3];
          sx += w3 * (x * matrices[m] + y * matrices[m + 4] + z * matrices[m + 8] + matrices[m + 12]);
          sy += w3 * (x * matrices[m + 1] + y * matrices[m + 5] + z * matrices[m + 9] + matrices[m + 13]);
          sz += w3 * (x * matrices[m + 2] + y * matrices[m + 6] + z * matrices[m + 10] + matrices[m + 14]);
        }
        const sum = bWeights[bw + 4];
        sx = Math.fround(sx / sum);
        sy = Math.fround(sy / sum);
        sz = Math.fround(sz / sum);
        if (sx < minX) minX = sx;
        if (sy < minY) minY = sy;
        if (sz < minZ) minZ = sz;
        if (sx > maxX) maxX = sx;
        if (sy > maxY) maxY = sy;
        if (sz > maxZ) maxZ = sz;
      }
    }

    min.set(minX, minY, minZ);
    max.set(maxX, maxY, maxZ);
    box.reConstruct(min, max, mesh.getWorldMatrix());
    return box;
  };
}
