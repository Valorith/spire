import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { zoneSpawnScale } from 'sage-core/util/character-geometry';
import { getEQFileExists } from 'sage-core/util/fileHandler';
import { gameController } from '../../../../viewer/controllers/GameController';
import { BabylonSpawn } from '../../../../viewer/models/BabylonSpawn';
import { spawnYaw } from '../../../../viewer/helpers/spawnPlacement';
import { prepareGroundItem } from '../../../zone/processZone';
import { itemModel } from '../../drawers/location-data';

const origin = { x: 0, y: 0, z: 0, rotateX: 0, rotateY: 0, rotateZ: 0, scale: 1 };

// Both the catalogue camera and the pointer ghost use the actual client
// model. Neither owns a spawn ID, collision hull, nameplate or targeting mesh.
export async function previewModel({ kind, row }, scene, cancelled, cachedOnly = false) {
  const { SpawnController: actors, ZoneController: zone, rootFileSystemHandle: client } = gameController;
  const stale = () => cancelled() || scene.isDisposed || scene !== zone.scene;
  let actor, root, bounds, footHeight, nativeScale = 1;
  const dispose = () => {
    if (actor) actor.dispose();
    else root?.dispose();
  };
  try {
    if (kind === 'npc') {
      // Browsing a large result list must not start extracting character
      // archives. Reserve conversion for an actual placement.
      let model;
      if (cachedOnly) {
        for (const candidate of actors.getSpawnModelCandidates(row)) {
          if (await getEQFileExists('models', candidate + '.glb')) {
            model = candidate;
            break;
          }
        }
      } else {
        model = await actors.resolveAvailableSpawnModel(row);
      }
      if (!model || stale()) return null;
      actor = new BabylonSpawn({ ...row, x: 0, y: 0, z: 0, heading: 0 }, model, null);
      nativeScale = await zoneSpawnScale(client, row);
      if (stale() || !await actor.initializeCharacter(false, true) || stale()) {
        dispose();
        return null;
      }
      root = actor.rootNode;
      const idle = actor.getPreferredVisualAnimationGroup();
      if (idle) {
        actor.applyAnimationGroupFrame(idle, idle.from);
        actor.synchronizeSkeletonPose();
      }
      root.setEnabled(true);
      footHeight = actor.getGroundReferenceWorldY();
      const pose = actor.getVisualBounds();
      if (pose) bounds = {
        min: new Vector3(pose.minimum.x, pose.minimum.y, pose.minimum.z),
        max: new Vector3(pose.maximum.x, pose.maximum.y, pose.maximum.z),
      };
    } else {
      const item = kind === 'groundSpawn';
      const model = item ? itemModel(row.idfile) : row.name;
      if (!model) return null;
      if (item) {
        const ready = cachedOnly ? await getEQFileExists('items', model + '.glb')
          : await prepareGroundItem(model, client, stale);
        if (!ready || stale()) return null;
      }
      [root] = await zone.instantiateObjects(model, [origin], {
        scene, folder: item ? 'items' : 'objects', editable: true, preview: true, isCancelled: stale,
      });
    }
    if (!root || stale() || root.getScene() !== scene) {
      dispose();
      return null;
    }
    root.name = root.id = 'catalogue-preview';
    const meshes = [root, ...root.getChildMeshes()].filter(mesh => mesh.getTotalVertices?.());
    for (const mesh of [root, ...meshes]) {
      mesh.isPickable = false;
      mesh.checkCollisions = false;
      mesh.metadata = null;
      mesh.computeWorldMatrix(true);
    }
    bounds ??= root.getHierarchyBoundingVectors(true);
    root.setEnabled(false);
    if (!meshes.length || !Number.isFinite(bounds.max.subtract(bounds.min).length())) {
      dispose();
      return null;
    }
    return {
      root, bounds, meshes, nativeScale, dispose,
      place({ point, heading, scale, incline }) {
        root.setEnabled(!!point);
        if (!point) return;
        const multiplier = nativeScale * scale / 100;
        root.scaling.setAll(multiplier);
        root.rotation.set(0, spawnYaw(heading), -spawnYaw(incline));
        root.position.copyFrom(point);
        // The NPC pivot is above the feet. Doors and props use their
        // native hinge / origin, including when the user changes incline.
        if (actor) root.position.y -= (Number.isFinite(footHeight) ? footHeight : bounds.min.y) * multiplier;
        root.computeWorldMatrix(true);
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
