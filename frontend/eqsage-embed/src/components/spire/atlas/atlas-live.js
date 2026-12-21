import { useLayoutEffect, useMemo, useState } from 'react';
import { liveCombat, liveIdleMs, LiveKind, readPositions } from '../../../viewer/helpers/livePositions.js';
import { NpcRoster } from './npc-live.js';

const endpoint = 'eqemuserver/live-positions';
const refreshMs = 15000;
// A single login can mount the map repeatedly (3D, back, about, back).
// Only a deadline is retained, never a list of players or prior grants.
const nextOverview = new WeakMap();
const movementMs = 500;
const empty = { counts: [], players: [], npcs: null, instances: [], instance: 0, setInstance: () => {} };
const disabled = { ...empty, status: 'disabled' };
const connecting = { ...empty, status: 'connecting' };
const unsigned = value => Number.isSafeInteger(value) && value >= 0;
const validZone = (zone, version) => unsigned(zone) && zone > 0 && zone <= 0xffffffff && unsigned(version) && version <= 255;
const validInstance = id => unsigned(id) && id <= 65535;
const canRead = (Spire, api) => !!api?.v1 && !!Spire?.mayViewLivePositions?.() && api.isCurrent?.() !== false;

// A five-column movement update has no kind or identity, so it can
// only move a player already in this lease's snapshot.
function applyPlayers(players, { full, changes, removed }) {
  const seen = full ? new Set() : null;
  let roster = false, moved = false;
  for (const id of removed) {
    if (players.delete(id)) {
      roster = true;
    }
  }
  for (const row of changes) {
    const id = row[0], motion = row.length === 5;
    // Runtime IDs can be reused for pets, corpses or NPCs.
    if (!motion && row[1] !== LiveKind.Player) {
      if (players.delete(id)) {
        roster = true;
      }
      continue;
    }
    const old = players.get(id);
    if (motion) {
      if (full) {
        throw new Error('Motion in Live snapshot');
      }
      if (!old) {
        continue;
      }
    }
    const name = motion ? old.name : row[6];
    const level = motion ? old.level : row[14];
    const token = motion ? old.token : row[15];
    const combat = motion ? old.combat : liveCombat(row);
    const i = motion ? 1 : 2;
    const x = row[i], y = row[i + 1], z = row[i + 2], heading = row[i + 3];
    if (!unsigned(id) || !id || typeof name !== 'string' || !unsigned(level) || !unsigned(token) ||
        ![x, y, z, heading].every(Number.isFinite)) {
      throw new Error('Invalid Live player');
    }
    seen?.add(id);
    if (!old || old.token !== token || old.name !== name || old.level !== level || old.combat !== combat) {
      roster = true;
    } else if (old.x !== x || old.y !== y || old.z !== z || old.heading !== heading) {
      moved = true;
    } else {
      continue;
    }
    players.set(id, { id, name, x, y, z, heading, level, token, combat });
  }
  if (seen) {
    for (const id of players.keys()) {
      if (!seen.has(id)) {
        players.delete(id);
        roster = true;
      }
    }
  }
  return { roster, moved };
}

async function streamZone(api, params, signal, current, preference, update) {
  let result;
  do {
    const players = new Map();
    const npcs = new NpcRoster();
    npcs.show(preference.showNpcs);
    let first = true, timer = null, ended = false;
    let pins, dots, playersDirty = true, npcsDirty = true;
    // Rendering is coalesced, but a Play handoff needs the latest floor.
    // Never follow a recycled entity ID or a selection from another lease.
    const latestActor = actor => {
      if (ended || !current()) return;
      if (actor.key) {
        const npc = npcs.dots?.get(actor.id);
        if (npc?.key === actor.key) return npc;
      } else {
        const player = players.get(actor.id);
        if (player && player.token === actor.token && player.name === actor.name) return player;
      }
    };
    const flush = () => {
      clearTimeout(timer);
      timer = null;
      if (!current()) return;
      // NPC motion must not trigger player name measurements or layout.
      if (playersDirty) pins = [...players.values()];
      if (npcsDirty) dots = npcs.dots ? [...npcs.dots.values()] : null;
      playersDirty = npcsDirty = false;
      update({ players: pins, npcs: dots, toggleNpcs, latestActor });
    };
    const toggleNpcs = () => {
      if (ended || !current()) return;
      preference.showNpcs = !npcs.dots;
      npcs.show(preference.showNpcs);
      npcsDirty = true;
      flush();
    };
    // A renewal rechecks access and starts from its own full snapshot.
    update(null);
    try {
      result = await readPositions(api, params, signal, frame => {
        if (!current()) {
          return;
        }
        if (first && !frame.full) {
          throw new Error('Missing Live snapshot');
        }
        const player = applyPlayers(players, frame);
        const npc = npcs.apply(frame);
        playersDirty ||= player.roster || player.moved;
        npcsDirty ||= npc.roster || npc.moved;
        if (first || player.roster || npc.roster) {
          flush();
        } else if ((player.moved || npc.moved) && timer === null) {
          timer = setTimeout(flush, movementMs);
        }
        first = false;
      });
    } finally {
      ended = true;
      clearTimeout(timer);
      // A stale toggle may briefly outlive its lease during unmount.
      pins = dots = null;
      players.clear();
      npcs.rows.clear();
      npcs.show(false);
    }
    if (first) {
      break;
    }
  } while (result === 'renew' && current());
  return result;
}

function observeAtlas({ Spire, api, zone, version, preference }, publish) {
  const params = zone === null ? {} : { zone, version, instance: 0 };
  let request, timer, stopped = false, hidden;
  let instances = [], selected = null;

  function get(action, signal) {
    const client = api.v1();
    const options = { params: { ...params, action }, timeout: liveIdleMs, signal };
    // Spire's Axios 0.18 XHR adapter only supports CancelToken. Bridge its
    // two cancellation hooks without importing another Axios into the atlas.
    if (client.defaults && !client.defaults.transitional) {
      options.cancelToken = {
        throwIfRequested: () => signal.throwIfAborted(),
        promise         : new Promise(resolve => signal.addEventListener('abort', () => resolve(signal.reason), { once: true })),
      };
    }
    return client.get(endpoint, options);
  }

  function cancel() {
    clearTimeout(timer);
    request?.abort();
  }

  function stop(status) {
    if (stopped) {
      return;
    }
    stopped = true;
    cancel();
    window.removeEventListener('storage', checkSession);
    window.removeEventListener('pageshow', checkSession);
    document.removeEventListener('visibilitychange', visibility);
    if (status) {
      publish({ ...empty, status });
    }
  }

  function checkSession() {
    if (!stopped && !canRead(Spire, api)) {
      stop('disabled');
    }
    return !stopped;
  }

  function run(task) {
    cancel();
    if (!checkSession() || document.hidden) {
      return;
    }
    request = new AbortController();
    const { signal } = request;
    const current = () => !signal.aborted && checkSession() && !document.hidden;
    task(signal, current).catch(error => {
      if (!current()) {
        return;
      }
      const code = error?.response?.status;
      stop([400, 401, 403, 404, 405, 422].includes(code) ? 'disabled' : 'offline');
    });
  }

  async function overview(signal, current) {
    // A quick hide/show must not turn into an extra World request.
    const wait = (nextOverview.get(api) ?? 0) - performance.now();
    if (wait > 0) {
      timer = setTimeout(() => run(overview), Math.ceil(wait));
      return;
    }
    nextOverview.set(api, performance.now() + refreshMs);
    const { data } = await get('atlas', signal);
    if (!current()) {
      return;
    }
    if (data?.status !== 'enabled' || !Array.isArray(data.zones)) {
      return stop('disabled');
    }
    const counts = data.zones.filter(row => row && validZone(row.zone, row.version) &&
      validInstance(row.instance) && unsigned(row.players))
      .map(({ zone, version, instance, players }) => ({ zone, version, instance, players }));
    publish({ ...empty, status: 'connected', counts });
    timer = setTimeout(() => run(overview), refreshMs);
  }

  function setInstance(instance) {
    if (!instances.includes(instance) || instance === selected) {
      return;
    }
    preference.current = selected = instance;
    const pending = { ...connecting, instances, instance, setInstance };
    run(async (signal, current) => {
      const result = await streamZone(api, { ...params, instance }, signal, current, preference,
        actors => publish(actors ? { ...pending, ...actors, status: 'connected' } : pending));
      if (current()) {
        stop(result === 'disabled' || result === 'expired' ? 'disabled' : 'offline');
      }
    });
  }

  async function discover(signal, current) {
    const check = await get('check', signal);
    if (!current()) {
      return;
    }
    if (check.data?.status !== 'enabled') {
      return stop('disabled');
    }
    const { data } = await get('instances', signal);
    if (!current()) {
      return;
    }
    if (data?.status !== 'ok') {
      return stop('disabled');
    }
    if (!Array.isArray(data.instances)) {
      return stop('offline');
    }
    instances = [...new Set(data.instances.filter(validInstance))];
    if (!instances.length) {
      return stop('offline');
    }
    setInstance(instances.includes(preference.current) ? preference.current : instances[0]);
  }

  function visibility() {
    const next = Boolean(document.hidden);
    if (!checkSession() || hidden === next) {
      return;
    }
    hidden = next;
    selected = null;
    instances = [];
    if (hidden) {
      cancel();
      publish(connecting);
    } else {
      run(zone === null ? overview : discover);
    }
  }

  window.addEventListener('storage', checkSession);
  window.addEventListener('pageshow', checkSession);
  document.addEventListener('visibilitychange', visibility);
  // A discarded React mount must not send a duplicate preflight.
  queueMicrotask(visibility);
  return () => stop();
}

export function useAtlasLive(Spire, zone, preferredInstance, active = true) {
  const [attempt, retry] = useState(0);
  const api = Spire?.liveApi ?? Spire?.SpireApi;
  const id = zone === null ? null : Number(zone?.zoneidnumber);
  const version = Number(zone?.version ?? 0);
  const preferred = id === null ? undefined : preferredInstance;
  // World can count hidden clients. A scoped viewer without zone-list
  // access should make no summary request, even with access to zone dots.
  const enabled = active && canRead(Spire, api) && (id === null ?
    Spire.mayReadZoneData?.('eqemuserver/zone-list') !== false : validZone(id, version));
  // Key by the session and catalog coordinates, not a recreated zone object.
  // Never return the previous target's data, even before effect cleanup.
  // An explicit retry rediscovers running instances but keeps the chosen
  // one if it still exists. Never share that choice across connections.
  const source = useMemo(() => enabled ? {
    Spire, api, zone: id, version, preference: { current: preferred, showNpcs: false },
  } : null, [enabled, Spire, api, id, version, preferred]);
  const target = useMemo(() => source && { ...source, attempt }, [source, attempt]);
  const [snapshot, setSnapshot] = useState(null);
  useLayoutEffect(() => {
    if (!target) {
      setSnapshot(null);
      return;
    }
    return observeAtlas(target, value => setSnapshot({ target, value }));
  }, [target]);
  if (!target) {
    return disabled;
  }
  if (snapshot?.target !== target) {
    return connecting;
  }
  return snapshot.value.status === 'offline'
    ? { ...snapshot.value, retry: () => retry(n => n + 1) } : snapshot.value;
}
