import { plate } from './world.js';

export const worldBounds = { minX: 0, minY: 0, maxX: plate.width, maxY: plate.height };
export const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

// Use the same transform for pixels, buttons, hit testing and the minimap.
// EQ's horizontal axes increase west and north. A world-plate coordinate
// increases right and down and never enters an EQ arrival request.
export function frameFor(size, bounds, view, world = false, limits = bounds) {
  const width = Math.max(1, Number(size?.width) || 1);
  const height = Math.max(1, Number(size?.height) || 1);
  const { minX, maxX, minY, maxY } = bounds;
  const padX = world ? 0 : Math.min(92, width * 0.13);
  const padY = world ? 0 : Math.min(94, height * 0.18);
  const fit = Math.max(1e-6, Math.min((width - 2 * padX) / Math.max(1, maxX - minX),
    (height - 2 * padY) / Math.max(1, maxY - minY)));
  const max = world ? Math.max(6, 4 / fit) : clamp(8 / fit, 8, 128);
  const zoom = clamp(view?.zoom || 1, 1, max);
  const scale = fit * zoom;
  const x = clamp(view?.x ?? (minX + maxX) / 2, limits.minX, limits.maxX);
  const y = clamp(view?.y ?? (minY + maxY) / 2, limits.minY, limits.maxY);
  return { width, height, x, y, fit, zoom, max, scale, sign: world ? 1 : -1 };
}

// A survey can end before the zone does. Keep the scale and default view
// independent of the roster, but let the index center any selected player.
export function panLimits(bounds, points) {
  const result = { ...bounds };
  for (const p of points) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      continue;
    }
    result.minX = Math.min(result.minX, p.x);
    result.minY = Math.min(result.minY, p.y);
    result.maxX = Math.max(result.maxX, p.x);
    result.maxY = Math.max(result.maxY, p.y);
  }
  return result;
}

// An overview camera can be well outside the zone, looking diagonally
// across it. Widen the dial with altitude until the far corner fits.
// Keep the camera centered and the close-up scale stable at eye level.
export function minimapFrame(p, sheet, size) {
  const dim = Math.max(1, Number(size) || 1);
  const { minX, minY, maxX, maxY } = sheet.bounds;
  const nearest = Math.hypot(p.x - clamp(p.x, minX, maxX), p.y - clamp(p.y, minY, maxY));
  const farthest = Math.hypot(Math.max(p.x - minX, maxX - p.x), Math.max(p.y - minY, maxY - p.y));
  const ground = sheet.terrain?.elevation?.(p.x, p.y) ?? sheet.safe?.z ?? p.z;
  const local = clamp(Math.max(maxX - minX, maxY - minY) * 0.2, 115, 550);
  // Start measuring the visible terrain at the map edge. Counting the
  // empty space before it as part of the view can hide most of a dungeon.
  const span = Math.max(local, 4 * (p.z - ground)) + nearest * 2.7;
  const scale = dim / Math.min(span, Math.max(local, 2 * farthest));
  return { width: dim, height: dim, x: p.x, y: p.y, scale, sign: -1, zoom: 1 };
}

export function project(frame, point) {
  const k = frame.sign * frame.scale;
  return {
    x: frame.width / 2 + (point.x - frame.x) * k,
    y: frame.height / 2 + (point.y - frame.y) * k,
  };
}

export function unproject(frame, screen) {
  const k = frame.sign * frame.scale;
  return {
    x: frame.x + (screen.x - frame.width / 2) / k,
    y: frame.y + (screen.y - frame.height / 2) / k,
  };
}

// Keep the point beneath the pointer, including a moving pinch midpoint.
export function zoomTo(frame, factor, anchor, destination = anchor) {
  const zoom = clamp(frame.zoom * factor, 1, frame.max);
  const point = unproject(frame, anchor);
  const k = frame.sign * frame.fit * zoom;
  return {
    x: point.x - (destination.x - frame.width / 2) / k,
    y: point.y - (destination.y - frame.height / 2) / k,
    zoom,
  };
}

export function nearestPin(pins, frame, screen, radius) {
  let closest = null;
  for (const pin of pins) {
    const p = pinPosition(frame, pin);
    const distance = Math.hypot(p.x - screen.x, p.y - screen.y);
    if (distance < radius) {
      closest = pin;
      radius = distance;
    }
  }
  return closest;
}

export function pinPosition(frame, pin) {
  const p = project(frame, pin);
  p.x += (pin.offset ?? 0) * 30;
  return p;
}

export function onScreen(frame, p, margin = 0) {
  return p.x >= -margin && p.x <= frame.width + margin &&
    p.y >= -margin && p.y <= frame.height + margin;
}

export function contains(bounds, { x, y }, margin = 0) {
  return x >= bounds.minX - margin && x <= bounds.maxX + margin &&
    y >= bounds.minY - margin && y <= bounds.maxY + margin;
}

export const paperMargin = b => 0.086 * Math.max(b.maxX - b.minX, b.maxY - b.minY);

// A dot can be shown at every scale. Text is placed only when it fits,
// with more important features and active players claiming space first.
export function labelSpace() {
  const boxes = [];
  return (x, y, w, h) => {
    const box = { l: x - w / 2, r: x + w / 2, t: y - h / 2, b: y + h / 2 };
    if (boxes.some(p => p.l < box.r && p.r > box.l && p.t < box.b && p.b > box.t)) {
      return false;
    }
    boxes.push(box);
    return true;
  };
}
