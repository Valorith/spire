import React, { useMemo, useRef, useState } from 'react';
import { Box, IconButton, Table, TableBody, TableCell, TableHead, TableRow, TextField } from '@mui/material';
import DeleteIcon from '@mui/icons-material/Delete';
import TuneIcon from '@mui/icons-material/Tune';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import MapOutlined from '@mui/icons-material/MapOutlined';
import Public from '@mui/icons-material/Public';
import { CommonDialog } from '../../dialogs/common';
import { useDiscardGuard } from '../../provider';
import { matches, zoneNpcs } from '../../scene/library/placement';
import { EntitySearch } from '../../entity-search';
import { useZoneContext } from '../../../zone/zone-context';
import { useMainContext } from '../../../main/context';
import { useAlertContext } from '../../../../context/alerts';
import { committedSpawn } from './spawn-edits';
import { entryPayload, dropSpawnEntry, makeSpawnEntry, saveSpawnEntries, validChances, validEntry } from './spawn-entries';
import { SpawnChances } from './spawn-chances';
import { AssignNPC } from '../../scene/spawn-placement';
import './spawn-search.scss';

function SpawnEntrySearch({ spawns, disabled, exclude, onSelect }) {
  const [zoneOnly, setZoneOnly] = useState(false);
  const [open, setOpen] = useState(false);
  const input = useRef(null);
  const searchZone = useMemo(() => {
    const rows = zoneNpcs(spawns).sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '') || a.id - b.id);
    return query => {
      if (!query) return rows;
      if (/^\d+$/.test(query)) return rows.filter(npc => npc.id === Number(query));
      return rows.filter(npc => matches(npc, query));
    };
  }, [spawns]);

  return <div className="spawn-entry-search">
    <EntitySearch id="add-new-spawn" label="Add New Spawn" selected={null} disabled={disabled}
      inputRef={input} open={open} openOnFocus clearOnBlur={false} selectOnFocus={false}
      onOpen={() => setOpen(true)} onClose={() => setOpen(false)}
      localSearch={zoneOnly ? searchZone : undefined} browse
      noOptionsText={zoneOnly ? 'No matching NPCs in this zone' : 'No matching NPCs'}
      disablePortal={false} componentsProps={{
        popper: { placement: 'bottom-start', sx: { zIndex: 200160, minWidth: 'min(390px, 92vw)' } },
        paper: { className: 'sage-key-options' },
      }}
      renderOption={({ key, ...props }, npc) => <li {...props} key={npc.id}>
        <span>{npc.name?.replaceAll('_', ' ')}</span><small>Lv. {npc.level ?? '?'} · #{npc.id}</small>
      </li>}
      exclude={exclude} onSelect={onSelect} />
    <div className="scene-switch" role="group" aria-label="NPC search scope">
      {[[true, MapOutlined, 'This zone'], [false, Public, 'Global']].map(([local, Icon, label]) =>
        <button type="button" key={label} aria-pressed={zoneOnly === local} disabled={disabled}
          onMouseDown={e => e.preventDefault()}
          onClick={() => {
            setZoneOnly(local);
            input.current?.focus();
            setOpen(true);
          }}>
          <Icon />{label}
        </button>)}
    </div>
  </div>;
}

function EntryRules({ entry, setField, saving }) {
  const number = (key, label, min, max, fallback) => {
    const value = entry[key] ?? fallback;
    const invalid = !Number.isInteger(value) || value < min || value > max ||
      (key.endsWith('expansion') && entry.max_expansion >= 0 && entry.min_expansion > entry.max_expansion);
    return (
      <TextField disabled={saving} size="small" type="number" label={label} value={value} error={invalid}
        inputProps={{ min, max, step: 1 }}
        onChange={({ target }) => setField(key, target.value === '' ? '' : target.valueAsNumber)} />
    );
  };
  const flags = (key, label) => (
    <TextField disabled={saving} size="small" label={label} value={entry[key] ?? ''} inputProps={{ maxLength: 100 }}
      onChange={({ target }) => setField(key, target.value || null)} />
  );
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1.5, py: 1 }}>
      {number('min_time', 'Start hour', 0, 24, 0)}
      {number('max_time', 'End hour', 0, 24, 0)}
      {number('min_expansion', 'Min expansion', -1, 127, -1)}
      {number('max_expansion', 'Max expansion', -1, 127, -1)}
      {flags('content_flags', 'Required flags')}
      {flags('content_flags_disabled', 'Disabled flags')}
      {number('condition_value_filter', 'Condition value', 0, 65535, 1)}
    </Box>
  );
}

export const AddEditSpawnDialog = ({ onClose, entries, spawn, assign = false, addition, chances, inline }) => {
  const { Spire } = useMainContext();
  const { openAlert } = useAlertContext();
  const { spawns, setSpawns, flushSpawn, trackEdit, journal } = useZoneContext();
  const latest = useRef(spawns);
  latest.current = spawns;
  const [draft, setDraft] = useState(() => addition ? dropSpawnEntry(spawn.spawngroup_id, entries, addition) : entries);
  const [saving, setSaving] = useState(false);
  const [expanded, setExpanded] = useState(null);
  const dirty = draft !== entries;
  useDiscardGuard('spawn entry', dirty, saving);
  const total = draft.reduce((sum, row) => sum + Number(row.chance), 0);
  const groupId = spawn.spawngroup_id;
  const valid = validChances(draft);

  const save = async () => {
    const committed = await committedSpawn(spawn, flushSpawn);
    await saveSpawnEntries(Spire, groupId, entries, draft);
    const snapshot = rows => ({ entries: rows.map(entry => entryPayload(entry, groupId)) });
    const changes = snapshot(draft);
    journal.record([{ resource: 'spawnentry', id: groupId, expected: snapshot(entries), changes }],
      [changes], 'Spawn group #' + groupId);
    const sameGroup = (row) => row.spawngroup_id === groupId;
    const updated = (row) => ({ ...row, spawnentries: draft });
    setSpawns((rows) => rows.map((row) => sameGroup(row) ? updated(row) : row));
    const controller = window.gameController.SpawnController;
    let stale = false;
    for (const member of latest.current.filter(sameGroup)) {
      const row = member.id === spawn.id ? committed : latest.current.find((s) => s.id === member.id);
      if (!row || !sameGroup(row)) {
        continue;
      }
      try {
        const previewId = controller.spawns[row.id]?.spawnEntry?.npcTypeId;
        const keep = draft.some((entry) => entry.npc_id === previewId && entry.npc_type);
        await controller.updateSpawn(updated(row), keep ? previewId : undefined);
      } catch {
        stale = true;
      }
    }
    if (stale) openAlert('Entries saved. Reload the zone to refresh the model.', 'warning');
    else openAlert('Updated spawn entries');
  };

  const finish = async (commit) => {
    if (saving) {
      return;
    }
    if (commit) {
      if (!valid) {
        return;
      }
      setSaving(true);
      try {
        await trackEdit(save());
      } catch (error) {
        openAlert(error.message || 'Could not save spawn entries', 'warning');
        setSaving(false);
        return;
      }
    }
    onClose();
  };

  if (inline) return inline({ draft, setDraft, finish, saving, disabled: !dirty || !valid || saving,
    shared: spawns.filter(row => row.spawngroup_id === groupId).length });

  if (addition || chances) {
    return <SpawnChances spawn={spawn} addition={addition} draft={draft} setDraft={setDraft} total={total}
      saving={saving} disabled={!dirty || !valid || saving} finish={finish} EntryRules={EntryRules} />;
  }

  if (assign) {
    return <AssignNPC spawn={spawn} npc={draft[0]?.npc_type ?? null} busy={saving}
      onSelect={npc => setDraft(npc ? [{ ...makeSpawnEntry(groupId, npc), npc_type: npc }] : entries)}
      onSave={() => finish(true)} onClose={() => finish(false)} />;
  }

  return (
    <CommonDialog modal fullWidth maxWidth="sm" title="Add/Edit Spawn Entries" onClose={finish} cancelButton
      doneText="Save" doneDisabled={!dirty || !valid || saving} noEscClose={saving}>
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell>NPC</TableCell>
            <TableCell>Level</TableCell>
            <TableCell sx={{ color: valid ? undefined : 'error.main' }}>Weight ({total})</TableCell>
            <TableCell />
          </TableRow>
        </TableHead>
        <TableBody>
          {draft.map((entry) => {
            const name = entry.npc_type?.name ?? `NPC #${entry.npc_id}`;
            return (
              <React.Fragment key={entry.npc_id}>
                <TableRow>
                  <TableCell>{name}</TableCell>
                  <TableCell>{entry.npc_type?.level}</TableCell>
                  <TableCell>
                    <TextField
                      size="small" type="number" disabled={saving}
                      inputProps={{ min: 0, max: 32767, step: 1, 'aria-label': `${name} chance` }}
                      sx={{ width: 90 }} value={entry.chance}
                      error={!Number.isInteger(entry.chance) || entry.chance < 0 || entry.chance > 32767}
                      onChange={({ target }) => {
                        const chance = target.value === '' ? '' : target.valueAsNumber;
                        setDraft((list) => list.map((row) => row === entry ? { ...row, chance } : row));
                      }}
                    />
                  </TableCell>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>
                    <IconButton aria-label={`Rules for ${name}`} disabled={saving}
                      color={validEntry(entry) ? 'default' : 'error'} aria-expanded={expanded === entry.npc_id}
                      onClick={() => setExpanded(expanded === entry.npc_id ? null : entry.npc_id)}>
                      <TuneIcon />
                    </IconButton>
                    <IconButton aria-label={`Open ${name} NPC editor`}
                      onClick={() => window.open(`${Spire.SpireApi.remoteUrl ?? ''}/npc/${entry.npc_id}`, '_blank', 'noopener')}>
                      <OpenInNewIcon />
                    </IconButton>
                    <IconButton aria-label={`Remove ${name}`} disabled={saving}
                      onClick={() => setDraft((list) => list.filter((row) => row !== entry))}>
                      <DeleteIcon />
                    </IconButton>
                  </TableCell>
                </TableRow>
                {expanded === entry.npc_id && (
                  <TableRow>
                    <TableCell colSpan={4}>
                      <EntryRules entry={entry} saving={saving} setField={(key, value) =>
                        setDraft((list) => list.map((row) => row === entry ? { ...row, [key]: value } : row))} />
                    </TableCell>
                  </TableRow>
                )}
              </React.Fragment>
            );
          })}
        </TableBody>
      </Table>
      <SpawnEntrySearch spawns={spawns} disabled={saving} exclude={draft.map((entry) => entry.npc_id)}
        onSelect={(npc) => {
          if (!npc) {
            return;
          }
          const row = makeSpawnEntry(groupId, npc, Math.max(0, 100 - total));
          setDraft((list) => [...list, { ...row, npc_type: npc }]);
        }}
      />
    </CommonDialog>
  );
};
