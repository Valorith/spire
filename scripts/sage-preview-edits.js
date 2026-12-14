const { randomUUID } = require('node:crypto');

// Keep the preview's editor writes synchronous after reading the body. No
// other request can observe or modify a partially validated transaction.
const copyTables = new Set([
  'adventure_template', 'doors', 'global_loot', 'spawn_conditions', 'spawn_condition_values',
  'spawn_events', 'grid', 'grid_entries', 'spawn2', 'spawngroup', 'spawnentry', 'traps',
  'zone_points', 'blocked_spells', 'char_create_combinations', 'character_exp_modifiers',
  'fishing', 'forage', 'graveyard', 'ground_spawns', 'object', 'quest_globals', 'zone_flags',
]);

function validCopyTables(tables) {
  const selected = new Set(tables);
  const requires = [
    ['spawngroup', 'spawn2'], ['spawnentry', 'spawngroup'], ['grid_entries', 'grid'],
    ['spawn_condition_values', 'spawn_conditions'], ['spawn_events', 'spawn_conditions'],
  ];
  return selected.size === tables.length && tables.every((key) => copyTables.has(key)) &&
    requires.every(([child, parent]) => !selected.has(child) || selected.has(parent));
}

const conflict = (error = 'Record changed on the server') => [409, { error }];
const invalid = (error = 'Invalid zone edit') => [400, { error }];
const ok = (value) => [200, value];
const same = (row, expected, fields) => fields.every((key) => (row[key] ?? null) === (expected[key] ?? null));
const hasPointNumber = (rows, point) => rows.some((row) =>
  row.id !== point.id && row.zone === point.zone && row.number === point.number &&
  (row.version === point.version || row.version === -1 || point.version === -1));

const pointKeys = ['gridid', 'zoneid', 'number'];
const pointFields = [...pointKeys, 'x', 'y', 'z', 'pause', 'heading', 'centerpoint'];
const pathPoints = (state, zoneid, gridid) => state.gridEntries
  .filter((row) => row.zoneid === zoneid && row.gridid === gridid)
  .sort((a, b) => a.number - b.number);
const samePath = (points, expected, editing) => points.length === expected.length &&
  points.every((row, i) => expected[i] && same(row, expected[i], row === editing ? pointKeys : pointFields));

const currentRevision = (state, zoneid, gridid) =>
  state.pathRevisions?.get(`${zoneid}/${gridid}`) ?? `initial-0-${zoneid}-${gridid}`;
function rememberPath(state, zoneid, gridid, revision) {
  state.pathRevisions ??= new Map();
  state.pathRevisions.set(`${zoneid}/${gridid}`, revision);
  return revision;
}
const advancePath = (state, zoneid, gridid) => rememberPath(state, zoneid, gridid, randomUUID());

function editRow(state, resource, id, { expected, changes, expected_path, revision }, remove) {
  const collections = {
    spawn_2: state.spawns, spawngroup: state.spawngroups, npc_type: state.npcTypes,
    object: state.objects, trap: state.traps, ground_spawn: state.groundSpawns, zone_point: state.zonePoints,
    door: state.doors, zone: state.zoneData, grid: state.grids, grid_entry: state.gridEntries,
  };
  const rows = collections[resource];
  if (!Array.isArray(rows) || !expected) return invalid();
  if (remove) {
    if (!['door', 'object', 'trap', 'ground_spawn', 'zone_point', 'spawn_2'].includes(resource) ||
        expected.id !== id || Object.keys(changes ?? {}).length) return invalid();
    const index = rows.findIndex((row) => row.id === id);
    if (index < 0) return conflict();
    const row = rows[index];
    const fields = Object.keys(row).filter((key) =>
      !['spawnentries', 'spawngroup', 'item', 'condition_value_filter'].includes(key));
    if (!fields.every((key) => Object.hasOwn(expected, key))) return invalid();
    if (!same(row, expected, Object.keys(expected))) return conflict();
    rows.splice(index, 1);
    return ok({ id });
  }
  if (!changes || !Object.keys(changes).length) return invalid();
  if (resource === 'grid_entry' && (!Array.isArray(expected_path) || !expected_path.length ||
      typeof revision !== 'string' || !revision)) return invalid();
  if (resource === 'zone_point' && Object.hasOwn(changes, 'target_zone_id') &&
      (!Number.isInteger(changes.target_zone_id) || changes.target_zone_id <= 0)) return invalid();
  const keys = resource === 'grid_entry' ? ['zoneid', 'number', 'gridid'] : resource === 'grid' ? ['zoneid', 'id'] : ['id'];
  if (!Object.keys(changes).every((key) => !keys.includes(key) && Object.hasOwn(expected, key) &&
      /^[a-z_][a-z0-9_]*$/.test(key) && !['__proto__', 'constructor', 'prototype'].includes(key))) return invalid();
  const row = rows.find((row) => (resource === 'grid_entry' ? row.gridid : row.id) === id &&
    same(row, expected, keys.slice(0, -1)));
  if (!row || !same(row, expected, Object.keys(expected))) return conflict();
  if (resource === 'grid_entry' && (!state.grids.some((g) => g.id === id && g.zoneid === row.zoneid) ||
      revision !== currentRevision(state, row.zoneid, id) ||
      !samePath(pathPoints(state, row.zoneid, id), expected_path, row))) return conflict('The path changed');
  if (resource === 'spawn_2' && Object.hasOwn(changes, 'pathgrid')) {
    if (!Number.isInteger(changes.pathgrid) || changes.pathgrid < 0 || Object.hasOwn(changes, 'zone')) return invalid();
    if (changes.pathgrid && !state.grids.some((grid) => grid.id === changes.pathgrid &&
        state.zoneData.some((zone) => zone.short_name === row.zone && grid.zoneid === zone.zoneidnumber))) {
      return conflict('Grid no longer exists in this zone');
    }
  }
  if (resource === 'zone_point' && ['zone', 'version', 'number'].some((key) => Object.hasOwn(changes, key))) {
    const next = { ...row, ...changes };
    if (!state.zoneData.some((zone) => zone.short_name === next.zone)) {
      return conflict('Zone no longer exists');
    }
    if (hasPointNumber(rows, next)) return conflict('Zone point number is already in use');
  }
  return ok(Object.assign(row, changes));
}

const entryFields = ['npc_id', 'spawngroup_id', 'chance', 'condition_value_filter', 'min_time', 'max_time',
  'min_expansion', 'max_expansion', 'content_flags', 'content_flags_disabled'];

function editEntries(state, { group_id, expected, entries }) {
  if (!Array.isArray(expected) || !Array.isArray(entries) || !entries.some((row) => row.chance > 0) ||
      entries.some((row) => row.spawngroup_id !== group_id || !Number.isInteger(row.chance) ||
        row.chance < 0 || row.chance > 32767) ||
      new Set(entries.map((row) => row.npc_id)).size !== entries.length) return invalid();
  const saved = state.spawnentries.filter((row) => row.spawngroup_id === group_id);
  if (!state.spawngroups.some((group) => group.id === group_id) ||
      saved.length !== expected.length || saved.some((row) => !expected.some((old) => same(row, old, entryFields))) ||
      entries.some((entry) => !saved.some((row) => row.npc_id === entry.npc_id) &&
        !state.npcTypes.some((npc) => npc.id === entry.npc_id))) return conflict();
  state.spawnentries = state.spawnentries.filter((row) => row.spawngroup_id !== group_id).concat(entries);
  return ok({ group_id });
}

function nextGridId(state, zoneid) {
  const used = new Set(state.grids.filter((g) => g.zoneid === zoneid).map((g) => g.id));
  let last = 0;
  for (const id of used) last = Math.max(last, id);
  for (const entry of state.gridEntries) {
    if (entry.zoneid === zoneid) used.add(entry.gridid);
  }
  while (last < 2147483647 && used.has(last + 1)) last++;
  if (last < 2147483647) return last + 1;
  let free = 1;
  while (used.has(free)) free++;
  return free;
}

function editPath(state, { action, zoneid, gridid, expected, spawn_id, point, number, revision }, allocation) {
  if (!Array.isArray(expected) || !['delete', 'add'].includes(action) || !(zoneid > 0) ||
      !Number.isInteger(gridid) || gridid < 0 || (action === 'add' && !point)) return invalid();
  const creating = gridid === 0;
  if (creating && (action !== 'add' || expected.length)) return invalid();
  if (!creating && (typeof revision !== 'string' || !revision)) return invalid();
  if (creating) gridid = nextGridId(allocation, zoneid);
  else if (!state.grids.some((grid) => grid.zoneid === zoneid && grid.id === gridid) ||
    revision !== currentRevision(state, zoneid, gridid)) return conflict();
  const points = pathPoints(state, zoneid, gridid);
  if (!samePath(points, expected)) return conflict();
  if (action === 'delete') {
    const index = points.findIndex((p) => p.number === number);
    if (index < 0) return conflict();
    const [removed] = points.splice(index, 1);
    state.gridEntries.splice(state.gridEntries.indexOf(removed), 1);
    for (const row of points.slice(index)) row.number--;
    return ok({ points, revision: advancePath(state, zoneid, gridid) });
  }
  const spawn = state.spawns.find((row) => row.id === spawn_id);
  if (!spawn || spawn.pathgrid !== (creating ? 0 : gridid) ||
      !state.zoneData.some((row) => row.zoneidnumber === zoneid && row.short_name === spawn.zone)) return conflict();
  const grid = creating ? { id: gridid, zoneid, type: 0, type_2: 1 } : undefined;
  const added = { ...point, zoneid, gridid, number: (points.at(-1)?.number ?? 0) + 1 };
  if (grid) {
    state.grids.push(grid);
    state.nextGridId = Math.max(state.nextGridId, gridid + 1);
    spawn.pathgrid = gridid;
  }
  state.gridEntries.push(added);
  return ok({ grid, point: added, points: [...points, added], revision: advancePath(state, zoneid, gridid) });
}

function inventory(state, method, kind, id, body) {
  const owner = state.npcTypes.find(row => row.id === (id ?? body.npc_id));
  if (!owner) return conflict();
  const loot = kind === 'loot';
  const field = loot ? 'loottable_id' : 'merchant_id';
  const listId = owner[field] || 0;
  const users = listId ? state.npcTypes.filter(row => row[field] === listId).length : 0;
  const key = kind + ':' + (listId || 'new-' + owner.id);
  const lists = state.inventories;
  const data = lists[key] ??= { revision: randomUUID(), loot: [], stock: [], drops: [], links: [] };
  if (method === 'GET') return ok({ ...data, npc_id: id, list_id: listId, users,
    items: Object.fromEntries(state.items.map(item => [item.id, item])) });
  if (method !== 'POST' || body.revision !== data.revision) return conflict();
  const item = body.item_id;
  const replacement = body.action === 'replace' ? body.replacement_id : item;
  if (['add', 'replace'].includes(body.action) && !state.items.some(row => row.id === replacement)) return conflict();
  let drop = body.drop_id;
  const next = structuredClone(data);
  const adding = body.action === 'add';
  if (loot && adding && !drop) {
    drop = 1 + Math.max(0, ...next.drops.map(row => row.id));
    next.drops.push({ id: drop, name: owner.name });
    next.links.push({ lootdrop_id: drop, probability: 100, multiplier: 1 });
  }
  const rows = loot ? next.loot : next.stock;
  const index = rows.findIndex(row => loot ? row.lootdrop_id === drop && row.item_id === item :
    row.item === item && (adding || row.slot === body.slot));
  if (adding !== (index < 0)) return conflict();
  if (body.action === 'replace' && rows.some(row => loot
    ? row.lootdrop_id === drop && row.item_id === replacement : row.item === replacement)) return conflict();
  if (body.action === 'remove') rows.splice(index, 1);
  else {
    const fields = loot ? { item_id: replacement, lootdrop_id: drop, chance: body.chance, item_charges: body.charges,
      equip_item: Number(body.equip), multiplier: body.multiplier } : {
      item: replacement, slot: adding ? 1 + Math.max(0, ...rows.map(row => row.slot)) : body.slot, probability: body.probability,
      level_required: body.level, alt_currency_cost: body.alt_cost, faction_required: body.faction,
    };
    if (adding) rows.push(fields);
    else Object.assign(rows[index], fields);
  }
  if (!listId || (users > 1 && body.scope === 'npc')) {
    owner[field] = 1 + Math.max(0, ...state.npcTypes.map(row => row[field] || 0));
  }
  next.revision = randomUUID();
  lists[kind + ':' + owner[field]] = next;
  return ok({ list_id: owner[field], drop_id: drop });
}

function editPreview(state, method, resource, id, body, allocation = state) {
  if (!body || typeof body !== 'object') return invalid();
  if (resource === 'loot' || resource === 'merchant') return inventory(state, method, resource, id, body);
  if (method === 'GET' && resource === 'grid_entry') {
    const { zoneid } = body;
    if (!(id > 0) || !Number.isSafeInteger(zoneid) || zoneid <= 0) return invalid();
    const grid = state.grids.find((row) => row.zoneid === zoneid && row.id === id);
    if (!grid) return [404, { code: 'grid_not_found', error: 'Grid no longer exists' }];
    // A successful fixture fallback also initializes the path. A later
    // database recovery must not overwrite edits to that snapshot.
    const revision = rememberPath(state, zoneid, id, currentRevision(state, zoneid, id));
    return ok({ grid, points: pathPoints(state, zoneid, id), revision });
  }
  if ((method === 'PATCH' || method === 'DELETE') && id > 0) {
    return editRow(state, resource, id, body, method === 'DELETE');
  }
  if (method !== 'POST' || id != null) return invalid();
  if (resource === 'spawnentry') return editEntries(state, body);
  if (resource === 'spawn_copy') {
    const { source, mode, name, position, version } = body;
    const row = state.spawns.find(s => s.id === source?.id);
    const group = state.spawngroups.find(g => g.id === row?.spawngroup_id);
    if (!row || !group || !same(row, source, ['zone', 'version', 'spawngroup_id', 'x', 'y', 'z', 'heading']) ||
        (version !== row.version && row.version !== -1)) return conflict();
    const entries = state.spawnentries.filter(entry => entry.spawngroup_id === group.id);
    if (!entries.length || entries.length !== source.spawnentries?.length || entries.some(entry =>
      !source.spawnentries.some(expected => same(entry, expected, Object.keys(expected))))) return conflict();
    let next = group;
    if (mode === 'copy') {
      next = { ...group, id: state.nextSpawngroupId++, name };
      if (next.max_x > next.min_x && next.max_y > next.min_y) {
        for (const key of ['min_x', 'max_x']) next[key] += position.x - row.x;
        for (const key of ['min_y', 'max_y']) next[key] += position.y - row.y;
      }
      state.spawngroups.push(next);
      state.spawnentries.push(...entries.map(entry => ({ ...entry, spawngroup_id: next.id })));
    } else if (mode !== 'link') return invalid();
    const created = { ...row, ...position, version, id: state.nextSpawnId++, spawngroup_id: next.id, pathgrid: 0 };
    state.spawns.push(created);
    return ok({ ...created, spawngroup: next, spawnentries: state.spawnentries.filter(s => s.spawngroup_id === next.id) });
  }
  if (resource === 'grid_entry') return editPath(state, body, allocation);
  if (resource === 'zone_point') {
    if (!body.zone || !body.target_zone_id || body.id) return invalid();
    if (!state.zoneData.some((row) => row.short_name === body.zone) || hasPointNumber(state.zonePoints, body)) {
      return conflict('Missing zone or duplicate zone point number');
    }
    const row = { ...body, id: state.nextZonePointId++ };
    state.zonePoints.push(row);
    return ok(row);
  }
  if (resource === 'spawn_2' || resource === 'spawn_template') {
    const { name, spawn } = body;
    let { npc_id } = body;
    if (!name || !spawn?.zone || spawn.id || spawn.pathgrid) return invalid();
    if (!state.zoneData.some((row) => row.short_name === spawn.zone &&
        (spawn.version === -1 || (row.version ?? 0) === (spawn.version ?? 0)))) {
      return conflict('Zone no longer exists. Reload the zone.');
    }
    const source = state.npcTypes.find(row => row.id === npc_id);
    if (!source || state.spawngroups.some((row) => row.name === name)) {
      return conflict();
    }
    let npc;
    if (resource === 'spawn_template') {
      if (typeof body.npc_name !== 'string' || /\p{Cc}/u.test(body.npc_name)) return invalid();
      const npcName = body.npc_name.trim().replace(/\s+/g, '_');
      if (!/[^_#0-9]/.test(npcName) || Buffer.byteLength(npcName) > 64) return invalid();
      if (source.name !== body.template_name) return conflict('NPC template changed. Select it again.');
      npc_id = state.npcTypes.reduce((id, row) => Math.max(id, row.id), 0) + 1;
      npc = { ...source, id: npc_id, name: npcName };
      state.npcTypes.push(npc);
    }
    const spawngroup_id = state.nextSpawngroupId++;
    const created = { ...spawn, spawngroup_id, id: state.nextSpawnId++, pathgrid: 0 };
    state.spawngroups.push({ id: spawngroup_id, name });
    state.spawns.push(created);
    const entry = {
      spawngroup_id, npc_id, chance: 100, condition_value_filter: 1, min_time: 0, max_time: 0,
      min_expansion: -1, max_expansion: -1, content_flags: null, content_flags_disabled: null,
    };
    state.spawnentries.push(entry);
    if (npc) return ok({ ...created, spawnentries: [{ ...entry, npc_type: npc }] });
    return ok(created);
  }
  return invalid();
}

module.exports = { editPreview, validCopyTables, hasPointNumber, advancePath };
