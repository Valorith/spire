import React, { useLayoutEffect, useRef, useState } from 'react';
import Groups from '@mui/icons-material/Groups';
import Refresh from '@mui/icons-material/Refresh';
import { zoneId, zoneName } from './world.js';
import { clamp } from './projection.js';
import { playerKey } from './player-markers.js';

export const coordinates = p => [p.y, p.x, p.z].map(n => n.toFixed(1)).join(', ');

// Measure the fixed controls on resize only. In particular, zone titles
// and instance selectors vary in width, even at the same viewport size.
export function useMarkerObstacles(plane, { width, height }, active) {
  const [obstacles, setObstacles] = useState([]);
  useLayoutEffect(() => {
    if (!active || !plane.current) {
      return;
    }
    const host = plane.current.closest('.game-atlas');
    if (!host) {
      return;
    }
    const selector = '.atlas-bar,.atlas-location,.atlas-tools,.atlas-presence,.atlas-missing,.atlas-client-banner';
    let controls = [...host.querySelectorAll(selector)];
    const measure = () => {
      if (!plane.current) {
        return;
      }
      const origin = plane.current.getBoundingClientRect();
      setObstacles(controls.map(node => node.getBoundingClientRect()).filter(r => r.width && r.height).map(r => ({
        left: r.left - origin.left, right: r.right - origin.left, top: r.top - origin.top, bottom: r.bottom - origin.top,
      })));
    };
    const observer = new ResizeObserver(measure);
    const watch = () => {
      observer.disconnect();
      controls = [...host.querySelectorAll(selector)];
      controls.forEach(node => observer.observe(node));
      measure();
    };
    const mutations = typeof MutationObserver === 'function' ? new MutationObserver(watch) : null;
    mutations?.observe(host, { childList: true });
    watch();
    return () => {
      mutations?.disconnect();
      observer.disconnect();
    };
  }, [active, plane, width, height]);
  return obstacles;
}

function PlayerRow({ player, select, label }) {
  return <button type="button" aria-label={label} onClick={() => select(player)}
    data-combat={player.combat || undefined} aria-description={player.combat ? 'In combat' : undefined}>
    <i className="atlas-light" /><span>{player.name}</span><b>{player.level}</b>
  </button>;
}

export function playerPanel(frame, anchor, height = 126) {
  const width = Math.min(224, frame.width - 16);
  const label = anchor.label?.rect;
  const after = Math.max(anchor.x + 14, label?.right ?? anchor.x) + 6;
  const before = Math.min(anchor.x - 14, label?.left ?? anchor.x) - width - 6;
  const beside = after + width + 8 <= frame.width ? after : before >= 8 ? before : null;
  const left = beside ?? clamp(anchor.x - width / 2, 8, frame.width - width - 8);
  const below = Math.max(anchor.y + 14, label?.bottom ?? anchor.y) + 8;
  const above = Math.min(anchor.y - 14, label?.top ?? anchor.y) - height - 8;
  const top = beside !== null ? anchor.y - 52 : below + height < frame.height ? below : above;
  const limit = Math.max(8, frame.height - height - 8);
  return { left, width, top: clamp(top, Math.min(limit, left < 480 ? 146 : 86), limit) };
}

export function PlayerDots({ markers, choice, stack, toggle, select }) {
  return markers.map(marker => {
    const { x, y, key, label, members, player, width, combatCount } = marker;
    const grouped = members.length > 1;
    const count = members.length > 1000 ? '1k+' : '+' + (members.length - 1);
    const active = choice === key;
    const combat = combatCount
      ? (grouped ? `${combatCount} of ${members.length} players in combat` : 'In combat') : undefined;
    return <button type="button" key={key} data-atlas-popover
      className={`atlas-player${grouped ? ' atlas-player-stack' : ''}${active ? ' selected' : ''}`}
      data-combat={combatCount > 0 || undefined} aria-description={combat}
      title={player.name + (grouped ? ` ${count}` : '') + (combat ? ` · ${combat}` : '')}
      aria-label={grouped ? `Choose from ${members.length} players` : `Select ${player.name}`}
      aria-pressed={grouped ? undefined : active} aria-expanded={grouped ? stack === marker : undefined}
      style={{ left: x, top: y, '--beat': `${-(player.id % 11) * 180}ms` }}
      onClick={() => grouped ? toggle(marker) : select(player)}>
      {marker.covered && label && <span className="atlas-leader" style={{
        width: Math.hypot(label.x - x, label.y - y), transform: `rotate(${Math.atan2(label.y - y, label.x - x)}rad)`,
      }} />}
      <i className="atlas-light" aria-hidden="true">{grouped && <b style={{ fontSize: count.length > 3 ? 8 : 11 }}>{count}</b>}</i>
      {label && <span className="atlas-player-name" aria-hidden="true"
        data-badge={marker.covered ? grouped ? count : '●' : undefined}
        style={{ width, left: 13 + label.x - x, top: 13 + label.y - y }}>{player.name}</span>}
    </button>;
  });
}

export function PlayersHere({ marker, frame, select, close }) {
  const list = useRef(null);
  const focused = useRef(null);
  const height = Math.min(240, frame.height * .48, 12 + 38 * marker.members.length);
  useLayoutEffect(() => {
    const last = focused.current;
    if (!last) list.current.firstElementChild?.focus({ preventScroll: true });
    else if (!last.button.isConnected && document.activeElement === document.body) {
      list.current.children[Math.min(last.index, marker.members.length - 1)]?.focus();
    }
  }, [marker.members]);
  return <section ref={list} aria-label="Players here" data-atlas-popover
    className="atlas-chrome atlas-options atlas-here" style={{ ...playerPanel(frame, marker, height), maxHeight: height }}
    onFocus={event => {
      focused.current = { button: event.target, index: Array.prototype.indexOf.call(list.current.children, event.target) };
    }}
    onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      const buttons = list.current.children;
      if (!buttons.length) {
        return;
      }
      const index = Array.prototype.indexOf.call(buttons, event.target);
      const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: buttons.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      buttons[(next + buttons.length) % buttons.length].focus();
    }}>
    {marker.members.map(p =>
      <PlayerRow key={playerKey(p)} player={p} select={select} label={`Select ${p.name}`} />)}
  </section>;
}

export function Players({ live, active, opened, toggle, focus, choose, children, busy = false }) {
  const world = !!active;
  if (live.status === 'reconnecting') {
    return <div className="atlas-players atlas-chrome" role="status">
      <span className="sage-inline-wait"><span className="sage-wait" />Reconnecting…</span>
    </div>;
  }
  if (live.retry) {
    return <div className="atlas-players atlas-chrome">
      <button type="button" onClick={live.retry} aria-label="Reconnect Live" title="Reconnect Live"><Refresh fontSize="small" /> Live</button>
    </div>;
  }
  if (live.status !== 'connected' && !live.instances.length) {
    return null;
  }
  const total = world ? active.reduce((sum, r) => sum + r.players, 0) : live.players.length;
  const list = world ? active : live.players;
  return <div className="atlas-players" data-atlas-popover>
    <div className="atlas-chrome atlas-presence">
      {children}
      {!world && (live.instances.length > 1 || live.instance > 0) && (
        <select value={live.instance} aria-label="Zone instance" disabled={busy} onChange={e => live.setInstance(Number(e.target.value))}>
          {live.instances.map(n => <option value={n} key={n}>{n ? `Instance ${n}` : 'Base zone'}</option>)}
        </select>
      )}
      <button type="button" aria-expanded={opened} aria-label={`Players online · ${total}`} title="Players online"
        disabled={!total} onClick={toggle}><Groups fontSize="small" />{total}</button>
    </div>
    {opened && !!total && <div className="atlas-chrome atlas-options">
      {list.map(row => world ?
        <button type="button" key={zoneId(row.zone)} onClick={() => choose(row.zone, row.instance)}>
          {zoneName(row.zone)}<b>{row.players}</b>
        </button> :
        <PlayerRow key={playerKey(row)} player={row} select={focus} />
      )}
    </div>}
  </div>;
}
