const { createHash, randomUUID } = require('node:crypto');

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
    if (resource === 'spawn_2') {
      const restore = randomUUID();
      const removed = state.removedSpawns ??= new Map();
      if (removed.size >= 512) removed.delete(removed.keys().next().value);
      removed.set(restore, row);
      return ok({ id, restore });
    }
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

const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const finiteFloat = value => Number.isFinite(value) && Number.isFinite(Math.fround(value));

function validLootRoll(body, row) {
  return (body.chance <= 100 || body.chance === row?.chance) &&
    (body.multiplier > 0 || row?.multiplier === 0);
}

function validInventoryEdit(body, loot) {
  const { action, npc_id, item_id, replacement_id, scope, revision } = body;
  if (!['add', 'update', 'remove', 'replace'].includes(action) || !['shared', 'npc'].includes(scope) ||
      !Number.isSafeInteger(npc_id) || npc_id <= 0 || !Number.isSafeInteger(item_id) || item_id <= 0 ||
      typeof revision !== 'string' || revision.length !== 64) return false;
  if (action === 'replace' ? !Number.isSafeInteger(replacement_id) || replacement_id <= 0 || replacement_id === item_id
    : (replacement_id ?? 0) !== 0) return false;
  if (!integer(body.slot ?? 0, 0, Number.MAX_SAFE_INTEGER) ||
      !integer(body.drop_id ?? 0, loot && action !== 'add' ? 1 : 0, Number.MAX_SAFE_INTEGER)) return false;
  if (action === 'remove') return true;
  if (loot) return finiteFloat(body.chance) && body.chance >= 0 && integer(body.charges, 0, 65535) &&
    typeof body.equip === 'boolean' && integer(body.multiplier, 0, 255) && (action !== 'add' || validLootRoll(body));
  return integer(body.probability, 0, 100) && integer(body.level, 0, 255) &&
    integer(body.faction, -32768, 32767) && integer(body.alt_cost, 0, 65535);
}

function groupLoot(state, body) {
  const { group_id, revisions } = body;
  if (!Number.isSafeInteger(group_id) || group_id <= 0 || !revisions || body.action !== 'add' ||
      body.drop_id || body.npc_id || body.replacement_id || !Object.keys(revisions).length) return invalid();
  const ids = state.spawnentries.filter(e => e.spawngroup_id === group_id).map(e => e.npc_id);
  if (ids.length !== Object.keys(revisions).length) return conflict();
  for (const id of ids) {
    const [code, data] = inventory(state, 'GET', 'loot', id);
    if (code !== 200 || !revisions[id] || revisions[id] !== data.revision) return conflict();
  }
  const staged = { ...state, npcTypes: structuredClone(state.npcTypes), inventories: structuredClone(state.inventories) };
  const list_ids = {};
  const edited = new Map();
  for (const id of ids) {
    const npc = staged.npcTypes.find(n => n.id === id);
    const list = npc.loottable_id;
    if (list && edited.has(list)) {
      list_ids[id] = npc.loottable_id = edited.get(list);
      continue;
    }
    const [, current] = inventory(staged, 'GET', 'loot', id);
    const shared = list && !staged.npcTypes.some(n => n.loottable_id === list && !ids.includes(n.id));
    const [code, result] = inventory(staged, 'POST', 'loot', null,
      { ...body, npc_id: id, revision: current.revision, scope: shared ? 'shared' : 'npc' });
    if (code !== 200) return [code, result];
    list_ids[id] = result.list_id;
    if (list) edited.set(list, result.list_id);
  }
  for (const npc of state.npcTypes) if (list_ids[npc.id]) npc.loottable_id = list_ids[npc.id];
  state.inventories = staged.inventories;
  return ok({ list_ids });
}

function inventory(state, method, kind, id, body) {
  const loot = kind === 'loot';
  if (loot && method === 'POST' && id == null && body?.scope === 'group') return groupLoot(state, body);
  if (method !== 'GET' && (method !== 'POST' || id != null || !validInventoryEdit(body, loot))) return invalid();
  const owner = state.npcTypes.find(row => row.id === (id ?? body.npc_id));
  if (!owner) return conflict();
  const field = loot ? 'loottable_id' : 'merchant_id';
  const listId = owner[field] || 0;
  const owners = listId ? state.npcTypes.filter(row => row[field] === listId).map(row => row.id).sort((a, b) => a - b) : [];
  const users = owners.length;
  const key = kind + ':' + (listId || 'new-' + owner.id);
  const lists = state.inventories;
  const data = lists[key] ?? { loot: [], stock: [], drops: [], links: [] };
  const revision = createHash('sha256').update(JSON.stringify([key, owner.id, owner.name, owners, data])).digest('hex');
  if (method === 'GET') {
    const ids = new Set((loot ? data.loot : data.stock)?.map(row => loot ? row.item_id : row.item));
    const items = {};
    if (ids.size) {
      for (const item of state.items) {
        if (ids.delete(item.id)) items[item.id] = item;
        if (!ids.size) break;
      }
    }
    return ok({ ...data, revision, npc_id: id, list_id: listId, users, items });
  }
  if (body.revision !== revision) return conflict();
  const item = body.item_id;
  const replacement = body.action === 'replace' ? body.replacement_id : item;
  if (['add', 'replace'].includes(body.action) && !state.items.some(row => row.id === replacement)) return conflict();
  let drop = body.drop_id;
  if (loot && drop && (!data.links.some(link => link.lootdrop_id === drop) ||
    !data.drops.some(row => row.id === drop))) return conflict();
  const next = structuredClone(data);
  const adding = body.action === 'add';
  if (loot && adding && !drop) {
    drop = 1 + Math.max(0, ...next.drops.map(row => row.id), ...next.links.map(row => row.lootdrop_id));
    next.drops.push({ id: drop, name: owner.name });
    next.links.push({ lootdrop_id: drop, probability: 100, multiplier: 1 });
  }
  const rows = loot ? next.loot : next.stock;
  const index = rows.findIndex(row => loot ? row.lootdrop_id === drop && row.item_id === item :
    row.item === item && (adding || row.slot === body.slot));
  if (adding !== (index < 0)) return conflict();
  if (loot && !adding && body.action !== 'remove' && !validLootRoll(body, rows[index])) return invalid();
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

// Spawn2 scalar columns. Omitted numeric fields on sparse fixture records
// have the same zero value as omitted fields in a Go spawn snapshot.
const positionKeys = ['x', 'y', 'z', 'heading'];
const spawnNumbers = ['id', 'spawngroup_id', 'version', 'respawntime', 'variance', 'pathgrid',
  'path_when_zone_idle', '_condition', 'cond_value', 'animation', 'min_expansion', 'max_expansion'];
function sameSpawn(row, source) {
  return same(row, source, ['zone', 'content_flags', 'content_flags_disabled']) &&
    spawnNumbers.every(key => (source[key] ?? 0) === (row[key] ?? 0)) &&
    positionKeys.every(key => finiteFloat(source[key] ?? 0) && Math.fround(source[key] ?? 0) === Math.fround(row[key] ?? 0));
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
  if (resource === 'spawn_restore') {
    const row = state.removedSpawns?.get(body.token);
    if (!row || state.spawns.some(s => s.id === row.id) ||
        !state.spawngroups.some(group => group.id === row.spawngroup_id)) return conflict();
    const zone = state.zoneData.find(z => z.short_name === row.zone && (row.version === -1 || (z.version ?? 0) === row.version));
    if (!zone || (row.pathgrid > 0 && !state.grids.some(g => g.id === row.pathgrid && g.zoneid === zone.zoneidnumber))) return conflict();
    const spawnentries = state.spawnentries.filter(entry => entry.spawngroup_id === row.spawngroup_id)
      .map(entry => ({ ...entry, npc_type: state.npcTypes.find(npc => npc.id === entry.npc_id) }));
    state.spawns.push(row);
    state.removedSpawns.delete(body.token);
    return ok({ ...row, spawnentries });
  }
  if (resource === 'spawnentry') return editEntries(state, body);
  if (resource === 'spawn_copy') {
    const { source, mode, name, position } = body;
    const version = body.version ?? 0;
    if (!Number.isInteger(version) || version < -32768 || version > 32767 ||
        !positionKeys.every(key => finiteFloat(position?.[key])) || position.heading < 0 || position.heading > 512 ||
        !['link', 'copy'].includes(mode) || (mode === 'copy' &&
          (typeof name !== 'string' || !name.trim() || Buffer.byteLength(name) > 64)) ||
        !Array.isArray(source?.spawnentries) || !source.spawnentries.length ||
        source.spawnentries.some(e => !(e?.npc_id > 0) || e.spawngroup_id !== source.spawngroup_id)) return invalid();
    const row = state.spawns.find(s => s.id === source?.id);
    const group = state.spawngroups.find(g => g.id === row?.spawngroup_id);
    if (!row || !group || !sameSpawn(row, source) ||
        (version !== row.version && row.version !== -1)) return conflict();
    if (!state.zoneData.some(zone => zone.short_name === row.zone && (zone.version ?? 0) === version)) {
      return conflict('Zone no longer exists. Reload the zone.');
    }
    const entries = state.spawnentries.filter(entry => entry.spawngroup_id === group.id);
    if (!entries.length || entries.length !== source.spawnentries?.length || entries.some(entry =>
      !state.npcTypes.some(npc => npc.id === entry.npc_id) ||
      !source.spawnentries.some(expected => same(entry, expected, entryFields)))) return conflict();
    let next = group;
    if (mode === 'copy') {
      next = { ...group, id: state.nextSpawngroupId++, name };
      if (next.max_x > next.min_x && next.max_y > next.min_y) {
        for (const key of ['min_x', 'max_x']) next[key] += position.x - row.x;
        for (const key of ['min_y', 'max_y']) next[key] += position.y - row.y;
      }
      state.spawngroups.push(next);
      state.spawnentries.push(...entries.map(entry => ({ ...entry, spawngroup_id: next.id })));
    }
    const { x, y, z, heading } = position;
    const created = { ...row, x, y, z, heading, version, id: state.nextSpawnId++, spawngroup_id: next.id, pathgrid: 0 };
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
    if (body.npc_size != null && (resource !== 'spawn_template' || !Number.isFinite(body.npc_size) ||
      body.npc_size <= 0 || !Number.isFinite(Math.fround(body.npc_size)))) return invalid();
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
      if (body.npc_size != null) npc.size = body.npc_size;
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
