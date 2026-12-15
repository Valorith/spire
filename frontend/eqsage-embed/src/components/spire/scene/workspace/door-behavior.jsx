import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, Autocomplete, Button, IconButton, Slider, Stack, TextField } from '@mui/material';
import Link from '@mui/icons-material/Link';
import CenterFocusStrong from '@mui/icons-material/CenterFocusStrong';
import NearMe from '@mui/icons-material/NearMe';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { useMainContext } from '../../../main/context';
import { useZoneContext } from '../../../zone/zone-context';
import { useAlertContext } from '../../../../context/alerts';
import { gameController } from '../../../../viewer/controllers/GameController';
import { doorChain, hinge, indexDoors, teleport } from '../../../../viewer/helpers/doorLinks';
import { doorEdits } from '../../door-edits';
import { editRejectionMessage } from '../../record-edit';
import { ScenePanel } from '../scene-panel';
import { useDraftHistory } from '../draft-history';
import { arrows, guide } from './route-guide';
import { entityPoint } from './layout';
import { useLayoutWrites } from './use-layout-writes';
import { Destination } from './destination';

const name = row => '#' + row.doorid + ' · ' + row.name;
const guard = ['zone', 'version', 'name', 'doorid', 'opentype', 'triggerdoor', 'triggertype'];
const swing = (base, arm, angle) => new Vector3(
  base.x + arm.x * Math.cos(angle) + arm.z * Math.sin(angle), base.y,
  base.z + arm.z * Math.cos(angle) - arm.x * Math.sin(angle));

function Hinge({ row, angle, mesh, links }) {
  const { ZoneController: zone } = gameController;
  useLayoutEffect(() => {
    const lines = [];
    let from = entityPoint('door', row);
    for (const link of links) {
      const to = entityPoint('door', link);
      const lift = new Vector3(0, 2, 0);
      lines.push(...arrows(from.add(lift), to.add(lift)));
      from = to;
    }
    return guide(zone.scene, 'door-links', lines, '#72e4ff');
  }, [zone, row, links]);
  useLayoutEffect(() => {
    if (!mesh || mesh.isDisposed()) return;
    const cancel = zone.highlightDoor(mesh);
    if (!hinge(row)) return cancel;
    const yaw = mesh.rotation.y;
    mesh.computeWorldMatrix(true);
    const pivot = mesh.position.clone();
    pivot.y = mesh.getBoundingInfo().boundingBox.minimumWorld.y + 0.18;
    const arm = mesh.getBoundingInfo().boundingBox.centerWorld.subtract(pivot).scale(2);
    const path = Array.from({ length: 33 }, (_, i) => swing(pivot, arm, Math.PI * (i - 16) / 32));
    const remove = guide(zone.scene, 'door-hinge', [path, [path[0], pivot, path[32]],
      [pivot, swing(pivot, arm, Math.PI * angle / 180)]]);
    mesh.rotation.y = yaw + Math.PI * angle / 180;
    mesh.computeWorldMatrix(true);
    return () => {
      cancel?.();
      remove?.();
      if (!mesh.isDisposed()) {
        mesh.rotation.y = yaw;
        mesh.computeWorldMatrix(true);
      }
    };
  }, [zone, mesh, angle, row]);
  return null;
}

export function DoorBehavior({ id, locations, session, close }) {
  const { doors } = useZoneContext();
  const { zones, selectedZone } = useMainContext();
  const { openAlert } = useAlertContext();
  const { ZoneController: zone, CameraController: camera, canvas } = gameController;
  const { save } = useLayoutWrites(locations);
  useLayoutEffect(() => session?.editDoors(), [session]);
  const [original] = useState(() => doorEdits(zone.doorNode).draft(doors.find(d => d.id === id)));
  const history = useDraftHistory({});
  const [angle, setAngle] = useState(0);
  const [linking, setLinking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const committing = useRef(false);
  const row = useMemo(() => ({ ...original, ...history.value }), [original, history.value]);
  const numbers = useMemo(() => indexDoors(doors), [doors]);
  const target = numbers.get(row.triggerdoor);
  const options = [...numbers.values()].filter(d => d && d.id !== id && d.doorid > 0 && d.doorid <= 255);
  const { links, problem } = useMemo(() => doorChain(row, numbers), [row, numbers]);
  const mesh = zone.doorNode?.getChildren().find(m => m.dataReference?.id === id);
  const change = (fields, key) => history.set(prev => ({ ...prev, ...fields }), key);
  const link = door => {
    setLinking(false);
    change({ triggerdoor: door?.doorid ?? 0, triggertype: door?.triggertype === 255 ? 1 :
      (!door && row.triggertype === 1 ? 0 : row.triggertype) });
  };
  const focus = d => camera.focusPlacement(entityPoint('door', d), {
    panelWidth: 360, minDistance: 10, mesh: zone.doorNode?.getChildren().find(m => m.dataReference?.id === d.id),
  });
  useEffect(() => {
    if (!linking) return;
    const pick = e => {
      if (e.button || !e.isPrimary) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const rect = canvas.getBoundingClientRect();
      const ray = zone.scene.createPickingRay(e.clientX - rect.left, e.clientY - rect.top, null, zone.scene.activeCamera);
      const picked = zone.pickVisibleSurface(ray)?.pickedMesh;
      const next = picked?.parent === zone.doorNode && options.find(d => d.id === picked.dataReference?.id);
      if (next) link(next);
      else openAlert('Choose another door with a unique number', 'warning');
    };
    window.addEventListener('pointerdown', onPointer, true);
    function onPointer(e) { if (e.target === canvas) pick(e); }
    return () => window.removeEventListener('pointerdown', onPointer, true);
  }, [canvas, zone, linking, options, openAlert, row]);

  const { pair, ...draft } = history.value;
  const updates = [];
  const prepare = (door, fields) => {
    const changes = Object.fromEntries(Object.entries(fields).filter(([k, v]) => v !== door[k]));
    if (!Object.keys(changes).length) return changes;
    const expected = Object.fromEntries([...guard, ...Object.keys(changes)].map(k => [k, door[k] ?? null]));
    updates.push({ resource: 'door', id: door.id, expected, changes });
    return changes;
  };
  const changes = prepare(original, draft);
  if (teleport(row) && pair) {
    const { point, original: back } = pair;
    prepare(back, { opentype: teleport(back) ? back.opentype : 57, dest_zone: selectedZone.short_name,
      dest_instance: 0, dest_x: point.x, dest_y: point.y, dest_z: point.z, dest_heading: point.heading });
  }
  const dirty = updates.length > 0;
  const invalid = !!(problem && ('triggerdoor' in changes || 'triggertype' in changes)) ||
    (teleport(row) && !zones.some(z => z.short_name === row.dest_zone) && row.dest_zone !== selectedZone.short_name &&
      ('opentype' in changes || 'dest_zone' in changes));
  const commit = async () => {
    if (committing.current || invalid || !dirty) return;
    committing.current = true;
    setBusy(true);
    setError('');
    setAngle(0);
    try {
      await save(updates, pair && teleport(row) ? name(row) + ' ↔ ' + name(pair.original) : name(row), () => {});
      openAlert('Saved ' + name(row));
      close();
    } catch (err) {
      setError(editRejectionMessage(err, 'Could not update door') || 'Save unconfirmed. Reload to check the door.');
    } finally {
      setBusy(false);
      committing.current = false;
    }
  };
  return <ScenePanel title="Door behavior" icon={Link} detail={'#' + row.doorid} error={error} history={history}
    busy={busy} dirty={dirty} onSave={commit} disabled={invalid || linking}
    onClose={() => linking ? setLinking(false) : close()} closeText={linking ? 'Stop linking' : 'Cancel'}>
    {!busy && <Hinge {...{ row, mesh, angle, links }} />}
    <Stack spacing={1.25}>
      <div className="scene-route"><strong>{row.name}</strong>
        <IconButton aria-label="Frame door" onClick={() => focus(row)}><CenterFocusStrong /></IconButton>
      </div>
      <div className="scene-switch" role="group" aria-label="Door operation">
        {[[0, 'Hinged'], [57, 'Portal'], [58, 'Portal 58']].map(([type, label]) =>
          <button key={type} type="button" disabled={busy} aria-pressed={type ? row.opentype === type : hinge(row)}
            onClick={() => change({ opentype: !type && hinge(original) ? original.opentype : type })}>{label}</button>)}
        {![0,6,57,58].includes(original.opentype) && <button type="button" disabled={busy}
          aria-pressed={row.opentype === original.opentype} onClick={() => change({ opentype: original.opentype })}>
          Type {original.opentype}</button>}
      </div>
      {hinge(row) && mesh && <div className="door-motion">
        <span>Swing</span>
        <Slider aria-label="Preview swing" min={-90} max={90} value={angle} disabled={busy} onChange={(_, a) => setAngle(a)} />
        <button type="button" title="Reset swing" onClick={() => setAngle(0)}>{angle}°</button>
      </div>}
      <div className="scene-switch">
        <button type="button" disabled={busy} aria-pressed={!row.disable_timer}
          onClick={() => change({ disable_timer: 0 })}>Auto close</button>
        <button type="button" disabled={busy} aria-pressed={!!row.disable_timer}
          onClick={() => change({ disable_timer: 1 })}>Stay open</button>
      </div>
      {!row.disable_timer && <div className="door-motion">
        <span>Delay</span>
        <Slider aria-label="Close delay" min={0} max={Math.max(30000, row.close_timer_ms || 0)}
          step={250} value={row.close_timer_ms || 0} disabled={busy} onChange={(_, v) => change({ close_timer_ms: v }, 'delay')} />
        <span>{row.close_timer_ms ? row.close_timer_ms / 1000 + 's' : 'Default'}</span>
      </div>}
      <Stack direction="row" alignItems="center" spacing={0.5}>
        <Autocomplete fullWidth size="small" options={options} getOptionLabel={name} value={target ?? null} disabled={busy}
          componentsProps={{ popper: { sx: { zIndex: 200160 } } }}
          onChange={(_, d) => link(d)} renderInput={params => <TextField {...params} label="Linked door" />} />
        {target && <IconButton aria-label="Frame linked door" onClick={() => focus(target)}><CenterFocusStrong /></IconButton>}
        <IconButton color={linking ? 'primary' : 'default'} disabled={busy} title="Link in scene" aria-label="Link in scene"
          aria-pressed={linking} onClick={() => setLinking(v => !v)}><NearMe /></IconButton>
      </Stack>
      {linking && <Button variant="outlined" onClick={() => setLinking(false)}>Pick another door · Cancel</Button>}
      <div className="scene-switch" role="group" aria-label="Trigger behavior">
        {[[0, 'Normal'], [1, 'Trigger'], [255, 'Trigger only']].map(([value, label]) =>
          <button key={value} type="button" disabled={busy} aria-pressed={row.triggertype === value}
            onClick={() => change({ triggertype: value })}>{label}</button>)}
      </div>
      {problem && <Alert severity="warning">{problem}
        <Button onClick={() => link(null)} disabled={busy}>Unlink</Button></Alert>}
      {teleport(row) && <Destination {...{ row, zones, selectedZone, change, busy }} />}
    </Stack>
  </ScenePanel>;
}
