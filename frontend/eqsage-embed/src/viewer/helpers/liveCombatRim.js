import { Constants } from '@babylonjs/core/Engines/constants.js';
import { FresnelParameters } from '@babylonjs/core/Materials/fresnelParameters.js';
import { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';

export const combatColor = '#ff2343';

export function combatRimMaterial(scene) {
  const material = new StandardMaterial('live-combat-rim', scene);
  material.disableLighting = true;
  material.emissiveColor = Color3.FromHexString(combatColor);
  material.backFaceCulling = false;
  // Shade only pixels the body wrote, respecting walls and texture cutouts.
  material.depthFunction = Constants.EQUAL;
  material.disableDepthWrite = true;
  // Keep front-facing surfaces clear so armor colors still read.
  material.alpha = .01;
  material.opacityFresnelParameters = new FresnelParameters({ power: .32, leftColor: new Color3(.82, .82, .82) });
  return material;
}

function rimSurface(part, body, shared) {
  if (!body || body.disableColorWrite || body.alpha <= 0) return null;
  if (!body.needAlphaBlendingForMesh(part)) return shared;
  // Only reproduce ordinary glTF and StandardMaterial alpha. An additive
  // effect can be invisible even where its texture has full alpha.
  if (body.alphaMode !== Constants.ALPHA_COMBINE || body.needAlphaTestingForMesh(part) ||
      !(body instanceof PBRMaterial || body instanceof StandardMaterial)) return null;

  const scene = part.getScene();
  const material = new StandardMaterial('live-combat-rim-blend', scene);
  // Blended parts normally leave the depth buffer untouched. Still test
  // against opaque scenery, without hiding anything behind this surface.
  material.depthFunction = scene.getEngine().useReverseDepthBuffer ? Constants.GEQUAL : Constants.LEQUAL;
  material.disableDepthWrite = true;
  material.backFaceCulling = body.backFaceCulling;
  material.sideOrientation = body.sideOrientation;
  material.disableLighting = true;
  material.fogEnabled = false;
  // Babylon adds opacity Fresnel *after* sampling alpha. Put the same
  // falloff on the light instead so a clear texel contributes nothing.
  material.alphaMode = Constants.ALPHA_ADD;
  material.transparencyMode = StandardMaterial.MATERIAL_ALPHABLEND;
  material.emissiveColor = shared.emissiveColor;
  material.emissiveFresnelParameters = shared.opacityFresnelParameters;
  material.useEmissiveAsIllumination = true;
  material.alpha = body.alpha;
  material.opacityTexture = body.opacityTexture;
  if (body.useAlphaFromAlbedoTexture || body.useAlphaFromDiffuseTexture) {
    material.diffuseTexture = body.albedoTexture ?? body.diffuseTexture;
    material.useAlphaFromDiffuseTexture = true;
  }
  return material;
}

// Babylon stores the thin-instance matrix and walk attributes on Geometry.
// A second draw can reuse all of them, including subsequent buffer growth.
export function combatRim(part, shared) {
  const slots = part.material
    ? (part.material.subMaterials ?? [part.material]).map(body => rimSurface(part, body, shared))
    : [shared];
  if (!slots.some(Boolean)) return null;
  const rim = new Mesh(`live-combat-rim-${part.name}`, part.getScene());
  rim.parent = part;
  rim.isPickable = false;
  rim.alwaysSelectAsActiveMesh = true;
  rim.doNotSyncBoundingInfo = true;
  rim.useVertexColors = part.useVertexColors && part.hasVertexAlpha;
  rim.hasVertexAlpha = part.hasVertexAlpha;
  rim.numBoneInfluencers = part.numBoneInfluencers;
  rim.skeleton = part.skeleton;
  rim.bakedVertexAnimationManager = part.bakedVertexAnimationManager;
  part.geometry.applyToMesh(rim);
  // BabylonSpawn can merge several primitives. Keep a single draw when
  // they all use the shared depth-tested rim.
  if (slots.every(slot => slot === slots[0])) {
    rim.material = slots[0];
  } else {
    const multi = new MultiMaterial(rim.name, part.getScene());
    multi.subMaterials = slots;
    rim.material = multi;
    rim.releaseSubMeshes();
    for (const sub of part.subMeshes) {
      if (slots[sub.materialIndex]) sub.clone(rim);
    }
    rim.onDisposeObservable.addOnce(() => multi.dispose());
  }
  rim.sideOrientation = part.sideOrientation;
  for (const slot of slots) {
    if (slot && slot !== shared) rim.onDisposeObservable.addOnce(() => slot.dispose());
  }
  return rim;
}
