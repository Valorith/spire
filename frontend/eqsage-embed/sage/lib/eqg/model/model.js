/* eslint-disable */
import { vec2, vec3 } from "gl-matrix";
import { TypedArrayReader } from "../../util/typed-array-reader.js";

// MOD, TER and MDS offsets are relative to the string section. A missing
// shader can be encoded as -1 (0xffffffff). Never seek into the next record
// to resolve a missing string or to find a terminator.
export function readModelStrings(reader, length) {
  const bytes = new Uint8Array(reader.buffer, reader.getCursor(), length);
  reader.addCursor(length);
  const decoder = new TextDecoder();
  return (offset) => {
    if (offset < 0 || offset >= length) return "";
    const end = bytes.indexOf(0, offset);
    return decoder.decode(bytes.subarray(offset, end < 0 ? length : end)).trim();
  };
}

export class Weight {
  bone = 0;
  weight = 0.0;
}
export class BoneAssignment {
  count = 0;
  /**
   * @type {[Weight]}
   */
  weights = [];

  static read(reader) {
    const assignment = new BoneAssignment();
    assignment.count = reader.readUint32();
    // Both MOD and MDS reserve four slots even when only one is used.
    // Padding can contain stale bone indices, negative weights or NaNs.
    for (let slot = 0; slot < 4; slot++) {
      const bone = reader.readInt32();
      const weight = reader.readFloat32();
      if (slot < assignment.count) assignment.weights.push({ bone, weight });
    }
    return assignment;
  }
}

export class Vertex {
  /**
   * @type {vec3}
   */
  pos = null;

  /**
   * @type {vec3}
   */
  nor = null;

  /**
   * @type {vec2}
   */
  tex = null;
  col = 0;

  /**
   * @type {BoneAssignment}
   */
  boneAssignment = null;
}

export class Polygon {
  flags = 0;
  material = 0;

  /**
   * @type {[number]}
   */
  verts = [];
}

export class MaterialProperty {
  name = "";
  type = 0;
  valueI = 0;
  valueF = 0.0;
  valueS = "";
}
export class Material {
  ClassName = "Material";

  name = "";
  shader = "";
  /**
   * @type {[MaterialProperty]}
   */
  properties = [];
}

export class Geometry {
  name = "";
  /**
   * @type {[Vertex]}
   */
  verts = [];
  /**
   * @type {[Polygon]}
   */
  polys = [];
  /**
   * @type {[Material]}
   */
  mats = [];
}

export class Bone {
  name = "";
  next = 0;
  childrenCount = 0;
  childrenIndex = 0;
  x = 0.0;
  y = 0.0;
  z = 0.0;
  rotX = 0.0;
  rotY = 0.0;
  rotZ = 0.0;
  rotW = 0.0;
  scaleX = 0.0;
  scaleY = 0.0;
  scaleZ = 0.0;
  children = [];
}

export class BoneAnimationFrame {
  ms = 0;
  x = 0.0;
  y = 0.0;
  z = 0.0;
  rotX = 0.0;
  rotY = 0.0;
  rotZ = 0.0;
  rotW = 0.0;
  scaleX = 0.0;
  scaleY = 0.0;
  scaleZ = 0.0;
}

export class BoneAnimation {
  frameCount = 0;
  name = "";
  /**
   * @type {[BoneAnimationFrame]}
   */
  animationFrames = [];
}

export class Animation {
  /**
   * @type {TypedArrayReader}
   */
  reader = null;
  /**
   * @type {import('../../model/file-handle').EQFileHandle}
   */
  fileHandle;

  /**
   * @type {[BoneAnimation]}
   */
  boneAnimations = [];

  strictBoneNumbering = false;

  /**
   *
   * @param {Uint8Array} data
   * @param {import('../../model/file-handle').EQFileHandle} fileHandle
   */
  constructor(data, fileHandle, name) {
    this.reader = new TypedArrayReader(data.buffer);
    this.fileHandle = fileHandle;
    this.name = name;
    this.init();
  }

  static write() {
    const preamble = "EQGA";
  }

  init() {
    const reader = this.reader;
    const magic = reader.readString(4);
    if (magic.slice(0, 4) !== "EQGA") {
      throw new Error("Animation does not contain EQGA header", magic);
    }
    const version = reader.readUint32();
    const listLength = reader.readUint32();
    const frameCount = reader.readUint32();
    let strictBoneNumbering = 0;
    if (version > 1) {
      strictBoneNumbering = reader.readUint32();
      if (strictBoneNumbering === 1) {
        this.strictBoneNumbering = true;
      }
    }
    const listIdx = reader.getCursor();
    reader.addCursor(listLength);

    for (let i = 0; i < frameCount; i++) {
      const ba = new BoneAnimation();
      ba.frameCount = reader.readUint32();
      const boneNameIdx = reader.readUint32();
      ba.boneName = reader.readCStringFromIdx(listIdx + boneNameIdx).replaceAll(' ', '');
      for (let j = 0; j < ba.frameCount; j++) {
        const baf = new BoneAnimationFrame();
        baf.ms = reader.readUint32();
        const [x, y, z, rotX, rotY, rotZ, rotW, scaleX, scaleY, scaleZ] =
          reader.readManyFloat32(10);
        baf.x = x * -1;
        baf.y = y * -1;
        baf.z = z;
        baf.rotX = rotX * -1;
        baf.rotY = rotY * -1;
        baf.rotZ = rotZ;
        baf.rotW = rotW;
        baf.scaleX = scaleX;
        baf.scaleY = scaleY;
        baf.scaleZ = scaleZ;
        ba.animationFrames.push(baf);
      }
      this.boneAnimations.unshift(ba);
    }
  }
}


export class Lit {
  /**
   * @type {TypedArrayReader}
   */
  reader = null;
  /**
   * @type {import('../../model/file-handle').EQFileHandle}
   */
  fileHandle;

  /**
   * @type {number[][] | null}
   */
  #lights = null;

  /**
   *
   * @param {Uint8Array} data
   * @param {import('../../model/file-handle').EQFileHandle} fileHandle
   */
  constructor(data, fileHandle, name) {
    const bytes = data.byteOffset || data.byteLength !== data.buffer.byteLength
      ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
      : data.buffer;
    this.reader = new TypedArrayReader(bytes);
    this.fileHandle = fileHandle;
    this.name = name;
  }

  // Zone previews usually need only the terrain. Avoid allocating a JS
  // array per vertex for every prop in the archive until its colors are used.
  get lights() {
    if (this.#lights) return this.#lights;
    this.#lights = [];
    const reader = this.reader;
    const length = reader.buffer.byteLength;
    // A .lit file starts with either EQGP and a count, or just the count.
    // Some client archives stop before all declared vertex colors are present.
    if (length < 4) return this.#lights;
    if (reader.readString(4) !== 'EQGP') reader.setCursor(0);
    if (reader.getCursor() + 4 > length) return this.#lights;
    const count = reader.readUint32();
    const available = Math.floor((length - reader.getCursor()) / 4);
    for (let i = 0; i < Math.min(available, count); i++) {
      this.#lights.push(reader.readManyUint8(4));
    }
    return this.#lights;
  }
}

export class Model {
  /**
   * @type {TypedArrayReader}
   */
  reader = null;
  /**
   * @type {import('../../model/file-handle').EQFileHandle}
   */
  fileHandle;

  /**
   * @type {V4Header}
   */
  header = {};

  /**
   * @type {Geometry}
   */
  geometry = new Geometry();

  /**
   * @type {[Bone]}
   */
  bones = [];

  /**
   *
   * @param {Uint8Array} data
   * @param {import('../../model/file-handle').EQFileHandle} fileHandle
   */
  constructor(data, fileHandle, name) {
    this.reader = new TypedArrayReader(data.buffer);
    this.fileHandle = fileHandle;
    this.name = name;
    this.init();
  }

  static write(terrain = false) {
    const preamble = terrain ? "EQGT" : "EQGM";
  }

  init() {
    const reader = this.reader;
    const magic = reader.readString(4);
    if (magic.slice(0, 3) !== "EQG") {
      console.error(`File ${this.name} does not contain EQG header: ${magic}`)
      return;
      throw new Error("Model does not contain EQG header", magic);
    }
    let boneCount = 0;

    const [version, listLength, materialCount, vertCount, triCount] =
      reader.readManyUint32(5);
    this.header.version = version;
    if (magic[3] === "M") {
      boneCount = reader.readUint32();
    }

    const stringAt = readModelStrings(reader, listLength);

    // Materials
    for (let i = 0; i < materialCount; i++) {
      const mat = new Material();
      const [_idx, nameOffset, shaderOffset, propertyCount] =
        reader.readManyUint32(4);
      mat.name = stringAt(nameOffset);
      mat.shader = stringAt(shaderOffset);
      for (let j = 0; j < propertyCount; j++) {
        const [nameOffset, type] = reader.readManyUint32(2);
        const value = type === 0 ? reader.readFloat32() : reader.readUint32();
        const prop = new MaterialProperty();
        prop.name = stringAt(nameOffset);
        prop.type = type;
        if (prop.type === 2) {
          prop.valueS = stringAt(value);
          prop.valueF = 0;
          prop.valueI = 0;
        } else if (prop.type === 0) {
          prop.valueF = value;
          prop.valueI = 0;
        } else {
          prop.valueI = value;
          prop.valueF = 0;
        }
        mat.properties.push(prop);
      }
      this.geometry.mats.push(mat);
    }

    // Guild banner emblems use a different UV layout from the fabric.
    const useSecondUv = this.geometry.mats.some((mat) => /_2UV\.fx$/i.test(mat.shader));
    // Read straight into the final vectors. Large zones would otherwise build
    // temporary arrays and bound callbacks for every vertex and triangle.
    for (let i = 0; i < vertCount; i++) {
      const vert = new Vertex();
      vert.pos = vec3.fromValues(-reader.readFloat32(), -reader.readFloat32(), reader.readFloat32());
      vert.nor = vec3.fromValues(-reader.readFloat32(), -reader.readFloat32(), reader.readFloat32());
      if (version < 3) {
        vert.tex = vec2.fromValues(-reader.readFloat32(), -reader.readFloat32());
        vert.col = 0xffffffff;
      } else {
        vert.col = reader.readUint32();
        vert.tex = vec2.fromValues(reader.readFloat32(), reader.readFloat32());
        // The second pair is present in the record even for a single-UV shader.
        const u = reader.readFloat32();
        const v = reader.readFloat32();
        if (useSecondUv) vert.tex2 = vec2.fromValues(u, v);
      }

      this.geometry.verts.push(vert);
    }

    // Polygons
    for (let i = 0; i < triCount; i++) {
      const poly = new Polygon();
      poly.verts = [reader.readUint32(), reader.readUint32(), reader.readUint32()];
      poly.material = reader.readInt32();
      poly.flags = reader.readUint32();
      this.geometry.polys.push(poly);
    }

    // Bones
    for (let i = 0; i < boneCount; i++) {
      const bone = new Bone();
      const nameIdx = reader.readInt32();
      bone.name = stringAt(nameIdx);
      bone.next = reader.readInt32();
      bone.childrenCount = reader.readUint32();
      bone.childrenIndex = reader.readInt32();
      const [x, y, z, rotX, rotY, rotZ, rotW, scaleX, scaleY, scaleZ] = reader.readManyFloat32(10);
      bone.x = x * -1;
      bone.y = y * -1;
      bone.z = z;
      bone.rotX = rotX * -1;
      bone.rotY = rotY * -1;
      bone.rotZ = rotZ;
      bone.rotW = rotW;
      bone.scaleX = scaleX;
      bone.scaleY = scaleY;
      bone.scaleZ = scaleZ;
      this.bones.push(bone);
    }

    if (this.bones.length) {
      for (let i = 0; i < vertCount; i++) {
        this.geometry.verts[i].boneAssignment = BoneAssignment.read(reader);
      }
    }
  }
}
