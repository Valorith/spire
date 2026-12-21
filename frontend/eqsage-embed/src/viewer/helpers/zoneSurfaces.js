const numbered = /^m000\d+/i;
// WLD slot names can be anonymous. Only a numbered *resolved* material
// identifies a hidden surface. Coordinate boxes are authoring helpers.
export const isHiddenSurfaceName = name => /-boundary$|(?:^|_)coord(?:s|\d)*$|^coor$|^nurcoord$/i.test(name);
export const isHiddenMaterialName = name => numbered.test(name) || isHiddenSurfaceName(name);
export const isPassThroughName = name => /-passthrough(?:$|[._-])/i.test(name);

// Guard architectural and terrain compounds first so textures like LavaBrick,
// lava_rock_ground01, static basalt Lava2/MAGLAVA01, riverbanks and water walls stay solid surfaces.
const solidSurface = new RegExp(
  'rock|wall|wal(?:\\d|$)|wll|stone|ground|grnd|gnd|bank|bed|brick|brik|floor|flor|flo\\d|ceil|ciel|' +
  'roof|tile|wood|trim|step|stair|door|pillar|arch|pipe|metal|statue|carpet|rug|sign|moss|clf|^slava$|^lava2$|^maglava\\d*$',
  'i',
);

export function surfaceLiquid(name) {
  if (solidSurface.test(name)) {
    return null;
  }
  if (/lava|magma|^(?:hl|l)fall\d*$|^newlav\d*$/i.test(name)) {
    return 'lava';
  }
  if (/^w\d+(?:anim\d*)?$|water|ocean|river|stream|waves?|pond|^(?:icy|gnew|new|b|grn|fake)w(?:at|tr)\d*$|^wf\d+s$|^wafl\d*$|^jpcsea\d*$|^(?:cd_|niwtr|bhnwtr)?falls?\d*$|^niwtrfl\d*$|^bhnwtrfl/i.test(name)) {
    return 'water';
  }
  return null;
}

const flagged = (value, key) =>
  value?.metadata?.gltf?.extras?.[key] === true || value?.metadata?.extras?.[key] === true;

export const hasBoundaryMaterial = material =>
  isHiddenMaterialName(material?.name) || flagged(material, 'boundary');

export const hasPassThroughMaterial = material =>
  isPassThroughName(material?.name) || flagged(material, 'passThrough');

export function isAnimatedSurface(mesh) {
  const metadata = mesh?.material?.metadata;
  const frames = metadata?.gltf?.extras?.frames ?? metadata?.extras?.frames;
  return Array.isArray(frames) && frames.length > 1;
}

export function isWaterMaterial(mesh) {
  if (flagged(mesh, 'spireWaterEffect') || flagged(mesh?.material, 'spireWaterEffect')) return true;
  // Erudin's animated W1 lacks a pass-through flag. A static water texture
  // alone is not enough to remove a solid surface from the collision mesh.
  return isAnimatedSurface(mesh) && surfaceLiquid(mesh.material.name) === 'water';
}

export function isBoundaryMesh(mesh) {
  if (!mesh) return false;
  const { name, material } = mesh;
  if (isHiddenSurfaceName(name) || flagged(mesh, 'boundary') ||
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
  return isPassThroughName(name) || flagged(mesh, 'passThrough') ||
    hasPassThroughMaterial(material) || material?.subMaterials?.some?.(hasPassThroughMaterial) === true;
}
