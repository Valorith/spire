import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { getSpawnScale } from 'sage-core/util/character-geometry';
import { BabylonSpawn } from '../models/BabylonSpawn';
import { isDeathClip } from './animationValidation';
import { isLiveCorpse } from './livePositions';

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

function bounds(parts) {
  const min = new Vector3(Infinity, Infinity, Infinity);
  const max = min.negate();
  for (const mesh of parts) {
    const box = mesh.getBoundingInfo().boundingBox;
    min.minimizeInPlace(box.minimum);
    max.maximizeInPlace(box.maximum);
  }
  return { min, max };
}

// A death clip can translate the root several feet. Recenter the baked
// model on the loot position and ground the lowest vertex. Pose-only
// archives lack a collapse clip, so lay their own body on its side.
function groundCorpse(parts, death) {
  if (!death) {
    const side = Matrix.RotationZ(-Math.PI / 2);
    for (const part of parts) part.bakeTransformIntoVertices(side);
  }
  const { min, max } = bounds(parts);
  const shift = Matrix.Translation(-(min.x + max.x) / 2, -min.y, -(min.z + max.z) / 2);
  for (const part of parts) part.bakeTransformIntoVertices(shift);
}

async function pose(controller, scene, group, stale) {
  const { race, gender, texture, corpse } = group.example;
  const model = await controller.SpawnController.resolveAvailableSpawnModel({ race, gender });
  if (!model || stale()) return;
  const actor = new BabylonSpawn({
    race, gender, texture: texture === 255 ? 0 : texture, helmtexture: 0, size: 6,
    name: model, x: 0, y: 0, z: 0, heading: 0,
  }, model, null);
  try {
    if (!await actor.initializeCharacter(true, true, { livePose: corpse ? 'corpse' : true }) || stale() ||
        actor.rootNode.getScene() !== scene || actor.isInvisibleGuide) return;
    const death = corpse && actor.animationGroups.find(g => isDeathClip(g.name) && g.to > g.from);
    const clip = death || actor.getPreferredVisualAnimationGroup();
    if (clip) {
      actor.applyAnimationGroupFrame(clip, death ? clip.to : clip.from);
      actor.synchronizeSkeletonPose();
    } else if (actor.nativePoseOnly) {
      // Edit applies the authored POS tracks and rig-specific corrections
      // before measuring a static body. Bake that same stance here.
      actor.applyNeutralSkeletonPose();
    }
    actor.rootNode.setEnabled(true);
    actor.hideInvisibleBoundaryMeshes();
    actor.normalizeToSpawnGround(0, { snapToZone: false });
    for (const part of actor.getVisibleModelMeshes()) {
      const mesh = posedPart(scene, part, `live-${corpse ? 'corpse' : 'body'}-${model}-${group.parts.length}`);
      group.parts.push(mesh);
    }
    if (!group.parts.length) return;
    if (corpse) groundCorpse(group.parts, death);
    const { min, max } = bounds(group.parts);
    group.top = max.y;
    group.radius = Math.hypot(Math.max(-min.x, max.x), Math.max(-min.z, max.z));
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
  let priority;

  // Resolve at most two variants at a time. Check ownership after async
  // archive reads so switching instances cannot leave a model in the scene.
  function pump() {
    if (disposed || active >= 2) return;
    if (priority && !priority.started && priority.members.length) start(priority);
    priority = null;
    for (const group of groups.values()) {
      if (active >= 2) break;
      if (!group.started) start(group);
    }
  }

  function start(group) {
    group.started = true;
    active++;
    const stale = () => disposed || scene.isDisposed || groups.get(group.key) !== group;
    pose(controller, scene, group, stale).catch(() => release(group)).finally(() => {
      active--;
      if (stale()) release(group);
      else {
        group.dirty = true;
        positions.dirty = true;
      }
      if (!disposed) requestAnimationFrame(pump);
    });
  }

  function reconcile() {
    for (const group of groups.values()) group.members.length = 0;
    for (const actor of positions.actors.values()) {
      if (!actor.race) continue;
      const corpse = isLiveCorpse(actor.kind);
      const key = `${actor.race}/${actor.gender}/${actor.texture}/${corpse}`;
      let group = groups.get(key);
      if (!group) {
        group = { key, members: [], example: { race: actor.race, gender: actor.gender, texture: actor.texture, corpse }, started: false, parts: [], buffer: null };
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
        if (!visible[a.category]) continue;
        a.drawIndex = count;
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
    prioritize(actor) {
      // Give the next free slot to the selected appearance. Never start
      // another archive conversion while both slots are occupied.
      priority = actor?.model;
      if (priority && !priority.started) pump();
    },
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
