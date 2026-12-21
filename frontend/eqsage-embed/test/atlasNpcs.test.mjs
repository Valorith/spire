/* global globalThis */
import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { useAtlasLive } from '../src/components/spire/atlas/atlas-live.js';
import { NpcRoster } from '../src/components/spire/atlas/npc-live.js';
import { drawNpcs, npcMarkers, npcName, npcPanel, npcsHere } from '../src/components/spire/atlas/npc-markers.js';

const zone = { zoneidnumber: 7, version: 0 };
const row = (id, kind = 1, token = 123, name = '#Guard_Valon03') =>
  [id, kind, 10, 20, 23.5, 64, name, 456, 301, 2, 0, 0, 6, 3, 27, token, 1023];
const frame = (changes, full = false, removed = []) => ({ status: 'ok', changes, full, removed });

// Drive the actual hook through the same NDJSON reader as the atlas. The
// component renders no DOM and every request stays inside this mock.
function mount(t) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = Object.assign(new EventTarget(), { HTMLIFrameElement: class {} });
  globalThis.document = Object.assign(new EventTarget(), { nodeType: 9, hidden: false });
  const root = createRoot(Object.assign(new EventTarget(), { nodeType: 1, tagName: 'DIV', ownerDocument: document }));
  t.after(async () => {
    await act(async () => root.unmount());
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  const requests = [], streams = [], renders = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const bridge = {
    mayViewLivePositions: () => true,
    liveApi: {
      getAxiosConfig: () => ({ baseURL: 'https://example.invalid' }),
      v1: () => ({
        async get(path, { params: { action } }) {
          requests.push(action);
          return { data: action === 'instances' ? { status: 'ok', instances: [0, 5] } : { status: 'enabled', zones: [] } };
        },
      }),
    },
  };
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => new Response(new ReadableStream({
    start(source) { streams.push({ url, signal, source }); },
  }), { headers: { 'Content-Type': 'application/x-ndjson', 'X-Spire-Live-Actions': 'true' } }));
  function Probe({ target, session }) {
    renders.push(useAtlasLive(session, target));
    return null;
  }
  return {
    bridge, requests, streams, renders,
    get value() { return renders.at(-1); },
    render: (target, session = bridge) => act(async () => root.render(createElement(Probe, { target, session }))),
    send: (...packets) => act(async () => streams.at(-1).source.enqueue(
      new TextEncoder().encode(packets.map(p => JSON.stringify(p) + '\n').join('')))),
    toggle: () => act(async () => renders.at(-1).toggleNpcs()),
    tick: ms => act(async () => t.mock.timers.tick(ms)),
  };
}

test('NPCs default off, consume no extra requests, and materialize the current baseline on demand', async t => {
  const h = mount(t);
  await h.render(zone);
  assert.equal(h.value.toggleNpcs, undefined);
  await h.send(frame([row(1, 0), row(2), row(3, 2), row(4, 3), row(5, 4)], true));
  const players = h.value.players, initial = h.renders.length;
  assert.equal(h.value.npcs, null);
  await h.send(frame([[2, 11, 12, 13, 96], row(6)]), frame([], false, [6]));
  await h.tick(1000);
  assert.equal(h.renders.length, initial);
  await h.toggle();
  assert.equal(h.value.players, players);
  assert.deepEqual(h.value.npcs.map(n => [n.id, n.x, n.y, n.z, n.level, n.race]), [[2, 11, 12, 13, 27, 2]]);
  assert.equal(h.value.npcs[0].actions, undefined);
  assert.equal(h.value.npcs[0].token, undefined);
  const visible = h.value.npcs;
  const changedMask = row(2);
  changedMask.splice(2, 4, 11, 12, 13, 4);
  changedMask[16] = 0;
  await h.send(frame([changedMask]), frame([[2, 11, 12, 13, 128]]), frame([]));
  await h.tick(1000);
  assert.equal(h.value.npcs, visible);
  await h.send(frame([[2, 20, 21, 22, 0]]), frame([[2, 30, 31, 32, 0]]));
  await h.tick(499);
  assert.equal(h.value.npcs, visible);
  await h.tick(1);
  assert.equal(h.value.npcs[0].x, 30);
  assert.equal(h.value.npcs[0].key, visible[0].key);
  assert.equal(visible[0].x, 11);
  assert.equal(h.value.players, players);
  await h.send(frame([[2, 40, 41, 42, 0]]));
  await h.toggle();
  const hidden = h.renders.length;
  await h.tick(2000);
  assert.equal(h.renders.length, hidden);
  assert.equal(h.value.npcs, null);
  await h.toggle();
  assert.equal(h.value.npcs[0].z, 42);
  assert.deepEqual(h.requests, ['check', 'instances']);
  assert.equal(h.streams.length, 1);
  assert.equal(h.streams[0].signal.aborted, false);
});

test('the NPC layer caches combat while hidden and refreshes stationary dots without losing selection', async t => {
  const h = mount(t);
  await h.render(zone);
  await h.send(frame([row(1, 0), row(2)], true));
  const players = h.value.players, hidden = h.renders.length;
  await h.send(frame([[...row(2), 1]]), frame([[2, 31, 20, 23.5, 64]]));
  await h.tick(500);
  assert.equal(h.renders.length, hidden);
  await h.toggle();
  const npc = h.value.npcs[0];
  assert.equal(npc.combat, true);
  assert.equal(npc.x, 31);
  await h.send(frame([[2, 10, 20, 23.5, 64]]));
  await h.tick(500);
  assert.deepEqual(h.value.npcs[0], { ...npc, x: 10 });
  await h.send(frame([[...row(2), 0]]));
  assert.equal(h.value.npcs[0].combat, false);
  assert.equal(h.value.npcs[0].key, npc.key);
  await h.send(frame([[...row(2), 1]]));
  assert.equal(h.value.latestActor(npc).combat, true);
  const visible = h.value.npcs;
  await h.send(frame([[...row(2), 1]]));
  assert.equal(h.value.npcs, visible);
  await h.send(frame([row(2)]));
  assert.equal(h.value.npcs[0].combat, false);
  await h.send(frame([[...row(2), 1]]), frame([row(2, 1, 456)]));
  assert.equal(h.value.latestActor(npc), undefined);
  assert.equal(h.value.npcs[0].combat, false);
  assert.equal(h.value.players, players);
  await h.toggle();
  await h.send(frame([[...row(2, 1, 456), 1]]), frame([row(2, 3)]));
  await h.toggle();
  assert.deepEqual(h.value.npcs, []);
  assert.equal(h.streams.length, 1);
  assert.deepEqual(h.requests, ['check', 'instances']);
});

test('a 3D handoff uses new floors immediately without following a reused ID, toggle or lease', async t => {
  const h = mount(t);
  await h.render(zone);
  await h.send(frame([row(1, 0), row(2)], true));
  await h.toggle();
  const { players: [player], npcs: [npc], latestActor } = h.value;
  await h.send(frame([[1, 10, 20, -125, 0], [2, 10, 20, 175, 0]]));
  assert.equal(h.value.npcs[0].z, 23.5);
  assert.equal(latestActor(npc).z, 175);
  assert.equal(latestActor(player).z, -125);
  await h.send(frame([row(1, 0, 456), row(2, 1, 457)]));
  assert.equal(latestActor(npc), undefined);
  assert.equal(latestActor(player), undefined);
  const replacement = h.value.npcs[0];
  await h.toggle();
  assert.equal(latestActor(replacement), undefined);
  await h.toggle();
  const active = h.value.npcs[0];
  await h.send({ status: 'renew' });
  assert.equal(latestActor(active), undefined);
});

test('zone lease, instance, session and grant changes cannot resurrect a prior NPC selection', async t => {
  const h = mount(t);
  await h.render(null);
  assert.equal(h.value.toggleNpcs, undefined);
  await h.render(zone, { ...h.bridge, mayViewLivePositions: () => false });
  assert.equal(h.value.toggleNpcs, undefined);
  assert.deepEqual(h.requests, ['atlas']);
  await h.render(zone);
  await h.send(frame([[...row(2), 1]], true));
  await h.toggle();
  const old = h.value.npcs[0], toggle = h.value.toggleNpcs;
  assert.equal(old.combat, true);
  await h.send(frame([[2, 9, 9, 9, 0]]), { status: 'renew' });
  assert.equal(h.value.npcs, null);
  await h.send(frame([row(2)], true));
  await act(async () => toggle());
  assert.notEqual(h.value.npcs[0].key, old.key);
  assert.equal(h.value.npcs[0].combat, false);
  const renewed = h.value.npcs[0];
  await act(async () => h.value.setInstance(5));
  assert.equal(h.value.npcs, null);
  assert.equal(h.streams[1].signal.aborted, true);
  await h.send(frame([row(2)], true));
  await h.tick(1000);
  assert.equal(h.value.npcs[0].x, 10);
  assert.notEqual(h.value.npcs[0].key, renewed.key);
  const before = h.renders.length;
  await h.render(zone, { ...h.bridge });
  assert.equal(h.renders[before].npcs, null);
  await h.send(frame([row(2)], true));
  assert.equal(h.value.npcs, null);
  await h.toggle();
  await h.send(frame([[...row(2), 1], [...row(1, 0), 1]]));
  const { players: [player], npcs: [npc], latestActor } = h.value;
  assert.ok(player.combat && npc.combat);
  await h.send({ status: 'disabled' });
  assert.equal(h.value.npcs, null);
  assert.deepEqual(h.value.players, []);
  assert.equal(latestActor(npc), undefined);
  assert.equal(latestActor(player), undefined);
  assert.equal(h.value.toggleNpcs, undefined);
});

test('suspension clears the overlay and a revoked session cannot show cached rows via the toggle', async t => {
  const h = mount(t);
  await h.render(zone);
  await h.send(frame([row(7)], true));
  await h.toggle();
  const prior = h.value.npcs[0].key;
  const hide = hidden => act(async () => {
    document.hidden = hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await hide(true);
  assert.equal(h.value.npcs, null);
  assert.equal(h.value.toggleNpcs, undefined);
  assert.equal(h.streams[0].signal.aborted, true);
  await hide(false);
  await h.send(frame([row(7)], true));
  assert.notEqual(h.value.npcs[0].key, prior);
  await h.toggle();
  h.bridge.liveApi.isCurrent = () => false;
  await h.toggle();
  assert.equal(h.value.status, 'disabled');
  assert.equal(h.value.npcs, null);
  assert.equal(h.value.toggleNpcs, undefined);
  assert.equal(h.streams.length, 2);
  assert.equal(h.streams[1].signal.aborted, true);
});

test('only live NPCs survive removals, repops, malformed rows and kind changes', () => {
  const roster = new NpcRoster();
  roster.apply(frame([row(1), row(2)], true));
  assert.equal(roster.dots, null);
  roster.show(true);
  const first = roster.dots.get(1);
  const changed = row(1);
  changed[9] = 99;
  changed[14] = 33;
  assert.equal(roster.apply(frame([changed], true)).roster, true);
  assert.equal(roster.dots.size, 1);
  assert.equal(roster.dots.get(1).key, first.key);
  assert.equal(roster.dots.get(1).level, 33);
  assert.equal(roster.dots.get(1).race, 99);
  for (const [column, replacement] of [[15, 777], [6, 'Another'], [7, 4567], [8, 99]]) {
    roster.apply(frame([row(1)]));
    const next = row(1);
    next[column] = replacement;
    const last = roster.dots.get(1);
    roster.apply(frame([next]));
    assert.notEqual(roster.dots.get(1).key, last.key);
  }
  for (const kind of [0, 2, 3, 4]) {
    roster.apply(frame([row(1)]));
    roster.apply(frame([row(1, kind), [1, 42, 23, 12, 0]]));
    assert.equal(roster.dots.size, 0);
  }
  roster.apply(frame([row(1)]));
  const prior = roster.dots.get(1).key;
  roster.apply(frame([row(1)], false, [1]));
  assert.notEqual(roster.dots.get(1).key, prior);
  roster.apply(frame([[1, null, 1, 2, 3], row(0), row(3, 1, -1), row(4, 1, 4, null)]));
  assert.equal(roster.dots.size, 0);
  roster.apply(frame([row(5)]));
  roster.show(false);
  assert.equal(roster.dots, null);
  roster.apply(frame([], true));
  roster.show(true);
  assert.equal(roster.dots.size, 0);
});

const view = { width: 900, height: 600, x: 0, y: 0, scale: 1, sign: -1 };

test('hit testing respects EQ axes, cell boundaries, exact floors, overlap and off-screen culling', () => {
  const actors = [
    { id: 10, name: '#Guard_Valon001', x: 3, y: 13, z: 31 },
    { id: 7, name: '#Guard_Valon002', x: 3, y: 13, z: -4 },
    { id: 12, name: 'an_orc', x: -2, y: 8, z: 5 },
    { id: 11, name: 'Offscreen', x: -460, y: 0, z: 0 },
  ];
  const map = npcMarkers(view, actors);
  assert.equal(map.visible.length, 3);
  const first = map.nearest({ x: 448, y: 288 });
  assert.equal(first.npc.id, 7);
  assert.equal(npcName(first.npc), 'Guard Valon');
  assert.equal(npcName({ name: '', npc: 822 }), 'NPC #822');
  assert.equal(map.nearest({ x: 452, y: 292 }).npc.id, 12);
  assert.equal(map.nearest({ x: 499, y: 310 }), null);
  assert.deepEqual(npcsHere(map.visible, first).map(m => m.npc.z), [-4, 31, 5]);
  const zoom = npcMarkers({ ...view, scale: 8 }, actors);
  assert.deepEqual(npcsHere(zoom.visible, zoom.visible[0]).map(m => m.npc.id), [7, 10]);
});

test('a crowded zone draws the visible red dots in a single fill without per-actor animations', t => {
  globalThis.window = { devicePixelRatio: 3 };
  t.after(() => { delete globalThis.window; });
  const actors = Array.from({ length: 2000 }, (_, id) => ({ id, x: id % 81, y: id % 131 }));
  const markers = npcMarkers(view, actors);
  let arcs = 0, fills = 0;
  const ctx = {
    setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, stroke() {},
    arc() { arcs++; },
    fill() { fills++; },
  };
  const canvas = { getContext: () => ctx };
  drawNpcs(canvas, view, markers.visible, null);
  assert.equal(canvas.width, view.width * 2);
  assert.equal(arcs, actors.length);
  assert.equal(fills, 1);
  assert.equal(ctx.fillStyle, '#e42930');
});

test('only engaged NPCs share the crimson halo path, inside the selection ring and behind all dots', t => {
  globalThis.window = { devicePixelRatio: 2 };
  t.after(() => { delete globalThis.window; });
  const { visible } = npcMarkers(view, [
    { id: 1, x: 0, y: 0, combat: false },
    { id: 2, x: 50, y: 0, combat: true },
    { id: 3, x: 100, y: 0, combat: true },
    { id: 4, x: 900, y: 0, combat: true },
  ]);
  let path;
  const paints = [];
  const ctx = {
    setTransform() {}, clearRect() { paints.length = 0; }, moveTo() {},
    beginPath() { path = []; },
    arc(x, y, r) { path.push([x, y, r]); },
    stroke() { paints.push({ path, color: this.strokeStyle }); },
    fill() { paints.push({ path, color: this.fillStyle }); },
  };
  const canvas = { getContext: () => ctx };
  drawNpcs(canvas, view, visible, visible[1]);
  const ring = paints.find(p => p.color === '#ff1238');
  const dots = paints.find(p => p.color === '#e42930');
  assert.deepEqual(ring.path, [[400, 300, 8], [350, 300, 8]]);
  assert.deepEqual(dots.path, [[450, 300, 4], [400, 300, 4], [350, 300, 4]]);
  assert.ok(paints.indexOf(ring) < paints.indexOf(dots));
  assert.ok(paints.at(-1).path[0][2] > ring.path[0][2]);
  const idle = { ...visible[1], npc: visible[0].npc };
  drawNpcs(canvas, view, [...visible, idle], idle);
  assert.equal(paints.at(-1).path[0][2], 12);
  drawNpcs(canvas, view, visible, visible[0]);
  assert.equal(paints.at(-1).path[0][2], 8);
  drawNpcs(canvas, view, [visible[0]], null);
  assert.ok(!paints.some(p => p.color === ring.color));
});

test('NPCs stay reachable under crowded stacks, edge controls and the last-view pin', () => {
  const crowd = [];
  for (const x of [420, 450, 480]) for (const y of [270, 300, 330]) {
    crowd.push({ left: x - 14, right: x + 14, top: y - 14, bottom: y + 14 });
  }
  for (const [actor, blocked] of [
    [{ x: 0, y: 0 }, crowd],
    [{ x: 448, y: 299 }, [{ left: 0, right: 900, top: 0, bottom: 72 }]],
    [{ x: 0, y: 0 }, [{ left: 438, right: 462, top: 288, bottom: 312 }]],
  ]) {
    const map = npcMarkers(view, [{ id: 1, ...actor }], blocked);
    const [dot] = map.visible;
    assert.ok(dot.origin);
    assert.equal(map.nearest(dot), dot);
    assert.ok(dot.x >= 4 && dot.x <= 896 && dot.y >= 4 && dot.y <= 596);
    assert.ok(blocked.every(r => dot.x < r.left - 4 || dot.x > r.right + 4 ||
      dot.y < r.top - 4 || dot.y > r.bottom + 4));
  }
});

test('a player on the same spot keeps its own click target and the NPC remains selectable at its real elevation', () => {
  const actors = [{ id: 1, x: 0, y: 0, z: 35 }, { id: 2, x: 0, y: 0, z: -7 }];
  const dot = { left: 436, right: 464, top: 286, bottom: 314 };
  const label = { left: 467, right: 542, top: 288, bottom: 312 };
  const map = npcMarkers(view, actors, [dot, label]);
  const anchor = map.visible[0];
  assert.deepEqual(anchor.origin, { x: 450, y: 300 });
  assert.ok(anchor.x < dot.left);
  assert.equal(map.nearest(anchor), anchor);
  assert.deepEqual(npcsHere(map.visible, anchor).map(m => m.npc), actors);
  assert.deepEqual(actors[1], { id: 2, x: 0, y: 0, z: -7 });
});

test('the bubble stays inside narrow and wide maps and prefers space clear of the controls', () => {
  for (const frame of [view, { width: 320, height: 540 }, { width: 512, height: 280 }]) {
    for (const x of [0, frame.width / 2, frame.width]) {
      for (const y of [0, frame.height / 2, frame.height]) {
        const { style: { left, top, width } } = npcPanel(frame, { x, y }, 171);
        assert.ok(left >= 8 && top >= 8 && left + width <= frame.width - 8 && top + 171 <= frame.height - 8);
      }
    }
  }
  const block = { left: 460, top: 190, right: 730, bottom: 400 };
  const { side, style } = npcPanel(view, { x: 450, y: 300 }, 150, [block]);
  assert.equal(side, 'left');
  assert.ok(style.left + style.width < 450);
});
