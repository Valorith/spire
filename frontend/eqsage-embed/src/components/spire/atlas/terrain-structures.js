// Prefer architecture in placement order. Large, less descriptively named
// pieces can still fill gaps, e.g. the rock passages in Underquarry.
const structure = /floor|flr|stair|step|ramp|bridge|platform|deck_|hall|room|passage|tun(?:nel|_)|chamber|cave|entry|entrance|terrain|walkway|wlkwy|quarry|mine_|crypt|cellar|council|alcove/;
const decoration = /ceil|roof|_lod|skirt|decor|debri|torch|lamp|pillar|support|_arch|_col(?:umn|[abc])|hanging|_pipe|_light|vine|branch|_door(?:way|frame)/;
const ships = /^ship(?:mvm|mvu|mvp|uvu|pvu)$/;
const mainDeck = /_deck_main(?:u|_a)?\.mod$/;

// These specific TER materials cover the entire zone with a flat rectangle
// below the surveyed rooms. Only drop that plane on a successful composition.
const backdrops = {
  chapterhouse : ['roof', -300.736],
  oldkurn      : ['di_kurn_wall_stoneblock', -29.44],
  eastsepulcher: ['sep_stonework_c', -118.141],
  westsepulcher: ['sep_stonework_c', -1320.919],
  morellcastle : ['di_frott_stone_cinderblock', -332.508],
};

export function isBackdrop(zone, { name, indices, points }) {
  const plane = backdrops[zone];
  if (plane?.[0] !== name) {
    return false;
  }
  const height = points[indices[0] * 3 + 1];
  return Math.abs(height - plane[1]) < 0.01 && indices.every(i => points[i * 3 + 1] === height);
}

export function structureFile(file) {
  if (!/^obj_[a-z0-9_ -]+(?:\.mod)?$/.test(file) || decoration.test(file)) {
    return null;
  }
  return file.endsWith('.mod') ? file : `${file}.mod`;
}

export function addPlacement(placements, file, r, table) {
  const label = r.uint();
  const x = r.float(), y = r.float(), z = r.float(), heading = r.float();
  const pitch = r.float(), roll = r.float(), scale = r.float();
  if (!table.subarray(label, label + 257).includes(0)) {
    return;
  }
  place(placements, file, x, y, z, heading, pitch, roll, scale);
}

function place(placements, file, x, y, z, heading, pitch, roll, scale) {
  if (!(Math.abs(x) < 65536 && Math.abs(y) < 65536 && Math.abs(z) < 65536 && Number.isFinite(heading) &&
    Math.abs(pitch) < 0.001 && Math.abs(roll) < 0.001 && scale > 0 && scale <= 8)) {
    return;
  }
  if (!placements.has(file)) {
    placements.set(file, []);
  }
  const list = placements.get(file);
  // Keep one overflow entry so heavily repeated props are rejected as a unit.
  if (list.length <= 64) {
    list.push({ x, y, z, heading, scale });
  }
}

// Limit object reads to these surveyed groups. The crypt uses the same
// internal hillsofshade.zon name as the outdoor zone.
export function tileReferences(zone) {
  let names;
  if (zone === 'cryptofshade') {
    names = ['hillsofshade_crypt'];
  }
  if (zone === 'arthicrex') {
    names = ['arthicrex'];
  }
  if (zone === 'steppes') {
    names = ['spcavea', 'spcaveb', 'spcavec', 'spcaved', 'bgpc', 'galtar'];
  }
  return names && new Map(names.map(name => [name, null]));
}

const arthicrexFloors = new Set([
  'arthicrex_farm', 'arthx_fungalentry', 'arthx_gorge2te', 'arthx_hiveentry', 'arthx_hivemain',
  'arthx_lichen_entry', 'arthx_snaketunnel', 'arthx_startpoint', 'arthx_stonesnake',
  'arthx_swtchbk_tunnel', 'arthx_swthbkcave', 'farm_platform', 'gorge_end', 'gorgebridge',
  'gorgeramp', 'hive2dungeon', 'hive_central_hub', 'hive_raid_room_a', 'hive_raid_room_b',
  'hive_raid_smtunnel', 'hivedungeon_lowerlvl', 'hof_interior', 'hof_walkway', 'homeoffirst',
  'interior_dungeon_halls', 'loadstone_bridge', 'pool_platform', 'room_trap_pitfallroom',
  'snakebridge_wood', 'snakepool', 'switchback_center', 'switchback_entry', 'switchback_frntsec',
  'switchback_left', 'switchback_right', 'templeofself', 'underq_entry', 'underquarry_hall',
]);

function tileFloor(zone, file) {
  const name = file.slice(4, -4); // obj_*.mod
  if (zone === 'cryptofshade') {
    return /^(?:hall_[a-z0-9_]+|big_room|entrance|custom_?connector[a-k])$/.test(name);
  }
  if (zone === 'steppes') {
    return /^(?:spcave[a-j]|bg_room[ab]|bg_hallpc[abc]|entryhall|entryway|altar_b)$/.test(name);
  }
  return zone === 'arthicrex' && arthicrexFloors.has(name);
}

// The surveyed groups use upright, uniformly scaled objects. Their local
// positions rotate about the group origin and both headings are in degrees.
export function addTileObjects(placements, zone, group, text) {
  const begin = '*BEGIN_OBJECTGROUP', end = '*END_OBJECTGROUP';
  if (!text.startsWith(begin) || !text.endsWith(end)) {
    throw new RangeError('Invalid TOG');
  }
  const limit = 2048;
  const records = text.slice(begin.length, -end.length).trim().split('*END_OBJECT', limit + 2);
  if (records.pop() !== '' || records.length > limit) {
    throw new RangeError('Invalid TOG length');
  }
  const { x, y, z, heading, scale } = group;
  const cos = Math.cos(heading) * scale, sin = Math.sin(heading) * scale;
  for (const record of records) {
    const t = record.trim().split(/\s+/, 17);
    if (t[0] !== '*BEGIN_OBJECT' || t[1] !== '*NAME' || t[3] !== '*POSITION' || t[7] !== '*ROTATION' ||
      t[11] !== '*SCALE' || !(t.length === 13 || (t.length === 16 && t[13] === '*FILE' && t[14] === 'LIT'))) {
      throw new RangeError('Unsupported TOG record');
    }
    if (t[2].length > 256) {
      continue;
    }
    const file = structureFile(t[2].toLowerCase());
    if (!file || !tileFloor(zone, file)) {
      continue;
    }
    const u = +t[4], v = +t[5], w = +t[6];
    place(placements, file, x + u * cos - v * sin, y + u * sin + v * cos, z + w * scale,
      heading + t[10] * Math.PI / 180, +t[8], +t[9], scale * t[12]);
  }
}

function floors(meshes, scale, tiled) {
  if (!meshes.length || !meshes[0].points.every(n => Math.abs(n) < 65536)) {
    return [];
  }
  let area = 0, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const groups = [];
  for (const { name, points: v, indices } of meshes) {
    if (name === 'water' || name === 'lava' || name === 'roof') {
      continue;
    }
    // Compact each source index buffer once. All instances share its faces.
    let count = 0;
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
      const ux = v[b + 2] - v[a + 2], uy = v[b] - v[a], uz = v[b + 1] - v[a + 1];
      const vx = v[c + 2] - v[a + 2], vy = v[c] - v[a], vz = v[c + 1] - v[a + 1];
      const nz = ux * vy - uy * vx;
      // Upward faces within 45 degrees of horizontal.
      if (nz <= 0.01 || nz * nz < (uy * vz - uz * vy) ** 2 + (uz * vx - ux * vz) ** 2) {
        continue;
      }
      area += nz / 2;
      minX = Math.min(minX, v[a + 2], v[b + 2], v[c + 2]);
      maxX = Math.max(maxX, v[a + 2], v[b + 2], v[c + 2]);
      minY = Math.min(minY, v[a], v[b], v[c]);
      maxY = Math.max(maxY, v[a], v[b], v[c]);
      indices[count++] = indices[i];
      // The tiled raster reverses winding. Use the saved offsets since
      // this compaction can overwrite the face currently being read.
      indices[count++] = (tiled ? c : b) / 3;
      indices[count++] = (tiled ? b : c) / 3;
    }
    if (count) {
      groups.push({ name, stride: 3, indices: indices.subarray(0, count) });
    }
  }
  if (area * scale * scale < 100 || Math.max(maxX - minX, maxY - minY) * scale > 4096) {
    return [];
  }
  return groups;
}

// MODs store raw X, Z, Y with EQ X at offset 2. Match the terrain
// buffer's horizontal axes when composing with a tiled zone.
function transform(v, { x, y, z, heading, scale }, tiled) {
  const cos = Math.cos(heading) * scale, sin = Math.sin(heading) * scale;
  const a = tiled ? 2 : 0, b = 2 - a;
  const points = new Float32Array(v.length);
  for (let i = 0; i < v.length; i += 3) {
    points[i + a] = x + v[i] * cos - v[i + 2] * sin;
    points[i + b] = y + v[i] * sin + v[i + 2] * cos;
    points[i + 1] = z + v[i + 1] * scale;
    if (Math.abs(points[i]) >= 65536 || Math.abs(points[i + 1]) >= 65536 || Math.abs(points[i + 2]) >= 65536) {
      return null;
    }
  }
  return points;
}

export function readStructures(archive, zone, placements, decode, togCost = null) {
  const tiled = togCost !== null;
  const ship = ships.test(zone), candidates = [], groups = [];
  for (const [file, list] of placements) {
    if (list.length > 64 || (ship && !mainDeck.test(file))) {
      continue;
    }
    const size = archive.filesUncompressedSize.get(file);
    if (!Number.isInteger(size) || size < 28 || size > 512 * 1024) {
      continue;
    }
    // Selected TOG floors include small custom connectors in the crypt.
    const priority = tiled || structure.test(file);
    if (priority || size >= 32768) {
      candidates.push({ file, list, size, priority });
    }
  }
  candidates.sort((a, b) => b.priority - a.priority);
  // TOG inflation counts against the same optional work budget as MODs.
  let bytes = 16 * 1024 * 1024 - (togCost?.bytes ?? 0), reads = 192 - (togCost?.reads ?? 0);
  let instances = 384, vertices = 450_000, triangles = 80_000;
  for (const { file, list, size } of candidates) {
    if (!reads || !instances || !vertices || !triangles || groups.length === 1200) {
      break;
    }
    if (size > bytes) {
      continue;
    }
    // Charge attempts before inflation and transformation, including failures.
    bytes -= size;
    reads--;
    try {
      const data = archive.getFile(file);
      if (!(data instanceof Uint8Array) || data.length !== size) {
        continue;
      }
      const meshes = decode(data);
      const selected = floors(meshes, Math.max(...list.map(p => p.scale)), tiled);
      if (!selected.length) {
        continue;
      }
      const source = meshes[0].points;
      const count = selected.reduce((sum, g) => sum + g.indices.length / 3, 0);
      for (const p of list) {
        if (!instances || source.length / 3 > vertices || count > triangles || groups.length + selected.length > 1200) {
          break;
        }
        instances--;
        vertices -= source.length / 3;
        const points = transform(source, p, tiled);
        if (!points) {
          continue;
        }
        for (const group of selected) {
          groups.push({ ...group, points });
        }
        triangles -= count;
      }
    } catch {
      // A corrupt optional MOD must not discard neighboring rooms.
    }
  }
  return { groups, ship };
}
