import { terrainPrimitives } from '../../../../sage/lib/eqg/gltf-export/terrain.js';
import { waterPrimitives } from '../../../../sage/lib/eqg/gltf-export/water.js';
import { liquidInk } from './map-style.js';
import { addPlacement, addTileObjects, isBackdrop, readStructures, structureFile, tileReferences } from './terrain-structures.js';

// Use Sage's pure tile tessellator and water rules. The full EQG decoder also
// inflates textures, constructs props, and allocates lighting for every vertex.
const decoder = new TextDecoder();
const MiB = 1024 * 1024;
function check(ok) {
  if (!ok) {
    throw new RangeError('Unsupported EQG terrain');
  }
}

function member(archive, file, limit) {
  const size = archive.filesUncompressedSize?.get(file);
  check(size === undefined || size <= limit);
  const data = archive.getFile(file);
  check(data instanceof Uint8Array && data.length <= limit);
  return data;
}

// ZON and TER offsets are relative to their own string table. Bound each
// lookup separately since many records can point at the same bad offset.
function stringAt(bytes, offset) {
  const part = bytes.subarray(offset, offset + 257);
  const end = part.indexOf(0);
  check(end >= 0);
  return decoder.decode(part.subarray(0, end)).trim().toLowerCase();
}

class Reader {
  offset = 0;
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  skip(size) {
    const offset = this.offset;
    this.offset += size;
    check(this.offset <= this.bytes.length);
    return offset;
  }
  take(size) {
    const start = this.skip(size);
    return this.bytes.subarray(start, this.offset);
  }
  uint() {
    return this.view.getUint32(this.skip(4), true);
  }
  float() {
    return this.view.getFloat32(this.skip(4), true);
  }
  string(skip = false) {
    const end = this.bytes.subarray(this.offset, this.offset + 257).indexOf(0);
    check(end >= 0);
    const start = this.skip(end + 1);
    if (!skip) {
      return decoder.decode(this.bytes.subarray(start, start + end)).toLowerCase();
    }
  }
}

// Mirror the GLB reader's ink names. MaxWater surfaces can have arbitrary
// texture names, and a single shader may carry multiple diffuse maps.
function ink(name, shader = '', label = '') {
  if (/^m000\d+|-boundary$/.test(name) || /^m000\d+|-boundary$/.test(label)) {
    return null;
  }
  const liquid = liquidInk(name);
  if (liquid) {
    return liquid;
  }
  if (/^opaque_maxwater(fall)?\.fx$/.test(shader)) {
    return 'water';
  }
  if (/-passthrough(?:$|[._-])/.test(name) || /-passthrough(?:$|[._-])/.test(label)) {
    return null;
  }
  if (/roof|thatch|shingle|ceil/.test(name)) {
    return 'roof';
  }
  return name;
}

// Only the terrain referenced by the zone belongs on the plan. Some ship
// and housing archives contain other complete TER meshes as well.
function terrainFile(bytes, placements) {
  const r = new Reader(bytes);
  check(decoder.decode(r.take(4)) === 'EQGZ');
  const version = r.uint(), length = r.uint(), models = r.uint(), objects = r.uint();
  const regions = r.uint(), lights = r.uint();
  check((version === 1 || version === 2) && models <= 4096 && objects <= 65536);
  const table = r.take(length), files = [];
  for (let i = 0; i < models; i++) {
    const file = stringAt(table, r.uint());
    if (file.endsWith('.ter')) {
      files[i] = file;
    } else if (placements) {
      files[i] = structureFile(file);
    }
  }
  let selected;
  for (let i = 0; i < objects; i++) {
    const file = files[r.uint()];
    if (file?.endsWith('.ter')) {
      check(!selected || selected === file);
      selected = file;
    }
    if (file?.endsWith('.mod')) {
      addPlacement(placements, file, r, table);
    } else {
      r.skip(32); // name and transform (TER coordinates are already in zone space)
    }
    if (version > 1) {
      r.skip(r.uint() * 4); // vertex lighting
    }
  }
  r.skip(regions * 40 + lights * 32);
  if (r.offset !== bytes.length) {
    placements?.clear();
  }
  return selected;
}

function material(r, table) {
  r.skip(4);
  const label = stringAt(table, r.uint()), offset = r.uint(), count = r.uint();
  const shader = offset === 0xffffffff ? '' : stringAt(table, offset);
  check(count <= 64);
  let name;
  for (let i = 0; i < count; i++) {
    const key = r.uint(), type = r.uint(), value = r.uint();
    if (type !== 2) {
      continue;
    }
    const prop = stringAt(table, key);
    if (!prop.includes('diffuse') && (name || !prop.includes('detail'))) {
      continue;
    }
    const texture = stringAt(table, value).split('.')[0];
    if (texture && !(label === 'failsafeshader' && texture === 'grid_standard')) {
      name = texture;
    }
  }
  return ink(name || label, shader, label);
}

function binary(bytes, model = false) {
  const r = new Reader(bytes);
  check(decoder.decode(r.take(4)) === (model ? 'EQGM' : 'EQGT'));
  const version = r.uint(), length = r.uint(), materials = r.uint(), vertices = r.uint(), triangles = r.uint();
  check(version >= 1 && version <= 3 && materials <= 32768 && vertices <= 1_000_000 && triangles <= 1_000_000);
  // Static MODs share the TER layout with one additional bone count.
  if (model) {
    check(r.uint() === 0 && materials <= 256);
  }
  const table = r.take(length);
  const names = [];
  const materialStart = r.offset;
  for (let i = 0; i < materials; i++) {
    // Bound aggregate property work as well as each individual record.
    check(r.offset - materialStart < 4 * MiB);
    names.push(material(r, table));
  }
  const step = version < 3 ? 32 : 44;
  const end = r.offset + vertices * step + triangles * 20;
  check(model ? end === bytes.length : end <= bytes.length);

  // Keep the original vertex sharing instead of expanding three vertices
  // per face. Sage's v3 export stores (EQ Y, elevation, EQ X).
  const points = new Float32Array(vertices * 3);
  for (let i = 0; i < points.length; i += 3) {
    points[i] = r.float();
    points[i + 2] = r.float();
    points[i + 1] = r.float();
    r.skip(step - 12);
  }
  const counts = new Uint32Array(materials), order = [];
  for (let i = 0; i < triangles; i++) {
    const id = r.view.getInt32(r.offset + i * 20 + 12, true);
    check(id >= -1 && id < materials);
    if (id === -1 || names[id] === null) {
      continue;
    }
    if (!counts[id]) {
      order.push(id);
    }
    counts[id] += 3;
  }
  check(order.length <= 4096);
  const Index = vertices <= 65536 ? Uint16Array : Uint32Array;
  const indices = [];
  for (const id of order) {
    indices[id] = new Index(counts[id]);
  }
  counts.fill(0);
  for (let i = 0; i < triangles; i++) {
    const a = r.uint(), b = r.uint(), c = r.uint(), id = r.uint();
    r.skip(4);
    check(a < vertices && b < vertices && c < vertices);
    const out = indices[id];
    if (!out) {
      continue;
    }
    const start = counts[id];
    out[start] = a;
    out[start + 1] = c;
    out[start + 2] = b;
    counts[id] += 3;
  }
  return order.map(id => ({ name: names[id], points, stride: 3, indices: indices[id] }));
}

// Read just the TEXTUREPART of an ecosystem. Its detail names supply ink
// even when the bitmap lives in a separate archive. Never load the bitmap.
function textureLayers(bytes) {
  const layers = [];
  let layer;
  for (const line of decoder.decode(bytes).split('*')) {
    const [key, value] = line.trim().split(/\s+/, 2);
    if (key === 'END_TEXTUREPART') {
      break;
    }
    if (key === 'LAYER') {
      layer = {};
    }
    if (!layer) {
      continue;
    }
    if (key === 'MINHEIGHT') {
      layer.minHeight = +value;
    }
    if (key === 'MAXHEIGHT') {
      layer.maxHeight = +value;
    }
    if (key === 'MINSLOPE') {
      layer.minSlope = +value;
    }
    if (key === 'MAXSLOPE') {
      layer.maxSlope = +value;
    }
    if (key === 'DETAILMAP') {
      layer.detailMap = value?.toLowerCase();
    }
    if (key === 'END_LAYER' && layer.detailMap) {
      check(layer.detailMap.length <= 256 && layers.length < 8);
      layers.push(layer);
      layer = null;
    }
  }
  return layers;
}

function tileReference(r, refs, x, y, span) {
  const name = r.string().replace(/\.tog$/, '');
  if (!refs.has(name)) {
    return r.skip(48);
  }
  const lng = r.uint(), lat = r.uint();
  // DAT offsets are in raw coordinates (longitude first). TOGs use their
  // own vertical adjustment, not a height sample from the terrain above.
  const px = y + r.float(), py = x + r.float(), pz = r.float();
  const rx = r.float(), ry = r.float(), rz = r.float();
  const scale = r.float(), sy = r.float(), sz = r.float(), adjust = r.float();
  const z = pz + scale * adjust;
  if (refs.get(name) || (lng - 100000) * span !== y || (lat - 100000) * span !== x ||
    !(Math.abs(px) < 65536 && Math.abs(py) < 65536 && Math.abs(z) < 65536 && Number.isFinite(rz) &&
      rx === 0 && ry === 0 && scale === sy && scale === sz && scale > 0 && scale <= 8)) {
    refs.delete(name); // Reject repeated or unsupported group transforms.
    return;
  }
  refs.set(name, { x: px, y: py, z, heading: rz * Math.PI / 180, scale });
}

function tilePlacements(r, flags, refs, x, y, span) {
  // Single MODs, regions, light effects, TOG references. Only regions
  // insert a type between the names, and TOGs have just one name.
  const sizes = [flags & 2 ? 49 : 45, 56, 49, 48];
  for (let kind = 0; kind < sizes.length; kind++) {
    const count = r.uint();
    check(count <= 4096);
    if (kind === 3 && refs?.size) {
      for (let i = 0; i < count; i++) {
        tileReference(r, refs, x, y, span);
      }
      continue;
    }
    for (let i = 0; i < count; i++) {
      r.string(true);
      if (kind === 1) {
        r.skip(4);
      }
      if (kind !== 3) {
        r.string(true);
      }
      r.skip(sizes[kind]);
    }
  }
}

function tiled(archive, zon, file, refs) {
  check(zon.length <= 8192);
  const header = Object.create(null);
  for (const line of decoder.decode(zon).split('*').slice(1)) {
    const [key, value] = line.trim().split(/\s+/, 2);
    header[key] = +value;
  }
  // Early EQTZP zones (including the Ro deserts) omit VERSION.
  const q = header.QUADSPERTILE, units = header.UNITSPERVERT;
  check((header.VERSION ?? 4) === 4 && Number.isInteger(q) && q >= 1 && q <= 64 && units > 0 && units <= 1024);
  const r = new Reader(member(archive, file, 40 * MiB));
  const zoneFlags = r.uint();
  r.skip(8);
  const base = r.string(), count = r.uint(), vertices = (q + 1) ** 2, quads = q * q;
  check(count <= 16384 && count * vertices <= 3_000_000);
  const files = Object.create(null), eco = Object.create(null);
  let ecosystems = 0;
  function ecosystem() {
    const name = r.string() || base;
    if (!eco[name]) {
      check(++ecosystems <= 64 && /^[a-z0-9_.-]{1,128}$/.test(name));
      const file = `${name}.eco`;
      const layers = archive.fileExists(file) ? textureLayers(member(archive, file, 32768)) : [];
      if (!layers.length) {
        layers.push({ detailMap: name });
      }
      for (const layer of layers) {
        files[layer.detailMap] = true;
      }
      eco[name] = { textureLayers: layers };
    }
    return name;
  }

  const tiles = [], water = [], groups = [];
  const zone = { header: { quadsPerTile: q, unitsPerVert: units }, files, terrain: { tiles } };
  let cells = 0, outputVertices = 0;
  function append(mesh, name) {
    if (name === null) {
      return;
    }
    outputVertices += mesh.positions.length / 3;
    check(groups.length < 4096 && outputVertices <= 1_500_000);
    const Index = mesh.positions.length / 3 <= 65536 ? Uint16Array : Uint32Array;
    groups.push({ name, stride: 3, points: new Float32Array(mesh.positions), indices: new Index(mesh.indices) });
  }
  for (let i = 0; i < count; i++) {
    const y = (r.uint() - 100000) * q * units, x = (r.uint() - 100000) * q * units;
    r.skip(4);
    const floats = new Float32Array(vertices);
    for (let j = 0; j < vertices; j++) {
      floats[j] = r.float();
    }
    r.skip(vertices * 8); // both vertex colour maps
    const flags = r.take(quads), baseWaterLevel = r.float(), waterIndex = r.uint() | 0;
    if (waterIndex > 0) {
      if (r.take(1)[0]) {
        const waterBounds = [r.float(), r.float(), r.float(), r.float()];
        water.push({ x, y, waterIndex, baseWaterLevel, waterBounds });
      }
      r.skip(4);
    }
    const layers = r.uint(), baseMaterial = ecosystem(), overlays = [];
    check(layers <= 8);
    for (let j = 1; j < layers; j++) {
      const material = ecosystem(), size = r.uint();
      check(size > 0 && size <= 512);
      overlays.push({ material, size, mask: r.take(size * size) });
    }
    const allFloatsSame = floats.every(h => h === floats[0]);
    cells += allFloatsSame && !overlays.length && !flags.some(f => f & 1) ? 1 : quads;
    check(cells <= 1_000_000);
    tiles.push({ x, y, floats, flags, allFloatsSame, baseMaterial, overlays });
    tilePlacements(r, zoneFlags, refs, x, y, q * units);

    // Keep transient JS position/index/UV arrays small, even on the
    // 8,840-tile Ocean of Tears. Keep only packed positions and indices.
    if (tiles.length >= 256 || tiles.length * quads >= 16384 || i + 1 === count) {
      for (const mesh of terrainPrimitives(zone, eco)) {
        append(mesh, ink(mesh.texture));
      }
      tiles.length = 0;
    }
  }
  if (r.offset !== r.bytes.length) {
    refs?.clear();
  }
  if (archive.fileExists('water.dat')) {
    files['water.dat'] = member(archive, 'water.dat', 65536);
    for (const mesh of waterPrimitives({ files, terrain: { tiles: water } })) {
      if (mesh.color[3]) {
        append(mesh, 'water');
      }
    }
  }
  return groups;
}

function geometry(groups, x, { compact = false, terrain } = {}) {
  const y = 2 - x, ground = [], roofs = [];
  // Reuse the validated tile bounds instead of scanning a second time
  // when adding a small set of floors to a large outdoor zone.
  let { minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity } = terrain?.bounds ?? {};
  for (const group of groups) {
    const { points, indices } = group;
    // TERs and MODs share buffers with unused vertices. Plain tiled
    // terrain has its own compact sets of used vertices.
    const count = compact ? points.length / 3 : indices.length;
    for (let i = 0; i < count; i++) {
      const p = (compact ? i : indices[i]) * 3;
      const px = points[p + x], py = points[p + y];
      check(Math.abs(px) < 65536 && Math.abs(py) < 65536 && Math.abs(points[p + 1]) < 65536);
      minX = Math.min(minX, px);
      maxX = Math.max(maxX, px);
      minY = Math.min(minY, py);
      maxY = Math.max(maxY, py);
    }
  }
  check(maxX > minX && maxY > minY);
  for (const group of terrain ? terrain.groups.concat(groups) : groups) {
    (group.name === 'roof' ? roofs : ground).push(group);
  }
  return { bounds: { minX, maxX, minY, maxY }, groups: ground.concat(roofs), x, y };
}

function zoneSource(archive, header, zonBytes, structures) {
  const ters = archive.getFilenames('.ter');
  const single = ters.length === 1 ? ters[0] : null;
  try {
    const zon = header ? member(archive, header, 20 * MiB) : zonBytes;
    if (zon === null || zon === undefined) {
      return { file: single };
    }
    check(zon instanceof Uint8Array && zon.length <= 20 * MiB);
    if (decoder.decode(zon.subarray(0, 5)) === 'EQTZP') {
      return { tiles: zon };
    }
    const placements = structures === true ? new Map() : null;
    const file = terrainFile(zon, placements);
    check(file && ters.includes(file));
    return { file, placements };
  } catch (error) {
    // An optional header cannot invalidate a standalone, unambiguous TER.
    if (structures !== true || !single) {
      throw error;
    }
    return { file: single };
  }
}

export function readEqgGeometry(archive, name, zonBytes, structures = false) {
  let base = null;
  try {
    check(typeof name === 'string' && /^[a-z0-9_-]{1,64}$/.test(name));
    const headers = archive.getFilenames('.zon');
    check(headers.length <= 16);
    // Internal zone names can differ from the archive. Old Commonlands
    // even has two headers, but only commonlands.zon has a matching DAT.
    const paired = headers.filter(h => archive.fileExists(`${h.slice(0, -4)}.dat`));
    const choices = paired.length ? paired : headers;
    const header = choices.includes(`${name}.zon`) ? `${name}.zon` : choices[0];
    check(choices.length < 2 || header === `${name}.zon`);
    const { file, placements, tiles } = zoneSource(archive, header, zonBytes, structures);
    if (tiles) {
      const stem = header ? header.slice(0, -4) : name;
      const refs = structures === true ? tileReferences(name) : null;
      base = geometry(tiled(archive, tiles, `${stem}.dat`, refs), 0, { compact: true });
      if (!refs?.size) {
        return base;
      }
      const objects = new Map();
      const cost = { bytes: 0, reads: 0 };
      for (const [key, group] of refs) {
        const tog = `${key}.tog`;
        if (!group || !archive.fileExists(tog)) {
          continue;
        }
        const data = member(archive, tog, 512 * 1024 - cost.bytes);
        cost.bytes += data.length;
        cost.reads++;
        addTileObjects(objects, name, group, decoder.decode(data).trim());
      }
      if (!objects.size) {
        return base;
      }
      const { groups } = readStructures(archive, name, objects, bytes => binary(bytes, true), cost);
      if (!groups.length) {
        return base;
      }
      // Hills of Shade lies above the entire crypt. Retain those hills
      // only as a fallback, or the highest-surface raster hides every room.
      const terrain = name === 'cryptofshade' ? null : base;
      return { ...geometry(groups, 0, { terrain }), base };
    }
    if (!file) {
      return null;
    }
    base = geometry(binary(member(archive, file, 40 * MiB)), 2);
    if (!placements?.size) {
      return base;
    }
    const { groups, ship } = readStructures(archive, name, placements, bytes => binary(bytes, true));
    if (!groups.length) {
      return base;
    }
    const terrain = base.groups.filter(group => !isBackdrop(name, group));
    const enriched = geometry(terrain.concat(groups), 2);
    enriched.base = base;
    if (ship) {
      enriched.deckBounds = geometry(groups, 2).bounds;
    }
    return enriched;
  } catch {
    return base;
  }
}
