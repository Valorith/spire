// EQ uses 512 heading units per turn. Its X and Y map to Babylon Z and X.
export const spawnYaw = (heading) =>
  Number.isFinite(Number(heading)) ? -Number(heading) * Math.PI / 256 : 0;

// EQEmu rolls against the sum of the eligible weights. A raw value is
// only a percentage when the entries share their filters and sum to 100.
export function spawnWeightLabel(entry, entries, full = false) {
  if (!Number.isFinite(entry.chance)) {
    return 'Unknown weight';
  }
  const filters = ['condition_value_filter', 'min_time', 'max_time', 'min_expansion', 'max_expansion',
    'content_flags', 'content_flags_disabled'];
  const percent = entries.reduce((sum, row) => sum + (row?.chance ?? 0), 0) === 100 &&
    entries.every((row) => filters.every((key) => entry[key] === row?.[key]));
  return percent ? entry.chance + (full ? '% Chance' : '%') : `Weight ${ entry.chance}`;
}
