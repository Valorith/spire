// Every texture or color setter makes Babylon search all submeshes in the
// scene for ones already drawn with that material. A material that has not
// been assigned to a mesh has none, and a busy zone has thousands. The
// callback must be synchronous and must only change such a material.
export const configureNewMaterial = (scene, configure) => {
  const blocked = scene.blockMaterialDirtyMechanism;
  scene._forceBlockMaterialDirtyMechanism?.(true);
  try {
    return configure();
  } finally {
    scene._forceBlockMaterialDirtyMechanism?.(blocked);
  }
};
