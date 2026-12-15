import React, { useEffect, useState } from 'react';
import { Autocomplete, TextField } from '@mui/material';
import { useMainContext } from '../main/context';
import { useAlertContext } from '../../context/alerts';
import { queryEntities } from './entity-query';
import { useItemTooltip, previewHighlightedItem } from './item-tooltip';

const npcLabel = (npc) => `${npc.name} - Level ${npc.level ?? '?'} (#${npc.id})`;

const itemLabel = (item) => `${item.name} (#${item.id})`;

export function EntitySearch({ kind = 'NPC', selected, onSelect, exclude = [], label, inputRef, localSearch, browse = false,
  getOptionLabel: getLabel = kind === 'NPC' ? npcLabel : itemLabel, ...props }) {
  const { Spire } = useMainContext();
  const tooltip = useItemTooltip();
  const { openAlert } = useAlertContext();
  const [input, setInput] = useState(null);
  const excluded = new Set(exclude);
  const limit = 50 + excluded.size;
  const [options, setOptions] = useState([]);
  const [loading, setLoading] = useState(false);
  const query = (input ?? '').trim().replace(/^#(?=\d+$)/, '');
  const searchRemote = !localSearch && props.open !== false && (browse || !!query);

  useEffect(() => {
    setOptions([]);
    if (!searchRemote) {
      setLoading(false);
      return;
    }
    const request = new AbortController();
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const data = await queryEntities(Spire, kind, query, limit, 1, request.signal);
        if (!request.signal.aborted) {
          setOptions(data ?? []);
        }
      } catch {
        if (!request.signal.aborted) {
          openAlert(`${kind} search failed`, 'warning');
        }
      } finally {
        if (!request.signal.aborted) {
          setLoading(false);
        }
      }
    }, query ? 300 : 0);
    return () => {
      request.abort();
      clearTimeout(timer);
    };
  }, [Spire, openAlert, query, limit, kind, searchRemote]);

  return (
    <Autocomplete
      size="small"
      disablePortal
      {...props}
      renderOption={kind === 'Item' ? (optionProps, row, state, owner) => {
        const attributes = { ...optionProps, ...tooltip(row) };
        return props.renderOption
          ? props.renderOption(attributes, row, state, owner)
          : <li {...attributes} key={row.id}>{getLabel(row)}</li>;
      } : props.renderOption}
      onHighlightChange={kind === 'Item' ? (event, row, reason) => previewHighlightedItem(Spire, event, row, reason)
        : props.onHighlightChange}
      value={selected}
      inputValue={input ?? (selected ? getLabel(selected) : '')}
      options={(localSearch ? localSearch(query) : options).filter((row) => !excluded.has(row.id)).slice(0, 50)}
      getOptionLabel={getLabel}
      isOptionEqualToValue={(a, b) => a.id === b.id}
      filterOptions={(list) => list}
      loading={!localSearch && loading}
      onInputChange={(_, value, reason) => {
        if (reason === 'input') {
          setInput(value);
        }
      }}
      onClose={(event, reason) => {
        props.onClose?.(event, reason);
        if (kind === 'Item') {
          Spire.dismissItemPreview?.();
        }
        if (reason === 'escape') {
          setInput(null);
        }
      }}
      onBlur={() => { if (props.clearOnBlur !== false) setInput(null); }}
      onChange={(event, value, reason) => {
        // MUI also emits "clear" when typing erases the last character.
        // Only the explicit Clear control should remove a saved association.
        if (reason === 'clear' && event?.target?.tagName === 'INPUT') {
          return;
        }
        setInput(null);
        onSelect(value);
      }}
      renderInput={(params) => <TextField {...params} label={label} inputRef={inputRef}
        {...tooltip(kind === 'Item' && input === null && !params.inputProps['aria-expanded'] ? selected : null)} />}
    />
  );
}
