// Only imported by the 3D scene. EQ X is Babylon Z, EQ Y is Babylon X.
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Ray } from '@babylonjs/core/Culling/ray.core.js';

export function editorPosition(controller) {
  const p = controller?.play?.player?.feet ?? controller?.camera?.position;
  if (!p || ![p.x, p.y, p.z].every(Number.isFinite)) {
    return null;
  }
  return { x: p.z, y: p.x, z: p.y };
}

export function compassAngle(direction) {
  return Math.atan2(-direction.z, direction.x);
}

// Map height can describe the top of a wall, a walkway or a different
// storey entirely. Check the actual scene column and prefer the nearest
// clear floor. Never move the destination horizontally to force a hit.
export function landingPose(zone, point) {
  if (![point?.x, point?.y].every(n => Number.isFinite(n) && Math.abs(n) < 65536)) {
    return null;
  }
  const hint = Number.isFinite(point.z) && Math.abs(point.z) < 65536 ? point.z : 0;
  const down = new Ray(new Vector3(point.y, 65536, point.x), Vector3.Down(), 131072);
  const meshes = zone.surfaceCandidates(down, zone.getSurfaceMeshes());
  if (!meshes.length) {
    return null;
  }
  const seen = new Set();
  let best = null, score = Infinity;
  for (const lift of [1, 7, 32, 128, 65536 - hint]) {
    down.origin.y = hint + lift;
    const hit = zone.pickVisibleSurface(down, meshes);
    const floor = hit?.pickedPoint;
    if (!floor || !Number.isFinite(floor.y) || seen.has(floor.y)) {
      continue;
    }
    seen.add(floor.y);
    const distance = Math.abs(floor.y - hint);
    if (distance >= score || Math.abs(hit.getNormal(true, false)?.y ?? 0) < 0.6) {
      continue;
    }
    const clearance = new Ray(new Vector3(point.y, floor.y + 0.12, point.x), Vector3.Up(), 5);
    const [above] = zone.surfaceIntersections(clearance, meshes);
    if (above?.hit && above.distance < 2.4) {
      continue;
    }
    score = distance;
    // Play checks the exact floor. The Edit camera can sit lower than
    // usual under an overhang, so its height cannot recover that floor.
    const headroom = above?.hit ? Math.min(4.8, above.distance * 0.7) : 4.8;
    best = {
      feet: new Vector3(point.y, floor.y, point.x),
      eye : new Vector3(point.y, floor.y + headroom, point.x),
    };
    if (distance <= 2) {
      break;
    }
  }
  return best;
}
