import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';

// Place a perspective camera along the editor's usual diagonal. A dungeon
// may occupy just one diagonal of its bounding box, with empty space at
// the nearest corner. Use the terrain itself for the four screen edges.
export function fitZoneOverview(terrain, objects, camera) {
  const minimum = new Vector3(Infinity, Infinity, Infinity);
  const maximum = new Vector3(-Infinity, -Infinity, -Infinity);
  const meshes = [];
  const includeMesh = (mesh, floor = -Infinity) => {
    if (mesh.metadata?.zoneOverlay || !mesh.isVisible || !mesh.visibility ||
        !mesh.isEnabled() || !mesh.getTotalVertices()) return;
    mesh.computeWorldMatrix(true);
    const bounds = mesh.getBoundingInfo().boundingBox;
    if (bounds.maximumWorld.y < floor) return;
    minimum.minimizeInPlace(bounds.minimumWorld);
    maximum.maximizeInPlace(bounds.maximumWorld);
    meshes.push(mesh);
  };
  for (const mesh of terrain) includeMesh(mesh);
  // Theater of Blood parks a spare roof far beneath the map. Leave it in
  // the scene, but ignore props more than a terrain diagonal below the floor.
  const floor = meshes.length ? minimum.y - Vector3.Distance(minimum, maximum) : -Infinity;
  for (const mesh of objects?.getChildMeshes(true) ?? []) includeMesh(mesh, floor);
  if (!meshes.length) return null;
  const center = minimum.add(maximum).scale(0.5);
  const span = maximum.subtract(minimum);
  const distance = Math.max(span.length() * 0.42, Math.max(span.x, span.y, span.z) * 0.7, 125);
  const eye = new Vector3(distance, Math.max(span.y * 1.1, distance * 0.85), distance).normalize();
  const right = Vector3.Cross(eye, Vector3.Up()).normalize();
  const up = Vector3.Cross(right, eye);
  const engine = camera.getEngine();
  const { clientWidth: width, clientHeight: height } = engine.getRenderingCanvas();
  if (!width || !height) return null;
  // On narrow, tall screens the map fits below the compass. Keep the
  // toolbar clear on the left and use the open space on the right.
  const portrait = width < 680 && height >= 640;
  const slope = Math.tan(camera.fov / 2);
  const horizontal = slope * engine.getAspectRatio(camera);
  const side = horizontal * Math.max(0.5, 1 - 256 / width);
  const leftSlope = portrait ? horizontal * Math.max(0.2, 1 - 192 / width) : side;
  const rightSlope = portrait ? horizontal * Math.max(0.2, 1 - 40 / width) : side;
  const vertical = slope * Math.max(0.4, 1 - (portrait ? 360 : 192) / height);

  // At distance D from the center a point at depth z must satisfy
  // x - targetX <= rightSlope * (D - z). Opposing limits give the
  // closest possible fit and target in one pass, even for sloped terrain.
  let left = -Infinity, rightmost = -Infinity, top = -Infinity, bottom = -Infinity;
  let nearest = -Infinity, farthest = Infinity;
  const offset = new Vector3();
  const include = (point) => {
    point.subtractToRef(center, offset);
    const x = Vector3.Dot(offset, right);
    const y = Vector3.Dot(offset, up);
    const z = Vector3.Dot(offset, eye);
    left = Math.max(left, leftSlope * z - x);
    rightmost = Math.max(rightmost, rightSlope * z + x);
    bottom = Math.max(bottom, vertical * z - y);
    top = Math.max(top, vertical * z + y);
    nearest = Math.max(nearest, z);
    farthest = Math.min(farthest, z);
  };
  const point = new Vector3();
  for (const mesh of meshes) {
    const vertices = terrain.has(mesh) && mesh.getVerticesData('position');
    if (vertices?.length) {
      const world = mesh.getWorldMatrix();
      for (let i = 0; i < vertices.length; i += 3) {
        Vector3.TransformCoordinatesFromFloatsToRef(vertices[i], vertices[i + 1], vertices[i + 2], world, point);
        include(point);
      }
    } else {
      // Include entire towers and other placed scenery without walking
      // the same prop geometry thousands of times.
      mesh.getBoundingInfo().boundingBox.vectorsWorld.forEach(include);
    }
  }
  const range = Math.max(
    (left + rightmost) / (leftSlope + rightSlope),
    (top + bottom) / (2 * vertical),
    nearest + Math.max(2, camera.minZ * 2),
  );
  if (!Number.isFinite(range) || range <= 0) return null;
  const x = (rightmost - left + (leftSlope - rightSlope) * range) / 2;
  const target = center.add(right.scale(x)).add(up.scale((top - bottom) / 2));
  return {
    center, span, target,
    position: target.add(eye.scale(range)),
    maxZ: Math.max(range * 2.5, range - farthest + 1),
  };
}
