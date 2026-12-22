
import { globals } from '../globals.js';

const textDecoder = new TextDecoder('utf-8');
const textEncoder = new TextEncoder();

const getActiveRootHandle = () =>
  globals.gameController?.rootFileSystemHandle ??
  window.gameController?.rootFileSystemHandle ??
  window.__spireSageRootFileSystemHandle ??
  null;

async function* getDirFiles(entry, path = '') {
  if (entry.kind === 'file') {
    const file = await entry;
    if (file !== null) {
      file.relativePath = path;
      yield file;
    }
  } else if (entry.kind === 'directory') {
    for await (const handle of entry.values()) {
      yield* getDirFiles(handle, `${path}/${handle.name}`);
    }
  }
}

export async function* getFilesRecursively(entry, path = '', nameCheck = undefined) {
  if (entry.kind === 'file') {
    const file = await entry;
    if (file !== null) {
      if (nameCheck && nameCheck.test(file.name)) {
        file.relativePath = path;
        yield file;
      }
    }
  } else if (entry.kind === 'directory') {
    if (entry.name === globals.root) {
      return;
    }
    for await (const handle of entry.values()) {
      yield* getFilesRecursively(handle, `${path}/${handle.name}`, nameCheck);
    }
  }
}

/**
 * Get top-level files from the root directory
 *
 * @returns {Promise<FileSystemFileHandle[]>} An array of file handles at the root level
 */
export const getRootFiles = async (filter, forName = false) => {
  const rootDir = getEQRootDir();
  const files = [];

  if (rootDir) {
    for await (const [name, entry] of rootDir.entries()) {
      const push = () => files.push(forName ? name : entry);
      if (filter && typeof filter === 'function') {
        if (filter(name)) {
          push();
        }
      } else {
        push();
      }
    }
  }

  return files;
};

export async function getFiles(entry, filter = undefined, forName = false) {
  if (forName && typeof entry?.collectFileNames === 'function') {
    return entry.collectFileNames(typeof filter === 'function' ? filter : undefined);
  }
  const files = [];
  for await (const file of getDirFiles(entry)) {
    const push = () => files.push(forName ? file.name : file);
    if (filter && typeof filter === 'function') {
      if (filter(file.name)) {
        push();
      }
    } else {
      push();
    }
  }
  return files;
}

async function deleteFolderRecursively(handle) {
  for await (const [name, entry] of handle.entries()) {
    if (entry.kind === 'file') {
      await handle.removeEntry(name);
    } else if (entry.kind === 'directory') {
      await deleteFolderRecursively(entry);
      await handle.removeEntry(name, { recursive: true });
    }
  }
}
export async function deleteEqFolder(name) {
  const client = getClient();
  const dir = await getEQDir(name);
  if (dir) {
    await deleteFolderRecursively(dir);
    clearPreviewReadCache(client);
    advanceEQFileDirectoryRevision(client, name);
    if (name === 'data') client.objectPaths = null;
  }
}

export async function deleteEqFileOrFolder(directory, name) {
  const client = getClient();
  const dir = directory === 'root' ? getEQRootDir() : await getEQDir(directory);
  const entry = await dir.getFileHandle(name).catch(() => undefined);
  if (!entry) {
    return false;
  }
  if (entry.kind === 'file') {
    await dir.removeEntry(name);
  } else if (entry.kind === 'directory') {
    await deleteFolderRecursively(entry);
    await dir.removeEntry(name, { recursive: true });
  }
  deleteCachedRead(client, getCacheKey(directory, name));
  if (directory === 'models') {
    deleteHandoffModel(client, name);
    deleteHandoffLiveModel(client, name);
  }
  advanceEQFileDirectoryRevision(client, directory, name);
  if (directory === 'data' && name === 'objectPaths.json') client.objectPaths = null;
}

// The embed module survives navigation. Cache by directory handle so reads
// completing after a switch can only populate the previous client's cache.
const clients = new WeakMap();
// Reload can reuse the same browser directory handle after the files on
// disk changed. An outstanding read still belongs to its old cache.
export const invalidateClientFiles = root => clients.delete(root);

let nextRevision = 0;
const getClient = () => {
  const root = getActiveRootHandle();
  if (!root) return null;
  if (!clients.has(root)) {
    clients.set(root, {
      root,
      directories : new Map(),
      reads       : new Map(),
      pendingReads: new Map(),
      fileVersions: new Map(),
      bytes       : 0,
      handoffModels: new Map(),
      handoffBytes : 0,
      handoffLiveModels: new Map(),
      handoffLiveBytes : 0,
      revisions   : new Map(),
      initialRevision: ++nextRevision,
    });
  }
  return clients.get(root);
};

const MAX_PREVIEW_READ_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_PREVIEW_READ_CACHE_ENTRY_BYTES = 4 * 1024 * 1024;
const MAX_HANDOFF_MODEL_BYTES = 24 * 1024 * 1024;

const getCacheKey = (directory, name) => `${directory}/${name}`;

const canCacheFile = (name) =>
  typeof window !== 'undefined' && !!window.__spireSagePreview &&
  !/\.(?:glb|s3d|eqg|pfs)$/i.test(name);

const getByteLength = (contents) => {
  if (contents instanceof ArrayBuffer) {
    return contents.byteLength;
  }
  if (ArrayBuffer.isView(contents)) {
    return contents.byteLength;
  }
  return 0;
};

const deleteCachedRead = (client, key) => {
  const existing = client.reads.get(key);
  if (existing) {
    client.bytes -= getByteLength(existing);
    client.reads.delete(key);
  }
};

const cloneArrayBuffer = (buffer) => {
  if (buffer instanceof ArrayBuffer) {
    return buffer.slice(0);
  }
  if (ArrayBuffer.isView(buffer)) {
    return buffer.buffer.slice(
      buffer.byteOffset,
      buffer.byteOffset + buffer.byteLength
    );
  }
  if (typeof buffer === 'string') {
    return textEncoder.encode(buffer).buffer;
  }
  return buffer;
};

const shouldCacheBuffer = (name, buffer) => {
  if (!canCacheFile(name)) {
    return false;
  }
  const byteLength = typeof buffer === 'string' ? buffer.length : getByteLength(buffer);
  return byteLength > 0 && byteLength <= MAX_PREVIEW_READ_CACHE_ENTRY_BYTES;
};

const cacheRead = (client, directory, name, contents) => {
  const key = getCacheKey(directory, name);
  deleteCachedRead(client, key);
  if (!(contents instanceof ArrayBuffer) || !shouldCacheBuffer(name, contents)) return false;
  client.reads.set(key, contents);
  client.bytes += contents.byteLength;
  while (client.bytes > MAX_PREVIEW_READ_CACHE_BYTES && client.reads.size) {
    deleteCachedRead(client, client.reads.keys().next().value);
  }
  return true;
};

const getCachedRead = (client, directory, name) => {
  const key = getCacheKey(directory, name);
  const contents = client.reads.get(key);
  if (contents) {
    client.reads.delete(key);
    client.reads.set(key, contents);
  }
  return contents;
};

const deleteHandoffModel = (client, name) => {
  if (!client) return;
  const existing = client.handoffModels.get(name);
  if (existing) {
    client.handoffBytes -= existing.byteLength;
    client.handoffModels.delete(name);
  }
};

// Consume-once handoff for a freshly converted GLB so cold Live loads do not
// immediately re-read the file back from OPFS while keeping steady-state RAM at 0.
const setHandoffModel = (client, name, buffer) => {
  if (!client || typeof window === 'undefined' || !window.__spireSagePreview || !/\.glb$/i.test(name)) {
    return;
  }
  deleteHandoffModel(client, name);
  deleteHandoffLiveModel(client, name);
  const byteLength = getByteLength(buffer);
  if (byteLength <= 0 || byteLength > MAX_HANDOFF_MODEL_BYTES) return;
  const ab = buffer instanceof ArrayBuffer
    ? buffer
    : (ArrayBuffer.isView(buffer) && buffer.byteOffset === 0 && buffer.byteLength === buffer.buffer.byteLength
      ? buffer.buffer
      : cloneArrayBuffer(buffer));
  client.handoffModels.set(name, ab);
  client.handoffBytes += ab.byteLength;
  while (client.handoffBytes > MAX_HANDOFF_MODEL_BYTES && client.handoffModels.size) {
    deleteHandoffModel(client, client.handoffModels.keys().next().value);
  }
};

const takeHandoffModel = (client, name) => {
  const ab = client?.handoffModels.get(name);
  if (!ab) return null;
  deleteHandoffModel(client, name);
  return ab;
};

const deleteHandoffLiveModel = (client, name) => {
  if (!client) return;
  const existing = client.handoffLiveModels.get(name);
  if (existing) {
    client.handoffLiveBytes -= existing.buffer.byteLength;
    client.handoffLiveModels.delete(name);
  }
};

const setHandoffLiveModel = (client, name, buffer, fullyHydrated) => {
  if (!client || typeof window === 'undefined' || !window.__spireSagePreview || !/\.glb$/i.test(name)) {
    return;
  }
  deleteHandoffLiveModel(client, name);
  const byteLength = getByteLength(buffer);
  if (byteLength <= 0 || byteLength > MAX_HANDOFF_MODEL_BYTES) return;
  const ab = buffer instanceof ArrayBuffer
    ? buffer
    : (ArrayBuffer.isView(buffer) && buffer.byteOffset === 0 && buffer.byteLength === buffer.buffer.byteLength
      ? buffer.buffer
      : cloneArrayBuffer(buffer));
  client.handoffLiveModels.set(name, { buffer: ab, fullyHydrated: !!fullyHydrated });
  client.handoffLiveBytes += ab.byteLength;
  while (client.handoffLiveBytes > MAX_HANDOFF_MODEL_BYTES && client.handoffLiveModels.size) {
    deleteHandoffLiveModel(client, client.handoffLiveModels.keys().next().value);
  }
};

export const takeHandoffLiveModel = (name) => {
  const client = getClient();
  const entry = client?.handoffLiveModels.get(name);
  if (!entry) return null;
  deleteHandoffLiveModel(client, name);
  return entry;
};

export const clearPreviewReadCache = (client = getClient()) => {
  if (!client) return;
  client.reads.clear();
  client.pendingReads.clear();
  client.fileVersions.clear();
  client.bytes = 0;
  client.handoffModels.clear();
  client.handoffBytes = 0;
  client.handoffLiveModels.clear();
  client.handoffLiveBytes = 0;
};

// Model and texture lookups compare revisions without holding a root.
// Assign distinct revisions even to two clients with no writes yet.
export const getEQFileDirectoryRevision = (directory) => {
  const client = getClient();
  return client?.revisions.get(directory) ?? client?.initialRevision ?? 0;
};

const writtenTextureMeta = new WeakMap();

export const getWrittenTextureMeta = (version) => writtenTextureMeta.get(version) ?? null;

// A texture decoded for one character stays valid when a different
// character is converted. Use weak keys so derived caches can drop all
// results for a replaced file, without retaining file contents or clients.
export const getEQFileVersion = (directory, name) => {
  const client = getClient();
  if (!client) return {};
  const versions = client.fileVersions;
  const key = getCacheKey(directory, name.toLowerCase());
  if (!versions.has(key)) {
    if (versions.size >= 8192) versions.delete(versions.keys().next().value);
    versions.set(key, {});
  }
  return versions.get(key);
};

const advanceEQFileDirectoryRevision = (client, directory, name) => {
  client.revisions.set(directory, ++nextRevision);
  if (name) client.fileVersions.delete(getCacheKey(directory, name.toLowerCase()));
};

// Keep the opening promise, including for the shared Sage parent.
const getClientDirectory = (client, name) => {
  if (!client.directories.has(name)) {
    const parent = name === undefined ? Promise.resolve(client.root) : getClientDirectory(client);
    const opening = parent
      .then(dir => dir.getDirectoryHandle(name ?? globals.root, { create: true }))
      .catch(error => {
        client.directories.delete(name);
        throw error;
      });
    client.directories.set(name, opening);
  }
  return client.directories.get(name);
};

export const getEQSageDir = async () => {
  const client = getClient();
  if (client) return getClientDirectory(client);
};

export const getEQRootDir = () => getActiveRootHandle();

// A conversion can finish after Back and another visit to Sage. Its inputs
// belong to the client that started it, even if a different root is now open.
export const createAssetWriter = (root = getActiveRootHandle(), { isCurrent, requireWrites, onFailure } = {}) => {
  const assertCurrent = () => {
    if (getActiveRootHandle() !== root || (isCurrent && !isCurrent())) {
      throw new DOMException('The EverQuest directory changed', 'AbortError');
    }
  };
  return {
    assertCurrent,
    write(...args) {
      assertCurrent();
      const pending = writeEQFile(...args);
      if (!requireWrites && !onFailure) return pending;
      return pending.then(written => {
        if (!written && requireWrites) throw new Error('Cannot cache ' + args[1]);
        if (!written) onFailure(args[1]);
        return !!written;
      });
    },
    appendObjectMetadata(...args) {
      assertCurrent();
      return appendObjectMetadata(...args);
    },
    getTexturesDir() {
      assertCurrent();
      if (typeof FileSystemDirectoryHandle === 'undefined' || !(root instanceof FileSystemDirectoryHandle)) {
        return Promise.resolve(null);
      }
      return getEQDir('textures').then(dir =>
        dir instanceof FileSystemDirectoryHandle ? dir : null
      );
    },
    markTexturesWritten(entries) {
      assertCurrent();
      const client = getClient();
      if (!client || !entries?.length) return;
      for (const entry of entries) {
        const name = typeof entry === 'string' ? entry : entry.name;
        deleteCachedRead(client, getCacheKey('textures', name));
        client.fileVersions.delete(getCacheKey('textures', name.toLowerCase()));
      }
      client.revisions.set('textures', ++nextRevision);
      for (const entry of entries) {
        const name = typeof entry === 'string' ? entry : entry.name;
        const transparent = typeof entry === 'object' && typeof entry.transparent === 'boolean'
          ? entry.transparent
          : undefined;
        const version = getEQFileVersion('textures', name);
        writtenTextureMeta.set(version, { exists: true, transparent });
      }
    },
    setLiveModelHandoff(name, data, fullyHydrated) {
      assertCurrent();
      setHandoffLiveModel(getClient(), name, data, fullyHydrated);
    },
  };
};

export const getEQDir = async (name) => {
  const client = getClient();
  if (!client) return;
  return getClientDirectory(client, name).catch(() => null);
};

/**
 *
 * @param {string} directory
 * @param {string} name
 * @returns {Promise<boolean>}
 */
const writeQueues = new WeakMap();

const serializeClientWrite = (owner, key, task) => {
  if (!owner) return task();
  let map = writeQueues.get(owner);
  if (!map) {
    map = new Map();
    writeQueues.set(owner, map);
  }
  const prev = map.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(task);
  map.set(key, next);
  return next.finally(() => {
    if (map.get(key) === next) map.delete(key);
  });
};

const commitWritable = async (fileHandle, data) => {
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(data);
    await writable.close();
    return true;
  } catch (error) {
    await writable.abort?.().catch(() => {});
    throw error;
  }
};

export const writeEQFile = async (directory, name, buffer, subdir = undefined) => {
  const client = getClient();
  const key = `${directory}/${subdir ?? ''}/${name.toLowerCase()}`;
  return serializeClientWrite(client, key, async () => {
    let eqDir = directory === 'root' ? getEQRootDir() : await getEQDir(directory);
    if (!eqDir) return false;
    if (subdir) {
      eqDir = await eqDir.getDirectoryHandle(subdir, { create: true }).catch(() => null);
      if (!eqDir) return false;
    }
    const fileHandle = await eqDir.getFileHandle(name, { create: true }).catch(() => undefined);
    if (!fileHandle) return false;
    await commitWritable(fileHandle, buffer);
    if (!subdir) {
      if (shouldCacheBuffer(name, buffer)) {
        cacheRead(client, directory, name, cloneArrayBuffer(buffer));
      } else {
        deleteCachedRead(client, getCacheKey(directory, name));
      }
      if (directory === 'models') {
        setHandoffModel(client, name, buffer);
      }
      advanceEQFileDirectoryRevision(client, directory, name);
    }
    return true;
  });
};

export const writeFile = async (dirHandle, name, data) => {
  if (!dirHandle) return false;
  return serializeClientWrite(dirHandle, name.toLowerCase(), async () => {
    const fileHandle = await dirHandle.getFileHandle(name, { create: true }).catch(() => undefined);
    if (!fileHandle) return false;
    return commitWritable(fileHandle, data);
  });
};

const readFile = async (client, directory, name) => {
  const dir = directory === 'root' ? client.root : await getClientDirectory(client, directory);
  const fh = await dir.getFileHandle(name).catch(() => undefined);
  return fh?.getFile().then(file => file.arrayBuffer());
};

const getPendingRead = (client, directory, name) => {
  const key = getCacheKey(directory, name);
  const revision = client.revisions.get(directory);
  const pending = client.pendingReads.get(key);
  if (pending && pending.revision === revision) {
    pending.shared = true;
    return pending;
  }

  // A single caller can take ownership of an oversized, uncached buffer.
  const read = { revision, shared: false };
  read.promise = readFile(client, directory, name).then(contents => {
    // A clear can replace this request even without a directory revision change.
    if (client.pendingReads.get(key) === read && client.revisions.get(directory) === revision) {
      if (cacheRead(client, directory, name, contents)) read.shared = true;
    }
    return contents;
  }).finally(() => {
    if (client.pendingReads.get(key) === read) client.pendingReads.delete(key);
  });
  client.pendingReads.set(key, read);
  return read;
};

/**
 *
 * @param {string} directory
 * @param {string} name
 * @returns {Promise<ArrayBuffer> | Promise<object>}
 */
export const getEQFile = async (directory, name, type = 'arrayBuffer') => {
  const client = getClient();
  if (!client) return false;
  if (directory === 'models' && type === 'arrayBuffer') {
    const handoff = takeHandoffModel(client, name);
    if (handoff) return handoff;
  }
  const preview = canCacheFile(name);
  let contents = preview && getCachedRead(client, directory, name);
  let shared = !!contents;
  if (!preview) {
    contents = await readFile(client, directory, name);
  } else if (!contents) {
    const read = getPendingRead(client, directory, name);
    contents = await read.promise;
    shared = read.shared;
  }
  if (!contents) {
    return false;
  }
  switch (type) {
    default:
    case 'text':
      return textDecoder.decode(new Uint8Array(contents));
    case 'arrayBuffer':
      return shared ? cloneArrayBuffer(contents) : contents;
    case 'json': {
      try {
        return contents
          ? JSON.parse(
            textDecoder.decode(new Uint8Array(contents))
          )
          : {};
      } catch {
        return {};
      }
    }
  }
};

/**
 *
 * @param {string} directory
 * @param {string} name
 * @returns {Promise<ArrayBuffer>}
 */
export const getEQFileExists = async (directory, name) => {
  const dir = directory === 'root' ? getEQRootDir() : await getEQDir(directory);
  return await dir
    .getFileHandle(name)
    .then((f) => f?.getFile())
    // A download or conversion cut off part way can leave an empty file. The
    // desktop bridge does not report sizes.
    .then((f) => !!f.name && f.size !== 0)
    .catch(() => false);
};

export const appendObjectMetadata = async (key, path) => {
  const client = getClient();
  if (!client) return;
  if (!client.objectPaths) {
    client.objectPaths = getEQFile('data', 'objectPaths.json', 'json')
      .then(contents => contents || {})
      .catch(error => {
        client.objectPaths = null;
        throw error;
      });
  }
  const paths = await client.objectPaths;
  const upperKey = key.toUpperCase();
  if (client === getClient() && !paths[upperKey]) {
    paths[upperKey] = path;
    await writeEQFile('data', 'objectPaths.json', JSON.stringify(paths));
  }
};
