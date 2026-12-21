import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createAssetWriter, getEQFile, takeHandoffLiveModel, writeEQFile,
} from '../sage/lib/util/fileHandler.js';

function client() {
  return {
    async getDirectoryHandle() { return this; },
    async getFileHandle() {
      return { createWritable: async () => ({ write() {}, close: this.close }) };
    },
    close() {},
  };
}

test.beforeEach(t => {
  globalThis.window = { __spireSagePreview: true, __spireSageRootFileSystemHandle: client() };
  t.after(() => { delete globalThis.window; });
});

test('a full model rewrite without a compact replacement drops only its stale Live handoff', async () => {
  const writer = createAssetWriter();
  await writer.write('models', 'hum.glb', new ArrayBuffer(10));
  writer.setLiveModelHandoff('hum.glb', new ArrayBuffer(5), true);
  const other = new ArrayBuffer(6);
  writer.setLiveModelHandoff('huf.glb', other, false);

  const replacement = new ArrayBuffer(12);
  await writeEQFile('models', 'hum.glb', replacement);
  assert.equal(takeHandoffLiveModel('hum.glb'), null);
  assert.equal(await getEQFile('models', 'hum.glb'), replacement);
  assert.deepEqual(takeHandoffLiveModel('huf.glb'), { buffer: other, fullyHydrated: false });
});

test('a model too large for a full handoff still invalidates the old compact model', async () => {
  const writer = createAssetWriter();
  writer.setLiveModelHandoff('hum.glb', new ArrayBuffer(5), true);
  await writer.write('models', 'hum.glb', new ArrayBuffer(24 * 1024 * 1024 + 1));
  assert.equal(takeHandoffLiveModel('hum.glb'), null);
});

test('a replacement compact model survives a failed rewrite and is consumed once', async () => {
  const writer = createAssetWriter();
  writer.setLiveModelHandoff('hum.glb', new ArrayBuffer(5), false);
  const full = new ArrayBuffer(12);
  const compact = new ArrayBuffer(6);
  await writer.write('models', 'hum.glb', full);
  writer.setLiveModelHandoff('hum.glb', compact, true);
  window.__spireSageRootFileSystemHandle.close = () => { throw new Error('close failed'); };
  await assert.rejects(writer.write('models', 'hum.glb', new ArrayBuffer(14)), /close failed/);
  assert.equal(await getEQFile('models', 'hum.glb'), full);
  assert.deepEqual(takeHandoffLiveModel('hum.glb'), { buffer: compact, fullyHydrated: true });
  assert.equal(takeHandoffLiveModel('hum.glb'), null);
});

test('a late model rewrite clears the compact handoff only for the client that started it', async () => {
  const first = window.__spireSageRootFileSystemHandle;
  const writer = createAssetWriter();
  writer.setLiveModelHandoff('hum.glb', new ArrayBuffer(5), true);
  const replacement = new ArrayBuffer(12);
  const pending = writer.write('models', 'hum.glb', replacement);

  window.__spireSageRootFileSystemHandle = client();
  const current = new ArrayBuffer(7);
  createAssetWriter().setLiveModelHandoff('hum.glb', current, false);
  await pending;
  assert.deepEqual(takeHandoffLiveModel('hum.glb'), { buffer: current, fullyHydrated: false });
  window.__spireSageRootFileSystemHandle = first;
  assert.equal(takeHandoffLiveModel('hum.glb'), null);
  assert.equal(await getEQFile('models', 'hum.glb'), replacement);
});
