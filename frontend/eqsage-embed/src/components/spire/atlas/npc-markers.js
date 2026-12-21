import { clamp, onScreen, project } from './projection.js';

const radius = 4;
const combatRadius = 8;
const combatGlow = [[14, '#ff002420'], [10, '#ff002444'], [6, '#ff002480'], [3, '#ff1238']];
const hitRadius = 11;
const cellSize = 32;
const cell = n => Math.floor(n / cellSize);
const directions = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];

function add(index, key, value) {
  const list = index.get(key);
  if (list) list.push(value);
  else index.set(key, [value]);
}

// Use the same nameplate spelling as Live 3D, without loading Babylon.
export function npcName(npc) {
  return npc.name.replace(/^#+/, '').replace(/_/g, ' ').replace(/\d+$/, '').trim() ||
    npc.name.trim() || `NPC #${npc.npc || npc.id}`;
}

// One canvas for all dots. Index only visible centers so mouse movement
// doesn't walk the entire roster or create a React render per hover.
export function npcMarkers(frame, npcs, obstacles = []) {
  const visible = [], cells = new Map(), covered = new Map();
  const columns = Math.ceil(frame.width / cellSize) + 4;
  for (const r of obstacles) {
    for (let i = cell(r.left - radius); i <= cell(r.right + radius); i++) {
      for (let j = cell(r.top - radius); j <= cell(r.bottom + radius); j++) add(covered, j * columns + i, r);
    }
  }
  const blocked = (x, y) => covered.get(cell(y) * columns + cell(x))?.find(r =>
    x >= r.left - radius && x <= r.right + radius && y >= r.top - radius && y <= r.bottom + radius);
  const gap = radius + 1;
  // Jump to the next edge, including across adjacent player stacks and
  // wide toolbars. Walking in one direction guarantees forward progress.
  function clearPoint(x, y, dx, dy) {
    while (x >= gap && x <= frame.width - gap && y >= gap && y <= frame.height - gap) {
      const r = blocked(x, y);
      if (!r) return { x, y };
      const step = Math.min(
        dx === 0 ? Infinity : dx > 0 ? r.right + gap - x : x - r.left + gap,
        dy === 0 ? Infinity : dy > 0 ? r.bottom + gap - y : y - r.top + gap,
      );
      x += step * dx;
      y += step * dy;
    }
  }
  // A dense crowd can block every ray. Find a shared, selectable dot
  // once per layout by scanning just the rows where a rectangle ends.
  let overflow;
  function overflowPoint() {
    if (overflow !== undefined) return overflow;
    overflow = clearPoint(gap, gap, 1, 0);
    for (const r of obstacles) {
      if (overflow) break;
      overflow = clearPoint(gap, r.bottom + gap, 1, 0);
    }
    overflow ??= null;
    return overflow;
  }
  function position(point, npc) {
    if (!blocked(point.x, point.y) && onScreen(frame, point, -radius)) return { x: point.x, y: point.y, npc };
    const x = clamp(point.x, gap, frame.width - gap), y = clamp(point.y, gap, frame.height - gap);
    let best, distance = Infinity;
    for (const [dx, dy] of directions) {
      const candidate = clearPoint(x, y, dx, dy);
      if (!candidate) continue;
      const d = (candidate.x - point.x) ** 2 + (candidate.y - point.y) ** 2;
      if (d < distance) {
        best = candidate;
        distance = d;
      }
    }
    best ||= overflowPoint();
    return best ? { x: best.x, y: best.y, npc, origin: point } : { x: point.x, y: point.y, npc };
  }
  for (const npc of npcs) {
    const point = project(frame, npc);
    if (!onScreen(frame, point, radius)) continue;
    const marker = position(point, npc);
    visible.push(marker);
    add(cells, cell(marker.y) * columns + cell(marker.x), marker);
  }
  const nearest = ({ x, y }) => {
    let best = null, distance = hitRadius ** 2;
    for (let i = cell(x - hitRadius); i <= cell(x + hitRadius); i++) {
      for (let j = cell(y - hitRadius); j <= cell(y + hitRadius); j++) {
        const list = cells.get(j * columns + i);
        if (!list) continue;
        for (const marker of list) {
          const d = (marker.x - x) ** 2 + (marker.y - y) ** 2;
          if (d < distance || (d === distance && (!best || marker.npc.id < best.npc.id))) {
            best = marker;
            distance = d;
          }
        }
      }
    }
    return best;
  };
  return { visible, nearest, obstacles };
}

export function npcsHere(visible, anchor) {
  return visible.filter(m => (m.x - anchor.x) ** 2 + (m.y - anchor.y) ** 2 <= hitRadius ** 2)
    .sort((a, b) => a.npc.id - b.npc.id);
}

export function drawNpcs(canvas, frame, visible, selected) {
  const { width, height } = frame;
  const scale = Math.min(window.devicePixelRatio || 1, 2, 4096 / Math.max(width, height));
  const w = Math.round(width * scale), h = Math.round(height * scale);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.beginPath();
  let fighting = false;
  for (const { x, y, origin, npc } of visible) {
    fighting ||= npc.combat;
    if (!origin) continue;
    ctx.moveTo(origin.x, origin.y);
    ctx.lineTo(x, y);
  }
  ctx.strokeStyle = '#711c19';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  let selectionRadius = combatRadius;
  if (fighting) {
    // Fade out from a distinct red ring behind the outlined dots. Batch
    // the entire layer so a large fight needs no per-actor blur or timer.
    ctx.beginPath();
    for (const { x, y, npc } of visible) {
      if (!npc.combat) continue;
      // Picking an idle member of a stack must not paint over a fighter.
      if (selected && (x - selected.x) ** 2 + (y - selected.y) ** 2 < radius ** 2) {
        selectionRadius = combatRadius + 4;
      }
      ctx.moveTo(x + combatRadius, y);
      ctx.arc(x, y, combatRadius, 0, 2 * Math.PI);
    }
    for (const [weight, color] of combatGlow) {
      ctx.lineWidth = weight;
      ctx.strokeStyle = color;
      ctx.stroke();
    }
  }
  ctx.beginPath();
  for (const { x, y } of visible) {
    ctx.moveTo(x + radius, y);
    ctx.arc(x, y, radius, 0, 2 * Math.PI);
  }
  ctx.strokeStyle = '#581313';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.strokeStyle = '#ffd4ab';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = '#e42930';
  ctx.fill();
  if (selected) {
    ctx.beginPath();
    ctx.arc(selected.x, selected.y, selectionRadius, 0, 2 * Math.PI);
    ctx.strokeStyle = '#50110e';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = '#ffe5a4';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

// Fit the actual bubble (including wrapped names) beside the dot. Prefer
// a clear side, then the smallest overlap with fixed map controls.
export function npcPanel(frame, anchor, height, obstacles = []) {
  const margin = 8, gap = 17;
  const width = Math.min(238, frame.width - 2 * margin);
  height = Math.min(height, frame.height - 2 * margin);
  const { x, y } = anchor;
  let best, score = Infinity;
  for (const [side, a, b] of [
    ['right', x + gap, y - height / 2], ['left', x - gap - width, y - height / 2],
    ['below', x - width / 2, y + gap], ['above', x - width / 2, y - gap - height],
  ]) {
    const left = clamp(a, margin, frame.width - width - margin);
    const top = clamp(b, margin, frame.height - height - margin);
    const dx = x - left, dy = y - top;
    const beside = side === 'left' || side === 'right';
    const attached = beside ? left === a : top === b;
    const overlap = obstacles.reduce((area, rect) =>
      area + Math.max(0, Math.min(left + width, rect.right) - Math.max(left, rect.left)) *
        Math.max(0, Math.min(top + height, rect.bottom) - Math.max(top, rect.top)), 0);
    const cost = (attached ? 0 : width * height) + overlap + Math.abs(left - a) + Math.abs(top - b);
    if (cost < score) {
      const offset = beside ? clamp(dy, 14, height - 14) : clamp(dx, 14, width - 14);
      best = { side: attached ? side : null, style: { left, top, width, '--tip': `${offset}px` } };
      score = cost;
    }
  }
  return best;
}
