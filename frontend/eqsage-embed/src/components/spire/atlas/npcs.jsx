import React, { useLayoutEffect, useRef, useState } from 'react';
import Close from '@mui/icons-material/Close';
import ExpandMore from '@mui/icons-material/ExpandMore';
import raceData from '../../../viewer/common/raceData.json';
import { coordinates } from './players';
import { drawNpcs, npcName, npcPanel, npcsHere } from './npc-markers.js';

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
    node.querySelector('select,button')?.focus({ preventScroll: true });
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
