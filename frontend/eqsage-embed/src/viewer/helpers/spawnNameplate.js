import BABYLON from '@bjs';

const { Color3, DynamicTexture, Mesh, MeshBuilder, StandardMaterial } = BABYLON;
const FONT_SIZE = 44;
const FONT = `700 ${FONT_SIZE}px Arial, Helvetica, sans-serif`;
const LINE_HEIGHT = 56;
const PADDING = 26;
const HEIGHT = 128;
const PLANE_HEIGHT = 0.46;
const LABEL_DISTANCE = 500;

// Keep the bottom of the billboard anchored above the idle animation.
// Only a focused actor needs a screen-sized label. Enlarging every label
// on a crowded hillside would obscure the actors behind it.
export const nameplateZoom = (plane, unitsPerPixel, availableWidth) => {
  if (!plane || plane.metadata.stack || !unitsPerPixel) return 1;
  const units = unitsPerPixel / (Math.abs(plane.parent.scaling.y) || 1);
  const readable = 14 * units / (PLANE_HEIGHT * FONT_SIZE / HEIGHT);
  const fits = availableWidth * 0.9 * units / plane.metadata.textWidth;
  return Math.min(Math.max(1, readable), fits);
};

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

// Many spawn points use the same NPC, level and chance. Share the artwork
// within a scene, but keep the transform and picking metadata per spawn.
const scenes = new WeakMap();

const drawLabel = (scene, measure, lines) => {
  const width = Math.min(2048 - 2 * PADDING,
    Math.ceil(Math.max(...lines.map((line) => measure.measureText(line).width))));
  const textureWidth = 2 ** Math.ceil(Math.log2(width + 2 * PADDING));
  const texture = new DynamicTexture('nameplate_texture', { width: textureWidth, height: HEIGHT }, scene);
  texture.hasAlpha = true;
  const ctx = texture.getContext();
  ctx.font = FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const x = textureWidth / 2;
  for (const [i, line] of lines.entries()) {
    const y = HEIGHT / 2 + (i - (lines.length - 1) / 2) * LINE_HEIGHT;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.fillText(line, x + 3, y + 3, width);
    ctx.lineWidth = 7;
    ctx.strokeStyle = '#001517';
    ctx.strokeText(line, x, y, width);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.95)';
    ctx.strokeText(line, x, y, width);
    ctx.fillStyle = '#18d9df';
    ctx.fillText(line, x, y, width);
  }
  texture.update();

  const material = new StandardMaterial('nameplate', scene);
  material.diffuseTexture = texture;
  material.emissiveTexture = texture;
  material.useAlphaFromDiffuseTexture = true;
  material.diffuseColor = Color3.White();
  material.emissiveColor = Color3.White();
  material.specularColor = Color3.Black();
  material.backFaceCulling = false;
  material.disableLighting = true;
  return {
    material, texture, users: 0,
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
  const key = JSON.stringify(textLines);
  if (!labels.has(key)) labels.set(key, drawLabel(scene, measure, textLines));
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
    nameplate: true, spawn, textLines, planeHeight: PLANE_HEIGHT, textWidth: label.textWidth,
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
