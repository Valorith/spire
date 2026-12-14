import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useAlertContext } from '../../context/alerts';
import { createSpawnWriter, readSpawn, saveSpawnPosition, spawnFields } from '../spire/nav-bar/spawn-nav/spawn-edits';

export function useZoneEdits({ Spire, gameController, selectedZone, setSpawns }) {
  const { openAlert } = useAlertContext();
  const pending = useRef(new Set());
  const failures = useRef(0);
  const [revision, bumpRevision] = useReducer((n) => n + 1, 0);

  // A lost insert response may mean the record already exists. The zone
  // provider survives closing a tool and switching between Edit and Play.
  // Only loading the zone again reconciles its records. Keep other kinds
  // and edits to existing records available in the meantime.
  const [unconfirmed, setUnconfirmed] = useState({});
  const generation = gameController.ZoneController.loadGeneration;
  const markUnconfirmedPlacement = kind => setUnconfirmed(prev => ({ ...prev, [kind]: generation }));
  const placementWarning = kind => unconfirmed[kind] === generation
    ? 'Save unconfirmed. Reload the zone before retrying.' : '';

  const publish = useCallback((id, values) => {
    setSpawns((rows) => rows.map((row) => row.id === id ? { ...row, ...values } : row));
    const controller = gameController.SpawnController;
    const current = controller.spawns[id]?.spawnEntry;
    if (current) {
      controller.moveSpawn({ ...current, ...values });
    }
  }, [setSpawns, gameController]);

  const writer = useMemo(() => createSpawnWriter({
    save: (row, saved) => saveSpawnPosition(Spire, row, saved),
    read: (id) => readSpawn(Spire, id),
    settled(row, failed, conflict, unknown) {
      if (failed) {
        failures.current++;
      }
      if (gameController.ZoneController.zoneName !== selectedZone?.short_name) {
        return;
      }
      publish(row.id, Object.fromEntries(spawnFields.map((key) => [key, row[key]])));
      if (!failed) {
        return;
      }
      bumpRevision();
      if (unknown) {
        openAlert(`Could not confirm the save for spawn #${row.id}. Reload the zone to check its position.`, 'warning');
        return;
      }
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
    promise.then(done, () => {
      failures.current++;
      done();
    });
    return promise;
  }, []);

  const flushEdits = useCallback(async () => {
    // B may start and fail while A is still saving, disappearing before the
    // next snapshot. Count failures over this exit attempt only.
    const before = failures.current;
    do {
      await Promise.all([writer.flushAll(), Promise.allSettled([...pending.current])]);
    } while (writer.hasChanges() || pending.current.size);
    return before === failures.current;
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

  return { changeSpawn, flushSpawn: writer.flush, revision, trackEdit, flushEdits,
    placementWarning, markUnconfirmedPlacement };
}
