/* global globalThis */
import { rasterizeGeometry, rasterizeTerrain } from './terrain-raster.js';

// Decorative pigments are local. A missing texture, an older browser or a
// slow remote connection must never prevent the underlying plan from loading.
async function swatches(url) {
  if (!url || typeof OffscreenCanvas !== 'function' || typeof createImageBitmap !== 'function') {
    return null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1700);
  let image;
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: 'error' });
    if (!response.ok) {
      return null;
    }
    image = await createImageBitmap(await response.blob());
    const { width, height } = image;
    if (width !== height || width < 64 || width > 2048) {
      return null;
    }
    const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, width, height);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    image?.close();
  }
}

const worker = globalThis.self;

async function sourceGeometry(data) {
  const { sourceGeometry: decode } = await import('./terrain-pfs.js');
  return decode(data, () => new Promise(resolve => {
    worker.onmessage = ({ data }) => resolve(data?.zon ? new Uint8Array(data.zon) : null);
    worker.postMessage({ readZon: true });
  }));
}

worker.onmessage = async ({ data }) => {
  try {
    const cached = !data.format || data.format === 'glb';
    const [paint, stone, geometry] = await Promise.all([
      swatches(data.pigments), swatches(data.stone), cached ? null : sourceGeometry(data),
    ]);
    const raster = cached ? rasterizeTerrain(data.bytes, paint, data.name, stone, data.style, data.surveyPaths) :
      geometry && rasterizeGeometry(geometry, paint, data.name, stone, data.style, data.surveyPaths);
    if (!raster) {
      return worker.postMessage(null);
    }
    const transfer = [raster.pixels.buffer, raster.elevations.buffer];
    if (raster.paintedPaths) {
      transfer.push(raster.paintedPaths.buffer);
    }
    worker.postMessage(raster, transfer);
  } catch {
    worker.postMessage(null);
  }
};
