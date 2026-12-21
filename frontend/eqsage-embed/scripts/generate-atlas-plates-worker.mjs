import { openAsBlob } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { mapStyle } from '../src/components/spire/atlas/map-style.js';
import { registeredPaths } from '../src/components/spire/atlas/sheet.js';
import { loadSurvey } from '../src/components/spire/atlas/survey-source.js';
import { readZone } from '../src/components/spire/atlas/terrain.js';
import { readTerrainGeometry } from '../src/components/spire/atlas/terrain-glb.js';
import { sourceGeometry } from '../src/components/spire/atlas/terrain-pfs.js';
import { rasterBounds, rasterizeGeometry } from '../src/components/spire/atlas/terrain-raster.js';

const { client, maxDim, paintSwatch, stoneSwatch } = workerData;

const paint = {
  width : paintSwatch.width,
  height: paintSwatch.height,
  data  : new Uint8ClampedArray(paintSwatch.sab),
};
const stone = {
  width : stoneSwatch.width,
  height: stoneSwatch.height,
  data  : new Uint8ClampedArray(stoneSwatch.sab),
};

async function directory(path) {
  const entries = await readdir(path, { withFileTypes: true });
  const files = new Map(entries.filter(e => e.isFile()).map(e => [e.name.toLowerCase(), e.name]));
  const folders = new Map(entries.filter(e => e.isDirectory()).map(e => [e.name.toLowerCase(), e.name]));
  const opened = new Map();
  return {
    async getDirectoryHandle(key) {
      const lower = key.toLowerCase();
      if (!folders.has(lower)) {
        throw new Error('Missing directory');
      }
      if (!opened.has(lower)) {
        opened.set(lower, directory(join(path, folders.get(lower))));
      }
      return opened.get(lower);
    },
    async getFileHandle(key) {
      const file = files.get(key.toLowerCase());
      if (!file) {
        throw new Error('Missing file');
      }
      return { getFile: () => openAsBlob(join(path, file)) };
    },
    *values() {
      for (const name of files.values()) {
        yield { kind: 'file', name };
      }
    },
  };
}

// Area-average downscale using premultiplied alpha so feathered borders stay
// completely free of dark edge fringing.
function downscalePremultiplied(src, srcW, srcH, dstW, dstH) {
  const dst = new Uint8ClampedArray(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = dy * scaleY;
    const sy1 = (dy + 1) * scaleY;
    const iy0 = Math.floor(sy0);
    const iy1 = Math.min(srcH - 1, Math.ceil(sy1) - 1);
    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = dx * scaleX;
      const sx1 = (dx + 1) * scaleX;
      const ix0 = Math.floor(sx0);
      const ix1 = Math.min(srcW - 1, Math.ceil(sx1) - 1);
      let r = 0, g = 0, b = 0, a = 0, wSum = 0;
      for (let sy = iy0; sy <= iy1; sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        if (wy <= 0) continue;
        const row = sy * srcW;
        for (let sx = ix0; sx <= ix1; sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          if (wx <= 0) continue;
          const w = wx * wy;
          const p = (row + sx) * 4;
          const alpha = src[p + 3];
          const aw = w * alpha;
          r += src[p] * aw;
          g += src[p + 1] * aw;
          b += src[p + 2] * aw;
          a += aw;
          wSum += w;
        }
      }
      const out = (dy * dstW + dx) * 4;
      if (a > 0 && wSum > 0) {
        dst[out] = Math.round(r / a);
        dst[out + 1] = Math.round(g / a);
        dst[out + 2] = Math.round(b / a);
        dst[out + 3] = Math.round(a / wSum);
      }
    }
  }
  return dst;
}

const root = await directory(client);

parentPort.on('message', async msg => {
  if (msg.done) {
    parentPort.postMessage({ exiting: true });
    return;
  }
  const { name, zone } = msg;
  try {
    const file = await readZone(root, name, () => true);
    if (!file) {
      parentPort.postMessage({ name, pixels: null });
      return;
    }
    const geometry = file.format === 'glb'
      ? readTerrainGeometry(file.bytes)
      : await sourceGeometry({ ...file, name }, async () => {
        const handle = await root.getFileHandle(`${name}.zon`).catch(() => null);
        const zon = await handle?.getFile();
        return zon?.size && zon.size <= 20 * 1024 * 1024 ? new Uint8Array(await zon.arrayBuffer()) : null;
      });
    if (!geometry) {
      parentPort.postMessage({ name, pixels: null });
      return;
    }
    const style = mapStyle(zone);
    let surveyPaths = null;
    if (!style.dungeon) {
      const survey = await loadSurvey(zone, root, undefined, { publicFallback: false }).catch(() => null);
      if (survey) {
        surveyPaths = registeredPaths(zone, survey, rasterBounds(geometry));
      }
    }
    const raster = rasterizeGeometry(geometry, paint, name, stone, style, surveyPaths);
    if (!raster) {
      parentPort.postMessage({ name, pixels: null });
      return;
    }
    let { width, height, pixels } = raster;
    const longest = Math.max(width, height);
    if (longest > maxDim) {
      const scale = maxDim / longest;
      const dstW = Math.max(1, Math.round(width * scale));
      const dstH = Math.max(1, Math.round(height * scale));
      pixels = downscalePremultiplied(pixels, width, height, dstW, dstH);
      width = dstW;
      height = dstH;
    }
    const out = pixels.buffer.slice(pixels.byteOffset, pixels.byteOffset + pixels.byteLength);
    parentPort.postMessage({
      name,
      width,
      height,
      bounds: raster.bounds,
      deck  : raster.deck,
      pixels: out,
    }, [out]);
  } catch (error) {
    parentPort.postMessage({ name, error: error?.message || String(error) });
  }
});

parentPort.postMessage({ ready: true });
