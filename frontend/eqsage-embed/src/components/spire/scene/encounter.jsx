import React, { useEffect, useMemo, useState } from 'react';
import OpenWith from '@mui/icons-material/OpenWith';
import RotateRight from '@mui/icons-material/RotateRight';
import OpenInFull from '@mui/icons-material/OpenInFull';
import Remove from '@mui/icons-material/Remove';
import Inventory2Outlined from '@mui/icons-material/Inventory2Outlined';
import Person from '@mui/icons-material/Person';
import { useMainContext } from '../../main/context';
import { gameController } from '../../../viewer/controllers/GameController';
import { spawnWeightLabel } from '../../../viewer/helpers/spawnPlacement';
import { makeThumbnails } from './library/thumbnails';
import { canScale } from './library/placement';
import { openWorkspace } from './workspace/launch';
import { NpcAdjustments, NpcEditing, EditingLock } from './npc-adjustments';
import { useItemTooltip } from '../item-tooltip';
import { EntitySearch } from '../entity-search';
import { editRejectionMessage, RecordConflict } from '../record-edit';
import { InventoryList, ItemSlot, useSaveInventory } from './npc-inventory';
import { AddEditSpawnDialog } from '../nav-bar/spawn-nav/add-edit-spawn-dialog';
import { sharedRules, splitChances } from '../nav-bar/spawn-nav/spawn-entries';
import { sceneName } from './scene-menu';

function Portrait({ npc, thumbnails }) {
  const [image, show] = useState(null);
  useEffect(() => {
    if (npc) return thumbnails.request({ kind: 'npc', row: npc, portrait: true }, show);
  }, [npc, thumbnails]);
  return <span className="encounter-portrait" aria-hidden="true">
    {image ? <img src={image} alt="" /> : <Person />}
  </span>;
}

function QuickLoot({ data, onEditing, close, refresh, row, advanced }) {
  const saveInventory = useSaveInventory();
  const [item, select] = useState(data.items?.[row?.item_id] ?? null);
  const [equip, setEquip] = useState(!!row?.equip_item);
  const [remove, setRemove] = useState(false);
  const [quantity, setQuantity] = useState(String(row?.multiplier ?? 1));
  const [chance, setChance] = useState(String(row?.chance ?? 100));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(false);
  const form = React.useRef(null);
  React.useLayoutEffect(() => {
    // The selected row can be far below the inline editor on small screens.
    if (row) form.current?.scrollIntoView({ block: 'nearest' });
  }, [row]);
  const valid = Number.isInteger(+quantity) && +quantity >= 1 && +quantity <= 255 && +chance > 0 && +chance <= 100;
  const submit = async event => {
    event.preventDefault();
    if (!item || saving || (!remove && !valid) || reload) return;
    setSaving(true);
    setError('');
    try {
      await saveInventory('loot', {
        npc_id: data.npc_id, revision: data.revision, scope: 'npc', action: remove ? 'remove' : row ? 'update' : 'add',
        item_id: item.id, drop_id: row?.lootdrop_id ?? 0, charges: row?.item_charges ?? 1, equip,
        multiplier: remove ? row.multiplier : +quantity, chance: remove ? row.chance : +chance,
      }, { row, item });
      refresh(item.id);
    } catch (err) {
      const message = editRejectionMessage(err, 'Could not save loot');
      setError(message || 'Save unconfirmed. Reload before retrying.');
      setReload(!message || err instanceof RecordConflict);
      setSaving(false);
    }
  };
  return <form ref={form} className="quick-loot" aria-label="Quick loot" onSubmit={submit} data-removing={remove && !reload}>
    <NpcEditing onEditing={onEditing} busy={saving} cancel={close} />
    {row ? <div className="quick-pick"><ItemSlot item={item} /><span>{item.name}</span>
      <button type="button" aria-label="Advanced loot" disabled={saving} onClick={advanced}>Advanced ›</button>
    </div> : item ? <button type="button" className="quick-pick" disabled={saving} onClick={() => select(null)}>
      <ItemSlot item={item} /><span>{item.name}</span><span aria-label="Change item">×</span>
    </button> : <EntitySearch kind="Item" label="Find item by name or ID" selected={null} onSelect={select}
      inputRef={focusSearch} autoHighlight forcePopupIcon={false} disablePortal={false}
      componentsProps={{ popper: { sx: { zIndex: 200160 } }, paper: { className: 'sage-key-options quick-options' } }}
      renderOption={(props, record) => <li {...props} key={record.id}>
        <ItemSlot item={record} />{record.name}<small>#{record.id}</small>
      </li>} />}
    {!remove && <><div className="quick-fields">
      <label htmlFor="quick-quantity">Quantity</label>
      <label htmlFor="quick-chance">Chance</label>
      <div>
        <button type="button" aria-label="Decrease quantity" disabled={saving || +quantity <= 1}
          onClick={() => setQuantity(String(+quantity - 1))}>−</button>
        <input type="number" id="quick-quantity" value={quantity} min="1" max="255" required disabled={saving}
          aria-invalid={!Number.isInteger(+quantity) || +quantity < 1 || +quantity > 255}
          onChange={e => setQuantity(e.target.value)} />
        <button type="button" aria-label="Increase quantity" disabled={saving || +quantity >= 255}
          onClick={() => setQuantity(String(+quantity + 1))}>+</button>
      </div>
      <div><input type="number" id="quick-chance" value={chance} min="0" max="100" step="any" required disabled={saving}
        aria-invalid={!(+chance > 0 && +chance <= 100)}
        onChange={e => setChance(e.target.value)} />%</div>
    </div>
    <div className="loot-flags">
      <label><input type="checkbox" checked={equip} disabled={saving} onChange={e => setEquip(e.target.checked)} /> Equip</label>
      {row && <button type="button" disabled={saving} onClick={() => setRemove(true)}>Remove item</button>}
    </div></>}
    {error && <div role="alert">{error}</div>}
    <div className="quick-actions">
      <button type="button" disabled={saving} onClick={remove && !reload ? () => setRemove(false) : close}>Cancel</button>
      {reload ? <button type="button" onClick={() => refresh()}>Reload</button> :
        <button type="submit" disabled={saving || !item || (!remove && !valid)}>{saving ? 'Saving…' : remove ? 'Confirm removal' : row ? 'Save item' : 'Add item'}</button>}
    </div>
  </form>;
}

function focusSearch(input) {
  input?.focus();
}

function Loot({ npc, locked, open, adding, setAdding, onEditing }) {
  const { Spire } = useMainContext();
  const tooltip = useItemTooltip();
  const [data, setData] = useState(null);
  const [request, reload] = useState({});
  const refresh = id => {
    setAdding(false);
    setFilter('');
    setData(null);
    setFailed(false);
    reload({ id });
  };
  const editItem = row => {
    if (!data.items?.[row.item_id] || !row.multiplier || row.chance > 100 || row.chance <= 0) return open(row);
    setAdding(row);
  };
  const [filter, setFilter] = useState('');
  const rows = useMemo(() => {
    const list = [...(data?.loot ?? [])];
    const added = list.findLastIndex(row => row.item_id === request.id);
    if (added > 0) list.unshift(...list.splice(added, 1));
    return list;
  }, [data, request]);
  const large = rows.length > 4;
  const query = filter.trim().toLowerCase().replace(/^#/, '');
  const matches = useMemo(() => query ? rows.filter(row =>
    data.items?.[row.item_id]?.name.toLowerCase().includes(query) || String(row.item_id).includes(query)
  ) : rows, [data, rows, query]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    Spire.SpireApi.v1().get('sage-edit/loot/' + npc.id, { signal }).then(({ data }) => {
      if (data?.npc_id !== npc.id || !data.revision) throw new Error();
      if (!signal.aborted) setData(data);
    }).catch(() => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [Spire, npc.id, request]);
  return <>
    <button className="encounter-title" disabled={locked} onClick={() => open()}>Loot</button>
    <div className="encounter-loot" aria-busy={!data && !failed}>
      {large ? <input type="search" aria-label="Filter loot" placeholder={'Filter ' + rows.length.toLocaleString() + ' items'}
        disabled={locked} value={filter} onChange={event => setFilter(event.target.value)} /> :
        rows.map(row => {
          const item = data.items?.[row.item_id] ?? { id: row.item_id, name: 'Missing item #' + row.item_id, missing: true };
          return <button key={row.lootdrop_id + '-' + row.item_id} {...tooltip(item)} aria-label={item.name}
            disabled={locked} onClick={() => editItem(row)}>
            <ItemSlot item={item} />
            {row.multiplier > 1 && <small>×{row.multiplier}</small>}
          </button>;
        })}
      {failed && <button disabled={locked} onClick={() => refresh()}>Retry</button>}
      <button aria-label="Add loot" aria-expanded={adding === true} disabled={locked || !data} onClick={() => setAdding(true)}>+</button>
    </div>
    {adding && data && <QuickLoot data={data} row={adding === true ? null : adding}
      advanced={() => { setAdding(false); requestAnimationFrame(() => open(adding)); }} onEditing={onEditing} close={() => setAdding(false)} refresh={refresh} />}
    {large && <InventoryList key={query} data={data} rows={matches} loot disabled={locked}
      select={(_, row) => editItem(row)}>
      {!matches.length && <span>No matching items</span>}
    </InventoryList>}
  </>;
}

function QuickChances({ draft, setDraft, finish, saving, disabled, onEditing, shared }) {
  const baseline = React.useRef();
  return <div className="quick-loot" role="complementary" aria-label="Spawn chances">
    <EditingLock onEditing={onEditing} busy={saving} cancel={() => finish(false)} />
    <div className="chance-list">{draft.map(({ npc_id, npc_type, chance }) => <label key={npc_id} className="quick-chance">
      <span>{npc_type ? sceneName(npc_type) : '#' + npc_id}</span><output>{chance}%</output>
      <input type="range" min="0" max="100" value={chance} disabled={saving}
        style={{ '--fill': chance + '%' }}
        onFocus={() => { baseline.current = draft; }} onPointerDown={() => { baseline.current = draft; }}
        onChange={e => setDraft(splitChances(baseline.current ?? draft, npc_id, e.target.valueAsNumber))} />
    </label>)}</div>
    <div className="quick-actions">
      <button disabled={saving} onClick={() => finish(false)}>Cancel</button>
      <button disabled={disabled} onClick={() => finish(true)}>{shared > 1 ? 'Save for ' + shared + ' spawns' : 'Save group'}</button>
    </div>
  </div>;
}

function EncounterPanel({ kind, minimized, togglePanel, pending, children }) {
  const character = kind === 'character';
  const panel = 'encounter-' + kind;
  const label = (minimized ? 'Restore ' : 'Minimize ') + (character ? 'NPC panel' : 'loot and spawn group');
  const toggle = event => {
    const button = event.currentTarget;
    togglePanel(kind);
    if (minimized) requestAnimationFrame(() => {
      const draft = button.parentElement?.querySelector('.quick-loot, .npc-commit');
      (draft ?? button).scrollIntoView({ block: 'nearest' });
    });
  };
  return <section className={`sage-leather ${panel}${minimized ? ' is-minimized' : ''}`}>
    <button className="encounter-toggle" aria-label={label} title={label} aria-expanded={!minimized}
      aria-controls={panel} onClick={toggle}>
      {minimized ? <>
        {character ? <Person /> : <Inventory2Outlined />}
        {character ? 'NPC' : 'Loot'}
        {pending && <i className="pending-edit" aria-label="Pending edit" />}<OpenInFull />
      </> : <Remove />}
    </button>
    <div id={panel} hidden={minimized}>{children}</div>
  </section>;
}

export function Encounter({ spawn, npc, entries, preview, locked, disabled, onEditing,
  close, advanced, editEntries, minimizedPanels, togglePanel }) {
  const { scene } = gameController.ZoneController;
  const thumbnails = useMemo(() => makeThumbnails(scene), [scene]);
  useEffect(() => () => thumbnails.dispose(), [thumbnails]);
  const [chances, setChances] = useState(false);
  const [adding, setAdding] = useState(false);
  const weights = entries.map(entry => spawnWeightLabel(entry, entries));
  const transform = mode => openWorkspace('layout', { mode, refs: [{ kind: 'npc', id: spawn.id }] });
  return <aside className="sage-encounter" aria-label="Spawn editor">
    <EncounterPanel kind="character" pending={locked && !adding && !chances && !disabled} minimized={minimizedPanels.character} togglePanel={togglePanel}>
      <button className="encounter-close" aria-label="Close spawn editor" disabled={locked} onClick={close}>×</button>
      <div className="encounter-heading">
        <Portrait key={npc.id} npc={npc} thumbnails={thumbnails} />
        <h2 aria-label={'Spawn #' + spawn.id} title={sceneName(npc)}>{sceneName(npc)}</h2>
      </div>
      <NpcAdjustments encounter key={npc.id} spawn={spawn} npc={npc} disabled={disabled || !!adding || chances} onEditing={onEditing} />
      <div className="encounter-links">
        <button disabled={locked} onClick={advanced}>Advanced ›</button>
        <button aria-label="Spawn actions" title="Spawn actions" disabled={locked} onClick={event => {
          const { left, bottom } = event.currentTarget.getBoundingClientRect();
          gameController.canvas.dispatchEvent(new CustomEvent('sage-spawn-tools', {
            detail: { id: spawn.id, left, top: bottom },
          }));
        }}>•••</button>
      </div>
    </EncounterPanel>
    <EncounterPanel kind="group" pending={adding || chances} minimized={minimizedPanels.group} togglePanel={togglePanel}>
      <Loot key={npc.id} npc={npc} locked={locked} adding={adding} setAdding={setAdding} onEditing={onEditing}
        open={initialLoot => openWorkspace('loot', { id: spawn.id, initialLoot, returnToSpawn: true })} />
      <button className="encounter-title" disabled={locked} onClick={editEntries}>Spawn Group ›</button>
      {chances ? <AddEditSpawnDialog entries={entries} spawn={spawn} onClose={() => setChances(false)}
        inline={props => <QuickChances {...props} onEditing={onEditing} />} /> : <>
      <div className="encounter-members">
        {entries.map((entry, i) => <button key={entry.npc_id} disabled={locked || !entry.npc_type}
          aria-pressed={entry.npc_id === npc.id} onClick={() => preview(spawn, entry.npc_id)}>
          <Portrait npc={entry.npc_type} thumbnails={thumbnails} />
          <span>{entry.npc_type ? sceneName(entry.npc_type) : 'NPC #' + entry.npc_id}</span>
          <span>{weights[i]}</span>
        </button>)}
      </div>
      {weights.every(label => label.endsWith('%')) && <button className="encounter-chances"
        aria-label="Edit spawn chances" disabled={locked} onClick={() => entries.length > 1 && sharedRules(entries) && entries.every(e => Number.isInteger(e.chance))
          ? setChances(true) : openWorkspace('chances', { id: spawn.id, returnToSpawn: true })}>
        {entries.map(entry => <span key={entry.npc_id} style={{ width: entry.chance + '%' }} />)}
      </button>}
      </>}
    </EncounterPanel>
    <div className="sage-leather encounter-transform" role="group" aria-label="Transform in scene">
      <button disabled={locked} onClick={() => transform('move')}><OpenWith />Move</button>
      <button disabled={locked} onClick={() => transform('rotate')}><RotateRight />Rotate</button>
      <button disabled={locked || !canScale({ kind: 'npc', row: npc })}
        onClick={() => transform('scale')}><OpenInFull />Scale</button>
    </div>
  </aside>;
}
