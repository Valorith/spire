import React, { Suspense, useEffect } from 'react';

import { Alert, Box, Button, Divider, Stack, Typography } from '@mui/material';
import SettingsIcon from '@mui/icons-material/Settings';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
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
import { OverlayDialogs } from './dialogs/dialogs';
import SpawnNavBar from './nav-bar/spawn-nav/spawn-nav';
import { useSettingsHook } from './hooks';
import { NavLeft } from '../common/nav/nav-left';
import { DrawerButton } from '../common/nav/drawer-button';
import { NavHeader } from '../common/nav/nav-header';
import { useZoneContext } from '../zone/zone-context';
import { useMainContext } from '../main/context';
import { assetUrl } from '../../embed-config';

import './overlay.scss';
import { debugSageLog, markStage } from '../../debug-stage';

const Compass = React.lazy(() =>
  import('../common/compass/component').then((module) => ({ default: module.Compass }))
);
const Drawer = React.lazy(() =>
  import('./drawer').then((module) => ({ default: module.Drawer }))
);

export const SpireOverlay = ({ inZone }) => {
  markStage('spire-overlay:render', { inZone });
  debugSageLog('[SpireOverlayRender]', { inZone });
  const { toggleDialog, dialogState, closeDialogs } = useOverlayContext();
  const { selectedZone, zones, setZoneDialogOpen, setSelectedZone, rightDrawerOpen } = useMainContext();
  const { flushEdits, recordLoad, retryRecords } = useZoneContext();
  // A new scene can render before its asynchronous record callback has started.
  const loadingRecords = !recordLoad || recordLoad.generation !== window.gameController?.ZoneController?.loadGeneration;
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
        !document.querySelector('[role="listbox"]') &&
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
    if (!zone || !inZone || dialogState.doors) {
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
  }, [inZone, dialogState.doors, toggleDialog]);

  const panelOpen = Boolean(dialogState.doors || rightDrawerOpen || dialogState.items || dialogState.locations);
  const leaveEditor = async () => {
    const zone = window.gameController?.ZoneController;
    zone?.activeRaycastCleanup?.(null);
    zone?.activeMeshEditCleanup?.(false);
    if (!await closeDialogs()) {
      return false;
    }
    return flushEdits();
  };
  const goHome = async () => {
    if (!await leaveEditor()) {
      return;
    }
    window.location.assign('/');
  };

  const current = zones.find((zone) => zone.id === selectedZone?.id) ?? selectedZone;
  const reload = async () => {
    if (await leaveEditor()) {
      setSelectedZone({ ...current });
    }
  };
  const retry = async () => {
    if (await leaveEditor()) {
      await retryRecords();
    }
  };
  const headerText = current?.long_name
    ? `${current.long_name} - ${current.short_name}${current.version > 0 ? ` [v${current.version}]` : ''}`
    : 'Select a Zone';
  return (
    <>
      <img
        alt=""
        className={panelOpen ? 'spire-editor-logo has-editor' : 'spire-editor-logo'}
        src={assetUrl('static/zone-editor.png')}
        width="155"
        height="155"
        style={{
          left         : '1vw',
          top          : '-20px',
          position     : 'fixed',
          zIndex       : 10000,
          pointerEvents: 'none',
        }}
      />
      <Box
        className={`spire-left-nav spire-editor-header${panelOpen ? ' has-editor' : ''}`}
        sx={{
          width        : '100vw',
          pointerEvents: 'none',
        }}>
        {/** Compass */}
        {inZone && !panelOpen && <Compass />}
        <NavHeader
          width={45}
          offset={panelOpen}
          offsetPx={120}
          minWidth={'500px'}
          height={inZone ? 80 : 50}
          sx={{ padding: '5px 10%', height: '100%' }}
        >
          <Stack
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
            {inZone ? (
              <Stack
                className="zone-buttons"
                justifyContent={'space-evenly'}
                direction="row"
              >
                <Button title="Main Menu" aria-label="Main Menu" onClick={async () => {
                  if (await leaveEditor()) {
                    setZoneDialogOpen(true);
                  }
                }} size="small">
                  <HomeIcon />
                  <Typography>Main Menu</Typography>
                </Button>
                <Button title="Reload" aria-label="Reload" onClick={reload} size="small">
                  <RefreshIcon />
                  <Typography>Reload</Typography>
                </Button>
                <Button
                  onClick={() => {
                    window.gameController.ZoneController.exportZone(
                      selectedZone.short_name
                    );
                  }}
                  size="small"
                >
                  <FileDownloadIcon />
                  <Typography>Export GLB</Typography>
                </Button>
                <Button
                  onClick={() => {
                    window.gameController.ZoneController.exportSTL(
                      selectedZone.short_name
                    );
                  }}
                  size="small"
                >
                  <FileDownloadIcon />
                  <Typography>Export STL</Typography>
                </Button>
              </Stack>
            ) : null}
          </Stack>
        </NavHeader>
      </Box>
      <Box
        className="spire-left-nav"
        sx={{
          height       : '100vh',
          pointerEvents: 'none',
        }}
      >

        <NavLeft height="100%">
          <DrawerButton
            drawerState={{ back: false }}
            drawer="back"
            text={'Back'}
            Icon={ArrowBackIcon}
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
      {inZone && loadFailures.length > 0 && (
        <Alert severity="warning" action={<Button color="inherit" onClick={retry}>Retry</Button>}
          sx={{ position: 'fixed', bottom: 20, left: '50%', transform: 'translateX(-50%)', pointerEvents: 'auto' }}>
          Could not load {loadFailures.join(', ')}
        </Alert>
      )}
      <Suspense fallback={null}>
        <OverlayDialogs />
        <Drawer />
      </Suspense>
      {inZone && <SpawnNavBar loadingRecords={loadingRecords} />}
    </>
  );
};
