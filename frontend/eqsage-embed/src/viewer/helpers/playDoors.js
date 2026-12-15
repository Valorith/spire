import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { teleport } from './doorLinks.js';

const REACH = 15;
const TURN = Math.PI / 2;

// Only hinged leaves. The doors table also contains tents, portals, signs
// and invisible triggers. Play Mode never runs server actions or writes rows.
export class PlayDoors {
  constructor(meshes) {
    this.leaves = new Map();
    this.interactions = [];
    this.active = new Set();
    for (const mesh of meshes) {
      const row = mesh.dataReference;
      if (row && teleport(row)) {
        this.interactions.push({ mesh, center: mesh.getBoundingInfo().boundingBox.centerWorld.clone() });
      }
      if (!row || ![0, 6].includes(Number(row.opentype))) {
        continue;
      }
      this.leaves.set(mesh, {
        mesh, yaw   : mesh.rotation.y, angle : 0, target: 0, timer : 0,
        delay : Number(row.disable_timer) ? 0 : Math.max(0, Number(row.close_timer_ms ?? 5000)) / 1000,
        center: mesh.getBoundingInfo().boundingBox.centerWorld.clone(),
      });
    }
    this.interactions.push(...this.leaves.values());
  }

  use(world, feet, yaw, ray, test) {
    const eye = feet.add(new Vector3(0, 4, 0));
    const hit = ray && world.cast(ray.origin, ray.direction, REACH + 24);
    if (ray && !this.leaves.has(hit?.mesh) && !(test && hit?.mesh?.dataReference && teleport(hit.mesh.dataReference))) {
      return false;
    }
    let best, score = Infinity;
    for (const door of test ? this.interactions : this.leaves.values()) {
      const { mesh } = door;
      if (mesh.isDisposed() || (ray && mesh !== hit.mesh)) {
        continue;
      }
      const point = ray ? ray.origin.add(ray.direction.scale(hit.distance)) : door.center;
      const delta = point.subtract(eye);
      const distance = delta.length();
      if (distance > REACH || distance < 0.001) {
        continue;
      }
      delta.scaleInPlace(1 / distance);
      const facing = Math.sin(yaw) * delta.x + Math.cos(yaw) * delta.z;
      if (!ray && facing < (door.target ? -0.25 : 0.35)) {
        continue;
      }
      const obstacle = world.cast(eye, delta, distance);
      if (obstacle && obstacle.mesh !== mesh) {
        continue;
      }
      const rank = distance - facing * 6;
      if (rank < score) {
        score = rank;
        best = door;
      }
    }
    if (!best) {
      return false;
    }
    const opening = !best.target;
    if (test) {
      const result = test(best.mesh.dataReference, opening);
      if (!result.allowed) return false;
      for (const leaf of this.leaves.values()) {
        if (result.linked?.has(leaf.mesh.dataReference.id)) this.swing(leaf, feet, opening);
      }
    }
    if (this.leaves.has(best.mesh)) this.swing(best, feet, opening);
    return true;
  }

  swing(best, feet, opening) {
    const { mesh, center } = best;
    const hinge = mesh.position;
    // Swing away from the approaching player on either side of the doorway.
    const side = (center.z - hinge.z) * (feet.x - hinge.x) - (center.x - hinge.x) * (feet.z - hinge.z);
    best.target = opening ? (side > 0 ? -TURN : TURN) : 0;
    best.timer = 0;
    this.active.add(best);
  }

  update(seconds, feet) {
    if (!this.active.size) return false;
    let moved = false;
    for (const door of this.active) {
      const { mesh, angle } = door;
      if (mesh.isDisposed()) {
        this.active.delete(door);
        continue;
      }
      if (door.timer > 0 && (door.timer -= seconds) <= 0) {
        door.target = 0;
      }
      if (angle === door.target) {
        if (door.timer <= 0) {
          this.active.delete(door);
        }
        continue;
      }
      const remaining = door.target - angle;
      const next = angle + Math.sign(remaining) * Math.min(Math.abs(remaining), seconds * 4);
      // Pause a closing leaf before it sweeps through the player.
      const box = mesh.getBoundingInfo().boundingBox;
      if (!door.target && feet.y < box.maximumWorld.y && feet.y + 5.8 > box.minimumWorld.y) {
        const px = feet.x - mesh.position.x;
        const pz = feet.z - mesh.position.z;
        const armX = door.center.x - mesh.position.x;
        const armZ = door.center.z - mesh.position.z;
        const cosNext = Math.cos(next);
        const sinNext = Math.sin(next);
        const x = armX * cosNext + armZ * sinNext;
        const z = armZ * cosNext - armX * sinNext;
        const fraction = Math.max(0, Math.min(2, (px * x + pz * z) / (x * x + z * z || 1)));
        if (Math.hypot(px - x * fraction, pz - z * fraction) < 1.5) {
          continue;
        }
      }
      door.angle = next;
      mesh.rotation.y = door.yaw + next;
      mesh.computeWorldMatrix(true);
      if (next === door.target) {
        if (next) {
          door.timer = door.delay;
          if (door.timer <= 0) {
            this.active.delete(door);
          }
        } else {
          this.active.delete(door);
        }
      }
      moved = true;
    }
    return moved;
  }

  reset() {
    this.active.clear();
    for (const door of this.leaves.values()) {
      if (door.mesh.isDisposed()) {
        continue;
      }
      door.timer = door.angle = door.target = 0;
      door.mesh.rotation.y = door.yaw;
      door.mesh.computeWorldMatrix(true);
    }
  }
}
