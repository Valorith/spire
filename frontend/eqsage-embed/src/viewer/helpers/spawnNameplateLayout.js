export const FONT_SIZE = 44;
export const HEIGHT = 64;
export const PLANE_HEIGHT = 0.46;
export const NAMEPLATE_HEAD_CLEARANCE = 0.12;
export const LABEL_DISTANCE = 160;

// Keep a readable minimum at distance. Close up, use the projected height
// from the idle pose rather than a per-frame animated bounding box.
export const nameplateZoom = (plane, unitsPerPixel, availableWidth, pixels = 19) => {
  if (!plane || !unitsPerPixel) {
    return 1;
  }
  const root = plane.parent;
  const units = unitsPerPixel / (Math.abs(root.scaling.y) || 1);
  const floor = root.metadata?.spawnGroundY ?? root.position.y;
  const modelPixels = (root.position.y - floor) / unitsPerPixel + (plane.metadata.baseY - PLANE_HEIGHT / 2) / units;
  const fontPixels = Math.min(30, pixels + Math.max(0, modelPixels - 70) / 38);
  const readable = fontPixels * units / (PLANE_HEIGHT * FONT_SIZE / HEIGHT);
  const fits = availableWidth * 0.9 * units / plane.metadata.textWidth;
  return Math.min(readable, fits);
};

export function sizeWorldNameplate(plane, view, focal, width, labels) {
  const root = plane.parent;
  const { x, z } = root.position;
  const scale = Math.abs(root.scaling.y) || 1;
  const y = root.position.y + plane.metadata.baseY * scale;
  const depth = view[2] * x + view[6] * y + view[10] * z + view[14];
  if (depth <= 0 || depth > LABEL_DISTANCE + 10 || !focal || !root.isEnabled()) {
    return;
  }
  const pixels = focal / depth;
  if (!plane.renderingGroupId) {
    const zoom = nameplateZoom(plane, 1 / pixels, width, Math.max(16, 19 - depth / 45));
    zoomNameplate(plane, zoom);
  }
  labels.push(plane);
}

// Size first, then project the actual center after both zoom and stack
// offsets have been applied. Pitch changes camera depth as well as height.
export function projectNameplate(plane, view, focal) {
  const root = plane.parent;
  const { x, z } = root.position;
  const scale = Math.abs(root.scaling.y) || 1;
  const y = root.position.y + plane.position.y * scale;
  const depth = view[2] * x + view[6] * y + view[10] * z + view[14];
  if (depth <= 0) {
    return null;
  }
  const pixels = focal / depth;
  const left = (view[0] * x + view[4] * y + view[8] * z + view[12]) * pixels;
  const top = (view[1] * x + view[5] * y + view[9] * z + view[13]) * pixels;
  const half = plane.metadata.textWidth * scale * plane.scaling.y * pixels / 2;
  const halfHeight = PLANE_HEIGHT * scale * plane.scaling.y * pixels / 2;
  return { plane, depth, left, top, half, halfHeight, units: pixels * scale };
}

const scratchLabels = [];
const scratchGrid = new Map();

export function separateNameplates(planes, view, focal, width, height) {
  const vertical = view[5];
  if (vertical < 0.45) {
    return;
  }
  const labels = scratchLabels;
  labels.length = 0;
  for (let i = 0; i < planes.length; i++) {
    const label = projectNameplate(planes[i], view, focal);
    if (label && Math.abs(label.left) <= width / 2 + label.half &&
        Math.abs(label.top) <= height / 2 + 32) {
      labels.push(label);
    }
  }
  if (labels.length < 2) {
    labels.length = 0;
    return;
  }
  labels.sort((a, b) => b.plane.renderingGroupId - a.plane.renderingGroupId || a.depth - b.depth);

  // Store only labels already placed, at their final height. A name can span
  // several columns. Pad each side by half the eight-pixel horizontal gap.
  // In a sparse view a short scan costs less than allocating cells.
  let grid = null;
  if (labels.length > 64) {
    scratchGrid.clear();
    grid = scratchGrid;
  }
  const intersects = (item, other) => Math.abs(other.left - item.left) < other.half + item.half + 8 &&
    Math.abs(other.top - item.top) < Math.max(21, item.halfHeight + other.halfHeight);
  const columns = Math.max(1, Math.ceil(width / 128));
  const column = x => Math.max(0, Math.min(columns - 1, Math.floor((x + width / 2) / 128)));
  const row = y => Math.floor(y / 48) * columns;
  const overlaps = (item, index, first, last) => {
    if (!grid) {
      for (let i = 0; i < index; i++) {
        if (intersects(item, labels[i])) {
          return true;
        }
      }
      return false;
    }
    const center = row(item.top);
    for (let base = center - columns; base <= center + columns; base += columns) {
      for (let x = first; x <= last; x++) {
        const cell = grid.get(base + x);
        if (!cell) {
          continue;
        }
        for (let k = 0; k < cell.length; k++) {
          if (intersects(item, cell[k])) {
            return true;
          }
        }
      }
    }
    return false;
  };
  for (let index = 0; index < labels.length; index++) {
    const item = labels[index];
    const first = grid && column(item.left - item.half - 4);
    const last = grid && column(item.left + item.half + 4);
    if (!item.plane.renderingGroupId && !item.plane.metadata.stack) {
      // Keep a name close to its actor even if both free rows are occupied.
      let totalShift = 0;
      for (let step = 0; step < 2 && overlaps(item, index, first, last); step++) {
        const shift = Math.max(24, item.halfHeight * 2 + 2);
        item.top += shift;
        totalShift += shift;
      }
      if (totalShift > 0) {
        item.plane.position.y += totalShift / (vertical * item.units);
      }
    }
    if (!grid) {
      continue;
    }
    const base = row(item.top);
    for (let x = first; x <= last; x++) {
      const key = base + x;
      const cell = grid.get(key);
      if (cell) {
        cell.push(item);
      } else {
        grid.set(key, [item]);
      }
    }
  }
  labels.length = 0;
  if (grid) {
    grid.clear();
  }
}

export const zoomNameplate = (plane, zoom = 1) => {
  if (!plane || plane.isDisposed()) {
    return;
  }
  const { baseY, stackOffset = 0 } = plane.metadata;
  if (!(Math.abs(plane.scaling.y - zoom) <= 1e-4)) {
    plane.scaling.setAll(zoom);
  }
  const targetY = baseY + stackOffset + PLANE_HEIGHT * (zoom - 1) / 2;
  if (!(Math.abs(plane.position.y - targetY) <= 1e-4)) {
    plane.position.y = targetY;
  }
};

// A ship's framing distance can exceed the regular label cutoff. A spawn
// beneath an arch can also have the label itself inside the terrain.
export const focusNameplate = (plane, zoom) => {
  if (!plane || plane.isDisposed()) {
    return;
  }
  const focused = zoom !== undefined;
  if (focused && !plane.renderingGroupId) {
    plane.removeLODLevel(null);
  }
  if (!focused && plane.renderingGroupId) {
    plane.addLODLevel(LABEL_DISTANCE, null);
  }
  plane.renderingGroupId = focused ? 1 : 0;
  zoomNameplate(plane, zoom);
};
