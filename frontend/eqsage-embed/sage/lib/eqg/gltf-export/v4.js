import { Accessor, Document, WebIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRMaterialsSpecular } from '@gltf-transform/extensions';
import { quat } from 'gl-matrix';
import { writeEQFile } from '../../util/fileHandler';
import { ZONE_VERSION } from '../../model/constants';
import { eqgPlacement } from './placement';
import { terrainPrimitives } from './terrain';
import { waterPrimitives } from './water';

const io = new WebIO()
  .registerExtensions(ALL_EXTENSIONS);

export async function exportv4(zoneName) {
  const document = new Document();
  const buffer = document.createBuffer();
  if (!this.zone) {
    console.warn('No zone', this);
    return;
  }
  const scene = document.createScene(this.zone.name);
  const node = document
    .createNode(`zone-${this.zone.name.replace('.zon', '')}`)
    .setExtras({ uvMap: true })
    .setTranslation([0, 0, 0]);
  const zoneRotation = quat.create();
  quat.fromEuler(zoneRotation, 0, -90, 0); // Rotate 90 degrees around the Y axis

  node.setRotation(zoneRotation);
  scene.addChild(node);
  const zoneMetadata = {
    version: ZONE_VERSION,
    objects: {},
    lights : [],
    sounds : [],
    regions: [],
  };

  const materials = new Map();
  const specular = document.createExtension(KHRMaterialsSpecular);
  const accessor = (type, array) => document.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  const groups = terrainPrimitives(this.zone, this.eco);
  for (const [index, { texture, indices, positions, uv }] of groups.entries()) {
    let material = materials.get(texture);
    if (!material) {
      material = document.createMaterial(texture || 'terrain')
        .setRoughnessFactor(1)
        .setMetallicFactor(0)
        .setExtension('KHR_materials_specular', specular.createSpecular()
          .setSpecularFactor(0)
          .setSpecularColorFactor([0, 0, 0]));
      if (texture) {
        material.setBaseColorTexture(document.createTexture(texture).setURI(`/eq/textures/${texture}`));
      }
      materials.set(texture, material);
    }

    const name = `${texture || 'terrain'}-${index}`;
    const primitive = document.createPrimitive().setName(name)
      .setMaterial(material)
      .setIndices(accessor(Accessor.Type.SCALAR, new Uint16Array(indices)))
      .setAttribute('POSITION', accessor(Accessor.Type.VEC3, new Float32Array(positions)))
      .setAttribute('TEXCOORD_0', accessor(Accessor.Type.VEC2, new Float32Array(uv)));
    node.addChild(document.createNode(name).setMesh(document.createMesh(name).addPrimitive(primitive)));
  }

  for (const [index, { color, positions, indices }] of waterPrimitives(this.zone).entries()) {
    const name = `water-sheet-${index}`;
    const material = document.createMaterial(name)
      .setBaseColorFactor(color)
      .setMetallicFactor(0)
      .setRoughnessFactor(0.4)
      .setDoubleSided(true)
      .setAlphaMode('BLEND')
      .setExtras({ spireWaterEffect: true });
    const IndexArray = positions.length / 3 > 65535 ? Uint32Array : Uint16Array;
    const primitive = document.createPrimitive().setName(name)
      .setMaterial(material)
      .setIndices(accessor(Accessor.Type.SCALAR, new IndexArray(indices)))
      .setAttribute('POSITION', accessor(Accessor.Type.VEC3, new Float32Array(positions)));
    node.addChild(document.createNode(name).setMesh(document.createMesh(name).addPrimitive(primitive)));
  }

  // Regions
  for (const region of this.zone.terrain.regions) {
    zoneMetadata.regions.push(region.parseRegion());
  }

  // Models
  for (const [name, mod] of Object.entries(this.models)) {
    await this.writeModels(name, mod);
  }
  for (const pg of this.zone.terrain.placeableGroups) {
    for (const p of pg.placeables) {
      let modelFile = p.modelFile ? p.modelFile.toLowerCase() : p.modelName.toLowerCase();
      const mod = this.models[modelFile] || this.models[`${modelFile}.mod`];
      modelFile = modelFile.replace('.mod', '');

      if (!mod) {
        console.warn(`Mod not found: ${p.modelFile}`);
        continue;
      }

      (zoneMetadata.objects[modelFile] ??= []).push(eqgPlacement(p, pg));
    }
  }

  await writeEQFile(
    'zones',
    `${zoneName}.json`,
    JSON.stringify(zoneMetadata)
  );

  const bytes = await io.writeBinary(document);
  await writeEQFile('zones', `${zoneName}.glb`, bytes.buffer);
}
