import { gameController } from '../../../../viewer/controllers/GameController';
import { doorEdits, newDoor, nextDoorNumber } from '../../door-edits';
import { fetchDoorsForZone, loadDoorsForZone } from '../../door-loader';
import { locationApi } from '../../drawers/location-data';
import { RecordConflict } from '../../record-edit';
import { createSpawn } from '../create-spawn';
import { locationDraft, copyName } from './placement';

// Separate the commit from redrawing the scene. A failed redraw must never
// turn a successful insert into a second insert on retry.
export async function savePlacement(Spire, zone, pose, model) {
  const { entry: { kind, row }, point, heading, scale, incline } = pose;
  if (kind === 'npc') {
    const size = scale === 100 ? undefined : Number((model.nativeScale * 6 * scale / 100).toFixed(4));
    const spawn = await createSpawn(Spire, zone, row, point, {
      heading, newName: copyName(pose), size, respawntime: pose.timer,
    });
    if (!(spawn?.id > 0)) throw new Error('Missing saved spawn');
    return spawn;
  }
  if (kind === 'door') {
    const node = gameController.ZoneController.doorNode;
    let doors;
    try {
      await doorEdits(node).flush();
      doors = await fetchDoorsForZone(Spire, zone);
    } catch {
      throw new RecordConflict(null, 'Could not check door numbers. Try again.');
    }
    if (!nextDoorNumber(doors)) throw new RecordConflict(null, 'No free door number in this zone');
    if (node.isDisposed() || gameController.ZoneController.doorNode !== node) {
      throw new RecordConflict(null, 'The zone changed. Choose a new location.');
    }
    const door = { ...newDoor(zone, row.name, doors, point), heading, size: scale, incline,
      close_timer_ms: pose.closeTimer, disable_timer: Number(pose.stayOpen) };
    const api = new Spire.SpireApiTypes.DoorApi(...Spire.SpireApi.cfg());
    const { data } = await api.createDoor({ door });
    const saved = Array.isArray(data) ? data[0] : data;
    if (!(saved?.id > 0)) throw new Error('Missing saved door');
    return saved;
  }
  const draft = locationDraft(zone, pose);
  if (kind === 'object') draft.display_name = pose.displayName;
  return locationApi(Spire, kind, zone).save(null, draft);
}

export async function showPlacement(kind, saved, { Spire, selectedZone, loadCallback, setDoors, locations }) {
  if (kind === 'npc') {
    await loadCallback({ type: 'create', spawn: saved, npcId: saved.spawnentries[0].npc_id });
  } else if (kind === 'door') {
    const result = await loadDoorsForZone({ Spire, selectedZone, gameController, forceReload: true });
    if (result.cancelled) return;
    setDoors([...result.doors]);
    const node = gameController.ZoneController.doorNode;
    doorEdits(node).selection = saved.id;
    if (!node.getChildren().some(mesh => mesh.dataReference?.id === saved.id)) {
      throw new Error('Could not display the new door');
    }
  } else {
    await locations.add(kind, saved);
  }
}
