/* global globalThis */
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';
import { act, createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { useAtlasLive } from '../src/components/spire/atlas/atlas-live.js';
import { liveIdleMs } from '../src/viewer/helpers/livePositions.js';

const zone = { zoneidnumber: 7, version: 0, short_name: 'qey2hh1' };
const count = { zone: 7, version: 0, instance: 12, players: 3 };
const row = (id, kind = 0, token = 42, name = 'Bryn') =>
  [id, kind, 1, 2, 3, 64, name, 0, 0, 1, 0, 0, 6, 3, 25, token, 1023];
const frame = (changes, full = false, removed = []) => ({ status: 'ok', changes, full, removed });
const atlas = { status: 'enabled', zones: [count] };
const success = {
  atlas,
  check    : { status: 'enabled' },
  instances: { status: 'ok', instances: [0, 12] },
};

// The probe renders no DOM. Use a real React root to exercise effect cleanup
// and capture even the first render after an account, zone or mode change.
function mount(t, respond = action => success[action], strict = false) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = Object.assign(new EventTarget(), { HTMLIFrameElement: class {} });
  globalThis.document = Object.assign(new EventTarget(), { nodeType: 9, hidden: false });
  const container = Object.assign(new EventTarget(), { nodeType: 1, tagName: 'DIV', ownerDocument: document });
  const root = createRoot(container);
  t.after(async () => {
    await act(async () => root.unmount());
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requests = [], streams = [], renders = [];
  const session = { granted: true, current: true };
  const api = {
    isCurrent: () => session.current,
    v1       : () => ({
      defaults: {},
      async get(path, options) {
        requests.push({ path, ...options });
        return { data: await respond(options.params.action, requests.length) };
      },
    }),
    getAxiosConfig: () => ({ baseURL: 'https://example.invalid/api/v1', headers: { Authorization: 'Bearer viewer' } }),
  };
  const Spire = { liveApi: api, mayViewLivePositions: () => session.granted };
  t.mock.method(globalThis, 'fetch', async (url, { signal, headers }) => {
    const stream = { url, signal, headers };
    streams.push(stream);
    return new Response(new ReadableStream({
      start(controller) {
        stream.source = controller;
      },
    }), { headers: { 'Content-Type': 'application/x-ndjson', 'X-Spire-Live-Actions': 'true' } });
  });
  function Probe({ bridge, target, preferred, active }) {
    renders.push(useAtlasLive(bridge, target, preferred, active));
    return null;
  }
  return {
    Spire, session, requests, streams, renders,
    get value() {
      return renders.at(-1);
    },
    render: (target, preferred, active, bridge = Spire) => act(async () => {
      const probe = createElement(Probe, { bridge, target, preferred, active });
      root.render(strict ? createElement(StrictMode, null, probe) : probe);
    }),
    leave: () => act(async () => root.render(null)),
    send : (...frames) => act(async () => {
      const wire = frames.map(packet => `${JSON.stringify(packet)}\n`).join('');
      streams.at(-1).source.enqueue(new TextEncoder().encode(wire));
    }),
    hide: hidden => act(async () => {
      document.hidden = hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    }),
    tick: ms => act(async () => {
      now += ms;
      t.mock.timers.tick(ms);
    }),
    select: id => act(async () => renders.at(-1).setInstance(id)),
  };
}

function assertEmpty(value, status) {
  assert.equal(value.status, status);
  assert.deepEqual(value.counts, []);
  assert.deepEqual(value.players, []);
  assert.deepEqual(value.instances, []);
  assert.equal(value.instance, 0);
}

function assertStopped() {
  assert.equal(getEventListeners(document, 'visibilitychange').length, 0);
  assert.equal(getEventListeners(window, 'storage').length, 0);
  assert.equal(getEventListeners(window, 'pageshow').length, 0);
}

test('inactive, ungranted and stale sessions do no Live work', async t => {
  const h = mount(t);
  await h.render(null, undefined, false);
  await h.render(zone, undefined, true, { liveApi: h.Spire.liveApi });
  await h.render({ zoneidnumber: 0 });
  await h.render({ zoneidnumber: null });
  h.session.granted = false;
  await h.render(null);
  h.session.granted = true;
  h.session.current = false;
  await h.render(zone);
  assert.ok(h.renders.every(v => v.status === 'disabled'));
  assertStopped();
  await h.tick(60000);
  assert.equal(h.requests.length, 0);
  assert.equal(h.streams.length, 0);
});

test('a Live-only viewer skips World totals and can still open the zone stream', async t => {
  const h = mount(t);
  const viewer = { ...h.Spire, mayReadZoneData: resource => resource !== 'eqemuserver/zone-list' };
  await h.render(null, undefined, true, viewer);
  await h.tick(60000);
  assertEmpty(h.value, 'disabled');
  assert.equal(h.requests.length, 0);
  await h.render(zone, undefined, true, viewer);
  assert.deepEqual(h.requests.map(r => r.params.action), ['check', 'instances']);
  assert.equal(h.streams.length, 1);
  await h.send(frame([row(7)], true));
  assert.equal(h.value.players[0].name, 'Bryn');
});

test('a discarded mount issues no duplicate preflight and leaving cancels even a legacy Spire request', async t => {
  const late = Promise.withResolvers();
  const h = mount(t, () => late.promise, true);
  await h.render(zone);
  assert.equal(h.requests.length, 1);
  const { signal, cancelToken } = h.requests[0];
  assert.doesNotThrow(() => cancelToken.throwIfRequested());
  let canceled = false;
  cancelToken.promise.then(() => {
    canceled = true;
  });
  await h.leave();
  assert.equal(signal.aborted, true);
  assert.equal(canceled, true);
  assert.throws(() => cancelToken.throwIfRequested(), { name: 'AbortError' });
  await act(async () => late.resolve(success.check));
  assert.equal(h.requests.length, 1);
  assert.equal(h.streams.length, 0);
  assertStopped();
});

test('World requests only aggregate counts and respects the 15s minimum across visibility changes', async t => {
  const h = mount(t, (action, n) => n === 3 ? { status: 'disabled' } : {
    status: 'enabled', zones: [{ ...count, players: n, account: 'private' }, null, { ...count, players: -1 }],
  });
  await h.render(null, 12);
  await h.render(null);
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].path, 'eqemuserver/live-positions');
  assert.deepEqual(h.requests[0].params, { action: 'atlas' });
  assert.equal(h.requests[0].timeout, liveIdleMs);
  assert.equal(h.value.status, 'connected');
  assert.deepEqual(h.value.counts, [{ ...count, players: 1 }]);
  await h.tick(2000);
  await h.hide(true);
  assertEmpty(h.value, 'connecting');
  await h.tick(3000);
  await h.hide(false);
  await h.tick(9999);
  assert.equal(h.requests.length, 1);
  await h.tick(1);
  assert.deepEqual(h.value.counts, [{ ...count, players: 2 }]);
  await h.tick(15000);
  assertEmpty(h.value, 'disabled');
  assertStopped();
  await h.hide(true);
  await h.hide(false);
  await h.tick(60000);
  assert.equal(h.requests.length, 3);
  assert.equal(h.streams.length, 0);
});

test('returning from a plan keeps the overview deadline without retaining counts', async t => {
  const h = mount(t);
  await h.render(null);
  assert.deepEqual(h.value.counts, [count]);
  await h.leave();
  await h.tick(2000);
  await h.render(null);
  assertEmpty(h.value, 'connecting');
  await h.tick(12999);
  assert.equal(h.requests.length, 1);
  await h.tick(1);
  assert.equal(h.requests.length, 2);
  assert.deepEqual(h.value.counts, [count]);
});

test('reconnecting after a 503 is explicit, rate limited and never offered for a disabled rule', async t => {
  const h = mount(t, (action, attempt) => {
    if (attempt === 1) {
      throw Object.assign(new Error('Request failed'), { response: { status: 503 } });
    }
    if (action === 'check') {
      return { status: 'disabled' };
    }
    return success[action];
  });
  await h.render(null);
  assertEmpty(h.value, 'offline');
  await act(async () => h.value.retry());
  await h.tick(14999);
  assert.equal(h.requests.length, 1);
  await h.tick(1);
  assert.equal(h.value.status, 'connected');
  assert.equal(h.requests.length, 2);
  await h.render(zone);
  assertEmpty(h.value, 'disabled');
  assert.equal(h.value.retry, undefined);
  assert.equal(h.streams.length, 0);
});

test('hidden World never polls and a late response cannot populate a selected zone', async t => {
  const late = Promise.withResolvers();
  const h = mount(t, action => action === 'atlas' ? late.promise : success[action]);
  await h.hide(true);
  await h.render(null);
  await h.tick(60000);
  assert.equal(h.requests.length, 0);
  await h.hide(false);
  await h.tick(30000);
  assert.equal(h.requests.length, 1);
  await h.render(zone);
  assert.equal(h.requests[0].signal.aborted, true);
  await h.send(frame([row(7)], true));
  const before = h.renders.length;
  await act(async () => late.resolve(atlas));
  await h.tick(1000);
  assert.equal(h.renders.length, before);
  assert.deepEqual(h.value.counts, []);
  assert.equal(h.value.players.length, 1);
});

test('zone discovery and streaming use the pinned session, version and preferred running instance', async t => {
  const h = mount(t, action => action === 'instances'
    ? { status: 'ok', instances: [9, 12, 12, -1, '13', 65536] } : success[action]);
  const target = { ...zone, version: 2 };
  await h.render(target, 12);
  await h.render({ ...target, zoneidnumber: '7', version: '2' }, 12);
  assert.deepEqual(h.requests.map(r => r.params), ['check', 'instances'].map(action =>
    ({ zone: 7, version: 2, instance: 0, action })));
  assert.ok(h.requests.every(r => r.path === 'eqemuserver/live-positions' && r.timeout === liveIdleMs));
  assert.deepEqual(h.value.instances, [9, 12]);
  assert.equal(h.value.instance, 12);
  assert.equal(h.value.status, 'connecting');
  assert.equal(h.streams.length, 1);
  assert.equal(h.streams[0].url, 'https://example.invalid/api/v1/eqemuserver/live-positions?zone=7&version=2&instance=12&action=stream');
  assert.deepEqual(h.streams[0].headers, { Authorization: 'Bearer viewer' });
  await h.send(frame([row(7), row(8, 1), row(9, 2), row(10, 3), row(11, 4)], true));
  assert.equal(h.value.status, 'connected');
  assert.deepEqual(h.value.players, [
    { id: 7, name: 'Bryn', x: 1, y: 2, z: 3, heading: 64, level: 25, token: 42, combat: false },
  ]);
  assert.deepEqual(h.value.counts, []);
});

test('player combat updates immediately at rest and follows movement but never a reused ID', async t => {
  const h = mount(t);
  await h.render(zone);
  await h.send(frame([row(7)], true));
  const idle = h.value.players[0];
  await h.send(frame([[...row(7), 1]]));
  const fighting = h.value.players[0];
  assert.equal(idle.combat, false);
  assert.equal(fighting.combat, true);
  assert.equal(h.value.latestActor(idle), fighting);
  await h.send(frame([[...row(7), 1]], true), frame([[7, 20, 2, 3, 64]]));
  assert.equal(h.value.players[0], fighting);
  await h.tick(500);
  assert.deepEqual(h.value.players[0], { ...fighting, x: 20 });

  const stopped = row(7);
  stopped[2] = 20;
  await h.send(frame([[...stopped, 0]]));
  assert.equal(h.value.players[0].combat, false);
  await h.send(frame([[...stopped, 1]]));
  assert.equal(h.value.players[0].combat, true);
  await h.send(frame([stopped], true));
  assert.equal(h.value.players[0].combat, false);
  await h.send(frame([[...stopped, 1]]), frame([row(7, 0, 99, 'Cora')]));
  assert.equal(h.value.latestActor(fighting), undefined);
  assert.equal(h.value.players[0].combat, false);
  assert.equal(h.streams.length, 1);
  assert.equal(h.requests.length, 2);
});

test('only changed player positions render, coalesced without mutating the visible snapshot', async t => {
  const h = mount(t);
  await h.render(zone);
  await h.send(frame([row(7), row(8, 1)], true));
  const initial = h.value.players, before = h.renders.length;
  const maskOnly = row(7);
  maskOnly[16] = 0;
  await h.send(frame([]), frame([[8, 1, 2, 3, 4]]), frame([maskOnly], true));
  await h.tick(1000);
  assert.equal(h.renders.length, before);
  await h.send(frame([[7, 20, 4, 3, 64]]));
  await h.tick(200);
  await h.send(frame([[7, 30, 4, 9, 127]]), frame([[7, 40, 4, 9, 127]]));
  await h.tick(299);
  assert.equal(h.renders.length, before);
  await h.tick(1);
  assert.equal(h.renders.length, before + 1);
  assert.equal(initial[0].x, 1);
  assert.deepEqual(h.value.players, [{ ...initial[0], x: 40, y: 4, z: 9, heading: 127 }]);
});

test('removals, replacements, corpse transitions and full snapshots invalidate stale subjects immediately', async t => {
  const h = mount(t);
  await h.render(zone);
  await h.send(frame([row(7), row(8)], true), frame([[7, 10, 20, 30, 0]]));
  await h.send(frame([row(7, 0, 99, 'Cora')], false, [8]));
  assert.deepEqual(h.value.players.map(p => [p.name, p.token]), [['Cora', 99]]);
  await h.send(frame([row(7, 0, 100, 'Cora')]));
  assert.equal(h.value.players[0].token, 100);
  const leveled = row(7, 0, 100, 'Cora');
  leveled[14] = 26;
  await h.send(frame([leveled]));
  assert.equal(h.value.players[0].level, 26);
  await h.send(frame([row(7, 4)], false), frame([[7, 10, 20, 30, 0]]));
  assert.deepEqual(h.value.players, []);
  await h.tick(1000);
  assert.deepEqual(h.value.players, []);
  await h.send(frame([row(7), row(8)]));
  await h.send(frame([row(8)], true));
  assert.deepEqual(h.value.players.map(p => p.id), [8]);
  await h.send(frame([], true));
  assert.deepEqual(h.value.players, []);
  assert.equal(h.value.status, 'connected');
});

test('instance switches and tab suspension abort old streams and discard pending movement', async t => {
  const h = mount(t);
  await h.render(zone, 99);
  assert.equal(h.value.instance, 0);
  await h.send(frame([row(7)], true), frame([[7, 5, 4, 3, 2]]));
  await h.select(99);
  await h.select(0);
  assert.equal(h.streams.length, 1);
  await h.select(12);
  assert.equal(h.streams[0].signal.aborted, true);
  assert.equal(h.value.instance, 12);
  assert.deepEqual(h.value.players, []);
  assert.equal(h.requests.length, 2);
  await h.send(frame([row(10)], true));
  await h.tick(600);
  assert.deepEqual(h.value.players.map(p => p.id), [10]);
  await h.hide(true);
  assertEmpty(h.value, 'connecting');
  assert.equal(h.streams[1].signal.aborted, true);
  await h.tick(60000);
  assert.equal(h.streams.length, 2);
  await h.hide(false);
  assert.equal(h.value.instance, 12);
  assert.equal(h.streams.length, 3);
  assert.deepEqual(h.requests.map(r => r.params.action), ['check', 'instances', 'check', 'instances']);
  await h.render(zone, 99, false);
  assert.equal(h.streams[2].signal.aborted, true);
  assertEmpty(h.value, 'disabled');
  assertStopped();
});

test('a new zone or bridge cannot render previous data or accept a stale instance picker', async t => {
  const h = mount(t);
  await h.render(zone);
  await h.send(frame([row(7)], true));
  const oldPicker = h.value.setInstance;
  let before = h.renders.length;
  await h.render({ ...zone, version: 1 });
  assertEmpty(h.renders[before], 'connecting');
  await act(async () => oldPicker(12));
  assert.equal(h.streams.length, 2);
  assert.equal(h.streams[0].signal.aborted, true);
  await h.send(frame([row(10)], true));
  before = h.renders.length;
  await h.render({ ...zone, version: 1 }, undefined, true, { ...h.Spire });
  assertEmpty(h.renders[before], 'connecting');
  assert.equal(h.streams[1].signal.aborted, true);
  assert.equal(h.streams.length, 3);
});

test('lease renewal clears players and requires a new baseline, disconnects do not retry', async t => {
  const h = mount(t);
  await h.render(zone);
  await h.send(frame([row(7)], true));
  await h.send({ status: 'renew' });
  assert.equal(h.streams.length, 2);
  assert.deepEqual(h.value.players, []);
  assert.equal(h.value.status, 'connecting');
  await h.send(frame([[7, 1, 2, 3, 4]]));
  assertEmpty(h.value, 'offline');
  assertStopped();
  await h.tick(60000);
  assert.equal(h.streams.length, 2);
  await h.render(null);
  await h.render(zone);
  await h.send(frame([row(8)], true));
  await h.tick(liveIdleMs);
  assertEmpty(h.value, 'offline');
  assertStopped();
});

test('a healthy renewal replaces the roster and a clean stream EOF clears it', async t => {
  const h = mount(t);
  await h.render(zone, 12);
  await h.send(frame([row(7)], true), frame([[7, 8, 9, 10, 11]]), { status: 'renew' });
  assert.equal(h.streams.length, 2);
  assert.equal(h.streams[1].url, h.streams[0].url);
  await h.send(frame([row(9)], true));
  await h.tick(500);
  assert.deepEqual(h.value.players.map(p => p.id), [9]);
  await act(async () => h.streams.at(-1).source.close());
  assertEmpty(h.value, 'offline');
  assertStopped();
});

test('retry restores a chosen instance only for the same server and zone', async t => {
  const h = mount(t);
  await h.render(zone);
  await h.select(12);
  await h.send(frame([row(7)], true));
  await act(async () => h.streams.at(-1).source.close());
  assertEmpty(h.value, 'offline');
  await act(async () => h.value.retry());
  assert.equal(h.value.instance, 12);
  assert.match(h.streams.at(-1).url, /instance=12&/);
  assert.deepEqual(h.value.players, []);
  await h.render({ ...zone, version: 1 });
  assert.equal(h.value.instance, 0);
  await h.select(12);
  await h.render({ ...zone, version: 1 }, undefined, true, { ...h.Spire });
  assert.equal(h.value.instance, 0);
});

test('a sign-in change during instance discovery cannot start a stream even without a storage event', async t => {
  const late = Promise.withResolvers();
  const h = mount(t, action => action === 'instances' ? late.promise : success[action]);
  await h.render(zone);
  assert.equal(h.requests.length, 2);
  h.session.current = false;
  await act(async () => late.resolve(success.instances));
  assertEmpty(h.value, 'disabled');
  assert.equal(h.streams.length, 0);
  assertStopped();
});

test('changed account, revoked access and terminal stream statuses clear all Live data', async t => {
  const h = mount(t);
  for (const event of ['storage', 'pageshow']) {
    h.session.current = true;
    await h.render(zone);
    await h.send(frame([row(7)], true));
    h.session.current = false;
    await act(async () => window.dispatchEvent(new Event(event)));
    assertEmpty(h.value, 'disabled');
    assert.equal(h.streams.at(-1).signal.aborted, true);
    assertStopped();
  }
  h.session.current = true;
  await h.render(null);
  h.session.granted = false;
  await h.tick(15000);
  assertEmpty(h.value, 'disabled');
  assert.equal(h.requests.filter(r => r.params.action === 'atlas').length, 1);
  h.session.granted = true;
  for (const status of ['expired', 'disabled']) {
    await h.render(zone);
    await h.send(frame([row(7)], true));
    await h.send({ status });
    assertEmpty(h.value, 'disabled');
    assertStopped();
    await h.render(null, undefined, false);
  }
});

test('disabled rules, old servers, unavailable World and empty discovery never start background retries', async t => {
  let reply;
  const h = mount(t, action => reply(action));
  for (const [target, respond, expected, calls] of [
    [zone, () => ({ status: 'disabled' }), 'disabled', 1],
    [null, () => {
      throw Object.assign(new Error('Request failed'), { response: { status: 400 } });
    }, 'disabled', 1],
    [zone, () => {
      throw Object.assign(new Error('Request failed'), { response: { status: 404 } });
    }, 'disabled', 1],
    [null, () => {
      throw Object.assign(new Error('Request failed'), { response: { status: 503 } });
    }, 'offline', 1],
    [zone, action => action === 'check' ? success.check : { status: 'disabled' }, 'disabled', 2],
    [zone, action => action === 'check' ? success.check : { status: 'ok', instances: [] }, 'offline', 2],
  ]) {
    reply = respond;
    const before = h.requests.length;
    await h.render(target);
    assertEmpty(h.value, expected);
    assertStopped();
    await h.hide(true);
    await h.hide(false);
    await h.tick(60000);
    assert.equal(h.requests.length - before, calls);
    await h.render(null, undefined, false);
  }
  assert.equal(h.streams.length, 0);
});
