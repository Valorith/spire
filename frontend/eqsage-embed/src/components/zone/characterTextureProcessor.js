// Keep the source bytes for a local retry if a webview blocks nested workers
// or a worker dies. Don't clone unusually large batches to another heap.
const maxInputBytes = 32 * 1024 * 1024;
// The helper uses the already loaded module and acknowledges each batch
// before decoding. A silent helper should not hold up the archive for long.
const startupTimeout = 2000;
const decodeTimeout = 45000;

function requestTextures(worker, images) {
  let timer;
  return new Promise((resolve, reject) => {
    const fail = event => {
      event?.preventDefault?.();
      reject(new Error('Texture worker unavailable'));
    };
    timer = setTimeout(fail, startupTimeout);
    worker.onerror = worker.onmessageerror = fail;
    worker.onmessage = ({ data }) => {
      if (data === 'decoding') {
        clearTimeout(timer);
        timer = setTimeout(fail, decodeTimeout);
      } else if (Array.isArray(data)) {
        resolve(data);
      } else {
        fail();
      }
    };
    worker.postMessage(images.map(({ name, shaderType, data }) => ({ name, shaderType, data })));
  }).finally(() => {
    clearTimeout(timer);
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
  });
}

// One helper per archive worker, with at most one request in flight.
export function createCharacterTextureProcessor(local, spawn) {
  let unavailable = false;
  let worker;

  async function convert(images, parallel) {
    if (parallel && !unavailable) {
      try {
        worker ??= spawn();
        return await requestTextures(worker, images);
      } catch {
        worker?.terminate();
        worker = null;
        unavailable = true;
      }
    }
    return local(images);
  }

  return function beginArchive(write, allowWorker) {
    let pending = Promise.resolve();
    let failure;
    return {
      enqueue(images) {
        if (!images.length) return;
        const parallel = allowWorker && !unavailable &&
          images.reduce((sum, image) => sum + image.data.byteLength, 0) <= maxInputBytes;
        // S3D may supply another batch for equipment during export. Preserve
        // order and observe failures even when the geometry is still running.
        pending = pending.then(async () => {
          if (failure) return;
          const textures = await convert(images, parallel);
          for (const { folder, name, data } of textures) write(folder, name, data);
        }).catch(error => { failure = error || new Error('Character texture conversion failed'); });
        if (!parallel) return pending;
      },
      async finish() {
        await pending;
        if (failure) throw failure;
      },
    };
  };
}
