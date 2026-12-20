import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useZoneEdits } from './use-zone-edits';
import { renderFrame } from '../../viewer/helpers/renderFrame';
import { useMainContext } from '../main/context';
import {
  getRenderableDoors,
  loadDoorsForZone,
  normalizeZoneVersion,
} from '../spire/door-loader';
import {
  CAMERA_FLY_SPEED_DEFAULT,
  CAMERA_FLY_SPEED_MIN,
  clampFlySpeed,
} from '../../viewer/common/cameraSettings';

const ZoneContext = React.createContext({});
export const useZoneContext = () => React.useContext(ZoneContext);

const isPreviewValidationEnabled = () => {
  if (typeof window === 'undefined' || !window.__spireSagePreview) {
    return false;
  }
  const params = new URLSearchParams(window.location.search);
  return params.has('sageValidation') || params.has('sageValidateZones');
};

const runMovementProbe = (gameController) => {
  if (!isPreviewValidationEnabled()) {
    return null;
  }
  const cameraController = gameController?.CameraController;
  const camera = cameraController?.camera;
  if (!camera?.position) {
    return null;
  }

  const before = camera.position.clone();
  const originalSpeed = camera.speed;
  const testSpeed = clampFlySpeed(
    Math.max(CAMERA_FLY_SPEED_DEFAULT, Number(originalSpeed) + 1)
  );
  gameController?.ZoneController?.setFlySpeed?.(testSpeed);
  const appliedSpeed = camera.speed;
  cameraController.movementKeys.add('forward');
  cameraController.applyKeyboardMovement(1);
  cameraController.movementKeys.delete('forward');
  cameraController.stopCameraMotion();
  const after = camera.position.clone();
  camera.position.copyFrom(before);
  gameController?.ZoneController?.setFlySpeed?.(originalSpeed);

  return {
    before: { x: before.x, y: before.y, z: before.z },
    after : { x: after.x, y: after.y, z: after.z },
    appliedSpeed,
    distance: after.subtract(before).length(),
    originalSpeed,
    restoredSpeed: camera.speed,
    speed: camera.speed,
    speedSettingApplied: Math.abs(appliedSpeed - testSpeed) < 0.001,
    testSpeed,
    effectiveSpeed: window.__spireSageCameraStats?.effectiveSpeed ?? null,
  };
};

const wait = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

const hasBoundaryMaterial = (material) => {
  if (!material) {
    return false;
  }

  const materialName = `${material.name ?? ''}`;
  return (
    /^m000\d+$/i.test(materialName) ||
    material.metadata?.gltf?.extras?.boundary === true ||
    material.metadata?.extras?.boundary === true
  );
};

const hasPassThroughMaterial = (material) => {
  if (!material) {
    return false;
  }

  return (
    material.metadata?.gltf?.extras?.passThrough === true ||
    material.metadata?.extras?.passThrough === true
  );
};

const hasHiddenZoneMaterial = (material) => {
  if (!material) {
    return false;
  }
  if (hasBoundaryMaterial(material) || hasPassThroughMaterial(material)) {
    return true;
  }
  return material.subMaterials?.some?.(hasHiddenZoneMaterial) === true;
};

const isActiveBoundaryMesh = (mesh) => {
  if (!mesh || mesh.isDisposed?.() || mesh._isDisposed) {
    return false;
  }
  if (
    mesh.isEnabled?.() === false ||
    mesh.isVisible === false ||
    mesh.visibility === 0
  ) {
    return false;
  }

  const meshName = `${mesh.name ?? ''}`;
  if (/^m000\d+/i.test(meshName) || /-boundary$/i.test(meshName)) {
    return true;
  }

  const material = mesh.material;
  if (hasBoundaryMaterial(material)) {
    return true;
  }
  return material?.subMaterials?.some?.(hasBoundaryMaterial) === true;
};

const collectSpawnVisualStats = async (gameController, isCurrent) => {
  if (!isPreviewValidationEnabled()) {
    return null;
  }

  const spawnController = gameController?.SpawnController;
  if (typeof spawnController?.collectSpawnVisualStats !== 'function') {
    return null;
  }

  // Large cities can finish their spawn graph before the last shared texture
  // has decoded. Keep this validation-only wait bounded, and require several
  // consecutive clean observations so a single transient frame cannot pass.
  const deadline = Date.now() + 30000;
  const requiredStableReadyPolls = 3;
  const settleStartedAt = Date.now();
  let pollCount = 0;
  let stableReadyPolls = 0;
  let visualStats = null;
  do {
    try {
      // Validation runs while the normal render loop is paused by loading.
      // Render explicitly so late textures can upload and animations advance.
      renderFrame(gameController.currentScene);
    } catch (_error) {}
    await wait(250);
    if (!isCurrent()) {
      return null;
    }
    pollCount++;
    visualStats = spawnController.collectSpawnVisualStats();
    const transientTexturesReady =
      visualStats.pendingTextureCount === 0 &&
      (visualStats.appearanceTexturePendingCount ?? 0) === 0;
    // Terminal correctness failures cannot heal with time. Report them after
    // textures settle instead of burning the entire timeout on every bad pose,
    // fallback, or nameplate so QA remains fast and actionable.
    if (transientTexturesReady) {
      stableReadyPolls++;
    } else {
      stableReadyPolls = 0;
    }
    if (stableReadyPolls >= requiredStableReadyPolls) {
      break;
    }
  } while (Date.now() < deadline);

  if (visualStats) {
    visualStats.validationSettle = {
      elapsedMs: Date.now() - settleStartedAt,
      pollCount,
      requiredStableReadyPolls,
      stableReadyPolls,
      timedOut: stableReadyPolls < requiredStableReadyPolls,
      pendingTextureCount: visualStats.pendingTextureCount,
      appearanceTexturePendingCount:
        visualStats.appearanceTexturePendingCount ?? 0,
    };
    // Static/native-pose spawns do not need an expensive deterministic frame
    // seek. The visual inventory is the authoritative classifier used by the
    // validation result below, so avoid walking thousands of matrices when it
    // reports that the zone has no animated skeleton spawns.
    visualStats.runtimeAnimation =
      Number(visualStats.animatedSkeletonSpawnCount ?? 0) > 0
        ? await collectRuntimeAnimationProbe(gameController)
        : null;
  }
  return visualStats;
};

const getPlayingSpawnAnimationProbes = (gameController) => {
  const spawnController = gameController?.SpawnController;
  const probes = [];
  const observedModelAssets = new Set();
  for (const [spawnId, spawn] of Object.entries(spawnController?.spawns ?? {})) {
    const playingGroups = (spawn.animationGroups ?? []).filter(
      (group) =>
        group?.targetedAnimations?.length > 0 &&
        !spawnController.isPoseAnimationGroup(group) &&
        spawnController.isAnimationGroupPlaying(group)
    );
    if (playingGroups.length === 0) {
      continue;
    }
    if (spawnController.isTPoseValidationExcludedModel(spawn.modelName)) {
      continue;
    }
    // Every instance of one resolved asset receives the same deterministic
    // preferred clip. Babylon appends instance-specific suffixes to cloned
    // AnimationGroup names, so a model+group-name key accidentally probes all
    // hundreds of clones. Per-instance play state is already counted above;
    // expensive frame seeking only needs one representative per source asset.
    const modelAssetKey = `${
      spawn.resolvedModelAsset ??
      spawn.loadedModelVariation ??
      spawn.modelName ??
      'unknown'
    }`.toLowerCase();
    if (observedModelAssets.has(modelAssetKey)) {
      continue;
    }
    observedModelAssets.add(modelAssetKey);
    probes.push({ spawnId, spawn, group: playingGroups[0] });
  }
  return probes;
};

const collectSpawnPlacementStats = (gameController, spawnPoints = []) => {
  const spawnController = gameController?.SpawnController;
  const tolerance = 0.25;
  const stats = {
    expectedCount          : 0,
    skippedNoNpcType       : 0,
    snappedToFloorCount    : 0,
    loadedCount            : 0,
    missingVisualCount     : 0,
    nonFinitePlacementCount: 0,
    positionMismatchCount  : 0,
    staleReferenceCount    : 0,
    samples                : [],
  };

  for (const sourceSpawn of spawnPoints) {
    if (!sourceSpawn.spawnentries?.some((entry) => entry?.npc_type)) {
      stats.skippedNoNpcType++;
      continue;
    }
    stats.expectedCount++;
    const spawnId = sourceSpawn?.id ?? sourceSpawn?.__spireSpawnId;
    const visual = spawnController?.spawns?.[spawnId];
    if (!visual?.rootNode || visual.rootNode.isDisposed?.()) {
      stats.missingVisualCount++;
      if (stats.samples.length < 10) {
        stats.samples.push({ spawnId, issue: 'missing-visual' });
      }
      continue;
    }

    stats.loadedCount++;
    // Validate the placement independently of the current animation frame.
    // Floor contact is measured separately in collectSpawnVisualStats.
    const metadata = visual.rootNode.metadata;
    if (Number.isFinite(metadata?.zoneGroundY) &&
        Math.abs(metadata.zoneGroundY - sourceSpawn.z) > tolerance) {
      stats.snappedToFloorCount++;
    }
    const expected = {
      x: Number(sourceSpawn.y),
      y: Number(sourceSpawn.z),
      z: Number(sourceSpawn.x),
    };
    const actual = {
      x: Number(visual.rootNode.position?.x),
      y: Number(visual.rootNode.position?.y) - Number(metadata?.groundOffsetY ?? 0),
      z: Number(visual.rootNode.position?.z),
    };
    const finite = [...Object.values(expected), ...Object.values(actual)]
      .every(Number.isFinite);
    const deltas = {
      x: Math.abs(actual.x - expected.x),
      y: Math.abs(actual.y - expected.y),
      z: Math.abs(actual.z - expected.z),
    };
    const positionMismatch = finite && Object.values(deltas)
      .some((delta) => delta > tolerance);
    const reference = visual.spawnEntry ?? visual.rootNode.metadata?.spawn;
    const staleReference =
      Number(reference?.x) !== Number(sourceSpawn.x) ||
      Number(reference?.y) !== Number(sourceSpawn.y) ||
      Number(reference?.z) !== Number(sourceSpawn.z);

    stats.nonFinitePlacementCount += finite ? 0 : 1;
    stats.positionMismatchCount += positionMismatch ? 1 : 0;
    stats.staleReferenceCount += staleReference ? 1 : 0;
    if ((!finite || positionMismatch || staleReference) && stats.samples.length < 10) {
      stats.samples.push({
        spawnId,
        issue: !finite
          ? 'non-finite-placement'
          : positionMismatch
            ? 'position-mismatch'
            : 'stale-reference',
        actual,
        deltas,
        expected,
        reference: reference
          ? { x: reference.x, y: reference.y, z: reference.z }
          : null,
      });
    }
  }

  stats.pass =
    stats.loadedCount === stats.expectedCount &&
    stats.missingVisualCount === 0 &&
    stats.nonFinitePlacementCount === 0 &&
    stats.positionMismatchCount === 0 &&
    stats.staleReferenceCount === 0;
  return stats;
};

const captureSpawnAnimationPose = (spawn, animationGroup) => {
  const root = spawn?.rootNode;
  const nodes = [root, ...(root?.getDescendants?.(false) ?? [])].filter(Boolean);
  const nodeSet = new Set(nodes);
  const meshes = nodes.filter(
    (node) => typeof node?.getTotalVertices === 'function' && node.getTotalVertices() > 0
  );
  const skeletons = new Set([
    ...(spawn?.instanceContainer?.skeletons ?? []),
    ...(spawn?.skeletons ?? []),
    root?.skeleton,
    ...meshes.map((mesh) => mesh?.skeleton),
  ].filter(Boolean));
  const values = [];
  let nonFiniteMatrixCount = 0;
  const append = (matrix) => {
    for (const value of Array.from(matrix ?? [])) {
      if (Number.isFinite(value)) values.push(Number(value));
      else {
        values.push(null);
        nonFiniteMatrixCount++;
      }
    }
  };
  for (const skeleton of skeletons) {
    skeleton.computeAbsoluteTransforms?.();
    for (const bone of skeleton?.bones ?? []) {
      append(bone?.getFinalMatrix?.()?.m ?? bone?._finalMatrix?.m);
    }
  }
  const targets = new Set();
  for (const targetedAnimation of animationGroup?.targetedAnimations ?? []) {
    const target = targetedAnimation?.target;
    if (!target || targets.has(target)) continue;
    targets.add(target);
    if (typeof target.getFinalMatrix === 'function') {
      append(target.getFinalMatrix()?.m ?? target?._finalMatrix?.m);
    } else if (nodeSet.has(target) && typeof target.getWorldMatrix === 'function') {
      target.computeWorldMatrix?.(true);
      append(target.getWorldMatrix()?.m);
    }
  }
  return { values, nonFiniteMatrixCount, targetCount: targets.size };
};

const collectRuntimeAnimationProbe = async (gameController) => {
  const scene = gameController?.currentScene;
  const probes = getPlayingSpawnAnimationProbes(gameController);
  const frameFractions = [0.1, 0.37, 0.63, 0.9];
  const samples = [];
  let movingSpawnCount = 0;
  let stationaryAnimatedSpawnCount = 0;
  let nonFiniteMatrixCount = 0;
  for (const { spawnId, spawn, group } of probes) {
    const from = Number(group?.from ?? 0);
    const to = Number(group?.to ?? from);
    const previousFrame = Number(
      group?._animatables?.[0]?.masterFrame ??
      group?._animatables?.[0]?.currentFrame ??
      from
    );
    const poses = [];
    // Seeking is synchronous and works on paused groups too. A group can
    // be started but suspended because its actor is outside the viewport.
    // Leave playback alone and restore the measured pose even on failure.
    const seek = (frame) => {
      group.goToFrame?.(frame);
      spawn.synchronizeSkeletonPose?.({ refreshBounds: false });
    };
    try {
      for (const fraction of frameFractions) {
        seek(from + ((to - from) * fraction));
        poses.push(captureSpawnAnimationPose(spawn, group));
      }
    } finally {
      seek(previousFrame);
    }
    const baseline = poses[0]?.values ?? [];
    let maxMatrixDelta = 0;
    let changedValueCount = 0;
    for (const pose of poses) {
      nonFiniteMatrixCount += pose.nonFiniteMatrixCount;
      if (pose.values.length !== baseline.length) continue;
      for (let index = 0; index < baseline.length; index++) {
        const startValue = baseline[index];
        const endValue = pose.values[index];
        if (!Number.isFinite(startValue) || !Number.isFinite(endValue)) continue;
        const delta = Math.abs(endValue - startValue);
        maxMatrixDelta = Math.max(maxMatrixDelta, delta);
        changedValueCount += delta > 0.00001 ? 1 : 0;
      }
    }
    const moving = maxMatrixDelta > 0.00001 && changedValueCount > 0;
    movingSpawnCount += moving ? 1 : 0;
    stationaryAnimatedSpawnCount += moving ? 0 : 1;
    const poseNonFiniteCount = poses.reduce(
      (total, pose) => total + pose.nonFiniteMatrixCount,
      0
    );
    if ((!moving || poseNonFiniteCount > 0) && samples.length < 10) {
      samples.push({
        spawnId,
        modelName: spawn.modelName ?? 'unknown',
        groupName: group?.name ?? null,
        frameCount: poses.length,
        valueCount: baseline.length,
        targetCount: poses[0]?.targetCount ?? 0,
        maxMatrixDelta,
        changedValueCount,
        nonFiniteMatrixCount: poseNonFiniteCount,
      });
    }
  }
  try {
    renderFrame(scene);
  } catch (_error) {}
  return {
    mode: 'deterministic-frame-seek',
    probeStrategy: 'one-per-resolved-model-asset',
    frameFractions,
    probedSpawnCount: probes.length,
    movingSpawnCount,
    stationaryAnimatedSpawnCount,
    nonFiniteMatrixCount,
    samples,
  };
};

const getMaterialSlots = (material) => {
  if (!material) {
    return [];
  }
  if (material.subMaterials?.length) {
    return material.subMaterials.filter(Boolean);
  }
  return [material];
};

const getMaterialTextures = (material) => {
  if (!material) {
    return [];
  }

  const textures = [];
  const addTexture = (texture) => {
    if (texture && !textures.includes(texture)) {
      textures.push(texture);
    }
  };

  addTexture(material.albedoTexture);
  addTexture(material._albedoTexture);
  addTexture(material.diffuseTexture);
  addTexture(material._diffuseTexture);
  addTexture(material.emissiveTexture);
  addTexture(material._emissiveTexture);

  const activeTextures =
    typeof material.getActiveTextures === 'function'
      ? material.getActiveTextures()
      : [];
  activeTextures.forEach(addTexture);

  return textures;
};

const isTextureReady = (texture) => {
  if (!texture) {
    return false;
  }
  if (typeof texture.isReady === 'function') {
    return texture.isReady();
  }
  if (typeof texture.isReady === 'boolean') {
    return texture.isReady;
  }
  if (typeof texture._texture?.isReady === 'boolean') {
    return texture._texture.isReady;
  }
  return true;
};

const getDoorModelName = (mesh) => {
  if (mesh.metadata?.doorModelName) {
    return `${mesh.metadata.doorModelName}`.toLowerCase();
  }
  const dataReferenceName = mesh.dataReference?.name;
  if (dataReferenceName) {
    return `${dataReferenceName}`.toLowerCase();
  }
  return `${mesh.name ?? ''}`.replace(/_\d+$/i, '').toLowerCase();
};

const collectDoorVisualStatsNow = (gameController) => {
  const doorNode = gameController?.ZoneController?.doorNode;
  const doorMeshes = (doorNode?.getChildMeshes?.(false) ?? []).filter(isVisibleMesh);
  const stats = {
    doorMeshCount: doorMeshes.length,
    materialSlotCount: 0,
    texturedSlotCount: 0,
    readyTextureCount: 0,
    pendingTextureCount: 0,
    fallbackTextureCount: 0,
    tinyTextureCount: 0,
    onePixelTextureCount: 0,
    texturelessDoorCount: 0,
    texturelessSamples: [],
    pendingTextureSamples: [],
    fallbackTextureSamples: [],
    tinyTextureSamples: [],
    onePixelTextureSamples: [],
  };

  for (const mesh of doorMeshes) {
    const modelName = getDoorModelName(mesh);
    const missingModelTextures =
      window.__spireSageMissingModelTextures?.[`/eq/objects/${modelName}.glb`] ?? [];
    if (missingModelTextures.length > 0) {
      stats.fallbackTextureCount += missingModelTextures.length;
      if (stats.fallbackTextureSamples.length < 10) {
        stats.fallbackTextureSamples.push({
          mesh: mesh.name,
          modelName,
          textures: missingModelTextures.slice(0, 12),
        });
      }
    }

    const materialSlots = getMaterialSlots(mesh.material);
    let doorTexturedSlots = 0;
    stats.materialSlotCount += materialSlots.length;

    for (const material of materialSlots) {
      const textures = getMaterialTextures(material);
      if (textures.length === 0) {
        continue;
      }

      doorTexturedSlots++;
      stats.texturedSlotCount++;
      for (const texture of textures) {
        if (isTextureReady(texture)) {
          stats.readyTextureCount++;
        } else {
          const size = texture.getSize?.() ?? {};
          const internalTexture =
            texture.getInternalTexture?.() ?? texture._texture ?? null;
          stats.pendingTextureCount++;
          if (stats.pendingTextureSamples.length < 10) {
            stats.pendingTextureSamples.push({
              mesh: mesh.name,
              modelName,
              material: material.name,
              texture: texture.name ?? texture.url,
              width: Number(size.width ?? internalTexture?.width ?? 0),
              height: Number(size.height ?? internalTexture?.height ?? 0),
              hasInternalTexture: Boolean(internalTexture),
              internalReady: internalTexture?.isReady ?? null,
              loadingError: internalTexture?._loadingError ?? null,
            });
          }
        }

        const size = texture.getSize?.();
        const width = Number(size?.width ?? 0);
        const height = Number(size?.height ?? 0);
        const textureSample = {
          mesh: mesh.name,
          modelName,
          material: material.name,
          texture : texture.name ?? texture.url,
          width,
          height,
        };
        if ((width > 0 && width <= 8) || (height > 0 && height <= 8)) {
          stats.tinyTextureCount++;
          if (stats.tinyTextureSamples.length < 10) {
            stats.tinyTextureSamples.push(textureSample);
          }
        }
        if ((width > 0 && width <= 1) || (height > 0 && height <= 1)) {
          stats.onePixelTextureCount++;
          if (stats.onePixelTextureSamples.length < 10) {
            stats.onePixelTextureSamples.push(textureSample);
          }
        }
      }
    }

    if (materialSlots.length > 0 && doorTexturedSlots === 0) {
      stats.texturelessDoorCount++;
      if (stats.texturelessSamples.length < 10) {
        stats.texturelessSamples.push({
          mesh: mesh.name,
          modelName,
          materials: materialSlots.map((material) => material.name),
        });
      }
    }
  }

  return stats;
};

const collectDoorVisualStats = async (gameController, expectedDoorCount, isCurrent) => {
  if (!isPreviewValidationEnabled()) {
    return null;
  }

  const deadline = Date.now() + 5000;
  let visualStats = null;
  do {
    await wait(250);
    if (!isCurrent()) {
      return null;
    }
    visualStats = collectDoorVisualStatsNow(gameController);
    const doorCountReady =
      expectedDoorCount === 0 || visualStats.doorMeshCount >= expectedDoorCount;
    const texturesReady =
      visualStats.texturelessDoorCount === 0 &&
      visualStats.pendingTextureCount === 0 &&
      visualStats.fallbackTextureCount === 0 &&
      visualStats.onePixelTextureCount === 0 &&
      (expectedDoorCount === 0 || visualStats.texturedSlotCount > 0);
    if (doorCountReady && texturesReady) {
      return visualStats;
    }
  } while (Date.now() < deadline);

  return visualStats;
};

const getMaterialNames = (material) => {
  if (!material) {
    return [];
  }
  if (material.subMaterials?.length) {
    return material.subMaterials
      .map((subMaterial) => subMaterial?.name)
      .filter(Boolean)
      .slice(0, 48);
  }
  return material.name ? [material.name] : [];
};

const isVisibleMesh = (mesh) => {
  if (!mesh || mesh.isDisposed?.() || mesh._isDisposed) {
    return false;
  }
  if (
    mesh.isEnabled?.(true) === false ||
    mesh.isEnabled?.() === false ||
    mesh.isVisible === false ||
    mesh.visibility === 0
  ) {
    return false;
  }
  if (mesh.name === 'skyBox' || mesh.id === 'skyBox') {
    return false;
  }
  return typeof mesh.getTotalVertices !== 'function' || mesh.getTotalVertices() > 0;
};

const findRootNode = (node) => {
  let current = node;
  while (current?.parent) {
    current = current.parent;
  }
  return current ?? node;
};

const collectGeometryArtifactStats = (gameController) => {
  if (!isPreviewValidationEnabled()) {
    return null;
  }

  const meshes = gameController?.currentScene?.meshes ?? [];
  const oversizedMeshes = [];
  const hiddenMaterialLeaks = [];
  for (const mesh of meshes) {
    if (!isVisibleMesh(mesh)) {
      continue;
    }

    if (hasHiddenZoneMaterial(mesh.material)) {
      hiddenMaterialLeaks.push({
        id: mesh.id,
        name: mesh.name,
        materialNames: getMaterialNames(mesh.material),
      });
    }

    let minimumWorld = null;
    let maximumWorld = null;
    try {
      mesh.computeWorldMatrix?.(true);
      mesh.refreshBoundingInfo?.(true, true);
      const boundingBox = mesh.getBoundingInfo?.()?.boundingBox;
      minimumWorld = boundingBox?.minimumWorld;
      maximumWorld = boundingBox?.maximumWorld;
    } catch (_e) {
      continue;
    }
    if (!minimumWorld || !maximumWorld) {
      continue;
    }

    // Babylon uses sentinel bounds for meshes whose geometry is intentionally
    // deferred or absent. They cannot be measured, so they are not evidence of
    // an oversized rendered artifact.
    if (
      !Number.isFinite(minimumWorld.x) ||
      !Number.isFinite(minimumWorld.y) ||
      !Number.isFinite(minimumWorld.z) ||
      !Number.isFinite(maximumWorld.x) ||
      !Number.isFinite(maximumWorld.y) ||
      !Number.isFinite(maximumWorld.z) ||
      maximumWorld.x < minimumWorld.x ||
      maximumWorld.y < minimumWorld.y ||
      maximumWorld.z < minimumWorld.z
    ) {
      continue;
    }
    const maxDimension = Math.max(
      maximumWorld.x - minimumWorld.x,
      maximumWorld.y - minimumWorld.y,
      maximumWorld.z - minimumWorld.z
    );
    if (maxDimension < 1200) {
      continue;
    }

    const rootNode = findRootNode(mesh);
    oversizedMeshes.push({
      id: mesh.id,
      name: mesh.name,
      parentId: mesh.parent?.id ?? null,
      parentName: mesh.parent?.name ?? null,
      rootId: rootNode?.id ?? null,
      rootName: rootNode?.name ?? null,
      materialNames: getMaterialNames(mesh.material),
      maxDimension,
      min: {
        x: minimumWorld.x,
        y: minimumWorld.y,
        z: minimumWorld.z,
      },
      max: {
        x: maximumWorld.x,
        y: maximumWorld.y,
        z: maximumWorld.z,
      },
      spawnModel: mesh.babylonSpawn?.modelName ?? rootNode?.babylonSpawn?.modelName ?? null,
      spawnName:
        mesh.babylonSpawn?.spawn?.name ??
        rootNode?.babylonSpawn?.spawn?.name ??
        rootNode?.metadata?.spawn?.name ??
        null,
      hiddenBoundary:
        mesh.metadata?.hiddenBoundary === true ||
        rootNode?.metadata?.hiddenBoundary === true,
      metadataKeys: Object.keys(mesh.metadata ?? {}).slice(0, 12),
      rootMetadataKeys: Object.keys(rootNode?.metadata ?? {}).slice(0, 12),
      visibility: mesh.visibility,
      isVisible: mesh.isVisible,
      enabled: mesh.isEnabled?.(true) ?? mesh.isEnabled?.() ?? null,
    });
  }

  oversizedMeshes.sort((a, b) => b.maxDimension - a.maxDimension);
  const oversizedSpawnMeshes = oversizedMeshes.filter(
    (mesh) => mesh.spawnModel || mesh.spawnName
  );
  return {
    hiddenMaterialLeakCount: hiddenMaterialLeaks.length,
    hiddenMaterialLeaks: hiddenMaterialLeaks.slice(0, 20),
    oversizedMeshCount: oversizedMeshes.length,
    oversizedMeshes: oversizedMeshes.slice(0, 40),
    oversizedSpawnMeshCount: oversizedSpawnMeshes.length,
    oversizedSpawnMeshes: oversizedSpawnMeshes.slice(0, 40),
  };
};

const validViewport = (canvasStats) =>
  !!canvasStats &&
  Math.abs(canvasStats.attributeWidth - canvasStats.innerWidth * canvasStats.devicePixelRatio) <= 1 &&
  Math.abs(canvasStats.attributeHeight - canvasStats.innerHeight * canvasStats.devicePixelRatio) <= 1 &&
  Math.abs((canvasStats.boundsWidth ?? 0) - canvasStats.innerWidth) <= 1 &&
  Math.abs((canvasStats.boundsHeight ?? 0) - canvasStats.innerHeight) <= 1 &&
  canvasStats.cssWidth === '100vw' &&
  canvasStats.cssHeight === '100vh';

const emitZoneValidation = async ({
  selectedZone,
  spawnPoints,
  gridPathPoints,
  loadFailures,
  doorPoints,
  doorLoad,
  gameController,
  isCurrent,
}) => {
  if (typeof window === 'undefined' || !window.__spireSagePreview) {
    return;
  }

  const zoneSpawnsNode = gameController?.currentScene?.getNodeById?.('zone-spawns');
  const sceneChildren = zoneSpawnsNode?.getChildren?.() ?? [];
  const rootIds = sceneChildren
    .filter((child) => child?.metadata?.spawnRoot === true)
    .map((child) => child.id);
  const lodProxyCount = sceneChildren.filter(
    (child) => child?.metadata?.onlyOccluded === false
  ).length;
  const movement = runMovementProbe(gameController);
  const spawnStats = window.__spireSageSpawnStats ?? null;
  const canvasStats = window.__spireSageCanvasStats ?? null;
  const visualStats = await collectSpawnVisualStats(gameController, isCurrent);
  if (!isCurrent()) {
    return;
  }
  const spawnPlacementStats = collectSpawnPlacementStats(
    gameController,
    spawnPoints
  );
  const renderableDoorPoints = Array.isArray(doorLoad?.renderableDoors)
    ? doorLoad.renderableDoors
    : getRenderableDoors(doorPoints);
  const visibleDoorCount = renderableDoorPoints.length;
  const hiddenDoorCount = doorLoad?.invisibleDoors?.length ??
    Math.max(0, doorPoints.length - visibleDoorCount);
  const doorVisualStats = await collectDoorVisualStats(
    gameController,
    visibleDoorCount,
    isCurrent
  );
  if (!isCurrent()) {
    return;
  }
  const geometryStats = collectGeometryArtifactStats(gameController);
  const boundaryMeshes =
    gameController?.currentScene?.meshes?.filter?.(isActiveBoundaryMesh) ?? [];
  const canvasPass = validViewport(canvasStats);
  const movementPass =
    !!movement &&
    Number.isFinite(movement.distance) &&
    movement.speedSettingApplied === true &&
    movement.distance >= CAMERA_FLY_SPEED_MIN &&
    Number(movement.effectiveSpeed ?? 0) >= CAMERA_FLY_SPEED_MIN;
  const recordsPass = loadFailures.length === 0;
  const spawnPass =
    !loadFailures.includes('spawns') && !loadFailures.includes('spawn models') &&
    !!spawnStats &&
    spawnStats.requested > 0 &&
    spawnStats.loaded === spawnStats.requested &&
    rootIds.length === spawnStats.loaded &&
    new Set(rootIds).size === rootIds.length &&
    lodProxyCount === 0 &&
    (spawnStats.missingAssetCount ?? 0) === 0 &&
    (spawnStats.unresolvedModelCount ?? 0) === 0 &&
    (spawnStats.fallbackCount ?? 0) === 0 &&
    spawnPlacementStats.pass;
  const texturePass =
    !!visualStats &&
    visualStats.spawnCount === (spawnStats?.loaded ?? 0) &&
    visualStats.materialSlotCount > 0 &&
    visualStats.texturedSlotCount > 0 &&
    visualStats.texturelessSpawnCount === 0 &&
    visualStats.pendingTextureCount === 0 &&
    (visualStats.appearanceTextureDecodeFailureCount ?? 0) === 0 &&
    (visualStats.belowGroundSpawnCount ?? 0) === 0 &&
    (visualStats.aboveGroundSpawnCount ?? 0) === 0 &&
    (visualStats.onePixelTextureCount ?? 0) === 0 &&
    (visualStats.fallbackTextureCount ?? 0) === 0 &&
    (visualStats.verticallyFlippedHeadTextureCount ?? 0) === 0 &&
    (visualStats.bodyVariantFallbackCount ?? 0) === 0 &&
    (visualStats.secondaryHeadBoneRemapFailureCount ?? 0) === 0;
  const animatedSkeletonSpawnCount = Number(
    visualStats?.animatedSkeletonSpawnCount ?? 0
  );
  const runtimeAnimationPass =
    animatedSkeletonSpawnCount === 0 ||
    (
      !!visualStats?.runtimeAnimation &&
      Number(visualStats.runtimeAnimation.probedSpawnCount ?? 0) > 0 &&
      Number(visualStats.runtimeAnimation.movingSpawnCount ?? 0) ===
        Number(visualStats.runtimeAnimation.probedSpawnCount ?? 0) &&
      Number(visualStats.runtimeAnimation.stationaryAnimatedSpawnCount ?? 0) === 0 &&
      Number(visualStats.runtimeAnimation.nonFiniteMatrixCount ?? 0) === 0
    );
  const animationPass =
    !!visualStats &&
    (
      visualStats.skeletonSpawnCount === 0 ||
      visualStats.animatedSkeletonSpawnCount +
        visualStats.staticPosedSkeletonSpawnCount ===
        visualStats.skeletonSpawnCount
    ) &&
    visualStats.tPoseRiskCount === 0 &&
    (visualStats.motionlessAnimationCount ?? 0) === 0 &&
    (visualStats.excessAnimationGroupCount ?? 0) === 0 &&
    (visualStats.unresolvedAnimationTargetCount ?? 0) === 0 &&
    (visualStats.nonFiniteBoneMatrixCount ?? 0) === 0 &&
    (visualStats.selectedAnimationPromotionFailureCount ?? 0) === 0 &&
      (visualStats.animationBoundsRejectionCount ?? 0) === 0 &&
      (visualStats.animationHeadOrientationRejectionCount ?? 0) === 0 &&
      runtimeAnimationPass &&
    visualStats.nonPlayingAnimationCount === 0;
  const nameplatePass =
    !!visualStats &&
    Number(visualStats.nameplateExpectedCount ?? 0) > 0 &&
    Number(visualStats.nameplateExpectedCount ?? 0) ===
      Number(visualStats.nameplateEligibleSpawnCount ?? 0) &&
    Number(visualStats.nameplateCount ?? 0) ===
      Number(visualStats.nameplateExpectedCount ?? 0) &&
    Number(visualStats.nameplateVisibleCount ?? 0) ===
      Number(visualStats.nameplateExpectedCount ?? 0) &&
    Number(visualStats.nameplateTexturedCount ?? 0) ===
      Number(visualStats.nameplateExpectedCount ?? 0) &&
    Number(visualStats.nameplateAboveModelCount ?? 0) ===
      Number(visualStats.nameplateExpectedCount ?? 0) &&
    Number(visualStats.nameplateFailureCount ?? 0) === 0;
  const boundaryPass =
    gameController?.settings?.importBoundary === true ||
    boundaryMeshes.length === 0;
  const geometryPass =
    (geometryStats?.hiddenMaterialLeakCount ?? 0) === 0 &&
    (geometryStats?.oversizedSpawnMeshCount ?? 0) === 0;
  const sceneDoorCount = doorVisualStats?.doorMeshCount ?? doorLoad?.lifecycle?.sceneDoorCount;
  const doorPass = !loadFailures.includes('doors') && (
    doorPoints.length === 0 ? sceneDoorCount === 0 : (
      doorLoad?.lifecycle?.pass === true &&
      doorLoad.loadedMeshes === visibleDoorCount &&
      (doorLoad?.missingModels?.length ?? 0) === 0 &&
      !!doorVisualStats &&
      doorVisualStats.doorMeshCount === doorLoad.loadedMeshes &&
      (visibleDoorCount === 0 || doorVisualStats.materialSlotCount > 0) &&
      (visibleDoorCount === 0 || doorVisualStats.texturedSlotCount > 0) &&
      doorVisualStats.texturelessDoorCount === 0 &&
      doorVisualStats.pendingTextureCount === 0 &&
      doorVisualStats.fallbackTextureCount === 0 &&
      doorVisualStats.onePixelTextureCount === 0
    )
  );
  const scene = gameController?.currentScene;
  const beforeCollection = window.performance?.memory?.usedJSHeapSize;
  if (window.__spireSageCollectGarbage) {
    await window.__spireSageCollectGarbage();
    if (!isCurrent()) return;
  }
  const performanceMemory = window.performance?.memory;
  const runtimeMemory = performanceMemory
    ? {
      jsHeapBeforeCollectionBytes: window.__spireSageCollectGarbage ? beforeCollection : undefined,
      jsHeapLimitBytes: Number(performanceMemory.jsHeapSizeLimit ?? 0),
      jsHeapTotalBytes: Number(performanceMemory.totalJSHeapSize ?? 0),
      jsHeapUsedBytes: Number(performanceMemory.usedJSHeapSize ?? 0),
    }
    : null;
  const sceneResources = {
    animationGroups: scene?.animationGroups?.length ?? 0,
    geometries: scene?.geometries?.length ?? 0,
    materials: scene?.materials?.length ?? 0,
    meshes: scene?.meshes?.length ?? 0,
    skeletons: scene?.skeletons?.length ?? 0,
    textures: scene?.textures?.length ?? 0,
    transformNodes: scene?.transformNodes?.length ?? 0,
  };
  const report = {
    zone: selectedZone?.short_name ?? null,
    longName: selectedZone?.long_name ?? null,
    requestedSpawns: spawnPoints.length,
    gridPathPoints,
    loadFailures,
    doors: {
      lifecycle    : doorLoad?.lifecycle ?? null,
      loaded       : doorLoad?.loadedMeshes ?? 0,
      hidden       : hiddenDoorCount,
      missingModels: doorLoad?.missingModels ?? [],
      requested    : doorPoints.length,
      visibleRequested: visibleDoorCount,
      visuals      : doorVisualStats,
    },
    canvas: canvasStats,
    camera: window.__spireSageCameraStats ?? null,
    cameraFraming: window.__spireSageCameraFraming ?? null,
    movement,
    spawns: {
      ...(spawnStats ?? {}),
      placement: spawnPlacementStats,
    },
    visuals: visualStats,
    geometry: geometryStats,
    rootNodeCount: rootIds.length,
    rootNodeIdsAreUnique: new Set(rootIds).size === rootIds.length,
    lodProxyCount,
    boundaryMeshCount: boundaryMeshes.length,
    boundaryMeshes: boundaryMeshes.map((mesh) => mesh.name).slice(0, 20),
    sceneMeshCount: sceneResources.meshes,
    sceneResources,
    runtimeMemory,
    pass: {
      canvas    : canvasPass,
      records   : recordsPass,
      movement  : movementPass,
      spawns    : spawnPass,
      textures  : texturePass,
      animations: animationPass,
      nameplates: nameplatePass,
      boundary  : boundaryPass,
      geometry  : geometryPass,
      doors     : doorPass,
      all       : recordsPass && canvasPass && movementPass && spawnPass && texturePass && animationPass &&
        nameplatePass && boundaryPass && geometryPass && doorPass,
    },
    timestamp: new Date().toISOString(),
  };

  window.__spireSageLastZoneValidation = report;
  window.__spireSageValidationReports =
    window.__spireSageValidationReports ?? [];
  window.__spireSageValidationReports.push(report);
  if (!isPreviewValidationEnabled() && window.__spireSageValidationReports.length > 5) {
    window.__spireSageValidationReports.splice(0, window.__spireSageValidationReports.length - 5);
  }
  console.log('[SageValidation] zone-ready', JSON.stringify(report));
  window.dispatchEvent(
    new CustomEvent('spire-sage-zone-validation-ready', { detail: report })
  );
};

async function loadZoneSpawns(Spire, zone) {
  const api = new Spire.SpireApiTypes.Spawn2Api(...Spire.SpireApi.cfg());
  // Each version needs its own zone predicate. A top-level OR for -1 would
  // fetch every shared spawn in the database.
  const versions = [...new Set([normalizeZoneVersion(zone), -1])];
  const batches = await Promise.all(versions.map(async (version) => {
    const query = new Spire.SpireQueryBuilder()
      .where('zone', '=', zone.short_name)
      .where('version', '=', version)
      .includes(['Spawnentries.NpcType', 'Spawngroup'])
      .limit(100000);
    const { data } = await api.listSpawn2s(query.get());
    if (!Array.isArray(data)) {
      throw new Error('Invalid spawn response');
    }
    return data;
  }));
  return [...new Map(batches.flat().map((row) => [row.id, row])).values()];
}

async function loadZoneWaypoints(Spire, zoneId) {
  const points = await Spire.Grid.getById(zoneId);
  if (!Array.isArray(points)) {
    throw new Error('Invalid waypoint response');
  }
  return points;
}

function linkSpawnGrids(spawnPoints, gridPoints) {
  const gridEntriesByGridId = new Map();
  for (const path of gridPoints) {
    if (!path.gridid) {
      continue;
    }
    if (!gridEntriesByGridId.has(path.gridid)) {
      gridEntriesByGridId.set(path.gridid, []);
    }
    gridEntriesByGridId.get(path.gridid).push(path);
  }

  for (const spawn of spawnPoints) {
    const grid = gridEntriesByGridId.get(spawn.pathgrid);
    if (grid?.length) {
      spawn.grid = grid;
    }
  }
}

export const ZoneProvider = ({ children }) => {
  const { selectedZone, Spire, gameController } = useMainContext();
  const [spawns, setSpawnRows] = useState([]);
  // A retry may resume in the same tick as a settled write, before React
  // renders the acknowledged values. Keep the ref and the state in lockstep.
  const spawnRows = useRef(spawns);
  const setSpawns = useCallback((next) => {
    const rows = typeof next === 'function' ? next(spawnRows.current) : next;
    spawnRows.current = rows;
    gameController.SpawnController.syncPendingSpawns?.(rows);
    setSpawnRows(rows);
  }, [gameController]);
  const [doors, setDoors] = useState([]);
  const refreshRunRef = useRef(0);
  const invalidateRefresh = useCallback(() => ++refreshRunRef.current, []);
  const [recordLoad, setRecordLoad] = useState(null);
  const edits = useZoneEdits({ gameController, selectedZone, setSpawns, Spire });
  const { reconcilePlacements } = edits;

  const loadCallback = useCallback(
    async (
      { type, spawn, spawns: batch, npcId, reuseSpawns } = {
        type : 'refresh',
        spawn: null,
      }
    ) => {
      if (type === 'batch') {
        const actors = gameController.SpawnController;
        const scene = gameController.ZoneController.scene;
        await actors.addSpawns(batch, true);
        if (scene !== gameController.ZoneController.scene || scene.isDisposed) return;
        setSpawns(old => [...old, ...batch]);
        if (gameController.settings.showSpawns && batch.some(row => !actors.spawns[row.id])) {
          throw new Error('Missing model');
        }
        return;
      }
      if (type === 'create') {
        if (!spawn) {
          return;
        }
        const actors = gameController.SpawnController;
        await actors.addSpawns([spawn], true);
        setSpawns(s => [...s, spawn]);
        // Batch loading can skip a failed model without throwing. Retry
        // just this actor, preserving the saved row and selected variant.
        const missing = () => npcId != null && gameController.settings.showSpawns &&
          actors.spawns[spawn.id]?.spawnEntry?.npcTypeId !== npcId;
        if (missing()) {
          await actors.updateSpawn(spawn, npcId);
          if (missing()) throw new Error('Could not display the new NPC');
        }
      } else if (type === 'updateSpawn') {
        setSpawns(spawns => spawns.map(s => s.id === spawn.id ? spawn : s));
        await gameController.SpawnController.updateSpawn(spawn);
      } else if (type === 'deleteSpawn') {
        setSpawns(spawns => spawns.filter(s => s.id !== spawn.id));
        await gameController.SpawnController.deleteSpawn(spawn);
      } else if (type === 'refresh') {
        const zoneController = gameController.ZoneController;
        if (!zoneController.zoneLoaded || zoneController.zoneName !== selectedZone.short_name) {
          return;
        }
        const refreshRun = invalidateRefresh();
        const scene = zoneController.scene;
        const generation = zoneController.loadGeneration;
        const isCurrent = () => refreshRun === refreshRunRef.current &&
          zoneController.scene === scene && zoneController.zoneLoaded;
        setRecordLoad(reuseSpawns ? { ...reuseSpawns, failures: [], loadingDoors: true } : null);
        delete window.__spireSageLastZoneValidation;
        const zoneVersion = normalizeZoneVersion(selectedZone);
        const zoneId = Number(selectedZone.zoneidnumber ?? selectedZone.id ?? 0);
        const mayRead = resource => Spire.mayReadZoneData?.(resource) !== false;
        // A skipped read must not reconcile pending placements as an empty result.
        const spawnLoad = reuseSpawns ? spawnRows.current :
          mayRead('spawn_2s') ? loadZoneSpawns(Spire, selectedZone) : null;
        const [spawnResult, gridResult, doorResult] = await Promise.allSettled([
          spawnLoad,
          !reuseSpawns && zoneId > 0 && mayRead('grid_entries') ? loadZoneWaypoints(Spire, zoneId) : null,
          mayRead('doors') ? loadDoorsForZone({
            Spire,
            selectedZone: {
              ...selectedZone,
              version: zoneVersion,
            },
            gameController,
          }) : null,
        ]);

        if (!isCurrent()) {
          return;
        }
        const failures = [];
        for (const [name, result] of [['spawns', spawnResult], ['waypoints', gridResult], ['doors', doorResult]]) {
          if (result.status === 'rejected') {
            failures.push(name);
            console.warn(`Could not load ${name}`, result.reason);
          }
        }

        const spawnPoints =
          spawnResult.status === 'fulfilled' && Array.isArray(spawnResult.value)
            ? spawnResult.value
            : [];
        const waypointsLoaded = reuseSpawns?.waypointsLoaded ??
          (gridResult.status === 'fulfilled' && Array.isArray(gridResult.value));
        const gridPoints = waypointsLoaded && !reuseSpawns ? gridResult.value : [];
        const doorPoints =
          doorResult.status === 'fulfilled' && Array.isArray(doorResult.value?.doors)
            ? doorResult.value.doors
            : [];
        const doorLoad =
          doorResult.status === 'fulfilled'
            ? {
              invisibleDoors : doorResult.value?.invisibleDoors ?? [],
              lifecycle      : doorResult.value?.lifecycle,
              loadedMeshes   : doorResult.value?.loadedMeshes ?? 0,
              missingModels  : doorResult.value?.missingModels ?? [],
              renderableDoors: doorResult.value?.renderableDoors ?? [],
            }
            : {
              invisibleDoors : [],
              loadedMeshes   : 0,
              missingModels  : [],
              renderableDoors: [],
            };
        if (!reuseSpawns && spawnResult.status === 'fulfilled' && Array.isArray(spawnResult.value)) {
          reconcilePlacements('npc', generation);
        }
        if (doorResult.status === 'fulfilled' && !doorResult.value?.cancelled && Array.isArray(doorResult.value?.doors)) {
          reconcilePlacements('door', generation);
        }
        setDoors(doorPoints);
        if (!reuseSpawns) {
          linkSpawnGrids(spawnPoints, gridPoints);
          setSpawns(spawnPoints);
          try {
            await gameController.SpawnController.addSpawns(spawnPoints);
          } catch (error) {
            if (!isCurrent()) {
              return;
            }
            failures.push('spawn models');
            console.warn('Could not display spawns', error);
          }
        }
        if (!isCurrent()) {
          return;
        }
        const gridPathPoints = reuseSpawns?.gridPathPoints ?? gridPoints.length;
        setRecordLoad({ generation: zoneController.loadGeneration, failures, gridPathPoints, waypointsLoaded });
        await emitZoneValidation({
          isCurrent,
          selectedZone,
          spawnPoints : reuseSpawns ? spawnRows.current : spawnPoints,
          gridPathPoints,
          loadFailures: failures,
          doorPoints,
          doorLoad,
          gameController,
        });
      }
    },
    [gameController, selectedZone, Spire, invalidateRefresh, setSpawns, reconcilePlacements]
  );

  useEffect(() => {
    if (
      !Spire ||
      !selectedZone ||
      !gameController
    ) {
      return;
    }
    const zoneController = gameController.ZoneController;
    const skipImmediate =
      zoneController.zoneLoaded &&
      zoneController.zoneName &&
      zoneController.zoneName !== selectedZone.short_name;
    zoneController.addLoadCallback(loadCallback, { skipImmediate });
    return () => {
      invalidateRefresh();
      zoneController.removeLoadCallback(loadCallback);
    };
  }, [gameController, loadCallback, selectedZone, Spire, invalidateRefresh]);

  const retryRecords = useCallback(() => {
    // Keep a healthy population (and its active edits) when just the doors failed.
    const onlyDoors = recordLoad?.failures.length === 1 && recordLoad.failures[0] === 'doors';
    return loadCallback({
      type       : 'refresh',
      reuseSpawns: onlyDoors ? recordLoad : null,
    });
  }, [loadCallback, recordLoad]);

  const contextValue = useMemo(
    () => ({
      ...edits,
      recordLoad,
      retryRecords,
      spawns,
      setSpawns,
      doors,
      setDoors,
      loadCallback,
    }),
    [edits, recordLoad, retryRecords, spawns, setSpawns, doors, setDoors, loadCallback]
  );

  return (
    <ZoneContext.Provider value={contextValue}>
      {children}
    </ZoneContext.Provider>
  );
};
