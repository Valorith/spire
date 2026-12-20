import assert from 'node:assert/strict';
import test from 'node:test';
import { convertCharacter, releaseCharacterWorker, useTextureWorker } from '../src/components/zone/characterConversion.js';

const bytes = n => Uint8Array.of(n).buffer;
const model = { folder: 'models', name: 'hum.glb', data: bytes(1) };
const texture = { folder: 'textures', name: 'face.png', data: bytes(2) };
const result = { processed: true, textures: [texture], assets: [model], metadata: [] };

function fixture(t) {
  const workers = [];
  const root = {
    async getFileHandle(name) {
      if (name !== 'donor.s3d') throw new DOMException('Missing', 'NotFoundError');
      return { getFile: async () => ({ arrayBuffer: async () => bytes(3) }) };
    },
  };
  const writer = { assertCurrent() {}, write: t.mock.fn(async () => true) };
  const file = { name: 'hum_chr.s3d', arrayBuffer: async () => bytes(1) };
  const options = { targetCharacter: 'hum', supplementalTextures: [
    { file: { name: 'extra.s3d', arrayBuffer: async () => bytes(2) }, pattern: /^hum/i },
  ] };
  const read = t.mock.fn(async () => bytes(4));
  const run = beginWrites => convertCharacter(root, file, options, writer, read, beginWrites);
  const original = globalThis.Worker;
  globalThis.Worker = class {
    constructor() { workers.push(this); }
    terminate() { this.closed = true; }
    postMessage(request) { this.request = structuredClone(request); }
    respond(data) { this.onmessage({ data, ports: [] }); }
    async input(data) {
      const { port1, port2 } = new MessageChannel();
      const delivered = new Promise(resolve => { port1.onmessage = event => resolve(event.data); });
      await this.onmessage({ data, ports: [port2] });
      const answer = await delivered;
      port1.close();
      return answer && new Uint8Array(answer)[0];
    }
  };
  t.after(() => {
    releaseCharacterWorker(root);
    if (original === undefined) delete globalThis.Worker;
    else globalThis.Worker = original;
  });
  t.mock.method(console, 'warn', () => {});
  return { run, root, workers, writer, read };
}

test('a texture helper requires enough CPU and, where reported, memory', () => {
  assert.equal(useTextureWorker({}), false);
  assert.equal(useTextureWorker({ hardwareConcurrency: 4, deviceMemory: 16 }), false);
  assert.equal(useTextureWorker({ hardwareConcurrency: 12, deviceMemory: 4 }), false);
  assert.equal(useTextureWorker({ hardwareConcurrency: 6, deviceMemory: 8 }), true);
  assert.equal(useTextureWorker({ hardwareConcurrency: 8 }), true);
});

test('metadata and large results keep the decoder until publication is finished', async t => {
  const { run, workers, writer } = fixture(t);
  writer.appendObjectMetadata = t.mock.fn();
  const beginWrites = t.mock.fn();
  for (const overrides of [
    {},
    { metadata: [['hum', 'hum_chr.s3d']] },
    { processed: false, assets: [] },
    { textures: [{ ...texture, data: { byteLength: 48 * 1024 * 1024 } }] },
  ]) {
    const conversion = run(beginWrites);
    workers[0].respond({ ...result, ...overrides });
    await conversion;
  }
  assert.deepEqual(beginWrites.mock.calls.map(call => call.arguments[0]), [true, false, false, false]);
});

test('the archive worker gets only requested byte buffers and publishes models after textures', async t => {
  const { run, workers, writer, read } = fixture(t);
  const first = run();
  const [worker] = workers;
  assert.deepEqual(worker.request, {
    fileName: 'hum_chr.s3d', targetCharacter: 'hum', parallelTextures: useTextureWorker(),
    supplementalTextures: [{ name: 'extra.s3d', pattern: /^hum/i }],
  });
  for (const [name, expected] of [
    ['hum_chr.s3d', 1], ['extra.s3d', 2], ['donor.s3d', 3], ['hum-animations.json', 4],
    ['../donor.s3d', null], ['missing.eqg', null], ['config.json', null],
  ]) assert.equal(await worker.input(name), expected);
  assert.deepEqual(read.mock.calls.map(c => c.arguments), [['data', 'hum-animations.json']]);
  assert.equal(writer.write.mock.callCount(), 0);
  worker.respond(result);
  assert.equal(await first, true);
  assert.deepEqual(writer.write.mock.calls.map(c => c.arguments[1]), ['face.png', 'hum.glb']);
  const second = run();
  worker.respond({ ...result, processed: false, assets: [], textures: [] });
  assert.equal(await second, false);
  assert.equal(workers.length, 1);
});

test('a failed donor read aborts the incomplete rig and the next request can still use a worker', async t => {
  const { root, run, workers, writer } = fixture(t);
  root.getFileHandle = async () => ({ getFile: async () => ({
    arrayBuffer: async () => { throw new DOMException('Busy', 'NotReadableError'); },
  }) });
  const first = run();
  const reply = { close() {}, postMessage: t.mock.fn() };
  await workers[0].onmessage({ data: 'ala.eqg', ports: [reply] });
  await assert.rejects(first, { name: 'NotReadableError' });
  assert.equal(reply.postMessage.mock.callCount(), 0);
  assert.equal(writer.write.mock.callCount(), 0);
  assert.ok(workers[0].closed);
  const next = run();
  workers[1].respond(result);
  assert.equal(await next, true);
});

test('a blocked worker falls back once per client and an idle worker terminates', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { run, workers } = fixture(t);
  const first = run();
  workers[0].respond(result);
  assert.equal(await first, true);
  t.mock.timers.tick(15000);
  assert.ok(workers[0].closed);
  const next = run();
  workers[1].onerror({});
  assert.equal(await next, null);
  assert.ok(workers[1].closed);
  assert.equal(await run(), null);
  assert.equal(workers.length, 2);
});

test('a silent startup timeout terminates the worker without publishing files', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { run, workers, writer } = fixture(t);
  const first = run();
  t.mock.timers.tick(10000);
  assert.equal(await first, null);
  assert.ok(workers[0].closed);
  assert.equal(writer.write.mock.callCount(), 0);
});

test('cancelling a conversion never falls through to foreground work or disables a replacement', async t => {
  const { run, root, workers, writer } = fixture(t);
  const cancelled = run();
  releaseCharacterWorker(root);
  const next = run();
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.ok(workers[0].closed);
  assert.equal(writer.write.mock.callCount(), 0);
  workers[1].respond(result);
  assert.equal(await next, true);
});

test('decoder failure is retryable and a failed texture write cannot publish a model', async t => {
  const { run, workers, writer } = fixture(t);
  const first = run();
  workers[0].respond({ error: 'decode failed', ...result });
  assert.equal(await first, null);
  assert.equal(writer.write.mock.callCount(), 0);
  writer.write.mock.mockImplementationOnce(async () => false);
  const retry = run();
  workers[0].respond(result);
  await assert.rejects(retry, /Cannot cache face.png/);
  assert.equal(writer.write.mock.callCount(), 1);
  const invalid = run();
  workers[0].respond({ ...result, textures: [], assets: [{ ...model, name: '../hum.glb' }] });
  await assert.rejects(invalid, /Invalid character asset path/);
  assert.equal(writer.write.mock.callCount(), 1);
});
