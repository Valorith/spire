import {
  PREVIEW_CHARACTER_CACHE_VERSION as CHARACTER_CACHE_VERSION,
  PREVIEW_ZONE_OBJECT_CACHE_VERSION,
  ZONE_VERSION,
} from 'sage-core/model/constants';
import {
  getCharacterArchiveBaseModelName,
  getCharacterSourceFamilyStem,
  orderCharacterModelSourceFiles,
  PREVIEW_MODEL_SOURCE_FILES,
  PREVIEW_ZONE_OBJECT_SOURCES,
} from '../../viewer/common/raceModelResolution';
import raceModelMetadata from '../../viewer/common/raceModelMetadata.json';
import { classicFaceModels } from '../../viewer/common/raceAppearancePolicies.json';

export const GLOBAL_VERSION = 2.0;
// Global/zone cache compatibility remains at the last successfully published
// marker. Character exporter policy changes are invalidated per model from GLB
// metadata in SpawnController; coupling them to this global marker causes an
// unnecessary full-client rebuild during ordinary zone loads.
export const PREVIEW_CHARACTER_CACHE_VERSION = CHARACTER_CACHE_VERSION;

const getActiveController = (controller) => controller ?? window.gameController ?? null;
let processingDepsPromise = null;
let fileHandlerDepsPromise = null;
let globalStorePromise = null;
let characterArchiveQueue = Promise.resolve();
const characterArchivePromisesByRoot = new WeakMap();
const characterSourceArchivePromisesByRoot = new WeakMap();
const rootFileManifestPromises = new WeakMap();

const getRootPromiseMap = (cache, rootFileSystemHandle) => {
  let promiseMap = cache.get(rootFileSystemHandle);
  if (!promiseMap) {
    promiseMap = new Map();
    cache.set(rootFileSystemHandle, promiseMap);
  }
  return promiseMap;
};

const throwIfZoneLoadAborted = (signal) => {
  if (!signal?.aborted) {
    return;
  }
  const error = new Error('Zone load was cancelled');
  error.name = 'AbortError';
  throw error;
};

const getProcessingDeps = async () => {
  if (!processingDepsPromise) {
    processingDepsPromise = Promise.all([
      import('sage-core/model/file-handle'),
      import('sage-core/util/fileHandler'),
    ]).then(([fileHandleModule, fileHandlerModule]) => ({
      EQFileHandle       : fileHandleModule.EQFileHandle,
      getEQFile          : fileHandlerModule.getEQFile,
      getEQFileExists    : fileHandlerModule.getEQFileExists,
      getFilesRecursively: fileHandlerModule.getFilesRecursively,
      createAssetWriter  : fileHandlerModule.createAssetWriter,
    }));
  }
  return processingDepsPromise;
};

const getFileHandlerDeps = async () => {
  if (!fileHandlerDepsPromise) {
    fileHandlerDepsPromise = import('sage-core/util/fileHandler').then((fileHandlerModule) => ({
      getEQFile      : fileHandlerModule.getEQFile,
      getEQFileExists: fileHandlerModule.getEQFileExists,
      createAssetWriter: fileHandlerModule.createAssetWriter,
    }));
  }
  return fileHandlerDepsPromise;
};

const getGlobalStore = async () => {
  if (!globalStorePromise) {
    globalStorePromise = import('../../state').then((module) => module.GlobalStore);
  }
  return globalStorePromise;
};

const emitStage = (reportStage, stage, detail = '') => {
  reportStage?.(stage, detail);
};

const logZoneStep = () => {};

const isPreviewBridge = () =>
  typeof window !== 'undefined' && !!window.__spireSagePreview;

// A single lookup can scan thousands of cached names in less than a frame.
// Yield only when the work needs it. Inactive tabs can take a second per timer.
const scanTimeSlice = () => {
  let start = performance.now();
  return async () => {
    if (performance.now() - start < 8) return;
    if (globalThis.scheduler?.yield) {
      await globalThis.scheduler.yield();
    } else {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    start = performance.now();
  };
};

const collectMatchingRootFiles = async (
  rootFileSystemHandle,
  nameCheck,
  filter = () => true,
  onProgress = null
) => {
  const handles = [];
  let manifestPromise = rootFileManifestPromises.get(rootFileSystemHandle);
  if (!manifestPromise) {
    const pendingManifest = (async () => {
      const manifest = [];
      const yieldIfBusy = scanTimeSlice();
      for await (const fileHandle of rootFileSystemHandle.values()) {
        manifest.push(fileHandle);
        if (manifest.length % 250 === 0) {
          await yieldIfBusy();
        }
      }
      return manifest;
    })();
    manifestPromise = pendingManifest.catch((error) => {
      if (rootFileManifestPromises.get(rootFileSystemHandle) === manifestPromise) {
        rootFileManifestPromises.delete(rootFileSystemHandle);
      }
      throw error;
    });
    rootFileManifestPromises.set(rootFileSystemHandle, manifestPromise);
  }
  const manifest = await manifestPromise;

  let scanned = 0;
  const yieldIfBusy = scanTimeSlice();
  for (const fileHandle of manifest) {
    scanned++;
    if (scanned % 250 === 0) {
      onProgress?.(scanned, handles.length, fileHandle.name);
      await yieldIfBusy();
    }
    if (fileHandle.kind !== 'file' || !nameCheck.test(fileHandle.name)) {
      continue;
    }
    if (!filter(fileHandle.name)) {
      continue;
    }
    handles.push(await fileHandle.getFile());
    onProgress?.(scanned, handles.length, fileHandle.name);
  }

  return handles;
};

const summarizeHandles = (handles) => ({
  count  : handles.length,
  sample : handles.slice(0, 12).map((handle) => handle.name),
  omitted: Math.max(handles.length - 12, 0),
});

const withStageContext = async (stage, work, reportStage, detail = '') => {
  emitStage(reportStage, stage, detail);
  try {
    return await work();
  } catch (error) {
    const message = error?.message || String(error);
    emitStage(reportStage, `${stage} failed`, message);
    throw error;
  }
};

// A late import from a previous visit must not restore a disconnected root.
const bindControllerRoot = (controller, root) => {
  if (isPreviewBridge() && window.__spireSageRootFileSystemHandle !== undefined &&
      window.__spireSageRootFileSystemHandle !== root) {
    throw new DOMException('The EverQuest directory changed', 'AbortError');
  }
  if (controller) controller.rootFileSystemHandle = root;
};

export async function processGlobal(
  settings,
  rootFileSystemHandle,
  standalone = false,
  controller = null,
  reportStage = null,
  { objectsOnly = false } = {}
) {
  const [{ EQFileHandle, createAssetWriter }, GlobalStore] = await Promise.all([
    getProcessingDeps(),
    getGlobalStore(),
  ]);
  const startedAt = performance.now();
  const activeGameController = getActiveController(controller);
  bindControllerRoot(activeGameController, rootFileSystemHandle);
  logZoneStep('global', 'Starting dependency processing', {
    standalone,
    rootHandle : rootFileSystemHandle?.name ?? null,
    forceReload: !!settings?.forceReload,
  });
  if (standalone) {
    GlobalStore.actions.setLoading(true);

    // Preprocess globalload
    GlobalStore.actions.setLoadingTitle('Loading Global Dependencies');
  }
  try {
    emitStage(reportStage, 'Checking global dependency archives');
    const handles = [];
    try {
      emitStage(reportStage, 'Scanning global dependency archives');
      handles.push(...await collectMatchingRootFiles(
        rootFileSystemHandle,
        new RegExp('^global.*\\.(?:s3d|eqg)$', 'i'),
        (name) => {
          const lowerName = name.toLowerCase();
          if (objectsOnly) return lowerName.includes('global_obj');
          return (
            /^global.*_chr\d*\.s3d$/.test(lowerName) ||
            lowerName.includes('global_obj') ||
            lowerName === 'globalgdb.eqg'
          );
        },
        (scanned, found, latest) => {
          if (found <= 5 || scanned % 1000 === 0) {
            emitStage(
              reportStage,
              'Scanning global dependency archives',
              `${found} matches after ${scanned} root entries${latest ? ` (${latest})` : ''}`
            );
          }
        }
      ));
    } catch (e) {
      console.warn('Error', e, handles);
      emitStage(reportStage, 'Scanning global dependency archives failed', e?.message || String(e));
      throw e;
    }
    if (objectsOnly && !handles.length) return;
    emitStage(reportStage, 'Preparing global dependency archive', `${handles.length} matching files`);
    logZoneStep('global', 'Dependency archive scan complete', summarizeHandles(handles));

    const obj = new EQFileHandle(
      objectsOnly ? 'global_obj' : 'global_chr',
      handles,
      rootFileSystemHandle,
      settings,
      { classicFaceModels }
    );
    emitStage(reportStage, 'Initializing global dependency archive');
    logZoneStep('global', 'Initializing dependency archive');
    await withStageContext(
      'Initializing global dependency archive',
      () => obj.initialize(),
      reportStage
    );
    emitStage(reportStage, 'Processing global dependency archive');
    logZoneStep('global', 'Processing dependency archive');
    await withStageContext(
      'Processing global dependency archive',
      () => obj.process(),
      reportStage
    );
    emitStage(reportStage, 'Saving global dependency cache');
    logZoneStep('global', 'Writing dependency cache marker');
    await withStageContext(
      'Saving global dependency cache',
      () => createAssetWriter(rootFileSystemHandle).write(
        'data',
        objectsOnly ? 'global-objects.json' : 'global.json',
        JSON.stringify(objectsOnly ? { version: GLOBAL_VERSION } : {
          spireCharacterModels  : true,
          spireCharacterTextures: true,
          spireCharacterCacheVersion: PREVIEW_CHARACTER_CACHE_VERSION,
          version               : GLOBAL_VERSION,
        })
      ),
      reportStage
    );
    if (standalone && activeGameController) {
      activeGameController.openAlert('Done processing global');
    }
  } finally {
    if (standalone) {
      GlobalStore.actions.setLoading(false);
    }
    logZoneStep(
      'global',
      `Finished dependency processing in ${((performance.now() - startedAt) / 1000).toFixed(2)}s`
    );
  }
}

export const characterModelSources = (name, sources = []) =>
  orderCharacterModelSourceFiles(name, [
    ...sources,
    ...(raceModelMetadata[name]?.sourceFiles ?? []),
    ...(PREVIEW_MODEL_SOURCE_FILES[name] ?? []),
  ]);

export async function processCharacterModelArchive(
  modelName,
  settings,
  rootFileSystemHandle,
  reportStage = null,
  sourceFiles = [],
  { stopAfterFirstSuccessfulSource = false, eqgSkinModel = null } = {}
) {
  const requestedModel = `${modelName ?? ''}`.trim().toLowerCase();
  const baseModel = getCharacterArchiveBaseModelName(requestedModel);
  // Robed player bodies and their matching heads live in the shared classic
  // archive. The dedicated player archive only supplies the newer base mesh.
  const classicArchive = requestedModel === `${baseModel}01` && classicFaceModels.includes(baseModel)
    ? raceModelMetadata[baseModel]?.sourceFiles?.find((file) => /^global4?_chr\.s3d$/i.test(file))
    : null;
  const normalizedModelName = eqgSkinModel ?? (classicArchive ? requestedModel : baseModel);
  const zoneObjectSources = PREVIEW_ZONE_OBJECT_SOURCES[normalizedModelName];
  const requestedSourceFiles = zoneObjectSources ?? (eqgSkinModel ? [`${baseModel}.eqg`] :
    classicArchive ? [classicArchive] : characterModelSources(normalizedModelName, sourceFiles));
  emitStage(
    reportStage,
    'Character model archive request',
    `${normalizedModelName || 'unknown'}; root=${rootFileSystemHandle ? 'ready' : 'missing'}; sources=${requestedSourceFiles.length}`
  );
  if (!normalizedModelName || !rootFileSystemHandle) {
    return false;
  }

  const characterArchivePromises = getRootPromiseMap(
    characterArchivePromisesByRoot,
    rootFileSystemHandle
  );
  const characterSourceArchivePromises = getRootPromiseMap(
    characterSourceArchivePromisesByRoot,
    rootFileSystemHandle
  );
  const forceReload = settings?.forceReload && !classicArchive;
  const existingPromise = forceReload
    ? null
    : characterArchivePromises.get(normalizedModelName);
  if (existingPromise) {
    emitStage(reportStage, 'Reusing character archive request', normalizedModelName);
    return existingPromise;
  }

  const processSourceArchive = async (requestedSourceFile) => {
    const sourceFile = `${requestedSourceFile ?? ''}`.trim().toLowerCase();
    if (!sourceFile || !/\.(?:eqg|s3d)$/i.test(sourceFile)) {
      return false;
    }
    // A shared WLD can include an older version of another character (e.g.
    // hohonora_chr includes both BKN and AAM). Refresh only the requested rig.
    const targetCharacter = !classicArchive && (/^[a-z0-9]{3}$/.test(baseModel) || sourceFile.endsWith('.s3d') || zoneObjectSources)
      ? baseModel : null;
    const sourceKey = classicArchive ? `variants/${sourceFile}` :
      targetCharacter ? `${normalizedModelName}/${sourceFile}` : sourceFile;
    const existingSourcePromise = forceReload
      ? null
      : characterSourceArchivePromises.get(sourceKey);
    if (existingSourcePromise) {
      emitStage(reportStage, 'Reusing character source archive', sourceFile);
      return existingSourcePromise;
    }

    const pendingSourcePromise = characterArchiveQueue.then(async () => {
      const archiveName = sourceFile.replace(/\.(?:eqg|s3d)$/i, '');
      const escapedArchiveName = archiveName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      emitStage(reportStage, 'Searching character source archive', sourceFile);
      const { EQFileHandle } = await getProcessingDeps();
      const handles = await collectMatchingRootFiles(
        rootFileSystemHandle,
        new RegExp(
          `^${escapedArchiveName}(?:\\.(?:eqg|s3d)|_assets\\.txt)$`,
          'i'
        )
      );
      const hasRequestedSource = handles.some(
        (handle) => handle.name.toLowerCase() === sourceFile
      );
      if (!hasRequestedSource) {
        emitStage(reportStage, 'Character source archive not found', sourceFile);
        return false;
      }

      // The two golem rigs share GOL skins. The ice rig omits the stone
      // bitmaps, and Plane of Fire supplies the metal and lava variants.
      const golem = targetCharacter === 'gol' || targetCharacter === 'gom';
      const supplementalTextures = golem
        ? (await collectMatchingRootFiles(rootFileSystemHandle, /^(?:pofire|befallen)_chr\.s3d$/i))
          .filter((file) => file.name.toLowerCase() !== sourceFile)
          .map((file) => ({
            file,
            pattern: /^befallen/i.test(file.name)
              ? /^gol[a-z]+00\d\d\.(?:bmp|dds)$/i
              : /^gol[a-z]+0[2-5]\d\d\.(?:bmp|dds)$/i,
          }))
        : [];
      emitStage(reportStage, 'Loading character source archive', sourceFile);
      const archive = new EQFileHandle(
        archiveName,
        zoneObjectSources ? handles.filter((h) => h.name.toLowerCase() === sourceFile) : handles,
        rootFileSystemHandle,
        {
          ...settings,
          forceReload: true,
        },
        {
          classicFaceModels, classicVariantsOnly: !!classicArchive, targetCharacter, eqgSkinModel,
          supplementalTextures,
          eqgObjectModel: zoneObjectSources && sourceFile.endsWith('.eqg') ? baseModel : null,
        }
      );
      await archive.initialize();
      const processed = await archive.process();
      emitStage(
        reportStage,
        'Character source archive translation complete',
        `${sourceFile}: result=${processed === true ? 'exported' : String(processed)}; handles=${handles.map((handle) => handle.name).join(',')}`
      );
      return processed === true;
    });

    const sourcePromise = pendingSourcePromise.then(
      (processed) => {
        if (
          !processed &&
          characterSourceArchivePromises.get(sourceKey) === sourcePromise
        ) {
          characterSourceArchivePromises.delete(sourceKey);
        }
        return processed;
      },
      (error) => {
        if (characterSourceArchivePromises.get(sourceKey) === sourcePromise) {
          characterSourceArchivePromises.delete(sourceKey);
        }
        throw error;
      }
    );

    characterSourceArchivePromises.set(sourceKey, sourcePromise);
    characterArchiveQueue = sourcePromise.catch(() => false);
    return sourcePromise;
  };

  const pendingProcessingPromise = (async () => {
    let processedAnySource = false;
    const expandedSourceFiles = [];
    for (const sourceFile of requestedSourceFiles) {
      if (!expandedSourceFiles.includes(sourceFile)) {
        expandedSourceFiles.push(sourceFile);
      }
      const familyStem = getCharacterSourceFamilyStem(sourceFile);
      if (!familyStem || classicArchive) {
        continue;
      }
      const escapedFamilyStem = familyStem.replace(
        /[.*+?^${}()|[\]\\]/g,
        '\\$&'
      );
      const familyHandles = await collectMatchingRootFiles(
        rootFileSystemHandle,
        new RegExp(`^${escapedFamilyStem}\\d*\\.s3d$`, 'i')
      );
      for (const handle of familyHandles.sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true })
      )) {
        const familySourceFile = handle.name.toLowerCase();
        if (!expandedSourceFiles.includes(familySourceFile)) {
          expandedSourceFiles.push(familySourceFile);
        }
      }
    }

    for (const sourceFile of expandedSourceFiles) {
      try {
        const processedSource = await processSourceArchive(sourceFile);
        emitStage(
          reportStage,
          'Character source archive result',
          `${sourceFile}: ${processedSource ? 'processed' : 'not processed'}`
        );
        processedAnySource = processedSource || processedAnySource;
        if (processedSource && stopAfterFirstSuccessfulSource) {
          break;
        }
      } catch (error) {
        emitStage(
          reportStage,
          'Character source archive error',
          `${sourceFile}: ${error?.message ?? String(error)}`
        );
        console.warn(
          `Unable to process character source ${sourceFile} for ${normalizedModelName}`,
          error
        );
      }
    }
    if (processedAnySource || classicArchive || eqgSkinModel) {
      return processedAnySource;
    }

    const escapedName = normalizedModelName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const handles = await collectMatchingRootFiles(
      rootFileSystemHandle,
      new RegExp(`^${escapedName}(?:_chr\\d*\\.s3d|\\.s3d|\\.eqg)$`, 'i')
    );

    for (const handle of handles) {
      processedAnySource =
        (await processSourceArchive(handle.name)) || processedAnySource;
    }

    return processedAnySource;
  })();

  const processingPromise = pendingProcessingPromise.then(
    (processed) => {
      if (
        !processed &&
        characterArchivePromises.get(normalizedModelName) === processingPromise
      ) {
        characterArchivePromises.delete(normalizedModelName);
      }
      return processed;
    },
    (error) => {
      if (
        characterArchivePromises.get(normalizedModelName) === processingPromise
      ) {
        characterArchivePromises.delete(normalizedModelName);
      }
      throw error;
    }
  );

  characterArchivePromises.set(normalizedModelName, processingPromise);
  return processingPromise;
}

// A ground placement needs just one actor. Leave the bulk equipment
// importer's completion marker and the zone object catalog alone.
export async function prepareGroundItem(model, root, isCancelled) {
  if (!root || !/^it\d+$/.test(model)) return false;
  const { getEQFileExists } = await getFileHandlerDeps();
  if (await getEQFileExists('items', `${model}.glb`)) return true;
  const { S3DDecoder } = await import('sage-core/s3d/s3d-decoder');
  const files = await collectMatchingRootFiles(root, /^gequip\d*\.s3d$/i);
  for (const file of files.sort((a, b) => a.name.localeCompare(b.name))) {
    if (isCancelled()) return false;
    const decoder = new S3DDecoder({ rootFileHandle: root }, { targetItem: model });
    if ((await decoder.exportRequestedActors(file, isCancelled)).length) {
      return true;
    }
  }
  return false;
}

// These zones place actors stored in another object archive. Prefer local
// definitions. The decoder matches exact actor names, never a similar prop.
const sharedDoorArchives = new Map([
  ['highkeep', ['qeynos_obj.s3d']],
  ['mmce', ['mmcd_obj.s3d', 'mmcj_obj.s3d']],
  ['mmcf', ['mmcd_obj.s3d', 'mmcj_obj.s3d']],
  ['oasis', ['everfrost_2_obj.s3d']],
  ['poearthb', ['poeartha_obj.s3d']],
  ['potranquility', ['poknowledge_obj.s3d', 'povalor_obj.s3d']],
  ['rujd', ['rujb_obj.s3d']],
]);

// An older or partial zone cache can contain the terrain and static scenery
// but omit actors used only by database doors. Read just those actors and
// their bitmaps, including secondary archives such as iceclad_2_obj.s3d.
export async function prepareDoorModels(zone, models, root, isCancelled) {
  if (!root || !/^[a-z0-9_]+$/i.test(zone) || isCancelled()) {
    return;
  }
  const targetObjects = new Set(models.map(model => `${model}_actordef`));
  // Butcherblock's SHIP is a static actor in butcher_chr.s3d. Prefer the
  // zone's object archives and consult character archives only for names
  // still missing. exportRequestedActors skips rigs and unrelated textures.
  const local = new RegExp(`^${zone}(?:_\\d+)?_(?:obj|chr)\\d*\\.s3d$`, 'i');
  const shared = [...(sharedDoorArchives.get(zone.toLowerCase()) ?? [])];
  if (/^(?:guk|mir|mmc|ruj|tak)[a-j]$/i.test(zone)) {
    shared.push('obequip_lexit.s3d');
  }
  const files = await collectMatchingRootFiles(root, /\.s3d$/i, name =>
    local.test(name) || shared.includes(name.toLowerCase()));
  const priority = ({ name }) => local.test(name)
    ? Number(/_chr\d*\.s3d$/i.test(name))
    : 2 + shared.indexOf(name.toLowerCase());
  files.sort((a, b) => priority(a) - priority(b));
  if (!files.length || isCancelled()) {
    return;
  }
  const { S3DDecoder } = await import('sage-core/s3d/s3d-decoder');
  for (const file of files) {
    if (isCancelled() || !targetObjects.size) {
      break;
    }
    const decoder = new S3DDecoder({ rootFileHandle: root }, {
      targetObjects,
      sharedDoorArchive: !local.test(file.name),
    });
    try {
      const exported = await decoder.exportRequestedActors(file, isCancelled);
      for (const name of exported) {
        targetObjects.delete(name);
      }
    } catch (error) {
      // A damaged archive must not take the other doors out of the scene.
      if (!isCancelled()) {
        console.warn(`Could not restore doors from ${file.name}`, error);
      }
    }
  }
}

export async function processEquip(settings, rootFileSystemHandle, standalone = false, controller = null, reportStage = null) {
  const [{ EQFileHandle, createAssetWriter }, GlobalStore] = await Promise.all([
    getProcessingDeps(),
    getGlobalStore(),
  ]);
  const startedAt = performance.now();
  const activeGameController = getActiveController(controller);
  bindControllerRoot(activeGameController, rootFileSystemHandle);
  logZoneStep('equip', 'Starting equipment processing', {
    standalone,
    rootHandle : rootFileSystemHandle?.name ?? null,
    forceReload: !!settings?.forceReload,
  });
  if (standalone) {
    GlobalStore.actions.setLoading(true);

    // Preprocess globalload
    GlobalStore.actions.setLoadingTitle('Loading Global Equipment');
  }
  try {
    emitStage(reportStage, 'Checking global equipment archives');
    const handles = [];
    try {
      emitStage(reportStage, 'Scanning global equipment archives');
      handles.push(...await collectMatchingRootFiles(
        rootFileSystemHandle,
        new RegExp('^gequip.*\\.s3d'),
        (name) => name.includes('gequip'),
        (scanned, found, latest) => {
          if (found <= 5 || scanned % 1000 === 0) {
            emitStage(
              reportStage,
              'Scanning global equipment archives',
              `${found} matches after ${scanned} root entries${latest ? ` (${latest})` : ''}`
            );
          }
        }
      ));

      handles.push(...await collectMatchingRootFiles(
        rootFileSystemHandle,
        new RegExp('^global.*_amr\\.s3d'),
        (name) => name.includes('_amr.s3d')
      ));
    } catch (e) {
      console.warn('Error', e, handles);
      emitStage(reportStage, 'Scanning global equipment archives failed', e?.message || String(e));
      throw e;
    }

    emitStage(reportStage, 'Preparing global equipment archive', `${handles.length} matching files`);
    logZoneStep('equip', 'Equipment archive scan complete', summarizeHandles(handles));
    const obj = new EQFileHandle(
      'gequip',
      handles, // handles.filter(h => h.name.endsWith('gequip.s3d')),
      rootFileSystemHandle,
      settings
    );
    emitStage(reportStage, 'Initializing global equipment archive');
    logZoneStep('equip', 'Initializing equipment archive');
    await withStageContext(
      'Initializing global equipment archive',
      () => obj.initialize(),
      reportStage
    );
    emitStage(reportStage, 'Processing global equipment archive');
    logZoneStep('equip', 'Processing equipment archive');
    await withStageContext(
      'Processing global equipment archive',
      () => obj.process(),
      reportStage
    );
    emitStage(reportStage, 'Saving global equipment cache');
    logZoneStep('equip', 'Writing equipment cache marker');
    await withStageContext(
      'Saving global equipment cache',
      () => createAssetWriter(rootFileSystemHandle).write('data', 'gequip.json', JSON.stringify({ version: GLOBAL_VERSION })),
      reportStage
    );
    if (standalone && activeGameController) {
      activeGameController.openAlert('Done processing gequip');
    }
  } finally {
    if (standalone) {
      GlobalStore.actions.setLoading(false);
    }
    logZoneStep(
      'equip',
      `Finished equipment processing in ${((performance.now() - startedAt) / 1000).toFixed(2)}s`
    );
  }
}

// Both the converter and Spire's filesystem bridge remember the directory
// listing. An explicit Reload or Retry must see newly restored client files.
export function invalidateArchiveListing(root) {
  rootFileManifestPromises.delete(root);
  root?.invalidateListing?.();
}

export async function processZone(
  zoneName,
  settings,
  rootFileSystemHandle,
  _onlyChr = false,
  controller = null,
  reportStage = null,
  signal = null,
  { deferGlobalCharacters = false, refreshDirectory = false } = {}
) {
  throwIfZoneLoadAborted(signal);
  if (refreshDirectory) invalidateArchiveListing(rootFileSystemHandle);
  const [{ getEQFile, getEQFileExists, createAssetWriter }, GlobalStore] = await Promise.all([
    getFileHandlerDeps(),
    getGlobalStore(),
  ]);
  throwIfZoneLoadAborted(signal);
  const startedAt = performance.now();
  const activeGameController = getActiveController(controller);
  bindControllerRoot(activeGameController, rootFileSystemHandle);
  logZoneStep(zoneName, 'Starting zone processing', {
    rootHandle : rootFileSystemHandle?.name ?? null,
    forceReload: !!settings?.forceReload,
    webgpu     : !!settings?.webgpu,
  });
  GlobalStore.actions.setLoadingTitle(`Loading ${zoneName}`);
  GlobalStore.actions.setLoading(true);
  let watchdog = null;
  let match = false;
  try {
    emitStage(reportStage, 'Checking cached global dependencies');
    const [v, fallbackModelExists] = await Promise.all([
      getEQFile('data', 'global.json', 'json'),
      getEQFileExists('models', 'hum.glb'),
    ]);
    throwIfZoneLoadAborted(signal);
    logZoneStep(zoneName, 'Global cache status', {
      ...(v || {}),
      fallbackModelExists,
    });
    const globalCharacterCacheReady =
      !isPreviewBridge() ||
      (
        v?.spireCharacterModels === true &&
        v?.spireCharacterTextures === true &&
        v?.spireCharacterCacheVersion === PREVIEW_CHARACTER_CACHE_VERSION
      );
    const fullCacheReady = v?.version === GLOBAL_VERSION && fallbackModelExists && globalCharacterCacheReady;
    // Spire can import each spawn from its own source archive. Keep the
    // scenery cache independent so an explicit bulk import still processes
    // every global character, even after the first zone has been visited.
    const interactiveZone = deferGlobalCharacters && !_onlyChr;
    const sharedObjects = !fullCacheReady && interactiveZone
      ? await getEQFile('data', 'global-objects.json', 'json')
      : null;
    throwIfZoneLoadAborted(signal);
    if (!fullCacheReady && sharedObjects?.version !== GLOBAL_VERSION) {
      emitStage(reportStage, 'Refreshing global dependencies');
      logZoneStep(zoneName, 'Global cache missing or stale, refreshing dependencies', {
        expectedVersion    : GLOBAL_VERSION,
        actualVersion      : v?.version ?? null,
        fallbackModelExists,
        globalCharacterCacheReady,
      });
      await processGlobal(
        activeGameController?.settings ?? settings,
        activeGameController?.rootFileSystemHandle ?? rootFileSystemHandle,
        false,
        activeGameController,
        reportStage,
        { objectsOnly: interactiveZone }
      );
      throwIfZoneLoadAborted(signal);
    }

    emitStage(reportStage, `Checking cached ${zoneName} zone assets`);
    const [existingMetadata, exists] = await Promise.all([
      getEQFile('zones', `${zoneName}.json`, 'json'),
      getEQFileExists('zones', `${zoneName}.glb`),
    ]);
    throwIfZoneLoadAborted(signal);
    logZoneStep(zoneName, 'Zone cache status', {
      glbExists      : exists,
      metadataVersion: existingMetadata?.version ?? null,
      expectedVersion: ZONE_VERSION,
    });
    const previewCharacterCacheReady =
      !isPreviewBridge() ||
      (
        existingMetadata?.spireCharacterModels === true &&
        existingMetadata?.spireCharacterTextures === true &&
        existingMetadata?.spireCharacterCacheVersion === PREVIEW_CHARACTER_CACHE_VERSION
      );
    const previewZoneObjectCacheReady =
      !isPreviewBridge() ||
      existingMetadata?.spireZoneObjectCacheVersion === PREVIEW_ZONE_OBJECT_CACHE_VERSION;
    let rebuildGeometry = false;
    if (
      exists &&
      existingMetadata?.version === ZONE_VERSION &&
      previewCharacterCacheReady &&
      previewZoneObjectCacheReady &&
      !settings?.forceReload &&
      !_onlyChr
    ) {
      // GLBs are excluded from the read cache. Pass the checked bytes to
      // Babylon instead of fetching the whole file a second time.
      emitStage(reportStage, `Loading cached ${zoneName} geometry`);
      const geometry = interactiveZone
        ? await activeGameController.loadEQGltfFile('zones', `${zoneName}.glb`)
        : null;
      throwIfZoneLoadAborted(signal);
      if (!interactiveZone || geometry) {
        logZoneStep(zoneName, 'Zone cache hit, skipping archive scan');
        return { metadata: existingMetadata, geometry };
      }
      logZoneStep(zoneName, 'Incomplete zone geometry, rebuilding from the client');
      rebuildGeometry = true;
    }

    const { EQFileHandle } = await getProcessingDeps();
    watchdog = window.setInterval(() => {
      logZoneStep(
        zoneName,
        `Still processing zone assets after ${((performance.now() - startedAt) / 1000).toFixed(1)}s`
      );
    }, 10000);
    GlobalStore.actions.setLoadingTitle(`Processing Zone ${zoneName}`);
    GlobalStore.actions.setLoadingText('Loading Zone', zoneName);
    emitStage(reportStage, `Scanning ${zoneName} zone archives`);
    const handles = [];
    try {
      handles.push(...await collectMatchingRootFiles(
        rootFileSystemHandle,
        new RegExp(`^${zoneName}[_\\.].*`, 'i'),
        (fileName) =>
          !_onlyChr || /_chr\d*\.(?:s3d|eqg)$/i.test(fileName),
        (_scanned, found, latest) => {
          if (found <= 5 || found % 25 === 0) {
            emitStage(
              reportStage,
              `Scanning ${zoneName} zone archives`,
              `${found} matching files${latest ? ` (${latest})` : ''}`
            );
          }
          logZoneStep(zoneName, `Discovered ${handles.length} matching zone files`, {
            latest,
          });
        }
      ));
      throwIfZoneLoadAborted(signal);
    } catch (e) {
      console.warn('Error', e, handles);
      emitStage(reportStage, `Scanning ${zoneName} zone archives failed`, e?.message || String(e));
      throw e;
    }

    const maps = [`${zoneName}.s3d`, `${zoneName}.eqg`].map(name => name.toLowerCase());
    if (interactiveZone && (!exists || rebuildGeometry) &&
        !handles.some(({ name }) => maps.includes(name.toLowerCase()))) {
      throw new Error(`Missing zone map (${zoneName}.s3d or ${zoneName}.eqg)`);
    }
    emitStage(reportStage, `Preparing ${zoneName} asset archive`, `${handles.length} matching files`);
    logZoneStep(zoneName, 'Zone archive scan complete', summarizeHandles(handles));
    // The nested archive handle also checks the cache markers. Bypass them
    // on a character refresh or a repair, even when the version is current.
    const processingSettings = _onlyChr || rebuildGeometry
      ? { ...settings, forceReload: true }
      : settings;
    const obj = new EQFileHandle(
      zoneName,
      handles,
      rootFileSystemHandle,
      processingSettings,
      { requireZone: interactiveZone }
    );
    emitStage(reportStage, `Initializing ${zoneName} asset archive`);
    logZoneStep(zoneName, 'Initializing zone archive');
    await withStageContext(
      `Initializing ${zoneName} asset archive`,
      () => obj.initialize(),
      reportStage
    );
    throwIfZoneLoadAborted(signal);
    emitStage(reportStage, `Processing ${zoneName} asset archive`);
    logZoneStep(zoneName, 'Processing zone archive');
    match = await withStageContext(
      `Processing ${zoneName} asset archive`,
      () => obj.process(),
      reportStage
    );
    throwIfZoneLoadAborted(signal);
    if (isPreviewBridge()) {
      const metadata = (await getEQFile('zones', `${zoneName}.json`, 'json')) || {};
      await createAssetWriter(rootFileSystemHandle).write(
        'zones',
        `${zoneName}.json`,
        JSON.stringify({
          ...metadata,
          spireCharacterModels  : true,
          spireCharacterTextures: true,
          spireCharacterCacheVersion: PREVIEW_CHARACTER_CACHE_VERSION,
          spireZoneObjectCacheVersion: PREVIEW_ZONE_OBJECT_CACHE_VERSION,
        })
      );
    }
    logZoneStep(zoneName, 'Zone archive processing completed', { match });
  } finally {
    if (watchdog) {
      window.clearInterval(watchdog);
    }
    if (!signal?.aborted) {
      GlobalStore.actions.setLoading(false);
    }
    logZoneStep(
      zoneName,
      `Finished zone processing in ${((performance.now() - startedAt) / 1000).toFixed(2)}s`
    );
  }
  throwIfZoneLoadAborted(signal);
  const result = (await getEQFile('zones', `${zoneName}.json`, 'json')) || match;
  throwIfZoneLoadAborted(signal);
  return result && { metadata: typeof result === 'object' ? result : null, geometry: null };
}
