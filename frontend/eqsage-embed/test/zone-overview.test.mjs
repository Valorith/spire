import assert from 'node:assert/strict';
import test from 'node:test';
import { BoundingBox } from '@babylonjs/core/Culling/boundingBox.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { fitZoneOverview } from '../src/viewer/helpers/zoneOverview.js';

function mesh(vertices, world = Matrix.Identity()) {
  const positions = vertices.map((point) => new Vector3(...point));
  const min = positions.reduce((a, b) => Vector3.Minimize(a, b));
  const max = positions.reduce((a, b) => Vector3.Maximize(a, b));
  const boundingBox = new BoundingBox(min, max, world);
  return {
    isVisible: true, visibility: 1, isEnabled: () => true,
    getTotalVertices: () => vertices.length,
    computeWorldMatrix: () => world, getWorldMatrix: () => world,
    getVerticesData: () => vertices.flat(),
    getBoundingInfo: () => ({ boundingBox }),
    points: positions.map(p => Vector3.TransformCoordinates(p, world)),
  };
}

function project(width, height, ground, props, points) {
  const fov = 0.8, minZ = 0.1;
  const camera = {
    fov, minZ, getEngine: () => ({
      getAspectRatio: () => width / height,
      getRenderingCanvas: () => ({ clientWidth: width, clientHeight: height }),
    }),
  };
  const frame = fitZoneOverview(new Set([ground]), { getChildMeshes: () => props }, camera);
  const view = Matrix.LookAtLH(frame.position, frame.target, Vector3.Up());
  const projection = Matrix.PerspectiveFovLH(fov, width / height, minZ, frame.maxZ);
  const transform = view.multiply(projection);
  const projected = points.map(p => Vector3.TransformCoordinates(p, transform));
  for (const { x, y, z } of projected) {
    const narrow = width < 680;
    assert.ok((x + 1) * width / 2 >= (narrow ? 96 : 128) - 0.01);
    assert.ok((1 - x) * width / 2 >= (narrow ? 20 : 128) - 0.01);
    assert.ok((1 - Math.abs(y)) * height / 2 >= (narrow ? 180 : 96) - 0.01);
    assert.ok(z > -1 && z < 1);
  }
  return projected;
}

test('a diagonal dungeon fills the available width without reserving empty corners', () => {
  const ground = mesh([[-230, 0, 200], [-200, 12, 240], [200, 0, -230], [235, 10, -200]],
    Matrix.Translation(-170, 26, 205));
  for (const [width, height, used] of [[1280, 720, 1024], [390, 820, 274], [320, 720, 204]]) {
    const points = project(width, height, ground, [], ground.points);
    const x = points.map(p => p.x);
    assert.ok(Math.abs((Math.max(...x) - Math.min(...x)) * width / 2 - used) < 0.01);
  }
});

test('raised scenery fits beside the terrain without including hidden collision meshes', () => {
  const ground = mesh([[-200, 0, -300], [200, 1, 300], [200, 0, -300]]);
  const tower = mesh([[-20, 0, -20], [20, 600, 20]], Matrix.Translation(260, 0, -100));
  const boundary = mesh([[-5000, 0, 0], [5000, 6000, 0]]);
  boundary.metadata = { zoneOverlay: true };
  const points = project(1000, 650, ground, [boundary, tower],
    ground.points.concat(tower.getBoundingInfo().boundingBox.vectorsWorld));
  const y = points.map(p => p.y);
  assert.ok((Math.max(...y) - Math.min(...y)) / 2 > 0.7);
});

test('an unused roof far below the floor cannot shrink the overview', () => {
  const ground = mesh([[-2000, -235, -2000], [2000, 774, 2000], [-2000, 0, 2000]]);
  const roof = mesh([[-100, 800, -100], [100, 1070, 100]]);
  const buried = mesh([[-100, -16644, -100], [100, -16382, 100]]);
  const cellar = mesh([[1750, -480, 1750], [2000, -250, 2000]]);
  const points = [...ground.points, ...roof.points, ...cellar.points];
  for (const [width, height] of [[1280, 800], [390, 844]]) {
    const expected = project(width, height, ground, [roof, cellar], points);
    assert.deepEqual(project(width, height, ground, [roof, buried, cellar], points), expected);
    assert.notDeepEqual(project(width, height, ground, [roof], ground.points), expected.slice(0, ground.points.length));
  }
});
