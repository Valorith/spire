import { isRoofMaterial, liquidInk } from './map-style.js';
import { isHiddenMaterialName, isHiddenSurfaceName, isPassThroughName } from '../../../viewer/helpers/zoneSurfaces.js';

// Read only the static, indexed triangle layout written by Sage's zone
// exporters. Images, external buffers and extension decoders are never loaded.
function check(condition) {
  if (!condition) {
    throw new Error('Unsupported zone geometry');
  }
}

const unsigned = n => Number.isSafeInteger(n) && n >= 0;
const matches = (a, b) => Array.isArray(a) && a.length === b.length &&
  a.every((n, i) => Number.isFinite(n) && Math.abs(n - b[i]) < 1e-6);

function glb(bytes) {
  check(bytes instanceof ArrayBuffer && bytes.byteLength >= 28 && bytes.byteLength <= 32 * 1024 * 1024);
  const header = new DataView(bytes);
  check(header.getUint32(0, true) === 0x46546c67 && header.getUint32(4, true) === 2 &&
    header.getUint32(8, true) === bytes.byteLength && header.getUint32(16, true) === 0x4e4f534a);
  const size = header.getUint32(12, true);
  const start = 28 + size, bin = bytes.byteLength - start;
  check(size <= 8 * 1024 * 1024 && size % 4 === 0 && bin > 0 && bin % 4 === 0 &&
    header.getUint32(start - 8, true) === bin && header.getUint32(start - 4, true) === 0x004e4942);
  const json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes, 20, size)));
  check([json.scenes, json.nodes, json.meshes, json.materials, json.accessors,
    json.bufferViews, json.buffers].every(Array.isArray));
  const buffer = json.buffers[0];
  check(json.asset.version === '2.0' && json.buffers.length === 1 && buffer.uri === undefined &&
    unsigned(buffer.byteLength) && bin - buffer.byteLength >= 0 && bin - buffer.byteLength <= 3);

  function accessor(id, position) {
    const a = json.accessors[id];
    check(unsigned(id) && unsigned(a.bufferView) && !a.sparse && !a.normalized && unsigned(a.count) && a.count > 0);
    const view = json.bufferViews[a.bufferView];
    const base = view.byteOffset ?? 0, offset = a.byteOffset ?? 0;
    check(view.buffer === 0 && !view.extensions && unsigned(base) && unsigned(offset) &&
      unsigned(view.byteLength) && base + view.byteLength <= buffer.byteLength);
    const Type = position ? Float32Array : { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array }[a.componentType];
    check(unsigned(a.componentType) && (position ? a.componentType === 5126 && a.type === 'VEC3' :
      Type && a.type === 'SCALAR' && view.byteStride === undefined));
    const element = Type.BYTES_PER_ELEMENT, width = position ? 12 : element;
    const step = view.byteStride ?? width;
    check(unsigned(step) && step >= width && step <= 252 && step % element === 0 &&
      base % element === 0 && offset % element === 0);
    const length = (a.count - 1) * step + width;
    check(offset + length <= view.byteLength);
    return { data: new Type(bytes, start + base + offset, length / element), stride: step / element, count: a.count };
  }
  return { json, accessor };
}

function surface(node, mesh, material) {
  const parts = [node, mesh, material];
  check(parts.every(part => part.name === undefined || (typeof part.name === 'string' && part.name.length <= 256)));
  const name = material.name || mesh.name || node.name || '';
  const hidden = parts.some(p => p.extras?.boundary || p.extras?.invisible || isHiddenSurfaceName(p.name)) ||
    isHiddenMaterialName(name);
  const shader = material.extras?.eqShader;
  // Sage WLD shader types 7 through 11 are sky, invisible and boundary.
  if (hidden || (shader >= 7 && shader <= 11) || material.pbrMetallicRoughness?.baseColorFactor?.[3] === 0) {
    return null;
  }
  const liquid = liquidInk(name);
  if (liquid) {
    return liquid;
  }
  if (material.extras?.spireWaterEffect) {
    return 'water';
  }
  if (parts.some(p => p.extras?.passThrough || isPassThroughName(p.name))) {
    // Older animated water sheets can have arbitrary bitmap names.
    const frames = material.extras?.frames;
    return Array.isArray(frames) && frames.length > 1 && !/fire|flame|torch|smoke/i.test(name) ? 'water' : null;
  }
  if (isRoofMaterial(name)) {
    return 'roof';
  }
  return name;
}

export function readTerrainGeometry(bytes) {
  const { json, accessor } = glb(bytes);
  const roots = json.scenes[json.scene ?? 0].nodes;
  check(unsigned(json.scene ?? 0) && Array.isArray(roots) && roots.length === 1 && unsigned(roots[0]));
  const root = json.nodes[roots[0]];
  check(typeof root.name === 'string' && /^zone-/i.test(root.name) && !root.matrix && !root.translation &&
    root.mesh === undefined && !root.extensions &&
    Array.isArray(root.children) && root.children.length <= 4096);

  // In S3D and EQG v3 the exporter's X mirror cancels the viewer's glTF
  // handedness conversion. Positions are (EQ Y, elevation, EQ X). EQG v4
  // tiles instead rotate -90 degrees about Y, leaving (EQ X, elevation, EQ Y).
  const tiled = !root.scale && matches(root.rotation, [0, -Math.SQRT1_2, 0, Math.SQRT1_2]);
  check(tiled || (matches(root.scale, [-1, 1, 1]) && !root.rotation));
  const x = tiled ? 0 : 2, y = 2 - x;
  const groups = [], roofs = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let vertices = 0, triangles = 0;
  for (const child of root.children) {
    const node = json.nodes[child], mesh = json.meshes[node.mesh];
    check(unsigned(child) && unsigned(node.mesh) && !node.children && node.skin === undefined && !node.matrix &&
      !node.translation && !node.rotation && !node.scale && !node.extensions &&
      Array.isArray(mesh.primitives) && mesh.primitives.length === 1);
    const p = mesh.primitives[0];
    check((p.mode ?? 4) === 4 && !p.extensions && !p.targets && unsigned(p.material));
    const name = surface(node, mesh, json.materials[p.material]);
    if (name === null) {
      continue;
    }
    const { data: points, stride, count } = accessor(p.attributes.POSITION, true);
    const { data: indices } = accessor(p.indices, false);
    vertices += count;
    triangles += indices.length / 3;
    check(vertices <= 1_000_000 && triangles <= 1_000_000 && indices.length % 3 === 0);
    for (let i = 0; i < indices.length; i++) {
      check(indices[i] < count);
    }
    for (let i = 0; i < points.length; i += stride) {
      const px = points[i + x], py = points[i + y], z = points[i + 1];
      check(Math.abs(px) < 65536 && Math.abs(py) < 65536 && Math.abs(z) < 65536);
      minX = Math.min(minX, px);
      maxX = Math.max(maxX, px);
      minY = Math.min(minY, py);
      maxY = Math.max(maxY, py);
    }
    const target = name === 'roof' ? roofs : groups;
    target.push({ name, points, stride, indices });
  }
  check(maxX > minX && maxY > minY);
  return { bounds: { minX, maxX, minY, maxY }, groups: groups.concat(roofs), x, y };
}
