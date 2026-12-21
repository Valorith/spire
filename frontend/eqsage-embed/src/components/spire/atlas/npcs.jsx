import React, { useLayoutEffect, useRef, useState } from 'react';
import Search from '@mui/icons-material/Search';
import KeyboardArrowUp from '@mui/icons-material/KeyboardArrowUp';
import KeyboardArrowDown from '@mui/icons-material/KeyboardArrowDown';
import Close from '@mui/icons-material/Close';
import ExpandMore from '@mui/icons-material/ExpandMore';
import raceData from '../../../viewer/common/raceData.json';
import { coordinates } from './players';
import { drawNpcs, npcName, npcPanel, npcsHere } from './npc-markers.js';

export function NpcSearch({ query, change, matches, selected, find }) {
  const input = useRef(null);
  const filtering = !!query.trim();
  const count = matches?.length ?? 0;
  const index = filtering && selected && matches ? matches.findIndex(n => n.key === selected) : -1;
  const step = direction => {
    if (!count) return;
    const next = index < 0 ? (direction > 0 ? 0 : count - 1) : (index + direction + count) % count;
    find(matches[next]);
  };
  const clear = () => {
    change('');
    input.current?.focus({ preventScroll: true });
  };
  const keys = event => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (query) clear();
      else event.currentTarget.blur();
    } else if (filtering && ['Enter', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      step(event.key === 'ArrowUp' || event.shiftKey ? -1 : 1);
    }
  };
  let result = count;
  if (!matches) result = <span className="sage-wait" aria-label="Updating NPCs" />;
  else if (index >= 0) result = `${index + 1} / ${count}`;
  else if (filtering) result = count ?
    <>{count}<span className="count-label">{count === 1 ? ' match' : ' matches'}</span></> : 'No matches';
  return <div className="atlas-npc-search">
    <label>
      <Search fontSize="small" />
      <input ref={input} type="search" aria-label="Filter NPCs" placeholder="NPC name or ID" maxLength={256}
        autoComplete="off" spellCheck={false} value={query} readOnly={!matches}
        onChange={e => change(e.target.value)} onKeyDown={keys} />
    </label>
    <output aria-label="NPC matches" data-empty={filtering && !count || undefined}>{result}</output>
    {filtering && count > 0 && <>
      <button type="button" aria-label="Previous NPC match" title="Previous match (Shift + Enter)"
        onClick={() => step(-1)}><KeyboardArrowUp /></button>
      <button type="button" aria-label="Next NPC match" title="Next match (Enter)"
        onClick={() => step(1)}><KeyboardArrowDown /></button>
    </>}
    {query && <button type="button" aria-label="Clear NPC filter" title="Clear filter (Esc)"
      disabled={!matches} onClick={clear}><Close /></button>}
  </div>;
}

export function NpcDots({ frame, markers, selected, select, placing }) {
  const canvas = useRef(null);
  const painted = useRef(null);
  const visible = markers?.visible;
  useLayoutEffect(() => {
    // During renewal only the unchanged projection can reuse the bitmap.
    if (!visible && painted.current === frame) return;
    drawNpcs(canvas.current, frame, visible ?? [], selected);
    painted.current = frame;
  }, [frame, visible, selected]);
  return <>
    <canvas className="atlas-npcs" ref={canvas} aria-hidden="true" />
    {visible && <NpcPicker visible={visible} selected={selected} select={select} placing={placing} />}
  </>;
}

function NpcPicker({ visible, selected, select, placing }) {
  const [cursor, setCursor] = useState(null);
  const key = selected?.npc.key;
  useLayoutEffect(() => {
    if (key) setCursor(key);
  }, [key]);

  // Provide one tab stop for the canvas, even with thousands of NPCs.
  // The map handles taps separately so a drag never starts on a tiny dot.
  const index = cursor ? Math.max(0, visible.findIndex(m => m.npc.key === cursor)) : 0;
  const target = visible[index];
  if (!target || placing) return null;
  return <button type="button" className="atlas-npc-key"
    style={{ left: target.x, top: target.y }}
    data-combat={target.npc.combat || undefined} aria-description={target.npc.combat ? 'In combat' : undefined}
    aria-label={`Select NPC ${npcName(target.npc)}`} aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home End"
    onKeyDown={event => {
      const next = { ArrowUp: index - 1, ArrowLeft: index - 1, ArrowDown: index + 1, ArrowRight: index + 1,
        Home: 0, End: visible.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      setCursor(visible[(next + visible.length) % visible.length].npc.key);
    }}
    onClick={() => select(target)} />;
}

export function NpcInfo({ frame, markers, selected, select, controls, close, open, busy }) {
  const bubble = useRef(null);
  const [height, setHeight] = useState(146);
  const { npc } = selected;
  const name = npcName(npc);
  const race = raceData.find(r => r.id === npc.race && r.name !== 'N/A')?.name;
  const here = npcsHere(markers.visible, selected);
  const { style, side } = npcPanel(frame, selected, height, controls.concat(markers.obstacles));
  useLayoutEffect(() => {
    const node = bubble.current;
    const measure = () => setHeight(node.offsetHeight);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    // Keep Enter / Shift+Enter stepping through matches from the search field.
    if (!document.activeElement?.closest('.atlas-npc-search')) {
      node.querySelector('select,button')?.focus({ preventScroll: true });
    }
    return () => observer.disconnect();
  }, []);
  return <section ref={bubble} className="atlas-npc-info" data-side={side} style={style}
    data-combat={npc.combat || undefined} aria-description={npc.combat ? 'In combat' : undefined}
    aria-label={name} data-atlas-popover onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    }}>
    <div className="atlas-chrome">
      {here.length > 1 ? <label className="atlas-npc-picker">
        <strong>{name}</strong><span>{here.length}<ExpandMore fontSize="small" /></span>
        <select aria-label="NPCs here" value={npc.id}
          onChange={e => select(here.find(m => m.npc.id === Number(e.target.value)))}>
          {here.map(({ npc: n }) => <option key={n.id} value={n.id}>
            {npcName(n)}{n.combat && ' · In combat'} · Lv. {n.level} · Z {n.z.toFixed(1)} · #{n.id}
          </option>)}
        </select>
      </label> : <strong>{name}</strong>}
      <button type="button" aria-label="Close NPC" onClick={close}><Close fontSize="small" /></button>
      <span>Level {npc.level}{race && ` · ${race}`}</span>
      <output>{coordinates(npc)}</output>
      <button type="button" className="atlas-action" onClick={() => open(npc)} disabled={busy}>View in 3D</button>
    </div>
  </section>;
}
