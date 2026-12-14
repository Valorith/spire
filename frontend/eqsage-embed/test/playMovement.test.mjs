import test from 'node:test';
import assert from 'node:assert/strict';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { PlayMovement } from '../src/viewer/helpers/playMovement.js';
import { PlayWorld } from '../src/viewer/helpers/playWorld.js';

const floor = (y, z = -100) => [-100,y,z, 100,y,z, 100,y,100, -100,y,100];
const wall = (x) => [x,0,-50, x,10,-50, x,10,50, x,0,50];
function geometry(...faces) {
  return {
    isDisposed: () => false,
    computeWorldMatrix: () => Matrix.Identity(),
    getBoundingInfo: () => ({ boundingBox: {
      minimumWorld: new Vector3(-100,-100,-100), maximumWorld: new Vector3(100,100,100),
    } }),
    getVerticesData: () => faces.flat(),
    getIndices: () => faces.flatMap((_, i) => [0,1,2,0,2,3].map(index => i * 4 + index)),
  };
}

function world(...faces) {
  return new PlayWorld({ getSurfaceMeshes: () => [geometry(...faces)], boundaryMeshes: [] });
}

const walk = (player, keys, frames = 60) => {
  for (let i = 0; i < frames; i++) player.advance(1 / frames, new Set(keys), 0);
};

test('start on the intended floor and reject locations without headroom or ground', () => {
  const layers = world(floor(0), floor(10));
  const start = y => new Vector3(0, y, 0);
  assert.equal(PlayMovement.findStart(layers, [start(5)]).y, 0);
  assert.ok(Math.abs(PlayMovement.findStart(layers, [start(30)]).y - 10) < 0.001);
  assert.equal(PlayMovement.findStart(world(floor(0), floor(4)), [start(1)]), null);
  assert.equal(PlayMovement.findStart(world(), [start(10)]), null);
});

test('walking, sprinting, diagonal speed and frame rates', () => {
  const player = new PlayMovement(world(floor(0)), Vector3.Zero());
  for (const frames of [30, 60, 120]) {
    player.reset();
    walk(player, ['forward'], frames);
    assert.equal(player.feet.z, 15);
  }
  player.reset();
  walk(player, ['right','forward','sprint']);
  assert.ok(Math.abs(player.feet.length() - 24) < 0.001);
});

test('run speed scales walking and sprinting and survives restart without changing swimming', () => {
  const player = new PlayMovement(world(floor(0)), Vector3.Zero());
  player.runSpeed = 0.5;
  walk(player, ['forward']);
  assert.equal(player.feet.z, 7.5);
  player.runSpeed = 2;
  player.reset();
  walk(player, ['forward', 'sprint']);
  assert.ok(Math.abs(player.feet.z - 48) < 0.001);
  const pool = world(floor(-20));
  pool.zone.waterMeshes = [geometry(floor(0))];
  const swimmer = new PlayMovement(pool, new Vector3(0, -4.35, 0));
  swimmer.runSpeed = 2;
  swimmer.reset();
  walk(swimmer, ['forward']);
  assert.ok(Math.abs(swimmer.feet.z - 9) < 0.001);
});

test('stop at a wall and slide along it while holding diagonal movement', () => {
  const player = new PlayMovement(world(floor(0), wall(4)), Vector3.Zero());
  walk(player, ['right','forward']);
  assert.ok(player.feet.x > 2 && player.feet.x < 4);
  assert.ok(player.feet.z > 10);
  walk(player, ['right']);
  assert.ok(player.feet.x < 4);
});

test('step up short stairs but keep the player out from under a low beam', () => {
  for (const ceiling of [7, 6]) {
    const player = new PlayMovement(world(floor(0), floor(1, 3), floor(ceiling)), Vector3.Zero());
    walk(player, ['forward']);
    assert.ok(Math.abs(player.feet.y - (ceiling === 7 ? 1 : 0)) < 0.001);
    assert.equal(player.feet.z >= 3, ceiling === 7);
  }
});

test('check a downward step against the ceiling above its lower floor', () => {
  const upper = [-5,1,-5, 5,1,-5, 5,1,0, -5,1,0];
  for (const ceiling of [6, 5.5]) {
    const player = new PlayMovement(world(upper, floor(0), floor(ceiling, 0)), new Vector3(0, 1, -2.1));
    walk(player, ['forward']);
    assert.equal(player.feet.z > 0, ceiling === 6);
    assert.ok(Math.abs(player.feet.y - (ceiling === 6 ? 0 : 1)) < 0.001);
    assert.ok(player.grounded);
  }
});

test('only use the lower floor for headroom once a fall reaches it', () => {
  const player = new PlayMovement(world(floor(0), floor(6, 0)), new Vector3(0, 1.5, -0.1));
  player.grounded = false;
  player.velocity = -48;
  player.step(0, 0.25);
  assert.ok(player.feet.z < 0 && !player.grounded);
  player.step(0, 0.25);
  assert.ok(player.feet.z > 0 && player.grounded);
  assert.ok(Math.abs(player.feet.y) < 0.001);
});

test('jump once, stop at the ceiling, land and reset', () => {
  const player = new PlayMovement(world(floor(0), floor(7)), Vector3.Zero());
  player.jump();
  player.advance(0.1, new Set(), 0);
  assert.ok(player.feet.y > 0 && player.feet.y <= 1.2);
  player.jump();
  assert.ok(player.velocity <= 0);
  walk(player, ['forward']);
  assert.ok(player.grounded);
  assert.equal(player.feet.y, 0);
  player.reset();
  assert.deepEqual(player.feet.asArray(), [0,0,0]);
});

test('follow a ramp across the collision cache boundary and descend to the lower floor', () => {
  const ramp = [-5,0,0, 5,0,0, 5,8,32, -5,8,32];
  const player = new PlayMovement(world(floor(0), ramp), Vector3.Zero());
  walk(player, ['forward']);
  walk(player, ['forward']);
  assert.ok(Math.abs(player.feet.y - 7.5) < 0.001);
  assert.equal(player.world.center.z, 24);
  walk(player, ['forward']);
  assert.ok(player.grounded);
  assert.ok(Math.abs(player.feet.y) < 0.001);
});

test('hinged door opens from either side, clears collision, waits for the doorway and resets', () => {
  for (const side of [-1, 1]) {
    const doorNode = {};
    const position = new Vector3(-4, 0, 0);
    const door = {
      ...geometry([0,0,0, 8,0,0, 8,9,0, 0,9,0]),
      parent: doorNode, position, rotation: Vector3.Zero(),
      dataReference: Object.freeze({ opentype: 0, close_timer_ms: 500 }),
      computeWorldMatrix() { return Matrix.RotationY(this.rotation.y).setTranslation(position); },
      getBoundingInfo: () => ({ boundingBox: {
        centerWorld: new Vector3(0,4.5,0),
        minimumWorld: new Vector3(-12,0,-8), maximumWorld: new Vector3(4,9,8),
      } }),
    };
    const prop = { ...door, dataReference: { opentype: 55 }, getIndices: () => [] };
    // One side also has an invisible collision face slightly in front of the panel.
    const hull = {
      ...geometry([0,0,0.2, 8,0,0.2, 8,9,0.2, 0,9,0.2]), parent: door,
      computeWorldMatrix: () => door.computeWorldMatrix(),
    };
    const map = new PlayWorld({ doorNode, getSurfaceMeshes: () => [door, prop], boundaryMeshes: side > 0 ? [hull] : [] });
    const feet = new Vector3(0,0,side * 7);
    map.prepare(feet);
    const yaw = side < 0 ? 0 : Math.PI;
    const blocked = () => map.cast(feet.add(Vector3.Up()), new Vector3(0,0,-side), 11)?.mesh;
    assert.equal(map.doors.leaves.size, 1);
    assert.equal(blocked(), door);
    assert.equal(map.doors.use(map, feet.scale(4), yaw), false);
    assert.equal(map.doors.use(map, feet, yaw), true);
    for (let i = 0; i < 4; i++) map.doors.update(0.1, feet);
    map.refreshDoors();
    assert.equal(blocked(), undefined);
    assert.equal(door.rotation.y, side * Math.PI / 2);
    for (let i = 0; i < 12; i++) map.doors.update(0.1, Vector3.Zero());
    assert.notEqual(door.rotation.y, 0);
    for (let i = 0; i < 4; i++) map.doors.update(0.1, feet);
    assert.equal(door.rotation.y, 0);
    map.doors.use(map, feet, yaw);
    map.doors.update(0.1, feet);
    map.doors.reset();
    assert.equal(door.rotation.y, 0);
    assert.equal(map.doors.use({ cast: () => ({ mesh: prop }) }, feet, yaw), false);
  }
});

test('water drops float, dive, tread, stop at the bottom and resurface', () => {
  const map = world(floor(-20));
  map.zone.waterMeshes = [geometry(floor(0))];
  const start = PlayMovement.findStart(map, [new Vector3(0, 12, 0)]);
  assert.ok(Math.abs(start.y + 4.35) < 0.001);
  const player = new PlayMovement(map, start);
  player.reset();
  assert.ok(player.swimming && !player.grounded);
  walk(player, ['forward','descend']);
  assert.ok(player.feet.z > 8 && player.feet.y < -14);
  const depth = player.feet.y;
  walk(player, []);
  assert.equal(player.feet.y, depth);
  walk(player, ['descend']);
  assert.ok(Math.abs(player.feet.y + 20) < 0.001);
  for (let i = 0; i < 2; i++) walk(player, ['surface']);
  assert.ok(Math.abs(player.feet.y - start.y) < 0.001);
  player.jump();
  player.advance(0.1, new Set(), 0);
  assert.ok(player.feet.y > start.y && !player.swimming);
  walk(player, []);
  assert.ok(player.swimming);
});

test('start at the surface of a deep water region and respect shallow floors and ceilings', () => {
  const region = { regionType: 1, minVertex: [-50,-30,-50], maxVertex: [50,0,50] };
  const drop = (height, ...surfaces) => {
    const map = world(...surfaces);
    map.zone.metadata = { regions: [region] };
    return PlayMovement.findStart(map, [new Vector3(0, height, 0)]);
  };
  assert.equal(drop(12, floor(-20)).y, -4.35);
  assert.equal(drop(0, floor(-20)).y, -4.35);
  assert.ok(Math.abs(drop(12, floor(-2)).y + 2) < 0.001);
  assert.ok(Math.abs(drop(0, floor(-20), floor(1)).y + 20) < 0.001);
  assert.ok(Math.abs(drop(12, floor(4)).y - 4) < 0.001);
  region.regionType = 2;
  assert.ok(Math.abs(drop(12, floor(-20)).y + 20) < 0.001);
});

test('reject water above an overhang when a jump is blocked at its apex', () => {
  const roof = [-100,20,-100, 100,20,-100, 100,20,0, -100,20,0];
  const map = world(floor(0), roof, floor(4.25, 0));
  map.zone.waterMeshes = [geometry(floor(100))];
  const player = new PlayMovement(map, new Vector3(0, 0, -0.1));
  player.reset();
  player.feet.y = 3.2267;
  player.grounded = false;
  player.velocity = 0.4;
  player.step(0, 0.25);
  assert.equal(player.feet.z, -0.1);
  assert.ok(player.feet.y < 3.2267 && player.feet.y > 3.21);
  assert.equal(player.swimming, false);
  player.step(0, 0.25);
  assert.equal(player.swimming, false);
  assert.ok(player.feet.y < 4);
});

test('walk out of water on a sloped bank and stay dry in caves and lava', () => {
  const map = world(floor(-30), [-5,-6,0, 5,-6,0, 5,2,10, -5,2,10]);
  const region = { regionType: 1, minVertex: [-50,-30,-50], maxVertex: [50,0,50] };
  map.zone.metadata = { regions: [region] };
  const player = new PlayMovement(map, new Vector3(0,-4.35,0));
  player.reset();
  assert.ok(player.swimming);
  walk(player, ['forward'], 30);
  assert.ok(!player.swimming && player.feet.z > 9);
  assert.equal(map.waterLevel(new Vector3(0,-15,3)), null);
  region.regionType = 2;
  assert.equal(map.waterLevel(new Vector3(0,-5,-3)), null);
});
