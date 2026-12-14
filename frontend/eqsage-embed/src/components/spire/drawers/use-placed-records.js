import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useConfirm } from 'material-ui-confirm';
import { useAlertContext } from '../../../context/alerts';
import { gameController } from '../../../viewer/controllers/GameController';
import { useMainContext } from '../../main/context';
import { useZoneContext } from '../../zone/zone-context';
import { editRejectionMessage, RecordConflict } from '../record-edit';
import { degreesToEqHeading } from '../door-placement';
import { useDiscardGuard } from '../provider';
import { locationApi, locationError, locations, newLocation, placeAt, positionOf } from './location-data';
import { newGroundSpawn } from './ground-spawn';

export function usePlacedRecords(kind, initialPoint, initialId) {
  const pendingPoint = useRef(initialPoint);
  const pendingId = useRef(initialId ?? null);
  const { selectedZone, Spire } = useMainContext();
  const { trackEdit, placementWarning, markUnconfirmedPlacement, reconcilePlacements } = useZoneContext();
  const { openAlert } = useAlertContext();
  const confirm = useConfirm();
  const [rows, setRows] = useState([]);
  const [draft, setDraft] = useState(null);
  const [revision, setRevision] = useState(0);
  const [invalidFields, setInvalidFields] = useState(() => new Set());
  const reportInvalid = useCallback((field, invalid) => {
    setInvalidFields((prev) => {
      const next = new Set(prev);
      if (invalid) {
        next.add(field);
      } else {
        next.delete(field);
      }
      return next;
    });
  }, []);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [status, setStatus] = useState('loading');
  const [attempt, setAttempt] = useState(0);
  const [conflict, setConflict] = useState(false);
  const cancel = useRef(null);
  const { name } = locations[kind];
  const label = name.toLowerCase();
  const api = useMemo(() => locationApi(Spire, kind, selectedZone), [Spire, kind, selectedZone]);

  useEffect(() => {
    let current = true;
    const generation = gameController.ZoneController.loadGeneration;
    setStatus('loading');
    api.load().then((data) => {
      if (!current) {
        return;
      }
      reconcilePlacements(kind, generation);
      setRows(data);
      if (pendingId.current !== null) {
        const found = data.find(row => row.id === pendingId.current);
        if (found) {
          setDraft(found);
        } else {
          openAlert(`${name} is no longer available`, 'warning');
        }
        pendingId.current = null;
      } else if (pendingPoint.current) {
        const row = kind === 'groundSpawn' ? newGroundSpawn(selectedZone) : newLocation(kind, selectedZone, data);
        setDraft({ ...row, ...placeAt(kind, row, pendingPoint.current) });
        pendingPoint.current = null;
      }
      setStatus('ready');
    }).catch(() => {
      if (current) {
        setStatus('error');
      }
    });
    return () => {
      current = false;
      cancel.current?.(null);
    };
  }, [api, attempt, kind, name, openAlert, selectedZone, reconcilePlacements]);

  const saved = rows.find((row) => row.id === draft?.id);
  const dirty = Boolean(draft && (invalidFields.size || !saved || Object.keys(draft).some((key) => draft[key] !== saved[key])));
  const canLeave = useDiscardGuard(label, dirty, busy);
  const select = useCallback(async (row) => {
    if (picking || !await canLeave()) {
      return;
    }
    setConflict(false);
    setRevision((n) => n + 1);
    setDraft(row);
  }, [canLeave, picking]);
  const retry = async () => {
    if (!await canLeave()) {
      return;
    }
    setConflict(false);
    setDraft(null);
    setRows([]);
    setAttempt((n) => n + 1);
  };
  const locked = busy || picking;
  const change = (fields) => setDraft((prev) => ({ ...prev, ...fields }));
  const position = positionOf(kind, draft);
  const invalid = draft && ((!saved && placementWarning(kind)) || locationError(kind, draft, rows) || invalidFields.size > 0);
  const reset = () => {
    setDraft(saved ?? null);
    setRevision((n) => n + 1);
  };

  const move = (destination = false) => {
    const zone = gameController.ZoneController;
    if (!zone.scene || zone.pickingRaycast) {
      return;
    }
    setPicking(true);
    zone.pickRaycastForLoc((point) => {
      cancel.current = null;
      setPicking(false);
      if (point) {
        change(destination
          ? { target_x: point.z, target_y: point.x, target_z: point.y }
          : placeAt(kind, draft, point));
      }
    });
    cancel.current = zone.activeRaycastCleanup;
  };
  const transform = (mesh) => {
    const zone = gameController.ZoneController;
    if (!mesh || zone.pickingRaycast || !zone.scene) {
      return;
    }
    setPicking(true);
    zone.editMesh(mesh, (commit) => {
      cancel.current = null;
      setPicking(false);
      if (commit) {
        change({
          heading: degreesToEqHeading(mesh.rotation.y * 180 / Math.PI),
          ...(draft.type === 0 ? { size_percentage: mesh.scaling.y * 100 } : { size: mesh.scaling.y }),
        });
      }
    }, { action: 'apply', move: false });
    cancel.current = zone.activeMeshEditCleanup;
  };
  const focus = (mesh) => {
    const span = kind === 'groundSpawn'
      ? Math.max(draft.max_x - draft.min_x, draft.max_y - draft.min_y)
      : (draft.radius * 2 || draft.width || 0);
    // A bag is about one unit tall. The normal clearance for a doorway
    // leaves it too small to inspect, even with the item selected.
    const minDistance = kind === 'groundSpawn' && mesh ? 3 : undefined;
    gameController.CameraController.focusPlacement(position, { mesh, span, minDistance });
  };
  const write = async (deleting) => {
    if (locked || conflict || (deleting ? !saved : invalid || !dirty)) {
      return;
    }
    if (deleting) {
      try {
        await confirm({ title: `Delete ${ name}`, description: `Delete ${ label } #${ saved.id }?` });
      } catch {
        return;
      }
    }
    setBusy(true);
    try {
      if (deleting) {
        await trackEdit(api.remove(saved));
        setRows((prev) => prev.filter((row) => row.id !== saved.id));
        setDraft(null);
        openAlert(`Deleted ${ label } #${ saved.id}`);
      } else {
        const data = await trackEdit(api.save(saved, draft));
        setRows((prev) => saved ? prev.map((row) => row.id === data.id ? data : row) : [...prev, data]);
        setDraft(data);
        openAlert(`Saved ${ label } #${ data.id}`);
      }
    } catch (error) {
      if (error instanceof RecordConflict) {
        setConflict(true);
      } else if (!deleting && !saved && !editRejectionMessage(error, 'Could not save')) {
        markUnconfirmedPlacement(kind);
      } else {
        openAlert(`Could not ${ deleting ? 'delete ' : 'save ' }${label}`, 'warning');
      }
    } finally {
      setBusy(false);
    }
  };
  return {
    name, rows, status, locked, saved, draft, invalid, dirty, conflict, position, select, change, canLeave,
    reportInvalid, revision, reset,
    transform, move           : () => move(), moveDestination: () => move(true), focus, retry,
    save           : () => write(false), remove         : () => write(true),
  };
}
