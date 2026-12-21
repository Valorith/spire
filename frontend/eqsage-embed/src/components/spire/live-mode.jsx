import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { colors, hideEditSpawns, liveKinds, liveMarkers } from '../../viewer/helpers/liveMarkers';
import { isLiveCorpse, liveIdleMs, LiveKind, readPositions } from '../../viewer/helpers/livePositions';
import { LiveActions, liveActorName } from './live-actions';
import { LiveClients } from './live-clients';
import { LiveZoneStart } from './live-zone-start';
import { EditorName, SpireHome } from './editor-brand';
import { Minimap } from './atlas/minimap';
import { LiveNpcLoot } from './live-npc-loot';
import { LivePlayerInventory } from './live-player-inventory';
import { PlayCameraButton } from './play-controls';
import { Delayed, SageProgress } from './sage-loading';
import './live-mode.scss';

const endpoint = 'eqemuserver/live-positions';
const noSession = () => () => {};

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
    const api = Spire.liveApi ?? Spire.SpireApi;
    const checkSession = () => {
      if (api.isCurrent?.() === false) {
        current = false;
        setAvailable(null);
      }
    };
    checkSession();
    if (!current) return;
    window.addEventListener('storage', checkSession);
    window.addEventListener('pageshow', checkSession);
    api.v1().get(endpoint, { params: { ...target, action: 'check' }, timeout: liveIdleMs }).then(({data}) => {
      if (current && data.status === 'enabled') setAvailable(target);
    }).catch(() => {});
    return () => {
      current = false;
      window.removeEventListener('storage', checkSession);
      window.removeEventListener('pageshow', checkSession);
    };
  }, [Spire, target]);
  return [available === target ? target : null, setAvailable];
}

// The editor outlives a Live layer. An already dispatched action can finish
// after an instance switch, a hidden tab or even a return to Edit.
export function useLiveFeedback() {
  const [pending, setPending] = useState(null);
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
    pending: !!pending, setPending, notify,
    notice: pending ? <Delayed>
      <div className="sage-leather sage-live-notice sage-inline-wait" role="status">
        <span className="sage-wait" role="progressbar" aria-label="Awaiting confirmation" />{pending}
      </div>
    </Delayed> : notice && <div className="sage-leather sage-live-notice" role={notice.error ? 'alert' : 'status'}>{notice.text}</div>,
  };
}

// Keep model completions local. Re-rendering the client list and follow
// options for every appearance is expensive in a busy zone.
const ModelProgress = React.forwardRef(function ModelProgress(_, ref) {
  const [progress, setProgress] = useState(null);
  React.useImperativeHandle(ref, () => (done, total) => {
    setProgress(done < total ? { done, total } : null);
  }, []);
  if (!progress) return null;
  const { done, total } = progress;
  return <Delayed>
    <div className="sage-live-progress">
      <SageProgress label="Loading models" value={done} max={total} readout={`${done} / ${total}`} />
    </div>
  </Delayed>;
});

const noAccess = { grant: null, startedBy: null };

export function LiveMode({ api, target, title, exit, disable, signIn, canManage, feedback, session, play, plan, backToMap, goHome }) {
  const starting = !!play.dialog;
  const [instances, setInstances] = useState([]);
  const [instance, select] = useState(null);
  const [status, setStatus] = useState('Connecting…');
  const expired = status === 'Session expired';
  const [attempt, setAttempt] = useState(0);
  const [startState, setStartState] = useState(null);
  const [{ grant, startedBy }, setAccess] = useState(noAccess);
  const keepActive = instance === 0 && !!session && session === startedBy && canManage;
  const { notify } = feedback;
  const preferredInstance = useRef(plan?.instance ?? null);
  useEffect(() => {
    if (plan && instance != null) plan.instance = instance;
  }, [instance, plan]);
  const [roster, setRoster] = useState({ actors: [] });
  const [visible, setVisible] = useState(() => liveKinds.map(() => true));
  const [following, setFollowing] = useState(0);
  const manage = canManage && grant !== null;
  // A late rejection belongs to the lease that dispatched the command,
  // even when a renewal keeps the same instance, layer and target.
  const revoke = () => setAccess(active => active.grant === grant ? noAccess : active);
  const [selection, setSelection] = useState(null);
  const selected = selection?.actor;
  const [inspectingKey, setInspectingKey] = useState(null);
  const selectedKey = selected && instance != null ? `${instance}/${selected.id}/${selected.kind}/${selected.token}` : null;
  const inspecting = Boolean(selectedKey && inspectingKey === selectedKey && !selection?.summon);
  useLayoutEffect(() => {
    if (session && inspecting) return session.pauseForEditor();
  }, [session, inspecting]);
  // Go to borrows Play's camera even when the target walks out of view.
  // Keep Play camera selectable while the target panel is off screen.
  const paused = useSyncExternalStore(session?.subscribePause ?? noSession, () => !!session?.paused);
  const viewing = paused && selected && !following;
  const header = useRef(null);
  const playerButton = useRef(null);
  const [hidden, setHidden] = useState(document.hidden);
  const layer = useRef(null);
  const progress = useRef(null);
  const filters = useRef(visible);
  const { clients, counts, options } = useMemo(() => {
    const clients = [], counts = liveKinds.map(() => 0), options = [];
    for (const a of roster.actors) {
      counts[a.category]++;
      if (a.kind === LiveKind.Player) clients.push(a);
      if (visible[a.category]) options.push(
        <option key={a.id} value={a.id}>{liveActorName(a)}{isLiveCorpse(a.kind) && '’s corpse'} · #{a.id}</option>
      );
    }
    return { clients, counts, options };
  }, [roster.actors, visible]);
  useEffect(() => {
    const visibility = () => setHidden(document.hidden);
    const escape = e => {
      if (e.key === 'Escape' && !e.defaultPrevented && !session && !starting) exit();
    };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('keydown', escape);
    };
  }, [exit, session, starting]);

  useLayoutEffect(() => hideEditSpawns(window.gameController), [target]);

  // Keep the current instance and socket. A camera or confirmation from
  // the previous mode must never take control of a new Play session.
  useLayoutEffect(() => {
    layer.current?.follow(0, true);
    setFollowing(0);
    setAccess(active => active.startedBy && active.startedBy !== session ? { ...active, startedBy: null } : active);
  }, [session]);

  useEffect(() => {
    if (instance != null || hidden || expired) return;
    setStartState(null);
    if (api.isCurrent?.() === false) return disable();
    let current = true;
    api.v1().get(endpoint, { params: { ...target, action: 'instances' }, timeout: liveIdleMs }).then(({data}) => {
      if (!current) return;
      if (data.status === 'disabled') return disable();
      if (data.status === 'ok' && data.actions === true && data.can_start === true &&
          Number(target.version) === 0 && Array.isArray(data.instances) && !data.instances.includes(0)) {
        setStartState('available');
      }
      if (!data.instances?.length) return setStatus('Zone offline');
      setInstances(data.instances);
      select(data.instances.includes(preferredInstance.current) ? preferredInstance.current : data.instances[0]);
    }).catch(error => {
      if (!current) return;
      if (error.response?.status === 401) return setStatus('Session expired');
      if (error.response?.status === 403) return disable();
      setStatus('World unavailable');
    });
    return () => { current = false; };
  }, [api, target, disable, instance, attempt, hidden, expired]);

  useLayoutEffect(() => {
    setSelection(null);
    setInspectingKey(null);
    setRoster({ actors: [] });
    if (instance == null) return;
    const markers = liveMarkers(window.gameController, (actors, id) => {
      // Re-render permissions and levels immediately, while reusing the
      // sorted options when the same actors only changed in place.
      setRoster({ actors });
      setFollowing(id ?? 0);
    }, (actor, summon, id) => {
      setFollowing(id ?? 0);
      setInspectingKey(null);
      setSelection(actor ? { actor, summon } : null);
    }, (done, total) => progress.current?.(done, total));
    layer.current = markers;
    filters.current.forEach((enabled, i) => markers.filter(i, enabled));
    return () => {
      markers.dispose();
      layer.current = null;
    };
  }, [target, instance]);

  useLayoutEffect(() => {
    const markers = layer.current;
    setAccess(active => active.grant ? { ...active, grant: null } : active);
    if (!markers || expired) return;
    setStatus('Connecting…');
    setFollowing(0);
    // Switching from Play to viewing the same zone retains its models.
    // An identical full snapshot does not emit a second roster change.
    if (hidden) {
      setRoster({ actors: [] });
      return markers.suspend();
    }
    const cancel = new AbortController();
    const { signal } = cancel;
    async function connect() {
      let result;
      try {
        do {
          // The header is fixed for this HTTP response. A later full
          // snapshot cannot undo a denial received during the same lease.
          let first = true;
          const params = { ...target, instance };
          if (keepActive) params.play = 1;
          result = await readPositions(api, params, signal, (frame, actions) => {
            if (signal.aborted) return;
            markers.apply(frame);
            if (frame.full && first) {
              first = false;
              const next = actions === 'true' ? Symbol() : null;
              setAccess(active => next ? { ...active, grant: next } : noAccess);
              setStatus('');
            }
            if (keepActive && actions === 'true' && frame.play_active === false) {
              setAccess(active => ({ ...active, startedBy: null }));
              notify({ error: true, text: 'The zone is online but could not stay active for Play.' });
            }
          });
        } while (!signal.aborted && result === 'renew');
      } catch {
        result = 'offline';
      }
      if (!signal.aborted) {
        if (result === 'disabled') return disable();
        setAccess(active => ({ ...active, grant: null }));
        markers.apply({ full: true, changes: [], removed: [] });
        if (result === 'expired') {
          setInstances([]);
          setStatus('Session expired');
        } else setStatus('Stream ended');
      }
    }
    connect();
    return () => cancel.abort();
  }, [api, target, instance, hidden, disable, expired, keepActive, notify]);

  const follow = (id, choose = false, once = false) => {
    layer.current?.follow(id, choose, once);
    setFollowing(once ? 0 : id);
    // Following the already selected actor doesn't emit another selection.
    // Transfer its panel from the toolbar to the body when the camera moves.
    setSelection(active => active?.pinned ? { ...active, pinned: false } : active);
    if (!id || once) session?.controller.canvas.focus({ preventScroll: true });
  };
  const toggle = kind => {
    const next = visible.slice();
    next[kind] = !next[kind];
    filters.current = next;
    setVisible(next);
    layer.current?.filter(kind, next[kind]);
    if (roster.actors.some(a => a.id === following && a.category === kind)) follow(0);
  };
  const onClient = actor => {
    const markers = layer.current;
    if (!markers?.contains(actor)) return;
    if (!visible[LiveKind.Player]) toggle(LiveKind.Player);
    if (!session) return follow(actor.id, true, true);
    if (session.controller.play !== session) return;
    // Selecting a name must not move the camera. Keep the actions reachable
    // even if the player is behind us or their model hasn't loaded yet.
    follow(0);
    markers.select(actor);
    setSelection(active => active?.actor === actor ? { ...active, pinned: true } : active);
  };
  return <>
    <header ref={header} className="sage-leather sage-live">
      <SpireHome goHome={goHome}><EditorName /></SpireHome>
      <button type="button" onClick={() => { session?.exit(); exit(); }}>Edit</button>
      {session ? <button type="button" className="active-mode" aria-label="Exit Play" title="Exit Play (Esc)"
        onClick={() => session.exit()}>Play ×</button> :
        play.start && <button type="button" onClick={() => play.start()}>Play</button>}
      <button type="button" className="live-toggle" data-connected={!status} aria-label="Exit Live" title="Exit Live"
        onClick={exit}>Live</button>
      {session && <PlayCameraButton session={session} onSwitch={() => follow(0, true)} />}
      {session && !hidden && !status && <LiveClients key={`players-${instance}`} clients={clients} selected={selected}
        playerButton={playerButton} header={header} onOpen={() => layer.current?.select(null)} onClient={onClient} />}
      <ModelProgress key={instance} ref={progress} />
      {feedback.notice}
      <span className="live-zone">{title}</span>
      {!!instances.length && <select aria-label="Zone instance" value={instance ?? ''}
        onChange={e => { setAccess(noAccess); select(Number(e.target.value)); }}>
        {instances.map(id => <option key={id} value={id}>{id ? 'Instance ' + id : 'Base zone'}</option>)}
      </select>}
      {status && <span role="status" className="sage-inline-wait">
        {status === 'Connecting…' && <span className="sage-wait" aria-hidden="true" />}
        {status}
      </span>}
      {session && !hidden && !starting && canManage && startState === 'available' &&
        (status === 'Zone offline' || (!status && manage)) &&
        <LiveZoneStart api={api} target={target} title={title} session={session} instance={instance}
          feedback={feedback} revoke={revoke} recheck={() => setStartState('recheck')} ready={ids => {
            setStartState(null);
            setAccess({ grant: null, startedBy: session });
            preferredInstance.current = 0;
            setInstances(ids);
            select(0);
          }} />}
      {expired ? <button type="button" onClick={signIn}>Sign in</button> :
        (status ? status !== 'Connecting…' : startState === 'recheck') &&
          <button type="button" disabled={feedback.pending} onClick={() => {
            if (instance != null) preferredInstance.current = instance;
            setAccess(noAccess);
            setStartState(null);
            select(null);
            setInstances([]);
            setStatus('Connecting…');
            setAttempt(n => n + 1);
          }}>Reconnect</button>}
      {!status && <>
        {!session && !!clients.length && !hidden && <LiveClients key={instance} clients={clients}
          selected={selected} onClient={onClient} />}
        <div className="live-filters">
          {liveKinds.map((kind, i) => <button key={kind} type="button" aria-pressed={visible[i]}
            aria-label={`${kind} ${counts[i]}`}
            onClick={() => toggle(i)} style={{ '--marker': colors[i] }}>
            {kind}{(!session || i !== LiveKind.Player) && ` ${counts[i]}`}
          </button>)}
        </div>
        <select aria-label="Follow entity" value={viewing ? -1 : following} onChange={e => follow(Number(e.target.value), true)}>
          <option value={0}>{session ? 'Play camera' : 'Free camera'}</option>
          {viewing && <option value={-1} disabled>Viewing {liveActorName(selected)}</option>}
          {options}
        </select>
      </>}
    </header>
    {!inspecting && backToMap && <Minimap back={backToMap} blocked={feedback.pending || starting}
      header={header} playing={!!session} />}
    {selected && layer.current && !hidden && !starting && <LiveActions key={`${instance}/${selected.id}/${selected.kind}/${selected.token}/${selection.summon}`}
      actor={selected} layer={layer.current} header={header} api={api} zone={{ ...target, instance }}
      manage={manage} revoke={revoke} summon={selection.summon} following={following === selected.id} follow={follow}
      playerButton={selection.pinned && session ? playerButton : null}
      feedback={feedback} session={session}
      inspecting={inspecting} onInspect={open => setInspectingKey(open ? selectedKey : null)} />}
    {inspecting && selected && !hidden && !starting && (
      selected.kind === LiveKind.Player ? (
        <LivePlayerInventory
          key={selectedKey}
          actor={selected}
          api={api}
          zone={{ ...target, instance }}
          manage={manage}
          revoke={revoke}
          feedback={feedback}
          onClose={() => setInspectingKey(null)}
        />
      ) : (
        <LiveNpcLoot
          key={selectedKey}
          actor={selected}
          api={api}
          zone={{ ...target, instance }}
          manage={manage}
          revoke={revoke}
          feedback={feedback}
          onClose={() => setInspectingKey(null)}
        />
      )
    )}
    {play.dialog}
  </>;
}
