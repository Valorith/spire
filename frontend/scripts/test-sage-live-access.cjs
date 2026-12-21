const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

// Run the actual Vue-side helpers without starting an API or a 3D renderer.
function compile(source) {
  const filename = path.join(__dirname, '../src', source);
  const code = fs.readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source.endsWith('.vue') ? code.match(/<script>([\s\S]*?)<\/script>/)[1] : code, {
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
const environment = compile('app/env/app-env.ts');
const loader = compile('views/sage/eqsage-loader.ts');
const sage = compile('views/sage/Sage.vue');
const spireApi = compile('app/api/spire-api.ts');
const authCallback = compile('views/AuthCallback.vue');
const sageSession = compile('views/sage/live-session.ts');
const userContext = compile('app/user/UserContext.ts');
const none = { view: false, manage: false };
const viewer = { view: true, manage: false };
const operator = { view: true, manage: true };
const member = {
  connection_id: 8, read_all: false, write_all: false,
  read: ['eqemuserver/live-positions'], write: ['eqemuserver/live-action'],
};
const scopedViewer = { ...viewer, readPrefixes: member.read };
const scopedOperator = { ...operator, readPrefixes: member.read };

test('the Game Editor scopes zone rows and lookups to one mounted connection', async () => {
  let reads = 0
  const deps = {
    '@/app/api': { ZoneApi: class {
      async listZones() {
        return { status: 200, data: [{ zoneidnumber: 1, short_name: ++reads === 1 ? 'first' : 'second' }] }
      }
    } },
    './api/spire-api': { SpireApi: { cfg: () => [] } },
    '@/app/api/spire-query-builder': { SpireQueryBuilder: class {
      orderBy() { return this }
      limit() { return this }
      get() { return {} }
    } },
  }
  const globals = { require: name => deps[name] || {} }
  deps['../../app/zones'] = compile('app/zones.ts')(globals)
  const view = sage(globals).default
  const mount = () => view.methods.getSpireBridge({}, { isCurrent: () => true }).Zones
  const a = mount()
  await a.getZones()
  const b = mount()
  assert.equal(b.isPreloaded(), false)
  assert.equal((await b.getZoneById(1)).short_name, 'second')
  assert.equal((await a.getZoneById(1)).short_name, 'first')
  assert.equal(b.zonesByShortName.first, undefined)
  assert.equal(deps['../../app/zones'].Zones.isPreloaded(), false)
  assert.equal(reads, 2)
})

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

test('startup shares environment discovery, retries a failed read and requires explicit setup state', async () => {
  let requests = 0;
  const redirects = [];
  const router = { push: async path => { redirects.push(path); } };
  const get = async () => {
    requests++;
    if (requests === 1) throw Error('offline');
    if (requests === 2) return { data: { data: {} } };
    return { data: { data: { env: 'production', is_spire_initialized: requests >= 4 } } };
  };
  const deps = {
    '../api/spire-api': { SpireApi: { v1: () => ({ get }) } },
    '@/routes': { ROUTE: { SPIRE_INITIALIZE: '/initialize', HOME: '/' } },
  };
  const { AppEnv } = environment({ require: name => deps[name] });
  assert.deepEqual(await Promise.all([AppEnv.init(), AppEnv.init(), AppEnv.init()]), [false, false, false]);
  assert.equal(requests, 2);
  AppEnv.routeCheckSpireInitialized({ fullPath: '/sage' }, router);
  assert.deepEqual(redirects, []);
  assert.equal(await AppEnv.init(), true);
  AppEnv.routeCheckSpireInitialized({ fullPath: '/sage' }, router);
  assert.deepEqual(redirects, ['/initialize']);
  await AppEnv.reload();
  AppEnv.routeCheckSpireInitialized({ fullPath: '/initialize' }, router);
  assert.deepEqual(redirects, ['/initialize', '/']);
});

test('a late environment or switched login gets its own Live permission snapshot', async () => {
  for (const local of [false, true]) {
    let ready = false, id = 7, reads = 0;
    const deps = {
      vue: { observable: obj => obj },
      '@/app/env/app-env': { AppEnv: {
        getEnv: () => ready ? (local ? 'desktop' : 'production') : undefined,
        init: async () => false,
        isLocalAuthEnabled: () => local, isGithubAuthEnabled: () => !local,
        isAppLocal: () => local, isHostedReadOnlyModeEnabled: () => false, isSpireInitialized: () => ready,
      } },
      '@/app/user/UserContext': { getAccessToken: () => String(id), getUser: async () => ({ id, is_admin: !local }) },
      '@/app/api/spire-api': { SpireApi: { v1: () => ({ get: async () => {
        reads++;
        return { data: id === 7 ? member : { ...member, write: null } };
      } }) } },
      '@/app/achievement-schema': { setAchievementConnection() {} },
      '@/routes': { ROUTE: {} },
    };
    const api = access({ require: name => deps[name] });
    await api.refreshServerAdminAccess();
    assert.equal(api.serverAdminAccess.grants, null);
    assert.deepEqual({ ...await api.getSageLiveAccess(true) }, none);
    assert.equal(reads, 0);
    ready = true;
    assert.deepEqual({ ...await api.getSageLiveAccess(true) }, scopedOperator);
    assert.equal(api.serverAdminAccess.grants, null);
    assert.equal(reads, 1);
    await api.refreshServerAdminAccess();
    assert.deepEqual({ ...await api.getSageLiveAccess(true) }, scopedOperator);
    assert.equal(reads, 2);
    id++;
    assert.deepEqual({ ...await api.getSageLiveAccess(true) }, scopedViewer);
    assert.equal(reads, 3);
  }
});

test('Live sign-in from an older tab leaves the replacement session intact', () => {
  let token = 'first', reloaded = 0;
  const window = { location: { href: '/sage', reload() { reloaded++; } } };
  const deps = {
    '@/app/user/UserContext': {
      getAccessToken: () => token, deleteAccessToken: () => { token = ''; }, reset() {},
    },
    '@/app/api/spire-api': { SpireApi: {
      getAxiosConfig: () => ({ token }), newAxiosWithConfig: () => ({ token }), reloadAxios() {},
    } },
    '@/routes': { ROUTE: { LOGIN: '/login' } },
  };
  const { createLiveSession } = sageSession({ window, require: name => deps[name] });
  const current = createLiveSession();
  assert.equal(current.isCurrent(), true);
  token = 'second';
  assert.equal(current.isCurrent(), false);
  assert.equal(current.getAxiosConfig().token, current.v1().token);
  current.signIn();
  assert.equal(reloaded, 1);
  assert.equal(token, 'second');
  assert.equal(window.location.href, '/sage');
  createLiveSession().signIn();
  assert.equal(token, '');
  assert.equal(window.location.href, '/login');
});

test('user lookup uses the shared HTTP client and never publishes a previous account', async () => {
  let token = 'first', reads = 0;
  const client = {};
  const deps = {
    '@/app/mutex': { Mutex: class { async lock() { return () => {}; } } },
    '../api/spire-api': { SpireApi: { cfg: () => [{}, '/api/v1', client], reloadAxios() {} } },
    '@/app/api': { MeApi: class {
      constructor(_, base, http) { assert.equal(http, client); }
      async me() {
        reads++;
        const user = { id: token, is_admin: token === 'first' };
        if (reads === 2) token = 'third';
        return { status: 200, data: user };
      }
    } },
  };
  const UserContext = userContext({
    location: { host: 'spire.example' }, Storage: {}, localStorage: { getItem: () => token },
    require: name => deps[name],
  }).default;
  assert.equal((await UserContext.getUser()).id, 'first');
  assert.equal(UserContext.isAdmin(), true);
  await UserContext.getUser();
  assert.equal(reads, 1);
  token = 'second';
  assert.equal(await UserContext.getUser(), null);
  assert.equal(UserContext.isAdmin(), false);
  assert.equal((await UserContext.getUser()).id, 'third');
  assert.equal(reads, 3);
});

test('hosted login consumes and removes the callback token, including during a rolling upgrade', () => {
  for (const [hash, query, expected] of [
    ['#jwt=from-fragment', { jwt: 'old' }, 'from-fragment'],
    ['', { jwt: 'from-query' }, 'from-query'],
    ['', {}, null],
    ['', { jwt: ['ambiguous', 'value'] }, null],
  ]) {
    const calls = [];
    const window = {
      location: { pathname: '/fe-auth-callback' },
      history: { replaceState: (_, __, path) => calls.push(path) },
      close: () => calls.push('close'),
    };
    const deps = {
      '@/app/user/UserContext': { reset: () => calls.push('reset'), storeAccessToken: token => calls.push(token) },
      '@/app/api/spire-api': { SpireApi: { reloadAxios: () => calls.push('reload') } },
    };
    const view = authCallback({ window, URLSearchParams, require: name => deps[name] }).default;
    view.mounted.call({ $route: { hash, query } });
    assert.deepEqual(calls, ['/fe-auth-callback', ...(expected ? ['reset', expected, 'reload', 'close'] : [])]);
  }
});

test('expired sessions clear only the matching sign-in and preserve the HTTP rejection', async () => {
  for (const [status, detail, sent, expired] of [
    [401, 'Session expired', 'current', true],
    [422, 'Code=401, message=invalid or expired jwt', 'current', true],
    [401, 'Session expired', 'previous', false],
    [401, 'Session expired', '', false],
    [403, 'Forbidden', 'current', false],
    [422, 'Invalid command', 'current', false],
  ]) {
    let rejected, cleared = false, reset = false;
    const window = { location: { origin: 'https://spire.example', href: '/sage' } };
    const deps = {
      axios: { create: () => ({ interceptors: { request: { use() {} }, response: {
        use(resolve, reject) { if (reject) rejected = reject; },
      } } }) },
      '@/app/user/UserContext': {
        getAccessToken: () => 'current',
        deleteAccessToken: () => { cleared = true; },
        reset: () => { reset = true; },
      },
      '@/routes': { ROUTE: { LOGIN: '/login' } },
    };
    spireApi({ window, process: { env: { NODE_ENV: 'production' } }, require: name => deps[name] });
    const error = { config: { headers: sent ? { Authorization: 'Bearer ' + sent } : {} }, response: { status, data: { error: detail } } };
    await assert.rejects(rejected(error), failure => failure === error);
    assert.equal(cleared, expired);
    assert.equal(reset, expired);
    assert.equal(window.location.href, expired ? '/login' : '/sage');
  }
});

test('hosted connection members need both grants for GM actions', async () => {
  assert.deepEqual(await live(), scopedOperator);
  assert.deepEqual(await live({ readOnly: true }), scopedViewer);
  assert.deepEqual(await live({ grants: { ...member, read_all: true, write_all: true }, readOnly: true }), viewer);
  assert.deepEqual(await live({ local: true }), scopedOperator);
  assert.deepEqual(await live({ grants: { ...member, write: null } }), scopedViewer);
  assert.deepEqual(await live({ grants: { ...member, read: null } }), none);
  assert.deepEqual(await live({ grants: { ...member, read: ['eqemuserver/live'] } }), none);
  assert.deepEqual(await live({ grants: { ...member, read: null, write: null, read_all: true, write_all: true } }), operator);
  assert.deepEqual(await live({ grants: { ...member, read_all: 'false' } }), none);
  assert.deepEqual(await live({ grants: null }), none);
});

test('scoped Live reads follow the connection even for admins with all writes', async () => {
  const read = [...member.read, 'doors', 'objects'];
  const user = { id: 1, is_admin: true };
  assert.deepEqual(await live({ user, grants: { ...member, read, write_all: true } }),
    { ...operator, readPrefixes: read });
  assert.deepEqual(await live({ user, grants: { ...member, read: ['doors'] } }), none);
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

test('editor revisions match the CSS, allow a custom host, and retry with a single bridge', async () => {
  const entries = [], links = [];
  let validations = 0;
  const window = {
    location: new URL('http://localhost/game-editor?sageEqDir=C:/EQ&sageCacheBust=a%26b%23c'),
    __SPIRE_EQSAGE_EMBED_URL__: 'https://static.example/tools/game/',
  };
  const api = loader({
    window, URL, URLSearchParams, process: { env: {} }, __SPIRE_EDITOR_REVISION__: 'build123',
    require(name) {
      if (name.startsWith('https://')) entries.push(name);
      return { AppEnv: { isAppLocal: () => true } };
    },
    document: {
      getElementById: () => links[0],
      createElement: () => ({ getAttribute(key) { return this[key]; }, remove() { links.pop(); } }),
      head: { appendChild(link) { links.push(link); link.onload(); } },
    },
    localStorage: { setItem() {} },
    fetch: async () => { validations++; return { ok: true, json: async () => ({ root: 'C:/EQ' }) }; },
  });
  const load = api.createEqSageLoader(() => true);
  await load();
  assert.equal(entries[0], 'https://static.example/tools/game/eqsage-embed.js?v=embed-a%26b%23c-build123');
  assert.equal(links[0].href, entries[0].replace('.js?', '.css?'));
  const retry = await load(true);
  assert.equal(entries.length, 2);
  assert.notEqual(entries[1], entries[0]);
  assert.equal(links.length, 1);
  assert.equal(links[0].href, entries[1].replace('.js?', '.css?'));
  assert.equal(validations, 1);
  retry.markReady();
  api.releaseEqSageEmbed();
  assert.equal(links.length, 0);
  await api.createEqSageLoader(() => true)();
  assert.equal(entries[2], entries[1]);
  api.releaseEqSageEmbed();
  window.location.searchParams.set('sageCacheBust', 'new');
  await api.createEqSageLoader(() => true)();
  assert.match(entries[3], /embed-new-build123$/);
  api.releaseEqSageEmbed();
});

test('only local Sage sends a path to the file bridge', async () => {
  for (const [host, backend, local, localInstallation = true] of [
    ['spire.example', '', false], ['192.168.1.7', '', false],
    ['localhost', 'https://api.example', false], ['127.0.0.1', '', true], ['[::1]', '', true],
    ['127.0.0.1', '', false, false], ['localhost', '', false, false], ['[::1]', '', false, false],
  ]) {
    const window = { location: new URL(`https://${host}/sage?sageEqDir=C:/EQ`) };
    const requests = [];
    const api = loader({
      window, URL, URLSearchParams, require: () => ({ AppEnv: { isAppLocal: () => localInstallation } }),
      process: { env: { VUE_APP_BACKEND_BASE_URL: backend } },
      document: { createElement: () => ({ remove() {} }), head: { appendChild(link) { link.onload(); } } },
      localStorage: { setItem() {} },
      fetch: async url => { requests.push(url); return { ok: true, json: async () => ({ root: 'C:/EQ' }) }; },
    });
    const load = api.createEqSageLoader(() => true);
    await load();
    assert.deepEqual(requests, local ? [`https://${host}/api/v1/app/sage-fs/validate`] : []);
    assert.equal(!!window.electronFS, local);
    api.releaseEqSageEmbed();
    assert.equal(window.electronFS, undefined);
  }
});

test('Sage recovers the environment before capturing a session, Live grants or local files', async () => {
  for (const mode of ['desktop', 'production', 'unavailable', 'left']) {
    const window = { location: new URL('https://localhost/sage?sageEqDir=C:/EQ'), setTimeout() {} };
    const requests = [];
    let finish, captured, bridge, attempts = 0;
    const ready = new Promise(resolve => { finish = resolve; });
    const get = async () => {
      if (!attempts++) throw Error('failed route bootstrap');
      await ready;
      if (mode === 'unavailable') throw Error('environment unavailable');
      const env = mode === 'left' ? 'desktop' : mode;
      return { data: { data: { env, is_spire_initialized: true, settings: [] } } };
    };
    const deps = {
      vue: { observable: obj => obj },
      '../api/spire-api': { SpireApi: { v1: () => ({ get }) } },
      '@/app/user/UserContext': { deleteAccessToken() {} },
      '@/routes': { ROUTE: {} },
      '@/app/achievement-schema': { setAchievementConnection() {} },
      '../../app/navbar': { Navbar: { collapse() {} } },
      '../../app/zones': { Zones: class {} },
      './live-session': { createLiveSession() { captured = AppEnv.getEnv(); return { isCurrent: () => true }; } },
    };
    class HTMLElement {}
    const globals = {
      window, URL, URLSearchParams, HTMLElement, process: { env: {} },
      require: name => deps[name] || (name.includes('/eqsage-embed.js') ? {
        mountSpireZoneEditor: (_, options) => { bridge = options.spireBridge; },
      } : {}),
      document: { createElement: () => ({ remove() {} }), head: { appendChild(link) { link.onload(); } } },
      localStorage: { setItem() {} },
      fetch: async url => { requests.push(url); return { ok: true, json: async () => ({ root: 'C:/EQ' }) }; },
    };
    const { AppEnv } = deps['@/app/env/app-env'] = environment(globals);
    deps['./eqsage-loader'] = loader(globals);
    deps['@/app/user/server-admin-access'] = access(globals);
    const navigation = deps['@/app/user/server-admin-access'].refreshServerAdminAccess();
    const view = sage(globals).default;
    const vm = { ...view.data(), ...view.methods, $refs: { 'sage-root': new HTMLElement() } };
    const loading = view.mounted.call(vm);
    await Promise.resolve();
    assert.deepEqual(requests, []);
    if (mode === 'left') vm.tornDown = true;
    finish();
    await Promise.all([loading, navigation]);
    assert.equal(vm.loadError, '');
    assert.equal(attempts, 2);
    assert.equal(captured, ['desktop', 'production'].includes(mode) ? mode : undefined);
    assert.equal(bridge?.mayViewLivePositions(), mode === 'left' ? undefined : mode === 'desktop');
    assert.deepEqual(requests, mode === 'desktop' ? ['https://localhost/api/v1/app/sage-fs/validate'] : []);
    assert.equal(!!window.electronFS, mode === 'desktop');
    deps['./eqsage-loader'].releaseEqSageEmbed();
  }
});
