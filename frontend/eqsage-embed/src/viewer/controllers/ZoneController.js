import BABYLON from '@bjs';
import { editorHidden } from '../helpers/sceneVisibility';
import { GameControllerChild } from './GameControllerChild';
import { optimizeBoundingBoxes } from 'sage-core/s3d/bsp/region-utils';
import { getEQFile, writeEQFile } from 'sage-core/util/fileHandler';
import { GlobalStore } from '../../state';
import { assetUrl } from '../../embed-config';
import { optimizeGlb } from '../../util/gltf-transform';
import { createZoneGlow } from '../helpers/zoneGlow';
import { fitZoneOverview } from '../helpers/zoneOverview';
import { placementControls } from '../helpers/scenePlacement';
import { clampFlySpeed } from '../common/cameraSettings';
import {
  applyTextureAnimationFrame,
  getMaterialBaseColorTexture,
  isTextureAnimationFrameReady,
  loadTextureAnimationFrames,
  resolveTextureAnimationFrameUrl,
} from '../helpers/textureAnimation';

const {
  Color3,
  Vector3,
  Texture,
  TransformNode,
  Mesh,
  StandardMaterial,
  HemisphericLight,
  PointerEventTypes,
  SceneLoader,
  Tools,
  Scene,
  MeshBuilder,
  Color3Gradient,
  CubeTexture,
  VertexData,
  SubMesh,
  MultiMaterial,
} = BABYLON;

export const frontFacing = (p0, p1, p2, ray) => {
  const normal = Vector3.Cross(p0.subtract(p1), p2.subtract(p1));
  return Vector3.Dot(ray.direction, normal) > 0;
};

const yieldToBrowser = () => new Promise((resolve) => setTimeout(resolve, 0));
const scheduleZoneLoadCallback = (controller, callback) => {
  const generation = controller.loadGeneration;
  setTimeout(() => {
    if (controller.loadGeneration !== generation || !controller.zoneLoaded ||
        !controller.loadCallbacks.includes(callback)) {
      return;
    }
    Promise.resolve()
      .then(() => callback())
      .catch((error) => {
        console.warn('Error running zone load callback', error);
      });
  }, 0);
};
const createCancelledZoneLoadError = () => {
  const error = new Error('Zone load was cancelled');
  error.name = 'AbortError';
  return error;
};
const isSceneDisposed = (scene) =>
  typeof scene?.isDisposed === 'function'
    ? scene.isDisposed()
    : Boolean(scene?.isDisposed);
const logPreviewZoneLoad = (...args) => {
  if (window.__spireSagePreview) {
    console.log('[SageZoneLoad]', ...args);
  }
};

const hasBoundaryMaterial = (material) => {
  if (!material) {
    return false;
  }

  const materialName = `${material.name ?? ''}`;
  return (
    /^m000\d+/i.test(materialName) ||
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

export const isBoundaryMesh = (mesh) => {
  if (!mesh) {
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

export const isPassThroughMesh = (mesh) => {
  if (!mesh) {
    return false;
  }

  const meshName = `${mesh.name ?? ''}`;
  if (/-passthrough(?:$|[._-])/i.test(meshName)) {
    return true;
  }

  const material = mesh.material;
  if (hasPassThroughMaterial(material)) {
    return true;
  }
  return material?.subMaterials?.some?.(hasPassThroughMaterial) === true;
};

export const isWaterMaterial = mesh => mesh.material?.metadata?.gltf?.extras?.spireWaterEffect === true;
// WLD oceans use animated W1/WATER materials. Other pass-through
// animations include fires and lava, which are not swimmable.
const isSwimmableOverlay = mesh => isWaterMaterial(mesh) || /^(?:w\d+|water\w*|ocean\w*)$/i.test(mesh.material?.name);
const isWeatherBarrier = name => /^(?:obj|obp)_(?:rainbarrier|weatherbox_col|invis_wall)$/i.test(name);

function placeObject(mesh, modelName, index, placement, animated = false) {
  const { x, y, z, rotateX, rotateY, rotateZ, scale } = placement;
  mesh.name = mesh.id = `${modelName}_${index}`;
  mesh.position.set(x, y, z);
  mesh.rotation.set(Tools.ToRadians(rotateX), Tools.ToRadians(rotateY), Tools.ToRadians(rotateZ));
  mesh.scaling.setAll(scale);
  mesh.checkCollisions = true;
  mesh.metadata = { placementIndex: index, animated, zoneObject: true };
}

const reframePreviewCamera = (camera, terrain, objects) => {
  if (!window.__spireSagePreview || !camera || !terrain?.size) {
    return;
  }

  try {
    const frame = fitZoneOverview(terrain, objects, camera);
    if (!frame) return;
    const { center, span, target, position, maxZ } = frame;
    camera.position.copyFrom(position);
    camera.maxZ = Math.max(camera.maxZ ?? 10000, maxZ);
    camera.speed = clampFlySpeed(camera.speed);
    camera.setTarget(target);
    window.__spireSageCameraFraming = {
      mode: 'overview',
      camera: { x: position.x, y: position.y, z: position.z },
      target: { x: target.x, y: target.y, z: target.z },
      zoneCenter: {
        x: center.x,
        y: center.y,
        z: center.z,
      },
      zoneExtents: {
        x: span.x,
        y: span.y,
        z: span.z,
      },
    };
    return { position: camera.position.clone(), rotation: camera.rotation.clone() };
  } catch (error) {
    console.warn('[SageCamera] failed to reframe preview camera', error);
  }
};

class ZoneController extends GameControllerChild {
  /**
   * @type {import('@babylonjs/core/scene').Scene}
   */
  scene = null;
  hadStoredScene = false;
  zoneLoaded = false;
  zoneName = '';
  zoneMetadata = {};
  aabbTree = {};
  animatedMeshes = [];
  animationGroupMap = {};
  collideCounter = 0;
  objectAnimationPlaying = [];
  lastPosition = new Vector3(0, 0, 0);
  animationRange = 200;
  /** @type {RecastJSPlugin} */
  navigationPlugin = null;
  pointerObserver = null;
  overviewPose = null;
  loadGeneration = 0;
  activeMeshEditCleanup = null;
  activeRaycastCleanup = null;
  pickingRaycast = false;
  terrainMeshes = new Set();
  effectMeshes = new Set();
  boundaryMeshes = new Set();
  waterMeshes = new Set();
  exportJob = null;

  loadCallbacks = [];
  clickCallbacks = [];

  /**
   * @type {Object.<string, Promise<AssetContainer>}
   */
  assetContainers = {};

  addClickCallback = (cb) => {
    this.clickCallbacks.push(cb);
  };
  removeClickCallback = (cb) => {
    this.clickCallbacks = this.clickCallbacks.filter((l) => l !== cb);
  };

  addLoadCallback = (cb, options = {}) => {
    if (!this.loadCallbacks.includes(cb)) {
      this.loadCallbacks.push(cb);
    }
    if (this.zoneLoaded && !options.skipImmediate) {
      scheduleZoneLoadCallback(this, cb);
    }
  };
  removeLoadCallback = (cb) => {
    this.loadCallbacks = this.loadCallbacks.filter((l) => l !== cb);
  };
  cancelPendingLoad = () => {
    this.loadGeneration += 1;
    this.zoneLoaded = false;
  };
  dispose() {
    this.exportJob = null;
    this.terrainMeshes.clear();
    this.effectMeshes.clear();
    this.boundaryMeshes.clear();
    this.waterMeshes.clear();
    this.activeMeshEditCleanup?.(false);
    this.activeMeshEditCleanup = null;
    this.activeRaycastCleanup?.(null);
    this.activeRaycastCleanup = null;
    this.pickingRaycast = false;
    this.SpawnController.dispose();
    if (this.scene && this.CameraController.camera?.getScene?.() === this.scene) {
      this.CameraController.dispose();
    }
    if (this.scene) {
      if (this.pointerObserver) {
        this.scene.onPointerObservable.remove(this.pointerObserver);
      }
      this.scene.dispose();
    }
    this.pointerObserver = null;
    this.scene = null;
    this.glowLayer = null;
    this.objectContainer = null;
    this.regionNode = null;
    this.regionLoad = null;
    this.doorNode = null;
    this.skybox = null;
    this.overviewPose = null;
    this.hadStoredScene = false;
    this.zoneLoaded = false;
    this.zoneName = '';
    this.zoneMetadata = {};
    this.aabbTree = {};
    this.animatedMeshes = [];
    this.animationGroupMap = {};
    this.collideCounter = 0;
    this.objectAnimationPlaying = [];
    this.lastPosition = new Vector3(0, 0, 0);

    this.zoneLoaded = false;
  }
  async exportSTL(name) {
    return this.exportZone(name, 'stl');
  }

  async exportZone(name, format = 'glb') {
    const scene = this.scene;
    if (!this.zoneLoaded || !scene || !this.terrainMeshes.size) {
      this.gc.openAlert?.('No terrain available for export', 'warning');
      return;
    }
    if (this.exportJob?.scene === scene) {
      this.gc.openAlert?.('A zone export is already running', 'warning');
      return;
    }
    // Loading a replacement zone invalidates the old job. Its completion
    // must not suppress a download or clear the replacement's progress.
    const job = { scene };
    this.exportJob = job;
    const current = () => this.exportJob === job && this.scene === scene && !isSceneDisposed(scene);
    const objects = this.gc.settings.exportObjects
      ? this.objectContainer?.getChildMeshes() ?? [] : [];
    const meshes = [...this.terrainMeshes, ...objects].filter((mesh) =>
      !mesh.metadata?.zoneOverlay && !mesh.isDisposed() && mesh.getTotalVertices() > 0);
    GlobalStore.actions.setLoading(true);
    GlobalStore.actions.setLoadingTitle(`Exporting ${name}.${format}`);
    GlobalStore.actions.setLoadingText('Preparing geometry');
    try {
      let blob;
      if (format === 'stl') {
        const { STLExport } = await import('@babylonjs/serializers/stl/stlSerializer');
        if (!current()) {
          return;
        }
        // The default serializer bakes transforms into the live scene. Use the
        // instance-aware path, which transforms copies of the vertex buffers.
        const data = STLExport.CreateSTL(meshes, false, name, true, true, true, true);
        blob = new Blob([data], { type: 'model/stl' });
      } else {
        const { GLTF2Export } = await import('@babylonjs/serializers/glTF');
        if (!current()) {
          return;
        }
        const nodes = new Set();
        for (const mesh of meshes) {
          for (let node = mesh; node; node = node.parent) {
            nodes.add(node);
          }
        }
        const glb = await GLTF2Export.GLBAsync(scene, name, {
          shouldExportNode     : (node) => nodes.has(node),
          shouldExportAnimation: () => false,
        });
        if (!current()) {
          return;
        }
        blob = Object.values(glb.glTFFiles)[0];
        try {
          GlobalStore.actions.setLoadingText('Optimizing textures');
          const optimized = await optimizeGlb(new Uint8Array(await blob.arrayBuffer()));
          blob = new Blob([optimized], { type: 'model/gltf-binary' });
        } catch (error) {
          console.warn('Exporting original GLB without optimization', error);
        }
      }
      if (!current()) {
        return;
      }
      const link = document.createElement('a');
      const url = URL.createObjectURL(blob);
      try {
        link.href = url;
        link.download = `${name}.${format}`;
        link.click();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 0);
      }
    } catch (error) {
      if (current()) {
        console.warn('Zone export failed', error);
        this.gc.openAlert?.(`Could not export ${name}.${format}`, 'warning');
      }
    } finally {
      if (this.exportJob === job) {
        this.exportJob = null;
        GlobalStore.actions.setLoading(false);
      }
    }
  }

  loadViewerScene() {
    this.dispose();
    this.scene = null;
    if (!this.engine || !this.canvas || !this.gc.engineInitialized) {
      return;
    }
    this.scene = new Scene(this.engine);

    const zoneInfo = this.state.zoneInfo ?? {};
    const safePoint = [zoneInfo.safe_x, zoneInfo.safe_y, zoneInfo.safe_z].map(Number);
    if (window.__spireSagePreview && safePoint.every((coordinate) => Number.isFinite(coordinate))) {
      this.CameraController.createCamera();
    } else {
      this.CameraController.createCamera(new Vector3(0, 250, 0));
      this.CameraController.camera.rotation = new Vector3(1.57, 1.548, 0);
    }
    this.scene.animationsEnabled = !this.gc.settings.disableAnimations;
    this.glowLayer = createZoneGlow(this.scene);
    this.setGlow(this.gc.settings.glow);
    this.regionMaterial = new StandardMaterial('region-material', this.scene);

    this.regionMaterial.alpha = 0.3;
    this.regionMaterial.diffuseColor = new Color3(0, 0.5, 0.25);
    this.regionMaterial.emissiveColor = new Color3(0, 0.25, 0.12);
    if (!window.__spireSagePreview) {
      const hdrTexture = CubeTexture.CreateFromPrefilteredData(
        assetUrl('static/environment.env'),
        this.scene
      );
      this.scene.environmentTexture = hdrTexture;
      this.scene.environmentIntensity = 1.0;
    }

    // Click events
    if (this.pointerObserver) {
      this.scene.onPointerObservable.remove(this.pointerObserver);
    }
    // Reading pickInfo on a move forces Babylon to raycast the scene on
    // every mouse sample, even when just turning the camera.
    this.pointerObserver = this.scene.onPointerObservable.add(this.onClick, PointerEventTypes.POINTERDOWN);

    // Setups
    this.SpawnController.setupSpawnController();

    return true;
  }

  /**
   *
   * @param {PointerInfo} pointerInfo
   */
  onClick = (pointerInfo) => {
    if (this.CameraController.play || this.pickingRaycast || !pointerInfo.pickInfo || pointerInfo.event?.button > 0) {
      return;
    }
    switch (pointerInfo.type) {
      case PointerEventTypes.POINTERDOWN: {
        const pickedMesh = pointerInfo.pickInfo.pickedMesh;
        if (pickedMesh?.metadata?.locationId) {
          this.clickCallbacks.forEach((callback) => callback(pickedMesh));
          break;
        }
        let doorMesh = pickedMesh;
        while (doorMesh?.parent && doorMesh.parent !== this.doorNode) {
          doorMesh = doorMesh.parent;
        }
        if (
          pointerInfo.pickInfo.hit &&
          doorMesh?.parent === this.doorNode &&
          doorMesh?.dataReference
        ) {
          this.clickCallbacks.forEach((callback) => callback(doorMesh));
          break;
        }

        const spawn = pickedMesh?.metadata?.spawn;
        if (
          pointerInfo.pickInfo.hit &&
          spawn &&
          typeof spawn === 'object'
        ) {
          this.clickCallbacks.forEach((callback) => callback(spawn));
        }
        break;
      }
      default:
        break;
    }
  };

  showRegions(value) {
    this.regionsShown = value;
    const node = this.regionNode;
    node?.setEnabled(value);
    if (!value) {
      return;
    }
    if (node?.metadata?.pendingBoxes) {
      this.addRegionBoxes(this.metadata.regions);
      delete node.metadata.pendingBoxes;
    }
    this.ensureRegions();
  }

  ensureRegions() {
    // A Play request can join a read already started by the Regions overlay.
    if (this.regionLoad) {
      return this.regionLoad;
    }
    const node = this.regionNode;
    const archive = node?.metadata?.archive;
    if (!archive) {
      return;
    }
    // A second toggle while the file is loading should only change visibility.
    delete node.metadata.archive;
    this.regionLoad = import('sage-core/s3d/s3d-decoder')
      .then(({ readZoneRegions }) => readZoneRegions(archive))
      .then((regions) => {
      if (node !== this.regionNode || node.isDisposed()) return;
      this.metadata.regions = regions;
      this.metadata.spireRegionsBuilt = true;
      // Swimming needs the volumes, but only the editor overlay needs meshes.
      if (this.regionsShown) {
        this.addRegionBoxes(regions);
      } else {
        node.metadata.pendingBoxes = true;
      }
    }).catch(() => {
      if (node !== this.regionNode || node.isDisposed()) return;
      node.metadata.archive = archive;
      this.gc.openAlert?.('Unable to load zone regions', 'warning');
    }).finally(() => {
      if (node === this.regionNode) {
        this.regionLoad = null;
      }
    });
    return this.regionLoad;
  }

  addRegionBoxes(regions) {
    if (!regions.length) return;
    // Iceclad has thousands of non-interactive boxes with the same material.
    // Use one cube and a scale/translation per region where instancing is available.
    const cube = MeshBuilder.CreateBox('region-boxes', { size: 1 }, this.scene);
    cube.isPickable = false;
    cube.material = this.regionMaterial;
    cube.alphaIndex = 1;
    cube.parent = this.regionNode;
    const transforms = this.scene.getEngine().getCaps().instancedArrays
      ? new Float32Array(regions.length * 16) : null;
    const matrix = BABYLON.Matrix.Identity();
    for (const [index, region] of regions.entries()) {
      // Preserve CreateBox's one-unit thickness for planar water regions.
      // A zero scale produces a singular normal matrix on an instance.
      const [width, height, depth] = region.maxVertex.map((max, i) => (max - region.minVertex[i]) || 1);
      if (transforms) {
        BABYLON.Matrix.ScalingToRef(width, height, depth, matrix);
        matrix.setTranslationFromFloats(...region.center);
        matrix.copyToArray(transforms, index * 16);
      } else {
        const box = index ? cube.clone(region.name || `Region-${index}`, this.regionNode) : cube;
        box.scaling.set(width, height, depth);
        box.position.set(...region.center);
      }
    }
    if (transforms) cube.thinInstanceSetBuffer('matrix', transforms);
  }

  addZoneOverlay(mesh, boundary = false) {
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.metadata = { ...mesh.metadata, zoneOverlay: true };
    if (boundary) {
      // The scene owns this material. Never overwrite a shared source
      // material because a visible model may use it too.
      let material = this.scene.getMaterialByName('collision-boundary');
      if (!material) {
        material = new StandardMaterial('collision-boundary', this.scene);
        material.emissiveColor = new Color3(1, 0.55, 0.08);
        material.disableLighting = true;
        material.wireframe = true;
        material.backFaceCulling = false;
        material.alpha = 0.55;
      }
      mesh.material = material;
      mesh.alphaIndex = 2;
      this.boundaryMeshes.add(mesh);
      mesh.onDisposeObservable.addOnce(() => this.boundaryMeshes.delete(mesh));
      mesh.setEnabled(this.gc.settings.importBoundary === true);
    } else {
      // Draw translucent water before the region and collision overlays.
      mesh.alphaIndex = 0;
      mesh.visibility = 0.65;
      this.effectMeshes.add(mesh);
      mesh.setEnabled(this.gc.settings.showWaterEffects !== false);
    }
  }

  showBoundaries(value) {
    for (const mesh of this.boundaryMeshes) mesh.setEnabled(value);
  }

  showWaterEffects(value) {
    for (const mesh of this.effectMeshes) mesh.setEnabled(value);
  }

  moveSpawn(spawn) {
    if (!spawn) {
      return;
    }
    const spawnMesh = this.scene?.getMeshById(`zone-spawn-${spawn.id}`);
    if (spawnMesh) {
      spawnMesh.position.x = spawn.y;
      spawnMesh.position.y = spawn.z;
      spawnMesh.position.z = spawn.x;
      spawnMesh.metadata = { spawn };
    }
  }

  pickZonePoint(event, options) {
    return this.pickZoneSurface(event, options)?.pickedPoint ?? null;
  }

  pickZoneSurface(event, { objects = false, actors = false, water = false, extraSurface } = {}) {
    if (!this.scene || !this.terrainMeshes.size || !this.canvas) {
      return null;
    }
    const rect = this.canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (x < 0 || x >= rect.width || y < 0 || y >= rect.height) {
      return null;
    }
    const result = this.scene.pick(x, y, (candidate) => this.terrainMeshes.has(candidate) ||
      extraSurface?.(candidate) ||
      (water && this.waterMeshes.has(candidate) && candidate.isEnabled()) ||
      (candidate.isPickable && candidate.isVisible && candidate.isEnabled() &&
        (actors || (objects && this.objectContainer && candidate.parent === this.objectContainer))),
    false, this.CameraController.camera, frontFacing);
    return result?.hit ? result : null;
  }

  editMesh(mesh, callback, { action = 'save', move = true } = {}) {
    if (!mesh || !this.scene || !this.canvas || mesh.isDisposed()) {
      callback?.(false);
      return;
    }
    this.activeRaycastCleanup?.(null);
    this.activeMeshEditCleanup?.(false);
    this.pickingRaycast = true;
    const original = {
      position: mesh.position.clone(), scaling : mesh.scaling.clone(),
      rotation: mesh.rotation.clone(), pickable: mesh.isPickable,
    };
    const mouse = this.CameraController.camera?.inputs?.attached?.mouse;
    const buttons = mouse?.buttons;
    if (mouse) {
      mouse.buttons = [2];
    }
    mesh.isPickable = false;

    const finish = (commit) => {
      if (controls.signal.aborted) {
        return;
      }
      controls.dispose();
      if (mouse) {
        mouse.buttons = buttons;
      }
      mesh.isPickable = original.pickable;
      if (!commit) {
        mesh.position.copyFrom(original.position);
        mesh.rotation.copyFrom(original.rotation);
        mesh.scaling.copyFrom(original.scaling);
      }
      this.activeMeshEditCleanup = null;
      this.pickingRaycast = false;
      return callback?.(commit);
    };
    const controls = placementControls(this.canvas,
      `Drag rotate · Shift + drag scale\nEnter / T ${action} · Esc cancel`, finish, { action, move });
    this.activeMeshEditCleanup = finish;
    const { signal } = controls;
    let drag = null;
    const place = (event) => {
      const point = this.pickZonePoint(event, { objects: true });
      if (point) mesh.position.copyFrom(point);
    };
    this.canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !event.isPrimary) {
        return;
      }
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
      this.canvas.setPointerCapture?.(event.pointerId);
      if (controls.mode === 'Move') place(event);
    }, { signal });
    window.addEventListener('pointerup', (event) => {
      if (drag?.id === event.pointerId) drag = null;
    }, { signal });
    window.addEventListener('pointercancel', (event) => {
      // A scroll or cancelled tap on the toolbar is not a cancelled drag.
      if (drag?.id === event.pointerId) finish(false);
    }, { signal });
    this.canvas.addEventListener('pointermove', (event) => {
      if (!event.isPrimary) return;
      if (drag?.id === event.pointerId && event.buttons === 1) {
        if (controls.mode === 'Move') {
          place(event);
        } else if (controls.mode === 'Scale' || event.shiftKey) {
          mesh.scaling.setAll(Math.max(0.01, mesh.scaling.y + (drag.y - event.clientY) / 50));
        } else {
          mesh.rotation.y += Tools.ToRadians(event.clientX - drag.x);
        }
        drag.x = event.clientX;
        drag.y = event.clientY;
        event.preventDefault();
      } else if (move && !event.buttons && !controls.mode) {
        place(event);
      }
      controls.show(event, mesh.position);
    }, { signal });
  }

  pickRaycastForLoc(callback, action = 'place') {
    if (!this.scene || !this.terrainMeshes.size || !this.canvas) {
      callback(null);
      return;
    }
    this.activeMeshEditCleanup?.(false);
    this.activeRaycastCleanup?.(null);
    this.pickingRaycast = true;
    const marker = MeshBuilder.CreateSphere('raycast-sphere', { diameter: 1, segments: 8 }, this.scene);
    marker.isPickable = false;
    marker.isVisible = false;
    marker.material = new StandardMaterial('raycast-sphere', this.scene);
    marker.material.emissiveColor = new Color3(1, 0.8, 0);
    let location = null;
    let surface = null;
    const finish = (point) => {
      if (controls.signal.aborted) {
        return;
      }
      controls.dispose();
      marker.dispose(false, true);
      this.activeRaycastCleanup = null;
      this.pickingRaycast = false;
      return callback(point, point ? surface : null);
    };
    const controls = placementControls(this.canvas, `Click / T ${action} · Esc cancel`, (commit) => {
      if (!commit || location) {
        finish(commit ? location : null);
      }
    });
    this.activeRaycastCleanup = finish;
    const { signal } = controls;
    const preview = (event) => {
      surface = this.pickZoneSurface(event);
      const point = surface?.pickedPoint;
      location = point ? { x: point.x, y: point.y, z: point.z } : null;
      marker.isVisible = !!point;
      if (point) {
        marker.position.copyFrom(point);
      }
      controls.show(event, location);
    };
    this.canvas.addEventListener('pointermove', preview, { signal });
    this.canvas.addEventListener('pointerleave', (event) => {
      marker.isVisible = false;
      location = null;
      controls.show(event, null);
    }, { signal });
    this.canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.ctrlKey || event.altKey || event.metaKey) {
        return;
      }
      // Consume before Babylon dispatches the same click to an actor behind the marker.
      event.preventDefault();
      event.stopImmediatePropagation();
      preview(event);
      if (location) {
        finish(location);
      }
    }, { capture: true, signal });
  }

  // Camera and floor tests need the same solid surfaces. Avoid traversing
  // the entire crowd or temporarily changing which meshes a user can pick.
  getSurfaceMeshes(subject, forPlay = false) {
    return [
      ...this.terrainMeshes,
      ...(this.objectContainer?.getChildMeshes(true) ?? []),
      ...(this.doorNode?.getChildMeshes(true) ?? []),
    ].filter((mesh) => {
      if (!mesh.isVisible || !mesh.visibility || (!mesh.isEnabled() && !(forPlay && editorHidden.has(mesh))) ||
          mesh.metadata?.hiddenBoundary || mesh.metadata?.zoneOverlay || !mesh.getTotalVertices() ||
          (subject && (mesh === subject || mesh.isDescendantOf(subject)))) return false;
      mesh.computeWorldMatrix();
      return true;
    });
  }

  surfaceCandidates(ray, meshes = this.getSurfaceMeshes()) {
    return meshes.filter((mesh) => {
      const { minimumWorld, maximumWorld } = mesh.getBoundingInfo().boundingBox;
      return ray.intersectsBoxMinMax(minimumWorld, maximumWorld);
    });
  }

  surfaceIntersections(ray, meshes) {
    return ray.intersectsMeshes(this.surfaceCandidates(ray, meshes));
  }

  // From outside a dungeon the ceiling faces away and the floor is visible.
  // Skip culled triangles during the test, since both can be in one mesh.
  // Camera collision, doors and props still block from either side.
  pickVisibleSurface(ray, meshes) {
    let nearest = null;
    for (const mesh of this.surfaceCandidates(ray, meshes)) {
      const cull = this.terrainMeshes.has(mesh) && mesh.material?.backFaceCulling;
      const hit = ray.intersectsMesh(mesh, false, cull ? frontFacing : undefined);
      if (hit.hit && (!nearest || hit.distance < nearest.distance)) nearest = hit;
    }
    return nearest;
  }

  showOverview() {
    const terrain = this.terrainMeshes;
    if (!terrain.size || !this.CameraController.camera) {
      return;
    }
    this.CameraController.rememberView();
    this.overviewPose = reframePreviewCamera(this.CameraController.camera, terrain, this.objectContainer);
  }

  resizeOverview() {
    const camera = this.CameraController?.camera;
    if (!this.overviewPose || !camera || !this.scene) {
      return;
    }
    const { position, rotation } = this.overviewPose;
    if (!camera.position.equalsWithEpsilon(position) || !camera.rotation.equalsWithEpsilon(rotation)) {
      return;
    }
    this.overviewPose = reframePreviewCamera(camera, this.terrainMeshes, this.objectContainer);
  }

  setFlySpeed(value) {
    this.cameraFlySpeed = clampFlySpeed(value);
    if (!this.CameraController?.camera) {
      return;
    }
    this.CameraController.camera.speed = this.cameraFlySpeed;
  }

  setClipPlane(value) {
    if (!this.CameraController?.camera) {
      return;
    }
    this.CameraController.camera.maxZ = value;
    this.skybox?.scaling.setAll(value / 10000);
  }

  setGlow(value) {
    this.glowLayer?.setEnabled(value);
  }

  highlightDoor(mesh) {
    if (!mesh || mesh.isDisposed()) return;
    // Editable placements have their own mesh but can share materials.
    // Tint just its visible surface, independently of the NPC glow layer.
    mesh.overlayColor.set(1, 0.64, 0.08);
    mesh.overlayAlpha = 0.18;
    mesh.renderOverlay = true;
    return () => { mesh.renderOverlay = false; };
  }

  mergeMeshesWithMaterials = (meshes, scene) => {
    // Prepare arrays for the merged mesh data
    const positions = [];
    const indices = [];
    const normals = [];
    const uvs = [];
    let currentIndex = 0;

    // Store the submesh data
    const subMeshes = [];
    const materials = [];

    // Create a new mesh for the merged result
    const newMergedMesh = new Mesh('mergedMesh', scene);

    // Iterate through each mesh
    meshes.forEach((mesh) => {
      // Ensure the mesh has been updated (i.e., make sure the vertex data is up to date)
      mesh.bakeCurrentTransformIntoVertices();

      // Get the vertex data
      const vertexData = VertexData.ExtractFromMesh(mesh);

      // Store the material of the current mesh
      materials.push(mesh.material);

      // Push the vertex data into our arrays
      const vertexStart = currentIndex;
      const indexStart = indices.length;

      positions.push(...vertexData.positions);
      normals.push(...vertexData.normals);
      uvs.push(...vertexData.uvs);

      // Adjust the indices and add them
      const adjustedIndices = vertexData.indices.map(
        (index) => index + currentIndex
      );
      indices.push(...adjustedIndices);

      // Create a new submesh for the current mesh
      subMeshes.push(
        new SubMesh(
          materials.length - 1, // materialIndex
          vertexStart, // verticesStart
          vertexData.positions.length / 3, // verticesCount
          indexStart, // indexStart
          adjustedIndices.length, // indexCount
          mesh
        )
      );

      // Update the current index
      currentIndex += vertexData.positions.length / 3;
    });

    // Create vertex data for the new mesh
    const vertexData = new VertexData();
    vertexData.positions = positions;
    vertexData.indices = indices;
    vertexData.normals = normals;
    vertexData.uvs = uvs;

    // Apply the vertex data to the new mesh
    vertexData.applyToMesh(newMergedMesh);

    // Apply the submeshes to the new mesh
    // newMergedMesh.subMeshes = subMeshes;

    // Assign the multi-material to the new mesh
    const multiMaterial = new MultiMaterial('multiMaterial', scene);
    multiMaterial.subMaterials = materials;
    newMergedMesh.material = multiMaterial;

    return newMergedMesh;
  };

  prepareZoneTerrain(meshes, name) {
    // Classify before replacing any materials. A mesh such as CRUSHSKY_MDF
    // carries its collision flag only on its original material.
    const nonTerrain = new Set(meshes.filter(mesh =>
      isBoundaryMesh(mesh) || isPassThroughMesh(mesh) || (window.__spireSagePreview && isWaterMaterial(mesh))));
    // The client marks oceans, waterfalls and other moving surfaces as
    // non-solid too. Keep them separate from terrain so they never catch a
    // placement ray, obstruct camera framing or become the floor of a zone.
    const hiddenZoneMeshes = [];
    for (const mesh of nonTerrain) {
      const frames = mesh.material?.metadata?.gltf?.extras?.frames;
      if (isBoundaryMesh(mesh) && !isPassThroughMesh(mesh)) {
        this.addZoneOverlay(mesh, true);
      } else if (window.__spireSagePreview && !isBoundaryMesh(mesh) && mesh.getTotalVertices() &&
          (isWaterMaterial(mesh) || (Array.isArray(frames) && frames.length > 1))) {
        this.addZoneOverlay(mesh);
        if (isSwimmableOverlay(mesh)) {
          this.waterMeshes.add(mesh);
        }
      } else {
        hiddenZoneMeshes.push(mesh);
      }
    }
    logPreviewZoneLoad('hidden-zone-meshes:dispose', name, {
      count : hiddenZoneMeshes.length,
      meshes: hiddenZoneMeshes.map((mesh) => mesh.name).slice(0, 10),
    });
    hiddenZoneMeshes.forEach((m) => {
      m.setEnabled?.(false);
      m.isVisible = false;
      m.visibility = 0;
      // A collision-only face can share its material or base texture with
      // a visible mesh. The scene owns and releases these on teardown.
      m.dispose();
    });

    // Keep the imported terrain separate from markers, models and helpers
    // even when local development disables the mesh merge.
    const renderMeshes = meshes.filter((mesh) =>
      !nonTerrain.has(mesh) && !mesh.isDisposed?.() && !mesh._isDisposed && mesh.getTotalVertices() > 0);
    const merged = import.meta.env.VITE_LOCAL_DEV === 'true' ? null
      : Mesh.MergeMeshes(renderMeshes, true, true, undefined, false, true);
    if (merged) {
      merged.name = 'zone';
    }
    this.terrainMeshes = new Set(merged ? [merged] : renderMeshes);
    for (const mesh of this.terrainMeshes) {
      mesh.isPickable = false;
    }
  }

  async loadModel(name, zoneAssets = null, signal = null, assetName = name) {
    const loadGeneration = ++this.loadGeneration;
    const isCurrentLoad = () =>
      loadGeneration === this.loadGeneration && !signal?.aborted;
    const assertCurrentLoad = () => {
      if (!isCurrentLoad()) {
        throw createCancelledZoneLoadError();
      }
    };
    logPreviewZoneLoad('load:start', name);
    this.zoneLoaded = false;
    GlobalStore.actions.setLoading(true);
    GlobalStore.actions.setLoadingTitle(`Loading ${name}`);
    GlobalStore.actions.setLoadingText(`Loading ${name} zone`);
    if (!(await this.loadViewerScene())) {
      this.gc.openAlert('Error loading zone', 'warning');
      GlobalStore.actions.setLoading(false);
      return;
    }
    assertCurrentLoad();
    const loadScene = this.scene;
    this.zoneName = name;
    const configuredFlySpeed = Number(
      this.cameraFlySpeed ?? this.gc.settings?.flySpeed
    );
    if (this.CameraController?.camera && Number.isFinite(configuredFlySpeed)) {
      this.setFlySpeed(configuredFlySpeed);
    }
    if (window.__spireSagePreview) {
      // A solid skybox would occlude distant terrain in large zone overviews.
      this.scene.clearColor.set(0.015, 0.018, 0.025, 1);
    } else {
      const skybox = MeshBuilder.CreateBox('skyBox', { size: 10000 }, this.scene);
      this.skybox = skybox;
      skybox.infiniteDistance = true;
      skybox.isPickable = false;
      const skyboxMaterial = new StandardMaterial('skyBox', this.scene);
      skyboxMaterial.backFaceCulling = false;
      const png_array = [];
      const map = ['px', 'py', 'pz', 'nx', 'ny', 'nz'];
      for (let i = 0; i < 6; i++) {
        png_array.push(assetUrl(`static/skybox_${map[i]}.jpg`));
      }
      skyboxMaterial.reflectionTexture = new CubeTexture(
        '/',
        this.scene,
        [],
        false,
        png_array,
        undefined,
        undefined,
        undefined,
        undefined,
        '.jpg'
      );
      skyboxMaterial.reflectionTexture.coordinatesMode = Texture.SKYBOX_MODE;
      skyboxMaterial.diffuseColor = new Color3Gradient(0, 0, 0);
      skyboxMaterial.specularColor = new Color3(0, 0, 0);
      skybox.material = skyboxMaterial;
    }
    this.setClipPlane(this.gc.settings.clipPlane ?? 10000);
    if (window.__spireSagePreview) {
      const previewLight = new HemisphericLight(
        'preview-zone-light',
        new Vector3(0, 1, 0),
        this.scene
      );
      previewLight.intensity = 0.85;
      previewLight.groundColor = new Color3(0.25, 0.23, 0.2);
    }

    const metadata = zoneAssets?.metadata || (await getEQFile('zones', `${assetName}.json`, 'json')) || {};
    assertCurrentLoad();
    let zoneRootUrl = '/eq/zones/';
    let zoneFileName = `${assetName}.glb`;
    let zoneObjectUrl = null;
    let zoneBuffer = null;
    if (window.__spireSagePreview) {
      zoneBuffer = zoneAssets?.geometry || await this.gc.loadEQGltfFile('zones', `${assetName}.glb`);
      assertCurrentLoad();
      if (!zoneBuffer) {
        throw new Error(`Missing or incomplete zone geometry ${assetName}.glb`);
      }
      logPreviewZoneLoad('import:buffer', name, {
        bytes: zoneBuffer.byteLength ?? zoneBuffer.length ?? 0,
      });
      zoneObjectUrl = URL.createObjectURL(
        new Blob([zoneBuffer], { type: 'model/gltf-binary' })
      );
      zoneRootUrl = '';
      zoneFileName = zoneObjectUrl;
    }
    let zone = null;
    try {
      zone = await SceneLoader.ImportMeshAsync(
        '',
        zoneRootUrl,
        zoneFileName,
        loadScene,
        undefined,
        '.glb'
      );
    } catch (e) {
      console.log('Error while loading zone', e);
      throw e;
    } finally {
      if (zoneObjectUrl) {
        URL.revokeObjectURL(zoneObjectUrl);
      }
    }
    if (!zone?.meshes?.length) {
      throw new Error(`No zone meshes were loaded for ${name}`);
    }
    if (!isCurrentLoad()) {
      zone.meshes.forEach((mesh) => mesh.dispose?.(false, true));
      throw createCancelledZoneLoadError();
    }
    logPreviewZoneLoad('import:done', name, {
      meshCount: zone.meshes.length,
      metadata : !!metadata,
    });
    this.prepareZoneTerrain(zone.meshes, name);
    this.overviewPose = reframePreviewCamera(this.CameraController?.camera, this.terrainMeshes);

    await yieldToBrowser();
    assertCurrentLoad();
    if (metadata) {
      this.metadata = metadata;
      this.objectContainer = new TransformNode(
        'static-objects',
        this.currentScene
      );

      const shouldLoadStaticObjects =
        !window.__spireSagePreview || this.gc.settings.loadStaticObjects === true;
      if (shouldLoadStaticObjects) {
        const objectEntries = Object.entries(metadata.objects ?? {});
        const prefetchLookahead = 4;
        const prefetchedBuffers = new Map();
        const startPrefetch = (idx) => {
          if (idx >= objectEntries.length || prefetchedBuffers.has(idx)) return;
          const [key] = objectEntries[idx];
          prefetchedBuffers.set(
            idx,
            this.gc.loadEQGltfFile?.('objects', `${key}.glb`).catch(() => null) ??
              getEQFile('objects', `${key}.glb`).catch(() => null)
          );
        };
        for (let i = 0; i < Math.min(prefetchLookahead, objectEntries.length); i++) {
          startPrefetch(i);
        }
        let lastYield = performance.now();
        for (let i = 0; i < objectEntries.length; i++) {
          assertCurrentLoad();
          startPrefetch(i + prefetchLookahead);
          const [key, value] = objectEntries[i];
          const preloadedBuffer = await prefetchedBuffers.get(i);
          prefetchedBuffers.delete(i);
          assertCurrentLoad();
          for (const mesh of await this.instantiateObjects(key, value, {
            isCancelled    : () => !isCurrentLoad(),
            preloadedBuffer,
            scene          : loadScene,
            zoneLayers     : !!window.__spireSagePreview,
          })) {
            if (!mesh) {
              continue;
            }
            assertCurrentLoad();
            mesh.parent = this.objectContainer;
            if (window.__spireSagePreview && isWeatherBarrier(key)) this.addZoneOverlay(mesh, true);
          }
          if (performance.now() - lastYield >= 16) {
            await yieldToBrowser();
            lastYield = performance.now();
          }
          assertCurrentLoad();
        }
      }

      if (shouldLoadStaticObjects && this.overviewPose) this.resizeOverview();

      const regionNode = new TransformNode('regions', this.scene);
      this.regionNode = regionNode;

      const doorNode = new TransformNode('doors', this.scene);
      this.doorNode = doorNode;

      if (!metadata.regions?.length && metadata.unoptimizedRegions?.length) {
        metadata.regions = await optimizeBoundingBoxes(
          metadata.unoptimizedRegions
        );
        assertCurrentLoad();
        delete metadata.unoptimizedRegions;
        await writeEQFile('zones', `${assetName}.json`, JSON.stringify(metadata));
        assertCurrentLoad();
      }
      this.addRegionBoxes(metadata.regions ?? []);
      if (!metadata.regions?.length && !metadata.spireRegionsBuilt && window.__spireSagePreview) {
        regionNode.metadata = { archive: assetName };
      }
      this.showRegions(!!this.regionsShown);
    }
    await yieldToBrowser();
    assertCurrentLoad();
    if (this.effectMeshes.size) {
      await this.animateWaterEffects();
    } else if (!window.__spireSagePreview) {
      await this.addTextureAnimations();
      assertCurrentLoad();
    }

    assertCurrentLoad();
    this.zoneLoaded = true;
    this.loadCallbacks.forEach((callback) => {
      scheduleZoneLoadCallback(this, callback);
    });

    GlobalStore.actions.setLoading(false);
    // Let the editor prepare its minimap from the verified GLB without
    // doing another disk read or caching a second copy on the controller.
    return zoneBuffer;
  }

  async instantiateObjects(modelName, model, options = {}) {
    const targetScene = options.scene ?? this.scene;
    const isCancelled = options.isCancelled ?? (() => false);
    const folder = options.folder ?? 'objects';
    const objectBuffer = options.preloadedBuffer !== undefined
      ? options.preloadedBuffer
      : this.gc.loadEQGltfFile
        ? await this.gc.loadEQGltfFile(folder, `${modelName}.glb`)
        : await getEQFile(folder, `${modelName}.glb`);
    if (!objectBuffer || isCancelled() || !targetScene || isSceneDisposed(targetScene)) {
      return [];
    }

    const objectUrl = URL.createObjectURL(
      new Blob([objectBuffer], { type: 'model/gltf-binary' })
    );
    const container = await SceneLoader.LoadAssetContainerAsync(
      '',
      objectUrl,
      targetScene,
      undefined,
      '.glb'
    )
      .catch((_e) => null)
      .finally(() => URL.revokeObjectURL(objectUrl));
    if (!container) {
      return [];
    }
    if (isCancelled() || isSceneDisposed(targetScene)) {
      container.dispose();
      return [];
    }
    const mergedMeshes = [];
    // Instances from this import share the source materials and textures.
    // Each merge also creates a separate MultiMaterial for that placement.
    let livePlacements = 1; // Keep the source alive until the entire batch is built.
    const releasePlacement = () => {
      if (--livePlacements === 0) {
        container.dispose();
      }
    };

    // A forest can contain thousands of copies of one tree. Keep a separate
    // transform and pick target for each, sharing the first mesh's geometry
    // and materials. Editable objects and animated models own their data.
    let source;
    for (const [idx, v] of Object.entries(model)) {
      if (source) {
        const instance = source.createInstance(`${modelName}_${idx}`);
        placeObject(instance, modelName, idx, v);
        instance.freezeWorldMatrix();
        mergedMeshes.push(instance);
        continue;
      }
      let instanceContainer;
      let mergedMesh;
      let attached = false;
      try {
        instanceContainer = container.instantiateModelsToScene(
          () => `${modelName}_${idx}`,
          undefined,
          { doNotInstantiate: true }
        );
        let rootNode = instanceContainer.rootNodes[0];
        if (!rootNode) {
          continue;
        }
        const parts = rootNode.getChildMeshes().filter((mesh) => mesh.getTotalVertices() > 0);
        if (!parts.length) {
          continue;
        }
        const hasAnimations = instanceContainer.animationGroups.length > 0;
        const instanceSkeleton = instanceContainer.skeletons[0];
        const skeletonRoot = rootNode.getChildren(undefined, true)[0];
        // Some switches and planters include a separate collision hull.
        // Keep it out of the visible object's material, picks and bounds.
        const hulls = folder === 'objects' && !instanceSkeleton && !hasAnimations
          ? parts.filter(part => hasBoundaryMaterial(part.material)) : [];
        const splitHull = hulls.length > 0 && hulls.length < parts.length;
        const meshes = splitHull ? parts.filter(part => !hulls.includes(part)) : parts;
        // Keep a fountain's stonework solid when its water is hidden. Only
        // split the static zone layer, never an editable model or a rig.
        const water = options.zoneLayers && !instanceSkeleton && !hasAnimations
          ? meshes.filter(isWaterMaterial) : [];
        const mixed = water.length > 0 && water.length < meshes.length;
        mergedMesh = Mesh.MergeMeshes(
          mixed ? meshes.filter(mesh => !isWaterMaterial(mesh)) : meshes,
          true,
          true,
          undefined,
          true,
          true
        );
        if (mergedMesh) {
          if (splitHull) {
            // Retain each collision primitive and its glTF transform, even
            // when the hull uses several materials. Drafts never enter Play.
            for (const [i, hull] of hulls.entries()) {
              if (options.preview) {
                hull.dispose();
                continue;
              }
              hull.setParent(mergedMesh, true);
              hull.name = hull.id = `${modelName}_${idx}_${i}-boundary`;
              this.addZoneOverlay(hull, true);
            }
          }
          if (mixed) {
            const effect = Mesh.MergeMeshes(water, true, true, undefined, true, true);
            if (effect) {
              effect.name = effect.id = `${modelName}_${idx}-water`;
              effect.parent = mergedMesh;
              const material = effect.material;
              if (material instanceof MultiMaterial) effect.onDisposeObservable.addOnce(() => material.dispose());
              this.addZoneOverlay(effect);
            }
          }
          if (skeletonRoot && !skeletonRoot.isDisposed()) {
            skeletonRoot.parent = mergedMesh;
            skeletonRoot.skeleton = instanceSkeleton;
          }
          rootNode.dispose();
          rootNode = mergedMesh;
          placeObject(rootNode, modelName, idx, v, hasAnimations);
          const hasMorphTargets = rootNode
            .getChildMeshes()
            .some((mesh) => mesh.morphTargetManager !== null);

          if (hasMorphTargets) {
            rootNode.visibility = 0;
          }
          if (water.length && !mixed) this.addZoneOverlay(rootNode);
          // Reassign the skeleton to the merged mesh
          if (instanceSkeleton) {
            rootNode.skeleton = instanceSkeleton;
          }
          // Babylon already frustum-culls placed zone objects. A fixed null LOD
          // makes large zones visibly pop as the camera or a mesh's bounds cross
          // the cutoff, which is especially noticeable from the overview camera.
          const material = rootNode.material;
          let playTimer;
          rootNode.onDisposeObservable.addOnce(() => {
            clearTimeout(playTimer);
            instanceContainer.animationGroups.forEach((group) => group.dispose());
            instanceContainer.skeletons.forEach((skeleton) => skeleton.dispose());
            if (material instanceof MultiMaterial) {
              material.dispose();
            }
            releasePlacement();
          });
          livePlacements++;
          attached = true;
          if (!hasAnimations) {
            if (!options.editable) rootNode.freezeWorldMatrix();
            if (options.zoneLayers && !water.length && !instanceSkeleton && !hasMorphTargets &&
                !isWeatherBarrier(modelName) && !rootNode.getChildMeshes().length) {
              source = rootNode;
            }
          } else {
            playTimer = setTimeout(() => {
              if (isCancelled() || isSceneDisposed(targetScene)) {
                instanceContainer.animationGroups.forEach((ag) => ag.dispose?.());
                return;
              }
              instanceContainer.animationGroups.forEach((ag) => {
                ag.play(true);
              });
            }, 1000);
          }
          mergedMeshes.push(rootNode);
        }
      } catch (e) {
        if (attached) {
          mergedMesh.dispose();
        }
        console.warn(`Warning merging object ${modelName}`, e);
      } finally {
        // An empty or malformed asset can fail before the merged mesh takes
        // ownership of the cloned skeletons and animation groups.
        if (!attached) {
          const material = mergedMesh?.material;
          mergedMesh?.dispose();
          if (material instanceof MultiMaterial) {
            material.dispose();
          }
          instanceContainer?.dispose();
        }
      }
    }

    releasePlacement();
    if (isCancelled() || isSceneDisposed(targetScene)) {
      mergedMeshes.forEach((mesh) => mesh.dispose());
      return [];
    }
    return mergedMeshes;
  }

  async animateWaterEffects() {
    const scene = this.scene;
    // A large water plane can be split across many meshes. Load each set
    // of frames once and retain the imported texture as its first frame.
    const materials = new Set([...this.effectMeshes].map((mesh) => mesh.material));
    const animations = [];
    await Promise.all([...materials].map(async (material) => {
      const base = material?.albedoTexture;
      const { frames, animationDelay } = material?.metadata?.gltf?.extras ?? {};
      if (!base || !Array.isArray(frames) || !(animationDelay > 0)) return;
      const baseInternal = base.getInternalTexture?.() ?? base._texture;
      const textures = await loadTextureAnimationFrames(frames, base, async (name) => {
        const buffer = await getEQFile('textures', `${name}.png`).catch(() => null);
        if (!buffer || isSceneDisposed(scene)) return null;
        const texture = new Texture(`data:${name}.png`, scene, {
          buffer, mimeType: 'image/png', noMipmap: base.noMipMap,
          invertY: base.getInternalTexture()?._spireSageUploadInvertY ?? base.invertY,
          useSRGBBuffer: base._useSRGBBuffer, samplingMode: base.samplingMode,
        });
        texture.hasAlpha = base.hasAlpha;
        return texture;
      });
      if (isSceneDisposed(scene) || textures.length < 2) return;
      animations.push({
        animationDelay,
        base,
        baseInternal,
        index: 0,
        last : performance.now(),
        textures,
      });
    }));
    if (!animations.length || isSceneDisposed(scene)) return;
    // Share a single per-frame observer across all animated water materials and
    // swap the underlying internal texture to avoid PBR material dirtying.
    // Restore the original internal texture before scene disposal so frame 0's
    // GPU texture is properly released and animated frames are not double-disposed.
    scene.onDisposeObservable.addOnce(() => {
      for (const anim of animations) {
        if (anim.base && anim.base._texture && anim.baseInternal) {
          anim.base._texture = anim.baseInternal;
        }
      }
    });
    scene.onBeforeRenderObservable.add(() => {
      if (!scene.animationsEnabled || this.gc.settings.showWaterEffects === false) return;
      const now = performance.now();
      for (const anim of animations) {
        if (now - anim.last < anim.animationDelay) continue;
        anim.last = now;
        anim.index = (anim.index + 1) % anim.textures.length;
        const frame = anim.textures[anim.index];
        if (!anim.base || !anim.base._texture) continue;
        if (frame === anim.base) {
          if (anim.baseInternal && anim.base._texture !== anim.baseInternal) {
            anim.base._texture = anim.baseInternal;
          }
        } else {
          applyTextureAnimationFrame(anim.base, frame);
        }
      }
    });
  }

  async addTextureAnimations() {
    const targetScene = this.scene;
    if (!targetScene || isSceneDisposed(targetScene)) {
      return;
    }

    const animationTimerMap = new Map();
    const animationTexturesCache = new Map();
    const getAnimationFrameTexture = (baseTexture, frameName) => {
      const frameUrl = resolveTextureAnimationFrameUrl(baseTexture, frameName);
      if (!frameUrl) {
        return null;
      }

      const baseUrl = `${baseTexture.url ?? baseTexture.name ?? ''}`;
      if (frameUrl.toLowerCase() === baseUrl.toLowerCase()) {
        return baseTexture;
      }

      const cacheKey = [
        frameUrl.toLowerCase(),
        Number(Boolean(baseTexture.noMipMap)),
        Number(Boolean(baseTexture.invertY)),
        baseTexture.samplingMode,
      ].join('|');
      if (!animationTexturesCache.has(cacheKey)) {
        animationTexturesCache.set(
          cacheKey,
          new Texture(
            frameUrl,
            targetScene,
            baseTexture.noMipMap,
            baseTexture.invertY,
            baseTexture.samplingMode
          )
        );
      }
      return animationTexturesCache.get(cacheKey);
    };

    for (const material of targetScene.materials) {
      if (!material.metadata?.gltf?.extras?.animationDelay) {
        continue;
      }

      const textureAnimation = material.metadata.gltf.extras;
      const targetTexture = getMaterialBaseColorTexture(material);
      if (!targetTexture || !Array.isArray(textureAnimation.frames)) {
        continue;
      }

      const allTextures = textureAnimation.frames
        .map((frame) => getAnimationFrameTexture(targetTexture, frame))
        .filter(Boolean);
      if (allTextures.length < 2) {
        continue;
      }

      const delay = Number(textureAnimation.animationDelay);
      if (!Number.isFinite(delay) || delay <= 0) {
        continue;
      }

      const materials = animationTimerMap.get(delay) ?? [];
      materials.push({
        allTextures,
        currentFrame: 0,
        targetTexture,
      });
      animationTimerMap.set(delay, materials);
    }

    for (const [time, materials] of animationTimerMap.entries()) {
      const interval = setInterval(() => {
        if (isSceneDisposed(targetScene)) {
          clearInterval(interval);
          return;
        }
        if (!targetScene.animationsEnabled) {
          return;
        }

        for (const animation of materials) {
          animation.currentFrame =
            (animation.currentFrame + 1) % animation.allTextures.length;
          // Texture creation is asynchronous. A missing or still-loading frame
          // must leave the last valid frame intact rather than turning a large
          // terrain material black for one animation tick.
          applyTextureAnimationFrame(
            animation.targetTexture,
            animation.allTextures[animation.currentFrame]
          );
        }
      }, +time * 2);

      targetScene.onDisposeObservable.addOnce(() => clearInterval(interval));
    }
  }
}

export const zoneController = new ZoneController();
window.zone = zoneController;
