import { useEffect, useReducer, useRef, useState } from 'react';
import { gameController } from '../../../../viewer/controllers/GameController';
import { useMainContext } from '../../../main/context';
import { locationApi } from '../../drawers/location-data';
import { useOverlayContext } from '../../provider';
import { createLocationLayer } from './location-layer';

// The Locations and Items drawers own their own markers and editable
// previews. Outside those drawers keep saved, fixed placements visible.
// Area spawns have no single world position. Never invent one for them.
function useLayer(kind, hidden) {
  const { Spire, selectedZone } = useMainContext();
  const zone = gameController.ZoneController;
  const { scene } = zone;
  const [rows, setRows] = useState(null);
  const [attempt, reload] = useReducer(n => n + 1, 0);
  const append = useRef();
  useEffect(() => {
    if (hidden || !selectedZone?.zoneidnumber || !scene || scene.isDisposed) return;
    setRows(null);
    const layer = createLocationLayer(kind, zone, setRows);
    append.current = layer.addSaved;
    locationApi(Spire, kind, selectedZone).load().then(layer.add).catch(layer.failed);
    return () => {
      append.current = null;
      layer.dispose();
    };
  }, [Spire, selectedZone, kind, scene, zone, hidden, attempt]);

  return { rows, reload, add: saved => append.current?.(saved) };
}

export function useSceneLocations() {
  const { dialogState } = useOverlayContext();
  const objects = useLayer('object', !!dialogState.locations);
  const items = useLayer('groundSpawn', !!dialogState.items);
  return {
    object: objects.rows, groundSpawn: items.rows, retryGround: items.reload,
    add(kind, row) {
      return (kind === 'object' ? objects : items).add(row);
    },
  };
}
