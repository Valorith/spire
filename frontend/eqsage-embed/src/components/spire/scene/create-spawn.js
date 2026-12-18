import { v4 } from 'uuid';
import { postEdit } from '../record-edit';
import { spawnPayload, recordPlacement } from '../nav-bar/spawn-nav/spawn-edits';
import { entryPayload, makeSpawnEntry } from '../nav-bar/spawn-nav/spawn-entries';

export async function createSpawn(Spire, zone, npc, point, { heading = 0, respawntime = 1200, variance = 0, newName, size } = {}) {
  const template = newName !== undefined;
  const created = await postEdit(Spire, template ? 'spawn_template' : 'spawn_2', {
    name  : v4(), npc_id: npc.id,
    ...(template && { template_name: npc.name, npc_name: newName, npc_size: size }),
    spawn : {
      _condition   : 0, cond_value   : 1, heading, max_expansion: -1, min_expansion: -1,
      pathgrid     : 0, respawntime, variance,
      version      : Number(zone.version ?? 0), zone         : zone.short_name,
      x            : point.z, y            : point.x, z            : point.y,
    },
  });
  if (template) {
    const entry = created.spawnentries?.[0];
    if (!entry?.npc_type?.id || entry.npc_id !== entry.npc_type.id || entry.npc_id === npc.id) {
      throw new Error('Missing created NPC');
    }
    recordPlacement(Spire, created);
    return created;
  }
  recordPlacement(Spire, created);
  const entry = makeSpawnEntry(created.spawngroup_id, npc);
  return { ...created, spawnentries: [{ ...entry, npc_type: npc }] };
}

export async function copySpawn(Spire, zone, source, position, mode) {
  const spawnentries = source.spawnentries.map(row => entryPayload(row, source.spawngroup_id));
  const created = await postEdit(Spire, 'spawn_copy', {
    source: { ...spawnPayload(source), spawnentries }, name: v4(), mode, position, version: Number(zone.version ?? 0),
  });
  recordPlacement(Spire, created);
  const npcs = new Map(source.spawnentries.map(entry => [entry.npc_id, entry.npc_type]));
  return {
    ...created,
    spawnentries: created.spawnentries.map(row => ({ ...row, npc_type: npcs.get(row.npc_id) })),
  };
}
