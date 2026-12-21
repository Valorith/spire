// The largest stock map is about 3 MiB and 40,000 segments. Cap both the
// input and the retained geometry, including very short hand-written rows.
export const MAX_LAYER_BYTES = 4 * 1024 * 1024;
const MAX_LINES = 65536;
const MAX_LABELS = 4096;
const validCoordinate = n => Number.isFinite(n) && Math.abs(n) < 65536;
const credit = /https?:\/\/|www\.|^(?:(?:original |revised )?map:|map(?:ped)? by\b|credits?:|height filter:|legend:)/i;

// EQ maps use commas, whitespace or a mixture. Read only the numeric prefix
// so commas and spaces in a label survive. An empty field is not a zero.
const field = /\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(?:\s*,|\s+|$)/iy;

// Keep the cartographer's distinctions, with a smaller palette that stays
// readable on paper as well as relief. Map colors are not terrain types.
function lineInk(row, start) {
  const rgb = row.slice(start).trim().split(/[,\s]+/, 3).map(Number);
  const [r, g, b] = rgb;
  if (rgb.length !== 3 || !rgb.every(n => n >= 0 && n <= 255)) {
    return 'wall';
  }
  if (b > r && b >= g) {
    return 'water';
  }
  if (g > r && g > b) {
    return 'foliage';
  }
  if (r > g && g > b) {
    return 'path';
  }
  return r > b ? 'feature' : 'wall';
}

function readRow(row, layer, lines, labels, allowLines = true) {
  const kind = row[0]?.toUpperCase();
  if (kind !== 'L' && kind !== 'P') {
    return;
  }
  if (kind === 'L' && !allowLines) {
    return;
  }
  if (kind === 'P' && labels.length >= MAX_LABELS) {
    return;
  }
  const count = kind === 'L' ? 6 : 7;
  const values = [];
  field.lastIndex = 1;
  for (let i = 0; i < count; i++) {
    const token = field.exec(row);
    const value = token ? Number(token[1]) : NaN;
    if (!validCoordinate(value)) {
      return;
    }
    values.push(value);
  }
  // Text maps face the opposite direction on both horizontal axes.
  const x = -values[0] || 0, y = -values[1] || 0, z = values[2] || 0;
  if (kind === 'L') {
    const x2 = -values[3] || 0, y2 = -values[4] || 0, z2 = values[5] || 0;
    if (x !== x2 || y !== y2 || z !== z2) {
      lines.push({ x1: x, y1: y, z1: z, x2, y2, z2, layer, ink: lineInk(row, field.lastIndex) });
    }
  } else if (labels.length < MAX_LABELS) {
    const name = row.slice(field.lastIndex).replace(/[_\s]+/g, ' ').trim();
    if (name) {
      labels.push({ x, y, z, name, layer });
    }
  }
}

// A common map pack draws a 53-stroke ruler at the origin, followed by an
// optional vector key. Recognize the end strokes in either file order. The
// key can overlap playable terrain, e.g. in the Halls of Honor.
function stripGuide(lines) {
  const start = lines.findIndex(l => l.x1 === -1000 && l.y1 === 0 && l.x2 === -1000 && l.y2 === 50 && !l.z1 && !l.z2);
  if (start < 0) {
    return false;
  }
  const end = lines.findIndex(l => l.x1 === -637.3 && l.y1 === 90 && l.x2 === -637.3 && l.y2 === 20 && !l.z1 && !l.z2);
  if (end < 0 || Math.abs(end - start) !== 52) {
    return false;
  }
  const step = Math.sign(end - start);
  const key = lines[end + step];
  let last = end;
  // The opening L is 60 units high. The last glyph ends with a 30-unit
  // horizontal stroke. Keys vary in height with the number of entries.
  if (key && key.x1 === key.x2 && key.y1 - key.y2 === 60) {
    for (let i = end + step; lines[i] && Math.abs(i - end) <= 1024; i += step) {
      const line = lines[i];
      if (line.z1 || line.z2) {
        break;
      }
      if (line.x1 === key.x1 - 180 && line.x2 === key.x1 - 150 &&
          line.y1 === line.y2 && key.y1 - line.y1 >= 1650) {
        last = i;
      }
    }
  }
  lines.splice(Math.min(start, last), Math.abs(last - start) + 1);
  return true;
}

function boundsOf(lines) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const { x1, y1, x2, y2 } of lines) {
    minX = Math.min(minX, x1, x2);
    maxX = Math.max(maxX, x1, x2);
    minY = Math.min(minY, y1, y2);
    maxY = Math.max(maxY, y1, y2);
  }
  return { minX, maxX, minY, maxY };
}

// The array index is the file suffix (0 for the base), never a floor.
export function parseSurvey(layers) {
  const groups = [], labels = [];
  let remaining = MAX_LINES;
  for (const [layer, text] of layers.entries()) {
    if (!text || typeof text !== 'string' || text.length > MAX_LAYER_BYTES) {
      continue;
    }
    const lines = [], points = [];
    // Avoid splitting a large file into a potentially huge array of strings.
    const newline = /[\r\n]+/g;
    let start = 0;
    const labelRoom = MAX_LABELS - labels.length;
    for (let row = 0; row < 100000 && start < text.length && (lines.length < remaining || points.length < labelRoom); row++) {
      const end = newline.exec(text)?.index ?? text.length;
      if (end - start <= 1024) {
        readRow(text.slice(start, end).trim(), layer, lines, points, lines.length < remaining);
      }
      start = end === text.length ? end : newline.lastIndex;
    }
    // Some maps use a small coordinate cross with only quadrant signs.
    if (lines.length === 2 && points.length === 5 &&
        points.every(p => /^(?:0 , 0|[+-],[+-])$/.test(p.name))) {
      continue;
    }
    const compass = stripGuide(lines);
    const key = compass && points.find(p => credit.test(p.name));
    for (const p of points) {
      // Keys also list NPC names in a column at 200-unit intervals.
      const inKey = key && !p.z && p.x === key.x && (p.y - key.y) % 200 === 0;
      if (!inKey && !credit.test(p.name) && labels.length < MAX_LABELS) {
        labels.push(p);
      }
    }
    if (lines.length) {
      remaining -= lines.length;
      groups.push({ lines, compass });
    }
  }

  // Frame from geometry first. Some zones only have geometry on a numbered
  // layer. Never let a credit, a key, or a lone distant POI set the zoom.
  const primary = groups.find(group => !group.compass) ?? groups[0];
  if (!primary) {
    return null;
  }
  const { minX, maxX, minY, maxY } = boundsOf(primary.lines);
  const padding = Math.max(100, Math.max(maxX - minX, maxY - minY) / 4);
  const near = (x, y, margin) => x >= minX - margin && x <= maxX + margin &&
    y >= minY - margin && y <= maxY + margin;
  const lines = [];
  for (const group of groups) {
    const margin = group.compass ? 50 : padding;
    for (const line of group.lines) {
      if (group === primary || (near(line.x1, line.y1, margin) && near(line.x2, line.y2, margin))) {
        lines.push(line);
      }
    }
  }
  return { lines, labels: labels.filter(p => near(p.x, p.y, 100)), bounds: boundsOf(lines) };
}

// A hint only. The 3D editor resolves the actual terrain. Interpolate along
// slopes and use the preferred height to disambiguate overlapping walkways.
export function nearestElevation(survey, x, y, preferredZ) {
  if (!survey?.lines || !validCoordinate(x) || !validCoordinate(y)) {
    return null;
  }
  let best = null, distance = 100 ** 2;
  const prefer = validCoordinate(preferredZ);
  for (const { x1, y1, z1, x2, y2, z2, layer } of survey.lines) {
    const dx = x2 - x1, dy = y2 - y1;
    const length = dx * dx + dy * dy;
    if (!length) {
      continue;
    }
    const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / length));
    const squared = (x - x1 - t * dx) ** 2 + (y - y1 - t * dy) ** 2;
    const z = (z1 + t * (z2 - z1)) * (survey.inverted?.has(layer) ? -1 : 1);
    if (validCoordinate(z) && (squared < distance || (squared === distance &&
        (best === null || (prefer && Math.abs(z - preferredZ) < Math.abs(best - preferredZ)))))) {
      best = z;
      distance = squared;
    }
  }
  return best;
}
