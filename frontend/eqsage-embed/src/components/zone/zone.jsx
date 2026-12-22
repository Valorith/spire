import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';

import { Box, Button, Stack } from '@mui/material';
import { useMainContext } from '../main/context';
import { OverlayProvider } from '../spire/provider';
import { LoadingOverlay } from '../spire/sage-loading';
import { useSettingsContext, zoneReloadSettings } from '../../context/settings';
import { debugSageLog, markStage } from '../../debug-stage';
import { landingPose } from '../spire/atlas/arrival.js';
import { zoneKey } from '../spire/atlas/world.js';

const SpireOverlay = React.lazy(() =>
  import('../spire/overlay').then((module) => ({ default: module.SpireOverlay }))
);

export const BabylonZone = () => {
  markStage('babylon-zone:render');
  debugSageLog('[BabylonZoneRender]');
  const canvasRef = useRef();
  const {
    atlas,
    selectedZone,
    setSelectedZone,
    setZoneDialogOpen,
    setCancelLoad,
    rootFileSystemHandle,
    canvasState,
    setCanvasState,
    gameController,
  } = useMainContext();

  const settings = useSettingsContext();
  // Capture current options when a zone load starts. Live settings (camera
  // speed, visibility, etc.) should never restart the renderer.
  const latestSettings = useRef(settings);
  latestSettings.current = settings;

  const [viewerReady, setViewerReady] = useState(false);
  const [viewerError, setViewerError] = useState(null);
  const zoneLoadRunRef = useRef(0);
  const playArrival = useRef(null);
  const settingsView = useRef(null);
  const [retry, setRetry] = useState(0);

  // Turning a rebuild on converts the zone once. Turning it off, by hand or on
  // the way out, must not load the zone again.
  const { setOption } = settings;
  const rebuild = useRef({ on: settings.forceReload, count: 0 });
  if (rebuild.current.on !== settings.forceReload) {
    rebuild.current = { on: settings.forceReload, count: rebuild.current.count + (settings.forceReload ? 1 : 0) };
  }
  useEffect(() => () => {
    if (latestSettings.current.forceReload) setOption('forceReload', false);
  }, [setOption]);

  const backToMap = useCallback(() => {
    atlas.current.arrival = null;
    setSelectedZone(null);
    setZoneDialogOpen(true);
  }, [atlas, setSelectedZone, setZoneDialogOpen]);
  const opening = !viewerReady && !viewerError;
  useEffect(() => {
    if (!opening) return;
    setCancelLoad(() => backToMap);
    return () => setCancelLoad(null);
  }, [opening, backToMap, setCancelLoad]);

  useEffect(() => {
    if (!selectedZone || !gameController) {
      settingsView.current = null;
      return;
    }
    const zoneLoadRun = ++zoneLoadRunRef.current;
    const abortController = new AbortController();
    let current = true;
    let ownedCanvas = null;
    let loaded = false;
    if (settingsView.current?.zone !== selectedZone || settingsView.current?.root !== rootFileSystemHandle) {
      settingsView.current = null;
    }
    const isCurrent = () =>
      current &&
      zoneLoadRun === zoneLoadRunRef.current &&
      !abortController.signal.aborted;
    setViewerReady(false);
    setViewerError(null);
    delete window.__spireSageViewerError;
    delete window.__spireSageLastZoneValidation;

    const loadSettings = { ...latestSettings.current };
    // Copies and custom zones can share a client map. Keep database lookups
    // keyed by short_name while loading geometry from the actual asset.
    const file = selectedZone.file_name?.trim().replace(/\.(s3d|eqg|glb)$/i, '');
    const assetName = file && /^[a-z0-9_-]+$/i.test(file) ? file.toLowerCase() : selectedZone.short_name;

    (async () => {
      let rendererPaused = false;
      try {
        gameController.settings = loadSettings;
        gameController.actions?.setZoneInfo?.({
          ...selectedZone,
          shortName: selectedZone.shortName ?? selectedZone.short_name,
          longName : selectedZone.longName ?? selectedZone.long_name,
        });
        const { processZone } = await import('./processZone');
        if (!isCurrent()) {
          return;
        }
        const zoneAssets = await processZone(
          assetName,
          loadSettings,
          rootFileSystemHandle,
          false,
          gameController,
          null,
          abortController.signal,
          { deferGlobalCharacters: !!window.__spireSagePreview, refreshDirectory: retry > 0 }
        );
        if (!isCurrent()) {
          return;
        }
        const { default: bjs } = await import('@bjs');
        if (!isCurrent()) {
          return;
        }
        await bjs.prepareZoneViewer();
        while (isCurrent() && !canvasRef.current) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        if (!isCurrent()) {
          return;
        }
        debugSageLog('Ref', canvasRef.current);
        ownedCanvas = canvasRef.current;
        try {
          await gameController.loadEngine(ownedCanvas, loadSettings.webgpu);
        } catch (error) {
          if (!isCurrent()) {
            return;
          }
          if (!loadSettings.webgpu) {
            throw error;
          }
          gameController.openAlert?.('WebGPU unavailable. Switching to WebGL.', 'warning');
          loadSettings.setOption('webgpu', false);
          return;
        }
        if (!isCurrent()) {
          return;
        }
        gameController.setLoading(true);
        rendererPaused = true;
        if (!isCurrent()) {
          return;
        }
        window.addEventListener('resize', gameController.resize);
        window.addEventListener('keydown', gameController.keyDown);

        const geometry = await gameController.ZoneController.loadModel(
          selectedZone.short_name,
          zoneAssets,
          abortController.signal,
          assetName
        );
        if (!isCurrent()) {
          return;
        }
        if (settingsView.current) {
          gameController.CameraController.restoreReloadView(settingsView.current.view);
          settingsView.current = null;
        } else if (atlas.current.arrival?.key === zoneKey(selectedZone)) {
          // loadModel frames the zone more than once. Apply this only after
          // it has finished and before the first frame, including on Retry.
          const arrival = atlas.current.arrival;
          const zone = gameController.ZoneController;
          const pose = landingPose(zone, arrival);
          if (pose) {
            gameController.CameraController.goToSafePoint(pose.eye);
            if (arrival.play) {
              playArrival.current = {
                generation: zone.loadGeneration, feet: pose.feet, liveInstance: arrival.liveInstance,
              };
            }
          } else {
            gameController.openAlert?.('No clear floor at that point. Showing the zone overview.', 'warning');
          }
          atlas.current.arrival = null;
        }
        if (geometry && geometry.byteLength <= 32 * 1024 * 1024) {
          atlas.current.geometry = { zone: selectedZone, root: rootFileSystemHandle, geometry };
        }
        loaded = true;
        gameController.setLoading(false);
        rendererPaused = false;
        setViewerReady(true);
      } catch (e) {
        if (!isCurrent()) {
          return;
        }
        const errorDetail = e?.message || `${e}`;
        setViewerError(errorDetail);
        window.__spireSageViewerError = {
          message: errorDetail,
          stack  : e?.stack ?? null,
        };
        window.dispatchEvent(
          new CustomEvent('spire-sage-zone-validation-error', {
            detail: {
              zone     : selectedZone.short_name,
              longName : selectedZone.long_name ?? selectedZone.short_name,
              error    : errorDetail,
              stack    : e?.stack ?? null,
              timestamp: new Date().toISOString(),
            },
          })
        );
        console.log('Error loading zone', e);
        const { GlobalStore } = await import('../../state');
        GlobalStore.actions.setLoading(false);
        if (rendererPaused) {
          gameController.setLoading(false);
        }
      } finally {
        if (rendererPaused && isCurrent()) {
          gameController.setLoading(false);
        }
      }
    })();

    return () => {
      current = false;
      playArrival.current = null;
      atlas.current.geometry = null;
      abortController.abort();
      zoneLoadRunRef.current += 1;
      if (ownedCanvas && gameController.canvas === ownedCanvas) {
        if (loaded && gameController.CameraController.camera &&
          zoneReloadSettings.some(key => loadSettings[key] !== latestSettings.current[key])) {
          settingsView.current = {
            zone: selectedZone,
            root: rootFileSystemHandle,
            view: gameController.CameraController.captureReloadView(),
          };
        }
        gameController.dispose();
      }
      gameController.setLoading(false);
      window.removeEventListener('resize', gameController.resize);
      window.removeEventListener('keydown', gameController.keyDown);
    };
  }, [
    gameController,
    rootFileSystemHandle,
    selectedZone,
    retry,
    settings?.webgpu,
    rebuild.current.count,
    settings?.loadStaticObjects,
  ]);

  useEffect(() => {
    if (!canvasState) {
      setCanvasState(true);
    }
  }, [canvasState, setCanvasState]);
  return (
    <OverlayProvider>
      {!viewerReady && (
        <LoadingOverlay label={`Opening ${selectedZone.long_name || selectedZone.short_name}`} error={viewerError}>
          <Stack direction="row" spacing={1} justifyContent="center" sx={{ mt: 2 }}>
            <Button onClick={backToMap}>Back to map</Button>
            <Button variant="outlined" onClick={() => setRetry(value => value + 1)}>Retry</Button>
          </Stack>
        </LoadingOverlay>
      )}
      <Box
        sx={{
          position     : 'fixed',
          inset        : 0,
          zIndex       : 100000,
          pointerEvents: 'none',
        }}
      >
        <Suspense fallback={null}>
          <Box sx={{ width: '100%', height: '100%', pointerEvents: 'none' }}>
            <SpireOverlay inZone={viewerReady && !!selectedZone} playArrival={playArrival} />
          </Box>
        </Suspense>
      </Box>
      {canvasState && (
        <Box
          key={settings.webgpu ? 'gpu' : 'gl'}
          component="canvas"
          sx={{
            display : 'block',
            position: 'fixed',
            right   : 0,
            bottom  : 0,
            top     : 0,
            left    : 0,
            width   : '100vw',
            height  : '100vh',
            minWidth: '100vw',
            minHeight: '100vh',
            maxWidth: 'none',
            maxHeight: 'none',
            zIndex  : 1,
            outline : 'none',
          }}
          tabIndex={0}
          onPointerDown={(event) => {
            event.currentTarget.focus({ preventScroll: true });
          }}
          onContextMenu={(event) => event.preventDefault()}
          ref={canvasRef}
          id="renderCanvas"
        />
      )}
    </OverlayProvider>
  );
};
