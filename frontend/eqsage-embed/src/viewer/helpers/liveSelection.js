import { liveWalkHit } from './liveWalk.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Ray } from '@babylonjs/core/Culling/ray.core.js';

// Thin instance picking on pointer movement would test the whole crowd.
// On a confirmed click, test one coarse sphere per actor and intersect only
// nearby body parts in the exact instance transform used for this frame.
export function pickLiveActor(zone, event, actors, visible, plates) {
  const scene = zone.scene;
  const rect = scene.getEngine().getRenderingCanvas().getBoundingClientRect();
  const ray = scene.createPickingRay(event.clientX - rect.left, event.clientY - rect.top, null, scene.activeCamera);
  let limit = zone.pickVisibleSurface(ray, zone.getSurfaceMeshes())?.distance ?? Infinity;
  // Text can be behind a nearer body. Use its world distance to prune
  // farther instances, then compare the remaining triangles on this ray.
  const label = plates.pick(ray, limit, actors, visible);
  let closest = label?.actor;
  if (label) limit = label.distance;
  const center = new Vector3();
  const world = new Matrix(), inverse = new Matrix();
  for (const a of actors.values()) {
    if (!visible[a.category] || !Number.isFinite(a.groundY)) continue;
    const group = a.model;
    // The asynchronous pose can finish between a click and the first
    // render of its instance data. Until then the marker is still visible.
    if (!group?.parts.length || !group.buffer || a.drawIndex == null || (group.walk && !group.walk.settings)) {
      center.set(a.y, a.z, a.x);
      const distance = Vector3.Distance(center, ray.origin);
      if (distance < limit && ray.intersectsSphere({ center, radius: Math.max(1, distance * .008) })) {
        closest = a;
        limit = distance;
      }
      continue;
    }
    const height = group.top * a.scale;
    center.set(a.y, a.groundY + height / 2, a.x);
    const radius = Math.hypot(group.radius * a.scale, height / 2);
    // The sphere test uses an infinite ray. Skip bodies behind a wall
    // or a closer hit before skinning any vertices for this click.
    if (Vector3.DistanceSquared(center, ray.origin) > (limit + radius) ** 2 ||
        !ray.intersectsSphere({ center, radius })) continue;
    Matrix.FromArrayToRef(group.buffer, a.drawIndex * 16, world);
    world.invertToRef(inverse);
    const local = Ray.Transform(ray, inverse);
    for (const part of group.parts) {
      let distance;
      if (group.walk) {
        distance = liveWalkHit(local, part, a);
      } else {
        const hit = part.intersects(local, false, undefined, false, world);
        if (!hit.hit) continue;
        distance = hit.distance;
      }
      if (distance < limit) {
        limit = distance;
        closest = a;
      }
    }
  }
  return closest;
}

// Project just the selected body. ResizeObserver keeps layout reads off the
// render path, and a moving entity never has to publish React state.
export function anchorLivePanel(scene, actor, panel, header, destination, confirming = false) {
  const canvas = scene.getEngine().getRenderingCanvas();
  let rect, width, height, top, lastX, lastY;
  let hovered = false;
  const measure = () => {
    rect = canvas.getBoundingClientRect();
    width = panel.offsetWidth;
    height = panel.offsetHeight;
    top = header.getBoundingClientRect().bottom + 8;
    lastX = lastY = undefined;
  };
  const observer = new ResizeObserver(measure);
  for (const element of [canvas, panel, header]) observer.observe(element);
  measure();
  // A moving target shouldn't pull the menu out from under a click.
  const enter = () => { hovered = true; };
  const leave = () => { hovered = false; };
  panel.addEventListener('pointerenter', enter);
  panel.addEventListener('pointerleave', leave);
  const project = () => {
    if (lastX !== undefined && (hovered || document.activeElement?.tagName === 'INPUT' &&
        panel.contains(document.activeElement))) return;
    const camera = scene.activeCamera;
    if (!camera) return;
    const view = camera.getViewMatrix().m;
    const x = destination?.y ?? actor.y;
    const z = destination?.x ?? actor.x;
    const h = actor.model?.parts.length ? actor.model.top * actor.scale : 0;
    const baseY = Number.isFinite(actor.groundY) ? actor.groundY : actor.z - (actor.offset || 0);
    const y = destination ? destination.z : h ? baseY + h * .53 : actor.z;
    const depth = view[2] * x + view[6] * y + view[10] * z + view[14];
    const focal = rect.height * Math.abs(camera.getProjectionMatrix().m[5]) / 2;
    const px = rect.left + rect.width / 2 + (view[0] * x + view[4] * y + view[8] * z + view[12]) * focal / depth;
    const py = rect.top + rect.height / 2 - (view[1] * x + view[5] * y + view[9] * z + view[13]) * focal / depth;
    const onScreen = depth > 0 && px >= rect.left && px <= rect.right && py >= rect.top && py <= rect.bottom;
    // A confirmation must stay reachable even when its subject walks
    // behind the camera or a resize moves the destination off screen.
    const visibility = onScreen || confirming ? 'visible' : 'hidden';
    if (panel.style.visibility !== visibility) panel.style.visibility = visibility;
    if (!onScreen) {
      if (confirming) {
        if (lastX == null) {
          lastX = Math.round(rect.left + (rect.width - width) / 2);
          lastY = Math.round(Math.max(top, rect.bottom - height - 10));
          panel.style.transform = `translate3d(${lastX}px,${lastY}px,0)`;
        }
        if (panel.dataset.tail !== 'none') panel.dataset.tail = 'none';
      }
      return;
    }
    const radius = destination ? 1 : (actor.model?.radius || 1) * (actor.scale || 1);
    const gap = Math.min(rect.width * .24, Math.max(27, radius * focal / depth * .95 + 18));
    const right = rect.right - px, left = px - rect.left;
    // Retain the previous side through small shifts near the threshold.
    const room = width + gap + 12;
    const flip = panel.dataset.tail === 'right'
      ? right < room + 28 && left + 28 > right
      : right < room && left > right;
    const stacked = Math.max(left, right) < width + 35;
    const x0 = stacked ? px - width / 2 : flip ? px - gap - width : px + gap;
    const y0 = stacked ? rect.bottom - height - 10 : py - height / 2;
    const dx = Math.round(Math.max(rect.left + 10, Math.min(rect.right - width - 10, x0)));
    const dy = Math.round(Math.max(top, Math.min(rect.bottom - height - 10, y0)));
    if (lastX !== dx || lastY !== dy) {
      panel.style.transform = `translate3d(${dx}px,${dy}px,0)`;
      lastX = dx;
      lastY = dy;
    }
    const side = stacked ? 'none' : flip ? 'right' : 'left';
    if (panel.dataset.tail !== side) panel.dataset.tail = side;
    const offset = Math.round(Math.max(18, Math.min(height - 18, py - dy))) + 'px';
    if (panel.style.getPropertyValue('--tail') !== offset) panel.style.setProperty('--tail', offset);
  };
  project();
  scene.registerAfterRender(project);
  return () => {
    panel.removeEventListener('pointerenter', enter);
    panel.removeEventListener('pointerleave', leave);
    observer.disconnect();
    scene.unregisterAfterRender(project);
    panel.style.visibility = '';
    panel.style.transform = '';
    delete panel.dataset.tail;
  };
}
