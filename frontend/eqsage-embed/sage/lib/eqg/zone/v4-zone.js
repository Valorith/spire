/* eslint-disable */
import { vec3 } from 'gl-matrix';
import { TypedArrayReader } from '../../util/typed-array-reader';
import { heightWithinQuad } from '../common/util';
import { Placeable, PlaceableGroup, Region, Terrain, TerrainTile } from '../common/models';
import { Tog } from '../tog/tog';

/**
 * @typedef V4Header
 * @property {number} coverMapInputSize
 * @property {number} layeringMapInputSize
 * @property {number} minLat
 * @property {number} maxLat
 * @property {number} minLng
 * @property {number} maxLng
 * @property {number} quadsPerTile
 * @property {number} unitsPerVert
 * @property {number} version
 * @property {[number]} minExtents
 * @property {[number]} maxExtents
 */

// Locations can be negative or outside the tile. Wrap each axis before
// sampling the height field, including the row of shared edge vertices.
function tileHeight(tile, x, y, units, quads) {
  const size = units * quads;
  const local = n => ((n % size) + size) % size;
  const u = local(y);
  const v = local(x);
  const row = Math.floor(u / units);
  const col = Math.floor(v / units);
  const index = row * (quads + 1) + col;
  const vertex = (i, j) => vec3.fromValues(
    (row + i) * units, (col + j) * units, tile.floats[index + i * (quads + 1) + j]
  );
  return heightWithinQuad(vertex(0, 0), vertex(1, 0), vertex(1, 1), vertex(0, 1), u, v);
}

export class ZoneV4 {
  version = 4;
  name = '';
  /**
   * @type {TypedArrayReader}
   */
  reader = null;
  /**
   * @type {import('../../model/file-handle').EQFileHandle}
   */
  fileHandle;

  /**
   * EQTZP already identifies tiled terrain. Early zones such as Arcstone
   * and the Ro deserts omit the optional VERSION line.
   * @type {V4Header}
   */
  header = { version: this.version };

  /**
   * @type {Object.<string, Uint8array>}
   */
  files = {};

  terrain = new Terrain();

  /**
   * @type {[Region]}
   */
  regions = [];

  /**
   *
   * @param {Uint8Array} data
   * @param {import('../../model/file-handle').EQFileHandle} fileHandle
   * @param {string} name
   * @param {Object.<string, Uint8Array>} files
   */
  constructor(data, fileHandle, name, files) {
    this.reader = new TypedArrayReader(data.buffer);
    this.fileHandle = fileHandle;
    this.files = files;
    this.name = name;
    this.load();
  }

  load() {
    const header = this.reader
      .readString(this.reader.buffer.byteLength)
      .split(/\*/)
      .map((a) => a.trim());
    for (const line of header) {
      const [attr, ...rest] = line.split(' ');
      switch (attr) {
        case 'EQTZP':
          break;
        case 'NAME':
          this.header.name = rest[0];
          break;
        case 'MINLNG':
          this.header.minLng = +rest[0];
          break;
        case 'MAXLNG':
          this.header.maxLng = +rest[0];
          break;
        case 'MINLAT':
          this.header.minLat = +rest[0];
          break;
        case 'MAXLAT':
          this.header.maxLat = +rest[0];
          break;
        case 'MIN_EXTENTS':
          this.header.minExtents = rest.map((a) => +a);
          break;
        case 'MAX_EXTENTS':
          this.header.maxExtents = rest.map((a) => +a);
          break;
        case 'UNITSPERVERT':
          this.header.unitsPerVert = +rest[0];
          break;
        case 'QUADSPERTILE':
          this.header.quadsPerTile = +rest[0];
          break;
        case 'COVERMAPINPUTSIZE':
          this.header.coverMapInputSize = +rest[0];
          break;
        case 'LAYERINGMAPINPUTSIZE':
          this.header.layeringMapInputSize = +rest[0];
          break;
        case 'VERSION':
          this.header.version = +rest[0];
          break;
        default:
          console.warn(`Unknown attribute in EQG header v4 ${attr}`);
          break;
      }
    }
  }
}

export class ZoneData {
  /**
   * @type {Zone}
   */
  zone = null;
  /**
   *
   * @param {Uint8Array} data
   * @param {import('../../model/file-handle').EQFileHandle} fileHandle
   * @param {Zone} zone
   */
  constructor(data, fileHandle, name, zone) {
    this.reader = new TypedArrayReader(data.buffer);
    this.fileHandle = fileHandle;
    this.name = name;
    this.zone = zone;
    this.load();
  }

  load() {
    const reader = this.reader;
    const [unk000, unk004, unk008] = reader.readManyUint32(3);
    const baseTileTexture = reader.readCString();
    const tileCount = reader.readUint32();
    const { unitsPerVert, quadsPerTile, minLat, minLng } = this.zone.header;

    const zoneMinX = minLat * quadsPerTile * unitsPerVert;
    const zoneMinY = minLng * quadsPerTile * unitsPerVert;
    const quadCount = quadsPerTile * quadsPerTile;
    const vertCount = (quadsPerTile + 1) * (quadsPerTile + 1);

    for (let i = 0; i < tileCount; i++) {
      const tile = new TerrainTile();
      const [tileLng, tileLat, _tileUnk] = reader.readManyUint32(3);
      const tileStartY =
        zoneMinY + (tileLng - 100000 - minLng) * unitsPerVert * quadsPerTile;
      const tileStartX =
        zoneMinX + (tileLat - 100000 - minLat) * unitsPerVert * quadsPerTile;
      let allFloatsSame = true;

      const currentAvg = 0;
      tile.floats = reader.readManyFloat32(vertCount);
      if (tile.floats.length) {
        const lastKnownFloat = tile.floats[0];
        for (const f of tile.floats) {
          if (f !== lastKnownFloat) {
            allFloatsSame = false;
            break;
          }
        }
      }
      
      tile.colors = reader.readManyUint32(vertCount);
      tile.colors2 = reader.readManyUint32(vertCount);
      tile.flags = reader.readManyUint8(quadCount);
      tile.allFloatsSame = allFloatsSame;
      tile.baseWaterLevel = reader.readFloat32();
      tile.x = tileStartX;
      tile.y = tileStartY;
      tile.waterIndex = reader.readInt32();
      if (tile.waterIndex > 0) {
        if (reader.readUint8()) tile.waterBounds = reader.readManyFloat32(4);
        reader.readFloat32();
      }

      const layerCount = reader.readUint32();
      tile.layerCount = layerCount;
      tile.baseMaterial = reader.readCString();
      for (let layer = 1; layer < layerCount; layer++) {
        const material = reader.readCString();
        const size = reader.readUint32();
        const mask = new Uint8Array(reader.buffer, reader.getCursor(), size * size);
        reader.addCursor(mask.length);
        tile.overlays.push({ material, size, mask });
      }

      const singlePlaceableCount = reader.readUint32();
      for (let i = 0; i < singlePlaceableCount; i++) {
        const modelName = reader.readCString().toLowerCase();
        const s = reader.readCString();

        const [longitude, latitude] = reader.readManyUint32(2);
        const [x, y, z] = reader.readManyFloat32(3);
        const [rotX, rotY, rotZ] = reader.readManyFloat32(3);
        const [scaleX, scaleY, scaleZ] = reader.readManyFloat32(3);

        const unk1 = reader.readUint8();
        if (unk000 & 2) {
          const unk = reader.readUint32();
        }
        const p = new Placeable();
        p.modelName = modelName;
        p.modelFile = modelName;
        p.x = 0;
        p.y = 0;
        p.z = 0;
        p.rotateX = rotX;
        p.rotateY = rotY;
        p.rotateZ = rotZ;
        p.scaleX = scaleX;
        p.scaleY = scaleY;
        p.scaleZ = scaleZ;

        const pg = new PlaceableGroup();
        pg.x = x;
        pg.y = y;
        pg.z = z;

        pg.tileX = tileStartY;
        pg.tileY = tileStartX;
        pg.tileZ = tileHeight(tile, x, y, unitsPerVert, quadsPerTile);

        pg.placeables.push(p);
        this.zone.terrain.placeableGroups.push(pg);
      }

      const areasCount = reader.readUint32();
      for (let i = 0; i < areasCount; i++) {
        const s = reader.readCString();
        const type = reader.readInt32();
        const s2 = reader.readCString();

        const [longitude, latitude] = reader.readManyUint32(2);

        const [
          x,
          y,
          z,
          rotX,
          rotY,
          rotZ,
          scaleX,
          scaleY,
          scaleZ,
          sizeX,
          sizeY,
          sizeZ,
        ] = reader.readManyFloat32(12);

        const region = new Region();
        region.name = s;
        region.altName = s2;
        region.x = x + tileStartY;
        region.y = y + tileStartX;
        region.z = z + tileHeight(tile, x, y, unitsPerVert, quadsPerTile);
        region.rotateX = rotX;
        region.rotateY = rotY;
        region.rotateZ = rotZ;
        region.scaleX = scaleX;
        region.scaleY = scaleY;
        region.scaleZ = scaleZ;
        region.extX = sizeX / 2;
        region.extY = sizeY / 2;
        region.extZ = sizeZ / 2;
        region.flags = [type, 0];
        this.zone.terrain.regions.push(region);
      }

      const lightFxCount = reader.readUint32();
      for (let i = 0; i < lightFxCount; i++) {
        const s = reader.readCString();
        const s2 = reader.readCString();
        const unk = reader.readUint8();
        const [longitude, latitude] = reader.readManyUint32(2);

        const [x, y, z, rotX, rotY, rotZ, scaleX, scaleY, scaleZ, unk1] =
          reader.readManyFloat32(10);

        
      }

      const togRefCount = reader.readUint32();
      for (let j = 0; j < togRefCount; j++) {
        const togName = reader.readCString();
        const [longitude, latitude] = reader.readManyUint32(2);

        const [x, y, z, rotX, rotY, rotZ, scaleX, scaleY, scaleZ, zAdjust] =
            reader.readManyFloat32(10);

        // A group often shares its prefix with a MOD, LIT or texture.
        // Only the TOG contains the group's local placements.
        const file = togName.toLowerCase().replace(/\.tog$/, '') + '.tog';
        const togBuffer = this.zone.files[file];
        if (!togBuffer) {
          console.warn('Associated tog not found', togName);
          continue;
        }

        const pg = new PlaceableGroup();
        pg.fromTog = true;
        pg.x = x;
        pg.y = y;
        pg.z = z + scaleZ * zAdjust;
        pg.rotateX = rotX;
        pg.rotateY = rotY;
        pg.rotateZ = rotZ;
        pg.scaleX = scaleX;
        pg.scaleY = scaleY;
        pg.scaleZ = scaleZ;
        pg.tileX = tileStartY;
        pg.tileY = tileStartX;
        pg.tileZ = 0;

        const tog = new Tog(togBuffer, pg);
        this.zone.terrain.placeableGroups.push(tog.pg);
      }

      this.zone.terrain.tiles.push(tile);
    }
  }
}
