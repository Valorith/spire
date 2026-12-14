let gltfTransformModulesPromise;

export const loadGltfTransformModules = async () => {
  if (!gltfTransformModulesPromise) {
    gltfTransformModulesPromise = Promise.all([
      import('@gltf-transform/core'),
      import('@gltf-transform/extensions'),
      import('@gltf-transform/functions'),
    ]).then(([core, extensions, functions]) => ({
      WebIO          : core.WebIO,
      ALL_EXTENSIONS : extensions.ALL_EXTENSIONS,
      dedup          : functions.dedup,
      prune          : functions.prune,
      textureCompress: functions.textureCompress,
    }));
  }

  return gltfTransformModulesPromise;
};

export const createGltfTransformIo = async () => {
  const { WebIO, ALL_EXTENSIONS } = await loadGltfTransformModules();
  return new WebIO().registerExtensions(ALL_EXTENSIONS);
};

// Some S3D props have zero normals on unused vertices and collapsed
// triangles. glTF requires unit normals even there. Repair the export
// buffers only, preserving the client's shading and shared geometry.
const normalizeExportNormals = (doc) => {
  const visited = new Set();
  const normal = [0, 0, 0];
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      const normals = primitive.getAttribute('NORMAL');
      if (!normals || visited.has(normals)) continue;
      visited.add(normals);
      for (let i = 0; i < normals.getCount(); i++) {
        const [x, y, z] = normals.getElement(i, normal);
        const length = Math.sqrt(x * x + y * y + z * z);
        if (Math.abs(length - 1) <= 1e-6) continue;
        normals.setElement(i, length > 0 && Number.isFinite(length)
          ? [x / length, y / length, z / length] : [0, 1, 0]);
      }
    }
  }
};

export const optimizeGlb = async (bytes, targetFormat = 'png') => {
  const io = await createGltfTransformIo();
  const { dedup, prune, textureCompress } = await loadGltfTransformModules();
  const doc = await io.readBinary(bytes);
  await doc.transform(dedup(), prune(), normalizeExportNormals, textureCompress({ targetFormat }));
  return io.writeBinary(doc);
};
