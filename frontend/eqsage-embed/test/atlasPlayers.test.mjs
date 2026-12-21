import assert from 'node:assert/strict';
import test from 'node:test';
import { playerKey, playerMarkers, playerNames, playerStack } from '../src/components/spire/atlas/player-markers.js';

const frame = { width: 960, height: 640, scale: 1, sign: 1, x: 480, y: 320 };
const row = (id, name, x, y, z = 0) => ({ id, name, token: 100 + id, x, y, z });
const names = rows => playerNames(rows, { measureText: name => ({ width: name.length * 8 }) });

test('position changes reuse alphabetical layout metrics, roster changes invalidate them', () => {
  let measured = 0;
  const ctx = { measureText: () => { measured++; return { width: 32 }; } };
  const rows = [row(1, 'Bree', 10, 30), row(2, 'Alder', 20, 90)];
  const initial = playerNames(rows, ctx);
  const moved = playerNames([{ ...rows[0], x: 45 }, rows[1]], ctx, initial);
  assert.equal(measured, 2);
  assert.equal(moved[0], initial[0]);
  assert.equal(moved[1].player.x, 45);
  const changed = playerNames([rows[0], { ...rows[1], name: 'Cora', token: 103 }], ctx, moved);
  assert.deepEqual(changed.map(m => m.player.name), ['Bree', 'Cora']);
  assert.equal(changed[1].key, '2:103');
  assert.deepEqual(playerNames([], ctx, changed), []);
});

test('nearby stacks use distance then a stable ID across grid boundaries', () => {
  const grouped = (pan, offset) => playerMarkers(frame, names([
    row(1, 'Alder', 545 + pan, 220), row(2, 'Bryn', 505 + pan, 220), row(3, 'Cora', 525 + pan + offset, 220),
  ])).map(group => group.members.map(p => p.id));
  for (const pan of [-66, -1, 0, 1, 17, 65]) {
    assert.deepEqual(grouped(pan, 0), [[1, 3], [2]]);
    assert.deepEqual(grouped(pan, -1), [[1], [2, 3]]);
  }
});

test('a stack counts combatants even when its anchor is idle and splits their glows on zoom', () => {
  const a = row(1, 'Alder', 447, 255);
  const b = { ...row(2, 'Bryn', 449, 257), combat: true };
  const roster = names([a, b]);
  const [stack] = playerMarkers(frame, roster);
  assert.equal(stack.player, a);
  assert.equal(stack.combatCount, 1);
  const split = playerMarkers({ ...frame, scale: 20, x: 448, y: 256 }, roster);
  assert.deepEqual(split.map(m => m.combatCount), [0, 1]);
  const idle = playerNames([a, { ...b, combat: false }], {}, roster);
  const [updated] = playerMarkers(frame, idle);
  assert.equal(updated.key, stack.key);
  assert.equal(updated.combatCount, 0);
  assert.equal(stack.combatCount, 1);
});

test('crowded label collisions keep the same owner across a one-pixel pan', () => {
  const points = [[518, 312], [404, 327], [568, 303], [461, 283], [424, 377], [363, 310], [548, 344], [349, 343]];
  const players = names(points.map(([x, y], i) => row(i + 1, 'Player00' + (i + 1), x, y)));
  const layout = pan => playerMarkers({ ...frame, x: frame.x - pan }, players)
    .map(group => group.members.map(p => p.id));
  const expected = layout(0);
  for (const pan of [-65, -1, 1, 63, 64]) assert.deepEqual(layout(pan), expected);
});

test('an open picker survives a lost anchor but never transfers to a replacement roster', () => {
  const players = [row(1, 'Alder', 500, 200), row(2, 'Bryn', 500, 200), row(3, 'Cora', 500, 200)];
  const [marker] = playerMarkers(frame, names(players));
  const trigger = marker.key;
  const prior = { trigger, marker };
  const next = playerMarkers(frame, names(players.slice(1)));
  assert.equal(playerStack(next, trigger, prior), next[0]);
  assert.equal(playerStack(next, 'unrelated', prior), undefined);
  const replaced = playerMarkers(frame, names(players.map(p => ({ ...p, token: p.token + 90 }))));
  assert.equal(playerStack(replaced, trigger, prior), undefined);
  assert.equal(playerStack([], trigger, prior), undefined);
});

test('a player behind the search and location controls keeps an exposed name target', () => {
  const controls = [
    { left: 20, top: 20, right: 470, bottom: 73 },
    { left: 20, top: 82, right: 365, bottom: 134 },
  ];
  for (const y of [27, 60.5, 90, 117]) {
    const [group] = playerMarkers(frame, names([row(7, 'Mirae', 100, y), row(8, 'Wylin', 100, y)]),
      null, [], null, controls);
    assert.equal(group.members.length, 2);
    assert.equal(group.y, y);
    assert.equal(group.covered, true);
    assert.ok(group.label.rect.top > controls[1].bottom);
  }
});

test('stacking crosses cell boundaries, preserves floors and reprojects the selected character', () => {
  const a = row(1, 'Alder', 447, 255, 3), b = row(2, 'Bree', 449, 257, 17);
  const players = names([b, a]);
  const [group] = playerMarkers(frame, players);
  assert.deepEqual(group.members, [a, b]);
  assert.equal(group.x, a.x);
  const [selected] = playerMarkers(frame, players, playerKey(b));
  assert.equal(selected.x, b.x);
  assert.equal(selected.y, b.y);
  assert.equal(selected.player.z, 17);
  const zoomed = playerMarkers({ ...frame, scale: 20, x: 448, y: 256 }, players);
  assert.equal(zoomed.length, 2);
  assert.deepEqual(zoomed.map(m => m.key), [playerKey(a), playerKey(b)]);
  assert.equal(playerMarkers(frame, players, '2:203')[0].key, playerKey(a));
});

test('nearby names use different free slots without shifting dots or obscuring landmarks', () => {
  const a = row(1, 'Ravenshadow', 480, 350), b = row(2, 'Silverthorn', 520, 350);
  const landmark = { rect: { left: 387, top: 301, right: 563, bottom: 336 } };
  const [one, two] = playerMarkers(frame, names([a, b]), null, [landmark]);
  assert.equal(one.x, a.x);
  assert.equal(two.x, b.x);
  assert.ok(one.label.y >= 350);
  assert.ok(two.label.y >= 350);
  assert.ok(Math.abs(two.label.x - one.label.x) >= 106 || Math.abs(two.label.y - one.label.y) >= 24);
  assert.deepEqual(playerMarkers(frame, names([row(3, 'Outside', -100, 12)])), []);
});

test('a packed map keeps every player accessible exactly once with no intersecting labels or dots', () => {
  const players = Array.from({ length: 500 }, (_, i) => ({
    ...row(i, 'Player' + i, (i * 109) % 960, (i * 83) % 640), combat: i % 5 === 0,
  }));
  const markers = playerMarkers(frame, names(players));
  const available = markers.flatMap(m => m.members.map(p => p.id)).sort((a, b) => a - b);
  assert.deepEqual(available, players.map(p => p.id));
  const boxes = [];
  for (const marker of markers) {
    assert.equal(marker.combatCount, marker.members.filter(p => p.combat).length);
    const r = marker.label.rect;
    assert.ok(r.left >= 0 && r.right <= frame.width && r.bottom <= frame.height && r.top >= 0);
    for (const next of [marker.dot, r]) {
      assert.ok(boxes.every(other => other.left >= next.right || other.right <= next.left ||
          other.top >= next.bottom || other.bottom <= next.top));
      boxes.push(next);
    }
  }
  const same = names(players.map(p => ({ ...p, x: 450, y: 310 })));
  const stack = playerMarkers(frame, same);
  assert.equal(stack.length, 1);
  assert.equal(stack[0].members.length, players.length);
});
