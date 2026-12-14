// EQG tiles mix a base ecosystem with painted masks. Choose the dominant
// detail texture per ground quad so the exported GLB needs no custom shader.
function surfaceLayers(eco, files) {
  const layers = new Map();
  for (const [name, value] of Object.entries(eco)) {
    const available = value.textureLayers.filter(layer => files[layer.detailMap.toLowerCase()]);
    layers.set(name.toLowerCase(), available.map(layer => ({
      ...layer,
      texture: layer.detailMap.toLowerCase().replace(/\.(bmp|dds)$/, ''),
    })));
  }
  return layers;
}

function chooseLayer(layers, tile, row, column, quads, units) {
  let surfaces = layers.get(tile.baseMaterial.toLowerCase());
  for (const { material, size, mask } of tile.overlays) {
    const y = Math.floor((row + 0.5) * size / quads);
    const x = Math.floor((column + 0.5) * size / quads);
    if (mask[y * size + x] >= 128) {
      const overlay = layers.get(material.toLowerCase());
      if (overlay?.length) surfaces = overlay;
    }
  }

  // An unavailable texture must never punch a hole in the terrain.
  if (!surfaces?.length) return null;
  if (surfaces.length === 1) return surfaces[0];
  const start = row * (quads + 1) + column;
  const h = tile.floats;
  const a = h[start], b = h[start + 1], c = h[start + quads + 1], d = h[start + quads + 2];
  const height = (a + b + c + d) / 4;
  const slope = Math.atan2(Math.hypot(c + d - a - b, b + d - a - c), 2 * units) * 180 / Math.PI;
  for (let i = surfaces.length - 1; i > 0; --i) {
    const layer = surfaces[i];
    if (height >= layer.minHeight && height <= layer.maxHeight &&
        slope >= layer.minSlope && slope <= layer.maxSlope) return layer;
  }
  return surfaces[0];
}

// glTF reserves the all-ones index for primitive restart.
const maxVertices = 65535;

// Share neighboring vertices within a tile, keeping material seams separate.
export function terrainPrimitives(zone, eco) {
  const { quadsPerTile: quads, unitsPerVert: units } = zone.header;
  const stride = quads + 1;
  const layers = surfaceLayers(eco, zone.files);
  const current = new Map();
  const result = [];

  for (const tile of zone.terrain.tiles) {
    const tileMeshes = new Map();
    // Like the server map, represent an uninterrupted flat tile with two
    // triangles. Keep the full grid for painted paths and terrain cutouts.
    const flat = tile.allFloatsSame && !tile.overlays.length && !tile.flags.some(flag => flag & 1);
    const step = flat ? quads : 1;
    const quadCount = flat ? 1 : quads * quads;
    for (let quad = 0; quad < quadCount; ++quad) {
      if (tile.flags[quad] & 1) continue;
      const row = Math.floor(quad / quads);
      const col = quad % quads;
      const layer = chooseLayer(layers, tile, row, col, quads, units);
      let mesh = tileMeshes.get(layer);
      // Layers with different UV scales may append to the same texture group
      // between quads. Recheck room for all four corners before reusing it.
      if (!mesh || mesh.group.positions.length / 3 + 4 > maxVertices) {
        const texture = layer?.texture;
        let group = current.get(texture);
        if (!group || group.positions.length / 3 + stride * stride > maxVertices) {
          group = { texture, positions: [], indices: [], uv: [] };
          current.set(texture, group);
          result.push(group);
        }
        const vertices = new Int32Array(stride * stride).fill(-1);
        const scale = (layer?.detailRepeat || quads) / (units * quads);
        const vertex = (i, j) => {
          const index = i * stride + j;
          if (vertices[index] !== -1) return vertices[index];
          const x = tile.x + i * units, y = tile.y + j * units;
          vertices[index] = group.positions.length / 3;
          group.positions.push(x, tile.floats[index], y);
          group.uv.push(x * scale, y * scale);
          return vertices[index];
        };
        mesh = { vertex, group };
        tileMeshes.set(layer, mesh);
      }
      const a = mesh.vertex(row, col);
      const b = mesh.vertex(row + step, col);
      const c = mesh.vertex(row + step, col + step);
      const d = mesh.vertex(row, col + step);
      mesh.group.indices.push(d, c, b, b, a, d);
    }
  }
  return result;
}
