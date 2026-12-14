// Persist compact identifiers and camera poses only. Every library record
// is resolved against the current connection before it can be placed.
export function readSetting(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem('sage.scene.v1.' + key)) ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeSetting(key, value) {
  try {
    localStorage.setItem('sage.scene.v1.' + key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function favorites() {
  const saved = readSetting('favorites', {});
  return Object.fromEntries(['npc', 'groundSpawn', 'object', 'door'].map(kind => {
    const keys = Array.isArray(saved?.[kind]) ? saved[kind] : [];
    const ids = keys.filter(id => kind === 'npc' || kind === 'groundSpawn'
      ? Number.isSafeInteger(id) && id > 0 : typeof id === 'string' && id.length < 128);
    return [kind, [...new Set(ids)].slice(0, 64)];
  }));
}

export async function assetsById(Spire, kind, ids, signal) {
  if (!ids.length) return [];
  const { NpcTypeApi, ItemApi } = Spire.SpireApiTypes;
  const config = Spire.SpireApi.cfg();
  const body = { body: { ids } };
  const { data } = await (kind === 'npc'
    ? new NpcTypeApi(...config).getNpcTypesBulk(body, { signal })
    : new ItemApi(...config).getItemsBulk(body, { signal }));
  const index = new Map((data ?? []).map(row => [row.id, row]));
  return ids.map(id => index.get(id)).filter(Boolean);
}
