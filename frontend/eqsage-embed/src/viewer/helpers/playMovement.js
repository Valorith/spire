import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';

const DT = 1 / 60;
const HEIGHT = 5.8;
const STEP = 1.1;
const RADIUS = 1.1;
const FLOAT_DEPTH = 4.35;
const UP = Vector3.Up();
const DOWN = Vector3.Down();
const tmpAbove = new Vector3();
const tmpDir = new Vector3();
const tmpBefore = new Vector3();
const above = (v, height) => new Vector3(v.x, v.y + height, v.z);
const aboveToTmp = (v, height) => tmpAbove.set(v.x, v.y + height, v.z);

export class PlayMovement {
  grounded = true;
  velocity = 0;
  elapsed = 0;
  running = false;
  runSpeed = 1;
  moving = false;
  swimming = false;

  constructor(world, start) {
    this.world = world;
    this.start = start.clone();
    this.feet = start.clone();
  }

  static findStart(world, candidates) {
    for (const point of candidates) {
      if (!point || !point.asArray().every(Number.isFinite)) continue;
      world.prepare(point);
      // Prefer the floor immediately below the view. A safe point can be
      // slightly submerged in the floor or in a low-ceilinged corridor.
      for (const lift of [0.1, 3, 8]) {
        const origin = above(point, lift);
        const hit = world.cast(origin, DOWN, 10000);
        const depth = hit?.distance ?? 10000;
        const water = world.cast(origin, DOWN, depth, false, world.water);
        const level = water ? origin.y - water.distance : world.regionWaterLevel(origin, FLOAT_DEPTH);
        if (Number.isFinite(level) && level - FLOAT_DEPTH > origin.y - depth) {
          const feet = new Vector3(origin.x, level - FLOAT_DEPTH, origin.z);
          if (!world.cast(above(feet, 0.05), UP, HEIGHT)) {
            return feet;
          }
        }
        if (!hit) continue;
        if (Math.abs(hit.normal.y) < 0.65) break;
        const feet = above(origin, -hit.distance);
        if (!world.cast(above(feet, 0.05), UP, HEIGHT)) return feet;
        break;
      }
    }
    return null;
  }

  reset(position = this.start) {
    this.feet.copyFrom(position);
    this.grounded = true;
    this.moving = false;
    this.velocity = this.elapsed = 0;
    this.world.prepare(this.feet);
    this.swimming = this.inDeepWater();
    this.grounded = !this.swimming;
  }

  inDeepWater() {
    const level = this.world.waterLevel(this.feet);
    return Number.isFinite(level) && level - this.feet.y >= FLOAT_DEPTH - 0.01;
  }

  jump() {
    if (this.swimming) {
      // A fresh jump at the surface lets the player climb onto a bank.
      if (this.world.waterLevel(this.feet) - this.feet.y > FLOAT_DEPTH + 0.15) {
        return;
      }
      this.swimming = false;
      this.velocity = 21;
    } else if (this.grounded) {
      this.velocity = 18;
    } else {
      return;
    }
    this.grounded = false;
  }

  advance(seconds, keys, yaw, pitch = 0) {
    const forward = Number(keys.has('forward')) - Number(keys.has('backward'));
    const right = Number(keys.has('right')) - Number(keys.has('left'));
    this.steer = Math.atan2(right, forward);
    this.running = keys.has('sprint');
    const vertical = Number(keys.has('ascend') || keys.has('surface')) - Number(keys.has('descend'));
    const dive = vertical || (Math.abs(pitch) > 0.22 ? -forward * Math.sin(pitch) : 0);
    const scale = DT / Math.max(1, Math.hypot(forward, right));
    const dx = (forward * Math.sin(yaw) + right * Math.cos(yaw)) * scale;
    const dz = (forward * Math.cos(yaw) - right * Math.sin(yaw)) * scale;
    // Bound catch-up after a slow frame or a backgrounded tab.
    this.elapsed += Math.min(seconds, 0.15);
    while (this.elapsed >= DT) {
      this.elapsed -= DT;
      const speed = this.swimming ? (this.running ? 13 : 9) : (this.running ? 24 : 15) * this.runSpeed;
      this.step(dx * speed, dz * speed, dive);
    }
  }

  // Sweep at shin, chest and head height. The lower probe clears a stair
  // only while grounded. Project the remaining displacement along the wall.
  slide(dx, dz, retry = true) {
    const distance = Math.hypot(dx, dz);
    if (distance < 0.0001) return;
    const dirX = dx / distance;
    const dirZ = dz / distance;
    tmpDir.set(dirX, 0, dirZ);
    let limit = distance;
    let wall;
    const lowHeight = this.grounded || this.swimming ? STEP : 0.1;
    const rayLength = distance + RADIUS;
    for (let i = 0; i < 3; i++) {
      const height = i === 0 ? lowHeight : i === 1 ? HEIGHT / 2 : HEIGHT - 0.05;
      const hit = this.world.cast(aboveToTmp(this.feet, height), tmpDir, rayLength, true);
      if (hit && hit.distance - RADIUS < limit) {
        limit = Math.max(0, hit.distance - RADIUS);
        wall = hit.normal;
      }
    }
    this.feet.x += dirX * limit;
    this.feet.z += dirZ * limit;
    if (!wall || !retry) return;
    const along = (dirX * wall.z - dirZ * wall.x) * (distance - limit) /
      (wall.x * wall.x + wall.z * wall.z);
    this.slide(wall.z * along, -wall.x * along, false);
  }

  swim(before, level, dive) {
    const p = this.feet;
    const surface = level - FLOAT_DEPTH;
    const dy = Math.min(surface - p.y, dive * 10 * DT);
    const floor = this.world.cast(aboveToTmp(p, STEP), DOWN, 2 * STEP);
    const rise = floor ? STEP - floor.distance : -Infinity;
    const motion = Math.max(rise, dy);
    if (this.world.cast(aboveToTmp(p, 0.05 + Math.max(0, rise)), UP, HEIGHT - 0.05)) {
      p.copyFrom(before);
      this.swimming = this.inDeepWater();
      this.moving = false;
      return;
    } else if (motion <= 0 || !this.world.cast(aboveToTmp(p, HEIGHT), UP, motion)) {
      p.y += motion;
    }
    this.velocity = 0;
    this.moving = Vector3.DistanceSquared(p, before) > 0.000001;
    this.grounded = p.y > surface + 0.01;
    this.swimming = !this.grounded;
  }

  step(dx, dz, dive = 0) {
    const p = this.feet;
    this.world.prepare(p);
    tmpBefore.copyFrom(p);
    this.slide(dx, dz);
    // Airborne feet can pass just below a ledge. A stair-height probe
    // there would sample a body of water on top of the ceiling.
    const probe = this.grounded || this.swimming ? STEP : 0.01;
    let water = this.world.waterLevel(aboveToTmp(p, probe));
    if (Number.isFinite(water) && water - p.y >= FLOAT_DEPTH - 0.01 &&
        (this.swimming || this.velocity <= 0)) {
      this.swim(tmpBefore, water, dive);
      return;
    }
    this.swimming = false;
    this.velocity = Math.max(-54, this.velocity - 48 * DT);
    const dy = this.velocity * DT;
    const lift = this.grounded ? STEP : 0.01;
    const floorReach = lift + STEP + 1;
    const maxLandDist = lift + (this.grounded ? STEP : -dy) + 0.001;
    const hit = this.world.cast(aboveToTmp(p, lift), DOWN, floorReach);
    const rise = hit ? lift - hit.distance : 0;
    // Measure from the feet at the end of this step. A floor farther
    // below a falling player cannot supply headroom until they reach it.
    let landing = dy <= 0 && hit && Math.abs(hit.normal.y) >= 0.65 && hit.distance <= maxLandDist
      ? lift - hit.distance : null;
    const offset = landing ?? Math.min(0, dy);
    if ((hit && Math.abs(hit.normal.y) < 0.65 && rise > 0) ||
        this.world.cast(aboveToTmp(p, 0.05 + offset), UP, HEIGHT - 0.05)) {
      p.copyFrom(tmpBefore);
      water = this.world.waterLevel(aboveToTmp(p, probe));
      const retryHit = this.world.cast(aboveToTmp(p, lift), DOWN, floorReach);
      landing = dy <= 0 && retryHit && Math.abs(retryHit.normal.y) >= 0.65 && retryHit.distance <= maxLandDist
        ? lift - retryHit.distance : null;
    }
    this.moving = Vector3.DistanceSquared(p, tmpBefore) > 0.000001;

    if (dy > 0) {
      const ceiling = this.world.cast(aboveToTmp(p, HEIGHT), UP, dy + 0.01);
      if (ceiling) this.velocity = 0;
      else p.y += dy;
      return;
    }
    if (landing !== null) {
      p.y += landing;
      this.velocity = 0;
      this.grounded = true;
    } else {
      if (Number.isFinite(water) && dy < 0 && p.y >= water - FLOAT_DEPTH && p.y + dy <= water - FLOAT_DEPTH) {
        p.y = water - FLOAT_DEPTH;
        this.velocity = 0;
        this.swimming = true;
      } else {
        p.y += dy;
      }
      this.grounded = false;
    }
    const { bottom } = this.world;
    if (p.y < (Number.isFinite(bottom) ? bottom - 100 : this.start.y - 2000)) this.reset();
  }
}
