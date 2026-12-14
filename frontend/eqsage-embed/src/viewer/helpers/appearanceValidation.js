const toCount = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const getMaterialTexture = (material) =>
  material?.albedoTexture ??
  material?._albedoTexture ??
  material?.diffuseTexture ??
  material?._diffuseTexture ??
  material?.emissiveTexture ??
  material?._emissiveTexture ??
  null;

const SEMANTIC_HEAD_ORIENTATION_POLICIES = new Map([
  // The Iksar skeleton's separate head archive exposes stable cranium and jaw
  // material anchors. Comparing their rendered world-space centers catches a
  // genuinely inverted deforming head without applying a destructive rig
  // transform to an asset that is already authored upright.
  ['iks', {
    // ikshe00 uses 0001 for the cranium; ikshe01 uses 0006 for its crest.
    upperMaterials: ['ikshe0001', 'ikshe0006'],
    lowerMaterials: ['ikshe0005'],
    upperLabel: 'cranium',
    lowerLabel: 'jaw',
    minimumSeparationRatio: 0.01,
  }],
]);

export const getSemanticHeadOrientationPolicy = (modelName) => {
  const policy = SEMANTIC_HEAD_ORIENTATION_POLICIES.get(
    `${modelName ?? ''}`.trim().slice(0, 3).toLowerCase()
  );
  return policy ? { ...policy } : null;
};

export const evaluateSemanticHeadOrientation = ({
  policy,
  upperCenterY,
  lowerCenterY,
  modelHeight,
}) => {
  if (!policy) {
    return {
      required: false,
      measurable: false,
      pass: true,
    };
  }

  const normalizedHeight = Math.abs(Number(modelHeight));
  const minimumSeparation = Number.isFinite(normalizedHeight)
    ? Math.max(0.001, normalizedHeight * Number(policy.minimumSeparationRatio ?? 0))
    : 0.001;
  const hasCoordinate = (value) =>
    value !== null &&
    value !== undefined &&
    value !== '' &&
    Number.isFinite(Number(value));
  const measurable = hasCoordinate(upperCenterY) && hasCoordinate(lowerCenterY);
  const normalizedUpperY = measurable ? Number(upperCenterY) : null;
  const normalizedLowerY = measurable ? Number(lowerCenterY) : null;
  const separation = measurable
    ? normalizedUpperY - normalizedLowerY
    : null;

  return {
    ...policy,
    required: true,
    measurable,
    pass: measurable && separation >= minimumSeparation,
    upperCenterY: measurable ? normalizedUpperY : null,
    lowerCenterY: measurable ? normalizedLowerY : null,
    separation,
    minimumSeparation,
  };
};

export const inspectHeadTextureOrientation = (
  material,
  orientationPolicy
) => {
  const texture = getMaterialTexture(material);
  const requestedInvertY = texture?._texture?._spireSageRequestedInvertY;
  const uploadInvertY = texture?._texture?._spireSageUploadInvertY;
  const uploadOrientationMismatch =
    typeof requestedInvertY === 'boolean' &&
    typeof uploadInvertY === 'boolean' &&
    requestedInvertY !== uploadInvertY;
  const geometryUvFlipped =
    material?.metadata?.gltf?.extras?.spireSkinnedVFlipped === true ||
    material?.metadata?.extras?.spireSkinnedVFlipped === true ||
    material?.metadata?.spireSkinnedVFlipped === true;
  const expectsGeometryUvFlip = orientationPolicy?.geometryUvFlipped === true;
  const expectsRuntimeTextureVFlip =
    orientationPolicy?.runtimeTextureVFlipped === true;
  const runtimeTextureVFlipped = Number(texture?.vScale ?? 1) < 0;
  const expectedEffectiveVFlip =
    expectsGeometryUvFlip !== expectsRuntimeTextureVFlip;
  const effectiveVFlip = geometryUvFlipped !== runtimeTextureVFlipped;

  return {
    material: material?.name ?? '',
    texture: texture?.name ?? texture?.url ?? '',
    requestedInvertY,
    uploadInvertY,
    vOffset: texture?.vOffset,
    vScale: texture?.vScale,
    geometryUvFlipped,
    runtimeTextureVFlipped,
    expectsGeometryUvFlip,
    expectsRuntimeTextureVFlip,
    effectiveVFlip,
    expectedEffectiveVFlip,
    uploadOrientationMismatch,
    risk:
      effectiveVFlip !== expectedEffectiveVFlip || uploadOrientationMismatch,
  };
};

// These race entries are particles/boundaries rather than visible character
// bodies in the shipped client art. Keep the list deliberately narrow so a
// newly invisible NPC cannot pass merely because every material is marked as
// an effect or boundary.
export const KNOWN_EFFECT_ONLY_CHARACTER_MODELS = new Set([
  'gsm',
  'gsf',
  'gsn',
  'tpn',
]);

export const isKnownEffectOnlyCharacterModel = (modelName) =>
  KNOWN_EFFECT_ONLY_CHARACTER_MODELS.has(
    `${modelName ?? ''}`.trim().slice(0, 3).toLowerCase()
  );

export const isInvisibleBoundaryMaterial = (material) =>
  !!material && (
    /^m000\d+$/i.test(material.name ?? '') ||
    material.metadata?.gltf?.extras?.boundary === true ||
    material.metadata?.extras?.boundary === true ||
    material.alpha === 0
  );

// The original particle emitter has no visible animated body. A custom
// replacement with real artwork must still pass the usual animation checks.
export const usesEffectGuide = (modelName, container) =>
  isKnownEffectOnlyCharacterModel(modelName) &&
  container?.materials?.length > 0 &&
  container.materials.every(isInvisibleBoundaryMaterial);

// Character materials encode the appearance version in a four-character
// suffix (for example HUMCH0001 or HUFUAsk01). Object materials such as
// ERBEDSIDE can also be attached to race-coded spawns, but their trailing
// letters are semantic names and must never be rewritten as appearance slots.
// Some classic archives (including Iksar) expose skin only through
// appearance 00. Preserve the part and UV slot in either direction.
export function defaultSkinSlot(name) {
  const match = /^([a-z0-9]{3}[a-z]{2})sk(\d{2})(\.png)?$/i.exec(name);
  return match ? (`${match[1] }00${ match[2] }${match[3] ?? ''}`).toLowerCase() : null;
}

export const isCharacterAppearanceMaterialName = (materialName) =>
  /^[a-z0-9]{3,}(?:\d{4}|sk\d{2})$/i.test(`${materialName ?? ''}`);

// Accept an intentionally untextured EQG material only when the importer
// identified the shader and every vertex really has a color.
export const vertexColorMaterials = (meshes) => {
  const materials = new Set();
  for (const mesh of meshes) {
    const material = mesh.material;
    if (!material?.metadata?.gltf?.extras?.spireVertexColorOnly) continue;
    const colors = mesh.getVerticesData?.('color');
    if (colors?.length && colors.length === mesh.getTotalVertices() * 4 &&
        colors.every(Number.isFinite)) materials.add(material);
  }
  return materials;
};

export const evaluateAppearanceVariant = (
  appearance,
  { requireHeadTexture = false } = {}
) => {
  const violations = [];
  const materialSlotCount = toCount(appearance?.materialSlotCount);
  const effectOnlyMaterialCount = toCount(appearance?.effectOnlyMaterialCount);
  const texturedSlotCount = toCount(appearance?.texturedSlotCount);
  const ordinaryMaterialCount = Math.max(
    0,
    materialSlotCount - effectOnlyMaterialCount - toCount(appearance?.vertexColorMaterialCount)
  );
  const untexturedRenderedMaterialCount = Math.max(
    toCount(appearance?.untexturedRenderedMaterialCount),
    ordinaryMaterialCount - texturedSlotCount
  );

  if (appearance?.renderPass !== true) violations.push('render-failed');
  if (materialSlotCount === 0) violations.push('missing-rendered-materials');
  if (untexturedRenderedMaterialCount > 0) {
    violations.push('untextured-rendered-material');
  }
  if (toCount(appearance?.pendingTextureCount) > 0) {
    violations.push('texture-pending');
  }
  if (toCount(appearance?.suspiciousTinyTextureCount) > 0) {
    violations.push('transparent-texture-fallback');
  }
  if (toCount(appearance?.headOrientationRiskCount) > 0) {
    violations.push('head-texture-orientation');
  }
  if (toCount(appearance?.nonFiniteBoneMatrixCount) > 0) {
    violations.push('invalid-bone-matrix');
  }
  if (
    ordinaryMaterialCount > 0 &&
    texturedSlotCount === 0
  ) {
    violations.push('untextured-model');
  }
  if (
    requireHeadTexture &&
    (appearance?.headTextureSignatures?.length ?? 0) === 0
  ) {
    violations.push('missing-head-texture');
  }

  return {
    ...appearance,
    ordinaryMaterialCount,
    untexturedRenderedMaterialCount,
    invariantViolations: [...new Set(violations)],
    invariantPass: violations.length === 0,
  };
};

export const evaluateFaceVariantDeterminism = (
  faceVariants = [],
  { expectedVariantCount = 8 } = {}
) => {
  const signatures = faceVariants.map((variant) =>
    (variant.headTextureSignatures ?? []).join('|')
  );
  const nonEmptySignatures = signatures.filter(Boolean);
  const uniqueSignatures = [...new Set(nonEmptySignatures)];
  const duplicateSignatures = [...new Set(
    nonEmptySignatures.filter(
      (signature, index) => nonEmptySignatures.indexOf(signature) !== index
    )
  )];
  const violations = [];

  if (faceVariants.length !== expectedVariantCount) {
    violations.push('face-variant-count-mismatch');
  }
  if (nonEmptySignatures.length !== faceVariants.length) {
    violations.push('face-variant-texture-missing');
  }
  if (uniqueSignatures.length !== faceVariants.length) {
    violations.push('face-variant-texture-duplicate');
  }

  return {
    expectedVariantCount,
    observedVariantCount: faceVariants.length,
    uniqueSignatureCount: uniqueSignatures.length,
    signatures,
    duplicateSignatures,
    violations,
    pass: violations.length === 0,
  };
};
