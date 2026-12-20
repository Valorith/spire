import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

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
  const load = ({ sources = ['abc.eqg'], forceReload = false, stopAfterFirstSuccessfulSource = false } = {}) =>
    processCharacterModelArchive('abc', { forceReload }, root, null, sources, { stopAfterFirstSuccessfulSource });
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
