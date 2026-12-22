import React, { createContext, useState, useCallback, useContext, useEffect, useMemo } from 'react';
import {
  CAMERA_FLY_SPEED_DEFAULT,
  clampFlySpeed,
} from '../viewer/common/cameraSettings';

export const SettingsContext = createContext({});
export const useSettingsContext = () => useContext(SettingsContext);
export const zoneReloadSettings = ['webgpu', 'forceReload', 'loadStaticObjects'];

export const globalSettings = {
  flySpeed         : CAMERA_FLY_SPEED_DEFAULT,
  mouseSensitivity : 1,
  showRegions      : false,
  showWaterEffects : true,
  glow             : true,
  loadStaticObjects: true,
  webgpu           : false,
  forceReload      : false,
  clipPlane        : 10000,
  spawnLOD         : 50000,
  remoteUrl        : '',
  soundAutoPlay    : false,
  soundRepeat      : false,
  soundShuffle     : false,
  importBoundary   : false,
  showSpawns       : true,
  disableAnimations: false,
  exportObjects    : false,
};

const SPIRE_ZONE_EDITOR_SETTINGS_VERSION = 4;

const normalizeStoredOptions = (options) => {
  if (typeof window === 'undefined' || !window.__spireSagePreview) {
    return options;
  }

  const normalized = { ...options };
  const version = normalized.__spireZoneEditorSettingsVersion;
  const hasCameraSettings = version === 3 || version === SPIRE_ZONE_EDITOR_SETTINGS_VERSION;
  const range = (value, min, max, fallback) =>
    Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
  normalized.flySpeed = hasCameraSettings ? clampFlySpeed(normalized.flySpeed) : CAMERA_FLY_SPEED_DEFAULT;
  normalized.mouseSensitivity = range(normalized.mouseSensitivity, 0.25, 3, 1);
  normalized.spawnLOD = hasCameraSettings ? range(normalized.spawnLOD, 0, 50000, 50000) : 50000;
  normalized.clipPlane = range(normalized.clipPlane, 5, 30000, 10000);
  for (const [key, value] of Object.entries(globalSettings)) {
    if (typeof value === 'boolean' && typeof normalized[key] !== 'boolean') {
      delete normalized[key];
    }
  }
  normalized.glow = normalized.glow ?? false;
  // A rebuild is a repair for the open zone, not a standing preference. Left
  // on, it would convert every zone again on every visit.
  delete normalized.forceReload;
  // Version 3 persisted false even when nobody touched the scenery toggle.
  // Drop that default once. Future explicit opt-outs survive reloads.
  if (version === 3) delete normalized.loadStaticObjects;
  normalized.__spireZoneEditorSettingsVersion = SPIRE_ZONE_EDITOR_SETTINGS_VERSION;
  return normalized;
};

export const SettingsProvider = ({
  children,
  defaultOptions = globalSettings,
  storageKey = 'options',
  stateCallback = undefined,
}) => {
  const [options, setOptions] = useState(() => {
    let stored;
    try {
      stored = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    } catch {
      stored = {};
    }
    const valid = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
    return defaultOptions === globalSettings ? normalizeStoredOptions(valid) : valid;
  });
  useEffect(() => {
    try {
      const values = JSON.stringify(options, (key, value) => key === 'needsRender' ? undefined : value);
      localStorage.setItem(storageKey, values);
    } catch {
      // Keep editing with in-memory settings if storage is unavailable.
    }
  }, [options, storageKey]);

  const setOption = useCallback((itemKey, value) => {
    setOptions((options) => {
      const updated = { ...options, [itemKey]: value };
      return stateCallback ? stateCallback(itemKey, options, updated) : updated;
    });
  }, [stateCallback]);
  const contextValue = useMemo(
    () => ({
      ...defaultOptions,
      ...options,
      setOption,
    }),
    [defaultOptions, options, setOption]
  );
  return (
    <SettingsContext.Provider value={contextValue}>
      {children}
    </SettingsContext.Provider>
  );
};
