import React, { useMemo, useRef, useState } from 'react';
import { Button, Checkbox, FormControlLabel, IconButton, Slider, Stack } from '@mui/material';
import Route from '@mui/icons-material/Route';
import PlayArrow from '@mui/icons-material/PlayArrow';
import DeleteOutline from '@mui/icons-material/DeleteOutline';
import CenterFocusStrong from '@mui/icons-material/CenterFocusStrong';
import { useMainContext } from '../../../main/context';
import { useZoneContext } from '../../../zone/zone-context';
import { useAlertContext } from '../../../../context/alerts';
import { gameController } from '../../../../viewer/controllers/GameController';
import { useDiscardGuard } from '../../provider';
import { gridEditor } from '../../nav-bar/spawn-nav/grid-edits';
import { committedSpawn, PositionSaveFailed } from '../../nav-bar/spawn-nav/spawn-edits';
import { publishGrid } from '../../nav-bar/spawn-nav/spawn-grid';
import { editRejectionMessage } from '../../record-edit';
import { ScenePanelFrame } from '../scene-panel';
import { useDraftHistory } from '../draft-history';
import { project } from '../library/transform-handles';
import { ProjectedHandle } from './boundaries';
import { useRouteGuide, waypoint } from './route-guide';

const coords = p => ({ x: p.z, y: p.x, z: p.y });

function nearLeg(legs, point) {
  const screen = project(point);
  if (!screen) return;
  let best = 10, index;
  for (const leg of legs) {
    const a = project(leg.a), b = project(leg.b);
    if (!a || !b) continue;
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = ((screen.x - a.x) * dx + (screen.y - a.y) * dy) / (dx * dx + dy * dy);
    if (!(t > 0.05 && t < 0.95)) continue;
    const distance = Math.hypot(screen.x - a.x - t * dx, screen.y - a.y - t * dy);
    if (distance < best) {
      best = distance;
      index = leg.index;
    }
  }
  return index;
}

export function RouteSketch({ spawn, npc, path, close, saved, Player }) {
  const { Spire, selectedZone } = useMainContext();
  const { spawns, setSpawns, flushSpawn, trackEdit } = useZoneContext();
  const { openAlert } = useAlertContext();
  const { CameraController: camera, SpawnController: actors } = gameController;
  const [initial] = useState(() => (path?.points || []).map(p => ({ ...p, source: p.number })));
  const history = useDraftHistory(initial);
  const [selected, select] = useState(0);
  const [playing, play] = useState(false);
  const [shared, setShared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const committing = useRef(false);
  const points = history.value;
  const index = Math.max(0, Math.min(selected, points.length - 1));
  const point = points[index];
  const dirty = initial !== points;
  const others = spawn.pathgrid ? spawns.filter(s => s.id !== spawn.id && s.pathgrid === spawn.pathgrid).length : 0;
  const canLeave = useDiscardGuard('route', dirty, busy);
  const route = useMemo(() => ({ grid: path?.grid ?? { type: 0 }, points: points.map((p, i) =>
    ({ ...p, number: (initial[0]?.number === 0 ? 0 : 1) + i })) }), [path, points, initial]);
  const legs = useRouteGuide(points, route.grid.type === 0);
  const append = (p, i = points.length) => {
    if (playing || busy || points.length >= 512) return;
    const next = points.slice();
    next.splice(i, 0, { ...coords(p), heading: -1, pause: 0, centerpoint: 0 });
    history.set(next);
    select(i);
  };
  const change = (i, fields, token) => history.set(old =>
    old.map((p, n) => n !== i ? p : { ...p, ...fields }), token);
  const focus = i => {
    select(i);
    camera.focusPlacement(waypoint(points[i]), { panelWidth: 360, minDistance: 8 });
  };
  const save = async () => {
    if (committing.current || busy || !dirty || !points.length || (others && !shared)) return;
    committing.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await trackEdit((async () => {
        const current = await committedSpawn(spawn, flushSpawn);
        return gridEditor(Spire, Number(selectedZone.zoneidnumber)).draw(current, path, points);
      })());
      publishGrid(setSpawns, actors, spawn.id, result);
      openAlert('Saved ' + points.length + ' waypoints');
      saved();
    } catch (err) {
      setError(err instanceof PositionSaveFailed ? err.message :
        editRejectionMessage(err, 'Could not save the route.') || 'Save unconfirmed. Reopen the patrol to check the route.');
    } finally {
      committing.current = false;
      setBusy(false);
    }
  };
  const cancel = async () => {
    if (playing) play(false);
    else if (await canLeave()) close();
  };
  return <ScenePanelFrame title={playing ? 'Walk route' : 'Draw route'} icon={Route} busy={busy} error={error}
    closeText="Back" onClose={cancel} history={playing ? undefined : history} dirty={dirty}
    onPoint={playing ? undefined : p => append(p, nearLeg(legs, p))}
    disabled={!points.length || (!!others && !shared)} onSave={playing ? null : save}
    actions={!playing && <Button startIcon={<PlayArrow />} disabled={busy || !npc || points.length < 2}
      onClick={() => play(true)}>Preview</Button>}>
    {playing ? <Player path={route} spawn={spawn} npc={npc} /> : <>
      {points.map((p, i) => <ProjectedHandle key={i} label={'Move waypoint ' + (i + 1)}
        point={waypoint(p)} className="sage-grip sage-route-node" color="#ffda85"
        disabled={busy} terrain aria-pressed={i === index} onStart={() => select(i)}
        onClick={() => select(i)} onChange={(v, token) => change(i, coords(v), token)}>{i + 1}</ProjectedHandle>)}
      {legs.map(({ center, index: i, a, b }) => a.subtract(b).length() > 3 &&
        <ProjectedHandle key={i} label={'Insert after waypoint ' + i} className="sage-grip sage-route-add"
          point={center} color="#ffe19c" disabled={busy || points.length >= 512} onClick={() => append(center, i)}>+</ProjectedHandle>)}
      <Stack spacing={1} className="route-draft">
        <div className="route-numbers">
          {points.map((p, i) => <button key={i} type="button" disabled={busy}
            aria-label={'Select waypoint ' + (i + 1)} aria-pressed={i === index}
            onClick={() => select(i)} onDoubleClick={() => focus(i)}>{i + 1}</button>)}
          <Button size="small" disabled={busy || points.length >= 512}
            onClick={() => append(waypoint(spawn))}>+ Spawn</Button>
        </div>
        {point && <>
          <div className="scene-route">
            <strong>Pause · {point.pause}s</strong>
            <IconButton disabled={busy} aria-label="Frame waypoint" onClick={() => focus(index)}><CenterFocusStrong /></IconButton>
            <IconButton disabled={busy} aria-label="Remove waypoint" onClick={() => {
              history.set(points.filter((_, i) => i !== index));
              select(Math.max(0, index - 1));
            }}><DeleteOutline /></IconButton>
          </div>
          <Slider aria-label="Waypoint pause" min={0} max={Math.max(60, point.pause)} value={point.pause}
            disabled={busy} onChange={(_, pause) => change(index, { pause }, 'pause' + index)} />
          <div className="scene-route">
            <span>Facing</span>
            <Button size="small" variant={point.heading === -1 ? 'contained' : 'outlined'} disabled={busy}
              onClick={() => change(index, { heading: -1 })}>Auto</Button>
            {point.heading >= 0 && <span>{Math.round(point.heading * 360 / 512)}°</span>}
          </div>
          <Slider aria-label="Waypoint facing" min={0} max={511} value={Math.max(0, point.heading)} disabled={busy}
            onChange={(_, heading) => change(index, { heading }, 'facing' + index)} />
        </>}
        {legs.filter(l => l.issue).map(l => <Button key={l.index} color="warning" onClick={() => focus(l.index - 1)}>
          {l.index} → {l.index % points.length + 1} · {l.issue}
        </Button>)}
        {!!others && <FormControlLabel label={'Change route for all ' + (others + 1) + ' spawns'}
          control={<Checkbox checked={shared} disabled={busy} onChange={(_, v) => setShared(v)} />} />}
      </Stack>
    </>}
  </ScenePanelFrame>;
}
