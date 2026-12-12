import React, { useState } from 'react';
import { TextField } from '@mui/material';

// Keep the raw draft while typing. A blank, minus sign or unfinished decimal
// is a useful editing state, but must never turn into a saved zero.
export function NumericField({
  value, onCommit, onValue, label, ariaLabel, min, max, step = 'any',
  size = 'small', ...props
}) {
  const [draft, setDraft] = useState(null);
  const save = (input, callback) => {
    const next = input.valueAsNumber;
    if (Number.isFinite(next) && input.validity.valid && next !== value) {
      callback?.(next);
    }
  };
  return (
    <TextField
      {...props}
      label={label}
      size={size}
      type="number"
      inputProps={{ 'aria-label': ariaLabel ?? label, step, min, max }}
      value={draft ?? value ?? ''}
      onChange={({ target }) => {
        setDraft(target.value);
        save(target, onValue);
      }}
      onBlur={({ target }) => {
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
        } else if (event.key === 'Escape' && !onValue && draft !== null) {
          event.stopPropagation();
          event.preventDefault();
          setDraft(null);
        }
      }}
    />
  );
}
