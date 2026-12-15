import { newGroundSpawn } from '../../drawers/ground-spawn.js';
import { itemModel, modelKey, newLocation, placeAt } from '../../drawers/location-data.js';

export const unique = (rows, key = row => row.id) => {
  const seen = new Set();
  return rows.filter(row => {
    if (!row || seen.has(key(row))) return false;
    seen.add(key(row));
    return true;
  });
};

export const zoneNpcs = spawns => unique(spawns.flatMap(s => (s.spawnentries ?? []).map(e => e?.npc_type)));

export function imageKey({ kind, row }) {
  if (kind === 'npc') return [
    kind, row.race, row.gender, row.texture, row.helmtexture, row.face,
    row.luclin_hairstyle, row.luclin_haircolor, row.luclin_beard, row.luclin_beardcolor,
  ].join('/');
  if (kind === 'groundSpawn') return 'item/' + row.idfile;
  return 'object/' + row.name;
}

export function modelChoices(kind, catalog, zone, doors, objects) {
  const local = new Set(kind === 'door' ? doors.map(row => modelKey(row.name))
    : objects.map(row => modelKey(row.objectname)));
  const score = row => {
    if (local.has(row.id)) return 0;
    const isDoor = /door|gate|portcullis|hatch|drawbridge|lever|switch/i.test(row.id);
    return (isDoor === (kind === 'door') ? 0 : 2) + (row.here ? 1 : 2);
  };
  // The client uses one shared object library. Door-like models come first
  // in Doors, but a statue or a bookshelf can be a secret door too.
  return catalog.availableModels.map(name => {
    const id = name.toLowerCase();
    const source = String(catalog.objectMap?.[name.toUpperCase()] || '').replace(/_obj\d*$/i, '');
    return { id, name, source, here: local.has(id) || source.toLowerCase() === zone.short_name };
  }).sort((a, b) => score(a) - score(b));
}

export function matches(row, query) {
  const text = [row.id, row.name, row.lastname, row.source].join(' ').replaceAll('_', ' ').toLowerCase();
  return query.toLowerCase().trim().replaceAll('_', ' ').split(/\s+/).every(word => text.includes(word));
}

// One EQ turn is 512 heading units. Retain sub-unit precision for small
// adjustments and only quantize the field the gesture actually changed.
export const wrapHeading = value => (value % 512 + 512) % 512;
export const turn = (value, snap) => wrapHeading(snap ? Math.round(value * 24 / 512) * 512 / 24 : value);
export const resize = (percent, snap) => Math.max(1, Math.min(65535,
  snap ? Math.round(percent / 10) * 10 : Math.round(percent)));
export const canScale = entry => entry.scalable ?? (entry.kind !== 'groundSpawn' &&
  (entry.kind !== 'npc' || ![49, 158].includes(Number(entry.row.race))));

// One detent per wheel event. Precision pads send many small deltas, so
// respond immediately, then collect travel until the next step.
export function wheelSteps() {
  let last = -Infinity, previous, remainder = 0;
  return (event, field) => {
    const delta = event.deltaY || (event.shiftKey && event.deltaX);
    if (!delta) return 0;
    const direction = -Math.sign(delta);
    const key = field + direction;
    const distance = event.deltaMode ? 40 : Math.abs(delta);
    const first = key !== previous || event.timeStamp - last > 180;
    last = event.timeStamp;
    previous = key;
    remainder = first ? 40 : remainder + distance;
    if (remainder < 40) return 0;
    remainder = distance >= 40 ? 0 : remainder - 40;
    return direction;
  };
}

export function wheelPose(pose, field, direction, snap, fine) {
  const size = field === 'scale';
  if (!direction || (size ? !canScale(pose.entry) : pose.entry.rotatable === false)) return pose;
  const grid = snap && !fine;
  const step = fine ? 1 : grid ? (size ? 10 : 15) : 5;
  const next = size ? resize(pose.scale + direction * step, grid)
    : turn(pose.heading + direction * step * 512 / 360, grid);
  return pose[field] === next ? pose : { ...pose, [field]: next };
}

// Project a captured pointer onto a single world axis. Work from the
// original value on every frame so snapping never accumulates drift.
export function axisDelta(direction, dx, dy, snap, origin) {
  const amount = (dx * direction.x + dy * direction.y) * direction.units;
  return snap ? Math.round(origin + amount) : origin + amount;
}

export function ringDelta(x0, y0, x, y) {
  return Math.atan2(x0 * y - y0 * x, x0 * x + y0 * y) * 256 / Math.PI;
}

export function locationDraft(zone, pose) {
  const { entry: { kind, row }, heading, point, scale, incline, timer } = pose;
  const draft = kind === 'groundSpawn' ? newGroundSpawn(zone) : newLocation(kind, zone);
  const fields = kind === 'groundSpawn'
    ? { item: row.id, name: itemModel(row.idfile).toUpperCase() + '_ACTORDEF', respawn_timer: timer }
    : { objectname: modelKey(row.name).toUpperCase() + '_ACTORDEF', size_percentage: scale, incline };
  return { ...draft, ...fields, heading, ...placeAt(kind, draft, point) };
}

export function copyName(pose) {
  if (pose.entry.kind !== 'npc' || (pose.scale === 100 && !pose.copy)) return undefined;
  return pose.name.trim().replace(/\s+/g, '_');
}

export function placementError(pose) {
  const { entry, point, scale, heading, timer, incline } = pose;
  if (!point || ![point.x, point.y, point.z, heading, incline, scale].every(v => Number.isFinite(Math.fround(v)))) {
    return 'Choose a point in the zone';
  }
  if (entry.kind === 'groundSpawn') {
    if (!itemModel(entry.row.idfile)) return 'No ground model for this item';
    if (!Number.isInteger(timer) || timer < 0 || timer > 4294967295) return 'Invalid respawn time';
  }
  if (entry.kind === 'object' && modelKey(entry.row.name).length + '_ACTORDEF'.length > 64) {
    return 'Object name is too long';
  }
  const name = copyName(pose);
  if (name !== undefined && (!/[^_#0-9]/.test(name) || new TextEncoder().encode(name).length > 64)) {
    return 'Enter a name for the NPC copy';
  }
  return '';
}
