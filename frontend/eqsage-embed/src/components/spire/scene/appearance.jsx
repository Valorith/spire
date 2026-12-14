import React, { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { Autocomplete, Button, IconButton, LinearProgress, Slider, Stack, TextField } from '@mui/material';
import ChevronLeft from '@mui/icons-material/ChevronLeft';
import ChevronRight from '@mui/icons-material/ChevronRight';
import CenterFocusStrong from '@mui/icons-material/CenterFocusStrong';
import RotateLeft from '@mui/icons-material/RotateLeft';
import RotateRight from '@mui/icons-material/RotateRight';
import FaceRetouchingNatural from '@mui/icons-material/FaceRetouchingNatural';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import raceData from '../../../viewer/common/raceData.json';
import { gameController } from '../../../viewer/controllers/GameController';
import { previewId, useDraftActor } from './draft-actor';
import { ScenePanelFrame } from './scene-panel';

const variants = [['face', 'Face'], ['texture', 'Body'], ['helmtexture', 'Head']];
const sexes = ['Male', 'Female', 'Neutral'];
const races = raceData.filter(race => race.name && Object.keys(race).some(key =>
  ['0', '1', '2'].includes(key) && race[key])).sort((a, b) => a.name.localeCompare(b.name));
const raceName = race => race.name + ' #' + race.id;

function frame(spawn, preview = false) {
  const { SpawnController: actors, CameraController: camera } = gameController;
  const framing = actors.getSpawnFraming(preview ? { ...spawn, id: previewId } : spawn, true);
  if (!framing) return;
  camera.clearSelectionView();
  camera.fitSelection(framing);
}

// A temporary close-up must leave both the player's facing and the free
// camera's Back history intact, even if the player switches to another zone.
function useCloseUp(spawn) {
  useLayoutEffect(() => {
    const controller = gameController.CameraController;
    const { camera, play } = controller;
    const avatar = play?.avatar?.root;
    const visible = avatar?.isEnabled(false);
    const previous = controller.captureReloadView();
    const canvas = gameController.canvas;
    const dock = open => {
      const height = canvas.clientHeight;
      canvas.classList.toggle('sage-appearance', open);
      if (canvas.clientHeight !== height && gameController.canvas === canvas) gameController.resize();
    };
    controller.restoreNearPlane();
    avatar?.setEnabled(false);
    dock(true);
    frame(spawn);
    return () => {
      dock(false);
      if (visible && !avatar.isDisposed()) avatar.setEnabled(true);
      if (controller.camera !== camera || controller.play !== play || camera.isDisposed()) return;
      controller.clearSelectionView();
      controller.restoreReloadView(previous);
    };
  }, [spawn.id]);
}

function Variant({ label, value, update, disabled, error }) {
  return <div className="scene-variant">
    <IconButton size="small" aria-label={'Previous ' + label} disabled={disabled || !(Number(value) > 0)}
      onClick={() => update(Number(value) - 1)}><ChevronLeft /></IconButton>
    <TextField fullWidth type="number" size="small" label={label} value={value} disabled={disabled}
      error={error} inputProps={{ min: 0, max: 255 }} onChange={event => update(event.target.value)} />
    <IconButton size="small" aria-label={'Next ' + label} disabled={disabled || Number(value) >= 255}
      onClick={() => update(Number(value) + 1)}><ChevronRight /></IconButton>
  </div>;
}

export function Appearance({ spawn, original, draft, setDraft, invalid, panel }) {
  const [angle, setAngle] = useState(0);
  const [compare, setCompare] = useState(false);
  const [model, setModel] = useState(original);
  const queued = useMemo(() => {
    const npc = { ...original };
    for (const [key, value] of Object.entries(draft)) npc[key] = Number(value);
    return npc;
  }, [original, draft]);
  const point = useMemo(() => new Vector3(spawn.y, spawn.z, spawn.x), [spawn.x, spawn.y, spawn.z]);
  const status = useDraftActor(compare || (!panel.dirty && !angle) ? null : model,
    point, (Number(spawn.heading) + angle) % 512, spawn.id);
  const busy = panel.busy;
  const invalidCount = invalid.size;
  useCloseUp(spawn);
  useEffect(() => {
    if (!panel.dirty) setCompare(false);
  }, [panel.dirty]);
  useEffect(() => {
    if (invalidCount) return;
    const timer = setTimeout(() => setModel(queued), 160);
    return () => clearTimeout(timer);
  }, [queued, invalidCount]);
  const change = next => {
    setCompare(false);
    setDraft(prev => ({ ...prev, ...next }), Object.keys(next).join());
  };
  const race = races.find(r => r.id === queued.race) ?? { id: queued.race, name: 'Race' };
  const turn = delta => {
    setCompare(false);
    setAngle(value => (value + 512 + delta) % 512);
  };
  return <ScenePanelFrame {...panel} icon={FaceRetouchingNatural} title="Appearance"
    error={panel.error || (status === 'missing' && 'This model is unavailable in the current client.')}>
    <Stack spacing={1.6}>
      <Autocomplete options={races} size="small" disableClearable disabled={busy} value={race}
        componentsProps={{ popper: { sx: { zIndex: 200160 } } }} getOptionLabel={raceName}
        isOptionEqualToValue={(a, b) => a.id === b.id}
        renderInput={params => <TextField {...params} label="Race" />}
        onChange={(_, next) => {
          const gender = next[queued.gender] ? queued.gender : [2, 0, 1].find(id => next[id]);
          change({ race: next.id, gender });
        }} />
      <div className="scene-switch" role="group" aria-label="Gender">
        {sexes.map((name, gender) => <button key={name} type="button" aria-pressed={gender === queued.gender}
          disabled={busy} onClick={() => change({ gender })}>{name}</button>)}
      </div>
      <div className="scene-variants">
        {variants.map(([key, label]) => <Variant key={key} label={label} disabled={busy} error={invalid.has(key)}
          value={draft[key] ?? original[key] ?? 0} update={value => change({ [key]: value })} />)}
      </div>
      <Stack direction="row" spacing={2} alignItems="center" sx={{ pr: 1 }}>
        <TextField size="small" type="number" label="Size" inputProps={{ min: 0, step: 0.1 }}
          value={draft.size ?? original.size ?? 0} disabled={busy} error={invalid.has('size')}
          sx={{ width: 92, flexShrink: 0 }} onChange={event => change({ size: event.target.value })} />
        <Slider min={0} max={Math.max(16, original.size || 0)} step={0.1} aria-label="Model size"
          value={Number(queued.size) || 0} disabled={busy} onChange={(_, size) => change({ size })} />
      </Stack>
      <Stack direction="row" alignItems="center" spacing={0.5}>
        <IconButton title="Turn left" aria-label="Turn left" disabled={busy} onClick={() => turn(-64)}><RotateLeft /></IconButton>
        <IconButton title="Frame model" aria-label="Frame model" disabled={busy}
          onClick={() => frame(spawn, status === 'ready')}><CenterFocusStrong /></IconButton>
        <IconButton title="Turn right" aria-label="Turn right" disabled={busy} onClick={() => turn(64)}><RotateRight /></IconButton>
        <Button sx={{ ml: 'auto !important', textTransform: 'none' }} disabled={busy || !panel.dirty}
          aria-pressed={compare} onClick={() => setCompare(value => !value)}>{compare ? 'Show changes' : 'Show original'}</Button>
      </Stack>
      {status === 'loading' && <LinearProgress />}
    </Stack>
  </ScenePanelFrame>;
}
