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
  for (let offset = start; offset < data.length; offset += stride) {
    const slot = /^c_(\w+)_s(\d+)_m(\d+)$/.exec(read(offset));
    if (!slot || slot[1] !== archive || !Number(slot[3])) continue;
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

// A skin may have a dedicated MDS mesh, or several skins may share one mesh.
// Never infer a filename solely from the requested texture number.
export function skinModels(layout, models, archive) {
  if (!layout) return undefined;
  return Object.fromEntries(layout.skins.map((index) => {
    const key = archive + String(index).padStart(2, '0');
    return [index, index && models[key] ? key : archive];
  }));
}
