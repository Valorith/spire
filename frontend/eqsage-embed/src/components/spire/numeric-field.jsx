import React, { useEffect, useState } from 'react';
import { TextField } from '@mui/material';

// Keep the raw draft while typing. A blank, minus sign or unfinished decimal
// is a useful editing state, but must never turn into a saved zero.
export function NumericField({
  value, onCommit, onValue, label, ariaLabel, min, max, step = 'any',
  size = 'small', field, reportInvalid, ...props
}) {
  const [draft, setDraft] = useState(null);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    if (!invalid || !reportInvalid) {
      return;
    }
    reportInvalid(field, true);
    return () => reportInvalid(field, false);
  }, [field, invalid, reportInvalid]);
  const valid = (input) => Number.isFinite(input.valueAsNumber) &&
    Number.isFinite(Math.fround(input.valueAsNumber)) && input.validity.valid;
  const save = (input, callback) => {
    const next = input.valueAsNumber;
    if (valid(input) && next !== value) {
      callback?.(next);
    }
  };
  return (
    <TextField
      error={invalid}
      {...props}
      label={label}
      size={size}
      type="number"
      inputProps={{ 'aria-label': ariaLabel ?? label, step, min, max }}
      value={draft ?? value ?? ''}
      onChange={({ target }) => {
        setDraft(target.value);
        setInvalid(!valid(target));
        save(target, onValue);
      }}
      onBlur={({ target }) => {
        if (invalid && reportInvalid) {
          return;
        }
        setInvalid(false);
        if (draft !== null) {
          save(target, onCommit);
        }
        setDraft(null);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          event.target.blur();
        } else if (event.key === 'Escape' && (!onValue || invalid) && draft !== null) {
          event.stopPropagation();
          event.preventDefault();
          setInvalid(false);
          setDraft(null);
        }
      }}
    />
  );
}
