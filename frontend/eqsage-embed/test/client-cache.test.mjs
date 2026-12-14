import assert from 'node:assert/strict';
import test from 'node:test';
import { globals } from '../sage/lib/globals.js';
import {
  appendObjectMetadata, createAssetWriter, deleteEqFileOrFolder, getEQFile, getEQFileDirectoryRevision, writeEQFile,
} from '../sage/lib/util/fileHandler.js';

globalThis.window = { __spireSagePreview: true };
test.after(() => { delete globalThis.window; });

function client(label) {
  const files = new Map([['face.png', label]]);
  const dir = {
    files,
    async getDirectoryHandle() { return dir; },
    async getFileHandle(name, options) {
      if (!files.has(name) && !options?.create) throw new Error('Missing');
      return {
        kind: 'file',
        async getFile() {
          return { arrayBuffer: async () => new TextEncoder().encode(await files.get(name)).buffer };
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
});
