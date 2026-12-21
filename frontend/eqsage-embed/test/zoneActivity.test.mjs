/* global globalThis */
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';
import { createZoneActivity, zoneDetails } from '../src/components/spire/zone-activity.js';

const token = '25758ece-dd27-420d-ae90-c4038df8381a';
const other = '75e10d46-43b1-45c5-a90b-4b8a07d736db';
const response = (extra = {}) => ({
  data: { status: 'ok', token, static: false, occupied: false, active: true, ...extra },
});

function editor(t, respond = () => response()) {
  globalThis.document = Object.assign(new EventTarget(), { hidden: false });
  globalThis.window = new EventTarget();
  const session = { current: true, view: true, manage: true };
  const requests = [];
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const activity = createZoneActivity({
    mayViewLivePositions : () => session.view,
    mayManageLiveEntities: () => session.manage,
    liveApi: {
      isCurrent: () => session.current,
      v1: () => ({
        post(path, body, options) {
          requests.push({ path, body, options });
          return respond(requests.length);
        },
      }),
    },
  });
  t.after(() => {
    activity.release();
    delete globalThis.document;
    delete globalThis.window;
  });
  const tick = async ms => {
    now += ms;
    t.mock.timers.tick(ms);
    await Promise.resolve();
  };
  return { ...activity, tick, session, requests };
}

test('a tracked hold renews just the base zone between views, never during continuous Live frames', async t => {
  const a = editor(t);
  let renders = 0;
  const unsubscribe = a.subscribe(() => renders++);
  await a.tick(30000);
  a.claim(118, token);
  for (let i = 0; i < 600; i++) {
    await a.tick(200);
    a.acknowledge(118);
  }
  assert.equal(a.requests.length, 0);
  assert.equal(renders, 1);
  await a.tick(7999);
  a.acknowledge(17);
  assert.equal(a.requests.length, 0);
  await a.tick(1);
  assert.deepEqual(a.requests, [{
    path: 'eqemuserver/live-zone-control',
    body: { zone: 118, instance: 0, version: 0, op: 'keep', token },
    options: { timeout: 4500 },
  }]);
  assert.equal(renders, 1);
  unsubscribe();
  a.release();
  await a.tick(30000);
  assert.equal(a.requests.length, 1);
  assert.equal(renders, 1);
});

test('a delayed keep cannot revive a released or replaced zone, even with a matching reply', async t => {
  let finish;
  const a = editor(t, () => new Promise(resolve => { finish = resolve; }));
  a.claim(118, token);
  await a.tick(8000);
  a.claim(118, other);
  finish(response());
  await a.tick(8000);
  assert.equal(a.requests.length, 2);
  assert.equal(a.requests[1].body.token, other);
  a.release();
  finish(response({ token: other }));
  await a.tick(30000);
  assert.equal(a.current(), null);
  assert.equal(a.requests.length, 2);
});

test('a resumed stream outlives a lost keep response, with bounded retry only inside its window', async t => {
  let fail;
  const a = editor(t, n => n === 1 ? new Promise((_, reject) => { fail = reject; }) :
    n === 2 ? Promise.reject(new Error('network')) : response());
  a.claim(118, token);
  await a.tick(8000);
  await a.tick(2000);
  a.acknowledge(118);
  fail(new Error('network'));
  await a.tick(0);
  await a.tick(8000);
  await a.tick(1499);
  assert.equal(a.requests.length, 2);
  await a.tick(1);
  assert.equal(a.requests.length, 3);
  assert.equal(a.current().token, token);
  await a.tick(20000);
  assert.equal(a.current(), null);
  assert.equal(a.requests.length, 3);
});

test('an unavailable World response retries without dropping a newer Live acknowledgement', async t => {
  let finish;
  const a = editor(t, n => n === 1 ? new Promise(resolve => { finish = resolve; }) :
    n === 2 ? { data: { status: 'unavailable' } } : response());
  a.claim(118, token);
  await a.tick(8000);
  await a.tick(1000);
  a.acknowledge(118);
  finish({ data: { status: 'unavailable' } });
  await a.tick(0);
  await a.tick(7999);
  assert.equal(a.requests.length, 1);
  await a.tick(1);
  await a.tick(1500);
  assert.equal(a.requests.length, 3);
  assert.equal(a.current().token, token);
});

test('inactive, changed or malformed boot responses and explicit denials end maintenance', async t => {
  let reply;
  const a = editor(t, () => reply());
  assert.equal(zoneDetails(response({ token: 'partial' }).data), false);
  for (reply of [() => response({ active: false }), () => response({ token: other }),
    () => response({ status: 'unknown' }), () => response({ occupied: undefined }),
    () => Promise.reject({ response: { status: 403 } })]) {
    a.claim(118, token);
    await a.tick(8000);
    assert.equal(a.current(), null);
  }
  await a.tick(30000);
  assert.equal(a.requests.length, 5);
});

test('hidden editors, changed logins and lost permissions release listeners and do not resume on their own', async t => {
  const a = editor(t);
  for (const field of ['current', 'view', 'manage']) {
    a.claim(118, token);
    a.session[field] = false;
    window.dispatchEvent(new Event('storage'));
    assert.equal(a.current(), null);
    a.session[field] = true;
  }
  a.claim(118, token);
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  a.claim(118, token);
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(a.current(), null);
  assert.equal(getEventListeners(document, 'visibilitychange').length, 0);
  for (const event of ['storage', 'pageshow', 'pagehide']) {
    assert.equal(getEventListeners(window, event).length, 0);
  }
  await a.tick(30000);
  assert.equal(a.requests.length, 0);
});

test('legacy starts do not contact a control endpoint the host never advertised', async t => {
  const a = editor(t);
  a.claim(118, null);
  await a.tick(30000);
  assert.equal(a.requests.length, 0);
});
