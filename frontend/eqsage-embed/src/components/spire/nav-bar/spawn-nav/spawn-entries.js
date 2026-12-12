export const makeSpawnEntry = (groupId, npc, chance = 100) => ({
  spawngroup_id         : groupId,
  npc_id                : npc.id,
  chance,
  condition_value_filter: 1,
  content_flags         : null,
  content_flags_disabled: null,
  max_expansion         : -1,
  max_time              : 0,
  min_expansion         : -1,
  min_time              : 0,
});

export const entryFields = [
  'chance', 'condition_value_filter', 'min_time', 'max_time', 'min_expansion', 'max_expansion',
  'content_flags', 'content_flags_disabled',
];
const inRange = (value, low, high) => Number.isInteger(value) && value >= low && value <= high;
export const validEntry = (row) =>
  inRange(row.chance, 0, 32767) && inRange(row.condition_value_filter ?? 1, 0, 65535) &&
  inRange(row.min_time ?? 0, 0, 24) && inRange(row.max_time ?? 0, 0, 24) &&
  inRange(row.min_expansion ?? -1, -1, 127) && inRange(row.max_expansion ?? -1, -1, 127) &&
  (!(row.max_expansion >= 0) || (row.min_expansion ?? -1) <= row.max_expansion);

// The server sums eligible weights after time, condition and content checks.
// A group with more than one condition can legitimately exceed 100.
export const validChances = (entries) =>
  entries.every(validEntry) && entries.some((row) => row.chance > 0) &&
  new Set(entries.map((entry) => entry.npc_id)).size === entries.length;

const differs = (row, other) => !other || entryFields.some((key) => row[key] !== other[key]);
const entryPayload = (row) =>
  Object.fromEntries(entryFields.filter((key) => key in row).map((key) => [key, row[key]]));

export async function saveSpawnEntries(Spire, id, initial, desired) {
  if (!validChances(desired)) {
    throw new Error('Invalid spawn chances');
  }
  const api = new Spire.SpireApiTypes.SpawnentryApi(...Spire.SpireApi.cfg());
  const filter = new Spire.SpireQueryBuilder().where('spawngroupID', '=', id).limit(100000);
  const { data: existing } = await api.listSpawnentries(filter.get());
  const original = new Map(initial.map((row) => [row.npc_id, row]));
  const next = new Map(desired.map((row) => [row.npc_id, row]));
  if (existing.length !== original.size || existing.some((row) =>
    row.spawngroup_id !== id || differs(row, original.get(row.npc_id)))) {
    throw new Error('Spawn entries changed. Reload the zone before saving.');
  }

  const options = (row) => ({
    query: new Spire.SpireQueryBuilder().where('npcID', '=', row.npc_id).get(),
  });
  const create = (spawnentry) => api.createSpawnentry({ spawnentry });
  const remove = (row) => api.deleteSpawnentry({ id }, options(row));
  const update = (spawnentry) => api.updateSpawnentry({ id, spawnentry }, options(spawnentry));

  // The generated API writes individual rows. Add replacements first and
  // compensate completed changes in reverse order if a later request fails.
  const undo = [];
  try {
    for (const row of desired) {
      if (!original.has(row.npc_id)) {
        const entry = { ...makeSpawnEntry(id, row.npc_type), ...entryPayload(row) };
        await create(entry);
        undo.push(() => remove(entry));
      }
    }
    for (const { npc_type: _npcType, spawngroup: _group, ...row } of existing) {
      const desired = next.get(row.npc_id);
      if (desired && differs(row, desired)) {
        await update({ ...row, ...entryPayload(desired) });
        undo.push(() => update(row));
      } else if (!desired) {
        await remove(row);
        undo.push(() => create(row));
      }
    }
  } catch {
    let restored = true;
    for (const revert of undo.reverse()) {
      try {
        await revert();
      } catch {
        restored = false;
      }
    }
    throw new Error(restored
      ? 'Could not save spawn entries. Try again.'
      : 'Some spawn entries changed. Reload the zone before saving.');
  }
}
