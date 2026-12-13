import test from 'node:test';
import assert from 'node:assert/strict';
import { createPreviewDatabaseBridge } from '../../../scripts/serve-sage-preview.js';

const env = { SAGE_PREVIEW_USE_DB: '1' };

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
