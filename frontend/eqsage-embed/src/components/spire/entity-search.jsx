import React, { useEffect, useState } from 'react';
import { Autocomplete, TextField } from '@mui/material';
import { useMainContext } from '../main/context';
import { useAlertContext } from '../../context/alerts';

const npcLabel = (npc) => `${npc.name} - Level ${npc.level ?? '?'} (#${npc.id})`;

const itemLabel = (item) => `${item.name} (#${item.id})`;

export function EntitySearch({ kind = 'NPC', selected, onSelect, exclude = [], label, ...props }) {
  const getLabel = kind === 'NPC' ? npcLabel : itemLabel;
  const { Spire } = useMainContext();
  const { openAlert } = useAlertContext();
  const [input, setInput] = useState('');
  const [options, setOptions] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setOptions([]);
    const query = input.trim();
    if (!query || selected) {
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
            builder.whereOr('lastname', 'like', term);
          }
        }
        const params = builder.orderBy(['name']).limit(50).get();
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
  }, [Spire, openAlert, input, selected, kind]);

  return (
    <Autocomplete
      {...props}
      size="small"
      disablePortal
      value={selected}
      inputValue={selected ? getLabel(selected) : input}
      options={options.filter((row) => !exclude.includes(row.id))}
      getOptionLabel={getLabel}
      isOptionEqualToValue={(a, b) => a.id === b.id}
      filterOptions={(list) => list}
      loading={loading}
      onInputChange={(_, value, reason) => {
        if (reason === 'input' || reason === 'clear') {
          setInput(value);
          if (selected) {
            onSelect(null);
          }
        }
      }}
      onChange={(_, value) => {
        setInput('');
        onSelect(value);
      }}
      renderInput={(params) => <TextField {...params} label={label} />}
    />
  );
}
