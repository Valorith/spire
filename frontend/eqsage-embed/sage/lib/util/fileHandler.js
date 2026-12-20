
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
      revisions   : new Map(),
      initialRevision: ++nextRevision,
    });
  }
  return clients.get(root);
};

const MAX_PREVIEW_READ_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_PREVIEW_READ_CACHE_ENTRY_BYTES = 4 * 1024 * 1024;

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

export const clearPreviewReadCache = (client = getClient()) => {
  if (!client) return;
  client.reads.clear();
  client.pendingReads.clear();
  client.fileVersions.clear();
  client.bytes = 0;
};

// Model and texture lookups compare revisions without holding a root.
// Assign distinct revisions even to two clients with no writes yet.
export const getEQFileDirectoryRevision = (directory) => {
  const client = getClient();
  return client?.revisions.get(directory) ?? client?.initialRevision ?? 0;
};

// A texture decoded for one character stays valid when a different
// character is converted. Use weak keys so derived caches can drop all
// results for a replaced file, without retaining file contents or clients.
export const getEQFileVersion = (directory, name) => {
  const client = getClient();
  if (!client) return {};
  const versions = client.fileVersions;
  const key = getCacheKey(directory, name.toLowerCase());
  if (!versions.has(key)) {
    if (versions.size >= 4096) versions.delete(versions.keys().next().value);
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
export const createAssetWriter = (root = getActiveRootHandle(), { isCurrent, requireWrites } = {}) => {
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
      if (!requireWrites) return pending;
      return pending.then(written => {
        if (!written) throw new Error('Cannot cache ' + args[1]);
        return true;
      });
    },
    appendObjectMetadata(...args) {
      assertCurrent();
      return appendObjectMetadata(...args);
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
export const writeEQFile = async (directory, name, buffer, subdir = undefined) => {
  const client = getClient();
  let eqDir = directory === 'root' ? getEQRootDir() : await getEQDir(directory);
  if (subdir) {
    eqDir = await eqDir.getDirectoryHandle(subdir, { create: true });
  }
  const fileHandle = await eqDir.getFileHandle(name, { create: true }).catch(() => undefined);
  if (fileHandle) {
    const writable = await fileHandle.createWritable();
    while (writable.locked) {
      console.log('Locked');
      await new Promise((res) => setTimeout(res, 50));
    }
    await writable.write(buffer);
    await writable.getWriter().releaseLock();
    await writable.close();
    if (!subdir) {
      if (shouldCacheBuffer(name, buffer)) {
        cacheRead(client, directory, name, cloneArrayBuffer(buffer));
      } else {
        deleteCachedRead(client, getCacheKey(directory, name));
      }
      advanceEQFileDirectoryRevision(client, directory, name);
    }
    return true;
  }
  return false;
};

export const writeFile = async (dirHandle, name, data) => {
  const fileHandle = await dirHandle.getFileHandle(name, { create: true }).catch(() => undefined);
  if (fileHandle) {
    const writable = await fileHandle.createWritable();
    while (writable.locked) {
      console.log('Locked');
      await new Promise((res) => setTimeout(res, 50));
    }
    await writable.write(data);
    await writable.getWriter().releaseLock();
    await writable.close();
    return true;
  }
  return false;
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
    .then((f) => !!f.name)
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
