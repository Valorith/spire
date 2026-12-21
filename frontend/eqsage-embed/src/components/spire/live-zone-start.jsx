import React, { useLayoutEffect, useRef, useState } from 'react';
import { Dialog } from '@mui/material';
import PowerSettingsNew from '@mui/icons-material/PowerSettingsNew';

const errors = {
  no_capacity: 'No idle zone server is available.',
  locked: 'This zone is locked.',
  invalid: 'This base zone is unavailable.',
  unavailable: 'World is unavailable.',
  disabled: 'Zone start is no longer available.',
  unknown: 'Start unconfirmed. Reconnect to check the zone.',
};

// Only a confirmation click may send the POST. Retry read-only discovery
// while World boots, allowing for its two-second discovery cache.
export function LiveZoneStart({ api, target, session, instance, title, feedback, ready, revoke, recheck }) {
  const [confirming, setConfirming] = useState(false);
  const sending = useRef(false);
  const owner = useRef(null);
  useLayoutEffect(() => {
    const scope = new AbortController();
    owner.current = scope;
    return () => scope.abort();
  }, [api, target, session, instance]);
  useLayoutEffect(() => {
    if (confirming) return session.pause();
  }, [confirming, session]);

  async function start() {
    if (!confirming || sending.current || feedback.pending) return;
    setConfirming(false);
    const { signal } = owner.current;
    const current = () => !signal.aborted && !document.hidden && session.controller.play === session &&
      api.isCurrent?.() !== false;
    if (!current()) return;

    sending.current = true;
    feedback.setPending(`Starting ${title}…`);
    let accepted = false;
    const fail = text => feedback.notify({ error: true, text });
    // Keep the current instance usable. The next action after an ambiguous
    // dispatch must be read-only discovery, even when Live is connected.
    const uncertain = (text = errors.unknown) => {
      if (current()) recheck();
      fail(text);
    };
    const denied = () => {
      if (current()) revoke();
      uncertain(errors.disabled);
    };
    const rejected = status => {
      if (status === 'disabled') return denied();
      if (status === 'unknown' || !Object.hasOwn(errors, status)) return uncertain();
      fail(errors[status]);
    };
    try {
      const { data } = await api.v1().post('eqemuserver/live-zone-start',
        { zone: Number(target.zone), version: 0, instance: 0, confirm: true }, { timeout: 12000 });
      if (data?.status !== 'starting' && data?.status !== 'running') {
        return rejected(data?.status);
      }
      accepted = true;
      const deadline = performance.now() + 15000;
      for (let i = 0; i < 7 && performance.now() < deadline; i++) {
        if (!current()) break;
        await new Promise(resolve => {
          const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', finish);
            resolve();
          };
          const timer = setTimeout(finish, i === 0 ? 400 : 2100);
          signal.addEventListener('abort', finish, { once: true });
        });
        if (!current() || performance.now() >= deadline) break;
        const { data: list } = await api.v1().get('eqemuserver/live-positions', {
          params: { ...target, action: 'instances' }, timeout: 5000, signal,
        });
        if (!current()) break;
        if (list?.status !== 'ok' || list.actions !== true) return denied();
        if (Array.isArray(list.instances) && list.instances.includes(0)) {
          ready(list.instances);
          return;
        }
      }
      if (current()) return uncertain('Zone startup timed out. Reconnect to check the zone.');
      feedback.notify({ text: `World accepted the start of ${title}.` });
    } catch (error) {
      const code = error.response?.status;
      if (code === 401 || code === 403) return denied();
      if (accepted) return uncertain('World accepted the start. Reconnect to check the zone.');
      if (code === 429) return fail('Too many requests. Try again shortly.');
      rejected(error.response?.data?.status);
    } finally {
      sending.current = false;
      feedback.setPending(null);
    }
  }

  return <>
    <button type="button" className="live-start-zone" disabled={feedback.pending} aria-haspopup="dialog"
      onClick={() => setConfirming(true)}><PowerSettingsNew />{instance == null ? 'Start zone' : 'Start base zone'}</button>
    {confirming && <Dialog open aria-labelledby="spire-start-title" onClose={() => setConfirming(false)}
      sx={{ zIndex: 200150 }} PaperProps={{ className: 'sage-leather sage-zone-confirm' }}>
      <strong id="spire-start-title">Start {title}{instance != null ? ' (base zone)' : ''} on the game server?</strong>
      <div>
        <button type="button" autoFocus onClick={() => setConfirming(false)}>Cancel</button>
        <button type="button" className="start" disabled={feedback.pending} onClick={start}>Start zone</button>
      </div>
    </Dialog>}
  </>;
}
