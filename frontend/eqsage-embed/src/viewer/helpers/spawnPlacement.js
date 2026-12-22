// EQ uses 512 heading units per turn. Its X and Y map to Babylon Z and X.
export const spawnYaw = (heading) =>
  Number.isFinite(Number(heading)) ? -Number(heading) * Math.PI / 256 : 0;

// Take a destination-minus-origin vector in EQ coordinates. Heading zero
// points along the actor's local -X axis (negative EQ Y), half a turn
// from atan2's +Y reference. The placement arrow uses this same axis.
export function spawnHeadingForDirection(dx, dy) {
  if (dx === 0 && dy === 0) {
    return 0;
  }
  return (Math.atan2(dx, dy) * 256 / Math.PI + 256) % 512;
}

// A body that is less than two pixels high in the zone overview can still
// be a very long dragon. Include its horizontal span and the entire idle.
export function belowSpawnDetail(bounds, scale, depth, focalPixels) {
  if (!bounds?.pass || !bounds.localHeight || !bounds.localSpan || !focalPixels || depth <= 0) {
    return false;
  }
  const pixels = Math.abs(scale) * focalPixels / depth;
  return bounds.localHeight * pixels < 2 && bounds.localSpan * pixels < 4;
}

// A body this small shows no idle motion, but every one of its bones would
// still be evaluated each frame. The gap stops it flickering between states.
const IDLE_PIXELS = 12;
export function idleTooSmall(bounds, scale, depth, focalPixels, paused) {
  if (!bounds?.pass || !bounds.localHeight || !focalPixels || depth <= 0) {
    return false;
  }
  const height = bounds.localHeight * Math.abs(scale) * focalPixels / depth;
  return height < IDLE_PIXELS * (paused ? 1.25 : 1);
}

// Fit a ground ring without pulling the camera away from a small NPC.
// Each screen edge is a plane in world space. The distance from the ring
// center to that plane limits how far the local tube vertices can extend.
export function spawnRingScale(vertices, center, matrix, { left, right, top, bottom }) {
  const m = matrix.m;
  let scale = 1;
  for (const [axis, edge, sign] of [[0, left, 1], [0, right, -1], [1, bottom, 1], [1, top, -1]]) {
    // In clip space, the left edge requires x >= left * w. The other
    // edges use the corresponding coordinate and inward direction.
    const x = sign * (m[axis] - edge * m[3]);
    const y = sign * (m[axis + 4] - edge * m[7]);
    const z = sign * (m[axis + 8] - edge * m[11]);
    const room = x * center.x + y * center.y + z * center.z + sign * (m[axis + 12] - edge * m[15]);
    if (room <= 0) return 1; // No radius can bring an offscreen center into view.
    let reach = 0;
    for (let i = 0; i < vertices.length; i += 3) {
      reach = Math.max(reach, -x * vertices[i] - y * vertices[i + 1] - z * vertices[i + 2]);
    }
    if (reach > room) scale = Math.min(scale, room / reach);
  }
  return scale;
}

// A deleted NPC can leave its group entry behind. Keep those rows editable,
// but use the active preview or the first resolved NPC to represent the group.
export function spawnPreviewEntry(entries, npcId = null) {
  const selected = npcId === null
    ? undefined
    : entries?.find((entry) => entry?.npc_type && entry.npc_id === npcId);
  return selected ?? entries?.find((entry) => entry?.npc_type);
}

// EQEmu rolls against the sum of the eligible weights. A raw value is
// only a percentage when the entries share their filters and sum to 100.
export function spawnWeightLabel(entry, entries, full = false) {
  if (!Number.isFinite(entry.chance)) {
    return 'Unknown weight';
  }
  const filters = ['condition_value_filter', 'min_time', 'max_time', 'min_expansion', 'max_expansion',
    'content_flags', 'content_flags_disabled'];
  const percent = entries.reduce((sum, row) => sum + (row?.chance ?? 0), 0) === 100 &&
    entries.every((row) => Number.isInteger(row?.chance) && row.chance >= 0 &&
      filters.every((key) => entry[key] === row[key]));
  return percent ? entry.chance + (full ? '% Chance' : '%') : `Weight ${ entry.chance}`;
}
