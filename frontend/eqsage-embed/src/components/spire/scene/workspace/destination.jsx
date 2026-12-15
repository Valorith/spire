import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Autocomplete, Button, Stack, TextField, createFilterOptions } from '@mui/material';
import NearMe from '@mui/icons-material/NearMe';
import SyncAlt from '@mui/icons-material/SyncAlt';
import { useMainContext } from '../../../main/context';
import { fetchDoorsForZone } from '../../door-loader';
import { teleport } from '../../../../viewer/helpers/doorLinks';
import { LandingMap, safePoint } from './landing-map';

const filter = createFilterOptions({ limit: 60, stringify: z => [z.short_name, z.long_name, z.zoneidnumber].join(' ') });

export function ChooseLanding({ target, row, prefix, change, disabled }) {
  const [open, setOpen] = useState(false);
  const initial = { x: row[prefix + 'x'], y: row[prefix + 'y'], z: row[prefix + 'z'], heading: row[prefix + 'heading'] ?? 0 };
  return <>
    <Button size="small" startIcon={<NearMe />} disabled={disabled || !target} onClick={() => setOpen(true)}>
      Pick on map
    </Button>
    {open && <LandingMap target={target} initial={initial} close={() => setOpen(false)}
      onSelect={point => {
        setOpen(false);
        change(Object.fromEntries(Object.entries(point).map(([k, v]) => [prefix + k, v])));
      }} />}
  </>;
}

function ReturnPortal({ source, target, row, pair, change, busy }) {
  const { Spire } = useMainContext();
  const [enabled, setEnabled] = useState(!!pair);
  const [doors, setDoors] = useState();
  const [error, setError] = useState('');
  const [picking, setPicking] = useState(null);
  useEffect(() => {
    if (!enabled && !pair) return;
    let current = true;
    setError('');
    fetchDoorsForZone(Spire, target).then(rows => {
      if (current) setDoors(rows.filter(d => d.id !== row.id && d.zone === target.short_name));
    }).catch(() => { if (current) setError('Could not load return doors'); });
    return () => { current = false; };
  }, [enabled, !!pair, target, Spire, row.id]);
  if (!enabled && !pair) return <Button startIcon={<SyncAlt />} size="small" disabled={busy}
    onClick={() => setEnabled(true)}>Link a return door</Button>;
  const initial = pair?.original.id === picking?.id && pair ? pair.point :
    { x: row.pos_x, y: row.pos_y, z: row.pos_z, heading: row.heading };
  const distance = d => Math.hypot(d.pos_x - row.dest_x, d.pos_y - row.dest_y, d.pos_z - row.dest_z);
  const options = [...(doors || [])].sort((a, b) => distance(a) - distance(b));
  return <>
    {error ? <Alert severity="warning">{error}</Alert> :
      <Autocomplete size="small" disabled={busy} value={pair?.original ?? null} options={options}
        loading={!doors} isOptionEqualToValue={(a, b) => a.id === b.id}
        componentsProps={{ popper: { sx: { zIndex: 200160 } } }}
        getOptionLabel={d => '#' + d.doorid + ' · ' + d.name + ' · ' + Math.round(distance(d)) + ' away'}
        renderInput={params => <TextField {...params} label="Return door" />}
        onChange={(_, d) => d ? setPicking(d) : change({ pair: null })} />}
    {pair && <>
      <Button size="small" disabled={busy} onClick={() => setPicking(pair.original)}>
        {source.short_name} · {[pair.point.x, pair.point.y, pair.point.z].map(v => v.toFixed(1)).join(', ')}
      </Button>
      <Alert severity="info">{teleport(pair.original) ? 'Replace destination ' + pair.original.dest_zone :
        'Convert to portal'} · {target.short_name} #{pair.original.doorid}</Alert>
    </>}
    {picking && <LandingMap target={source} initial={initial} close={() => setPicking(null)}
      onSelect={point => { change({ pair: { original: picking, point } }); setPicking(null); }} />}
  </>;
}

export function Destination({ zones, row, change, busy, selectedZone }) {
  const options = useMemo(() => {
    const unique = new Map();
    for (const zone of zones) {
      if (zone.short_name && (!unique.has(zone.short_name) || !zone.version)) unique.set(zone.short_name, zone);
    }
    unique.set(selectedZone.short_name, selectedZone);
    return [...unique.values()];
  }, [zones, selectedZone]);
  const target = options.find(zone => zone.short_name.toLowerCase() === row.dest_zone?.toLowerCase());
  const choose = zone => {
    const { x, y, z, heading } = safePoint(zone);
    change({ dest_zone: zone.short_name, dest_instance: 0, dest_x: x, dest_y: y, dest_z: z, dest_heading: heading,
      pair: zone === target ? row.pair : null });
  };
  return <Stack spacing={1}>
    <Autocomplete size="small" disabled={busy} value={target ?? null} options={options}
      disableClearable filterOptions={filter} getOptionLabel={zone => zone.short_name}
      componentsProps={{ popper: { sx: { zIndex: 200160 } } }}
      renderInput={params => <TextField {...params} label="Destination zone" />}
      onChange={(_, zone) => choose(zone)} />
    {target && <>
      <output>{[row.dest_x, row.dest_y, row.dest_z].map(v => Number(v).toFixed(1)).join(', ')}</output>
      <Stack direction="row">
        <Button size="small" disabled={busy} onClick={() => choose(target)}>Safe point</Button>
        <ChooseLanding target={target} prefix="dest_" row={row} change={change} disabled={busy} />
      </Stack>
      <ReturnPortal key={target.short_name} source={selectedZone} {...{ target, row, change, busy }} pair={row.pair} />
    </>}
  </Stack>;
}
