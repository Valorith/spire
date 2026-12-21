import assert from 'node:assert/strict';
import test from 'node:test';
import {
  giveItemError, giveItemRequest, giveItemSlots,
} from '../src/components/spire/live-give-item-helpers.js';

const inventory = {
  status: 'ok', kind: 0, editable: true, busy: false, staff: false,
  character: { general_slots: 10, possessions_mask: String(0x3ffffffffn) },
  slots: [
    { slot_id: 13, item_id: 5001 }, { slot_id: 23, item_id: 17005 }, { slot_id: 24, item_id: 13006 },
  ],
};

test('Give Item offers only client-enabled empty general slots, then the cursor', () => {
  const slots = giveItemSlots(inventory);
  assert.deepEqual(slots.map(slot => slot.id), [25, 26, 27, 28, 29, 30, 31, 32, 33]);
  assert.equal(slots[0].name, 'General 3');
  assert.equal(slots.at(-1).name, 'Cursor');
  const character = { ...inventory.character, general_slots: 8 };
  assert.deepEqual(giveItemSlots({ ...inventory, character }).map(s => s.id), [25, 26, 27, 28, 29, 30, 33]);
  character.possessions_mask = String((1n << 23n) | (1n << 27n) | (1n << 32n));
  assert.deepEqual(giveItemSlots({ ...inventory, character }).map(s => s.id), [27]);
});

test('Give Item never replaces an item or chooses a different slot after confirmation', () => {
  const slots = Array.from({ length: 10 }, (_, i) => ({ slot_id: 23 + i, item_id: 123 }));
  const full = { ...inventory, slots };
  assert.deepEqual(giveItemSlots(full).map(s => s.id), [33]);
  assert.equal(giveItemRequest(full, 25, '1005'), null);
  assert.deepEqual(giveItemRequest(full, 33, '1005'), {
    op: 'set_item', slot_id: 33, expected_item_id: 0, item_id: 1005,
  });
  slots.push({ slot_id: 33, item_id: 2000 });
  assert.deepEqual(giveItemSlots(full), []);
  assert.equal(giveItemRequest(full, 33, '1005'), null);
  assert.match(giveItemError('stale'), /slot changed/i);
  assert.doesNotMatch(giveItemError('stale'), /refreshed/i);
});

test('Give Item fails closed on protected, busy, read-only or incomplete snapshots', () => {
  for (const change of [
    { status: 'stale' }, { kind: 1 }, { editable: false }, { busy: true }, { staff: true },
    { character: null }, { slots: null }, { slots: [null] }, { slots: [{ slot_id: '25', item_id: 5001 }] },
    ...[undefined, '', 'broken', '0', 0, -1].map(possessions_mask => ({ character: { general_slots: 10, possessions_mask } })),
  ]) {
    assert.equal(giveItemRequest({ ...inventory, ...change }, 25, '1005'), null, JSON.stringify(change));
  }
  assert.deepEqual(giveItemSlots(null), []);
});

test('Give Item requires a valid unsigned item ID and an allowed top-level destination', () => {
  for (const id of ['', '0', '-1', '1.5', '1e3', '1ab', '4294967296', undefined]) {
    assert.equal(giveItemRequest(inventory, 25, id), null);
  }
  for (const slot of [0, 13, 23, 24, 34, 251, undefined]) {
    assert.equal(giveItemRequest(inventory, slot, '1005'), null);
  }
  assert.deepEqual(giveItemRequest(inventory, 25, '1005'), {
    op: 'set_item', slot_id: 25, item_id: 1005, expected_item_id: 0,
  });
  assert.match(giveItemError('lore_conflict'), /Lore/);
  assert.match(giveItemError('unrecognized'), /No confirmation/);
});
