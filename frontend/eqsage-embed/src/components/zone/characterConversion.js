import { processImageBatches } from '../../util/image/image-batches.js';

// Shared donor groups for worker affinity so each donor WLD stays warm on one
// worker instead of being parsed independently across the pool.
const donorAffinity = {
  hum: 'elm', bam: 'elm', erm: 'elm', him: 'elm', dam: 'elm', ham: 'elm', brm: 'elm', kem: 'elm',
  huf: 'elf', baf: 'elf', erf: 'elf', hif: 'elf', daf: 'elf', haf: 'elf', brf: 'elf', kef: 'elf',
  trm: 'ogf', trf: 'ogf', ogm: 'ogf',
  hom: 'dwm', gnm: 'dwm',
  hof: 'dwf', gnf: 'dwf',
  frf: 'frm', ikf: 'ikm',
};

// Bounded pool of character archive workers per client directory.
// Releasing a client terminates every worker and cancels all queued jobs.
let pool;
const unsupported = new WeakSet();
const startupTimeout = 10000;
const conversionTimeout = 90000;
const idleTimeout = 15000;

// Use the editor's CPU budget. It can be lower than the core count exposed
// to a worker. Some browsers omit deviceMemory even on powerful machines.
export function useTextureWorker(hardware = globalThis.navigator) {
  return hardware?.hardwareConcurrency >= 6 &&
    (hardware.deviceMemory == null || hardware.deviceMemory >= 8);
}

export function characterWorkerLimit(hardware = globalThis.navigator) {
  if (!useTextureWorker(hardware)) return 1;
  return Math.min(4, Math.max(2, Math.floor(hardware.hardwareConcurrency / 2)));
}

const OPFS_WRITER_LIMIT = 2;

function createPool(root, limit) {
  return {
    root,
    limit,
    workers: [],
    waiters: [],
    opfsWriters: [],
    opfsWriterWaiters: [],
    opfsWriterUnsupported: false,
    succeeded: false,
    pendingWriteBytes: 0,
    writeWaiters: [],
    fileLocks: new Map(),
    publishBusy: false,
    publishQueue: [],
  };
}

function terminateOpfsWriter(owner, writerEntry) {
  clearTimeout(writerEntry.idle);
  writerEntry.idle = null;
  const idx = owner.opfsWriters.indexOf(writerEntry);
  if (idx !== -1) owner.opfsWriters.splice(idx, 1);
  writerEntry.worker.terminate();
  writerEntry.reject?.(new DOMException('Character conversion cancelled', 'AbortError'));
}

function terminateEntry(owner, entry) {
  clearTimeout(entry.idle);
  entry.idle = null;
  const idx = owner.workers.indexOf(entry);
  if (idx !== -1) owner.workers.splice(idx, 1);
  entry.worker.terminate();
  entry.reject?.(new DOMException('Character conversion cancelled', 'AbortError'));
}

export function releaseCharacterWorker(root) {
  if (!pool || pool.root !== root) return;
  const current = pool;
  pool = null;
  const abort = new DOMException('Character conversion cancelled', 'AbortError');
  for (const entry of [...current.workers]) {
    clearTimeout(entry.idle);
    entry.idle = null;
    entry.worker.terminate();
    entry.reject?.(abort);
  }
  current.workers.length = 0;
  for (const w of [...current.opfsWriters]) {
    clearTimeout(w.idle);
    w.idle = null;
    w.worker.terminate();
    w.reject?.(abort);
  }
  current.opfsWriters.length = 0;
  for (const waiter of current.waiters.splice(0)) waiter.reject(abort);
  for (const waiter of current.opfsWriterWaiters.splice(0)) waiter.reject(abort);
  for (const waiter of current.writeWaiters.splice(0)) waiter.reject(abort);
  for (const waiter of current.publishQueue.splice(0)) waiter.reject(abort);
}

function spawnOpfsWriter() {
  const worker = new Worker(new URL('./opfs-writer-worker.js', import.meta.url), {
    type: 'module', name: 'Sage texture cache writer',
  });
  return { worker, busy: false, idle: null, reject: null };
}

async function acquireOpfsWriter(owner, count, writer) {
  for (const entry of owner.opfsWriters) {
    if (!entry.busy) {
      clearTimeout(entry.idle);
      entry.idle = null;
      entry.busy = true;
      return entry;
    }
  }
  if (owner.opfsWriters.length < OPFS_WRITER_LIMIT) {
    const created = spawnOpfsWriter();
    created.busy = true;
    owner.opfsWriters.push(created);
    return created;
  }
  const entry = await new Promise((resolve, reject) => {
    owner.opfsWriterWaiters.push({ count, resolve, reject });
  });
  writer.assertCurrent();
  return entry;
}

function releaseOpfsWriter(owner, entry) {
  if (pool !== owner || !owner.opfsWriters.includes(entry)) return;
  if (owner.opfsWriterWaiters.length) {
    // Shortest batch first so smaller character models publish to Babylon immediately.
    let bestIdx = 0;
    for (let i = 1; i < owner.opfsWriterWaiters.length; i++) {
      if (owner.opfsWriterWaiters[i].count < owner.opfsWriterWaiters[bestIdx].count) bestIdx = i;
    }
    const [next] = owner.opfsWriterWaiters.splice(bestIdx, 1);
    clearTimeout(entry.idle);
    entry.idle = null;
    entry.busy = true;
    next.resolve(entry);
    return;
  }
  entry.busy = false;
  clearTimeout(entry.idle);
  entry.idle = setTimeout(() => {
    if (pool === owner && !entry.busy) {
      terminateOpfsWriter(owner, entry);
    }
  }, idleTimeout);
}

async function writeTexturesOffThread(owner, texturesDir, textures, writer) {
  let entry;
  try {
    entry = await acquireOpfsWriter(owner, textures.length, writer);
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    owner.opfsWriterUnsupported = true;
    return { written: [], fallback: textures };
  }
  try {
    const buffers = new Set();
    const payload = textures.map(({ name, data, transparent }) => {
      if (data && typeof data !== 'string') buffers.add(data.buffer ?? data);
      return { name, data, transparent };
    });
    const res = await new Promise((resolve, reject) => {
      let timer;
      const done = (fn, val) => {
        clearTimeout(timer);
        fn(val);
      };
      entry.reject = err => done(reject, err);
      const fail = event => {
        event?.preventDefault?.();
        done(reject, new Error('OPFS texture writer unavailable'));
      };
      timer = setTimeout(fail, conversionTimeout);
      entry.worker.onerror = entry.worker.onmessageerror = fail;
      entry.worker.onmessage = ({ data }) => done(resolve, data);
      entry.worker.postMessage({ texturesDir, textures: payload }, [...buffers]);
    });
    releaseOpfsWriter(owner, entry);
    return res;
  } catch (error) {
    terminateOpfsWriter(owner, entry);
    if (error?.name === 'AbortError') throw error;
    owner.opfsWriterUnsupported = true;
    throw error;
  } finally {
    if (entry?.worker) {
      entry.worker.onmessage = entry.worker.onerror = entry.worker.onmessageerror = entry.reject = null;
    }
  }
}

function spawnWorker() {
  const worker = new Worker(new URL('./character-worker.js', import.meta.url), {
    type: 'module', name: 'Sage character conversion',
  });
  return { worker, busy: false, idle: null, donors: new Set(), reject: null, readError: null };
}

function maxPendingWriteBytes(limit) {
  return (limit > 1 ? 48 : 16) * 1024 * 1024;
}

function wakeWriteWaiters(owner) {
  const budget = maxPendingWriteBytes(owner.limit);
  while (owner.writeWaiters.length && owner.pendingWriteBytes < budget) {
    owner.writeWaiters.shift().resolve();
  }
}

async function waitForWriteBudget(owner, writer) {
  const budget = maxPendingWriteBytes(owner.limit);
  while (pool === owner && owner.pendingWriteBytes >= budget) {
    writer.assertCurrent();
    await new Promise((resolve, reject) => owner.writeWaiters.push({ resolve, reject }));
  }
  writer.assertCurrent();
}

function pickIdleWorker(owner, donor) {
  let affinity = null;
  let empty = null;
  let fallback = null;
  for (const entry of owner.workers) {
    if (entry.busy) continue;
    if (donor && entry.donors.has(donor)) {
      affinity = entry;
      break;
    }
    if (!entry.donors.size && !empty) empty = entry;
    if (!fallback) fallback = entry;
  }
  if (affinity) return affinity;
  if (empty) return empty;
  if (fallback) return fallback;
  if (owner.workers.length < owner.limit) {
    const created = spawnWorker();
    owner.workers.push(created);
    return created;
  }
  return null;
}

function tryAcquireImmediate(owner, donor) {
  if (owner.pendingWriteBytes >= maxPendingWriteBytes(owner.limit)) return null;
  const idle = pickIdleWorker(owner, donor);
  if (!idle) return null;
  clearTimeout(idle.idle);
  idle.idle = null;
  idle.busy = true;
  idle.readError = null;
  return idle;
}

async function waitForWorker(owner, donor, fileSize, writer) {
  await waitForWriteBudget(owner, writer);
  if (pool !== owner) throw new DOMException('Character conversion cancelled', 'AbortError');
  const immediate = tryAcquireImmediate(owner, donor);
  if (immediate) return immediate;
  const entry = await new Promise((resolve, reject) => {
    owner.waiters.push({ donor, fileSize, resolve, reject });
  });
  if (pool !== owner) {
    entry.busy = false;
    throw new DOMException('Character conversion cancelled', 'AbortError');
  }
  entry.readError = null;
  return entry;
}

function releaseEntry(owner, entry, donor) {
  if (donor) entry.donors.add(donor);
  if (pool !== owner || !owner.workers.includes(entry)) return;
  if (owner.waiters.length) {
    // Schedule the largest waiting archive first (LPT) to avoid long-tail
    // stalls from large EQG files, breaking ties by donor affinity.
    let bestIdx = 0;
    let bestSize = owner.waiters[0].fileSize ?? 0;
    let bestAffinity = !!(owner.waiters[0].donor && entry.donors.has(owner.waiters[0].donor));
    for (let i = 1; i < owner.waiters.length; i++) {
      const w = owner.waiters[i];
      const sz = w.fileSize ?? 0;
      const aff = !!(w.donor && entry.donors.has(w.donor));
      // Large archives (>= 8 MiB) always win so they start as early as possible.
      const largeW = sz >= 8 * 1024 * 1024;
      const largeBest = bestSize >= 8 * 1024 * 1024;
      if ((largeW && !largeBest) ||
          (largeW && largeBest && sz > bestSize) ||
          (!largeW && !largeBest && ((aff && !bestAffinity) || (aff === bestAffinity && sz > bestSize)))) {
        bestIdx = i;
        bestSize = sz;
        bestAffinity = aff;
      }
    }
    const [next] = owner.waiters.splice(bestIdx, 1);
    clearTimeout(entry.idle);
    entry.idle = null;
    entry.busy = true;
    next.resolve(entry);
    return;
  }
  entry.busy = false;
  clearTimeout(entry.idle);
  entry.idle = setTimeout(() => {
    if (pool === owner && !entry.busy) {
      terminateEntry(owner, entry);
    }
  }, idleTimeout);
}

// A desktop bridge's File contains functions and cannot be cloned. Request
// bytes only when needed, including optional animation donors and equipment.
// Never send the browser's directory handle, settings or credentials.
async function readInput(name, files, root, getEQFile, owner) {
  if (/^[a-z0-9]+-animations\.json$/i.test(name)) {
    const pending = owner?.fileLocks?.get(`data/${name}`);
    if (pending) await pending.catch(() => {});
    return getEQFile('data', name);
  }
  if (!/^[a-z0-9_-]+\.(s3d|eqg)$/i.test(name)) return null;
  let file = files.find(f => f.name === name);
  if (!file) {
    // Only the absence of an optional dependency is a normal miss. A
    // failed read of an existing archive must not cache an incomplete rig.
    let handle;
    try {
      handle = await root.getFileHandle(name);
    } catch (error) {
      if (error?.name === 'NotFoundError') return null;
      throw error;
    }
    file = await handle.getFile();
  }
  return file.arrayBuffer();
}

async function convert(entry, owner, root, files, options, writer, getEQFile) {
  const { worker } = entry;
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      entry.reject = reject;
      const fail = event => {
        event?.preventDefault?.();
        reject(new Error('Character worker unavailable'));
      };
      // A webview can silently block startup. Once the worker asks for its
      // first input, allow time for large archives and slow file bridges.
      timer = setTimeout(fail, startupTimeout);
      worker.onerror = worker.onmessageerror = fail;
      worker.onmessage = async ({ data, ports }) => {
        const [reply] = ports;
        if (!reply) {
          resolve(data);
          return;
        }
        clearTimeout(timer);
        timer = setTimeout(fail, conversionTimeout);
        try {
          writer.assertCurrent();
          const bytes = await readInput(data, files, root, getEQFile, owner);
          writer.assertCurrent();
          reply.postMessage(bytes || null, bytes ? [bytes] : []);
        } catch (error) {
          entry.readError = error;
          reject(error);
        } finally {
          reply.close();
        }
      };
      worker.postMessage(options);
    });
  } finally {
    clearTimeout(timer);
    worker.onmessage = worker.onerror = worker.onmessageerror = entry.reject = null;
  }
}

// A later decoder may read animation sidecars. Finish those writes (and
// unusually large results) before admitting the next archive.
function canOverlap({ processed, assets, textures, metadata }, parallelTextures) {
  if (!processed || metadata.length || !assets.length || assets.some(a => a.folder !== 'models')) return false;
  // Drakkin models and their skins can exceed 38 MiB. Keep a smaller
  // write backlog on devices with fewer resources.
  const maxOverlappedBytes = (parallelTextures ? 48 : 16) * 1024 * 1024;
  const size = (total, file) => total + file.data.byteLength;
  return textures.reduce(size, assets.reduce(size, 0)) <= maxOverlappedBytes;
}

function resultByteLength({ textures, assets }) {
  let total = 0;
  for (let i = 0; i < textures.length; i++) total += textures[i].data?.byteLength ?? 0;
  for (let i = 0; i < assets.length; i++) total += assets[i].data?.byteLength ?? 0;
  return total;
}

async function writeSerialized(owner, folder, name, writeFn) {
  const key = `${folder}/${name}`;
  const prev = owner.fileLocks.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(writeFn);
  owner.fileLocks.set(key, next);
  try {
    return await next;
  } finally {
    if (owner.fileLocks.get(key) === next) owner.fileLocks.delete(key);
  }
}

const OPFS_WRITE_CONCURRENCY = 24;

// Publish one completed archive at a time (shortest-first when queued) so each
// character finishes and reaches Babylon immediately instead of interleaving
// dozens of partial archives across OPFS and inflating memory.
async function acquirePublishSlot(owner, count, writer) {
  if (!owner.publishBusy) {
    owner.publishBusy = true;
    return;
  }
  await new Promise((resolve, reject) => owner.publishQueue.push({ count, resolve, reject }));
  writer.assertCurrent();
}

function releasePublishSlot(owner) {
  if (pool !== owner) {
    owner.publishBusy = false;
    return;
  }
  if (owner.publishQueue.length) {
    let bestIdx = 0;
    for (let i = 1; i < owner.publishQueue.length; i++) {
      if (owner.publishQueue[i].count < owner.publishQueue[bestIdx].count) bestIdx = i;
    }
    const [next] = owner.publishQueue.splice(bestIdx, 1);
    next.resolve();
    return;
  }
  owner.publishBusy = false;
}

// Sliding-window concurrent writer for native browser OPFS handles.
// Preserves per-filename order via fileLocks and drains all in-flight writes on error.
async function writeWindow(items, publish, concurrency) {
  let nextIdx = 0;
  let firstError = null;
  const worker = async () => {
    while (nextIdx < items.length && !firstError) {
      const item = items[nextIdx++];
      try {
        await publish(item);
      } catch (error) {
        if (!firstError) firstError = error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  if (firstError) throw firstError;
}

// Return null when the regular archive path should take over. A completed
// conversion with no matching character is a real miss, represented by false.
export async function convertCharacter(root, file, options, writer, getEQFile, beginWrites) {
  if (typeof Worker === 'undefined' || unsupported.has(root)) return null;
  const files = [file];
  const supplementalTextures = options.supplementalTextures.map(({ file: extra, pattern }) => {
    files.push(extra);
    return { name: extra.name, pattern };
  });
  writer.assertCurrent();
  const limit = characterWorkerLimit();
  const parallelTextures = limit === 1 ? false : useTextureWorker();
  const donor = options.targetCharacter ? (donorAffinity[options.targetCharacter] ?? options.targetCharacter) : null;
  // Pass only the generated texture cache subdirectory (never root) so workers
  // can write PNGs directly via OPFS SyncAccessHandle off the main thread.
  const texturesDir = typeof writer.getTexturesDir === 'function'
    ? await writer.getTexturesDir().catch(() => null)
    : null;
  if (texturesDir) writer.assertCurrent();
  let result, owner, entry;
  try {
    if (pool && pool.root !== root) releaseCharacterWorker(pool.root);
    if (!pool) pool = createPool(root, limit);
    owner = pool;
    entry = tryAcquireImmediate(owner, donor) ?? await waitForWorker(owner, donor, file.size ?? 0, writer);
    // Allow a single archive load to overlap textures in a nested helper, while
    // crowd loads keep decoding inside each pool worker to avoid oversubscription.
    const workerParallelTextures = parallelTextures && owner.workers.length === 1 && !owner.waiters.length;
    const workerOptions = {
      ...options, fileName: file.name, supplementalTextures, parallelTextures: workerParallelTextures,
    };
    // When running a multi-worker pool with native OPFS, let the dedicated
    // OPFS writer workers handle texture writes so decode workers immediately
    // move on to the next archive. Single-worker mode writes in-worker.
    const useDedicatedOpfsWriters = Boolean(texturesDir && limit > 1 && !owner.opfsWriterUnsupported);
    if (texturesDir && !useDedicatedOpfsWriters) workerOptions.texturesDir = texturesDir;
    result = await convert(entry, owner, root, files, workerOptions, writer, getEQFile);
    owner.succeeded = true;
  } catch (error) {
    if (owner && entry) {
      terminateEntry(owner, entry);
      if (owner.waiters.length && pool === owner && error?.name !== 'AbortError' && entry.readError === error) {
        // Replacement worker can serve queued jobs after an isolated read error.
        const next = owner.waiters.shift();
        const created = spawnWorker();
        created.busy = true;
        owner.workers.push(created);
        next.resolve(created);
      }
    }
    if (error?.name === 'AbortError' || entry?.readError === error) throw error;
    // CSP and older webviews can prohibit module workers. Avoid attempting
    // another startup for every member of the same crowd.
    unsupported.add(root);
    releaseCharacterWorker(root);
    console.warn('Using foreground character conversion', error);
    return null;
  }
  writer.assertCurrent();
  if (result.error) {
    releaseEntry(owner, entry, null);
    console.warn('Retrying character conversion in the foreground', file.name, result.error);
    return null;
  }

  const overlap = canOverlap(result, limit > 1 || parallelTextures);
  const bytes = resultByteLength(result);
  owner.pendingWriteBytes += bytes;
  let releasedBytes = 0;
  const releaseBytes = n => {
    const delta = Math.min(n, bytes - releasedBytes);
    if (delta > 0) {
      releasedBytes += delta;
      owner.pendingWriteBytes = Math.max(0, owner.pendingWriteBytes - delta);
      wakeWriteWaiters(owner);
    }
  };

  // Release the worker early for standard model results so the next archive
  // starts decoding immediately while OPFS writes run concurrently.
  let workerReleased = false;
  const releaseNow = () => {
    if (workerReleased) return;
    workerReleased = true;
    releaseEntry(owner, entry, donor);
  };

  let hasPublishSlot = false;
  try {
    // Publish only completed conversions. Keep file revisions and bridge
    // backpressure on the owner thread. Models must follow their textures.
    if (beginWrites) await beginWrites(overlap);
    if (overlap) releaseNow();
    writer.assertCurrent();

    let { textures, assets, metadata, writtenTextures } = result;
    const isNativeFs = typeof FileSystemDirectoryHandle !== 'undefined' && root instanceof FileSystemDirectoryHandle;
    if (texturesDir && limit > 1 && !owner.opfsWriterUnsupported && textures.length > 0) {
      const offloaded = await writeTexturesOffThread(owner, texturesDir, textures, writer);
      writer.assertCurrent();
      if (offloaded.written?.length) {
        writtenTextures = writtenTextures?.length
          ? writtenTextures.concat(offloaded.written)
          : offloaded.written;
      }
      textures = offloaded.fallback ?? [];
    }
    if (writtenTextures?.length) {
      writer.markTexturesWritten?.(writtenTextures);
    }
    if (isNativeFs && !beginWrites && textures.length > 0) {
      await acquirePublishSlot(owner, textures.length + assets.length, writer);
      hasPublishSlot = true;
    }
    const publish = async ({ folder, name, data }) => {
      if (/[/\\\0]/.test(name) || !(
        (folder === 'textures' && /\.png$/i.test(name)) ||
        (folder === 'models' && /\.glb$/i.test(name)) ||
        (folder === 'data' && /^[a-z0-9]+-animations\.json$/i.test(name))
      )) throw new Error('Invalid character asset path');
      const ok = await writeSerialized(owner, folder, name, async () => {
        writer.assertCurrent();
        return writer.write(folder, name, data);
      });
      if (!ok) throw new Error('Cannot cache ' + name);
      releaseBytes(data?.byteLength ?? 0);
    };

    if (isNativeFs && textures.length > 0) {
      await writeWindow(textures, publish, OPFS_WRITE_CONCURRENCY);
    } else {
      await processImageBatches(textures, name => name, publish);
    }
    for (const [key, source] of metadata) await writer.appendObjectMetadata(key, source);
    for (const asset of assets) await publish(asset);
    if (result.liveAssets?.length && typeof writer.setLiveModelHandoff === 'function') {
      for (const live of result.liveAssets) {
        writer.setLiveModelHandoff(live.name, live.data, live.fullyHydrated);
      }
    }
    writer.assertCurrent();
    return result.processed;
  } finally {
    if (hasPublishSlot) releasePublishSlot(owner);
    releaseBytes(bytes);
    releaseNow();
  }
}
