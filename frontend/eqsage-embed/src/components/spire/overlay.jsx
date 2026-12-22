import React, { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { Alert, Box, Button, Divider, Stack, Typography } from '@mui/material';
import SettingsIcon from '@mui/icons-material/Settings';
import HomeOutlined from '@mui/icons-material/HomeOutlined';
import HomeIcon from '@mui/icons-material/Home';
import PlaceIcon from '@mui/icons-material/Place';
import ExploreIcon from '@mui/icons-material/Explore';
import RefreshIcon from '@mui/icons-material/Refresh';
import FileDownloadIcon from '@mui/icons-material/FileDownload';

import { ZoneIcon } from '../common/icons/zone';
import { SpawnIcon } from '../common/icons/spawn';
import { DoorIcon } from '../common/icons/door';
import { ItemIcon } from '../common/icons/item';
import { useOverlayContext } from './provider';
import { PlayLauncher, PlayToolbar, SageRibbon, usePlayStart } from './play-controls';
import { LiveMode, useLiveZone } from './live-mode';
import { hideEditSpawns } from '../../viewer/helpers/liveMarkers';
import { useLiveFeedback } from './live-feedback';
import { useZoneControls, useSceneDiscovery } from './use-zone-controls.js';
import { ZoneButton, ZoneDialog } from './zone-controls';
import { Delayed } from './sage-loading';
import { UiState, useSelector } from '../../state';
import { DoorKeyPicker } from './door-key-picker';
import { SceneTools } from './scene/scene-tools';
import { OverlayDialogs } from './dialogs/dialogs';
import SpawnNavBar from './nav-bar/spawn-nav/spawn-nav';
import { useSettingsHook } from './hooks';
import { NavLeft } from '../common/nav/nav-left';
import { DrawerButton } from '../common/nav/drawer-button';
import { NavHeader } from '../common/nav/nav-header';
import { useZoneContext } from '../zone/zone-context';
import { invalidateArchiveListing } from '../zone/processZone';
import { useMainContext } from '../main/context';
import { Minimap } from './atlas/minimap';
import { editorPosition } from './atlas/arrival.js';
import { returnPlan } from './atlas/sheet.js';
import { EditorName } from './editor-brand';

import './overlay.scss';
import './scene/encounter.scss';
import { debugSageLog, markStage } from '../../debug-stage';

const Drawer = React.lazy(() =>
  import('./drawer').then((module) => ({ default: module.Drawer }))
);

function RecordProgress({ stage }) {
  const loading = useSelector(UiState.loading);
  const spawns = useSelector(UiState.spawnProgress);
  const actors = stage === 'spawns' && spawns?.total ? spawns : null;
  return loading ? null : <Delayed>
    <span className="sage-inline-wait sage-record-wait" role="status"
      aria-label={stage === 'spawns' ? 'Loading NPCs' : undefined}>
      <span className="sage-wait" aria-hidden="true" />
      {stage === 'doors' ? 'Loading doors' : stage === 'spawns' ? 'Loading NPCs' : 'Loading zone data'}
      {actors && <span className="sage-record-count" aria-hidden="true">{actors.loaded} / {actors.total}</span>}
    </span>
  </Delayed>;
}

// A new deployment can invalidate a lazy panel bundle while a zone is open.
// Keep the scene and other tools usable. Never reload over a pending edit.
class PanelBoundary extends React.Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Alert severity="error"
        action={<>
          <Button color="inherit" onClick={this.props.onClose}>Close</Button>
          <Button color="inherit" onClick={this.props.onReload}>Reload Spire</Button>
        </>}
        sx={{ position: 'fixed', bottom: 20, left: '50%', transform: 'translateX(-50%)', pointerEvents: 'auto' }}>
        Could not open panel
      </Alert>
    );
  }
}

// Chromium can omit the synthesized click just after a drag or resize.
// Accept a tap on release, only if the finger is still over that button.
// Cancel the follow-up click so it cannot activate the restored toolbar.
const placementButton = (activate) => ({
  onClick: activate,
  onTouchEnd(event) {
    event.preventDefault();
    if (event.touches.length || event.changedTouches.length !== 1) return;
    const { clientX, clientY } = event.changedTouches[0];
    if (event.currentTarget.contains(document.elementFromPoint(clientX, clientY))) activate();
  },
});

function useZonePanel(inZone, session, dialogState, rightDrawerOpen) {
  const editingDoors = !!dialogState.doors;
  const panelOpen = Boolean(editingDoors || rightDrawerOpen || dialogState.items || dialogState.locations);
  useLayoutEffect(() => {
    if (session && panelOpen) {
      return session.pauseForEditor();
    }
  }, [session, panelOpen]);
  useLayoutEffect(() => {
    if (session && editingDoors) {
      return session.editDoors();
    }
  }, [session, editingDoors]);
  useLayoutEffect(() => {
    const controller = window.gameController;
    const canvas = controller?.canvas;
    if (!canvas || !inZone || !panelOpen) {
      return;
    }
    // On a narrow window the panel sits below the stage. Resize the actual
    // rendering surface so pointer picks and the projection use the same rect.
    const setPanel = (open) => {
      const height = canvas.clientHeight;
      canvas.classList.toggle('spire-zone-panel-open', open);
      if (canvas.clientHeight !== height && controller.canvas === canvas) {
        controller.resize();
      }
    };
    setPanel(true);
    return () => setPanel(false);
  }, [inZone, panelOpen]);
  return panelOpen;
}

function zoneTitle(current) {
  return current?.long_name
    ? `${current.long_name} - ${current.short_name}${current.version > 0 ? ` [v${current.version}]` : ''}`
    : 'Select a Zone';
}

export const SpireOverlay = ({ inZone, playArrival }) => {
  markStage('spire-overlay:render', { inZone });
  debugSageLog('[SpireOverlayRender]', { inZone });
  const { toggleDialog, dialogState, closeDialogs } = useOverlayContext();
  const {
    Spire, selectedZone, zones, setZoneDialogOpen, setSelectedZone, rightDrawerOpen, rootFileSystemHandle, atlas, gameController,
  } = useMainContext();
  const { flushEdits, recordLoad, retryRecords } = useZoneContext();
  const [locked, setLocked] = useState(false);
  const [inlineEdit, setInlineEdit] = useState(false);
  const lockSpawn = useCallback((lock, inline = false) => {
    setLocked(lock);
    setInlineEdit(inline);
  }, []);
  const [navigation, setNavigation] = useState(false);
  useEffect(() => {
    if (!navigation) return;
    const dismiss = event => {
      if (event.key === 'Escape') {
        // One press closes one thing. Keep the selection behind the menu.
        event.preventDefault();
        setNavigation(false);
      } else if (event.target === window.gameController?.canvas ||
          event.target.closest?.('.sage-play-controls')) setNavigation(false);
    };
    window.addEventListener('keydown', dismiss, true);
    window.addEventListener('pointerdown', dismiss);
    return () => {
      window.removeEventListener('keydown', dismiss, true);
      window.removeEventListener('pointerdown', dismiss);
    };
  }, [navigation]);
  const [placement, setPlacement] = useState(null);
  const [inspecting, setInspecting] = useState(null);
  const [minimizedPanels, setMinimizedPanels] = useState({ character: false, group: false });
  const [session, setSession] = useState(null);
  useEffect(() => setNavigation(false), [session]);
  useLayoutEffect(() => {
    if (inZone && session) return () => session.exit();
  }, [inZone, session]);
  useLayoutEffect(() => {
    const canvas = window.gameController?.canvas;
    if (!canvas || !inZone) return;
    const update = (event) => setPlacement(event.detail);
    canvas.addEventListener('sage-placement', update);
    return () => canvas.removeEventListener('sage-placement', update);
  }, [inZone]);
  // A new scene can render before its asynchronous record callback has started.
  const loadingRecords = !recordLoad || recordLoad.generation !== window.gameController?.ZoneController?.loadGeneration;
  const generation = inZone && !loadingRecords ? recordLoad.generation : null;
  const play = usePlayStart(setSession, recordLoad?.loadingDoors ? null : generation);
  const [actorEntry, setActorEntry] = useState(null);
  // Use the same door, water and collision checks as a manual player drop.
  // Consume the request before starting so Exit, Cancel and Reload stay in Edit.
  useLayoutEffect(() => {
    if (!play.start || !playArrival?.current) return;
    const arrival = playArrival.current;
    playArrival.current = null;
    if (arrival.generation !== generation) return;
    if (arrival.liveInstance == null) {
      play.start(arrival.feet);
      return;
    }
    const entry = { generation, instance: arrival.liveInstance };
    setActorEntry(entry);
    play.start(arrival.feet, null, active => setActorEntry({ ...entry, session: active }));
  }, [play.start, playArrival, generation]);
  const [liveZone, revokeLive, checking] = useLiveZone(Spire, selectedZone, generation);
  const [watching, setWatching] = useState(null);
  const feedback = useLiveFeedback();
  const live = !!liveZone && watching?.target === liveZone;
  const exitLive = useCallback(() => setWatching(null), []);
  const disableLive = useCallback(() => {
    setWatching(null);
    revokeLive();
  }, [revokeLive]);
  const controls = useZoneControls(Spire, selectedZone?.zoneidnumber, selectedZone?.version, !!liveZone, feedback, atlas.current.plan);
  useSceneDiscovery(controls, liveZone, live, disableLive);
  const loadFailures = loadingRecords ? [] : recordLoad.failures;

  useSettingsHook();
  useEffect(() => {
    debugSageLog('[SpireOverlay] mounted', {
      inZone,
      selectedZone: selectedZone?.short_name ?? null,
      dialogKeys   : Object.keys(dialogState || {}),
    });
  }, [dialogState, inZone, selectedZone]);

  useEffect(() => {
    if (!Object.values(dialogState).some(Boolean)) {
      return;
    }
    const keyHandler = (e) => {
      if (
        e.key === 'Escape' && !e.defaultPrevented &&
        !document.querySelector('[role="listbox"], [role="dialog"]') &&
        !window.gameController?.ZoneController?.pickingRaycast
      ) {
        closeDialogs();
      }
    };
    window.addEventListener('keydown', keyHandler);
    return () => window.removeEventListener('keydown', keyHandler);
  }, [closeDialogs, dialogState]);

  useEffect(() => {
    const zone = window.gameController?.ZoneController;
    if (!zone || !inZone || live || dialogState.doors) {
      return;
    }
    const openDoor = (mesh) => {
      if (mesh?.parent !== zone.doorNode || !mesh.dataReference?.id ||
          document.querySelector('[role="dialog"]')) {
        return;
      }
      toggleDialog('doors', { id: mesh.dataReference.id });
    };
    zone.addClickCallback(openDoor);
    return () => zone.removeClickCallback(openDoor);
  }, [inZone, live, dialogState.doors, toggleDialog]);

  const panelOpen = useZonePanel(inZone, session, dialogState, rightDrawerOpen);

  const modal = !panelOpen && Object.values(dialogState).some(Boolean);
  const launch = !!play.start && !locked && !panelOpen && !placement && !modal;
  const currentEntry = !!actorEntry && actorEntry.generation === generation;
  const startingActor = currentEntry && !!play.dialog && !actorEntry.session;
  const enteringLive = currentEntry && launch && !navigation && !!session && actorEntry.session === session;
  // Never show a possible spawn at a live actor's location while waiting
  // for access. Keep the same visibility guard through the first snapshot.
  const hideSpawns = live || startingActor || enteringLive;
  useLayoutEffect(() => {
    if (hideSpawns) return hideEditSpawns(gameController);
  }, [gameController, generation, hideSpawns]);
  // Play and the access check finish independently. Drop the request if
  // the user leaves Play or starts editing before the response arrives.
  useLayoutEffect(() => {
    if (!actorEntry || startingActor || (enteringLive && checking)) return;
    if (enteringLive) {
      if (liveZone) setWatching({ target: liveZone, instance: actorEntry.instance });
      else feedback.notify({ error: true, text: 'Live is unavailable. Showing the zone in Play.' });
    }
    setActorEntry(null);
  }, [actorEntry, startingActor, enteringLive, checking, liveZone, feedback.notify]);
  useLayoutEffect(() => {
    if (session && (navigation || modal || (locked && !inlineEdit))) return session.pause();
  }, [session, navigation, modal, locked, inlineEdit]);

  const leaveEditor = useCallback(async () => {
    // Browser Back skips the focus change caused by clicking the toolbar.
    // Commit fields that save on blur before waiting for outstanding writes.
    const field = document.activeElement;
    if (field?.matches('input, textarea')) field.blur();
    const zone = window.gameController?.ZoneController;
    zone?.activeRaycastCleanup?.(null);
    zone?.activeMeshEditCleanup?.(false);
    if (!await flushEdits()) {
      return false;
    }
    return closeDialogs();
  }, [closeDialogs, flushEdits]);
  useLayoutEffect(() => {
    if (inZone) return Spire?.registerRouteLeaveGuard?.(leaveEditor);
  }, [Spire, inZone, leaveEditor]);

  const goHome = async () => {
    if (Spire?.goHome) return Spire.goHome();
    if (!await leaveEditor()) {
      return;
    }
    window.location.assign('/');
  };

  const current = useMemo(
    () => zones.find((zone) => zone.id === selectedZone?.id) ?? selectedZone,
    [zones, selectedZone]
  );
  const reload = async () => {
    if (await leaveEditor()) {
      invalidateArchiveListing(rootFileSystemHandle);
      setSelectedZone({ ...current });
    }
  };
  const retry = async () => {
    if (await leaveEditor()) {
      await retryRecords();
    }
  };
  const panels = (
    <PanelBoundary key={Object.keys(dialogState).filter((key) => dialogState[key]).join(',')}
      onClose={closeDialogs}
      onReload={async () => {
        if (await leaveEditor()) {
          window.location.reload();
        }
      }}>
      <Suspense fallback={null}>
        <OverlayDialogs />
        {(dialogState.doors || dialogState.items || dialogState.locations) && <Drawer />}
      </Suspense>
    </PanelBoundary>
  );
  const headerText = zoneTitle(current);
  const leaving = useRef(false);
  const busy = feedback.pending || !!play.dialog || !!controls.dialog;
  const blocked = useRef(false);
  useLayoutEffect(() => {
    blocked.current = busy || !inZone;
    return () => { blocked.current = true; };
  }, [busy, inZone]);
  const backToMap = async () => {
    if (leaving.current || blocked.current || play.isStarting()) return;
    const scene = gameController.ZoneController.scene;
    leaving.current = true;
    try {
      if (!await leaveEditor() || blocked.current || play.isStarting() ||
        gameController.ZoneController.scene !== scene ||
        (gameController.CameraController.play ?? null) !== session) return;
      // Play restores the old Edit camera when it exits. Capture feet first.
      const position = editorPosition(gameController.CameraController);
      atlas.current.plan = returnPlan(atlas.current, current, rootFileSystemHandle, position);
      atlas.current.arrival = null;
      session?.exit();
      setSelectedZone(null);
      setZoneDialogOpen(true);
    } finally {
      leaving.current = false;
    }
  };
  // Edit and Play share the instance selected in the map or Live. The
  // worker controls operate on the base zone only.
  const sceneInstance = atlas.current.plan?.instance;
  const ribbon = {
    zone: current?.long_name ?? headerText,
    zoneButton: <ZoneButton controls={controls} instance={sceneInstance} refreshable />,
    headerText,
    navigation,
    onMenu: () => setNavigation(!navigation),
    onHome: goHome,
    onZone: backToMap,
  };
  if (live) return <LiveMode api={Spire.liveApi ?? Spire.SpireApi} target={liveZone} title={ribbon.zone}
    controls={controls} actorInstance={watching.instance}
    plan={atlas.current.plan} backToMap={backToMap} goHome={goHome}
    canManage={Spire.mayManageLiveEntities?.() === true} session={session} play={play}
    exit={exitLive} disable={disableLive} signIn={Spire.signIn} feedback={feedback} />;
  const editing = inZone && !placement && !panelOpen;
  const enterLive = launch && liveZone ? async () => {
    if (await leaveEditor() && !play.isStarting() && (window.gameController?.CameraController?.play ?? null) === session) {
      setWatching({ target: liveZone });
      session?.controller.canvas.focus({ preventScroll: true });
    }
  } : null;
  return (
    <>
      {enteringLive && checking && <Delayed>
        <div className="sage-leather sage-live-notice sage-inline-wait" role="status">
          <span className="sage-wait" aria-hidden="true" />Checking Live
        </div>
      </Delayed>}
      {feedback.notice}
      <ZoneDialog controls={controls} title={ribbon.zone} instance={sceneInstance} session={session} />
      {editing && !session && <SageRibbon {...ribbon}>
        {(loadingRecords || recordLoad?.loadingDoors || recordLoad?.loadingSpawns) && (
          <RecordProgress stage={loadingRecords ? 'records' : recordLoad.loadingDoors ? 'doors' : 'spawns'} />
        )}
        {launch && <PlayLauncher key={recordLoad.generation} start={play.start} onLive={enterLive} />}
      </SageRibbon>}
      {inZone && session && !panelOpen && <PlayToolbar session={session} ribbon={ribbon} onLive={enterLive} />}
      {inZone && !panelOpen && !placement && inspecting == null && (
        <Minimap back={backToMap} playing={!!session} blocked={busy} navigation={navigation} />
      )}
      {((!session && !editing) || navigation) && <>
      <div className={panelOpen ? 'spire-editor-logo has-editor' : 'spire-editor-logo'}>
        <EditorName />
      </div>
      <Box
        className={`spire-left-nav spire-editor-header${panelOpen ? ' has-editor' : ''}`}
        sx={{
          width        : '100vw',
          pointerEvents: 'none',
        }}>
        <NavHeader
          width={45}
          offset={panelOpen}
          offsetPx={120}
          minWidth={'500px'}
          height={inZone ? 80 : 50}
          sx={{ padding: '5px 10%', height: '100%' }}
        >
          <Stack
            className="zone-toolbar"
            sx={{
              height : inZone ? '70px' : '100%',
              padding: 0,
              margin : 0,
              width  : '100%',
            }}
            direction="column"
            alignContent={'center'}
            justifyContent={'space-evenly'}
            alignItems={'space-around'}
          >
            <Typography
              title={headerText}
              noWrap
              sx={{
                fontSize : '17px',
                textAlign: 'center',
                marginTop: !inZone ? '5px' : 0,
              }}
            >
              {headerText}
            </Typography>
            {inZone ? (
              <Divider
                sx={{ background: 'rgba(180, 173, 134, 0.3)', margin: '5px 0' }}
              />
            ) : null}
            {inZone && placement ? (
              <Stack role="group" aria-label="Placement" direction="row" justifyContent="space-evenly"
                sx={{ '& button': { minWidth: 44, px: '4px', height: 40, fontSize: 14 } }}>
                {placement.modes.map(mode => (
                  <Button key={mode} aria-pressed={placement.mode === mode}
                    variant={placement.mode === mode ? 'outlined' : 'text'}
                    {...placementButton(() => placement.select(mode))}>{mode}</Button>
                ))}
                <Button {...placementButton(() => placement.finish(false))}>Cancel</Button>
                {placement.action && (
                  <Button variant="contained" {...placementButton(() => placement.finish(true))}>
                    {placement.action === 'apply' ? 'Apply' : 'Save'}
                  </Button>
                )}
              </Stack>
            ) : inZone ? (
              <Stack
                className="zone-buttons"
                justifyContent={'space-evenly'}
                direction="row"
              >
                <Button title="Back to map" aria-label="Back to map" onClick={backToMap} disabled={busy} size="small">
                  <HomeIcon />
                  <Typography>Map</Typography>
                </Button>
                {!editing && !session && ribbon.zoneButton}
                <Button title="Reload" aria-label="Reload" onClick={reload} size="small">
                  <RefreshIcon />
                  <Typography>Reload</Typography>
                </Button>
                <Button
                  aria-label="Export GLB"
                  onClick={() => {
                    window.gameController.ZoneController.exportZone(
                      selectedZone.short_name
                    );
                  }}
                  size="small"
                >
                  <FileDownloadIcon />
                  <Typography><span>Export </span>GLB</Typography>
                </Button>
                <Button
                  aria-label="Export STL"
                  onClick={() => {
                    window.gameController.ZoneController.exportSTL(
                      selectedZone.short_name
                    );
                  }}
                  size="small"
                >
                  <FileDownloadIcon />
                  <Typography><span>Export </span>STL</Typography>
                </Button>
              </Stack>
            ) : null}
          </Stack>
        </NavHeader>
      </Box>
      <Box
        className="spire-left-nav"
        onClick={() => setNavigation(false)}
        sx={{
          height       : '100vh',
          pointerEvents: 'none',
        }}
      >

        <NavLeft height="100%">
          <DrawerButton
            drawerState={{ back: false }}
            drawer="back"
            text={'Spire home'}
            Icon={HomeOutlined}
            toggleDrawer={goHome}
          />
          <DrawerButton
            drawerState={dialogState}
            drawer="settings"
            text={'Settings'}
            Icon={SettingsIcon}
            toggleDrawer={toggleDialog}
          />
          <DrawerButton
            drawerState={dialogState}
            drawer="view"
            disabled={!inZone}
            text="View"
            Icon={ExploreIcon}
            toggleDrawer={toggleDialog}
          />
          <DrawerButton
            drawerState={dialogState}
            drawer="zone"
            disabled={!inZone}
            text={'Zone'}
            Icon={ZoneIcon}
            toggleDrawer={toggleDialog}
          />
          <DrawerButton
            drawerState={dialogState}
            drawer="npc"
            disabled={!inZone || loadingRecords || loadFailures.includes('spawns')}
            text={'Spawns'}
            Icon={SpawnIcon}
            toggleDrawer={toggleDialog}
          />
          <DrawerButton
            drawerState={dialogState}
            drawer="doors"
            disabled={!inZone || loadingRecords || recordLoad?.loadingDoors || loadFailures.includes('doors')}
            text={'Doors'}
            Icon={DoorIcon}
            toggleDrawer={toggleDialog}
          />
          <DrawerButton
            drawerState={dialogState}
            drawer="items"
            disabled={!inZone}
            text={'Items'}
            Icon={ItemIcon}
            toggleDrawer={toggleDialog}
          />
          <DrawerButton
            drawerState={dialogState}
            drawer="locations"
            disabled={!inZone || !selectedZone?.zoneidnumber}
            text="Locations"
            Icon={PlaceIcon}
            toggleDrawer={toggleDialog}
          />
        </NavLeft>
      </Box>
      </>}
      {play.dialog}
      {inZone && loadFailures.length > 0 && (
        <Alert severity="warning" action={<Button color="inherit" onClick={retry}>Retry</Button>}
          sx={{ position: 'fixed', bottom: 20, left: '50%', transform: 'translateX(-50%)', pointerEvents: 'auto' }}>
          Could not load {loadFailures.join(', ')}
        </Alert>
      )}
      {panels}
      {inZone && <SpawnNavBar key={session ? 'play' : 'edit'} loadingRecords={loadingRecords} onLock={lockSpawn}
        onInspect={setInspecting} minimizedPanels={minimizedPanels}
        togglePanel={key => setMinimizedPanels(prev => ({ ...prev, [key]: !prev[key] }))} />}
      {inZone && !loadingRecords && <DoorKeyPicker session={session} />}
      {inZone && !loadingRecords && <SceneTools key={`scene-${recordLoad.generation}`}
        session={session} inspecting={inspecting}
        canCopy={!locked && !navigation && !placement && !panelOpen && !modal}
        onPlay={!session && !locked && !panelOpen && !placement ? play.start : null} />}
    </>
  );
};
