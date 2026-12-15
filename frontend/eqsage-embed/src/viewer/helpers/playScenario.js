// Local previews consume the editor's already loaded records. Nothing here
// sends a gameplay command, consumes an item, or changes an authored row.
export const defaultScenario = {
  movement: true, ranges: true, locks: true, traps: true,
  keys: [], pick: 0, guild: 0, rules: false, hour: 12, expansion: -1,
  conditions: {}, flags: null, seed: 1,
};

export const flagList = text => (text || '').split(/[,\s|]+/).filter(Boolean);
export function available(row, settings) {
  const { expansion, flags } = settings;
  if (expansion >= 0 && (row.min_expansion > expansion ||
      (row.max_expansion >= 0 && row.max_expansion < expansion))) return false;
  return !flags || (flagList(row.content_flags).every(flag => flags.includes(flag)) &&
    flagList(row.content_flags_disabled).every(flag => !flags.includes(flag)));
}

export function eligibleEntries(spawn, settings) {
  if (!available(spawn, settings)) return [];
  const condition = spawn._condition > 0 ? (settings.conditions[spawn._condition] ?? 1) : 1;
  if (spawn._condition > 0 && condition < spawn.cond_value) return [];
  return (spawn.spawnentries || []).filter(entry => {
    if (!entry?.npc_type || !(entry.chance > 0) || !available(entry, settings) ||
        !available(entry.npc_type, settings) || (entry.condition_value_filter ?? 1) !== condition) return false;
    const { min_time: min, max_time: max } = entry;
    if (!(min > 0 && max > 0 && min <= 24 && max <= 24)) return true;
    const h = settings.hour;
    return min <= max ? h >= min && h <= max : h >= min || h <= max;
  });
}

function random(seed) {
  let n = seed >>> 0;
  return () => {
    n = (n + 0x6d2b79f5) | 0;
    let x = Math.imul(n ^ (n >>> 15), 1 | n);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

// One roll per placement, shared limits per group and NPC. Rerolling changes
// both the order of contenders for limited slots and their weighted draws.
export function spawnScenario(spawns, settings) {
  const winners = new Map(), hidden = new Set();
  if (!settings?.rules) return { winners, hidden };
  const roll = random(settings.seed);
  const groups = new Map(), counts = new Map();
  const order = spawns.map(row => ({ row, rank: roll() })).sort((a, b) => a.rank - b.rank);
  for (const { row } of order) {
    const group = row.spawngroup_id;
    const used = groups.get(group) || 0;
    const limit = row.spawngroup?.spawn_limit;
    const eligible = limit > 0 && used >= limit ? [] : eligibleEntries(row, settings).filter(e => {
      const cap = e.npc_type.spawn_limit;
      return !(cap > 0 && (counts.get(e.npc_id) || 0) >= cap);
    });
    let value = roll() * eligible.reduce((sum, entry) => sum + entry.chance, 0);
    const entry = eligible.find(e => (value -= e.chance) < 0);
    if (!entry) {
      hidden.add('npc/' + row.id);
      continue;
    }
    winners.set(row.id, entry.npc_id);
    groups.set(group, used + 1);
    counts.set(entry.npc_id, (counts.get(entry.npc_id) || 0) + 1);
  }
  return { winners, hidden };
}

export function doorAccess(row, settings, ring) {
  if (row.triggertype === 255) return { allowed: false, reason: 'Trigger only' };
  if (row.guild > 0) return { allowed: row.guild === settings.guild, reason: 'Guild #' + row.guild };
  const key = row.keyitem;
  if (key > 0 && settings.keys.includes(key)) {
    if (!row.nokeyring) ring.add(key);
    return { allowed: true, reason: 'Key #' + key };
  }
  if (key > 0 && ring.has(key)) return { allowed: true, reason: 'Key ring #' + key };
  if (row.lockpick > 0 && settings.pick >= row.lockpick) return { allowed: true, reason: 'Picked lock' };
  const requirements = [key > 0 && 'Key #' + key, row.lockpick > 0 && 'Lockpick ' + row.lockpick].filter(Boolean);
  return { allowed: !requirements.length, reason: requirements.join(' or ') || 'Unlocked' };
}

export function insideTrap(row, feet) {
  return row.radius > 0 && Math.abs(feet.y - row.z) <= row.maxzdiff &&
    (feet.x - row.y) ** 2 + (feet.z - row.x) ** 2 <= row.radius ** 2;
}

export function testTrap(row, feet, random = Math.random) {
  // A zero chance is the server's unconditional trigger.
  return insideTrap(row, feet) && (!row.chance || random() * 100 < row.chance);
}

// Proximity and sight are useful for tuning geometry. They cannot determine
// a real player's faction, cons, scripts or immunity.
export function rangeContacts(entities, feet, visible) {
  const aggro = [], assist = [];
  for (const entity of entities) {
    const r = entity.npc.aggroradius;
    if (r > 0 && entity.point.subtract(feet).lengthSquared() <= r * r && visible(feet, entity.point)) aggro.push(entity);
  }
  const active = new Set(aggro);
  for (const peer of entities) {
    if (active.has(peer) || !peer.npc.assistradius) continue;
    const from = aggro.find(source => source.point.subtract(peer.point).lengthSquared() <= peer.npc.assistradius ** 2 &&
      visible(source.point, peer.point));
    if (from) assist.push({ from, peer });
  }
  return { aggro, assist };
}
