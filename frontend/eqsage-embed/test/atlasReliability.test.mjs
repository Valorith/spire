/* global globalThis */
import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { frameFor, minimapFrame, unproject } from '../src/components/spire/atlas/projection.js';
import { activeZones, worldPins } from '../src/components/spire/atlas/world.js';
import { makeSheet, safePoint, useSheet } from '../src/components/spire/atlas/sheet.js';
import { parseSurvey } from '../src/components/spire/atlas/survey.js';
import { drawPlan, planLabels } from '../src/components/spire/atlas/draw-plan.js';
import { playerMarkers, playerNames } from '../src/components/spire/atlas/player-markers.js';
import { npcMarkers } from '../src/components/spire/atlas/npc-markers.js';
import { rasterizeGeometry } from '../src/components/spire/atlas/terrain-raster.js';
import { terrainElevation } from '../src/components/spire/atlas/terrain.js';

test('worldPins preserves major city flags even when eight or more other zones have live players', () => {
  const cities = ['qeynos', 'freportw', 'gfaydark', 'halas', 'erudnext', 'cabwest', 'thurgadina', 'rivervale', 'neriaka'];
  const dungeons = ['befallen', 'najena', 'unrest', 'kedge', 'sebilis', 'karnor', 'veksar', 'paw', 'runnyeye', 'highkeep'];
  const catalog = [...cities, ...dungeons].map((short_name, i) => ({
    zoneidnumber: 100 + i, version: 0, short_name, long_name: short_name, expansion: 0,
  }));
  const counts = dungeons.map((_, i) => ({ zone: 100 + cities.length + i, version: 0, instance: 0, players: 2 }));
  const pins = worldPins(catalog, activeZones(catalog, counts));
  assert.ok(pins.slice(0, dungeons.length).every(pin => pin.live));
  const majors = pins.filter(pin => pin.major).map(pin => pin.zone.short_name);
  assert.deepEqual(majors, cities.slice(0, 8));
});

test('safePoint rejects empty or whitespace coordinates while keeping valid zeroes', () => {
  assert.equal(safePoint({ safe_x: '', safe_y: '', safe_z: '' }), null);
  assert.equal(safePoint({ safe_x: '  ', safe_y: 12, safe_z: 0 }), null);
  assert.deepEqual(safePoint({ safe_x: '10', safe_y: '-20', safe_z: '' }), { x: 10, y: -20, z: null });
  assert.deepEqual(safePoint({ safe_x: 0, safe_y: 0, safe_z: 0 }), { x: 0, y: 0, z: 0 });
});

test('frameFor and minimapFrame remain finite on zero or degenerate viewport sizes', () => {
  const bounds = { minX: -400, maxX: 400, minY: -300, maxY: 300 };
  const frame = frameFor({ width: 0, height: 0 }, bounds, null, false);
  assert.ok(Number.isFinite(frame.scale) && frame.scale > 0);
  const pt = unproject(frame, { x: 0, y: 0 });
  assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y));
  const mini = minimapFrame({ x: 0, y: 0, z: 10 }, { bounds }, 0);
  assert.ok(Number.isFinite(mini.scale) && mini.scale > 0);
});

test('parseSurvey preserves labels at the end of dense layers and in follow-up layers past the line cap', () => {
  const dense = `${'L 0,0,0,-10,-10,0,0,0,0\n'.repeat(66000)}P -5,-5,2,0,0,0,2,Bottom_Label\n`;
  const overlay = 'P -6,-6,4,0,0,0,2,Layer_One_Label\n';
  const survey = parseSurvey([dense, overlay]);
  assert.equal(survey.lines.length, 65536);
  assert.deepEqual(survey.labels.map(l => l.name), ['Bottom Label', 'Layer One Label']);
});

test('drawPlan keeps grid labels left-aligned across redraws, caches label widths and skips zero-sized frames', () => {
  const alignments = [];
  let measured = 0;
  const state = [];
  const ctx = {
    textAlign: 'start',
    font     : '',
    save() {
      state.push(this.textAlign);
    },
    restore() {
      this.textAlign = state.pop() ?? 'start';
    },
    setTransform() {},
    clearRect() {},
    fillRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    stroke() {},
    fill() {},
    strokeText() {},
    measureText(text) {
      measured++;
      return { width: text.length * 8 };
    },
    fillText(text, x) {
      alignments.push({ text: String(text), x, textAlign: this.textAlign });
    },
  };
  const canvas = { width: 0, height: 0, getContext: () => ctx };
  globalThis.window = { devicePixelRatio: 1 };
  try {
    const zone = { short_name: 'testgrid', long_name: 'Test Grid' };
    const sheet = makeSheet(zone, null, null, [{ x: 0, y: 0, z: 0, name: 'Landmark' }]);
    const frame = frameFor({ width: 960, height: 640 }, sheet.bounds, null, false);
    drawPlan(canvas, frame, sheet, false);
    alignments.length = 0;
    drawPlan(canvas, frame, sheet, false);
    const gridAxisWrites = alignments.filter(entry => entry.x === 16);
    assert.ok(gridAxisWrites.length > 0);
    assert.ok(gridAxisWrites.every(entry => entry.textAlign === 'left'));
    // Second planLabels pass reuses cached label widths without calling measureText again.
    const countBefore = measured;
    planLabels(ctx, frame, sheet);
    assert.equal(measured, countBefore);
    // Zero-size or invalid-scale frames return cleanly without touching the context.
    assert.doesNotThrow(() => drawPlan(canvas, { ...frame, width: 0, scale: 0 }, sheet, false));
  } finally {
    delete globalThis.window;
  }
});

function sheetRoot(t) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = Object.assign(new EventTarget(), { HTMLIFrameElement: class {} });
  globalThis.document = Object.assign(new EventTarget(), { nodeType: 9, hidden: false, baseURI: 'https://example.test/game-editor' });
  const container = Object.assign(new EventTarget(), { nodeType: 1, tagName: 'DIV', ownerDocument: document });
  const root = createRoot(container);
  t.after(async () => {
    await act(async () => root.unmount());
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  return root;
}

test('the terrain worker can decode while the map directory is still pending', async t => {
  const root = sheetRoot(t);
  let resolveMaps;
  const maps = new Promise(resolve => { resolveMaps = resolve; });
  const zone = { short_name: 'northkarana', version: 0 };
  const client = { getDirectoryHandle: name => name === 'maps' ? maps : null };
  const atlas = { current: { geometry: { zone, root: client, geometry: new ArrayBuffer(64) } } };
  const messages = [];
  let worker;
  globalThis.Worker = class {
    constructor() { worker = this; }
    postMessage(data) { messages.push(data); }
    terminate() { this.terminated = true; }
  };
  t.after(() => { delete globalThis.Worker; });
  function Probe() {
    useSheet(atlas, zone, client, true);
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  assert.equal(messages[0]?.format, 'glb');
  assert.ok(messages[0].requestPaths);
  assert.ok(messages[0].pigments.endsWith('terrain.webp'));
  const paths = worker.onmessage({ data: { readPaths: { minX: -100, maxX: 100, minY: -100, maxY: 100 } } });
  assert.equal(messages.length, 1);
  await act(async () => root.render(null));
  assert.ok(worker.terminated);
  resolveMaps(null);
  await paths;
  assert.equal(messages.length, 1, 'a retired worker cannot receive late survey data');
  assert.equal(atlas.current.sheet, null);
});

test('useSheet keeps mapless landmark bounds off origin when safe point is null and updates metadata without re-fetching', async t => {
  const root = sheetRoot(t);
  const zone = { short_name: 'custom_far', version: 0, safe_x: null, safe_y: null, safe_z: null };
  const landmarks = [{ x: 3000, y: 3100, z: 10, name: 'Outpost' }, { x: 3200, y: 3300, z: 10, name: 'Camp' },
    { x: 3400, y: 3000, z: 10, name: 'Tower' }];
  const atlas = {
    current: {
      sheet: {
        key      : JSON.stringify(['custom_far:0', undefined, undefined, undefined]),
        root     : null,
        attempted: true,
        scene    : false,
        data     : makeSheet(zone, null, null, landmarks),
      },
    },
  };
  let latest = null;
  function Probe({ target }) {
    latest = useSheet(atlas, target, null, true);
    return null;
  }
  await act(async () => root.render(createElement(Probe, { target: zone })));
  assert.ok(latest);
  assert.equal(latest.safe, null);
  assert.ok(latest.bounds.minX > 2500, `expected bounds near 3000, got minX=${latest.bounds.minX}`);
  assert.ok(latest.bounds.minY > 2500, `expected bounds near 3000, got minY=${latest.bounds.minY}`);
  await act(async () => root.render(createElement(Probe, { target: { ...zone, safe_x: 3150, safe_y: 3150, safe_z: 12 } })));
  assert.deepEqual(latest.safe, { x: 3150, y: 3150, z: 12 });
});

test('wide diagonal triangles rasterize all interior heights accurately across all edge orientations', () => {
  // Four differently oriented right/oblique triangles spanning > 100 pixels wide
  // to exercise every sign branch of the scanline clipper in drawSurfaces.
  const tris = [
    [[0, 0, 10], [120, 0, 10], [100, 110, 50]],
    [[120, 120, 20], [0, 120, 20], [20, 10, 60]],
    [[0, 60, 15], [120, 0, 35], [120, 120, 55]],
    [[120, 60, 25], [0, 120, 45], [0, 0, 5]],
  ];
  for (const pts of tris) {
    const points = new Float32Array(pts.flatMap(([x, y, z]) => [y, z, x]));
    const g = {
      bounds: { minX: 0, maxX: 120, minY: 0, maxY: 120 },
      x     : 2,
      y     : 0,
      groups: [{ name: 'stone', points, stride: 3, indices: new Uint16Array([0, 1, 2]) }],
    };
    const r = rasterizeGeometry(g, null, 'test');
    assert.ok(r);
    const cx = (pts[0][0] + pts[1][0] + pts[2][0]) / 3;
    const cy = (pts[0][1] + pts[1][1] + pts[2][1]) / 3;
    const cz = (pts[0][2] + pts[1][2] + pts[2][2]) / 3;
    const sampled = terrainElevation(r, cx, cy);
    assert.ok(sampled !== null && Math.abs(sampled - cz) < 0.6, `centroid (${cx},${cy}) got ${sampled}, want ~${cz}`);
  }
});

test('long exit labels fit both edges of a narrow screen even when the paper runs out', () => {
  const ctx = { measureText: () => ({ width: 200 }) };
  const bounds = { minX: -500, maxX: 500, minY: -500, maxY: 500 };
  const size = { width: 320, height: 720 };
  for (const x of [-500, 500]) {
    const frame = frameFor(size, bounds, { x, y: 0, zoom: 1 });
    const [mark] = planLabels(ctx, frame, { bounds, labels: [{ x, y: 0, name: 'to The Plane of Knowledge' }] });
    assert.equal(mark.dotX, 160);
    assert.equal(mark.x, 160);
  }
  const frame = frameFor(size, bounds, { x: 0, y: 0, zoom: 2.5 });
  for (const x of [1, 319]) {
    const label = { ...unproject(frame, { x, y: 360 }), name: 'to The Plane of Knowledge' };
    const [mark] = planLabels(ctx, frame, { bounds, labels: [label] });
    assert.ok(Math.abs(mark.dotX - x) < 0.001);
    assert.ok(mark.x >= 100 && mark.x <= 220);
    assert.ok(mark.rect.left <= x && mark.rect.right >= x);
  }
});

test('exit hit targets and Live markers follow the text above and below the geographic dot', () => {
  const ctx = { measureText: title => ({ width: title.length * 8 }) };
  for (const zoom of [1, 2.5]) {
    const frame = { width: 1200, height: 720, x: 600, y: 360, scale: 1, sign: 1, zoom };
    for (const y of [32, 240]) {
      const label = { x: 600, y, name: 'to West Commonlands' };
      const [mark] = planLabels(ctx, frame, { labels: [label] });
      const { rect } = mark;
      assert.equal(mark.below, y === 32);
      const textY = y + (mark.below ? 13 : -15);
      assert.ok(rect.top < textY && rect.bottom > textY);
      const npc = npcMarkers(frame, [{ x: 600, y: textY }], [rect]).visible[0];
      assert.ok(npc.y < rect.top || npc.y > rect.bottom);
      const names = playerNames([{ id: 1, token: 4, name: 'Mirae', x: 600, y: y + (mark.below ? 48 : 14) }], ctx);
      const [player] = playerMarkers(frame, names, null, [mark]);
      const name = player.label.rect;
      assert.ok(name.top >= rect.bottom || name.bottom <= rect.top || name.right <= rect.left || name.left >= rect.right);
    }
  }
});

test('planLabels nudges edge labels inside parchment bounds while keeping dotX exact and dark dungeons use light label ink', () => {
  const fills = [];
  const strokes = [];
  const arcs = [];
  const ctx = {
    textAlign  : 'start',
    font       : '',
    fillStyle  : '',
    strokeStyle: '',
    lineWidth  : 1,
    lineJoin   : 'miter',
    save() {},
    restore() {},
    setTransform() {},
    translate() {},
    scale() {},
    clearRect() {},
    fillRect() {},
    drawImage() {},
    beginPath() {},
    arc(x, y) {
      arcs.push({ x, y });
    },
    stroke() {},
    fill() {},
    strokeText(text, x) {
      strokes.push({ text, x, strokeStyle: this.strokeStyle });
    },
    fillText(text, x) {
      fills.push({ text, x, fillStyle: this.fillStyle });
    },
    measureText(text) {
      return { width: text.length * 8 };
    },
  };
  const canvas = { width: 0, height: 0, getContext: () => ctx };
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.Path2D = class {
    moveTo() {}
    lineTo() {}
  };
  try {
    // Tall narrow dungeon map in a wide viewport: a label right on the west
    // boundary must nudge inward while keeping its dot at the true map edge.
    const bounds = { minX: -200, maxX: 200, minY: -1000, maxY: 1000 };
    const sheet = makeSheet(
      { short_name: 'befallen', long_name: 'Befallen' },
      { bounds, lines: [{ x1: -200, y1: -1000, z1: 0, x2: 200, y2: 1000, z2: 0 }], labels: [{ x: 200, y: 0, z: 0, name: 'to West Commonlands' }] },
      null,
      [],
      { width: 64, height: 64 },
    );
    const frame = frameFor({ width: 1200, height: 800 }, sheet.bounds, null, false);
    const marks = planLabels(ctx, frame, sheet);
    assert.equal(marks.length, 1);
    assert.ok(marks[0].x > marks[0].dotX, 'west-edge label text should nudge inward from its dot');
    let target;
    drawPlan(canvas, frame, sheet, false, mark => { target = mark; }, marks);
    assert.equal(target, marks[0]);
    assert.equal(arcs[0].x, marks[0].dotX);
    assert.equal(fills[0].fillStyle, '#ffc17e');
    assert.ok(strokes[0].strokeStyle.includes('18,13,9'), 'dark dungeon labels should use dark halo stroke');

    // Outdoor top-edge label flips below its dot so it never collides with the
    // upper burnt deckle border, and side-edge labels stay clear of the outer rim.
    const outBounds = { minX: -500, maxX: 500, minY: -500, maxY: 500 };
    const outSheet = makeSheet(
      { short_name: 'eastwastes', long_name: 'Eastern Wastes', castoutdoor: 1 },
      {
        bounds: outBounds,
        lines : [{ x1: -500, y1: -500, z1: 0, x2: 500, y2: 500, z2: 0 }],
        labels: [
          { x: -180, y: 580, z: 0, name: 'Safe Tree' },
          { x: 500, y: 0, z: 0, name: 'to Great Divide' },
        ],
      },
      null,
      [],
      { width: 64, height: 64 },
    );
    const outFrame = frameFor({ width: 1024, height: 768 }, outSheet.bounds, null, false);
    const outMarks = planLabels(ctx, outFrame, outSheet);
    const topMark = outMarks.find(m => m.title === 'Safe Tree');
    const westMark = outMarks.find(m => m.title === 'to Great Divide');
    assert.ok(topMark && topMark.below === true, 'top-edge outdoor label should flip below its dot');
    assert.ok(westMark && westMark.x > westMark.dotX, 'west-edge outdoor label should nudge inside the deckle border');

    // When terrain.paintedPaths marks road survey segments as painted on the
    // raster, drawPlan skips only those path lines while still stroking walls.
    const strokedPaths = [];
    const origStroke = ctx.stroke;
    globalThis.Path2D = class {
      constructor() {
        this.moves = 0;
      }
      moveTo() {
        this.moves++;
      }
      lineTo() {}
    };
    ctx.stroke = path => {
      if (path) {
        strokedPaths.push(path.moves);
      }
    };
    const roadSheet = makeSheet(
      { short_name: 'northkarana', long_name: 'North Karana', castoutdoor: 1 },
      {
        bounds: outBounds,
        lines : [
          { x1: -200, y1: 0, z1: 0, x2: 200, y2: 0, z2: 0, ink: 'path' },
          { x1: -200, y1: 200, z1: 0, x2: 200, y2: 200, z2: 0, ink: 'wall' },
        ],
        labels: [],
      },
      { bounds: outBounds, width: 64, height: 64, image: { width: 64, height: 64 }, paintedPaths: Uint32Array.from([0]) },
      [],
      { width: 64, height: 64 },
    );
    drawPlan(canvas, outFrame, roadSheet, false);
    assert.deepEqual(strokedPaths, [1], 'only the unpainted wall segment should be stroked');
    ctx.stroke = origStroke;
  } finally {
    delete globalThis.Path2D;
    delete globalThis.window;
  }
});
