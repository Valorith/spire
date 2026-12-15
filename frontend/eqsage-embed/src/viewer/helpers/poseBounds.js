import { BoundingBox } from '@babylonjs/core/Culling/boundingBox.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';

// During an idle check the skeleton changes, but its bind vertices and
// influences do not. Read interleaved vertex buffers once per clip and
// bound the skinned points without updating the renderer's picking data.
// Use Babylon directly for morphs and extended or incomplete vertex data.
export function createPoseBoundsSampler(mesh) {
  if (!mesh.skeleton || mesh.morphTargetManager || mesh.numBoneInfluencers > 4) return null;
  const position = mesh.getVerticesData('position');
  const joint = mesh.getVerticesData('matricesIndices');
  const weight = mesh.getVerticesData('matricesWeights');
  if (!position?.length || joint?.length !== position.length / 3 * 4 ||
      weight?.length !== joint.length) return null;
  const min = new Vector3();
  const max = new Vector3();
  const box = new BoundingBox(min, max);

  return () => {
    const matrices = mesh.skeleton.getTransformMatrices(mesh);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let p = 0, i = 0; p < position.length; p += 3, i += 4) {
      const x = position[p], y = position[p + 1], z = position[p + 2];
      const w0 = weight[i];
      const w1 = weight[i + 1];
      const w2 = weight[i + 2];
      const w3 = weight[i + 3];
      let sx, sy, sz;
      // Most classic EQ skinned vertices are bound to a single bone.
      if (w0 > 0 && w1 === 0 && w2 === 0 && w3 === 0) {
        const m = joint[i] * 16;
        sx = Math.fround(x * matrices[m] + y * matrices[m + 4] + z * matrices[m + 8] + matrices[m + 12]);
        sy = Math.fround(x * matrices[m + 1] + y * matrices[m + 5] + z * matrices[m + 9] + matrices[m + 13]);
        sz = Math.fround(x * matrices[m + 2] + y * matrices[m + 6] + z * matrices[m + 10] + matrices[m + 14]);
      } else {
        sx = 0; sy = 0; sz = 0;
        let sum = 0;
        for (let j = i; j < i + 4; j++) {
          const w = weight[j];
          if (!(w > 0)) continue;
          const m = joint[j] * 16;
          sx += w * (x * matrices[m] + y * matrices[m + 4] + z * matrices[m + 8] + matrices[m + 12]);
          sy += w * (x * matrices[m + 1] + y * matrices[m + 5] + z * matrices[m + 9] + matrices[m + 13]);
          sz += w * (x * matrices[m + 2] + y * matrices[m + 6] + z * matrices[m + 10] + matrices[m + 14]);
          sum += w;
        }
        if (!sum) return null;
        sx = Math.fround(sx / sum);
        sy = Math.fround(sy / sum);
        sz = Math.fround(sz / sum);
      }
      if (sx < minX) minX = sx;
      if (sy < minY) minY = sy;
      if (sz < minZ) minZ = sz;
      if (sx > maxX) maxX = sx;
      if (sy > maxY) maxY = sy;
      if (sz > maxZ) maxZ = sz;
    }
    min.set(minX, minY, minZ);
    max.set(maxX, maxY, maxZ);
    box.reConstruct(min, max, mesh.getWorldMatrix());
    return box;
  };
}
