import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { cleanNameplateName, createSpawnNameplate, separateNameplates, sizeWorldNameplate } from './spawnNameplate';
import { LABEL_DISTANCE, NAMEPLATE_HEAD_CLEARANCE, PLANE_HEIGHT } from './spawnNameplateLayout';

// Live models are thin instances, so only nearby NPCs need a transform
// for their billboard. Share Edit's textures, level badges and layout.
export function liveNameplates(scene, spawns) {
  const plates = new Map();
  const labels = [];
  let frame = 0;

  function place(actor, distance) {
    if (actor.kind !== 1 || !actor.model?.parts.length) return;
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
      const root = new TransformNode('live-npc-' + actor.id, scene);
      const spawn = spawns.spawns[actor.spawn]?.spawnEntry ?? {};
      const text = cleanNameplateName(actor.name) || 'Unknown NPC';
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
    dispose() {
      for (const plate of plates.values()) plate.root.dispose();
      plates.clear();
    },
  };
}
