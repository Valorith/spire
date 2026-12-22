import { assetUrl } from '../../../embed-config.js';

const MANIFEST_TIMEOUT_MS = 5000;
const PLATE_TIMEOUT_MS = 8000;
const MAX_CACHED_PLATES = 12;

let manifestPromise = null;
const plateCache = new Map();

export function bundledAssetNames(zone) {
  const names = [];
  for (const value of [zone?.file_name, zone?.short_name, zone]) {
    if (typeof value !== 'string' || value.length > 80) {
      continue;
    }
    const name = value.trim().replace(/\.(?:s3d|eqg|glb|webp)$/i, '').toLowerCase();
    if (/^[a-z0-9_-]{1,64}$/.test(name) && !names.includes(name)) {
      names.push(name);
    }
  }
  return names;
}

export function resetBundledManifestCache() {
  manifestPromise = null;
  plateCache.clear();
}

function getCachedPlate(name) {
  const hit = plateCache.get(name);
  if (!hit) {
    return null;
  }
  // Refresh LRU order.
  plateCache.delete(name);
  plateCache.set(name, hit);
  return hit;
}

function setCachedPlate(name, plate) {
  if (plateCache.has(name)) {
    plateCache.delete(name);
  }
  plateCache.set(name, plate);
  while (plateCache.size > MAX_CACHED_PLATES) {
    plateCache.delete(plateCache.keys().next().value);
  }
}

export function prewarmBundledManifest() {
  if (typeof fetch !== 'function' || manifestPromise) {
    return;
  }
  void loadBundledManifest().catch(() => null);
}

// The terrain worker allows its pigments a few seconds. Put them in the
// browser cache while the user is still choosing a zone.
let texturesWarmed = false;
export function prewarmTextures(linked) {
  if (!linked || texturesWarmed || typeof fetch !== 'function') {
    return;
  }
  texturesWarmed = true;
  for (const file of ['terrain', 'stone']) {
    fetch(assetUrl(`static/atlas/${file}.webp`), { priority: 'low' })
      .then(response => response.blob())
      .catch(() => { texturesWarmed = false; });
  }
}

export async function loadBundledManifest(signal) {
  signal?.throwIfAborted();
  if (typeof fetch !== 'function') {
    return null;
  }
  if (!manifestPromise) {
    const url = assetUrl('static/atlas/zones/manifest.json');
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), MANIFEST_TIMEOUT_MS) : null;
    manifestPromise = fetch(url, { redirect: 'error', signal: controller?.signal })
      .then(async response => {
        const type = response.headers?.get?.('content-type') || '';
        if (!response.ok || /html/i.test(type)) {
          return null;
        }
        const parsed = await response.json();
        if (!parsed || typeof parsed.zones !== 'object') {
          return null;
        }
        const version = Number.isInteger(parsed.version) && parsed.version > 0 ? parsed.version : 1;
        return { version, zones: parsed.zones };
      })
      .catch(() => null)
      .finally(() => {
        if (timer) {
          clearTimeout(timer);
        }
      })
      .then(manifest => {
        if (!manifest) {
          manifestPromise = null;
        }
        return manifest;
      });
  }
  const manifest = await manifestPromise;
  signal?.throwIfAborted();
  return manifest;
}

function loadImage(url, signal) {
  if (typeof Image !== 'function') {
    return Promise.resolve(null);
  }
  return new Promise(resolve => {
    if (signal?.aborted) {
      resolve(null);
      return;
    }
    let settled = false;
    const image = new Image();
    const done = value => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      image.onload = null;
      image.onerror = null;
      resolve(value);
    };
    const cancel = () => done(null);
    const timer = setTimeout(cancel, PLATE_TIMEOUT_MS);
    signal?.addEventListener('abort', cancel, { once: true });
    image.src = url;
    if (typeof image.decode === 'function') {
      image.decode().then(() => done(image), () => done(null));
    } else {
      image.onload = () => done(image);
      image.onerror = () => done(null);
    }
  });
}

// Load a pre-rendered watercolor terrain plate bundled with Spire so 2D maps
// render immediately at full visual quality even before an EQ client is linked.
export async function loadBundledTerrain(zone, signal) {
  if (signal?.aborted) {
    return null;
  }
  const names = bundledAssetNames(zone);
  if (!names.length) {
    return null;
  }
  for (const name of names) {
    const cached = getCachedPlate(name);
    if (cached) {
      return cached;
    }
  }
  const manifest = await loadBundledManifest(signal).catch(() => null);
  if (!manifest?.zones || signal?.aborted) {
    return null;
  }
  let matched = null;
  let entry = null;
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(manifest.zones, name)) {
      matched = name;
      entry = manifest.zones[name];
      break;
    }
  }
  const b = entry?.b;
  if (!matched || !Array.isArray(b) || b.length !== 4) {
    return null;
  }
  const [minX, maxX, minY, maxY] = b;
  if (![minX, maxX, minY, maxY].every(Number.isFinite) || !(maxX > minX) || !(maxY > minY)) {
    return null;
  }
  const url = `${assetUrl(`static/atlas/zones/${matched}.webp`)}?v=${manifest.version}`;
  const image = await loadImage(url, signal);
  if (!image || signal?.aborted) {
    return null;
  }
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  if (!(width > 0) || !(height > 0)) {
    return null;
  }
  const plate = {
    bounds : { minX, maxX, minY, maxY },
    width,
    height,
    deck   : !!entry.d,
    image,
    bundled: true,
  };
  setCachedPlate(matched, plate);
  return plate;
}
