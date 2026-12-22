import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';

const MAX_RADIUS = 80;

// Pick only what was drawn. The scene also contains hidden LODs, templates,
// path handles and unloaded actors that still participate in Babylon picks.
function candidates(scene, ray, pixelSize) {
  const active = scene.getActiveMeshes();
  // Disposing any mesh, such as the last selection ring, empties this list
  // until the next frame. Draw that frame now instead of losing the click.
  if (!active.length) scene.render?.();
  const meshes = [];
  let reach = 8;
  const nearby = new Map();
  for (let i = 0; i < active.length; i++) {
    const mesh = active.data[i];
    const data = mesh.metadata;
    if (!data?.spawn || data.spawn.gridIdx !== undefined || !mesh.isVisible ||
        !mesh.visibility || !mesh.isEnabled() || !mesh.getTotalVertices() ||
        data.hiddenBoundary || data.targetRing) continue;
    const actor = mesh.babylonSpawn;
    if (actor && !data.nameplate) {
      if (actor.bodyCulled) continue;
      // Test the entire idle envelope first. A limb's cached box may still
      // describe a different animation frame.
      if (!nearby.has(actor)) {
        const root = actor.rootNode;
        const radius = actor.animationBoundsSafety?.localRadius * Math.abs(root.scaling.y);
        const padding = MAX_RADIUS * pixelSize * Vector3.Distance(ray.origin, root.position);
        nearby.set(actor, !radius || ray.intersectsSphere({ center: root.position, radius: radius * 1.25 }, padding));
      }
      if (!nearby.get(actor)) continue;
      if (mesh.skeleton || mesh.morphTargetManager) {
        const renderId = scene.getRenderId?.();
        const isStaticPose = actor.staticPreviewPoseApplied === true && !mesh.morphTargetManager;
        if (renderId == null || mesh._spirePickBoundsRenderId !== renderId) {
          if (!isStaticPose || !mesh._spirePickBoundsStaticReady) {
            mesh.refreshBoundingInfo(true, true);
            mesh._spirePickBoundsStaticReady = isStaticPose;
          }
          mesh._spirePickBoundsRenderId = renderId;
        }
      }
    }
    // Avoid testing every label in the zone on every sample. Only a direct
    // click can select text, so its box needs no extra margin.
    const box = mesh.getBoundingInfo().boundingBox;
    const units = pixelSize * Vector3.Distance(ray.origin, box.centerWorld);
    const margin = data.nameplate ? 0 : MAX_RADIUS * units;
    if (!ray.intersectsBoxMinMax(box.minimumWorld, box.maximumWorld, margin)) continue;
    meshes.push(mesh);
    if (!data.nameplate && units > 0) {
      // Bridge gaps up to about a sixth of the projected body size.
      const span = box.extendSizeWorld.length() * 2 / units;
      reach = Math.max(reach, Math.min(MAX_RADIUS, Math.max(32, span / 6)));
    }
  }
  return { meshes, reach };
}

export function hitText(hit) {
  const mesh = hit.pickedMesh;
  const { nameWidth, groupU, levelU, planeHeight } = mesh.metadata;
  const uv = hit.getTextureCoordinates();
  if (!uv || !nameWidth) return false;
  // Exclude the transparent padding on the power-of-two label texture.
  const width = mesh.getBoundingInfo().boundingBox.extendSize.x * 2;
  if (Number.isFinite(groupU) && Math.abs(uv.x - groupU) * width <= planeHeight / 2) {
    hit.groupIcon = true;
    return true;
  }
  if (Number.isFinite(levelU) && Math.abs(uv.x - levelU) * width <= planeHeight / 2) return true;
  return Math.abs(uv.x - 0.5) * width <= nameWidth / 2 &&
    Math.abs(uv.y - 0.5) <= 0.44;
}

export function pickSceneSpawn(zone, canvas, event, openGroup) {
  const { scene } = zone;
  const camera = scene.activeCamera;
  const rect = canvas.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  const rayAt = (dx, dy) => scene.createPickingRay(x + dx, y + dy, null, camera);
  const center = rayAt(0, 0);
  const pixelSize = 2 * Math.tan(camera.fov / 2) / rect.height;
  const { meshes, reach } = candidates(scene, center, pixelSize);
  if (!meshes.length) return null;

  const bodyMeshes = meshes.filter(m => !m.metadata.nameplate);
  let surfaces;
  const visibleHit = (ray, labels = false) => {
    const pool = labels ? meshes : bodyMeshes;
    if (!pool.length) return null;
    const hit = ray.intersectsMeshes(pool).find(h =>
      !h.pickedMesh.metadata.nameplate || (labels && hitText(h)));
    if (!hit) return null;
    // Zone terrain is intentionally non-pickable for normal editor events.
    surfaces ??= zone.getSurfaceMeshes();
    const wall = zone.pickVisibleSurface(ray, surfaces);
    return wall && wall.distance < hit.distance ? null : hit;
  };
  const direct = visibleHit(center, true);
  if (direct?.groupIcon && openGroup) {
    openGroup(direct.pickedMesh.metadata.spawn);
    return null;
  }
  if (direct) return direct.pickedMesh.metadata.spawn;

  // Allow small misses. For larger gaps require visible parts of the same
  // actor on opposite sides. The two limbs needn't be equally far away.
  const axes = [{ x: 1, y: 0 }, { x: 0, y: 1 }];
  for (let radius = 4; radius <= reach; radius += radius < 8 ? 4 : 8) {
    const hits = [];
    for (const axis of axes) {
      const dx = radius * axis.x, dy = radius * axis.y;
      axis.a ??= visibleHit(rayAt(dx, dy));
      axis.b ??= visibleHit(rayAt(-dx, -dy));
      const { a, b } = axis;
      if (radius <= 8) {
        if (a) hits.push(a);
        if (b) hits.push(b);
      } else if (a && b && a.pickedMesh.metadata.spawn.id === b.pickedMesh.metadata.spawn.id) {
        // A narrow wall or door under the cursor still owns the click.
        const wall = zone.pickVisibleSurface(center, surfaces);
        if (!wall || wall.distance >= Math.min(a.distance, b.distance)) hits.push(a, b);
      }
    }
    if (hits.length) return hits.sort((a, b) => a.distance - b.distance)[0].pickedMesh.metadata.spawn;
  }
  return null;
}
