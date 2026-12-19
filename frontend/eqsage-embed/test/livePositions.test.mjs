import test from 'node:test';
import assert from 'node:assert/strict';
import { LivePositions, readPositions } from '../src/viewer/helpers/livePositions.js';

const actor = (x, heading = 0, name = 'Guard') => [7, 1, x, 30, 0, heading, name, 405, 3001];
const sample = (changes, full = false, removed = []) => ({full, changes, removed});

test('live movement interpolates across north and snaps teleports and reused ids', () => {
  const positions = new LivePositions();
  assert.throws(() => positions.apply(sample([]), 0));
  positions.apply(sample([actor(0, 511)], true), 0);
  const guard = positions.actors.get(7);
  assert.equal(positions.apply(sample([actor(10, 1)]), 0), false);
  assert.equal(positions.step(100), true);
  assert.equal(guard.x, 5);
  assert.ok(Math.abs(Math.cos(guard.yaw) - 1) < .001);
  positions.step(200);
  assert.equal(guard.x, 10);
  assert.equal(positions.step(250), false);
  positions.apply(sample([actor(990)]), 300);
  assert.equal(guard.x, 990);
  assert.equal(positions.apply(sample([actor(995, 0, 'Replacement')]), 350), true);
  assert.notEqual(positions.actors.get(7), guard);
  assert.equal(positions.apply(sample([], false, [7]), 400), true);
  assert.equal(positions.actors.size, 0);
});

test('a fresh snapshot prunes stale entities and stationary frames skip redraws', () => {
  const positions = new LivePositions();
  const actors = Array.from({length: 1000}, (_, i) => [i + 1, 1, 1, 2, 3, 4, 'Guard', 7, 8]);
  positions.apply(sample(actors, true), 0);
  positions.step(0);
  assert.equal(positions.actors.size, 1000);
  positions.apply(sample([]), 200);
  assert.equal(positions.step(200), false);
  positions.apply(sample([actor(1)], true), 400);
  assert.deepEqual([...positions.actors.keys()], [7]);
});

test('partial frames, multiple frames and terminal disable over authenticated HTTP', async t => {
  const api = {getAxiosConfig: () => ({baseURL: 'https://example.invalid/api/v1', headers: {Authorization: 'Bearer demo'}})};
  const wire = new TextEncoder().encode('{"status":"ok","name":"É"}\n{"status":"ok"}\n{"status":"disabled"}\n');
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(!url.includes('demo'));
    assert.equal(options.headers.Authorization, 'Bearer demo');
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(wire.slice(0, wire.indexOf(195) + 1));
        controller.enqueue(wire.slice(wire.indexOf(195) + 1));
        controller.close();
      },
    }), {headers: {'content-type': 'application/x-ndjson'}});
  });
  const frames = [];
  const status = await readPositions(api, {zone: 7}, new AbortController().signal, frame => frames.push(frame));
  assert.equal(status, 'disabled');
  assert.deepEqual(frames, [{status: 'ok', name: 'É'}, {status: 'ok'}]);
});
