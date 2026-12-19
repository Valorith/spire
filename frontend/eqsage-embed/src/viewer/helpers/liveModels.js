import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { getSpawnScale } from 'sage-core/util/character-geometry';
import { BabylonSpawn } from '../models/BabylonSpawn';

// A race can have many body parts and a skeleton. Pose it once using the
// same head, textures and animation as the editor, then share its geometry
// across the crowd. Never change vertex buffers owned by an editable spawn.
function posedPart(scene, source, name) {
  const data = VertexData.ExtractFromMesh(source, true, true);
  data.positions = source.getPositionData(true, true).slice();
  if (data.normals) data.normals = source.getNormalsData(true, true).slice();
  delete data.matricesIndices;
  delete data.matricesIndicesExtra;
  delete data.matricesWeights;
  delete data.matricesWeightsExtra;
  data.transform(source.computeWorldMatrix(true));
  const mesh = new Mesh(name, scene);
  data.applyToMesh(mesh);
  // glTF meshes can use the opposite winding from Babylon's default.
  mesh.sideOrientation = source.sideOrientation;
  mesh.material = source.material;
  if (source.subMeshes.length > 1) {
    mesh.releaseSubMeshes();
    for (const sub of source.subMeshes) sub.clone(mesh);
  }
  mesh.isPickable = false;
  mesh.alwaysSelectAsActiveMesh = true;
  mesh.doNotSyncBoundingInfo = true;
  mesh.setEnabled(false);
  return mesh;
}

async function pose(controller, scene, group, stale) {
  const { race, gender, texture } = group.example;
  const model = await controller.SpawnController.resolveAvailableSpawnModel({ race, gender });
  if (!model || stale()) return;
  const actor = new BabylonSpawn({
    race, gender, texture: texture === 255 ? 0 : texture, helmtexture: 0, size: 6,
    name: model, x: 0, y: 0, z: 0, heading: 0,
  }, model, null);
  try {
    if (!await actor.initializeCharacter(true, true, { livePose: true }) || stale() ||
        actor.rootNode.getScene() !== scene || actor.isInvisibleGuide) return;
    const idle = actor.getPreferredVisualAnimationGroup();
    if (idle) {
      actor.applyAnimationGroupFrame(idle, idle.from);
      actor.synchronizeSkeletonPose();
    }
    actor.rootNode.setEnabled(true);
    actor.hideInvisibleBoundaryMeshes();
    actor.normalizeToSpawnGround(0, { snapToZone: false });
    group.top = 0;
    for (const part of actor.getVisibleModelMeshes()) {
      const mesh = posedPart(scene, part, `live-body-${model}-${group.parts.length}`);
      group.parts.push(mesh);
      group.top = Math.max(group.top, mesh.getBoundingInfo().boundingBox.maximum.y);
    }
  } finally {
    actor.dispose();
  }
}

function release(group) {
  for (const mesh of group.parts) mesh.dispose();
  group.parts.length = 0;
}

// Babylon uses column-major matrices. EQ's Y is scene X and EQ's X is scene Z.
export function putTransform(m, index, a, scale, height) {
  const at = index * 16;
  const cos = scale * Math.cos(a.yaw), sin = scale * Math.sin(a.yaw);
  m[at] = cos;
  m[at + 2] = -sin;
  m[at + 5] = scale;
  m[at + 8] = sin;
  m[at + 10] = cos;
  m[at + 12] = a.y;
  m[at + 13] = height;
  m[at + 14] = a.x;
  m[at + 15] = 1;
}

export function liveModels(controller, scene, positions) {
  const groups = new Map();
  let active = 0;
  let disposed = false;

  // Resolve at most two variants at a time. Check ownership after async
  // archive reads so switching instances cannot leave a model in the scene.
  function pump() {
    if (disposed || active >= 2) return;
    for (const [key, group] of groups) {
      if (group.started) continue;
      group.started = true;
      active++;
      const stale = () => disposed || scene.isDisposed || groups.get(key) !== group;
      pose(controller, scene, group, stale).catch(() => release(group)).finally(() => {
        active--;
        if (stale()) release(group);
        else {
          group.dirty = true;
          positions.dirty = true;
        }
        if (!disposed) requestAnimationFrame(pump);
      });
      if (active >= 2) break;
    }
  }

  function reconcile() {
    for (const group of groups.values()) group.members.length = 0;
    for (const actor of positions.actors.values()) {
      if (!actor.race) continue;
      const key = `${actor.race}/${actor.gender}/${actor.texture}`;
      let group = groups.get(key);
      if (!group) {
        group = { members: [], example: { race: actor.race, gender: actor.gender, texture: actor.texture }, started: false, parts: [], buffer: null };
        groups.set(key, group);
      }
      actor.scale = actor.race === 49 || actor.race === 158 ? 1 : getSpawnScale(actor.size);
      group.members.push(actor);
      actor.model = group;
      group.dirty = true;
    }
    for (const [key, group] of groups) {
      if (group.members.length) continue;
      release(group);
      groups.delete(key);
    }
    pump();
  }

  function draw(visible) {
    for (const group of groups.values()) {
      if (!group.parts.length || !group.dirty) continue;
      group.dirty = false;
      const grow = !group.buffer || group.buffer.length < group.members.length * 16;
      if (grow) group.buffer = new Float32Array(group.members.length * 16);
      let count = 0;
      for (const a of group.members) {
        if (!visible[a.kind]) continue;
        putTransform(group.buffer, count++, a, a.scale, a.groundY);
      }
      for (const part of group.parts) {
        if (grow) part.thinInstanceSetBuffer('matrix', group.buffer, 16, false);
        part.setEnabled(count > 0);
        if (!count) continue;
        part.thinInstanceCount = count;
        if (!grow) part.thinInstanceBufferUpdated('matrix');
      }
    }
  }

  return {
    reconcile, draw,
    refilter() {
      for (const group of groups.values()) group.dirty = true;
    },
    dispose() {
      disposed = true;
      for (const group of groups.values()) release(group);
      groups.clear();
    },
  };
}
