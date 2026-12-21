// Keep the source bytes for a local retry if a webview blocks nested workers
// or a worker dies. Don't clone unusually large batches to another heap.
const maxInputBytes = 32 * 1024 * 1024;
// A cold module worker must fetch and evaluate the decoder graph. Once
// running, it acknowledges every new batch before starting the decode.
const startupTimeout = 10000;
const acknowledgementTimeout = 2000;
const decodeTimeout = 45000;

function requestTextures(worker, images, timeout) {
  let timer;
  return new Promise((resolve, reject) => {
    const fail = event => {
      event?.preventDefault?.();
      reject(new Error('Texture worker unavailable'));
    };
    timer = setTimeout(fail, timeout);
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
        const timeout = worker ? acknowledgementTimeout : startupTimeout;
        worker ??= spawn();
        return await requestTextures(worker, images, timeout);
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
          for (const { folder, name, data, transparent } of textures) write(folder, name, data, transparent);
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
