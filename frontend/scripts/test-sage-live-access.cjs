const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

// Run the actual Vue-side helpers without starting an API or a 3D renderer.
function compile(source) {
  const filename = path.join(__dirname, '../src', source);
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  });
  const script = new vm.Script(outputText, { filename });
  return (globals) => {
    const exports = {};
    script.runInNewContext({ exports, ...globals });
    return exports;
  };
}

const access = compile('app/user/server-admin-access.ts');
const loader = compile('views/sage/eqsage-loader.ts');
const none = { view: false, manage: false };
const viewer = { view: true, manage: false };
const operator = { view: true, manage: true };
const member = {
  connection_id: 8, read_all: false, write_all: false,
  read: ['eqemuserver/live-positions'], write: ['eqemuserver/live-action'],
};

async function live({ local = false, loopback = false, auth = true, user = { id: 2 }, grants = member, readOnly = false } = {}) {
  const requests = [];
  const deps = {
    vue: { observable: obj => obj },
    '@/app/api/spire-api': { SpireApi: { v1: () => ({
      get: async url => { requests.push(url); return { data: grants }; },
    }) } },
    '@/app/achievement-schema': { setAchievementConnection() {} },
    '@/app/env/app-env': { AppEnv: {
      isAppLocal: () => local,
      isLocalAuthEnabled: () => auth && local,
      isGithubAuthEnabled: () => auth && !local,
      isHostedReadOnlyModeEnabled: () => readOnly,
      isSpireInitialized: () => true,
      getEnv: () => local ? 'local' : 'production',
    } },
    '@/app/user/UserContext': { getAccessToken: () => user ? 'session' : '', getUser: async () => user },
    '@/routes': { ROUTE: {} },
  };
  const api = access({ require: name => deps[name] });
  await api.refreshServerAdminAccess();
  const admin = api.serverAdminAccess.grants;
  const result = await api.getSageLiveAccess(loopback);
  assert.equal(api.serverAdminAccess.grants, admin);
  if (!local && auth && !user?.is_admin) assert.equal(admin, null);
  assert.deepEqual(requests, auth && user ? ['permissions/me'] : []);
  return { ...result };
}

test('anonymous access requires a local installation and loopback', async () => {
  const guest = { user: null, auth: false };
  assert.deepEqual(await live({ ...guest, local: true, loopback: true }), operator);
  assert.deepEqual(await live({ ...guest, local: true }), none);
  assert.deepEqual(await live({ ...guest, loopback: true }), none);
  assert.deepEqual(await live({ user: null }), none);
});

test('hosted connection members need both grants for GM actions', async () => {
  assert.deepEqual(await live(), operator);
  assert.deepEqual(await live({ local: true }), operator);
  assert.deepEqual(await live({ grants: { ...member, write: null } }), viewer);
  assert.deepEqual(await live({ grants: { ...member, read: null } }), none);
  assert.deepEqual(await live({ grants: { ...member, read: ['eqemuserver/live'] } }), none);
  assert.deepEqual(await live({ grants: { ...member, read: null, write: null, read_all: true, write_all: true } }), operator);
  assert.deepEqual(await live({ grants: { ...member, read_all: 'false' } }), none);
  assert.deepEqual(await live({ grants: null }), none);
});

test('hosted sessions need a named connection and only local administrators may use the default', async () => {
  const grants = { ...member, connection_id: 0 };
  const user = { id: 1, is_admin: true };
  assert.deepEqual(await live({ grants }), none);
  assert.deepEqual(await live({ grants, user }), none);
  assert.deepEqual(await live({ grants, user, readOnly: true }), none);
  assert.deepEqual(await live({ grants, user, local: true }), operator);
  assert.deepEqual(await live({ user, grants: { ...member, read: null } }), none);
});

test('only local Sage sends a path to the file bridge', async () => {
  for (const [host, backend, local] of [
    ['spire.example', '', false], ['192.168.1.7', '', false],
    ['localhost', 'https://api.example', false], ['127.0.0.1', '', true], ['[::1]', '', true],
  ]) {
    const window = { location: new URL(`https://${host}/sage?sageEqDir=C:/EQ`) };
    const requests = [];
    const api = loader({
      window, URL, URLSearchParams, require: () => ({}),
      process: { env: { VUE_APP_BACKEND_BASE_URL: backend } },
      document: { scripts: [], getElementById() {}, createElement: () => ({}), head: { appendChild() {} } },
      localStorage: { setItem() {} },
      fetch: async url => { requests.push(url); return { ok: true, json: async () => ({ root: 'C:/EQ' }) }; },
    });
    await api.loadEqSageEmbed(() => true);
    assert.deepEqual(requests, local ? [`https://${host}/api/v1/app/sage-fs/validate`] : []);
    assert.equal(!!window.electronFS, local);
    api.releaseEqSageEmbed();
    assert.equal(window.electronFS, undefined);
  }
});
