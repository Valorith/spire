// Offline read-only check using the same archive selection, rasterizer and
// survey registration as the Game Editor. No worker, network or 3D engine.
import { openAsBlob } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { makeSheet } from '../src/components/spire/atlas/sheet.js';
import { loadSurvey } from '../src/components/spire/atlas/survey-source.js';
import { readZone, terrainElevation } from '../src/components/spire/atlas/terrain.js';
import { sourceGeometry } from '../src/components/spire/atlas/terrain-pfs.js';
import { readTerrainGeometry } from '../src/components/spire/atlas/terrain-glb.js';
import { rasterizeGeometry } from '../src/components/spire/atlas/terrain-raster.js';

const [client, ...requested] = process.argv.slice(2);
if (!client) {
  throw new Error('Usage: node scripts/audit-zone-atlas.mjs <EQ directory> [zone ...]');
}
const catalog = JSON.parse(await readFile(new URL('../public/static/zoneData.json', import.meta.url), 'utf8'));
const zones = new Map();
for (const zone of catalog) {
  const name = (zone.file_name || zone.short_name).toLowerCase();
  if (!zones.has(name)) {
    zones.set(name, zone);
  }
}
const names = requested.length ? requested.map(n => n.toLowerCase()) : [...zones.keys()];
for (const name of names) {
  if (!zones.has(name)) {
    throw new Error(`Unknown zone in bundled catalog: ${name}`);
  }
}

async function directory(path) {
  const entries = await readdir(path, { withFileTypes: true });
  const files = new Map(entries.filter(e => e.isFile()).map(e => [e.name.toLowerCase(), e.name]));
  const folders = new Map(entries.filter(e => e.isDirectory()).map(e => [e.name.toLowerCase(), e.name]));
  const opened = new Map();
  return {
    async getDirectoryHandle(key) {
      if (!folders.has(key)) {
        throw new Error('Missing directory');
      }
      if (!opened.has(key)) {
        opened.set(key, directory(join(path, folders.get(key))));
      }
      return opened.get(key);
    },
    async getFileHandle(key) {
      const file = files.get(key.toLowerCase());
      if (!file) {
        throw new Error('Missing file');
      }
      return { getFile: () => openAsBlob(join(path, file)) };
    },
    *values() {
      for (const name of files.values()) {
        yield { kind: 'file', name };
      }
    },
  };
}

// A nearby floor in this column is evidence of XY coverage. It cannot
// establish that the intended storey was selected inside a stacked zone.
function coverage(survey, terrain) {
  if (!survey || !terrain) {
    return null;
  }
  const { bounds: b, width, height, elevation } = terrain;
  const dx = 3 * (b.maxX - b.minX) / width, dy = 3 * (b.maxY - b.minY) / height;
  let count = 0, hits = 0;
  const step = Math.max(1, Math.ceil(survey.lines.length / 1024));
  for (let i = 0; i < survey.lines.length; i += step) {
    const { x1, x2, y1, y2 } = survey.lines[i];
    const x = (x1 + x2) / 2, y = (y1 + y2) / 2;
    count++;
    if ([-dx, 0, dx].some(u => [-dy, 0, dy].some(v => elevation(x + u, y + v) !== null))) {
      hits++;
    }
  }
  return count ? Math.round(1000 * hits / count) / 10 : null;
}

const root = await directory(client);
const results = [];
for (const name of names) {
  const zone = zones.get(name);
  const result = { name, source: null, terrain: false, survey: false };
  try {
    const raw = await loadSurvey(zone, root, undefined, { publicFallback: false });
    const file = await readZone(root, name, () => true);
    let terrain;
    if (file) {
      result.source = file.format;
      const geometry = file.format === 'glb' ? readTerrainGeometry(file.bytes) :
        await sourceGeometry({ ...file, name }, async () => {
          const handle = await root.getFileHandle(`${name}.zon`).catch(() => null);
          const zon = await handle?.getFile();
          return zon?.size && zon.size <= 20 * 1024 * 1024 ? new Uint8Array(await zon.arrayBuffer()) : null;
        });
      const raster = geometry && rasterizeGeometry(geometry, null, name);
      if (raster) {
        terrain = { ...raster, elevation: (x, y) => terrainElevation(raster, x, y) };
      } else {
        result.error = 'No renderable surface';
      }
    }
    const { survey } = makeSheet(zone, raw, terrain, []);
    result.terrain = !!terrain;
    result.survey = !!survey;
    if (raw && !survey) {
      result.rejected = true;
    }
    if (survey?.inverted) {
      result.inverted = [...survey.inverted];
    }
    result.overlap = coverage(survey, terrain);
  } catch (error) {
    result.error = error.message;
  }
  if (result.error) {
    process.exitCode = 1;
  }
  results.push(result);
}
const count = predicate => results.filter(predicate).length;
console.log(JSON.stringify({
  zones  : results.length, terrain: count(z => z.terrain), survey : count(z => z.survey),
  missing: count(z => !z.terrain && !z.survey), errors : count(z => z.error), results,
}, null, 2));
