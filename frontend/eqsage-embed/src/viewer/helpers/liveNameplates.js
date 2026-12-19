import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { cleanNameplateName, createSpawnNameplate, separateNameplates, sizeWorldNameplate } from './spawnNameplate';
import { LABEL_DISTANCE, NAMEPLATE_HEAD_CLEARANCE, PLANE_HEIGHT } from './spawnNameplateLayout';
import { isLiveCorpse, LiveKind } from './livePositions';
import { hitText } from './spawnPicking';

// Live models are thin instances, so only nearby actors need a transform
// for their billboard. Share Edit's textures, level badges and layout.
export function liveNameplates(scene) {
  const plates = new Map();
  const labels = [];
  let dirty = false;

  function remove(id, plate) {
    plate.root.dispose();
    plates.delete(id);
    dirty = true;
  }

  function prune(actors, visible) {
    for (const [id, plate] of plates) {
      if (actors.get(id) !== plate.actor || !visible[plate.actor.category]) remove(id, plate);
    }
  }

  function place(actor, distance) {
    if (actor.kind === LiveKind.Pet) return;
    let plate = plates.get(actor.id);
    // Keep already-created planes just past their LOD cutoff to avoid
    // disposing and rebuilding them as a patrol crosses the threshold.
    if (!actor.model?.parts.length || distance > LABEL_DISTANCE + (plate ? 16 : 0)) {
      if (plate) remove(actor.id, plate);
      return;
    }
    if (plate && (plate.actor !== actor || plate.label.metadata.level !== (actor.level ?? null))) {
      remove(actor.id, plate);
      plate = null;
    }
    const corpse = isLiveCorpse(actor.kind);
    const height = Math.max(actor.model.top * actor.scale, corpse ? 2.4 : 0);
    const baseY = height + NAMEPLATE_HEAD_CLEARANCE + PLANE_HEIGHT / 2;
    if (plate && plate.label.metadata.baseY === baseY &&
        plate.root.position.equalsToFloats(actor.y, actor.groundY, actor.x)) return;
    if (!plate) {
      const root = new TransformNode(`live-${corpse ? 'remains' : actor.kind === LiveKind.Player ? 'player' : 'npc'}-${actor.id}`, scene);
      const text = (cleanNameplateName(actor.name) || 'Unknown') + (corpse ? '’s corpse' : '');
      // Live has no editable spawn group. Share the same artwork and level
      // badge without advertising the Edit-only group switcher.
      const label = createSpawnNameplate(root, {}, [text], actor);
      plate = { root, label, actor };
      plates.set(actor.id, plate);
    }
    plate.root.position.set(actor.y, actor.groundY, actor.x);
    plate.label.metadata.baseY = baseY;
    dirty = true;
  }

  function layout(camera, viewChanged) {
    // Any nearby change can affect collisions with the other labels.
    // Distant patrols and animation-only frames leave the layout intact.
    if (!dirty && !viewChanged) return;
    dirty = false;
    if (!plates.size) return;
    const engine = scene.getEngine();
    const scale = engine.getHardwareScalingLevel() || 1;
    const width = engine.getRenderWidth() * scale;
    const height = engine.getRenderHeight() * scale;
    const focal = height * Math.abs(camera.getProjectionMatrix().m[5]) / 2;
    const view = camera.getViewMatrix().m;
    for (const { label } of plates.values()) sizeWorldNameplate(label, view, focal, width, labels);
    separateNameplates(labels, view, focal, width, height);
    labels.length = 0;
  }

  return {
    place, prune, layout,
    pick(ray, limit, actors, visible) {
      let closest;
      for (const { actor, label } of plates.values()) {
        if (!visible[actor.category] || !label.isEnabled() || !label.isVisible ||
          Vector3.DistanceSquared(ray.origin, label.getAbsolutePosition()) > LABEL_DISTANCE ** 2) continue;
        const hit = ray.intersectsMesh(label);
        if (hit.hit && hit.distance < limit && actors.get(actor.id) === actor && hitText(hit)) {
          limit = hit.distance;
          closest = actor;
        }
      }
      return closest && { actor: closest, distance: limit };
    },
    dispose() {
      for (const plate of plates.values()) plate.root.dispose();
      plates.clear();
    },
  };
}
