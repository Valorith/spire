const http = require('http');
const fs = require('fs');
const path = require('path');
const { editPreview, validCopyTables, hasPointNumber, advancePath } = require('./sage-preview-edits');
const crypto = require('crypto');
const execFile = require('util').promisify(require('child_process').execFile);

const defaultDistRoot = path.resolve(__dirname, '..', 'frontend', 'dist');
const defaultIndexPath = path.join(defaultDistRoot, 'index.html');
const defaultChangelogPath = path.resolve(__dirname, '..', 'CHANGELOG.md');
const defaultPackagePath = path.resolve(__dirname, '..', 'package.json');
const repoRoot = path.resolve(__dirname, '..');
const builtZoneDataPath = path.join(defaultDistRoot, 'eqsage-embed', 'static', 'zoneData.json');
// API-only runs can use the same zone catalog before the UI is built.
const defaultZoneDataPath = fs.existsSync(builtZoneDataPath)
  ? builtZoneDataPath
  : path.join(repoRoot, 'frontend', 'eqsage-embed', 'public', 'static', 'zoneData.json');

const mimeTypes = {
  '.css' : 'text/css; charset=utf-8',
  '.gif' : 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico' : 'image/x-icon',
  '.jpg' : 'image/jpeg',
  '.js'  : 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map' : 'application/json; charset=utf-8',
  '.png' : 'image/png',
  '.svg' : 'image/svg+xml',
  '.txt' : 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const clone = (value) => JSON.parse(JSON.stringify(value));

const readPreviewEnvFile = (filePath) => {
  if (!fs.existsSync(filePath)) {
    return {};
  }

  return fs
    .readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .reduce((env, line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) {
        return env;
      }
      const separatorIndex = trimmed.indexOf('=');
      if (separatorIndex === -1) {
        return env;
      }
      const key = trimmed.slice(0, separatorIndex).trim();
      let value = trimmed.slice(separatorIndex + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (key) {
        env[key] = value;
      }
      return env;
    }, {});
};

const getPreviewEnv = () => ({
  ...readPreviewEnvFile(path.join(repoRoot, '.env')),
  ...readPreviewEnvFile(path.join(repoRoot, '.env.debug.host')),
  ...process.env,
});

const readZoneData = (zoneDataPath = defaultZoneDataPath) =>
  fs.existsSync(zoneDataPath)
    ? JSON.parse(fs.readFileSync(zoneDataPath, 'utf8'))
    : [];

const readPreviewChangelog = (changelogPath = defaultChangelogPath) =>
  fs.existsSync(changelogPath)
    ? fs.readFileSync(changelogPath, 'utf8')
    : '## Preview Build\n\nThe local Sage preview server is running without a full backend.';

const readPreviewVersion = (packagePath = defaultPackagePath) => {
  if (!fs.existsSync(packagePath)) {
    return '0.0.0';
  }

  try {
    return JSON.parse(fs.readFileSync(packagePath, 'utf8')).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
};

const coercePreviewValue = (value) => {
  if (value === undefined || value === null) {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  const trimmed = `${value}`.trim();
  if (trimmed === '') {
    return trimmed;
  }
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  return trimmed;
};

const normalizeLookupKey = (value = '') =>
  `${value}`.replace(/[^a-z0-9]/gi, '').toLowerCase();

const fallbackPngBuffer = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00,
  0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00,
  0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
  0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63,
  0x68, 0x68, 0x68, 0x00, 0x00, 0x03, 0x04, 0x01, 0x81, 0x4b, 0xd3,
  0xd2, 0x10, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

const usePreviewPlaceholderTextures =
  process.env.SAGE_PREVIEW_PLACEHOLDER_TEXTURES === '1' ||
  process.env.SAGE_PREVIEW_FULL_TEXTURES === '0';

const getTextureMimeType = (name = '') =>
  /\.(jpe?g)$/i.test(name) ? 'image/jpeg' : 'image/png';

const isIgnorableMissingTexture = (name) => /^m000\d+$/i.test(`${name ?? ''}`);

const textureBaseName = (value) =>
  `${value ?? ''}`
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .at(-1) || '';

const getTextureCandidates = (rawName) => {
  const base = textureBaseName(rawName).toLowerCase().replace(/\.\w+$/, '');
  if (!base) {
    return [];
  }

  return [
    base,
    base.replace(/-/g, '_'),
    base.replace(/_/g, '-'),
    base.replace(/[^a-z0-9]/g, ''),
  ].filter((candidate, index, candidates) => candidate && candidates.indexOf(candidate) === index);
};

const readPreviewTexture = async (root, rawName, cache) => {
  const textureRoot = path.join(root, 'eqsage', 'textures');
  for (const candidate of getTextureCandidates(rawName)) {
    for (const extension of ['png', 'jpg', 'jpeg']) {
      const fileName = `${candidate}.${extension}`;
      const filePath = path.join(textureRoot, fileName);
      const cached = cache?.read(filePath);
      if (cached !== undefined) {
        if (Buffer.isBuffer(cached)) return { data: cached, fileName };
        continue;
      }
      const data = await fs.promises.readFile(filePath).catch((error) => {
        if (error.code === 'ENOENT') {
          return null;
        }
        throw error;
      });
      if (data) {
        return { data, fileName };
      }
    }
  }

  if (isIgnorableMissingTexture(rawName)) {
    return { data: fallbackPngBuffer, fileName: `${rawName}.png` };
  }

  return null;
};

const hydratePreviewGlbImages = async (root, data, cache) => {
  if (
    data.length < 20 ||
    data[0] !== 0x67 ||
    data[1] !== 0x6c ||
    data[2] !== 0x54 ||
    data[3] !== 0x46 ||
    data.readUInt32LE(4) !== 2
  ) {
    return data;
  }

  const chunks = [];
  let jsonChunk = null;
  let offset = 12;
  while (offset + 8 <= data.length) {
    const length = data.readUInt32LE(offset);
    const type = data.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + length;
    if (end > data.length) {
      return data;
    }
    const chunk = { type, data: data.subarray(start, end) };
    chunks.push(chunk);
    if (type === 0x4e4f534a) {
      jsonChunk = chunk;
    }
    offset = end;
  }

  if (!jsonChunk) {
    return data;
  }

  const gltf = JSON.parse(jsonChunk.data.toString('utf8').replace(/\0+$/g, '').trimEnd());
  let binChunk = chunks.find((chunk) => chunk.type === 0x004e4942);
  if (!binChunk) {
    binChunk = { type: 0x004e4942, data: Buffer.alloc(0) };
    chunks.push(binChunk);
  }

  gltf.buffers = gltf.buffers?.length ? gltf.buffers : [{ byteLength: 0 }];
  gltf.bufferViews = gltf.bufferViews ?? [];
  const binParts = [binChunk.data];
  // Older zone caches can reference one image thousands of times across
  // prop materials. Store its bytes once per response, even on a cache miss.
  const imageViews = new Map();
  let binLength = binChunk.data.length;
  let hydrated = false;

  for (const image of gltf.images ?? []) {
    if (image.uri || image.bufferView !== undefined) {
      continue;
    }

    const textureName = image.name ?? image.extras?.name;
    const key = textureBaseName(textureName).toLowerCase().replace(/\.\w+$/, '');
    if (imageViews.has(key)) {
      const view = imageViews.get(key);
      if (view) Object.assign(image, view);
      continue;
    }
    const texture = usePreviewPlaceholderTextures
      ? { data: fallbackPngBuffer, fileName: `${textureName ?? 'texture'}.png` }
      : await readPreviewTexture(root, textureName, cache);
    if (!texture) {
      imageViews.set(key, null);
      continue;
    }

    const mimeType = getTextureMimeType(texture.fileName);
    const padLength = (4 - (binLength % 4)) % 4;
    if (padLength) {
      binParts.push(Buffer.alloc(padLength));
      binLength += padLength;
    }

    const byteOffset = binLength;
    binParts.push(texture.data);
    binLength += texture.data.length;

    const view = { bufferView: gltf.bufferViews.length, mimeType };
    imageViews.set(key, view);
    Object.assign(image, view);
    delete image.uri;
    gltf.bufferViews.push({
      buffer    : 0,
      byteLength: texture.data.length,
      byteOffset,
      name      : `${textureName ?? 'texture'}_image`,
    });
    hydrated = true;
  }

  if (!hydrated) {
    return data;
  }

  const finalPadLength = (4 - (binLength % 4)) % 4;
  if (finalPadLength) {
    binParts.push(Buffer.alloc(finalPadLength));
    binLength += finalPadLength;
  }
  binChunk.data = Buffer.concat(binParts, binLength);
  gltf.buffers[0].byteLength = binLength;

  const jsonData = Buffer.from(JSON.stringify(gltf), 'utf8');
  const paddedJsonLength = Math.ceil(jsonData.length / 4) * 4;
  const totalLength = 12 + chunks.reduce(
    (sum, chunk) => sum + 8 + (chunk === jsonChunk ? paddedJsonLength : chunk.data.length),
    0
  );
  const output = Buffer.alloc(totalLength);
  data.copy(output, 0, 0, 12);
  output.writeUInt32LE(totalLength, 8);

  let writeOffset = 12;
  for (const chunk of chunks) {
    if (chunk === jsonChunk) {
      output.writeUInt32LE(paddedJsonLength, writeOffset);
      output.writeUInt32LE(chunk.type, writeOffset + 4);
      output.fill(0x20, writeOffset + 8, writeOffset + 8 + paddedJsonLength);
      jsonData.copy(output, writeOffset + 8);
      writeOffset += 8 + paddedJsonLength;
      continue;
    }

    output.writeUInt32LE(chunk.data.length, writeOffset);
    output.writeUInt32LE(chunk.type, writeOffset + 4);
    chunk.data.copy(output, writeOffset + 8);
    writeOffset += 8 + chunk.data.length;
  }

  return output;
};

const getEntityFieldName = (entity, field) => {
  if (Object.prototype.hasOwnProperty.call(entity, field)) {
    return field;
  }
  const normalizedField = normalizeLookupKey(field);
  return (
    Object.keys(entity).find(
      (key) => normalizeLookupKey(key) === normalizedField
    ) ?? field
  );
};

const getEntityValue = (entity, field) => entity[getEntityFieldName(entity, field)];

const parseQueryClause = (clause) => {
  const operators = [
    ['_notlike_', 'notlike'],
    ['_like_', 'like'],
    ['_gte_', 'gte'],
    ['_lte_', 'lte'],
    ['_gt_', 'gt'],
    ['_lt_', 'lt'],
    ['_ne_', 'ne'],
    ['__', 'eq'],
  ];

  for (const [token, operator] of operators) {
    const tokenIndex = clause.indexOf(token);
    if (tokenIndex === -1) {
      continue;
    }
    return {
      field   : clause.slice(0, tokenIndex),
      operator,
      value   : clause.slice(tokenIndex + token.length),
    };
  }

  return {
    field   : clause,
    operator: 'eq',
    value   : '',
  };
};

// Mirror splitWhereFilters in internal/database/http_query.go for both
// where and whereOr. Only a period or another backslash can be escaped.
const parseQueryClauses = (raw = '') => {
  const filters = [];
  let filter = '';
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\' && (raw[i + 1] === '.' || raw[i + 1] === '\\')) {
      filter += raw[++i];
    } else if (raw[i] === '.') {
      if (filter) filters.push(filter);
      filter = '';
    } else {
      filter += raw[i];
    }
  }
  if (filter) filters.push(filter);
  return filters.map(parseQueryClause).filter(({ field }) => !!field);
};

const matchesClause = (entity, clause) => {
  const actual = coercePreviewValue(getEntityValue(entity, clause.field));
  const expected = coercePreviewValue(clause.value);

  switch (clause.operator) {
    case 'like':
      return `${actual ?? ''}`.toLowerCase().includes(`${expected ?? ''}`.toLowerCase());
    case 'notlike':
      return !`${actual ?? ''}`.toLowerCase().includes(`${expected ?? ''}`.toLowerCase());
    case 'ne':
      return actual !== expected;
    case 'gt':
      return actual > expected;
    case 'gte':
      return actual >= expected;
    case 'lt':
      return actual < expected;
    case 'lte':
      return actual <= expected;
    case 'eq':
    default:
      return actual === expected;
  }
};

const applyQuery = (collection, searchParams) => {
  const whereClauses = parseQueryClauses(searchParams.get('where') || '');
  const whereOrClauses = parseQueryClauses(searchParams.get('whereOr') || '');
  const orderByFields = (searchParams.get('orderBy') || '')
    .split('.')
    .filter(Boolean);
  const limit = Number(searchParams.get('limit') || 0);
  const page = Number(searchParams.get('page') || 0);

  let result = [...collection];

  if (whereClauses.length > 0 || whereOrClauses.length > 0) {
    result = result.filter((entry) => {
      const matchesWhere =
        whereClauses.length > 0 &&
        whereClauses.every((clause) => matchesClause(entry, clause));
      const matchesWhereOr =
        whereOrClauses.length > 0 &&
        whereOrClauses.some((clause) => matchesClause(entry, clause));
      return matchesWhere || matchesWhereOr;
    });
  }

  if (orderByFields.length > 0) {
    const direction = searchParams.get('orderDirection')?.toLowerCase() === 'desc' ? -1 : 1;
    result.sort((left, right) => {
      for (const field of orderByFields) {
        const a = coercePreviewValue(getEntityValue(left, field));
        const b = coercePreviewValue(getEntityValue(right, field));
        if (a === b) {
          continue;
        }
        return a > b ? direction : -direction;
      }
      return 0;
    });
  }

  if (limit > 0) {
    const start = page > 0 ? page * limit : 0;
    result = result.slice(start, start + limit);
  }

  return result;
};

const getWhereValue = (searchParams, ...fields) => {
  const fieldKeys = fields.map((field) => normalizeLookupKey(field));
  const clauses = parseQueryClauses(searchParams.get('where') || '');
  const match = clauses.find(
    (clause) =>
      clause.operator === 'eq' &&
      fieldKeys.includes(normalizeLookupKey(clause.field))
  );
  return match?.value;
};

const getWhereNumber = (searchParams, ...fields) => {
  const value = getWhereValue(searchParams, ...fields);
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue : null;
};

const normalizeZoneShortName = (value) => {
  const zone = `${value ?? ''}`.trim().toLowerCase();
  return /^[a-z0-9_]+$/.test(zone) ? zone : null;
};

const sqlString = (value) =>
  `'${`${value ?? ''}`.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;

const mysqlEscapes = { '0': '\0', n: '\n', t: '\t', '\\': '\\' };
const coerceMysqlValue = (value) => {
  if (value === undefined || value === null || value === 'NULL' || value === '\\N') {
    return null;
  }
  if (/^-?\d+(\.\d+)?$/.test(value)) {
    return Number(value);
  }
  return value.replace(/\\([0nt\\])/g, (_, escaped) => mysqlEscapes[escaped]);
};

const parseMysqlRows = (stdout, columns) => {
  const output = stdout.replace(/\r?\n$/, '');
  if (!output) {
    return [];
  }

  return output.split(/\r?\n/).map((line) => {
    const values = line.split('\t');
    return columns.reduce((row, column, index) => {
      row[column] = coerceMysqlValue(values[index]);
      return row;
    }, {});
  });
};

class IncompletePreviewResult extends Error {}

const runMysqlRows = async (config, columns, sql, execute) => {
  // On Windows mysql can exit successfully with the last block of its pipe
  // missing, even at a row boundary. Only cache a complete result set.
  const args = [
    '--batch',
    '--unbuffered',
    '--skip-column-names',
    '--default-character-set=utf8mb4',
    `--host=${config.host}`,
    `--port=${config.port}`,
    `--user=${config.user}`,
    config.database,
    '--execute',
    `${sql}; SELECT 'spire_result_end'`,
  ];
  const options = {
    env        : { ...process.env, MYSQL_PWD: config.password ?? '' },
    maxBuffer  : 24 * 1024 * 1024,
    windowsHide: true,
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const { stdout } = await execute(config.command, args, options);
    const end = /(?:^|\r?\n)spire_result_end\r?\n?$/.exec(stdout);
    if (end) return parseMysqlRows(stdout.slice(0, end.index), columns);
  }
  throw new IncompletePreviewResult('Incomplete MySQL preview data after three attempts');
};

const buildMysqlPreviewConfig = (env = getPreviewEnv()) => {
  const enabled =
    env.SAGE_PREVIEW_USE_DB === '1' ||
    env.SAGE_PREVIEW_USE_EQEMU_DB === '1';
  if (!enabled) {
    return null;
  }

  return {
    command : env.SAGE_PREVIEW_MYSQL_PATH || env.MYSQL_PATH || 'mysql',
    database: env.SAGE_PREVIEW_EQEMU_DB_DATABASE || env.MYSQL_EQEMU_DATABASE || 'peq',
    host    : env.SAGE_PREVIEW_EQEMU_DB_HOST || env.MYSQL_EQEMU_HOST || '127.0.0.1',
    password: env.SAGE_PREVIEW_EQEMU_DB_PASSWORD || env.MYSQL_EQEMU_PASSWORD || '',
    port    : Number(env.SAGE_PREVIEW_EQEMU_DB_PORT || env.MYSQL_EQEMU_PORT || 3307),
    user    : env.SAGE_PREVIEW_EQEMU_DB_USERNAME || env.MYSQL_EQEMU_USERNAME || 'eqemu',
  };
};

const DB_DOOR_COLUMNS = [
  'id',
  'doorid',
  'zone',
  'version',
  'name',
  'pos_y',
  'pos_x',
  'pos_z',
  'heading',
  'opentype',
  'guild',
  'lockpick',
  'keyitem',
  'nokeyring',
  'triggerdoor',
  'triggertype',
  'disable_timer',
  'doorisopen',
  'door_param',
  'dest_zone',
  'dest_instance',
  'dest_x',
  'dest_y',
  'dest_z',
  'dest_heading',
  'invert_state',
  'incline',
  'size',
  'buffer',
  'client_version_mask',
  'is_ldon_door',
  'close_timer_ms',
  'dz_switch_id',
  'min_expansion',
  'max_expansion',
  'content_flags',
  'content_flags_disabled',
];

const DB_SPAWN_COLUMNS = [
  'spawn_id',
  'spawngroup_id',
  'spawn_zone',
  'spawn_version',
  'spawn_x',
  'spawn_y',
  'spawn_z',
  'spawn_heading',
  'respawntime',
  'variance',
  'pathgrid',
  'path_when_zone_idle',
  'condition_id',
  'cond_value',
  'animation',
  'spawn_min_expansion',
  'spawn_max_expansion',
  'spawn_content_flags',
  'spawn_content_flags_disabled',
  'entry_spawngroup_id',
  'npc_id',
  'chance',
  'condition_value_filter',
  'min_time',
  'max_time',
  'entry_min_expansion',
  'entry_max_expansion',
  'entry_content_flags',
  'entry_content_flags_disabled',
  'npc_type_id',
  'npc_name',
  'npc_lastname',
  'npc_level',
  'npc_race',
  'npc_class',
  'npc_bodytype',
  'npc_gender',
  'npc_face',
  'npc_texture',
  'npc_helmtexture',
  'npc_luclin_hairstyle',
  'npc_luclin_haircolor',
  'npc_luclin_beard',
  'npc_luclin_beardcolor',
  'npc_size',
  'npc_runspeed',
  'npc_findable',
  'npc_trackable',
  'npc_version',
  'npc_model',
];

const DB_GRID_ENTRY_COLUMNS = [
  'gridid',
  'zoneid',
  'number',
  'x',
  'y',
  'z',
  'heading',
  'pause',
  'centerpoint',
];

const DB_GRID_COLUMNS = [
  'id',
  'zoneid',
  'type',
  'type_2',
];

const normalizeDbSpawnRows = (rows) => {
  const spawnsById = new Map();
  for (const row of rows) {
    if (!spawnsById.has(row.spawn_id)) {
      spawnsById.set(row.spawn_id, {
        _condition            : row.condition_id ?? 0,
        animation             : row.animation ?? 0,
        cond_value            : row.cond_value ?? 1,
        content_flags         : row.spawn_content_flags,
        content_flags_disabled: row.spawn_content_flags_disabled,
        heading               : row.spawn_heading ?? 0,
        id                    : row.spawn_id,
        max_expansion         : row.spawn_max_expansion ?? -1,
        min_expansion         : row.spawn_min_expansion ?? -1,
        path_when_zone_idle   : row.path_when_zone_idle ?? 0,
        pathgrid              : row.pathgrid ?? 0,
        respawntime           : row.respawntime ?? 0,
        spawnentries          : [],
        spawngroup_id         : row.spawngroup_id,
        variance              : row.variance ?? 0,
        version               : row.spawn_version ?? 0,
        x                     : row.spawn_x ?? 0,
        y                     : row.spawn_y ?? 0,
        z                     : row.spawn_z ?? 0,
        zone                  : row.spawn_zone,
      });
    }

    if (!row.npc_id) {
      continue;
    }

    spawnsById.get(row.spawn_id).spawnentries.push({
      chance                : row.chance ?? 0,
      condition_value_filter: row.condition_value_filter ?? 1,
      content_flags         : row.entry_content_flags,
      content_flags_disabled: row.entry_content_flags_disabled,
      max_expansion         : row.entry_max_expansion ?? -1,
      max_time              : row.max_time ?? 0,
      min_expansion         : row.entry_min_expansion ?? -1,
      min_time              : row.min_time ?? 0,
      npc_id                : row.npc_id,
      npc_type              : row.npc_type_id
        ? {
          bodytype   : row.npc_bodytype ?? 1,
          class      : row.npc_class ?? 0,
          findable   : row.npc_findable ?? 0,
          gender     : row.npc_gender ?? 0,
          face       : row.npc_face ?? 0,
          helmtexture: row.npc_helmtexture ?? 0,
          luclin_hairstyle: row.npc_luclin_hairstyle ?? 0,
          luclin_haircolor: row.npc_luclin_haircolor ?? 255,
          luclin_beard: row.npc_luclin_beard ?? 255,
          luclin_beardcolor: row.npc_luclin_beardcolor ?? 255,
          id         : row.npc_type_id,
          lastname   : row.npc_lastname ?? '',
          level      : row.npc_level ?? 0,
          model      : row.npc_model ?? 0,
          name       : row.npc_name ?? '',
          race       : row.npc_race ?? 0,
          runspeed   : row.npc_runspeed ?? 0,
          size       : row.npc_size ?? 0,
          texture    : row.npc_texture ?? 0,
          trackable  : row.npc_trackable ?? 0,
          version    : row.npc_version ?? 0,
        }
        : null,
      spawngroup_id: row.entry_spawngroup_id ?? row.spawngroup_id,
    });
  }
  return [...spawnsById.values()];
};

const createPreviewDatabaseBridge = (env = getPreviewEnv(), execute = execFile) => {
  const config = buildMysqlPreviewConfig(env);
  if (!config) {
    return null;
  }

  const cache = new Map();
  const ttlMs = Number(env.SAGE_PREVIEW_DB_CACHE_MS || 15_000);
  const cached = (key, loader) => {
    const existing = cache.get(key);
    if (existing && Date.now() - existing.createdAt < ttlMs) {
      return existing.promise;
    }
    const promise = loader().catch((error) => {
      if (cache.get(key)?.promise === promise) cache.delete(key);
      throw error;
    });
    cache.set(key, {
      createdAt: Date.now(),
      promise,
    });
    return promise;
  };

  const query = (columns, sql) => runMysqlRows(config, columns, sql, execute);
  // A null zone requests a cross-zone list. Keep scoped reads in SQL so
  // opening a path never loads the rest of the database.
  const pathQuery = (zoneId, key, columns, select, order) => {
    if (zoneId !== null && (!Number.isSafeInteger(zoneId) || zoneId <= 0)) return null;
    const where = zoneId === null ? '' : ` WHERE zoneid = ${zoneId}`;
    return cached(`${key}:${zoneId}`, () => query(columns, `${select}${where} ORDER BY zoneid, ${order}`));
  };

  return {
    async loadDoors(zone, version) {
      const zoneShortName = normalizeZoneShortName(zone);
      const zoneVersion = Number.isFinite(Number(version)) ? Number(version) : 0;
      if (!zoneShortName) {
        return null;
      }
      return cached(`doors:${zoneShortName}:${zoneVersion}`, () =>
        query(
          DB_DOOR_COLUMNS,
          `SELECT ${DB_DOOR_COLUMNS.join(', ')}
             FROM doors
            WHERE zone = ${sqlString(zoneShortName)}
              AND version = ${zoneVersion}
            ORDER BY doorid, id`
        )
      );
    },

    async loadGridEntries(zoneId) {
      return pathQuery(zoneId, 'grid_entries', DB_GRID_ENTRY_COLUMNS,
        'SELECT gridid, zoneid, number, x, y, z, heading, pause, centerpoint FROM grid_entries', 'gridid, number');
    },

    async loadGrids(zoneId) {
      return pathQuery(zoneId, 'grids', DB_GRID_COLUMNS,
        'SELECT id, zoneid, type, type2 AS type_2 FROM grid', 'id');
    },

    async loadGrid(gridId, zoneId) {
      const id = Number(gridId);
      if (!Number.isFinite(id) || id <= 0) {
        return null;
      }
      const zone = Number.isSafeInteger(zoneId) ? ` AND zoneid = ${zoneId}` : '';
      return cached(`grid:${id}:${zoneId}`, async () => {
        const rows = await query(
          DB_GRID_COLUMNS,
          `SELECT id, zoneid, type, type2 AS type_2
             FROM grid
            WHERE id = ${id}${zone}
            LIMIT 1`
        );
        return rows[0] ?? null;
      });
    },

    async loadSpawns(zone, version) {
      const zoneShortName = normalizeZoneShortName(zone);
      const zoneVersion = Number.isFinite(Number(version)) ? Number(version) : 0;
      if (!zoneShortName) {
        return null;
      }
      const rows = await cached(`spawns:${zoneShortName}:${zoneVersion}`, () =>
        query(
          DB_SPAWN_COLUMNS,
          `SELECT
             s.id AS spawn_id,
             s.spawngroupID AS spawngroup_id,
             s.zone AS spawn_zone,
             s.version AS spawn_version,
             s.x AS spawn_x,
             s.y AS spawn_y,
             s.z AS spawn_z,
             s.heading AS spawn_heading,
             s.respawntime,
             s.variance,
             s.pathgrid,
             s.path_when_zone_idle,
             s._condition AS condition_id,
             s.cond_value,
             s.animation,
             s.min_expansion AS spawn_min_expansion,
             s.max_expansion AS spawn_max_expansion,
             s.content_flags AS spawn_content_flags,
             s.content_flags_disabled AS spawn_content_flags_disabled,
             se.spawngroupID AS entry_spawngroup_id,
             se.npcID AS npc_id,
             se.chance,
             se.condition_value_filter,
             se.min_time,
             se.max_time,
             se.min_expansion AS entry_min_expansion,
             se.max_expansion AS entry_max_expansion,
             se.content_flags AS entry_content_flags,
             se.content_flags_disabled AS entry_content_flags_disabled,
             nt.id AS npc_type_id,
             nt.name AS npc_name,
             nt.lastname AS npc_lastname,
             nt.level AS npc_level,
             nt.race AS npc_race,
             nt.class AS npc_class,
             nt.bodytype AS npc_bodytype,
             nt.gender AS npc_gender,
             nt.face AS npc_face,
             nt.texture AS npc_texture,
             nt.helmtexture AS npc_helmtexture,
             nt.luclin_hairstyle AS npc_luclin_hairstyle,
             nt.luclin_haircolor AS npc_luclin_haircolor,
             nt.luclin_beard AS npc_luclin_beard,
             nt.luclin_beardcolor AS npc_luclin_beardcolor,
             nt.size AS npc_size,
             nt.runspeed AS npc_runspeed,
             nt.findable AS npc_findable,
             nt.trackable AS npc_trackable,
             nt.version AS npc_version,
             nt.model AS npc_model
           FROM spawn2 s
           LEFT JOIN spawnentry se
             ON se.spawngroupID = s.spawngroupID
           LEFT JOIN npc_types nt
             ON nt.id = se.npcID
          WHERE s.zone = ${sqlString(zoneShortName)}
            AND s.version = ${zoneVersion}
          ORDER BY s.id, se.chance DESC, se.npcID`
        )
      );
      return normalizeDbSpawnRows(rows);
    },
  };
};

const json = (res, statusCode, payload) => {
  res.writeHead(statusCode, {
    'Access-Control-Allow-Origin' : '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Cache-Control'              : 'no-store, no-cache, must-revalidate',
    'Content-Type'               : 'application/json; charset=utf-8',
  });
  res.end(JSON.stringify(payload));
};

const readJsonBody = (req) =>
  new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      if (!body) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });

const notFound = (res, reqPath) => {
  json(res, 404, {
    error: `No preview handler for ${reqPath}`,
  });
};

const readRawBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => {
      chunks.push(Buffer.from(chunk));
    });
    req.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });

const serveFile = (res, absolutePath) => {
  const ext = path.extname(absolutePath).toLowerCase();
  const contentType = mimeTypes[ext] || 'application/octet-stream';
  const stream = fs.createReadStream(absolutePath);

  stream.on('error', () => {
    if (res.destroyed || res.writableEnded || res.headersSent) {
      return;
    }
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Failed to read file');
  });

  res.on('close', () => {
    stream.destroy();
  });

  res.writeHead(200, {
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Content-Type' : contentType,
  });
  stream.pipe(res);
};

const isSafePath = (distRoot, absolutePath) => {
  const relative = path.relative(distRoot, absolutePath);
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative);
};

const resolvePreviewFsPath = (rootPath, requestedPath, { cacheOnly = false } = {}) => {
  if (!rootPath) {
    const error = new Error('Missing preview filesystem root');
    error.statusCode = 400;
    throw error;
  }

  const root = path.resolve(rootPath);
  const target = path.resolve(
    path.isAbsolute(requestedPath) ? requestedPath : path.join(root, requestedPath || '')
  );
  const allowedRoot = cacheOnly ? path.join(root, 'eqsage') : root;
  const relative = path.relative(allowedRoot, target);

  if (
    target !== allowedRoot &&
    (relative.startsWith('..') || path.isAbsolute(relative))
  ) {
    const error = new Error('Preview filesystem path is outside the allowed root');
    error.statusCode = 403;
    throw error;
  }

  return target;
};

const toSlash = (value) => `${value}`.replaceAll('\\', '/');

const previewSageFsValidationCache = new Map();

const normalizePreviewSageFsRoot = async (rootPath) => {
  const rawRoot = `${rootPath ?? ''}`.trim();
  if (!rawRoot) {
    const error = new Error('missing EverQuest directory');
    error.statusCode = 400;
    throw error;
  }

  const root = path.resolve(rawRoot);
  const stat = await fs.promises.stat(root).catch(() => null);
  if (!stat) {
    const error = new Error('EverQuest directory is not accessible');
    error.statusCode = 400;
    throw error;
  }
  if (!stat.isDirectory()) {
    const error = new Error('EverQuest directory is not a directory');
    error.statusCode = 400;
    throw error;
  }

  return root;
};

const isPreviewEverQuestClientDirectory = async (root) => {
  if (previewSageFsValidationCache.has(root)) {
    return previewSageFsValidationCache.get(root);
  }

  const entries = await fs.promises.readdir(root, { withFileTypes: true }).catch(() => []);
  let hasClientMarker = false;
  let hasAssetFile = false;

  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    const name = entry.name.toLowerCase();
    if (name === 'eqgame.exe' || name === 'eqclient.ini') {
      hasClientMarker = true;
    }
    if (name.endsWith('.s3d') || name.endsWith('.eqg')) {
      hasAssetFile = true;
    }
    if (hasClientMarker && hasAssetFile) {
      previewSageFsValidationCache.set(root, true);
      return true;
    }
  }

  previewSageFsValidationCache.set(root, false);
  return false;
};

const validatePreviewSageFsRoot = async (rootPath) => {
  const root = await normalizePreviewSageFsRoot(rootPath);
  if (!(await isPreviewEverQuestClientDirectory(root))) {
    const error = new Error('Selected directory does not look like an EverQuest client directory');
    error.statusCode = 400;
    throw error;
  }
  return root;
};

// Browser tests read a real, often very large EQ installation. Keep cache
// changes local to one preview server without copying the client's assets.
// Undefined reads fall through to disk. Null entries mask deleted files.
const createFixtureCache = (root) => {
  const base = path.resolve(root);
  const files = new Map();
  const removedDirs = new Set();
  const directory = Symbol('directory');
  const key = (target) => process.platform === 'win32' ? target.toLowerCase() : target;
  const hidden = (name) => {
    for (const dir of removedDirs) {
      if (name === dir || name.startsWith(dir + path.sep)) return true;
    }
    return false;
  };
  const set = (target, data) => {
    // Replacing a deleted disk file with an overlay directory must not
    // re-read the old file as a directory (or expose its old contents).
    if (data === null) removedDirs.add(key(target));
    files.set(key(target), { name: path.basename(target), data });
    // A write also creates its enclosing directories.
    if (data !== null) {
      let dir = path.dirname(target);
      while (dir !== path.dirname(dir) && path.relative(base, dir) !== '') {
        files.set(key(dir), { name: path.basename(dir), data: directory });
        dir = path.dirname(dir);
      }
    }
  };
  return {
    mkdir: (target) => set(target, directory),
    read(target) {
      const name = key(target);
      if (files.has(name)) return files.get(name).data;
      return hidden(name) ? null : undefined;
    },
    hidesDisk: (target) => hidden(key(target)),
    list(target, entries) {
      const dir = key(target);
      const result = new Map(hidden(dir) ? [] : entries.map((entry) => [key(entry.name), entry]));
      for (const [file, { name, data }] of files) {
        if (path.dirname(file) !== dir) continue;
        if (data === null) {
          result.delete(key(name));
        } else {
          result.set(key(name), { name, isDirectory: () => data === directory, isFile: () => Buffer.isBuffer(data) });
        }
      }
      return [...result.values()];
    },
    set,
    removeDir(target) {
      const dir = key(target);
      removedDirs.add(dir);
      for (const name of files.keys()) {
        if (name.startsWith(dir + path.sep)) files.delete(name);
      }
      set(target, null);
    },
  };
};

const handlePreviewFsRequest = async (req, res, reqPath, reqUrl, fixture) => {
  const operation = reqPath.replace('/__sage-preview-fs/', '');
  const root = reqUrl.searchParams.get('root');
  const requestedPath = reqUrl.searchParams.get('path') || root || '';
  // An isolated preview can switch clients or reopen a saved directory.
  // Keep a separate overlay for each root on both filesystem bridges.
  let cache;
  if (fixture && root) {
    const dir = path.resolve(root);
    const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
    if (!fixture.has(key)) fixture.set(key, createFixtureCache(dir));
    cache = fixture.get(key);
  }

  try {
    if (operation === 'readdir' && req.method === 'GET') {
      const target = resolvePreviewFsPath(root, requestedPath);
      const entries = cache?.hidesDisk(target) ? [] : await fs.promises
        .readdir(target, { withFileTypes: true })
        .catch((error) => {
          if (error.code === 'ENOENT') {
            return [];
          }
          throw error;
        });

      json(
        res,
        200,
        (cache ? cache.list(target, entries) : entries).map((entry) => {
          const entryPath = path.join(target, entry.name).replaceAll('\\', '/');
          return {
            name       : entry.name,
            path       : entryPath,
            isDirectory: entry.isDirectory(),
            isFile     : entry.isFile(),
          };
        })
      );
      return;
    }

    if (operation === 'read-file' && req.method === 'GET') {
      const target = resolvePreviewFsPath(root, requestedPath);
      const cached = cache?.read(target);
      const stat = cached === undefined ? await fs.promises.stat(target).catch((error) => {
        if (error.code === 'ENOENT') {
          return null;
        }
        throw error;
      }) : null;
      if (!Buffer.isBuffer(cached) && !stat?.isFile()) {
        res.writeHead(200, {
          'Cache-Control'         : 'no-store, no-cache, must-revalidate',
          'Content-Length'        : 0,
          'Content-Type'          : 'application/octet-stream',
          'X-Sage-Preview-Missing': '1',
        });
        res.end();
        return;
      }

      let data = cached ?? await fs.promises.readFile(target);
      const relativeTarget = path.relative(path.resolve(root), target);
      if (
        /\.glb$/i.test(target) &&
        /(^|[\\/])eqsage[\\/]zones[\\/]/i.test(relativeTarget)
      ) {
        data = await hydratePreviewGlbImages(path.resolve(root), data, cache);
      }
      res.writeHead(200, {
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'Content-Length': data.length,
        'Content-Type' : 'application/octet-stream',
      });
      res.end(data);
      return;
    }

    if (operation === 'mkdir' && req.method === 'POST') {
      const target = resolvePreviewFsPath(root, requestedPath, { cacheOnly: true });
      if (cache) {
        cache.mkdir(target);
      } else {
        await fs.promises.mkdir(target, { recursive: true });
      }
      json(res, 200, { ok: true });
      return;
    }

    if (operation === 'write-file' && req.method === 'POST') {
      const target = resolvePreviewFsPath(root, requestedPath, { cacheOnly: true });
      if (cache) {
        cache.set(target, await readRawBody(req));
      } else {
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        await fs.promises.writeFile(target, await readRawBody(req));
      }
      json(res, 200, { ok: true });
      return;
    }

    if (operation === 'delete-file' && req.method === 'DELETE') {
      const target = resolvePreviewFsPath(root, requestedPath, { cacheOnly: true });
      if (cache) {
        cache.set(target, null);
      } else {
        await fs.promises.unlink(target).catch((error) => {
          if (error.code !== 'ENOENT') {
            throw error;
          }
        });
      }
      json(res, 200, { ok: true });
      return;
    }

    if (operation === 'delete-folder' && req.method === 'DELETE') {
      const target = resolvePreviewFsPath(root, requestedPath, { cacheOnly: true });
      if (cache) {
        cache.removeDir(target);
      } else {
        await fs.promises.rm(target, { recursive: true, force: true });
      }
      json(res, 200, { ok: true });
      return;
    }

    notFound(res, reqPath);
  } catch (error) {
    json(res, error.statusCode || 500, { error: error.message || 'Preview filesystem error' });
  }
};

const handleSageFsApiRequest = async (req, res, reqPath, reqUrl, fixture) => {
  const operation = reqPath.replace('/api/v1/app/sage-fs/', '');

  try {
    if (operation === 'validate' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const root = await validatePreviewSageFsRoot(body.root);
      json(res, 200, { root: toSlash(root) });
      return;
    }

    const root = await validatePreviewSageFsRoot(reqUrl.searchParams.get('root'));
    const bridgeUrl = new URL(reqUrl.toString());
    bridgeUrl.searchParams.set('root', root);
    if (!bridgeUrl.searchParams.get('path')) {
      bridgeUrl.searchParams.set('path', root);
    }

    await handlePreviewFsRequest(
      req,
      res,
      `/__sage-preview-fs/${operation}`,
      bridgeUrl,
      fixture
    );
  } catch (error) {
    json(res, error.statusCode || 500, {
      error: error.message || 'Preview filesystem error',
    });
  }
};

const getPreviewZone = (shortName) => {
  const zoneData = readZoneData();
  return (
    zoneData.find((zone) => zone.short_name === shortName) ??
    zoneData.find((zone) => zone.short_name === 'tutorial') ??
    zoneData[0] ??
    {
      expansion   : 0,
      id          : 183,
      long_name   : 'The Mines of Gloomingdeep',
      short_name  : 'tutorial',
      version     : 0,
      zoneidnumber: 183,
    }
  );
};

const buildPreviewFsBootstrap = (reqUrl) => {
  const eqDir = reqUrl.searchParams.get('sagePreviewEqDir');
  if (!eqDir) {
    return '';
  }

  const zone = getPreviewZone(reqUrl.searchParams.get('sagePreviewZone') || 'tutorial');
  return `
<script>
(() => {
  const root = ${JSON.stringify(eqDir)};
  const zone = ${JSON.stringify(zone)};
  const apiUrl = (operation, filePath) =>
    '/__sage-preview-fs/' + operation +
    '?root=' + encodeURIComponent(root) +
    '&path=' + encodeURIComponent(filePath || root);

  class SagePreviewFileSystemHandle {
    async queryPermission() { return 'granted'; }
    async requestPermission() { return 'granted'; }
  }

  window.FileSystemHandle = window.FileSystemHandle || SagePreviewFileSystemHandle;
  if (!window.FileSystemHandle.prototype.queryPermission) {
    window.FileSystemHandle.prototype.queryPermission = async () => 'granted';
  }
  if (!window.FileSystemHandle.prototype.requestPermission) {
    window.FileSystemHandle.prototype.requestPermission = async () => 'granted';
  }

  window.electronFS = {
    async readDir(filePath) {
      const response = await fetch(apiUrl('readdir', filePath));
      return response.ok ? response.json() : [];
    },
    async readFile(filePath) {
      const response = await fetch(apiUrl('read-file', filePath));
      if (response.headers.get('X-Sage-Preview-Missing') === '1') {
        return null;
      }
      const buffer = response.ok ? await response.arrayBuffer() : null;
      return buffer;
    },
    async createIfNotExist(filePath) {
      // The preview bridge creates parent folders in writeFile. Directory handles
      // are also used for read-only probes, so avoid an extra request on every
      // getDirectoryHandle call.
      return true;
    },
    async writeFile(filePath, data) {
      await fetch(apiUrl('write-file', filePath), {
        method: 'POST',
        body: data instanceof ArrayBuffer || ArrayBuffer.isView(data)
          ? data
          : String(data ?? ''),
      });
    },
    async deleteFile(filePath) {
      await fetch(apiUrl('delete-file', filePath), { method: 'DELETE' });
    },
    async deleteFolder(filePath) {
      await fetch(apiUrl('delete-folder', filePath), { method: 'DELETE' });
    },
  };

  window.electronAPI = {
    async hasStandalone() { return true; },
    async selectDirectory() { return root; },
    getPath() { return root; },
    onMessage() {},
    setZoomFactor() {},
    async proxyFetch(input, init) { return fetch(input, init); },
  };

  window.__spireSagePreview = true;
  window.__spireSagePreviewZone = zone.short_name;
  localStorage.setItem('eqdir', root);
  localStorage.setItem('recent-zones', JSON.stringify([zone]));
})();
</script>`;
};

const serveIndex = (res, indexPath, bootstrap = '') => {
  if (!bootstrap) {
    serveFile(res, indexPath);
    return;
  }

  const html = fs.readFileSync(indexPath, 'utf8').replace('</head>', `${bootstrap}</head>`);
  res.writeHead(200, {
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Content-Type' : 'text/html; charset=utf-8',
  });
  res.end(html);
};

const serveSpa = (res, reqUrl, distRoot, indexPath) => {
  const normalized = decodeURIComponent(reqUrl.pathname || '/');
  const requestedPath = normalized === '/' ? '/index.html' : normalized;
  const absolutePath = path.join(distRoot, requestedPath);

  if (
    isSafePath(distRoot, absolutePath) &&
    fs.existsSync(absolutePath) &&
    fs.statSync(absolutePath).isFile()
  ) {
    serveFile(res, absolutePath);
    return;
  }

  serveIndex(res, indexPath, buildPreviewFsBootstrap(reqUrl));
};

const appEnvPayload = {
  data: {
    env                              : 'local',
    features                         : { github_auth_enabled: false },
    is_hosted_read_only_mode_enabled : false,
    is_spire_initialized             : true,
    os                               : 'windows',
    release_repository               : 'Valorith/spire',
    settings                         : [],
    version                          : readPreviewVersion(),
  },
};

const userPayload = {
  id      : 1,
  is_admin: true,
  name    : 'Local Preview',
  username: 'local-preview',
};

const buildSeedState = (zoneData) => {
  const tutorialZone =
    zoneData.find((zone) => zone.short_name === 'tutorial') ?? zoneData[0] ?? {
      long_name    : 'EverQuest Tutorial',
      short_name   : 'tutorial',
      version      : 0,
      zoneidnumber : 183,
    };

  const npcTypes = [
    {
      id       : 1001,
      level    : 10,
      lastname : '',
      name     : 'Preview Guard',
      race     : 1,
      texture  : 0,
      version  : tutorialZone.version ?? 0,
    },
    {
      id       : 1002,
      level    : 14,
      lastname : '',
      name     : 'Preview Rogue',
      race     : 2,
      texture  : 0,
      version  : tutorialZone.version ?? 0,
    },
    {
      id       : 1003,
      level    : 18,
      lastname : '',
      name     : 'Preview Caster',
      race     : 3,
      texture  : 0,
      version  : tutorialZone.version ?? 0,
    },
  ];

  const spawngroups = [
    { id: 2001, name: 'preview_tutorial_group' },
  ];

  const spawnentries = [
    {
      chance                : 100,
      content_flags         : null,
      content_flags_disabled: null,
      max_expansion         : -1,
      max_time              : 0,
      min_expansion         : -1,
      min_time              : 0,
      npc_id                : 1001,
      spawngroup_id         : 2001,
    },
  ];

  const grids = [
    {
      id     : 3001,
      type   : 0,
      type_2 : 1,
      zoneid : tutorialZone.zoneidnumber,
    },
  ];

  const gridEntries = [
    {
      gridid : 3001,
      heading: 0,
      number : 1,
      pause  : 0,
      x      : 0,
      y      : 0,
      z      : 0,
      zoneid : tutorialZone.zoneidnumber,
    },
    {
      gridid : 3001,
      heading: 64,
      number : 2,
      pause  : 5,
      x      : 20,
      y      : 10,
      z      : 0,
      zoneid : tutorialZone.zoneidnumber,
    },
  ];

  const spawns = [
    {
      id            : 4001,
      pathgrid      : 3001,
      respawntime   : 1200,
      spawngroup_id : 2001,
      version       : tutorialZone.version ?? 0,
      x             : 20,
      y             : 15,
      z             : 2,
      zone          : tutorialZone.short_name,
    },
  ];

  const doors = [
    {
      id      : 5001,
      doorid  : 1,
      heading : 0,
      name    : 'door1',
      opentype: 31,
      pos_x   : 5,
      pos_y   : 10,
      pos_z   : 0,
      size    : 100,
      version : tutorialZone.version ?? 0,
      zone    : tutorialZone.short_name,
    },
  ];

  const validationSeedZoneNames = [
    'blackburrow',
    'befallen',
    'fieldofbone',
    'kaesora',
    'iceclad',
    'greatdivide',
  ];
  const validationNpcSeeds = [
    { race: 2, gender: 0, label: 'Barbarian' },
    { race: 3, gender: 1, label: 'Erudite' },
    { race: 6, gender: 0, label: 'Dark Elf' },
    { race: 8, gender: 1, label: 'Dwarf' },
    { race: 128, gender: 0, label: 'Iksar' },
    { race: 1, gender: 0, label: 'Human' },
  ];
  const validationSpawnOffsets = [
    { x: 0, y: 0, z: 0 },
    { x: 8, y: 6, z: 0 },
    { x: -8, y: 6, z: 0 },
  ];
  const previewAnchor = (zone, fallbackIndex) => {
    const fallback = {
      x: 20 + fallbackIndex * 4,
      y: 15,
      z: 2,
    };
    const anchor = {
      x: Number(zone.safe_x),
      y: Number(zone.safe_y),
      z: Number(zone.safe_z),
    };
    const validAnchor = Object.values(anchor).every(
      (value) => Number.isFinite(value) && Math.abs(value) < 900000
    );
    return validAnchor ? anchor : fallback;
  };
  const seededZoneKeys = new Set([tutorialZone.short_name]);
  validationSeedZoneNames.forEach((zoneName, index) => {
    const zone = zoneData.find((entry) => entry.short_name === zoneName);
    if (!zone || seededZoneKeys.has(zone.short_name)) {
      return;
    }
    seededZoneKeys.add(zone.short_name);

    const anchor = previewAnchor(zone, index);
    const npcIdBase = 1100 + index * validationSpawnOffsets.length;
    const spawngroupIdBase = 2100 + index * validationSpawnOffsets.length;
    const gridIdBase = 3100 + index * validationSpawnOffsets.length;
    const spawnIdBase = 4100 + index * validationSpawnOffsets.length;
    const doorId = 5100 + index;
    const zoneVersion = zone.version ?? 0;
    const zoneId = zone.zoneidnumber ?? zone.id ?? 0;

    validationSpawnOffsets.forEach((offset, offsetIndex) => {
      const seed =
        validationNpcSeeds[(index + offsetIndex) % validationNpcSeeds.length];
      const npcId = npcIdBase + offsetIndex;
      const spawngroupId = spawngroupIdBase + offsetIndex;
      const gridId = gridIdBase + offsetIndex;
      const spawnId = spawnIdBase + offsetIndex;
      const spawnX = anchor.x + offset.x;
      const spawnY = anchor.y + offset.y;
      const spawnZ = anchor.z + offset.z;

      npcTypes.push({
        gender  : seed.gender,
        id      : npcId,
        level   : 10 + index + offsetIndex,
        lastname: '',
        name    : `Sage Validation ${seed.label} ${zone.short_name}`,
        race    : seed.race,
        texture : 0,
        version : zoneVersion,
      });
      spawngroups.push({
        id  : spawngroupId,
        name: `sage_validation_${zone.short_name}_${offsetIndex + 1}`,
      });
      spawnentries.push({
        chance                : 100,
        condition_value_filter: 1,
        content_flags         : null,
        content_flags_disabled: null,
        max_expansion         : -1,
        max_time              : 0,
        min_expansion         : -1,
        min_time              : 0,
        npc_id                : npcId,
        spawngroup_id         : spawngroupId,
      });
      grids.push({
        id     : gridId,
        type   : 0,
        type_2 : 1,
        zoneid : zoneId,
      });
      gridEntries.push(
        {
          gridid : gridId,
          heading: 0,
          number : 1,
          pause  : 0,
          x      : spawnX,
          y      : spawnY,
          z      : spawnZ,
          zoneid : zoneId,
        },
        {
          gridid : gridId,
          heading: 64,
          number : 2,
          pause  : 5,
          x      : spawnX + 12,
          y      : spawnY + 8,
          z      : spawnZ,
          zoneid : zoneId,
        }
      );
      spawns.push({
        id           : spawnId,
        pathgrid     : gridId,
        respawntime  : 1200,
        spawngroup_id: spawngroupId,
        version      : zoneVersion,
        x            : spawnX,
        y            : spawnY,
        z            : spawnZ,
        zone         : zone.short_name,
      });
    });
    doors.push({
      id      : doorId,
      doorid  : 1,
      heading : 45 * index,
      name    : 'DOOR1',
      opentype: 31,
      pos_x   : anchor.x + 4,
      pos_y   : anchor.y + 4,
      pos_z   : anchor.z,
      size    : 100,
      version : zoneVersion,
      zone    : zone.short_name,
    });
  });

  return {
    doors,
    gridEntries,
    grids,
    groundSpawns: [],
    zonePoints: [],
    objects: [],
    traps: [],
    spells: [{ id: 11, name: 'Preview Mist' }],
    items: [
      { id: 8001, name: 'Preview Ruby', idfile: 'IT63' },
      { id: 8002, name: 'Preview Emerald', idfile: 'IT64' },
    ],
    nextGroundSpawnId: 6001,
    nextZonePointId: 7001,
    nextObjectId: 8001,
    nextTrapId: 9001,
    nextDoorId      : 5002,
    nextGridId      : 3002,
    nextNpcTypeId   : 1004,
    nextSpawnId     : 4002,
    nextSpawngroupId: 2002,
    npcTypes,
    spawngroups,
    spawnentries,
    spawns,
    tutorialZone,
    zoneData,
  };
};

const createPreviewState = ({ zoneData = readZoneData() } = {}) =>
  buildSeedState(clone(zoneData));

const normalizeDoor = (state, door) => {
  const normalized = {
    ...door,
    id: door.id ?? state.nextDoorId++,
  };
  if (normalized.doorid === undefined || normalized.doorid === null) {
    const zoneDoors = state.doors.filter(
      (entry) =>
        entry.zone === normalized.zone && entry.version === normalized.version
    );
    normalized.doorid =
      Math.max(0, ...zoneDoors.map((entry) => entry.doorid ?? 0)) + 1;
  }
  return normalized;
};

const normalizeSpawn = (state, spawn) => ({
  condition_value_filter: 1,
  heading               : 0,
  id                    : spawn.id ?? state.nextSpawnId++,
  max_expansion         : -1,
  min_expansion         : -1,
  pathgrid              : 0,
  respawntime           : 1200,
  version               : 0,
  x                     : 0,
  y                     : 0,
  z                     : 0,
  ...spawn,
});

const normalizeSpawngroup = (state, spawngroup) => ({
  id  : spawngroup.id ?? state.nextSpawngroupId++,
  name: spawngroup.name ?? `preview_group_${state.nextSpawngroupId}`,
  ...spawngroup,
});

const normalizeGrid = (state, grid) => ({
  id     : grid.id ?? state.nextGridId++,
  type   : 0,
  type_2 : 1,
  zoneid : state.tutorialZone.zoneidnumber,
  ...grid,
});

const normalizeGridEntry = (gridEntry) => ({
  gridid : 0,
  heading: 0,
  number : 1,
  pause  : 0,
  x      : 0,
  y      : 0,
  z      : 0,
  zoneid : 0,
  ...gridEntry,
});

const normalizeSpawnentry = (spawnentry) => ({
  chance                : 100,
  condition_value_filter: 1,
  content_flags         : null,
  content_flags_disabled: null,
  max_expansion         : -1,
  max_time              : 0,
  min_expansion         : -1,
  min_time              : 0,
  ...spawnentry,
});

const buildSpawnEntryPayload = (state, spawnentry) => ({
  ...clone(spawnentry),
  npc_type: clone(
    state.npcTypes.find((npcType) => npcType.id === spawnentry.npc_id) ?? null
  ),
});

const buildSpawnPayload = (state, spawn) => {
  const spawnentries = state.spawnentries
    .filter((entry) => entry.spawngroup_id === spawn.spawngroup_id)
    .map((entry) => buildSpawnEntryPayload(state, entry));

  return {
    ...clone(spawn),
    spawnentries,
  };
};

const findIndexById = (collection, id) =>
  collection.findIndex((entry) => Number(entry.id) === Number(id));

const sameWaypoint = (a, b) => ['gridid', 'zoneid', 'number'].every((key) => Number(a[key]) === Number(b[key]));
const gridZone = (params) => params.has('zoneid')
  ? Number(params.get('zoneid')) : getWhereNumber(params, 'zoneid', 'zone_id');

const findGridEntryIndex = (collection, id, searchParams) => {
  const candidates = collection.filter((row) => Number(row.gridid) === id &&
    ['zoneid', 'number'].every((key) => !searchParams.get(key) || Number(row[key]) === Number(searchParams.get(key))));
  const [match] = applyQuery(candidates, searchParams);
  return match ? collection.findIndex((row) => sameWaypoint(row, match)) : -1;
};

const createApiHandler = (state, databaseBridge = null, fixture = null) => {
  let databaseWarningShown = false;
  const tryDatabase = async (loader) => {
    if (!databaseBridge) {
      return null;
    }
    try {
      return await loader(databaseBridge);
    } catch (error) {
      if (error instanceof IncompletePreviewResult) throw error;
      if (!databaseWarningShown) {
        databaseWarningShown = true;
        console.warn(
          `[sage-preview] Falling back to in-memory preview data: ${error.message || error}`
        );
      }
      return null;
    }
  };

  // Once opened or edited, a preview path owns its grid and waypoints.
  // An initialized key with no grid left is a deletion, even if the
  // database still returns the original row.
  const initialized = (zoneid, gridid) => state.pathRevisions?.has(`${zoneid}/${gridid}`);
  const loadGrids = (zoneid) => tryDatabase((db) => db.loadGrids(zoneid));
  const loadEntries = (zoneid) => tryDatabase((db) => db.loadGridEntries(zoneid));
  // Both APIs must initialize the entire path before changing any part
  // of it. Otherwise adding one point can hide the other database rows.
  const seedPath = async (id, zoneid) => {
    if (!databaseBridge || !(id > 0) || !Number.isSafeInteger(zoneid) || zoneid <= 0 || initialized(zoneid, id)) return;
    const [grid, points] = await tryDatabase((db) => Promise.all([db.loadGrid(id, zoneid), db.loadGridEntries(zoneid)])) ?? [];
    if (grid?.id !== id || grid.zoneid !== zoneid || !Array.isArray(points) || initialized(zoneid, id)) return;
    const onPath = (p) => p.zoneid === zoneid && p.gridid === id;
    state.grids = state.grids.filter((g) => g.zoneid !== zoneid || g.id !== id).concat(clone(grid));
    state.gridEntries = state.gridEntries.filter((p) => !onPath(p)).concat(clone(points.filter(onPath)));
    advancePath(state, zoneid, id);
  };
  // Merge by the whole path key before applying list filters or counting.
  // Both applyQuery and the grid allocator select their own matching zones.
  const pathRows = (stored, field, reserveFixtures = false) => {
    const local = field === 'gridid' ? state.gridEntries : state.grids;
    if (!Array.isArray(stored)) return local;
    const known = (row) => initialized(row.zoneid, row[field]);
    return stored.filter((row) => !known(row)).concat(reserveFixtures ? local : local.filter(known));
  };

  return async (req, res, reqPath, reqUrl) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin' : '*',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    res.end();
    return;
  }

  if (req.method === 'GET' && reqPath === '/api/v1/app/env') {
    json(res, 200, appEnvPayload);
    return;
  }

  // The Spire shell probes these even when entering Sage directly. Preview
  // has neither an updater nor the achievement tables.
  if (req.method === 'GET' && reqPath === '/api/v1/app/update-status') {
    json(res, 200, { data: { available: false, channel: 'stable' } });
    return;
  }

  if (req.method === 'GET' && /^\/api\/v1\/(character-)?achievement-editor\/schema$/.test(reqPath)) {
    json(res, 200, {
      data: { connection_id: 0, ready: false, content: { ready: false }, character: { ready: false } },
    });
    return;
  }

  if (req.method === 'GET' && reqPath === '/api/v1/app/changelog') {
    json(res, 200, {
      data: readPreviewChangelog(),
    });
    return;
  }

  if (reqPath.startsWith('/api/v1/app/sage-fs/')) {
    await handleSageFsApiRequest(req, res, reqPath, reqUrl, fixture);
    return;
  }

  if (req.method === 'GET' && reqPath === '/api/v1/me') {
    json(res, 200, userPayload);
    return;
  }

  if (req.method === 'GET' && reqPath === '/api/v1/connections') {
    json(res, 200, { data: [] });
    return;
  }

  if (req.method === 'GET' && reqPath === '/api/v1/zones') {
    json(res, 200, clone(applyQuery(state.zoneData, reqUrl.searchParams)));
    return;
  }

  const zoneMatch = reqPath.match(/^\/api\/v1\/zone\/(\d+)$/);
  if (zoneMatch) {
    const id = Number(zoneMatch[1]);
    const index = findIndexById(state.zoneData, id);
    if (index < 0) return notFound(res, reqPath);
    if (req.method === 'PATCH') {
      state.zoneData[index] = { ...await readJsonBody(req), id };
    } else if (req.method !== 'GET') return notFound(res, reqPath);
    return json(res, 200, clone(state.zoneData[index]));
  }

  const edit = reqPath.match(/^\/api\/v1\/sage-edit\/([a-z_0-9]+)(?:\/(\d+))?$/);
  if (edit) {
    const id = edit[2] ? Number(edit[2]) : null;
    const body = req.method === 'GET' ? { zoneid: Number(reqUrl.searchParams.get('zoneid')) } : await readJsonBody(req);
    if (edit[1] === 'grid_entry' && req.method === 'GET') {
      await seedPath(id, body.zoneid);
    } else if (edit[1] === 'grid' && req.method === 'PATCH') {
      await seedPath(id, body?.expected?.zoneid);
    }
    let allocation;
    if (databaseBridge && req.method === 'POST' && edit[1] === 'grid_entry' && body?.action === 'add' &&
        body.gridid === 0 && Number.isSafeInteger(body.zoneid) && body.zoneid > 0) {
      // Merge only after both reads finish. Another request may have
      // allocated a path while we waited. Reserve fallback fixtures too.
      const { zoneid } = body;
      const [grids, entries] = await Promise.all([loadGrids(zoneid), loadEntries(zoneid)]);
      allocation = {
        grids: pathRows(grids, 'id', true),
        gridEntries: pathRows(entries, 'gridid', true),
      };
    }
    const [status, result] = editPreview(state, req.method, edit[1], id, body, allocation);
    return json(res, status, result);
  }

  if (req.method === 'POST' && reqPath === '/api/v1/zone-editor/duplicate') {
    const { source_id, short_name, long_name, zoneidnumber, tables } = await readJsonBody(req);
    const source = state.zoneData.find((row) => row.id === source_id);
    if (!source || !Array.isArray(tables) || !validCopyTables(tables) || !Number.isInteger(zoneidnumber) || zoneidnumber < 1 ||
        zoneidnumber > 65535 || !long_name?.trim() || !/^[a-z0-9_]{1,32}$/.test(short_name)) {
      return json(res, 400, { error: 'Invalid zone copy request' });
    }
    if (tables.includes('spawngroup')) {
      const groups = new Set(state.spawngroups.map((group) => group.id));
      if (state.spawns.some((row) => row.zone === source.short_name &&
          (row.version == null || row.version === source.version || row.version === -1) &&
          row.spawngroup_id > 0 && !groups.has(row.spawngroup_id))) {
        return json(res, 409, { error: 'A source spawn group is missing' });
      }
    }
    if (state.zoneData.some((row) => row.short_name === short_name || row.zoneidnumber === zoneidnumber)) {
      return json(res, 409, { error: 'Zone ID or short name is already in use' });
    }
    const zone = {
      ...source, id: Math.max(...state.zoneData.map((row) => row.id)) + 1, short_name, long_name, zoneidnumber,
      file_name: source.file_name || source.short_name, map_file_name: source.map_file_name || source.short_name,
    };
    const counts = { zone: 1, ...Object.fromEntries(tables.map((key) => [key, 0])) };
    // Only the in-memory collections exposed by this preview have fixture rows.
    const copy = (table, collection, key, nextId) => {
      if (!tables.includes(table)) return;
      const from = key === 'zone' ? source.short_name : source.zoneidnumber;
      const to = key === 'zone' ? zone.short_name : zone.zoneidnumber;
      const rows = collection.filter((row) => row[key] === from &&
        (row.version == null || (row.version === -1 && table !== 'traps') || row.version === source.version));
      for (const row of rows) {
        const created = { ...row, [key]: to };
        if (nextId) created.id = state[nextId]++;
        if (table === 'spawn2' && !tables.includes('grid')) created.pathgrid = 0;
        if (table === 'grid') advancePath(state, created.zoneid, created.id);
        if (table === 'spawn2' && !tables.includes('spawn_conditions')) created._condition = 0;
        if (table === 'doors' && row.dest_zone === source.short_name) created.dest_zone = zone.short_name;
        if (table === 'zone_points' && row.target_zone_id === source.zoneidnumber) {
          created.target_zone_id = zone.zoneidnumber;
          created.target_instance = 0;
        }
        collection.push(created);
      }
      counts[table] = rows.length;
    };
    copy('doors', state.doors, 'zone', 'nextDoorId');
    copy('spawn2', state.spawns, 'zone', 'nextSpawnId');
    if (tables.includes('spawngroup')) {
      const groups = new Map();
      counts.spawnentry = 0;
      for (const spawn of state.spawns.filter((row) => row.zone === zone.short_name && row.spawngroup_id > 0)) {
        const sourceId = spawn.spawngroup_id;
        if (!groups.has(sourceId)) {
          const group = state.spawngroups.find((row) => row.id === sourceId);
          const id = state.nextSpawngroupId++;
          groups.set(sourceId, id);
          state.spawngroups.push({ ...group, id, name: short_name + '_' + zoneidnumber + '_' + sourceId });
          const entries = state.spawnentries.filter((row) => row.spawngroup_id === sourceId);
          state.spawnentries.push(...entries.map((row) => ({ ...row, spawngroup_id: id })));
          counts.spawnentry += entries.length;
        }
        spawn.spawngroup_id = groups.get(sourceId);
      }
      counts.spawngroup = groups.size;
    }
    copy('ground_spawns', state.groundSpawns, 'zoneid', 'nextGroundSpawnId');
    copy('zone_points', state.zonePoints, 'zone', 'nextZonePointId');
    copy('object', state.objects, 'zoneid', 'nextObjectId');
    copy('traps', state.traps, 'zone', 'nextTrapId');
    copy('grid', state.grids, 'zoneid');
    copy('grid_entries', state.gridEntries, 'zoneid');
    state.zoneData.push(zone);
    return json(res, 200, { zone: clone(zone), counts });
  }

  if (req.method === 'GET' && reqPath === '/api/v1/items') {
    json(res, 200, clone(applyQuery(state.items, reqUrl.searchParams)));
    return;
  }

  if (req.method === 'POST' && reqPath === '/api/v1/items/bulk') {
    const { ids } = await readJsonBody(req);
    json(res, 200, clone(state.items.filter((item) => ids.includes(item.id))));
    return;
  }

  if (req.method === 'GET' && reqPath === '/api/v1/spells_news') {
    return json(res, 200, clone(applyQuery(state.spells, reqUrl.searchParams)));
  }

  const placed = reqPath.match(/^\/api\/v1\/(ground_spawn|zone_point|object|trap)(s|\/(\d+))?$/);
  if (placed) {
    const [rows, nextId] = {
      ground_spawn: [state.groundSpawns, 'nextGroundSpawnId'],
      zone_point: [state.zonePoints, 'nextZonePointId'],
      object: [state.objects, 'nextObjectId'],
      trap: [state.traps, 'nextTrapId'],
    }[placed[1]];
    if (req.method === 'GET' && placed[2] === 's') {
      return json(res, 200, clone(applyQuery(rows, reqUrl.searchParams)));
    }
    if (req.method === 'PUT' && !placed[2]) {
      const body = await readJsonBody(req);
      if (placed[1] === 'zone_point') {
        if (body.id) return json(res, 400, { error: 'New zone points cannot have an ID' });
        if (hasPointNumber(rows, body)) {
          return json(res, 409, { error: 'Zone point number is already in use' });
        }
      }
      const row = { ...body, id: state[nextId]++ };
      rows.push(row);
      return json(res, 200, clone(row));
    }
    const id = Number(placed[3]);
    const index = findIndexById(rows, id);
    if (index === -1) return notFound(res, reqPath);
    if (req.method === 'PATCH') {
      rows[index] = { ...await readJsonBody(req), id };
    } else if (req.method === 'DELETE') {
      rows.splice(index, 1);
      return json(res, 200, 'ok');
    } else if (req.method !== 'GET') return notFound(res, reqPath);
    return json(res, 200, clone(rows[index]));
  }

  if (req.method === 'GET' && reqPath === '/api/v1/query/free-id-ranges/grid/id') {
    json(res, 200, {
      data: [
        {
          end_id  : state.nextGridId,
          start_id: state.nextGridId,
        },
      ],
    });
    return;
  }

  if (req.method === 'GET' && reqPath === '/api/v1/doors') {
    const zone = getWhereValue(reqUrl.searchParams, 'zone');
    const version = getWhereNumber(reqUrl.searchParams, 'version') ?? 0;
    const databaseDoors = await tryDatabase((db) => db.loadDoors(zone, version));
    if (databaseDoors) {
      json(res, 200, clone(databaseDoors));
      return;
    }
    json(res, 200, clone(applyQuery(state.doors, reqUrl.searchParams)));
    return;
  }

  if (req.method === 'GET' && reqPath === '/api/v1/doors/count') {
    const zone = getWhereValue(reqUrl.searchParams, 'zone');
    const version = getWhereNumber(reqUrl.searchParams, 'version') ?? 0;
    const databaseDoors = await tryDatabase((db) => db.loadDoors(zone, version));
    if (databaseDoors) {
      json(res, 200, databaseDoors.length);
      return;
    }
    json(res, 200, applyQuery(state.doors, reqUrl.searchParams).length);
    return;
  }

  if (req.method === 'PUT' && reqPath === '/api/v1/door') {
    const body = normalizeDoor(state, await readJsonBody(req));
    state.doors.push(body);
    json(res, 200, clone(body));
    return;
  }

  const doorMatch = reqPath.match(/^\/api\/v1\/door\/(\d+)$/);
  if (doorMatch) {
    const id = Number(doorMatch[1]);
    const doorIndex = findIndexById(state.doors, id);

    if (doorIndex === -1) {
      notFound(res, reqPath);
      return;
    }

    if (req.method === 'GET') {
      json(res, 200, clone(state.doors[doorIndex]));
      return;
    }

    if (req.method === 'PATCH') {
      const body = await readJsonBody(req);
      state.doors[doorIndex] = {
        ...state.doors[doorIndex],
        ...body,
        id,
      };
      json(res, 200, clone(state.doors[doorIndex]));
      return;
    }

    if (req.method === 'DELETE') {
      state.doors.splice(doorIndex, 1);
      json(res, 200, 'ok');
      return;
    }
  }

  if (req.method === 'GET' && reqPath === '/api/v1/npc_types') {
    json(res, 200, clone(applyQuery(state.npcTypes, reqUrl.searchParams)));
    return;
  }

  if (req.method === 'GET' && reqPath === '/api/v1/npc_types/count') {
    json(res, 200, applyQuery(state.npcTypes, reqUrl.searchParams).length);
    return;
  }

  const npcTypeMatch = reqPath.match(/^\/api\/v1\/npc_type\/(\d+)$/);
  if (npcTypeMatch) {
    const npcType = state.npcTypes.find(
      (entry) => Number(entry.id) === Number(npcTypeMatch[1])
    );
    if (!npcType) {
      notFound(res, reqPath);
      return;
    }
    if (req.method === 'PATCH') {
      const body = await readJsonBody(req);
      Object.assign(npcType, body, { id: npcType.id });
    }
    json(res, 200, clone(npcType));
    return;
  }

  if (req.method === 'GET' && reqPath === '/api/v1/spawngroups') {
    json(res, 200, clone(applyQuery(state.spawngroups, reqUrl.searchParams)));
    return;
  }

  if (req.method === 'GET' && reqPath === '/api/v1/spawngroups/count') {
    json(res, 200, applyQuery(state.spawngroups, reqUrl.searchParams).length);
    return;
  }

  if (req.method === 'PUT' && reqPath === '/api/v1/spawngroup') {
    const body = normalizeSpawngroup(state, await readJsonBody(req));
    state.spawngroups.push(body);
    json(res, 200, clone(body));
    return;
  }

  const spawngroupMatch = reqPath.match(/^\/api\/v1\/spawngroup\/(\d+)$/);
  if (spawngroupMatch) {
    const id = Number(spawngroupMatch[1]);
    const spawngroupIndex = findIndexById(state.spawngroups, id);

    if (spawngroupIndex === -1) {
      notFound(res, reqPath);
      return;
    }

    if (req.method === 'GET') {
      json(res, 200, clone(state.spawngroups[spawngroupIndex]));
      return;
    }

    if (req.method === 'PATCH') {
      const body = await readJsonBody(req);
      state.spawngroups[spawngroupIndex] = {
        ...state.spawngroups[spawngroupIndex],
        ...body,
        id,
      };
      json(res, 200, clone(state.spawngroups[spawngroupIndex]));
      return;
    }

    if (req.method === 'DELETE') {
      state.spawngroups.splice(spawngroupIndex, 1);
      state.spawnentries = state.spawnentries.filter(
        (entry) => Number(entry.spawngroup_id) !== id
      );
      state.spawns = state.spawns.filter(
        (spawn) => Number(spawn.spawngroup_id) !== id
      );
      json(res, 200, 'ok');
      return;
    }
  }

  if (req.method === 'GET' && reqPath === '/api/v1/spawnentries') {
    json(
      res,
      200,
      applyQuery(state.spawnentries, reqUrl.searchParams).map((entry) =>
        buildSpawnEntryPayload(state, entry)
      )
    );
    return;
  }

  if (req.method === 'GET' && reqPath === '/api/v1/spawnentries/count') {
    json(res, 200, applyQuery(state.spawnentries, reqUrl.searchParams).length);
    return;
  }

  if (req.method === 'PUT' && reqPath === '/api/v1/spawnentry') {
    const body = normalizeSpawnentry(await readJsonBody(req));
    state.spawnentries.push(body);
    json(res, 200, buildSpawnEntryPayload(state, body));
    return;
  }

  const spawnentryMatch = reqPath.match(/^\/api\/v1\/spawnentry\/(\d+)$/);
  if (spawnentryMatch) {
    const spawngroupId = Number(spawnentryMatch[1]);
    const filteredEntries = applyQuery(state.spawnentries, reqUrl.searchParams);
    const match = filteredEntries.find(
      (entry) => Number(entry.spawngroup_id) === spawngroupId
    );
    if (!match) {
      notFound(res, reqPath);
      return;
    }
    const entryIndex = state.spawnentries.findIndex(
      (entry) =>
        Number(entry.spawngroup_id) === Number(match.spawngroup_id) &&
        Number(entry.npc_id) === Number(match.npc_id)
    );

    if (req.method === 'GET') {
      json(res, 200, buildSpawnEntryPayload(state, state.spawnentries[entryIndex]));
      return;
    }

    if (req.method === 'PATCH') {
      const body = await readJsonBody(req);
      state.spawnentries[entryIndex] = {
        ...state.spawnentries[entryIndex],
        ...body,
        spawngroup_id: spawngroupId,
      };
      json(res, 200, buildSpawnEntryPayload(state, state.spawnentries[entryIndex]));
      return;
    }

    if (req.method === 'DELETE') {
      state.spawnentries.splice(entryIndex, 1);
      json(res, 200, 'ok');
      return;
    }
  }

  if (req.method === 'GET' && reqPath === '/api/v1/spawn_2s') {
    const zone = getWhereValue(reqUrl.searchParams, 'zone');
    const version = getWhereNumber(reqUrl.searchParams, 'version') ?? 0;
    const databaseSpawns = await tryDatabase((db) => db.loadSpawns(zone, version));
    if (databaseSpawns) {
      json(res, 200, clone(databaseSpawns));
      return;
    }
    json(
      res,
      200,
      applyQuery(state.spawns, reqUrl.searchParams).map((spawn) =>
        buildSpawnPayload(state, spawn)
      )
    );
    return;
  }

  if (req.method === 'GET' && reqPath === '/api/v1/spawn_2s/count') {
    const zone = getWhereValue(reqUrl.searchParams, 'zone');
    const version = getWhereNumber(reqUrl.searchParams, 'version') ?? 0;
    const databaseSpawns = await tryDatabase((db) => db.loadSpawns(zone, version));
    if (databaseSpawns) {
      json(res, 200, databaseSpawns.length);
      return;
    }
    json(res, 200, applyQuery(state.spawns, reqUrl.searchParams).length);
    return;
  }

  if (req.method === 'PUT' && reqPath === '/api/v1/spawn_2') {
    const body = normalizeSpawn(state, await readJsonBody(req));
    state.spawns.push(body);
    json(res, 200, buildSpawnPayload(state, body));
    return;
  }

  const spawnMatch = reqPath.match(/^\/api\/v1\/spawn_2\/(\d+)$/);
  if (spawnMatch) {
    const id = Number(spawnMatch[1]);
    const spawnIndex = findIndexById(state.spawns, id);

    if (spawnIndex === -1) {
      notFound(res, reqPath);
      return;
    }

    if (req.method === 'GET') {
      json(res, 200, buildSpawnPayload(state, state.spawns[spawnIndex]));
      return;
    }

    if (req.method === 'PATCH') {
      const body = await readJsonBody(req);
      state.spawns[spawnIndex] = {
        ...state.spawns[spawnIndex],
        ...body,
        id,
      };
      json(res, 200, buildSpawnPayload(state, state.spawns[spawnIndex]));
      return;
    }

    if (req.method === 'DELETE') {
      state.spawns.splice(spawnIndex, 1);
      json(res, 200, 'ok');
      return;
    }
  }

  const pathList = reqPath.match(/^\/api\/v1\/(grids|grid_entries)(\/count)?$/);
  if (req.method === 'GET' && pathList) {
    // An OR branch can match rows outside the first zone.
    const zoneId = reqUrl.searchParams.get('whereOr') ? null : getWhereNumber(reqUrl.searchParams, 'zoneid', 'zone_id');
    const rows = pathList[1] === 'grid_entries'
      ? pathRows(await loadEntries(zoneId), 'gridid')
      : pathRows(await loadGrids(zoneId), 'id');
    const matches = applyQuery(rows, reqUrl.searchParams);
    return json(res, 200, pathList[2] ? matches.length : matches);
  }

  if (req.method === 'PUT' && reqPath === '/api/v1/grid') {
    const body = normalizeGrid(state, await readJsonBody(req));
    await seedPath(body.id, body.zoneid);
    if (state.grids.some((row) => row.id === body.id && row.zoneid === body.zoneid)) {
      return json(res, 409, { error: 'Duplicate grid' });
    }
    state.nextGridId = Math.max(state.nextGridId, Number(body.id) + 1);
    state.grids.push(body);
    advancePath(state, body.zoneid, body.id);
    json(res, 200, clone(body));
    return;
  }

  const gridMatch = reqPath.match(/^\/api\/v1\/grid\/(\d+)$/);
  if (gridMatch) {
    const id = Number(gridMatch[1]);
    const zoneId = gridZone(reqUrl.searchParams);
    const body = req.method === 'PATCH' ? await readJsonBody(req) : null;
    if (req.method === 'GET' && databaseBridge && !initialized(zoneId, id)) {
      // Metadata-only reads still work when waypoint data is unavailable.
      const grid = await tryDatabase((db) => db.loadGrid(id, zoneId));
      if (grid?.id === id && (zoneId === null || grid.zoneid === zoneId) && !initialized(grid.zoneid, id)) {
        return json(res, 200, grid);
      }
    } else if (zoneId !== null) {
      await seedPath(id, zoneId);
    } else if (databaseBridge && !state.grids.some((row) => Number(row.id) === id)) {
      const grid = await tryDatabase((db) => db.loadGrid(id, null));
      if (grid) await seedPath(id, grid.zoneid);
    }
    const gridIndex = state.grids.findIndex((row) =>
      Number(row.id) === id && (zoneId === null || Number(row.zoneid) === zoneId)
    );

    if (gridIndex === -1) {
      notFound(res, reqPath);
      return;
    }

    if (req.method === 'GET') {
      json(res, 200, clone(state.grids[gridIndex]));
      return;
    }

    if (req.method === 'PATCH') {
      state.grids[gridIndex] = {
        ...state.grids[gridIndex],
        ...body,
        id,
      };
      const { zoneid } = state.grids[gridIndex];
      if (!initialized(zoneid, id)) advancePath(state, zoneid, id);
      json(res, 200, clone(state.grids[gridIndex]));
      return;
    }

    if (req.method === 'DELETE') {
      const [removed] = state.grids.splice(gridIndex, 1);
      advancePath(state, removed.zoneid, id);
      state.gridEntries = state.gridEntries.filter(
        (entry) => Number(entry.gridid) !== id || Number(entry.zoneid) !== Number(removed.zoneid)
      );
      json(res, 200, 'ok');
      return;
    }
  }

  if (req.method === 'PUT' && reqPath === '/api/v1/grid_entry') {
    const body = normalizeGridEntry(await readJsonBody(req));
    await seedPath(body.gridid, body.zoneid);
    if (state.gridEntries.some((row) => sameWaypoint(row, body))) {
      return json(res, 409, { error: 'Waypoint number is already in use' });
    }
    state.gridEntries.push(body);
    advancePath(state, body.zoneid, body.gridid);
    json(res, 200, clone(body));
    return;
  }

  const gridEntryMatch = reqPath.match(/^\/api\/v1\/grid_entry\/(\d+)$/);
  if (gridEntryMatch) {
    const id = Number(gridEntryMatch[1]);
    const body = req.method === 'PATCH' ? await readJsonBody(req) : null;
    const zoneId = gridZone(reqUrl.searchParams);
    await seedPath(id, zoneId);
    if (body && (body.gridid !== undefined || body.zoneid !== undefined)) {
      await seedPath(body.gridid ?? id, body.zoneid ?? zoneId);
    }
    const gridEntryIndex = findGridEntryIndex(
      state.gridEntries,
      id,
      reqUrl.searchParams
    );

    if (gridEntryIndex === -1) {
      notFound(res, reqPath);
      return;
    }

    if (req.method === 'GET') {
      json(res, 200, clone(state.gridEntries[gridEntryIndex]));
      return;
    }

    if (req.method === 'PATCH') {
      const before = state.gridEntries[gridEntryIndex];
      const after = { ...before, ...body };
      if (!sameWaypoint(before, after)) {
        if (state.gridEntries.some((row) => sameWaypoint(row, after))) {
          return json(res, 409, { error: 'Waypoint number is already in use' });
        }
        advancePath(state, before.zoneid, id);
        if (after.zoneid !== before.zoneid || after.gridid !== id) advancePath(state, after.zoneid, after.gridid);
      }
      state.gridEntries[gridEntryIndex] = after;
      json(res, 200, clone(after));
      return;
    }

    if (req.method === 'DELETE') {
      const [removed] = state.gridEntries.splice(gridEntryIndex, 1);
      advancePath(state, removed.zoneid, id);
      json(res, 200, 'ok');
      return;
    }
  }

  notFound(res, reqPath);
};
};

const createPreviewServer = ({
  databaseBridge = createPreviewDatabaseBridge(),
  distRoot = defaultDistRoot,
  host = '127.0.0.1',
  indexPath = defaultIndexPath,
  state = createPreviewState(),
  isolatedCacheRoot = null,
} = {}) => {
  const fixture = isolatedCacheRoot ? new Map() : null;
  const apiHandler = createApiHandler(state, databaseBridge, fixture);
  const sockets = new Set();

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, `http://${req.headers.host}`);
    const reqPath = reqUrl.pathname;

    if (reqPath.startsWith('/__sage-preview-fs/')) {
      handlePreviewFsRequest(req, res, reqPath, reqUrl, fixture);
      return;
    }

    if (reqPath.startsWith('/api/')) {
      apiHandler(req, res, reqPath, reqUrl).catch((error) => {
        console.error('[sage-preview] API error', error);
        json(res, 500, { error: error.message || 'Preview API failure' });
      });
      return;
    }

    serveSpa(res, reqUrl, distRoot, indexPath);
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => {
      sockets.delete(socket);
    });
  });

  server.on('upgrade', (req, socket) => {
    const reqPath = new URL(req.url, `http://${req.headers.host}`).pathname;
    if (reqPath !== '/api/v1/websocket') {
      socket.destroy();
      return;
    }

    const websocketKey = req.headers['sec-websocket-key'];
    if (!websocketKey) {
      socket.destroy();
      return;
    }

    const acceptKey = crypto
      .createHash('sha1')
      .update(
        `${websocketKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`,
        'binary'
      )
      .digest('base64');

    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${acceptKey}`,
        '\r\n',
      ].join('\r\n')
    );

    socket.on('error', () => {});
  });

  const close = () =>
    new Promise((resolve, reject) => {
      server.closeIdleConnections?.();
      server.closeAllConnections?.();

      for (const socket of sockets) {
        socket.destroy();
      }

      server.close((error) => {
        fixture?.clear();
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });

  return {
    close,
    host,
    server,
    state,
  };
};

if (require.main === module) {
  const requestedPort = process.argv[2] || process.env.PORT || '8104';
  const port = parseInt(requestedPort, 10);
  const host = process.env.HOST || '127.0.0.1';
  const { server } = createPreviewServer({ host });

  server.listen(port, host, () => {
    console.log(`[sage-preview] Serving ${defaultDistRoot}`);
    console.log(`[sage-preview] Preview available at http://${host}:${port}/sage`);
  });
}

module.exports = {
  createPreviewDatabaseBridge,
  createPreviewServer,
  createPreviewState,
  readZoneData,
};
