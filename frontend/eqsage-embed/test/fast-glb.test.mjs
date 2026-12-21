import assert from 'node:assert/strict';
import test from 'node:test';
import { NodeIO } from '@gltf-transform/core';
import { FastGlbBuilder } from '../sage/lib/util/fast-glb.js';
import { buildLiveGlbFromFull } from '../src/viewer/helpers/glbCompact.js';

function fakePng(width, height) {
  const buf = new Uint8Array(33);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const dv = new DataView(buf.buffer);
  dv.setUint32(8, 13, false);
  dv.setUint32(12, 0x49484452, false);
  dv.setUint32(16, width, false);
  dv.setUint32(20, height, false);
  buf[24] = 8;
  buf[25] = 6;
  return buf;
}

test('FastGlbBuilder produces spec-valid glTF 2.0 GLB preserving geometry, skins, and signed-zero tracks', async () => {
  const glb = new FastGlbBuilder('test_char');
  const mat0 = glb.addMaterial({
    name: 'hufch0001',
    doubleSided: true,
    alphaMode: 'MASK',
    alphaCutoff: 0.4,
    extras: { spireCharacterHead: false },
  });
  const root = glb.addNode('root', { extras: { spireCharacterModelCacheVersion: 2 } });
  const bone0 = glb.addNode('pe', { translation: [0, 1, 0], rotation: [0, 0, 0, 1] });
  const bone1 = glb.addNode('ch', { translation: [0, 2, 0] });
  glb.addSceneChild(root);
  glb.addNodeChild(root, bone0);
  glb.addNodeChild(bone0, bone1);

  const pos = glb.addAccessor(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 'VEC3', 'attributes', { withMinMax: true });
  const nrm = glb.addAccessor(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 'VEC3', 'attributes');
  const uv = glb.addAccessor(new Float32Array([0, 0, 1, 0, 0, 1]), 'VEC2', 'attributes');
  const joints = glb.addAccessor(new Uint16Array([0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), 'VEC4', 'attributes');
  const weights = glb.addAccessor(new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), 'VEC4', 'attributes');
  const indices = glb.addAccessor(new Uint16Array([0, 1, 2]), 'SCALAR', 'indices');
  const mesh = glb.addMesh('huf', [{
    material: mat0,
    indices,
    attributes: { POSITION: pos, NORMAL: nrm, TEXCOORD_0: uv, JOINTS_0: joints, WEIGHTS_0: weights },
  }]);
  const ibm = glb.addAccessor(new Float32Array(32).fill(0), 'MAT4', 'data');
  const skin = glb.addSkin('huf_skin', [bone0, bone1], ibm);
  glb.setNodeMesh(root, mesh);
  glb.setNodeSkin(root, skin);

  // Two clips with identical +0 vs -0 scale must NOT deduplicate across signed zero.
  const times = new Float32Array([0, 0.5]);
  const posZero = new Float32Array([0, 1, 1, 0, 1, 1]);
  const negZero = new Float32Array([-0, 1, 1, -0, 1, 1]);
  const rot = new Float32Array([0, 0, 0, 1, 0, 0.5, 0, 0.866]);
  const trans = new Float32Array([0, 1, 0, 0, 1.1, 0]);
  glb.addAnimation('pos', [[bone0, { input: times, scale: posZero, rotation: rot, translation: trans }]]);
  glb.addAnimation('o01', [[bone0, { input: times, scale: negZero, rotation: rot, translation: trans }]]);

  const bytes = glb.toGlb();
  const doc = await new NodeIO().readBinary(bytes);
  const rootDoc = doc.getRoot();
  assert.equal(rootDoc.listMeshes().length, 1);
  assert.equal(rootDoc.listSkins().length, 1);
  assert.equal(rootDoc.listMaterials().length, 1);
  assert.equal(rootDoc.listMaterials()[0].getAlphaMode(), 'MASK');
  assert.equal(rootDoc.listAnimations().length, 2);

  const [posAnim, idleAnim] = rootDoc.listAnimations();
  const posScale = posAnim.listChannels().find(c => c.getTargetPath() === 'scale').getSampler().getOutput().getArray();
  const idleScale = idleAnim.listChannels().find(c => c.getTargetPath() === 'scale').getSampler().getOutput().getArray();
  assert.ok(Object.is(posScale[0], 0));
  assert.ok(Object.is(idleScale[0], -0));
});

test('buildLiveGlbFromFull trims emote/combat binary data, embeds non-tiny PNGs, and leaves tiny sentinels for runtime resolution', async () => {
  const glb = new FastGlbBuilder('live_test');
  const texBody = glb.addTexture('hufch0001', { extras: { name: 'hufch0001' } });
  const texTiny = glb.addTexture('hufch0002', { extras: { name: 'hufch0002' } });
  const matBody = glb.addMaterial({ name: 'hufch0001', baseColorTexture: texBody });
  const matTiny = glb.addMaterial({ name: 'hufch0002', baseColorTexture: texTiny });
  const root = glb.addNode('root');
  const bone = glb.addNode('pe');
  glb.addSceneChild(root);
  glb.addNodeChild(root, bone);

  const pos = glb.addAccessor(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 'VEC3', 'attributes', { withMinMax: true });
  const indices = glb.addAccessor(new Uint16Array([0, 1, 2]), 'SCALAR', 'indices');
  const mesh = glb.addMesh('huf', [
    { material: matBody, indices, attributes: { POSITION: pos } },
    { material: matTiny, indices, attributes: { POSITION: pos } },
  ]);
  glb.setNodeMesh(root, mesh);

  // Add POS + O01 + L01 (retained) plus a large combat clip C01 (>64 KiB, omitted).
  const smallT = new Float32Array([0, 0.5]);
  const smallV3 = new Float32Array([0, 0, 0, 0, 1, 0]);
  const smallV4 = new Float32Array([0, 0, 0, 1, 0, 0.2, 0, 0.98]);
  glb.addAnimation('pos', [[bone, { input: smallT, scale: smallV3, rotation: smallV4, translation: smallV3 }]]);
  glb.addAnimation('o01', [[bone, { input: smallT, scale: smallV3, rotation: smallV4, translation: smallV3 }]]);
  glb.addAnimation('l01', [[bone, { input: smallT, scale: smallV3, rotation: smallV4, translation: smallV3 }]]);

  const bigLen = 5000;
  const bigT = new Float32Array(bigLen);
  const bigV3 = new Float32Array(bigLen * 3);
  const bigV4 = new Float32Array(bigLen * 4);
  for (let i = 0; i < bigLen; i++) {
    bigT[i] = i * 0.01;
    bigV3[i * 3] = i;
    bigV4[i * 4 + 3] = 1;
  }
  glb.addAnimation('c01', [[bone, { input: bigT, scale: bigV3, rotation: bigV4, translation: bigV3 }]]);

  const full = glb.toGlb();
  assert.ok(full.byteLength > 150000);

  // Case 1: body texture is 64x64 (embedded), second texture is 8x8 tiny sentinel (skipped).
  const textures = new Map([
    ['hufch0001.png', fakePng(64, 64)],
    ['hufch0002.png', fakePng(8, 8)],
  ]);
  const built = buildLiveGlbFromFull(full, textures);
  assert.ok(built);
  assert.equal(built.fullyHydrated, false);
  assert.ok(built.data.byteLength < full.byteLength - 100000, 'should compact away dropped combat binary data');

  const dv = new DataView(built.data.buffer, built.data.byteOffset, built.data.byteLength);
  const jsonLen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(built.data.subarray(20, 20 + jsonLen)));
  assert.deepEqual(json.animations.map(a => a.name), ['pos', 'o01', 'l01']);
  assert.ok(Number.isInteger(json.images[0].bufferView), '64x64 texture should be embedded');
  assert.equal(json.images[1].bufferView, undefined, '8x8 tiny sentinel must stay unembedded for GameController');

  // Case 2: both textures non-tiny -> fullyHydrated === true and valid GLB via NodeIO.
  textures.set('hufch0002.png', fakePng(64, 64));
  const fullHydrated = buildLiveGlbFromFull(full, textures);
  assert.equal(fullHydrated.fullyHydrated, true);
  const parsed = await new NodeIO().readBinary(fullHydrated.data);
  assert.deepEqual(parsed.getRoot().listAnimations().map(a => a.getName()), ['pos', 'o01', 'l01']);
});
