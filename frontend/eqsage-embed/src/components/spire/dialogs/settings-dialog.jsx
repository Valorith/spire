import React, { useEffect, useRef, useState } from 'react';
import { Box, Checkbox, FormControlLabel, Slider, Stack, TextField, Typography } from '@mui/material';
import { useOverlayContext } from '../provider';
import { CommonDialog } from './common';
import { useSettingsContext, zoneReloadSettings } from '../../../context/settings';
import { useMainContext } from '../../main/context';
import { useZoneContext } from '../../zone/zone-context';
import {
  CAMERA_FLY_SPEED_MAX, CAMERA_FLY_SPEED_MIN, CAMERA_FLY_SPEED_STEP,
} from '../../../viewer/common/cameraSettings';

export function SettingsDialog({ onClose }) {
  const settings = useSettingsContext();
  const { setOption } = settings;
  const { embeddedMode } = useMainContext();
  const { flushEdits } = useZoneContext();
  const { registerCloseGuard } = useOverlayContext();
  const applying = useRef(false);
  useEffect(() => registerCloseGuard(() => !applying.current), [registerCloseGuard]);
  const [pending, setPending] = useState({});
  const [busy, setBusy] = useState(false);
  const reload = zoneReloadSettings.some((key) => key in pending && pending[key] !== settings[key]);
  const values = { ...settings, ...pending };
  const finish = async (apply) => {
    if (applying.current) {
      return;
    }
    if (apply && reload) {
      applying.current = true;
      setBusy(true);
      try {
        if (!await flushEdits()) {
          return;
        }
        for (const [key, value] of Object.entries(pending)) {
          setOption(key, value);
        }
        if (!values.loadStaticObjects) {
          setOption('exportObjects', false);
        }
      } finally {
        applying.current = false;
        setBusy(false);
      }
    }
    onClose();
  };
  const slider = (key, label, min, max, step) => (
    <Box sx={{ px: 1 }}>
      <Stack direction="row" justifyContent="space-between">
        <Typography>{label}</Typography>
        <Typography>{settings[key]}</Typography>
      </Stack>
      <Slider size="small" aria-label={label} min={min} max={max} step={step} value={settings[key]}
        onChange={(_, number) => setOption(key, number)} />
    </Box>
  );
  const toggle = (key, label, disabled = false) => (
    <FormControlLabel label={label} disabled={disabled || busy}
      control={<Checkbox size="small" checked={!!values[key]} onChange={(_, checked) => {
        if (zoneReloadSettings.includes(key)) {
          setPending((draft) => ({ ...draft, [key]: checked }));
        } else if (key === 'exportObjects' && checked && !settings.loadStaticObjects) {
          setPending((draft) => ({ ...draft, exportObjects: true, loadStaticObjects: true }));
        } else if (key in pending) {
          setPending((draft) => ({ ...draft, [key]: checked }));
        } else {
          setOption(key, checked);
        }
      }} />} />
  );
  return (
    <CommonDialog title="Settings" onClose={finish} doneDisabled={busy}
      doneText={reload ? 'Apply and Reload' : 'Done'} cancelButton={reload}>
      <Stack sx={{ width: 'min(440px, 72vw)', pt: 1 }}>
        {slider('flySpeed', 'Camera Fly Speed', CAMERA_FLY_SPEED_MIN, CAMERA_FLY_SPEED_MAX, CAMERA_FLY_SPEED_STEP)}
        {slider('mouseSensitivity', 'Mouse Sensitivity', 0.25, 3, 0.05)}
        {slider('clipPlane', 'Clip Plane', 5, 30000, 1)}
        {slider('spawnLOD', 'Spawn Distance', 0, 50000, 1)}
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))' }}>
          {toggle('showSpawns', 'Show Spawns')}
          {toggle('showRegions', 'Show Regions')}
          {toggle('showWaterEffects', 'Water and Effects')}
          {toggle('glow', 'NPC Glow')}
          {toggle('disableAnimations', 'Disable Animations')}
          {toggle('loadStaticObjects', 'Static Objects')}
          {toggle('exportObjects', 'Export Objects', !values.loadStaticObjects)}
          {toggle('importBoundary', 'Collision Boundaries')}
          {toggle('webgpu', 'WebGPU', !navigator.gpu && !values.webgpu)}
          {toggle('forceReload', 'Rebuild Cached Assets')}
        </Box>
        {!embeddedMode && <TextField label="Remote URL" size="small" value={settings.remoteUrl}
          onChange={(event) => setOption('remoteUrl', event.target.value)} />}
      </Stack>
    </CommonDialog>
  );
}
