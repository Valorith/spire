/* global globalThis */
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';
import { loadTerrain, terrainElevation } from '../src/components/spire/atlas/terrain.js';
import { classifyMaterial, rasterizeGeometry, rasterizeTerrain } from '../src/components/spire/atlas/terrain-raster.js';
import { extractSurveyPaths } from '../src/components/spire/atlas/road-field.js';
import { mapStyle } from '../src/components/spire/atlas/map-style.js';
import { readTerrainGeometry } from '../src/components/spire/atlas/terrain-glb.js';
import { isBoundaryMesh, isPassThroughMesh, isWaterMaterial } from '../src/viewer/helpers/zoneSurfaces.js';

const rectangle = (name, z, left = 0, right = 20) => ({
  name, points : [[left, 0, z], [right, 0, z], [right, 10, z], [left, 10, z]],
  indices: [0, 1, 2, 0, 2, 3],
});

// Hand-built test geometry in EQ coordinates. Give POSITION an offset in
// an interleaved vertex, as in the local zone cache, and pad each chunk.
function glb(groups, { tiled = false, edit } = {}) {
  const root = { name: 'zone-test', children: [], ...(tiled
    ? { rotation: [0, -Math.SQRT1_2, 0, Math.SQRT1_2] } : { scale: [-1, 1, 1] }) };
  const json = {
    asset      : { version: '2.0' }, scenes     : [{ nodes: [0] }], nodes      : [root],
    meshes     : [], materials  : [], accessors  : [], bufferViews: [], buffers    : [{ byteLength: 0 }],
  };
  const chunks = [];
  function add(array, accessor, byteStride) {
    const view = { buffer: 0, byteOffset: json.buffers[0].byteLength, byteLength: array.byteLength, byteStride };
    const padding = (4 - array.byteLength % 4) % 4;
    chunks.push(Buffer.from(array.buffer), Buffer.alloc(padding));
    json.buffers[0].byteLength += array.byteLength + padding;
    return json.accessors.push({ ...accessor, bufferView: json.bufferViews.push(view) - 1 }) - 1;
  }
  for (const { name, points, indices, extras } of groups) {
    const positions = new Float32Array(points.length * 8);
    points.forEach(([x, y, z], i) => positions.set(tiled ? [x, z, y] : [y, z, x], i * 8 + 1));
    const POSITION = add(positions, { type: 'VEC3', componentType: 5126, byteOffset: 4, count: points.length }, 32);
    const refs = tiled ? new Uint32Array(indices).reverse() : new Uint16Array(indices);
    const index = add(refs, { type: 'SCALAR', componentType: tiled ? 5125 : 5123, count: refs.length });
    const material = json.materials.push({ name, extras }) - 1;
    const mesh = json.meshes.push({ primitives: [{ material, indices: index, attributes: { POSITION } }] }) - 1;
    root.children.push(json.nodes.push({ mesh }) - 1);
  }
  edit?.(json);
  const text = Buffer.from(JSON.stringify(json)), bin = Buffer.concat(chunks);
  const size = Math.ceil(text.length / 4) * 4;
  const header = new Uint32Array([0x46546c67, 2, 28 + size + bin.length, size, 0x4e4f534a]);
  const binary = new Uint32Array([bin.length, 0x004e4942]);
  return Uint8Array.from(Buffer.concat([Buffer.from(header.buffer), text,
    Buffer.alloc(size - text.length, 32), Buffer.from(binary.buffer), bin])).buffer;
}

test('a sloped, asymmetric zone has west at left and north at top in both Sage export layouts', () => {
  const ramp = { name: 'grass', points: [[30, 45, 30], [10, 45, 10], [30, 5, 30]], indices: [0, 1, 2] };
  for (const tiled of [false, true]) {
    const r = rasterizeTerrain(glb([ramp], { tiled }));
    assert.deepEqual(r.bounds, { minX: 10, maxX: 30, minY: 5, maxY: 45 });
    assert.equal(r.pixels[3], 255);
    assert.equal(r.pixels.at(-1), 0);
    assert.ok(Math.abs(terrainElevation(r, 16, 43) - 16) < 0.2);
    assert.ok(Math.abs(terrainElevation(r, 30, 45) - 30) < 0.2);
    for (const [x, y] of [[12, 10], [0, 30], [20, 46], [Infinity, 35], [25, NaN]]) {
      assert.equal(terrainElevation(r, x, y), null);
    }
  }
});

test('a roof retains its colour above a bridge but the height hint stays on the bridge', () => {
  const terrain = rasterizeTerrain(glb([
    rectangle('roof', 70, 14, 20), rectangle('wood', 13, 14, 20),
    { ...rectangle('sheet', 9, 0, 6), extras: { passThrough: true, spireWaterEffect: true } },
    { ...rectangle('sky', 100, -800, 800), extras: { boundary: true } },
    { ...rectangle('effect', 200), extras: { passThrough: true } },
    { ...rectangle('ceiling', 50), indices: [2, 1, 0, 3, 2, 0] },
    rectangle('grass', -2),
  ]));
  assert.deepEqual(terrain.bounds, { minX: 0, maxX: 20, minY: 0, maxY: 10 });
  assert.equal(terrainElevation(terrain, 17, 5), 13);
  assert.equal(terrainElevation(terrain, 10, 5), -2);
  assert.equal(terrainElevation(terrain, 3, 5), 9);
  const { pixels, width } = terrain;
  const rgb = col => pixels.slice(col * 4, col * 4 + 3);
  assert.ok(rgb(0)[0] > rgb(0)[1]); // warm roof
  assert.ok(rgb(width / 2)[1] > rgb(width / 2)[0]); // grass
  assert.ok(rgb(width - 1)[2] > rgb(width - 1)[0]); // water
  for (let i = 3; i < pixels.length; i += 4) {
    assert.equal(pixels[i], 255);
  }
});

test('northwest light distinguishes opposite slopes with the same material', () => {
  const brightness = sign => {
    const ramp = rectangle('rock', 0);
    for (const point of ramp.points) {
      point[2] = point[0] * sign;
    }
    const { pixels, width, height } = rasterizeTerrain(glb([ramp]));
    return pixels[(Math.floor(height / 2) * width + Math.floor(width / 2)) * 4];
  };
  assert.ok(brightness(-1) - brightness(1) > 30);
});

test('the grid and triangle overdraw have independent bounds', () => {
  const wide = rasterizeTerrain(glb([rectangle('sand', 1, -30000, 30000)]));
  assert.equal(wide.width, 2048);
  assert.equal(wide.height, 1);
  const repeated = rectangle('dirt', 1, 0, 100);
  repeated.indices = Array(4000).fill(repeated.indices).flat();
  assert.equal(rasterizeTerrain(glb([repeated])), null);
});

test('unsupported transforms, compression and malformed geometry are cache misses in the worker', async t => {
  let response;
  globalThis.self = { postMessage(value) {
    response = value;
  } };
  t.after(() => {
    delete globalThis.self;
  });
  await import('../src/components/spire/atlas/terrain-worker.js');
  const floor = rectangle('stone', 42);
  const run = async bytes => {
    response = undefined;
    await globalThis.self.onmessage({ data: { bytes } });
    return response;
  };
  const good = await run(glb([floor]));
  assert.equal(good.pixels.length, good.width * good.height * 4);
  assert.equal(terrainElevation(good, 5, 5), 42);
  for (const edit of [
    g => {
      g.nodes[0].scale = [1, 1, 1];
    },
    g => {
      g.nodes[1].translation = [12, 4, 3];
    },
    g => {
      g.buffers[0].uri = 'outside.bin';
    },
    g => {
      g.meshes[0].primitives[0].extensions = { KHR_draco_mesh_compression: {} };
    },
    g => {
      g.accessors[0].count = 1e10;
    },
    g => {
      g.bufferViews[0].byteStride = 8;
    },
    g => {
      g.bufferViews[1].byteLength = 1;
    },
    g => {
      g.accessors[1].byteOffset = -4;
    },
  ]) {
    assert.equal(await run(glb([floor], { edit })), null);
  }
  assert.equal(await run(glb([floor]).slice(0, -4)), null);
  assert.equal(await run(glb([{ ...floor, indices: [0, 1, 5] }])), null);
  assert.equal(await run(glb([rectangle('grass', NaN)])), null);
  assert.equal(await run(new ArrayBuffer(32)), null);
});

function workers(t) {
  const jobs = [];
  globalThis.document = { baseURI: 'https://example.test/sage' };
  t.after(() => {
    delete globalThis.document;
  });
  globalThis.Worker = class {
    constructor(url, options) {
      this.url = url;
      this.options = options;
      this.terminated = 0;
      jobs.push(this);
    }
    postMessage(data, transfer) {
      this.message = { ...data, transfer };
    }
    terminate() {
      this.terminated++;
    }
  };
  t.after(() => {
    delete globalThis.Worker;
  });
  return jobs;
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('terrain requests roads for its decoded bounds and keeps rendering after a survey miss', async t => {
  const jobs = workers(t);
  const cached = glb([rectangle('grass', 3)]);
  const bounds = { minX: 4, maxX: 100, minY: -40, maxY: 120 };
  const paths = { coords: new Float32Array(16), indices: new Uint32Array(4) };
  for (const result of [paths, null, new Error('unavailable')]) {
    let requested;
    const pending = loadTerrain('northkarana', {}, undefined, cached, async extent => {
      requested = extent;
      if (result instanceof Error) throw result;
      return result;
    });
    await flush();
    const job = jobs.at(-1);
    assert.ok(job.message.requestPaths);
    assert.equal(requested, undefined);
    await job.onmessage({ data: { readPaths: bounds } });
    assert.equal(requested, bounds);
    assert.equal(job.message.paths, result === paths ? paths : null);
    assert.deepEqual(job.message.transfer, result === paths ? [paths.coords.buffer, paths.indices.buffer] : []);
    assert.equal(job.terminated, 0);
    job.onerror();
    assert.equal(await pending, null);
  }
});

test('a stalled survey falls back to native roads without expiring the terrain worker', async t => {
  const jobs = workers(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cached = glb([rectangle('grass', 3)]);
  let release;
  const pending = loadTerrain('northkarana', {}, undefined, cached, () => new Promise(resolve => { release = resolve; }));
  await flush();
  const [job] = jobs;
  const lookup = job.onmessage({ data: { readPaths: { minX: 0, minY: 0, maxX: 20, maxY: 20 } } });
  t.mock.timers.tick(8001);
  await lookup;
  assert.equal(job.terminated, 0);
  assert.equal(job.message.paths, null);
  release({ coords: new Float32Array(16), indices: new Uint32Array(4) });
  await flush();
  assert.equal(job.message.paths, null);
  t.mock.timers.tick(8001);
  assert.equal(await pending, null);
  assert.equal(job.terminated, 1);
});

test('the Sage adapter reads an existing alias without creating directories or detaching adjacent bytes', async t => {
  const jobs = workers(t), reads = [];
  globalThis.window = {};
  t.after(() => {
    delete globalThis.window;
  });
  const { SageFileSystemDirectoryHandle } = await import('../sage/lib/util/fileSystem.js');
  const asset = glb([rectangle('grass', 12)]);
  const bytes = new Uint8Array(asset.byteLength + 6);
  bytes.set(new Uint8Array(asset), 3);
  const client = new SageFileSystemDirectoryHandle('client', {
    async readDir(path) {
      reads.push(path);
      const name = { client: 'eqsage', 'client/eqsage': 'zones', 'client/eqsage/zones': 'alias.glb' }[path];
      return [{ name, path: `${path}/${name}`, isDirectory: !name.includes('.'), isFile: name.includes('.') }];
    },
    async readFile(path) {
      reads.push(path);
      return bytes.subarray(3, -3);
    },
    async createIfNotExist() {
      reads.push('unexpected create');
    },
  });
  const pending = loadTerrain({ file_name: ' Alias.EQG ', short_name: 'zone' }, client);
  await flush();
  assert.deepEqual(reads, ['client', 'client/eqsage', 'client/eqsage/zones', 'client/eqsage/zones/alias.glb']);
  assert.equal(jobs.length, 1);
  const [job] = jobs;
  assert.equal(job.options.type, 'module');
  assert.ok(job.url.pathname.endsWith('/terrain-worker.js'));
  assert.deepEqual(job.message.bytes, asset);
  assert.equal(job.message.transfer[0], job.message.bytes);
  let drawn;
  const image = { getContext: () => ({ putImageData: data => {
    drawn = data;
  } }) };
  globalThis.document = { createElement: () => image };
  globalThis.ImageData = class {
    constructor(pixels) {
      this.data = pixels;
    }
  };
  t.after(() => {
    delete globalThis.document; delete globalThis.ImageData;
  });
  const result = rasterizeTerrain(asset);
  job.onmessage({ data: result });
  const ready = await pending;
  assert.equal(ready.image, image);
  assert.equal(drawn.data, result.pixels);
  assert.equal(ready.elevations, result.elevations);
  assert.equal(ready.pixels, undefined);
  assert.equal(job.terminated, 1);
  assert.equal(await loadTerrain({ short_name: 'missing' }, client), null);
  assert.equal(jobs.length, 1);
});

function nativeRoot(file, reads = []) {
  return {
    async getDirectoryHandle(name, options) {
      reads.push([name, options?.create]); return this;
    },
    async getFileHandle(name) {
      reads.push(name); return { getFile: async () => file };
    },
  };
}

test('only modular maps prefer native placements to a cached GLB and request a bounded external ZON', async t => {
  const jobs = workers(t), reads = [];
  const cached = glb([rectangle('stone', 2)]);
  const root = nativeRoot({ arrayBuffer: async () => new ArrayBuffer(64) }, reads);
  const regular = loadTerrain('befallen', root, undefined, cached);
  await flush();
  assert.deepEqual(reads, []);
  assert.equal(jobs[0].message.format, 'glb');
  jobs[0].onerror();
  await regular;
  const modular = loadTerrain({ short_name: 'chapterhouse' }, root, undefined, cached);
  await flush();
  assert.deepEqual(reads, ['chapterhouse.eqg']);
  assert.equal(jobs[1].message.structures, true);
  assert.equal(jobs[1].message.format, 'eqg');
  await jobs[1].onmessage({ data: { readZon: true } });
  assert.deepEqual(reads, ['chapterhouse.eqg', 'chapterhouse.zon']);
  assert.equal(jobs[1].message.zon.byteLength, 64);
  jobs[1].onmessage({ data: null });
  await modular;
  const missing = loadTerrain('shipmvm', nativeRoot({ size: 0 }), undefined, cached);
  await flush();
  assert.equal(jobs[2].message.format, 'glb');
  jobs[2].onerror();
  await missing;
});

test('enclosed zones cut away their exterior shell without hiding ordinary upper rooms', () => {
  const geometry = readTerrainGeometry(glb([rectangle('floor', 4), rectangle('stone', 126)]));
  const cut = rasterizeGeometry(geometry, null, 'oldblackburrow');
  const open = rasterizeGeometry(geometry, null, 'qeynos');
  assert.equal(terrainElevation(cut, 5, 5), 4);
  assert.equal(terrainElevation(open, 5, 5), 126);
  const alternate = readTerrainGeometry(glb([rectangle('floor', 150)]));
  assert.equal(terrainElevation(rasterizeGeometry(alternate, null, 'akheva'), 5, 5), 150);
});

test('a narrow ship survey fits the deck, clips distant sea triangles and keeps surrounding water', () => {
  const sea = rectangle('water', -8, -3200, 4000);
  sea.points.forEach(p => {
    p[1] = p[1] ? 2000 : -2400;
  });
  const geometry = readTerrainGeometry(glb([sea, rectangle('plank', 42)]));
  const deckBounds = { minX: 0, minY: 0, maxX: 20, maxY: 10 };
  const deck = rasterizeGeometry({ ...geometry, deckBounds });
  assert.equal(deck.deck, true);
  assert.equal(deck.width, 360);
  assert.equal(terrainElevation(deck, 5, 5), 42);
  assert.equal(terrainElevation(deck, -8, 5), -8);
  assert.equal(terrainElevation(deck, -600, 5), null);
});

test('an over-budget set of structural meshes falls back to the original floor', () => {
  const base = readTerrainGeometry(glb([rectangle('stone', 8)]));
  const complex = readTerrainGeometry(glb([rectangle('wood', 20)]));
  const groups = Array(11000).fill(complex.groups[0]);
  const result = rasterizeGeometry({ ...complex, groups, base });
  assert.equal(terrainElevation(result, 2, 5), 8);
});

test('unsafe paths, oversized files and requests cancelled during file lookup never start a worker', async t => {
  const jobs = workers(t), reads = [];
  const file = { size: 33 * 1024 * 1024, arrayBuffer: () => reads.push('unexpected read') };
  const root = nativeRoot(file, reads);
  assert.equal(await loadTerrain({ file_name: '../test', short_name: 'test/zone' }, root), null);
  assert.equal(await loadTerrain('test', root, AbortSignal.abort()), null);
  assert.deepEqual(reads, []);
  assert.equal(await loadTerrain('test', root), null);
  assert.deepEqual(reads, [['eqsage', false], ['zones', false], 'test.glb']);
  const request = new AbortController();
  let release;
  const delayed = { getDirectoryHandle: () => new Promise(resolve => {
    release = resolve;
  }) };
  const pending = loadTerrain('test', delayed, request.signal);
  request.abort();
  assert.equal(await pending, null);
  release(root);
  await flush();
  assert.equal(reads.length, 3);
  assert.equal(jobs.length, 0);
  assert.equal(getEventListeners(request.signal, 'abort').length, 0);
});

test('abort, worker errors and a time limit all release the worker and listener', async t => {
  const jobs = workers(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const root = nativeRoot({ arrayBuffer: async () => glb([rectangle('grass', 3)]) });
  for (const reason of ['abort', 'error', 'timeout']) {
    const request = new AbortController();
    const pending = loadTerrain({ short_name: 'test' }, root, request.signal);
    await flush();
    const job = jobs.at(-1);
    assert.equal(job.terminated, 0);
    if (reason === 'abort') {
      request.abort();
    }
    if (reason === 'error') {
      job.onerror();
    }
    if (reason === 'timeout') {
      t.mock.timers.tick(10000);
    }
    assert.equal(await pending, null);
    assert.equal(job.terminated, 1);
    assert.equal(getEventListeners(request.signal, 'abort').length, 0);
    let read = false;
    job.onmessage({ data: { get pixels() {
      read = true;
      return null;
    } } });
    assert.equal(read, false);
  }
});

test('classifyMaterial prevents dungeon green/ground mispaints, outdoor stone checkerboards and missed trails', () => {
  const stoneInk = classifyMaterial('stone');
  const rockInk = classifyMaterial('rock');
  const roadInk = classifyMaterial('road');
  const snowInk = classifyMaterial('snow');
  const forestInk = classifyMaterial('jungle');
  const grassInk = classifyMaterial('grass');
  const fallbackInk = classifyMaterial('opaque_unknown_tex');

  // Temple of Veeshan & dungeon colored stonework must remain architectural stone.
  for (const m of ['GreenDarkTile', 'GreenDarkBrikSm', 'GreenMarb', 'GreenStepside', 'LizGreenWal',
    'cob_floor_green', 'JPINEBRICK01', 'JPINEPIL02', 'Cywleav2', 'VTRAILTRIM01']) {
    assert.equal(classifyMaterial(m), stoneInk, m);
  }
  // Generic ground/field names must fall back to zone biome rather than lush green meadow.
  for (const m of ['DEEPGRND01', 'di_war_dryground', 'BONEFIELD01A', 'dragoncrypt_ground_c']) {
    assert.equal(classifyMaterial(m), fallbackInk, m);
  }
  // Natural outdoor boulder/canyon ground quads must classify as blendable rock, not floor tiles.
  for (const m of ['CAULSTONE', 'KSTONE', 'KSTONEISLE', 'NSTONE', 'CANWALL1', 'cave_ground01', 'lava_rock_ground01']) {
    assert.equal(classifyMaterial(m), rockInk, m);
  }
  // Outdoor woodland floors containing "floor" or zone prefixes stay forest floor.
  for (const m of ['JUNGFLOOR01', 'JUNGLEFLOOR', 'JPINEBASE2D']) {
    assert.equal(classifyMaterial(m), forestInk, m);
  }
  // Icy cobblestones stay frosty; classic & Kunark trails classify as road; grass-dirt stays grass.
  assert.equal(classifyMaterial('IceCobbl'), snowInk);
  for (const m of ['SPATH45', 'PQ2HHPATH', 'TR01A', 'TRANG01A', 'JPINETRAILDET01', 'hw_rd01_c']) {
    assert.equal(classifyMaterial(m), roadInk, m);
  }
  for (const m of ['XGRASSDIRT2', 'PGRASSDIRT', 'SFRG1', 'tranqbase01', 'airgrnd01']) {
    assert.equal(classifyMaterial(m), grassInk, m);
  }
  // Guard English words containing "ice" (pumice) and "snd" (prsndirt), river trenches (SGD/POG),
  // natural ruin/flatstone floors, dead grass, and Luclin/PoP base surfaces.
  assert.equal(classifyMaterial('di_crystal_rock_pumice01'), rockInk);
  assert.equal(classifyMaterial('arthicrex_flatstone01'), rockInk);
  assert.equal(classifyMaterial('umbralbase01'), rockInk);
  assert.equal(classifyMaterial('prsndirt01'), classifyMaterial('dirt'));
  assert.equal(classifyMaterial('droflr01'), classifyMaterial('dirt'));
  assert.equal(classifyMaterial('di_dead_grass01'), classifyMaterial('dirt'));
  assert.equal(classifyMaterial('scardes01'), classifyMaterial('sand'));
  assert.equal(classifyMaterial('TR01_01SGD'), fallbackInk);
  assert.equal(classifyMaterial('ruin_grnd01'), fallbackInk);
  assert.equal(classifyMaterial('keep1'), stoneInk);
  // Pass 1 catalog audit additions: forest floors, foliage, tunnels, mountains,
  // aqueducts, mechanical girders and wooden bridges.
  for (const m of ['ab_forestfloor_c', 'ab_dg_treeleaves', 'ground_leaves', 'upper_leaves_c']) {
    assert.equal(classifyMaterial(m), forestInk, m);
  }
  for (const m of ['NTUNN01', 'sp_tunn05', 'tunn07', 'DIZTUN03', 'xorbb_mountain_01_c']) {
    assert.equal(classifyMaterial(m), rockInk, m);
  }
  for (const m of ['aquaduc1', 'freetop1', 'pilon', 'girder01_c', 'pipe_base01_c', 'cr_up_mosaic']) {
    assert.equal(classifyMaterial(m), stoneInk, m);
  }
  assert.equal(classifyMaterial('bridges'), classifyMaterial('wood'));
});

test('dungeon rendering skips roofs, clips protruding unsupported liquids and preserves enclosed pits', () => {
  const box = (name, z, x0, x1, y0, y1) => ({
    name, points : [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]],
    indices: [0, 1, 2, 0, 2, 3],
  });
  // Build a synthetic dungeon: a solid stone ring (x=[0,40], y=[0,40]) enclosing a deep
  // interior water pit (x=[12,28], y=[12,28], no solid underneath) PLUS a leaking outer water
  // sheet extending to x=[40,80] with no solid floor underneath, plus an overhead roof.
  const ring = [
    box('stone', 10, 0, 12, 0, 40),
    box('stone', 10, 28, 40, 0, 40),
    box('stone', 10, 12, 28, 0, 12),
    box('stone', 10, 12, 28, 28, 40),
  ];
  const innerPit = box('water', 0, 10, 30, 10, 30);
  const outerLeak = box('water', 0, 38, 80, 10, 30);
  const roof = box('roof', 30, 0, 40, 0, 40);
  const geom = readTerrainGeometry(glb([...ring, innerPit, outerLeak, roof]));
  const dungeon = rasterizeGeometry(geom, null, 'testdung', null, { dungeon: true });
  // Roof must be skipped inside dungeons so stone floor elevation (10) stays visible.
  assert.equal(terrainElevation(dungeon, 6, 20), 10);
  // Enclosed deep interior water pit (no floor underneath, surrounded by walls) stays intact.
  assert.equal(terrainElevation(dungeon, 20, 20), 0);
  // Protruding liquid box leaking outside the dungeon walls into void is clipped.
  assert.equal(terrainElevation(dungeon, 65, 20), null);

  // Plane of Water skips the opaque top water sheet while preserving the solid reef beneath.
  const powGeom = readTerrainGeometry(glb([box('stone', 5, 0, 40, 0, 40), box('water', 50, 0, 40, 0, 40)]));
  const pow = rasterizeGeometry(powGeom, null, 'powater', null, mapStyle({ short_name: 'powater' }));
  assert.equal(terrainElevation(pow, 20, 20), 5);
});

test('GLB parser strips developer coord origin boxes while keeping visible textured M000 slots', () => {
  const bytes = glb([
    rectangle('Xgrasdir', 0, 0, 20),
    rectangle('coord', 5, 500, 520),
    rectangle('nurcoord', 5, -500, -480),
  ], {
    edit: json => {
      json.nodes[1].name = 'M0005_MDF';
    },
  });
  const geom = readTerrainGeometry(bytes);
  assert.deepEqual(geom.bounds, { minX: 0, maxX: 20, minY: 0, maxY: 10 });
  assert.deepEqual(geom.groups.map(g => g.name), ['Xgrasdir']);
});

test('3D landings accept textured WLD slots but exclude hidden materials and water', () => {
  const ground = {
    name: 'M0005_MDF',
    material: { name: 'Xgrasdir', albedoTexture: {}, metadata: { gltf: { extras: { eqShader: 0 } } } },
  };
  assert.equal(isBoundaryMesh(ground), false);
  assert.equal(isPassThroughMesh(ground), false);
  assert.equal(isBoundaryMesh({ name: ground.name }), true);
  assert.equal(isBoundaryMesh({ ...ground, name: 'stone-boundary' }), true);
  for (const override of [
    { name: 'M0000' }, { name: 'box-boundary' }, { name: 'COORDS01' }, { name: 'coor' },
    { albedoTexture: null }, { alpha: 0 },
    { metadata: { extras: { boundary: true } } },
    { metadata: { gltf: { extras: { invisible: true } } } },
    { metadata: { gltf: { extras: { eqShader: 7 } } } },
  ]) {
    assert.equal(isBoundaryMesh({ ...ground, material: { ...ground.material, ...override } }), true);
  }
  const water = { ...ground, name: 'M0004_MDF-passthrough', material: { name: 'w1', albedoTexture: {} } };
  assert.equal(isBoundaryMesh(water), false);
  assert.equal(isPassThroughMesh(water), true);
  assert.equal(isPassThroughMesh({ ...ground, material: { ...ground.material, name: 'snow-passthrough' } }), true);
  assert.equal(isBoundaryMesh({ material: { subMaterials: [ground.material, { name: 'M0002' }] } }), true);
});

test('Erudin animated water is an overlay while water walls and other animations remain solid', () => {
  const slot = (name, metadata) => ({ name: 'M0002_MDF', material: { name, metadata, albedoTexture: {} } });
  const extras = { eqShader: 0, frames: ['w1', 'w2', 'w3', 'w4'] };
  for (const metadata of [{ extras }, { gltf: { extras } }]) {
    const mesh = slot('W1', metadata);
    assert.equal(isBoundaryMesh(mesh), false);
    assert.equal(isPassThroughMesh(mesh), false);
    assert.equal(isWaterMaterial(mesh), true);
    for (const name of ['waterwalls1', 'torch', 'lava01', 'riverbank', 'stone']) {
      assert.equal(isWaterMaterial(slot(name, metadata)), false, name);
    }
  }
  assert.equal(isWaterMaterial(slot('W1', { extras: { frames: ['w1'] } })), false);
  assert.equal(isWaterMaterial(slot('pool', { extras: { spireWaterEffect: true } })), true);
  assert.equal(isWaterMaterial(slot('pool', { gltf: { extras: { spireWaterEffect: true } } })), true);
});

test('forest ground avoids overhead canopy quadrant 0 and uses seamless non-mirrored swatches', () => {
  // Build a synthetic 2x2 terrain swatch where quadrant 0 (canopy) is bright magenta
  // and quadrant 1 (meadow ground) is muted green. Forest ground must never pull magenta.
  const size = 128;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const p = (y * size + x) * 4;
      const q0 = x < size / 2 && y < size / 2;
      const q1 = x >= size / 2 && y < size / 2;
      data[p] = q0 ? 255 : q1 ? 110 : 90;
      data[p + 1] = q0 ? 0 : q1 ? 140 : 120;
      data[p + 2] = q0 ? 255 : q1 ? 80 : 130;
      data[p + 3] = 255;
    }
  }
  const swatch = { data, width: size, height: size };
  const forestMap = rasterizeTerrain(
    glb([rectangle('SGRASS', 0, 0, 100)]),
    swatch, 'gfaydark', swatch, mapStyle({ short_name: 'gfaydark' })
  );
  const center = (Math.floor(forestMap.height / 2) * forestMap.width + Math.floor(forestMap.width / 2)) * 4;
  // Green channel stays dominant over blue/red (never tainted by quadrant 0 magenta).
  assert.ok(forestMap.pixels[center + 1] > forestMap.pixels[center + 2] + 20);
  assert.ok(forestMap.pixels[center + 1] > forestMap.pixels[center]);
});

test('ice dungeons avoid pure-white blowout, dungeon water avoids raised stone rims, and diagonal roads bridge cleanly', () => {
  const size = 128;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 180; data[i + 1] = 190; data[i + 2] = 198; data[i + 3] = 255;
  }
  const swatch = { data, width: size, height: size };
  const box = (name, z, x0, x1, y0, y1) => ({
    name, points : [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]],
    indices: [0, 1, 2, 0, 2, 3],
  });

  // Ice dungeon snow stays cool glacier-slate instead of blowing out to pure white.
  const iceGeom = readTerrainGeometry(glb([box('snow', 0, 0, 80, 0, 80)]));
  const iceMap = rasterizeGeometry(iceGeom, swatch, 'velketor', swatch, mapStyle({ short_name: 'velketor' }));
  const ic = (Math.floor(iceMap.height / 2) * iceMap.width + Math.floor(iceMap.width / 2)) * 4;
  assert.ok(iceMap.pixels[ic] < 225 && iceMap.pixels[ic + 1] < 235, 'ice dungeon snow should not blow out');

  // Dungeon water touching void gets recessed dark shading, never a bright raised stone lip.
  const moatGeom = readTerrainGeometry(glb([
    box('stone', 10, 0, 40, 0, 80),
    box('water', 0, 0, 80, 20, 60),
  ]));
  const moat = rasterizeGeometry(moatGeom, swatch, 'karnor', swatch, mapStyle({ short_name: 'karnor' }));
  const waterMid = (Math.floor(moat.height / 2) * moat.width + Math.floor(moat.width * 0.7)) * 4;
  const waterEdge = (Math.floor(moat.height / 2) * moat.width + (moat.width - 2)) * 4;
  assert.ok(moat.pixels[waterEdge + 2] <= moat.pixels[waterMid + 2] + 15, 'dungeon moat edge should stay recessed');

  // Corner-touching diagonal S3D road quads bridge across the corner vertex cleanly.
  const diagRoad = readTerrainGeometry(glb([
    box('grass', 0, 0, 100, 0, 100),
    box('road', 1, 20, 50, 20, 50),
    box('road', 1, 50, 80, 50, 80),
  ]));
  const roadMap = rasterizeGeometry(diagRoad, swatch, 'commons', swatch, mapStyle({ short_name: 'commons' }));
  const corner = (Math.floor(roadMap.height / 2) * roadMap.width + Math.floor(roadMap.width / 2)) * 4;
  const meadow = (Math.floor(roadMap.height * 0.85) * roadMap.width + Math.floor(roadMap.width * 0.15)) * 4;
  // Diagonal road vertex picks up warm road pigment (higher red channel than surrounding meadow).
  assert.ok(roadMap.pixels[corner] > roadMap.pixels[meadow] + 12, 'diagonal road corner should bridge smoothly');

  // A trail reaching a wall or shoreline must keep its original end. Measure
  // the pigment just inside the last quad, away from the antialiased edge.
  for (const edge of ['stone', 'wood', 'water', 'void']) {
    const trail = readTerrainGeometry(glb([
      box('grass', 0, 0, 100, 50, 100),
      box('grass', 0, 0, 100, 0, 5),
      ...(edge === 'void' ? [] : [box(edge, 0, 0, 100, 5, 50)]),
      box('road', 1, 47, 53, 50, 90),
    ]));
    const { pixels, height, width } = rasterizeGeometry(trail, swatch, 'commons', swatch);
    const row = Math.floor(height * 0.48) * width;
    const red = x => pixels[(row + Math.floor(width * x)) * 4];
    assert.ok(red(0.5) > red(0.65) + 12, `road should reach the ${edge} boundary`);
  }

  // Classic/Kunark/Velious terrain material classification regressions:
  // Nedaria forest floor (JPC1*), Swamp/Firiona marsh grass (SWGD/SWGS),
  // Surefall grass-dirt (grasdrt1), Kerra basalt rock (Lava2), Kunark cave/cliff
  // rock (CVBASE/CVFL/TUWA/TUFL/CF02A), and Felwithe marble walls (citywl*).
  for (const mat of ['JPC1A', 'JPC1D', 'SWGD03A', 'SWGS01A']) {
    assert.equal(classifyMaterial(mat), classifyMaterial('forestfloor'), mat);
  }
  assert.equal(classifyMaterial('grasdrt1'), classifyMaterial('SGRASS'));
  for (const mat of ['Lava2', 'MAGLAVA01', 'YKLAVACLF02', 'CVBASE01A', 'CVFL01A', 'TUWA01A', 'TUFL01A', 'CF02A']) {
    assert.equal(classifyMaterial(mat), classifyMaterial('rock'), mat);
  }
  assert.equal(classifyMaterial('citywl01'), classifyMaterial('stone'));
});

test('survey-guided road extraction carves grassy crossroads islands, smooths trails, and skips off-road clutter', () => {
  const size = 128;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 150; data[i + 1] = 175; data[i + 2] = 110; data[i + 3] = 255;
  }
  const swatch = { data, width: size, height: size };
  const box = (name, z, x0, x1, y0, y1) => ({
    name, points : [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]],
    indices: [0, 1, 2, 0, 2, 3],
  });
  // Coarse S3D road block covering a crossroads over grass (200x200 -> 600x600px),
  // with surveyed road edges forming a ~15px loop around a grassy inner island
  // plus one distant off-road path segment.
  const geom = readTerrainGeometry(glb([
    box('PGRASS2', 0, 0, 200, 0, 200),
    box('PPATH-T', 1, 60, 140, 75, 125),
  ]));
  const loop = (pts, ink = 'path') => pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length];
    return { x1: p[0], y1: p[1], x2: q[0], y2: q[1], ink };
  });
  const survey = {
    lines: [
      ...loop([[64, 79], [136, 79], [136, 121], [64, 121]]),
      ...loop([[70, 85], [130, 85], [130, 115], [70, 115]]),
      { x1: 5, y1: 5, x2: 20, y2: 5, ink: 'path' }, // far off-road path
      { x1: 10, y1: 10, x2: 10, y2: 30, ink: 'wall' },
    ],
  };
  const surveyPaths = extractSurveyPaths(survey);
  assert.ok(surveyPaths && surveyPaths.indices.length === 9);

  const map = rasterizeGeometry(geom, swatch, 'northkarana', swatch, mapStyle({ short_name: 'northkarana' }), surveyPaths);
  assert.ok(map && map.paintedPaths && map.paintedPaths.length === 8, 'only on-road path segments should be painted');
  assert.ok(!map.paintedPaths.includes(8), 'distant off-road path segment must remain excluded');

  // Inside the carved crossroads island (x=100, y=100) the meadow stays green;
  // along the road corridor (x=100, y=82) the warm packed-earth road dominates.
  const pxAt = (x, y) => {
    const col = Math.floor((map.bounds.maxX - x) / (map.bounds.maxX - map.bounds.minX) * map.width);
    const row = Math.floor((map.bounds.maxY - y) / (map.bounds.maxY - map.bounds.minY) * map.height);
    const p = (row * map.width + col) * 4;
    return [map.pixels[p], map.pixels[p + 1], map.pixels[p + 2]];
  };
  const island = pxAt(100, 100);
  const road = pxAt(100, 82);
  assert.ok(island[1] > island[0], `carved grassy island should remain green, got ${island}`);
  assert.ok(road[0] > road[1] + 10, `survey road corridor should be warm ochre earth, got ${road}`);
});
