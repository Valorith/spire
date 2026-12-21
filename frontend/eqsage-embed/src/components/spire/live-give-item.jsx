import React, { useEffect, useState } from 'react';
import { EntitySearch } from './entity-search';
import { giveItemError, giveItemRequest, giveItemSlots } from './live-give-item-helpers';

export function LiveGiveItem({ name, pending, renewing, inspect, cancel, give }) {
  const [inventory, setInventory] = useState(null);
  const [slotId, setSlotId] = useState(null);
  const [item, setItem] = useState(null);
  const [itemId, setItemId] = useState('');

  // The parent keys the panel by zone instance and actor incarnation. Keep
  // its opening grant and inventory until this confirmation is dismissed.
  useEffect(() => {
    const request = new AbortController();
    inspect(request.signal).then(data => {
      if (!request.signal.aborted) setInventory(data);
    });
    return () => request.abort();
  }, []);

  const slots = giveItemSlots(inventory);
  const slot = slotId == null ? slots[0] : slots.find(s => s.id === slotId);
  const request = slot && giveItemRequest(inventory, slot.id, itemId);
  const error = !inventory ? '' :
    inventory.status !== 'ok' ? giveItemError(inventory.status) :
    inventory.staff ? giveItemError('protected') :
    inventory.busy ? giveItemError('busy') :
    !inventory.editable ? 'This inventory is read-only.' :
    !slots.length ? 'No empty general slot or cursor available.' : '';

  function select(next) {
    setItem(next);
    setItemId(next ? String(next.id) : '');
  }

  // Enter accepts search results and completes input. Only activating the
  // confirmation button can send an inventory command.
  return <form className="live-give-item" aria-label="Give Item" onSubmit={e => e.preventDefault()}>
    {!inventory ? <span role="status">Checking inventory…</span> : error ? <div role="alert">{error}</div> : <>
      <div className="live-loot-picker" onInput={() => select(null)}>
        <EntitySearch kind="Item" label="Search items" selected={item} onSelect={select}
          disabled={pending} disablePortal={false}
          componentsProps={{ popper: { sx: { zIndex: 200165 } }, paper: { className: 'sage-key-options' } }}
          renderOption={(props, record) => <li {...props} key={record.id}>
            {record.icon > 0 && <span className="live-item-icon live-item-icon--sm" aria-hidden="true">
              <span className={`item-${record.icon}`} />
            </span>}
            <span>{record.name}</span><small>#{record.id}</small>
          </li>} />
      </div>
      <label>Item ID
        <input type="number" min={1} max={0xffffffff} required value={itemId} disabled={pending}
          onChange={e => { setItem(null); setItemId(e.target.value); }} />
      </label>
      <label>Destination
        <select value={slot.id} disabled={pending} onChange={e => setSlotId(Number(e.target.value))}>
          {slots.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
      {request && <span>Give <strong>{item ? `${item.name} (#${item.id})` : `item #${request.item_id}`}</strong> to {name} in {slot.name}?</span>}
    </>}
    <div className="live-commit">
      <button type="button" onClick={cancel} disabled={pending}>Cancel</button>
      {!error && <button type="button" className="primary" disabled={pending || renewing || !request}
        onClick={() => request && give(request)}>
        {pending ? 'Sending…' : 'Give Item'}
      </button>}
    </div>
  </form>;
}
