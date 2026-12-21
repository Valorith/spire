import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { gameController } from '../../../../viewer/controllers/GameController';
import { spawnPreviewEntry, spawnYaw } from '../../../../viewer/helpers/spawnPlacement';
import { sceneSubject } from '../../../../viewer/helpers/scenePicking';
import { entityPoint, modelPercent, recordKey } from './layout';
import { captureGesture } from '../library/gesture';

export function collectTargets(spawns, doors, locations) {
  const { SpawnController: actors, ZoneController: zone } = gameController;
  const targets = [];
  const add = (kind, row, mesh, actor) => {
    const point = entityPoint(kind, row);
    if (!point || !row.id) return;
    const npc = kind === 'npc' && spawnPreviewEntry(row.spawnentries, actor?.spawnEntry.npcTypeId)?.npc_type;
    const nativeSize = actor && npc && (npc.size || 6 * Math.abs(mesh.scaling.y));
    targets.push({ kind, row, point, mesh, npc, actor, nativeSize });
  };
  for (const row of spawns) {
    const actor = actors.spawns[row.id];
    add('npc', row, actor?.rootNode ?? actors.missingSpawnMarkers.get(row.id), actor);
  }
  const leaves = new Map(zone.doorNode?.getChildren().map(m => [m.dataReference?.id, m]));
  for (const row of doors) add('door', row, leaves.get(row.id));
  const props = new Map();
  for (const mesh of zone.scene.meshes) {
    const ref = mesh.metadata?.sceneLocation;
    if (ref) props.set(ref.kind + '/' + ref.id, mesh);
  }
  for (const kind of ['object', 'groundSpawn', 'trap', 'zonePoint']) {
    for (const row of locations[kind] || []) add(kind, row, props.get(kind + '/' + row.id));
  }
  return targets;
}

export function resolveTargets(targets, references) {
  const byKey = new Map(targets.map(item => [recordKey(item), item]));
  return references.map(({ kind, id, row }) => {
    const found = byKey.get(kind + '/' + id);
    if (found) return found;
    const point = row && entityPoint(kind, row);
    return point && { kind, row, point };
  }).filter(Boolean);
}

export function pickTarget(event) {
  const hit = sceneSubject(gameController, event, true);
  return hit?.id ? { kind: 'npc', id: hit.id } :
    hit?.door ? { kind: 'door', id: hit.door } : hit?.location;
}

export const refFor = item => ({ kind: item.kind, id: item.row.id, row: item.row });

function insideBox(targets, left, top, w, h) {
  const { canvas, ZoneController: zone } = gameController;
  const { scene } = zone;
  const rect = canvas.getBoundingClientRect();
  const matrix = scene.getTransformMatrix();
  const surfaces = zone.getSurfaceMeshes();
  const result = [];
  for (const item of targets) {
    const { mesh, actor } = item;
    if (!mesh || mesh.isDisposed() || !mesh.isEnabled() || actor?.bodyCulled || mesh.isVisible === false) continue;
    const center = actor ? Vector3.Center(mesh.getAbsolutePosition(), actor.nameplateMesh?.getAbsolutePosition() ?? mesh.position) :
      mesh.getBoundingInfo().boundingBox.centerWorld;
    const screen = Vector3.TransformCoordinates(center, matrix);
    const x = (screen.x + 1) * rect.width / 2, y = (1 - screen.y) * rect.height / 2;
    if (screen.z < 0 || screen.z > 1 || x + rect.left < left || x + rect.left > left + w ||
      y + rect.top < top || y + rect.top > top + h) continue;
    const ray = scene.createPickingRay(x, y, null, scene.activeCamera);
    const wall = zone.pickVisibleSurface(ray, surfaces);
    if (wall && wall.pickedMesh !== mesh && wall.distance + 0.1 < Vector3.Distance(ray.origin, center)) continue;
    result.push(refFor(item));
    if (result.length > 64) break;
  }
  return result;
}

// Shift+tap toggles an entity. A longer gesture adds only visible centers
// inside the rectangle. Capture before Babylon starts a pan or selects a row.
export function listenForSelection(getTargets, complete, requireShift = true, blocked = () => false) {
  const { canvas } = gameController;
  let cancel;
  const start = e => {
    if (e.target !== canvas || (requireShift && !e.shiftKey) || blocked() || e.button !== 0 || e.ctrlKey || e.altKey ||
      e.metaKey || !e.isPrimary || cancel || gameController.CameraController?.drag ||
      document.pointerLockElement || document.querySelector('[role=dialog],[role=menu]')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    canvas.focus({ preventScroll: true });
    const box = document.createElement('div');
    box.className = 'sage-marquee';
    box.hidden = true;
    document.body.append(box);
    const measure = event => {
      const left = Math.min(e.clientX, event.clientX), top = Math.min(e.clientY, event.clientY);
      const width = Math.abs(e.clientX - event.clientX), height = Math.abs(e.clientY - event.clientY);
      box.hidden = Math.hypot(width, height) < 6;
      Object.assign(box.style, { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' });
      return [left, top, width, height];
    };
    const cleanup = () => { box.remove(); cancel = null; };
    const stop = captureGesture({ pointerId: e.pointerId, currentTarget: canvas }, measure, end => {
      const bounds = measure(end);
      const tap = box.hidden;
      cleanup();
      const rows = tap ? [pickTarget(end)].filter(Boolean) : insideBox(getTargets(), ...bounds);
      if (rows.length) complete(rows, tap);
    }, cleanup);
    cancel = () => { stop(); cleanup(); };
  };
  window.addEventListener('pointerdown', start, true);
  return () => { cancel?.(); window.removeEventListener('pointerdown', start, true); };
}

// Apply changes to render transforms only. Never pass preview values to
// a spawn writer, a door's dataReference or the collision cache.
export function previewSelection(items) {
  const actors = gameController.SpawnController;
  const originals = items.map(({ mesh, actor, point }) => {
    if (!mesh || mesh.isDisposed()) return null;
    const floor = actor ? actors.getSpawnGroundY(actor) : point.y;
    const snapshot = {
      position: mesh.position.clone(), scaling: mesh.scaling.clone(), rotation: mesh.rotation.clone(),
      lift: mesh.position.y - floor, floor, instance: actor?.instance?.position.clone(),
    };
    if (mesh.metadata?.sceneLocation) mesh.metadata.layoutPreview = true;
    return snapshot;
  });
  let done = false;
  const apply = next => {
    if (done) return;
    items.forEach(({ mesh, actor, row, kind, point }, i) => {
      const start = originals[i];
      if (!start || mesh.isDisposed()) return;
      const pose = next?.[i];
      if (pose) {
        const ratio = pose.scale / modelPercent(kind, row);
        start.scaling.scaleToRef(ratio, mesh.scaling);
        mesh.rotation.y = spawnYaw(pose.heading);
        if (pose.incline !== (row.incline ?? 0)) mesh.rotation.z = -spawnYaw(pose.incline);
        else mesh.rotation.z = start.rotation.z;
        mesh.position.copyFrom(pose.point);
        if (mesh.metadata?.workspaceMarker) mesh.position.y += 1;
        if (mesh.metadata?.missingSpawnModel) mesh.position.y += start.lift;
        if (actor) {
          if (pose.point.equalsWithEpsilon(point, 0.000001)) mesh.position.y = start.floor;
          mesh.position.y += start.lift * ratio;
          actor.instance?.position.copyFrom(mesh.position);
        }
      } else {
        mesh.scaling.copyFrom(start.scaling);
        mesh.rotation.copyFrom(start.rotation);
        mesh.position.copyFrom(start.position);
        if (start.instance) actor.instance?.position.copyFrom(start.instance);
        if (mesh.metadata?.sceneLocation) delete mesh.metadata.layoutPreview;
      }
      mesh.computeWorldMatrix(true);
      actor?.updateNameplatePosition();
    });
    if (!next) done = true;
  };
  return { apply, restore: () => apply(null) };
}
