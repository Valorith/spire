import React, { useLayoutEffect, useState } from 'react';
import { Dialog } from '@mui/material';
import PowerSettingsNew from '@mui/icons-material/PowerSettingsNew';
import Refresh from '@mui/icons-material/Refresh';
import Replay from '@mui/icons-material/Replay';
import { zoneControl, zoneDetails } from './zone-activity.js';
import { listZones } from './use-zone-controls.js';
import './zone-controls.scss';

const errors = {
  no_capacity: 'No idle zone server is available. Stop an empty dynamic zone or ask an admin to add capacity.',
  locked: 'This zone is locked.',
  invalid: 'This base zone is unavailable.',
  unavailable: 'World is unavailable.',
  disabled: 'Zone control is no longer available.',
  occupied: 'A player is in the zone or entering it.',
  static: 'This is a permanent zone.',
  inactive: 'The activity window expired.',
  stale: 'The zone changed. Refresh to check it again.',
};
const label = { start: 'Start', stop: 'Stop', restart: 'Restart', hold: 'Keep active' };
const progress = { start: 'Starting', stop: 'Stopping', restart: 'Restarting', hold: 'Keeping active' };

function wait(ms, signal) {
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}

export function ZoneButton({ controls, instance, blocked = false, refreshable = false }) {
  const { uncertain, held, startable, controllable, starting, feedback, open, refresh, eligible, info } = controls;
  const unavailable = refreshable && eligible && info?.status === 'offline';
  if (blocked || !(startable || controllable || starting || uncertain || unavailable)) return null;
  const start = startable && !uncertain;
  // Control is always for the base, never the instance in the selector.
  const retry = uncertain || starting || unavailable || (controllable && !!instance);
  const title = retry ? 'Refresh zone' : start ?
    (instance ? 'Start base zone' : 'Start zone') : 'Zone controls';
  const text = starting ? 'Starting…' : retry ? 'Refresh' : start ? title : held ? 'Active' : 'Online';
  return <>
    <button type="button" className="sage-zone-button" data-state={start ? 'off' :
    retry ? 'wait' : held ? 'held' : 'online'}
    title={title} aria-label={title} disabled={feedback.pending}
    aria-haspopup={retry ? undefined : 'dialog'}
    onClick={() => retry ? refresh() : open(start ? 'start' : 'status')}>
      {retry ? <Refresh /> : <PowerSettingsNew />}<span>{text}</span>
    </button>
    {(refreshable || !!instance) && start && <button type="button" className="sage-zone-button sage-zone-refresh"
      disabled={feedback.pending} title="Refresh zone" aria-label="Refresh zone" onClick={() => refresh()}>
      <Refresh />
    </button>}
  </>;
}

// The dialog lives outside the toolbar. Pausing Play can hide the toolbar
// and must not destroy the confirmation or abandon a dispatched operation.
export function ZoneDialog({ controls, title, instance, session, revoke }) {
  const { api, activity, target, dialog, open, close, feedback, refresh, release, recheck, held, mutation, command } = controls;
  const [details, setDetails] = useState(null);
  const confirming = dialog && dialog !== 'status';
  useLayoutEffect(() => close, [session, instance, close]);
  useLayoutEffect(() => {
    if (dialog && session) return session.pause();
  }, [!!dialog, session]);
  useLayoutEffect(() => {
    if (dialog !== 'status' || instance) return;
    let current = true;
    setDetails(null);
    const denied = () => {
      release();
      controls.onFrame({}, 'false');
      revoke?.();
      feedback.notify({ error: true, text: errors.disabled });
    };
    api.v1().post(zoneControl, { ...target, op: 'status' }, { timeout: 10000 }).then(({ data }) => {
      if (!current) return;
      if (data?.status === 'disabled') return denied();
      if (zoneDetails(data)) {
        if (activity.current() && (!data.active || activity.current().token !== data.token)) release();
        setDetails(data);
      } else setDetails({ error: errors[data?.status] || 'Zone status unavailable.' });
    }).catch(error => {
      if (!current) return;
      if ([401, 403].includes(error.response?.status)) return denied();
      setDetails({ error: 'Zone status unavailable.' });
    });
    return () => { current = false; };
  }, [dialog, instance, api, target, activity, release]);

  async function send() {
    if (!confirming || command.current || feedback.pending || document.hidden ||
        api.isCurrent?.() === false || (session && session.controller.play !== session)) return;
    const op = dialog;
    if (instance && op !== 'start') return;
    const holdVersion = controls.holdVersion.current;
    const unloading = op === 'stop' || op === 'restart';
    if (op === 'start' ? !controls.startable :
      !controls.controllable || !zoneDetails(details) || details.static || (details.occupied && op !== 'hold')) return;
    const controller = new AbortController();
    command.current = controller;
    const { signal } = controller;
    if (unloading) mutation.current = controller;
    const current = () => !signal.aborted && !document.hidden && api.isCurrent?.() !== false;
    close();
    feedback.setZonePending(`${progress[op]} ${title}…`);
    let accepted = false, reconciled = false, previousStopped = false;
    const fail = text => feedback.notify({ error: true, text: previousStopped ? `${title} stopped. ${text}` : text });
    const uncertain = (text = `${label[op]} unconfirmed. Refresh to check the zone.`) => {
      if (current()) recheck();
      fail(text);
    };
    const denied = () => {
      reconciled = true;
      if (current()) {
        controls.onFrame({}, 'false');
        revoke?.();
      }
      uncertain(errors.disabled);
    };
    const rejected = status => {
      if (status === 'disabled') return denied();
      if (!Object.hasOwn(errors, status)) return uncertain();
      if (status === 'stale' || status === 'inactive') {
        release();
        return uncertain(errors[status]);
      }
      fail(errors[status]);
    };
    try {
      const start = op === 'start';
      const { data } = await api.v1().post(start ? 'eqemuserver/live-zone-start' : zoneControl,
        start ? { ...target, confirm: true } : { ...target, op, token: details.token, confirm: true },
        { timeout: 15000 });
      if (!current()) return;
      if (op === 'restart' && data?.previous_stopped === true) {
        previousStopped = true;
        release();
        return rejected(data.status);
      }
      if (op === 'hold') {
        if (controls.holdVersion.current !== holdVersion) return;
        if (!zoneDetails(data) || data.token !== details.token || !data.active) return rejected(data?.status);
        activity.claim(target.zone, data.token);
        feedback.notify({ text: `${title} is active.` });
        return;
      }
      if (op === 'stop' && data?.status === 'stopped') {
        reconciled = true;
        release();
        refresh();
        feedback.notify({ text: `${title} stopped.` });
        return;
      }
      if (op === 'stop' || !['starting', 'running'].includes(data?.status)) return rejected(data?.status);
      accepted = true;
      release();

      // World can take a few seconds to assign a worker. Retry only reads.
      const deadline = performance.now() + 15000;
      for (let i = 0; i < 7 && current() && performance.now() < deadline; i++) {
        await wait(i === 0 ? 400 : 2100, signal);
        if (!current() || performance.now() >= deadline) break;
        const remaining = () => Math.max(1, Math.min(5000, Math.floor(deadline - performance.now())));
        let list;
        try {
          ({ data: list } = await listZones(api, target, signal, remaining()));
          if (!current()) return;
          if (list?.status === 'disabled' || (list?.status === 'ok' && list.actions !== true)) return denied();
          if (list?.status !== 'ok' || !Array.isArray(list.instances) || !list.instances.includes(0)) continue;
          // A stale discovery cannot downgrade a tracked boot to an unbound one.
          if (data.token && list.can_control !== true) continue;
          if (data.status === 'starting' && list.can_control === true) {
            if (performance.now() >= deadline) break;
            const { data: boot } = await api.v1().post(zoneControl, { ...target, op: 'status' },
              { signal, timeout: remaining() });
            if (!current()) return;
            if (boot?.status === 'disabled') return denied();
            if (!zoneDetails(boot) || (op === 'restart' && boot.token === details.token)) continue;
            // Another operator's reservation also reports starting.
            if (boot.active && !boot.static && data.token === boot.token) activity.claim(target.zone, boot.token);
          } else if (data.status === 'starting' && start) {
            activity.claim(target.zone, null);
          }
        } catch (error) {
          // World can list a new zone before its control socket accepts connections.
          const code = error.response?.status;
          if (!code || code === 408 || code === 429 || code >= 500) continue;
          throw error;
        }
        reconciled = true;
        refresh(list);
        feedback.notify({ text: `${title} is online.` });
        return;
      }
      if (current()) uncertain('Zone startup timed out. Refresh to check the zone.');
    } catch (error) {
      if (!current()) return;
      const code = error.response?.status;
      if (code === 401 || code === 403) return denied();
      if (accepted) return uncertain('World accepted the start. Refresh to check the zone.');
      if (code === 429) return fail(op === 'start' ? 'Wait five seconds before starting another zone.' :
        'Zone controls are busy. Try again shortly.');
      rejected(error.response?.data?.status);
    } finally {
      if (mutation.current === controller) {
        mutation.current = null;
        // A failed restart may already have unloaded the old base. The
        // only safe recovery is read-only discovery, never another command.
        if (current() && !reconciled) refresh();
      }
      if (command.current === controller) {
        command.current = null;
        feedback.setZonePending(null);
      }
    }
  }

  if (!dialog || !target || (instance && dialog !== 'start')) return null;
  const base = instance ? ' (base zone)' : '';
  const name = `${title}${base}`;
  const loaded = zoneDetails(details);
  const safe = loaded && !details.occupied && !details.static;
  const status = !details ? 'Checking zone…' : details.error || (details.static ? 'Permanent zone' :
    details.occupied ? 'Players present' : 'Empty dynamic zone');
  return <Dialog open aria-labelledby="spire-zone-title" onClose={close}
    sx={{ zIndex: 200150 }} PaperProps={{ className: 'sage-leather sage-zone-confirm' }}>
    {confirming ? <>
      <strong id="spire-zone-title">
        {dialog === 'hold' ? `Keep ${name} active while viewing it?` : `${label[dialog]} ${name} on the game server?`}
      </strong>
      <div key={dialog}>
        <button type="button" autoFocus onClick={close}>Cancel</button>
        <button type="button" className={dialog === 'stop' ? 'danger' : 'start'}
          disabled={feedback.pending} onClick={send}>{label[dialog]}{dialog === 'hold' ? '' : ' zone'}</button>
      </div>
    </> : <>
      <strong id="spire-zone-title">{name}</strong>
      <div className="zone-readout">
        <span role="status">{!details && <span aria-hidden="true" className="sage-wait" />}{status}</span>
        <button type="button" aria-label="Refresh zone" title="Refresh zone" onClick={() => refresh()}><Refresh /></button>
      </div>
      {loaded && !details.static && <div className="zone-commands">
        {held ?
          <button type="button" onClick={() => { release(); close(); }}>Release hold</button> :
          <button type="button" onClick={() => open('hold')}>Keep active</button>}
        {safe && <>
          <button type="button" onClick={() => open('restart')}><Replay />Restart</button>
          <button type="button" className="danger" onClick={() => open('stop')}><PowerSettingsNew />Stop</button>
        </>}
      </div>}
      <button type="button" autoFocus onClick={close}>Close</button>
    </>}
  </Dialog>;
}
