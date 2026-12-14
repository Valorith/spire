import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Box, Button, LinearProgress, MenuItem, TextField } from '@mui/material';
import { CommonDialog } from '../../dialogs/common';
import { useDiscardGuard } from '../../provider';
import { useMainContext } from '../../../main/context';
import { useZoneContext } from '../../../zone/zone-context';
import { useAlertContext } from '../../../../context/alerts';
import { RecordConflict } from '../../record-edit';
import { committedSpawn } from './spawn-edits';
import { properties, propertyApi, propertyChanges } from './spawn-properties';
import { spawnPreviewEntry } from '../../../../viewer/helpers/spawnPlacement';
import { VisualProperties } from '../../scene/visual-properties';
import { useDraftHistory } from '../../scene/draft-history';

export function SpawnPropertiesDialog({ spawn, npc, kind, view, onClose }) {
  const { Spire, gameController } = useMainContext();
  const { spawns, setSpawns, flushSpawn, trackEdit } = useZoneContext();
  const { openAlert } = useAlertContext();
  const [original, setOriginal] = useState(null);
  const history = useDraftHistory({});
  const { value: draft, set: setDraft, reset } = history;
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [retry, setRetry] = useState(0);
  const { title, fields } = properties[kind];
  const id = kind === 'npc' ? npc.npc_id : kind === 'group' ? spawn.spawngroup_id : spawn.id;
  const api = useMemo(() => propertyApi(Spire, kind, id), [Spire, kind, id]);
  const { values, invalid } = propertyChanges(kind, original ?? {}, draft);
  const dirty = Object.keys(values).length > 0;
  const disabled = !original || !dirty || invalid.size > 0 || saving || !!problem;

  useEffect(() => {
    let active = true;
    setProblem('');
    setOriginal(null);
    reset({});
    committedSpawn({ id: spawn.id }, flushSpawn).then(() => api.load()).then((row) => {
      if (active) {
        setOriginal(row);
      }
    }).catch(() => {
      if (active) {
        setProblem(`Could not load ${title} #${id}`);
      }
    });
    return () => {
      active = false;
    };
  }, [api, id, title, retry, spawn.id, flushSpawn, reset]);

  useDiscardGuard(kind === 'npc' ? 'NPC' : kind === 'group' ? 'spawn group' : 'spawn', dirty, saving);

  const publish = async (saved) => {
    const actors = gameController.SpawnController;
    if (kind === 'npc' && Spire.Npcs?.npc) {
      delete Spire.Npcs.npc[id];
    }
    const update = (row) => {
      if (kind === 'spawn') {
        return row.id === id ? { ...row, ...values } : row;
      }
      if (kind === 'group') {
        return row.spawngroup_id === id ? { ...row, spawngroup: saved } : row;
      }
      if (!row.spawnentries?.some((entry) => entry?.npc_id === id)) {
        return row;
      }
      const spawnentries = row.spawnentries.map((entry) =>
        entry?.npc_id === id ? { ...entry, npc_type: saved } : entry);
      return { ...row, spawnentries };
    };
    setSpawns((rows) => rows.map(update));
    for (const row of spawns) {
      const next = update(row);
      if (row === next) {
        continue;
      }
      const visual = actors.spawns[row.id]?.spawnEntry;
      if (kind === 'npc' && spawnPreviewEntry(next.spawnentries, visual?.npcTypeId)?.npc_id === id) {
        await actors.updateSpawn(next, id);
      } else if (visual) {
        Object.assign(visual, next);
      }
    }
  };

  const save = async () => {
    const saved = await api.save(original, values);
    try {
      await publish(saved);
      openAlert(`Saved ${title} #${id}`);
    } catch {
      openAlert(`Saved ${title} #${id}. Reload the zone to refresh its model.`, 'warning');
    }
    onClose();
  };
  const finish = async (commit) => {
    if (saving) {
      return;
    }
    if (!commit) {
      return onClose();
    }
    if (disabled) {
      return;
    }
    setSaving(true);
    try {
      await trackEdit(save());
    } catch (error) {
      if (error instanceof RecordConflict) {
        setProblem('This record changed. Reload it before saving.');
      } else {
        openAlert(`Could not save ${title} #${id}`, 'warning');
      }
    } finally {
      setSaving(false);
    }
  };

  if (view) {
    return <VisualProperties {...{ view, spawn, id, original, history, draft, setDraft, invalid, dirty, disabled, saving, problem }}
      reload={() => setRetry(n => n + 1)} onClose={() => finish(false)} onSave={() => finish(true)} />;
  }
  return (
    <CommonDialog title={`${title} #${id}`} fullWidth maxWidth="sm" modal cancelButton
      doneText="Save" doneDisabled={disabled} onClose={finish} noEscClose={saving}>
      {problem && <Alert severity="warning" action={
        <Button color="inherit" onClick={() => setRetry((n) => n + 1)}>Reload</Button>
      }>{problem}</Alert>}
      {((!original && !problem) || saving) && <LinearProgress />}
      {original && (
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 2, py: 2 }}>
          {fields.map(({ key, label, type, options, ...inputProps }) => {
            const value = draft[key] ?? original[key] ?? '';
            return (
              <TextField key={key} size="small" value={value} label={label}
                disabled={saving || !!problem} error={invalid.has(key)}
                select={!!options} type={options ? undefined : type} inputProps={inputProps}
                onChange={({ target }) => {
                  const raw = target.value;
                  setDraft((prev) => ({ ...prev, [key]: raw }));
                }}>
                {options && !Object.hasOwn(options, value) && value !== '' && <MenuItem value={value}>{value}</MenuItem>}
                {options && Object.entries(options).map(([number, name]) =>
                  <MenuItem key={number} value={Number(number)}>{name}</MenuItem>)}
              </TextField>
            );
          })}
        </Box>
      )}
    </CommonDialog>
  );
}
