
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
  advanceEQFileDirectoryRevision(client, directory);
  if (directory === 'data' && name === 'objectPaths.json') client.objectPaths = null;
}

// The embed module survives navigation. Cache by directory handle so reads
// completing after a switch can only populate the previous client's cache.
const clients = new WeakMap();
let nextRevision = 0;
const getClient = () => {
  const root = getActiveRootHandle();
  if (!root) return null;
  if (!clients.has(root)) {
    clients.set(root, {
      root,
      directories : new Map(),
      reads       : new Map(),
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

const shouldCacheReads = () =>
  typeof window !== 'undefined' && !!window.__spireSagePreview;

const getByteLength = (contents) => {
  if (contents instanceof ArrayBuffer) {
    return contents.byteLength;
  }
  if (ArrayBuffer.isView(contents)) {
    return contents.byteLength;
  }
  return 0;
};

const shouldCacheRead = (name, contents) => {
  const byteLength = getByteLength(contents);
  return (
    shouldCacheReads() &&
    contents instanceof ArrayBuffer &&
    byteLength > 0 &&
    byteLength <= MAX_PREVIEW_READ_CACHE_ENTRY_BYTES &&
    !/\.glb$/i.test(name)
  );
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
  if (!shouldCacheReads() || /\.glb$/i.test(name)) {
    return false;
  }
  const byteLength = typeof buffer === 'string' ? buffer.length : getByteLength(buffer);
  return byteLength > 0 && byteLength <= MAX_PREVIEW_READ_CACHE_ENTRY_BYTES;
};

const cacheRead = (client, directory, name, contents, cloneForCache = false) => {
  const key = getCacheKey(directory, name);
  deleteCachedRead(client, key);
  if (shouldCacheRead(name, contents)) {
    const stored = cloneForCache ? cloneArrayBuffer(contents) : contents;
    client.reads.set(key, stored);
    client.bytes += stored.byteLength;
    while (client.bytes > MAX_PREVIEW_READ_CACHE_BYTES && client.reads.size) {
      deleteCachedRead(client, client.reads.keys().next().value);
    }
  }
};

const getCachedRead = (client, directory, name) => {
  if (!shouldCacheReads()) return null;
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
  client.bytes = 0;
};

// Model and texture lookups compare revisions without holding a root.
// Assign distinct revisions even to two clients with no writes yet.
export const getEQFileDirectoryRevision = (directory) => {
  const client = getClient();
  return client?.revisions.get(directory) ?? client?.initialRevision ?? 0;
};

const advanceEQFileDirectoryRevision = (client, directory) => {
  client.revisions.set(directory, ++nextRevision);
};

const getClientDirectory = async (client) => {
  if (!client.sage) {
    client.sage = await client.root.getDirectoryHandle(globals.root, { create: true });
  }
  return client.sage;
};

export const getEQSageDir = async () => {
  const client = getClient();
  if (client) return getClientDirectory(client);
};

export const getEQRootDir = () => getActiveRootHandle();

// A conversion can finish after Back and another visit to Sage. Its inputs
// belong to the client that started it, even if a different root is now open.
export const createAssetWriter = (root = getActiveRootHandle()) => {
  const assertCurrent = () => {
    if (getActiveRootHandle() !== root) {
      throw new DOMException('The EverQuest directory changed', 'AbortError');
    }
  };
  return {
    assertCurrent,
    write(...args) {
      assertCurrent();
      return writeEQFile(...args);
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
  try {
    if (!client.directories.has(name)) {
      const parent = await getClientDirectory(client);
      const handle = await parent.getDirectoryHandle(name, { create: true });
      client.directories.set(name, handle);
    }
    return client.directories.get(name);
  } catch {
    return null;
  }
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
      advanceEQFileDirectoryRevision(client, directory);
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

/**
 *
 * @param {string} directory
 * @param {string} name
 * @returns {Promise<ArrayBuffer> | Promise<object>}
 */
export const getEQFile = async (directory, name, type = 'arrayBuffer') => {
  const client = getClient();
  if (!client) return false;
  let contents = getCachedRead(client, directory, name);
  const fromCache = !!contents;
  if (!fromCache) {
    const revision = client.revisions.get(directory);
    const dir = directory === 'root' ? getEQRootDir() : await getEQDir(directory);
    const fh = await dir.getFileHandle(name).catch(() => undefined);
    contents = await fh?.getFile().then((f) => f.arrayBuffer());
    if (revision === client.revisions.get(directory)) {
      cacheRead(client, directory, name, contents, true);
    }
  }
  if (!contents) {
    return false;
  }
  switch (type) {
    default:
    case 'text':
      return textDecoder.decode(new Uint8Array(contents));
    case 'arrayBuffer':
      return fromCache ? cloneArrayBuffer(contents) : contents;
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
