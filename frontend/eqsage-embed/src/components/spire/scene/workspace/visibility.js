import { useLayoutEffect, useSyncExternalStore } from 'react';
import { gameController } from '../../../../viewer/controllers/GameController';
import { editorHidden, filtered, sceneView, visibleInView } from '../../../../viewer/helpers/sceneVisibility';

export function useView() {
  const store = sceneView(gameController.ZoneController?.scene);
  return useSyncExternalStore(store.subscribe, store.snapshot);
}

// Hidden meshes still belong to the zone. In particular the collision world
// must keep doors, and spawn LOD must not resurrect a hidden NPC each frame.
export function useVisibility(view, excluded) {
  const { ZoneController: zone, SpawnController: actors } = gameController;
  const { scene } = zone;
  useLayoutEffect(() => {
    if (!scene || scene.isDisposed || (!filtered(view) && !excluded?.size)) return;
    const hidden = new Map();
    const restore = mesh => {
      editorHidden.delete(mesh);
      if (!mesh.isDisposed()) mesh.setEnabled(hidden.get(mesh));
      hidden.delete(mesh);
    };
    const filter = (kind, id, mesh, height) => {
      if (!mesh || mesh.isDisposed()) return;
      if (!excluded?.has(kind + '/' + id) && visibleInView(view, kind, id, height)) {
        if (hidden.has(mesh)) restore(mesh);
        return;
      }
      if (!hidden.has(mesh)) hidden.set(mesh, mesh.isEnabled(false));
      editorHidden.add(mesh);
      if (mesh.isEnabled(false)) mesh.setEnabled(false);
    };
    let dirty = true;
    const added = () => { dirty = true; };
    const update = () => {
      if (!dirty || scene.isDisposed) return;
      dirty = false;
      for (const mesh of hidden.keys()) if (mesh.isDisposed()) restore(mesh);
      for (const [id, actor] of Object.entries(actors.spawns)) {
        filter('npc', id, actor.rootNode, actor.rootNode?.position.y);
      }
      for (const [id, marker] of actors.missingSpawnMarkers) {
        filter('npc', id, marker, marker.metadata?.spawn?.z);
      }
      for (const mesh of zone.doorNode?.getChildren() || []) {
        if (mesh.dataReference) filter('door', mesh.dataReference.id, mesh, mesh.position.y);
      }
      for (const mesh of scene.meshes) {
        const ref = mesh.metadata?.sceneLocation;
        if (ref) filter(ref.kind, ref.id, mesh, mesh.position.y - (mesh.metadata.workspaceMarker ? 1 : 0));
      }
    };
    update();
    // Asynchronous model imports publish metadata after mesh construction.
    const observer = scene.onNewMeshAddedObservable.add(added);
    const interval = setInterval(added, 750);
    scene.registerBeforeRender(update);
    return () => {
      clearInterval(interval);
      scene.onNewMeshAddedObservable.remove(observer);
      scene.unregisterBeforeRender(update);
      for (const mesh of hidden.keys()) restore(mesh);
      if (!scene.isDisposed && zone.scene === scene) actors.setSpawnLOD(gameController.settings.spawnLOD);
    };
  }, [view, excluded, scene, actors, zone]);
}
