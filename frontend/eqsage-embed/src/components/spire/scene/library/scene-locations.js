import { useEffect, useReducer, useRef, useState } from 'react';
import { gameController } from '../../../../viewer/controllers/GameController';
import { useMainContext } from '../../../main/context';
import { useZoneContext } from '../../../zone/zone-context';
import { locationApi, positionOf } from '../../drawers/location-data';
import { makeMarker } from '../../drawers/location-markers';
import { useOverlayContext } from '../../provider';
import { createLocationLayer } from './location-layer';

const readResource = { object: 'objects', groundSpawn: 'ground_spawns', trap: 'traps', zonePoint: 'zone_points' };

// The Locations and Items drawers own their own markers and editable
// previews. Outside those drawers keep saved, fixed placements visible.
// Area spawns have no single world position. Never invent one for them.
function useLayer(kind, hidden) {
  const { Spire, selectedZone } = useMainContext();
  const { reconcilePlacements } = useZoneContext();
  const zone = gameController.ZoneController;
  const { scene } = zone;
  const [rows, setRows] = useState(null);
  const [ready, setReady] = useState(false);
  const [attempt, reload] = useReducer(n => n + 1, 0);
  const append = useRef();
  useEffect(() => {
    if (hidden || !selectedZone?.zoneidnumber || !scene || scene.isDisposed) return;
    if (Spire?.mayReadZoneData?.(readResource[kind]) === false) {
      setRows([]);
      setReady(true);
      return;
    }
    setRows(null);
    setReady(false);
    const layer = createLocationLayer(kind, zone, setRows, setReady);
    append.current = layer.addSaved;
    const generation = zone.loadGeneration;
    locationApi(Spire, kind, selectedZone).load().then(rows => {
      if (append.current !== layer.addSaved || scene !== zone.scene || scene.isDisposed) return;
      layer.add(rows);
      reconcilePlacements(kind, generation);
    }).catch(layer.failed);
    return () => {
      append.current = null;
      layer.dispose();
    };
  }, [Spire, selectedZone, kind, scene, zone, hidden, attempt, reconcilePlacements]);

  return { rows, ready, reload, add: saved => append.current?.(saved) };
}

function useRecords(kind, active) {
  const { Spire, selectedZone } = useMainContext();
  const { reconcilePlacements } = useZoneContext();
  const { scene, loadGeneration } = gameController.ZoneController;
  const [records, set] = useState({});
  const [attempt, reload] = useReducer(n => n + 1, 0);
  useEffect(() => {
    if (!active || !selectedZone?.zoneidnumber || !scene || scene.isDisposed) return;
    // Optional layers survive Live. Recheck the session before restoring them.
    if (Spire?.mayReadZoneData?.(readResource[kind]) === false) {
      set({ failed: true });
      return;
    }
    let current = true;
    set({});
    locationApi(Spire, kind, selectedZone).load().then(rows => {
      if (!current || scene.isDisposed) return;
      set({ rows });
      reconcilePlacements(kind, loadGeneration);
    }).catch(() => { if (current) set({ failed: true }); });
    return () => { current = false; };
  }, [kind, active, scene, loadGeneration, Spire, selectedZone, attempt, reconcilePlacements]);
  return { ...(active && records), reload };
}

function useMarkers(kind, rows, visible) {
  const { scene } = gameController.ZoneController;
  useEffect(() => {
    if (!visible || !rows || !scene || scene.isDisposed) return;
    let source;
    for (const row of rows) {
      if (kind === 'groundSpawn' && row.min_x === row.max_x && row.min_y === row.max_y) continue;
      const p = positionOf(kind, row);
      if (!p) continue;
      const marker = source ? source.createInstance(source.name) : (source = makeMarker(scene, kind, false));
      marker.isPickable = false;
      marker.metadata = { workspaceMarker: true, sceneLocation: { kind, id: row.id } };
      marker.position.set(p.x, p.y + 1, p.z);
    }
    return () => source?.dispose(false, true);
  }, [kind, rows, visible, scene]);
}

// Owned by the zone, not by Edit or Play, so switching between them does not
// remove and rebuild every placed object.
export function useSceneLayers() {
  const { dialogState } = useOverlayContext();
  const objects = useLayer('object', !!dialogState.locations);
  const items = useLayer('groundSpawn', !!dialogState.items);
  return { objects, items };
}

export function useSceneLocations({ objects, items }, view, inspect = false, testTraps = false) {
  const { dialogState } = useOverlayContext();
  const show = kind => (view.layers[kind] || [...(view.isolated || [])].some(key => key.startsWith(kind + '/'))) &&
    !dialogState.locations;
  const traps = useRecords('trap', (inspect || testTraps || show('trap')) && !dialogState.locations);
  const points = useRecords('zonePoint', (inspect || show('zonePoint')) && !dialogState.locations);
  useMarkers('trap', traps.rows, show('trap'));
  useMarkers('zonePoint', points.rows, show('zonePoint'));
  useMarkers('groundSpawn', items.rows, (view.areas || !!view.isolated) && !dialogState.items);
  return {
    object: objects.rows, groundSpawn: items.rows, retryGround: items.reload, retryObjects: objects.reload,
    trap: traps.rows, zonePoint: points.rows, retryTraps: traps.reload, retryPoints: points.reload,
    ready: { object: objects.ready, groundSpawn: items.ready },
    failed: { trap: traps.failed, zonePoint: points.failed, object: objects.rows === false, groundSpawn: items.rows === false },
    add(kind, row) {
      return (kind === 'object' ? objects : items).add(row);
    },
  };
}
