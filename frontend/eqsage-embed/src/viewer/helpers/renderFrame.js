// Manual renders during loading, framing and QA happen outside Babylon's
// render loop. Submit WebGPU work before the browser retires this frame's
// swap texture, including when the next draw is delayed by an asset load.
export function renderFrame(scene) {
  if (!scene) return;
  const engine = scene.getEngine();
  if (!engine.isWebGPU) return scene.render();
  engine.beginFrame();
  try {
    scene.render();
  } finally {
    engine.endFrame();
  }
}
