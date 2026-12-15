import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Alert, Button, IconButton, LinearProgress, Slider, Stack } from '@mui/material';
import ScienceOutlined from '@mui/icons-material/ScienceOutlined';
import DirectionsWalk from '@mui/icons-material/DirectionsWalk';
import Radar from '@mui/icons-material/Radar';
import LockOutlined from '@mui/icons-material/LockOutlined';
import WarningAmber from '@mui/icons-material/WarningAmber';
import Shuffle from '@mui/icons-material/Shuffle';
import Stop from '@mui/icons-material/Stop';
import Check from '@mui/icons-material/Check';
import { useMainContext } from '../../../main/context';
import { useZoneContext } from '../../../zone/zone-context';
import { defaultScenario, flagList, spawnScenario } from '../../../../viewer/helpers/playScenario';
import { ScenePanelFrame } from '../scene-panel';
import { useItemTooltip } from '../../item-tooltip';
import { assetsById } from './preferences';

const toggle = (list, key) => list.includes(key) ? list.filter(k => k !== key) : [...list, key];
const tests = [
  ['movement', DirectionsWalk, 'Patrol & roam'], ['ranges', Radar, 'Aggro & assist'],
  ['locks', LockOutlined, 'Door locks'], ['traps', WarningAmber, 'Traps'],
];

function TestKeys({ doors, draft, change, ring }) {
  const { Spire } = useMainContext();
  const tooltip = useItemTooltip();
  const keys = useMemo(() => [...new Set(doors.map(d => d.keyitem).filter(id => id > 0))], [doors]);
  const [items, setItems] = useState({});
  const [showRing, setShowRing] = useState(!!ring.size);
  useEffect(() => {
    const request = new AbortController();
    assetsById(Spire, 'groundSpawn', keys, request.signal).then(rows => {
      if (!request.signal.aborted) setItems(Object.fromEntries(rows.map(row => [row.id, row])));
    }).catch(() => {});
    return () => request.abort();
  }, [keys, Spire]);
  const guilds = [...new Set(doors.map(row => row.guild).filter(Boolean))];
  return <>
    <div className="door-motion"><span>Lockpick</span>
      <Slider min={0} max={Math.max(300, ...doors.map(d => d.lockpick || 0))} aria-label="Test lockpick skill"
        value={draft.pick} onChange={(_, pick) => change({ pick })} />
      <span>{draft.pick}</span>
    </div>
    {guilds.length > 0 && <div className="scene-switch">
      {[0, ...guilds].map(guild => <button type="button" key={guild} aria-pressed={draft.guild === guild}
        onClick={() => change({ guild })}>{guild ? 'Guild #' + guild : 'No guild'}</button>)}
    </div>}
    {keys.length > 0 && <>
      <div className="scene-route"><strong>Test keys</strong>
        <Button size="small" onClick={() => change({ keys: keys.length === draft.keys.length ? [] : keys })}>
          {keys.length === draft.keys.length ? 'Remove all' : 'Take all'}
        </Button>
      </div>
      <div className="test-keys">
        {keys.map(id => {
          const item = items[id];
          const owned = draft.keys.includes(id);
          return <button key={id} type="button" aria-pressed={owned} {...tooltip(item)}
            onClick={() => change({ keys: toggle(draft.keys, id) })}>
            {item?.icon && <span className={'item-' + item.icon} />}
            {item?.name || 'Key #' + id}
            {owned && <Check />}
          </button>;
        })}
      </div>
      {showRing && <Button onClick={() => { ring.clear(); setShowRing(false); }}>Clear test key ring · {ring.size}</Button>}
    </>}
  </>;
}

function Rules({ draft, change, spawns, doors }) {
  const [conditions, flags] = useMemo(() => {
    const conditions = new Set(), flags = new Set();
    function collect(row) {
      if (!row) return;
      for (const key of ['content_flags', 'content_flags_disabled']) flagList(row[key]).forEach(f => flags.add(f));
    }
    doors.forEach(collect);
    for (const row of spawns) {
      if (row._condition > 0) conditions.add(row._condition);
      collect(row);
      for (const entry of row.spawnentries || []) { collect(entry); collect(entry?.npc_type); }
    }
    return [[...conditions], [...flags]];
  }, [spawns, doors]);
  const count = useMemo(() => spawnScenario(spawns, draft).winners.size, [spawns, draft]);
  const [condition, setCondition] = useState(conditions[0]);
  const max = Math.max(30, draft.expansion, ...spawns.map(s => s.min_expansion || 0));
  return <>
    <div className="scene-route"><strong>{count} / {spawns.length} spawns</strong>
      <Button startIcon={<Shuffle />} onClick={() => change({ seed: draft.seed + 1 })}>Reroll</Button>
    </div>
    <div className="door-motion"><span>Hour</span>
      <Slider min={1} max={24} aria-label="Game hour" value={draft.hour} onChange={(_, hour) => change({ hour })} />
      <span>{String(draft.hour).padStart(2, '0')}:00</span>
    </div>
    <div className="door-motion"><span>Expansion</span>
      <Slider min={-1} max={max} aria-label="Expansion" value={draft.expansion} onChange={(_, expansion) => change({ expansion })} />
      <span>{draft.expansion === -1 ? 'All' : draft.expansion}</span>
    </div>
    {conditions.length > 0 && <div className="door-motion">
      <select aria-label="Spawn condition" value={condition} onChange={e => setCondition(Number(e.target.value))}>
        {conditions.map(id => <option key={id} value={id}>Condition #{id}</option>)}
      </select>
      <input type="number" min={0} max={65535} value={draft.conditions[condition] ?? 1} aria-label="Condition value"
        onChange={e => change({ conditions: { ...draft.conditions, [condition]: Math.min(65535,
          Math.max(0, Math.round(e.target.valueAsNumber || 0))) } })} />
    </div>}
    {!!flags.length && <>
      <Button aria-pressed={!!draft.flags} onClick={() => change({ flags: draft.flags ? null : [] })}>Content flags</Button>
      {draft.flags && <div className="scene-layers">{flags.map(flag => <button key={flag} type="button"
        aria-pressed={draft.flags.includes(flag)} onClick={() => change({ flags: toggle(draft.flags, flag) })}>{flag}</button>)}</div>}
    </>}
  </>;
}

export function SimulationPanel({ settings, run, session, locations, close, apply }) {
  const { doors, spawns } = useZoneContext();
  const [draft, setDraft] = useState(() => settings || { ...defaultScenario, rules: !session });
  const change = delta => setDraft(old => ({ ...old, ...delta }));
  const { events, names } = run.snapshot();
  const valid = draft.rules || !!session && tests.some(([key]) => draft[key]);
  return <ScenePanelFrame title={session ? 'Play tests' : 'Spawn preview'} icon={ScienceOutlined} onClose={close}
    actions={<>
      {settings && <Button onClick={() => apply(null)}>Stop</Button>}
      <Button variant="contained" disabled={!valid} onClick={() => apply(draft)}>{settings ? 'Apply' : 'Start preview'}</Button>
    </>}>
    <Stack spacing={1}>
      {session && <>
        <div className="scene-layers">
          {tests.map(([key, Icon, text]) => <button key={key} type="button" aria-pressed={draft[key]}
            onClick={() => change({ [key]: !draft[key] })}><Icon />{text}</button>)}
        </div>
        {draft.traps && locations.failed.trap && <Alert severity="warning">Traps unavailable</Alert>}
        {draft.locks && <TestKeys doors={doors} draft={draft} change={change} ring={run.ring} />}
        <div className="scene-switch">
          <button type="button" aria-pressed={!draft.rules} onClick={() => change({ rules: false })}>Current spawns</button>
          <button type="button" aria-pressed={draft.rules} onClick={() => change({ rules: true })}>Spawn rules</button>
        </div>
      </>}
      {draft.rules && <Rules {...{ draft, change, spawns, doors }} />}
      {names?.map((event,i) => <span key={i}>{event}</span>)}
      {events.map((event,i) => <span key={i}>{event}</span>)}
    </Stack>
  </ScenePanelFrame>;
}

export function SimulationStatus({ simulation, open, stop, session }) {
  const { run, pending, count } = simulation;
  const state = useSyncExternalStore(run.subscribe, run.snapshot);
  const { settings } = run;
  return <div className="sage-simulation" role="group" aria-label="Simulation">
    {state.message && <output role="status">{state.message}</output>}
    {pending && <LinearProgress />}
    <div>
      <Button aria-label="Preview settings" onClick={open} startIcon={<ScienceOutlined />}>
        {session ? 'Play tests' : 'Spawn preview'}
        {settings.rules && <span>{count}</span>}
        {session && settings.movement && <span title="Moving">{state.moving} <DirectionsWalk /></span>}
        {session && settings.ranges && <>
          <span className="contact-aggro">Aggro {state.aggro}</span>
          <span className="contact-assist">Assist {state.assist}</span>
        </>}
      </Button>
      <IconButton onClick={stop} aria-label="Stop simulation" title="Stop simulation"><Stop /></IconButton>
    </div>
  </div>;
}
