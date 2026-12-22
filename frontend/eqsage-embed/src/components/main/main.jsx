import React, { Suspense, useEffect, useState } from 'react';
import { Box, Button, Stack, ThemeProvider, createTheme } from '@mui/material';
import { ConfirmProvider } from 'material-ui-confirm';
import { useMainContext } from './context';
import { GlobalStore } from '../../state';
import { LoadingOverlay } from '../spire/sage-loading';
import { LoadingDialog } from '../spire/dialogs/loading-dialog';
import { assetUrl } from '../../embed-config';

import './main.scss';
import { debugSageLog, markStage } from '../../debug-stage';

const bgMax = 6;
const sageTheme = createTheme({
  zIndex : { modal: 200050, tooltip: 200150 },
  palette: {
    mode   : 'dark',
    primary: {
      main        : '#e0d3b1',
      contrastText: '#151c27',
    },
  },
  typography: {
    fontFamily: 'Montaga',
    button    : {
      textTransform: 'none',
      fontSize     : '16px',
    },
  },
});
const confirmDefaultOptions = {
  dialogProps: {
    sx: { zIndex: 200100 },
  },
};
const getRequestedAuditHarnesses = () => {
  if (typeof window === 'undefined') {
    return { validation: false, raceArchive: false, raceFace: false };
  }
  const params = new URLSearchParams(window.location.search);
  return {
    validation : params.has('sageValidation') ||
      params.has('sageValidateZones') ||
      params.has('sageValidateModels') ||
      params.has('sageValidationZones') ||
      params.has('sageValidationModels'),
    raceArchive: params.has('sageRaceArchiveZones'),
    raceFace   : params.has('sageRaceAudit'),
  };
};
const StatusDialog = React.lazy(() =>
  import('../dialogs/status-dialog').then((module) => ({ default: module.StatusDialog }))
);
const ZoneChooserDialog = React.lazy(() =>
  import('../dialogs/zone-chooser-dialog').then((module) => ({ default: module.ZoneChooserDialog }))
);
const SageValidationHarness = React.lazy(() =>
  import('../validation/validation-harness').then((module) => ({ default: module.SageValidationHarness }))
);
const RaceFaceAudit = React.lazy(() =>
  import('../validation/race-face-audit').then((module) => ({ default: module.RaceFaceAudit }))
);
const RaceArchiveAudit = React.lazy(() =>
  import('../validation/race-archive-audit').then((module) => ({ default: module.RaceArchiveAudit }))
);
const ModelReviewWorkspace = React.lazy(() =>
  import('../model-review/model-review-workspace').then((module) => ({
    default: module.ModelReviewWorkspace,
  }))
);

// The editor runs inside Spire. Without this, one failed render would unmount
// everything and leave a black page with no way out.
class EditorBoundary extends React.Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error, info) {
    console.error('[SageMain] editor crashed', error, info?.componentStack);
    GlobalStore.actions.setLoading(false);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const { onMap, goHome } = this.props;
    return (
      <div className="sage-loading-overlay">
        <div className="sage-loading-window" role="alert">
          <div>Game Editor hit an error and had to stop. Changes you already saved are safe.</div>
          <Stack direction="row" spacing={1} justifyContent="center" flexWrap="wrap" sx={{ mt: 2 }}>
            {goHome && <Button onClick={goHome}>Spire home</Button>}
            <Button onClick={() => { onMap(); this.setState({ failed: false }); }}>Back to map</Button>
            <Button variant="outlined" onClick={() => window.location.reload()}>Reload</Button>
          </Stack>
        </div>
      </div>
    );
  }
}

export const Main = ({ onBootStateChange } = {}) => {
  markStage('main:render');
  debugSageLog('[SageMainRender]');
  const {
    selectedZone,
    setSelectedZone,
    setZoneDialogOpen,
    Spire,
    modelExporter,
    zoneDialogOpen,
    statusDialogOpen,
    rootFileSystemHandle,
    gameController,
    gameControllerLoadError,
    controllerLoadStage,
    onDrop,
    requestPermissions,
    permissionStatus,
    onFolderSelected,
    reset,
  } = useMainContext();
  const [unsupported, setUnsupported] = useState(false);
  const [ZoneProviderComponent, setZoneProviderComponent] = useState(null);
  const [BabylonZoneComponent, setBabylonZoneComponent] = useState(null);
  const opening = modelExporter ? 'Opening Model Review' : `Opening ${selectedZone?.long_name || selectedZone?.short_name || 'zone'}`;
  const [zoneShellError, setZoneShellError] = useState(null);
  const [auditHarnesses] = useState(getRequestedAuditHarnesses);
  const [sessionBg] = useState(
    () =>
      `center no-repeat url('${assetUrl(
        `static/sage/bg${Math.ceil(Math.random() * bgMax)}.jpg`
      )}')`
  );

  useEffect(() => {
    if (
      window.electronAPI &&
      !window.__spireSagePreview &&
      typeof window.electronAPI.hasStandalone === 'function'
    ) {
      (async () => {
        const hasStandalone = await window.electronAPI?.hasStandalone?.();
        if (!hasStandalone) {
          setUnsupported(true);
        }
      })();
    }
  }, []);

  useEffect(() => {
    onBootStateChange?.({
      stage    : 'boot:main-ready',
      detail   : 'Main view loaded',
      uiVisible: true,
    });
  }, [onBootStateChange]);

  useEffect(() => {
    let current = true;

    if (!selectedZone || !gameController) {
      setZoneProviderComponent(null);
      setBabylonZoneComponent(null);
      setZoneShellError(null);
      return () => {
        current = false;
      };
    }

    setZoneProviderComponent(null);
    setBabylonZoneComponent(null);
    setZoneShellError(null);

    (async () => {
      try {
        const [zoneContextModule, zoneModule] = await Promise.all([
          import('../zone/zone-context'),
          import('../zone/zone'),
        ]);
        if (!current) {
          return;
        }
        setZoneProviderComponent(() => zoneContextModule.ZoneProvider);
        setBabylonZoneComponent(() => zoneModule.BabylonZone);
      } catch (error) {
        if (!current) {
          return;
        }
        setZoneShellError(error);
        console.error('[SageMain] failed to load zone view shell', error);
      }
    })();

    return () => {
      current = false;
    };
  }, [gameController, selectedZone]);

  useEffect(() => {
    markStage('main:state-effect', {
      permissionStatus,
      statusDialogOpen,
      zoneDialogOpen,
      hasGameController: !!gameController,
      modelReview      : modelExporter,
      selectedZone     : selectedZone?.short_name ?? null,
      hasRootHandle: !!rootFileSystemHandle,
      unsupported,
    });
    debugSageLog('[SageMain] render state', {
      permissionStatus,
      statusDialogOpen,
      zoneDialogOpen,
      hasGameController: !!gameController,
      selectedZone     : selectedZone?.short_name ?? null,
      hasRootHandle: !!rootFileSystemHandle,
      unsupported,
    });

    if (statusDialogOpen) {
      onBootStateChange?.({
        stage    : 'boot:status-dialog',
        detail   : 'Waiting for EverQuest directory access',
        uiVisible: true,
      });
      return;
    }

    if (zoneDialogOpen) {
      onBootStateChange?.({
        stage    : 'boot:zone-dialog',
        detail   : 'Waiting for zone selection',
        uiVisible: true,
      });
      return;
    }

    if ((selectedZone || modelExporter) && !gameController) {
      onBootStateChange?.({
        stage    : 'boot:controller-loading',
        detail   : controllerLoadStage || 'Loading viewer controller',
        uiVisible: true,
      });
      return;
    }

    if (modelExporter && gameController) {
      onBootStateChange?.({
        stage    : 'boot:model-review-active',
        detail   : 'Launching model review workspace',
        uiVisible: true,
      });
      return;
    }

    if (selectedZone && gameController) {
      onBootStateChange?.({
        stage    : 'boot:zone-active',
        detail   : `Launching ${selectedZone.long_name ?? selectedZone.short_name}`,
        uiVisible: true,
      });
      return;
    }

    onBootStateChange?.({
      stage    : 'boot:blank',
      detail   : 'No startup dialog or zone state is active',
      uiVisible: false,
    });
  }, [
    controllerLoadStage,
    gameController,
    modelExporter,
    onBootStateChange,
    permissionStatus,
    rootFileSystemHandle,
    selectedZone,
    statusDialogOpen,
    unsupported,
    zoneDialogOpen,
  ]);

  return (
    <Box>
      <LoadingDialog />
      {!unsupported ? (
        <ThemeProvider theme={sageTheme}>
          <ConfirmProvider defaultOptions={confirmDefaultOptions}>
            <EditorBoundary goHome={Spire?.goHome}
              onMap={() => { setSelectedZone(null); setZoneDialogOpen(true); }}>
            {(auditHarnesses.validation || auditHarnesses.raceArchive || auditHarnesses.raceFace) && (
              <Suspense fallback={null}>
                {auditHarnesses.validation && <SageValidationHarness />}
                {auditHarnesses.raceArchive && <RaceArchiveAudit />}
                {auditHarnesses.raceFace && <RaceFaceAudit />}
              </Suspense>
            )}
            <Stack
              onDragOver={(e) => {
                e.stopPropagation();
                e.preventDefault();
              }}
              direction={'row'}
              onDrop={onDrop}
              sx={{
                position      : 'fixed',
                inset         : 0,
                zIndex        : 0,
                pointerEvents : 'none',
                background    : zoneDialogOpen && !statusDialogOpen ? '#0b393c' : sessionBg,
                backgroundSize: 'cover',
              }}
              className="sage-main"
            />
            <Suspense fallback={<LoadingOverlay label="Opening Game Editor" />}>
              {statusDialogOpen && (
                <StatusDialog
                  fsHandle={rootFileSystemHandle}
                  onDrop={onDrop}
                  permissionStatus={permissionStatus}
                  open={true}
                  requestPermissions={requestPermissions}
                  onFolderSelected={onFolderSelected}
                  onCancel={() => {
                    if (modelExporter) {
                      const url = new URL(window.location.href);
                      url.searchParams.delete('sageModelReview');
                      window.history.replaceState(window.history.state, '', url);
                    }
                    reset();
                  }}
                />
              )}
              {zoneDialogOpen && !statusDialogOpen && <ZoneChooserDialog />}
            </Suspense>
            {!statusDialogOpen && !zoneDialogOpen && !selectedZone && !modelExporter && (
              <LoadingOverlay label="Opening Game Editor" />
            )}
            {!statusDialogOpen && !zoneDialogOpen && (!!selectedZone || modelExporter) && !gameController && (
              <LoadingOverlay label={opening}
                error={gameControllerLoadError && 'Could not start the viewer. Reload Game Editor to try again.'} />
            )}
            {!statusDialogOpen && !zoneDialogOpen && modelExporter && !!gameController && (
              <Suspense fallback={<LoadingOverlay label={opening} />}>
                <ModelReviewWorkspace />
              </Suspense>
            )}
            {!statusDialogOpen && !zoneDialogOpen && !modelExporter && !!selectedZone && !!gameController && (
              <>
                {!ZoneProviderComponent || !BabylonZoneComponent ? (
                  <LoadingOverlay label={opening}
                    error={zoneShellError && 'Could not open the zone. Reload Game Editor to try again.'} />
                ) : (
                  <ZoneProviderComponent>
                    <BabylonZoneComponent />
                  </ZoneProviderComponent>
                )}
              </>
            )}
            </EditorBoundary>
          </ConfirmProvider>
        </ThemeProvider>
      ) : (
        <LoadingOverlay error="The legacy standalone client is no longer supported. Open the zone editor in Spire." />
      )}
    </Box>
  );
};
