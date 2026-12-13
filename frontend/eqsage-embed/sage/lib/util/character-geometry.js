// The classic right hip can have a native scale of 0.0234375. Shared motion
// tracks sometimes reset it to 1, stretching an otherwise valid leg mesh.
// Keep translation, rotation, and all normally proportioned scales intact.
export const needsHipScaleRepair = (bone, pose, scale) =>
  /^pebuttr$/i.test(bone) && pose > 0 && pose < 0.1 && scale > 10 * pose;

export const repairCachedHipScale = (groups) => {
  const pose = groups.find((group) => /^pos$/i.test(group.name));
  const hip = pose?.targetedAnimations.find(({ target, animation }) =>
    /^pebuttr$/i.test(target?.name) && animation.targetProperty === 'scaling'
  );
  const scale = hip?.animation.getKeys()[0]?.value;
  if (!scale) return;
  for (const group of groups) {
    for (const { target, animation } of group.targetedAnimations) {
      if (target !== hip.target || animation.targetProperty !== 'scaling') continue;
      const keys = animation.getKeys();
      const invalid = ({ value }) => needsHipScaleRepair(target.name, scale.x, value.x);
      if (keys.some(invalid)) {
        animation.setKeys(keys.map((key) => invalid(key) ? { ...key, value: scale.clone() } : key));
      }
    }
  }
};

// The last two size fields in racedata.txt supply the male and female
// defaults used by EQEmu when npc_types.size is zero or negative.
const sizesByClient = new WeakMap();
const readRaceSizes = async (root) => {
  const file = await (await root.getFileHandle('racedata.txt')).getFile();
  const sizes = new Map();
  for (const row of (await file.text()).split(/\r?\n/)) {
    const fields = row.split('^');
    if (fields.length < 91 || !/^\d+$/.test(fields[0])) continue;
    sizes.set(Number(fields[0]), [Number(fields[89]), Number(fields[90])]);
  }
  return sizes;
};

export const zoneSpawnScale = async (root, { size, race, gender }) => {
  // EQEmu's NPC constructor treats the original lava dragon and wurm as
  // fixed-size actors. Their meshes are already large in the archive.
  if (Number(race) === 49 || Number(race) === 158) return 1;
  if (Number(size) > 0 || !root?.getFileHandle) return getSpawnScale(size);
  if (!sizesByClient.has(root)) {
    sizesByClient.set(root, readRaceSizes(root).catch(() => new Map()));
  }
  const sizes = await sizesByClient.get(root);
  return getSpawnScale(sizes.get(Number(race))?.[Number(gender) === 1 ? 1 : 0]);
};

export const getSpawnScale = (size) => {
  const value = Number(size);
  return Number.isFinite(value) && value > 0 ? value / 6 : 1;
};

// glTF requires four joint indices and normalized weights per vertex.
// Unbound vertices use the identity joint appended after the real bones.
export function appendSkinWeights(primitive, assignment, boneIndices, identityJoint) {
  const { joints, weights } = primitive;
  const start = weights.length;
  let total = 0;
  for (const { bone, weight } of assignment?.weights ?? []) {
    const joint = boneIndices[bone];
    if (joint === undefined || !Number.isFinite(weight) || weight <= 0) continue;
    joints.push(joint);
    weights.push(weight);
    total += weight;
  }
  if (!total) {
    joints.push(identityJoint);
    weights.push(1);
  } else if (total !== 1) {
    for (let i = start; i < weights.length; i++) weights[i] /= total;
  }
  while (weights.length < start + 4) {
    joints.push(0);
    weights.push(0);
  }
}

// The first clip on destructible scenery is often its destruction animation.
export const BREAKABLE_MODELS = new Set(['bon', 'box', 'brl', 'cpt', 'cst', 'rak', 'tbl', 'vas']);

// Primary WLD meshes are simultaneous parts of one actor. The eyes, armor
// and body can share bones but each part has its own vertex and face indices.
// Only the explicit heads and secondary meshes are independently selectable.
export function characterMeshes(skeleton) {
  const { meshes, secondaryMeshes, modelBase } = skeleton;
  // Eye of Zomm has no skinned mesh list. Its geometry is referenced
  // directly by a joint. Skinned actors can also have old rigid copies of
  // their limbs on the bones, so use these references only for empty rigs.
  if (!meshes.length && !secondaryMeshes.length) {
    const rigidJoints = new Map();
    skeleton.skeleton?.forEach((bone, joint) => {
      const part = bone.meshReference?.mesh;
      if (part?.materialList && part.indices?.length) rigidJoints.set(part, joint);
    });
    const parts = [...rigidJoints.keys()];
    if (parts.length && parts.every((part) => part.materialList === parts[0].materialList)) {
      return [{ name: modelBase, materialList: parts[0].materialList, parts, rigidJoints }];
    }
  }
  // Sarnak Spirit's SNNHE00 is the chest and arms of SSN. It is not a
  // selectable head for that skeleton despite the familiar suffix.
  const isHead = (mesh) => mesh.name.slice(0, 3).toLowerCase() === modelBase &&
    /^he\d\d(?:_|$)/i.test(mesh.name.slice(3));
  // Pixies and fairies split the head and wings. The Coldain king splits
  // his crown and limbs. Neither pair is a set of interchangeable heads.
  const fixed = /^(cok|faf|pif)$/i.test(modelBase) &&
    meshes.some((mesh) => /^...he01(?:_|$)/i.test(mesh.name));
  const body = fixed ? meshes : meshes.filter((mesh) => !isHead(mesh));
  if (body.length < 2 || !/^[a-z0-9]{3}$/i.test(modelBase) ||
      !body.every((mesh) => mesh.materialList === body[0].materialList)) {
    return meshes.concat(secondaryMeshes);
  }
  return [
    { name: modelBase, materialList: body[0].materialList, parts: body, fixed },
    ...(fixed ? [] : meshes.filter(isHead)),
    ...secondaryMeshes,
  ];
}

export function* characterMaterialGroups(mesh) {
  for (const part of mesh.parts ?? [mesh]) {
    const joints = new Uint16Array(part.vertices.length);
    if (mesh.rigidJoints) joints.fill(mesh.rigidJoints.get(part));
    part.mobPieces.forEach((range, bone) => {
      if (range) joints.fill(part.jointMap?.[bone] ?? bone, range.start, range.start + range.count);
    });
    let start = 0;
    for (const group of part.materialGroups) {
      yield { part, group, start, joints };
      start += group.polygonCount;
    }
  }
}

export const equipmentJointName = (bone, prefix) =>
  bone.name.slice(prefix.length).replace(/_DAG$/i, '').toLowerCase();

// The equipment's NULL joint is local to HEHEAD. Reuse the exact animated
// joints of the body. Some braids and beards add a terminal joint missing
// from the body. Retain its local pose relative to the last shared joint.
export function mapEquipmentJoints(rig, bodyJoints, tips) {
  const joints = [];
  const parents = [];
  rig.skeleton.forEach((bone, index) => {
    for (const child of bone.children) parents[child] = index;
  });
  for (const [index, bone] of rig.skeleton.entries()) {
    const name = equipmentJointName(bone, rig.modelBase);
    if (!name || name === 'null') {
      joints.push(bodyJoints.get('hehead'));
    } else if (bodyJoints.has(name)) {
      joints.push(bodyJoints.get(name));
    } else {
      const parent = joints[parents[index]];
      const pose = bone.track?.trackDefFragment?.frames?.[0];
      if (parent == null || !pose) return null;
      joints.push(bodyJoints.size + tips.length);
      tips.push({ name: `${rig.modelBase}_${name}`, parent, pose });
    }
  }
  return joints;
}
