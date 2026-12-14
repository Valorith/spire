import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import Jimp from 'jimp';

test('the skin audit checks the rendered rig for invisible actors and still flags missing models', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'spire-skin-audit-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const models = path.join(root, 'eqsage', 'models');
  const textures = path.join(root, 'eqsage', 'textures');
  await fs.mkdir(models, { recursive: true });
  await fs.mkdir(textures);
  for (const code of ['ivm', 'ivf', 'dwm']) {
    await new Jimp(1, 1, 0).writeAsync(path.join(textures, `${code}he0001.png`));
  }
  // The male guide has its required model. A cached invisible female file
  // cannot stand in for the female human rig actually used in the editor.
  await fs.writeFile(path.join(models, 'HUM.glb'), '');
  await fs.writeFile(path.join(models, 'ivf.glb'), '');
  const audit = fileURLToPath(new URL('../scripts/audit-race-skin-textures.mjs', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [audit, '--eq-dir', root]);
  const report = JSON.parse(stdout);
  assert.deepEqual(report.affectedMissingModels, ['dwm', 'ivf']);
  assert.deepEqual(report.affectedInvisibleGuides, { ivf: 'huf', ivm: 'hum' });
  assert.equal(report.affectedAvailableModelCount, 1);
});
