let workerFS = {};
const isElectron = () =>
  typeof process != 'undefined' &&
  process.versions != null && // eslint-disable-line
  process.versions.electron != null; // eslint-disable-line

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) { // eslint-disable-line
  if (isElectron()) {
    if (!import.meta.env.DEV) { 
      const originalFetch = globalThis.fetch; // eslint-disable-line
      globalThis.fetch = async (input, init) => { // eslint-disable-line
        let newInput = input;
        // For any URL starting with /, replace with a relative path
        if (typeof input === 'string' && input.startsWith('/')) {
          newInput = `.${input}`;
        } else if (input instanceof Request && input.url.startsWith('/')) {
          newInput = new Request(`.${input.url}`, input);
        }
        // This gets doubled up from relative path
        newInput = newInput.replace('/static', '');
        return originalFetch(newInput, init);
      };
    }

    const { promises: fs } = require('fs');
    const path = require('path');
    workerFS = {
      readFile    : async (filePath) => (await fs.readFile(filePath).catch(() => null))?.buffer,
      deleteFile  : async (filePath) => (await fs.unlink(filePath).catch(() => null)),
      deleteFolder: async (folderPath) => {
        await fs.rm(folderPath, { recursive: true, force: true }).catch(() => {});
      },
      readDir: async (filePath) => {
        const entries = await fs.readdir(filePath);
        const detailedEntries = await Promise.all(
          entries.map(async (entry) => {
            const fullPath = path.join(filePath, entry);
            const stats = await fs.stat(fullPath);
            return {
              name       : entry,
              path       : fullPath.replaceAll('\\', '/'),
              isDirectory: stats.isDirectory(),
              isFile     : stats.isFile()
            };
          })
        );
        return detailedEntries;
      },
      createIfNotExist: async (path) => {
        try {
          await fs.access(path);
        } catch {
          await fs.mkdir(path);
        }
      },
      writeFile: async (filePath, data) => await fs.writeFile(filePath, data),
    };
  }
} else if (window.electronAPI && window.electronFS) { // We're in Sage electron but not in worker scope
  window.electronAPI.onMessage?.((_event, message) => {
    console.log('Electron error', message);
    window.gameController.openAlert(`Got error from Electron: ${message}.`, 'warning');
  });
  
  const isSpirePreview =
    typeof window !== 'undefined' && window.__spireSageDisableHostZoom;

  // Debounce helper function
  function debounce(fn, delay) {
    let timer;
    return function (...args) {
      if (timer) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => fn.apply(this, args), delay);
    };
  }

  let lastZoomFactor = null;
  let ignoreResize = false;

  // Adjusts zoom based on aspect ratio (desired ratio: 16:9)
  function adjustZoomByAspectRatio() {
    if (ignoreResize) {
      return;
    }

    // Define the desired aspect ratio
    const desiredAspectRatio = 16 / 9;
    // Compute the current window aspect ratio
    const currentAspectRatio = window.innerWidth / window.innerHeight;

    // If the window is "squashed" (i.e. current is less than desired), calculate a scale
    const newZoom = currentAspectRatio < desiredAspectRatio 
      ? currentAspectRatio / desiredAspectRatio 
      : 1;

    // Only update if the zoom factor changes significantly
    if (lastZoomFactor !== null && Math.abs(newZoom - lastZoomFactor) < 0.01) {
      return;
    }
    lastZoomFactor = newZoom;

    // Temporarily ignore resize events to prevent feedback loops
    ignoreResize = true;
    // Set the zoom factor via your Electron API (assumed exposed from preload)
    window.electronAPI.setZoomFactor(newZoom);
    console.log(
    `Window aspect ratio: ${currentAspectRatio.toFixed(2)} vs. desired: ${desiredAspectRatio.toFixed(2)} → Zoom factor: ${newZoom.toFixed(2)}`
    );

    // Release the resize lock after a short delay
    setTimeout(() => {
      ignoreResize = false;
    }, 300);
  }

  if (!isSpirePreview) {
    // Create a debounced version to avoid rapid firing
    const debouncedAdjustZoom = debounce(adjustZoomByAspectRatio, 50);

    // Initial call on load
    adjustZoomByAspectRatio();
    // Listen for window resize events using the debounced function
    window.addEventListener('resize', debouncedAdjustZoom);
  }
}

// A Sage load can perform thousands of existence checks against the same large
// texture directory. Keep one snapshot for the duration of a normal editing
// session; writes made through this adapter update the snapshot below, and a
// full page reload naturally starts with a fresh cache.
const DIRECTORY_CACHE_TTL_MS = 5 * 60 * 1000;
// Spire can be left and reopened without reloading this module. A directory
// and its children must keep the bridge from the visit that opened it.
const currentInterface = () => typeof window === 'undefined' ? workerFS : window.electronFS;
const listingsByInterface = new WeakMap();
const listings = (fs) => {
  if (!listingsByInterface.has(fs)) {
    listingsByInterface.set(fs, { directoryEntryCache: new Map(), directoryEntryRequests: new Map() });
  }
  return listingsByInterface.get(fs);
};

const getDirectoryCacheKey = (path) =>
  `${path}`.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();

const createDirectorySnapshot = (entries) => ({
  // Snapshot only for iteration. A texture import can add thousands of
  // files while the directory has tens of thousands of existing names.
  get entries() { return Array.from(this.entriesByName.values()); },
  entriesByLowerName: new Map(entries.map((entry) => [entry.name.toLowerCase(), entry])),
  entriesByName     : new Map(entries.map((entry) => [entry.name, entry])),
  expiresAt         : Date.now() + DIRECTORY_CACHE_TTL_MS,
});

const readDirectoryEntries = async (fs, path) => {
  const { directoryEntryCache, directoryEntryRequests } = listings(fs);
  const key = getDirectoryCacheKey(path);
  const cached = directoryEntryCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }

  const pending = directoryEntryRequests.get(key);
  if (pending) {
    return pending;
  }

  const request = fs.readDir(path)
    .then((entries) => {
      const snapshot = createDirectorySnapshot(entries);
      if (directoryEntryRequests.get(key) === request) directoryEntryCache.set(key, snapshot);
      return snapshot;
    })
    .finally(() => {
      if (directoryEntryRequests.get(key) === request) directoryEntryRequests.delete(key);
    });
  directoryEntryRequests.set(key, request);
  return request;
};

const updateCachedDirectoryEntry = (fs, directoryPath, entry) => {
  const { directoryEntryCache, directoryEntryRequests } = listings(fs);
  const key = getDirectoryCacheKey(directoryPath);
  const update = (cached) => {
    if (!cached) return;
    const lowerName = entry.name.toLowerCase();
    const previous = cached.entriesByLowerName.get(lowerName);
    if (previous && previous.name !== entry.name) cached.entriesByName.delete(previous.name);
    cached.entriesByName.set(entry.name, entry);
    cached.entriesByLowerName.set(lowerName, entry);
    cached.expiresAt = Date.now() + DIRECTORY_CACHE_TTL_MS;
  };
  // If an earlier listing is still in flight, it may predate this write.
  // Apply it to the arriving snapshot without starting a second listing.
  const pending = directoryEntryRequests.get(key);
  if (pending) pending.then(update, () => {});
  else update(directoryEntryCache.get(key));
};

const removeCachedDirectoryEntry = (fs, directoryPath, name) => {
  const { directoryEntryCache, directoryEntryRequests } = listings(fs);
  const key = getDirectoryCacheKey(directoryPath);
  const lowerName = name.toLowerCase();
  const remove = (cached) => {
    if (!cached) return;
    const existing = cached.entriesByLowerName.get(lowerName);
    if (existing) {
      cached.entriesByName.delete(existing.name);
      cached.entriesByLowerName.delete(lowerName);
    } else {
      cached.entriesByName.delete(name);
    }
    cached.expiresAt = Date.now() + DIRECTORY_CACHE_TTL_MS;
  };
  const pending = directoryEntryRequests.get(key);
  if (pending) pending.then(remove, () => {});
  else remove(directoryEntryCache.get(key));
};

const getParentDirectory = (path) => path.slice(0, path.lastIndexOf('/'));

class SageFileSystemFileHandle {
  #path = '';
  #fs;
  kind = 'file';
  name = '';
  constructor(path, fs = currentInterface()) {
    this.#fs = fs;
    this.#path = path.endsWith('/') ? path.slice(0, path.length - 2) : path;
    this.name = path.split('/').at(-1);

  }
  async createWritable() {
    const fs = this.#fs;
    const path = this.#path;
    return {
      locked: false,
      async write(data) {
        await fs.writeFile(path, data instanceof ArrayBuffer ? new Uint8Array(data) : data);
        updateCachedDirectoryEntry(fs, getParentDirectory(path), {
          isDirectory: false,
          isFile     : true,
          name       : path.split('/').at(-1),
          path,
        });
      },
      close() {},
      getWriter() {
        return {
          releaseLock() {}
        };
      }
    };
  }
  async removeEntry() {
    await this.#fs.deleteFile(this.#path);
    removeCachedDirectoryEntry(this.#fs, getParentDirectory(this.#path), this.name);
  }
  async getFile() {
    const fs = this.#fs;
    const rootPath = this.#path;
    return {
      name: this.name,
      async arrayBuffer() {
        return await fs.readFile(rootPath);
      },
      async text() {
        const file = await fs.readFile(rootPath);
        return new TextDecoder('utf-8').decode(file);
      }
    };
  }
}

export class SageFileSystemDirectoryHandle {
  #path = '';
  #fs;
  kind = 'directory';
  name = '';
  constructor(path, fs = currentInterface()) {
    this.#fs = fs;
    this.#path = path;
    this.name = path.split('/').at(-1);
  }
  get path() {
    return this.#path;
  }
  invalidateListing() {
    const { directoryEntryCache, directoryEntryRequests } = listings(this.#fs);
    const key = getDirectoryCacheKey(this.#path);
    directoryEntryCache.delete(key);
    directoryEntryRequests.delete(key);
  }
  async queryPermission() {
    return 'granted';
  }

  async requestPermission() {
    return 'granted';
  }

  async collectFileNames(filter = undefined, out = []) {
    const snapshot = await readDirectoryEntries(this.#fs, this.#path);
    for (const f of snapshot.entriesByName.values()) {
      if (f.isDirectory) {
        const subDir = new SageFileSystemDirectoryHandle(f.path, this.#fs);
        await subDir.collectFileNames(filter, out);
      } else if (!filter || filter(f.name)) {
        out.push(f.name);
      }
    }
    return out;
  }

  async *values() {
    const { entries } = await readDirectoryEntries(this.#fs, this.#path);
    for (const f of entries) {
      yield f.isDirectory ? new SageFileSystemDirectoryHandle(f.path, this.#fs) : new SageFileSystemFileHandle(f.path, this.#fs);
    }
  }

  async *entries() {
    const { entries } = await readDirectoryEntries(this.#fs, this.#path);
    for (const f of entries) {
      yield [f.name, f.isDirectory ? new SageFileSystemDirectoryHandle(f.path, this.#fs) : new SageFileSystemFileHandle(f.path, this.#fs)];
    }
  }

  async getFileHandle(name, options = {}) {
    const fullPath = `${this.#path}/${name}`;
    if (!options?.create) {
      const snapshot = await readDirectoryEntries(this.#fs, this.#path).catch(() => createDirectorySnapshot([]));
      const fileEntry = snapshot.entriesByName.get(name) ??
        snapshot.entriesByLowerName.get(name.toLowerCase());
      if (!fileEntry) {
        throw new DOMException(
          `File not found: ${fullPath}`,
          'NotFoundError'
        );
      }
      if (!fileEntry.isFile) {
        throw new DOMException(
          `Not a file: ${fullPath}`,
          'TypeMismatchError'
        );
      }
      return new SageFileSystemFileHandle(fileEntry.path, this.#fs);
    }
    return new SageFileSystemFileHandle(fullPath, this.#fs);
  }

  async removeEntry(path) {
    const fullPath = `${this.#path}/${path}`;
    const snapshot = await readDirectoryEntries(this.#fs, this.#path)
      .catch(() => createDirectorySnapshot([]));
    const entry = snapshot.entriesByName.get(path) ??
      snapshot.entriesByLowerName.get(path.toLowerCase());
    if (entry?.isDirectory) {
      await this.#fs.deleteFolder(fullPath);
      const { directoryEntryCache, directoryEntryRequests } = listings(this.#fs);
      const removedKey = getDirectoryCacheKey(fullPath);
      const prefix = `${removedKey}/`;
      for (const cachedKey of Array.from(directoryEntryCache.keys())) {
        if (cachedKey === removedKey || cachedKey.startsWith(prefix)) {
          directoryEntryCache.delete(cachedKey);
        }
      }
      for (const pendingKey of Array.from(directoryEntryRequests.keys())) {
        if (pendingKey === removedKey || pendingKey.startsWith(prefix)) {
          directoryEntryRequests.delete(pendingKey);
        }
      }
    } else if (entry?.isFile) {
      await this.#fs.deleteFile(fullPath);
    }
    removeCachedDirectoryEntry(this.#fs, this.#path, path);
  }
  
  async getDirectoryHandle(name, _options) {
    const path = `${this.#path}/${name}`;
    await this.#fs.createIfNotExist(path);
    updateCachedDirectoryEntry(this.#fs, this.#path, {
      isDirectory: true,
      isFile     : false,
      name,
      path,
    });
    return new SageFileSystemDirectoryHandle(path, this.#fs);
  }
}
export const createFileSystemHandle = path => {
  return new SageFileSystemFileHandle(path);
};

export const createDirectoryHandle = path => {
  return new SageFileSystemDirectoryHandle(path);
};
