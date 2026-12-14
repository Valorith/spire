export const FONT_SIZE = 44;
export const HEIGHT = 64;
export const PLANE_HEIGHT = 0.46;
export const LABEL_DISTANCE = 160;

// Keep the bottom of the billboard anchored above the idle animation.
// Use CSS pixels so small races, distant NPCs and high-DPI displays get
// the same readable lettering, without changing actor transforms.
export const nameplateZoom = (plane, unitsPerPixel, availableWidth, pixels = 19) => {
  if (!plane || !unitsPerPixel) {
    return 1;
  }
  const units = unitsPerPixel / (Math.abs(plane.parent.scaling.y) || 1);
  const readable = pixels * units / (PLANE_HEIGHT * FONT_SIZE / HEIGHT);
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
    const zoom = nameplateZoom(plane, 1 / pixels, width, Math.max(15, 19 - depth / 35));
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
  return { plane, depth, left, top, half, units: pixels * scale };
}

export function separateNameplates(planes, view, focal, width, height) {
  const vertical = view[5];
  if (vertical < 0.45) {
    return;
  }
  const labels = [];
  for (const plane of planes) {
    const label = projectNameplate(plane, view, focal);
    if (label && Math.abs(label.left) <= width / 2 + label.half &&
        Math.abs(label.top) <= height / 2 + 32) {
      labels.push(label);
    }
  }
  labels.sort((a, b) => b.plane.renderingGroupId - a.plane.renderingGroupId || a.depth - b.depth);
  for (const [index, item] of labels.entries()) {
    if (item.plane.renderingGroupId || item.plane.metadata.stack) {
      continue;
    }
    // Let the nearer name keep its place. Limit the shift so the name
    // stays visually connected to its actor, even in a crowd.
    for (let row = 0; row < 2; row++) {
      const overlap = labels.some((other, j) => j < index &&
        Math.abs(other.left - item.left) < other.half + item.half + 8 &&
        Math.abs(other.top - item.top) < 21);
      if (!overlap) {
        break;
      }
      item.top += 24;
      item.plane.position.y += 24 / (vertical * item.units);
    }
  }
}

export const zoomNameplate = (plane, zoom = 1) => {
  if (!plane || plane.isDisposed()) {
    return;
  }
  const { baseY, stackOffset = 0 } = plane.metadata;
  plane.scaling.setAll(zoom);
  plane.position.y = baseY + stackOffset + PLANE_HEIGHT * (zoom - 1) / 2;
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
