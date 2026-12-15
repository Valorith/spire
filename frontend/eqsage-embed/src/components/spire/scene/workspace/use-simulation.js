import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useZoneContext } from '../../../zone/zone-context';
import { gameController } from '../../../../viewer/controllers/GameController';
import { available, spawnScenario } from '../../../../viewer/helpers/playScenario';
import { useAlertContext } from '../../../../context/alerts';
import { Rehearsal } from './rehearsal';
import { useVisibility } from './visibility';

function useScenarioModels(spawns, winners) {
  const { openAlert } = useAlertContext();
  const { SpawnController: actors, ZoneController: zone } = gameController;
  const { scene } = zone;
  const originals = useRef(new Map());
  const [pending, setPending] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const rows = new Map(spawns.map(s => [s.id, s]));
    const changes = [];
    const saved = originals.current;
    for (const [id, state] of saved) {
      if (winners.has(id)) continue;
      const row = rows.get(id);
      const current = actors.spawns[id]?.spawnEntry.npcTypeId;
      if (row && current === state.shown && row.spawnentries?.some(e => e.npc_id === state.before)) {
        changes.push({ row, desired: state.before, restore: true });
      } else saved.delete(id);
    }
    for (const [id, desired] of winners) {
      const row = rows.get(id);
      const current = actors.spawns[id]?.spawnEntry.npcTypeId;
      if (!row || !current || current === desired) continue;
      changes.push({ row, desired });
    }
    let index = 0, missing = 0;
    const live = () => !controller.signal.aborted && zone.scene === scene && !scene.isDisposed;
    const load = async () => {
      while (live() && index < changes.length) {
        const { row, desired, restore } = changes[index++];
        const current = actors.spawns[row.id]?.spawnEntry.npcTypeId;
        if (!current) continue;
        const previous = saved.get(row.id);
        if (restore && current !== previous?.shown) continue;
        if (!restore) saved.set(row.id, { before: previous?.before ?? current, shown: desired, row });
        try {
          await actors.updateSpawn(row, desired, { signal: controller.signal });
          if (live() && restore) saved.delete(row.id);
        } catch {
          missing++;
        }
      }
    };
    setPending(changes.length > 0);
    if (changes.length) Promise.all([load(), load(), load()]).then(() => {
      if (!live()) return;
      setPending(false);
      if (missing) openAlert('Models unavailable · ' + missing, 'warning');
    });
    return () => controller.abort();
  }, [actors, zone, scene, spawns, winners, openAlert]);
  useEffect(() => {
    const saved = originals.current;
    return () => {
      if (scene !== zone.scene || scene.isDisposed) return;
      // Leaving Play can remount the overlay without replacing the scene.
      for (const [id, { row, shown, before }] of saved) {
        if (actors.spawns[id]?.spawnEntry.npcTypeId !== shown) continue;
        actors.updateSpawn(row, before).catch(() => {});
      }
      saved.clear();
    };
  }, [scene, zone, actors]);
  return pending;
}

export function useSimulation(session, view, locations, settings) {
  const { spawns, doors } = useZoneContext();
  const { trap, zonePoint, groundSpawn, object } = locations;
  const ring = useRef(new Set());
  const preview = useMemo(() => spawnScenario(spawns, settings), [settings, spawns]);
  const excluded = useMemo(() => {
    const hidden = new Set(preview.hidden);
    if (settings?.rules) {
      for (const [kind, rows] of Object.entries({ door: doors, trap, zonePoint, groundSpawn, object })) {
        for (const row of rows || []) if (!available(row, settings)) hidden.add(kind + '/' + row.id);
      }
    }
    return hidden;
  }, [settings, preview, doors, trap, zonePoint, groundSpawn, object]);
  useVisibility(view, excluded);
  const pending = useScenarioModels(spawns, preview.winners);
  const run = useMemo(() => new Rehearsal(settings, ring.current), [settings]);
  useLayoutEffect(() => {
    if (!settings) ring.current.clear();
    if (!session || !settings) return;
    session.simulation = run;
    const { world } = session.player;
    world.doors.reset();
    world.refreshDoors();
    return () => {
      run.pause();
      if (session.simulation === run) session.simulation = null;
      if (session.controller.play === session) {
        session.player.world.doors.reset();
        session.player.world.refreshDoors();
      }
    };
  }, [settings, session, run]);
  useLayoutEffect(() => {
    if (!settings || !session) return;
    run.records(spawns, doors, trap);
    return () => run.pause();
  }, [settings, session, run, spawns, doors, trap]);
  return { run, pending, count: preview.winners.size };
}
