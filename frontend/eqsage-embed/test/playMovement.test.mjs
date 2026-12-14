import test from 'node:test';
import assert from 'node:assert/strict';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { PlayMovement } from '../src/viewer/helpers/playMovement.js';
import { PlayWorld } from '../src/viewer/helpers/playWorld.js';

const floor = (y, z = -100) => [-100,y,z, 100,y,z, 100,y,100, -100,y,100];
const wall = (x) => [x,0,-50, x,10,-50, x,10,50, x,0,50];
function world(...faces) {
  const mesh = {
    isDisposed: () => false,
    computeWorldMatrix: () => Matrix.Identity(),
    getBoundingInfo: () => ({ boundingBox: {
      minimumWorld: new Vector3(-100,-100,-100), maximumWorld: new Vector3(100,100,100),
    } }),
    getVerticesData: () => faces.flat(),
    getIndices: () => faces.flatMap((_, i) => [0,1,2,0,2,3].map(index => i * 4 + index)),
  };
  return new PlayWorld({ getSurfaceMeshes: () => [mesh], boundaryMeshes: [] });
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
