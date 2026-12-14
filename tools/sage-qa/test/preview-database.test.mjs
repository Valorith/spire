import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPreviewDatabaseBridge, createPreviewServer } from '../../../scripts/serve-sage-preview.js';

const env = { SAGE_PREVIEW_USE_DB: '1' };

test('the preview uses one build for the page and zone catalog, including during a rebuild', async (t) => {
  const distRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sage-build-'));
  t.after(() => fs.rm(distRoot, { recursive: true, force: true }));
  const file = path.join(distRoot, 'eqsage-embed', 'static', 'zoneData.json');
  const zone = { id: 123, zoneidnumber: 123, short_name: 'audit', long_name: 'Audit $& <Zone>' };
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify([zone]));
  await fs.writeFile(path.join(distRoot, 'index.html'), '<head></head><body>Alternate build</body>');
  const preview = createPreviewServer({ databaseBridge: null, distRoot });
  assert.equal(preview.state.zoneData.length, 1);
  assert.equal(preview.state.zoneData[0].short_name, 'audit');
  await fs.unlink(file);
  await new Promise(resolve => preview.server.listen(0, '127.0.0.1', resolve));
  t.after(() => preview.close());
  const url = 'http://127.0.0.1:' + preview.server.address().port;
  const page = await (await fetch(url + '/sage?sagePreviewEqDir=test&sagePreviewZone=audit')).text();
  assert.match(page, /Alternate build/);
  assert.match(page, /"short_name":"audit"/);
  assert.ok(page.includes('Audit $& \\u003cZone>'));
  const rebuilding = createPreviewServer({ databaseBridge: null, distRoot });
  assert.ok(rebuilding.state.zoneData.some(row => row.short_name === 'befallen'));
});

test('a successful but truncated mysql pipe never populates the scene cache', async () => {
  const row = '10\t88\t0\t1\n';
  const output = [row + '1', row, row + '11\t88\t1\t2\nspire_result_end\n'];
  let calls = 0;
  const db = createPreviewDatabaseBridge(env, async (_command, args) => {
    assert.match(args.at(-1), /; SELECT 'spire_result_end'$/);
    return { stdout: output[calls++] };
  });
  const [first, second] = await Promise.all([db.loadGrids(88), db.loadGrids(88)]);
  assert.deepEqual(first.map(({ id }) => id), [10, 11]);
  assert.deepEqual(first, second);
  assert.deepEqual(await db.loadGrids(88), first);
  assert.equal(calls, 3);
});

test('an incomplete query fails after bounded retries and can recover on the next read', async () => {
  let calls = 0;
  const db = createPreviewDatabaseBridge(env, async () => ({
    stdout: ++calls <= 3 ? '10\t88\t0\t1\r\nspire_res' : 'spire_result_end\r\n',
  }));
  await assert.rejects(db.loadGrids(88), /Incomplete MySQL/);
  assert.equal(calls, 3);
  assert.deepEqual(await db.loadGrids(88), []);
  assert.equal(calls, 4);
});

test('numeric door model names remain strings while coordinates and IDs stay numeric', async () => {
  const db = createPreviewDatabaseBridge(env, async () => ({
    stdout: '1\t2\ttest\t0\t0\t3.5\n2\t3\ttest\t0\t0042\t-6\nspire_result_end\n',
  }));
  const doors = await db.loadDoors('test', 0);
  assert.deepEqual(doors.map(d => [d.id, d.name, d.pos_y]), [[1, '0', 3.5], [2, '0042', -6]]);
});

test('escaped batch values stay in their own columns and database errors are not retried', async () => {
  let calls = 0;
  const db = createPreviewDatabaseBridge(env, async (_command, args) => {
    assert.ok(!args.includes('--raw'));
    if (++calls === 1) throw new Error('unavailable');
    return { stdout: '1\t2\ttest\t0\tA\\tB\\nC\\\\D\t3\t4\t5\r\nspire_result_end\r\n' };
  });
  await assert.rejects(db.loadDoors('test', 0), /unavailable/);
  const [door] = await db.loadDoors('test', 0);
  assert.equal(door.name, 'A\tB\nC\\D');
  assert.equal(door.pos_y, 3);
  assert.equal(calls, 2);
});
