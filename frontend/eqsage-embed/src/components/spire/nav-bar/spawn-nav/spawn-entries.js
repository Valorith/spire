import { editRejectionMessage, postEdit } from '../../record-edit.js';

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

// A single request replaces group membership under a lock. Only scalar
// entry columns belong in the snapshot, never the joined NPC or group.
export const entryPayload = (row, groupId) => ({
  spawngroup_id: groupId,
  npc_id       : row.npc_id,
  ...Object.fromEntries(entryFields.map((key) => [key, row[key]])),
});

export async function saveSpawnEntries(Spire, id, initial, desired) {
  if (!validChances(desired)) {
    throw new Error('Invalid spawn chances');
  }
  const payload = (row) => entryPayload(row, id);
  try {
    await postEdit(Spire, 'spawnentry', {
      group_id: id, expected: initial.map(payload), entries: desired.map(payload),
    });
  } catch (error) {
    throw new Error(editRejectionMessage(error, 'Could not save spawn entries')
      ?? 'Could not confirm the spawn entries. Reload the zone before saving.');
  }
}
