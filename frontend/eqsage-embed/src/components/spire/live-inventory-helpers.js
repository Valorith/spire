// Pure helpers and authentic EverQuest inventory layout definitions for Live NPC loot
// and Live Player paperdoll + bag windows.

export const LIVE_ACTION_EDIT_LOOT = 512;
export const LIVE_ACTION_EDIT_INVENTORY = 1024;

export const MAX_LIVE_ITEM_ID = 0xffffffff;
// EQEmu reserves 32767 for unlimited charges, read back as -1.
const MAX_FINITE_CHARGES = 32766;

export function parseLiveItemId(value) {
  const id = Number(value);
  return /^\d+$/.test(value) && id > 0 && id <= MAX_LIVE_ITEM_ID ? id : null;
}

export function initialItemCharges(item) {
  const max = item?.maxcharges ?? item?.max_charges;
  return !item?.stackable && Number.isInteger(max) && max > 0 && max <= MAX_FINITE_CHARGES ? max : 1;
}

// Only updates pass the original charge count. A replacement starts fresh.
export function liveItemCharges(value, item, previous = 0) {
  const stackSize = item?.stack_size ?? item?.stacksize;
  const min = item?.stackable ? 1 : previous === -1 ? -1 : 0;
  const max = item?.stackable && Number.isInteger(stackSize) && stackSize > 0
    ? Math.min(stackSize, MAX_FINITE_CHARGES) : MAX_FINITE_CHARGES;
  const count = /^-?\d+$/.test(value) ? Number(value) : NaN;
  return { min, max, value: count >= min && count <= max ? count : null };
}

export const ITEM_SIZES = ['Tiny', 'Small', 'Medium', 'Large', 'Giant', 'Giant'];

export function itemSizeName(size) {
  return ITEM_SIZES[size] ?? `Size ${size}`;
}

export const EQ_DEITY_NAMES = {
  140: 'Agnostic',
  201: 'Bertoxxulous',
  202: 'Brell Serilis',
  203: 'Cazic-Thule',
  204: 'Erollisi Marr',
  205: 'Bristlebane',
  206: 'Innoruuk',
  207: 'Karana',
  208: 'Mithaniel Marr',
  209: 'Prexus',
  210: 'Quellious',
  211: 'Rallos Zek',
  212: 'Rodcet Nife',
  213: 'Solusek Ro',
  214: 'The Tribunal',
  215: 'Tunare',
  216: 'Veeshan',
  396: 'Agnostic',
};

export function deityName(id) {
  return EQ_DEITY_NAMES[Number(id)] ?? '';
}

// Equipment slot definitions (EQEmu RoF2 / Titanium invslot 0..22 + Cursor 33).
export const EQ_EQUIP_SLOTS = {
  0:  { id: 0,  name: 'Charm',       short: 'Charm',  mask: 1 << 0,  glyph: 'charm' },
  1:  { id: 1,  name: 'Left Ear',    short: 'Ear',    mask: 1 << 1,  glyph: 'ear' },
  2:  { id: 2,  name: 'Head',        short: 'Head',   mask: 1 << 2,  glyph: 'head' },
  3:  { id: 3,  name: 'Face',        short: 'Face',   mask: 1 << 3,  glyph: 'face' },
  4:  { id: 4,  name: 'Right Ear',   short: 'Ear',    mask: 1 << 4,  glyph: 'ear' },
  5:  { id: 5,  name: 'Neck',        short: 'Neck',   mask: 1 << 5,  glyph: 'neck' },
  6:  { id: 6,  name: 'Shoulders',   short: 'Shldr',  mask: 1 << 6,  glyph: 'shoulders' },
  7:  { id: 7,  name: 'Arms',        short: 'Arms',   mask: 1 << 7,  glyph: 'arms' },
  8:  { id: 8,  name: 'Back',        short: 'Back',   mask: 1 << 8,  glyph: 'back' },
  9:  { id: 9,  name: 'Left Wrist',  short: 'Wrist',  mask: 1 << 9,  glyph: 'wrist' },
  10: { id: 10, name: 'Right Wrist', short: 'Wrist',  mask: 1 << 10, glyph: 'wrist' },
  11: { id: 11, name: 'Range',       short: 'Range',  mask: 1 << 11, glyph: 'range' },
  12: { id: 12, name: 'Hands',       short: 'Hands',  mask: 1 << 12, glyph: 'hands' },
  13: { id: 13, name: 'Primary',     short: 'Prim',   mask: 1 << 13, glyph: 'primary' },
  14: { id: 14, name: 'Secondary',   short: 'Sec',    mask: 1 << 14, glyph: 'secondary' },
  15: { id: 15, name: 'Left Ring',   short: 'Ring',   mask: 1 << 15, glyph: 'ring' },
  16: { id: 16, name: 'Right Ring',  short: 'Ring',   mask: 1 << 16, glyph: 'ring' },
  17: { id: 17, name: 'Chest',       short: 'Chest',  mask: 1 << 17, glyph: 'chest' },
  18: { id: 18, name: 'Legs',        short: 'Legs',   mask: 1 << 18, glyph: 'legs' },
  19: { id: 19, name: 'Feet',        short: 'Feet',   mask: 1 << 19, glyph: 'feet' },
  20: { id: 20, name: 'Waist',       short: 'Waist',  mask: 1 << 20, glyph: 'waist' },
  21: { id: 21, name: 'Power Source', short: 'Power', mask: 1 << 21, glyph: 'power' },
  22: { id: 22, name: 'Ammo',        short: 'Ammo',   mask: 1 << 22, glyph: 'ammo' },
  33: { id: 33, name: 'Cursor',      short: 'Cursor', mask: 0,       glyph: 'cursor' },
};

// Classic EverQuest 4-column paperdoll grid around the central 2x4 character vitals frame.
// Rows 2..5 leave columns 2..3 for the center character plaque.
export const PAPERDOLL_GRID = [
  // Row 1 (top)
  { slotId: 1,  row: 1, col: 1 }, // Left Ear
  { slotId: 2,  row: 1, col: 2 }, // Head
  { slotId: 3,  row: 1, col: 3 }, // Face
  { slotId: 4,  row: 1, col: 4 }, // Right Ear
  // Row 2
  { slotId: 17, row: 2, col: 1 }, // Chest
  { slotId: 5,  row: 2, col: 4 }, // Neck
  // Row 3
  { slotId: 7,  row: 3, col: 1 }, // Arms
  { slotId: 8,  row: 3, col: 4 }, // Back
  // Row 4
  { slotId: 20, row: 4, col: 1 }, // Waist
  { slotId: 6,  row: 4, col: 4 }, // Shoulders
  // Row 5
  { slotId: 9,  row: 5, col: 1 }, // Left Wrist
  { slotId: 10, row: 5, col: 4 }, // Right Wrist
  // Row 6
  { slotId: 18, row: 6, col: 1 }, // Legs
  { slotId: 12, row: 6, col: 2 }, // Hands
  { slotId: 0,  row: 6, col: 3 }, // Charm
  { slotId: 19, row: 6, col: 4 }, // Feet
  // Row 7 (EQUI_Inventory.xml: Cursor/blank, Left Ring, Right Ring, Power Source)
  { slotId: 33, row: 7, col: 1 }, // Cursor
  { slotId: 15, row: 7, col: 2 }, // Left Ring
  { slotId: 16, row: 7, col: 3 }, // Right Ring
  { slotId: 21, row: 7, col: 4 }, // Power Source
  // Row 8 (EQUI_Inventory.xml: Primary, Secondary, Range, Ammo)
  { slotId: 13, row: 8, col: 1 }, // Primary
  { slotId: 14, row: 8, col: 2 }, // Secondary
  { slotId: 11, row: 8, col: 3 }, // Range
  { slotId: 22, row: 8, col: 4 }, // Ammo
];

export const GENERAL_SLOT_BEGIN = 23;
export const CURSOR_SLOT_ID = 33;

export function generalSlotsForCharacter(character) {
  const count = Math.min(10, Math.max(8, Number(character?.general_slots) || 8));
  const list = [];
  for (let i = 0; i < count; i++) {
    list.push({ id: GENERAL_SLOT_BEGIN + i, index: i + 1, name: `General ${i + 1}` });
  }
  return list;
}

export function isPossessionSlotEnabled(possessionsMask, slotId) {
  if (!possessionsMask) return true;
  try {
    const mask = BigInt(possessionsMask);
    return (mask & (1n << BigInt(slotId))) !== 0n;
  } catch {
    return true;
  }
}

export function describeSlot(slotId, parentBag = null, bagIndex = null) {
  if (EQ_EQUIP_SLOTS[slotId]) {
    return `${EQ_EQUIP_SLOTS[slotId].name} (Slot ${slotId})`;
  }
  if (slotId >= GENERAL_SLOT_BEGIN && slotId <= 32) {
    return `General ${slotId - GENERAL_SLOT_BEGIN + 1} (Slot ${slotId})`;
  }
  if (parentBag && bagIndex != null) {
    return `${parentBag.name} · Slot ${bagIndex + 1} (#${slotId})`;
  }
  return `Slot ${slotId}`;
}

export function itemFitsEquipmentSlot(itemSlotsMask, slotId) {
  if (slotId < 0 || slotId > 22) return true;
  return (Number(itemSlotsMask || 0) & (1 << slotId)) !== 0;
}

export function isBagItem(item) {
  if (!item) return false;
  if (typeof item.is_bag === 'boolean') {
    return item.is_bag && Number(item.bag_slots) > 0;
  }
  return Number(item.itemclass) === 1 && Number(item.bagslots) > 0;
}

export function itemFitsBag(item, bag) {
  if (!bag) return true;
  if (isBagItem(item)) return false;
  const size = Number(item.item_size ?? item.size ?? 0);
  return size <= Number(bag.bag_size ?? 0);
}

export function indexPlayerInventory(data) {
  const slotMap = new Map();
  for (const entry of data?.slots ?? []) {
    slotMap.set(entry.slot_id, entry);
  }
  const bagMaps = new Map();
  for (const [parentKey, entries] of Object.entries(data?.bags ?? {})) {
    const map = new Map();
    for (const entry of entries ?? []) {
      map.set(entry.bag_index, entry);
      slotMap.set(entry.slot_id, entry);
    }
    bagMaps.set(Number(parentKey), map);
  }
  return { slotMap, bagMaps };
}

export function formatCoin(coin) {
  const p = Number(coin?.platinum ?? 0);
  const g = Number(coin?.gold ?? 0);
  const s = Number(coin?.silver ?? 0);
  const c = Number(coin?.copper ?? 0);
  return { platinum: p, gold: g, silver: s, copper: c };
}

export function colorIntToHex(color) {
  const n = Number(color) >>> 0;
  if (!n) return '#ffffff';
  return '#' + (n & 0xffffff).toString(16).padStart(6, '0');
}

export function hexToColorInt(hex) {
  const clean = String(hex || '').replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return 0;
  return (0xff000000 | parseInt(clean, 16)) >>> 0;
}

export const LIVE_INVENTORY_ERRORS = {
  denied: 'You do not have permission to edit live items.',
  disabled: 'Live editing is currently disabled.',
  stale: 'The target or item changed. Refreshed to latest state.',
  protected: 'Staff/GM characters are protected from live edits.',
  busy: 'The target is trading, buying, selling, looting, zoning or dead.',
  bag_not_empty: 'That bag still contains items. Empty it first or confirm deletion.',
  invalid_slot: 'That item cannot be placed into the selected slot.',
  lore_conflict: 'Player already owns a Lore copy of this item.',
  not_found: 'Item ID was not found in the zone database.',
  invalid: 'Invalid item parameters.',
  rate_limited: 'Too many requests. Wait a moment and try again.',
  queue_busy: 'Zone is busy. Try again shortly.',
  audit: 'Action audit log unavailable. Change was not sent.',
  failed: 'The zone could not complete this change.',
  unknown: 'No confirmation received. Refresh to check the current state.',
};

export function mapLiveInventoryError(status, response) {
  if (response) {
    const code = response.status;
    if (code === 401 || code === 403) return LIVE_INVENTORY_ERRORS.denied;
    if (code === 409) return LIVE_INVENTORY_ERRORS.stale;
    if (code === 429) return LIVE_INVENTORY_ERRORS.rate_limited;
    if (code === 503 && response.data?.error === 'Action audit unavailable') return LIVE_INVENTORY_ERRORS.audit;
    if ([400, 413, 415, 422].includes(code)) return LIVE_INVENTORY_ERRORS.invalid;
  }
  return LIVE_INVENTORY_ERRORS[status] || LIVE_INVENTORY_ERRORS.unknown;
}

export function slotFilterName(slotId) {
  return EQ_EQUIP_SLOTS[slotId]?.name ?? `Slot ${slotId}`;
}

export function clampWindowPos(x, y, width, height, viewport) {
  const vw = Math.max(320, Number(viewport?.width) || 1440);
  const vh = Math.max(320, Number(viewport?.height) || 900);
  const minX = 12;
  const minY = viewport?.top ?? 58;
  const maxX = Math.max(minX, vw - width - 12);
  const maxY = Math.max(minY, vh - height - 12);
  return {
    x: Math.round(Math.min(maxX, Math.max(minX, x))),
    y: Math.round(Math.min(maxY, Math.max(minY, y))),
  };
}

// Compute a clean, non-overlapping default popup coordinate for an opened EQ
// container window immediately to the left of the Inventory window.
export function computeFloatingBagPosition(orderIndex, invPos, viewport, bagHeight = 336) {
  const bagW = 154;
  const gapX = 10;
  const gapY = 12;
  const vw = Math.max(320, Number(viewport?.width) || 1440);
  const vh = Math.max(320, Number(viewport?.height) || 900);
  const baseRight = Number.isFinite(invPos?.x) ? invPos.x - gapX : vw - 486;
  const baseTop = Number.isFinite(invPos?.y) ? invPos.y : 64;

  // Fill 2 side-by-side columns to the left of Inventory before wrapping downward
  // so 2-bag and 4-bag layouts feel immediately familiar to EverQuest players.
  const rowsPerCol = vh >= baseTop + bagHeight * 2 + gapY + 24 ? 2 : 1;
  const col = Math.floor(orderIndex / rowsPerCol);
  const row = orderIndex % rowsPerCol;
  // Prefer placing first two bags side-by-side on row 0 before stacking row 1.
  const sideFirstCol = orderIndex < 2 ? orderIndex : col;
  const sideFirstRow = orderIndex < 2 ? 0 : (orderIndex < 4 ? 1 : row);
  const colIdx = orderIndex < 4 ? (orderIndex % 2) : col;
  const rowIdx = orderIndex < 4 && rowsPerCol >= 2 ? Math.floor(orderIndex / 2) : sideFirstRow;

  const rawX = baseRight - (colIdx + 1) * bagW - colIdx * gapX;
  const rawY = baseTop + rowIdx * (bagHeight + gapY);
  return clampWindowPos(rawX, rawY, bagW, bagHeight, viewport);
}

export function computeFloatingInspectorPosition(openBagCount, invPos, viewport) {
  const inspW = 278;
  const inspH = 420;
  const gapX = 12;
  const vw = Math.max(320, Number(viewport?.width) || 1440);
  const invX = Number.isFinite(invPos?.x) ? invPos.x : vw - 476;
  const invY = Number.isFinite(invPos?.y) ? invPos.y : 64;
  const bagCols = openBagCount <= 0 ? 0 : Math.min(2, openBagCount);
  const bagsSpan = bagCols > 0 ? bagCols * (154 + 10) : 0;
  const rawX = invX - bagsSpan - gapX - inspW;
  return clampWindowPos(rawX, invY, inspW, inspH, viewport);
}
