import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Color4 } from '@babylonjs/core/Maths/math.color';
import { Viewport } from '@babylonjs/core/Maths/math.viewport';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';

import { useSettingsContext } from '../../context/settings';
import { BabylonSpawn } from '../../viewer/models/BabylonSpawn';
import { renderFrame } from '../../viewer/helpers/renderFrame';
import { classicFaceModels } from '../../viewer/common/raceAppearancePolicies.json';
import { useMainContext } from '../main/context';
import { buildModelReviewInventory } from './model-review-data';
import {
  FIXED_MODEL_REVIEW_RESET_ID,
  removeFixedModelReviews,
} from './model-review-storage';
import {
  createModelLoadFailureDiagnostics,
  getAutomatedReviewSuggestion,
  getReviewBounds,
  getReviewMeshes,
  inspectModelReviewSpawn,
} from './model-review-validation';

import './model-review-workspace.scss';

const REVIEW_STORAGE_KEY = 'spire-sage-model-review-flags-v1';
const REVIEW_RESET_STORAGE_KEY = 'spire-sage-model-review-reset-v1';
const variantOptions = (maximum, current, extra = []) =>
  Array.from(new Set([
    ...Array.from({ length: maximum + 1 }, (_, index) => index),
    ...extra,
    current,
  ])).sort((a, b) => a - b);

const REVIEW_RESPONSE_OPTIONS = [
  { value: 'nothing-visible', label: 'Nothing visible', shortcut: '1' },
  { value: 'model-distorted', label: 'Model appears distorted', shortcut: '2' },
  { value: 'head-missing', label: 'Head is missing', shortcut: '3' },
  { value: 'improper-animation', label: 'Improper animation', shortcut: '4' },
  { value: 'no-animation', label: 'No animation', shortcut: '5' },
  { value: 't-pose', label: 'T-pose', shortcut: '6' },
  { value: 'head-mesh-upside-down', label: 'Head mesh upside down', shortcut: '7' },
  { value: 'other', label: 'Other (Type below)', shortcut: '8' },
];
const VIEW_OPTIONS = [
  { id: 'front', label: 'Front', shortcut: 'F' },
  { id: 'side', label: 'Side', shortcut: 'S' },
  { id: 'back', label: 'Rear', shortcut: 'R' },
];

const getInitialParams = () => {
  const params = new URLSearchParams(window.location.search);
  const requestedView = params.get('sageModelView');
  const legacyHeadView = requestedView === 'head';
  const validationModel = `${
    params.get('sageValidateModels') ??
    params.get('sageValidationModels') ??
    ''
  }`.split(',')[0].trim().toLowerCase();
  const number = (name, fallback = 0) => {
    const parsed = Number(params.get(name));
    return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : fallback;
  };
  return {
    model: `${params.get('sageModel') ?? validationModel}`.trim().toLowerCase(),
    face: number('sageModelFace'),
    texture: number('sageModelTexture'),
    helmTexture: number('sageModelHelm'),
    faceFocus: params.get('sageModelFaceFocus') === '1' || legacyHeadView,
    view: VIEW_OPTIONS.some((option) => option.id === requestedView)
      ? requestedView
      : 'front',
  };
};

const getSelectionKey = ({ model, face, texture, helmTexture }) =>
  [model, face, texture, helmTexture].join(':');

const readStoredReviews = () => {
  try {
    let value = JSON.parse(localStorage.getItem(REVIEW_STORAGE_KEY) ?? '{}');
    if (!value || typeof value !== 'object') return {};
    if (localStorage.getItem(REVIEW_RESET_STORAGE_KEY) !== FIXED_MODEL_REVIEW_RESET_ID) {
      value = removeFixedModelReviews(value);
      localStorage.setItem(REVIEW_STORAGE_KEY, JSON.stringify(value));
      localStorage.setItem(REVIEW_RESET_STORAGE_KEY, FIXED_MODEL_REVIEW_RESET_ID);
    }
    return Object.fromEntries(Object.entries(value).map(([model, review]) => {
      if (review?.status !== 'issue' || review?.response) return [model, review];
      const note = `${review?.note ?? ''}`.toLowerCase();
      const response = /nothing visible/.test(note)
        ? 'nothing-visible'
        : /head (?:is )?missing|missing (?:its |the )?head/.test(note)
          ? 'head-missing'
          : /malformed|distort/.test(note)
            ? 'model-distorted'
            : /animat/.test(note)
              ? 'improper-animation'
              : 'other';
      return [model, { ...review, response }];
    }));
  } catch (_error) {
    return {};
  }
};

const labelAnimation = (name) => `${name ?? ''}`.replace(/^Clone of /, '') || 'Pose';

const getAnimationFrame = (animationGroup) =>
  Number(animationGroup?.animatables?.[0]?.masterFrame ?? animationGroup?._animatables?.[0]?.masterFrame ?? animationGroup?.from ?? 0);

const isTypingTarget = (target) =>
  target instanceof HTMLInputElement ||
  target instanceof HTMLTextAreaElement ||
  target instanceof HTMLSelectElement ||
  target?.isContentEditable === true;

const StatusBadge = ({ label, pass, neutral = false }) => (
  <span className={`model-review-badge ${neutral ? 'is-neutral' : pass ? 'is-pass' : 'is-fail'}`}>
    <span aria-hidden="true" />
    {label}
  </span>
);

export const ModelReviewWorkspace = () => {
  const {
    gameController,
    loadGameController,
    setModelExporter,
    setZoneDialogOpen,
  } = useMainContext();
  const settings = useSettingsContext();
  const initial = useMemo(getInitialParams, []);
  const inventory = useMemo(buildModelReviewInventory, []);
  const initialIndex = Math.max(
    0,
    inventory.findIndex((entry) => entry.model === initial.model)
  );
  const canvasRef = useRef(null);
  const listRef = useRef(null);
  const runtimeRef = useRef(null);
  const previewRef = useRef(null);
  const loadTokenRef = useRef(0);
  const invalidateLoad = useCallback(() => ++loadTokenRef.current, []);
  const framingRef = useRef(null);
  const animationFramingRef = useRef(null);
  const headTrackingRef = useRef(null);
  const viewRef = useRef(initial.view);
  const faceFocusRef = useRef(initial.faceFocus);

  const [runtimeReady, setRuntimeReady] = useState(false);
  const [runtimeStage, setRuntimeStage] = useState('Preparing model renderer');
  const [runtimeError, setRuntimeError] = useState('');
  const [selectedModel, setSelectedModel] = useState(
    inventory[initialIndex]?.model ?? inventory[0]?.model ?? ''
  );
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [face, setFace] = useState(initial.face);
  const [texture, setTexture] = useState(initial.texture);
  const [helmTexture, setHelmTexture] = useState(initial.helmTexture);
  const [view, setView] = useState(initial.view);
  const [openPanel, setOpenPanel] = useState(null);
  const [faceFocus, setFaceFocus] = useState(initial.faceFocus);
  const [diagnostics, setDiagnostics] = useState(null);
  const [loadedSelectionKey, setLoadedSelectionKey] = useState('');
  const [diagnosticsByModel, setDiagnosticsByModel] = useState({});
  const [modelStage, setModelStage] = useState('Waiting for renderer');
  const [modelError, setModelError] = useState('');
  const [animationName, setAnimationName] = useState('');
  const [animationPlaying, setAnimationPlaying] = useState(false);
  const [animationFrame, setAnimationFrame] = useState(0);
  const [animationSafety, setAnimationSafety] = useState(null);
  const playbackRef = useRef(null);
  const [reviews, setReviews] = useState(readStoredReviews);
  const [reviewResponse, setReviewResponse] = useState(
    readStoredReviews()[inventory[initialIndex]?.model]?.response ?? ''
  );
  const [note, setNote] = useState(
    readStoredReviews()[inventory[initialIndex]?.model]?.note ?? ''
  );

  const selectedEntry = useMemo(
    () => inventory.find((entry) => entry.model === selectedModel) ?? inventory[0],
    [inventory, selectedModel]
  );
  const selectedVariant = selectedEntry?.variants?.[0] ?? null;
  const selectionKey = getSelectionKey({
    model: selectedEntry?.model ?? selectedModel,
    face,
    texture,
    helmTexture,
  });
  const selectedReview = reviews[selectedModel] ?? null;
  const maxTexture = Math.max(
    Number(selectedEntry?.appearance?.minTexture ?? 0),
    Number(selectedEntry?.appearance?.maxTexture ?? 0)
  );
  const maxHelmTexture = Math.max(
    Number(selectedEntry?.appearance?.minHelmTexture ?? 0),
    Number(selectedEntry?.appearance?.maxHelmTexture ?? 0)
  );
  const classicPlayer = classicFaceModels.includes(selectedModel);
  const faces = variantOptions(classicPlayer ? 7 : 0, face);
  // The catalog describes observed NPCs. Their archive can supply more
  // appearances, including non-contiguous skin numbers.
  const skins = diagnosticsByModel[selectedModel]?.eqgSkins;
  const bodies = skins?.length
    ? variantOptions(0, texture, skins)
    : variantOptions(maxTexture, texture, classicPlayer ? [10, 11, 12, 13, 14, 15, 16] : []);
  const helmParts = diagnosticsByModel[selectedModel]?.eqgHelms;
  const helms = helmParts?.length
    ? variantOptions(0, helmTexture, helmParts)
    : variantOptions(maxHelmTexture, helmTexture);

  const filteredInventory = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return inventory.filter((entry) => {
      const matchesQuery = !normalizedQuery ||
        entry.model.includes(normalizedQuery) ||
        entry.variants.some((variant) =>
          `${variant.raceName ?? ''}`.toLowerCase().includes(normalizedQuery)
        );
      if (!matchesQuery) return false;
      if (filter === 'issues') {
        return reviews[entry.model]?.status === 'issue' ||
          diagnosticsByModel[entry.model]?.pass === false;
      }
      if (filter === 'unreviewed') {
        return !reviews[entry.model]?.status;
      }
      return true;
    });
  }, [diagnosticsByModel, filter, inventory, query, reviews]);

  useEffect(() => {
    const index = filteredInventory.findIndex(
      (entry) => entry.model === selectedModel
    );
    if (index < 0 || !listRef.current) return undefined;
    const timer = window.setTimeout(() => {
      const list = listRef.current;
      if (!list) return;
      const rowHeight =
        list.firstElementChild?.getBoundingClientRect?.().height || 42;
      list.scrollTop = Math.max(
        0,
        index * rowHeight - (list.clientHeight - rowHeight) / 2
      );
    }, 100);
    return () => window.clearTimeout(timer);
  }, [filteredInventory, selectedModel]);

  const frameModel = useCallback((
    nextView = 'front',
    focusOnFace = faceFocusRef.current
  ) => {
    const preview = previewRef.current?.preview;
    const runtime = runtimeRef.current;
    const camera = runtime?.camera;
    const canvas = canvasRef.current;
    if (!preview?.rootNode || !camera || !canvas) {
      return;
    }
    const poseBounds = getReviewBounds(preview.rootNode);
    if (!poseBounds) {
      return;
    }
    let wholeBounds = poseBounds;
    const animationFraming = animationFramingRef.current;
    if (animationFraming?.bounds) {
      const currentRootPosition = preview.rootNode.getAbsolutePosition?.() ??
        preview.rootNode.position;
      const offset = {
        x: Number(currentRootPosition?.x ?? 0),
        y: Number(currentRootPosition?.y ?? 0),
        z: Number(currentRootPosition?.z ?? 0),
      };
      wholeBounds = {
        minimum: {
          x: animationFraming.bounds.minimum.x + offset.x,
          y: animationFraming.bounds.minimum.y + offset.y,
          z: animationFraming.bounds.minimum.z + offset.z,
        },
        maximum: {
          x: animationFraming.bounds.maximum.x + offset.x,
          y: animationFraming.bounds.maximum.y + offset.y,
          z: animationFraming.bounds.maximum.z + offset.z,
        },
        width : animationFraming.bounds.width,
        height: animationFraming.bounds.height,
        depth : animationFraming.bounds.depth,
      };
    }
    const headBounds = focusOnFace
      ? getReviewBounds(preview.rootNode, { headOnly: true })
      : null;
    // Props without a head should stay in frame when stepping through models
    // with face focus enabled.
    const bounds = headBounds ?? wholeBounds;
    const target = new Vector3(
      (bounds.minimum.x + bounds.maximum.x) / 2,
      (bounds.minimum.y + bounds.maximum.y) / 2,
      (bounds.minimum.z + bounds.maximum.z) / 2
    );
    const anchor = headBounds?.anchor;
    headTrackingRef.current = anchor ? {
      anchor,
      local: Vector3.TransformCoordinates(target, anchor.computeWorldMatrix(true).clone().invert()),
      previous: target.clone(),
    } : null;

    const canvasRect = canvas.getBoundingClientRect();
    const toolbarRect = document.querySelector('.model-review-toolbar')?.getBoundingClientRect();
    const panel = document.querySelector('.model-review-workspace aside.is-open');
    const panelRect = panel?.getBoundingClientRect();
    const bottomSheet = panelRect && panelRect.width >= canvasRect.width - 1;
    const clamp = (value, minimum, maximum) =>
      Math.min(maximum, Math.max(minimum, value));
    const stageLeft = clamp(
      Math.max(
        toolbarRect?.left ?? canvasRect.left,
        !bottomSheet && panel?.classList.contains('model-review-rail') ? panelRect.right : canvasRect.left
      ) - canvasRect.left,
      0,
      canvasRect.width
    );
    const stageRight = clamp(
      Math.min(
        toolbarRect?.right ?? canvasRect.right,
        !bottomSheet && panel?.classList.contains('model-review-inspector') ? panelRect.left : canvasRect.right
      ) - canvasRect.left,
      stageLeft + 1,
      canvasRect.width
    );
    const stageTop = clamp(
      (toolbarRect?.bottom ?? canvasRect.top) - canvasRect.top,
      0,
      canvasRect.height - 1
    );
    const stageWidth = Math.max(1, stageRight - stageLeft);
    const stageBottom = bottomSheet ? panelRect.top - canvasRect.top : canvasRect.height;
    const stageHeight = Math.max(1, stageBottom - stageTop);
    const normalizedViewport = {
      x     : stageLeft / canvasRect.width,
      // WebGL's viewport origin is at the bottom left.
      y     : (canvasRect.height - stageBottom) / canvasRect.height,
      width : stageWidth / canvasRect.width,
      height: stageHeight / canvasRect.height,
    };
    camera.viewport = new Viewport(
      normalizedViewport.x,
      normalizedViewport.y,
      normalizedViewport.width,
      normalizedViewport.height
    );

    const aspectRatio = stageWidth / stageHeight;
    const verticalFov = Number(camera.fov) || 0.8;
    const horizontalFov = 2 * Math.atan(
      Math.tan(verticalFov / 2) * aspectRatio
    );
    const horizontalSize = nextView === 'side' ? bounds.width : bounds.depth;
    const depth = nextView === 'side' ? bounds.depth : bounds.width;
    // Ground decals disappear edge-on. Keep the selected azimuth and fit
    // the projected extents of the tilted box, including its near edge.
    const pitch = !headBounds && bounds.height < Math.min(bounds.width, bounds.depth) * 0.05
      ? Math.PI / 3 : 0;
    const viewHeight = bounds.height * Math.cos(pitch) + depth * Math.sin(pitch);
    const viewDepth = depth * Math.cos(pitch) + bounds.height * Math.sin(pitch);
    const padding = focusOnFace ? 1.2 : 1.12;
    const distance = Math.max(
      0.02,
      viewDepth / 2 + Math.max(
        (viewHeight * padding / 2) / Math.tan(verticalFov / 2),
        (horizontalSize * padding / 2) / Math.tan(horizontalFov / 2)
      )
    );
    const offset = distance * Math.cos(pitch);
    const eyeY = target.y + distance * Math.sin(pitch);
    const positions = {
      front: new Vector3(target.x - offset, eyeY, target.z),
      side : new Vector3(target.x, eyeY, target.z - offset),
      back : new Vector3(target.x + offset, eyeY, target.z),
    };
    // ArcRotateCamera derives its angles and radius from the current target.
    // Set that target first so switching models cannot inherit the prior model's
    // target and end up offset or clipped.
    // Small heads can be closer than the zone camera's one-unit near plane.
    camera.minZ = clamp((distance - viewDepth / 2) * 0.1, 0.0005, 0.1);
    camera.wheelDeltaPercentage = 0.1;
    camera.setTarget(target);
    camera.setPosition?.(positions[nextView] ?? positions.front);
    if (!camera.setPosition) {
      camera.position.copyFrom(positions[nextView] ?? positions.front);
    }
    framingRef.current = {
      distance,
      stage: {
        left  : stageLeft,
        top   : stageTop,
        width : stageWidth,
        height: stageHeight,
      },
      target: { x: target.x, y: target.y, z: target.z },
      viewport: normalizedViewport,
      view: nextView,
      faceFocus: focusOnFace,
      usesAnimationEnvelope: !!animationFraming?.bounds,
    };
    if (window.__spireSageModelReview) {
      window.__spireSageModelReview.framing = framingRef.current;
    }
    renderFrame(runtime.scene);
  }, []);

  const reframe = useCallback(() => {
    frameModel(viewRef.current, faceFocusRef.current);
    return framingRef.current;
  }, [frameModel]);

  const getSelectedAnimation = useCallback(() =>
    previewRef.current?.preview?.animationGroups?.find(
      (group) => group.name === animationName
    ) ?? null,
  [animationName]);

  const startAnimation = useCallback((name, { play = true, frame } = {}) => {
    const preview = previewRef.current?.preview;
    if (!preview) return;
    const group = preview.animationGroups.find((candidate) => candidate.name === name);
    preview.animationGroups.forEach((candidate) => candidate.stop?.());
    setAnimationName(group?.name ?? '');
    if (!group) {
      animationFramingRef.current = null;
      setAnimationFrame(0);
      setAnimationPlaying(false);
      setAnimationSafety(null);
      return;
    }
    const isPose = preview.isPoseAnimation?.(group) === true;
    const safety = isPose ? { pass: true, pose: true } : preview.validateAnimationBounds?.(group);
    setAnimationSafety(safety ?? { pass: true });
    if (safety?.pass === false) {
      animationFramingRef.current = null;
      setAnimationPlaying(false);
      return;
    }
    animationFramingRef.current = safety?.framingBounds
      ? { bounds: safety.framingBounds }
      : null;
    const from = Number(group.from ?? 0);
    const position = isPose ? from : Math.max(from, Math.min(frame ?? from, Number(group.to ?? from)));
    if (isPose && preview.nativePoseOnly) {
      preview.applyNeutralSkeletonPose?.();
    } else {
      // The first render can precede Babylon's first animation tick. Flying
      // rigs such as DRI can start several body lengths from the origin.
      preview.applyAnimationGroupFrame(group, position);
      group.play?.(!isPose);
      if (!play || isPose) group.pause?.();
      if (!play || isPose || frame !== undefined) group.goToFrame?.(position);
    }
    preview.synchronizeSkeletonPose?.();
    preview.normalizeAnimatedGroundPose?.();
    setAnimationFrame(getAnimationFrame(group));
    setAnimationPlaying(play && !isPose);
    renderFrame(runtimeRef.current?.scene);
  }, []);

  const togglePlayback = useCallback(() => {
    const group = getSelectedAnimation();
    if (!group || animationSafety?.pass === false || group.to <= group.from) return;
    if (animationPlaying) {
      group.pause();
      setAnimationFrame(getAnimationFrame(group));
    } else {
      group.play(true);
    }
    setAnimationPlaying(!animationPlaying);
  }, [animationPlaying, animationSafety?.pass, getSelectedAnimation]);

  const selectModel = useCallback((model) => {
    const entry = inventory.find((candidate) => candidate.model === model);
    setOpenPanel(null);
    setSelectedModel(model);
    setFace(0);
    setTexture(Math.max(0, Number(entry?.appearance?.minTexture ?? 0)));
    setHelmTexture(Math.max(0, Number(entry?.appearance?.minHelmTexture ?? 0)));
  }, [inventory]);

  const runQaStep = useCallback((command = {}) => {
    const requestedModel = `${command.model ?? ''}`.trim().toLowerCase();
    if (
      requestedModel &&
      !inventory.some((entry) => entry.model === requestedModel)
    ) {
      return false;
    }
    if (requestedModel) {
      selectModel(requestedModel);
    }
    if (VIEW_OPTIONS.some((option) => option.id === command.view)) {
      setView(command.view);
    }
    if (typeof command.faceFocus === 'boolean') {
      setFaceFocus(command.faceFocus);
    }
    const applyVariant = (value, setter) => {
      const parsed = Number(value);
      if (Number.isFinite(parsed) && parsed >= 0) {
        setter(Math.trunc(parsed));
      }
    };
    applyVariant(command.face, setFace);
    applyVariant(command.texture, setTexture);
    applyVariant(command.helmTexture, setHelmTexture);
    return true;
  }, [inventory, selectModel]);

  const selectedIndex = filteredInventory.findIndex((entry) => entry.model === selectedModel);
  const canNavigate = filteredInventory.length > (selectedIndex < 0 ? 0 : 1);
  const chooseRelativeModel = useCallback((offset) => {
    if (!canNavigate) return;
    const nextIndex = selectedIndex < 0
      ? (offset > 0 ? 0 : filteredInventory.length - 1)
      : (selectedIndex + offset + filteredInventory.length) % filteredInventory.length;
    selectModel(filteredInventory[nextIndex].model);
  }, [canNavigate, filteredInventory, selectModel, selectedIndex]);

  const closeWorkspace = useCallback(() => {
    const url = new URL(window.location.href);
    for (const key of [
      'sageModelReview',
      'sageModel',
      'sageModelFace',
      'sageModelTexture',
      'sageModelHelm',
      'sageModelView',
      'sageModelFaceFocus',
    ]) {
      url.searchParams.delete(key);
    }
    window.history.replaceState(null, '', url.toString());
    window.__spireSageModelReview = null;
    setModelExporter(false);
    setZoneDialogOpen(true);
  }, [setModelExporter, setZoneDialogOpen]);

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  useEffect(() => {
    faceFocusRef.current = faceFocus;
  }, [faceFocus]);

  useEffect(() => {
    let current = true;
    let modelController = null;
    let previousGlowLayer = null;
    let owner = null;
    let ownedCanvas = null;
    let resizeHandler = null;
    const settingsSnapshot = { ...settings };

    (async () => {
      try {
        setRuntimeReady(false);
        setRuntimeError('');
        setRuntimeStage('Loading Game Editor');
        const controller = gameController ?? await loadGameController();
        const [{ default: bjs }, modelControllerModule] = await Promise.all([
          import('@bjs'),
          import('../../viewer/controllers/ModelController'),
        ]);
        await bjs.prepareZoneViewer((stage) => current && setRuntimeStage(stage));
        if (!current || !canvasRef.current) return;

        modelController = modelControllerModule.modelController;
        controller.ModelController = modelController;
        modelController.setGameController(controller);
        controller.settings = settingsSnapshot;
        setRuntimeStage('Starting neutral model scene');
        owner = controller;
        ownedCanvas = canvasRef.current;
        try {
          await controller.loadEngine(ownedCanvas, settingsSnapshot.webgpu);
        } catch (error) {
          if (!current) return;
          if (!settingsSnapshot.webgpu) throw error;
          controller.openAlert?.('WebGPU unavailable. Switching to WebGL.', 'warning');
          settingsSnapshot.setOption('webgpu', false);
          return;
        }
        if (!current) {
          return;
        }
        await modelController.initializeModelExporter();
        if (!current) return;

        modelController.swapBackground('none');
        if (modelController.glowLayer) {
          modelController.glowLayer.isEnabled = false;
          modelController.glowLayer.intensity = 0;
        }
        controller.CameraController.rotate(false);
        // Arrow keys select models even after a drag focuses the canvas.
        const cameraInputs = controller.CameraController.camera.inputs;
        if (cameraInputs.attached.keyboard) {
          cameraInputs.remove(cameraInputs.attached.keyboard);
        }
        const scene = modelController.scene;
        // This scene contains one actor. Its skinned parts can move well
        // beyond their bind-pose boxes, especially when tracking the face.
        // Let the GPU clip them so eyes and details don't drop out mid-clip.
        scene.skipFrustumClipping = true;
        scene.environmentTexture?.dispose?.();
        scene.environmentTexture = null;
        scene.environmentIntensity = 0;
        // Keep the outlines of black cloth and translucent effects visible.
        scene.clearColor = new Color4(0.135, 0.165, 0.195, 1);
        const fillLight = new HemisphericLight(
          'model-review-fill',
          new Vector3(0, 1, 0),
          scene
        );
        fillLight.diffuse = new Color3(1, 1, 1);
        fillLight.groundColor = new Color3(0.25, 0.23, 0.2);
        // Match the embedded zone viewer so appearance evidence is not
        // skewed by the retired exporter's HDR environment or glow layer.
        fillLight.intensity = 0.85;
        previousGlowLayer = controller.ZoneController.glowLayer;
        controller.ZoneController.glowLayer = modelController.glowLayer;
        controller.SpawnController.setupSpawnController();
        resizeHandler = () => {
          controller.resize();
          window.requestAnimationFrame(() => frameModel(
            viewRef.current,
            faceFocusRef.current
          ));
        };
        window.addEventListener('resize', resizeHandler);
        runtimeRef.current = {
          camera: controller.CameraController.camera,
          controller,
          fillLight,
          modelController,
          scene,
        };
        setRuntimeStage('Model renderer ready');
        setRuntimeReady(true);
      } catch (error) {
        if (!current) return;
        console.error('[SageModelReview] failed to initialize', error);
        setRuntimeError(error?.message ?? String(error));
        setRuntimeStage('Model renderer failed');
      }
    })();

    return () => {
      current = false;
      invalidateLoad();
      previewRef.current?.preview?.dispose?.();
      previewRef.current?.root?.dispose?.();
      previewRef.current = null;
      headTrackingRef.current = null;
      if (resizeHandler) window.removeEventListener('resize', resizeHandler);
      const controller = runtimeRef.current?.controller ?? gameController;
      if (controller?.ZoneController) {
        controller.ZoneController.glowLayer = previousGlowLayer;
      }
      runtimeRef.current?.fillLight?.dispose?.();
      if (ownedCanvas && owner?.canvas === ownedCanvas) {
        owner.dispose();
      }
      runtimeRef.current = null;
    };
  // Only switching the graphics API requires a new canvas and runtime.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameModel, invalidateLoad, settings.webgpu]);

  useEffect(() => {
    if (!runtimeReady || !selectedEntry || !runtimeRef.current) return;
    const loadToken = ++loadTokenRef.current;
    const loadSelectionKey = selectionKey;
    let createdPreview = null;
    let createdRoot = null;

    (async () => {
      setModelStage(`Loading ${selectedEntry.model.toUpperCase()}`);
      setModelError('');
      setDiagnostics(null);
      setLoadedSelectionKey('');
      framingRef.current = null;
      setAnimationName('');
      setAnimationSafety(null);
      setAnimationFrame(0);
      animationFramingRef.current = null;
      setAnimationPlaying(false);
      previewRef.current?.preview?.dispose?.();
      previewRef.current?.root?.dispose?.();
      previewRef.current = null;
      headTrackingRef.current = null;

      const { controller, scene } = runtimeRef.current;
      createdRoot = new TransformNode(
        `model-review-${selectedEntry.model}-root`,
        scene
      );
      createdPreview = new BabylonSpawn(
        {
          id: -910000,
          __spireSpawnId: -910000,
          name: `${selectedVariant?.raceName ?? selectedEntry.model} Model Review`,
          race: selectedVariant?.raceId ?? 0,
          gender: selectedVariant?.genderIndex ?? 0,
          face,
          texture,
          helmtexture: helmTexture,
          size: 6,
          x: 0,
          y: 0,
          z: 0,
          heading: 0,
          grid: [],
        },
        selectedEntry.model,
        createdRoot,
        controller.SpawnController.sphereMat
      );

      const initialized = await createdPreview.initializeSpawn({
        deferAnimation: true,
        deferNameplate: true,
      });
      if (!initialized) {
        throw new Error('No renderable model asset was found');
      }

      if (loadToken !== loadTokenRef.current) {
        createdPreview.dispose();
        createdRoot.dispose();
        return;
      }

      createdPreview.disposeNameplate?.();
      // Only light reflections supplied by the active actor. Previous
      // selections can still have material templates in the scene cache.
      scene.environmentIntensity = createdPreview.getMaterialBindings(createdPreview.rootNode)
        .some(({ material }) => material.reflectionTexture) ? 1 : 0;
      previewRef.current = { preview: createdPreview, root: createdRoot };
      if (createdPreview.nativePoseOnly) {
        createdPreview.applyNeutralSkeletonPose?.();
      }
      let nextDiagnostics = inspectModelReviewSpawn(createdPreview);
      for (
        let attempt = 0;
        attempt < 20 && nextDiagnostics.appearance.pendingTextureCount > 0;
        attempt++
      ) {
        renderFrame(scene);
        await new Promise((resolve) => window.setTimeout(resolve, 75));
        if (loadToken !== loadTokenRef.current) {
          createdPreview.dispose();
          createdRoot.dispose();
          return;
        }
        nextDiagnostics = inspectModelReviewSpawn(createdPreview);
      }
      setDiagnostics(nextDiagnostics);
      setDiagnosticsByModel((current) => ({
        ...current,
        [selectedEntry.model]: nextDiagnostics,
      }));
      const preferred = createdPreview.getPreferredVisualAnimationGroup?.();
      const pose = createdPreview.animationGroups.find((group) =>
        createdPreview.isPoseAnimation?.(group)
      );
      const saved = playbackRef.current;
      const previousClip = saved?.model === selectedEntry.model &&
        createdPreview.animationGroups.find(group => group.name === saved.name);
      const nextAnimation = createdPreview.staticProp ? null :
        previousClip || preferred || pose || createdPreview.animationGroups[0] || null;
      // Validate this exact rig before publishing readiness, including when
      // two consecutive selections have the same clip name.
      startAnimation(nextAnimation?.name ?? '', previousClip ? saved : undefined);
      await new Promise(requestAnimationFrame);
      if (loadToken !== loadTokenRef.current) return;
      frameModel(viewRef.current, faceFocusRef.current);

      // A decoded texture can precede its compiled shader by several frames.
      // The scene also contains disabled templates from earlier selections.
      const meshes = getReviewMeshes(createdPreview.rootNode);
      const deadline = performance.now() + 15000;
      while (meshes.some((mesh) => !mesh.isReady(true))) {
        if (performance.now() >= deadline) {
          throw new Error('Model materials did not finish loading');
        }
        await new Promise(requestAnimationFrame);
        if (loadToken !== loadTokenRef.current) return;
      }
      renderFrame(scene);
      setModelStage(
        `${selectedEntry.model.toUpperCase()} ready · ${createdPreview.resolvedModelAsset ?? createdPreview.loadedModelVariation ?? selectedEntry.model}`
      );
      setLoadedSelectionKey(loadSelectionKey);
    })().catch((error) => {
      if (loadToken !== loadTokenRef.current) return;
      console.error('[SageModelReview] failed to load model', error);
      if (previewRef.current?.preview === createdPreview) previewRef.current = null;
      createdPreview?.dispose?.();
      createdRoot?.dispose?.();
      setModelError(error?.message ?? String(error));
      setModelStage(`${selectedEntry.model.toUpperCase()} failed`);
      const failureDiagnostics = createModelLoadFailureDiagnostics(error);
      setDiagnostics(failureDiagnostics);
      setLoadedSelectionKey(loadSelectionKey);
      setDiagnosticsByModel((current) => ({
        ...current,
        [selectedEntry.model]: failureDiagnostics,
      }));
    });

    return () => {
      if (previewRef.current?.preview === createdPreview) return;
      createdPreview?.dispose?.();
      createdRoot?.dispose?.();
    };
  }, [face, frameModel, helmTexture, runtimeReady, selectedEntry, selectedVariant, selectionKey, startAnimation, texture]);

  useEffect(() => {
    if (!animationName || !previewRef.current?.preview) return undefined;
    const frameTimer = window.setTimeout(
      () => frameModel(view, faceFocus),
      250
    );
    return () => window.clearTimeout(frameTimer);
  }, [animationName, faceFocus, frameModel, view]);

  useEffect(() => {
    frameModel(view, faceFocus);
  }, [faceFocus, frameModel, openPanel, view]);

  useEffect(() => {
    if (!runtimeReady || !faceFocus) return undefined;
    const { camera, scene } = runtimeRef.current;
    const world = Vector3.Zero();
    // Follow the face as the animal moves. Moving only the orbit target by
    // the joint displacement preserves the user's drag, zoom and pan.
    const observer = scene.onBeforeRenderObservable.add(() => {
      const tracking = headTrackingRef.current;
      if (!tracking || tracking.anchor.isDisposed()) return;
      const { anchor, local, previous } = tracking;
      Vector3.TransformCoordinatesToRef(local, anchor.computeWorldMatrix(true), world);
      if (!Number.isFinite(world.x + world.y + world.z)) return;
      camera.target.addInPlace(world.subtract(previous));
      previous.copyFrom(world);
    });
    return () => scene.onBeforeRenderObservable.remove(observer);
  }, [faceFocus, runtimeReady]);

  useEffect(() => {
    const storedReview = reviews[selectedModel];
    setReviewResponse(storedReview?.response ?? '');
    setNote(storedReview?.note ?? '');
  }, [reviews, selectedModel]);

  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set('sageModelReview', '1');
    url.searchParams.set('sageModel', selectedModel);
    url.searchParams.set('sageModelFace', String(face));
    url.searchParams.set('sageModelTexture', String(texture));
    url.searchParams.set('sageModelHelm', String(helmTexture));
    url.searchParams.set('sageModelView', view);
    url.searchParams.set('sageModelFaceFocus', faceFocus ? '1' : '0');
    window.history.replaceState(null, '', url.toString());
  }, [face, faceFocus, helmTexture, selectedModel, texture, view]);

  const qaDiagnostics = useMemo(
    () => diagnostics ?? (
      runtimeError
        ? createModelLoadFailureDiagnostics(new Error(runtimeError))
        : null
    ),
    [diagnostics, runtimeError]
  );
  const automatedReviewSuggestion = useMemo(
    () => getAutomatedReviewSuggestion(qaDiagnostics, animationSafety),
    [animationSafety, qaDiagnostics]
  );

  useEffect(() => {
    const ready = !!runtimeError || (
      runtimeReady &&
      !!qaDiagnostics &&
      loadedSelectionKey === selectionKey
    );
    const state = {
      qaApiVersion: 2,
      ready,
      model: selectedModel,
      diagnostics: qaDiagnostics,
      animationSafety,
      automatedReviewSuggestion,
      framing: framingRef.current,
      stage: modelStage,
      view,
      faceFocus,
      selection: {
        face,
        texture,
        helmTexture,
      },
    };
    window.__spireSageModelReview = {
      ...state,
      reframe,
      runQaStep,
    };
    window.dispatchEvent(new CustomEvent('spire-sage-model-review-state', {
      detail: state,
    }));
  }, [
    automatedReviewSuggestion,
    qaDiagnostics,
    animationSafety,
    face,
    faceFocus,
    helmTexture,
    loadedSelectionKey,
    modelError,
    modelStage,
    reframe,
    runQaStep,
    runtimeReady,
    runtimeError,
    selectedModel,
    selectionKey,
    texture,
    view,
  ]);

  useEffect(() => {
    if (!animationPlaying) return undefined;
    const timer = window.setInterval(() => {
      setAnimationFrame(getAnimationFrame(getSelectedAnimation()));
    }, 100);
    return () => window.clearInterval(timer);
  }, [animationPlaying, getSelectedAnimation]);

  const selectionReady = loadedSelectionKey === selectionKey && !!qaDiagnostics;
  // Keep the last displayed pose through intermediate loads when the user
  // compares several appearances in quick succession.
  useEffect(() => {
    if (selectionReady && animationName && animationSafety?.pass !== false) {
      playbackRef.current = {
        model: selectedModel, name: animationName, play: animationPlaying, frame: animationFrame,
      };
    }
  }, [selectionReady, selectedModel, animationName, animationPlaying, animationFrame, animationSafety?.pass]);
  const canSaveIssueReview = selectionReady && !!reviewResponse &&
    (reviewResponse !== 'other' || !!note.trim());

  const saveReview = useCallback((status) => {
    if (!selectionReady || (status === 'pass' && (modelError || runtimeError))) return;
    if (status === 'issue' && !canSaveIssueReview) return;
    const savedResponse = status === 'issue' ? reviewResponse : '';
    const next = {
      ...reviews,
      [selectedModel]: {
        status,
        response: savedResponse,
        note: note.trim(),
        qa: {
          pass: qaDiagnostics?.pass === true && animationSafety?.pass !== false,
          suggestedResponse: automatedReviewSuggestion?.response ?? null,
          reasons: automatedReviewSuggestion?.reasons ?? [],
        },
        updatedAt: new Date().toISOString(),
        face,
        texture,
        helmTexture,
      },
    };
    setReviews(next);
    localStorage.setItem(REVIEW_STORAGE_KEY, JSON.stringify(next));
    if (status === 'pass') setReviewResponse('');
    chooseRelativeModel(1);
  }, [
    canSaveIssueReview,
    selectionReady,
    modelError,
    runtimeError,
    chooseRelativeModel,
    face,
    helmTexture,
    note,
    qaDiagnostics,
    animationSafety,
    automatedReviewSuggestion,
    reviewResponse,
    reviews,
    selectedModel,
    texture,
  ]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === 'Escape') {
        setOpenPanel(null);
        return;
      }
      const isReviewResponseSelect = event.target instanceof HTMLSelectElement &&
        event.target.getAttribute('aria-label') === 'Review response';
      if (isTypingTarget(event.target) && !(event.key === 'Enter' && isReviewResponseSelect)) return;
      if (
        (event.key === 'Enter' || event.key === ' ') &&
        (event.target instanceof HTMLButtonElement || event.target instanceof HTMLAnchorElement)
      ) return;
      const pressedKey = event.key.toUpperCase();
      const response = REVIEW_RESPONSE_OPTIONS.find(
        (option) => option.shortcut === event.key
      );
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        chooseRelativeModel(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        chooseRelativeModel(1);
      } else if (response) {
        event.preventDefault();
        setReviewResponse(response.value);
      } else if (event.key === 'Enter') {
        if (!canSaveIssueReview) return;
        event.preventDefault();
        saveReview('issue');
      } else if (event.key === ' ') {
        event.preventDefault();
        togglePlayback();
      } else if (pressedKey === 'C') {
        setFaceFocus((current) => !current);
      } else {
        const cameraView = VIEW_OPTIONS.find(
          (option) => option.shortcut === pressedKey
        );
        if (cameraView) setView(cameraView.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    canSaveIssueReview,
    chooseRelativeModel,
    saveReview,
    togglePlayback,
  ]);

  const copyReviewLink = async () => {
    await navigator.clipboard?.writeText?.(window.location.href);
  };

  const staticProp = previewRef.current?.preview?.staticProp;
  const animations = staticProp ? [] : previewRef.current?.preview?.animationGroups ?? [];
  const selectedAnimation = animations.find((group) => group.name === animationName);
  const animationFrom = Number(selectedAnimation?.from ?? 0);
  const animationTo = Math.max(animationFrom, Number(selectedAnimation?.to ?? animationFrom));
  const animationEvidencePass = diagnostics?.animationPass === true &&
    animationSafety?.pass !== false;
  const automatedResponseLabel = REVIEW_RESPONSE_OPTIONS.find(
    (option) => option.value === automatedReviewSuggestion?.response
  )?.label;

  return (
    <main className="model-review-workspace" aria-label="Game Editor Model Review">
      <canvas key={settings.webgpu ? 'gpu' : 'gl'} id="modelReviewCanvas" ref={canvasRef}
        aria-label="Model preview canvas" />

      <aside className={`model-review-rail${openPanel === 'models' ? ' is-open' : ''}`} aria-label="Model inventory">
        <div className="model-review-brand">
          <button className="model-review-icon-button" onClick={closeWorkspace} aria-label="Back to map">
            ←
          </button>
          <strong>Model Review</strong>
        </div>
        <label className="model-review-search">
          <span className="sr-only">Search models</span>
          <input
            aria-label="Search models"
            placeholder="Search code or race…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="model-review-filter" role="group" aria-label="Model filter">
          {[
            ['all', 'All'],
            ['issues', 'Issues'],
            ['unreviewed', 'Unreviewed'],
          ].map(([value, label]) => (
            <button
              key={value}
              className={filter === value ? 'is-active' : ''}
              onClick={() => setFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="model-review-count">
          <span>{filteredInventory.length} {filteredInventory.length === 1 ? 'model' : 'models'}</span>
          <span>{Object.keys(reviews).length} reviewed</span>
        </div>
        <div className="model-review-list" ref={listRef}>
          {filteredInventory.map((entry) => {
            const stored = reviews[entry.model]?.status;
            const runtimeResult = diagnosticsByModel[entry.model];
            const state = stored === 'issue' || runtimeResult?.pass === false
              ? 'issue'
              : stored === 'pass'
                ? 'pass'
                : 'unknown';
            return (
              <button
                key={entry.model}
                data-review-model={entry.model}
                className={entry.model === selectedModel ? 'is-selected' : ''}
                onClick={() => entry.model === selectedModel ? setOpenPanel(null) : selectModel(entry.model)}
                aria-current={entry.model === selectedModel ? 'true' : undefined}
              >
                <span className={`model-review-dot is-${state}`} aria-hidden="true" />
                <span className="model-review-code">{entry.model.toUpperCase()}</span>
                <span className="model-review-race">
                  {entry.variants.map((variant) => variant.raceName).filter((value, index, values) => values.indexOf(value) === index).slice(0, 2).join(' / ')}
                </span>
              </button>
            );
          })}
        </div>
      </aside>

      <header className="model-review-toolbar">
        <button
          className="model-review-panel-toggle"
          aria-expanded={openPanel === 'models'}
          onClick={() => setOpenPanel(openPanel === 'models' ? null : 'models')}
        >Models</button>
        <div className="model-review-navigation">
          <button disabled={!canNavigate} onClick={() => chooseRelativeModel(-1)} aria-label="Previous model">‹</button>
          <div>
            <strong>{selectedEntry?.model?.toUpperCase()}</strong>
            <span>
              {selectedVariant?.raceName ?? 'Unknown race'}
              {selectedIndex >= 0 && ` · ${selectedIndex + 1} / ${filteredInventory.length}`}
            </span>
          </div>
          <button disabled={!canNavigate} onClick={() => chooseRelativeModel(1)} aria-label="Next model">›</button>
        </div>
        <button
          className="model-review-panel-toggle"
          aria-expanded={openPanel === 'review'}
          onClick={() => setOpenPanel(openPanel === 'review' ? null : 'review')}
        >Review</button>
        <div className="model-review-views" role="group" aria-label="Camera view">
          {VIEW_OPTIONS.map((option) => (
            <button
              key={option.id}
              className={view === option.id ? 'is-active' : ''}
              aria-pressed={view === option.id}
              aria-keyshortcuts={option.shortcut}
              onClick={() => setView(option.id)}
              title={`${option.label} view (${option.shortcut})`}
            >
              {option.label}
              <kbd aria-hidden="true">{option.shortcut}</kbd>
            </button>
          ))}
          <button
            className={faceFocus ? 'is-active' : ''}
            onClick={() => setFaceFocus((current) => !current)}
            aria-pressed={faceFocus}
            aria-keyshortcuts="C"
            title="Toggle face focus (C)"
          >
            Face focus
            <kbd aria-hidden="true">C</kbd>
          </button>
        </div>
        <div className={selectionReady && !modelError && !runtimeError ? 'sr-only' : 'model-review-stage'} aria-live="polite">
          <span className={modelError || runtimeError ? 'is-error' : ''} />
          {runtimeError || modelError || (runtimeReady ? modelStage : runtimeStage)}
        </div>
      </header>

      <aside className={`model-review-inspector${openPanel === 'review' ? ' is-open' : ''}`} aria-label="Model evidence inspector">
        <section>
          <div className="model-review-section-heading">
            <span>Evidence</span>
            <button onClick={copyReviewLink}>Copy link</button>
          </div>
          <div className="model-review-badges">
            <StatusBadge label="Orientation" pass={diagnostics?.orientationPass} neutral={!diagnostics} />
            <StatusBadge label="Appearance" pass={diagnostics?.appearance?.invariantPass} neutral={!diagnostics} />
            <StatusBadge label={staticProp ? 'Static' : 'Animation'} pass={animationEvidencePass} neutral={!diagnostics || staticProp} />
          </div>
          <dl className="model-review-facts">
            <div>
              <dt>{diagnostics?.resolutionKind === 'editor-guide' ? 'Editor guide'
                : diagnostics?.resolutionKind === 'fallback' ? 'Substitute' : 'Resolved asset'}</dt>
              <dd>{diagnostics?.resolvedModel?.toUpperCase() ?? '—'}</dd>
            </div>
            <div><dt>Meshes</dt><dd>{diagnostics?.meshCount ?? '—'}</dd></div>
            <div><dt>Textured materials</dt><dd>{diagnostics ? `${diagnostics.textureCount} / ${diagnostics.materialCount}` : '—'}</dd></div>
            <div><dt>Head risks</dt><dd>{diagnostics ? diagnostics.headOrientation.filter((item) => item.risk).length : '—'}</dd></div>
            {diagnostics?.semanticHeadOrientation?.required && (
              <div>
                <dt>Head geometry</dt>
                <dd>{diagnostics.semanticHeadOrientation.pass ? 'Upright' : 'Inverted'}</dd>
              </div>
            )}
            <div><dt>Skeletons</dt><dd>{diagnostics?.skeletonCount ?? '—'}</dd></div>
            <div><dt>Dynamic clips</dt><dd>{diagnostics?.animationVitality?.dynamicGroupCount ?? '—'}</dd></div>
          </dl>
          {diagnostics?.appearance?.invariantViolations?.length > 0 && (
            <div className="model-review-warning">
              {diagnostics.appearance.invariantViolations.join(' · ')}
            </div>
          )}
          {diagnostics?.animationReadiness?.violations?.length > 0 && (
            <div className="model-review-warning">
              {diagnostics.animationReadiness.violations.join(' · ')}
            </div>
          )}
        </section>

        <section>
          <div className="model-review-section-heading"><span>Appearance</span></div>
          <div className="model-review-variant-grid">
            <label>
              Face
              <select value={face} disabled={faces.length < 2} onChange={(event) => setFace(Number(event.target.value))}>
                {faces.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
            <label>
              Body
              <select value={texture} disabled={bodies.length < 2} onChange={(event) => setTexture(Number(event.target.value))}>
                {bodies.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
            <label>
              Helm
              <select value={helmTexture} disabled={helms.length < 2} onChange={(event) => setHelmTexture(Number(event.target.value))}>
                {helms.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
          </div>
        </section>

        {!staticProp && <section>
          <div className="model-review-section-heading"><span>Animation</span></div>
          <div className="model-review-field">
            <select aria-label="Clip" value={animationName} disabled={!animations.length}
              onChange={(event) => startAnimation(event.target.value)}>
              {animations.map((group) => (
                <option key={group.name} value={group.name}>{labelAnimation(group.name)}</option>
              ))}
            </select>
          </div>
          <div className="model-review-playback">
            <button
              onClick={togglePlayback}
              disabled={!selectedAnimation || animationSafety?.pass === false || animationTo <= animationFrom}
              aria-label={animationPlaying ? 'Pause animation' : 'Play animation'}
            >
              {animationPlaying ? 'Ⅱ' : '▶'}
            </button>
            <input
              type="range"
              aria-label="Animation frame"
              min={animationFrom}
              max={animationTo}
              step="0.1"
              value={Math.min(animationTo, Math.max(animationFrom, animationFrame))}
              disabled={!selectedAnimation || animationSafety?.pass === false || animationTo <= animationFrom}
              onChange={(event) => {
                const frame = Number(event.target.value);
                selectedAnimation?.pause?.();
                selectedAnimation?.goToFrame?.(frame);
                setAnimationPlaying(false);
                setAnimationFrame(frame);
                previewRef.current?.preview?.synchronizeSkeletonPose?.();
                frameModel(view, faceFocus);
              }}
            />
            <output>{Math.round(animationFrame)}</output>
          </div>
          {animationSafety?.pass === false && (
            <div className="model-review-warning">Playback stopped because the model distorted.</div>
          )}
        </section>}

        <section className="model-review-review-section">
          <div className="model-review-section-heading"><span>Review</span></div>
          <label className="model-review-review-response">
            <select
              aria-label="Review response"
              value={reviewResponse}
              onChange={(event) => setReviewResponse(event.target.value)}
            >
              <option value="">Issue type…</option>
              {REVIEW_RESPONSE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.shortcut} — {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="model-review-review-details">
            <span>{reviewResponse === 'other' ? 'Issue details' : 'Notes'}</span>
            <textarea
              aria-label={reviewResponse === 'other' ? 'Other review details' : 'Additional review details'}
              required={reviewResponse === 'other'}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
          {automatedResponseLabel && (
            <div className="model-review-warning" role="status">{automatedResponseLabel}</div>
          )}
          <div className="model-review-review-actions">
            <button
              className={`model-review-pass-action${selectedReview?.status === 'pass' ? ' is-pass' : ''}`}
              disabled={!selectionReady || !!modelError || !!runtimeError}
              onClick={() => saveReview('pass')}
            >
              Looks good
            </button>
            <button
              className={`model-review-issue-action${selectedReview?.status === 'issue' ? ' is-issue' : ''}`}
              disabled={!canSaveIssueReview}
              aria-keyshortcuts="Enter"
              onClick={() => saveReview('issue')}
              title={!reviewResponse
                ? 'Select a standard response first'
                : reviewResponse === 'other' && !note.trim()
                  ? 'Enter issue details'
                  : 'Flag issue (Enter)'}
            >
              Flag issue
            </button>
          </div>
        </section>
      </aside>

    </main>
  );
};
