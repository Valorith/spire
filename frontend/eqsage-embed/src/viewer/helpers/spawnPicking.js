import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';

const SAMPLE_RADII = [4, 8, 16, 24, 32];
const MAX_RADIUS = SAMPLE_RADII[SAMPLE_RADII.length - 1];

// Pick only what was drawn. The scene also contains hidden LODs, templates,
// path handles and unloaded actors that still participate in Babylon picks.
function candidates(scene, ray, pixelSize) {
  const active = scene.getActiveMeshes();
  const meshes = [];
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
      if (mesh.skeleton || mesh.morphTargetManager) mesh.refreshBoundingInfo(true, true);
    }
    // Avoid testing every label in the zone on every sample. Only a direct
    // click can select text, so its box needs no extra margin.
    const box = mesh.getBoundingInfo().boundingBox;
    const margin = data.nameplate ? 0 : MAX_RADIUS * pixelSize * Vector3.Distance(ray.origin, box.centerWorld);
    if (ray.intersectsBoxMinMax(box.minimumWorld, box.maximumWorld, margin)) meshes.push(mesh);
  }
  return meshes;
}

function hitText(hit) {
  const mesh = hit.pickedMesh;
  const { textWidth, groupU, planeHeight } = mesh.metadata;
  const uv = hit.getTextureCoordinates();
  if (!uv || !textWidth) return false;
  // Exclude the transparent padding on the power-of-two label texture.
  const width = mesh.getBoundingInfo().boundingBox.extendSize.x * 2;
  if (Number.isFinite(groupU) && Math.abs(uv.x - groupU) * width <= planeHeight / 2) {
    hit.groupIcon = true;
    return true;
  }
  return Math.abs(uv.x - 0.5) * width <= textWidth / 2 &&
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
  const meshes = candidates(scene, center, pixelSize);
  if (!meshes.length) return null;

  let surfaces;
  const visibleHit = (ray, labels = false) => {
    const hit = ray.intersectsMeshes(meshes).find(h =>
      !h.pickedMesh.metadata.nameplate || (labels && hitText(h)));
    if (!hit) return null;
    // Zone terrain is intentionally non-pickable for normal editor events.
    surfaces ??= zone.getSurfaceMeshes();
    const [wall] = zone.surfaceIntersections(ray, surfaces);
    return wall && wall.distance < hit.distance ? null : hit;
  };
  const direct = visibleHit(center, true);
  if (direct?.groupIcon && openGroup) {
    openGroup(direct.pickedMesh.metadata.spawn);
    return null;
  }
  if (direct) return direct.pickedMesh.metadata.spawn;

  // Allow small misses, then bridge larger gaps only when the same actor
  // surrounds the click (e.g. between a skeleton's legs). Distances are CSS
  // pixels so a tiny creature stays selectable on high-DPI displays.
  for (const radius of SAMPLE_RADII) {
    const hits = [];
    for (const [dx, dy] of [[radius, 0], [0, radius]]) {
      const a = visibleHit(rayAt(dx, dy));
      const b = visibleHit(rayAt(-dx, -dy));
      if (radius > 8 && (!a || !b || a.pickedMesh.metadata.spawn.id !== b.pickedMesh.metadata.spawn.id)) continue;
      if (a) hits.push(a);
      if (b) hits.push(b);
    }
    if (hits.length) return hits.sort((a, b) => a.distance - b.distance)[0].pickedMesh.metadata.spawn;
  }
  return null;
}
