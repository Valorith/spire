import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Ray } from '@babylonjs/core/Culling/ray.core.js';
import { PlayDoors } from './playDoors.js';

// Keep local triangles in world coordinates. The editor merges entire zones
// into a single mesh, so a scene pick for every footstep can be very costly.
export class PlayWorld {
  constructor(zone) {
    this.zone = zone;
    const meshes = zone.getSurfaceMeshes(null, true);
    this.doors = new PlayDoors(meshes.filter(mesh => zone.doorNode && mesh.parent === zone.doorNode));
    this.meshes = meshes.filter(mesh => !this.doors.leaves.has(mesh));
    this.moving = [...this.doors.leaves.keys()];
    // A separate collision face must swing with its door and hit the same
    // interaction target. Static triangles would block the open doorway.
    for (const hull of zone.boundaryMeshes) {
      const group = this.doors.leaves.has(hull.parent) ? this.moving : this.meshes;
      group.push(hull);
    }
    this.water = [];
    this.ray = new Ray(Vector3.Zero(), Vector3.Down());
    this.triangles = [];
  }

  prepare(position) {
    const { x, z } = position;
    if (this.center && Math.abs(this.center.x - x) < 24 && Math.abs(this.center.z - z) < 24) return;
    this.center = { x, z };
    this.triangles.length = this.water.length = 0;
    this.collect(this.meshes, this.triangles);
    this.staticCount = this.triangles.length;
    this.refreshDoors();
    this.collect(this.zone.waterMeshes ?? [], this.water);
  }

  refreshDoors() {
    this.triangles.length = this.staticCount;
    this.collect(this.moving, this.triangles);
  }

  collect(meshes, target, reach = 48) {
    const { x, z } = this.center;
    // Allow another 24 units for the chase camera outside the inner square.
    const left = x - reach, right = x + reach, near = z - reach, far = z + reach;
    for (const mesh of meshes) {
      if (mesh.isDisposed()) continue;
      const world = mesh.computeWorldMatrix();
      const box = mesh.getBoundingInfo().boundingBox;
      if (box.minimumWorld.x > right || box.maximumWorld.x < left ||
          box.minimumWorld.z > far || box.maximumWorld.z < near) continue;
      const vertices = mesh.getVerticesData('position');
      const indices = mesh.getIndices();
      if (!vertices || !indices) continue;
      const owner = this.doors.leaves.has(mesh.parent) ? mesh.parent : mesh;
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
        if (target === this.water && Math.abs(normal.y) < 0.95) {
          continue;
        }
        target.push({ mesh: owner, x0, x1, z0, z1, normal, a: a.clone(), b: b.clone(), c: c.clone() });
      }
    }
  }

  // Two-sided tests also catch the inside of a closed door. For horizontal
  // motion ignore walkable slopes, which the downward probe follows instead.
  cast(origin, direction, length, wallsOnly = false, triangles = this.triangles) {
    const ray = this.ray;
    ray.origin.copyFrom(origin);
    ray.direction.copyFrom(direction);
    ray.length = length;
    const endX = origin.x + direction.x * length, endZ = origin.z + direction.z * length;
    const x0 = Math.min(origin.x, endX), x1 = Math.max(origin.x, endX);
    const z0 = Math.min(origin.z, endZ), z1 = Math.max(origin.z, endZ);
    let surface = null;
    for (const t of triangles) {
      if (t.x1 < x0 || t.x0 > x1 || t.z1 < z0 || t.z0 > z1 ||
          (wallsOnly && Math.abs(t.normal.y) >= 0.65)) continue;
      const hit = ray.intersectsTriangle(t.a, t.b, t.c);
      if (hit && hit.distance >= 0) {
        ray.length = hit.distance;
        surface = t;
      }
    }
    return surface && { distance: ray.length, normal: surface.normal, mesh: surface.mesh };
  }

  // A drop looks for the highest swimmable surface below the pointer.
  // During movement the probe instead needs to be inside the volume.
  regionWaterLevel(p, dropDepth = 0) {
    let level = null;
    for (const { minVertex: min, maxVertex: max, regionType } of this.zone.metadata?.regions ?? []) {
      if (![1, 5, 6].includes(regionType) || !min || !max || max[1] <= min[1]) {
        continue;
      }
      if (p.x < min[0] || p.x > max[0] || p.z < min[2] || p.z > max[2]) {
        continue;
      }
      if (dropDepth ? max[1] > p.y || max[1] - min[1] < dropDepth
        : p.y < min[1] - 0.1 || p.y >= max[1]) {
        continue;
      }
      level = Math.max(level ?? -Infinity, max[1]);
    }
    return level;
  }

  waterLevel(p) {
    // Prefer actual horizontal water faces over bounding boxes. A roof
    // or cave floor between the player and the surface keeps the room dry.
    const start = new Vector3(p.x, p.y + 0.05, p.z);
    const up = Vector3.Up();
    const hit = this.cast(start, up, 10000, false, this.water);
    const level = hit ? start.y + hit.distance : this.regionWaterLevel(p);
    if (!Number.isFinite(level) || this.cast(start, up, level - start.y)) {
      return null;
    }
    return level;
  }
}
