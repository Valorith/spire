import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Checkbox, FormControlLabel, IconButton, MenuItem, Slider, Stack, TextField } from '@mui/material';
import OpenWith from '@mui/icons-material/OpenWith';
import PersonAddAlt from '@mui/icons-material/PersonAddAlt';
import CenterFocusStrong from '@mui/icons-material/CenterFocusStrong';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { useMainContext } from '../../main/context';
import { useZoneContext } from '../../zone/zone-context';
import { useAlertContext } from '../../../context/alerts';
import { gameController } from '../../../viewer/controllers/GameController';
import { spawnHeadingForDirection, spawnYaw } from '../../../viewer/helpers/spawnPlacement';
import { copySpawn, createSpawn } from './create-spawn';
import { committedSpawn, PositionSaveFailed } from '../nav-bar/spawn-nav/spawn-edits';
import { EntitySearch } from '../entity-search';
import { editRejectionMessage } from '../record-edit';
import { ScenePanel, ScenePanelFrame } from './scene-panel';
import { sceneName, spawnName } from './scene-menu';
import { atPoint, previewId, useDraftActor, useDraftFrame } from './draft-actor';
import { useGroundMarker } from './ground-marker';
import { groundFor } from './footprints';
import { useDraftHistory } from './draft-history';

function faceCamera(point) {
  if (!point) {
    return 0;
  }
  const { x, z } = gameController.CameraController.camera.position;
  return Math.round(spawnHeadingForDirection(z - point.z, x - point.x)) % 512;
}

function NPCSearch({ label = 'NPC name or ID', ...props }) {
  return <EntitySearch label={label} {...props}
    getOptionLabel={npc => `${sceneName(npc)} #${npc.id}`}
    disablePortal={false} componentsProps={{ popper: { sx: { zIndex: 200160 } }, paper: { className: 'sage-key-options' } }}
    renderOption={(props, npc) => <li {...props} key={npc.id}>
      <span>{sceneName(npc)}</span><small>Lv. {npc.level} · #{npc.id}</small>
    </li>} />;
}

// Empty groups have no actor to frame. Preview the first entry at the
// chosen point and show the full group scope before committing the edit.
export function AssignNPC({ spawn, npc, onSelect, onClose, onSave, busy }) {
  const { Spire } = useMainContext();
  const [count, setCount] = useState(null);
  const group = spawn.spawngroup_id;
  const point = useMemo(() => new Vector3(spawn.y, spawn.z, spawn.x), [spawn.x, spawn.y, spawn.z]);
  const status = useDraftActor(npc, point, spawn.heading, spawn.id);
  // Database Z can sit well above a slope. Match the loaded model's
  // actual feet, keeping the stored spawn position unchanged.
  const marker = useMemo(() => status === 'ready' ? groundFor({ ...spawn, id: previewId }) : null,
    [spawn, status]);
  useGroundMarker(marker, spawnYaw(spawn.heading));
  const frame = useDraftFrame(spawn);
  const hasNpc = !!npc;
  useEffect(() => {
    if (status === 'ready') {
      frame(true);
    } else if (!hasNpc) {
      frame();
    }
  }, [frame, status, hasNpc]);
  useEffect(() => {
    let live = true;
    const api = new Spire.SpireApiTypes.Spawn2Api(...Spire.SpireApi.cfg());
    const query = new Spire.SpireQueryBuilder().where('spawngroupID', '=', group).get();
    api.getSpawn2sCount(query).then(({ data }) => {
      const total = Number(data?.count ?? data);
      if (live && total > 0) {
        setCount(total);
      }
    }).catch(() => {}); // The group ID remains visible if counting is unavailable.
    return () => {
      live = false;
    };
  }, [Spire, group]);
  const detail = count > 1 ? `Group #${group} · ${count} spawns` : `Group #${group}`;
  return <ScenePanelFrame title="Assign NPC" closeUp={spawn} icon={PersonAddAlt} detail={detail}
    dirty={!!npc} disabled={status === 'loading'} busy={busy} onClose={onClose} onSave={onSave}
    error={status === 'missing' && 'Model unavailable in this client'}
    loadingModel={status === 'loading'} saveText="Assign to entire group">
    <NPCSearch selected={npc} onSelect={onSelect} disabled={busy} />
  </ScenePanelFrame>;
}

export function SpawnPlacement({ tool, spawn, npc, onClose, onPlaced }) {
  const { selectedZone, Spire } = useMainContext();
  const { changeSpawn, flushSpawn, loadCallback, trackEdit } = useZoneContext();
  const { openAlert } = useAlertContext();
  const moving = tool.kind === 'move';
  const [model, setModel] = useState(npc ?? null);
  const history = useDraftHistory(() => {
    const point = tool.point ?? (moving ? new Vector3(spawn.y, spawn.z, spawn.x) : null);
    return { point, heading: spawn?.heading ?? faceCamera(point) };
  });
  const { point, heading } = history.value;
  const setPoint = (point, token) => history.set(current => ({ ...current, point }), token);
  const setHeading = heading => history.set(current => ({ ...current, heading }), 'heading');
  const [repeat, setRepeat] = useState(false);
  const [mode, setMode] = useState(tool.kind === 'duplicate' ? 'copy' : 'single');
  const [name, setName] = useState('');
  const template = mode === 'template';
  const single = mode === 'single' || template;
  const newName = name.trim().replace(/\s+/g, '_');
  const invalidName = template && (!/[^_#0-9]/.test(newName) || new TextEncoder().encode(newName).length > 64);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const status = useDraftActor(model, point, heading, moving ? spawn.id : null);
  // A name edit only needs new lettering. Leave the model, pose and
  // ground marker in place while typing and never mutate the source NPC.
  useEffect(() => {
    if (status !== 'ready') {
      return;
    }
    const actor = gameController.SpawnController.spawns[previewId];
    const entry = actor?.spawnEntry.spawnentries?.[0];
    const label = template && !invalidName ? newName : model?.name;
    if (!label || !entry?.npc_type || entry.npc_type.name === label) {
      return;
    }
    entry.npc_type = { ...entry.npc_type, name: label };
    actor.createNameplate();
    gameController.SpawnController.layoutSpawnNameplates();
  }, [status, template, invalidName, newName, model]);
  const atOrigin = moving && point.z === spawn.x && point.x === spawn.y && point.y === spawn.z;
  // Existing spawn coordinates can describe a pivot several units above
  // the floor. Keep their database Z on a turn and draw at the actual feet.
  const marker = useMemo(() => atOrigin ? groundFor(spawn) : point, [atOrigin, spawn, point]);
  useGroundMarker(marker, spawnYaw(heading));
  const dirty = !!point && (moving || !!model) && (!atOrigin || heading !== spawn.heading);
  const title = moving ? 'Move & turn' : spawn ? 'Duplicate spawn' : 'Place NPC';

  const save = async () => {
    if (!dirty || busy || uncertain || invalidName) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (moving) {
        changeSpawn(spawn, atPoint(point, heading));
        const saved = await flushSpawn(spawn.id);
        if (saved === null) {
          // The zone writer reconciles the underlying spawn on failure.
          // Keep the independent preview so the user can retry or cancel.
          if (live.current) {
            setError('Could not confirm this move.');
          }
          return;
        }
        if (live.current) {
          onPlaced({ ...spawn, ...saved });
        }
        return;
      }
      const created = await trackEdit(single ? createSpawn(Spire, selectedZone, model, point, {
        heading, respawntime: spawn?.respawntime, variance: spawn?.variance, newName: template ? newName : undefined,
      }) : committedSpawn(spawn, flushSpawn).then(source =>
        copySpawn(Spire, selectedZone, source, atPoint(point, heading), mode)));
      if (!live.current) {
        return;
      }
      const placedNpc = template ? created.spawnentries[0].npc_type : model;
      try {
        await loadCallback({ type: 'create', spawn: created });
        const actors = gameController.SpawnController;
        if (actors.spawns[created.id]?.spawnEntry.npcTypeId !== placedNpc.id) {
          await actors.updateSpawn(created, placedNpc.id);
        }
      } catch {
        openAlert('Spawn saved. Reload the zone to refresh the model.', 'warning');
        return onClose();
      }
      if (!live.current) {
        return;
      }
      if (template) {
        openAlert(`Created ${sceneName(placedNpc)} #${placedNpc.id}`);
      }
      if (!repeat) {
        return onPlaced(created);
      }
      if (template) {
        // Repeat places another instance of the NPC we just created.
        setMode('single');
        setModel(placedNpc);
        setName('');
      } else {
        openAlert(`Placed ${sceneName(model)}`);
      }
      history.reset({ point: null, heading });
    } catch (err) {
      if (err instanceof PositionSaveFailed) {
        // We never posted a copy. The reconciled source can be retried
        // without risking a duplicate from an unconfirmed response.
        setError('Could not save the source spawn. Check its settings and try again.');
        return;
      }
      const message = editRejectionMessage(err, 'Could not place NPC');
      setError(message || 'Save unconfirmed. Reload the zone before retrying.');
      setUncertain(!message);
    } finally {
      if (live.current) {
        setBusy(false);
      }
    }
  };

  return <ScenePanel title={title} icon={moving ? OpenWith : PersonAddAlt} hidePlayer loadingModel={status === 'loading'}
    onPoint={setPoint} dirty={dirty} busy={busy} disabled={uncertain || invalidName || status === 'loading'} draggable history={history}
    error={error || (status === 'missing' && 'Model unavailable in this client')}
    onClose={onClose} onSave={save} saveText={moving ? (error ? 'Retry move' : 'Save') : template ? 'Create & place' : 'Place'}
    actions={!moving && <FormControlLabel label="Repeat" sx={{ mr: 'auto' }}
      control={<Checkbox size="small" disabled={busy} checked={repeat} onChange={(_, v) => setRepeat(v)} />} />}>
    <Stack spacing={1.5}>
      {!spawn && <div className="scene-switch" role="group" aria-label="NPC source">
        <button type="button" aria-pressed={!template} disabled={busy} onClick={() => setMode('single')}>Existing NPC</button>
        <button type="button" aria-pressed={template} disabled={busy} onClick={() => setMode('template')}>New from template</button>
      </div>}
      {moving || !single ? <strong>{spawnName(spawn, model)}</strong> :
        <NPCSearch label={template ? 'NPC template' : undefined} selected={model} onSelect={setModel} disabled={busy} />}
      {tool.kind === 'duplicate' && <TextField select label="Spawn group" value={mode} size="small"
        disabled={busy} onChange={event => {
          setMode(event.target.value);
          setModel(npc);
        }}>
        <MenuItem value="copy">Copy group and chances</MenuItem>
        <MenuItem value="link">Share group #{spawn.spawngroup_id}</MenuItem>
        <MenuItem value="single">New group with one NPC</MenuItem>
        <MenuItem value="template">New NPC from template</MenuItem>
      </TextField>}
      {template && <TextField size="small" disabled={busy} label="New NPC name" value={name}
        inputProps={{ maxLength: 64 }} error={!!name && invalidName} onChange={e => setName(e.target.value)} />}
      <Stack direction="row" alignItems="center" spacing={2}>
        <TextField type="number" size="small" label="Facing" value={heading} disabled={busy}
          sx={{ width: 94, flexShrink: 0 }} inputProps={{ min: 0, max: 512 }}
          onChange={e => setHeading(Math.max(0, Math.min(512, Number(e.target.value))))} />
        <Slider aria-label="Turn NPC" value={heading} max={512} disabled={busy}
          onChange={(_, value) => setHeading(value)} />
        <IconButton title="Face me" aria-label="Face me" disabled={!point || busy}
          onClick={() => setHeading(faceCamera(point))}><CenterFocusStrong /></IconButton>
      </Stack>
    </Stack>
  </ScenePanel>;
}
