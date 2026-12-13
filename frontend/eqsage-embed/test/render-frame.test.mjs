import assert from 'node:assert/strict';
import test from 'node:test';
import { renderFrame } from '../src/viewer/helpers/renderFrame.js';

test('manual renders submit one complete WebGPU frame and leave WebGL alone', () => {
  const calls = [];
  const engine = {
    isWebGPU: false,
    beginFrame: () => calls.push('begin'),
    endFrame: () => calls.push('end'),
  };
  const scene = { getEngine: () => engine, render: () => calls.push('draw') };
  renderFrame(null);
  renderFrame(scene);
  assert.deepEqual(calls, ['draw']);

  engine.isWebGPU = true;
  calls.length = 0;
  renderFrame(scene);
  assert.deepEqual(calls, ['begin', 'draw', 'end']);

  calls.length = 0;
  scene.render = () => { throw new Error('draw failed'); };
  assert.throws(() => renderFrame(scene), /draw failed/);
  assert.deepEqual(calls, ['begin', 'end']);
});
