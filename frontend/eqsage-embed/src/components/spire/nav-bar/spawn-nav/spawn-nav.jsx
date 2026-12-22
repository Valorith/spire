import { spawnPreviewEntry, spawnWeightLabel } from '../../../../viewer/helpers/spawnPlacement';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Box, Button, Divider, IconButton, MenuItem, Stack, TextField, Typography,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import MoreHoriz from '@mui/icons-material/MoreHoriz';
import DeleteIcon from '@mui/icons-material/Delete';
import CenterFocusStrongIcon from '@mui/icons-material/CenterFocusStrong';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import { useConfirm } from 'material-ui-confirm';
import { AddEditSpawnDialog } from './add-edit-spawn-dialog';
import { SpawnGrid } from './spawn-grid';
import { SpawnGroupMenu } from './spawn-group-menu';
import { deleteSpawn, PositionSaveFailed } from './spawn-edits';
import { RecordConflict } from '../../record-edit';
import { SpawnPropertiesDialog } from './spawn-properties-dialog';
import { NpcAdjustments } from '../../scene/npc-adjustments';
import { NumericField } from '../../numeric-field';
import { canUseSceneShortcut, hasScenePopup } from '../../../../viewer/common/shortcuts';
import { useOverlayContext } from '../../provider';
import { useAlertContext } from '../../../../context/alerts';
import { useZoneContext } from '../../../zone/zone-context';
import { useMainContext } from '../../../main/context';
import { gameController } from '../../../../viewer/controllers/GameController';
import './spawn-nav.scss';
import { Encounter } from '../../scene/encounter';
import { TransformButton } from '../../scene/workspace/launch';

const emptyEntries = [];

export default function SpawnNavBar({ loadingRecords, onLock, onInspect, minimizedPanels, togglePanel }) {
  const [advanced, setAdvanced] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  const [index, setIndex] = useState(0);
  const [editor, setEditor] = useState(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [adjusting, setAdjusting] = useState(false);
  const [group, setGroup] = useState(null);
  const cancelPick = useRef(null);
  const preview = useRef(null);
  const { openAlert } = useAlertContext();
  const { selectedZone, Spire, setRightDrawerOpen } = useMainContext();
  const { dialogState, closeDialogs } = useOverlayContext();
  const { spawns, loadCallback, changeSpawn, flushSpawn, trackEdit, revision } = useZoneContext();
  const spawn = spawns.find((s) => s.id === selectedId);
  const current = useRef(selectedId);
  current.current = selectedId;
  const entries = useMemo(() => spawn?.spawnentries?.filter(Boolean) ?? emptyEntries, [spawn?.spawnentries]);
  const confirm = useConfirm();
  const controller = gameController.SpawnController;
  // A preview may finish while the user selects this or another spawn.
  // Resolve the editor's NPC from the committed visual on every render.
  const npc = spawnPreviewEntry(entries, controller.spawns[selectedId]?.spawnEntry?.npcTypeId);

  const close = useCallback(() => {
    setGroup(null);
    cancelPick.current?.(null);
    setAdvanced(false);
    setSelectedId(null);
    setEditor(null);
    controller.clearSpawnSelection();
  }, [controller]);

  useEffect(() => {
    onInspect(spawn?.id ?? null);
    return () => onInspect(null);
  }, [onInspect, spawn?.id]);
  const locked = busy || picking || Boolean(editor) || adjusting;
  useEffect(() => {
    onLock(locked, adjusting && !busy && !picking && !editor);
    return () => onLock(false);
  }, [locked, onLock, adjusting, busy, picking, editor]);
  const hasSpawn = Boolean(spawn && (advanced || !npc?.npc_type));
  useEffect(() => {
    setRightDrawerOpen(hasSpawn);
    return () => setRightDrawerOpen(false);
  }, [hasSpawn, setRightDrawerOpen]);

  useEffect(() => {
    if (spawn && controller.selectedSpawnId === spawn.id && !controller.spawns[spawn.id]) {
      controller.showTargetRing(spawn);
    }
  }, [controller, spawn]);

  useEffect(() => {
    if (selectedId === null) {
      return;
    }
    return () => {
      void flushSpawn(selectedId);
    };
  }, [selectedId, flushSpawn]);

  useEffect(() => {
    // Play can own a target ring even when the encounter editor is closed.
    if (loadingRecords || (selectedId != null && (dialogState.doors || dialogState.items || dialogState.locations))) {
      close();
    }
  }, [loadingRecords, selectedId, dialogState.doors, dialogState.items, dialogState.locations, close]);

  useEffect(() => {
    if (!selectedZone) {
      return;
    }
    const select = async (row) => {
      if (Number.isInteger(row.gridIdx)) {
        setIndex(row.gridIdx);
        return;
      }
      if (!await closeDialogs()) {
        return false;
      }
      setAdvanced(false);
      setSelectedId(row.id);
      setEditor(null);
      setIndex(0);
    };
    controller.addClickCallback(select);
    return () => {
      controller.removeClickCallback(select);
      preview.current = null;
      setBusy(false);
      close();
    };
  }, [selectedZone, controller, closeDialogs, close]);

  const pickLocation = useCallback((commit) => {
    const zone = gameController.ZoneController;
    if (!zone.scene || zone.pickingRaycast) {
      return;
    }
    setPicking(true);
    zone.pickRaycastForLoc((location) => {
      cancelPick.current = null;
      setPicking(false);
      if (location) {
        commit({ x: location.z, y: location.x, z: location.y });
      }
    });
    cancelPick.current = zone.activeRaycastCleanup;
  }, []);

  const move = useCallback(() => {
    if (!spawn || busy || picking) {
      return;
    }
    pickLocation((values) => changeSpawn(spawn, values));
  }, [spawn, busy, picking, changeSpawn, pickLocation]);

  useEffect(() => {
    if (!spawn || editor || locked || Object.values(dialogState).some(Boolean)) {
      return;
    }
    const handleKey = (event) => {
      if (gameController.ZoneController.pickingRaycast || event.defaultPrevented) {
        return;
      }
      if (event.key === 'Escape' && !hasScenePopup()) {
        close();
      } else if (event.key?.toLowerCase() === 'r' && canUseSceneShortcut(event)) {
        event.preventDefault();
        move();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [close, dialogState, spawn, editor, move, locked]);


  useEffect(() => {
    const canvas = gameController.canvas;
    if (!canvas || loadingRecords || locked) {
      return;
    }
    const show = (event) => setGroup(event.detail);
    canvas.addEventListener('sage-spawn-group', show);
    canvas.addEventListener('sage-close-spawn', close);
    return () => {
      canvas.removeEventListener('sage-spawn-group', show);
      canvas.removeEventListener('sage-close-spawn', close);
    };
  }, [loadingRecords, locked, close]);

  const previewNpc = async (row, nextId) => {
    const request = Symbol();
    preview.current = request;
    setBusy(true);
    try {
      await controller.updateSpawn(row, nextId);
    } catch {
      if (preview.current === request) {
        openAlert(`Could not preview NPC #${nextId}`, 'warning');
      }
    } finally {
      if (preview.current === request) {
        preview.current = null;
        setBusy(false);
      }
    }
  };
  const groupSpawn = group && spawns.find(row => row.id === group.id);
  const menu = groupSpawn && (
    <SpawnGroupMenu anchor={group} row={groupSpawn}
      currentId={controller.spawns[group.id]?.spawnEntry.npcTypeId}
      onChoose={previewNpc} onClose={() => setGroup(null)} />
  );
  if (!spawn) {
    return menu || null;
  }

  const remove = async () => {
    try {
      await confirm({ title: 'Delete Spawn', description: `Delete spawn #${spawn.id}?` });
    } catch {
      return;
    }
    setBusy(true);
    try {
      await trackEdit(deleteSpawn(Spire, spawn, flushSpawn));
      await loadCallback({ type: 'deleteSpawn', spawn });
      // The request may outlast this selection. Leave a newer one open.
      if (current.current === spawn.id) close();
      openAlert(`Deleted spawn #${spawn.id}`);
    } catch (error) {
      if (error instanceof PositionSaveFailed) {
        openAlert('Could not save the position. The spawn was not deleted.', 'warning');
        return;
      }
      openAlert(error instanceof RecordConflict
        ? `Spawn #${spawn.id} changed. Reload the zone before deleting.`
        : `Could not delete spawn #${spawn.id}`, 'warning');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {menu}
      {editor && editor !== 'entries' && (
        <SpawnPropertiesDialog spawn={spawn} npc={npc} kind={editor} onClose={() => setEditor(null)} />
      )}
      {editor === 'entries' && (
        <AddEditSpawnDialog
          open spawn={spawn} entries={entries}
          onClose={() => setEditor(null)}
        />
      )}
      {!advanced && npc?.npc_type ? <Encounter key={spawn.id} spawn={spawn} npc={npc.npc_type}
        minimizedPanels={minimizedPanels} togglePanel={togglePanel}
        entries={entries} preview={previewNpc} locked={locked} disabled={busy || picking || !!group}
        onEditing={setAdjusting} close={close} advanced={() => setAdvanced(true)}
        editEntries={() => setEditor('entries')} /> : <Box
        component="aside" aria-label="Spawn editor" className="nav-bg nav-bg-open"
        sx={{
          width        : 'min(340px, calc(100vw - 86px))', position     : 'fixed',
          top          : 0, bottom       : 0, overflowY    : 'auto', padding      : '14px',
          pointerEvents: 'auto', zIndex       : 100000,
        }}
      >
        <Stack key={spawn.id} spacing={1.5}>
          {npc?.npc_type && <Button disabled={locked} onClick={() => setAdvanced(false)}>‹ Back to encounter</Button>}
          <Stack direction="row" alignItems="center">
            <Typography variant="h6" sx={{ flex: 1 }}>Spawn #{spawn.id}</Typography>
            <TransformButton kind="npc" row={spawn} disabled={locked} />
            <IconButton aria-label="Spawn actions" title="Spawn actions" disabled={locked}
              onClick={event => {
                const { left, bottom } = event.currentTarget.getBoundingClientRect();
                gameController.canvas.dispatchEvent(new CustomEvent('sage-spawn-tools', {
                  detail: { id: spawn.id, left, top: bottom },
                }));
              }}>
              <MoreHoriz />
            </IconButton>
            <IconButton aria-label="Focus spawn" title="Focus spawn" disabled={locked}
              onClick={() => controller.focusSpawn(spawn)}>
              <CenterFocusStrongIcon />
            </IconButton>
            <IconButton aria-label="Delete spawn" disabled={locked} onClick={remove}>
              <DeleteIcon />
            </IconButton>
            <IconButton aria-label="Close spawn editor" disabled={adjusting} onClick={close}>
              <CloseIcon />
            </IconButton>
          </Stack>
          <Stack direction="row" alignItems="center">
            <TextField
              size="small" select fullWidth disabled={!entries.length || locked}
              label={`Group #${spawn.spawngroup_id}`}
              value={npc?.npc_id ?? ''}
              onChange={(event) => previewNpc(spawn, event.target.value)}
            >
              {entries.map((entry) => (
                <MenuItem key={entry.npc_id} value={entry.npc_id} disabled={!entry.npc_type}>
                  {entry.npc_type?.name ?? `NPC #${entry.npc_id}`} · {spawnWeightLabel(entry, entries)}
                </MenuItem>
              ))}
            </TextField>
            <IconButton
              aria-label="Open NPC editor" title="Open NPC editor in a new tab" disabled={!npc?.npc_id || locked}
              onClick={() => window.open(`${Spire.SpireApi.remoteUrl ?? ''}/npc/${npc.npc_id}`, '_blank', 'noopener')}
            >
              <OpenInNewIcon />
            </IconButton>
          </Stack>
          {npc?.npc_type && !editor && <NpcAdjustments key={npc.npc_id} spawn={spawn}
            npc={npc.npc_type} disabled={busy || picking || !!group} onEditing={setAdjusting} />}
          <Stack direction="row" spacing={0.75} sx={{ '& button': { px: 0.5, whiteSpace: 'nowrap' } }}>
            <Button fullWidth variant="outlined" disabled={locked || !npc?.npc_id}
              onClick={() => setEditor('npc')}>Edit NPC</Button>
            <Button fullWidth variant="outlined" disabled={locked || !spawn.spawngroup_id}
              onClick={() => setEditor('group')}>Edit Group</Button>
            <Button fullWidth variant="outlined" disabled={locked}
              onClick={() => setEditor('spawn')}>Rules</Button>
          </Stack>
          <Button variant="outlined" disabled={locked} onClick={() => setEditor('entries')}>
            Add/Edit Spawn Entries{entries.length > 1 ? ` (${entries.length})` : ''}
          </Button>
          <Divider />
          <Stack spacing={1.5} key={revision}>
            <Stack direction="row" spacing={0.75}>
              {['x', 'y', 'z'].map((key) => (
                <NumericField key={key} label={key.toUpperCase()} ariaLabel={`Spawn ${key.toUpperCase()}`}
                  value={spawn[key]} disabled={locked}
                  onValue={(value) => changeSpawn(spawn, { [key]: value })} />
              ))}
            </Stack>
            <Stack direction="row" spacing={0.75}>
              <NumericField label="Facing" value={spawn.heading ?? 0} min={0} max={512} disabled={locked}
                onValue={(heading) => changeSpawn(spawn, { heading })} />
              <Button fullWidth variant="outlined" disabled={locked} onClick={move}>Move [R]</Button>
            </Stack>
            <Stack direction="row" spacing={0.75}>
              <NumericField label="Respawn (s)" value={spawn.respawntime ?? 0} min={0} step={1} disabled={locked}
                onValue={(respawntime) => changeSpawn(spawn, { respawntime })} />
              <NumericField label="Variance (s)" value={spawn.variance ?? 0} min={0} step={1} disabled={locked}
                onValue={(variance) => changeSpawn(spawn, { variance })} />
            </Stack>
          </Stack>
          <Divider />
          <SpawnGrid key={spawn.id} spawn={spawn} index={index} setIndex={setIndex}
            busy={locked} setBusy={setBusy} pickLocation={pickLocation} />
        </Stack>
      </Box>}
    </>
  );
}
