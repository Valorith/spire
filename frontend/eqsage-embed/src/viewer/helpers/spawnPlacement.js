// EQ uses 512 heading units per turn. Its X and Y map to Babylon Z and X.
export const spawnYaw = (heading) =>
  Number.isFinite(Number(heading)) ? -Number(heading) * Math.PI / 256 : 0;

// A body that is less than two pixels high in the zone overview can still
// be a very long dragon. Include its horizontal span and the entire idle.
export function belowSpawnDetail(bounds, scale, depth, focalPixels) {
  if (!bounds?.pass || !bounds.localHeight || !bounds.localSpan || !focalPixels || depth <= 0) {
    return false;
  }
  const pixels = Math.abs(scale) * focalPixels / depth;
  return bounds.localHeight * pixels < 2 && bounds.localSpan * pixels < 4;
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
