// Compare boxes from a single region type and zone-line destination.
// Preserve the editor's 20-unit tolerance for containment. Adjacency
// requires a shared face with positive area.
const tolerance = 20;

function inside(a, b) {
  for (let axis = 0; axis < 3; axis++) {
    if (a.minVertex[axis] + tolerance < b.minVertex[axis] ||
        a.maxVertex[axis] > b.maxVertex[axis] + tolerance) return false;
  }
  return true;
}

function connected(a, b) {
  let touching = 0;
  for (let axis = 0; axis < 3; axis++) {
    const low = Math.max(a.minVertex[axis], b.minVertex[axis]);
    const high = Math.min(a.maxVertex[axis], b.maxVertex[axis]);
    if (low > high + tolerance) return false;
    if (low > high) return inside(a, b) || inside(b, a);
    if (low === high) touching++;
  }
  return touching === 1 || inside(a, b) || inside(b, a);
}

export function connectRegionBoxes(group, join) {
  // Sweep along X, keeping original indices so merges remain in source order.
  const order = group.map((_, index) => index)
    .sort((i, j) => group[i].minVertex[0] - group[j].minVertex[0]);
  for (let i = 0; i < order.length; i++) {
    const left = group[order[i]];
    const limit = left.maxVertex[0] + tolerance;
    for (let j = i + 1; j < order.length; j++) {
      const right = group[order[j]];
      if (right.minVertex[0] > limit) break;
      if (connected(left, right)) join(order[i], order[j]);
    }
  }
}
