import { equipmentJointName, mapEquipmentJoints } from '../util/character-geometry';
import { PFSArchive } from '../pfs/pfs';
import { Wld } from './wld/wld';

// Luclin heads have a bare scalp. The equipment archives store three hair
// styles per race/gender, and five beard styles for a subset of those rigs.
const hairBase = {
  gnm: 1000, gnf: 1030, ham: 1060, haf: 1090, dwm: 1120, dwf: 1150,
  dam: 1180, daf: 1210, elm: 1240, elf: 1270, him: 1300, hif: 1330,
  hum: 1360, huf: 1390, bam: 1540, baf: 1570, trf: 1690, ogf: 1750,
  hom: 1780, hof: 1810,
};
const bearded = new Set(['gnm', 'dwm', 'hum', 'erm', 'bam', 'hom']);

const archivesByRoot = new WeakMap();

async function readEquipment(root, name) {
  const file = await (await root.getFileHandle(`${name}.s3d`)).getFile();
  const archive = new PFSArchive();
  archive.openFromFile(await file.arrayBuffer());
  const fileName = `${name}.wld`;
  const wld = new Wld(archive.getFile(fileName), fileName);
  const rigs = new Map(wld.skeletons.map((rig) => [rig.modelBase, rig]));
  return { archive, rigs };
}

function equipment(root, name) {
  if (!archivesByRoot.has(root)) archivesByRoot.set(root, new Map());
  const cache = archivesByRoot.get(root);
  if (!cache.has(name)) {
    // Older clients can have player models without either equipment archive.
    cache.set(name, readEquipment(root, name).catch(() => null));
  }
  return cache.get(name);
}

export async function luclinParts(root, model, skeleton, parseImages) {
  const parts = [];
  const tips = [];
  const base = hairBase[model] ?? (model === 'erm' ? 1480 : null);
  if (!base || !root || model !== skeleton.modelBase) return { parts, tips };
  const body = new Map(skeleton.skeleton.map((bone, index) => [equipmentJointName(bone, model), index]));
  if (!body.has('hehead') || body.size !== skeleton.skeleton.length) return { parts, tips };
  for (const [field, file, first, count] of [
    ['luclin_hairstyle', 'lgequip', base, hairBase[model] ? 3 : 0],
    ['luclin_beard', 'lgequip2', base + 1000, bearded.has(model) ? 5 : 0],
  ]) {
    if (!count) continue;
    const source = await equipment(root, file);
    if (!source) continue;
    const images = new Map();
    for (let style = 0; style < count; style++) {
      const rig = source.rigs.get(`it${first + style}`);
      if (!rig) continue;
      const entries = rig.meshes.flatMap((mesh) => mesh.materialGroups.map(({ materialIndex }) =>
        mesh.materialList.materialList[materialIndex]));
      const textures = entries.map((material) => material.bitmapInfo?.reference?.bitmapNames?.[0]);
      if (textures.some((bitmap) => !bitmap || !source.archive.files.has(bitmap.fileName.toLowerCase()))) continue;
      const jointMap = mapEquipmentJoints(rig, body, tips);
      if (!jointMap) continue;
      textures.forEach(({ name, fileName }, index) => {
        if (images.has(name)) return;
        images.set(name, {
          name: name.toLowerCase() + fileName.slice(-4).toLowerCase(),
          data: source.archive.getFile(fileName).buffer,
          shaderType: entries[index].shaderType,
        });
      });
      for (const mesh of rig.meshes) {
        // The WLD material list is a getter on the Mesh prototype.
        parts.push({ ...mesh, materialList: mesh.materialList, jointMap, appearance: { field, style } });
      }
    }
    if (images.size) await parseImages([...images.values()]);
  }
  return { parts, tips };
}
