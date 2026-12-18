import { currentJournal } from '../../scene/workspace/journal.js';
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

const positionFields = ['x', 'y', 'z', 'heading'];
export const spawnFields = [...positionFields, 'respawntime', 'variance'];

const sameValues = (left, right) =>
  spawnFields.every((key) => left[key] === right[key]);

// Compare server values at the precision of the spawn2 column. Keep raw
// input for new edits and use exact comparisons for the integer timers.
const sameStoredValue = (key, left, right) => left === right ||
  (positionFields.includes(key) && Number.isFinite(left) && Number.isFinite(right) &&
    Math.fround(left) === Math.fround(right));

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

export function recordPlacement(Spire, spawn, token) {
  if (!spawn?.id || !spawn.spawngroup_id) return;
  const placed = { placement: { spawn: spawnPayload(spawn) } };
  const absent = { placement: token ? { token } : null };
  const changes = token ? absent : placed;
  currentJournal(Spire)?.record([{ resource: 'placement', id: spawn.id,
    expected: token ? placed : absent, changes }], [changes], (token ? 'Delete' : 'Place') + ' spawn #' + spawn.id);
}

export async function deleteSpawn(Spire, spawn, flush) {
  const committed = await committedSpawn(spawn, flush);
  const saved = await deleteRecord(Spire, 'spawn_2', spawnPayload(committed));
  if (saved?.restore) recordPlacement(Spire, committed, saved.restore);
  return saved;
}

// Keep the latest desired values and last acknowledged row per spawn. A change
// back to the original position can still require a write if one is in flight.
export function createSpawnWriter({ save, read, settled, delay = 350 }) {
  const edits = new Map();
  // An unknown outcome is not a pending write. Keep it out of the exit
  // drain so a broken connection cannot trap the user in a reload loop.
  const unconfirmed = new Map();
  const newEdit = (saved) => ({ saved, next: saved, touched: new Set() });

  const flush = async (id) => {
    let edit = edits.get(id);
    if (!edit && unconfirmed.has(id)) {
      const saved = unconfirmed.get(id);
      edit = newEdit(saved);
      edits.set(id, edit);
    }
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
      if (unconfirmed.has(id)) {
        const before = unconfirmed.get(id);
        try {
          const current = await read(id);
          if (!current || scope.some((key) => current[key] !== before[key])) {
            failed = conflict = true;
          } else {
            unconfirmed.delete(id);
            // Returning to the displayed value while this read is in flight
            // is explicit input too. Never discard it as an untouched field.
            const changed = spawnFields.filter((key) =>
              edit.touched.has(key) && !sameStoredValue(key, current[key], edit.next[key]));
            if (changed.some((key) => !sameStoredValue(key, current[key], before[key]))) {
              failed = conflict = true;
            }
            edit.saved = current;
            edit.next = { ...current, ...Object.fromEntries(changed.map((key) => [key, edit.next[key]])) };
          }
        } catch {
          failed = unknown = true;
        }
      }
      while (!failed && !sameValues(edit.saved, edit.next)) {
        const row = edit.next;
        const before = edit.saved;
        edit.touched.clear();
        // A field queued during this request was edited against the visible
        // row. Undoing that input still conflicts with a concurrent change.
        const queuedConflict = () => spawnFields.some((key) =>
          row[key] === before[key] && edit.touched.has(key) &&
          !sameStoredValue(key, edit.saved[key], before[key]) &&
          !sameStoredValue(key, edit.saved[key], edit.next[key]));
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
            if (read) {
              unconfirmed.set(id, before);
            }
            break;
          }
          edit.saved = current;
          const touched = spawnFields.filter((key) => before[key] !== row[key]);
          const unchanged = touched.every((key) => sameStoredValue(key, current[key], before[key]));
          const applied = touched.every((key) => sameStoredValue(key, current[key], row[key]));
          if (error instanceof RecordConflict || queuedConflict() || (!applied && !unchanged)) {
            failed = conflict = true;
            break;
          }
          // An unchanged row cannot confirm a failed write, even if the
          // attempted move rounds to the original value. Settle once so
          // pointer input during the request cannot start a retry loop.
          if (unchanged) {
            failed = true;
            break;
          }
        }
        // Preserve only input entered during this write. The server may
        // round float32 coordinates or return a newer respawn timer.
        if (queuedConflict()) {
          failed = conflict = true;
          break;
        }
        const queued = spawnFields.filter((key) =>
          edit.next[key] !== row[key] && !sameStoredValue(key, edit.saved[key], edit.next[key]));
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
        const saved = unconfirmed.get(spawn.id) ?? spawnPayload(spawn);
        edit = newEdit(saved);
        edits.set(spawn.id, edit);
      }
      for (const key of Object.keys(values)) {
        edit.touched.add(key);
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
