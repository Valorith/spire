import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { cleanNameplateName, createSpawnNameplate, separateNameplates, sizeWorldNameplate } from './spawnNameplate';
import { LABEL_DISTANCE, NAMEPLATE_HEAD_CLEARANCE, PLANE_HEIGHT } from './spawnNameplateLayout';
import { isLiveCorpse } from './livePositions';
import { hitText } from './spawnPicking';

// Live models are thin instances, so only nearby actors need a transform
// for their billboard. Share Edit's textures, level badges and layout.
export function liveNameplates(scene, spawns) {
  const plates = new Map();
  const labels = [];
  let frame = 0;

  function place(actor, distance) {
    if (actor.kind === 2 || !actor.model?.parts.length) return;
    let plate = plates.get(actor.id);
    // Keep already-created planes just past their LOD cutoff to avoid
    // disposing and rebuilding them as a patrol crosses the threshold.
    if (distance > LABEL_DISTANCE + (plate ? 16 : 0)) return;
    if (plate && (plate.actor !== actor || plate.label.metadata.level !== (actor.level ?? null))) {
      plate.root.dispose();
      plates.delete(actor.id);
      plate = null;
    }
    if (!plate) {
      const corpse = isLiveCorpse(actor.kind);
      const root = new TransformNode(`live-${corpse ? 'remains' : actor.kind === 0 ? 'player' : 'npc'}-${actor.id}`, scene);
      const spawn = actor.kind === 1 ? spawns.spawns[actor.spawn]?.spawnEntry ?? {} : {};
      const text = (cleanNameplateName(actor.name) || 'Unknown') + (corpse ? '’s corpse' : '');
      const label = createSpawnNameplate(root, spawn, [text], actor);
      plate = { root, label, actor };
      plates.set(actor.id, plate);
    }
    plate.frame = frame;
    plate.root.position.set(actor.y, actor.groundY, actor.x);
    plate.label.metadata.baseY = actor.model.top * actor.scale + NAMEPLATE_HEAD_CLEARANCE + PLANE_HEIGHT / 2;
  }

  function layout(camera) {
    const engine = scene.getEngine();
    const scale = engine.getHardwareScalingLevel() || 1;
    const width = engine.getRenderWidth() * scale;
    const height = engine.getRenderHeight() * scale;
    const focal = height * Math.abs(camera.getProjectionMatrix().m[5]) / 2;
    const view = camera.getViewMatrix().m;
    for (const [id, plate] of plates) {
      if (plate.frame !== frame) {
        plate.root.dispose();
        plates.delete(id);
        continue;
      }
      sizeWorldNameplate(plate.label, view, focal, width, labels);
    }
    separateNameplates(labels, view, focal, width, height);
    labels.length = 0;
    frame++;
  }

  return {
    place, layout,
    pick(ray, limit) {
      let closest;
      for (const { actor, label } of plates.values()) {
        if (!label.isEnabled() || !label.isVisible ||
          Vector3.DistanceSquared(ray.origin, label.getAbsolutePosition()) > LABEL_DISTANCE ** 2) continue;
        const hit = ray.intersectsMesh(label);
        if (hit.hit && hit.distance < limit && hitText(hit)) {
          limit = hit.distance;
          closest = actor;
        }
      }
      return closest;
    },
    dispose() {
      for (const plate of plates.values()) plate.root.dispose();
      plates.clear();
    },
  };
}
