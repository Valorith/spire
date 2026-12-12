import { mergeRecord, RecordConflict, requireUnchanged } from '../../record-edit.js';

// The generated PATCH controller compares a complete Spawn2 with the stored
// row. Scene metadata also includes NPC fields, which don't belong in Spawn2.
const spawnColumns = [
  'id', 'spawngroup_id', 'zone', 'version', 'x', 'y', 'z', 'heading',
  'respawntime', 'variance', 'pathgrid', 'path_when_zone_idle', '_condition',
  'cond_value', 'animation', 'min_expansion', 'max_expansion', 'content_flags',
  'content_flags_disabled',
];

export const spawnPayload = (spawn) => Object.fromEntries(
  spawnColumns.filter((key) => key in spawn).map((key) => [key, spawn[key]])
);

export const spawnFields = ['x', 'y', 'z', 'heading', 'respawntime', 'variance'];

const sameValues = (left, right) =>
  spawnFields.every((key) => left[key] === right[key]);

export async function saveSpawnPosition(api, next, saved) {
  const { data } = await api.getSpawn2({ id: saved.id });
  if (!data) {
    throw new Error('Missing spawn');
  }
  const changes = Object.fromEntries(spawnFields.filter((key) => next[key] !== saved[key])
    .map((key) => [key, next[key]]));
  const spawn2 = mergeRecord(saved, spawnPayload(data), changes, ['id', 'zone', 'version', 'spawngroup_id']);
  const result = await api.updateSpawn2({ id: saved.id, spawn2 });
  if (result.data?.id !== saved.id) {
    throw new Error('Unexpected spawn response');
  }
  return spawnPayload(result.data);
}

export async function deleteSpawn(api, spawn, flush) {
  const committed = await flush(spawn.id);
  if (committed === null) {
    throw new RecordConflict(null);
  }
  const { data } = await api.getSpawn2({ id: spawn.id });
  requireUnchanged(spawnPayload(committed ?? spawn), data);
  return api.deleteSpawn2({ id: spawn.id });
}

// Keep the latest desired values and last acknowledged row per spawn. A change
// back to the original position can still require a write if one is in flight.
export function createSpawnWriter({ save, settled, delay = 350 }) {
  const edits = new Map();

  const flush = async (id) => {
    const edit = edits.get(id);
    if (!edit) {
      return;
    }
    clearTimeout(edit.timer);
    if (edit.saving) {
      return edit.saving;
    }

    edit.saving = (async () => {
      let failed = false;
      let conflict = false;
      while (!sameValues(edit.saved, edit.next)) {
        const row = edit.next;
        try {
          const result = await save(row, edit.saved);
          edit.saved = result?.id === row.id ? result : row;
          // Preserve only input entered during this write. The server may
          // round float32 coordinates or return a newer respawn timer.
          const queued = spawnFields.filter((key) => edit.next[key] !== row[key]);
          edit.next = { ...edit.saved, ...Object.fromEntries(queued.map((key) => [key, edit.next[key]])) };
        } catch (error) {
          if (error instanceof RecordConflict) {
            if (error.current) {
              edit.saved = error.current;
            }
            conflict = failed = true;
            break;
          }
          if (edit.next === row) {
            failed = true;
            break;
          }
        }
      }
      clearTimeout(edit.timer);
      edits.delete(id);
      settled(edit.saved, failed, conflict);
      return failed ? null : edit.saved;
    })();
    return edit.saving;
  };

  return {
    change(spawn, values) {
      let edit = edits.get(spawn.id);
      if (!edit) {
        const saved = spawnPayload(spawn);
        edit = { saved, next: saved };
        edits.set(spawn.id, edit);
      }
      edit.next = { ...edit.next, ...values };
      clearTimeout(edit.timer);
      edit.timer = setTimeout(() => flush(spawn.id), delay);
    },
    flush,
    flushAll  : () => Promise.all([...edits.keys()].map(flush)),
    hasChanges: () => edits.size > 0,
  };
}
