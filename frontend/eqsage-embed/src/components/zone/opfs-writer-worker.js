// Dedicated lightweight OPFS texture cache writer worker.
// Keeps FileSystemSyncAccessHandle IPC completely overlapped with character
// archive decoding and off the main thread. Receives only the eqsage/textures
// cache subdirectory handle (never the EverQuest root handle).

let syncWriteUnsupported = false;
const CONCURRENCY = 2;

self.onmessage = async ({ data }) => {
  self.postMessage('writing');
  const written = [];
  const fallback = [];
  const fallbackBuffers = new Set();
  try {
    const texturesDir = data?.texturesDir;
    const textures = Array.isArray(data?.textures) ? data.textures : [];

    let canSyncWrite = Boolean(
      !syncWriteUnsupported &&
      texturesDir &&
      typeof FileSystemFileHandle !== 'undefined' &&
      typeof FileSystemFileHandle.prototype.createSyncAccessHandle === 'function'
    );

    // Deduplicate repeated filenames within the same archive batch, keeping the
    // last occurrence so concurrent tasks in this worker never touch the same file.
    const dedup = new Map();
    for (let i = 0; i < textures.length; i++) {
      const item = textures[i];
      dedup.set(item.name, item);
    }
    const items = Array.from(dedup.values());

    const pushFallback = (item) => {
      fallback.push({ folder: 'textures', name: item.name, data: item.data, transparent: item.transparent });
      if (item.data && typeof item.data !== 'string') {
        fallbackBuffers.add(item.data.buffer ?? item.data);
      }
    };

    let next = 0;
    const runWorker = async () => {
      while (next < items.length) {
        const item = items[next++];
        const { name, data: bytes, transparent } = item;
        if (!canSyncWrite || /[/\\\0]/.test(name) || !/\.png$/i.test(name) ||
            !(ArrayBuffer.isView(bytes) || bytes instanceof ArrayBuffer)) {
          pushFallback(item);
          continue;
        }
        try {
          const fh = await texturesDir.getFileHandle(name, { create: true });
          const access = await fh.createSyncAccessHandle();
          try {
            access.truncate(0);
            if (access.write(bytes, { at: 0 }) !== bytes.byteLength) {
              throw new Error('Incomplete texture write');
            }
          } finally {
            access.close();
          }
          written.push({ name, transparent });
        } catch (error) {
          if (error?.name !== 'NoModificationAllowedError') {
            canSyncWrite = false;
            syncWriteUnsupported = true;
          }
          pushFallback(item);
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, runWorker));
    self.postMessage({ written, fallback }, [...fallbackBuffers]);
  } catch (error) {
    self.postMessage({ error: error?.message || String(error), written, fallback });
  }
};
