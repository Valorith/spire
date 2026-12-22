import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Add from '@mui/icons-material/Add';
import Check from '@mui/icons-material/Check';
import Close from '@mui/icons-material/Close';
import DeleteOutline from '@mui/icons-material/DeleteOutline';
import DeleteSweepOutlined from '@mui/icons-material/DeleteSweepOutlined';
import EditOutlined from '@mui/icons-material/EditOutlined';
import Inventory2Outlined from '@mui/icons-material/Inventory2Outlined';
import Refresh from '@mui/icons-material/Refresh';
import { cleanNameplateName } from '../../viewer/helpers/spawnNameplate';
import { LiveKind } from '../../viewer/helpers/livePositions';
import { EntitySearch } from './entity-search';
import { useItemTooltip } from './item-tooltip';
import {
  EQ_EQUIP_SLOTS,
  LIVE_ACTION_EDIT_LOOT,
  MAX_LIVE_ITEM_ID,
  formatCoin,
  initialItemCharges,
  liveItemCharges,
  mapLiveInventoryError,
  parseLiveItemId,
} from './live-inventory-helpers';
import './live-inventory.scss';

const EMPTY_ITEMS = [];
const COIN_FIELDS = [
  { key: 'platinum', label: 'PP', title: 'Platinum', icon: 'item-644-sm' },
  { key: 'gold', label: 'GP', title: 'Gold', icon: 'item-645-sm' },
  { key: 'silver', label: 'SP', title: 'Silver', icon: 'item-646-sm' },
  { key: 'copper', label: 'CP', title: 'Copper', icon: 'item-647-sm' },
];

function ItemIcon({ icon, size = 'md' }) {
  return (
    <span className={`live-item-icon live-item-icon--${size}`} aria-hidden="true">
      {icon ? <span className={`item-${icon}`} /> : <Inventory2Outlined />}
    </span>
  );
}

function canEditLoot(manage, data, actor) {
  return Boolean(
    manage && data?.editable && !data.busy && actor.kind !== LiveKind.Pet &&
    (actor.actions & LIVE_ACTION_EDIT_LOOT)
  );
}

function augmentSlots(item) {
  return Array.from({ length: 6 }, (_, i) => item?.augments?.[i] ?? 0);
}

// An unlimited count can arrive as signed -1, unsigned -1, or the database sentinel.
function unlimitedCharges(charges) {
  return charges === -1 || charges === 65535 || charges === 32767;
}

export function LiveNpcLoot({ actor, api, zone, manage, renewing, revoke, onClose, feedback }) {
  const tooltip = useItemTooltip();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const [editingCoin, setEditingCoin] = useState(false);
  const [coinDraft, setCoinDraft] = useState({ platinum: 0, gold: 0, silver: 0, copper: 0 });
  const [mode, setMode] = useState(null); // null | { type: 'add' } | { type: 'edit', item } | { type: 'clear' }
  const [pickedItem, setPickedItem] = useState(null);
  const [manualItemId, setManualItemId] = useState('');
  const [charges, setCharges] = useState(1);
  const [equip, setEquip] = useState(false);
  const [augments, setAugments] = useState(() => augmentSlots());
  const [showAugs, setShowAugs] = useState(false);
  const mounted = useRef(true);
  const revokeRef = useRef(revoke);
  // A renewed grant can replace this callback without requiring another inspect.
  useLayoutEffect(() => {
    revokeRef.current = revoke;
  }, [revoke]);
  const zoneParams = useMemo(
    () => ({ zone: zone.zone, version: zone.version, instance: zone.instance }),
    [zone.zone, zone.version, zone.instance]
  );

  const actorName = cleanNameplateName(actor.name) || actor.name;
  const isCorpse = actor.kind === LiveKind.NPCCorpse;
  const isPet = actor.kind === LiveKind.Pet;
  const editable = canEditLoot(manage, data, actor) && api.isCurrent?.() !== false;
  const pending = loading || saving || renewing || Boolean(feedback?.pending);
  const feedbackRef = useRef(feedback);
  useLayoutEffect(() => {
    feedbackRef.current = feedback;
  }, [feedback]);
  const activeRequest = useRef(null);

  const requestLoot = useCallback(async function request(edit = null, { afterStale = false, staleSnapshot = null, successText = '' } = {}) {
    if (activeRequest.current) {
      return null;
    }
    const current = { revoke: revokeRef.current };
    activeRequest.current = current;
    const isEdit = Boolean(edit);
    const pendingLabel = isEdit ? (successText || 'Updating live loot…') : null;
    if (isEdit) {
      setSaving(true);
      feedbackRef.current?.setPending?.(pendingLabel);
    } else {
      setLoading(true);
    }
    if (!staleSnapshot && !afterStale) {
      setError('');
    }
    if (!isEdit) {
      // A clear confirmation only applies to the loot the user reviewed.
      setMode(m => m?.type === 'clear' ? null : m);
    }

    const identity = {
      id   : actor.id,
      kind : actor.kind,
      token: actor.token,
      name : actor.name,
    };
    let res;
    let rejection;
    try {
      const response = isEdit
        ? await api.v1().post('eqemuserver/live-inventory', { ...identity, ...edit }, { params: zoneParams, timeout: 10000 })
        : await api.v1().get('eqemuserver/live-inspect', { params: { ...zoneParams, ...identity }, timeout: 10000 });
      res = response.data;
    } catch (err) {
      rejection = err.response;
    } finally {
      if (isEdit) {
        feedbackRef.current?.setPending?.(prev => (prev === pendingLabel ? null : prev));
      }
    }

    const stillActive = mounted.current && activeRequest.current === current;
    if (activeRequest.current === current) {
      activeRequest.current = null;
    }

    const status = rejection?.status === 409 ? 'stale' : res?.status;
    if (status === 'ok') {
      if (isEdit) {
        feedbackRef.current?.notify?.({ text: `${successText} · ${actorName}`, error: false });
      }
      if (stillActive) {
        setData(res);
        setCoinDraft(formatCoin(res.coin));
        if (afterStale) {
          setError(mapLiveInventoryError('stale'));
        }
        setLoading(false);
        setSaving(false);
      }
      return 'ok';
    }

    const denied = status === 'disabled' || status === 'denied' || rejection?.status === 401 || rejection?.status === 403;
    if (denied) {
      current.revoke?.();
    }

    if (isEdit && status === 'stale') {
      if (stillActive) {
        setSaving(false);
        await request(null, { afterStale: true, staleSnapshot: data });
      } else {
        feedbackRef.current?.notify?.({ text: `${mapLiveInventoryError('stale')} · ${actorName}`, error: true });
      }
      return 'stale';
    }

    const message = !isEdit && status === 'stale'
      ? 'The target changed. Refresh the loot to try again.'
      : mapLiveInventoryError(status, rejection);
    if (stillActive) {
      if (!isEdit && (staleSnapshot || afterStale || !denied)) {
        // Keep known-stale loot read-only until a fresh inspect succeeds.
        setData(prev => prev && (!staleSnapshot || prev === staleSnapshot) ? { ...prev, editable: false } : prev);
      }
      setError(message);
      setLoading(false);
      setSaving(false);
    } else if (isEdit) {
      feedbackRef.current?.notify?.({ text: `${message} · ${actorName}`, error: true });
    }
    return status ?? 'unknown';
  }, [actor.id, actor.kind, actor.name, actor.token, actorName, api, data, zoneParams]);

  const fetchLoot = useCallback(() => requestLoot(null), [requestLoot]);

  useEffect(() => {
    mounted.current = true;
    requestLoot(null);
    return () => {
      mounted.current = false;
      activeRequest.current = null;
    };
  }, [actor.id, actor.kind, actor.name, actor.token, api, zoneParams]);

  // A refresh can change the item without changing its index or ID. Update
  // those fields before the form can submit, keeping unrelated local edits.
  useLayoutEffect(() => {
    if (!editable) {
      setMode(null);
      setEditingCoin(false);
      return;
    }
    if (mode?.type !== 'edit') {
      return;
    }
    const previous = mode.item;
    const match = (data.items ?? []).find(
      it => it.index === previous.index && it.item_id === previous.item_id
    );
    if (!match) {
      setMode(null);
      return;
    }
    if (match === previous) {
      return;
    }
    if (match.charges !== previous.charges) {
      setCharges(match.charges ?? 1);
    }
    if (match.equipped !== previous.equipped) {
      setEquip(Boolean(match.equipped));
    }
    const before = augmentSlots(previous);
    const next = augmentSlots(match);
    setAugments(draft => next.map((id, i) => id === before[i] ? draft[i] : id));
    if (next.some((id, i) => id && id !== before[i])) {
      setShowAugs(true);
    }
    setMode({ type: 'edit', item: match });
  }, [data, editable, mode]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) {
        return;
      }
      if (document.querySelector('[role="listbox"], .sage-zone-confirm')) {
        return;
      }
      e.preventDefault();
      if (saving) {
        return;
      }
      if (mode) {
        setMode(null);
      } else if (editingCoin) {
        setEditingCoin(false);
      } else {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editingCoin, mode, onClose, saving]);

  const sendEdit = async (body, successText) => {
    if (!mounted.current || pending || activeRequest.current || document.hidden || !canEditLoot(manage, data, actor)) {
      return false;
    }
    if (api.isCurrent?.() === false) {
      setError(mapLiveInventoryError('denied'));
      return false;
    }
    const status = await requestLoot(body, { successText });
    return status === 'ok';
  };

  const openAdd = () => {
    setError('');
    setPickedItem(null);
    setManualItemId('');
    setCharges(1);
    setEquip(!isCorpse);
    setAugments(augmentSlots());
    setShowAugs(false);
    setMode({ type: 'add' });
  };

  const openEdit = (item) => {
    setError('');
    setCharges(item.charges ?? 1);
    setEquip(Boolean(item.equipped));
    const slots = augmentSlots(item);
    setAugments(slots);
    setShowAugs(slots.some(Boolean));
    setMode({ type: 'edit', item });
  };

  const handleSaveCoin = async (e) => {
    e.preventDefault();
    const ok = await sendEdit({
      op      : 'coin',
      platinum: Math.max(0, Math.min(100000000, Math.trunc(Number(coinDraft.platinum) || 0))),
      gold    : Math.max(0, Math.min(100000000, Math.trunc(Number(coinDraft.gold) || 0))),
      silver  : Math.max(0, Math.min(100000000, Math.trunc(Number(coinDraft.silver) || 0))),
      copper  : Math.max(0, Math.min(100000000, Math.trunc(Number(coinDraft.copper) || 0))),
    }, 'Updated carried coin');
    if (ok) {
      setEditingCoin(false);
    }
  };

  // Direct IDs have no item metadata. The zone always checks the actual stack size.
  const itemId = parseLiveItemId(mode?.item?.item_id ?? manualItemId);
  const { min: minCharges, max: maxCharges, value: quantity } = liveItemCharges(charges, mode?.item ?? pickedItem);
  const validCharges = quantity !== null;

  const handleSaveItem = async (e) => {
    e.preventDefault();
    if (!validCharges || itemId === null) {
      return;
    }
    const item = mode.item;
    const ok = await sendEdit({
      op      : item ? 'update' : 'add',
      index   : item?.index,
      item_id : itemId,
      charges : quantity,
      equip   : isCorpse ? false : Boolean(equip),
      augments: augments.map(v => Math.max(0, Math.trunc(Number(v) || 0))),
    }, item ? `Updated ${item.name}` : `Added ${pickedItem?.name || `Item #${itemId}`}`);
    if (ok) {
      setMode(null);
    }
  };

  const handleRemoveItem = async (item) => {
    const ok = await sendEdit({
      op     : 'remove',
      index  : item.index,
      item_id: item.item_id,
    }, `Removed ${item.name}`);
    if (ok && mode?.type === 'edit') {
      setMode(null);
    }
  };

  const handleClearAll = async () => {
    const ok = await sendEdit({ op: 'clear' }, 'Cleared all live loot');
    if (ok) {
      setMode(null);
    }
  };

  const items = data?.items ?? EMPTY_ITEMS;
  const filteredItems = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) {
      return items;
    }
    return items.filter(it =>
      it.name.toLowerCase().includes(q) || String(it.item_id).includes(q)
    );
  }, [filter, items]);

  const coin = formatCoin(data?.coin);

  return (
    <aside
      aria-label="Live NPC actual loot"
      className="sage-leather sage-live-loot"
      data-testid="live-npc-loot-panel"
    >
      <header className="live-inv-header">
        <div className="live-inv-title">
          <div className="live-inv-title-row">
            <strong>{actorName}</strong>
            <span className="live-inv-badge live-inv-badge--loot">Actual Loot</span>
            {!loading && data && (
              <span className={`live-inv-badge ${editable ? 'live-inv-badge--edit' : 'live-inv-badge--ro'}`}>
                {data.busy ? (isCorpse ? 'Being looted' : 'Busy') : editable ? 'Editable' : 'Read-only'}
              </span>
            )}
          </div>
          <span className="live-inv-sub">
            {isCorpse ? 'Live NPC corpse' : isPet ? 'Live pet' : 'Live spawned NPC'} · #{actor.id}
            {data?.loottable_id > 0 && ` · Table #${data.loottable_id}`}
          </span>
        </div>
        <div className="live-inv-header-actions">
          <button type="button" aria-label="Refresh actual loot" title="Refresh" disabled={pending} onClick={() => fetchLoot()}>
            <Refresh />
          </button>
          <button type="button" aria-label="Close actual loot" title="Close" disabled={saving} onClick={onClose}>
            <Close />
          </button>
        </div>
      </header>

      {error && <div className="live-inv-error" role="alert">{error}</div>}

      {loading && !data ? (
        <div className="live-inv-loading" role="status">
          <span className="sage-wait" aria-hidden="true" /> Loading live loot…
        </div>
      ) : data && (
        <>
          <section className="live-coin-bar" aria-label="Carried coin">
            {!editingCoin ? (
              <>
                <div className="live-coin-readout">
                  {COIN_FIELDS.map(c => (
                    <span key={c.key} className="live-coin-unit" title={c.title}>
                      <span className={c.icon} aria-hidden="true" />
                      <b>{coin[c.key].toLocaleString()}</b>
                      <small>{c.label}</small>
                    </span>
                  ))}
                </div>
                {editable && !mode && (
                  <button type="button" className="live-inv-btn-subtle" disabled={pending} onClick={() => {
                    setCoinDraft(coin);
                    setEditingCoin(true);
                  }}>
                    <EditOutlined /> Coin
                  </button>
                )}
              </>
            ) : (
              <form className="live-coin-form" onSubmit={handleSaveCoin}>
                <div className="live-coin-inputs">
                  {COIN_FIELDS.map(c => (
                    <label key={c.key}>
                      <span><span className={c.icon} aria-hidden="true" /> {c.label}</span>
                      <input
                        type="number"
                        min={0}
                        max={100000000}
                        value={coinDraft[c.key]}
                        disabled={saving}
                        onChange={e => setCoinDraft(prev => ({ ...prev, [c.key]: e.target.value }))}
                      />
                    </label>
                  ))}
                </div>
                <div className="live-inv-form-actions">
                  <button type="button" disabled={saving} onClick={() => {
                    setEditingCoin(false);
                    setCoinDraft(coin);
                  }}>Cancel</button>
                  <button type="submit" className="primary" disabled={pending}>
                    <Check /> {saving ? 'Saving…' : 'Save Coin'}
                  </button>
                </div>
              </form>
            )}
          </section>

          {mode?.type === 'clear' ? (
            <div className="live-inv-confirm">
              <p>Remove all <b>{items.length}</b> carried loot item{items.length === 1 ? '' : 's'} from {actorName}?</p>
              <div className="live-inv-form-actions">
                <button type="button" disabled={saving} onClick={() => setMode(null)}>Cancel</button>
                <button type="button" className="destructive" disabled={pending} onClick={handleClearAll}>
                  {saving ? 'Clearing…' : 'Clear All Loot'}
                </button>
              </div>
            </div>
          ) : mode?.type === 'add' || mode?.type === 'edit' ? (
            <form className="live-loot-form" onSubmit={handleSaveItem}>
              <div className="live-loot-form-head">
                <strong>{mode.type === 'add' ? 'Add Live Loot Item' : 'Edit Carried Item'}</strong>
              </div>
              {mode.type === 'add' ? (
                <div className="live-loot-picker">
                  <EntitySearch
                    kind="Item"
                    label="Search item by name or ID"
                    disabled={pending}
                    selected={pickedItem}
                    onSelect={(next) => {
                      setPickedItem(next);
                      setManualItemId(next ? String(next.id) : '');
                      setCharges(initialItemCharges(next));
                    }}
                    disablePortal={false}
                    componentsProps={{ popper: { sx: { zIndex: 200165 } }, paper: { className: 'sage-key-options' } }}
                    renderOption={(props, record) => (
                      <li {...props} key={record.id}>
                        <ItemIcon icon={record.icon} size="sm" />
                        <span>{record.name}</span>
                        <small>#{record.id}</small>
                      </li>
                    )}
                  />
                  <label className="live-field-inline">
                    <span>Item ID</span>
                    <input
                      type="number"
                      min={1}
                      max={MAX_LIVE_ITEM_ID}
                      required
                      placeholder="Direct Item ID"
                      value={manualItemId}
                      disabled={saving}
                      onChange={e => {
                        setManualItemId(e.target.value);
                        if (pickedItem) {
                          setCharges(1);
                        }
                        setPickedItem(null);
                      }}
                    />
                  </label>
                </div>
              ) : (
                <div className="live-loot-selected" {...tooltip({ id: mode.item.item_id, name: mode.item.name, icon: mode.item.icon }, { focusable: true })}>
                  <ItemIcon icon={mode.item.icon} />
                  <div>
                    <strong>{mode.item.name}</strong>
                    <small>Item #{mode.item.item_id}{mode.item.equipped ? ` · Equipped (${EQ_EQUIP_SLOTS[mode.item.equip_slot]?.name || `Slot ${mode.item.equip_slot}`})` : ''}</small>
                  </div>
                </div>
              )}

              <div className="live-loot-fields">
                <label className="live-field">
                  <span>Charges / Qty</span>
                  <input
                    type="number"
                    required
                    min={minCharges}
                    max={maxCharges}
                    aria-invalid={!validCharges}
                    value={charges}
                    disabled={saving}
                    onChange={e => setCharges(e.target.value)}
                  />
                </label>
                {!isCorpse && (
                  <label className="live-check">
                    <input
                      type="checkbox"
                      checked={equip}
                      disabled={saving}
                      onChange={e => setEquip(e.target.checked)}
                    />
                    <span>Equip on NPC</span>
                  </label>
                )}
              </div>

              {!validCharges && (
                <div className="live-inv-warning" role="alert">
                  {unlimitedCharges(mode.item?.charges) ? `Unlimited charges. Enter ${minCharges}–${maxCharges} to change.`
                    : `Enter a whole number from ${minCharges} to ${maxCharges}.`}
                </div>
              )}

              <div className="live-aug-section">
                <button type="button" className="live-aug-toggle" onClick={() => setShowAugs(v => !v)}>
                  {showAugs ? 'Hide augments' : `Augments (${augments.filter(Boolean).length}/6)`}
                </button>
                {showAugs && (
                  <div className="live-aug-grid">
                    {augments.map((augId, idx) => (
                      <label key={idx} className="live-field">
                        <span>Aug {idx + 1}</span>
                        <input
                          type="number"
                          min={0}
                          value={augId || ''}
                          placeholder="0"
                          disabled={saving}
                          onChange={e => {
                            const val = e.target.value === '' ? 0 : Math.max(0, parseInt(e.target.value, 10) || 0);
                            setAugments(prev => prev.map((a, i) => (i === idx ? val : a)));
                          }}
                        />
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <div className="live-inv-form-actions">
                {mode.type === 'edit' && (
                  <button
                    type="button"
                    className="destructive"
                    disabled={pending}
                    onClick={() => handleRemoveItem(mode.item)}
                  >
                    <DeleteOutline /> Remove
                  </button>
                )}
                <span className="live-spacer" />
                <button type="button" disabled={saving} onClick={() => setMode(null)}>Cancel</button>
                <button type="submit" className="primary" disabled={pending || !validCharges || itemId === null}>
                  {saving ? 'Saving…' : mode.type === 'add' ? 'Add Loot' : 'Save'}
                </button>
              </div>
            </form>
          ) : (
            <>
              {(items.length > 4 || filter.length > 0) && (
                <div className="live-inv-filter">
                  <input
                    type="search"
                    placeholder="Filter carried items…"
                    aria-label="Filter carried loot"
                    value={filter}
                    onChange={e => setFilter(e.target.value)}
                  />
                </div>
              )}

              <div className="live-loot-list" data-testid="live-npc-loot-items">
                {!items.length ? (
                  <div className="live-inv-empty">
                    <Inventory2Outlined />
                    <span>This spawn currently carries no loot items.</span>
                    {editable && (
                      <button type="button" className="primary" disabled={pending} onClick={openAdd}>
                        <Add /> Add First Item
                      </button>
                    )}
                  </div>
                ) : !filteredItems.length ? (
                  <div className="live-inv-empty">No carried items match “{filter}”.</div>
                ) : filteredItems.map(item => {
                  const augCount = (item.augments ?? []).filter(Boolean).length;
                  const equipName = item.equipped ? (EQ_EQUIP_SLOTS[item.equip_slot]?.name || `Slot ${item.equip_slot}`) : null;
                  return (
                    <div
                      key={`${item.index}-${item.item_id}`}
                      className="live-loot-row"
                      data-sage-item-row
                      {...tooltip({ id: item.item_id, name: item.name, icon: item.icon })}
                    >
                      <button
                        type="button"
                        className="live-loot-row-main"
                        disabled={!editable || pending}
                        onClick={() => editable && openEdit(item)}
                      >
                        <ItemIcon icon={item.icon} />
                        <span className="live-loot-row-copy">
                          <strong>{item.name}</strong>
                          <small>
                            #{item.item_id}
                            {equipName && <em className="live-pill live-pill--equipped">Equipped · {equipName}</em>}
                            {unlimitedCharges(item.charges) ? <em className="live-pill">Unlimited</em>
                              : item.charges > 1 && <em className="live-pill">×{item.charges}</em>}
                            {augCount > 0 && <em className="live-pill live-pill--aug">{augCount} aug</em>}
                          </small>
                        </span>
                      </button>
                      {editable && (
                        <button
                          type="button"
                          className="live-loot-row-del"
                          aria-label={`Remove ${item.name}`}
                          title="Remove from NPC"
                          disabled={pending}
                          onClick={() => handleRemoveItem(item)}
                        >
                          <DeleteOutline />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              {editable && (
                <div className="live-inv-footer">
                  <button type="button" className="primary" disabled={pending} onClick={openAdd}>
                    <Add /> Add Item
                  </button>
                  {items.length > 0 && (
                    <button type="button" className="danger-outline" disabled={pending} onClick={() => setMode({ type: 'clear' })}>
                      <DeleteSweepOutlined /> Clear All
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}
    </aside>
  );
}
