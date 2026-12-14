import BABYLON from '@bjs';

const { Color3, DynamicTexture, MeshBuilder, StandardMaterial, Texture, Vector2, Vector3 } = BABYLON;

// One repeating strip per style. The luminous center is the measured boundary,
// with the ornament and feathered light falling away on either side.
export function ringMaterial(scene, style, color, alternate = false) {
  const target = style === 'target';
  const assist = style === 'assistradius';
  const texture = new DynamicTexture(style + '-band', { width: 512, height: 128 }, scene, true,
    Texture.TRILINEAR_SAMPLINGMODE);
  const ctx = texture.getContext();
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
  // Four gold compass points, inward teeth for aggression, paired bars
  // for assistance. The silhouettes stay distinct without relying on hue.
  if (assist) {
    ctx.fillStyle = color;
    for (const x of [246, 258]) ctx.fillRect(x, 20, 8, 88);
  } else {
    ctx.beginPath();
    ctx.moveTo(256, 12);
    ctx.lineTo(308, 64);
    ctx.lineTo(256, target ? 116 : 72);
    ctx.lineTo(204, 64);
    ctx.closePath();
    ctx.fillStyle = target ? '#773908' : '#571f17';
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.translate(256, target ? 64 : 49);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = target ? '#fff2be' : '#ffcab2';
    ctx.fillRect(-13, -13, 26, 26);
    ctx.resetTransform();
  }
  if (alternate) {
    // Interleave equal ranges, leaving the center ornament on each arc.
    ctx.clearRect(0, 0, 128, 128);
    ctx.clearRect(384, 0, 128, 128);
    if (assist) texture.uOffset = 0.5;
  }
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

// A shallow ridge keeps the line visible even from a player's eye height.
// Align UVs by angle so uneven terrain never shifts the alternating arcs.
export function ringBand(name, path, radius, material, center = null) {
  const width = center ? Math.min(radius * 0.15, Math.max(0.6, Math.min(2.4, radius * 0.045))) : radius * 0.19;
  const height = Math.min(0.1, width * 0.12);
  const repeats = center ? 8 : 4;
  const uvs = [];
  const pathArray = [-1, -0.4, 0, 0.4, 1].map(offset => path.map((point, i) => {
    const scale = offset * width / radius;
    const x = point.x - (center?.x ?? 0);
    const z = point.z - (center?.z ?? 0);
    const slope = center ? 0 : point.y * scale;
    const bevel = (1 - Math.abs(offset)) * height;
    const u = i * repeats / (path.length - 1);
    uvs.push(new Vector2(u + (center ? 0 : 0.5), (1 - offset) / 2));
    return new Vector3(point.x + x * scale, point.y + slope + bevel, point.z + z * scale);
  }));
  const mesh = MeshBuilder.CreateRibbon(name, { pathArray, uvs }, material.getScene());
  mesh.material = material;
  mesh.isPickable = false;
  return mesh;
}
