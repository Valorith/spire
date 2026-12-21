import { MAX_LAYER_BYTES, parseSurvey } from './survey.js';
import { existingDirectory } from './existing-directory.js';

const PUBLIC_MAPS = '/eq-asset-preview-master/assets/eq-maps/';
const suffixes = ['', '_1', '_2', '_3'];

function mapNames(zone) {
  const names = new Set();
  for (const value of [zone?.map_file_name, zone?.short_name, zone?.file_name]) {
    if (typeof value !== 'string' || value.length > 80) {
      continue;
    }
    const name = value.trim().replace(/\.(?:map|txt|s3d|eqg|glb)$/i, '').toLowerCase();
    if (/^[a-z0-9_-]{1,64}$/.test(name)) {
      names.add(name);
    }
  }
  return [...names];
}

async function readClientFile(maps, name, signal) {
  const handle = await maps.getFileHandle(name);
  signal.throwIfAborted();
  const file = await handle.getFile();
  signal.throwIfAborted();
  if (file.size !== undefined && (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > MAX_LAYER_BYTES)) {
    return null;
  }
  // Native Files expose size. The Spire and preview adapters expose only
  // whole-file reads, so check the byte count before decoding their buffers.
  if (file.arrayBuffer && (file.size === undefined || !file.text)) {
    const bytes = await file.arrayBuffer();
    return !signal.aborted && bytes?.byteLength <= MAX_LAYER_BYTES ? new TextDecoder().decode(bytes) : null;
  }
  return file.text();
}

async function readPublicFile(name, signal) {
  const response = await fetch(`${PUBLIC_MAPS}${name}`, { signal, redirect: 'error' });
  // The preview SPA can serve index.html with a successful status for a miss.
  if (signal.aborted || !response.ok || /html|json/i.test(response.headers?.get('content-type')) ||
      Number(response.headers?.get('content-length')) > MAX_LAYER_BYTES) {
    response.body?.cancel().catch(() => {});
    return null;
  }
  if (!response.body) {
    return response.text();
  }
  // Limit decoded traffic too. Content-Length can be absent or compressed.
  const reader = response.body.getReader();
  const cancel = () => reader.cancel().catch(() => {});
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder();
  let text = '', size = 0;
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) {
        return text + decoder.decode();
      }
      size += value.byteLength;
      if (size > MAX_LAYER_BYTES) {
        cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    return null;
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

// Only probe the four client layers over HTTP. Local directory listings can
// also identify unusually numbered layers and the spelling on case-sensitive
// disks. Do not walk subdirectories or read unrelated files.
async function includeClientFiles(maps, candidates, signal) {
  let seen = 0;
  for await (const entry of maps.values()) {
    if (signal.aborted || ++seen > 4096) {
      break;
    }
    if (entry.kind !== 'file' || !/^[a-z0-9_-]{1,67}\.txt$/i.test(entry.name)) {
      continue;
    }
    const stem = entry.name.slice(0, -4).toLowerCase();
    if (candidates.has(stem)) {
      candidates.get(stem)[0] = entry.name;
    }
    const suffix = /_([1-9]\d?)$/.exec(stem);
    const paths = suffix && candidates.get(stem.slice(0, suffix.index));
    if (paths) {
      paths[suffix[1]] = entry.name;
    }
  }
}

// Each source has one deadline across all aliases. FileSystemHandle methods
// cannot be interrupted, so stop waiting on each missing or stalled layer
// independently. Keep whichever siblings did finish before the deadline.
async function findSurvey(names, root, signal) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const active = controller.signal;
  const stop = () => controller.abort();
  const timer = setTimeout(stop, root ? 2500 : 5000);
  signal?.addEventListener('abort', stop, { once: true });
  const stopped = new Promise(resolve => {
    active.addEventListener('abort', () => resolve(null), { once: true });
  });
  const attempt = async read => {
    try {
      return await Promise.race([read(), stopped]);
    } catch {
      return null;
    }
  };
  try {
    const maps = root && await attempt(() => existingDirectory(root, 'maps', () => !active.aborted));
    if (root && !maps) {
      return null;
    }
    const candidates = new Map(names.map(name => [name, suffixes.map(suffix => `${name}${suffix}.txt`)]));
    if (maps?.values && !active.aborted) {
      await attempt(() => includeClientFiles(maps, candidates, active));
    }
    // Don't mix revisions from different names or packs. Read at most eight
    // files per candidate in batches of four, even for custom directories.
    for (const paths of candidates.values()) {
      if (active.aborted) {
        return null;
      }
      const texts = [];
      const layers = Object.keys(paths).slice(0, 8);
      for (let i = 0; i < layers.length && !active.aborted; i += 4) {
        await Promise.all(layers.slice(i, i + 4).map(async layer => {
          const path = paths[layer];
          texts[layer] = await attempt(() => maps
            ? readClientFile(maps, path, active)
            : readPublicFile(path, active));
        }));
      }
      signal?.throwIfAborted();
      const survey = parseSurvey(texts);
      if (survey) {
        return survey;
      }
    }
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    signal?.throwIfAborted();
  }
}

export async function loadSurvey(zone, rootFileSystemHandle, signal, { publicFallback = true } = {}) {
  signal?.throwIfAborted();
  const names = mapNames(zone);
  if (!names.length) {
    return null;
  }
  if (rootFileSystemHandle) {
    const local = await findSurvey(names, rootFileSystemHandle, signal);
    if (local) {
      return local;
    }
  }
  return publicFallback ? findSurvey(names, null, signal) : null;
}
