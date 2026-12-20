import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { convertCharacter, releaseCharacterWorker } from '../src/components/zone/characterConversion.js';

const models = ['abc', 'def', 'ghi', 'jkl', 'mno'];

function result(model) {
  const id = model.charCodeAt(0);
  return {
    processed: true, metadata: [],
    textures: [
      { folder: 'textures', name: model + '-body.png', data: Uint8Array.of(id, 1, 2).buffer },
      { folder: 'textures', name: model + '-face.png', data: Uint8Array.of(0, id, 3, 4, 0).subarray(1, 4) },
    ],
    assets: [{ folder: 'models', name: model + '.glb', data: Uint8Array.of(id).buffer }],
  };
}

function replaceGlobal(t, name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else delete globalThis[name];
  });
}

function fixture(t, { opfs = false } = {}) {
  const decoders = new Map(), offloads = [], writes = [];
  const decode = Promise.withResolvers(), crashWriters = Promise.withResolvers();
  replaceGlobal(t, 'navigator', { hardwareConcurrency: 8, deviceMemory: 8 });
  replaceGlobal(t, 'Worker', class {
    terminate() { this.closed = true; }
    postMessage(request, options) {
      // As in the browser, any transferred buffers are already detached when onerror fires.
      const message = structuredClone(request, Array.isArray(options) ? { transfer: options } : options);
      const { targetCharacter, textures } = message;
      if (textures) {
        offloads.push(this);
        crashWriters.promise.then(() => {
          if (!this.closed) this.onerror({});
        });
      } else {
        decoders.set(targetCharacter, this);
        decode.promise.then(() => {
          if (!this.closed) this.onmessage?.({ data: result(targetCharacter), ports: [] });
        });
      }
    }
  });
  class Directory {}
  const root = opfs ? new Directory() : {};
  let current = true;
  const writer = {
    assertCurrent() {
      if (!current) throw new DOMException('Client changed', 'AbortError');
    },
    write: t.mock.fn(async (folder, name, data) => {
      const bytes = new Uint8Array(data.buffer ?? data, data.byteOffset, data.byteLength);
      // Record completion so a model cannot pass by merely starting its textures first.
      if (folder === 'textures') await nextTurn();
      writes.push([folder, name, [...bytes]]);
      return true;
    }),
  };
  if (opfs) {
    replaceGlobal(t, 'FileSystemDirectoryHandle', Directory);
    writer.getTexturesDir = async () => new Directory();
    decode.resolve();
  }
  const run = model => convertCharacter(root, { name: model + '.eqg' },
    { targetCharacter: model, supplementalTextures: [] }, writer);
  const invalidate = () => {
    current = false;
    releaseCharacterWorker(root);
  };
  t.after(invalidate);
  t.mock.method(console, 'warn', () => {});
  return { run, invalidate, decoders, decode, offloads, crashWriters, writes, writer };
}

for (const failAll of [false, true]) {
  const failure = failAll ? 'all active decoders crash' : 'one pooled decoder crashes';
  test('other archives can finish or fall back when ' + failure, { timeout: 3000 }, async t => {
    const { run, decoders, decode, writes } = fixture(t);
    const pending = Promise.allSettled(models.map(run));
    await nextTurn();
    assert.ok(decoders.size > 1 && decoders.size < models.length, 'expected active and queued decodes');
    const active = new Set(decoders.keys());
    const crashed = failAll ? active : new Set([models[0]]);
    for (const model of crashed) decoders.get(model).onerror({});
    await nextTurn();
    decode.resolve();

    const check = (model, processed) => {
      if (crashed.has(model)) assert.equal(processed, null, model);
      else if (active.has(model)) assert.equal(processed, true, model);
      // Queued and later archives can use a worker or the foreground path.
      else assert.ok(processed === true || processed === null, model);
      const files = writes.filter(([, name]) => name.startsWith(model));
      if (processed === null) assert.deepEqual(files, []);
      else assert.ok(files.some(([, name]) => name === model + '.glb'));
    };
    for (const [i, job] of (await pending).entries()) {
      assert.equal(job.status, 'fulfilled', models[i] + ': ' + job.reason);
      check(models[i], job.value);
    }
    check('pqr', await run('pqr'));
  });
}

for (const errorFirst of [false, true]) {
  const when = errorFirst ? ' after a decoder error' : '';
  test('client invalidation aborts active and queued decodes' + when, { timeout: 3000 }, async t => {
    const { run, invalidate, decoders, writer } = fixture(t);
    const pending = Promise.allSettled(models.map(run));
    await nextTurn();
    assert.ok(decoders.size > 1 && decoders.size < models.length);
    if (errorFirst) decoders.get(models[0]).onerror({});
    invalidate();
    for (const job of await pending) assert.equal(job.reason?.name, 'AbortError');
    assert.equal(writer.write.mock.callCount(), 0);
  });
}

test('OPFS crashes drain queued batches and publish intact page textures before each model', { timeout: 3000 }, async t => {
  const { run, offloads, crashWriters, writes } = fixture(t, { opfs: true });
  const pending = Promise.all(models.map(run));
  await nextTurn();
  assert.ok(offloads.length > 0 && offloads.length < models.length, 'expected active and queued texture writes');
  crashWriters.resolve();
  assert.deepEqual(await pending, models.map(() => true));
  for (const model of models) {
    const id = model.charCodeAt(0);
    const files = writes.filter(([, name]) => name.startsWith(model));
    assert.deepEqual(files.pop(), ['models', model + '.glb', [id]]);
    assert.deepEqual(files.sort(), [
      ['textures', model + '-body.png', [id, 1, 2]],
      ['textures', model + '-face.png', [id, 3, 4]],
    ]);
  }
});

test('client invalidation prevents a page retry even when an OPFS error just fired', { timeout: 3000 }, async t => {
  const { run, invalidate, offloads, writer } = fixture(t, { opfs: true });
  const pending = Promise.allSettled(models.map(run));
  await nextTurn();
  assert.ok(offloads.length > 0 && offloads.length < models.length);
  offloads[0].onerror({});
  invalidate();
  for (const job of await pending) assert.equal(job.reason?.name, 'AbortError');
  assert.equal(writer.write.mock.callCount(), 0);
});

for (const started of [false, true]) {
  const phase = started ? 'writing' : 'starting';
  test('a silent cache writer falls back with intact textures while ' + phase, { timeout: 3000 }, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { run, offloads, writes } = fixture(t, { opfs: true });
    const pending = run('abc');
    await nextTurn();
    if (started) offloads[0].onmessage({ data: 'writing' });
    t.mock.timers.tick(started ? 89999 : 9999);
    await nextTurn();
    assert.equal(offloads[0].closed, undefined);
    assert.equal(writes.length, 0);
    t.mock.timers.tick(1);
    assert.equal(await pending, true);
    assert.ok(offloads[0].closed);
    assert.deepEqual(writes.map(row => row[2]), [[97, 1, 2], [97, 3, 4], [97]]);
    assert.equal(await run('def'), true);
    assert.equal(offloads.length, 1);
  });
}

test('a short synchronous write returns the original PNG for a page retry', async t => {
  const messages = [];
  const scope = { postMessage: data => messages.push(data) };
  const close = t.mock.fn();
  class FileHandle {
    async createSyncAccessHandle() {
      return { truncate() {}, write: () => 1, close };
    }
  }
  replaceGlobal(t, 'self', scope);
  replaceGlobal(t, 'FileSystemFileHandle', FileHandle);
  await import('../src/components/zone/opfs-writer-worker.js');
  const texturesDir = { getFileHandle: async () => new FileHandle() };
  const texture = result('abc').textures[0];
  await scope.onmessage({ data: { texturesDir, textures: [texture] } });
  assert.equal(close.mock.callCount(), 1);
  assert.equal(messages[0], 'writing');
  assert.deepEqual(messages[1].written, []);
  assert.equal(messages[1].fallback[0].data, texture.data);
});
