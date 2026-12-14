import { useEffect, useRef, useState } from 'react';
import { gameController } from '../../../../viewer/controllers/GameController';
import { useMainContext } from '../../../main/context';
import { itemModel, locationApi, modelKey, objectPlacement, positionOf } from '../../drawers/location-data';
import { eqHeadingToDegrees } from '../../door-placement';
import { useOverlayContext } from '../../provider';

function groupByModel(kind, rows) {
  const groups = new Map();
  const items = kind === 'groundSpawn';
  for (const row of rows) {
    if (items && (row.min_x !== row.max_x || row.min_y !== row.max_y)) continue;
    const point = positionOf(kind, row);
    const model = items ? itemModel(row.name) : modelKey(row.objectname);
    if (!point || !model || /[\\/]/.test(model)) continue;
    if (!groups.has(model)) groups.set(model, []);
    const coords = items
      ? { ...point, rotateX: 0, rotateY: eqHeadingToDegrees(row.heading), rotateZ: 0, scale: 1 }
      : objectPlacement(row);
    groups.get(model).push({ ...coords, id: row.id });
  }
  return groups;
}

// The Locations and Items drawers own their own markers and editable
// previews. Outside those drawers keep saved, fixed placements visible.
// Area spawns have no single world position. Never invent one for them.
function useLayer(kind, hidden) {
  const { Spire, selectedZone } = useMainContext();
  const zone = gameController.ZoneController;
  const { scene } = zone;
  const [rows, setRows] = useState(null);
  const append = useRef();
  useEffect(() => {
    if (hidden || !selectedZone?.zoneidnumber || !scene || scene.isDisposed) return;
    setRows(null);
    const meshes = [];
    const records = new Map();
    let cancelled = false;
    const stale = () => cancelled || scene.isDisposed || zone.scene !== scene;
    // A save can finish before the initial list arrives. Append only new
    // IDs so a late response can't erase it, or redraw a whole zone.
    const add = async (batch, justSaved = false) => {
      if (stale()) return;
      const fresh = batch.filter(row => !records.has(row.id));
      for (const row of fresh) records.set(row.id, row);
      setRows([...records.values()]);
      for (const [name, poses] of groupByModel(kind, fresh)) {
        if (stale()) return;
        // Only load converted files. Browsing a zone must never convert
        // the equipment archive or change the client's configured assets.
        const placed = await zone.instantiateObjects(name, poses, {
          scene, folder: kind === 'groundSpawn' ? 'items' : 'objects', preview: true, isCancelled: stale,
        }).catch(() => []);
        if (justSaved && !placed.length && !stale()) throw new Error('Could not display the new model');
        for (const mesh of placed) {
          if (stale()) {
            mesh.dispose();
            continue;
          }
          const row = poses[mesh.metadata.placementIndex];
          mesh.metadata = { sceneLocation: { id: row.id, kind } };
          mesh.isPickable = false;
          mesh.checkCollisions = false;
          meshes.push(mesh);
        }
      }
    };
    append.current = saved => add([saved], true);
    locationApi(Spire, kind, selectedZone).load().then(add).catch(() => {
      if (!stale() && !records.size) setRows(false);
    });
    return () => {
      cancelled = true;
      append.current = null;
      meshes.forEach(mesh => mesh.dispose());
    };
  }, [Spire, selectedZone, kind, scene, zone, hidden]);

  return { rows, add: saved => append.current?.(saved) };
}

export function useSceneLocations() {
  const { dialogState } = useOverlayContext();
  const objects = useLayer('object', !!dialogState.locations);
  const items = useLayer('groundSpawn', !!dialogState.items);
  return {
    object: objects.rows, groundSpawn: items.rows,
    add(kind, row) {
      return (kind === 'object' ? objects : items).add(row);
    },
  };
}
