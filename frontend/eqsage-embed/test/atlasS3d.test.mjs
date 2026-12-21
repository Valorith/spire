import assert from 'node:assert/strict';
import test from 'node:test';
import { PFSArchive } from '../sage/lib/pfs/pfs.js';
import { readS3dGeometry } from '../src/components/spire/atlas/terrain-s3d.js';

const triangle = [[4, 4, -4], [4, -8, 8], [-12, 4, 4]];
const solid = [0, 0, 1, 2], pass = [0x10, 0, 1, 2];

// Small hand-built WLDs. Use the actual fragment links and include unused
// vertex colors, vertex pieces and trailing records to exercise the offsets.
function wld({ modern = false, materials = [{ bitmap: 'ForestPath' }], meshes = [{}], edit } = {}) {
  const strings = [0], fragments = [];
  function fragment(type, name, length) {
    const raw = Buffer.alloc(8 + length), data = raw.subarray(8);
    raw.writeUInt32LE(length);
    raw.writeUInt32LE(type, 4);
    if (name) {
      data.writeInt32LE(-strings.length);
      strings.push(...Buffer.from(name), 0);
    }
    const id = fragments.push(raw);
    return { id, data };
  }
  const ids = materials.map(({ bitmap, key, shader = 1, animated = false }, i) => {
    let link = 0;
    if (bitmap) {
      const first = fragment(0x03, bitmap, 16);
      const info = fragment(0x04, '', animated ? 28 : 16);
      info.data.writeUInt32LE(animated ? 0x38 : 0x10, 4);
      info.data.writeUInt32LE(animated ? 2 : 1, 8);
      info.data.writeUInt32LE(first.id, animated ? 20 : 12);
      if (animated) {
        info.data.writeUInt32LE(200, 16);
        info.data.writeUInt32LE(fragment(0x03, 'frame2', 16).id, 24);
      }
      const ref = fragment(0x05, '', 12);
      ref.data.writeUInt32LE(info.id, 4);
      link = ref.id;
    }
    const material = fragment(0x30, key ?? `MAT${i}_MDF`, 36);
    material.data.writeUInt32LE(0x80000000 + shader, 8);
    material.data.writeUInt32LE(link, 24);
    return material.id;
  });
  const list = fragment(0x31, 'LEVEL_MP', 12 + ids.length * 4);
  list.data.writeUInt32LE(ids.length, 8);
  ids.forEach((id, i) => list.data.writeUInt32LE(id, 12 + 4 * i));
  const layout = {};
  for (const { points = triangle, slots = materials.map((_, i) => i), normal = 64, uv = 0 } of meshes) {
    const runs = slots.map(slot => materials[slot].faces ?? [solid]);
    const faces = runs.flat(), n = points.length, uvBytes = modern ? 8 : 4;
    const polygons = 96 + n * (6 + uvBytes + 3 + 4);
    const table = polygons + faces.length * 8 + 4;
    const { data: mesh } = fragment(0x36, 'LEVEL_DMSPRITEDEF', table + slots.length * 4 + 16);
    mesh.writeUInt32LE(list.id, 8);
    [40.5, -10.5, 5].forEach((v, i) => mesh.writeFloatLE(v, 24 + i * 4));
    [n, n, n, n, faces.length, 1, slots.length, 1, 1, 2].forEach((v, i) => mesh.writeUInt16LE(v, 76 + i * 2));
    points.forEach((point, i) => {
      point.forEach((v, j) => mesh.writeInt16LE(v, 96 + i * 6 + j * 2));
      const tex = 96 + n * 6 + i * uvBytes;
      if (modern) {
        mesh.writeFloatLE(uv / 256, tex);
      } else {
        mesh.writeInt16LE(uv, tex);
      }
      mesh.writeInt8(normal, 96 + n * (6 + uvBytes) + i * 3 + 2);
    });
    faces.forEach((face, i) => face.forEach((v, j) => mesh.writeUInt16LE(v, polygons + i * 8 + j * 2)));
    slots.forEach((slot, i) => {
      mesh.writeUInt16LE(runs[i].length, table + 4 * i);
      mesh.writeUInt16LE(slot, table + 4 * i + 2);
    });
    Object.assign(layout, { mesh, polygons, table });
  }
  const header = Buffer.alloc(28);
  header.writeUInt32LE(0x54503d02);
  header.writeUInt32LE(modern ? 0x1000c800 : 0x15500, 4);
  header.writeUInt32LE(fragments.length, 8);
  header.writeUInt32LE(1, 12);
  header.writeUInt32LE(strings.length, 20);
  edit?.({ header, fragments, list: list.data, ...layout });
  const key = [0x95, 0x3a, 0xc5, 0x2a, 0x95, 0x7a, 0x95, 0x6a];
  const hash = Buffer.from(strings.map((byte, i) => byte ^ key[i % 8]));
  return Buffer.concat([header, hash, ...fragments, Buffer.alloc(4, 0xff)]);
}

function read(bytes) {
  return readS3dGeometry({
    filesUncompressedSize: new Map([['test.wld', bytes.length]]),
    getFile              : () => bytes,
  }, 'test');
}

test('both WLD versions produce Sage coordinates, signed offsets and upward winding', () => {
  for (const modern of [false, true]) {
    const bytes = wld({ modern });
    const padded = Buffer.concat([Buffer.alloc(3), bytes, Buffer.alloc(5)]);
    assert.deepEqual(read(padded.subarray(3, -5)), {
      bounds: { minX: -12.5, maxX: -9.5, minY: 37.5, maxY: 41.5 },
      x     : 2,
      y     : 0,
      groups: [{
        name   : 'ForestPath',
        stride : 3,
        indices: new Uint16Array([0, 1, 2]),
        points : new Float32Array([41.5, 4, -9.5, 41.5, 7, -12.5, 37.5, 6, -9.5]),
      }],
    });
  }
});

test('only the requested zone WLD is inflated, including the original arena2 alias', () => {
  const archive = new PFSArchive();
  archive.setFile('arena.wld', wld());
  archive.setFile('objects.wld', wld());
  archive.setFile('forestpath.bmp', new Uint8Array([1]));
  const reads = [], get = archive.getFile.bind(archive);
  archive.getFile = file => {
    reads.push(file);
    return get(file);
  };
  assert.equal(readS3dGeometry(archive, 'arena2').groups[0].name, 'ForestPath');
  archive.setFile('arena2.wld', wld({ materials: [{ key: 'PINE_MDF' }] }));
  assert.equal(readS3dGeometry(archive, 'arena2').groups[0].name, 'pine');
  for (const name of ['other', '../arena', 'arena.wld', '', null]) {
    assert.equal(readS3dGeometry(archive, name), null);
  }
  assert.deepEqual(reads, ['arena.wld', 'arena2.wld']);
});

test('material runs retain visible terrain and liquids, drop effects and put roofs last', () => {
  const materials = [
    { bitmap: 'TownShingle' }, { bitmap: 'DirtRoad' }, { bitmap: 'W1', faces: [pass] },
    { bitmap: 'Agua1', animated: true, faces: [solid, pass] }, { bitmap: 'Magma', faces: [pass] },
    { bitmap: 'torch', animated: true, faces: [pass] }, { bitmap: 'fog', faces: [solid, pass] },
    { bitmap: 'M0007' }, { bitmap: 'box-boundary' }, { key: 'M0001_MDF' },
    { key: 'M0005_MDF', bitmap: 'Xgrasdir' },
    { bitmap: 'snow-passthrough' }, { bitmap: 'Pine' },
    ...[0, 3, 0x4b, 0x53, 0x0d, 0x0f, 0x10].map(shader => ({ shader, bitmap: 'sky', faces: [[0, 3, 1, 2]] })),
  ];
  const result = read(wld({ materials, meshes: [{ points: [...triangle, [30000, 30000, 30000]] }] }));
  assert.deepEqual(result.groups.map(g => g.name), ['DirtRoad', 'water', 'water', 'lava', 'Xgrasdir', 'Pine', 'roof']);
  assert.deepEqual([...result.groups[2].indices], [0, 1, 2, 0, 1, 2]);
  assert.deepEqual(result.bounds, { minX: -12.5, maxX: -9.5, minY: 37.5, maxY: 41.5 });
  assert.equal(read(wld({ materials: [{ shader: 0 }] })), null);
});

test('repeated material runs share normalized vertices and preserve normal and UV seams', () => {
  for (const modern of [false, true]) {
    const meshes = [{}, { normal: 127 }, { normal: -64 }, { uv: -2 }];
    const { groups } = read(wld({ modern, meshes }));
    assert.equal(groups.length, 1);
    assert.deepEqual([...groups[0].indices], [0, 1, 2, 0, 1, 2, 3, 4, 5, 6, 7, 8]);
  }
});

test('large materials split between runs in original primitive order', () => {
  const points = Array.from({ length: 6669 }, (_, i) => [i, i % 3, 0]);
  const faces = Array.from({ length: points.length / 3 }, (_, i) => [0, 3 * i, 3 * i + 1, 3 * i + 2]);
  const materials = [{ bitmap: 'grass', faces }, { bitmap: 'rock' }];
  const { groups } = read(wld({ materials, meshes: [{ points, slots: [0, 1, 0] }] }));
  assert.deepEqual(groups.map(g => [g.name, g.indices.at(-1)]), [['grass', 6668], ['rock', 2], ['grass', 6668]]);
});

test('invalid sizes, fragment references, mesh counts and coordinates are clean misses', () => {
  let inflated = false;
  const archive = {
    filesUncompressedSize: new Map([['test.wld', 32 * 1024 * 1024 + 1]]),
    getFile() {
      inflated = true;
      throw new Error('bad archive');
    },
  };
  assert.equal(readS3dGeometry(archive, 'test'), null);
  assert.equal(inflated, false);
  archive.filesUncompressedSize.set('test.wld', 100);
  assert.equal(readS3dGeometry(archive, 'test'), null);
  assert.equal(inflated, true);
  assert.equal(read(wld().subarray(0, -5)), null);
  for (const edit of [
    ({ header }) => header.writeUInt32LE(0),
    ({ header }) => header.writeUInt32LE(123, 4),
    ({ header }) => header.writeUInt32LE(0xffffffff, 8),
    ({ header }) => header.writeUInt32LE(0, 12),
    ({ header }) => header.writeUInt32LE(0xffffffff, 20),
    ({ fragments }) => fragments[0].writeUInt32LE(0xffffffff),
    ({ fragments }) => fragments[0].writeInt32LE(-100000, 8),
    ({ fragments }) => fragments[1].writeUInt32LE(0xffffffff, 16),
    ({ list }) => list.writeUInt32LE(1, 12),
    ({ mesh }) => mesh.writeUInt32LE(0, 8),
    ({ mesh }) => mesh.writeFloatLE(NaN, 24),
    ({ mesh }) => mesh.writeFloatLE(100000, 32),
    ({ mesh }) => mesh.writeUInt16LE(65535, 78),
    ({ mesh }) => mesh.writeUInt16LE(33, 94),
    ({ mesh, polygons }) => mesh.writeUInt16LE(3, polygons + 2),
    ({ mesh, table }) => mesh.writeUInt16LE(2, table),
    ({ mesh, table }) => mesh.writeUInt16LE(1, table + 2),
  ]) {
    assert.equal(read(wld({ edit })), null, String(edit));
  }
});
