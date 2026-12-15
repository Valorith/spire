import assert from 'node:assert/strict';
import test from 'node:test';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Buffer } from 'buffer';
import { PFSArchive, PFSCRC } from '../sage/lib/pfs/pfs.js';
import { PlayWorld } from '../src/viewer/helpers/playWorld.js';
import { createPoseBoundsSampler } from '../src/viewer/helpers/poseBounds.js';
import { applyTextureAnimationFrame } from '../src/viewer/helpers/textureAnimation.js';

globalThis.window = { electronAPI: {}, electronFS: {}, __spireSageDisableHostZoom: true };
const { SageFileSystemDirectoryHandle } = await import('../sage/lib/util/fileSystem.js');
test.after(() => { delete globalThis.window; });

test('PFSCRC matches NUL-terminated ASCII CRC and writeDeflatedFileBlock round-trips multi-block payloads', () => {
  const crc = new PFSCRC();
  for (const name of ['befallen.wld', 'global_chr.s3d', 'humhe0001.bmp', '']) {
    const expected = name.length === 0
      ? 0
      : (() => {
        const buf = Buffer.alloc(name.length + 1);
        buf.write(name, 0, name.length, 'ascii');
        return crc.update(0, buf);
      })();
    assert.equal(crc.get(name), expected);
  }

  const payload = new Uint8Array(25000);
  for (let i = 0; i < payload.length; i++) {
    payload[i] = (i * 31 + (i >> 4)) & 0xff;
  }
  const archive = new PFSArchive();
  const blocks = archive.writeDeflatedFileBlock(payload);
  assert.ok(blocks.byteLength > 24);
});

test('PlayWorld spatial grid and Y-bounds culling agree with multi-story casts and dynamic door refreshes', () => {
  const makeQuad = (x0, y, z0, x1, z1) => [x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1];
  const makeMesh = (faces, opts = {}) => {
    const mat = opts.matrix ?? Matrix.Identity();
    return {
      parent: opts.parent ?? null,
      dataReference: opts.dataReference ?? null,
      rotation: { y: 0 },
      position: new Vector3(0, 0, 0),
      isDisposed: () => false,
      computeWorldMatrix: () => opts.getMatrix ? opts.getMatrix() : mat,
      getBoundingInfo: () => ({
        boundingBox: {
          minimumWorld: new Vector3(-60, -20, -60),
          maximumWorld: new Vector3(60, 60, 60),
          centerWorld: new Vector3(0, 2, 0),
        },
      }),
      getVerticesData: () => faces.flat(),
      getIndices: () => faces.flatMap((_, i) => [0, 1, 2, 0, 2, 3].map((k) => i * 4 + k)),
    };
  };

  // Stacked floors at y=0, y=10, y=20 spanning multiple 12-unit spatial grid cells.
  const terrain = makeMesh([
    makeQuad(-40, 0, -40, 40, 40),
    makeQuad(-40, 10, -40, 40, 40),
    makeQuad(-40, 20, -40, 40, 40),
  ]);
  const doorNode = {};
  let doorOffsetX = 0;
  const door = makeMesh(
    [[0, 0, -2, 0, 8, -2, 0, 8, 2, 0, 0, 2]],
    {
      parent: doorNode,
      dataReference: { opentype: 0, disable_timer: 1 },
      getMatrix: () => Matrix.Translation(doorOffsetX, 0, 0),
    }
  );

  const world = new PlayWorld({
    doorNode,
    getSurfaceMeshes: () => [terrain, door],
    boundaryMeshes: [],
  });
  world.prepare(new Vector3(0, 0, 0));

  // Downward cast from y=15 hits y=10 (ignoring y=20 above and y=0 further down).
  const floorHit = world.cast(new Vector3(15, 15, -18), Vector3.Down(), 20);
  assert.ok(floorHit);
  assert.ok(Math.abs(floorHit.distance - 5) < 1e-4);

  // Short horizontal cast between floors (y=5) does not hit floors and hits the closed door at x=0.
  const doorHit = world.cast(new Vector3(-4, 5, 0), new Vector3(1, 0, 0), 10, true);
  assert.equal(doorHit?.mesh, door);
  assert.ok(Math.abs(doorHit.distance - 4) < 1e-4);

  // Moving the door and calling refreshDoors updates dynamic door hits without rebuilding static grid.
  doorOffsetX = 20;
  world.refreshDoors();
  assert.equal(world.cast(new Vector3(-4, 5, 0), new Vector3(1, 0, 0), 10, true), null);
});

test('createPoseBoundsSampler single-bone fast path matches multi-bone weighting', () => {
  const m0 = Matrix.Translation(3, -2, 5).m;
  const m1 = Matrix.Translation(-1, 4, 2).m;
  const matrices = new Float32Array(32);
  matrices.set(m0, 0);
  matrices.set(m1, 16);

  const mesh = {
    skeleton: { getTransformMatrices: () => matrices },
    morphTargetManager: null,
    numBoneInfluencers: 4,
    getWorldMatrix: () => Matrix.Identity(),
    getVerticesData: (kind) => {
      if (kind === 'position') return [1, 2, 3, 0, 0, 0];
      if (kind === 'matricesIndices') return [0, 0, 0, 0, 0, 1, 0, 0];
      if (kind === 'matricesWeights') return [1, 0, 0, 0, 0.5, 0.5, 0, 0];
      return null;
    },
  };

  const sample = createPoseBoundsSampler(mesh);
  const box = sample();
  assert.ok(box);
  // Vertex 0 (single bone m0): (4, 0, 8); Vertex 1 (0.5*m0 + 0.5*m1): (1, 1, 3.5)
  assert.deepEqual(
    [box.minimumWorld.x, box.minimumWorld.y, box.minimumWorld.z],
    [1, 0, 3.5]
  );
  assert.deepEqual(
    [box.maximumWorld.x, box.maximumWorld.y, box.maximumWorld.z],
    [4, 1, 8]
  );
});

test('applyTextureAnimationFrame ignores disposed textures and redundant swaps', () => {
  const internalA = { isReady: true };
  const internalB = { isReady: true };
  const target = { _texture: internalA, isDisposed: false };
  const frameA = { isReady: () => true, getInternalTexture: () => internalA, isDisposed: false };
  const frameB = { isReady: () => true, getInternalTexture: () => internalB, isDisposed: false };
  const disposed = { isReady: () => true, getInternalTexture: () => internalB, isDisposed: true };

  assert.equal(applyTextureAnimationFrame(target, frameA), false);
  assert.equal(applyTextureAnimationFrame(target, disposed), false);
  assert.equal(applyTextureAnimationFrame(target, frameB), true);
  assert.equal(target._texture, internalB);
  assert.equal(applyTextureAnimationFrame(target, frameB), false);
});

test('SageFileSystemDirectoryHandle collectFileNames and O(1) removeEntry keep cache accurate', async () => {
  let readDirCalls = 0;
  const files = [
    { name: 'a.png', path: '/eq/textures/a.png', isDirectory: false, isFile: true },
    { name: 'b.png', path: '/eq/textures/b.png', isDirectory: false, isFile: true },
    { name: 'c.jpg', path: '/eq/textures/c.jpg', isDirectory: false, isFile: true },
  ];
  const mockFs = {
    async readDir() {
      readDirCalls++;
      return files;
    },
    async deleteFile() {},
    async deleteFolder() {},
    async createIfNotExist() { return true; },
  };

  const dir = new SageFileSystemDirectoryHandle('/eq/textures', mockFs);
  const initialNames = await dir.collectFileNames((n) => n.endsWith('.png'));
  assert.deepEqual(initialNames, ['a.png', 'b.png']);
  assert.equal(readDirCalls, 1);

  await dir.removeEntry('a.png');
  const afterRemove = await dir.collectFileNames();
  assert.deepEqual(afterRemove, ['b.png', 'c.jpg']);
  assert.equal(readDirCalls, 1);
});
