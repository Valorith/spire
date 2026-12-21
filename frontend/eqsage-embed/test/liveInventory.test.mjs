import test from 'node:test';
import assert from 'node:assert/strict';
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
  LIVE_ACTION_EDIT_LOOT,
  liveItemCharges,
  mapLiveInventoryError,
  PAPERDOLL_GRID,
  parseLiveItemId,
} from '../src/components/spire/live-inventory-helpers.js';

test('item IDs must be positive whole numbers in the unsigned 32-bit range', () => {
  for (const id of ['', '0', '-1', '1005.5', '1005x', '1e3', '4294967296']) {
    assert.equal(parseLiveItemId(id), null, `Item ID "${id}"`);
  }
  assert.equal(parseLiveItemId('1'), 1);
  assert.equal(parseLiveItemId('4294967295'), 4294967295);
});

test('new items start with finite charges and stacks respect both item and server limits', () => {
  assert.equal(initialItemCharges({ stackable: false, maxcharges: 65535 }), 1);
  assert.equal(initialItemCharges({ stackable: false, maxcharges: 8 }), 8);
  assert.equal(initialItemCharges({ stackable: false, max_charges: 32767 }), 1);
  assert.equal(initialItemCharges({ stackable: true, max_charges: 8 }), 1);
  for (const count of ['', ' ', '-1', '1.5', '32767', '65535']) {
    assert.equal(liveItemCharges(count, null).value, null, `Direct item charges "${count}"`);
  }
  assert.equal(liveItemCharges('0', null).value, 0);
  assert.equal(liveItemCharges('32766', null).value, 32766);
  for (const stack of [{ stackable: true, stacksize: 7 }, { stackable: true, stack_size: 7 }]) {
    assert.equal(liveItemCharges('0', stack).value, null);
    assert.equal(liveItemCharges('1', stack).value, 1);
    assert.equal(liveItemCharges('7', stack).value, 7);
    assert.equal(liveItemCharges('8', stack).value, null);
    assert.equal(liveItemCharges('-1', stack, -1).value, null);
  }
  assert.equal(liveItemCharges('32767', { stackable: true, stacksize: 65535 }).value, null);
});

test('only existing non-stackable items can retain unlimited charges', () => {
  const wand = { stackable: false, charges: -1 };
  assert.equal(liveItemCharges('-1', wand).value, null);
  assert.equal(liveItemCharges('-1', wand, wand.charges).value, -1);
  assert.equal(liveItemCharges('-1', { stackable: false }, 4).value, null);
});

test('EQ paperdoll grid covers all 23 equipment slots plus cursor without overlapping the center plaque', () => {
  assert.equal(PAPERDOLL_GRID.length, 24);
  const seenSlots = new Set();
  const seenCells = new Set();
  for (const cell of PAPERDOLL_GRID) {
    assert.ok(EQ_EQUIP_SLOTS[cell.slotId], `missing slot metadata for ${cell.slotId}`);
    assert.ok(!seenSlots.has(cell.slotId), `duplicate slot ${cell.slotId}`);
    seenSlots.add(cell.slotId);
    const key = `${cell.row},${cell.col}`;
    assert.ok(!seenCells.has(key), `overlapping cell ${key}`);
    seenCells.add(key);
    // Center 2x4 character plaque occupies rows 2..5, cols 2..3.
    const inPlaque = cell.row >= 2 && cell.row <= 5 && (cell.col === 2 || cell.col === 3);
    assert.equal(inPlaque, false, `slot ${cell.slotId} overlaps center plaque at ${key}`);
  }
  for (let id = 0; id <= 22; id++) {
    assert.ok(seenSlots.has(id), `equipment slot ${id} missing from paperdoll`);
  }
  assert.ok(seenSlots.has(CURSOR_SLOT_ID));
  const at = (id) => PAPERDOLL_GRID.find((c) => c.slotId === id);
  // Matches EQUI_Inventory.xml row 7 (Rings + Power) and row 8 (Primary, Secondary, Range, Ammo)
  assert.deepEqual(at(15), { slotId: 15, row: 7, col: 2 });
  assert.deepEqual(at(16), { slotId: 16, row: 7, col: 3 });
  assert.deepEqual(at(21), { slotId: 21, row: 7, col: 4 });
  assert.deepEqual(at(13), { slotId: 13, row: 8, col: 1 });
  assert.deepEqual(at(14), { slotId: 14, row: 8, col: 2 });
  assert.deepEqual(at(11), { slotId: 11, row: 8, col: 3 });
  assert.deepEqual(at(22), { slotId: 22, row: 8, col: 4 });
  assert.equal(deityName(208), 'Mithaniel Marr');
  assert.equal(deityName(396), 'Agnostic');
});

test('generalSlotsForCharacter adapts to 8-bag and 10-bag client versions', () => {
  const titanium = generalSlotsForCharacter({ general_slots: 8 });
  assert.equal(titanium.length, 8);
  assert.equal(titanium[0].id, 23);
  assert.equal(titanium[7].id, 30);

  const rof2 = generalSlotsForCharacter({ general_slots: 10 });
  assert.equal(rof2.length, 10);
  assert.equal(rof2[9].id, 32);
});

test('isPossessionSlotEnabled checks client possession bitmask accurately', () => {
  const rof2Mask = String(0x00000003ffffffffn);
  assert.equal(isPossessionSlotEnabled(rof2Mask, 0), true);
  assert.equal(isPossessionSlotEnabled(rof2Mask, 32), true);
  assert.equal(isPossessionSlotEnabled(rof2Mask, 33), true);
  assert.equal(isPossessionSlotEnabled(rof2Mask, 34), false);

  // 8-bag client lacks General 9 (31) and General 10 (32)
  const eightBagMask = String(0x000000027fffffffn);
  assert.equal(isPossessionSlotEnabled(eightBagMask, 30), true);
  assert.equal(isPossessionSlotEnabled(eightBagMask, 31), false);
  assert.equal(isPossessionSlotEnabled(eightBagMask, 32), false);
  assert.equal(isPossessionSlotEnabled(eightBagMask, 33), true);
});

test('equipment and bag compatibility helpers validate slot bitmasks and container size', () => {
  // Primary (13) bit = 8192
  assert.equal(itemFitsEquipmentSlot(1 << 13, 13), true);
  assert.equal(itemFitsEquipmentSlot(1 << 13, 14), false);
  assert.equal(itemFitsEquipmentSlot(0, 23), true); // General slot accepts any item

  const largeBag = { bag_size: 3 };
  assert.equal(isBagItem({ is_bag: true, bag_slots: 8 }), true);
  assert.equal(isBagItem({ is_bag: true, bag_slots: 0 }), false);
  assert.equal(isBagItem({ is_bag: false, bag_slots: 8 }), false);
  assert.equal(isBagItem({ itemclass: 1, bagslots: 8 }), true);
  assert.equal(isBagItem({ itemclass: 1, bagslots: 0 }), false);
  assert.equal(isBagItem({ itemclass: 0, bagslots: 8 }), false);
  assert.equal(isBagItem({ itemclass: 2, bagslots: 4 }), false);
  assert.equal(itemFitsBag({ is_bag: false, item_size: 3 }, largeBag), true);
  assert.equal(itemFitsBag({ is_bag: false, item_size: 4 }, largeBag), false);
  assert.equal(itemFitsBag({ is_bag: true, bag_slots: 8, item_size: 1 }, largeBag), false);
  assert.equal(itemFitsBag({ itemclass: 1, bagslots: 8, size: 1 }, largeBag), false);
  assert.equal(itemFitsBag({ itemclass: 0, bagslots: 4, size: 2 }, largeBag), true);
  assert.equal(itemFitsBag({ itemclass: 0, size: 2 }, largeBag), true);
  assert.equal(itemSizeName(4), 'Giant');
});

test('indexPlayerInventory maps top-level slots and nested bag items cleanly', () => {
  const data = {
    slots: [
      { slot_id: 13, item_id: 5001, name: 'Short Sword' },
      { slot_id: 23, item_id: 17005, name: 'Backpack', is_bag: true, bag_slots: 8, bag_slot_base: 251 },
    ],
    bags: {
      23: [
        { slot_id: 251, bag_index: 0, item_id: 13005, name: 'Iron Ration' },
        { slot_id: 254, bag_index: 3, item_id: 13006, name: 'Water Flask' },
      ],
    },
  };
  const { slotMap, bagMaps } = indexPlayerInventory(data);
  assert.equal(slotMap.get(13).name, 'Short Sword');
  assert.equal(slotMap.get(23).name, 'Backpack');
  assert.equal(slotMap.get(251).name, 'Iron Ration');
  assert.equal(bagMaps.get(23).get(0).item_id, 13005);
  assert.equal(bagMaps.get(23).get(3).item_id, 13006);
  assert.equal(describeSlot(13), 'Primary (Slot 13)');
  assert.equal(describeSlot(23), 'General 1 (Slot 23)');
  assert.equal(describeSlot(254, slotMap.get(23), 3), 'Backpack · Slot 4 (#254)');
});

test('coin, tint color, action bitmask constants and error messages behave as expected', () => {
  assert.equal(LIVE_ACTION_EDIT_LOOT, 512);
  assert.equal(LIVE_ACTION_EDIT_INVENTORY, 1024);
  assert.deepEqual(formatCoin({ platinum: 12, gold: 3 }), { platinum: 12, gold: 3, silver: 0, copper: 0 });
  const argb = hexToColorInt('#4a90e2');
  assert.equal(colorIntToHex(argb), '#4a90e2');
  assert.equal(colorIntToHex(0), '#ffffff');
  assert.match(mapLiveInventoryError('bag_not_empty'), /bag still contains items/i);
  assert.match(mapLiveInventoryError('lore_conflict'), /Lore/i);
  assert.match(mapLiveInventoryError(null, { status: 403 }), /permission/i);
  assert.match(mapLiveInventoryError(null, { status: 429 }), /Too many/i);

  const vp = { width: 1440, height: 900 };
  const invPos = { x: 962, y: 64 };
  const bag0 = computeFloatingBagPosition(0, invPos, vp);
  const bag1 = computeFloatingBagPosition(1, invPos, vp);
  const bag2 = computeFloatingBagPosition(2, invPos, vp);
  assert.ok(bag0.x + 154 <= invPos.x, 'first floating bag opens cleanly left of Inventory');
  assert.ok(bag1.x + 154 <= bag0.x, 'second floating bag opens cleanly left of first bag');
  assert.ok(bag2.y > bag0.y, 'third floating bag wraps neatly below first bag');
  const insp = computeFloatingInspectorPosition(2, invPos, vp);
  assert.ok(insp.x + 278 <= bag1.x, 'slot inspector opens left of floating bags without overlap');
  const clamped = clampWindowPos(-50, 5000, 154, 300, vp);
  assert.equal(clamped.x, 12);
  assert.equal(clamped.y, 900 - 300 - 12);
});
