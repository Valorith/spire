import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { getSpawnScale } from 'sage-core/util/character-geometry.js';
import { BabylonSpawn } from '../models/BabylonSpawn';
import { combatRim, combatRimMaterial } from './liveCombatRim.js';
import { bakeLiveWalk, stepLiveWalk, updateLiveWalk } from './liveWalk.js';
import { isDeathClip } from './animationValidation.js';
import { isLiveCorpse } from './livePositions.js';
import { LABEL_DISTANCE } from './spawnNameplateLayout.js';

// Upload one set of vertices, either the rig's bind data for GPU skinning
// or the editor's dressed pose for corpses and bodies without a walk.
function addPart(group, source, name, skeleton, standingWorld) {
  const { walk } = group;
  const data = VertexData.ExtractFromMesh(source, true, true);
  if (walk) {
    // Keep the original glTF winding correction. The shader already
    // applies the full root transform to the bind positions and normals.
    const winding = new VertexData();
    winding.indices = data.indices;
    winding.tangents = data.tangents;
    winding.transform(standingWorld);
  } else {
    data.positions = source.getPositionData(true, true).slice();
    if (data.normals) data.normals = source.getNormalsData(true, true).slice();
    delete data.matricesIndices;
    delete data.matricesIndicesExtra;
    delete data.matricesWeights;
    delete data.matricesWeightsExtra;
    data.transform(source.computeWorldMatrix(true));
  }
  // Own the disabled mesh before the first upload so a malformed part
  // can never escape the group's normal failure cleanup.
  const mesh = new Mesh(name, source.getScene());
  group.parts.push(mesh);
  mesh.setEnabled(false);
  data.applyToMesh(mesh);
  if (walk) {
    // Classic rigid bindings need only one of glTF's four matrix reads.
    const rigid = data.matricesWeights.every((w, j) => j % 4 === 0 || w === 0);
    mesh.numBoneInfluencers = rigid ? 1 : source.numBoneInfluencers;
    mesh.skeleton = skeleton;
    mesh.bakedVertexAnimationManager = walk.manager;
  }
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
    race, gender, texture, helmtexture: 0, size: 6,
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
    const sources = actor.getVisibleModelMeshes();
    if (!sources.length) return;
    let standingWorld;
    if (!corpse) {
      standingWorld = sources[0].computeWorldMatrix(true).clone();
      try {
        await bakeLiveWalk(actor, sources, group, stale);
      } catch (error) {
        // Failed sampling restores the standing rig for the static path.
        if (group.walk) throw error;
      }
      if (stale()) return;
    }
    for (const part of sources) {
      const name = `live-${corpse ? 'corpse' : 'body'}-${model}-${group.parts.length}`;
      addPart(group, part, name, actor.liveSkeleton, standingWorld);
    }
    if (group.walk) return;
    if (corpse) groundCorpse(group.parts, death);
    const { min, max } = bounds(group.parts);
    group.top = max.y;
    group.radius = Math.hypot(Math.max(-min.x, max.x), Math.max(-min.z, max.z));
  } finally {
    actor.dispose();
  }
}

function release(group) {
  group.walk?.manager.dispose(true);
  group.walk = null;
  group.buffer = null;
  // Rims are children of the parts and are disposed with them.
  group.rims = null;
  group.activeRims = false;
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

export function liveModels(controller, scene, positions, onProgress) {
  const groups = new Map();
  const pending = new Set();
  const walkers = new Set();
  const maxActive = 3;
  const maxPrefetch = 32;
  let active = 0;
  let prefetching = 0;
  let scheduled = false;
  let disposed = false;
  let selected;
  let rimMaterial;
  let completed = 0, total = 0;

  function reportProgress(done, count) {
    if (completed === done && total === count) return;
    completed = done;
    total = count;
    onProgress?.(done, count);
  }

  function distanceToEye(group, eye) {
    let nearest = Infinity;
    for (const a of group.members) {
      const d = (a.y - eye.x) ** 2 + (a.z - eye.y) ** 2 + (a.x - eye.z) ** 2;
      if (d < nearest) nearest = d;
    }
    return nearest;
  }

  // Recheck distance only as an appearance slot opens. Prefer already
  // prefetched groups so Babylon never stalls behind a slow conversion.
  function nextGroup({ readyOnly = false, unprefetchedOnly = false } = {}) {
    if (selected && positions.actors.get(selected.id) === selected && pending.has(selected.model)) {
      const g = selected.model;
      if ((!readyOnly || g.prefetched) && (!unprefetchedOnly || !g.prefetchStarted)) return g;
    }
    const eye = scene.activeCamera?.position;
    let best, nearest = Infinity;
    for (const group of pending) {
      if (readyOnly && !group.prefetched) continue;
      if (unprefetchedOnly && group.prefetchStarted) continue;
      if (!eye) return group;
      const d = distanceToEye(group, eye);
      if (!best || d < nearest) {
        nearest = d;
        best = group;
      }
    }
    return best;
  }

  // Feed the background archive conversion pool ahead of Babylon mounting so
  // all workers stay saturated without crowding the main render thread.
  function pumpPrefetch() {
    if (disposed || scene.isDisposed || !controller.SpawnController?.prefetchSpawnModel) return;
    while (prefetching < maxPrefetch) {
      const group = nextGroup({ unprefetchedOnly: true });
      if (!group) break;
      group.prefetchStarted = true;
      prefetching++;
      const { race, gender } = group.example;
      controller.SpawnController.prefetchSpawnModel({ race, gender }).then(() => {
        group.prefetched = true;
      }, () => {
        // Leave actual retry/error handling to pose().
        group.prefetched = true;
      }).finally(() => {
        prefetching--;
        if (!disposed && !scene.isDisposed) {
          pumpPrefetch();
          if (active < maxActive) scheduleNext();
        }
      });
    }
  }

  // Start up to two immediately. Reserve remaining slots for later frames
  // so cached poses progress smoothly without stalling 60 Hz rendering.
  function pump(limit = 2 - active) {
    if (disposed || scene.isDisposed) return;
    pumpPrefetch();
    if (scheduled) return;
    let blockedOnPrefetch = false;
    while (active < maxActive && pending.size && limit-- > 0) {
      // When multiple background prefetches are in flight, never let unprefetched
      // models occupy the active Babylon slots and block already-converted models.
      const ready = nextGroup({ readyOnly: true });
      if (!ready && prefetching > 0 && pending.size > 1) {
        blockedOnPrefetch = true;
        break;
      }
      const group = ready ?? nextGroup();
      if (!group) break;
      start(group);
    }
    if (!blockedOnPrefetch && active < maxActive && pending.size) scheduleNext();
  }

  function refill() {
    scheduled = false;
    pump(1);
  }

  function scheduleNext() {
    // Cached poses can finish in microtasks between callbacks for the
    // same frame. Share a single refill per animation frame.
    if (disposed || scene.isDisposed || scheduled || !pending.size) return;
    scheduled = true;
    requestAnimationFrame(() => {
      if (disposed || scene.isDisposed) return;
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(() => {
          if (!disposed && !scene.isDisposed) refill();
        }, { timeout: 16 });
      } else {
        refill();
      }
    });
  }

  async function start(group) {
    pending.delete(group);
    active++;
    const stale = () => disposed || scene.isDisposed || groups.get(group.key) !== group;
    try {
      await pose(controller, scene, group, stale);
    } catch (error) {
      release(group);
      if (stale()) return;
      // A failed read or conversion should not leave an appearance missing
      // for the whole session. Retry once through the same queue.
      // Missing archives and invisible guides return normally and never retry.
      if (!group.retried) {
        group.retried = true;
        pending.add(group);
        return;
      }
      console.warn('Live model could not be loaded', group.key, error);
    } finally {
      active--;
      scheduleNext();
    }
    if (stale()) return release(group);
    if (group.parts.length) {
      group.dirty = true;
      positions.dirty = true;
    }
    // A missing model or exhausted retry leaves a permanent marker.
    // Both are settled, even though neither has mesh parts to draw.
    group.settled = true;
    if (group.count) reportProgress(completed + 1, total);
  }

  function reconcile(suspended = false) {
    if (disposed || scene.isDisposed) return;
    // Preserve each group's draw order. A level/action update or an
    // unrelated repop should not re-upload a stationary crowd's buffers.
    for (const group of groups.values()) group.count = 0;
    for (const actor of positions.actors.values()) {
      if (!actor.race) continue;
      // LivePositions detaches the model on any appearance or size change.
      let group = actor.model;
      if (!group) {
        const corpse = isLiveCorpse(actor.kind);
        const { race, gender } = actor;
        const texture = actor.texture === 255 ? 0 : actor.texture;
        const key = `${race}/${gender}/${texture}/${corpse}`;
        group = groups.get(key);
        if (!group) {
          group = { key, members: [], count: 0, example: { race, gender, texture, corpse }, parts: [], buffer: null };
          groups.set(key, group);
          pending.add(group);
        }
        actor.scale = race === 49 || race === 158 ? 1 : getSpawnScale(actor.size);
        actor.drawIndex = null;
        actor.model = group;
        group.dirty = true;
      }
      const index = group.count++;
      if (group.members[index] !== actor) {
        group.members[index] = actor;
        group.dirty = true;
      }
    }
    let done = 0, count = 0;
    for (const [key, group] of groups) {
      if (group.members.length !== group.count) {
        group.members.length = group.count;
        group.dirty = true;
      }
      if (group.count) {
        count++;
        if (group.settled) done++;
        continue;
      }
      pending.delete(group);
      walkers.delete(group.walk);
      if (suspended && group.parts.length) {
        if (group.activeRims) setRimCount(group, 0);
        for (const mesh of group.parts) mesh.setEnabled(false);
        group.dirty = false;
        continue;
      }
      release(group);
      groups.delete(key);
    }
    reportProgress(done, count);
    pump();
  }

  function updateCombatRim(actor, distance) {
    const group = actor.model;
    const show = actor.combat && distance <= LABEL_DISTANCE;
    if (show && !group.activeRims) {
      group.activeRims = true;
      rimMaterial ??= combatRimMaterial(scene);
      group.rims ??= group.parts.map(part => combatRim(part, rimMaterial)).filter(Boolean);
    }
    if (actor.combatRim !== show) {
      actor.combatRim = show;
      group.dirty = true;
    }
  }

  function setRimCount(group, count) {
    // Park the meshes without scanning this appearance on later idle frames.
    group.activeRims = count > 0;
    for (const rim of group.rims) {
      rim.forcedInstanceCount = count;
      rim.setEnabled(group.activeRims);
    }
  }

  function draw(visible) {
    for (const group of groups.values()) {
      if (!group.parts.length || !group.dirty) continue;
      group.dirty = false;
      const grow = !group.buffer || group.buffer.length < group.members.length * 16;
      if (grow) group.buffer = new Float32Array(Math.max(group.members.length * 16, (group.buffer?.length ?? 0) * 2));
      // Pack engaged bodies first. The rim draws just this prefix, while
      // animation and picking both follow the body's actual drawIndex.
      let count = 0, engaged = 0;
      if (group.activeRims) {
        for (const a of group.members) {
          if (visible[a.category] && a.combatRim) count++;
        }
        setRimCount(group, count);
      }
      for (const a of group.members) {
        if (!visible[a.category]) continue;
        a.drawIndex = a.combatRim ? engaged++ : count++;
        putTransform(group.buffer, a.drawIndex, a, a.scale, a.groundY);
      }
      if (group.walk) {
        updateLiveWalk(group, visible);
        if (group.walk.active) walkers.add(group.walk);
        else walkers.delete(group.walk);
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
    reconcile, updateCombatRim, draw,
    animate(now) {
      for (const walk of walkers) stepLiveWalk(walk, now);
    },
    prioritize(actor) {
      selected = actor;
      if (pending.has(actor?.model)) pump();
    },
    refilter(kind) {
      for (const group of groups.values()) {
        if (kind == null || group.members.some(a => a.category === kind)) group.dirty = true;
      }
    },
    dispose() {
      disposed = true;
      selected = null;
      for (const group of groups.values()) release(group);
      rimMaterial?.dispose();
      groups.clear();
      pending.clear();
      walkers.clear();
    },
  };
}
