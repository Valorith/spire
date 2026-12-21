import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadLivePoseContainer,
  liveWalkClips,
  retainLivePoseClips,
  selectPreferredVisualAnimationGroup,
  zoneSpawnCloneOptions,
} from '../src/viewer/helpers/animationValidation.js';
import { liveGroundY, LivePositions, readPositions } from '../src/viewer/helpers/livePositions.js';

const actor = (x, heading = 0, name = 'Guard') => [7, 1, x, 30, 0, heading, name, 405, 3001];
const sample = (changes, full = false, removed = []) => ({full, changes, removed});

test('Combat toggles redraw a stationary Live actor without changing its model, permissions or identity', () => {
  for (const kind of [0, 1, 2]) {
    const positions = new LivePositions();
    const row = [7, kind, 8, 21, 16, 0, 'Ren', 20, 14, 1, 0, 0, 6, 3, 12, 94, 3];
    positions.apply(sample([row], true), 0);
    const a = positions.actors.get(7);
    const model = a.model = {};
    positions.step(0);
    a.moved = false;
    assert.equal(a.combat, false);
    assert.equal(positions.apply(sample([[...row, 1]]), 200), false);
    assert.equal(positions.step(200), true);
    assert.equal(a.moved, true);
    assert.equal(a.combat, true);
    assert.equal(a.walking, false);
    assert.equal(a.model, model);
    assert.equal(a.actions, 3);
    positions.apply(sample([[7, 9, 21, 16, 0]]), 400);
    positions.step(620);
    assert.equal(a.combat, true);
    a.moved = false;
    const stopped = row.slice();
    stopped[2] = 9;
    assert.equal(positions.apply(sample([stopped]), 800), false);
    assert.equal(positions.actors.get(7), a);
    assert.equal(a.moved, true);
    assert.equal(a.combat, false);
    positions.apply(sample([[...stopped, 1]], true), 1000);
    assert.equal(a.combat, true);
    stopped[15]++;
    assert.equal(positions.apply(sample([stopped]), 1200), true);
    assert.equal(positions.actors.get(7).combat, false);
  }
});

test('Corpses and malformed flags never show a combat indicator', () => {
  const positions = new LivePositions();
  for (const [kind, flag] of [[3, 1], [4, 1], [0, true], [1, '1'], [1, 0], [0, 2]]) {
    const row = [7, kind, 8, 21, 16, 0, 'Ren', 20, 14, 1, 0, 0, 6, 3, 12, 94, 0, flag];
    positions.apply(sample([row], true), 0);
    assert.equal(positions.actors.get(7).combat, false);
  }
});

test('Live imports the authored pose, idles and fallback clips on classic rigs', () => {
  const clips = (...names) => names.map(name => ({ name }));
  const source = clips('pos', 'c01', 'd02', 'O01', 'p01', 'p04', 'idle_a');
  const json = { animations: source };
  retainLivePoseClips({ json });
  assert.deepEqual(json.animations.map(c => c.name), ['pos', 'O01', 'p01', 'p04', 'idle_a']);
  assert.equal(source.length, 7);
  const legacy = { animations: clips('pos', 'c01', 'c02', 'o01') };
  retainLivePoseClips({ json: legacy });
  assert.deepEqual(legacy.animations.map(c => c.name), ['pos', 'c01', 'o01']);
});

test('Live keeps native EQG standing and idle choices without loading every emote', () => {
  const json = { animations: [
    'shvr_ba_1_dkm', 'knel_ba_1_dkm', 'stnd_ba_1_dkm', 'idle_mt_1_dkm', 'idle_ba_1_dkm',
  ].map(name => ({ name: name + '.ani-nooffset' })) };
  const [first, , stand, mount, idle] = json.animations;
  retainLivePoseClips({ json });
  assert.deepEqual(json.animations, [first, stand, mount, idle]);
});

test('Live preserves unfamiliar rigs and models without standing animations', () => {
  for (const animations of [undefined, [], [{ name: 'pos' }], [{ name: 'o01' }, { name: 'run' }],
    [{ name: 'stnd_mdr.ani-nooffset' }, { name: 'swim' }]]) {
    const json = { animations };
    retainLivePoseClips({ json });
    assert.equal(json.animations, animations);
  }
});

async function importLiveRig(names, moving, stale = false, hydrated = false) {
  const imports = [];
  const source = names.map(name => ({ name }));
  const prepared = { animations: source };
  const fullClips = hydrated && retainLivePoseClips({ json: prepared }) ? source : undefined;
  const load = async (onParsed) => {
    const json = structuredClone(prepared);
    onParsed?.({ json });
    const container = {
      animationGroups: json.animations.map(({ name }) => ({
        name,
        targetedAnimations: [{
          target: { name: 'hip' },
          animation: { getKeys: () => [{ value: 0 }, { value: name === moving ? 1 : 0 }] },
        }],
      })),
      disposed: false,
      dispose() { this.disposed = true; },
    };
    imports.push(container);
    return container;
  };
  const result = await loadLivePoseContainer(load, () => stale, fullClips);
  assert.deepEqual(source.map(clip => clip.name), names);
  return { imports, result };
}

test('corpse clones keep the final death pose without adding it to standing clones', async () => {
  for (const names of [
    ['pos', 'p04', 'O01', 'D05', 'C01'],
    ['stnd', 'shvr', 'idle', 'crmp', 'knel'].map(n => n + '_ba_1_dkm.ani-nooffset'),
  ]) {
    const { result } = await importLiveRig(names, names[2]);
    const death = result.animationGroups.find(g => g.name === names[3]);
    assert.ok(death);
    const standing = zoneSpawnCloneOptions(result);
    assert.equal(standing.predicate(death), false);
    const corpse = zoneSpawnCloneOptions(result, true);
    assert.equal(corpse?.predicate(death) ?? true, true);
    assert.equal(zoneSpawnCloneOptions(result), standing);
  }
});

test('Live preserves the selected moving clip when all named idles are static', async () => {
  for (const clips of [
    ['pos', 'p04', 'c01', 'o01'],
    ['shvr', 'stnd', 'knel', 'idle'].map(name => name + '_ba_1_dkm.ani-nooffset'),
  ]) {
    const { imports, result } = await importLiveRig(clips, clips[2]);
    assert.equal(imports.length, 2);
    assert.equal(imports[0].disposed, true);
    assert.equal(selectPreferredVisualAnimationGroup(imports[0].animationGroups), null);
    assert.equal(result, imports[1]);
    assert.equal(result.disposed, false);
    assert.equal(selectPreferredVisualAnimationGroup(result.animationGroups).name, clips[2]);
  }
});

test('early Live filtering restores omitted clips for a static idle without modifying the source', async () => {
  const clips = ['pos', 'p04', 'c01', 'o01'];
  const { imports, result } = await importLiveRig(clips, 'c01', false, true);
  assert.equal(imports.length, 2);
  assert.deepEqual(imports[0].animationGroups.map(g => g.name), ['pos', 'p04', 'o01']);
  assert.equal(imports[0].disposed, true);
  assert.deepEqual(result.animationGroups.map(g => g.name), clips);
  assert.equal(selectPreferredVisualAnimationGroup(result.animationGroups).name, 'c01');
  assert.equal((await importLiveRig(clips, 'o01', false, true)).imports.length, 1);
  assert.equal((await importLiveRig(clips, 'c01', true, true)).result, null);
});

test('Live imports moving idles and unfiltered rigs just once', async () => {
  const { imports, result } = await importLiveRig(['pos', 'p04', 'c01', 'o01'], 'o01');
  assert.equal(imports.length, 1);
  assert.equal(result.animationGroups.length, 3);
  assert.equal(selectPreferredVisualAnimationGroup(result.animationGroups).name, 'o01');
  assert.equal((await importLiveRig(['pos', 'o01'])).imports.length, 1);
  assert.equal((await importLiveRig(['stand', 'swim'])).imports.length, 1);
});

test('Live drops a reduced rig without reimporting after scene teardown', async () => {
  const { imports, result } = await importLiveRig(['pos', 'p04', 'c01', 'o01'], 'c01', true);
  assert.equal(imports.length, 1);
  assert.equal(imports[0].disposed, true);
  assert.equal(result, null);
});

test('Live keeps real walk clips separate from Edit, idle and corpse clones', async () => {
  for (const [walk, run, idle] of [
    ['l01', 'l02', 'o01'],
    ['walk_ba_1_dkm.ani-nooffset', 'runn_ba_1_dkm.ani-nooffset', 'idle_ba_1_dkm.ani-nooffset'],
  ]) {
    const { result } = await importLiveRig(['pos', 'p04', 'c01', 'stnd_ba_1_dkm.ani-nooffset', idle, run, walk], idle);
    const group = name => result.animationGroups.find(g => g.name === name);
    const animate = clip => Object.assign(clip, { from: 0, to: 60, targetedAnimations: group(idle).targetedAnimations });
    assert.deepEqual(liveWalkClips(result.animationGroups), []);
    assert.deepEqual(liveWalkClips([animate(group(run)), group(walk)]), [group(run)]);
    assert.deepEqual(liveWalkClips([group(run), animate(group(walk))]), [group(walk), group(run)]);
    const edit = zoneSpawnCloneOptions(result);
    const moving = zoneSpawnCloneOptions(result, false, true);
    assert.equal(moving?.predicate(group(run)) ?? true, true);
    assert.equal(moving?.predicate(group(walk)) ?? true, true);
    assert.equal(zoneSpawnCloneOptions(result, true).predicate(group(walk)), false);
    assert.equal(zoneSpawnCloneOptions(result), edit);
    assert.equal(edit.predicate(group(walk)), false);
  }
});

test('turning in place interpolates across north without walking', () => {
  const positions = new LivePositions();
  positions.apply(sample([actor(0, 511)], true), 0);
  const guard = positions.actors.get(7);
  positions.apply(sample([actor(0, 1)]), 0);
  positions.step(100);
  assert.ok(Math.abs(Math.cos(guard.yaw) + 1) < .001);
  assert.equal(guard.walking, false);
});

test('Live faces the same EQ compass direction before, during and after a walk', () => {
  for (const [heading, dx, dy] of [[0, 0, 1], [128, 1, 0], [256, 0, -1], [384, -1, 0]]) {
    const positions = new LivePositions();
    positions.apply(sample([actor(0, heading)], true), 0);
    const guard = positions.actors.get(7);
    const facing = () => {
      assert.ok(Math.abs(Math.sin(guard.yaw) - dx) < 1e-5);
      assert.ok(Math.abs(-Math.cos(guard.yaw) - dy) < 1e-5);
    };
    facing();
    positions.apply(sample([[7, dx, 30 + dy, 0, heading]]), 0);
    positions.step(160);
    facing();
    positions.step(400);
    facing();
    assert.equal(guard.walking, false);
  }
});

test('Live faces the path through turns, bridges late samples and stops without another packet', () => {
  for (const kind of [0, 1, 2]) {
    const positions = new LivePositions();
    const row = [7, kind, 0, 0, 0, 123, 'Bryn', 0, 0];
    positions.apply(sample([row], true), 0);
    const a = positions.actors.get(7);
    let now = 0;
    for (const [dx, dy] of [[1, 0], [0, -1], [0, 1], [-1, 0], [3, 4]]) {
      row[2] += dx;
      row[3] += dy;
      positions.apply(sample([[7, row[2], row[3], 0, 123]]), now);
      positions.step(now + 90);
      const length = Math.hypot(dx, dy);
      assert.ok(Math.abs(Math.sin(a.yaw) - dx / length) < 1e-5);
      assert.ok(Math.abs(-Math.cos(a.yaw) - dy / length) < 1e-5);
      positions.apply(sample([row], true), now + 150);
      positions.step(now + 200);
      assert.deepEqual([a.x, a.y], row.slice(2, 4));
      assert.equal(positions.step(now + 230), false);
      assert.equal(a.walking, true);
      now += 235;
    }
    assert.equal(positions.step(now + 50), true);
    assert.equal(a.walking, false);
    positions.step(now + 120);
    assert.ok(Math.abs(Math.cos(a.yaw + 123 * Math.PI / 256) + 1) < 1e-5);
    assert.equal(positions.step(now + 130), false);
    positions.apply(sample([[7, a.x, a.y, 7, 123]]), now + 140);
    assert.equal(a.walking, false);
  }
});

test('Live smooths slower network samples without extending motion across heartbeats', () => {
  const positions = new LivePositions();
  positions.apply(sample([[7, 0, 0, 0, 0, 0, 'Bryn', 0, 0]], true), 0);
  const actor = positions.actors.get(7);
  for (let i = 1; i <= 18; i++) {
    const now = i * 230;
    positions.apply(sample([[7, i, 0, 0, 0]]), now);
    positions.step(now + 210);
    if (i > 10) assert.ok(actor.x < i && actor.x > i - .15);
    positions.step(now + 230);
    assert.equal(actor.x, i);
    assert.equal(actor.walking, true);
  }
  positions.apply(sample([]), 7000);
  positions.step(7000);
  assert.equal(actor.walking, false);
  positions.apply(sample([[7, 19, 0, 0, 0]]), 9000);
  positions.step(9301);
  assert.equal(actor.walking, false);
  assert.equal(actor.x, 19);
});

test('a batched turn and vertical correction leave the walk intact until arrival', () => {
  const positions = new LivePositions();
  positions.apply(sample([actor(0)], true), 0);
  const guard = positions.actors.get(7);
  positions.apply(sample([[7, 5, 30, 0, 0]]), 0);
  positions.apply(sample([[7, 5, 30, 0, 256]]), 1);
  positions.apply(sample([[7, 5, 30, 2, 256]]), 2);
  positions.step(100);
  assert.equal(guard.x, 2.5);
  assert.equal(guard.walking, true);
  assert.ok(Math.abs(Math.sin(guard.yaw) - 1) < 1e-5);
  positions.step(200);
  assert.deepEqual([guard.x, guard.z, guard.walking], [5, 2, true]);
  assert.equal(positions.step(250), false);
  positions.step(270);
  assert.equal(guard.walking, false);
  assert.ok(Math.abs(Math.sin(guard.yaw) - 1) < 1e-5);
  positions.step(400);
  assert.ok(Math.abs(Math.cos(guard.yaw) - 1) < 1e-5);
  assert.equal(positions.step(401), false);
});

test('height corrections start at the displayed height without delaying horizontal arrival', () => {
  const positions = new LivePositions();
  positions.apply(sample([actor(0)], true), 0);
  const guard = positions.actors.get(7);
  positions.apply(sample([[7, 10, 30, 2, 384]]), 0);
  positions.step(100);
  assert.deepEqual([guard.x, guard.z], [5, 1]);
  positions.apply(sample([[7, 10, 30, 6, 384]]), 100);
  positions.step(100);
  assert.deepEqual([guard.x, guard.z], [5, 1]);
  positions.step(150);
  assert.deepEqual([guard.x, guard.z], [7.5, 3.5]);
  positions.step(200);
  assert.deepEqual([guard.x, guard.z], [10, 6]);
  // A correction during the grace period must survive the end of the walk.
  positions.apply(sample([[7, 10, 30, 8, 384]]), 225);
  positions.step(225);
  assert.deepEqual([guard.x, guard.z, guard.walking], [10, 6, true]);
  positions.step(325);
  assert.deepEqual([guard.x, guard.z, guard.walking], [10, 7, false]);
  positions.step(425);
  assert.equal(guard.z, 8);
  assert.equal(positions.step(426), false);
});

test('Live holds path facing between samples and settles to the last movement heading on stop', () => {
  const positions = new LivePositions();
  const row = (x, level) => [...actor(x), 1, 0, 0, 6, 0, level, 123];
  positions.apply(sample([row(0, 1)], true), 0);
  const guard = positions.actors.get(7);
  positions.apply(sample([[7, 10, 30, 0, 64]]), 0);
  positions.step(200);
  const path = guard.yaw;
  assert.ok(Math.abs(Math.sin(path) - 1) < 1e-5);
  positions.apply(sample([[7, 10, 30, 0, 256]]), 210);
  positions.step(238);
  assert.equal(guard.yaw, path);
  positions.apply(sample([[7, 15, 30, 0, 0]]), 240);
  positions.step(280);
  assert.ok(Math.abs(guard.yaw - path) < 1e-5);
  positions.step(440);
  positions.apply(sample([row(15, 2)]), 460);
  positions.step(470);
  assert.ok(Math.abs(guard.yaw - path) < 1e-5);
  assert.equal(positions.step(509), false);
  positions.step(510);
  assert.equal(guard.walking, false);
  assert.ok(Math.abs(guard.yaw - path) < 1e-5);
  positions.step(550);
  assert.ok(Math.abs(Math.cos(guard.yaw) + Math.SQRT1_2) < 1e-5);
  positions.step(590);
  assert.ok(Math.abs(Math.cos(guard.yaw) + 1) < 1e-5);
  assert.equal(positions.step(591), false);
  positions.apply(sample([row(15, 3)]), 620);
  positions.step(620);
  assert.equal(positions.step(621), false);
});

test('Live moves corpses and filters tiny position corrections without walking', () => {
  for (const kind of [0, 3, 4]) {
    const positions = new LivePositions();
    positions.apply(sample([[7, kind, 0, 0, 0, 123, 'Bryn', 0, 0]], true), 0);
    positions.apply(sample([[7, kind || .001, 0, 0, 123]]), 1);
    positions.step(101);
    assert.equal(positions.actors.get(7).walking, false);
  }
});

test('live movement interpolates and snaps teleports and reused ids', () => {
  const positions = new LivePositions();
  assert.throws(() => positions.apply(sample([]), 0));
  positions.apply(sample([actor(0, 511)], true), 0);
  const guard = positions.actors.get(7);
  assert.equal(positions.apply(sample([actor(10, 1)]), 0), false);
  assert.equal(positions.step(100), true);
  assert.equal(guard.x, 5);
  assert.equal(guard.walking, true);
  positions.step(200);
  assert.equal(guard.x, 10);
  assert.equal(positions.step(250), false);
  positions.apply(sample([actor(990)]), 300);
  assert.equal(guard.x, 990);
  assert.equal(guard.walking, false);
  assert.equal(Math.abs(guard.yaw), Math.PI);
  assert.equal(positions.apply(sample([actor(995, 0, 'Replacement')]), 350), true);
  assert.notEqual(positions.actors.get(7), guard);
  assert.equal(positions.actors.get(7).walking, false);
  assert.equal(positions.apply(sample([], false, [7]), 400), true);
  assert.equal(positions.actors.size, 0);
});

test('action changes retain selection but respawns and bodies sharing an ID replace it', () => {
  const positions = new LivePositions();
  const row = (kind, token, mask) => [7, kind, 1, 2, 3, 0, 'Guard', 43, 15, 1, 0, 0, 6, 3, 25, token, mask];
  positions.apply(sample([row(1, 42, 15)], true), 0);
  const guard = positions.actors.get(7);
  assert.equal(guard.actions, 15);
  assert.equal(positions.apply(sample([row(1, 42, 0)]), 200), true);
  assert.equal(positions.actors.get(7), guard);
  assert.equal(guard.actions, 0);
  positions.apply(sample([row(1, 43, 15)], true), 400);
  const repop = positions.actors.get(7);
  assert.notEqual(repop, guard);
  positions.apply(sample([row(3, 44, 257)]), 600);
  const corpse = positions.actors.get(7);
  assert.notEqual(corpse, repop);
  assert.equal(corpse.category, 3);
  positions.apply(sample([row(4, 45, 193)]), 800);
  const saved = positions.actors.get(7);
  assert.notEqual(saved, corpse);
  assert.equal(saved.category, 3);
  assert.equal(saved.kind, 4);
  assert.equal(saved.actions, 193);
});

test('a taller repop clears the cached floor only at its spawn point', () => {
  const spawn = { position: {x: -814, z: -206}, metadata: {zoneGroundY: -70} };
  const orc = { kind: 1, spawn: 6953, x: -206, y: -814, z: -67.9, offset: 4.375 };
  assert.equal(liveGroundY(orc, spawn), -70);
  assert.equal(liveGroundY({...orc, y: -800}, spawn), orc.z - orc.offset);
  assert.equal(liveGroundY({...orc, z: 20}, spawn), 20 - orc.offset);
  assert.equal(liveGroundY({...orc, z: -100}, spawn), -100 - orc.offset);
  assert.equal(liveGroundY(orc, null), orc.z - orc.offset);
});

test('batched movement checks teleports against the previous sample', () => {
  const positions = new LivePositions();
  positions.apply(sample([actor(0)], true), 0);
  positions.apply(sample([[7, 50, 30, 0, 0]]), 20);
  positions.apply(sample([[7, 100, 30, 0, 0]]), 21);
  positions.step(121);
  assert.equal(positions.actors.get(7).x, 50);
  positions.apply(sample([[7, 0, 30, 0, 0]]), 140);
  assert.equal(positions.actors.get(7).x, 0);
});

test('motion keeps appearance, illusions keep focus, repops replace the actor', () => {
  const positions = new LivePositions();
  const row = [...actor(10), 1, 0, 2, 6, 3.75];
  positions.apply(sample([row], true), 0);
  const first = positions.actors.get(7);
  first.model = { parts: ['human'] };
  assert.equal(positions.apply(sample([[7, 13, 20, 6, 32]]), 200), false);
  positions.step(400);
  assert.equal(first.x, 13);
  assert.equal(first.race, 1);
  assert.equal(positions.apply(sample([[...actor(13), 9, 1, 0, 8, 5]]), 400), true);
  assert.equal(positions.actors.get(7), first);
  assert.equal(first.race, 9);
  assert.equal(first.model, null);
  assert.equal(first.offset, 5);
  positions.apply(sample([[...actor(10, 128, 'Orc'), 54, 2, 1, 5, 2]]), 600);
  const replacement = positions.actors.get(7);
  assert.notEqual(first, replacement);
  assert.equal(replacement.race, 54);
  positions.apply(sample([], false, [7]), 800);
  assert.throws(() => positions.apply(sample([[7, 13, 20, 6, 32]]), 900), /Unknown actor/);
});

test('level changes reach stationary NPC labels and survive movement', () => {
  const positions = new LivePositions();
  const npc = [8, 1, 0, 1, 2, 0, 'a_rat001', 123, 4, 36, 2, 0, 3, 1];
  positions.apply(sample([[...npc, 5]], true), 0);
  const rat = positions.actors.get(8);
  assert.equal(rat.level, 5);
  assert.equal(positions.apply(sample([[...npc, 7]]), 200), true);
  assert.equal(positions.actors.get(8), rat);
  assert.equal(rat.level, 7);
  positions.apply(sample([[8, 1, 2, 3, 0]]), 400);
  assert.equal(rat.level, 7);
});

test('a fresh snapshot prunes stale entities and stationary frames skip redraws', () => {
  const positions = new LivePositions();
  const actors = Array.from({length: 1000}, (_, i) => [i + 1, 1, 1, 2, 3, 4, 'Guard', 7, 8]);
  positions.apply(sample(actors, true), 0);
  positions.step(0);
  assert.equal(positions.actors.size, 1000);
  positions.apply(sample([]), 200);
  assert.equal(positions.step(200), false);
  positions.apply(sample([actor(1)], true), 400);
  assert.deepEqual([...positions.actors.keys()], [7]);
});

test('partial frames, multiple frames and terminal disable over authenticated HTTP', async t => {
  const api = {getAxiosConfig: () => ({baseURL: 'https://example.invalid/api/v1', headers: {Authorization: 'Bearer demo'}})};
  const wire = new TextEncoder().encode('{"status":"ok","name":"É"}\n{"status":"ok"}\n{"status":"disabled"}\n');
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(!url.includes('demo'));
    assert.equal(options.headers.Authorization, 'Bearer demo');
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(wire.slice(0, wire.indexOf(195) + 1));
        controller.enqueue(wire.slice(wire.indexOf(195) + 1));
        controller.close();
      },
    }), {headers: {'content-type': 'application/x-ndjson'}});
  });
  const frames = [];
  const status = await readPositions(api, {zone: 7}, new AbortController().signal, frame => frames.push(frame));
  assert.equal(status, 'disabled');
  assert.deepEqual(frames, [{status: 'ok', name: 'É'}, {status: 'ok'}]);
});

function streamClock(t) {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  return (ms) => {
    now += ms;
    t.mock.timers.tick(ms);
  };
}

const liveApi = { getAxiosConfig: () => ({ baseURL: 'https://example.invalid/api/v1' }) };
const streamHeaders = { 'content-type': 'application/x-ndjson' };

test('a different sign-in cannot renew an existing Live session', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('{"status":"renew"}\n', { headers: streamHeaders }));
  const signal = new AbortController().signal;
  let current = true;
  const api = { ...liveApi, isCurrent: () => current };
  assert.equal(await readPositions(api, {}, signal, assert.fail), 'renew');
  current = false;
  assert.equal(await readPositions(api, {}, signal, assert.fail), 'disabled');
  assert.equal(fetch.mock.callCount(), 1);
});

test('Live recognizes expired sessions and revoked access without parsing a frame or retrying', async t => {
  const replies = [401, 403];
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('Access denied', { status: replies.shift() }));
  const scene = new AbortController();
  assert.equal(await readPositions(liveApi, {}, scene.signal, assert.fail), 'expired');
  assert.equal(await readPositions(liveApi, {}, scene.signal, assert.fail), 'disabled');
  assert.equal(fetch.mock.callCount(), 2);
});

test('Live expires stalled renewal headers without cancelling the scene or retrying', async t => {
  const tick = streamClock(t);
  const scene = new AbortController();
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    requests.push(signal);
    if (requests.length === 1) return new Response('{"status":"renew"}\n', { headers: streamHeaders });
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  });
  const connect = () => readPositions(liveApi, {}, scene.signal, assert.fail);
  assert.equal(await connect(), 'renew');
  const next = connect();
  tick(12000);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].aborted, false);
  assert.equal(requests[1].aborted, true);
  assert.equal(await next, 'offline');
  assert.equal(scene.signal.aborted, false);
  scene.abort();
  assert.equal(requests[0].aborted, false);
});

test('Live heartbeats extend the deadline, partial data does not', async t => {
  const tick = streamClock(t);
  const scene = new AbortController();
  let source, request, cancelled = false;
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    request = signal;
    return new Response(new ReadableStream({
      start(controller) { source = controller; },
      cancel() { cancelled = true; },
    }), { headers: streamHeaders });
  });
  const heartbeat = Promise.withResolvers();
  const result = readPositions(liveApi, {}, scene.signal, heartbeat.resolve);
  tick(9000);
  const wire = new TextEncoder();
  source.enqueue(wire.encode('{"status":"ok","changes":[],"removed":[]}\n'));
  assert.deepEqual(await heartbeat.promise, { status: 'ok', changes: [], removed: [] });
  tick(10000);
  assert.equal(request.aborted, false);
  source.enqueue(wire.encode('{"status":"ok"'));
  await new Promise(resolve => setImmediate(resolve));
  tick(2000);
  assert.equal(request.aborted, true);
  assert.equal(await result, 'offline');
  assert.equal(cancelled, true);
  assert.equal(scene.signal.aborted, false);
});

test('Live propagates scene cancellation and drops buffered frames immediately', async t => {
  const scene = new AbortController();
  let request;
  const fetch = t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    request = signal;
    return new Response('{"status":"ok"}\n{"status":"ok"}\n', { headers: streamHeaders });
  });
  let frames = 0;
  const status = await readPositions(liveApi, {}, scene.signal, () => {
    frames++;
    scene.abort();
  });
  assert.equal(status, 'offline');
  assert.equal(request.reason, scene.signal.reason);
  assert.equal(frames, 1);
  assert.equal(await readPositions(liveApi, {}, scene.signal, assert.fail), 'offline');
  assert.equal(fetch.mock.callCount(), 1);
});
