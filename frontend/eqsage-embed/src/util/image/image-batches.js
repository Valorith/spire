// Match the Spire file bridge's four transfer slots. Do not overlap large
// decodes or two archive entries that resolve to the same output name.
const inWorker = typeof WorkerGlobalScope !== 'undefined' && globalThis instanceof WorkerGlobalScope;
const largeThreshold = inWorker ? 4 * 1024 * 1024 : 1024 * 1024;

export async function processImageBatches(images, normalize, processImage, parallel = 4) {
  if (!Number.isInteger(parallel) || parallel < 1) throw new RangeError('Invalid texture batch size');
  let lastYield = performance.now();
  for (let start = 0; start < images.length;) {
    const names = new Set();
    let end = start;
    while (end < images.length && end - start < parallel) {
      const image = images[end];
      const name = normalize(image.name);
      const large = image.data.byteLength >= largeThreshold;
      if (names.has(name) || (large && end > start)) break;
      names.add(name);
      end++;
      if (large) break;
    }
    // Drain outstanding writes before reporting an error. A retry should
    // never race a late write from the previous attempt.
    const results = await Promise.allSettled(images.slice(start, end).map(processImage));
    const error = results.find(result => result.status === 'rejected');
    if (error) throw error.reason;
    start = end;
    if (!inWorker && performance.now() - lastYield >= 16) {
      await new Promise(resolve => setTimeout(resolve, 0));
      lastYield = performance.now();
    }
  }
}
