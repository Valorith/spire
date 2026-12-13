import fs from 'node:fs/promises';
import path from 'node:path';

// A client populated by opening zones may have only a few converted races.
// Sample the installed assets without requiring a full character import.
export async function stressReadTargets(root) {
  const cache = path.join(root, 'eqsage');
  const entries = await fs.readdir(path.join(cache, 'textures'), { withFileTypes: true });
  const textures = entries
    .filter(entry => entry.isFile() && /\.png$/i.test(entry.name))
    .map(entry => entry.name).sort();
  if (!textures.length) throw new Error('Open a zone to populate eqsage/textures before running the file stress test.');

  const targets = [];
  const count = Math.min(7, textures.length);
  for (let i = 0; i < count; ++i) {
    const file = textures[Math.floor(i * textures.length / count)];
    targets.push(path.join(cache, 'textures', file));
  }
  for (const name of ['version.json', 'global-objects.json', 'global.json', 'objectPaths.json']) {
    const file = path.join(cache, 'data', name);
    const stat = await fs.stat(file).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (stat?.isFile()) {
      targets.push(file);
      break;
    }
  }
  return targets.map(file => file.replaceAll('\\', '/'));
}
