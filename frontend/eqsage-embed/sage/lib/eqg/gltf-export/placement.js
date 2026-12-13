import { mat3, quat, vec3 } from 'gl-matrix';

const radians = Math.PI / 180;
// Keep double precision through the Euler conversion. Float32 quaternions
// lose several degrees of heading for props placed almost vertically.
const identity = () => [0, 0, 0, 1];

// Convert a server placement to the Y-up Euler angles stored by Sage.
// The MOD reader has already negated both horizontal vertex coordinates.
function editorRotation(rotation) {
  const [x, y, z, w] = quat.rotateZ([], rotation, Math.PI);
  const matrix = mat3.fromQuat([], [-x, -z, -y, w]);
  const horizontal = Math.hypot(matrix[6], matrix[8]);
  const vertical = horizontal < 1e-10;
  const yaw = vertical ? Math.atan2(-matrix[2], matrix[0]) : Math.atan2(matrix[6], matrix[8]);
  return {
    rotateX: Math.atan2(-matrix[7], horizontal) / radians,
    rotateY: yaw / radians,
    rotateZ: vertical ? 0 : Math.atan2(matrix[1], matrix[4]) / radians,
  };
}

export function eqgPlacement(p, group) {
  const rotation = identity();
  if (!group) {
    // The three rotation fields in a binary ZON are in Z, Y, X order.
    quat.rotateZ(rotation, rotation, p.rotateX * radians);
    quat.rotateY(rotation, rotation, p.rotateY * radians);
    quat.rotateX(rotation, rotation, p.rotateZ * radians);
    return { x: p.x, y: p.z, z: p.y, scale: p.scaleY, ...editorRotation(rotation) };
  }

  // EQEmu's grouped map format applies the group tilt, then the local
  // rotation around its pivot, then the group's heading and tile offset.
  const heading = quat.rotateZ([], identity(), group.rotateZ * radians);
  const tilt = quat.rotateX([], identity(), group.rotateX * radians);
  const offset = [p.x, p.y, p.z];
  const pivot = vec3.transformQuat([], offset, tilt);
  const pitch = quat.rotateY([], identity(), group.rotateY * radians);
  quat.multiply(tilt, pitch, tilt);
  quat.rotateZ(rotation, rotation, p.rotateZ * radians);
  quat.rotateY(rotation, rotation, -p.rotateY * radians);
  quat.rotateX(rotation, rotation, p.rotateX * radians);

  vec3.transformQuat(offset, offset, tilt);
  vec3.sub(offset, offset, pivot);
  vec3.transformQuat(offset, offset, rotation);
  vec3.add(offset, offset, pivot);
  vec3.transformQuat(offset, offset, heading);
  quat.multiply(rotation, rotation, tilt);
  quat.multiply(rotation, heading, rotation);
  return {
    x: group.tileX + group.x + offset[0] * group.scaleX,
    y: group.tileZ + group.z + offset[2] * group.scaleZ,
    z: group.tileY + group.y + offset[1] * group.scaleY,
    scale: p.scaleY * group.scaleY,
    ...editorRotation(rotation),
  };
}
