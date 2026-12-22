import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { PlayDoors } from './playDoors.js';

const CELL_SIZE = 12;
const TRI_EPS = 1e-6;
const WATER_REGION_TYPES = new Set([1, 5, 6]);
const UP = Vector3.Up();

const cellKey = (cx, cz) => (cx & 0xFFFF) | ((cz & 0xFFFF) << 16);

// Allocation-free two-sided Möller-Trumbore intersection matching Babylon's
// Ray.intersectsTriangle semantics (including 1e-6 barycentric seam tolerance).
function intersectTriangle(ox, oy, oz, dx, dy, dz, maxDist, t) {
  const e1x = t.e1x, e1y = t.e1y, e1z = t.e1z;
  const e2x = t.e2x, e2y = t.e2y, e2z = t.e2z;
  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (det > -1e-7 && det < 1e-7) return -1;
  const invDet = 1 / det;
  const tx = ox - t.ax;
  const ty = oy - t.ay;
  const tz = oz - t.az;
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < -TRI_EPS || u > 1 + TRI_EPS) return -1;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * invDet;
  if (v < -TRI_EPS || u + v > 1 + TRI_EPS) return -1;
  const dist = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return dist >= 0 && dist <= maxDist ? dist : -1;
}

function buildSpatialGrid(triangles, startIndex = 0) {
  const grid = new Map();
  for (let i = startIndex; i < triangles.length; i++) {
    const t = triangles[i];
    const cx0 = Math.floor(t.x0 / CELL_SIZE);
    const cx1 = Math.floor(t.x1 / CELL_SIZE);
    const cz0 = Math.floor(t.z0 / CELL_SIZE);
    const cz1 = Math.floor(t.z1 / CELL_SIZE);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const key = cellKey(cx, cz);
        let bucket = grid.get(key);
        if (!bucket) {
          bucket = [];
          grid.set(key, bucket);
        }
        bucket.push(t);
      }
    }
  }
  return grid;
}

// Keep local triangles in world coordinates. The editor merges entire zones
// into a single mesh, so a scene pick for every footstep can be very costly.
export class PlayWorld {
  constructor(zone) {
    this.zone = zone;
    const meshes = zone.getSurfaceMeshes(null, true);
    this.doors = new PlayDoors(meshes.filter(mesh => zone.doorNode && mesh.parent === zone.doorNode));
    this.meshes = meshes.filter(mesh => !this.doors.leaves.has(mesh));
    this.moving = [...this.doors.leaves.keys()];
    // Falling past the lowest surface means there is nothing left to land on.
    this.bottom = this.meshes.reduce((low, mesh) =>
      Math.min(low, mesh.getBoundingInfo?.().boundingBox.minimumWorld.y ?? low), Infinity);
    // A separate collision face must swing with its door and hit the same
    // interaction target. Static triangles would block the open doorway.
    for (const hull of zone.boundaryMeshes) {
      const group = this.doors.leaves.has(hull.parent) ? this.moving : this.meshes;
      group.push(hull);
    }
    this.water = [];
    this.triangles = [];
    this.staticCount = 0;
    this.staticGrid = null;
    this.waterGrid = null;
    this._castStamp = 0;
    this._waterStart = new Vector3();
    this._tmpA = new Vector3();
    this._tmpB = new Vector3();
    this._tmpC = new Vector3();
  }

  prepare(position) {
    const { x, z } = position;
    if (this.center && Math.abs(this.center.x - x) < 24 && Math.abs(this.center.z - z) < 24) return;
    this.center = { x, z };
    this.triangles.length = this.water.length = 0;
    this.collect(this.meshes, this.triangles);
    this.staticCount = this.triangles.length;
    this.staticGrid = buildSpatialGrid(this.triangles, 0);
    this.refreshDoors();
    this.collect(this.zone.waterMeshes ?? [], this.water);
    this.waterGrid = buildSpatialGrid(this.water, 0);
  }

  refreshDoors() {
    this.triangles.length = this.staticCount;
    this.collect(this.moving, this.triangles);
  }

  collect(meshes, target, reach = 48) {
    const { x, z } = this.center;
    // Allow another 24 units for the chase camera outside the inner square.
    const left = x - reach, right = x + reach, near = z - reach, far = z + reach;
    const isWaterTarget = target === this.water;
    const a = this._tmpA, b = this._tmpB, c = this._tmpC;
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
      const m = world.m;
      const isIdentity = m[0] === 1 && m[5] === 1 && m[10] === 1 && m[15] === 1 &&
        m[1] === 0 && m[2] === 0 && m[3] === 0 && m[4] === 0 &&
        m[6] === 0 && m[7] === 0 && m[8] === 0 && m[9] === 0 &&
        m[11] === 0 && m[12] === 0 && m[13] === 0 && m[14] === 0;
      for (let i = 0; i < indices.length; i += 3) {
        const i0 = indices[i] * 3;
        const i1 = indices[i + 1] * 3;
        const i2 = indices[i + 2] * 3;
        let ax, ay, az, bx, by, bz, cx, cy, cz;
        if (isIdentity) {
          ax = vertices[i0]; ay = vertices[i0 + 1]; az = vertices[i0 + 2];
          bx = vertices[i1]; by = vertices[i1 + 1]; bz = vertices[i1 + 2];
          cx = vertices[i2]; cy = vertices[i2 + 1]; cz = vertices[i2 + 2];
        } else {
          Vector3.TransformCoordinatesFromFloatsToRef(vertices[i0], vertices[i0 + 1], vertices[i0 + 2], world, a);
          Vector3.TransformCoordinatesFromFloatsToRef(vertices[i1], vertices[i1 + 1], vertices[i1 + 2], world, b);
          Vector3.TransformCoordinatesFromFloatsToRef(vertices[i2], vertices[i2 + 1], vertices[i2 + 2], world, c);
          ax = a.x; ay = a.y; az = a.z;
          bx = b.x; by = b.y; bz = b.z;
          cx = c.x; cy = c.y; cz = c.z;
        }
        const x0 = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
        const x1 = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
        if (x1 < left || x0 > right) continue;
        const z0 = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz);
        const z1 = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz);
        if (z1 < near || z0 > far) continue;
        const y0 = ay < by ? (ay < cy ? ay : cy) : (by < cy ? by : cy);
        const y1 = ay > by ? (ay > cy ? ay : cy) : (by > cy ? by : cy);
        const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
        const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
        let nx = e1y * e2z - e1z * e2y;
        let ny = e1z * e2x - e1x * e2z;
        let nz = e1x * e2y - e1y * e2x;
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen > 0) {
          nx /= nLen; ny /= nLen; nz /= nLen;
        }
        if (isWaterTarget && Math.abs(ny) < 0.95) {
          continue;
        }
        target.push({
          mesh: owner,
          x0, x1, y0, y1, z0, z1,
          ax, ay, az, e1x, e1y, e1z, e2x, e2y, e2z,
          normal: new Vector3(nx, ny, nz),
          stamp : 0,
        });
      }
    }
  }

  // Two-sided tests also catch the inside of a closed door. For horizontal
  // motion ignore walkable slopes, which the downward probe follows instead.
  cast(origin, direction, length, wallsOnly = false, triangles = this.triangles) {
    const ox = origin.x, oy = origin.y, oz = origin.z;
    const dx = direction.x, dy = direction.y, dz = direction.z;
    const endX = ox + dx * length, endY = oy + dy * length, endZ = oz + dz * length;
    const x0 = ox < endX ? ox : endX, x1 = ox > endX ? ox : endX;
    const y0 = oy < endY ? oy : endY, y1 = oy > endY ? oy : endY;
    const z0 = oz < endZ ? oz : endZ, z1 = oz > endZ ? oz : endZ;
    let bestDist = length;
    let surface = null;

    const testTriangle = (t) => {
      if (t.x1 < x0 || t.x0 > x1 || t.z1 < z0 || t.z0 > z1 ||
          t.y1 < y0 || t.y0 > y1 ||
          (wallsOnly && Math.abs(t.normal.y) >= 0.65)) return;
      const dist = intersectTriangle(ox, oy, oz, dx, dy, dz, bestDist, t);
      if (dist >= 0) {
        bestDist = dist;
        surface = t;
      }
    };

    const grid = triangles === this.triangles
      ? this.staticGrid
      : triangles === this.water
        ? this.waterGrid
        : null;

    if (grid) {
      const stamp = ++this._castStamp;
      const cx0 = Math.floor(x0 / CELL_SIZE);
      const cx1 = Math.floor(x1 / CELL_SIZE);
      const cz0 = Math.floor(z0 / CELL_SIZE);
      const cz1 = Math.floor(z1 / CELL_SIZE);
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cz = cz0; cz <= cz1; cz++) {
          const bucket = grid.get(cellKey(cx, cz));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const t = bucket[i];
            if (t.stamp === stamp) continue;
            t.stamp = stamp;
            testTriangle(t);
          }
        }
      }
      // Also test dynamic door triangles appended after staticCount.
      if (triangles === this.triangles) {
        for (let i = this.staticCount; i < triangles.length; i++) {
          testTriangle(triangles[i]);
        }
      }
    } else {
      for (let i = 0; i < triangles.length; i++) {
        testTriangle(triangles[i]);
      }
    }

    return surface && { distance: bestDist, normal: surface.normal, mesh: surface.mesh };
  }

  // A drop looks for the highest swimmable surface below the pointer.
  // During movement the probe instead needs to be inside the volume.
  regionWaterLevel(p, dropDepth = 0) {
    let level = null;
    const regions = this.zone.metadata?.regions;
    if (!regions?.length) return null;
    for (let i = 0; i < regions.length; i++) {
      const { minVertex: min, maxVertex: max, regionType } = regions[i];
      if (!WATER_REGION_TYPES.has(regionType) || !min || !max || max[1] <= min[1]) {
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
    const start = this._waterStart.set(p.x, p.y + 0.05, p.z);
    const hit = this.cast(start, UP, 10000, false, this.water);
    const level = hit ? start.y + hit.distance : this.regionWaterLevel(p);
    if (!Number.isFinite(level) || this.cast(start, UP, level - start.y)) {
      return null;
    }
    return level;
  }
}
