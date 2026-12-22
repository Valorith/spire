import { useMainContext } from '../../../main/context';
import { useZoneContext } from '../../../zone/zone-context';
import { useAlertContext } from '../../../../context/alerts';
import { useReplayLoot } from '../npc-inventory';
import { usePublishNpc } from '../../nav-bar/spawn-nav/use-publish-npc';
import { applyDoorPlacement, loadDoorsForZone } from '../../door-loader';
import { doorEdits } from '../../door-edits';
import { writeLayout, postEdit, deleteRecord, RecordConflict } from '../../record-edit';
import { saveSpawnEntries } from '../../nav-bar/spawn-nav/spawn-entries';
import { queryEntities } from '../../entity-query';
import { spawnPayload } from '../../nav-bar/spawn-nav/spawn-edits';

// Publish acknowledged values, including database rounding, to the normal
// scene caches. A failed model reload is never a reason to repeat a write.
export function useLayoutWrites(locations) {
  const { Spire, gameController, selectedZone } = useMainContext();
  const { spawns, loadCallback, setSpawns, setDoors, doors, flushEdits, trackEdit, journal } = useZoneContext();
  const { openAlert } = useAlertContext();
  const replayLoot = useReplayLoot();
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
      // Saving a pending edit can add the entry that is now undone.
      const entry = journal.snapshot()[redo ? 'future' : 'past'].at(-1);
      await trackEdit(journal.replay(redo, async rows => {
        if (rows.length === 1 && rows[0].resource === 'placement') {
          const { id, expected } = rows[0];
          const { spawn, token } = expected.placement;
          let saved, result;
          if (spawn) {
            const deleted = await deleteRecord(Spire, 'spawn_2', spawn);
            result = deleted.restore ? { token: deleted.restore } : null;
          } else {
            saved = await postEdit(Spire, 'spawn_restore', { token });
            if (saved?.id !== id) throw new RecordConflict(null, 'Could not confirm restored spawn.');
            result = { spawn: spawnPayload(saved) };
          }
          if (zone.scene === scene && !scene.isDisposed) {
            try {
              await loadCallback(saved ? { type: 'create', spawn: saved } : { type: 'deleteSpawn', spawn });
            } catch {
              openAlert('Saved. Reload the zone to refresh the model.', 'warning');
            }
          }
          return [{ placement: result }];
        }
        if (rows.length === 1 && rows[0].resource === 'loot') return replayLoot(rows[0]);
        if (rows.length === 1 && rows[0].resource === 'spawnentry') {
          const { id, expected, changes } = rows[0];
          const members = spawns.filter(s => s.spawngroup_id === id);
          if (!members.length) throw new Error('Group is no longer in this zone');
          const known = new Map(members[0].spawnentries.map(e => [e.npc_id, e.npc_type]));
          const entries = await Promise.all(changes.entries.map(async entry => {
            const npc = known.get(entry.npc_id) ??
              (await queryEntities(Spire, 'NPC', String(entry.npc_id), 1))[0];
            if (npc?.id !== entry.npc_id) throw new Error('NPC unavailable');
            return { ...entry, npc_type: npc };
          }));
          await saveSpawnEntries(Spire, id, expected.entries, changes.entries);
          if (zone.scene === scene && !scene.isDisposed) {
            setSpawns(list => list.map(s => s.spawngroup_id === id ? { ...s, spawnentries: entries } : s));
            for (const member of members) {
              const selected = actors.spawns[member.id]?.spawnEntry?.npcTypeId;
              try {
                await actors.updateSpawn({ ...member, spawnentries: entries },
                  entries.some(e => e.npc_id === selected) ? selected : undefined);
              } catch {
                openAlert('Saved. Reload the zone to refresh the model.', 'warning');
              }
            }
          }
          return [changes];
        }
        const reset = rows.some(row => row.resource === 'door') && gameController.CameraController.play?.editDoors();
        try {
          const saved = await writeLayout(Spire, rows, { replay: true });
          await sync(rows, saved);
          return saved;
        } finally {
          if (reset) reset();
        }
      }));
      return entry;
    },
  };
}
