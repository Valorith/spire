import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'react';
import { createJournal, observeEdits } from '../spire/scene/workspace/journal';
import { useAlertContext } from '../../context/alerts';
import { useMainContext } from '../main/context';
import { createSpawnWriter, readSpawn, saveSpawnPosition, spawnFields } from '../spire/nav-bar/spawn-nav/spawn-edits';

export function useZoneEdits({ Spire, gameController, selectedZone, setSpawns }) {
  const { openAlert } = useAlertContext();
  const pending = useRef(new Set());
  const failures = useRef(0);
  const [revision, bumpRevision] = useReducer((n) => n + 1, 0);

  // An insert with a lost response may have committed. Only a successful
  // read of that kind in a subsequent zone load can clear the guard.
  const { unconfirmedPlacements, setUnconfirmedPlacements } = useMainContext();
  const scope = `${selectedZone?.short_name}:${selectedZone?.version ?? 0}:`;
  const generation = gameController.ZoneController.loadGeneration;
  const journal = useMemo(createJournal, [Spire, selectedZone, generation]);
  useLayoutEffect(() => Spire && observeEdits(Spire, journal), [Spire, journal]);
  const markUnconfirmedPlacement = useCallback(kind =>
    setUnconfirmedPlacements(prev => ({ ...prev, [scope + kind]: generation })),
  [scope, generation, setUnconfirmedPlacements]);
  const placementWarning = useCallback(kind => Object.hasOwn(unconfirmedPlacements, scope + kind)
    ? 'Save unconfirmed. Reload the zone before retrying.' : '', [scope, unconfirmedPlacements]);
  const reconcilePlacements = useCallback((kind, loadedGeneration) => {
    const key = scope + kind;
    setUnconfirmedPlacements(prev => {
      if (!Object.hasOwn(prev, key) || prev[key] >= loadedGeneration) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, [scope, setUnconfirmedPlacements]);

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

  return useMemo(() => ({
    changeSpawn, flushSpawn: writer.flush, hasPendingMoves: writer.hasChanges, revision, trackEdit, flushEdits,
    journal, placementWarning, markUnconfirmedPlacement, reconcilePlacements,
  }), [changeSpawn, writer, revision, trackEdit, flushEdits, journal,
    placementWarning, markUnconfirmedPlacement, reconcilePlacements]);
}
