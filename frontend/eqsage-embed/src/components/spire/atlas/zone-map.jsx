import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import ArrowBack from '@mui/icons-material/ArrowBack';
import Close from '@mui/icons-material/Close';
import ViewInAr from '@mui/icons-material/ViewInAr';
import { useAtlasLive } from './atlas-live.js';
import { useZoneControls } from '../use-zone-controls.js';
import { ZoneButton, ZoneDialog } from '../zone-controls';
import { contains, onScreen, panLimits, project } from './projection.js';
import { useMapNavigation } from './use-map-navigation.js';
import { drawPlan, gridStep, planLabels } from './draw-plan.js';
import { dropHeight, useSheet } from './sheet.js';
import { zoneExits, zoneName } from './world.js';
import { Players, PlayerDots, PlayersHere, coordinates, playerPanel, useMarkerObstacles } from './players';
import { playerNames, playerKey, playerMarkers, playerStack } from './player-markers.js';
import { NpcDots, NpcInfo, NpcSearch } from './npcs';
import { npcMarkers } from './npc-markers.js';
import { filterNpcs } from './npc-search.js';
import { Mannequin, Rose, ZoomTools } from './tools';
import { Delayed } from '../sage-loading';

function Plan({ sheet, plan, live, close, panel, setPanel, back, open, root, directory, zones, choose, filter, busy }) {
  const canvas = useRef(null);
  const measure = useMemo(() => document.createElement('canvas').getContext('2d'), []);
  const roster = useRef([]);
  const readout = useRef(null);
  const targets = useRef(new Map()).current;
  const links = useMemo(() => zoneExits(sheet.labels, zones, plan.zone), [sheet.labels, zones, plan.zone]);
  const targetRefs = useMemo(() => {
    const refs = new Map();
    for (const label of links.keys()) {
      refs.set(label, node => {
        if (node) {
          targets.set(label, node);
        } else {
          targets.delete(label);
        }
      });
    }
    return refs;
  }, [links, targets]);
  const [choice, setChoice] = useState(null);
  const [npcKey, setNpcKey] = useState(null);
  const [search, setSearch] = useState(() => plan.npcSearch);
  const query = search && search.instance === live.instance ? search.text : '';
  const matches = useMemo(() => live.npcs && filterNpcs(live.npcs, query), [live.npcs, query]);
  // Remember only the typed text across renewals and a round trip to 3D.
  // Never carry a filter to another instance or a newly enabled layer.
  useLayoutEffect(() => {
    if (search && (live.status === 'disabled' ||
        (live.status === 'connected' && (!live.npcs || search.instance !== live.instance)))) {
      delete plan.npcSearch;
      setSearch(null);
    }
  }, [plan, search, live.status, live.instance, live.npcs]);
  const [placing, setPlacing] = useState(false);
  const selection = live.players.find(p => playerKey(p) === choice);
  const viewActor = actor => {
    const current = live.latestActor?.(actor);
    if (current) open(current, 'play', live.instance);
  };
  const pins = live.players;
  const baseLimits = useMemo(() => panLimits(sheet.bounds, [...pins, sheet.safe, plan.position]),
    [pins, sheet, plan.position]);
  const limits = useMemo(() => live.npcs ? panLimits(baseLimits, live.npcs) : baseLimits, [baseLimits, live.npcs]);
  const selectNpc = marker => {
    if (!marker) return;
    setChoice(null);
    setNpcKey(marker.npc.key);
    setPanel('npc');
  };
  const drop = ({ x, y }) => {
    if (!contains(sheet.bounds, { x, y })) {
      return;
    }
    setPlacing(false);
    open({ x, y, z: dropHeight(sheet, x, y) }, 'play');
  };
  const nav = useMapNavigation({
    world: false, bounds: sheet.bounds, limits, memory: plan, onZoomOut: back,
    onTap(point) {
      const hit = !placing && npcs?.nearest(project(f, point));
      if (hit) return selectNpc(hit);
      close();
      setChoice(null);
      if (placing) {
        drop(point);
      }
    },
    onHover(point) {
      if (npcs) {
        nav.plane.current?.classList.toggle('npc-hover', !placing && !nav.dragging && !!npcs.nearest(project(f, point)));
      }
      if (readout.current) {
        readout.current.textContent = contains(sheet.bounds, point) ?
          `${point.y.toFixed(1)}, ${point.x.toFixed(1)}` : '';
      }
    },
  });
  const { frame: f } = nav;
  const changeSearch = text => {
    close();
    setChoice(null);
    setNpcKey(null);
    setPlacing(false);
    plan.npcSearch = text ? { text, instance: live.instance } : null;
    setSearch(plan.npcSearch);
  };
  const focusNpc = actor => {
    const current = live.latestActor?.(actor);
    if (!current) return;
    setPlacing(false);
    selectNpc({ npc: current });
    nav.travel({ x: current.x, y: current.y, zoom: Math.max(2.5, f.zoom) });
  };
  const safe = useMemo(() => sheet.safe && project(f, sheet.safe), [sheet.safe, f]);
  const last = useMemo(() => plan.position && project(f, plan.position), [plan.position, f]);
  const landmarks = useMemo(() => planLabels(measure, f, sheet), [measure, f, sheet]);
  const names = useMemo(() => playerNames(pins, measure, roster.current), [pins, measure]);
  useLayoutEffect(() => { roster.current = names; }, [names]);
  const controls = useMarkerObstacles(nav.plane, f, !!pins.length || !!live.npcs);
  const markers = useMemo(() => playerMarkers(f, names, choice, landmarks, safe, controls),
    [f, names, choice, landmarks, safe, controls]);
  const npcs = useMemo(() => {
    if (!matches) return null;
    const reserved = [...controls];
    if (last && onScreen(f, last, 12)) {
      reserved.push({ left: last.x - 12, right: last.x + 12, top: last.y - 12, bottom: last.y + 12 });
    }
    for (const { dot, label } of markers) {
      reserved.push(dot);
      if (label) reserved.push(label.rect);
    }
    if (safe && onScreen(f, safe)) {
      reserved.push({ left: safe.x - 13, right: safe.x + 13, top: safe.y - 13, bottom: safe.y + 13 });
    }
    for (const { rect, label } of landmarks) {
      const zone = links.get(label);
      if (zone && (!filter.length || filter.includes(Number(zone.expansion)))) {
        reserved.push(rect);
      }
    }
    return npcMarkers(f, matches, reserved);
  }, [f, matches, markers, controls, safe, last, landmarks, links, filter]);
  const npc = panel === 'npc' ? npcs?.visible.find(m => m.npc.key === npcKey) : null;
  useLayoutEffect(() => {
    // A search result may be off screen until the pan reaches it.
    if (panel !== 'npc' || npc) return;
    if (!query.trim() || !matches?.some(n => n.key === npcKey)) setPanel('');
  }, [panel, npc, query, matches, npcKey, setPanel]);
  const groupKey = panel.startsWith('stack:') ? panel.slice(6) : null;
  const previous = useRef(null);
  const stack = groupKey && playerStack(markers, groupKey, previous.current);
  useLayoutEffect(() => {
    previous.current = stack ? { trigger: groupKey, marker: stack } : null;
  }, [groupKey, stack]);
  const select = player => {
    close();
    setChoice(playerKey(player));
  };
  const focus = player => {
    select(player);
    nav.travel({ x: player.x, y: player.y, zoom: Math.max(2.5, f.zoom) });
  };
  const toggle = marker => {
    // Keep the current anchor while the picker is open. Clearing it can
    // reassign a neighbour to another stack before the user can choose.
    setPanel(stack === marker ? '' : 'stack:' + marker.key);
  };
  useEffect(() => {
    if (groupKey && !stack) setPanel('');
  }, [groupKey, stack, setPanel]);
  useLayoutEffect(() => {
    // Position hit targets only where a label passed collision detection.
    // Neither this pass nor the terrain drawing runs on player movement.
    for (const node of targets.values()) {
      node.hidden = true;
    }
    drawPlan(canvas.current, f, sheet, false, ({ label, rect, dotX, y }) => {
      const node = targets.get(label);
      if (!node) {
        return;
      }
      node.hidden = false;
      node.style.width = `${rect.right - rect.left}px`;
      node.style.height = `${rect.bottom - rect.top}px`;
      node.style.left = `${rect.left}px`;
      node.style.top = `${rect.top}px`;
      node.style.setProperty('--exit-x', `${dotX - rect.left}px`);
      node.style.setProperty('--exit-y', `${y - rect.top}px`);
    }, landmarks);
  }, [f, sheet, targets, links, filter, landmarks]);
  useEffect(() => {
    if (!selection) {
      setChoice(null);
    }
  }, [selection]);
  useEffect(() => {
    const cancel = event => {
      if (event.key !== 'Escape' || panel || (!placing && !choice)) {
        return;
      }
      event.preventDefault();
      setChoice(null);
      setPlacing(false);
    };
    window.addEventListener('keydown', cancel, true);
    return () => window.removeEventListener('keydown', cancel, true);
  }, [panel, placing, choice]);
  const anchor = selection && project(f, selection);
  const scale = gridStep(f.scale);
  const fallback = !sheet.terrain && !sheet.survey;
  return <>
    <div {...nav.bind} className={`atlas-plane atlas-paper${placing ? ' placing' : ''}${nav.dragging ? ' panning' : ''}`}
      data-atlas-popover={npc ? true : undefined}
      role="region" aria-label={`${zoneName(plan.zone)} map`} tabIndex={0}>
      <canvas ref={canvas} className="atlas-plan" aria-hidden="true" />
      {(npcs || live.renewal?.showNpcs) && <NpcDots frame={f} markers={npcs} selected={npc} select={selectNpc} placing={placing} />}
      {[...links].map(([label, zone], i) => filter.length && !filter.includes(Number(zone.expansion)) ? null :
        <button type="button" key={i} className="atlas-exit" aria-label={`Map of ${zoneName(zone)}`}
          ref={targetRefs.get(label)}
          title={zoneName(zone)} onClick={() => choose(zone)} />)}
      {safe && onScreen(f, safe) && <button type="button" className="atlas-safe" aria-label="Open 3D at safe point"
        title="Safe point" style={{ left: safe.x, top: safe.y }} onClick={() => open(sheet.safe)} disabled={busy} />}
      <PlayerDots markers={markers} choice={choice} stack={stack} toggle={toggle} select={select} />
      {last && onScreen(f, last, 12) && <div className="atlas-last" title="Last view"
        style={{ left: last.x, top: last.y }} />}
      {placing && <div className="atlas-crosshair" aria-hidden="true" />}
    </div>
    {npc && <NpcInfo frame={f} markers={npcs} selected={npc} select={selectNpc} controls={controls} busy={busy}
      open={viewActor} close={() => {
        nav.plane.current?.querySelector('.atlas-npc-key')?.focus({ preventScroll: true });
        close();
      }} />}
    {stack && <PlayersHere key={groupKey} marker={stack} frame={f} select={select} close={() => {
      nav.plane.current?.querySelector('.atlas-player-stack[aria-expanded="true"]')?.focus({ preventScroll: true });
      close();
    }} />}
    {!stack && selection && onScreen(f, anchor, 8) && <section className="atlas-chrome atlas-person" aria-label={selection.name}
      aria-description={selection.combat ? 'In combat' : undefined}
      style={playerPanel(f, markers.find(m => m.key === choice) ?? anchor)}>
      <strong>{selection.name} · {selection.level}</strong>
      <button type="button" onClick={() => setChoice(null)} aria-label="Close player"><Close fontSize="small" /></button>
      <output>{coordinates(selection)}</output>
      <button type="button" className="atlas-action" onClick={() => viewActor(selection)} disabled={busy}>View in 3D</button>
    </section>}
    <Players live={live} busy={busy} opened={panel === 'players'} toggle={() => setPanel(panel === 'players' ? '' : 'players')} focus={focus}>
      {(matches || live.renewal?.showNpcs) && <NpcSearch query={query} matches={matches}
        selected={panel === 'npc' ? npcKey : null} change={changeSearch} find={focusNpc} />}
      {(live.toggleNpcs || live.renewal) && <button type="button" className="atlas-npc-toggle"
        aria-label="Show NPCs" aria-pressed={live.renewal?.showNpcs ?? !!live.npcs}
        disabled={!live.toggleNpcs} onClick={() => { close(); live.toggleNpcs(); }}>NPCs</button>}
    </Players>
    <Rose />
    <div className="atlas-scale">
      <output ref={readout} />
      <span style={{ width: scale * f.scale }}>{scale}</span>
    </div>
    {fallback && <div className="atlas-chrome atlas-missing">
      {root ? <span role="status">No map file · {plan.zone.short_name}</span> :
        <button type="button" onClick={directory}>Link EQ maps</button>}
    </div>}
    <ZoomTools nav={nav}>
      <Mannequin nav={nav} bounds={sheet.bounds} placing={placing} disabled={busy}
        setPlacing={v => {
          close();
          setChoice(null); setPlacing(v);
        }} drop={drop} />
    </ZoomTools>
  </>;
}

export function ZoneMap({ atlas, Spire, root, plan, liveEnabled, openZone, back, feedback, ...ui }) {
  const { zone } = plan;
  const [preferred] = useState(plan.instance);
  const controls = useZoneControls(Spire, zone.zoneidnumber, zone.version, liveEnabled, feedback, plan);
  const live = useAtlasLive(Spire, zone, preferred, liveEnabled, controls, plan);
  // Keep one retry action. Operators can refresh beside Start, while
  // viewers without zone controls retain the Live reconnect button.
  const refreshInBar = controls.startable || controls.starting || controls.uncertain;
  const mapLive = live.retry && refreshInBar ? { ...live, retry: null } : live;
  const sheet = useSheet(atlas, zone, root);
  // Suspending the feed clears the picker and actors. The operator's
  // instance choice still applies to the controls until rediscovery.
  const controlInstance = live.instances.length ? live.instance : plan.instance;
  useLayoutEffect(() => {
    if (live.instances.length) {
      plan.instance = live.instance;
    }
  }, [live.instance, live.instances, plan]);
  const open = (point, mode, liveInstance) => {
    if (!feedback.pending) openZone(zone, point, mode, liveInstance);
  };
  return <>
    <ZoneDialog controls={controls} title={zoneName(zone)} instance={controlInstance} />
    {feedback.notice}
    {sheet ? <Plan {...ui} sheet={sheet} plan={plan} live={mapLive} back={back} open={open} root={root} busy={feedback.pending} /> :
      <Delayed><div className="atlas-chrome atlas-reading" role="status">
        <span className="sage-wait" />Loading map
      </div></Delayed>}
    <div className="atlas-chrome atlas-location">
      <button type="button" aria-label="Back to Norrath" title="Back to Norrath" onClick={back}>
        <ArrowBack fontSize="small" /><span>Norrath</span>
      </button>
      <strong title={zoneName(zone)}>{zoneName(zone)}</strong>
      <ZoneButton controls={controls} instance={controlInstance} refreshable={refreshInBar} />
      <button type="button" className="atlas-action" aria-label="Open 3D editor" onClick={() => open(null)} disabled={feedback.pending}>
        <ViewInAr fontSize="small" /><span><span className="atlas-open-verb">Open </span>3D</span>
      </button>
    </div>
  </>;
}
