import React, { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, Stack, TextField } from '@mui/material';
import { CommonDialog } from './common';
import { useMainContext } from '../../main/context';
import { useZoneContext } from '../../zone/zone-context';
import { useAlertContext } from '../../../context/alerts';
import { mergeRecord, patchRecord, RecordConflict } from '../record-edit';
import { useDiscardGuard } from '../provider';
import { numericDisplay } from '../numeric-field';

const DuplicateZoneDialog = lazy(() => import('./duplicate-zone-dialog'));
const identity = ['id', 'zoneidnumber', 'short_name', 'version'];
const nullableNumbers = ['lava_damage', 'shard_at_player_count'];
const firstFields = ['long_name', 'file_name', 'safe_x', 'safe_y', 'safe_z', 'safe_heading'];
const title = (key) => key.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
const numeric = (row, key) => typeof row[key] === 'number' || nullableNumbers.includes(key);
const valid = (row, key, value) => {
  if (key === 'long_name') {
    return !!value.trim();
  }
  if (key === 'file_name' && value && value !== row[key]) {
    return /^[\w-]+(\.(s3d|eqg|glb))?$/i.test(value);
  }
  if (!numeric(row, key)) {
    return true;
  }
  if (value === null || value === undefined || value === '') {
    return nullableNumbers.includes(key);
  }
  return Number.isFinite(Number(value));
};

const ZoneField = memo(function ZoneField({ name, value, isNumber, invalid, disabled, change }) {
  const display = numericDisplay(value, isNumber && /^safe_[xyz]$/.test(name));
  return (
    <TextField size="small" label={title(name)} value={display.value} type={isNumber ? 'number' : 'text'}
      disabled={disabled} error={invalid} inputProps={isNumber ? { step: 'any', title: display.title } : undefined}
      onChange={({ target }) => change(name, target.value)} />
  );
});

export function ZoneDialog({ onClose }) {
  const { openAlert } = useAlertContext();
  const { selectedZone, Spire, gameController, setZones, setRecentList } = useMainContext();
  const { trackEdit } = useZoneContext();
  const [saved, setSaved] = useState(null);
  const [changes, setChanges] = useState({});
  const [search, setSearch] = useState('');
  const [duplicate, setDuplicate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [retry, setRetry] = useState(0);
  const cancelPick = useRef(null);
  const api = useMemo(() => new Spire.SpireApiTypes.ZoneApi(...Spire.SpireApi.cfg()), [Spire]);
  const dirty = Object.keys(changes).length > 0;

  useEffect(() => {
    let current = true;
    setFailed(false);
    const version = Number(selectedZone.version ?? 0);
    const builder = new Spire.SpireQueryBuilder();
    if (Number(selectedZone.zoneidnumber) > 0) {
      builder.where('zoneidnumber', '=', selectedZone.zoneidnumber);
    } else {
      builder.where('short_name', '=', selectedZone.short_name);
    }
    api.listZones(builder.where('version', '=', version).limit(2).get()).then(({ data }) => {
      if (!current) {
        return;
      }
      const zone = data.find((row) => row.version === version && row.short_name === selectedZone.short_name &&
        (!selectedZone.zoneidnumber || row.zoneidnumber === selectedZone.zoneidnumber));
      if (!zone?.id) {
        throw new Error('Zone not found');
      }
      setSaved(zone);
    }).catch(() => {
      if (current) {
        setFailed(true);
      }
    });
    return () => {
      current = false;
      cancelPick.current?.(null);
    };
  }, [selectedZone, Spire, api, retry]);

  const canLeave = useDiscardGuard('zone', dirty, busy || duplicate);

  const change = useCallback((key, value) => {
    setChanges((prev) => {
      const next = { ...prev };
      if (String(saved[key] ?? '') === String(value)) {
        delete next[key];
      } else {
        next[key] = value;
      }
      return next;
    });
  }, [saved]);

  const remember = (row) => {
    const replace = (list) => list.map((zone) => zone.id === row.id ? row : zone);
    const merge = (list) => list.some((zone) => zone.id === row.id) ? replace(list) : [...list, row];
    const cache = Spire.Zones;
    if (Array.isArray(cache.zones) && cache.zones.length) {
      cache.zones = merge(cache.zones);
    }
    for (const [map, key] of [[cache.zonesByShortName, row.short_name], [cache.zonesById, row.zoneidnumber]]) {
      if (map && (!map[key] || map[key].id === row.id)) {
        map[key] = row;
      }
    }
    setZones(merge);
    setRecentList(replace);
  };

  const invalid = Object.keys(changes).filter((key) => !valid(saved, key, changes[key]));
  const update = async () => {
    if (!dirty || busy || invalid.length) {
      return;
    }
    const fields = {};
    for (const [key, raw] of Object.entries(changes)) {
      fields[key] = numeric(saved, key) ? (raw === '' ? null : Number(raw)) : raw;
    }
    setBusy(true);
    try {
      const data = await trackEdit((async () => {
        const { data: latest } = await api.getZone({ id: saved.id });
        mergeRecord(saved, latest, fields, identity);
        return patchRecord(Spire, 'zone', saved.id, latest, fields, identity);
      })());
      remember(data);
      setSaved(data);
      setChanges({});
      openAlert('Zone updated');
    } catch (error) {
      if (error instanceof RecordConflict) {
        setConflict(true);
      } else {
        openAlert('Could not save zone', 'warning');
      }
    } finally {
      setBusy(false);
    }
  };

  const pick = () => {
    const controller = gameController.ZoneController;
    if (controller.pickingRaycast || !controller.scene) {
      return;
    }
    setPicking(true);
    controller.pickRaycastForLoc((point) => {
      cancelPick.current = null;
      setPicking(false);
      if (point) {
        change('safe_x', point.z);
        change('safe_y', point.x);
        change('safe_z', point.y);
        setSearch('safe');
      }
    });
    cancelPick.current = controller.activeRaycastCleanup;
  };
  if (picking) {
    return null;
  }
  if (duplicate) {
    return (
      <Suspense fallback={null}>
        <DuplicateZoneDialog zone={saved} onClose={() => setDuplicate(false)} onCreated={remember} />
      </Suspense>
    );
  }

  const query = search.trim().toLowerCase().replaceAll(' ', '_');
  const keys = Object.keys(saved ?? {}).filter((key) => !identity.includes(key) && key.includes(query))
    .sort((a, b) => (firstFields.indexOf(a) + 1 || 100) - (firstFields.indexOf(b) + 1 || 100));
  return (
    <CommonDialog fullWidth title={`Zone · ${selectedZone.short_name} v${selectedZone.version ?? 0}`}
      onClose={onClose} doneDisabled={busy} additionalButtons={[
        <Button key="duplicate" disabled={!saved || dirty || busy} onClick={() => setDuplicate(true)}>Duplicate Zone</Button>,
        <Button key="reset" disabled={!dirty || busy} onClick={() => setChanges({})}>Reset</Button>,
        <Button key="update" variant="contained" disabled={!dirty || busy || conflict || !!invalid.length} onClick={update}>
          Update Zone
        </Button>,
      ]}>
      {conflict && <Alert severity="warning" action={<Button onClick={async () => {
        if (!await canLeave()) {
          return;
        }
        setSaved(null);
        setChanges({});
        setConflict(false);
        setRetry((n) => n + 1);
      }}>Reload</Button>}>Zone changed on the server</Alert>}
      {failed && <Alert severity="error" action={<Button onClick={() => setRetry((n) => n + 1)}>Retry</Button>}>
        Could not load zone
      </Alert>}
      {saved && (
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Stack direction="row" alignItems="center" spacing={1}>
            <TextField fullWidth size="small" label="Filter properties" value={search}
              onChange={(event) => setSearch(event.target.value)} />
            <Button sx={{ flexShrink: 0 }} variant="outlined" disabled={busy} onClick={pick}>Set Safe Point</Button>
          </Stack>
          {invalid.length > 0 && <Alert severity="error">Invalid {invalid.map(title).join(', ')}</Alert>}
          <Box sx={{ display            : 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(210px, 100%), 1fr))',
            gap                : 1.5, maxHeight          : '48vh', overflowY          : 'auto', px                 : 0.5, py                 : 1 }}>
            {keys.map((key) => (
              <ZoneField key={key} name={key} change={change} value={changes[key] ?? saved[key]}
                disabled={busy} invalid={invalid.includes(key)} isNumber={numeric(saved, key)} />
            ))}
          </Box>
        </Stack>
      )}
    </CommonDialog>
  );
}
