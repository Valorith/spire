import { deleteRecord, patchRecord, RecordConflict } from '../../record-edit.js';

// Strip joins and scene metadata before comparing or publishing a row.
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

const scope = ['id', 'zone', 'version', 'spawngroup_id'];

export async function readSpawn(Spire, id) {
  const api = new Spire.SpireApiTypes.Spawn2Api(...Spire.SpireApi.cfg());
  const { data } = await api.getSpawn2({ id });
  if (data?.id !== id) {
    throw new RecordConflict(null);
  }
  return spawnPayload(data);
}

export async function saveSpawnPosition(Spire, next, saved) {
  const changes = Object.fromEntries(spawnFields.filter((key) => next[key] !== saved[key])
    .map((key) => [key, next[key]]));
  return spawnPayload(await patchRecord(Spire, 'spawn_2', saved.id, saved, changes, scope));
}

export class PositionSaveFailed extends Error {
  constructor() {
    super('Could not save the spawn position');
  }
}

export async function committedSpawn(spawn, flush) {
  const committed = await flush(spawn.id);
  if (committed === null) {
    throw new PositionSaveFailed();
  }
  return committed ? { ...spawn, ...committed } : spawn;
}

export async function deleteSpawn(Spire, spawn, flush) {
  const committed = await committedSpawn(spawn, flush);
  return deleteRecord(Spire, 'spawn_2', spawnPayload(committed));
}

// Keep the latest desired values and last acknowledged row per spawn. A change
// back to the original position can still require a write if one is in flight.
export function createSpawnWriter({ save, read, settled, delay = 350 }) {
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
      let unknown = false;
      while (!sameValues(edit.saved, edit.next)) {
        const row = edit.next;
        const before = edit.saved;
        // A field queued during this request was edited against the visible
        // row, not a newer value returned by an unrelated write.
        const queuedConflict = () => spawnFields.some((key) =>
          row[key] === before[key] && edit.next[key] !== row[key] &&
          edit.saved[key] !== before[key] && edit.saved[key] !== edit.next[key]);
        try {
          const result = await save(row, before);
          edit.saved = result?.id === row.id ? result : row;
        } catch (error) {
          // A lost response does not imply rollback. Reconcile before deciding
          // whether a queued edit (including an undo) still needs a write.
          let current = error instanceof RecordConflict && error.current;
          if (!current && read) {
            try {
              current = await read(id);
            } catch {
              unknown = true;
            }
          }
          if (!current || scope.some((key) => current[key] !== before[key])) {
            failed = true;
            conflict = error instanceof RecordConflict || Boolean(current);
            break;
          }
          edit.saved = current;
          const touched = spawnFields.filter((key) => before[key] !== row[key]);
          const matches = (candidate) => touched.every((key) =>
            current[key] === candidate[key] || (typeof candidate[key] === 'number' &&
              current[key] === Math.fround(candidate[key])));
          if (error instanceof RecordConflict || queuedConflict() || (!matches(row) && !matches(before))) {
            failed = conflict = true;
            break;
          }
          if (!matches(row)) {
            if (edit.next === row) {
              failed = true;
              break;
            }
            // Nothing was committed. Keep the full intent for the next
            // attempt, including other changes made during this request.
            const wanted = spawnFields.filter((key) => edit.next[key] !== before[key]);
            edit.next = { ...current, ...Object.fromEntries(wanted.map((key) => [key, edit.next[key]])) };
            continue;
          }
        }
        // Preserve only input entered during this write. The server may
        // round float32 coordinates or return a newer respawn timer.
        if (queuedConflict()) {
          failed = conflict = true;
          break;
        }
        const queued = spawnFields.filter((key) => edit.next[key] !== row[key]);
        edit.next = { ...edit.saved, ...Object.fromEntries(queued.map((key) => [key, edit.next[key]])) };
      }
      clearTimeout(edit.timer);
      edits.delete(id);
      settled(edit.saved, failed, conflict, unknown);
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
