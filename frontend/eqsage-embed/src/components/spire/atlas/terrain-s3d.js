import { decodeString } from '../../../../sage/lib/util/util.js';
import { isRoofMaterial, liquidInk } from './map-style.js';

// Read the zone WLD directly. The full Wld loader also constructs the BSP,
// actors, lights, animation tracks and one object per vertex and polygon.
function check(ok) {
  if (!ok) {
    throw new Error('Unsupported S3D terrain');
  }
}

// Raw WLD material types for boundary, invisible and sky shaders, respectively.
const hiddenTypes = new Set([0, 0x03, 0x4b, 0x53, 0x0d, 0x0f, 0x10]);
// Auto-generated WLD material slot keys like M0005_MDF often reference real
// visible bitmaps (e.g. Xgrasdir in Unrest, Coldmnt1 in Halas, w1 in Highpass).
// Only drop ^m000\d+ when the resolved bitmap/material name itself is m000*.
const hiddenKey = /-boundary$|(?:^|_)coord(?:s|\d)*$|^coor$|^nurcoord$/i;
const hiddenName = /^m000\d+|-boundary$|(?:^|_)coord(?:s|\d)*$|^coor$|^nurcoord$/i;
const passName = /-passthrough(?:$|[._-])/i;

function readWorld(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = p => view.getUint16(p, true);
  const u32 = p => view.getUint32(p, true);
  const version = u32(4), count = u32(8), size = u32(20);
  // Only zones declare BSP regions. Object and character libraries also
  // contain 0x36 meshes, but their coordinates are local to each model.
  check(u32(0) === 0x54503d02 && (version === 0x15500 || version === 0x1000c800) && u32(12) > 0);
  check(count <= 131072 && size <= 2 * 1024 * 1024 && 28 + size + count * 12 <= bytes.length);
  let cursor = 28;
  const strings = decodeString({ readUint8: () => bytes[cursor++] }, size);
  const offsets = new Uint32Array(count + 1);
  // References are one-based. A fragment's length includes its name reference,
  // but excludes the length and type preceding it.
  for (let id = 1; id <= count; id++) {
    const length = u32(cursor);
    offsets[id] = cursor + 8;
    cursor += 8 + length;
    check(length >= 4 && cursor <= bytes.length);
  }
  check(cursor === bytes.length || (cursor + 4 === bytes.length && u32(cursor) === 0xffffffff));

  function fragment(id, type, min) {
    const p = offsets[id];
    check(p && u32(p - 4) === type && u32(p - 8) >= min);
    return p;
  }
  function nameAt(p) {
    const start = -view.getInt32(p, true);
    check(start >= 0 && start < strings.length);
    const end = strings.indexOf('\0', start);
    check(end >= start && end - start <= 256);
    return strings.slice(start, end);
  }

  const materials = new Map();
  function material(id) {
    if (materials.has(id)) {
      return materials.get(id);
    }
    check(materials.size < 4096);
    const p = fragment(id, 0x30, 28);
    const key = nameAt(p), link = u32(p + 24);
    let name = key.toLowerCase().split('_mdf')[0], animated = false;
    if (link) {
      // Follow only the first frame's fragment name, as in Sage getMaterials.
      // No bitmap filenames, image payloads or texture archives are needed.
      const ref = fragment(link, 0x05, 8);
      const info = fragment(u32(ref + 4), 0x04, 12);
      const flags = u32(info + 4), frames = u32(info + 8);
      const first = 12 + (flags & 0x20 ? 4 : 0) + ((flags & 0x18) === 0x18 ? 4 : 0);
      check(frames > 0 && first + frames * 4 <= u32(info - 8));
      name = nameAt(fragment(u32(info + first), 0x03, 4)) || key;
      animated = !!(flags & 8) && frames > 1;
    }
    let result = null;
    if (!hiddenTypes.has(u32(p + 8) & 0x7fffffff) && !hiddenKey.test(key) && !hiddenName.test(name)) {
      // Match terrain-glb's ink names, including older animated water sheets.
      const liquid = liquidInk(name);
      const pass = liquid || (animated && !/fire|flame|torch|smoke/i.test(name) ? 'water' : null);
      const solid = passName.test(key) || passName.test(name) ? pass :
        liquid || (isRoofMaterial(name) ? 'roof' : name);
      result = { key, solid, pass };
    }
    materials.set(id, result);
    return result;
  }

  return { view, u16, u32, offsets, fragment, material, uvSize: version === 0x1000c800 ? 8 : 4 };
}

// Collect polygon runs by material before expanding any positions. This
// keeps deduplication local to one Sage primitive, even for very large zones.
function collectRuns({ u16, u32, offsets, fragment, material, uvSize }) {
  const batches = new Map();
  let triangles = 0, visible = 0, runs = 0;
  for (let id = 1; id < offsets.length; id++) {
    const p = offsets[id];
    if (u32(p - 4) !== 0x36) {
      continue;
    }
    check(u32(p - 8) >= 96);
    const list = fragment(u32(p + 8), 0x31, 12), slots = u32(list + 8);
    check(12 + slots * 4 <= u32(list - 8));
    const vertices = u16(p + 76), uvCount = u16(p + 78), normals = u16(p + 80);
    const faces = u16(p + 84), groups = u16(p + 88), shift = u16(p + 94);
    const uv = p + 96 + vertices * 6, normal = uv + uvCount * uvSize;
    const polygons = normal + normals * 3 + u16(p + 82) * 4;
    const table = polygons + faces * 8 + u16(p + 86) * 4;
    const end = table + groups * 4 + u16(p + 90) * 4 + u16(p + 92) * 12;
    triangles += faces;
    runs += groups;
    check(shift <= 15 && end <= p + u32(p - 8) && triangles <= 1_000_000 && runs <= 65536);
    const mesh = { p, vertices, uv, uvCount, normal, normals, scale: 2 ** -shift };
    let start = polygons;
    for (let j = 0; j < groups; j++) {
      const n = u16(table + j * 4), slot = u16(table + j * 4 + 2);
      const stop = start + n * 8;
      check(n && stop <= polygons + faces * 8 && slot < slots);
      const mat = material(u32(list + 12 + slot * 4));
      // Sage marks the entire run pass-through if any polygon is non-solid.
      let pass = false;
      for (let face = start; face < stop; face += 8) {
        if (u16(face)) {
          pass = true;
        }
        check(u16(face + 2) < vertices && u16(face + 4) < vertices && u16(face + 6) < vertices);
      }
      const name = mat && (pass ? mat.pass : mat.solid);
      if (name) {
        const key = pass ? `${mat.key}-passthrough` : mat.key;
        if (!batches.has(key)) {
          batches.set(key, { name, spans: [] });
        }
        batches.get(key).spans.push({ mesh, start, stop });
        visible += n;
      }
      start = stop;
    }
    check(start === polygons + faces * 8);
  }

  return { batches, visible };
}

function geometry(world) {
  const { view, u16, uvSize } = world;
  const { batches, visible } = collectRuns(world);
  const f32 = p => view.getFloat32(p, true);
  const groups = [], indices = new Uint16Array(visible * 3);
  const vertex = new Float32Array(8), bits = new Uint16Array(vertex.buffer);
  // Preserve the exporter's normal and UV seams. A fixed 16-code-unit key
  // avoids formatting millions of float components or retaining attribute data.
  function vertexKey(mesh, index, x, y, z) {
    const n = mesh.normal + index * 3, uv = mesh.uv + index * uvSize;
    const nx = index < mesh.normals ? view.getInt8(n) : 0;
    const ny = index < mesh.normals ? view.getInt8(n + 1) : 0;
    const nz = index < mesh.normals ? view.getInt8(n + 2) : 0;
    const length = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    vertex[0] = x;
    vertex[1] = y;
    vertex[2] = z;
    vertex[3] = nx / length;
    vertex[4] = ny / length;
    vertex[5] = nz / length;
    vertex[6] = index < mesh.uvCount ? (uvSize === 4 ? u16(uv) : f32(uv)) || 0 : 0;
    vertex[7] = index < mesh.uvCount ? (uvSize === 4 ? u16(uv + 2) : f32(uv + 4)) || 0 : 0;
    return String.fromCharCode(
      bits[0], bits[1], bits[2], bits[3], bits[4], bits[5], bits[6], bits[7],
      bits[8], bits[9], bits[10], bits[11], bits[12], bits[13], bits[14], bits[15]
    );
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, written = 0;
  // Cache resolved destination indices per source mesh within each chunk so
  // shared vertices across neighboring triangles skip key formatting & hashing.
  const meshMaps = new Map();
  const stamp = { value: 1 };
  for (const { name, spans } of batches.values()) {
    const seen = new Map(), points = [];
    let first = written, order = spans[0].start;
    function finish(end) {
      check(groups.length < 4096);
      const group = { name, points: Float32Array.from(points), stride: 3, indices: indices.subarray(first, end) };
      groups.push({ order, group });
      first = end;
      seen.clear();
      points.length = 0;
      stamp.value++;
    }
    for (const { mesh, start, stop } of spans) {
      // Sage starts a new primitive at the next run after 20,000 position
      // components. Its vertex identity includes UV and normal seams.
      if (points.length > 20000) {
        finish(written);
        order = start;
      }
      let cache = meshMaps.get(mesh);
      if (!cache) {
        cache = { stamp: 0, dst: new Int32Array(mesh.vertices) };
        meshMaps.set(mesh, cache);
      }
      const map = cache.dst;
      if (cache.stamp !== stamp.value) {
        map.fill(-1);
        cache.stamp = stamp.value;
      }
      const { p, scale } = mesh;
      const cy = f32(p + 24), cx = f32(p + 28), cz = f32(p + 32);
      for (let face = start; face < stop; face += 8) {
        for (let k = 2; k <= 6; k += 2) {
          const index = u16(face + k);
          let dst = map[index];
          if (dst < 0) {
            const v = p + 96 + index * 6;
            const y = Math.fround(cy + view.getInt16(v, true) * scale);
            const x = Math.fround(cx + view.getInt16(v + 2, true) * scale);
            const z = Math.fround(cz + view.getInt16(v + 4, true) * scale);
            const key = vertexKey(mesh, index, x, y, z);
            dst = seen.get(key);
            if (dst === undefined) {
              dst = seen.size;
              check(dst <= 65535 && Math.abs(x) < 65536 && Math.abs(y) < 65536 && Math.abs(z) < 65536);
              seen.set(key, dst);
              // Preserve triangle winding and Sage's (EQ Y, elevation, EQ X).
              points.push(y, z, x);
              minX = Math.min(minX, x);
              maxX = Math.max(maxX, x);
              minY = Math.min(minY, y);
              maxY = Math.max(maxY, y);
            }
            map[index] = dst;
          }
          indices[written++] = dst;
        }
      }
    }
    finish(written);
  }
  check(maxX > minX && maxY > minY);
  groups.sort((a, b) => (a.group.name === 'roof') - (b.group.name === 'roof') || a.order - b.order);
  return { bounds: { minX, maxX, minY, maxY }, groups: groups.map(entry => entry.group), x: 2, y: 0 };
}

export function readS3dGeometry(archive, name) {
  try {
    if (typeof name !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(name)) {
      return null;
    }
    let file = `${name}.wld`;
    // The original arena2 archive contains arena.wld.
    if (name === 'arena2' && !archive.filesUncompressedSize.has(file)) {
      file = 'arena.wld';
    }
    const size = archive.filesUncompressedSize.get(file);
    if (!Number.isSafeInteger(size) || size < 28 || size > 32 * 1024 * 1024) {
      return null;
    }
    const bytes = archive.getFile(file);
    return bytes instanceof Uint8Array && bytes.length === size ? geometry(readWorld(bytes)) : null;
  } catch {
    return null;
  }
}
