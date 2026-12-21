import assert from 'node:assert/strict';
import test from 'node:test';
import { PFSArchive } from '../sage/lib/pfs/pfs.js';
import { readEqgGeometry } from '../src/components/spire/atlas/terrain-eqg.js';
import { rasterizeGeometry } from '../src/components/spire/atlas/terrain-raster.js';
import { terrainElevation } from '../src/components/spire/atlas/terrain.js';

const join = (...parts) => Buffer.concat(parts);
const str = value => Buffer.from(`${value}\0`);
const uint = (...values) => Buffer.from(Uint32Array.from(values).buffer);
const float = (...values) => Buffer.from(Float32Array.from(values).buffer);

function archive(files) {
  const pfs = new PFSArchive();
  for (const [name, bytes] of Object.entries(files)) {
    pfs.setFile(name, bytes);
  }
  return pfs;
}

// The second model is the terrain. Its placement follows an object with a
// variable-length lighting array, and its transform must not move the mesh.
function zone(version = 2) {
  const names = str('prop.mod\0cliff.ter\0shape');
  const object = id => join(uint(id, 19), float(11, 22, 33, -1.57, 0, 0, 1),
    version === 1 ? uint() : uint(2, 7, 8));
  return join(Buffer.from('EQGZ'), uint(version, names.length, 2, 2, 1, 1), names,
    uint(0, 9), object(0), object(1), Buffer.alloc(40 + 32));
}

function ter({
  version = 3,
  materials = [['path', '', ['e_TextureDiffuse0', 'Dirt_Path.dds']]],
  points = [[45, 30, 30], [5, 30, 30], [45, 10, 10], [-900, 1200, -6]],
  faces = [[0, 1, 2, 0], [3, 2, 1, -1]],
} = {}) {
  let table = Buffer.alloc(0);
  function offset(text) {
    const at = table.length;
    table = join(table, str(text));
    return at;
  }
  const records = materials.map(([name, shader, ...props], i) => join(
    uint(i, offset(name), shader ? offset(shader) : -1, props.length),
    ...props.map(([key, value]) => uint(offset(key), 2, offset(value)))));
  return join(Buffer.from('EQGT'), uint(version, table.length, materials.length, points.length, faces.length),
    table, ...records, ...points.map(v => join(float(...v), Buffer.alloc(version < 3 ? 20 : 32))),
    ...faces.map(face => uint(...face, 0)));
}

function triangle(g, group) {
  const { points, indices, stride } = group;
  return [0, g.x === 0 ? 2 : 1, g.x === 0 ? 1 : 2].map(i => {
    const p = indices[i] * stride;
    return [points[p + g.x], points[p + g.y], points[p + 1]];
  });
}

test('binary zones select the placed TER and match Sage coordinates, winding and visible bounds', t => {
  for (const version of [1, 2, 3]) {
    const pfs = archive({ 'junk.ter'     : uint(0), 'cliff.ter'    : ter({ version }), 'prop.mod'     : uint(2),
      'dirt_path.dds': uint(1), ...(version < 3 ? { 'alias.zon': zone(1) } : {}) });
    const reads = t.mock.method(pfs, 'getFile');
    const external = join(uint(0), zone(), uint(0)).subarray(4, -4);
    const g = readEqgGeometry(pfs, 'example', version === 3 ? external : undefined);
    assert.deepEqual([g.x, g.y], [2, 0]);
    assert.deepEqual(g.bounds, { minX: 10, maxX: 30, minY: 5, maxY: 45 });
    assert.equal(g.groups.length, 1);
    assert.equal(g.groups[0].name, 'dirt_path');
    assert.deepEqual(triangle(g, g.groups[0]), [[30, 45, 30], [10, 45, 10], [30, 5, 30]]);
    const raster = rasterizeGeometry(g);
    assert.ok(Math.abs(terrainElevation(raster, 16, 43) - 16) < 0.2);
    assert.equal(terrainElevation(raster, 12, 10), null);
    assert.deepEqual(reads.mock.calls.map(c => c.arguments[0]), version === 3 ? ['cliff.ter'] : ['alias.zon', 'cliff.ter']);
  }
});

test('large TER meshes retain indices above the 16-bit boundary', () => {
  const small = ter({ faces: [[0, 1, 65536, 0]] });
  const start = small.length - 4 * 44 - 20;
  const bytes = join(small.subarray(0, start + 2 * 44), Buffer.alloc(65534 * 44),
    small.subarray(start + 2 * 44, start + 3 * 44), small.subarray(-20));
  bytes.writeUInt32LE(65537, 16);
  const pfs = archive({ 'large.ter': bytes });
  const g = readEqgGeometry(pfs, 'large');
  assert.ok(g.groups[0].indices instanceof Uint32Array);
  assert.deepEqual([...g.groups[0].indices], [0, 65536, 1]);
  assert.deepEqual(triangle(g, g.groups[0]), [[30, 45, 30], [10, 45, 10], [30, 5, 30]]);
});

test('a single TER works without a ZON, keeps shared vertices, and puts roofs after floors', () => {
  const materials = [
    ['wood', '', ['e_TextureDiffuse0', 'blue_shingles.dds']],
    ['blend', '', ['e_TextureDiffuse0', 'base.dds'], ['e_TextureDiffuse1', 'trail.dds'], ['e_TextureNormal0', 'n.dds']],
    ['Pool', 'Opaque_MaxWaterFall.fx', ['e_TextureDiffuse0', 'flow.dds']],
    ['Rock', '', ['e_TextureDetail0', 'Cliff.bmp']],
    ['lava', 'Opaque_MaxWater.fx', ['e_TextureDiffuse0', 'magma.dds']],
    ['outside-boundary', ''],
    ['Mist-passthrough', ''],
  ];
  const faces = materials.map((_, i) => [0, 1, 2, i]);
  const pfs = archive({ 'different.ter': ter({ materials, faces }) });
  const { groups } = readEqgGeometry(pfs, 'zone');
  assert.deepEqual(groups.map(g => g.name), ['trail', 'water', 'cliff', 'lava', 'roof']);
  assert.ok(groups.every(g => g.points === groups[0].points && g.indices instanceof Uint16Array));
});

const header = Buffer.from('EQTZP\r\n*NAME old *MINLNG -2 *MINLAT -1 *QUADSPERTILE 2 *UNITSPERVERT 2');
const dat = (...tiles) => join(uint(22, 0, 1), str('ground.dds'), uint(tiles.length), ...tiles);
function tile({
  lat = -1, lng = 1, heights = Array(9).fill(1), flags = [0, 0, 0, 0], base = 'Grass',
  mask, water = false, placements = false,
} = {}) {
  return join(uint(100000 + lng, 100000 + lat, 0), float(...heights), Buffer.alloc(9 * 8),
    Buffer.from(flags), float(7), water ? join(uint(1), Buffer.of(1), float(0, 2, 1, 3, 0)) : uint(-1),
    uint(mask ? 2 : 1), str(base), mask ? join(str('PATH'), uint(2), Buffer.from(mask)) : uint(),
    placements ? join(
      uint(1), str('tree'), str('oak'), Buffer.alloc(49),
      uint(1), str('region'), uint(0), str('name'), Buffer.alloc(56),
      uint(1), str('light'), str('light2'), Buffer.alloc(49),
      uint(1), str('camp'), Buffer.alloc(48)) : uint(0, 0, 0, 0));
}

test('EQTZP resolves the matching DAT, painted masks, slopes and holes without props or textures', t => {
  const grass = Buffer.from('*TEXTUREPART *LAYER base *DETAILMAP Grassland.dds *END_LAYER ' +
    '*LAYER cliff *MINHEIGHT -50 *MAXHEIGHT 50 *MINSLOPE 40 *MAXSLOPE 90 *DETAILMAP Rock.dds *END_LAYER ' +
    '*END_TEXTUREPART *OBJECTPART *LAYER tree *DETAILMAP Bark.dds *END_LAYER');
  const pfs = archive({
    'oldcommons.zon'         : header, 'oldcommons_switches.dat': uint(0), 'commonlands.zon'        : header,
    'commonlands.dat'        : dat(
      tile({ heights: [0, 0, 0, 0, 0, 0, 8, 8, 8], mask: [0, 255, 0, 0], flags: [0, 0, 0, 1], placements: true }),
      tile({ lat: 1, base: 'snow' })),
    'grass.eco'    : grass, 'path.eco'     : Buffer.from('*TEXTUREPART *LAYER path *DETAILMAP Trail.bmp *END_LAYER'),
    'tree.mod'     : uint(1), 'camp.tog'     : uint(2), 'grassland.dds': uint(3),
  });
  const reads = t.mock.method(pfs, 'getFile');
  const g = readEqgGeometry(pfs, 'oldcommons');
  assert.deepEqual(reads.mock.calls.map(c => c.arguments[0]), ['commonlands.zon', 'commonlands.dat', 'grass.eco', 'path.eco']);
  assert.deepEqual([g.x, g.y], [0, 2]);
  assert.deepEqual(g.bounds, { minX: -4, maxX: 8, minY: 4, maxY: 8 });
  assert.deepEqual(g.groups.map(m => [m.name, m.indices.length]),
    [['grassland', 6], ['trail', 6], ['rock', 6], ['snow', 6]]);
  assert.deepEqual(triangle(g, g.groups[1]), [[-4, 8, 0], [-2, 6, 0], [-2, 8, 0]]);
  assert.deepEqual(triangle(g, g.groups[2]), [[-2, 6, 0], [0, 4, 8], [0, 6, 8]]);
  const raster = rasterizeGeometry(g);
  assert.equal(terrainElevation(raster, -1, 7), null);
  assert.equal(terrainElevation(raster, -3, 7), 0);
  assert.equal(terrainElevation(raster, 6, 7), 1);
});

test('world and tile water sheets share the ground axes and preserve the floor underneath', () => {
  const water = Buffer.from('*WATERSHEET old *MINX 4 *MAXX 6 *MINY -4 *MAXY -2 *ZHEIGHT 3 ' +
    '*WATERCOLOR2 0 .2 .4 1 *END_SHEET *WATERSHEETDATA *INDEX 1 *WATERCOLOR2 0 .2 .4 1 *ENDWATERSHEETDATA');
  const pfs = archive({ 'old.dat': dat(tile({ water: true })), 'water.dat': water });
  const g = readEqgGeometry(pfs, 'old', join(header, Buffer.from(' *VERSION 4')));
  assert.deepEqual(g.groups.map(m => [m.name, m.indices.length]), [['grass', 6], ['water', 12]]);
  assert.deepEqual(g.bounds, { minX: -4, maxX: 0, minY: 4, maxY: 8 });
  assert.deepEqual([...g.groups[1].points], [
    -4, 3, 4, -2, 3, 4, -2, 3, 6, -4, 3, 6,
    -3, 7, 4, -1, 7, 4, -1, 7, 6, -3, 7, 6,
  ]);
  const raster = rasterizeGeometry(g);
  assert.equal(terrainElevation(raster, -3.5, 5), 3);
  assert.equal(terrainElevation(raster, -2, 5), 7);
  assert.equal(terrainElevation(raster, -2, 7), 1);
});

function edit(bytes, offset, value) {
  const copy = Buffer.from(bytes);
  copy.writeUInt32LE(value, offset);
  return copy;
}

test('unsupported, ambiguous, truncated and oversized binary geometry fails closed', t => {
  const bytes = ter(), z = zone();
  const firstMat = 24 + bytes.readUInt32LE(8);
  const pfs = archive({ 'cliff.ter': bytes, 'other.ter': bytes });
  for (const zon of [undefined, z.subarray(0, -1), edit(z, 0, 0), edit(z, 12, 0xffffffff),
    edit(z, 28 + z.readUInt32LE(8) + 4, 0xffffffff), edit(z, 28 + z.readUInt32LE(8) + 8 + 36, 0xffffffff)]) {
    assert.equal(readEqgGeometry(pfs, 'zone', zon), null);
  }
  for (const data of [
    bytes.subarray(0, -1), edit(bytes, 0, 0), edit(bytes, 4, 9), edit(bytes, 8, 0xffffffff),
    edit(bytes, 12, 32769), edit(bytes, 16, 1_000_001), edit(bytes, 20, 1_000_001),
    edit(bytes, firstMat + 4, 0xffffffff), edit(bytes, firstMat + 12, 0xffffffff),
    ter({ faces: [[0, 1, 4, 0]] }), ter({ faces: [[0, 1, 2, 1]] }), ter({ faces: [[0, 1, 2, -1]] }),
    ...[NaN, Infinity, 65536].map(z => ter({ points: [[0, 0, z], [1, 0, 0], [0, 1, 0]], faces: [[0, 1, 2, 0]] })),
  ]) {
    assert.equal(readEqgGeometry(archive({ 'a.ter': data }), 'a'), null);
  }
  pfs.filesUncompressedSize.set('cliff.ter', 100 * 1024 * 1024);
  const reads = t.mock.method(pfs, 'getFile');
  assert.equal(readEqgGeometry(pfs, 'zone', z), null);
  assert.equal(reads.mock.callCount(), 0);
});

test('invalid tiled counts, masks, heights, cutouts and placement records never yield a partial map', () => {
  const bytes = dat(tile({ mask: [0, 255, 0, 0], placements: true }));
  for (const data of [
    bytes.subarray(0, -1), edit(bytes, 12 + str('ground.dds').length, 0xffffffff),
    edit(bytes, bytes.indexOf(str('PATH')) + str('PATH').length, 0xffffffff),
    edit(bytes, bytes.indexOf(str('tree')) - 4, 0xffffffff), Buffer.alloc(1000, 255),
    dat(tile({ flags: [1, 1, 1, 1] })), dat(tile({ lat: 65536 })),
    dat(tile({ heights: [NaN, 0, 0, 0, 0, 0, 0, 0, 0] })),
  ]) {
    assert.equal(readEqgGeometry(archive({ 'a.zon': header, 'a.dat': data }), 'a'), null);
  }
  for (const suffix of ['*QUADSPERTILE 0', '*QUADSPERTILE 100000', '*UNITSPERVERT NaN', '*VERSION 5']) {
    assert.equal(readEqgGeometry(archive({ 'a.dat': bytes }), 'a', join(header, Buffer.from(suffix))), null);
  }
  assert.equal(readEqgGeometry(archive({ 'a.zon': header, 'a_switches.dat': bytes }), 'a'), null);
});

const floor = [[0, 0, 1], [20, 0, 1], [0, 10, 1]];
function mod(options = {}) {
  const mesh = ter({ materials: [['planks', '']], points: floor, faces: [[0, 1, 2, 0]], ...options });
  return join(Buffer.from('EQGM'), mesh.subarray(4, 24), uint(0), mesh.subarray(24));
}

function placed(objects, version = 2, terrain = 'cliff.ter') {
  const records = [...objects, [terrain, 1000, 2000, 3000, Math.PI]];
  const names = [...new Set(records.map(([name]) => name))];
  const strings = names.map(str), table = join(...strings);
  let offset = 0;
  const offsets = strings.map(b => {
    const start = offset; offset += b.length; return start;
  });
  return join(Buffer.from('EQGZ'), uint(version, table.length, names.length, records.length, 1, 1),
    table, uint(...offsets), ...records.map(([name, x = 0, y = 0, z = 0, h = 0, p = 0, r = 0, s = 1]) =>
      join(uint(names.indexOf(name), 0), float(x, y, z, h, p, r, s), version === 1 ? uint() : uint(2, 4, 7))),
    Buffer.alloc(72));
}

test('optional internal and external placements rotate and scale shared MOD floors, leaving the TER intact', t => {
  for (const version of [1, 2]) {
    const zon = placed([['OBJ_Hall', 100, 200, 5, Math.PI / 2, 0, 0, 2], ['obj_hall.mod', -30, -50, 7]], version);
    const base = ter({ materials: [['road', ''], ['roof', '']], faces: [[0, 1, 2, 1], [0, 1, 2, 0]] });
    const pfs = archive({ 'cliff.ter': base, 'other.ter': uint(0), 'obj_hall.mod': mod({ version: version + 1 }),
      ...(version === 1 ? { 'alias.zon': zon } : {}) });
    const reads = t.mock.method(pfs, 'getFile');
    const external = version === 1 ? null : join(uint(0), zon).subarray(4);
    const original = readEqgGeometry(pfs, 'test', external);
    assert.ok(!reads.mock.calls.some(c => c.arguments[0].endsWith('.mod')));
    const g = readEqgGeometry(pfs, 'test', external, true);
    assert.deepEqual(g.base, original);
    assert.equal(g.deckBounds, undefined);
    assert.deepEqual(g.groups.map(m => m.name), ['road', 'planks', 'planks', 'roof']);
    assert.deepEqual(g.bounds, { minX: -50, maxX: 240, minY: -30, maxY: 100 });
    assert.deepEqual(triangle(g, g.groups[1]), [[200, 100, 7], [200, 80, 7], [240, 100, 7]]);
    assert.equal(g.groups[1].indices, g.groups[2].indices);
    assert.notEqual(g.groups[1].points, g.groups[2].points);
    assert.equal(reads.mock.calls.filter(c => c.arguments[0] === 'obj_hall.mod').length, 1);
    const raster = rasterizeGeometry(g);
    assert.equal(terrainElevation(raster, 210, 95), 7);
    assert.equal(terrainElevation(raster, -48, -25), 8);
  }
});

test('a bad optional header cannot select an unrelated model or displace a single valid TER', t => {
  const a = archive({ 'cliff.ter': ter(), 'obj_hall.mod': mod() });
  const reads = t.mock.method(a, 'getFile');
  const z = placed([['obj_hall.mod']]), first = 28 + z.readUInt32LE(8) + 8;
  const original = readEqgGeometry(a, 'test');
  for (const bad of [null, z.subarray(0, -1), join(z, uint(0)), edit(z, first + 36, 0xffffffff),
    edit(z, first + 4, 0xffffffff), placed([['obj_hall.mod']], 2, 'other.ter')]) {
    assert.deepEqual(readEqgGeometry(a, 'test', bad, true), original);
  }
  assert.ok(reads.mock.calls.every(c => c.arguments[0] === 'cliff.ter'));
  assert.equal(readEqgGeometry(a, 'test', z.subarray(0, -1)), null);
  assert.equal(readEqgGeometry(a, 'test', header, true), null);
  a.setFile('second.ter', ter());
  assert.equal(readEqgGeometry(a, 'test', z.subarray(0, -1), true), null);
});

test('skip malformed, dynamic, tilted, decorative and distant scenery independently of valid walkable faces', t => {
  const bad = [ter(), edit(mod(), 24, 1), mod().subarray(0, -1), edit(mod(), 16, 0xffffffff),
    mod({ points: [...floor, [0, 0, NaN]] }), mod({ faces: [[0, 1, 4, 0]] }),
    mod({ points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]] }),
    mod({ points: [[0, 0, 0], [4100, 0, 0], [0, 1, 0]] })];
  const files = Object.fromEntries(bad.map((bytes, i) => [`obj_floor${i}.mod`, bytes]));
  const wall = mod({ points   : [...floor, [0, 10, 40]], materials: [['wood', ''], ['water', ''], ['lava', ''], ['roof', '']],
    faces    : [[0, 2, 1, 0], [0, 1, 3, 0], [0, 1, 2, 0], [0, 1, 2, 1], [0, 1, 2, 2], [0, 1, 2, 3]] });
  const skip = [['obj_room_lod.mod'], ['obj_../room.mod'], ['obj_hall.mod', NaN], ['obj_hall.mod', 0, 0, 0, Infinity],
    ['obj_hall.mod', 0, 0, 0, 0, 0.1], ['obj_hall.mod', 0, 0, 0, 0, 0, 0, -1], ['obj_hall.mod', 0, 0, 0, 0, 0, 0, 9]];
  const a = archive({ 'cliff.ter': ter(), ...files, 'obj_room.mod': wall,
    ...Object.fromEntries(skip.map(([file]) => [file, mod()])) });
  const reads = t.mock.method(a, 'getFile');
  const z = placed([...skip, ...Object.keys(files).map(file => [file]), ['obj_room.mod', 65530], ['obj_room.mod']]);
  const g = readEqgGeometry(a, 'zone', z, true);
  assert.deepEqual(g.groups.map(m => m.name), ['dirt_path', 'wood']);
  assert.deepEqual([...g.groups[1].indices], [0, 2, 1]);
  assert.deepEqual(reads.mock.calls.map(c => c.arguments[0]), ['cliff.ter', ...Object.keys(files), 'obj_room.mod']);
});

test('only transformed main decks set ship bounds, even when the water is much wider', () => {
  const ocean = ter({ points: [[0, 0, 0], [5000, 0, 0], [0, 5000, 0]], faces: [[0, 1, 2, 0]], materials: [['water', '']] });
  const a = archive({ 'cliff.ter': ocean, 'obj_mer_deck_main.mod': mod(), 'obj_deck_mainu.mod': mod(), 'obj_deck_scnd.mod': mod() });
  const z = placed([['obj_mer_deck_main.mod', -40, -80], ['obj_deck_mainu.mod', 30, 5], ['obj_deck_scnd.mod', 800, 700]]);
  for (const zone of ['shipmvm', 'shipmvu', 'shipmvp', 'shipuvu', 'shippvu']) {
    const g = readEqgGeometry(a, zone, z, true);
    assert.deepEqual(g.deckBounds, { minX: -80, maxX: 15, minY: -40, maxY: 50 });
    assert.equal(g.groups.length, 3);
    assert.equal(g.bounds.maxY, 5000);
  }
  assert.equal(readEqgGeometry(a, 'shipworkshop', z, true).deckBounds, undefined);
});

test('a verified background plane disappears only once a floor is available and remains in the fallback', () => {
  const plane = ter({ points   : [[0, 0, -300.736], [100, 0, -300.736], [0, 100, -300.736], [100, 100, -300.736]],
    materials: [['bfs_archroofA_c', '']], faces    : [[0, 1, 2, 0], [2, 1, 3, 0]] });
  const a = archive({ 'cliff.ter': plane, 'obj_floor.mod': mod() });
  const z = placed([['obj_floor.mod']]);
  const g = readEqgGeometry(a, 'chapterhouse', z, true);
  assert.deepEqual(g.groups.map(m => m.name), ['planks']);
  assert.equal(g.bounds.maxY, 20);
  assert.equal(g.base.bounds.maxY, 100);
  assert.equal(readEqgGeometry(a, 'unrelated', z, true).groups.at(-1).name, 'roof');
  a.deleteFile('obj_floor.mod');
  assert.deepEqual(readEqgGeometry(a, 'chapterhouse', z, true), g.base);
});

test('MOD budgets count failed inflations once per file, prioritizing rooms and skipping oversized or repeated props', () => {
  const rooms = Array.from({ length: 200 }, (_, i) => [`obj_room${i}.mod`]);
  const props = [['obj_rock.mod'], ['obj_hall.mod'], ...Array(65).fill(['obj_step.mod'])];
  const z = placed([...props, ...rooms, ...rooms]);
  for (const [size, limit] of [[512 * 1024, 32], [32768, 192]]) {
    const a = archive({ 'cliff.ter': ter() });
    for (const [file] of [...props, ...rooms]) {
      a.filesUncompressedSize.set(file, size);
    }
    a.filesUncompressedSize.set('obj_hall.mod', 512 * 1024 + 1);
    const original = readEqgGeometry(a, 'test'), get = a.getFile.bind(a), reads = [];
    a.getFile = file => {
      if (file.endsWith('.ter')) {
        return get(file);
      }
      reads.push(file);
      throw new Error('Malformed block');
    };
    assert.deepEqual(readEqgGeometry(a, 'test', z, true), original);
    assert.deepEqual(reads, rooms.slice(0, limit).flat());
  }
});

test('expansion is bounded independently by instances, vertices, triangles and groups', () => {
  const files = Array.from({ length: 7 }, (_, i) => `obj_floor${i}.mod`);
  const objects = files.flatMap(file => Array(64).fill([file]));
  const materials = Array(20).fill(['floor', '']);
  for (const [mesh, instances, groups] of [
    [mod(), 384, 384],
    [mod({ points: [...floor, ...Array(7497).fill(floor[0])] }), 60, 60],
    [mod({ faces: Array(1600).fill([0, 1, 2, 0]) }), 50, 50],
    [mod({ materials, faces: materials.map((_, i) => [0, 1, 2, i]) }), 60, 1200],
  ]) {
    const names = instances === 384 ? files : files.slice(0, 1);
    const a = archive({ 'cliff.ter': ter(), ...Object.fromEntries(names.map(name => [name, mesh])) });
    const g = readEqgGeometry(a, 'test', placed(objects), true);
    assert.equal(new Set(g.groups.slice(1).map(group => group.points)).size, instances);
    assert.equal(g.groups.length - 1, groups);
  }
});
