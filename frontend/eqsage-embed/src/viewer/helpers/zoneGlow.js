import BABYLON from '@bjs';

// Full-strength additive glow makes close-up faces and armor solid white or
// cyan. Fade it over the first few body lengths, using the same value for
// every part of a character. Waypoints and selection rings keep their color.
const actorGlowCache = new WeakMap();

function actorGlow(actor, camera, renderId) {
  if (!actor?.rootNode || !camera) return 1;
  const cached = actorGlowCache.get(actor);
  if (cached && cached.renderId === renderId && cached.camera === camera) {
    return cached.value;
  }
  const bounds = actor.animationBoundsSafety?.framingBounds;
  const size = bounds
    ? Math.max(bounds.width, bounds.height, bounds.depth)
    : 6 * Math.abs(actor.rootNode.scaling.y);
  if (!(size > 0)) return 1;
  const distance = BABYLON.Vector3.Distance(camera.globalPosition, actor.rootNode.absolutePosition);
  const value = Math.min(1, Math.max(0.08, (distance / size - 3) / 9));
  if (cached) {
    cached.renderId = renderId;
    cached.camera = camera;
    cached.value = value;
  } else {
    actorGlowCache.set(actor, { renderId, camera, value });
  }
  return value;
}

// Preserve selections while glow is off without allocating post-processing
// textures for scenes that never enable it.
export function createZoneGlow(scene) {
  const included = new Set();
  const observed = new WeakSet();
  let layer = null;
  const remove = (mesh) => {
    if (included.delete(mesh)) {
      layer?.removeIncludedOnlyMesh(mesh);
    }
  };
  return {
    addIncludedOnlyMesh(mesh) {
      if (!mesh || mesh.isDisposed() || included.has(mesh)) {
        return;
      }
      included.add(mesh);
      layer?.addIncludedOnlyMesh(mesh);
      if (!observed.has(mesh)) {
        observed.add(mesh);
        mesh.onDisposeObservable.addOnce(() => remove(mesh));
      }
    },
    removeIncludedOnlyMesh: remove,
    setEnabled(enabled) {
      if (!enabled) {
        layer?.dispose();
        layer = null;
        return;
      }
      if (layer || scene.isDisposed) {
        return;
      }
      layer = new BABYLON.GlowLayer('glow', scene, { blurKernelSize: 10, mainTextureRatio: 0.25 });
      layer.intensity = 0.7;
      layer.customEmissiveColorSelector = (mesh, _subMesh, _material, result) => {
        if (!included.has(mesh)) {
          result.set(0, 0, 0, 0);
          return;
        }
        const metadata = mesh.metadata;
        const color = metadata && ((mesh.isOccluded && metadata.occludedColor) || metadata.emissiveColor);
        const strength = actorGlow(mesh.babylonSpawn, scene.activeCamera, scene.getRenderId()) * mesh.visibility;
        result.set((color?.r ?? 1) * strength, (color?.g ?? 0.8) * strength, (color?.b ?? 0.4) * strength, 0.5);
      };
      for (const mesh of included) {
        layer.addIncludedOnlyMesh(mesh);
      }
    },
  };
}
