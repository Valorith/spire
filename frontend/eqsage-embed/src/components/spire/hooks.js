import { useEffect, useRef } from 'react';
import { useSettingsContext } from '../../context/settings';
import { useAlertContext } from '../../context/alerts';
import { useZoneContext } from '../zone/zone-context';
import { gameController } from '../../viewer/controllers/GameController';

export const useSettingsHook = () => {
  const settings = useSettingsContext();
  const { spawns } = useZoneContext();
  const { openAlert } = useAlertContext();
  const zone = gameController.ZoneController;
  const actors = gameController.SpawnController;
  const previousVisibility = useRef(settings.showSpawns);

  useEffect(() => {
    gameController.settings = settings;
  }, [settings]);
  useEffect(() => {
    zone.showRegions(settings.showRegions);
  }, [zone, settings.showRegions]);
  useEffect(() => {
    zone.showWaterEffects(settings.showWaterEffects);
  }, [zone, settings.showWaterEffects]);
  useEffect(() => {
    zone.showBoundaries(settings.importBoundary);
  }, [zone, settings.importBoundary]);
  useEffect(() => {
    zone.setFlySpeed(settings.flySpeed);
  }, [zone, settings.flySpeed]);
  useEffect(() => {
    zone.setClipPlane(settings.clipPlane);
  }, [zone, settings.clipPlane]);
  useEffect(() => {
    actors.setSpawnLOD(settings.spawnLOD);
  }, [actors, settings.spawnLOD]);
  useEffect(() => {
    zone.setGlow(settings.glow);
  }, [zone, settings.glow]);
  useEffect(() => {
    if (zone.scene) {
      zone.scene.animationsEnabled = !settings.disableAnimations;
    }
  }, [zone, settings.disableAnimations]);

  useEffect(() => {
    if (settings.showSpawns === previousVisibility.current) {
      return;
    }
    previousVisibility.current = settings.showSpawns;
    actors.zoneSpawnsNode?.setEnabled(settings.showSpawns);
    if (settings.showSpawns && zone.zoneLoaded && spawns.length) {
      // A zone opened with actors hidden has not allocated their models yet.
      const missing = spawns.filter((row) => !actors.spawns[row.id]);
      if (missing.length) {
        actors.addSpawns(missing, true).catch(() => openAlert('Could not show spawns', 'warning'));
      }
    }
  }, [actors, zone, openAlert, spawns, settings.showSpawns]);
};
