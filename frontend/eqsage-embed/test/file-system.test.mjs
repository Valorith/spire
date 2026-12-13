import assert from 'node:assert/strict';
import test from 'node:test';

const folder = 'client/eqsage/textures';
const file = name => ({ name, path: folder + '/' + name, isFile: true });
const bridge = {};
globalThis.window = { electronAPI: {}, electronFS: bridge, __spireSageDisableHostZoom: true };
const { createDirectoryHandle } = await import('../sage/lib/util/fileSystem.js');
delete globalThis.window;

async function save(dir, name) {
  const handle = await dir.getFileHandle(name, { create: true });
  const writer = await handle.createWritable();
  await writer.write(new Uint8Array([1]));
  await writer.close();
}

test('a completed write survives an older directory listing that is still in progress', async () => {
  const dir = createDirectoryHandle(folder);
  let resolve;
  bridge.readDir = () => new Promise(done => { resolve = done; });
  bridge.writeFile = async () => {};
  const initial = dir.getFileHandle('a.png');
  await save(dir, 'b.png');
  resolve([file('a.png')]);
  await initial;
  assert.equal((await dir.getFileHandle('B.png')).name, 'b.png');
});

test('retry ignores a stale directory listing that completes after the new one', async () => {
  const dir = createDirectoryHandle(folder + '/retry');
  let resolveOld;
  let calls = 0;
  bridge.readDir = () => ++calls === 1
    ? new Promise(resolve => { resolveOld = resolve; })
    : Promise.resolve([file('restored.s3d')]);

  const old = dir.getFileHandle('original.s3d');
  dir.invalidateListing();
  const restored = await dir.getFileHandle('restored.s3d');
  resolveOld([file('original.s3d')]);
  await old;
  assert.equal((await dir.getFileHandle('RESTORED.S3D')).name, restored.name);
  assert.equal(calls, 2);
});

test('directory iteration stays stable across writes, case changes, failed writes and deletions', async () => {
  const dir = createDirectoryHandle(folder + '/batch');
  let reads = 0;
  bridge.readDir = async path => {
    reads++;
    return ['a.png', 'B.png'].map(name => ({ name, path: path + '/' + name, isFile: true }));
  };
  bridge.writeFile = async path => {
    if (path.endsWith('/failed.png')) throw new Error('failed write');
  };
  bridge.deleteFile = async () => {};
  const iterator = dir.entries();
  assert.equal((await iterator.next()).value[0], 'a.png');
  await Promise.all(['b.png', 'c.png', 'd.png'].map(name => save(dir, name)));
  assert.equal((await iterator.next()).value[0], 'B.png');
  assert.equal((await iterator.next()).done, true);
  assert.equal((await dir.getFileHandle('B.png')).name, 'b.png');
  await assert.rejects(save(dir, 'failed.png'), /failed write/);
  await dir.removeEntry('a.png');
  await assert.rejects(dir.getFileHandle('A.png'), { name: 'NotFoundError' });
  const files = [];
  for await (const item of dir.values()) files.push(item.name);
  assert.deepEqual(files, ['b.png', 'c.png', 'd.png']);
  assert.equal(reads, 1);
});
