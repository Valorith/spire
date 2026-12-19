import { spawnYaw } from './spawnPlacement.js';

const duration = 200;
const teleport = 80;
export const isLiveCorpse = kind => kind === 3 || kind === 4;
export const liveCategory = kind => kind === 4 ? 3 : kind;

// A spawn can repop as a taller race without changing its stored Z. Reuse
// the editor's measured floor only at that spawn, never while roaming or
// flying. No ray tests or DB lookups on the movement path.
export function liveGroundY(actor, spawn) {
  const feet = actor.z - (actor.offset ?? 0);
  const floor = spawn?.metadata?.zoneGroundY;
  if (actor.kind === 1 && actor.spawn && Number.isFinite(floor) &&
      Math.abs(spawn.position.x - actor.y) < .05 && Math.abs(spawn.position.z - actor.x) < .05 &&
      floor > feet && floor <= actor.z + .25) return floor;
  return feet;
}

// One mutable record per runtime ID. Keep motion out of the editor's
// spawn registry and out of React's render cycle.
export class LivePositions {
  actors = new Map();
  dirty = true;
  haveSnapshot = false;

  apply(frame, now) {
    if (!frame.full && !this.haveSnapshot) throw new Error('Missing live snapshot');
    let rosterChanged = false;
    const seen = frame.full ? new Set() : null;
    for (const id of frame.removed) {
      if (this.actors.delete(id)) rosterChanged = true;
    }
    for (const row of frame.changes) {
      const id = row[0];
      const old = this.actors.get(id);
      const motion = row.length === 5;
      if (motion && (frame.full || !old)) throw new Error('Unknown actor in movement delta');
      const i = motion ? 1 : 2;
      const x = row[i], y = row[i + 1], z = row[i + 2], heading = row[i + 3];
      if (!Number.isInteger(id) || ![x, y, z, heading].every(Number.isFinite)) continue;
      seen?.add(id);
      const yaw = spawnYaw(heading);
      if (!motion) {
        const kind = row[1];
        const [name, npc, spawn, race, gender, texture, size, offset, level, token, actions = 0] = row.slice(6);
        if (![0, 1, 2, 3, 4].includes(kind) || typeof name !== 'string') continue;
        if (!old || old.token !== token || old.name !== name || old.kind !== kind || old.npc !== npc || old.spawn !== spawn) {
          this.actors.set(id, { id, kind, category: liveCategory(kind), token, actions, name, npc, spawn, x, y, z, yaw, end: 0,
            race, gender, texture, size, offset, level, moved: true });
          rosterChanged = true;
          continue;
        }
        if (old.level !== level || old.actions !== actions) {
          old.level = level;
          old.actions = actions;
          rosterChanged = true;
        }
        // An illusion can change the mesh without changing identity. Keep the
        // follow target, but detach its previous body before the next render.
        if (old.race !== race || old.gender !== gender || old.texture !== texture ||
            old.size !== size || old.offset !== offset) {
          Object.assign(old, { race, gender, texture, size, offset, model: null, moved: true });
          rosterChanged = true;
        }
      }
      // Detect discontinuities in the server samples, even when several
      // updates land in one browser frame.
      const distance = Math.hypot(x - (old.targetX ?? old.x), y - (old.targetY ?? old.y), z - (old.targetZ ?? old.z));
      old.targetX = x;
      old.targetY = y;
      old.targetZ = z;
      if (distance > teleport) {
        Object.assign(old, { x, y, z, yaw, end: 0, moved: true });
      } else {
        const turn = yaw - old.yaw;
        Object.assign(old, { fromX: old.x, fromY: old.y, fromZ: old.z, fromYaw: old.yaw,
          dx: x - old.x, dy: y - old.y, dz: z - old.z, turn: Math.atan2(Math.sin(turn), Math.cos(turn)),
          end: now + duration });
      }
    }
    if (seen) {
      for (const id of this.actors.keys()) {
        if (!seen.has(id)) {
          this.actors.delete(id);
          rosterChanged = true;
        }
      }
      this.haveSnapshot = true;
    }
    if (rosterChanged || frame.changes.length) this.dirty = true;
    return rosterChanged;
  }

  step(now) {
    if (!this.dirty) return false;
    this.dirty = false;
    for (const a of this.actors.values()) {
      if (!a.end) continue;
      a.moved = true;
      const t = Math.min(1, Math.max(0, 1 - (a.end - now) / duration));
      a.x = a.fromX + a.dx * t;
      a.y = a.fromY + a.dy * t;
      a.z = a.fromZ + a.dz * t;
      a.yaw = a.fromYaw + a.turn * t;
      if (t === 1) a.end = 0;
      else this.dirty = true;
    }
    return true;
  }
}

export async function readPositions(api, params, signal, receive) {
  // Fetch streams incrementally. Use the same base URL and bearer headers
  // as the REST client without putting credentials in a socket URL.
  const { baseURL, headers } = api.getAxiosConfig();
  const query = new URLSearchParams({ ...params, action: 'stream' });
  const response = await fetch(baseURL + '/eqemuserver/live-positions?' + query, { headers, signal, cache: 'no-store' });
  if (!response.ok || !response.body) throw new Error('Zone unavailable');
  if (!response.headers.get('content-type')?.includes('application/x-ndjson')) {
    return (await response.json()).status;
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done || signal.aborted) break;
      pending += value;
      let end;
      while ((end = pending.indexOf('\n')) >= 0) {
        const frame = JSON.parse(pending.slice(0, end));
        pending = pending.slice(end + 1);
        if (frame.status !== 'ok') return frame.status;
        receive(frame);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return 'offline';
}
