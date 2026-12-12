// glTF JOINTS address the skin's matrix palette. Babylon's bones array is
// hierarchy ordered and can also contain non-skin parents (index -1).
const boneName = (bone) =>
  String(bone?.name ?? '').replace(/^Clone of /i, '').trim().toLowerCase();

// Attachment helpers such as head_point have their own bind rotation and
// do not drive the face.
export const isPrimaryHeadBone = (name) => /^(?:he|hehead|head|head_head)$/i.test(name);

const palette = (skeleton) => {
  const bones = new Map();
  skeleton?.bones?.forEach((bone, offset) => {
    const index = bone.getIndex?.() ?? offset;
    if (index >= 0) {
      bones.set(index, boneName(bone));
    }
  });
  return bones;
};

// The embed's lazy Babylon namespace does not export VertexBuffer.
const skinBuffers = [
  ['matricesIndices', 'matricesWeights'],
  ['matricesIndicesExtra', 'matricesWeightsExtra'],
];

export const influencingBoneNames = (mesh, skeleton) => {
  const bones = palette(skeleton);
  const names = new Set();
  for (const [kind, weightKind] of skinBuffers) {
    const indices = mesh.getVerticesData?.(kind);
    if (!indices?.length) continue;
    const weights = mesh.getVerticesData(weightKind);
    for (let i = 0; i < indices.length; i++) {
      const name = bones.get(indices[i]);
      if (name && weights?.[i] !== 0) names.add(name);
    }
  }
  return [...names];
};

export const remapHeadSkin = (mesh, targetSkeleton) => {
  const source = palette(mesh.skeleton);
  const target = palette(targetSkeleton);
  const byName = new Map();
  for (const [index, name] of target) {
    // An ambiguous name is safe only when the original slot still matches.
    if (name) byName.set(name, byName.has(name) ? null : index);
  }

  const unresolved = new Set();
  const changes = [];
  let remappedIndexCount = 0;
  for (const [kind, weightKind] of skinBuffers) {
    const indices = mesh.getVerticesData?.(kind);
    if (!indices?.length) continue;
    const weights = mesh.getVerticesData(weightKind);
    let updated = null;
    for (let i = 0; i < indices.length; i++) {
      const index = indices[i];
      const name = source.get(index);
      if (name && target.get(index) === name) continue;
      // Unused slots can reference helpers absent on the target rig. Keep
      // these in bounds too, since shaders may read even zero-weight slots.
      const mapped = weights?.[i] === 0 ? 0 : byName.get(name);
      if (mapped == null) {
        unresolved.add(name || `index:${index}`);
      } else if (mapped !== index) {
        updated ??= Float32Array.from(indices);
        updated[i] = mapped;
        remappedIndexCount++;
      }
    }
    if (updated) changes.push([kind, updated]);
  }
  if (!target.size || unresolved.size) {
    return { pass: false, remappedIndexCount: 0, unresolvedBones: [...unresolved].sort() };
  }
  if (changes.length) {
    // Clones share immutable GLB geometry. Replace only this clone's buffers
    // after both influence sets have passed validation.
    mesh.makeGeometryUnique();
    for (const [kind, values] of changes) {
      mesh.setVerticesData(kind, values, false, 4);
    }
  }
  mesh.skeleton = targetSkeleton;
  return { pass: true, remappedIndexCount, unresolvedBones: [] };
};
