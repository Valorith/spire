import { useMainContext } from '../../../main/context';
import { useZoneContext } from '../../../zone/zone-context';
import { spawnPreviewEntry } from '../../../../viewer/helpers/spawnPlacement';

// Everything the model or its nameplate is built from. Any other field can
// change without converting and rebuilding each NPC that uses the type.
const APPEARANCE = /^(?:name|lastname|size)$|level|race|gender|texture|face|luclin|tint|heros|drakkin|bodytype|model/i;
// Records leave out fields that were never set. Those equal zero.
const value = field => String(field || 0);
const looksDifferent = (before, after) => Object.keys(after).some(key =>
  APPEARANCE.test(key) && value(before[key]) !== value(after[key]));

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
    let failed;
    for (const row of affected) {
      const visual = actors.spawns[row.id]?.spawnEntry;
      if (spawnPreviewEntry(row.spawnentries, visual?.npcTypeId)?.npc_id === id) {
        // The visual still holds the values its model was built from.
        if (visual?.npcTypeId === id && !looksDifferent(visual, saved)) {
          actors.moveSpawn({ ...visual, ...saved, ...row, npcTypeId: id });
          continue;
        }
        try {
          await actors.updateSpawn(row, id);
        } catch (error) {
          // One model that cannot load must not leave the others outdated.
          failed ??= error;
        }
      } else if (visual) {
        visual.spawnentries = row.spawnentries;
      }
    }
    if (failed) throw failed;
  };
}
