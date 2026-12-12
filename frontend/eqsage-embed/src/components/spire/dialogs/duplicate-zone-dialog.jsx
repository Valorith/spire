import React, { useState } from 'react';
import { Alert, Box, Button, Checkbox, FormControlLabel, Stack, TextField } from '@mui/material';
import { useMainContext } from '../../main/context';
import { useZoneContext } from '../../zone/zone-context';
import { CommonDialog } from './common';

const tables = {
  doors                   : 'Doors', spawn2                  : 'Spawns', spawngroup              : 'Copy Spawn Groups', spawn_conditions        : 'Spawn Conditions',
  grid                    : 'Grids', grid_entries            : 'Waypoints', ground_spawns           : 'Ground Items',
  object                  : 'Objects', traps                   : 'Traps', zone_points             : 'Zone Points',
  adventure_template      : 'Adventure Templates', blocked_spells          : 'Blocked Spells', fishing                 : 'Fishing',
  forage                  : 'Forage', global_loot             : 'Global Loot', graveyard               : 'Graveyards',
  char_create_combinations: 'Character Creation', character_exp_modifiers : 'Character XP Modifiers',
  spawn_condition_values  : 'Spawn Condition Values', spawn_events            : 'Spawn Events',
  quest_globals           : 'Quest Globals', zone_flags              : 'Player Zone Flags',
};
const defaults = ['doors', 'spawn2', 'spawngroup', 'spawn_conditions', 'grid', 'grid_entries', 'ground_spawns', 'object', 'traps', 'zone_points'];
const needs = { spawngroup: 'spawn2', grid_entries: 'grid', spawn_condition_values: 'spawn_conditions', spawn_events: 'spawn_conditions' };

export default function DuplicateZoneDialog({ zone, onClose, onCreated }) {
  const { Spire, zones } = useMainContext();
  const { trackEdit, flushEdits } = useZoneContext();
  const [shortName, setShortName] = useState('');
  const [longName, setLongName] = useState(zone.long_name);
  const [id, setId] = useState('');
  const [chosen, setChosen] = useState(defaults);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const locked = busy || !!result;
  const name = shortName.trim().toLowerCase();
  const invalidName = !/^[a-z0-9_]{1,32}$/.test(name) || zones.some((row) => row.short_name?.toLowerCase() === name);
  const invalidId = !Number.isInteger(+id) || +id < 1 || +id > 65535 || zones.some((row) => row.zoneidnumber === +id);
  const valid = !invalidId && !invalidName && longName.trim() !== '';
  const change = (setter) => (event) => {
    setError('');
    setter(event.target.value);
  };
  const toggle = (key, checked) => {
    setError('');
    setChosen((prev) => checked
      ? [...prev, key, ...(key === 'spawn2' ? ['spawngroup'] : [])] : prev.filter((item) => item !== key && needs[item] !== key));
  };

  const copy = async () => {
    if (!valid || locked) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (!await flushEdits()) {
        setError('A change could not be saved. Review the source zone before copying.');
        return;
      }
      const { data } = await trackEdit(Spire.SpireApi.v1().post('zone-editor/duplicate', {
        source_id: zone.id, short_name: name, long_name: longName.trim(), zoneidnumber: +id, tables: chosen,
      }));
      if (!data?.zone?.id || data.zone.zoneidnumber !== +id) {
        throw new Error('Missing copied zone');
      }
      onCreated(data.zone);
      setResult(data);
    } catch (e) {
      setError(e.response?.data?.error || 'Could not duplicate zone');
    } finally {
      setBusy(false);
    }
  };

  return (
    <CommonDialog fullWidth title={`Duplicate Zone · ${zone.short_name} v${zone.version}`}
      noEscClose={busy} doneDisabled={busy} doneText={result ? 'Done' : 'Cancel'} onClose={onClose}
      additionalButtons={!result && <Button variant="contained" disabled={busy || !valid} onClick={copy}>
        Start Duplication
      </Button>}>
      <Stack spacing={2} sx={{ pt: 1 }}>
        {error && <Alert severity="error">{error}</Alert>}
        {result && <Alert severity="success">Created {result.zone.short_name} (#{result.zone.zoneidnumber})</Alert>}
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
          <TextField size="small" label="Zone ID" type="number" disabled={locked} value={id}
            inputProps={{ min: 1, max: 65535 }} error={!result && !!id && invalidId} onChange={change(setId)} />
          <TextField size="small" label="Short Name" disabled={locked} value={shortName}
            inputProps={{ maxLength: 32 }} error={!result && !!shortName && invalidName} onChange={change(setShortName)} />
          <TextField size="small" label="Long Name" disabled={locked} value={longName}
            inputProps={{ maxLength: 255 }} onChange={change(setLongName)} />
        </Stack>
        <Box sx={{ display            : 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(235px, 100%), 1fr))',
          overflowY          : 'auto', maxHeight          : '44vh', pl                 : 1 }}>
          {Object.entries(tables).map(([key, label]) => (
            <FormControlLabel key={key} label={result && chosen.includes(key) ? `${label} (${result.counts[key]})` : label}
              control={<Checkbox size="small" checked={chosen.includes(key)}
                disabled={locked || (!!needs[key] && !chosen.includes(needs[key]))}
                onChange={(_, checked) => toggle(key, checked)} />} />
          ))}
        </Box>
      </Stack>
    </CommonDialog>
  );
}
