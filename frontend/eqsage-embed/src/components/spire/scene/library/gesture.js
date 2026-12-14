import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Ray } from '@babylonjs/core/Culling/ray.core.js';
import { gameController } from '../../../../viewer/controllers/GameController';

// Saved props can support a new item or NPC. Leave them out of ordinary
// terrain, door and character picking everywhere else in the editor.
const placedObject = mesh => mesh.metadata?.sceneLocation?.kind === 'object' &&
  !mesh.metadata.layoutPreview && mesh.isVisible && mesh.isEnabled();

// Use the same surface predicate for the moving ghost and the final drop.
// If snapping would move it over a ledge, leave it at the original hit.
export function surfaceAt(event, snap = false, offset = { x: 0, y: 0 }) {
  const { canvas, ZoneController: zone } = gameController;
  const { clientX, clientY } = event;
  const target = document.elementFromPoint(clientX, clientY);
  if (target !== canvas && !target?.closest('.placement-pivot')) return null;
  const hit = zone.pickZoneSurface({ clientX: clientX + offset.x, clientY: clientY + offset.y },
    { objects: true, extraSurface: placedObject });
  if (!(hit?.getNormal(true, false)?.y >= 0.5)) return null;
  const point = hit.pickedPoint;
  if (!snap && !event.shiftKey) return point;
  const start = new Vector3(Math.round(point.x), point.y + 1, Math.round(point.z));
  const snapped = zone.scene.pickWithRay(new Ray(start, Vector3.Down(), 2),
    mesh => zone.terrainMeshes.has(mesh) || placedObject(mesh) || (zone.objectContainer && mesh.parent === zone.objectContainer &&
      mesh.isPickable && mesh.isVisible && mesh.isEnabled()));
  return snapped?.getNormal(true, false)?.y >= 0.5 ? snapped.pickedPoint : point;
}

// Only capture the pointer that began this operation. This bypasses native
// HTML drag images and never requests pointer lock or moves the OS cursor.
export function captureGesture(event, update, release, cancel) {
  const { pointerId, currentTarget: node } = event;
  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  let frame;
  const stop = () => {
    listeners.abort();
    cancelAnimationFrame(frame);
    if (node.hasPointerCapture(pointerId)) node.releasePointerCapture(pointerId);
  };
  const abort = () => {
    stop();
    cancel();
  };
  const owns = callback => e => {
    if (e.pointerId !== pointerId) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    callback(e);
  };
  node.setPointerCapture(pointerId);
  window.addEventListener('pointermove', owns(e => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => update(e));
  }), options);
  window.addEventListener('pointerup', owns(e => {
    stop();
    release(e);
  }), options);
  window.addEventListener('pointercancel', owns(abort), options);
  node.addEventListener('lostpointercapture', owns(abort), options);
  // A search input loses focus when its card receives the initial press.
  // Capture would mistake that ordinary focus change for leaving the app.
  window.addEventListener('blur', abort, { signal: listeners.signal });
  return stop;
}
