import { useMainContext } from '../../../main/context';
import { useZoneContext } from '../../../zone/zone-context';
import { spawnPreviewEntry } from '../../../../viewer/helpers/spawnPlacement';

// One NPC type can occur in several groups. Update the records everywhere,
// but preserve the particular variant currently displayed at each spawn.
export function usePublishNpc() {
  const { gameController, Spire } = useMainContext();
  const { setSpawns } = useZoneContext();
  return async saved => {
    const { id } = saved;
    const actors = gameController.SpawnController;
    if (Spire.Npcs?.npc) delete Spire.Npcs.npc[id];
    const affected = [];
    // ZoneProvider applies this updater synchronously to its latest rows,
    // including any position changes acknowledged while the save was pending.
    setSpawns(rows => rows.map(row => {
      if (!row.spawnentries?.some(entry => entry?.npc_id === id)) return row;
      const spawnentries = row.spawnentries.map(entry =>
        entry?.npc_id === id ? { ...entry, npc_type: saved } : entry);
      const next = { ...row, spawnentries };
      affected.push(next);
      return next;
    }));
    for (const row of affected) {
      const visual = actors.spawns[row.id]?.spawnEntry;
      if (spawnPreviewEntry(row.spawnentries, visual?.npcTypeId)?.npc_id === id) {
        await actors.updateSpawn(row, id);
      } else if (visual) {
        visual.spawnentries = row.spawnentries;
      }
    }
  };
}
