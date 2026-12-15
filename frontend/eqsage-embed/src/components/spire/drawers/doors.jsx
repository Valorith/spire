import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, Autocomplete, Button, Checkbox, Divider, FormControlLabel, IconButton, Stack, TextField, createFilterOptions,
} from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import { useConfirm } from 'material-ui-confirm';
import { gameController } from '../../../viewer/controllers/GameController';
import { canUseSceneShortcut } from '../../../viewer/common/shortcuts';
import { useMainContext } from '../../main/context';
import { useZoneContext } from '../../zone/zone-context';
import { useAlertContext } from '../../../context/alerts';
import { useOverlayContext } from '../provider';
import { NumericField } from '../numeric-field';
import { DoorToolsButton, TransformButton } from '../scene/workspace/launch';
import { deleteRecord, editRejectionMessage, RecordConflict } from '../record-edit';
import { useLocationMarkers, useObjectPreview } from './location-markers';
import { createDoor, doorEdits, newDoor, nextDoorNumber, patchDoor } from '../door-edits';
import { useGroundMarker } from '../scene/ground-marker';
import VpnKeyIcon from '@mui/icons-material/VpnKey';
import {
  applyDoorPlacement, collectDoorLifecycleStats, fetchDoorsForZone, getRenderableDoors, isInvisibleDoor,
  loadDoorModelCatalog, loadDoorsForZone, stripDoorEditorFields, toDoorPayload,
} from '../door-loader';

const filterOptions = createFilterOptions({ limit: 100 });
const doorLabel = (door) =>
  `#${door.doorid} · ${door.name} (${door.id})${door.version === -1 ? ' · All versions' : ''}`;

export function DoorsDrawer({ initialId, initialPoint }) {
  const { openAlert } = useAlertContext();
  const { selectedZone, Spire } = useMainContext();
  const { doors, setDoors, trackEdit, placementWarning, markUnconfirmedPlacement, reconcilePlacements } = useZoneContext();
  const warning = placementWarning('door');
  const { registerCloseGuard } = useOverlayContext();
  const confirm = useConfirm();
  const controller = gameController.ZoneController;
  const node = controller.doorNode;
  const edits = node && doorEdits(node);
  const [selectedId, setSelectedId] = useState(initialPoint ? null : initialId ?? edits?.selection ?? null);
  const [placement, setPlacement] = useState(initialPoint);
  const [pose, setPose] = useState({ heading: 0, size: 100 });
  useGroundMarker(placement, -pose.heading * Math.PI / 256);
  useEffect(() => {
    if (selectedId !== null) {
      setPlacement(null);
    }
  }, [selectedId]);
  const [model, setModel] = useState(null);
  const previewRow = useMemo(() => placement && {
    pos_x: placement.z, pos_y: placement.x, pos_z: placement.y, ...pose,
  }, [placement, pose]);
  const preview = useObjectPreview(model?.name, previewRow, 'objects', 'door');
  const [models, setModels] = useState([]);
  const [status, setStatus] = useState('loading');
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const mutation = useRef(null);
  const [placing, setPlacing] = useState(false);
  const cancelPlacement = useRef(null);
  const loaded = useRef(null);
  const api = useMemo(() => new Spire.SpireApiTypes.DoorApi(...Spire.SpireApi.cfg()), [Spire]);
  const door = doors.find((row) => row.id === selectedId);
  const draft = door && edits?.draft(door);
  const mesh = door && node?.getChildren().find((child) => child.dataReference?.id === door.id);
  const locked = busy || placing || status !== 'ready';
  const modelIndex = models.indexOf(model);
  const canAdd = nextDoorNumber(doors) !== null;
  const unrendered = useMemo(() => {
    if (!node || node.isDisposed() || status !== 'ready') {
      return [];
    }
    const visible = new Set(node.getChildren().map((child) => child.dataReference?.id));
    return doors.filter((row) => !visible.has(row.id));
  }, [node, doors, status]);
  const selectMarker = useCallback((row) => {
    if (row && !locked) {
      setSelectedId(row.id);
    }
  }, [locked]);
  useLocationMarkers('door', unrendered, !mesh && status === 'ready' ? draft : null, selectMarker);

  const load = useCallback(async (forceReload = false) => {
    const generation = controller.loadGeneration;
    const result = await loadDoorsForZone({ Spire, selectedZone, gameController, forceReload });
    if (result.cancelled || node !== controller.doorNode) {
      return;
    }
    loaded.current = result;
    reconcilePlacements('door', generation);
    setDoors([...result.doors]);
    setStatus('ready');
  }, [Spire, selectedZone, setDoors, node, controller, reconcilePlacements]);

  useEffect(() => {
    let current = true;
    setStatus('loading');
    load().catch(() => {
      if (current) {
        setStatus('error');
      }
    });
    loadDoorModelCatalog().then(({ objectMap, availableModels }) => {
      if (!current) {
        return;
      }
      setModels(availableModels.map((name) => {
        const zone = objectMap?.[name.toUpperCase()];
        return { name, label: zone ? `[${zone}] ${name}` : name };
      }));
    }).catch(() => {
      if (current) {
        openAlert('Could not load door models', 'warning');
      }
    });
    return () => {
      current = false;
      cancelPlacement.current?.();
    };
  }, [load, openAlert, retry]);

  // Structural edits replace meshes. Ordinary field saves belong to the
  // scene and survive closing and reopening the drawer. Only Play needs
  // to wait for their final collision state before resuming movement.
  useEffect(() => registerCloseGuard(async () => {
    if (mutation.current && !await mutation.current) {
      return false;
    }
    if (gameController.CameraController.play) {
      await edits?.flush();
    }
    return true;
  }), [edits, registerCloseGuard]);

  useEffect(() => {
    if (edits) {
      edits.selection = selectedId;
    }
    return controller.highlightDoor(mesh);
  }, [mesh, edits, selectedId, controller]);

  const persist = (fields) => {
    const result = edits.save(door, fields, () => patchDoor(Spire, api, door, fields), (current) => {
      if (controller.doorNode !== node || node.isDisposed()) {
        return;
      }
      if (mesh && !mesh.isDisposed()) {
        applyDoorPlacement(mesh, current);
      }
      setDoors((rows) => [...rows]);
    });
    return trackEdit(result).catch((error) => {
      if (error instanceof RecordConflict && controller.doorNode === node) {
        setStatus('stale');
      }
      throw error;
    }).finally(() => {
      if (!loaded.current || controller.doorNode !== node) {
        return;
      }
      collectDoorLifecycleStats({
        controller,
        result : { ...loaded.current, renderableDoors: getRenderableDoors(loaded.current.doors) },
        zoneKey: `${selectedZone.short_name}:${selectedZone.version ?? 0}`,
      });
    });
  };

  // Reload the scene after a structural change. A failed refresh should never
  // invite a second create or delete after the write already succeeded.
  const mutate = (action, operation) => {
    if (mutation.current) {
      return mutation.current;
    }
    setBusy(true);
    mutation.current = trackEdit((async () => {
      await edits.flush();
      const nextId = await operation();
      if (nextId === false) return false;
      setSelectedId(nextId);
      try {
        await load(true);
        return true;
      } catch {
        setStatus('error');
        openAlert('Door saved. Could not refresh the scene', 'warning');
        return false;
      }
    })()).catch((error) => {
      if (error instanceof RecordConflict) {
        setStatus('stale');
      } else {
        openAlert(`Could not ${action} door`, 'warning');
      }
      return false;
    }).finally(() => {
      mutation.current = null;
      setBusy(false);
    });
    return mutation.current;
  };

  const saveField = (field, value) => {
    if (locked || !draft || value === draft[field]) {
      return;
    }
    if (field === 'name' || (field === 'opentype' && isInvisibleDoor({ opentype: value }) !== isInvisibleDoor(draft))) {
      return mutate('update', async () => {
        await persist({ [field]: value });
        return selectedId;
      });
    }
    persist({ [field]: value }).catch(() => openAlert('Error saving door edits', 'warning'));
  };

  const transform = async () => {
    if (locked || !draft || controller.pickingRaycast) {
      return;
    }
    setPlacing(true);
    if (!mesh) {
      controller.pickRaycastForLoc((point) => {
        cancelPlacement.current = null;
        setPlacing(false);
        if (point) {
          persist({ pos_x: point.z, pos_y: point.x, pos_z: point.y })
            .catch(() => openAlert('Error saving door edits', 'warning'));
        }
      });
      const finish = controller.activeRaycastCleanup;
      cancelPlacement.current = () => finish?.(null);
      return;
    }
    // A click can blur a field first. Capture the transform after its save.
    let cancelled = false;
    cancelPlacement.current = () => {
      cancelled = true;
    };
    await edits.flush();
    if (cancelled || mesh.isDisposed() || mesh.parent !== controller.doorNode) {
      setPlacing(false);
      return;
    }
    controller.editMesh(mesh, (commit) => {
      cancelPlacement.current = null;
      setPlacing(false);
      if (!commit) {
        return;
      }
      const { pos_x, pos_y, pos_z, heading, size } = toDoorPayload(mesh.dataReference, selectedZone, mesh);
      persist({ pos_x, pos_y, pos_z, heading, size: Math.min(size, 65535) })
        .catch(() => openAlert('Error saving door edits', 'warning'));
    });
    const finish = controller.activeMeshEditCleanup;
    cancelPlacement.current = () => finish?.(false);
  };

  const remove = async () => {
    if (locked || !door) {
      return;
    }
    try {
      await confirm({ title: 'Delete Door', description: `Delete ${doorLabel(door)}?` });
    } catch {
      return;
    }
    mutate('delete', async () => {
      await deleteRecord(Spire, 'door', stripDoorEditorFields(door));
      openAlert(`Deleted ${door.name}`);
      return null;
    });
  };

  const adjustPreview = () => {
    if (locked || !preview || controller.pickingRaycast) {
      return;
    }
    setPlacing(true);
    controller.editMesh(preview, commit => {
      cancelPlacement.current = null;
      setPlacing(false);
      if (!commit) {
        return;
      }
      const { heading, size } = toDoorPayload(previewRow, selectedZone, preview);
      setPose({ heading, size: Math.min(size, 65535) });
      setPlacement(preview.position.clone());
    }, { action: 'apply' });
    const finish = controller.activeMeshEditCleanup;
    cancelPlacement.current = () => finish?.(false);
  };

  const add = () => {
    if (!model || locked || controller.pickingRaycast || warning) {
      return;
    }
    const create = (point) => {
      cancelPlacement.current = null;
      setPlacing(false);
      if (!point) {
        return;
      }
      return mutate('create', async () => {
        const latest = await fetchDoorsForZone(Spire, selectedZone);
        const door = newDoor(selectedZone, model.name, latest, point);
        if (placement) {
          Object.assign(door, pose);
        }
        let created;
        try {
          created = await createDoor(api, door);
        } catch (error) {
          if (editRejectionMessage(error, 'Could not create door')) throw error;
          markUnconfirmedPlacement('door');
          return false;
        }
        setPlacement(null);
        openAlert(`Created ${model.name}`);
        return created.id;
      });
    };
    if (placement) {
      return create(placement);
    }
    setPlacing(true);
    controller.pickRaycastForLoc(create);
    const finish = controller.activeRaycastCleanup;
    cancelPlacement.current = () => finish?.(null);
  };

  useEffect(() => {
    if (locked) {
      return;
    }
    const click = (picked) => {
      if (picked?.parent === node && picked.dataReference?.id && !document.querySelector('[role="dialog"]')) {
        setSelectedId(picked.dataReference.id);
      }
    };
    const keydown = (event) => {
      if (!door || controller.pickingRaycast || !canUseSceneShortcut(event)) {
        return;
      }
      if (event.key.toLowerCase() === 'r') {
        transform();
      }
      if (event.key === 'Delete') {
        remove();
      }
    };
    controller.addClickCallback(click);
    document.addEventListener('keydown', keydown);
    return () => {
      controller.removeClickCallback(click);
      document.removeEventListener('keydown', keydown);
    };
  });

  const teleport = () => {
    const { pos_x: z, pos_y: x, pos_z: y } = draft;
    gameController.CameraController.focusPlacement({ x, y, z }, { mesh });
  };

  const toggle = (key, label) => (
    <FormControlLabel label={label} control={<Checkbox size="small" disabled={locked} checked={!!draft[key]}
      onChange={(_, checked) => saveField(key, Number(checked))} />} />
  );
  const numeric = (key, label, props = {}) => (
    <NumericField key={key} fullWidth disabled={locked}
      label={key === 'size' ? 'Size (%)' : label} ariaLabel={`Door ${label}`}
      value={draft?.[key] ?? 0} onCommit={(value) => saveField(key, value)} {...props} />
  );
  if (status === 'stale') {
    return <Alert severity="warning" action={<Button onClick={() => {
      setStatus('loading');
      edits.flush().then(() => load(true)).catch(() => setStatus('error'));
    }}>Reload</Button>}>Door changed on the server</Alert>;
  }
  if (status === 'error') {
    return <Alert severity="error" action={<Button onClick={() => setRetry((n) => n + 1)}>Retry</Button>}>
      Could not load doors
    </Alert>;
  }
  return (
    <Stack spacing={1.5}>
      <Autocomplete
        size="small" disabled={locked} options={doors} value={door ?? null}
        getOptionLabel={doorLabel} filterOptions={filterOptions}
        isOptionEqualToValue={(option, value) => option.id === value.id}
        onChange={(_, row) => setSelectedId(row?.id ?? null)}
        renderInput={(params) => <TextField {...params} label={`Placed Doors (${doors.length})`} />}
      />
      {draft && (
        <Stack key={draft.id} spacing={1.5}>
          <Stack direction="row" spacing={1}>
            <Button variant="outlined" disabled={locked} onClick={transform}>
              {mesh ? 'Move/Rotate/Scale [R]' : 'Move [R]'}
            </Button>
            <Button disabled={locked} onClick={teleport}>Teleport</Button>
            <TransformButton kind="door" row={door} disabled={locked} />
            <DoorToolsButton row={door} disabled={locked} />
            <IconButton disabled={locked} title="Door key" aria-label="Door key"
              onClick={() => gameController.canvas.dispatchEvent(new CustomEvent('sage-door-key', { detail: door.id }))}>
              <VpnKeyIcon />
            </IconButton>
          </Stack>
          <Stack direction="row" spacing={1}>
            {numeric('pos_x', 'X')}{numeric('pos_y', 'Y')}{numeric('pos_z', 'Z')}
          </Stack>
          <Stack direction="row" spacing={1}>
            {numeric('heading', 'Heading')}
            {numeric('incline', 'Incline', { step: 1 })}
            {numeric('size', 'Size', { min: 1, max: 65535, step: 1 })}
          </Stack>
          <details>
            <summary>Behavior</summary>
            <Stack spacing={1.5} sx={{ pt: 1.5 }}>
              <Stack direction="row" spacing={1}>
                {numeric('opentype', 'Open Type', { min: 0, max: 255, step: 1 })}
                {numeric('close_timer_ms', 'Close (ms)', { min: 0, max: 65535, step: 1 })}
              </Stack>
              <Stack direction="row" spacing={1}>
                {numeric('keyitem', 'Key Item ID', { min: 0, step: 1 })}
                {numeric('lockpick', 'Lockpick', { min: 0, max: 32767, step: 1 })}
              </Stack>
              <Stack direction="row" spacing={1}>
                {numeric('triggerdoor', 'Trigger Door', { min: 0, max: 255, step: 1 })}
                {numeric('triggertype', 'Trigger Type', { min: 0, max: 255, step: 1 })}
              </Stack>
              <TextField key={draft.dest_zone ?? ''} label="Destination Zone" size="small" disabled={locked}
                defaultValue={draft.dest_zone ?? ''}
                onBlur={({ target }) => {
                  const value = target.value.trim();
                  if (value !== (draft.dest_zone ?? '')) {
                    saveField('dest_zone', value || null);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.target.blur();
                  }
                  if (event.key === 'Escape') {
                    event.stopPropagation();
                    event.target.value = draft.dest_zone ?? '';
                  }
                }} />
              <Stack direction="row" spacing={1}>
                {numeric('dest_x', 'Dest X')}{numeric('dest_y', 'Dest Y')}{numeric('dest_z', 'Dest Z')}
              </Stack>
              <Stack direction="row" spacing={1}>
                {numeric('dest_heading', 'Dest Facing')}
                {numeric('dest_instance', 'Instance', { min: 0, step: 1 })}
              </Stack>
            </Stack>
          </details>
          <details>
            <summary>Door Options</summary>
            <Stack spacing={1.5} sx={{ pt: 1.5 }}>
              <Stack direction="row" spacing={1}>
                {numeric('guild', 'Guild ID', { min: 0, max: 32767, step: 1 })}
                {numeric('dz_switch_id', 'DZ Switch ID', { min: 0, step: 1 })}
              </Stack>
              <Stack direction="row" spacing={1}>
                {numeric('door_param', 'Parameter', { step: 1 })}
                {numeric('buffer', 'Buffer')}
              </Stack>
              {numeric('client_version_mask', 'Client Version Mask', { min: 0, max: 4294967295, step: 1 })}
              <Stack direction="row" spacing={1}>
                {numeric('min_expansion', 'Min Expansion', { min: -1, max: 127, step: 1 })}
                {numeric('max_expansion', 'Max Expansion', { min: -1, max: 127, step: 1 })}
              </Stack>
              {toggle('disable_timer', 'Disable Timer')}
              {toggle('nokeyring', 'No Key Ring')}
              {toggle('invert_state', 'Invert State')}
              {toggle('doorisopen', 'Start Open')}
              {toggle('is_ldon_door', 'LDoN Door')}
            </Stack>
          </details>
          <Button color="error" disabled={locked} onClick={remove}>Remove Door [Delete]</Button>
        </Stack>
      )}
      <Divider />
      <Stack direction="row" alignItems="center">
        <IconButton aria-label="Previous door model" disabled={locked || modelIndex < 1}
          onClick={() => setModel(models[modelIndex - 1])}><ArrowBackIcon /></IconButton>
        <Autocomplete
          size="small" fullWidth value={model} disabled={locked} options={models}
          filterOptions={filterOptions} isOptionEqualToValue={(option, value) => option.name === value.name}
          onChange={(_, value) => setModel(value)}
          renderInput={(params) => <TextField {...params} label="Select Door" />}
        />
        <IconButton aria-label="Next door model" disabled={locked || modelIndex >= models.length - 1}
          onClick={() => setModel(models[modelIndex + 1])}><ArrowForwardIcon /></IconButton>
      </Stack>
      {draft && model && model.name.toLowerCase() !== draft.name.toLowerCase() && (
        <Button variant="outlined" disabled={locked} onClick={() => saveField('name', model.name)}>
          Replace Model
        </Button>
      )}
      {warning && <Alert severity="warning">{warning}</Alert>}
      {!canAdd && <Alert severity="warning">No free door numbers</Alert>}
      {placement && model && <Stack spacing={1.5}>
        <Stack direction="row" spacing={1}>
          <NumericField label="Heading" value={pose.heading} min={0} max={512} disabled={locked}
            onCommit={heading => setPose(state => ({ ...state, heading }))} />
          <NumericField label="Size (%)" value={pose.size} min={1} max={65535} step={1} disabled={locked}
            onCommit={size => setPose(state => ({ ...state, size }))} />
        </Stack>
        <Button variant="outlined" disabled={!preview || locked} onClick={adjustPreview}>Move / Rotate / Scale</Button>
      </Stack>}
      <Button variant="outlined" disabled={!model || locked || !canAdd || !!warning} onClick={add}>
        {placement ? 'Add door here' : model ? `Add Door [${model.name}]` : 'Add Door'}
      </Button>
    </Stack>
  );
}
