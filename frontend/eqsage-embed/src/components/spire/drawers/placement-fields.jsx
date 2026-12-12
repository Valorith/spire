import React from 'react';
import { Alert, Button, Checkbox, FormControlLabel, Stack, TextField } from '@mui/material';
import { NumericField } from '../numeric-field';

export function placementFields({ draft, locked, change, reportInvalid }) {
  const number = (key, label, props = {}) => (
    <NumericField fullWidth field={key} reportInvalid={reportInvalid} disabled={locked} label={label} value={draft[key]} {...props}
      onValue={(value) => change({ [key]: value })} />
  );
  const integer = (key, label, min = 0, max = 2147483647) =>
    number(key, label, { min, max, step: 1 });
  const string = (key, label, limit) => (
    <TextField size="small" disabled={locked} label={label} value={draft[key] ?? ''}
      inputProps={{ maxLength: limit }} onChange={(event) => change({ [key]: event.target.value })} />
  );
  const toggle = (key, label) => (
    <FormControlLabel label={label} control={<Checkbox size="small" checked={!!draft[key]} disabled={locked}
      onChange={(_, checked) => change({ [key]: Number(checked) })} />} />
  );
  return { number, integer, string, toggle };
}

export function PlacementActions({ editor, version }) {
  const { draft, change, locked, dirty, invalid, saved, save, remove, reset, retry, conflict } = editor;
  const { integer, string } = placementFields(editor);
  return (
    <>
      {Number.isInteger(version) && <FormControlLabel label="All Versions" control={<Checkbox size="small"
        checked={draft.version === -1} disabled={locked}
        onChange={(_, checked) => change({ version: checked ? -1 : version })} />} />}
      <details>
        <summary>Content Filters</summary>
        <Stack spacing={1.5} sx={{ pt: 1.5 }}>
          <Stack direction="row" spacing={1}>
            {integer('min_expansion', 'Min Expansion', -1, 127)}
            {integer('max_expansion', 'Max Expansion', -1, 127)}
          </Stack>
          {string('content_flags', 'Content Flags', 100)}
          {string('content_flags_disabled', 'Disabled Flags', 100)}
        </Stack>
      </details>
      {typeof invalid === 'string' && <Alert severity="error">{invalid}</Alert>}
      {conflict ? (
        <Alert severity="warning" action={<Button onClick={retry}>Reload</Button>}>
          Record changed on the server
        </Alert>
      ) : (
        <Stack direction="row" spacing={1} sx={{
          position: 'sticky', bottom: -8, bgcolor: '#17191e', py: 1, zIndex: 2, boxShadow: '0 0 0 6px #17191e',
        }}>
          <Button variant="contained" disabled={locked || !dirty || !!invalid} onClick={save}>Save</Button>
          <Button disabled={locked} onClick={reset}>{saved ? 'Reset' : 'Cancel'}</Button>
          {saved && <Button color="error" disabled={locked} onClick={remove}>Delete</Button>}
        </Stack>
      )}
    </>
  );
}
