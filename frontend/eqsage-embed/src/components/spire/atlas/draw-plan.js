import { clamp, labelSpace, onScreen, paperMargin, project, unproject } from './projection.js';

// Each survey belongs to the current map cache. The paths disappear with
// the survey, and moving a player never rebuilds them or repaints the plan.
const drawings = new WeakMap();
const labelMeta = new WeakMap();
const framedTerrains = new WeakMap();
const palette = {
  wall   : '#392b22', path   : '#76441d', water  : '#075866', foliage: '#36562d',
  feature: '#833b24', other  : '#50412b',
};

// When terrain geometry (commonly ocean planes or snowfields) extends beyond
// the survey frame into the parchment margin, softly dissolve those overflow
// edges into the parchment instead of letting the ragged paper border clip
// them sharply. Cached per terrain image so panning and zooming do zero work.
function framedTerrainImage(terrain, bounds, dungeon) {
  const image = terrain?.image;
  if (!image || dungeon || typeof document === 'undefined' || !image.width || !image.height) {
    return image;
  }
  const tb = terrain.bounds;
  const tw = tb.maxX - tb.minX, th = tb.maxY - tb.minY;
  if (!(tw > 0) || !(th > 0)) {
    return image;
  }
  const margin = paperMargin(bounds);
  const pad = margin * 0.36;
  const overLeft = tb.maxX > bounds.maxX + pad;
  const overRight = tb.minX < bounds.minX - pad;
  const overTop = tb.maxY > bounds.maxY + pad;
  const overBottom = tb.minY < bounds.minY - pad;
  if (!overLeft && !overRight && !overTop && !overBottom) {
    return image;
  }
  const key = `${bounds.minX.toFixed(1)}:${bounds.maxX.toFixed(1)}:${bounds.minY.toFixed(1)}:${bounds.maxY.toFixed(1)}`;
  const cached = framedTerrains.get(image);
  if (cached && cached.key === key) {
    return cached.canvas;
  }
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return image;
  }
  ctx.drawImage(image, 0, 0);
  ctx.globalCompositeOperation = 'destination-in';
  const sx = image.width / tw, sy = image.height / th;
  const fade = margin * 0.42;
  const fadeSide = (x0, y0, x1, y1) => {
    const grad = ctx.createLinearGradient(x0, y0, x1, y1);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(0.28, 'rgba(0,0,0,0.22)');
    grad.addColorStop(0.65, 'rgba(0,0,0,0.78)');
    grad.addColorStop(1, 'rgba(0,0,0,1)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  };
  if (overLeft) {
    const outer = (tb.maxX - (bounds.maxX + pad)) * sx;
    fadeSide(outer, 0, outer + fade * sx, 0);
  }
  if (overRight) {
    const outer = (tb.maxX - (bounds.minX - pad)) * sx;
    fadeSide(outer, 0, outer - fade * sx, 0);
  }
  if (overTop) {
    const outer = (tb.maxY - (bounds.maxY + pad)) * sy;
    fadeSide(0, outer, 0, outer + fade * sy);
  }
  if (overBottom) {
    const outer = (tb.maxY - (bounds.minY - pad)) * sy;
    fadeSide(0, outer, 0, outer - fade * sy);
  }
  framedTerrains.set(image, { key, canvas });
  return canvas;
}

function labelInfo(labels) {
  let info = labelMeta.get(labels);
  if (info) {
    return info;
  }
  info = labels.map(label => {
    const shortTitle = label.name.replace(/\s*\([^)]*\)\s*$/, '').trim();
    return {
      label,
      fullTitle : label.name,
      shortTitle,
      fullExit  : /^to\s/i.test(label.name),
      shortExit : /^to\s/i.test(shortTitle),
      fullWidth : -1,
      shortWidth: -1,
    };
  });
  labelMeta.set(labels, info);
  return info;
}

function drawing(survey, paintedPaths = null) {
  const cached = drawings.get(survey);
  if (cached && cached.paintedPaths === paintedPaths) {
    return cached.paths;
  }
  const skip = paintedPaths?.length ? new Set(paintedPaths) : null;
  const { minX, maxX, minY, maxY } = survey.bounds;
  const cells = new Map();
  const step = Math.max(64, Math.max(maxX - minX, maxY - minY) / 16);
  for (let i = 0; i < survey.lines.length; i++) {
    if (skip && skip.has(i)) {
      continue;
    }
    const { x1, y1, x2, y2, ink = 'wall' } = survey.lines[i];
    const key = `${Math.floor((x1 - minX) / step)}:${Math.floor((y1 - minY) / step)}:${ink}`;
    let cell = cells.get(key);
    if (!cell) {
      cell = {
        path  : new Path2D(), ink   : palette[ink] ?? palette.wall,
        left  : x1, right : x1, top   : y1, bottom: y1,
      };
      cells.set(key, cell);
    }
    cell.left = Math.min(cell.left, x1, x2);
    cell.right = Math.max(cell.right, x1, x2);
    cell.top = Math.max(cell.top, y1, y2);
    cell.bottom = Math.min(cell.bottom, y1, y2);
    cell.path.moveTo(x1, y1);
    cell.path.lineTo(x2, y2);
  }
  const paths = [...cells.values()];
  drawings.set(survey, { paintedPaths, paths });
  return paths;
}

function drawInk(ctx, f, survey, mini, terrain, dark) {
  const nw = unproject(f, { x: -4, y: -4 });
  const se = unproject(f, { x: f.width + 4, y: f.height + 4 });
  const visible = drawing(survey, terrain?.paintedPaths ?? null)
    .filter(c => c.left <= nw.x && c.top >= se.y && c.right >= se.x && c.bottom <= nw.y);
  ctx.save();
  ctx.translate(f.width / 2, f.height / 2);
  ctx.scale(-f.scale, -f.scale);
  ctx.translate(-f.x, -f.y);
  ctx.lineCap = 'round';
  const width = mini ? 1.3 : Math.min(2.8, 0.78 + Math.sqrt(f.zoom) * 0.29);
  if (!terrain && !mini) {
    // An ink wash follows the survey, even when the map has no mesh.
    // Leave gaps and open contours unfilled, especially on stacked levels.
    ctx.lineWidth = (width + 6) / f.scale;
    ctx.strokeStyle = dark ? '#d6b99138' : '#7036172c';
    for (const { path } of visible) {
      ctx.stroke(path);
    }
  }
  if (dark || !terrain || mini) {
    ctx.lineWidth = (width + (mini ? 1 : dark ? 2.2 : 1.5)) / f.scale;
    ctx.strokeStyle = dark ? '#170f0ada' : 'rgba(255,239,192,.64)';
    for (const { path } of visible) {
      ctx.stroke(path);
    }
  }
  ctx.lineWidth = width / f.scale;
  for (const { path, ink } of visible) {
    ctx.strokeStyle = dark ? (ink === palette.water ? '#69bcca' : '#dab783') : ink;
    ctx.globalAlpha = terrain && !mini ? (dark ? 0.82 : 0.56) : 1;
    ctx.stroke(path);
  }
  ctx.restore();
}

// Landmark ink and Live nameplates share these bounds. Player movement
// does not trigger another canvas draw or measure the map lettering again.
export function planLabels(ctx, f, sheet) {
  const reserve = labelSpace();
  const titles = new Set();
  const dense = f.zoom > 2;
  const size = dense ? 15 : 13;
  // Keep the index and the lower-right navigation area clear. Reserve the
  // safe point too, as otherwise the diamond obscures the first few letters.
  reserve(0, 0, Math.min(1000, f.width * 2), 286);
  reserve(f.width, f.height, 175, 510);
  reserve(f.width, 0, 320, 146);
  if (f.width > 710) {
    reserve(0, f.height, 320, 280);
  }
  if (sheet.safe) {
    const p = project(f, sheet.safe);
    reserve(p.x, p.y, 26, 26);
  }
  if (!ctx) {
    return [];
  }
  ctx.font = `bold ${size}px Georgia, serif`;
  const marks = [];
  const limit = Math.min(80, Math.max(6, Math.floor(f.width * f.height / (dense ? 21500 : 62500))));
  const dark = Boolean(sheet.style?.dungeon);
  // Keep text inside the safe interior of the parchment sheet (clear of the
  // burnt outer deckle border on outdoor maps) so edge labels never spill onto
  // the ragged edge or dark backdrop.
  let minTextLeft = 8, maxTextRight = f.width - 8;
  let minTextTop = 28;
  if (sheet.bounds) {
    const border = paperMargin(sheet.bounds) * f.scale;
    const nw = project(f, { x: sheet.bounds.maxX, y: sheet.bounds.maxY });
    const se = project(f, { x: sheet.bounds.minX, y: sheet.bounds.minY });
    const inset = dark ? Math.max(6, Math.min(18, border * 0.18)) : Math.max(12, border * 0.54);
    minTextLeft = Math.max(minTextLeft, nw.x - border + inset);
    maxTextRight = Math.min(maxTextRight, se.x + border - inset);
    minTextTop = Math.max(minTextTop, nw.y - border + inset + size);
  }
  for (const entry of labelInfo(sheet.labels)) {
    const { label } = entry;
    const { x, y } = project(f, label);
    if (!onScreen(f, { x, y }) || label.name.length > 72 || y < 28) {
      continue;
    }
    const title = dense ? entry.fullTitle : entry.shortTitle;
    if (!title || (!dense && (title.length > 25 || titles.has(title)))) {
      continue;
    }
    let w = dense ? entry.fullWidth : entry.shortWidth;
    if (w < 0) {
      w = ctx.measureText(title).width;
      if (dense) {
        entry.fullWidth = w;
      } else {
        entry.shortWidth = w;
      }
    }
    if (w > f.width) continue;
    // When the visible strip of paper is narrower than the name, use the
    // viewport. Keep the geographic dot inside the label's horizontal span.
    const half = w / 2;
    const preferred = maxTextRight - minTextLeft >= w
      ? clamp(x, minTextLeft + half, maxTextRight - half) : x;
    const textX = clamp(preferred, Math.max(half, x - half), Math.min(f.width - half, x + half));
    const below = y - 10 < minTextTop;
    const reserveY = below ? y + 10 : y - 9;
    if (!reserve(textX, reserveY, w + 26, dense ? 38 : 58)) {
      continue;
    }
    // The exit button, diamond and both Live layers use the same footprint.
    const rect = {
      left: textX - half - 8, right: textX + half + 8,
      top: y - (below ? 8 : 27), bottom: y + (below ? 27 : 8),
    };
    marks.push({ label, title, exit: dense ? entry.fullExit : entry.shortExit, x: textX, dotX: x, y, below, rect });
    titles.add(title);
    if (marks.length >= limit) {
      break;
    }
  }
  return marks;
}

function drawLabels(ctx, f, marks, placeLink, dark = false) {
  ctx.save();
  const size = f.zoom > 2 ? 15 : 13;
  ctx.font = `bold ${size}px Georgia, serif`;
  ctx.textAlign = 'center';
  ctx.lineJoin = 'round';
  ctx.lineWidth = dark ? 3.5 : 3.2;
  ctx.strokeStyle = dark ? 'rgba(18,13,9,.92)' : 'rgba(248,232,194,.90)';
  for (const mark of marks) {
    const { title, exit, x, dotX, y, below } = mark;
    const isExit = exit ?? /^to\s/i.test(title);
    const textY = below ? y + size + 3 : y - 10;
    ctx.fillStyle = dark
      ? (isExit ? '#ffc17e' : '#f4e2bc')
      : (isExit ? '#6c2710' : '#322113');
    ctx.beginPath();
    ctx.arc(dotX ?? x, y, 2.4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fill();
    ctx.strokeText(title, x, textY);
    ctx.fillText(title, x, textY);
    placeLink?.(mark);
  }
  ctx.restore();
}

export function gridStep(scale) {
  const target = 108 / scale;
  const power = 10 ** Math.floor(Math.log10(target));
  return [1, 2, 5, 10].find(n => n * power >= target * 0.7) * power;
}

function drawGrid(ctx, f, labels, dark) {
  const step = gridStep(f.scale);
  const origin = project(f, { x: 0, y: 0 });
  const spacing = step * f.scale;
  if (!(spacing > 0) || !Number.isFinite(spacing)) {
    return;
  }
  ctx.save();
  ctx.beginPath();
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = dark ? 'rgba(255,233,189,.32)' : 'rgba(56,38,14,.2)';
  ctx.fillStyle = dark ? '#ffebbe' : '#64492c';
  ctx.font = '12px Georgia, serif';
  ctx.textAlign = 'left';
  for (let x = origin.x % spacing; x < f.width; x += spacing) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, f.height);
    if (labels && x >= 36) {
      ctx.fillText(Math.round((origin.x - x) / f.scale), x + 4, f.height - 18);
    }
  }
  for (let y = origin.y % spacing; y < f.height; y += spacing) {
    ctx.moveTo(0, y);
    ctx.lineTo(f.width, y);
    if (labels && y < f.height - 40) {
      ctx.fillText(Math.round((origin.y - y) / f.scale), 16, y - 5);
    }
  }
  ctx.stroke();
  ctx.restore();
}

export function drawPlan(canvas, f, sheet, mini = false, placeLink, marks) {
  if (!canvas || !(f.width > 0) || !(f.height > 0) || !Number.isFinite(f.scale) || f.scale <= 0) {
    return;
  }
  const ratio = Math.min(window.devicePixelRatio || 1, 2, 4096 / Math.max(f.width, f.height));
  const width = Math.round(f.width * ratio), height = Math.round(f.height * ratio);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return;
  }
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, f.width, f.height);
  const { terrain, paper, bounds } = sheet;
  const dark = sheet.style.dungeon && (mini ? !!(terrain || sheet.survey) : !!paper);
  ctx.save();
  if (!mini) {
    const p = project(f, { x: bounds.maxX, y: bounds.maxY });
    const w = (bounds.maxX - bounds.minX) * f.scale, h = (bounds.maxY - bounds.minY) * f.scale;
    const border = paperMargin(bounds) * f.scale;
    if (paper) {
      ctx.drawImage(paper, p.x - border, p.y - border, w + 2 * border, h + 2 * border);
    } else {
      ctx.fillStyle = '#dfbc81';
      ctx.fillRect(p.x - border, p.y - border, w + 2 * border, h + 2 * border);
    }
    // Crop sky boxes or remote mesh fragments extending off the map.
    ctx.globalCompositeOperation = 'source-atop';
  }
  if (terrain) {
    const { maxX, minX, maxY, minY } = terrain.bounds;
    const { x, y } = project(f, { x: maxX, y: maxY });
    const img = mini ? terrain.image : framedTerrainImage(terrain, bounds, sheet.style.dungeon);
    ctx.drawImage(img, x, y, (maxX - minX) * f.scale, (maxY - minY) * f.scale);
  }
  if (!terrain && !sheet.survey) {
    drawGrid(ctx, f, !mini, dark);
  }
  ctx.restore();
  if (sheet.survey) {
    drawInk(ctx, f, sheet.survey, mini, terrain, dark);
  }
  if (!mini) {
    drawLabels(ctx, f, marks ?? planLabels(ctx, f, sheet), placeLink, dark);
  }
}
