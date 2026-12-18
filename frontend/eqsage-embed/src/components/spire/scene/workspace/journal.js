// History belongs to the active zone and connection, never browser storage.
// Only record reversible, acknowledged patches. Do not retain API objects,
// joins, or actor references from the original editor.
const journals = new WeakMap();
const labels = {
  placement: 'Placement', loot: 'Loot', spawnentry: 'Spawn group', spawn_2: 'Spawn', npc_type: 'NPC', spawngroup: 'Group', door: 'Door',
  object: 'Object', ground_spawn: 'Ground item', trap: 'Trap', zone_point: 'Zone point',
};
const pretty = {
  aggroradius: 'aggro', assistradius: 'assist', respawntime: 'respawn', keyitem: 'key',
  triggerdoor: 'link', maxzdiff: 'height', size_percentage: 'size',
};
export function observeEdits(Spire, journal) {
  journals.set(Spire, journal);
  return () => {
    if (journals.get(Spire) === journal) journals.delete(Spire);
  };
}
export const currentJournal = Spire => journals.get(Spire);

const pick = (source, keys) => Object.fromEntries(keys.map(k => [k, source[k] ?? null]));

function inverse(rows, result) {
  return rows.map(({ resource, id, expected, changes }, index) => {
    const saved = result[index];
    const keys = Object.keys(changes).filter(key => expected[key] !== saved[key]);
    return {
      resource, id, expected: pick(saved, Object.keys(expected)), changes: pick(expected, keys),
    };
  }).filter(row => Object.keys(row.changes).length);
}

function describe({ resource, id, changes }) {
  const keys = Object.keys(changes);
  const field = keys[0];
  const name = keys.length === 1 ? pretty[field] ?? field.replaceAll('_', ' ') :
    keys.every(k => /^(pos_)?[xyz](pos)?$|^heading$/.test(k)) ? 'position' :
      keys.some(k => k === 'keyitem') ? 'key' : 'properties';
  return labels[resource] + ' #' + id + ' · ' + name;
}

export function createJournal() {
  let state = { past: [], future: [], busy: false };
  const listeners = new Set();
  const update = patch => {
    state = { ...state, ...patch };
    listeners.forEach(fn => fn());
  };
  return {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    snapshot: () => state,
    record(rows, result, label) {
      if (rows.some(row => !Object.hasOwn(labels, row.resource) || 'pathgrid' in row.changes ||
        Object.keys(row.changes).some(key => !Object.hasOwn(row.expected, key)))) return;
      const undo = inverse(rows, result);
      if (!undo.length) return;
      const entry = { rows: undo, label: label || describe(rows[0]) };
      update({ past: [...state.past.slice(-39), entry], future: [] });
    },
    async replay(redo, write) {
      const from = redo ? 'future' : 'past';
      const to = redo ? 'past' : 'future';
      const entry = state[from].at(-1);
      if (state.busy || !entry) return;
      update({ busy: true });
      try {
        const result = await write(entry.rows);
        // A simultaneous acknowledged edit invalidates the old timeline.
        if (state[from].at(-1) !== entry) {
          update({ past: [], future: [] });
        } else {
          const rows = inverse(entry.rows, result);
          update({
            [from]: state[from].slice(0, -1),
            [to]: rows.length ? [...state[to], { ...entry, rows }] : state[to],
          });
        }
        return result;
      } finally {
        update({ busy: false });
      }
    },
  };
}
