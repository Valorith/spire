import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { useAlertContext } from '../../context/alerts';
import { createSpawnWriter, saveSpawnPosition, spawnFields } from '../spire/nav-bar/spawn-nav/spawn-edits';

export function useZoneEdits({ Spire, gameController, selectedZone, setSpawns }) {
  const { openAlert } = useAlertContext();
  const pending = useRef(new Set());
  const [revision, bumpRevision] = useReducer((n) => n + 1, 0);

  const publish = useCallback((id, values) => {
    setSpawns((rows) => rows.map((row) => row.id === id ? { ...row, ...values } : row));
    const controller = gameController.SpawnController;
    const current = controller.spawns[id]?.spawnEntry;
    if (current) {
      controller.moveSpawn({ ...current, ...values });
    }
  }, [setSpawns, gameController]);

  const writer = useMemo(() => createSpawnWriter({
    save(row, saved) {
      const api = new Spire.SpireApiTypes.Spawn2Api(...Spire.SpireApi.cfg());
      return saveSpawnPosition(api, row, saved);
    },
    settled(row, failed, conflict) {
      if (gameController.ZoneController.zoneName !== selectedZone?.short_name) {
        return;
      }
      publish(row.id, Object.fromEntries(spawnFields.map((key) => [key, row[key]])));
      if (!failed) {
        return;
      }
      bumpRevision();
      if (conflict) {
        openAlert(`Spawn #${row.id} changed on the server. Reload the zone before continuing.`, 'warning');
        return;
      }
      openAlert(`Could not save spawn #${row.id}. Restored saved values.`, 'warning');
    },
  }), [Spire, selectedZone, gameController, publish, openAlert]);

  const changeSpawn = useCallback((spawn, values) => {
    writer.change(spawn, values);
    publish(spawn.id, values);
  }, [writer, publish]);

  const trackEdit = useCallback((promise) => {
    const edits = pending.current;
    edits.add(promise);
    const done = () => edits.delete(promise);
    promise.then(done, done);
    return promise;
  }, []);

  const flushEdits = useCallback(async () => {
    // A failed autosave restores its last acknowledged row. Keep the user in
    // the scene to see that rollback before leaving or copying the zone.
    // Include edits started while earlier requests were still in flight.
    let saved = true;
    do {
      const [positions, records] = await Promise.all([
        writer.flushAll(),
        Promise.allSettled([...pending.current]),
      ]);
      if (positions.includes(null) || records.some((result) => result.status === 'rejected')) {
        saved = false;
      }
    } while (writer.hasChanges() || pending.current.size);
    return saved;
  }, [writer]);

  useEffect(() => {
    const beforeUnload = (event) => {
      if (!writer.hasChanges() && !pending.current.size) {
        return;
      }
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      void writer.flushAll();
    };
  }, [writer]);

  return { changeSpawn, flushSpawn: writer.flush, revision, trackEdit, flushEdits };
}
