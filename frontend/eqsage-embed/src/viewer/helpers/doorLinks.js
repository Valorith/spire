// The trigger target is the door's client number within a zone. Database
// row IDs are only for editing. Never pick an arbitrary duplicate number.
export function indexDoors(rows) {
  const numbers = new Map();
  for (const row of rows) {
    const number = Number(row.doorid) & 255;
    if (number) numbers.set(number, numbers.has(number) ? null : row);
  }
  return numbers;
}

export function doorChain(start, numbers) {
  const visited = new Set();
  const links = [];
  let door = start;
  while (door?.triggerdoor) {
    visited.add(door.id);
    const number = door.triggerdoor;
    const target = numbers.get(number);
    if (!target) return { links, problem: (numbers.has(number) ? 'Ambiguous' : 'Missing') + ' door #' + number };
    if (target.triggertype === 255 && door.triggertype !== 1) {
      return { links, problem: 'Door #' + number + ' requires a trigger' };
    }
    if (visited.has(target.id)) {
      // Reciprocal paired doors are intentional. Flag self-links and longer loops.
      return { links, problem: target.id === start.id && visited.size === 2 ? '' : 'Trigger loop at #' + number };
    }
    links.push(target);
    door = target;
  }
  return { links, problem: '' };
}

export const hinge = row => [0, 6].includes(Number(row.opentype));
export const teleport = row => [57, 58].includes(Number(row.opentype));
