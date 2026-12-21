import { Accessor, Document, WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRMaterialsSpecular } from '@gltf-transform/extensions';

import { mat4, quat, vec3 } from 'gl-matrix';
import { getEQFileExists } from '../../util/fileHandler';
import { EQG_TEXTURE_CACHE_VERSION, PREVIEW_CHARACTER_MODEL_CACHE_VERSION } from '../../model/constants';
import { EQGAnimationWriter } from './eqg-animation';
import { triangleIndices } from './triangle-indices';
import { appendSkinWeights } from '../../util/character-geometry';
import { FastGlbBuilder } from '../../util/fast-glb';

const io = new WebIO().registerExtensions(ALL_EXTENSIONS);

// Some copied material records point at another model or zone. Prefer
// the matching image from the same archive when it is available.
const localTextures = {
  xhf: { c_xhm_head_s00_m01_c: 'c_xhf_head_s00_m01_c' },
  i10: { sb_rock01_10n: 'i10_rock01_10n' },
  unm: { c_unm_bd_s05_n: 'c_unm_sd_s05_n' },
};

export function markWaterMaterial(material, shader) {
  if (!/^Opaque_MaxWater(?:Fall)?\.fx$/i.test(shader)) return;
  material.setExtras({ ...material.getExtras(), spireWaterEffect: true });
  // Some water planes rely entirely on the client shader for their color.
  if (!material.getBaseColorTexture()) material.setBaseColorFactor([0.08, 0.3, 0.42, 1]);
}

/**
 *
 * @param {string} modelFile
 * @param {import('../model/model').Model} mod
 * @this {import('../eqg-decoder').EQGDecoder}
 * @returns
 */
export async function writeModels(modelFile, mod, destination = 'objects') {
  modelFile = modelFile.replace('.mod', '');
  const diskFileName = `${modelFile}.glb`;
  if (destination === 'objects') {
    await this.assetWriter.appendObjectMetadata(modelFile, `${this.name}.eqg`);
  }
  if (
    !this.options?.forceWrite &&
    (await getEQFileExists(destination, diskFileName)) &&
    !modelFile.includes('et_drbanner') &&
    !modelFile.includes('dest') &&
    !modelFile.includes('ggy') &&
    !modelFile.includes('mnr') &&
    !modelFile.includes('zmm')
  ) {
    return;
  }
  if (destination === 'models') {
    await writeFastModel.call(this, modelFile, mod, destination, diskFileName);
    return;
  }
  const document = new Document();
  const objectName = mod.name.replace('.mod', '');
  const buffer = document.createBuffer();
  const scene = document.createScene(objectName);
  const flipMatrix = mat4.create();
  mat4.scale(flipMatrix, flipMatrix, [-1, 1, 1]);
  const node = document.createNode(objectName).setTranslation([0, 0, 0]).setMatrix(flipMatrix);
  const skeletonNodes = [];
  const boneIndices = [];
  const boneBindWorldMatrices = [];

  if (mod.bones.length) {
    for (const bone of mod.bones) {
      bone.children = [];
      if (bone.childrenCount > 0) {
        let nextIdx = bone.childrenIndex;
        const visited = new Set();
        while (nextIdx >= 0 && nextIdx < mod.bones.length && !visited.has(nextIdx)) {
          visited.add(nextIdx);
          bone.children.push(nextIdx);
          nextIdx = mod.bones[nextIdx].next;
        }
      }
    }
    let idx = 0;
    function recurse(i, parentBindMatrix = null) {
      const bone = mod.bones[i];
      const translation = vec3.fromValues(bone.x, bone.z, bone.y);
      const rotation = quat.normalize(
        quat.create(),
        quat.fromValues(bone.rotX, bone.rotZ, bone.rotY, bone.rotW)
      );
      const scale = vec3.fromValues(
        Number.isFinite(bone.scaleX) && Math.abs(bone.scaleX) > 0.000001
          ? bone.scaleX
          : 1,
        Number.isFinite(bone.scaleZ) && Math.abs(bone.scaleZ) > 0.000001
          ? bone.scaleZ
          : 1,
        Number.isFinite(bone.scaleY) && Math.abs(bone.scaleY) > 0.000001
          ? bone.scaleY
          : 1
      );
      const localBindMatrix = mat4.fromRotationTranslationScale(
        mat4.create(),
        rotation,
        translation,
        scale
      );
      const worldBindMatrix = parentBindMatrix
        ? mat4.multiply(mat4.create(), parentBindMatrix, localBindMatrix)
        : localBindMatrix;
      const node = document
        .createNode(bone.name)
        .setTranslation(translation)
        .setRotation(rotation)
        .setScale(scale);

      skeletonNodes.push(node);
      boneIndices[i] = idx;
      boneBindWorldMatrices[i] = worldBindMatrix;
      idx++;
      for (const child of bone.children) {
        mod.bones[child].parent = bone;
        const [_b, n] = recurse(child, worldBindMatrix);
        node.addChild(n);
      }
      return [bone, node];
    }
    recurse(0);
  }

  node.setExtras({
    spireCharacterModelCacheVersion: PREVIEW_CHARACTER_MODEL_CACHE_VERSION,
    spireEqgSkinningVersion: 1,
    spireEqgTextureVersion: EQG_TEXTURE_CACHE_VERSION,
    spireEqgSkinModels: this.skinModels,
    spireEqgHelms: this.helmOptions,
    spireFixedAttachments: mod.fullBody === true,
    spireNativePoseOnly: false,
  });

  scene.addChild(node);
  const materials = {};
  const decals = new Map();
  // MDS shares a material table across bodies and attachments. Only
  // reference textures for triangles in this part of the character.
  const usedMaterials = new Set();
  for (const polygon of mod.geometry.polys) usedMaterials.add(polygon.material);
  // Some MODs put an unused placeholder before the first LAY material.
  // Only shift the slots when the first skin agrees with the next material.
  const firstSkin = this.skinLayout?.materials[0]?.diffuse?.[0];
  const offset = firstSkin && !usedMaterials.has(0) &&
    mod.geometry.mats[0]?.name.toLowerCase() === 'failsafeshader' &&
    mod.geometry.mats[1]?.properties.some(prop =>
      prop.name.includes('Diffuse') && prop.valueS?.toLowerCase().split('.')[0] === firstSkin
    ) ? 1 : 0;
  for (const [index, mat] of mod.geometry.mats.entries()) {
    if (!usedMaterials.has(index) || materials[mat.name]) {
      continue;
    }

    const gltfMaterial = document
      .createMaterial(mat.name)
      .setDoubleSided(false)
      //  .setExtension('KHR_materials_unlit')
      .setRoughnessFactor(1)
      .setMetallicFactor(0);
    const specularExtension = document.createExtension(KHRMaterialsSpecular);
    const specular = specularExtension.createSpecular()
      .setSpecularFactor(0.0)
      .setSpecularColorFactor([0, 0, 0]);
    gltfMaterial.setExtension('KHR_materials_specular', specular);
    if (mat.shader === 'Opaque_Default.fx' && !mat.properties.length) {
      // Unmapped details such as the blimp's orange lamp get their color
      // directly from the MOD vertices.
      gltfMaterial.setExtras({ spireVertexColorOnly: true });
    }
    const properties = [...mat.properties];
    if (destination === 'models' && /^(?:Alpha|Opaque)_MaxCBSGE1\.fx$/i.test(mat.shader)) {
      const property = key => properties.find(prop => prop.name === key);
      const name = property('e_TextureEnvironment0')?.valueS?.toLowerCase().split('.')[0];
      if (name && name !== 'none') {
        const intensity = property('e_fEnvMapStrength0')?.valueF ?? 1;
        const shininess = property('e_fShininess0')?.valueF ?? 0;
        // Approximate the legacy specular exponent with PBR roughness.
        gltfMaterial.setRoughnessFactor(Math.sqrt(2 / (Math.max(0, shininess) + 2)));
        specular.setSpecularFactor(1).setSpecularColorFactor([1, 1, 1]);
        gltfMaterial.setExtras({
          ...gltfMaterial.getExtras(),
          spireSphereMap: { name: this.modelImages.get(name) ?? name, intensity },
        });
      }
    }
    // These two parts lack a diffuse map. Reuse the matching finish from
    // the same mesh. The ghost ship collision mast points into another zone.
    const finish = modelFile === 'i28' && mat.name === 'marbleblock' ? 'marbleplain'
      : modelFile === 'b06' && mat.name === 'woodmast' ? 'intmast' : null;
    if (finish && !properties.some((prop) => prop.name.includes('Diffuse'))) {
      const source = mod.geometry.mats.find((m) => m.name === finish);
      for (const prop of source?.properties ?? []) {
        if (prop.type === 2 && /Diffuse|Normal/.test(prop.name) &&
            !properties.some((current) => current.name === prop.name)) {
          properties.push(prop);
        }
      }
    }
    for (const prop of properties) {
      if (prop.type !== 2 || !/Diffuse|Normal|Detail/.test(prop.name)) {
        continue;
      }
      const layers = this.skinLayout?.materials[index - offset];
      const variants = prop.name.includes('Normal')
        ? layers?.normal
        : prop.name.includes('Diffuse') ? layers?.diffuse : undefined;
      let name = variants?.[0] ?? prop.valueS.toLowerCase().split('.')[0];
      const localMap = localTextures[this.name]?.[name];
      if (localMap && (this.pfsArchive?.files.has(`${localMap}.dds`) ?? this.files[`${localMap}.dds`])) name = localMap;
      if (
        !name || name === 'none' ||
        (mat.name.toLowerCase() === 'failsafeshader' && name === 'grid_standard')
      ) {
        continue;
      }
      name = this.modelImages.get(name) ?? name;
      const texture = document
        .createTexture(name)
        .setMimeType('image/png')
        // .setImage(new Uint8Array(await getEQFile('textures', `${name}.png`)))
        .setURI(`/eq/textures/${name}`)
        .setExtras({
          name,
          spireEqgTextures: variants && Object.fromEntries(Object.entries(variants)
            .map(([skin, key]) => [skin, this.modelImages.get(key) ?? key])),
        });
      if (mat.shader === 'Opaque_MaxCBST2_2UV.fx' && prop.name.endsWith('Diffuse1')) {
        // The second map is a transparent emblem. Putting it in the base
        // color slot replaces the colored fabric with a black background.
        decals.set(gltfMaterial, gltfMaterial.clone().setName(`${mat.name}-emblem`)
          .setAlphaMode('BLEND').setBaseColorTexture(texture).setNormalTexture(null));
        continue;
      }
      if (prop.name.includes('Normal')) {
        gltfMaterial.setNormalTexture(texture);
      }
      if (
        prop.name.includes('Diffuse') ||
        (prop.name.includes('Detail') && !gltfMaterial.getBaseColorTexture())
      ) {
        gltfMaterial.setBaseColorTexture(texture);
      }
    }
    if (/^Chroma_|^Alpha_.*AT\.fx$/i.test(mat.shader)) {
      // Chroma-keyed cloth and foliage need depth writes. Alpha blending
      // the entire body lets the back of a collar draw over the face.
      gltfMaterial.setAlphaMode('MASK').setAlphaCutoff(destination === 'objects' ? 0.2 : 0.4);
    } else if (mat.shader.startsWith('AddAlpha_') && destination === 'models') {
      gltfMaterial.setAlphaMode('BLEND');
      gltfMaterial.setExtras({ ...gltfMaterial.getExtras(), spireAdditive: true });
    } else if (mat.shader.startsWith('Alpha')) {
      gltfMaterial.setAlphaMode('BLEND');
    } else {
      gltfMaterial.setAlphaMode('OPAQUE');
    }
    if (destination === 'objects') markWaterMaterial(gltfMaterial, mat.shader);
    materials[mat.name] = gltfMaterial;
  }
  const primitiveMap = {};
  const gltfMesh = document.createMesh(modelFile);
  // Pre-v3 EQG readers negate both UV components. Recover the original
  // V coordinate for the character texture upload.
  const flipV = destination === 'models' && mod.header?.version < 3;
  let processedPolygons = 0;

  for (const p of mod.geometry.polys) {
    processedPolygons++;
    if (processedPolygons % 512 === 0) {
      await this.yieldIfBusy();
    }
    if (p.material === -1) {
      continue;
    }
    const mat = mod.geometry.mats[p.material];
    const linkedMat = materials[mat?.name];
    if (!linkedMat) {
      console.warn(`Linked mat not found! ${mat?.name}`);
      continue;
    }
    const v1 = mod.geometry.verts[p.verts[0]];
    const v2 = mod.geometry.verts[p.verts[1]];
    const v3 = mod.geometry.verts[p.verts[2]];

    let sharedPrimitive = primitiveMap[mat.name];
    if (!sharedPrimitive) {
      sharedPrimitive = primitiveMap[mat.name] = {
        gltfMesh: gltfMesh,
        gltfPrim: document
          .createPrimitive()
          .setMaterial(linkedMat)
          .setName(mat.name),
        indices: [],
        vecs   : [],
        joints : [],
        weights: [],
        normals: [],
        colors : [],
        uv     : [],
        decalUv: [],
      };
      gltfMesh.addPrimitive(sharedPrimitive.gltfPrim);
    }
    const ln = sharedPrimitive.indices.length;
    if (mod.bones.length) {
      for (const vertex of [v1, v2, v3]) {
        appendSkinWeights(sharedPrimitive, vertex.boneAssignment, boneIndices, skeletonNodes.length);
      }
    }

    sharedPrimitive.indices.push(ln + 0, ln + 1, ln + 2);

    sharedPrimitive.vecs.push(
      ...[v1, v2, v3].flatMap((v) => [v.pos[0], v.pos[2], v.pos[1]])
    );
    sharedPrimitive.normals.push(
      ...[v1, v2, v3].flatMap((v) => [v.nor[0], v.nor[2], v.nor[1]])
    );
    if (linkedMat.getExtras().spireVertexColorOnly) {
      for (const { col } of [v1, v2, v3]) {
        sharedPrimitive.colors.push(
          ((col >>> 16) & 255) / 255, ((col >>> 8) & 255) / 255, (col & 255) / 255, 1
        );
      }
    }
    sharedPrimitive.uv.push(
      ...[v1, v2, v3].flatMap((v) => [-v.tex[0], flipV ? -v.tex[1] : v.tex[1]])
    );
    if (decals.has(linkedMat)) {
      for (const { tex2 } of [v1, v2, v3]) {
        if (tex2) sharedPrimitive.decalUv.push(-tex2[0], tex2[1]);
      }
    }
  }

  for (const {
    gltfPrim,
    indices,
    vecs,
    normals,
    colors,
    uv,
    decalUv,
    joints,
    weights,
  } of Object.values(primitiveMap)) {
    const primIndices = document
      .createAccessor()
      .setType(Accessor.Type.SCALAR)
      .setArray(triangleIndices(indices))
      .setBuffer(buffer);
    const primPositions = document
      .createAccessor()
      .setType(Accessor.Type.VEC3)
      .setArray(new Float32Array(vecs))
      .setBuffer(buffer);
    const primNormals = document
      .createAccessor()
      .setArray(new Float32Array(normals))
      .setType(Accessor.Type.VEC3);

    const primUv = document
      .createAccessor()
      .setType(Accessor.Type.VEC2)
      .setArray(new Float32Array(uv));
    gltfPrim
      .setIndices(primIndices)
      .setAttribute('POSITION', primPositions)
      .setAttribute('NORMAL', primNormals)
      .setAttribute('TEXCOORD_0', primUv);
    if (colors.length) {
      gltfPrim.setAttribute('COLOR_0', document.createAccessor()
        .setArray(new Float32Array(colors)).setType(Accessor.Type.VEC4));
    }
    if (mod.bones.length && joints.length && weights.length) {
      gltfPrim
        .setAttribute('JOINTS_0', document.createAccessor()
          .setArray(new Uint16Array(joints)).setType(Accessor.Type.VEC4))
        .setAttribute('WEIGHTS_0', document.createAccessor()
          .setArray(new Float32Array(weights)).setType(Accessor.Type.VEC4));
    }
    if (decalUv.length && decalUv.length === uv.length) {
      const decal = decals.get(gltfPrim.getMaterial());
      gltfMesh.addPrimitive(gltfPrim.clone().setName(decal.getName()).setMaterial(decal)
        .setAttribute('TEXCOORD_0', document.createAccessor()
          .setType(Accessor.Type.VEC2).setArray(new Float32Array(decalUv))));
    }
  }

  if (mod.bones.length) {
    const animWriter = new EQGAnimationWriter(
      document,
      skeletonNodes,
      mod.bones,
      boneIndices
    );

    for (const [name, ani] of Object.entries(this.animations)) {
      // Global guild banners are exported together but have distinct rigs.
      if (/^g0[0-4]$/.test(modelFile) && !name.endsWith(`_${modelFile}.ani`)) continue;
      animWriter.applyAnimation(ani, name, destination === 'models');
      await this.yieldIfBusy();
    }

    const skin = document.createSkin('mesh-skeleton');

    for (const node of skeletonNodes) {
      skin.addJoint(node);
    }

    // node.setMesh(gltfMesh)
    node.setMesh(gltfMesh).setSkin(skin);
    const rootBone = skeletonNodes[boneIndices[0]];
    node.addChild(rootBone);
    const dummyJoint = document.createNode('DUMMY_PLACEHOLDER');
    skin.addJoint(dummyJoint);
    node.addChild(dummyJoint);
    const inverseBindMatrices = [];
    for (let jointIndex = 0; jointIndex < skeletonNodes.length; jointIndex++) {
      const sourceBoneIndex = boneIndices.indexOf(jointIndex);
      const worldBindMatrix = boneBindWorldMatrices[sourceBoneIndex];
      const inverseBindMatrix = worldBindMatrix
        ? mat4.invert(mat4.create(), worldBindMatrix)
        : null;
      inverseBindMatrices.push(...(inverseBindMatrix ?? mat4.create()));
    }
    inverseBindMatrices.push(...mat4.create());
    skin.setInverseBindMatrices(
      document
        .createAccessor('inverse-bind-matrices')
        .setType(Accessor.Type.MAT4)
        .setArray(new Float32Array(inverseBindMatrices))
        .setBuffer(buffer)
    );
  } else {
    node.setMesh(gltfMesh);
  }

  await this.yieldIfBusy();
  const bytes = await io.writeBinary(document);
  await this.assetWriter.write(destination, diskFileName, bytes.buffer);
}

async function writeFastModel(modelFile, mod, destination, diskFileName) {
  const objectName = mod.name.replace('.mod', '');
  const glb = new FastGlbBuilder(objectName);
  const node = glb.addNode(objectName, {
    scale: [-1, 1, 1],
    extras: {
      spireCharacterModelCacheVersion: PREVIEW_CHARACTER_MODEL_CACHE_VERSION,
      spireEqgSkinningVersion: 1,
      spireEqgTextureVersion: EQG_TEXTURE_CACHE_VERSION,
      spireEqgSkinModels: this.skinModels,
      spireEqgHelms: this.helmOptions,
      spireFixedAttachments: mod.fullBody === true,
      spireNativePoseOnly: false,
    },
  });
  glb.addSceneChild(node);

  const skeletonNodes = [];
  const boneIndices = [];
  const boneBindWorldMatrices = [];

  if (mod.bones.length) {
    for (const bone of mod.bones) {
      bone.children = [];
      if (bone.childrenCount > 0) {
        let nextIdx = bone.childrenIndex;
        const visited = new Set();
        while (nextIdx >= 0 && nextIdx < mod.bones.length && !visited.has(nextIdx)) {
          visited.add(nextIdx);
          bone.children.push(nextIdx);
          nextIdx = mod.bones[nextIdx].next;
        }
      }
    }
    let idx = 0;
    function recurse(i, parentBindMatrix = null) {
      const bone = mod.bones[i];
      const translation = vec3.fromValues(bone.x, bone.z, bone.y);
      const rotation = quat.normalize(
        quat.create(),
        quat.fromValues(bone.rotX, bone.rotZ, bone.rotY, bone.rotW)
      );
      const scale = vec3.fromValues(
        Number.isFinite(bone.scaleX) && Math.abs(bone.scaleX) > 0.000001 ? bone.scaleX : 1,
        Number.isFinite(bone.scaleZ) && Math.abs(bone.scaleZ) > 0.000001 ? bone.scaleZ : 1,
        Number.isFinite(bone.scaleY) && Math.abs(bone.scaleY) > 0.000001 ? bone.scaleY : 1
      );
      const localBindMatrix = mat4.fromRotationTranslationScale(
        mat4.create(), rotation, translation, scale
      );
      const worldBindMatrix = parentBindMatrix
        ? mat4.multiply(mat4.create(), parentBindMatrix, localBindMatrix)
        : localBindMatrix;
      const boneNode = glb.addNode(bone.name, { translation, rotation, scale });

      skeletonNodes.push(boneNode);
      boneIndices[i] = idx;
      boneBindWorldMatrices[i] = worldBindMatrix;
      idx++;
      for (const child of bone.children) {
        mod.bones[child].parent = bone;
        const childNode = recurse(child, worldBindMatrix);
        glb.addNodeChild(boneNode, childNode);
      }
      return boneNode;
    }
    recurse(0);
  }

  const materials = {};
  const decals = new Map();
  const usedMaterials = new Set();
  for (const polygon of mod.geometry.polys) usedMaterials.add(polygon.material);
  const firstSkin = this.skinLayout?.materials[0]?.diffuse?.[0];
  const offset = firstSkin && !usedMaterials.has(0) &&
    mod.geometry.mats[0]?.name.toLowerCase() === 'failsafeshader' &&
    mod.geometry.mats[1]?.properties.some(prop =>
      prop.name.includes('Diffuse') && prop.valueS?.toLowerCase().split('.')[0] === firstSkin
    ) ? 1 : 0;

  for (const [index, mat] of mod.geometry.mats.entries()) {
    if (!usedMaterials.has(index) || materials[mat.name] !== undefined) continue;

    let roughnessFactor = 1;
    let specularFactor = 0.0;
    let specularColorFactor = [0, 0, 0];
    const extras = {};
    if (mat.shader === 'Opaque_Default.fx' && !mat.properties.length) {
      extras.spireVertexColorOnly = true;
    }
    const properties = [...mat.properties];
    if (/^(?:Alpha|Opaque)_MaxCBSGE1\.fx$/i.test(mat.shader)) {
      const property = key => properties.find(prop => prop.name === key);
      const name = property('e_TextureEnvironment0')?.valueS?.toLowerCase().split('.')[0];
      if (name && name !== 'none') {
        const intensity = property('e_fEnvMapStrength0')?.valueF ?? 1;
        const shininess = property('e_fShininess0')?.valueF ?? 0;
        roughnessFactor = Math.sqrt(2 / (Math.max(0, shininess) + 2));
        specularFactor = 1;
        specularColorFactor = [1, 1, 1];
        extras.spireSphereMap = { name: this.modelImages.get(name) ?? name, intensity };
      }
    }
    const finish = modelFile === 'i28' && mat.name === 'marbleblock' ? 'marbleplain'
      : modelFile === 'b06' && mat.name === 'woodmast' ? 'intmast' : null;
    if (finish && !properties.some((prop) => prop.name.includes('Diffuse'))) {
      const source = mod.geometry.mats.find((m) => m.name === finish);
      for (const prop of source?.properties ?? []) {
        if (prop.type === 2 && /Diffuse|Normal/.test(prop.name) &&
            !properties.some((current) => current.name === prop.name)) {
          properties.push(prop);
        }
      }
    }

    let baseColorTexture;
    let normalTexture;
    let decalTexture;
    for (const prop of properties) {
      if (prop.type !== 2 || !/Diffuse|Normal|Detail/.test(prop.name)) continue;
      const layers = this.skinLayout?.materials[index - offset];
      const variants = prop.name.includes('Normal')
        ? layers?.normal
        : prop.name.includes('Diffuse') ? layers?.diffuse : undefined;
      let name = variants?.[0] ?? prop.valueS.toLowerCase().split('.')[0];
      const localMap = localTextures[this.name]?.[name];
      if (localMap && (this.pfsArchive?.files.has(`${localMap}.dds`) ?? this.files[`${localMap}.dds`])) name = localMap;
      if (
        !name || name === 'none' ||
        (mat.name.toLowerCase() === 'failsafeshader' && name === 'grid_standard')
      ) {
        continue;
      }
      name = this.modelImages.get(name) ?? name;
      const texExtras = { name };
      if (variants) {
        texExtras.spireEqgTextures = Object.fromEntries(
          Object.entries(variants).map(([skin, key]) => [skin, this.modelImages.get(key) ?? key])
        );
      }
      const texIdx = glb.addTexture(name, { mimeType: 'image/png', extras: texExtras });
      if (mat.shader === 'Opaque_MaxCBST2_2UV.fx' && prop.name.endsWith('Diffuse1')) {
        decalTexture = texIdx;
        continue;
      }
      if (prop.name.includes('Normal')) {
        normalTexture = texIdx;
      }
      if (prop.name.includes('Diffuse') || (prop.name.includes('Detail') && baseColorTexture === undefined)) {
        baseColorTexture = texIdx;
      }
    }

    let alphaMode = 'OPAQUE';
    let alphaCutoff;
    if (/^Chroma_|^Alpha_.*AT\.fx$/i.test(mat.shader)) {
      alphaMode = 'MASK';
      alphaCutoff = 0.4;
    } else if (mat.shader.startsWith('AddAlpha_')) {
      alphaMode = 'BLEND';
      extras.spireAdditive = true;
    } else if (mat.shader.startsWith('Alpha')) {
      alphaMode = 'BLEND';
    }

    const matIdx = glb.addMaterial({
      name: mat.name,
      doubleSided: false,
      roughnessFactor,
      metallicFactor: 0,
      baseColorTexture,
      normalTexture,
      alphaMode,
      alphaCutoff,
      specularFactor,
      specularColorFactor,
      extras,
    });
    if (decalTexture !== undefined) {
      decals.set(matIdx, glb.cloneMaterial(matIdx, {
        name: `${mat.name}-emblem`,
        alphaMode: 'BLEND',
        baseColorTexture: decalTexture,
        normalTexture: null,
      }));
    }
    materials[mat.name] = matIdx;
  }

  const primitiveMap = {};
  const flipV = mod.header?.version < 3;
  const verts = mod.geometry.verts;
  const mats = mod.geometry.mats;
  const hasBones = mod.bones.length > 0;
  const skelLen = skeletonNodes.length;
  let processedPolygons = 0;

  for (const p of mod.geometry.polys) {
    processedPolygons++;
    if (processedPolygons % 512 === 0) await this.yieldIfBusy();
    if (p.material === -1) continue;
    const mat = mats[p.material];
    const linkedMat = materials[mat?.name];
    if (linkedMat === undefined) {
      console.warn(`Linked mat not found! ${mat?.name}`);
      continue;
    }
    const v1 = verts[p.verts[0]];
    const v2 = verts[p.verts[1]];
    const v3 = verts[p.verts[2]];

    let sharedPrimitive = primitiveMap[mat.name];
    if (!sharedPrimitive) {
      sharedPrimitive = primitiveMap[mat.name] = {
        materialIdx: linkedMat,
        vertexColorOnly: !!glb.getMaterialExtras(linkedMat).spireVertexColorOnly,
        hasDecal: decals.has(linkedMat),
        indices: [],
        vecs: [],
        joints: [],
        weights: [],
        normals: [],
        colors: [],
        uv: [],
        decalUv: [],
      };
    }
    const ln = sharedPrimitive.indices.length;
    if (hasBones) {
      appendSkinWeights(sharedPrimitive, v1.boneAssignment, boneIndices, skelLen);
      appendSkinWeights(sharedPrimitive, v2.boneAssignment, boneIndices, skelLen);
      appendSkinWeights(sharedPrimitive, v3.boneAssignment, boneIndices, skelLen);
    }
    sharedPrimitive.indices.push(ln, ln + 1, ln + 2);
    sharedPrimitive.vecs.push(
      v1.pos[0], v1.pos[2], v1.pos[1],
      v2.pos[0], v2.pos[2], v2.pos[1],
      v3.pos[0], v3.pos[2], v3.pos[1],
    );
    sharedPrimitive.normals.push(
      v1.nor[0], v1.nor[2], v1.nor[1],
      v2.nor[0], v2.nor[2], v2.nor[1],
      v3.nor[0], v3.nor[2], v3.nor[1],
    );
    if (sharedPrimitive.vertexColorOnly) {
      for (const { col } of [v1, v2, v3]) {
        sharedPrimitive.colors.push(
          ((col >>> 16) & 255) / 255, ((col >>> 8) & 255) / 255, (col & 255) / 255, 1
        );
      }
    }
    sharedPrimitive.uv.push(
      -v1.tex[0], flipV ? -v1.tex[1] : v1.tex[1],
      -v2.tex[0], flipV ? -v2.tex[1] : v2.tex[1],
      -v3.tex[0], flipV ? -v3.tex[1] : v3.tex[1],
    );
    if (sharedPrimitive.hasDecal) {
      if (v1.tex2) sharedPrimitive.decalUv.push(-v1.tex2[0], v1.tex2[1]);
      if (v2.tex2) sharedPrimitive.decalUv.push(-v2.tex2[0], v2.tex2[1]);
      if (v3.tex2) sharedPrimitive.decalUv.push(-v3.tex2[0], v3.tex2[1]);
    }
  }

  const meshPrimitives = [];
  for (const { materialIdx, indices, vecs, normals, colors, uv, decalUv, joints, weights } of Object.values(primitiveMap)) {
    const primIndices = glb.addAccessor(triangleIndices(indices), 'SCALAR', 'indices');
    const primPositions = glb.addAccessor(new Float32Array(vecs), 'VEC3', 'attributes', { withMinMax: true });
    const primNormals = glb.addAccessor(new Float32Array(normals), 'VEC3', 'attributes');
    const primUv = glb.addAccessor(new Float32Array(uv), 'VEC2', 'attributes');
    const attributes = {
      POSITION: primPositions,
      NORMAL: primNormals,
      TEXCOORD_0: primUv,
    };
    if (colors.length) {
      attributes.COLOR_0 = glb.addAccessor(new Float32Array(colors), 'VEC4', 'attributes');
    }
    if (hasBones && joints.length && weights.length) {
      attributes.JOINTS_0 = glb.addAccessor(new Uint16Array(joints), 'VEC4', 'attributes');
      attributes.WEIGHTS_0 = glb.addAccessor(new Float32Array(weights), 'VEC4', 'attributes');
    }
    meshPrimitives.push({ attributes, indices: primIndices, material: materialIdx });
    if (decalUv.length && decalUv.length === uv.length) {
      const decalMat = decals.get(materialIdx);
      meshPrimitives.push({
        attributes: {
          ...attributes,
          TEXCOORD_0: glb.addAccessor(new Float32Array(decalUv), 'VEC2', 'attributes'),
        },
        indices: primIndices,
        material: decalMat,
      });
    }
  }
  const gltfMesh = glb.addMesh(modelFile, meshPrimitives);

  if (hasBones) {
    const animWriter = new EQGAnimationWriter(glb, skeletonNodes, mod.bones, boneIndices);
    for (const [name, ani] of Object.entries(this.animations)) {
      if (/^g0[0-4]$/.test(modelFile) && !name.endsWith(`_${modelFile}.ani`)) continue;
      animWriter.applyAnimation(ani, name, true);
      await this.yieldIfBusy();
    }

    const rootBone = skeletonNodes[boneIndices[0]];
    glb.addNodeChild(node, rootBone);
    const dummyJoint = glb.addNode('DUMMY_PLACEHOLDER');
    glb.addNodeChild(node, dummyJoint);

    const joints = [...skeletonNodes, dummyJoint];
    const inverseBindMatrices = new Float32Array(joints.length * 16);
    const inverseBySource = new Array(skeletonNodes.length);
    for (let src = 0; src < boneIndices.length; src++) {
      if (boneIndices[src] !== undefined) inverseBySource[boneIndices[src]] = src;
    }
    const identity = mat4.create();
    const inv = mat4.create();
    for (let jointIndex = 0; jointIndex < skeletonNodes.length; jointIndex++) {
      const worldBindMatrix = boneBindWorldMatrices[inverseBySource[jointIndex]];
      const m = worldBindMatrix ? mat4.invert(inv, worldBindMatrix) : null;
      inverseBindMatrices.set(m ?? identity, jointIndex * 16);
    }
    inverseBindMatrices.set(identity, skeletonNodes.length * 16);
    const ibmAccessor = glb.addAccessor(inverseBindMatrices, 'MAT4', 'data');
    const skin = glb.addSkin('mesh-skeleton', joints, ibmAccessor);

    glb.setNodeMesh(node, gltfMesh);
    glb.setNodeSkin(node, skin);
  } else {
    glb.setNodeMesh(node, gltfMesh);
  }

  await this.yieldIfBusy();
  const bytes = glb.toGlb();
  await this.assetWriter.write(destination, diskFileName, bytes.buffer);
}
