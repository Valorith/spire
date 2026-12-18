import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Ray } from '@babylonjs/core/Culling/ray.core.js';
import South from '@mui/icons-material/South';
import Visibility from '@mui/icons-material/Visibility';
import { sceneView } from '../../../../viewer/helpers/sceneVisibility';
import { useView } from './visibility';
import { Reuse, templateSelection } from './templates';
import { previewCopies, useCopySelection } from './copy';
import { useZoneContext } from '../../../zone/zone-context';
import { useAlertContext } from '../../../../context/alerts';
import { gameController } from '../../../../viewer/controllers/GameController';
import { spawnYaw, spawnHeadingForDirection } from '../../../../viewer/helpers/spawnPlacement';
import { hasScenePopup, isEditingText } from '../../../../viewer/common/shortcuts';
import { useDiscardGuard } from '../../provider';
import { editRejectionMessage } from '../../record-edit';
import { groundCenter, moveGroundSpawn } from '../../drawers/ground-spawn';
import { useDraftHistory } from '../draft-history';
import { useGroundMarker } from '../ground-marker';
import { TransformHandles } from '../library/transform-handles';
import { PlacementToolbar } from '../library/placement-toolbar';
import { sceneName } from '../scene-menu';
import { arrange, initialLayout, layoutPositions, layoutRows, recordKey } from './layout';
import { collectTargets, listenForSelection, previewSelection, refFor, resolveTargets } from './selection';
import { BoundaryHandles, ProjectedHandle } from './boundaries';
import { useLayoutWrites } from './use-layout-writes';

function floor(point) {
  const zone = gameController.ZoneController;
  const from = point.add(new Vector3(0, 1.2, 0));
  const hit = zone.pickVisibleSurface(new Ray(from, Vector3.Down(), 5000), [...zone.terrainMeshes]);
  return hit?.pickedPoint?.y;
}

function Options({ items, pose, origin, change, set, busy, dirty, duplicate, copy, link, setLink }) {
  const { isolated } = useView();
  const isolate = () => sceneView(gameController.ZoneController.scene)
    .set({ isolated: isolated ? null : new Set(items.map(recordKey)) });
  const [item] = items;
  const common = items.every(i => i.kind === item.kind);
  const data = { ...item.row, ...pose.values };
  const slider = (key, name, min, max, step = 1, suffix = '') => {
    const mixed = !Object.hasOwn(pose.values, key) && items.some(i => i.row[key] !== data[key]);
    // The server treats zero as an unconditional trap. Keep its stored
    // sentinel when returning to full chance, even after a slider drag.
    const trap = item.kind === 'trap' && key === 'chance';
    const value = trap && data.chance === 0 ? 100 : data[key] ?? min;
    return <label>{name}<input type="range" aria-label={name} min={min} max={Math.max(max, value)}
      step={step} value={value} disabled={busy} onChange={e => {
        const next = e.target.valueAsNumber;
        change({ [key]: trap && item.row.chance === 0 && next === 100 ? 0 : next }, key);
      }} />
      <output>{mixed ? '—' : value + suffix}</output></label>;
  };
  const group = items.length > 1;
  const form = (action, axis) => set(arrange(items, pose, origin, action, axis, floor));
  return <div className="layout-options">
    {!copy && <Reuse items={items} duplicate={duplicate} disabled={busy || dirty} />}
    <button type="button" disabled={busy} aria-pressed={!!isolated} title="Isolate selection"
      aria-label="Isolate selection" onClick={isolate}><Visibility /></button>
    <button disabled={busy} type="button" title="Set on ground" aria-label="Set on ground"
      onClick={() => form('floor')}><South /></button>
    {group && <>
      {['z','x'].map((axis, i) => <React.Fragment key={axis}>
        <button type="button" disabled={busy} onClick={() => form('align', axis)}>Align {'XY'[i]}</button>
        {items.length > 2 && <button type="button" disabled={busy}
          onClick={() => form('distribute', axis)}>Space {'XY'[i]}</button>}
      </React.Fragment>)}
      <button disabled={busy} type="button" onClick={() => set({ ...pose, face: item.row.heading ?? 0 })}>
        Match facing
      </button>
    </>}
    {copy && !copy.uniqueNpc && items.some(item => item.kind === 'npc') && <label>
      <input type="checkbox" checked={link} disabled={busy} onChange={e => setLink(e.target.checked)} />
      Share original spawn groups
    </label>}
    {!copy && <>
      {common && item.kind === 'npc' && <>
        {!group && <button type="button" disabled={busy} onClick={() => {
          const here = gameController.CameraController.camera.position.subtract(pose.point);
          set({ ...pose, heading: spawnHeadingForDirection(here.z, here.x) });
        }}>Face me</button>}
        {slider('respawntime', 'Respawn', 0, 1800, 1, 's')}
      </>}
      {common && item.kind === 'door' && <>
        {slider('close_timer_ms', 'Close', 0, 15000, 100, 'ms')}
        <button type="button" disabled={busy} aria-pressed={!!data.disable_timer}
          onClick={() => change({ disable_timer: Number(!data.disable_timer) })}>Stay open</button>
      </>}
      {common && item.kind === 'groundSpawn' && <>
        {slider('respawn_timer', 'Respawn', 0, 1800, 1, 's')}
        {slider('max_allowed', 'Quantity', 1, 100)}
      </>}
      {item.kind === 'trap' && !group && <>
        {slider('chance', 'Chance', 1, 100, 1, '%')}
        {slider('radius', 'Radius', 0.1, 60, 0.1)}
        {slider('maxzdiff', 'Height', 0, 60, 0.1)}
      </>}
      {item.kind === 'zonePoint' && !group && !!data.is_virtual && <>
        {slider('width', 'Width', 1, 100)}
        {slider('height', 'Height', 1, 100)}
      </>}
      {item.kind === 'object' && !group && item.row.type === 0 &&
        <label>Incline<input type="range" min={Math.min(-256, pose.incline)} max={Math.max(256, pose.incline)}
          disabled={busy} aria-label="Object incline" value={pose.incline}
          onChange={e => set({ ...pose, incline: e.target.valueAsNumber }, 'incline')} />
        <output>{Math.round(pose.incline * 360 / 512)}°</output></label>}
    </>}
  </div>;
}

function SelectionMark({ item }) {
  return <ProjectedHandle color="#ffd887" point={item.point} label={'Selected ' + item.kind + ' #' + item.row.id}
    className="sage-grip sage-selected" tabIndex={-1} />;
}

const title = item => item.kind === 'npc' ? sceneName(item.npc) : ({
  trap: 'Trap', zonePoint: 'Zone point', groundSpawn: 'Ground item',
  door: item.row.name, object: item.row.display_name || item.row.objectname,
})[item.kind] + ' #' + item.row.id;

function Transform({ initialMode, selection, locations, session, close, select, duplicate, copy, template }) {
  const { spawns, doors, placementWarning } = useZoneContext();
  const { openAlert } = useAlertContext();
  const { canvas, ZoneController: zone, CameraController: camera } = gameController;
  const { save } = useLayoutWrites(locations);
  const saveCopy = useCopySelection(locations, template);
  const [link, setLink] = useState(false);
  const [models, report] = useState({});
  const [origin] = useState(() => {
    const layout = initialLayout(selection);
    if (copy) layout.entry = { ...layout.entry, kind: 'layout', scalable: false };
    return layout;
  });
  const history = useDraftHistory(() => {
    if (!copy) return origin;
    if (copy.point) return { ...origin, point: copy.point, heading: copy.heading ?? origin.heading };
    const point = origin.point.add(new Vector3(5, 0, 0));
    const offsets = selection.map(item => {
      const offset = item.point.subtract(origin.point);
      if (item.actor) {
        const here = gameController.SpawnController.getSpawnGroundY(item.actor);
        const destination = floor(point.add(offset));
        if (Number.isFinite(destination) && Math.abs(here - destination) < 4) offset.y = destination - point.y;
      }
      return offset;
    });
    if (offsets.length === 1) return { ...origin, point: point.add(offsets[0]) };
    return { ...origin, point, offsets };
  });
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState(0);
  const [mode, setMode] = useState(() => {
    if (initialMode === 'scale' && origin.entry.scalable) return 'scale';
    if (initialMode === 'rotate' && origin.entry.rotatable) return 'rotate';
    return 'move';
  });
  const [snap, setSnap] = useState(false);
  const [details, setDetails] = useState(false);
  const [shared, setShared] = useState(false);
  const [error, setError] = useState('');
  const reportInvalid = useCallback((_, active) => setInvalid(n => n + (active ? 1 : -1)), []);
  const gesture = useRef(null);
  const transforms = useRef();
  const saving = useRef(false);
  const pose = preview ?? history.value;
  const next = layoutPositions(selection, pose, origin);
  const single = selection.length === 1;
  const name = template?.name || (copy?.uniqueNpc ? 'Unique NPC · ' : copy ? 'Copy · ' : '') + (single ? title(selection[0]) : selection.length + ' selected');
  const resizeNpc = single && selection[0].kind === 'npc' && pose.scale !== origin.scale;
  const dirty = history.value !== origin;
  const warning = copy && selection.map(item => placementWarning(item.kind)).find(Boolean);
  const locked = busy || !!warning || !!invalid || !!models.loading || (resizeNpc && !shared);
  const startCopy = () => duplicate(selection.map(refFor));
  const hasDoor = selection.some(i => i.kind === 'door');
  const model = useMemo(() => ({
    meshes: selection.flatMap(item => item.mesh ? [item.mesh, ...item.mesh.getChildMeshes()] : []),
  }), [selection]);
  useDiscardGuard('layout', dirty, busy);
  useGroundMarker(pose.point, spawnYaw(pose.heading));
  useLayoutEffect(() => {
    const finishDoors = hasDoor && session?.editDoors();
    zone.pickingRaycast = true;
    const handles = transforms.current = copy ? previewCopies(selection, model, report) : previewSelection(selection);
    canvas.focus({ preventScroll: true });
    return () => {
      handles.restore();
      if (finishDoors) finishDoors();
      zone.pickingRaycast = false;
      camera.releaseInput();
    };
  }, [camera, canvas, zone, session, selection, hasDoor, copy, model]);
  useLayoutEffect(() => transforms.current.apply(next));
  const focus = () => {
    const span = Math.max(...next.map(item => item.point.subtract(pose.point).length() * 2));
    camera.focusPlacement(pose.point, { mesh: single && !copy ? selection[0].mesh : null, panelWidth: 0, span, minDistance: 4 });
    canvas.focus({ preventScroll: true });
  };
  const change = (fields, key) => history.set(current =>
    ({ ...current, values: { ...current.values, ...fields } }), key);
  const area = single && selection[0].kind === 'groundSpawn';
  const bounds = { ...selection[0].row, ...pose.values };
  if (area) Object.assign(bounds, moveGroundSpawn(bounds, pose.point));
  const resize = (fields, token) => {
    if (!area) return change(fields, token);
    // Keep the opposite corner fixed while dragging. Subsequent translations
    // use the new center and extent, including after undoing a move.
    const values = { ...pose.values, ...moveGroundSpawn(bounds, pose.point), ...fields };
    const { x, y, z } = groundCenter(values);
    history.set({ ...pose, values, point: new Vector3(x, y, z) }, token);
  };
  const commit = async () => {
    if (locked || saving.current || gesture.current || !dirty) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      if (copy) {
        await saveCopy(next, link, transforms.current.restore, copy.uniqueNpc);
        close();
        return;
      }
      const rows = layoutRows(next, pose, origin);
      if (rows.length) {
        await save(rows, name, transforms.current.restore);
        openAlert('Saved ' + name);
      }
      close();
    } catch (err) {
      setError(editRejectionMessage(err, 'Check the selection and retry.') || 'Save unconfirmed. Reload the zone to check the selection.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  useEffect(() => {
    if (busy || dirty || preview || copy) return;
    return listenForSelection(() => collectTargets(spawns, doors, locations), (refs, toggle) => {
      const active = new Map(selection.map(item => [recordKey(item), refFor(item)]));
      for (const ref of refs) {
        const key = ref.kind + '/' + ref.id;
        if (toggle && active.has(key)) active.delete(key);
        else active.set(key, ref);
      }
      if (!active.size) close();
      else if (active.size > 64) openAlert('Select up to 64 entities.', 'warning');
      else select([...active.values()]);
    });
  }, [busy, dirty, preview, selection, spawns, doors, locations, close, select, openAlert, copy]);
  useEffect(() => {
    const key = e => {
      if (e.defaultPrevented || e.isComposing || hasScenePopup()) return;
      const k = e.key.toLowerCase();
      let action;
      if (k === 'escape') {
        action = gesture.current ? () => { gesture.current(); gesture.current = null; setPreview(null); } : close;
      } else if (isEditingText(e) || gesture.current || e.altKey) return;
      else if (e.ctrlKey || e.metaKey) {
        if (k === 'd') action = !copy && !dirty ? startCopy : () => {};
        if (k === 'z' || k === 'y') action = (e.shiftKey || k === 'y' ? history.redo : history.undo) || (() => {});
      } else if (k === '1') action = () => setMode('move');
      else if (k === '2' && pose.entry.rotatable) action = () => setMode('rotate');
      else if (k === '3' && pose.entry.scalable) action = () => setMode('scale');
      else if (k === 'f') action = focus;
      else if (k === 'enter' && !e.target.closest?.('button')) action = commit;
      if (!action) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!busy && !e.repeat) action();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });
  return <div className="scene-library" data-active="true">
    {(!single || copy) && next.map(item => <SelectionMark key={recordKey(item)} item={item} />)}
    {single && !copy && <BoundaryHandles kind={selection[0].kind} row={bounds}
      center={next[0].point} disabled={busy} change={resize} />}
    <TransformHandles pose={pose} mode={mode} model={model} snap={snap} gesture={gesture} disabled={busy}
      onPreview={setPreview} onCommit={history.set} />
    <PlacementToolbar inspector name={name} pose={pose} mode={mode} setMode={setMode} snap={snap}
      toggleSnap={() => setSnap(v => !v)} busy={busy} disabled={!dirty || locked} history={history}
      focus={focus} details={details} toggleDetails={() => setDetails(v => !v)} cancel={close}
      save={commit} saveText={copy?.uniqueNpc ? 'Place unique NPC' : copy ? 'Place copy' : undefined} reportInvalid={reportInvalid} loading={models.loading}
      error={warning || error || (models.missing ? 'Markers only · ' + models.missing + ' unavailable models' : '')}>
      <Options items={selection} pose={pose} origin={origin} change={change} set={history.set} busy={busy}
        dirty={dirty} duplicate={startCopy} copy={copy} link={link} setLink={setLink} />
      {copy && selection.some(i => i.row.pathgrid > 0) && <div className="layout-scope">Patrol paths stay with the originals</div>}
      {resizeNpc && <label className="layout-scope"><input type="checkbox" disabled={busy} checked={shared}
        onChange={e => setShared(e.target.checked)} />Resize all uses of NPC #{selection[0].npc.id}</label>}
    </PlacementToolbar>
  </div>;
}

export function LayoutEditor({ refs, locations, ...props }) {
  const { spawns, doors } = useZoneContext();
  // Opening from a drawer remounts the fixed object layer. Keep its models
  // synchronized when they arrive without resetting the gesture history.
  const selection = useMemo(() => templateSelection(resolveTargets(collectTargets(spawns, doors, locations), refs), props.template),
    [spawns, doors, locations.object, locations.groundSpawn, locations.trap, locations.zonePoint, refs, props.template]);
  if (!selection.length || selection.length !== refs.length) return <div className="scene-library">
    <button type="button" className="asset-cancel" onClick={props.close}>Selection unavailable · Close</button>
  </div>;
  return <Transform key={(props.copy ? 'copy/' : '') + selection.map(recordKey).join(':')}
    selection={selection} locations={locations} {...props} />;
}
