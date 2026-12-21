import { liveCombat, LiveKind } from '../../../viewer/helpers/livePositions.js';

const unsigned = n => Number.isSafeInteger(n) && n >= 0;
const valid = row => unsigned(row[0]) && row[0] > 0 && row[0] <= 65535 && typeof row[6] === 'string' &&
  unsigned(row[7]) && unsigned(row[8]) && unsigned(row[9]) && unsigned(row[14]) && unsigned(row[15]);

// The stream sends a baseline followed by sparse changes, sometimes only
// [id, x, y, z, heading]. Keep its rows within this lease so enabling NPCs
// is instantaneous even in a stationary zone. Only the visible layer owns
// map objects. The wire rows and their action masks never reach React.
export class NpcRoster {
  rows = new Map();
  dots = null;

  show(enabled) {
    this.dots = enabled ? new Map() : null;
    if (enabled) {
      for (const row of this.rows.values()) this.put(row);
    }
  }

  put(row) {
    const [id, , x, y, z, , name, npc, , race] = row;
    const old = this.dots.get(id);
    // An opaque selection key keeps the Live action token out of the UI.
    this.dots.set(id, { id, x, y, z, name, race, level: row[14], npc, combat: liveCombat(row), key: old?.key ?? Symbol() });
  }

  apply({ full, changes, removed }) {
    const seen = full ? new Set() : null;
    let roster = false, moved = false;
    const remove = id => {
      this.rows.delete(id);
      if (this.dots?.delete(id)) roster = true;
    };
    for (const id of removed) remove(id);
    for (const row of changes) {
      const id = row[0], motion = row.length === 5;
      const old = this.rows.get(id);
      if (motion && !old) continue;
      if (!motion && (row[1] !== LiveKind.NPC || !valid(row))) {
        if (old) remove(id);
        continue;
      }
      const i = motion ? 1 : 2;
      const x = row[i], y = row[i + 1], z = row[i + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(row[i + 3])) {
        remove(id);
        continue;
      }
      seen?.add(id);
      // Only a replacement invalidates the selection. Combat, level changes
      // and illusions refresh the current dot even without movement.
      if (!motion && (!old || old[15] !== row[15] || old[6] !== row[6] ||
          old[7] !== row[7] || old[8] !== row[8])) {
        this.dots?.delete(id);
        roster = true;
      } else if (!motion && (old[9] !== row[9] || old[14] !== row[14] || liveCombat(old) !== liveCombat(row))) {
        roster = true;
      } else if (old[2] !== x || old[3] !== y || old[4] !== z) {
        moved = true;
      } else {
        continue;
      }
      if (motion) {
        old[2] = x;
        old[3] = y;
        old[4] = z;
      } else {
        // Strip GM actions from this private row without shifting the
        // optional combat flag or allocating another array per actor.
        row[16] = 0;
        row.length = liveCombat(row) ? 18 : 16;
        this.rows.set(id, row);
      }
      if (this.dots) this.put(motion ? old : row);
    }
    if (seen) {
      for (const id of this.rows.keys()) if (!seen.has(id)) remove(id);
    }
    return { roster: !!this.dots && roster, moved: !!this.dots && moved };
  }
}
