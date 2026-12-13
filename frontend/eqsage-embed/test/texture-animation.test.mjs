import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTextureAnimationFrames } from '../src/viewer/helpers/textureAnimation.js';

test('a reversing water sequence loads each texture once and retains the original timing', async () => {
  const names = ['W1', 'W2.bmp', 'W3.dds', 'w2', 'w1.png', '../outside', 'missing', 'missing'];
  const reads = [];
  const base = { name: 'first' };
  const textures = await loadTextureAnimationFrames(names, base, async (name) => {
    reads.push(name);
    return name === 'missing' ? null : { name };
  });
  assert.deepEqual(reads, ['w2', 'w3', 'missing']);
  assert.deepEqual(textures.map(t => t?.name ?? null), ['first', 'w2', 'w3', 'w2', 'first', null, null, null]);
  assert.equal(textures[4], base);
  assert.equal(textures[3], textures[1]);
});
