import { clamp, onScreen, project } from './projection.js';

export const playerKey = p => `${p.id}:${p.token}`;

// A moving or departing player can stop being the anchor of an open
// stack. Follow the remaining group only if two of its members still
// overlap. Reuse of a runtime ID alone must never redirect the picker.
export function playerStack(markers, trigger, previous) {
  const prior = previous?.trigger === trigger ? previous.marker : null;
  const anchor = prior?.key ?? trigger;
  const current = markers.find(m => m.members.length > 1 && m.members.some(p => playerKey(p) === anchor));
  if (current || !prior) return current;
  const members = new Set(prior.members.map(playerKey));
  let best, count = 1;
  for (const marker of markers) {
    if (marker.members.length <= count) continue;
    const remaining = marker.members.reduce((n, p) => n + Number(members.has(playerKey(p))), 0);
    if (remaining > count) {
      best = marker;
      count = remaining;
    }
  }
  return best;
}

// The stream keeps its Map insertion order between roster changes.
// Reuse the current roster's measurements and sort on movement frames.
export function playerNames(players, ctx, previous = []) {
  if (!players.length) return [];
  if (players.length === previous.length && previous.every(({ index, player }) => {
    const next = players[index];
    return player.id === next.id && player.token === next.token && player.name === next.name;
  })) {
    return previous.map(item => item.player === players[item.index] ? item : { ...item, player: players[item.index] });
  }
  ctx.font = 'bold 13px Georgia, "Times New Roman", serif';
  return players.map((player, index) => ({
    player, index, key: playerKey(player),
    width: clamp(Math.ceil(ctx.measureText(player.name).width) + 18, 36, 164),
  })).sort((a, b) => a.player.name.localeCompare(b.player.name) || a.player.id - b.player.id);
}

function box(x, y, w, h) {
  return { left: x - w / 2, right: x + w / 2, top: y - h / 2, bottom: y + h / 2 };
}

const intersects = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

// Index only the occupied screen area. Look across cell boundaries so
// coincident players cannot split as the camera crosses a grid line.
function space() {
  const cells = new Map();
  const cell = n => Math.floor(n / 64);
  function visit(rect, value, point) {
    let nearest = null, distance = Infinity;
    for (let i = cell(rect.left); i <= cell(rect.right); i++) {
      for (let j = cell(rect.top); j <= cell(rect.bottom); j++) {
        const key = i + ':' + j;
        const items = cells.get(key);
        if (value) {
          if (items) items.push({ rect, value });
          else cells.set(key, [{ rect, value }]);
        } else if (items) {
          for (const item of items) {
            const r = item.rect;
            if (intersects(rect, r)) {
              if (!point) return item.value;
              const candidate = item.value;
              const d = (candidate.x - point.x) ** 2 + (candidate.y - point.y) ** 2;
              if (d < distance - 1e-6 || (Math.abs(d - distance) <= 1e-6 && candidate.player.id < nearest.player.id)) {
                nearest = candidate;
                distance = d;
              }
            }
          }
        }
      }
    }
    return nearest;
  }
  return { add: (rect, value = true) => visit(rect, value), hit: (rect, point) => visit(rect, null, point) };
}

function labelSlots({ x, y, width, covered }, frame, controls) {
  const half = width / 2;
  const cx = clamp(x, half + 6, frame.width - half - 6);
  const cy = clamp(y, 17, frame.height - 17);
  const right = x + 17 + half, left = x - 17 - half;
  const slots = [[cx, y - 28], [right, cy], [left, cy], [cx, y + 28],
    [right, y - 25], [left, y - 25], [right, y + 25], [left, y + 25]];
  // A player can pass behind the search bar. Keep its name and click
  // target on the nearest visible edge without moving the underlying dot.
  const extra = [];
  for (const r of controls) {
    if (!covered && (x < r.left - half - 20 || x > r.right + half + 20 || y < r.top - 48 || y > r.bottom + 48)) continue;
    extra.push([cx, r.bottom + 18], [cx, r.top - 18], [r.left - half - 6, cy], [r.right + half + 6, cy]);
  }
  const distance = ([a, b]) => (a - x) ** 2 + (b - y) ** 2;
  return slots.concat(extra.sort((a, b) => distance(a) - distance(b)))
    .filter(([a, b]) => a - half >= 5 && a + half <= frame.width - 5 && b >= 16 && b <= frame.height - 16);
}

export function playerMarkers(frame, names, selected, landmarks = [], safe, controls = []) {
  if (!names.length) return [];
  const dots = space(), groups = [];
  // Give the selected character its precise position, even on another
  // floor of a crowded building. Other anchors are stable by name.
  function add(name) {
    const { x, y } = project(frame, name.player);
    if (!onScreen(frame, { x, y }, 8)) return;
    const dot = box(x, y, 28, 28);
    const group = dots.hit(dot, { x, y });
    if (group) {
      group.members.push(name.player);
      if (name.player.combat) group.combatCount++;
      return;
    }
    const marker = { ...name, dot, x, y, members: [name.player], combatCount: name.player.combat ? 1 : 0 };
    dots.add(dot, marker);
    groups.push(marker);
  }
  const focus = selected && names.find(n => n.key === selected);
  if (focus) add(focus);
  for (const name of names) if (name !== focus) add(name);

  // Prefer clear paper to landmarks or fixed map controls. Reserve the
  // other dots first, so close but distinct players can use opposite sides.
  const { width, height } = frame;
  if (width > 710) dots.add(box(0, height, 560, 210));
  if (safe) dots.add(box(safe.x, safe.y, 28, 28));
  for (const { x, y, w } of landmarks) dots.add(box(x, y - 8, w + 10, 30));

  const placed = space(), visible = [];
  for (const marker of groups) {
    let owner = placed.hit(marker.dot, marker);
    if (!owner) {
      marker.covered = controls.some(r => intersects(marker.dot, r));
      if (marker.covered) marker.width += 30;
      for (const [x, y] of labelSlots(marker, frame, controls)) {
        const rect = box(x, y, marker.width + 4, 24);
        if (controls.some(r => intersects(rect, r)) || intersects(rect, marker.dot)) continue;
        const blocked = placed.hit(rect, marker);
        if (blocked) {
          owner ??= blocked;
          continue;
        }
        const clear = !dots.hit(rect);
        if (!marker.label || clear) marker.label = { x, y, rect };
        if (clear) break;
      }
    }
    if (!marker.label && owner) {
      // In a packed crowd there may be no free label slot. Keep every
      // character reachable in a nearby chooser, then split on zoom.
      for (const player of marker.members) owner.members.push(player);
      owner.combatCount += marker.combatCount;
      continue;
    }
    visible.push(marker);
    placed.add(marker.dot, marker);
    if (marker.label) placed.add(marker.label.rect, marker);
  }
  return visible;
}
