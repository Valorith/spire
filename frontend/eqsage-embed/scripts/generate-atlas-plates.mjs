// Generate pre-rendered watercolor 2D terrain WebP plates and manifest.json
// from a local EverQuest installation using the exact same archive decoding,
// survey-guided road extraction, and rasterizer as the live Game Editor.
//
// Usage:
//   node scripts/generate-atlas-plates.mjs <EQ directory> [--max-dim=1024] [--quality=0.74] [--concurrency=6] [zone ...]

import http from 'node:http';
import os from 'node:os';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const __dirname = dirname(fileURLToPath(import.meta.url));
const embedRoot = resolve(__dirname, '..');

function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const candidates = [
    'playwright',
    resolve(embedRoot, '../../node_modules/playwright'),
  ];
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch {
      // Try next location.
    }
  }
  throw new Error('Playwright is required to decode/encode WebP swatches and plates. Install root npm dependencies first.');
}

function parseArgs(argv) {
  let client = null;
  let maxDim = 1024;
  let quality = 0.74;
  let concurrency = Math.max(2, Math.min(8, os.cpus().length - 1 || 4));
  let outDir = resolve(embedRoot, 'public/static/atlas/zones');
  const requested = [];

  for (const arg of argv) {
    if (arg.startsWith('--max-dim=')) {
      maxDim = Math.max(256, Math.min(2048, Number(arg.slice(10)) || 1024));
    } else if (arg.startsWith('--quality=')) {
      quality = Math.max(0.3, Math.min(0.98, Number(arg.slice(10)) || 0.74));
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = Math.max(1, Math.min(16, Number(arg.slice(14)) || 4));
    } else if (arg.startsWith('--out=')) {
      outDir = resolve(embedRoot, arg.slice(6));
    } else if (!client && !arg.startsWith('--')) {
      client = arg;
    } else if (!arg.startsWith('--')) {
      requested.push(arg.toLowerCase());
    }
  }

  if (!client) {
    throw new Error('Usage: node scripts/generate-atlas-plates.mjs <EQ directory> [--max-dim=1024] [--quality=0.74] [--concurrency=6] [zone ...]');
  }
  return { client: resolve(client), maxDim, quality, concurrency, outDir, requested };
}

const round2 = value => Math.round(value * 100) / 100;

async function createWebpBridge() {
  const { chromium } = loadPlaywright();
  const pendingBuffers = new Map();
  const uploads = new Map();
  let nextId = 1;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body></body></html>');
      return;
    }
    if (url.pathname.startsWith('/upload/') && req.method === 'POST') {
      const id = url.pathname.slice(8);
      const chunks = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        uploads.set(id, Buffer.concat(chunks));
        res.writeHead(200);
        res.end('ok');
      });
      return;
    }
    if (url.pathname.startsWith('/buf/')) {
      const id = url.pathname.slice(5);
      const entry = pendingBuffers.get(id);
      if (!entry) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': entry.mime });
      res.end(entry.data);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(`${baseUrl}/`);

  async function decodeImage(filePath) {
    const id = String(nextId++);
    const data = await readFile(filePath);
    pendingBuffers.set(id, { mime: 'image/webp', data });
    try {
      const { width, height } = await page.evaluate(async ({ srcUrl, uploadUrl }) => {
        const response = await fetch(srcUrl);
        const bitmap = await createImageBitmap(await response.blob());
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(bitmap, 0, 0);
        const img = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
        bitmap.close();
        await fetch(uploadUrl, { method: 'POST', body: img.data });
        return { width: img.width, height: img.height };
      }, { srcUrl: `${baseUrl}/buf/${id}`, uploadUrl: `${baseUrl}/upload/${id}` });
      const raw = uploads.get(id);
      uploads.delete(id);
      const sab = new SharedArrayBuffer(raw.byteLength);
      new Uint8ClampedArray(sab).set(raw);
      return { width, height, sab };
    } finally {
      pendingBuffers.delete(id);
      uploads.delete(id);
    }
  }

  async function encodeWebp(rgbaBuffer, width, height, quality) {
    const id = String(nextId++);
    pendingBuffers.set(id, { mime: 'application/octet-stream', data: Buffer.from(rgbaBuffer) });
    try {
      await page.evaluate(async ({ srcUrl, uploadUrl, width, height, quality }) => {
        const response = await fetch(srcUrl);
        const bytes = new Uint8ClampedArray(await response.arrayBuffer());
        const canvas = new OffscreenCanvas(width, height);
        const ctx = canvas.getContext('2d');
        ctx.putImageData(new ImageData(bytes, width, height), 0, 0);
        const blob = await canvas.convertToBlob({ type: 'image/webp', quality });
        await fetch(uploadUrl, { method: 'POST', body: blob });
      }, { srcUrl: `${baseUrl}/buf/${id}`, uploadUrl: `${baseUrl}/upload/${id}`, width, height, quality });
      const webp = uploads.get(id);
      uploads.delete(id);
      return webp;
    } finally {
      pendingBuffers.delete(id);
      uploads.delete(id);
    }
  }

  async function close() {
    await browser.close();
    server.close();
  }

  return { decodeImage, encodeWebp, close };
}

async function main() {
  const { client, maxDim, quality, concurrency, outDir, requested } = parseArgs(process.argv.slice(2));
  const catalog = JSON.parse(await readFile(resolve(embedRoot, 'public/static/zoneData.json'), 'utf8'));
  const zones = new Map();
  for (const zone of catalog) {
    const name = (zone.file_name || zone.short_name || '').trim().toLowerCase();
    if (name && !zones.has(name)) {
      zones.set(name, zone);
    }
  }
  const names = requested.length ? requested : [...zones.keys()];
  for (const name of names) {
    if (!zones.has(name)) {
      throw new Error(`Unknown zone in bundled catalog: ${name}`);
    }
  }

  await mkdir(outDir, { recursive: true });
  const manifestPath = join(outDir, 'manifest.json');
  let manifestZones = {};
  if (requested.length && existsSync(manifestPath)) {
    try {
      const existing = JSON.parse(await readFile(manifestPath, 'utf8'));
      if (existing && typeof existing.zones === 'object') {
        manifestZones = { ...existing.zones };
      }
    } catch {
      // Rebuild fresh if corrupted.
    }
  }

  console.log(`Decoding watercolor swatches (terrain.webp, stone.webp)...`);
  const bridge = await createWebpBridge();
  try {
    const [paintSwatch, stoneSwatch] = await Promise.all([
      bridge.decodeImage(resolve(embedRoot, 'public/static/atlas/terrain.webp')),
      bridge.decodeImage(resolve(embedRoot, 'public/static/atlas/stone.webp')),
    ]);

    const workerCount = Math.min(concurrency, names.length);
    console.log(`Rendering ${names.length} zones with ${workerCount} workers (maxDim=${maxDim}, quality=${quality})...`);

    const queue = names.map(name => ({ name, zone: zones.get(name) }));
    let completed = 0;
    let rendered = 0;
    let skipped = 0;
    let totalBytes = 0;
    const errors = [];
    const startedAt = Date.now();

    // Serialize Chromium WebP encoding on the main thread while workers rasterize in parallel.
    let encodeChain = Promise.resolve();
    const enqueueEncode = task => {
      encodeChain = encodeChain.then(task);
      return encodeChain;
    };

    const workerScript = new URL('./generate-atlas-plates-worker.mjs', import.meta.url);

    await Promise.all(Array.from({ length: workerCount }, () => new Promise((resolveWorker, rejectWorker) => {
      const worker = new Worker(workerScript, {
        workerData: { client, maxDim, paintSwatch, stoneSwatch },
      });

      const dispatchNext = () => {
        const item = queue.shift();
        if (!item) {
          worker.postMessage({ done: true });
          return;
        }
        worker.postMessage(item);
      };

      let stopping = false;
      worker.on('message', msg => {
        if (msg.ready) {
          dispatchNext();
          return;
        }
        if (msg.exiting) {
          stopping = true;
          worker.terminate().then(resolveWorker, resolveWorker);
          return;
        }
        completed++;
        if (msg.error) {
          errors.push({ name: msg.name, error: msg.error });
        } else if (!msg.pixels) {
          skipped++;
        } else {
          const { name, width, height, bounds, deck, pixels } = msg;
          enqueueEncode(async () => {
            const webp = await bridge.encodeWebp(pixels, width, height, quality);
            await writeFile(join(outDir, `${name}.webp`), webp);
            const entry = {
              b: [round2(bounds.minX), round2(bounds.maxX), round2(bounds.minY), round2(bounds.maxY)],
            };
            if (deck) entry.d = 1;
            manifestZones[name] = entry;
            rendered++;
            totalBytes += webp.length;
          });
        }
        if (completed % 25 === 0 || completed === names.length) {
          const sec = ((Date.now() - startedAt) / 1000).toFixed(1);
          process.stdout.write(`\r[${completed}/${names.length}] rendered=${rendered} skipped=${skipped} errors=${errors.length} (${sec}s)   `);
        }
        dispatchNext();
      });

      worker.on('error', rejectWorker);
      worker.on('exit', code => {
        if (!stopping && code !== 0) rejectWorker(new Error(`Worker exited with code ${code}`));
      });
    })));

    await encodeChain;
    process.stdout.write('\n');

    const sortedZones = {};
    for (const key of Object.keys(manifestZones).sort()) {
      sortedZones[key] = manifestZones[key];
    }
    const manifest = { version: 1, zones: sortedZones };
    await writeFile(manifestPath, JSON.stringify(manifest) + '\n', 'utf8');

    const totalSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    const totalMb = (totalBytes / 1024 / 1024).toFixed(2);
    console.log(`Done in ${totalSec}s: rendered=${rendered}, skipped=${skipped}, errors=${errors.length}, total=${totalMb} MB`);
    if (errors.length) {
      console.warn('Errors:', errors);
    }
  } finally {
    await bridge.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
