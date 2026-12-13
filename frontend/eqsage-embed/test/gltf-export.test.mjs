import assert from 'node:assert/strict';
import test from 'node:test';
import { Document } from '@gltf-transform/core';
import { createGltfTransformIo, optimizeGlb } from '../src/util/gltf-transform.js';

test('GLB export repairs invalid prop normals without changing positions or valid normals', async () => {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const vec3 = (values) => doc.createAccessor().setType('VEC3')
    .setArray(new Float32Array(values)).setBuffer(buffer);
  const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0];
  const normals = [0, 0, 0, 0, -3, 0, 0.6, 0, -0.8];
  const mesh = doc.createMesh().addPrimitive(doc.createPrimitive()
    .setAttribute('POSITION', vec3(positions)).setAttribute('NORMAL', vec3(normals)));
  doc.createScene().addChild(doc.createNode().setMesh(mesh));
  const io = await createGltfTransformIo();
  const source = await io.writeBinary(doc);
  const exported = await io.readBinary(await optimizeGlb(source));
  const primitive = exported.getRoot().listMeshes()[0].listPrimitives()[0];
  assert.deepEqual(primitive.getAttribute('POSITION').getArray(), new Float32Array(positions));
  assert.deepEqual(primitive.getAttribute('NORMAL').getArray(),
    new Float32Array([0, 1, 0, 0, -1, 0, 0.6, 0, -0.8]));
  assert.deepEqual(mesh.listPrimitives()[0].getAttribute('NORMAL').getArray(), new Float32Array(normals));
});
