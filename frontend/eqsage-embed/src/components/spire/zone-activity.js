import { createContext } from 'react';

export const ZoneActivityContext = createContext(null);

// Only the server can grant or extend an activity window. Scope the local
// intention to this editor, login and base zone, never to the last tab or URL.
export const zoneControl = 'eqemuserver/live-zone-control';
export const baseZone = zone => ({ zone: Number(zone), version: 0, instance: 0 });

export function zoneDetails(data) {
  return data?.status === 'ok' && typeof data.token === 'string' && data.token !== '00000000-0000-0000-0000-000000000000' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(data.token) &&
    ['active', 'occupied', 'static'].every(k => typeof data[k] === 'boolean');
}

export function createZoneActivity(Spire) {
  const api = Spire?.liveApi ?? Spire?.SpireApi;
  const listeners = new Set();
  let lease = null, timer = null;
  const publish = () => listeners.forEach(listener => listener());
  const authorized = () => !document.hidden && api?.isCurrent?.() !== false &&
    Spire?.mayViewLivePositions?.() && Spire?.mayManageLiveEntities?.();

  function release() {
    if (!lease) return;
    clearTimeout(timer);
    lease = null;
    window.removeEventListener('storage', check);
    window.removeEventListener('pageshow', check);
    window.removeEventListener('pagehide', release);
    document.removeEventListener('visibilitychange', check);
    publish();
  }

  function check() {
    if (!authorized()) release();
  }

  // A running stream already renews the lease. During a scene load or
  // while editing without Live, renew just the existing boot, no actor scan.
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(keep, 8000);
  }

  async function keep() {
    const owner = lease;
    if (!owner || !authorized() || performance.now() - owner.ack >= 20000) return release();
    const last = owner.ack;
    const remaining = 8000 - (performance.now() - last);
    if (remaining > 0) {
      timer = setTimeout(keep, Math.ceil(remaining));
      return;
    }
    let reply;
    try {
      const result = await api.v1().post(zoneControl,
        { ...baseZone(owner.zone), op: 'keep', token: owner.token }, { timeout: 4500 });
      reply = result.data;
    } catch (error) {
      const code = error.response?.status;
      if (code && code < 500 && code !== 408 && code !== 429) {
        if (lease === owner) release();
        return;
      }
      reply = { status: 'unavailable' };
    }
    if (lease !== owner) return;
    if (!authorized()) return release();
    if (reply?.status === 'unavailable') {
      // One short network hiccup can fit inside the 20-second server lease.
      if (last !== owner.ack) {
        schedule();
        return;
      }
      if (performance.now() - last < 14500) {
        timer = setTimeout(keep, 1500);
        return;
      }
    }
    if (!zoneDetails(reply) || reply.static || !reply.active || reply.token !== owner.token) return release();
    owner.ack = performance.now();
    schedule();
  }

  function claim(zone, token) {
    release();
    if (!authorized()) return;
    lease = { zone: Number(zone), token, ack: performance.now() };
    window.addEventListener('storage', check);
    window.addEventListener('pageshow', check);
    window.addEventListener('pagehide', release);
    document.addEventListener('visibilitychange', check);
    // Older hosts can only renew by streaming and do not support keep.
    if (token) schedule();
    publish();
  }

  function acknowledge(zone) {
    if (!lease || lease.zone !== zone) return;
    lease.ack = performance.now();
    // Avoid a timer allocation per movement packet. The next scheduled
    // check only needs to run if the stream has stopped renewing.
  }

  return {
    claim, release, acknowledge,
    current: () => lease,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
