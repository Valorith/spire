import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Ray } from '@babylonjs/core/Culling/ray.core.js';

// Keep local triangles in world coordinates. The editor merges entire zones
// into a single mesh, so a scene pick for every footstep can be very costly.
export class PlayWorld {
  constructor(zone) {
    this.meshes = [...zone.getSurfaceMeshes(), ...zone.boundaryMeshes];
    this.ray = new Ray(Vector3.Zero(), Vector3.Down());
    this.triangles = [];
  }

  prepare(position) {
    const { x, z } = position;
    if (this.center && Math.abs(this.center.x - x) < 24 && Math.abs(this.center.z - z) < 24) return;
    this.center = { x, z };
    // Allow another 24 units for the chase camera outside the inner square.
    const left = x - 48, right = x + 48, near = z - 48, far = z + 48;
    this.triangles.length = 0;
    for (const mesh of this.meshes) {
      if (mesh.isDisposed()) continue;
      const world = mesh.computeWorldMatrix();
      const box = mesh.getBoundingInfo().boundingBox;
      if (box.minimumWorld.x > right || box.maximumWorld.x < left ||
          box.minimumWorld.z > far || box.maximumWorld.z < near) continue;
      const vertices = mesh.getVerticesData('position');
      const indices = mesh.getIndices();
      if (!vertices || !indices) continue;
      const a = new Vector3(), b = new Vector3(), c = new Vector3();
      const read = (index, out) => {
        const i = index * 3;
        Vector3.TransformCoordinatesFromFloatsToRef(vertices[i], vertices[i + 1], vertices[i + 2], world, out);
      };
      for (let i = 0; i < indices.length; i += 3) {
        read(indices[i], a);
        read(indices[i + 1], b);
        read(indices[i + 2], c);
        const x0 = Math.min(a.x, b.x, c.x), x1 = Math.max(a.x, b.x, c.x);
        const z0 = Math.min(a.z, b.z, c.z), z1 = Math.max(a.z, b.z, c.z);
        if (x1 < left || x0 > right || z1 < near || z0 > far) continue;
        const normal = Vector3.Cross(b.subtract(a), c.subtract(a)).normalize();
        this.triangles.push({ x0, x1, z0, z1, normal, a: a.clone(), b: b.clone(), c: c.clone() });
      }
    }
  }

  // Two-sided tests also catch the inside of a closed door. For horizontal
  // motion ignore walkable slopes, which the downward probe follows instead.
  cast(origin, direction, length, wallsOnly = false) {
    const ray = this.ray;
    ray.origin.copyFrom(origin);
    ray.direction.copyFrom(direction);
    ray.length = length;
    const endX = origin.x + direction.x * length, endZ = origin.z + direction.z * length;
    const x0 = Math.min(origin.x, endX), x1 = Math.max(origin.x, endX);
    const z0 = Math.min(origin.z, endZ), z1 = Math.max(origin.z, endZ);
    let normal = null;
    for (const t of this.triangles) {
      if (t.x1 < x0 || t.x0 > x1 || t.z1 < z0 || t.z0 > z1 ||
          (wallsOnly && Math.abs(t.normal.y) >= 0.65)) continue;
      const hit = ray.intersectsTriangle(t.a, t.b, t.c);
      if (hit && hit.distance >= 0) {
        ray.length = hit.distance;
        normal = t.normal;
      }
    }
    return normal && { distance: ray.length, normal };
  }
}
