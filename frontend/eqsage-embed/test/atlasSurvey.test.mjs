/* global globalThis */
import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_LAYER_BYTES, nearestElevation, parseSurvey } from '../src/components/spire/atlas/survey.js';
import { loadSurvey } from '../src/components/spire/atlas/survey-source.js';

const base = 'L 0,10,4, -100,-20,14, 255,0,0';
const point = 'P -10, 5, 8, 127, 64, 0, 2, Bank,_North_Wing';
const prefix = '/eq-asset-preview-master/assets/eq-maps/';
const missing = () => new Response(null, { status: 404 });

function client(files, requests = []) {
  return {
    async getDirectoryHandle(dir, options) {
      assert.equal(dir, 'maps');
      assert.ok(!options?.create);
      return {
        async getFileHandle(name, opts) {
          assert.ok(!opts?.create);
          requests.push(name);
          if (!Object.hasOwn(files, name)) {
            throw new DOMException(name, 'NotFoundError');
          }
          return { getFile: async () => files[name] };
        },
      };
    },
  };
}

test('map coordinates negate X and Y only and preserve full labels and both elevations', () => {
  assert.deepEqual(parseSurvey([`\uFEFF ${base}\r\n`, null, point, 'l -3.5 +2.25 .75 -8 0 -5 0 0 0']), {
    lines: [
      { x1: 0, y1: -10, z1: 4, x2: 100, y2: 20, z2: 14, layer: 0, ink: 'feature' },
      { x1: 3.5, y1: -2.25, z1: 0.75, x2: 8, y2: 0, z2: -5, layer: 3, ink: 'wall' },
    ],
    labels: [{ x: 10, y: -5, z: 8, name: 'Bank, North Wing', layer: 2 }],
    bounds: { minX: 0, maxX: 100, minY: -10, maxY: 20 },
  });
});

test('malformed rows never become zero coordinates or change the frame', () => {
  const invalid = [
    '# notes', 'offset -12345, 345678', 'L 1,,3,4,5,6', 'L 2,3,4', 'L 1,2,3,1,2,3',
    'L 2, 3, 4, 5, 6, 7px', 'L 0x20, 4, 5, 6, 8, 0', 'L 0,0,0,999999,10,10',
    'L NaN,1,2,3,4,5', 'L 1,2,3,4,5,Infinity', 'P 1,2,3,4,5,6,7,',
    'P 0,0,1e900,0,0,0,2, Bad', `P 0,1,2,3,4,5,6, ${'x'.repeat(2000)}`,
  ];
  assert.deepEqual(parseSurvey([[...invalid, base].join('\r')]), parseSurvey([base]));
  assert.equal(parseSurvey([point, null, invalid.join('\n')]), null);
  assert.equal(parseSurvey(['<html>no map</html>']), null);
});

test('far legend strokes and credits stay out of the frame without hiding valid layer data', () => {
  const mixed = [
    'L 9000,9200,0,9000,9260,0', 'L -5,1,16,-10,2,17',
    'P 0,0,0,0,0,0,2,Revised_Map:_Somebody', 'P 5,2,0,0,0,0,2,http://example.invalid',
    'P 9200,9300,0,0,0,0,2,Some_Legend_NPC', point,
  ].join('\n');
  const survey = parseSurvey([base, null, mixed]);
  assert.deepEqual(survey.bounds, parseSurvey([base]).bounds);
  assert.deepEqual(survey.labels.map(p => p.name), ['Bank, North Wing']);
  assert.deepEqual(survey.lines.map(line => line.layer), [0, 2]);
});

test('a stock compass can be reversed, mixed with real segments or the only file', () => {
  const strokes = [
    'L 1000,0,0,1000,-50,0',
    ...Array(51).fill('L 50,20,0,20,50,0'),
    'L 637.3,-90,0,637.3,-20,0',
  ];
  assert.equal(parseSurvey([null, null, strokes.join('\n')]), null);
  const mixed = [...strokes.reverse(), 'L -2,3,41,-4,9,42'].join('\n');
  assert.deepEqual(parseSurvey([base, null, mixed]).lines.map(l => l.z1), [4, 41]);
  assert.deepEqual(parseSurvey([null, null, mixed]).lines.map(l => l.z1), [41]);
  const withKey = [
    ...strokes.reverse(), 'L 1000,1200,0,1000,1260,0', 'L 1040,1260,0,1000,1260,0',
    'L 1180,2850,0,1150,2850,0', 'P 0,1200,0,0,0,0,2,Original_Map:_Author',
    'P 0,1400,0,0,0,0,2,An_NPC', 'P 0,1410,20,0,0,0,2,Real_NPC', 'L 10,5,0,20,6,0',
  ];
  const overlap = parseSurvey(['L 0,0,1,3000,3000,2', null, withKey.join('\n')]);
  assert.equal(overlap.lines.length, 2);
  assert.deepEqual(overlap.labels.map(p => p.name), ['Real NPC']);
});

test('the nearest XY segment gives a clamped slope hint and preferred Z breaks floor ties', () => {
  const survey = parseSurvey(['L 0,0,10,-20,0,30', null, 'L 0,0,-40,-20,0,-40']);
  assert.equal(nearestElevation(survey, 5, 2), 15);
  assert.equal(nearestElevation(survey, 5, 2, -38), -40);
  assert.equal(nearestElevation(survey, 5, 2, 12), 15);
  assert.equal(nearestElevation(survey, -1, 0), 10);
  assert.equal(nearestElevation(survey, 22, -1), 30);
  assert.equal(nearestElevation(survey, 5000, 5000), null);
  assert.equal(nearestElevation(survey, NaN, 0), null);
  assert.equal(nearestElevation(null, 0, 0), null);
});

test('native Files and bridge buffers can supply a complete map without a public request', async t => {
  const requests = [];
  const fetch = t.mock.method(globalThis, 'fetch', missing);
  const root = client({
    'shared.txt'  : new Blob([base]),
    'shared_1.txt': { arrayBuffer: async () => new TextEncoder().encode(point) },
    'shared_3.txt': new Blob(['L -10,2,-24,-20,8,-23']),
  }, requests);
  const survey = await loadSurvey({ map_file_name: ' Shared.map ', short_name: 'copy', file_name: 'old.s3d' }, root);
  assert.deepEqual(survey.lines.map(l => l.layer), [0, 3]);
  assert.equal(survey.labels[0].name, 'Bank, North Wing');
  assert.deepEqual(requests, ['shared.txt', 'shared_1.txt', 'shared_2.txt', 'shared_3.txt']);
  assert.equal(fetch.mock.callCount(), 0);
});

test('client directory discovery keeps case and sparse suffixes, bounded to eight reads', async t => {
  const requests = [];
  const fetch = t.mock.method(globalThis, 'fetch', missing);
  const files = { 'Plan.TXT': new Blob([base]), 'Plan_12.txt': new Blob([point]) };
  for (let i = 20; i < 36; i++) {
    files[`plan_${i}.txt`] = new Blob([base]);
  }
  const maps = await client(files, requests).getDirectoryHandle('maps');
  maps.values = async function* () {
    yield { kind: 'directory', name: 'plan_4.txt' };
    for (const name of Object.keys(files)) {
      yield { kind: 'file', name };
    }
  };
  const survey = await loadSurvey({ short_name: 'plan' }, { getDirectoryHandle: async () => maps });
  assert.deepEqual(survey.lines.map(l => l.layer), [0, 20, 21, 22]);
  assert.equal(survey.labels[0].layer, 12);
  assert.equal(requests.length, 8);
  assert.equal(fetch.mock.callCount(), 0);
});

test('fallback uses unique safe same-origin names in map, zone, geometry order', async t => {
  const urls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(url);
    if (url === `${prefix}copy.txt`) {
      return new Response(base, { headers: { 'Content-Type': 'text/html' } });
    }
    if (url === `${prefix}room_2.txt`) {
      return new Response(base);
    }
    return missing();
  });
  const root = { getDirectoryHandle: async () => Promise.reject(new Error('unlinked')) };
  const zone = { map_file_name: 'classic.TXT', short_name: 'copy', file_name: 'Room.EQG' };
  assert.equal((await loadSurvey(zone, root)).lines[0].layer, 2);
  assert.deepEqual(urls, ['classic', 'copy', 'room'].flatMap(n => ['', '_1', '_2', '_3'].map(s => `${prefix}${n}${s}.txt`)));
  urls.length = 0;
  assert.equal(await loadSurvey({ map_file_name: '../bad', short_name: 'a%2fb', file_name: 'bad\\root.eqg' }), null);
  assert.equal(urls.length, 0);
  assert.equal(await loadSurvey({ map_file_name: 'missing', short_name: 'MISSING', file_name: 'missing.glb' }), null);
  assert.equal(urls.length, 4);
});

test('oversized layers are skipped before decoding, even with no HTTP length or an incorrect length', async t => {
  const text = t.mock.fn(async () => base);
  const root = client({ 'huge.txt': { size: MAX_LAYER_BYTES + 1, text } });
  let cancelled = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('huge.txt')) {
      return new Response(base, { headers: { 'Content-Length': String(MAX_LAYER_BYTES + 1) } });
    }
    if (url.endsWith('_1.txt')) {
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`${base}\n`));
          controller.enqueue(new Uint8Array(MAX_LAYER_BYTES));
        },
        cancel() {
          cancelled++;
        },
      }));
    }
    if (url.endsWith('_3.txt')) {
      return new Response(base);
    }
    return missing();
  });
  const survey = await loadSurvey({ short_name: 'huge' }, root);
  assert.equal(text.mock.callCount(), 0);
  assert.equal(cancelled, 1);
  assert.deepEqual(survey.lines.map(l => l.layer), [3]);
});

test('huge records and dense hand-written files have bounded output', () => {
  const huge = `${base}\n${'x'.repeat(MAX_LAYER_BYTES)}`;
  const survey = parseSurvey([huge, 'L 0,0,0,1,1,1\n'.repeat(70000)]);
  assert.equal(survey.lines.length, 65536);
  assert.equal(survey.lines[0].layer, 1);
  assert.equal(parseSurvey([base, `${point}\n`.repeat(5000)]).labels.length, 4096);
});

test('a stalled optional layer cannot erase already loaded geometry or trigger public fetches', async t => {
  let expire;
  t.mock.method(globalThis, 'setTimeout', fn => {
    expire = fn;
  });
  const fetch = t.mock.method(globalThis, 'fetch', missing);
  const root = client({ 'ready.txt': new Blob([base]), 'ready_3.txt': { text: () => new Promise(() => {}) } });
  const pending = loadSurvey({ short_name: 'ready' }, root);
  await new Promise(resolve => setImmediate(resolve));
  expire();
  assert.deepEqual(await pending, parseSurvey([base]));
  assert.equal(fetch.mock.callCount(), 0);
});

test('abort leaves a pending client operation immediately and never falls back', async t => {
  const controller = new AbortController();
  const fetch = t.mock.method(globalThis, 'fetch', missing);
  let release;
  const root = { getDirectoryHandle: () => new Promise(resolve => {
    release = resolve;
  }) };
  const pending = loadSurvey({ short_name: 'copy' }, root, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  release(null);
  await assert.rejects(loadSurvey({ short_name: 'copy' }, null, controller.signal), { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 0);
});

test('abort stops in-flight HTTP reads without requesting the next alias', async t => {
  const controller = new AbortController();
  const signals = [];
  t.mock.method(globalThis, 'fetch', (_url, { signal }) => {
    signals.push(signal);
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  });
  const pending = loadSurvey({ short_name: 'copy', file_name: 'other' }, null, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(signals.length, 4);
  assert.ok(signals.every(signal => signal.aborted));
});
