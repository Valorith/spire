import { isInvisibleDoor } from '../../door-placement.js';
import { locationError, positionOf } from '../../drawers/location-data.js';
import { doorChain, indexDoors, teleport } from '../../../../viewer/helpers/doorLinks.js';

export const layerNames = { groundSpawn: 'Ground item', zonePoint: 'Zone point', trap: 'Trap', door: 'Door',
  npc: 'Spawn', object: 'Object' };

export const titleOf = (kind, row) => {
  const name = kind === 'npc' ? row.spawnentries?.find(e => e?.npc_type)?.npc_type.name?.replace(/^#+/, '').replaceAll('_', ' ') :
    kind === 'object' ? row.display_name || row.objectname : row.name;
  return (name || layerNames[kind]) + ' #' + (kind === 'door' ? row.doorid : row.id);
};

export function issue(kind, row, reason, action, section = 'Records', point = positionOf(kind, row)) {
  return { kind, record: row, reason, action, section, point, title: titleOf(kind, row),
    key: kind + '/' + row.id + '/' + section + '/' + reason };
}

export function checkScene({ spawns, doors, locations, zones, failures = [], waypointsLoaded = true,
  missing = new Set(), models = new Set() }) {
  const warnings = [], positions = new Map();
  const numbers = indexDoors(doors);
  const names = new Set(zones.map(z => z.short_name?.toLowerCase()).filter(Boolean));
  const zoneIds = new Set(zones.map(z => z.zoneidnumber));
  const points = locations.zonePoint || [];
  const pointNumbers = new Set();
  const duplicatePoints = new Set();
  for (const p of points) {
    if (pointNumbers.has(p.number)) duplicatePoints.add(p.number);
    pointNumbers.add(p.number);
  }
  const check = (kind, row) => {
    const point = positionOf(kind, row);
    const problem = (text, action, group) => warnings.push(issue(kind, row, text, action, group));
    if (!point) problem('Missing coordinates', 'record');
    else if (kind !== 'zonePoint' && kind !== 'trap' && !(kind === 'door' && isInvisibleDoor(row))) {
      // Co-located spawns can be intentional (e.g. mutually exclusive events).
      // Flag them for inspection, never merge or delete them automatically.
      const key = [kind, ...[point.x, point.y, point.z].map(x => Math.round(x * 10))].join('/');
      const other = positions.get(key);
      if (other) problem('Same position as #' + other.id, 'layout', 'Review');
      else positions.set(key, row);
    }
    if (['npc', 'door'].includes(kind) && row.max_expansion >= 0 && row.min_expansion > row.max_expansion) {
      problem('Invalid expansion range', 'record');
    }
    if (kind === 'npc') {
      const entries = row.spawnentries || [];
      if (!row.spawngroup && !entries.length) problem('Missing group #' + row.spawngroup_id, 'menu');
      else if (!entries.length) problem('Empty spawn group', 'menu');
      else {
        const lost = entries.find(e => !e?.npc_type);
        if (lost) problem('Missing NPC #' + lost.npc_id, 'menu');
        if (!entries.some(e => e?.chance > 0)) problem('No positive spawn weight', 'menu');
        if (entries.some(e => e && (e.min_time > 24 || e.max_time > 24 ||
            (e.max_expansion >= 0 && e.min_expansion > e.max_expansion)))) problem('Invalid spawn filters', 'menu');
      }
      if (missing.has(row.id)) problem('Missing NPC model', 'menu', 'Models');
      const g = row.spawngroup;
      if (g && (g.min_x > g.max_x || g.min_y > g.max_y)) problem('Inverted roam bounds', 'roam');
      if (row.pathgrid > 0 && waypointsLoaded && !failures.includes('waypoints')) {
        if (!row.grid?.length) problem('No points for grid #' + row.pathgrid, 'patrol');
        else if (row.grid.length === 1) problem('Single waypoint', 'patrol', 'Review');
      }
    } else if (kind === 'door') {
      if (!failures.includes('doors') && !isInvisibleDoor(row) && !models.has('door/' + row.id)) {
        problem('Missing door model', 'record', 'Models');
      }
      if (numbers.get(row.doorid & 255) === null) problem('Duplicate door number', 'record');
      const { problem: link } = doorChain(row, numbers);
      if (link) problem(link, 'doorBehavior');
      if (teleport(row) && (!row.dest_zone || (names.size && !names.has(row.dest_zone.toLowerCase())))) {
        problem('Unknown portal destination', 'doorBehavior');
      }
    } else {
      const reason = locationError(kind, row, []);
      if (typeof reason === 'string') problem(reason, 'record');
      else if (reason && point) problem(kind === 'zonePoint' ? 'Missing destination' :
        kind === 'groundSpawn' ? 'Missing item or model' : 'Missing object name', 'record');
      if (kind === 'zonePoint') {
        if (duplicatePoints.has(row.number)) problem('Duplicate zone point number', 'record');
        if (row.target_zone_id && zoneIds.size && !zoneIds.has(row.target_zone_id)) problem('Unknown zone #' + row.target_zone_id, 'record');
      }
      if (kind === 'trap' && (row.chance < 0 || row.chance > 100 || row.maxzdiff < 0)) problem('Invalid trap chance or height', 'record');
      const fixedItem = kind === 'groundSpawn' && row.min_x === row.max_x && row.min_y === row.max_y;
      if (point && !reason && (fixedItem || kind === 'object') && locations.ready?.[kind] && !models.has(kind + '/' + row.id)) {
        problem('Model unavailable in scene', 'record', 'Models');
      }
    }
  };
  for (const row of spawns) check('npc', row);
  for (const row of doors) check('door', row);
  for (const kind of ['trap','zonePoint','groundSpawn','object']) {
    for (const row of locations[kind] || []) check(kind, row);
  }
  return warnings;
}
