export const CHARACTER_HEAD_TEXTURE_PATTERN =
  /^[a-z0-9]{3}(?:he(?:\d{2}|sk)\d{2}|fa\d{4})$/i;

export const normalizeCharacterMaterialName = (materialName) =>
  `${materialName ?? ''}`.split(/_mdf/i)[0].toLowerCase();

// These legacy GLBs already address the cached face bitmap correctly. The
// current WLD exporter records the V conversion for every skinned material,
// including separate heads and faces integrated into the body.
export const CHARACTER_HEAD_NATIVE_UV_MODELS = new Set([
  'brf',
  'brm',
  'fef',
  'gff',
  'qcf',
  'shf',
]);
const CHARACTER_HEAD_NATIVE_UV_MATERIAL_PATTERN =
  /^[a-z0-9]{3}(?:he(?:00|sk)\d{2}|fa\d{4})$/i;

// A face swap changes the bitmap, but the UV layout belongs to the mesh's
// original material. Preserve that provenance through repeated swaps.
export const getCharacterHeadOrientationPolicy = (material) => {
  const materialName = material?.metadata?.spireHeadSourceName ?? material?.name ?? material;
  const normalizedName = normalizeCharacterMaterialName(materialName);
  const isCharacterHead = CHARACTER_HEAD_TEXTURE_PATTERN.test(normalizedName);
  const modelName = normalizedName.slice(0, 3);
  const metadata = material?.metadata;
  const extras = metadata?.gltf?.extras ?? metadata?.extras ?? metadata;
  const tagged = typeof extras?.spireSkinnedVFlipped === 'boolean';
  const usesNativeHeadUv =
    isCharacterHead && !tagged &&
    CHARACTER_HEAD_NATIVE_UV_MODELS.has(modelName) &&
    CHARACTER_HEAD_NATIVE_UV_MATERIAL_PATTERN.test(normalizedName);

  return {
    isCharacterHead,
    modelName,
    usesNativeHeadUv,
    geometryUvFlipped: isCharacterHead && !usesNativeHeadUv,
    runtimeTextureVFlipped: false,
  };
};
