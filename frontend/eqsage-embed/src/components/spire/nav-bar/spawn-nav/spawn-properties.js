import { mergeRecord, patchRecord, RecordConflict } from '../../record-edit.js';

const number = (key, label, min = 0, max = 2147483647, step = 1) =>
  ({ key, label, min, max, step, type: 'number' });
const decimal = (key, label, min = -1000000) => number(key, label, min, 1000000, 'any');
const text = (key, label, maxLength, required = false) => ({ key, label, maxLength, required, type: 'text' });
const choice = (key, label, options) => ({ key, label, options, type: 'select' });

export const properties = {
  spawn: {
    title : 'Spawn rules',
    fields: [
      choice('animation', 'Animation', {
        // spawn2.animation is EQEmu's EmuAppearance, not a client animation opcode.
        0: 'Standing', 1: 'Sitting', 2: 'Crouching', 3: 'Lying down', 4: 'Looting',
      }),
      choice('path_when_zone_idle', 'Path while zone is idle', { 0: 'No', 1: 'Yes' }),
      number('_condition', 'Condition ID', 0, 4294967295),
      number('cond_value', 'Condition value', -2147483648),
      number('min_expansion', 'Min expansion', -1, 127),
      number('max_expansion', 'Max expansion', -1, 127),
      text('content_flags', 'Required flags', 100),
      text('content_flags_disabled', 'Disabled flags', 100),
    ],
  },
  group: {
    title : 'Spawn group',
    fields: [
      text('name', 'Group name', 50, true),
      number('spawn_limit', 'Spawn limit', 0, 127),
      decimal('dist', 'Roam distance', 0),
      number('wp_spawns', 'Waypoint spawns', 0, 255),
      decimal('min_x', 'Min X'), decimal('max_x', 'Max X'),
      decimal('min_y', 'Min Y'), decimal('max_y', 'Max Y'),
      number('mindelay', 'Min delay (ms)'), number('delay', 'Delay (ms)'),
      choice('despawn', 'Despawn', {
        0: 'None', 1: 'Replace on respawn timer', 2: 'Replace on despawn timer',
        3: 'Depop on respawn timer', 4: 'Depop on despawn timer',
      }),
      number('despawn_timer', 'Despawn timer (s)'),
    ],
  },
  npc: {
    title : 'NPC',
    fields: [
      text('name', 'Name', 64, true), text('lastname', 'Last name', 32),
      number('level', 'Level', 1, 255), number('class', 'Class', 1, 255),
      number('race', 'Race', 0, 65535),
      choice('gender', 'Gender', { 0: 'Male', 1: 'Female', 2: 'Neutral' }),
      decimal('size', 'Size', 0), number('face', 'Face', 0, 255),
      number('texture', 'Texture', 0, 255), number('helmtexture', 'Helmet texture', 0, 255),
      number('luclin_hairstyle', 'Hair style', 0, 255), number('luclin_haircolor', 'Hair color', 0, 255),
      number('luclin_beard', 'Beard', 0, 255), number('luclin_beardcolor', 'Beard color', 0, 255),
      number('hp', 'HP', 0, Number.MAX_SAFE_INTEGER), number('mana', 'Mana', 0, Number.MAX_SAFE_INTEGER),
      number('mindmg', 'Min damage'), number('maxdmg', 'Max damage'),
      number('aggroradius', 'Aggro radius', 0, 4294967295),
      number('assistradius', 'Assist radius', 0, 4294967295),
      decimal('walkspeed', 'Walk speed', 0), decimal('runspeed', 'Run speed', 0),
    ],
  },
};

const pairs = [
  ['min_x', 'max_x'], ['min_y', 'max_y'], ['mindelay', 'delay'], ['mindmg', 'maxdmg'],
  ['min_expansion', 'max_expansion'],
];

export function propertyChanges(kind, original, draft) {
  const values = {};
  const invalid = new Set();
  for (const field of properties[kind].fields) {
    const { key, type, required, maxLength, min, max, step } = field;
    if (!Object.hasOwn(draft, key)) {
      continue;
    }
    const raw = draft[key];
    const value = type === 'text' ? String(raw ?? '').trim() : Number(raw);
    if (type === 'text') {
      if ((required && !value) || value.length > maxLength) {
        invalid.add(key);
      }
    } else if (type === 'select') {
      if (!Object.hasOwn(field.options, raw)) {
        invalid.add(key);
      }
    } else if (raw === '' || !Number.isFinite(value) || value < min || value > max ||
        (step !== 'any' && !Number.isInteger(value))) {
      invalid.add(key);
    }
    if (value !== (original[key] ?? '')) {
      values[key] = value === '' ? null : value;
    }
  }
  const next = { ...original, ...values };
  for (const [lower, upper] of pairs) {
    if (!(lower in values || upper in values)) {
      continue;
    }
    if (upper === 'max_expansion' && next[upper] === -1) {
      continue;
    }
    if (next[lower] > next[upper]) {
      invalid.add(lower);
      invalid.add(upper);
    }
  }
  return { values, invalid };
}

export function propertyApi(Spire, kind, id) {
  const cfg = Spire.SpireApi.cfg();
  const resource = { npc: 'npc_type', group: 'spawngroup', spawn: 'spawn_2' }[kind];
  let read;
  if (kind === 'npc') {
    const api = new Spire.SpireApiTypes.NpcTypeApi(...cfg);
    read = () => api.getNpcType({ id });
  } else if (kind === 'group') {
    const api = new Spire.SpireApiTypes.SpawngroupApi(...cfg);
    read = () => api.getSpawngroup({ id });
  } else {
    const api = new Spire.SpireApiTypes.Spawn2Api(...cfg);
    read = () => api.getSpawn2({ id });
  }
  const load = async () => {
    const { data } = await read();
    if (data?.id !== id) {
      throw new Error('Invalid record');
    }
    return data;
  };
  return {
    load,
    async save(original, changes) {
      const latest = await load();
      const identity = kind === 'spawn' ? ['id', 'zone', 'version', 'spawngroup_id'] : ['id'];
      mergeRecord(original, latest, changes, identity);
      if (propertyChanges(kind, latest, changes).invalid.size) {
        throw new RecordConflict(latest);
      }
      const guard = pairs.filter((pair) => pair.some((key) => key in changes)).flat();
      return patchRecord(Spire, resource, id, latest, changes, [...identity, ...guard]);
    },
  };
}
