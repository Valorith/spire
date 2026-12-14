import test from 'node:test';
import assert from 'node:assert/strict';
import { processImageBatches } from '../src/util/image/image-batches.js';

const normalize = name => name.toLowerCase().split('.')[0];
const image = name => ({ name, data: { byteLength: name === 'large' ? 1048576 : 1024 } });

test('a texture batch needs a positive concurrency limit', async () => {
  await assert.rejects(processImageBatches([image('a')], normalize, () => {}, 0), RangeError);
});

test('texture batches preserve replacement order, bound concurrency and isolate large decodes', async () => {
  const sources = ['a', 'b', 'c', 'd', 'e', 'large', 'W1.bmp', 'w1.dds', 'f'].map(image);
  const pending = new Set();
  const writes = [];
  let peak = 0;
  await processImageBatches(sources, normalize, async ({ name }) => {
    assert.ok(!pending.has(normalize(name)) && !pending.has('large'));
    if (name === 'large') assert.equal(pending.size, 0);
    pending.add(normalize(name));
    peak = Math.max(peak, pending.size);
    await Promise.resolve();
    writes.push(name);
    pending.delete(normalize(name));
  });
  assert.equal(peak, 4);
  assert.deepEqual(writes, sources.map(item => item.name));
});

test('a failed texture waits for in-flight writes and stops before the next batch', async () => {
  const writes = [];
  await assert.rejects(processImageBatches(['a', 'b', 'c'].map(image), normalize, async ({ name }) => {
    if (name === 'a') throw new Error('cannot decode');
    await new Promise(resolve => setTimeout(resolve, 5));
    writes.push(name);
  }, 2), /cannot decode/);
  assert.deepEqual(writes, ['b']);
});
