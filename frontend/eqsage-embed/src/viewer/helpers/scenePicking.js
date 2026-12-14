import { Ray } from '@babylonjs/core/Culling/ray.core.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { pickSceneSpawn } from './spawnPicking';

// The ordinary scene picker skips non-pickable terrain. Test visibility
// the same way for targeting, context menus and double-click placement.
export function sceneSubject(controller, event, includeLocations = false) {
  const { ZoneController: zone, canvas } = controller;
  const spawn = pickSceneSpawn(zone, canvas, event);
  if (spawn) {
    return { id: spawn.__spireSpawnId ?? spawn.id };
  }
  const rect = canvas.getBoundingClientRect();
  const scene = zone.scene;
  const ray = scene.createPickingRay(event.clientX - rect.left, event.clientY - rect.top, null, scene.activeCamera);
  const hit = zone.pickVisibleSurface(ray);
  const drop = event.type === 'dblclick';
  if (includeLocations || event.button === 2 || drop) {
    const location = scene.pickWithRay(ray, mesh => mesh.metadata?.sceneLocation && mesh.isEnabled() && mesh.isVisible);
    if (location?.hit && (!hit || location.distance < hit.distance + 0.01)) {
      return { location: location.pickedMesh.metadata.sceneLocation };
    }
  }
  if (zone.doorNode && hit?.pickedMesh?.parent === zone.doorNode) {
    return { door: hit.pickedMesh.dataReference?.id };
  }
  if (event.button !== 2 && !drop) {
    return null;
  }
  const surface = zone.pickZoneSurface(event, { objects: true, water: true });
  if (!surface || (hit && hit.distance + 0.2 < surface.distance) ||
      !(surface.getNormal(true, false)?.y >= (drop ? 0.65 : 0.5))) {
    return null;
  }
  return { point: surface.pickedPoint };
}

export function nextVisibleSpawn(controller, currentId) {
  const { SpawnController: actors, ZoneController: zone, CameraController: { camera, play } } = controller;
  const origin = camera.position;
  const surfaces = zone.getSurfaceMeshes();
  const direction = camera.getForwardRay().direction;
  const view = zone.scene.getTransformMatrix();
  const nearby = [];
  for (const actor of Object.values(actors.spawns)) {
    const root = actor.rootNode;
    if (!root?.isEnabled() || actor.bodyCulled || root.isDisposed()) {
      continue;
    }
    const distance = Vector3.DistanceSquared(root.position, play.player.feet);
    if (distance > 150 ** 2) {
      continue;
    }
    const point = Vector3.Center(root.position, actor.nameplateMesh?.getAbsolutePosition() ?? root.position);
    // Animated bounds can intersect the frustum even with the whole body
    // off screen. Cycle only actors whose center is inside the viewport.
    const screen = Vector3.TransformCoordinates(point, view);
    if (Math.abs(screen.x) > 1 || Math.abs(screen.y) > 1) {
      continue;
    }
    const delta = point.subtract(origin);
    const length = delta.length();
    if (!length || Vector3.Dot(delta, direction) <= 0) {
      continue;
    }
    nearby.push({ id: actor.spawnEntry.id, distance, ray: new Ray(origin, delta.normalize(), length) });
  }
  nearby.sort((a, b) => a.distance - b.distance || a.id - b.id);
  const index = nearby.findIndex(row => row.id === currentId);
  for (let i = 1; i <= nearby.length; i++) {
    const { id, ray } = nearby[(index + i) % nearby.length];
    if (!zone.surfaceIntersections(ray, surfaces).length) {
      return id;
    }
  }
  return null;
}
