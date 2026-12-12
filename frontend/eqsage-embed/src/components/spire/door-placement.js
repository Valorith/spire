const EQ_HEADING_UNITS = 512;
const DEGREES_PER_EQ_HEADING_UNIT = 360 / EQ_HEADING_UNITS;
const INVISIBLE_DOOR_OPEN_TYPES = new Set([50, 53, 54]);

const radiansToDegrees = (radians = 0) => Number(radians) * (180 / Math.PI);

export const normalizeZoneVersion = (zone) => {
  const version = Number(zone?.version ?? 0);
  return Number.isFinite(version) ? version : 0;
};

// Door models are merged with Babylon's glTF handedness conversion baked
// into the vertices. At EQ heading zero a DOOR1 leaf extends along -Z,
// and at 128 it extends along +X. Static WLD props use a different basis.
const wrapDegrees = (value) => ((value % 360) + 360) % 360;

export const eqHeadingToDegrees = (heading = 0) => {
  const value = Number(heading);
  return Number.isFinite(value) ? wrapDegrees(-value * DEGREES_PER_EQ_HEADING_UNIT) : 0;
};

export const degreesToEqHeading = (degrees = 0) => {
  const value = Number(degrees);
  return Number.isFinite(value) ? wrapDegrees(-value) / DEGREES_PER_EQ_HEADING_UNIT : 0;
};

export const toDoorPlacement = (door) => ({
  ...door,
  rotateX: 0,
  rotateY: eqHeadingToDegrees(door.heading ?? 0),
  // Like the S3D Location tilt, incline rolls around the local Z axis.
  rotateZ: Number(door.incline ?? 0) * DEGREES_PER_EQ_HEADING_UNIT,
  scale  : (door.size ?? 100) / 100,
  x      : door.pos_y ?? 0,
  y      : door.pos_z ?? 0,
  z      : door.pos_x ?? 0,
});

export const isInvisibleDoor = (door) =>
  INVISIBLE_DOOR_OPEN_TYPES.has(Number(door?.opentype));

export const getRenderableDoors = (doors = []) =>
  doors.filter((door) => !isInvisibleDoor(door));

export const toDoorPayload = (doorEntry, zone, mesh = null) => {
  const position = mesh?.position;
  const rotation = mesh?.rotation;
  const scaling = mesh?.scaling;

  return {
    ...doorEntry,
    heading: degreesToEqHeading(
      Number.isFinite(rotation?.y)
        ? radiansToDegrees(rotation.y)
        : doorEntry.rotateY ?? eqHeadingToDegrees(doorEntry.heading)
    ),
    name   : doorEntry.name,
    pos_x  : position?.z ?? doorEntry.z ?? doorEntry.pos_x ?? 0,
    pos_y  : position?.x ?? doorEntry.x ?? doorEntry.pos_y ?? 0,
    pos_z  : position?.y ?? doorEntry.y ?? doorEntry.pos_z ?? 0,
    size   : Math.max(
      1,
      Math.round((scaling?.y ?? doorEntry.scale ?? (doorEntry.size ?? 100) / 100) * 100)
    ),
    version: Number(doorEntry.version) === -1 ? -1 : normalizeZoneVersion(zone ?? doorEntry),
    zone   : zone?.short_name ?? doorEntry.zone,
  };
};

export const applyDoorPlacement = (mesh, door) => {
  const placement = toDoorPlacement(door);
  mesh.dataReference = placement;
  mesh.position.set(placement.x, placement.y, placement.z);
  mesh.rotation.set(0, placement.rotateY * (Math.PI / 180), placement.rotateZ * (Math.PI / 180));
  mesh.scaling.setAll(placement.scale);
  mesh.computeWorldMatrix(true);
};

export const stripDoorEditorFields = (doorEntry) => {
  const payload = { ...doorEntry };
  delete payload.rotateX;
  delete payload.rotateY;
  delete payload.rotateZ;
  delete payload.scale;
  delete payload.x;
  delete payload.y;
  delete payload.z;
  delete payload.dataContainerReference;
  delete payload.dataReference;
  delete payload.item;
  return payload;
};
