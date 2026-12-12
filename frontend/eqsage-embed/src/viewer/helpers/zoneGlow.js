import BABYLON from '@bjs';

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
        const metadata = mesh.metadata ?? {};
        const color = (mesh.isOccluded && metadata.occludedColor) || metadata.emissiveColor;
        result.set(color?.r ?? 1, color?.g ?? 0.8, color?.b ?? 0.4, 0.5);
      };
      for (const mesh of included) {
        layer.addIncludedOnlyMesh(mesh);
      }
    },
  };
}
