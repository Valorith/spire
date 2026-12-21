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
      const span = right - left;
      const dsum = cy - by;
      const lax = left - ax;
      for (let row = top; row <= bottom; row++) {
        const dy = row - ay;
        const rowU = lax * cy - dy * cx;
        const rowW = dy * bx - lax * by;
        let startCol = left, endCol = right;
        if (span > 8) {
          let tMin = 0, tMax = span;
          const u0 = rowU + edge;
          if (cy > 0) {
            if (u0 < 0) {
              tMin = Math.max(tMin, Math.floor(-u0 / cy));
            }
          } else if (cy < 0) {
            if (u0 < 0) {
              continue;
            }
            tMax = Math.min(tMax, Math.ceil(-u0 / cy));
          } else if (u0 < 0) {
            continue;
          }
          const w0 = rowW + edge;
          if (by < 0) {
            if (w0 < 0) {
              tMin = Math.max(tMin, Math.floor(w0 / by));
            }
          } else if (by > 0) {
            if (w0 < 0) {
              continue;
            }
            tMax = Math.min(tMax, Math.ceil(w0 / by));
          } else if (w0 < 0) {
            continue;
          }
          const s0 = area + edge - rowU - rowW;
          if (dsum < 0) {
            if (s0 < 0) {
              tMin = Math.max(tMin, Math.floor(s0 / dsum));
            }
          } else if (dsum > 0) {
            if (s0 < 0) {
              continue;
            }
            tMax = Math.min(tMax, Math.ceil(s0 / dsum));
          } else if (s0 < 0) {
            continue;
          }
          if (tMin > tMax) {
            continue;
          }
          startCol = left + tMin;
          endCol = left + tMax;
        }
        const offset = startCol - left;
        let u = rowU + offset * cy;
        let w = rowW - offset * by;
        let pixel = row * width + startCol;
        for (let col = startCol; col <= endCol; col++, pixel++, u += cy, w -= by) {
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

// A repeatable pigment wash over flat ground. Blend adjacent samples so
// large meadows and stretches of open water have no visible tile seams.
function grain(x, y) {
  const seed = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77);
  return Math.imul(seed ^ (seed >>> 16), 0x7feb352d) / 0x80000000;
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

function reliefRadius(elevations, i, z, col, row, width, height, radius, k) {
  const stride = width * radius;
  let west = 0, east = 0, north = 0, south = 0, v;
  if (col >= radius && (v = elevations[i - radius]) !== -Infinity) {
    v = (v - z) * k;
    west = v > 1 ? 1 : v < -1 ? -1 : v;
  }
  if (col + radius < width && (v = elevations[i + radius]) !== -Infinity) {
    v = (v - z) * k;
    east = v > 1 ? 1 : v < -1 ? -1 : v;
  }
  if (row >= radius && (v = elevations[i - stride]) !== -Infinity) {
    v = (v - z) * k;
    north = v > 1 ? 1 : v < -1 ? -1 : v;
  }
  if (row + radius < height && (v = elevations[i + stride]) !== -Infinity) {
    v = (v - z) * k;
    south = v > 1 ? 1 : v < -1 ? -1 : v;
  }
  const sum = east + south + west + north;
  return 12 * (east + south - west - north) - (sum > 0 ? 7 * sum : 0);
}

function fillNoiseRow(target, count, row, period) {
  const y = row / period, top = Math.floor(y), v = y - top;
  for (let l = 0; l < count; l++) {
    const g0 = grain(l, top);
    target[l] = g0 + (grain(l, top + 1) - g0) * v;
  }
}

function shade(width, height, elevations, inks, scale, paint, style, stone) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  const palette = brushes(paint, stone, style, scale);
  const hasSwatch = !!(paint || stone);
  const depth = hasSwatch ? boundaryDepth(elevations, width, height) : null;
  const feather = Math.round(Math.min(88, Math.max(4, Math.min(width, height) * 0.052)));
  const dungeon = style.dungeon;
  const k1 = scale, k7 = scale / 7, fStride = feather * width;

  // Precompute separable bilinear noise lookups per column and per row so
  // each pixel performs two linear interpolations instead of 8 grain hashes.
  const colL73 = new Uint16Array(width), colU73 = new Float64Array(width);
  const colL21 = new Uint16Array(width), colU21 = new Float64Array(width);
  for (let col = 0; col < width; col++) {
    const x73 = col / 73, l73 = Math.floor(x73);
    colL73[col] = l73;
    colU73[col] = x73 - l73;
    const x21 = col / 21, l21 = Math.floor(x21);
    colL21[col] = l21;
    colU21[col] = x21 - l21;
  }
  const broadCols = Math.floor(width / 73) + 2;
  const fineCols = Math.floor(width / 21) + 2;
  const broadRow = new Float64Array(broadCols);
  const waterRow = new Float64Array(broadCols);
  const fineRow = new Float64Array(fineCols);

  let painted = false;
  for (let row = 0, i = 0; row < height; row++) {
    fillNoiseRow(broadRow, broadCols, row, 67);
    fillNoiseRow(waterRow, broadCols, row, 27);
    fillNoiseRow(fineRow, fineCols, row, 17);
    const rowGrain = Math.imul(row, 0x85ebca77);
    const hasNorthF = row >= feather, hasSouthF = row + feather < height;

    for (let col = 0; col < width; col++, i++) {
      const z = elevations[i];
      if (z === -Infinity) {
        continue;
      }
      painted = true;
      const ink = inks[i];
      const brush = palette[ink];
      const color = hasSwatch ? brush.color : pigments[ink][1];
      let light;
      if (ink === WATER) {
        // A pale, narrow shoreline separates piers and islands from water.
        light = nearLand(inks, i, width, height, col, row, 1) ? 68 :
          nearLand(inks, i, width, height, col, row, 5) ? 33 :
            nearLand(inks, i, width, height, col, row, 12) ? 13 : 0;
      } else {
        light = 0.62 * reliefRadius(elevations, i, z, col, row, width, height, 1, k1) +
          0.82 * reliefRadius(elevations, i, z, col, row, width, height, 7, k7);
      }
      const l73 = colL73[col], u73 = colU73[col];
      const bRow = ink === WATER ? waterRow : broadRow;
      const b0 = bRow[l73];
      const broad = b0 + (bRow[l73 + 1] - b0) * u73;
      const l21 = colL21[col], u21 = colU21[col];
      const f0 = fineRow[l21];
      const fine = f0 + (fineRow[l21 + 1] - f0) * u21;
      const seed = Math.imul(col, 0x9e3779b1) ^ rowGrain;
      const g = Math.imul(seed ^ (seed >>> 16), 0x7feb352d) / 0x80000000;
      light += 11 * broad + 5 * fine + 4 * g;
      let red = color[0], green = color[1], blue = color[2], alpha = 255;
      const bData = brush.data;
      if (bData) {
        const { side, dx, dy, stride, opacity, frequency } = brush;
        // Perturb the mirror axes, leaving the scale of stone tiles intact.
        const bend = ink === 10 || dungeon ? 0 : 8 * broad + 1.8 * fine;
        const x = dx + swatchCoord(col * frequency + bend, side);
        const y = dy + swatchCoord(row * frequency - bend * 0.72, side);
        const pos = (x + y * stride) * 4;
        red += (bData[pos] - red) * opacity;
        green += (bData[pos + 1] - green) * opacity;
        blue += (bData[pos + 2] - blue) * opacity;
      }
      if (depth) {
        const d = depth[i];
        if (dungeon) {
          // A raised stone lip around excavated rooms and cast shadow inside.
          light += d === 1 ? -63 : d === 2 ? 34 : -40 * Math.max(0, 1 - d / 13);
        } else if (d < feather && ink !== 7 && ink !== 8 && ink !== 3) {
          // Feather large open cuts, but leave narrow roads and passages
          // legible. Their depth can stay small across the entire surface.
          // Preserve thin features by looking one brush-width inward. Only
          // broad open areas can fade all the way to the backing paper.
          const reach = Math.max(col >= feather ? depth[i - feather] : 0,
            col + feather < width ? depth[i + feather] : 0,
            hasNorthF ? depth[i - fStride] : 0,
            hasSouthF ? depth[i + fStride] : 0);
          const narrow = ink === WATER ? 0 : Math.max(0, 1 - reach * 1.6 / feather);
          const edge = Math.max(0, Math.min(1, d / feather + 0.32 * fine + 0.19 * broad - 0.06));
          const keep = ink === 10 ? 0.76 : 0.72 * narrow;
          alpha = 255 * Math.max(keep, edge * edge * (3 - 2 * edge));
        }
      }
      const p = i * 4;
      pixels[p] = red + light * 1.1;
      pixels[p + 1] = green + light;
      pixels[p + 2] = blue + light * 0.78;
      pixels[p + 3] = alpha;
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
