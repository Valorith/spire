// EQGL stores a string table followed by one record per skin and material.
// The first three offsets name the slot, its diffuse image and its normal map.
// Later fields (and the stride) differ between client versions.
const recordSizes = { 2: 64, 3: 28, 4: 32 };

export function readSkinLayout(files, archive) {
  const data = files[`${archive}.lay`];
  if (!data || data.byteLength < 16) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const word = (offset) => view.getUint32(offset, true);
  if (word(0) !== 0x4c475145) return null; // EQGL
  const stride = recordSizes[word(4)];
  const start = 16 + word(8);
  const count = word(12);
  if (!stride || start + count * stride !== data.byteLength) return null;

  const strings = data.subarray(16, start);
  const decoder = new TextDecoder();
  const read = (offset) => {
    const index = word(offset);
    const end = strings.indexOf(0, index);
    return end > index ? decoder.decode(strings.subarray(index, end)).toLowerCase() : '';
  };
  const image = (offset) => {
    const name = read(offset);
    return files[name] && /\.(dds|bmp|png)$/.test(name) ? name.slice(0, -4) : null;
  };
  const materials = {};
  const skins = new Set();
  // Some creatures explicitly name the body instead of using C_.
  // Head, eye and equipment records have independent appearance indices.
  const prefixes = new Set([`c_${archive}`, `${archive}_bd`]);
  for (let offset = start; offset < data.length; offset += stride) {
    const slot = /^(\w+)_s(\d+)_m(\d+)$/.exec(read(offset));
    if (!slot || !prefixes.has(slot[1]) || !Number(slot[3])) continue;
    const index = Number(slot[3]) - 1;
    const skin = Number(slot[2]);
    let diffuse = image(offset + 4);
    let normal = image(offset + 8);
    // Some I31 records store the normal before the wood or wheel color.
    // Only swap an unambiguous pair, never a single or unnamed channel.
    if (diffuse?.endsWith('_n') && normal?.endsWith('_c')) {
      [diffuse, normal] = [normal, diffuse];
    }
    if (!diffuse && !normal) continue;
    const material = materials[index] ??= { diffuse: {}, normal: {} };
    if (diffuse) material.diffuse[skin] = diffuse;
    if (normal) material.normal[skin] = normal;
    skins.add(skin);
  }
  return skins.size ? { skins: [...skins], materials } : null;
}

// Standalone MOD files keep their extension. MDS bodies are keyed by
// piece name and normally export alongside their other pieces.
export function characterMod(models, archive) {
  const mod = models[`${archive}.mod`];
  // I30 uses a transparent placement box for the water column item.
  if (archive === 'i30' && (mod ?? models[archive])?.geometry?.polys?.length === 12) {
    return models['it12096.mod'] ?? mod;
  }
  return mod;
}

// These numbered pieces contain only part of the primary body.
const partialMeshes = new Set(['hnf06', 'hnm07', 'tgm01']);

// A LAY table can describe several skins for the same mesh. Other skins
// are complete, individually textured MDS bodies without any LAY record.
export function skinModels(layout, models, archive) {
  const skins = new Set(layout?.skins);
  if (models[archive]) {
    for (const [name, model] of Object.entries(models)) {
      if (!name.startsWith(archive) || partialMeshes.has(name) || !model.geometry?.polys?.length) continue;
      const suffix = name.slice(archive.length);
      if (!/^\d{2}$/.test(suffix) || suffix === '00') continue;
      skins.add(0);
      skins.add(Number(suffix));
    }
  }
  if (!skins.size) return undefined;
  return Object.fromEntries([...skins].map((index) => {
    const key = archive + String(index).padStart(2, '0');
    return [index, index && models[key] && !partialMeshes.has(key) ? key : archive];
  }));
}
