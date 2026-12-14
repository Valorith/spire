import { spawnPreviewEntry, spawnWeightLabel } from '../../../viewer/helpers/spawnPlacement';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box, Button, Collapse, IconButton, Paper, Table, TableBody, TableCell,
  TableContainer, TableHead, TablePagination, TableRow, TextField, useMediaQuery,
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
import { editRejectionMessage, postEdit } from '../record-edit';
import { EntitySearch } from '../entity-search';
import { makeSpawnEntry } from '../nav-bar/spawn-nav/spawn-entries';

const pageSize = 50;

async function createSpawn(Spire, zone, npc, point) {
  const created = await postEdit(Spire, 'spawn_2', {
    name  : v4(),
    npc_id: npc.id,
    spawn : {
      _condition   : 0, cond_value   : 1, heading      : 0, max_expansion: -1, min_expansion: -1,
      pathgrid     : 0, respawntime  : 1200, variance     : 0,
      version      : Number(zone.version ?? 0), zone         : zone.short_name,
      x            : point.z, y            : point.x, z            : point.y,
    },
  });
  const entry = makeSpawnEntry(created.spawngroup_id, npc);
  return { ...created, spawnentries: [{ ...entry, npc_type: npc }] };
}

export const NpcDialog = ({ onClose }) => {
  const compact = useMediaQuery('(max-width: 700px)');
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
        const spawn = await createSpawn(Spire, selectedZone, npc, location);
        try {
          await loadCallback({ type: 'create', spawn });
          gameController.SpawnController.editSpawn(spawn);
          openAlert(`Created spawn #${spawn.id}`);
        } catch {
          openAlert(`Spawn #${spawn.id} saved. Reload the zone to refresh its model.`, 'warning');
        }
        onClose();
      })()).catch((error) => {
        const message = editRejectionMessage(error, 'Could not create spawn')
          ?? 'Could not confirm spawn creation. Reload the zone before retrying.';
        openAlert(message, 'warning');
      }).finally(() => setCreating(false));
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
      <Box sx={{
        display: 'grid', my: 2, gap: 1.5, alignItems: 'center',
        gridTemplateColumns: compact ? 'minmax(0, 1fr) auto' : '1fr 1.4fr auto',
        '@media (max-width: 375px)': { gridTemplateColumns: '1fr' },
      }}>
        <TextField size="small" label="Spawn Filter" value={filter} sx={{ gridColumn: compact ? '1 / -1' : 'auto' }}
          onChange={(event) => {
            setFilter(event.target.value); setPage(0);
          }} />
        <EntitySearch selected={npc} onSelect={setNpc} label="NPC for New Spawn"
          disabled={creating} sx={{ minWidth: 0 }} />
        <Button startIcon={<AddCircleIcon />} disabled={!npc || creating} onClick={place}>
          Add Spawn
        </Button>
      </Box>
      <TableContainer component={Paper} sx={{ background: 'transparent', maxHeight: '52vh' }}>
        <Table stickyHeader size="small" aria-label="Zone spawns"
          sx={compact ? { '& .MuiTableCell-root': { px: 0.75, overflowWrap: 'anywhere' } } : {}}>
          <TableHead>
            <TableRow>
              <TableCell>Spawn</TableCell>
              {!compact && <TableCell>NPC</TableCell>}
              {!compact && <TableCell>Location</TableCell>}
              <TableCell>Respawn (s)</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map((spawn) =>
              <Row key={spawn.id} spawn={spawn} onClose={onClose} disabled={creating} compact={compact} />)}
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

function Row({ spawn, onClose, disabled, compact }) {
  const [expanded, setExpanded] = useState(false);
  const entries = spawn.spawnentries?.filter(Boolean) ?? [];
  const previewId = gameController.SpawnController.spawns[spawn.id]?.spawnEntry?.npcTypeId;
  const name = spawnPreviewEntry(entries, previewId)?.npc_type.name ?? 'No associated spawns';
  const location = `X: ${spawn.x}, Y: ${spawn.y}, Z: ${spawn.z}`;
  const teleport = (editing = false) => {
    gameController.SpawnController.focusSpawn(spawn, editing);
    onClose();
  };
  return (
    <>
      <TableRow>
        {!compact && <TableCell>#{spawn.id}</TableCell>}
        <TableCell>
          {compact && `#${spawn.id} `}
          {name}
          {entries.length > 1 && (
            <IconButton aria-label="Show spawn entries" aria-expanded={expanded}
              size="small" onClick={() => setExpanded(!expanded)}>
              {expanded ? <KeyboardArrowUpIcon /> : <KeyboardArrowDownIcon />}
            </IconButton>
          )}
          {compact && <div>{location}</div>}
        </TableCell>
        {!compact && <TableCell>{location}</TableCell>}
        <TableCell>{spawn.respawntime}</TableCell>
        <TableCell sx={compact ? { width: 1 / 4, '& button': { display: 'flex', width: '100%' } } : { whiteSpace: 'nowrap' }}>
          <Button size="small" disabled={disabled} onClick={() => teleport()}>Teleport</Button>
          <Button size="small" disabled={disabled} onClick={() => {
            teleport(true);
            gameController.SpawnController.editSpawn(spawn);
          }}>Edit</Button>
        </TableCell>
      </TableRow>
      {entries.length > 1 && (
        <TableRow>
          <TableCell sx={{ p: 0 }} colSpan={compact ? 3 : 5}>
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
