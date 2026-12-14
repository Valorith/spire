import { spawnHeadingForDirection } from './spawnPlacement.js';

// A deterministic walkthrough of the stored points. Random grids use their
// waypoint order so the designer can inspect every leg, including repeat visits.
export function patrolRoute(points, type, speed, pauses) {
  const path = [...points];
  if (points.length > 1) {
    if (type === 3) {
      path.push(...points.slice(0, -1).reverse());
    } else if (type === 0) {
      path.push(points[0]);
    }
  }
  const legs = [];
  let duration = 0;
  const add = (from, to, seconds, heading, moving) => {
    if (!(seconds > 0 && Number.isFinite(seconds))) {
      return;
    }
    legs.push({ from, to, start: duration, seconds, heading, moving });
    duration += seconds;
  };
  for (let index = 1; index < path.length; ++index) {
    const a = path[index - 1], b = path[index];
    const distance = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    const heading = spawnHeadingForDirection(b.x - a.x, b.y - a.y);
    add(a, b, distance / speed, heading, true);
    if (pauses) {
      add(b, b, b.pause, b.heading >= 0 ? b.heading : heading, false);
    }
  }
  return { legs, duration };
}

export function patrolSample(route, time) {
  const leg = route.legs.find(l => l.start + l.seconds > time) ?? route.legs.at(-1);
  if (!leg) {
    return null;
  }
  const { from, to, heading, moving } = leg;
  const part = Math.max(0, Math.min(1, (time - leg.start) / leg.seconds));
  const lerp = key => from[key] + (to[key] - from[key]) * part;
  return {
    x     : lerp('x'), y     : lerp('y'), z     : lerp('z'), heading, moving: moving && part < 1,
    number: to.number,
  };
}
