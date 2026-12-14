import React, { useEffect, useState } from 'react';
import { Autocomplete, TextField } from '@mui/material';
import { useMainContext } from '../main/context';
import { useAlertContext } from '../../context/alerts';
import { useItemTooltip, previewHighlightedItem } from './item-tooltip';

const npcLabel = (npc) => `${npc.name} - Level ${npc.level ?? '?'} (#${npc.id})`;

const itemLabel = (item) => `${item.name} (#${item.id})`;

export function EntitySearch({ kind = 'NPC', selected, onSelect, exclude = [], label,
  getOptionLabel: getLabel = kind === 'NPC' ? npcLabel : itemLabel, ...props }) {
  const { Spire } = useMainContext();
  const tooltip = useItemTooltip();
  const { openAlert } = useAlertContext();
  const [input, setInput] = useState(null);
  const excluded = new Set(exclude);
  const limit = 50 + excluded.size;
  const [options, setOptions] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setOptions([]);
    const query = input?.trim();
    if (!query) {
      setLoading(false);
      return;
    }
    let current = true;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const builder = new Spire.SpireQueryBuilder();
        if (/^\d+$/.test(query)) {
          builder.where('id', '=', query);
        } else {
          // Spire separates filters with periods and uses backslash as the escape.
          const term = query.replace(/\\/g, '\\\\').replace(/\./g, '\\.');
          builder.where('name', 'like', term);
          if (kind === 'NPC') {
            const stored = term.replace(/\s+/g, '_');
            if (stored !== term) {
              builder.whereOr('name', 'like', stored);
            }
            builder.whereOr('lastname', 'like', term);
          }
        }
        const params = builder.orderBy(['name', 'id']).limit(limit).get();
        const { ItemApi, NpcTypeApi, SpellsNewApi } = Spire.SpireApiTypes;
        const config = Spire.SpireApi.cfg();
        const { data } = await (kind === 'Item' ? new ItemApi(...config).listItems(params)
          : kind === 'Spell' ? new SpellsNewApi(...config).listSpellsNews(params)
            : new NpcTypeApi(...config).listNpcTypes(params));
        if (current) {
          setOptions(data ?? []);
        }
      } catch {
        if (current) {
          openAlert(`${kind} search failed`, 'warning');
        }
      } finally {
        if (current) {
          setLoading(false);
        }
      }
    }, 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [Spire, openAlert, input, limit, kind]);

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
      options={options.filter((row) => !excluded.has(row.id)).slice(0, 50)}
      getOptionLabel={getLabel}
      isOptionEqualToValue={(a, b) => a.id === b.id}
      filterOptions={(list) => list}
      loading={loading}
      onInputChange={(_, value, reason) => {
        if (reason === 'input') {
          setInput(value);
        }
      }}
      onClose={(_, reason) => {
        if (kind === 'Item') {
          Spire.dismissItemPreview?.();
        }
        if (reason === 'escape' || reason === 'blur') {
          setInput(null);
        }
      }}
      onBlur={() => setInput(null)}
      onChange={(event, value, reason) => {
        // MUI also emits "clear" when typing erases the last character.
        // Only the explicit Clear control should remove a saved association.
        if (reason === 'clear' && event?.target?.tagName === 'INPUT') {
          return;
        }
        setInput(null);
        onSelect(value);
      }}
      renderInput={(params) => <TextField {...params} label={label}
        {...tooltip(kind === 'Item' && input === null && !params.inputProps['aria-expanded'] ? selected : null)} />}
    />
  );
}
