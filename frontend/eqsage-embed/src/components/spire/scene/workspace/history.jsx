import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Stack } from '@mui/material';
import History from '@mui/icons-material/History';
import Undo from '@mui/icons-material/Undo';
import Redo from '@mui/icons-material/Redo';
import { useZoneContext } from '../../../zone/zone-context';
import { gameController } from '../../../../viewer/controllers/GameController';
import { useAlertContext } from '../../../../context/alerts';
import { useDiscardGuard } from '../../provider';
import { editRejectionMessage } from '../../record-edit';
import { ScenePanelFrame } from '../scene-panel';
import { useLayoutWrites } from './use-layout-writes';
import { entityPoint } from './layout';

export function EditHistory({ locations, close, direction }) {
  const { journal, spawns, doors } = useZoneContext();
  const { past, future, busy } = useSyncExternalStore(journal.subscribe, journal.snapshot);
  const writer = useLayoutWrites(locations);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const { openAlert } = useAlertContext();
  const lock = useRef(false);
  useDiscardGuard('history', false, busy || pending);
  const replay = async redo => {
    if (busy || lock.current) return;
    lock.current = true;
    setPending(true);
    setError('');
    const entry = (redo ? future : past).at(-1);
    try {
      await writer.replay(redo);
      if (direction) {
        if (entry) openAlert((redo ? 'Redid ' : 'Undid ') + entry.label);
        close();
      }
    } catch (err) {
      setError(editRejectionMessage(err, 'Cannot apply this change.') || 'Save unconfirmed. Reload to verify.');
    } finally {
      lock.current = false;
      setPending(false);
    }
  };
  const start = useRef(false);
  useEffect(() => {
    if (!direction || start.current) return;
    start.current = true;
    replay(direction === 'redo');
  }, [direction]);
  const focus = entry => {
    const { resource, id, expected } = entry.rows[0];
    const spawn = spawns.find(row => ['placement', 'spawn_2'].includes(resource) ? row.id === id : ['spawngroup', 'spawnentry'].includes(resource)
      ? row.spawngroup_id === id : ['npc_type', 'loot'].includes(resource) && row.spawnentries?.some(e => e.npc_id === id));
    if (spawn) return gameController.SpawnController.focusSpawn(spawn, true);
    if (resource === 'placement') return openAlert('Spawn is currently removed.', 'warning');
    const kind = ({ ground_spawn: 'groundSpawn', zone_point: 'zonePoint' })[resource] ?? resource;
    const records = kind === 'door' ? doors : locations[kind];
    const point = entityPoint(kind, (records || []).find(row => row.id === id) ?? expected);
    if (point) gameController.CameraController.focusPlacement(point, { panelWidth: 380 });
    else openAlert('No visible placement for this change.', 'warning');
  };
  return <ScenePanelFrame title="Edit history" icon={History} busy={pending || busy} onClose={close}
    error={error} actions={<>
      <Button disabled={!past.length || busy || pending} startIcon={<Undo />} onClick={() => replay(false)}>Undo</Button>
      <Button disabled={!future.length || busy || pending} startIcon={<Redo />} onClick={() => replay(true)}>Redo</Button>
    </>}>
    <Stack spacing={0.5}>
      {!past.length && !future.length && <span>No saved changes</span>}
      {[...past].reverse().map((entry, i) => <Button key={i} disabled={busy || pending} sx={{ justifyContent: 'start' }}
        onClick={() => focus(entry)}>{entry.label}</Button>)}
    </Stack>
  </ScenePanelFrame>;
}
