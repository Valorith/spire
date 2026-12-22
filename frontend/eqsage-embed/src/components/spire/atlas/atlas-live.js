import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { liveCombat, liveIdleMs, LiveKind, readPositions } from '../../../viewer/helpers/livePositions.js';
import { NpcRoster } from './npc-live.js';

const endpoint = 'eqemuserver/live-positions';
const refreshMs = 15000;
// A single login can mount the map repeatedly (3D, back, about, back).
// Only a deadline is retained, never a list of players or prior grants.
const nextOverview = new WeakMap();
const movementMs = 500;
const reconnectMs = [800, 2500, 5000, 10000];
const stableMs = 10000;
const empty = { counts: [], players: [], npcs: null, instances: [], instance: 0, setInstance: () => {} };
const disabled = { ...empty, status: 'disabled' };
const connecting = { ...empty, status: 'connecting' };
const unsigned = value => Number.isSafeInteger(value) && value >= 0;
const validZone = (zone, version) => unsigned(zone) && zone > 0 && zone <= 0xffffffff && unsigned(version) && version <= 255;
const validInstance = id => unsigned(id) && id <= 65535;
const canRead = (Spire, api) => !!api?.v1 && !!Spire?.mayViewLivePositions?.() && api.isCurrent?.() !== false;

class InvalidSnapshot extends Error {}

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
        throw new InvalidSnapshot('Motion in Live snapshot');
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
      throw new InvalidSnapshot('Invalid Live player');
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

async function streamZone(api, params, signal, current, preference, update, onFrame, boot) {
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
      if (preference.plan) preference.plan.showNpcs = preference.showNpcs;
      npcs.show(preference.showNpcs);
      npcsDirty = true;
      flush();
    };
    // Drop all actors and hit targets immediately. On scheduled renewal
    // only, let the canvas keep its pixels for at most one movement tick.
    const renewing = result === 'renew';
    update(null, renewing);
    if (renewing) {
      timer = setTimeout(() => {
        if (first && !ended && current()) update(null);
      }, movementMs);
    }
    try {
      result = await readPositions(api, params, signal, (frame, actions) => {
        if (!current()) {
          return;
        }
        if (first && !frame.full) {
          throw new InvalidSnapshot('Missing Live snapshot');
        }
        const player = applyPlayers(players, frame);
        onFrame(frame, actions, first);
        const npc = npcs.apply(frame);
        playersDirty ||= player.roster || player.moved;
        npcsDirty ||= npc.roster || npc.moved;
        if (first || player.roster || npc.roster) {
          flush();
        } else if ((player.moved || npc.moved) && timer === null) {
          timer = setTimeout(flush, movementMs);
        }
        first = false;
      }, boot);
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

function observeAtlas({ Spire, api, zone, version, preference, epoch }, publish) {
  const params = zone === null ? {} : { zone, version, instance: 0 };
  let request, timer, stopped = false, hidden;
  let instances = [], selected = null;
  let controls, canPlay = false;
  let streamStatus = 'connecting', retries = 0;
  let counts = null;
  const playing = () => selected === 0 && canPlay && controls?.held === true;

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

  function stop(status, report = true) {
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
      if (report) controls?.onDiscovery?.({ status });
    }
  }

  // One lost poll must not take established totals off the world map. Keep
  // them for a few cycles at the normal rate, then say Live is offline.
  function overviewUnavailable() {
    if (!counts || retries === reconnectMs.length) return stop('offline');
    retries++;
    run(overview);
  }

  function unavailable(report = true, stale = false) {
    if (controls?.mutation?.current) {
      // Stop and restart retire the feed before the command completes.
      // Only the command acknowledgement can identify the replacement.
      cancel();
      selected = null;
      publish({ ...empty, status: 'connecting', instance: preference.current });
      return;
    }
    // A worker can unload between discovery and the first snapshot. In
    // that case allow one new check, without retrying a disabled server.
    const initial = streamStatus === 'connecting';
    if ((initial && (!stale || retries > 0)) || retries === reconnectMs.length) {
      return stop('offline', report);
    }
    // Discard the lease, including its picker and queued movements. The
    // next discovery must verify the selected instance still exists.
    cancel();
    selected = null;
    if (!initial) streamStatus = 'reconnecting';
    publish({ ...empty, status: 'reconnecting', instance: preference.current });
    timer = setTimeout(() => run(discover), reconnectMs[retries++]);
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
      if ([400, 401, 403, 404, 405, 422].includes(code)) return stop('disabled');
      if (error instanceof InvalidSnapshot || error instanceof SyntaxError) return stop('offline');
      if (zone === null) return overviewUnavailable();
      unavailable();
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
    counts = data.zones.filter(row => row && validZone(row.zone, row.version) &&
      validInstance(row.instance) && unsigned(row.players))
      .map(({ zone, version, instance, players }) => ({ zone, version, instance, players }));
    retries = 0;
    publish({ ...empty, status: 'connected', counts });
    timer = setTimeout(() => run(overview), refreshMs);
  }

  function connect(instance) {
    preference.current = selected = instance;
    const stream = { ...params, instance };
    if (playing()) stream.play = 1;
    run(async (signal, current) => {
      const setInstance = next => {
        if (!current() || controls?.command?.current || !instances.includes(next) || next === instance) return;
        connect(next);
        if (next !== 0) controls?.release?.();
      };
      const pending = { ...connecting, instances, instance, setInstance };
      let started;
      const result = await streamZone(api, stream, signal, current, preference, (actors, renewing) => {
        if (actors) {
          streamStatus = 'connected';
          publish({ ...pending, ...actors, status: streamStatus });
        } else {
          started = undefined;
          if (renewing) publish({ ...pending, renewal: { showNpcs: preference.showNpcs } });
          else publish(streamStatus === 'reconnecting' ? { ...pending, status: streamStatus } : pending);
        }
      }, (frame, actions, first) => {
        // A single baseline followed by silence must not replenish retries.
        if (retries) {
          const now = performance.now();
          started ??= now;
          if (now - started > stableMs) retries = 0;
        }
        if (stream.play || (first && actions !== 'true')) controls?.onFrame?.(frame, actions);
      }, stream.play ? controls?.boot : null);
      if (current()) {
        if (result === 'disabled' || result === 'expired') return stop('disabled');
        if (result === 'stale' && stream.play) controls?.release?.();
        unavailable(true, result === 'stale');
      }
    });
  }

  async function discover(signal, current) {
    const check = await get('check', signal);
    if (!current()) {
      return;
    }
    if (check.data?.status === 'offline') return unavailable();
    if (check.data?.status !== 'enabled') {
      return stop('disabled');
    }
    const { data } = await get('instances', signal);
    if (!current()) {
      return;
    }
    if (data?.status === 'offline') return unavailable();
    if (data?.status !== 'ok') {
      return stop('disabled');
    }
    if (!Array.isArray(data.instances)) {
      return unavailable();
    }
    // An empty list can still grant permission to start the base zone.
    controls?.onDiscovery?.(data);
    if (!current()) return;
    selectInstance(data);
  }

  function selectInstance(data) {
    canPlay = version === 0 && data.actions === true;
    instances = [...new Set(data.instances.filter(validInstance))];
    if (!instances.length) {
      return unavailable(false);
    }
    if (controls?.preferBase && preference.baseEpoch !== epoch && instances.includes(0)) {
      preference.baseEpoch = epoch;
      preference.current = 0;
    }
    connect(instances.includes(preference.current) ? preference.current : instances[0]);
  }

  function visibility() {
    const next = Boolean(document.hidden);
    if (!checkSession() || hidden === next) {
      return;
    }
    const initial = hidden === undefined;
    hidden = next;
    selected = null;
    instances = [];
    if (hidden) {
      cancel();
      publish(connecting);
    } else if (initial && zone !== null && controls?.supplied && controls.preferBase && preference.baseEpoch !== epoch &&
        controls.info?.status === 'ok' && controls.info.actions === true &&
        Array.isArray(controls.info.instances) && controls.info.instances.includes(0)) {
      // Start already verified this list. Consume it once, never on a
      // later reconnect, session change or return from a hidden tab.
      selectInstance(controls.info);
    } else {
      run(zone === null ? overview : discover);
    }
  }

  window.addEventListener('storage', checkSession);
  window.addEventListener('pageshow', checkSession);
  document.addEventListener('visibilitychange', visibility);
  // A discarded React mount must not send a duplicate preflight.
  queueMicrotask(visibility);
  return {
    stop: () => stop(),
    setControls(next) {
      const wasPlaying = playing();
      controls = next;
      if (!stopped && wasPlaying !== playing() && !document.hidden && !controls?.mutation?.current) connect(selected);
    },
  };
}

export function useAtlasLive(Spire, zone, preferredInstance, active = true, controls = null, plan = null) {
  const [attempt, retry] = useState(0);
  const observer = useRef(null);
  const api = Spire?.liveApi ?? Spire?.SpireApi;
  const id = zone === null ? null : Number(zone?.zoneidnumber);
  const version = Number(zone?.version ?? 0);
  const preferred = id === null ? undefined : preferredInstance;
  const epoch = id === null ? 0 : controls?.epoch ?? 0;
  // World can count hidden clients. A scoped viewer without zone-list
  // access should make no summary request, even with access to zone dots.
  const enabled = active && canRead(Spire, api) && (id === null ?
    Spire.mayReadZoneData?.('eqemuserver/zone-list') !== false : validZone(id, version));
  // Key by the session and catalog coordinates, not a recreated zone object.
  // Never return the previous target's data, even before effect cleanup.
  // An explicit retry rediscovers running instances but keeps the chosen
  // one if it still exists. Never share that choice across connections.
  const source = useMemo(() => enabled ? {
    Spire, api, zone: id, version, preference: { current: preferred, plan, showNpcs: plan?.showNpcs === true },
  } : null, [enabled, Spire, api, id, version, preferred, plan]);
  const target = useMemo(() => source && { ...source, attempt, epoch }, [source, attempt, epoch]);
  const [snapshot, setSnapshot] = useState(null);
  useLayoutEffect(() => {
    if (!target) {
      setSnapshot(null);
      return;
    }
    const retryLive = () => {
      if (observer.current === live) retry(n => n + 1);
    };
    const live = observeAtlas(target, value => setSnapshot({
      target, value: value.status === 'offline' ? { ...value, retry: retryLive } : value,
    }));
    observer.current = live;
    return () => {
      observer.current = null;
      live.stop();
    };
  }, [target]);
  // The shared controls object is recreated on render. A change of holder
  // only replaces an eligible base stream, never a preflight or backoff.
  useLayoutEffect(() => {
    observer.current?.setControls(id === null ? null : controls);
  }, [target, id, controls]);
  if (!target) {
    return disabled;
  }
  if (snapshot?.target !== target) {
    return connecting;
  }
  return snapshot.value;
}
