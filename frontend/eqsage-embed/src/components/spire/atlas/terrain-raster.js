import { readTerrainGeometry } from './terrain-glb.js';
import { mapStyle } from './map-style.js';
import { buildSurveyRoadField } from './road-field.js';

// Semantic surface inks, independent of the game's raw bitmaps. Keep even the
// darkest swatches light enough to read survey ink and labels at a distance.
const WATER = 0;
const LAVA = 1;
const ROOF = 2;
const ROAD = 3;
const SNOW = 4;
const STONE = 5;
const WOOD = 6;
const ROCK = 7;
const SAND = 8;
const DIRT = 9;
const FOREST = 10;
const GRASS = 11;
const FALLBACK = 12;

// Fallback RGB pigments used when swatch images are unavailable (e.g. headless
// tests or offline mode). Ordered by ink ID above.
const fallbackPigments = [
  [54, 144, 158],   // 0 WATER
  [199, 74, 35],    // 1 LAVA
  [186, 137, 108],  // 2 ROOF
  [219, 193, 148],  // 3 ROAD
  [198, 214, 219],  // 4 SNOW
  [200, 186, 160],  // 5 STONE
  [188, 155, 112],  // 6 WOOD
  [162, 152, 134],  // 7 ROCK
  [222, 198, 150],  // 8 SAND
  [178, 154, 116],  // 9 DIRT
  [112, 136, 94],   // 10 FOREST
  [148, 168, 118],  // 11 GRASS
  [184, 167, 133],  // 12 FALLBACK
];

// Natural outdoor ground inks that blend smoothly across coarse terrain quads.
const NATURAL_INKS = [SNOW, ROCK, SAND, DIRT, FOREST, GRASS, FALLBACK];
const IS_NATURAL = new Uint8Array(13);
for (const ink of NATURAL_INKS) {
  IS_NATURAL[ink] = 1;
}

// Crisp architectural surfaces that receive delicate hand-inked contours and
// are excluded from ground/water smoothing so docks, walls and roofs stay sharp.
const IS_ARCH = new Uint8Array(13);
IS_ARCH[ROOF] = 1;
IS_ARCH[STONE] = 1;
IS_ARCH[WOOD] = 1;

// Classify a normalized material name into a semantic ink ID. Ordering guards
// snow/ice, natural terrain transitions, outdoor boulder/canyon ground, and
// architectural stonework so color adjectives (GreenDarkTile, GreenMarb),
// generic ground names (cave_ground01, DEEPGRND01, di_war_dryground), or
// zone prefixes (JPINEBRICK01) never mispaint dungeons, deserts or hills.
const snowPattern = /snow|tundra|glaci|frost|frst|frozen|cicle|icy|frozshad|(?:^|[_0-9-])ice|ice(?:[_0-9]|$)|sno(?:w|_|\d|$)|airglass|aircrysc/i;
const snowExclude = /(?:pum|just|off|serv|latt|chal|mal|sl|pr|vo|cho|sp)ice/i;
const roadPattern = /road|path|trail|street|cobb?l|pave|mountrd|hw_rd\d|^xp45|^(?:k|n)pend$|^tr(?:0[12]|2_|ang|end|t\d|rt|trn)|^jtr0|^nicob\d/i;
const roadExclude = /vtrail|(?:^|[^t])rail|trim|wall|wal\d|sgd$|pog$/i;
const deadGrassPattern = /dead.*grass|grass.*dead/i;
const grassTransPattern = /grass?.*(?:dirt|drt|mud|sand|rock)|(?:dirt|drt|mud|sand|rock).*grass?|rkgrass|^(?:sfrg|frdrg|frlrg|rgr|fgr|ngnr|ngks|kgks|kghr|spg|cpg|kwpg|drds|drdg|dgdd|dddm|dsdg|csg|cscd|pgsg|sg01|pg01)/i;
const earthTransPattern = /^(?:csg|cscd|drds|dddm|pgsg|sg01|pg01)/i;
const forestFloorPattern = /jung(?:le)?floor|forestfloor|jpinebase|^ponitebase|^dizbase|^jpc\d+[a-z]?$|^swg[ds]\d|treeleaves|ground_leaves|upper_leaves/i;
const outdoorGrassBase = /^tranqbase|^povalorbase|^sbase\d|^airgrnd|^timgrnd|^twibase|dryflowers/i;
// Natural rocky ground & canyon cliffs (including classic S3D outdoor boulder
// ground quads like CAULSTONE, KSTONE, KSTONEISLE, NSTONE, CANWALL1, stone_brown).
const rockPattern = /cave|mtn|mnt|mountain|cliff|clff|clf|crag|bould|gravel|shale|strata|obsidian|volc|^slava$|^lava2$|^maglava\d*$|^cv(?:base|fl)\d|^tu(?:wa|fl)\d|rock|rck|roc\d|rok\d|rkmt|dtrk|tunn(?:el|\d)|diztun|cf0[12]a|soldungrk|niburnrk|droroc|kaeroc|grottocaves|pumice|rust|flatstone|basestone|^umbralbase|^canwall|^stone_brown$|stoneterrain|^(?:caul|k|n|f|r|s|p|d|e|m|g|w|c)stone(?:isle)?\d*$/i;
const woodPattern = /wood|plank|dock|board|bark|timber|deck|mahogany|bamboo|bridges?|gtkwd|dkwd|drowod|thclwd|wdhorz|wdvert/i;
const stonePattern = /stone|brick|brik|brk|floor|flor|flr|flo\d|wall|wal(?:\d|$)|wll|xwl|nwl|citywl|marb|block|blok|tile|stair|step|trim|trm|pill?ar|pil\d|pilon|column|arch|conc|stucco|plaster|granite|slate|ruin|palace|chess|metal|iron|bronze|steel|gold|carpet|rug|stnwrk|cywleav|yellopla|faywall|fayfloor|^keep\d*$|breccia|arabesca|arghona|citytop|aquaduc|freetop|girder|pipe_base|mosaic/i;
const stoneExclude = /dirtfloor|seafloor|slime|sandstone|moss|bhfloor|^droflr|ruin_grnd|ruin_sand|ruins_ground|flatstone|basestone/i;
const sandPattern = /sand|silt|desert|dune|beach|dust|(?:^|[_0-9])snd|snd(?:tx|wal|drk|stone)|fibone|^scardes/i;
const dirtPattern = /dirt|drt|mud|muck|soil|ash|clay|mulch|humus|slime|hayplow|bhfloor|bhnwesttr|^droflr|^bwash|^ashgs|^lvash/i;
const forestPattern = /moss|marsh|swamp|forest|jungle|^jung$|rivjung|fern|hedge|shrub|vine/i;
const grassPattern = /gras|grs|grss|turf/i;

export function classifyMaterial(material) {
  if (material === 'water') {
    return WATER;
  }
  if (material === 'lava') {
    return LAVA;
  }
  if (material === 'roof') {
    return ROOF;
  }
  // Check snow/ice before road so icy cobblestones (e.g. Kael IceCobbl) stay frosty,
  // while guarding English words like pumice so volcanic rock never turns to snow.
  if (snowPattern.test(material) && !snowExclude.test(material)) {
    return SNOW;
  }
  if (roadPattern.test(material) && !roadExclude.test(material)) {
    return ROAD;
  }
  if (deadGrassPattern.test(material)) {
    return DIRT;
  }
  if (grassTransPattern.test(material)) {
    return earthTransPattern.test(material) ? DIRT : GRASS;
  }
  if (forestFloorPattern.test(material)) {
    return FOREST;
  }
  if (outdoorGrassBase.test(material)) {
    return GRASS;
  }
  if (rockPattern.test(material)) {
    return ROCK;
  }
  if (woodPattern.test(material)) {
    return WOOD;
  }
  if (stonePattern.test(material) && !stoneExclude.test(material)) {
    return STONE;
  }
  if (sandPattern.test(material)) {
    return SAND;
  }
  if (dirtPattern.test(material)) {
    return DIRT;
  }
  if (forestPattern.test(material)) {
    return FOREST;
  }
  if (grassPattern.test(material)) {
    return GRASS;
  }
  return FALLBACK;
}

// These models enclose the playable rooms with an upward-facing outer
// shell. Cut just above the surveyed upper floor, in EQ elevation units.
const cutaways = new Map([
  ['akheva', 55], ['blackburrow', 14], ['hateplane', 187], ['hohonorb', 480],
  ['kurn', 132], ['necropolis', 60], ['oldblackburrow', 90], ['shadowspine', 90], ['velketor', 124],
]);

function drawSurfaces(geometry, width, height, elevations, inks, ceiling, dungeon = false, skipWater = false, solidMask = null) {
  const { bounds, groups, x, y } = geometry;
  const sx = width / (bounds.maxX - bounds.minX), sy = height / (bounds.maxY - bounds.minY);
  // Winding reverses in the tiled export. Cull ceilings, including the
  // undersides of walkways, before selecting the highest floor per pixel.
  const second = x === 0 ? 2 : 1, third = 3 - second;
  // Long, narrow triangles in Dranik require ~33.6M bounding-box samples.
  let budget = 36_000_000;
  let surface = elevations;
  for (const { name, points: v, stride, indices } of groups) {
    // Fully submerged zones (e.g. Plane of Water) carry an opaque top water
    // surface sheet that otherwise conceals the entire reef and castle below.
    if (name === 'water' && skipWater) {
      continue;
    }
    // Inside dungeons, roofs and overhead ceiling slabs conceal the playable
    // rooms beneath them. Keep roofs strictly for outdoor maps and cities.
    if (name === 'roof') {
      if (dungeon) {
        continue;
      }
      if (surface === elevations) {
        surface = elevations.slice();
      }
    }
    const material = geometry.deckBounds && name !== 'water' ? 'deck' : name;
    const ink = classifyMaterial(material);
    const isSolid = solidMask && ink !== WATER && ink !== LAVA && ink !== ROOF;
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
          if (isSolid) {
            solidMask[pixel] = 1;
          }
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

// Clip rectangular dungeon water/lava planes that protrude outside carved
// cave walls into empty void (e.g. ChardokB, Lichencreep, Paludal, Old Blackburrow,
// Fungus Grove, Shadowhaven, Rubak). Flood-fills strictly from void/border
// through unsupported liquid pixels (solidMask === 0) so enclosed deep pits
// surrounded by solid walls (e.g. Solusek Ro's Tower, Blackburrow) stay intact.
function clipLeakingDungeonLiquids(width, height, surface, elevations, inks, solidMask) {
  const n = width * height;
  const isUnsupportedLiquid = i =>
    surface[i] !== -Infinity && !solidMask[i] && (inks[i] === WATER || inks[i] === LAVA);
  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);
  let tail = 0;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (!isUnsupportedLiquid(i)) {
        continue;
      }
      const touchesVoid = x === 0 || y === 0 || x === width - 1 || y === height - 1 ||
        surface[i - 1] === -Infinity || surface[i + 1] === -Infinity ||
        surface[i - width] === -Infinity || surface[i + width] === -Infinity;
      if (touchesVoid) {
        visited[i] = 1;
        queue[tail++] = i;
      }
    }
  }
  if (!tail) {
    return;
  }
  for (let head = 0; head < tail; head++) {
    const idx = queue[head];
    surface[idx] = -Infinity;
    if (elevations !== surface) {
      elevations[idx] = -Infinity;
    }
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0 && !visited[idx - 1] && isUnsupportedLiquid(idx - 1)) {
      visited[idx - 1] = 1;
      queue[tail++] = idx - 1;
    }
    if (x + 1 < width && !visited[idx + 1] && isUnsupportedLiquid(idx + 1)) {
      visited[idx + 1] = 1;
      queue[tail++] = idx + 1;
    }
    if (y > 0 && !visited[idx - width] && isUnsupportedLiquid(idx - width)) {
      visited[idx - width] = 1;
      queue[tail++] = idx - width;
    }
    if (y + 1 < height && !visited[idx + width] && isUnsupportedLiquid(idx + width)) {
      visited[idx + width] = 1;
      queue[tail++] = idx + width;
    }
  }
}

function grain(x, y) {
  const seed = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77);
  return Math.imul(seed ^ (seed >>> 16), 0x7feb352d) / 0x80000000;
}

// Convert a 2x2 swatch quadrant into a seamlessly-wrapping RGB tile using an
// overlap crossfade band instead of mirroring, eliminating Rorschach symmetry
// seams across open water, snowfields, dunes and meadows.
const tileCache = new WeakMap();

function seamlessTile(image, quadrant) {
  if (!image?.data || !image.width) {
    return null;
  }
  let entries = tileCache.get(image.data);
  if (!entries) {
    entries = [];
    tileCache.set(image.data, entries);
  }
  if (entries[quadrant]) {
    return entries[quadrant];
  }
  const stride = image.width;
  const side = Math.floor(stride / 2);
  const dx = (quadrant % 2) * side;
  const dy = (quadrant >> 1) * side;
  const margin = Math.min(6, Math.floor(side / 16));
  const usable = side - 2 * margin;
  if (usable < 16) {
    return null;
  }
  const size = usable >= 576 ? 512 : usable - Math.max(4, Math.floor(usable * 0.16));
  const overlap = Math.min(112, usable - size);
  const src = image.data;
  const tmp = new Uint8Array(size * usable * 3);
  for (let y = 0; y < usable; y++) {
    const sy = dy + margin + y;
    const rowOut = y * size * 3;
    for (let x = 0; x < size; x++) {
      const p0 = (dx + margin + x + sy * stride) * 4;
      const o = rowOut + x * 3;
      if (x < overlap) {
        const t = x / overlap;
        const s = t * t * (3 - 2 * t);
        const p1 = (dx + margin + x + size + sy * stride) * 4;
        tmp[o] = src[p0] * s + src[p1] * (1 - s);
        tmp[o + 1] = src[p0 + 1] * s + src[p1 + 1] * (1 - s);
        tmp[o + 2] = src[p0 + 2] * s + src[p1 + 2] * (1 - s);
      } else {
        tmp[o] = src[p0];
        tmp[o + 1] = src[p0 + 1];
        tmp[o + 2] = src[p0 + 2];
      }
    }
  }
  const data = new Uint8Array(size * size * 3);
  for (let y = 0; y < size; y++) {
    const rowOut = y * size * 3;
    const row0 = y * size * 3;
    if (y < overlap) {
      const t = y / overlap;
      const s = t * t * (3 - 2 * t);
      const row1 = (y + size) * size * 3;
      for (let i = 0; i < size * 3; i++) {
        data[rowOut + i] = tmp[row0 + i] * s + tmp[row1 + i] * (1 - s);
      }
    } else {
      data.set(tmp.subarray(row0, row0 + size * 3), rowOut);
    }
  }
  const tile = { data, size, mask: (size & (size - 1)) === 0 ? size - 1 : 0 };
  entries[quadrant] = tile;
  return tile;
}

// Fast 2-pass (10, 14) Chamfer Euclidean distance transform in tenths of a pixel.
// When borderSeeds is true, the four outer bitmap edges are seeded at distance
// 10 (1 px from outside void) so rectangular terrain/oceans feather cleanly on
// all four sides instead of clipping sharply at the frame border.
function chamferDistance(w, h, maxDist, isSeed, borderSeeds = false) {
  const n = w * h;
  const d = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    d[i] = isSeed(i) ? 0 : maxDist;
  }
  if (borderSeeds) {
    for (let x = 0; x < w; x++) {
      if (d[x] > 10) d[x] = 10;
      const b = (h - 1) * w + x;
      if (d[b] > 10) d[b] = 10;
    }
    for (let y = 0; y < h; y++) {
      const l = y * w;
      if (d[l] > 10) d[l] = 10;
      const r = l + w - 1;
      if (d[r] > 10) d[r] = 10;
    }
  }
  for (let y = 0, i = 0; y < h; y++) {
    const up = y > 0;
    for (let x = 0; x < w; x++, i++) {
      let v = d[i];
      if (!v) {
        continue;
      }
      if (x > 0 && d[i - 1] + 10 < v) v = d[i - 1] + 10;
      if (up) {
        if (d[i - w] + 10 < v) v = d[i - w] + 10;
        if (x > 0 && d[i - w - 1] + 14 < v) v = d[i - w - 1] + 14;
        if (x + 1 < w && d[i - w + 1] + 14 < v) v = d[i - w + 1] + 14;
      }
      d[i] = v;
    }
  }
  for (let y = h - 1, i = n - 1; y >= 0; y--) {
    const down = y + 1 < h;
    for (let x = w - 1; x >= 0; x--, i--) {
      let v = d[i];
      if (!v) {
        continue;
      }
      if (x + 1 < w && d[i + 1] + 10 < v) v = d[i + 1] + 10;
      if (down) {
        if (d[i + w] + 10 < v) v = d[i + w] + 10;
        if (x + 1 < w && d[i + w + 1] + 14 < v) v = d[i + w + 1] + 14;
        if (x > 0 && d[i + w - 1] + 14 < v) v = d[i + w - 1] + 14;
      }
      d[i] = v;
    }
  }
  return d;
}

// Single-pass separable sliding-window box blur (horizontal -> vertical).
function boxBlurPass(src, dst, tmp, w, h, radius) {
  if (radius <= 0) {
    dst.set(src);
    return;
  }
  const inv = 1 / (2 * radius + 1);
  const wLast = w - 1;
  for (let y = 0, row = 0; y < h; y++, row += w) {
    let acc = src[row] * (radius + 1);
    for (let k = 1; k <= radius; k++) {
      acc += src[row + (k < w ? k : wLast)];
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc * inv;
      const add = x + radius + 1 < w ? x + radius + 1 : wLast;
      const sub = x - radius > 0 ? x - radius : 0;
      acc += src[row + add] - src[row + sub];
    }
  }
  const lastRow = (h - 1) * w;
  for (let x = 0; x < w; x++) {
    let acc = tmp[x] * (radius + 1);
    for (let k = 1; k <= radius; k++) {
      acc += tmp[(k < h ? k : h - 1) * w + x];
    }
    for (let y = 0, row = x; y < h; y++, row += w) {
      dst[row] = acc * inv;
      const add = y + radius + 1 < h ? (y + radius + 1) * w + x : lastRow + x;
      const sub = y - radius > 0 ? (y - radius) * w + x : x;
      acc += tmp[add] - tmp[sub];
    }
  }
}

function blurTwice(src, dst, tmpA, tmpB, w, h, radius) {
  boxBlurPass(src, tmpA, tmpB, w, h, radius);
  boxBlurPass(tmpA, dst, tmpB, w, h, radius);
}

// Estimate typical road half-width in pixels (using the 60th-percentile interior
// Chamfer distance) so coarse S3D staircase road quads can be morphologically
// closed and smoothed into continuous curving ribbons without widening straight
// roads or erasing narrow forest trails (e.g. Jaggedpine).
function estimateRoadHalfWidth(elevations, inks, w, h) {
  const dist = chamferDistance(w, h, 400, i => elevations[i] === -Infinity || inks[i] !== ROAD);
  const hist = new Uint32Array(41);
  let total = 0;
  for (let i = 0; i < dist.length; i++) {
    if (elevations[i] !== -Infinity && inks[i] === ROAD) {
      const bin = Math.min(40, Math.floor(dist[i] / 10));
      hist[bin]++;
      total++;
    }
  }
  if (!total) {
    return 4;
  }
  const target = total * 0.60;
  let seen = 0, p60 = 4;
  for (let b = 0; b <= 40; b++) {
    seen += hist[b];
    if (seen >= target) {
      p60 = b;
      break;
    }
  }
  return Math.max(2, Math.min(18, p60));
}

// Smooth outdoor ground elevations for relief shading only (never alters the
// exact elevation array returned for height queries). Masked to natural ground
// + roads so roofs, bridges, walls and water keep crisp elevation steps.
// Two box-blur passes approximate a Gaussian filter, melting coarse S3D quad
// creases on dunes and rolling hills while preserving macro ridges and cliffs.
function smoothOutdoorRelief(elevations, inks, w, h, radius) {
  const n = w * h;
  const val = new Float32Array(n);
  const wgt = new Float32Array(n);
  const tmpA = new Float32Array(n);
  const tmpB = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const z = elevations[i];
    if (z !== -Infinity && (IS_NATURAL[inks[i]] || inks[i] === ROAD)) {
      val[i] = z;
      wgt[i] = 1;
    }
  }
  const sVal = new Float32Array(n);
  const sWgt = new Float32Array(n);
  blurTwice(val, sVal, tmpA, tmpB, w, h, radius);
  blurTwice(wgt, sWgt, tmpA, tmpB, w, h, radius);
  for (let i = 0; i < n; i++) {
    const z = elevations[i];
    if (z !== -Infinity && (IS_NATURAL[inks[i]] || inks[i] === ROAD) && sWgt[i] > 0.05) {
      sVal[i] /= sWgt[i];
    } else {
      sVal[i] = z;
    }
  }
  return sVal;
}

// Only pigments and painterly brushwork come from the illustrated swatches.
// Never paint walkable forest ground with the overhead tree-canopy quadrant;
// use authentic meadow/woodland ground texture tinted per biome.
function brushes(paint, stone, style, scale) {
  const { dungeon, forest, darkForest, jungle, swamp, underwater, desert, redDesert, ashen, blood, crystal, ice, lava } = style;
  const floor = dungeon
    ? (underwater ? [92, 144, 156] : crystal ? [124, 134, 152] : ice ? [146, 162, 174] : lava ? [146, 134, 128] : [132, 141, 146])
    : (ice ? [178, 192, 200] : blood ? [142, 122, 122] : [182, 172, 154]);
  const rockColor = underwater ? [78, 128, 140] : crystal ? [116, 124, 142] : ice ? [178, 194, 204] :
    (lava && dungeon) ? [134, 110, 98] : lava ? [136, 112, 100] :
    ashen ? [132, 126, 120] : blood ? [118, 92, 90] :
    redDesert ? [176, 114, 82] : desert ? [196, 154, 108] : dungeon ? [122, 115, 111] :
    swamp ? [120, 118, 98] : darkForest ? [136, 126, 114] : [156, 134, 106];
  const brush = (image, quadrant, opacity, color, frequency = 1) => {
    const tile = seamlessTile(image, quadrant);
    return { tile, opacity, color, frequency };
  };
  // Calm watercolor water palettes matching hand-illustrated cartography
  // (crimson blood sea for Torment, bayou olive-teal for swamps, calm sea-teal otherwise).
  const waterColor = blood ? [126, 36, 36] : underwater ? [42, 132, 152] : swamp ? [66, 112, 96] : dungeon ? [48, 124, 136] : [58, 146, 158];
  const waterOpacity = blood ? 0.24 : underwater ? 0.34 : swamp ? 0.24 : dungeon ? 0.26 : 0.34;
  const water = brush(paint, 2, waterOpacity, waterColor, 1.05);
  const lavaBrush = brush(paint, 3, 0.24, [206, 80, 28], 1.1);
  const roof = brush(paint, 3, 0.18, blood ? [132, 74, 68] : [176, 100, 64]);
  // Inside dungeons, cobbles/paths render as weathered flagstones rather than
  // outdoor sandy dirt roads (fixes bright desert sand corridors in Highkeep/Runnyeye).
  const roadColor = ice ? [202, 210, 216] :
    (lava || ashen) ? [162, 148, 132] :
    darkForest ? [184, 160, 124] :
    swamp ? [178, 158, 120] :
    [210, 185, 140];
  const road = dungeon
    ? brush(stone, 1, 0.38, underwater ? [102, 148, 158] : [152, 149, 142], Math.min(3.0, Math.max(0.85, 6 / scale)))
    : brush(stone, 2, ice ? 0.16 : 0.24, roadColor, 1.15);
  // Keep flat snowfields luminous and calm (low swatch opacity) so relief,
  // roads and forts read cleanly; inside ice dungeons use cool glacier-slate
  // so corridors and survey ink never blow out to pure white.
  const snow = dungeon
    ? brush(stone, 3, 0.30, [172, 190, 202], 0.85)
    : brush(stone, 3, 0.22, [222, 232, 236], 0.85);
  const slate = brush(stone, 1, 0.44, floor, Math.min(3.2, Math.max(0.85, 6.5 / scale)));
  const stoneBrush = dungeon ? slate : brush(stone, 1, 0.34, floor, Math.min(2.6, Math.max(0.85, 5 / scale)));
  const wood = brush(paint, 3, 0.16, underwater ? [96, 134, 136] : [173, 126, 82]);
  const cliff = (lava || ashen || crystal) ? brush(stone, 0, dungeon ? 0.42 : lava ? 0.30 : 0.36, rockColor) :
    ice ? brush(stone, 3, 0.48, [166, 182, 194], 0.88) :
    underwater ? brush(stone, 1, 0.32, rockColor, 1.1) :
    brush(paint, 3, desert ? 0.38 : 0.46, rockColor, 0.92);
  // Subterranean dungeon sand renders as muted sandstone/grit rather than sunny beach dunes.
  const sand = underwater ? brush(stone, 2, 0.30, [108, 148, 148], 0.9) :
    crystal ? brush(stone, 0, 0.32, [138, 146, 160], 0.95) :
    dungeon ? brush(paint, 3, 0.24, [156, 142, 118], 0.95) :
    ice ? brush(stone, 3, 0.26, [186, 196, 202], 0.9) :
    ashen ? brush(paint, 3, 0.30, [148, 142, 134], 0.95) :
    redDesert ? brush(stone, 2, 0.32, [206, 138, 94], 0.88) :
    brush(stone, 2, 0.34, [222, 186, 130], 0.88);
  const dirtColor = underwater ? [88, 132, 138] : ice ? [170, 180, 188] :
    ashen ? [142, 134, 124] : blood ? [126, 94, 90] :
    lava ? (forest ? [144, 136, 124] : dungeon ? [142, 122, 108] : [132, 110, 96]) :
    dungeon ? [142, 128, 110] :
    redDesert ? [184, 122, 86] : desert ? [204, 168, 118] : swamp ? [126, 120, 92] :
    darkForest ? [148, 132, 102] : [178, 154, 114];
  const dirt = brush(paint, 3, dungeon ? 0.28 : 0.32, dirtColor, 0.95);
  // Distinct, authentic watercolor woodland/jungle/swamp/scorched ground palettes
  // (using meadow ground brushwork, NEVER overhead tree-canopy leaves).
  const forestFloor = dungeon ? brush(stone, 1, 0.30, underwater ? [84, 136, 140] : [118, 126, 114], 1.2) :
    ice ? snow :
    lava ? brush(stone, 0, 0.30, [130, 122, 102], 0.95) :
    ashen ? brush(stone, 0, 0.32, [134, 128, 118], 0.95) :
    desert ? brush(paint, 1, 0.24, [192, 176, 126], 1.0) :
    darkForest ? brush(paint, 1, 0.42, [94, 112, 84], 0.92) :
    swamp ? brush(paint, 1, 0.42, [96, 114, 78], 0.92) :
    jungle ? brush(paint, 1, 0.48, [88, 124, 78], 0.92) :
    brush(paint, 1, 0.48, [112, 136, 86], 0.92);
  const meadow = dungeon ? brush(stone, 1, 0.28, underwater ? [88, 140, 142] : [122, 130, 116], 1.2) :
    ice ? snow :
    ashen ? brush(stone, 0, 0.32, [140, 134, 124], 0.95) :
    lava ? (forest ? brush(stone, 0, 0.30, [132, 124, 104], 0.95) : brush(stone, 0, 0.34, [128, 112, 100], 0.95)) :
    desert ? brush(paint, 1, 0.24, [196, 178, 126], 0.95) :
    darkForest ? brush(paint, 1, 0.44, [100, 118, 86], 0.92) :
    swamp ? brush(paint, 1, 0.42, [102, 118, 80], 0.92) :
    jungle ? brush(paint, 1, 0.48, [94, 128, 82], 0.92) :
    forest ? brush(paint, 1, 0.50, [118, 142, 90], 0.92) :
    brush(paint, 1, 0.56, [144, 160, 96], 0.92);
  const fallback = dungeon ? slate :
    ashen ? brush(stone, 0, 0.32, [148, 144, 138]) :
    blood ? brush(stone, 0, 0.42, [120, 92, 88]) :
    lava ? brush(stone, 0, 0.28, [144, 122, 108]) :
    desert ? sand :
    ice ? snow :
    (swamp || darkForest || jungle || forest) ? forestFloor :
    brush(paint, 3, 0.32, [186, 160, 114]);

  return [
    water,       // 0 WATER
    lavaBrush,   // 1 LAVA
    roof,        // 2 ROOF
    road,        // 3 ROAD
    snow,        // 4 SNOW
    stoneBrush,  // 5 STONE
    wood,        // 6 WOOD
    cliff,       // 7 ROCK
    sand,        // 8 SAND
    dirt,        // 9 DIRT
    forestFloor, // 10 FOREST
    meadow,      // 11 GRASS
    fallback,    // 12 FALLBACK
  ];
}

function softSlope(v) {
  return v / (1 + Math.abs(v) * 0.65);
}

function reliefRadius(elevations, i, z, col, row, width, height, radius, k, soft) {
  const stride = width * radius;
  let west = 0, east = 0, north = 0, south = 0, v;
  if (col >= radius && (v = elevations[i - radius]) !== -Infinity) {
    v = (v - z) * k;
    west = soft ? softSlope(v) : (v > 1 ? 1 : v < -1 ? -1 : v);
  }
  if (col + radius < width && (v = elevations[i + radius]) !== -Infinity) {
    v = (v - z) * k;
    east = soft ? softSlope(v) : (v > 1 ? 1 : v < -1 ? -1 : v);
  }
  if (row >= radius && (v = elevations[i - stride]) !== -Infinity) {
    v = (v - z) * k;
    north = soft ? softSlope(v) : (v > 1 ? 1 : v < -1 ? -1 : v);
  }
  if (row + radius < height && (v = elevations[i + stride]) !== -Infinity) {
    v = (v - z) * k;
    south = soft ? softSlope(v) : (v > 1 ? 1 : v < -1 ? -1 : v);
  }
  const sum = east + south + west + north;
  return 12 * (east + south - west - north) - (sum > 0 ? 7 * sum : 0);
}

function fillNoiseRow(target, count, row, period, salt) {
  const y = row / period, top = Math.floor(y), v = y - top;
  const s = v * v * (3 - 2 * v);
  for (let l = 0; l < count; l++) {
    const g0 = grain(l + salt, top + salt);
    target[l] = g0 + (grain(l + salt, top + 1 + salt) - g0) * s;
  }
}

function sampleBrush(brush, col, row, warpX, warpY, opacityScale, out) {
  let red = brush.color[0], green = brush.color[1], blue = brush.color[2];
  const tile = brush.tile;
  if (tile) {
    const { data, size, mask } = tile;
    const fx = Math.floor(col * brush.frequency + warpX);
    const fy = Math.floor(row * brush.frequency + warpY);
    const tx = mask ? (fx & mask) : (((fx % size) + size) % size);
    const ty = mask ? (fy & mask) : (((fy % size) + size) % size);
    const pos = (tx + ty * size) * 3;
    const op = brush.opacity * opacityScale;
    red += (data[pos] - red) * op;
    green += (data[pos + 1] - green) * op;
    blue += (data[pos + 2] - blue) * op;
  }
  out[0] = red;
  out[1] = green;
  out[2] = blue;
}

function shade(width, height, elevations, inks, scale, paint, style, stone, bounds = null, surveyPaths = null) {
  const n = width * height;
  const pixels = new Uint8ClampedArray(n * 4);
  const palette = brushes(paint, stone, style, scale);
  const hasSwatch = !!(paint || stone);
  const dungeon = style.dungeon;
  const minDim = Math.min(width, height);

  // Count pixels per ink to skip unused blending/water/road passes cleanly.
  const counts = new Uint32Array(13);
  let paintedCount = 0;
  for (let i = 0; i < n; i++) {
    if (elevations[i] !== -Infinity) {
      counts[inks[i]]++;
      paintedCount++;
    }
  }
  if (!paintedCount) {
    return null;
  }

  // True Euclidean Chamfer distance to void (seed outer 4 frame edges on
  // outdoor maps so rectangular terrain/oceans feather evenly on all sides).
  const feather = Math.round(Math.min(60, Math.max(4, minDim * 0.038)));
  const bDist = hasSwatch ? chamferDistance(
    width, height, Math.min(1800, (feather * 2 + 24) * 10),
    i => elevations[i] === -Infinity, !dungeon
  ) : null;

  // True Euclidean shoreline distances (water->land, land->water, lava->rock, rock->lava).
  const hasWater = counts[WATER] > 0;
  const waterDist = hasWater ? chamferDistance(width, height, 480, i => elevations[i] !== -Infinity && inks[i] !== WATER) : null;
  const shoreDist = hasWater ? chamferDistance(width, height, 140, i => elevations[i] !== -Infinity && inks[i] === WATER) : null;
  const hasLava = counts[LAVA] > 0;
  const lavaDist = hasLava ? chamferDistance(width, height, 280, i => elevations[i] !== -Infinity && inks[i] !== LAVA) : null;
  const lavaEdgeDist = hasLava ? chamferDistance(width, height, 90, i => elevations[i] !== -Infinity && inks[i] === LAVA) : null;

  // Organic multi-material natural ground blending (broad outdoors, compact
  // inside cave dungeons so dirt/rock/sand caverns transition smoothly while
  // architectural stone halls, bridges and moats remain razor-sharp), adaptive
  // road smoothing, and sub-pixel shoreline anti-aliasing.
  const activeNatural = [];
  if (hasSwatch && minDim >= 64) {
    for (const ink of NATURAL_INKS) {
      if (counts[ink] > 0) {
        activeNatural.push(ink);
      }
    }
  }
  const hasRoad = hasSwatch && !dungeon && counts[ROAD] > 0 && minDim >= 64;
  const needBlend = activeNatural.length >= 2 || (hasRoad && activeNatural.length >= 1);
  const needShoreAA = hasSwatch && hasWater && !dungeon && minDim >= 64;
  let naturalWeights = null;
  let naturalMask = null;
  let dominantNaturalInk = FALLBACK;
  let roadField = null;
  let vergeField = null;
  let paintedPaths = null;
  let isSurveyRoad = false;
  let roadThresh = 0.31;
  let waterCov = null;
  if (activeNatural.length) {
    let bestCount = -1;
    for (const ink of activeNatural) {
      if (counts[ink] > bestCount) {
        bestCount = counts[ink];
        dominantNaturalInk = ink;
      }
    }
  }
  if (needBlend || hasRoad || needShoreAA) {
    const tmpA = new Float32Array(n);
    const tmpB = new Float32Array(n);
    const work = new Float32Array(n);
    const roadHalf = hasRoad ? estimateRoadHalfWidth(elevations, inks, width, height) : 0;
    if (hasRoad && bounds && surveyPaths) {
      const surveyRoad = buildSurveyRoadField({
        surveyPaths, bounds, width, height, elevations, inks,
        roadInk: ROAD, roadHalf, chamferDistance, boxBlurPass,
      });
      if (surveyRoad) {
        roadField = surveyRoad.roadField;
        vergeField = surveyRoad.vergeField;
        paintedPaths = surveyRoad.paintedPaths;
        isSurveyRoad = true;
      }
    }
    if (needBlend) {
      const baseBlendR = dungeon
        ? Math.max(4, Math.min(8, Math.round(minDim * 0.006)))
        : Math.max(8, Math.min(26, Math.round(minDim * 0.016)));
      const blendRadius = isSurveyRoad
        ? Math.max(baseBlendR, Math.min(34, Math.round(roadHalf * 1.9)))
        : baseBlendR;
      const validSum = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        if (elevations[i] !== -Infinity && IS_NATURAL[inks[i]]) {
          work[i] = 1;
        }
      }
      blurTwice(work, validSum, tmpA, tmpB, width, height, blendRadius);
      naturalMask = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        if (validSum[i] > 0.05) {
          naturalMask[i] = 1;
        }
      }
      const blurred = new Float32Array(n);
      naturalWeights = activeNatural.map(ink => {
        work.fill(0);
        for (let i = 0; i < n; i++) {
          if (elevations[i] !== -Infinity && inks[i] === ink) {
            work[i] = 1;
          }
        }
        blurTwice(work, blurred, tmpA, tmpB, width, height, blendRadius);
        const packed = new Uint8Array(n);
        for (let i = 0; i < n; i++) {
          const denom = validSum[i];
          if (denom > 1e-4) {
            packed[i] = Math.min(255, Math.round((blurred[i] / denom) * 255));
          }
        }
        return { ink, weights: packed };
      });
    }
    if (hasRoad && !isSurveyRoad) {
      // Euclidean morphological closing bridges corner-touching diagonal S3D
      // staircase quads into continuous ribbons while preserving straight road
      // widths and keeping narrow trails intact.
      const closeR = roadHalf >= 4 ? Math.min(13, Math.round(roadHalf * 1.0)) : 0;
      const smoothR = Math.max(3, Math.min(16, Math.round(roadHalf * 1.2)));
      roadThresh = 0.42;
      work.fill(0);
      if (closeR > 0) {
        const closeTenth = closeR * 10;
        const dilateDist = chamferDistance(
          width, height, closeTenth + 20,
          i => elevations[i] !== -Infinity && inks[i] === ROAD
        );
        const erodeDist = chamferDistance(
          width, height, closeTenth + 20,
          i => dilateDist[i] > closeTenth || elevations[i] === -Infinity ||
            (!IS_NATURAL[inks[i]] && inks[i] !== ROAD)
        );
        for (let i = 0; i < n; i++) {
          // Erode only the added pixels. Water, walls and void may abut
          // an original road and must never eat back its endpoint.
          if (elevations[i] !== -Infinity && (inks[i] === ROAD ||
              (IS_NATURAL[inks[i]] && erodeDist[i] >= closeTenth))) {
            work[i] = 1;
          }
        }
      } else {
        for (let i = 0; i < n; i++) {
          if (elevations[i] !== -Infinity && inks[i] === ROAD) {
            work[i] = 1;
          }
        }
      }
      // Three-pass box blur approximates an isotropic Gaussian, giving roads
      // fluid curves and smooth edges without pinched staircase waists.
      roadField = new Float32Array(n);
      boxBlurPass(work, tmpA, tmpB, width, height, smoothR);
      boxBlurPass(tmpA, roadField, tmpB, width, height, smoothR);
      boxBlurPass(roadField, tmpA, tmpB, width, height, Math.max(2, Math.round(smoothR * 0.7)));
      roadField.set(tmpA);
      vergeField = new Float32Array(n);
      boxBlurPass(roadField, vergeField, tmpB, width, height, 4);
    }
    if (needShoreAA) {
      work.fill(0);
      for (let i = 0; i < n; i++) {
        if (elevations[i] !== -Infinity && inks[i] === WATER) {
          work[i] = 1;
        }
      }
      const shoreR = Math.max(3, Math.min(5, Math.round(minDim * 0.0035)));
      waterCov = new Float32Array(n);
      blurTwice(work, waterCov, tmpA, tmpB, width, height, shoreR);
    }
  }

  // Smooth outdoor natural-ground elevations for relief lighting to prevent
  // coarse faceted sand-dune and volcanic-hill chessboards while keeping raw
  // `elevations` untouched for height hints and crisp building/water steps.
  const reliefRadiusPx = Math.max(3, Math.min(6, Math.round(minDim * 0.004)));
  const reliefElev = (!dungeon && hasSwatch && minDim >= 64) ?
    smoothOutdoorRelief(elevations, inks, width, height, reliefRadiusPx) : elevations;

  const k1 = scale, k2 = scale / 2, k7 = scale / 7, k18 = scale / 18;
  const useMultiRelief = !dungeon && minDim >= 48;

  // Precompute separable smoothstep bilinear noise lookups along two
  // uncorrelated frequency pairs so domain warps have zero diagonal bias.
  const colL73 = new Uint16Array(width), colU73 = new Float64Array(width);
  const colL89 = new Uint16Array(width), colU89 = new Float64Array(width);
  const colL21 = new Uint16Array(width), colU21 = new Float64Array(width);
  const colL29 = new Uint16Array(width), colU29 = new Float64Array(width);
  for (let col = 0; col < width; col++) {
    let x = col / 73, l = Math.floor(x), u = x - l;
    colL73[col] = l; colU73[col] = u * u * (3 - 2 * u);
    x = col / 89; l = Math.floor(x); u = x - l;
    colL89[col] = l; colU89[col] = u * u * (3 - 2 * u);
    x = col / 21; l = Math.floor(x); u = x - l;
    colL21[col] = l; colU21[col] = u * u * (3 - 2 * u);
    x = col / 29; l = Math.floor(x); u = x - l;
    colL29[col] = l; colU29[col] = u * u * (3 - 2 * u);
  }
  const broadCols = Math.floor(width / 73) + 2;
  const broad2Cols = Math.floor(width / 89) + 2;
  const fineCols = Math.floor(width / 21) + 2;
  const fine2Cols = Math.floor(width / 29) + 2;
  const broadRow = new Float64Array(broadCols);
  const broad2Row = new Float64Array(broad2Cols);
  const waterRow = new Float64Array(broadCols);
  const fineRow = new Float64Array(fineCols);
  const fine2Row = new Float64Array(fine2Cols);

  const sampleRgb = new Float64Array(3);
  const landRgb = new Float64Array(3);
  const waterRgb = new Float64Array(3);
  const roadRgb = new Float64Array(3);
  const roadBrush = palette[ROAD];
  const waterBrush = palette[WATER];
  const shoreColor = style.blood ? [118, 72, 68] : style.ice ? [196, 210, 218] :
    style.swamp ? [116, 124, 88] : style.redDesert ? [194, 134, 94] : [204, 184, 140];
  const shoalTint = style.blood ? [166, 62, 54] : style.swamp ? [112, 146, 128] : [132, 186, 190];
  // Probe past rectangular 90-degree corners (1.45 * feather) so outer zone
  // corners feather cleanly without L-shaped bracket artifacts while narrow
  // canyons and passes stay crisp.
  const fReach = Math.max(10, Math.round(feather * 1.45));

  // Helper to shade a water pixel with calm watercolor shoals & delicate
  // hand-inked concentric shoreline ripple contours (no neon cyan glow).
  function shadeWater(i, col, row, warpX, warpY, broad, broad2, fine, g, out) {
    const rawWd = waterDist[i] * 0.1;
    const wd = Math.max(0, rawWd + 1.0 * fine + 1.5 * broad);
    const waveScale = Math.min(1, 0.22 + 0.78 * Math.min(1, wd / 18));
    sampleBrush(waterBrush, col, row, warpX, warpY, waveScale, out);
    const shoal = Math.exp(-wd / 9.5);
    const deep = Math.min(1, wd / 42);
    out[0] += (shoalTint[0] - out[0]) * (shoal * 0.34);
    out[1] += (shoalTint[1] - out[1]) * (shoal * 0.34);
    out[2] += (shoalTint[2] - out[2]) * (shoal * 0.34);
    // Two delicate hand-drawn shoreline ripple contours hugging coasts/islands
    // (and one subtle inner contour in calm dungeon pools).
    let ripple = 0;
    if (!dungeon && wd > 2.2 && wd < 16) {
      const r1 = Math.exp(-((wd - 4.8) * (wd - 4.8)) / 0.55);
      const r2 = Math.exp(-((wd - 10.6) * (wd - 10.6)) / 0.85);
      const fade = 0.65 + 0.35 * broad2;
      ripple = -(13 * r1 + 8.5 * r2) * fade;
    } else if (dungeon) {
      const edgeRim = Math.exp(-(rawWd * rawWd) / 2.0);
      const r1 = wd > 2.4 && wd < 9 ? Math.exp(-((wd - 4.6) * (wd - 4.6)) / 0.7) : 0;
      ripple = -(20 * edgeRim + 7 * r1);
    }
    return 14 * shoal - 13 * deep + ripple + 7 * broad + 3.5 * broad2 + 3 * fine + 2 * g;
  }

  for (let row = 0, i = 0; row < height; row++) {
    fillNoiseRow(broadRow, broadCols, row, 67, 0);
    fillNoiseRow(broad2Row, broad2Cols, row, 83, 137);
    fillNoiseRow(waterRow, broadCols, row, 31, 41);
    fillNoiseRow(fineRow, fineCols, row, 17, 7);
    fillNoiseRow(fine2Row, fine2Cols, row, 23, 211);
    const rowGrain = Math.imul(row, 0x85ebca77);

    for (let col = 0; col < width; col++, i++) {
      const z = elevations[i];
      if (z === -Infinity) {
        continue;
      }
      const ink = inks[i];
      const l73 = colL73[col], u73 = colU73[col];
      const bRow = ink === WATER ? waterRow : broadRow;
      const broad = bRow[l73] + (bRow[l73 + 1] - bRow[l73]) * u73;
      const l89 = colL89[col], u89 = colU89[col];
      const broad2 = broad2Row[l89] + (broad2Row[l89 + 1] - broad2Row[l89]) * u89;
      const l21 = colL21[col], u21 = colU21[col];
      const fine = fineRow[l21] + (fineRow[l21 + 1] - fineRow[l21]) * u21;
      const l29 = colL29[col], u29 = colU29[col];
      const fine2 = fine2Row[l29] + (fine2Row[l29 + 1] - fine2Row[l29]) * u29;
      const seed = Math.imul(col, 0x9e3779b1) ^ rowGrain;
      const g = Math.imul(seed ^ (seed >>> 16), 0x7feb352d) / 0x80000000;

      const keepRigid = IS_ARCH[ink] || dungeon;
      const warpX = keepRigid ? 0 : 14 * broad + 3.5 * fine;
      const warpY = keepRigid ? 0 : 12 * broad2 - 3.2 * fine2;

      let red, green, blue, light = 0, alpha = 255;

      if (!hasSwatch) {
        const c = fallbackPigments[ink];
        red = c[0]; green = c[1]; blue = c[2];
        if (ink === WATER) {
          const wd = waterDist ? waterDist[i] * 0.1 : 48;
          light = 28 * Math.exp(-wd / 7.5);
        } else {
          light = 0.62 * reliefRadius(elevations, i, z, col, row, width, height, 1, k1, false) +
            0.82 * reliefRadius(elevations, i, z, col, row, width, height, 7, k7, false);
        }
        light += 10 * broad + 4.5 * fine + 3.5 * g;
      } else if (ink === WATER && (!waterCov || waterCov[i] >= 0.94)) {
        light = shadeWater(i, col, row, warpX, warpY, broad, broad2, fine, g, waterRgb);
        red = waterRgb[0]; green = waterRgb[1]; blue = waterRgb[2];
      } else if (ink === LAVA) {
        // Molten lava shading: cooling crimson-obsidian crust near rock banks
        // transitioning smoothly into glowing incandescent amber-orange core.
        const rawLd = lavaDist ? lavaDist[i] * 0.1 : 12;
        const ld = Math.max(0, rawLd + 1.0 * fine + 1.4 * broad);
        sampleBrush(palette[LAVA], col, row, warpX, warpY, 1, sampleRgb);
        const core = 1 - Math.exp(-ld / 5.2);
        const crust = Math.exp(-(rawLd * rawLd) / 3.0);
        const vein = Math.max(0, broad * 0.65 + fine * 0.45);
        red = sampleRgb[0] + (242 - sampleRgb[0]) * (core * 0.45 + vein * 0.22) - 42 * crust;
        green = sampleRgb[1] + (142 - sampleRgb[1]) * (core * 0.48 + vein * 0.28) - 34 * crust;
        blue = sampleRgb[2] + (42 - sampleRgb[2]) * (core * 0.35) - 14 * crust;
        light = 12 * core - 18 * crust + 8 * broad + 5 * fine + 3 * g;
      } else {
        // Compute relief shading (multi-scale soft relief outdoors, crisp in dungeons/arch).
        const rz = reliefElev[i];
        if (useMultiRelief && !IS_ARCH[ink]) {
          light = 0.44 * reliefRadius(reliefElev, i, rz, col, row, width, height, 2, k2, true) +
            0.64 * reliefRadius(reliefElev, i, rz, col, row, width, height, 7, k7, true) +
            0.46 * reliefRadius(reliefElev, i, rz, col, row, width, height, 18, k18, true);
        } else {
          light = 0.62 * reliefRadius(elevations, i, z, col, row, width, height, 1, k1, false) +
            0.82 * reliefRadius(elevations, i, z, col, row, width, height, 7, k7, false);
        }
        light += 9.5 * broad + 4.5 * broad2 + 4.2 * fine + 3.2 * g;

        const blendable = naturalWeights && (IS_NATURAL[ink] || (!dungeon && (ink === ROAD || ink === WATER)));
        if (blendable) {
          let wi = i;
          const ox = col + Math.round((dungeon ? 3.5 : 13) * broad + (dungeon ? 1.5 : 4.0) * fine);
          const oy = row + Math.round((dungeon ? 3.5 : 13) * broad2 + (dungeon ? 1.5 : 4.0) * fine2);
          if (ox >= 0 && ox < width && oy >= 0 && oy < height) {
            const candidate = oy * width + ox;
            if (naturalMask && naturalMask[candidate]) {
              wi = candidate;
            }
          }
          let rAcc = 0, gAcc = 0, bAcc = 0, wAcc = 0;
          for (let k = 0; k < naturalWeights.length; k++) {
            const entry = naturalWeights[k];
            const w = entry.weights[wi];
            if (w < 3) {
              continue;
            }
            sampleBrush(palette[entry.ink], col, row, warpX, warpY, 1, sampleRgb);
            rAcc += sampleRgb[0] * w;
            gAcc += sampleRgb[1] * w;
            bAcc += sampleRgb[2] * w;
            wAcc += w;
          }
          if (wAcc > 0) {
            const invW = 1 / wAcc;
            red = rAcc * invW;
            green = gAcc * invW;
            blue = bAcc * invW;
          } else {
            const fallbackInk = (ink === WATER || (isSurveyRoad && ink === ROAD)) ? dominantNaturalInk : ink;
            sampleBrush(palette[fallbackInk], col, row, warpX, warpY, 1, sampleRgb);
            red = sampleRgb[0]; green = sampleRgb[1]; blue = sampleRgb[2];
          }
        } else {
          const drawInk = (ink === WATER || (isSurveyRoad && ink === ROAD)) ? dominantNaturalInk : ink;
          sampleBrush(palette[drawInk], col, row, warpX, warpY, 1, sampleRgb);
          red = sampleRgb[0]; green = sampleRgb[1]; blue = sampleRgb[2];
        }

        // Painterly watercolor cartographic road rendering over natural ground:
        // blends a soft trampled-earth verge into organic packed-ochre earth
        // with subtle wagon-crown highlight and terrain relief bleeding through.
        if (roadField && (IS_NATURAL[ink] || ink === ROAD)) {
          const f = roadField[i];
          const vg = vergeField ? vergeField[i] : 0;
          if (vg > 0.02 || f > 0.02) {
            if (vergeField && vg > 0.02 && f < 0.92) {
              const vergeAmt = Math.max(0, Math.min(1, (vg + 0.07 * fine) * 1.1)) * (1 - f) * (style.ice ? 0.24 : 0.38);
              const vr = style.ice ? 194 : style.darkForest ? 156 : 176;
              const vgr = style.ice ? 202 : style.darkForest ? 140 : 158;
              const vb = style.ice ? 208 : style.darkForest ? 106 : 116;
              red += (vr - red) * vergeAmt;
              green += (vgr - green) * vergeAmt;
              blue += (vb - blue) * vergeAmt;
            }
            const rf = isSurveyRoad ? (f + 0.10 * fine + 0.05 * broad) : (f + 0.06 * fine + 0.03 * broad);
            const lo = isSurveyRoad ? 0.18 : roadThresh;
            const span = isSurveyRoad ? 0.44 : 0.26;
            if (rf > lo - 0.08) {
              const t = Math.max(0, Math.min(1, (rf - lo) / span));
              const mix = t * t * (3 - 2 * t) * (isSurveyRoad ? 0.92 : 0.88);
              sampleBrush(roadBrush, col, row, warpX * 0.35, warpY * 0.35, 1, roadRgb);
              const edgeCenter = isSurveyRoad ? 0.32 : (roadThresh + 0.08);
              const dv = (rf - edgeCenter) / 0.14;
              const vergeShade = (style.ice ? -7 : -13) * Math.exp(-(dv * dv)) * (0.7 + 0.3 * broad);
              const crown = f > 0.62 ? (style.ice ? 5 : 9) * Math.min(1, (f - 0.62) / 0.34) : 0;
              red += (roadRgb[0] + crown - red) * mix + vergeShade * 0.82;
              green += (roadRgb[1] + crown * 0.92 - green) * mix + vergeShade * 0.88;
              blue += (roadRgb[2] + crown * 0.78 - blue) * mix + vergeShade * 0.95;
            }
          }
        }

        // Natural shoreline bank softening & sub-pixel anti-aliased hand-inked
        // coastline (leaves wooden docks, piers, stone walls and roofs crisp).
        if (shoreDist && !IS_ARCH[ink] && ink !== LAVA) {
          const sd = ink === WATER ? 0 : shoreDist[i] * 0.1;
          if (sd < 9) {
            const sdW = Math.max(0, sd + 1.0 * fine + 1.2 * broad);
            const bank = Math.max(0, 1 - sdW / 6.5);
            const bankMix = bank * bank * (3 - 2 * bank) * 0.50;
            red += (shoreColor[0] - red) * bankMix;
            green += (shoreColor[1] - green) * bankMix;
            blue += (shoreColor[2] - blue) * bankMix;
          }
        }

        // Sub-pixel shoreline anti-aliasing & crisp hand-inked coastline along
        // the smooth waterCov = 0.5 contour (skipped on docks/walls/roofs).
        if (waterCov && !IS_ARCH[ink] && ink !== LAVA) {
          const cov = waterCov[i];
          if (cov > 0.06) {
            const wLight = shadeWater(i, col, row, warpX, warpY, broad, broad2, fine, g, waterRgb);
            const u = Math.max(0, Math.min(1, (cov - 0.18) / 0.64));
            const wm = u * u * (3 - 2 * u);
            landRgb[0] = red; landRgb[1] = green; landRgb[2] = blue;
            red = landRgb[0] + (waterRgb[0] - landRgb[0]) * wm;
            green = landRgb[1] + (waterRgb[1] - landRgb[1]) * wm;
            blue = landRgb[2] + (waterRgb[2] - landRgb[2]) * wm;
            light = light + (wLight - light) * wm;
            // Delicate hand-inked dark sepia-teal coastline right along cov ≈ 0.50.
            const edgeDiff = cov - 0.50;
            const inkLine = Math.exp(-(edgeDiff * edgeDiff) / 0.028);
            light -= 20 * inkLine;
          }
        } else if (ink === WATER) {
          light = shadeWater(i, col, row, warpX, warpY, broad, broad2, fine, g, waterRgb);
          red = waterRgb[0]; green = waterRgb[1]; blue = waterRgb[2];
        }

        // Scorched volcanic rim & warm ember bounce where ground/rock meets lava.
        if (lavaEdgeDist && !IS_ARCH[ink] && ink !== WATER) {
          const ed = lavaEdgeDist[i] * 0.1;
          if (ed < 6.5) {
            const scorch = Math.exp(-(ed * ed) / 3.6);
            const ember = Math.exp(-ed / 3.2);
            red += 14 * ember - 22 * scorch;
            green -= 20 * scorch;
            blue -= 22 * scorch;
          }
        }

        // Crisp 1px hand-inked architectural outline where outdoor roofs,
        // wooden docks/bridges, or raised stonework meet ground or water.
        if (!dungeon && IS_ARCH[ink]) {
          let edge = false;
          if (col > 0 && inks[i - 1] !== ink && elevations[i - 1] <= z + 1.5) edge = true;
          else if (col + 1 < width && inks[i + 1] !== ink && elevations[i + 1] <= z + 1.5) edge = true;
          else if (row > 0 && inks[i - width] !== ink && elevations[i - width] <= z + 1.5) edge = true;
          else if (row + 1 < height && inks[i + width] !== ink && elevations[i + width] <= z + 1.5) edge = true;
          if (edge) {
            light -= ink === STONE ? 20 : 32;
          }
        }
      }

      if (dungeon && style.ice && light > 14) {
        light = 14 + (light - 14) * 0.35;
      }
      if (bDist) {
        const d = bDist[i] * 0.1;
        if (dungeon) {
          // A subtle carved stone lip around excavated rooms and soft ambient
          // occlusion inside. Water and lava pools sit recessed without a
          // raised bright rim, and crystalline grottos feather softly.
          if (style.crystal && d < 28) {
            const rim = Math.max(0, Math.min(1, d / 28 + 0.22 * fine + 0.16 * broad));
            alpha = 255 * (rim * rim * (3 - 2 * rim));
            light += -22 * (1 - rim);
          } else if (ink === WATER || ink === LAVA) {
            light += d <= 1.8 ? -38 : -18 * Math.max(0, 1 - d / 10);
          } else {
            light += d <= 1.2 ? -52 : d <= 2.4 ? (style.ice ? 10 : 18) : -28 * Math.max(0, 1 - d / 11);
          }
        } else if (d < feather && ink !== ROOF && ink !== WOOD) {
          // Smooth isotropic Euclidean edge feather onto parchment on broad
          // outer borders while keeping narrow canyons, passes and city streets
          // (Highpass, Beholder, Halas, Paineel) crisp and opaque.
          let reach = 0;
          const r8 = Math.round(fReach * 0.707);
          if (col >= fReach) reach = Math.max(reach, bDist[i - fReach]);
          if (col + fReach < width) reach = Math.max(reach, bDist[i + fReach]);
          if (row >= fReach) reach = Math.max(reach, bDist[i - fReach * width]);
          if (row + fReach < height) reach = Math.max(reach, bDist[i + fReach * width]);
          if (col >= r8 && row >= r8) reach = Math.max(reach, bDist[i - r8 * width - r8]);
          if (col + r8 < width && row >= r8) reach = Math.max(reach, bDist[i - r8 * width + r8]);
          if (col >= r8 && row + r8 < height) reach = Math.max(reach, bDist[i + r8 * width - r8]);
          if (col + r8 < width && row + r8 < height) reach = Math.max(reach, bDist[i + r8 * width + r8]);
          const reachPx = reach * 0.1;
          const narrow = ink === WATER ? 0 : Math.max(0, Math.min(1, 1 - (reachPx - feather * 0.25) / (feather * 0.65)));
          const rimDiv = (ink === STONE || narrow > 0.5) ? 2.2 : 4.5;
          const softRim = Math.min(1, d / rimDiv);
          const edge = Math.max(0, Math.min(1, d / feather + 0.24 * fine + 0.18 * broad - 0.06));
          const keep = ink === STONE ? 0.95 * softRim : 0.92 * narrow * softRim;
          alpha = 255 * Math.max(keep, edge * edge * (3 - 2 * edge));
          // Soften harsh dark shadows cast by vertical EQ zone-boundary walls
          // along broad square outer perimeters while keeping narrow canyons
          // (Highpass, Beholder) and interior mountains fully sculpted.
          if (light < 0 && narrow < 0.35 && !IS_ARCH[ink] && ink !== WATER && ink !== LAVA) {
            const fade = Math.max(0, Math.min(1, d / feather));
            light *= 0.32 + 0.68 * fade;
          }
        }
      }

      const p = i * 4;
      pixels[p] = red + light * 1.08;
      pixels[p + 1] = green + light;
      pixels[p + 2] = blue + light * 0.80;
      pixels[p + 3] = alpha;
    }
  }
  return { pixels, paintedPaths };
}

export function rasterizeTerrain(bytes, paint = null, name = '', stone = null, style = mapStyle({ short_name: name }), surveyPaths = null) {
  return rasterizeGeometry(readTerrainGeometry(bytes), paint, name, stone, style, surveyPaths);
}

export function rasterizeGeometry(geometry, paint = null, name = '', stone = null, style = mapStyle({ short_name: name }), surveyPaths = null) {
  const ceiling = cutaways.get(name);
  const skipWater = name === 'powater';
  if (!geometry.base) {
    return render(geometry, paint, stone, style, ceiling, skipWater, surveyPaths);
  }
  // Optional models share the raster budget. Preserve the original terrain
  // if the additional triangles would make a map too expensive to draw.
  try {
    const combined = render(geometry, paint, stone, style, ceiling, skipWater, surveyPaths);
    if (combined) {
      return combined;
    }
  } catch {
    // Incomplete or unsupported object geometry.
  }
  // An over-budget placement pass can fall back to a different footprint.
  // Only the combined bounds have been registered with the survey.
  return render(geometry.base, paint, stone, style, ceiling, skipWater);
}

export function rasterBounds({ bounds, deckBounds: deck }) {
  if (!deck) return bounds;
  const gap = Math.max(50, Math.max(deck.maxX - deck.minX, deck.maxY - deck.minY) * 0.22);
  return { minX: deck.minX - gap, maxX: deck.maxX + gap, minY: deck.minY - gap, maxY: deck.maxY + gap };
}

function render(geometry, paint, stone, style, ceiling, skipWater = false, surveyPaths = null) {
  const bounds = rasterBounds(geometry);
  const deck = geometry.deckBounds;
  if (deck) {
    geometry = { ...geometry, bounds };
  }
  const w = bounds.maxX - bounds.minX, h = bounds.maxY - bounds.minY;
  const scale = Math.min(3, 2048 / Math.max(w, h), Math.sqrt(3 * 1024 * 1024 / (w * h)));
  const width = Math.max(1, Math.floor(w * scale)), height = Math.max(1, Math.floor(h * scale));
  const elevations = new Float32Array(width * height).fill(-Infinity);
  const inks = new Uint8Array(width * height);
  const solidMask = style.dungeon ? new Uint8Array(width * height) : null;
  const surface = drawSurfaces(geometry, width, height, elevations, inks, ceiling, style.dungeon, skipWater, solidMask);
  if (!surface) {
    return null;
  }
  if (solidMask) {
    clipLeakingDungeonLiquids(width, height, surface, elevations, inks, solidMask);
  }
  const shaded = shade(width, height, surface, inks, scale * 1.7, paint, style, stone, bounds, surveyPaths);
  // An alternate client may use the same name for a different elevation
  // range. Retry only an empty cut, never an over-budget render.
  if (!shaded && ceiling !== undefined) {
    return render(geometry, paint, stone, style, undefined, skipWater, surveyPaths);
  }
  if (!shaded) {
    return null;
  }
  const result = { width, height, bounds, elevations, pixels: shaded.pixels, deck: !!deck };
  if (shaded.paintedPaths?.length) {
    result.paintedPaths = shaded.paintedPaths;
  }
  return result;
}
