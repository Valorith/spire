import React, { useEffect, useMemo, useState } from 'react';
import { Button, IconButton, LinearProgress, Stack, TextField } from '@mui/material';
import FactCheckOutlined from '@mui/icons-material/FactCheckOutlined';
import EditOutlined from '@mui/icons-material/EditOutlined';
import CenterFocusStrong from '@mui/icons-material/CenterFocusStrong';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Ray } from '@babylonjs/core/Culling/ray.core.js';
import { gameController } from '../../../../viewer/controllers/GameController';
import { useZoneContext } from '../../../zone/zone-context';
import { useMainContext } from '../../../main/context';
import { ScenePanelFrame } from '../scene-panel';
import { Pins } from '../zone-finder';
import { collectTargets } from './selection';
import { recordKey, entityPoint } from './layout';
import { legIssue, waypoint } from './route-guide';
import { checkScene, issue, layerNames } from './scene-checks.js';

function* geometry(spawns, zone) {
  const seen = new Set();
  const terrain = [...zone.terrainMeshes];
  const surfaces = zone.getSurfaceMeshes(null, true);
  for (const row of spawns) {
    const point = entityPoint('npc', row);
    if (!point) continue;
    const hit = zone.pickVisibleSurface(new Ray(point.add(new Vector3(0, 3, 0)), Vector3.Down(), 83), terrain);
    yield hit && hit.distance <= 15 ? null : issue('npc', row,
      hit ? Math.round(hit.distance - 3) + ' above terrain' : 'No nearby terrain below', 'layout', 'Review');
    if (!row.pathgrid || seen.has(row.pathgrid)) continue;
    seen.add(row.pathgrid);
    const path = [...(row.grid || [])].sort((a,b) => a.number - b.number);
    for (let i = 1; i < path.length; i++) {
      const a = waypoint(path[i - 1]), b = waypoint(path[i]);
      const text = legIssue(a, b, zone, surfaces);
      yield text ? issue('npc', row, text + ' · waypoint ' + path[i].number, 'patrol', 'Review', Vector3.Center(a, b)) : null;
    }
  }
}

// Avoid blocking input while testing large, merged meshes. A stale scan is
// discarded if the user closes the panel or the scene changes.
function useTerrainCheck(spawns) {
  const [status, set] = useState('idle');
  const [issues, display] = useState([]);
  const zone = gameController.ZoneController;
  const scene = zone.scene;
  useEffect(() => {
    if (status !== 'scanning') return;
    const check = geometry(spawns, zone);
    const rows = [];
    let frame;
    const step = () => {
      if (scene.isDisposed || zone.scene !== scene) return;
      const end = performance.now() + 6;
      do {
        const { value, done } = check.next();
        if (done) {
          display(rows);
          set('complete');
          return;
        }
        if (value) rows.push(value);
      } while (performance.now() < end);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [status, scene, zone, spawns]);
  return { issues, status, toggle() {
    display([]);
    set(status === 'scanning' ? 'idle' : 'scanning');
  } };
}

function focus(entry) {
  if (!entry.point) return;
  const { x, y, z } = entry.point;
  gameController.CameraController.focusPlacement(new Vector3(x, y, z), { panelWidth: 380, minDistance: 8 });
}

export function SceneChecks({ locations, close, edit }) {
  const { selectedZone, zones } = useMainContext();
  const { spawns, doors, recordLoad } = useZoneContext();
  const [filter, setFilter] = useState('All');
  const [text, setText] = useState('');
  const [count, setCount] = useState(40);
  const [active, highlight] = useState(null);
  const scan = useTerrainCheck(spawns);
  const rows = useMemo(() => {
    const models = new Set(collectTargets(spawns, doors, locations)
      .filter(t => t.mesh && !t.mesh.isDisposed() && !t.mesh.metadata?.workspaceMarker).map(recordKey));
    return checkScene({ spawns, doors, locations, zones: [...zones, selectedZone], failures: recordLoad?.failures,
      waypointsLoaded: recordLoad?.waypointsLoaded,
      missing: gameController.SpawnController.missingSpawnMarkers, models }).concat(scan.issues);
  }, [spawns, doors, zones, selectedZone, locations.trap, locations.zonePoint, locations.object, locations.groundSpawn,
    locations.ready.object, locations.ready.groundSpawn, recordLoad, scan.issues]);
  const matches = useMemo(() => {
    const term = text.toLowerCase().trim();
    return rows.filter(r => (filter === 'All' || filter === r.section) &&
      [r.title, layerNames[r.kind], r.reason, String(r.record.id)].some(s => s.toLowerCase().includes(term)));
  }, [rows, filter, text]);
  const pins = useMemo(() => {
    const first = matches.find(r => r.key === active);
    return [first, ...matches.filter(r => r !== first)].filter(r => r?.point).slice(0, 30);
  }, [matches, active]);
  const select = entry => { highlight(entry.key); focus(entry); };
  const loading = ['trap','zonePoint','object','groundSpawn'].some(k =>
    !locations.failed[k] && (!locations[k] || locations.ready[k] === false));
  const incomplete = [...(recordLoad?.failures || []), ...Object.keys(locations.failed)
    .filter(k => locations.failed[k]).map(k => layerNames[k])];
  return <>
    <Pins rows={pins} active={active} select={select} highlight={highlight} />
    <ScenePanelFrame title="Scene checks" icon={FactCheckOutlined} detail={matches.length.toString()}
      onClose={close} error={incomplete.length ? 'Unavailable · ' + incomplete.join(', ') : ''}
      actions={<Button disabled={!spawns.length} onClick={() => { setFilter('All'); scan.toggle(); }}>
        {scan.status === 'scanning' ? 'Cancel scan' : scan.status === 'complete' ? 'Scan again' : 'Check terrain'}
      </Button>}>
      <Stack spacing={1}>
        <TextField size="small" label="Search issues" value={text} onChange={e => setText(e.target.value)} />
        <div className="scene-switch">
          {['All', 'Records', 'Models', 'Review'].map(label => <button key={label} type="button"
            aria-pressed={filter === label} onClick={() => setFilter(label)}>{label}</button>)}
        </div>
        {(loading || scan.status === 'scanning') && <LinearProgress />}
        {!matches.length && !loading && scan.status !== 'scanning' && <span>
          {rows.length ? 'No matches' : 'No issues found in loaded records'}</span>}
        {matches.slice(0, count).map(entry => <div key={entry.key} className="scene-issue" data-active={entry.key === active}
          onPointerEnter={() => highlight(entry.key)} onPointerLeave={() => highlight(null)}>
          <button type="button" disabled={!entry.point} onClick={() => select(entry)}
            title={entry.point ? 'Focus in scene' : undefined}>
            <span>{entry.title}</span>
            <span>{entry.reason}</span>
            {entry.point && <CenterFocusStrong />}
          </button>
          <IconButton aria-label={'Edit ' + entry.title} onClick={() => edit(entry)}><EditOutlined /></IconButton>
        </div>)}
        {matches.length > count && <Button onClick={() => setCount(v => v + 40)}>Show more</Button>}
      </Stack>
    </ScenePanelFrame>
  </>;
}
