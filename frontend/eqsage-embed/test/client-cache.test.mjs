import assert from 'node:assert/strict';
import test from 'node:test';
import { globals } from '../sage/lib/globals.js';
import {
  appendObjectMetadata, clearPreviewReadCache, createAssetWriter, deleteEqFileOrFolder,
  getEQDir, getEQFile, getEQFileDirectoryRevision, getEQFileVersion, invalidateClientFiles, writeEQFile,
} from '../sage/lib/util/fileHandler.js';

globalThis.window = { __spireSagePreview: true };
test.after(() => { delete globalThis.window; });

function client(label) {
  const files = new Map([['face.png', label]]);
  const dir = {
    files,
    opens: [],
    reads: [],
    async getDirectoryHandle(name) {
      dir.opens.push(name);
      return dir;
    },
    async getFileHandle(name, options) {
      if (!files.has(name) && !options?.create) throw new Error('Missing');
      return {
        kind: 'file',
        async getFile() {
          return {
            async arrayBuffer() {
              dir.reads.push(name);
              const data = await files.get(name);
              return data instanceof ArrayBuffer ? data.slice(0) : new TextEncoder().encode(data).buffer;
            },
          };
        },
        async createWritable() {
          return {
            write: data => files.set(name, data),
            close() {},
            getWriter: () => ({ releaseLock() {} }),
          };
        },
      };
    },
    async removeEntry(name) { files.delete(name); },
  };
  return dir;
}

test('four cold preview requests share one read and return independent buffers, text and JSON', async () => {
  const text = '{"face":"A"}';
  const root = client(text);
  globals.gameController.rootFileSystemHandle = root;
  const [first, second, decoded, parsed] = await Promise.all([
    getEQFile('textures', 'face.png'),
    getEQFile('textures', 'face.png'),
    getEQFile('textures', 'face.png', 'text'),
    getEQFile('textures', 'face.png', 'json'),
  ]);
  assert.deepEqual(root.reads, ['face.png']);
  assert.deepEqual(root.opens, [globals.root, 'textures']);
  assert.equal(decoded, text);
  assert.deepEqual(parsed, { face: 'A' });
  assert.ok(first instanceof ArrayBuffer && second instanceof ArrayBuffer);
  new Uint8Array(first).fill(0);
  assert.equal(new TextDecoder().decode(second), text);
  new Uint8Array(second).fill(0);
  assert.equal(await getEQFile('textures', 'face.png', 'text'), text);
  assert.equal(root.reads.length, 1);
});

test('different files share directory opens and a failed open or read can be retried', async () => {
  const failure = Promise.withResolvers();
  const root = client(failure.promise);
  globals.gameController.rootFileSystemHandle = root;
  const open = root.getDirectoryHandle;
  root.getDirectoryHandle = async () => { throw new Error('Offline'); };
  assert.deepEqual(await Promise.all([getEQDir('textures'), getEQDir('data')]), [null, null]);
  root.getDirectoryHandle = open;
  const read = () => getEQFile('textures', 'face.png', 'text');
  const results = Promise.all([
    assert.rejects(read(), /Read failed/),
    assert.rejects(read(), /Read failed/),
    getEQFile('textures', 'missing.png'),
    getEQFile('data', 'missing.json'),
  ]);
  await new Promise(resolve => setImmediate(resolve));
  failure.reject(new Error('Read failed'));
  const [, , missing, other] = await results;
  assert.equal(missing, false);
  assert.equal(other, false);
  assert.deepEqual(root.opens, [globals.root, 'textures', 'data']);
  assert.deepEqual(root.reads, ['face.png']);
  root.files.set('face.png', 'restored');
  assert.equal(await read(), 'restored');
  root.files.set('missing.png', 'found');
  assert.equal(await getEQFile('textures', 'missing.png', 'text'), 'found');
});

test('identically named files, indexes and model sources stay with the selected client', async () => {
  const first = client('A');
  const next = client('B');
  globals.gameController.rootFileSystemHandle = first;
  const initial = getEQFileDirectoryRevision('textures');
  const conversion = createAssetWriter(first);
  assert.equal(await getEQFile('textures', 'face.png', 'text'), 'A');
  await appendObjectMetadata('actor', 'zone-a.s3d');
  globals.gameController.rootFileSystemHandle = next;
  assert.throws(() => conversion.write('textures', 'face.png', 'old'), { name: 'AbortError' });
  assert.throws(() => conversion.appendObjectMetadata('actor', 'zone-a.s3d'), { name: 'AbortError' });
  assert.equal(await getEQFile('textures', 'face.png', 'text'), 'B');
  assert.notEqual(getEQFileDirectoryRevision('textures'), initial);
  await writeEQFile('textures', 'face.png', 'new');
  await appendObjectMetadata('actor', 'zone-b.s3d');
  assert.equal(next.files.get('face.png'), 'new');
  assert.equal(first.files.get('face.png'), 'A');
  assert.equal(JSON.parse(next.files.get('objectPaths.json')).ACTOR, 'zone-b.s3d');
  assert.equal(JSON.parse(first.files.get('objectPaths.json')).ACTOR, 'zone-a.s3d');
});

test('derived texture data survives unrelated conversions and expires on replacement or client switch', async () => {
  const first = client('A');
  globals.gameController.rootFileSystemHandle = first;
  const version = () => getEQFileVersion('textures', 'face.png');
  const original = version();
  await writeEQFile('textures', 'other.png', 'new');
  assert.equal(version(), original);
  assert.notEqual(getEQFileVersion('models', 'face.png'), original);
  globals.gameController.rootFileSystemHandle = client('B');
  assert.notEqual(version(), original);
  globals.gameController.rootFileSystemHandle = first;
  await writeEQFile('textures', 'face.png', 'changed');
  const replacement = version();
  assert.notEqual(replacement, original);
  await deleteEqFileOrFolder('textures', 'face.png');
  const removed = version();
  assert.notEqual(removed, replacement);
  clearPreviewReadCache();
  assert.notEqual(version(), removed);
});

test('explicit Reload opens restored files and invalidates derived data on the same directory handle', async () => {
  const root = client('old');
  globals.gameController.rootFileSystemHandle = root;
  const read = () => getEQFile('textures', 'face.png', 'text');
  assert.equal(await read(), 'old');
  const version = getEQFileVersion('textures', 'face.png');
  const index = getEQFileDirectoryRevision('textures');
  root.files.set('face.png', 'new');
  invalidateClientFiles(root);
  assert.equal(await read(), 'new');
  assert.notEqual(getEQFileVersion('textures', 'face.png'), version);
  assert.notEqual(getEQFileDirectoryRevision('textures'), index);
});

test('an old read completing late cannot change the current client or resurrect a deleted texture', async () => {
  const first = client('A');
  const next = client('B');
  let release;
  first.files.set('late.png', new Promise(resolve => { release = resolve; }));
  next.files.set('late.png', 'next');
  globals.gameController.rootFileSystemHandle = first;
  const earlier = getEQFile('textures', 'late.png', 'text');
  globals.gameController.rootFileSystemHandle = next;
  assert.equal(await getEQFile('textures', 'late.png', 'text'), 'next');
  release('old');
  assert.equal(await earlier, 'old');
  assert.equal(await getEQFile('textures', 'late.png', 'text'), 'next');
  const revision = getEQFileDirectoryRevision('textures');
  await deleteEqFileOrFolder('textures', 'late.png');
  assert.notEqual(getEQFileDirectoryRevision('textures'), revision);
  assert.equal(await getEQFile('textures', 'late.png', 'text'), false);
});

test('a texture read that overlaps a replacement cannot overwrite the new pixels', async () => {
  const root = client('A');
  globals.gameController.rootFileSystemHandle = root;
  let release;
  root.files.set('face.png', new Promise(resolve => { release = resolve; }));
  const reading = getEQFile('textures', 'face.png', 'text');
  await new Promise(resolve => setImmediate(resolve));
  await writeEQFile('textures', 'face.png', 'new');
  release('previous');
  assert.equal(await reading, 'previous');
  assert.equal(await getEQFile('textures', 'face.png', 'text'), 'new');
  assert.deepEqual(root.reads, ['face.png']);
});

for (const [action, invalidate] of [
  ['clear', () => clearPreviewReadCache()],
  ['delete', () => deleteEqFileOrFolder('textures', 'face.png')],
  ['write in the same directory', () => writeEQFile('textures', 'other.png', 'other')],
]) {
  test(`a late read after a ${action} cannot replace or untrack the next read`, async () => {
    const old = Promise.withResolvers();
    const next = Promise.withResolvers();
    const root = client(old.promise);
    globals.gameController.rootFileSystemHandle = root;
    const read = () => getEQFile('textures', 'face.png', 'text');
    const earlier = read();
    await new Promise(resolve => setImmediate(resolve));
    await invalidate();
    root.files.set('face.png', next.promise);
    const current = read();
    old.resolve('old');
    assert.equal(await earlier, 'old');
    const joined = read();
    next.resolve('new');
    assert.deepEqual(await Promise.all([current, joined]), ['new', 'new']);
    assert.equal(await read(), 'new');
    assert.deepEqual(root.reads, ['face.png', 'face.png']);
  });
}

test('GLBs, archives and non-preview reads bypass sharing and retention', async () => {
  const root = client('A');
  globals.gameController.rootFileSystemHandle = root;
  const check = async name => {
    root.files.set(name, 'old');
    const read = () => getEQFile('root', name, 'text');
    await Promise.all([read(), read()]);
    root.files.set(name, 'new');
    assert.equal(await read(), 'new');
    assert.equal(root.reads.filter(file => file === name).length, 3);
  };
  for (const name of ['head.GLB', 'zone.s3d', 'zone.EQG', 'zone.pfs']) await check(name);
  window.__spireSagePreview = false;
  try {
    await check('face.png');
  } finally {
    window.__spireSagePreview = true;
  }
});

test('preview reads keep at most 32 MiB and skip entries over 4 MiB', async () => {
  const limit = 4 * 1024 * 1024;
  const pixels = new ArrayBuffer(limit);
  const root = client(new ArrayBuffer(limit + 1));
  globals.gameController.rootFileSystemHandle = root;
  const read = name => getEQFile('textures', name);
  await read('face.png');
  await read('face.png');
  assert.deepEqual(root.reads, ['face.png', 'face.png']);
  for (let i = 0; i < 8; i++) {
    root.files.set(`${i}.png`, pixels);
    await read(`${i}.png`);
  }
  // Touch the oldest entry so adding the ninth evicts 1.png instead.
  await read('0.png');
  root.files.set('8.png', pixels);
  await read('8.png');
  await read('0.png');
  await read('1.png');
  assert.equal(root.reads.filter(name => name === '0.png').length, 1);
  assert.equal(root.reads.filter(name => name === '1.png').length, 2);
});
