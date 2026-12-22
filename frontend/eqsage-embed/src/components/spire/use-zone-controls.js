import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { baseZone, ZoneActivityContext } from './zone-activity.js';
import { liveIdleMs } from '../../viewer/helpers/livePositions.js';

export const listZones = (api, target, signal, timeout = liveIdleMs) =>
  api.v1().get('eqemuserver/live-positions', { params: { ...target, action: 'instances' }, signal, timeout });

const discoveryDelays = [3000, 6000, 12000, 30000];
const zoneReturnMs = 5000;
const zoneReturnChecks = 24;

// The atlas already discovers instances for its dots. In 3D, managers need
// the same lightweight result before Live is opened. Share it with Live so
// this never opens a second location stream or polls an offline zone.
export function useSceneDiscovery(controls, target, live, disable) {
  const { api, eligible, epoch, onDiscovery, supplied, release } = controls;
  const enabled = !!target && (eligible || live);
  // Opening Live reuses the list already found for Edit. It asks again only
  // when the last request could not reach World.
  const attempt = useRef({});
  useEffect(() => {
    attempt.current.live = live;
    if (live) attempt.current.retry?.();
  }, [live]);
  useEffect(() => {
    if (!enabled) {
      // A viewer stops discovery on exit. Re-entry must wait for the new
      // instance list before opening a stream to a potentially replaced zone.
      onDiscovery(null);
      return;
    }
    let request;
    let retry;
    let failures = 0;
    let returning = 0;
    const again = () => {
      clearTimeout(retry);
      // World may only be restarting. Keep an open Live view looking for it.
      // Edit and Play wait for the next explicit refresh.
      if (!attempt.current.live) return;
      if (failures) {
        retry = setTimeout(discover, discoveryDelays[Math.min(failures, discoveryDelays.length) - 1]);
      } else if (returning) {
        retry = setTimeout(discover, zoneReturnMs);
      }
    };
    attempt.current.retry = again;
    const discover = async () => {
      clearTimeout(retry);
      request?.abort();
      if (document.hidden) return;
      if (api.isCurrent?.() === false) { release(); return disable(); }
      request = new AbortController();
      const { signal } = request;
      try {
        const { data } = await listZones(api, target, signal);
        if (signal.aborted) return;
        if (data?.status === 'disabled') { release(); return disable(); }
        // World answers before its zones have registered again. Look a little
        // longer for them, but never poll a zone that was simply offline.
        const waiting = data?.status === 'ok' && !data.instances?.length;
        returning = !waiting ? 0 : failures ? zoneReturnChecks : Math.max(0, returning - 1);
        failures = 0;
        onDiscovery(data);
        again();
      } catch (error) {
        if (signal.aborted) return;
        const status = error.response?.status;
        if (status === 403) { release(); return disable(); }
        onDiscovery({ status: status === 401 ? 'expired' : 'offline' });
        failures = status === 401 ? 0 : failures + 1;
        again();
      }
    };
    if (!supplied) discover();
    document.addEventListener('visibilitychange', discover);
    return () => {
      document.removeEventListener('visibilitychange', discover);
      attempt.current.retry = null;
      clearTimeout(retry);
      request?.abort();
    };
  }, [api, target, enabled, disable, epoch, onDiscovery, supplied, release]);
}

export function useZoneControls(Spire, zone, version, enabled, feedback, plan) {
  const activity = useContext(ZoneActivityContext);
  const api = Spire?.liveApi ?? Spire?.SpireApi;
  const id = Number(zone);
  // Batch a new ownership grant with its discovery result. A synchronous
  // external-store render would open the replacement stream twice.
  const [owner, setOwner] = useState(activity.current);
  useLayoutEffect(() => {
    const sync = () => setOwner(activity.current());
    const unsubscribe = activity.subscribe(sync);
    sync();
    return unsubscribe;
  }, [activity]);
  const eligible = !!enabled && Number(version ?? 0) === 0 && Number.isInteger(id) && id > 0 && id <= 65535 &&
    Spire?.mayManageLiveEntities?.() === true && Spire?.mayViewLivePositions?.() === true;
  const target = useMemo(() => eligible ? baseZone(id) : null, [eligible, id, api]);
  const held = !!target && owner?.zone === id;
  const mutation = useRef(null);
  const command = useRef(null);
  const [state, setState] = useState({});
  const [dialog, setDialog] = useState(null);
  const { notify, setZonePending } = feedback;
  const current = state.target === target ? state : {};
  // A base can disappear during a delayed Keep active response. Releasing
  // supersedes that request even before there is a lease to release.
  const holdVersion = useRef(0);
  const release = useCallback(() => {
    holdVersion.current++;
    activity.release();
  }, [activity]);
  const close = useCallback(() => setDialog(null), []);
  useLayoutEffect(() => {
    close();
    setState({});
    if (target && activity.current()?.zone !== id) release();
  }, [target, activity, id, close, release]);

  // Edit, Play and Live share a selected zone. Switching the toolbar can
  // dismiss a dialog, but a command already sent still needs its reply.
  useLayoutEffect(() => {
    if (!target) return;
    const cancel = () => {
      if (!command.current) return;
      command.current.abort();
      command.current = mutation.current = null;
      setZonePending(null);
    };
    const invalidate = () => {
      if (!document.hidden && api.isCurrent?.() !== false) return;
      close();
      cancel();
    };
    document.addEventListener('visibilitychange', invalidate);
    window.addEventListener('storage', invalidate);
    return () => {
      document.removeEventListener('visibilitychange', invalidate);
      window.removeEventListener('storage', invalidate);
      cancel();
    };
  }, [api, target, close, setZonePending]);

  const onDiscovery = useCallback(data => {
    if (!data) {
      setState(prev => prev.info || prev.supplied ? {} : prev);
      return;
    }
    if (data?.status === 'disabled' || data?.status === 'expired' ||
        (data?.status === 'ok' && (data.actions !== true || !Array.isArray(data.instances) || !data.instances.includes(0)))) {
      release();
      close();
    }
    setState(prev => ({ ...prev, target, info: data, recheck: false }));
  }, [target, release, close]);

  const onFrame = useCallback((frame, actions) => {
    if (actions !== 'true') {
      release();
      setState(prev => prev.info?.actions === true ? { ...prev, info: { ...prev.info, actions: false } } : prev);
      close();
      return;
    }
    if (!target || activity.current()?.zone !== id) return;
    if (frame.play_active === false) {
      release();
      notify({ error: true, text: 'The zone is online but could not stay active.' });
    } else if (frame.play_active === true) {
      activity.acknowledge(id);
    }
  }, [target, id, activity, notify, release, close]);

  // A confirmed boot already has a fresh list. Only a manual refresh,
  // a stop, or a retry needs another read from World in the scene.
  const refresh = useCallback(list => {
    close();
    if (list && plan) plan.instance = 0;
    setState(prev => ({ target, epoch: (prev.epoch ?? 0) + 1, info: list,
      supplied: !!list, preferBase: !!list }));
  }, [target, close, plan]);
  const recheck = useCallback(() => {
    close();
    setState(prev => ({ ...prev, recheck: true }));
  }, [close]);
  const info = current.info;
  const valid = eligible && info?.status === 'ok' && info.actions === true && Array.isArray(info.instances);
  const running = valid && info.instances.includes(0);
  const startable = valid && !running && info.can_start === true && !info.starting;
  const controllable = running && info.can_control === true;
  return {
    api, eligible, target, activity, held, boot: held ? owner.token : null, release, onDiscovery, onFrame,
    mutation, command, holdVersion, refresh, recheck,
    epoch: current.epoch ?? 0, supplied: current.supplied, preferBase: current.preferBase,
    info, startable, controllable, starting: valid && info.starting === true,
    uncertain: !!current.recheck, dialog, open: setDialog, close, feedback,
  };
}
