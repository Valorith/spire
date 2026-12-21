import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';

// Keep the real queue, source ordering and asset writer. Only replace the
// decoder and the race catalogue so that all sources come from the fixture.
const stubs = {
  '../../viewer/common/raceModelMetadata.json': 'export default {}',
  '../../viewer/common/raceAppearancePolicies.json': 'export const classicFaceModels = []',
  'sage-core/model/file-handle': `
    export class EQFileHandle {
      constructor(name, files, root, settings, options) {
        this.process = () => root.convert(name, options.assetWriter);
      }
      initialize() {}
    }`,
};
const hooks = registerHooks({
  resolve(id, context, next) {
    if (stubs[id]) return { url: 'data:text/javascript,' + encodeURIComponent(stubs[id]), shortCircuit: true };
    if ((id.startsWith('sage-core/') || id.endsWith('/raceModelResolution')) && !id.endsWith('.js')) id += '.js';
    return next(id, context);
  },
});
const { processCharacterModelArchive, invalidateArchiveListing } = await import('../src/components/zone/processZone.js');
// The foreground decoder is imported only on the first conversion.
test.after(() => hooks.deregister());

function fixture(t, files = ['abc.eqg', 'other.eqg']) {
  const root = {
    values: () => files.map(name => ({ kind: 'file', name, getFile: () => root.open(name) })),
    open: t.mock.fn(async name => ({ name })),
    convert: t.mock.fn(async () => true),
    invalidateListing: t.mock.fn(),
  };
  globalThis.window = { __spireSagePreview: true, __spireSageRootFileSystemHandle: root };
  t.after(() => { delete globalThis.window; });
  const load = ({
    model = 'abc', sources = [model + '.eqg'], forceReload = false, stopAfterFirstSuccessfulSource = false,
  } = {}) => processCharacterModelArchive(model, { forceReload }, root, null, sources, { stopAfterFirstSuccessfulSource });
  const conversions = () => root.convert.mock.calls.map(call => call.arguments[0]);
  return { root, load, conversions };
}

test('identical forced refreshes share pending work, but a later refresh converts again', async t => {
  const { load, conversions } = fixture(t);
  const refresh = () => load({ forceReload: true });
  assert.deepEqual(await Promise.all([refresh(), refresh(), load()]), [true, true, true]);
  assert.equal(await load(), true);
  assert.deepEqual(conversions(), ['abc']);
  assert.equal(await refresh(), true);
  assert.deepEqual(conversions(), ['abc', 'abc']);
});

test('overlapping forced requests share only the source they have in common', async t => {
  const { load, conversions } = fixture(t);
  assert.deepEqual(await Promise.all([
    load({ forceReload: true }),
    load({ forceReload: true, sources: ['abc.eqg', 'other.eqg'] }),
  ]), [true, true]);
  assert.deepEqual(conversions(), ['abc', 'other']);
});

test('a completed lookup skips archive family reads until the directory listing changes', async t => {
  const sources = ['zone_chr.s3d'];
  const { root, load, conversions } = fixture(t, sources);
  assert.equal(await load({ sources }), true);
  const reads = root.open.mock.callCount();
  assert.ok(reads > 0);
  assert.equal(await load({ sources }), true);
  assert.equal(root.open.mock.callCount(), reads);
  root.values = () => [];
  invalidateArchiveListing(root);
  assert.equal(await load({ sources }), false);
  assert.deepEqual(conversions(), ['zone_chr']);
});

test('a completed lookup reuses converted sources without hiding alternate sources or a full scan', async t => {
  const { load, conversions } = fixture(t);
  const sources = ['abc.eqg', 'other.eqg'];
  assert.equal(await load(), true);
  assert.equal(await load({ sources, stopAfterFirstSuccessfulSource: true }), true);
  assert.deepEqual(conversions(), ['abc']);
  assert.equal(await load({ sources }), true);
  assert.deepEqual(conversions(), ['abc', 'other']);
  assert.equal(await load({ sources: ['other.eqg'] }), true);
  assert.deepEqual(conversions(), ['abc', 'other']);
});

test('a conversion miss can be retried without forcing a refresh', async t => {
  const { root, load, conversions } = fixture(t);
  root.convert.mock.mockImplementationOnce(async () => false);
  assert.equal(await load(), false);
  assert.equal(await load(), true);
  assert.equal(await load(), true);
  assert.deepEqual(conversions(), ['abc', 'abc']);
});

test('a directory refresh cancels a fallback scan with no known source', async t => {
  const { root, load, conversions } = fixture(t, []);
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  root.values = async function* () {
    started.resolve();
    await resume.promise;
  };
  const scan = () => load({ sources: [] });
  const stale = scan();
  await started.promise;
  invalidateArchiveListing(root);
  root.values = () => [{ kind: 'file', name: 'abc.eqg', getFile: () => root.open('abc.eqg') }];
  const fresh = scan();
  resume.resolve();
  await assert.rejects(stale, { name: 'AbortError' });
  assert.equal(await fresh, true);
  assert.equal(await scan(), true);
  assert.deepEqual(conversions(), ['abc']);
});

test('a failed conversion rejects all waiters and leaves the queue available for retry', async t => {
  const { root, load, conversions } = fixture(t);
  t.mock.method(console, 'warn', () => {});
  root.convert.mock.mockImplementationOnce(async () => { throw new Error('conversion failed'); });
  await Promise.all([assert.rejects(load(), /conversion failed/), assert.rejects(load(), /conversion failed/)]);
  assert.equal(await load(), true);
  assert.deepEqual(conversions(), ['abc', 'abc']);
});

test('a failed foreground write cannot poison the completed archive cache', async t => {
  const { root, load, conversions } = fixture(t);
  t.mock.method(console, 'warn', () => {});
  root.getDirectoryHandle = async () => root;
  root.getFileHandle = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
  root.convert.mock.mockImplementationOnce(async (name, writer) => {
    await writer.write('models', name + '.glb', new Uint8Array(1));
    return true;
  });
  await assert.rejects(load(), /Cannot cache abc.glb/);
  assert.equal(await load(), true);
  assert.deepEqual(conversions(), ['abc', 'abc']);
});

test('a failed source does not prevent a successful alternate conversion', async t => {
  const { root, load, conversions } = fixture(t);
  t.mock.method(console, 'warn', () => {});
  root.convert.mock.mockImplementationOnce(async () => { throw new Error('bad archive'); });
  assert.equal(await load({ sources: ['abc.eqg', 'other.eqg'] }), true);
  assert.deepEqual(conversions(), ['abc', 'other']);
});

test('invalidating the listing aborts active and queued work while a replacement can proceed', async t => {
  const { root, load, conversions } = fixture(t);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  root.convert.mock.mockImplementationOnce((name, writer) => {
    started.resolve(writer);
    return release.promise;
  });
  const active = load();
  const writer = await started.promise;
  const next = () => load({ sources: ['other.eqg'] });
  const queued = next();
  invalidateArchiveListing(root);
  const replacement = next();
  release.resolve(true);
  const [, , result] = await Promise.all([
    assert.rejects(active, { name: 'AbortError' }),
    assert.rejects(queued, { name: 'AbortError' }),
    replacement,
  ]);
  assert.throws(() => writer.assertCurrent(), { name: 'AbortError' });
  assert.equal(result, true);
  assert.equal(await next(), true);
  assert.equal(root.invalidateListing.mock.callCount(), 1);
  assert.deepEqual(conversions(), ['abc', 'other']);
});

function workerFixture(t, { sidecar, fallback, crash, cores = 4 } = {}) {
  const original = globalThis.Worker;
  const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    value: { hardwareConcurrency: cores, deviceMemory: 8 },
    configurable: true,
    writable: true,
  });
  const gates = new Map();
  const pending = [];
  // Drain even on a failed assertion, before fixture removes the active root.
  t.after(async () => {
    invalidateArchiveListing(root);
    for (const gate of gates.values()) gate.resolve();
    if (original === undefined) delete globalThis.Worker;
    else globalThis.Worker = original;
    if (origNav) Object.defineProperty(globalThis, 'navigator', origNav);
    else delete globalThis.navigator;
    await Promise.allSettled(pending);
  }, { timeout: 1000 });
  const { root, load, conversions } = fixture(t, ['abc.eqg', 'def.eqg', 'ghi.eqg']);
  const workers = new Set();
  const decoded = [], writes = [], completed = [];
  const asset = (folder, name) => ({ folder, name, data: new ArrayBuffer(1) });
  globalThis.Worker = class {
    terminate() {}
    postMessage({ fileName }) {
      workers.add(this);
      const model = fileName.slice(0, -4);
      decoded.push(model);
      if (model === crash) {
        queueMicrotask(() => this.onerror?.({}));
        return;
      }
      const assets = [asset('models', model + '.glb')];
      if (model === sidecar) assets.push(asset('data', model + '-animations.json'));
      const data = model === fallback ? { error: 'decode failed' } : {
        processed: true, textures: [asset('textures', model + '.png')], assets, metadata: [],
      };
      queueMicrotask(() => this.onmessage?.({ data, ports: [] }));
    }
  };
  root.getDirectoryHandle = async () => root;
  root.getFileHandle = async name => ({
    createWritable: async () => ({
      write() { writes.push(name); },
      getWriter: () => ({ releaseLock() {} }),
      async close() {
        const gate = gates.get(name);
        if (!gate) return;
        gate.start();
        try { await gate.promise; } finally { gates.delete(name); }
      },
    }),
  });
  const pause = name => {
    const gate = Promise.withResolvers();
    const started = Promise.withResolvers();
    gates.set(name, { ...gate, start: started.resolve });
    // Let the worker reply and all unblocked promise handlers run before checking order.
    return { ...gate, started: started.promise.then(() => nextTurn()) };
  };
  const run = (model, forceReload = false) => {
    const request = load({ model, forceReload }).then(result => {
      completed.push(model);
      return result;
    });
    pending.push(request);
    return request;
  };
  return { root, run, pause, workers, decoded, writes, completed, conversions };
}

test('one worker decodes one archive ahead while callers wait for their own writes', { timeout: 3000 }, async t => {
  const { run, pause, workers, decoded, writes, completed } = workerFixture(t);
  const first = pause('abc.png');
  const second = pause('def.glb');
  const a = run('abc'), b = run('def'), c = run('ghi');
  await first.started;
  const refresh = run('def', true);
  await nextTurn();
  assert.deepEqual(decoded, ['abc', 'def']);
  assert.deepEqual(writes, ['abc.png']);
  assert.deepEqual(completed, []);

  first.resolve();
  await second.started;
  assert.deepEqual(decoded, ['abc', 'def', 'ghi']);
  assert.deepEqual(writes, ['abc.png', 'abc.glb', 'def.png', 'def.glb']);
  assert.deepEqual(completed, ['abc']);
  second.resolve();
  assert.deepEqual(await Promise.all([a, b, c, refresh]), [true, true, true, true]);
  assert.deepEqual(writes, ['abc.png', 'abc.glb', 'def.png', 'def.glb', 'ghi.png', 'ghi.glb']);
  assert.equal(workers.size, 1);
});

test('animation sidecars close before the next archive can decode', { timeout: 3000 }, async t => {
  const { run, pause, decoded } = workerFixture(t, { sidecar: 'abc' });
  const sidecar = pause('abc-animations.json');
  const requests = [run('abc'), run('def')];
  await sidecar.started;
  assert.deepEqual(decoded, ['abc']);
  sidecar.resolve();
  assert.deepEqual(await Promise.all(requests), [true, true]);
  assert.deepEqual(decoded, ['abc', 'def']);
});

test('a failed texture write preserves publication order and allows retry', { timeout: 3000 }, async t => {
  t.mock.method(console, 'warn', () => {});
  const { run, pause, writes, decoded } = workerFixture(t);
  const first = pause('abc.png');
  const a = run('abc'), b = run('def'), c = run('ghi');
  await first.started;
  assert.deepEqual(decoded, ['abc', 'def']);
  assert.deepEqual(writes, ['abc.png']);
  first.reject(new Error('write failed'));
  await assert.rejects(a, /write failed/);
  assert.deepEqual(await Promise.all([b, c]), [true, true]);
  assert.deepEqual(writes, ['abc.png', 'def.png', 'def.glb', 'ghi.png', 'ghi.glb']);
  assert.equal(await run('abc'), true);
  assert.deepEqual(decoded, ['abc', 'def', 'ghi', 'abc']);
});

test('invalidation discards stale results and drains the active write before replacement', { timeout: 3000 }, async t => {
  const { root, run, pause, decoded, writes, conversions } = workerFixture(t);
  const first = pause('abc.png');
  const stale = Promise.allSettled([run('abc'), run('def'), run('ghi')]);
  await first.started;
  assert.deepEqual(decoded, ['abc', 'def']);
  invalidateArchiveListing(root);
  const replacement = run('def');
  await nextTurn();
  assert.deepEqual(writes, ['abc.png']);
  first.resolve();
  for (const result of await stale) assert.equal(result.reason?.name, 'AbortError');
  assert.equal(await replacement, true);
  assert.deepEqual(decoded, ['abc', 'def', 'def']);
  assert.deepEqual(writes, ['abc.png', 'def.png', 'def.glb']);
  assert.deepEqual(conversions(), []);
});

for (const model of ['absent', 'def']) {
  test('directory change cancels a pending ' + (model === 'def' ? 'read error' : 'miss'), { timeout: 3000 }, async t => {
    const { root, run, pause, decoded } = workerFixture(t);
    const first = pause('abc.png');
    const active = run('abc');
    await first.started;
    if (model === 'def') root.open.mock.mockImplementationOnce(async () => { throw new Error('read failed'); });
    const stale = Promise.allSettled([active, run(model)]);
    await nextTurn();
    invalidateArchiveListing(root);
    const replacement = run('ghi');
    first.resolve();
    for (const result of await stale) assert.equal(result.reason?.name, 'AbortError');
    assert.equal(await replacement, true);
    assert.deepEqual(decoded, ['abc', 'ghi']);
  });
}

test('a decoder fallback waits for prior writes and finishes before a third decode', { timeout: 3000 }, async t => {
  t.mock.method(console, 'warn', () => {});
  const { root, run, pause, decoded, writes, conversions } = workerFixture(t, { fallback: 'def' });
  root.convert.mock.mockImplementationOnce((name, writer) => writer.write('models', name + '.glb', new ArrayBuffer(1)));
  const first = pause('abc.png');
  const foreground = pause('def.glb');
  const requests = [run('abc'), run('def'), run('ghi')];
  await first.started;
  assert.deepEqual(decoded, ['abc', 'def']);
  assert.deepEqual(conversions(), []);
  first.resolve();
  await foreground.started;
  assert.deepEqual(decoded, ['abc', 'def']);
  assert.deepEqual(writes, ['abc.png', 'abc.glb', 'def.glb']);
  foreground.resolve();
  assert.deepEqual(await Promise.all(requests), [true, true, true]);
  assert.deepEqual(conversions(), ['def']);
  assert.deepEqual(writes, ['abc.png', 'abc.glb', 'def.glb', 'ghi.png', 'ghi.glb']);
});

test('a foreground retry waits for pooled writes and blocks later decoders until it finishes', { timeout: 3000 }, async t => {
  const { root, run, pause, decoded, writes, conversions } = workerFixture(t, { cores: 8, crash: 'def' });
  root.convert.mock.mockImplementationOnce(async (name, writer) => {
    await writer.write('textures', 'abc.png', new ArrayBuffer(1));
    return writer.write('models', name + '.glb', new ArrayBuffer(1));
  });
  const shared = pause('abc.png');
  const foreground = pause('def.glb');
  const first = run('abc'), retry = run('def');
  await shared.started;
  assert.deepEqual(decoded, ['abc', 'def']);
  assert.deepEqual(conversions(), []);
  shared.resolve();
  await foreground.started;
  const later = run('ghi');
  await nextTurn();
  assert.deepEqual(decoded, ['abc', 'def']);
  assert.deepEqual(writes, ['abc.png', 'abc.glb', 'abc.png', 'def.glb']);
  foreground.resolve();
  assert.deepEqual(await Promise.all([first, retry, later]), [true, true, true]);
  assert.deepEqual(conversions(), ['def']);
  assert.deepEqual(decoded, ['abc', 'def', 'ghi']);
});

test('simultaneous decoder failures retry one at a time without waiting on each other', { timeout: 3000 }, async t => {
  t.mock.method(console, 'warn', () => {});
  const { root, run, pause, conversions } = workerFixture(t, { cores: 8, crash: 'def', fallback: 'ghi' });
  let busy = false;
  root.convert.mock.mockImplementation(async (name, writer) => {
    assert.equal(busy, false);
    busy = true;
    await nextTurn();
    const written = await writer.write('models', name + '.glb', new ArrayBuffer(1));
    busy = false;
    return written;
  });
  const active = pause('abc.png');
  const requests = [run('abc'), run('def'), run('ghi')];
  await active.started;
  assert.deepEqual(conversions(), []);
  active.resolve();
  assert.deepEqual(await Promise.all(requests), [true, true, true]);
  assert.deepEqual(conversions().sort(), ['def', 'ghi']);
});

test('a directory change cancels a foreground retry waiting on a pooled write', { timeout: 3000 }, async t => {
  const { root, run, pause, conversions } = workerFixture(t, { cores: 8, crash: 'def' });
  const active = pause('abc.png');
  const stale = Promise.allSettled([run('abc'), run('def')]);
  await active.started;
  invalidateArchiveListing(root);
  const replacement = run('ghi');
  active.resolve();
  for (const result of await stale) assert.equal(result.reason?.name, 'AbortError');
  assert.deepEqual(conversions(), []);
  assert.equal(await replacement, true);
});

test('multi-worker pool decodes independent archives concurrently and aborts all workers on invalidation', { timeout: 3000 }, async t => {
  const { root, run, pause, workers, decoded, writes } = workerFixture(t, { cores: 8 });
  const gate = pause('abc.png');
  const a = run('abc'), b = run('def'), c = run('ghi');
  await gate.started;
  assert.deepEqual(decoded, ['abc', 'def', 'ghi']);
  assert.ok(workers.size >= 2 && workers.size <= 4);
  gate.resolve();
  assert.deepEqual(await Promise.all([a, b, c]), [true, true, true]);
  for (const name of ['abc.png', 'abc.glb', 'def.png', 'def.glb', 'ghi.png', 'ghi.glb']) {
    assert.ok(writes.includes(name), `missing write ${name}`);
  }
  assert.ok(writes.indexOf('abc.png') < writes.indexOf('abc.glb'));
  assert.ok(writes.indexOf('def.png') < writes.indexOf('def.glb'));
  assert.ok(writes.indexOf('ghi.png') < writes.indexOf('ghi.glb'));

  // Invalidation aborts in-flight work across the pool and lets replacements proceed.
  const staleGate = pause('abc.png');
  const stale = run('abc', true);
  await staleGate.started;
  invalidateArchiveListing(root);
  staleGate.resolve();
  await assert.rejects(stale, { name: 'AbortError' });
  assert.equal(await run('def', true), true);
});
