import { getEQDir, getEQFile, getFiles } from 'sage-core/util/fileHandler';
import {
  getRenderableDoors,
  isInvisibleDoor,
  normalizeZoneVersion,
  toDoorPlacement,
} from './door-placement';

export {
  applyDoorPlacement,
  degreesToEqHeading,
  eqHeadingToDegrees,
  getRenderableDoors,
  isInvisibleDoor,
  normalizeZoneVersion,
  stripDoorEditorFields,
  toDoorPayload,
  toDoorPlacement,
} from './door-placement';

const DOOR_MODEL_ALIASES = {
  chair2d      : 'chair2',
  gchair2      : 'chair2',
  pokgthport500: 'obj_port_gukta',
};

let doorModelCatalogPromise = null;
const doorLoadStateByController = new WeakMap();

export const loadDoorModelCatalog = async () => {
  if (!doorModelCatalogPromise) {
    doorModelCatalogPromise = (async () => {
      const objectDir = await getEQDir('objects');
      if (!objectDir) {
        return {
          availableModels   : [],
          availableModelSet : new Set(),
          objectMap         : {},
        };
      }

      const [rawObjectMap, modelNames] = await Promise.all([
        getEQFile('data', 'objectPaths.json', 'json'),
        getFiles(
          objectDir,
          (name) => name.toLowerCase().endsWith('.glb'),
          true
        ),
      ]);
      const objectMap = rawObjectMap || {};
      const availableModels = modelNames
        .map((name) => name.replace(/\.glb$/i, ''))
        .sort((a, b) => a.localeCompare(b));

      return {
        availableModels,
        availableModelSet: new Set(
          availableModels.map((model) => model.toLowerCase())
        ),
        objectMap,
      };
    })().catch((error) => {
      doorModelCatalogPromise = null;
      throw error;
    });
  }

  return doorModelCatalogPromise;
};

export const refreshDoorModelCatalog = async () => {
  doorModelCatalogPromise = null;
  return loadDoorModelCatalog();
};

export const fetchDoorsForZone = async (Spire, selectedZone) => {
  if (!Spire || !selectedZone?.short_name) {
    return [];
  }

  const doorsApi = new Spire.SpireApiTypes.DoorApi(...Spire.SpireApi.cfg());
  // Keep the zone predicate on both queries. Spire's whereOr would also
  // return shared doors from every other zone.
  const versions = [...new Set([normalizeZoneVersion(selectedZone), -1])];
  const batches = await Promise.all(versions.map(async (version) => {
    const queryBuilder = new Spire.SpireQueryBuilder();
    queryBuilder.where('zone', '=', selectedZone.short_name);
    queryBuilder.where('version', '=', version);
    queryBuilder.orderBy(['doorid']);
    queryBuilder.limit(100000);
    const { data } = await doorsApi.listDoors(queryBuilder.get());
    if (!Array.isArray(data)) {
      throw new Error('Invalid door response');
    }
    return data;
  }));
  const byId = new Map(batches.flat().map((door) => [door.id, door]));
  return [...byId.values()].sort((left, right) => left.doorid - right.doorid);
};

const angularDistance = (left, right) =>
  Math.abs(Math.atan2(Math.sin(left - right), Math.cos(left - right)));

export const collectDoorLifecycleStats = ({
  controller,
  result,
  zoneKey,
} = {}) => {
  const doors = Array.isArray(result?.doors) ? result.doors : [];
  const renderableDoors = Array.isArray(result?.renderableDoors)
    ? result.renderableDoors
    : getRenderableDoors(doors);
  const doorMeshes = (controller?.doorNode?.getChildren?.() ?? [])
    .filter((node) => node?.dataReference);
  const expectedById = new Map(
    renderableDoors.map((door) => [Number(door.id), toDoorPlacement(door)])
  );
  const meshIds = doorMeshes.map((mesh) => Number(mesh.dataReference?.id));
  const meshIdSet = new Set(meshIds);
  let nonFinitePlacementCount = 0;
  let positionMismatchCount = 0;
  let transformMismatchCount = 0;

  for (const mesh of doorMeshes) {
    const expected = expectedById.get(Number(mesh.dataReference?.id));
    // Validate the rendered transform. Frozen meshes can report edited local
    // properties while still drawing at their original location.
    const world = mesh.computeWorldMatrix?.(true)?.m;
    const actual = world ? [
      world[12], world[13], world[14],
      Math.atan2(world[8], world[10]),
      Math.atan2(world[1], world[5]),
      Math.hypot(world[0], world[1], world[2]),
      Math.hypot(world[4], world[5], world[6]),
      Math.hypot(world[8], world[9], world[10]),
    ] : [
      mesh.position?.x, mesh.position?.y, mesh.position?.z,
      mesh.rotation?.y, mesh.rotation?.z ?? 0,
      mesh.scaling?.x, mesh.scaling?.y, mesh.scaling?.z,
    ].map(Number);
    if (!actual.every(Number.isFinite)) {
      nonFinitePlacementCount++;
      continue;
    }
    if (!expected) {
      continue;
    }
    if (
      Math.abs(actual[0] - Number(expected.x)) > 0.001 ||
      Math.abs(actual[1] - Number(expected.y)) > 0.001 ||
      Math.abs(actual[2] - Number(expected.z)) > 0.001
    ) {
      positionMismatchCount++;
    }
    const expectedRotationY = Number(expected.rotateY) * (Math.PI / 180);
    if (
      angularDistance(actual[3], expectedRotationY) > 0.001 ||
      angularDistance(actual[4], expected.rotateZ * (Math.PI / 180)) > 0.001 ||
      actual.slice(5).some((scale) =>
        Math.abs(scale - Number(expected.scale)) > 0.001
      )
    ) {
      transformMismatchCount++;
    }
  }

  const missingVisualCount = renderableDoors.filter(
    (door) => !meshIdSet.has(Number(door.id))
  ).length;
  const staleVisualCount = meshIds.filter((id) => !expectedById.has(id)).length;
  const duplicateVisualIdCount = meshIds.length - meshIdSet.size;
  const missingModels = Array.isArray(result?.missingModels)
    ? result.missingModels
    : [];
  const stats = {
    duplicateVisualIdCount,
    hidden            : doors.length - renderableDoors.length,
    loaded            : Number(result?.loadedMeshes ?? doorMeshes.length),
    missingModelCount : missingModels.length,
    missingModels,
    missingVisualCount,
    nonFinitePlacementCount,
    pass:
      Number(result?.loadedMeshes ?? doorMeshes.length) === renderableDoors.length &&
      doorMeshes.length === renderableDoors.length &&
      missingModels.length === 0 &&
      missingVisualCount === 0 &&
      staleVisualCount === 0 &&
      duplicateVisualIdCount === 0 &&
      nonFinitePlacementCount === 0 &&
      positionMismatchCount === 0 &&
      transformMismatchCount === 0,
    positionMismatchCount,
    requested         : doors.length,
    sceneDoorCount    : doorMeshes.length,
    staleVisualCount,
    transformMismatchCount,
    visibleRequested  : renderableDoors.length,
    zoneKey,
  };

  if (typeof window !== 'undefined') {
    window.__spireSageDoorStats = stats;
    window.dispatchEvent(
      new CustomEvent('spire-sage-door-stats', { detail: stats })
    );
  }
  return stats;
};

export const loadDoorsForZone = async ({
  Spire,
  selectedZone,
  gameController = window.gameController,
  availableModelSet = null,
  clearExisting = true,
  forceReload = false,
} = {}) => {
  const controller =
    gameController?.ZoneController ?? window.gameController?.ZoneController;
  const { doorNode, instantiateObjects } = controller ?? {};
  const zoneKey = `${selectedZone?.short_name ?? ''}:${normalizeZoneVersion(selectedZone)}`;
  const existingState = controller
    ? doorLoadStateByController.get(controller)
    : null;

  if (
    controller &&
    !forceReload &&
    existingState?.zoneKey === zoneKey &&
    existingState?.doorNode === doorNode &&
    existingState?.promise
  ) {
    return existingState.promise;
  }

  const generation = (existingState?.generation ?? 0) + 1;
  const isCurrentLoad = () =>
    !controller || (
      doorLoadStateByController.get(controller)?.generation === generation &&
      controller.doorNode === doorNode && !doorNode?.isDisposed?.()
    );
  const cancelledResult = (doors = []) => ({
    cancelled      : true,
    doors,
    invisibleDoors : [],
    loadedMeshes   : 0,
    missingModels  : [],
    renderableDoors: [],
  });

  const ownedMeshes = [];
  // A reload keeps the current doors in place until their replacements are
  // ready, so adding one does not blink every other door out of the scene.
  const replaced = clearExisting && doorNode ? [...doorNode.getChildren()] : [];
  const clearReplaced = () => replaced.splice(0).forEach((node) => node.dispose());
  const loadPromise = (async () => {
    const doors = await fetchDoorsForZone(Spire, selectedZone);
    if (!isCurrentLoad()) {
      return cancelledResult(doors);
    }
    const renderableDoors = getRenderableDoors(doors);
    const invisibleDoors = doors.filter(isInvisibleDoor);

    if (!doorNode || typeof instantiateObjects !== 'function') {
      return {
        doors,
        invisibleDoors,
        loadedMeshes  : 0,
        missingModels : [],
        renderableDoors,
      };
    }

    if (!forceReload) clearReplaced();

    const catalogWasCached = doorModelCatalogPromise !== null;
    let modelSet =
      availableModelSet ?? (await loadDoorModelCatalog()).availableModelSet;
    if (!isCurrentLoad()) {
      return cancelledResult(doors);
    }
    const doorMap = renderableDoors.reduce((acc, door) => {
      if (!door?.name) {
        return acc;
      }
      const modelName = door.name.trim().toLowerCase();
      if (!acc[modelName]) {
        acc[modelName] = [];
      }
      acc[modelName].push(toDoorPlacement(door));
      return acc;
    }, Object.create(null));

    const resolveModel = name => Object.hasOwn(DOOR_MODEL_ALIASES, name) ? DOOR_MODEL_ALIASES[name] : name;
    const uncached = () => Object.keys(doorMap).map(resolveModel).filter(name => !modelSet.has(name));
    if (availableModelSet === null && uncached().length) {
      // Finish any repair before instantiating meshes. A recovered door
      // can supply textures shared by models already present in the cache.
      if (catalogWasCached) {
        modelSet = (await refreshDoorModelCatalog()).availableModelSet;
      }
      const missing = uncached();
      if (missing.length && isCurrentLoad() && gameController?.rootFileSystemHandle) {
        try {
          const { prepareDoorModels } = await import('../zone/processZone');
          await prepareDoorModels(selectedZone.short_name, missing, gameController.rootFileSystemHandle, () => !isCurrentLoad());
        } catch (error) {
          if (isCurrentLoad()) {
            console.warn('Could not read zone object archives', error);
          }
        }
        if (!isCurrentLoad()) {
          return cancelledResult(doors);
        }
        modelSet = (await refreshDoorModelCatalog()).availableModelSet;
      }
    }

    const missingModels = [];
    const doorEntries = Object.entries(doorMap);
    const prefetchLookahead = 4;
    const prefetchedDoors = new Map();
    const startDoorPrefetch = (idx) => {
      if (idx >= doorEntries.length || prefetchedDoors.has(idx) || !gameController?.loadEQGltfFile) return;
      const resolvedModelName = resolveModel(doorEntries[idx][0]);
      if (!modelSet.has(resolvedModelName)) return;
      prefetchedDoors.set(
        idx,
        gameController.loadEQGltfFile('objects', `${resolvedModelName}.glb`).catch(() => null)
      );
    };
    for (let i = 0; i < Math.min(prefetchLookahead, doorEntries.length); i++) {
      startDoorPrefetch(i);
    }

    for (let i = 0; i < doorEntries.length; i++) {
      const [modelName, placements] = doorEntries[i];
      if (!isCurrentLoad()) {
        ownedMeshes.forEach((mesh) => mesh.dispose?.());
        return cancelledResult(doors);
      }
      startDoorPrefetch(i + prefetchLookahead);
      const resolvedModelName = resolveModel(modelName);
      if (!modelSet.has(resolvedModelName)) {
        missingModels.push(modelName);
        continue;
      }
      const preloadedBuffer = prefetchedDoors.has(i)
        ? await prefetchedDoors.get(i)
        : undefined;
      prefetchedDoors.delete(i);

      const meshes = await controller.instantiateObjects(resolvedModelName, placements, {
        editable       : true,
        isCancelled    : () => !isCurrentLoad(),
        preloadedBuffer,
      });
      if (!isCurrentLoad()) {
        meshes.forEach((mesh) => mesh?.dispose?.());
        ownedMeshes.forEach((mesh) => mesh.dispose?.());
        return cancelledResult(doors);
      }
      if (!meshes.length) {
        missingModels.push(modelName);
      }
      meshes.forEach((mesh, idx) => {
        if (!mesh) {
          return;
        }
        mesh.parent = doorNode;
        mesh.dataReference = placements[mesh.metadata?.placementIndex ?? idx];
        mesh.metadata = {
          ...(mesh.metadata ?? {}),
          doorModelName: resolvedModelName,
          doorObject   : true,
        };
        ownedMeshes.push(mesh);
      });
    }

    clearReplaced();
    return {
      cancelled   : false,
      doors,
      invisibleDoors,
      loadedMeshes: ownedMeshes.length,
      missingModels,
      renderableDoors,
    };
  })();

  if (controller) {
    doorLoadStateByController.set(controller, {
      doorNode,
      generation,
      promise: loadPromise,
      zoneKey,
    });
  }

  try {
    const result = await loadPromise;
    if (!result.cancelled) {
      result.lifecycle = collectDoorLifecycleStats({
        controller,
        result,
        zoneKey,
      });
    }
    return result;
  } catch (error) {
    ownedMeshes.forEach((mesh) => mesh.dispose?.());
    if (
      controller &&
      doorLoadStateByController.get(controller)?.generation === generation
    ) {
      doorLoadStateByController.delete(controller);
    }
    throw error;
  }
};
