import { existingDirectory } from './existing-directory.js';
import { mapStyle } from './map-style.js';
import { assetUrl } from '../../../embed-config.js';

const validSize = size => Number.isSafeInteger(size) && size >= 28 && size <= 32 * 1024 * 1024;

function assetName(zone) {
  for (const value of [zone?.file_name, zone?.short_name, zone]) {
    if (typeof value !== 'string' || value.length > 80) {
      continue;
    }
    const name = value.trim().replace(/\.(s3d|eqg|glb)$/i, '').toLowerCase();
    if (/^[a-z0-9_-]{1,64}$/.test(name)) {
      return name;
    }
  }
  return null;
}

const MB = 1024 * 1024;

// The converted zone GLB stores these rooms or decks as separate object
// instances. Read their native archive even on a cache hit. Other zones
// keep the single-GLB fast path and never scan object placements.
const modular = new Set([
  'alkabormare', 'arthicrex', 'bloodmoon', 'breedinggrounds', 'chapterhouse', 'cryptofshade', 'crystallos',
  'dragoncrypt', 'eastsepulcher', 'eviltree', 'freeporteast', 'freeportmilitia',
  'freeporttemple', 'freeportwest', 'guildlobby', 'miragulmare', 'morellcastle',
  'oldkurn', 'rathechamber', 'relic', 'sepulcher', 'shiningcity', 'shipmvm',
  'shipmvp', 'shipmvu', 'shippvu', 'shipuvu', 'silyssar', 'steamfactory',
  'steppes', 'stonehive', 'thulehouse1', 'thulehouse2', 'toskirakk', 'underquarry', 'westsepulcher',
]);
export const usesPlacedFloors = name => modular.has(name);

async function readAsset(dir, filename, active, max, min = 1) {
  if (!active()) {
    return null;
  }
  const handle = await dir.getFileHandle(filename, { create: false }).catch(() => null);
  if (!handle || !active()) {
    return null;
  }
  const file = await handle.getFile();
  const valid = size => Number.isSafeInteger(size) && size >= min && size <= max;
  if (!active()) {
    return null;
  }
  if (file.size !== undefined && !valid(file.size)) {
    throw new Error('Invalid map asset size');
  }
  const bytes = await file.arrayBuffer();
  if (!active() || !valid(bytes?.byteLength)) {
    return null;
  }
  if (ArrayBuffer.isView(bytes)) {
    return bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer :
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }
  return bytes instanceof ArrayBuffer ? bytes : null;
}

async function readArchive(root, name, active, skipEqg) {
  // Match the 3D loader's preference when both formats are installed.
  for (const format of skipEqg ? ['s3d'] : ['eqg', 's3d']) {
    const bytes = await readAsset(root, `${name}.${format}`, active, 48 * MB, 16);
    if (bytes) {
      return { bytes, format };
    }
  }
  return null;
}

export async function readZone(root, name, active, loaded) {
  if (!name || assetName(name) !== name) {
    return null;
  }
  const structures = usesPlacedFloors(name);
  if (structures) {
    const bytes = await readAsset(root, `${name}.eqg`, active, 48 * MB, 16).catch(() => null);
    if (bytes) {
      return { bytes, format: 'eqg', structures };
    }
    if (!active()) {
      return null;
    }
  }
  if (validSize(loaded?.byteLength)) {
    return { format: 'glb', bytes : ArrayBuffer.isView(loaded)
      ? loaded.buffer.slice(loaded.byteOffset, loaded.byteOffset + loaded.byteLength)
      : loaded.slice(0) };
  }
  const cache = await existingDirectory(root, 'eqsage', active).catch(() => null);
  const zones = cache && active() ? await existingDirectory(cache, 'zones', active).catch(() => null) : null;
  const bytes = zones && active() ? await readAsset(zones, `${name}.glb`, active, 32 * MB, 28) : null;
  return bytes ? { bytes, format: 'glb' } : readArchive(root, name, active, structures);
}

// A missing file, unsupported worker or stale request leaves the survey intact.
export async function loadTerrain(zone, rootFileSystemHandle, signal, loaded = null, pathsFor = null) {
  const name = assetName(zone);
  if (!name || !rootFileSystemHandle || signal?.aborted || typeof Worker !== 'function') {
    return null;
  }

  return new Promise(resolve => {
    let worker, finished = false;
    function finish(result) {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      worker?.terminate();
      resolve(result);
    }
    const warnFailure = reason => {
      if (typeof window !== 'undefined' && typeof console !== 'undefined') {
        console.warn(`[AtlasTerrain] ${name}: ${reason}`);
      }
    };
    const stop = () => finish(null);
    const timeout = () => {
      warnFailure('terrain rasterization timed out');
      stop();
    };
    const deadline = performance.now() + 8000;
    let timer = setTimeout(timeout, 8000);
    signal?.addEventListener('abort', stop, { once: true });
    const active = () => !finished;
    readZone(rootFileSystemHandle, name, active, loaded).then(source => {
      if (!source || finished) {
        return stop();
      }
      worker = new Worker(new URL('./terrain-worker.js', import.meta.url), { type: 'module' });
      // A GPU-backed ImageBitmap can become unusable once the worker
      // terminates. Upload the transferred bytes once to a page-owned canvas.
      let externalRequested = false;
      let pathsRequested = false;
      worker.onmessage = async ({ data }) => {
        if (!data || finished) {
          return stop();
        }
        try {
          if (data.readZon && source.format === 'eqg' && !externalRequested) {
            externalRequested = true;
            const zon = await readAsset(rootFileSystemHandle, `${name}.zon`, active, 20 * MB).catch(() => null);
            if (finished) {
              return;
            }
            worker.postMessage({ zon }, zon ? [zon] : []);
            return;
          }
          if (data.readPaths && pathsFor && !pathsRequested) {
            pathsRequested = true;
            // A stalled survey can lose its roads, never the decoded zone.
            // Pause the raster budget while waiting, and limit the survey to
            // the original deadline even if the file provider stalls.
            const remaining = Math.max(0, deadline - performance.now());
            clearTimeout(timer);
            const noRoads = new Promise(resolve => {
              timer = setTimeout(() => resolve(null), remaining);
            });
            let paths = null;
            try {
              paths = await Promise.race([pathsFor(data.readPaths), noRoads]);
            } catch {
              // Optional cartography must not discard a usable terrain map.
            }
            if (finished) return;
            clearTimeout(timer);
            timer = setTimeout(timeout, remaining);
            worker.postMessage({ paths }, paths ? [paths.coords.buffer, paths.indices.buffer] : []);
            return;
          }
          const { pixels, ...terrain } = data;
          const image = document.createElement('canvas');
          image.width = terrain.width;
          image.height = terrain.height;
          image.getContext('2d').putImageData(new ImageData(pixels, image.width, image.height), 0, 0);
          finish({ ...terrain, image });
        } catch (error) {
          warnFailure(error?.message || 'failed to upload terrain image');
          stop();
        }
      };
      worker.onmessageerror = worker.onerror = event => {
        warnFailure(event?.message || 'terrain worker error');
        stop();
      };
      const texture = file => new URL(assetUrl(`static/atlas/${file}.webp`), document.baseURI).href;
      worker.postMessage({
        ...source,
        name,
        style       : mapStyle(zone),
        pigments    : texture('terrain'),
        stone       : texture('stone'),
        requestPaths: !!pathsFor,
      }, [source.bytes]);
    }).catch(stop);
  });
}

// A height hint for the highest floor. Never bridge gaps in a dungeon.
export function terrainElevation(terrain, x, y) {
  if (!terrain?.elevations || !Number.isFinite(x) || !Number.isFinite(y)) {
    return null;
  }
  const { bounds: { minX, maxX, minY, maxY }, width, height, elevations } = terrain;
  if (x < minX || x > maxX || y < minY || y > maxY) {
    return null;
  }
  const col = Math.min(width - 1, Math.floor((maxX - x) * width / (maxX - minX)));
  const row = Math.min(height - 1, Math.floor((maxY - y) * height / (maxY - minY)));
  const z = elevations[row * width + col];
  return Number.isFinite(z) ? z : null;
}
