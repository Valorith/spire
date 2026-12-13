// EQG expands each triangle to three vertices. Reversing the winding after
// swapping Y and Z must preserve indices on meshes above the 16-bit limit.
// glTF reserves the all-ones index for primitive restart.
export const triangleIndices = (indices) => {
  const result = indices.length > 65535 ? new Uint32Array(indices.length) : new Uint16Array(indices.length);
  for (let i = 0; i < indices.length; i += 3) {
    result[i] = indices[i];
    result[i + 1] = indices[i + 2];
    result[i + 2] = indices[i + 1];
  }
  return result;
};
