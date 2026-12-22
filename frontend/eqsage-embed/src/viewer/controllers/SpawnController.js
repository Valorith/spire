import BABYLON from '@bjs';
import { editorHidden } from '../helpers/sceneVisibility';
import { AnimationGroup } from '@babylonjs/core/Animations/animationGroup';
import { Constants } from '@babylonjs/core/Engines/constants';
import { LoadAssetContainerAsync } from '@babylonjs/core/Loading/sceneLoader';
import { repairCachedHipScale } from 'sage-core/util/character-geometry';
import raceData from '../common/raceData.json';
import {
  PREVIEW_CLIENT_FALLBACKS,
  PREVIEW_INVISIBLE_ACTOR_GUIDES,
  PREVIEW_MODEL_ALIASES,
  PREVIEW_MODEL_SOURCE_FILES,
  PREVIEW_ZONE_OBJECT_SOURCES,
} from '../common/raceModelResolution';
import { GameControllerChild } from './GameControllerChild';
import { pickSceneSpawn } from '../helpers/spawnPicking';
import { hasScenePopup } from '../common/shortcuts';
import { ringBand, ringMaterial } from '../helpers/sceneRings';
import { sizeWorldNameplate, separateNameplates, zoomNameplate } from '../helpers/spawnNameplate';
import { influencingBoneNames } from '../helpers/headSkinning';
import { usesEffectGuide } from '../helpers/appearanceValidation';
import { belowSpawnDetail, idleTooSmall, spawnPreviewEntry, spawnYaw } from '../helpers/spawnPlacement';
import { BabylonSpawn } from '../models/BabylonSpawn';
import { GlobalStore } from '../../state';
import { getEQFile, getEQFileExists, takeHandoffLiveModel } from 'sage-core/util/fileHandler';
import {
  GLOBAL_VERSION,
  characterModelSources,
  processCharacterModelArchive,
  processGlobal,
} from '../../components/zone/processZone';
import { locateStaticAsset } from '../../static-assets';
import { optimizeGlb } from '../../util/gltf-transform';
import {
  inspectAnimationGroupVitality,
  inspectAnimationSetVitality,
  isStaticProp,
  loadLivePoseContainer,
  retainLivePoseClips,
} from '../helpers/animationValidation';
import { getCharacterHeadOrientationPolicy } from 'sage-core/util/character-texture-orientation';
import {
  EQG_TEXTURE_CACHE_VERSION,
  PREVIEW_CHARACTER_MODEL_CACHE_VERSION,
} from 'sage-core/model/constants';

const {
  AbstractMesh,
  Ray,
  Color3,
  Vector3,
  DynamicTexture,
  Texture,
  TransformNode,
  Mesh,
  StandardMaterial,
  PointerEventTypes,
  SceneLoader,
  VertexBuffer,
  GLTF2Export,
  STLExport,
  MeshBuilder,
} = BABYLON;

const yieldToBrowser = () => new Promise((resolve) => setTimeout(resolve, 0));

const raceById = new Map();
const racesByLowerName = new Map();
for (const entry of raceData) {
  const id = Number(entry.id);
  if (!raceById.has(id)) {
    raceById.set(id, entry);
  }
  const lowerName = `${entry.name ?? ''}`.trim().toLowerCase();
  if (lowerName) {
    let group = racesByLowerName.get(lowerName);
    if (!group) {
      group = [];
      racesByLowerName.set(lowerName, group);
    }
    group.push(entry);
  }
}
const containerPoseValuesCache = new WeakMap();
const containerHeadBonesCache = new WeakMap();
const modelRequestSources = new WeakMap();
const missingModelLookups = new WeakSet();

// Keep successful requests and confirmed misses. A failed read must be
// retryable, but a late rejection must not evict a replacement after a refresh.
function cacheSpawnRequest(cache, key, load) {
  const request = load().catch(error => {
    if (cache[key] === request) delete cache[key];
    throw error;
  });
  cache[key] = request;
  return request;
}

// Keep the native mesh, pick target and hierarchy. Only skip submitting
// distant bodies to the GPU, preserving other mesh and label LOD rules.
const selectZoneDetail = (mesh, camera) =>
  mesh.babylonSpawn?.bodyCulled ? null : mesh.getLOD(camera);

// Babylon checks materials and computes world matrices before asking for
// the LOD. Filter the scene's candidates earlier, keeping the LOD check
// for offscreen render targets. Picking still uses the full scene.
function installSpawnCulling(scene) {
  const original = scene.getActiveMeshCandidates;
  const filtered = { data: [], length: 0 };
  const candidates = () => {
    const source = original.call(scene);
    let count = 0;
    for (let i = 0; i < source.length; i++) {
      const mesh = source.data[i];
      if (!mesh.babylonSpawn?.bodyCulled) filtered.data[count++] = mesh;
    }
    filtered.data.length = filtered.length = count;
    return filtered;
  };
  scene.getActiveMeshCandidates = candidates;
  scene.customLODSelector = selectZoneDetail;
  return () => {
    if (scene.getActiveMeshCandidates === candidates) scene.getActiveMeshCandidates = original;
    if (scene.customLODSelector === selectZoneDetail) scene.customLODSelector = null;
  };
}

const isUsableWorldY = (value) =>
  Number.isFinite(value) && Math.abs(value) < 1000000;

const POSE_ANIMATION_PATTERN = /^(?:Clone of )?pos$/i;
const normalizeAnimationTargetName = (value) =>
  `${value ?? ''}`.replace(/^Clone of /, '').trim().toLowerCase();
const T_POSE_VALIDATION_EXCLUDED_MODELS = new Set(['tpf', 'tpm', 'tpn']);
const COMPACT_NATIVE_ARM_NORMALIZATION_MODELS = new Set([
  'qcf',
  'clm',
  'clf',
]);

// These generated files exist but cannot be rendered. Prefer their explicit
// semantic alias so each zone load does not pay for a guaranteed GLB failure.
const PREVIEW_OBJECT_MODEL_ALIASES = {
  brl: 'obj_barrel_wood_',
};

const PREVIEW_ANIMATION_DONORS = {
  // These classic guard/brownie variants ship with geometry and POS only.
  // Each mapping is based on the actual named skeleton, not its bone count:
  // BGM is an exact 25-bone match for BRM/FEM/GFM and GEF is an exact
  // 24-bone match for FEF/GFF.
  brm: 'bgm',
  fef: 'gef',
  fem: 'bgm',
  gff: 'gef',
  gfm: 'bgm',
  tot: 'sca',
  // The female Shade archive contains geometry and its bind pose but no
  // playable clips. SDM has the identical 52-node skeleton, so use its clips
  // rather than leaving SDF collapsed in the imported bind pose.
  sdf: 'sdm',
  // Neutral Shissar geometry likewise ships with only POS. SHM has the exact
  // same 74 named bones and supplies the playable movement set. SHF uses SHM
  // as a complete model fallback because retargeting its collapsed source
  // geometry deforms the body.
  shn: 'shm',
  // These variants include only the mesh and bind pose. The paired rig
  // contains every named bone in the target. Keep the target geometry,
  // proportions and materials while applying the shared motion tracks.
  fel: 'ael',
  wel: 'ael',
  gmm: 'gmn',
  spl: 'spd',
  nyd: 'nym',
  gfr: 'fgt',
  gfs: 'fgt',
  gul: 'gus',
  gum: 'gus',
  hnf: 'xhf',
  hnm: 'xhm',
  // The Vah Shir guards share the Luclin biped joints. Their additional
  // tail and armor joints keep their original transforms.
  vsg: 'hum',
  vsk: 'hum',
};

// QA escape hatch for comparing a bind-pose-only character against its
// retargeted preview animation. This is intentionally opt-in and only honored
// by Sage's validation preview, so normal zone rendering cannot silently lose
// animation coverage.
const previewAnimationDonorDisabled = () =>
  typeof window !== 'undefined' &&
  !!window.__spireSagePreview &&
  new URLSearchParams(window.location.search).get(
    'sageRaceFacePreviewDisableDonor'
  ) === '1';

// Cross-race animation donors may use the same semantic head/neck bone names
// with different local bind axes. Applying their quaternion delta can turn an
// otherwise valid face upside down even when every target resolves. Keep the
// target model's own head chain orientation; torso and limb rotations still
// provide the visible idle/movement pose that removes the T-pose.
const PREVIEW_CHARACTER_HEAD_MATERIAL_PATTERN =
  /^[a-z0-9]{3}he(?:\d{2}|sk)\d{2}$/i;
const isPreviewHeadOrNeckRotationTarget = (name) =>
  /^(?:he|head|hehead|head_head|head_point|ne|neck|neneck\d*|neck_neck\d*)$/i.test(`${name ?? ''}`);
const hasSemanticPreviewHeadTarget = (names) =>
  ['he', 'head', 'hehead', 'head_head'].some((name) => names.has(name));

const getPreviewHeadInfluencingBoneNames = (container) => {
  if (container && containerHeadBonesCache.has(container)) {
    return containerHeadBonesCache.get(container);
  }
  const names = new Set();
  for (const mesh of container?.meshes ?? []) {
    const material = mesh?.material;
    const materials = Array.isArray(material?.subMaterials)
      ? material.subMaterials
      : [material];
    const isHeadMesh = materials.some((candidate) =>
      PREVIEW_CHARACTER_HEAD_MATERIAL_PATTERN.test(
        `${candidate?.name ?? ''}`.replace(/_mdf.*$/i, '')
      )
    );
    if (!isHeadMesh) {
      continue;
    }
    const skeleton = mesh?.skeleton ?? container?.skeletons?.[0];
    for (const name of influencingBoneNames(mesh, skeleton)) names.add(name);
  }
  if (container) {
    containerHeadBonesCache.set(container, names);
  }
  return names;
};

const INTENTIONAL_SOLID_TEXTURES = new Set(['DERCH0001']);

/**
 * @typedef {import('@babylonjs/core').AssetContainer} AssetContainer
 */
class SpawnController extends GameControllerChild {
  /**
   * @type {Object.<number, BabylonSpawn>}
   */
  spawns = {};

  loadCallbacks = [];
  clickCallbacks = [];

  /**
   * @type {Object.<string, Promise<AssetContainer>}
   */
  assetContainers = {};
  assetScene = null;
  assetRoot = null;
  modelAvailabilityPromises = {};

  assetFallbacks = {};
  missingAssets = {};
  resolvedModelAssets = {};

  /**
   * @type {Mesh}
   */
  baseSphere = null;

  /**
   * @type {Mesh}
   */
  zoneSpawnsNode = null;
  nameplateStacks = [];

  tubePath = [];
  pathPoints = [];
  spawnLoadToken = 0;
  spawnUpdates = new Map();
  missingSpawnMarkers = new Map();
  missingSpawnTemplate = null;
  lastDistanceCheck = 0;
  selectedSpawnId = null;
  targetRing = null;
  targetRingMaterial = null;
  draftSource = null;
  _spawnList = [];
  _spawnListDirty = true;
  _labelScratch = [];
  _renderLayoutVersion = 0;
  _lastRenderState = null;
  _lastAddedSpawn = null;

  getSpawnList() {
    if (this._spawnListDirty) {
      this._spawnList = Object.values(this.spawns);
      this._spawnListDirty = false;
    }
    return this._spawnList;
  }

  markRenderLayoutDirty(listChanged = false) {
    this._renderLayoutVersion++;
    if (listChanged) {
      this._spawnListDirty = true;
    }
  }

  addClickCallback = (cb) => {
    this.clickCallbacks.push(cb);
  };
  removeClickCallback = (cb) => {
    this.clickCallbacks = this.clickCallbacks.filter((l) => l !== cb);
  };

  /** @type {import('@babylonjs/core').Octree<AbstractMesh>} */

  constructor() {
    super();
    this.sceneMouseDown = this.sceneMouseDown.bind(this);
    this.renderCallback = this.renderCallback.bind(this);
  }

  pointerObserver = null;
  restoreSpawnCulling = null;

  disposeSpawnVisuals() {
    const spawns = Object.values(this.spawns);
    // Disposing a bone makes Babylon search every active animation track.
    // Stop the spawn groups in scene order before the first bone goes away.
    // Terrain and door animations must survive a spawn-only reload.
    const groups = new Set(spawns.flatMap(spawn => spawn.animationGroups ?? []));
    for (const group of this.currentScene?.animationGroups ?? []) {
      if (groups.has(group)) group.stop();
    }
    for (const spawn of spawns) spawn.dispose();
    this.spawns = {};
    this.markRenderLayoutDirty(true);
    this.draftSource = null;
    this.nameplateStacks = [];
    for (const marker of this.missingSpawnMarkers.values()) marker.dispose();
    this.missingSpawnMarkers.clear();
    this.missingSpawnTemplate?.dispose(false, true);
    this.missingSpawnTemplate = null;
  }

  dispose() {
    this.spawnLoadToken++;
    this.spawnUpdates.clear();
    this.actions.setSpawnProgress(null);
    this.clearAssetContainer();
    this.clearSpawnSelection();
    this.restoreSpawnCulling?.();
    this.restoreSpawnCulling = null;
    if (this.currentScene) {
      this.currentScene.unregisterBeforeRender(this.renderCallback);
      if (this.pointerObserver) {
        this.currentScene.onPointerObservable.remove(this.pointerObserver);
      }
    }
    this.pointerObserver = null;
    this.disposeSpawnVisuals();
    this._spawnList = [];
    this._spawnListDirty = true;
    this.baseSphere?.dispose();
    this.sphereMat?.dispose();
    this.zoneSpawnsNode?.dispose();
    this.baseSphere = null;
    this.sphereMat = null;
    this.targetRingMaterial?.dispose(false, true);
    this.targetRingMaterial = null;
    this.zoneSpawnsNode = null;
  }

  // Day/night spawns can share a location. Separate their labels in world
  // space and let each label select its own row without moving either NPC.
  layoutSpawnNameplates() {
    const locations = new Map();
    for (const spawn of Object.values(this.spawns)) {
      const plane = spawn.nameplateMesh;
      const root = spawn.rootNode;
      // Distance culling can re-enable roots without another layout. Keep
      // their slots, excluding only an actor replaced by a live preview.
      if (!root || root.isDisposed() || this.draftSource?.id === spawn.spawnEntry.id || !plane || plane.isDisposed()) {
        continue;
      }
      const { baseY, planeHeight } = plane.metadata;
      plane.metadata.stackOffset = 0;
      plane.metadata.stack = null;
      zoomNameplate(plane, plane.scaling.y);
      plane.isPickable = false;
      const scale = Math.abs(root.scaling.y) || 1;
      const bottom = root.position.y + (baseY - planeHeight / 2) * scale;
      const key = `${root.position.x},${root.position.z}`;
      if (!locations.has(key)) locations.set(key, []);
      locations.get(key).push({ plane, bottom, scale, height: planeHeight * scale });
    }
    this.nameplateStacks = [...locations.values()].filter(labels => labels.length > 1);
    for (const labels of this.nameplateStacks) {
      labels.sort((a, b) => a.bottom - b.bottom);
    }
    this.spaceNameplateStacks();
    this.markRenderLayoutDirty();
  }

  spaceNameplateStacks() {
    for (const labels of this.nameplateStacks) {
      let top = -Infinity;
      let previous;
      for (const { plane, bottom, height, scale } of labels) {
        if (plane.isDisposed()) {
          continue;
        }
        const offset = Math.max(0, top - bottom);
        const targetStackOffset = offset / scale;
        if (Math.abs((plane.metadata.stackOffset ?? 0) - targetStackOffset) > 1e-4) {
          plane.metadata.stackOffset = targetStackOffset;
          zoomNameplate(plane, plane.scaling.y);
        }
        top = bottom + offset + height * plane.scaling.y;
        if (offset > 0) {
          previous.isPickable = true;
          plane.isPickable = true;
          const stack = previous.metadata.stack ?? {};
          stack.top = top;
          previous.metadata.stack = stack;
          plane.metadata.stack = stack;
        } else {
          plane.metadata.stack = null;
          plane.isPickable = false;
        }
        previous = plane;
      }
    }
  }

  clearSpawnSelection({ clearPath = true } = {}) {
    this.CameraController?.clearSpawnFocus();
    this.spawns[this.selectedSpawnId]?.demoteSelectedLiveAnimation?.();
    this.selectedSpawnId = null;
    this.markRenderLayoutDirty();
    if (this.targetRing) {
      this.ZoneController?.glowLayer?.removeIncludedOnlyMesh?.(this.targetRing);
      this.targetRing.dispose();
      this.targetRing = null;
    }
    if (clearPath) {
      this.showSpawnPath([]);
    }
  }

  getSpawnVisual(spawn) {
    if (!spawn) {
      return null;
    }
    const spawnId =
      spawn.__spireSpawnId ??
      spawn.id ??
      spawn.spawn2_id ??
      spawn.spawn_id;
    return this.spawns[spawnId] ?? null;
  }

  getSpawnSelectionRadius(babylonSpawn) {
    const bounds = babylonSpawn?.getVisualBounds();
    if (!bounds) return 4;
    // Wings, tails and spider legs can stretch the footprint across a room.
    // Keep the ring near the body even when the idle pose changes.
    const pose = babylonSpawn.getActiveAnimationBounds();
    const height = pose?.topY > pose?.groundY
      ? (pose.topY - pose.groundY) * Math.abs(babylonSpawn.rootNode.scaling.y)
      : bounds.height;
    const radius = Math.max(bounds.width, bounds.depth) * 0.6;
    return Math.max(1.25, Math.min(18, height * 0.8, Math.max(2.5, radius)));
  }

  getSpawnGroundY(babylonSpawn) {
    // Selection can run before the first rendered pose of a replacement
    // actor. At that point the foot bounds can still be in the bind pose.
    // Use the same floor as placement, even on frames with a lifted foot.
    const floor = babylonSpawn?.rootNode?.metadata?.spawnGroundY;
    if (isUsableWorldY(floor)) return floor;
    const groundY =
      typeof babylonSpawn?.getGroundReferenceWorldY === 'function'
        ? babylonSpawn.getGroundReferenceWorldY()
        : null;
    if (isUsableWorldY(groundY)) {
      return groundY;
    }
    const rootY = Number(babylonSpawn?.rootNode?.position?.y);
    return Number.isFinite(rootY) ? rootY : 0;
  }

  getTargetRingPath(center, radius, y, segments = 72) {
    // Follow the local slope with a single floor pick. Keep a horizontal
    // ring in the air and beside cliffs or near-vertical collision faces.
    const ray = new Ray(new Vector3(center.x, y + 0.25, center.z), new Vector3(0, -1, 0), 0.6);
    const [hit] = this.ZoneController.surfaceIntersections(ray);
    const normal = hit?.getNormal(true, false);
    const path = [];
    for (let i = 0; i <= segments; i++) {
      const angle = (Math.PI * 2 * i) / segments;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      const slope = normal && Math.abs(normal.y) > 0.7 ? (normal.x * x + normal.z * z) / normal.y : 0;
      path.push(new Vector3(x, -slope, z));
    }
    return path;
  }

  getTargetRingMaterial() {
    const materialDisposed =
      typeof this.targetRingMaterial?.isDisposed === 'function'
        ? this.targetRingMaterial.isDisposed()
        : this.targetRingMaterial?.isDisposed === true;
    if (!this.targetRingMaterial || materialDisposed) {
      this.targetRingMaterial = ringMaterial(this.currentScene, 'target', '#ffb52e');
    }
    return this.targetRingMaterial;
  }

  // The editor has one preview. A save can replace the source actor and
  // its ring while that preview still owns the view.
  hideDraftSource(id) {
    if (id === null || id === undefined) {
      return;
    }
    const source = { id };
    this.draftSource = source;
    const getRoot = () => this.spawns[id]?.rootNode ?? this.missingSpawnMarkers.get(id);
    const getRing = () => this.targetRing?.metadata?.spawnId === id ? this.targetRing : null;
    const original = getRoot();
    const visible = original?.isEnabled(false);
    original?.setEnabled(false);
    getRing()?.setEnabled(false);
    this.layoutSpawnNameplates();
    return () => {
      if (this.draftSource !== source) {
        return;
      }
      this.draftSource = null;
      const root = getRoot();
      if (root && !root.isDisposed() && (root !== original || visible)) {
        root.setEnabled(true);
      }
      getRing()?.setEnabled(true);
    };
  }

  showTargetRing(spawn) {
    const babylonSpawn = this.getSpawnVisual(spawn);
    const root = babylonSpawn?.rootNode;
    if (this.targetRing) {
      this.ZoneController?.glowLayer?.removeIncludedOnlyMesh?.(this.targetRing);
      this.targetRing.dispose();
      this.targetRing = null;
    }

    // Empty groups and missing client models are still editable spawn points.
    // Show their actual coordinates without inventing a replacement character.
    if (!this.currentScene || (!root && ![spawn.x, spawn.y, spawn.z].every(Number.isFinite))) {
      return;
    }
    const center = root?.position ?? new Vector3(spawn.y, spawn.z, spawn.x);
    const radius = this.missingSpawnMarkers.has(spawn.id) ? 1.75 : this.getSpawnSelectionRadius(babylonSpawn);
    const groundY = root ? this.getSpawnGroundY(babylonSpawn) : center.y;
    const path = this.getTargetRingPath(center, radius, groundY + 0.08);
    const ring = ringBand('spawn-target-ring', path, radius, this.getTargetRingMaterial());
    ring.position.set(center.x, groundY + 0.08, center.z);
    ring.forceRenderingWhenOccluded = true;
    if (AbstractMesh?.OCCLUSION_TYPE_OPTIMISTIC !== undefined) {
      ring.occlusionType = AbstractMesh.OCCLUSION_TYPE_OPTIMISTIC;
    }
    ring.metadata = {
      targetRing: true,
      spawnId   : spawn.__spireSpawnId ?? spawn.id,
    };
    // The writer can rebuild the ring on each optimistic edit or rollback.
    // While the model is hidden only the preview's placement guide belongs here.
    if (this.draftSource?.id === ring.metadata.spawnId) {
      ring.setEnabled(false);
    }
    if (this.zoneSpawnsNode) {
      ring.parent = this.zoneSpawnsNode;
    }
    ring.computeWorldMatrix(true);
    this.ZoneController?.glowLayer?.addIncludedOnlyMesh?.(ring);
    this.targetRing = ring;
  }

  selectSpawn(spawn, { showPath = true } = {}) {
    if (!spawn || spawn.gridIdx !== undefined) {
      return;
    }
    const nextSelectedSpawnId =
      spawn.__spireSpawnId ??
      spawn.id ??
      spawn.spawn2_id ??
      spawn.spawn_id ??
      null;
    if (this.selectedSpawnId !== nextSelectedSpawnId) {
      this.spawns[this.selectedSpawnId]?.demoteSelectedLiveAnimation?.();
      if (this.missingSpawnMarkers.has(nextSelectedSpawnId)) {
        this.gc.openAlert?.('NPC model unavailable', 'warning');
      }
    }
    this.selectedSpawnId = nextSelectedSpawnId;
    this.markRenderLayoutDirty();
    const selectedVisual = this.getSpawnVisual(spawn);
    selectedVisual?.setBodyCulled(false);
    this.CameraController.clearSpawnFocus(selectedVisual?.nameplateMesh);
    if (selectedVisual?.staticPreviewPoseApplied) {
      void selectedVisual.promoteToLiveAnimation?.();
    }
    this.showTargetRing(spawn);
    const ring = this.targetRing;
    if (ring && !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
      const start = performance.now();
      const settle = now => {
        if (this.targetRing !== ring || ring.isDisposed()) return;
        const t = Math.min(1, Math.max(0, now - start) / 210);
        ring.scaling.setAll(1 + 0.22 * (1 - t) ** 3);
        if (t < 1) requestAnimationFrame(settle);
      };
      requestAnimationFrame(settle);
    }
    if (showPath) {
      this.showSpawnPath(spawn.pathgrid ? spawn.grid ?? [] : []);
    }
  }

  setupSpawnController() {
    this.sphereMat = new StandardMaterial(
      'zone-spawns-material',
      this.currentScene
    );
    this.pointerObserver = this.currentScene.onPointerObservable.add(
      this.sceneMouseDown, PointerEventTypes.POINTERDOWN
    );
    this.currentScene.unregisterBeforeRender(this.renderCallback);
    this.currentScene.registerBeforeRender(this.renderCallback);
    if (window.__spireSagePreview && !this.currentScene.customLODSelector) {
      this.restoreSpawnCulling?.();
      this.restoreSpawnCulling = installSpawnCulling(this.currentScene);
    }
  }

  beginWaypointDrag(event, index) {
    const node = this.dynamicPlanes[index]?.parent;
    if (!node || !event || this.planeDragTarget || !this.updateWaypoint) {
      return;
    }
    const start = node.position.clone();
    const listeners = new AbortController();
    const { signal } = listeners;
    this.planeDragTarget = node;
    this.CameraController.endDrag();
    if (this.canvas.hasPointerCapture?.(event.pointerId) === false && event.isTrusted) {
      this.canvas.setPointerCapture(event.pointerId);
    }

    const finish = (commit) => {
      if (signal.aborted) {
        return;
      }
      listeners.abort();
      if (this.canvas?.hasPointerCapture?.(event.pointerId)) {
        this.canvas.releasePointerCapture(event.pointerId);
      }
      this.planeDragTarget = null;
      this.cancelWaypointDrag = null;
      if (!commit || (!node.position.equals(start) &&
          this.updateWaypoint(this.pathPoints[index], node.position) === false)) {
        node.position.copyFrom(start);
        // A second click can arrive before the next frame. Restore picking
        // bounds synchronously along with the visible path.
        node.computeWorldMatrix(true);
        this.dynamicPlanes[index]?.computeWorldMatrix(true);
        this.updateTube();
        return;
      }
      this.editSpawn({ gridIdx: index });
    };
    this.cancelWaypointDrag = () => finish(false);
    this.canvas.addEventListener('pointermove', (move) => {
      if (move.pointerId === event.pointerId && move.buttons === 1) {
        this.dragWaypoint(move);
      }
    }, { signal });
    window.addEventListener('pointerup', (up) => {
      if (up.pointerId === event.pointerId) {
        finish(true);
      }
    }, { signal });
    window.addEventListener('pointercancel', this.cancelWaypointDrag, { signal });
    window.addEventListener('blur', this.cancelWaypointDrag, { signal });
    window.addEventListener('keydown', (key) => {
      if (key.key === 'Escape') {
        key.stopImmediatePropagation();
        finish(false);
      }
    }, { signal, capture: true });
  }

  dragWaypoint(event) {
    const node = this.planeDragTarget;
    const point = this.ZoneController.pickZonePoint(event);
    if (!node || !point) {
      return;
    }
    node.position.copyFrom(point);
    this.tubePath[node.metadata.idx] = node.position;
    this.updateTube();
  }

  focusSpawn(spawn, panelOpen = true) {
    const framing = this.getSpawnFraming(spawn, panelOpen);
    if (framing) this.CameraController.frameSelection(framing);
  }

  getSpawnFraming(spawn, panelOpen) {
    const actor = this.getSpawnVisual(spawn);
    const bounds = actor?.getVisualBounds?.();
    const base = actor?.rootNode ? this.getSpawnGroundY(actor) : spawn.z;
    const label = actor?.nameplateMesh;
    const scale = Math.abs(actor?.rootNode?.scaling.y) || 1;
    const labelY = label ? actor.rootNode.position.y +
      (label.metadata.baseY + (label.metadata.stackOffset ?? 0)) * scale : base;
    const top = label?.metadata.stack?.top ??
      (labelY + (label?.metadata.planeHeight ?? 0) * scale / 2);
    const height = Math.max(1, bounds?.height ?? 6, top - base);
    const span = Math.max(bounds?.width ?? 0, bounds?.depth ?? 0);
    const extent = Math.max(height, span);
    const camera = this.CameraController?.camera;
    if (!camera || !Number.isFinite(extent)) {
      return null;
    }
    const distance = Math.max(7, extent * 0.82 / Math.tan(camera.fov / 2));
    const heading = spawnYaw(spawn.heading) - Math.PI / 2;
    const target = new Vector3(spawn.y, base + height * 0.54, spawn.x);
    return {
      spawnId: spawn.__spireSpawnId ?? spawn.id,
      target, heading, distance, height, panelWidth: panelOpen ? 340 : 0,
      label, labelY, span,
    };
  }

  dynamicPlanes = [];

  renderCallback() {
    const distance = this.gc.settings?.spawnLOD;
    const scene = this.currentScene;
    const camera = scene.activeCamera;
    const spawnsVisible = Boolean(this.zoneSpawnsNode && this.zoneSpawnsNode.isEnabled(false));
    if (!spawnsVisible) {
      this._lastRenderState = null;
      return;
    }
    if (scene.customLODSelector === selectZoneDetail && camera) {
      const engine = scene.getEngine();
      const renderHeight = engine.getRenderHeight();
      const hwScale = engine.getHardwareScalingLevel() || 1;
      const projY = Math.abs(camera.getProjectionMatrix().m[5]);
      const focalPixels = renderHeight * camera.viewport.height * projY / 2;
      const view = camera.getViewMatrix().m;
      // Derive CSS canvas size without forcing a per-frame DOM layout flush.
      const width = renderHeight ? engine.getRenderWidth() * hwScale : this.canvas.clientWidth;
      const height = renderHeight ? renderHeight * hwScale : this.canvas.clientHeight;
      const focal = height * projY / 2;
      const selected = this.spawns[this.selectedSpawnId];
      const allow = !this.gc.settings.glow && camera.mode === 0;
      const selRoot = selected?.rootNode;
      const selX = selRoot ? selRoot.position.x : 0;
      const selY = selRoot ? selRoot.position.y : 0;
      const selZ = selRoot ? selRoot.position.z : 0;
      const selScaleY = selRoot ? selRoot.scaling.y : 0;
      const selLabelGroup = selected?.nameplateMesh?.renderingGroupId ?? -1;
      const selLabelBaseY = selected?.nameplateMesh?.metadata?.baseY ?? 0;
      const focusedLabel = this.CameraController?.selectionView?.selection?.label ?? null;
      const focusedLabelGroup = focusedLabel?.renderingGroupId ?? -1;
      const lastAddedDraft = Boolean(this._lastAddedSpawn?.isDraft);

      const prev = this._lastRenderState;
      let unchanged = prev !== null &&
        prev.version === this._renderLayoutVersion &&
        prev.selectedSpawnId === this.selectedSpawnId &&
        prev.allow === allow &&
        prev.cameraMode === camera.mode &&
        prev.width === width &&
        prev.height === height &&
        prev.focal === focal &&
        prev.focalPixels === focalPixels &&
        prev.selX === selX &&
        prev.selY === selY &&
        prev.selZ === selZ &&
        prev.selScaleY === selScaleY &&
        prev.selLabelGroup === selLabelGroup &&
        prev.selLabelBaseY === selLabelBaseY &&
        prev.focusedLabel === focusedLabel &&
        prev.focusedLabelGroup === focusedLabelGroup &&
        prev.lastAddedDraft === lastAddedDraft;
      if (unchanged) {
        const pv = prev.view;
        for (let i = 0; i < 16; i++) {
          if (pv[i] !== view[i]) {
            unchanged = false;
            break;
          }
        }
      }

      if (!unchanged) {
        if (!prev) {
          this._lastRenderState = {
            view: new Float32Array(view),
            version: this._renderLayoutVersion,
            selectedSpawnId: this.selectedSpawnId,
            allow,
            cameraMode: camera.mode,
            width,
            height,
            focal,
            focalPixels,
            selX,
            selY,
            selZ,
            selScaleY,
            selLabelGroup,
            selLabelBaseY,
            focusedLabel,
            focusedLabelGroup,
            lastAddedDraft,
          };
        } else {
          prev.view.set(view);
          prev.version = this._renderLayoutVersion;
          prev.selectedSpawnId = this.selectedSpawnId;
          prev.allow = allow;
          prev.cameraMode = camera.mode;
          prev.width = width;
          prev.height = height;
          prev.focal = focal;
          prev.focalPixels = focalPixels;
          prev.selX = selX;
          prev.selY = selY;
          prev.selZ = selZ;
          prev.selScaleY = selScaleY;
          prev.selLabelGroup = selLabelGroup;
          prev.selLabelBaseY = selLabelBaseY;
          prev.focusedLabel = focusedLabel;
          prev.focusedLabelGroup = focusedLabelGroup;
          prev.lastAddedDraft = lastAddedDraft;
        }
        const labels = this._labelScratch;
        labels.length = 0;
        const spawnList = this.getSpawnList();
        for (let i = 0; i < spawnList.length; i++) {
          const spawn = spawnList[i];
          const root = spawn.rootNode;
          if (!root || root.isDisposed()) continue;
          const p = root.position;
          const depth = Math.abs(view[2] * p.x + view[6] * p.y + view[10] * p.z + view[14]);
          const label = spawn.nameplateMesh;
          if (label) {
            sizeWorldNameplate(label, view, focal, width, labels);
          }
          const bounds = spawn.animationBoundsSafety;
          const background = spawn !== selected && !spawn.isDraft && bounds?.pass === true;
          spawn.setBodyCulled(background &&
            (!camera.isInFrustum(spawn) ||
              (allow && belowSpawnDetail(bounds, root.scaling.y, depth, focalPixels))),
          background && (!root.isEnabled(false) || (camera.mode === 0 &&
            idleTooSmall(bounds, root.scaling.y, depth, focalPixels, spawn.idlePaused))));
        }
        this.spaceNameplateStacks();
        separateNameplates(labels, view, focal, width, height);
      }
    } else if (this.nameplateStacks.length) {
      this.spaceNameplateStacks();
    }
    if (window.__spireSagePreview && distance < 50000 && this.gc.settings.showSpawns &&
        performance.now() - this.lastDistanceCheck > 150) {
      this.setSpawnLOD(distance);
    }
    if (!this.dynamicPlanes.length) return;
    const selected = this.spawns[this.selectedSpawnId];
    const actor = selected?.rootNode;
    const floor = actor?.metadata?.spawnGroundY ?? actor?.position.y;
    const top = actor && actor.position.y + (selected.nameplateMesh?.metadata.baseY ?? 0) * actor.scaling.y;
    for (const plane of this.dynamicPlanes) {
      const distance = Vector3.Distance(camera.position, plane.getAbsolutePosition());
      // The actor's pivot can be far below the first waypoint on a short
      // race. Keep the handle pickable and its number beside the actor.
      const box = plane.parent;
      const overlaps = actor?.isEnabled() && box !== this.planeDragTarget &&
        box.position.y >= floor - 0.4 && box.position.y <= top + 0.4 &&
        Math.hypot(actor.position.x - box.position.x, actor.position.z - box.position.z) < 0.7;
      box.visibility = overlaps ? 0.2 : 1;
      plane.scaling.setAll(Math.max(distance / 160, overlaps ? 0.32 : 0.5));
      if (overlaps) {
        plane.position.copyFrom(camera.getDirection(BABYLON.Axis.X)).scaleInPlace(
          Math.min(3, Math.max(1.1, 1.5 * actor.scaling.y))
        );
      } else {
        plane.position.set(0, plane.metadata.offsetY, 0);
      }
    }
  }

  updateTube() {
    const scene = this.currentScene;
    const tube = scene.getMeshById('spawn-path');

    if (tube && this.tubePath.length > 1) {
      MeshBuilder.CreateTube(
        'tube',
        {
          path    : this.tubePath,
          radius  : 0.09,
          instance: tube,
        },
        scene
      );
    }
  }

  createGridNode(tube, point, tubeMaterial, idx, selectedIdx) {
    const scene = this.currentScene;
    if (!scene) {
      return;
    }
    const name = `box${idx}`;
    // Create box with initial size, will scale later
    const selected = idx === selectedIdx;
    const size = selected ? 0.72 : 0.55;
    const box = MeshBuilder.CreateBox(
      name,
      { height: size, width: size, depth: size },
      scene
    );
    box.parent = tube;
    box.position = point;
    box.isPickable = true;
    box.material = selected ? tubeMaterial.clone('tubeMaterialSelected') : tubeMaterial;
    if (selected) {
      box.material.emissiveColor = new Color3(1, 0.58, 0.08);
    }
    box.metadata = {
      emissiveColor: selected ? new Color3(1, 0.5, 0) : new Color3(0, 0.5, 1),
      idx,
      spawn        : { gridIdx: idx },
    };
    this.ZoneController.glowLayer.addIncludedOnlyMesh(box);

    // Create a dynamic texture for the label
    const dynamicTexture = new DynamicTexture(
      `dynamicTexture${idx}`,
      { width: 256, height: 256 },
      scene,
      false
    );
    dynamicTexture.hasAlpha = true;

    // Define the text, font, and colors
    const text = String(this.pathPoints[idx].number ?? idx + 1);
    const font = `bold ${Math.min(150, 320 / text.length)}px Arial`;
    const context = dynamicTexture.getContext();
    context.font = font;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.strokeStyle = 'black';
    context.lineWidth = 12;
    context.strokeText(text, 128, 128);
    context.fillStyle = selected ? '#ffca50' : 'white';
    context.fillText(text, 128, 128);
    dynamicTexture.update();

    // Create a plane for the billboard
    const plane = MeshBuilder.CreatePlane(
      `labelPlane${idx}`,
      { width: 2.3, height: 2.3 },
      scene
    );
    plane.material = new StandardMaterial(`labelMat${idx}`, scene);
    plane.material.diffuseTexture = dynamicTexture;
    plane.material.emissiveColor = new Color3(1, 1, 1); // Set emissive color to make it visible in dark scenes
    plane.material.backFaceCulling = false; // Ensure the texture is visible from all angles
    this.ZoneController.glowLayer.addIncludedOnlyMesh(plane);
    plane.metadata = {
      offsetY: 1 + size,
      emissiveColor: selected ? new Color3(1, 0.5, 0) : new Color3(0, 0, 0),
      occludedColor: new Color3(1, 1, 1),
      spawn        : {
        gridIdx: idx,
      },
    };

    // Position the plane above the box
    plane.position = new Vector3(0, plane.metadata.offsetY, 0);
    plane.parent = box;
    plane.billboardMode = Mesh.BILLBOARDMODE_ALL;
    plane.isPickable = true;
    this.dynamicPlanes.push(plane);
  }

  showSpawnPath(coords, selectedIdx, updateCallback) {
    this.cancelWaypointDrag?.();
    this.updateWaypoint = updateCallback;
    this.dynamicPlanes = [];
    const previous = this.spawnPath;
    this.spawnPath = null;
    if (previous && !previous.isDisposed()) {
      for (const mesh of [previous, ...previous.getChildMeshes()]) {
        this.ZoneController.glowLayer?.removeIncludedOnlyMesh(mesh);
      }
      previous.dispose(false, true);
    }
    this.pathPoints = [];
    this.tubePath = [];
    if (!this.currentScene || this.currentScene.isDisposed || !coords?.length) {
      return;
    }

    const path = coords.map((a) => new Vector3(a.y, a.z, a.x));
    this.pathPoints = coords;
    this.tubePath = path;
    const tube = path.length === 1
      ? new Mesh('spawn-path', this.currentScene)
      : MeshBuilder.CreateTube('spawn-path', {
        path,
        radius         : 0.09,
        sideOrientation: Mesh.DOUBLESIDE,
        updatable      : true,
      }, this.currentScene);
    tube.isPickable = false;
    this.spawnPath = tube;
    const tubeMaterial = new StandardMaterial(
      'tubeMaterial',
      this.currentScene
    );
    tube.material = tubeMaterial;
    tubeMaterial.disableLighting = true;
    tubeMaterial.emissiveColor = new Color3(0.06, 0.55, 0.92);
    this.ZoneController.glowLayer.addIncludedOnlyMesh(tube);
    tube.metadata = {
      emissiveColor: new Color3(0, 0.5, 1),
    };

    if (updateCallback) {
      for (let i = 0; i < path.length; i++) {
        this.createGridNode(
          tube,
          path[i],
          tubeMaterial,
          i,
          selectedIdx
        );
      }
    }
  }

  async editSpawn(spawn) {
    const token = this.spawnLoadToken;
    // A drawer with unsaved changes can veto switching selection.
    for (const callback of this.clickCallbacks) {
      if (await callback(spawn) === false || token !== this.spawnLoadToken) {
        return;
      }
    }
    if (spawn.gridIdx === undefined) {
      this.selectSpawn(spawn, { showPath: false });
    }
  }

  sceneMouseDown(pointer) {
    const { event, type } = pointer;
    const zone = this.ZoneController;
    if (type !== PointerEventTypes.POINTERDOWN || zone.pickingRaycast || this.CameraController.play || this.CameraController.liveClick ||
        event?.button > 0 || hasScenePopup()) return;

    // Babylon picks when this is read. Skip it for every other pointer event.
    const mesh = pointer.pickInfo?.pickedMesh;
    const spawn = mesh?.metadata?.spawn;
    if (spawn?.gridIdx !== undefined) {
      this.beginWaypointDrag(event, spawn.gridIdx);
      return;
    }
    if (!event) {
      if (spawn) this.editSpawn(spawn);
      return;
    }
    if (mesh?.metadata?.locationId || (zone.doorNode && mesh?.isDescendantOf(zone.doorNode))) {
      const drag = this.CameraController.drag;
      if (drag?.pointerId === event.pointerId && drag.button === 0) drag.onClick = null;
    }
  }

  pickSpawnAt(event) {
    const zone = this.ZoneController;
    if (!zone.scene || !this.clickCallbacks.length || this.planeDragTarget) return;
    const row = pickSceneSpawn(zone, this.canvas, event, (spawn) => {
      this.canvas.dispatchEvent(new CustomEvent('sage-spawn-group', {
        detail: { id: spawn.__spireSpawnId ?? spawn.id, left: event.clientX, top: event.clientY },
      }));
    });
    if (row) this.editSpawn(row);
  }

  async rebuildCharacter(model, reason, missingTextures = []) {
    console.warn(`Refreshing ${model} before first use`, reason, missingTextures);
    return processCharacterModelArchive(
      model,
      { ...this.gc.settings, forceReload: true },
      this.gc.rootFileSystemHandle,
      null,
      [],
      { stopAfterFirstSuccessfulSource: true }
    );
  }

  async loadAssetContainerFromEQ(folder, file, scene = this.currentScene, skin, livePose = false) {
    const model = file.replace(/\.glb$/i, '').toLowerCase();
    let fullSnapshot;
    const prepare = livePose ? json => {
      const snapshot = {};
      if (retainLivePoseClips({ json }, snapshot)) {
        fullSnapshot = snapshot;
        return snapshot;
      }
      return null;
    } : undefined;
    const refreshModel = folder === 'models' && !skin && this.isPreviewCharacter(model)
      ? async ({ nodes }) => {
        const policy = nodes?.find(node => node.extras?.spireCharacterModelCacheVersion != null)?.extras;
        if (!policy || policy.spireCharacterModelCacheVersion === PREVIEW_CHARACTER_MODEL_CACHE_VERSION ||
            scene !== this.currentScene || scene?.isDisposed) return null;
        // Read the replacement without another refresh callback. If the
        // source archive is unavailable, keep using the original GLB.
        if (!await this.rebuildCharacter(model, 'stale-character-model-cache-version')) return null;
        if (scene !== this.currentScene || scene?.isDisposed) return null;
        return this.gc.loadEQGltfFile(folder, file, skin, null, prepare);
      }
      : null;
    let fileBuffer = null;
    if (livePose && folder === 'models' && !skin) {
      const handoff = takeHandoffLiveModel(file);
      if (handoff) {
        fullSnapshot = { binCompacted: true };
        if (handoff.fullyHydrated) {
          fileBuffer = handoff.buffer;
        } else {
          fileBuffer = await this.gc.loadEQGltfFile?.(folder, file, skin, null, null, handoff.buffer);
        }
      }
    }
    if (!fileBuffer) {
      fileBuffer = await this.gc.loadEQGltfFile?.(folder, file, skin, refreshModel, prepare);
    }
    if (!fileBuffer && folder === 'models') {
      fileBuffer = await this.gc.loadEQGltfFile?.('objects', file, undefined, null, prepare);
    }
    if (!fileBuffer || scene !== this.currentScene || scene?.isDisposed) {
      return null;
    }
    const rawData = ArrayBuffer.isView(fileBuffer)
      ? fileBuffer
      : new Uint8Array(fileBuffer);
    const load = async (onParsed) => {
      const container = await LoadAssetContainerAsync(rawData, scene, {
        pluginExtension: '.glb',
        pluginOptions: onParsed ? { gltf: { onParsed } } : undefined,
      });
      // Babylon starts the first clip on import. Cached template bones must
      // stay at rest. Only the instances selected for display should animate.
      for (const group of container.animationGroups) {
        if (group.isStarted) group.stop();
      }
      if (folder === 'models') repairCachedHipScale(container.animationGroups);
      return container;
    };
    let reloadedFull = false;
    const reloadFull = () => {
      reloadedFull = true;
      return this.loadAssetContainerFromEQ(folder, file, scene, skin, false);
    };
    const container = livePose
      ? await loadLivePoseContainer(load, () => scene !== this.currentScene || scene?.isDisposed, fullSnapshot, reloadFull)
      : await load();
    if (container && folder === 'models' && !reloadedFull) await this.applyModelMaterials(container, scene);
    return container;
  }

  async applyModelMaterials(container, scene) {
    const textures = new Map();
    for (const material of container.materials) {
      const extras = material.metadata?.gltf?.extras;
      if (extras?.spireAdditive) material.alphaMode = Constants.ALPHA_ADD;
      const { name, intensity } = extras?.spireSphereMap ?? {};
      if (!name) continue;
      if (!textures.has(name)) {
        const bytes = await getEQFile('textures', `${name}.png`).catch(() => null);
        if (scene.isDisposed || this.currentScene !== scene) return;
        if (!bytes?.byteLength) continue;
        // EQG provides a two-dimensional reflection image. Keep its
        // lifetime tied to the container, including shared material slots.
        const map = Texture.LoadFromDataString(`${name}.png`, new Uint8Array(bytes), scene, true);
        map.coordinatesMode = Texture.SPHERICAL_MODE;
        container.textures.push(map);
        textures.set(name, map);
      }
      material.reflectionTexture = textures.get(name);
      material.environmentIntensity = intensity;
    }
  }

  assetCacheScene() {
    const scene = this.currentScene;
    const root = this.gc.rootFileSystemHandle;
    if (this.assetScene !== scene || this.assetRoot !== root) {
      this.clearAssetContainer();
      this.assetScene = scene;
      this.assetRoot = root;
    }
    return scene;
  }

  ownsAssetRequest(scene, key, request, cache = this.assetContainers) {
    return scene === this.currentScene && !scene?.isDisposed &&
      this.assetRoot === this.gc.rootFileSystemHandle && cache[key] === request;
  }

  // Live can reuse an existing full rig, but its reduced import must never
  // be returned to Edit, Play or Model Review.
  assetCacheKey(key, livePose) {
    return livePose && !this.assetContainers[key] ? `${key}/live` : key;
  }

  getCachedAssetContainer(folder, file, skin, livePose = false) {
    const scene = this.assetCacheScene();
    const path = `${folder}/${file}${skin ? `/skin/${skin}` : ''}`;
    const key = this.assetCacheKey(path, livePose);
    const cache = this.assetContainers;
    if (!cache[key]) {
      const current = () => this.ownsAssetRequest(scene, key, request);
      const finish = (container) => {
        if (!container) return null;
        if (current()) {
          this.sharedAssetTemplates.add(container);
          return container;
        }
        // A replacement can return the same template. Let it publish first
        // without holding up the cancelled caller.
        const release = () => {
          if (!this.sharedAssetTemplates.has(container)) container.dispose?.();
        };
        const replacement = this.assetContainers[key] ?? this.assetContainers[this.assetCacheKey(path, true)];
        if (replacement && replacement !== request) replacement.then(release, release);
        else release();
        return null;
      };
      const load = async () => {
        const container = await this.loadAssetContainerFromEQ(folder, file, scene, skin, livePose);
        if (!current() || !skin || folder !== 'models' || !/^[a-z0-9]{3}\d{2}\.glb$/.test(file)) return container;
        const model = file.slice(0, -4);
        if (this.getCharacterContainerExtras(container).some((extras) =>
          extras.spireEqgTextureVersion === EQG_TEXTURE_CACHE_VERSION &&
          extras.spireEqgSkinModels?.[skin] === model)) return container;

        if (!this.sharedAssetTemplates.has(container)) container?.dispose?.();
        if (!current()) return null;
        const generated = await processCharacterModelArchive(
          model.slice(0, 3), this.gc.settings, this.gc.rootFileSystemHandle, null, [],
          { eqgSkinModel: model }
        );
        if (!generated || !current()) return null;
        return this.loadAssetContainerFromEQ(folder, file, scene, skin, livePose);
      };
      const request = cacheSpawnRequest(cache, key, async () => {
        // The local file bridge can briefly fail while a zone archive is
        // being written. Retry existing files before substituting a model.
        try {
          const container = await load();
          if (container || !current()) return finish(container);
          if (!(await getEQFileExists(folder, file))) return null;
        } catch (error) {
          if (error?.name === 'AbortError') throw error;
          console.warn(`Error loading asset container ${key}`, error);
        }
        if (!current()) return null;
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (!current()) return null;
        return load().then(finish).catch((error) => {
          // A full character import may also serve a waiting Live pose.
          // Never turn a transient failure into a cached absence for either.
          if (livePose || error?.name === 'AbortError' || (window.__spireSagePreview && folder === 'models' && !skin)) {
            throw error;
          }
          console.warn(`Error retrying asset container ${key}`, error);
          return null;
        });
      });
    }
    return cache[key];
  }

  sharedAssetTemplates = new WeakSet();

  getStaleHeadOrientationMaterials(container) {
    return (container?.materials ?? []).filter((material) => {
      const policy = getCharacterHeadOrientationPolicy(material);
      if (!policy.isCharacterHead) {
        return false;
      }
      const extras =
        material?.metadata?.gltf?.extras ??
        material?.metadata?.extras ??
        material?.metadata ??
        {};
      const exportedFlip = extras.spireSkinnedVFlipped;
      // Older GLBs did not record orientation metadata. Some of those files
      // already contain the correct conversion, so only an explicit mismatch
      // is safe to invalidate automatically.
      return (
        typeof exportedFlip === 'boolean' &&
        exportedFlip !== policy.geometryUvFlipped
      );
    });
  }

  getCharacterContainerExtras(container) {
    return [
      ...(container?.rootNodes ?? []),
      ...(container?.rootNodes ?? []).flatMap(
        (root) => root.getDescendants?.(false) ?? []
      ),
    ].map((node) =>
      node?.metadata?.gltf?.extras ??
      node?.metadata?.extras ??
      node?.metadata ??
      {}
    );
  }

  async getEqgSkin(container, texture, livePose = false) {
    const skin = Number(texture);
    if (!Number.isInteger(skin) || skin <= 0) return null;
    const model = this.getCharacterContainerExtras(container)
      .find((extras) => extras.spireEqgSkinModels)?.spireEqgSkinModels[skin];
    if (!model || !/^[a-z0-9_]+$/.test(model)) return null;
    const variant = await this.getCachedAssetContainer('models', `${model}.glb`, skin, livePose);
    if (variant) await this.addPreviewAnimationDonor(model.slice(0, 3), variant);
    return variant ? { model, container: variant } : null;
  }

  isPreviewCharacter(modelName) {
    return window.__spireSagePreview && (
      /^[a-z0-9]{3}(?:\d{2})?$/.test(modelName) ||
      PREVIEW_MODEL_SOURCE_FILES[modelName] || PREVIEW_ZONE_OBJECT_SOURCES[modelName]
    );
  }

  async getStaleCharacterModelPolicy(container, file) {
    const modelName = `${file ?? ''}`.replace(/\.glb$/i, '').toLowerCase();
    if (!this.isPreviewCharacter(modelName)) return null;

    const extras = this.getCharacterContainerExtras(container);
    const policyExtras = extras.find((entry) =>
      Object.prototype.hasOwnProperty.call(entry, 'spireNativePoseOnly') ||
      Object.prototype.hasOwnProperty.call(entry, 'spireCharacterModelCacheVersion')
    );
    if (policyExtras?.spireEqgSkinningVersion &&
        policyExtras.spireEqgTextureVersion !== EQG_TEXTURE_CACHE_VERSION) {
      return 'stale-eqg-textures';
    }
    const playableAnimationCount = (container?.animationGroups ?? []).filter(
      (animationGroup) =>
        !POSE_ANIMATION_PATTERN.test(`${animationGroup?.name ?? ''}`) &&
        (animationGroup?.targetedAnimations?.length ?? 0) > 0
    ).length;

    if (
      container?.skeletons?.length > 0 &&
      playableAnimationCount === 0 &&
      !isStaticProp(modelName, container) &&
      !usesEffectGuide(modelName, container) &&
      !PREVIEW_ANIMATION_DONORS[modelName] &&
      policyExtras?.spireNativePoseOnly !== true
    ) {
      return policyExtras
        ? 'missing-playable-animation'
        : 'missing-native-pose-policy';
    }
    if (policyExtras?.spireCharacterModelCacheVersion == null) {
      return 'missing-character-model-cache-metadata';
    }
    // A zone can bundle an older copy of a rig with the same model code.
    // Retry the preferred source once. Keep a targeted fallback when the
    // preferred archive is absent from this client.
    if (policyExtras.spireCharacterSource && !policyExtras.spireTargetedCharacter &&
        !/^[a-z0-9]{3}\d{2}$/.test(modelName)) {
      // A bulk conversion only contains the local golem skins. The targeted
      // import adds the missing variants from Befallen and Plane of Fire.
      if (modelName === 'gol' || modelName === 'gom') return 'missing-golem-variants';
      let [preferred] = PREVIEW_ZONE_OBJECT_SOURCES[modelName] ?? characterModelSources(modelName);
      // Unlisted characters use the same dedicated archive fallback as a
      // cold load. Avoid reconverting zone-only characters on every visit.
      const dedicated = `${modelName}_chr.s3d`;
      if (!preferred && policyExtras.spireCharacterSource !== dedicated) {
        const handle = await this.gc.rootFileSystemHandle?.getFileHandle(dedicated).catch(() => null);
        preferred = handle?.name?.toLowerCase();
      }
      if (preferred && preferred !== policyExtras.spireCharacterSource) {
        return 'non-preferred-character-source';
      }
    }
    return null;
  }

  getMissingModelTextures(file) {
    if (!window.__spireSagePreview) {
      return [];
    }
    const key = `/eq/models/${file}`;
    return [
      ...new Set(window.__spireSageMissingModelTextures?.[key] ?? []),
    ];
  }

  invalidateAssetFiles(folder, files, ...keepKeys) {
    // The raw GLB, its skin variants, and the resolved model promises
    // share the same source. Keep only the consumers of this refresh.
    const paths = files.map(file => `${folder}/${file}`);
    for (const [key, request] of Object.entries(this.assetContainers)) {
      if (keepKeys.includes(key)) continue;
      const [type, name] = key.split('/');
      if (type === folder && files.includes(name)) {
        delete this.assetContainers[key];
      } else if (type === 'model' && (
        (folder === 'models' && files.includes(`${name}.glb`)) ||
        paths.some(path => modelRequestSources.get(request)?.has(path))
      )) {
        delete this.assetContainers[key];
        delete this.resolvedModelAssets[name];
        delete this.assetFallbacks[name];
        delete this.missingAssets[name];
      }
    }
    if (folder === 'models') {
      for (const file of files) {
        const model = file.replace(/\.glb$/i, '');
        // An internal refresh can be the very conversion a concurrent
        // availability probe is waiting for. Only its old misses are stale.
        if (!keepKeys.length || missingModelLookups.has(this.modelAvailabilityPromises[model])) {
          delete this.modelAvailabilityPromises[model];
        }
      }
    }
  }

  // A native model and an alias can be checking the same GLB (e.g. HUM
  // and ALA). Share the work only while that raw request is still cached.
  characterChecks = new WeakMap();

  checkCharacterAsset(file, originalName, options, lastFile) {
    const path = `models/${file}`;
    const key = this.assetCacheKey(path, options.livePose);
    const raw = this.assetContainers[key] ?? this.assetContainers[`${path}/live`];
    const pending = this.characterChecks.get(raw);
    if (pending) {
      pending.consumers.push(options);
      return pending;
    }
    const scene = this.currentScene;
    const check = {
      key,
      request: this.getCachedAssetContainer('models', file, undefined, options.livePose),
      consumers: [options],
    };
    const active = ({ owner }) => !owner || owner.current();
    const current = () => this.ownsAssetRequest(scene, check.key, check.request) && check.consumers.some(active);
    const generate = (model, force) => processCharacterModelArchive(
      model, force ? { ...this.gc.settings, forceReload: true } : this.gc.settings,
      this.gc.rootFileSystemHandle, null, [], { stopAfterFirstSuccessfulSource: true }
    );
    // Recheck the replacement, but attempt each repair at most once.
    let generatedMissing = false, repaired = false, correctedHead = false;
    const reload = (container) => {
      container?.dispose?.();
      const consumers = check.consumers.filter(active);
      this.characterChecks.delete(check.request);
      this.invalidateAssetFiles('models', [file], ...consumers.map(({ owner }) => owner?.key));
      // Edit may have joined a Live refresh. Import a full replacement once
      // and move every consumer to its actual cache key.
      const live = check.key !== path && consumers.every(consumer => consumer.livePose);
      check.key = this.assetCacheKey(path, live);
      check.request = this.getCachedAssetContainer('models', file, undefined, live);
      this.characterChecks.set(check.request, check);
      return validate();
    };
    const validate = async () => {
      const container = await check.request;
      if (!current()) return null;
      if (!container) {
        if (!lastFile || generatedMissing) return null;
        const consumers = check.consumers.filter(active);
        const force = consumers.some(consumer => consumer.generateIfMissing);
        if (!force && consumers.every(consumer => consumer.optional)) return null;
        generatedMissing = true;
        const generated = await generate(originalName, force);
        return generated && current() ? reload() : null;
      }
      const reason = repaired ? null : await this.getStaleCharacterModelPolicy(container, file);
      if (!current()) return null;
      const missing = repaired ? [] : this.getMissingModelTextures(file);
      if (reason || missing.length) {
        const model = file.replace(/\.glb$/i, '').toLowerCase();
        const generated = await this.rebuildCharacter(model, reason ?? 'missing-model-textures', missing);
        if (!current()) return null;
        if (generated) {
          delete window.__spireSageMissingModelTextures?.[`/eq/models/${file}`];
          repaired = true;
          return reload(container);
        }
      }
      const staleHeads = correctedHead ? [] : this.getStaleHeadOrientationMaterials(container);
      if (staleHeads.length) {
        const base = originalName?.toLowerCase().match(/^([a-z0-9]{3})(?:he\d{2})?$/)?.[1] ?? originalName;
        console.warn(`Refreshing ${base} because ${file} has stale head UV metadata`, staleHeads.map(m => m.name));
        correctedHead = true;
        if (await generate(base, true) && current()) return reload(container);
      }
      return container;
    };
    this.characterChecks.set(check.request, check);
    check.result = validate().finally(() => this.characterChecks.delete(check.request));
    return check;
  }

  async getFirstAssetContainer(folder, files, originalName, options = {}) {
    const { livePose = false, optional = false, owner } = options;
    const requestedFile = `${originalName}.glb`;
    const scene = this.assetCacheScene();
    for (const file of files) {
      const path = `${folder}/${file}`;
      owner?.sources.add(path);
      const check = folder === 'models' && window.__spireSagePreview
        ? this.checkCharacterAsset(file, originalName, options, file === files[files.length - 1])
        : {
          key: this.assetCacheKey(path, livePose),
          request: this.getCachedAssetContainer(folder, file, undefined, livePose),
        };
      let container;
      try {
        container = await (check.result ?? check.request);
      } catch (error) {
        // A rejected reduced import is evicted before this handler runs.
        // Edit can still load the native full rig before trying aliases.
        if (!livePose && check.key !== path && !this.assetContainers[check.key] &&
            owner?.current() && error?.name !== 'AbortError') {
          return this.getFirstAssetContainer(folder, files, originalName, options);
        }
        throw error;
      }
      if (!this.ownsAssetRequest(scene, check.key, check.request) || (owner && !owner.current())) return null;
      if (container) {
        // A healthy Live import needed no refresh, so Edit still needs its own full rig.
        if (!livePose && check.key !== path) {
          return this.getFirstAssetContainer(folder, files, originalName, options);
        }
        if (folder === 'models') {
          delete this.missingAssets[originalName];
          if (file === requestedFile) delete this.assetFallbacks[originalName];
          this.resolvedModelAssets[originalName] = `${file}`.replace(/\.glb$/i, '');
        }
        if (file !== requestedFile) {
          this.assetFallbacks[originalName] = file;
          console.warn(
            `Using fallback asset ${file} for missing ${originalName}.glb`
          );
        }
        return container;
      }
    }
    if (!optional) {
      this.missingAssets[originalName] = files;
    }
    return null;
  }

  async addPreviewAnimationDonor(modelName, modelContainer) {
    const donorName = PREVIEW_ANIMATION_DONORS[modelName];
    if (!donorName || !modelContainer || previewAnimationDonorDisabled()) {
      return;
    }
    if (modelContainer.__spirePreviewAnimationDonor?.donorName === donorName) {
      return;
    }
    const hasPlayableAnimation = modelContainer.animationGroups?.some(
      (animationGroup) =>
        !POSE_ANIMATION_PATTERN.test(`${animationGroup?.name ?? ''}`) &&
        animationGroup?.targetedAnimations?.length > 0
    );
    if (hasPlayableAnimation) {
      return;
    }

    // A focused race audit may not have exported the donor yet. Generate it
    // from its authoritative archive on demand instead of depending on a
    // previous zone/model run having warmed the browser cache.
    const donorContainer = await this.getAssetContainer(
      donorName,
      false,
      { generateIfMissing: true, optional: true }
    );
    if (!donorContainer) {
      modelContainer.__spirePreviewAnimationDonorFailureReason =
        'donor-container-missing';
      return;
    }
    const donorHasPlayableAnimation = donorContainer.animationGroups?.some(
      (animationGroup) =>
        !POSE_ANIMATION_PATTERN.test(`${animationGroup?.name ?? ''}`) &&
        animationGroup?.targetedAnimations?.length > 0
    );
    if (!donorHasPlayableAnimation) {
      modelContainer.__spirePreviewAnimationDonorFailureReason =
        'donor-has-no-playable-animation';
      return;
    }

    // AssetContainer only clones animation groups that were present during
    // import reliably. Keep the donor source alongside this container and
    // attach fresh groups to each instantiated spawn below. Validating or
    // animating this cached source container would let a donor appear healthy
    // while the visible clone remains in its bind pose.
    modelContainer.__spirePreviewAnimationDonor = {
      donorName,
      donorContainer,
    };
    delete modelContainer.__spirePreviewAnimationDonorFailureReason;
  }

  instantiateSpawnModel(modelName, modelContainer, nameFunction, options) {
    const instanceContainer = modelContainer.instantiateModelsToScene(
      nameFunction, false, options
    );
    // Babylon does not guarantee that arbitrary GLTF extras survive every
    // AssetContainer clone path. Preserve the exporter-approved native-pose
    // policy on the instance explicitly so live zone spawns make the same
    // animation decision as the structural race audit.
    const extras = this.getCharacterContainerExtras(modelContainer);
    instanceContainer.__spireNativePoseOnly = extras.some((entry) => entry.spireNativePoseOnly === true);
    instanceContainer.__spireHasSplitMesh = extras.find((entry) =>
      typeof entry.spireHasSplitMesh === 'boolean')?.spireHasSplitMesh;
    instanceContainer.__spireFixedAttachments = extras.some((entry) => entry.spireFixedAttachments === true);
    instanceContainer.__spireEqgSkinModels = extras.find((entry) => entry.spireEqgSkinModels)?.spireEqgSkinModels;
    instanceContainer.__spireEqgHelms = extras.find((entry) => entry.spireEqgHelms)?.spireEqgHelms;
    const donor = modelContainer.__spirePreviewAnimationDonor ?? null;
    const donorDisabled = previewAnimationDonorDisabled();
    const donorExpected = !donorDisabled &&
      !!(donor || modelContainer.__spirePreviewAnimationDonorFailureReason);
    const donorEvidence = {
      expected: donorExpected,
      disabled: donorDisabled,
      donorName: donor?.donorName ?? PREVIEW_ANIMATION_DONORS[modelName] ?? null,
      failureReason:
        modelContainer.__spirePreviewAnimationDonorFailureReason ?? null,
      attachedGroupCount: 0,
      attachedTargetCount: 0,
      bindRelativeTargetCount: 0,
      bindLockedRotationTargetNames: [],
      unmatchedTargetNames: [],
      pass: !donorExpected,
    };
    instanceContainer.__spirePreviewAnimationDonor = donorEvidence;
    instanceContainer.__spireResolvedModelAsset =
      this.resolvedModelAssets[modelName] ?? modelName;
    if (!donor?.donorContainer || donorDisabled) {
      return instanceContainer;
    }

    const instanceNodes = [
      ...(instanceContainer.rootNodes ?? []),
      ...(instanceContainer.rootNodes ?? []).flatMap(
        (root) => root.getDescendants?.(false) ?? []
      ),
    ].filter(Boolean);
    const targetNodesByName = new Map();
    for (const node of instanceNodes) {
      const name = normalizeAnimationTargetName(node?.name);
      if (!name) {
        continue;
      }
      const candidates = targetNodesByName.get(name) ?? [];
      candidates.push(node);
      targetNodesByName.set(name, candidates);
    }
    const bindLockedRotationTargets = new Set(
      [...targetNodesByName.keys()].filter(isPreviewHeadOrNeckRotationTarget)
    );
    // Some Luclin-era skeletons expose only anonymous bone### names. In that
    // case, derive the complete head chain from the actual HE mesh weights and
    // preserve those bind rotations. This prevents a cross-race donor from
    // turning a correctly skinned face upside down while still animating the
    // torso and limbs.
    if (!hasSemanticPreviewHeadTarget(targetNodesByName)) {
      for (const boneName of getPreviewHeadInfluencingBoneNames(modelContainer)) {
        bindLockedRotationTargets.add(boneName);
      }
    }

    // A donor-marked source had no native playable clips. Discard any groups
    // opportunistically cloned from a prior cached mutation and recreate them
    // against the actual visible instance so ownership and targets are clear.
    const poseGroups = [];
    for (const animationGroup of instanceContainer.animationGroups ?? []) {
      if (POSE_ANIMATION_PATTERN.test(`${animationGroup?.name ?? ''}`)) {
        poseGroups.push(animationGroup);
      } else {
        animationGroup?.dispose?.();
      }
    }
    instanceContainer.animationGroups = poseGroups;

    const unmatchedTargetNames = new Set();
    const getPoseValues = (container) => {
      if (containerPoseValuesCache.has(container)) {
        return containerPoseValuesCache.get(container);
      }
      const values = new Map();
      const poseGroup = (container.animationGroups ?? []).find((group) =>
        POSE_ANIMATION_PATTERN.test(`${group?.name ?? ''}`)
      );
      // EQG stores its bind pose directly on the imported skeleton nodes.
      // WLD supplies explicit POS keys, which take precedence below.
      if (!poseGroup) {
        for (const node of container.transformNodes ?? []) {
          const name = normalizeAnimationTargetName(node.name);
          for (const property of ['position', 'rotationQuaternion', 'scaling']) {
            const value = node[property] ??
              (property === 'rotationQuaternion' ? BABYLON.Quaternion.Identity() : null);
            if (name && value) values.set(`${name}|${property}`, value.clone());
          }
        }
      }
      const frame = Number(poseGroup?.from ?? 0);
      for (const targetedAnimation of poseGroup?.targetedAnimations ?? []) {
        const animation = targetedAnimation.animation;
        const targetName = normalizeAnimationTargetName(
          targetedAnimation.target?.name
        );
        const property = `${animation?.targetProperty ?? ''}`;
        const value = animation?.evaluate?.(frame);
        if (targetName && property && value !== undefined) {
          values.set(`${targetName}|${property}`, value?.clone?.() ?? value);
        }
      }
      containerPoseValuesCache.set(container, values);
      return values;
    };
    const targetPoseValues = getPoseValues(modelContainer);
    const donorPoseValues = getPoseValues(donor.donorContainer);
    const bindLockedRotationTargetNames = new Set();
    const createBindRelativeAnimation = (animation, targetName) => {
      const property = `${animation?.targetProperty ?? ''}`;
      const key = `${targetName}|${property}`;
      const targetBase = targetPoseValues.get(key);
      const donorBase = donorPoseValues.get(key);
      if (!targetBase || !donorBase) {
        return null;
      }
      const isRotation = /rotationquaternion/i.test(property);
      const isPosition = !isRotation && /position|translation/i.test(property);
      const isScale = !isRotation && !isPosition && /scal/i.test(property);
      const isBindLocked = isRotation && bindLockedRotationTargets.has(targetName);
      if (isBindLocked) {
        bindLockedRotationTargetNames.add(targetName);
      }
      // Compute targetBase * Inverse(donorBase) once per bone instead of per keyframe.
      const rotationDeltaPrefix = isRotation && !isBindLocked
        ? targetBase.multiply(BABYLON.Quaternion.Inverse(donorBase))
        : null;
      const retargetValue = (value) => {
        if (!value) {
          return value;
        }
        if (isRotation) {
          if (isBindLocked) {
            return targetBase?.clone?.() ?? targetBase;
          }
          return rotationDeltaPrefix
            .multiply(value)
            .normalize();
        }
        if (isPosition || isScale) {
          // Bone translations encode the donor's limb lengths. Applying even
          // their animated deltas to a different mesh stretches the hierarchy
          // and can move the head outside the body. Preserve the target model's
          // own local placement; rotation carries the visible motion safely.
          return targetBase?.clone?.() ?? targetBase;
        }
        return value?.clone?.() ?? value;
      };
      const clonedAnimation = animation.clone();
      clonedAnimation.setKeys(
        (animation.getKeys?.() ?? []).map((animationKey) => ({
          ...animationKey,
          value: retargetValue(animationKey.value),
        }))
      );
      return clonedAnimation;
    };
    for (const donorGroup of donor.donorContainer.animationGroups ?? []) {
      if (POSE_ANIMATION_PATTERN.test(`${donorGroup?.name ?? ''}`)) {
        continue;
      }
      const animationGroup = new AnimationGroup(
        `Clone of ${`${donorGroup.name ?? ''}`.replace(/^Clone of /, '')}`,
        this.currentScene
      );
      animationGroup.metadata = {
        ...animationGroup.metadata,
        spirePreviewAnimationDonor: true,
        spirePreviewAnimationDonorName: donor.donorName,
      };
      for (const targetedAnimation of donorGroup.targetedAnimations ?? []) {
        const targetName = normalizeAnimationTargetName(
          targetedAnimation.target?.name
        );
        const candidates = targetNodesByName.get(targetName) ?? [];
        if (candidates.length !== 1) {
          unmatchedTargetNames.add(targetName || '<unnamed>');
          continue;
        }
        const bindRelativeAnimation = createBindRelativeAnimation(
          targetedAnimation.animation,
          targetName
        );
        if (!bindRelativeAnimation) {
          unmatchedTargetNames.add(`${targetName || '<unnamed>'}:bind-pose`);
          continue;
        }
        animationGroup.addTargetedAnimation(bindRelativeAnimation, candidates[0]);
        donorEvidence.bindRelativeTargetCount++;
      }
      if (animationGroup.targetedAnimations.length === 0) {
        animationGroup.dispose();
        continue;
      }
      instanceContainer.animationGroups.push(animationGroup);
      donorEvidence.attachedGroupCount++;
      donorEvidence.attachedTargetCount +=
        animationGroup.targetedAnimations.length;
    }
    donorEvidence.bindLockedRotationTargetNames = [
      ...bindLockedRotationTargetNames,
    ].sort();
    donorEvidence.unmatchedTargetNames = [...unmatchedTargetNames].sort();
    donorEvidence.pass =
      donorEvidence.attachedGroupCount > 0 &&
      donorEvidence.attachedTargetCount > 0 &&
      donorEvidence.bindRelativeTargetCount === donorEvidence.attachedTargetCount;
    return instanceContainer;
  }

  getAssetContainer(modelName, secondary = false, options = {}) {
    const scene = this.assetCacheScene();
    const key = this.assetCacheKey(`model/${modelName}/${
      secondary
        ? 'secondary'
        : options.generateIfMissing
          ? 'generated'
          : options.optional
            ? 'optional'
            : 'primary'
    }`, options.livePose);
    if (!this.assetContainers[key]) {
      const allowFallbackModels =
        !window.__spireSagePreview && !window.__spireSageStrictSpawnModels;
      const previewAlias =
        !secondary && window.__spireSagePreview
          ? PREVIEW_MODEL_ALIASES[modelName] ??
            PREVIEW_CLIENT_FALLBACKS[modelName]
          : null;
      const files = !secondary && allowFallbackModels
          ? [
            `${modelName}.glb`,
            'hum.glb',
            'all.glb',
            'bea.glb',
            'zom.glb',
          ]
          : [`${modelName}.glb`];
      const previewObjectAlias =
        !secondary && window.__spireSagePreview
          ? PREVIEW_OBJECT_MODEL_ALIASES[modelName]
          : null;
      const owner = {
        key,
        sources: new Set(),
        current: () => this.ownsAssetRequest(scene, key, request),
      };
      const request = cacheSpawnRequest(this.assetContainers, key, async () => {
        // A cached substitute must not win just because the native archive
        // hasn't been converted yet. Try each source, including conversion,
        // before advancing to the next one.
        const candidates = previewAlias ? [modelName, previewAlias] : [modelName];
        let modelContainer;
        let retryNative = false;
        const finish = container => {
          if (retryNative && owner.current()) delete this.assetContainers[key];
          return container;
        };
        for (const candidate of candidates) {
          const substituted = candidate !== modelName;
          try {
            modelContainer = await this.getFirstAssetContainer(
              'models',
              substituted ? [`${candidate}.glb`] : files,
              candidate,
              {
                owner,
                livePose: options.livePose,
                generateIfMissing: !!options.generateIfMissing || (!!previewAlias && !options.optional),
                optional: secondary || !!options.optional || !!previewAlias,
              }
            );
          } catch (error) {
            // A missing optional part can use the base body or default
            // head. Edit can also try its alias. A required Live body
            // propagates the failure to its bounded retry queue.
            const canSkip = secondary || options.optional || previewObjectAlias ||
              (!options.livePose && previewAlias && !substituted);
            if (!canSkip || !owner.current() || error?.name === 'AbortError') {
              throw error;
            }
            console.warn(`Skipping unreadable character asset ${candidate}`, error);
            retryNative = true;
            continue;
          }
          if (!owner.current()) return null;
          if (!modelContainer) continue;
          if (substituted) {
            this.resolvedModelAssets[modelName] = candidate;
            if (PREVIEW_CLIENT_FALLBACKS[modelName]) {
              this.assetFallbacks[modelName] = `${candidate}.glb`;
            }
          }
          break;
        }
        if (!modelContainer && previewAlias && !options.optional) {
          this.missingAssets[modelName] = candidates.map((name) => `${name}.glb`);
        }
        if (!secondary && window.__spireSagePreview && modelContainer) {
          await this.addPreviewAnimationDonor(this.resolvedModelAssets[modelName] ?? modelName, modelContainer);
          if (!owner.current()) return null;
        }
        if (modelContainer || !previewObjectAlias) {
          return finish(modelContainer);
        }
        owner.sources.add(`objects/${previewObjectAlias}.glb`);
        const objectContainer = await this.getCachedAssetContainer(
          'objects',
          `${previewObjectAlias}.glb`
        );
        if (!owner.current()) return null;
        if (objectContainer) {
          delete this.missingAssets[modelName];
        }
        return finish(objectContainer);
      });
      // Track attempted aliases before they resolve, including a pending miss.
      modelRequestSources.set(request, owner.sources);
    }
    return this.assetContainers[key];
  }

  clearAssetContainer() {
    this.assetScene = null;
    this.assetRoot = null;
    this.assetContainers = {};
    this.modelAvailabilityPromises = {};
    this.assetFallbacks = {};
    this.missingAssets = {};
    this.resolvedModelAssets = {};
  }

  getObjectAssetContainer(objectName, path = 'objects') {
    if (!this.assetContainers[objectName]) {
      this.assetContainers[objectName] = SceneLoader.LoadAssetContainerAsync(
        `/eq/${path}/`,
        `${objectName}.glb`,
        this.currentScene,
        undefined,
        '.glb'
      ).catch(() => {});
    }
    return this.assetContainers[objectName];
  }

  secondaryHelm = (name) => {
    return [
      'bam',
      'baf',
      'erm',
      'erf',
      'elf',
      'elm',
      'gnf',
      'gnm',
      'trf',
      'trm',
      'hum',
      'huf',
      'daf',
      'dam',
      'dwf',
      'dwm',
      'haf',
      'ikf',
      'ikm',
      'ham',
      'hif',
      'him',
      'hof',
      'hom',
      'ogm',
      'ogf',
      'orc',
      'gia',
      'yak',
      'kem',
      'kef',
      'tri',
      'tun',
      'ghu',
      'zof',
      'zom',
    ].some((l) => name.startsWith(l));
  };

  skipTextureSwap(modelName) {
    return ['tri', 'tun', 'els', 'rhi', 'ogs', 'aelobject02'].some((l) =>
      modelName.startsWith(l)
    );
  }

  wearsRobe(modelName) {
    return [
      'daf01',
      'dam01',
      'erf01',
      'erm01',
      'gnf01',
      'gnm01',
      'huf01',
      'hum01',
      'ikf01',
      'ikm01',
      'hif01',
      'him01',
    ].includes(modelName);
  }

  async exportSTL() {
    const clone = this.modelExport.rootNode.clone();
    clone.skeleton = this.modelExport.skeleton?.clone();
    const children = clone.getChildMeshes().filter(m => m.name !== 'nameplate').map((c) => {
      c?.clone();
      c?.makeGeometryUnique();
      return c;
    });
    clone.makeGeometryUnique();
    const position = clone.getPositionData(true, true);
    clone.setVerticesData(VertexBuffer.PositionKind, position);
    STLExport.CreateSTL(
      [clone, ...children],
      true,
      `${this.modelExport?.modelName}`,
      undefined,
      undefined,
      false
    );
    clone.dispose();
  }

  async exportFBX(imgCompression) {
    const [{ default: assimpjs }, glb] = await Promise.all([
      import('../../modules/assimp'),
      this.exportModel(false, false, imgCompression),
    ]);
    assimpjs({
      locateFile: locateStaticAsset,
      print   : console.log,
      printErr: console.error,
    }).then((ajs) => {
      const fileList = new ajs.FileList();
      fileList.AddFile('model.glb', glb);
      const result = ajs.ConvertFileList(fileList, 'fbx');
      window.rr = result;
      if (result.IsSuccess()) {
        const bin = result.GetFile(0).GetContent();
        const assetBlob = new Blob([bin]);
        const assetUrl = URL.createObjectURL(assetBlob);
        const link = document.createElement('a');
        link.href = assetUrl;
        link.download = `${this.modelExport?.modelName}.fbx`;
        link.click();
      }
    });
  }

  async exportModel(
    withAnimations = true,
    download = true,
    imgCompression = 'png'
  ) {
    GlobalStore.actions.setLoading(true);
    GlobalStore.actions.setLoadingTitle(
      `Exporting model ${this.modelExport?.modelName} with animations ${withAnimations}`
    );
    GlobalStore.actions.setLoadingText('LOADING, PLEASE WAIT...');

    let originalPosition;
    if (!withAnimations) {
      const position = this.modelExport.rootNode.getPositionData(true, true);
      originalPosition = this.modelExport.rootNode.getPositionData(
        false,
        false
      );
      this.modelExport.rootNode.setVerticesData(
        VertexBuffer.PositionKind,
        position
      );
      this.modelExport.rootNode.skeleton = null;
    }

    return GLTF2Export.GLBAsync(
      this.currentScene,
      this.modelExport?.modelName,
      {
        shouldExportNode(node) {
          if (node.name === 'nameplate') {
            return false;
          }
          while (node.parent) {
            node = node.parent;
          }
          return node.id === 'model_export';
        },
        shouldExportAnimation() {
          return withAnimations;
        },
      }
    )
      .then(async (glb) => {
        if (!withAnimations) {
          this.modelExport.rootNode.skeleton = this.modelExport.skeleton;
          this.modelExport.rootNode.setVerticesData(
            VertexBuffer.PositionKind,
            originalPosition
          );
        }

        GlobalStore.actions.setLoadingTitle(
          `Optimizing model ${this.modelExport?.modelName}`
        );
        GlobalStore.actions.setLoadingText('Applying GLB optimizations');
        const blob = Object.values(glb.glTFFiles)[0];
        const arr = new Uint8Array(await blob.arrayBuffer());
        const bin = await optimizeGlb(arr, imgCompression).catch(error => {
          console.warn('Exporting original GLB without optimization', error);
          return arr;
        });
        if (download) {
          const assetBlob = new Blob([bin]);
          const assetUrl = URL.createObjectURL(assetBlob);
          const link = document.createElement('a');
          link.href = assetUrl;
          link.download = `${this.modelExport?.modelName}.glb`;
          link.click();
        }
        return bin;
      })
      .finally(() => {
        GlobalStore.actions.setLoading(false);
      });
  }
  backgroundContainer = null;
  async addBackgroundMesh(blobUrl, { x, y, z }) {
    this.currentScene.getMeshByName('__root__')?.dispose();
    const container = await SceneLoader.LoadAssetContainerAsync(
      '',
      blobUrl,
      this.gc.currentScene,
      undefined,
      '.glb'
    );
    container.addAllToScene();
    const node = this.currentScene.getMeshByName('__root__');

    if (node) {
      node.position.set(x, y, z);
      node.getChildMeshes().forEach((mesh) => {
        if (!mesh.name.includes('MDF')) {
          setTimeout(() => {
            if (mesh.material && mesh.material instanceof BABYLON.PBRMaterial) {
              if (mesh.material.albedoTexture) {
                mesh.material.albedoTexture.uScale = -1;
              }
            }
          }, 1000);
        }
      });
    }
  }

  async addObject(modelName, path) {
    GlobalStore.actions.setLoading(true);
    GlobalStore.actions.setLoadingTitle(`Loading ${modelName}`);
    GlobalStore.actions.setLoadingText('Loading, please wait...');
    this.disposeModel();

    const assetContainer = await this.getObjectAssetContainer(modelName, path);
    if (!assetContainer) {
      GlobalStore.actions.setLoading(false);

      console.warn(`Cannot instantiate ${modelName}`);
      return;
    }
    const instanceContainer = assetContainer.instantiateModelsToScene();
    const animationGroups = instanceContainer.animationGroups;
    animationGroups.forEach((ag) => {
      ag.name = ag.name.replace('Clone of ', '');
    });
    let rootNode = instanceContainer.rootNodes[0];
    if (!rootNode) {
      console.log('No root node for container model', modelName);
      GlobalStore.actions.setLoading(false);
      return;
    }
    rootNode.id = 'model_export';
    rootNode.name = modelName;
    rootNode.position.setAll(0);
    rootNode.scaling.set(1, 1, 1);
    rootNode.rotationQuaternion = null;
    rootNode.rotation.setAll(0);

    const instanceSkeleton = instanceContainer.skeletons[0];
    const skeletonRoot = rootNode.getChildren(undefined, true)[0];
    const merged = Mesh.MergeMeshes(
      rootNode.getChildMeshes(false),
      false,
      true,
      undefined,
      true,
      true
    );

    if (merged) {
      skeletonRoot.parent = merged;
      skeletonRoot.skeleton = instanceSkeleton;
      if (skeletonRoot.skeleton) {
        skeletonRoot.skeleton.name = 'export_model_skeleton';
      }
      rootNode.dispose();
      rootNode = merged;
      rootNode.skeleton = skeletonRoot.skeleton;
      rootNode.id = 'model_export';
      rootNode.name = modelName;
      rootNode.computeWorldMatrix(true);
      rootNode.refreshBoundingInfo();
    }
    rootNode.position.y = 0;
    if (this.modelExport?.modelName !== modelName) {
      this.CameraController.camera.setTarget(rootNode.position.clone());
    }
    if (this.modelExport?.modelName !== modelName) {
      this.doResetCamera = true;
    }

    const hasMorphTargets = rootNode
      .getChildMeshes()
      .some(mesh => mesh.morphTargetManager !== null);

    if (hasMorphTargets) {
      rootNode.visibility = 0;
    }
    this.modelExport = {
      modelName,
      rootNode,
      animationGroups,
      skeleton: skeletonRoot.skeleton,
    };
    GlobalStore.actions.setLoading(false);

    return this.modelExport;
  }

  async createItem(item) {
    try {
      const container = await this.getObjectAssetContainer(item, 'items');

      if (!container) {
        console.log('Did not load item model', item);
        return;
      }

      const instanceContainer = container.instantiateModelsToScene();
      instanceContainer.animationGroups?.forEach((ag) =>
        this.currentScene.removeAnimationGroup(ag)
      );
      let rootNode = instanceContainer.rootNodes[0];
      const merged = Mesh.MergeMeshes(
        rootNode.getChildMeshes(false),
        false,
        true,
        undefined,
        true,
        true
      );
      if (merged) {
        rootNode.dispose();
        rootNode = merged;
        rootNode.skeleton = container.skeletons[0];
      }
      return rootNode;
    } catch (e) {
      console.warn(e);
      return null;
    }
  }

  disposeModel() {
    if (this.modelExport) {
      this.modelExport.rootNode.dispose();
      this.modelExport.animationGroups.forEach((a) => a.dispose());
      this.modelExport.skeleton?.dispose?.();
    }
    this.currentScene.meshes.forEach((m) => {
      if (m.id === 'model_export') {
        m.dispose();
      }
    });
    this.currentScene.animationGroups.forEach((ag) => {
      ag.dispose();
    });
    this.currentScene.skeletons.forEach((s) => {
      s.dispose();
    });
  }

  async addExportModel(
    modelName,
    headIdx = 0,
    texture = -1,
    primary = null,
    secondary = null,
    secondaryPoint = false,
    npc = false
  ) {
    const wearsRobe = this.wearsRobe(modelName);
    GlobalStore.actions.setLoading(true);
    GlobalStore.actions.setLoadingTitle(`Loading ${modelName}`);
    GlobalStore.actions.setLoadingText('Loading, please wait...');
    this.modelName = modelName;
    this.disposeModel();

    const assetContainer =
      await window.gameController.SpawnController.getAssetContainer(modelName);
    const instanceContainer = assetContainer?.instantiateModelsToScene();
    if (!instanceContainer) {
      console.log('Did not instantiate models to scene', modelName);
      return;
    }
    const animationGroups = instanceContainer.animationGroups;
    animationGroups.forEach((ag) => {
      ag.name = ag.name.replace('Clone of ', '');
    });
    let rootNode = instanceContainer.rootNodes[0];
    if (!rootNode) {
      console.log('No root node for container model', modelName);
      GlobalStore.actions.setLoading(false);
      return;
    }
    rootNode.refreshBoundingInfo();
    rootNode.id = 'model_export';
    rootNode.name = modelName;
    rootNode.position.setAll(0);
    rootNode.scaling.set(1, 1, 1);
    rootNode.rotationQuaternion = null;
    rootNode.rotation.setAll(0);

    const instanceSkeleton = instanceContainer.skeletons[0];
    const skeletonRoot = rootNode.getChildren(undefined, true)[0];
    const newModel =
      rootNode.getChildTransformNodes()[0]?.metadata?.gltf?.extras?.newModel ??
      false;
    const variation = headIdx.toString().padStart(2, '0') ?? '00';
    const container = await this.getAssetContainer(
      `${rootNode.name.slice(0, 3)}he${variation}`,
      true
    );
    let sec = null;
    if (container) {
      try {
        const secondaryModel = container.instantiateModelsToScene();
        const secondaryRootNode = secondaryModel.rootNodes[0];

        secondaryRootNode.getChildMeshes().forEach((m) => {
          m.parent = rootNode;
        });
        sec = secondaryModel;
      } catch (e) {
        console.warn('Err', e);
      }
    }
    const merged = Mesh.MergeMeshes(
      rootNode.getChildMeshes(false),
      true,
      true,
      undefined,
      true,
      true
    );

    sec?.dispose();

    if (merged) {
      skeletonRoot.parent = merged;
      skeletonRoot.skeleton = instanceSkeleton;
      skeletonRoot.skeleton.name = 'export_model_skeleton';
      rootNode.dispose();
      rootNode = merged;
      rootNode.rotation.y = Math.PI;
      rootNode.skeleton = skeletonRoot.skeleton;
      rootNode.id = 'model_export';
      rootNode.name = modelName;
    }
    // rootNode.position.y = (initialHeight / 2);

    /**
     * @type {MultiMaterial}
     */
    const multiMat = merged.material;
    // if (wearsRobe) {
    //   texture += 10;
    // }
    if (npc && texture !== -1 && !this.skipTextureSwap(modelName)) {
      for (const [idx, mat] of Object.entries(multiMat.subMaterials)) {
        if (!mat?._albedoTexture) {
          continue;
        }

        const isVariationTexture = wearsRobe && texture >= 10;
        let text = isVariationTexture ? texture - 10 : texture;
        if (mat.name.startsWith('clk')) {
          text += 4;
        } else if (wearsRobe) {
          continue;
        }
        const prefix = mat.name.slice(0, mat.name.length - 4);
        const suffix = mat.name.slice(mat.name.length - 4, mat.name.length);
        const textVer = suffix.slice(0, 2);
        const textNum = suffix.slice(2, 4);
        const thisText = text.toString().padStart(2, '0');
        let newFullName = `${prefix}${thisText}${textNum}`;
        const isHead = newFullName.includes(`he${thisText}`);

        if (isHead && newModel) {
          newFullName = `${prefix}sk${textNum}`;
        } else if (isHead && this.secondaryHelm(modelName)) {
          continue;
        }

        if (thisText !== textVer && npc) {
          const exists = await getEQFileExists('textures', `${newFullName}.png`);
          if (!exists) {
            console.log('Texture did not exist, skipping', newFullName);
            continue;
          }
          multiMat.subMaterials[idx]._albedoTexture = new Texture(
            newFullName,
            window.gameController.currentScene,
            mat._albedoTexture.noMipMap,
            mat._albedoTexture.invertY,
            mat._albedoTexture.samplingMode
          );
        }
      }
    }

    rootNode.scaling.z = -1;

    if (primary) {
      const primaryHeld = await this.createItem(primary);
      if (primaryHeld) {
        const transformNode = skeletonRoot
          .getChildTransformNodes()
          .find((a) => a.name.includes('r_point'));
        const primaryBone = skeletonRoot.skeleton.bones.find(
          (b) => b.name === 'r_point'
        );
        if (primaryBone && transformNode) {
          primaryHeld.attachToBone(primaryBone);
          primaryHeld.parent = transformNode;
          primaryHeld.rotationQuaternion = null;
          primaryHeld.rotation.setAll(0);
          primaryHeld.scaling.setAll(1);
          primaryHeld.name = primary;
        } else {
          primaryHeld.dispose();
        }
      }
    }

    if (secondary) {
      const secondaryHeld = await this.createItem(secondary);
      if (secondaryHeld) {
        const secondaryBone = skeletonRoot.skeleton.bones.find(
          (b) => b.name === (secondaryPoint ? 'shield_point' : 'l_point')
        );
        const transformNode = rootNode
          .getChildTransformNodes()
          .find((a) =>
            a.name.includes(secondaryPoint ? 'shield_point' : 'l_point')
          );
        // Some item type check here for shield_point
        if (secondaryBone && transformNode) {
          secondaryHeld.attachToBone(secondaryBone);
          secondaryHeld.parent = transformNode;
          secondaryHeld.rotationQuaternion = null;
          secondaryHeld.rotation.setAll(0);
          secondaryHeld.scaling.setAll(1);
          secondaryHeld.name = secondary;
        } else {
          secondaryHeld.dispose();
        }
      }
    }
    if (this.modelExport?.modelName !== modelName) {
      this.doResetCamera = true;
    }

    this.modelExport = {
      modelName,
      rootNode,
      animationGroups,
      skeleton: skeletonRoot.skeleton,
    };
    GlobalStore.actions.setLoading(false);
    return this.modelExport;
  }

  // Keep missing client art pickable without reporting a successfully loaded
  // actor or substituting a different NPC. All markers share one mesh and icon.
  createMissingSpawnTemplate() {
    const scene = this.currentScene;
    const icon = new DynamicTexture('missing-spawn', { width: 192, height: 256 }, scene, false);
    const ctx = icon.getContext();
    ctx.beginPath();
    ctx.arc(96, 95, 84, Math.PI * 5 / 6, Math.PI / 6);
    ctx.lineTo(96, 242);
    ctx.closePath();
    ctx.fillStyle = '#291c12';
    ctx.fill();
    ctx.strokeStyle = '#ffc253';
    ctx.lineWidth = 10;
    ctx.stroke();
    ctx.font = 'bold 132px Georgia, serif';
    ctx.fillStyle = '#ffdc8c';
    ctx.textAlign = 'center';
    ctx.fillText('?', 96, 141);
    icon.hasAlpha = true;
    icon.update();

    const template = MeshBuilder.CreatePlane('missing-spawn', { width: 2.7, height: 3.6 }, scene);
    const material = new StandardMaterial('missing-spawn', scene);
    material.disableLighting = true;
    material.emissiveColor = Color3.White();
    material.diffuseTexture = icon;
    material.backFaceCulling = false;
    template.material = material;
    template.isVisible = false;
    template.isPickable = false;
    return template;
  }

  removeMissingSpawnMarker(id) {
    this.missingSpawnMarkers.get(id)?.dispose();
    this.missingSpawnMarkers.delete(id);
  }

  syncMissingSpawnMarker(row) {
    if (!spawnPreviewEntry(row.spawnentries) || ![row.x, row.y, row.z].every(Number.isFinite)) {
      this.removeMissingSpawnMarker(row.id);
      return;
    }
    let marker = this.missingSpawnMarkers.get(row.id);
    if (!marker) {
      this.missingSpawnTemplate ??= this.createMissingSpawnTemplate();
      marker = this.missingSpawnTemplate.createInstance(`missing-spawn-${row.id}`);
      marker.parent = this.zoneSpawnsNode;
      marker.billboardMode = Mesh.BILLBOARDMODE_ALL;
      marker.isPickable = true;
      this.missingSpawnMarkers.set(row.id, marker);
    }
    marker.metadata = { spawn: row, missingSpawnModel: true };
    if (this.draftSource?.id === row.id) {
      marker.setEnabled(false);
    }
    marker.position.set(row.y, row.z + 1.8, row.x);
    marker.computeWorldMatrix(true);
  }

  async addSpawn(modelName, models, loadToken = this.spawnLoadToken, isCurrent = null, options = {}) {
    let loaded = 0;
    const spawnEntries = Object.values(models);
    let lastYield = performance.now();
    const initializeEntry = async (spawnEntry) => {
      const id = spawnEntry.__spireSpawnId ?? spawnEntry.id;
      if (loadToken !== this.spawnLoadToken || (isCurrent && !isCurrent(id))) {
        return;
      }
      let babylonSpawn = null;
      try {
        babylonSpawn = new BabylonSpawn(
          spawnEntry,
          modelName,
          this.zoneSpawnsNode,
          this.sphereMat
        );
        if (!(await babylonSpawn.initializeSpawn(options))) {
          babylonSpawn.dispose();
          return;
        }
        if (loadToken !== this.spawnLoadToken || (isCurrent && !isCurrent(id))) {
          babylonSpawn.dispose();
          return;
        }
        // The first visual may still be loading when an edit settles. Use
        // the latest editor row even when there is no model to replace.
        const previous = this.spawnUpdates.get(id)?.latest ?? this.spawns[id]?.spawnEntry;
        if (previous) {
          for (const key of ['x', 'y', 'z', 'heading', 'respawntime', 'variance', 'pathgrid', 'grid']) {
            if (Object.hasOwn(previous, key)) {
              spawnEntry[key] = previous[key];
            }
          }
        }
        this.spawns[id]?.dispose();
        this.removeMissingSpawnMarker(id);
        this.spawns[id] = babylonSpawn;
        this._lastAddedSpawn = babylonSpawn;
        this.markRenderLayoutDirty(true);
        if (this.draftSource?.id === id) {
          babylonSpawn.rootNode.setEnabled(false);
        }
        if (previous) {
          this.moveSpawn(spawnEntry);
        }
        loaded++;
      } catch (error) {
        babylonSpawn?.dispose?.();
        console.warn(
          `Error loading spawn model ${modelName} spawn ${spawnEntry?.id}: ${
            error?.message ?? error
          }\n${error?.stack ?? ''}`
        );
      }
      if (performance.now() - lastYield >= 16) {
        lastYield = performance.now();
        await yieldToBrowser();
      }
    };

    if (!window.__spireSagePreview || spawnEntries.length <= 1) {
      for (const spawnEntry of spawnEntries) {
        await initializeEntry(spawnEntry);
        if (loadToken !== this.spawnLoadToken) {
          break;
        }
      }
      return loaded;
    }

    // Preview validation zones commonly contain hundreds of instances that
    // share one already-loaded model. A small worker pool keeps Babylon and
    // texture setup responsive while avoiding the multi-minute serial load and
    // the memory spike an unbounded Promise.all would create.
    let nextIndex = 0;
    const hardwareConcurrency = Number(window.navigator?.hardwareConcurrency) || 4;
    // Instantiating rigs and uploading textures share a single render thread.
    // Bound the number of unfinished hierarchies even on many-core hosts.
    const workerCount = Math.min(
      4,
      Math.max(1, Math.floor(hardwareConcurrency / 2)),
      spawnEntries.length
    );
    const worker = async () => {
      while (loadToken === this.spawnLoadToken) {
        const index = nextIndex++;
        if (index >= spawnEntries.length) {
          return;
        }
        await initializeEntry(spawnEntries[index]);
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return loaded;
  }

  async deleteSpawn(spawn) {
    const spawnId = spawn?.__spireSpawnId ?? spawn?.id;
    this.spawnUpdates.delete(spawnId);
    this.removeMissingSpawnMarker(spawnId);
    const existingSpawn = this.spawns[spawnId];
    existingSpawn?.dispose();
    delete this.spawns[spawnId];
    this.markRenderLayoutDirty(true);
    this.layoutSpawnNameplates();
    if (this.selectedSpawnId === spawnId) {
      this.clearSpawnSelection();
    }
    if (window.__spireSagePreview && window.__spireSageSpawnStats) {
      const sceneChildren = this.zoneSpawnsNode?.getChildren?.() ?? [];
      const remainingSpawns = Object.values(this.spawns);
      const requested = remainingSpawns.length + this.missingSpawnMarkers.size;
      window.__spireSageSpawnStats = {
        ...window.__spireSageSpawnStats,
        requested,
        sourceCount  : requested,
        loaded       : remainingSpawns.length,
        missingModelMarkerCount: this.missingSpawnMarkers.size,
        modelGroups  : new Set(remainingSpawns.map((entry) => entry.modelName)).size,
        rootNodeCount: sceneChildren.filter(
          (child) => child?.metadata?.spawnRoot === true
        ).length,
        sceneChildren: sceneChildren.length,
      };
    }
  }

  getSpawnModelCandidates(npcType) {
    if (!npcType) {
      return [];
    }
    const model = raceById.get(Number(npcType.race));
    const gender =
      npcType.gender !== undefined &&
      npcType.gender !== null &&
      npcType.gender !== ''
        ? `${Number(npcType.gender)}`
        : null;
    let matchingRaces = [];
    if (model) {
      const lowerName = `${model.name ?? ''}`.trim().toLowerCase();
      const sameName = lowerName ? (racesByLowerName.get(lowerName) ?? []) : [];
      matchingRaces = [
        model,
        ...sameName.filter((candidate) => Number(candidate.id) !== Number(model.id)),
      ];
    }
    return [...new Set(matchingRaces.flatMap((candidate) => [
      gender ? candidate?.[gender] : null,
      candidate?.['2'],
      candidate?.['0'],
      candidate?.['1'],
    ]).filter(Boolean).map((entry) => entry.toLowerCase()))];
  }

  resolveSpawnModel(npcType) {
    return this.getSpawnModelCandidates(npcType)[0] ??
      (window.__spireSagePreview ? null : 'hum');
  }

  async hasSpawnAsset(modelName, ownsRequest = () => true) {
    const root = this.gc.rootFileSystemHandle;
    const current = () => ownsRequest() && root === this.gc.rootFileSystemHandle;
    const cached = await Promise.all([
      getEQFileExists('models', `${modelName}.glb`),
      getEQFileExists('objects', `${modelName}.glb`),
    ]);
    if (!current()) return false;
    if (cached.some(Boolean)) return true;
    if (!window.__spireSagePreview) return false;

    // A zone can supply a namesake (e.g. ICN in Kaesora) while the
    // requested gender and race (IKM) still live in a client archive.
    const generated = await processCharacterModelArchive(
      modelName, this.gc.settings, root, null, [],
      { stopAfterFirstSuccessfulSource: true }
    );
    return generated && current() && getEQFileExists('models', `${modelName}.glb`);
  }

  async prefetchSpawnModel(npcType) {
    const model = await this.resolveAvailableSpawnModel(npcType);
    if (!model || !window.__spireSagePreview || PREVIEW_INVISIBLE_ACTOR_GUIDES[model]) return model;
    const scene = this.assetCacheScene();
    const cache = this.modelAvailabilityPromises;
    if (!cache[model]) {
      const current = () => this.ownsAssetRequest(scene, model, request, this.modelAvailabilityPromises);
      const request = cacheSpawnRequest(cache, model, () => this.hasSpawnAsset(model, current));
      await request;
    }
    return model;
  }

  async resolveAvailableSpawnModel(npcType, { skipFailed = false } = {}) {
    const candidates = this.getSpawnModelCandidates(npcType);
    // With no competing rig, the normal asset loader handles conversion.
    if (candidates.length === 1) return candidates[0];
    const scene = this.assetCacheScene();
    const cache = this.modelAvailabilityPromises;
    let failed = false;
    for (const modelName of candidates) {
      if (window.__spireSagePreview && PREVIEW_INVISIBLE_ACTOR_GUIDES[modelName]) {
        return modelName;
      }
      const current = () => this.ownsAssetRequest(scene, modelName, request, this.modelAvailabilityPromises);
      const request = cache[modelName] ??
        cacheSpawnRequest(cache, modelName, () => this.hasSpawnAsset(modelName, current));
      let available;
      try {
        available = await request;
      } catch (error) {
        if (!skipFailed || error?.name === 'AbortError') throw error;
        if (scene !== this.currentScene || scene?.isDisposed || this.assetRoot !== this.gc.rootFileSystemHandle ||
            cache !== this.modelAvailabilityPromises) return null;
        console.warn(`Unable to check spawn model ${modelName}`, error);
        failed = true;
        continue;
      }
      if (!current()) return null;
      if (available) return modelName;
      missingModelLookups.add(request);
    }
    if (failed) return null;
    return candidates[0] ?? (window.__spireSagePreview ? null : 'hum');
  }

  async updateSpawn(spawn, npcId = null, options = {}) {
    const firstSpawn = npcId === null ? spawnPreviewEntry(spawn.spawnentries)?.npc_type
      : spawn.spawnentries?.find((entry) => entry?.npc_id === npcId)?.npc_type;
    if (npcId !== null && !firstSpawn) {
      throw new Error('Selected NPC is unavailable');
    }
    if (!firstSpawn) {
      console.warn('Cannot update spawn without an associated NPC type', spawn);
      return;
    }
    const id = spawn.id;
    const token = this.spawnLoadToken;
    const update = { source: spawn };
    this.spawnUpdates.set(id, update);
    const current = () => !options.signal?.aborted && token === this.spawnLoadToken && this.spawnUpdates.get(id) === update;
    try {
      const realModel = this.gc.settings.showSpawns
        ? await this.resolveAvailableSpawnModel(firstSpawn)
        : null;
      if (!current()) {
        return;
      }
      if (!this.gc.settings.showSpawns) {
        this.spawns[id]?.dispose();
        delete this.spawns[id];
        this.markRenderLayoutDirty(true);
        return;
      }
      // addSpawn replaces the old model only after its replacement is ready.
      if (!realModel) {
        throw new Error('NPC model unavailable');
      }
      const entry = { ...firstSpawn, ...spawn, npcTypeId: firstSpawn.id, __spireSpawnId: id };
      const loaded = await this.addSpawn(realModel, [entry], token, current, options);
      if (current() && !loaded) {
        throw new Error('Could not display NPC');
      }
      // A late cancellation can arrive during the yield after addSpawn
      // installed the new mesh. Finish layout without reselecting the actor.
      if (loaded && token === this.spawnLoadToken && this.spawns[id]) {
        this.layoutSpawnNameplates();
      }
      if (current() && this.selectedSpawnId === id && this.spawns[id]) {
        // An appearance edit replaces both the mesh and the focused label.
        // Measure the new actor before selectSpawn retires the old label.
        const framing = this.CameraController.selectionView?.selection;
        if (framing?.spawnId === id) {
          this.CameraController.refitSelection(this.getSpawnFraming(entry, !!framing.panelWidth));
        }
        this.selectSpawn(entry, { showPath: false });
      }
    } finally {
      if (this.spawnUpdates.get(id) === update) {
        this.spawnUpdates.delete(id);
      }
    }
  }

  getMaterialTexture(material) {
    return material?.albedoTexture ??
      material?._albedoTexture ??
      material?.diffuseTexture ??
      material?._diffuseTexture ??
      material?.emissiveTexture ??
      material?._emissiveTexture ??
      null;
  }

  getMaterialSlots(material) {
    if (!material) {
      return [];
    }
    if (Array.isArray(material.subMaterials)) {
      return material.subMaterials.filter(Boolean);
    }
    return [material];
  }

  isTextureReady(texture) {
    if (!texture) {
      return false;
    }
    if (typeof texture.isReady === 'function') {
      return texture.isReady();
    }
    if (typeof texture.isReady === 'boolean') {
      return texture.isReady;
    }
    if (texture._texture && typeof texture._texture.isReady === 'boolean') {
      return texture._texture.isReady;
    }
    return true;
  }

  isAnimationGroupPlaying(animationGroup) {
    return animationGroup?.isPlaying === true ||
      animationGroup?._isStarted === true ||
      animationGroup?._animatables?.some((animatable) => !animatable.paused) === true;
  }

  isPoseAnimationGroup(animationGroup) {
    return POSE_ANIMATION_PATTERN.test(`${animationGroup?.name ?? ''}`);
  }

  isTPoseValidationExcludedModel(modelName) {
    return T_POSE_VALIDATION_EXCLUDED_MODELS.has(modelName);
  }

  collectSpawnVisualStats() {
    const nameplateEligibleModels = new Set();
      const stats = {
      spawnCount: Object.keys(this.spawns).length,
      materialSlotCount: 0,
      texturedSlotCount: 0,
      readyTextureCount: 0,
      pendingTextureCount: 0,
      fallbackTextureCount: 0,
      appearanceTexturePendingCount: 0,
      appearanceTextureDecodeFailureCount: 0,
      tinyTextureCount: 0,
      onePixelTextureCount: 0,
      belowGroundSpawnCount: 0,
      aboveGroundSpawnCount: 0,
      texturelessSpawnCount: 0,
      headTextureCount: 0,
      verticallyFlippedHeadTextureCount: 0,
      bodyVariantFallbackCount: 0,
      secondaryHeadBoneRemapFailureCount: 0,
      skeletonSpawnCount: 0,
      animatedSkeletonSpawnCount: 0,
      tPoseRiskCount: 0,
      motionlessAnimationCount: 0,
      staticPosedSkeletonSpawnCount: 0,
      selectedAnimationPromotionFailureCount: 0,
      animationBoundsRejectionCount: 0,
      animationHeadOrientationRejectionCount: 0,
      neutralIdleSelectionFailureCount: 0,
      nativePoseOnlySkeletonSpawnCount: 0,
      compactNativeArmNormalizationFailureCount: 0,
      nonFiniteBoneMatrixCount: 0,
      nonFiniteSkeletonSpawnCount: 0,
      bindPoseCloneGroupCount: 0,
      dynamicAnimationGroupCount: 0,
      detachedAnimationTargetCount: 0,
      retargetedAnimationTargetCount: 0,
      unresolvedAnimationTargetCount: 0,
      nonPlayingAnimationCount: 0,
      animationGroupCount: 0,
      playingAnimationGroupCount: 0,
      excessAnimationGroupCount: 0,
      nameplateExpectedCount: 0,
      nameplateCount: 0,
      nameplateVisibleCount: 0,
      nameplateTexturedCount: 0,
      nameplateAboveModelCount: 0,
        nameplateFailureCount: 0,
        nameplateEligibleSpawnCount: 0,
        nameplateEligibleModelCount: 0,
      byModel: {},
      texturelessSamples: [],
      pendingTextureSamples: [],
      fallbackTextureSamples: [],
      appearanceTextureDecodeFailureSamples: [],
      tinyTextureSamples: [],
      onePixelTextureSamples: [],
      headTextureSamples: [],
      bodyVariantFallbackSamples: [],
      secondaryHeadBoneRemapFailureSamples: [],
      belowGroundSamples: [],
      aboveGroundSamples: [],
      animationRiskSamples: [],
      animationBoundsRejectionSamples: [],
      animationHeadOrientationRejectionSamples: [],
      neutralIdleSelectionFailureSamples: [],
      selectedVisualAnimationSamples: [],
      animationRetargetingSamples: [],
      animationResourceSamples: [],
      nonFiniteBoneMatrixSamples: [],
      nameplateFailureSamples: [],
    };

    for (const [spawnId, spawn] of Object.entries(this.spawns)) {
      const root = spawn.rootNode;
      if (!root || root.isDisposed?.()) {
        continue;
      }

      const modelName = spawn.modelName ?? 'unknown';
      if (!stats.byModel[modelName]) {
        stats.byModel[modelName] = {
          spawns: 0,
          materialSlotCount: 0,
          texturedSlotCount: 0,
          readyTextureCount: 0,
          pendingTextureCount: 0,
          fallbackTextureCount: 0,
          appearanceTexturePendingCount: 0,
          appearanceTextureDecodeFailureCount: 0,
          tinyTextureCount: 0,
          onePixelTextureCount: 0,
          belowGroundSpawnCount: 0,
          aboveGroundSpawnCount: 0,
          texturelessSpawnCount: 0,
          headTextureCount: 0,
          verticallyFlippedHeadTextureCount: 0,
          bodyVariantFallbackCount: 0,
          secondaryHeadBoneRemapFailureCount: 0,
          skeletonSpawnCount: 0,
          animatedSkeletonSpawnCount: 0,
          tPoseRiskCount: 0,
          motionlessAnimationCount: 0,
          staticPosedSkeletonSpawnCount: 0,
          selectedAnimationPromotionFailureCount: 0,
          animationBoundsRejectionCount: 0,
          animationHeadOrientationRejectionCount: 0,
          neutralIdleSelectionFailureCount: 0,
          selectedVisualAnimationNames: [],
          nativePoseOnlySkeletonSpawnCount: 0,
          compactNativeArmNormalizationFailureCount: 0,
          nonFiniteBoneMatrixCount: 0,
          nonFiniteSkeletonSpawnCount: 0,
          bindPoseCloneGroupCount: 0,
          dynamicAnimationGroupCount: 0,
          detachedAnimationTargetCount: 0,
          retargetedAnimationTargetCount: 0,
          unresolvedAnimationTargetCount: 0,
          nonPlayingAnimationCount: 0,
          animationGroupCount: 0,
          playingAnimationGroupCount: 0,
          excessAnimationGroupCount: 0,
          nameplateExpectedCount: 0,
          nameplateCount: 0,
          nameplateVisibleCount: 0,
          nameplateTexturedCount: 0,
          nameplateAboveModelCount: 0,
          nameplateFailureCount: 0,
        };
      }
      const modelStats = stats.byModel[modelName];
      modelStats.spawns++;
      const appearanceTextureDecodeFailureCount = Number(
        spawn.appearanceTextureDecodeFailureCount ?? 0
      );
      if (appearanceTextureDecodeFailureCount > 0) {
        stats.appearanceTextureDecodeFailureCount +=
          appearanceTextureDecodeFailureCount;
        modelStats.appearanceTextureDecodeFailureCount +=
          appearanceTextureDecodeFailureCount;
        if (stats.appearanceTextureDecodeFailureSamples.length < 10) {
          stats.appearanceTextureDecodeFailureSamples.push({
            spawnId,
            modelName,
            textures: (spawn.appearanceTextureDecodeFailures ?? []).slice(0, 12),
          });
        }
      }
      if (
        spawn.selectedVisualAnimationName &&
        !modelStats.selectedVisualAnimationNames.includes(
          spawn.selectedVisualAnimationName
        )
      ) {
        modelStats.selectedVisualAnimationNames.push(
          spawn.selectedVisualAnimationName
        );
      }
      if (
        spawn.selectedVisualAnimationName &&
        stats.selectedVisualAnimationSamples.length < 30
      ) {
        stats.selectedVisualAnimationSamples.push({
          spawnId,
          modelName,
          selectedAnimation: spawn.selectedVisualAnimationName,
          neutralIdleCandidates: spawn.neutralIdleCandidateNames ?? [],
        });
      }
      if (spawn.neutralIdleSelectionPass === false) {
        stats.neutralIdleSelectionFailureCount++;
        modelStats.neutralIdleSelectionFailureCount++;
        if (stats.neutralIdleSelectionFailureSamples.length < 10) {
          stats.neutralIdleSelectionFailureSamples.push({
            spawnId,
            modelName,
            selectedAnimation: spawn.selectedVisualAnimationName,
            neutralIdleCandidates: spawn.neutralIdleCandidateNames ?? [],
          });
        }
      }
      if (
        spawn.bodyVariantFallback === true &&
        spawn.bodyVariantTextureFallbackApplied !== true
      ) {
        stats.bodyVariantFallbackCount++;
        modelStats.bodyVariantFallbackCount++;
        if (stats.bodyVariantFallbackSamples.length < 10) {
          stats.bodyVariantFallbackSamples.push({
            spawnId,
            modelName,
            requestedModelVariation: spawn.requestedModelVariation,
            loadedModelVariation: spawn.loadedModelVariation,
          });
        }
      }
      if (spawn.selectedAnimationPromotionFailed === true) {
        stats.selectedAnimationPromotionFailureCount++;
        modelStats.selectedAnimationPromotionFailureCount++;
      }
      if (spawn.animationBoundsRejected === true) {
        stats.animationBoundsRejectionCount++;
        modelStats.animationBoundsRejectionCount++;
        if (stats.animationBoundsRejectionSamples.length < 10) {
          stats.animationBoundsRejectionSamples.push({
            spawnId,
            modelName,
            fallbackSafe: spawn.animationBoundsFallbackSafe === true,
            boundsSafety: spawn.animationBoundsSafety ?? null,
          });
        }
        if (spawn.animationHeadOrientationRejected === true) {
          stats.animationHeadOrientationRejectionCount++;
          modelStats.animationHeadOrientationRejectionCount++;
          if (stats.animationHeadOrientationRejectionSamples.length < 10) {
            stats.animationHeadOrientationRejectionSamples.push({
              spawnId,
              modelName,
              boundsSafety: spawn.animationBoundsSafety ?? null,
            });
          }
        }
      }
      const secondaryHeadBoneRemapFailureCount = Number(
        spawn.secondaryHeadBoneRemapFailureCount ?? 0
      );
      if (secondaryHeadBoneRemapFailureCount > 0) {
        stats.secondaryHeadBoneRemapFailureCount +=
          secondaryHeadBoneRemapFailureCount;
        modelStats.secondaryHeadBoneRemapFailureCount +=
          secondaryHeadBoneRemapFailureCount;
        if (stats.secondaryHeadBoneRemapFailureSamples.length < 10) {
          stats.secondaryHeadBoneRemapFailureSamples.push({
            spawnId,
            modelName,
            failures: spawn.secondaryHeadBoneRemapFailures ?? [],
          });
        }
      }
      if (spawn.isNameplateEligible?.() !== false) {
        nameplateEligibleModels.add(modelName);
        stats.nameplateEligibleSpawnCount++;
      }
      if (spawn.nameplateRequired === true) {
        stats.nameplateExpectedCount++;
        modelStats.nameplateExpectedCount++;
        const nameplate = spawn.inspectNameplate?.() ?? {
          present: false,
          visible: false,
          textured: false,
          placement: { pass: false },
          pass: false,
        };
        if (nameplate.present) {
          stats.nameplateCount++;
          modelStats.nameplateCount++;
        }
        if (nameplate.visible) {
          stats.nameplateVisibleCount++;
          modelStats.nameplateVisibleCount++;
        }
        if (nameplate.textured) {
          stats.nameplateTexturedCount++;
          modelStats.nameplateTexturedCount++;
        }
        if (nameplate.placement?.pass) {
          stats.nameplateAboveModelCount++;
          modelStats.nameplateAboveModelCount++;
        }
        if (!nameplate.pass) {
          stats.nameplateFailureCount++;
          modelStats.nameplateFailureCount++;
          if (stats.nameplateFailureSamples.length < 10) {
            stats.nameplateFailureSamples.push({
              spawnId,
              modelName,
              ...nameplate,
            });
          }
        }
      }
      const animationRetargeting = spawn.animationRetargeting ?? {};
      const detachedAnimationTargetCount = Number(
        animationRetargeting.detachedTargetCount ?? 0
      );
      const retargetedAnimationTargetCount = Number(
        animationRetargeting.retargetedTargetCount ?? 0
      );
      const unresolvedAnimationTargetCount = Number(
        animationRetargeting.unresolvedTargetCount ?? 0
      );
      stats.detachedAnimationTargetCount += detachedAnimationTargetCount;
      stats.retargetedAnimationTargetCount += retargetedAnimationTargetCount;
      stats.unresolvedAnimationTargetCount += unresolvedAnimationTargetCount;
      modelStats.detachedAnimationTargetCount += detachedAnimationTargetCount;
      modelStats.retargetedAnimationTargetCount += retargetedAnimationTargetCount;
      modelStats.unresolvedAnimationTargetCount += unresolvedAnimationTargetCount;
      if (
        unresolvedAnimationTargetCount > 0 &&
        stats.animationRetargetingSamples.length < 10
      ) {
        stats.animationRetargetingSamples.push({
          spawnId,
          modelName,
          ...animationRetargeting,
        });
      }
      const missingModelTextures =
        window.__spireSageMissingModelTextures?.[`/eq/models/${modelName}.glb`] ??
        window.__spireSageMissingModelTextures?.[`/eq/objects/${modelName}.glb`] ??
        [];
      if (missingModelTextures.length > 0) {
        stats.fallbackTextureCount += missingModelTextures.length;
        modelStats.fallbackTextureCount += missingModelTextures.length;
        if (stats.fallbackTextureSamples.length < 10) {
          stats.fallbackTextureSamples.push({
            spawnId,
            modelName,
            textures: missingModelTextures.slice(0, 12),
          });
        }
      }

      const meshes = [root, ...(root.getChildMeshes?.(false) ?? [])]
        .filter((mesh) =>
          mesh?.name !== 'nameplate' &&
          mesh?.id !== 'textPlane' &&
          mesh?.metadata?.hiddenBoundary !== true &&
          mesh?.isVisible !== false &&
          mesh?.visibility !== 0 &&
          mesh?.isEnabled?.() !== false &&
          typeof mesh.getTotalVertices === 'function' &&
          mesh.getTotalVertices() > 0
        );
      const materialSlots = [];
      const materialIds = new Set();
      for (const mesh of meshes) {
        for (const material of this.getMaterialSlots(mesh.material)) {
          const materialId = material.uniqueId ?? material.name;
          if (materialId !== undefined && materialIds.has(materialId)) {
            continue;
          }
          if (materialId !== undefined) {
            materialIds.add(materialId);
          }
          materialSlots.push(material);
        }
      }

      let spawnTexturedSlots = 0;
      let spawnPendingTextures = 0;
      stats.materialSlotCount += materialSlots.length;
      modelStats.materialSlotCount += materialSlots.length;
      for (const material of materialSlots) {
        const texture = this.getMaterialTexture(material);
        if (!texture) {
          continue;
        }
        if (material.metadata?.spireAppearanceTexturePending === true) {
          stats.appearanceTexturePendingCount++;
          modelStats.appearanceTexturePendingCount++;
        }
        const textureReady = this.isTextureReady(texture);
        if (
          material.metadata?.spireAppearanceTextureDecodeFailed === true &&
          !textureReady
        ) {
          stats.appearanceTextureDecodeFailureCount++;
          modelStats.appearanceTextureDecodeFailureCount++;
          if (stats.appearanceTextureDecodeFailureSamples.length < 10) {
            stats.appearanceTextureDecodeFailureSamples.push({
              spawnId,
              modelName,
              textures: [material.name],
            });
          }
        }
        spawnTexturedSlots++;
        stats.texturedSlotCount++;
        modelStats.texturedSlotCount++;
        if (textureReady) {
          stats.readyTextureCount++;
          modelStats.readyTextureCount++;
        } else {
          const internalTexture =
            texture.getInternalTexture?.() ?? texture._texture ?? null;
          spawnPendingTextures++;
          stats.pendingTextureCount++;
          modelStats.pendingTextureCount++;
          if (stats.pendingTextureSamples.length < 10) {
            stats.pendingTextureSamples.push({
              spawnId,
              modelName,
              material: material.name,
              texture: texture.name ?? texture.url,
              url: texture.url ?? null,
              appearancePending:
                material.metadata?.spireAppearanceTexturePending === true,
              appearanceDecodeAttempts:
                material.metadata?.spireAppearanceTextureDecodeAttempts ?? null,
              appearanceDecodeLastError:
                material.metadata?.spireAppearanceTextureDecodeLastError ?? null,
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
          spawnId,
          modelName,
          material: material.name,
          texture : texture.name ?? texture.url,
          width,
          height,
        };
        if (/^[a-z0-9]{3}he(?:\d{2}|sk)\d{2}$/i.test(material.name ?? '')) {
          stats.headTextureCount++;
          modelStats.headTextureCount++;
          const requestedInvertY =
            texture._texture?._spireSageRequestedInvertY;
          const uploadInvertY =
            texture._texture?._spireSageUploadInvertY;
          const uploadOrientationMismatch =
            typeof requestedInvertY === 'boolean' &&
            typeof uploadInvertY === 'boolean' &&
            requestedInvertY !== uploadInvertY;
          const geometryUvFlipped =
            material.metadata?.gltf?.extras?.spireSkinnedVFlipped === true ||
            material.metadata?.extras?.spireSkinnedVFlipped === true ||
            material.metadata?.spireSkinnedVFlipped === true;
          const orientationPolicy =
            getCharacterHeadOrientationPolicy(material);
          const expectsGeometryUvFlip =
            orientationPolicy.geometryUvFlipped;
          const expectsRuntimeTextureVFlip =
            orientationPolicy.runtimeTextureVFlipped;
          const runtimeTextureVFlipped = Number(texture.vScale ?? 1) < 0;
          const expectedEffectiveVFlip =
            expectsGeometryUvFlip !== expectsRuntimeTextureVFlip;
          const effectiveVFlip =
            geometryUvFlipped !== runtimeTextureVFlipped;
          if (
            effectiveVFlip !== expectedEffectiveVFlip ||
            uploadOrientationMismatch
          ) {
            stats.verticallyFlippedHeadTextureCount++;
            modelStats.verticallyFlippedHeadTextureCount++;
          }
          if (stats.headTextureSamples.length < 20) {
            stats.headTextureSamples.push({
              ...textureSample,
              face: Number(spawn.spawnEntry?.face ?? spawn.spawn?.face ?? 0),
              helmTexture: Number(spawn.spawnEntry?.helmtexture ?? 0),
              invertY: texture.invertY,
              requestedInvertY,
              uploadInvertY,
              uploadOrientationMismatch,
              geometryUvFlipped,
              runtimeTextureVFlipped,
              expectsGeometryUvFlip,
              expectsRuntimeTextureVFlip,
              effectiveVFlip,
              expectedEffectiveVFlip,
              vOffset: texture.vOffset,
              vScale: texture.vScale,
            });
          }
        }
        if (
          material.metadata?.transparentTextureSentinel === true &&
          material.metadata?.transparentTextureSentinelSuppressed !== true
        ) {
          stats.tinyTextureCount++;
          modelStats.tinyTextureCount++;
          if (stats.tinyTextureSamples.length < 10) {
            stats.tinyTextureSamples.push(textureSample);
          }
        }
        if (
          ((width > 0 && width <= 1) || (height > 0 && height <= 1)) &&
          !INTENTIONAL_SOLID_TEXTURES.has(`${material?.name ?? ''}`.toUpperCase())
        ) {
          stats.onePixelTextureCount++;
          modelStats.onePixelTextureCount++;
          if (stats.onePixelTextureSamples.length < 10) {
            stats.onePixelTextureSamples.push(textureSample);
          }
        }
      }
      if (materialSlots.length > 0 && spawnTexturedSlots === 0) {
        stats.texturelessSpawnCount++;
        modelStats.texturelessSpawnCount++;
        if (stats.texturelessSamples.length < 10) {
          stats.texturelessSamples.push({
            spawnId,
            modelName,
            materials: materialSlots.map((material) => material.name),
          });
        }
      }

      const spawnGroundY = Number(
        root.metadata?.spawnGroundY ?? spawn.spawn?.z ?? spawn.spawnEntry?.z
      );
      if (Number.isFinite(spawnGroundY) && meshes.length > 0) {
        let minimumWorldY =
          typeof spawn.getGroundReferenceWorldY === 'function'
            ? spawn.getGroundReferenceWorldY()
            : null;
        if (!isUsableWorldY(minimumWorldY)) {
          minimumWorldY = Number.POSITIVE_INFINITY;
          for (const mesh of meshes) {
            try {
              mesh.computeWorldMatrix?.(true);
              mesh.refreshBoundingInfo?.(true, true);
              const meshMinimumY =
                mesh.getBoundingInfo?.()?.boundingBox?.minimumWorld?.y;
              if (isUsableWorldY(meshMinimumY)) {
                minimumWorldY = Math.min(minimumWorldY, meshMinimumY);
              }
            } catch (_error) {}
          }
        }
        if (!isUsableWorldY(minimumWorldY)) {
          continue;
        }

        const floorPenetration = spawnGroundY - minimumWorldY;
        if (Number.isFinite(floorPenetration) && floorPenetration > 0.25) {
          stats.belowGroundSpawnCount++;
          modelStats.belowGroundSpawnCount++;
          if (stats.belowGroundSamples.length < 10) {
            stats.belowGroundSamples.push({
              spawnId,
              modelName,
              floorPenetration,
              minimumWorldY,
              spawnGroundY,
            });
          }
        }

        // A hovering frame is only a placement gap if the validated clip
        // also misses the floor at its lowest point. Penetration above is
        // still tested on the live mesh, including between sampled frames.
        const contactY = spawn.getAnimationGroundY?.();
        const floorGap = Math.min(minimumWorldY, contactY ?? minimumWorldY) - spawnGroundY;
        if (Number.isFinite(floorGap) && floorGap > 0.25) {
          stats.aboveGroundSpawnCount++;
          modelStats.aboveGroundSpawnCount++;
          if (stats.aboveGroundSamples.length < 10) {
            stats.aboveGroundSamples.push({
              spawnId,
              modelName,
              name: spawn.spawn?.name ?? spawn.spawnEntry?.name,
              minimumWorldY,
              contactY,
              spawnGroundY,
              floorGap,
              groundOffsetY: root.metadata?.groundOffsetY ?? null,
            });
          }
        }
      }

      const hasSkeleton =
        !!root.skeleton || meshes.some((mesh) => !!mesh?.skeleton);
      const skeletons = new Set(
        [root.skeleton, ...meshes.map((mesh) => mesh?.skeleton)].filter(Boolean)
      );
      let spawnNonFiniteBoneMatrixCount = 0;
      for (const skeleton of skeletons) {
        for (const bone of skeleton?.bones ?? []) {
          const values = bone?.getFinalMatrix?.()?.m ?? bone?._finalMatrix?.m;
          if (!values || values.length === 0) {
            continue;
          }
          const nonFiniteValueCount = Array.from(values).filter(
            (value) => !Number.isFinite(value)
          ).length;
          if (nonFiniteValueCount === 0) {
            continue;
          }
          spawnNonFiniteBoneMatrixCount += nonFiniteValueCount;
          if (stats.nonFiniteBoneMatrixSamples.length < 10) {
            stats.nonFiniteBoneMatrixSamples.push({
              spawnId,
              modelName,
              bone: bone.name,
              nonFiniteValueCount,
            });
          }
        }
      }
      if (spawnNonFiniteBoneMatrixCount > 0) {
        stats.nonFiniteBoneMatrixCount += spawnNonFiniteBoneMatrixCount;
        stats.nonFiniteSkeletonSpawnCount++;
        modelStats.nonFiniteBoneMatrixCount += spawnNonFiniteBoneMatrixCount;
        modelStats.nonFiniteSkeletonSpawnCount++;
      }
      const animationGroups = spawn.animationGroups ?? [];
      const playableGroups = animationGroups.filter(
        (animationGroup) =>
          !this.isPoseAnimationGroup(animationGroup) &&
          animationGroup?.targetedAnimations?.length > 0
      );
      const playingGroups = playableGroups.filter((animationGroup) =>
        this.isAnimationGroupPlaying(animationGroup)
      );
      const animationVitality = inspectAnimationSetVitality(animationGroups);
      const poseGroup = animationGroups.find((animationGroup) =>
        this.isPoseAnimationGroup(animationGroup)
      ) ?? null;
      const playingVitality = playingGroups.map((animationGroup) =>
        inspectAnimationGroupVitality(animationGroup, poseGroup)
      );
      const hasPlayingVisualPose = playingVitality.some(
        (group) => group.hasVisualPose
      );
      stats.animationGroupCount += playableGroups.length;
      modelStats.animationGroupCount += playableGroups.length;
      stats.playingAnimationGroupCount += playingGroups.length;
      modelStats.playingAnimationGroupCount += playingGroups.length;
      if (playableGroups.length > 1) {
        const excessGroupCount = playableGroups.length - 1;
        stats.excessAnimationGroupCount += excessGroupCount;
        modelStats.excessAnimationGroupCount += excessGroupCount;
        if (stats.animationResourceSamples.length < 10) {
          stats.animationResourceSamples.push({
            spawnId,
            modelName,
            playableGroupCount: playableGroups.length,
            selectedAnimation: spawn.selectedVisualAnimationName,
          });
        }
      }
      stats.bindPoseCloneGroupCount += animationVitality.bindPoseCloneGroupCount;
      modelStats.bindPoseCloneGroupCount +=
        animationVitality.bindPoseCloneGroupCount;
      stats.dynamicAnimationGroupCount += animationVitality.dynamicGroupCount;
      modelStats.dynamicAnimationGroupCount +=
        animationVitality.dynamicGroupCount;

      if (hasSkeleton && !T_POSE_VALIDATION_EXCLUDED_MODELS.has(modelName)) {
        stats.skeletonSpawnCount++;
        modelStats.skeletonSpawnCount++;
        if (spawn.neutralIdleSelectionPass === false) {
          stats.tPoseRiskCount++;
          modelStats.tPoseRiskCount++;
          if (stats.animationRiskSamples.length < 10) {
            stats.animationRiskSamples.push({
              spawnId,
              modelName,
              reason: 'non-neutral-idle-selected',
              selectedAnimation: spawn.selectedVisualAnimationName,
              neutralIdleCandidates: spawn.neutralIdleCandidateNames ?? [],
            });
          }
        } else if (spawnNonFiniteBoneMatrixCount > 0) {
          stats.tPoseRiskCount++;
          modelStats.tPoseRiskCount++;
          if (stats.animationRiskSamples.length < 10) {
            stats.animationRiskSamples.push({
              spawnId,
              modelName,
              reason: 'non-finite-runtime-bone-matrix',
              nonFiniteValueCount: spawnNonFiniteBoneMatrixCount,
            });
          }
        } else if (
          spawn.nativePoseOnly &&
          COMPACT_NATIVE_ARM_NORMALIZATION_MODELS.has(modelName) &&
          spawn.compactNativeArmNeutralized !== true
        ) {
          stats.tPoseRiskCount++;
          stats.compactNativeArmNormalizationFailureCount++;
          modelStats.tPoseRiskCount++;
          modelStats.compactNativeArmNormalizationFailureCount++;
          if (stats.animationRiskSamples.length < 10) {
            stats.animationRiskSamples.push({
              spawnId,
              modelName,
              reason: 'compact-native-arm-normalization-not-applied',
              targetCount: spawn.compactNativeArmTargetCount ?? 0,
            });
          }
        } else if (spawn.staticPreviewPoseApplied && (spawn.nativePoseOnly || spawn.restingPoseApplied)) {
          stats.staticPosedSkeletonSpawnCount++;
          modelStats.staticPosedSkeletonSpawnCount++;
          if (spawn.nativePoseOnly) {
            stats.nativePoseOnlySkeletonSpawnCount++;
            modelStats.nativePoseOnlySkeletonSpawnCount++;
          }
        } else if (playableGroups.length === 0) {
          stats.tPoseRiskCount++;
          modelStats.tPoseRiskCount++;
          if (stats.animationRiskSamples.length < 10) {
            stats.animationRiskSamples.push({
              spawnId,
              modelName,
              reason: 'skeleton-without-animation-groups',
            });
          }
        } else if (playingGroups.length === 0) {
          stats.nonPlayingAnimationCount++;
          modelStats.nonPlayingAnimationCount++;
          if (stats.animationRiskSamples.length < 10) {
            stats.animationRiskSamples.push({
              spawnId,
              modelName,
              reason: 'animation-groups-not-playing',
              animationGroups: playableGroups.map((group) => group.name),
            });
          }
        } else if (!hasPlayingVisualPose) {
          stats.tPoseRiskCount++;
          stats.motionlessAnimationCount++;
          modelStats.tPoseRiskCount++;
          modelStats.motionlessAnimationCount++;
          if (stats.animationRiskSamples.length < 10) {
            stats.animationRiskSamples.push({
              spawnId,
              modelName,
              reason: 'playing-animation-matches-bind-pose',
              playingGroups: playingVitality,
              animationVitality: {
                playableGroupCount: animationVitality.playableGroupCount,
                dynamicGroupCount: animationVitality.dynamicGroupCount,
                visuallyPosedGroupCount:
                  animationVitality.visuallyPosedGroupCount,
                bindPoseCloneGroupCount:
                  animationVitality.bindPoseCloneGroupCount,
              },
            });
          }
        } else {
          stats.animatedSkeletonSpawnCount++;
          modelStats.animatedSkeletonSpawnCount++;
        }
      }

      if (spawnPendingTextures > 0 && stats.pendingTextureSamples.length < 10) {
        stats.pendingTextureSamples.push({
          spawnId,
          modelName,
          pendingTextures: spawnPendingTextures,
        });
      }
    }

    stats.nameplateEligibleModelCount = nameplateEligibleModels.size;
    return stats;
  }

  async groupSpawnsByModel(spawns, loadToken) {
    const spawnList = Object.create(null);
    const unresolvedModelSpawns = [];
    const resolvedByRaceGender = new Map();
    let skippedNoNpcType = 0;
    let count = 0;
    for (const spawn of spawns) {
      if (loadToken !== this.spawnLoadToken) {
        return;
      }
      const firstSpawn = spawnPreviewEntry(spawn.spawnentries)?.npc_type;
      if (!firstSpawn) {
        skippedNoNpcType++;
        continue;
      }
      const cacheKey = `${firstSpawn.race ?? ''}|${firstSpawn.gender ?? ''}`;
      let realModel;
      if (resolvedByRaceGender.has(cacheKey)) {
        realModel = resolvedByRaceGender.get(cacheKey);
      } else {
        realModel = await this.resolveAvailableSpawnModel(firstSpawn, { skipFailed: true });
        resolvedByRaceGender.set(cacheKey, realModel);
      }
      if (!realModel) {
        unresolvedModelSpawns.push({
          gender : firstSpawn.gender,
          race   : firstSpawn.race,
          spawnId: spawn.id,
        });
        continue;
      }
      if (!spawnList[realModel]) {
        spawnList[realModel] = [];
      }
      const spawnPointId =
        spawn.id ??
        spawn.spawn2_id ??
        spawn.spawn_id ??
        `${firstSpawn.id}_${count}`;
      count++;
      spawnList[realModel].push({
        ...firstSpawn,
        ...spawn,
        id            : spawnPointId,
        npcTypeId     : firstSpawn.id,
        __spireSpawnId: spawnPointId,
      });
    }
    return { spawnList, unresolvedModelSpawns, skippedNoNpcType, count };
  }

  syncPendingSpawns(rows) {
    if (!this.spawnUpdates.size && !this.missingSpawnMarkers.size) {
      return;
    }
    for (const row of rows) {
      const marker = this.missingSpawnMarkers.get(row.id);
      if (marker && marker.metadata.spawn !== row) this.syncMissingSpawnMarker(row);
      const update = this.spawnUpdates.get(row.id);
      // Once a pending row has changed, returning to its original object
      // is also an edit (for example, after a rejected move).
      if (update && (update.latest || row !== update.source)) {
        update.latest = row;
      }
    }
  }

  async addSpawns(spawns, skipDispose = false) {
    if (!this.currentScene) {
      return;
    }
    if (skipDispose) {
      // An incremental visibility reload only fills gaps. A pending NPC
      // swap or earlier load already owns the visual for that spawn.
      spawns = spawns.filter((row) => !this.spawnUpdates.has(row.id));
      if (!spawns.length) {
        return;
      }
    }
    const loadToken = skipDispose
      ? this.spawnLoadToken
      : ++this.spawnLoadToken;

    this.zoneSpawnsNode = this.currentScene?.getNodeById('zone-spawns');
    if (!this.zoneSpawnsNode) {
      this.zoneSpawnsNode = new TransformNode('zone-spawns', this.currentScene);
    }
    this.zoneSpawnsNode.setEnabled(true);
    this.zoneSpawnsNode.id = 'zone-spawns';
    if (!skipDispose) {
      this.spawnUpdates.clear();
      this.clearSpawnSelection();
      this.disposeSpawnVisuals();
      this.zoneSpawnsNode.getChildren().forEach((c) => c.dispose());
      this.assetFallbacks = {};
      this.missingAssets = {};
    }

    if (!this.gc.settings.showSpawns || spawns.length === 0) {
      this.zoneSpawnsNode.setEnabled(!!this.gc.settings.showSpawns);
      if (typeof window !== 'undefined' && window.__spireSagePreview) {
        const stats = {
          requested    : spawns.length,
          sourceCount  : spawns.length,
          modelGroups  : 0,
          loaded       : 0,
          lodProxyCount: 0,
          rootNodeCount: 0,
          sceneChildren: this.zoneSpawnsNode?.getChildren?.().length ?? 0,
          fallbackCount: Object.keys(this.assetFallbacks).length,
          missingAssetCount: Object.keys(this.missingAssets).length,
          skippedNoNpcType: 0,
          unresolvedModelCount: 0,
          unresolvedModelSpawns: [],
        };
        window.__spireSageSpawnStats = stats;
        console.log('[SageSpawns] loaded', JSON.stringify(stats));
      }
      return;
    }

    // Register before model resolution. A deletion or newer load invalidates
    // just its own row, even when the rest of the population is still loading.
    const batch = new Map(spawns.map((row) => [row.id, { source: row }]));
    for (const [id, update] of batch) {
      this.spawnUpdates.set(id, update);
    }
    const current = (id) => this.spawnUpdates.get(id) === batch.get(id);
    try {
      await this.loadSpawnModels(spawns, loadToken, skipDispose, current);
    } finally {
      for (const id of batch.keys()) {
        if (current(id)) {
          this.spawnUpdates.delete(id);
        }
      }
    }
  }

  async loadSpawnModels(spawns, loadToken, skipDispose, current) {
    const grouped = await this.groupSpawnsByModel(spawns, loadToken);
    if (!grouped || loadToken !== this.spawnLoadToken) {
      return;
    }
    const { spawnList, unresolvedModelSpawns, skippedNoNpcType, count } = grouped;
    // The terrain is ready, so the editor stays usable while actors arrive.
    // Placing or revealing a few of them needs no progress at all.
    let loadedCount = 0;
    const reportProgress = !skipDispose || count > 20;
    const showProgress = () => {
      if (reportProgress) this.actions.setSpawnProgress({ loaded: loadedCount, total: count });
    };
    showProgress();

    // Spire resolves each requested spawn from its own archive. Requiring
    // the bulk import marker here would undo the zone's deferred loading.
    const preview = Boolean(window.__spireSagePreview);
    if (!preview && (await getEQFile('data', 'global.json', 'json'))?.version !== GLOBAL_VERSION) {
      await processGlobal(this.gc.settings, this.gc.rootFileSystemHandle, true, this.gc);
    }

    if (loadToken !== this.spawnLoadToken) return;
    showProgress();
    const options = {
      zoneCrowd     : preview && !skipDispose,
      deferAnimation: preview,
      deferNameplate: preview,
    };
    try {
      const modelGroups = Object.entries(spawnList);
      for (let groupIndex = 0; groupIndex < modelGroups.length; groupIndex++) {
        const [modelName, models] = modelGroups[groupIndex];
        if (loadToken !== this.spawnLoadToken) {
          return;
        }
        // Start prefetching the next model container while this group instantiates.
        if (groupIndex + 1 < modelGroups.length) {
          const [nextModelName] = modelGroups[groupIndex + 1];
          void this.getAssetContainer(nextModelName)?.catch?.(() => null);
        }
        const loadedForModel = await this.addSpawn(modelName, models, loadToken, current, options);
        if (loadToken !== this.spawnLoadToken) {
          return;
        }
        loadedCount += loadedForModel;
        showProgress();
        await yieldToBrowser();
      }
      if (typeof window !== 'undefined' && window.__spireSagePreview) {
        // Posing one rig can take several milliseconds, so yield by time. An
        // actor can be edited or removed between slices.
        let sliceStart = performance.now();
        for (const spawn of Object.values(this.spawns)) {
          if (loadToken !== this.spawnLoadToken) {
            return;
          }
          if (spawn.disposed) continue;
          if (spawn.previewAnimationDeferred) {
            spawn.startInitialAnimation({ schedulePostInitialize: false });
          }
          if (spawn.previewNameplateDeferred) {
            spawn.createNameplate({ validationRepresentative: true });
          }
          if (performance.now() - sliceStart > 8) {
            await yieldToBrowser();
            sliceStart = performance.now();
          }
        }
        if (loadToken === this.spawnLoadToken && this.gc.settings.showSpawns) {
          for (const row of spawns) {
            if (current(row.id) && !this.spawns[row.id]) {
              this.syncMissingSpawnMarker(this.spawnUpdates.get(row.id)?.latest ?? row);
            }
          }
        }
      }
    } finally {
      if (loadToken === this.spawnLoadToken && window.__spireSagePreview) {
        const sceneChildren = this.zoneSpawnsNode?.getChildren?.() ?? [];
        const loadedSpawns = Object.values(this.spawns);
        const currentSpawnCount = skipDispose
          ? loadedSpawns.length
          : loadedCount;
        const requested = skipDispose ? currentSpawnCount + this.missingSpawnMarkers.size : count;
        const stats = {
          requested,
          sourceCount: skipDispose ? requested : spawns.length,
          modelGroups: skipDispose
            ? new Set(loadedSpawns.map((entry) => entry.modelName)).size
            : Object.keys(spawnList).length,
          loaded: currentSpawnCount,
          missingModelMarkerCount: this.missingSpawnMarkers.size,
          invisibleGuideCount: loadedSpawns.filter((entry) => entry.isInvisibleGuide).length,
          lodProxyCount: sceneChildren.filter(
            (child) => child?.metadata?.onlyOccluded === false
          ).length,
          rootNodeCount: sceneChildren.filter(
            (child) => child?.metadata?.spawnRoot === true
          ).length,
          sceneChildren: sceneChildren.length,
          fallbackCount: Object.keys(this.assetFallbacks).length,
          fallbackModels: { ...this.assetFallbacks },
          missingAssetCount: Object.keys(this.missingAssets).length,
          missingAssets: { ...this.missingAssets },
          skippedNoNpcType,
          unresolvedModelCount: unresolvedModelSpawns.length,
          unresolvedModelSpawns,
        };
        window.__spireSageSpawnStats = stats;
        console.log('[SageSpawns] loaded', JSON.stringify(stats));
      }
      if (loadToken === this.spawnLoadToken && loadedCount > 0) {
        this.zoneSpawnsNode.setEnabled(!!this.gc.settings.showSpawns);
        this.setSpawnLOD(this.gc.settings.spawnLOD);
        this.layoutSpawnNameplates();
      }
      if (reportProgress && loadToken === this.spawnLoadToken) {
        this.actions.setSpawnProgress(null);
      }
    }
  }

  setSpawnLOD(value) {
    const camera = this.CameraController?.camera;
    if (!camera) {
      return;
    }
    this.lastDistanceCheck = performance.now();
    let changed = false;
    for (const spawn of this.getSpawnList()) {
      if (!window.__spireSagePreview) {
        spawn.setLods(value);
        continue;
      }
      // Embedded actors use skinned hierarchies without a Babylon LOD proxy.
      const root = spawn.rootNode;
      if (!root || root.isDisposed()) {
        continue;
      }
      const visible = !editorHidden.has(root) && this.draftSource?.id !== spawn.spawnEntry.id && (spawn.isDraft || value >= 50000 ||
        spawn.spawnEntry.id === this.selectedSpawnId ||
        Vector3.DistanceSquared(camera.position, root.position) <= value * value);
      if (root.isEnabled(false) !== visible) {
        root.setEnabled(visible);
        changed = true;
      }
    }
    if (changed) {
      this.markRenderLayoutDirty();
    }
  }

  moveSpawn(infSpawn) {
    const spawn = this.spawns[infSpawn.id];
    if (spawn) {
      const currentSpawnData = spawn.spawnEntry;
      if (currentSpawnData && typeof currentSpawnData === 'object') {
        Object.assign(currentSpawnData, infSpawn);
      } else {
        spawn.spawnEntry = infSpawn;
      }
      const synchronizedSpawn = spawn.spawnEntry ?? infSpawn;
      spawn.metadata = {
        ...(spawn.metadata ?? {}),
        spawn: synchronizedSpawn,
      };
      const spawnNodes = [
        spawn.rootNode,
        ...(spawn.rootNode?.getChildMeshes?.(false) ?? []),
        spawn.instance,
        spawn.nameplateMesh,
      ].filter(Boolean);
      for (const node of spawnNodes) {
        node.metadata = {
          ...(node.metadata ?? {}),
          spawn: synchronizedSpawn,
        };
      }
      if (!spawn.rootNode || spawn.rootNode.isDisposed()) {
        return;
      }
      spawn.rootNode.rotation.y = spawnYaw(infSpawn.heading);
      const { position, metadata } = spawn.rootNode;
      const requestedZ = metadata.requestedSpawnGroundY ?? position.y;
      // The editor publishes entire rows, even for timer changes and save
      // acknowledgements. Replacing the root on those updates lifts a
      // floor-snapped NPC back to its database Z.
      if (position.x !== infSpawn.y || position.z !== infSpawn.x || requestedZ !== infSpawn.z) {
        if (!spawn.originalPlacement) {
          spawn.originalPlacement = { x: position.z, y: position.x, z: requestedZ };
        }
        const original = spawn.originalPlacement;
        const restored = original.x === infSpawn.x && original.y === infSpawn.y && original.z === infSpawn.z;
        position.set(infSpawn.y, infSpawn.z, infSpawn.x);
        spawn.instance?.position.copyFrom(position);
        // Start a new correction relative to this location. A failed edit
        // returning to the original row must restore its terrain snap too.
        metadata.groundOffsetY = 0;
        metadata.preserveRequestedGroundY = !restored;
        spawn.normalizeToSpawnGround?.(infSpawn.z, {
          snapToZone: restored,
          clearance : metadata.groundClearanceY ?? 0,
        });
        this.layoutSpawnNameplates();
      }
      if (this.selectedSpawnId === infSpawn.id) {
        this.showTargetRing(infSpawn);
      }
    }
  }
  /**
   *
   * @param {BabylonSpawn} spawn
   */
  enableSpawn(_spawn) {}

  /**
   *
   * @param {BabylonSpawn} spawn
   */
  disableSpawn(_spawn) {}

  updateSpawns(_position) {}
}

export const spawnController = new SpawnController();
