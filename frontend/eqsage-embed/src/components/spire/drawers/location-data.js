import { deleteRecord, mergeRecord, patchRecord, postEdit, RecordConflict } from '../record-edit.js';
import { toDoorPlacement } from '../door-placement.js';
import { groundCenter, groundSpawnError, moveGroundSpawn } from './ground-spawn.js';

export const modelKey = name => name?.trim().replace(/_ACTORDEF$/i, '').toLowerCase();
export const itemModel = name => /^it\d+$/.test(modelKey(name)) ? modelKey(name) : null;

export const locations = {
  zonePoint  : { name: 'Zone Point', model: 'ZonePoint', field: 'zone' },
  object     : { name: 'Object', model: 'Object', field: 'zoneid' },
  trap       : { name: 'Trap', model: 'Trap', field: 'zone' },
  groundSpawn: { name: 'Ground Item', model: 'GroundSpawn', field: 'zoneid' },
};

export const effects = [
  ['Spell', 'Spell ID'],
  ['Alarm', 'Message Radius', 'Aggro Radius'],
  ['Mystic Spawn', 'NPC ID', 'Count'],
  ['Bandit Spawn', 'NPC ID', 'Count'],
  ['Damage', 'Minimum', 'Maximum'],
];

export function newLocation(kind, zone, rows) {
  const common = {
    version               : Number(zone.version ?? 0), min_expansion         : -1, max_expansion         : -1,
    content_flags         : null, content_flags_disabled: null,
  };
  if (kind === 'object') {
    return {
      ...common, zoneid         : Number(zone.zoneidnumber), xpos           : null, ypos           : null, zpos           : null,
      heading        : 0, objectname     : '', display_name   : '', type           : 0, itemid         : 0, charges        : 0,
      size_percentage: 100, size           : 1, solid_type     : 0, incline        : 0, tilt_x         : 0, tilt_y         : 0, icon           : 0,
    };
  }
  const base = { ...common, zone: zone.short_name, x: null, y: null, z: null };
  if (kind === 'trap') {
    return {
      ...base, chance                : 100, radius                : 5, maxzdiff              : 5, effect                : 1, effectvalue           : 100, effectvalue_2         : 50,
      message               : '', level                 : 1, skill                 : 0, respawn_time          : 60, respawn_var           : 0, triggered_number      : 0,
      group                 : 0, despawn_when_triggered: 0, undetectable          : 0,
    };
  }
  const taken = new Set(rows.map((row) => row.number));
  let number = 1;
  while (taken.has(number) && number <= 65535) {
    number++;
  }
  return {
    ...base, number, heading            : 0, is_virtual         : 1, height             : 10, width              : 10,
    zoneinst           : 0, target_zone_id     : 0, target_instance    : 0,
    target_x           : 0, target_y           : 0, target_z           : 0, target_heading     : 0, buffer             : 0, client_version_mask: 0xffffffff,
  };
}

export function positionOf(kind, row) {
  if (!row) {
    return null;
  }
  if (kind === 'groundSpawn') {
    return groundCenter(row);
  }
  const { x, y, z } = kind === 'object' ? { x: row.xpos, y: row.ypos, z: row.zpos }
    : kind === 'door' ? { x: row.pos_x, y: row.pos_y, z: row.pos_z } : row;
  return [x, y, z].every(Number.isFinite) ? { x: y, y: z, z: x } : null;
}

export function placeAt(kind, row, point) {
  if (kind === 'groundSpawn') {
    return moveGroundSpawn(row, point);
  }
  if (kind === 'object') {
    return { xpos: point.z, ypos: point.x, zpos: point.y };
  }
  if (kind === 'trap') {
    return { x: Math.round(point.z), y: Math.round(point.x), z: Math.round(point.y) };
  }
  return { x: point.z, y: point.x, z: point.y };
}

export function objectPlacement(row) {
  const placement = toDoorPlacement({
    pos_x  : row.xpos, pos_y  : row.ypos, pos_z  : row.zpos, heading: row.heading,
    incline: row.incline, size   : row.type === 0 ? row.size_percentage || 100 : (row.size || 1) * 100,
  });
  if (row.type !== 0) {
    placement.rotateX = row.tilt_x;
    placement.rotateZ = row.tilt_y;
  }
  return placement;
}

export function locationError(kind, row, rows) {
  if (kind === 'groundSpawn') {
    return groundSpawnError(row);
  }
  if (row.max_expansion >= 0 && row.min_expansion > row.max_expansion) {
    return 'Invalid expansion range';
  }
  if (kind === 'object' && !row.objectname?.trim()) {
    return true;
  }
  if (kind === 'zonePoint') {
    if (!row.target_zone_id) {
      return true;
    }
    if (row.number > 65535 || rows.some((other) => other.id !== row.id && other.number === row.number)) {
      return 'Zone point number is already in use or out of range';
    }
    if (row.is_virtual && !(row.height > 0 && row.width > 0)) {
      return 'Enter a positive width and height';
    }
  }
  if (kind === 'trap') {
    if (row.radius <= 0) {
      return 'Enter a positive radius';
    }
    if (row.effect === 4 && row.effectvalue > row.effectvalue_2) {
      return 'Invalid damage range';
    }
    if (row.effect === 0 && row.effectvalue <= 0) {
      return 'Choose a spell';
    }
    if ([2, 3].includes(row.effect) && (row.effectvalue <= 0 || row.effectvalue_2 <= 0)) {
      return 'Choose an NPC and a positive count';
    }
  }
  return !positionOf(kind, row);
}

export function locationApi(Spire, kind, zone) {
  const { model, field } = locations[kind];
  const resource = { object: 'object', trap: 'trap', zonePoint: 'zone_point', groundSpawn: 'ground_spawn' }[kind];
  const api = new Spire.SpireApiTypes[`${model }Api`](...Spire.SpireApi.cfg());
  const key = field === 'zone' ? zone.short_name : Number(zone.zoneidnumber);
  const version = Number(zone.version ?? 0);
  const versions = kind === 'trap' || version === -1 ? [version] : [version, -1];
  const inScope = (row) => row?.[field] === key && versions.includes(row.version);
  const clean = (row) => {
    const data = { ...row };
    if (field === 'zoneid') {
      delete data.zone;
    }
    if (kind === 'object') {
      delete data.item;
    }
    return data;
  };
  const latest = async (saved) => {
    const { data } = await api[`get${ model}`]({ id: saved.id });
    return clean(data);
  };
  return {
    async load() {
      const results = await Promise.all(versions.map(async (v) => {
        const query = new Spire.SpireQueryBuilder().where(field, '=', key)
          .where('version', '=', v).orderBy(['id']).limit(100000);
        const { data } = await api[`list${ model }s`](query.get());
        return data.filter((row) => inScope(row) && row.version === v).map(clean);
      }));
      return results.flat();
    },
    async save(saved, draft) {
      let data;
      if (!saved) {
        data = kind === 'zonePoint'
          ? await postEdit(Spire, resource, clean(draft))
          : (await api[`create${ model}`]({ [kind]: clean(draft) })).data;
      } else {
        const changes = Object.fromEntries(Object.entries(draft).filter(([key, value]) => saved[key] !== value));
        const current = await latest(saved);
        const identity = ['id', field, 'version'];
        const merged = mergeRecord(saved, current, changes, identity);
        if (locationError(kind, merged, [])) {
          throw new RecordConflict(current);
        }
        const guard = [
          ['min_expansion', 'max_expansion'], ['min_x', 'max_x'], ['min_y', 'max_y'],
          ['effect', 'effectvalue', 'effectvalue_2'], ['is_virtual', 'height', 'width'],
        ].filter((group) => group.some((key) => key in changes)).flat();
        data = await patchRecord(Spire, resource, saved.id, current, changes, [...identity, ...guard]);
      }
      if (!data?.id || !inScope(data)) {
        throw new Error('Missing saved record');
      }
      return clean(data);
    },
    remove(saved) {
      return deleteRecord(Spire, resource, clean(saved));
    },
  };
}
