import { useMainContext } from '../../../main/context';
import { useZoneContext } from '../../../zone/zone-context';
import { useAlertContext } from '../../../../context/alerts';
import { usePublishNpc } from '../../nav-bar/spawn-nav/use-publish-npc';
import { applyDoorPlacement, loadDoorsForZone } from '../../door-loader';
import { doorEdits } from '../../door-edits';
import { writeLayout } from '../../record-edit';
import { spawnPayload } from '../../nav-bar/spawn-nav/spawn-edits';

// Publish acknowledged values, including database rounding, to the normal
// scene caches. A failed model reload is never a reason to repeat a write.
export function useLayoutWrites(locations) {
  const { Spire, gameController, selectedZone } = useMainContext();
  const { setSpawns, setDoors, doors, flushEdits, trackEdit, journal } = useZoneContext();
  const { openAlert } = useAlertContext();
  const publishNpc = usePublishNpc();
  const { ZoneController: zone, SpawnController: actors } = gameController;
  const scene = zone.scene;
  const publish = async (rows, result) => {
    if (zone.scene !== scene || scene.isDisposed) return;
    const points = new Map(), groups = new Map();
    const npcs = [];
    let doorsChanged = false, reloadDoors = false;
    rows.forEach(({ id, resource, changes }, i) => {
      const saved = result[i];
      if (resource === 'spawn_2') points.set(id, spawnPayload(saved));
      if (resource === 'npc_type') npcs.push(saved);
      if (resource === 'spawngroup') groups.set(id, saved);
      if (resource === 'door') {
        const door = doors.find(d => d.id === id);
        if (!door || 'name' in changes || 'opentype' in changes || door.name !== saved.name || door.opentype !== saved.opentype) {
          reloadDoors = true;
          return;
        }
        // The loaded door cache and drawer share the same record identities.
        Object.assign(door, saved);
        const mesh = zone.doorNode?.getChildren().find(node => node.dataReference?.id === id);
        if (mesh && !mesh.isDisposed()) applyDoorPlacement(mesh, saved);
        doorsChanged = true;
      }
    });
    if (points.size || groups.size) {
      const changed = [];
      setSpawns(old => old.map(row => {
        const spawn = points.get(row.id);
        const group = groups.get(row.spawngroup_id);
        if (!spawn && !group) return row;
        const next = { ...row, ...spawn, ...(group && { spawngroup: group }) };
        changed.push(next);
        return next;
      }));
      changed.forEach(row => actors.moveSpawn(row));
    }
    if (rows.some(r => r.resource === 'ground_spawn')) locations.retryGround();
    if (rows.some(r => r.resource === 'object')) locations.retryObjects();
    if (rows.some(r => r.resource === 'trap')) locations.retryTraps();
    if (rows.some(r => r.resource === 'zone_point')) locations.retryPoints();
    if (reloadDoors) {
      const data = await loadDoorsForZone({ Spire, selectedZone, gameController, forceReload: true });
      if (!data.cancelled) setDoors([...data.doors]);
    } else if (doorsChanged) setDoors(old => [...old]);
    for (const npc of npcs) await publishNpc(npc);
  };
  const drain = async () => {
    await (zone.doorNode && doorEdits(zone.doorNode).flush());
    if (!await flushEdits() || scene !== zone.scene || scene.isDisposed) throw new Error('Finish pending changes first.');
  };
  const sync = async (rows, saved) => {
    try {
      await publish(rows, saved);
    } catch {
      openAlert('Saved. Reload the zone to refresh the models.', 'warning');
    }
  };
  return {
    async save(rows, label, finishPreview) {
      await drain();
      return trackEdit((async () => {
        const saved = await writeLayout(Spire, rows, { label });
        finishPreview();
        await sync(rows, saved);
      })());
    },
    async replay(redo) {
      await drain();
      return trackEdit(journal.replay(redo, async rows => {
        const reset = rows.some(row => row.resource === 'door') && gameController.CameraController.play?.editDoors();
        try {
          const saved = await writeLayout(Spire, rows, { replay: true });
          await sync(rows, saved);
          return saved;
        } finally {
          if (reset) reset();
        }
      }));
    },
  };
}
