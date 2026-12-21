import assert from 'node:assert/strict';
import test from 'node:test';
import { createCharacterTextureProcessor } from '../src/components/zone/characterTextureProcessor.js';

const image = (name = 'face.bmp') => ({
  name, data: Uint8Array.of(1, 2, 3).buffer, shaderType: 6, sourceName: 'private',
});
const converted = ({ name, data }) => ({ folder: 'textures', name: name.replace('.bmp', '.png'), data });
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

function fixture(t) {
  const write = t.mock.fn();
  const local = t.mock.fn(async images => images.map(converted));
  const worker = {
    terminate: t.mock.fn(),
    postMessage: t.mock.fn(),
    respond(data) { this.onmessage({ data }); },
  };
  const spawn = t.mock.fn(() => worker);
  const begin = createCharacterTextureProcessor(local, spawn);
  const archive = (parallel = true) => begin(write, parallel);
  return { write, local, worker, spawn, archive };
}

test('a helper overlaps export and serializes subsequent skins and archives', async t => {
  const { write, local, worker, spawn, archive } = fixture(t);
  const job = archive();
  const face = image(), hair = image('hair.bmp');
  await job.enqueue([face]);
  await job.enqueue([hair]);
  let finished = false;
  const done = job.finish().then(() => { finished = true; });
  await nextTurn();
  assert.equal(finished, false);
  assert.equal(worker.postMessage.mock.callCount(), 1);
  assert.deepEqual(worker.postMessage.mock.calls[0].arguments, [[{
    name: face.name, shaderType: face.shaderType, data: face.data,
  }]]);
  worker.respond([converted(face)]);
  await nextTurn();
  assert.equal(finished, false);
  assert.equal(worker.postMessage.mock.callCount(), 2);
  worker.respond([converted(hair)]);
  await done;
  assert.deepEqual(write.mock.calls.map(call => call.arguments[1]), ['face.png', 'hair.png']);
  const next = archive();
  await next.enqueue([face]);
  worker.respond([]);
  await next.finish();
  assert.equal(spawn.mock.callCount(), 1);
  assert.equal(local.mock.callCount(), 0);
});

test('small devices and oversized batches finish in place without starting a helper', async t => {
  const { write, local, spawn, archive } = fixture(t);
  const single = archive(false);
  await single.enqueue([image()]);
  assert.equal(write.mock.callCount(), 1);
  await single.finish();
  const large = archive();
  await large.enqueue([]);
  await large.enqueue([{ ...image(), data: new ArrayBuffer(32 * 1024 * 1024) }, image('extra.bmp')]);
  assert.equal(local.mock.callCount(), 2);
  assert.equal(write.mock.callCount(), 3);
  await large.finish();
  assert.equal(spawn.mock.callCount(), 0);
});

test('a slow first launch and an active decode get separate budgets from a warm helper', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { local, worker, archive } = fixture(t);
  const job = archive();
  await job.enqueue([image()]);
  t.mock.timers.tick(9000);
  worker.respond('decoding');
  t.mock.timers.tick(15000);
  worker.respond([converted(image())]);
  await job.finish();
  assert.equal(local.mock.callCount(), 0);

  const next = archive();
  await next.enqueue([image()]);
  t.mock.timers.tick(1999);
  assert.equal(worker.terminate.mock.callCount(), 0);
  t.mock.timers.tick(1);
  await next.finish();
  assert.equal(worker.terminate.mock.callCount(), 1);
  assert.equal(local.mock.callCount(), 1);
});

for (const cause of ['blocked', 'post', 'crash', 'messageerror', 'decode', 'timeout', 'stall']) {
  test('helper failure retries intact inputs locally once per session: ' + cause, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { write, local, worker, spawn, archive } = fixture(t);
    const fail = () => { throw new Error(cause); };
    if (cause === 'blocked') spawn.mock.mockImplementationOnce(fail);
    if (cause === 'post') worker.postMessage.mock.mockImplementationOnce(fail);
    const first = archive(), input = image();
    await first.enqueue([input]);
    if (cause === 'crash') worker.onerror({ preventDefault() {} });
    if (cause === 'messageerror') worker.onmessageerror({});
    if (cause === 'decode') worker.respond(null);
    if (cause === 'timeout') {
      t.mock.timers.tick(9999);
      assert.equal(worker.terminate.mock.callCount(), 0);
      t.mock.timers.tick(1);
    }
    if (cause === 'stall') {
      worker.respond('decoding');
      t.mock.timers.tick(45000);
    }
    await first.finish();
    assert.equal(worker.terminate.mock.callCount(), cause === 'blocked' ? 0 : 1);
    assert.equal(worker.onmessage == null, true);
    assert.equal(write.mock.callCount(), 1);
    assert.deepEqual(new Uint8Array(write.mock.calls[0].arguments[2]), Uint8Array.of(1, 2, 3));
    const second = archive();
    await second.enqueue([image('hair.bmp')]);
    await second.finish();
    assert.equal(spawn.mock.callCount(), 1);
    assert.equal(local.mock.callCount(), 2);
    assert.equal(write.mock.callCount(), 2);
  });
}

test('a failed local retry rejects the archive and cannot poison a later request', async t => {
  const { write, local, worker, archive } = fixture(t);
  local.mock.mockImplementationOnce(async () => { throw new Error('decode failed'); });
  const first = archive();
  await first.enqueue([image()]);
  await first.enqueue([image('hair.bmp')]);
  worker.respond(null);
  await nextTurn();
  await assert.rejects(first.finish(), /decode failed/);
  assert.equal(write.mock.callCount(), 0);
  const retry = archive();
  await retry.enqueue([image()]);
  await retry.finish();
  assert.equal(write.mock.callCount(), 1);
});
