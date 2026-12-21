/* global globalThis */
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';
import { loadTerrain, terrainElevation } from '../src/components/spire/atlas/terrain.js';
import { rasterizeGeometry, rasterizeTerrain } from '../src/components/spire/atlas/terrain-raster.js';
import { readTerrainGeometry } from '../src/components/spire/atlas/terrain-glb.js';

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
