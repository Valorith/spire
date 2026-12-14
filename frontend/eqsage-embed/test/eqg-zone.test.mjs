import assert from 'node:assert/strict';
import test from 'node:test';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { eqgPlacement } from '../sage/lib/eqg/gltf-export/placement.js';
import { terrainPrimitives } from '../sage/lib/eqg/gltf-export/terrain.js';
import { waterPrimitives } from '../sage/lib/eqg/gltf-export/water.js';

const scale = n => ({ scaleX: n, scaleY: n, scaleZ: n });
const deg = Math.PI / 180;

// Compare an imported MOD vertex (2, 3, 4) in Babylon against the results
// of EQEmu's Map::LoadV2 transforms, including the swap to editor Y-up.
function checkVertex(placement, expected) {
  const { x, y, z, scale, rotateX, rotateY, rotateZ } = placement;
  const rotation = Matrix.RotationYawPitchRoll(rotateY * deg, rotateX * deg, rotateZ * deg);
  const point = Vector3.TransformCoordinates(new Vector3(-2, 4, -3), rotation)
    .scale(scale).add(new Vector3(x, y, z));
  assert.ok(point.equalsWithEpsilon(Vector3.FromArray(expected), 1e-5), point.toString());
}

test('binary ZON rotations place the exported model in server coordinates', () => {
  const placeable = { x: 13, y: -7, z: 11, rotateX: 65, rotateY: 45, rotateZ: 27, ...scale(1.5) };
  checkVertex(eqgPlacement(placeable), [14.93947168, 14.10348911, 0.20116692]);
});

test('grouped EQG placement respects tilt, local pivot, both scales and the tile offset', () => {
  const child = { x: 20, y: 30, z: 50, rotateX: 23, rotateY: 46, rotateZ: 79, ...scale(0.75) };
  const group = { x: 7, y: 9, z: 41, rotateX: 30, rotateY: 12, rotateZ: 67, ...scale(2),
    tileX: 128, tileY: -256, tileZ: 19 };
  checkVertex(eqgPlacement(child, group), [129.30431624, 194.19203661, -199.22526799]);
});

test('upright and nearly upright props retain their heading at the Euler singularity', () => {
  const group = { x: 0, y: 0, z: 0, rotateX: 0, rotateY: 0, rotateZ: 90,
    tileX: 0, tileY: 0, tileZ: 0, ...scale(1) };
  const child = { x: 619.84, y: 2812.2, z: 9.698, rotateX: 90, rotateY: 0, rotateZ: -0.2772, ...scale(1) };
  checkVertex(eqgPlacement(child, group), [-2808.19037075, 12.698, 621.82062446]);
  checkVertex(eqgPlacement({ ...child, rotateX: 89.9981 }, group), [-2808.19047023, 12.69813264, 621.82062494]);
});

const layer = detailMap => ({ detailMap, detailRepeat: 2, minHeight: -50, maxHeight: 50,
  minSlope: 0, maxSlope: 90 });
const eco = {
  grass: { textureLayers: [layer('Grass.dds'), { ...layer('rock.dds'), minSlope: 40 }] },
  path: { textureLayers: [layer('trail.bmp')] },
};
const tile = { x: -4, y: 4, baseMaterial: 'Grass', floats: Array(9).fill(0), flags: [], overlays: [] };
const build = (tiles, files = { 'grass.dds': true, 'rock.dds': true, 'trail.bmp': true }) =>
  terrainPrimitives({ files, terrain: { tiles }, header: { quadsPerTile: 2, unitsPerVert: 2 } }, eco);

test('tiled terrain shares vertices, leaves flagged entrances open and preserves winding', () => {
  const [mesh] = build([{ ...tile, flags: [0, 0, 0, 1] }]);
  assert.equal(mesh.texture, 'grass');
  assert.equal(mesh.positions.length / 3, 8);
  assert.equal(mesh.indices.length, 18);
  assert.equal(mesh.uv.length / 2, 8);
  assert.deepEqual(mesh.indices.slice(0, 6), [3, 2, 1, 1, 0, 3]);
  assert.deepEqual(mesh.positions.slice(0, 3), [-4, 0, 4]);
  assert.deepEqual(build([{ ...tile, flags: [1, 1, 1, 1] }]), []);
});

test('painted masks, heights and slopes choose local terrain detail while missing maps preserve geometry', () => {
  const terrain = {
    ...tile, floats: [0, 0, 0, 0, 0, 0, 8, 8, 8],
    overlays: [{ material: 'PATH', size: 2, mask: [0, 255, 0, 0] }],
  };
  const meshes = build([terrain]);
  assert.deepEqual(meshes.map(m => [m.texture, m.indices.length]), [['grass', 6], ['trail', 6], ['rock', 12]]);
  assert.deepEqual(meshes[1].positions.slice(0, 3), [-4, 0, 6]);
  const [fallback] = build([terrain], {});
  assert.equal(fallback.indices.length, 24);
  assert.equal(fallback.texture, undefined);
});

test('only uninterrupted flat tiles collapse to two triangles', () => {
  const flat = { ...tile, allFloatsSame: true };
  const [mesh] = build([flat]);
  assert.equal(mesh.positions.length, 12);
  assert.equal(mesh.indices.length, 6);
  assert.deepEqual(mesh.positions, [-4, 0, 4, 0, 0, 4, 0, 0, 8, -4, 0, 8]);
  const [cut] = build([{ ...flat, flags: [0, 1, 0, 0] }]);
  assert.equal(cut.indices.length, 18);
  const painted = build([{ ...flat, overlays: [{ material: 'path', size: 2, mask: [0, 0, 255, 0] }] }]);
  assert.deepEqual(painted.map(m => [m.texture, m.indices.length]), [['grass', 18], ['trail', 6]]);
});

test('world and tile water sheets share materials and omit missing styles and sentinel heights', () => {
  const water = new TextEncoder().encode(`
    *WATERSHEET Lake *MINX 0 *MAXX 2 *MINY 10 *MAXY 12 *ZHEIGHT -5
    *WATERCOLOR2 0 .2 .3 1 *END_SHEET
    *WATERSHEETDATA *INDEX 1 *WATERCOLOR2 0 .2 .3 1 *ENDWATERSHEETDATA
    *WATERSHEET Invalid *MINX NaN *MAXX 2 *MINY 10 *MAXY 12 *ZHEIGHT 0
    *WATERCOLOR2 1 0 0 1 *END_SHEET`);
  const lake = { ...tile, waterIndex: 1, waterBounds: [0, 2, 1, 3], baseWaterLevel: 7 };
  const terrain = { tiles: [lake, { ...lake, waterIndex: 2 }, { ...lake, baseWaterLevel: 10000 }] };
  assert.deepEqual(waterPrimitives({ files: {}, terrain }), []);
  const meshes = waterPrimitives({ files: { 'water.dat': water }, terrain });
  assert.equal(meshes.length, 1);
  assert.deepEqual(meshes[0].color, [0, 0.2, 0.3, 1]);
  assert.deepEqual(meshes[0].positions, [
    10, -5, 0, 12, -5, 0, 12, -5, 2, 10, -5, 2,
    -3, 7, 4, -1, 7, 4, -1, 7, 6, -3, 7, 6,
  ]);
  assert.deepEqual(meshes[0].indices, [3, 2, 1, 1, 0, 3, 7, 6, 5, 5, 4, 7]);
});

test('large tiled surfaces split primitives before exhausting the glTF index range', () => {
  const tiles = Array.from({ length: 7300 }, (_, i) => ({ ...tile, x: i * 4 }));
  const meshes = build(tiles);
  assert.equal(meshes.length, 2);
  assert.equal(meshes.reduce((total, m) => total + m.indices.length, 0), tiles.length * 24);
  for (const mesh of meshes) {
    assert.ok(mesh.indices.every(i => i < 65535 && i < mesh.positions.length / 3));
  }
});

test('interleaved layers sharing a texture split safely partway through a tile', () => {
  const grid = { ...tile, floats: Array(25).fill(0) };
  // 2,620 grids leave room for one more 5x5 grid, but not two overlapping
  // grids with independent UV scales on the last checkerboard tile.
  const tiles = Array(2620).fill(grid);
  const mask = Array.from({ length: 16 }, (_, i) => (i + Math.floor(i / 4)) % 2 * 255);
  tiles.push({ ...grid, overlays: [{ material: 'path', size: 4, mask }] });
  const meshes = terrainPrimitives({
    files: { 'grass.dds': true }, terrain: { tiles }, header: { quadsPerTile: 4, unitsPerVert: 2 },
  }, {
    grass: { textureLayers: [layer('grass.dds')] },
    path: { textureLayers: [{ ...layer('grass.dds'), detailRepeat: 4 }] },
  });
  assert.equal(meshes.reduce((n, mesh) => n + mesh.indices.length, 0), tiles.length * 16 * 6);
  for (const mesh of meshes) {
    assert.equal(mesh.texture, 'grass');
    assert.equal(mesh.uv.length / 2, mesh.positions.length / 3);
    assert.ok(mesh.indices.every(i => i < 65535 && i < mesh.positions.length / 3));
  }
});
