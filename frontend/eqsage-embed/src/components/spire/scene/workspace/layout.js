import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { placeAt, positionOf } from '../../drawers/location-data.js';
import { spawnYaw } from '../../../../viewer/helpers/spawnPlacement.js';
import { canScale, wrapHeading } from '../library/placement.js';

const resources = {
  npc: 'spawn_2', door: 'door', object: 'object', groundSpawn: 'ground_spawn', trap: 'trap', zonePoint: 'zone_point',
};
const guard = {
  npc: ['zone', 'version', 'spawngroup_id'],
  door: ['zone', 'version', 'doorid', 'name', 'opentype'],
  object: ['zoneid', 'version', 'objectname', 'type'],
  groundSpawn: ['zoneid', 'version', 'item', 'min_x', 'max_x', 'min_y', 'max_y'],
  trap: ['zone', 'version', 'effect'],
  zonePoint: ['zone', 'version', 'number', 'is_virtual'],
};
export const recordKey = ({ kind, row }) => kind + '/' + row.id;
export function entityPoint(kind, row) {
  const p = positionOf(kind, row);
  return p && new Vector3(p.x, p.y, p.z);
}

export function modelPercent(kind, row) {
  if (kind === 'door') return row.size || 100;
  if (kind === 'object') return row.type === 0 ? row.size_percentage || 100 : (row.size || 1) * 100;
  return 100;
}

export function initialLayout(items) {
  const [first] = items;
  const single = items.length === 1;
  const point = items.reduce((sum, item) => sum.addInPlace(item.point), Vector3.Zero()).scale(1 / items.length);
  const kind = single ? first.kind : 'layout';
  const heading = single ? first.initialHeading ?? first.row.heading ?? 0 : 0;
  const scalable = single && (kind === 'door' || kind === 'object' ||
    (kind === 'npc' && !!first.npc && first.nativeSize > 0 && canScale({ kind, row: first.npc })));
  return {
    point, heading, scale: modelPercent(kind, first.row), incline: first.row.incline ?? 0,
    entry: { kind, row: first.npc || first.row, scalable, rotatable: kind !== 'trap' },
    values: {}, offsets: null,
  };
}

// Keep the gesture relative to the initial transform. Offsets are always
// relative to the pivot, even after changing formation or aligning to ground.
export function layoutPositions(items, pose, origin) {
  const single = items.length === 1;
  const radians = spawnYaw(pose.heading - origin.heading);
  const c = Math.cos(radians), s = Math.sin(radians);
  return items.map((item, index) => {
    const base = pose.offsets?.[index] ?? item.point.subtract(origin.point);
    const point = new Vector3(
      pose.point.x + base.x * c + base.z * s,
      pose.point.y + base.y,
      pose.point.z + base.z * c - base.x * s,
    );
    const original = item.initialHeading ?? item.row.heading ?? 0;
    const heading = single ? pose.heading : pose.heading === 0 && pose.face === undefined
      ? original : wrapHeading((pose.face ?? original) + pose.heading);
    if (item.kind === 'trap') point.set(Math.round(point.x), Math.round(point.y), Math.round(point.z));
    return { ...item, point, heading,
      scale: single ? pose.scale : modelPercent(item.kind, item.row),
      incline: single ? pose.incline : item.row.incline ?? 0 };
  });
}

export function arrange(items, pose, origin, action, axis, floor) {
  const current = layoutPositions(items, pose, origin);
  const offsets = current.map(item => item.point.subtract(pose.point));
  if (action === 'floor') {
    if (items.length === 1) {
      const point = pose.point.clone();
      const y = floor(point);
      if (y == null || y === point.y) return pose;
      point.y = y;
      return { ...pose, point };
    }
    offsets.forEach((offset, i) => {
      const y = floor(current[i].point);
      if (y != null) offset.y = y - pose.point.y;
    });
  } else if (action === 'align') {
    offsets.forEach(offset => { offset[axis] = 0; });
  } else if (action === 'distribute') {
    const sorted = [...offsets].sort((a, b) => a[axis] - b[axis]);
    const low = sorted[0][axis];
    const spacing = (sorted.at(-1)[axis] - low) / (sorted.length - 1);
    sorted.forEach((offset, i) => { offset[axis] = low + spacing * i; });
  }
  const inverse = -spawnYaw(pose.heading - origin.heading);
  const c = Math.cos(inverse), s = Math.sin(inverse);
  return { ...pose, offsets: offsets.map(({ x, y, z }) => new Vector3(x * c + z * s, y, z * c - x * s)) };
}

function patch(resource, source, values, guards) {
  const changes = Object.fromEntries(Object.entries(values).filter(([key, value]) =>
    value !== source[key] && !(typeof value === 'number' && Number.isFinite(source[key]) &&
      Math.fround(value) === Math.fround(source[key]))));
  if (!Object.keys(changes).length) return null;
  const expected = Object.fromEntries([...guards, ...Object.keys(changes)].filter(key =>
    Object.hasOwn(source, key)).map(key => [key, source[key]]));
  if (Object.keys(changes).some(key => !Object.hasOwn(expected, key))) throw new Error('Incomplete record. Reload this zone.');
  return { resource, id: source.id, expected, changes };
}

export function layoutRows(next, pose, origin) {
  const rows = [];
  for (const item of next) {
    const { kind, row, point, heading, scale, incline, npc } = item;
    const values = { ...pose.values };
    if (!point.equalsWithEpsilon(entityPoint(kind, row), 0.000001)) {
      Object.assign(values, kind === 'door'
        ? { pos_x: point.z, pos_y: point.x, pos_z: point.y } : placeAt(kind, { ...row, ...values }, point));
    }
    if (kind !== 'trap' && heading !== (row.heading ?? 0)) values.heading = heading;
    if (next.length === 1 && incline !== origin.incline) values.incline = incline;
    if (next.length === 1 && scale !== origin.scale) {
      if (kind === 'door') values.size = scale;
      if (kind === 'object') {
        if (row.type === 0) values.size_percentage = scale;
        else values.size = scale / 100;
      }
      if (kind === 'npc') {
        const resize = patch('npc_type', npc, { size: Number((item.nativeSize * scale / 100).toFixed(3)) },
          ['name', 'race', 'gender']);
        if (resize) rows.push(resize);
      }
    }
    const change = patch(resources[kind], row, values, guard[kind]);
    if (change) rows.push(change);
  }
  return rows;
}
