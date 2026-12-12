import { spawnPreviewEntry, spawnWeightLabel } from '../../../viewer/helpers/spawnPlacement';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box, Button, Collapse, IconButton, Paper, Stack, Table, TableBody, TableCell,
  TableContainer, TableHead, TablePagination, TableRow, TextField,
} from '@mui/material';
import AddCircleIcon from '@mui/icons-material/AddCircle';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
import { v4 } from 'uuid';
import { CommonDialog } from './common';
import { gameController } from '../../../viewer/controllers/GameController';
import { useMainContext } from '../../main/context';
import { useZoneContext } from '../../zone/zone-context';
import { useAlertContext } from '../../../context/alerts';
import { EntitySearch } from '../entity-search';
import { makeSpawnEntry } from '../nav-bar/spawn-nav/spawn-entries';

const pageSize = 50;

async function createSpawn(Spire, zone, npc, point) {
  const groups = new Spire.SpireApiTypes.SpawngroupApi(...Spire.SpireApi.cfg());
  const spawns = new Spire.SpireApiTypes.Spawn2Api(...Spire.SpireApi.cfg());
  const entries = new Spire.SpireApiTypes.SpawnentryApi(...Spire.SpireApi.cfg());
  const { data: group } = await groups.createSpawngroup({ spawngroup: { name: v4() } });
  const entry = makeSpawnEntry(group.id, npc);
  let created;
  try {
    created = (await spawns.createSpawn2({
      spawn2: {
        _condition   : 0, cond_value   : 1, heading      : 0, max_expansion: -1, min_expansion: -1,
        pathgrid     : 0, respawntime  : 1200, spawngroup_id: group.id, variance     : 0,
        version      : Number(zone.version ?? 0), zone         : zone.short_name,
        x            : point.z, y            : point.x, z            : point.y,
      },
    })).data;
    await entries.createSpawnentry({ spawnentry: entry });
  } catch (error) {
    if (created) {
      await spawns.deleteSpawn2({ id: created.id });
    }
    await groups.deleteSpawngroup({ id: group.id });
    throw error;
  }
  return { ...created, spawnentries: [{ ...entry, npc_type: npc }] };
}

export const NpcDialog = ({ onClose }) => {
  const [filter, setFilter] = useState('');
  const [npc, setNpc] = useState(null);
  const [page, setPage] = useState(0);
  const [picking, setPicking] = useState(false);
  const [creating, setCreating] = useState(false);
  const cancel = useRef(null);
  const { selectedZone, Spire } = useMainContext();
  const { spawns, loadCallback, trackEdit } = useZoneContext();
  const { openAlert } = useAlertContext();

  const rows = useMemo(() => {
    const search = filter.trim().toLowerCase();
    if (!search) {
      return spawns;
    }
    return spawns.filter((spawn) =>
      [spawn.id, spawn.spawngroup_id].some((id) => String(id) === search) ||
      spawn.spawnentries?.some((entry) => entry && (String(entry.npc_id) === search ||
        entry.npc_type?.name?.toLowerCase().includes(search))));
  }, [spawns, filter]);

  useEffect(() => () => cancel.current?.(null), []);
  const place = () => {
    const zone = gameController.ZoneController;
    if (!npc || creating || zone.pickingRaycast) {
      return;
    }
    setPicking(true);
    zone.pickRaycastForLoc((location) => {
      cancel.current = null;
      setPicking(false);
      if (!location) {
        return;
      }
      setCreating(true);
      return trackEdit((async () => {
        let spawn;
        try {
          spawn = await createSpawn(Spire, selectedZone, npc, location);
          await loadCallback({ type: 'create', spawn });
          gameController.SpawnController.editSpawn(spawn);
          openAlert(`Created spawn #${spawn.id}`);
          onClose();
        } catch {
          if (spawn) {
            openAlert(`Spawn #${spawn.id} saved. Reload the zone to refresh its model.`, 'warning');
            onClose();
          } else {
            openAlert('Could not create spawn', 'warning');
          }
        } finally {
          setCreating(false);
        }
      })());
    });
    cancel.current = zone.activeRaycastCleanup;
  };

  if (picking) {
    return null;
  }
  const currentPage = Math.min(page, Math.max(0, Math.ceil(rows.length / pageSize) - 1));
  return (
    <CommonDialog fullWidth onClose={onClose} title={`Spawns (${rows.length})`}
      doneDisabled={creating} noEscClose={creating}>
      <Stack direction="row" spacing={1.5} sx={{ my: 2 }} alignItems="center">
        <TextField size="small" label="Spawn Filter" value={filter} sx={{ flex: 1 }}
          onChange={(event) => {
            setFilter(event.target.value); setPage(0);
          }} />
        <EntitySearch selected={npc} onSelect={setNpc} label="NPC for New Spawn"
          disabled={creating} sx={{ flex: 1.4, minWidth: 0 }} />
        <Button startIcon={<AddCircleIcon />} disabled={!npc || creating} onClick={place}>
          Add Spawn
        </Button>
      </Stack>
      <TableContainer component={Paper} sx={{ background: 'transparent', maxHeight: '52vh' }}>
        <Table stickyHeader size="small" aria-label="Zone spawns">
          <TableHead>
            <TableRow>
              <TableCell>Spawn</TableCell>
              <TableCell>NPC</TableCell>
              <TableCell>Location</TableCell>
              <TableCell>Respawn (s)</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map((spawn) =>
              <Row key={spawn.id} spawn={spawn} onClose={onClose} disabled={creating} />)}
          </TableBody>
        </Table>
      </TableContainer>
      {rows.length > pageSize && (
        <TablePagination component="div" count={rows.length} page={currentPage}
          rowsPerPage={pageSize} rowsPerPageOptions={[pageSize]}
          onPageChange={(_, value) => setPage(value)} />
      )}
    </CommonDialog>
  );
};

function Row({ spawn, onClose, disabled }) {
  const [expanded, setExpanded] = useState(false);
  const entries = spawn.spawnentries?.filter(Boolean) ?? [];
  const previewId = gameController.SpawnController.spawns[spawn.id]?.spawnEntry?.npcTypeId;
  const name = spawnPreviewEntry(entries, previewId)?.npc_type.name ?? 'No associated spawns';
  const teleport = (editing = false) => {
    gameController.SpawnController.focusSpawn(spawn, editing);
    onClose();
  };
  return (
    <>
      <TableRow>
        <TableCell>#{spawn.id}</TableCell>
        <TableCell>
          {name}
          {entries.length > 1 && (
            <IconButton aria-label="Show spawn entries" aria-expanded={expanded}
              size="small" onClick={() => setExpanded(!expanded)}>
              {expanded ? <KeyboardArrowUpIcon /> : <KeyboardArrowDownIcon />}
            </IconButton>
          )}
        </TableCell>
        <TableCell>X: {spawn.x}, Y: {spawn.y}, Z: {spawn.z}</TableCell>
        <TableCell>{spawn.respawntime}</TableCell>
        <TableCell sx={{ whiteSpace: 'nowrap' }}>
          <Button size="small" disabled={disabled} onClick={() => teleport()}>Teleport</Button>
          <Button size="small" disabled={disabled} onClick={() => {
            teleport(true);
            gameController.SpawnController.editSpawn(spawn);
          }}>Edit</Button>
        </TableCell>
      </TableRow>
      {entries.length > 1 && (
        <TableRow>
          <TableCell sx={{ p: 0 }} colSpan={5}>
            <Collapse in={expanded} unmountOnExit>
              <Box sx={{ p: 1 }}>
                {entries.map((entry) => (
                  <div key={entry.npc_id}>{entry.npc_type?.name ?? entry.npc_id} · {spawnWeightLabel(entry, entries)}</div>
                ))}
              </Box>
            </Collapse>
          </TableCell>
        </TableRow>
      )}
    </>
  );
}
