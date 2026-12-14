import React, { useMemo, useState } from 'react';
import { Button, IconButton, LinearProgress, Slider, Stack, TextField } from '@mui/material';
import Radar from '@mui/icons-material/Radar';
import CropFree from '@mui/icons-material/CropFree';
import Restore from '@mui/icons-material/Restore';
import MyLocation from '@mui/icons-material/MyLocation';
import FaceRetouchingNatural from '@mui/icons-material/FaceRetouchingNatural';
import { useZoneContext } from '../../zone/zone-context';
import { gameController } from '../../../viewer/controllers/GameController';
import { spawnPreviewEntry } from '../../../viewer/helpers/spawnPlacement';
import { sceneName } from './scene-menu';
import { ScenePanelFrame } from './scene-panel';
import { Appearance } from './appearance';
import { footprintExtent, groundFor, useFootprints, radii, roamColor } from './footprints';
import { useGroundMarker } from './ground-marker';
import { BoundaryHandles } from './workspace/boundaries';

const panels = {
  ranges    : ['Aggro & assist', Radar],
  roam      : ['Roam area', CropFree],
  appearance: ['Appearance', FaceRetouchingNatural],
};

export function VisualProperties(props) {
  const { view, id, original, onClose, onSave, saving, problem, dirty, disabled, reload, setDraft } = props;
  const [title, icon] = panels[view];
  const panel = {
    title, icon, detail : (view === 'roam' ? 'Group #' : 'NPC #') + id, onClose, onSave, busy   : saving,
    history: props.history, dirty, disabled, error  : problem, actions: problem
      ? <Button onClick={reload}>Reload</Button>
      : <IconButton sx={{ mr: 'auto' }} size="small" title="Reset changes" aria-label="Reset changes"
        disabled={!dirty || saving} onClick={() => setDraft({})}><Restore /></IconButton>,
  };
  if (!original) {
    return <ScenePanelFrame {...panel}>{!problem && <LinearProgress />}</ScenePanelFrame>;
  }
  if (view === 'appearance') {
    return <Appearance {...props} panel={panel} />;
  }
  return <Boundaries {...props} panel={panel} />;
}

const fixed = n => Number(n.toFixed(2));
function Boundaries({ panel, view, spawn, original, draft, setDraft, invalid }) {
  const roam = view === 'roam';
  const [active, setActive] = useState(roam ? '' : radii[0].key);
  const [first, setFirst] = useState(null);
  const change = next => setDraft(prev => ({ ...prev, ...next }), Object.keys(next).join());
  const center = useMemo(() => groundFor(spawn), [spawn]);
  const data = { ...original, ...draft };
  const shapes = useMemo(() => {
    const value = key => Number(draft[key] ?? original[key]) || 0;
    return roam ? [{
      min_x: value('min_x'), max_x: value('max_x'), min_y: value('min_y'), max_y: value('max_y'), color: roamColor,
    }] : radii.map(item => ({ ...item, radius: Math.max(0, value(item.key)) }));
  }, [roam, draft, original]);
  useFootprints(center, shapes);
  useGroundMarker(first, 0);
  const pick = point => {
    if (!roam) {
      change({ [active]: Math.round(Math.hypot(point.x - center.x, point.z - center.z)) });
      return;
    }
    if (!first) {
      return setFirst(point);
    }
    const width = Math.abs(first.z - point.z);
    const height = Math.abs(first.x - point.x);
    if (width < 0.01 || height < 0.01) {
      return;
    }
    change({
      min_x: fixed(Math.min(first.z, point.z)), max_x: fixed(Math.max(first.z, point.z)),
      min_y: fixed(Math.min(first.x, point.x)), max_y: fixed(Math.max(first.x, point.x)),
      dist : Number(data.dist) > 0 ? data.dist : fixed(Math.min(width, height) / 2),
    });
    setFirst(null);
    setActive('');
  };
  const number = (key, label) => <TextField key={key} label={label} type="number" size="small"
    inputProps={{ step: 'any', min: key === 'dist' ? 0 : undefined }} fullWidth value={data[key] ?? 0}
    disabled={panel.busy} error={invalid.has(key)} onChange={e => change({ [key]: e.target.value })} />;
  return <ScenePanelFrame {...panel} onPoint={active ? pick : null} disabled={panel.disabled || !!first}>
    <Stack spacing={1.7}>
      <FootprintMap center={center} shapes={shapes} spawn={spawn} first={first} />
      {roam ? <>
        {!active && <BoundaryHandles kind="roam" row={shapes[0]} center={center} disabled={panel.busy}
          change={(values, token) => setDraft(prev => ({ ...prev, ...values }), token)} />}
        <div className="scene-switch">
          <button disabled={panel.busy} type="button" aria-pressed={!!active} onClick={() => {
            setFirst(null);
            setActive(active ? '' : 'corner');
          }}>{!active ? 'Draw on ground' : first ? 'Pick opposite corner' : 'Pick first corner'}</button>
          <button disabled={panel.busy} type="button" onClick={() => {
            setFirst(null);
            setActive('');
            change({ dist: 0, min_x: 0, max_x: 0, min_y: 0, max_y: 0 });
          }}>Clear area</button>
        </div>
        {['x', 'y'].map(axis => <Stack key={axis} direction="row" spacing={1.5}>
          {number(`min_${axis}`, `Min ${axis.toUpperCase()}`)}
          {number(`max_${axis}`, `Max ${axis.toUpperCase()}`)}
        </Stack>)}
        {number('dist', 'Roam distance')}
      </> : shapes.map(({ key, color, label, radius }) => (
        <Stack key={key} direction="row" alignItems="center" spacing={1.7}>
          <TextField type="number" size="small" label={label} value={data[key] ?? 0}
            inputProps={{ min: 0 }} sx={{ width: 92, flexShrink: 0 }}
            error={invalid.has(key)} disabled={panel.busy} onFocus={() => setActive(key)}
            onChange={e => change({ [key]: e.target.value })} />
          <Slider aria-label={`${label} radius`} value={radius} max={Math.max(150, original[key] || 0)}
            sx={{ color: `${color} !important` }} disabled={panel.busy}
            onChange={(_, value) => {
              setActive(key);
              change({ [key]: value });
            }} />
          <IconButton aria-pressed={active === key} disabled={panel.busy} aria-label={`Set ${label} on ground`}
            title={`Set ${label} on ground`} sx={active === key ? { color, bgcolor: `${color}24` } : {}}
            onClick={() => setActive(active === key ? '' : key)}><MyLocation /></IconButton>
        </Stack>
      ))}
    </Stack>
  </ScenePanelFrame>;
}

// The floor can be hidden by a wall in a dungeon. Keep the entire extent
// visible here, including nearby spawn points on the same level.
function FootprintMap({ center, shapes, spawn, first }) {
  const { spawns } = useZoneContext();
  const actors = gameController.SpawnController.spawns;
  const player = gameController.CameraController.play?.player.feet;
  const scale = 58 / Math.max(8, first ? Math.max(Math.abs(first.z - center.z), Math.abs(first.x - center.x)) : 0,
    footprintExtent(center, shapes));
  const x = value => (center.z - value) * scale;
  const y = value => (center.x - value) * scale;
  return <svg viewBox="-150 -68 300 136" role="img" aria-label="Spawn area" className="scene-map">
    <path stroke="#aac9f21e" d="M-150 0h300M0 -68V68M-75 -68V68M75 -68V68M-150 -34h300M-150 34h300" />
    {shapes.map(({ radius, color, min_x, max_x, min_y, max_y }, i) => radius !== undefined
      ? <circle key={color} r={radius * scale} stroke={color} fill={color} fillOpacity=".09" strokeWidth="1.6"
        strokeDasharray={i && shapes[0].radius === radius ? '6 6' : undefined} />
      : min_x < max_x && min_y < max_y && <rect key={color} x={x(max_x)} y={y(max_y)}
        width={(max_x - min_x) * scale} height={(max_y - min_y) * scale} stroke={color} fill={color} fillOpacity=".12" />)}
    {spawns.map(row => row.id !== spawn.id && Math.abs(row.z - center.y) < 12 &&
      Math.abs(x(row.x)) < 148 && Math.abs(y(row.y)) < 66 &&
      <circle key={row.id} r="2" cx={x(row.x)} cy={y(row.y)} fill="#b5c7dc">
        <title>{sceneName(spawnPreviewEntry(row.spawnentries, actors[row.id]?.spawnEntry?.npcTypeId)?.npc_type)}</title>
      </circle>)}
    {player && <circle cx={x(player.z)} cy={y(player.x)} r="3.5" fill="#83f49c"><title>You</title></circle>}
    {first && <circle cx={x(first.z)} cy={y(first.x)} r="3" fill={roamColor} />}
    <path d="M0 -6L5 0L0 6L-5 0Z" stroke="#332408" fill="#ffda80" />
    <text x="-136" y="-45" fill="#d4be89" fontSize="13" textAnchor="middle">N</text>
  </svg>;
}
