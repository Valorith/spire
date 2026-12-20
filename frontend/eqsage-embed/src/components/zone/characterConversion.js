import { processImageBatches } from '../../util/image/image-batches.js';

// Only one archive decoder owns the donor tracks and hair meshes. Releasing
// it also tears down its optional texture worker.
let session;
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

export function releaseCharacterWorker(root) {
  if (!session || session.root !== root) return;
  const { worker, idle, reject } = session;
  session = null;
  clearTimeout(idle);
  worker.terminate();
  reject?.(new DOMException('Character conversion cancelled', 'AbortError'));
}

function getWorker(root) {
  if (session && session.root !== root) releaseCharacterWorker(session.root);
  if (!session) {
    const worker = new Worker(new URL('./character-worker.js', import.meta.url), {
      type: 'module', name: 'Sage character conversion',
    });
    session = { root, worker };
  }
  clearTimeout(session.idle);
  return session;
}

// A desktop bridge's File contains functions and cannot be cloned. Request
// bytes only when needed, including optional animation donors and equipment.
// Never send the browser's directory handle, settings or credentials.
async function readInput(name, files, root, getEQFile) {
  if (/^[a-z0-9]+-animations\.json$/i.test(name)) return getEQFile('data', name);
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

async function convert(job, files, options, writer, getEQFile) {
  const { root, worker } = job;
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      job.reject = reject;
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
          const bytes = await readInput(data, files, root, getEQFile);
          writer.assertCurrent();
          reply.postMessage(bytes || null, bytes ? [bytes] : []);
        } catch (error) {
          job.readError = error;
          reject(error);
        } finally {
          reply.close();
        }
      };
      worker.postMessage(options);
    });
  } finally {
    clearTimeout(timer);
    worker.onmessage = worker.onerror = worker.onmessageerror = job.reject = null;
    if (session === job) job.idle = setTimeout(() => releaseCharacterWorker(root), idleTimeout);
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
  const parallelTextures = useTextureWorker();
  let result, job;
  try {
    job = getWorker(root);
    result = await convert(job, files, {
      ...options, fileName: file.name, supplementalTextures, parallelTextures,
    }, writer, getEQFile);
  } catch (error) {
    if (job && job === session) releaseCharacterWorker(root);
    if (error?.name === 'AbortError' || job?.readError === error) throw error;
    // CSP and older webviews can prohibit module workers. Avoid attempting
    // another startup for every member of the same crowd.
    unsupported.add(root);
    console.warn('Using foreground character conversion', error);
    return null;
  }
  writer.assertCurrent();
  if (result.error) {
    console.warn('Retrying character conversion in the foreground', file.name, result.error);
    return null;
  }
  // Publish only completed conversions. Keep file revisions and bridge
  // backpressure on the owner thread. Models must follow their textures.
  if (beginWrites) await beginWrites(canOverlap(result, parallelTextures));
  writer.assertCurrent();
  const { textures, assets, metadata } = result;
  const publish = async ({ folder, name, data }) => {
    if (/[/\\\0]/.test(name) || !(
      (folder === 'textures' && /\.png$/i.test(name)) ||
      (folder === 'models' && /\.glb$/i.test(name)) ||
      (folder === 'data' && /^[a-z0-9]+-animations\.json$/i.test(name))
    )) throw new Error('Invalid character asset path');
    if (!await writer.write(folder, name, data)) throw new Error('Cannot cache ' + name);
  };
  await processImageBatches(textures, name => name, publish);
  for (const [key, source] of metadata) await writer.appendObjectMetadata(key, source);
  for (const asset of assets) await publish(asset);
  writer.assertCurrent();
  return result.processed;
}
