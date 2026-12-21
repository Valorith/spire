const POSE_ANIMATION_PATTERN = /^(?:Clone of )?pos$/i;
const VALUE_EPSILON = 0.00001;
const DEFAULT_ANIMATION_BOUNDS_RATIO_LIMIT = 8;
const DEFAULT_ANIMATION_BOUNDS_GROWTH_LIMIT = 250;
export { STATIC_POSE_ONLY_CHARACTER_MODELS } from '../../../sage/lib/util/character-animation-policy.js';
import { STATIC_POSE_ONLY_CHARACTER_MODELS } from '../../../sage/lib/util/character-animation-policy.js';

// These compact classic models intentionally ship only a posed POS clip. The
// runtime applies and validates that static pose (including lowered arms), so
// they must not be conflated with an arbitrary bind-pose-only model such as
// SDF/SHN, which require an explicit compatible animation donor.

export const isStaticPoseOnlyCharacterModel = (...modelNames) =>
  modelNames.some((modelName) =>
    STATIC_POSE_ONLY_CHARACTER_MODELS.has(
      `${modelName ?? ''}`.trim().slice(0, 3).toLowerCase()
    )
  );

const getAnimationKeys = (targetedAnimation) =>
  targetedAnimation?.animation?.getKeys?.() ??
  targetedAnimation?.animation?._keys ??
  [];

// Distinct joints can peak on different keys. The opening frame is already
// checked by the pose validator. Bound the work for densely baked tracks.
export function contactFrames(group) {
  const { from, to } = group;
  if (!Number.isFinite(to - from) || to <= from) return [];
  const limit = 96;
  const frames = new Set([to]);
  for (const track of group.targetedAnimations) {
    for (const { frame } of getAnimationKeys(track)) {
      if (frame > from && frame < to) frames.add(frame);
      if (frames.size > limit) {
        return Array.from({ length: limit }, (_, index) => from + (to - from) * (index + 1) / limit);
      }
    }
  }
  return [...frames].sort((a, b) => a - b);
}

const valueComponents = (value) => {
  if (Number.isFinite(value)) {
    return [Number(value)];
  }
  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    return Array.from(value, Number);
  }
  if (typeof value?.asArray === 'function') {
    return value.asArray().map(Number);
  }

  const components = ['x', 'y', 'z', 'w']
    .filter((key) => Number.isFinite(value?.[key]))
    .map((key) => Number(value[key]));
  return components.length > 0 ? components : [`${value ?? ''}`];
};

const valuesDiffer = (left, right) => {
  if (left === right) return false;
  if (typeof left === 'number' && typeof right === 'number') {
    if (Number.isFinite(left) && Number.isFinite(right)) {
      return Math.abs(left - right) > VALUE_EPSILON;
    }
    return left !== right;
  }
  if (left && right && typeof left === 'object' && typeof right === 'object' &&
      !Array.isArray(left) && !ArrayBuffer.isView(left) &&
      !Array.isArray(right) && !ArrayBuffer.isView(right)) {
    const lx = left.x, rx = right.x;
    if (typeof lx === 'number' && typeof rx === 'number') {
      const ly = left.y, ry = right.y;
      if (Number.isFinite(lx) && Number.isFinite(rx) &&
          Number.isFinite(ly) && Number.isFinite(ry)) {
        const lz = left.z, rz = right.z;
        const lw = left.w, rw = right.w;
        const hasLz = Number.isFinite(lz), hasRz = Number.isFinite(rz);
        const hasLw = Number.isFinite(lw), hasRw = Number.isFinite(rw);
        if (hasLz !== hasRz || hasLw !== hasRw) return true;
        if (Math.abs(lx - rx) > VALUE_EPSILON || Math.abs(ly - ry) > VALUE_EPSILON) return true;
        if (hasLz && Math.abs(lz - rz) > VALUE_EPSILON) return true;
        if (hasLw && Math.abs(lw - rw) > VALUE_EPSILON) return true;
        return false;
      }
    }
  }
  const leftValues = valueComponents(left);
  const rightValues = valueComponents(right);
  if (leftValues.length !== rightValues.length) {
    return true;
  }
  for (let index = 0; index < leftValues.length; index++) {
    const value = leftValues[index];
    const other = rightValues[index];
    if (Number.isFinite(value) && Number.isFinite(other)) {
      if (Math.abs(value - other) > VALUE_EPSILON) return true;
    } else if (value !== other) {
      return true;
    }
  }
  return false;
};

const targetedAnimationKey = (targetedAnimation) => {
  const target = targetedAnimation?.target;
  const targetName =
    target?.id ?? target?.name ?? target?.uniqueId ?? 'unknown-target';
  const property =
    targetedAnimation?.animation?.targetProperty ?? 'unknown-property';
  return `${targetName}:${property}`;
};

const getPoseValues = (poseGroup) => {
  const poseValues = new Map();
  for (const targetedAnimation of poseGroup?.targetedAnimations ?? []) {
    const firstKey = getAnimationKeys(targetedAnimation)[0];
    if (firstKey) {
      poseValues.set(targetedAnimationKey(targetedAnimation), firstKey.value);
    }
  }
  return poseValues;
};

export const inspectAnimationGroupVitality = (animationGroup, poseGroup = null) => {
  const poseValues = poseGroup ? getPoseValues(poseGroup) : null;
  const hasPoseValues = !!poseValues?.size;
  let keyedTargetCount = 0;
  let dynamicTargetCount = 0;
  let poseMatchedTargetCount = 0;
  let poseDeltaTargetCount = 0;
  let maximumKeyCount = 0;

  for (const targetedAnimation of animationGroup?.targetedAnimations ?? []) {
    const keys = getAnimationKeys(targetedAnimation);
    const keyCount = keys.length;
    if (keyCount === 0) {
      continue;
    }
    keyedTargetCount++;
    if (keyCount > maximumKeyCount) maximumKeyCount = keyCount;
    const firstValue = keys[0].value;
    for (let i = 1; i < keyCount; i++) {
      if (valuesDiffer(firstValue, keys[i].value)) {
        dynamicTargetCount++;
        break;
      }
    }

    if (hasPoseValues) {
      const poseValue = poseValues.get(targetedAnimationKey(targetedAnimation));
      if (poseValue !== undefined) {
        poseMatchedTargetCount++;
        if (valuesDiffer(firstValue, poseValue)) {
          poseDeltaTargetCount++;
        }
      }
    }
  }

  const isBindPoseClone =
    keyedTargetCount > 0 &&
    dynamicTargetCount === 0 &&
    poseMatchedTargetCount > 0 &&
    poseDeltaTargetCount === 0;
  return {
    name: `${animationGroup?.name ?? ''}`,
    targetedAnimationCount:
      animationGroup?.targetedAnimations?.length ?? 0,
    keyedTargetCount,
    maximumKeyCount,
    dynamicTargetCount,
    poseMatchedTargetCount,
    poseDeltaTargetCount,
    isBindPoseClone,
    hasVisualPose: dynamicTargetCount > 0 || poseDeltaTargetCount > 0,
  };
};

export const inspectAnimationSetVitality = (animationGroups = []) => {
  const poseGroup = animationGroups.find((group) =>
    POSE_ANIMATION_PATTERN.test(`${group?.name ?? ''}`)
  ) ?? null;
  const playableGroups = animationGroups.filter(
    (group) =>
      !POSE_ANIMATION_PATTERN.test(`${group?.name ?? ''}`) &&
      (group?.targetedAnimations?.length ?? 0) > 0
  );
  const groups = playableGroups.map((group) =>
    inspectAnimationGroupVitality(group, poseGroup)
  );
  return {
    poseGroupPresent: !!poseGroup,
    playableGroupCount: groups.length,
    dynamicGroupCount: groups.filter((group) => group.dynamicTargetCount > 0).length,
    visuallyPosedGroupCount: groups.filter((group) => group.hasVisualPose).length,
    bindPoseCloneGroupCount: groups.filter((group) => group.isBindPoseClone).length,
    motionlessGroupCount: groups.filter((group) => !group.hasVisualPose).length,
    motionlessGroups: groups
      .filter((group) => !group.hasVisualPose)
      .slice(0, 20),
    groups,
  };
};

// Rigid scenery and the single-joint Eye have no motion tracks. Keep any
// real motion in a different client and never infer this for an NPC rig.
const RIGID_PROPS = new Set([
  'b07', 'b08', 'btp', 'cak', 'eye', 'i10', 'i18', 'i19', 'i20', 'i21', 'i22',
  'i27', 'i28', 'i30', 'shp',
]);

export const isStaticProp = (model, { skeletons = [], animationGroups = [] }) =>
  RIGID_PROPS.has(model) && skeletons.length <= 1 &&
  (!skeletons.length || skeletons[0].bones?.length <= 3) &&
  inspectAnimationSetVitality(animationGroups).dynamicGroupCount === 0;

export const evaluateCharacterAnimationReadiness = ({
  skeletonCount = 0,
  animationVitality = {},
  staticPoseFallbackAvailable = false,
} = {}) => {
  const violations = [];
  if (Number(skeletonCount) > 0 && staticPoseFallbackAvailable !== true) {
    if (Number(animationVitality.playableGroupCount ?? 0) === 0) {
      violations.push('missing-playable-animation');
    } else if (Number(animationVitality.visuallyPosedGroupCount ?? 0) === 0) {
      violations.push('animation-matches-bind-pose');
    }
  }
  return {
    pass: violations.length === 0,
    violations,
  };
};

export const evaluateAnimatedBoundsSafety = ({
  baselineMaxDimension,
  currentMaxDimension,
  ratioLimit = DEFAULT_ANIMATION_BOUNDS_RATIO_LIMIT,
  growthLimit = DEFAULT_ANIMATION_BOUNDS_GROWTH_LIMIT,
} = {}) => {
  const baseline = Number(baselineMaxDimension);
  const current = Number(currentMaxDimension);
  if (
    !Number.isFinite(baseline) ||
    baseline <= 0 ||
    !Number.isFinite(current) ||
    current <= 0
  ) {
    return {
      measurable: false,
      pass: true,
      baselineMaxDimension: Number.isFinite(baseline) ? baseline : null,
      currentMaxDimension: Number.isFinite(current) ? current : null,
      maximumSafeDimension: null,
      ratio: null,
    };
  }

  const safeRatioLimit = Math.max(1, Number(ratioLimit) || 1);
  const safeGrowthLimit = Math.max(0, Number(growthLimit) || 0);
  const maximumSafeDimension = Math.max(
    baseline * safeRatioLimit,
    baseline + safeGrowthLimit
  );
  return {
    measurable: true,
    pass: current <= maximumSafeDimension,
    baselineMaxDimension: baseline,
    currentMaxDimension: current,
    maximumSafeDimension,
    ratio: current / baseline,
  };
};

export const evaluateHeadRotationSafety = ({
  baselineQuaternion,
  currentQuaternion,
  allowWorldYaw = false,
  maximumDegrees = 120,
} = {}) => {
  const components = (value) => [value?.x, value?.y, value?.z, value?.w]
    .map(Number);
  const baseline = components(baselineQuaternion);
  const current = components(currentQuaternion);
  if (
    baseline.some((value) => !Number.isFinite(value)) ||
    current.some((value) => !Number.isFinite(value))
  ) {
    return { pass: true, measurable: false, angleDegrees: null, maximumDegrees };
  }
  const baselineLength = Math.hypot(...baseline);
  const currentLength = Math.hypot(...current);
  if (baselineLength <= 0.000001 || currentLength <= 0.000001) {
    return { pass: true, measurable: false, angleDegrees: null, maximumDegrees };
  }
  const dot = Math.min(1, Math.abs(
    baseline.reduce(
      (total, value, index) => total +
        ((value / baselineLength) * (current[index] / currentLength)),
      0
    )
  ));
  // The world-space delta is current * inverse(baseline). Its W and Y
  // components give the angle between the original and rotated up axes,
  // so a horizontal turn in a native clip cannot register as an inversion.
  const deltaY = (
    current[1] * baseline[3] - current[3] * baseline[1] +
    current[0] * baseline[2] - current[2] * baseline[0]
  ) / (baselineLength * currentLength);
  const cosine = allowWorldYaw ? Math.min(1, Math.hypot(dot, deltaY)) : dot;
  const angleDegrees = (2 * Math.acos(cosine) * 180) / Math.PI;
  return {
    pass: angleDegrees <= maximumDegrees,
    measurable: true,
    angleDegrees,
    maximumDegrees,
  };
};

const normalizeVisualAnimationName = (value) => `${value ?? ''}`
  .replace(/^Clone of /, '')
  .trim()
  .toLowerCase();

// Classic player-race archives expose O01 as their neutral standing idle.
// Modern archives use descriptive idle/STND names instead. P01 is deliberately
// excluded: on classic Wood Elves it is a combat-ready pose with raised arms,
// which moves over time but is not an acceptable default zone-editor idle.
export const isNeutralIdleAnimationName = (value) => {
  const name = normalizeVisualAnimationName(value);
  return (
    name === 'o01' ||
    /idle.*nooffset$/i.test(name) ||
    /(?:^|[_\-.])idle(?:[_\-.]|$)/i.test(name) ||
    /stnd.*nooffset$/i.test(name) ||
    /(?:^|[_\-.])stnd(?:[_\-.]|$)/i.test(name)
  );
};

export const selectPreferredVisualAnimationGroup = (
  animationGroups = [],
  preferredName = 'Clone of o01'
) => {
  const playableGroups = animationGroups.filter(
    (group) =>
      !POSE_ANIMATION_PATTERN.test(`${group?.name ?? ''}`) &&
      (group?.targetedAnimations?.length ?? 0) > 0
  );
  if (playableGroups.length === 0) {
    return null;
  }

  const vitality = inspectAnimationSetVitality(animationGroups);
  const vitalityByName = new Map(
    vitality.groups.map((group) => [group.name, group])
  );
  const dynamicGroups = playableGroups.filter(
    (group) => (vitalityByName.get(`${group?.name ?? ''}`)?.dynamicTargetCount ?? 0) > 0
  );
  const visuallyPosedGroups = playableGroups.filter(
    (group) => vitalityByName.get(`${group?.name ?? ''}`)?.hasVisualPose === true
  );

  const normalizeName = (group) => normalizeVisualAnimationName(group?.name);
  const normalizedPreferredName = normalizeVisualAnimationName(preferredName);
  const idleRank = (group) => {
    const name = normalizeName(group);
    if (name === normalizedPreferredName) return 0;
    // Native character archives often list swim/combat clips before idle.
    // Prefer the no-offset idle clip so root motion cannot displace or explode
    // the character hierarchy while it is standing in the zone editor.
    if (/idle.*nooffset$/i.test(name)) return 1;
    if (/(?:^|[_\-.])idle(?:[_\-.]|$)/i.test(name)) return 2;
    if (/stnd.*nooffset$/i.test(name)) return 3;
    if (/(?:^|[_\-.])stnd(?:[_\-.]|$)/i.test(name)) return 4;
    // P01 is the historical fallback for classic models that genuinely do
    // not contain O01. Keep it ahead of unrelated combat/swim clips without
    // letting it override a neutral idle that is actually available.
    if (name === 'p01') return 5;
    if (/nooffset$/i.test(name)) return 6;
    return 7;
  };
  const preferIdle = (groups) => groups
    .map((group, index) => ({ group, index, rank: idleRank(group) }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map(({ group }) => group);
  const orderedDynamicGroups = preferIdle(dynamicGroups);
  const orderedVisuallyPosedGroups = preferIdle(visuallyPosedGroups);

  // A constant clip can differ from the bind pose and still look valid, but it
  // must not win over a clip that actually changes over time. Otherwise the
  // engine reports a playing animation while the NPC remains frozen.
  return (
    orderedDynamicGroups[0] ??
    orderedVisuallyPosedGroups[0] ??
    null
  );
};

// Classic models use D05. Native EQG files call the collapse CRMP.
export const isDeathClip = name => /^(?:d05|crmp_.*\.ani-nooffset|death|dying)$/i.test(normalizeVisualAnimationName(name));

// Classic archives call walking L01. Prefer an unmounted native EQG
// cycle, with a run (e.g. spiders) or swim for rigs without a walk.
function travelRank(value) {
  const name = normalizeVisualAnimationName(value);
  if (name === 'l01' || /^walk(?:_ba_|$)/.test(name)) return 1;
  if (/^walk_/.test(name) && !name.startsWith('walk_mt_')) return 2;
  if (name === 'l02' || /^runn?(?:_ba_|$)/.test(name)) return 3;
  if (name === 'l09' || /^swim(?:_ba_|$)/.test(name)) return 4;
  return 0;
}

export function liveWalkClips(groups) {
  return groups.filter(group => travelRank(group.name) && group.to > group.from &&
    inspectAnimationGroupVitality(group).dynamicTargetCount)
    .sort((a, b) => travelRank(a.name) - travelRank(b.name));
}

// Compact json.accessors down to only accessors referenced by geometry, skins,
// and the retained Live animation clips. Leaves BIN chunk byte offsets intact
// so restoring fullClips + fullAccessors on fallback is lossless.
function compactRetainedAccessors(json) {
  const original = json.accessors;
  if (!original?.length) return null;
  const map = new Map();
  const compacted = [];
  const remap = idx => {
    if (!Number.isInteger(idx) || idx < 0 || idx >= original.length) return idx;
    let next = map.get(idx);
    if (next === undefined) {
      next = compacted.length;
      map.set(idx, next);
      compacted.push(original[idx]);
    }
    return next;
  };
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      if (prim.indices !== undefined) prim.indices = remap(prim.indices);
      if (prim.attributes) {
        for (const key of Object.keys(prim.attributes)) {
          prim.attributes[key] = remap(prim.attributes[key]);
        }
      }
      for (const target of prim.targets ?? []) {
        for (const key of Object.keys(target)) target[key] = remap(target[key]);
      }
    }
  }
  for (const skin of json.skins ?? []) {
    if (skin.inverseBindMatrices !== undefined) {
      skin.inverseBindMatrices = remap(skin.inverseBindMatrices);
    }
  }
  const clonedAnimations = (json.animations ?? []).map(anim => ({
    ...anim,
    samplers: (anim.samplers ?? []).map(sampler => ({
      ...sampler,
      input: remap(sampler.input),
      output: remap(sampler.output),
    })),
  }));
  if (compacted.length >= original.length) return null;
  json.animations = clonedAnimations;
  json.accessors = compacted;
  return { original, map };
}

// Live bakes poses once per appearance. Skip decoding combat and
// emote tracks before Babylon allocates their keyframes.
// Keep the pose, idle and fallback candidates used by zoneSpawnCloneOptions.
// Return true only if the loader will have to verify a reduced set.
export function retainLivePoseClips({ json }, snapshot = null) {
  const clips = json.animations;
  if (!clips?.length) return false;
  const classic = clips.some(clip => /^o01$/i.test(clip.name)) &&
    clips.some(clip => POSE_ANIMATION_PATTERN.test(clip.name));
  const eqg = clips.some(clip => /^idle_.*\.ani-nooffset$/i.test(clip.name)) &&
    clips.some(clip => /^stnd_.*\.ani-nooffset$/i.test(clip.name));
  if (!classic && !eqg) return false;
  const fallback = clips.find(clip => /^p04$/i.test(clip.name)) ??
    clips.find(clip => !POSE_ANIMATION_PATTERN.test(clip.name));
  const retained = clips.filter(clip =>
    clip === fallback || POSE_ANIMATION_PATTERN.test(clip.name) ||
    isNeutralIdleAnimationName(clip.name) || isDeathClip(clip.name) || travelRank(clip.name) || /^p01$/i.test(clip.name)
  );
  if (retained.length >= clips.length) return false;
  if (snapshot) {
    snapshot.clips = clips;
    snapshot.accessors = json.accessors;
  }
  json.animations = retained;
  const compacted = compactRetainedAccessors(json);
  if (snapshot && compacted) {
    // Save remapped inverse so fallback can restore original indices cleanly.
    snapshot.remapped = compacted.map;
  }
  return true;
}

export async function loadLivePoseContainer(load, isStale, fullSnapshot, reloadFull) {
  // Hydrated GLBs may already be filtered (and optionally binary-compacted).
  // Self-contained ones still use the loader hook.
  let reduced = !!fullSnapshot;
  const container = await load(fullSnapshot ? undefined : data => { reduced = retainLivePoseClips(data); });
  if (!reduced) return container;

  // Only a moving idle is guaranteed to outrank every omitted clip in
  // selectPreferredVisualAnimationGroup. Some rigs have static IDLE/STND
  // tracks. Reuse the original GLB bytes for those rigs' full selection.
  if (container.animationGroups.some(group =>
    isNeutralIdleAnimationName(group.name) &&
    inspectAnimationGroupVitality(group).dynamicTargetCount > 0
  )) return container;
  container.dispose();
  if (isStale()) return null;
  if (fullSnapshot?.binCompacted && reloadFull) return reloadFull();
  if (!fullSnapshot) return load();
  // Support both legacy array form and snapshot object form.
  const clips = Array.isArray(fullSnapshot) ? fullSnapshot : fullSnapshot.clips;
  const accessors = Array.isArray(fullSnapshot) ? null : fullSnapshot.accessors;
  const remapped = Array.isArray(fullSnapshot) ? null : fullSnapshot.remapped;
  return load(({ json }) => {
    json.animations = clips;
    if (accessors && remapped) {
      const reverse = new Array(remapped.size);
      for (const [origIdx, newIdx] of remapped) reverse[newIdx] = origIdx;
      for (const mesh of json.meshes ?? []) {
        for (const prim of mesh.primitives ?? []) {
          if (prim.indices !== undefined) prim.indices = reverse[prim.indices] ?? prim.indices;
          if (prim.attributes) {
            for (const key of Object.keys(prim.attributes)) {
              prim.attributes[key] = reverse[prim.attributes[key]] ?? prim.attributes[key];
            }
          }
          for (const target of prim.targets ?? []) {
            for (const key of Object.keys(target)) target[key] = reverse[target[key]] ?? target[key];
          }
        }
      }
      for (const skin of json.skins ?? []) {
        if (skin.inverseBindMatrices !== undefined) {
          skin.inverseBindMatrices = reverse[skin.inverseBindMatrices] ?? skin.inverseBindMatrices;
        }
      }
      json.accessors = accessors;
    }
  });
}

// A zone instance only plays its chosen idle. Clone that clip, the authored
// pose and the neutral fallback used by applyNeutralSkeletonPose. Keep all
// idle candidates for the animation checks. The source container stays intact
// for model review, animation donors and selection-time promotion.
// Edit, corpses and moving bodies retain different clips. Weak keys let the
// predicates and their animation groups go with the source zone or archive.
const zoneCloneOptions = Array.from({ length: 4 }, () => new WeakMap());

export function zoneSpawnCloneOptions(container, corpse = false, walk = false) {
  const groups = container.animationGroups;
  if (!groups?.length || container.__spirePreviewAnimationDonor?.donorContainer) {
    return undefined;
  }
  const cache = zoneCloneOptions[(corpse ? 1 : 0) | (walk ? 2 : 0)];
  if (cache.has(groups)) return cache.get(groups);
  const preferred = selectPreferredVisualAnimationGroup(groups);
  if (!preferred) {
    // Leave unfamiliar or pose-only rigs to the existing full pose checks.
    cache.set(groups, undefined);
    return undefined;
  }
  const playable = groups.filter((group) =>
    !POSE_ANIMATION_PATTERN.test(group.name) && group.targetedAnimations?.length
  );
  const fallback = playable.find((group) => normalizeVisualAnimationName(group.name) === 'p04') ?? playable[0];
  // A dynamic walk can still have invalid bounds when sampled. Keep the
  // other travel clips on this temporary rig until a cycle succeeds.
  const omitted = new Set(playable.filter((group) =>
    group !== preferred && group !== fallback && !isNeutralIdleAnimationName(group.name) &&
    !(walk && travelRank(group.name)) && !(corpse && isDeathClip(group.name))
  ));
  // Babylon applies this predicate to meshes and skeletons too. Exclude
  // only animation group objects from this exact asset.
  const options = omitted.size ? { predicate: (asset) => !omitted.has(asset) } : undefined;
  cache.set(groups, options);
  return options;
}

const normalizeAnimationTargetName = (value) =>
  `${value ?? ''}`.replace(/^Clone of /, '').trim().toLowerCase();

export const retargetDetachedAnimationTargets = (
  animationGroups = [],
  instantiatedNodes = []
) => {
  const nodes = instantiatedNodes.filter(Boolean);
  const nodeSet = new Set(nodes);
  const nodesByName = new Map();
  for (const node of nodes) {
    const name = normalizeAnimationTargetName(node?.name);
    if (!name) continue;
    const candidates = nodesByName.get(name) ?? [];
    candidates.push(node);
    nodesByName.set(name, candidates);
  }

  let detachedTargetCount = 0;
  let retargetedTargetCount = 0;
  let unresolvedTargetCount = 0;
  for (const group of animationGroups) {
    for (const targetedAnimation of group?.targetedAnimations ?? []) {
      if (nodeSet.has(targetedAnimation?.target)) {
        continue;
      }
      detachedTargetCount++;
      const targetName = normalizeAnimationTargetName(
        targetedAnimation?.target?.name
      );
      const candidates = nodesByName.get(targetName) ?? [];
      if (candidates.length !== 1) {
        unresolvedTargetCount++;
        continue;
      }
      targetedAnimation.target = candidates[0];
      retargetedTargetCount++;
    }
  }

  return {
    detachedTargetCount,
    retargetedTargetCount,
    unresolvedTargetCount,
  };
};
