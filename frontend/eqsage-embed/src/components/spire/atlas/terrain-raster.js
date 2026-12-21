import { readTerrainGeometry } from './terrain-glb.js';
import { mapStyle } from './map-style.js';

// Paper colours, independent of the game's textures. Keep even the darkest
// swatches light enough to read survey ink at a distance.
const WATER = 0;
const pigments = [
  [/^water$/, [45, 148, 163]],
  [/^lava$/, [199, 74, 35]],
  [/snow|tundra|glaci|frost|frozen|^ice|ice[_0-9]/i, [198, 214, 209]],
  [/road|path|trail|cobb?l|pave|street|dirt/i, [221, 191, 142]],
  [/sand|silt|desert|dune|beach|dust/i, [219, 199, 156]],
  [/moss|marsh|swamp|forest|jungle|pine|fern|leaf|leav/i, [123, 155, 118]],
  [/gras|grs|grss|turf|green|ground|grnd|gnd|field/i, [154, 174, 125]],
  [/^roof$/, [186, 137, 108]],
  [/wood|plank|dock|board|bark|tree|timber|deck/i, [192, 160, 117]],
  [/rock|cliff|crag|bould|cave|mount|rck|gravel|^slava$/i, [165, 158, 141]],
  [/stone|brick|floor|wall|flr|marb|block|tile|stair|trim/i, [205, 189, 160]],
  [/.*/, [184, 167, 133]],
];

// These models enclose the playable rooms with an upward-facing outer
// shell. Cut just above the surveyed upper floor, in EQ elevation units.
const cutaways = new Map([
  ['akheva', 55], ['hateplane', 187], ['hohonorb', 480], ['oldblackburrow', 90], ['shadowspine', 90],
]);

function drawSurfaces(geometry, width, height, elevations, inks, ceiling) {
  const { bounds, groups, x, y } = geometry;
  const sx = width / (bounds.maxX - bounds.minX), sy = height / (bounds.maxY - bounds.minY);
  // Winding reverses in the tiled export. Cull ceilings, including the
  // undersides of walkways, before selecting the highest floor per pixel.
  const second = x === 0 ? 2 : 1, third = 3 - second;
  // Long, narrow triangles in Dranik require ~33.6M bounding-box samples.
  let budget = 36_000_000;
  let surface = elevations;
  for (const { name, points: v, stride, indices } of groups) {
    // Roofs are last. Shade their ridges while preserving the floor height
    // beneath them for a click inside a building.
    if (name === 'roof' && surface === elevations) {
      surface = elevations.slice();
    }
    const material = geometry.deckBounds && name !== 'water' ? 'deck' : name;
    const ink = pigments.findIndex(([pattern]) => pattern.test(material));
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] * stride, b = indices[i + second] * stride, c = indices[i + third] * stride;
      if (ceiling !== undefined && v[a + 1] > ceiling && v[b + 1] > ceiling && v[c + 1] > ceiling) {
        continue;
      }
      // Pixel centres are half a pixel in from the north-west corner.
      const ax = (bounds.maxX - v[a + x]) * sx - 0.5, ay = (bounds.maxY - v[a + y]) * sy - 0.5;
      const bx = (v[a + x] - v[b + x]) * sx, by = (v[a + y] - v[b + y]) * sy;
      const cx = (v[a + x] - v[c + x]) * sx, cy = (v[a + y] - v[c + y]) * sy;
      const area = bx * cy - by * cx;
      if (area <= 1e-8) {
        continue;
      }
      // A deck can occupy only a small fraction of a water plane. Clip
      // before iterating to keep both work and writes inside the crop.
      const left = Math.max(0, Math.ceil(ax + Math.min(0, bx, cx)));
      const right = Math.min(width - 1, Math.floor(ax + Math.max(0, bx, cx)));
      const top = Math.max(0, Math.ceil(ay + Math.min(0, by, cy)));
      const bottom = Math.min(height - 1, Math.floor(ay + Math.max(0, by, cy)));
      if (left > right || top > bottom) {
        continue;
      }
      // Bound overdraw separately. Even a small file can repeat a triangle
      // across the entire map many thousands of times.
      budget -= (right - left + 1) * (bottom - top + 1);
      if (budget < 0) {
        return null;
      }
      const az = v[a + 1], bz = (v[b + 1] - az) / area, cz = (v[c + 1] - az) / area;
      const edge = area * 1e-8;
      for (let row = top; row <= bottom; row++) {
        let u = (left - ax) * cy - (row - ay) * cx;
        let w = (row - ay) * bx - (left - ax) * by;
        let pixel = row * width + left;
        for (let col = left; col <= right; col++, pixel++, u += cy, w -= by) {
          if (u < -edge || w < -edge || u + w > area + edge) {
            continue;
          }
          const z = az + u * bz + w * cz;
          if (z > surface[pixel]) {
            surface[pixel] = z;
            inks[pixel] = ink;
          }
        }
      }
    }
  }
  return surface;
}

function slope(value, z, scale) {
  return value === -Infinity ? 0 : Math.min(1, Math.max(-1, (value - z) * scale));
}

// Northwest illumination and soft shadow in hollows. Sample across both
// fine and broad relief so the shading survives minimap downsampling.
function relief(field, i, w, h, col, row, radius, scale) {
  const z = field[i], k = scale / radius;
  const west = col >= radius ? slope(field[i - radius], z, k) : 0;
  const east = col + radius < w ? slope(field[i + radius], z, k) : 0;
  const north = row >= radius ? slope(field[i - w * radius], z, k) : 0;
  const south = row + radius < h ? slope(field[i + w * radius], z, k) : 0;
  return 12 * (east + south - west - north) - 7 * Math.max(0, east + south + west + north);
}

// A repeatable pigment wash over flat ground. Blend adjacent samples so
// large meadows and stretches of open water have no visible tile seams.
function grain(x, y) {
  const seed = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77);
  return Math.imul(seed ^ (seed >>> 16), 0x7feb352d) / 0x80000000;
}

function wash(x, y) {
  const left = Math.floor(x), top = Math.floor(y);
  const u = x - left, v = y - top;
  const a = (1 - u) * grain(left, top) + u * grain(left + 1, top);
  const b = (1 - u) * grain(left, top + 1) + u * grain(left + 1, top + 1);
  return a + (b - a) * v;
}

function nearLand(inks, i, w, h, col, row, r) {
  return (col >= r && inks[i - r] !== WATER) || (col + r < w && inks[i + r] !== WATER) ||
    (row >= r && inks[i - r * w] !== WATER) || (row + r < h && inks[i + r * w] !== WATER);
}

// Distance to the nearest unsurveyed pixel. This includes the irregular
// silhouette inside a rectangular mesh, not just the four sides of its box.
function boundaryDepth(heights, w, h) {
  const d = new Uint8Array(w * h);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      if (heights[i] !== -Infinity) {
        d[i] = 1 + Math.min(96, x ? d[i - 1] : 0, y ? d[i - w] : 0);
      }
    }
  }
  for (let y = h - 1, i = w * h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--, i--) {
      if (d[i]) {
        d[i] = Math.min(d[i], 1 + Math.min(x + 1 < w ? d[i + 1] : 0, y + 1 < h ? d[i + w] : 0));
      }
    }
  }
  return d;
}

function swatchCoord(n, side) {
  const span = side - 12;
  return 6 + Math.abs(Math.floor(n + 2 * span) % (2 * span) - span);
}

// Only pigments come from the illustrated swatches. All boundaries, paths,
// water, relief and elevations are sampled from the installed zone.
function brushes(paint, stone, style, scale) {
  const { dungeon, forest, desert, ice, lava } = style;
  const floor = dungeon ? [129, 139, 144] : [203, 179, 141];
  const rock = ice ? [177, 192, 198] : lava ? [102, 72, 61] :
    desert ? [189, 133, 83] : dungeon ? [120, 114, 111] : [159, 133, 104];
  const brush = (image, tile, opacity, color, frequency = 1) => {
    const side = image ? Math.floor(image.width / 2) : 0;
    return { data  : image?.data, side, opacity, color, frequency,
      dx    : (tile % 2) * side, dy    : (tile >> 1) * side, stride: image?.width };
  };
  const slate = brush(stone, 1, 0.46, floor, Math.min(3.5, 7 / scale));
  const sand = brush(stone, 2, 0.46, [226, 178, 112], 0.91);
  const snow = brush(stone, 3, 0.7, [201, 218, 222], 0.85);
  const wood = brush(paint, 3, 0.16, [171, 124, 80]);
  const cliff = lava ? brush(stone, 0, 0.57, rock) : ice ? snow : brush(paint, 3, 0.55, rock);
  const trees = brush(paint, 0, 0.81, [90, 123, 76], 0.86);
  const meadow = brush(paint, 1, 0.68, [142, 157, 92]);
  return [
    brush(paint, 2, 0.55, [18, 153, 175], 1.24),
    brush(paint, 3, 0.22, [201, 76, 25]),
    snow, brush(paint, 3, 0.22, [215, 170, 109]),
    sand, trees, ice ? snow : forest ? trees : meadow,
    brush(paint, 3, 0.17, [172, 96, 62]), wood, cliff,
    dungeon ? slate : brush(stone, 1, 0.21, floor),
    dungeon ? slate : desert ? sand : ice ? snow : forest ? meadow : brush(paint, 3, 0.38, [184, 156, 107]),
  ];
}

function shade(width, height, elevations, inks, scale, paint, style, stone) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  const palette = brushes(paint, stone, style, scale);
  const depth = paint || stone ? boundaryDepth(elevations, width, height) : null;
  const feather = Math.round(Math.min(88, Math.max(4, Math.min(width, height) * 0.052)));
  let painted = false;
  for (let row = 0, i = 0; row < height; row++) {
    for (let col = 0; col < width; col++, i++) {
      const z = elevations[i];
      if (z === -Infinity) {
        continue;
      }
      painted = true;
      const ink = inks[i];
      const brush = palette[ink];
      const color = paint || stone ? brush.color : pigments[ink][1];
      let light;
      if (ink === WATER) {
        // A pale, narrow shoreline separates piers and islands from water.
        light = nearLand(inks, i, width, height, col, row, 1) ? 68 :
          nearLand(inks, i, width, height, col, row, 5) ? 33 :
            nearLand(inks, i, width, height, col, row, 12) ? 13 : 0;
      } else {
        light = 0.62 * relief(elevations, i, width, height, col, row, 1, scale) +
          0.82 * relief(elevations, i, width, height, col, row, 7, scale);
      }
      const broad = wash(col / 73, row / (ink === WATER ? 27 : 67));
      const fine = wash(col / 21, row / 17);
      light += 11 * broad + 5 * fine + 4 * grain(col, row);
      let red = color[0], green = color[1], blue = color[2], alpha = 255;
      if (brush.data) {
        const { side, data, dx, dy, stride, opacity, frequency } = brush;
        // Perturb the mirror axes, leaving the scale of stone tiles intact.
        const bend = ink === 10 || style.dungeon ? 0 : 8 * broad + 1.8 * fine;
        const x = dx + swatchCoord(col * frequency + bend, side);
        const y = dy + swatchCoord(row * frequency - bend * 0.72, side);
        const pos = (x + y * stride) * 4;
        red += (data[pos] - red) * opacity;
        green += (data[pos + 1] - green) * opacity;
        blue += (data[pos + 2] - blue) * opacity;
      }
      if (depth) {
        const d = depth[i];
        if (style.dungeon) {
          // A raised stone lip around excavated rooms and cast shadow inside.
          light += d === 1 ? -63 : d === 2 ? 34 : -40 * Math.max(0, 1 - d / 13);
        } else if (d < feather && ink !== 7 && ink !== 8 && ink !== 3) {
          // Feather large open cuts, but leave narrow roads and passages
          // legible. Their depth can stay small across the entire surface.
          // Preserve thin features by looking one brush-width inward. Only
          // broad open areas can fade all the way to the backing paper.
          const reach = Math.max(col >= feather ? depth[i - feather] : 0,
            col + feather < width ? depth[i + feather] : 0,
            row >= feather ? depth[i - feather * width] : 0,
            row + feather < height ? depth[i + feather * width] : 0);
          const narrow = ink === WATER ? 0 : Math.max(0, 1 - reach * 1.6 / feather);
          const edge = Math.max(0, Math.min(1, d / feather + 0.32 * fine + 0.19 * broad - 0.06));
          const keep = ink === 10 ? 0.76 : 0.72 * narrow;
          alpha = 255 * Math.max(keep, edge * edge * (3 - 2 * edge));
        }
      }
      pixels[i * 4] = red + light * 1.1;
      pixels[i * 4 + 1] = green + light;
      pixels[i * 4 + 2] = blue + light * 0.78;
      pixels[i * 4 + 3] = alpha;
    }
  }
  return painted ? pixels : null;
}

export function rasterizeTerrain(bytes, paint = null, name = '', stone = null, style = mapStyle({ short_name: name })) {
  return rasterizeGeometry(readTerrainGeometry(bytes), paint, name, stone, style);
}

export function rasterizeGeometry(geometry, paint = null, name = '', stone = null, style = mapStyle({ short_name: name })) {
  const ceiling = cutaways.get(name);
  if (!geometry.base) {
    return render(geometry, paint, stone, style, ceiling);
  }
  // Optional models share the raster budget. Preserve the original terrain
  // if the additional triangles would make a map too expensive to draw.
  try {
    const combined = render(geometry, paint, stone, style, ceiling);
    if (combined) {
      return combined;
    }
  } catch {
    // Incomplete or unsupported object geometry.
  }
  return render(geometry.base, paint, stone, style, ceiling);
}

function render(geometry, paint, stone, style, ceiling) {
  let { bounds } = geometry;
  const deck = geometry.deckBounds;
  if (deck) {
    const gap = Math.max(50, Math.max(deck.maxX - deck.minX, deck.maxY - deck.minY) * 0.22);
    bounds = { minX: deck.minX - gap, maxX: deck.maxX + gap, minY: deck.minY - gap, maxY: deck.maxY + gap };
    geometry = { ...geometry, bounds };
  }
  const w = bounds.maxX - bounds.minX, h = bounds.maxY - bounds.minY;
  const scale = Math.min(3, 2048 / Math.max(w, h), Math.sqrt(3 * 1024 * 1024 / (w * h)));
  const width = Math.max(1, Math.floor(w * scale)), height = Math.max(1, Math.floor(h * scale));
  const elevations = new Float32Array(width * height).fill(-Infinity);
  const inks = new Uint8Array(width * height);
  const surface = drawSurfaces(geometry, width, height, elevations, inks, ceiling);
  if (!surface) {
    return null;
  }
  const pixels = shade(width, height, surface, inks, scale * 1.7, paint, style, stone);
  // An alternate client may use the same name for a different elevation
  // range. Retry only an empty cut, never an over-budget render.
  if (!pixels && ceiling !== undefined) {
    return render(geometry, paint, stone, style);
  }
  return pixels ? { width, height, bounds, elevations, pixels, deck: !!deck } : null;
}
