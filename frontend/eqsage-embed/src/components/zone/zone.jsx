import React, { Suspense, useEffect, useRef, useState } from 'react';

import { Box, Button, Stack, Typography } from '@mui/material';
import { useMainContext } from '../main/context';
import { OverlayProvider } from '../spire/provider';
import { useSettingsContext, zoneReloadSettings } from '../../context/settings';
import { debugSageLog, markStage } from '../../debug-stage';

const SpireOverlay = React.lazy(() =>
  import('../spire/overlay').then((module) => ({ default: module.SpireOverlay }))
);

export const BabylonZone = () => {
  markStage('babylon-zone:render');
  debugSageLog('[BabylonZoneRender]');
  const canvasRef = useRef();
  const {
    selectedZone,
    setSelectedZone,
    setZoneDialogOpen,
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
  const [viewerStage, setViewerStage] = useState('Preparing zone canvas');
  const [viewerDetail, setViewerDetail] = useState('');
  const [viewerReady, setViewerReady] = useState(false);
  const [viewerError, setViewerError] = useState(null);
  const zoneLoadRunRef = useRef(0);
  const settingsView = useRef(null);
  const [retry, setRetry] = useState(0);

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
    setViewerDetail('');
    setViewerStage('Loading viewer modules');
    const loadSettings = { ...latestSettings.current };
    // Copies and custom zones can share a client map. Keep database lookups
    // keyed by short_name while loading geometry from the actual asset.
    const file = selectedZone.file_name?.trim().replace(/\.(s3d|eqg|glb)$/i, '');
    const assetName = file && /^[a-z0-9_-]+$/i.test(file) ? file.toLowerCase() : selectedZone.short_name;

    (async () => {
      let rendererPaused = false;
      try {
        let zoneMetadata = null;
        gameController.settings = loadSettings;
        gameController.actions?.setZoneInfo?.({
          ...selectedZone,
          shortName: selectedZone.shortName ?? selectedZone.short_name,
          longName : selectedZone.longName ?? selectedZone.long_name,
        });
        setViewerStage('Loading zone processor');
        const { processZone } = await import('./processZone');
        if (!isCurrent()) {
          return;
        }
        setViewerStage('Processing zone assets');
        zoneMetadata = await processZone(
          assetName,
          loadSettings,
          rootFileSystemHandle,
          false,
          gameController,
          (stage, detail = '') => {
            if (!isCurrent()) {
              return;
            }
            setViewerStage(stage);
            setViewerDetail(detail);
          },
          abortController.signal,
          { deferGlobalCharacters: !!window.__spireSagePreview, refreshDirectory: retry > 0 }
        );
        if (!isCurrent()) {
          return;
        }
        setViewerStage('Loading Babylon bridge');
        const { default: bjs } = await import('@bjs');
        if (!isCurrent()) {
          return;
        }
        setViewerStage('Loading viewer runtime');
        await bjs.prepareZoneViewer((stage) => {
          if (isCurrent()) {
            setViewerStage(stage);
          }
        });
        while (isCurrent() && !canvasRef.current) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        if (!isCurrent()) {
          return;
        }
        debugSageLog('Ref', canvasRef.current);
        setViewerStage('Initializing Babylon renderer');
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

        setViewerStage(
          `Loading ${selectedZone.long_name ?? selectedZone.short_name}`
        );
        setViewerDetail('');
        await gameController.ZoneController.loadModel(
          selectedZone.short_name,
          zoneMetadata && typeof zoneMetadata === 'object' ? zoneMetadata : null,
          abortController.signal,
          assetName
        );
        if (!isCurrent()) {
          return;
        }
        if (settingsView.current) {
          gameController.CameraController.restoreReloadView(settingsView.current.view);
          settingsView.current = null;
        }
        loaded = true;
        gameController.setLoading(false);
        rendererPaused = false;
        setViewerStage('Zone ready');
        setViewerDetail('');
        setViewerReady(true);
      } catch (e) {
        if (!isCurrent()) {
          return;
        }
        setViewerError(e);
        const errorDetail = e?.message || `${e}`;
        setViewerStage(errorDetail);
        setViewerDetail('');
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
    settings?.forceReload,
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
        <Box
          sx={{
            position      : 'fixed',
            inset         : 0,
            zIndex        : 100001,
            display       : 'flex',
            alignItems    : 'center',
            justifyContent: 'center',
            pointerEvents : 'none',
          }}
        >
          <Box
            sx={{
              minWidth     : 'min(320px, 92vw)',
              maxWidth     : 'min(560px, 92vw)',
              maxHeight    : '90vh',
              overflow     : 'auto',
              overflowWrap : 'anywhere',
              border       : '1px solid rgba(221, 208, 160, 0.7)',
              background   : 'linear-gradient(180deg, rgba(17, 24, 34, 0.98), rgba(9, 13, 19, 0.98))',
              boxShadow    : '0 18px 48px rgba(0, 0, 0, 0.55)',
              borderRadius : '6px',
              color        : '#e8dcc0',
              padding      : 3,
              textAlign    : 'center',
              pointerEvents: viewerError ? 'auto' : 'none',
            }}
          >
            <Typography sx={{ fontSize: 17, mb: 1 }}>{viewerStage}</Typography>
            {viewerDetail && (
              <Typography sx={{ fontSize: 13, marginTop: 1 }} color="text.secondary">
                {viewerDetail}
              </Typography>
            )}
            {viewerError && (
              <Stack direction="row" spacing={1} justifyContent="center" sx={{ mt: 2 }}>
                <Button onClick={() => {
                  setSelectedZone(null); setZoneDialogOpen(true);
                }}>Main Menu</Button>
                <Button variant="outlined" onClick={() => setRetry((value) => value + 1)}>Retry</Button>
              </Stack>
            )}
          </Box>
        </Box>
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
            <SpireOverlay inZone={viewerReady && !!selectedZone} />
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
