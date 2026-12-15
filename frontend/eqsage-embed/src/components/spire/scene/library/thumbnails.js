import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { RenderTargetTexture } from '@babylonjs/core/Materials/Textures/renderTargetTexture.js';
import { Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { imageKey } from './placement';
import { previewModel } from './preview-model';

const pixels = 208;
const caches = new WeakMap();
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));

// Only one small off-screen target per open drawer. A renderList excludes
// the entire zone, and Babylon restores the active camera after each pass.
// Never leave a preview enabled across an await or a normal scene frame.
function studio(scene) {
  const camera = new FreeCamera('catalogue-camera', Vector3.Zero(), scene);
  camera.mode = FreeCamera.ORTHOGRAPHIC_CAMERA;
  const target = new RenderTargetTexture('catalogue-model', pixels, scene, false);
  target.clearColor = new Color4(0, 0, 0, 0);
  target.activeCamera = camera;
  target.renderParticles = false;
  target.renderSprites = false;
  const image = document.createElement('canvas');
  image.width = image.height = pixels;
  const ctx = image.getContext('2d');
  const rgba = ctx.createImageData(pixels, pixels);
  return {
    dispose() {
      target.dispose();
      camera.dispose();
    },
    async draw(model, cancelled, display, yaw = 0) {
      const { min, max } = model.bounds;
      const center = Vector3.Center(min, max);
      const dim = max.subtract(min);
      const span = Math.max(dim.length(), 0.01);
      // View a door across the wide face even if the asset was authored
      // edge-on. Allow for the height of a tabletop seen from above.
      const direction = dim.x > 2 * dim.z ? new Vector3(-0.44, 0.32, -1) : new Vector3(-1, 0.32, -0.44);
      if (model.portrait) {
        direction.set(-1, 0.06, -0.18);
        center.y += dim.y * 0.31;
      }
      const { x, z } = direction;
      direction.x = x * Math.cos(yaw) - z * Math.sin(yaw);
      direction.z = x * Math.sin(yaw) + z * Math.cos(yaw);
      const side = Vector3.Cross(Vector3.Up(), direction).normalize();
      const up = Vector3.Cross(direction, side).normalize();
      const extent = v => Math.abs(v.x) * dim.x + Math.abs(v.y) * dim.y + Math.abs(v.z) * dim.z;
      // A fixed envelope prevents the model from pulsing in and out as
      // the viewer turns it. Static images can use a slightly closer crop.
      const radius = Math.hypot(dim.x, dim.z);
      const half = model.portrait ? Math.max(dim.y * 0.235, 0.01) :
        display ? Math.max(radius, dim.y + radius * 0.3, 0.01) * 0.53
        : Math.max(extent(side), extent(up), 0.01) * 0.55;
      camera.position.copyFrom(center.add(direction.scale(span * 2)));
      camera.setTarget(center);
      camera.minZ = span * 0.01;
      camera.maxZ = span * 5;
      camera.orthoLeft = camera.orthoBottom = -half;
      camera.orthoRight = camera.orthoTop = half;
      target.renderList = model.meshes;
      const deadline = performance.now() + 5000;
      try {
        do {
          await frame();
          if (cancelled()) return null;
          model.root.setEnabled(true);
          try {
            if (!target.isReadyForRendering()) continue;
            scene.incrementRenderId();
            target.render(false);
            break;
          } finally {
            model.root.setEnabled(false);
          }
        } while (performance.now() < deadline);
        if (performance.now() >= deadline) return null;
        const buffer = await target.readPixels();
        if (!buffer || cancelled()) return null;
        const stride = pixels * 4;
        for (let y = 0; y < pixels; y++) {
          rgba.data.set(buffer.subarray(y * stride, (y + 1) * stride), (pixels - 1 - y) * stride);
        }
        if (display) {
          display.getContext('2d').putImageData(rgba, 0, 0);
          display.hidden = false;
          return;
        }
        ctx.putImageData(rgba, 0, 0);
        return image.toDataURL();
      } finally {
        target.renderList = [];
      }
    },
  };
}

// Only the hovered card owns a live model. A short dwell skips cards the
// pointer is passing over. Render on horizontal movement only, never at idle.
function turntable(entry, element, scene, draw) {
  const display = document.createElement('canvas');
  display.width = display.height = pixels;
  display.hidden = true;
  element.append(display);
  let done = false, model, yaw = 0, rendering = false;
  const cancelled = () => done || scene.isDisposed || !element.isConnected;
  const paint = async () => {
    if (rendering || !model || cancelled()) return;
    rendering = true;
    try {
      let angle;
      do {
        angle = yaw;
        await draw(model, cancelled, display, angle);
      } while (!cancelled() && angle !== yaw);
    } catch {
      display.hidden = true;
    } finally {
      rendering = false;
    }
  };
  const timer = setTimeout(async () => {
    model = await previewModel(entry, scene, cancelled, true).catch(() => null);
    if (cancelled()) model?.dispose();
    else paint();
  }, 280);
  return {
    element,
    move(fraction) {
      const angle = Math.round((fraction - 0.5) * 64) * Math.PI / 32;
      if (angle === yaw) return;
      yaw = angle;
      paint();
    },
    dispose() {
      done = true;
      clearTimeout(timer);
      model?.dispose();
      display.remove();
    },
  };
}

// Keep only finished images across drawer openings. Scrolling a card out
// of view cancels its queued work. Several items can share a single model.
export function makeThumbnails(scene) {
  if (!caches.has(scene)) caches.set(scene, new Map());
  const cache = caches.get(scene);
  const pending = new Map();
  let renderer, active = false, disposed = false, hover;
  // Both thumbnail and interactive requests use the same render target.
  let last = Promise.resolve();
  const draw = (model, cancelled, display, yaw) => {
    const job = last.then(() => {
      if (disposed || cancelled()) return;
      renderer ??= studio(scene);
      return renderer.draw(model, cancelled, display, yaw);
    });
    last = job.catch(() => {});
    return job;
  };
  const stop = () => {
    hover?.dispose();
    hover = null;
  };
  const run = async () => {
    if (active) return;
    active = true;
    while (!disposed && pending.size) {
      const [key, { entry, listeners }] = pending.entries().next().value;
      const cancelled = () => disposed || scene.isDisposed || !listeners.size;
      let model, url;
      try {
        if (!cancelled()) model = await previewModel(entry, scene, cancelled, true);
        if (model && !cancelled()) {
          model.portrait = entry.portrait;
          url = await draw(model, cancelled);
        }
      } catch {
        // The sprite or category icon remains usable for incomplete clients.
      } finally {
        model?.dispose();
        if (pending.get(key)?.listeners === listeners) pending.delete(key);
      }
      if (url) {
        if (cache.size >= 96) cache.delete(cache.keys().next().value);
        cache.set(key, url);
      }
      if (!cancelled()) listeners.forEach(update => update(url || null));
    }
    active = false;
  };
  return {
    inspect(entry, element, clientX) {
      if (disposed || !element) return;
      if (hover?.element !== element) {
        stop();
        hover = turntable(entry, element, scene, draw);
      }
      const bounds = element.getBoundingClientRect();
      hover.move((clientX - bounds.left) / bounds.width);
    },
    stop,
    request(entry, update) {
      const key = (entry.portrait ? 'portrait/' : '') + imageKey(entry);
      if (cache.has(key)) {
        update(cache.get(key));
        return;
      }
      if (!pending.has(key)) pending.set(key, { entry, listeners: new Set() });
      const { listeners } = pending.get(key);
      listeners.add(update);
      run();
      return () => {
        listeners.delete(update);
        if (!listeners.size && pending.get(key)?.listeners === listeners) pending.delete(key);
      };
    },
    dispose() {
      disposed = true;
      stop();
      pending.clear();
      renderer?.dispose();
    },
  };
}
