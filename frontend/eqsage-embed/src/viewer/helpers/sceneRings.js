import BABYLON from '@bjs';

const { Color3, DynamicTexture, MeshBuilder, StandardMaterial, Texture, Vector2, Vector3 } = BABYLON;

// Cut the lettering into the strip itself. The ribbon stretches along
// the circumference, so compress the glyphs horizontally before mapping.
function inscribe(ctx, label, color) {
  ctx.clearRect(154, 0, 204, 128);
  ctx.fillStyle = color;
  for (const x of [151, 361]) ctx.fillRect(x - 2, 42, 4, 44);
  ctx.save();
  ctx.translate(256, 64);
  ctx.font = 'bold 105px Arial, sans-serif';
  ctx.textAlign = 'center';
  const word = label.toUpperCase();
  const metrics = ctx.measureText(word);
  ctx.scale(-178 / metrics.width, 1);
  const y = (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 11;
  ctx.strokeStyle = '#09151dda';
  ctx.strokeText(word, 0, y);
  ctx.lineWidth = 4;
  ctx.strokeStyle = color;
  ctx.strokeText(word, 0, y);
  ctx.fillStyle = color;
  ctx.fillText(word, 0, y);
  ctx.restore();
}

// One repeating strip per style. The luminous center is the measured boundary.
export function ringMaterial(scene, style, color, alternate = false, label) {
  const target = style === 'target';
  const assist = style === 'assistradius';
  const texture = new DynamicTexture(style + '-band', { width: label ? 1024 : 512, height: 128 }, scene, true,
    Texture.TRILINEAR_SAMPLINGMODE);
  const ctx = texture.getContext();
  if (label) ctx.scale(2, 1);
  const light = ctx.createLinearGradient(0, 0, 0, 128);
  for (const [stop, alpha] of [[0, '00'], [0.32, '42'], [0.5, 'df'], [0.68, '42'], [1, '00']]) {
    light.addColorStop(stop, color + alpha);
  }
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, 512, 128);
  const stripe = (y, height, fill, inset = 0) => {
    ctx.fillStyle = fill;
    ctx.fillRect(inset, y - height / 2, 512 - inset * 2, height);
  };
  stripe(64, 30, target ? '#612e0ba8' : '#09162578');
  stripe(64, 22, color);
  stripe(64, 8, target ? '#fff5b8' : '#ffffffba');
  stripe(31, 4, color, 16);
  if (target) stripe(97, 3, '#ffdf86', 46);
  for (let x = 32; x < 512; x += 64) {
    ctx.fillStyle = target ? '#ffecab' : color;
    ctx.fillRect(x - 2, 28, 4, 11);
  }
  if (label) {
    inscribe(ctx, label, color);
  } else {
    ctx.beginPath();
    ctx.moveTo(256, 12);
    ctx.lineTo(308, 64);
    ctx.lineTo(256, 116);
    ctx.lineTo(204, 64);
    ctx.closePath();
    ctx.fillStyle = '#773908';
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.translate(256, 64);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = '#fff2be';
    ctx.fillRect(-13, -13, 26, 26);
    ctx.resetTransform();
  }
  if (alternate) {
    // Interleave equal ranges, leaving a complete word on each arc.
    ctx.clearRect(0, 0, 128, 128);
    ctx.clearRect(384, 0, 128, 128);
  }
  if (assist) texture.uOffset = 0.5;
  texture.hasAlpha = true;
  texture.wrapU = Texture.WRAP_ADDRESSMODE;
  texture.update();
  const material = new StandardMaterial(style + '-ring', scene);
  material.diffuseTexture = texture;
  material.useAlphaFromDiffuseTexture = true;
  material.emissiveColor = Color3.White();
  material.disableLighting = true;
  material.backFaceCulling = false;
  return material;
}

// Offset both sides of the measured boundary equally. A shallow ridge
// keeps the glowing line visible even from a player's eye height.
function ribbon(name, material, width, samples) {
  const height = Math.min(0.1, width * 0.12);
  const uvs = [];
  const pathArray = [-1, -0.4, 0, 0.4, 1].map(offset => samples.map(({ point, normal, u }) => {
    const bevel = (1 - Math.abs(offset)) * height;
    uvs.push(new Vector2(u, (1 - offset) / 2));
    const vertex = point.add(normal.scale(offset * width));
    vertex.y += bevel;
    return vertex;
  }));
  const mesh = MeshBuilder.CreateRibbon(name, { pathArray, uvs }, material.getScene());
  mesh.material = material;
  mesh.isPickable = false;
  return mesh;
}

const rangeWidth = radius => Math.min(radius * 0.15, Math.max(0.6, Math.min(2.4, radius * 0.045)));

// Align UVs by angle so uneven terrain never shifts the alternating arcs.
export function ringBand(name, path, radius, material, center = null) {
  const width = center ? rangeWidth(radius) : radius * 0.19;
  const repeats = center ? Math.max(3, Math.min(32, Math.round(0.36 * radius / width))) : 4;
  return ribbon(name, material, width, path.map((point, i) => ({
    point,
    normal: (center ? new Vector3(point.x - center.x, 0, point.z - center.z) : point).scale(1 / radius),
    u: i * repeats / (path.length - 1) + (center ? 0 : 0.5),
  })));
}

// The outline samples each side equally. Give each edge a whole number
// of words so no letter wraps around a corner on a long, narrow box.
export function roamBand(name, path, material) {
  const count = (path.length - 1) / 4;
  const min = path[0], max = path[count * 2];
  const dx = max.x - min.x, dz = max.z - min.z;
  const width = rangeWidth(Math.min(dx, dz) / 2);
  const repeats = [dz, dx].map(length => Math.max(1, Math.round(length / (17.5 * width))));
  // Meet at a 45° miter, tapering the offset before the first inscription.
  const side = (value, low, high) => Math.max(0, 1 - (high - value) / (2 * width)) -
    Math.max(0, 1 - (value - low) / (2 * width));
  let u = 0;
  return ribbon(name, material, width, path.map((point, i) => {
    if (i) u += repeats[Math.floor((i - 1) / count) % 2] / count;
    const normal = new Vector3(side(point.x, min.x, max.x), 0, side(point.z, min.z, max.z));
    return { point, normal, u };
  }));
}
