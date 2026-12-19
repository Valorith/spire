import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { colors, liveKinds, liveMarkers } from '../../viewer/helpers/liveMarkers';
import { isLiveCorpse, readPositions } from '../../viewer/helpers/livePositions';
import { LiveActions, liveActorName } from './live-actions';
import { LiveClients } from './live-clients';
import './live-mode.scss';

const endpoint = 'eqemuserver/live-positions';

// One preflight per loaded scene. A disabled or older server receives
// neither discovery calls nor background retries.
export function useLiveZone(Spire, zone, generation) {
  const [available, setAvailable] = useState(null);
  const target = useMemo(() => generation != null && zone?.zoneidnumber && Spire?.mayViewLivePositions?.()
    ? { zone: zone.zoneidnumber, version: zone.version ?? 0, instance: 0 } : null,
  [Spire, zone, generation]);
  useEffect(() => {
    setAvailable(null);
    if (!target) return;
    let current = true;
    Spire.SpireApi.v1().get(endpoint, { params: { ...target, action: 'check' } }).then(({data}) => {
      if (current && data.status === 'enabled') setAvailable(target);
    }).catch(() => {});
    return () => { current = false; };
  }, [Spire, target]);
  return [available === target ? target : null, setAvailable];
}

// The editor outlives a Live layer. An already dispatched action can finish
// after an instance switch, a hidden tab or even a return to Edit.
export function useLiveFeedback() {
  const [pending, setPending] = useState(false);
  const [notice, notify] = useState(null);
  useEffect(() => {
    if (!notice) return;
    let timer;
    const resume = () => {
      clearTimeout(timer);
      if (!document.hidden) timer = setTimeout(() => notify(null), notice.error ? 6500 : 3000);
    };
    resume();
    document.addEventListener('visibilitychange', resume);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [notice]);
  return {
    pending, setPending, notify,
    notice: notice && <div className="sage-leather sage-live-notice" role={notice.error ? 'alert' : 'status'}>{notice.text}</div>,
  };
}

export function LiveMode({ api, target, title, exit, disable, canManage, feedback }) {
  const [instances, setInstances] = useState([]);
  const [instance, select] = useState(null);
  const [status, setStatus] = useState('Connecting…');
  const [roster, setRoster] = useState([]);
  const [visible, setVisible] = useState(() => liveKinds.map(() => true));
  const [following, setFollowing] = useState(0);
  const [manage, setManage] = useState(false);
  const [selection, setSelection] = useState(null);
  const selected = selection?.actor;
  const clients = useMemo(() => roster.filter(a => a.kind === 0), [roster]);
  const header = useRef(null);
  const [hidden, setHidden] = useState(document.hidden);
  const layer = useRef(null);
  const filters = useRef(visible);
  const options = useMemo(() => roster.filter(a => visible[a.category]).map(a =>
    <option key={a.id} value={a.id}>{liveActorName(a)}{isLiveCorpse(a.kind) && '’s corpse'} · #{a.id}</option>),
  [roster, visible]);
  useEffect(() => {
    const visibility = () => setHidden(document.hidden);
    const escape = e => {
      if (e.key === 'Escape' && !e.defaultPrevented) exit();
    };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('keydown', escape);
    };
  }, [exit]);

  useEffect(() => {
    let current = true;
    api.v1().get(endpoint, { params: { ...target, action: 'instances' } }).then(({data}) => {
      if (!current) return;
      if (data.status === 'disabled') return disable();
      if (!data.instances?.length) return setStatus('Zone offline');
      setManage(data.actions === true);
      setInstances(data.instances);
      select(data.instances[0]);
    }).catch(() => { if (current) setStatus('World unavailable'); });
    return () => { current = false; };
  }, [api, target, disable]);

  useLayoutEffect(() => {
    setSelection(null);
    if (instance == null || hidden) return;
    const cancel = new AbortController();
    const { signal } = cancel;
    setStatus('Connecting…');
    setRoster([]);
    setFollowing(0);
    const markers = liveMarkers(window.gameController, (actors, id) => {
      setRoster(actors.sort((a, b) => a.kind - b.kind || a.name.localeCompare(b.name)));
      setFollowing(id ?? 0);
    }, (actor, summon) => setSelection(actor ? { actor, summon } : null));
    layer.current = markers;
    filters.current.forEach((enabled, i) => markers.filter(i, enabled));
    async function connect() {
      let result;
      try {
        do {
          result = await readPositions(api, { ...target, instance }, signal, frame => {
            if (signal.aborted) return;
            markers.apply(frame);
            if (frame.full) setStatus('');
          });
        } while (!signal.aborted && result === 'renew');
      } catch {
        result = 'offline';
      }
      if (!signal.aborted) {
        if (result === 'disabled') return disable();
        markers.apply({ full: true, changes: [], removed: [] });
        setStatus('Stream ended');
      }
    }
    connect();
    return () => {
      cancel.abort();
      markers.dispose();
      layer.current = null;
    };
  }, [api, target, instance, hidden, disable]);

  const follow = (id, choose = false) => {
    layer.current?.follow(id, choose);
    setFollowing(id);
  };
  const toggle = kind => {
    const next = visible.slice();
    next[kind] = !next[kind];
    filters.current = next;
    setVisible(next);
    layer.current?.filter(kind, next[kind]);
    if (roster.some(a => a.id === following && a.category === kind)) follow(0);
  };
  const onClient = (actor, summon) => {
    if (!layer.current?.contains(actor)) return;
    if (!visible[0]) toggle(0);
    setFollowing(0);
    if (summon) {
      layer.current.follow(0);
      layer.current.select(actor, true);
    } else {
      layer.current.follow(actor.id, true, true);
    }
  };
  return <>
    <header ref={header} className="sage-leather sage-live">
      <button type="button" onClick={exit} title="Exit Live (Esc)">Edit</button>
      <strong>Live</strong>
      <span className="live-zone">{title}</span>
      {!!instances.length && <select aria-label="Zone instance" value={instance ?? ''}
        onChange={e => select(Number(e.target.value))}>
        {instances.map(id => <option key={id} value={id}>{id ? 'Instance ' + id : 'Base zone'}</option>)}
      </select>}
      {status ? <span role="status">{status}</span> : <>
        {!!clients.length && !hidden && <LiveClients key={instance} clients={clients} selected={selected}
          manage={canManage && manage} onClient={onClient} />}
        <div className="live-filters">
          {liveKinds.map((kind, i) => <button key={kind} type="button" aria-pressed={visible[i]}
            onClick={() => toggle(i)} style={{ '--marker': colors[i] }}>
            {kind} {roster.filter(a => a.category === i).length}
          </button>)}
        </div>
        <select aria-label="Follow entity" value={following} onChange={e => follow(Number(e.target.value), true)}>
          <option value={0}>Free camera</option>
          {options}
        </select>
      </>}
    </header>
    {selected && layer.current && !hidden && <LiveActions key={`${instance}/${selected.id}/${selected.kind}/${selected.token}/${selection.summon}`}
      actor={selected} layer={layer.current} header={header} api={api} zone={{ ...target, instance }}
      manage={canManage && manage} summon={selection.summon} following={following === selected.id} follow={follow}
      feedback={feedback} />}
    {feedback.notice}
  </>;
}
