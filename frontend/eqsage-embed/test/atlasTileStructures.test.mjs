import assert from 'node:assert/strict';
import test from 'node:test';
import { PFSArchive } from '../sage/lib/pfs/pfs.js';
import { readEqgGeometry } from '../src/components/spire/atlas/terrain-eqg.js';
import { rasterizeGeometry } from '../src/components/spire/atlas/terrain-raster.js';
import { terrainElevation } from '../src/components/spire/atlas/terrain.js';

const join = (...parts) => Buffer.concat(parts);
const str = text => Buffer.from(`${text}\0`);
const uint = (...values) => Buffer.from(Uint32Array.from(values).buffer);
const float = (...values) => Buffer.from(Float32Array.from(values).buffer);
const header = Buffer.from('EQTZP *QUADSPERTILE 1 *UNITSPERVERT 64 *VERSION 4');
const crypt = 'hillsofshade_crypt';

function ref(name, { lng = 99999, offset = [10, 12, -20], angles = [0, 0, 90], scale = [2, 2, 2], adjust = 2.5 } = {}) {
  return join(str(name), uint(lng, 100001), float(...offset, ...angles, ...scale, adjust));
}

// A single grassy tile at EQ X 64..128, Y -64..0, 70 above sea level.
// Include each kind of non-group record to exercise both DAT strides.
function dat(refs, flags = 21) {
  return join(uint(flags, 0, 0), str('grass'), uint(1, 99999, 100001, 0),
    float(70, 70, 70, 70), Buffer.alloc(32 + 1), float(0), uint(-1, 1), str('grass'),
    uint(1), str('obj_hall_left'), str('prop'), Buffer.alloc(flags & 2 ? 49 : 45),
    uint(1), str('region'), uint(0), str('water'), Buffer.alloc(56),
    uint(1), str('light'), str('spark'), Buffer.alloc(49), uint(refs.length), ...refs);
}

function mod(width = 20, depth = 12) {
  const material = str('stone');
  const vertex = (...xyz) => join(float(...xyz), Buffer.alloc(32));
  return join(Buffer.from('EQGM'), uint(3, material.length, 1, 4, 1, 0), material, uint(0, 0, -1, 0),
    vertex(0, 0, 1), vertex(width, 0, 1), vertex(0, depth, 1), vertex(2000, 3000, 1), uint(0, 1, 2, 0, 0));
}

function object(name, position = '4 3 1', rotation = '0 0 -90', scale = 0.5) {
  return [
    '*BEGIN_OBJECT', `\t*NAME \t${name}`, `\t*POSITION ${position}`, `\t*ROTATION ${rotation}`,
    `\t*SCALE ${scale}`, '\t*FILE LIT ignored.lit', '*END_OBJECT', '',
  ].join('\r\n');
}

function tog(...objects) {
  return Buffer.from(`*BEGIN_OBJECTGROUP\r\n${objects.join('')}*END_OBJECTGROUP\r\n`);
}

function archive(data, files, stem = 'hillsofshade') {
  const a = new PFSArchive();
  a.setFile(`${stem}.zon`, header);
  a.setFile(`${stem}.dat`, data);
  for (const [name, bytes] of Object.entries(files)) {
    a.setFile(name, bytes);
  }
  const get = a.getFile.bind(a);
  a.reads = [];
  a.getFile = file => {
    a.reads.push(file);
    return get(file);
  };
  return a;
}

test('only an explicit opt-in on the crypt archive follows its TOG, even with the same Hills of Shade ZON', () => {
  const a = archive(dat([ref(crypt)]), { 'hillsofshade_crypt.tog': tog(object('OBJ_Hall_Left')), 'obj_hall_left.mod': mod() });
  const base = readEqgGeometry(a, 'cryptofshade');
  assert.deepEqual(a.reads, ['hillsofshade.zon', 'hillsofshade.dat']);
  for (const [zone, enabled] of [['cryptofshade', false], ['cryptofshade', 1], ['cryptofshade', 'true'],
    ['hillsofshade', true], ['arthicrex', true], ['steppes', true], ['other', true]]) {
    a.reads.length = 0;
    assert.deepEqual(readEqgGeometry(a, zone, null, enabled), base);
    assert.deepEqual(a.reads, ['hillsofshade.zon', 'hillsofshade.dat']);
  }
});

test('the crypt replaces higher hills with rotated rooms and small connectors, retaining the original fallback', () => {
  const a = archive(dat([ref('unrelated'), ref('HILLSOFSHADE_CRYPT.TOG')]), {
    'hillsofshade_crypt.tog': tog(object('OBJ_Hall_Left'), object('obj_hall_left.mod', '10 1 2', '0 0 0', 1),
      object('obj_customconnectora', '4 3 -10'), object('obj_hos_crypt_exterior'), object('obj_hall_left_lod'),
      object('obj_hall_left', '4 3 100', '0 2 0'), object('obj_hall_left', 'NaN 2 3'), object('obj_hall_left', '0 0 0', '0 0 0', 5)),
    'obj_hall_left.mod'         : mod(),
    'obj_customconnectora.mod'  : mod(),
    'obj_hos_crypt_exterior.mod': mod(),
    'obj_hall_left_lod.mod'     : mod(),
    'unrelated.tog'             : tog(object('obj_big_room')),
    'ignored.lit'               : uint(1),
  });
  const g = readEqgGeometry(a, 'cryptofshade', null, true);
  assert.deepEqual(a.reads, ['hillsofshade.zon', 'hillsofshade.dat', 'hillsofshade_crypt.tog',
    'obj_hall_left.mod', 'obj_customconnectora.mod']);
  assert.deepEqual(g.base, readEqgGeometry(a, 'cryptofshade'));
  assert.deepEqual(g.bounds, { minX: 84, maxX: 136, minY: -80, maxY: -40 });
  assert.deepEqual(g.groups.map(m => m.name), ['stone', 'stone', 'stone']);
  assert.equal(g.groups[0].indices, g.groups[1].indices);
  assert.deepEqual([...g.groups[0].points.subarray(0, 9)], [84, -12, -60, 84, -12, -40, 96, -12, -60]);
  const plan = rasterizeGeometry(g);
  assert.equal(terrainElevation(plan, 86, -56), -12);
  assert.equal(terrainElevation(plan, 99, -60), -9);
  assert.equal(terrainElevation(plan, 70, -6), null);
  assert.equal(terrainElevation(rasterizeGeometry(g.base), 86, -56), 70);
});

test('Arthicrex and Steppes extend the ground with selected placed groups, keeping gaps and ignoring scenery', () => {
  for (const [zone, stem, group, floor] of [
    ['arthicrex', 'arthicrex_te', 'arthicrex', 'obj_arthx_startpoint'],
    ['steppes', 'steppes', 'spcavea', 'obj_spcaveb'],
  ]) {
    const placed = ref(group, { offset: [1, 80, 20], angles: [0, 0, -90], scale: [1, 1, 1], adjust: 0 });
    const a = archive(dat([placed, ref('rockfallspc')], 22), {
      [`${group}.tog`]   : tog(object(floor, '0 0 0', '0 0 90', 1), object('obj_hall_left'), object('obj_bench')),
      [`${floor}.mod`]   : mod(),
      'obj_hall_left.mod': mod(),
      'obj_bench.mod'    : mod(),
      'rockfallspc.tog'  : tog(object(floor)),
      'bgpc.tog'         : tog(object(floor)),
    }, stem);
    const g = readEqgGeometry(a, zone, null, true);
    assert.deepEqual(a.reads, [`${stem}.zon`, `${stem}.dat`, `${group}.tog`, `${floor}.mod`]);
    assert.deepEqual(g.bounds, { minX: 64, maxX: 156, minY: -64, maxY: 0 });
    assert.equal(g.groups[0], g.base.groups[0]);
    const plan = rasterizeGeometry(g);
    assert.equal(terrainElevation(plan, 146, -59), 21);
    assert.equal(terrainElevation(plan, 135, -59), null);
    assert.equal(terrainElevation(plan, 86, -56), 70);
  }
});

test('unplaced, ambiguous, misplaced or unsupported transforms never inflate a TOG', () => {
  const valid = dat([ref(crypt)]);
  for (const data of [
    dat([]), dat([ref(crypt), ref(crypt)]), dat([ref(`../${crypt}`)]), join(valid, uint(0)),
    ...[{ lng: 99998 }, { angles: [0, 1, 90] }, { angles: [0, 0, NaN] }, { adjust: Infinity },
      { scale: [1, 2, 1] }, { scale: [0, 0, 0] }, { scale: [9, 9, 9] }, { offset: [NaN, 12, -20] }]
      .map(options => dat([ref(crypt, options)])),
  ]) {
    const a = archive(data, { 'hillsofshade_crypt.tog': tog(object('obj_hall_left')), 'obj_hall_left.mod': mod() });
    const g = readEqgGeometry(a, 'cryptofshade', null, true);
    assert.deepEqual(a.reads, ['hillsofshade.zon', 'hillsofshade.dat']);
    assert.deepEqual(g, readEqgGeometry(a, 'cryptofshade'));
  }
  assert.equal(readEqgGeometry(archive(valid.subarray(0, -1), {}), 'cryptofshade', null, true), null);
});

test('incomplete or oversized optional structures leave the original terrain usable', () => {
  const hall = object('obj_hall_left'), group = tog(hall);
  for (const bad of [null, group.subarray(0, -5), tog(hall, '*BEGIN_OBJECT'), tog(hall.repeat(2049)),
    tog(hall.replace('*SCALE', '*UNKNOWN')), tog(hall.repeat(65)), tog(object('obj_hall_../left'))]) {
    const a = archive(dat([ref(crypt)]), { 'obj_hall_left.mod': mod(), ...(bad && { 'hillsofshade_crypt.tog': bad }) });
    assert.deepEqual(readEqgGeometry(a, 'cryptofshade', null, true), readEqgGeometry(a, 'cryptofshade'));
    assert.ok(!a.reads.some(f => f.endsWith('.mod')));
  }
  for (const model of [null, mod().subarray(0, -1), Buffer.alloc(512 * 1024 + 1)]) {
    const a = archive(dat([ref(crypt)]), { 'hillsofshade_crypt.tog': group, ...(model && { 'obj_hall_left.mod': model }) });
    assert.deepEqual(readEqgGeometry(a, 'cryptofshade', null, true), readEqgGeometry(a, 'cryptofshade'));
    if (model?.length > 512 * 1024) {
      assert.ok(!a.reads.includes('obj_hall_left.mod'));
    }
  }
});

test('selected groups share one TOG byte budget and the existing MOD read and inflation caps', () => {
  const a = archive(dat([ref('spcavea'), ref('spcaveb')]), {
    'spcavea.tog': tog(object('obj_spcavea')), 'spcaveb.tog': tog(object('obj_spcaveb')), 'obj_spcavea.mod': mod(),
  }, 'steppes');
  a.filesUncompressedSize.set('spcaveb.tog', 512 * 1024);
  assert.deepEqual(readEqgGeometry(a, 'steppes', null, true), readEqgGeometry(a, 'steppes'));
  assert.deepEqual(a.reads.filter(f => /\.(tog|mod)$/.test(f)), ['spcavea.tog']);

  const names = Array.from({ length: 200 }, (_, i) => `obj_hall_${i}`);
  // One group already consumed one read and part of the 16 MiB ceiling.
  for (const [size, limit] of [[512 * 1024, 31], [32768, 191]]) {
    const b = archive(dat([ref(crypt)]), { 'hillsofshade_crypt.tog': tog(...names.map(n => object(n))) });
    for (const name of names) {
      b.filesUncompressedSize.set(`${name}.mod`, size);
    }
    assert.deepEqual(readEqgGeometry(b, 'cryptofshade', null, true), readEqgGeometry(b, 'cryptofshade'));
    assert.equal(b.reads.filter(f => f.endsWith('.mod')).length, limit);
  }
});

test('exceeding the raster work budget falls back to the untouched hills', () => {
  const a = archive(dat([ref(crypt)]), {
    'hillsofshade_crypt.tog': tog(object('obj_hall_left').repeat(64)), 'obj_hall_left.mod': mod(400, 400),
  });
  const g = readEqgGeometry(a, 'cryptofshade', null, true);
  assert.equal(g.groups.length, 64);
  assert.notDeepEqual(g.bounds, g.base.bounds);
  const plan = rasterizeGeometry(g);
  assert.deepEqual(plan.bounds, g.base.bounds);
  assert.equal(terrainElevation(plan, 86, -56), 70);
});
