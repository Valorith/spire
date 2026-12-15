import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Close from '@mui/icons-material/Close';
import Colorize from '@mui/icons-material/Colorize';
import { gameController } from '../../../../viewer/controllers/GameController';
import { spawnHeadingForDirection, spawnYaw } from '../../../../viewer/helpers/spawnPlacement';
import { hasScenePopup, isEditingText } from '../../../../viewer/common/shortcuts';
import { useMainContext } from '../../../main/context';
import { useZoneContext } from '../../../zone/zone-context';
import { useAlertContext } from '../../../../context/alerts';
import { useDiscardGuard } from '../../provider';
import { editRejectionMessage } from '../../record-edit';
import { useDraftHistory } from '../draft-history';
import { useGroundMarker } from '../ground-marker';
import { collectTargets, pickTarget, resolveTargets } from '../workspace/selection';
import { assetsById } from '../workspace/preferences';
import { modelKey } from '../../drawers/location-data';
import { groundFor } from '../footprints';
import { NpcDrop, DoorDrop, npcAt } from './npc-drop';
import { AssetDrawer, labelFor } from './asset-drawer';
import { captureGesture, surfaceAt } from './gesture';
import { previewModel } from './preview-model';
import { canScale, placementError } from './placement';
import { savePlacement, showPlacement } from './save-placement';
import { TransformHandles } from './transform-handles';
import { PlacementToolbar } from './placement-toolbar';
import './library.scss';

function initialPose(entry) {
  return {
    entry, point: null, heading: null, scale: 100, incline: 0, name: entry.row.name, displayName: '',
    timer: entry.kind === 'npc' ? 1200 : 300, closeTimer: 5000, stayOpen: false, copy: false,
  };
}

function at(pose, point) {
  let { heading } = pose;
  if (point && heading === null) {
    const { x, z } = gameController.CameraController.camera.position;
    const face = spawnHeadingForDirection(z - point.z, x - point.x);
    // NPCs face the viewer. Start a door broadside, aligned with the
    // nearest cardinal wall, so a thin leaf is visible on the first drop.
    heading = pose.entry.kind === 'npc' ? Math.round(face) % 512 :
      pose.entry.kind === 'door' ? Math.round(face / 128) * 128 % 512 : 0;
  }
  return { ...pose, point, heading };
}

function useGhost(pose) {
  const { scene } = gameController.ZoneController;
  const entry = pose?.entry;
  const [loaded, setLoaded] = useState(null);
  useEffect(() => {
    if (!entry) return;
    let cancelled = false;
    let model;
    previewModel(entry, scene, () => cancelled).catch(() => null).then(result => {
      if (cancelled) return result?.dispose();
      model = result;
      setLoaded({ entry, model });
    });
    return () => {
      cancelled = true;
      model?.dispose();
      setLoaded(null);
    };
  }, [entry, scene]);
  const model = loaded?.entry === entry ? loaded?.model : undefined;
  useLayoutEffect(() => {
    if (model && !model.root.isDisposed()) model.place(pose);
  }, [model, pose]);
  useGroundMarker(pose?.point, spawnYaw(pose?.heading));
  return model;
}

export function SceneLibrary({ session, onClose, onEdit, onNpcDrop, initialPoint, recent, locations, sampling }) {
  const { selectedZone, Spire } = useMainContext();
  const { spawns, doors, trackEdit, setDoors, loadCallback, placementWarning, markUnconfirmedPlacement } = useZoneContext();
  const { openAlert } = useAlertContext();
  const { canvas, ZoneController: zone, CameraController: camera } = gameController;
  const history = useDraftHistory(null);
  const [sample, setSample] = useState(sampling);
  const [armed, setArmed] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [target, setTarget] = useState(null);
  const [preview, setPreview] = useState(null);
  const [mode, setMode] = useState('move');
  const [details, setDetails] = useState(false);
  const [repeat, setRepeat] = useState(false);
  const [snap, setSnap] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lastPlaced, setLastPlaced] = useState(null);
  const [invalid, setInvalid] = useState(0);
  // NumericField reports both entry to and exit from the invalid state,
  // including unmount when the precise controls are collapsed.
  const reportInvalid = useCallback((_, active) => setInvalid(n => n + (active ? 1 : -1)), []);
  const [error, setError] = useState('');
  const gesture = useRef(null);
  const cursor = useRef(null);
  const anchor = useRef(initialPoint);
  const live = useRef(false);
  const saving = useRef(false);
  const draft = history.value;
  const pose = preview ?? draft ?? armed;
  const model = useGhost(pose);
  const validation = draft && placementError(pose);
  const warning = draft && placementWarning(draft.entry.kind);
  const blocked = !!validation || !model || !!warning || invalid > 0;
  const editingDoor = pose?.entry.kind === 'door';
  useDiscardGuard('placement', !!draft && !warning, busy);

  useLayoutEffect(() => {
    live.current = true;
    zone.pickingRaycast = true;
    canvas.classList.add('sage-library-open');
    const avatar = camera.play?.avatar?.root;
    const visible = avatar?.isEnabled(false);
    if (visible) avatar.setEnabled(false);
    return () => {
      live.current = false;
      gesture.current?.();
      camera.releaseInput();
      if (visible && !avatar.isDisposed()) avatar.setEnabled(true);
      zone.pickingRaycast = false;
      canvas.classList.remove('sage-library-open');
      Spire.dismissItemPreview?.();
    };
  }, [Spire, canvas, zone, camera]);
  useLayoutEffect(() => {
    if (editingDoor) return session?.editDoors();
  }, [session, editingDoor]);

  const reset = () => {
    gesture.current?.();
    gesture.current = null;
    setPreview(null);
    setTarget(null);
    setArmed(null);
    setDragging(false);
    setDetails(false);
    setMode('move');
    setError('');
    history.reset(null);
  };
  const drop = (candidate, point) => {
    gesture.current = null;
    setTarget(null);
    setDragging(false);
    setArmed(null);
    if (!point) return;
    anchor.current = null;
    history.reset(at(candidate, point));
    canvas.focus({ preventScroll: true });
  };
  const follow = (candidate, e, release = false) => {
    const hit = npcAt(candidate.entry, e, spawns, doors);
    const point = hit ? null : surfaceAt(e, snap);
    if (release && hit) {
      gesture.current = null;
      anchor.current = null;
      setArmed(null);
      setDragging(false);
      setTarget({ ...hit, released: true });
      return;
    }
    if (release && (point || release === 'drag')) return drop(candidate, point);
    setTarget(hit);
    const icon = cursor.current;
    if (icon) {
      icon.hidden = !!hit;
      icon.style.transform = 'translate(' + e.clientX + 'px,' + e.clientY + 'px)';
      icon.classList.toggle('invalid', !point);
    }
    setArmed(at(candidate, point));
  };
  const begin = (entry, event) => {
    if (busy || gesture.current || armed || draft || target || (event && (event.button !== 0 || event.isPrimary === false))) return;
    Spire.dismissItemPreview?.();
    const candidate = initialPose(entry);
    const arm = () => {
      gesture.current = null;
      if (anchor.current) return drop(candidate, anchor.current);
      setArmed(candidate);
      canvas.focus({ preventScroll: true });
    };
    if (!event) return arm();
    if (event.pointerType !== 'touch') event.preventDefault();
    const x = event.clientX, y = event.clientY;
    const moved = e => Math.hypot(e.clientX - x, e.clientY - y) >= 5;
    let active = false;
    gesture.current = captureGesture(event, e => {
      if (!active && !moved(e)) return;
      active = true;
      setDragging(true);
      follow(candidate, e);
    }, e => {
      if (!active && !moved(e)) return arm();
      follow(candidate, e, 'drag');
    }, reset);
  };
  // Keep the grid out of the pointer-move render path while always using
  // the latest snap, anchor and draft state on the next press.
  const beginRef = useRef();
  beginRef.current = begin;
  const startFromCard = useCallback((...args) => beginRef.current(...args), []);
  useEffect(() => {
    if (!sample) return;
    canvas.focus({ preventScroll: true });
    const request = new AbortController();
    let loading = false;
    const down = async e => {
      if (e.button !== 0 || !e.isPrimary) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (loading) return;
      const ref = pickTarget(e);
      if (!ref) return;
      const [target] = resolveTargets(collectTargets(spawns, doors, locations), [ref]);
      if (!target) return;
      const { row, kind, npc } = target;
      loading = true;
      try {
        let asset;
        if (kind === 'groundSpawn') [asset] = await assetsById(Spire, kind, [row.item], request.signal);
        else if (kind === 'npc') asset = npc;
        else if (kind === 'object' || kind === 'door') {
          const id = modelKey(kind === 'object' ? row.objectname : row.name);
          if (id) asset = { id, name: id };
        }
        if (request.signal.aborted) return;
        if (!asset) throw new Error();
        setSample(false);
        startFromCard({ kind, row: asset });
      } catch {
        if (!request.signal.aborted) openAlert('Model unavailable', 'warning');
      } finally {
        loading = false;
      }
    };
    canvas.addEventListener('pointerdown', down, true);
    return () => {
      request.abort();
      canvas.removeEventListener('pointerdown', down, true);
    };
  }, [sample, canvas, Spire, spawns, doors, locations, startFromCard, openAlert]);

  // A click or keyboard activation arms the next surface click. A drag
  // already owns its release and must not run this path a second time.
  const armedEntry = armed?.entry;
  useLayoutEffect(() => {
    if (!armedEntry || dragging) return;
    let frame;
    const move = e => {
      if (e.buttons || gesture.current) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => follow(armed, e));
    };
    const down = e => {
      if (e.button !== 0 || e.isPrimary === false || gesture.current) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancelAnimationFrame(frame);
      gesture.current = captureGesture(e, e => follow(armed, e), e => {
        gesture.current = null;
        follow(armed, e, 'click');
      }, reset);
      follow(armed, e);
    };
    canvas.addEventListener('pointerdown', down, true);
    canvas.addEventListener('pointermove', move);
    return () => {
      cancelAnimationFrame(frame);
      canvas.removeEventListener('pointerdown', down, true);
      canvas.removeEventListener('pointermove', move);
    };
  }, [canvas, armedEntry, dragging, snap, spawns, doors]);

  const focus = () => {
    if (draft) camera.focusPlacement(draft.point, { mesh: model?.root, panelWidth: 0, minDistance: 3 });
    canvas.focus({ preventScroll: true });
  };

  const save = async () => {
    if (!draft || blocked || saving.current || gesture.current) return;
    const { entry } = draft;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const saved = await trackEdit(savePlacement(Spire, selectedZone, draft, model));
      if (!live.current) return;
      let next = draft;
      if (entry.kind === 'npc' && saved.spawnentries?.[0]?.npc_type) {
        const npc = saved.spawnentries[0].npc_type;
        next = { ...draft, entry: { kind: 'npc', row: npc }, scale: 100, name: npc.name, copy: false };
      }
      recent.current = [next.entry, ...recent.current.filter(old => old.kind !== entry.kind ||
        old.row.id !== next.entry.row.id)].slice(0, 32);
      try {
        await showPlacement(entry.kind, saved, { Spire, selectedZone, loadCallback, setDoors, locations });
      } catch {
        openAlert('Saved. Reload the zone to refresh the model.', 'warning');
        reset();
        return;
      }
      if (!live.current) return;
      setLastPlaced({ kind: entry.kind, id: saved.id, name: labelFor(next.entry) });
      reset();
      if (repeat) {
        setArmed({ ...next, point: null });
        canvas.focus({ preventScroll: true });
      }
    } catch (err) {
      const message = editRejectionMessage(err, 'Could not place this model');
      if (!message) markUnconfirmedPlacement(entry.kind);
      else if (live.current) setError(message);
    } finally {
      saving.current = false;
      if (live.current) setBusy(false);
    }
  };

  useEffect(() => {
    const key = e => {
      if (e.defaultPrevented || e.isComposing || hasScenePopup()) return;
      const text = isEditingText(e);
      const k = e.key.toLowerCase();
      let action;
      if (k === 'escape') {
        if (text && e.target.type === 'search' && e.target.value) return;
        if (text && draft) {
          if (e.target.getAttribute('aria-invalid') === 'true') return;
          e.preventDefault();
          e.stopImmediatePropagation();
          canvas.focus({ preventScroll: true });
          return;
        }
        action = gesture.current && draft ? () => {
          gesture.current();
          gesture.current = null;
          setPreview(null);
        } : sample ? () => setSample(false) : draft || armed || target || gesture.current ? reset : onClose;
      } else if (text || gesture.current || e.altKey) return;
      else if (e.ctrlKey || e.metaKey) {
        if (draft && (k === 'z' || k === 'y')) action = (e.shiftKey || k === 'y' ? history.redo : history.undo) || (() => {});
      } else if (draft) {
        if (k === '1') action = () => setMode('move');
        if (k === '2') action = () => setMode('rotate');
        if (k === '3' && canScale(draft.entry)) action = () => setMode('scale');
        if (k === 'f') action = focus;
        if (k === 'enter' && !e.target.closest?.('button')) action = save;
      } else if (armed && k === 'enter' && target) {
        action = () => {
          setArmed(null);
          setTarget({ ...target, released: true });
        };
      } else if (armed && k === 'enter' && armed.point) action = () => drop(armed, armed.point);
      if (!action) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!busy && !e.repeat) action();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });

  return <div className="scene-library" data-active={!!pose || sample}>
    <AssetDrawer begin={startFromCard} close={onClose} recent={recent.current} locations={locations} initialKind="npc"
      sample={() => setSample(true)} hidden={sample || !!draft || !!target?.released || (!!armed && !dragging)}
      dragging={dragging} lastPlaced={lastPlaced} onEdit={onEdit} />
    {sample && <button type="button" className="asset-cancel" onClick={() => setSample(false)}>
      <Colorize />Sample from scene<Close />
    </button>}
    {target?.door && <DoorDrop target={target} cancel={reset}
      separate={() => {
        setTarget(null);
        setArmed(initialPose(target.entry));
      }}
      accept={() => {
        onClose();
        canvas.dispatchEvent(new CustomEvent('sage-door-key', {
          detail: { id: target.door.id, item: target.entry.row },
        }));
      }} />}
    {target?.spawn && <NpcDrop key={target.spawn.id} target={target} cancel={reset}
      separate={() => drop(initialPose(target.entry), groundFor(target.spawn))}
      accept={(kind, fields) => onNpcDrop(target, kind, fields)} />}
    {armed && <>
      <div ref={cursor} className="asset-cursor" hidden />
      {!dragging && <button type="button" className="asset-cancel" onClick={reset} aria-label="Cancel placement">
        {labelFor(armed.entry)}<Close />
      </button>}
    </>}
    {draft && <>
      <TransformHandles pose={pose} mode={mode} model={model} snap={snap} gesture={gesture} disabled={busy}
        onPreview={setPreview} onCommit={history.set} />
      <PlacementToolbar pose={pose} mode={mode} setMode={setMode} snap={snap} toggleSnap={() => setSnap(v => !v)}
        busy={busy} disabled={blocked} loading={model === undefined} history={history} repeat={repeat}
        toggleRepeat={() => setRepeat(v => !v)} focus={focus} details={details}
        toggleDetails={() => setDetails(v => !v)} cancel={reset} save={save} reportInvalid={reportInvalid}
        error={warning || error || validation || (model === null && 'Model unavailable in this client')} />
    </>}
  </div>;
}
