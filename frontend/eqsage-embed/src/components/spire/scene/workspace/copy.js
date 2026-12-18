import { v4 } from 'uuid';
import { useMainContext } from '../../../main/context';
import { useZoneContext } from '../../../zone/zone-context';
import { useAlertContext } from '../../../../context/alerts';
import { gameController } from '../../../../viewer/controllers/GameController';
import { postEdit, RecordConflict, editRejectionMessage } from '../../record-edit';
import { spawnPayload } from '../../nav-bar/spawn-nav/spawn-edits';
import { entryPayload } from '../../nav-bar/spawn-nav/spawn-entries';
import { doorEdits } from '../../door-edits';
import { loadDoorsForZone } from '../../door-loader';
import { modelKey } from '../../drawers/location-data';
import { previewModel } from '../library/preview-model';
import { copySpawn, createSpawn } from '../create-spawn';
import { atPoint } from '../draft-actor';

const resources = { npc: 'spawn_2', door: 'door', object: 'object', groundSpawn: 'ground_spawn',
  trap: 'trap', zonePoint: 'zone_point' };

function copyRow({ kind, row, point, heading }) {
  const position = { x: point.z, y: point.x, z: point.y, heading };
  const resource = resources[kind];
  if (kind === 'npc') {
    return { resource, position, name: v4(), source: {
      ...spawnPayload(row), spawngroup: row.spawngroup,
      spawnentries: row.spawnentries.map(e => entryPayload(e, row.spawngroup_id)),
    } };
  }
  const source = { ...row };
  if (kind === 'object' || kind === 'groundSpawn') delete source.zone;
  if (kind === 'object' || kind === 'door') delete source.item;
  return { resource, position, source };
}

export function useCopySelection(locations, template) {
  const { Spire, selectedZone } = useMainContext();
  const { markUnconfirmedPlacement, trackEdit, flushEdits, setDoors, loadCallback } = useZoneContext();
  const { openAlert } = useAlertContext();
  const zone = gameController.ZoneController;
  const scene = zone.scene;
  return async (items, link, finishPreview, uniqueNpc) => {
    const kinds = new Set(items.map(item => item.kind));
    if (zone.doorNode) await doorEdits(zone.doorNode).flush();
    if (!await flushEdits() || zone.scene !== scene || scene.isDisposed) throw new RecordConflict(null, 'Scene changed.');
    let saved;
    try {
      // Match Duplicate for one live spawn. Commit a template or selection
      // as one layout, even when a template happens to contain just one NPC.
      if (!template && items.length === 1 && items[0].kind === 'npc') {
        const { point, heading, row } = items[0];
        saved = [await trackEdit(uniqueNpc ? createSpawn(Spire, selectedZone, uniqueNpc, point, {
          heading, respawntime: row.respawntime, variance: row.variance, newName: uniqueNpc.name,
        }) : copySpawn(Spire, selectedZone, row, atPoint(point, heading), link ? 'link' : 'copy'))];
      } else {
        saved = await trackEdit(postEdit(Spire, 'scene_copy', {
          zone: selectedZone.short_name, version: selectedZone.version ?? 0, zone_id: selectedZone.zoneidnumber,
          link, rows: items.map(copyRow),
        }));
      }
      if (!Array.isArray(saved) || saved.length !== items.length || saved.some((row, i) => !row?.id ||
          row.id === items[i].row.id || (items[i].kind === 'npc' && !row.spawnentries?.length))) {
        throw new Error('Invalid copy response');
      }
    } catch (err) {
      if (!editRejectionMessage(err, 'Copy failed')) kinds.forEach(markUnconfirmedPlacement);
      throw err;
    }
    finishPreview();
    if (scene !== zone.scene || scene.isDisposed) return;
    const tasks = [];
    if (kinds.has('door')) tasks.push(loadDoorsForZone({ Spire, selectedZone, gameController, forceReload: true })
      .then(data => { if (!data.cancelled) setDoors([...data.doors]); }));
    if (kinds.has('trap')) locations.retryTraps();
    if (kinds.has('zonePoint')) locations.retryPoints();
    if (kinds.has('object')) locations.retryObjects();
    if (kinds.has('groundSpawn')) locations.retryGround();
    const spawns = [];
    for (const [index, item] of items.entries()) {
      if (item.kind !== 'npc') continue;
      const npcs = new Map(item.row.spawnentries.map(entry => [entry.npc_id, entry.npc_type]));
      const spawn = saved[index];
      spawn.spawnentries = spawn.spawnentries.map(e => ({ ...e, npc_type: e.npc_type ?? npcs.get(e.npc_id) }));
      spawns.push(spawn);
    }
    if (spawns.length) tasks.push(loadCallback({ type: 'batch', spawns }));
    const result = await Promise.allSettled(tasks);
    if (result.some(r => r.status === 'rejected')) openAlert('Saved. Reload to refresh the scene.', 'warning');
    else openAlert(items.length === 1 ? 'Copy placed' : 'Placed ' + items.length + ' copies');
  };
}

// Import isolated models with bounded concurrency. The originals keep their
// targeting, animation and collision throughout the gesture.
export function previewCopies(items, model, report) {
  const { scene } = gameController.ZoneController;
  let cancelled = false, index = 0, poses;
  const models = new Map();
  const load = async () => {
    while (!cancelled && index < items.length) {
      const i = index++;
      const { kind, row, npc } = items[i];
      if (kind === 'trap' || kind === 'zonePoint') continue;
      const asset = kind === 'npc' ? npc || row.spawnentries?.[0]?.npc_type :
        kind === 'groundSpawn' ? { idfile: row.name } : { name: modelKey(row.objectname || row.name) };
      if (!asset) continue;
      const mesh = await previewModel({ kind, row: asset, ghost: kind === 'npc' }, scene, () => cancelled).catch(error => {
        if (!cancelled) console.warn('Unable to preview ' + kind + ' #' + row.id, error);
        return null;
      });
      if (!mesh) continue;
      if (cancelled) { mesh.dispose(); return; }
      models.set(i, mesh);
      model.meshes.push(...mesh.meshes);
      if (poses) mesh.place(poses[i]);
    }
  };
  model.meshes = [];
  report({ loading: true });
  const count = items.filter(({ kind }) => kind !== 'trap' && kind !== 'zonePoint').length;
  Promise.all([load(), load(), load()]).then(() => {
    if (!cancelled) report({ loading: false, missing: count - models.size });
  });
  return {
    apply(next) {
      if (cancelled) return;
      poses = next;
      models.forEach((mesh, i) => mesh.place(next[i]));
    },
    restore() {
      if (cancelled) return;
      cancelled = true;
      models.forEach(mesh => mesh.dispose());
      model.meshes = [];
    },
  };
}
