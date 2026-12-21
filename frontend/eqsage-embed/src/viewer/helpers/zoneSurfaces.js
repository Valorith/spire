const numbered = /^m000\d+/i;
const flagged = (value, key) =>
  value?.metadata?.gltf?.extras?.[key] === true || value?.metadata?.extras?.[key] === true;

export const hasBoundaryMaterial = material =>
  numbered.test(material?.name) || flagged(material, 'boundary');

export const hasPassThroughMaterial = material => flagged(material, 'passThrough');

export function isBoundaryMesh(mesh) {
  if (!mesh) return false;
  const { name, material } = mesh;
  if (/-boundary$/i.test(name) || flagged(mesh, 'boundary') ||
      hasBoundaryMaterial(material) || material?.subMaterials?.some?.(hasBoundaryMaterial)) {
    return true;
  }
  if (!numbered.test(name)) return false;

  // A WLD slot such as Unrest's M0005_MDF can resolve to ordinary ground
  // (Xgrasdir). Keep the boundary fallback for unresolved and hidden slots.
  const shader = material?.metadata?.gltf?.extras?.eqShader ?? material?.metadata?.extras?.eqShader;
  return !material?.name || !(material.albedoTexture || material.diffuseTexture) ||
    material.alpha === 0 || flagged(material, 'invisible') || flagged(mesh, 'invisible') ||
    (shader != null && (!Number.isInteger(shader) || shader < 0 || shader > 6));
}

export function isPassThroughMesh(mesh) {
  if (!mesh) return false;
  const { name, material } = mesh;
  return /-passthrough(?:$|[._-])/i.test(name) || flagged(mesh, 'passThrough') ||
    hasPassThroughMaterial(material) || material?.subMaterials?.some?.(hasPassThroughMaterial) === true;
}
