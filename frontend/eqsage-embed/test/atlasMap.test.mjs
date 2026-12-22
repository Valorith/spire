import assert from 'node:assert/strict';
import test from 'node:test';
import {
  contains, frameFor, labelSpace, minimapFrame, nearestPin, panLimits, pinPosition, project, unproject, worldBounds, zoomTo,
} from '../src/components/spire/atlas/projection.js';
import { activeZones, worldPins, zoneExits, zoneId } from '../src/components/spire/atlas/world.js';
import { compassAngle, editorPosition, landingPose } from '../src/components/spire/atlas/arrival.js';
import { makeSheet, registeredPaths, sheetKey, safePoint, dropHeight, returnPlan } from '../src/components/spire/atlas/sheet.js';
import { isRoofMaterial, liquidInk, mapStyle } from '../src/components/spire/atlas/map-style.js';

const size = { width: 1440, height: 900 };
const map = { minX: -470, maxX: 120, minY: -820, maxY: 160 };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not near ${b}`);

test('returning preserves the current camera or feet and zoom across map cache and metadata changes', () => {
  const zone = { short_name: 'befallen', file_name: 'befallen', version: 2, safe_x: 1, safe_y: 2, safe_z: null };
  assert.deepEqual(safePoint(zone), { x: 1, y: 2, z: null });
  const root = {};
  const data = makeSheet(zone, null, { bounds: map }, []);
  const sheet = { root, key: sheetKey(zone), data };
  const plan = { zone, instance: 12, view: { x: 50, y: 75, zoom: 3 } };
  const edited = { ...zone, safe_z: 4 };
  const position = { x: 26, y: -42, z: 50 };
  const next = returnPlan({ sheet, plan }, edited, root, position);
  assert.deepEqual(next, { zone: edited, instance: 12, position, view: { x: 26, y: -42, zoom: 3 } });
  assert.equal(sheetKey(zone), sheetKey(edited));
  assert.notEqual(sheetKey(zone), sheetKey({ ...zone, map_file_name: 'newmap' }));
  assert.equal(returnPlan({ plan }, zone, root, position).position, position);
  const entrance = { x: map.minX - 8, y: 0 };
  assert.equal(contains(map, entrance), false);
  assert.equal(returnPlan({ plan, sheet }, zone, root, entrance).position, entrance);
  assert.equal(returnPlan({ plan: next, sheet }, zone, root, { x: 7000, y: 0 }).position, undefined);
  assert.equal(returnPlan({ plan: next }, zone, root, { x: NaN, y: 0 }).position, undefined);
  assert.equal(returnPlan({ plan, sheet }, { ...zone, version: 3 }, root, position).instance, undefined);
});

test('survey registration excludes a different revision without treating sparse rooms as a mismatch', () => {
  const zone = { short_name: 'bazaar' };
  const terrain = { bounds: map, elevation: () => 37 };
  const survey = { bounds: { ...map, maxX: 6000 }, labels: [{ x: 25, y: 25, name: 'Inn' }],
    lines : Array.from({ length: 6000 }, (_, i) => ({ x1: i, x2: i + 1, y1: 0, y2: 0, z1: 4, z2: 6 })) };
  // The only road segments fit, but the surrounding map is a different revision.
  for (const line of survey.lines.slice(0, 4)) line.ink = 'path';
  assert.equal(registeredPaths(zone, survey, map), null);
  const sheet = makeSheet(zone, survey, terrain, []);
  assert.equal(sheet.survey, null);
  assert.equal(sheet.bounds, map);
  assert.deepEqual(sheet.labels, []);
  assert.equal(dropHeight(sheet, 15, 0), 37);
  assert.equal(makeSheet(zone, survey, null, []).survey, survey);
  const partial = { ...survey, lines: survey.lines.slice(0, 300) };
  assert.equal(makeSheet(zone, partial, terrain, []).survey, partial);
  assert.deepEqual([...registeredPaths(zone, partial, map).indices], [0, 1, 2, 3]);
  const tiny = { ...partial, bounds: { minX: 1, maxX: 1.01, minY: 0, maxY: 5 } };
  assert.equal(makeSheet(zone, tiny, terrain, []).bounds, map);
});

test('the circular Arena survey does not label or crop the old west passage', () => {
  const zone = { short_name: 'arena' };
  const terrain = { bounds: { minX: -1024, maxX: 1546, minY: -1012, maxY: 988 } };
  const survey = { bounds: { minX: -1107, maxX: 1114, minY: -1101, maxY: 1116 },
    labels: [{ name: 'To Lake Rathetear', x: 15, y: -637 }],
    lines : [{ x1: 0, x2: 47, y1: 0, y2: 47, z1: 19, z2: 19 }] };
  const sheet = makeSheet(zone, survey, terrain, survey.labels);
  assert.equal(sheet.survey, null);
  assert.deepEqual(sheet.labels, []);
  assert.equal(sheet.bounds, terrain.bounds);
  assert.equal(makeSheet(zone, survey, { bounds: survey.bounds }, []).survey, survey);
  assert.equal(makeSheet({ short_name: 'custom' }, survey, terrain, []).survey, survey);
});

test('isolated marks far from the crypt do not pull the starting view away from its rooms', () => {
  const terrain = { bounds: map };
  const line = { x1: 30, x2: 56, y1: 10, y2: 35, z1: 3, z2: 3 };
  const distant = { ...line, x1: -4000, x2: -3996 };
  const survey = { lines: [...Array(200).fill(line), distant], bounds: { ...map, minX: -4000 } };
  const zone = { short_name: 'cryptofshade' };
  assert.equal(makeSheet(zone, survey, terrain, []).bounds, map);
  assert.equal(makeSheet(zone, survey, null, []).bounds, survey.bounds);
  const partial = { ...survey, lines: [...survey.lines, ...Array(50).fill(distant)] };
  assert.equal(makeSheet(zone, partial, terrain, []).bounds, survey.bounds);
});

test('only correct inverted height hints on a layer with clear local evidence', () => {
  const zone = { short_name: 'txevu' };
  const terrain = { bounds: map, width: 800, height: 800, elevation: () => -400 };
  const layer = (layer, count, z) => Array.from({ length: count }, (_, i) => ({
    layer, x1: i, x2: i + 1, y1: -200 * layer, y2: -200 * layer, z1: z, z2: z,
  }));
  const survey = { bounds: map, lines : [
    ...layer(0, 64, 400), ...layer(1, 64, -400), ...layer(2, 5, 400),
    ...layer(3, 30, 400), ...layer(3, 30, -400),
  ] };
  const sheet = makeSheet(zone, survey, terrain, []);
  assert.deepEqual([...sheet.survey.inverted], [0]);
  assert.equal(dropHeight(sheet, 1, 0), -400);
  assert.equal(dropHeight(sheet, 1, -200), -400);
  assert.equal(dropHeight(sheet, 1, -400), 400);
  assert.equal(dropHeight(makeSheet(zone, survey, null, []), 1, 0), 400);
  assert.equal(survey.lines[0].z1, 400);
});

test('volcanic rock, lava masonry and riverbanks do not become liquid surfaces', () => {
  for (const name of ['SLAVA', 'Lava2', 'MAGLAVA01', 'YKLAVACLF02', 'lava_rock_01', 'rock_lava', 'riverbank', 'waterwall',
    'LavaBrick', 'Lavabrickfloor', 'LavaBrickRoof', 'WtrWall1', 'lava_rock_ground01']) {
    assert.equal(liquidInk(name), null, name);
  }
  for (const name of ['lava001', 'magma', 'lava_lake01', 'HLFALL01', 'LFALL01', 'NEWLAV1']) {
    assert.equal(liquidInk(name), 'lava', name);
  }
  for (const name of ['sea_water', 'JPCSEA1', 'Wafl1', 'ICYWAT1', 'GNEWWAT1', 'BWAT1', 'w2anim1', 'WF00S', 'CD_FALLS01']) {
    assert.equal(liquidInk(name), 'water', name);
  }
  for (const name of ['roof', 'TownShingle', 'FPCLING2', '4celinga', 'et_sp_cieling', 'brownrf1']) {
    assert.equal(isRoofMaterial(name), true, name);
  }
  assert.equal(isRoofMaterial('SGRASS'), false);
});

test('mapStyle assigns accurate biome flags across icy, swamp, dark forest, jungle, desert and dungeon zones', () => {
  assert.equal(mapStyle({ short_name: 'cobaltscar' }).ice, true);
  assert.equal(mapStyle({ short_name: 'kael' }).ice, true);
  assert.equal(mapStyle({ short_name: 'skyshrine' }).ice, true);
  assert.equal(mapStyle({ short_name: 'grelleth' }).lava, false);
  assert.equal(mapStyle({ short_name: 'paineel' }).desert, false);
  assert.equal(mapStyle({ short_name: 'overthere' }).desert, false);
  assert.equal(mapStyle({ short_name: 'fieldofbone' }).desert, true);
  assert.equal(mapStyle({ short_name: 'innothule' }).swamp, true);
  assert.equal(mapStyle({ short_name: 'feerrott' }).swamp, true);
  assert.equal(mapStyle({ short_name: 'nektulos' }).darkForest, true);
  assert.equal(mapStyle({ short_name: 'kithicor' }).darkForest, true);
  assert.equal(mapStyle({ short_name: 'emeraldjungle' }).jungle, true);
  for (const name of ['templeveeshan', 'pellucid', 'thedeep', 'ssratemple', 'thulehouse1', 'cazicthule', 'ashengate']) {
    assert.equal(mapStyle({ short_name: name }).dungeon, true, name);
  }
  assert.equal(mapStyle({ short_name: 'unrest' }).dungeon, false);
  assert.equal(mapStyle({ short_name: 'unrest' }).darkForest, true);
  for (const name of ['kedge', 'powater', 'sirens', 'thalassius']) {
    assert.equal(mapStyle({ short_name: name }).underwater, true, name);
  }
  assert.equal(mapStyle({ short_name: 'potorment' }).blood, true);
  assert.equal(mapStyle({ short_name: 'scarlet' }).redDesert, true);
  assert.equal(mapStyle({ short_name: 'mesa' }).redDesert, true);
  assert.equal(mapStyle({ short_name: 'devastation' }).ashen, true);
  assert.equal(mapStyle({ short_name: 'umbral' }).ashen, true);
  for (const name of ['thegrey', 'letalis', 'tenebrous', 'maiden', 'bloodfields', 'kodtaz', 'qvic', 'yxtta', 'nightmareb']) {
    assert.equal(mapStyle({ short_name: name }).ashen, true, name);
  }
  assert.equal(mapStyle({ short_name: 'fearplane' }).darkForest, true);
  assert.equal(mapStyle({ short_name: 'pellucid' }).crystal, true);
  assert.equal(mapStyle({ short_name: 'burningwood' }).lava, true);
  assert.equal(mapStyle({ short_name: 'citymist' }).jungle, true);
  assert.equal(mapStyle({ short_name: 'nedaria' }).forest, true);
  assert.equal(isRoofMaterial('rooc1'), true);
});

test('map exits only link exact destinations in the current catalog', () => {
  const current = { short_name: 'gfaydark', long_name: 'The Greater Faydark' };
  const next = { short_name: 'crushbone', long_name: 'Clan Crushbone' };
  const book = { short_name: 'poknowledge', long_name: 'The Plane of Knowledge' };
  const catalog = [current, next, book, { ...book, version: 1 }, { short_name: 'custom', version: 1 },
    { short_name: 'shippvu', long_name: 'Open Sea' }, { short_name: 'shipmvu', long_name: 'The Open Sea' }];
  const labels = ['to Crushbone', 'to Plane of Knowledge (Click Book)', 'to Greater Faydark', 'to Custom',
    'to Open Sea', 'Crushbone', 'to Crush', 'to https://example.org'].map(name => ({ name }));
  assert.deepEqual([...zoneExits(labels, catalog, current)], [[labels[0], next], [labels[1], book]]);
});

test('world and EQ projections round trip at each zoom, including a moving pinch anchor', () => {
  for (const world of [false, true]) {
    const bounds = world ? worldBounds : map;
    for (const viewport of [size, { width: 390, height: 800 }]) {
      const f = frameFor(viewport, bounds, null, world);
      const point = { x: f.x + 33.25, y: f.y + 20.5 };
      const screen = project(f, point);
      assert.equal(screen.x > f.width / 2, world);
      assert.equal(screen.y > f.height / 2, world);
      const destination = { x: screen.x + 10, y: screen.y - 35 };
      const moved = frameFor(viewport, bounds, zoomTo(f, 2.2, screen, destination), world);
      const restored = unproject(moved, destination);
      near(restored.x, point.x);
      near(restored.y, point.y);
      near(zoomTo(moved, 0.01, destination).zoom, 1);
      near(zoomTo(moved, 1e6, destination).zoom, f.max);
    }
  }
});

test('players outside survey bounds can be centered without rescaling the survey or changing allowed drops', () => {
  const player = { x: 2400, y: -3000 };
  const limits = panLimits(map, [null, { x: NaN, y: 20 }, player]);
  const frame = frameFor(size, map, { ...player, zoom: 2.5 }, false, limits);
  assert.deepEqual(project(frame, player), { x: 720, y: 450 });
  assert.deepEqual(frameFor(size, map, null, false, limits), frameFor(size, map));
  assert.equal(contains(map, player), false);
  assert.equal(contains(map, { x: 120, y: -820 }), true);
  const reserve = labelSpace();
  assert.equal(reserve(30, 30, 20, 20), true);
  assert.equal(reserve(31, 32, 5, 20), false);
  assert.equal(reserve(60, 30, 20, 20), true);
});

test('zoom targets the occupied version, preserves the instance, and separates overlapping versions', () => {
  const base = { zoneidnumber: 54, short_name: 'gfaydark', long_name: 'The Greater Faydark', version: 0, expansion: 0 };
  const catalog = [base, { ...base, version: 2 }, { ...base, zoneidnumber: 901, short_name: 'custom' }];
  const partial = [
    { zone: 54, version: 2, instance: 43, players: 2 },
    { zone: 54, version: 2, instance: 41, players: 1 },
    { zone: 901, version: 0, instance: 0, players: 5 },
    { zone: 999, version: 0, instance: 0, players: 6 },
  ];
  const active = activeZones(catalog, partial);
  assert.deepEqual(active.map(a => [zoneId(a.zone), a.players]), [['901:0', 5], ['54:2', 3]]);
  const single = worldPins(catalog, active);
  assert.equal(single.length, 1);
  assert.equal(single[0].zone.version, 2);
  assert.equal(single[0].live.instance, 43);
  assert.equal(worldPins(catalog, active, [1]).length, 0);
  const both = activeZones(catalog, [...partial,
    { zone: 54, version: 0, instance: 9, players: 1 },
    { zone: 54, version: 0, instance: 0, players: 1 },
  ]);
  const pins = worldPins(catalog, both);
  assert.equal(pins.length, 2);
  assert.equal(pins.find(p => !p.zone.version).live.instance, 0);
  const frame = frameFor(size, worldBounds, { ...pins[0], zoom: 3 }, true);
  for (const pin of pins) {
    const screen = pinPosition(frame, pin);
    assert.equal(nearestPin(pins, frame, screen, 64), pin);
  }
  assert.equal(nearestPin(pins, frame, { x: 40, y: 40 }, 64), null);
});

test('an aerial approach shows the dungeon inside the dial without moving the camera marker', () => {
  const bounds = { minX: -250, maxX: 235, minY: -1000, maxY: -65 };
  const sheet = { bounds, safe: { z: 0 } };
  const camera = { x: 426, y: 111, z: 298 };
  const aerial = minimapFrame(camera, sheet, 160);
  assert.deepEqual(project(aerial, camera), { x: 80, y: 80 });
  const room = project(aerial, { x: -35, y: -458 });
  assert.ok(Math.hypot(room.x - 80, room.y - 80) < 80);
  const high = minimapFrame({ ...camera, z: 10000 }, sheet, 160);
  const corner = project(high, { x: bounds.minX, y: bounds.minY });
  near(Math.hypot(corner.x - 80, corner.y - 80), 80);
  const ground = minimapFrame({ x: 0, y: -90, z: 5 }, sheet, 160);
  const mountain = { ...sheet, terrain: { elevation: () => 450 } };
  near(minimapFrame({ x: 0, y: -90, z: 455 }, mountain, 160).scale, ground.scale);
  assert.ok(ground.scale > aerial.scale);
});

test('the minimap frames a bundled plate that has no elevation samples', () => {
  const bounds = { minX: -500, maxX: 500, minY: -500, maxY: 500 };
  const sheet = { bounds, safe: { x: 0, y: 0, z: 12 }, terrain: { bounds, bundled: true, image: {} } };
  const frame = minimapFrame({ x: 10, y: 20, z: 17 }, sheet, 160);
  assert.equal(frame.scale, minimapFrame({ x: 10, y: 20, z: 17 }, { ...sheet, terrain: null }, 160).scale);
  assert.ok(Object.values(frame).every(Number.isFinite));
});

test('the minimap reads EQ coordinates from the editor camera or the Play character’s feet', () => {
  const camera = { position: { x: 21, y: 3, z: 12 } };
  const play = { player: { feet: { x: 5, y: 6, z: 7 } } };
  assert.deepEqual(editorPosition({ camera }), { x: 12, y: 21, z: 3 });
  assert.deepEqual(editorPosition({ camera, play }), { x: 7, y: 5, z: 6 });
  assert.equal(editorPosition({}), null);
  near(compassAngle({ x: 1, z: 0 }), 0);
  near(compassAngle({ x: 0, z: -1 }), Math.PI / 2);
  near(compassAngle({ x: 0, z: 1 }), -Math.PI / 2);
});

function column(floors) {
  return {
    getSurfaceMeshes  : () => floors,
    surfaceCandidates : (_ray, items) => items,
    pickVisibleSurface: ({ origin }) => {
      const floor = floors.find(f => f.y <= origin.y);
      return floor && { pickedPoint: floor, getNormal: () => ({ y: floor.normal ?? 1 }) };
    },
    surfaceIntersections: ({ origin }) => {
      const floor = floors.find(f => f.y === origin.y - 0.12 || Math.abs(f.y - origin.y + 0.12) < 1e-5);
      return floor?.clearance ? [{ hit: true, distance: floor.clearance }] : [];
    },
  };
}

test('mannequin drops preserve X/Y and choose a walkable storey with headroom near the survey elevation', () => {
  const point = { x: 12, y: -80, z: 1 };
  const zone = column([{ y: 16 }, { y: 4, normal: 0.2 }, { y: 0, clearance: 3.8 }, { y: -10 }]);
  const { eye, feet } = landingPose(zone, point);
  assert.deepEqual(feet.asArray(), [-80, 0, 12]);
  near(eye.x, -80);
  near(eye.y, 2.66);
  near(eye.z, 12);
  for (const [z, floor] of [[15, 16], [-10, -10]]) {
    const landing = landingPose(zone, { ...point, z });
    near(landing.feet.y, floor);
    near(landing.eye.y, floor + 4.8);
  }
  assert.equal(landingPose(column([{ y: 0, clearance: 2 }]), point), null);
  assert.equal(landingPose(column([]), point), null);
  assert.equal(landingPose(zone, { ...point, y: Infinity }), null);
  assert.equal(landingPose(zone, { ...point, x: 65536 }), null);
});
