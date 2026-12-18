import React, { useEffect, useState } from 'react';
import { Button, Checkbox, FormControlLabel, IconButton, LinearProgress, MenuItem, Stack, TextField } from '@mui/material';
import Add from '@mui/icons-material/Add';
import SellOutlined from '@mui/icons-material/SellOutlined';
import Storefront from '@mui/icons-material/Storefront';
import DeleteOutline from '@mui/icons-material/DeleteOutline';
import Inventory2Outlined from '@mui/icons-material/Inventory2Outlined';
import SwapHoriz from '@mui/icons-material/SwapHoriz';
import Restore from '@mui/icons-material/Restore';
import { useMainContext } from '../../main/context';
import { useZoneContext } from '../../zone/zone-context';
import { useAlertContext } from '../../../context/alerts';
import { editRejectionMessage, postEdit, RecordConflict } from '../record-edit';
import { EntitySearch } from '../entity-search';
import { useItemTooltip } from '../item-tooltip';
import { ScenePanel } from './scene-panel';
import { sceneName } from './scene-menu';

// An outlying stored roll can be kept while editing charges or equipment.
// Changing it or adding an item uses the regular bounds.
const lootFields = (row, form) => [
  ['chance', row?.chance > 100 ? 'Chance' : 'Chance (%)', 0,
    row?.chance > 100 && form.chance === row.chance ? row.chance : 100, 'any'],
  ['charges', 'Charges', 0, 65535], ['multiplier', 'Multiplier', row?.multiplier === 0 ? 0 : 1, 255],
];
const stockFields = [
  ['probability', 'Stock chance (%)', 0, 100], ['level', 'Min level', 0, 255],
  ['faction', 'Faction required', -32768, 32767], ['alt_cost', 'Alt. currency cost', 0, 65535],
];
const invalid = (form, [key, , min, max, step]) => {
  const n = Number(form[key]);
  return form[key] === '' || !Number.isFinite(n) || n < min || n > max || (!step && !Number.isInteger(n));
};
const percent = n => `${Number(Number(n).toFixed(3))}%`;
const rollLabel = n => n > 100 ? `Chance ${n}` : percent(n);

export function ItemSlot({ item }) {
  return <span className="sage-key-slot" aria-hidden="true">
    {item.icon ? <span className={`item-${item.icon}`} /> : <Inventory2Outlined />}
  </span>;
}

function itemById(data, id) {
  return data.items?.[id] ?? { id, name: `Missing item #${id}`, missing: true };
}

const dropName = ({ id, name }) => `${name || 'Drop'} #${id}`;

function draftFor(row, item, drop) {
  return {
    item_id    : item.id, slot       : row?.slot ?? 0, drop_id    : row?.lootdrop_id ?? drop,
    chance     : row?.chance ?? 100, charges    : row?.item_charges ?? 1, multiplier : row?.multiplier ?? 1,
    equip      : !!row?.equip_item, probability: row?.probability ?? 100, level      : row?.level_required ?? 0,
    faction    : row?.faction_required ?? -100, alt_cost   : row?.alt_currency_cost ?? 0,
  };
}

// Both panels are at most 415px tall. Keep a viewport of extra rows on either side.
const rowHeight = 60;
export function InventoryList({ rows, data, loot, select, disabled, children }) {
  const tooltip = useItemTooltip();
  const [first, setFirst] = useState(0);
  const start = Math.max(0, first - 8);
  const end = Math.min(rows.length, first + 16);
  const drops = React.useMemo(() => new Set(data.drops?.map(d => d.id)), [data]);
  return <div className="scene-items" onScroll={event => setFirst(Math.floor(event.currentTarget.scrollTop / rowHeight))}>
    {children}
    {!!rows.length && <div style={{ paddingTop: start * rowHeight, paddingBottom: (rows.length - end) * rowHeight }}>
      {rows.slice(start, end).map(row => {
        const item = itemById(data, row.item_id ?? row.item);
        const missing = loot && !drops.has(row.lootdrop_id);
        return <button type="button" key={loot ? row.lootdrop_id + '-' + item.id : row.slot}
          className="scene-item" style={{ height: rowHeight }} disabled={disabled || missing}
          {...tooltip(item)} onClick={() => select(item, row)}>
          <ItemSlot item={item} /><span title={item.name}>{item.name}</span>
          <small>{missing ? 'Missing drop #' + row.lootdrop_id : loot ?
            (row.multiplier > 1 ? row.multiplier + ' × ' : '') + rollLabel(row.chance) : 'Slot ' + row.slot}</small>
        </button>;
      })}
    </div>}
  </div>;
}

function DropPicker({ data, value, onChange, error, disabled, filter = false }) {
  const options = React.useMemo(() => {
    const drops = new Map(data.drops?.map(d => [d.id, d]));
    const choices = filter ? data.links.map(({ lootdrop_id: id }) =>
      drops.get(id) ?? { id, name: 'Missing drop', missing: true }) : data.drops ?? [];
    return [{ id: 0, name: filter ? 'All drops (' + (data.loot?.length ?? 0) + ')' : 'New loot drop' }, ...choices];
  }, [data, filter]);
  const label = option => option.id ? dropName(option) : option.name;
  if (options.length > 51) {
    return <EntitySearch kind="Drop" label="Loot drop" disabled={disabled} disableClearable
      selected={options.find(option => option.id === value) ?? options[0]}
      getOptionLabel={label} getOptionDisabled={option => !!option.missing}
      onSelect={option => onChange(option.id)} disablePortal={false}
      componentsProps={{ popper: { sx: { zIndex: 200160 } }, paper: { className: 'sage-key-options' } }}
      localSearch={query => {
        const text = query.toLowerCase();
        const exact = options.find(option => String(option.id) === text);
        const matches = options.filter(option => option !== exact && label(option).toLowerCase().includes(text));
        return exact ? [exact, ...matches] : matches;
      }} />;
  }
  return <TextField fullWidth select size="small" label="Loot drop" value={value} error={error}
    disabled={disabled} onChange={e => onChange(e.target.value)}>
    {options.map(option => <MenuItem key={option.id} value={option.id} disabled={!!option.missing}>
      {label(option)}
    </MenuItem>)}
  </TextField>;
}

function InventoryRows({ data, loot, select, filter, setFilter, drop, setDrop, add }) {
  const query = filter.trim().toLowerCase();
  const rows = (loot ? data.loot : data.stock) ?? [];
  // Older tables can still link to drops that were deleted.
  const visible = rows.filter(row => {
    if (loot && drop && row.lootdrop_id !== drop) {
      return false;
    }
    const item = itemById(data, row.item_id ?? row.item);
    return !query || item.name.toLowerCase().includes(query) || String(item.id).includes(query);
  });
  return <Stack spacing={1.4}>
    <Stack direction="row" alignItems="center" spacing={1}>
      <TextField fullWidth label="Filter items" size="small" type="search" value={filter}
        onChange={event => setFilter(event.target.value)} />
      <IconButton aria-label="Add item" title="Add item" onClick={add} className="scene-inventory-add"><Add /></IconButton>
    </Stack>
    {loot && data.links?.length > 0 && <DropPicker data={data} filter value={drop} onChange={setDrop} />}
    <InventoryList key={JSON.stringify([filter, drop])} rows={visible} data={data} loot={loot} select={select}>
      {!rows.length && <button type="button" className="scene-empty-stock" onClick={add}>
        <Add />{loot ? 'Add first drop' : 'Add first item'}
      </button>}
      {!!rows.length && !visible.length && <span>No matching items</span>}
    </InventoryList>
  </Stack>;
}

function CurrentItem({ item }) {
  const tooltip = useItemTooltip();
  return <div className="sage-item-preview" {...tooltip(item, { focusable: true })}>
    <ItemSlot item={item} /><span>{item.name}</span>
    {!item.missing && <small>#{item.id}</small>}
  </div>;
}

function InventorySearch({ data, draft, drop, loot, select, edit }) {
  const { item, row, picking } = draft;
  const excluded = loot
    ? (data.loot ?? []).filter(r => r.lootdrop_id === (row?.lootdrop_id ?? drop)).map(r => r.item_id)
    : (data.stock ?? []).map(r => r.item);
  return <Stack spacing={1.7}>
    {picking && <div className="scene-item" data-sage-item-row><CurrentItem item={item} /></div>}
    <EntitySearch kind="Item" label="Find item by name or ID" selected={null} exclude={excluded}
      onSelect={next => {
        if (next && picking) {
          edit({ replacement: next, picking: false, shared: false });
        } else if (next) {
          select(next);
        }
      }} disablePortal={false}
      componentsProps={{ popper: { sx: { zIndex: 200160 } }, paper: { className: 'sage-key-options' } }}
      renderOption={(props, record) => <li {...props} key={record.id}>
        <ItemSlot item={record} />{record.name}<small>#{record.id}</small>
      </li>} />
  </Stack>;
}

function InventoryForm({ data, draft, loot, form, fields, multiple, tables, duplicateDrop, saving, edit, droppedItem, group }) {
  const { item, row, changes = {}, shared, remove, replacement } = draft;
  const shown = replacement ?? item;
  const change = next => edit({ changes: { ...changes, ...next } });
  const link = data?.links?.find(l => l.lootdrop_id === form.drop_id);
  return <Stack spacing={1.7}>
    <div className="scene-item" data-sage-item-row>
      <CurrentItem item={shown} />
      {row && !remove && <IconButton disabled={saving} sx={{ ml: shown.missing ? 'auto' : 0, color: '#edca82' }}
        title={replacement ? `Restore ${item.name}` : 'Replace item'}
        aria-label={replacement ? 'Undo replacement' : 'Replace item'}
        onClick={() => edit(replacement ? { replacement: null } : { picking: true })}>
        {replacement ? <Restore /> : <SwapHoriz />}
      </IconButton>}
    </div>
    {loot && !group && (row
      ? <div className="scene-roll"><span>Drop #{form.drop_id}</span>
        {link && <small>Roll {percent(link.probability)} × {link.multiplier}</small>}</div>
      : <DropPicker data={data} value={form.drop_id} error={!!duplicateDrop} disabled={saving}
        onChange={drop_id => edit({ shared: false, changes: { ...changes, drop_id } })} />)}
    {droppedItem && loot && <input type="range" aria-label="Drop rate" min="0" max="100" step="0.1"
      style={{ accentColor: '#f3cc76', cursor: 'pointer' }} value={form.chance || 0}
      disabled={saving} onChange={e => change({ chance: e.target.valueAsNumber })} />}
    {!remove && <div className="scene-stock-fields">
      {fields.map(field => {
        const [key, label, min, max, step = 1] = field;
        return <TextField size="small" key={key} type="number" inputProps={{ min, max, step }}
          value={form[key]} disabled={saving} error={invalid(form, field)} label={label}
          onChange={e => change({ [key]: e.target.value === '' ? '' : Number(e.target.value) })} />;
      })}
      {loot && <FormControlLabel label="Equip" sx={{ ml: 0 }}
        control={<Checkbox size="small" checked={form.equip} disabled={saving}
          onChange={(_, equip) => change({ equip })} />} />}
    </div>}
    {multiple && !droppedItem && <div className="scene-switch" role="group" aria-label="Apply changes to">
      <button type="button" aria-pressed={!shared} disabled={saving} onClick={() => edit({ shared: false })}>This NPC</button>
      <button type="button" aria-pressed={!!shared} disabled={saving} onClick={() => edit({ shared: true })}>
        {tables > 1 ? `All ${tables} tables` : data.global ? 'Shared + global' : `All ${data.users} NPCs`}
      </button>
    </div>}
  </Stack>;
}

function inventoryDraft(data, draft, loot, drop) {
  const { item, row, changes = {}, remove, replacement } = draft ?? {};
  const original = item && draftFor(row, item, drop);
  const form = { ...original, ...changes };
  const fields = loot ? lootFields(row, form) : stockFields;
  const dirty = !!item && (!row || remove || !!replacement || Object.keys(changes).some(k => form[k] !== original[k]));
  const tables = data?.shared?.[form.drop_id] ?? 0;
  const multiple = data?.users > 1 || data?.global > 0 || tables > 1;
  const duplicateDrop = loot && !row && !!item &&
    data?.loot?.some(r => r.lootdrop_id === form.drop_id && r.item_id === item.id);
  const invalidInput = duplicateDrop || fields.some(field => invalid(form, field));
  return { fields, original, form, dirty, tables, multiple, duplicateDrop, invalidInput };
}

// A remove/add cycle cannot reproduce conditional fields. Only record
// removals when the item has the same defaults as a newly created drop.
function plainDrop(row) {
  return !row || (!(row.disabled_chance || row.trivial_min_level || row.trivial_max_level ||
    row.npc_min_level || row.npc_max_level || row.content_flags || row.content_flags_disabled) &&
    (row.min_expansion ?? -1) === -1 && (row.max_expansion ?? -1) === -1);
}

function lootState(row) {
  return row ? { chance: Math.fround(row.chance), multiplier: row.multiplier,
    charges: row.item_charges, equip: !!row.equip_item } : null;
}

export function useReplayLoot() {
  const { Spire } = useMainContext();
  const save = useSaveInventory();
  return async ({ id, expected, changes }) => {
    const { data } = await Spire.SpireApi.v1().get('sage-edit/loot/' + id);
    const { item_id, drop_id, list_id, values } = expected.drop;
    const row = data.loot?.find(entry => entry.lootdrop_id === drop_id && entry.item_id === item_id);
    const desired = changes.drop.values;
    if (data.npc_id !== id || data.list_id !== list_id || !data.revision ||
        data.users > 1 || data.global || data.shared?.[drop_id] > 1 ||
        JSON.stringify(lootState(row)) !== JSON.stringify(values) || (!desired && !plainDrop(row))) {
      throw new RecordConflict(null, 'Loot changed or is now shared. Reload the NPC.');
    }
    await save('loot', { npc_id: id, scope: 'npc', revision: data.revision, item_id, drop_id,
      action: !desired ? 'remove' : row ? 'update' : 'add', ...(desired ?? values) });
    return [changes];
  };
}

export function useSaveInventory() {
  const { Spire, gameController } = useMainContext();
  const { setSpawns, trackEdit, journal } = useZoneContext();
  return async (kind, request, history) => {
    const saved = await trackEdit(postEdit(Spire, kind, request));
    const lists = request.scope === 'group' ? saved?.list_ids : { [request.npc_id]: saved?.list_id };
    if (!(request.scope === 'group' ? Object.keys(request.revisions) : [request.npc_id]).every(id => lists?.[id] > 0)) {
      throw new Error('Unexpected response');
    }
    if (history && saved.drop_id && (request.action !== 'remove' || plainDrop(history.row))) {
      const { item_id, npc_id, multiplier, equip, chance, charges } = request;
      const snapshot = values => ({ drop: { item_id, drop_id: saved.drop_id, list_id: saved.list_id, values } });
      const changes = snapshot(request.action === 'remove' ? null :
        { chance: Math.fround(chance), multiplier, charges, equip });
      journal.record([{ resource: 'loot', id: npc_id, expected: snapshot(lootState(history.row)), changes }],
        [changes], 'Loot · ' + history.item.name);
    }
    const key = kind === 'loot' ? 'loottable_id' : 'merchant_id';
    if (Spire.Npcs?.npc) {
      for (const id of Object.keys(lists)) delete Spire.Npcs.npc[id];
    }
    const updateEntries = entries => entries?.map(e => e?.npc_type && lists[e.npc_id]
      ? { ...e, npc_type: { ...e.npc_type, [key]: lists[e.npc_id] } } : e);
    setSpawns(rows => rows.map(row => row.spawnentries?.some(e => lists[e?.npc_id])
      ? { ...row, spawnentries: updateEntries(row.spawnentries) } : row));
    for (const actor of Object.values(gameController.SpawnController.spawns)) {
      const entry = actor.spawnEntry;
      if (lists[entry?.npcTypeId]) entry[key] = lists[entry.npcTypeId];
      if (entry?.spawnentries?.some(e => lists[e?.npc_id])) entry.spawnentries = updateEntries(entry.spawnentries);
    }
  };
}

export function NPCInventory({ kind, npc, onClose, spawn, droppedItem, defaults, addItem, initialLoot }) {
  const { Spire } = useMainContext();
  const saveInventory = useSaveInventory();
  const { openAlert } = useAlertContext();
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState(droppedItem ? { item: droppedItem, changes: defaults } : addItem ? {} : null);
  const [recipient, setRecipient] = useState(npc.id);
  const group = !!droppedItem && recipient === 'group';
  const members = droppedItem ? spawn.spawnentries.filter(Boolean) : [];
  const ids = group ? members.map(e => e.npc_id).join(',') : String(recipient);
  const [drop, setDrop] = useState(0);
  const [filter, setFilter] = useState('');
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(false);
  const loot = kind === 'loot';
  const { item, row, shared, remove, picking, replacement } = draft ?? {};
  const shown = replacement ?? item;
  const { fields, original, form, dirty, tables, multiple, duplicateDrop, invalidInput } =
    inventoryDraft(data, draft, loot, drop);
  const edit = values => setDraft(old => ({ ...old, ...values }));
  const select = (item, row = null) => setDraft({ item, row });
  const close = () => {
    if (saving) {
      return;
    }
    if (!draft || droppedItem) {
      return onClose();
    }
    if (picking) {
      return edit({ picking: false });
    }
    if (remove) {
      return edit({ remove: false });
    }
    setDraft(null);
    if (!reload) {
      setError('');
    }
  };
  const refresh = () => {
    setDraft(droppedItem ? { item: droppedItem, changes: defaults } : null);
    setDrop(0);
    setData(null);
    setError('');
    setReload(false);
    setRevision(n => n + 1);
  };

  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    const load = async id => {
      const { data } = await Spire.SpireApi.v1().get(`sage-edit/${kind}/${id}`, { signal: controller.signal });
      if (data?.npc_id !== id || !data.revision) throw new Error();
      return data;
    };
    Promise.all(ids.split(',').map(id => load(Number(id)))).then(rows => {
      if (!live) return;
      if (initialLoot && !revision) {
        const row = rows[0].loot?.find(r => r.item_id === initialLoot.item_id && r.lootdrop_id === initialLoot.lootdrop_id);
        if (row) setDraft({ item: itemById(rows[0], row.item_id), row });
      }
      setData(group ? { revisions: Object.fromEntries(rows.map(row => [row.npc_id, row.revision])) } : rows[0]);
    }).catch(err => {
      if (!live) {
        return;
      }
      setError(editRejectionMessage(err, 'Could not load items') || 'Could not load items');
      setReload(true);
    });
    return () => {
      live = false;
      controller.abort();
    };
  }, [Spire, ids, group, kind, revision, initialLoot]);

  const save = async () => {
    if (!data || !dirty || saving || reload || (!remove && invalidInput)) {
      return;
    }
    setSaving(true);
    setError('');
    try {
      const scope = group ? { group_id: spawn.spawngroup_id, revisions: data.revisions, scope: 'group' } :
        { npc_id: recipient, revision: data.revision, scope: multiple && shared ? 'shared' : 'npc' };
      const request = { ...(remove ? original : form), ...scope,
        replacement_id: replacement?.id, action: remove ? 'remove' : replacement ? 'replace' : row ? 'update' : 'add' };
      await saveInventory(kind, request);
      openAlert((remove ? 'Removed ' : replacement ? 'Replaced with ' : row ? 'Updated ' : 'Added ') + shown.name);
      if (droppedItem) return onClose();
      setFilter('');
      refresh();
    } catch (err) {
      const message = editRejectionMessage(err, 'Could not save item');
      setError(message || 'Save unconfirmed. Reload before retrying.');
      setReload(!message || err instanceof RecordConflict);
    } finally {
      setSaving(false);
    }
  };
  const list = data?.list_id;
  const detail = group ? 'Group #' + spawn.spawngroup_id : list ? (loot ? 'Table #' : 'List #') + list : `NPC #${recipient}`;
  const title = remove ? 'Remove item?' : picking ? 'Replace item' : (loot ? 'Loot' : 'Merchant stock');
  return <ScenePanel title={title} icon={loot ? SellOutlined : Storefront} detail={detail}
    error={duplicateDrop ? 'Item already in this drop' : error}
    onClose={close} busy={saving} dirty={dirty} disabled={!data || reload || (!remove && invalidInput)}
    onSave={item && !picking ? save : null} saveText={group ? 'Add to ' + members.length + ' NPCs' :
      remove ? 'Remove' : replacement ? 'Replace' : row ? 'Save' : 'Add'}
    closeText={draft ? 'Cancel' : 'Close'}
    actions={reload ? <Button onClick={refresh}>Reload</Button> : row && !remove && !picking && !replacement &&
      <IconButton title="Remove item" aria-label="Remove item" disabled={saving} onClick={() => edit({ remove: true })}
        sx={{ color: '#f99780', mr: 'auto' }}><DeleteOutline /></IconButton>}>
    {droppedItem && loot && <TextField select fullWidth size="small" label="Give loot to" value={recipient}
      sx={{ mb: 2 }} disabled={saving} onChange={event => {
        setRecipient(event.target.value);
        setData(null);
        setError('');
        setReload(false);
        edit({ changes: { ...draft.changes, drop_id: 0 } });
      }}>
      {members.map(e => <MenuItem key={e.npc_id} value={e.npc_id} disabled={!e.npc_type}>
        {sceneName(e.npc_type)} #{e.npc_id}
      </MenuItem>)}
      {members.length > 1 && <MenuItem value="group" disabled={members.some(e => !e.npc_type)}>
        All {members.length} NPCs in group
      </MenuItem>}
    </TextField>}
    {((!data && !error) || saving) && <LinearProgress />}
    {data && !draft && <InventoryRows {...{ data, loot, select, filter, setFilter, drop, setDrop }}
      add={() => setDraft({})} />}
    {data && draft && (!item || picking) && <InventorySearch {...{ data, draft, drop, loot, select, edit }} />}
    {data && item && !picking && <InventoryForm {...{ data, draft, loot, form, fields, multiple, tables, duplicateDrop,
      saving, edit, droppedItem, group }} />}
  </ScenePanel>;
}
