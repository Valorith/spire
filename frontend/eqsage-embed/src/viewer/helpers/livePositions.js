import { spawnHeadingForDirection, spawnYaw } from './spawnPlacement.js';

const localInterval = 200;
// The feed is sparse. Bridge a late 5 Hz sample without walking forever
// when a stationary actor stops producing deltas.
const walkGrace = 70;
const turnDuration = 80;
const teleport = 80;
// EQEmu heading 0 points along +Y. Converted bodies and fallback arrows
// face local -X (EQ -Y). Walking already accounts for this model axis in
// spawnHeadingForDirection, so only raw server headings need the half turn.
const liveYaw = heading => Math.PI + spawnYaw(heading);
// Spire::Kind in zone/live_positions.h. Both corpse kinds share one filter.
export const LiveKind = Object.freeze({ Player: 0, NPC: 1, Pet: 2, NPCCorpse: 3, PlayerCorpse: 4 });
export const isLiveCorpse = kind => kind === LiveKind.NPCCorpse || kind === LiveKind.PlayerCorpse;
export const liveCategory = kind => kind === LiveKind.PlayerCorpse ? LiveKind.NPCCorpse : kind;

// Only engaged actors carry the optional trailing field. A complete row
// from an older server also clears any earlier indication of combat.
export function liveCombat(row) {
  return row[17] === 1 && (row[1] === LiveKind.Player || row[1] === LiveKind.NPC || row[1] === LiveKind.Pet);
}

const progress = (now, end, duration) => Math.min(1, Math.max(0, 1 - (end - now) / duration));

function face(actor, now, yaw, duration) {
  const angle = yaw - actor.yaw;
  actor.fromYaw = actor.yaw;
  actor.turn = Math.atan2(Math.sin(angle), Math.cos(angle));
  actor.turnDuration = duration;
  actor.turnEnd = Math.abs(actor.turn) > 1e-6 ? now + duration : 0;
}

// A spawn can repop as a taller race without changing its stored Z. Reuse
// the editor's measured floor only at that spawn, never while roaming or
// flying. No ray tests or DB lookups on the movement path.
export function liveGroundY(actor, spawn) {
  const feet = actor.z - (actor.offset ?? 0);
  const floor = spawn?.metadata?.zoneGroundY;
  if (actor.kind === LiveKind.NPC && actor.spawn && Number.isFinite(floor) &&
      Math.abs(spawn.position.x - actor.y) < .05 && Math.abs(spawn.position.z - actor.x) < .05 &&
      floor > feet && floor <= actor.z + .25) return floor;
  return feet;
}

// One mutable record per runtime ID. Keep motion out of the editor's
// spawn registry and out of React's render cycle.
export class LivePositions {
  actors = new Map();
  dirty = true;
  nextStop = Infinity;
  haveSnapshot = false;
  interval = localInterval;

  apply(frame, now) {
    if (!frame.full && !this.haveSnapshot) throw new Error('Missing live snapshot');
    // Follow the stream cadence, ignoring coalesced packets and idle
    // heartbeats. A late frame must never prolong a walk indefinitely.
    const elapsed = now - this.previousFrame;
    this.previousFrame = now;
    if (!frame.full && elapsed >= 150 && elapsed <= 330) {
      this.interval += (elapsed - this.interval) * .25;
    }
    const stride = this.interval > 205 ? Math.round(this.interval) : localInterval;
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
      const yaw = liveYaw(heading);
      if (!motion) {
        const kind = row[1];
        const combat = liveCombat(row);
        const [name, npc, spawn, race, gender, texture, size, offset, level, token, actions = 0] = row.slice(6);
        if (!Number.isInteger(kind) || kind < LiveKind.Player || kind > LiveKind.PlayerCorpse || typeof name !== 'string') continue;
        if (!old || old.token !== token || old.name !== name || old.kind !== kind || old.npc !== npc || old.spawn !== spawn) {
          this.actors.set(id, { id, kind, category: liveCategory(kind), token, actions, name, npc, spawn, x, y, z, yaw, heading, end: 0, walking: false,
            race, gender, texture, size, offset, level, combat, moved: true });
          rosterChanged = true;
          continue;
        }
        if (old.combat !== combat) {
          // Redraw even when both actors have stopped to fight. A combat
          // transition alone should not rebuild the roster or the model.
          old.combat = combat;
          old.moved = true;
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
      const sx = x - (old.targetX ?? old.x), sy = y - (old.targetY ?? old.y), sz = z - (old.targetZ ?? old.z);
      const turned = old.heading !== heading;
      // Periodic full snapshots and action-mask changes aren't movement.
      if (!sx && !sy && !sz && !turned) continue;
      old.heading = heading;
      old.targetX = x;
      old.targetY = y;
      old.targetZ = z;
      if (Math.hypot(sx, sy, sz) > teleport) {
        Object.assign(old, { x, y, z, yaw, end: 0, zEnd: 0, turnEnd: 0, moved: true, walking: false });
        continue;
      }
      if (sx || sy) {
        const dx = x - old.x, dy = y - old.y;
        const walking = !isLiveCorpse(old.kind) && Math.hypot(sx, sy) > .01 && Math.hypot(dx, dy) > .01;
        old.fromX = old.x;
        old.fromY = old.y;
        old.dx = dx;
        old.dy = dy;
        old.duration = walking ? stride : localInterval;
        old.end = now + old.duration;
        if (walking) {
          old.walkUntil = old.end + walkGrace;
          face(old, now, spawnYaw(spawnHeadingForDirection(dx, dy)), turnDuration);
        } else if (old.walking || turned) face(old, now, yaw, localInterval);
        old.walking = walking;
      } else if (turned && !old.walking) {
        face(old, now, yaw, localInterval);
      }
      if (sz) {
        // Rebase a correction at the displayed height. Meet the current
        // horizontal deadline, or move independently if already there.
        old.fromZ = old.z;
        old.dz = z - old.z;
        old.zEnd = old.end > now ? old.end : now + localInterval;
        old.zDuration = old.zEnd - now;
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
    if (!this.dirty && now < this.nextStop) return false;
    this.dirty = false;
    this.nextStop = Infinity;
    for (const a of this.actors.values()) {
      if (a.end) {
        a.moved = true;
        const t = progress(now, a.end, a.duration);
        a.x = a.fromX + a.dx * t;
        a.y = a.fromY + a.dy * t;
        if (t < 1) this.dirty = true;
        else a.end = 0;
      }
      if (a.zEnd) {
        a.moved = true;
        const t = progress(now, a.zEnd, a.zDuration);
        a.z = a.fromZ + a.dz * t;
        if (t < 1) this.dirty = true;
        else a.zEnd = 0;
      }
      if (a.walking) {
        if (now >= a.walkUntil) {
          a.walking = false;
          a.moved = true;
          // Hold the path through late movement samples. Only after the
          // grace period settle to the last heading, even without a packet.
          if (a.turnEnd) a.yaw = a.fromYaw + a.turn;
          face(a, a.walkUntil, liveYaw(a.heading), turnDuration);
        } else this.nextStop = Math.min(this.nextStop, a.walkUntil);
      }
      if (a.turnEnd) {
        a.moved = true;
        const t = progress(now, a.turnEnd, a.turnDuration);
        a.yaw = a.fromYaw + a.turn * t;
        if (t < 1) this.dirty = true;
        else a.turnEnd = 0;
      }
    }
    return true;
  }
}

// An idle zone still sends a heartbeat every two seconds.
export const liveIdleMs = 12000;

export async function readPositions(api, params, signal, receive, boot = null) {
  if (signal.aborted) return 'offline';
  if (api.isCurrent?.() === false) return 'disabled';
  // Fetch streams incrementally. Use the same base URL and bearer headers
  // as the REST client without putting credentials in a socket URL.
  const { baseURL, headers } = api.getAxiosConfig();
  // The boot identity must never travel in a logged URL or end up on
  // subsequent unrelated requests through a shared Axios header object.
  const requestHeaders = params.play && boot ? { ...headers, 'X-Spire-Live-Boot': boot } : headers;
  const query = new URLSearchParams({ ...params, action: 'stream' });
  // A stalled connection must end the Live layer, including on lease
  // renewal. Leave the caller's signal intact so it can clear the scene.
  const request = new AbortController();
  const cancel = () => request.abort(signal.reason);
  let deadline = performance.now() + liveIdleMs;
  const check = () => {
    const remaining = deadline - performance.now();
    if (remaining > 0) timer = setTimeout(check, Math.ceil(remaining));
    else request.abort();
  };
  let timer = setTimeout(check, liveIdleMs);
  signal.addEventListener('abort', cancel, { once: true });
  let reader;
  try {
    const response = await fetch(baseURL + '/eqemuserver/live-positions?' + query,
      { headers: requestHeaders, signal: request.signal, cache: 'no-store' });
    if (response.status === 401) return 'expired';
    if (response.status === 403) return 'disabled';
    // World can unload an idle zone between discovery and the first frame.
    if (response.status === 409 || (boot && response.status === 400)) return 'stale';
    if (!response.ok || !response.body) throw new Error('Zone unavailable');
    if (!response.headers.get('content-type')?.includes('application/x-ndjson')) {
      return (await response.json()).status;
    }
    // Access is specific to this viewer and can change at lease renewal.
    const actions = response.headers.get('X-Spire-Live-Actions');
    reader = response.body.pipeThrough(new TextDecoderStream(), { signal: request.signal }).getReader();
    let pending = '';
    while (!request.signal.aborted) {
      const { done, value } = await reader.read();
      if (done || request.signal.aborted) break;
      pending += value;
      let end;
      while (!request.signal.aborted && (end = pending.indexOf('\n')) >= 0) {
        const frame = JSON.parse(pending.slice(0, end));
        pending = pending.slice(end + 1);
        if (frame.status !== 'ok') return frame.status;
        receive(frame, actions);
        deadline = performance.now() + liveIdleMs;
      }
    }
  } catch (error) {
    if (!request.signal.aborted) throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    reader?.cancel().catch(() => {});
  }
  return 'offline';
}
