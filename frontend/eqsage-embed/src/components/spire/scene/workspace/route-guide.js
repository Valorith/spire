import { useLayoutEffect, useMemo } from 'react';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Ray } from '@babylonjs/core/Culling/ray.core.js';
import { gameController } from '../../../../viewer/controllers/GameController';

export function guide(scene, name, lines, color = '#ffda85') {
  if (!lines.length) return;
  const mesh = CreateLineSystem(name, { lines, updatable: false }, scene);
  mesh.color = Color3.FromHexString(color);
  mesh.isPickable = false;
  mesh.metadata = { zoneOverlay: true };
  return () => mesh.dispose();
}

export const waypoint = p => new Vector3(p.y, p.z, p.x);
export const elevated = (point, y) => new Vector3(point.x, point.y + y, point.z);

export function legIssue(a, b, zone, surfaces) {
  const delta = b.subtract(a);
  const distance = delta.length();
  if (distance < 0.1) return 'Overlapping waypoints';
  if (Math.abs(delta.y) > Math.hypot(delta.x, delta.z)) return 'Steep change in height';
  const ray = new Ray(elevated(a, 1.5), delta.normalize(), distance);
  const hit = zone.pickVisibleSurface(ray, surfaces);
  if (hit && hit.distance < distance - 0.1) return 'Possible obstruction';
  return '';
}

export function arrows(a, b) {
  const delta = b.subtract(a);
  const size = Math.min(1.1, delta.length() / 6);
  const dir = delta.normalize();
  const normal = new Vector3(dir.z, 0, -dir.x).scale(size * 0.6);
  const tip = Vector3.Lerp(a, b, 0.72);
  const base = tip.subtract(dir.scale(size));
  return [[a, b], [base.add(normal), tip, base.subtract(normal)]];
}

export function useRouteGuide(points, circular) {
  const zone = gameController.ZoneController;
  const surfaces = useMemo(() => zone.getSurfaceMeshes(), [zone, zone.scene]);
  const legs = useMemo(() => {
    const list = points.map(waypoint);
    const legs = [];
    if (circular && list.length > 2) list.push(list[0]);
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1], b = list[i];
      const issue = legIssue(a, b, zone, surfaces);
      legs.push({ a, b, issue, index: i, center: Vector3.Center(a, b) });
    }
    return legs;
  }, [points, circular, zone, surfaces]);
  useLayoutEffect(() => {
    const clear = [], warn = [];
    for (const { a, b, issue } of legs) {
      (issue ? warn : clear).push(...arrows(elevated(a, 0.28), elevated(b, 0.28)));
    }
    const reset = guide(zone.scene, 'patrol-guide', clear);
    const errors = guide(zone.scene, 'patrol-warning', warn, '#ff7754');
    return () => { reset?.(); errors?.(); };
  }, [zone, legs]);
  return legs;
}
