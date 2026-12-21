/* global globalThis */
import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import {
  bundledAssetNames,
  loadBundledTerrain,
  resetBundledManifestCache,
} from '../src/components/spire/atlas/bundled-terrain.js';
import { useSheet } from '../src/components/spire/atlas/sheet.js';

function sheetRoot(t) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = Object.assign(new EventTarget(), {
    HTMLIFrameElement: class {},
  });
  globalThis.document = Object.assign(new EventTarget(), {
    nodeType: 9,
    hidden  : false,
    baseURI : 'https://example.test/game-editor',
  });
  const container = Object.assign(new EventTarget(), {
    nodeType     : 1,
    tagName      : 'DIV',
    ownerDocument: globalThis.document,
  });
  const root = createRoot(container);
  t.after(async () => {
    await act(async () => root.unmount());
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  return root;
}

test('bundledAssetNames prefers file_name then short_name and rejects unsafe values', () => {
  assert.deepEqual(bundledAssetNames({ file_name: 'arena2.s3d', short_name: 'arena' }), ['arena2', 'arena']);
  assert.deepEqual(bundledAssetNames({ file_name: 'gfaydark', short_name: 'gfaydark' }), ['gfaydark']);
  assert.deepEqual(bundledAssetNames({ file_name: '../bad', short_name: 'qeynos' }), ['qeynos']);
  assert.deepEqual(bundledAssetNames({ short_name: '../bad' }), []);
});

test('loadBundledTerrain fetches manifest once, loads matching webp plate, and ignores invalid entries', async t => {
  resetBundledManifestCache();
  let manifestFetches = 0;
  const loadedUrls = [];
  const origFetch = globalThis.fetch;
  const origImage = globalThis.Image;
  globalThis.fetch = async url => {
    if (String(url).endsWith('/static/atlas/zones/manifest.json')) {
      manifestFetches++;
      return {
        ok     : true,
        headers: { get: () => 'application/json' },
        json   : async () => ({
          version: 1,
          zones  : {
            emeraldjungle: { b: [-3500, 6200, -4140, 4560] },
            shipmvp      : { b: [-120, 120, -240, 240], d: 1 },
            broken       : { b: [100, 50, 0, 10] },
          },
        }),
      };
    }
    return { ok: false, headers: { get: () => 'text/html' } };
  };
  globalThis.Image = class {
    constructor() {
      this.naturalWidth = 1024;
      this.naturalHeight = 918;
    }
    set src(value) {
      this._src = value;
      if (value) loadedUrls.push(value);
    }
    get src() {
      return this._src;
    }
    async decode() {
      if (this._src.includes('missing')) throw new Error('404');
    }
  };
  t.after(() => {
    resetBundledManifestCache();
    globalThis.fetch = origFetch;
    globalThis.Image = origImage;
  });

  const ej = await loadBundledTerrain({ short_name: 'emeraldjungle' });
  assert.ok(ej);
  assert.equal(ej.bundled, true);
  assert.equal(ej.deck, false);
  assert.equal(ej.width, 1024);
  assert.equal(ej.height, 918);
  assert.deepEqual(ej.bounds, { minX: -3500, maxX: 6200, minY: -4140, maxY: 4560 });
  assert.ok(loadedUrls[0].endsWith('/static/atlas/zones/emeraldjungle.webp?v=1'));

  // Repeat request hits LRU cache with zero additional image decodes.
  const ejAgain = await loadBundledTerrain({ short_name: 'emeraldjungle' });
  assert.equal(ejAgain, ej);
  assert.equal(loadedUrls.length, 1);

  const ship = await loadBundledTerrain({ short_name: 'shipmvp' });
  assert.ok(ship);
  assert.equal(ship.deck, true);

  assert.equal(await loadBundledTerrain({ short_name: 'broken' }), null);
  assert.equal(await loadBundledTerrain({ short_name: 'unknown_zone' }), null);
  assert.equal(manifestFetches, 1, 'manifest should be fetched and cached once');
  assert.equal(loadedUrls.length, 2);
});

test('loadBundledTerrain recovers after transient manifest failure and never sets empty image src on abort', async t => {
  resetBundledManifestCache();
  let attempt = 0;
  const srcWrites = [];
  const origFetch = globalThis.fetch;
  const origImage = globalThis.Image;
  globalThis.fetch = async url => {
    if (String(url).endsWith('/static/atlas/zones/manifest.json')) {
      attempt++;
      if (attempt === 1) {
        throw new Error('offline');
      }
      return {
        ok     : true,
        headers: { get: () => 'application/json' },
        json   : async () => ({
          version: 2,
          zones  : { gfaydark: { b: [-2693, 2766, -2803, 2717] } },
        }),
      };
    }
    return { ok: false, headers: { get: () => 'text/html' } };
  };
  let releaseDecode;
  globalThis.Image = class {
    constructor() {
      this.naturalWidth = 1024;
      this.naturalHeight = 1024;
    }
    set src(value) {
      this._src = value;
      srcWrites.push(value);
    }
    get src() {
      return this._src;
    }
    decode() {
      return new Promise(resolve => { releaseDecode = resolve; });
    }
  };
  t.after(() => {
    resetBundledManifestCache();
    globalThis.fetch = origFetch;
    globalThis.Image = origImage;
  });

  // First failure must not poison future calls.
  assert.equal(await loadBundledTerrain({ short_name: 'gfaydark' }), null);
  assert.equal(attempt, 1);

  // Aborting an in-flight plate must not write empty string to image.src.
  const abort = new AbortController();
  const pending = loadBundledTerrain({ short_name: 'gfaydark' }, abort.signal);
  await new Promise(resolve => setTimeout(resolve, 10));
  abort.abort();
  assert.equal(await pending, null);
  assert.ok(!srcWrites.includes(''), 'aborting must not assign empty image.src');
  releaseDecode?.();

  // Subsequent call recovers and decodes with manifest version.
  const recovered = loadBundledTerrain({ short_name: 'gfaydark' });
  await new Promise(resolve => setTimeout(resolve, 10));
  releaseDecode?.();
  const plate = await recovered;
  assert.ok(plate);
  assert.ok(srcWrites.at(-1).endsWith('/static/atlas/zones/gfaydark.webp?v=2'));
});

test('useSheet progressively shows bundled terrain immediately while local terrain decodes, then upgrades in place', async t => {
  resetBundledManifestCache();
  const origFetch = globalThis.fetch;
  const origImage = globalThis.Image;
  const origWorker = globalThis.Worker;
  const origCreateElement = globalThis.document?.createElement;
  globalThis.fetch = async url => {
    if (String(url).endsWith('/static/atlas/zones/manifest.json')) {
      return {
        ok     : true,
        headers: { get: () => 'application/json' },
        json   : async () => ({
          version: 1,
          zones  : { emeraldjungle: { b: [-3500, 6214, -4141, 4559] } },
        }),
      };
    }
    return { ok: false, headers: { get: () => 'text/html' }, body: { cancel: async () => {} } };
  };
  globalThis.Image = class {
    constructor() {
      this.naturalWidth = 1024;
      this.naturalHeight = 918;
    }
    async decode() {}
  };
  let worker;
  globalThis.Worker = class {
    constructor() { worker = this; }
    postMessage() {}
    terminate() { this.terminated = true; }
  };
  const origImageData = globalThis.ImageData;
  globalThis.ImageData = class {
    constructor(data, width, height) {
      this.data = data;
      this.width = width;
      this.height = height;
    }
  };
  t.after(() => {
    resetBundledManifestCache();
    globalThis.fetch = origFetch;
    globalThis.Image = origImage;
    globalThis.Worker = origWorker;
    globalThis.ImageData = origImageData;
    if (globalThis.document && origCreateElement) {
      globalThis.document.createElement = origCreateElement;
    }
  });
  const reactRoot = sheetRoot(t);
  globalThis.document.createElement = () => ({
    width : 0,
    height: 0,
    getContext: () => ({ putImageData() {} }),
  });

  const zone = { short_name: 'emeraldjungle', version: 0 };
  const client = {
    getDirectoryHandle: async () => { throw new Error('missing'); },
    getFileHandle     : async () => { throw new Error('missing'); },
  };
  const atlas = { current: { geometry: { zone, root: client, geometry: new ArrayBuffer(64) } } };
  const snapshots = [];
  function Probe() {
    const sheet = useSheet(atlas, zone, client, true);
    if (sheet) snapshots.push(sheet);
    return null;
  }
  await act(async () => reactRoot.render(createElement(Probe)));
  await act(async () => new Promise(resolve => setTimeout(resolve, 25)));

  // Bundled plate must already be visible before the local terrain worker finishes!
  assert.ok(snapshots.length >= 1, 'bundled terrain should publish before worker finishes');
  assert.equal(snapshots.at(-1).terrain.bundled, true);
  assert.ok(worker, 'local terrain worker should still be running in background');

  // Now complete the local worker and verify seamless in-place upgrade.
  await act(async () => {
    await worker.onmessage({
      data: {
        width     : 4,
        height    : 4,
        bounds    : { minX: -3500, maxX: 6214, minY: -4141, maxY: 4559 },
        pixels    : new Uint8ClampedArray(64),
        elevations: new Float32Array(16).fill(42),
      },
    });
    await new Promise(resolve => setTimeout(resolve, 20));
  });
  const finalSheet = snapshots.at(-1);
  assert.ok(finalSheet.terrain);
  assert.equal(finalSheet.terrain.bundled, undefined, 'local terrain should replace bundled plate');
  assert.equal(finalSheet.terrain.elevation(0, 0), 42);
  assert.equal(atlas.current.sheet.attempted, true);
});

test('useSheet loads bundled terrain plate automatically when no EQ client directory is linked', async t => {
  resetBundledManifestCache();
  const origFetch = globalThis.fetch;
  const origImage = globalThis.Image;
  globalThis.fetch = async url => {
    const target = String(url);
    if (target.endsWith('/static/atlas/zones/manifest.json')) {
      return {
        ok     : true,
        headers: { get: () => 'application/json' },
        json   : async () => ({
          version: 1,
          zones  : {
            lakeofillomen: { b: [-7650, 5026, -4154, 7222] },
          },
        }),
      };
    }
    return { ok: false, headers: { get: () => 'text/html' }, body: { cancel: async () => {} } };
  };
  globalThis.Image = class {
    constructor() {
      this.naturalWidth = 1024;
      this.naturalHeight = 920;
    }
    async decode() {}
  };
  t.after(() => {
    resetBundledManifestCache();
    globalThis.fetch = origFetch;
    globalThis.Image = origImage;
  });
  const reactRoot = sheetRoot(t);

  const atlas = { current: {} };
  const zone = { short_name: 'lakeofillomen', version: 0 };
  let latest = null;
  function Probe() {
    latest = useSheet(atlas, zone, null, true);
    return null;
  }
  await act(async () => reactRoot.render(createElement(Probe)));
  await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
  assert.ok(latest, 'sheet should resolve without a linked EQ client');
  assert.ok(latest.terrain, 'bundled terrain plate should populate sheet.terrain when root is null');
  assert.equal(latest.terrain.bundled, true);
  assert.deepEqual(latest.bounds, { minX: -7650, maxX: 5026, minY: -4154, maxY: 7222 });
});

test('useSheet falls back to bundled terrain plate when linked EQ client is missing that zone file', async t => {
  resetBundledManifestCache();
  const origFetch = globalThis.fetch;
  const origImage = globalThis.Image;
  globalThis.fetch = async url => {
    const target = String(url);
    if (target.endsWith('/static/atlas/zones/manifest.json')) {
      return {
        ok     : true,
        headers: { get: () => 'application/json' },
        json   : async () => ({
          version: 1,
          zones  : {
            emeraldjungle: { b: [-3500, 6214, -4141, 4559] },
          },
        }),
      };
    }
    return { ok: false, headers: { get: () => 'text/html' }, body: { cancel: async () => {} } };
  };
  globalThis.Image = class {
    constructor() {
      this.naturalWidth = 1024;
      this.naturalHeight = 918;
    }
    async decode() {}
  };
  t.after(() => {
    resetBundledManifestCache();
    globalThis.fetch = origFetch;
    globalThis.Image = origImage;
  });
  const reactRoot = sheetRoot(t);

  const emptyClient = {
    getDirectoryHandle: async () => { throw new Error('missing'); },
    getFileHandle     : async () => { throw new Error('missing'); },
  };
  const atlas = { current: {} };
  const zone = { short_name: 'emeraldjungle', version: 0 };
  let latest = null;
  function Probe() {
    latest = useSheet(atlas, zone, emptyClient, true);
    return null;
  }
  await act(async () => reactRoot.render(createElement(Probe)));
  await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
  assert.ok(latest?.terrain);
  assert.equal(latest.terrain.bundled, true);
  assert.deepEqual(latest.bounds, { minX: -3500, maxX: 6214, minY: -4141, maxY: 4559 });
});
