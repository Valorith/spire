import assert from 'node:assert/strict';
import test from 'node:test';
import { PFSArchive } from '../sage/lib/pfs/pfs.js';
import { MDS } from '../sage/lib/eqg/model/mds.js';
import { triangleIndices } from '../sage/lib/eqg/gltf-export/triangle-indices.js';
import { BoneAssignment, Lit, Model } from '../sage/lib/eqg/model/model.js';
import { TypedArrayReader } from '../sage/lib/util/typed-array-reader.js';
import { Animation, sharedCharacterAnimations } from '../sage/lib/s3d/animation/animation.js';
import { TrackFragment } from '../sage/lib/s3d/animation/track.js';
import { getCharacterAnimationCompatibility, sharedAnimationArchive } from '../sage/lib/util/character-animation-policy.js';
import {
  appendSkinWeights, characterMaterialGroups, characterMeshes, getSpawnScale, mapEquipmentJoints, needsHipScaleRepair,
  repairCachedHipScale, zoneSpawnScale,
} from '../sage/lib/util/character-geometry.js';

test('shared WLD frames preserve the exported pose without retaining the source archive', () => {
  const clip = new Animation();
  const first = {
    translation: new Float32Array([1.25, -0.75, 100]),
    rotation: new Float32Array([0, .7071, 0, .7071]),
    scale: 1.5,
  };
  const track = {
    wld: {}, reader: {}, frameMs: 50, modelName: 'elm',
    trackDefFragment: { frames: [first, { ...first, scale: undefined }, { ...first, scale: 0 }] },
  };
  clip.addTrack(track, 'ELMHEAD_DAG', 'elmhead', 'head');
  const { o01 } = sharedCharacterAnimations({ o01: clip });
  const cached = o01.tracksCleanedStripped.head;
  const frames = cached.trackDefFragment.frames;
  assert.equal(o01.frameCount, 3);
  assert.equal(o01.animationTimeMs, 150);
  assert.equal(cached.wld, undefined);
  assert.equal(cached.reader, undefined);
  assert.equal(o01.tracks.ELMHEAD_DAG.trackDefFragment.frames, frames);
  assert.equal(o01.tracksCleaned.elmhead.trackDefFragment.frames, frames);
  assert.equal(frames.length, 3);
  assert.deepEqual(frames.at(0), first);
  assert.equal(frames.at(1).scale, undefined);
  assert.equal(frames.at(2).scale, 0);
  assert.equal(frames.at(3), undefined);
  first.translation[0] = 17;
  assert.equal(frames.at(0).translation[0], 1.25);
});

test('partial native animation sets reject a mismatched donor without losing playable tracks', () => {
  const target = {
    targetPoseTracks: { head: {}, neck: {}, rarm: {}, larm: {}, hip: {} },
    nativeAnimationKeys: ['pos', 'o01', 'd05'],
  };
  const mismatch = getCharacterAnimationCompatibility({
    ...target,
    donorPoseTracks: { head: {}, torso: {}, armr: {}, arml: {}, pelvis: {} },
  });
  assert.equal(mismatch.canShareTracks, false);
  assert.equal(mismatch.useNativePoseOnly, false);
  const match = getCharacterAnimationCompatibility({ ...target, donorPoseTracks: target.targetPoseTracks });
  assert.equal(match.canShareTracks, true);
  assert.equal(match.useNativePoseOnly, false);
});

test('expanded EQG triangles keep their winding and last vertices across the 16-bit limit', () => {
  const indices = Array.from({ length: 65535 }, (_, i) => i);
  const compact = triangleIndices(indices);
  assert.ok(compact instanceof Uint16Array);
  assert.deepEqual([...compact.slice(-3)], [65532, 65534, 65533]);
  const large = triangleIndices(indices.concat([65535, 65536, 65537]));
  assert.ok(large instanceof Uint32Array);
  assert.deepEqual([...large.slice(-3)], [65535, 65537, 65536]);
});

test('Luclin equipment shares the scalp and animated hair and retains terminal joints', () => {
  const pose = { translation: [1, 0, 0] };
  const skeleton = ['IT1390', 'IT1390NULL', 'IT1390HEHAIR9', 'IT1390HEHAIR10'].map((name, index) => ({
    name: name + '_DAG', children: index < 3 ? [index + 1] : [],
    track: { trackDefFragment: { frames: [pose] } },
  }));
  const body = new Map([['hehair9', 0], ['root', 1], ['hehead', 2]]);
  const tips = [];
  const jointMap = mapEquipmentJoints({ modelBase: 'it1390', skeleton }, body, tips);
  assert.deepEqual(jointMap, [2, 2, 0, 3]);
  assert.deepEqual(tips, [{ name: 'it1390_hehair10', parent: 0, pose }]);
  const mesh = {
    vertices: [0, 1, 2], jointMap,
    mobPieces: [null, { start: 0, count: 1 }, { start: 1, count: 1 }, { start: 2, count: 1 }],
    materialGroups: [{ polygonCount: 1 }],
  };
  assert.deepEqual(Array.from([...characterMaterialGroups(mesh)][0].joints), [2, 0, 3]);
});

test('Froglok tracks preserve both four-character and traditional motion prefixes', () => {
  const parse = (name) => {
    const track = { name, ClassName: 'TrackFragment', wld: { name: 'globalpcfroglok_chr.wld' } };
    TrackFragment.prototype.parseTrackData.call(track);
    return [track.modelName, track.animationName, track.pieceName];
  };
  assert.deepEqual(parse('O01AO01_FRM_TRACK'), ['frm', 'o01', 'root']);
  assert.deepEqual(parse('O01AFRMHEHEAD_TRACK'), ['frm', 'o01', 'hehead']);
  assert.deepEqual(parse('P05AFRM_TRACK'), ['frm', 'p05', 'root']);
  assert.deepEqual(parse('P04FRM_PEBIP01_TRACK'), ['frm', 'p04', '_pebip01']);
});

test('zone lighting accepts counted and EQGP files and ignores incomplete colors', () => {
  const header = Array.from(new TextEncoder().encode('EQGP'));
  const colors = [[0, 2, 3, 255], [255, 254, 80, 0]];
  const read = bytes => new Lit(Uint8Array.from([42, ...bytes, 13]).subarray(1, -1), null, 'prop.lit').lights;
  for (const prefix of [[], header]) {
    assert.deepEqual(read([...prefix, 2, 0, 0, 0, ...colors.flat()]), colors);
    assert.deepEqual(read([...prefix, 2, 0, 0, 0, ...colors[0], 12, 7, 9]), [colors[0]]);
    assert.deepEqual(read([...prefix, 0, 0, 0, 0, ...colors[0]]), []);
    assert.deepEqual(read([...prefix, 2, 0]), []);
  }
});

test('MOD and MDS consume the four slots but never skin a vertex with padding', () => {
  const view = new DataView(new ArrayBuffer(72));
  view.setUint32(0, 1, true);
  [1, -3.5, 6.25, NaN].forEach((weight, index) => {
    view.setInt32(4 + index * 8, index, true);
    view.setFloat32(8 + index * 8, weight, true);
  });
  const reader = new TypedArrayReader(view.buffer);
  const target = { joints: [], weights: [] };
  appendSkinWeights(target, BoneAssignment.read(reader), [2, 1, 0, 3], 4);
  assert.equal(reader.cursor, 36);
  // A second, unbound vertex must remain in the bind pose.
  appendSkinWeights(target, BoneAssignment.read(reader), [2, 1, 0, 3], 4);
  assert.equal(reader.cursor, 72);
  assert.deepEqual(target.joints, [2, 0, 0, 0, 4, 0, 0, 0]);
  assert.deepEqual(target.weights, [1, 0, 0, 0, 1, 0, 0, 0]);
});

test('skin weights stay normalized after dropping unknown bones and invalid values', () => {
  const target = { joints: [], weights: [] };
  appendSkinWeights(target, { weights: [
    { bone: 2, weight: 0.25 }, { bone: 1, weight: 0.5 },
    { bone: 0, weight: Infinity }, { bone: 9, weight: 0.25 },
  ] }, [2, 0, 1], 3);
  assert.deepEqual(target.joints, [1, 0, 0, 0]);
  assert.deepEqual(target.weights, [1 / 3, 2 / 3, 0, 0]);
});

test('uses per-bone references for otherwise empty rigs without duplicating a skinned limb', () => {
  const part = {
    name: 'EYE_DMSPRITEDEF', materialList: {}, vertices: [0, 1, 2], indices: [{}],
    mobPieces: [], materialGroups: [{ polygonCount: 1 }],
  };
  const rig = {
    modelBase: 'eye', meshes: [], secondaryMeshes: [],
    skeleton: [{}, { meshReference: { mesh: part } }],
  };
  const [eye] = characterMeshes(rig);
  assert.equal(eye.name, 'eye');
  assert.deepEqual([...characterMaterialGroups(eye).next().value.joints], [1, 1, 1]);
  assert.deepEqual(characterMeshes({ ...rig, meshes: [part] }), [part]);
});

test('joins primary WLD pieces and keeps their local faces and skin weights independent', () => {
  const materialList = {};
  const part = (name, bone) => ({
    name, materialList, vertices: [0, 1, 2, 3],
    mobPieces: [undefined, { start: 0, count: 1 }, ...Array(bone - 2), { start: 1, count: 3 }],
    materialGroups: [{ polygonCount: 2 }, { polygonCount: 3 }],
  });
  const eye = part('MESH_HUMEYE_L_DMSPRITEDEF', 15);
  const suit = part('MESH_AAM_DMSPRITEDEF', 4);
  const skin = part('MESH_HUM_DMSPRITEDEF', 13);
  const [knight, ...others] = characterMeshes({
    meshes: [suit, eye, skin], secondaryMeshes: [], modelBase: 'bkn',
  });
  assert.equal(knight.name, 'bkn');
  assert.equal(others.length, 0);
  const groups = [...characterMaterialGroups(knight)];
  assert.deepEqual(groups.map(({ start }) => start), [0, 2, 0, 2, 0, 2]);
  assert.deepEqual(groups.map(({ joints }) => joints[3]), [4, 4, 15, 15, 13, 13]);
  assert.ok(groups.every(({ joints }) => joints[0] === 1));
  assert.equal(groups[3].part, eye);
  assert.equal(groups[4].part, skin);
});

test('keeps interchangeable heads, alternate bodies and unrelated palettes out of the primary mesh', () => {
  const materialList = {};
  const head = { name: 'HUMHE00_DMSPRITEDEF', materialList };
  const body = { name: 'HUM_DMSPRITEDEF', materialList };
  const robe = { name: 'HUM01_DMSPRITEDEF', materialList };
  const rig = { meshes: [head, body], secondaryMeshes: [robe], modelBase: 'hum' };
  assert.deepEqual(characterMeshes(rig), [head, body, robe]);
  const belt = { name: 'HUM_BELT', materialList };
  const [combined, ...rest] = characterMeshes({ ...rig, meshes: [body, head, belt] });
  assert.deepEqual(combined.parts, [body, belt]);
  assert.deepEqual(rest, [head, robe]);
  belt.materialList = {};
  assert.deepEqual(characterMeshes({ ...rig, meshes: [body, belt] }), [body, belt, robe]);
});

test('keeps the Sarnak Spirit torso on its skeleton even though it ends in HE00', () => {
  const materialList = {};
  const meshes = ['SNNHE00', 'SSN'].map((name) => ({ name: name + '_DMSPRITEDEF', materialList }));
  const result = characterMeshes({ modelBase: 'ssn', meshes, secondaryMeshes: [] });
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].parts, meshes);
});

test('preserves complementary WLD attachments and leaves real alternate heads selectable', () => {
  const materialList = {};
  for (const modelBase of ['faf', 'pif', 'cok', 'tri']) {
    const meshes = ['he01', 'he00', ''].map((suffix) => ({
      name: (modelBase + suffix).toUpperCase() + '_DMSPRITEDEF', materialList,
    }));
    const result = characterMeshes({ meshes, secondaryMeshes: [], modelBase });
    if (modelBase === 'tri') {
      assert.deepEqual(result, meshes);
    } else {
      assert.equal(result.length, 1);
      assert.equal(result[0].fixed, true);
      assert.deepEqual(result[0].parts, meshes);
    }
  }
});

test('matches the transplanted Halas arm to the shared motion track', () => {
  assert.equal(Animation.CleanBoneAndStripBase('HUFBI_L_DAG', 'hlf'), 'bi_l');
  assert.equal(Animation.CleanBoneAndStripBase('HUFBI_L_DAG', 'bkn'), 'hufbi_l');
  assert.equal(Animation.CleanBoneAndStripBase('HLFBI_R_DAG', 'hlf'), 'bi_r');
});

test('loads the matching shared skeleton without depending on an earlier export', () => {
  assert.equal(sharedAnimationArchive('elm', 26), 'global_chr');
  assert.equal(sharedAnimationArchive('elm', 104), 'globalelm_chr');
  assert.equal(sharedAnimationArchive('ikm', 39), 'global4_chr');
  assert.equal(sharedAnimationArchive('ikm', 105), 'globalikm_chr');
  // The two player rigs share one WLD. Their donor is distinct from the
  // compact Froglok NPC, which also lends tracks to another model.
  assert.equal(sharedAnimationArchive('frm', 128), 'globalpcfroglok_chr');
  assert.equal(sharedAnimationArchive('fro', 24), 'cabeast_chr');
  assert.equal(sharedAnimationArchive('gnn', 26), 'blackburrow_chr');
  assert.equal(sharedAnimationArchive('dra', 70), 'dra_chr');
  assert.equal(sharedAnimationArchive('gar', 36), 'befallen_chr');
});

test('EQG terrain and models preserve vertex layout, UV signs and triangle alignment', () => {
  for (const [magic, version, dual] of [['EQGT', 2, false], ['EQGT', 3, false], ['EQGM', 4, true]]) {
    const header = magic === 'EQGM' ? 28 : 24;
    const strings = Buffer.from(dual ? 'mat\0flag_2UV.fx\0' : 'mat\0rock.fx\0');
    const bytes = new Uint8Array(header + strings.length + 16 + 3 * (version < 3 ? 32 : 44) + 20);
    const view = new DataView(bytes.buffer);
    bytes.set(Buffer.from(magic));
    let offset = 4;
    const uint = value => { view.setUint32(offset, value, true); offset += 4; };
    const float = value => { view.setFloat32(offset, value, true); offset += 4; };
    [version, strings.length, 1, 3, 1].forEach(uint);
    bytes.set(strings, header);
    offset = header + strings.length;
    [0, 0, 4, 0].forEach(uint);
    for (let i = 0; i < 3; i++) {
      [i, -2, 3, -0.5, 0.25, 1].forEach(float);
      if (version >= 3) uint(0xff112233);
      [0.25, 0.75].forEach(float);
      if (version >= 3) [0.5, -0.125].forEach(float);
    }
    [2, 0, 1, 0xffffffff, 0x80000000].forEach(uint);
    const model = new Model(bytes, {}, 'sample');
    const vert = model.geometry.verts[2];
    assert.deepEqual([...vert.pos], [-2, 2, 3]);
    assert.deepEqual([...vert.nor], [0.5, -0.25, 1]);
    assert.deepEqual([...vert.tex], version < 3 ? [-0.25, -0.75] : [0.25, 0.75]);
    assert.deepEqual(vert.tex2 && [...vert.tex2], dual ? [0.5, -0.125] : undefined);
    assert.equal(vert.col, version < 3 ? 0xffffffff : 0xff112233);
    assert.deepEqual({ ...model.geometry.polys[0] }, { verts: [2, 0, 1], material: -1, flags: 0x80000000 });
    assert.equal(model.reader.getCursor(), bytes.length);
    assert.throws(() => new Model(bytes.slice(0, -1), {}, 'truncated'), RangeError);
  }
});

test('EQG materials keep missing shader references out of the binary records', () => {
  for (const magic of ['EQGM', 'EQGT', 'EQGS']) {
    // col_b04.mod has an unsigned -1 in the shader slot of "col".
    const header = magic === 'EQGM' ? 28 : 24;
    const strings = Buffer.from('col\0name\0shader.fx\0');
    const bytes = new Uint8Array(header + strings.length + 44);
    const view = new DataView(bytes.buffer);
    bytes.set(Buffer.from(magic));
    view.setUint32(4, 1, true);
    view.setUint32(8, strings.length, true);
    view.setUint32(12, 2, true);
    bytes.set(strings, header);
    const records = [
      0, 0, -1, 1,
      4, 2, strings.length + 4,
      1, 4, 9, 0,
    ];
    records.forEach((v, i) => view.setInt32(header + strings.length + i * 4, v, true));
    const materials = magic === 'EQGS'
      ? new MDS(bytes, {}, 'sample.mds').materials
      : new Model(bytes, {}, 'sample.mod').geometry.mats;
    assert.equal(materials[0].name, 'col');
    assert.equal(materials[0].shader, '');
    assert.equal(materials[0].properties[0].valueS, '');
    assert.equal(materials[1].shader, 'shader.fx');
  }
});

function readPieces(names, archive = 'fgt') {
  const strings = Buffer.from(names.join('\0') + '\0');
  const buffer = new Uint8Array(24 + strings.length + 20 * names.length);
  const view = new DataView(buffer.buffer);
  buffer.set(Buffer.from('EQGS'));
  view.setUint32(4, 1, true);
  view.setUint32(8, strings.length, true);
  view.setUint32(20, names.length, true);
  buffer.set(strings, 24);
  for (const [i, name] of names.entries()) {
    const start = 24 + strings.length + i * 20;
    view.setUint32(start, Number(name.endsWith('00')), true);
    view.setUint32(start + 4, strings.indexOf(name), true);
  }
  return Object.fromEntries(new MDS(buffer, {}, `${archive}.mds`).models
    .map(({ name, model }) => [name, model.name]));
}

test('MDS exposes complete HE bodies as skin alternatives when there is no separate torso', () => {
  assert.deepEqual(readPieces(['dvshe01', 'dvshe00', 'dvshe02'], 'dvs'), {
    dvs: 'dvshe00', dvs01: 'dvshe01', dvs02: 'dvshe02',
  });
});

test('MDS keeps both main pieces when the body and the attachment are flagged', () => {
  const pieces = ['fgt00', 'fgthe00', 'fgthe01'];
  const expected = { fgt: 'fgt00', fgthe00: 'fgthe00', fgthe01: 'fgthe01' };
  assert.deepEqual(readPieces(pieces), expected);
  assert.deepEqual(readPieces(pieces.reverse()), expected);
  assert.deepEqual(readPieces(['mbx']), { fgt: 'mbx' });
  assert.deepEqual(readPieces(['fgt', 'fgthe00']), { fgt: 'fgt', fgthe00: 'fgthe00' });
});

test('client race sizes apply once per directory, with a safe fallback for missing data', async () => {
  let reads = 0;
  const row = (id, male, female) => [id, ...Array(88).fill(0), male, female, ''].join('^');
  const client = {
    async getFileHandle(name) {
      reads++;
      assert.equal(name, 'racedata.txt');
      const text = [row(158, 15, 15), row(497, 10, 9), row(8, 0, -2), '4^1^2'].join('\r\n');
      return { getFile: () => ({ text: async () => text }) };
    },
  };
  assert.equal(await zoneSpawnScale(client, { race: 158, size: 15 }), 1);
  assert.equal(await zoneSpawnScale(client, { race: 49, size: 21 }), 1);
  assert.equal(await zoneSpawnScale(client, { race: 188, size: 21 }), 3.5);
  assert.equal(await zoneSpawnScale(client, { race: 12, size: 3 }), 0.5);
  assert.equal(reads, 0);
  assert.deepEqual(await Promise.all([
    zoneSpawnScale(client, { race: 497, gender: 0, size: -1 }),
    zoneSpawnScale(client, { race: '497', gender: '1', size: 0 }),
  ]), [10 / 6, 1.5]);
  assert.equal(await zoneSpawnScale(client, { race: 4 }), 1);
  assert.equal(await zoneSpawnScale(client, { race: 8, gender: 1 }), 1);
  assert.equal(reads, 1);
  assert.equal(await zoneSpawnScale({ getFileHandle() { throw new Error('absent'); } }, { race: 497 }), 1);
  assert.equal(await zoneSpawnScale(null, { race: 497 }), 1);
});

test('only explicit positive sizes scale NPCs away from their native size', () => {
  for (const size of [undefined, null, 0, -1, '-1', NaN, Infinity, 6]) {
    assert.equal(getSpawnScale(size), 1);
  }
  assert.equal(getSpawnScale(3), 0.5);
  assert.equal(getSpawnScale('12'), 2);
  assert.equal(getSpawnScale(6), 1);
});

for (const marker of [0x61580ac9, 0xffffffff]) {
  test(`reads a PFS filename table marked 0x${marker.toString(16)}`, () => {
    const archive = new PFSArchive();
    const mesh = new Uint8Array(8455).fill(12);
    archive.setFile('GLOBAL_CHR.WLD', mesh);
    archive.setFile('CLK0401.BMP', new Uint8Array([7, 8]));
    const bytes = archive.saveToFile();
    const view = new DataView(bytes.buffer);
    const directory = view.getUint32(0, true);
    const count = view.getUint32(directory, true);
    view.setUint32(directory + 4 + (count - 1) * 12, marker, true);
    const reader = new PFSArchive();
    assert.equal(reader.openFromFile(bytes), true);
    assert.deepEqual(reader.getFile('global_chr.wld'), mesh);
    assert.deepEqual(reader.getFile('clk0401.bmp'), new Uint8Array([7, 8]));
  });
}

test('rejects missing PFS directories and invalid block chains without exposing partial files', () => {
  const archive = new PFSArchive();
  archive.setFile('first.wld', new Uint8Array(10));
  archive.setFile('second.wld', new Uint8Array(8455));
  const valid = archive.saveToFile();
  const view = new DataView(valid.buffer);
  const dir = view.getUint32(0, true);
  const second = dir + 4 + 12;
  const block = view.getUint32(second + 4, true);
  const reader = new PFSArchive();
  for (const [offset, value] of [
    [0, valid.length],          // Directory outside the file
    [dir, 0xffffffff],          // Directory count exceeds the remaining bytes
    [second + 4, valid.length], // Entry outside the file
    [second + 4, dir - 7],      // Incomplete block header
    [block, dir],               // Compressed data extends into the directory
    [block + 4, 0],             // No progress toward the declared file size
    [block + 4, 9000],          // More bytes than the file declares
    [second + 12 + 8, 1],       // Truncated filename table
  ]) {
    assert.equal(reader.openFromFile(valid), true);
    const damaged = valid.slice();
    new DataView(damaged.buffer).setUint32(offset, value, true);
    assert.equal(reader.openFromFile(damaged), false, `field at ${offset}`);
    assert.equal(reader.files.size, 0);
    assert.equal(reader.filesUncompressedSize.size, 0);
  }
  assert.equal(reader.openFromFile(valid), true);
  assert.equal(reader.getFile('second.wld').length, 8455);
});

test('reads empty files and preserves the date in a valid PFS archive', () => {
  const archive = new PFSArchive();
  archive.openWithDate(224433);
  archive.setFile('empty.txt', new Uint8Array());
  archive.setFile('props.wld', new Uint8Array([1, 2, 3]));
  const reader = new PFSArchive();
  assert.equal(reader.openFromFile(archive.saveToFile()), true);
  assert.equal(reader.footerDate, 224433);
  assert.deepEqual(reader.getFile('empty.txt'), new Uint8Array());
  assert.deepEqual(reader.getFile('props.wld'), new Uint8Array([1, 2, 3]));
});

test('repair uses the native hip scale without dropping vertices or changing ordinary motion', () => {
  const native = 0.0234375;
  assert.ok(needsHipScaleRepair('pebuttr', native, 1));
  assert.equal(needsHipScaleRepair('pebuttl', native, 1), false);
  assert.equal(needsHipScaleRepair('pebuttr', 1, 1), false);
  const target = { name: 'pebuttr' };
  const track = (property, ...values) => {
    let keys = values.map((x, frame) => ({ frame, value: { x, clone: () => ({ x }) } }));
    return { target, animation: {
      targetProperty: property, getKeys: () => keys, setKeys: (next) => { keys = next; },
    } };
  };
  const idle = track('scaling', 1, native, 0.025);
  const position = track('position', 1);
  repairCachedHipScale([
    { name: 'pos', targetedAnimations: [track('scaling', native)] },
    { name: 'o01', targetedAnimations: [idle, position] },
  ]);
  assert.deepEqual(idle.animation.getKeys().map((key) => key.value.x), [native, native, 0.025]);
  assert.equal(position.animation.getKeys()[0].value.x, 1);
});
