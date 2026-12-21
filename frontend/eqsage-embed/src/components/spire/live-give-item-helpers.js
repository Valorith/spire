import {
  CURSOR_SLOT_ID, EQ_EQUIP_SLOTS, generalSlotsForCharacter, isPossessionSlotEnabled,
  LIVE_INVENTORY_ERRORS, mapLiveInventoryError,
} from './live-inventory-helpers.js';
import { LiveKind } from '../../viewer/helpers/livePositions.js';

// Live inspect lists occupied slots only. A missing entry means empty only
// inside a valid snapshot and the possessions mask of this player's client.
export function giveItemSlots(data) {
  const character = data?.character;
  const mask = character?.possessions_mask;
  if (data?.status !== 'ok' || data.kind !== LiveKind.Player || data.editable !== true ||
      data.busy || data.staff || !Array.isArray(data.slots) ||
      ![8, 9, 10].includes(character?.general_slots) || !mask || !/^\d+$/.test(mask)) return [];

  const occupied = new Set();
  for (const entry of data.slots) {
    if (!Number.isInteger(entry?.slot_id)) return [];
    if (entry.item_id !== 0) occupied.add(entry.slot_id);
  }
  return [...generalSlotsForCharacter(character), EQ_EQUIP_SLOTS[CURSOR_SLOT_ID]].filter(({ id }) =>
    isPossessionSlotEnabled(mask, id) && !occupied.has(id));
}

export function giveItemRequest(data, slotId, itemId) {
  if (!/^\d+$/.test(itemId) || Number(itemId) < 1 || Number(itemId) > 0xffffffff ||
      !giveItemSlots(data).some(slot => slot.id === slotId)) return null;
  // The zone checks the slot again before placing the item. Let it choose
  // normal starting charges for this item, and never replace an occupant.
  return { op: 'set_item', slot_id: slotId, expected_item_id: 0, item_id: Number(itemId) };
}

export function giveItemError(status) {
  if (status === 'stale') return 'Player or slot changed. Check the inventory before trying again.';
  if (status === 'rejected') return mapLiveInventoryError('invalid');
  return mapLiveInventoryError(Object.hasOwn(LIVE_INVENTORY_ERRORS, status) ? status : 'unknown');
}
