/* global globalThis */
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';
import { act, createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { useAtlasLive } from '../src/components/spire/atlas/atlas-live.js';
import { returnPlan } from '../src/components/spire/atlas/sheet.js';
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
  const session = { granted: true, current: true, actions: 'true' };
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
    const responseHeaders = { 'Content-Type': 'application/x-ndjson' };
    if (session.actions != null) responseHeaders['X-Spire-Live-Actions'] = session.actions;
    return new Response(new ReadableStream({
      start(controller) {
        stream.source = controller;
      },
    }), { headers: responseHeaders });
  });
  function Probe({ bridge, target, preferred, active, controls, plan }) {
    renders.push(useAtlasLive(bridge, target, preferred, active, controls && { ...controls }, plan));
    return null;
  }
  return {
    Spire, session, requests, streams, renders,
    get value() {
      return renders.at(-1);
    },
    render: (target, preferred, active, bridge = Spire, controls, plan) => act(async () => {
      const probe = createElement(Probe, { bridge, target, preferred, active, controls, plan });
      root.render(strict ? createElement(StrictMode, null, probe) : probe);
    }),
    leave: () => act(async () => root.render(null)),
    close: () => act(async () => streams.at(-1).source.close()),
    toggle: () => act(async () => renders.at(-1).toggleNpcs()),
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
  assert.equal(value.npcs, null);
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
  const controls = { epoch: 1, held: true, onDiscovery: assert.fail, onFrame: assert.fail, release: assert.fail };
  const plan = { zone };
  await h.render(zone, 12, false, h.Spire, controls, plan);
  await h.render(zone, 12, false, h.Spire, { ...controls, epoch: 2 }, plan);
  assert.deepEqual(plan, { zone });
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

test('a failed poll keeps established totals, and only repeated failures take the overview offline', async t => {
  let failing = false;
  const h = mount(t, action => {
    if (failing) throw Object.assign(new Error('Request failed'), { response: { status: 502 } });
    return success[action];
  });
  await h.render(null);
  assert.deepEqual(h.value.counts, [count]);
  failing = true;
  await h.tick(15000);
  assert.equal(h.requests.length, 2);
  assert.equal(h.value.status, 'connected');
  assert.deepEqual(h.value.counts, [count]);
  failing = false;
  await h.tick(15000);
  assert.equal(h.requests.length, 3);
  failing = true;
  for (let i = 0; i < 5; i++) await h.tick(15000);
  assert.equal(h.requests.length, 8);
  assertEmpty(h.value, 'offline');
  assert.equal(typeof h.value.retry, 'function');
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

test('returning from 3D restores only the same plan’s NPC preference from a new snapshot', async t => {
  const h = mount(t);
  const plan = { zone, instance: 12 };
  const render = p => h.render(p.zone, p.instance, true, h.Spire, null, p);
  await render(plan);
  await h.send(frame([row(1, 1)], true));
  assert.equal(h.value.npcs, null);
  await h.toggle();
  const { npcs: [old], toggleNpcs } = h.value;
  assert.deepEqual(plan, { zone, instance: 12, showNpcs: true });
  await h.leave();
  const back = returnPlan({ plan }, { ...zone }, null, { x: 5, y: 10 });
  await render(back);
  assert.equal(h.value.npcs, null);
  await h.send(frame([row(1, 1), row(2, 1)], true));
  await act(async () => toggleNpcs());
  assert.deepEqual(h.value.npcs.map(n => n.id), [1, 2]);
  assert.notEqual(h.value.npcs[0].key, old.key);
  assert.equal(plan.showNpcs, true);
  await h.toggle();
  assert.equal(back.showNpcs, false);
  await h.leave();
  await render(back);
  await h.send(frame([row(1, 1)], true));
  assert.equal(h.value.npcs, null);
  await h.toggle();
  const other = returnPlan({ plan: back }, { ...zone, version: 1 }, null, null);
  await render(other);
  await h.send(frame([row(2, 1)], true));
  assert.equal(h.value.npcs, null);
});

test('only a held, eligible base stream requests Play and forwards its frames or denied headers', async t => {
  const body = { ...success.instances, actions: true, can_control: true };
  const h = mount(t, action => action === 'instances' ? body : success[action], true);
  const discoveries = [], frames = [];
  const controls = {
    epoch: 0, boot: '9a793ac9-a922-4162-b1c3-e20d471eb2bd', onDiscovery: data => discoveries.push(data),
    onFrame: (packet, actions) => frames.push([packet.play_active, actions]),
  };
  const render = (held, target = zone) => h.render(target, 0, true, h.Spire, { ...controls, held });
  await render(false);
  await h.send(frame([row(7, 1)], true));
  await h.toggle();
  await render(false);
  assert.equal(h.streams.length, 1);
  assert.doesNotMatch(h.streams[0].url, /play=/);
  assert.equal(h.streams[0].headers['X-Spire-Live-Boot'], undefined);
  assert.equal(discoveries[0], body);
  assert.deepEqual(frames, []);
  await render(true);
  assert.equal(h.streams[0].signal.aborted, true);
  assert.match(h.streams[1].url, /instance=0&play=1&action=stream/);
  assert.equal(h.streams[1].headers['X-Spire-Live-Boot'], controls.boot);
  assert.equal(h.streams[1].url.includes(controls.boot), false);
  assert.equal(h.value.npcs, null);
  await h.send({ ...frame([row(8, 1)], true), play_active: true }, { ...frame([]), play_active: false });
  assert.deepEqual(h.value.npcs.map(n => n.id), [8]);
  assert.deepEqual(frames, [[true, 'true'], [false, 'true']]);
  await render(true);
  await render(false);
  assert.equal(h.streams.length, 3);
  assert.equal(h.streams[1].signal.aborted, true);
  assert.doesNotMatch(h.streams[2].url, /play=/);
  assert.equal(h.streams[2].headers['X-Spire-Live-Boot'], undefined);
  assert.equal(h.requests.length, 2);
  await h.send(frame([], true));
  for (const header of ['false', null]) {
    h.session.actions = header;
    await h.send({ status: 'renew' });
    await h.send(frame([], true));
    assert.deepEqual(frames.at(-1), [undefined, header]);
  }
  assert.equal(frames.length, 4);
  await render(true, { ...zone, version: 1 });
  assert.doesNotMatch(h.streams.at(-1).url, /play=/);
  body.actions = 'true';
  await render(true);
  assert.doesNotMatch(h.streams.at(-1).url, /play=/);
  const before = h.streams.length;
  await render(false);
  assert.equal(h.streams.length, before);
});

test('startup consumes a verified list once, requiring fresh discovery on return', async t => {
  const info = { ...success.instances, actions: true, can_control: true };
  const h = mount(t, action => action === 'instances' ? info : success[action], true);
  await h.render(zone, 12, true, h.Spire, { epoch: 1, held: true, preferBase: true, supplied: true, info });
  assert.equal(h.requests.length, 0);
  assert.equal(h.value.instance, 0);
  assert.equal(h.streams.length, 1);
  await h.hide(true);
  await h.hide(false);
  assert.deepEqual(h.requests.map(r => r.params.action), ['check', 'instances']);
  assert.equal(h.streams.length, 2);
});

test('a deliberate start selects base once per epoch and an explicit instance switch releases Play', async t => {
  let body = { ...success.instances, actions: true };
  const h = mount(t, action => action === 'instances' ? body : success[action]);
  const release = t.mock.fn();
  const render = (epoch, held) => h.render(zone, 12, true, h.Spire, { epoch, held, preferBase: epoch > 0, release });
  await render(0, true);
  assert.equal(h.value.instance, 12);
  assert.doesNotMatch(h.streams[0].url, /play=/);
  await render(1, true);
  assert.equal(h.streams[0].signal.aborted, true);
  assert.equal(h.value.instance, 0);
  assert.match(h.streams[1].url, /play=1/);
  const old = h.value.setInstance;
  await h.select(99);
  await h.select(0);
  assert.equal(release.mock.callCount(), 0);
  await h.select(12);
  await render(1, false);
  await act(async () => old(12));
  assert.equal(release.mock.callCount(), 1);
  assert.equal(h.streams.length, 3);
  assert.doesNotMatch(h.streams.at(-1).url, /play=/);
  await h.hide(true);
  await h.hide(false);
  assert.equal(h.value.instance, 12);
  body = { ...body, instances: [12] };
  await render(2, true);
  assert.equal(h.value.instance, 12);
  assert.equal(release.mock.callCount(), 1);
  await h.send(frame([], true));
  await h.close();
  body = { ...body, instances: [12, 0] };
  await h.tick(800);
  assert.equal(h.value.instance, 0);
  assert.match(h.streams.at(-1).url, /play=1/);
});

test('ownership changes during discovery and backoff take effect on the next stream without extra requests', async t => {
  const pending = Promise.withResolvers();
  const body = { ...success.instances, actions: true };
  const h = mount(t, (action, n) => n === 2 ? pending.promise : action === 'instances' ? body : success[action]);
  const render = held => h.render(zone, 0, true, h.Spire, { held });
  await render(false);
  await render(true);
  assert.equal(h.requests.length, 2);
  await act(async () => pending.resolve(body));
  assert.match(h.streams[0].url, /play=1/);
  await h.send(frame([], true));
  await h.close();
  await render(false);
  assert.equal(h.streams.length, 1);
  await h.tick(800);
  assert.equal(h.requests.length, 4);
  assert.doesNotMatch(h.streams[1].url, /play=/);
  await h.send(frame([], true), { status: 'renew' });
  assert.equal(h.value.status, 'connecting');
  await h.send(frame([], true));
  await h.select(12);
  assert.equal(h.value.status, 'connecting');
  await h.send(frame([], true));
  await h.close();
  await h.tick(2499);
  assert.equal(h.requests.length, 4);
  await h.tick(1);
  assert.equal(h.requests.length, 6);
});

test('EOF before any snapshot requires an explicit retry', async t => {
  const h = mount(t);
  const discoveries = [];
  await h.render(zone, undefined, true, h.Spire, { onDiscovery: data => discoveries.push(data) });
  await h.close();
  await h.tick(60000);
  assertEmpty(h.value, 'offline');
  assertStopped();
  assert.deepEqual(discoveries, [success.instances, { status: 'offline' }]);
  assert.equal(h.requests.length, 2);
  assert.equal(h.streams.length, 1);
});

test('a renewal can keep only the NPC bitmap for one movement tick', async t => {
  const h = mount(t);
  await h.render(zone);
  await h.send(frame([row(7), row(8, 1)], true));
  await h.toggle();
  const { latestActor, npcs: [npc] } = h.value;
  await h.send({ status: 'renew' });
  assert.deepEqual(h.value.renewal, { showNpcs: true });
  assert.equal(h.value.npcs, null);
  assert.deepEqual(h.value.players, []);
  assert.equal(h.value.toggleNpcs, undefined);
  assert.equal(latestActor(npc), undefined);
  await h.tick(499);
  assert.equal(h.value.renewal.showNpcs, true);
  await h.tick(1);
  assert.equal(h.value.renewal, undefined);
  assert.equal(h.value.npcs, null);
  await h.send(frame([row(9, 1)], true));
  assert.deepEqual(h.value.npcs.map(n => n.id), [9]);
  await h.send({ status: 'renew' });
  await h.tick(80);
  await h.send(frame([row(10, 1)], true));
  assert.equal(h.value.renewal, undefined);
  await h.tick(500);
  assert.deepEqual(h.value.npcs.map(n => n.id), [10]);
  await h.send({ status: 'renew' });
  await h.send({ status: 'disabled' });
  assertEmpty(h.value, 'disabled');
  assert.equal(h.value.renewal, undefined);
  await h.tick(500);
  assertEmpty(h.value, 'disabled');
});

test('lease renewal clears players and rejects a missing baseline without looping', async t => {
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
});

test('renewal and EOF replace stale actors with fresh dots in the selected instance', async t => {
  const h = mount(t);
  await h.render(zone, 12);
  await h.send(frame([row(7)], true), frame([[7, 8, 9, 10, 11]]), { status: 'renew' });
  assert.equal(h.streams.length, 2);
  assert.equal(h.streams[1].url, h.streams[0].url);
  await h.send(frame([row(9), row(10, 1)], true));
  await h.toggle();
  await h.tick(500);
  assert.deepEqual(h.value.players.map(p => p.id), [9]);
  const { npcs: [npc], latestActor, toggleNpcs } = h.value;
  await h.send(frame([[10, 20, 21, 22, 0]]));
  await h.close();
  assert.equal(h.value.status, 'reconnecting');
  assert.equal(h.value.instance, 12);
  assert.deepEqual(h.value.players, []);
  assert.equal(h.value.npcs, null);
  assert.equal(latestActor(npc), undefined);
  await act(async () => toggleNpcs());
  await h.tick(799);
  assert.equal(h.requests.length, 2);
  assert.equal(h.value.npcs, null);
  await h.tick(1);
  assert.equal(h.requests.length, 4);
  assert.equal(h.streams[2].url, h.streams[0].url);
  assert.equal(h.value.status, 'reconnecting');
  await h.send(frame([row(11), row(10, 1)], true));
  assert.equal(h.value.status, 'connected');
  assert.deepEqual(h.value.players.map(p => p.id), [11]);
  assert.notEqual(h.value.npcs[0].key, npc.key);
  assert.equal(h.value.npcs[0].x, 1);
});

test('a stale first stream allows only one new discovery before manual retry', async t => {
  const h = mount(t);
  await h.render(zone, 12);
  await h.send({ status: 'stale' });
  assert.equal(h.value.status, 'reconnecting');
  await h.tick(799);
  assert.equal(h.streams.length, 1);
  await h.tick(1);
  assert.equal(h.streams.length, 2);
  assert.equal(h.value.instance, 12);
  await h.send({ status: 'stale' });
  assertEmpty(h.value, 'offline');
  assert.equal(typeof h.value.retry, 'function');
  await h.tick(60000);
  assert.deepEqual(h.requests.map(r => r.params.action), ['check', 'instances', 'check', 'instances']);
  assertStopped();
});

test('idle, short-lived streams exhaust retries before offering manual retry for the same instance', async t => {
  const h = mount(t);
  const discoveries = [];
  await h.render(zone, undefined, true, h.Spire, { onDiscovery: data => discoveries.push(data) });
  await h.select(12);
  await h.send(frame([row(7)], true));
  for (const delay of [800, 2500, 5000, 10000]) {
    const before = h.requests.length;
    await h.tick(liveIdleMs);
    assert.equal(h.value.status, 'reconnecting');
    assert.equal(h.value.retry, undefined);
    assert.deepEqual(h.value.players, []);
    assert.equal(h.streams.at(-1).signal.aborted, true);
    await h.tick(delay - 1);
    assert.equal(h.requests.length, before);
    await h.tick(1);
    assert.equal(h.requests.length, before + 2);
    assert.equal(h.value.instance, 12);
    await h.send(frame([row(7)], true));
  }
  await h.close();
  assertEmpty(h.value, 'offline');
  assertStopped();
  await h.tick(60000);
  assert.equal(h.requests.length, 10);
  assert.deepEqual(discoveries, [...Array(5).fill(success.instances), { status: 'offline' }]);
  const retry = h.value.retry;
  await act(async () => retry());
  assert.equal(h.value.instance, 12);
  assert.match(h.streams.at(-1).url, /instance=12&/);
  assert.deepEqual(h.value.players, []);
  await h.render({ ...zone, version: 1 });
  assert.equal(h.value.instance, 0);
  const before = h.requests.length;
  await act(async () => retry());
  assert.equal(h.requests.length, before);
  await h.select(12);
  await h.render({ ...zone, version: 1 }, undefined, true, { ...h.Spire });
  assert.equal(h.value.instance, 0);
});

test('network failure and transient discovery errors back off until a stable stream resets the budget', async t => {
  const discoveries = [];
  const body = { ...success.instances, instances: [0], actions: true };
  const h = mount(t, (action, n) => {
    if (n === 3) throw Object.assign(new Error('World unavailable'), { response: { status: 503 } });
    if (n === 5) throw new TypeError('Network error');
    return action === 'instances' && n > 5 ? body : success[action];
  });
  await h.render(zone, 12, true, h.Spire, { onDiscovery: data => discoveries.push(data) });
  await h.send(frame([row(5)], true));
  await act(async () => h.streams[0].source.error(new TypeError('Network error')));
  await h.tick(800);
  assert.equal(h.requests.length, 3);
  await h.tick(2500);
  assert.equal(h.requests.length, 5);
  assert.equal(h.value.status, 'reconnecting');
  assert.deepEqual(discoveries, [success.instances]);
  await h.tick(5000);
  assert.equal(h.value.instance, 0);
  assert.deepEqual(discoveries, [success.instances, body]);
  await h.send(frame([], true));
  await h.tick(10001);
  await h.send(frame([]));
  await h.close();
  await h.tick(799);
  assert.equal(h.streams.length, 2);
  await h.tick(1);
  assert.equal(h.streams.length, 3);
  await h.send(frame([row(6)], true));
  assert.deepEqual(h.value.players.map(p => p.id), [6]);
});

test('hiding, changing zones, refreshing and losing the session cancel pending reconnects', async t => {
  const h = mount(t);
  const discoveries = [];
  const onDiscovery = data => discoveries.push(data);
  const render = (target, epoch = 0) => h.render(target, 0, true, h.Spire, { onDiscovery, epoch });
  const drop = async () => {
    await h.send(frame([row(1)], true));
    await h.close();
    assert.equal(h.value.status, 'reconnecting');
  };
  await render(zone);
  await drop();
  await h.hide(true);
  await h.tick(60000);
  assert.equal(h.requests.length, 2);
  await h.hide(false);
  await drop();
  await render(zone, 1);
  await h.tick(3000);
  assert.equal(h.requests.length, 6);
  await drop();
  await render({ ...zone, version: 2 }, 1);
  await h.tick(1000);
  assert.equal(h.requests.length, 8);
  await drop();
  h.session.current = false;
  await act(async () => window.dispatchEvent(new Event('storage')));
  await h.tick(60000);
  assertEmpty(h.value, 'disabled');
  assertStopped();
  assert.equal(h.requests.length, 8);
  assert.deepEqual(discoveries, [...Array(4).fill(success.instances), { status: 'disabled' }]);
});

test('superseded and hidden discoveries cannot report grants, failures or late frames', async t => {
  const old = Promise.withResolvers(), hidden = Promise.withResolvers();
  const body = { ...success.instances, actions: true };
  const h = mount(t, (action, n) => {
    if (n === 2) return old.promise;
    if (n === 6) return hidden.promise;
    return action === 'instances' ? body : success[action];
  }, true);
  const discoveries = [], frames = [];
  const render = (epoch, active = true) => h.render(zone, 0, active, h.Spire, {
    epoch, held: true, onDiscovery: data => discoveries.push(data), onFrame: packet => frames.push(packet),
  });
  await render(0);
  await render(1);
  await act(async () => old.resolve({ status: 'disabled' }));
  assert.equal(h.requests[1].signal.aborted, true);
  assert.deepEqual(discoveries, [body]);
  await h.send(frame([], true));
  await h.close();
  await h.tick(800);
  await h.hide(true);
  await act(async () => hidden.reject(new Error('late')));
  assert.equal(h.requests[5].signal.aborted, true);
  assert.deepEqual(discoveries, [body]);
  await h.hide(false);
  const stream = h.streams.at(-1);
  await act(async () => {
    stream.source.enqueue(new TextEncoder().encode(JSON.stringify(frame([], true)) + '\n'));
    document.hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await render(2, false);
  await h.hide(false);
  await h.tick(60000);
  assert.equal(stream.signal.aborted, true);
  assert.equal(h.requests.length, 8);
  assert.deepEqual(discoveries, [body, body]);
  assert.deepEqual(frames, [frame([], true)]);
  assertStopped();
});

test('an offline zone retains start permission, and terminal denial prevents automatic rediscovery', async t => {
  const startable = { status: 'ok', actions: true, instances: [], can_start: true };
  const h = mount(t, (action, n) => {
    if (n === 2) return startable;
    if (n === 5) throw Object.assign(new Error('Access denied'), { response: { status: 403 } });
    return success[action];
  });
  const discoveries = [];
  const onDiscovery = data => discoveries.push(data);
  const render = (epoch, held) => h.render(zone, 0, true, h.Spire, { epoch, held, onDiscovery });
  await render(0, false);
  assertEmpty(h.value, 'offline');
  await h.tick(60000);
  assert.equal(h.requests.length, 2);
  assert.deepEqual(discoveries, [startable]);
  await render(1, true);
  await h.send(frame([], true));
  await h.close();
  await h.tick(800);
  assertEmpty(h.value, 'disabled');
  assertStopped();
  await render(1, false);
  await h.hide(true);
  await h.hide(false);
  await h.tick(60000);
  assert.equal(h.requests.length, 5);
  assert.deepEqual(discoveries, [startable, success.instances, { status: 'disabled' }]);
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
