import BABYLON from '@bjs';

const { Color3, DynamicTexture, Mesh, MeshBuilder, StandardMaterial } = BABYLON;
const FONT_SIZE = 44;
const FONT = `bold ${FONT_SIZE}px "Arial", sans-serif`;
const PADDING = 26;
const HEIGHT = 64;
const PLANE_HEIGHT = 0.46;
const LABEL_DISTANCE = 160;

// Keep the bottom of the billboard anchored above the idle animation.
// Use CSS pixels so small races, distant NPCs and high-DPI displays get
// the same readable lettering, without changing actor transforms.
export const nameplateZoom = (plane, unitsPerPixel, availableWidth, pixels = 19) => {
  if (!plane || !unitsPerPixel) return 1;
  const units = unitsPerPixel / (Math.abs(plane.parent.scaling.y) || 1);
  const readable = pixels * units / (PLANE_HEIGHT * FONT_SIZE / HEIGHT);
  const fits = availableWidth * 0.9 * units / plane.metadata.textWidth;
  return Math.min(readable, fits);
};

export function sizeWorldNameplate(plane, view, focal, width, height, labels) {
  const root = plane.parent;
  const { x, z } = root.position;
  const scale = Math.abs(root.scaling.y) || 1;
  const y = root.position.y + plane.metadata.baseY * scale;
  const depth = view[2] * x + view[6] * y + view[10] * z + view[14];
  if (depth <= 0 || depth > LABEL_DISTANCE + 10 || !focal || !root.isEnabled()) return;
  const pixels = focal / depth;
  if (!plane.renderingGroupId) {
    const zoom = nameplateZoom(plane, 1 / pixels, width, Math.max(15, 19 - depth / 35));
    zoomNameplate(plane, zoom);
  }
  // Work in CSS pixels relative to the center of the canvas. Keep the
  // existing day/night stacks together at their shared world location.
  const left = (view[0] * x + view[4] * y + view[8] * z + view[12]) * pixels;
  const top = (view[1] * x + view[5] * y + view[9] * z + view[13]) * pixels;
  const half = plane.metadata.textWidth * scale * plane.scaling.y * pixels / 2;
  if (Math.abs(left) > width / 2 + half || Math.abs(top) > height / 2 + 32) return;
  labels.push({ plane, depth, left, top, half, units: pixels * scale });
}

export function separateNameplates(labels, vertical) {
  if (vertical < 0.45) return;
  labels.sort((a, b) => b.plane.renderingGroupId - a.plane.renderingGroupId || a.depth - b.depth);
  for (const [index, item] of labels.entries()) {
    if (item.plane.renderingGroupId || item.plane.metadata.stack) continue;
    // Let the nearer name keep its place. Limit the shift so the name
    // stays visually connected to its actor, even in a crowd.
    for (let row = 0; row < 2; row++) {
      const overlap = labels.some((other, j) => j < index &&
        Math.abs(other.left - item.left) < other.half + item.half + 8 &&
        Math.abs(other.top - item.top) < 21);
      if (!overlap) break;
      item.top += 24;
      item.plane.position.y += 24 / (vertical * item.units);
    }
  }
}

export const zoomNameplate = (plane, zoom = 1) => {
  if (!plane || plane.isDisposed()) return;
  const { baseY, stackOffset = 0 } = plane.metadata;
  plane.scaling.setAll(zoom);
  plane.position.y = baseY + stackOffset + PLANE_HEIGHT * (zoom - 1) / 2;
};

// A ship's framing distance can exceed the regular label cutoff. A spawn
// beneath an arch can also have the label itself inside the terrain.
export const focusNameplate = (plane, zoom) => {
  if (!plane || plane.isDisposed()) return;
  const focused = zoom !== undefined;
  if (focused && !plane.renderingGroupId) plane.removeLODLevel(null);
  if (!focused && plane.renderingGroupId) plane.addLODLevel(LABEL_DISTANCE, null);
  plane.renderingGroupId = focused ? 1 : 0;
  zoomNameplate(plane, zoom);
};

// Many spawn points use the same NPC. Share the artwork
// within a scene, but keep the transform and picking metadata per spawn.
const scenes = new WeakMap();

export function showGroupIcons(scene, visible) {
  for (const label of scenes.get(scene)?.labels.values() ?? []) label.icon?.(visible);
}

const drawLabel = (scene, measure, line, group) => {
  const padding = group ? 72 : PADDING;
  const width = Math.min(2048 - 2 * padding, Math.ceil(measure.measureText(line).width));
  const textureWidth = 2 ** Math.ceil(Math.log2(width + 2 * padding));
  const texture = new DynamicTexture('nameplate_texture', { width: textureWidth, height: HEIGHT }, scene, false);
  texture.hasAlpha = true;
  const ctx = texture.getContext();
  ctx.font = FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const x = textureWidth / 2;
  const y = HEIGHT / 2;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
  ctx.fillText(line, x + 3, y + 3, width);
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#000';
  ctx.strokeText(line, x, y, width);
  ctx.fillStyle = '#45ffff';
  ctx.fillText(line, x, y, width);
  const iconX = Math.round(x - width / 2 - 38);
  const icon = group ? (visible) => {
    ctx.clearRect(iconX - 32, 0, 64, HEIGHT);
    if (visible) {
      ctx.beginPath();
      ctx.arc(iconX, y, 25, 0, 2 * Math.PI);
      ctx.fillStyle = '#0d1925';
      ctx.fill();
      ctx.strokeStyle = '#ffda83';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(iconX - 11, y - 4);
      ctx.lineTo(iconX, y + 7);
      ctx.lineTo(iconX + 11, y - 4);
      ctx.lineWidth = 6;
      ctx.stroke();
    }
    texture.update();
  } : null;
  if (icon) icon(true);
  else texture.update();

  const material = new StandardMaterial('nameplate', scene);
  material.diffuseTexture = texture;
  material.emissiveTexture = texture;
  material.useAlphaFromDiffuseTexture = true;
  material.diffuseColor = Color3.White();
  material.emissiveColor = Color3.White();
  material.specularColor = Color3.Black();
  material.backFaceCulling = false;
  material.disableLighting = true;
  material.fogEnabled = false;
  return {
    material, texture, users: 0, icon,
    groupU: group ? iconX / textureWidth : null,
    planeWidth: PLANE_HEIGHT * textureWidth / HEIGHT,
    textWidth: PLANE_HEIGHT * (width + PADDING) / HEIGHT,
  };
};

export const createSpawnNameplate = (root, spawn, textLines) => {
  const scene = root.getScene();
  if (!scenes.has(scene)) {
    const measure = document.createElement('canvas').getContext('2d');
    measure.font = FONT;
    scenes.set(scene, { measure, labels: new Map() });
  }
  const { measure, labels } = scenes.get(scene);
  const group = spawn.spawnentries?.filter(entry => entry?.npc_type).length > 1;
  const key = JSON.stringify([textLines, group]);
  if (!labels.has(key)) labels.set(key, drawLabel(scene, measure, textLines[0], group));
  const label = labels.get(key);

  const plane = MeshBuilder.CreatePlane('textPlane', {
    width: label.planeWidth, height: PLANE_HEIGHT,
  }, scene);
  plane.addLODLevel(LABEL_DISTANCE, null);
  plane.isPickable = false;
  plane.billboardMode = Mesh.BILLBOARDMODE_ALL;
  plane.parent = root;
  plane.material = label.material;
  plane.metadata = {
    nameplate: true, spawn, textLines, planeHeight: PLANE_HEIGHT, textWidth: label.textWidth, groupU: label.groupU,
  };

  label.users++;
  plane.onDisposeObservable.addOnce(() => {
    if (--label.users === 0) {
      labels.delete(key);
      label.texture.dispose();
      label.material.dispose();
    }
  });
  return plane;
};
