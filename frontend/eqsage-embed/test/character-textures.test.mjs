import assert from 'node:assert/strict';
import test from 'node:test';
import { additiveAlpha, convertDDS2Jimp, textureAlphaMode } from '../sage/lib/util/image-processing.js';
import { characterMod, readSkinLayout, skinModels } from '../sage/lib/eqg/model/skin-layout.js';
import { evaluateAppearanceVariant, usesEffectGuide, vertexColorMaterials } from '../src/viewer/helpers/appearanceValidation.js';

test('only known effects with entirely invisible materials use an editor guide', () => {
  const emitter = { materials: [{ name: 'M00001' }, { alpha: 0 }] };
  assert.equal(usesEffectGuide('gsf', emitter), true);
  assert.equal(usesEffectGuide('gnl', emitter), false);
  assert.equal(usesEffectGuide('gsf', { materials: [] }), false);
  assert.equal(usesEffectGuide('gsf', { materials: [...emitter.materials, { name: 'body' }] }), false);
});

test('requires a complete vertex color buffer on explicitly color-only EQG materials', () => {
  const material = { metadata: { gltf: { extras: { spireVertexColorOnly: true } } } };
  const mesh = { material, getTotalVertices: () => 1, getVerticesData: () => [1, 0.4, 0, 1] };
  const inspect = () => evaluateAppearanceVariant({
    renderPass: true,
    materialSlotCount: 2,
    texturedSlotCount: 1,
    vertexColorMaterialCount: vertexColorMaterials([mesh]).size,
  }).invariantPass;
  assert.equal(inspect(), true);
  mesh.material = {};
  assert.equal(inspect(), false);
  mesh.material = material;
  mesh.getVerticesData = () => [1, 0, 0];
  assert.equal(inspect(), false);
  mesh.getVerticesData = () => [1, NaN, 0, 1];
  assert.equal(inspect(), false);
});

test('distinguishes unused diffuse alpha from placeholders and actual masks', () => {
  assert.equal(textureAlphaMode([50, 20, 70, 0, 30, 20, 70, 0]), 'unused');
  assert.equal(textureAlphaMode([255, 0, 255, 0, 255, 0, 255, 0]), 'placeholder');
  assert.equal(textureAlphaMode([50, 20, 70, 0, 30, 20, 70, 1]), 'sampled');
  assert.equal(additiveAlpha(0, 0, 0, 192), 0);
  assert.equal(additiveAlpha(10, 15, 5, 192), 45);
  assert.equal(additiveAlpha(4, 140, 5, 192), 192);
});

function dds(body, { width = 1, height = 1, pitch, bits = 32, masks, code } = {}) {
  // Archive entries can start at an unaligned offset inside a larger buffer.
  const data = new Uint8Array(128 + body.length + 16).subarray(3, 131 + body.length);
  const header = new DataView(data.buffer, data.byteOffset, 128);
  const word = (offset, value) => header.setUint32(offset, value, true);
  word(0, 0x20534444);
  word(4, 124);
  word(8, pitch ? 8 : 0);
  word(12, height);
  word(16, width);
  word(20, pitch);
  word(76, 32);
  word(80, code ? 4 : 0x41);
  if (code) {
    data.set(new TextEncoder().encode(code), 84);
  } else {
    word(88, bits);
    (masks ?? [0xff0000, 0xff00, 0xff, 0xff000000])
      .forEach((mask, i) => word(92 + i * 4, mask));
  }
  data.set(body, 128);
  return data;
}

test('packed DDS honors masks, alpha, byte offset and padded rows', () => {
  const data = dds([17, 34, 51, 68, 0, 0, 0, 0, 101, 102, 103, 104], {
    height: 2, pitch: 8,
  });
  const [rgba, info] = convertDDS2Jimp(data, 'packed');
  assert.deepEqual([...rgba], [51, 34, 17, 68, 103, 102, 101, 104]);
  assert.equal(info.height, 2);
  assert.equal(info.width, 1);
  const [rgb] = convertDDS2Jimp(dds([9, 8, 7], {
    bits: 24, masks: [0xff, 0xff00, 0xff0000],
  }), 'rgb');
  assert.deepEqual([...rgb], [9, 8, 7, 255]);
});

test('16-bit color conversion expands RGB565 and ARGB1555 to RGBA', () => {
  const [rgb] = convertDDS2Jimp(dds([0xe0, 0x07], {
    bits: 16, masks: [0xf800, 0x07e0, 0x001f],
  }), '565');
  assert.deepEqual([...rgb], [0, 255, 0, 255]);
  const [rgba] = convertDDS2Jimp(dds([0, 0x7c, 0x1f, 0x80], {
    bits: 16, width: 2, masks: [0x7c00, 0x03e0, 0x001f, 0x8000],
  }), '1555');
  assert.deepEqual([...rgba], [255, 0, 0, 0, 0, 0, 255, 255]);
});

test('classic RGB565 files can declare a whole mip as their pitch', () => {
  const [pixels] = convertDDS2Jimp(dds([0, 0xf8, 0xe0, 7, 31, 0, 0, 0], {
    pitch: 6, bits: 16, height: 3, masks: [0xf800, 0x07e0, 0x001f],
  }), 'classic');
  assert.deepEqual([...pixels], [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]);
});

test('DXT1, DXT3 and DXT5 decode distinct alpha encodings and own their pixels', () => {
  const block = [0x00, 0xf8, 0, 0, 0, 0, 0, 0];
  const decode = (code, alpha) => convertDDS2Jimp(
    dds([...alpha, ...block, 42, 43], { code, width: 4, height: 4 }), code
  );
  const [opaque, info] = decode('DXT1', []);
  const [explicit] = decode('DXT3', [0xf3, 0, 0, 0, 0, 0, 0, 0]);
  const [interpolated] = decode('DXT5', [95, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(info.mipmaps[0].data.length, 8);
  assert.deepEqual([...opaque.slice(0, 4)], [255, 0, 0, 255]);
  assert.deepEqual([...explicit.slice(0, 8)], [255, 0, 0, 51, 255, 0, 0, 255]);
  assert.deepEqual([...interpolated.slice(0, 4)], [255, 0, 0, 95]);
});

test('malformed DDS data cannot read beyond its archive entry', () => {
  assert.throws(() => convertDDS2Jimp(dds([1, 2, 3])), /Truncated DDS pixels/);
  assert.throws(() => convertDDS2Jimp(dds([], { code: 'DXT3' })), /Truncated DDS blocks/);
  assert.throws(() => convertDDS2Jimp(dds([], { code: 'DX10' })), /Unsupported DDS/);
  assert.throws(() => convertDDS2Jimp(new Uint8Array(12)), /Invalid DDS header/);
});

function layout(version, stride, prefix = 'C_ABC') {
  const names = [`${prefix}_S01_M02`, 'Body.DDS', 'Normal.dds', `${prefix}_S02_M02`, 'other.dds'];
  const strings = new TextEncoder().encode(names.join('\0') + '\0');
  const records = 16 + strings.length;
  const data = new Uint8Array(records + stride * 2 + 3).subarray(3);
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  [0x4c475145, version, strings.length, 2].forEach((n, i) => view.setUint32(i * 4, n, true));
  data.set(strings, 16);
  [[0, 1, 2], [3, 4, 2]].forEach((ids, index) => {
    ids.forEach((id, i) => {
      const offset = names.slice(0, id).reduce((sum, name) => sum + name.length + 1, 0);
      view.setUint32(records + index * stride + i * 4, offset, true);
    });
  });
  return { 'abc.lay': data, 'body.dds': true, 'normal.dds': true, 'other.dds': true };
}

test('EQGL reverses only an explicit normal and color pair in the wrong slots', () => {
  const files = layout(4, 32);
  // Preserve the fixture offsets with same-length texture names.
  const text = new TextDecoder().decode(files['abc.lay'])
    .replace('Body.DDS', 'wd_n.dds').replace('Normal.dds', 'wood_c.dds');
  files['abc.lay'] = new TextEncoder().encode(text);
  files['wd_n.dds'] = files['wood_c.dds'] = true;
  const material = readSkinLayout(files, 'abc').materials[1];
  assert.deepEqual(material.diffuse, { 1: 'wood_c', 2: 'other' });
  assert.deepEqual(material.normal, { 1: 'wd_n', 2: 'wood_c' });
});

for (const [version, size] of [[2, 64], [3, 28], [4, 32]]) {
  test(`EQGL v${version} indexes material slots, shared meshes and dedicated bodies`, () => {
    const files = layout(version, size);
    const parsed = readSkinLayout(files, 'abc');
    assert.deepEqual(parsed.materials, {
      1: { diffuse: { 1: 'body', 2: 'other' }, normal: { 1: 'normal', 2: 'normal' } },
    });
    assert.deepEqual(skinModels(parsed, { abc: {}, abc02: {} }, 'abc'), {
      1: 'abc', 2: 'abc02',
    });
    delete files['other.dds'];
    assert.deepEqual(readSkinLayout(files, 'abc').materials[1].diffuse, { 1: 'body' });
  });
}

test('body layouts can omit the character prefix without including equipment or other races', () => {
  for (const prefix of ['C_ABC', 'ABC_BD']) {
    assert.deepEqual(readSkinLayout(layout(4, 32, prefix), 'abc').skins, [1, 2]);
  }
  for (const prefix of ['ABC', 'ABC_HEAD', 'C_ABC_HEAD', 'A_ABC', 'C_DEF']) {
    assert.equal(readSkinLayout(layout(4, 32, prefix), 'abc'), null);
  }
});

test('I30 substitutes the water column only for a MOD or MDS placement box', () => {
  const box = { geometry: { polys: Array(12) } };
  const body = { geometry: { polys: Array(24) } };
  const column = { name: 'it12096.mod' };
  const item = { 'it12096.mod': column };
  assert.equal(characterMod({ ...item, i30: box }, 'i30'), column);
  assert.equal(characterMod({ ...item, 'i30.mod': box }, 'i30'), column);
  assert.equal(characterMod({ ...item, 'i30.mod': body }, 'i30'), body);
  assert.equal(characterMod({ ...item, i30: body }, 'i30'), undefined);
  assert.equal(characterMod({ 'i30.mod': box }, 'i30'), box);
  assert.equal(characterMod({ ...item, 'i31.mod': box }, 'i31'), box);
});

test('dedicated MDS bodies supplement sparse or missing skin tables', () => {
  const mesh = { geometry: { polys: [{}] } };
  const models = { abc: mesh, abc01: mesh, abc03: mesh, abche02: mesh, abc04: {}, def05: mesh };
  assert.deepEqual(skinModels(null, models, 'abc'), { 0: 'abc', 1: 'abc01', 3: 'abc03' });
  assert.deepEqual(skinModels({ skins: [0, 2] }, models, 'abc'), {
    0: 'abc', 1: 'abc01', 2: 'abc', 3: 'abc03',
  });
  // The human arms are only a few hundred triangles from the main body.
  assert.equal(skinModels(null, { hnf: mesh, hnf06: mesh, hnfhe00: mesh }, 'hnf'), undefined);
  assert.equal(skinModels(null, { hnm: mesh, hnm07: mesh }, 'hnm'), undefined);
});

test('absent or malformed layouts keep the base material', () => {
  assert.equal(readSkinLayout({}, 'abc'), null);
  assert.equal(readSkinLayout(layout(8, 32), 'abc'), null);
  const files = layout(4, 32);
  files['abc.lay'] = files['abc.lay'].subarray(0, -1);
  assert.equal(readSkinLayout(files, 'abc'), null);
  assert.equal(skinModels(null, {}, 'abc'), undefined);
});
