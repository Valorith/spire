import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert, Autocomplete, Button, ButtonGroup, MenuItem, Stack, TextField, createFilterOptions,
} from '@mui/material';
import { useMainContext } from '../../main/context';
import { loadDoorModelCatalog } from '../door-loader';
import { EntitySearch } from '../entity-search';
import { effects, locations, modelKey, newLocation } from './location-data';
import { useLocationMarkers, useObjectPreview } from './location-markers';
import { PlacementActions, placementFields } from './placement-fields';
import { usePlacedRecords } from './use-placed-records';
import { BoundaryHandles } from '../scene/workspace/boundaries';
import { TransformButton } from '../scene/workspace/launch';
import { ChooseLanding } from '../scene/workspace/destination';

const limitChoices = createFilterOptions({ limit: 80 });
const rowStyle = { direction: 'row', spacing: 1 };
const zoneLabel = (row) => `${row.short_name} (#${row.zoneidnumber})`;
const filterDestinations = createFilterOptions({
  limit: 80,
  trim: true,
  stringify: (zone) => `${zoneLabel(zone)} ${zone.long_name ?? ''}`,
});

function ZonePointFields({ editor, zones }) {
  const { selectedZone } = useMainContext();
  const { draft, change, locked, moveDestination } = editor;
  const { number, integer, toggle } = placementFields(editor);
  const target = zones.get(draft.target_zone_id);
  const setTarget = (zone) => change({
    target_zone_id : zone?.zoneidnumber ?? 0, target_instance: 0,
    target_x       : zone?.safe_x ?? 0, target_y       : zone?.safe_y ?? 0, target_z       : zone?.safe_z ?? 0,
    target_heading : zone?.safe_heading ?? 0,
  });
  return (
    <>
      <Stack {...rowStyle}>
        {integer('number', 'Number', 0, 65535)}
        {number('heading', 'Heading')}
      </Stack>
      {toggle('is_virtual', 'Virtual Zone Point')}
      {!!draft.is_virtual && <Stack {...rowStyle}>
        {integer('width', 'Width', 1)}{integer('height', 'Height', 1)}
      </Stack>}
      <Autocomplete size="small" disabled={locked} options={[...zones.values()]}
        value={target ?? null} filterOptions={filterDestinations} getOptionLabel={zoneLabel}
        onChange={(_, zone) => setTarget(zone)}
        renderInput={(params) => <TextField {...params} label="Destination Zone" />} />
      <Stack {...rowStyle}>
        {integer('target_zone_id', 'Zone ID', 0, 65535)}
        {integer('target_instance', 'Instance', 0, 65535)}
      </Stack>
      <Stack {...rowStyle}>
        {number('target_x', 'Target X')}{number('target_y', 'Target Y')}
      </Stack>
      <Stack {...rowStyle}>
        {number('target_z', 'Target Z')}{number('target_heading', 'Target Heading')}
      </Stack>
      <Stack {...rowStyle}>
        <Button disabled={locked || !target || ![target.safe_x, target.safe_y, target.safe_z].every(Number.isFinite)}
          onClick={() => change({ target_x      : target.safe_x, target_y      : target.safe_y,
            target_z      : target.safe_z, target_heading: target.safe_heading ?? 0 })}>Safe Point</Button>
        {draft.target_zone_id === selectedZone.zoneidnumber && (
          <Button disabled={locked} onClick={moveDestination}>Pick Destination</Button>
        )}
      </Stack>
      <ChooseLanding target={target} prefix="target_" row={draft} change={change} disabled={locked} />
      <Stack {...rowStyle}>
        {integer('zoneinst', 'Source Instance', 0, 65535)}
        {number('buffer', 'Buffer')}
      </Stack>
      {integer('client_version_mask', 'Client Version Mask', 0, 4294967295)}
    </>
  );
}

function ObjectFields({ editor, models, mesh }) {
  const { locked, draft, change, transform } = editor;
  const { number, integer, string } = placementFields(editor);
  const [item, setItem] = useState(null);
  return (
    <>
      <Autocomplete size="small" freeSolo disabled={locked} options={models} filterOptions={limitChoices}
        inputValue={draft.objectname ?? ''} value={null}
        onInputChange={(_, value, reason) => {
          if (reason === 'input' || reason === 'clear') {
            change({ objectname: value });
          }
        }}
        onChange={(_, value, reason) => {
          if (reason === 'selectOption') {
            change({ objectname: `${modelKey(value).toUpperCase() }_ACTORDEF` });
          }
        }}
        renderInput={(params) => <TextField {...params} label="Object Model"
          inputProps={{ ...params.inputProps, maxLength: 64 }} />} />
      {string('display_name', 'Display Name', 64)}
      <Stack {...rowStyle}>
        {number('heading', 'Heading')}
        {draft.type === 0 ? number('size_percentage', 'Size (%)', { min: 0 }) : number('size', 'Size', { min: 0 })}
      </Stack>
      {mesh && <Button variant="outlined" disabled={locked} onClick={() => transform(mesh)}>Transform Object</Button>}
      <Stack {...rowStyle}>
        {integer('type', 'Type')}{integer('solid_type', 'Solid Type', -2147483648)}
      </Stack>
      <Stack {...rowStyle}>
        {integer('incline', 'Incline', -2147483648)}{integer('icon', 'Icon')}
      </Stack>
      {draft.type !== 0 && <Stack {...rowStyle}>
        {number('tilt_x', 'Tilt X')}{number('tilt_y', 'Tilt Y')}
      </Stack>}
      <EntitySearch kind="Item" label="Item" disabled={locked}
        selected={draft.itemid ? (item?.id === draft.itemid ? item : { id: draft.itemid, name: 'Item' }) : null}
        onSelect={(value) => {
          setItem(value); change({ itemid: value?.id ?? 0 });
        }} />
      {integer('charges', 'Charges', 0, 65535)}
    </>
  );
}

function TrapFields({ editor }) {
  const { locked, draft, change } = editor;
  const { number, integer, string, toggle } = placementFields(editor);
  const [entity, setEntity] = useState(null);
  const kind = draft.effect === 0 ? 'Spell' : [2, 3].includes(draft.effect) ? 'NPC' : null;
  const [, first, second] = effects[draft.effect] ?? ['', 'Value', 'Value 2'];
  return (
    <>
      <Stack {...rowStyle}>
        {number('radius', 'Radius', { min: 0 })}{number('maxzdiff', 'Max Z Difference', { min: 0 })}
      </Stack>
      <TextField select size="small" label="Effect" disabled={locked} value={draft.effect}
        onChange={({ target }) => {
          const effect = Number(target.value);
          setEntity(null);
          change({ effect, effectvalue: 0, effectvalue_2: [2, 3].includes(effect) ? 1 : 0 });
        }}>
        {!effects[draft.effect] && <MenuItem value={draft.effect}>Effect {draft.effect}</MenuItem>}
        {effects.map(([label], index) => <MenuItem key={index} value={index}>{label}</MenuItem>)}
      </TextField>
      {kind && <EntitySearch key={kind} label={kind} kind={kind} disabled={locked}
        selected={draft.effectvalue ? (entity?.id === draft.effectvalue ? entity : { id: draft.effectvalue, name: kind }) : null}
        onSelect={(value) => {
          setEntity(value); change({ effectvalue: value?.id ?? 0 });
        }} />}
      <Stack {...rowStyle}>
        {!kind && integer('effectvalue', first)}
        {second && integer('effectvalue_2', second)}
        {integer('chance', 'Chance (%)', 0, 100)}
      </Stack>
      {string('message', 'Message', 255)}
      <Stack {...rowStyle}>
        {integer('level', 'Level')}{integer('skill', 'Skill')}
      </Stack>
      <Stack {...rowStyle}>
        {integer('respawn_time', 'Respawn (s)')}{integer('respawn_var', 'Variance (s)')}
      </Stack>
      <Stack {...rowStyle}>
        {integer('group', 'Group', 0, 127)}{integer('triggered_number', 'Trigger Limit', 0, 127)}
      </Stack>
      {toggle('despawn_when_triggered', 'Despawn When Triggered')}
      {toggle('undetectable', 'Undetectable')}
    </>
  );
}

function LocationPanel({ kind, setKind, initialPoint, initialId }) {
  const { selectedZone, zones } = useMainContext();
  const editor = usePlacedRecords(kind, initialPoint, initialId);
  const { name, rows, saved, draft, locked, position, status, select, move, focus, canLeave, retry } = editor;
  const [models, setModels] = useState([]);
  useEffect(() => {
    if (kind !== 'object') {
      return;
    }
    let current = true;
    loadDoorModelCatalog().then(({ availableModels }) => {
      if (current) {
        setModels(availableModels);
      }
    }).catch(() => { /* Users can still enter an uncached model name. */ });
    return () => {
      current = false;
    };
  }, [kind]);
  const destinations = useMemo(() => {
    const map = new Map();
    for (const zone of zones) {
      if (!zone.zoneidnumber) {
        continue;
      }
      if (!map.has(zone.zoneidnumber) || !zone.version) {
        map.set(zone.zoneidnumber, zone);
      }
    }
    return map;
  }, [zones]);
  const model = useMemo(() => {
    const key = modelKey(draft?.objectname);
    return key ? models.find((name) => name.toLowerCase() === key) : null;
  }, [models, draft?.objectname]);
  const mesh = useObjectPreview(model, kind === 'object' ? draft : null);
  useLocationMarkers(kind, rows, draft, select, mesh);
  const label = (row) => {
    let text;
    if (kind === 'zonePoint') {
      text = `${row.number } → ${ destinations.get(row.target_zone_id)?.short_name ?? row.target_zone_id}`;
    }
    if (kind === 'object') {
      text = row.display_name || row.objectname;
    }
    if (kind === 'trap') {
      text = row.message || effects[row.effect]?.[0] || `Effect ${ row.effect}`;
    }
    return `#${ row.id } · ${ text}`;
  };
  const coords = placementFields(editor);
  const axis = (key) => kind === 'trap' ? coords.integer(key, key.toUpperCase(), -2147483648)
    : coords.number(kind === 'object' ? `${key }pos` : key, key.toUpperCase());
  return (
    <Stack spacing={1.5}>
      <ButtonGroup size="small" fullWidth disabled={locked}>
        {['zonePoint', 'object', 'trap'].map((key) => (
          <Button key={key} aria-pressed={kind === key} variant="outlined"
            sx={{ whiteSpace            : 'nowrap', px                    : 0.5, '&[aria-pressed=true]': {
              bgcolor: 'rgba(180, 173, 134, 0.34)', borderColor: '#cec795', fontWeight: 700,
            } }}
            onClick={async () => {
              if (key !== kind && await canLeave()) {
                setKind(key);
              }
            }}>
            {locations[key].name}s
          </Button>
        ))}
      </ButtonGroup>
      {status === 'error' ? (
        <Alert severity="error" action={<Button onClick={retry}>Retry</Button>}>
          Could not load {name.toLowerCase()}s
        </Alert>
      ) : (
        <>
          <Autocomplete size="small" options={rows} value={saved ?? null} disabled={locked || status !== 'ready'}
            loading={status === 'loading'} getOptionLabel={label} filterOptions={limitChoices}
            onChange={(_, value) => select(value)}
            renderInput={(params) => <TextField {...params} label={`${name }s (${ rows.length })`} />} />
          <Button variant="outlined" disabled={locked || status !== 'ready'}
            onClick={() => select(newLocation(kind, selectedZone, rows))}>New {name}</Button>
        </>
      )}
      {draft && (
        <Stack spacing={1.5} key={`${draft.id ?? 'new'}-${editor.revision}`}>
          <BoundaryHandles kind={kind} row={draft} change={editor.change} disabled={locked} />
          <Stack {...rowStyle}>
            <Button fullWidth disabled={locked} variant="outlined" onClick={move}>
              {position ? 'Move' : 'Place'}
            </Button>
            <Button fullWidth disabled={locked || !position} onClick={() => focus(mesh)}>Teleport</Button>
            {saved && <TransformButton kind={kind} row={saved} disabled={locked || !position || editor.dirty} />}
          </Stack>
          <Stack {...rowStyle}>{axis('x')}{axis('y')}{axis('z')}</Stack>
          {kind === 'zonePoint' && <ZonePointFields editor={editor} zones={destinations} />}
          {kind === 'object' && <ObjectFields editor={editor} models={models} mesh={mesh} />}
          {kind === 'trap' && <TrapFields editor={editor} />}
          <PlacementActions editor={editor} version={kind === 'trap' ? null : Number(selectedZone.version ?? 0)} />
        </Stack>
      )}
    </Stack>
  );
}

export function LocationsDrawer({ initial }) {
  const [kind, setKind] = useState(initial?.kind ?? 'zonePoint');
  const [selection, setSelection] = useState(initial);
  return <LocationPanel kind={kind} key={kind} initialPoint={selection?.point} initialId={selection?.id}
    setKind={value => {
      setSelection(null);
      setKind(value);
    }} />;
}
