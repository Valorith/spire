// Earlier zones describe rectangles in world coordinates. Later zones
// reference an indexed water style and bounds within individual tiles.
export function waterPrimitives(zone) {
  const data = zone.files['water.dat'];
  if (!data) return [];
  const styles = new Map();
  const surfaces = new Map();
  const add = (color, x1, x2, y1, y2, z) => {
    if (!color || ![x1, x2, y1, y2, z].every(Number.isFinite) || x2 <= x1 || y2 <= y1) return;
    const key = color.join(',');
    let mesh = surfaces.get(key);
    if (!mesh) {
      mesh = { color, positions: [], indices: [] };
      surfaces.set(key, mesh);
    }
    // The parent node uses the same axes as the tiled ground.
    const n = mesh.positions.length / 3;
    mesh.positions.push(y1, z, x1, y2, z, x1, y2, z, x2, y1, z, x2);
    mesh.indices.push(n + 3, n + 2, n + 1, n + 1, n, n + 3);
  };

  let sheet;
  for (const entry of new TextDecoder().decode(data).split('*')) {
    const [key, ...args] = entry.trim().split(/\s+/);
    if (key === 'WATERSHEET' || key === 'WATERSHEETDATA') {
      sheet = {};
    } else if (sheet && key === 'WATERCOLOR2') {
      const color = args.slice(0, 4).map(Number);
      if (color.length === 4 && color.every(Number.isFinite)) {
        sheet.color = color.map(c => Math.max(0, Math.min(1, c)));
      }
    } else if (sheet && key === 'END_SHEET') {
      add(sheet.color, sheet.MINX, sheet.MAXX, sheet.MINY, sheet.MAXY, sheet.ZHEIGHT);
      sheet = null;
    } else if (sheet && key === 'ENDWATERSHEETDATA') {
      styles.set(sheet.INDEX, sheet.color);
      sheet = null;
    } else if (sheet && ['MINX', 'MINY', 'MAXX', 'MAXY', 'ZHEIGHT', 'INDEX'].includes(key)) {
      sheet[key] = Number(args[0]);
    }
  }

  for (const tile of zone.terrain.tiles) {
    // Empty tiles can carry sentinel levels far outside the playable zone.
    if (!tile.waterBounds || tile.baseWaterLevel >= 10000) continue;
    const [x1, x2, y1, y2] = tile.waterBounds;
    add(styles.get(tile.waterIndex), tile.y + x1, tile.y + x2,
      tile.x + y1, tile.x + y2, tile.baseWaterLevel);
  }
  return [...surfaces.values()];
}
