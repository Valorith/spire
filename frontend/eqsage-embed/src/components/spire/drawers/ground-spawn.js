export function newGroundSpawn(zone) {
  return {
    zoneid                : Number(zone.zoneidnumber), version               : Number(zone.version ?? 0),
    item                  : 0, name                  : '', comment               : '', max_allowed           : 1, respawn_timer         : 300,
    heading               : 0, fix_z                 : 0, min_expansion         : -1, max_expansion         : -1,
    content_flags         : null, content_flags_disabled: null,
    min_x                 : null, min_y                 : null, max_x                 : null, max_y                 : null, max_z                 : null,
  };
}

const validFloat = (value) => Number.isFinite(value) && Number.isFinite(Math.fround(value));
const halfSpan = (min, max) => validFloat(min) && validFloat(max) ? Math.max(0, max - min) / 2 : 0;

export function groundCenter(row) {
  if (!row || ![row.min_x, row.max_x, row.min_y, row.max_y, row.max_z].every(validFloat)) {
    return null;
  }
  return { x: (row.min_y + row.max_y) / 2, y: row.max_z, z: (row.min_x + row.max_x) / 2 };
}

export function moveGroundSpawn(row, point) {
  // EQ horizontal X/Y map onto Babylon Z/X. Preserve the rectangle on moves.
  const dx = halfSpan(row.min_x, row.max_x);
  const dy = halfSpan(row.min_y, row.max_y);
  return {
    min_x: point.z - dx, max_x: point.z + dx,
    min_y: point.x - dy, max_y: point.x + dy, max_z: point.y,
  };
}

export function groundSpawnError(row) {
  if (![row.min_x, row.max_x, row.min_y, row.max_y, row.max_z, row.heading]
    .every((value) => value === null || value === undefined || validFloat(value))) {
    return 'Coordinate or heading out of range';
  }
  if (!row.item || !row.name?.trim() || !groundCenter(row)) {
    return true;
  }
  if (row.min_x > row.max_x || row.min_y > row.max_y) {
    return 'Invalid item bounds';
  }
  if (row.max_expansion >= 0 && row.min_expansion > row.max_expansion) {
    return 'Invalid expansion range';
  }
  return false;
}
