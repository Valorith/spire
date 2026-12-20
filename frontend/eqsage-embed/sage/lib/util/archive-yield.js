// Resume in another task so the browser can paint and handle input between
// chunks. Nested timers are clamped even when no other work is waiting.
const sliceMs = 8;
const yieldToBrowser = () => {
  if (globalThis.scheduler?.yield) return globalThis.scheduler.yield();
  if (typeof MessageChannel === 'undefined') return new Promise(resolve => setTimeout(resolve, 0));
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      port2.close();
      resolve();
    };
    port2.postMessage(null);
  });
};

// Share one budget across a conversion's entries, triangles and clips.
// Switching clients while the browser runs must cancel the old export.
const inWorker = typeof WorkerGlobalScope !== 'undefined' && globalThis instanceof WorkerGlobalScope;

export function archiveYield(writer) {
  if (inWorker) return () => writer.assertCurrent();
  let deadline = performance.now() + sliceMs;
  return async () => {
    if (performance.now() < deadline) return;
    await yieldToBrowser();
    writer.assertCurrent();
    deadline = performance.now() + sliceMs;
  };
}
