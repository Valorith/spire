import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { colors, liveKinds, liveMarkers } from '../../viewer/helpers/liveMarkers';
import { isLiveCorpse, liveIdleMs, LiveKind, readPositions } from '../../viewer/helpers/livePositions';
import { LiveActions, liveActorName } from './live-actions';
import { LiveClients } from './live-clients';
import { ZoneButton, ZoneDialog } from './zone-controls';
import { ZoneActivityContext } from './zone-activity.js';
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
  const activity = React.useContext(ZoneActivityContext);
  const [checked, setChecked] = useState(null);
  const target = useMemo(() => generation != null && zone?.zoneidnumber && Spire?.mayViewLivePositions?.()
    ? { zone: zone.zoneidnumber, version: zone.version ?? 0, instance: 0 } : null,
  [Spire, zone, generation]);
  const disable = React.useCallback(() => setChecked({ target, enabled: false }), [target]);
  useEffect(() => {
    if (!target) return;
    let current = true;
    const api = Spire.liveApi ?? Spire.SpireApi;
    const checkSession = () => {
      if (api.isCurrent?.() === false) {
        current = false;
        disable();
      }
    };
    checkSession();
    if (!current) return;
    window.addEventListener('storage', checkSession);
    window.addEventListener('pageshow', checkSession);
    api.v1().get(endpoint, { params: { ...target, action: 'check' }, timeout: liveIdleMs }).then(({data}) => {
      if (!current) return;
      setChecked({ target, enabled: data.status === 'enabled' });
      if (data.status === 'disabled') activity.release();
    }).catch(error => {
      if (!current) return;
      disable();
      if ([401, 403].includes(error.response?.status)) activity.release();
    });
    return () => {
      current = false;
      window.removeEventListener('storage', checkSession);
      window.removeEventListener('pageshow', checkSession);
    };
  }, [Spire, target, activity, disable]);
  const checking = !!target && checked?.target !== target;
  return [!checking && checked?.enabled ? target : null, disable, checking];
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

const reconnectDelays = [800, 2500, 5000, 10000];
const renewingGrant = Symbol('renewing');

export function LiveMode({ api, target, title, exit, disable, signIn, canManage, feedback, session, play, plan, backToMap, goHome, controls, actorInstance }) {
  const starting = !!play.dialog;
  const { info, epoch, preferBase, refresh, onFrame, release, mutation, boot } = controls;
  const [choice, select] = useState(() => ({
    id: actorInstance ?? plan?.instance, epoch, exact: actorInstance != null,
  }));
  const [connection, setStatus] = useState('Connecting…');
  const expired = connection === 'Session expired' || info?.status === 'expired';
  const instances = !expired && info?.status === 'ok' && Array.isArray(info.instances) ? info.instances : [];
  // An actor's coordinates are meaningful only in its original instance.
  // Keep that constraint through rediscovery until the operator switches.
  const preferred = !choice.exact && preferBase && epoch !== choice.epoch ? 0 : choice.id;
  const instance = instances.includes(preferred) ? preferred : choice.exact ? null : instances[0] ?? null;
  useLayoutEffect(() => {
    if (choice.exact && !expired && info?.status === 'ok' && instance == null) {
      feedback.notify({ error: true, text: 'The selected zone instance is no longer running.' });
      exit();
    }
  }, [choice.exact, expired, info, instance, exit, feedback.notify]);
  const status = expired ? 'Session expired' : !info ? 'Connecting…' : info.status !== 'ok' ? 'World unavailable' :
    instance == null ? controls.starting ? 'Starting…' : 'Zone offline' : connection;
  const recovery = useRef({ connected: false, attempt: 0 });
  const [grant, setAccess] = useState(null);
  const keepActive = instance === 0 && controls.held && canManage;
  useEffect(() => {
    if (plan && instance != null) plan.instance = instance;
    if (instance != null && (instance !== choice.id || epoch !== choice.epoch)) select({ ...choice, id: instance, epoch });
  }, [instance, plan, epoch, choice]);
  const [roster, setRoster] = useState({ actors: [] });
  const [visible, setVisible] = useState(() => liveKinds.map(() => true));
  const [following, setFollowing] = useState(0);
  const manage = canManage && grant !== null;
  const renewing = grant === renewingGrant;
  // A late rejection belongs to the lease that dispatched the command,
  // even when a renewal keeps the same instance, layer and target.
  const currentGrant = useRef(null);
  useLayoutEffect(() => {
    currentGrant.current = grant;
    return () => { currentGrant.current = null; };
  }, [grant]);
  const revoke = () => {
    if (!grant || currentGrant.current !== grant) return;
    setAccess(null);
    onFrame({}, 'false');
  };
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
  const [inspectionTop, setInspectionTop] = useState(64);
  useLayoutEffect(() => {
    if (!inspecting) return;
    // Filters, progress and the instance picker can wrap onto extra rows.
    const bar = header.current;
    const place = () => setInspectionTop(bar.offsetHeight + 8);
    const observer = new ResizeObserver(place);
    observer.observe(bar);
    place();
    return () => observer.disconnect();
  }, [inspecting]);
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
      if (e.key === 'Escape' && !e.defaultPrevented && !session && !starting && !controls.dialog) exit();
    };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('keydown', escape);
    };
  }, [exit, session, starting, controls.dialog]);

  // Keep the current instance and socket. A camera or confirmation from
  // the previous mode must never take control of a new Play session.
  useLayoutEffect(() => {
    layer.current?.follow(0, true);
    setFollowing(0);
  }, [session]);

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
    }, (done, total) => progress.current?.(done, total), choice.exact);
    layer.current = markers;
    filters.current.forEach((enabled, i) => markers.filter(i, enabled));
    return () => {
      markers.dispose();
      layer.current = null;
    };
  }, [target, instance, choice.exact]);

  useLayoutEffect(() => {
    const markers = layer.current;
    setAccess(null);
    if (!markers || expired || mutation.current) return;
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
    let retry;
    async function connect() {
      let result;
      try {
        do {
          // The header is fixed for this HTTP response. A later full
          // snapshot cannot undo a denial received during the same lease.
          let first = true;
          let started;
          const params = { ...target, instance };
          if (keepActive) params.play = 1;
          result = await readPositions(api, params, signal, (frame, actions) => {
            if (signal.aborted) return;
            markers.apply(frame);
            if (keepActive || first) onFrame(frame, actions);
            if (frame.full && first) {
              first = false;
              setAccess(actions === 'true' ? Symbol() : null);
              recovery.current.connected = true;
              started = performance.now();
              setStatus('');
            } else if (recovery.current.attempt && performance.now() - started >= 10000) {
              recovery.current.attempt = 0;
            }
          }, keepActive ? boot : null);
          if (!signal.aborted && result === 'renew') {
            // Keep forms and selections in place but pause writes until
            // the replacement stream confirms the actor and its grant.
            currentGrant.current = null;
            setAccess(previous => previous && renewingGrant);
          }
        } while (!signal.aborted && result === 'renew');
      } catch {
        result = 'offline';
      }
      if (!signal.aborted) {
        if (result === 'disabled') {
          release();
          return disable();
        }
        setAccess(null);
        markers.apply({ full: true, changes: [], removed: [] });
        if (result === 'expired') {
          release();
          setStatus('Session expired');
        } else if (result === 'stale' && keepActive) {
          release();
        } else if (mutation.current) {
          // A confirmed stop or restart retires this stream before
          // World replies. Let its completion choose the next instance.
          setStatus('Stream ended');
        } else if (recovery.current.connected ? recovery.current.attempt < reconnectDelays.length :
          result === 'stale' && recovery.current.attempt === 0) {
          // Before the first frame, allow one read-only rediscovery if the
          // worker disappeared since Edit or Play looked it up.
          setStatus('Reconnecting…');
          retry = setTimeout(() => {
            if (!mutation.current) refresh();
          }, reconnectDelays[recovery.current.attempt++]);
        } else setStatus('Stream ended');
      }
    }
    connect();
    return () => {
      clearTimeout(retry);
      cancel.abort();
    };
  }, [api, target, instance, hidden, disable, expired, keepActive, boot, onFrame, release, refresh, epoch, mutation]);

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
      {/* A zone command can replace the selected base. GM replies stay tied to the original target. */}
      {!!instances.length && <select aria-label="Zone instance" value={instance ?? ''}
        disabled={feedback.zonePending}
        onChange={e => {
          const id = Number(e.target.value);
          if (id) release();
          recovery.current = { connected: false, attempt: 0 };
          setAccess(null);
          select({ id, epoch });
        }}>
        {instances.map(id => <option key={id} value={id}>{id ? 'Instance ' + id : 'Base zone'}</option>)}
      </select>}
      {status && !mutation.current && <span role="status" className="sage-inline-wait">
        {status.endsWith('…') && <span className="sage-wait" aria-hidden="true" />}
        {status}
      </span>}
      {!expired && !hidden && !starting && !controls.uncertain &&
        <ZoneButton controls={controls} instance={instance} blocked={!!instance && !manage} />}
      {expired ? <button type="button" onClick={signIn}>Sign in</button> :
        !mutation.current && ((status && status !== 'Connecting…' && status !== 'Starting…') || controls.uncertain) &&
          <button type="button" disabled={feedback.zonePending} onClick={() => {
            recovery.current = { connected: false, attempt: 0 };
            setAccess(null);
            setStatus('Connecting…');
            refresh();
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
    {!inspecting && selected && layer.current && !hidden && !starting && <LiveActions key={`${instance}/${selected.id}/${selected.kind}/${selected.token}/${selection.summon}`}
      actor={selected} layer={layer.current} header={header} api={api} zone={{ ...target, instance }}
      manage={manage} renewing={renewing} revoke={revoke} summon={selection.summon} following={following === selected.id} follow={follow}
      playerButton={selection.pinned && session ? playerButton : null}
      feedback={feedback} session={session}
      onInspect={() => setInspectingKey(selectedKey)} />}
    {inspecting && selected && !hidden && !starting &&
      <div style={{ display: 'contents', '--live-inspection-top': `${inspectionTop}px` }}>
      {selected.kind === LiveKind.Player ? (
        <LivePlayerInventory
          key={selectedKey}
          top={inspectionTop}
          actor={selected}
          api={api}
          zone={{ ...target, instance }}
          manage={manage}
          renewing={renewing}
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
          renewing={renewing}
          revoke={revoke}
          feedback={feedback}
          onClose={() => setInspectingKey(null)}
        />
      )}
      </div>}
    <ZoneDialog controls={controls} title={title} instance={instance} session={session} revoke={revoke} />
    {play.dialog}
  </>;
}
