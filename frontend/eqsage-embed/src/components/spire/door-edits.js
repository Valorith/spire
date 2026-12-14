import { stripDoorEditorFields } from './door-placement.js';
import { mergeRecord, patchRecord } from './record-edit.js';

export async function patchDoor(Spire, api, door, fields, guards = []) {
  const { data } = await api.getDoor({ id: door.id });
  // A lost response may already have committed the requested key. Let the
  // normal three-way comparison accept that value, while still guarding the
  // other lock settings that were not part of this edit.
  const identity = ['id', 'zone', 'version', 'doorid', 'name', 'opentype',
    ...guards.filter(key => !Object.hasOwn(fields, key))];
  mergeRecord(door, data, fields, identity);
  if (Object.keys(fields).every(key => data[key] === fields[key])) {
    return { data };
  }
  return { data: await patchRecord(Spire, 'door', door.id, data, fields, identity) };
}

// The scene and its fetched door records outlive individual drawer mounts.
const sessions = new WeakMap();

export function doorEdits(node) {
  if (!sessions.has(node)) {
    const changes = new Map();
    let pending = Promise.resolve();
    const draft = (door) => Object.assign({}, door, ...(changes.get(door.id) ?? []));
    sessions.set(node, {
      draft,
      get saving() {
        return changes.size > 0;
      },
      async flush() {
        // A drawer can be reopened and another field queued during a save.
        while (changes.size) {
          await pending;
        }
      },
      save(door, fields, request, render) {
        const queue = changes.get(door.id) ?? [];
        changes.set(door.id, queue);
        queue.push(fields);
        render(draft(door));
        const result = pending.then(async () => {
          try {
            // Merge against the last acknowledged row. A rejected change to
            // one field must not be resubmitted by a later unrelated edit.
            const payload = stripDoorEditorFields({ ...door, ...fields });
            const { data } = await request(payload);
            Object.assign(door, payload, Array.isArray(data) ? data[0] : data);
            return door;
          } finally {
            queue.shift();
            if (!queue.length) {
              changes.delete(door.id);
            }
            render(draft(door));
          }
        });
        pending = result.catch(() => {});
        return result;
      },
    });
  }
  return sessions.get(node);
}

// Door packets contain an unsigned byte. Existing out-of-range database
// values still occupy their low byte, and zero means no door.
export function nextDoorNumber(doors) {
  const used = new Set(doors.map((door) => Number(door.doorid) & 255));
  const next = Math.max(0, ...used) + 1;
  if (next <= 255) {
    return next;
  }
  for (let n = 1; n <= 255; n++) {
    if (!used.has(n)) {
      return n;
    }
  }
  return null;
}

export function newDoor(zone, model, doors, point) {
  const doorid = nextDoorNumber(doors);
  if (!doorid) {
    throw new Error('No free door number');
  }
  return {
    zone                  : zone.short_name, version               : zone.version ?? 0, name                  : model, doorid,
    pos_x                 : point.z, pos_y                 : point.x, pos_z                 : point.y, size                  : 100, heading               : 0, incline               : 0,
    buffer                : 0, client_version_mask   : 0xffffffff, close_timer_ms        : 0, content_flags         : null,
    content_flags_disabled: null, dest_heading          : 0, dest_instance         : 0, dest_x                : 0,
    dest_y                : 0, dest_z                : 0, dest_zone             : null, disable_timer         : 0, door_param            : 0,
    doorisopen            : 0, dz_switch_id          : 0, guild                 : 0, invert_state          : 0, is_ldon_door          : 0,
    keyitem               : 0, lockpick              : 0, max_expansion         : -1, min_expansion         : -1,
    nokeyring             : 0, opentype              : 0, triggerdoor           : 0, triggertype           : 0,
  };
}
