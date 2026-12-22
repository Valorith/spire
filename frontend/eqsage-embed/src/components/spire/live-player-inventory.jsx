import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Add from '@mui/icons-material/Add';
import Check from '@mui/icons-material/Check';
import Close from '@mui/icons-material/Close';
import DeleteOutline from '@mui/icons-material/DeleteOutline';
import FolderOpenOutlined from '@mui/icons-material/FolderOpenOutlined';
import Inventory2Outlined from '@mui/icons-material/Inventory2Outlined';
import OpenWith from '@mui/icons-material/OpenWith';
import Refresh from '@mui/icons-material/Refresh';
import SwapHoriz from '@mui/icons-material/SwapHoriz';
import WorkOutline from '@mui/icons-material/WorkOutline';
import classData from '../../viewer/common/classData.json';
import raceData from '../../viewer/common/raceData.json';
import { cleanNameplateName } from '../../viewer/helpers/spawnNameplate';
import { EntitySearch } from './entity-search';
import { useItemTooltip } from './item-tooltip';
import {
  clampWindowPos,
  colorIntToHex,
  computeFloatingBagPosition,
  computeFloatingInspectorPosition,
  CURSOR_SLOT_ID,
  deityName,
  describeSlot,
  EQ_EQUIP_SLOTS,
  formatCoin,
  GENERAL_SLOT_BEGIN,
  generalSlotsForCharacter,
  hexToColorInt,
  indexPlayerInventory,
  initialItemCharges,
  isBagItem,
  isPossessionSlotEnabled,
  itemFitsBag,
  itemFitsEquipmentSlot,
  itemSizeName,
  LIVE_ACTION_EDIT_INVENTORY,
  mapLiveInventoryError,
  MAX_LIVE_ITEM_ID,
  PAPERDOLL_GRID,
  parseLiveItemId,
  liveItemCharges,
} from './live-inventory-helpers';
import './live-inventory.scss';

const COIN_FIELDS = [
  { key: 'platinum', label: 'PP', title: 'Platinum', icon: 'item-644-sm' },
  { key: 'gold',     label: 'GP', title: 'Gold',     icon: 'item-645-sm' },
  { key: 'silver',   label: 'SP', title: 'Silver',   icon: 'item-646-sm' },
  { key: 'copper',   label: 'CP', title: 'Copper',   icon: 'item-647-sm' },
];

const RACE_NAMES = new Map(raceData.map(r => [Number(r.id), r.name]));
const EMPTY_PLACEMENT = { pickedItem: null, manualItemId: '', charges: 1, attuned: false };

// Crisp minimal silhouettes for empty EQ paperdoll slots so the window looks
// unmistakably EverQuest without depending on external GIF packs.
function SlotGlyph({ kind }) {
  switch (kind) {
    case 'head':
      return <svg viewBox="0 0 24 24"><path d="M5 14a7 7 0 0 1 14 0v3H5v-3Zm2 3h10v2H7v-2Z" /></svg>;
    case 'face':
      return <svg viewBox="0 0 24 24"><path d="M6 7h12v7a6 6 0 0 1-12 0V7Zm3 4h2v2H9v-2Zm4 0h2v2h-2v-2Z" /></svg>;
    case 'ear':
      return <svg viewBox="0 0 24 24"><path d="M12 5a5 5 0 0 1 5 5c0 3-2 4-2 6a3 3 0 1 1-6 0h2a1 1 0 1 0 2 0c0-2 2-3.5 2-6a3 3 0 0 0-6 0H7a5 5 0 0 1 5-5Z" /></svg>;
    case 'neck':
      return <svg viewBox="0 0 24 24"><path d="M6 6a6 6 0 0 0 12 0h2a8 8 0 0 1-7 7.93V16l2 2-3 3-3-3 2-2v-2.07A8 8 0 0 1 4 6h2Z" /></svg>;
    case 'shoulders':
      return <svg viewBox="0 0 24 24"><path d="M4 13c0-4 3-7 8-7s8 3 8 7v3H4v-3Z" /></svg>;
    case 'arms':
      return <svg viewBox="0 0 24 24"><path d="M7 5h10v4l-2 10H9L7 9V5Z" /></svg>;
    case 'back':
      return <svg viewBox="0 0 24 24"><path d="M7 4h10l3 16H4L7 4Z" /></svg>;
    case 'chest':
      return <svg viewBox="0 0 24 24"><path d="M7 4h10l3 4-2 3-2-1v10H8V10l-2 1-2-3 3-4Z" /></svg>;
    case 'wrist':
      return <svg viewBox="0 0 24 24"><path d="M6 8h12v8H6V8Zm2 2v4h8v-4H8Z" /></svg>;
    case 'waist':
      return <svg viewBox="0 0 24 24"><path d="M3 9h18v6H3V9Zm7 1v4h4v-4h-4Z" /></svg>;
    case 'hands':
      return <svg viewBox="0 0 24 24"><path d="M7 11V6h2v4h1V5h2v5h1V6h2v5h1V8h2v7a5 5 0 0 1-5 5h-2a4 4 0 0 1-4-4v-5Z" /></svg>;
    case 'legs':
      return <svg viewBox="0 0 24 24"><path d="M7 4h10v16h-4v-8h-2v8H7V4Z" /></svg>;
    case 'feet':
      return <svg viewBox="0 0 24 24"><path d="M8 5h5v9l5 2v3H6v-5l2-1V5Z" /></svg>;
    case 'ring':
      return <svg viewBox="0 0 24 24"><path d="M12 4 15 7l-1.5 1.5a6 6 0 1 1-3 0L9 7l3-3Zm0 7a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z" /></svg>;
    case 'primary':
      return <svg viewBox="0 0 24 24"><path d="M18 4h2v2l-9 9 2 2-1.5 1.5-2-2L7 19l-2-2 2.5-2.5-2-2L7 11l2 2 9-9Z" /></svg>;
    case 'secondary':
      return <svg viewBox="0 0 24 24"><path d="M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z" /></svg>;
    case 'range':
      return <svg viewBox="0 0 24 24"><path d="M6 18 18 6m-7-1c4 1 7 4 8 8m-9 6c-3-1-5-3-6-6" fill="none" stroke="currentColor" strokeWidth="2" /></svg>;
    case 'ammo':
      return <svg viewBox="0 0 24 24"><path d="M6 18 17 7m-4-1h5v5M5 15l4 4" fill="none" stroke="currentColor" strokeWidth="2" /></svg>;
    case 'charm':
      return <svg viewBox="0 0 24 24"><path d="m12 3 2.8 5.7L21 9.6l-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9L12 3Z" /></svg>;
    case 'power':
      return <svg viewBox="0 0 24 24"><path d="M13 2 5 13h6l-1 9 9-12h-6l0-8Z" /></svg>;
    case 'cursor':
      return <svg viewBox="0 0 24 24"><path d="M6 4l12 7-5.5 1.5L11 18 6 4Z" /></svg>;
    case 'bag':
    default:
      return <svg viewBox="0 0 24 24"><path d="M9 4h6l1 3h3v13H5V7h3l1-3Zm1 3h4l-.5-1.5h-3L10 7Z" /></svg>;
  }
}

function EqSlotTile({
  slotId,
  label,
  shortLabel,
  glyph,
  item,
  bagFill,
  bagOpen,
  selected,
  dropState, // '' | 'valid' | 'invalid'
  disabled,
  draggable,
  onClick,
  onContextMenu,
  onDoubleClick,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  style,
}) {
  const tooltip = useItemTooltip();
  const augCount = (item?.augments ?? []).filter(Boolean).length;
  const tipProps = item
    ? tooltip({ id: item.item_id, name: item.name, icon: item.icon })
    : {};

  const itemIsBag = isBagItem(item);
  return (
    <button
      type="button"
      className={[
        'eq-inv-slot',
        item ? 'is-filled' : 'is-empty',
        itemIsBag ? 'is-bag' : '',
        itemIsBag && bagOpen ? 'is-bag-open' : '',
        selected ? 'is-selected' : '',
        dropState === 'valid' ? 'is-drop-valid' : '',
        dropState === 'invalid' ? 'is-drop-invalid' : '',
      ].filter(Boolean).join(' ')}
      style={style}
      disabled={disabled}
      draggable={Boolean(!disabled && draggable && item)}
      aria-label={item ? `${label}: ${item.name}` : `${label}: Empty`}
      title={item ? `${label} · ${item.name} (#${item.item_id})` : `${label} (Slot ${slotId})`}
      data-slot-id={slotId}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onDoubleClick={onDoubleClick}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDrop={onDrop}
      {...tipProps}
    >
      {item ? (
        <>
          <span className="eq-slot-art" aria-hidden="true">
            {item.icon ? <span className={`item-${item.icon}`} /> : <Inventory2Outlined />}
          </span>
          {itemIsBag && bagFill && (
            <span className="eq-slot-bag-count">{bagFill}</span>
          )}
          {!itemIsBag && (item.charges > 1 || (item.stackable && item.charges > 0)) && (
            <span className="eq-slot-qty">{item.charges}</span>
          )}
          {augCount > 0 && (
            <span className="eq-slot-augs" title={`${augCount} augment${augCount === 1 ? '' : 's'}`}>
              {Array.from({ length: Math.min(augCount, 6) }).map((_, i) => <i key={i} />)}
            </span>
          )}
          {item.attuned && <span className="eq-slot-attuned" title="Attuned (No-Drop)" />}
        </>
      ) : glyph || shortLabel ? (
        <span className="eq-slot-empty-hint" aria-hidden="true">
          {glyph && <SlotGlyph kind={glyph} />}
          {shortLabel && <small>{shortLabel}</small>}
        </span>
      ) : null}
    </button>
  );
}

function EqCrestBackdrop() {
  // Classic EverQuest-inspired sword & kite shield heraldic centerpiece
  // inside the sunken IW_CharacterView frame between equipment columns.
  return (
    <svg className="eq-charview-emblem" viewBox="0 0 96 164" aria-hidden="true">
      <defs>
        <linearGradient id="eqShieldMetal" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#6a5837" />
          <stop offset="45%" stopColor="#3c4334" />
          <stop offset="100%" stopColor="#1e2420" />
        </linearGradient>
        <linearGradient id="eqBlade" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#77849c" />
          <stop offset="48%" stopColor="#d4deee" />
          <stop offset="52%" stopColor="#8b9ab5" />
          <stop offset="100%" stopColor="#4c586e" />
        </linearGradient>
        <linearGradient id="eqHilt" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#7c5e2c" />
          <stop offset="50%" stopColor="#d9b465" />
          <stop offset="100%" stopColor="#6b4f21" />
        </linearGradient>
      </defs>
      <path
        d="M17 44 L48 34 L79 44 L74 88 C71 107 58 122 48 129 C38 122 25 107 22 88 Z"
        fill="url(#eqShieldMetal)"
        stroke="#8d784c"
        strokeWidth="2"
      />
      <path
        d="M23 48 L48 40 L73 48 L69 85 C66 101 56 113 48 120 C40 113 30 101 27 85 Z"
        fill="none"
        stroke="rgba(220, 195, 134, 0.25)"
        strokeWidth="1"
      />
      <circle cx="48" cy="14" r="4.5" fill="url(#eqHilt)" stroke="#4c3818" strokeWidth="1" />
      <rect x="45.2" y="18" width="5.6" height="19" rx="1.5" fill="#2a241b" stroke="#6f5a33" strokeWidth="1" />
      <path d="M31 37 L65 37 L61 42 L35 42 Z" fill="url(#eqHilt)" stroke="#4c3818" strokeWidth="1" />
      <path d="M43.5 42 L52.5 42 L51 136 L48 148 L45 136 Z" fill="url(#eqBlade)" stroke="#232a36" strokeWidth="0.9" />
      <line x1="48" y1="43" x2="48" y2="140" stroke="rgba(255,255,255,0.45)" strokeWidth="0.8" />
    </svg>
  );
}

function EqVitalGauge({ value, max, tone, title }) {
  const cur = Number(value || 0);
  const cap = Number(max || 0);
  const pct = cap > 0 ? Math.max(0, Math.min(100, (cur / cap) * 100)) : 0;
  return (
    <div
      className={`eq-classic-gauge eq-classic-gauge--${tone}`}
      title={`${title}: ${cur.toLocaleString()} / ${cap.toLocaleString()}`}
    >
      <div className="eq-classic-gauge-fill" style={{ width: `${pct}%` }} />
      <div className="eq-classic-gauge-ticks" aria-hidden="true" />
    </div>
  );
}

export function LivePlayerInventory({ actor, api, zone, manage, renewing, revoke, onClose, feedback, top = 64 }) {
  const tooltip = useItemTooltip();
  const [data, setData] = useState(null);
  const [requestType, setRequestType] = useState('inspect');
  const activeRequest = useRef(null);
  const loading = requestType === 'inspect';
  const saving = requestType === 'edit';
  const pending = loading || saving || renewing || Boolean(feedback?.pending);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState('inventory'); // 'inventory' | 'stats'
  const [openBags, setOpenBags] = useState([]); // array of parent general slot_ids (23..32 or 33)
  const [selectedSlot, setSelectedSlot] = useState(null); // { slotId, parentBag, bagIndex }
  const [movingFrom, setMovingFrom] = useState(null); // { slotId, item, parentSlot }
  const [editingCoin, setEditingCoin] = useState(false);
  const [coinDraft, setCoinDraft] = useState({ platinum: 0, gold: 0, silver: 0, copper: 0 });
  const [confirmRemoveBag, setConfirmRemoveBag] = useState(false);

  const topRef = useRef(top);
  topRef.current = top;

  // Independent floating window positions & focus stack (true in-game EQ windows)
  const getViewport = () => ({
    top: topRef.current,
    width: typeof window !== 'undefined' ? window.innerWidth : 1440,
    height: typeof window !== 'undefined' ? window.innerHeight : 900,
  });
  const [invPos, setInvPos] = useState(() => {
    const vp = getViewport();
    return clampWindowPos(vp.width - 478, top, 464, 510, vp);
  });
  const [bagPositions, setBagPositions] = useState({});
  const [inspectorPos, setInspectorPos] = useState(null);
  const [zOrder, setZOrder] = useState(['inv']);
  const dragCleanupRef = useRef(null);

  const bringToFront = useCallback((winKey) => {
    setZOrder(prev => {
      if (prev[prev.length - 1] === winKey) return prev;
      return [...prev.filter(k => k !== winKey), winKey];
    });
  }, []);

  const zIndexFor = (winKey) => {
    const idx = zOrder.indexOf(winKey);
    return 100007 + (idx >= 0 ? idx + 1 : 0);
  };

  useEffect(() => () => {
    dragCleanupRef.current?.();
  }, []);

  const startWindowDrag = useCallback((e, winKey, originPos, approxW, approxH, setPos) => {
    if (e.button !== 0 || e.target.closest('button, input, select, textarea, a')) return;
    e.preventDefault();
    bringToFront(winKey);
    dragCleanupRef.current?.();
    const startX = e.clientX;
    const startY = e.clientY;
    const baseX = originPos.x;
    const baseY = originPos.y;
    const onMove = (ev) => {
      const next = clampWindowPos(baseX + (ev.clientX - startX), baseY + (ev.clientY - startY), approxW, approxH, getViewport());
      setPos(next);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      dragCleanupRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    dragCleanupRef.current = onUp;
  }, [bringToFront]);

  // Keep placement independent so Cancel restores even unsaved edits to the current item.
  const [placement, setPlacement] = useState(null);
  const placementDraft = placement ?? EMPTY_PLACEMENT;
  const { pickedItem, manualItemId } = placementDraft;
  const [charges, setCharges] = useState(1);
  const [attuned, setAttuned] = useState(false);
  const [color, setColor] = useState(0);
  const [augments, setAugments] = useState([0, 0, 0, 0, 0, 0]);
  const [showAugs, setShowAugs] = useState(false);
  const revokeRef = useRef(revoke);
  const feedbackRef = useRef(feedback);
  // Renewals and notices replace these without changing the inspection target.
  useLayoutEffect(() => {
    revokeRef.current = revoke;
    feedbackRef.current = feedback;
  }, [feedback, revoke]);
  const zoneParams = useMemo(
    () => ({ zone: zone.zone, version: zone.version, instance: zone.instance }),
    [zone.zone, zone.version, zone.instance]
  );

  const actorName = cleanNameplateName(actor.name) || actor.name;
  const editable = Boolean(manage && (actor.actions & LIVE_ACTION_EDIT_INVENTORY) &&
    data?.editable && !data?.busy && !data?.staff);

  useLayoutEffect(() => {
    if (editable) return;
    setEditingCoin(false);
    setCoinDraft(formatCoin(data?.coin));
    setMovingFrom(null);
  }, [editable, data?.coin]);

  const { slotMap, bagMaps } = useMemo(() => indexPlayerInventory(data), [data]);
  const generalSlots = useMemo(() => generalSlotsForCharacter(data?.character), [data?.character]);

  const equippedBagSlotIds = useMemo(() => {
    const ids = [];
    for (const g of generalSlots) {
      const it = slotMap.get(g.id);
      if (isBagItem(it) && it.bag_slot_base != null) ids.push(g.id);
    }
    const cursor = slotMap.get(CURSOR_SLOT_ID);
    if (isBagItem(cursor) && cursor.bag_slot_base != null) ids.push(CURSOR_SLOT_ID);
    return ids;
  }, [generalSlots, slotMap]);

  // Both endpoints return the updated inventory. Only one request can own the snapshot.
  const requestInventory = useCallback(async function request(edit = null, afterStale = false, onOk = null, successText = '') {
    if (activeRequest.current) return;
    const current = { revoke: revokeRef.current };
    activeRequest.current = current;
    const isEdit = Boolean(edit);
    const pendingLabel = isEdit ? (successText || 'Updating player inventory…') : null;
    setRequestType(isEdit ? 'edit' : 'inspect');
    if (isEdit) {
      feedbackRef.current?.setPending?.(pendingLabel);
    }
    setError('');
    if (!isEdit) {
      setMovingFrom(null);
      setConfirmRemoveBag(false);
    }
    const identity = { id: actor.id, kind: actor.kind, token: actor.token, name: actor.name };
    let result;
    let rejection;
    try {
      const response = isEdit
        ? await api.v1().post('eqemuserver/live-inventory', { ...identity, ...edit }, { params: zoneParams, timeout: 10000 })
        : await api.v1().get('eqemuserver/live-inspect', { params: { ...zoneParams, ...identity }, timeout: 10000 });
      result = response.data;
    } catch (err) {
      rejection = err.response;
    } finally {
      if (isEdit) {
        feedbackRef.current?.setPending?.(prev => (prev === pendingLabel ? null : prev));
      }
    }
    const stillActive = activeRequest.current === current;
    if (stillActive) {
      activeRequest.current = null;
    }
    const status = rejection?.status === 409 ? 'stale' : result?.status;
    if (isEdit && status === 'stale') {
      // Keep edits locked until the fresh inspection finishes. Never replay the edit.
      if (stillActive) {
        await request(null, true);
      } else {
        feedbackRef.current?.notify?.({ text: `${mapLiveInventoryError('stale')} · ${actorName}`, error: true });
      }
      return status;
    }
    if (status === 'ok') {
      if (isEdit && successText) {
        feedbackRef.current?.notify?.({ text: `${successText} · ${actorName}`, error: false });
      }
      if (stillActive) {
        setData(result);
        setCoinDraft(formatCoin(result.coin));
        onOk?.(result);
        if (afterStale) setError(mapLiveInventoryError('stale'));
        setRequestType(null);
      }
      return status;
    }
    const denied = status === 'disabled' || status === 'denied' || rejection?.status === 401 || rejection?.status === 403;
    if (denied) current.revoke?.();
    const message = !isEdit && status === 'stale'
      ? 'The target changed. Refresh the inventory to try again.'
      : mapLiveInventoryError(status, rejection);
    if (stillActive) {
      // Only the issuing grant can revoke access. A known-stale snapshot still needs a successful refresh.
      if (!isEdit && (afterStale || !denied)) {
        setData(previous => previous && { ...previous, editable: false });
      }
      setError(message);
      setRequestType(null);
    } else if (isEdit) {
      feedbackRef.current?.notify?.({ text: `${message} · ${actorName}`, error: true });
    }
    return status;
  }, [actor.id, actor.kind, actor.name, actor.token, actorName, api, zoneParams]);

  useLayoutEffect(() => {
    requestInventory();
    return () => { activeRequest.current = null; };
  }, [requestInventory]);

  useLayoutEffect(() => {
    const onResize = () => {
      const vp = getViewport();
      setInvPos(prev => clampWindowPos(prev.x, prev.y, 464, 510, vp));
      setBagPositions(prev => {
        const next = {};
        for (const [k, pos] of Object.entries(prev)) {
          next[k] = clampWindowPos(pos.x, pos.y, 154, 336, vp);
        }
        return next;
      });
      setInspectorPos(prev => (prev ? clampWindowPos(prev.x, prev.y, 278, 420, vp) : null));
    };
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [top]);

  // A bag can change size, move or disappear while its child slot is selected.
  useLayoutEffect(() => {
    if (!data) return;
    setMovingFrom(null);
    setSelectedSlot(previous => {
      if (!previous) return null;
      const { slotId, parentBag, bagIndex } = previous;
      if (!parentBag) {
        if (slotId >= GENERAL_SLOT_BEGIN && slotId < CURSOR_SLOT_ID) {
          return generalSlots.some(slot => slot.id === slotId) ? previous : null;
        }
        return isPossessionSlotEnabled(data.character?.possessions_mask, slotId) ? previous : null;
      }
      const bag = slotMap.get(parentBag.slot_id);
      if (!isBagItem(bag) || bag.item_id !== parentBag.item_id || bag.bag_slot_base == null ||
          bagIndex >= bag.bag_slots || bag.bag_slot_base + bagIndex !== slotId) return null;
      return { ...previous, parentBag: bag };
    });
    setOpenBags(prev => prev.filter(id => {
      const it = slotMap.get(id);
      return isBagItem(it) && it.bag_slot_base != null;
    }));
  }, [data, generalSlots, slotMap]);

  // Reconcile the draft before the refreshed form can accept another submission.
  const selectedItem = selectedSlot ? slotMap.get(selectedSlot.slotId) ?? null : null;
  const wornSlot = selectedSlot?.slotId >= 0 && selectedSlot.slotId <= 22;
  const boundOnEquip = wornSlot && !!selectedItem?.attuneable;
  const bindsOnPlacement = wornSlot && !!pickedItem?.attuneable;
  const slotEditable = editable && selectedSlot?.parentBag?.slot_id !== CURSOR_SLOT_ID &&
    (selectedSlot?.slotId !== CURSOR_SLOT_ID || (!data?.cursor_locked && !isBagItem(selectedItem)));
  const replacing = Boolean(selectedItem && placement);
  useLayoutEffect(() => {
    setPlacement(null);
    setConfirmRemoveBag(false);
    setCharges(selectedItem?.charges ?? 1);
    setAttuned(Boolean(selectedItem?.attuned));
    setColor(Number(selectedItem?.color || 0));
    const augs = Array.from({ length: 6 }, (_, i) => Number(selectedItem?.augments?.[i] || 0));
    setAugments(augs);
    setShowAugs(augs.some(Boolean));
  }, [editable, selectedSlot?.slotId, selectedItem, data]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return;
      if (document.querySelector('[role="listbox"], .sage-zone-confirm')) return;
      e.preventDefault();
      if (saving) return;
      if (movingFrom) setMovingFrom(null);
      else if (editingCoin) setEditingCoin(false);
      else if (selectedSlot) setSelectedSlot(null);
      else if (openBags.length > 0) setOpenBags(prev => prev.slice(0, -1));
      else onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editingCoin, movingFrom, onClose, openBags.length, saving, selectedSlot]);

  const sendEdit = async (body, successText, onOk = null) => {
    if (pending || !editable || !(actor.actions & LIVE_ACTION_EDIT_INVENTORY) || document.hidden) return false;
    if (api.isCurrent?.() === false) {
      setError(mapLiveInventoryError('denied'));
      return false;
    }
    const status = await requestInventory(body, false, onOk, successText);
    return status === 'ok';
  };

  const canDropInto = useCallback((source, targetSlotId, targetParentBag = null) => {
    if (pending || !editable || !source || source.slotId === targetSlotId) return false;
    if (source.slotId === CURSOR_SLOT_ID || targetSlotId === CURSOR_SLOT_ID) return false;
    if (source.parentSlot === CURSOR_SLOT_ID || targetParentBag?.slot_id === CURSOR_SLOT_ID) return false;
    if (targetParentBag?.slot_id === source.slotId || source.parentSlot === targetSlotId) return false;

    const srcItem = source.item;
    const dstItem = slotMap.get(targetSlotId) ?? null;

    if (targetSlotId >= 0 && targetSlotId <= 22) {
      if (isBagItem(srcItem) || !itemFitsEquipmentSlot(srcItem.item_slots, targetSlotId)) return false;
    } else if (targetParentBag) {
      if (!itemFitsBag(srcItem, targetParentBag)) return false;
    }

    if (dstItem) {
      if (source.slotId >= 0 && source.slotId <= 22) {
        if (isBagItem(dstItem) || !itemFitsEquipmentSlot(dstItem.item_slots, source.slotId)) return false;
      } else if (source.parentSlot != null) {
        const srcBag = slotMap.get(source.parentSlot);
        if (!itemFitsBag(dstItem, srcBag)) return false;
      }
    }
    return true;
  }, [editable, pending, slotMap]);

  const performMove = async (source, targetSlotId, targetParentBag = null) => {
    if (!canDropInto(source, targetSlotId, targetParentBag)) {
      setError('Cannot place that item into that slot.');
      return;
    }
    const dstItem = slotMap.get(targetSlotId) ?? null;
    const srcIsBag = isBagItem(source.item);
    const dstIsBag = isBagItem(dstItem);
    const ok = await sendEdit({
      op: 'move_item',
      from_slot: source.slotId,
      to_slot: targetSlotId,
      expected_from_item_id: source.item.item_id,
      expected_to_item_id: dstItem ? dstItem.item_id : 0,
    }, dstItem ? `Swapped ${source.item.name} and ${dstItem.name}` : `Moved ${source.item.name}`, () => {
      // Queue bag-window reattachment in the same React batch as setData(result),
      // before the layout effect prunes openBags against the new slotMap.
      if (srcIsBag || dstIsBag) {
        setOpenBags(prev => {
          const srcWasOpen = prev.includes(source.slotId);
          const dstWasOpen = prev.includes(targetSlotId);
          if (!srcWasOpen && !dstWasOpen) return prev;
          return prev.map(id => {
            if (id === source.slotId && srcIsBag) return targetSlotId;
            if (id === targetSlotId && dstIsBag) return source.slotId;
            return id;
          });
        });
        setBagPositions(prev => {
          const srcPos = prev[source.slotId];
          const dstPos = prev[targetSlotId];
          if (!srcPos && !dstPos) return prev;
          const next = { ...prev };
          delete next[source.slotId];
          delete next[targetSlotId];
          if (srcPos && srcIsBag) next[targetSlotId] = srcPos;
          if (dstPos && dstIsBag) next[source.slotId] = dstPos;
          return next;
        });
      }
      setSelectedSlot({
        slotId: targetSlotId,
        parentBag: targetParentBag,
        bagIndex: targetParentBag ? (targetSlotId - targetParentBag.bag_slot_base) : null,
      });
    });
    setMovingFrom(null);
    void ok;
  };

  const toggleBagWindow = useCallback((slotId) => {
    if (openBags.includes(slotId)) {
      setOpenBags(prev => prev.filter(id => id !== slotId));
      return;
    }
    const orderIdx = openBags.length;
    setBagPositions(posMap => {
      if (posMap[slotId]) return posMap;
      return { ...posMap, [slotId]: computeFloatingBagPosition(orderIdx, invPos, getViewport()) };
    });
    setOpenBags(prev => (prev.includes(slotId) ? prev : [...prev, slotId]));
    bringToFront(`bag-${slotId}`);
  }, [bringToFront, invPos, openBags, top]);

  const handleSlotClick = (slotId, parentBag = null, bagIndex = null, options = {}) => {
    if (pending) return;
    setError('');
    if (movingFrom) {
      if (movingFrom.slotId === slotId) {
        setMovingFrom(null);
        return;
      }
      performMove(movingFrom, slotId, parentBag);
      return;
    }
    const item = slotMap.get(slotId) ?? null;
    // Clicking a bag in a General slot toggles its floating EQ Container Popup
    // open/closed (Shift+click or bag icon click opens the bag container editor).
    if (!options.forceSelect && !parentBag && isBagItem(item) && item.bag_slot_base != null) {
      toggleBagWindow(slotId);
      return;
    }
    setSelectedSlot({ slotId, parentBag, bagIndex });
    bringToFront('insp');
  };

  const toggleAllBags = () => {
    if (openBags.length >= equippedBagSlotIds.length && equippedBagSlotIds.length > 0) {
      setOpenBags([]);
    } else {
      const vp = getViewport();
      setBagPositions(posMap => {
        const next = { ...posMap };
        equippedBagSlotIds.forEach((slotId, idx) => {
          if (!next[slotId]) {
            next[slotId] = computeFloatingBagPosition(idx, invPos, vp);
          }
        });
        return next;
      });
      setOpenBags(equippedBagSlotIds);
      equippedBagSlotIds.forEach(slotId => bringToFront(`bag-${slotId}`));
    }
  };

  const handleSaveCoin = async (e) => {
    e.preventDefault();
    const ok = await sendEdit({
      op: 'set_coin',
      platinum: Math.max(0, Math.min(2000000000, Math.trunc(Number(coinDraft.platinum) || 0))),
      gold:     Math.max(0, Math.min(2000000000, Math.trunc(Number(coinDraft.gold) || 0))),
      silver:   Math.max(0, Math.min(2000000000, Math.trunc(Number(coinDraft.silver) || 0))),
      copper:   Math.max(0, Math.min(2000000000, Math.trunc(Number(coinDraft.copper) || 0))),
    }, 'Updated player coin');
    if (ok) setEditingCoin(false);
  };

  const handlePlaceItem = async (e) => {
    e.preventDefault();
    if (!canPlaceItem) return;
    await sendEdit({
      op: 'set_item',
      slot_id: selectedSlot.slotId,
      expected_item_id: selectedItem ? selectedItem.item_id : 0,
      item_id: itemId,
      charges: quantity.value,
      attuned: bindsOnPlacement || placementDraft.attuned,
    }, `${selectedItem ? 'Replaced with' : 'Placed'} ${pickedItem?.name || `Item #${itemId}`}`);
  };

  const handleUpdateItem = async (e) => {
    e.preventDefault();
    if (!canUpdateItem) return;
    await sendEdit({
      op: 'update_item',
      slot_id: selectedSlot.slotId,
      expected_item_id: selectedItem.item_id,
      charges: quantity.value,
      attuned: boundOnEquip || Boolean(attuned),
      color: Number(color) >>> 0,
      augments: augments.map(v => Math.max(0, Math.trunc(Number(v) || 0))),
    }, `Updated ${selectedItem.name}`);
  };

  const handleRemoveItem = async (forceEmpty = false) => {
    if (pending || !slotEditable || !selectedSlot || !selectedItem) return;
    const contents = isBagItem(selectedItem) ? (bagMaps.get(selectedSlot.slotId)?.size ?? 0) : 0;
    if (contents > 0 && !forceEmpty) {
      setConfirmRemoveBag(true);
      return;
    }
    const ok = await sendEdit({
      op: 'remove_item',
      slot_id: selectedSlot.slotId,
      expected_item_id: selectedItem.item_id,
      force_empty: forceEmpty,
    }, `Removed ${selectedItem.name}`);
    if (ok) {
      setConfirmRemoveBag(false);
    }
  };

  const ch = data?.character;
  const coin = formatCoin(data?.coin);
  const className = ch ? (classData[String(ch.class_id)] || `Class ${ch.class_id}`) : '';
  const raceName = ch ? (RACE_NAMES.get(Number(ch.race_id)) || `Race ${ch.race_id}`) : '';
  const charDeity = ch ? deityName(ch.deity) : '';
  const currentWeightStones = ch ? Math.round((ch.weight || 0) / 10) : 0;
  const maxWeightStones = ch ? Number(ch.str || 0) : 0;
  const isEncumbered = maxWeightStones > 0 && currentWeightStones > maxWeightStones;

  // Live pre-flight compatibility hint when placing/replacing an item in a slot.
  const placeWarning = useMemo(() => {
    if (!selectedSlot || !pickedItem) return '';
    if (wornSlot) {
      if (isBagItem(pickedItem)) {
        return 'Containers cannot be equipped in armor/weapon slots.';
      }
      if (!itemFitsEquipmentSlot(pickedItem.slots, selectedSlot.slotId)) {
        return `This item cannot be worn in ${EQ_EQUIP_SLOTS[selectedSlot.slotId]?.name}.`;
      }
    } else if (selectedSlot.parentBag) {
      if (!itemFitsBag(pickedItem, selectedSlot.parentBag)) {
        return isBagItem(pickedItem)
          ? 'Bags cannot be placed inside another bag.'
          : `Item size (${itemSizeName(pickedItem.size)}) exceeds bag capacity (${itemSizeName(selectedSlot.parentBag.bag_size)}).`;
      }
    }
    return '';
  }, [pickedItem, selectedSlot]);

  const activeBagContentsCount = selectedSlot && isBagItem(selectedItem)
    ? (bagMaps.get(selectedSlot.slotId)?.size ?? 0)
    : 0;

  const placing = !selectedItem || replacing;
  const itemId = parseLiveItemId(manualItemId);
  const quantity = placing
    ? liveItemCharges(placementDraft.charges, pickedItem)
    : liveItemCharges(charges, selectedItem, selectedItem.charges);
  const canSubmitItem = !!selectedSlot && slotEditable && !pending && quantity.value !== null;
  const canPlaceItem = canSubmitItem && placing && itemId !== null && !placeWarning;
  const canUpdateItem = canSubmitItem && !placing && !confirmRemoveBag;

  const resolvedInspectorPos = inspectorPos ?? computeFloatingInspectorPosition(openBags.length, invPos, getViewport());

  return (
    <>
    <section
      aria-label="Live player equipment and bags"
      className="sage-live-paperdoll eq-classic-window"
      data-testid="live-player-inventory-window"
      style={{ left: invPos.x, top: invPos.y, zIndex: zIndexFor('inv') }}
      onPointerDown={() => bringToFront('inv')}
    >
      {/* Classic EverQuest Slim Metallic Draggable Titlebar */}
      <header
        className="eq-win-titlebar is-draggable"
        onPointerDown={(e) => startWindowDrag(e, 'inv', invPos, 464, 510, setInvPos)}
      >
        <div className="eq-win-titlebar-left">
          {!loading && data && (
            <span className={`eq-win-mode-tag ${editable ? 'is-live' : 'is-ro'}`}>
              {data.staff ? 'Staff · RO' : data.busy ? 'Busy' : editable ? 'Live' : 'Read-only'}
            </span>
          )}
        </div>
        <span className="eq-win-titlebar-text">Inventory</span>
        <div className="eq-win-titlebar-controls">
          <button
            type="button"
            className="eq-win-ctrl-btn"
            aria-label="Refresh player inventory"
            title="Refresh from zone"
            disabled={pending}
            onClick={() => requestInventory()}
          >
            <Refresh />
          </button>
          <button
            type="button"
            className="eq-win-ctrl-btn"
            aria-label="Close player inventory"
            title="Close"
            disabled={saving}
            onClick={onClose}
          >
            <Close />
          </button>
        </div>
      </header>

      {movingFrom && !movingFrom.drag && (
        <div className="live-move-banner" role="status">
          <span>
            <OpenWith /> Click a highlighted slot to move or swap <b>{movingFrom.item.name}</b>
          </span>
          <button type="button" onClick={() => setMovingFrom(null)}>Cancel</button>
        </div>
      )}

      {error && <div className="live-inv-error" role="alert">{error}</div>}

      {loading && !data ? (
        <div className="live-inv-loading" role="status">
          <span className="sage-wait" aria-hidden="true" /> Loading player equipment &amp; bags…
        </div>
      ) : data && (
        <div className="eq-paperdoll-workspace">
          {/* Primary Authentic EverQuest Inventory Window (EQUI_Inventory.xml) */}
          <div className="eq-inv-sheet">
            {/* Classic EQ Top Tabs Strip */}
            <div className="eq-tabs-bar" role="tablist" aria-label="Inventory tabs">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'inventory'}
                className={`eq-tab ${activeTab === 'inventory' ? 'is-active' : ''}`}
                onClick={() => setActiveTab('inventory')}
              >
                Inventory
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'stats'}
                className={`eq-tab ${activeTab === 'stats' ? 'is-active' : ''}`}
                onClick={() => setActiveTab('stats')}
              >
                Stats
              </button>
              <div className="eq-tab-spacer">
                <span>#{actor.id}</span>
              </div>
            </div>

            {activeTab === 'stats' ? (
              /* Authentic EverQuest IW_StatPage (EQUI_Inventory.xml) */
              <div className="eq-stats-page" data-testid="eq-stats-page">
                <div className="eq-stats-page-header">
                  <div>
                    <strong>{ch?.name || actorName}</strong>
                    <span>Lv. {ch?.level ?? 0} {raceName} {className}{charDeity ? ` · ${charDeity}` : ''}</span>
                  </div>
                  <span className={`eq-stat-ratio ${isEncumbered ? 'is-encumbered' : ''}`}>
                    Weight: <b>{currentWeightStones}</b><i>/</i><b>{maxWeightStones}</b>
                  </span>
                </div>

                <div className="eq-stats-page-scroll">
                  {/* Vitals & Combat */}
                  <div className="eq-stats-section-title">Combat &amp; Vitals</div>
                  <div className="eq-stats-two-col">
                    <div className="eq-stat-row">
                      <span>Hit Points</span>
                      <span className="eq-stat-ratio">
                        <b>{Number(ch?.hp || 0).toLocaleString()}</b><i>/</i><em className="eq-val-green">{Number(ch?.max_hp || 0).toLocaleString()}</em>
                      </span>
                    </div>
                    <div className="eq-stat-row">
                      <span>Armor Class</span>
                      <em className="eq-val-green">{Number(ch?.ac || 0).toLocaleString()}</em>
                    </div>
                    <div className="eq-stat-row">
                      <span>Mana</span>
                      <span className="eq-stat-ratio">
                        <b>{Number(ch?.mana || 0).toLocaleString()}</b><i>/</i><em className="eq-val-green">{Number(ch?.max_mana || 0).toLocaleString()}</em>
                      </span>
                    </div>
                    <div className="eq-stat-row">
                      <span>Attack</span>
                      <em className="eq-val-green">{Number(ch?.atk || 0).toLocaleString()}</em>
                    </div>
                    <div className="eq-stat-row">
                      <span>Endurance</span>
                      <span className="eq-stat-ratio">
                        <b>{Number(ch?.endurance || 0).toLocaleString()}</b><i>/</i><em className="eq-val-green">{Number(ch?.max_endurance || 0).toLocaleString()}</em>
                      </span>
                    </div>
                    <div className="eq-stat-row">
                      <span>Haste</span>
                      <em className="eq-val-green">{Number(ch?.haste || 0)}%</em>
                    </div>
                  </div>

                  <div className="eq-classic-divider" />

                  {/* Attributes & Resists Side-by-Side */}
                  <div className="eq-stats-split">
                    <div>
                      <div className="eq-stats-section-title">Stats</div>
                      {[
                        ['Strength',     ch?.str, ch?.max_str, ch?.heroic_str],
                        ['Stamina',      ch?.sta, ch?.max_sta, ch?.heroic_sta],
                        ['Intelligence', ch?.int, ch?.max_int, ch?.heroic_int],
                        ['Wisdom',       ch?.wis, ch?.max_wis, ch?.heroic_wis],
                        ['Agility',      ch?.agi, ch?.max_agi, ch?.heroic_agi],
                        ['Dexterity',    ch?.dex, ch?.max_dex, ch?.heroic_dex],
                        ['Charisma',     ch?.cha, ch?.max_cha, ch?.heroic_cha],
                      ].map(([label, val, cap, heroic]) => (
                        <div key={label} className="eq-stat-row">
                          <span>{label}</span>
                          <span className="eq-stat-val-group">
                            <em className="eq-val-green">{val ?? 0}</em>
                            {cap != null && <small className="eq-val-cap">/{cap}</small>}
                            {Number(heroic) > 0 && <small className="eq-val-heroic">+{heroic}</small>}
                          </span>
                        </div>
                      ))}
                    </div>

                    <div>
                      <div className="eq-stats-section-title">Resists</div>
                      {[
                        ['Magic',      ch?.mr,  ch?.max_mr,  ch?.heroic_mr],
                        ['Fire',       ch?.fr,  ch?.max_fr,  ch?.heroic_fr],
                        ['Cold',       ch?.cr,  ch?.max_cr,  ch?.heroic_cr],
                        ['Disease',    ch?.dr,  ch?.max_dr,  ch?.heroic_dr],
                        ['Poison',     ch?.pr,  ch?.max_pr,  ch?.heroic_pr],
                        ['Corruption', ch?.cor, ch?.max_cor, ch?.heroic_cor],
                      ].map(([label, val, cap, heroic]) => (
                        <div key={label} className="eq-stat-row">
                          <span>{label}</span>
                          <span className="eq-stat-val-group">
                            <em className="eq-val-green">{val ?? 0}</em>
                            {cap != null && <small className="eq-val-cap">/{cap}</small>}
                            {Number(heroic) > 0 && <small className="eq-val-heroic">+{heroic}</small>}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="eq-classic-divider" />

                  {/* Modifiers (Mod2 & Mod3) */}
                  <div className="eq-stats-section-title">Modifiers</div>
                  <div className="eq-stats-two-col">
                    {[
                      ['Health Regen',    ch?.mods?.hp_regen,       ch?.mods?.hp_regen_cap,  ''],
                      ['Mana Regen',      ch?.mods?.mana_regen,     ch?.mods?.mana_regen_cap,''],
                      ['Endurance Regen', ch?.mods?.end_regen,      ch?.mods?.end_regen_cap, ''],
                      ['Combat Effects',  ch?.mods?.combat_effects, null,                    ''],
                      ['Shielding',       ch?.mods?.shielding,      null,                    '%'],
                      ['Spell Shield',    ch?.mods?.spell_shield,   null,                    '%'],
                      ['DoT Shielding',   ch?.mods?.dot_shield,     null,                    '%'],
                      ['Damage Shield',   ch?.mods?.ds,             null,                    ''],
                      ['DS Mitigation',   ch?.mods?.ds_mitigation,  null,                    ''],
                      ['Avoidance',       ch?.mods?.avoidance,      null,                    ''],
                      ['Accuracy',        ch?.mods?.accuracy,       null,                    ''],
                      ['Stun Resist',     ch?.mods?.stun_resist,    null,                    '%'],
                      ['Strikethrough',   ch?.mods?.strikethrough,  null,                    '%'],
                      ['Heal Amount',     ch?.mods?.heal_amt,       null,                    ''],
                      ['Spell Damage',    ch?.mods?.spell_dmg,      null,                    ''],
                      ['Clairvoyance',    ch?.mods?.clairvoyance,   null,                    ''],
                    ].map(([label, val, cap, suffix]) => (
                      <div key={label} className="eq-stat-row">
                        <span>{label}</span>
                        <span className="eq-stat-val-group">
                          <em className="eq-val-green">{Number(val || 0)}{suffix}</em>
                          {cap != null && <small className="eq-val-cap">/{cap}</small>}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="eq-stats-page-footer">
                  <button type="button" className="eq-btn" disabled={saving} onClick={onClose}>Done</button>
                </div>
              </div>
            ) : (
            /* Authentic 3-Column EQUI_Inventory.xml Layout */
            <div className="eq-inv-columns">
              {/* LEFT COLUMN: Classic EverQuest Character Stats & Resists */}
              <div className="eq-stats-sidebar">
                <div className="eq-stats-identity">
                  <div className="eq-stats-name">{ch?.name || actorName}</div>
                  <div className="eq-stats-level">
                    <span>{ch?.level ?? 0}</span>
                    <span>{className || 'Adventurer'}</span>
                  </div>
                  <div className="eq-stats-deity">{charDeity || raceName}</div>
                </div>

                <div className="eq-stats-vitals">
                  <div className="eq-stat-line">
                    <span className="eq-stat-lbl">HP</span>
                    <span className="eq-stat-ratio">
                      <b>{Number(ch?.hp || 0).toLocaleString()}</b>
                      <i>/</i>
                      <em className="eq-val-green">{Number(ch?.max_hp || 0).toLocaleString()}</em>
                    </span>
                  </div>
                  <div className="eq-stat-line">
                    <span className="eq-stat-lbl">MP</span>
                    <span className="eq-stat-ratio">
                      <b>{Number(ch?.mana || 0).toLocaleString()}</b>
                      <i>/</i>
                      <em className="eq-val-green">{Number(ch?.max_mana || 0).toLocaleString()}</em>
                    </span>
                  </div>
                  <div className="eq-stat-line">
                    <span className="eq-stat-lbl">EN</span>
                    <span className="eq-stat-ratio">
                      <b>{Number(ch?.endurance || 0).toLocaleString()}</b>
                      <i>/</i>
                      <em className="eq-val-green">{Number(ch?.max_endurance || 0).toLocaleString()}</em>
                    </span>
                  </div>
                  <div className="eq-stat-line">
                    <span className="eq-stat-lbl">AC</span>
                    <em className="eq-val-green">{Number(ch?.ac || 0).toLocaleString()}</em>
                  </div>
                  <div className="eq-stat-line">
                    <span className="eq-stat-lbl">ATK</span>
                    <em className="eq-val-green">{Number(ch?.atk || 0).toLocaleString()}</em>
                  </div>
                </div>

                <div className="eq-classic-divider" />

                <div className="eq-stats-gauges">
                  <div className="eq-gauge-caption">VITALS</div>
                  <EqVitalGauge value={ch?.hp} max={ch?.max_hp} tone="hp" title="Health" />
                  {ch?.max_mana > 0 && <EqVitalGauge value={ch?.mana} max={ch?.max_mana} tone="mana" title="Mana" />}
                  <EqVitalGauge value={ch?.endurance} max={ch?.max_endurance} tone="end" title="Endurance" />
                </div>

                <div className="eq-classic-divider" />

                <div className="eq-stats-group">
                  {[
                    ['STR', ch?.str],
                    ['STA', ch?.sta],
                    ['AGI', ch?.agi],
                    ['DEX', ch?.dex],
                  ].map(([k, v]) => (
                    <div key={k} className="eq-stat-line">
                      <span className="eq-stat-lbl">{k}</span>
                      <em className="eq-val-green">{v ?? 0}</em>
                    </div>
                  ))}
                </div>

                <div className="eq-classic-divider" />

                <div className="eq-stats-group">
                  {[
                    ['WIS', ch?.wis],
                    ['INT', ch?.int],
                    ['CHA', ch?.cha],
                  ].map(([k, v]) => (
                    <div key={k} className="eq-stat-line">
                      <span className="eq-stat-lbl">{k}</span>
                      <em className="eq-val-green">{v ?? 0}</em>
                    </div>
                  ))}
                </div>

                <div className="eq-classic-divider" />

                <div className="eq-stats-group eq-stats-resists">
                  {[
                    ['POISON', ch?.pr],
                    ['MAGIC', ch?.mr],
                    ['DISEASE', ch?.dr],
                    ['FIRE', ch?.fr],
                    ['COLD', ch?.cr],
                  ].map(([k, v]) => (
                    <div key={k} className="eq-stat-line">
                      <span className="eq-stat-lbl">{k}</span>
                      <em className="eq-val-green">{v ?? 0}</em>
                    </div>
                  ))}
                </div>

                <div className="eq-classic-divider" />

                <div className="eq-stat-line eq-stat-weight">
                  <span className="eq-stat-lbl">WEIGHT</span>
                  <span className={`eq-stat-ratio ${isEncumbered ? 'is-encumbered' : ''}`}>
                    <b>{currentWeightStones}</b>
                    <i>/</i>
                    <b>{maxWeightStones}</b>
                  </span>
                </div>
              </div>

              {/* CENTER COLUMN: Iconic 4x8 EverQuest Paperdoll Equipment Grid */}
              <div className="eq-paperdoll-column">
                <div className="eq-paperdoll-grid" data-testid="eq-paperdoll-grid">
                  {PAPERDOLL_GRID.map(({ slotId, row, col }) => {
                    const meta = EQ_EQUIP_SLOTS[slotId];
                    const enabled = isPossessionSlotEnabled(ch?.possessions_mask, slotId);
                    if (!enabled) return null;
                    const item = slotMap.get(slotId) ?? null;
                    const dropState = movingFrom
                      ? (movingFrom.slotId === slotId ? '' : canDropInto(movingFrom, slotId, null) ? 'valid' : 'invalid')
                      : '';
                    return (
                      <EqSlotTile
                        key={slotId}
                        slotId={slotId}
                        label={meta.name}
                        shortLabel={meta.short}
                        glyph={meta.glyph}
                        item={item}
                        bagOpen={openBags.includes(slotId)}
                        selected={selectedSlot?.slotId === slotId}
                        dropState={dropState}
                        disabled={pending}
                        draggable={editable && slotId !== CURSOR_SLOT_ID}
                        style={{ gridRow: row, gridColumn: col }}
                        onClick={() => handleSlotClick(slotId, null, null)}
                        onDragStart={(e) => {
                          if (!item) return;
                          e.dataTransfer.setData('text/plain', String(slotId));
                          e.dataTransfer.effectAllowed = 'move';
                          setMovingFrom({ slotId, item, parentSlot: null, drag: true });
                        }}
                        onDragEnd={() => setMovingFrom(null)}
                        onDragOver={(e) => { if (movingFrom && canDropInto(movingFrom, slotId, null)) e.preventDefault(); }}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (movingFrom) performMove(movingFrom, slotId, null);
                        }}
                      />
                    );
                  })}

                  {/* Central 2x4 Sunken EverQuest IW_CharacterView Frame */}
                  <div
                    className="eq-charview-frame"
                    style={{ gridRow: '2 / span 4', gridColumn: '2 / span 2' }}
                  >
                    <EqCrestBackdrop />
                    <div className="eq-charview-caption">
                      Lv. {ch?.level ?? 0} {raceName} {className}
                    </div>
                  </div>
                </div>

                {/* Classic EQ Bottom Bar below Paperdoll (Destroy + Done) */}
                <div className="eq-paperdoll-actions">
                  <button
                    type="button"
                    className="eq-btn"
                    disabled={!slotEditable || pending || !selectedItem || selectedSlot?.slotId === CURSOR_SLOT_ID}
                    title={selectedItem ? `Remove ${selectedItem.name}` : 'Select an item to destroy'}
                    onClick={() => selectedItem && handleRemoveItem(false)}
                  >
                    Destroy
                  </button>
                  <button
                    type="button"
                    className="eq-btn"
                    disabled={saving}
                    onClick={onClose}
                  >
                    Done
                  </button>
                </div>
              </div>

              {/* RIGHT COLUMN: Exact EQ Buttons, Stacked Coin Boxes & 2x5 General Bags */}
              <div className="eq-right-column">
                <div className="eq-right-buttons">
                  <button
                    type="button"
                    className="eq-btn"
                    disabled={equippedBagSlotIds.length === 0}
                    onClick={toggleAllBags}
                  >
                    {openBags.length >= equippedBagSlotIds.length && equippedBagSlotIds.length > 0
                      ? 'Close Bags'
                      : 'Open Bags'}
                  </button>
                  {editable && (
                    <button
                      type="button"
                      className={`eq-btn ${editingCoin ? 'is-active' : ''}`}
                      disabled={pending}
                      onClick={() => { setCoinDraft(formatCoin(data?.coin)); setEditingCoin(v => !v); }}
                    >
                      {editingCoin ? 'Cancel Coin' : 'Edit Coin'}
                    </button>
                  )}
                </div>

                {/* 4 Classic EverQuest Stacked Coin Buttons (PP / GP / SP / CP) */}
                {!editingCoin || !editable ? (
                  <div className="eq-coin-stack" aria-label="Character coin">
                    {COIN_FIELDS.map(c => (
                      <button
                        key={c.key}
                        type="button"
                        className="eq-coin-btn"
                        title={editable ? `Click to edit ${c.title}` : c.title}
                        disabled={!editable || pending}
                        onClick={() => editable && setEditingCoin(true)}
                      >
                        <span className={`eq-coin-glyph ${c.icon}`} aria-hidden="true" />
                        <span className="eq-coin-amount">{coin[c.key].toLocaleString()}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <form className="eq-coin-edit-box" onSubmit={handleSaveCoin}>
                    {COIN_FIELDS.map(c => (
                      <label key={c.key} className="eq-coin-edit-row" title={c.title}>
                        <span className={`eq-coin-glyph ${c.icon}`} aria-hidden="true" />
                        <input
                          type="number"
                          min={0}
                          max={2000000000}
                          aria-label={c.title}
                          value={coinDraft[c.key]}
                          disabled={pending}
                          onChange={e => setCoinDraft(prev => ({ ...prev, [c.key]: e.target.value }))}
                        />
                      </label>
                    ))}
                    <div className="eq-coin-edit-actions">
                      <button type="submit" className="eq-btn eq-btn--gold" disabled={pending}>
                        {saving ? '…' : 'Save'}
                      </button>
                    </div>
                  </form>
                )}

                {/* 2x4 or 2x5 General Inventory Slots (plain recessed boxes; only equipped bags open popups) */}
                <div className="eq-general-grid" data-testid="eq-general-slots">
                  {generalSlots.map(g => {
                    const item = slotMap.get(g.id) ?? null;
                    const itemIsBag = isBagItem(item);
                    const used = itemIsBag ? (bagMaps.get(g.id)?.size ?? 0) : 0;
                    const bagFill = itemIsBag ? `${used}/${item.bag_slots}` : null;
                    const dropState = movingFrom
                      ? (movingFrom.slotId === g.id ? '' : canDropInto(movingFrom, g.id, null) ? 'valid' : 'invalid')
                      : '';
                    return (
                      <EqSlotTile
                        key={g.id}
                        slotId={g.id}
                        label={g.name}
                        shortLabel=""
                        glyph=""
                        item={item}
                        bagFill={bagFill}
                        bagOpen={itemIsBag && openBags.includes(g.id)}
                        selected={selectedSlot?.slotId === g.id}
                        dropState={dropState}
                        disabled={pending}
                        draggable={editable}
                        onClick={(e) => handleSlotClick(g.id, null, null, { forceSelect: e.shiftKey })}
                        onContextMenu={(e) => {
                          if (itemIsBag && item.bag_slot_base != null) {
                            e.preventDefault();
                            toggleBagWindow(g.id);
                          }
                        }}
                        onDragStart={(e) => {
                          if (!item) return;
                          e.dataTransfer.setData('text/plain', String(g.id));
                          e.dataTransfer.effectAllowed = 'move';
                          setMovingFrom({ slotId: g.id, item, parentSlot: null, drag: true });
                        }}
                        onDragEnd={() => setMovingFrom(null)}
                        onDragOver={(e) => { if (movingFrom && canDropInto(movingFrom, g.id, null)) e.preventDefault(); }}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (movingFrom) performMove(movingFrom, g.id, null);
                        }}
                      />
                    );
                  })}
                </div>
              </div>
            </div>
            )}
          </div>
        </div>
      )}
    </section>

    {/* Independent Floating EverQuest Container / Bag Popup Windows (EQUI_Container.xml) */}
    {data && openBags.map((parentSlotId, orderIdx) => {
      const bag = slotMap.get(parentSlotId);
      if (!isBagItem(bag) || bag.bag_slot_base == null) return null;
      const contentsMap = bagMaps.get(parentSlotId) ?? new Map();
      const slotCount = bag.bag_slots;
      const base = bag.bag_slot_base;
      const winKey = `bag-${parentSlotId}`;
      const bagPos = bagPositions[parentSlotId] ?? computeFloatingBagPosition(orderIdx, invPos, getViewport());
      const approxBagH = 112 + Math.ceil(slotCount / 2) * 47;
      return (
        <section
          key={parentSlotId}
          role="dialog"
          aria-label={bag.name}
          className="eq-bag-popup eq-classic-window"
          data-testid={`eq-bag-window-${parentSlotId}`}
          style={{ left: bagPos.x, top: bagPos.y, zIndex: zIndexFor(winKey) }}
          onPointerDown={() => bringToFront(winKey)}
        >
          <header
            className="eq-bag-titlebar is-draggable"
            onPointerDown={(e) => startWindowDrag(
              e,
              winKey,
              bagPos,
              154,
              approxBagH,
              (next) => setBagPositions(prev => ({ ...prev, [parentSlotId]: next }))
            )}
          >
            <span className="eq-bag-titlebar-name" title={bag.name}>{bag.name}</span>
            <button
              type="button"
              className="eq-win-ctrl-btn"
              title="Close bag"
              aria-label={`Close ${bag.name}`}
              onClick={() => setOpenBags(prev => prev.filter(id => id !== parentSlotId))}
            >
              <Close />
            </button>
          </header>
          <div className="eq-bag-head">
            <button
              type="button"
              className="eq-bag-icon-btn"
              title={`Inspect or edit ${bag.name}`}
              aria-label={`Edit bag slot ${parentSlotId}`}
              disabled={pending}
              onClick={() => handleSlotClick(parentSlotId, null, null, { forceSelect: true })}
              {...tooltip({ id: bag.item_id, name: bag.name, icon: bag.icon })}
            >
              {bag.icon ? <span className={`item-${bag.icon}`} /> : <WorkOutline />}
            </button>
            <div className="eq-bag-meta">
              <span>{contentsMap.size}/{slotCount} slots</span>
              <span>{itemSizeName(bag.bag_size)}{bag.bag_wr > 0 ? ` · ${bag.bag_wr}% WR` : ''}</span>
            </div>
          </div>
          <div className="eq-bag-slots">
            {Array.from({ length: slotCount }).map((_, idx) => {
              const childSlotId = base + idx;
              const childItem = contentsMap.get(idx) ?? null;
              const dropState = movingFrom
                ? (movingFrom.slotId === childSlotId ? '' : canDropInto(movingFrom, childSlotId, bag) ? 'valid' : 'invalid')
                : '';
              return (
                <EqSlotTile
                  key={childSlotId}
                  slotId={childSlotId}
                  label={`${bag.name} · Slot ${idx + 1}`}
                  shortLabel=""
                  glyph=""
                  item={childItem}
                  selected={selectedSlot?.slotId === childSlotId}
                  dropState={dropState}
                  disabled={pending}
                  draggable={editable && parentSlotId !== CURSOR_SLOT_ID}
                  onClick={() => handleSlotClick(childSlotId, bag, idx)}
                  onDragStart={(e) => {
                    if (!childItem) return;
                    e.dataTransfer.setData('text/plain', String(childSlotId));
                    e.dataTransfer.effectAllowed = 'move';
                    setMovingFrom({ slotId: childSlotId, item: childItem, parentSlot: parentSlotId, drag: true });
                  }}
                  onDragEnd={() => setMovingFrom(null)}
                  onDragOver={(e) => { if (movingFrom && canDropInto(movingFrom, childSlotId, bag)) e.preventDefault(); }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (movingFrom) performMove(movingFrom, childSlotId, bag);
                  }}
                />
              );
            })}
          </div>
          <div className="eq-bag-footer">
            <button
              type="button"
              className="eq-btn"
              onClick={() => setOpenBags(prev => prev.filter(id => id !== parentSlotId))}
            >
              Done
            </button>
          </div>
        </section>
      );
    })}

    {/* Floating EverQuest Item Display / Slot Editor Window */}
    {data && selectedSlot && (
      <aside
        role="dialog"
        aria-label="Slot inspector"
        className="eq-slot-inspector-popup eq-classic-window"
        data-testid="eq-slot-inspector"
        style={{ left: resolvedInspectorPos.x, top: resolvedInspectorPos.y, zIndex: zIndexFor('insp') }}
        onPointerDown={() => bringToFront('insp')}
      >
        <div
          className="eq-inspector-head is-draggable"
          onPointerDown={(e) => startWindowDrag(e, 'insp', resolvedInspectorPos, 278, 420, setInspectorPos)}
        >
                <div>
                  <span className="eq-inspector-kicker">
                    {selectedItem ? (replacing ? 'Replace Item' : 'Selected Slot') : 'Empty Slot'}
                  </span>
                  <strong>{describeSlot(selectedSlot.slotId, selectedSlot.parentBag, selectedSlot.bagIndex)}</strong>
                </div>
                <button type="button" aria-label="Close slot inspector" onClick={() => setSelectedSlot(null)}>
                  <Close />
                </button>
              </div>

              {!placing ? (
                <form className="eq-inspector-body" onSubmit={handleUpdateItem}>
                  <div
                    className="live-loot-selected"
                    {...tooltip({ id: selectedItem.item_id, name: selectedItem.name, icon: selectedItem.icon }, { focusable: true })}
                  >
                    <span className="live-item-icon live-item-icon--md" aria-hidden="true">
                      {selectedItem.icon ? <span className={`item-${selectedItem.icon}`} /> : <Inventory2Outlined />}
                    </span>
                    <div>
                      <strong>{selectedItem.name}</strong>
                      <small>
                        Item #{selectedItem.item_id}
                        {isBagItem(selectedItem) && ` · ${selectedItem.bag_slots}-slot bag (${activeBagContentsCount} inside)`}
                        {selectedItem.no_drop && ' · No-Drop'}
                        {selectedItem.lore && ' · Lore'}
                      </small>
                    </div>
                  </div>

                  {isBagItem(selectedItem) && selectedItem.bag_slot_base != null && (
                    <button
                      type="button"
                      className="live-inv-btn-subtle eq-open-bag-btn"
                      onClick={() => {
                        if (!openBags.includes(selectedSlot.slotId)) {
                          toggleBagWindow(selectedSlot.slotId);
                        } else {
                          bringToFront(`bag-${selectedSlot.slotId}`);
                        }
                      }}
                    >
                      <FolderOpenOutlined />
                      {openBags.includes(selectedSlot.slotId) ? 'Bag Window Open' : `Open Bag Contents (${activeBagContentsCount}/${selectedItem.bag_slots})`}
                    </button>
                  )}

                  {slotEditable ? (
                    <>
                      <div className="live-loot-fields">
                        <label className="live-field">
                          <span>{selectedItem.stackable ? `Quantity (1–${quantity.max})` : 'Charges'}</span>
                          <input
                            type="number"
                            required
                            min={quantity.min}
                            max={quantity.max}
                            aria-invalid={quantity.value === null}
                            title={quantity.value === -1 ? 'Unlimited charges' : undefined}
                            value={charges}
                            disabled={pending}
                            onChange={e => setCharges(e.target.value)}
                          />
                        </label>
                        <label className="live-check">
                          <input
                            type="checkbox"
                            checked={boundOnEquip || attuned}
                            disabled={pending || boundOnEquip}
                            onChange={e => setAttuned(e.target.checked)}
                          />
                          <span>Attuned</span>
                        </label>
                      </div>

                      <div className="eq-tint-row">
                        <span>Tint</span>
                        <input
                          type="color"
                          aria-label="Item tint color"
                          value={colorIntToHex(color)}
                          disabled={pending}
                          onChange={e => setColor(hexToColorInt(e.target.value))}
                        />
                        <small>{color ? colorIntToHex(color).toUpperCase() : 'Default'}</small>
                        {color !== 0 && (
                          <button type="button" className="live-inv-btn-subtle" disabled={pending} onClick={() => setColor(0)}>
                            Reset
                          </button>
                        )}
                      </div>

                      {!isBagItem(selectedItem) && (
                        <div className="live-aug-section">
                          <button type="button" className="live-aug-toggle" onClick={() => setShowAugs(v => !v)}>
                            {showAugs ? 'Hide augments' : `Augments (${augments.filter(Boolean).length}/6)`}
                          </button>
                          {showAugs && (
                            <div className="live-aug-grid">
                              {augments.map((augId, idx) => (
                                <label key={idx} className="live-field">
                                  <span>
                                    Aug {idx + 1}
                                    {selectedItem.aug_slot_types?.[idx] ? ` (T${selectedItem.aug_slot_types[idx]})` : ''}
                                  </span>
                                  <input
                                    type="number"
                                    min={0}
                                    value={augId || ''}
                                    placeholder="0"
                                    disabled={pending}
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
                      )}

                      {confirmRemoveBag ? (
                        <div className="live-inv-confirm">
                          <p>This bag still holds <b>{activeBagContentsCount}</b> item{activeBagContentsCount === 1 ? '' : 's'}. Delete the bag and everything inside?</p>
                          <div className="live-inv-form-actions">
                            <button type="button" disabled={pending} onClick={() => setConfirmRemoveBag(false)}>Cancel</button>
                            <button type="button" className="destructive" disabled={pending} onClick={() => handleRemoveItem(true)}>
                              {saving ? 'Deleting…' : 'Delete Bag & Contents'}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="eq-inspector-tools">
                            {selectedSlot.slotId !== CURSOR_SLOT_ID && selectedSlot.parentBag?.slot_id !== CURSOR_SLOT_ID && (
                              <button
                                type="button"
                                disabled={pending}
                                onClick={() => setMovingFrom({
                                  slotId: selectedSlot.slotId,
                                  item: selectedItem,
                                  parentSlot: selectedSlot.parentBag?.slot_id ?? null,
                                })}
                              >
                                <OpenWith /> Move
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={pending || activeBagContentsCount > 0}
                              title={activeBagContentsCount > 0 ? 'Empty the bag before replacing it' : 'Replace item in this slot'}
                              onClick={() => setPlacement(EMPTY_PLACEMENT)}
                            >
                              <SwapHoriz /> Replace
                            </button>
                            <button
                              type="button"
                              className="danger-outline"
                              disabled={pending}
                              onClick={() => handleRemoveItem(false)}
                            >
                              <DeleteOutline /> Remove
                            </button>
                          </div>
                          <div className="live-inv-form-actions">
                            <button type="submit" className="primary" disabled={!canUpdateItem}>
                              <Check /> {saving ? 'Saving…' : 'Save Changes'}
                            </button>
                          </div>
                        </>
                      )}
                    </>
                  ) : (
                    <div className="eq-readonly-facts">
                      <span>Charges / Qty: <b>{selectedItem.charges}</b></span>
                      {selectedItem.attuned && <span>Attuned (No-Drop)</span>}
                      {(selectedItem.augment_names ?? []).some(Boolean) && (
                        <div>
                          <small>Augments:</small>
                          <ul>
                            {selectedItem.augment_names.map((n, i) => n && (
                              <li key={i}>S{i + 1}: {n} (#{selectedItem.augments[i]})</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </form>
              ) : slotEditable ? (
                <form className="eq-inspector-body" onSubmit={handlePlaceItem}>
                  <div className="live-loot-picker">
                    <EntitySearch
                      kind="Item"
                      label={replacing ? 'Search replacement item' : 'Search item to place'}
                      selected={pickedItem}
                      disabled={pending}
                      onSelect={next => setPlacement({
                        ...placementDraft,
                        pickedItem: next,
                        manualItemId: next ? String(next.id) : '',
                        charges: initialItemCharges(next),
                      })}
                      disablePortal={false}
                      componentsProps={{ popper: { sx: { zIndex: 200165 } }, paper: { className: 'sage-key-options' } }}
                      renderOption={(props, record) => (
                        <li {...props} key={record.id}>
                          <span className="live-item-icon live-item-icon--sm" aria-hidden="true">
                            {record.icon ? <span className={`item-${record.icon}`} /> : <Inventory2Outlined />}
                          </span>
                          <span>{record.name}</span>
                          <small>#{record.id}</small>
                        </li>
                      )}
                    />
                    <label className="live-field-inline">
                      <span>Item ID</span>
                      <input
                        type="number"
                        required
                        min={1}
                        max={MAX_LIVE_ITEM_ID}
                        aria-invalid={itemId === null}
                        placeholder="Direct Item ID"
                        value={manualItemId}
                        disabled={pending}
                        onChange={e => setPlacement({
                          ...placementDraft,
                          manualItemId: e.target.value,
                          pickedItem: null,
                          charges: pickedItem ? 1 : placementDraft.charges,
                        })}
                      />
                    </label>
                  </div>

                  {placeWarning && <div className="live-inv-warning" role="alert">{placeWarning}</div>}

                  <div className="live-loot-fields">
                    <label className="live-field">
                      <span>Charges / Qty</span>
                      <input
                        type="number"
                        required
                        min={quantity.min}
                        max={quantity.max}
                        aria-invalid={quantity.value === null}
                        value={placementDraft.charges}
                        disabled={pending}
                        onChange={e => setPlacement({ ...placementDraft, charges: e.target.value })}
                      />
                    </label>
                    <label className="live-check">
                      <input
                        type="checkbox"
                        checked={bindsOnPlacement || placementDraft.attuned}
                        disabled={pending || bindsOnPlacement}
                        onChange={e => setPlacement({ ...placementDraft, attuned: e.target.checked })}
                      />
                      <span>Attuned</span>
                    </label>
                  </div>

                  <div className="live-inv-form-actions">
                    {replacing && (
                      <button type="button" disabled={pending} onClick={() => setPlacement(null)}>Cancel</button>
                    )}
                    <button type="submit" className="primary" disabled={!canPlaceItem}>
                      <Add /> {saving ? 'Placing…' : replacing ? 'Replace Item' : 'Place Item'}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="eq-inspector-body eq-readonly-facts">
                  <span>This slot is empty.</span>
                </div>
              )}
            </aside>
    )}
    </>
  );
}
