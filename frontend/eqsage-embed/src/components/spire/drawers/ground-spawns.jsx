import React, { useEffect, useState } from 'react';
import { Alert, Autocomplete, Button, Checkbox, FormControlLabel, Stack, TextField } from '@mui/material';
import { useAlertContext } from '../../../context/alerts';
import { useMainContext } from '../../main/context';
import { EntitySearch } from '../entity-search';
import { useItemTooltip, previewHighlightedItem } from '../item-tooltip';
import { NumericField } from '../numeric-field';
import { newGroundSpawn } from './ground-spawn';
import { itemModel } from './location-data';
import { useLocationMarkers, useObjectPreview } from './location-markers';
import { usePlacedRecords } from './use-placed-records';
import { PlacementActions } from './placement-fields';
import { BoundaryHandles } from '../scene/workspace/boundaries';
import { TransformButton } from '../scene/workspace/launch';

const coversArea = (row) => !!row && (row.max_x !== row.min_x || row.max_y !== row.min_y);

export function GroundSpawnsDrawer({ initialPoint, initialId }) {
  const { selectedZone, Spire } = useMainContext();
  const tooltip = useItemTooltip();
  const { openAlert } = useAlertContext();
  const editor = usePlacedRecords('groundSpawn', initialPoint, initialId);
  const { rows, draft, saved, select, change, locked, position, status, move, focus } = editor;
  const [items, setItems] = useState({});
  const [area, setArea] = useState(false);
  // An area represents possible drops, with no single model position.
  const item = !area && !coversArea(draft) ? itemModel(draft?.name) : null;
  const mesh = useObjectPreview(item, draft, 'items');
  useLocationMarkers('groundSpawn', rows, draft, select, mesh);
  const editing = Boolean(draft);
  useEffect(() => setArea(coversArea(saved)), [saved, editing]);

  useEffect(() => {
    let current = true;
    const ids = [...new Set(rows.map((row) => row.item))].filter((id) => !Object.hasOwn(items, id));
    if (!ids.length) {
      return;
    }
    const api = new Spire.SpireApiTypes.ItemApi(...Spire.SpireApi.cfg());
    api.getItemsBulk({ body: { ids } }).then(({ data }) => {
      if (!current) {
        return;
      }
      const fetched = new Map(data.map((item) => [item.id, item]));
      // Old zones can refer to deleted items. Cache those misses as well.
      setItems((prev) => ({ ...Object.fromEntries(ids.map((id) => [id, fetched.get(id) ?? null])), ...prev }));
    }).catch(() => {
      if (current) {
        openAlert('Could not load item names', 'warning');
      }
    });
    return () => {
      current = false;
    };
  }, [rows, Spire, openAlert, items]);

  const numeric = (key, label, props = {}) => (
    <NumericField fullWidth field={key} reportInvalid={editor.reportInvalid} disabled={locked} label={label} value={draft[key]} {...props}
      onValue={(value) => change({ [key]: value, ...(!area && ['max_x', 'max_y'].includes(key)
        ? { [key.replace('max', 'min')]: value } : {}) })} />
  );
  const string = (key, label, limit) => (
    <TextField size="small" disabled={locked} label={label} value={draft[key] ?? ''}
      inputProps={{ maxLength: limit }} onChange={(event) => change({ [key]: event.target.value })} />
  );
  if (status === 'error') {
    return (
      <Alert severity="error" action={<Button onClick={editor.retry}>Retry</Button>}>
      Could not load ground items
      </Alert>
    );
  }
  const activeItem = draft?.item ? items[draft.item] ?? { id: draft.item, name: draft.name || 'Item' } : null;
  const label = row => `#${row.id} · ${items[row.item]?.name ?? row.name} (${row.item})`;
  return (
    <Stack spacing={1.5}>
      <Autocomplete size="small" disabled={locked || status !== 'ready'} options={rows}
        value={saved ?? null} onChange={(_, value) => select(value)}
        getOptionLabel={label}
        onHighlightChange={(event, row, reason) => previewHighlightedItem(Spire, event, items[row?.item], reason)}
        onClose={() => Spire.dismissItemPreview?.()}
        renderOption={(props, row) => <li {...props} {...tooltip(items[row.item])} key={row.id}>{label(row)}</li>}
        renderInput={(params) => <TextField {...params} label={`Ground Items (${rows.length})`}
          {...tooltip(!params.inputProps['aria-expanded'] && items[saved?.item])} />} />
      <Button variant="outlined" disabled={locked || status !== 'ready'}
        onClick={() => select(newGroundSpawn(selectedZone))}>New Ground Item</Button>
      {draft && (
        <Stack spacing={1.5} key={`${draft.id ?? 'new'}-${editor.revision}`}>
          <EntitySearch kind="Item" label="Item" selected={activeItem} disabled={locked}
            onSelect={(item) => {
              if (item) {
                setItems((prev) => ({ ...prev, [item.id]: item }));
              }
              const model = item?.idfile?.trim().toUpperCase();
              change({ item: item?.id ?? 0, ...(!draft.name && model ? { name: `${model}_ACTORDEF` } : {}) });
            }} />
          {string('name', 'Model', 64)}
          <Stack direction="row" spacing={1}>
            <Button fullWidth disabled={locked} variant="outlined" onClick={move}>
              {position ? 'Move Item' : 'Place Item'}
            </Button>
            <Button fullWidth disabled={locked || !position} onClick={() => focus(mesh)}>Teleport</Button>
            {saved && <TransformButton kind="groundSpawn" row={saved} disabled={locked || !position || editor.dirty} />}
          </Stack>
          <Stack direction="row" spacing={1}>
            <FormControlLabel label="Area" control={<Checkbox size="small" checked={area} disabled={locked}
              onChange={(_, checked) => {
                setArea(checked);
                if (!checked) {
                  change({ min_x: draft.max_x, min_y: draft.max_y });
                }
              }} />} />
            <FormControlLabel label="Fix Z" control={<Checkbox size="small" checked={!!draft.fix_z} disabled={locked}
              onChange={(_, checked) => change({ fix_z: Number(checked) })} />} />
          </Stack>
          {area && <BoundaryHandles kind="groundSpawn" row={draft} area change={change} disabled={locked} />}
          {area && <Stack direction="row" spacing={1}>
            {numeric('min_x', 'Min X')}{numeric('min_y', 'Min Y')}
          </Stack>}
          <Stack direction="row" spacing={1}>
            {numeric('max_x', area ? 'Max X' : 'X')}{numeric('max_y', area ? 'Max Y' : 'Y')}
          </Stack>
          <Stack direction="row" spacing={1}>
            {numeric('max_z', 'Z')}{numeric('heading', 'Heading')}
          </Stack>
          <Stack direction="row" spacing={1}>
            {numeric('max_allowed', 'Max Allowed', { min: 1, max: 4294967295, step: 1 })}
            {numeric('respawn_timer', 'Respawn (s)', { min: 0, max: 4294967295, step: 1 })}
          </Stack>
          {string('comment', 'Comment', 255)}
          <PlacementActions version={Number(selectedZone.version ?? 0)}
            editor={{ ...editor, reset: () => {
              editor.reset(); setArea(coversArea(saved));
            } }} />
        </Stack>
      )}
    </Stack>
  );
}
