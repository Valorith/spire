import assert from 'node:assert/strict';
import test from 'node:test';
import { Document, WebIO } from '@gltf-transform/core';
import { writeAnimationChannels } from '../sage/lib/util/animation-channels.js';

function track(times, scale = 1, x = 0) {
  return {
    input: times,
    scale: times.flatMap(() => [scale, scale, scale]),
    rotation: times.flatMap(() => [0, 0, 0, 1]),
    translation: times.flatMap(() => [x, 1, 0]),
  };
}

test('character clips share exact samples only, preserving per-bone channels after GLB round trip', async () => {
  const doc = new Document();
  doc.createBuffer();
  const scene = doc.createScene();
  const tracks = new Map([
    ['a', track([0, .25])],
    ['b', track([0, .25], 1, 4)],
    ['c', track([0, .25], 2)],
    ['d', track([0, .5], 2)],
    ['e', track([0])],
  ].map(([name, values]) => {
    const node = doc.createNode(name);
    scene.addChild(node);
    return [node, values];
  }));
  const outputs = new Map();
  for (const name of ['walk', 'death']) {
    writeAnimationChannels(doc, doc.createAnimation(name), tracks, outputs);
  }
  const io = new WebIO();
  const restored = await io.readBinary(await io.writeBinary(doc));
  const clips = restored.getRoot().listAnimations();
  assert.equal(clips.length, 2);
  const inputs = new Set();
  for (const clip of clips) {
    assert.equal(clip.listChannels().length, 15);
    assert.equal(clip.listSamplers().length, 11);
    const scales = {};
    for (const channel of clip.listChannels()) {
      const name = channel.getTargetNode().getName();
      const values = [...tracks].find(([node]) => node.getName() === name)[1];
      const path = channel.getTargetPath();
      const sampler = channel.getSampler();
      assert.deepEqual(sampler.getInput().getArray(), new Float32Array(values.input));
      assert.deepEqual(sampler.getOutput().getArray(), new Float32Array(values[path]));
      if (path === 'scale') scales[name] = sampler;
      inputs.add(sampler.getInput());
    }
    assert.equal(scales.a, scales.b);
    assert.notEqual(scales.b, scales.c);
    assert.equal(scales.b.getInput(), scales.c.getInput());
    assert.notEqual(scales.c.getInput(), scales.d.getInput());
  }
  assert.equal(inputs.size, 6);
  const first = clips[0].listChannels()[0].getSampler();
  const second = clips[1].listChannels()[0].getSampler();
  assert.notEqual(first, second);
  assert.equal(first.getOutput(), second.getOutput());
});

test('matching leading vectors cannot mask different final samples or signed zero', () => {
  const doc = new Document();
  const outputs = new Map();
  const write = (x) => {
    const data = track([0, .25]);
    data.translation[3] = x;
    const clip = doc.createAnimation();
    writeAnimationChannels(doc, clip, new Map([[doc.createNode(), data]]), outputs);
    return clip.listChannels().find(c => c.getTargetPath() === 'translation').getSampler().getOutput();
  };
  const a = write(1);
  assert.equal(write(1), a);
  assert.notEqual(write(2), a);
  assert.notEqual(write(-0), write(+0));
});

test('object animations retain independent timestamps and scale samplers', () => {
  const doc = new Document();
  const animation = doc.createAnimation();
  writeAnimationChannels(doc, animation, new Map([
    [doc.createNode('left'), track([0])],
    [doc.createNode('right'), track([0])],
  ]));
  assert.equal(animation.listSamplers().length, 6);
  assert.equal(new Set(animation.listSamplers().map(s => s.getInput())).size, 2);
});
