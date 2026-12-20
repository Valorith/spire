import { BakedVertexAnimationManager } from '@babylonjs/core/BakedVertexAnimation/bakedVertexAnimationManager.js';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture.js';
import { Texture } from '@babylonjs/core/Materials/Textures/texture.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { liveWalkClips } from './animationValidation.js';
import { createPoseBoundsSampler } from './poseBounds.js';

const attribute = 'bakedVertexAnimationSettingsInstanced';
const walkCaches = new WeakMap();
// Both genders of all 16 player races need about 10 MiB together.
const maxCycles = 32, maxBytes = 12 * 1024 * 1024;

// AssetContainer clones share the imported rig's static GLB buffers and
// animation tracks. Keep only weak identities for them, never the clone,
// its target nodes, or GPU state. Retargeted donors have per-clone tracks.
function walkCache(scene) {
  let cache = walkCaches.get(scene);
  if (!cache) {
    const ids = new WeakMap();
    let next = 0;
    cache = {
      cycles: new Map(), bytes: 0,
      id(asset) {
        if (!ids.has(asset)) ids.set(asset, ++next);
        return ids.get(asset);
      },
    };
    walkCaches.set(scene, cache);
    scene.onDisposeObservable.addOnce(disposed => walkCaches.delete(disposed));
  }
  return cache;
}

function cycleKey({ id }, actor, sources, group, clip) {
  const donor = actor.previewAnimationDonor;
  if (donor?.expected || donor?.attachedGroupCount || donor?.donorName) return;
  const root = sources[0].getWorldMatrix();
  const parts = [];
  for (const mesh of sources) {
    // A head with a private, remapped joint buffer cannot match a later
    // clone. Don't let those one-use variants evict reusable cycles.
    if (!mesh.geometry || mesh.metadata?.secondaryHeadBoneRemappedIndexCount > 0 ||
        !mesh.getWorldMatrix().equals(root)) return;
    const buffers = ['position', 'matricesIndices', 'matricesWeights'].map(kind => mesh.getVertexBuffer(kind));
    if (buffers.some(buffer => !buffer || buffer.isUpdatable())) return;
    parts.push([id(mesh.geometry), ...buffers.map(id)]);
  }
  const nodes = [actor.rootNode, ...actor.rootNode.getDescendants(false)];
  const targets = new Map(nodes.map((node, i) => [node, i]));
  const tracks = [];
  for (const { animation, target } of clip.targetedAnimations) {
    const keys = animation.getKeys?.();
    if (!keys || !targets.has(target)) return;
    tracks.push([id(animation), id(keys), targets.get(target), animation.targetProperty, animation.framePerSecond]);
  }
  return JSON.stringify([
    id(actor.liveSkeleton), group.key, actor.resolvedModelAsset, actor.loadedModelVariation,
    actor.secondaryHeadAsset, actor.appearanceBoundsKey, actor.scale, ...root.m, parts,
    clip.name, clip.from, clip.to, tracks,
  ]);
}

function remember(cache, key, idle, sample) {
  const bytes = key.length * 2 + idle.byteLength + sample.matrices.byteLength;
  if (!Number.isFinite(bytes) || bytes > maxBytes) return;
  const { cycles } = cache;
  if (cycles.has(key)) {
    cache.bytes -= cycles.get(key).bytes;
    cycles.delete(key);
  }
  while (cycles.size >= maxCycles || cache.bytes + bytes > maxBytes) {
    const oldest = cycles.keys().next().value;
    cache.bytes -= cycles.get(oldest).bytes;
    cycles.delete(oldest);
  }
  cycles.set(key, { sample, idle, bytes });
  cache.bytes += bytes;
}

// Sample bone transforms while the dressed rig is available. Row zero is
// the standing pose. Every other row is a frame in a single walk cycle.
// No skeletons, timers or animation groups are cloned per live entity.
export async function bakeLiveWalk(actor, sources, group, stale) {
  const first = sources[0], skeleton = first.skeleton;
  const scene = first.getScene(), caps = scene.getEngine().getCaps();
  if (scene.isDisposed || stale() || !skeleton || !actor.liveSkeleton || actor.nativePoseOnly || actor.restingPose ||
      !caps.textureFloat || !caps.maxVertexTextureImageUnits || skeleton.needInitialSkinMatrix) return;
  const world = first.computeWorldMatrix(true);
  if (!sources.every(s => s.skeleton === skeleton && s.useBones &&
      !s.morphTargetManager && s.numBoneInfluencers <= 4 &&
      s.computeWorldMatrix(true).equalsWithEpsilon(world, .001))) return;
  const clips = liveWalkClips(actor.animationGroups);
  if (!clips.length) return;
  const cache = walkCache(scene);
  let samplers;
  for (const clip of clips) {
    const key = cycleKey(cache, actor, sources, group, clip);
    const idle = key && skeleton.getTransformMatrices(first);
    const cached = key && cache.cycles.get(key);
    if (cached && idle.length === cached.idle.length && idle.every((n, i) => n === cached.idle[i])) {
      cache.cycles.delete(key);
      cache.cycles.set(key, cached);
      actor.rootNode.setEnabled(false);
      attachWalk(scene, group, cached.sample);
      return;
    }
    samplers ??= sources.map(createPoseBoundsSampler);
    if (samplers.some(s => !s)) return;
    const standing = actor.captureAnimationTargetValues([clip]);
    try {
      const pose = idle?.slice();
      const sample = await sampleWalk(actor, first, samplers, clip, stale);
      if (sample && !stale()) {
        attachWalk(scene, group, sample);
        if (key) remember(cache, key, pose, sample);
      }
    } catch (error) {
      if (group.walk) throw error;
    }
    if (group.walk || stale()) return;
    // Rejected bounds and malformed samples can both leave a partial pose.
    // The next cycle (or the static fallback) must start from standing.
    actor.restoreAnimationTargetValues(standing);
    actor.synchronizeSkeletonPose({ refreshBounds: false });
  }
}

async function sampleWalk(actor, first, samplers, clip, stale) {
  const scene = first.getScene(), skeleton = first.skeleton;
  const seconds = (clip.to - clip.from) / clip.targetedAnimations[0].animation.framePerSecond;
  if (!Number.isFinite(seconds) || seconds <= 0) return;
  const count = Math.min(48, Math.max(6, Math.round(seconds * 30)));
  const stride = (skeleton.bones.length + 1) * 16;
  if (stride / 4 > scene.getEngine().getCaps().maxTextureSize) return;
  const matrices = new Float32Array(stride * (count + 1));
  const bone = new Matrix(), output = new Matrix();
  let idleTop = -Infinity, idleRadiusSquared = 0;
  let floor = Infinity, top = -Infinity, radiusSquared = 0;
  let slice = performance.now();
  actor.rootNode.setEnabled(false);
  const rigNodes = [actor.rootNode, ...(actor.rootNode.getDescendants?.(false) ?? [])]
    .filter(node => typeof node?.computeWorldMatrix === 'function');
  for (let i = 0; i <= count; i++) {
    if (performance.now() - slice > 4) {
      await new Promise(requestAnimationFrame);
      if (stale()) return;
      slice = performance.now();
    }
    if (i) {
      actor.applyAnimationGroupFrame(clip, clip.from + (clip.to - clip.from) * (i - 1) / count);
      for (let n = 0; n < rigNodes.length; n++) rigNodes[n].computeWorldMatrix(false);
      skeleton.prepare?.(true);
    }
    const root = first.computeWorldMatrix(true);
    const bones = skeleton.getTransformMatrices(first);
    if (bones.length !== stride) return;
    for (let j = 0; j < stride; j += 16) {
      Matrix.FromArrayToRef(bones, j, bone);
      bone.multiplyToRef(root, output);
      output.copyToArray(matrices, i * stride + j);
    }
    for (const sample of samplers) {
      const box = sample();
      if (!box) return;
      const { minimumWorld: min, maximumWorld: max } = box;
      const r2 = Math.max(-min.x, max.x) ** 2 + Math.max(-min.z, max.z) ** 2;
      if (i) {
        floor = Math.min(floor, min.y);
        top = Math.max(top, max.y);
        radiusSquared = Math.max(radiusSquared, r2);
      } else {
        idleTop = Math.max(idleTop, max.y);
        idleRadiusSquared = Math.max(idleRadiusSquared, r2);
      }
    }
  }
  // Use one ground reference for the cycle, keeping lifted feet off the floor.
  const extent = Math.max(idleTop, Math.sqrt(idleRadiusSquared));
  const radius = Math.sqrt(Math.max(idleRadiusSquared, radiusSquared));
  if (!Number.isFinite(extent + floor + top + radius) || Math.abs(floor) > extent || Math.max(top, radius) > extent * 3) return;
  for (let i = stride + 13; i < matrices.length; i += 16) matrices[i] -= floor;
  return { matrices, count, stride, seconds, radius, top: Math.max(idleTop, top - floor) };
}

function attachWalk(scene, group, { matrices, count, stride, seconds, radius, top }) {
  const texture = RawTexture.CreateRGBATexture(matrices, stride / 4, count + 1, scene,
    false, false, Texture.NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
  const manager = new BakedVertexAnimationManager(scene);
  manager.texture = texture;
  group.walk = { manager, matrices, count, stride, seconds, index: 0 };
  group.radius = radius;
  group.top = top;
}

export function updateLiveWalk(group, visible) {
  const walk = group.walk;
  if (!walk) return;
  const grow = !walk.settings || walk.settings.length < group.buffer.length / 4;
  if (grow) walk.settings = new Float32Array(group.buffer.length / 4);
  let changed = false;
  walk.active = false;
  for (const a of group.members) {
    if (!visible[a.category]) continue;
    const at = a.drawIndex * 4;
    const start = a.walking ? 1 : 0;
    const phase = a.walking ? a.id % walk.count : 0;
    if (start) walk.active = true;
    if (walk.settings[at] === start && walk.settings[at + 2] === phase) continue;
    walk.settings[at] = start;
    walk.settings[at + 1] = start * walk.count;
    walk.settings[at + 2] = phase;
    walk.settings[at + 3] = start;
    changed = true;
  }
  if (!grow && !changed) return;
  for (const part of group.parts) {
    if (grow) part.thinInstanceSetBuffer(attribute, walk.settings, 4, false);
    else part.thinInstanceBufferUpdated(attribute);
  }
}

export function stepLiveWalk(walk, now) {
  // Keep time in a single loop. Half-frame centers avoid precision
  // differences between CPU picking and Babylon's texture lookup.
  walk.index = Math.floor(now * walk.count / (walk.seconds * 1000)) % walk.count;
  walk.manager.time = walk.index + .5;
}

// Babylon CPU ray tests normally see the bind pose of a GPU-animated
// mesh. Skin only the few bodies passing the click's coarse sphere test.
export function liveWalkHit(ray, part, actor) {
  const { settings, matrices, index, count, stride } = actor.model.walk;
  const at = actor.drawIndex * 4;
  const frame = settings[at] ? 1 + (index + settings[at + 2]) % count : 0;
  const base = frame * stride;
  const p = part.getVerticesData('position'), weights = part.getVerticesData('matricesWeights');
  const bones = part.getVerticesData('matricesIndices'), indices = part.getIndices();
  const points = [];
  for (let j = 0, b = 0; j < p.length; j += 3, b += 4) {
    const x = p[j], y = p[j + 1], z = p[j + 2];
    const point = new Vector3();
    for (let i = b; i < b + 4; i++) {
      const w = weights[i];
      if (!w) continue;
      const k = base + bones[i] * 16;
      point.x += w * (x * matrices[k] + y * matrices[k + 4] + z * matrices[k + 8] + matrices[k + 12]);
      point.y += w * (x * matrices[k + 1] + y * matrices[k + 5] + z * matrices[k + 9] + matrices[k + 13]);
      point.z += w * (x * matrices[k + 2] + y * matrices[k + 6] + z * matrices[k + 10] + matrices[k + 14]);
    }
    points.push(point);
  }
  let distance = Infinity;
  for (let i = 0; i < indices.length; i += 3) {
    const hit = ray.intersectsTriangle(points[indices[i]], points[indices[i + 1]], points[indices[i + 2]]);
    if (hit && hit.distance >= 0) distance = Math.min(distance, hit.distance * actor.scale);
  }
  return distance;
}
