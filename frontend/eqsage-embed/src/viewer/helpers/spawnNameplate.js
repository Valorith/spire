import BABYLON from '@bjs';

import { configureNewMaterial } from '../util/new-material';
import { spawnPreviewEntry } from './spawnPlacement';
import { FONT_SIZE, HEIGHT, PLANE_HEIGHT, LABEL_DISTANCE } from './spawnNameplateLayout';
export { focusNameplate, nameplateZoom, sizeWorldNameplate, separateNameplates, zoomNameplate } from './spawnNameplateLayout';

const { Color3, DynamicTexture, Mesh, MeshBuilder, StandardMaterial } = BABYLON;
const FONT = `bold ${FONT_SIZE}px "Arial", sans-serif`;
const PADDING = 26;

// Many spawn points use the same NPC. Share the artwork
// within a scene, but keep the transform and picking metadata per spawn.
const scenes = new WeakMap();
const hiddenIcons = new WeakSet();

export function showGroupIcons(scene, visible) {
  if (visible) {
    hiddenIcons.delete(scene);
  } else {
    hiddenIcons.add(scene);
  }
  for (const label of scenes.get(scene)?.labels.values() ?? []) {
    label.icon?.(visible);
  }
}

function drawCoin(ctx, x, y) {
  ctx.beginPath();
  ctx.arc(x, y, 29, 0, 2 * Math.PI);
  ctx.fillStyle = '#07111b';
  ctx.fill();
  ctx.strokeStyle = '#ffda83';
  ctx.lineWidth = 3.5;
  ctx.stroke();
}

const drawLabel = (scene, measure, line, group, level) => {
  const padding = group || level != null ? 76 : PADDING;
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
  const levelX = Math.round(x + width / 2 + 42);
  const drawLevel = value => {
    ctx.clearRect(levelX - 32, 0, 64, HEIGHT);
    drawCoin(ctx, levelX, y);
    ctx.font = `bold ${value >= 100 ? 38 : 42}px Arial, sans-serif`;
    ctx.fillStyle = '#fff9e3';
    const digits = String(value);
    const metrics = ctx.measureText(digits);
    ctx.fillText(digits, levelX, y + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2, 46);
  };
  if (level != null) drawLevel(level);
  const iconX = Math.round(x - width / 2 - 42);
  const icon = group ? (visible) => {
    ctx.clearRect(iconX - 32, 0, 64, HEIGHT);
    if (visible) {
      drawCoin(ctx, iconX, y);
      ctx.beginPath();
      ctx.moveTo(iconX - 11, y - 4);
      ctx.lineTo(iconX, y + 7);
      ctx.lineTo(iconX + 11, y - 4);
      ctx.lineWidth = 6;
      ctx.stroke();
    }
    texture.update();
  } : null;
  if (icon) {
    icon(!hiddenIcons.has(scene));
  } else {
    texture.update();
  }

  const material = configureNewMaterial(scene, () => {
    const label = new StandardMaterial('nameplate', scene);
    label.diffuseTexture = texture;
    label.emissiveTexture = texture;
    label.useAlphaFromDiffuseTexture = true;
    label.diffuseColor = Color3.White();
    label.emissiveColor = Color3.White();
    label.specularColor = Color3.Black();
    label.backFaceCulling = false;
    label.disableLighting = true;
    label.fogEnabled = false;
    label.freeze();
    return label;
  });
  return {
    material, texture, users: 0, icon, drawLevel,
    groupU    : group ? iconX / textureWidth : null,
    levelU    : level != null ? levelX / textureWidth : null,
    planeWidth: PLANE_HEIGHT * textureWidth / HEIGHT,
    nameWidth : PLANE_HEIGHT * (width + PADDING) / HEIGHT,
    textWidth : PLANE_HEIGHT * (width + 2 * padding) / HEIGHT,
  };
};

export function cleanNameplateName(name) {
  return `${name ?? ''}`
    .replace(/^#+/, '')
    .replace(/_/g, ' ')
    .replace(/\d+$/, '')
    .trim();
}

export const createSpawnNameplate = (root, spawn, textLines, live = null) => {
  const scene = root.getScene();
  if (!scenes.has(scene)) {
    const measure = document.createElement('canvas').getContext('2d');
    measure.font = FONT;
    scenes.set(scene, { measure, labels: new Map() });
  }
  const { measure, labels } = scenes.get(scene);
  const group = spawn.spawnentries?.filter(entry => entry?.npc_type).length > 1;
  const value = live ? live.level : spawnPreviewEntry(spawn.spawnentries, spawn.npcTypeId)?.npc_type?.level;
  const level = Number.isInteger(value) ? value : null;
  const key = JSON.stringify([textLines, group, level]);
  if (!labels.has(key)) {
    labels.set(key, drawLabel(scene, measure, textLines[0], group, level));
  }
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
    // Live labels share the artwork but must never be picked as editable spawns.
    nameplate: true, spawn: live ? null : spawn, textLines, level, planeHeight: PLANE_HEIGHT,
    textWidth: label.textWidth, nameWidth: label.nameWidth, groupU: label.groupU, levelU: label.levelU,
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

// Isolate an unsaved level from other spawns sharing the same artwork.
// Reuse one canvas for the entire slider gesture.
export function previewNameplateLevel(plane) {
  if (!plane || plane.isDisposed() || plane.metadata.level == null) return;
  const { level, textLines, groupU } = plane.metadata;
  const scene = plane.getScene();
  const original = plane.material;
  const preview = drawLabel(scene, scenes.get(scene).measure, textLines[0], groupU != null, level);
  plane.material = preview.material;
  return {
    update(value) {
      if (plane.isDisposed()) return;
      plane.metadata.level = value;
      preview.drawLevel(value);
      preview.texture.update();
    },
    dispose() {
      if (!plane.isDisposed()) {
        plane.material = original;
        plane.metadata.level = level;
      }
      preview.texture.dispose();
      preview.material.dispose();
    },
  };
}
